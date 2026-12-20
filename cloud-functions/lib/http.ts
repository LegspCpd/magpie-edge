/** Responses, JSON bodies and server-sent events, the small parts of HTTP the gateway needs. */

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
} as const;

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...JSON_HEADERS, ...headers },
  });
}

export function text(body: string, status = 200, contentType = "text/plain; charset=utf-8"): Response {
  return new Response(body, { status, headers: { "content-type": contentType } });
}

/** A vendor-shaped error body, as each protocol spells it. */
export function errorBody(protocol: "chat" | "responses" | "anthropic" | "gemini", status: number, message: string, type = "invalid_request_error"): unknown {
  switch (protocol) {
    case "anthropic":
      return { type: "error", error: { type, message } };
    case "gemini":
      return { error: { code: status, message, status: type } };
    default:
      return { error: { message, type, code: status } };
  }
}

export function errorResponse(
  protocol: "chat" | "responses" | "anthropic" | "gemini",
  status: number,
  message: string,
  type = "invalid_request_error",
): Response {
  return json(errorBody(protocol, status, message, type), status);
}

/** A request body, bounded: EdgeOne refuses more than 6 MB before us, and nothing good comes of buffering more. */
export async function readJson(req: Request, limit = 6 * 1024 * 1024): Promise<{ ok: true; value: unknown; bytes: Uint8Array } | { ok: false; status: number; message: string }> {
  const declared = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > limit) {
    return { ok: false, status: 413, message: `request body is ${declared} bytes; the gateway takes ${limit}` };
  }
  const raw = new Uint8Array(await req.arrayBuffer());
  if (raw.byteLength > limit) {
    return { ok: false, status: 413, message: `request body is ${raw.byteLength} bytes; the gateway takes ${limit}` };
  }
  if (raw.byteLength === 0) {
    return { ok: false, status: 400, message: "request body is empty" };
  }
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(raw));
    return { ok: true, value, bytes: raw };
  } catch {
    return { ok: false, status: 400, message: "request body is not JSON" };
  }
}

/**
 * One event of a server-sent stream, and the bytes left after it.
 *
 * Vendors differ in the details ("data:" with or without a space, comments as
 * keep-alives, an event name before the data), so the reader takes the two
 * fields it needs and leaves the rest alone.
 */
export interface SseEvent {
  event?: string;
  data: string;
  id?: string;
}

export function parseSseChunk(buffer: string): { events: SseEvent[]; rest: string } {
  const events: SseEvent[] = [];
  let rest = buffer;
  for (;;) {
    const boundary = rest.indexOf("\n\n");
    if (boundary < 0) break;
    const block = rest.slice(0, boundary);
    rest = rest.slice(boundary + 2);
    const event = parseSseBlock(block);
    if (event) events.push(event);
  }
  return { events, rest };
}

function parseSseBlock(block: string): SseEvent | undefined {
  let event: string | undefined;
  let id: string | undefined;
  const data: string[] = [];
  for (const line of block.split("\n")) {
    if (line.length === 0 || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
    else if (field === "id") id = value;
  }
  if (data.length === 0) return undefined;
  return { event, data: data.join("\n"), id };
}

/** Reads an upstream body as SSE events, tolerating "\r\n" and a last block without a blank line. */
export async function* sseEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<SseEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      const parsed = parseSseChunk(buffer);
      buffer = parsed.rest;
      for (const event of parsed.events) yield event;
    }
    buffer += decoder.decode();
    if (buffer.trim().length > 0) {
      const tail = parseSseChunk(buffer + "\n\n");
      for (const event of tail.events) yield event;
    }
  } finally {
    reader.releaseLock();
  }
}

/** Encodes one event as the `data: …\n\n` a client reads. */
export function sseData(payload: unknown, event?: string): Uint8Array {
  const data = typeof payload === "string" ? payload : JSON.stringify(payload);
  const frame = event ? `event: ${event}\ndata: ${data}\n\n` : `data: ${data}\n\n`;
  return new TextEncoder().encode(frame);
}

/** A stream built from an async producer, so a translation can push as it reads. */
export function readableFrom(producer: (controller: { enqueue: (chunk: Uint8Array) => void; close: () => void; error: (e: unknown) => void }) => Promise<void>): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        await producer({
          enqueue: (chunk) => controller.enqueue(chunk),
          close: () => controller.close(),
          error: (e) => controller.error(e),
        });
      } catch (e) {
        controller.error(e);
      }
    },
  });
}

export const SSE_HEADERS = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-store, no-transform",
  connection: "keep-alive",
  "x-accel-buffering": "no",
} as const;
