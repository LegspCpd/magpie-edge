/**
 * The Gateway page's keys: `caller-keys` in `internal/gui/assets/plugins/gateway/keys.js`.
 *
 * The page draws a key's name, whether it is off, its model list, what it has
 * used and what it may use, and creates keys with `add-key`. The rest of the
 * page's switches (accounts, MCP, library, memory, quotas, redaction, routing,
 * sessions, tiers, concurrency, aliases) belong to a magpie that runs on a
 * machine; they answer that this deployment does not serve them rather than
 * drawing a switch that would do nothing.
 */
import { json, readJson } from "./http.js";
import { keyID } from "./keys.js";
import type { Env, GatewayKey } from "./types.js";

export interface KeysPool {
  /** Every key the gateway accepts. */
  keys: GatewayKey[];
  /** The keys the store holds: the only ones a write may change. */
  storedKeys?: GatewayKey[];
}

function stored(pool: KeysPool): GatewayKey[] {
  return [...(pool.storedKeys ?? [])];
}

/** The refusal for a key that comes from MAGPIE_KEYS: the environment owns it. */
function envOwned(id: string): Response {
  return json({ error: `key ${id} comes from MAGPIE_KEYS: change or remove it there, in the project's environment variables` }, 409);
}

const NOT_SERVED =
  "this switch belongs to a magpie running on a machine (accounts, the library, sessions, MCP and quotas are read there), so this deployment does not serve it";

/** One key as the page draws it. */
export function keyJSON(key: GatewayKey): Record<string, unknown> {
  return {
    id: key.id,
    name: key.name ?? "",
    off: key.enabled === false,
    admin: key.admin === true,
    models: key.models ?? [],
    used: key.used ?? 0,
    // What it may use in a window (tokens, dollars, hours), and what it has.
    budget: key.budget
      ? { tokens: key.budget.tokens ?? 0, cost: key.budget.cost ?? 0, windowHours: Math.round((key.budget.windowMs ?? 86_400_000) / 3_600_000) }
      : { tokens: 0, cost: 0, windowHours: 24 },
    // A limit is requests here, not dollars: this deployment keeps no price
    // ledger per key, and saying a dollar figure would be a guess.
    limit: key.maxRequests ?? 0,
    spend: 0,
    usedAll: 0,
    readOnly: false,
    browser: false,
    lan: false,
    library: false,
    accounts: false,
    mcp: false,
    memory: false,
    redact: false,
    routing: "",
    kinds: [],
    serviceTier: "",
    maxConcurrency: 0,
    maxSessions: 0,
    noQueue: false,
    moreLimits: false,
    quotas: [],
  };
}

export function keysJSON(keys: GatewayKey[]): Record<string, unknown> {
  return {
    keys: keys.map(keyJSON),
    // Nothing here pools subscription accounts or groups per account.
    accountNames: {},
    accountGroups: {},
    usageHidden: false,
  };
}

export async function keysRoute(env: Env, pool: KeysPool): Promise<Response> {
  void env;
  return json(keysJSON(pool.keys));
}

