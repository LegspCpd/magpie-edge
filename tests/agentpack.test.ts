/**
 * The marketplace's agent plugins, served here: every agent the market lists
 * gets a row, and the model chosen there is the one its requests are routed by.
 */
import { describe, expect, it } from "vitest";
import { handle } from "../cloud-functions/lib/app.js";
import { MemoryStore } from "../cloud-functions/lib/store.js";

const ADMIN = "admin-token";
const NOW = Date.UTC(2026, 11, 21, 12);

function call(path: string, init: RequestInit, store: MemoryStore, sent: string[] = []): Promise<Response> {
  return handle({
    now: () => NOW,
    request: new Request(`https://gw.example${path}`, {
      ...init,
      headers: { authorization: `Bearer ${ADMIN}`, "content-type": "application/json" },
    }),
    env: { MAGPIE_ADMIN_TOKEN: ADMIN, MAGPIE_PROVIDERS: "deepseek=sk-a,moonshot=sk-b", MAGPIE_KEYS: "gw-key" },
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

describe("the marketplace's agents", () => {
  it("gives every agent a row with the models this deployment serves", async () => {
    const state = await call("/api/state", { method: "GET" }, new MemoryStore());
    const body = (await state.json()) as { agents: { id: string; name: string; fields: { options: { ref?: string }[] }[] }[]; gatewayMode: boolean };
    expect(body.agents.length).toBeGreaterThan(20);
    expect(body.agents.map((agent) => agent.id)).toContain("aider");
    // The agents are listed, so the window no longer calls itself gateway-only.
    expect(body.gatewayMode).toBe(false);
    const aider = body.agents.find((agent) => agent.id === "aider")!;
    expect(aider.fields[0]!.options.some((option) => option.ref === "deepseek/deepseek-v4-pro")).toBe(true);
  });

  it("routes an agent's requests to the model chosen for it", async () => {
    const store = new MemoryStore();
    const picked = await call("/api/agents/aider", { method: "POST", body: JSON.stringify({ model: "moonshot/kimi-k2.5" }) }, store);
    expect(picked.status).toBe(200);

    const sent: string[] = [];
    await handle({
      now: () => NOW,
      request: new Request("https://gw.example/v1/chat/completions", {
        method: "POST",
        headers: { authorization: "Bearer gw-key", "content-type": "application/json", "x-magpie-agent": "aider" },
        body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "hi" }] }),
      }),
      env: { MAGPIE_ADMIN_TOKEN: ADMIN, MAGPIE_PROVIDERS: "deepseek=sk-a,moonshot=sk-b", MAGPIE_KEYS: "gw-key" },
      store,
      upstream: (async (input: RequestInfo | URL) => {
        sent.push(String(input));
        return new Response(JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: {} }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as unknown as typeof fetch,
    });
    expect(sent[0]).toContain("api.moonshot");
  });
});
