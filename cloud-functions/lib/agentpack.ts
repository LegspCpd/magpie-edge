/**
 * The marketplace's agent plugins, served here.
 *
 * An agent plugin in magpie does two things: it wires the agent's own install
 * to magpie (its base address, its key, its model list) and it lets the reader
 * choose, per agent, which of magpie's models that agent uses. The wiring half
 * is a file on the operator's machine, which a deployment does not have; the
 * choosing half is a gateway's, and it is what this module keeps: every agent
 * the market lists has a row here, a model chosen from what this deployment
 * serves, and — for whoever runs the agent elsewhere — the two lines that point
 * it at this gateway.
 */
import { idOf } from "./pluginproviders.js";
import { registry } from "./marketplace.js";
import type { Env } from "./types.js";

/** One agent of the marketplace, as this deployment knows it. */
export interface AgentEntry {
  package: string;
  id: string;
  name: string;
  /** What the agent reads to be pointed at a gateway: an environment variable, or a config file. */
  env: string;
  /** Where the agent keeps its own configuration, when it keeps one. */
  config: string;
}

/**
 * The environment variable each agent reads for its OpenAI-compatible base
 * address. The ones that read another name are named; the rest get the
 * convention they follow.
 */
const KNOWN_ENV: Record<string, string> = {
  "agent-aider": "OPENAI_API_BASE",
  "agent-kilo": "OPENAI_BASE_URL",
  "agent-cowork": "OPENAI_BASE_URL",
  "agent-pig": "OPENAI_BASE_URL",
  "agent-bub": "OPENAI_BASE_URL",
  "agent-nanobot": "OPENAI_BASE_URL",
  "agent-eta": "OPENAI_BASE_URL",
  "agent-wave": "OPENAI_BASE_URL",
  "agent-zycode": "OPENAI_BASE_URL",
  "agent-meowcode": "OPENAI_BASE_URL",
  "agent-lorca": "OPENAI_BASE_URL",
  "agent-pine": "OPENAI_BASE_URL",
  "agent-finch": "OPENAI_BASE_URL",
  "agent-reeve": "OPENAI_BASE_URL",
  "agent-freehand": "OPENAI_BASE_URL",
  "agent-agy": "ANTIGRAVITY_BASE_URL",
  "agent-junie": "JUNIE_BASE_URL",
  "agent-kimi-desktop": "KIMI_BASE_URL",
  "agent-freefall": "FREEFALL_BASE_URL",
  "agent-type4me": "TYPE4ME_BASE_URL",
  "agent-deepzora": "DEEPZORA_BASE_URL",
  "agent-pi-desktop": "PI_BASE_URL",
  "agent-minimax-design": "MINIMAX_BASE_URL",
  "agent-minimax-design-mac": "MINIMAX_BASE_URL",
  "agent-opencodereview": "OPENAI_BASE_URL",
  "agent-reasonix-desktop": "REASONIX_BASE_URL",
  "agent-rhino9-ai": "RHINO_BASE_URL",
  "agent-chatcut": "CHATCUT_BASE_URL",
  "agent-uebox": "UEBOX_BASE_URL",
  "agent-uos-ai": "UOSAI_BASE_URL",
  "agent-aemeath": "AEMEATH_BASE_URL",
  "agent-best-agent": "BEST_AGENT_BASE_URL",
  "agent-nowledge-mem": "NOWLEDGE_BASE_URL",
};

/** The agents the market lists. */
export async function agentEntries(env: Env): Promise<AgentEntry[]> {
  const { registry: reg } = await registry(env);
  const out: AgentEntry[] = [];
  for (const entry of reg.plugins ?? []) {
    if (entry.kind !== "agent" || typeof entry.package !== "string" || !entry.package) continue;
    const tail = entry.package.split("/").pop() ?? entry.package;
    // `…/agent-aider` is the agent "aider": the marketplace's prefix is the
    // kind, not the name.
    const id = idOf(entry.package).replace(/^agent-/, "");
    out.push({
      package: entry.package,
      id,
      name: entry.name ?? entry.package,
      env: KNOWN_ENV[tail] ?? `${id.toUpperCase().replace(/-/g, "_")}_BASE_URL`,
      config: `${entry.name ?? id}'s own settings`,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** The model an agent was given, from the operator's settings. */
export function agentModelOf(settings: Record<string, unknown>, agent: string): string {
  const agents = (settings["agents"] ?? {}) as Record<string, unknown>;
  const rule = (agents[agent] ?? agents[`agent-${agent}`] ?? {}) as Record<string, unknown>;
  return typeof rule["model"] === "string" ? rule["model"] : "";
}

/**
 * The agent whose model is wanted for a request: a gateway key names its agent,
 * and a caller may name one itself for a single turn.
 */
export function agentOfRequest(callerAgent: string, header: string | null): string {
  return (header ?? "").trim() || callerAgent;
}

/** The two lines that point an agent at this deployment, for the row's own copy. */
export function snippetOf(agent: AgentEntry, base: string, model: string): string {
  return [`${agent.env}=${base}/v1`, model ? `model=${model}` : ""].filter((line) => line.length > 0).join("\n");
}
