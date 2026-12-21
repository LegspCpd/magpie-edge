/**
 * The machine's state, kept on the deployment.
 *
 * Several of magpie's packages do their job on the computer they run on:
 * `agent` writes another app's config, `library` writes instructions and MCP
 * servers into those files, `sessions` reads an agent's own transcripts. A
 * deployment cannot be that computer — but it can *hold* what those files say,
 * so the computer that can act on them does:
 *
 *   PUT    /api/sync/agents/<id>   upload one agent's config snapshot
 *   GET    /api/sync/agents        list the agents the deployment knows
 *   GET    /api/sync/agents/<id>   read one back
 *   POST   /api/sync/library       upload the library (instructions, servers, skills)
 *   GET    /api/sync/library       read it back, for another machine to apply
 *   POST   /api/sync/sessions      upload one agent's sessions
 *   GET    /api/sync/sessions      read them, merged with what the gateway saw
 *
 * The local side is a magpie or a script that pushes after a change and pulls
 * before applying one; the deployment is the shared, durable copy. Nothing here
 * touches a file.
 */
import { json, readJson } from "./http.js";
import type { Env } from "./types.js";

const AGENTS = "sync/agents/";
const LIBRARY = "sync/library.json";
const SESSIONS = "sync/sessions/";

export interface AgentSnapshot {
  id: string;
  name?: string;
  path?: string;
  fields?: Record<string, string>;
  values?: Record<string, string>;
  at: number;
  from?: string;
}

export interface LibrarySnapshot {
  instructions?: Record<string, string>;
  mcp?: unknown[];
  skills?: unknown[];
  subagents?: unknown[];
  commands?: unknown[];
  at: number;
  from?: string;
}

export interface SessionRow {
  id: string;
  agent: string;
  at: number;
  turns?: number;
  inTokens?: number;
  outTokens?: number;
  model?: string;
  title?: string;
}

/** `PUT /api/sync/agents/<id>` and its reads. */
export async function agentSyncRoute(env: Env, req: Request, id: string, isAdmin: boolean): Promise<Response> {
  if (req.method === "GET" && !id) {
    const keys = (await env.store.list(AGENTS)).sort();
    const rows = await Promise.allSettled(keys.map((key) => env.store.get(key)));
    const agents: AgentSnapshot[] = [];
    for (const row of rows) {
      if (row.status !== "fulfilled" || !row.value || typeof row.value !== "object") continue;
      // A removed snapshot leaves a tombstone; it is not an agent.
      if ((row.value as { deleted?: boolean }).deleted) continue;
      agents.push(row.value as AgentSnapshot);
    }
    return json({ agents, total: agents.length });
  }
  if (req.method === "GET") {
    const found = await env.store.get(`${AGENTS}${encodeURIComponent(id)}.json`);
    if (!found || (found as { deleted?: boolean }).deleted) return json({ error: `no agent ${id}` }, 404);
    return json({ agent: found });
  }
  if (!isAdmin) return json({ error: "only an admin token may upload an agent's snapshot" }, 403);
  if (!id) {
    // The collection is not a place to write: PUT /api/sync/agents/<id> is.
    return json({ error: "name the agent: PUT /api/sync/agents/<id>" }, 405);
  }
  const body = await readJson(req, 8 * 1024 * 1024);
  if (!body.ok) return json({ error: body.message }, body.status);
  const input = body.value as Partial<AgentSnapshot>;
  const snapshot: AgentSnapshot = {
    id,
    name: typeof input.name === "string" ? input.name : undefined,
    path: typeof input.path === "string" ? input.path : undefined,
    fields: input.fields && typeof input.fields === "object" ? input.fields : undefined,
    values: input.values && typeof input.values === "object" ? input.values : undefined,
    at: env.now(),
    from: typeof input.from === "string" ? input.from : undefined,
  };
  await env.store.put(`${AGENTS}${encodeURIComponent(id)}.json`, snapshot);
  return json({ agent: snapshot });
}

