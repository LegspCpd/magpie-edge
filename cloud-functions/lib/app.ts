/**
 * The routes, and what each one does.
 *
 * The Go gateway's table is `internal/gateway/gateway.go` (about 200 handlers,
 * tray, artifacts, plugins, profiling included). This is the set a serverless
 * gateway needs: the four wire APIs agents speak, the model list they read,
 * the reads the web UI makes, and enough of `/api/*` for Providers, Routing
 * and Usage to work without a local machine behind them.
 */
import { loadCatalog } from "./config.js";
import { handleCompletion, parse, resolveModel } from "./gateway.js";
import { errorResponse, json, readJson, text } from "./http.js";
import type { IrUsage } from "./ir.js";
import { checkKey, tokenOf, type Caller } from "./keys.js";
import { recentRows, summarise } from "./usage.js";
import { groupsRoute, modelsRoute, providersRoute, settingsRoute, settingsWrite, stateRoute } from "./ui.js";
import { BUILTINS, featuresList, pluginState } from "./plugins.js";
import { deleteAccount, importAccount, listAccounts, maskedAccount, vendorPlugins } from "./vendors/accounts.js";
import { keyAction, keyModelsRoute, keysRoute } from "./callerkeys.js";
import { groupAction, groupsListRoute } from "./groupsapi.js";
import { heatmapRoute, modelPriceRoute, usageAction, usageRequestsRoute } from "./usageapi.js";
import { settingsAction } from "./settingsapi.js";
import { gatewayCallRoute, pluginsNpmRoute } from "./pagesapi.js";
import { idOf, pluginProviderListRoute, pluginProviderRoute } from "./pluginproviders.js";
import { conversationOf, turnOf } from "./conversations.js";
import { savedRoute } from "./savings.js";
import { extraRoute, targetFor } from "./extra.js";
import type { UsageRecord } from "./types.js";
import { markResponse } from "./icons.js";
import { presetByID } from "./presets.js";
import { hostedPackages, pageArrangeRoute, pageFramedRoute, pageOptionsRoute, pageReadRoute, pluginPagesRoute, serveHostedFile } from "./pluginhost.js";
import { maskingRoute } from "./maskingapi.js";
import { machinePage } from "./emptypages.js";
import { conversationsRoute } from "./conversations.js";
import { routeOf, traceOf } from "./sessionreads.js";
import { artifactsRoute, servePage } from "./artifacts.js";
import { ollamaChat, ollamaShow, ollamaTags, ollamaVersion } from "./ollama.js";
import { mcpHub } from "./mcphub.js";
import { searchRoute } from "./searchapi.js";
import { compatResponse } from "./uicompat.js";
import { listingsOf, registry } from "./marketplace.js";
import { VENDORS } from "./vendors/specs.js";
import { libraryRoute } from "./libraryapi.js";
import { issueKeyRoute, revokeKeyRoute } from "./issuedkeys.js";
import { statuslineRoute } from "./statusline.js";
import { loginRequired, loginRoute, logoutRoute, sameSecret, sessionOf, sessionRoute } from "./auth.js";
import { loginPage } from "./loginpage.js";
import { memoryMCP, memoryRoute } from "./memoryapi.js";
import { agentDeleteRoute, agentSyncRoute, librarySyncRoute, sessionSyncRoute } from "./syncapi.js";
import { accountModels, arrange, balance, keysAction, listModels, providerAction, revealKey } from "./providerapi.js";
import { loadSettings } from "./ui.js";
import type { Env, GatewayKey, Group, Protocol, Provider } from "./types.js";

const VERSION = "0.1.0-edge";

/** Paths that write the deployment's documents: they need a store that keeps them. */
const WRITE_PATHS = [
  "/api/provider",
  "/api/providers",
  "/api/groups",
  "/api/keys",
  "/api/caller-keys",
  "/api/settings",
  "/api/accounts",
  "/api/model-price",
  "/api/usage",
  "/api/masking",
  "/api/plugins/builtin",
  "/api/memory",
  "/api/sync/",
  "/api/artifacts",
  "/api/plugins/off",
  "/api/plugins/provider",
  "/api/agents/",
  "/api/sessions/reads",
  "/api/plugin-signin",
];

export interface AppContext {
  request: Request;
  env?: Record<string, string | undefined>;
  store?: Env["store"];
  upstream?: typeof fetch;
  now?: () => number;
  /** The platform's post-reply hook, passed through to the gateway. */
  waitUntil?: (promise: Promise<unknown>) => void;
}

export async function handle(ctx: AppContext): Promise<Response> {
  const req = ctx.request;
  const env: Env = {
    vars: ctx.env ?? {},
    store: ctx.store ?? missingStore(),
    upstream: ctx.upstream ?? fetch,
    now: ctx.now ?? Date.now,
    waitUntil: ctx.waitUntil,
  };
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";

  if (req.method === "OPTIONS") return preflight();

  try {
    return await route(req, env, path, url);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return json({ error: { message, type: "internal_error" } }, 500);
  }
}

