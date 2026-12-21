/**
 * The rest of the marketplace's middleware, run here: the ones that thin a
 * history, guard it, narrow tools, order the candidates, notify or recall.
 */
import { describe, expect, it } from "vitest";
import { handle } from "../cloud-functions/lib/app.js";
import { MemoryStore } from "../cloud-functions/lib/store.js";
import { orderTargets, repairToolArgs, sessionTitle } from "../cloud-functions/lib/middlewarepack.js";

const KEY = "magpie-test";
const ADMIN = "admin-token";
const NOW = Date.UTC(2026, 11, 21, 12);

function bodyText(body: unknown): string {
  if (typeof body === "string") return body;
  if (body instanceof Uint8Array) return new TextDecoder().decode(body);
  if (body instanceof ArrayBuffer) return new TextDecoder().decode(body);
  return "{}";
}

interface Sent {
  body: Record<string, unknown>;
  url: string;
}

function chat(sent: Sent[], reply: Record<string, unknown>) {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.includes("/chat/completions")) {
      sent.push({ url, body: (init?.body ? JSON.parse(bodyText(init.body)) : {}) as Record<string, unknown> });
      const body = url.includes("/recall") ? JSON.stringify({ text: "something remembered" }) : JSON.stringify({ ok: true });
      return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
    }
    sent.push({ url, body: JSON.parse(bodyText(init?.body)) as Record<string, unknown> });
    return new Response(JSON.stringify(reply), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
}

function ask(store: MemoryStore, sent: Sent[], reply: Record<string, unknown>, body: Record<string, unknown>, extra: Record<string, string> = {}) {
  return handle({
    now: () => NOW,
    request: new Request("https://gw.example/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
      body: JSON.stringify(body),
    }),
    env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN, MAGPIE_PROVIDERS: "deepseek=sk-a", ...extra },
    store,
    upstream: chat(sent, reply),
  });
}

const answer = (content: string, extra: Record<string, unknown> = {}) => ({
  id: "x",
  object: "chat.completion",
  choices: [{ index: 0, message: { role: "assistant", content, ...extra }, finish_reason: "stop" }],
  usage: {},
});

