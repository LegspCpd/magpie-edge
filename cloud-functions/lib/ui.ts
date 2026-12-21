/**
 * The pages the official web UI asks for, as a serverless gateway can answer
 * them.
 *
 * The Go app writes these under `internal/gui` (`api.go`'s `state`,
 * `providers.go`'s provider cards, `settings.go`'s settingsJSON). The field
 * names are the UI's contract, so they are mirrored here, one endpoint at a
 * time, and `edge/ui-coverage.json` records which of the UI's own requests
 * this deployment answers.
 */
import { json, readJson } from "./http.js";
import type { GatewayKey, Group, Provider, Store } from "./types.js";
import type { Settings } from "./settings.js";
import { defaultSettings, saveSettings, settingsFromEnv } from "./settings.js";
import { PRESETS } from "./presets.js";
import { agentEntries, agentModelOf } from "./agentpack.js";

export interface Catalog {
  providers: Provider[];
  groups: Group[];
  keys: GatewayKey[];
  /** The provider ids that came from an imported sign-in. */
  accountProviders?: string[];
}

/** `GET /api/state` — what the page reads before it draws anything. */
export async function stateRoute(env: { store: Store; vars: Record<string, string | undefined> }, catalog: Catalog, host: string): Promise<Response> {
  const settings = await loadSettings(env);
  const served = catalog.providers.filter((p) => p.enabled).reduce((sum, p) => sum + p.models.length, 0);
  // The marketplace's agents, each with the model it is told to use here: the
  // half of an agent plugin a deployment can do is the choosing, and the
  // pointing (the address and the model line it copies into itself).
  const known = await agentEntries(env as never);
  const models = catalog.providers.filter((p) => p.enabled).flatMap((provider) => provider.models.map((model) => `${provider.id}/${model.id}`));
  const agents = known.map((agent) => {
    const chosen = agentModelOf(settings as unknown as Record<string, unknown>, agent.id);
    return {
      id: agent.id,
      name: agent.name,
      package: agent.package,
      env: agent.env,
      path: "",
      note: "",
      cliMissing: true,
      cliRuns: {},
      models: { listed: 0, files: [] },
      fields: [
        {
          key: "model",
          label: "Model",
          value: chosen || "magpie",
          options: [{ value: "magpie", label: "magpie" }, ...models.map((ref) => ({ value: ref, ref, label: ref }))],
        },
      ],
    };
  });
  return json({
    agents,
    clients: [],
    profiles: [],
    catalog: served > 0 ? "server" : "",
    settings: settingsForUI(settings),
    jsRoutings: [],
    fx: { rate: 0, at: 0, from: "" },
    served,
    gateway: host,
    // The app's own fields about a gateway on a machine: none here, and the
    // page reads `gatewayOther.running` the moment it is not null.
    gatewayOther: null,
    gatewayHeld: null,
    // The marketplace's agents are listed now, and the sessions, library and
    // artifacts pages are served from the ledger and the store: this is not a
    // gateway with nothing beside it.
    gatewayMode: false,
    fetching: false,
    configBlocked: "",
    cliBehind: "",
    recovered: [],
    keptToAgent: [],
    unlisted: [],
    gatewayWhy: "",
    optionLists: [],
    options: [],
  });
}

/**
 * The marketplace's subscription plugins as the Add sheet wants them: one row
 * each, with the package it came from and the id its provider has here.
 */