async function route(req: Request, env: Env, path: string, url: URL): Promise<Response> {
  // Reads anyone may make: the pages agents ask for before they have a model.
  if (req.method === "GET" && (path === "/" || path === "/v1" || path === "/info")) {
    return json({
      name: "magpie",
      version: VERSION,
      runtime: "edgeone-cloud-functions",
      protocols: ["chat", "responses", "anthropic", "gemini"],
      docs: "https://github.com/LegspCpd/magpie-edge",
    });
  }
  // A provider's logo: the app asks for `<id>.svg` and the official assets
  // carry `<id>-color.svg`.
  const iconPath = /^\/icons\/([A-Za-z0-9._-]+)\.svg$/.exec(path);
  if (req.method === "GET" && iconPath) {
    const id = iconPath[1]!;
    // The assets carry `<id>-color.svg` for the vendors the app ships with, so
    // a plain `<id>.svg` is sent there first.
    if (!id.endsWith("-color")) {
      return new Response(null, { status: 302, headers: { location: `/icons/${id}-color.svg`, "cache-control": "public, max-age=86400" } });
    }
    // A request that reaches the function is one no asset answered: the
    // marketplace's own names get a mark drawn from their name.
    return markResponse(id.slice(0, -"-color".length));
  }
  if (req.method === "GET" && (path === "/favicon.ico" || path === "/apple-touch-icon.png" || path === "/favicon.png")) {
    // A browser asks for it before anything else; it is not the operator's.
    return new Response(null, { status: 204, headers: { "cache-control": "public, max-age=86400" } });
  }
  // An agent plugin's choice: which of this deployment's models the agent uses.
  const agentPick = /^\/api\/agents\/(?:connect\/)?([A-Za-z0-9._-]+)$/.exec(path);
  if (agentPick && req.method === "POST") {
    const body = await readJson(req);
    if (!body.ok) return json({ error: body.message }, body.status);
    const input = (body.value ?? {}) as Record<string, unknown>;
    const model = String(input["model"] ?? input["ref"] ?? input["value"] ?? "");
    const doc = ((await env.store.get("settings.json").catch(() => ({}))) ?? {}) as Record<string, unknown>;
    const agents = { ...((doc["agents"] ?? {}) as Record<string, unknown>) };
    agents[agentPick[1]!] = { model };
    await env.store.put("settings.json", { ...doc, agents });
    return json({ ok: true, agent: agentPick[1], model });
  }
  if (req.method === "GET" && path === "/api/build") {
    // Which build answers: the capabilities below are the ones added since the
    // first deployment, so a stale page (or a stale build) says so at once.
    return json({
      name: "magpie-edge",
      version: VERSION,
      runtime: "edgeone-cloud-functions",
      capabilities: [
        "login",
        "wire-apis",
        "key-pool",
        "affinity",
        "search",
        "issued-keys",
        "statusline",
        "memory-mcp",
        "library-sync",
        "artifacts",
        "otlp",
        "ollama",
        "plugins/listings",
        "ui-compat",
      ],
    });
  }
  if (req.method === "GET" && (path === "/healthz" || path === "/api/hello")) {
    return json({ ok: true, name: "magpie", version: VERSION });
  }

  // Who this browser is, if anyone: a signed-in session stands in for a key
  // below, and the gate further down decides what it may reach.
  const session = await sessionOf(env, req, env.now());
  const catalog = await loadCatalog(env);
  // A read is answered from the instance's own memory; only a write needs a
  // store that keeps it. Two POSTs read and never write (a key's secret, a
  // masking preview), and they answer as before.
  // POSTs that only read: a key's secret, a masking preview, a provider's
  // test or detection, a group's preview or history. None of them writes, so
  // a deployment with no persistent store answers them as before.
  const readOnlyPost =
    path === "/api/caller-keys/copy-key" ||
    path === "/api/masking/preview" ||
    path === "/api/provider/test" ||
    path === "/api/provider/detect" ||
    path === "/api/provider/models" ||
    path === "/api/provider/accountmodels" ||
    path === "/api/provider/balance" ||
    path === "/api/provider/key" ||
    path === "/api/groups/preview" ||
    path === "/api/groups/history" ||
    path === "/api/groups/found" ||
    path === "/api/groups/defaults" ||
    path === "/api/groups/first" ||
    path === "/api/groups/ofone";
  const writes =
    req.method !== "GET" && req.method !== "HEAD" && !readOnlyPost && WRITE_PATHS.some((prefix) => path.startsWith(prefix));
  if (env.store.persistent === false && writes) {
    return json(
      {
        error: "this deployment has no persistent store bound: set the Blob binding (edge/README.md) before changing providers, groups, keys or settings",
        code: "no_store",
      },
      503,
    );
  }
  // A signed-in browser is the operator: it carries a session, not a gateway
  // key, and asking it for one would lock the pages to anyone who has a key.
  const auth: { ok: boolean; status?: number; message?: string; caller?: Caller } = session
    ? { ok: true, caller: { token: "", agent: "admin", anonymous: false, admin: true } }
    : checkKey(req, catalog.keys, {
        allowAnonymous: env.vars["MAGPIE_ALLOW_ANONYMOUS"] === "1",
        adminToken: env.vars["MAGPIE_ADMIN_TOKEN"],
      });

  if (path === "/v1/models" || path === "/models") {
    // The list is readable without a key: an agent asks for it before its
    // first turn, and it holds no secret.
    return json(modelList(catalog.providers, catalog.groups, url));
  }
  // The admin's own account: the page to sign in on, the form it posts, the
  // session it can read, and the way out.
  if (req.method === "GET" && (path === "/login" || path === "/login/")) {
    // The app's own screen: official stylesheet, the bird, the accent button.
    return loginPage(req, loginRequired(env), url.searchParams.get("failed") === "1" ? "bad" : url.searchParams.get("wait") === "1" ? "wait" : "");
  }
  if (req.method === "POST" && path === "/login") {
    const answer = await loginRoute(env, req, env.now());
    const contentType = req.headers.get("content-type") ?? "";
    if (!contentType.includes("application/json")) {
      // The page's own form: a browser wants the page back, not JSON.
      return answer.ok
        ? new Response(null, { status: 303, headers: { location: "/", "set-cookie": answer.headers.get("set-cookie") ?? "" } })
        : new Response(null, { status: 303, headers: { location: "/login?failed=1" } });
    }
    return answer;
  }
  if ((req.method === "POST" || req.method === "GET") && path === "/logout") {
    return logoutRoute(req);
  }
  if (req.method === "GET" && path === "/api/session") {
    return sessionRoute(env, req, env.now());
  }

  if (loginRequired(env) && !session && needsLogin(path) && !adminTokenMatches(req, env)) {
    // The page's own boot script sends the browser to the form, so opening the
    // deployment lands on it instead of on a half-drawn window.
    if (path === "/boot.js") {
      return new Response('location.replace("/login");', {
        status: 200,
        headers: { "content-type": "application/javascript; charset=utf-8", "cache-control": "no-store" },
      });
    }
    // A browser gets the page; a program gets the reason.
    if ((req.headers.get("accept") ?? "").includes("text/html")) {
      return new Response(null, { status: 303, headers: { location: "/login", "cache-control": "no-store" } });
    }
    return json({ error: "sign in first: this deployment has an admin account", code: "login_required" }, 401);
  }

  if (req.method === "GET" && path === "/boot.js") {
    // The served page loads this before it paints (`window.bootPrefs`), and
    // `?key=` exchanges a token for the cookie its API calls carry. Behind the
    // login: a signed-out browser was already sent to the form above.
    return bootstrap(req);
  }

  // A page an agent published, served as itself (the page is the user's own).
  const pagePath = /^\/a\/([A-Za-z0-9-]+)$/.exec(path);
  if (req.method === "GET" && pagePath) return servePage(env, pagePath[1]);

  // A marketplace page plugin's own files, and the bridge its HTML asks for.
  // A sandboxed frame has an origin of its own and carries no session, so
  // these are served as what they are: a published package's static files,
  // with nothing of the operator's in them.
  if (req.method === "GET" && path.startsWith("/plugin-hosting/")) {
    return serveHostedFile(env, path.slice("/plugin-hosting/".length));
  }

  // The Ollama API, for a client that takes a custom endpoint only as one.
  if (req.method === "GET" && path === "/api/version") return ollamaVersion();
  if (req.method === "GET" && path === "/api/tags") return ollamaTags(catalog);
  if (req.method === "POST" && path === "/api/show") {
    const body = await readJson(req);
    if (!body.ok) return json({ error: body.message }, body.status);
    return ollamaShow(catalog, String((body.value as Record<string, unknown>).name ?? (body.value as Record<string, unknown>).model ?? ""));
  }
  if (req.method === "POST" && (path === "/api/chat" || path === "/api/generate")) {
    if (!auth.ok) return json({ error: auth.message ?? "unauthorized" }, auth.status ?? 401);
    return ollamaChat(req, env, catalog, auth.caller!, handleCompletion, path === "/api/generate");
  }

  const modelPath = /^\/(?:v1\/)?models\/(.+)$/.exec(path);
  if (req.method === "GET" && modelPath) {
    const asked = decodeURIComponent(modelPath[1]);
    const found = findModel(catalog.providers, asked);
    if (!found) return errorResponse("chat", 404, `no model is named ${asked}`);
    return json(found);
  }

  if (!auth.ok) return errorResponse(protocolOfPath(path), auth.status ?? 401, auth.message ?? "unauthorized", "authentication_error");

  // The endpoints beside chat: a vector, an audio stream, a transcript. The
  // vendor's own answer is handed back as it came.
  const extra = /^\/v1\/(embeddings|audio\/speech|audio\/transcriptions|images\/generations|rerank)$/.exec(path);
  if (req.method === "POST" && extra) {
    const named = extra[1]!;
    const endpoint = (named === "embeddings"
      ? "embeddings"
      : named === "audio/speech"
        ? "speech"
        : named === "audio/transcriptions"
          ? "transcriptions"
          : named === "images/generations"
            ? "images"
            : "rerank") as "embeddings" | "speech" | "transcriptions" | "images" | "rerank";
    const body = await readJson(req, 32 * 1024 * 1024);
    if (!body.ok) return json({ error: body.message }, body.status);
    const ref = String((body.value as Record<string, unknown>)["model"] ?? "");
    const target = targetFor(ref, catalog.providers);
    if (!target) return json({ error: `no provider serves ${ref}` }, 404);
    const forwarded = new Request(req.url, { method: "POST", headers: req.headers, body: JSON.stringify(body.value) });
    return extraRoute({ req: forwarded, env, target, endpoint });
  }
  // A signed-in browser is the operator: the same rights the admin token has.
  const caller: Caller = session ? { ...auth.caller!, admin: true } : auth.caller!;
  const admin = isAdmin(env, caller);

  // The four wire APIs.
  if (req.method === "POST" && (path === "/v1/chat/completions" || path === "/chat/completions")) {
    return handleCompletion(req, env, "chat", catalog, caller);
  }
  if (req.method === "POST" && (path === "/v1/responses" || path === "/responses")) {
    return handleCompletion(req, env, "responses", catalog, caller);
  }
  if (req.method === "POST" && (path === "/v1/messages" || path === "/messages")) {
    return handleCompletion(req, env, "anthropic", catalog, caller);
  }
  if (req.method === "POST" && path === "/v1/messages/count_tokens") {
    return countTokens(req);
  }
  const gemini = /^\/(?:v1beta|v1)\/models\/([^:]+):(generateContent|streamGenerateContent)$/.exec(path);
  if (req.method === "POST" && gemini) {
    const model = decodeURIComponent(gemini[1]);
    const body = await readJson(req);
    if (!body.ok) return errorResponse("gemini", body.status, body.message);
    const withModel = { ...(body.value as Record<string, unknown>), model, stream: gemini[2] === "streamGenerateContent" };
    const forwarded = new Request(req.url, {
      method: "POST",
      headers: req.headers,
      body: JSON.stringify(withModel),
    });
    return handleCompletion(forwarded, env, "gemini", catalog, caller);
  }

  // The web UI's reads, in the shapes `internal/gui` writes.
  if (req.method === "GET" && path === "/api/state") {
    return stateRoute(env, catalog, new URL(req.url).origin);
  }
  if (req.method === "GET" && path === "/api/settings") {
    return settingsRoute(env);
  }
  // `settings/<name>`: one switch per endpoint, answered with the whole
  // settings document, as the page assigns it.
  const settingsField = /^\/api\/settings\/([a-z][a-z0-9-]*)$/.exec(path);
  if (settingsField) {
    return settingsAction(settingsField[1], req, env, admin);
  }
  if (req.method === "POST" && path === "/api/settings") {
    // Settings are global: masking, sharing and the rest are every caller's.
    if (!admin) return json({ error: "only an admin token may change settings" }, 403);
    return settingsWrite(req, env);
  }
  if (req.method === "GET" && path === "/api/providers") {
    // An admin owns these headers and draws them in the editor; a gateway key
    // sees the names alone.
    return providersRoute(catalog, url, { revealHeaders: admin, env });
  }
  if (req.method === "GET" && path === "/api/providers/groups") {
    return groupsRoute(catalog);
  }
  if (req.method === "GET" && (path === "/api/models" || path === "/api/agent-models")) {
    return modelsRoute(catalog);
  }
  if (req.method === "GET" && path === "/api/plugins") {
    const settings = await loadSettings(env);
    // The built-ins of the gateway, then the marketplace's vendor plugins,
    // which this deployment serves as built-in adapters over imported sign-ins.
    // Every plugin in the marketplace is installed here — the twelve
    // subscriptions are served natively and four middleware are policy this
    // gateway runs; the rest say what they still need.
    const market = await registry(env);
    // A page package whose HTML this deployment serves — from its own
    // package, or drawn by `lib/pagepack.ts` — is one it runs.
    const hosted = await hostedPackages(env);
    // The subscription plugins: a provider adapter each, and the endpoints the
    // operator has pasted so far.
    const credentialed = new Set(Object.keys(((settings["pluginProviders"] ?? {}) as Record<string, unknown>)));
    const installed = market.registry.plugins
      .filter((entry) => typeof entry.package === "string" && entry.package.length > 0)
      .map((entry) => {
        const runs = entry.kind === "page" ? hosted.has(entry.package) : true;
        return {
        spec: entry.package,
        id: entry.package,
        // The provider id the gateway serves it under, when it serves it.
        providerId: VENDORS.find((vendor) => vendor.pkg === entry.package)?.id ?? idOf(entry.package),
        name: entry.name ?? entry.package,
        kind: entry.kind ?? "provider",
        summary: typeof entry.summary === "object" && entry.summary !== null ? entry.summary["en"] ?? "" : String(entry.summary ?? ""),
        version: "1.0.0",
        latest: "",
        autoUpdated: true,
        // A vendor switched off on the Plugins page is off here too.
        off: vendorOff(entry.package, ((settings["pluginsOff"] ?? {}) as Record<string, boolean>)),
        installed: true,
        // Installed is what the marketplace holds; ready is what this
        // deployment can actually run.
        ready: runs,
        why: runs ? "" : "this deployment draws no page for it yet",
        // A subscription plugin serves once the operator pastes the endpoint
        // their own account carries; the adapter is here either way.
        // A page is ready when there is something to serve for it; a
        // subscription plugin serves once the operator pastes the endpoint
        // their own account carries (its adapter is here either way), and an
        // agent plugin serves its row and the model it routes by.
        ...(!entry.kind || entry.kind === "provider" ? { needsBase: !credentialed.has(entry.package) } : {}),
        };
      });

    return json({
      plugins: [
        ...installed,
        ...BUILTINS.map((plugin) => ({
          // The page names a plugin by its `spec`; a built-in's is its id.
          spec: `builtin:${plugin.id}`,
          id: plugin.id,
          name: plugin.name,
          kind: plugin.kind,
          summary: plugin.summary,
          version: "1",
          // Shipped with the deployment: there is nothing to update.
          latest: "",
          autoUpdated: true,
          off: !pluginState([plugin], settings)[plugin.id]?.enabled,
          builtin: true,
          installed: true,
          // Shipped with the deployment: it runs here.
          ready: true,
          why: "",
          ...pluginState([plugin], settings)[plugin.id],
        })),
      ],
    });
  }
  if (req.method === "GET" && path === "/api/plugins/listings") {
    // Discover's list: magpie-community's registry, every plugin in it, with
    // the ones this deployment implements marked as installed.
    const settings = await loadSettings(env);
    const off = (settings["pluginsOff"] ?? {}) as Record<string, boolean>;
    const served = new Set(VENDORS.filter((vendor) => !vendor.unavailable && off[vendor.id] !== true).map((vendor) => vendor.pkg));
    const fresh = await registry(env);
    const lang = (typeof settings["language"] === "string" && settings["language"]) || (req.headers.get("accept-language") ?? "en").split(",")[0]?.split("-")[0] || "en";
    const listings = listingsOf(fresh.registry, served, lang);
    return json({
      listings,
      // True when the registry is the copy this build carries, not a fresh read.
      stale: fresh.stale,
      total: listings.length,
      builtin: listings.filter((listing) => listing.builtin).length,
    });
  }
  if (req.method === "GET" && path === "/api/plugins/npm") {
    return pluginsNpmRoute(url);
  }
  // A subscription plugin's own endpoint and credential: the routing half of
  // what its adapter does in magpie's host.
  if (path === "/api/plugins/provider") {
    if (req.method === "GET") return pluginProviderListRoute(env);
    return pluginProviderRoute(env, req, admin);
  }
  if (req.method === "GET" && path === "/api/plugin-pages") {
    return pluginPagesRoute(env);
  }
  if (req.method === "POST" && path === "/api/plugin-pages/read") {
    return pageReadRoute(env, req);
  }
  if (path === "/api/plugin-pages/options") {
    return pageOptionsRoute(env, req);
  }
  if (req.method === "POST" && path === "/api/plugin-pages/arrange") {
    if (!admin) return json({ error: "only an admin token may rearrange pages" }, 403);
    return pageArrangeRoute(env, req);
  }
  if (req.method === "POST" && path === "/api/plugin-pages/framed") {
    return pageFramedRoute();
  }
  if (req.method === "GET" && path === "/api/plugin-panels") {
    // A panel is a plugin's own card inside magpie's pages; a hosted page
    // here draws its own, so there are none.
    return json([]);
  }
  if (req.method === "GET" && path === "/api/gateway/call") {
    return gatewayCallRoute(env, url, (limit) => recentRows(env, limit));
  }
  // The Plugins page's feature list: what is on, and what cannot run here.
  if (path === "/api/plugins/builtin") {
    if (req.method === "GET") return json(featuresList(await loadSettings(env)));
    if (!admin) return json({ error: "only an admin token may change plugins" }, 403);
    const body = await readJson(req);
    if (!body.ok) return json({ error: { message: body.message } }, body.status);
    const input = body.value as { id?: string; on?: boolean; config?: unknown };
    const settings = await loadSettings(env);
    const chosen = { ...((settings["builtinsOn"] ?? {}) as Record<string, boolean>) };
    if (typeof input.id === "string" && typeof input.on === "boolean") chosen[input.id] = input.on;
    const next = { ...settings, builtinsOn: chosen } as typeof settings;
    await (await import("./settings.js")).saveSettings(env.store, next);
    return json(featuresList(next));
  }
  if (req.method === "POST" && path === "/api/plugins/off") {
    // The Plugins page switches a vendor plugin off (and on again).
    if (!admin) return json({ error: "only an admin token may change plugins" }, 403);
    const body = await readJson(req);
    if (!body.ok) return json({ error: { message: body.message } }, body.status);
    const input = body.value as { spec?: unknown; off?: unknown };
    const spec = typeof input.spec === "string" ? input.spec : "";
    if (!spec) return json({ error: "no plugin named" }, 400);
    const settings = await loadSettings(env);
    const off = { ...((settings["pluginsOff"] ?? {}) as Record<string, boolean>) };
    if (input.off === true) off[spec] = true;
    else delete off[spec];
    const next = { ...settings, pluginsOff: off } as typeof settings;
    await (await import("./settings.js")).saveSettings(env.store, next);
    return json({ plugins: Object.keys(off), jsRoutings: [] });
  }
  if (req.method === "GET" && path === "/api/plugins/agents") {
    // Agent plugins: none, this deployment installs no agents.
    return json([]);
  }
  if (req.method === "GET" && path === "/api/accounts") {
    const accounts = await listAccounts(env.store);
    return json({ accounts: accounts.map(maskedAccount), vendors: vendorPlugins() });
  }
  if (req.method === "POST" && path === "/api/accounts/import") {
    if (!admin) return json({ error: "only an admin token may import an account" }, 403);
    const body = await readJson(req);
    if (!body.ok) return json({ error: { message: body.message } }, body.status);
    const result = await importAccount(env.store, body.value as import("./vendors/accounts.js").ImportInput, env.now());
    if (!result.ok) return json({ error: result.error }, result.status ?? 400);
    return json({ account: maskedAccount(result.account!) });
  }
  const accountDelete = /^\/api\/accounts\/([^/]+)\/([^/]+)$/.exec(path);
  if (req.method === "DELETE" && accountDelete) {
    if (!admin) return json({ error: "only an admin token may delete an account" }, 403);
    const removed = await deleteAccount(env.store, decodeURIComponent(accountDelete[1]), decodeURIComponent(accountDelete[2]));
    return removed ? json({ ok: true }) : json({ error: "no such account" }, 404);
  }
  if (req.method === "GET" && path === "/api/groups") {
    return groupsListRoute(catalog);
  }
  const groupActionPath = /^\/api\/groups\/([a-z]+)$/.exec(path);
  if (req.method === "POST" && groupActionPath && groupActionPath[1] !== "template" && groupActionPath[1] !== "patterns") {
    return groupAction(groupActionPath[1], req, env.store, { ...catalog, recent: (limit) => recentRows(env, limit) }, admin);
  }
  if (req.method === "GET" && (path === "/api/groups/template" || path === "/api/groups/patterns")) {
    // The Routing page offers templates and saved matching patterns; this
    // deployment derives neither, and an empty list is the honest answer.
    return json({ templates: [], patterns: [] });
  }
  if (req.method === "GET" && path === "/api/keys") {
    return json({ keys: catalog.keys.map(maskKey) });
  }
  // The Gateway page's key list and its actions (`caller-keys` in
  // internal/gui/assets/plugins/gateway/keys.js).
  if (req.method === "GET" && path === "/api/caller-keys") {
    return keysRoute(env, catalog);
  }
  if (req.method === "GET" && path === "/api/caller-keys/models") {
    return keyModelsRoute(catalog, catalog.providers, catalog.groups);
  }
  const callerKeyAction = /^\/api\/caller-keys\/([a-z-]+)$/.exec(path);
  if (req.method === "POST" && callerKeyAction) {
    return keyAction(callerKeyAction[1], req, env, catalog, admin);
  }
  if (path === "/statusline") {
    return statuslineRoute(req, url, (limit) => recentRows(env, limit));
  }
  if (path === "/v1/magpie/keys" || path.startsWith("/v1/magpie/keys/")) {
    const id = path.startsWith("/v1/magpie/keys/") ? decodeURIComponent(path.slice("/v1/magpie/keys/".length)) : "";
    if (req.method === "DELETE") return revokeKeyRoute(env, id, catalog.storedKeys ?? [], admin);
    return issueKeyRoute(env, req, caller, catalog.storedKeys ?? [], admin);
  }
  // The Library page's own reads and writes: the document a machine applies.
  if (path === "/api/library" || path.startsWith("/api/library/")) {
    return libraryRoute(env, req, path.slice("/api/".length));
  }
  if (path === "/api/search") {
    return searchRoute(env, req, url, admin);
  }
  if (path === "/api/artifacts") {
    return artifactsRoute(env, req, url, admin);
  }
  if (req.method === "GET" && path === "/v1/magpie/quotas") {
    // No subscription allowance is read here: a deployment pools keys, and a
    // key's balance is asked for by its provider (provider/balance).
    return json({ quotas: [], at: env.now() });
  }
  if (req.method === "GET" && path === "/v1/magpie/route") {
    return routeOf(url, { recent: (limit) => recentRows(env, limit) });
  }
  if (req.method === "GET" && path === "/v1/magpie/trace") {
    return traceOf(url, { recent: (limit) => recentRows(env, limit) });
  }
  if (req.method === "GET" && path === "/v1/magpie/concurrency") {
    return json({ concurrency: 0, queued: 0 });
  }
  if (req.method === "GET" && path === "/v1/magpie/limit") {
    const budget = caller.key?.budget ?? {};
    return json({ requests: caller.key?.maxRequests ?? 0, used: caller.key?.used ?? 0, tokens: budget.tokens ?? 0, cost: budget.cost ?? 0 });
  }
  if (req.method === "GET" && path === "/api/status") {
    return json({ version: VERSION, providers: catalog.providers.length, groups: catalog.groups.length, keys: catalog.keys.length });
  }
  if (req.method === "GET" && (path === "/v1/magpie/usage" || path === "/api/usage")) {
    const rows = await recentRows(env);
    return json({ summary: summarise(rows), requests: rows.slice(-100).reverse() });
  }
  // The Usage page: its heatmap, a model's price, and the switches that make
  // sense over a ledger in Blob.
  if (req.method === "GET" && (path === "/api/usage/heatmap" || path === "/api/usage/heatmap/")) {
    const own = ((await env.store.get("prices.json").catch(() => undefined)) as Record<string, { input: number; output: number; cacheRead?: number }> | undefined) ?? {};
    return heatmapRoute({ recent: (limit) => recentRows(env, limit) }, url, own);
  }
  if (req.method === "GET" && path === "/api/usage/requests") {
    const own = ((await env.store.get("prices.json").catch(() => undefined)) as Record<string, { input: number; output: number; cacheRead?: number }> | undefined) ?? {};
    return usageRequestsRoute({ recent: (limit) => recentRows(env, limit) }, url, own);
  }
  if (path === "/api/model-price") {
    return modelPriceRoute(env, req, url, admin);
  }
  const usageActionPath = /^\/api\/usage\/([a-z/-]+)$/.exec(path);
  if (req.method === "POST" && usageActionPath) {
    return usageAction(usageActionPath[1], req, env, admin);
  }

  // The Providers page's write side. The page calls one path per action
  // (`provider/save`, `provider/delete`, `provider/test`, in app.js), and the
  // Go app serves them through one dispatch; both spellings land here.
  const providerActionPath = /^\/api\/provider(?:\/(save|delete|test|detect|move))?$/.exec(path);
  const pool = {
    ...catalog,
    sourceOf: (id: string): string | undefined => {
      // An imported account is layered above MAGPIE_PROVIDERS, so when both
      // carry the id the account is what serves it. Which ids those are is
      // recorded by the catalog, never guessed from a provider's shape.
      if (catalog.accountProviders?.includes(id)) return "an imported account";
      const named = (env.vars["MAGPIE_PROVIDERS"] ?? "")
        .split(",")
        .map((entry) => entry.split("=")[0]?.trim())
        .filter(Boolean);
      if (named.includes(id)) return "MAGPIE_PROVIDERS";
      // A marketplace plugin's card is this build's, and the store fills it in.
      if (catalog.subscriptionProviders?.includes(id)) return undefined;
      if (catalog.providers.some((provider) => provider.id === id)) return "an imported account";
      return undefined;
    },
  };
  if (req.method === "POST" && providerActionPath) {
    const action = providerActionPath[1];
    if (!action) return providerAction(req, env, caller, pool, admin);
    const body = await readJson(req);
    if (!body.ok) return json({ error: { message: body.message } }, body.status);
    const withAction = { ...(body.value as Record<string, unknown>), action };
    return providerAction(jsonRequest(req, withAction), env, caller, pool, admin);
  }
  if (req.method === "POST" && path === "/api/provider/models") {
    return listModels(req, env, catalog);
  }
  if (req.method === "POST" && path === "/api/provider/accountmodels") {
    return accountModels(req, catalog);
  }
  if (req.method === "POST" && path === "/api/provider/balance") {
    return balance(req, env, catalog, admin);
  }
  if (req.method === "POST" && path === "/api/provider/key") {
    return revealKey(req, env, catalog, admin);
  }
  const keysActionPath = /^\/api\/keys\/(import|rename|replace|remove)$/.exec(path);
  if (req.method === "POST" && keysActionPath) {
    return keysAction(keysActionPath[1], req, env, { ...catalog, sourceOf: (id: string) => (catalog.accountProviders?.includes(id) ? "an imported account" : "MAGPIE_PROVIDERS") }, admin);
  }
  if (req.method === "POST" && path === "/api/providers/arrange") {
    return arrange(req, env, catalog, admin);
  }

  // Writes: a provider, a group or a key, kept in the store the gateway reads.
  if (req.method === "POST" && path === "/api/providers") return writeProvider(req, env, catalog, caller, admin);
  if (req.method === "POST" && (path === "/api/groups" || path === "/api/groups/save")) {
    if (catalog.unknown) return storeUnknown();
    return writeGroup(req, env, catalog, caller, admin);
  }
  if (req.method === "POST" && path === "/api/keys") return writeKey(req, env, catalog, caller, admin);
  const deleteProvider = /^\/api\/providers\/([^/]+)$/.exec(path);
  if (req.method === "DELETE" && deleteProvider) return deleteProviderRoute(env, catalog, caller, decodeURIComponent(deleteProvider[1]), admin);

  // The state a machine keeps for itself, held here so another machine (or the
  // same one after a reinstall) can apply it: agents' configs, the library,
  // and the agents' own session rows.
  if (path.startsWith("/api/sync/")) {
    // A machine's own state — an agent's config, MCP servers' headers and env,
    // sessions — is the operator's: a gateway key reads and writes none of it.
    if (!admin) return json({ error: "only an admin token may read or change a machine's synced state" }, 403);
    const rest = path.slice("/api/sync/".length);
    if (rest === "library") return librarySyncRoute(env, req, admin);
    if (rest === "sessions") return sessionSyncRoute(env, req, admin);
    if (rest === "agents") return agentSyncRoute(env, req, "", admin);
    if (rest.startsWith("agents/")) {
      const id = decodeURIComponent(rest.slice("agents/".length));
      if (req.method === "DELETE") return agentDeleteRoute(env, id, admin);
      return agentSyncRoute(env, req, id, admin);
    }
    return json({ error: `no sync route ${rest}` }, 404);
  }

  // One MCP server for every agent: the tools this deployment offers.
  if (path === "/mcp") {
    return mcpHub(env, req, catalog, { admin: admin }, env.store.persistent !== false);
  }

  // Memory: the notes an agent keeps, over MCP and for the page.
  if (path === "/mcp/memory") {
    // The MCP server's reads (tools/list, memory_search) answer on a
    // deployment with no store; only memory_add is refused, where it is asked.
    return memoryMCP(env, req, admin, env.store.persistent !== false);
  }
  if (path === "/api/memory" || path.startsWith("/api/memory/")) {
    return memoryRoute(env, req, url, admin);
  }

  // A plugin's sign-in, as the Add sheet drives it: the vendor's own page gave
  // the operator a key (or a cookie), and this is where it is handed over.
  if (req.method === "POST" && (path === "/api/plugin-signin" || path === "/api/plugin-signin/prompt")) {
    const body = await readJson(req);
    if (!body.ok) return json({ error: body.message }, body.status);
    const input = (body.value ?? {}) as { provider?: unknown; key?: unknown; cookie?: unknown; value?: unknown };
    // The first ask is the sheet deciding what to draw; there is nothing to
    // ask the operator beyond the key field itself.
    if (path.endsWith("/prompt")) {
      if (input.key === undefined && input.value === undefined) return json({});
      return json({ ok: true, inputs: {} });
    }
    const provider = String(input.provider ?? "");
    const vendor = (await import("./vendors/specs.js")).vendorByID(provider);
    if (!vendor) {
      return json(
        {
          error: `${provider} is a marketplace plugin without a bespoke adapter here: add it from 供应商 with the Base URL and key its account uses, and it serves from then on`,
          code: "no_endpoint",
        },
        409,
      );
    }
    const credential = typeof input.key === "string" && input.key ? input.key : String(input.cookie ?? "");
    if (!credential) return json({ error: "paste the key (or cookie) the vendor's page gave you" }, 400);
    const { importAccount } = await import("./vendors/accounts.js");
    const done = await importAccount(
      env.store,
      vendor.importKind === "cookie" ? { vendor: vendor.id, cookie: credential } : { vendor: vendor.id, key: credential },
      env.now(),
    );
    if (!done.ok) return json({ error: done.error ?? "that credential was not taken" }, done.status ?? 400);
    return json({ state: "done", agent: vendor.id, user: done.account?.label ?? vendor.name, token: true });
  }

  // What routing saved, as the sidebar card and the groups panel ask for it.
  if (req.method === "GET" && path === "/api/groups/saved") {
    return savedRoute(env, url.searchParams.get("period") ?? "30d");
  }

  // The Sessions page: the conversations this gateway served, grouped by the
  // session each call named. A machine would read files here; this deployment
  // reads its own ledger, and says so in the shape the page draws.
  if (req.method === "GET" && path === "/api/sessions/manage") {
    const only = url.searchParams.get("agent") ?? "";
    const rows = (await recentRows(env, 3000)).filter((row) => row.session && (!only || row.agent === only));
    const bySession = new Map<string, UsageRecord[]>();
    for (const row of rows) {
      const id = row.session ?? "";
      bySession.set(id, [...(bySession.get(id) ?? []), row]);
    }
    const settings = await loadSettings(env);
    const template = sessionTitleTemplate(settings);
    const sessions = [...bySession].map(([id, turns]) => {
      turns.sort((a, b) => a.at - b.at);
      const last = turns[turns.length - 1]!;
      const model = `${last.provider}/${last.model}`;
      const built = conversationOf(id, turns.map(turnOf), template);
      return {
        id,
        agent: last.agent ?? "",
        cwd: "",
        // A session this deployment served has no file and no resume line:
        // what it has is the turns, which is what the page's cards show.
        title: built.title,
        last: last.at,
        gateway: true,
        deletable: false,
        permanent: true,
        uses: turns.length,
        messages: turns.length,
        models: [model],
        provider: last.provider,
        tokens: turns.reduce((sum, row) => sum + (row.inTokens ?? 0) + (row.outTokens ?? 0), 0),
      };
    });
    const known = await (await import("./agentpack.js")).agentEntries(env);
    const agentsHere = [...new Set(rows.map((row) => row.agent ?? ""))].filter(Boolean);
    return json({
      agent: only || agentsHere[0] || "",
      home: "",
      sessions: sessions.sort((a, b) => b.last - a.last),
      agents: agentsHere.map((id) => ({
        id,
        name: known.find((agent) => agent.id === id)?.name ?? id,
        // What the page's chip prints beside the name.
        count: sessions.filter((session) => session.agent === id).length,
        sessions: sessions.filter((session) => session.agent === id).length,
        turns: sessions.filter((session) => session.agent === id).reduce((sum, session) => sum + session.uses, 0),
      })),
      more: false,
      trash: [],
    });
  }

  // Which agents' own session history the window may read. A deployment keeps
  // none of an agent's files, so the rows are the agents it knows and the
  // choice is kept for whoever runs them.
  if (path === "/api/sessions/reads") {
    let settings = await loadSettings(env);
    let held = (settings["sessionReads"] ?? {}) as { asked?: unknown; all?: unknown; agents?: unknown };
    if (req.method === "POST" && admin) {
      const body = await readJson(req);
      if (!body.ok) return json({ error: body.message }, body.status);
      const input = (body.value ?? {}) as { all?: unknown; agents?: unknown };
      const chosen = (held.agents && typeof held.agents === "object" ? held.agents : {}) as Record<string, boolean>;
      const agents = { ...chosen, ...((input.agents && typeof input.agents === "object" ? input.agents : {}) as Record<string, boolean>) };
      const next = { asked: true, all: input.all === true ? true : held.all === true, agents };
      await (await import("./settings.js")).saveSettings(env.store, { ...settings, sessionReads: next });
      held = next;
    }
    const chosen = (held.agents && typeof held.agents === "object" ? held.agents : {}) as Record<string, boolean>;
    const known = await (await import("./agentpack.js")).agentEntries(env);
    return json({
      asked: held.asked === true,
      all: held.all === true,
      gateway: false,
      found: known.slice(0, 40).map((agent) => ({ agent: agent.id, name: agent.name, on: chosen[agent.id] === true })),
    });
  }

  // The sessions this gateway served itself: rebuilt from the ledger, never
  // from an agent's files.
  if (req.method === "GET" && (path === "/api/sessions" || path === "/api/sessions/one")) {
    return conversationsRoute(url, (limit) => recentRows(env, limit), sessionTitleTemplate(await loadSettings(env)));
  }

  // The masking page: its allow list and a preview of what a request carries.
  const maskingAction = /^\/api\/masking\/([a-z]+)$/.exec(path);
  if (maskingAction) return maskingRoute(maskingAction[1], req, env, admin);

  // A page whose content lives on someone's machine: an empty read, or a
  // write that says which machine it would need.
  if (path.startsWith("/api/")) {
    const machine = machinePage(path.slice("/api/".length), req.method);
    if (machine) return machine;
    // The app's own pages ask for a great deal a gateway does not keep: each
    // gets the empty shape it reads, so the page draws instead of showing an
    // error.
    return compatResponse(path.slice("/api/".length), req.method);
  }

  return json({ error: { message: `no route for ${req.method} ${path}`, type: "not_found" } }, 404);
}

