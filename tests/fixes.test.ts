/**
 * The behaviours the first review found wrong, one test each.
 *
 * These are the cases where a translation looked right and behaved wrong: a
 * model prefix reaching a vendor, masking skipped for a tool's output, a
 * stream that never reported its usage, a tool call split across deltas.
 */
import { describe, expect, it } from "vitest";
import { handle } from "../cloud-functions/lib/app.js";
import { MemoryStore } from "../cloud-functions/lib/store.js";
import { renameModel } from "../cloud-functions/lib/gateway.js";
import { resolveModel } from "../cloud-functions/lib/model.js";
import { readChatStream } from "../cloud-functions/lib/chat.js";
import { readResponsesStream, writeResponsesStream } from "../cloud-functions/lib/responses.js";
import { writeGeminiStream } from "../cloud-functions/lib/gemini.js";
import { BUILTINS, activeHooks, maskText, restoreText } from "../cloud-functions/lib/plugins.js";
import { restoreEvents } from "../cloud-functions/lib/gateway.js";
import type { IrStreamEvent } from "../cloud-functions/lib/ir.js";
import type { Provider } from "../cloud-functions/lib/types.js";

const KEY = "magpie-test";
const ADMIN = "admin-token";

function provider(id: string, base: string, models: string[]): Provider {
  return { id, name: id, base: { chat: base }, api: "chat", key: `sk-${id}`, models: models.map((model) => ({ id: model })), enabled: true };
}

describe("the model a vendor receives", () => {
  it("is the native id, with every other field untouched", () => {
    const raw = new TextEncoder().encode('{"model":"deepseek/deepseek-v4-pro","temperature":0.2,"messages":[]}');
    const out = new TextDecoder().decode(renameModel(raw, "deepseek/deepseek-v4-pro", "deepseek-v4-pro"));
    expect(out).toBe('{"model":"deepseek-v4-pro","temperature":0.2,"messages":[]}');
  });

  it("reaches a same-protocol vendor without the provider prefix", async () => {
    let body = "";
    const upstream = (async (_input: string | URL | Request, init?: RequestInit) => {
      body = new TextDecoder().decode(init?.body as Uint8Array);
      return new Response(
        JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: {} }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const res = await handle({
      request: new Request("https://gw.example/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "hi" }] }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-test" },
      store: new MemoryStore(),
      upstream,
    });

    expect(res.status).toBe(200);
    expect(JSON.parse(body).model).toBe("deepseek-v4-pro");
  });
});

describe("masking", () => {
  it("masks a secret inside a tool's output, not only the user's words", async () => {
    // The store says masking is on; the request is same-protocol, which used
    // to be relayed as raw bytes and went out unmasked.
    const store = new MemoryStore();
    await store.put("settings.json", { maskSecrets: true });
    let body = "";
    const upstream = (async (_input: string | URL | Request, init?: RequestInit) => {
      body = new TextDecoder().decode(init?.body as Uint8Array);
      return new Response(
        JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "done" }, finish_reason: "stop" }], usage: {} }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    await handle({
      request: new Request("https://gw.example/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({
          model: "deepseek/deepseek-v4-pro",
          messages: [
            { role: "user", content: "read it" },
            { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: '{"path":"a"}' } }] },
            { role: "tool", tool_call_id: "c1", content: "the key is sk-live-abcdef123456" },
          ],
        }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-test" },
      store,
      upstream,
    });

    expect(body).not.toContain("sk-live-abcdef123456");
    expect(body).toContain("magpie:");
  });

  it("puts back a placeholder that arrived in two deltas", async () => {
    const masks = new Map<string, string>();
    const masked = maskText("key sk-live-abcdef123456 here", masks);
    const placeholder = [...masks.keys()][0];
    const half = Math.floor(placeholder.length / 2);
    // Two deltas of one field, split inside the placeholder.
    const events: IrStreamEvent[] = [
      { type: "text", text: `before ${placeholder.slice(0, half)}` },
      { type: "text", text: `${placeholder.slice(half)} after` },
      { type: "finish", finish: "stop" },
    ];
    const hooks = activeHooks(BUILTINS, { maskSecrets: true });
    let out = "";
    for await (const event of restoreEvents(fromArray(events), hooks, { masks })) {
      if (event.type === "text") out += event.text;
    }
    expect(out).toContain("sk-live-abcdef123456");
    expect(out).not.toContain("magpie:");
    expect(masked).toContain("magpie:");
    expect(restoreText(masked, masks)).toContain("sk-live-abcdef123456");
  });
});

