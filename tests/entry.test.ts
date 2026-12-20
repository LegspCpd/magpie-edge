/**
 * The function itself: what EdgeOne calls, with no platform around it.
 *
 * The route tests go through `handle`; these go through `onRequest`, so a
 * change to the entry's wiring (the store fallback, the env pass-through)
 * fails here rather than after a deployment.
 */
import { describe, expect, it } from "vitest";
import { onRequest } from "../cloud-functions/[[default]].js";

function ctx(path: string, init: RequestInit = {}, env: Record<string, string> = {}) {
  return { request: new Request(`https://gw.example${path}`, init), env };
}

describe("the function's entry", () => {
  it("answers health without a key", async () => {
    const res = await onRequest(ctx("/healthz"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.name).toBe("magpie");
  });

  it("lists models from the environment's providers", async () => {
    const res = await onRequest(ctx("/v1/models", {}, { MAGPIE_PROVIDERS: "deepseek=sk-a" }));
    const body = (await res.json()) as Record<string, any>;
    const ids = body.data.map((model: { id: string }) => model.id);
    expect(ids).toContain("deepseek/deepseek-v4-pro");
  });

  it("refuses a turn with no key, saying how to set one", async () => {
    const res = await onRequest(
      ctx("/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "hi" }] }),
      }),
    );
    expect(res.status).toBe(401);
    const body = (await res.json()) as Record<string, any>;
    expect(body.error.message).toContain("MAGPIE_KEYS");
  });

  it("404s a path it does not serve", async () => {
    const res = await onRequest(
      ctx("/nope", { headers: { authorization: "Bearer magpie" } }, { MAGPIE_KEYS: "magpie" }),
    );
    expect(res.status).toBe(404);
  });
});