function protocolOfPath(path: string): Protocol {
  if (path.startsWith("/v1/messages")) return "anthropic";
  if (path.startsWith("/responses") || path === "/v1/responses") return "responses";
  if (path.includes(":generateContent")) return "gemini";
  return "chat";
}

function modelList(providers: Provider[], groups: Group[], url: URL): unknown {
  // `?kind=` asks for the embedding and rerank models a vendor serves beside
  // its chat ones; this deployment serves chat models, so a kind it has none
  // of is an empty list rather than every model it does have (upstream #10417).
  const kind = (url.searchParams.get("kind") ?? "").toLowerCase();
  if (kind && kind !== "chat" && kind !== "text") return { object: "list", data: [] };
  const data: Record<string, unknown>[] = [];
  const created = 0;
  for (const provider of providers) {
    if (!provider.enabled) continue;
    for (const model of provider.models) {
      data.push({
        id: `${provider.id}/${model.id}`,
        object: "model",
        created,
        // The vendor's own owner when its list named one: a client that calls
        // `owned_by/id` finds it here (upstream #10180).
        owned_by: model.ownedBy ?? provider.id,
        name: model.name ?? model.id,
      });
    }
  }
  // A group whose members are all switched off serves nothing, so it is not
  // offered as a model (upstream #7602).
  const serves = (member: string): boolean => {
    if (member.startsWith("group/")) {
      const inner = groups.find((group) => group.id === member.slice("group/".length));
      return inner ? inner.members.some(serves) : false;
    }
    const [providerId, modelId] = member.split("/");
    const provider = providers.find((entry) => entry.id === providerId);
    return Boolean(provider?.enabled && (!modelId || provider.models.some((model) => model.id === modelId)));
  };
  for (const group of groups) {
    if (!group.members.some(serves)) continue;
    data.push({ id: `group/${group.id}`, object: "model", created, owned_by: "group", name: group.name ?? group.id });
  }
  // Claude Code asks with a `limit` and reads `data`; Gemini CLI reads `models`.
  if (url.searchParams.get("format") === "gemini") {
    return { models: data.map((entry) => ({ name: `models/${entry.id}`, displayName: entry.name })) };
  }
  return { object: "list", data };
}

