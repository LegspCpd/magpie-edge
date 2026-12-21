/**
 * The pages the app draws that this deployment has no state for.
 *
 * The official UI asks for far more than a gateway serves: the agents it finds
 * on a machine, the Library's files, sync, the window, updates. A page whose
 * read answers 501 draws an error, and one whose answer is `{}` where it wanted
 * a list throws — so each of those reads answers the shape the page expects,
 * empty, and each write says it did nothing rather than failing the page.
 *
 * The curated shapes below are the ones a page reads a field from; everything
 * else falls through to `emptyFor`, which answers what the path's own name
 * suggests: a list for a path that ends in one, a receipt for a write.
 */
import { json } from "./http.js";

/** Reads a page takes a field from, and the empty answer it wants. */
const SHAPES: Readonly<Record<string, unknown>> = {
  "update": { version: "", current: "", latest: "", available: false, behind: false, channel: "" },
  "update/using": { using: "", version: "" },
  "whatsnew": { items: [], seen: [] },
  "whatsnew/today": { items: [], at: 0 },
  "notices": { notices: [] },
  "plugins/updates": { updates: [], count: 0 },
  "plugins/counts": { on: 0, installed: 0, updates: 0 },
  "plugins/changes": { changes: [] },
  "plugins/registry": { plugins: [] },
  "plugins/mirror": { mirror: "", sources: [] },
  "plugins/github": { sources: [], repos: [] },
  "plugins/check": { ok: true, plugins: [] },
  "plugins/search": { results: [] },
  "plugins/page": { page: null },
  "plugin-panels": { panels: [] },
  "usage/quotas": { quotas: [], accounts: [] },
  "usage/quotas/history": { days: [], rows: [] },
  "usage/quotas/history/holds": { holds: [] },
  "usage/spendcaps": { caps: {}, rows: [] },
  "usage/groups": { groups: [] },
  "usage/traffic": { days: [], total: 0 },
  "usage/recap": { months: [], totals: { calls: 0, tokens: 0, cost: 0 } },
  "usage/requests/content": { found: false, why: "this deployment keeps no request bodies" },
  "usage/requests/export": { rows: [] },
  "groups/savings": { saved: {}, total: 0, rows: [] },
  "groups/saved": { days: [], total: 0, groups: [] },
  "groups/community": { groups: [] },
  "groups/draft": { group: null },
  "groups/plan": { rows: [] },
  "groups/public": { groups: [] },
  "groups/updates": { groups: [] },
  "model-speeds": { models: [] },
  "model-loads": { models: [] },
  "lanes": { lanes: [] },
  "context": { sessions: [] },
  "datafolder": { folder: "", moved: false },
  "cli": { installed: false, path: "" },
  "drift": { drifted: [] },
  "icons": { icons: [] },
  "served/stats": { served: 0, models: 0 },
  "served/check": { ok: true },
  "library/instr-preview": { text: "" },
  "library/market": { items: [] },
  "library/share/list": { items: [] },
  "library/share/state": { shared: [] },
  "memory/stats": { notes: 0, projects: 0 },
  "memory/semantic": { results: [] },
  "sessions/progress": { sessions: [] },
  "sessions/transcript": { calls: [] },
  "masking/summary": { words: 0, sent: 0 },
  "masking/sent": { values: [] },
  "masking/values": { values: [] },
  "passkeys": { passkeys: [] },
  "partner": { partners: [] },
  "providers/groups": { groups: [] },
  "providers/groups/fold": { folded: [] },
  "provider/list": { providers: [] },
  "provider/keylisted": { keys: [] },
  "catalog/models": { models: [] },
  "model-price/models": { models: [] },
  "egress/check": { ok: true, egress: "" },
  "proxy/check": { ok: true, proxy: "" },
  "served/check/all": { ok: true },
  "remote": { remotes: [] },
  "sync": { state: "off" },
};

/** A path with no curated shape: what its name suggests it wanted. */
function emptyFor(path: string): unknown {
  const last = path.split("/").filter(Boolean).pop() ?? "";
  if (["list", "listings", "saved", "items", "rows", "groups", "accounts", "sessions", "servers", "skills", "values", "results", "updates", "changes", "notices", "quotas", "passkeys", "projects", "plugins", "agents", "frameworks", "models", "tools", "icons"].includes(last)) {
    return { [last]: [] };
  }
  return {};
}

/**
 * Answers a page's read of something this deployment does not keep, in the
 * shape it expects, so the page draws instead of showing an error. A write is
 * answered as done-and-nothing-changed: these pages change a machine, and
 * there is none.
 */
export function compatResponse(path: string, method: string): Response {
  const known = SHAPES[path];
  const body = known ?? (method === "GET" || method === "HEAD" ? emptyFor(path) : { ok: true });
  return json(body, 200, { "x-magpie-uicompat": "1" });
}

/** The paths that have a curated shape, for the coverage harness. */
export function compatPaths(): string[] {
  return Object.keys(SHAPES);
}
