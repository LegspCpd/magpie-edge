/**
 * The admin's own login: the pages and everything that changes the deployment
 * are behind it, while an agent keeps its key.
 */
import { describe, expect, it } from "vitest";
import { handle } from "../cloud-functions/lib/app.js";
import { MemoryStore } from "../cloud-functions/lib/store.js";

const KEY = "magpie-test";
const USER = "owner@example.com";
const PASSWORD = "correct horse battery staple";
const NOW = Date.UTC(2026, 11, 21, 12);

function env(extra: Record<string, string> = {}): Record<string, string> {
  return {
    MAGPIE_KEYS: KEY,
    MAGPIE_PROVIDERS: "deepseek=sk-test",
    MAGPIE_ADMIN_USER: USER,
    MAGPIE_ADMIN_PASSWORD: PASSWORD,
    ...extra,
  };
}

function call(path: string, init: RequestInit = {}, store = new MemoryStore(), token = KEY, extra: Record<string, string> = {}): Promise<Response> {
  return handle({
    now: () => NOW,
    // No test reaches a vendor: the answer here is this deployment's own.
    upstream: (async () =>
      new Response(JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch,
    request: new Request(`https://gw.example${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init.headers ?? {}) },
    }),
    env: env(extra),
    store,
  });
}

async function signIn(store = new MemoryStore()): Promise<string> {
  const res = await call("/login", { method: "POST", body: JSON.stringify({ user: USER, password: PASSWORD }) }, store, "");
  const cookie = res.headers.get("set-cookie") ?? "";
  return cookie.split(";")[0] ?? "";
}

describe("the admin account", () => {
  it("stands in front of the pages until someone signs in", async () => {
    const store = new MemoryStore();
    const locked = await call("/api/state", {}, store);
    expect(locked.status).toBe(401);
    expect(((await locked.json()) as Record<string, any>).code).toBe("login_required");

    // A browser is sent to the page instead.
    const browser = await call("/api/state", { headers: { accept: "text/html" } }, store);
    expect(browser.status).toBe(303);
    expect(browser.headers.get("location")).toBe("/login");

    const page = await call("/login", {}, store, "");
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("<form");

    const cookie = await signIn(store);
    expect(cookie).toContain("magpie_session=");

    const opened = await call("/api/state", { headers: { cookie } }, store);
    expect(opened.status).toBe(200);

    // And the session says who it is.
    const session = (await (await call("/api/session", { headers: { cookie } }, store, "")).json()) as Record<string, any>;
    expect(session).toMatchObject({ signedIn: true, user: USER, loginRequired: true });
  });

  it("refuses a wrong user or a wrong password, and takes either name", async () => {
    const store = new MemoryStore();
    const wrong = await call("/login", { method: "POST", body: JSON.stringify({ user: USER, password: "nope" }) }, store, "");
    expect(wrong.status).toBe(401);
    const alsoWrong = await call("/login", { method: "POST", body: JSON.stringify({ user: "someone@example.com", password: PASSWORD }) }, store, "");
    expect(alsoWrong.status).toBe(401);

    // The login is an email here, and it is not case-sensitive.
    const upper = await call("/login", { method: "POST", body: JSON.stringify({ user: USER.toUpperCase(), password: PASSWORD }) }, store, "");
    expect(upper.status).toBe(200);
  });

  it("keeps an agent's wire API open to its gateway key", async () => {
    const store = new MemoryStore();
    const res = await call("/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "hi" }] }),
    }, store);
    // No session, and the key is what admits it: the request is routed, not
    // refused by the login.
    expect(res.status).toBe(200);
  });

  it("lets a signed-in browser reach the pages without a gateway key", async () => {
    const store = new MemoryStore();
    const cookie = await signIn(store);
    // The cookie alone: no key, no token.
    const res = await handle({
      now: () => NOW,
      request: new Request("https://gw.example/api/state", { headers: { cookie } }),
      env: env(),
      store,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, any>;
    expect(Array.isArray(body.agents)).toBe(true);
    expect(body.settings).toBeTypeOf("object");
  });

  it("takes the operator's token as well, for a program", async () => {
    const store = new MemoryStore();
    const res = await call("/api/state", {}, store, "adm-token", { MAGPIE_ADMIN_TOKEN: "adm-token" });
    expect(res.status).toBe(200);
  });

  it("answers no account, and no way in, when none is configured", async () => {
    const store = new MemoryStore();
    const res = await handle({
      now: () => NOW,
      request: new Request("https://gw.example/login"),
      env: { MAGPIE_KEYS: KEY },
      store,
    });
    expect(res.status).toBe(503);
    expect(await res.text()).toContain("MAGPIE_ADMIN_PASSWORD");

    // With no account the pages are open, as they were before this gate.
    const open = await handle({
      now: () => NOW,
      request: new Request("https://gw.example/api/state", { headers: { authorization: `Bearer ${KEY}` } }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-test" },
      store,
    });
    expect(open.status).toBe(200);
  });

  it("makes a caller wait after five wrong tries", async () => {
    const store = new MemoryStore();
    for (let i = 0; i < 5; i += 1) {
      const res = await call("/login", { method: "POST", body: JSON.stringify({ user: USER, password: "nope" }) }, store, "");
      expect(res.status).toBe(401);
    }
    const blocked = await call("/login", { method: "POST", body: JSON.stringify({ user: USER, password: PASSWORD }) }, store, "");
    expect(blocked.status).toBe(429);
    expect(((await blocked.json()) as Record<string, any>).error).toContain("too many tries");

    // Ten minutes later the right password works again.
    const later = await handle({
      now: () => NOW + 11 * 60_000,
      request: new Request("https://gw.example/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ user: USER, password: PASSWORD }),
      }),
      env: env(),
      store,
    });
    expect(later.status).toBe(200);
  });

  it("sends a browser that followed the logout link back to the form", async () => {
    const res = await call("/logout", { method: "GET" }, new MemoryStore(), "");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/login");
    expect(res.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  it("forgets the session on logout", async () => {
    const store = new MemoryStore();
    const cookie = await signIn(store);
    const out = await call("/logout", { method: "POST", headers: { cookie } }, store, "");
    expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
  });
});