function findModel(providers: Provider[], ref: string): unknown | undefined {
  const slash = ref.indexOf("/");
  if (slash <= 0) return undefined;
  const provider = providers.find((p) => p.id === ref.slice(0, slash));
  const model = ref.slice(slash + 1);
  if (!provider || !provider.models.some((m) => m.id === model)) return undefined;
  return { id: ref, object: "model", created: 0, owned_by: provider.id };
}

function maskProvider(provider: Provider): Record<string, unknown> {
  return {
    id: provider.id,
    name: provider.name,
    api: provider.api,
    base: provider.base,
    enabled: provider.enabled,
    models: provider.models,
    key: provider.key ? `${provider.key.slice(0, 4)}…${provider.key.slice(-4)}` : "",
  };
}

function maskKey(key: GatewayKey): Record<string, unknown> {
  return {
    id: key.id,
    name: key.name,
    agent: key.agent,
    enabled: key.enabled,
    models: key.models,
    maxRpm: key.maxRpm,
    maxRequests: key.maxRequests,
    used: key.used ?? 0,
    token: `${key.token.slice(0, 6)}…`,
  };
}

async function writeProvider(
  req: Request,
  env: Env,
  catalog: { providers: Provider[]; groups: Group[]; storedProviders?: Provider[] },
  caller: Caller,
  admin: boolean,
): Promise<Response> {
  if (!admin) return errorResponse("chat", 403, "only an admin token may write providers", "permission_error");
  void caller;
  const body = await readJson(req);
  if (!body.ok) return json({ error: { message: body.message } }, body.status);
  const input = body.value as Partial<Provider> & { preset?: string };
  const id = input.id ?? input.preset;
  if (!id) return json({ error: { message: "a provider needs an id or a preset" } }, 400);
  const existing = catalog.providers.find((p) => p.id === id);
  // A preset brings its own address, protocol and auth: the Add sheet names
  // one and sends the key, and the editor sends a base when it has one.
  const preset = presetByID(typeof input.preset === "string" ? input.preset : id) ?? presetByID(id);
  const provider: Provider = {
    id,
    name: input.name ?? existing?.name ?? preset?.name ?? id,
    base: input.base ?? existing?.base ?? preset?.base ?? {},
    api: input.api ?? existing?.api ?? preset?.api ?? "chat",
    key: input.key ?? existing?.key,
    auth: input.auth ?? existing?.auth ?? preset?.auth,
    headers: input.headers ?? existing?.headers,
    models: input.models ?? existing?.models ?? (preset ? preset.models.map((model) => ({ id: model })) : []),
    enabled: input.enabled !== false,
  };
  // A provider that cannot answer is not switched on: the marketplace's
  // plugins arrive with no endpoint, and the switch that would turn one on
  // without one is answered with what it is waiting for.
  const switchingOn = existing !== undefined && input.enabled === true;
  if (switchingOn && provider.enabled && !(provider.base[provider.api] ?? "").trim()) {
    return json(
      { error: { message: "this provider has no endpoint yet: set its Base URL (and a key) before switching it on" }, code: "no_endpoint" },
      400,
    );
  }
  // What is written is the store's own list: the marketplace's cards and the
  // environment's providers are the build's, not the store's.
  const next = [...(catalog.storedProviders ?? []).filter((p) => p.id !== id), provider];
  await env.store.put("providers.json", next);
  return json({ provider: maskProvider(provider) });
}

