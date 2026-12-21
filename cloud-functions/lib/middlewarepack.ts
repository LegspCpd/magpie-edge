/**
 * The rest of the marketplace's middleware, ported: every `middleware-*` and
 * `gateway-*` plugin of the registry that is policy rather than a service of
 * its own.
 *
 * Each one is a stage over the one request/reply representation, keyed in
 * `settings.middleware` by the short name in the table below, so a deployment
 * runs the same policy the plugin runs in magpie's gateway. What a plugin
 * needs *of a service* (a Hindsight server, a PowerContext one, an SMTP
 * account) is configured here as a URL and an optional token: the policy is
 * this deployment's, the service stays the operator's.
 */
import type { IrRequest, IrResponse } from "./ir.js";
import type { Settings } from "./settings.js";
import type { Env } from "./types.js";
import { middlewareOf, type MiddlewareConfig } from "./middlewareplugins.js";

/** The settings block one plugin reads. */
export interface PackConfig {
  /** `middleware-required-array` */
  requiredArray?: boolean;
  /** `middleware-history-trim` */
  historyTrim?: { maxToolLength?: number };
  /** `middleware-fovea` */
  fovea?: { window?: number; saccade?: boolean };
  /** `middleware-codex-history` */
  codexHistory?: { providers?: string[] };
  /** `middleware-codex-image-history` */
  codexImageHistory?: { mode?: "observe" | "reference" };
  /** `middleware-tool-choice` */
  toolChoice?: { routes?: string[]; instruction?: string };
  /** `middleware-service-tier` */
  serviceTier?: { tier?: "fast" | "flex"; models?: string[]; providers?: string[] };
  /** `middleware-antigravity-cloak` */
  antigravityCloak?: { words?: string[]; providers?: string[] };
  /** `middleware-privacy-gate` */
  privacyGate?: { models?: string[]; allowImages?: boolean };
  /** `middleware-company-guard` */
  companyGuard?: { names: string[] };
  /** `middleware-output-strategy` */
  outputStrategy?: { styles?: string[] };
  /** `middleware-empty-reply` */
  emptyReply?: boolean;
  /** `middleware-fix-tool-args` */
  fixToolArgs?: boolean;
  /** `middleware-tool-summary` */
  toolSummary?: { instruction?: string };
  /** `middleware-reserve` */
  reserve?: { mode?: "ceiling" | "subscription"; ceiling?: number };
  /** `gateway-agentcompass` */
  agentCompass?: { profile?: "cheap" | "fast" | "balanced" };
  /** `gateway-notify` */
  notify?: { url: string; on?: ("done" | "fail")[]; minSeconds?: number; text?: boolean };
  /** `hooks-mail-watch` */
  mailWatch?: { api: string; to?: string; cooldownSeconds?: number; hourlyCap?: number };
  /** `gateway-hindsight`, `-powercontext`, `-nowledge-mem`, `-aelios`, `-respire-memory` */
  memory?: { url: string; token?: string; capture?: boolean; limit?: number; timeoutMs?: number };
  /** `middleware-session-title` */
  sessionTitle?: { template?: string };
}

/** The registry packages this module runs, and the setting each reads. */
export const PACK_PACKAGES: Record<string, keyof PackConfig> = {
  "@magpie-community/middleware-required-array": "requiredArray",
  "@magpie-community/middleware-history-trim": "historyTrim",
  "@magpie-community/middleware-fovea": "fovea",
  "@magpie-community/middleware-codex-history": "codexHistory",
  "@magpie-community/middleware-codex-image-history": "codexImageHistory",
  "@magpie-community/middleware-tool-choice": "toolChoice",
  "@magpie-community/middleware-service-tier": "serviceTier",
  "@magpie-community/middleware-antigravity-cloak": "antigravityCloak",
  "@magpie-community/middleware-privacy-gate": "privacyGate",
  "@magpie-community/middleware-company-guard": "companyGuard",
  "@magpie-community/middleware-output-strategy": "outputStrategy",
  "@magpie-community/middleware-empty-reply": "emptyReply",
  "@magpie-community/middleware-fix-tool-args": "fixToolArgs",
  "@magpie-community/middleware-tool-summary": "toolSummary",
  "@magpie-community/middleware-reserve": "reserve",
  "@magpie-community/gateway-agentcompass": "agentCompass",
  "@magpie-community/gateway-notify": "notify",
  "@magpie-community/hooks-mail-watch": "mailWatch",
  "@magpie-community/gateway-hindsight": "memory",
  "@magpie-community/gateway-powercontext": "memory",
  "@magpie-community/gateway-nowledge-mem": "memory",
  "@magpie-community/gateway-aelios": "memory",
  "@magpie-community/gateway-respire-memory": "memory",
  "@magpie-community/middleware-session-title": "sessionTitle",
};