describe("streams", () => {
  it("closes an interleaved Chat tool call once, with its name", async () => {
    const chunks = [
      { id: "c", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "t0", function: { name: "read", arguments: "" } }] } }] },
      { id: "c", choices: [{ index: 0, delta: { tool_calls: [{ index: 1, id: "t1", function: { name: "write", arguments: "" } }] } }] },
      { id: "c", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"p":' } }] } }] },
      { id: "c", choices: [{ index: 0, delta: { tool_calls: [{ index: 1, function: { arguments: '{"q":' } }] } }] },
      { id: "c", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"a"}' } }] } }] },
      { id: "c", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
    ];
    const events = toEvents(chunks);
    const out: IrStreamEvent[] = [];
    for await (const event of readChatStream(events, "m")) out.push(event);

    const starts = out.filter((event) => event.type === "tool_start");
    const ends = out.filter((event) => event.type === "tool_end");
    expect(starts).toHaveLength(2);
    expect(ends).toHaveLength(2);
    expect(starts.map((event) => (event.type === "tool_start" ? event.name : ""))).toEqual(["read", "write"]);
    const args0 = out.filter((event) => event.type === "tool_args" && event.index === 0).map((event) => (event.type === "tool_args" ? event.delta : "")).join("");
    expect(JSON.parse(args0)).toEqual({ p: "a" });
  });

  it("ends a Responses tool turn as tool_calls, not stop", async () => {
    const chunks = [
      { type: "response.created", response: { id: "r" } },
      { type: "response.output_item.added", output_index: 0, item: { type: "function_call", call_id: "t1", name: "read" } },
      { type: "response.function_call_arguments.delta", output_index: 0, delta: "{}" },
      { type: "response.completed", response: { status: "completed", usage: { input_tokens: 3, output_tokens: 1 } } },
    ];
    const out: IrStreamEvent[] = [];
    for await (const event of readResponsesStream(toSse(chunks), "m")) out.push(event);
    const finish = out.find((event) => event.type === "finish");
    expect(finish?.type === "finish" ? finish.finish : "").toBe("tool_calls");
  });

  it("writes a Responses stream whose items are complete and match their deltas", async () => {
    const events: IrStreamEvent[] = [
      { type: "text", text: "hello " },
      { type: "text", text: "world" },
      { type: "tool_start", index: 0, id: "t1", name: "read" },
      { type: "tool_args", index: 0, delta: '{"path":"a"}' },
      { type: "tool_end", index: 0 },
      { type: "usage", usage: { input: 5, output: 2 } },
      { type: "finish", finish: "tool_calls" },
    ];
    const frames: string[] = [];
    for await (const chunk of writeResponsesStream(fromArray(events), "m", "resp_1")) frames.push(new TextDecoder().decode(chunk));
    const text = frames.join("");

    expect(text).toContain("event: response.output_item.done");
    expect(text).toContain('"text":"hello world"');
    expect(text).toContain('"name":"read"');
    expect(text).toContain('"arguments":"{\\"path\\":\\"a\\"}"');
    expect(text).toContain('"input_tokens":5');
    // The terminal response carries the same items.
    const completed = frames.filter((frame) => frame.startsWith("event: response.completed")).pop() ?? "";
    expect(completed).toContain("hello world");
  });

  it("buffers a Gemini tool call's argument fragments into one call", async () => {
    const events: IrStreamEvent[] = [
      { type: "tool_start", index: 0, id: "t1", name: "read" },
      { type: "tool_args", index: 0, delta: '{"path":' },
      { type: "tool_args", index: 0, delta: '"a.go"}' },
      { type: "tool_end", index: 0 },
      { type: "finish", finish: "tool_calls" },
    ];
    const frames: string[] = [];
    for await (const chunk of writeGeminiStream(fromArray(events), "m")) frames.push(new TextDecoder().decode(chunk));
    const text = frames.join("");
    expect(text).toContain('"functionCall":{"name":"read","args":{"path":"a.go"}}');
    expect(text).not.toContain('"name":""');
  });
});

