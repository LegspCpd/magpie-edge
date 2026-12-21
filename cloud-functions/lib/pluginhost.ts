/**
 * The marketplace's page plugins, hosted here.
 *
 * A page plugin is a package with `magpie.page` in its package.json: an HTML
 * file the window draws in a frame of its own, a sidebar tab beside the
 * built-in pages, and the reads it declared in `magpie.permissions`. The
 * window's half is the official UI's `pluginpages.js`; what a deployment has
 * to add is the other half — the page's files, the bridge script its HTML asks
 * for, and the reads it makes.
 *
 * A package is read from npm through a mirror (jsDelivr; the raw registry is
 * not reachable from this network) and kept for six hours. The page's files
 * are read the same way, one file at a time, when the frame asks for them.
 * A page whose package is not published anywhere stays listed in Discover and
 * is not drawn: there is no code to serve.
 */
import { json, readJson } from "./http.js";
import type { Env, Provider } from "./types.js";
import { loadCatalog } from "./config.js";
import { costOf, priceOf } from "./pricing.js";
import { recentRows } from "./usage.js";
import { BRIDGE_JS } from "./pagebridge.js";
import { PACK_PAGES, PACK_PAGE_JS, packPageHtml } from "./pagepack.js";
import { registry } from "./marketplace.js";
import { packRead } from "./pagereads.js";

const SPECS = "pluginhost/specs.json";
const OPTIONS = "pluginhost/options.json";
const ORDER = "pluginhost/order.json";
const FILE = "pluginhost/file/";
const SIX_HOURS = 6 * 60 * 60 * 1000;
const FILE_TTL = 6 * 60 * 60 * 1000;
const MAX_OPTIONS = 1024 * 1024;

/** The mirrors a package is read through, in order. */
const MIRRORS = ["https://fastly.jsdelivr.net/npm/", "https://gcore.jsdelivr.net/npm/"];

export interface PageSpec {
  package: string;
  version: string;
  title: string;
  titles: Record<string, string>;
  file: string;
  icon: string;
  reads: string[];
  options: Record<string, unknown>;
  keepAlive: boolean;
  replaces: string;
  at: number;
  /** True for a page this deployment draws itself, from `lib/pagepack.ts`. */
  pack?: boolean;
}

/** A page the window draws: the entry `/api/plugin-pages` answers. */
export interface PageEntry {
  key: string;
  title: string;
  titles: Record<string, string>;
  url: string;
  spec: string;
  reads: string[];
  icon?: string;
  replaces?: string;
  keepAlive?: boolean;
  name: string;
}

type Specs = Record<string, PageSpec>;

const TYPE_OF: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  js: "application/javascript; charset=utf-8",
  mjs: "application/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  txt: "text/plain; charset=utf-8",
  md: "text/plain; charset=utf-8",
};

/**
 * What this instance already resolved, one package at a time. A function
 * instance answers many page requests; reading a package's manifest again for
 * each of them is what the store's copy is for, and this is the same copy when
 * the store does not keep one. A package that did not resolve is not kept: a
 * mirror that failed once must not hide a page for six hours.
 */
const resolved = new Map<string, PageSpec>();

const isText = (type: string): boolean => /^(text\/|application\/javascript|application\/json|image\/svg)/.test(type);

function typeOf(path: string): string {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  return TYPE_OF[ext] ?? "application/octet-stream";
}

/** The key a page's sidebar tab and its view are named by. */
function keyOf(pkg: string): string {
  return `plugin-${pkg.replace(/^@[^/]+\//, "").replace(/[^A-Za-z0-9_-]/g, "-")}`;
}

/** `<scope>~<name>`: a package's name in one path segment, with `/` and `@` kept readable. */
export function packOf(spec: string): string {
  return spec.trim();
}

/**
 * One file of a package, through the mirrors. The answer is the bytes and the
 * type; undefined when no mirror has it.
 */
async function npmFile(env: Env, spec: string, path: string): Promise<{ text: string; type: string } | undefined> {
  const clean = path.replace(/^\/+/, "");
  if (!clean || clean.includes("..")) return undefined;
  for (const mirror of MIRRORS) {
    try {
      const url = `${mirror}${spec}@${encodeURIComponent("latest")}/${clean}`;
      const answer = await env.upstream(url, { signal: AbortSignal.timeout(15_000) });
      if (!answer.ok) continue;
      return { text: await answer.text(), type: typeOf(clean) };
    } catch {
      // the next mirror
    }
  }
  return undefined;
}