async function pluginRows(
  env: { store: Store; vars?: Record<string, string | undefined>; now?: () => number; upstream?: typeof fetch } | undefined,
  signedIn: string[] = [],
): Promise<Record<string, unknown>[]> {
  if (!env) return [];
  const { subscriptionPlugins } = await import("./pluginproviders.js");
  const { VENDORS } = await import("./vendors/specs.js");
  const marketplace = await subscriptionPlugins(env as unknown as Parameters<typeof subscriptionPlugins>[0]).catch(() => []);
  const rows: Record<string, unknown>[] = marketplace.map((plugin) => ({
    id: plugin.id,
    pid: plugin.id,
    name: plugin.name,
    icon: plugin.id,
    spec: plugin.package,
    // A plugin's own provider is imported with a key or a cookie; the sheet
    // offers that as its way in.
    importable: true,
    single: false,
  }));
  for (const vendor of VENDORS) {
    if (vendor.unavailable) continue;
    if (rows.some((row) => row.id === vendor.id)) continue;
    rows.push({
      id: vendor.id,
      pid: vendor.id,
      name: vendor.name,
      icon: vendor.id,
      spec: vendor.pkg,
      importable: true,
      single: false,
      // The way in, as the sheet draws it: one method, the key or cookie the
      // vendor's own page gave the operator.
      methods: [{ type: "api", label: vendor.importFrom ?? "Paste the key", keyless: false, keyAsked: false }],
      signedIn: signedIn.includes(vendor.id),
    });
  }
  return rows;
}

/** The settings JSON the page reads: every field, defaults filled in. */
export function settingsForUI(settings: Settings): Record<string, unknown> {
  return { ...settings } as Record<string, unknown>;
}

export async function loadSettings(env: { store: Store; vars?: Record<string, string | undefined> }): Promise<Settings> {
  const base = defaultSettings();
  const fromEnv = settingsFromEnv(env.vars?.["MAGPIE_SETTINGS"]) ?? {};
  const stored = await env.store.get("settings.json").catch(() => undefined);
  const fromStore = stored && typeof stored === "object" && !Array.isArray(stored) ? (stored as Settings) : {};
  // Defaults, then MAGPIE_SETTINGS, then the file the operator saved: a field
  // the UI switched must not be undone by the deployment's own variables.
  return { ...base, ...fromEnv, ...fromStore };
}

/**
 * `GET /api/settings` — the settings document itself, flat.
 *
 * The page assigns the whole answer to its `prefs` (`loadSettings()` in
 * app.js) and reads `theme`, `builtins`, `gatewayOn` off it, so a `{settings}`
 * wrapper would leave every field undefined.
 */
export async function settingsRoute(env: { store: Store }): Promise<Response> {
  const settings = await loadSettings(env);
  return json(settingsForUI(settings));
}

/** `POST /api/settings` — one field at a time, as the page sends it. */
export async function settingsWrite(req: Request, env: { store: Store }): Promise<Response> {
  const body = await readJson(req);
  if (!body.ok) return json({ error: body.message }, body.status);
  const patch = body.value as Record<string, unknown>;
  const current = await loadSettings(env);
  // A write may carry the whole document (the page posts back what it read),
  // so an unknown field survives as it is.
  const next = { ...current, ...patch } as Settings;
  await saveSettings(env.store, next);
  return json(settingsForUI(next));
}

/** `GET /api/providers` — the Providers page's cards, keys masked. */
export async function providersRoute(
  catalog: Catalog,
  url: URL,
  options: { revealHeaders?: boolean; env?: { store: Store; vars?: Record<string, string | undefined>; now?: () => number; upstream?: typeof fetch; waitUntil?: (promise: Promise<unknown>) => void } } = {},
): Promise<Response> {
  const providers = catalog.providers.map((provider) => ({
    ...providerCard(provider, options.revealHeaders === true),
    // The page reads which vendors are signed in through a plugin from this.
    ...((catalog.accountProviders ?? []).includes(provider.id) ? { account: { agent: provider.id } } : {}),
  }));
  const models = catalog.providers.filter((provider) => provider.enabled).reduce((sum, provider) => sum + provider.models.length, 0);
  return json({
    // The Gateway page reads its own state from this answer (`providers.gateway`):
    // this deployment is the gateway, and it is running.
    gateway: {
      running: true,
      mine: true,
      paused: false,
      older: false,
      version: "0.1.0-edge",
      models,
      url: url.origin,
      busy: 0,
      // The page's recent-calls list; `/api/gateway/call?id=` has one in full.
      calls: [],
    },
    providers,
    // The sheet groups these by kind and draws each one's own mark: the
    // original's catalogue, so a vendor the desktop app offers is here too.
    presets: PRESETS.map((preset) => ({
      id: preset.id,
      name: preset.name,
      api: preset.api,
      base: preset.base,
      models: preset.models,
      keyless: preset.keyless === true,
      icon: preset.icon ?? preset.id,
      kind: preset.kind ?? "vendor",
      note: preset.note ?? "",
    })),
    // The providers the installed plugins sign in to: the Add sheet's own
    // "From plugins" section, and the rows the Providers page draws for them.
    plugins: await pluginRows(options.env, catalog.accountProviders ?? []),
    groups: catalog.groups,
    // What the Add sheet asks before it shows a preset: everything here is
    // served by this deployment, so nothing is "coming".
    fetching: false,
    last: url.searchParams.get("last") === "1",
  });
}

