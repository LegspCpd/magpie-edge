/**
 * The request pipeline, in named stages.
 *
 * The Go gateway does this in one 4,559-line function (`serve` in
 * `internal/gateway/gateway.go`). The same work is here as
 *
 *   read → parse → resolve → plan → attempt → relay → record
 *
 * so each stage can be tested on its own and a new protocol costs a reader
 * and a writer in `ir.ts` rather than a branch in the middle of the chain.
 */
import { parseAnthropicRequest, buildAnthropicRequest, parseAnthropicResponse, buildAnthropicResponse, readAnthropicStream, writeAnthropicStream } from "./anthropic.js";
import { parseChatRequest, buildChatRequest, parseChatResponse, buildChatResponse, readChatStream, writeChatStream } from "./chat.js";
import { parseGeminiRequest, buildGeminiRequest, parseGeminiResponse, buildGeminiResponse, readGeminiStream, writeGeminiStream } from "./gemini.js";
import { parseResponsesRequest, buildResponsesRequest, parseResponsesResponse, buildResponsesResponse, readResponsesStream, writeResponsesStream } from "./responses.js";
import { readJson, sseEvents, SSE_HEADERS, errorResponse, readableFrom } from "./http.js";
import type { IrRequest, IrResponse, IrStreamEvent, IrUsage } from "./ir.js";
import { addUsage } from "./ir.js";
import { protocolFor, resolveModel, targetRef, type ResolvedModel, type Target } from "./model.js";
import { canFailOver, classify, loadRests, markRest, nextCursor, order, restUntil } from "./routing.js";
import { newRecordId, recordUsage } from "./usage.js";
import { keyAllows } from "./keys.js";
import { loadSettings } from "./ui.js";
import { BUILTINS, activeHooks, runAfterReply, runBeforeRequest, type PluginContext, type PluginHooks } from "./plugins.js";
import type { Attempt, Env, FailureKind, GatewayKey, Group, Provider, Protocol } from "./types.js";

/** Everything a request needs from the deployment, loaded once per request. */
export interface Catalog {
  providers: Provider[];
  groups: Group[];
  keys: GatewayKey[];
}

export interface Caller {
  token: string;
  agent: string;
  key?: GatewayKey;
  anonymous: boolean;
}

const STREAM_TIMEOUT_MS = 110_000;
const WHOLE_TIMEOUT_MS = 100_000;

export async function handleCompletion(
  req: Request,
  env: Env,
  from: Protocol,
  catalog: Catalog,
  caller: Caller,
): Promise<Response> {
  const started = env.now();
  const body = await readJson(req);
  if (!body.ok) return errorResponse(from, body.status, body.message);

  let ir: IrRequest;
  try {
    ir = parse(from, body.value);
  } catch (e) {
    return errorResponse(from, 400, `could not read the ${from} request: ${(e as Error).message}`);
  }
  if (!ir.model) return errorResponse(from, 400, "the request names no model");

  if (!keyAllows(caller, ir.model)) {
    // A key limited to some models is checked once the ref is known.
    return errorResponse(from, 403, `this key may not use ${ir.model}`, "permission_error");
  }

  // A plugin that rewrites the request runs once, before any candidate sees
  // it, and its placeholders are put back in whatever answer comes out.
  const pluginContext: PluginContext = { masks: new Map() };
  let replyHooks: PluginHooks[] = [];
  try {
    const settings = await loadSettings(env);
    replyHooks = activeHooks(BUILTINS, settings);
    if (replyHooks.length > 0) ir = runBeforeRequest(replyHooks, ir, pluginContext);
  } catch {
    // A settings file that cannot be read means the defaults, never "run the
    // plugin anyway".
    replyHooks = [];
  }

  const resolved = resolveModel(ir.model, catalog.providers, catalog.groups);
  if (resolved.targets.length === 0) return errorResponse(from, 404, resolved.error ?? `no provider serves ${ir.model}`);

  const attempts: Attempt[] = [];
  const rests = await loadRests(env.store, started);
  const mode = resolved.group?.routing ?? "order";
  const cursor = mode === "rotate" ? await nextCursor(env.store, resolved.targets.length) : 0;
  const targets = order(resolved.targets, mode, rests, { cursor });

  let lastFailure: { status: number; message: string; kind: FailureKind } | undefined;
  let attemptNo = 0;

  for (const target of targets) {
    attemptNo += 1;
    const attemptStart = env.now();
    const upstreamProtocol = protocolFor(target);
    const outcome = await attemptOnce(req, env, from, upstreamProtocol, ir, body.bytes, target, Boolean(resolved.group), caller, replyHooks, pluginContext);

    if (outcome.ok) {
      attempts.push({ provider: target.provider.id, model: target.model, status: outcome.status, millis: env.now() - attemptStart, keyId: target.provider.id });
      if (outcome.status >= 400) {
        lastFailure = { status: outcome.status, message: outcome.errorMessage ?? "", kind: "bad_request" };
        // A 4xx that the vendor blamed on the model rather than on the
        // request lets a group go on; a malformed request does not.
        if (outcome.errorMessage && canFailOver(classify(outcome.status, outcome.errorMessage))) {
          const kind = classify(outcome.status, outcome.errorMessage);
          const rest = restUntil(kind, { now: env.now(), attempt: attemptNo });
          if (rest.until > env.now()) await markRest(env.store, target, kind, rest.why, rest.until, env.now());
          continue;
        }
        await record(env, caller, target, outcome.status, started, attempts);
        return outcome.response;
      }
      await record(env, caller, target, outcome.status, started, attempts, outcome.usage);
      return outcome.response;
    }

    attempts.push({ provider: target.provider.id, model: target.model, status: outcome.status, error: outcome.message, millis: env.now() - attemptStart, keyId: target.provider.id });
    lastFailure = { status: outcome.status, message: outcome.message, kind: outcome.kind };
    const rest = restUntil(outcome.kind, { retryAfterHeader: outcome.retryAfter, now: env.now(), attempt: attemptNo });
    if (rest.until > env.now()) await markRest(env.store, target, outcome.kind, rest.why, rest.until, env.now());
    if (!canFailOver(outcome.kind)) break;
  }

  await record(env, caller, undefined, lastFailure?.status ?? 502, started, attempts);
  return errorResponse(from, lastFailure?.status ?? 502, lastFailure?.message || "every candidate refused the request", "upstream_error");
}

