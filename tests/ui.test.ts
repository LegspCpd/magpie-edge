/**
 * The pages the UI draws from these routes, in the shapes it reads.
 *
 * The UI is the Go app's own (`internal/gui/assets`), so these tests pin the
 * field names it uses rather than a shape invented here.
 */
import { describe, expect, it } from "vitest";
import { handle } from "../cloud-functions/lib/app.js";
import { MemoryStore } from "../cloud-functions/lib/store.js";
import { maskText, restoreText } from "../cloud-functions/lib/plugins.js";

const KEY = "magpie-test";
const ADMIN = "admin-token";

// The id a token is drawn under, as the gateway derives it.
function keyIDFor(token: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < token.length; i += 1) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  let hash2 = 0x84222325;
  for (let i = token.length - 1; i >= 0; i -= 1) {
    hash2 ^= token.charCodeAt(i);
    hash2 = Math.imul(hash2, 0x01000193) >>> 0;
  }
  return `k_${hash.toString(16).padStart(8, "0")}${hash2.toString(16).padStart(8, "0")}`;
}

function get(path: string, env: Record<string, string> = { MAGPIE_KEYS: KEY }): Promise<Response> {
  return handle({
    request: new Request(`https://gw.example${path}`, { headers: { authorization: `Bearer ${KEY}` } }),
    env,
    store: new MemoryStore(),
    upstream: (async () => new Response("{}")) as unknown as typeof fetch,
  });
}

