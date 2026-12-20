/**
 * The ledger: one row per request, for `GET /v1/magpie/usage` and the Usage
 * page.
 *
 * The Go gateway keeps it in sharded binary files under the cache directory.
 * A function has no disk and its Blob store is eventually consistent, so a row
 * is written under its own key — two requests finishing at once cannot erase
 * each other — and a small index names the newest rows for the reads.
 */
import type { Env, UsageRecord } from "./types.ts";

const INDEX = "usage/index.json";
const ROW = "usage/row/";
const INDEX_CAP = 500;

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
    // The row first: if the index write is lost, the row is still there.
    await env.store.put(`${ROW}${record.id}.json`, record);
    const index = await indexIds(env);
    const next = [...index, record.id].slice(-INDEX_CAP);
    await env.store.put(INDEX, next);
  } catch {
    // A ledger that cannot be written must not fail the request it describes.
  }
}

async function indexIds(env: Env): Promise<string[]> {
  const raw = await env.store.get(INDEX).catch(() => undefined);
  return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string") : [];
}

/** The newest rows, newest first. */
export async function recentRows(env: Env, limit = 200): Promise<UsageRecord[]> {
  const ids = (await indexIds(env)).slice(-limit).reverse();
  const rows = await Promise.allSettled(ids.map((id) => env.store.get(`${ROW}${id}.json`)));
  const out: UsageRecord[] = [];
  for (const result of rows) {
    if (result.status !== "fulfilled") continue;
    const row = result.value;
    if (row && typeof row === "object") out.push(row as UsageRecord);
  }
  return out;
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
  return `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
