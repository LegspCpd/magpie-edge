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
import type { IrFinish, IrRequest, IrResponse, IrStreamEvent, IrUsage } from "./ir.js";
import { addUsage } from "./ir.js";
import { protocolFor, resolveModel, targetRef, type Target } from "./model.js";
import { canFailOver, classify, loadRests, markRest, nextCursor, order, restUntil } from "./routing.js";
import { newRecordId, recentRows, recordUsage } from "./usage.js";
import { sessionOf } from "./conversations.js";
import type { Attempt, Env, FailureKind, GatewayKey, Group, Provider, ProviderKey, Protocol } from "./types.js";
import { keyAllows, keyID } from "./keys.js";
import { budgetVerdict } from "./budget.js";
import { dropPin, loadPin, pinFirst, pinFor, pinsKept, savePin } from "./affinity.js";
import { loadSettings } from "./ui.js";
import { exportSpan, exporterOf } from "./otlp.js";
import { refreshAccounts } from "./vendors/accounts.js";
import { BUILTINS, activeHooks, allowWords, ruleWords, runAfterReply, runBeforeRequest, type PluginContext, type PluginHooks } from "./plugins.js";
import { applyMiddleware, maskReply, middlewareOf, thinkingIntoText, thinkingStripper, thinkTagsMode } from "./middlewareplugins.js";
import {
  applyPackReply,
  applyPackRequest,
  captureMemory,
  companyGuardMasks,
  isEmptyReply,
  notifyTurn,
  orderTargets,
  packStream,
  packOf,
  recallMemory,
  serviceTierOf,
  type PackConfig,
} from "./middlewarepack.js";
import { restoreText } from "./plugins.js";
import { withThinkingBudget } from "./anthropic.js";
import { agentModelOf, agentOfRequest } from "./agentpack.js";