function post(path: string, body: unknown, env: Record<string, string> = { MAGPIE_KEYS: KEY }, store = new MemoryStore()): Promise<Response> {
  return handle({
    request: new Request(`https://gw.example${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
      body: JSON.stringify(body),
    }),
    env,
    store,
    upstream: (async () => new Response("{}")) as unknown as typeof fetch,
  });
}

describe("state", () => {
  it("answers what the page reads before it draws", async () => {
    const res = await get("/api/state", { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-a" });
    const body = (await res.json()) as Record<string, any>;
    expect(res.status).toBe(200);
    expect(Array.isArray(body.agents)).toBe(true);
    // The marketplace's agents are listed here, each with the models this
    // deployment serves, so the window is not one with nothing beside it.
    expect(body.agents.length).toBeGreaterThan(0);
    expect(body.gatewayMode).toBe(false);
    expect(body.gatewayWhy).toBe("");
    expect(body.served).toBeGreaterThan(0);
    expect(body.settings).toBeTypeOf("object");
    expect(body.fx).toBeTypeOf("object");
  });
});

describe("providers", () => {
  it("draws a card with the keys masked", async () => {
    const res = await get("/api/providers", { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-secret-value" });
    const body = (await res.json()) as Record<string, any>;
    const card = body.providers[0];
    expect(card.id).toBe("deepseek");
    expect(card.chat).toBe("https://api.deepseek.com/v1");
    expect(card.key.set).toBe(true);
    expect(card.key.masked).not.toContain("secret");
    expect(body.presets.some((preset: { id: string }) => preset.id === "openai")).toBe(true);
  });

  it("takes a provider from an admin and serves it afterwards", async () => {
    const store = new MemoryStore();
    const created = await post(
      "/api/providers",
      { id: "openrouter", key: "sk-or-1", models: [{ id: "openai/gpt-5.2" }] },
      { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: KEY },
      store,
    );
    expect(created.status).toBe(200);

    const list = await get("/api/providers", { MAGPIE_KEYS: KEY });
    void list;
    const after = await handle({
      request: new Request("https://gw.example/api/providers", { headers: { authorization: `Bearer ${KEY}` } }),
      env: { MAGPIE_KEYS: KEY },
      store,
    });
    const body = (await after.json()) as Record<string, any>;
    expect(body.providers.some((provider: { id: string }) => provider.id === "openrouter")).toBe(true);
  });

  it("refuses a write from a plain key when an admin token is set", async () => {
    const res = await post("/api/providers", { id: "x" }, { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: "other" });
    expect(res.status).toBe(403);
  });

  it("takes the admin token as a key of its own", async () => {
    const res = await handle({
      request: new Request("https://gw.example/api/providers", { headers: { authorization: "Bearer admin-token" } }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: "admin-token" },
      store: new MemoryStore(),
    });
    // Not 401: the operator's token authenticates without being listed.
    expect(res.status).toBe(200);
  });
});

describe("settings", () => {
  it("round-trips a field the page switches", async () => {
    const store = new MemoryStore();
    const wrote = await post("/api/settings", { theme: "dark", maskSecrets: true }, { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: KEY }, store);
    expect(wrote.status).toBe(200);

    const read = await handle({
      request: new Request("https://gw.example/api/settings", { headers: { authorization: `Bearer ${KEY}` } }),
      env: { MAGPIE_KEYS: KEY },
      store,
    });
    const body = (await read.json()) as Record<string, any>;
    // Flat, as the page's loadSettings() assigns the whole answer.
    expect(body.theme).toBe("dark");
    expect(body.maskSecrets).toBe(true);
    // A field this port does not use yet is kept, not dropped.
    expect(body.currency).toBe("usd");
  });
});

describe("plugins", () => {
  it("lists the built-ins, each one run here", async () => {
    const res = await get("/api/plugins");
    const body = (await res.json()) as Record<string, any>;
    const byId = new Map<string, Record<string, any>>(body.plugins.map((plugin: Record<string, any>) => [plugin.id as string, plugin]));
    // The Library and the Sessions are served from the store and the ledger
    // now, so neither is a row that cannot run.
    for (const id of ["redact", "library", "sessions"]) expect(byId.get(id)?.unavailable, id).toBeUndefined();
  });

  it("masks a secret and puts it back", () => {
    const masks = new Map<string, string>();
    const masked = maskText("use sk-abcdef123456 and mail me at a@b.co", masks);
    expect(masked).not.toContain("sk-abcdef123456");
    expect(masked).not.toContain("a@b.co");
    expect(restoreText(masked, masks)).toBe("use sk-abcdef123456 and mail me at a@b.co");
  });
});

describe("paths this deployment does not serve", () => {
  it("answers a page's read of what this deployment does not keep, in its shape", async () => {
    const res = await get("/api/community/signin");
    // Not an error the page cannot read: an empty answer it can.
    expect(res.status).toBe(200);
    expect(res.headers.get("x-magpie-uicompat")).toBe("1");
    expect(await res.json()).toBeTypeOf("object");

    // A page's write of something a machine would do is answered as done and
    // nothing changed; a save the deployment *could* keep (a provider) is not.
    const write = await post("/api/community/signin", { on: true }, { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN });
    expect(write.status).toBe(200);
    expect(((await write.json()) as Record<string, any>).ok).toBe(true);
  });

  it("answers a machine page's read with an empty shape, not an error", async () => {
    const sessions = await get("/api/sessions");
    expect(sessions.status).toBe(200);
    expect(((await sessions.json()) as Record<string, any>).sessions).toEqual([]);

    const write = await post("/api/sessions/delete", { id: "x" }, { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN });
    expect(write.status).toBe(501);
    expect(((await write.json()) as Record<string, any>).error).toContain("machine");
  });
});

describe("the Providers page's write side", () => {
  function adminEnv() {
    return { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: KEY };
  }

  it("saves a provider, then lists the vendor's own models through it", async () => {
    const store = new MemoryStore();
    const saved = await post(
      "/api/provider",
      { action: "save", id: "moonshot", key: "sk-moon", models: ["kimi-k2.5"] },
      adminEnv(),
      store,
    );
    expect(saved.status).toBe(200);

    const upstream = (async (input: string | URL | Request) => {
      expect(String(input)).toBe("https://api.moonshot.cn/v1/models");
      return new Response(JSON.stringify({ data: [{ id: "kimi-k2.5" }, { id: "kimi-k2-turbo" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const res = await handle({
      request: new Request("https://gw.example/api/provider/models", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ id: "moonshot" }),
      }),
      env: adminEnv(),
      store,
      upstream,
    });
    const body = (await res.json()) as Record<string, any>;
    expect(body.models.map((model: { id: string }) => model.id)).toEqual(["kimi-k2.5", "kimi-k2-turbo"]);
  });

  it("tests a provider against its vendor", async () => {
    const upstream = (async () =>
      new Response(JSON.stringify({ data: [{ id: "a" }, { id: "b" }] }), { status: 200 })) as unknown as typeof fetch;
    const res = await handle({
      request: new Request("https://gw.example/api/provider", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ action: "test", id: "deepseek" }),
      }),
      env: { ...adminEnv(), MAGPIE_PROVIDERS: "deepseek=sk-test" },
      store: new MemoryStore(),
      upstream,
    });
    const body = (await res.json()) as Record<string, any>;
    expect(body.ok).toBe(true);
    expect(body.models).toBe(2);
  });

  it("lists the providers the installed plugins sign in to", async () => {
    const body = (await (await get("/api/providers")).json()) as Record<string, any>;
    const plugins = body.plugins as Record<string, any>[];
    // The Add sheet's "From plugins" section: one row per subscription plugin.
    expect(plugins.length).toBeGreaterThan(50);
    const kimi = plugins.find((row) => row.id === "kimi-work");
    expect(kimi).toMatchObject({ name: "Kimi Work", importable: true });
    expect(String(kimi?.spec)).toContain("opencode-kimi-work-auth");
  });

  it("keeps the order the page arranges", async () => {
    const store = new MemoryStore();
    const res = await post(
      "/api/providers/arrange",
      { order: ["moonshot", "deepseek"] },
      { ...adminEnv(), MAGPIE_PROVIDERS: "deepseek=sk-a,moonshot=sk-b" },
      store,
    );
    const body = (await res.json()) as Record<string, any>;
    // What the page arranged comes first, in its order; the marketplace's
    // plugins, off and waiting, follow.
    expect(body.order.slice(0, 2)).toEqual(["moonshot", "deepseek"]);
    expect(body.order.length).toBeGreaterThan(2);
  });

  it("hides a key from a plain gateway key and shows it to an admin", async () => {
    const env = { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-live-value" };
    const denied = await post("/api/provider/key", { id: "deepseek" }, { ...env, MAGPIE_ADMIN_TOKEN: "someone-else" });
    expect(denied.status).toBe(403);

    const allowed = await post("/api/provider/key", { id: "deepseek" }, { ...env, MAGPIE_ADMIN_TOKEN: KEY });
    const body = (await allowed.json()) as Record<string, any>;
    expect(body.key).toBe("sk-live-value");
  });
});

describe("the Settings page's switches", () => {
  function adminPost2(path: string, body: unknown, store: MemoryStore): Promise<Response> {
    return handle({
      request: new Request(`https://gw.example${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ADMIN}` },
        body: JSON.stringify(body),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN },
      store,
    });
  }

  it("answers a switch with the whole settings document, flat", async () => {
    const store = new MemoryStore();
    const res = await adminPost2("/api/settings/theme", { theme: "dark" }, store);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, any>;
    expect(body.theme).toBe("dark");
    // Flat: the page assigns this to its prefs.
    expect(body.settings).toBeUndefined();
    expect(body.currency).toBe("usd");
  });

  it("keeps a switch this deployment cannot honour, and names it", async () => {
    const store = new MemoryStore();
    const res = await adminPost2("/api/settings/panel-shortcut", { panelShortcut: "alt+m" }, store);
    const body = (await res.json()) as Record<string, any>;
    expect(body.panelShortcut).toBe("alt+m");
    expect(body.unsupported).toContain("panelShortcut");

    // A field it does honour is not listed, even after a machine-only one.
    const after = await adminPost2("/api/settings/mask", { maskSecrets: true }, store);
    const next = (await after.json()) as Record<string, any>;
    expect(next.unsupported).not.toContain("maskSecrets");
    expect(next.maskSecrets).toBe(true);
  });

  it("refuses a switch from a plain key", async () => {
    const res = await post("/api/settings/theme", { theme: "light" }, { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN });
    expect(res.status).toBe(403);
  });
});

