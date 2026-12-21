/**
 * The marketplace's subscription plugins, as providers the Providers page shows.
 *
 * A `@magpie-community/opencode-*-auth` plugin signs an account into a vendor's
 * own console on the operator's machine and lets magpie route that
 * subscription. The signing-in half needs a browser; the routing half is a
 * gateway's, and every one of those vendors speaks the OpenAI chat protocol
 * behind an endpoint the account holds.
 *
 * So each plugin is a provider card here: it appears in the Providers page from
 * the start, off and waiting, with the name the market gave it and an icon; one
 * click opens the editor for the endpoint and the credential the operator's own
 * account carries, and from then on `<provider>/<model>` is a model like any
 * other. Nothing is guessed: a vendor whose address nobody pasted holds no base
 * and serves no model.
 */
import snapshot from "./registry.json";
import type { Registry } from "./marketplace.js";
import { VENDORS } from "./vendors/specs.js";
import type { Env, Provider } from "./types.js";

/** What an operator pasted for one plugin. */
export interface PluginCredential {
  base?: string;
  key?: string;
  models?: string[];
  /** Extra headers a vendor wants beside (or instead of) the bearer token. */
  headers?: Record<string, string>;
  /** When the model list was last read from the vendor. */
  probedAt?: number;
}

export type PluginCredentials = Record<string, PluginCredential>;

/** At most this many models are kept per plugin: a vendor that lists thousands is thinned. */
const MODEL_CAP = 400;

/** A subscription plugin of the marketplace, as this deployment names it. */
export interface SubscriptionPlugin {
  package: string;
  id: string;
  name: string;
  providers: string[];
}

/**
 * Every subscription plugin the market lists: the entries that are neither one
 * of the eleven vendors with a bespoke adapter, nor a middleware, a page, an
 * agent or a tool.
 */
