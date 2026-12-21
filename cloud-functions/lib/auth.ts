/**
 * The admin's own login, in front of everything that changes or reveals the
 * deployment.
 *
 * A deployment is on the public internet: without this, anyone who opens the
 * page is the operator. The account is the operator's, from the environment —
 * `MAGPIE_ADMIN_USER` (a username or an email) and `MAGPIE_ADMIN_PASSWORD` —
 * and a session is a signed cookie, not a token in a URL.
 *
 * What is gated: everything under `/api/`, `/mcp` and `/v1/magpie/` — the
 * pages, the machine's synced state, the keys, the prices, the ledger. What is
 * not: the wire APIs an agent calls (`/v1/chat/completions`, `/v1/messages`,
 * `/v1/models`, the Ollama API), which are gated by their own gateway key — an
 * agent has no browser to sign in with.
 *
 * With no password set there is no account, and the admin surface stays closed
 * to everyone: `MAGPIE_ADMIN_TOKEN` remains the only way in, as before.
 */
import { json, readJson } from "./http.js";
import type { Env } from "./types.js";

const COOKIE = "magpie_session";
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;

export interface Account {
  user: string;
  password: string;
}

export function accountOf(env: Env): Account | undefined {
  const user = (env.vars["MAGPIE_ADMIN_USER"] ?? "").trim();
  const password = env.vars["MAGPIE_ADMIN_PASSWORD"] ?? "";
  if (!password) return undefined;
  return { user: user || "admin", password };
}

/** The key that signs a session: its own secret, or one derived from the account. */
async function signingKey(env: Env, account: Account): Promise<CryptoKey> {
  const secret = env.vars["MAGPIE_SESSION_SECRET"] ?? `${account.user}\u0000${account.password}`;
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret) as unknown as BufferSource);
  return crypto.subtle.importKey("raw", bytes as unknown as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

function base64url(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64url(text: string): Uint8Array {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

/** A session token: the user and when it ends, with an HMAC over both. */
export async function signSession(env: Env, account: Account, now: number): Promise<string> {
  const body = JSON.stringify({ u: account.user, exp: now + SESSION_MS });
  const payload = base64url(new TextEncoder().encode(body));
  const key = await signingKey(env, account);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload) as unknown as BufferSource);
  return `${payload}.${base64url(new Uint8Array(mac))}`;
}

export interface Session {
  user: string;
  expiresAt: number;
}

/** The session a cookie carries, when it is this deployment's and not expired. */
export async function readSession(env: Env, token: string, now: number): Promise<Session | undefined> {
  const account = accountOf(env);
  if (!account || !token.includes(".")) return undefined;
  const [payload, mac] = token.split(".");
  if (!payload || !mac) return undefined;
  const key = await signingKey(env, account);
  const ok = await crypto.subtle.verify(
    "HMAC",
    key,
    fromBase64url(mac) as unknown as BufferSource,
    new TextEncoder().encode(payload) as unknown as BufferSource,
  );
  if (!ok) return undefined;
  try {
    const body = JSON.parse(new TextDecoder().decode(fromBase64url(payload))) as { u?: unknown; exp?: unknown };
    if (typeof body.u !== "string" || typeof body.exp !== "number") return undefined;
    if (body.exp <= now) return undefined;
    return { user: body.u, expiresAt: body.exp };
  } catch {
    return undefined;
  }
}

export function cookieOf(req: Request): string {
  const match = new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(req.headers.get("cookie") ?? "");
  return match ? decodeURIComponent(match[1]) : "";
}

/** The session this request carries, when it carries a valid one. */
export async function sessionOf(env: Env, req: Request, now: number): Promise<Session | undefined> {
  return readSession(env, cookieOf(req), now);
}

/** Whether the admin surface needs a login at all: it does when an account exists. */
export function loginRequired(env: Env): boolean {
  return accountOf(env) !== undefined;
}

/** A password check that does not answer faster for a wrong first letter. */
export function sameSecret(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  let diff = left.length ^ right.length;
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  }
  return diff === 0;
}

