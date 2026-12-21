/**
 * The gateway's own sessions: a turn is recorded under the session its agent
 * named, and the page reads them back without an agent's files.
 */
import { describe, expect, it } from "vitest";
import { handle } from "../cloud-functions/lib/app.js";
import { MemoryStore } from "../cloud-functions/lib/store.js";

const KEY = "magpie-test";

function ask(session: string, store: MemoryStore, content = "hi"): Promise<Response> {
  return handle({
    request: new Request("https://gw.example/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${KEY}`, "x-claude-code-session-id": session },
      body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content }] }),
    }),
    env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-test" },
    store,
    upstream: (async () =>
      new Response(
        JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 11, completion_tokens: 3 } }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch,
  });
}

describe("the gateway's own conversations", () => {
  it("records each turn under the session its agent named", async () => {
    const store = new MemoryStore();
    expect((await ask("sess-1", store)).status).toBe(200);
    expect((await ask("sess-1", store, "again")).status).toBe(200);
    expect((await ask("sess-2", store)).status).toBe(200);

    const res = await handle({
      request: new Request("https://gw.example/api/sessions", { headers: { authorization: `Bearer ${KEY}` } }),
      env: { MAGPIE_KEYS: KEY },
      store,
    });
    const body = (await res.json()) as Record<string, any>;
    expect(res.status).toBe(200);
    expect(body.sessions.map((session: { id: string }) => session.id).sort()).toEqual(["sess-1", "sess-2"]);

    const first = body.sessions.find((session: { id: string }) => session.id === "sess-1");
    expect(first.turns).toBe(2);
    expect(first.inTokens).toBe(22);
    expect(first.lastModel).toBe("deepseek/deepseek-v4-pro");

    // One session, with its turns in order and no request body kept.
    const one = await handle({
      request: new Request("https://gw.example/api/sessions/one?key=sess-1", { headers: { authorization: `Bearer ${KEY}` } }),
      env: { MAGPIE_KEYS: KEY },
      store,
    });
    const detail = (await one.json()) as Record<string, any>;
    expect(detail.calls).toHaveLength(2);
    expect(detail.calls.every((call: { model: string }) => call.model === "deepseek-v4-pro")).toBe(true);
    expect(JSON.stringify(detail)).not.toContain("hi");
  });

  it("answers no session for one it never served", async () => {
    const res = await handle({
      request: new Request("https://gw.example/api/sessions/one?key=nope", { headers: { authorization: `Bearer ${KEY}` } }),
      env: { MAGPIE_KEYS: KEY },
      store: new MemoryStore(),
    });
    expect(res.status).toBe(404);
  });
});

describe("two requests of one session finishing together", () => {
  it("loses neither turn", async () => {
    const store = new MemoryStore();
    // Both turns are recorded from the ledger, one row each: nothing here is a
    // read-modify-write of a shared document.
    await Promise.all([ask("sess-x", store, "one"), ask("sess-x", store, "two")]);

    const res = await handle({
      request: new Request("https://gw.example/api/sessions/one?key=sess-x", { headers: { authorization: `Bearer ${KEY}` } }),
      env: { MAGPIE_KEYS: KEY },
      store,
    });
    const body = (await res.json()) as Record<string, any>;
    expect(body.session.turns).toBe(2);
    expect(body.calls).toHaveLength(2);
  });
});
