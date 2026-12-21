/**
 * The Gateway page's keys, in the shapes `plugins/gateway/keys.js` reads.
 */
import { describe, expect, it } from "vitest";
import { handle } from "../cloud-functions/lib/app.js";
import { MemoryStore } from "../cloud-functions/lib/store.js";

const ADMIN = "admin-token";
const CLIENT = "client-token";

function env(): Record<string, string> {
  return { MAGPIE_KEYS: CLIENT, MAGPIE_ADMIN_TOKEN: ADMIN, MAGPIE_PROVIDERS: "deepseek=sk-test" };
}

function call(path: string, init: RequestInit = {}, store = new MemoryStore(), token = ADMIN): Promise<Response> {
  return handle({
    request: new Request(`https://gw.example${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init.headers ?? {}) },
    }),
    env: env(),
    store,
  });
}

function post(path: string, body: unknown, store = new MemoryStore(), token = ADMIN): Promise<Response> {
  return call(path, { method: "POST", body: JSON.stringify(body) }, store, token);
}

describe("the Gateway page's keys", () => {
  it("lists a key in the fields the page draws", async () => {
    const res = await call("/api/caller-keys");
    const body = (await res.json()) as Record<string, any>;
    expect(res.status).toBe(200);
    expect(Array.isArray(body.keys)).toBe(true);
    expect(body.accountNames).toBeTypeOf("object");
    expect(body.usageHidden).toBe(false);

    const key = body.keys[0];
    expect(key.id).toBe(CLIENT.slice(0, 12));
    expect(key.off).toBe(false);
    expect(key.admin).toBe(false);
    expect(Array.isArray(key.models)).toBe(true);
    expect(key.limit).toBe(0);
    expect(key.spend).toBe(0);
  });

  it("creates a key with a secret of the page's own or a generated one", async () => {
    const store = new MemoryStore();
    const made = await post("/api/caller-keys/add-key", { name: "work laptop" }, store);
    const body = (await made.json()) as Record<string, any>;
    const created = body.keys.find((key: { name: string }) => key.name === "work laptop");
    expect(created).toBeDefined();
    // The secret is answered once, so the page's Copy has something to copy.
    expect(body.created.secret).toMatch(/^magpie-[0-9a-f]{36}$/);

    const mine = await post("/api/caller-keys/add-key", { name: "mine", secret: "my-own-key" }, store);
    const mineBody = (await mine.json()) as Record<string, any>;
    expect(mineBody.keys.some((key: { name: string }) => key.name === "mine")).toBe(true);
    expect(mineBody.created.secret).toBe("my-own-key");
  });

  it("copies a key's secret to an admin, and to nobody else", async () => {
    const store = new MemoryStore();
    const id = CLIENT.slice(0, 12);
    const asAdmin = await post("/api/caller-keys/copy-key", { key: id, id }, store);
    expect(((await asAdmin.json()) as Record<string, any>).secret).toBe(CLIENT);

    const asClient = await post("/api/caller-keys/copy-key", { key: id, id }, store, CLIENT);
    expect(asClient.status).toBe(403);
  });

  it("renames, limits and resets a key", async () => {
    const store = new MemoryStore();
    const id = CLIENT.slice(0, 12);
    const renamed = await post("/api/caller-keys/rename-key", { id, name: "cli" }, store);
    expect(((await renamed.json()) as Record<string, any>).keys[0].name).toBe("cli");

    const limited = await post("/api/caller-keys/limit-key", { id, limit: 25 }, store);
    expect(((await limited.json()) as Record<string, any>).keys[0].limit).toBe(25);

    const reset = await post("/api/caller-keys/reset-limit-key", { id }, store);
    expect(((await reset.json()) as Record<string, any>).keys[0].used).toBe(0);
  });

  it("makes a key an admin with admin-key, and the gateway honours it", async () => {
    const store = new MemoryStore();
    const id = CLIENT.slice(0, 12);
    await post("/api/caller-keys/admin-key", { id, admin: true }, store);

    // The same key may now write a provider.
    const wrote = await post("/api/providers", { id: "moonshot", key: "sk-1" }, store, CLIENT);
    expect(wrote.status).toBe(200);
  });

  it("limits a key to a model set with models-key", async () => {
    const store = new MemoryStore();
    const id = CLIENT.slice(0, 12);
    const limited = await post("/api/caller-keys/models-key", { id, models: ["deepseek/deepseek-v4-pro"] }, store);
    expect(((await limited.json()) as Record<string, any>).keys[0].models).toEqual(["deepseek/deepseek-v4-pro"]);
  });

  it("says which switches belong to a machine instead of pretending", async () => {
    const res = await post("/api/caller-keys/library-key", { id: "x", library: true });
    expect(res.status).toBe(501);
    const body = (await res.json()) as Record<string, any>;
    expect(body.error).toContain("running on a machine");
  });

  it("answers the models a key may be limited to", async () => {
    const res = await call("/api/caller-keys/models");
    const body = (await res.json()) as Record<string, any>;
    expect(body.models.some((model: { id: string }) => model.id === "deepseek/deepseek-v4-pro")).toBe(true);
    expect(Array.isArray(body.groups)).toBe(true);
  });
});