type Outcome =
  | { ok: true; response: Response; status: number; errorMessage?: string; usage?: IrUsage }
  | { ok: false; status: number; message: string; kind: FailureKind; retryAfter?: string | null };

async function attemptOnce(
  clientReq: Request,
  env: Env,
  from: Protocol,
  to: Protocol,
  ir: IrRequest,
  rawBody: Uint8Array,
  target: Target,
  inGroup: boolean,
  caller: Caller,
  replyHooks: PluginHooks[] = [],
  pluginContext: PluginContext = { masks: new Map() },
): Promise<Outcome> {
  void caller;
  const base = upstreamURL(target, to);
  if (!base) return { ok: false, status: 502, message: `provider ${target.provider.id} has no base URL for ${to}`, kind: "bad_request" };
  const url = ir.stream ? streamingURL(base, to) : base;

  const direct = from === to;
  const payload = direct ? rawBody : new TextEncoder().encode(JSON.stringify(build(from, to, ir, target.model)));
  const headers = upstreamHeaders(clientReq, target, to, ir.stream);

  const timeout = AbortSignal.timeout(ir.stream ? STREAM_TIMEOUT_MS : WHOLE_TIMEOUT_MS);
  let res: Response;
  try {
    res = await env.upstream(url, { method: "POST", headers, body: payload as unknown as BodyInit, signal: timeout });
  } catch (e) {
    const message = (e as Error).message || "could not reach the provider";
    const timedOut = /timeout|abort/i.test(message);
    return { ok: false, status: timedOut ? 504 : 502, message: `${target.provider.id}: ${message}`, kind: timedOut ? "timeout" : "network" };
  }

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    const kind = classify(res.status, text);
    const message = upstreamMessage(text) || `${target.provider.id} answered ${res.status}`;
    return { ok: false, status: res.status, message, kind, retryAfter: res.headers.get("retry-after") };
  }

  if (!ir.stream) {
    const json = (await res.json().catch(() => undefined)) as unknown;
    if (json === undefined) return { ok: false, status: 502, message: `${target.provider.id} answered no JSON`, kind: "server_error" };
    if (direct) {
      const parsed = parseResponse(from, json);
      return {
        ok: true,
        status: 200,
        usage: parsed.usage,
        response: new Response(JSON.stringify(json), {
          status: 200,
          headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-magpie-provider": target.provider.id, "x-magpie-model": target.model },
        }),
      };
    }
    const parsed = parseResponse(to, json);
    if (replyHooks.length > 0) {
      parsed.text = runAfterReply(replyHooks, parsed.text, pluginContext);
      parsed.reasoning = runAfterReply(replyHooks, parsed.reasoning, pluginContext);
    }
    const clientBody = responseFor(from, parsed, ir.model);
    return {
      ok: true,
      status: 200,
      usage: parsed.usage,
      response: new Response(JSON.stringify(clientBody), {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-magpie-provider": target.provider.id, "x-magpie-model": target.model },
      }),
    };
  }

  if (!res.body) return { ok: false, status: 502, message: `${target.provider.id} answered no stream`, kind: "server_error" };

  if (direct) {
    // The vendor's own bytes, as the Go gateway relays them: no translation
    // can lose a field it did not know about.
    const [toClient, toLedger] = res.body.tee();
    observe(env, from, toLedger, target, clientReq, ir, inGroup);
    return {
      ok: true,
      status: 200,
      response: new Response(toClient, {
        status: 200,
        headers: {
          ...SSE_HEADERS,
          "x-magpie-provider": target.provider.id,
          "x-magpie-model": target.model,
        },
      }),
    };
  }

  const restored = restoreEvents(readStream(to, sseEvents(res.body), target.model), replyHooks, pluginContext);
  const events = restored;
  const out = writeStream(from, events, ir.model, `${target.provider.id}-${Date.now().toString(36)}`);
  let usage: IrUsage = {};
  const bodyStream = readableFrom(async (controller) => {
    try {
      for await (const chunk of out) controller.enqueue(chunk);
    } finally {
      controller.close();
    }
  });
  void usage;
  return {
    ok: true,
    status: 200,
    response: new Response(bodyStream, {
      status: 200,
      headers: { ...SSE_HEADERS, "x-magpie-provider": target.provider.id, "x-magpie-model": target.model },
    }),
  };
}

