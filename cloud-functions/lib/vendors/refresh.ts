/**
 * Keeping an imported sign-in alive.
 *
 * Each marketplace package renews its vendor's token itself, in the process
 * that holds the sign-in. Two of those renewals are plain HTTP against the
 * vendor's own token endpoint and are ported here; the rest read a local CLI's
 * store or need a browser, and say so rather than pretending — a token that
 * expires is imported again.
 */
import type { Account } from "./contract.js";
import type { Env } from "../types.js";

const SOON = 5 * 60_000;

export interface Refreshed {
  account: Account;
  /** A new sign-in was written and should be saved. */
  changed: boolean;
  /** Why it could not be renewed, when it could not. */
  error?: string;
}

/** Factory's WorkOS client id, from the plugin that signs in through it. */
const FACTORY_CLIENT_ID = "client_01HNM792M5G5G1A2THWPXKFMXB";

export function needsRefresh(account: Account, now: number): boolean {
  if (!account.expiresAt) return false;
  return account.expiresAt - now < SOON;
}

export async function refreshAccount(account: Account, env: Env): Promise<Refreshed> {
  const now = env.now();
  if (!needsRefresh(account, now)) return { account, changed: false };
  if (!account.refreshToken) {
    return { account, changed: false, error: `${account.vendor}: the sign-in expired and no refresh token was imported; import it again` };
  }

  switch (account.vendor) {
    case "factory":
      return refreshFactory(account, env);
    case "kiro":
      return refreshKiro(account, env);
    default:
      return {
        account,
        changed: false,
        error: `${account.vendor}: renewing a sign-in is not ported for this vendor yet; import it again`,
      };
  }
}

/** WorkOS trades a refresh token for a new pair, as Factory's own client does. */
async function refreshFactory(account: Account, env: Env): Promise<Refreshed> {
  const form = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: account.refreshToken ?? "",
    client_id: FACTORY_CLIENT_ID,
  });
  if (account.extra?.["org"]) form.set("organization_id", account.extra["org"]);

  try {
    const res = await env.upstream("https://api.workos.com/user_management/authenticate", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: form.toString(),
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const key = typeof body.access_token === "string" ? body.access_token : "";
    if (!res.ok || !key) {
      const why = typeof body.error === "string" ? body.error : `${res.status}`;
      return { account, changed: false, error: `factory: the refresh was refused (${why})` };
    }
    const next: Account = {
      ...account,
      key,
      refreshToken: typeof body.refresh_token === "string" ? body.refresh_token : account.refreshToken,
      expiresAt: lifetime(body, env.now()),
    };
    return { account: next, changed: true };
  } catch (e) {
    return { account, changed: false, error: `factory: ${(e as Error).message}` };
  }
}

/** Kiro's Builder-ID (IDC) refresh: AWS SSO OIDC's own token endpoint. */
async function refreshKiro(account: Account, env: Env): Promise<Refreshed> {
  const region = account.extra?.["region"] ?? "us-east-1";
  const clientId = account.extra?.["clientId"];
  const clientSecret = account.extra?.["clientSecret"];
  if (!clientId || !clientSecret) {
    return {
      account,
      changed: false,
      error: "kiro: this sign-in renews with its device registration (client id and secret), which were not imported",
    };
  }
  try {
    const res = await env.upstream(`https://oidc.${region}.amazonaws.com/token`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        clientId,
        clientSecret,
        refreshToken: account.refreshToken,
        grantType: "refresh_token",
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const key = typeof body.accessToken === "string" ? body.accessToken : "";
    if (!res.ok || !key) {
      const why = typeof body.error === "string" ? body.error : `${res.status}`;
      return { account, changed: false, error: `kiro: the refresh was refused (${why})` };
    }
    const expiresIn = typeof body.expiresIn === "number" ? body.expiresIn : 3600;
    const next: Account = {
      ...account,
      key,
      refreshToken: typeof body.refreshToken === "string" ? body.refreshToken : account.refreshToken,
      expiresAt: env.now() + expiresIn * 1000,
    };
    return { account: next, changed: true };
  } catch (e) {
    return { account, changed: false, error: `kiro: ${(e as Error).message}` };
  }
}

function lifetime(body: Record<string, unknown>, now: number): number | undefined {
  const seconds = body.expires_in;
  if (typeof seconds === "number" && Number.isFinite(seconds)) return now + seconds * 1000;
  return undefined;
}