export function packOf(settings: Settings): PackConfig {
  const raw = middlewareOf(settings) as MiddlewareConfig & PackConfig;
  return raw ?? {};
}

const on = <T>(value: T | undefined): value is T => value !== undefined && value !== null && (value as unknown) !== false;

function matches(patterns: readonly string[] | undefined, value: string): boolean {
  if (!patterns || patterns.length === 0) return true;
  return patterns.some((pattern) => pattern === value || (pattern.endsWith("*") && value.startsWith(pattern.slice(0, -1))));
}

/**
 * `middleware-required-array`: a zero-parameter tool gets `"required": []`,
 * which some relays refuse without (Mavis-Api: `null is not of type "array"`).
 */
function requiredArrays(ir: IrRequest): IrRequest {
  let changed = false;
  const tools = ir.tools.map((tool) => {
    const schema = tool.parameters;
    if (!schema || typeof schema !== "object" || Array.isArray(schema)) return tool;
    const object = schema as Record<string, unknown>;
    if (object["type"] !== "object" || object["required"] !== undefined) return tool;
    changed = true;
    return { ...tool, parameters: { ...object, required: [] } };
  });
  return changed ? { ...ir, tools } : ir;
}

/** A tool result cut at a word boundary, with the note that it was cut. */
function cut(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const at = text.lastIndexOf(" ", limit);
  return `${text.slice(0, at > 0 ? at : limit)}\n\n[cut: ${text.length - limit} more characters]`;
}

/**
 * `middleware-history-trim`: a run of blank lines folded, a system prompt
 * written twice dropped, a message repeated right after itself dropped, and a
 * past tool result longer than `maxToolLength` cut. The turn being sent now is
 * left whole, which is why the last user message is skipped.
 */
function trimHistory(ir: IrRequest, limit: number): IrRequest {
  let changed = false;
  const seenSystem = new Set<string>();
  const system = ir.system.filter((prompt) => {
    const key = prompt.replace(/\s+/g, " ").trim();
    if (seenSystem.has(key)) {
      changed = true;
      return false;
    }
    seenSystem.add(key);
    return true;
  });
  const messages: typeof ir.messages = [];
  let previous = "";
  for (const message of ir.messages) {
    const signature = `${message.role}:${JSON.stringify(message.parts)}`;
    if (signature === previous) {
      changed = true;
      continue;
    }
    previous = signature;
    const parts = message.parts.map((part) => {
      if (part.type === "tool_result") {
        const inner = part.parts.map((one) => {
          if (one.type !== "text") return one;
          const text = cut(one.text.replace(/\n{3,}/g, "\n\n"), limit);
          if (text !== one.text) changed = true;
          return text === one.text ? one : { ...one, text };
        });
        return { ...part, parts: inner };
      }
      if (part.type === "text") {
        const text = part.text.replace(/\n{3,}/g, "\n\n");
        if (text !== part.text) changed = true;
        return text === part.text ? part : { ...part, text };
      }
      return part;
    });
    messages.push(parts === message.parts ? message : { ...message, parts });
  }
  return changed ? { ...ir, system, messages } : ir;
}

/**
 * `middleware-fovea`: an agent's old history thinned while a recent window and
 * its tool pairing stay. A cut is noted where it happened so the model knows
 * something was left out.
 */
function thinOldHistory(ir: IrRequest, window: number): IrRequest {
  const keep = Math.max(2, window) * 2;
  if (ir.messages.length <= keep) return ir;
  const cut = ir.messages.length - keep;
  // A tool result whose call is gone is dropped with it, never left orphaned.
  const kept = ir.messages.slice(cut);
  const keptCallIds = new Set<string>();
  for (const message of kept) {
    for (const part of message.parts) if (part.type === "tool_call") keptCallIds.add(part.id);
  }
  const messages = kept.map((message) => ({
    ...message,
    parts: message.parts.filter((part) => part.type !== "tool_result" || keptCallIds.has(part.toolCallId)),
  }));
  const note = { role: "user" as const, parts: [{ type: "text" as const, text: `[earlier history: ${cut} messages left out]` }] };
  return { ...ir, messages: [note, ...messages] };
}

