/**
 * Affinity: a conversation stays on the provider and model that answered it.
 *
 * magpie's `Affinity` (`provider/group.go`) is why a long conversation does not
 * bounce between accounts: the vendor caches the prompt, and moving it costs
 * the cache as well as the continuity. The original keeps the pin in the
 * gateway's memory and lets a group say how long it holds (`stays`: auto,
 * session, turn, off).
 *
 * A deployment has no memory between requests, so the pin is a document:
 * `affinity/<session>.json` = the `provider/model` that answered that session,
 * and until when. A group that says `stays: "off"` is never pinned; `"session"`
 * keeps it for a day (a deployment has no "session end" to hear about);
 * `"turn"` only holds while the turns keep coming inside the window; `"auto"`
 * (and no group) holds it for the cache's sake, half an hour.
 */
import type { Env, Group, Store } from "./types.js";
import type { Target } from "./model.js";
import { targetRef } from "./model.js";

const PREFIX = "affinity/";
const MINUTE = 60_000;

export interface Pin {
  ref: string;
  until: number;
}

/** How long a pin lasts, by what the group asks for. */
export function pinFor(group: Group | undefined, now: number): number | undefined {
  const stays = group?.stays ?? "auto";
  if (stays === "off") return undefined;
  if (stays === "session") return now + 24 * 60 * MINUTE;
  if (stays === "turn") return now + 5 * MINUTE;
  return now + 30 * MINUTE;
}

export async function loadPin(env: Env, session: string, now: number): Promise<Pin | undefined> {
  if (!session) return undefined;
  const found = await env.store.get(`${PREFIX}${encodeURIComponent(session)}.json`).catch(() => undefined);
  if (!found || typeof found !== "object") return undefined;
  const pin = found as Pin;
  if (typeof pin.ref !== "string" || typeof pin.until !== "number") return undefined;
  return pin.until > now ? pin : undefined;
}

export async function savePin(env: Env, session: string, target: Target, until: number): Promise<void> {
  if (!session) return;
  try {
    const key = `${PREFIX}${encodeURIComponent(session)}.json`;
    // A turn that finishes late must not put an expired pin back over a fresher
    // one another turn already wrote (upstream #11020).
    const held = (await env.store.get(key).catch(() => undefined)) as Pin | undefined;
    if (held && typeof held.until === "number" && held.until > until) return;
    await env.store.put(key, { ref: targetRef(target), until } satisfies Pin);
  } catch {
    // A pin that cannot be written is a conversation that may move: not a
    // failed turn.
  }
}

/**
 * Forget a session's pin: the provider it was on refused the credential, so a
 * turn that keeps going back to it fails the same way (upstream #10539). The
 * next turn picks a candidate afresh.
 */
export async function dropPin(env: Env, session: string): Promise<void> {
  if (!session) return;
  await env.store.put(`${PREFIX}${encodeURIComponent(session)}.json`, { ref: "", until: 0 } satisfies Pin).catch(() => undefined);
}

/** The targets with the pinned one first, when it is still one of them. */
export function pinFirst(targets: Target[], pin: Pin | undefined): Target[] {
  if (!pin) return targets;
  const at = targets.findIndex((target) => targetRef(target) === pin.ref);
  if (at <= 0) return targets;
  return [targets[at]!, ...targets.slice(0, at), ...targets.slice(at + 1)];
}

/** Whether this store keeps a pin at all (a memory-only deployment cannot). */
export function pinsKept(store: Store): boolean {
  return store.persistent !== false;
}
