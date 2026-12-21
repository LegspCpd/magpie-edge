/**
 * The marketplace's middleware plugins that are pure policy, ported in process.
 *
 * The registry's middleware (`@magpie-community/middleware-*`) are policy: a
 * system prompt added, a model sent under another name, fields set or removed,
 * words masked. magpie runs them in its gateway through the middleware point;
 * a deployment runs them through the same point, from `settings.middleware`.
 *
 * What is *not* here are the ones that need a service of their own (Hindsight,
 * PowerContext, Nowledge Mem, Aelios, respire-memory): they are listed in
 * Discover and say they need their service, rather than pretending.
 */
import type { IrRequest } from "./ir.js";
import type { Settings } from "./settings.js";

export interface MiddlewareConfig {
  /** `middleware-system-prompt`: text added to every request's system prompt. */
  systemPrompt?: { text?: string; agents?: string[]; models?: string[] };
  /** `middleware-model-map`: a model sent under another name. */
  modelMap?: { from: string; to: string }[];
  /** `middleware-param-override`: fields set or removed in the request body. */
  paramOverride?: { model?: string; set?: Record<string, unknown>; remove?: string[] };
  /** `middleware-word-guard`: words to mask in the reply, or refuse the turn. */
  wordGuard?: { words: string[]; action?: "mask" | "deny" };
  /** `middleware-think-tags`: a model's thinking taken out of its text, or put into it. */
  thinkTags?: { mode?: "strip" | "to_content" };
}

export function middlewareOf(settings: Settings): MiddlewareConfig {
  const raw = settings["middleware"];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return raw as MiddlewareConfig;
}

/** The model ref after `modelMap`, which is what the request is routed by. */
export function mappedModel(config: MiddlewareConfig, model: string): string {
  for (const entry of config.modelMap ?? []) {
    if (!entry || typeof entry.from !== "string" || typeof entry.to !== "string") continue;
    if (entry.from === model) return entry.to;
    if (entry.from.endsWith("*") && model.startsWith(entry.from.slice(0, -1))) return entry.to + model.slice(entry.from.length - 1);
  }
  return model;
}

/** Whether the system prompt is for this agent and model. */
function asks(config: MiddlewareConfig, agent: string, model: string): boolean {
  const rule = config.systemPrompt;
  if (!rule || !rule.text) return false;
  const agents = rule.agents ?? [];
  const models = rule.models ?? [];
  if (agents.length > 0 && !agents.includes(agent)) return false;
  if (models.length > 0 && !models.some((pattern) => pattern === model || (pattern.endsWith("*") && model.startsWith(pattern.slice(0, -1))))) return false;
  return true;
}

/** The request after the middleware plugins that rewrite it. */
export function applyMiddleware(config: MiddlewareConfig, ir: IrRequest, agent: string): { ir: IrRequest; refused?: string; changed: boolean } {
  let out = ir;
  let changed = false;

  const mapped = mappedModel(config, out.model);
  if (mapped !== out.model) {
    out = { ...out, model: mapped };
    changed = true;
  }

  if (asks(config, agent, out.model)) {
    out = { ...out, system: [...out.system, config.systemPrompt!.text!] };
    changed = true;
  }

  const override = config.paramOverride;
  if (override && (!override.model || override.model === out.model)) {
    out = { ...out, raw: { ...(out.raw ?? {}), ...(override.set ?? {}) } };
    changed = true;
    const drop = override.remove ?? [];
    if (drop.length > 0 && out.raw) {
      const raw: Record<string, unknown> = { ...out.raw };
      for (const field of drop) delete raw[field];
      out = { ...out, raw };
    }
  }

  const guard = config.wordGuard;
  if (guard && guard.action === "deny") {
    const words = guard.words ?? [];
    const text = [...out.system, ...out.messages.flatMap((message) => message.parts.map((part) => (part.type === "text" ? part.text : "")))].join("\n").toLowerCase();
    const hit = words.find((word) => word && text.includes(word.toLowerCase()));
    if (hit) return { ir: out, changed, refused: `this deployment's word guard refuses a request holding “${hit}”` };
  }

  return { ir: out, changed };
}

const THINK_OPEN = "<" + "think>";
const THINK_CLOSE = "<" + "/think>";

/** How `middleware-think-tags` is set, or "" when it is off. */
export function thinkTagsMode(config: MiddlewareConfig): "strip" | "to_content" | "" {
  const mode = config.thinkTags?.mode;
  return mode === "to_content" ? "to_content" : mode === "strip" ? "strip" : "";
}

/**
 * `middleware-think-tags`, mode strip: a reply whose text opens with a
 * `<think>` block has it taken out, so an agent does not keep it in its
 * history and send it back each turn. Only a block that opens the text is
 * taken — one later on, in code the model wrote, stays — so the text is held
 * back until the start is known, which is what the returned function does
 * across a stream's events.
 */
export function thinkingStripper(): (text: string) => string {
  let mode: "start" | "thinking" | "done" = "start";
  let carry = "";
  return (text: string): string => {
    if (mode === "done") return text;
    carry += text;
    if (mode === "start") {
      const lead = carry.replace(/^\s+/, "");
      if (lead === "") return "";
      // a prefix of the opening tag: not known yet
      if (THINK_OPEN.startsWith(lead)) return "";
      if (!lead.startsWith(THINK_OPEN)) {
        mode = "done";
        const out = carry;
        carry = "";
        return out;
      }
      mode = "thinking";
    }
    const at = carry.indexOf(THINK_CLOSE);
    if (at < 0) {
      // A model that never closes it is not held forever.
      if (carry.length > 64 * 1024) {
        mode = "done";
        const out = carry;
        carry = "";
        return out;
      }
      return "";
    }
    const rest = carry.slice(at + THINK_CLOSE.length).replace(/^\s*\n?/, "");
    mode = "done";
    carry = "";
    return rest;
  };
}

/** `middleware-think-tags`, mode to_content: a reply's thinking put in its text as a block. */
export function thinkingIntoText(text: string, reasoning: string): string {
  if (!reasoning) return text;
  return THINK_OPEN + "\n" + reasoning + "\n" + THINK_CLOSE + "\n\n" + text;
}

/** The reply after `wordGuard` (masking), when it masks rather than refuses. */
export function maskReply(config: MiddlewareConfig, reply: string): string {
  const guard = config.wordGuard;
  if (!guard || guard.action === "deny") return reply;
  let out = reply;
  for (const word of guard.words ?? []) {
    if (!word) continue;
    out = out.split(word).join("‹masked›");
  }
  return out;
}
