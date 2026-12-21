/**
 * The gateway's own conversations: what each session asked, in the order it
 * asked it.
 *
 * magpie's `sessions` package reads each agent's own session files from the
 * machine it runs on, which a deployment has none of. What a deployment *does*
 * see is the traffic: every completion carries a session id (Claude Code's
 * `x-claude-code-session-id`, Codex's `session_id`, or a thread id in the body),
 * so a session can be rebuilt from the ledger without ever touching an agent's
 * files.
 *
 * No bodies are kept: a session is metadata — when, which model, how much, what
 * answer — because the request itself is the user's conversation and the
 * deployment already promises not to keep it (`settings.showRequestText`).
 */
import { json } from "./http.js";
import type { Env, UsageRecord } from "./types.js";

const PREFIX = "conversations/";
const INDEX = `${PREFIX}index.json`;
const INDEX_CAP = 200;
const SESSION_CAP = 200;

export interface Turn {
  at: number;
  provider: string;
  model: string;
  status: number;
  millis: number;
  inTokens: number;
  outTokens: number;
  agent: string;
}

export interface Conversation {
  id: string;
  agent: string;
  startedAt: number;
  updatedAt: number;
  turns: number;
  inTokens: number;
  outTokens: number;
  lastModel: string;
  lastStatus: number;
}

/** The session id a request carries, from its headers or its metadata. */
export function sessionOf(headers: Headers, body: unknown): string {
  const direct = headers.get("x-claude-code-session-id") ?? headers.get("x-session-id") ?? headers.get("session_id") ?? "";
  if (direct) return direct.trim();
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  for (const key of ["session_id", "sessionId", "conversation_id", "conversationId"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  const metadata = record.metadata && typeof record.metadata === "object" ? (record.metadata as Record<string, unknown>) : {};
  for (const key of ["session_id", "sessionId", "conversation_id"]) {
    const value = metadata[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  const userID = metadata["user_id"];
  if (typeof userID === "string") {
    // Claude Code puts `user_<hash>_session_<uuid>` here.
    const match = /session_([0-9a-zA-Z-]+)/.exec(userID);
    if (match) return match[1];
  }
  return "";
}

/** One turn of a session, as the page draws it. */
export function turnOf(row: UsageRecord): Turn {
  return {
    at: row.at,
    provider: row.provider,
    model: row.model,
    status: row.status,
    millis: row.millis,
    inTokens: row.inTokens ?? 0,
    outTokens: row.outTokens ?? 0,
    agent: row.agent,
  };
}

export function conversationOf(id: string, turns: Turn[]): Conversation {
  const first = turns[0];
  const last = turns[turns.length - 1];
  return {
    id,
    agent: last?.agent ?? "",
    startedAt: first?.at ?? 0,
    updatedAt: last?.at ?? 0,
    turns: turns.length,
    inTokens: turns.reduce((sum, turn) => sum + turn.inTokens, 0),
    outTokens: turns.reduce((sum, turn) => sum + turn.outTokens, 0),
    lastModel: last ? `${last.provider}/${last.model}` : "",
    lastStatus: last?.status ?? 0,
  };
}

/** Keeps a turn under its session, and the session under the index. */
export async function recordTurn(env: Env, id: string, row: UsageRecord): Promise<void> {
  if (!id) return;
  const key = `${PREFIX}${encodeURIComponent(id)}.json`;
  try {
    const before = await env.store.get(key).catch(() => undefined);
    const turns = Array.isArray(before) ? (before as Turn[]) : [];
    const next = [...turns, turnOf(row)].slice(-SESSION_CAP);
    await env.store.put(key, next);
    const index = await env.store.get(INDEX).catch(() => undefined);
    const ids = Array.isArray(index) ? index.filter((value): value is string => typeof value === "string") : [];
    if (!ids.includes(id)) await env.store.put(INDEX, [...ids, id].slice(-INDEX_CAP));
  } catch {
    // A conversation that cannot be written must not fail the turn it describes.
  }
}

export async function listConversations(env: Env): Promise<Conversation[]> {
  const index = await env.store.get(INDEX).catch(() => undefined);
  const ids = Array.isArray(index) ? index.filter((value): value is string => typeof value === "string") : [];
  const rows = await Promise.allSettled(ids.map((id) => env.store.get(`${PREFIX}${encodeURIComponent(id)}.json`)));
  const out: Conversation[] = [];
  rows.forEach((row, at) => {
    if (row.status !== "fulfilled" || !Array.isArray(row.value) || row.value.length === 0) return;
    out.push(conversationOf(ids[at] ?? "", row.value as Turn[]));
  });
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function conversationsRoute(env: Env, url: URL): Promise<Response> {
  const one = url.searchParams.get("key") ?? url.searchParams.get("id") ?? "";
  if (one) {
    const turns = (await env.store.get(`${PREFIX}${encodeURIComponent(one)}.json`).catch(() => undefined)) as Turn[] | undefined;
    if (!Array.isArray(turns) || turns.length === 0) return json({ error: `no session ${one}`, calls: [] }, 404);
    return json({ session: conversationOf(one, turns), calls: turns });
  }
  const sessions = await listConversations(env);
  return json({
    sessions,
    // What the page's other columns read: nothing here is a file on a machine.
    reads: [],
    total: sessions.length,
    more: false,
  });
}