/** Puts back what a plugin masked, as the reply streams. */
async function* restoreEvents(
  events: AsyncGenerator<IrStreamEvent>,
  hooks: PluginHooks[],
  ctx: PluginContext,
): AsyncGenerator<IrStreamEvent> {
  if (hooks.length === 0 || ctx.masks.size === 0) {
    yield* events;
    return;
  }
  for await (const event of events) {
    if (event.type === "text") yield { ...event, text: runAfterReply(hooks, event.text, ctx) };
    else if (event.type === "reasoning") yield { ...event, text: runAfterReply(hooks, event.text, ctx) };
    else yield event;
  }
}

/**
 * Reads a streamed reply that the client already got, to keep its usage.
 * Best effort: a frozen instance loses the row, never the reply.
 */
function observe(env: Env, protocol: Protocol, body: ReadableStream<Uint8Array>, target: Target, req: Request, ir: IrRequest, inGroup: boolean): void {
  void inGroup;
  void req;
  void ir;
  const work = (async () => {
    let usage: IrUsage = {};
    try {
      for await (const event of readStream(protocol, sseEvents(body), target.model)) {
        if (event.type === "usage") usage = addUsage(usage, event.usage);
      }
    } catch {
      return;
    }
    await recordUsage(env, {
      id: newRecordId(env.now()),
      at: env.now(),
      agent: "",
      provider: target.provider.id,
      model: target.model,
      status: 200,
      millis: 0,
      inTokens: usage.input ?? 0,
      outTokens: usage.output ?? 0,
      cacheReadTokens: usage.cacheRead ?? 0,
      cacheWriteTokens: usage.cacheWrite ?? 0,
      reasoningTokens: usage.reasoning ?? 0,
      keyId: target.provider.id,
      attempts: [],
    });
  })();
  void work;
}

async function record(
  env: Env,
  caller: Caller,
  target: Target | undefined,
  status: number,
  started: number,
  attempts: Attempt[],
  usage?: IrUsage,
): Promise<void> {
  await recordUsage(env, {
    id: newRecordId(started),
    at: started,
    agent: caller.agent,
    provider: target?.provider.id ?? attempts[attempts.length - 1]?.provider ?? "",
    model: target?.model ?? attempts[attempts.length - 1]?.model ?? "",
    status,
    millis: env.now() - started,
    inTokens: usage?.input ?? 0,
    outTokens: usage?.output ?? 0,
    cacheReadTokens: usage?.cacheRead ?? 0,
    cacheWriteTokens: usage?.cacheWrite ?? 0,
    reasoningTokens: usage?.reasoning ?? 0,
    keyId: target?.provider.id,
    attempts,
  });
}

export function parse(protocol: Protocol, body: unknown): IrRequest {
  switch (protocol) {
    case "chat":
      return parseChatRequest(body);
    case "responses":
      return parseResponsesRequest(body);
    case "anthropic":
      return parseAnthropicRequest(body);
    case "gemini":
      return parseGeminiRequest(body);
  }
}