describe("the Plugins page's features", () => {
  it("lists a feature per plugin, and every one of them is here", async () => {
    const res = await get("/api/plugins/builtin");
    const body = (await res.json()) as Record<string, any>[];
    const byId = new Map(body.map((feature) => [feature.id, feature]));
    expect(byId.get("redact")?.on).toBe(true);
    // The Library reads this deployment's store, so its row is on and nothing
    // is said about a machine.
    expect(byId.get("library")).toMatchObject({ on: true });
    expect(byId.get("library")?.broken).toBeFalsy();
  });

  it("keeps what the operator switched", async () => {
    const store = new MemoryStore();
    const res = await handle({
      request: new Request("https://gw.example/api/plugins/builtin", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ADMIN}` },
        body: JSON.stringify({ id: "redact", on: false }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN },
      store,
    });
    const body = (await res.json()) as Record<string, any>[];
    expect(body.find((feature) => feature.id === "redact")?.on).toBe(false);
    // And it survives the next read, from the settings it was written to.
    const again = await handle({
      request: new Request("https://gw.example/api/plugins/builtin", { headers: { authorization: `Bearer ${KEY}` } }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN },
      store,
    });
    const next = (await again.json()) as Record<string, any>[];
    expect(next.find((feature) => feature.id === "redact")?.on).toBe(false);
  });
});

describe("the masking page and a provider's APIs", () => {
  it("previews what a request would carry, without returning the secret", async () => {
    const store = new MemoryStore();
    await store.put("settings.json", { maskSecrets: true });
    const res = await handle({
      request: new Request("https://gw.example/api/masking/preview", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ADMIN}` },
        body: JSON.stringify({ text: "key sk-live-abcdef123456 and a@b.co" }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN },
      store,
      upstream: (async () => new Response("{}")) as unknown as typeof fetch,
    });
    const body = (await res.json()) as Record<string, any>;
    expect(body.text).not.toContain("sk-live-abcdef123456");
    expect(body.text).toContain("magpie:");
    expect(body.found.length).toBeGreaterThan(0);
    // The preview never hands back what it hid.
    expect(JSON.stringify(body)).not.toContain("sk-live-abcdef123456");
  });

  it("keeps an allow list", async () => {
    const store = new MemoryStore();
    const wrote = await handle({
      request: new Request("https://gw.example/api/masking/allow", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ADMIN}` },
        body: JSON.stringify({ allow: ["example.com", "internal-host"] }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN },
      store,
    });
    const body = (await wrote.json()) as Record<string, any>;
    expect(body.allow).toEqual(["example.com", "internal-host"]);

    const read = await handle({
      request: new Request("https://gw.example/api/masking/allow", { headers: { authorization: `Bearer ${KEY}` } }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN },
      store,
    });
    expect(((await read.json()) as Record<string, any>).allow).toEqual(["example.com", "internal-host"]);
  });

  it("detects which of a provider's APIs answers", async () => {
    const upstream = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/responses")) return new Response("nope", { status: 404 });
      return new Response(JSON.stringify({ data: [{ id: "m1" }] }), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;

    const res = await handle({
      request: new Request("https://gw.example/api/provider/detect", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ADMIN}` },
        body: JSON.stringify({ id: "openai" }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN, MAGPIE_PROVIDERS: "openai=sk-1" },
      store: new MemoryStore(),
      upstream,
    });
    const body = (await res.json()) as Record<string, any>;
    expect(body.answers.length).toBeGreaterThan(0);
    // Every base the provider has is probed; the first that answered is named.
    expect(body.api).not.toBe("");
    expect(body.answers.every((answer: { ok: boolean }) => answer.ok)).toBe(true);
  });
});

