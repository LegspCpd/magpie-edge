/**
 * A subscription plugin of the marketplace, served as a provider: the endpoint
 * and credential the operator pastes, the models the endpoint lists, and a
 * completion routed through it.
 */
import { describe, expect, it } from "vitest";
import { handle } from "../cloud-functions/lib/app.js";
import { idOf, providersOfPlugins } from "../cloud-functions/lib/pluginproviders.js";
import { MemoryStore } from "../cloud-functions/lib/store.js";

const KEY = "magpie-test";
const ADMIN = "admin-token";
const NOW = Date.UTC(2026, 11, 21, 12);
const PKG = "@magpie-community/opencode-kimi-work-auth";

function env(): Record<string, string> {
  return { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN, MAGPIE_PROVIDERS: "deepseek=sk-a" };
}

function routed(sent: { url: string; auth: string; body: unknown }[]): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const text = init?.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : String(init?.body ?? "");
    sent.push({ url, auth: headers.get("authorization") ?? "", body: text ? JSON.parse(text) : {} });
    if (url.endsWith("/models")) {
      return new Response(JSON.stringify({ data: [{ id: "kimi-k2" }, { id: "kimi-k2-turbo" }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "from the plugin" }, finish_reason: "stop" }], usage: {} }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
}

function call(path: string, init: RequestInit, store: MemoryStore, sent: { url: string; auth: string; body: unknown }[]): Promise<Response> {
  return handle({
    now: () => NOW,
    request: new Request(`https://gw.example${path}`, {
      ...init,
      headers: { authorization: `Bearer ${ADMIN}`, "content-type": "application/json" },
    }),
    env: env(),
    store,
    upstream: routed(sent),
  });
}

describe("a subscription plugin as a provider", () => {
  it("reads the models an endpoint lists and routes to it", async () => {
    const store = new MemoryStore();
    const sent: { url: string; auth: string; body: unknown }[] = [];

    const set = await call("/api/plugins/provider", { method: "POST", body: JSON.stringify({ package: PKG, base: "https://kimi.example/v1", key: "sk-plugin" }) }, store, sent);
    expect(set.status).toBe(200);
    const answer = (await set.json()) as { id: string; models: string[]; probed: boolean };
    expect(answer.id).toBe("kimi-work");
    expect(answer.models).toEqual(["kimi-k2", "kimi-k2-turbo"]);
    expect(answer.probed).toBe(true);
    expect(sent[0]!.url).toBe("https://kimi.example/v1/models");
    expect(sent[0]!.auth).toBe("Bearer sk-plugin");

    // The model is served now, and a completion goes to the plugin's endpoint.
    const list = await call("/v1/models", { method: "GET", headers: {} }, store, sent);
    const models = (await list.json()) as { data: { id: string }[] };
    expect(models.data.map((model) => model.id)).toContain("kimi-work/kimi-k2-turbo");

    const done = await handle({
      now: () => NOW,
      request: new Request("https://gw.example/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: "kimi-work/kimi-k2-turbo", messages: [{ role: "user", content: "hi" }] }),
      }),
      env: env(),
      store,
      upstream: routed(sent),
    });
    expect(done.status).toBe(200);
    const chat = sent.find((call) => call.url === "https://kimi.example/v1/chat/completions");
    expect(chat?.auth).toBe("Bearer sk-plugin");
    expect((chat?.body as { model: string }).model).toBe("kimi-k2-turbo");
  });

  it("takes the models the operator names instead of probing", async () => {
    const store = new MemoryStore();
    const sent: { url: string; auth: string; body: unknown }[] = [];
    const set = await call(
      "/api/plugins/provider",
      { method: "POST", body: JSON.stringify({ package: PKG, base: "https://kimi.example/v1", key: "sk-plugin", models: ["kimi-k3"] }) },
      store,
      sent,
    );
    const answer = (await set.json()) as { models: string[]; probed: boolean };
    expect(answer.models).toEqual(["kimi-k3"]);
    expect(answer.probed).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it("says where a plugin stands and takes it out again", async () => {
    const store = new MemoryStore();
    const sent: { url: string; auth: string; body: unknown }[] = [];
    await call("/api/plugins/provider", { method: "POST", body: JSON.stringify({ package: PKG, base: "https://kimi.example/v1", key: "sk-plugin" }) }, store, sent);

    const listed = (await (await call("/api/plugins/provider", { method: "GET", headers: {} }, store, sent)).json()) as {
      providers: { package: string; hasKey: boolean; models: string[] }[];
    };
    expect(listed.providers[0]).toMatchObject({ package: PKG, hasKey: true, models: ["kimi-k2", "kimi-k2-turbo"] });

    await call("/api/plugins/provider", { method: "POST", body: JSON.stringify({ package: PKG, remove: true }) }, store, sent);
    expect(providersOfPlugins({ [PKG]: { base: "" } })).toEqual([]);
    const after = (await (await call("/v1/models", { method: "GET", headers: {} }, store, sent)).json()) as { data: { id: string }[] };
    expect(after.data.map((model) => model.id).some((id) => id.startsWith("kimi-work/"))).toBe(false);
  });

  it("refuses an endpoint that is not a URL", async () => {
    const store = new MemoryStore();
    const sent: { url: string; auth: string; body: unknown }[] = [];
    const answer = await call("/api/plugins/provider", { method: "POST", body: JSON.stringify({ package: PKG, base: "not a url" }) }, store, sent);
    expect(answer.status).toBe(400);
  });

  it("turns a package name into a provider id", () => {
    expect(idOf("@magpie-community/opencode-kimi-work-auth")).toBe("kimi-work");
    expect(idOf("@magpie-community/magpie-magnific-api")).toBe("magnific-api");
  });
});
