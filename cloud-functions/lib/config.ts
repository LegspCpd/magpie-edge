/**
 * The deployment's configuration: providers, routing groups and keys.
 *
 * Two sources, in this order:
 *
 * 1. `providers.json`, `groups.json` and `keys.json` in the Blob store, which
 *    `POST /api/providers` and `POST /api/keys` write (the same shape magpie
 *    keeps in `~/.config/magpie`);
 * 2. the environment, for a deployment set up by hand: `MAGPIE_PROVIDERS`
 *    (`provider=key` or `provider=base|key`, comma-separated), `MAGPIE_GROUPS`
 *    (`id=member1,member2`), `MAGPIE_KEYS` (`token`, `token:name:agent`).
 */
import { keysFromEnv, storedKeys } from "./keys.js";
import { presetByID, providerFromPreset } from "./presets.js";
import type { Env, GatewayKey, Group, Provider, RoutingMode } from "./types.js";

export interface Catalog {
  providers: Provider[];
  groups: Group[];
  keys: GatewayKey[];
}

export async function loadCatalog(env: Env): Promise<Catalog> {
  const [storedProviders, storedGroups, storedKeysDoc] = await Promise.all([
    env.store.get("providers.json").catch(() => undefined),
    env.store.get("groups.json").catch(() => undefined),
    env.store.get("keys.json").catch(() => undefined),
  ]);

  const providers = mergeProviders(providersFromStore(storedProviders), providersFromEnv(env.vars["MAGPIE_PROVIDERS"]));
  const groups = mergeGroups(groupsFromStore(storedGroups), groupsFromEnv(env.vars["MAGPIE_GROUPS"]));
  const keys = [...storedKeys(storedKeysDoc), ...keysFromEnv(env.vars["MAGPIE_KEYS"])];
  return { providers, groups, keys };
}

function mergeProviders(fromStore: Provider[], fromEnv: Provider[]): Provider[] {
  const out = [...fromStore];
  for (const provider of fromEnv) {
    const index = out.findIndex((p) => p.id === provider.id);
    if (index >= 0) out[index] = provider;
    else out.push(provider);
  }
  return out;
}

function mergeGroups(fromStore: Group[], fromEnv: Group[]): Group[] {
  const out = [...fromStore];
  for (const group of fromEnv) {
    const index = out.findIndex((g) => g.id === group.id);
    if (index >= 0) out[index] = group;
    else out.push(group);
  }
  return out;
}

/** `providers.json`: `[{"id":"deepseek","base":{"chat":"…"},"api":"chat","key":"…","models":[…],"enabled":true}]` */
export function providersFromStore(value: unknown): Provider[] {
  if (!Array.isArray(value)) return [];
  const out: Provider[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const provider = raw as Partial<Provider>;
    const id = typeof provider.id === "string" ? provider.id : "";
    if (!id) continue;
    const preset = presetByID(id);
    const base = (provider.base ?? preset?.base ?? {}) as Provider["base"];
    out.push({
      id,
      name: provider.name ?? preset?.name ?? id,
      base,
      api: provider.api ?? preset?.api ?? "chat",
      key: provider.key,
      auth: provider.auth ?? preset?.auth,
      headers: provider.headers,
      models: Array.isArray(provider.models)
        ? provider.models.map((model) => (typeof model === "string" ? { id: model } : model))
        : (preset?.models ?? []).map((model) => ({ id: model })),
      enabled: provider.enabled !== false,
      restingUntil: provider.restingUntil,
    });
  }
  return out;
}

/** `MAGPIE_PROVIDERS="deepseek=sk-…,moonshot=api.moonshot.cn/v1|sk-…"` */
export function providersFromEnv(raw: string | undefined): Provider[] {
  if (!raw) return [];
  const out: Provider[] = [];
  for (const entry of raw.split(",")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const equals = trimmed.indexOf("=");
    if (equals <= 0) continue;
    const id = trimmed.slice(0, equals).trim();
    const rest = trimmed.slice(equals + 1).trim();
    const preset = presetByID(id);
    const [maybeBase, maybeKey] = rest.includes("|") ? rest.split("|", 2) : ["", rest];
    if (!preset) {
      // Unknown vendor: an OpenAI-compatible base and a key is all we can infer.
      const base = maybeBase.trim().replace(/\/+$/, "");
      out.push({
        id,
        name: id,
        base: base ? { chat: base } : {},
        api: "chat",
        key: maybeKey.trim(),
        auth: "bearer",
        models: [],
        enabled: true,
      });
      continue;
    }
    const base = maybeBase.trim();
    const absolute = base && !base.includes("://") ? `https://${base}` : base;
    out.push(providerFromPreset(preset, maybeKey.trim(), absolute || undefined));
  }
  return out;
}

/** `groups.json`: `[{"id":"opus-anywhere","members":["anthropic/claude-opus-4-9","openrouter/anthropic/claude-sonnet-4.9"],"routing":"smart"}]` */
export function groupsFromStore(value: unknown): Group[] {
  if (!Array.isArray(value)) return [];
  const out: Group[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const group = raw as Partial<Group>;
    if (typeof group.id !== "string" || !Array.isArray(group.members)) continue;
    out.push({
      id: group.id,
      name: group.name,
      members: group.members.filter((member): member is string => typeof member === "string"),
      routing: normaliseRouting(group.routing),
      stays: group.stays ?? "auto",
    });
  }
  return out;
}

/**
 * `MAGPIE_GROUPS="opus-anywhere=anthropic/claude-opus-4-9,openrouter/anthropic/claude-sonnet-4.9|smart"`
 *
 * Groups are separated by `;`, members by `,`.
 */
export function groupsFromEnv(raw: string | undefined): Group[] {
  if (!raw) return [];
  const out: Group[] = [];
  for (const entry of raw.split(";")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const equals = trimmed.indexOf("=");
    if (equals <= 0) continue;
    const id = trimmed.slice(0, equals).trim();
    const rest = trimmed.slice(equals + 1);
    const [members, routing] = rest.includes("|") ? rest.split("|", 2) : [rest, ""];
    out.push({
      id,
      members: members
        .split(",")
        .map((member) => member.trim())
        .filter((member) => member.length > 0),
      routing: normaliseRouting(routing as RoutingMode | undefined),
      stays: "auto",
    });
  }
  return out;
}

function normaliseRouting(mode: string | undefined): RoutingMode {
  const known: RoutingMode[] = ["order", "rotate", "usage", "weight", "smart", "cheap", "fast"];
  const wanted = (mode ?? "").trim() as RoutingMode;
  return known.includes(wanted) ? wanted : "order";
}