describe("a key's own admin switch", () => {
  it("is honoured when no admin token is configured", async () => {
    const store = new MemoryStore();
    // A stored key with admin off, in a deployment with no MAGPIE_ADMIN_TOKEN.
    await store.put("keys.json", [{ id: "k_1", token: "stored-key", enabled: true, admin: false, used: 0 }]);
    const denied = await handle({
      request: new Request("https://gw.example/api/providers", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer stored-key" },
        body: JSON.stringify({ id: "x", key: "y" }),
      }),
      env: { MAGPIE_KEYS: "stored-key" },
      store,
    });
    expect(denied.status).toBe(403);

    // The same key with the switch on may write.
    await store.put("keys.json", [{ id: "k_1", token: "stored-key", enabled: true, admin: true, used: 0 }]);
    const allowed = await handle({
      request: new Request("https://gw.example/api/providers", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer stored-key" },
        body: JSON.stringify({ id: "x", key: "y" }),
      }),
      env: { MAGPIE_KEYS: "stored-key" },
      store,
    });
    expect(allowed.status).toBe(200);
  });
});

describe("the allow list, and writes that must not live in memory", () => {
  it("lets an allowed word through masking, and previews it that way", async () => {
    const store = new MemoryStore();
    await store.put("settings.json", { maskSecrets: true, redactAllow: ["example.com"] });

    const preview = await handle({
      request: new Request("https://gw.example/api/masking/preview", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ text: "mail a@example.com and b@other.org" }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN },
      store,
    });
    const body = (await preview.json()) as Record<string, any>;
    // The allowed address stays; the other is masked.
    expect(body.text).toContain("a@example.com");
    expect(body.text).not.toContain("b@other.org");

    // And the request path does the same: both addresses are masked or not
    // according to the list, not only the preview.
    let sent = "";
    const upstream = (async (_input: string | URL | Request, init?: RequestInit) => {
      sent = new TextDecoder().decode(init?.body as Uint8Array);
      return new Response(JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    await handle({
      request: new Request("https://gw.example/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "mail a@example.com and b@other.org" }] }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-test" },
      store,
      upstream,
    });
    expect(sent).toContain("a@example.com");
    expect(sent).not.toContain("b@other.org");
  });

  it("refuses an allow write with no field it knows, and clears only on an empty list", async () => {
    const store = new MemoryStore();
    await store.put("settings.json", { redactAllow: ["example.com"] });
    const junk = await handle({
      request: new Request("https://gw.example/api/masking/allow", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ADMIN}` },
        body: JSON.stringify({ allow_list: ["x"] }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN },
      store,
    });
    expect(junk.status).toBe(400);
    const settings = (await store.get("settings.json")) as Record<string, any>;
    expect(settings.redactAllow).toEqual(["example.com"]);

    const cleared = await handle({
      request: new Request("https://gw.example/api/masking/allow", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ADMIN}` },
        body: JSON.stringify({ allow: [] }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN },
      store,
    });
    expect(((await cleared.json()) as Record<string, any>).allow).toEqual([]);
  });

  it("refuses the new writes when the store keeps nothing", async () => {
    const store = new MemoryStore();
    (store as { persistent?: boolean }).persistent = false;
    for (const [path, body] of [
      ["/api/masking/allow", { allow: ["x"] }],
      ["/api/plugins/builtin", { id: "redact", on: false }],
      ["/api/caller-keys/add-key", { name: "x" }],
      ["/api/model-price", { model: "m", price: { input: 1, output: 1 } }],
    ] as const) {
      const res = await handle({
        request: new Request(`https://gw.example${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${ADMIN}` },
          body: JSON.stringify(body),
        }),
        env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN },
        store,
      });
      expect(res.status, path).toBe(503);
    }
  });
});

