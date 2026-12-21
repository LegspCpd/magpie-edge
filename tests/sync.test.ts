/**
 * The machine's own state, held on the deployment: an agent's config, the
 * library, an agent's sessions.
 */
import { describe, expect, it } from "vitest";
import { handle } from "../cloud-functions/lib/app.js";
import { MemoryStore } from "../cloud-functions/lib/store.js";

const KEY = "magpie-test";
const ADMIN = "admin-token";
const NOW = Date.UTC(2026, 11, 21, 12);

function call(path: string, init: RequestInit = {}, store = new MemoryStore(), token = ADMIN): Promise<Response> {
  return handle({
    now: () => NOW,
    request: new Request(`https://gw.example${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    }),
    env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN },
    store,
  });
}

const post = (path: string, body: unknown, store = new MemoryStore(), token = ADMIN) =>
  call(path, { method: "POST", body: JSON.stringify(body) }, store, token);

describe("an agent's config, kept on the deployment", () => {
  it("uploads, lists, reads back and removes", async () => {
    const store = new MemoryStore();
    const put = await call("/api/sync/agents/codex", {
      method: "PUT",
      body: JSON.stringify({ name: "Codex", path: "~/.codex/config.toml", values: { model: "deepseek/deepseek-v4-pro" }, from: "desktop" }),
    }, store);
    expect(put.status).toBe(200);

    const listed = (await (await call("/api/sync/agents", {}, store)).json()) as Record<string, any>;
    expect(listed.agents.map((agent: { id: string }) => agent.id)).toEqual(["codex"]);

    const one = (await (await call("/api/sync/agents/codex", {}, store)).json()) as Record<string, any>;
    expect(one.agent.values.model).toBe("deepseek/deepseek-v4-pro");

    // A plain key may read, not upload.
    const denied = await call("/api/sync/agents/claude", { method: "PUT", body: JSON.stringify({ name: "Claude" }) }, store, KEY);
    expect(denied.status).toBe(403);

    const removed = await call("/api/sync/agents/codex", { method: "DELETE" }, store);
    expect(removed.status).toBe(200);
    const after = (await (await call("/api/sync/agents", {}, store)).json()) as Record<string, any>;
    expect(after.agents).toEqual([]);
  });
});

describe("the machine's synced state belongs to the operator", () => {
  it("is refused to a plain gateway key, for reads as well as writes", async () => {
    const store = new MemoryStore();
    await post("/api/sync/library", { instructions: { claude: "secret-bearing instructions" } }, store);
    for (const [path, init] of [
      ["/api/sync/library", {}],
      ["/api/sync/agents", {}],
      ["/api/sync/sessions", {}],
    ] as const) {
      const res = await call(path, init, store, KEY);
      expect(res.status, path).toBe(403);
    }
  });

  it("refuses an upload that names no agent", async () => {
    const store = new MemoryStore();
    const res = await call("/api/sync/agents", { method: "PUT", body: JSON.stringify({ name: "x" }) }, store);
    expect(res.status).toBe(405);
    expect(((await res.json()) as Record<string, any>).error).toContain("/api/sync/agents/<id>");
  });

  it("keeps the stored sessions when the read before a merge fails", async () => {
    const store = new MemoryStore();
    await post("/api/sync/sessions", { agent: "claude", sessions: [{ id: "keep", at: NOW - 1000, turns: 2 }] }, store);
    const realGet = store.get.bind(store);
    store.get = async (name: string) => {
      if (name.startsWith("sync/sessions/")) throw new Error("store unavailable");
      return realGet(name);
    };
    const res = await post("/api/sync/sessions", { agent: "claude", sessions: [{ id: "new", at: NOW - 500, turns: 1 }] }, store);
    expect(res.status).toBe(500);

    store.get = realGet;
    const listed = (await (await call("/api/sync/sessions", {}, store)).json()) as Record<string, any>;
    expect(listed.sessions.map((session: { id: string }) => session.id)).toEqual(["keep"]);
  });
});

describe("the library, kept on the deployment", () => {
  it("round-trips instructions, servers and skills", async () => {
    const store = new MemoryStore();
    await post("/api/sync/library", { instructions: { claude: "Be brief." }, mcp: [{ name: "github" }], skills: [{ name: "pdf" }] }, store);
    const back = (await (await call("/api/sync/library", {}, store)).json()) as Record<string, any>;
    expect(back.library.instructions.claude).toBe("Be brief.");
    expect(back.library.mcp).toHaveLength(1);
  });
});

describe("an agent's sessions, kept on the deployment", () => {
  it("merges a re-upload by session id", async () => {
    const store = new MemoryStore();
    await post("/api/sync/sessions", { agent: "claude", sessions: [{ id: "s1", at: NOW - 1000, turns: 3 }] }, store);
    await post("/api/sync/sessions", { agent: "claude", sessions: [{ id: "s1", at: NOW - 1000, turns: 5 }, { id: "s2", at: NOW - 500, turns: 1 }] }, store);

    const listed = (await (await call("/api/sync/sessions", {}, store)).json()) as Record<string, any>;
    expect(listed.sessions).toHaveLength(2);
    expect(listed.sessions.find((session: { id: string }) => session.id === "s1").turns).toBe(5);
    expect(listed.sessions[0].id).toBe("s2");
  });
});