/** Everything a request needs from the deployment, loaded once per request. */
export interface Catalog {
  providers: Provider[];
  groups: Group[];
  keys: GatewayKey[];
  /** The vendor plugins the operator switched off, for the renewal path. */
  pluginsOff?: Record<string, boolean>;
  /** False when that map could not be read. */
  pluginsOffKnown?: boolean;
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
  catalogIn: Catalog,
  caller: Caller,
): Promise<Response> {
  let catalog: Catalog = catalogIn;
  const started = env.now();
  // A multimodal turn can carry several screenshots: the cap is the largest
  // this deployment takes, and going over it says so plainly rather than
  // reading half a body and failing at the vendor (upstream #9195).
  const body = await readJson(req, 24 * 1024 * 1024);
  if (!body.ok) return errorResponse(from, body.status, body.message);
  // The conversation the agent says this turn belongs to, when it says one.
  const session = sessionOf(req.headers, body.value);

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

  // A key held to a budget is checked against what it has used, before this
  // request goes out (as magpie's budget point does).
  const budget = await budgetVerdict(env, caller.key, (limit) => recentRows(env, limit));
  if (!budget.ok) {
    return errorResponse(from, 429, budget.why ?? "this key has used its budget", "rate_limit_error");
  }

  // A sign-in about to expire is renewed here, on the path that uses it — and
  // before the model is resolved, so the candidate carries the new token
  // rather than the one the vendor just refused.
  // An unreadable settings file leaves the switches unknown, and an unknown
  // switch is never "nothing is off": no sign-in is renewed until it is read.
  const refreshed =
    catalog.pluginsOffKnown === false
      ? { saved: 0, errors: [] as string[] }
      : await refreshAccounts(env.store, env, catalog.pluginsOff ?? {}).catch(() => ({ saved: 0, errors: [] as string[] }));
  if (refreshed.saved > 0) {
    const again = await import("./config.js").then((module) => module.loadCatalog(env)).catch(() => undefined);
    if (again) catalog = again;
  }
  // A plugin that rewrites the request runs once, before any candidate sees
  // it, and its placeholders are put back in whatever answer comes out.
  const pluginContext: PluginContext = { masks: new Map(), allow: [], rules: [] };
  let replyHooks: PluginHooks[] = [];
  let settings: Awaited<ReturnType<typeof loadSettings>> | undefined;
  // A plugin that changed the request's shape (a prompt added, a field set)
  // makes the client's own bytes the wrong body to relay.
  let rewritten = false;
  try {
    settings = await loadSettings(env);
    // The marketplace's middleware plugins that are pure policy — a system
    // prompt added, a model sent under another name, fields set, words guarded
    // — run before the model is resolved, since one of them picks the model.
    const middleware = applyMiddleware(middlewareOf(settings), ir, caller.agent);
    if (middleware.refused) return errorResponse(from, 403, middleware.refused, "invalid_request_error");
    ir = middleware.ir;
    rewritten = middleware.changed;
    replyHooks = wordingHooks(settings);
    pluginContext.allow = allowWords(settings);
    pluginContext.rules = ruleWords(settings);
  } catch {
    // A settings file that cannot be read means the defaults, never "run the
    // plugin anyway".
    replyHooks = [];
  }

  // The rest of the marketplace's middleware: the ones that thin a history,
  // guard it, narrow tools, cloak a system prompt or swap company names.
  const pack: PackConfig = settings ? packOf(settings) : {};
  if (settings) {
    try {
      const staged = applyPackRequest(pack, ir, caller.agent);
      if (staged.refused) return errorResponse(from, 403, staged.refused, "invalid_request_error");
      if (staged.changed) {
        ir = staged.ir;
        rewritten = true;
      }
      // The stages that rewrite a reply need the reply read, not relayed.
      if (pack.fixToolArgs || pack.toolSummary || pack.emptyReply) rewritten = true;
      const guard = pack.companyGuard;
      if (guard && Array.isArray(guard.names) && guard.names.length > 0) {
        const guarded = companyGuardMasks(ir, guard.names);
        ir = guarded.ir;
        rewritten = true;
        for (const [alias, name] of guarded.aliases) pluginContext.masks.set(alias, name);
        const aliases = guarded.aliases;
        replyHooks = [...replyHooks, { afterReply: (text: string) => restoreText(text, aliases) }];
      }
    } catch {
      // A pack that cannot be applied leaves the request as the client sent it.
    }
  }
  // A memory service the operator runs is asked once per turn, before the
  // model sees the turn.
  if (settings && pack.memory && pack.memory.url) {
    const recalled = await recallMemory(env, pack, lastUserText(ir));
    if (recalled) {
      ir = { ...ir, system: [...ir.system, ["Recalled context:", recalled].join(" ")] };
      rewritten = true;
    }
  }

  // An agent that was given a model here uses it: the store's row for that
  // agent is what the request is routed by.
  if (settings) {
    const asked = agentModelOf(settings as unknown as Record<string, unknown>, agentOfRequest(caller.agent, req.headers.get("x-magpie-agent")));
    if (asked && asked !== "magpie" && asked !== ir.model) {
      ir = { ...ir, model: asked };
      rewritten = true;
    }
  }

  const thinkInto = settings ? thinkTagsMode(middlewareOf(settings)) === "to_content" : false;
  // Its reply is rewritten too, so the client's bytes are not what goes back.
  if (thinkInto) rewritten = true;
  const resolved = resolveModel(ir.model, catalog.providers, catalog.groups);
  if (resolved.targets.length === 0) return errorResponse(from, 404, resolved.error ?? `no provider serves ${ir.model}`);

  // Masking is the operator's choice per provider: a model routed only to
  // providers listed as unmasked goes out as it came.
  if (settings) {
    try {
      const routes = Array.isArray(settings["redactRoutes"]) ? (settings["redactRoutes"] as string[]) : [];
      const unmasked = resolved.targets.every((target) => routes.includes(target.provider.id));
      replyHooks = [...(unmasked ? [] : activeHooks(BUILTINS, settings)), ...replyHooks];
      if (replyHooks.length > 0) {
        ir = runBeforeRequest(replyHooks, ir, pluginContext);
        rewritten = true;
      }
    } catch {
      replyHooks = [];
    }
  }

  const attempts: Attempt[] = [];
  const rests = await loadRests(env.store, started);
  const mode = resolved.group?.routing ?? "order";
  const cursor = mode === "rotate" ? await nextCursor(env.store, resolved.targets.length) : 0;
  // A conversation the gateway answered before goes back to the same model
  // while the pin holds: the vendor's cache and the continuity are worth more
  // than a fresh pick.
  const pin = pinsKept(env.store) ? await loadPin(env, session, started) : undefined;
  // A reserve routing or AgentCompass profile reorders the candidates it was
  // given; a pin still wins.
  const ordered = orderTargets(pack, resolved.targets, (target) => ({
    subscription: target.provider.id.startsWith("sub-") || target.provider.base && /subscription/i.test(target.provider.name ?? ""),
    price: (target.provider.models.find((model) => model.id === target.model)?.price?.input ?? 0) as number,
  }));
  const targets = pinFirst(order(ordered, mode, rests, { cursor }), pin);

  // `warmups`: a session's first turn warms the vendor's cache with a one-token
  // request, so the real turn is not the one that pays for the cold start.
  if (settings?.["warmups"] === true && session) {
    const warmed = (await env.store.get(`warmups/${session}.json`).catch(() => undefined)) as { at?: unknown } | undefined;
    if (!warmed) {
      const first = targets[0];
      if (first) afterTurn(env, warmUp(env, first, ir));
      await env.store.put(`warmups/${session}.json`, { at: env.now() }).catch(() => undefined);
    }
  }

  let lastFailure: { status: number; message: string; kind: FailureKind } | undefined;
  let attemptNo = 0;

  for (const target of targets) {
    // A provider with several keys is asked on each in turn: one that answers
    // 401 or 429 rests that key alone, and the next request starts on another.
    // A resting key is tried after the free ones — and still tried when it is
    // the only one left: a rest is an ordering signal, not a refusal to ever
    // ask the vendor again (the vendor itself is the better judge).
    const allKeys = keysOf(target.provider);
    const freeKeys = allKeys.filter((key) => !isResting(rests, target.provider.id, key));
    const attemptKeys = freeKeys.length > 0 ? freeKeys : allKeys;
    for (const key of attemptKeys) {
      attemptNo += 1;
      const attemptStart = env.now();
      const upstreamProtocol = protocolFor(target);
      const outcome = await attemptOnce(req, env, from, upstreamProtocol, ir, ir.model, body.bytes, target, caller, attempts, replyHooks, pluginContext, started, key, session, rewritten, thinkInto, pack);

    if (outcome.ok) {
      // The model that answered this turn answers the next one, while the
      // group's `stays` says the pin holds.
      attempts.push({ provider: target.provider.id, model: target.model, status: outcome.status, millis: env.now() - attemptStart, keyId: key.id });
      // A stream writes its own row when it ends, with the usage the vendor
      // reported; a whole reply has its usage already.
      if (outcome.usageKnown) {
        await record(env, caller, target, outcome.status, started, attempts, outcome.usage, session);
      }
      const until = pinFor(resolved.group, started);
      if (until !== undefined) await savePin(env, session, target, until);
      return outcome.response;
    }

      attempts.push({ provider: target.provider.id, model: target.model, status: outcome.status, error: outcome.message, millis: env.now() - attemptStart, keyId: key.id });
      lastFailure = { status: outcome.status, message: outcome.message, kind: outcome.kind };

      if (outcome.clientFault) {
        // A 4xx the vendor blamed on the request itself: no other candidate
        // would take it either, and resting anything would be a lie.
        await record(env, caller, undefined, outcome.status, started, attempts, undefined, session);
        return errorResponse(from, outcome.status, outcome.message, "invalid_request_error");
      }

      // A credential the vendor refused ends the pin: a session that stays on
      // it fails every turn the same way (upstream #10539).
      if (outcome.kind === "auth" || outcome.kind === "forbidden") await dropPin(env, session);
      const rest = restUntil(outcome.kind, { retryAfterHeader: outcome.retryAfter, now: env.now(), attempt: attemptNo });
      if (rest.until > env.now()) await markRest(env.store, target, outcome.kind, rest.why, rest.until, env.now(), key);
      if (!canFailOver(outcome.kind)) break;
    }
  }

  await record(env, caller, undefined, lastFailure?.status ?? 502, started, attempts, undefined, session);
  if (reportsTurn(pack)) {
    afterTurn(
      env,
      notifyTurn(env, pack, {
        ok: false,
      millis: env.now() - started,
      agent: caller.agent,
      model: ir.model,
      provider: attempts[attempts.length - 1]?.provider ?? "",
        reason: lastFailure?.message ?? "every candidate refused the request",
      }),
    );
  }
  return errorResponse(from, lastFailure?.status ?? 502, lastFailure?.message || "every candidate refused the request", "upstream_error");
}

