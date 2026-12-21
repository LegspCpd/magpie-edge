/**
 * What routing saved: the card at the foot of the sidebar, and the panel over
 * the Routing groups page.
 *
 * The original asks the gateway for this (`/api/groups/saved`): every call the
 * groups took, what it cost, and what the same calls would have cost on the
 * priciest member alone. A deployment answers from its own ledger and its own
 * price table — the calls are here, and so are the models' rates.
 */
import { costOf, priceOf, priciestKnown, type Price } from "./pricing.js";
import { recentRows } from "./usage.js";
import { loadCatalog } from "./config.js";
import type { Env, Provider } from "./types.js";

export interface SavedAnswer {
  /** What the calls cost. */
  cost: number;
  /** What they would have cost on the priciest model this deployment serves. */
  alone: number;
  calls: number;
  /** Calls whose model has no rate here: not counted either way. */
  unpriced: number;
  days: { date: string; saved: number }[];
}

const DAY = 24 * 60 * 60 * 1000;

/** The days a period covers, and the moment from which a call counts. */
function since(period: string, now: number): number {
  if (period === "today") {
    const start = new Date(now);
    start.setUTCHours(0, 0, 0, 0);
    return start.getTime();
  }
  if (period === "7d") return now - 7 * DAY;
  if (period === "30d") return now - 30 * DAY;
  return 0;
}

/** The most expensive rate a served model has, which is what "alone" means. */
function priciest(providers: Provider[]): Price {
  // Nothing served here is no rate at all: the table's dearest is the ceiling
  // a call is measured against.
  let best: Price = priciestKnown();
  let score = 0;
  for (const provider of providers) {
    if (!provider.enabled) continue;
    for (const model of provider.models) {
      const price = priceOf({ provider, model: model.id });
      const weight = price.input + price.output;
      if (weight > score) {
        score = weight;
        best = price;
      }
    }
  }
  return best;
}

export async function savedRoute(env: Env, period: string): Promise<Response> {
  const catalog = await loadCatalog(env);
  const from = since(period, env.now());
  const rows = (await recentRows(env, 5000)).filter((row) => (row.at ?? 0) >= from && (row.status ?? 0) < 400);
  const providers = new Map(catalog.providers.map((provider) => [provider.id, provider]));
  const top = priciest(catalog.providers);

  let cost = 0;
  let alone = 0;
  let unpriced = 0;
  const byDay = new Map<string, number>();
  for (const row of rows) {
    const provider = providers.get(row.provider);
    const usage = { input: row.inTokens ?? 0, output: row.outTokens ?? 0, cacheRead: row.cacheReadTokens ?? 0 };
    const price = priceOf({ provider: provider ?? ({ id: row.provider } as Provider), model: row.model });
    if (price.input === 0 && price.output === 0) {
      unpriced += 1;
      continue;
    }
    const paid = costOf(price, usage);
    const full = costOf(top, usage);
    cost += paid;
    alone += full;
    const day = new Date(row.at ?? 0).toISOString().slice(0, 10);
    byDay.set(day, (byDay.get(day) ?? 0) + (full - paid));
  }

  const answer: SavedAnswer = {
    cost,
    alone,
    calls: rows.length,
    unpriced,
    days: [...byDay].map(([date, saved]) => ({ date, saved })).sort((a, b) => a.date.localeCompare(b.date)),
  };
  return new Response(JSON.stringify(answer), {
    status: 200,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}