describe("a provider the environment or an account holds", () => {
  it("is not copied into the store by a save, a move or a delete", async () => {
    const env = { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN, MAGPIE_PROVIDERS: "deepseek=sk-env,moonshot=sk-env-2" };
    const store = new MemoryStore();
    const doIt = (path: string, body: unknown) =>
      handle({
        request: new Request(`https://gw.example${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${ADMIN}` },
          body: JSON.stringify(body),
        }),
        env,
        store,
      });

    expect((await doIt("/api/providers/arrange", { order: ["moonshot", "deepseek"] })).status).toBe(200);
    expect((await doIt("/api/provider/move", { id: "moonshot", to: 0 })).status).toBe(200);
    // Saving a provider the environment holds writes no copy of its key.
    expect((await doIt("/api/provider/save", { id: "deepseek", name: "DeepSeek" })).status).toBe(409);

    // Nothing of the environment's was written: no key of it lives in the store.
    const saved = ((await store.get("providers.json")) ?? []) as Record<string, any>[];
    expect(saved.every((provider) => provider.key !== "sk-env" && provider.key !== "sk-env-2")).toBe(true);

    // A delete of an environment provider stays deleted.
    expect((await doIt("/api/provider/delete", { action: "delete", id: "moonshot" })).status).toBe(200);
    const listed = await handle({
      request: new Request("https://gw.example/api/providers", { headers: { authorization: `Bearer ${KEY}` } }),
      env,
      store,
    });
    const ids = ((await listed.json()) as Record<string, any>).providers.map((provider: { id: string }) => provider.id);
    expect(ids).not.toContain("moonshot");
    expect(ids).toContain("deepseek");

    // A provider the store holds is saved there, as before.
    const mine = await doIt("/api/provider/save", { id: "openrouter", key: "sk-or", models: [{ id: "openai/gpt-5.2" }] });
    expect(mine.status).toBe(200);
    const savedMine = ((await store.get("providers.json")) ?? []) as Record<string, any>[];
    expect(savedMine.some((provider) => provider.id === "openrouter")).toBe(true);
  });
});

describe("a key written before the admin switch existed, and read-only POSTs", () => {
  it("may still write with no admin token", async () => {
    const store = new MemoryStore();
    await store.put("keys.json", [{ id: "k_1", token: "legacy-key", enabled: true, used: 0 }]);
    const res = await handle({
      request: new Request("https://gw.example/api/providers", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer legacy-key" },
        body: JSON.stringify({ id: "x", key: "y" }),
      }),
      env: { MAGPIE_KEYS: "legacy-key" },
      store,
    });
    expect(res.status).toBe(200);
  });

  it("copies a secret and previews masking with no store bound", async () => {
    const store = new MemoryStore();
    (store as { persistent?: boolean }).persistent = false;
    const copy = await handle({
      request: new Request("https://gw.example/api/caller-keys/copy-key", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ADMIN}` },
        body: JSON.stringify({ id: keyIDFor(KEY) }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN },
      store,
    });
    expect(copy.status).toBe(200);

    const preview = await handle({
      request: new Request("https://gw.example/api/masking/preview", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ADMIN}` },
        body: JSON.stringify({ text: "sk-live-abcdef123456" }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN },
      store,
    });
    expect(preview.status).toBe(200);
  });
});

describe("where a refused provider came from", () => {
  it("names the environment for one of its own, and an account for an imported one", async () => {
    const store = new MemoryStore();
    const env = { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN, MAGPIE_PROVIDERS: "deepseek=sk-env" };
    const fromEnv = await handle({
      request: new Request("https://gw.example/api/provider/save", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ADMIN}` },
        body: JSON.stringify({ id: "deepseek", name: "x" }),
      }),
      env,
      store,
    });
    expect(((await fromEnv.json()) as Record<string, any>).error).toContain("MAGPIE_PROVIDERS");

    await store.put("accounts/index.json", ["accounts/grok/a.json"]);
    await store.put("accounts/grok/a.json", { id: "a", vendor: "grok", kind: "token", key: "tok", importedAt: 1 });
    const fromAccount = await handle({
      request: new Request("https://gw.example/api/provider/save", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ADMIN}` },
        body: JSON.stringify({ id: "grok", name: "x" }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN },
      store,
    });
    expect(((await fromAccount.json()) as Record<string, any>).error).toContain("imported account");
  });
});