async function deleteProviderRoute(env: Env, catalog: { providers: Provider[] }, caller: Caller, id: string, admin: boolean): Promise<Response> {
  if (!admin) return json({ error: { message: "only an admin token may delete providers" } }, 403);
  void caller;
  const next = catalog.providers.filter((p) => p.id !== id);
  await env.store.put("providers.json", next);
  return json({ ok: true, deleted: id });
}

async function writeGroup(req: Request, env: Env, catalog: { groups: Group[] }, caller: Caller, admin: boolean): Promise<Response> {
  if (!admin) return json({ error: { message: "only an admin token may write groups" } }, 403);
  void caller;
  const body = await readJson(req);
  if (!body.ok) return json({ error: { message: body.message } }, body.status);
  const input = body.value as Partial<Group> & { members?: unknown };
  // The page sends a member as "provider/model", or as the pair it drew the
  // chip from ({provider, model}); both mean the same ref.
  if (Array.isArray(input.members)) {
    input.members = input.members
      .map((member) => {
        if (typeof member === "string") return member;
        if (member && typeof member === "object") {
          const pair = member as { provider?: string; model?: string; id?: string };
          if (pair.id) return pair.id;
          if (pair.provider && pair.model) return `${pair.provider}/${pair.model}`;
        }
        return "";
      })
      .filter((member): member is string => member.length > 0);
  }
  if (!input.id || !Array.isArray(input.members)) return json({ error: { message: "a group needs an id and members" } }, 400);
  const group: Group = {
    id: input.id,
    name: input.name,
    members: input.members,
    routing: input.routing ?? "smart",
    stays: input.stays ?? "auto",
  };
  const next = [...catalog.groups.filter((g) => g.id !== group.id), group];
  await env.store.put("groups.json", next);
  return json({ group });
}