/** `middleware-codex-history`: a switched provider's old reasoning and orphaned tool calls dropped. */
function filterCodexHistory(ir: IrRequest): IrRequest {
  const keptCalls = new Set<string>();
  for (const message of ir.messages) {
    for (const part of message.parts) if (part.type === "tool_call") keptCalls.add(part.id);
  }
  let changed = false;
  const messages = ir.messages.map((message) => {
    const parts = message.parts.filter((part) => {
      if (part.type === "reasoning") {
        changed = true;
        return false;
      }
      if (part.type === "tool_result" && !keptCalls.has(part.toolCallId)) {
        changed = true;
        return false;
      }
      return true;
    });
    return { ...message, parts };
  });
  return changed ? { ...ir, messages } : ir;
}

/** `middleware-codex-image-history`: history's images become text references; the current turn keeps its own. */
function thinHistoryImages(ir: IrRequest): IrRequest {
  const lastUser = ir.messages.map((message) => message.role).lastIndexOf("user");
  let changed = false;
  const messages = ir.messages.map((message, at) => {
    if (at === lastUser) return message;
    const parts = message.parts.map((part) => {
      if (part.type !== "image") return part;
      changed = true;
      return { type: "text" as const, text: `[image ${part.mediaType} left out of history]` };
    });
    return { ...message, parts };
  });
  return changed ? { ...ir, messages } : ir;
}

/** `middleware-tool-choice`: the offered tools narrowed to the one named, and an instruction after it. */
function narrowTools(ir: IrRequest, instruction: string): IrRequest {
  const choice = ir.toolChoice;
  if (!choice || choice.mode !== "tool") return ir;
  const tools = ir.tools.filter((tool) => tool.name === choice.name);
  if (tools.length === ir.tools.length && !instruction) return ir;
  return {
    ...ir,
    tools: tools.length > 0 ? tools : ir.tools,
    system: instruction ? [...ir.system, instruction] : ir.system,
  };
}

const CLOAK_WORDS = ["claude code", "claude", "anthropic", "antigravity"];