type Outcome =
  | { ok: true; response: Response; status: number; usageKnown: boolean; usage?: IrUsage }
  | { ok: false; status: number; message: string; kind: FailureKind; retryAfter?: string | null; clientFault?: boolean };

async function attemptOnce(
  clientReq: Request,
  env: Env,
  from: Protocol,
  to: Protocol,
  ir: IrRequest,
  asked: string,
  rawBody: Uint8Array,
  target: Target,
  caller: Caller,
  attempts: Attempt[],
  replyHooks: PluginHooks[],
  pluginContext: PluginContext,
  started: number,
  key: ProviderKey | undefined,
  session: string,
  rewritten = false,
  thinkInto = false,
  pack: PackConfig = {},
): Promise<Outcome> {
  // `middleware-service-tier`: what this vendor is asked for, when the request
  // is one it applies to.
  const tier = serviceTierOf(pack, asked, target.provider.id);
  const base = upstreamURL(target, to);
  if (!base) return { ok: false, status: 502, message: `provider ${target.provider.id} has no base URL for ${to}`, kind: "bad_request" };
  // A relay that only answers streams is asked for one, and the answer is
  // gathered into the whole reply the client wanted.
  const streamOnly = target.provider.streamOnly === true && !ir.stream;
  const askingStream = ir.stream || streamOnly;
  const url = askingStream ? streamingURL(base, to) : base;

  // A rewritten body goes through the representation. Two things force that:
  // the client's protocol differs from the vendor's, or a plugin (masking,
  // say) changed the request — sending the client's own bytes would undo it.
  // `middleware-service-tier`: the field this vendor's request carries.
  // A model that publishes the most a reply may ask for is not asked for
  // more: a client's own cap (upstream #8558) would come back a 400.
  // A group may hold models of different sizes: the cap is this member's, so a
  // reply asked for more than this one takes is cut to what it takes rather
  // than refused (upstream #6312).
  const spec = target.provider.models.find((model) => model.id === target.model);
  const caps = [spec?.maxOutput, spec?.contextWindow].filter((value): value is number => typeof value === "number" && value > 0);
  const cap = caps.length > 0 ? Math.min(...caps) : undefined;
  // A model that says which reasoning levels it takes gets one of them: a
  // level from another vendor's ladder is mapped to the nearest it knows
  // rather than refused (upstream #6845).
  const efforts = spec?.efforts ?? [];
  const askedEffort = ir.reasoningEffort;
  let effortMapped = false;
  if (askedEffort && efforts.length > 0 && !efforts.includes(askedEffort)) {
    const ladder = ["minimal", "low", "medium", "high", "xhigh", "max"];
    const want = ladder.indexOf(askedEffort);
    let best = efforts[0]!;
    let gap = Number.POSITIVE_INFINITY;
    for (const known of efforts) {
      const at = ladder.indexOf(known);
      const distance = want < 0 || at < 0 ? efforts.indexOf(known) : Math.abs(at - want);
      if (distance < gap) {
        gap = distance;
        best = known;
      }
    }
    ir = { ...ir, reasoningEffort: best };
    effortMapped = true;
  }
  const clamped = Boolean(cap && cap > 0 && (ir.maxTokens ?? 0) > cap);
  const withinCap: IrRequest = clamped ? { ...ir, maxTokens: cap } : ir;
  const withTier: IrRequest = tier ? { ...withinCap, raw: { ...(withinCap.raw ?? {}), service_tier: tier } } : withinCap;
  const mustTranslate = from !== to || pluginContext.masks.size > 0 || replyHooks.length > 0 || rewritten || tier !== "" || clamped || effortMapped;
  let payload = mustTranslate || streamOnly
    ? new TextEncoder().encode(
        JSON.stringify({ ...((build(from, to, withTier, target.model) as unknown) as Record<string, unknown>), stream: askingStream }),
      )
    : renameModel(rawBody, asked, target.model);
  // A thinking block with no budget is refused by a strict Anthropic endpoint:
  // one is filled in, from the effort asked for.
  if (to === "anthropic") {
    try {
      const body = JSON.parse(new TextDecoder().decode(payload)) as Record<string, unknown>;
      const filled = withThinkingBudget(body);
      if (filled !== body) payload = new TextEncoder().encode(JSON.stringify(filled));
    } catch {
      // bytes that are not JSON are relayed as they are
    }
  }
  const headers = upstreamHeaders(clientReq, target, to, askingStream, key?.key);

  const timeout = AbortSignal.timeout(askingStream ? STREAM_TIMEOUT_MS : WHOLE_TIMEOUT_MS);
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
    // A vendor that refuses a parameter this model does not take is asked
    // again without it, once: temperature on a reasoning model, a penalty, a
    // thinking block (upstream #6388, #9471, #7781).
    if (kind === "bad_request") {
      const drop = refusedParameter(text);
      if (drop) {
        try {
          const body = JSON.parse(new TextDecoder().decode(payload)) as Record<string, unknown>;
          if (Object.prototype.hasOwnProperty.call(body, drop)) {
            delete body[drop];
            const again = await env.upstream(url, {
              method: "POST",
              headers,
              body: new TextEncoder().encode(JSON.stringify(body)) as unknown as BodyInit,
              signal: AbortSignal.timeout(askingStream ? STREAM_TIMEOUT_MS : WHOLE_TIMEOUT_MS),
            });
            if (again.ok) res = again;
            else
              return {
                ok: false,
                status: again.status,
                message: upstreamMessage(await again.text().catch(() => "")) || `${target.provider.id} answered ${again.status}`,
                kind: classify(again.status, ""),
                retryAfter: again.headers.get("retry-after"),
                clientFault: true,
              };
          }
        } catch {
          // bytes that are not JSON have no parameter to drop
        }
      }
    }
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        message,
        kind,
        retryAfter: res.headers.get("retry-after"),
        clientFault: kind === "bad_request",
      };
    }
  }

  const headersOut = {
    "x-magpie-provider": target.provider.id,
    "x-magpie-model": target.model,
  };

  if (streamOnly) {
    // The relay's events, gathered: what a client that asked for a whole reply
    // gets, and what the ledger records.
    const gathered = await collectStream(readStream(to, sseEvents(res.body ?? new ReadableStream()), target.model), ir.model);
    const body = responseFor(from, restore(applyPackReply(pack, gathered), replyHooks, pluginContext), ir.model);
    return {
      ok: true,
      status: 200,
      usageKnown: true,
      usage: gathered.usage,
      response: new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headersOut },
      }),
    };
  }
  if (!ir.stream) {
    const json = (await res.json().catch(() => undefined)) as unknown;
    if (json === undefined) return { ok: false, status: 502, message: `${target.provider.id} answered no JSON`, kind: "server_error" };
    const parsed = parseResponse(mustTranslate ? to : from, json);
    const usage = parsed.usage;
    // An answer with nothing in it is not an answer: a group walks to its next
    // member rather than handing an agent an empty turn (upstream #11019).
    // `middleware-empty-reply` wants an empty turn to reach the client, so a
    // deployment that turned it on keeps the empty reply instead of walking on.
    if (!parsed.text.trim() && parsed.toolCalls.length === 0 && !parsed.reasoning.trim() && pack.emptyReply !== true) {
      return { ok: false, status: 502, message: `${target.provider.id} answered nothing`, kind: "server_error" };
    }
    if (!mustTranslate) {
      // The reply is relayed as the vendor sent it, and the turn is still
      // reported: a push or a mail does not need the reply read.
      if (reportsTurn(pack)) {
        afterTurn(
          env,
          notifyTurn(env, pack, { ok: true, millis: env.now() - started, agent: caller.agent, model: ir.model, provider: target.provider.id, text: parsed.text }).then(() =>
            captureMemory(env, pack, { agent: caller.agent, model: ir.model, user: lastUserText(ir), reply: parsed.text }),
          ),
        );
      }
      return {
        ok: true,
        status: 200,
        usageKnown: true,
        usage,
        response: new Response(JSON.stringify(json), {
          status: 200,
          headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headersOut },
        }),
      };
    }
    // A Chat reply's thinking put into its text, as `middleware-think-tags`
    // asks in its other mode: a client that shows only the text.
    const whole = thinkInto && parsed.reasoning
      ? { ...parsed, text: thinkingIntoText(parsed.text, parsed.reasoning) }
      : parsed;
    const staged = applyPackReply(pack, whole);
    // `middleware-empty-reply`: a turn with reasoning but no text is not done;
    // it is reported as cut short so the client asks again.
    const emptied = isEmptyReply(pack, staged);
    const restored = restore(staged, replyHooks, pluginContext);
    const clientBody = responseFor(from, emptied ? { ...restored, finish: "length" as const } : restored, ir.model);
    if (reportsTurn(pack)) {
      afterTurn(
        env,
        notifyTurn(env, pack, { ok: !emptied, millis: env.now() - started, agent: caller.agent, model: ir.model, provider: target.provider.id, reason: emptied ? "the reply had no text" : undefined, text: staged.text }).then(() =>
          captureMemory(env, pack, { agent: caller.agent, model: ir.model, user: lastUserText(ir), reply: staged.text }),
        ),
      );
    }
    return {
      ok: true,
      status: 200,
      usageKnown: true,
      usage,
      response: new Response(JSON.stringify(clientBody), {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headersOut },
      }),
    };
  }

  if (!res.body) return { ok: false, status: 502, message: `${target.provider.id} answered no stream`, kind: "server_error" };

  if (!mustTranslate) {
    // The vendor's own bytes, as the Go gateway relays them: nothing a
    // translation could lose. One row is written when the stream ends.
    const [toClient, toLedger] = res.body.tee();
    const recordStream = (async () => {
      let usage: IrUsage = {};
      try {
        for await (const event of readStream(to, sseEvents(toLedger), target.model)) {
          if (event.type === "usage") usage = addUsage(usage, event.usage);
        }
      } catch {
        // A stream cut short keeps what it counted.
      }
      await record(env, caller, target, 200, started, attempts, usage, session);
    })();
    void recordStream;
    return {
      ok: true,
      status: 200,
      usageKnown: false,
      response: new Response(toClient, { status: 200, headers: { ...SSE_HEADERS, ...headersOut } }),
    };
  }

  let usage: IrUsage = {};
  const translated = restoreEvents(packStream(readStream(to, sseEvents(res.body), target.model), pack), replyHooks, pluginContext, (event) => {
    if (event.type === "usage") usage = addUsage(usage, event.usage);
  });
  const out = writeStream(from, translated, ir.model, `${target.provider.id}-${Date.now().toString(36)}`);
  const bodyStream = readableFrom(async (controller) => {
    try {
      for await (const chunk of out) controller.enqueue(chunk);
    } finally {
      controller.close();
      await record(env, caller, target, 200, started, attempts, usage, session);
    }
  });
  return {
    ok: true,
    status: 200,
    usageKnown: false,
    response: new Response(bodyStream, { status: 200, headers: { ...SSE_HEADERS, ...headersOut } }),
  };
}