async function writeKey(req: Request, env: Env, catalog: { keys: GatewayKey[] }, caller: Caller, admin: boolean): Promise<Response> {
  if (!admin) return json({ error: { message: "only an admin token may write keys" } }, 403);
  void caller;
  const body = await readJson(req);
  if (!body.ok) return json({ error: { message: body.message } }, body.status);
  const input = body.value as Partial<GatewayKey>;
  const token = input.token ?? `magpie-${randomToken()}`;
  const key: GatewayKey = {
    id: input.id ?? token.slice(0, 12),
    token,
    name: input.name,
    agent: input.agent,
    enabled: input.enabled !== false,
    models: input.models,
    maxRpm: input.maxRpm,
    maxRequests: input.maxRequests,
    used: 0,
    createdAt: Date.now(),
  };
  const next = [...catalog.keys.filter((k) => k.token !== token), key];
  await env.store.put("keys.json", next);
  // The token is shown once: the list masks it afterwards.
  return json({ key: { ...maskKey(key), token } });
}

/**
 * The paths an admin account stands in front of: the pages' API, the machine's
 * synced state, the MCP servers and the reads a client makes about magpie
 * itself. The wire APIs an agent calls are not here — an agent has no browser
 * to sign in with, and its gateway key is what admits it.
 */
