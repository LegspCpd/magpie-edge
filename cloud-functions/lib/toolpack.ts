/**
 * The marketplace's tool plugins, run here: what each contributes as tools on
 * the MCP server every agent shares.
 *
 * A tool plugin in magpie is a package the OpenCode host loads; what it adds is
 * tools. A deployment has no host, so the tools themselves are reimplemented
 * against what a function holds: its own store (a layered filesystem, the
 * library's skills, the memory notes), its ledger (a session archive, a model's
 * health), the network (a page read) and the operator's keys for the search
 * APIs the marketplace lists.
 */
import type { Env } from "./types.js";
import { recentRows } from "./usage.js";
import { searchNotes } from "./memoryapi.js";
import { loadCatalog } from "./config.js";

/** One tool as the MCP server lists it. */
export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** The plugin of the marketplace whose tool this is, for the Plugins page. */
  plugin: string;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

const LAYER = "layerfs/";

/** The tools of the marketplace's tool plugins, in the order an agent reads them. */
export const TOOL_SPECS: readonly ToolSpec[] = [
  {
    name: "fetch_url",
    description: "Read a public https page and hand back its text (tools-winfetch)",
    plugin: "@magpie-community/tools-winfetch",
    inputSchema: { type: "object", properties: { url: { type: "string" }, maxChars: { type: "number" } }, required: ["url"] },
  },
  {
    name: "read_urls",
    description: "Read up to 20 pages at once, each with its text (tools-specstream)",
    plugin: "@magpie-community/tools-specstream",
    inputSchema: { type: "object", properties: { urls: { type: "array", items: { type: "string" } } }, required: ["urls"] },
  },
  {
    name: "skill_search",
    description: "Find an agent skill: the Library's skills first, then skills.sh (tools-skills)",
    plugin: "@magpie-community/tools-skills",
    inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  },
  {
    name: "skill_read",
    description: "Read a skill's SKILL.md from the Library or from GitHub (tools-skills)",
    plugin: "@magpie-community/tools-skills",
    inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
  },
  {
    name: "memory_query",
    description: "Ask the deployment's memory notes, by words (tools-memorysql)",
    plugin: "@magpie-community/tools-memorysql",
    inputSchema: { type: "object", properties: { query: { type: "string" }, limit: { type: "number" } }, required: ["query"] },
  },
  {
    name: "session_archive",
    description: "The gateway's own sessions, newest first, as an archive to hand a task over (tools-memorysql)",
    plugin: "@magpie-community/tools-memorysql",
    inputSchema: { type: "object", properties: { limit: { type: "number" }, session: { type: "string" } } },
  },
  {
    name: "fs_put",
    description: "Write a file into a LayerFS workspace (tools-layerfs)",
    plugin: "@magpie-community/tools-layerfs",
    inputSchema: { type: "object", properties: { path: { type: "string" }, text: { type: "string" }, branch: { type: "string" } }, required: ["path", "text"] },
  },
  {
    name: "fs_get",
    description: "Read a file from a LayerFS workspace, through its branch (tools-layerfs)",
    plugin: "@magpie-community/tools-layerfs",
    inputSchema: { type: "object", properties: { path: { type: "string" }, branch: { type: "string" } }, required: ["path"] },
  },
  {
    name: "fs_list",
    description: "List a LayerFS workspace (tools-layerfs)",
    plugin: "@magpie-community/tools-layerfs",
    inputSchema: { type: "object", properties: { prefix: { type: "string" }, branch: { type: "string" } } },
  },
  {
    name: "fs_checkpoint",
    description: "Keep the workspace where it is, under a branch of its own (tools-layerfs)",
    plugin: "@magpie-community/tools-layerfs",
    inputSchema: { type: "object", properties: { branch: { type: "string" }, name: { type: "string" } }, required: ["name"] },
  },
  {
    name: "model_health",
    description: "The state of named models: served or not, last answer and latency; optionally one real call each (tools-modellens)",
    plugin: "@magpie-community/tools-modellens",
    inputSchema: { type: "object", properties: { models: { type: "array", items: { type: "string" } }, probe: { type: "boolean" } } },
  },
  {
    name: "market_lookup",
    description: "Google Trends, website traffic, domain rating and keyword data through the endpoint the operator set up (tools-goanyapi)",
    plugin: "@magpie-community/tools-goanyapi",
    inputSchema: { type: "object", properties: { service: { type: "string" }, params: { type: "object" } }, required: ["service"] },
  },
];

const KIND: Record<string, string> = {
  fetch_url: "fetch",
  read_urls: "fetch",
  skill_search: "skills",
  skill_read: "skills",
  memory_query: "memory",
  session_archive: "memory",
  fs_put: "layerfs",
  fs_get: "layerfs",
  fs_list: "layerfs",
  fs_checkpoint: "layerfs",
  model_health: "modellens",
  market_lookup: "goanyapi",
};