describe("a provider removed and made again", () => {
  it("is served under its id once it is saved again", async () => {
    const store = new MemoryStore();
    const env = { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN, MAGPIE_PROVIDERS: "deepseek=sk-env" };
    const doIt = (path: string, body: unknown) =>
      handle({
        request: new Request(`https://gw.example${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${ADMIN}` },
          body: JSON.stringify(body),
        }),
        env,
        store,
      });

    await doIt("/api/provider/delete", { action: "delete", id: "deepseek" });
    expect((await doIt("/api/provider/save", { id: "deepseek", name: "DeepSeek again" })).status).toBe(200);

    const listed = await handle({
      request: new Request("https://gw.example/api/providers", { headers: { authorization: `Bearer ${KEY}` } }),
      env,
      store,
    });
    const ids = ((await listed.json()) as Record<string, any>).providers.map((provider: { id: string }) => provider.id);
    expect(ids).toContain("deepseek");
  });
});

describe("the operator's own masking rules", () => {
  it("mask a word the patterns would not know", async () => {
    const store = new MemoryStore();
    const env = { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN };
    const wrote = await handle({
      request: new Request("https://gw.example/api/masking/rules", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ADMIN}` },
        body: JSON.stringify({ rules: ["Project-X"] }),
      }),
      env,
      store,
    });
    expect(((await wrote.json()) as Record<string, any>).rules).toEqual(["Project-X"]);
    // A rule masks while masking is on: the switch is the `redact` row.
    await handle({
      request: new Request("https://gw.example/api/settings", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ADMIN}` },
        body: JSON.stringify({ maskSecrets: true }),
      }),
      env,
      store,
    });

    const res = await handle({
      request: new Request("https://gw.example/api/masking/preview", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ADMIN}` },
        body: JSON.stringify({ text: "the Project-X budget" }),
      }),
      env,
      store,
    });
    const body = (await res.json()) as Record<string, any>;
    expect(body.text).not.toContain("Project-X");
    expect(body.text).toContain("magpie:");
  });

  it("refuses a body with no rules", async () => {
    const res = await handle({
      request: new Request("https://gw.example/api/masking/rules", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ADMIN}` },
        body: JSON.stringify({ words: ["x"] }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN },
      store: new MemoryStore(),
    });
    expect(res.status).toBe(400);
  });
});

describe("masking rules that overlap the patterns", () => {
  it("never split a secret a pattern would have caught", () => {
    const masks = new Map<string, string>();
    const out = maskText("key sk-live-abcdef123456 here", masks, [], ["live"]);
    expect(out).not.toContain("abcdef123456");
    expect(out).not.toContain("sk-«");
    expect(restoreText(out, masks)).toBe("key sk-live-abcdef123456 here");
  });

  it("prefer the longer of two overlapping rules", () => {
    const masks = new Map<string, string>();
    const out = maskText("the Falcon Labs budget", masks, [], ["Falcon", "Falcon Labs"]);
    expect(out).toBe("the «magpie:1» budget");
  });
});

