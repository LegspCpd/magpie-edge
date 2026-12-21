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
import { keyID, keysFromEnv, storedKeys } from "./keys.js";
import { listAccounts, providersOfAccounts } from "./vendors/accounts.js";
import { providersOfPlugins, providersOfSubscriptions, type PluginCredentials } from "./pluginproviders.js";
import { presetByID, providerFromPreset } from "./presets.js";
import type { Env, GatewayKey, Group, Provider, ProviderKey, RoutingMode } from "./types.js";

export interface Catalog {
  providers: Provider[];
  groups: Group[];
  /** Every key the gateway accepts: the environment's and the store's. */
  keys: GatewayKey[];
  /**
   * The keys and groups the store holds. A write changes these alone: what
   * comes from MAGPIE_KEYS or MAGPIE_GROUPS is the operator's environment, and
   * copying it into the store would keep it alive after the variable is removed.
   */
  storedKeys?: GatewayKey[];
  storedGroups?: Group[];
  /** The provider ids that came from an imported account. */
  accountProviders?: string[];
  /**
   * The provider ids that are the marketplace's subscription plugins: cards
   * this build draws, off until the operator pastes an endpoint. They hold no
   * credential of anyone's, so a write may fill one in.
   */
  subscriptionProviders?: string[];
  /** The vendor plugins the operator switched off. */
  pluginsOff?: Record<string, boolean>;
  /** False when settings.json could not be read: the map above says nothing. */
  pluginsOffKnown?: boolean;
  /** The providers the store holds: the only ones a write may change. */
  storedProviders?: Provider[];
  /**
   * A document could not be read: what is here is the environment's, which is
   * not the whole configuration. A write while this is set would drop the
   * document's entries, so it is refused (the code standards' "a failed read
   * means unknown").
   */
  unknown?: boolean;
}

export async function loadCatalog(env: Env): Promise<Catalog> {
  const [storedProviders, storedGroups, storedKeysDoc] = await Promise.allSettled([
    env.store.get("providers.json"),
    env.store.get("groups.json"),
    env.store.get("keys.json"),
  ]);
  const unknown = [storedProviders, storedGroups, storedKeysDoc].some((read) => read.status === "rejected");
  const doc = (read: PromiseSettledResult<unknown>): unknown =>
    read.status === "fulfilled" ? read.value : undefined;

  // The environment is the floor and the store is the ceiling: a provider the
  // user saved from the UI must survive the next load, even when the same id
  // came from MAGPIE_PROVIDERS.
  // A vendor account the operator imported (the marketplace plugins' port)
  // is a provider of its own: above the environment, below the store, so a
  // provider the user saved from the UI keeps winning over its account.
  const accounts = await listAccounts(env.store);
  // A vendor plugin the operator switched off stops serving, even though its
  // imported sign-in is still there. A settings file that cannot be read is
  // unknown, never "nothing is off": every account is held back until it is.
  let off: Record<string, boolean> = {};
  let settingsKnown = true;
  // The marketplace's subscription plugins the operator gave an endpoint:
  // they are providers of this deployment's own, beside the native ones.
  let pluginCredentials: PluginCredentials = {};
  try {
    const settingsDoc = (await env.store.get("settings.json")) as Record<string, unknown> | undefined;
    off = (settingsDoc?.["pluginsOff"] ?? {}) as Record<string, boolean>;
    const held = settingsDoc?.["pluginProviders"];
    pluginCredentials = held && typeof held === "object" && !Array.isArray(held) ? (held as PluginCredentials) : {};
  } catch {
    settingsKnown = false;
  }
  const live = settingsKnown ? accounts.filter((account) => off[account.vendor] !== true) : [];
  const removed = await env.store.get("providers.deleted.json").catch(() => undefined);
  const gone = new Set(Array.isArray(removed) ? removed.filter((id): id is string => typeof id === "string") : []);
  const fromStore = providersFromStore(doc(storedProviders));
  // The marketplace's subscription plugins: a card each, on where the
  // operator pasted an endpoint, off and waiting where not.
  const subscriptions = await providersOfSubscriptions(env, pluginCredentials).catch(() => [] as Provider[]);
  void providersOfPlugins;
  const merged = mergeProviders(
    mergeProviders(
      mergeProviders(providersFromEnv(env.vars["MAGPIE_PROVIDERS"]), subscriptions),
      providersOfAccounts(live),
    ),
    fromStore,
  ).filter((provider) => !gone.has(provider.id));
  // The page's order is a list of ids, not a copy of the providers: a copy
  // would freeze the environment's and the accounts' keys into the store.
  const order = await env.store.get("providers.order.json").catch(() => undefined);
  const providers = orderProviders(merged, order);
  // A group the operator deleted is gone even when MAGPIE_GROUPS still names
  // it: the tombstone is the store's, and the environment cannot undo it.
  const removedGroups = await env.store.get("groups.deleted.json").catch(() => undefined);
  const tombstones = new Set(Array.isArray(removedGroups) ? removedGroups.filter((id): id is string => typeof id === "string") : []);
  const groups = mergeGroups(groupsFromEnv(env.vars["MAGPIE_GROUPS"]), groupsFromStore(doc(storedGroups))).filter(
    (group) => !tombstones.has(group.id),
  );
  const fromStoreKeys = storedKeys(doc(storedKeysDoc));
  // An issued key stops being one when its hour is up.
  const liveStoreKeys = fromStoreKeys.filter((key) => key.expiresAt === undefined || key.expiresAt > env.now());
  const keys = mergeKeys(keysFromEnv(env.vars["MAGPIE_KEYS"]), liveStoreKeys);
  return {
    providers,
    groups,
    keys,
    storedKeys: liveStoreKeys,
    storedGroups: groupsFromStore(doc(storedGroups)),
    storedProviders: fromStore,
    accountProviders: providersOfAccounts(live).map((provider) => provider.id),
    subscriptionProviders: subscriptions.map((provider) => provider.id),
    pluginsOff: off,
    pluginsOffKnown: settingsKnown,
    unknown,
  };
}

