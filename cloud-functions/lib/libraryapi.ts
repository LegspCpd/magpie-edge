/**
 * The Library page, served from the same document a machine applies.
 *
 * magpie's Library keeps instructions, MCP servers, skills, hooks and commands
 * once and writes them into every agent's files. A deployment cannot write those
 * files, but it can be the copy they come from: the page's own reads and writes
 * here are the `/api/sync/library` document, so what the page saves is what a
 * machine pulls.
 */
import { json, readJson } from "./http.js";
import type { Env } from "./types.js";

const LIBRARY = "sync/library.json";

export interface LibraryDoc {
  instructions?: Record<string, string>;
  mcp?: unknown[];
  skills?: unknown[];
  subagents?: unknown[];
  commands?: unknown[];
  rules?: unknown[];
  hooks?: unknown[];
  env?: unknown[];
  at?: number;
  from?: string;
}

async function load(env: Env): Promise<LibraryDoc> {
  const found = await env.store.get(LIBRARY);
  return found && typeof found === "object" && !Array.isArray(found) ? (found as LibraryDoc) : {};
}

async function save(env: Env, doc: LibraryDoc): Promise<void> {
  await env.store.put(LIBRARY, { ...doc, at: env.now() });
}

/**
 * `GET /api/library`: every field the page reads, from the document.
 *
 * `agents` is empty — nothing is installed here — and the router's own fields
 * describe what the document holds rather than an agent's files.
 */
export async function libraryRoute(env: Env, req: Request, path: string): Promise<Response> {
  const doc = await load(env);
  const servers = Array.isArray(doc.mcp) ? doc.mcp : [];
  const skills = Array.isArray(doc.skills) ? doc.skills : [];

  if (req.method === "GET") {
    if (path === "library/market/translate") return json({ text: "" });
    if (path.startsWith("library/share/")) return json({ items: [], shared: [], state: {} });
    return json({
      agents: [],
      servers,
      skills,
      projects: [],
      subagents: Array.isArray(doc.subagents) ? doc.subagents : [],
      commands: Array.isArray(doc.commands) ? doc.commands : [],
      rules: Array.isArray(doc.rules) ? doc.rules : [],
      hooks: Array.isArray(doc.hooks) ? doc.hooks : [],
      env: Array.isArray(doc.env) ? doc.env : [],
      instructions: doc.instructions ?? {},
      mcpHub: { servers: servers.length, entries: [] },
      skillRouter: { skills: skills.length, entries: [] },
      sameNameSkills: [],
      foundSkills: [],
      skillOwnWay: [],
      partial: [],
    });
  }

  const body = await readJson(req, 4 * 1024 * 1024);
  if (!body.ok) return json({ error: body.message }, body.status);
  const input = body.value as Record<string, unknown>;

  // Each write names the part it saves, as the page sends it.
  const next: LibraryDoc = { ...doc };
  if (Array.isArray(input.servers)) next.mcp = input.servers;
  else if (Array.isArray(input.mcp)) next.mcp = input.mcp;
  if (Array.isArray(input.skills)) next.skills = input.skills;
  if (Array.isArray(input.subagents)) next.subagents = input.subagents;
  if (Array.isArray(input.commands)) next.commands = input.commands;
  if (Array.isArray(input.rules)) next.rules = input.rules;
  if (Array.isArray(input.hooks)) next.hooks = input.hooks;
  if (Array.isArray(input.env)) next.env = input.env;
  if (input.instructions && typeof input.instructions === "object") next.instructions = input.instructions as Record<string, string>;
  if (typeof input.text === "string" || typeof input.instructions === "string") {
    next.instructions = { ...(next.instructions ?? {}), default: String(input.text ?? input.instructions) };
  }
  await save(env, next);
  return json({ ok: true, saved: true, servers: next.mcp?.length ?? 0, skills: next.skills?.length ?? 0 });
}
