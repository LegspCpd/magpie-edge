/**
 * The Providers page's write side: save, delete, test, reveal a key, list a
 * vendor's models.
 *
 * The Go app serves these as one action dispatch (`POST /api/provider`, with
 * `action` in the body, in `internal/gui/providers.go`). The same actions are
 * here, against the deployed provider pool; the ones that only make sense with
 * a machine (a client certificate, an SSH tunnel, a Keychain item) are refused
 * by name rather than silently ignored.
 */
import { json, readJson } from "./http.js";
import { providerCard } from "./ui.js";
import { keyIdOf } from "./config.js";
import { protocolFor } from "./model.js";
import { presetByID, providerFromPreset } from "./presets.js";
import type { Caller } from "./keys.ts";
import type { Env, Provider } from "./types.ts";

export interface ProviderPool {
  /** Every provider the gateway serves. */
  providers: Provider[];
  /** The providers the store holds: the only ones a write may change. */
  storedProviders?: Provider[];
  /** Where a provider came from, for a refusal that names it. */
  sourceOf?: (id: string) => string | undefined;
  /** The marketplace's cards: a card is filled in, not refused. */
  subscriptionProviders?: string[];
}

const TEST_TIMEOUT_MS = 15_000;

export async function providerAction(req: Request, env: Env, caller: Caller, pool: ProviderPool, isAdmin: boolean): Promise<Response> {
  const body = await readJson(req);
  if (!body.ok) return json({ error: body.message }, body.status);
  const input = body.value as Record<string, unknown>;
  const action = typeof input.action === "string" ? input.action : "save";
  const id = typeof input.id === "string" ? input.id : "";

  switch (action) {
    case "save":
      return save(env, caller, pool, input, isAdmin);
    case "delete":
      return remove(env, pool, id, isAdmin);
    case "test":
      return test(env, pool, id);
    case "detect":
      return detect(env, pool, id);
    case "move":
      return move(env, pool, input, isAdmin);
    default:
      return json({ error: `action ${action} is not one this deployment serves` }, 501);
  }
}

async function save(env: Env, caller: Caller, pool: ProviderPool, input: Record<string, unknown>, isAdmin: boolean): Promise<Response> {
  void caller;
  if (!isAdmin) return json({ error: "only an admin token may write providers" }, 403);
  const id = typeof input.id === "string" ? input.id : typeof input.preset === "string" ? input.preset : "";
  if (!id) return json({ error: "a provider needs an id or a preset" }, 400);

  const storedList = pool.storedProviders ?? [];
  const inStore = storedList.some((provider) => provider.id === id);
  const elsewhere =
    pool.providers.some((provider) => provider.id === id) && !inStore && !(pool.subscriptionProviders ?? []).includes(id);
  if (elsewhere) {
    // An environment provider, or an imported account: its key is not this
    // route's to copy into the store, and a copy would outlive the variable
    // or the account it came from. Which one is said by where it came from,
    // never by whether it happens to carry a key.
    const from = pool.sourceOf?.(id) ?? "outside the store";
    return json({ error: `provider ${id} comes from ${from}: change it there rather than saving a copy here` }, 409);
  }
  const existing = pool.providers.find((provider) => provider.id === id);
  const preset = presetByID(typeof input.preset === "string" ? input.preset : id);
  const shaped: Provider = existing ?? (preset ? providerFromPreset(preset, "", undefined) : undefined) ?? {
    id,
    name: id,
    base: {},
    api: "chat",
    models: [],
    enabled: true,
  };

  const models = Array.isArray(input.models)
    ? input.models
        .map((model) => (typeof model === "string" ? { id: model } : (model as { id?: string })))
        .filter((model): model is { id: string } => typeof model?.id === "string")
    : shaped.models;

  const base = { ...shaped.base };
  for (const protocol of ["chat", "responses", "anthropic", "gemini"] as const) {
    const value = input[protocol];
    if (typeof value === "string" && value.length > 0) base[protocol] = value.replace(/\/+$/, "");
  }

  const next: Provider = {
    ...shaped,
    name: typeof input.name === "string" && input.name ? input.name : shaped.name,
    base,
    api: (typeof input.api === "string" ? input.api : shaped.api) as Provider["api"],
    key: typeof input.key === "string" && input.key.length > 0 ? input.key : shaped.key,
    auth: (typeof input.auth === "string" ? input.auth : shaped.auth) as Provider["auth"],
    // A save from a caller that can see the values is a full one (see
    // mergeHeaders); anything else merges into what is stored.
    headers: mergeHeaders(shaped.headers, input.headers, input.removeHeaders, typeof input.headersFull === "boolean" ? input.headersFull : false),
    models,
    enabled: input.enabled !== false,
  };

  // Only the store's own list is written: an environment provider or an
  // imported account stays where it came from, and the store's entry of the
  // same id overrides it.
  const stored = pool.storedProviders ?? [];
  const others = stored.filter((provider) => provider.id !== id);
  const saved = [...others, next];
  // The tombstone is cleared before the write is answered: a re-saved id must
  // not disappear on the next load because the clear did not finish.
  if (!(await forget(env, id, true))) {
    return json({ error: "the list of removed providers could not be read, so nothing was saved: try again" }, 503);
  }
  await env.store.put("providers.json", saved);
  // The page assigns the answer to its list and draws it, so a write answers
  // with the list itself (`providers.providers` in app.js).
  return json({ providers: saved.map((provider) => providerCard(provider, isAdmin)) });
}

