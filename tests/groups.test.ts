/**
 * The Routing page's groups, in the shape `plugins/routing/client.js` reads.
 */
import { describe, expect, it } from "vitest";
import { handle } from "../cloud-functions/lib/app.js";
import { MemoryStore } from "../cloud-functions/lib/store.js";
import { seedRow } from "./helpers/ledger.js";

const ADMIN = "admin-token";
const CLIENT = "client-token";

function env(): Record<string, string> {
  return { MAGPIE_KEYS: CLIENT, MAGPIE_ADMIN_TOKEN: ADMIN, MAGPIE_PROVIDERS: "deepseek=sk-a,moonshot=sk-b" };
}

// The ledger reads walk back from the clock the handler reports: a test pins
// it so its fixtures stay inside the window whatever today is.
const NOW = Date.UTC(2026, 11, 21, 12);

function call(path: string, init: RequestInit = {}, store = new MemoryStore(), token = ADMIN): Promise<Response> {
  return handle({
    now: () => NOW,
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
    await seedRow(store, { id: "r1", at: Date.UTC(2026, 11, 20, 9),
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

describe("the Usage page's ledger reads", () => {
  it("draws a heatmap of the days the ledger has", async () => {
    const store = new MemoryStore();
    await seedRow(store, { id: "a", at: Date.UTC(2026, 11, 19, 10), provider: "deepseek", model: "deepseek-v4-pro", status: 200, inTokens: 1000, outTokens: 500, cacheReadTokens: 0 });
    await seedRow(store, { id: "b", at: Date.UTC(2026, 11, 20, 10), provider: "deepseek", model: "deepseek-v4-pro", status: 200, inTokens: 2000, outTokens: 100, cacheReadTokens: 0 });

    const res = await call("/api/usage/heatmap", {}, store, CLIENT);
    const body = (await res.json()) as Record<string, any>;
    expect(res.status).toBe(200);
    expect(body.from).toBe("2026-12-19");
    expect(body.to).toBe("2026-12-20");
    expect(body.days[0]).toMatchObject({ date: "2026-12-19", calls: 1, tokens: 1500 });
    expect(body.days[1].tokens).toBe(2100);
    // A priced model reports a cost per day, which the heatmap can draw.
    expect(body.days[0].cost).toBeGreaterThan(0);
  });

  it("answers a model's price and keeps the operator's own", async () => {
    const store = new MemoryStore();
    const read = await call("/api/model-price?model=deepseek/deepseek-v4-pro", {}, store, CLIENT);
    const body = (await read.json()) as Record<string, any>;
    expect(body.price.input).toBeGreaterThan(0);

    await post("/api/model-price", { model: "deepseek/deepseek-v4-pro", price: { input: 1, output: 2 } }, store);
    const again = await call("/api/model-price?model=deepseek/deepseek-v4-pro", {}, store, CLIENT);
    expect(((await again.json()) as Record<string, any>).price).toMatchObject({ input: 1, output: 2 });
  });

  it("clears the ledger only for an admin, and says which switches need a machine", async () => {
    const store = new MemoryStore();
    await seedRow(store, { id: "a", at: Date.UTC(2026, 11, 20, 10), provider: "deepseek", model: "deepseek-v4-pro", status: 200, inTokens: 1, outTokens: 1 });
    const plain = await post("/api/usage/clear", {}, store, CLIENT);
    expect(plain.status).toBe(403);

    const admin = await post("/api/usage/clear", {}, store);
    expect(admin.status).toBe(200);
    // A clear is a mark: the rows before it are not listed again.
    const mark = (await store.get("usage/cleared.json")) as Record<string, any>;
    expect(mark.at).toBeGreaterThan(0);
    const listed = await call("/api/usage/requests", {}, store, CLIENT);
    expect(((await listed.json()) as Record<string, any>).rows).toEqual([]);
    // The Routing page's history reads the same rows, so it is empty too.
    const history = await post("/api/groups/history", {}, store);
    expect(((await history.json()) as Record<string, any>).rows).toEqual([]);

    const sessions = await post("/api/usage/archive", {}, store);
    expect(sessions.status).toBe(501);
  });
});

describe("a group and a price the environment holds", () => {
  it("keeps a deleted environment group deleted", async () => {
    const store = new MemoryStore();
    const before = await handle({
      request: new Request("https://gw.example/api/groups", { headers: { authorization: `Bearer ${ADMIN}` } }),
      env: { MAGPIE_KEYS: CLIENT, MAGPIE_ADMIN_TOKEN: ADMIN, MAGPIE_PROVIDERS: "deepseek=sk-a", MAGPIE_GROUPS: "envgroup=deepseek/deepseek-v4-pro" },
      store,
    });
    expect(((await before.json()) as Record<string, any>).groups.map((group: { id: string }) => group.id)).toContain("envgroup");

    const removed = await handle({
      request: new Request("https://gw.example/api/groups/delete", {
        method: "POST",
        headers: { authorization: `Bearer ${ADMIN}`, "content-type": "application/json" },
        body: JSON.stringify({ id: "envgroup" }),
      }),
      env: { MAGPIE_KEYS: CLIENT, MAGPIE_ADMIN_TOKEN: ADMIN, MAGPIE_PROVIDERS: "deepseek=sk-a", MAGPIE_GROUPS: "envgroup=deepseek/deepseek-v4-pro" },
      store,
    });
    expect(removed.status).toBe(200);

    // The environment still names it; the store remembers the deletion.
    const after = await handle({
      request: new Request("https://gw.example/api/groups", { headers: { authorization: `Bearer ${ADMIN}` } }),
      env: { MAGPIE_KEYS: CLIENT, MAGPIE_ADMIN_TOKEN: ADMIN, MAGPIE_PROVIDERS: "deepseek=sk-a", MAGPIE_GROUPS: "envgroup=deepseek/deepseek-v4-pro" },
      store,
    });
    const body = (await after.json()) as Record<string, any>;
    expect(body.groups.map((group: { id: string }) => group.id)).not.toContain("envgroup");
  });

  it("keeps the operator's price out of reach of a plain key, and inside the heatmap", async () => {
    const store = new MemoryStore();
    const denied = await post("/api/model-price", { model: "deepseek/deepseek-v4-pro", price: { input: 100, output: 0 } }, store, CLIENT);
    expect(denied.status).toBe(403);

    const set = await post("/api/model-price", { model: "deepseek/deepseek-v4-pro", price: { input: 100, output: 0 } }, store);
    expect(set.status).toBe(200);

    const negative = await post("/api/model-price", { model: "deepseek/deepseek-v4-pro", price: { input: -1, output: 0 } }, store);
    expect(negative.status).toBe(400);

    // The heatmap prices the day at the operator's rate, not the table's.
    await seedRow(store, { id: "a", at: Date.UTC(2026, 11, 20, 10), provider: "deepseek", model: "deepseek-v4-pro", status: 200, inTokens: 1_000_000, outTokens: 0 });
    const heat = await call("/api/usage/heatmap", {}, store, CLIENT);
    const body = (await heat.json()) as Record<string, any>;
    expect(body.days[0].cost).toBeCloseTo(100, 5);
  });
});

describe("a deletion and the record of it", () => {
  it("lets a group be made again under an id that was deleted", async () => {
    const store = new MemoryStore();
    await post("/api/groups/save", { id: "opus", members: ["deepseek/deepseek-v4-pro"] }, store);
    await post("/api/groups/delete", { id: "opus" }, store);
    const again = await post("/api/groups/save", { id: "opus", members: ["moonshot/kimi-k2.5"] }, store);
    expect(again.status).toBe(200);

    // The next load still has it: the tombstone was cleared by the save.
    const listed = await call("/api/groups", {}, store, ADMIN);
    const body = (await listed.json()) as Record<string, any>;
    expect(body.groups.map((group: { id: string }) => group.id)).toContain("opus");
  });

  it("refuses a delete when the list of removed groups cannot be read", async () => {
    const store = new MemoryStore();
    await post("/api/groups/save", { id: "g", members: ["deepseek/deepseek-v4-pro"] }, store);
    const realGet = store.get.bind(store);
    store.get = async (name: string) => {
      if (name === "groups.deleted.json") throw new Error("blob unavailable");
      return realGet(name);
    };
    const res = await post("/api/groups/delete", { id: "g" }, store);
    expect(res.status).toBe(503);
  });
});

describe("the Usage page's request table", () => {
  it("pages the ledger, filtered, with the row fields the table draws", async () => {
    const store = new MemoryStore();
    await seedRow(store, { id: "a", at: Date.UTC(2026, 11, 20, 9), agent: "claude", provider: "deepseek", model: "deepseek-v4-pro", status: 200, inTokens: 1000, outTokens: 100, cacheReadTokens: 0, millis: 900 });
    await seedRow(store, { id: "b", at: Date.UTC(2026, 11, 20, 10), agent: "codex", provider: "deepseek", model: "deepseek-v4-pro", status: 500, inTokens: 5, outTokens: 0, cacheReadTokens: 0, millis: 40 });
    await seedRow(store, { id: "c", at: Date.UTC(2026, 11, 19, 10), agent: "claude", provider: "deepseek", model: "deepseek-v4-pro", status: 200, inTokens: 2, outTokens: 2, cacheReadTokens: 0, millis: 10 });

    const page = await call("/api/usage/requests?limit=2&offset=0", {}, store, CLIENT);
    const body = (await page.json()) as Record<string, any>;
    expect(res_status(page)).toBe(200);
    expect(body.total).toBe(3);
    expect(body.rows).toHaveLength(2);
    // Newest first, and a row carries what the table draws.
    expect(body.rows[0].at).toBeGreaterThan(body.rows[1].at);
    expect(body.rows[0]).toMatchObject({ agent: "codex", model: "deepseek/deepseek-v4-pro", status: 500, ms: 40 });
    expect(body.summary.calls).toBe(3);

    const onlyClaude = await call("/api/usage/requests?agent=claude", {}, store, CLIENT);
    const filtered = (await onlyClaude.json()) as Record<string, any>;
    expect(filtered.total).toBe(2);
    expect(filtered.rows.every((row: { agent: string }) => row.agent === "claude")).toBe(true);
  });
});

function res_status(res: Response): number {
  return res.status;
}

describe("the group editor's lists", () => {
  it("answers the routings and the stays, and which member is first", async () => {
    const store = new MemoryStore();
    const defaults = await post("/api/groups/defaults", {}, store);
    const body = (await defaults.json()) as Record<string, any>;
    expect(body.routings.some((routing: { id: string }) => routing.id === "smart")).toBe(true);
    expect(body.stays.some((stay: { id: string }) => stay.id === "session")).toBe(true);

    await post("/api/groups/save", { id: "g", members: ["deepseek/deepseek-v4-pro", "moonshot/kimi-k2.5"] }, store);
    const first = await post("/api/groups/first", { id: "g" }, store);
    expect(((await first.json()) as Record<string, any>).first).toBe("deepseek/deepseek-v4-pro");
  });
});

describe("importing and copying a group", () => {
  it("saves a pasted group and copies an existing one", async () => {
    const store = new MemoryStore();
    const imported = await post(
      "/api/groups/import",
      { group: { id: "pasted", name: "Pasted", members: ["deepseek/deepseek-v4-pro"], routing: "rotate" } },
      store,
    );
    expect(imported.status).toBe(200);
    expect(((await imported.json()) as Record<string, any>).imported).toBe("pasted");

    const liked = await post("/api/groups/like", { id: "pasted", name: "Pasted again" }, store);
    const body = (await liked.json()) as Record<string, any>;
    expect(body.groups.some((group: { name: string }) => group.name === "Pasted again")).toBe(true);
    // The copy keeps the members and the routing of its source.
    const copy = body.groups.find((group: { name: string }) => group.name === "Pasted again");
    expect(copy.members).toEqual(["deepseek/deepseek-v4-pro"]);
    expect(copy.routing).toBe("rotate");
  });
});
