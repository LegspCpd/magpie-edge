/**
 * Web search for a model that cannot search by itself.
 *
 * magpie's `search` package answers the agent's `web_search` tool from a search
 * API the operator set up (Tavily, Brave, Exa, Jina, SearXNG …) or from a
 * provider whose own model searches. A deployment offers the first half: one
 * search API, its key in `settings.searchKey`, its name in `settings.searchApi`,
 * and a `web_search` tool on the MCP server.
 */
import { json, readJson } from "./http.js";
import { loadSettings } from "./ui.js";
import { saveSettings } from "./settings.js";
import type { Env } from "./types.js";

const TIMEOUT_MS = 15_000;

export interface Hit {
  title: string;
  url: string;
  snippet: string;
}

export interface SearchApi {
  id: string;
  name: string;
  /** True when the API needs a key (SearXNG needs an endpoint instead). */
  needsKey: boolean;
}

export const SEARCH_APIS: readonly SearchApi[] = [
  { id: "tavily", name: "Tavily", needsKey: true },
  { id: "brave", name: "Brave Search", needsKey: true },
  { id: "exa", name: "Exa", needsKey: true },
  { id: "jina", name: "Jina Reader", needsKey: true },
  { id: "searxng", name: "SearXNG", needsKey: false },
  // The marketplace's own search plugins (`tools-search1api`, `tools-searchapi`,
  // `tools-specstream`, `tools-dots-search`): their APIs, behind the same tool.
  { id: "search1api", name: "Search1API", needsKey: true },
  { id: "searchapi", name: "SearchApi", needsKey: true },
  { id: "specstream", name: "SpecStream", needsKey: true },
  { id: "dots", name: "Dots (Xiaohongshu)", needsKey: false },
];

export interface SearchConfig {
  api: string;
  key: string;
  /** A SearXNG instance's base URL. */
  endpoint: string;
}

export async function searchConfig(env: Env): Promise<SearchConfig> {
  const settings = (await loadSettings(env)) as Record<string, unknown>;
  const api = typeof settings["searchApi"] === "string" ? settings["searchApi"] : "";
  const key = typeof settings["searchKey"] === "string" ? settings["searchKey"] : "";
  const endpoint = typeof settings["searchEndpoint"] === "string" ? settings["searchEndpoint"] : "";
  // The environment is the floor: a deployment can name one without the page.
  return {
    api: api || env.vars["MAGPIE_SEARCH_API"] || "",
    key: key || env.vars["MAGPIE_SEARCH_KEY"] || "",
    endpoint: endpoint || env.vars["MAGPIE_SEARCH_ENDPOINT"] || "",
  };
}

/** The vendor's request for one query; `undefined` when the configuration is incomplete. */
export function requestFor(config: SearchConfig, query: string, count: number): { url: string; init: RequestInit } | undefined {
  const auth = (headers: Record<string, string> = {}): Headers => new Headers({ "content-type": "application/json", accept: "application/json", ...headers });
  switch (config.api) {
    case "tavily":
      if (!config.key) return undefined;
      return {
        url: "https://api.tavily.com/search",
        init: { method: "POST", headers: auth(), body: JSON.stringify({ api_key: config.key, query, max_results: count, include_answer: false }) },
      };
    case "brave":
      if (!config.key) return undefined;
      return {
        url: `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${count}`,
        init: { method: "GET", headers: auth({ "x-subscription-token": config.key }) },
      };
    case "exa":
      if (!config.key) return undefined;
      return {
        url: "https://api.exa.ai/search",
        init: { method: "POST", headers: auth({ "x-api-key": config.key }), body: JSON.stringify({ query, numResults: count, contents: { text: { maxCharacters: 500 } } }) },
      };
    case "jina":
      if (!config.key) return undefined;
      return {
        url: `https://s.jina.ai/${encodeURIComponent(query)}`,
        init: { method: "GET", headers: auth({ authorization: `Bearer ${config.key}`, "x-respond-with": "json" }) },
      };
    case "search1api":
      if (!config.key) return undefined;
      return {
        url: "https://api.search1api.com/search",
        init: {
          method: "POST",
          headers: auth({ authorization: `Bearer ${config.key}` }),
          body: JSON.stringify({ query, max_results: count, search_service: "google" }),
        },
      };
    case "searchapi":
      if (!config.key) return undefined;
      return {
        url: `https://www.searchapi.io/api/v1/search?engine=google&q=${encodeURIComponent(query)}&api_key=${encodeURIComponent(config.key)}`,
        init: { method: "GET", headers: auth() },
      };
    case "specstream":
      // A search that answers with the source page of each value: the same
      // call, read for its pages.
      if (!config.key && !config.endpoint) return undefined;
      return {
        url: `${(config.endpoint || "https://api.specstream.dev").replace(/\/+$/, "")}/search`,
        init: {
          method: "POST",
          headers: auth(config.key ? { authorization: `Bearer ${config.key}` } : {}),
          body: JSON.stringify({ query, limit: count }),
        },
      };
    case "dots":
      // Dots reads Xiaohongshu through a browser profile, which a function has
      // none of: the operator's own Dots endpoint stands in for it.
      if (!config.endpoint) return undefined;
      return {
        url: `${config.endpoint.replace(/\/+$/, "")}/search`,
        init: {
          method: "POST",
          headers: auth(config.key ? { authorization: `Bearer ${config.key}` } : {}),
          body: JSON.stringify({ query, limit: count }),
        },
      };
    case "searxng":
      if (!config.endpoint) return undefined;
      return {
        url: `${config.endpoint.replace(/\/+$/, "")}/search?q=${encodeURIComponent(query)}&format=json`,
        init: { method: "GET", headers: auth() },
      };
    default:
      return undefined;
  }
}