/**
 * The asked model replaced by the one the provider serves, in the client's own
 * bytes: every other field stays exactly as the agent sent it. A Chat request
 * for `deepseek/deepseek-v4-pro` reaches DeepSeek naming `deepseek-v4-pro`.
 */
export function renameModel(raw: Uint8Array, asked: string, native: string): Uint8Array {
  if (asked === native) return raw;
  let text: string;
  try {
    text = new TextDecoder().decode(raw);
  } catch {
    return raw;
  }
  const escaped = JSON.stringify(asked).slice(1, -1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (escaped.length === 0) return raw;
  const pattern = new RegExp(`("model"\\s*:\\s*")${escaped}(")`);
  if (!pattern.test(text)) {
    // Not a flat "model" field: fall back to the parsed document, which still
    // keeps every field even if it reorders them.
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (typeof parsed.model === "string") {
        parsed.model = native;
        return new TextEncoder().encode(JSON.stringify(parsed));
      }
    } catch {
      return raw;
    }
    return raw;
  }
  return new TextEncoder().encode(text.replace(pattern, `$1${native}$2`));
}

/** `wordGuard` put back as a reply hook, for the plugin that masks rather than refuses. */
/**
 * A streamed answer, gathered into the whole reply a client asked for: the
 * text in order, the tool calls by index, and what the vendor counted.
 */
