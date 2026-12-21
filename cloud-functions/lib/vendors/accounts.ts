/**
 * Accounts: a vendor's sign-in, imported once and served from the deployment.
 *
 * magpie's own `accounts import` does the same on a machine — reads the file a
 * vendor's CLI wrote and keeps the sign-in in providers.json. Here the account
 * is a document in Blob (`accounts/<vendor>/<id>.json`), and the gateway sees
 * it as a provider with the vendor's base URL and headers.
 */
import { newRecordId } from "../usage.js";
import type { Store, Provider } from "../types.js";
import type { Account, VendorSpec } from "./contract.js";
import { vendorByID, servableVendors } from "./specs.js";
import { needsRefresh, refreshAccount } from "./refresh.js";
import type { Env } from "../types.js";

const PREFIX = "accounts/";

export interface ImportInput {
  vendor: string;
  kind?: Account["kind"];
  key?: string;
  cookie?: string;
  refreshToken?: string;
  label?: string;
  expiresAt?: number;
  extra?: Record<string, string>;
}

export interface ImportResult {
  ok: boolean;
  status?: number;
  error?: string;
  account?: Account;
  vendor?: VendorSpec;
}

export function accountKey(vendor: string, id: string): string {
  return `${PREFIX}${vendor}/${id}.json`;
}

export async function listAccounts(store: Store): Promise<Account[]> {
  // One index document names the accounts: a Blob store lists nothing.
  const index = await store.get(`${PREFIX}index.json`).catch(() => undefined);
  const refs = Array.isArray(index) ? index.filter((ref): ref is string => typeof ref === "string") : [];
  const rows = await Promise.allSettled(refs.map((ref) => store.get(ref)));
  const out: Account[] = [];
  for (const row of rows) {
    if (row.status !== "fulfilled" || !row.value || typeof row.value !== "object") continue;
    out.push(row.value as Account);
  }
  return out;
}

export async function importAccount(store: Store, input: ImportInput, now: number): Promise<ImportResult> {
  const vendor = vendorByID(input.vendor);
  if (!vendor) return { ok: false, status: 404, error: `no vendor plugin is named ${input.vendor}` };
  if (vendor.unavailable) return { ok: false, status: 403, error: vendor.unavailable };

  const kind = input.kind ?? vendor.importKind;
  const credential = kind === "cookie" ? input.cookie : input.key;
  if (!credential) {
    return {
      ok: false,
      status: 400,
      error:
        kind === "cookie"
          ? `${vendor.name} is signed in with a browser cookie: send { "vendor": "${vendor.id}", "cookie": "…" } (${vendor.importFrom})`
          : `${vendor.name} needs a ${kind === "apikey" ? "key" : "token"}: send { "vendor": "${vendor.id}", "key": "…" } (${vendor.importFrom})`,
    };
  }

  const account: Account = {
    id: newRecordId(now).slice(0, 12),
    vendor: vendor.id,
    kind,
    label: input.label ?? vendor.name,
    key: kind === "cookie" ? undefined : credential,
    cookie: kind === "cookie" ? credential : undefined,
    refreshToken: input.refreshToken,
    expiresAt: input.expiresAt,
    extra: input.extra,
    importedAt: now,
  };

  // The index is read before anything is written: a failed read is unknown,
  // and writing from an empty list would drop every other account.
  let refs: string[];
  try {
    const index = await store.get(`${PREFIX}index.json`);
    refs = Array.isArray(index) ? index.filter((ref): ref is string => typeof ref === "string") : [];
  } catch {
    return { ok: false, status: 503, error: "the account list could not be read, so nothing was imported" };
  }

  const ref = accountKey(vendor.id, account.id);
  await store.put(ref, account);
  await store.put(`${PREFIX}index.json`, [...refs.filter((existing) => existing !== ref), ref]);
  return { ok: true, account, vendor };
}

export async function deleteAccount(store: Store, vendorID: string, id: string): Promise<boolean> {
  const ref = accountKey(vendorID, id);
  const index = await store.get(`${PREFIX}index.json`).catch(() => undefined);
  const refs = Array.isArray(index) ? index.filter((value): value is string => typeof value === "string") : [];
  if (!refs.includes(ref)) return false;
  await store.put(`${PREFIX}index.json`, refs.filter((existing) => existing !== ref));
  // The document itself is emptied rather than deleted: a Blob store has no
  // delete in this build's interface, and an empty document is not an account.
  await store.put(ref, { deleted: true, at: Date.now() });
  return true;
}