/** The hits in a vendor's answer, whatever shape it keeps them in. */
export function hitsOf(body: unknown): Hit[] {
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const web = record.web && typeof record.web === "object" ? (record.web as Record<string, unknown>) : {};
  const list: Record<string, unknown>[] = Array.isArray(record.results)
    ? (record.results as Record<string, unknown>[])
    : Array.isArray(web.results)
      ? (web.results as Record<string, unknown>[])
      : Array.isArray(record.data)
        ? (record.data as Record<string, unknown>[])
        : [];
  const text = (value: unknown): string => (typeof value === "string" ? value : "");
  return list
    .map((entry) => ({
      title: text(entry.title ?? entry.name),
      url: text(entry.url ?? entry.link),
      snippet: text(entry.content ?? entry.description ?? entry.snippet ?? entry.text),
    }))
    .filter((hit) => hit.url.length > 0)
    .map((hit) => ({ ...hit, title: hit.title || hit.url, snippet: hit.snippet.slice(0, 500) }));
}

/** Runs one search, or says what is missing. */
export async function search(env: Env, query: string, count = 5): Promise<{ ok: boolean; hits: Hit[]; why?: string }> {
  const config = await searchConfig(env);
  const request = requestFor(config, query, count);
  if (!request) {
    return { ok: false, hits: [], why: config.api ? `${config.api} needs a key (or an endpoint for SearXNG): set it in Settings → Search` : "no search API is set up: name one in Settings → Search" };
  }
  try {
    const res = await env.upstream(request.url, { ...request.init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const body = await res.json().catch(() => undefined);
    if (!res.ok) {
      const said = body && typeof body === "object" ? JSON.stringify(body).slice(0, 200) : `${res.status}`;
      return { ok: false, hits: [], why: `${config.api} answered ${res.status}: ${said}` };
    }
    return { ok: true, hits: hitsOf(body).slice(0, count) };
  } catch (e) {
    return { ok: false, hits: [], why: (e as Error).message };
  }
}

/** `GET /api/search` (what is set up) and `POST` (search, or set the API). */
export async function searchRoute(env: Env, req: Request, url: URL, isAdmin: boolean): Promise<Response> {
  const config = await searchConfig(env);
  if (req.method === "GET") {
    const query = url.searchParams.get("q") ?? "";
    if (query) {
      const found = await search(env, query, Number(url.searchParams.get("count") ?? 5) || 5);
      return json({ query, ...found });
    }
    return json({ api: config.api, configured: Boolean(config.api && (config.key || config.endpoint)), apis: SEARCH_APIS, endpoint: config.endpoint });
  }
  if (!isAdmin) return json({ error: "only an admin token may change the search API" }, 403);
  const body = await readJson(req);
  if (!body.ok) return json({ error: body.message }, body.status);
  const input = body.value as { api?: unknown; key?: unknown; endpoint?: unknown };
  const settings = (await loadSettings(env)) as Record<string, unknown>;
  const next = {
    ...settings,
    searchApi: typeof input.api === "string" ? input.api : settings["searchApi"],
    searchKey: typeof input.key === "string" ? input.key : settings["searchKey"],
    searchEndpoint: typeof input.endpoint === "string" ? input.endpoint : settings["searchEndpoint"],
  };
  await saveSettings(env.store, next as never);
  const after = await searchConfig(env);
  return json({ api: after.api, configured: Boolean(after.api && (after.key || after.endpoint)) });
}