/** A package's page spec, from `package.json`'s `magpie.page`. */
async function specOf(env: Env, spec: string): Promise<PageSpec | undefined> {
  const raw = await npmFile(env, spec, "package.json");
  if (!raw) return undefined;
  let pkg: Record<string, unknown>;
  try {
    pkg = JSON.parse(raw.text) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const magpie = (pkg.magpie ?? {}) as Record<string, unknown>;
  const page = (magpie.page ?? {}) as Record<string, unknown>;
  const file = typeof page.file === "string" ? page.file : "";
  if (!file) return undefined;
  const titles = (page.titles ?? {}) as Record<string, string>;
  return {
    package: spec,
    version: String(pkg.version ?? ""),
    title: String(page.title ?? pkg.name ?? spec),
    titles: titles && typeof titles === "object" ? titles : {},
    file,
    icon: typeof page.icon === "string" ? page.icon : "",
    reads: Array.isArray(magpie.permissions) ? magpie.permissions.filter((r): r is string => typeof r === "string") : [],
    options: (magpie.options && typeof magpie.options === "object" ? magpie.options : {}) as Record<string, unknown>,
    keepAlive: page.keepAlive === true,
    replaces: typeof page.replaces === "string" ? page.replaces : "",
    at: env.now(),
  };
}

async function specsOf(env: Env): Promise<Specs> {
  const raw = await env.store.get(SPECS).catch(() => undefined);
  return raw && typeof raw === "object" ? (raw as Specs) : {};
}

/**
 * Every page package the registry names, resolved. A package resolved within
 * the last six hours comes from the store; the rest are read now — there are
 * twenty-three of them, and a mirror that has none of them answers at once.
 */
async function resolvePages(env: Env): Promise<Specs> {
  const known = await specsOf(env);
  const { registry: reg } = await registry(env);
  const wanted = (reg.plugins ?? []).filter((entry) => entry.kind === "page").map((entry) => entry.package);
  const now = env.now();
  const fresh: Specs = {};
  const stale: string[] = [];
  for (const spec of wanted) {
    const cached = resolved.get(spec);
    if (cached && now - cached.at < SIX_HOURS) {
      fresh[spec] = cached;
      continue;
    }
    const kept = known[spec];
    if (kept && now - kept.at < SIX_HOURS) {
      fresh[spec] = kept;
      resolved.set(spec, kept);
      continue;
    }
    stale.push(spec);
  }
  // A drawn page this build no longer draws is dropped from what the store
  // kept of an earlier one.
  for (const pkg of Object.keys(known)) if (known[pkg]?.pack && !PACK_PAGES[pkg]) delete known[pkg];
  // The pages this deployment draws itself: a package the market lists and
  // nobody published is one of these.
  for (const [pkg, page] of Object.entries(PACK_PAGES)) {
    if (fresh[pkg]) continue;
    fresh[pkg] = {
      package: pkg,
      version: "edge",
      title: page.title,
      titles: page.titles,
      file: "index.html",
      icon: "",
      reads: page.reads,
      options: {},
      keepAlive: false,
      replaces: "",
      at: now,
      pack: true,
    };
  }
  if (stale.length > 0) {
    const read = await Promise.allSettled(stale.map((spec) => specOf(env, spec)));
    for (const [at, spec] of stale.entries()) {
      const result = read[at];
      const found = result.status === "fulfilled" ? result.value : undefined;
      // A package that is not published stays out until it is: a list of 404s
      // read every six hours is what the market's own names are worth today.
      if (found) {
        fresh[spec] = found;
        resolved.set(spec, found);
      }
    }
    const keep: Specs = {};
    for (const spec of [...wanted, ...Object.keys(PACK_PAGES)]) if (fresh[spec]) keep[spec] = fresh[spec];
    await env.store.put(SPECS, keep).catch(() => undefined);
    return keep;
  }
  return fresh;
}

/** A package's files, read through a mirror and kept for six hours. */
async function fileOf(env: Env, spec: PageSpec, path: string): Promise<{ text: string; type: string } | undefined> {
  const clean = path.replace(/^\/+/, "");
  if (clean.includes("..")) return undefined;
  const key = `${FILE}${spec.package}@${spec.version}/${clean}`;
  const held = (await env.store.get(key).catch(() => undefined)) as { text?: unknown; type?: unknown; at?: unknown } | undefined;
  if (held && typeof held.text === "string" && env.now() - Number(held.at ?? 0) < FILE_TTL) {
    return { text: held.text, type: String(held.type ?? typeOf(clean)) };
  }
  const read = await npmFile(env, spec.package, clean);
  if (!read) return undefined;
  if (isText(read.type) && read.text.length < 512 * 1024) {
    await env.store.put(key, { text: read.text, type: read.type, at: env.now() }).catch(() => undefined);
  }
  return read;
}

/** The page packages this deployment can actually draw, for the Plugins page's own row. */
export async function hostedPackages(env: Env): Promise<Set<string>> {
  const specs = await resolvePages(env);
  return new Set(Object.keys(specs));
}

function entryOf(spec: PageSpec): PageEntry {
  return {
    key: keyOf(spec.package),
    title: spec.title,
    titles: spec.titles,
    url: `/plugin-hosting/${encodeURIComponent(spec.package).replace(/%40/g, "@").replace("%2F", "~")}/${spec.file}`,
    spec: spec.package,
    reads: spec.reads,
    name: spec.package,
    ...(spec.icon ? { icon: `/plugin-hosting/${encodeURIComponent(spec.package).replace(/%40/g, "@").replace("%2F", "~")}/${spec.icon}` } : {}),
    ...(spec.replaces ? { replaces: spec.replaces } : {}),
    ...(spec.keepAlive ? { keepAlive: true } : {}),
  };
}

/** `GET /api/plugin-pages`: the tabs the window draws, in the order it left them. */
export async function pluginPagesRoute(env: Env): Promise<Response> {
  const specs = await resolvePages(env);
  const order = (await env.store.get(ORDER).catch(() => undefined)) as { keys?: unknown } | undefined;
  const saved = Array.isArray(order?.keys) ? order!.keys!.filter((k): k is string => typeof k === "string") : [];
  const entries = Object.values(specs).map(entryOf);
  const byKey = new Map(entries.map((entry) => [entry.key, entry]));
  const out: PageEntry[] = [];
  for (const key of saved) {
    const entry = byKey.get(key);
    if (entry) {
      out.push(entry);
      byKey.delete(key);
    }
  }
  out.push(...[...byKey.values()].sort((a, b) => a.title.localeCompare(b.title)));
  return json(out, 200, { "cache-control": "no-store" });
}

/** `GET /plugin-hosting/<package>/<path>`: one file of a page, or the bridge it asks for. */
export async function serveHostedFile(env: Env, rest: string): Promise<Response> {
  const slash = rest.indexOf("/");
  if (slash <= 0) return json({ error: "no such page" }, 404);
  const spec = decodeURIComponent(rest.slice(0, slash)).replace("~", "/");
  let path = rest.slice(slash + 1);
  try {
    path = decodeURIComponent(path);
  } catch {
    // a path that is not encoded is taken as it is
  }
  if (path.endsWith("_magpie/bridge.js")) {
    return new Response(BRIDGE_JS, {
      status: 200,
      headers: {
        "content-type": "application/javascript; charset=utf-8",
        "cache-control": "public, max-age=600",
        "access-control-allow-origin": "*",
      },
    });
  }
  const specs = await resolvePages(env);
  const page = specs[spec];
  if (!page) return json({ error: `no page package ${spec} is served here` }, 404);
  if (page.pack) {
    if (path === "app.js") {
      return new Response(PACK_PAGE_JS, {
        status: 200,
        headers: { "content-type": "application/javascript; charset=utf-8", "cache-control": "no-store", "access-control-allow-origin": "*" },
      });
    }
    if (path === "index.html" || path === "") {
      return new Response(packPageHtml(spec), {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "referrer-policy": "no-referrer",
          "access-control-allow-origin": "*",
        },
      });
    }
    return json({ error: `no file ${path} in ${spec}` }, 404);
  }
  const file = await fileOf(env, page, path);
  if (!file) return json({ error: `no file ${path} in ${spec}` }, 404);
  const headers: Record<string, string> = {
    "content-type": file.type,
    "cache-control": "public, max-age=600",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    // The frame has an origin of its own (a sandbox), so its own files are
    // read across origins: a browser needs this to take them.
    "access-control-allow-origin": "*",
  };
  if (file.type.startsWith("text/html")) {
    // The frame is sandboxed by the window; this keeps the page inside its own
    // files and off the network, as the original's policy does.
    headers["content-security-policy"] =
      "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' 'self'; style-src 'unsafe-inline' 'self'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; base-uri 'none'; form-action 'none'";
  }
  return new Response(file.text, { status: 200, headers });
}

