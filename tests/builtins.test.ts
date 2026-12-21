/**
 * The window's own switches: every built-in row turns off and on, and the ones
 * that act on a request act only while they are on.
 */
import { describe, expect, it } from "vitest";
import { handle } from "../cloud-functions/lib/app.js";
import { BUILTINS, featuresList } from "../cloud-functions/lib/plugins.js";
import { MemoryStore } from "../cloud-functions/lib/store.js";

const KEY = "magpie-test";
const ADMIN = "admin-token";
const NOW = Date.UTC(2026, 11, 21, 12);

function call(path: string, init: RequestInit, store: MemoryStore, sent: string[] = [], extra: Record<string, string> = {}): Promise<Response> {
  return handle({
    now: () => NOW,
    request: new Request(`https://gw.example${path}`, {
      ...init,
      headers: { authorization: `Bearer ${ADMIN}`, "content-type": "application/json" },
    }),
    env: { MAGPIE_KEYS: KEY, MAGPIE_ADMIN_TOKEN: ADMIN, MAGPIE_PROVIDERS: "deepseek=sk-a", ...extra },
    store,
    upstream: (async (input: RequestInfo | URL) => {
      sent.push(String(input));
      return new Response(JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch,
  });
}

const features = async (store: MemoryStore) => (await (await call("/api/plugins/builtin", { method: "GET" }, store)).json()) as { id: string; on: boolean }[];

describe("the built-in switches", () => {
  it("turns every row off and on again", async () => {
    const store = new MemoryStore();
    const ids = [...new Set(BUILTINS.map((plugin) => plugin.id))];
    for (const id of ids) {
      const off = await call("/api/plugins/builtin", { method: "POST", body: JSON.stringify({ id, on: false }) }, store);
      expect(off.status).toBe(200);
      expect((await features(store)).filter((row) => row.id === id).every((row) => row.on === false)).toBe(true);
      const on = await call("/api/plugins/builtin", { method: "POST", body: JSON.stringify({ id, on: true }) }, store);
      expect(on.status).toBe(200);
      expect((await features(store)).filter((row) => row.id === id).every((row) => row.on === true)).toBe(true);
    }
  });

  it("lists every built-in as one this deployment runs", () => {
    for (const row of featuresList({})) expect(row["broken"] ?? false, String(row["id"])).toBe(false);
  });

  it("masks a prompt only while masking is on", async () => {
    const store = new MemoryStore();
    const on = await call("/api/masking/preview", { method: "POST", body: JSON.stringify({ text: "sk-abcdef123456" }) }, store);
    expect(((await on.json()) as { masked: number }).masked).toBe(0);
    await call("/api/settings", { method: "POST", body: JSON.stringify({ maskSecrets: true }) }, store);
    const masked = await call("/api/masking/preview", { method: "POST", body: JSON.stringify({ text: "sk-abcdef123456" }) }, store);
    expect(((await masked.json()) as { masked: number }).masked).toBe(1);
  });

  it("warms a session once when warm-ups are on", async () => {
    const store = new MemoryStore();
    await call("/api/settings", { method: "POST", body: JSON.stringify({ warmups: true }) }, store);
    const sent: string[] = [];
    const ask = (session: string) =>
      handle({
        now: () => NOW,
        request: new Request("https://gw.example/v1/chat/completions", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${KEY}`, "x-claude-code-session-id": session },
          body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "hi" }] }),
        }),
        env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-a" },
        store,
        upstream: (async (input: RequestInfo | URL) => {
          sent.push(String(input));
          return new Response(JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: {} }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }) as unknown as typeof fetch,
        waitUntil: (promise) => void promise,
      });
    await ask("s-1");
    await new Promise((resolve) => setTimeout(resolve, 10));
    const first = sent.length;
    await ask("s-1");
    expect(first).toBeGreaterThanOrEqual(2);
    expect(sent.length).toBe(first + 1);
  });
});

describe("the privacy page's session rows", () => {
  it("answers which agents' sessions may be read, and keeps the choice", async () => {
    const store = new MemoryStore();
    const first = (await (await call("/api/sessions/reads", { method: "POST", body: JSON.stringify({ all: true }) }, store)).json()) as {
      asked: boolean;
      all: boolean;
      found: { agent: string; on: boolean }[];
    };
    expect(first.asked).toBe(true);
    expect(first.all).toBe(true);
    expect(first.found.length).toBeGreaterThan(0);

    const wrote = (await (
      await call("/api/sessions/reads", { method: "POST", body: JSON.stringify({ agents: { aider: true } }) }, store)
    ).json()) as { found: { agent: string; on: boolean }[] };
    expect(wrote.found.find((row) => row.agent === "aider")?.on).toBe(true);
  });
});
