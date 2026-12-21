/**
 * The Usage page's reads this deployment can answer from its own ledger.
 *
 * The page (`plugins/usage/page.js`) reads a heatmap of the last year, a
 * model's price, the rows behind its table and the switches around them. The
 * rows themselves come from the ledger written by `usage.ts`; the rest of the
 * page — allowances, sessions, context, archives — reads a machine.
 */
import { json, readJson } from "./http.js";
import { priceOf, costOf } from "./pricing.js";
import type { Env, UsageRecord } from "./types.js";

export interface Ledger {
  recent(limit: number): Promise<UsageRecord[]>;
}

export async function heatmapRoute(ledger: Ledger, url: URL, own: Record<string, { input: number; output: number; cacheRead?: number }> = {}): Promise<Response> {
  const rows = await ledger.recent(2000);
  const days = new Map<string, { date: string; calls: number; tokens: number; cost: number }>();
  for (const row of rows) {
    const date = new Date(row.at).toISOString().slice(0, 10);
    const day = days.get(date) ?? { date, calls: 0, tokens: 0, cost: 0 };
    day.calls += 1;
    day.tokens += (row.inTokens ?? 0) + (row.outTokens ?? 0);
    const rate = own[row.model] ?? own[`${row.provider}/${row.model}`];
    day.cost += costOf(rate ?? priceOf({ provider: { id: row.provider } as never, model: row.model }), {
      input: row.inTokens,
      output: row.outTokens,
      cacheRead: row.cacheReadTokens,
    });
    days.set(date, day);
  }
  const sorted = [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
  const from = sorted[0]?.date ?? new Date().toISOString().slice(0, 10);
  const to = sorted[sorted.length - 1]?.date ?? from;
  void url;
  return json({ from, to, days: sorted });
}

/** `model-price?model=` and `POST model-price`: what a model costs, and the operator's own rate. */
export async function modelPriceRoute(env: Env, req: Request, url: URL, isAdmin = false): Promise<Response> {
  const stored = ((await env.store.get("prices.json").catch(() => undefined)) as Record<string, { input: number; output: number; cacheRead?: number }> | undefined) ?? {};

  if (req.method === "POST") {
    if (!isAdmin) return json({ error: "only an admin token may set a price" }, 403);
    const body = await readJson(req);
    if (!body.ok) return json({ error: body.message }, body.status);
    const input = body.value as { model?: unknown; like?: unknown; price?: Record<string, unknown> };
    const model = typeof input.model === "string" ? input.model : "";
    if (!model) return json({ error: "a price needs a model" }, 400);
    const price = input.price && typeof input.price === "object" ? input.price : undefined;
    if (!price) {
      delete stored[model];
      await env.store.put("prices.json", stored);
      return json({ model, price: null });
    }
    const rate = {
      input: rateOf(price["input"]),
      output: rateOf(price["output"]),
      cacheRead: rateOf(price["cacheRead"]),
    };
    if (rate.input < 0 || rate.output < 0 || rate.cacheRead < 0) {
      return json({ error: "a rate cannot be negative" }, 400);
    }
    stored[model] = rate;
    await env.store.put("prices.json", stored);
    return json({ model, price: rate });
  }

  const asked = url.searchParams.get("model") ?? "";
  if (!asked) return json({ prices: stored });
  const own = stored[asked];
  if (own) return json({ model: asked, price: own });
  const providerID = asked.includes("/") ? asked.slice(0, asked.indexOf("/")) : "";
  const model = asked.includes("/") ? asked.slice(asked.indexOf("/") + 1) : asked;
  return json({
    model: asked,
    price: priceOf({ provider: { id: providerID } as never, model }),
    // The table this comes from, said so the page can show where it was read.
    source: "built-in",
  });
}

/** A rate from the body: a finite, non-negative number, 0 when it is not a number. */
function rateOf(value: unknown): number {
  const rate = Number(value);
  return Number.isFinite(rate) ? rate : 0;
}

/** The Usage page's switches: cleared history, an empty deleted list, the order, the caps. */
export async function usageAction(action: string, req: Request, env: Env, isAdmin: boolean): Promise<Response> {
  switch (action) {
    case "clear": {
      if (!isAdmin) return json({ error: "only an admin token may clear the ledger" }, 403);
      await env.store.put("usage/index.json", []);
      return json({ ok: true });
    }
    case "arrange":
      return json({ ok: true });
    case "deleted":
      return json({ rows: [] });
    case "deleted/into":
      return json({ ok: true });
    case "spendcaps":
      return json({ caps: {}, rows: [] });
    case "recap": {
      const body = await readJson(req).catch(() => ({ ok: false } as const));
      void body;
      return json({ year: new Date().getUTCFullYear(), months: [], totals: { calls: 0, tokens: 0, cost: 0 } });
    }
    default:
      return json(
        { error: `${action}: this needs a magpie running on a machine (its sessions, its accounts, or its archives), so this deployment does not serve it` },
        501,
      );
  }
}
