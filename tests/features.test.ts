/**
 * The remaining pieces: the Ollama API, published pages, the OTLP export and
 * the one MCP server.
 */
import { describe, expect, it } from "vitest";
import { handle } from "../cloud-functions/lib/app.js";
import { MemoryStore } from "../cloud-functions/lib/store.js";
import { spanOf, traceIdOf } from "../cloud-functions/lib/otlp.js";

const KEY = "magpie-test";
const ADMIN = "admin-token";
const NOW = Date.UTC(2026, 11, 21, 12);

function call(path: string, init: RequestInit = {}, store = new MemoryStore(), token = KEY, extra: Record<string, string> = {}): Promise<Response> {
  return handle({
    now: () => NOW,
    request: new Request(`https://gw.example${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    }),
    env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN, MAGPIE_PROVIDERS: "deepseek=sk-test", ...extra },
    store,
    upstream: (async () =>
      new Response(
        JSON.stringify({
          id: "x",
          object: "chat.completion",
          choices: [{ index: 0, message: { role: "assistant", content: "hello from deepseek" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 3, completion_tokens: 2 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch,
  });
}

describe("the Ollama API", () => {
  it("lists models, shows one, and answers a chat", async () => {
    const store = new MemoryStore();
    const version = (await (await call("/api/version", {}, store)).json()) as Record<string, any>;
    expect(version.version).toContain("magpie");

    const tags = (await (await call("/api/tags", {}, store)).json()) as Record<string, any>;
    expect(tags.models.map((model: { name: string }) => model.name)).toContain("deepseek/deepseek-v4-pro");

    const show = (await (await call("/api/show", { method: "POST", body: JSON.stringify({ name: "deepseek/deepseek-v4-pro" }) }, store)).json()) as Record<string, any>;
    expect(show.model_info["magpie.provider"]).toBe("deepseek");

    const chat = (await (await call("/api/chat", { method: "POST", body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "hi" }] }) }, store)).json()) as Record<string, any>;
    expect(chat.message.content).toBe("hello from deepseek");
    expect(chat.eval_count).toBe(2);

    const streamed = await call("/api/chat", { method: "POST", body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "hi" }], stream: true }) }, store);
    expect(streamed.headers.get("content-type")).toContain("ndjson");
    const lines = (await streamed.text())
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, any>);
    expect(lines).toHaveLength(2);
    expect(lines[0].done).toBe(false);
    expect(lines[1].done).toBe(true);
  });
});

describe("a published page", () => {
  it("is stored, served with a sandbox, and listed", async () => {
    const store = new MemoryStore();
    const made = (await (await call("/api/artifacts", { method: "POST", body: JSON.stringify({ name: "Report", html: "<h1>hi</h1>" }) }, store, ADMIN)).json()) as Record<string, any>;
    expect(made.url).toBe(`/a/${made.artifact.ref}`);

    const page = await call(made.url, {}, store);
    expect(page.status).toBe(200);
    expect(await page.text()).toBe("<h1>hi</h1>");
    // An opaque origin: the page cannot act as the operator's session.
    const policy = page.headers.get("content-security-policy") ?? "";
    expect(policy).toContain("sandbox allow-scripts");
    // The design's allowances: a modal, a download, a link the reader follows.
    expect(policy).toContain("allow-modals");
    expect(policy).toContain("allow-downloads");
    expect(policy).toContain("allow-top-navigation-by-user-activation");
    expect(policy).toContain("form-action 'none'");
    expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(page.headers.get("x-frame-options")).toBe("DENY");

    const listed = (await (await call("/api/artifacts", {}, store, ADMIN)).json()) as Record<string, any>;
    expect(listed.artifacts[0].name).toBe("Report");

    const denied = await call("/api/artifacts", { method: "POST", body: JSON.stringify({ html: "<b>x</b>" }) }, store);
    expect(denied.status).toBe(403);

    // A deployment that keeps nothing refuses the page rather than losing it.
    const memoryOnly = new MemoryStore();
    (memoryOnly as { persistent?: boolean }).persistent = false;
    const refused = await call("/api/artifacts", { method: "POST", body: JSON.stringify({ html: "<b>x</b>" }) }, memoryOnly, ADMIN);
    expect(refused.status).toBe(503);
  });
});

describe("the OTLP export", () => {
  it("sends a span per request to the collector the operator named", async () => {
    const store = new MemoryStore();
    const sent: { url: string; body: string }[] = [];
    const upstream = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/v1/traces")) {
        sent.push({ url, body: String(init?.body ?? "") });
        return new Response("{}", { status: 200 });
      }
      return new Response(
        JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    await handle({
      now: () => NOW,
      request: new Request("https://gw.example/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "hi" }] }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-test", OTEL_EXPORTER_OTLP_ENDPOINT: "https://collector.example" },
      store,
      upstream,
    });

    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe("https://collector.example/v1/traces");
    expect(sent[0].body).toContain("gen_ai.request.model");
  });

  it("hands the export to the platform's waitUntil when it offers one", async () => {
    const store = new MemoryStore();
    const kept: Promise<unknown>[] = [];
    const upstream = (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
    await handle({
      now: () => NOW,
      request: new Request("https://gw.example/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "hi" }] }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-test", OTEL_EXPORTER_OTLP_ENDPOINT: "https://collector.example" },
      store,
      upstream,
      waitUntil: (promise) => kept.push(promise),
    });
    // The span is kept alive by the platform instead of being left to chance.
    expect(kept).toHaveLength(1);
    await Promise.allSettled(kept);
  });

  it("builds a span whose ids are stable for a row", () => {
    const row = { id: "r1", at: NOW, agent: "claude", provider: "deepseek", model: "deepseek-v4-pro", status: 200, millis: 12, inTokens: 3, outTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, attempts: [] };
    const span = spanOf(row as never) as Record<string, any>;
    expect(span.traceId).toHaveLength(32);
    expect(span.spanId).toHaveLength(16);
    expect(span.traceId).toBe(traceIdOf("r1"));
    expect(span.status.code).toBe(1);
  });
});

describe("the one MCP server", () => {
  it("offers memory and the model list, and gates a memory write", async () => {
    const store = new MemoryStore();
    const tools = (await (await call("/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }, store, ADMIN)).json()) as Record<string, any>;
    expect(tools.result.tools.map((tool: { name: string }) => tool.name)).toContain("magpie_models");

    const models = (await (await call("/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "magpie_models", arguments: {} } }) }, store, ADMIN)).json()) as Record<string, any>;
    expect(models.result.content[0].text).toContain("deepseek/deepseek-v4-pro");

    const denied = (await (await call("/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "memory_add", arguments: { text: "x" } } }) }, store, KEY)).json()) as Record<string, any>;
    expect(denied.result.isError).toBe(true);
  });
});

describe("a slow collector", () => {
  it("does not hold the reply", async () => {
    const store = new MemoryStore();
    let released: (() => void) | undefined;
    const upstream = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/v1/traces")) {
        // A collector that never answers in time.
        await new Promise<void>((resolve) => {
          released = resolve;
          setTimeout(resolve, 300);
        });
        return new Response("{}", { status: 200 });
      }
      return new Response(JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const started = Date.now();
    const res = await handle({
      now: () => NOW,
      request: new Request("https://gw.example/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "hi" }] }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-test", OTEL_EXPORTER_OTLP_ENDPOINT: "https://collector.example" },
      store,
      upstream,
    });
    released?.();
    expect(res.status).toBe(200);
    // The reply did not wait on the collector's answer.
    expect(Date.now() - started).toBeLessThan(250);
  });
});

describe("what a client asks about its own session", () => {
  it("answers the model that served the last turn, and that turn's trace", async () => {
    const store = new MemoryStore();
    const ask = (session: string) =>
      handle({
        now: () => NOW,
        request: new Request("https://gw.example/v1/chat/completions", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${KEY}`, "x-claude-code-session-id": session },
          body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "hi" }] }),
        }),
        env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-test" },
        store,
        upstream: (async () =>
          new Response(JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          })) as unknown as typeof fetch,
      });
    await ask("s-1");

    const route = (await (await call("/v1/magpie/route?session=s-1", {}, store)).json()) as Record<string, any>;
    expect(route.model).toBe("deepseek/deepseek-v4-pro");
    expect(route.provider).toBe("deepseek");
    expect(route.status).toBe(200);

    const none = (await (await call("/v1/magpie/route?session=other", {}, store)).json()) as Record<string, any>;
    expect(none.model).toBe("");
    expect(none.why).toContain("no turns");

    const trace = (await (await call("/v1/magpie/trace", {}, store)).json()) as Record<string, any>;
    expect(trace.trace.attempts.length).toBe(1);
    expect(trace.trace.tokens.in).toBe(1);
  });
});

describe("which build answers", () => {
  it("says what it can do, so a stale page is told apart from a stale build", async () => {
    const res = await call("/api/version", {}, new MemoryStore(), KEY);
    const body = (await res.json()) as Record<string, any>;
    expect(body.name).toBe("magpie-edge");
    expect(body.capabilities).toContain("plugins/listings");
    expect(body.capabilities).toContain("login");
  });
});

describe("the page a browser could not read", () => {
  it("answers the shape a page reads instead of a 501", async () => {
    const store = new MemoryStore();
    // A list a page draws from.
    const updates = (await (await call("/api/plugins/updates", {}, store, ADMIN)).json()) as Record<string, any>;
    expect(updates.updates).toEqual([]);

    // A page's own field the state has to carry for it to draw.
    const state = (await (await call("/api/state", {}, store, ADMIN)).json()) as Record<string, any>;
    expect(state.gatewayOther).toBeNull();
    expect(state.gatewayHeld).toBeNull();

    // The Gateway page reads its own state from /api/providers.
    const providers = (await (await call("/api/providers", {}, store, ADMIN)).json()) as Record<string, any>;
    expect(providers.gateway).toMatchObject({ running: true, mine: true });
    expect(providers.providers[0].agents).toEqual([]);
  });
});