/**
 * One provider as the page draws it (`providerJSON` in `internal/gui/providers.go`).
 *
 * `revealHeaders` is the caller's right to see an extra header's value: an
 * admin who owns them, for the editor that has to show and delete a row.
 * Anyone else gets the names alone — a header can carry a credential under a
 * name no pattern would guess (`Ocp-Apim-Subscription-Key`), so the default
 * is to hide, not to guess.
 */
/** A key as a card may show it: four characters, then the last two. */
export function maskKeyValue(key: string | undefined): string {
  if (!key) return "";
  return `${key.slice(0, 4)}…${key.slice(-2)}`;
}

export function providerCard(provider: Provider, revealHeaders = false): Record<string, unknown> {
  const chat = provider.base.chat ?? "";
  return {
    id: provider.id,
    name: provider.name,
    icon: provider.id,
    preset: provider.id,
    host: hostOf(provider),
    chat,
    responses: provider.base.responses ?? "",
    anthropic: provider.base.anthropic ?? "",
    gemini: provider.base.gemini ?? "",
    catalog: "",
    website: "",
    keysUrl: "",
    // The page reads `p.key.set` (is there one) and `p.key.masked` (the eye's
    // label); the key itself is only ever handed to an admin, by
    // /api/provider/key.
    key: {
      set: Boolean(provider.key),
      masked: maskKeyValue(provider.key),
    },
    // Every key the provider holds, each masked: a pool rotates over them.
    keyList: (provider.keys ?? []).map((key) => ({ id: key.id, name: key.name ?? "", masked: maskKeyValue(key.key) })),
    enabled: provider.enabled,
    models: provider.models.map((model) => model.id),
    modelList: provider.models.map((model) => ({ id: model.id, name: model.name ?? model.id, api: model.api ?? "" })),
    // An extra header can be a credential (an Authorization the operator
    // saved), so the card lists the names it sets and never their values, and
    // a credential-bearing name is left out entirely.
    headers: headerNames(provider.headers ?? {}, revealHeaders),
    // The agents an original magpie would have routed through this provider;
    // none are installed here.
    agents: [],
    searches: false,
    pinUpstream: false,
    unredacted: false,
    replayReasoning: false,
    insecureTLS: false,
    takesInsecureTLS: false,
    http1: false,
    // Serverless: no local network, no mTLS, no keychain.
    local: false,
  };
}

/**
 * The headers a card shows: every name, and a value only for an admin. A
 * credential-bearing name never carries its value, whatever the caller's
 * right, because the reveal path for it is `/api/provider/key`.
 */
export function headerNames(headers: Record<string, string>, reveal: boolean): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    out[name] = reveal && !isCredentialName(name) ? value : "";
  }
  return out;
}

export function isCredentialName(name: string): boolean {
  return /authorization|cookie|token|secret|signature|key/i.test(name);
}

function hostOf(provider: Provider): string {
  for (const base of Object.values(provider.base)) {
    if (!base) continue;
    try {
      return new URL(base).host;
    } catch {
      continue;
    }
  }
  return "";
}