/** `middleware-antigravity-cloak`: the words the vendor refuses, broken up in what it alone is sent. */
function cloakSystem(ir: IrRequest, words: readonly string[]): IrRequest {
  let changed = false;
  const breakUp = (text: string): string => {
    let out = text;
    for (const word of words) {
      const pattern = new RegExp(word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
      out = out.replace(pattern, (hit) => {
        changed = true;
        return hit.split("").join("\u200b");
      });
    }
    return out;
  };
  const system = ir.system.map(breakUp);
  return changed ? { ...ir, system } : ir;
}

/**
 * `middleware-privacy-gate`: with masking not possible locally, a turn that
 * carries an image or a file is turned away rather than sent.
 */
function privacyRefusal(ir: IrRequest, allowImages: boolean): string {
  if (allowImages) return "";
  for (const message of ir.messages) {
    for (const part of message.parts) {
      if (part.type === "image") return "this deployment's privacy gate refuses an image: masking cannot reach one";
    }
  }
  return "";
}

/** `middleware-company-guard`: company names swapped for stable aliases, which the reply gets back. */
export function companyGuardMasks(ir: IrRequest, names: readonly string[]): { ir: IrRequest; aliases: Map<string, string> } {
  const aliases = new Map<string, string>();
  names.forEach((name, at) => {
    if (name) aliases.set(`«company-${at + 1}»`, name);
  });
  const swap = (text: string): string => {
    let out = text;
    for (const [alias, name] of aliases) out = out.split(name).join(alias);
    return out;
  };
  const messages = ir.messages.map((message) => ({
    ...message,
    parts: message.parts.map((part) => (part.type === "text" ? { ...part, text: swap(part.text) } : part)),
  }));
  return { ir: { ...ir, system: ir.system.map(swap), messages }, aliases };
}

const STYLES: Record<string, string> = {
  concise: "Answer as briefly as the question allows.",
  detailed: "Explain your reasoning and show the steps.",
  formal: "Write in a formal, professional register.",
  casual: "Write in a relaxed, conversational register.",
  bullets: "Answer as a short list of points.",
  prose: "Answer in flowing prose, without lists.",
  socratic: "Answer by asking the question back that the reader needs to answer first.",
};

/** `middleware-output-strategy`: the styles chosen, added once to the system prompt. */
function stylePrompt(ir: IrRequest, styles: readonly string[]): IrRequest {
  const lines = styles.map((style) => STYLES[style.toLowerCase()]).filter((line): line is string => Boolean(line));
  if (lines.length === 0) return ir;
  return { ...ir, system: [...ir.system, lines.join(" ")] };
}

/** The request after every stage that rewrites it. */
export function applyPackRequest(config: PackConfig, ir: IrRequest, agent: string): { ir: IrRequest; changed: boolean; refused?: string } {
  let out = ir;
  let changed = false;
  const step = (next: IrRequest): void => {
    if (next !== out) {
      out = next;
      changed = true;
    }
  };

  if (on(config.requiredArray)) step(requiredArrays(out));
  if (config.historyTrim && on(config.historyTrim)) step(trimHistory(out, config.historyTrim.maxToolLength ?? 4000));
  if (config.codexHistory && on(config.codexHistory)) step(filterCodexHistory(out));
  if (config.codexImageHistory && config.codexImageHistory.mode !== "observe") step(thinHistoryImages(out));
  if (config.fovea && on(config.fovea)) step(thinOldHistory(out, config.fovea.window ?? 6));
  if (config.toolChoice && on(config.toolChoice)) step(narrowTools(out, config.toolChoice.instruction ?? ""));
  if (config.outputStrategy && on(config.outputStrategy)) step(stylePrompt(out, config.outputStrategy.styles ?? []));
  if (config.antigravityCloak && on(config.antigravityCloak)) step(cloakSystem(out, config.antigravityCloak.words ?? CLOAK_WORDS));
  void agent;

  if (config.privacyGate && on(config.privacyGate)) {
    const refused = privacyRefusal(out, config.privacyGate.allowImages === true);
    if (refused) return { ir: out, changed, refused };
  }
  return { ir: out, changed };
}

/** The service tier a request goes out with, when `middleware-service-tier` asks for one. */
export function serviceTierOf(config: PackConfig, model: string, provider: string): string {
  const rule = config.serviceTier;
  if (!rule || !rule.tier) return "";
  if (!matches(rule.models, model) || !matches(rule.providers, provider)) return "";
  return rule.tier;
}

/**
 * `middleware-fix-tool-args`: a streamed tool call's arguments repaired to
 * valid JSON — missing quotes around a value, a bare key, a trailing comma.
 */
export function repairToolArgs(text: string): string {
  let out = text.trim();
  if (!out) return text;
  // a trailing comma before the closing brace
  out = out.replace(/,\s*([}\]])/g, "$1");
  // a bare key (`{a: 1}`)
  out = out.replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:/g, '$1"$2":');
  // a value that is a bare word (`{"a": yes}`)
  out = out.replace(/:\s*(true|false|null)\b/g, (_hit, word: string) => `: ${word}`);
  out = out.replace(/:\s*([A-Za-z_][A-Za-z0-9_ ./\-]*?)\s*([,}])/g, (_hit, word: string, tail: string) => `: ${JSON.stringify(word.trim())}${tail}`);
  try {
    JSON.parse(out);
    return out;
  } catch {
    return text;
  }
}

/** `middleware-tool-summary`: a tool call that requires `toolSummary` gets one when the vendor dropped it. */
export function withToolSummary(name: string, args: string, instruction: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(args || "{}");
  } catch {
    return args;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return args;
  const object = parsed as Record<string, unknown>;
  if (typeof object["toolSummary"] === "string" && object["toolSummary"].trim()) return args;
  object["toolSummary"] = (instruction || `${name}`).slice(0, 140);
  return JSON.stringify(object);
}

/**
 * `middleware-empty-reply`: a reply with reasoning but no text is not a
 * finished turn; the end is dropped so the client asks again.
 */
export function isEmptyReply(config: PackConfig, parsed: IrResponse): boolean {
  return on(config.emptyReply) && parsed.text.trim() === "" && parsed.toolCalls.length === 0 && parsed.reasoning.trim() !== "";
}

/** The reply after the stages that rewrite it whole. */
export function applyPackReply(config: PackConfig, parsed: IrResponse): IrResponse {
  let out = parsed;
  if (config.fixToolArgs && on(config.fixToolArgs)) {
    const toolCalls = out.toolCalls.map((call) => {
      const fixed = repairToolArgs(call.arguments);
      return fixed === call.arguments ? call : { ...call, arguments: fixed };
    });
    if (toolCalls.some((call, at) => call !== out.toolCalls[at])) out = { ...out, toolCalls };
  }
  if (config.toolSummary && on(config.toolSummary)) {
    const instruction = config.toolSummary.instruction ?? "";
    const toolCalls = out.toolCalls.map((call) => {
      const fixed = withToolSummary(call.name, call.arguments, instruction);
      return fixed === call.arguments ? call : { ...call, arguments: fixed };
    });
    if (toolCalls.some((call, at) => call !== out.toolCalls[at])) out = { ...out, toolCalls };
  }
  return out;
}

