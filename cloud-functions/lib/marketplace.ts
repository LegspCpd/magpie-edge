/**
 * The plugin marketplace: magpie-community's registry, served from here.
 *
 * The original's Discover page reads a registry the app fetches from the
 * community repository (`registry.json`, at most every six hours, with a copy
 * built into the binary for when it cannot). A deployment does the same: a
 * fetch through a mirror, kept for six hours in the store, and a snapshot of
 * the registry built into the function (`lib/registry.json`) for when no mirror
 * answers.
 *
 * What is *listed* is the whole marketplace. What is *served* here is the
 * subset this deployment implements natively — the subscription plugins
 * `lib/vendors/specs.ts` carries — and each listing says which it is.
 */
import snapshot from "./registry.json" with { type: "json" };
import type { Env } from "./types.js";

const CACHE = "marketplace/registry.json";
const CACHE_AT = "marketplace/fetchedAt.json";
const SIX_HOURS = 6 * 60 * 60 * 1000;

/** The mirrors the registry is read through, the community repository first. */
const SOURCES = [
  "https://raw.githubusercontent.com/magpie-community/plugins/main/registry.json",
  "https://fastly.jsdelivr.net/gh/magpie-community/plugins@main/registry.json",
  "https://gcore.jsdelivr.net/gh/magpie-community/plugins@main/registry.json",
];

export interface RegistryEntry {
  package: string;
  name?: string;
  kind?: string;
  community?: boolean;
  icon?: string;
  summary?: Record<string, string> | string;
}

export interface Registry {
  version?: number;
  plugins: RegistryEntry[];
}

/** A listing as the Discover page draws one (`l.d` is its description). */
export interface Listing {
  package: string;
  name: string;
  kind: string;
  note: string;
  /** The description, under the name the page reads it by. */
  d: string;
  /** The vendor's own words per language, which the card draws (`l.summary[lang]`). */
  summary: Record<string, string>;
  /** The version the listing names, empty when it names none. */
  v: string;
  icon?: string;
  community: boolean;
  /** True when this deployment serves it natively. */
  installed: boolean;
  builtin: boolean;
}

const BUILTIN = snapshot as unknown as Registry;

/**
 * The registry, answered at once.
 *
 * A page that waited on three mirrors would draw its skeletons for twenty
 * seconds when none answers, so a read answers the copy this deployment has —
 * the one kept from a previous fetch, else the snapshot built into the build —
 * and a copy over six hours old is refreshed after the reply (`waitUntil`),
 * never before it.
 */
export async function registry(env: Env): Promise<{ registry: Registry; stale: boolean }> {
  const kept = asRegistry(await env.store.get(CACHE).catch(() => undefined));
  const at = await env.store.get(CACHE_AT).catch(() => undefined);
  const fetchedAt = typeof at === "number" ? at : 0;
  const stale = env.now() - fetchedAt > SIX_HOURS;
  if (stale) {
    const refresh = refreshRegistry(env);
    if (env.waitUntil) env.waitUntil(refresh);
    else void refresh;
  }
  return { registry: kept ?? BUILTIN, stale };
}

/** Reads a mirror and keeps what it gives; the mirrors are asked at once. */
export async function refreshRegistry(env: Env): Promise<boolean> {
  const answers = await Promise.allSettled(
    SOURCES.map(async (source) => {
      const res = await env.upstream(source, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(4_000) });
      if (!res.ok) throw new Error(`${res.status}`);
      const body = asRegistry(await res.json());
      if (!body) throw new Error("not a registry");
      return body;
    }),
  );
  for (const answer of answers) {
    if (answer.status !== "fulfilled") continue;
    await env.store.put(CACHE, answer.value).catch(() => undefined);
    await env.store.put(CACHE_AT, env.now()).catch(() => undefined);
    return true;
  }
  return false;
}

function asRegistry(value: unknown): Registry | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record["plugins"])) return undefined;
  return value as Registry;
}

/** The summary in the reader's language, English when it has none. */
export function summaryIn(entry: RegistryEntry, lang: string): string {
  const summary = entry.summary;
  if (typeof summary === "string") return summary;
  if (!summary || typeof summary !== "object") return "";
  const wanted = summary[lang] ?? summary[lang.split("-")[0] ?? "en"] ?? summary["en"];
  return typeof wanted === "string" ? wanted : "";
}

/** Every listing, the ones this deployment serves marked as installed. */
export function listingsOf(registry: Registry, served: ReadonlySet<string>, lang: string): Listing[] {
  return registry.plugins
    .filter((entry) => typeof entry.package === "string" && entry.package.length > 0)
    .map((entry) => ({
      package: entry.package,
      name: entry.name ?? entry.package,
      kind: entry.kind ?? "provider",
      note: summaryIn(entry, lang),
      d: summaryIn(entry, lang),
      summary: typeof entry.summary === "object" && entry.summary !== null ? (entry.summary as Record<string, string>) : { en: String(entry.summary ?? "") },
      v: "",
      icon: entry.icon,
      community: entry.community !== false,
      installed: served.has(entry.package),
      builtin: served.has(entry.package),
    }));
}
