/**
 * The reads the pages this deployment draws ask for (`lib/pagepack.ts`).
 *
 * A published page plugin declares its reads in its package; a page written
 * here declares the same way, and this is the keeper of them: each one answers
 * from what a deployment holds — the registry, the Library, the ledger, the
 * catalog, the MCP server's own tools — and never from a machine's files.
 */
import { priceOf } from "./pricing.js";
import { recentRows } from "./usage.js";
import { registry } from "./marketplace.js";
import { TOOL_SPECS } from "./toolpack.js";
import { CALC_TOOLS } from "./calctool.js";
import { loadCatalog } from "./config.js";
import type { Env } from "./types.js";

async function resolvePages(env: Env): Promise<Record<string, unknown>> {
  const { pluginPagesRoute } = await import("./pluginhost.js");
  const answer = await pluginPagesRoute(env);
  const body = (await answer.json()) as unknown;
  return { pages: Array.isArray(body) ? body : [] };
}

/** One read of a drawn page: the body to answer with, and its status. */
export async function packRead(
  env: Env,
  read: string,
  params: Record<string, unknown>,
  admin: boolean,
): Promise<{ status: number; body: unknown }> {
  switch (read) {
    case "contributors": {
      const { registry: reg } = await registry(env);
      return {
        status: 200,
        body: {
          packages: (reg.plugins ?? []).map((entry) => ({
            package: entry.package,
            name: entry.name ?? entry.package,
            kind: entry.kind ?? "provider",
          })),
        },
      };
    }
    case "skills:list": {
      const doc = (await env.store.get("sync/library.json").catch(() => undefined)) as { skills?: unknown } | undefined;
      const skills = Array.isArray(doc?.skills) ? (doc!.skills as Record<string, unknown>[]) : [];
      return {
        status: 200,
        body: {
          skills: skills.map((skill) => ({
            name: String(skill["name"] ?? ""),
            description: String(skill["description"] ?? ""),
          })),
        },
      };
    }
    case "agents:list": {
      const rows = await recentRows(env, 2000);
      const agents = new Map<string, { agent: string; calls: number; input: number; output: number; last: number; lastModel: string }>();
      for (const row of rows) {
        const agent = agents.get(row.agent ?? "") ?? { agent: row.agent ?? "", calls: 0, input: 0, output: 0, last: 0, lastModel: "" };
        agent.calls += 1;
        agent.input += row.inTokens ?? 0;
        agent.output += row.outTokens ?? 0;
        if ((row.at ?? 0) > agent.last) {
          agent.last = row.at ?? 0;
          agent.lastModel = `${row.provider}/${row.model}`;
        }
        agents.set(row.agent ?? "", agent);
      }
      return { status: 200, body: { agents: [...agents.values()].sort((a, b) => b.calls - a.calls) } };
    }
    case "catalog:models": {
      const catalog = await loadCatalog(env);
      return {
        status: 200,
        body: {
          providers: catalog.providers
            .filter((provider) => provider.enabled)
            .map((provider) => ({
              id: provider.id,
              name: provider.name ?? provider.id,
              api: provider.api,
              models: provider.models.map((model) => {
                const price = priceOf({ provider, model: model.id });
                return { id: model.id, name: model.name ?? model.id, price: { input: price.input, output: price.output } };
              }),
            })),
        },
      };
    }
    case "ledger:days": {
      const rows = await recentRows(env, 5000);
      const days = new Map<string, number>();
      for (const row of rows) {
        const day = new Date(row.at ?? 0).toISOString().slice(0, 10);
        days.set(day, (days.get(day) ?? 0) + 1);
      }
      return {
        status: 200,
        body: { days: [...days].map(([date, calls]) => ({ date, calls })).sort((a, b) => a.date.localeCompare(b.date)) },
      };
    }
    case "keys:quota": {
      const catalog = await loadCatalog(env);
      return {
        status: 200,
        body: {
          keys: catalog.keys.map((key) => ({
            id: key.id,
            name: key.name ?? "",
            agent: key.agent ?? "",
            used: key.used ?? 0,
            maxRequests: key.maxRequests ?? 0,
            maxRpm: key.maxRpm ?? 0,
          })),
        },
      };
    }
    case "tools:list":
      return {
        status: 200,
        body: {
          tools: [
            ...TOOL_SPECS.map((tool) => ({ name: tool.name, description: tool.description, plugin: tool.plugin })),
            ...CALC_TOOLS.map((tool) => ({ name: tool.name, description: tool.description, plugin: "@magpie-community/tools-calc" })),
            { name: "memory_add", description: "Remember something for the next conversation", plugin: "builtin" },
            { name: "memory_search", description: "Recall what was remembered before", plugin: "builtin" },
            { name: "web_search", description: "Search the web, when this deployment has a search API set up", plugin: "builtin" },
            { name: "magpie_models", description: "The models this gateway serves", plugin: "builtin" },
          ],
        },
      };
    case "warmup": {
      const endpoints: { path: string; status: number; millis: number }[] = [];
      const time = async (path: string, work: () => Promise<unknown>): Promise<void> => {
        const at = env.now();
        try {
          await work();
          endpoints.push({ path, status: 200, millis: env.now() - at });
        } catch {
          endpoints.push({ path, status: 502, millis: env.now() - at });
        }
      };
      await time("/api/plugin-pages", () => resolvePages(env));
      await time("catalog", () => loadCatalog(env));
      await time("usage", () => recentRows(env, 50));
      return { status: 200, body: { endpoints } };
    }
    case "settings:read": {
      const doc = ((await env.store.get("settings.json").catch(() => ({}))) ?? {}) as Record<string, unknown>;
      return {
        status: 200,
        body: {
          userAgent: typeof doc["userAgent"] === "string" ? doc["userAgent"] : "",
          feishu: typeof doc["feishu"] === "string" ? doc["feishu"] : "",
        },
      };
    }
    case "settings:write": {
      if (!admin) return { status: 403, body: { error: "only an admin token may change a setting" } };
      const doc = ((await env.store.get("settings.json").catch(() => ({}))) ?? {}) as Record<string, unknown>;
      const userAgent = String(params["userAgent"] ?? "");
      await env.store.put("settings.json", { ...doc, userAgent });
      return { status: 200, body: { ok: true, userAgent } };
    }
    case "chat:send": {
      const model = String(params["model"] ?? "");
      const messages = Array.isArray(params["messages"]) ? (params["messages"] as { role: string; content: string }[]) : [];
      if (!model || messages.length === 0) return { status: 400, body: { error: "a chat needs a model and a message" } };
      const { handleCompletion } = await import("./gateway.js");
      const catalog = await loadCatalog(env);
      const request = new Request("https://magpie.local/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model, messages, stream: false }),
      });
      const answer = await handleCompletion(request, env, "chat", catalog, { token: "", agent: "page-chat", anonymous: false });
      if (!answer.ok) return { status: answer.status, body: { error: (await answer.text()).slice(0, 500) } };
      const body = (await answer.json()) as { choices?: { message?: { content?: string } }[] };
      return { status: 200, body: { text: body.choices?.[0]?.message?.content ?? "" } };
    }
    default:
      return { status: 501, body: { error: `this deployment cannot answer ${read}` } };
  }
}
