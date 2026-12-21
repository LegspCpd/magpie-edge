/**
 * The function EdgeOne Makers runs: one handler for every path.
 *
 * `cloud-functions/[[default]].ts` is the catch-all route, so `/v1/chat/completions`,
 * `/v1/messages`, `/v1beta/models/gemini-3-flash:streamGenerateContent`, `/api/providers`
 * and every path the web UI asks all land here. Static files win over a
 * function on this platform, so the UI's assets are served by the CDN and
 * everything else comes to the gateway.
 */
import { handle, type AppContext } from "./lib/app.js";
import { BlobStore, type BlobLike } from "./lib/store.js";
import { postgresStore } from "./lib/pgstore.js";
import type { Store } from "./lib/types.js";

interface EdgeOneContext {
  request: Request;
  env?: Record<string, string | undefined>;
  /**
   * A store the harness provides (`edge/scripts/dev.mjs` keeps one on disk, so
   * a local run persists what it is told, as the deployment's own store does).
   */
  store?: Store;
  params?: Record<string, string>;
  clientIp?: string;
  geo?: unknown;
  server?: { region?: string; requestId?: string };
  waitUntil?: (promise: Promise<unknown>) => void;
}

let cachedStore: Store | undefined;

/**
 * The Blob store, made once per instance.
 *
 * `@edgeone/pages-blob` is imported lazily so the function still starts (and
 * still serves `/v1/models`) on a deployment that has no Blob binding.
 */
async function store(env: Record<string, string | undefined>): Promise<Store> {
  if (cachedStore) return cachedStore;
  // A deployment that names a database uses it: the same documents, listed by
  // a prefix, in one table (Neon speaks Postgres over HTTP, which both of this
  // platform's runtimes can reach).
  const database = env["DATABASE_URL"] ?? "";
  if (database) {
    const pg = await postgresStore(database);
    if (pg) {
      cachedStore = pg;
      return pg;
    }
    // A database was named and could not be used: answering from Blob would
    // hide a misconfiguration behind a deployment that looks like it works.
    // The reason says what is wrong without naming the URL, which can carry a
    // password; the platform's logs carry the rest.
    cachedStore = new RefusingStore("the deployment's database is not usable: DATABASE_URL must be a postgres:// or postgresql:// URL");
    return cachedStore;
  }
  try {
    const mod = (await import("@edgeone/pages-blob")) as { getStore?: (name: string) => BlobLike };
    const blob = mod.getStore?.("magpie");
    cachedStore = blob ? new BlobStore(blob) : new MemoryFallback();
  } catch {
    cachedStore = new MemoryFallback();
  }
  return cachedStore;
}

/** A store that refuses every call with the reason the configuration is wrong. */
class RefusingStore implements Store {
  readonly persistent = false;
  constructor(private readonly why: string) {}
  private fail(): never {
    throw new Error(this.why);
  }
  async get(): Promise<unknown> {
    this.fail();
  }
  async put(): Promise<void> {
    this.fail();
  }
  async append(): Promise<void> {
    this.fail();
  }
  async tail(): Promise<unknown[]> {
    this.fail();
  }
  async list(): Promise<string[]> {
    this.fail();
  }
}

class MemoryFallback implements Store {
  /** Nothing here outlives the instance: the gateway refuses writes to it. */
  readonly persistent = false;
  private readonly docs = new Map<string, unknown>();
  async get(name: string) {
    return this.docs.get(name);
  }
  async put(name: string, value: unknown) {
    this.docs.set(name, value);
  }
  async append(name: string, rows: unknown[]) {
    const current = this.docs.get(name);
    this.docs.set(name, [...(Array.isArray(current) ? current : []), ...rows]);
  }
  async tail(name: string, limit: number) {
    const current = this.docs.get(name);
    return (Array.isArray(current) ? current : []).slice(-limit).reverse();
  }
  async list(prefix: string) {
    return [...this.docs.keys()].filter((key) => key.startsWith(prefix)).sort();
  }
}

export async function onRequest(context: EdgeOneContext): Promise<Response> {
  const ctx: AppContext = {
    request: context.request,
    env: context.env ?? {},
    store: context.store ?? (await store(context.env ?? {})),
    // The platform's own "finish this after the reply" hook, when it has one.
    waitUntil: typeof context.waitUntil === "function" ? (promise: Promise<unknown>) => context.waitUntil!(promise) : undefined,
  };
  return handle(ctx);
}

export default onRequest;
