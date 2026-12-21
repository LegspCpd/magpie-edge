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
import type { UsageRecord } from "./types.js";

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
  /** `middleware-session-title`: the name the operator's template gives it. */
  title: string;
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

/**
 * A session's name: the operator's template when `middleware-session-title`
 * sets one, else the agent and the model it last used.
 */
export function titleOf(conversation: { agent: string; lastModel: string; updatedAt: number; lastStatus: number }, template?: string): string {
  const verb = conversation.lastStatus >= 400 ? "failed" : "worked";
  const topic = conversation.lastModel || "a model";
  const fallback = `${conversation.agent || "an agent"} · ${topic}`;
  if (!template) return fallback;
  const date = new Date(conversation.updatedAt).toISOString().slice(0, 10);
  return template.replace(/\{date\}/g, date).replace(/\{verb\}/g, verb).replace(/\{topic\}/g, topic).replace(/\{agent\}/g, conversation.agent || "an agent");
}

export function conversationOf(id: string, turns: Turn[], template?: string): Conversation {
  const first = turns[0];
  const last = turns[turns.length - 1];
  const core: Conversation = {
    id,
    agent: last?.agent ?? "",
    startedAt: first?.at ?? 0,
    updatedAt: last?.at ?? 0,
    turns: turns.length,
    inTokens: turns.reduce((sum, turn) => sum + turn.inTokens, 0),
    outTokens: turns.reduce((sum, turn) => sum + turn.outTokens, 0),
    lastModel: last ? `${last.provider}/${last.model}` : "",
    lastStatus: last?.status ?? 0,
    title: "",
  };
  return { ...core, title: titleOf(core, template) };
}

/**
 * The conversations the ledger holds, grouped by the session each row names.
 *
 * No document of its own: the ledger already writes one row per request, and a
 * page that grouped a second document would lose a turn whenever two requests
 * for one session finished together.
 */
export async function listConversations(recent: (limit: number) => Promise<UsageRecord[]>, template?: string): Promise<Conversation[]> {
  const rows = (await recent(2000)).filter((row) => typeof row.session === "string" && row.session !== "");
  const bySession = new Map<string, Turn[]>();
  for (const row of rows) {
    const id = row.session ?? "";
    const turns = bySession.get(id) ?? [];
    turns.push(turnOf(row));
    bySession.set(id, turns);
  }
  const out: Conversation[] = [];
  for (const [id, turns] of bySession) {
    turns.sort((a, b) => a.at - b.at);
    out.push(conversationOf(id, turns.slice(-SESSION_CAP), template));
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function conversationsRoute(url: URL, recent: (limit: number) => Promise<UsageRecord[]>, template = ""): Promise<Response> {
  const one = url.searchParams.get("key") ?? url.searchParams.get("id") ?? "";
  const sessions = await listConversations(recent, template);
  if (one) {
    const found = sessions.find((session) => session.id === one);
    if (!found) return json({ error: `no session ${one}`, calls: [] }, 404);
    // The turns the session was built from: the same cap and the same order.
    const rows = (await recent(2000)).filter((row) => row.session === one).sort((a, b) => a.at - b.at).slice(-SESSION_CAP);
    return json({ session: found, calls: rows.map(turnOf) });
  }
  return json({
    sessions,
    // What the page's other columns read: nothing here is a file on a machine.
    reads: [],
    total: sessions.length,
    more: false,
  });
}