async function remove(env: Env, pool: ProviderPool, id: string, isAdmin: boolean): Promise<Response> {
  if (!isAdmin) return json({ error: "only an admin token may delete providers" }, 403);
  if (!id) return json({ error: "no provider named" }, 400);
  const stored = pool.storedProviders ?? [];
  // The tombstone is written before the provider is: a refusal then leaves
  // everything as it was, instead of answering "nothing was deleted" after it
  // had been.
  if (!(await forget(env, id, false))) {
    return json({ error: "the list of removed providers could not be read, so nothing was deleted: try again" }, 503);
  }
  const next = stored.filter((provider) => provider.id !== id);
  await env.store.put("providers.json", next);
  return json({ providers: pool.providers.filter((provider) => provider.id !== id).map((provider) => providerCard(provider, isAdmin)) });
}

/**
 * The headers a save leaves behind.
 *
 * Two kinds of caller send this field, and they mean different things:
 *
 * - an editor that could see the values (an admin's page) sends every row it
 *   kept, so a name it does not carry was deleted there — `full` says so;
 * - a partial write (`{id, key}` from a script, or a page that cannot see the
 *   values) carries only what it means to change, so a name it does not carry
 *   keeps what is stored.
 *
 * A blank value never clears a header (a card that could not show the value
 * sends one), and `removeHeaders` always does.
 */
export function mergeHeaders(
  stored: Record<string, string> | undefined,
  incoming: unknown,
  remove: unknown,
  full = false,
): Record<string, string> | undefined {
  const kept: Record<string, string> = { ...(stored ?? {}) };
  const given = new Set<string>();
  if (incoming && typeof incoming === "object" && !Array.isArray(incoming)) {
    for (const [name, value] of Object.entries(incoming as Record<string, unknown>)) {
      if (typeof value !== "string") continue;
      given.add(name);
      if (value.length > 0) kept[name] = value;
      else if (!stored?.[name]) delete kept[name];
    }
  }
  if (full) {
    for (const name of Object.keys(kept)) {
      if (given.has(name)) continue;
      if (isCredentialHeader(name)) continue;
      delete kept[name];
    }
  }
  if (Array.isArray(remove)) {
    for (const name of remove) if (typeof name === "string") delete kept[name];
  }
  return Object.keys(kept).length > 0 ? kept : undefined;
}

/** A header whose value is a credential: never drawn in a page. */
export function isCredentialHeader(name: string): boolean {
  return /authorization|cookie|token|secret|signature|key/i.test(name);
}

/**
 * What "Test" asks: can this deployment reach the vendor with this key, and
 * how long does it take. It asks the vendor's model list, the cheapest call
 * every one of them serves.
 */