/** The keys a stored provider lists: `keys` (strings or objects), else its one key. */
function keysOf(provider: Partial<Provider>): ProviderKey[] {
  const raw = Array.isArray(provider.keys) ? provider.keys : [];
  const out: ProviderKey[] = [];
  for (const entry of raw) {
    if (typeof entry === "string" && entry) out.push({ id: keyIdOf(entry), key: entry });
    else if (entry && typeof entry === "object" && typeof (entry as ProviderKey).key === "string" && (entry as ProviderKey).key) {
      const key = entry as ProviderKey;
      // The id is always the hash of the value: a document written with an
      // older id scheme converges here rather than keeping a rest under an id
      // nothing else uses.
      out.push({ id: keyIdOf(key.key), key: key.key, name: key.name });
    }
  }
  if (out.length === 0 && typeof provider.key === "string" && provider.key) out.push({ id: keyIdOf(provider.key), key: provider.key });
  return out;
}

/**
 * A key's id: the same one `keys.ts` gives a gateway key, so a provider key's
 * rest, its attempt row and the page all name it the same way.
 */
export function keyIdOf(key: string): string {
  return keyID(key);
}

function orderProviders(providers: Provider[], order: unknown): Provider[] {
  if (!Array.isArray(order)) return providers;
  const ids = order.filter((id): id is string => typeof id === "string");
  const byID = new Map(providers.map((provider) => [provider.id, provider]));
  const out: Provider[] = [];
  for (const id of ids) {
    const provider = byID.get(id);
    if (provider) {
      out.push(provider);
      byID.delete(id);
    }
  }
  for (const provider of providers) if (byID.has(provider.id)) out.push(provider);
  return out;
}

function mergeProviders(base: Provider[], over: Provider[]): Provider[] {
  const out = [...base];
  for (const provider of over) {
    const index = out.findIndex((p) => p.id === provider.id);
    if (index >= 0) out[index] = provider;
    else out.push(provider);
  }
  return out;
}

function mergeGroups(base: Group[], over: Group[]): Group[] {
  const out = [...base];
  for (const group of over) {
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
      key: provider.key ?? keysOf(provider)[0]?.key,
      keys: keysOf(provider),
      auth: provider.auth ?? preset?.auth,
      headers: provider.headers,
      models: Array.isArray(provider.models)
        ? provider.models.map((model) => (typeof model === "string" ? { id: model } : model))
        : (preset?.models ?? []).map((model) => ({ id: model })),
      enabled: provider.enabled !== false,
      restingUntil: provider.restingUntil,
      // A relay that only answers streams says so in the store.
      ...(provider.streamOnly === true ? { streamOnly: true } : {}),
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
    // `id=base|key|model,model`: the models a vendor the catalogue does not
    // know serves, since nothing else can name them.
    const piped = rest.includes("|");
    const parts = piped ? rest.split("|") : [];
    // Without a pipe the whole of it is the key, as it always was.
    const maybeBase = piped ? (parts[0] ?? "") : "";
    const maybeKey = piped ? (parts[1] ?? "") : rest;
    const named = (piped ? (parts[2] ?? "") : "").split(",").map((model) => model.trim()).filter((model) => model.length > 0);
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
        models: named.map((model) => ({ id: model })),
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
    // `id=members|routing|stays`: the last two are optional.
    const [members, routing, stays] = rest.split("|", 3);
    out.push({
      id,
      members: (members ?? "")
        .split(",")
        .map((member) => member.trim())
        .filter((member) => member.length > 0),
      routing: normaliseRouting(routing as RoutingMode | undefined),
      stays: stays === "session" || stays === "turn" || stays === "off" ? stays : "auto",
    });
  }
  return out;
}

/**
 * The keys the gateway accepts: the environment's, with a stored key of the
 * same token replacing it — the stored one carries what the page set (a limit,
 * an admin switch), and the environment cannot.
 */
function mergeKeys(base: GatewayKey[], over: GatewayKey[]): GatewayKey[] {
  const out = [...base];
  for (const key of over) {
    const index = out.findIndex((existing) => existing.token === key.token);
    if (index >= 0) out[index] = key;
    else out.push(key);
  }
  return out;
}

function normaliseRouting(mode: string | undefined): RoutingMode {
  const known: RoutingMode[] = ["order", "rotate", "usage", "weight", "smart", "cheap", "fast"];
  const wanted = (mode ?? "").trim() as RoutingMode;
  return known.includes(wanted) ? wanted : "order";
}