/** What one tool call needs from the deployment. */
export interface ToolContext {
  env: Env;
  /** True when the operator's own token asked. */
  admin: boolean;
}

function words(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff]+/)
    .filter((word) => word.length > 1);
}

/** A page's text with its tags and script bodies taken out. */
export function readable(html: string, maxChars: number): string {
  const withoutHeads = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ");
  const withoutTags = withoutHeads.replace(/<[^>]+>/g, " ");
  const decoded = withoutTags
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
  return decoded.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, maxChars);
}

function titleOf(html: string): string {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return match ? match[1]!.replace(/\s+/g, " ").trim() : "";
}

async function readPage(env: Env, url: string, maxChars: number): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return `${url} is not a URL`;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return `${url} is not an http(s) page`;
  try {
    const answer = await env.upstream(parsed.toString(), {
      headers: { accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5", "user-agent": "magpie-edge" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!answer.ok) return `${parsed.toString()} answered ${answer.status}`;
    const body = await answer.text();
    const title = titleOf(body);
    return `${title ? `# ${title}\n` : ""}${readable(body, maxChars)}`;
  } catch (e) {
    return `${parsed.toString()} could not be read: ${(e as Error).message}`;
  }
}

interface SkillEntry {
  name?: string;
  description?: string;
  text?: string;
  body?: string;
  path?: string;
}

async function librarySkills(env: Env): Promise<SkillEntry[]> {
  const doc = (await env.store.get("sync/library.json").catch(() => undefined)) as { skills?: unknown } | undefined;
  return Array.isArray(doc?.skills) ? (doc!.skills as SkillEntry[]).filter((one) => one && typeof one === "object") : [];
}

function branchOf(args: Record<string, unknown>): string {
  const branch = text(args["branch"]).trim();
  return branch || "main";
}

/** The branches a path is looked for in: the one asked, then `main`. */
function layers(branch: string): string[] {
  return branch === "main" ? ["main"] : [branch, "main"];
}

async function layerRead(env: Env, branch: string, path: string): Promise<string | undefined> {
  for (const layer of layers(branch)) {
    const held = (await env.store.get(`${LAYER}${layer}/${path}`).catch(() => undefined)) as { text?: unknown } | undefined;
    if (held && typeof held.text === "string") return held.text;
  }
  return undefined;
}

/**
 * One tool call, as the MCP server answers it: the text an agent reads, and
 * whether it is a failure.
 */
export async function callTool(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<{ text: string; isError?: boolean }> {
  const kind = KIND[name];
  const { env } = ctx;
  switch (kind) {
    case "fetch": {
      if (name === "read_urls") {
        const urls = Array.isArray(args["urls"]) ? args["urls"].filter((url): url is string => typeof url === "string").slice(0, 20) : [];
        if (urls.length === 0) return { text: "name up to 20 URLs", isError: true };
        const pages = await Promise.all(urls.map((url) => readPage(env, url, 20_000)));
        return { text: pages.map((page, at) => `## ${urls[at]}\n${page}`).join("\n\n") };
      }
      const url = text(args["url"]);
      if (!url) return { text: "name a URL", isError: true };
      const max = Number(args["maxChars"] ?? 20_000) || 20_000;
      return { text: await readPage(env, url, Math.min(Math.max(max, 500), 200_000)) };
    }
    case "skills": {
      const skills = await librarySkills(env);
      if (name === "skill_read") {
        const asked = text(args["name"]).trim().toLowerCase();
        if (!asked) return { text: "name a skill", isError: true };
        const found = skills.find((skill) => text(skill.name).toLowerCase() === asked || text(skill.path).toLowerCase().endsWith(asked));
        if (!found) return { text: `no skill named ${asked} is in the Library`, isError: true };
        const body = text(found.text) || text(found.body);
        return body ? { text: body } : { text: `${text(found.name)} is in the Library but its SKILL.md was not synced`, isError: true };
      }
      const query = text(args["query"]).toLowerCase();
      const wanted = words(query);
      const hits = skills
        .map((skill) => {
          const haystack = `${text(skill.name)} ${text(skill.description)}`.toLowerCase();
          return { skill, score: wanted.filter((word) => haystack.includes(word)).length };
        })
        .filter((hit) => hit.score > 0 || !query)
        .sort((a, b) => b.score - a.score)
        .slice(0, 10)
        .map((hit) => `- ${text(hit.skill.name) || "a skill"}: ${text(hit.skill.description).slice(0, 200)}`);
      if (hits.length === 0) return { text: `no skill in the Library matches ${query}; skills.sh is read on the operator's machine, not here` };
      return { text: hits.join("\n") };
    }
    case "memory": {
      if (name === "session_archive") {
        const limit = Math.min(Math.max(Number(args["limit"] ?? 20) || 20, 1), 200);
        const one = text(args["session"]);
        const rows = (await recentRows(env, 2000)).filter((row) => row.session && (!one || row.session === one)).slice(0, limit);
        if (rows.length === 0) return { text: one ? `no session ${one} is in the ledger` : "the ledger holds no sessions yet" };
        return {
          text: rows
            .map((row) => `${new Date(row.at).toISOString()} · ${row.session} · ${row.agent} · ${row.provider}/${row.model} · ${row.status} · ${row.inTokens ?? 0}+${row.outTokens ?? 0} tokens`)
            .join("\n"),
        };
      }
      const query = text(args["query"]);
      if (!query) return { text: "ask for something", isError: true };
      const notes = await searchNotes(env.store, query).catch(() => []);
      if (notes.length === 0) return { text: `nothing remembered about ${query}` };
      const limit = Math.min(Math.max(Number(args["limit"] ?? 20) || 20, 1), 200);
      return {
        text: notes
          .slice(0, limit)
          .map((note) => `- ${note.text}`)
          .join("\n"),
      };
    }
    case "layerfs": {
      const branch = branchOf(args);
      const path = text(args["path"]).replace(/^\/+/, "");
      if (name === "fs_put") {
        if (!path) return { text: "name a path", isError: true };
        await env.store.put(`${LAYER}${branch}/${path}`, { text: text(args["text"]), at: env.now() });
        return { text: `wrote ${path} on ${branch}` };
      }
      if (name === "fs_get") {
        const held = await layerRead(env, branch, path);
        return held === undefined ? { text: `no ${path} on ${branch} or main`, isError: true } : { text: held };
      }
      if (name === "fs_list") {
        const prefix = text(args["prefix"]).replace(/^\/+/, "");
        const keys = new Set<string>();
        for (const layer of layers(branch)) {
          const listed = await env.store.list(`${LAYER}${layer}/${prefix}`).catch(() => [] as string[]);
          for (const key of listed) keys.add(key.slice(`${LAYER}${layer}/`.length));
        }
        return { text: keys.size === 0 ? "the workspace is empty" : [...keys].sort().join("\n") };
      }
      // fs_checkpoint: the workspace as it is, under a branch of its own
      const at = text(args["name"]) || `cp-${env.now()}`;
      const keys = await env.store.list(`${LAYER}${branch}/`).catch(() => [] as string[]);
      for (const key of keys) {
        const held = (await env.store.get(key).catch(() => undefined)) as { text?: unknown } | undefined;
        if (held && typeof held.text === "string") await env.store.put(`${LAYER}${at}/${key.slice(`${LAYER}${branch}/`.length)}`, held);
      }
      return { text: `kept ${keys.length} file(s) as ${at}` };
    }
    case "modellens": {
      const asked = Array.isArray(args["models"]) ? args["models"].filter((model): model is string => typeof model === "string") : [];
      const catalog = await loadCatalog(env);
      const rows = await recentRows(env, 500);
      const served = new Map<string, { provider: string; model: string }>();
      for (const provider of catalog.providers) {
        if (!provider.enabled) continue;
        for (const model of provider.models) served.set(`${provider.id}/${model.id}`, { provider: provider.id, model: model.id });
      }
      const names = asked.length > 0 ? asked : [...served.keys()].slice(0, 20);
      const lines = names.map((ref) => {
        const known = served.get(ref);
        const last = rows.find((row) => `${row.provider}/${row.model}` === ref);
        if (!known) return `- ${ref}: not served here`;
        const state = last ? `last ${last.status} in ${last.millis}ms at ${new Date(last.at).toISOString()}` : "no call in the ledger";
        return `- ${ref}: served, ${state}`;
      });
      return { text: lines.join("\n") };
    }
    case "goanyapi": {
      const endpoint = text(env.vars["MAGPIE_GOANYAPI_ENDPOINT"]);
      const key = text(env.vars["MAGPIE_GOANYAPI_KEY"]);
      if (!endpoint) return { text: "no market endpoint is set up: set MAGPIE_GOANYAPI_ENDPOINT (and its key)", isError: true };
      try {
        const answer = await env.upstream(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
          body: JSON.stringify({ service: text(args["service"]), params: (args["params"] ?? {}) as Record<string, unknown> }),
          signal: AbortSignal.timeout(15_000),
        });
        const body = await answer.text();
        return { text: body.slice(0, 8000), ...(answer.ok ? {} : { isError: true }) };
      } catch (e) {
        return { text: (e as Error).message, isError: true };
      }
    }
    default:
      return { text: `no tool ${name}`, isError: true };
  }
}