export async function subscriptionPlugins(env: Env): Promise<SubscriptionPlugin[]> {
  void env;
  // The registry this build carries: a provider card is configuration, and a
  // list that changed under the operator while a page drew would be worse than
  // one that arrives with the next build.
  const reg = snapshot as unknown as Registry;
  const native = new Set(VENDORS.map((vendor) => vendor.pkg));
  const out: SubscriptionPlugin[] = [];
  for (const entry of reg.plugins ?? []) {
    if (typeof entry.package !== "string" || !entry.package) continue;
    if (entry.kind && entry.kind !== "provider") continue;
    if (native.has(entry.package)) continue;
    const named = (entry as { providers?: unknown }).providers;
    const ids = Array.isArray(named) && named.length > 0 ? named.filter((id): id is string => typeof id === "string") : [entry.package.replace(/^@[^/]+\//, "")];
    out.push({ package: entry.package, id: ids[0]!, name: entry.name ?? entry.package, providers: ids });
  }
  return out;
}

function isUrl(text: unknown): text is string {
  if (typeof text !== "string" || text.trim() === "") return false;
  try {
    const url = new URL(text.trim());
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

/** A plugin's package name as a provider id: `…/opencode-kimi-work-auth` → `kimi-work`. */
export function idOf(pkg: string): string {
  return pkg
    .replace(/^@[^/]+\//, "")
    .replace(/^opencode-/, "")
    .replace(/-auth$/, "")
    .replace(/^magpie-/, "")
    .replace(/[^A-Za-z0-9-]/g, "-");
}

/**
 * The provider cards the marketplace's subscription plugins make: one per
 * plugin, on with the endpoint and credential the operator pasted, off and
 * empty until then.
 */
export async function providersOfSubscriptions(env: Env, credentials: PluginCredentials | undefined): Promise<Provider[]> {
  const plugins = await subscriptionPlugins(env);
  const held = credentials && typeof credentials === "object" ? credentials : {};
  return plugins.map((plugin) => {
    const credential = held[plugin.package];
    const base = credential && typeof credential.base === "string" ? credential.base.trim().replace(/\/+$/, "") : "";
    const ready = isUrl(base);
    const models = (credential?.models ?? []).filter((model): model is string => typeof model === "string" && model.length > 0).slice(0, MODEL_CAP);
    return {
      id: plugin.id,
      name: plugin.name,
      base: ready ? { chat: base } : {},
      api: "chat",
      ...(credential?.key ? { key: credential.key } : {}),
      ...(credential?.headers ? { headers: credential.headers } : {}),
      // A plugin's account is a subscription: it is spent before a key is.
      ...({ subscription: true } as Record<string, unknown>),
      models: ready ? models.map((model) => ({ id: model })) : [],
      // Off until the endpoint and credential are there: a provider that
      // cannot answer must not be asked.
      enabled: ready && models.length > 0,
    } as Provider;
  });
}

/** The providers the pasted endpoints make: the same rows, on. */
export function providersOfPlugins(credentials: PluginCredentials | undefined): Provider[] {
  if (!credentials || typeof credentials !== "object") return [];
  const out: Provider[] = [];
  for (const [pkg, credential] of Object.entries(credentials)) {
    if (!credential || typeof credential !== "object") continue;
    const base = typeof credential.base === "string" ? credential.base.trim().replace(/\/+$/, "") : "";
    if (!isUrl(base)) continue;
    const models = (credential.models ?? []).filter((model): model is string => typeof model === "string" && model.length > 0).slice(0, MODEL_CAP);
    if (models.length === 0) continue;
    out.push({
      id: idOf(pkg),
      name: idOf(pkg),
      base: { chat: base },
      api: "chat",
      ...(credential.key ? { key: credential.key } : {}),
      ...(credential.headers ? { headers: credential.headers } : {}),
      models: models.map((model) => ({ id: model })),
      enabled: true,
    });
  }
  return out;
}

async function credentialsOf(env: Env): Promise<PluginCredentials> {
  const doc = (await env.store.get("settings.json").catch(() => undefined)) as Record<string, unknown> | undefined;
  const held = doc?.["pluginProviders"];
  return held && typeof held === "object" && !Array.isArray(held) ? (held as PluginCredentials) : {};
}

async function saveCredentials(env: Env, next: PluginCredentials): Promise<void> {
  const doc = ((await env.store.get("settings.json").catch(() => ({} as Record<string, unknown>))) ?? {}) as Record<string, unknown>;
  await env.store.put("settings.json", { ...doc, pluginProviders: next });
}

/** `GET /api/plugins/provider`: which plugins have an endpoint here, and which models came back. */
export async function pluginProviderListRoute(env: Env): Promise<Response> {
  const credentials = await credentialsOf(env);
  return jsonAnswer({
    providers: Object.entries(credentials).map(([pkg, credential]) => ({
      package: pkg,
      id: idOf(pkg),
      base: credential.base ?? "",
      // The credential is never read back; whether one is set is.
      hasKey: Boolean(credential.key),
      hasHeaders: Boolean(credential.headers && Object.keys(credential.headers).length > 0),
      models: credential.models ?? [],
      probedAt: credential.probedAt ?? 0,
    })),
  });
}

function jsonAnswer(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}

/**
 * `POST /api/plugins/provider`: the endpoint and credential of one plugin, read
 * back as the models it serves. A `remove` takes it out again.
 */
export async function pluginProviderRoute(env: Env, req: Request, admin: boolean): Promise<Response> {
  if (!admin) return jsonAnswer({ error: "only an admin token may set a plugin's endpoint" }, 403);
  const body = (await req.json().catch(() => undefined)) as Record<string, unknown> | undefined;
  if (!body || typeof body !== "object") return jsonAnswer({ error: "a body of JSON is needed" }, 400);
  const input = body as { package?: unknown; base?: unknown; key?: unknown; models?: unknown; headers?: unknown; remove?: unknown };
  const pkg = typeof input.package === "string" ? input.package : "";
  if (!pkg) return jsonAnswer({ error: "a plugin is named by its package" }, 400);
  const credentials = await credentialsOf(env);
  if (input.remove === true) {
    delete credentials[pkg];
    await saveCredentials(env, credentials);
    return jsonAnswer({ ok: true, package: pkg, removed: true });
  }
  if (!isUrl(input.base)) return jsonAnswer({ error: "an endpoint is an http or https URL" }, 400);
  const base = input.base.trim().replace(/\/+$/, "");
  const key = typeof input.key === "string" ? input.key : "";
  const headers =
    input.headers && typeof input.headers === "object" && !Array.isArray(input.headers)
      ? Object.fromEntries(Object.entries(input.headers as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
      : undefined;
  const given = Array.isArray(input.models) ? input.models.filter((model): model is string => typeof model === "string" && model.length > 0) : [];
  let models = given;
  let probed = false;
  if (models.length === 0) {
    const list = await probeModels(env, base, key, headers);
    if (list.length > 0) {
      models = list;
      probed = true;
    }
  }
  if (models.length === 0) return jsonAnswer({ error: "the endpoint listed no models: name them yourself", code: "no_models" }, 400);
  credentials[pkg] = { base, ...(key ? { key } : {}), ...(headers ? { headers } : {}), models: models.slice(0, MODEL_CAP), probedAt: probed ? env.now() : 0 };
  await saveCredentials(env, credentials);
  return jsonAnswer({ ok: true, package: pkg, id: idOf(pkg), base, models: credentials[pkg]!.models, probed });
}

/** The model ids an OpenAI-compatible endpoint lists. */
async function probeModels(env: Env, base: string, key: string, headers: Record<string, string> | undefined): Promise<string[]> {
  try {
    const answer = await env.upstream(`${base}/models`, {
      headers: { accept: "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}), ...(headers ?? {}) },
      signal: AbortSignal.timeout(10_000),
    });
    if (!answer.ok) return [];
    const body = (await answer.json()) as { data?: unknown; models?: unknown };
    const rows = Array.isArray(body.data) ? body.data : Array.isArray(body.models) ? body.models : [];
    const ids = rows
      .map((row) => (typeof row === "string" ? row : ((row as { id?: unknown }).id ?? (row as { name?: unknown }).name)))
      .filter((id): id is string => typeof id === "string" && id.length > 0);
    return [...new Set(ids)];
  } catch {
    return [];
  }
}

/** The credential a plugin's provider carries, for the Plugins page's own row. */
export async function pluginCredentialOf(env: Env, pkg: string): Promise<PluginCredential | undefined> {
  return (await credentialsOf(env))[pkg];
}