function build(from: Protocol, to: Protocol, ir: IrRequest, model: string): unknown {
  void from;
  switch (to) {
    case "chat":
      return buildChatRequest(ir, model);
    case "responses":
      return buildResponsesRequest(ir, model);
    case "anthropic":
      return buildAnthropicRequest(ir, model);
    case "gemini":
      return buildGeminiRequest(ir, model);
  }
}

function parseResponse(protocol: Protocol, body: unknown): IrResponse {
  switch (protocol) {
    case "chat":
      return parseChatResponse(body);
    case "responses":
      return parseResponsesResponse(body);
    case "anthropic":
      return parseAnthropicResponse(body);
    case "gemini":
      return parseGeminiResponse(body);
  }
}

function responseFor(protocol: Protocol, ir: IrResponse, model: string): unknown {
  switch (protocol) {
    case "chat":
      return buildChatResponse(ir, model);
    case "responses":
      return buildResponsesResponse(ir, model);
    case "anthropic":
      return buildAnthropicResponse(ir, model);
    case "gemini":
      return buildGeminiResponse(ir, model);
  }
}

function readStream(protocol: Protocol, events: AsyncIterable<{ event?: string; data: string }>, model: string): AsyncGenerator<IrStreamEvent> {
  switch (protocol) {
    case "chat":
      return readChatStream(events, model);
    case "responses":
      return readResponsesStream(events, model);
    case "anthropic":
      return readAnthropicStream(events, model);
    case "gemini":
      return readGeminiStream(events, model);
  }
}

function writeStream(protocol: Protocol, events: AsyncIterable<IrStreamEvent>, model: string, id: string): AsyncGenerator<Uint8Array> {
  switch (protocol) {
    case "chat":
      return writeChatStream(events, model, id);
    case "responses":
      return writeResponsesStream(events, model, id);
    case "anthropic":
      return writeAnthropicStream(events, model, id);
    case "gemini":
      return writeGeminiStream(events, model);
  }
}

export function upstreamURL(target: Target, protocol: Protocol): string | undefined {
  const base = (target.provider.base[protocol] ?? "").replace(/\/+$/, "");
  if (!base) return undefined;
  switch (protocol) {
    case "chat":
      return `${base}/chat/completions`;
    case "responses":
      return `${base}/responses`;
    case "anthropic":
      return `${base}/messages`;
    case "gemini":
      return `${base}/models/${encodeURIComponent(target.model)}:generateContent`;
  }
}

export function streamingURL(url: string, protocol: Protocol): string {
  if (protocol !== "gemini") return url;
  const base = url.replace(/:generateContent$/, "");
  return `${base}:streamGenerateContent?alt=sse`;
}

function upstreamHeaders(clientReq: Request, target: Target, protocol: Protocol, stream: boolean): Headers {
  const headers = new Headers({ "content-type": "application/json", accept: stream ? "text/event-stream" : "application/json" });
  const key = target.provider.key;
  const auth = target.provider.auth ?? defaultAuth(protocol);
  if (key) {
    if (auth === "bearer") headers.set("authorization", `Bearer ${key}`);
    else if (auth === "x-api-key") headers.set("x-api-key", key);
    else if (auth === "x-goog-api-key") headers.set("x-goog-api-key", key);
  }
  if (protocol === "anthropic") {
    headers.set("anthropic-version", clientReq.headers.get("anthropic-version") ?? "2023-06-01");
    // A client's beta list is the vendor's business, not ours to guess.
    const beta = clientReq.headers.get("anthropic-beta");
    if (beta) headers.set("anthropic-beta", beta);
  }
  for (const [name, value] of Object.entries(target.provider.headers ?? {})) headers.set(name, value);
  headers.set("user-agent", clientReq.headers.get("user-agent") ?? "magpie-edge");
  return headers;
}

function defaultAuth(protocol: Protocol): Provider["auth"] {
  switch (protocol) {
    case "anthropic":
      return "x-api-key";
    case "gemini":
      return "x-goog-api-key";
    default:
      return "bearer";
  }
}

function upstreamMessage(text: string): string | undefined {
  if (!text) return undefined;
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const error = parsed.error as Record<string, unknown> | string | undefined;
    if (typeof error === "string") return error;
    if (error && typeof error === "object") {
      const message = error.message;
      if (typeof message === "string" && message) return message;
    }
    const message = parsed.message;
    if (typeof message === "string" && message) return message;
  } catch {
    // Not JSON: the vendor's words are still the most useful thing to say.
  }
  return text.slice(0, 400);
}

export { targetRef, resolveModel };
export type { ResolvedModel };