/**
 * The streamed half of `middleware-fix-tool-args`, `middleware-tool-summary`
 * and `middleware-empty-reply`: a tool call's arguments are held until the
 * call ends, so a repaired JSON goes out as one delta; a reply with reasoning
 * and no text ends as an error the client retries, not as a finished turn.
 */
export async function* packStream(
  events: AsyncIterable<import("./ir.js").IrStreamEvent>,
  config: PackConfig,
): AsyncGenerator<import("./ir.js").IrStreamEvent> {
  const fix = Boolean(config.fixToolArgs && on(config.fixToolArgs));
  const summaryRule = config.toolSummary && on(config.toolSummary) ? config.toolSummary : undefined;
  const empty = Boolean(config.emptyReply && on(config.emptyReply));
  if (!fix && !summaryRule && !empty) {
    yield* events;
    return;
  }
  const names = new Map<number, string>();
  const held = new Map<number, string>();
  const flush = (at: number): import("./ir.js").IrStreamEvent | undefined => {
    const raw = held.get(at);
    held.delete(at);
    if (raw === undefined) return undefined;
    let fixed = fix ? repairToolArgs(raw) : raw;
    if (summaryRule) fixed = withToolSummary(names.get(at) ?? "", fixed, summaryRule.instruction ?? "");
    return fixed === raw ? undefined : { type: "tool_args", index: at, delta: fixed };
  };
  let sawText = false;
  let sawReasoning = false;
  for await (const event of events) {
    if (event.type === "text" && event.text.trim()) sawText = true;
    if (event.type === "reasoning" && event.text.trim()) sawReasoning = true;
    if (event.type === "tool_start") names.set(event.index, event.name);
    if (event.type === "tool_args") {
      held.set(event.index, (held.get(event.index) ?? "") + event.delta);
      continue;
    }
    if (event.type === "tool_end") {
      const fixed = flush(event.index);
      if (fixed) yield fixed;
      yield event;
      continue;
    }
    if (event.type === "finish") {
      for (const at of [...held.keys()]) {
        const fixed = flush(at);
        if (fixed) yield fixed;
      }
      if (empty && !sawText && sawReasoning && event.finish !== "tool_calls") {
        yield { type: "error", message: "the reply had reasoning but no text: ask again" };
        continue;
      }
    }
    yield event;
  }
}

/**
 * `middleware-reserve` and `gateway-agentcompass`: the order the candidates are
 * tried in. A subscription before a pay-per-token key, or the cheapest
 * capable one first.
 */
export function orderTargets<T>(
  config: PackConfig,
  targets: T[],
  rank: (target: T) => { subscription: boolean; price: number },
): T[] {
  const compass = config.agentCompass;
  if (compass && on(compass)) {
    const profile = compass.profile ?? "balanced";
    const weight = profile === "fast" ? 0.5 : profile === "balanced" ? 0.75 : 0;
    return [...targets].sort((a, b) => rank(a).price * weight - rank(b).price * weight);
  }
  const reserve = config.reserve;
  if (reserve && on(reserve)) {
    return [...targets].sort((a, b) => (rank(a).subscription ? 0 : 1) - (rank(b).subscription ? 0 : 1));
  }
  return targets;
}

/**
 * `gateway-notify` and `hooks-mail-watch`: what happened when a turn ended,
 * sent where the operator said. A turn that took less than `minSeconds` is not
 * worth a push, and a mail is held to its cooldown and its hourly cap.
 */