export async function test(env: Env, pool: ProviderPool, id: string): Promise<Response> {
  const provider = pool.providers.find((entry) => entry.id === id);
  if (!provider) return json({ error: `no provider ${id}` }, 404);
  const protocol = protocolFor({ provider, model: provider.models[0]?.id ?? "" });
  const base = (provider.base[protocol] ?? "").replace(/\/+$/, "");
  if (!base) return json({ error: `${id} has no base URL for ${protocol}` }, 400);

  const started = Date.now();
  const controller = AbortSignal.timeout(TEST_TIMEOUT_MS);
  // A relay that only answers streams has no list to read: it is tested with
  // the streamed turn it really serves (upstream #11023).
  if (provider.streamOnly === true && protocol === "chat") {
    try {
      const answer = await env.upstream(`${base}/chat/completions`, {
        method: "POST",
        headers: { ...Object.fromEntries(authHeaders(provider, protocol)), "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify({ model: provider.models[0]?.id ?? "", messages: [{ role: "user", content: "hi" }], max_tokens: 1, stream: true }),
        signal: controller,
      });
      const millis = Date.now() - started;
      const type = answer.headers.get("content-type") ?? "";
      if (!answer.ok) return json({ ok: false, status: answer.status, millis, message: `${answer.status} from ${id}` }, 200);
      return json({ ok: type.includes("event-stream"), status: answer.status, millis, models: provider.models.length, message: type.includes("event-stream") ? "streamed" : `answered ${type}` }, 200);
    } catch (e) {
      return json({ ok: false, status: 0, millis: Date.now() - started, message: (e as Error).message }, 200);
    }
  }
  try {
    const res = await env.upstream(`${base}/models`, { headers: authHeaders(provider, protocol), signal: controller });
    const millis = Date.now() - started;
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return json({ ok: false, status: res.status, millis, message: messageOf(text) || `${res.status} from ${id}` }, 200);
    }
    const count = (await modelsOf(res, protocol)).length;
    return json({ ok: true, status: res.status, millis, models: count, message: `${count} models` }, 200);
  } catch (e) {
    return json({ ok: false, status: 0, millis: Date.now() - started, message: (e as Error).message }, 200);
  }
}

