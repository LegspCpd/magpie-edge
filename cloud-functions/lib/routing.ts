/**
 * Which candidate goes first, and what a failure costs it.
 *
 * The Go gateway spreads a provider's keys and accounts with `routing.go`
 * and rests a failed one by what its answer said (rate limit, quota, credit,
 * forbidden). Here the candidates are `provider/model` pairs of one request,
 * and the rest state has to live in the store because a function instance
 * doesn't outlive the request.
 */
import type { FailureKind, Rest, RoutingMode, Store } from "./types.js";
import { keyID } from "./keys.js";
import type { Target } from "./model.js";

const RESTS_DOC = "routing/rests.json";
const CURSOR_DOC = "routing/cursor.json";

export interface Rests {
  /** "provider:keyId" or "provider" → when it may be used again. */
  until: Map<string, Rest>;
}

export function restKey(target: Target): string {
  // The same identity the gateway rests a key under: a hash of its value, so
  // `order()` and the attempt loop agree about which key is resting.
  return `${target.provider.id}:${keyIdOf(target.provider.key ?? "")}`;
}

/** The same id a key has in `keys.ts` and in the attempt loop. */
function keyIdOf(value: string): string {
  if (!value) return "nokey";
  return keyID(value);
}

export async function loadRests(store: Store, now: number): Promise<Rests> {
  const raw = await store.get(RESTS_DOC).catch(() => undefined);
  const until = new Map<string, Rest>();
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      const rest = value as Partial<Rest>;
      if (typeof rest.until !== "number") continue;
      if (rest.until <= now) continue;
      until.set(key, { key, until: rest.until, kind: (rest.kind as FailureKind) ?? "server_error", why: rest.why ?? "" });
    }
  }
  return { until };
}

export async function saveRests(store: Store, rests: Rests, now: number): Promise<void> {
  const out: Record<string, Rest> = {};
  for (const [key, rest] of rests.until) if (rest.until > now) out[key] = rest;
  await store.put(RESTS_DOC, out).catch(() => undefined);
}

export async function markRest(
  store: Store,
  target: Target,
  kind: FailureKind,
  why: string,
  until: number,
  now: number,
  keyed?: { id: string },
): Promise<void> {
  const rests = await loadRests(store, now);
  // A provider with several keys rests the one that failed; a failure that is
  // the account's (credit, quota) is the whole provider's.
  const key = keyed
    ? kind === "credit" || kind === "quota"
      ? target.provider.id
      : `${target.provider.id}:${keyed.id}`
    : kind === "auth" || kind === "credit" || kind === "quota"
      ? target.provider.id
      : restKey(target);
  rests.until.set(key, { key, until, kind, why });
  await saveRests(store, rests, now);
}

/** Order by the group's mode, resting candidates last. */
export function order(
  targets: Target[],
  mode: RoutingMode,
  rests: Rests,
  options: { cursor?: number; costOf?: (target: Target) => number } = {},
): Target[] {
  // A target is free when any of its keys is: the gateway rotates over them,
  // and a rested key is tried after the free ones.
  const free = (target: Target): boolean => {
    const providerLevel = rests.until.get(target.provider.id);
    if (providerLevel && providerLevel.until > Date.now()) return false;
    const keys = target.provider.keys && target.provider.keys.length > 0
      ? target.provider.keys.map((key) => key.key)
      : [target.provider.key ?? ""];
    return keys.some((key) => {
      const rest = rests.until.get(`${target.provider.id}:${keyIdOf(key)}`);
      return !rest || rest.until <= Date.now();
    });
  };
  const usable = targets.filter(free);
  const resting = targets.filter((target) => !free(target));
  const ordered = orderFree(usable, mode, options);
  return [...ordered, ...resting];
}