describe("configuration", () => {
  it("refuses a group that is in itself instead of recursing", () => {
    const resolved = resolveModel("group/a", [provider("deepseek", "https://api.deepseek.com/v1", ["deepseek-v4-pro"])], [
      { id: "a", members: ["group/b"], routing: "order", stays: "auto" },
      { id: "b", members: ["group/a"], routing: "order", stays: "auto" },
    ]);
    expect(resolved.targets).toHaveLength(0);
    expect(resolved.error).toContain("in itself");
  });
});

describe("the deployment's own pages", () => {
  it("serves boot.js with the browser's flags and exchanges a key for a cookie", async () => {
    const res = await handle({ request: new Request("https://gw.example/boot.js?key=magpie"), env: {}, store: new MemoryStore() });
    expect(res.status).toBe(200);
    const script = await res.text();
    expect(script).toContain('"web":true');
    expect(script).toContain('"gateway":true');
    expect(res.headers.get("set-cookie")).toContain("magpie_key=magpie");
  });

  it("refuses a settings change from a plain key", async () => {
    const res = await handle({
      request: new Request("https://gw.example/api/settings", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ maskSecrets: false }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: "admin-token" },
      store: new MemoryStore(),
    });
    expect(res.status).toBe(403);
  });
});

function toEvents(chunks: unknown[]): AsyncIterable<{ data: string }> {
  async function* run() {
    for (const chunk of chunks) yield { data: JSON.stringify(chunk) };
    yield { data: "[DONE]" };
  }
  return run();
}

function toSse(chunks: unknown[]): AsyncIterable<{ event?: string; data: string }> {
  async function* run() {
    for (const chunk of chunks) {
      const record = chunk as { type?: string };
      yield { event: record.type, data: JSON.stringify(chunk) };
    }
  }
  return run();
}

function fromArray(events: IrStreamEvent[]): AsyncIterable<IrStreamEvent> {
  async function* run() {
    for (const event of events) yield event;
  }
  return run();
}