export function needsLogin(path: string): boolean {
  // The status line belongs to the agent that asks, with its own key.
  if (path === "/statusline") return false;
  if (path.startsWith("/api/")) return true;
  if (path === "/mcp" || path.startsWith("/mcp/")) return true;
  if (path.startsWith("/v1/magpie/")) return true;
  if (path === "/boot.js") return true;
  // A hosted page's files are a published package's own HTML and scripts: a
  // sandboxed frame has an origin of its own and sends no cookie, and nothing
  // in them is the operator's.
  return false;
}

/** `middleware-session-title`'s template, when the operator set one. */
function sessionTitleTemplate(settings: Awaited<ReturnType<typeof loadSettings>>): string {
  const middleware = (settings["middleware"] ?? {}) as Record<string, unknown>;
  const rule = (middleware["sessionTitle"] ?? {}) as Record<string, unknown>;
  return typeof rule["template"] === "string" ? rule["template"] : "";
}

function adminTokenMatches(req: Request, env: Env): boolean {
  const admin = env.vars["MAGPIE_ADMIN_TOKEN"] ?? "";
  if (!admin) return false;
  return sameSecret(tokenOf(req), admin);
}

function isAdmin(env: Env, caller: Caller, sessioned = false): boolean {
  if (sessioned) return true;
  const admin = env.vars["MAGPIE_ADMIN_TOKEN"];
  if (caller.admin) return true;
  if (admin) return caller.token === admin;
  // Only an admin flag the store holds can say otherwise: the operator
  // switched this key's admin off on the Gateway page.
  if (caller.key?.admin === false) return false;
  return !caller.anonymous;
}

