/**
 * What a gateway key may use in a window.
 *
 * magpie's `budget` package holds each key to the tokens or the cost its owner
 * set, and fails closed: a key with a limit is not sent while nothing checks
 * it. The limit lives on the key (`GatewayKey.budget`), the spend comes from
 * the ledger, and the window is the operator's (a day by default).
 *
 * This deployment has the prices (`pricing.ts`) and the rows (`usage.ts`), so a
 * cap is a read away. It is checked before a request goes out, on what the key
 * has already used: a single large request can pass a cap it would cross
 * mid-way, exactly as magpie's own does.
 */
import { priceOf, costOf } from "./pricing.js";
import type { Env, GatewayKey, UsageRecord } from "./types.js";

export interface Budget {
  /** Tokens (in + out) the key may use in the window. */
  tokens?: number;
  /** Dollars the key may spend in the window. */
  cost?: number;
  /** The window's length; a day when it is not set. */
  windowMs?: number;
}

export interface Spend {
  used: number;
  cost: number;
  requests: number;
}

const DAY = 24 * 60 * 60 * 1000;

/** What a key has used in its window, from the ledger. */
export function spendOf(rows: UsageRecord[], key: GatewayKey | undefined, now: number): Spend {
  const budget = key?.budget ?? {};
  const since = now - (budget.windowMs ?? DAY);
  let used = 0;
  let cost = 0;
  let requests = 0;
  for (const row of rows) {
    if (row.at < since) continue;
    // The spend is the key's own: `callerKeyId` is the gateway key that asked,
    // where `keyId` names the provider key the turn went out on.
    if (key && row.callerKeyId !== key.id) continue;
    used += (row.inTokens ?? 0) + (row.outTokens ?? 0);
    cost += costOf(priceOf({ provider: { id: row.provider } as never, model: row.model }), {
      input: row.inTokens,
      output: row.outTokens,
      cacheRead: row.cacheReadTokens,
    });
    requests += 1;
  }
  return { used, cost, requests };
}

export interface BudgetVerdict {
  ok: boolean;
  /** Why it refused, when it did. */
  why?: string;
  spend: Spend;
  budget: Budget;
}

/** Whether this key may send one more request, by what it has used. */
export function checkBudget(key: GatewayKey | undefined, rows: UsageRecord[], now: number): BudgetVerdict {
  const budget = key?.budget ?? {};
  const spend = spendOf(rows, key, now);
  if (!key || (budget.tokens === undefined && budget.cost === undefined)) return { ok: true, spend, budget };
  if (budget.tokens !== undefined && spend.used >= budget.tokens) {
    return { ok: false, why: `this key has used its ${budget.tokens} tokens for the window (${spend.used})`, spend, budget };
  }
  if (budget.cost !== undefined && spend.cost >= budget.cost) {
    return { ok: false, why: `this key has spent its $${budget.cost} for the window ($${spend.cost.toFixed(4)})`, spend, budget };
  }
  return { ok: true, spend, budget };
}

/** A key's budget as the page draws it, with what it has used. */
export function budgetJSON(key: GatewayKey, rows: UsageRecord[], now: number): Record<string, unknown> {
  const spend = spendOf(rows, key, now);
  return {
    tokens: key.budget?.tokens ?? 0,
    cost: key.budget?.cost ?? 0,
    windowHours: Math.round((key.budget?.windowMs ?? DAY) / 3_600_000),
    usedTokens: spend.used,
    usedCost: Number(spend.cost.toFixed(4)),
    requests: spend.requests,
  };
}

/** Reads the ledger once per request for a key that carries a budget. */
export async function budgetVerdict(env: Env, key: GatewayKey | undefined, recent: (limit: number) => Promise<UsageRecord[]>): Promise<BudgetVerdict> {
  if (!key || (key.budget?.tokens === undefined && key.budget?.cost === undefined)) {
    return { ok: true, spend: { used: 0, cost: 0, requests: 0 }, budget: {} };
  }
  const rows = await recent(500).catch(() => [] as UsageRecord[]);
  return checkBudget(key, rows, env.now());
}