describe("the second review's findings", () => {
  it("shows header values to an admin only, and keeps a credential either way", async () => {
    const store = new MemoryStore();
    await store.put("providers.json", [
      {
        id: "grok",
        name: "Grok",
        base: { chat: "https://cli-chat-proxy.grok.com/v1" },
        api: "chat",
        key: "tok",
        models: [{ id: "grok-4.7" }],
        enabled: true,
        headers: { "x-grok-client-identifier": "grok-shell", "Ocp-Apim-Subscription-Key": "upstream-secret" },
      },
    ]);

    const cardOf = async (token: string): Promise<Record<string, any>> => {
      const res = await handle({
        request: new Request("https://gw.example/api/providers", { headers: { authorization: `Bearer ${token}` } }),
        env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN },
        store,
      });
      // The marketplace's plugins are listed beside it, off and empty; the one
      // made here is found by its id.
      return ((await res.json()) as Record<string, any>).providers.find((provider: Record<string, any>) => provider.id === "grok");
    };

    // A gateway key sees the names, never a value.
    const plain = await cardOf(KEY);
    expect(plain.headers["x-grok-client-identifier"]).toBe("");
    expect(plain.headers["Ocp-Apim-Subscription-Key"]).toBe("");

    // An admin sees an ordinary header's value (the editor draws it), and
    // still not one whose name says it is a key.
    const admin = await cardOf(ADMIN);
    expect(admin.headers["x-grok-client-identifier"]).toBe("grok-shell");
    expect(admin.headers["Ocp-Apim-Subscription-Key"]).toBe("");

    // A full save from the editor dropped the row it deleted, and kept the
    // key it could not see.
    const res = await handle({
      request: new Request("https://gw.example/api/provider/save", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ADMIN}` },
        body: JSON.stringify({ id: "grok", name: "Grok", headers: {}, headersFull: true }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN },
      store,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, any>;
    expect(Array.isArray(body.providers)).toBe(true);
    expect(body.providers[0].key?.set).toBe(true);

    const saved = (await store.get("providers.json")) as Record<string, any>[];
    expect(saved[0].headers["x-grok-client-identifier"]).toBeUndefined();
    expect(saved[0].headers["Ocp-Apim-Subscription-Key"]).toBe("upstream-secret");
  });

  it("keeps every stored header when a partial save omits the field", async () => {
    const store = new MemoryStore();
    await store.put("providers.json", [
      {
        id: "deepseek",
        name: "DeepSeek",
        base: { chat: "https://api.deepseek.com/v1" },
        api: "chat",
        key: "sk-old",
        models: [{ id: "deepseek-v4-pro" }],
        enabled: true,
        headers: { "x-tenant": "t1" },
      },
    ]);
    const res = await handle({
      request: new Request("https://gw.example/api/provider/save", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ADMIN}` },
        body: JSON.stringify({ id: "deepseek", key: "sk-new" }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN },
      store,
    });
    expect(res.status).toBe(200);
    const saved = (await store.get("providers.json")) as Record<string, any>[];
    expect(saved[0].key).toBe("sk-new");
    expect(saved[0].headers["x-tenant"]).toBe("t1");
  });

  it("puts back a masked value inside reasoning, not only text", async () => {
    const masks = new Map([["«magpie:1»", "sk-live-abcdef123456"]]);
    const hooks = activeHooks(BUILTINS, { maskSecrets: true });
    const events: IrStreamEvent[] = [
      { type: "reasoning", text: "thinking about «magpie:" },
      { type: "reasoning", text: "1» now" },
      { type: "finish", finish: "stop" },
    ];
    let reasoning = "";
    for await (const event of restoreEvents(fromArray(events), hooks, { masks })) {
      if (event.type === "reasoning") reasoning += event.text;
    }
    expect(reasoning).toContain("sk-live-abcdef123456");
    expect(reasoning).not.toContain("magpie:");
  });

  it("routes interleaved tool arguments to their own Anthropic blocks", async () => {
    const { writeAnthropicStream } = await import("../cloud-functions/lib/anthropic.js");
    const events: IrStreamEvent[] = [
      { type: "tool_start", index: 0, id: "t0", name: "read" },
      { type: "tool_start", index: 1, id: "t1", name: "write" },
      { type: "tool_args", index: 0, delta: '{"p":' },
      { type: "tool_args", index: 1, delta: '{"q":' },
      { type: "tool_args", index: 0, delta: '"a"}' },
      { type: "tool_end", index: 0 },
      { type: "tool_end", index: 1 },
      { type: "finish", finish: "tool_calls" },
    ];
    const frames: string[] = [];
    for await (const chunk of writeAnthropicStream(fromArray(events), "m", "msg_1")) frames.push(new TextDecoder().decode(chunk));
    const text = frames.join("");
    // Each delta names the block of the call it belongs to.
    expect(text).toContain('"index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"p\\":"}');
    expect(text).toContain('"index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"q\\":"}');
  });

  it("keeps a provider saved in the store above an account of the same id", async () => {
    const { loadCatalog } = await import("../cloud-functions/lib/config.js");
    const { importAccount } = await import("../cloud-functions/lib/vendors/accounts.js");
    const store = new MemoryStore();
    await importAccount(store, { vendor: "qoder", key: "account-token" }, Date.now());
    await store.put("providers.json", [
      { id: "qoder", name: "Qoder (mine)", base: { chat: "https://my.qoder.example/v1" }, api: "chat", key: "my-key", models: [{ id: "qwen3.8-max-preview" }], enabled: true },
    ]);
    const catalog = await loadCatalog({ vars: {}, store, upstream: (async () => new Response("{}")) as unknown as typeof fetch, now: () => Date.now() });
    const qoder = catalog.providers.find((provider) => provider.id === "qoder");
    expect(qoder?.base.chat).toBe("https://my.qoder.example/v1");
  });

  it("refuses an import when the account list cannot be read", async () => {
    const { importAccount } = await import("../cloud-functions/lib/vendors/accounts.js");
    const broken = new MemoryStore();
    const realGet = broken.get.bind(broken);
    broken.get = async (name: string) => {
      if (name === "accounts/index.json") throw new Error("blob unavailable");
      return realGet(name);
    };
    const result = await importAccount(broken, { vendor: "grok", key: "tok" }, Date.now());
    expect(result.ok).toBe(false);
    expect(result.status).toBe(503);
  });

  it("lets a read through, and refuses a write, when no store is bound", async () => {
    const store = new MemoryStore();
    (store as { persistent?: boolean }).persistent = false;
    const read = await handle({ request: new Request("https://gw.example/api/models", { headers: { authorization: `Bearer ${KEY}` } }), env: { MAGPIE_KEYS: KEY }, store });
    expect(read.status).toBe(200);
    const write = await handle({
      request: new Request("https://gw.example/api/accounts/import", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ vendor: "grok", key: "tok" }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: KEY },
      store,
    });
    expect(write.status).toBe(503);
    const body = (await write.json()) as Record<string, any>;
    expect(body.code).toBe("no_store");
  });
});


