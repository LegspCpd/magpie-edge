/**
 * The pages a plugin draws, and the pieces of the Gateway page behind them.
 *
 * `pluginpages.js` reads `plugin-pages` and draws a tab per entry: `key`, a
 * title, and — when the page sits where a built-in page was — `replaces`.
 * The Gateway, Routing and Usage pages are drawn by the official UI's own
 * scripts (`internal/gui/assets/plugins/<name>/`), which this deployment
 * serves with the rest of the assets, so the entries point at them and no
 * frame is needed.
 */
import { json } from "./http.js";
import type { Env, UsageRecord } from "./types.js";

export interface PageEntry {
  key: string;
  title: string;
  replaces?: string;
}

/** The pages this deployment draws itself, in the order the sidebar keeps. */
export const PAGES: readonly PageEntry[] = [
  { key: "gateway", title: "Gateway", replaces: "gateway" },
  { key: "routing", title: "Routing", replaces: "routing" },
  { key: "usage", title: "Usage", replaces: "usage" },
];

export function pluginPagesRoute(): Response {
  return json(PAGES);
}

/**
 * `gateway/call?id=`: one of the recent calls, as the Gateway page's card
 * draws it. The row comes from the ledger; what it does not hold (bodies,
 * attempts' headers) is left out rather than made up.
 */
export async function gatewayCallRoute(env: Env, url: URL, recent: (limit: number) => Promise<UsageRecord[]>): Promise<Response> {
  void env;
  const id = url.searchParams.get("id") ?? "";
  if (!id) return json({ error: "no call named" }, 400);
  const rows = await recent(200);
  const row = rows.find((entry) => String(entry.id) === id || String(entry.at) === id);
  if (!row) return json({ error: `no recent call ${id}` }, 404);
  return json({
    call: {
      id: row.id,
      at: row.at,
      agent: row.agent,
      provider: row.provider,
      model: row.model,
      status: row.status,
      millis: row.millis,
      inTokens: row.inTokens,
      outTokens: row.outTokens,
      attempts: row.attempts ?? [],
      // Bodies are not kept by this deployment (Settings' Show request
      // content has nothing to keep them in without a disk).
      prompt: "",
      reply: "",
    },
  });
}