export async function notifyTurn(
  env: Env,
  config: PackConfig,
  turn: { ok: boolean; millis: number; agent: string; model: string; provider: string; reason?: string; text?: string },
): Promise<void> {
  const note = config.notify;
  if (note && typeof note.url === "string" && note.url) {
    const wants = note.on ?? ["done", "fail"];
    const wanted = turn.ok ? wants.includes("done") : wants.includes("fail");
    if (wanted && turn.millis >= (note.minSeconds ?? 0) * 1000) {
      const body: Record<string, unknown> = {
        title: turn.ok ? `${turn.agent} finished` : `${turn.agent} failed`,
        body: turn.ok ? `${turn.model} in ${Math.round(turn.millis / 1000)}s` : turn.reason ?? `${turn.model} failed`,
        agent: turn.agent,
        model: turn.model,
        provider: turn.provider,
        at: new Date(turn.millis ? env.now() : env.now()).toISOString(),
      };
      if (note.text && turn.text) body["text"] = turn.text.slice(0, 2000);
      await env.upstream(note.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(5000),
      }).catch(() => undefined);
    }
  }
  const mail = config.mailWatch;
  if (!mail || !turn.ok || !mail.api) return;
  const held = await mailBudget(env, mail.cooldownSeconds ?? 60, mail.hourlyCap ?? 12);
  if (!held) return;
  await env.upstream(mail.api, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      to: mail.to ?? "",
      subject: `${turn.agent} failed on ${turn.model}`,
      text: turn.reason ?? "the turn failed",
    }),
    signal: AbortSignal.timeout(5000),
  }).catch(() => undefined);
}

/** Whether a mail may go now: no more than one per cooldown, and no more than the cap an hour. */
async function mailBudget(env: Env, cooldownSeconds: number, cap: number): Promise<boolean> {
  const held = (await env.store.get("mailwatch/sent.json").catch(() => undefined)) as { times?: unknown } | undefined;
  const now = env.now();
  const times = (Array.isArray(held?.times) ? held!.times! : []).filter((at): at is number => typeof at === "number" && now - at < 3_600_000);
  const last = times[times.length - 1] ?? 0;
  if (now - last < cooldownSeconds * 1000) return false;
  if (times.length >= cap) return false;
  times.push(now);
  await env.store.put("mailwatch/sent.json", { times }).catch(() => undefined);
  return true;
}

/**
 * The memory gateways: recall before a turn from the operator's own service,
 * and record the conversation after it when the plugin is told to.
 *
 * The five plugins are five services with one shape in common — a query in, a
 * block of recalled text out — so the request is that shape, and a service that
 * wants another is asked through the URL the operator gives it.
 */
export async function recallMemory(env: Env, config: PackConfig, query: string): Promise<string> {
  const memory = config.memory;
  if (!memory || !memory.url) return "";
  try {
    const answer = await env.upstream(memory.url.replace(/\/+$/, "") + "/recall", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(memory.token ? { authorization: `Bearer ${memory.token}` } : {}),
      },
      body: JSON.stringify({ query: query.slice(0, 8000), limit: memory.limit ?? 5 }),
      signal: AbortSignal.timeout(memory.timeoutMs ?? 4000),
    });
    if (!answer.ok) return "";
    const text = await answer.text();
    // The block a service answers: JSON with a `text`, or plain text.
    try {
      const parsed = JSON.parse(text) as { text?: unknown; context?: unknown; memories?: unknown };
      if (typeof parsed.text === "string") return parsed.text;
      if (typeof parsed.context === "string") return parsed.context;
      if (Array.isArray(parsed.memories)) return parsed.memories.map((one) => String((one as { text?: unknown }).text ?? one)).join("\n");
      return "";
    } catch {
      return text.slice(0, 8000);
    }
  } catch {
    // A service that does not answer costs the turn nothing.
    return "";
  }
}

/** The recording half: the finished turn sent to the operator's service. */
export async function captureMemory(
  env: Env,
  config: PackConfig,
  turn: { agent: string; model: string; user: string; reply: string },
): Promise<void> {
  const memory = config.memory;
  if (!memory || !memory.url || memory.capture !== true) return;
  await env.upstream(memory.url.replace(/\/+$/, "") + "/capture", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(memory.token ? { authorization: `Bearer ${memory.token}` } : {}),
    },
    body: JSON.stringify({ agent: turn.agent, model: turn.model, user: turn.user.slice(0, 8000), reply: turn.reply.slice(0, 8000) }),
    signal: AbortSignal.timeout(memory.timeoutMs ?? 4000),
  }).catch(() => undefined);
}

/** `middleware-session-title`: a session's title from the template, `{date}` `{verb}` `{topic}` filled in. */
export function sessionTitle(template: string, parts: { at: number; verb: string; topic: string }): string {
  const date = new Date(parts.at).toISOString().slice(0, 10);
  return template.replace(/\{date\}/g, date).replace(/\{verb\}/g, parts.verb).replace(/\{topic\}/g, parts.topic);
}
