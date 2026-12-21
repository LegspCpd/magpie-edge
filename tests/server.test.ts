/**
 * The function behind a real HTTP port, talking to a fake vendor over the
 * network: a Claude Code turn streamed end to end.
 *
 * Unit tests inject `fetch`; this one does not, so it covers what they cannot
 * — that the handler's `Response` streams through Node's HTTP server, that
 * `AbortSignal.timeout` and the vendor's SSE survive the round trip, and that
 * a provider reached over TCP works with the same code path as a real one.
 */
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handle } from "../cloud-functions/lib/app.js";
import { MemoryStore } from "../cloud-functions/lib/store.js";

interface Running {
  server: Server;
  port: number;
}

function listen(handler: (req: Request) => Promise<Response>): Promise<Running> {
  return new Promise((resolve) => {
    const server = createServer(async (incoming, outgoing) => {
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(chunk as Buffer);
      const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
      const request = new Request(`http://127.0.0.1${incoming.url ?? "/"}`, {
        method: incoming.method ?? "GET",
        headers: incoming.headers as Record<string, string>,
        body: body && incoming.method !== "GET" && incoming.method !== "HEAD" ? body : undefined,
      });
      const response = await handler(request);
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body) {
        const reader = response.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          outgoing.write(Buffer.from(value));
        }
      }
      outgoing.end();
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({ server, port });
    });
  });
}

/** What a vendor behind the gateway answers: one Chat stream, then a whole reply. */
function vendorHandler(req: Request): Promise<Response> {
  const path = new URL(req.url).pathname;
  if (path.endsWith("/chat/completions")) {
    const body = sseStream(
      [
        { id: "c1", choices: [{ index: 0, delta: { role: "assistant", content: "reading " } }] },
        { id: "c1", choices: [{ index: 0, delta: { content: "the file", tool_calls: [{ index: 0, id: "t1", type: "function", function: { name: "read", arguments: "" } }] } }] },
        { id: "c1", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"path":"a.go"}' } }] } }] },
        { id: "c1", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
        { id: "c1", choices: [], usage: { prompt_tokens: 42, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 10 } } },
      ],
      "[DONE]",
    );
    return Promise.resolve(new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }));
  }
  return Promise.resolve(new Response(JSON.stringify({ error: { message: "no such vendor route" } }), { status: 404 }));
}

function sseStream(chunks: unknown[], last: string): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const frames = chunks.map((chunk) => encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
  frames.push(encoder.encode(`data: ${last}\n\n`));
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index >= frames.length) {
        controller.close();
        return;
      }
      controller.enqueue(frames[index]);
      index += 1;
    },
  });
}

let vendor: Running;
let gateway: Running;

beforeAll(async () => {
  vendor = await listen(vendorHandler);
  gateway = await listen(async (request) => {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/mock-vendor/")) return vendorHandler(request);
    return handle({
      request,
      env: {
        MAGPIE_KEYS: "magpie",
        MAGPIE_PROVIDERS: `mock=http://127.0.0.1:${vendor.port}/mock-vendor|sk-test`,
      },
      store: new MemoryStore(),
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => vendor.server.close(() => resolve()));
  await new Promise<void>((resolve) => gateway.server.close(() => resolve()));
});

describe("a turn through a real port", () => {
  it("streams Claude Code's events back from a Chat vendor", async () => {
    const res = await fetch(`http://127.0.0.1:${gateway.port}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer magpie" },
      body: JSON.stringify({
        model: "mock/whatever",
        max_tokens: 256,
        system: "be brief",
        messages: [{ role: "user", content: [{ type: "text", text: "read a.go" }] }],
        tools: [{ name: "read", description: "read a file", input_schema: { type: "object" } }],
        stream: true,
      }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");

    const body = await res.text();
    const events = body
      .split("\n\n")
      .filter((block) => block.startsWith("event: "))
      .map((block) => block.split("\n")[0]?.replace("event: ", ""));

    expect(events[0]).toBe("message_start");
    expect(events).toContain("content_block_start");
    expect(events).toContain("content_block_delta");
    expect(events[events.length - 1]).toBe("message_stop");
    expect(body).toContain("reading ");
    expect(body).toContain("the file");
    // The tool call reached Claude Code as Anthropic's tool_use.
    expect(body).toContain('"type":"tool_use"');
    expect(body).toContain("a.go");
  });

  it("answers /v1/models over the port", async () => {
    const res = await fetch(`http://127.0.0.1:${gateway.port}/v1/models`);
    const body = (await res.json()) as Record<string, any>;
    expect(res.status).toBe(200);
    expect(Array.isArray(body.data)).toBe(true);
  });
});