async function collectStream(events: AsyncIterable<IrStreamEvent>, model: string): Promise<IrResponse> {
  let text = "";
  let reasoning = "";
  let finish: IrFinish = "stop";
  const calls = new Map<number, { id: string; name: string; args: string }>();
  let usage: IrUsage = {};
  for await (const event of events) {
    switch (event.type) {
      case "text":
        text += event.text;
        break;
      case "reasoning":
        reasoning += event.text;
        break;
      case "tool_start":
        calls.set(event.index, { id: event.id, name: event.name, args: "" });
        break;
      case "tool_args": {
        const call = calls.get(event.index) ?? { id: `call-${event.index}`, name: "", args: "" };
        call.args += event.delta;
        calls.set(event.index, call);
        break;
      }
      case "usage":
        usage = addUsage(usage, event.usage);
        break;
      case "finish":
        finish = event.finish;
        break;
      default:
        break;
    }
  }
  return {
    id: `stream-${Math.random().toString(36).slice(2, 10)}`,
    model,
    text,
    reasoning,
    toolCalls: [...calls.values()].map((call) => ({ type: "tool_call" as const, id: call.id, name: call.name, arguments: call.args })),
    finish,
    usage,
  };
}

/**
 * The parameter a vendor refused, when its words name one this gateway sends:
 * `temperature`, `top_p`, `presence_penalty`, `frequency_penalty`, `thinking`.
 */