/**
 * `GET /boot.js` — what the page reads before it paints (`window.bootPrefs`),
 * and the exchange that lets a browser's page speak for a key: with
 * `?key=<token>` the answer sets the `magpie_key` cookie the API reads.
 */
function bootstrap(req: Request): Response {
  const key = new URL(req.url).searchParams.get("key") ?? "";
  const prefs = {
    web: true,
    gateway: true,
    gatewayWhy: "this deployment serves a gateway only: there is no local machine for agents, sessions or the library",
    version: VERSION,
    theme: "system",
    lang: "",
  };
  const script = `window.bootPrefs = ${JSON.stringify(prefs)};`;
  const headers: Record<string, string> = {
    "content-type": "application/javascript; charset=utf-8",
    "cache-control": "no-store",
  };
  if (key) {
    headers["set-cookie"] = `magpie_key=${encodeURIComponent(key)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`;
  }
  return new Response(script, { status: 200, headers });
}

function storeUnknown(): Response {
  return json(
    {
      error: "the stored configuration could not be read, so nothing was written: writing now would drop what it holds",
      code: "store_unknown",
    },
    503,
  );
}

/** The same request with its body replaced: the page's action paths carry it in the body. */
function jsonRequest(req: Request, body: Record<string, unknown>): Request {
  return new Request(req.url, {
    method: "POST",
    headers: req.headers,
    body: JSON.stringify(body),
  });
}

async function countTokens(req: Request): Promise<Response> {
  const body = await readJson(req);
  if (!body.ok) return errorResponse("anthropic", body.status, body.message);
  const ir = parse("anthropic", body.value);
  const text_ = [...ir.system, ...ir.messages.flatMap((message) => message.parts.map((part) => (part.type === "text" ? part.text : "")))].join("\n");
  // A character estimate: Claude Code only needs a number, and the real
  // count is the vendor's (the Go gateway asks it upstream).
  const tokens = Math.max(1, Math.ceil(text_.length / 4));
  const usage: IrUsage = { input: tokens };
  void usage;
  return json({ input_tokens: tokens });
}

function missingStore(): Env["store"] {
  const message = "no store is bound: set the MAGPIE_BLOB binding (see edge/README.md)";
  return {
    async get() {
      return undefined;
    },
    async put() {
      void message;
    },
    async append() {},
    async tail() {
      return [];
    },
    async list() {
      return [];
    },
  };
}

function randomToken(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function preflight(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS",
      "access-control-allow-headers": "authorization,content-type,x-api-key,x-goog-api-key,anthropic-version,anthropic-beta",
      "access-control-max-age": "86400",
    },
  });
}

export { text, resolveModel };

/** Whether a marketplace package is switched off, by its provider id or its package name. */
function vendorOff(pkg: string, off: Record<string, boolean>): boolean {
  if (off[pkg] === true) return true;
  const vendor = VENDORS.find((entry) => entry.pkg === pkg);
  return vendor ? off[vendor.id] === true : false;
}
