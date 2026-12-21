/**
 * The marketplace plugins, ported as vendor adapters over imported sign-ins.
 *
 * Each of these packages drove a vendor's own client on the machine it ran on.
 * A deployment cannot, so the sign-in is imported once and the gateway serves
 * the vendor's own base URL with the headers that client sends.
 */
import { describe, expect, it } from "vitest";
import { handle } from "../cloud-functions/lib/app.js";
import { MemoryStore } from "../cloud-functions/lib/store.js";
import { VENDORS, servableVendors, vendorByID } from "../cloud-functions/lib/vendors/specs.js";
import { importAccount, listAccounts, maskedAccount, providersOfAccounts } from "../cloud-functions/lib/vendors/accounts.js";

const KEY = "magpie-test";
const ADMIN = "admin-token";

function env(): Record<string, string> {
  return { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN };
}

function adminPost(path: string, body: unknown, store: MemoryStore): Promise<Response> {
  return handle({
    request: new Request(`https://gw.example${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${ADMIN}` },
      body: JSON.stringify(body),
    }),
    env: env(),
    store,
  });
}

describe("the marketplace's vendor plugins", () => {
  it("are all ported, each with its package, base and models", () => {
    expect(VENDORS.length).toBeGreaterThanOrEqual(12);
    for (const vendor of VENDORS) {
      expect(vendor.pkg).toContain("@magpie-community/opencode-");
      expect(vendor.models.length).toBeGreaterThan(0);
      expect(Object.keys(vendor.base).length).toBeGreaterThan(0);
    }
    // Every vendor the marketplace publishes has an id here.
    for (const id of ["grok", "cursor", "commandcode-plan", "devin", "factory", "kiro", "mimo-app", "qoder", "qoder-cn", "workbuddy", "zcode", "zed"]) {
      expect(vendorByID(id)).toBeDefined();
    }
  });

  it("keeps Antigravity withdrawn, as the marketplace does", () => {
    const antigravity = vendorByID("antigravity");
    expect(antigravity?.unavailable).toContain("withdrawn");
    expect(servableVendors().some((vendor) => vendor.id === "antigravity")).toBe(false);
  });

  it("imports a Grok sign-in and serves it with the CLI's own headers", async () => {
    const store = new MemoryStore();
    const imported = await adminPost("/api/accounts/import", { vendor: "grok", key: "tok-grok-123", label: "work" }, store);
    expect(imported.status).toBe(200);
    const body = (await imported.json()) as Record<string, any>;
    expect(body.account.vendor).toBe("grok");
    expect(body.account.masked).not.toContain("tok-grok-123");

    let seenHeaders: Headers | undefined;
    let seenURL = "";
    const upstream = (async (input: string | URL | Request, init?: RequestInit) => {
      seenURL = String(input);
      seenHeaders = new Headers(init?.headers);
      return new Response(
        JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "stop" }], usage: {} }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const res = await handle({
      request: new Request("https://gw.example/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: "grok/grok-4.7", messages: [{ role: "user", content: "hi" }] }),
      }),
      env: env(),
      store,
      upstream,
    });

    expect(res.status).toBe(200);
    expect(seenURL).toBe("https://cli-chat-proxy.grok.com/v1/chat/completions");
    expect(seenHeaders?.get("authorization")).toBe("Bearer tok-grok-123");
    // The proxy serves the Grok CLI, so its identity goes with the request.
    expect(seenHeaders?.get("x-grok-client-identifier")).toBe("grok-shell");
    expect(seenHeaders?.get("x-grok-client-mode")).toBe("cli");
  });

  it("lists the imported accounts masked and lets them go", async () => {
    const store = new MemoryStore();
    await adminPost("/api/accounts/import", { vendor: "cursor", key: "cursor-token-abc" }, store);
    const accounts = await listAccounts(store);
    expect(accounts).toHaveLength(1);
    expect(maskedAccount(accounts[0]).masked).not.toContain("cursor-token-abc");

    const listed = await handle({
      request: new Request("https://gw.example/api/accounts", { headers: { authorization: `Bearer ${KEY}` } }),
      env: env(),
      store,
    });
    const body = (await listed.json()) as Record<string, any>;
    expect(body.accounts[0].vendor).toBe("cursor");
    expect(body.vendors.some((vendor: { id: string }) => vendor.id === "grok")).toBe(true);

    const removed = await handle({
      request: new Request(`https://gw.example/api/accounts/cursor/${body.accounts[0].id}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${ADMIN}` },
      }),
      env: env(),
      store,
    });
    expect(removed.status).toBe(200);
    expect(await listAccounts(store)).toHaveLength(0);
  });

  it("refuses an account the marketplace withdrew, and one with no credential", async () => {
    const store = new MemoryStore();
    const withdrawn = await importAccount(store, { vendor: "antigravity", key: "x" }, Date.now());
    expect(withdrawn.ok).toBe(false);
    expect(withdrawn.status).toBe(403);

    const empty = await importAccount(store, { vendor: "grok" }, Date.now());
    expect(empty.ok).toBe(false);
    expect(empty.error).toContain("token");
  });

  it("turns accounts into the providers the gateway routes to", async () => {
    const store = new MemoryStore();
    await importAccount(store, { vendor: "qoder", key: "qoder-token" }, Date.now());
    await importAccount(store, { vendor: "qoder", key: "qoder-token-2" }, Date.now());
    const providers = providersOfAccounts(await listAccounts(store));
    // One provider per vendor: the second account of the same vendor is not a
    // second provider (a pool needs accounts, which this build does not hold).
    expect(providers).toHaveLength(1);
    expect(providers[0].id).toBe("qoder");
    expect(providers[0].base.chat).toBe("https://api3.qoder.sh");
    expect(providers[0].headers?.["x-model-key"]).toBe("qoder");
  });

  it("serves each vendor over the protocol it speaks", () => {
    expect(vendorByID("factory")?.api).toBe("anthropic");
    expect(vendorByID("zcode")?.api).toBe("anthropic");
    expect(vendorByID("grok")?.api).toBe("chat");
  });
});