describe("the third review's regressions", () => {
  it("stops each Anthropic tool block once", async () => {
    const { writeAnthropicStream } = await import("../cloud-functions/lib/anthropic.js");
    const events: IrStreamEvent[] = [
      { type: "tool_start", index: 0, id: "t0", name: "read" },
      { type: "tool_args", index: 0, delta: "{}" },
      { type: "tool_end", index: 0 },
      { type: "finish", finish: "tool_calls" },
    ];
    const frames: string[] = [];
    for await (const chunk of writeAnthropicStream(fromArray(events), "m", "msg_1")) frames.push(new TextDecoder().decode(chunk));
    const text = frames.join("");
    const stops = text.match(/"type":"content_block_stop","index":0/g) ?? [];
    expect(stops).toHaveLength(1);
  });

  it("writes held text before the finish, not after it", async () => {
    const masks = new Map([["«magpie:1»", "sk-live-abcdef123456"]]);
    const hooks = activeHooks(BUILTINS, { maskSecrets: true });
    const events: IrStreamEvent[] = [
      { type: "text", text: "your key is «magpie:1»" },
      { type: "finish", finish: "stop" },
    ];
    let text = "";
    let finishAt = -1;
    let lastTextAt = -1;
    let index = 0;
    for await (const event of restoreEvents(fromArray(events), hooks, { masks })) {
      if (event.type === "text") {
        text += event.text;
        lastTextAt = index;
      } else if (event.type === "finish") {
        finishAt = index;
      }
      index += 1;
    }
    expect(text).toBe("your key is sk-live-abcdef123456");
    // Every piece of text is written before the finish event.
    expect(lastTextAt).toBeLessThan(finishAt);
  });

  it("does not touch the store when no sign-in needs renewing", async () => {
    const { refreshAccounts } = await import("../cloud-functions/lib/vendors/accounts.js");
    const store = new MemoryStore();
    let reads = 0;
    const realGet = store.get.bind(store);
    store.get = async (name: string) => {
      reads += 1;
      return realGet(name);
    };
    const result = await refreshAccounts(store, { vars: {}, store, upstream: (async () => new Response("{}")) as unknown as typeof fetch, now: () => Date.now() });
    expect(result.saved).toBe(0);
    // One read: the account index. No backoff read, no write.
    expect(reads).toBeLessThanOrEqual(1);
  });
});