/** `GET /api/providers/groups` — the Routing page's groups. */
export function groupsRoute(catalog: Catalog): Response {
  return json({ groups: catalog.groups });
}

/** `GET /api/models` — every model an agent may pick, as the pages filter them. */
export function modelsRoute(catalog: Catalog): Response {
  const models: Record<string, unknown>[] = [];
  for (const provider of catalog.providers) {
    if (!provider.enabled) continue;
    for (const model of provider.models) {
      models.push({
        id: `${provider.id}/${model.id}`,
        name: model.name ?? model.id,
        provider: provider.id,
        api: model.api ?? provider.api,
        icon: provider.id,
      });
    }
  }
  for (const group of catalog.groups) {
    models.push({ id: `group/${group.id}`, name: group.name ?? group.id, provider: "group", api: "group", icon: "group" });
  }
  return json({ models });
}

/**
 * A path the UI asks for that this deployment does not serve yet.
 *
 * Answering with a JSON error and `code: "not_on_server"` is better than a
 * 404: the page says what happened instead of failing to parse an HTML proxy
 * error (the Go UI's own `notJSON` path).
 */
export function notOnServer(path: string): Response {
  return json(
    {
      error: `this deployment does not serve /api/${path} yet`,
      code: "not_on_server",
    },
    501,
  );
}

/**
 * The `/api/*` paths this deployment answers (`/api/` left off), the same
 * routes `app.ts` registers. `tests/coverage.test.ts` holds it to the paths
 * the UI's own scripts ask for, so the number only moves when a route lands.
 */
export const UI_SERVED: readonly string[] = [
  "state",
  "settings",
  "providers",
  "providers/groups",
  "models",
  "agent-models",
  "plugins",
  "groups",
  "status",
  "usage",
  "keys",
  "provider",
  "provider/models",
  "provider/key",
  "providers/arrange",
  "groups/template",
  "groups/patterns",
  "groups/save",
  "provider/save",
  "provider/delete",
  "provider/test",
  "provider/detect",
  "provider/accountmodels",
  "provider/balance",
  "keys/import",
  "keys/rename",
  "keys/replace",
  "keys/remove",
  "provider/move",
  "accounts",
  "accounts/import",
  "caller-keys",
  "caller-keys/models",
  "groups/delete",
  "groups/pick",
  "groups/arrange",
  "groups/preview",
  "groups/found",
  "groups/history",
  "groups/defaults",
  "groups/first",
  "groups/ofone",
  "groups/import",
  "groups/like",
  "usage/heatmap",
  "usage/requests",
  "model-price",
  "settings/*",
  "plugins/builtin",
  "plugins/agents",
  "plugin-pages",
  "plugins/npm",
  "plugins/off",
  "gateway/call",
  "masking/allow",
  "masking/clear",
  "masking/import",
  "masking/preview",
  "masking/rules",
  "masking/route",
  "agents",
  "agents/install",
  "sessions",
  "sessions/reads",
  "sessions/one",
  "sessions/stats",
  "library",
  "library/status",
  "library/mcp",
  "library/skills",
  "artifacts",
  "search",
  "memory",
  "memory/remove",
  "artifacts",
  "search",
  "davsync",
];

/** The paths in `UI_SERVED` that answer a POST rather than a GET. */
export const UI_WRITE: readonly string[] = ["provider", "provider/models", "provider/key", "providers/arrange", "settings", "plugins/builtin", "plugins/off", "masking/allow", "masking/clear", "masking/import", "masking/preview", "masking/rules", "masking/route", "groups/save", "provider/save", "provider/delete", "provider/test", "provider/detect", "provider/move", "provider/accountmodels", "provider/balance", "keys/import", "keys/rename", "keys/replace", "keys/remove", "accounts/import",
  "groups/delete", "groups/pick", "groups/arrange", "groups/preview", "groups/found", "groups/history", "groups/defaults", "groups/first", "groups/ofone", "groups/import", "groups/like", "caller-keys/budget-key"];