async function optionsOf(env: Env): Promise<Record<string, Record<string, unknown>>> {
  const raw = await env.store.get(OPTIONS).catch(() => undefined);
  return raw && typeof raw === "object" ? (raw as Record<string, Record<string, unknown>>) : {};
}

async function pageOf(env: Env, spec: string): Promise<PageSpec | undefined> {
  const known = (await resolvePages(env))[spec];
  if (known) return known;
  // A page the resolved set does not hold — one read before the registry
  // answered, or one drawn here — is looked at once more rather than refused.
  const drawn = PACK_PAGES[spec];
  if (drawn) {
    return {
      package: spec,
      version: "edge",
      title: drawn.title,
      titles: drawn.titles,
      file: "index.html",
      icon: "",
      reads: drawn.reads,
      options: {},
      keepAlive: false,
      replaces: "",
      at: env.now(),
      pack: true,
    };
  }
  return specOf(env, spec);
}

/** `usage:summary`: the totals and the models behind them, for the page's own cards. */
async function usageSummary(env: Env, days: number): Promise<Record<string, unknown>> {
  const rows = await recentRows(env, 5000);
  const since = env.now() - days * 24 * 60 * 60 * 1000;
  const held = rows.filter((row) => (row.at ?? 0) >= since);
  const catalog = await loadCatalog(env);
  const providers = new Map(catalog.providers.map((provider) => [provider.id, provider]));
  const models = new Map<string, { model: string; calls: number; input: number; output: number; cacheRead: number; cost: number }>();
  let calls = 0;
  let errors = 0;
  let input = 0;
  let output = 0;
  let cacheRead = 0;
  let cost = 0;
  for (const row of held) {
    calls += 1;
    if ((row.status ?? 0) >= 400) errors += 1;
    const inTokens = row.inTokens ?? 0;
    const outTokens = row.outTokens ?? 0;
    const cached = row.cacheReadTokens ?? 0;
    const rowCost = costFor(providers, row.provider, row.model, { input: inTokens, output: outTokens, cacheRead: cached });
    input += inTokens;
    output += outTokens;
    cacheRead += cached;
    cost += rowCost;
    const entry = models.get(row.model) ?? { model: row.model, calls: 0, input: 0, output: 0, cacheRead: 0, cost: 0 };
    entry.calls += 1;
    entry.input += inTokens;
    entry.output += outTokens;
    entry.cacheRead += cached;
    entry.cost += rowCost;
    models.set(row.model, entry);
  }
  const first = held.reduce((oldest, row) => ((row.at ?? 0) < oldest ? row.at ?? 0 : oldest), held[0]?.at ?? env.now());
  return {
    calls,
    errors,
    input,
    output,
    cacheRead,
    cost,
    since: held.length > 0 ? new Date(first).toISOString() : "",
    models: [...models.values()].sort((a, b) => b.calls - a.calls).slice(0, 20),
  };
}

