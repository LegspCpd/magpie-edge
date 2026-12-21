/**
 * Where the gateway keeps its state, on a platform with no disk.
 *
 * EdgeOne's Blob store is the one that works in Cloud Functions (`KV` is
 * Edge Functions only, and this backend runs on Node). Every document here
 * is small JSON; the usage ledger is the one that grows, and it is capped
 * and chunked because an append is a read-modify-write on an eventually
 * consistent store.
 */
import type { Store } from "./types.js";

export interface BlobLike {
  get(key: string): Promise<BlobGetResult>;
  set(key: string, value: string | Uint8Array | ArrayBuffer): Promise<void>;
  list?(options?: { prefix?: string; consistency?: string }): Promise<{ blobs?: { key?: string; name?: string }[] }>;
}

/** What `@edgeone/pages-blob` hands back; both shapes are read. */
export type BlobGetResult =
  | { data: string | Uint8Array | ArrayBuffer | null }
  | string
  | Uint8Array
  | ArrayBuffer
  | null
  | undefined;

function bytesOf(result: BlobGetResult): string | undefined {
  if (result === null || result === undefined) return undefined;
  if (typeof result === "string") return result;
  if (result instanceof Uint8Array) return new TextDecoder().decode(result);
  if (result instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(result));
  if (typeof result === "object" && "data" in result) return bytesOf(result.data);
  return undefined;
}

/** A store over EdgeOne Makers Blob: `getStore("magpie")` behind an injected handle. */
export class BlobStore implements Store {
  constructor(private readonly blob: BlobLike) {}

  async get(name: string): Promise<unknown | undefined> {
    const text = bytesOf(await this.blob.get(name));
    if (text === undefined || text.length === 0) return undefined;
    try {
      return JSON.parse(text);
    } catch {
      // An unreadable document is unknown, not empty: the caller decides.
      throw new Error(`store: ${name} is not JSON`);
    }
  }

  async put(name: string, value: unknown): Promise<void> {
    await this.blob.set(name, JSON.stringify(value));
  }

  async append(name: string, rows: unknown[]): Promise<void> {
    if (rows.length === 0) return;
    const current = await this.rows(name);
    const next = [...current, ...rows].slice(-TAIL_CAP);
    await this.put(name, next);
  }

  async tail(name: string, limit: number): Promise<unknown[]> {
    const current = await this.rows(name);
    return current.slice(-limit).reverse();
  }

  async list(prefix: string): Promise<string[]> {
    if (!this.blob.list) return [];
    const answer = await this.blob.list({ prefix, consistency: "strong" });
    const blobs = answer?.blobs ?? [];
    return blobs.map((blob) => blob.key ?? blob.name ?? "").filter((key) => key.length > 0);
  }

  private async rows(name: string): Promise<unknown[]> {
    try {
      const value = await this.get(name);
      return Array.isArray(value) ? value : [];
    } catch {
      return [];
    }
  }
}

export const TAIL_CAP = 5000;

/** A store in memory: tests, and a deployment with no blob binding yet. */
export class MemoryStore implements Store {
  private readonly docs = new Map<string, unknown>();

  async get(name: string): Promise<unknown | undefined> {
    return this.docs.get(name);
  }

  async put(name: string, value: unknown): Promise<void> {
    this.docs.set(name, structuredClone(value));
  }

  async append(name: string, rows: unknown[]): Promise<void> {
    const current = this.docs.get(name);
    const list = Array.isArray(current) ? current : [];
    this.docs.set(name, structuredClone([...list, ...rows].slice(-TAIL_CAP)));
  }

  async tail(name: string, limit: number): Promise<unknown[]> {
    const current = this.docs.get(name);
    const list = Array.isArray(current) ? current : [];
    return list.slice(-limit).reverse();
  }

  async list(prefix: string): Promise<string[]> {
    return [...this.docs.keys()].filter((key) => key.startsWith(prefix)).sort();
  }
}
