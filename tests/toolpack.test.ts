/**
 * The marketplace's tool plugins, run here: a page read, the Library's skills,
 * the memory notes, a layered workspace, a model's health and the operator's
 * market endpoint — all on the MCP server every agent shares.
 */
import { describe, expect, it } from "vitest";
import { callTool, readable } from "../cloud-functions/lib/toolpack.js";
import { addNote } from "../cloud-functions/lib/memoryapi.js";
import { MemoryStore } from "../cloud-functions/lib/store.js";
import { handle } from "../cloud-functions/lib/app.js";
import { seedRow } from "./helpers/ledger.js";

const NOW = Date.UTC(2026, 11, 21, 12);
const ADMIN = "admin-token";

function env(store: MemoryStore, pages: Record<string, string> = {}) {
  return {
    vars: { MAGPIE_ADMIN_TOKEN: ADMIN, MAGPIE_PROVIDERS: "deepseek=sk-a", MAGPIE_GOANYAPI_ENDPOINT: "https://market.example/lookup" },
    store,
    now: () => NOW,
    upstream: (async (input: RequestInfo | URL) => {
      const url = String(input);
      const page = pages[url];
      if (page !== undefined) return new Response(page, { status: 200, headers: { "content-type": "text/html" } });
      return new Response(JSON.stringify({ ok: true, data: "market" }), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch,
  };
}

describe("the tool pack", () => {
  it("reads a page as its text", async () => {
    const store = new MemoryStore();
    const ctx = { env: env(store, { "https://example.com/a": "<html><head><title>A page</title></head><body><script>x()</script><p>the words</p></body></html>" }), admin: true };
    const answer = await callTool("fetch_url", { url: "https://example.com/a" }, ctx);
    expect(answer.text).toContain("# A page");
    expect(answer.text).toContain("the words");
    expect(answer.text).not.toContain("<p>");
    expect(answer.text).not.toContain("x()");
  });

  it("reads several pages at once", async () => {
    const store = new MemoryStore();
    const ctx = { env: env(store, { "https://example.com/a": "<p>one</p>", "https://example.com/b": "<p>two</p>" }), admin: true };
    const answer = await callTool("read_urls", { urls: ["https://example.com/a", "https://example.com/b"] }, ctx);
    expect(answer.text).toContain("one");
    expect(answer.text).toContain("two");
  });

  it("finds and reads a Library skill", async () => {
    const store = new MemoryStore();
    await store.put("sync/library.json", { skills: [{ name: "deploy", description: "how to deploy", text: "# Deploy\nrun it" }] });
    const ctx = { env: env(store), admin: true };
    const found = await callTool("skill_search", { query: "deploy" }, ctx);
    expect(found.text).toContain("deploy");
    const read = await callTool("skill_read", { name: "deploy" }, ctx);
    expect(read.text).toContain("run it");
  });

  it("answers from the memory notes", async () => {
    const store = new MemoryStore();
    await addNote(store, "the release is on Friday", ["plan"], "agent", NOW);
    const ctx = { env: env(store), admin: true };
    const answer = await callTool("memory_query", { query: "release" }, ctx);
    expect(answer.text).toContain("Friday");
  });

  it("archives the gateway's own sessions", async () => {
    const store = new MemoryStore();
    await seedRow(store, { id: "a", at: NOW - 1000, session: "s-1", provider: "deepseek", model: "deepseek-v4-pro", status: 200, inTokens: 10, outTokens: 5, agent: "cli", millis: 20 });
    const ctx = { env: env(store), admin: true };
    const answer = await callTool("session_archive", {}, ctx);
    expect(answer.text).toContain("s-1");
  });

  it("keeps a layered workspace with checkpoints", async () => {
    const store = new MemoryStore();
    const ctx = { env: env(store), admin: true };
    await callTool("fs_put", { path: "notes/today.md", text: "first" }, ctx);
    expect((await callTool("fs_get", { path: "notes/today.md" }, ctx)).text).toBe("first");
    await callTool("fs_checkpoint", { name: "day-1" }, ctx);
    await callTool("fs_put", { path: "notes/today.md", text: "second" }, ctx);
    expect((await callTool("fs_get", { path: "notes/today.md", branch: "day-1" }, ctx)).text).toBe("first");
    expect((await callTool("fs_get", { path: "notes/today.md" }, ctx)).text).toBe("second");
    // a file the branch never wrote is read through to main
    await callTool("fs_put", { path: "shared.md", text: "in main" }, ctx);
    expect((await callTool("fs_get", { path: "shared.md", branch: "day-1" }, ctx)).text).toBe("in main");
    expect((await callTool("fs_list", {}, ctx)).text).toContain("notes/today.md");
  });

  it("says which models are served and how they answered", async () => {
    const store = new MemoryStore();
    await seedRow(store, { id: "a", at: NOW - 1000, provider: "deepseek", model: "deepseek-v4-pro", status: 200, inTokens: 1, outTokens: 1, agent: "cli", millis: 42 });
    const ctx = { env: env(store), admin: true };
    const answer = await callTool("model_health", { models: ["deepseek/deepseek-v4-pro", "nobody/nothing"] }, ctx);
    expect(answer.text).toContain("last 200 in 42ms");
    expect(answer.text).toContain("nobody/nothing: not served here");
  });

  it("reaches the operator's market endpoint", async () => {
    const store = new MemoryStore();
    const answer = await callTool("market_lookup", { service: "trends", params: { q: "magpie" } }, { env: env(store), admin: true });
    expect(answer.isError).toBeUndefined();
    expect(answer.text).toContain("market");
  });

  it("is offered on the MCP server an agent connects to", async () => {
    const listed = await handle({
      now: () => NOW,
      request: new Request("https://gw.example/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ADMIN}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
      env: { MAGPIE_ADMIN_TOKEN: ADMIN, MAGPIE_PROVIDERS: "deepseek=sk-a" },
      store: new MemoryStore(),
    });
    const body = (await listed.json()) as { result: { tools: { name: string }[] } };
    const names = body.result.tools.map((tool) => tool.name);
    for (const name of ["fetch_url", "skill_search", "memory_query", "fs_put", "model_health"]) expect(names).toContain(name);
  });

  it("takes the tags out of a page", () => {
    expect(readable("<b>bold</b> &amp; <i>italic</i>", 100)).toBe("bold & italic");
  });
});