/** What a row cost, from the price table this deployment prices by. */
function costFor(providers: Map<string, Provider>, provider: string, model: string, usage: { input: number; output: number; cacheRead: number }): number {
  const held = providers.get(provider);
  return costOf(priceOf({ provider: (held ?? { id: provider }) as Provider, model }), usage);
}

/** `usage:day`: one day's totals and the agents behind them. */
async function usageDay(env: Env, params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const zone = String(params.tz ?? "UTC");
  const date = String(params.date ?? "");
  const day = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : new Date(env.now()).toISOString().slice(0, 10);
  const rows = await recentRows(env, 5000);
  const catalog = await loadCatalog(env);
  const providers = new Map(catalog.providers.map((provider) => [provider.id, provider]));
  const held = rows.filter((row) => new Date(row.at ?? 0).toISOString().slice(0, 10) === day);
  const agents = new Map<string, { agent: string; calls: number; input: number; output: number; models: { model: string; provider: string; calls: number }[] }>();
  let calls = 0;
  let errors = 0;
  let input = 0;
  let output = 0;
  let cacheRead = 0;
  let cost = 0;
  for (const row of held) {
    calls += 1;
    if ((row.status ?? 0) >= 400) errors += 1;
    input += row.inTokens ?? 0;
    output += row.outTokens ?? 0;
    cacheRead += row.cacheReadTokens ?? 0;
    cost += costFor(providers, row.provider, row.model, {
      input: row.inTokens ?? 0,
      output: row.outTokens ?? 0,
      cacheRead: row.cacheReadTokens ?? 0,
    });
    const agent = agents.get(row.agent ?? "") ?? { agent: row.agent ?? "", calls: 0, input: 0, output: 0, models: [] };
    agent.calls += 1;
    agent.input += row.inTokens ?? 0;
    agent.output += row.outTokens ?? 0;
    const model = agent.models.find((m) => m.model === row.model && m.provider === row.provider);
    if (model) model.calls += 1;
    else agent.models.push({ model: row.model, provider: row.provider, calls: 1 });
    agents.set(row.agent ?? "", agent);
  }
  const days = [...new Set(rows.map((row) => new Date(row.at ?? 0).toISOString().slice(0, 10)))]
    .filter((at) => at <= day)
    .sort()
    .reverse()
    .slice(0, 140);
  return {
    date: day,
    from: String(params.from ?? day),
    tz: zone,
    calls,
    errors,
    input,
    output,
    cacheRead,
    cost,
    agents: [...agents.values()].sort((a, b) => b.input + b.output - (a.input + a.output)).slice(0, 12),
    days: days.map((at) => ({ date: at, calls: held.length })),
  };
}

