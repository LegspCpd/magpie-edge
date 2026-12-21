/**
 * Memory: the notes an agent keeps for the next conversation.
 *
 * magpie's `memory` package is an MCP server on the user's machine, with a
 * digest written into every agent's instructions and a page to read and prune
 * it. A deployment has no agent files, but it does have agents talking to it:
 * the same notes are kept in Blob, offered over MCP at `/mcp/memory`, and
 * listed for the Memory page. What it cannot do is write the digest into an
 * agent's own files — that is the machine's job.
 */
import { json, readJson } from "./http.js";
import type { Env, Store } from "./types.js";

const PREFIX = "memory/";
const CAP = 500;

export interface Note {
  id: string;
  text: string;
  tags: string[];
  at: number;
  source: string;
}

export async function addNote(store: Store, text: string, tags: string[], source: string, now: number): Promise<Note> {
  const note: Note = { id: `m_${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`, text: text.trim(), tags, at: now, source };
  await store.put(`${PREFIX}${note.id}.json`, note);
  return note;
}

/**
 * The newest `limit` notes.
 *
 * A deleted note leaves a tombstone under its key, so the keys are walked
 * newest first and a tombstone costs a read rather than a slot: the window is
 * `limit` live notes, not `limit` keys. A listing that fails is an error, never
 * "nothing remembered".
 */
export async function listNotes(store: Store, limit = 200): Promise<Note[]> {
  const keys = (await store.list(PREFIX)).sort().reverse();
  const out: Note[] = [];
  for (let at = 0; at < keys.length && out.length < Math.min(limit, CAP); at += 50) {
    const batch = keys.slice(at, at + 50);
    const rows = await Promise.all(batch.map((key) => store.get(key)));
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const note = row as Note & { deleted?: boolean };
      if (note.deleted) continue;
      if (typeof note.text !== "string") continue;
      out.push(note);
      if (out.length >= Math.min(limit, CAP)) break;
    }
  }
  return out.sort((a, b) => b.at - a.at);
}

/** Notes whose text or tags hold a word, newest first. */
export async function searchNotes(store: Store, query: string, limit = 20): Promise<Note[]> {
  const wanted = query.trim().toLowerCase();
  if (!wanted) return listNotes(store, limit);
  const notes = await listNotes(store, CAP);
  return notes
    .filter((note) => note.text.toLowerCase().includes(wanted) || note.tags.some((tag) => tag.toLowerCase().includes(wanted)))
    .slice(0, limit);
}

export async function deleteNote(store: Store, id: string): Promise<boolean> {
  const key = `${PREFIX}${id}.json`;
  // A read that fails is unknown, not "no such note".
  const existing = await store.get(key);
  if (!existing) return false;
  // A Blob store has no delete in this build's interface: an emptied note is
  // not a note, and it is skipped by every read.
  await store.put(key, { deleted: true, at: Date.now() });
  return true;
}

/** The Memory tab's own shape (`docs/subsystems/memory.md`): what it draws. */
export function memoryPage(notes: Note[]): Record<string, unknown> {
  return {
    memories: notes.map((note) => ({ id: note.id, text: note.text, tags: note.tags, at: note.at, source: note.source })),
    // The page's other panels are a machine's: projects it grouped, the digest
    // written into agents' instructions, and what it suggests.
    projects: [],
    digest: "",
    digestOmitWhy: "",
    agents: [],
    suggestions: [],
    globalKinds: [],
    total: notes.length,
  };
}