/** `POST /api/provider/models`: the vendor's own list, for the Add sheet. */
export async function listModels(req: Request, env: Env, pool: ProviderPool): Promise<Response> {
  const body = await readJson(req);
  if (!body.ok) return json({ error: body.message }, body.status);
  const input = body.value as Record<string, unknown>;
  const id = typeof input.id === "string" ? input.id : "";
  const provider = pool.providers.find((entry) => entry.id === id);
  const key = typeof input.key === "string" && input.key ? input.key : provider?.key;
  const base = (provider?.base.chat ?? provider?.base.anthropic ?? provider?.base.gemini ?? provider?.base.responses ?? "").replace(/\/+$/, "");
  if (!base) return json({ models: [], error: `no provider ${id}` }, 200);

  const protocol = provider ? protocolFor({ provider, model: "" }) : "chat";
  const started = Date.now();
  try {
    const res = await env.upstream(`${base}/models`, {
      headers: authHeaders({ ...provider, key, id } as Provider, protocol),
      signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      // A plan endpoint that serves models but no list (`…/plan/v3` on Tencent
      // Cloud) still has the models the preset names: they are offered rather
      // than nothing (upstream #9686).
      const held = (provider?.models ?? []).map((model) => ({ id: model.id }));
      return json({ models: held, error: messageOf(text) || `${res.status} from ${id}`, millis: Date.now() - started }, 200);
    }
    const models = await modelsOf(res, protocol);
    return json({ models, millis: Date.now() - started }, 200);
  } catch (e) {
    const held = (provider?.models ?? []).map((model) => ({ id: model.id }));
    return json({ models: held, error: (e as Error).message, millis: Date.now() - started }, 200);
  }
}

/**
 * `POST /api/provider/detect`: which of the vendor's APIs answers at its base,
 * so a custom provider is added with the right one. It asks the model list on
 * each base the provider has and reports the ones that answered.
 */
export async function detect(env: Env, pool: ProviderPool, id: string): Promise<Response> {
  const provider = pool.providers.find((entry) => entry.id === id);
  if (!provider) return json({ error: `no provider ${id}` }, 404);
  const answers: { api: string; ok: boolean; status: number; models: number; millis: number; error?: string }[] = [];
  for (const [api, base] of Object.entries(provider.base)) {
    if (!base) continue;
    const started = Date.now();
    try {
      const res = await env.upstream(`${base.replace(/\/+$/, "")}/models`, {
        headers: authHeaders(provider, api),
        signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
      });
      const models = res.ok ? (await modelsOf(res, api)).length : 0;
      answers.push({ api, ok: res.ok, status: res.status, models, millis: Date.now() - started });
    } catch (e) {
      answers.push({ api, ok: false, status: 0, models: 0, millis: Date.now() - started, error: (e as Error).message });
    }
  }
  const winner = answers.find((answer) => answer.ok);
  return json({ answers, api: winner?.api ?? "" });
}

/** `POST /api/provider/move`: the order the page drags a provider to. */
export async function move(env: Env, pool: ProviderPool, input: Record<string, unknown>, isAdmin: boolean): Promise<Response> {
  if (!isAdmin) return json({ error: "only an admin token may reorder providers" }, 403);
  const id = typeof input.id === "string" ? input.id : "";
  const to = Number(input.to);
  const providers = [...pool.providers];
  const from = providers.findIndex((provider) => provider.id === id);
  if (from < 0) return json({ error: `no provider ${id}` }, 404);
  const [moved] = providers.splice(from, 1);
  providers.splice(Number.isFinite(to) ? Math.max(0, Math.min(providers.length, Math.floor(to))) : providers.length, 0, moved);
  await saveOrder(env, providers.map((provider) => provider.id));
  return json({ providers: providers.map((provider) => providerCard(provider, isAdmin)) });
}

/**
 * `POST /api/provider/balance`: what is left on a provider's key.
 *
 * The editor (`quotagroups.js`' checkBalance) draws from `{ok, amount, looked,
 * error, groups}` and sends the form as it stands — a Balance URL it has not
 * saved yet, its path, method and headers, and a token. A URL it gives is
 * asked as it says; without one, the vendors that document a balance read are
 * asked (DeepSeek's /user/balance, Moonshot's /v1/users/me/balance,
 * SiliconFlow's /v1/user/info). Any other provider answers that this
 * deployment knows no read for it rather than guessing an endpoint.
 */
export async function balance(req: Request, env: Env, pool: ProviderPool, isAdmin = false): Promise<Response> {
  const body = await readJson(req);
  if (!body.ok) return json({ error: body.message }, body.status);
  const input = body.value as Record<string, unknown>;
  const id = typeof input.id === "string" ? input.id : "";
  const provider = pool.providers.find((entry) => entry.id === id);
  if (!provider) return json({ ok: false, error: `no provider ${id}`, looked: false, amount: "", groups: [] }, 200);

  const draftURL = typeof input.balanceURL === "string" ? input.balanceURL.trim() : "";
  if (draftURL && !isAdmin) {
    // A caller-chosen URL is only ever asked for the operator: the answer to
    // "ask this address" is a request the deployment makes in the operator's
    // name, and a plain gateway key may not spend that.
    return json({ ok: false, error: "only an admin token may ask a Balance URL this deployment has not saved", looked: false, amount: "", groups: [] }, 403);
  }
  const draftPath = typeof input.balancePath === "string" ? input.balancePath.trim() : "";
  const method = typeof input.balanceMethod === "string" && input.balanceMethod ? input.balanceMethod.toUpperCase() : "GET";
  // The provider's own key goes nowhere but the provider's own origin: a URL
  // the caller chose is asked with the token the caller typed and nothing else,
  // or the deployment would hand the stored credential to any address.
  const headers = new Headers();
  if (typeof input.balanceToken === "string" && input.balanceToken) headers.set("authorization", `Bearer ${input.balanceToken}`);
  headers.set("accept", "application/json");
  if (input.headers && typeof input.headers === "object") {
    for (const [name, value] of Object.entries(input.headers as Record<string, unknown>)) {
      if (typeof value === "string" && value) headers.set(name, value);
    }
  }

  const started = Date.now();
  const fail = (why: string, looked = false) =>
    json({ ok: false, error: why, looked, amount: "", currency: "", groups: [], millis: Date.now() - started }, 200);

  if (draftURL) {
    const url = draftPath ? `${draftURL.replace(/\/+$/, "")}/${draftPath.replace(/^\/+/, "")}` : draftURL;
    if (!/^https:\/\//i.test(url)) return fail(`not an https URL: ${url}`);
    try {
      const res = await env.upstream(url, { method, headers, signal: AbortSignal.timeout(TEST_TIMEOUT_MS) });
      const text = await res.text().catch(() => "");
      if (!res.ok) return fail(text.slice(0, 300) || `${res.status} from ${url}`, true);
      const amount = amountIn(parseJSON(text));
      if (amount === undefined) return fail(`no balance in the answer from ${url}`, true);
      return json({ ok: true, amount: amount.value, currency: amount.currency, error: "", looked: true, groups: [], millis: Date.now() - started }, 200);
    } catch (e) {
      return fail((e as Error).message);
    }
  }

  const host = hostOf(provider);
  const read = balanceReadFor(host);
  if (!read) return fail(`no balance read is known for ${host || provider.id}; set a Balance URL in the editor`);
  // Only now, at the provider's own origin, does its key travel.
  const signed = authHeaders(provider, "chat");
  signed.forEach((value, name) => headers.set(name, value));

  const origin = (() => {
    try {
      return new URL(provider.base.chat ?? provider.base.anthropic ?? "").origin;
    } catch {
      return "";
    }
  })();
  if (!origin) return fail(`provider ${provider.id} has no base URL to ask`);
  try {
    const res = await env.upstream(read.url(origin), { headers, signal: AbortSignal.timeout(TEST_TIMEOUT_MS) });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return fail(messageOf(text) ?? `${res.status} from ${host}`, true);
    }
    const parsed = read.parse((await res.json().catch(() => ({}))) as Record<string, unknown>);
    return json(
      {
        ok: true,
        amount: String(parsed.balance ?? ""),
        currency: String(parsed.currency ?? ""),
        available: parsed.available === true,
        balance: parsed.balance,
        error: "",
        looked: true,
        groups: [],
        millis: Date.now() - started,
      },
      200,
    );
  } catch (e) {
    return fail((e as Error).message);
  }
}

interface BalanceRead {
  url: (origin: string) => string;
  parse: (body: Record<string, unknown>) => Record<string, unknown>;
}

/** The vendors that document a balance read, by host. */
function balanceReadFor(host: string): BalanceRead | undefined {
  if (host === "api.deepseek.com") {
    return {
      // DeepSeek keeps its balance outside the /v1 API.
      url: (origin) => `${origin}/user/balance`,
      parse: (body) => {
        const infos = Array.isArray(body.balance_infos) ? (body.balance_infos as Record<string, unknown>[]) : [];
        const first = infos[0] ?? {};
        return { available: body.is_available === true, balance: Number(first.total_balance ?? 0), currency: String(first.currency ?? "CNY") };
      },
    };
  }
  if (host === "api.moonshot.cn") {
    return {
      url: (origin) => `${origin}/v1/users/me/balance`,
      parse: (body) => {
        const data = (body.data ?? {}) as Record<string, unknown>;
        return { available: true, balance: Number(data.available_balance ?? 0), currency: "CNY" };
      },
    };
  }
  if (host === "api.siliconflow.cn") {
    return {
      url: (origin) => `${origin}/v1/user/info`,
      parse: (body) => {
        const data = (body.data ?? {}) as Record<string, unknown>;
        return { available: true, balance: Number(data.totalBalance ?? data.balance ?? 0), currency: "CNY" };
      },
    };
  }
  return undefined;
}

/** The first balance a vendor's answer carries, wherever it keeps it. */
function amountIn(body: Record<string, unknown> | undefined): { value: string; currency: string } | undefined {
  if (!body) return undefined;
  const data = (body.data ?? body) as Record<string, unknown>;
  const keys = ["available_balance", "total_balance", "balance", "credits", "amount", "remaining"];
  for (const source of [data, body]) {
    for (const key of keys) {
      const value = source[key];
      if (typeof value === "number" || (typeof value === "string" && value.trim() !== "")) {
        return { value: String(value), currency: String(source.currency ?? source.unit ?? "") };
      }
    }
  }
  return undefined;
}

function parseJSON(text: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return undefined;
  }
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

/**
 * `POST /api/provider/accountmodels`: what one account of a provider serves.
 *
 * An imported vendor account carries its vendor's whole list here — this
 * deployment keeps one account per vendor, so its models are the provider's —
 * and a key-based provider answers the list it was saved with.
 */
export async function accountModels(req: Request, pool: ProviderPool): Promise<Response> {
  const body = await readJson(req);
  if (!body.ok) return json({ error: body.message }, body.status);
  const input = body.value as Record<string, unknown>;
  const id = typeof input.id === "string" ? input.id : "";
  const provider = pool.providers.find((entry) => entry.id === id);
  if (!provider) return json({ error: `no provider ${id}` }, 404);
  return json({
    models: provider.models.map((model) => ({ id: model.id, name: model.name ?? model.id })),
    // The account the list came from: one per vendor here.
    account: "",
  });
}

/**
 * `keys/<action>`: a provider's key pool — the Editor's Add keys, rename,
 * replace and remove, in `internal/gui/assets/keyedit.js`.
 *
 * Only a provider the store holds may be changed: an environment or account
 * provider's key is not this route's to copy (the same rule as a save).
 */
export async function keysAction(action: string, req: Request, env: Env, pool: ProviderPool, isAdmin: boolean): Promise<Response> {
  if (!isAdmin) return json({ error: "only an admin token may change a provider's keys" }, 403);
  const body = await readJson(req);
  if (!body.ok) return json({ error: body.message }, body.status);
  const input = body.value as Record<string, unknown>;
  const id = typeof input.id === "string" ? input.id : "";
  const ref = typeof input.ref === "string" ? input.ref : "";

  const stored = pool.storedProviders ?? [];
  const provider = stored.find((entry) => entry.id === id);
  if (!provider) {
    if (pool.providers.some((entry) => entry.id === id)) {
      const from = pool.sourceOf?.(id) ?? "outside the store";
      return json({ error: `provider ${id} comes from ${from}: change it there rather than here` }, 409);
    }
    return json({ error: `no provider ${id}` }, 404);
  }

  const keys = [...(provider.keys ?? (provider.key ? [{ id: keyIdOf(provider.key), key: provider.key }] : []))];
  switch (action) {
    case "import": {
      // One key per line (or comma), as the page's field takes them.
      const raw = typeof input.key === "string" ? input.key : "";
      const incoming = raw
        .split(/[\n,]/)
        .map((value) => value.trim())
        .filter((value) => value.length > 0);
      if (incoming.length === 0) return json({ error: "no key was given" }, 400);
      let added = 0;
      let had = 0;
      for (const value of incoming) {
        const keyID = keyIdOf(value);
        if (keys.some((key) => key.id === keyID)) {
          had += 1;
          continue;
        }
        keys.push({ id: keyID, key: value });
        added += 1;
      }
      return savePool(env, pool, provider, keys, isAdmin, { added, had });
    }
    case "rename": {
      const key = keys.find((entry) => entry.id === ref);
      if (!key) return json({ error: `no key ${ref}` }, 404);
      key.name = typeof input.name === "string" ? input.name.trim() : key.name;
      return savePool(env, pool, provider, keys, isAdmin);
    }
    case "replace": {
      const index = keys.findIndex((entry) => entry.id === ref);
      const value = typeof input.key === "string" ? input.key.trim() : "";
      if (index < 0) return json({ error: `no key ${ref}` }, 404);
      if (!value) return json({ error: "no new key was given" }, 400);
      const keyID = keyIdOf(value);
      if (keys.some((entry) => entry.id === keyID && entry.id !== ref)) return json({ error: "that key is already there" }, 400);
      keys[index] = { id: keyID, key: value, name: keys[index].name };
      return savePool(env, pool, provider, keys, isAdmin);
    }
    case "remove": {
      const next = keys.filter((entry) => entry.id !== ref);
      if (next.length === keys.length) return json({ error: `no key ${ref}` }, 404);
      return savePool(env, pool, provider, next, isAdmin);
    }
    default:
      return json({ error: `keys/${action} is not one this deployment serves` }, 501);
  }
}

async function savePool(
  env: Env,
  pool: ProviderPool,
  provider: Provider,
  keys: { id: string; key: string; name?: string }[],
  isAdmin: boolean,
  extra: Record<string, unknown> = {},
): Promise<Response> {
  const saved: Provider = { ...provider, keys, key: keys[0]?.key };
  const others = (pool.storedProviders ?? []).filter((entry) => entry.id !== provider.id);
  await env.store.put("providers.json", [...others, saved]);
  const list = [...(pool.providers ?? []).filter((entry) => entry.id !== provider.id), saved];
  return json({ providers: list.map((entry) => providerCard(entry, isAdmin)), ...extra });
}

/** `POST /api/provider/key`: the card's eye. A deployment only shows it to an admin. */
export async function revealKey(req: Request, env: Env, pool: ProviderPool, isAdmin: boolean): Promise<Response> {
  void env;
  const body = await readJson(req);
  if (!body.ok) return json({ error: body.message }, body.status);
  const id = String((body.value as Record<string, unknown>).id ?? "");
  if (!isAdmin) {
    // The key belongs to the operator, and this endpoint is on the internet:
    // a plain gateway key reads the model list, never the credentials.
    return json({ error: "only an admin token may read a provider's key" }, 403);
  }
  const provider = pool.providers.find((entry) => entry.id === id);
  if (!provider) return json({ error: `no provider ${id}` }, 404);
  return json({ key: provider.key ?? "" });
}

/**
 * Remembers that a provider was removed (`keep` false) or just saved here
 * (`keep` true, which clears a removal).
 */
async function forget(env: Env, id: string, keep: boolean): Promise<boolean> {
  // A list that cannot be read is unknown, never empty: writing over it would
  // bring back every provider removed before.
  let ids: string[];
  try {
    const raw = await env.store.get("providers.deleted.json");
    ids = Array.isArray(raw) ? raw.filter((value): value is string => typeof value === "string") : [];
  } catch {
    return false;
  }
  const next = new Set(ids);
  if (keep) next.delete(id);
  else next.add(id);
  await env.store.put("providers.deleted.json", [...next]);
  return true;
}

/** The order the page dragged to: a list of ids, never a copy of the providers. */
async function saveOrder(env: Env, order: string[]): Promise<void> {
  await env.store.put("providers.order.json", order);
}

/** `POST /api/providers/arrange`: the order the page shows them in. */
export async function arrange(req: Request, env: Env, pool: ProviderPool, isAdmin: boolean): Promise<Response> {
  if (!isAdmin) return json({ error: "only an admin token may reorder providers" }, 403);
  const body = await readJson(req);
  if (!body.ok) return json({ error: body.message }, body.status);
  const order = (body.value as { order?: unknown }).order;
  if (!Array.isArray(order)) return json({ error: "order must be a list of provider ids" }, 400);
  const byId = new Map(pool.providers.map((provider) => [provider.id, provider]));
  const sorted: Provider[] = [];
  for (const id of order) if (typeof id === "string" && byId.has(id)) sorted.push(byId.get(id)!);
  for (const provider of pool.providers) if (!sorted.includes(provider)) sorted.push(provider);
  await saveOrder(env, sorted.map((provider) => provider.id));
  return json({ ok: true, order: sorted.map((provider) => provider.id) });
}

function authHeaders(provider: Provider, protocol: string): Headers {
  const headers = new Headers({ accept: "application/json" });
  const key = provider.key;
  if (!key) return headers;
  const auth = provider.auth ?? (protocol === "anthropic" ? "x-api-key" : protocol === "gemini" ? "x-goog-api-key" : "bearer");
  if (auth === "bearer") headers.set("authorization", `Bearer ${key}`);
  else if (auth === "x-api-key") {
    headers.set("x-api-key", key);
    headers.set("anthropic-version", "2023-06-01");
  } else if (auth === "x-goog-api-key") headers.set("x-goog-api-key", key);
  return headers;
}

async function modelsOf(res: Response, protocol: string): Promise<{ id: string; name?: string; ownedBy?: string }[]> {
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const list = Array.isArray(body.data)
    ? (body.data as Record<string, unknown>[])
    : Array.isArray(body.models)
      ? (body.models as Record<string, unknown>[])
      : [];
  void protocol;
  const out: { id: string; name?: string; ownedBy?: string }[] = [];
  for (const entry of list) {
    const id = typeof entry.id === "string" ? entry.id : typeof entry.name === "string" ? entry.name.replace(/^models\//, "") : "";
    if (!id) continue;
    const name = typeof entry.display_name === "string" ? entry.display_name : typeof entry.displayName === "string" ? entry.displayName : undefined;
    const ownedBy = typeof entry.owned_by === "string" ? entry.owned_by : undefined;
    out.push({ id, ...(name ? { name } : {}), ...(ownedBy ? { ownedBy } : {}) });
  }
  return out;
}

function messageOf(text: string): string | undefined {
  if (!text) return undefined;
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const error = parsed.error as Record<string, unknown> | string | undefined;
    if (typeof error === "string") return error;
    if (error && typeof error === "object" && typeof error.message === "string") return error.message;
  } catch {
    // Not JSON: the vendor's words are still the answer.
  }
  return text.slice(0, 300);
}