/** The provider a vendor account gives the gateway. */
export function providerOf(vendor: VendorSpec, account: Account): Provider {
  const headers = vendor.headers?.(account) ?? {};
  if (account.kind === "cookie" && account.cookie) headers["cookie"] = account.cookie;
  return {
    id: vendor.id,
    name: vendor.name,
    base: vendor.base,
    api: vendor.api,
    key: account.key,
    auth: vendor.auth,
    headers,
    models: vendor.models.map((id) => ({ id })),
    enabled: true,
  };
}

/**
 * Renews the accounts that are about to expire, saving what a vendor's token
 * endpoint gave back. An account that could not be renewed is left as it is
 * (it fails at the vendor, which says why) — never dropped.
 */
export async function refreshAccounts(store: Store, env: Env, off: Record<string, boolean> = {}): Promise<{ saved: number; errors: string[] }> {
  const accounts = await listAccounts(store);
  // No sign-in, no read and no write: this runs on every completion.
  if (!accounts.some((account) => needsRefresh(account, env.now()))) return { saved: 0, errors: [] };
  const backoff = await readBackoff(store);
  let touched = false;
  let saved = 0;
  const errors: string[] = [];
  for (const account of accounts) {
    // A vendor the operator switched off is not asked for a token: the switch
    // stops the vendor calls, not only the routing.
    if (off[account.vendor] === true) continue;
    if (!needsRefresh(account, env.now())) continue;
    const key = `${account.vendor}/${account.id}`;
    if ((backoff[key] ?? 0) > env.now()) continue;

    const result = await refreshAccount(account, env);
    if (result.error) {
      errors.push(result.error);
      // A refusal costs a vendor call and up to twenty seconds; the next
      // request must not pay it again.
      backoff[key] = env.now() + 10 * 60_000;
      touched = true;
      continue;
    }
    if (!result.changed) continue;

    // The vendor has already rotated the refresh token: the new pair is
    // written before it is served, and a failed write is said out loud rather
    // than leaving a sign-in the vendor has invalidated.
    let written = false;
    for (let attempt = 0; attempt < 2 && !written; attempt += 1) {
      try {
        await store.put(accountKey(result.account.vendor, result.account.id), result.account);
        written = true;
      } catch {
        written = false;
      }
    }
    if (!written) {
      errors.push(`${account.vendor}: the renewed sign-in could not be saved; import it again`);
      backoff[key] = env.now() + 10 * 60_000;
      touched = true;
      continue;
    }
    if (backoff[key] !== undefined) touched = true;
    delete backoff[key];
    saved += 1;
  }
  if (touched) await writeBackoff(store, backoff);
  return { saved, errors };
}

const BACKOFF = `${PREFIX}backoff.json`;

async function readBackoff(store: Store): Promise<Record<string, number>> {
  const raw = await store.get(BACKOFF).catch(() => undefined);
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, number>) : {};
}

async function writeBackoff(store: Store, backoff: Record<string, number>): Promise<void> {
  await store.put(BACKOFF, backoff).catch(() => undefined);
}

/** Every account, as the providers the gateway routes to. One per vendor: the first account wins. */
export function providersOfAccounts(accounts: Account[]): Provider[] {
  const byVendor = new Map<string, Provider>();
  for (const account of accounts) {
    const vendor = vendorByID(account.vendor);
    if (!vendor || vendor.unavailable) continue;
    if (byVendor.has(vendor.id)) continue;
    byVendor.set(vendor.id, providerOf(vendor, account));
  }
  return [...byVendor.values()];
}

/** An account as the UI lists it: never the credential. */
export function maskedAccount(account: Account): Record<string, unknown> {
  const vendor = vendorByID(account.vendor);
  const secret = account.kind === "cookie" ? account.cookie : account.key;
  return {
    id: account.id,
    vendor: account.vendor,
    name: vendor?.name ?? account.vendor,
    kind: account.kind,
    label: account.label,
    masked: secret ? `${secret.slice(0, 4)}…${secret.slice(-2)}` : "",
    expiresAt: account.expiresAt,
    importedAt: account.importedAt,
  };
}

/** What `/api/plugins` says about each vendor plugin. */
export function vendorPlugins(off: Record<string, boolean> = {}): Record<string, unknown>[] {
  return servableVendors().map((vendor) => ({
    id: vendor.id,
    name: vendor.name,
    sub: `${vendor.name} through an imported sign-in (${vendor.pkg})`,
    kind: "provider",
    pkg: vendor.pkg,
    api: vendor.api,
    models: vendor.models,
    import: { kind: vendor.importKind, from: vendor.importFrom },
    off: off[vendor.id] === true,
    unavailable: vendor.unavailable,
  }));
}
