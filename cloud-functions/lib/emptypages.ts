/**
 * The pages whose content lives on a user's machine: agents, sessions, the
 * library, artifacts, the window and the sync.
 *
 * A deployment has nothing to list here, and saying "nothing" is better than
 * an error the page shows as a failure: the reads answer an empty shape, and
 * every write answers why it cannot happen. A page that draws a list draws an
 * empty one; a switch that would change a file on someone's computer says so.
 */
import { json } from "./http.js";

const reason = (what: string): Response =>
  json({ error: `${what} needs a magpie running on a machine — the agents' own files, their sessions or the window — so this deployment does not serve it` }, 501);

export interface EmptyPage {
  /** The paths that answer an empty list or object, and what they answer. */
  readonly paths: Record<string, unknown>;
}

/** Reads that answer "nothing here", with the shape the page expects. */
export const EMPTY_READS: Readonly<Record<string, unknown>> = {
  agents: { agents: [], catalog: [], installs: [] },
  "agents/install": { agents: [], catalog: [] },
  "agents/claude-folder": { added: "" },
  sessions: { sessions: [], rows: [], total: 0, more: false },
  "sessions/reads": { sessions: [], rows: [] },
  "sessions/stats": { days: [], totals: { calls: 0, tokens: 0 } },
  // The Library page reads `agents`, `servers`, `skills`, `projects` and the
  // router's own fields off one answer: every one of them is empty here.
  library: {
    agents: [],
    servers: [],
    skills: [],
    projects: [],
    mcpHub: {},
    instructions: {},
    skillRouter: {},
    subagents: [],
    commands: [],
    rules: [],
    hooks: [],
    env: [],
    sameNameSkills: [],
    foundSkills: [],
    skillOwnWay: [],
    partial: [],
  },
  "library/status": { items: [], giving: 0 },
  "library/mcp": { servers: [] },
  "library/skills": { skills: [] },
  artifacts: { artifacts: [], rows: [] },

  davsync: { state: "off", last: null, files: 0 },
  "usage/deleted": { rows: [] },
  "window/main": { visible: false },
  "window/quit": { ok: true },
};

/** The writes that cannot happen here, and the page that asks for them. */
const WRITE_REASONS: Readonly<Record<string, string>> = {
  agents: "installing or arranging an agent",
  library: "writing instructions, MCP servers and skills into an agent's files",
  sessions: "reading or moving an agent's session files",
  artifacts: "opening an artifact's files",

  davsync: "syncing a machine's files to a cloud folder",
  window: "the app's window",
  masking: "the masking models",
};

/**
 * A path under one of the machine pages: an empty read, or a write saying why.
 */
export function machinePage(path: string, method: string): Response | undefined {
  const top = path.split("/")[0] ?? "";
  if (method === "GET" || method === "HEAD") {
    if (path in EMPTY_READS) return json(EMPTY_READS[path]);
    if (top in EMPTY_READS && !path.includes("/")) return json(EMPTY_READS[top]);
    // A read under a machine page with no shape of its own: an empty object is
    // honest ("nothing"), where a 501 makes a page draw an error.
    if (top in WRITE_REASONS) return json({});
    return undefined;
  }
  if (top in WRITE_REASONS) return reason(WRITE_REASONS[top]);
  return undefined;
}
