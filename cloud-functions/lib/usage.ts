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

/**
 * A row lives under the day it happened: `usage/d<yyyymmdd>/row/<id>.json`.
 *
 * One prefix for every row would make a read list the whole ledger; a day's
 * prefix is small, and the reads walk back from today until they have enough.
 */
const DAYS = "usage/days/";
const LEGACY = "usage/row/";
const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10).replace(/-/g, "");
const ROW_OF = (at: number): string => `usage/d${dayOf(at)}/row/`;

export interface UsageSummary {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  failures: number;
  byModel: Record<string, { requests: number; inputTokens: number; outputTokens: number }>;
  byProvider: Record<string, { requests: number; inputTokens: number; outputTokens: number }>;
}

/** The moment the operator cleared the ledger: rows older than it are gone. */
export async function clearedAt(env: Env): Promise<number> {
  const raw = await env.store.get("usage/cleared.json").catch(() => undefined);
  const at = Number((raw as { at?: unknown } | undefined)?.at ?? 0);
  return Number.isFinite(at) ? at : 0;
}

export async function clearLedger(env: Env, now: number): Promise<void> {
  // Rows are one document each, so a clear is a mark rather than a sweep: an
  // older row is not listed again, and it is dropped when the store culls it.
  await env.store.put("usage/cleared.json", { at: now });
}

export async function recordUsage(env: Env, record: UsageRecord): Promise<void> {
  try {
    // One document per request, named after its time: nothing to coordinate, so
    // two requests finishing at once cannot lose each other's row.
    await env.store.put(`${ROW_OF(record.at)}${record.id}.json`, record);
    // The day it happened, so a read knows which days to look at without
    // walking every one of them.
    await env.store.put(`${DAYS}${dayOf(record.at)}.json`, { at: record.at });
  } catch {
    // A ledger that cannot be written must not fail the request it describes.
  }
}

/** The newest rows, newest first. A row's id starts with its time, so the names sort by it. */
export async function recentRows(env: Env, limit = 200): Promise<UsageRecord[]> {
  const since = await clearedAt(env);
  const wanted = Math.max(1, limit);
  const out: UsageRecord[] = [];

  // The days that hold rows, newest first: a read looks at those and nothing
  // else, however long the ledger's history is.
  const days = (await env.store.list(DAYS).catch(() => [] as string[]))
    .map((key) => key.slice(DAYS.length).replace(/\.json$/, ""))
    .filter((day) => /^\d{8}$/.test(day))
    .sort()
    .reverse();

  const takeKeys = async (keys: string[]): Promise<void> => {
    // Only the rows this read still needs: the newest of them, since the keys
    // sort oldest first.
    const needed = keys.slice(-(wanted - out.length)).reverse();
    const rows = await Promise.allSettled(needed.map((key) => env.store.get(key)));
    for (const result of rows) {
      if (result.status !== "fulfilled") continue;
      const row = result.value;
      if (!row || typeof row !== "object") continue;
      if ((row as { deleted?: boolean }).deleted) continue;
      if (since > 0 && ((row as UsageRecord).at ?? 0) <= since) continue;
      out.push(row as UsageRecord);
      if (out.length >= wanted) return;
    }
  };

  for (const day of days) {
    const keys = (await env.store.list(`usage/d${day}/row/`).catch(() => [] as string[])).sort();
    await takeKeys(keys);
    if (out.length >= wanted) return out;
  }

  // Rows written before the days were marked (the first layout) are still
  // read: one listing of the old prefix, and no more after that.
  if (out.length === 0) {
    const keys = (await env.store.list(LEGACY).catch(() => [] as string[])).sort();
    await takeKeys(keys);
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
