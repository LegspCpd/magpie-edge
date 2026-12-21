/**
 * Short-lived gateway keys, issued by the admin.
 *
 * magpie issues a key for a short while (`internal/gateway/issue_keys.go`): a
 * client that cannot be given a lasting key — a CI job, a machine someone is
 * lending — gets one that stops working on its own. The admin (a signed-in
 * session or the operator's token) asks for one here; a plain gateway key
 * cannot issue another, or a leaked key would renew itself.
 *
 * The issued key is a stored key with an expiry, so everything that reads keys
 * (the gateway, the pages, the budget) sees it like any other.
 */
import { json, readJson } from "./http.js";
import { keyID } from "./keys.js";
import type { Caller } from "./gateway.js";
import type { Env, GatewayKey } from "./types.js";

const MAX_HOURS = 24 * 90;

/** Keys with an `expiresAt` that has passed are not keys any more. */
export function liveKeys(keys: GatewayKey[], now: number): GatewayKey[] {
  return keys.filter((key) => key.expiresAt === undefined || key.expiresAt > now);
}

export interface Issued {
  id: string;
  token: string;
  expiresAt: number;
  name: string;
}

function randomToken(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function issueKeyRoute(env: Env, req: Request, caller: Caller, stored: GatewayKey[], admin: boolean): Promise<Response> {
  if (!admin) return json({ error: "only an admin may issue a key: a gateway key cannot make another" }, 403);
  void caller;

  if (req.method === "GET") {
    const now = env.now();
    return json({
      keys: stored
        .filter((key) => key.expiresAt !== undefined)
        .map((key) => ({
          id: key.id,
          name: key.name ?? "",
          models: key.models ?? [],
          expiresAt: key.expiresAt ?? 0,
          expired: (key.expiresAt ?? 0) <= now,
        })),
    });
  }

  const body = await readJson(req);
  if (!body.ok) return json({ error: body.message }, body.status);
  const input = body.value as { name?: unknown; models?: unknown; hours?: unknown; maxRequests?: unknown };
  const hours = Number(input.hours ?? 24);
  if (!Number.isFinite(hours) || hours <= 0 || hours > MAX_HOURS) {
    return json({ error: `hours must be between 1 and ${MAX_HOURS}` }, 400);
  }
  const token = `magpie-${randomToken()}`;
  const key: GatewayKey = {
    id: keyID(token),
    token,
    name: typeof input.name === "string" ? input.name : "issued",
    enabled: true,
    used: 0,
    createdAt: env.now(),
    expiresAt: env.now() + Math.round(hours) * 3_600_000,
    models: Array.isArray(input.models) ? input.models.filter((model): model is string => typeof model === "string") : undefined,
    maxRequests: typeof input.maxRequests === "number" && input.maxRequests > 0 ? Math.floor(input.maxRequests) : undefined,
  };
  await env.store.put("keys.json", [...stored, key]);
  const issued: Issued = { id: key.id, token, expiresAt: key.expiresAt!, name: key.name ?? "" };
  return json({ key: issued });
}

/** `DELETE /v1/magpie/keys/<id>`: take one back before it expires. */
export async function revokeKeyRoute(env: Env, id: string, stored: GatewayKey[], admin: boolean): Promise<Response> {
  if (!admin) return json({ error: "only an admin may revoke a key" }, 403);
  const next = stored.filter((key) => key.id !== id);
  if (next.length === stored.length) return json({ error: `no key ${id}` }, 404);
  await env.store.put("keys.json", next);
  return json({ ok: true, revoked: id });
}
