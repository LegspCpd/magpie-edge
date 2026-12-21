/**
 * Who is calling, and with what.
 *
 * magpie gives every agent a token — `magpie` on its own, `magpie-<agent>`
 * for one agent (`TokenFor`) — and on a serverless deployment the gateway is
 * on the public internet, so a key is required unless the operator says
 * otherwise. Keys come from `MAGPIE_KEYS` (`token`, `token:name:agent`, …)
 * or from `keys.json` in the store, and `MAGPIE_ALLOW_ANONYMOUS=1` lets the
 * bare token through for a gateway the operator keeps private.
 */
import type { GatewayKey } from "./types.js";

export interface Caller {
  token: string;
  agent: string;
  key?: GatewayKey;
  /** True when no key list is configured and the deployment allows anonymous calls. */
  anonymous: boolean;
  /** True when the caller presented `MAGPIE_ADMIN_TOKEN`. */
  admin?: boolean;
}

export interface KeyCheck {
  ok: boolean;
  status?: number;
  message?: string;
  caller?: Caller;
}

const PLAIN_TOKEN = "magpie";

/**
 * A key's id: a hash of its token.
 *
 * The page draws an id per key and the API takes one back, so it has to be
 * stable and it must not be the secret: a token shorter than twelve characters
 * used to have its whole self shown as the id of the key.
 */
export function keyID(token: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < token.length; i += 1) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  let hash2 = 0x84222325;
  for (let i = token.length - 1; i >= 0; i -= 1) {
    hash2 ^= token.charCodeAt(i);
    hash2 = Math.imul(hash2, 0x01000193) >>> 0;
  }
  return `k_${hash.toString(16).padStart(8, "0")}${hash2.toString(16).padStart(8, "0")}`;
}

export function tokenOf(req: Request): string {
  const auth = req.headers.get("authorization") ?? "";
  const bearer = /^Bearer\s+(.+)$/i.exec(auth)?.[1]?.trim();
  if (bearer) return bearer;
  const xApiKey = req.headers.get("x-api-key")?.trim();
  if (xApiKey) return xApiKey;
  const goog = req.headers.get("x-goog-api-key")?.trim();
  if (goog) return goog;
  const url = new URL(req.url);
  const query = url.searchParams.get("key");
  if (query) return query.trim();
  // The served UI cannot send a header (its `api()` sets only Content-Type),
  // so /boot.js?key=… exchanges a key for this cookie.
  const cookie = /(?:^|;\s*)magpie_key=([^;]+)/.exec(req.headers.get("cookie") ?? "");
  if (cookie) return decodeURIComponent(cookie[1]);
  return "";
}

/** `magpie-claude` is Claude Code's; the bare token names whoever its User-Agent does. */
export function agentOf(token: string, req: Request): string {
  if (token.startsWith(`${PLAIN_TOKEN}-`)) {
    const rest = token.slice(PLAIN_TOKEN.length + 1);
    // "magpie-3f2a…" is a random key, not an agent: ids are letters and dashes.
    return /^[a-z][a-z0-9-]*$/i.test(rest) ? rest : "";
  }
  const ua = (req.headers.get("user-agent") ?? "").toLowerCase();
  if (ua.includes("claude")) return "claude";
  if (ua.includes("codex")) return "codex";
  if (ua.includes("gemini")) return "gemini";
  if (ua.includes("cursor")) return "cursor";
  if (ua.includes("opencode")) return "opencode";
  return "";
}

export function keysFromEnv(raw: string | undefined): GatewayKey[] {
  if (!raw) return [];
  const keys: GatewayKey[] = [];
  for (const entry of raw.split(",")) {
    const [token, name, agent] = entry.split(":").map((part) => part.trim());
    if (!token) continue;
    keys.push({
      id: keyID(token),
      token,
      name,
      agent,
      enabled: true,
    });
  }
  return keys;
}

export function storedKeys(value: unknown): GatewayKey[] {
  if (!Array.isArray(value)) return [];
  const keys: GatewayKey[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const key = raw as Partial<GatewayKey>;
    if (typeof key.token !== "string" || key.token.length === 0) continue;
    keys.push({
      id: key.id ?? keyID(key.token),
      token: key.token,
      name: key.name,
      agent: key.agent,
      enabled: key.enabled !== false,
      models: Array.isArray(key.models) ? key.models : undefined,
      maxRpm: typeof key.maxRpm === "number" ? key.maxRpm : undefined,
      maxRequests: typeof key.maxRequests === "number" ? key.maxRequests : undefined,
      // Undefined when the record carries no flag: a key written before the
      // switch existed is not one the operator switched off.
      admin: typeof key.admin === "boolean" ? key.admin : undefined,
      budget: key.budget && typeof key.budget === "object" ? key.budget : undefined,
      expiresAt: typeof key.expiresAt === "number" ? key.expiresAt : undefined,
      used: typeof key.used === "number" ? key.used : 0,
      createdAt: key.createdAt,
    });
  }
  return keys;
}

export function checkKey(
  req: Request,
  keys: GatewayKey[],
  options: { allowAnonymous: boolean; adminToken?: string },
): KeyCheck {
  const token = tokenOf(req);
  const agent = agentOf(token, req);

  // The operator's own token is a key, whether or not it is in MAGPIE_KEYS.
  if (options.adminToken && token === options.adminToken) {
    return { ok: true, caller: { token, agent: agent || "admin", anonymous: false, admin: true } };
  }

  if (keys.length === 0) {
    if (!options.allowAnonymous) {
      return {
        ok: false,
        status: 401,
        message:
          "no gateway key is configured: set MAGPIE_KEYS=magpie in the project's environment variables, or MAGPIE_ALLOW_ANONYMOUS=1 to serve anyone who reaches this deployment",
      };
    }
    if (token.length === 0) {
      return { ok: false, status: 401, message: "no key: send it as `Authorization: Bearer <key>`" };
    }
    return { ok: true, caller: { token, agent, anonymous: true } };
  }

  if (token.length === 0) {
    return { ok: false, status: 401, message: "no key: send it as `Authorization: Bearer <key>`" };
  }
  const match = keys.find((key) => key.token === token);
  if (!match) return { ok: false, status: 401, message: "that key is not one this gateway knows" };
  if (!match.enabled) return { ok: false, status: 403, message: "that key is switched off" };
  if (match.expiresAt !== undefined && match.expiresAt <= Date.now()) {
    return { ok: false, status: 401, message: `that key expired at ${new Date(match.expiresAt).toISOString()}` };
  }
  if (match.maxRequests && (match.used ?? 0) >= match.maxRequests) {
    return { ok: false, status: 429, message: `that key has used its ${match.maxRequests} requests` };
  }
  return { ok: true, caller: { token, agent: agent || match.agent || "", key: match, anonymous: false, admin: match.admin === true } };
}

/** Whether a key may ask for a model ref; an empty list means every model. */
export function keyAllows(caller: Caller, ref: string): boolean {
  const models = caller.key?.models;
  if (!models || models.length === 0) return true;
  if (models.includes(ref)) return true;
  const model = ref.includes("/") ? ref.slice(ref.indexOf("/") + 1) : ref;
  return models.some((pattern) => {
    if (pattern === ref || pattern === model) return true;
    if (pattern.endsWith("*")) return ref.startsWith(pattern.slice(0, -1)) || model.startsWith(pattern.slice(0, -1));
    return false;
  });
}
