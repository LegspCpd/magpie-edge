/**
 * The store over Postgres (Neon), for a deployment that wants its state in a
 * database rather than in Blob.
 *
 * Neon speaks Postgres over HTTP (`@neondatabase/serverless`), which works in
 * both of EdgeOne's runtimes where a raw TCP socket does not: no pool, no
 * connection to lose between invocations, one statement per call.
 *
 * The shape is the one `Store` already has — a document by name, a listing by
 * prefix — so everything above it (providers, groups, keys, settings, the
 * ledger, memory, conversations) is unchanged. `list` is a `LIKE 'prefix%'`,
 * and `append`/`tail` are a document, because a store's interface carries both.
 */
import type { Store } from "./types.js";

/** The one statement this store needs of a client. */
export interface SqlRunner {
  (strings: TemplateStringsArray, ...values: unknown[]): Promise<Record<string, unknown>[]>;
}

/** Creates the table once per instance; a no-op when it is already there. */
async function ensure(sql: SqlRunner): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS magpie_docs (
      name text PRIMARY KEY,
      value jsonb NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `;
}

export class PostgresStore implements Store {
  readonly persistent = true;
  private ready: Promise<void> | undefined;

  constructor(private readonly sql: SqlRunner) {}

  private async init(): Promise<void> {
    if (!this.ready) this.ready = ensure(this.sql).catch((e) => {
      // A create that failed is retried next time; it never wedges the store.
      this.ready = undefined;
      throw e;
    });
    return this.ready;
  }

  async get(name: string): Promise<unknown | undefined> {
    await this.init();
    const rows = await this.sql`SELECT value FROM magpie_docs WHERE name = ${name} LIMIT 1`;
    const row = rows[0];
    if (!row) return undefined;
    const value = row["value"];
    if (typeof value === "string") {
      try {
        return JSON.parse(value) as unknown;
      } catch {
        throw new Error(`store: ${name} is not JSON`);
      }
    }
    return value;
  }

  async put(name: string, value: unknown): Promise<void> {
    await this.init();
    await this.sql`
      INSERT INTO magpie_docs (name, value, updated_at) VALUES (${name}, ${JSON.stringify(value)}::jsonb, now())
      ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
    `;
  }

  async append(name: string, rows: unknown[]): Promise<void> {
    if (rows.length === 0) return;
    const current = await this.get(name);
    const list = Array.isArray(current) ? current : [];
    await this.put(name, [...list, ...rows].slice(-5000));
  }

  async tail(name: string, limit: number): Promise<unknown[]> {
    const current = await this.get(name);
    const list = Array.isArray(current) ? current : [];
    return list.slice(-limit).reverse();
  }

  async list(prefix: string): Promise<string[]> {
    await this.init();
    const rows = await this.sql`SELECT name FROM magpie_docs WHERE name LIKE ${`${prefix}%`} ORDER BY name`;
    return rows.map((row) => String(row["name"] ?? "")).filter((name) => name.length > 0);
  }
}

/**
 * The store a deployment's `DATABASE_URL` asks for: Postgres when it is set,
 * nothing when it is not (the caller falls back to Blob).
 */
export async function postgresStore(url: string): Promise<PostgresStore | undefined> {
  if (!url.startsWith("postgres")) return undefined;
  try {
    const mod = (await import("@neondatabase/serverless")) as { neon: (url: string) => unknown };
    const run = mod.neon(url) as SqlRunner;
    return new PostgresStore(run);
  } catch {
    return undefined;
  }
}