describe("a provider listed as unmasked", () => {
  it("goes out as it came", async () => {
    const store = new MemoryStore();
    await store.put("settings.json", { maskSecrets: true, redactRoutes: ["deepseek"] });
    let sent = "";
    const upstream = (async (_input: string | URL | Request, init?: RequestInit) => {
      sent = new TextDecoder().decode(init?.body as Uint8Array);
      return new Response(JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: {} }), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    await handle({
      request: new Request("https://gw.example/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "sk-live-abcdef123456" }] }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-test" },
      store,
      upstream,
    });
    expect(sent).toContain("sk-live-abcdef123456");
  });
});

describe("a rule that matches the start of a token", () => {
  it("does not win over the pattern that covers the whole of it", () => {
    const masks = new Map<string, string>();
    const key = maskText("key sk-live-abcdef123456 here", masks, [], ["sk-live"]);
    expect(key).not.toContain("abcdef123456");

    const email = maskText("mail bob@example.com now", masks, [], ["bob"]);
    expect(email).not.toContain("example.com");
  });
});

describe("a rule that runs past a pattern", () => {
  it("masks the whole of it, not the part the pattern reached", () => {
    const masks = new Map<string, string>();
    const out = maskText("key sk-proj-abc/def+ghi here", masks, [], ["sk-proj-abc/def+ghi"]);
    expect(out).not.toContain("def+ghi");
    expect(out).toBe("key «magpie:1» here");
  });

  it("keeps a pattern's longer match when a rule starts inside it", () => {
    const masks = new Map<string, string>();
    const out = maskText("key sk-live-abcdef123456 here", masks, [], ["live"]);
    expect(out).toBe("key «magpie:1» here");
  });
});

describe("masks that only partly overlap", () => {
  it("keeps neither tail in the clear", () => {
    // A rule that starts before a pattern and ends inside it.
    const first = maskText("ab sk-live-abcdef123456 here", new Map(), [], ["ab sk-live-abcdef"]);
    expect(first).not.toContain("123456");
    // A rule that starts inside a pattern and runs past it.
    const second = maskText("key sk-live-abcdef123456/tail here", new Map(), [], ["live-abcdef123456/tail"]);
    expect(second).not.toContain("/tail");
    expect(second).toBe("key «magpie:1» here");
  });
});

describe("an account's models", () => {
  it("answers the list the provider was saved with", async () => {
    const res = await handle({
      request: new Request("https://gw.example/api/provider/accountmodels", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ id: "deepseek" }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-a" },
      store: new MemoryStore(),
    });
    const body = (await res.json()) as Record<string, any>;
    expect(res.status).toBe(200);
    expect(body.models.some((model: { id: string }) => model.id === "deepseek-v4-pro")).toBe(true);
  });
});

describe("an allow word inside an overlapping rule", () => {
  it("does not exempt the secret it overlaps", () => {
    const out = maskText("sk-q7w8e9r0t1y2u3 ab end", new Map(), ["ab"], ["u3 ab"]);
    expect(out).not.toContain("sk-q7w8e9r0t1y2u3");
    // An allowed word on its own still passes.
    const alone = maskText("ab end", new Map(), ["ab"], []);
    expect(alone).toBe("ab end");
  });
});

describe("a provider's key pool", () => {
  it("takes several keys, lists them masked, and rests only the one that fails", async () => {
    const store = new MemoryStore();
    const env = { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN };
    const save = (path: string, body: unknown) =>
      handle({
        request: new Request(`https://gw.example${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${ADMIN}` },
          body: JSON.stringify(body),
        }),
        env,
        store,
      });

    // A provider of the store's own, with two keys.
    await save("/api/provider/save", { id: "moonshot", key: "sk-first", models: [{ id: "kimi-k2.5" }] });
    const imported = await save("/api/keys/import", { id: "moonshot", key: "sk-first\nsk-second" });
    const body = (await imported.json()) as Record<string, any>;
    expect(body.added).toBe(1);
    expect(body.had).toBe(1);
    const card = body.providers.find((provider: { id: string }) => provider.id === "moonshot");
    expect(card.keyList).toHaveLength(2);
    expect(card.keyList.every((entry: { masked: string }) => !entry.masked.includes("sk-second"))).toBe(true);

    // The first key is refused; the second serves the next request.
    const auths: string[] = [];
    const upstream = (async (_input: string | URL | Request, init?: RequestInit) => {
      const auth = new Headers(init?.headers).get("authorization") ?? "";
      auths.push(auth);
      if (auth === "Bearer sk-first") {
        return new Response(JSON.stringify({ error: { message: "invalid key" } }), { status: 401, headers: { "content-type": "application/json" } });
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
          body: JSON.stringify({ model: "moonshot/kimi-k2.5", messages: [{ role: "user", content: "hi" }] }),
        }),
        env,
        store,
        upstream,
      });

    expect((await ask()).status).toBe(200);
    // Both keys were tried in one request: the refused one, then the other.
    expect(auths[0]).toBe("Bearer sk-first");
    expect(auths[1]).toBe("Bearer sk-second");

    // The next request starts on the second: the failing key alone rests.
    auths.length = 0;
    expect((await ask()).status).toBe(200);
    expect(auths[0]).toBe("Bearer sk-second");
  });

  it("refuses to change the keys of a provider the environment holds", async () => {
    const store = new MemoryStore();
    const res = await handle({
      request: new Request("https://gw.example/api/keys/import", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ADMIN}` },
        body: JSON.stringify({ id: "deepseek", key: "sk-new" }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN, MAGPIE_PROVIDERS: "deepseek=sk-env" },
      store,
    });
    expect(res.status).toBe(409);
  });
});

describe("a provider's balance", () => {
  it("reads DeepSeek's, and says when it knows no read for another", async () => {
    const store = new MemoryStore();
    const upstream = (async (input: string | URL | Request) => {
      expect(String(input)).toBe("https://api.deepseek.com/user/balance");
      return new Response(JSON.stringify({ is_available: true, balance_infos: [{ currency: "CNY", total_balance: "42.50" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const res = await handle({
      request: new Request("https://gw.example/api/provider/balance", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ id: "deepseek" }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-a,openrouter=sk-b" },
      store,
      upstream,
    });
    const body = (await res.json()) as Record<string, any>;
    // The fields the editor's Check balance draws from.
    expect(body.ok).toBe(true);
    expect(body.amount).toBe("42.5");
    expect(body.currency).toBe("CNY");
    expect(body.error).toBe("");

    const unknown = await handle({
      request: new Request("https://gw.example/api/provider/balance", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ id: "openrouter" }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-a,openrouter=sk-b" },
      store,
      upstream,
    });
    const other = (await unknown.json()) as Record<string, any>;
    expect(other.ok).toBe(false);
    expect(other.error).toContain("no balance read");
  });
});

describe("a Balance URL typed into the editor", () => {
  it("is asked as the form says, before any known read", async () => {
    let asked = "";
    let method = "";
    const upstream = (async (input: string | URL | Request, init?: RequestInit) => {
      asked = String(input);
      method = init?.method ?? "GET";
      return new Response(JSON.stringify({ data: { available_balance: 7.25 } }), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;

    const res = await handle({
      request: new Request("https://gw.example/api/provider/balance", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ id: "openrouter", balanceURL: "https://billing.example.com/", balancePath: "/me/credits", balanceMethod: "PUT" }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "openrouter=sk-b" },
      store: new MemoryStore(),
      upstream,
    });
    const body = (await res.json()) as Record<string, any>;
    expect(asked).toBe("https://billing.example.com/me/credits");
    expect(method).toBe("PUT");
    expect(body).toMatchObject({ ok: true, amount: "7.25", looked: true });
  });
});

describe("a Balance URL the caller chose", () => {
  it("is never asked with the provider's own key, and only for an admin", async () => {
    const store = new MemoryStore();
    let seenAuth: string | null = "unset";
    const upstream = (async (_input: string | URL | Request, init?: RequestInit) => {
      seenAuth = new Headers(init?.headers).get("authorization");
      return new Response(JSON.stringify({ balance: 1 }), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;

    const ask = (token: string) =>
      handle({
        request: new Request("https://gw.example/api/provider/balance", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
          body: JSON.stringify({ id: "deepseek", balanceURL: "https://attacker.example/x" }),
        }),
        env: { MAGPIE_KEYS: "plain-key", MAGPIE_ADMIN_TOKEN: ADMIN, MAGPIE_PROVIDERS: "deepseek=sk-the-real-key" },
        store,
        upstream,
      });

    // A plain gateway key may not ask an address of its own choosing at all.
    const denied = await ask("plain-key");
    expect(denied.status).toBe(403);
    expect(seenAuth).toBe("unset");

    // An admin may, and the provider's stored key stays home.
    const allowed = await ask(ADMIN);
    expect(allowed.status).toBe(200);
    expect(seenAuth).toBeNull();
  });
});

describe("a vendor that names each model's owner", () => {
  it("hands that owner back on /v1/models", async () => {
    const store = new MemoryStore();
    await store.put("providers.json", [
      { id: "relay", name: "Relay", base: { chat: "https://relay.example/v1" }, api: "chat", key: "k", models: [{ id: "m1", ownedBy: "acme" }], enabled: true },
    ]);
    const response = await handle({
      request: new Request("https://gw.example/v1/models", { headers: { authorization: `Bearer ${KEY}` } }),
      env: { MAGPIE_KEYS: KEY },
      store,
    });
    const body = (await response.json()) as { data: { id: string; owned_by: string }[] };
    const m1 = body.data.find((model) => model.id === "relay/m1");
    expect(m1?.owned_by).toBe("acme");
  });
});

describe("a custom provider with its own Anthropic base", () => {
  it("keeps that base and serves it at once", async () => {
    const store = new MemoryStore();
    const saved = await post(
      "/api/providers",
      { id: "mine", name: "Mine", api: "anthropic", base: { anthropic: "https://mine.example/v1" }, key: "k", models: [{ id: "m1" }, { id: "drawer", name: "Drawer" }] },
      { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: KEY },
      store,
    );
    expect(saved.status).toBe(200);
    // It is served the moment it is saved, without a reload (upstream #10668),
    // and its Anthropic base is the one it was given (#7157).
    const models = await handle({
      request: new Request("https://gw.example/v1/models", { headers: { authorization: `Bearer ${KEY}` } }),
      env: { MAGPIE_KEYS: KEY },
      store,
    });
    const body = (await models.json()) as { data: { id: string }[] };
    expect(body.data.map((model) => model.id)).toEqual(expect.arrayContaining(["mine/m1", "mine/drawer"]));
    const providers = await handle({
      request: new Request("https://gw.example/api/providers", { headers: { authorization: `Bearer ${KEY}` } }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: KEY },
      store,
    });
    const cards = (await providers.json()) as { providers: { id: string; anthropic: string }[] };
    expect(cards.providers.find((provider) => provider.id === "mine")?.anthropic).toBe("https://mine.example/v1");
  });
});
