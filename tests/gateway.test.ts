/**
 * A turn that starts as Claude Code's Messages request and comes back as an
 * Anthropic stream, whatever the provider behind it speaks.
 */
import { describe, expect, it } from "vitest";
import { handle } from "../cloud-functions/lib/app.js";
import { MemoryStore } from "../cloud-functions/lib/store.js";
import { withThinkingBudget } from "../cloud-functions/lib/anthropic.js";
import { classify } from "../cloud-functions/lib/routing.js";
import { readResponsesStream } from "../cloud-functions/lib/responses.js";

const KEY = "magpie-test";

function env(extra: Record<string, string> = {}): Record<string, string> {
  return { MAGPIE_KEYS: KEY, ...extra };
}

function anthropicRequest(model: string, stream = false): Request {
  return new Request("https://gw.example/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
    body: JSON.stringify({
      model,
      max_tokens: 1024,
      system: "be brief",
      messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
      stream,
    }),
  });
}

function sse(events: string[]): Response {
  const body = events.map((event) => `data: ${event}\n\n`).join("");
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

describe("Claude Code on an OpenAI provider", () => {
  it("translates the request and the streamed reply", async () => {
    const seen: Record<string, unknown>[] = [];
    let sentURL = "";
    const upstream = (async (input: string | URL | Request, init?: RequestInit) => {
      sentURL = String(input);
      const raw = init?.body as Uint8Array;
      seen.push(JSON.parse(new TextDecoder().decode(raw)));
      return sse([
        JSON.stringify({ id: "c1", choices: [{ delta: { role: "assistant", content: "hi " } }] }),
        JSON.stringify({ id: "c1", choices: [{ delta: { content: "there" }, finish_reason: "stop" }] }),
        JSON.stringify({ id: "c1", choices: [], usage: { prompt_tokens: 11, completion_tokens: 3 } }),
        "[DONE]",
      ]);
    }) as unknown as typeof fetch;

    const res = await handle({
      request: anthropicRequest("deepseek/deepseek-v4-pro", true),
      env: env({ MAGPIE_PROVIDERS: "deepseek=sk-test" }),
      store: new MemoryStore(),
      upstream,
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const transcript = await res.text();

    // The vendor saw Chat's shape, with the system prompt as a message.
    expect(sentURL).toBe("https://api.deepseek.com/v1/chat/completions");
    expect(seen).toHaveLength(1);
    const sent = seen[0] as Record<string, any>;
    expect(sent.model).toBe("deepseek-v4-pro");
    expect(sent.messages[0]).toMatchObject({ role: "system", content: "be brief" });
    expect(sent.messages[1]).toMatchObject({ role: "user" });
    expect(sent.stream).toBe(true);

    // Claude Code saw Anthropic's events.
    expect(transcript).toContain("event: message_start");
    expect(transcript).toContain('"text_delta"');
    expect(transcript).toContain("event: message_stop");
    expect(transcript).toContain("there");
  });

  it("relays an Anthropic provider's bytes untouched", async () => {
    const vendorChunk = 'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"verbatim"}}\n\n';
    let url = "";
    const upstream = (async (input: string | URL | Request) => {
      url = String(input);
      return new Response(vendorChunk, { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;

    const res = await handle({
      request: anthropicRequest("anthropic/claude-opus-4-9", true),
      env: env({ MAGPIE_PROVIDERS: "anthropic=sk-ant" }),
      store: new MemoryStore(),
      upstream,
    });

    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(await res.text()).toBe(vendorChunk);
  });
});

describe("answers and failures", () => {
  it("answers a whole Chat request in Chat's shape", async () => {
    const upstream = (async () =>
      new Response(
        JSON.stringify({
          id: "x",
          object: "chat.completion",
          created: 1,
          model: "deepseek-v4-pro",
          choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 5, completion_tokens: 1 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch;

    const res = await handle({
      request: new Request("https://gw.example/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "hi" }] }),
      }),
      env: env({ MAGPIE_PROVIDERS: "deepseek=sk-test" }),
      store: new MemoryStore(),
      upstream,
    });

    const body = (await res.json()) as Record<string, any>;
    expect(res.status).toBe(200);
    expect(body.object).toBe("chat.completion");
    expect(body.choices[0].message.content).toBe("ok");
  });

  it("fails over to the next member of a group", async () => {
    const calls: string[] = [];
    const upstream = (async (input: string | URL | Request) => {
      const url = String(input);
      calls.push(url);
      if (calls.length === 1) {
        return new Response(JSON.stringify({ error: { message: "quota exhausted" } }), { status: 429 });
      }
      return new Response(
        JSON.stringify({ id: "y", choices: [{ index: 0, message: { role: "assistant", content: "second" }, finish_reason: "stop" }], usage: {} }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const store = new MemoryStore();
    const res = await handle({
      request: new Request("https://gw.example/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: "group/failover", messages: [{ role: "user", content: "hi" }] }),
      }),
      env: env({
        MAGPIE_PROVIDERS: "deepseek=sk-a,moonshot=sk-b",
        MAGPIE_GROUPS: "failover=deepseek/deepseek-v4-pro,moonshot/kimi-k2.5",
      }),
      store,
      upstream,
    });

    const body = (await res.json()) as Record<string, any>;
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain("deepseek");
    expect(calls[1]).toContain("moonshot");
    expect(body.choices[0].message.content).toBe("second");

    // The refused candidate is resting: a second request tries moonshot first.
    const rests = (await store.get("routing/rests.json")) as Record<string, unknown>;
    expect(Object.keys(rests).some((key) => key.startsWith("deepseek"))).toBe(true);
  });

  it("refuses a call with no key when none is configured", async () => {
    const res = await handle({
      request: anthropicRequest("deepseek/deepseek-v4-pro"),
      env: {},
      store: new MemoryStore(),
      upstream: (async () => new Response("{}")) as unknown as typeof fetch,
    });
    expect(res.status).toBe(401);
    const body = (await res.json()) as Record<string, any>;
    expect(body.error.message).toContain("MAGPIE_KEYS");
  });
});

describe("a rested candidate", () => {
  it("is still tried when it is the only one left", async () => {
    const store = new MemoryStore();
    await store.put("routing/rests.json", { deepseek: { key: "deepseek", until: Date.now() + 60_000, kind: "quota", why: "out of quota" } });
    let calls = 0;
    const upstream = (async () => {
      calls += 1;
      return new Response(JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "recovered" }, finish_reason: "stop" }], usage: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const res = await handle({
      request: new Request("https://gw.example/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "hi" }] }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-test" },
      store,
      upstream,
    });

    // The vendor is the better judge: the rest orders candidates, it does not
    // refuse to ask the only one there is.
    expect(res.status).toBe(200);
    expect(calls).toBe(1);
  });
});

describe("a group whose first member is resting", () => {
  it("asks the other member first, and keeps the resting one last", async () => {
    const store = new MemoryStore();
    const calls: string[] = [];
    const upstream = (async (input: string | URL | Request) => {
      const url = String(input);
      calls.push(url.includes("deepseek") ? "deepseek" : "moonshot");
      if (url.includes("deepseek")) {
        return new Response(JSON.stringify({ error: { message: "rate limited" } }), { status: 429, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const ask = () =>
      handle({
        request: new Request("https://gw.example/v1/chat/completions", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
          body: JSON.stringify({ model: "group/failover", messages: [{ role: "user", content: "hi" }] }),
        }),
        env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-a,moonshot=sk-b", MAGPIE_GROUPS: "failover=deepseek/deepseek-v4-pro,moonshot/kimi-k2.5" },
        store,
        upstream,
      });

    expect((await ask()).status).toBe(200);
    expect(calls).toEqual(["deepseek", "moonshot"]);

    // The second request knows deepseek's only key is resting: moonshot first.
    calls.length = 0;
    expect((await ask()).status).toBe(200);
    expect(calls).toEqual(["moonshot"]);
  });
});

describe("a stored provider's keys and the rest", () => {
  it("demotes it when its only key is resting", async () => {
    const store = new MemoryStore();
    const { keyID } = await import("../cloud-functions/lib/keys.js");
    await store.put("providers.json", [
      { id: "stored", name: "Stored", base: { chat: "https://stored.example/v1" }, api: "chat", models: [{ id: "m" }], enabled: true, keys: [{ id: "old-id", key: "sk-stored" }] },
    ]);
    await store.put("routing/rests.json", { [`stored:${keyID("sk-stored")}`]: { key: "stored", until: Date.now() + 60_000, kind: "rate_limit", why: "rate limited" } });

    const calls: string[] = [];
    const upstream = (async (input: string | URL | Request) => {
      const url = String(input);
      calls.push(url.includes("stored.example") ? "stored" : "moonshot");
      return new Response(JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const res = await handle({
      request: new Request("https://gw.example/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: "group/failover", messages: [{ role: "user", content: "hi" }] }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "moonshot=sk-b", MAGPIE_GROUPS: "failover=stored/m,moonshot/kimi-k2.5" },
      store,
      upstream,
    });

    expect(res.status).toBe(200);
    // The resting member is not asked: its key's rest reached the ordering.
    expect(calls).toEqual(["moonshot"]);
  });
});

describe("a thinking block with no budget", () => {
  it("gets one from the effort it asks for, kept below max_tokens", () => {
    const low = withThinkingBudget({ thinking: { type: "enabled" }, output_config: { effort: "low" }, max_tokens: 64000 });
    expect((low.thinking as { budget_tokens: number }).budget_tokens).toBe(2048);

    const tight = withThinkingBudget({ thinking: { type: "enabled" }, output_config: { effort: "high" }, max_tokens: 4000 });
    expect((tight.thinking as { budget_tokens: number }).budget_tokens).toBe(2976);

    // one that has a budget keeps it, and a disabled one is left alone
    const kept = withThinkingBudget({ thinking: { type: "enabled", budget_tokens: 5000 } });
    expect((kept.thinking as { budget_tokens: number }).budget_tokens).toBe(5000);
    const off = withThinkingBudget({ thinking: { type: "disabled" } });
    expect(off.thinking).toEqual({ type: "disabled" });
  });

  it("reaches the vendor in the request's own bytes", async () => {
    const sent: Record<string, unknown>[] = [];
    const store = new MemoryStore();
    // A vendor that speaks the Anthropic protocol itself (z.ai's root): the
    // client's own bytes are what go out, and they must carry a budget.
    await store.put("providers.json", [
      { id: "zai", name: "Z.ai", base: { anthropic: "https://api.z.ai/api/anthropic/v1" }, api: "anthropic", key: "k", models: [{ id: "glm-5.4" }], enabled: true },
    ]);
    const answer = await handle({
      now: () => Date.UTC(2026, 11, 21, 12),
      request: new Request("https://gw.example/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({
          model: "zai/glm-5.4",
          max_tokens: 64000,
          thinking: { type: "enabled" },
          output_config: { effort: "low" },
          messages: [{ role: "user", content: "hi" }],
        }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-a" },
      store,
      upstream: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        const raw = init?.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : String(init?.body ?? "");
        sent.push(JSON.parse(raw) as Record<string, unknown>);
        return new Response(
          JSON.stringify({ id: "m", type: "message", role: "assistant", model: "glm-5.4", content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as unknown as typeof fetch,
    });
    expect(answer.status).toBe(200);
    const body = sent.find((entry) => (entry as { messages?: unknown }).messages !== undefined)!;
    expect((body.thinking as { budget_tokens?: number } | undefined)?.budget_tokens).toBe(2048);
  });
});

describe("a relay that only answers streams", () => {
  it("is asked for one, and the client's whole reply is gathered from it", async () => {
    const store = new MemoryStore();
    await store.put("providers.json", [
      { id: "only-stream", name: "Only Stream", base: { chat: "https://relay.example/v1" }, api: "chat", key: "k", models: [{ id: "m1" }], enabled: true, streamOnly: true },
    ]);
    let asked: Record<string, unknown> = {};
    const answer = await handle({
      now: () => Date.UTC(2026, 11, 21, 12),
      request: new Request("https://gw.example/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: "only-stream/m1", messages: [{ role: "user", content: "hi" }] }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-a" },
      store,
      upstream: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        asked = JSON.parse(new TextDecoder().decode(init?.body as Uint8Array)) as Record<string, unknown>;
        const frame = (delta: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
          `data: ${JSON.stringify({ id: "s", object: "chat.completion.chunk", choices: [{ index: 0, delta, ...extra }] })}\n\n`;
        const body = [
          frame({ role: "assistant", content: "from " }),
          frame({ content: "the relay" }),
          frame({}, { finish_reason: "stop" }),
          `data: ${JSON.stringify({ id: "s", usage: { prompt_tokens: 4, completion_tokens: 2 } })}\n\n`,
          "data: [DONE]\n\n",
        ].join("");
        return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
      }) as unknown as typeof fetch,
    });
    expect(asked["stream"]).toBe(true);
    const body = (await answer.json()) as { choices?: { message?: { content?: string } }[]; stream?: unknown };
    expect(body.choices?.[0]?.message?.content).toBe("from the relay");
    // A client that asked for a whole reply gets one, not a stream.
    expect(body.stream).toBeUndefined();
  });
});

describe("what the upstream's own issues found", () => {
  it("does not rest a key for a day because the provider blocked the address", () => {
    // A 403 that names the address is the provider refusing this machine.
    expect(classify(403, "Your IP address is blocked.")).toBe("forbidden");
    expect(classify(403, "forbidden: region not allowed")).toBe("forbidden");
    expect(classify(403, "invalid api key")).toBe("auth");
  });

  it("walks to the group's next member when one answers nothing at all", async () => {
    const store = new MemoryStore();
    await store.put("groups.json", [{ id: "g", members: ["empty/m1", "real/m1"], routing: "order", stays: "off" }]);
    const sent: string[] = [];
    const answer = await handle({
      now: () => Date.UTC(2026, 11, 21, 12),
      request: new Request("https://gw.example/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: "group/g", messages: [{ role: "user", content: "hi" }] }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "empty=https://empty.example/v1|sk-e|m1,real=https://real.example/v1|sk-r|m1" },
      store,
      upstream: (async (input: RequestInfo | URL) => {
        sent.push(String(input));
        const silent = String(input).includes("empty");
        return new Response(
          JSON.stringify({
            id: "x",
            object: "chat.completion",
            choices: [{ index: 0, message: { role: "assistant", content: silent ? "" : "a real answer" }, finish_reason: "stop" }],
            usage: {},
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as unknown as typeof fetch,
    });
    const body = (await answer.json()) as { choices?: { message?: { content?: string } }[] };
    expect(body.choices?.[0]?.message?.content).toBe("a real answer");
    expect(sent.length).toBe(2);
  });
});

describe("testing a relay that only streams", () => {
  it("asks it for a streamed turn rather than a model list", async () => {
    const store = new MemoryStore();
    await store.put("providers.json", [
      { id: "only-stream", name: "Only Stream", base: { chat: "https://relay.example/v1" }, api: "chat", key: "k", models: [{ id: "m1" }], enabled: true, streamOnly: true },
    ]);
    let asked = "";
    const answer = await handle({
      now: () => Date.UTC(2026, 11, 21, 12),
      request: new Request("https://gw.example/api/provider/test", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ id: "only-stream" }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-a", MAGPIE_ADMIN_TOKEN: KEY },
      store,
      upstream: (async (input: RequestInfo | URL, init?: RequestInit) => {
        asked = `${String(input)} ${(init?.body as string | undefined) ?? ""}`;
        return new Response("data: {}\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
      }) as unknown as typeof fetch,
    });
    const body = (await answer.json()) as { ok?: boolean; message?: string };
    expect(body.ok).toBe(true);
    expect(asked).toContain("/chat/completions");
    expect(asked).toContain('"stream":true');
  });
});

describe("a vendor's own limits", () => {
  it("is not asked for more tokens than the model allows", async () => {
    const store = new MemoryStore();
    await store.put("providers.json", [
      { id: "capped", name: "Capped", base: { chat: "https://capped.example/v1" }, api: "chat", key: "k", models: [{ id: "m1", maxOutput: 8192 }], enabled: true },
    ]);
    let asked: Record<string, unknown> = {};
    await handle({
      now: () => Date.UTC(2026, 11, 21, 12),
      request: new Request("https://gw.example/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: "capped/m1", max_tokens: 400000, messages: [{ role: "user", content: "hi" }] }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-a" },
      store,
      upstream: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        asked = JSON.parse(new TextDecoder().decode(init?.body as Uint8Array)) as Record<string, unknown>;
        return new Response(JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: {} }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as unknown as typeof fetch,
    });
    expect(asked["max_tokens"]).toBe(8192);
  });

  it("calls a stream with no terminal event a broken turn", async () => {
    const events = (async function* () {
      yield { data: JSON.stringify({ type: "response.created", response: { id: "r" } }) };
      yield { data: "[DONE]" };
    })();
    const seen: string[] = [];
    for await (const event of readResponsesStream(events, "m")) seen.push(event.type);
    expect(seen).toContain("error");
  });
});

describe("a vendor that refuses a parameter", () => {
  it("is asked again without it, once", async () => {
    const store = new MemoryStore();
    const bodies: Record<string, unknown>[] = [];
    const answer = await handle({
      now: () => Date.UTC(2026, 11, 21, 12),
      request: new Request("https://gw.example/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", temperature: 0.2, messages: [{ role: "user", content: "hi" }] }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-a" },
      store,
      upstream: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(new TextDecoder().decode(init?.body as Uint8Array)) as Record<string, unknown>;
        bodies.push(body);
        if ("temperature" in body) {
          return new Response(JSON.stringify({ error: { message: "Unsupported parameter: temperature is not supported for this model" } }), {
            status: 400,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: {} }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as unknown as typeof fetch,
    });
    expect(answer.status).toBe(200);
    expect(bodies).toHaveLength(2);
    expect("temperature" in bodies[1]!).toBe(false);
  });
});

describe("a model with its own reasoning ladder", () => {
  it("is asked for the nearest level it knows", async () => {
    const store = new MemoryStore();
    await store.put("providers.json", [
      { id: "ladder", name: "Ladder", base: { chat: "https://ladder.example/v1" }, api: "chat", key: "k", models: [{ id: "m1", efforts: ["low", "high"] }], enabled: true },
    ]);
    let asked: Record<string, unknown> = {};
    await handle({
      now: () => Date.UTC(2026, 11, 21, 12),
      request: new Request("https://gw.example/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: "ladder/m1", reasoning_effort: "xhigh", messages: [{ role: "user", content: "hi" }] }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-a" },
      store,
      upstream: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        asked = JSON.parse(new TextDecoder().decode(init?.body as Uint8Array)) as Record<string, unknown>;
        return new Response(JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: {} }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as unknown as typeof fetch,
    });
    expect(asked["reasoning_effort"]).toBe("high");
  });
});
