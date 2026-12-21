/**
 * A key held to a budget: what it has used decides whether the next request
 * goes out.
 */
import { describe, expect, it } from "vitest";
import { handle } from "../cloud-functions/lib/app.js";
import { MemoryStore } from "../cloud-functions/lib/store.js";
import { seedRow } from "./helpers/ledger.js";

const ADMIN = "admin-token";
const NOW = Date.UTC(2026, 11, 21, 12);

function env(): Record<string, string> {
  return { MAGPIE_KEYS: "plain-key", MAGPIE_ADMIN_TOKEN: ADMIN, MAGPIE_PROVIDERS: "deepseek=sk-test" };
}

function call(path: string, init: RequestInit = {}, store = new MemoryStore(), token = ADMIN): Promise<Response> {
  return handle({
    now: () => NOW,
    request: new Request(`https://gw.example${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    }),
    env: env(),
    store,
    upstream: (async () =>
      new Response(JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch,
  });
}

function ask(store: MemoryStore): Promise<Response> {
  return call("/v1/chat/completions", { method: "POST", body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "hi" }] }) }, store, "plain-key");
}

describe("a key's budget", () => {
  it("refuses the request once the tokens are used up", async () => {
    const store = new MemoryStore();
    const id = "k_plain"; // the id a stored key gets, set below
    await store.put("keys.json", [{ id, token: "plain-key", enabled: true, used: 0, budget: { tokens: 100 } }]);

    // 120 tokens in the window's window: nothing left.
    await seedRow(store, { id: "r1", at: NOW - 60_000, callerKeyId: id, keyId: "pk", provider: "deepseek", model: "deepseek-v4-pro", status: 200, inTokens: 100, outTokens: 20, agent: "claude", millis: 10 });

    const res = await ask(store);
    expect(res.status).toBe(429);
    const body = (await res.json()) as Record<string, any>;
    expect(body.error.message).toContain("tokens");
  });

  it("lets the request through under the cap, and sets a cap from the page", async () => {
    const store = new MemoryStore();
    const id = "k_plain";
    await store.put("keys.json", [{ id, token: "plain-key", enabled: true, used: 0, budget: { tokens: 1000 } }]);
    await seedRow(store, { id: "r1", at: NOW - 60_000, callerKeyId: id, keyId: "pk", provider: "deepseek", model: "deepseek-v4-pro", status: 200, inTokens: 10, outTokens: 2, agent: "claude", millis: 10 });
    expect((await ask(store)).status).toBe(200);

    const set = await call("/api/caller-keys/budget-key", { method: "POST", body: JSON.stringify({ id, tokens: 5, cost: 1.5, windowHours: 12 }) }, store);
    const body = (await set.json()) as Record<string, any>;
    const key = body.keys.find((entry: { id: string }) => entry.id === id);
    expect(key.budget).toMatchObject({ tokens: 5, cost: 1.5, windowHours: 12 });

    // Five tokens now: the next request is refused.
    expect((await ask(store)).status).toBe(429);
  });
});

describe("a budget counts the key's own spend", () => {
  it("adds up the turns that key asked for, and no one else's", async () => {
    const store = new MemoryStore();
    const mine = "k_mine";
    const other = "k_other";
    await store.put("keys.json", [{ id: mine, token: "plain-key", enabled: true, used: 0, budget: { tokens: 100 } }]);

    // Another key's spend does not count against this one.
    await seedRow(store, { id: "r1", at: NOW - 60_000, callerKeyId: other, provider: "deepseek", model: "deepseek-v4-pro", status: 200, inTokens: 5000, outTokens: 5000, agent: "claude", millis: 1 });
    expect((await ask(store)).status).toBe(200);

    // Its own does.
    await seedRow(store, { id: "r2", at: NOW - 30_000, callerKeyId: mine, provider: "deepseek", model: "deepseek-v4-pro", status: 200, inTokens: 90, outTokens: 20, agent: "claude", millis: 1 });
    expect((await ask(store)).status).toBe(429);
  });
});