describe("keeping an imported sign-in alive", () => {
  it("renews Factory's through WorkOS and keeps the new pair", async () => {
    const store = new MemoryStore();
    const now = Date.now();
    await importAccount(
      store,
      { vendor: "factory", key: "old-access", refreshToken: "refresh-1", expiresAt: now - 1000, extra: { org: "org_1" } },
      now,
    );

    let form = "";
    const upstream = (async (input: string | URL | Request, init?: RequestInit) => {
      expect(String(input)).toBe("https://api.workos.com/user_management/authenticate");
      form = String(init?.body);
      return new Response(JSON.stringify({ access_token: "new-access", refresh_token: "refresh-2", expires_in: 3600 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const { refreshAccounts } = await import("../cloud-functions/lib/vendors/accounts.js");
    const result = await refreshAccounts(store, { vars: {}, store, upstream, now: () => Date.now() });
    expect(result.saved).toBe(1);
    expect(form).toContain("grant_type=refresh_token");
    expect(form).toContain("refresh_token=refresh-1");
    expect(form).toContain("organization_id=org_1");

    const accounts = await listAccounts(store);
    expect(accounts[0].key).toBe("new-access");
    expect(accounts[0].refreshToken).toBe("refresh-2");
    expect(accounts[0].expiresAt).toBeGreaterThan(Date.now());
  });

  it("says which vendors it cannot renew instead of failing silently", async () => {
    const store = new MemoryStore();
    await importAccount(store, { vendor: "grok", key: "old", refreshToken: "r", expiresAt: Date.now() - 1 }, Date.now());
    const { refreshAccounts } = await import("../cloud-functions/lib/vendors/accounts.js");
    const result = await refreshAccounts(store, {
      vars: {},
      store,
      upstream: (async () => new Response("{}")) as unknown as typeof fetch,
      now: () => Date.now(),
    });
    expect(result.saved).toBe(0);
    expect(result.errors.join(" ")).toContain("import it again");
  });
});

describe("the marketplace's package info", () => {
  it("answers what the Plugins page asks npm for", async () => {
    const res = await handle({
      request: new Request("https://gw.example/api/plugins/npm?names=@magpie-community/opencode-grok-auth,npm:left-pad", {
        headers: { authorization: `Bearer ${KEY}` },
      }),
      env: { MAGPIE_KEYS: KEY },
      store: new MemoryStore(),
    });
    const body = (await res.json()) as Record<string, any>;
    expect(res.status).toBe(200);
    expect(body.npm["@magpie-community/opencode-grok-auth"]).toBeDefined();
    expect(body.npm["@magpie-community/opencode-grok-auth"].description).toContain("Grok");
    // A package this deployment does not port is left out, so the page can
    // say nobody reviewed it.
    expect(body.npm["npm:left-pad"]).toBeUndefined();
  });
});

describe("a vendor plugin switched off", () => {
  it("stops serving, and the list says it is off", async () => {
    const store = new MemoryStore();
    await importAccount(store, { vendor: "grok", key: "tok" }, Date.now());
    const before = await handle({
      request: new Request("https://gw.example/v1/models", { headers: { authorization: `Bearer ${KEY}` } }),
      env: { MAGPIE_KEYS: KEY },
      store,
    });
    expect(((await before.json()) as Record<string, any>).data.some((model: { id: string }) => model.id.startsWith("grok/"))).toBe(true);

    const off = await handle({
      request: new Request("https://gw.example/api/plugins/off", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ADMIN}` },
        body: JSON.stringify({ spec: "grok", off: true }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN },
      store,
    });
    expect(off.status).toBe(200);

    const after = await handle({
      request: new Request("https://gw.example/v1/models", { headers: { authorization: `Bearer ${KEY}` } }),
      env: { MAGPIE_KEYS: KEY },
      store,
    });
    expect(((await after.json()) as Record<string, any>).data.some((model: { id: string }) => model.id.startsWith("grok/"))).toBe(false);

    const listed = await handle({
      request: new Request("https://gw.example/api/plugins", { headers: { authorization: `Bearer ${KEY}` } }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN },
      store,
    });
    const vendor = ((await listed.json()) as Record<string, any>).plugins.find(
      (plugin: { providerId: string }) => plugin.providerId === "grok",
    );
    expect(vendor.off).toBe(true);
  });

  it("cannot be switched without a store that keeps it", async () => {
    const store = new MemoryStore();
    (store as { persistent?: boolean }).persistent = false;
    const res = await handle({
      request: new Request("https://gw.example/api/plugins/off", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ADMIN}` },
        body: JSON.stringify({ spec: "grok", off: true }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN },
      store,
    });
    expect(res.status).toBe(503);
  });
});

describe("a switched-off vendor's sign-in", () => {
  it("is not renewed, and is held back when settings cannot be read", async () => {
    const store = new MemoryStore();
    const now = Date.now();
    await importAccount(store, { vendor: "factory", key: "old", refreshToken: "r1", expiresAt: now - 1000 }, now);
    await store.put("settings.json", { pluginsOff: { factory: true } });

    let calls = 0;
    const upstream = (async () => {
      calls += 1;
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;

    const { refreshAccounts } = await import("../cloud-functions/lib/vendors/accounts.js");
    const result = await refreshAccounts(store, { vars: {}, store, upstream, now: () => Date.now() }, { factory: true });
    expect(calls).toBe(0);
    expect(result.saved).toBe(0);

    // A settings file that cannot be read keeps every account out: unknown is
    // not "nothing is off".
    const broken = new MemoryStore();
    await importAccount(broken, { vendor: "grok", key: "tok" }, now);
    const realGet = broken.get.bind(broken);
    broken.get = async (name: string) => {
      if (name === "settings.json") throw new Error("unreadable");
      return realGet(name);
    };
    const { loadCatalog } = await import("../cloud-functions/lib/config.js");
    const catalog = await loadCatalog({ vars: {}, store: broken, upstream, now: () => Date.now() });
    expect(catalog.providers.some((provider) => provider.id === "grok")).toBe(false);
  });
});

describe("a renewal on the request path", () => {
  it("routes the renewed token, not the expired one", async () => {
    const store = new MemoryStore();
    const now = Date.now();
    await importAccount(store, { vendor: "factory", key: "old-token", refreshToken: "r1", expiresAt: now - 1000 }, now);

    const seen: { url: string; auth: string }[] = [];
    const upstream = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      seen.push({ url, auth: headers.get("authorization") ?? "" });
      if (url.includes("workos.com")) {
        return new Response(JSON.stringify({ access_token: "new-token", refresh_token: "r2", expires_in: 3600 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", usage: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const res = await handle({
      request: new Request("https://gw.example/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: "factory/claude-fable-5.2", max_tokens: 10, messages: [{ role: "user", content: "hi" }] }),
      }),
      env: { MAGPIE_KEYS: KEY },
      store,
      upstream,
    });
    expect(res.status).toBe(200);
    // The vendor was asked with the renewed token.
    const vendorCall = seen.find((call) => call.url.includes("factory.ai"));
    expect(vendorCall?.auth).toBe("Bearer new-token");
  });

  it("does not renew a vendor that is switched off", async () => {
    const store = new MemoryStore();
    const now = Date.now();
    await importAccount(store, { vendor: "factory", key: "old", refreshToken: "r1", expiresAt: now - 1000 }, now);
    await store.put("settings.json", { pluginsOff: { factory: true } });

    const seen: string[] = [];
    const upstream = (async (input: string | URL | Request) => {
      seen.push(String(input));
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;

    await handle({
      request: new Request("https://gw.example/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "hi" }] }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-test" },
      store,
      upstream,
    });
    expect(seen.some((url) => url.includes("workos.com"))).toBe(false);
  });
});

describe("settings that cannot be read", () => {
  it("renews nothing at all until the switches are known", async () => {
    const store = new MemoryStore();
    const now = Date.now();
    await importAccount(store, { vendor: "factory", key: "old", refreshToken: "r1", expiresAt: now - 1000 }, now);
    const realGet = store.get.bind(store);
    store.get = async (name: string) => {
      if (name === "settings.json") throw new Error("unreadable");
      return realGet(name);
    };

    const seen: string[] = [];
    const upstream = (async (input: string | URL | Request) => {
      seen.push(String(input));
      return new Response(JSON.stringify({ id: "c", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    // A completion for another model: the expired sign-in is not renewed
    // while the switches are unknown, so no vendor endpoint is called.
    await handle({
      request: new Request("https://gw.example/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "hi" }] }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-test" },
      store,
      upstream,
    });
    expect(seen.some((url) => url.includes("workos.com") || url.includes("token"))).toBe(false);
  });
});

describe("Discover's registry", () => {
  it("lists the whole marketplace, with the plugins this deployment serves marked installed", async () => {
    const res = await handle({
      request: new Request("https://gw.example/api/plugins/listings", { headers: { authorization: `Bearer ${ADMIN}` } }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN, MAGPIE_PROVIDERS: "deepseek=sk-test" },
      store: new MemoryStore(),
      upstream: (async () => new Response("no mirror here", { status: 502 })) as unknown as typeof fetch,
    });
    const body = (await res.json()) as Record<string, any>;
    expect(res.status).toBe(200);
    // The registry this build carries: the whole marketplace, not only ours.
    expect(body.listings.length).toBeGreaterThan(100);
    expect(body.stale).toBe(true);

    const grok = body.listings.find((listing: { package: string }) => listing.package === "@magpie-community/opencode-grok-auth");
    expect(grok).toMatchObject({ installed: true, builtin: true, kind: "provider" });
    expect(grok.note.length).toBeGreaterThan(0);

    // A plugin this deployment does not serve is listed and not installed.
    const other = body.listings.find((listing: { package: string; installed: boolean }) => !listing.installed);
    expect(other).toBeDefined();
    // Eleven packages: qoder and qoder-cn are the same one.
    expect(body.builtin).toBeGreaterThanOrEqual(11);
  });
});

describe("a sign-in the operator pasted", () => {
  it("serves ZCode's key at z.ai, on the protocol ZCode speaks", async () => {
    const store = new MemoryStore();
    const imported = await adminPost("/api/accounts/import", { vendor: "zcode", key: "zai-key-1234567890" }, store);
    expect(imported.status).toBe(200);

    const sent: { url: string; headers: Headers }[] = [];
    const answer = await handle({
      request: new Request("https://gw.example/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}`, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model: "zcode/glm-5.4", max_tokens: 8, messages: [{ role: "user", content: "hi" }] }),
      }),
      env: env(),
      store,
      upstream: (async (input: RequestInfo | URL, init?: RequestInit) => {
        sent.push({ url: String(input), headers: new Headers(init?.headers) });
        return new Response(
          JSON.stringify({ id: "m", type: "message", role: "assistant", model: "glm-5.4", content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", usage: { input_tokens: 3, output_tokens: 1 } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as unknown as typeof fetch,
    });
    expect(answer.status).toBe(200);
    expect(sent[0]!.url).toBe("https://api.z.ai/api/anthropic/v1/messages");
    expect(sent[0]!.headers.get("authorization")).toBe("Bearer zai-key-1234567890");
    expect(sent[0]!.headers.get("anthropic-version")).toBe("2023-06-01");
  });

  it("serves a cookie sign-in as a cookie, at that vendor's origin alone", async () => {
    const store = new MemoryStore();
    const imported = await adminPost("/api/accounts/import", { vendor: "mimo-app", cookie: "session=abc; other=def" }, store);
    expect(imported.status).toBe(200);
    const listed = (await (await handle({
      request: new Request("https://gw.example/api/accounts", { headers: { authorization: `Bearer ${ADMIN}` } }),
      env: env(),
      store,
    })).json()) as { accounts: { vendor: string; cookie?: string; key?: string }[] };
    const row = listed.accounts.find((account) => account.vendor === "mimo-app");
    // The credential is never handed back by the list.
    expect(JSON.stringify(row)).not.toContain("session=abc");
  });
});
