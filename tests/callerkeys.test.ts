/**
 * The Gateway page's keys, in the shapes `plugins/gateway/keys.js` reads.
 *
 * A key from `MAGPIE_KEYS` is the operator's environment: the page draws it,
 * and a write on it says to change the variable instead of writing a copy into
 * the store (which would keep it alive after the variable was removed).
 */
import { describe, expect, it } from "vitest";
import { handle } from "../cloud-functions/lib/app.js";
import { keyID } from "../cloud-functions/lib/keys.js";
import { MemoryStore } from "../cloud-functions/lib/store.js";

const ADMIN = "admin-token";
const CLIENT = "client-token";

function env(extra: Record<string, string> = {}): Record<string, string> {
  return { MAGPIE_KEYS: CLIENT, MAGPIE_ADMIN_TOKEN: ADMIN, MAGPIE_PROVIDERS: "deepseek=sk-test", ...extra };
}

function call(path: string, init: RequestInit = {}, store = new MemoryStore(), token = ADMIN, extra: Record<string, string> = {}): Promise<Response> {
  return handle({
    request: new Request(`https://gw.example${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init.headers ?? {}) },
    }),
    env: env(extra),
    store,
  });
}

function post(path: string, body: unknown, store = new MemoryStore(), token = ADMIN, extra: Record<string, string> = {}): Promise<Response> {
  return call(path, { method: "POST", body: JSON.stringify(body) }, store, token, extra);
}

/** A key the store holds, and its id. */
async function created(store: MemoryStore, name = "work"): Promise<string> {
  const res = await post("/api/caller-keys/add-key", { name }, store);
  const body = (await res.json()) as Record<string, any>;
  return body.created.id;
}

describe("the Gateway page's keys", () => {
  it("lists a key in the fields the page draws, never as its secret", async () => {
    const res = await call("/api/caller-keys");
    const body = (await res.json()) as Record<string, any>;
    expect(res.status).toBe(200);
    expect(Array.isArray(body.keys)).toBe(true);
    expect(body.accountNames).toBeTypeOf("object");
    expect(body.usageHidden).toBe(false);

    const key = body.keys[0];
    expect(key.id).toBe(keyID(CLIENT));
    expect(key.id).not.toContain("client-token");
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
    expect(body.keys.some((key: { name: string }) => key.name === "work laptop")).toBe(true);
    expect(body.created.secret).toMatch(/^magpie-[0-9a-f]{36}$/);

    const mine = await post("/api/caller-keys/add-key", { name: "mine", secret: "my-own-key" }, store);
    const mineBody = (await mine.json()) as Record<string, any>;
    expect(mineBody.created.secret).toBe("my-own-key");
    expect(mineBody.created.id).toBe(keyID("my-own-key"));
  });

  it("copies a key's secret to an admin, and to nobody else", async () => {
    const store = new MemoryStore();
    const id = keyID(CLIENT);
    const asAdmin = await post("/api/caller-keys/copy-key", { key: id, id }, store);
    expect(((await asAdmin.json()) as Record<string, any>).secret).toBe(CLIENT);

    const asClient = await post("/api/caller-keys/copy-key", { key: id, id }, store, CLIENT);
    expect(asClient.status).toBe(403);
  });

  it("renames, limits, pins and resets a stored key", async () => {
    const store = new MemoryStore();
    const id = await created(store);

    const renamed = await post("/api/caller-keys/rename-key", { id, name: "cli" }, store);
    expect(((await renamed.json()) as Record<string, any>).keys.find((key: { id: string }) => key.id === id).name).toBe("cli");

    const limited = await post("/api/caller-keys/limit-key", { id, limit: 25 }, store);
    expect(((await limited.json()) as Record<string, any>).keys.find((key: { id: string }) => key.id === id).limit).toBe(25);

    const models = await post("/api/caller-keys/models-key", { id, models: ["deepseek/deepseek-v4-pro"] }, store);
    expect(((await models.json()) as Record<string, any>).keys.find((key: { id: string }) => key.id === id).models).toEqual([
      "deepseek/deepseek-v4-pro",
    ]);

    const reset = await post("/api/caller-keys/reset-limit-key", { id }, store);
    expect(((await reset.json()) as Record<string, any>).keys.find((key: { id: string }) => key.id === id).used).toBe(0);
  });

  it("makes a stored key an admin, and the gateway honours it", async () => {
    const store = new MemoryStore();
    const id = await created(store);
    await post("/api/caller-keys/admin-key", { id, admin: true }, store);

    const secret = (await (await post("/api/caller-keys/copy-key", { id }, store)).json()) as Record<string, any>;
    const wrote = await post("/api/providers", { id: "moonshot", key: "sk-1" }, store, secret.secret);
    expect(wrote.status).toBe(200);
  });

  it("refuses to change a key the environment holds", async () => {
    const store = new MemoryStore();
    const id = keyID(CLIENT);
    for (const action of ["rename-key", "limit-key", "models-key", "admin-key", "off-key", "delete-key"]) {
      const res = await post(`/api/caller-keys/${action}`, { id, name: "x", limit: 1, models: [], admin: true, off: true }, store);
      expect(res.status, action).toBe(409);
      expect(((await res.json()) as Record<string, any>).error).toContain("MAGPIE_KEYS");
    }
  });

  it("deletes a stored key and leaves the environment's alone", async () => {
    const store = new MemoryStore();
    const id = await created(store);
    const res = await post("/api/caller-keys/delete-key", { id }, store);
    const body = (await res.json()) as Record<string, any>;
    expect(body.keys.some((key: { id: string }) => key.id === id)).toBe(false);
    expect(body.keys.some((key: { id: string }) => key.id === keyID(CLIENT))).toBe(true);
  });

  it("says which switches belong to a machine instead of pretending", async () => {
    const res = await post("/api/caller-keys/library-key", { id: "x", library: true });
    expect(res.status).toBe(501);
    expect(((await res.json()) as Record<string, any>).error).toContain("running on a machine");
  });

  it("answers the models a key may be limited to", async () => {
    const res = await call("/api/caller-keys/models");
    const body = (await res.json()) as Record<string, any>;
    expect(body.models.some((model: { id: string }) => model.id === "deepseek/deepseek-v4-pro")).toBe(true);
    expect(Array.isArray(body.groups)).toBe(true);
  });
});