/** `POST /api/plugin-pages/read`: a read the page declared, and only those. */
export async function pageReadRoute(env: Env, req: Request): Promise<Response> {
  const body = await readJson(req);
  if (!body.ok) return json({ error: body.message }, body.status);
  const input = body.value as { spec?: unknown; read?: unknown; params?: unknown };
  const spec = typeof input.spec === "string" ? input.spec : "";
  const read = typeof input.read === "string" ? input.read : "";
  const params = (input.params && typeof input.params === "object" ? input.params : {}) as Record<string, unknown>;
  const page = await pageOf(env, spec);
  if (!page) return json({ error: `no page package ${spec} is served here` }, 404);
  if (!page.reads.includes(read)) return json({ error: `${spec} doesn't ask to read ${read}` }, 403);
  switch (read) {
    case "usage:summary": {
      const period = String(params.period ?? "today");
      const days = period === "30d" ? 30 : period === "7d" ? 7 : 1;
      return json(await usageSummary(env, days));
    }
    case "usage:day":
      return json(await usageDay(env, params));
    case "providers:list": {
      const catalog = await loadCatalog(env);
      return json(
        catalog.providers.map((provider) => ({
          id: provider.id,
          name: provider.name ?? provider.id,
          logo: "",
        })),
      );
    }
    default: {
      // The reads a page this deployment draws asks for (`lib/pagepack.ts`).
      const pack = await packRead(env, read, params, true);
      return json(pack.body, pack.status);
    }
  }
}

/** `GET|POST /api/plugin-pages/options`: a page's own settings, kept per package. */
export async function pageOptionsRoute(env: Env, req: Request): Promise<Response> {
  if (req.method === "GET") {
    const spec = new URL(req.url).searchParams.get("spec") ?? "";
    // A read with no page named is a read of nothing kept, not a failure.
    if (!spec) return json({});
    const page = await pageOf(env, spec);
    if (!page) return json({ error: `no page package ${spec} is served here` }, 404);
    const all = await optionsOf(env);
    return json({ ...page.options, ...(all[spec] ?? {}) });
  }
  const body = await readJson(req, MAX_OPTIONS + 1024);
  if (!body.ok) return json({ error: body.message, code: body.status === 413 ? "options_too_large" : undefined }, body.status);
  const input = body.value as { spec?: unknown; options?: unknown };
  const spec = typeof input.spec === "string" ? input.spec : "";
  const page = await pageOf(env, spec);
  if (!page) return json({ error: `no page package ${spec} is served here` }, 404);
  const options = input.options;
  if (options === undefined) {
    // A read as the window posts it (`{spec}` with no options): the page's own
    // settings over the package's defaults.
    const all = await optionsOf(env);
    return json({ ...page.options, ...(all[spec] ?? {}) });
  }
  if (!options || typeof options !== "object" || Array.isArray(options)) return json({ error: "a page's options are an object" }, 400);
  const size = JSON.stringify(options).length;
  if (size > MAX_OPTIONS) return json({ error: "a page's options are at most 1 MiB", code: "options_too_large" }, 413);
  const all = await optionsOf(env);
  all[spec] = options as Record<string, unknown>;
  await env.store.put(OPTIONS, all);
  return json({ ...page.options, ...(options as Record<string, unknown>) });
}

/** `POST /api/plugin-pages/arrange`: the order the reader dragged the tabs into. */
export async function pageArrangeRoute(env: Env, req: Request): Promise<Response> {
  const body = await readJson(req);
  if (!body.ok) return json({ error: body.message }, body.status);
  const order = (body.value as { order?: unknown }).order;
  const keys = Array.isArray(order) ? order.filter((key): key is string => typeof key === "string").slice(0, 200) : [];
  await env.store.put(ORDER, { keys });
  return json({ ok: true, keys });
}

/** `POST /api/plugin-pages/framed`: what a page's own service says about framing it. */
export function pageFramedRoute(): Response {
  // A hosted page has no local service here, so nothing refuses the frame.
  return json({});
}
