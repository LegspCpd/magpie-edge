/**
 * Plugins: the same extension points magpie's Go plugins serve, in process.
 *
 * The Go app runs third-party plugins in a JS host process (`internal/plugin`,
 * moejs) because a plugin there can outlive a request and hold its own state.
 * A function cannot, so a plugin here is a module with a hook and no state of
 * its own; `BUILTINS` names the ones that make sense on a server, and the
 * rest are listed as unavailable with why, rather than silently missing.
 */
import type { IrRequest } from "./ir.js";
import type { Settings } from "./settings.js";

export interface PluginState {
  enabled: boolean;
  /** Why it cannot run here, when it cannot. */
  unavailable?: string;
}

export interface PluginHooks {
  /** Before a request is translated and sent: mask, rewrite, add a header. */
  beforeRequest?(ir: IrRequest, ctx: PluginContext): IrRequest;
  /** After an answer is read: put back what `beforeRequest` masked. */
  afterReply?(text: string, ctx: PluginContext): string;
}

export interface Plugin {
  id: string;
  name: string;
  kind: "middleware" | "routing" | "tool" | "observability" | "sessions" | "library" | "page";
  summary: string;
  hooks?: PluginHooks;
  /** Whether it does anything for this deployment, from the settings. */
  enabledBy(settings: Settings): boolean;
  unavailable?: string;
}

export interface PluginContext {
  masks: Map<string, string>;
  /** Words the operator lets through unmasked (`settings.redactAllow`). */
  allow?: string[];
  /** Words the operator always masks (`settings.redactRules`). */
  rules?: string[];
}

/**
 * The built-ins magpie compiles in (`plugins/*`), what each becomes here, and
 * why one does not carry over.
 */
export const BUILTINS: readonly Plugin[] = [
  {
    id: "redact",
    name: "Mask secrets",
    kind: "middleware",
    summary: "Keys, tokens and emails in a prompt go as placeholders and come back in the reply",
    hooks: {
      beforeRequest(ir, ctx) {
        for (const message of ir.messages) {
          for (const part of message.parts) {
            switch (part.type) {
              // An assistant's own words and thinking go back to the vendor as
              // they came: a signed thinking block that was edited is refused
              // (upstream #9566), and the model wrote no secret of the user's.
              case "text":
                if (message.role === "assistant") break;
                part.text = maskText(part.text, ctx.masks, ctx.allow, ctx.rules);
                break;
              case "reasoning":
                break;
              case "tool_result":
                // A file a tool read is where a secret usually comes from: the
                // result carries it, not the user's own turn.
                for (const inner of part.parts) {
                  if (inner.type === "text") inner.text = maskText(inner.text, ctx.masks, ctx.allow, ctx.rules);
                }
                break;
              case "tool_call":
                part.arguments = maskText(part.arguments, ctx.masks, ctx.allow, ctx.rules);
                break;
              case "image":
                break;
            }
          }
        }
        ir.system = ir.system.map((block) => maskText(block, ctx.masks, ctx.allow, ctx.rules));
        return ir;
      },
      afterReply(text, ctx) {
        return restoreText(text, ctx.masks);
      },
    },
    enabledBy: (settings) => settings.maskSecrets === true,
  },
  {
    id: "routing",
    name: "Routing strategies",
    kind: "routing",
    summary: "The group modes the gateway itself serves (order, rotate, usage, weight, smart, cheap, fast)",
    enabledBy: () => true,
  },
  {
    id: "gateway",
    name: "Gateway page",
    kind: "page",
    summary: "The gateway's address, its keys, and the clients that reach it",
    enabledBy: () => true,
  },
  {
    id: "routing",
    name: "Routing page",
    kind: "page",
    summary: "Each request as the gateway routes it, and the routing groups",
    enabledBy: () => true,
  },
  {
    id: "usage",
    name: "Usage page",
    kind: "page",
    summary: "The ledger's heatmap, each model's price, and what a key has used",
    enabledBy: () => true,
  },
  {
    id: "usage-ledger",
    name: "Usage ledger",
    kind: "observability",
    summary: "One row per request, in Blob",
    enabledBy: () => true,
  },
  {
    id: "groups",
    name: "Routing groups",
    kind: "routing",
    summary: "group/<id> over several providers, with failover",
    enabledBy: () => true,
  },
  {
    id: "budget",
    name: "Budget",
    kind: "routing",
    summary: "A spend cap per key or provider",
    // On while any key carries a limit (`lib/budget.ts`, `MAGPIE_BUDGET`).
    enabledBy: (settings: Settings) => Boolean(settings["budget"]),
  },
  {
    id: "library",
    name: "Library",
    kind: "library",
    summary: "Instructions, MCP servers and skills, kept here and handed to each agent",
    // The Library is served (`lib/libraryapi.ts`, `sync/library.json`): what a
    // machine would have written into an agent's files is read here instead.
    enabledBy: () => true,
  },
  {
    id: "sessions",
    name: "Sessions",
    kind: "sessions",
    summary: "The conversations this gateway served, rebuilt from the ledger",
    enabledBy: () => true,
  },
  {
    id: "search",
    name: "Web search",
    kind: "tool",
    summary: "A search API for a model that cannot search",
    enabledBy: (settings: Settings) => Boolean(settings["searchApi"] ?? settings["searchKey"]),
  },
  {
    id: "otel",
    name: "OpenTelemetry",
    kind: "observability",
    summary: "Export traces and metrics over OTLP",
    enabledBy: (settings: Settings) => Boolean(settings["otlpEndpoint"]),
  },
  {
    id: "rotation",
    name: "Account rotation",
    kind: "routing",
    summary: "Moving a turn to another key or account of the same provider",
    // The gateway already rotates over a provider's keys and rests one that
    // answered 401/429; a provider with one key has nothing to rotate.
    enabledBy: () => true,
  },
  {
    id: "warmups",
    name: "Warm-ups",
    kind: "middleware",
    summary: "A cheap first turn to warm a vendor's cache",
    enabledBy: (settings: Settings) => settings["warmups"] === true,
  },
  {
    id: "middleware",
    name: "JS gateway middleware",
    kind: "middleware",
    summary: "Community plugins that rewrite requests and replies",
    // The marketplace's middleware, in process (`lib/middlewareplugins.ts`,
    // `lib/middlewarepack.ts`) from `settings.middleware`.
    enabledBy: (settings: Settings) => {
      const middleware = settings["middleware"];
      return Boolean(middleware && typeof middleware === "object" && Object.keys(middleware).length > 0);
    },
  },
];

