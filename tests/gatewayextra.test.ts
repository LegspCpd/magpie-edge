/**
 * The rest of the gateway: a conversation that stays put, a model that can
 * search, a key that expires, and the line an agent draws under its prompt.
 */
import { describe, expect, it } from "vitest";
import { handle } from "../cloud-functions/lib/app.js";
import { MemoryStore } from "../cloud-functions/lib/store.js";

const KEY = "magpie-test";
const ADMIN = "admin-token";
const NOW = Date.UTC(2026, 11, 21, 12);

function env(extra: Record<string, string> = {}): Record<string, string> {
  return { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN, MAGPIE_PROVIDERS: "deepseek=sk-a,moonshot=sk-b", ...extra };
}

function ask(model: string, session: string, store = new MemoryStore(), groups = ""): Promise<Response> {
  return handle({
    now: () => NOW,
    request: new Request("https://gw.example/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${KEY}`, "x-claude-code-session-id": session },
      body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }] }),
    }),
    env: env(groups ? { MAGPIE_GROUPS: groups } : {}),
    store,
    upstream: (async () =>
      new Response(
        JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 4, completion_tokens: 2 } }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch,
  });
}

function call(path: string, init: RequestInit = {}, store = new MemoryStore(), token = ADMIN, extra: Record<string, string> = {}): Promise<Response> {
  return handle({
    now: () => NOW,
    request: new Request(`https://gw.example${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    }),
    env: env(extra),
    store,
    upstream: (async () => new Response(JSON.stringify({ results: [{ title: "A page", url: "https://example.com/a", content: "about the thing" }] }), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch,
  });
}

describe("affinity", () => {
  it("sends a conversation back to the model that answered it", async () => {
    const store = new MemoryStore();
    // A group ordered moonshot first: the first turn answers there and the pin
    // is written; the second turn keeps it even though the order says moonshot.
    const group = "pin=moonshot/kimi-k2.5,deepseek/deepseek-v4-pro|order";
    await ask("group/pin", "s-1", store, group);
    const pinned = (await store.get("affinity/s-1.json")) as Record<string, any>;
    expect(pinned.ref).toBe("moonshot/kimi-k2.5");

    // A later turn of that session goes to the pinned model first, and the pin
    // is written again with a fresh expiry.
    await ask("group/pin", "s-1", store, group);
    const again = (await store.get("affinity/s-1.json")) as Record<string, any>;
    expect(again.ref).toBe("moonshot/kimi-k2.5");
  });

  it("keeps no pin for a group that says stays off", async () => {
    const store = new MemoryStore();
    await ask("group/off", "s-2", store, "off=deepseek/deepseek-v4-pro|order|off");
    expect(await store.get("affinity/s-2.json")).toBeUndefined();
  });
});

describe("web search", () => {
  it("answers a query from the search API the operator set up", async () => {
    const store = new MemoryStore();
    await store.put("settings.json", { searchApi: "tavily", searchKey: "tvly-1" });
    const res = await call("/api/search?q=magpie", {}, store);
    const body = (await res.json()) as Record<string, any>;
    expect(body.ok).toBe(true);
    expect(body.hits[0]).toMatchObject({ title: "A page", url: "https://example.com/a" });
  });

  it("says what is missing when no search API is set up", async () => {
    const store = new MemoryStore();
    const res = await call("/api/search?q=magpie", {}, store);
    const body = (await res.json()) as Record<string, any>;
    expect(body.ok).toBe(false);
    expect(body.why).toContain("no search API");
  });

  it("is offered to an agent as a tool", async () => {
    const store = new MemoryStore();
    await store.put("settings.json", { searchApi: "tavily", searchKey: "tvly-1" });
    const res = await call("/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "web_search", arguments: { query: "magpie" } } }) }, store);
    const body = (await res.json()) as Record<string, any>;
    expect(body.result.content[0].text).toContain("https://example.com/a");
  });
});

describe("an issued key", () => {
  it("is made by the admin, works, and stops when it expires", async () => {
    const store = new MemoryStore();
    const made = (await (await call("/v1/magpie/keys", { method: "POST", body: JSON.stringify({ name: "ci", hours: 1 }) }, store)).json()) as Record<string, any>;
    expect(made.key.token).toMatch(/^magpie-[0-9a-f]{36}$/);
    expect(made.key.expiresAt).toBe(NOW + 3_600_000);

    // It authenticates like any other key.
    const listed = await call("/v1/models?agent=1", {}, store, made.key.token);
    expect(listed.status).toBe(200);
    const refused = await call("/v1/models", {}, store, "not-a-key");
    expect(refused.status).toBe(200);

    // The admin sees it listed, and nothing else can issue one.
    const denied = await call("/v1/magpie/keys", { method: "POST", body: JSON.stringify({ hours: 1 }) }, store, KEY);
    expect(denied.status).toBe(403);

    const issuedList = (await (await call("/v1/magpie/keys", {}, store)).json()) as Record<string, any>;
    expect(issuedList.keys.map((key: { id: string }) => key.id)).toContain(made.key.id);

    // Once its hour is up it is not a key.
    const later = await handle({
      now: () => NOW + 2 * 3_600_000,
      request: new Request("https://gw.example/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${made.key.token}` },
        body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "hi" }] }),
      }),
      env: env(),
      store,
    });
    expect(later.status).toBe(401);
  });

  it("can be taken back before it expires", async () => {
    const store = new MemoryStore();
    const made = (await (await call("/v1/magpie/keys", { method: "POST", body: JSON.stringify({ hours: 2 }) }, store)).json()) as Record<string, any>;
    const revoked = await call(`/v1/magpie/keys/${made.key.id}`, { method: "DELETE" }, store);
    expect(revoked.status).toBe(200);
    const after = await call("/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "hi" }] }),
    }, store, made.key.token);
    expect(after.status).toBe(401);
  });
});

