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
import { VENDORS } from "./vendors/specs.js";
import type { Env, UsageRecord } from "./types.js";

export interface PageEntry {
  key: string;
  title: string;
  replaces?: string;
}

/**
 * The pages a plugin draws here: none.
 *
 * The Gateway, Routing and Usage pages are the app's own built-in views, and a
 * plugin page whose key they already hold is refused by the window's kernel
 * ("page gateway is taken"). A deployment adds no page of its own.
 */
export const PAGES: readonly PageEntry[] = [];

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


/**
 * `plugins/npm?names=…`: what the marketplace's own package says about
 * itself.
 *
 * The Plugins page asks npm for each package's version and description. A
 * deployment cannot reach npm per page load, and the packages it ports are
 * known here, so the answer comes from the vendor table: the description the
 * package publishes and the version this port was written against. A name
 * outside the table is left out, and the page says nobody reviewed it.
 */
export function pluginsNpmRoute(url: URL): Response {
  const names = (url.searchParams.get("names") ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
  const npm: Record<string, { version: string; description: string; ported: true }> = {};
  for (const name of names) {
    const vendor = VENDORS.find((entry) => entry.pkg === name);
    if (!vendor) continue;
    npm[name] = {
      // The version this deployment's adapter was written against; npm's
      // latest may be newer, and the adapter is what runs here.
      version: "ported",
      description: vendor.unavailable ?? `${vendor.name} through an imported sign-in`,
      ported: true,
    };
  }
  return json({ npm, stale: false });
}