function orderFree(targets: Target[], mode: RoutingMode, options: { cursor?: number; costOf?: (target: Target) => number }): Target[] {
  switch (mode) {
    case "rotate": {
      if (targets.length <= 1) return targets;
      const cursor = (options.cursor ?? 0) % targets.length;
      return [...targets.slice(cursor), ...targets.slice(0, cursor)];
    }
    case "cheap":
    case "fast":
    case "smart":
      // No per-vendor price or latency table here yet: a stable order keeps
      // the smarter modes honest until they have one.
      return targets;
    case "usage":
    case "weight":
    case "order":
    default:
      return targets;
  }
}

export async function nextCursor(store: Store, size: number): Promise<number> {
  if (size <= 0) return 0;
  const raw = await store.get(CURSOR_DOC).catch(() => undefined);
  const current = typeof raw === "number" ? raw : 0;
  const next = (current + 1) % size;
  await store.put(CURSOR_DOC, next).catch(() => undefined);
  return current;
}

/** What a vendor's refusal means, from its status and the words in it. */
export function classify(status: number, body: string): FailureKind {
  const words = body.toLowerCase();
  if (status === 401 || status === 403) {
    if (/quota|credit|balance|insufficient|exceeded your current quota|arrears/.test(words)) return "credit";
    // A blocked address or a captcha is the whole provider refusing this
    // machine, not this key being wrong: resting the key for a day would hide
    // a block that clears in minutes (upstream #11028).
    if (/ip address|blocked|banned|captcha|too many requests/.test(words)) return "forbidden";
    if (/forbidden|not allowed|permission|region/.test(words)) return "forbidden";
    return "auth";
  }
  if (status === 402) return "credit";
  if (status === 404) return "model_not_found";
  if (status === 429) {
    if (/quota|credit|balance|insufficient|allowance|exceeded your current|renew|reset/.test(words)) return "quota";
    return "rate_limit";
  }
  if (status === 408) return "timeout";
  if (status >= 500) return /overload|capacity|busy|unavailable|try again/.test(words) ? "overload" : "server_error";
  if (status >= 400) return "bad_request";
  return "server_error";
}

/** How long a failed candidate rests, and what the trace says about it. */
export function restUntil(kind: FailureKind, opts: { retryAfterHeader?: string | null; now: number; attempt: number }): { until: number; why: string } {
  const now = opts.now;
  const retryAfter = retryAfterHeaderMS(opts.retryAfterHeader);
  const backoff = Math.min(60_000 * 2 ** Math.max(0, opts.attempt - 1), 15 * 60_000);
  switch (kind) {
    case "rate_limit":
      return { until: now + (retryAfter ?? backoff), why: "rate limited" };
    case "quota":
      return { until: now + (retryAfter ?? 30 * 60_000), why: "out of quota" };
    case "credit":
      return { until: now + (retryAfter ?? 30 * 60_000), why: "out of credit" };
    case "auth":
      return { until: now + 24 * 60 * 60_000, why: "the key was refused" };
    case "model_not_found":
      return { until: now + 10 * 60_000, why: "the model is not served there" };
    case "forbidden":
      return { until: now + 10 * 60_000, why: "forbidden" };
    case "overload":
      return { until: now + (retryAfter ?? 60_000), why: "overloaded" };
    case "timeout":
      return { until: now + 30_000, why: "timed out" };
    case "bad_request":
      // The request is what's wrong, not the candidate: asking again elsewhere
      // is the group's business, and the candidate itself keeps its place.
      return { until: now, why: "bad request" };
    case "network":
      return { until: now + 30_000, why: "could not be reached" };
    default:
      return { until: now + backoff, why: "server error" };
  }
}

function retryAfterHeaderMS(header: string | null | undefined): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header.trim());
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 60 * 60_000);
  const date = Date.parse(header);
  if (Number.isFinite(date)) return Math.min(Math.max(date - Date.now(), 0), 60 * 60_000);
  return undefined;
}

/** Whether a failure should end the request or move on to the next candidate. */
export function canFailOver(kind: FailureKind): boolean {
  return kind !== "bad_request";
}