function refusedParameter(text: string): string | undefined {
  const words = text.toLowerCase();
  if (!/unsupported|not support|invalid|unrecognized|unknown|not allowed|does not accept/.test(words)) return undefined;
  for (const name of ["temperature", "top_p", "presence_penalty", "frequency_penalty", "thinking", "reasoning"]) {
    if (words.includes(name)) {
      // A body field is the protocol's spelling of it, not the message's.
      return name === "reasoning" ? "reasoning_effort" : name;
    }
  }
  return undefined;
}

/** A one-token turn on the provider a session will use, whose answer is thrown away. */
async function warmUp(env: Env, target: Target, ir: IrRequest): Promise<void> {
  const url = target.provider.base[target.provider.api] ?? "";
  if (!url) return;
  const headers = new Headers({ "content-type": "application/json", accept: "application/json" });
  const key = target.provider.key;
  if (key) headers.set("authorization", `Bearer ${key}`);
  for (const [name, value] of Object.entries(target.provider.headers ?? {})) headers.set(name, value);
  const body = build("chat", target.provider.api, { ...ir, stream: false, maxTokens: 1, messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }], tools: [] }, target.model);
  await env.upstream(url, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) }).catch(() => undefined);
}

/** Whether a push, a mail or a memory is configured at all: nothing is left running otherwise. */
function reportsTurn(pack: PackConfig): boolean {
  return Boolean(pack.notify?.url || pack.mailWatch?.api || (pack.memory?.url && pack.memory.capture === true));
}