export function pluginState(plugins: readonly Plugin[], settings: Settings): Record<string, PluginState> {
  const out: Record<string, PluginState> = {};
  for (const plugin of plugins) {
    out[plugin.id] = plugin.unavailable ? { enabled: false, unavailable: plugin.unavailable } : { enabled: plugin.enabledBy(settings) };
  }
  return out;
}

export function allowWords(settings: Settings): string[] {
  const allow = settings["redactAllow"];
  return Array.isArray(allow) ? allow.filter((word): word is string => typeof word === "string") : [];
}

/** The words the operator always masks (`settings.redactRules`). */
export function ruleWords(settings: Settings): string[] {
  const rules = settings["redactRules"];
  return Array.isArray(rules) ? rules.filter((word): word is string => typeof word === "string") : [];
}

export function activeHooks(plugins: readonly Plugin[], settings: Settings): PluginHooks[] {
  return plugins.filter((plugin) => plugin.hooks && !plugin.unavailable && plugin.enabledBy(settings)).map((plugin) => plugin.hooks!);
}

/** Runs every enabled `beforeRequest`, in the order they are listed. */
export function runBeforeRequest(hooks: PluginHooks[], ir: IrRequest, ctx: PluginContext): IrRequest {
  let out = ir;
  for (const hook of hooks) out = hook.beforeRequest?.(out, ctx) ?? out;
  return out;
}

export function runAfterReply(hooks: PluginHooks[], text: string, ctx: PluginContext): string {
  let out = text;
  for (const hook of hooks) out = hook.afterReply?.(out, ctx) ?? out;
  return out;
}

const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{8,}\b/g, // OpenAI, DeepSeek, Moonshot and the rest
  /\bsk-ant-[A-Za-z0-9_-]{8,}\b/g, // Anthropic
  /\bAIza[0-9A-Za-z_-]{20,}\b/g, // Google
  /\bgh[pousr]_[A-Za-z0-9]{16,}\b/g, // GitHub
  /\bxox[baprs]-[A-Za-z0-9-]{8,}\b/g, // Slack
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, // an email
];

