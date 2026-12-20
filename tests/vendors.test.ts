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