function cookieHeader(token: string, secure: boolean): string {
  const flags = ["Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${Math.floor(SESSION_MS / 1000)}`];
  if (secure) flags.push("Secure");
  return `${COOKIE}=${encodeURIComponent(token)}; ${flags.join("; ")}`;
}

const ATTEMPTS = "auth/attempts.json";
const MAX_TRIES = 5;
const LOCK_MS = 10 * 60_000;

interface Attempts {
  n: number;
  until: number;
}

/** How many tries a caller has left, and when it may try again. */
async function attemptState(env: Env, who: string, now: number): Promise<Attempts> {
  const raw = await env.store.get(ATTEMPTS).catch(() => undefined);
  const all = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, Attempts>) : {};
  const mine = all[who];
  if (!mine || mine.until <= now) return { n: 0, until: 0 };
  return mine;
}

async function noteAttempt(env: Env, who: string, ok: boolean, now: number): Promise<void> {
  const raw = await env.store.get(ATTEMPTS).catch(() => undefined);
  const all = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, Attempts>) : {};
  if (ok) {
    delete all[who];
  } else {
    const before = all[who] && all[who]!.until > now ? all[who]!.n : 0;
    const n = before + 1;
    all[who] = n >= MAX_TRIES ? { n, until: now + LOCK_MS } : { n, until: now + LOCK_MS };
  }
  // The map is small and per-deployment; a stale entry is dropped on its own
  // next read.
  await env.store.put(ATTEMPTS, all).catch(() => undefined);
}

/** `POST /login`: the form's account check, and the cookie it sets. */
export async function loginRoute(env: Env, req: Request, now: number): Promise<Response> {
  const account = accountOf(env);
  if (!account) return json({ error: "this deployment has no admin account: set MAGPIE_ADMIN_USER and MAGPIE_ADMIN_PASSWORD" }, 503);

  const contentType = req.headers.get("content-type") ?? "";
  let user = "";
  let password = "";
  if (contentType.includes("application/json")) {
    const body = await readJson(req);
    if (!body.ok) return json({ error: body.message }, body.status);
    const input = body.value as { user?: unknown; username?: unknown; email?: unknown; password?: unknown };
    user = String(input.user ?? input.username ?? input.email ?? "");
    password = String(input.password ?? "");
  } else {
    const form = await req.formData().catch(() => undefined);
    user = String(form?.get("user") ?? "");
    password = String(form?.get("password") ?? "");
  }

  // A wrong password is worth a wait: five tries, then ten minutes.
  const who = `${clientOf(req)}|${user.trim().toLowerCase()}`;
  const tried = await attemptState(env, who, now);
  if (tried.n >= MAX_TRIES && tried.until > now) {
    const minutes = Math.ceil((tried.until - now) / 60_000);
    return json({ error: `too many tries: wait ${minutes} minute${minutes === 1 ? "" : "s"}` }, 429);
  }

  const ok = sameSecret(user.trim().toLowerCase(), account.user.toLowerCase()) && sameSecret(password, account.password);
  await noteAttempt(env, who, ok, now);
  if (!ok) {
    // One answer for a wrong user and a wrong password: which one was wrong is
    // not a stranger's business.
    return json({ error: "wrong user or password" }, 401);
  }

  const token = await signSession(env, account, now);
  const secure = new URL(req.url).protocol === "https:";
  return json({ user: account.user, expiresAt: now + SESSION_MS }, 200, { "set-cookie": cookieHeader(token, secure) });
}

/** The caller's address, as the platform reports it: the login is throttled by it. */
function clientOf(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "this";
}

/** `POST /logout` (and `GET`, from a link): the cookie goes, and nothing else changes. */
export function logoutRoute(req: Request): Response {
  const secure = new URL(req.url).protocol === "https:";
  const cleared = `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`;
  if (req.method === "GET") {
    // A browser that followed a link wants the form back, not JSON.
    return new Response(null, { status: 303, headers: { location: "/login", "set-cookie": cleared, "cache-control": "no-store" } });
  }
  return json({ ok: true }, 200, { "set-cookie": cleared });
}

/** `GET /api/session`: whether this browser is signed in. */
export async function sessionRoute(env: Env, req: Request, now: number): Promise<Response> {
  const session = await sessionOf(env, req, now);
  return json({ signedIn: session !== undefined, user: session?.user ?? "", expiresAt: session?.expiresAt ?? 0, loginRequired: loginRequired(env) });
}