/**
 * What a turn leaves to run after its reply: a push, a mail, a memory
 * recorded. The platform's `waitUntil` holds it open; without one (a test, a
 * local run) it is still run.
 */
function afterTurn(env: Env, work: Promise<void>): void {
  const settled = work.catch(() => undefined);
  if (env.waitUntil) env.waitUntil(settled);
  else void settled;
}

/** The text of the request's last user message: what a memory service is asked about. */
function lastUserText(ir: IrRequest): string {
  for (let at = ir.messages.length - 1; at >= 0; at -= 1) {
    const message = ir.messages[at];
    if (message?.role !== "user") continue;
    const text = message.parts.map((part) => (part.type === "text" ? part.text : "")).join(" ").trim();
    if (text) return text;
  }
  return ir.messages.map((message) => message.parts.map((part) => (part.type === "text" ? part.text : "")).join(" ")).join("\n").slice(0, 4000);
}

function wordingHooks(settings: Parameters<typeof middlewareOf>[0]): PluginHooks[] {
  const config = middlewareOf(settings);
  const hooks: PluginHooks[] = [];
  // `middleware-think-tags` in its strip mode: a reply that opens with a
  // thinking block has it taken out, across a stream's events.
  if (thinkTagsMode(config) === "strip") {
    const strip = thinkingStripper();
    hooks.push({ afterReply: (text) => strip(text) });
  }
  if (config.wordGuard && config.wordGuard.action !== "deny") hooks.push({ afterReply: (text) => maskReply(config, text) });
  return hooks;
}

/** A whole reply with a plugin's placeholders put back. */
function restore(parsed: IrResponse, hooks: PluginHooks[], ctx: PluginContext): IrResponse {
  // A reply hook runs whether or not anything was masked: a word guard rewrites
  // the reply without needing a placeholder.
  if (hooks.length === 0) return parsed;
  return {
    ...parsed,
    text: runAfterReply(hooks, parsed.text, ctx),
    reasoning: runAfterReply(hooks, parsed.reasoning, ctx),
    toolCalls: parsed.toolCalls.map((call) => ({ ...call, arguments: runAfterReply(hooks, call.arguments, ctx) })),
  };
}

/**
 * Puts back what a plugin masked, as the reply streams.
 *
 * A placeholder can be split across two deltas (`«magpie:` then `1»`), so a
 * tail that could still become one is held back and written with the text
 * that completes it, and whatever is left is flushed at the end.
 */
export async function* restoreEvents(
  events: AsyncIterable<IrStreamEvent>,
  hooks: PluginHooks[],
  ctx: PluginContext,
  observe: (event: IrStreamEvent) => void = () => {},
): AsyncGenerator<IrStreamEvent> {
  if (hooks.length === 0) {
    for await (const event of events) {
      observe(event);
      yield event;
    }
    return;
  }
  if (ctx.masks.size === 0) {
    // Nothing was masked, so nothing has to be held back: the hooks run on
    // every text as it comes.
    for await (const event of events) {
      observe(event);
      if (event.type === "text" || event.type === "reasoning") yield { ...event, text: runAfterReply(hooks, event.text, ctx) };
      else if (event.type === "tool_args") yield { ...event, delta: runAfterReply(hooks, event.delta, ctx) };
      else yield event;
    }
    return;
  }
  const longest = Math.max(...[...ctx.masks.keys()].map((placeholder) => placeholder.length), 0);
  // One pass, one buffer per field: a placeholder's halves arrive as two
  // deltas of the same field, and each field is flushed when the stream ends.
  const held: Record<"text" | "reasoning", string> = { text: "", reasoning: "" };
  for await (const event of events) {
    observe(event);
    if (event.type === "tool_args") {
      yield { ...event, delta: runAfterReply(hooks, event.delta, ctx) };
      continue;
    }
    if (event.type !== "text" && event.type !== "reasoning") {
      // A usage or ping event can arrive in the middle of a placeholder (a
      // Chat upstream that counts per chunk): it passes without flushing.
      // Anything that ends the turn or starts another block flushes first, so
      // no text is written past the finish or into the next block.
      const boundary = event.type !== "usage" && event.type !== "ping" && event.type !== "start";
      if (boundary) {
        for (const field of ["text", "reasoning"] as const) {
          if (!held[field]) continue;
          yield { type: field, text: runAfterReply(hooks, held[field], ctx) } as IrStreamEvent;
          held[field] = "";
        }
      }
      yield event;
      continue;
    }
    const field = event.type;
    held[field] += event.text;
    const cut = safeCut(held[field], longest);
    if (cut <= 0) continue;
    const ready = held[field].slice(0, cut);
    held[field] = held[field].slice(cut);
    yield { type: field, text: runAfterReply(hooks, ready, ctx) } as IrStreamEvent;
  }
  for (const field of ["text", "reasoning"] as const) {
    if (held[field]) yield { type: field, text: runAfterReply(hooks, held[field], ctx) } as IrStreamEvent;
  }
}

