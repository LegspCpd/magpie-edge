/**
 * A ledger row as the gateway writes one: the row under its day, and the day
 * marked so a read knows to look at it.
 */
import type { MemoryStore } from "../../cloud-functions/lib/store.js";

const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10).replace(/-/g, "");

export async function seedRow(store: MemoryStore, row: { id: string; at: number } & Record<string, unknown>): Promise<void> {
  const day = dayOf(row.at);
  await store.put(`usage/d${day}/row/${row.id}.json`, row);
  await store.put(`usage/days/${day}.json`, { at: row.at });
}
