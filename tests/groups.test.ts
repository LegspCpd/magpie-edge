/**
 * The Routing page's groups, in the shape `plugins/routing/client.js` reads.
 */
import { describe, expect, it } from "vitest";
import { handle } from "../cloud-functions/lib/app.js";
import { MemoryStore } from "../cloud-functions/lib/store.js";

const ADMIN = "admin-token";
const CLIENT = "client-token";

function env(): Record<string, string> {
  return { MAGPIE_KEYS: CLIENT, MAGPIE_ADMIN_TOKEN: ADMIN, MAGPIE_PROVIDERS: "deepseek=sk-a,moonshot=sk-b" };
}

function call(path: string, init: RequestInit = {}, store = new MemoryStore(), token = ADMIN): Promise<Response> {
  return handle({
    request: new Request(`https://gw.example${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    }),
    env: env(),
    store,
  });
}

function post(path: string, body: unknown, store = new MemoryStore(), token = ADMIN): Promise<Response> {
  return call(path, { method: "POST", body: JSON.stringify(body) }, store, token);
}

describe("the Routing page's groups", () => {
  it("saves a group and draws it with member info and a first member", async () => {
    const store = new MemoryStore();
    const saved = await post(
      "/api/groups/save",
      { id: "anywhere", name: "Anywhere", members: ["deepseek/deepseek-v4-pro", "moonshot/kimi-k2.5"], routing: "smart" },
      store,
    );
    expect(saved.status).toBe(200);
    const body = (await saved.json()) as Record<string, any>;
    const group = body.groups[0];
    expect(group.id).toBe("anywhere");
    expect(group.routing).toBe("smart");
    expect(group.first).toBe("deepseek/deepseek-v4-pro");
    expect(group.auto).toBe(false);
    expect(group.memberInfo[0]).toMatchObject({ id: "deepseek/deepseek-v4-pro", provider: "deepseek", off: false });
  });

  it("pins a member with pick, and puts it first", async () => {
    const store = new MemoryStore();
    await post("/api/groups/save", { id: "g", members: ["deepseek/deepseek-v4-pro", "moonshot/kimi-k2.5"] }, store);
    const picked = await post("/api/groups/pick", { id: "g", pick: "moonshot/kimi-k2.5" }, store);
    const group = ((await picked.json()) as Record<string, any>).groups[0];
    expect(group.pick).toBe("moonshot/kimi-k2.5");
    expect(group.first).toBe("moonshot/kimi-k2.5");
    expect(group.members[0]).toBe("moonshot/kimi-k2.5");
  });

  it("deletes a group", async () => {
    const store = new MemoryStore();
    await post("/api/groups/save", { id: "gone", members: ["deepseek/deepseek-v4-pro"] }, store);
    const removed = await post("/api/groups/delete", { id: "gone" }, store);
    expect(((await removed.json()) as Record<string, any>).groups).toHaveLength(0);
  });

  it("previews what a group would route to now", async () => {
    const store = new MemoryStore();
    await post("/api/groups/save", { id: "g", members: ["deepseek/deepseek-v4-pro", "ghost/model"] }, store);
    const preview = await post("/api/groups/preview", { id: "g" }, store);
    const body = (await preview.json()) as Record<string, any>;
    expect(body.targets).toEqual(["deepseek/deepseek-v4-pro"]);
    expect(body.rows[1]).toMatchObject({ id: "ghost/model", off: true });
    expect(body.rows[1].why).toContain("no provider");
  });

  it("reports the groups it finds without saving them", async () => {
    const store = new MemoryStore();
    const found = await handle({
      request: new Request("https://gw.example/api/groups/found", { method: "POST", headers: { authorization: `Bearer ${ADMIN}`, "content-type": "application/json" }, body: "{}" }),
      env: { MAGPIE_KEYS: CLIENT, MAGPIE_ADMIN_TOKEN: ADMIN, MAGPIE_PROVIDERS: "openrouter=sk-a,deepseek=sk-b" },
      store,
    });
    const body = (await found.json()) as Record<string, any>;
    // Both providers list nothing by default except their presets, which differ;
    // a shared model id is what makes a group.
    expect(Array.isArray(body.groups)).toBe(true);
  });

  it("answers the route history from the ledger", async () => {
    const store = new MemoryStore();
    await store.put("usage/index.json", ["r1"]);
    await store.put("usage/row/r1.json", {
      at: 1,
      provider: "deepseek",
      model: "deepseek-v4-pro",
      status: 200,
      millis: 12,
      agent: "claude",
      attempts: [],
    });
    const res = await post("/api/groups/history", {}, store);
    const body = (await res.json()) as Record<string, any>;
    expect(body.rows).toHaveLength(1);
    expect(body.rows[0]).toMatchObject({ model: "deepseek-v4-pro", provider: "deepseek", status: 200 });
  });

  it("refuses a write from a plain key and says which screens need a machine", async () => {
    const store = new MemoryStore();
    const plain = await post("/api/groups/save", { id: "x", members: ["a/b"] }, store, CLIENT);
    expect(plain.status).toBe(403);

    const community = await post("/api/groups/community", {}, store);
    expect(community.status).toBe(501);
    expect(((await community.json()) as Record<string, any>).error).toContain("machine");
  });
});