/** How much of `text` is safe to write now: everything but a possible placeholder prefix. */
function safeCut(text: string, longest: number): number {
  const open = text.lastIndexOf("«");
  if (open < 0) return text.length;
  const tail = text.slice(open);
  if (tail.length <= longest) return open;
  return text.length;
}

async function record(
  env: Env,
  caller: Caller,
  target: Target | undefined,
  status: number,
  started: number,
  attempts: Attempt[],
  usage?: IrUsage,
  session?: string,
): Promise<void> {
  const row = {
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
    // The gateway key that asked: a budget is held against this, never against
    // the provider's own key.
    callerKeyId: caller.key?.id,
    attempts,
    // The conversation the agent named: the sessions page is grouped from the
    // ledger, so one row is the whole record of the turn (and two requests at
    // once cannot lose each other's).
    session,
  };
  await recordUsage(env, row);
  // A collector the operator named gets the span, and the reply does not wait
  // for it: a slow collector must not hold a turn.
  try {
    const endpoint = exporterOf(env, (await loadSettings(env)) as Record<string, unknown>);
    if (endpoint) {
      const span = exportSpan(env, endpoint, row);
      // The platform keeps the work alive when it offers to; otherwise the
      // export is what it is — best effort.
      if (env.waitUntil) env.waitUntil(span);
      else void span;
    }
  } catch {
    // A settings file that cannot be read means no export, not a failed turn.
  }
}

/** The keys a provider may be asked on: its list, or the one it was saved with. */
export function keysOf(provider: Provider): ProviderKey[] {
  if (provider.keys && provider.keys.length > 0) return provider.keys;
  // The id never carries key material: the same hash the rest bookkeeping and
  // the ledger use.
  return provider.key ? [{ id: keyID(provider.key), key: provider.key }] : [{ id: "nokey", key: "" }];
}

/** Whether this key answered too recently to be asked again. */
function isResting(rests: { until: Map<string, { until: number }> }, providerID: string, key: ProviderKey): boolean {
  const entry = rests.until.get(`${providerID}:${key.id}`) ?? rests.until.get(providerID);
  return entry !== undefined && entry.until > Date.now();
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
  const body = bodyFor(to, ir, model);
  // Fields a middleware plugin set ride on top of what the protocol's own
  // builder wrote.
  return ir.raw && Object.keys(ir.raw).length > 0 ? { ...(body as Record<string, unknown>), ...ir.raw } : body;
}

function bodyFor(to: Protocol, ir: IrRequest, model: string): unknown {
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
      // A vendor's Anthropic-compatible root may or may not carry the version
      // (z.ai's is `…/api/anthropic`): the client always asks `<root>/v1/messages`.
      return /\/v1$/.test(base) ? `${base}/messages` : `${base}/v1/messages`;
    case "gemini":
      return `${base}/models/${encodeURIComponent(target.model)}:generateContent`;
  }
}

export function streamingURL(url: string, protocol: Protocol): string {
  if (protocol !== "gemini") return url;
  const base = url.replace(/:generateContent$/, "");
  return `${base}:streamGenerateContent?alt=sse`;
}

function upstreamHeaders(clientReq: Request, target: Target, protocol: Protocol, stream: boolean, override?: string): Headers {
  const headers = new Headers({ "content-type": "application/json", accept: stream ? "text/event-stream" : "application/json" });
  const key = override ?? target.provider.key;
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
  // A client that asks for reasoning to be included says so with a header the
  // vendor's own CLI sends: it is carried through, so a reconnected turn is
  // shaped as the first one was (upstream #10665).
  const include = clientReq.headers.get("x-reasoning-included");
  if (include) headers.set("x-reasoning-included", include);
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