export async function memoryRoute(env: Env, req: Request, url: URL, isAdmin: boolean): Promise<Response> {
  // The action is the path's last segment (`/api/memory/delete`), the query's
  // `action`, or the body's own key.
  const last = url.pathname.split("/").filter(Boolean).pop() ?? "";
  const action = last === "memory" ? (url.searchParams.get("action") ?? "") : last;
  if (req.method === "GET") {
    const query = url.searchParams.get("q") ?? "";
    try {
      const notes = query ? await searchNotes(env.store, query) : await listNotes(env.store);
      return json(memoryPage(notes));
    } catch (e) {
      // The store could not be read: that is not "nothing remembered".
      return json({ error: `memory could not be read: ${(e as Error).message}` }, 503);
    }
  }
  if (action === "rank" || action === "digest" || action === "promote" || action === "skill" || action === "decline") {
    return json({ error: `memory/${action} needs a magpie running on a machine (the digest it writes into agents), so this deployment does not serve it` }, 501);
  }
  if (!isAdmin) return json({ error: "only an admin token may change memory" }, 403);
  const body = await readJson(req);
  if (!body.ok) return json({ error: body.message }, body.status);
  const input = body.value as Record<string, unknown>;
  if (
    action === "delete" ||
    action === "remove" ||
    typeof input.delete === "string" ||
    typeof input.remove === "string" ||
    typeof input.key === "string"
  ) {
    const id =
      typeof input.delete === "string"
        ? input.delete
        : typeof input.remove === "string"
          ? input.remove
          : typeof input.key === "string"
            ? input.key
            : String(input.id ?? "");
    try {
      const removed = await deleteNote(env.store, id);
      return removed ? json({ ok: true }) : json({ error: `no note ${id}` }, 404);
    } catch (e) {
      return json({ error: `memory could not be read: ${(e as Error).message}` }, 503);
    }
  }
  const text = typeof input.text === "string" ? input.text : "";
  if (!text.trim()) return json({ error: "a note needs text" }, 400);
  const tags = Array.isArray(input.tags) ? input.tags.filter((tag): tag is string => typeof tag === "string") : [];
  const note = await addNote(env.store, text, tags, typeof input.source === "string" ? input.source : "api", env.now());
  return json({ note });
}

/**
 * `/mcp/memory`: the memory server an agent calls, speaking MCP over POST (a
 * JSON-RPC `initialize`, `tools/list` and `tools/call`).
 */
export async function memoryMCP(env: Env, req: Request, isAdmin: boolean, persistent = true): Promise<Response> {
  const body = await readJson(req);
  if (!body.ok) return json({ jsonrpc: "2.0", error: { code: -32700, message: body.message } }, 200);
  const call = body.value as { id?: unknown; method?: string; params?: Record<string, unknown> };
  const id = call.id ?? null;
  const answer = (result: unknown) => json({ jsonrpc: "2.0", id, result }, 200);

  switch (call.method) {
    case "initialize":
      return answer({ protocolVersion: "2025-06-18", serverInfo: { name: "magpie-memory", version: "1" }, capabilities: { tools: {} } });
    case "tools/list":
      return answer({
        tools: [
          {
            name: "memory_add",
            description: "Remember something for the next conversation",
            inputSchema: { type: "object", properties: { text: { type: "string" }, tags: { type: "array", items: { type: "string" } } }, required: ["text"] },
          },
          {
            name: "memory_search",
            description: "Recall what was remembered before",
            inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
          },
        ],
      });
    case "tools/call": {
      const params = call.params ?? {};
      const name = String(params["name"] ?? "");
      const args = (params["arguments"] ?? {}) as Record<string, unknown>;
      if (name === "memory_search") {
        try {
          const notes = await searchNotes(env.store, String(args["query"] ?? ""));
          return answer({ content: [{ type: "text", text: notes.length === 0 ? "nothing remembered about that" : notes.map((note) => `- ${note.text}`).join("\n") }] });
        } catch (e) {
          // A store that cannot be read is an error the agent can retry, not
          // "nothing was remembered".
          return answer({ content: [{ type: "text", text: `memory could not be read: ${(e as Error).message}` }], isError: true });
        }
      }
      if (name === "memory_add") {
        if (!isAdmin) return answer({ content: [{ type: "text", text: "memory is read-only for this key" }], isError: true });
        if (!persistent) return answer({ content: [{ type: "text", text: "this deployment has no store that keeps a note: nothing was remembered" }], isError: true });
        const text = String(args["text"] ?? "");
        if (!text.trim()) return answer({ content: [{ type: "text", text: "a note needs text" }], isError: true });
        const tags = Array.isArray(args["tags"]) ? args["tags"].filter((tag): tag is string => typeof tag === "string") : [];
        const note = await addNote(env.store, text, tags, "agent", env.now());
        return answer({ content: [{ type: "text", text: `remembered (${note.id})` }] });
      }
      return json({ jsonrpc: "2.0", id, error: { code: -32601, message: `no tool ${name}` } }, 200);
    }
    default:
      return json({ jsonrpc: "2.0", id, error: { code: -32601, message: `no method ${call.method ?? ""}` } }, 200);
  }
}