describe("the status line", () => {
  it("says what served the session's last turn", async () => {
    const store = new MemoryStore();
    await ask("deepseek/deepseek-v4-pro", "s-9", store);
    const res = await call("/statusline?session=s-9", {}, store, KEY);
    const line = await res.text();
    expect(line).toContain("deepseek/deepseek-v4-pro");
    expect(line).toContain("6 tok");
  });

  it("says so when the session has no turn yet", async () => {
    const line = await (await call("/statusline", {}, new MemoryStore(), KEY)).text();
    expect(line).toContain("no turn yet");
  });
});

describe("the marketplace's middleware plugins", () => {
  it("add a system prompt, rename a model, set a field and guard words", async () => {
    const store = new MemoryStore();
    await store.put("settings.json", {
      middleware: {
        systemPrompt: { text: "Answer in haiku.", models: ["moonshot/*"] },
        modelMap: [{ from: "moonshot/kimi-k2.5", to: "moonshot/kimi-k2-turbo" }],
        paramOverride: { set: { service_tier: "fast" } },
        wordGuard: { words: ["secret-plan"], action: "deny" },
      },
    });

    let sent = "";
    const upstream = (async (input: string | URL | Request, init?: RequestInit) => {
      sent = `${String(input)}\n${new TextDecoder().decode(init?.body as Uint8Array)}`;
      return new Response(JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const ask = (content: string) =>
      handle({
        now: () => NOW,
        request: new Request("https://gw.example/v1/chat/completions", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
          body: JSON.stringify({ model: "moonshot/kimi-k2.5", messages: [{ role: "user", content }], service_tier: "auto" }),
        }),
        env: env(),
        store,
        upstream,
      });

    expect((await ask("hello")).status).toBe(200);
    // The model mapped, the prompt added, the field set.
    expect(sent).toContain("kimi-k2-turbo");
    expect(sent).toContain("Answer in haiku.");
    expect(sent).toContain('"service_tier":"fast"');

    // A guarded word turns the request away before any vendor is asked.
    sent = "";
    const refused = await ask("the secret-plan is this");
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as Record<string, any>).error.message).toContain("secret-plan");
    expect(sent).toBe("");
  });

  it("masks a guarded word in the reply instead, when told to", async () => {
    const store = new MemoryStore();
    await store.put("settings.json", { middleware: { wordGuard: { words: ["ProjectX"], action: "mask" } } });
    const res = await handle({
      now: () => NOW,
      request: new Request("https://gw.example/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "hi" }] }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-test" },
      store,
      upstream: (async () =>
        new Response(JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ProjectX ships Friday" }, finish_reason: "stop" }], usage: {} }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch,
    });
    const body = (await res.json()) as Record<string, any>;
    expect(body.choices[0].message.content).not.toContain("ProjectX");
    expect(body.choices[0].message.content).toContain("‹masked›");
  });

  it("takes a model's thinking out of its text, as think tags asks", async () => {
    const store = new MemoryStore();
    await store.put("settings.json", { middleware: { thinkTags: { mode: "strip" } } });
    const answer = "<" + "think>" + "weighing it" + "<" + "/think>" + "\nThe answer is 4.";
    const res = await handle({
      now: () => NOW,
      request: new Request("https://gw.example/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "2+2?" }] }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-test" },
      store,
      upstream: (async () =>
        new Response(JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: answer }, finish_reason: "stop" }], usage: {} }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch,
    });
    const body = (await res.json()) as Record<string, any>;
    expect(body.choices[0].message.content).toBe("The answer is 4.");
  });

  it("puts a Chat reply's thinking into its text, the other way", async () => {
    const store = new MemoryStore();
    await store.put("settings.json", { middleware: { thinkTags: { mode: "to_content" } } });
    const res = await handle({
      now: () => NOW,
      request: new Request("https://gw.example/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "2+2?" }] }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-test" },
      store,
      upstream: (async () =>
        new Response(JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "4.", reasoning_content: "adding two" }, finish_reason: "stop" }], usage: {} }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch,
    });
    const body = (await res.json()) as Record<string, any>;
    expect(body.choices[0].message.content).toContain("adding two");
    expect(body.choices[0].message.content).toContain("4.");
  });
});