export async function keyAction(
  action: string,
  req: Request,
  env: Env,
  pool: KeysPool,
  isAdmin: boolean,
): Promise<Response> {
  if (!isAdmin) return json({ error: "only an admin token may change gateway keys" }, 403);
  const body = await readJson(req);
  if (!body.ok) return json({ error: body.message }, body.status);
  const input = body.value as Record<string, unknown>;
  const id = typeof input.id === "string" ? input.id : "";
  let keys = stored(pool);
  const isEnvOnly = (wanted: string): boolean => !keys.some((key) => key.id === wanted) && pool.keys.some((key) => key.id === wanted);

  switch (action) {
    case "add-key": {
      const name = typeof input.name === "string" ? input.name.trim() : "";
      const secret = typeof input.secret === "string" && input.secret.length > 0 ? input.secret : `magpie-${randomToken()}`;
      if (pool.keys.some((key) => key.token === secret)) return json({ error: "a key with that secret is already there" }, 400);
      const key: GatewayKey = {
        id: keyID(secret),
        token: secret,
        name,
        enabled: true,
        used: 0,
        createdAt: env.now(),
        admin: input.admin === true,
      };
      keys.push(key);
      await env.store.put("keys.json", keys);
      // The secret is shown once, by copy-key; the list carries the id.
      return json({ ...keysJSON(withEnvironment(keys, pool)), created: { id: key.id, secret: key.token } });
    }
    case "copy-key": {
      const key = pool.keys.find((entry) => entry.id === id);
      if (!key) return json({ error: `no key ${id}` }, 404);
      return json({ secret: key.token });
    }
    case "rename-key": {
      if (isEnvOnly(id)) return envOwned(id);
      const key = keys.find((entry) => entry.id === id);
      if (!key) return json({ error: `no key ${id}` }, 404);
      key.name = typeof input.name === "string" ? input.name.trim() : key.name;
      await env.store.put("keys.json", keys);
      return json(keysJSON(withEnvironment(keys, pool)));
    }
    case "limit-key": {
      if (isEnvOnly(id)) return envOwned(id);
      const key = keys.find((entry) => entry.id === id);
      if (!key) return json({ error: `no key ${id}` }, 404);
      const limit = Number(input.limit ?? 0);
      key.maxRequests = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : undefined;
      await env.store.put("keys.json", keys);
      return json(keysJSON(withEnvironment(keys, pool)));
    }
    case "budget-key": {
      if (isEnvOnly(id)) return envOwned(id);
      const key = keys.find((entry) => entry.id === id);
      if (!key) return json({ error: `no key ${id}` }, 404);
      const tokens = Number(input.tokens ?? 0);
      const cost = Number(input.cost ?? 0);
      const hours = Number(input.windowHours ?? 24);
      const budget: { tokens?: number; cost?: number; windowMs?: number } = {};
      if (Number.isFinite(tokens) && tokens > 0) budget.tokens = Math.floor(tokens);
      if (Number.isFinite(cost) && cost > 0) budget.cost = cost;
      if (Number.isFinite(hours) && hours > 0) budget.windowMs = Math.floor(hours) * 3_600_000;
      key.budget = Object.keys(budget).length > 0 ? budget : undefined;
      await env.store.put("keys.json", keys);
      return json(keysJSON(withEnvironment(keys, pool)));
    }
    case "reset-limit-key": {
      if (isEnvOnly(id)) return envOwned(id);
      const key = keys.find((entry) => entry.id === id);
      if (!key) return json({ error: `no key ${id}` }, 404);
      key.used = 0;
      await env.store.put("keys.json", keys);
      return json(keysJSON(withEnvironment(keys, pool)));
    }
    case "models-key": {
      if (isEnvOnly(id)) return envOwned(id);
      const key = keys.find((entry) => entry.id === id);
      if (!key) return json({ error: `no key ${id}` }, 404);
      key.models = Array.isArray(input.models) ? input.models.filter((m): m is string => typeof m === "string") : [];
      await env.store.put("keys.json", keys);
      return json(keysJSON(withEnvironment(keys, pool)));
    }
    case "admin-key": {
      if (isEnvOnly(id)) return envOwned(id);
      const key = keys.find((entry) => entry.id === id);
      if (!key) return json({ error: `no key ${id}` }, 404);
      key.admin = input.admin === true;
      await env.store.put("keys.json", keys);
      return json(keysJSON(withEnvironment(keys, pool)));
    }
    case "move-key": {
      // The page moves a key up or down the list; the order is the array's.
      if (isEnvOnly(id)) return envOwned(id);
      const from = keys.findIndex((entry) => entry.id === id);
      const to = Number(input.to);
      if (from < 0 || !Number.isFinite(to)) return json(keysJSON(keys));
      const [moved] = keys.splice(from, 1);
      keys.splice(Math.max(0, Math.min(keys.length, Math.floor(to))), 0, moved);
      await env.store.put("keys.json", keys);
      return json(keysJSON(withEnvironment(keys, pool)));
    }
    case "off-key": {
      if (isEnvOnly(id)) return envOwned(id);
      const key = keys.find((entry) => entry.id === id);
      if (!key) return json({ error: `no key ${id}` }, 404);
      key.enabled = input.off !== true;
      await env.store.put("keys.json", keys);
      return json(keysJSON(withEnvironment(keys, pool)));
    }
    case "delete-key": {
      if (isEnvOnly(id)) return envOwned(id);
      const next = keys.filter((entry) => entry.id !== id);
      if (next.length === keys.length) return json({ error: `no key ${id}` }, 404);
      await env.store.put("keys.json", next);
      // The list the page takes is the whole one, environment keys included.
      return json(keysJSON([...next, ...pool.keys.filter((key) => !next.some((stored) => stored.id === key.id) && key.id !== id)]));
    }
    default:
      return json({ error: `${action}: ${NOT_SERVED}` }, 501);
  }
}

/** `GET /api/caller-keys/models`: what a key may be limited to. */
export async function keyModelsRoute(pool: { keys: GatewayKey[] }, providers: { id: string; models: { id: string }[] }[], groups: { id: string }[]): Promise<Response> {
  void pool;
  const models: Record<string, unknown>[] = [];
  for (const provider of providers) {
    for (const model of provider.models) {
      models.push({ id: `${provider.id}/${model.id}`, name: model.id, provider: provider.id });
    }
  }
  return json({
    models,
    accounts: [],
    groups: groups.map((group) => ({ id: `group/${group.id}`, name: group.id })),
    providers: providers.map((provider) => provider.id),
  });
}

/** The stored keys, then the environment's that the store does not hold. */
function withEnvironment(keys: GatewayKey[], pool: KeysPool): GatewayKey[] {
  return [...keys, ...pool.keys.filter((key) => !keys.some((entry) => entry.id === key.id))];
}

function randomToken(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