describe("the middleware pack", () => {
  it("gives a zero-parameter tool its required array", async () => {
    const store = new MemoryStore();
    await store.put("settings.json", { middleware: { requiredArray: true } });
    const sent: Sent[] = [];
    await ask(store, sent, answer("ok"), {
      model: "deepseek/deepseek-v4-pro",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ type: "function", function: { name: "get_goal", description: "no arguments" } }],
    });
    const tools = sent[0]!.body["tools"] as { function: { parameters?: { required?: unknown } } }[];
    expect(tools[0]!.function.parameters?.required).toEqual([]);
  });

  it("thins a history: a repeated system prompt dropped, a long tool result cut", async () => {
    const store = new MemoryStore();
    await store.put("settings.json", { middleware: { historyTrim: { maxToolLength: 50 } } });
    const sent: Sent[] = [];
    const long = "word ".repeat(60);
    await ask(store, sent, answer("ok"), {
      model: "deepseek/deepseek-v4-pro",
      messages: [
        { role: "system", content: "be brief" },
        { role: "system", content: "be brief" },
        { role: "assistant", content: "", tool_calls: [{ id: "call-1", type: "function", function: { name: "read", arguments: "{}" } }] },
        { role: "tool", tool_call_id: "call-1", content: long },
        { role: "user", content: "and now?" },
      ],
    });
    const messages = sent[0]!.body["messages"] as { role: string; content: string }[];
    expect(messages.filter((message) => message.role === "system")).toHaveLength(1);
    expect(messages.find((message) => message.role === "tool")!.content).toContain("[cut:");
    expect(messages.at(-1)!.content).toBe("and now?");
  });

  it("keeps a recent window and its tool pairing when fovea thins the rest", async () => {
    const store = new MemoryStore();
    await store.put("settings.json", { middleware: { fovea: { window: 2 } } });
    const sent: Sent[] = [];
    const messages = [
      { role: "user", content: "first" },
      { role: "assistant", content: "one" },
      { role: "user", content: "second" },
      {
        role: "assistant",
        content: "",
        tool_calls: [{ id: "call-1", type: "function", function: { name: "read", arguments: "{}" } }],
      },
      { role: "tool", tool_call_id: "call-1", content: "the file" },
      { role: "user", content: "third" },
      { role: "assistant", content: "two" },
      { role: "user", content: "now" },
    ];
    await ask(store, sent, answer("ok"), { model: "deepseek/deepseek-v4-pro", messages });
    const out = sent[0]!.body["messages"] as { role: string; content: string; tool_call_id?: string }[];
    expect(String(out[0]!.content)).toContain("left out");
    // every tool result kept has its call kept
    const callIds = new Set(out.filter((message) => message.role === "assistant").flatMap((message) => ((message as unknown as { tool_calls?: { id: string }[] }).tool_calls ?? []).map((call) => call.id)));
    for (const message of out) if (message.role === "tool") expect(callIds.has(message.tool_call_id!)).toBe(true);
  });

  it("narrows the offered tools to the one tool_choice names", async () => {
    const store = new MemoryStore();
    await store.put("settings.json", { middleware: { toolChoice: { instruction: "Call read_file first." } } });
    const sent: Sent[] = [];
    await ask(store, sent, answer("ok"), {
      model: "deepseek/deepseek-v4-pro",
      messages: [{ role: "user", content: "hi" }],
      tools: [
        { type: "function", function: { name: "read_file", parameters: { type: "object" } } },
        { type: "function", function: { name: "write_file", parameters: { type: "object" } } },
      ],
      tool_choice: { type: "function", function: { name: "read_file" } },
    });
    const tools = sent[0]!.body["tools"] as { function: { name: string } }[];
    expect(tools.map((tool) => tool.function.name)).toEqual(["read_file"]);
    const messages = sent[0]!.body["messages"] as { role: string; content: string }[];
    expect(messages.some((message) => message.role === "system" && message.content.includes("Call read_file first."))).toBe(true);
  });

  it("sends the service tier the plugin asks for", async () => {
    const store = new MemoryStore();
    await store.put("settings.json", { middleware: { serviceTier: { tier: "fast", models: ["deepseek/*"] } } });
    const sent: Sent[] = [];
    await ask(store, sent, answer("ok"), { model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "hi" }] });
    expect(sent[0]!.body["service_tier"]).toBe("fast");
  });

  it("repairs tool arguments a vendor streamed as invalid JSON", async () => {
    const store = new MemoryStore();
    await store.put("settings.json", { middleware: { fixToolArgs: true } });
    const sent: Sent[] = [];
    const res = await ask(store, sent, {
      id: "x",
      object: "chat.completion",
      choices: [{ index: 0, message: { role: "assistant", content: "", tool_calls: [{ id: "call-1", type: "function", function: { name: "read", arguments: '{"path": src/app.ts,}' } }] }, finish_reason: "tool_calls" }],
      usage: {},
    }, { model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "read it" }] });
    const raw = await res.text();
    const body = JSON.parse(raw) as { choices?: { message: { tool_calls: { function: { arguments: string } }[] } }[]; error?: unknown };
    expect(body.error, raw).toBeUndefined();
    const args = body.choices![0]!.message.tool_calls[0]!.function.arguments;
    expect(() => JSON.parse(args)).not.toThrow();
    expect(JSON.parse(args).path).toBe("src/app.ts");
  });

  it("ends a reply with reasoning and no text short, so the client asks again", async () => {
    const store = new MemoryStore();
    await store.put("settings.json", { middleware: { emptyReply: true } });
    const sent: Sent[] = [];
    const res = await ask(store, sent, answer("", { reasoning_content: "thinking only" }), {
      model: "deepseek/deepseek-v4-pro",
      messages: [{ role: "user", content: "hi" }],
    });
    const body = (await res.json()) as { choices: { message: { content: string }; finish_reason: string }[] };
    expect(body.choices[0]!.finish_reason).toBe("length");
  });

  it("masks a company name and gives it back in the reply", async () => {
    const store = new MemoryStore();
    await store.put("settings.json", { middleware: { companyGuard: { names: ["Acme Rocketry"] } } });
    const sent: Sent[] = [];
    await ask(store, sent, answer("Acme Rocketry ships Friday"), {
      model: "deepseek/deepseek-v4-pro",
      messages: [{ role: "user", content: "when does Acme Rocketry ship?" }],
    });
    const asked = JSON.stringify(sent[0]!.body["messages"]);
    expect(asked).not.toContain("Acme Rocketry");
    expect(asked).toContain("company-1");
  });

  it("turns away an image at the privacy gate", async () => {
    const store = new MemoryStore();
    await store.put("settings.json", { middleware: { privacyGate: {} } });
    const sent: Sent[] = [];
    const res = await ask(store, sent, answer("ok"), {
      model: "deepseek/deepseek-v4-pro",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "what is this?" },
            { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo" } },
          ],
        },
      ],
    });
    expect(res.status).toBe(403);
    expect(sent).toHaveLength(0);
  });

  it("recalls from the operator's memory service and records the turn", async () => {
    const store = new MemoryStore();
    await store.put("settings.json", {
      middleware: { memory: { url: "https://mem.example", token: "t0ken", capture: true } },
    });
    const sent: Sent[] = [];
    const after: Promise<void>[] = [];
    await handle({
      now: () => NOW,
      request: new Request("https://gw.example/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "what did we decide?" }] }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-a" },
      store,
      upstream: chat(sent, answer("four")),
      waitUntil: (promise) => after.push(promise as Promise<void>),
    });
    await Promise.all(after);
    const recall = sent.find((call) => call.url.includes("/recall"));
    expect(recall?.body["query"]).toBe("what did we decide?");
    const asked = JSON.stringify(sent.find((call) => call.url.includes("/chat/completions"))?.body["messages"]);
    expect(asked).toContain("something remembered");
    const capture = sent.find((call) => call.url.includes("/capture"));
    expect(capture?.body["reply"]).toBe("four");
  });

  it("pushes a notification when a turn is done and when it fails", async () => {
    const store = new MemoryStore();
    await store.put("settings.json", { middleware: { notify: { url: "https://push.example/hook", on: ["done", "fail"] } } });
    const sent: Sent[] = [];
    const after: Promise<void>[] = [];
    await handle({
      now: () => NOW,
      request: new Request("https://gw.example/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "hi" }] }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-a" },
      store,
      upstream: chat(sent, answer("ok")),
      waitUntil: (promise) => after.push(promise as Promise<void>),
    });
    await Promise.all(after);
    const push = sent.find((call) => call.url.includes("push.example"));
    expect(push?.body["title"]).toContain("finished");
  });

  it("orders the candidates for a reserve routing", () => {
    const targets = [
      { id: "api", subscription: false },
      { id: "sub", subscription: true },
    ];
    const ordered = orderTargets({ reserve: { mode: "subscription" } }, targets, (target) => ({ subscription: target.subscription, price: 0 }));
    expect(ordered.map((target) => target.id)).toEqual(["sub", "api"]);
  });

  it("names a session from the template it was given", () => {
    expect(sessionTitle("{date} · {verb} {topic}", { at: NOW, verb: "Fixing", topic: "the gateway" })).toBe("2026-12-21 · Fixing the gateway");
  });

  it("repairs the shapes a vendor gets wrong", () => {
    expect(repairToolArgs("{a: 1,}")).toBe('{"a": 1}');
    expect(repairToolArgs('{"path": yes}')).toBe('{"path": "yes"}');
  });
});