export async function agentDeleteRoute(env: Env, id: string, isAdmin: boolean): Promise<Response> {
  if (!isAdmin) return json({ error: "only an admin token may remove an agent's snapshot" }, 403);
  const key = `${AGENTS}${encodeURIComponent(id)}.json`;
  const existing = await env.store.get(key);
  if (!existing) return json({ error: `no agent ${id}` }, 404);
  // The store has no delete in this build: an emptied snapshot is not one.
  await env.store.put(key, { deleted: true, at: env.now() });
  return json({ ok: true });
}

/** `POST /api/sync/library` and `GET`, the library a machine applies. */
export async function librarySyncRoute(env: Env, req: Request, isAdmin: boolean): Promise<Response> {
  if (req.method === "GET") {
    const found = await env.store.get(LIBRARY);
    return json({ library: found ?? null });
  }
  if (!isAdmin) return json({ error: "only an admin token may upload the library" }, 403);
  const body = await readJson(req, 8 * 1024 * 1024);
  if (!body.ok) return json({ error: body.message }, body.status);
  const input = body.value as Partial<LibrarySnapshot>;
  const snapshot: LibrarySnapshot = {
    instructions: input.instructions && typeof input.instructions === "object" ? input.instructions : undefined,
    mcp: Array.isArray(input.mcp) ? input.mcp : undefined,
    skills: Array.isArray(input.skills) ? input.skills : undefined,
    subagents: Array.isArray(input.subagents) ? input.subagents : undefined,
    commands: Array.isArray(input.commands) ? input.commands : undefined,
    at: env.now(),
    from: typeof input.from === "string" ? input.from : undefined,
  };
  await env.store.put(LIBRARY, snapshot);
  return json({ library: snapshot });
}

/** `POST /api/sync/sessions` and `GET`, one agent's sessions. */
export async function sessionSyncRoute(env: Env, req: Request, isAdmin: boolean): Promise<Response> {
  if (req.method === "GET") {
    const keys = (await env.store.list(SESSIONS)).sort();
    const rows = await Promise.allSettled(keys.map((key) => env.store.get(key)));
    const sessions: SessionRow[] = [];
    for (const row of rows) {
      if (row.status !== "fulfilled" || !Array.isArray(row.value)) continue;
      for (const entry of row.value as SessionRow[]) sessions.push(entry);
    }
    sessions.sort((a, b) => b.at - a.at);
    return json({ sessions, total: sessions.length });
  }
  if (!isAdmin) return json({ error: "only an admin token may upload sessions" }, 403);
  const body = await readJson(req, 8 * 1024 * 1024);
  if (!body.ok) return json({ error: body.message }, body.status);
  const input = body.value as { agent?: unknown; sessions?: unknown };
  const agent = typeof input.agent === "string" ? input.agent : "";
  if (!agent || !Array.isArray(input.sessions)) return json({ error: "send { agent, sessions: [...] }" }, 400);
  const incoming: SessionRow[] = [];
  for (const entry of input.sessions) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Partial<SessionRow>;
    if (typeof row.id !== "string" || typeof row.at !== "number") continue;
    incoming.push({
      id: row.id,
      agent,
      at: row.at,
      turns: typeof row.turns === "number" ? row.turns : undefined,
      inTokens: typeof row.inTokens === "number" ? row.inTokens : undefined,
      outTokens: typeof row.outTokens === "number" ? row.outTokens : undefined,
      model: typeof row.model === "string" ? row.model : undefined,
      title: typeof row.title === "string" ? row.title : undefined,
    });
  }
  // One document per agent, merged by id, newest first: a re-upload of the
  // same session updates it rather than duplicating it.
  const key = `${SESSIONS}${encodeURIComponent(agent)}.json`;
  // A read that fails is unknown: writing the new batch over it would replace
  // the agent's stored history with one upload.
  const before = (await env.store.get(key)) as SessionRow[] | undefined;
  const byId = new Map<string, SessionRow>();
  for (const row of Array.isArray(before) ? before : []) byId.set(row.id, row);
  for (const row of incoming) byId.set(row.id, row);
  const merged = [...byId.values()].sort((a, b) => b.at - a.at).slice(0, 1000);
  await env.store.put(key, merged);
  return json({ agent, sessions: merged.length });
}
