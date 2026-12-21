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
    expect(body.gatewayMode).toBe(true);
    expect(body.gatewayWhy).toContain("gateway only");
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
  it("lists the built-ins and says which cannot run on a server", async () => {
    const res = await get("/api/plugins");
    const body = (await res.json()) as Record<string, any>;
    const byId = new Map<string, Record<string, any>>(body.plugins.map((plugin: Record<string, any>) => [plugin.id as string, plugin]));
    expect(byId.get("redact")?.unavailable).toBeUndefined();
    expect(byId.get("library")?.unavailable).toContain("machine");
    expect(byId.get("sessions")?.unavailable).toContain("machine");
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
  it("says so in the UI's own error shape", async () => {
    const res = await get("/api/davsync/preview");
    expect(res.status).toBe(501);
    const body = (await res.json()) as Record<string, any>;
    expect(body.code).toBe("not_on_server");
    expect(body.error).toContain("davsync/preview");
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

  it("keeps the order the page arranges", async () => {
    const store = new MemoryStore();
    const res = await post(
      "/api/providers/arrange",
      { order: ["moonshot", "deepseek"] },
      { ...adminEnv(), MAGPIE_PROVIDERS: "deepseek=sk-a,moonshot=sk-b" },
      store,
    );
    const body = (await res.json()) as Record<string, any>;
    expect(body.order).toEqual(["moonshot", "deepseek"]);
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