/**
 * Replaces what looks like a secret with a placeholder the vendor will not
 * read as one, remembering it so the reply can be put back.
 *
 * The operator's rules and the built-in patterns both run over the original
 * text, and at each position the longer match wins — a rule may start with a
 * pattern's prefix (`sk-proj-…`) and run past it, and a pattern may cover a
 * rule's word (`live` inside `sk-live-…`). Neither can truncate the other, and
 * a placeholder is never re-scanned.
 */
export function maskText(
  text: string,
  masks: Map<string, string>,
  allow: readonly string[] = [],
  rules: readonly string[] = [],
): string {
  const words = [...rules.map((rule) => rule.trim()).filter((rule) => rule.length > 0).sort((a, b) => b.length - a.length)];
  const expressions: RegExp[] = [];
  for (const pattern of SECRET_PATTERNS) expressions.push(new RegExp(pattern.source, "gi"));
  if (words.length > 0) expressions.push(new RegExp(words.map(escapeRegExp).join("|"), "gi"));

  interface Hit {
    start: number;
    end: number;
    /** Whether this hit, on its own, is a word the operator lets through. */
    allowed: boolean;
  }
  const hits: Hit[] = [];
  for (const expression of expressions) {
    expression.lastIndex = 0;
    for (let match = expression.exec(text); match !== null; match = expression.exec(text)) {
      if (match[0].length === 0) {
        expression.lastIndex += 1;
        continue;
      }
      hits.push({ start: match.index, end: match.index + match[0].length, allowed: allowed(match[0], allow) });
    }
  }
  // Overlapping matches are merged into one span before anything is masked:
  // a rule that starts inside a pattern's match and runs past it (or the other
  // way round) must not leave its tail in the clear.
  hits.sort((a, b) => a.start - b.start || b.end - a.end);
  const spans: Hit[] = [];
  for (const hit of hits) {
    const last = spans[spans.length - 1];
    if (last && hit.start <= last.end) {
      last.end = Math.max(last.end, hit.end);
      // A merged span is let through only when every part of it is allowed:
      // an allow word sitting in an operator rule must not exempt the secret
      // the rule overlapped.
      last.allowed = last.allowed && hit.allowed;
      continue;
    }
    spans.push({ start: hit.start, end: hit.end, allowed: hit.allowed });
  }

  let out = "";
  let at = 0;
  for (const span of spans) {
    if (span.start < at) continue;
    const match = text.slice(span.start, span.end);
    out += text.slice(at, span.start);
    if (span.allowed) {
      out += match;
    } else {
      let placeholder = [...masks.entries()].find(([, value]) => value === match)?.[0];
      if (!placeholder) {
        placeholder = `«magpie:${masks.size + 1}»`;
        masks.set(placeholder, match);
      }
      out += placeholder;
    }
    at = span.end;
  }
  return out + text.slice(at);
}

function escapeRegExp(word: string): string {
  return word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function allowed(match: string, allow: readonly string[]): boolean {
  if (allow.length === 0) return false;
  const lower = match.toLowerCase();
  return allow.some((word) => {
    const wanted = word.trim().toLowerCase();
    if (wanted.length === 0) return false;
    return lower === wanted || lower.includes(wanted);
  });
}

export function restoreText(text: string, masks: Map<string, string>): string {
  if (masks.size === 0) return text;
  let out = text;
  for (const [placeholder, value] of masks) out = out.split(placeholder).join(value);
  return out;
}


/**
 * The Plugins page's feature list (`applyFeatures` in app.js): each plugin a
 * `{id, name, sub, on, broken}`, and a feature off hides its page.
 *
 * A machine-only plugin is listed `broken` (the page shows why) and off, so a
 * deployment does not draw a Library or Sessions page with nothing behind it.
 * What the operator switched is kept in `settings.builtinsOn`.
 */
export function featuresList(settings: Settings, plugins: readonly Plugin[] = BUILTINS): Record<string, unknown>[] {
  const chosen = (settings["builtinsOn"] ?? {}) as Record<string, boolean>;
  return plugins.map((plugin) => {
    const broken = plugin.unavailable;
    // On means the page behind it works here, not that it is acting on this
    // request: `redact` is on while the operator switches masking itself.
    const on = !broken && chosen[plugin.id] !== false;
    return {
      id: plugin.id,
      name: plugin.name,
      sub: plugin.summary,
      on,
      broken,
      inUse: 0,
      use: broken ? undefined : "on",
    };
  });
}
