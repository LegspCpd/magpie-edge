/**
 * The ledger: one row per request, for `GET /v1/magpie/usage` and the Usage
 * page. The Go gateway keeps it in sharded binary files under the cache
 * directory; a function has no disk, so rows go to the Blob store, capped.
 */
import type { Env, UsageRecord } from "./types.js";

const LEDGER = "usage/records.json";
const CAP = 2000;

export interface UsageSummary {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  failures: number;
  byModel: Record<string, { requests: number; inputTokens: number; outputTokens: number }>;
  byProvider: Record<string, { requests: number; inputTokens: number; outputTokens: number }>;
}

export async function recordUsage(env: Env, record: UsageRecord): Promise<void> {
  try {
    const rows = await recentRows(env);
    const next = [...rows, record].slice(-CAP);
    await env.store.put(LEDGER, next);
  } catch {
    // A ledger that cannot be written must not fail the request it describes.
  }
}

export async function recentRows(env: Env): Promise<UsageRecord[]> {
  const raw = await env.store.get(LEDGER).catch(() => undefined);
  return Array.isArray(raw) ? (raw as UsageRecord[]) : [];
}

export function summarise(rows: UsageRecord[]): UsageSummary {
  const summary: UsageSummary = {
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    failures: 0,
    byModel: {},
    byProvider: {},
  };
  for (const row of rows) {
    summary.requests += 1;
    summary.inputTokens += row.inTokens ?? 0;
    summary.outputTokens += row.outTokens ?? 0;
    summary.cacheReadTokens += row.cacheReadTokens ?? 0;
    if (row.status >= 400) summary.failures += 1;
    const model = (summary.byModel[row.model] ??= { requests: 0, inputTokens: 0, outputTokens: 0 });
    model.requests += 1;
    model.inputTokens += row.inTokens ?? 0;
    model.outputTokens += row.outTokens ?? 0;
    const provider = (summary.byProvider[row.provider] ??= { requests: 0, inputTokens: 0, outputTokens: 0 });
    provider.requests += 1;
    provider.inputTokens += row.inTokens ?? 0;
    provider.outputTokens += row.outTokens ?? 0;
  }
  return summary;
}

export function newRecordId(now: number): string {
  return `${now.toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}
