/**
 * One MCP server for every agent: the tools this deployment offers.
 *
 * magpie's MCP router gives each agent a single server (`magpie`) in place of
 * the Library's several, so an agent's tool list is one connection. Here the
 * same server offers what a deployment can do: the memory tools, and a small
 * read of the models it serves. The protocol is MCP over POST.
 */
import { json, readJson } from "./http.js";
import { addNote, searchNotes } from "./memoryapi.js";
import { search } from "./searchapi.js";
import type { Catalog } from "./gateway.js";
import type { Env } from "./types.js";

export interface HubCaller {
  /** True when the operator's own token asked, or the key carries the switch. */
  admin: boolean;
}

export async function mcpHub(env: Env, req: Request, catalog: Catalog, caller: HubCaller, persistent: boolean): Promise<Response> {
  const body = await readJson(req);
  if (!body.ok) return json({ jsonrpc: "2.0", error: { code: -32700, message: body.message } }, 200);
  const call = body.value as { id?: unknown; method?: string; params?: Record<string, unknown> };
  const id = call.id ?? null;
  const answer = (result: unknown) => json({ jsonrpc: "2.0", id, result }, 200);

  switch (call.method) {
    case "initialize":
      return answer({ protocolVersion: "2025-06-18", serverInfo: { name: "magpie", version: "1" }, capabilities: { tools: {} } });
    case "notifications/initialized":
      return new Response(null, { status: 202 });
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
          {
            name: "web_search",
            description: "Search the web, when this deployment has a search API set up",
            inputSchema: { type: "object", properties: { query: { type: "string" }, count: { type: "number" } }, required: ["query"] },
          },
          {
            name: "magpie_models",
            description: "The models this gateway serves, as provider/model",
            inputSchema: { type: "object", properties: { provider: { type: "string" } } },
          },
        ],
      });
    case "tools/call": {
      const params = call.params ?? {};
      const name = String(params["name"] ?? "");
      const args = (params["arguments"] ?? {}) as Record<string, unknown>;
      switch (name) {
        case "memory_search": {
          try {
            const notes = await searchNotes(env.store, String(args["query"] ?? ""));
            return answer({ content: [{ type: "text", text: notes.length === 0 ? "nothing remembered about that" : notes.map((note) => `- ${note.text}`).join("\n") }] });
          } catch (e) {
            return answer({ content: [{ type: "text", text: `memory could not be read: ${(e as Error).message}` }], isError: true });
          }
        }
        case "memory_add": {
          if (!caller.admin) {
            return answer({ content: [{ type: "text", text: "memory is read-only for this key" }], isError: true });
          }
          if (!persistent) {
            return answer({ content: [{ type: "text", text: "this deployment has no store that keeps a note: nothing was remembered" }], isError: true });
          }
          const text = String(args["text"] ?? "");
          if (!text.trim()) return answer({ content: [{ type: "text", text: "a note needs text" }], isError: true });
          const tags = Array.isArray(args["tags"]) ? args["tags"].filter((tag): tag is string => typeof tag === "string") : [];
          const note = await addNote(env.store, text, tags, "agent", env.now());
          return answer({ content: [{ type: "text", text: `remembered (${note.id})` }] });
        }
        case "web_search": {
          const found = await search(env, String(args["query"] ?? ""), Number(args["count"] ?? 5) || 5);
          if (!found.ok) return answer({ content: [{ type: "text", text: found.why ?? "no search" }], isError: true });
          const text = found.hits.map((hit) => `- ${hit.title}\n  ${hit.url}\n  ${hit.snippet}`).join("\n");
          return answer({ content: [{ type: "text", text: text || "nothing found" }] });
        }
        case "magpie_models": {
          const only = typeof args["provider"] === "string" ? args["provider"] : "";
          const models = catalog.providers
            .filter((provider) => provider.enabled && (!only || provider.id === only))
            .flatMap((provider) => provider.models.map((model) => `${provider.id}/${model.id}`));
          return answer({ content: [{ type: "text", text: models.length === 0 ? "no models are served" : models.join("\n") }] });
        }
        default:
          return json({ jsonrpc: "2.0", id, error: { code: -32601, message: `no tool ${name}` } }, 200);
      }
    }
    default:
      return json({ jsonrpc: "2.0", id, error: { code: -32601, message: `no method ${call.method ?? ""}` } }, 200);
  }
}
