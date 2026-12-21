/**
 * The marketplace's subscription plugins, as providers this deployment serves.
 *
 * A `@magpie-community/opencode-*-auth` plugin signs an account into a vendor's
 * own console from the desktop app and lets magpie route that subscription.
 * The signing-in half needs a browser on the operator's machine, which a
 * function has none of; the routing half is what a gateway *is*, and every one
 * of these vendors speaks the OpenAI chat protocol behind an endpoint the
 * account holds. So each plugin is a provider here: the operator pastes the
 * endpoint and the credential their own account carries (once, on the plugin's
 * row), the deployment reads the model list from `<base>/models`, and from then
 * on `<provider>/<model>` is a model like any other — routed, counted, priced
 * and pinned to its conversation like the native vendors.
 *
 * The eleven vendors that had a bespoke adapter keep it (`lib/vendors/`); this
 * is the general one the other fifty-five use.
 */
import { json, readJson } from "./http.js";
import { registry } from "./marketplace.js";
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

const SETTINGS = "settings.json";
/** At most this many models are kept per plugin: a vendor that lists thousands is thinned. */
const MODEL_CAP = 400;

/**
 * The subscription plugins of the marketplace: every entry that is neither one
 * of the eleven vendors with a bespoke adapter, nor a middleware, a page, an
 * agent or a tool.
 */
export async function subscriptionPlugins(env: Env): Promise<{ package: string; id: string; name: string; providers: string[] }[]> {
  const { registry: reg } = await registry(env);
  const native = new Set(VENDORS.map((vendor) => vendor.pkg));
  const out: { package: string; id: string; name: string; providers: string[] }[] = [];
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

/** The providers the operator's pasted endpoints make: one per plugin that has one. */
export function providersOfPlugins(credentials: PluginCredentials | undefined): Provider[] {
  if (!credentials || typeof credentials !== "object") return [];
  const out: Provider[] = [];
  for (const [pkg, credential] of Object.entries(credentials)) {
    if (!credential || typeof credential !== "object") continue;
    const base = typeof credential.base === "string" ? credential.base.trim().replace(/\/+$/, "") : "";
    if (!isUrl(base)) continue;
    const id = credential.headers && Object.keys(credential.headers).length > 0 && !credential.key ? idOf(pkg) : idOf(pkg);
    const models = (credential.models ?? []).filter((model): model is string => typeof model === "string" && model.length > 0).slice(0, MODEL_CAP);
    out.push({
      id,
      name: id,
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

/** A plugin's package name as a provider id: `…/opencode-kimi-work-auth` → `kimi-work`. */
export function idOf(pkg: string): string {
  return pkg
    .replace(/^@[^/]+\//, "")
    .replace(/^opencode-/, "")
    .replace(/-auth$/, "")
    .replace(/^magpie-/, "")
    .replace(/[^A-Za-z0-9-]/g, "-");
}

async function credentialsOf(env: Env): Promise<PluginCredentials> {
  const doc = (await env.store.get(SETTINGS).catch(() => undefined)) as Record<string, unknown> | undefined;
  const held = doc?.["pluginProviders"];
  return held && typeof held === "object" && !Array.isArray(held) ? (held as PluginCredentials) : {};
}

async function saveCredentials(env: Env, next: PluginCredentials): Promise<void> {
  const doc = ((await env.store.get(SETTINGS).catch(() => ({} as Record<string, unknown>))) ?? {}) as Record<string, unknown>;
  await env.store.put(SETTINGS, { ...doc, pluginProviders: next });
}

/** `GET /api/plugins/provider`: which plugins have an endpoint here, and which models came back. */
export async function pluginProviderListRoute(env: Env): Promise<Response> {
  const credentials = await credentialsOf(env);
  return json({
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

/**
 * `POST /api/plugins/provider`: the endpoint and credential of one plugin, read
 * back as the models it serves. A `remove` takes it out again.
 */
export async function pluginProviderRoute(env: Env, req: Request, admin: boolean): Promise<Response> {
  if (!admin) return json({ error: "only an admin token may set a plugin's endpoint" }, 403);
  const body = await readJson(req);
  if (!body.ok) return json({ error: body.message }, body.status);
  const input = body.value as { package?: unknown; base?: unknown; key?: unknown; models?: unknown; headers?: unknown; remove?: unknown };
  const pkg = typeof input.package === "string" ? input.package : "";
  if (!pkg) return json({ error: "a plugin is named by its package" }, 400);
  const credentials = await credentialsOf(env);
  if (input.remove === true) {
    delete credentials[pkg];
    await saveCredentials(env, credentials);
    return json({ ok: true, package: pkg, removed: true });
  }
  if (!isUrl(input.base)) return json({ error: "an endpoint is an http or https URL" }, 400);
  const base = input.base.trim().replace(/\/+$/, "");
  const key = typeof input.key === "string" ? input.key : "";
  const headers =
    input.headers && typeof input.headers === "object" && !Array.isArray(input.headers)
      ? Object.fromEntries(Object.entries(input.headers as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
      : undefined;
  const given = Array.isArray(input.models) ? input.models.filter((model): model is string => typeof model === "string" && model.length > 0) : [];
  // The models the vendor lists, when it lists them: a probe is the honest way
  // to know what an endpoint serves.
  let models = given;
  let probed = false;
  if (models.length === 0) {
    const list = await probeModels(env, base, key, headers);
    if (list.length > 0) {
      models = list;
      probed = true;
    }
  }
  if (models.length === 0) {
    return json({ error: "the endpoint listed no models: name them yourself", code: "no_models" }, 400);
  }
  credentials[pkg] = { base, ...(key ? { key } : {}), ...(headers ? { headers } : {}), models: models.slice(0, MODEL_CAP), probedAt: probed ? env.now() : 0 };
  await saveCredentials(env, credentials);
  return json({ ok: true, package: pkg, id: idOf(pkg), base, models: credentials[pkg]!.models, probed });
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
      .map((row) => (typeof row === "string" ? row : (row as { id?: unknown; name?: unknown }).id ?? (row as { name?: unknown }).name))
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
