/**
 * Memory over MCP and for the page: the notes an agent keeps, in Blob.
 */
import { describe, expect, it } from "vitest";
import { handle } from "../cloud-functions/lib/app.js";
import { MemoryStore } from "../cloud-functions/lib/store.js";

const KEY = "magpie-test";
const ADMIN = "admin-token";
const NOW = Date.UTC(2026, 11, 21, 12);

function call(path: string, init: RequestInit = {}, store = new MemoryStore(), token = KEY): Promise<Response> {
  return handle({
    now: () => NOW,
    request: new Request(`https://gw.example${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init.headers ?? {}) },
    }),
    env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN },
    store,
  });
}

function rpc(method: string, params: unknown, store: MemoryStore, token = ADMIN): Promise<Response> {
  return call("/mcp/memory", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }, store, token);
}

describe("memory over MCP", () => {
  it("adds a note and recalls it", async () => {
    const store = new MemoryStore();
    const added = (await (await rpc("tools/call", { name: "memory_add", arguments: { text: "the deploy uses bun", tags: ["deploy"] } }, store)).json()) as Record<string, any>;
    expect(added.result.content[0].text).toContain("remembered");

    // A read-only key may recall but not write.
    const readOnly = (await (await rpc("tools/call", { name: "memory_add", arguments: { text: "x" } }, store, KEY)).json()) as Record<string, any>;
    expect(readOnly.result.isError).toBe(true);

    const found = (await (await rpc("tools/call", { name: "memory_search", arguments: { query: "bun" } }, store)).json()) as Record<string, any>;
    expect(found.result.content[0].text).toContain("the deploy uses bun");
  });

  it("lists its tools and answers an unknown one", async () => {
    const store = new MemoryStore();
    const tools = (await (await rpc("tools/list", {}, store)).json()) as Record<string, any>;
    expect(tools.result.tools.map((tool: { name: string }) => tool.name)).toEqual(["memory_add", "memory_search"]);

    const unknown = (await (await rpc("tools/call", { name: "nope", arguments: {} }, store)).json()) as Record<string, any>;
    expect(unknown.error.message).toContain("no tool");
  });
});

describe("the Memory page", () => {
  it("lists, searches and deletes", async () => {
    const store = new MemoryStore();
    await call("/api/memory/add", { method: "POST", body: JSON.stringify({ text: "ship on fridays", tags: ["process"] }) }, store, ADMIN);
    await call("/api/memory/add", { method: "POST", body: JSON.stringify({ text: "the key lives in vault" }) }, store, ADMIN);

    const listed = (await (await call("/api/memory", {}, store)).json()) as Record<string, any>;
    // The shape the Memory tab draws from.
    expect(listed.memories).toHaveLength(2);
    expect(Array.isArray(listed.projects)).toBe(true);
    expect(listed.digest).toBe("");

    const searched = (await (await call("/api/memory?q=vault", {}, store)).json()) as Record<string, any>;
    expect(searched.memories).toHaveLength(1);

    const removed = await call("/api/memory/remove", { method: "POST", body: JSON.stringify({ id: listed.memories[0].id }) }, store, ADMIN);
    expect(removed.status).toBe(200);
    const after = (await (await call("/api/memory", {}, store)).json()) as Record<string, any>;
    expect(after.memories).toHaveLength(1);
  });
});

describe("memory on a deployment with no store", () => {
  it("lets the MCP server read and refuses only the write", async () => {
    const store = new MemoryStore();
    (store as { persistent?: boolean }).persistent = false;
    const listed = (await (await rpc("tools/list", {}, store)).json()) as Record<string, any>;
    expect(listed.result.tools).toHaveLength(2);

    const search = (await (await rpc("tools/call", { name: "memory_search", arguments: { query: "x" } }, store)).json()) as Record<string, any>;
    expect(search.result.isError).toBeUndefined();

    const added = (await (await rpc("tools/call", { name: "memory_add", arguments: { text: "x" } }, store)).json()) as Record<string, any>;
    expect(added.result.isError).toBe(true);
    expect(added.result.content[0].text).toContain("no store");
  });

  it("removes a note by the key the page sends", async () => {
    const store = new MemoryStore();
    const added = (await (await call("/api/memory/add", { method: "POST", body: JSON.stringify({ text: "a note" }) }, store, ADMIN)).json()) as Record<string, any>;
    const removed = await call("/api/memory/remove", { method: "POST", body: JSON.stringify({ key: added.note.id }) }, store, ADMIN);
    expect(removed.status).toBe(200);
    const after = (await (await call("/api/memory", {}, store)).json()) as Record<string, any>;
    expect(after.memories).toHaveLength(0);
  });
});
