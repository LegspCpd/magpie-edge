/**
 * The endpoints beside chat: embeddings and speech are the vendor's answers,
 * handed back as they came.
 */
import { describe, expect, it } from "vitest";
import { handle } from "../cloud-functions/lib/app.js";
import { MemoryStore } from "../cloud-functions/lib/store.js";

const KEY = "magpie-test";
const NOW = Date.UTC(2026, 11, 21, 12);

describe("embeddings and speech", () => {
  it("forwards a vector request to the model's own provider", async () => {
    const store = new MemoryStore();
    await store.put("providers.json", [
      { id: "emb", name: "Emb", base: { chat: "https://emb.example/v1" }, api: "chat", key: "sk-emb", models: [{ id: "text-embed" }], enabled: true },
    ]);
    let asked = "";
    const answer = await handle({
      now: () => NOW,
      request: new Request("https://gw.example/v1/embeddings", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: "emb/text-embed", input: "hello" }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-a" },
      store,
      upstream: (async (input: RequestInfo | URL, init?: RequestInit) => {
        asked = String(input);
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer sk-emb");
        return new Response(JSON.stringify({ data: [{ embedding: [0.1, 0.2], index: 0 }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as unknown as typeof fetch,
    });
    expect(asked).toBe("https://emb.example/v1/embeddings");
    const body = (await answer.json()) as { data: { embedding: number[] }[] };
    expect(body.data[0]!.embedding).toEqual([0.1, 0.2]);
  });

  it("hands an audio stream back as the vendor sent it", async () => {
    const store = new MemoryStore();
    await store.put("providers.json", [
      { id: "tts", name: "TTS", base: { chat: "https://tts.example/v1" }, api: "chat", key: "sk-tts", models: [{ id: "voice" }], enabled: true },
    ]);
    const answer = await handle({
      now: () => NOW,
      request: new Request("https://gw.example/v1/audio/speech", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: "tts/voice", input: "hello" }),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-a" },
      store,
      upstream: (async () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "audio/mpeg" } })) as unknown as typeof fetch,
    });
    expect(answer.headers.get("content-type")).toBe("audio/mpeg");
    expect(new Uint8Array(await answer.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  });
});

describe("an image or a rerank request", () => {
  const call = async (path: string, provider: Record<string, unknown>, body: Record<string, unknown>) => {
    const store = new MemoryStore();
    await store.put("providers.json", [provider]);
    let asked = "";
    const answer = await handle({
      now: () => NOW,
      request: new Request(`https://gw.example${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify(body),
      }),
      env: { MAGPIE_KEYS: KEY, MAGPIE_PROVIDERS: "deepseek=sk-a" },
      store,
      upstream: (async (input: RequestInfo | URL) => {
        asked = String(input);
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
      }) as unknown as typeof fetch,
    });
    return { asked, status: answer.status };
  };

  it("goes to the model's provider on its own path", async () => {
    const provider = { id: "draw", name: "Draw", base: { chat: "https://draw.example/v1" }, api: "chat", key: "k", models: [{ id: "paint" }], enabled: true };
    expect((await call("/v1/images/generations", provider, { model: "draw/paint", prompt: "a bird" })).asked).toBe("https://draw.example/v1/images/generations");
    expect((await call("/v1/rerank", provider, { model: "draw/paint", query: "a", documents: ["b"] })).asked).toBe("https://draw.example/v1/rerank");
  });
});
