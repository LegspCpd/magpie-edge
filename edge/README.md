# magpie on EdgeOne Makers

The gateway half of magpie, rewritten in TypeScript so it runs as a Cloud
Function on EdgeOne Makers — no local machine, no binary to install. The Go
tree is untouched and still builds: this is a second implementation of the same
gateway, aimed at the part of magpie that a server can do (pool providers and
serve the four wire APIs), not at the part that needs a computer (reading an
agent's config, its Keychain, its session files).

- **Entry**: `cloud-functions/[[default]].ts` — the catch-all route. EdgeOne
  builds a route per file under `cloud-functions/`, and `[[default]]` is the
  one that takes every path (`/v1/chat/completions`, `/v1/messages`,
  `/v1beta/models/<model>:streamGenerateContent`, `/api/*`).
- **Core**: `cloud-functions/lib/*.ts` — one module per job, no framework.
- **Tests**: `tests/*.ts` (`npm test`, vitest).
- **Build**: `edge/scripts/build.mjs` (`npm run build`) — copies the web UI to
  `edge/dist/public` and bundles the function to
  `edge/dist/cloud-functions/[default].js`, then checks the bundle against the
  platform's limits.
- **CI**: `.github/workflows/edge.yml` — typecheck, tests and the build on Node
  20 and 22, plus a contract job that checks the route file, `edgeone.json`,
  and that the UI's assets reach the output.

## What the platform gives, and what it does not

These are the reasons this is a port and not a recompile, so they are worth
knowing before extending it.

| Limit | Value | What it means here |
| --- | --- | --- |
| Request body | **6 MB** | A turn with many images can pass this; `/v1/chat/completions` answers 413 and says the size. |
| A function's turn | **120 s** (`cloudFunctions.nodejs.maxDuration`) | A long generation is cut at 120 s. Streams start early, so a client sees text before that; a turn that runs past it must be resumed by the client. |
| Code package | 5 MB for Edge Functions (Cloud Functions: no cap) | The function bundles to ~108 KB, so this is not a constraint yet. |
| Runtime | Node 20, ESM, npm | `node:fs` exists but there is no writable disk that survives a request; nothing here writes files. |
| KV | Edge Functions **only** | Not usable from this runtime. State goes to **Blob** (`@edgeone/pages-blob`, `getStore`). |
| Blob consistency | Eventual, ≤ 60 s | Routing rests, keys and the usage ledger are read-your-writes per request, global convergence within a minute. |
| Instances | many, short-lived | No in-process cache is relied on: every request loads the catalog from Blob (small JSON). |
| Static vs function | static wins | A file at `/v1/models` would shadow the route; the UI's files live under `/` and never collide with `/v1/*` or `/api/*`. |

Two consequences worth stating plainly:

1. **Subscription sign-ins do not exist here.** ChatGPT/Claude/Copilot
   subscriptions are served by reading a local machine's sign-ins (Keychain,
   `auth.json`) and by clients on that machine. On a server the pool is
   API-key providers, plus any OAuth provider whose base URL and key an
   operator supplies.
2. **The desktop app's Features are local.** Agent wiring, the Library, session
   aggregation, usage scraped from agent files, the tray and the TUI stay in
   the Go build. The web UI shipped here is the Go app's own pages, and the
   ones that need a local machine (Agents, Sessions, Library) have nothing to
   read on this deployment.

## Routes

| Path | What it does |
| --- | --- |
| `GET /`, `GET /v1`, `GET /healthz`, `GET /api/hello` | Name, version, protocols |
| `GET /v1/models`, `GET /models`, `GET /v1/models/{id}` | Every `provider/model`, plus `group/<id>` |
| `POST /v1/chat/completions`, `POST /chat/completions` | Chat Completions |
| `POST /v1/responses`, `POST /responses` | Responses (what Codex speaks) |
| `POST /v1/messages` | Anthropic Messages (what Claude Code speaks) |
| `POST /v1/messages/count_tokens` | A character-based estimate |
| `POST /v1beta/models/{model}:generateContent`, `:streamGenerateContent` | Gemini (what Gemini CLI speaks) |
| `GET /api/providers`, `POST /api/providers`, `DELETE /api/providers/{id}` | The pool: each card says `key: { set, masked }`, and a credential header is never listed by value |
| `GET /api/groups`, `POST /api/groups` | Routing groups |
| `GET /api/keys`, `POST /api/keys` | Gateway keys (`magpie`, `magpie-<agent>`) |
| `GET/POST /api/masking/{allow,rules,route}`, `POST /api/masking/preview` | The masking page: words let through, words always masked, and a preview that never hands back what it hid |
| `GET /api/caller-keys`, `POST /api/caller-keys/<action>` | The Gateway page's keys: list, add (secret shown once), rename, limit, model set, admin switch, reset, copy, off, delete. A switch that belongs to a machine (library, sessions, MCP, quotas) answers 501 with why |
| `GET /login`, `POST /login`, `GET/POST /logout`, `GET /api/session` | The admin's account: the form, the check (five wrong tries then ten minutes), the cookie, and who is signed in. The page is the app's own screen — `/app.css`, the bird from `index.html`, the accent button — in the browser's language (en, zh, zh-TW, ja, de, ko) |
| `GET /boot.js` | `window.bootPrefs` (`web`, `gateway`, `gatewayWhy`), and `?key=` sets the `magpie_key` cookie the API reads — the served page cannot send a header |
| `GET /api/settings`, `POST /api/settings` | The settings document, flat as the page assigns it; writes need the admin token |
| `GET /v1/magpie/usage`, `GET /api/usage` | The ledger's summary and last 100 rows |
| `GET /api/status` | Counts, for a health check |

Any of the four wire APIs can be asked on any provider: the request and the
reply are translated through one representation (`cloud-functions/lib/ir.ts`),
so Claude Code on DeepSeek and Codex on Anthropic are the same code path.

## Configure

Environment variables (EdgeOne → project → environment variables):

| Variable | Example | Meaning |
| --- | --- | --- |
| `MAGPIE_KEYS` | `magpie,sk-live-1:work:claude` | Tokens allowed in. `token`, or `token:name:agent`. |
| `MAGPIE_PROVIDERS` | `deepseek=sk-…,moonshot=api.moonshot.cn/v1\|sk-…` | Preset and key; an optional `base\|` before the key for a non-default address. |
| `MAGPIE_GROUPS` | `opus=anthropic/claude-opus-4-9,openrouter/anthropic/claude-sonnet-4.9\|smart` | Groups separated by `;`, members by `,`, the mode after `\|`. |
| `MAGPIE_ADMIN_TOKEN` | `adm-…` | The only token that may write providers, groups, keys and settings. Without it, a configured key may unless its own admin switch is off (the Gateway page's per-key switch); a key that carries no switch may. |
| `MAGPIE_ALLOW_ANONYMOUS` | `1` | Serve callers with no key. **Only** for a gateway you keep private: the deployment is on the public internet. |
| `MAGPIE_SETTINGS` | `{"theme":"dark","maskSecrets":true}` | Settings fields, as `settings.json` would hold them; a saved `settings.json` wins over this, and this wins over defaults. |

With no key configured and no `MAGPIE_ALLOW_ANONYMOUS`, the gateway refuses
every turn with a 401 that says how to set `MAGPIE_KEYS` — a public endpoint
must not serve strangers' traffic on the operator's providers' keys.

The same documents can live in Blob as `providers.json`, `groups.json`,
`keys.json` and `prices.json` (what `POST /api/*` writes). The store wins over
the environment for the same id, and **what the environment holds is not
written into the store**: a key, provider or group that comes from
`MAGPIE_KEYS`/`MAGPIE_PROVIDERS`/`MAGPIE_GROUPS` is read-only from the UI (a
write answers 409 and says to change the variable), and deleting one records a
removal in the store so it does not come back on the next load.

## What is ported, and what is not

Compared with the Go gateway (`internal/gateway`, 625,587 lines). "Ported"
means behavior a test in `tests/` covers.

| Capability | State |
| --- | --- |
| Four wire APIs, both directions, streaming and whole | **Ported** — `ir.ts` + the four readers/writers |
| Tool calls and tool results across all four | **Ported** — including Anthropic's `tool_use`/`tool_result` and Gemini's `functionCall`/`functionResponse` |
| Reasoning pass-through (`reasoning_content`, `thinking`, Gemini thoughts) | **Ported** (text only; Anthropic's `signature` is carried when present) |
| Same-protocol relay of vendor bytes | **Ported** — no translation, nothing lost |
| Provider presets, `provider/model`, `group/<id>`, bare model | **Ported** |
| Failover across a group, rests by failure kind | **Ported** (`routing.ts`), rest state in Blob |
| Gateway keys, per-key model limits, an admin token | **Ported** (limits, RPM counters not yet enforced) |
| Usage ledger + summary | **Ported**, capped at 2,000 rows in Blob |
| Images (base64 and URL) | **Ported** for Chat and Anthropic; Gemini reads `inlineData` |
| Affinity (a conversation staying on one account) | **Not yet** — needs the session key and a stored pin |
| Account pools, quota windows, auto account switching | **Not yet** — a server has no subscription sign-ins to pool |
| Billing, price tables, Fast/Ultra tiers | **Not yet** |
| Vendor quirks (Codex backend, Claude subscription bridge, Vertex, Bedrock SigV4, mTLS) | **Not yet** — each needs its own signer, and some cannot work from a function at all |
| MCP router, artifacts hosting, chat page, Ollama API, CLIProxyAPI management | **Not yet** |

The honest summary: this is a working gateway for **API-key providers over the
four protocols**, not yet the full magpie. Each row above is a piece of work
with a place to land — a module in `cloud-functions/lib/` and a test in
`tests/`.

## The fast check

A change under `cloud-functions/`, `edge/`, `tests/` or the root config runs
`.github/workflows/edge.yml` alone — typecheck, 136 tests and the build in
about a minute. `.github/workflows/test.yml` (the Go suite, ~40 minutes) is
skipped by `paths-ignore` for exactly these paths, because a change that
touches no Go file cannot break the original. A change anywhere else still
runs it.

Locally, `npm run check` is the same minute: typecheck, static audit, tests,
build. `npm run dev` then serves the deployment on `http://127.0.0.1:3426` the
way the platform does — `edge/dist/public` in front, the function behind it —
and `edge/UPSTREAM-ISSUES.md` is the triage of the original's own open issues —
which belong to a gateway and which to the desktop app — with the ones fixed
here named.

`npm run e2e` proves the call path itself: it stands up a vendor on loopback,
starts the deployment against it, and walks a whole call, a streamed one, the
model list, the ledger, the sessions, the MCP server and a plugin page's own
reads — thirteen checks, no mocks inside the deployment.

`npm run apiaudit` asks the running deployment every one of the 454 paths the
official UI's own scripts can call, and lists whatever is not answered with a
real answer or the empty shape a page reads. It is the whole of the port's API
surface in one number.

`npm run verify` walks every switch this deployment offers over the API — each
settings field, each built-in plugin, the masking switch and its effect, a
middleware block, a subscription plugin's endpoint and its models, the page
options, an agent's model, and the page files — and fails on any that does not
take. `npm run settings` does the same through the window: it opens Settings
and clicks every control on every tab, and fails on one that changes nothing.

A dev run keeps its documents on disk (`.devstore/`), so a switch set here
survives a restart and behaves as it does deployed; `MAGPIE_DEV_STORE=` moves
it elsewhere.

`npm run browse` walks every page of the UI in the local Chrome, failing on
any console error or unreadable answer; `npm run shots` writes a screenshot per
page.

## Deploying the way the platform does it

EdgeOne Makers builds this repository on its own builders: connect the
repository, then fill in

| Field | Value |
| --- | --- |
| Install command | `npm ci --no-audit --no-fund \|\| npm install --no-audit --no-fund` |
| Build command | `npm run build` |
| Output directory | `edge/dist/public` |
| Node version | leave it to the project (the platform has preinstalled versions; pinning one it does not have fails the build) |
| Environment variables | `MAGPIE_KEYS`, and whatever else from the table above |

Nothing is built here or on GitHub Actions before the platform sees it: the
build reads `edgeone.json`, copies the official UI from `internal/gui/assets`
to `edge/dist/public`, and the platform compiles `cloud-functions/` into the
function. **The build does not need devDependencies** — a production install
has no esbuild, so the bundle check is skipped with a note (CI runs it
strictly, with `MAGPIE_STRICT_BUILD=1`). The `platform-build` CI job runs
exactly this flow (`NODE_ENV=production npm ci && npm run build`) so a deploy
cannot fail on something CI did not see.

## Run it without deploying

```sh
npm ci
npm run typecheck   # tsc --noEmit
npm test            # vitest, 19 tests
npm run build       # UI copy + function bundle + guards
```

A request against the bundle, with no platform:

```sh
node --input-type=module -e '
  const { onRequest } = await import("./edge/dist/cloud-functions/[default].js");
  const res = await onRequest({
    request: new Request("https://gw.example/v1/models"),
    env: { MAGPIE_PROVIDERS: "deepseek=sk-test" },
  });
  console.log((await res.json()).data.slice(0, 3));
'
```

To put it on EdgeOne, the project's root is this repository (the platform reads
`edgeone.json` and `cloud-functions/` there), the build command is
`npm run build` and the output folder `edge/dist/public`. Chatting with an
agent then means pointing its base URL at the deployment and giving it one of
the keys above:

```sh
export ANTHROPIC_BASE_URL=https://<project>.edgeone.app
export ANTHROPIC_API_KEY=<a MAGPIE_KEYS token>
claude
```

## Where the machine's state goes

A deployment cannot edit another computer's files, so the state those files hold
is kept here and the computer applies it:

| Route | What it holds |
| --- | --- |
| `PUT/GET/DELETE /api/sync/agents/<id>` | one agent's config snapshot (path, fields, values, where it came from) |
| `GET /api/sync/agents` | every agent a machine has uploaded |
| `POST/GET /api/sync/library` | the library — instructions, MCP servers, skills, subagents, commands |
| `POST/GET /api/sync/sessions` | an agent's own session rows, merged by id |

A local magpie (or a script) pushes after a change and pulls before applying
one. With `DATABASE_URL` set to a Postgres URL (Neon, say) all of it — and every
other document — lives in one table, `magpie_docs`, over Neon's HTTP driver;
without it the Blob store answers.

## Memory

An agent's notes are kept in Blob (`memory/<id>.json`) and offered two ways:

- **MCP** at `POST /mcp/memory` — `initialize`, `tools/list`, `tools/call` for
  `memory_add` and `memory_search`. A read-only key may recall but not write.
- **The Memory page** at `GET /api/memory?q=` — the tab's own shape
  (`memories`, `projects`, `digest`, `agents`, `suggestions`, `globalKinds`),
  with `projects`, `digest` and `suggestions` empty: they are a machine's (the
  digest it writes into agents' instructions). `POST /api/memory/remove`
  deletes a note; `memory/{rank,digest,promote,skill,decline}` answer 501 with
  the reason.

A note is deleted by tombstone — the Blob store has no delete in this build's
interface — and a read walks past tombstones, so the newest *live* notes are
what a page or a search sees. A store that cannot be read answers an error, not
"nothing remembered".

## A provider's key pool

A provider may hold several keys (`keys` in `providers.json`; `POST
/api/keys/import` adds one per line). The gateway asks them in turn and, when
one answers 401 or 429, rests *that key* rather than the whole provider — the
next request starts on another. A credit or quota failure still rests the
provider, because it is the account's.

## The endpoints beside chat

`/v1/embeddings`, `/v1/audio/speech`, `/v1/audio/transcriptions`,
`/v1/images/generations` and `/v1/rerank` are served the way the original
serves them: the body goes to the model's own provider with that provider's
key, and the vendor's answer — a vector, an audio stream, a page of images —
comes back as it came rather than re-encoded.

## A sign-in, imported once

A vendor plugin in the desktop app opens the vendor's own page and signs in
there — a password, a phone number and its code, a captcha. That page is a
browser on your machine; a function has none, and it never asks for the code:
the part this deployment keeps is what the sign-in *produced*.

| What | How it arrives | Where it goes |
| --- | --- | --- |
| An API key (ZCode's z.ai key, Cursor, Grok, Qoder, Zed, WorkBuddy, Command Code) | `POST /api/accounts/import {vendor, key}` | that vendor's own origin, as `Authorization: Bearer` |
| A browser cookie (Xiaomi MiMo and the like) | `POST /api/accounts/import {vendor, cookie}` | that vendor's own origin, as `Cookie` |
| A refresh pair (Factory's WorkOS, Kiro's AWS SSO OIDC) | the same import, with `refreshToken` | renewed by the deployment before it expires |

`GET /api/accounts` lists them masked — a credential is never handed back — and
a vendor whose renewal fails is reported rather than silently served with a
dead token. A vendor's Anthropic-compatible root without `/v1` (z.ai's
`…/api/anthropic`) is asked `<root>/v1/messages`, as its own client does.

## A subscription plugin, served as a provider

Each `@magpie-community/opencode-*-auth` plugin signs an account into a vendor's
console on the operator's own machine and lets magpie route that subscription.
The signing-in half needs a browser; the routing half is a gateway's job, and
every one of those vendors speaks the OpenAI chat protocol behind an endpoint
the account holds. So each plugin is a provider here:

1. `POST /api/plugins/provider` with `{"package": "…", "base": "https://…/v1", "key": "…"}`
   (or with `models` named by hand);
2. the models come back — read from `<base>/models` when the vendor lists them;
3. `<providerId>/<model>` is a model like any other: `/v1/models` lists it, the
   gateway routes to it, the ledger counts it, pins and rests apply.

`GET /api/plugins/provider` says which plugins have an endpoint so far, and
`{"package": "…", "remove": true}` takes one out. The eleven vendors with a
bespoke adapter (`lib/vendors/`) keep it.

## An agent plugin, served

The market's thirty-three agent plugins wire an agent's own install to magpie
and let you pick which of magpie's models it uses. The wiring is a file on your
machine; the picking is a gateway's:

- `GET /api/state` lists every agent (`agents[]`), each with the models this
  deployment serves as the options of its model field — the Agents page draws
  them;
- `POST /api/agents/<id>` with `{"model": "provider/model"}` — or "magpie" for
  the model the request names — is what that agent uses from then on;
- a request carrying `x-magpie-agent: <id>` (or a gateway key whose agent is
  that id) is routed to that model;
- the row also carries the environment variable the agent reads
  (`OPENAI_BASE_URL`, `OPENAI_API_BASE`, its own), so pointing it here is two
  lines: that variable at `https://<this deployment>/v1`, and the model.

## A tool plugin, run

Every tool plugin of the marketplace is a tool on the shared MCP server
(`lib/toolpack.ts`): `fetch_url` and `read_urls` (winfetch, specstream),
`skill_search` and `skill_read` (skills, over the Library), `memory_query` and
`session_archive` (memorysql, over the notes and the ledger), `fs_put` /
`fs_get` / `fs_list` / `fs_checkpoint` (layerfs, a layered workspace in the
store), `model_health` (modellens, from the ledger), `market_lookup` (goanyapi,
through `MAGPIE_GOANYAPI_ENDPOINT`), and `calculate` / `convert_units` /
`date_math` (calc). The search plugins are backends of the same `web_search`:
`search1api`, `searchapi`, `specstream` and `dots` beside Tavily, Brave, Exa,
Jina and SearXNG.

## A page plugin, hosted

A package with `magpie.page` in its package.json is a page: an HTML file the
window draws in a sandboxed frame, a tab in the sidebar's Plugins group, and
the reads it declares in `magpie.permissions`. This deployment serves what the
package holds and answers what it declared:

| Route | What it answers |
| --- | --- |
| `GET /api/plugin-pages` | every hosted page: `key`, `title`, `titles`, `url`, `spec`, `reads`, `icon` |
| `GET /plugin-hosting/<package>/<path>` | the package's own file, read through a jsDelivr mirror and kept for six hours; `_magpie/bridge.js` is served from `lib/pagebridge.ts` |
| `POST /api/plugin-pages/read` | `usage:summary`, `usage:day`, `providers:list` — only the ones the package declared |
| `GET\|POST /api/plugin-pages/options` | the page's own settings, kept per package over its defaults |
| `POST /api/plugin-pages/arrange` | the order the reader dragged the tabs into |
| `POST /api/plugin-pages/framed` | nothing: a hosted page has no local service here |

The frame has an origin of its own (a sandbox), so its files are served
without the session and read across origins; every read goes back through the
window, which is the only part holding one.

Most of the registry's pages have no published package at all, so there is no
code to serve. Five of them are drawn here (`lib/pagepack.ts`, read through
`lib/pagereads.ts`) — the day card, the usage board, the agent office, the price
table and the MCP tools, each a view over this deployment's own data. The rest
stay installed and listed in Discover; a package the market names and someone
publishes wins over a drawn page of the same name.

## The Add sheet, from the plugins

`/api/providers` carries `plugins`: one row per installed subscription plugin
(id, name, icon, the package it came from), which the Add sheet draws as its
"From plugins" section — the plugin vendors sit beside the catalogue's, and
picking one opens the import for the key or cookie that vendor's account
carries.

## The marketplace's middleware, ported

Four of the registry's `middleware-*` plugins are policy a gateway can run in
process, and they run here from `settings.middleware`:

| Plugin | Setting |
| --- | --- |
| System Prompt | `{"systemPrompt": {"text": "…", "agents": ["claude"], "models": ["moonshot/*"]}}` |
| Model Map | `{"modelMap": [{"from": "provider/model", "to": "provider/other"}]}` |
| Param Override | `{"paramOverride": {"set": {"service_tier": "fast"}, "remove": ["store"]}}` |
| Word Guard | `{"wordGuard": {"words": ["…"], "action": "deny" \| "mask"}}` |
| Think Tags | `{"thinkTags": {"mode": "strip" \| "to_content"}}` — a reply's leading thinking block taken out, or a Chat reply's reasoning put into its text |

They run before the model is resolved (a model map picks the model) and their
changes are written into the request the vendor gets. The rest of the registry's middleware runs from the same block
(`lib/middlewarepack.ts`):

| Plugin | Setting |
| --- | --- |
| Required Array | `{"requiredArray": true}` |
| History Trim | `{"historyTrim": {"maxToolLength": 4000}}` |
| Fovea | `{"fovea": {"window": 6}}` |
| Codex History | `{"codexHistory": {}}` |
| Codex Image History | `{"codexImageHistory": {"mode": "reference"}}` |
| Tool Choice | `{"toolChoice": {"instruction": "Call read_file first."}}` |
| Service Tier | `{"serviceTier": {"tier": "fast", "models": ["deepseek/*"]}}` |
| Antigravity Cloak | `{"antigravityCloak": {"words": ["claude code"]}}` |
| Privacy Gate | `{"privacyGate": {"allowImages": false}}` |
| Company Guard | `{"companyGuard": {"names": ["Acme Rocketry"]}}` |
| Output Strategy | `{"outputStrategy": {"styles": ["concise", "bullets"]}}` |
| Empty Reply | `{"emptyReply": true}` |
| Fix Tool Args | `{"fixToolArgs": true}` |
| Tool Summary | `{"toolSummary": {"instruction": "reading a file"}}` |
| Reserve | `{"reserve": {"mode": "subscription"}}` |
| AgentCompass | `{"agentCompass": {"profile": "cheap"}}` |
| Notify | `{"notify": {"url": "https://…", "on": ["done", "fail"], "minSeconds": 30}}` |
| Mail Watch | `{"mailWatch": {"api": "https://…", "to": "ops@…", "hourlyCap": 12}}` |
| Hindsight, PowerContext, Nowledge Mem, Aelios, respire-memory | `{"memory": {"url": "https://your-service", "token": "…", "capture": false}}` — the service is the operator's, recall and capture are this deployment's |
| Session Title | `{"sessionTitle": {"template": "{date} · {verb} {topic}"}}` |

## The marketplace's plugins

magpie's Plugins page lists a community OpenCode plugin per retired
subscription — `@magpie-community/opencode-<vendor>-auth` — and runs each in
its JS host, reading that vendor's sign-in from the machine. A function has no
such host and no such files, so **each of those plugins is ported here as a
built-in vendor adapter** (`cloud-functions/lib/vendors/`), and the sign-in is
*imported* instead of read: a token, key or cookie copied from the machine
where the vendor's CLI is signed in — which is what magpie's own
`accounts import` does.

| Vendor | id | Package | Speaks | Imported as |
| --- | --- | --- | --- | --- |
| Grok (SuperGrok) | `grok` | opencode-grok-auth | Chat | the CLI's access token |
| Cursor | `cursor` | opencode-cursor-auth | Chat | Cursor's access token |
| Command Code | `commandcode-plan` | opencode-commandcode-auth | Chat | an API key |
| Devin | `devin` | opencode-devin-auth | Chat | a CLI token |
| Factory | `factory` | opencode-factory-auth | Anthropic | its CLI sign-in |
| Kiro | `kiro` | opencode-kiro-auth | Chat | `~/.kiro/kiro-auth-token.json` |
| Xiaomi MiMo | `mimo-app` | opencode-mimo-auth | Chat | a browser cookie |
| Qoder | `qoder` | opencode-qoder-auth | Chat | its CLI sign-in |
| Qoder CN | `qoder-cn` | opencode-qoder-auth | Chat | its CLI sign-in |
| WorkBuddy | `workbuddy` | opencode-workbuddy-auth | Chat | a key from its profile page |
| ZCode | `zcode` | opencode-zcode-auth | Anthropic | a z.ai key |
| Zed | `zed` | opencode-zed-auth | Chat | its agent host's token |
| Antigravity | `antigravity` | opencode-antigravity-auth | Gemini | **withdrawn** — the package left npm and Google bans new account use |

Each adapter carries what the package encodes and a function can keep: the
vendor's base URL, the headers its own client must send (Grok's
`x-grok-client-*`, Cursor's `x-cursor-client-*`, Command Code's
`x-cli-*`, Kiro's `x-amzn-kiro-*`, …) and its model list. What it cannot keep
is the part that needed a machine — spawning the vendor's CLI, reading its
config directory, a browser callback — so that becomes the import.

```sh
# one account, imported where its CLI is signed in
curl -sX POST https://<project>.edgeone.app/api/accounts/import   -H "authorization: Bearer $MAGPIE_ADMIN_TOKEN" -H 'content-type: application/json'   -d '{"vendor":"grok","key":"<the token from ~/.grok/auth.json>","label":"work"}'
```

`GET /api/accounts` lists them masked, `DELETE /api/accounts/{vendor}/{id}`
removes one, and each becomes a provider the gateway routes to (`grok/grok-4.7`,
`factory/claude-opus-4-8`, …) with the vendor's headers on every request. A
token that expires is re-imported: the refresh each package does for itself
(`refresh_token` flows against the vendor's own token endpoint) is not ported
yet, and is listed as such in `edge/ROADMAP.md`.

## What is served, and what is answered

`npm test` prints both numbers: how many of the UI's 466 `api()` paths this
deployment **implements** (126 today, 27%), and how many it **answers** at all
(280, 60%) — the rest are covered by an empty shape or a 501 that names the
machine the page would need.

## What a page does that needs a machine

The official UI's pages for agents, sessions, the library, artifacts, sync and
the window read files that exist on a user's computer. On a deployment they
answer an **empty shape** (`{sessions: []}`, `{agents: []}`) so a page draws
nothing rather than an error, and every *write* on those pages answers 501
with the reason ("installing an agent needs a magpie running on a machine").
`settings.unsupported` names any switch the page stored that this deployment
cannot act on, so a settings file shows it rather than pretending.

## Where the pieces live

| File | Job |
| --- | --- |
| `cloud-functions/[[default]].ts` | The handler EdgeOne calls; binds the Blob store |
| `lib/app.ts` | Routes |
| `lib/gateway.ts` | The pipeline: read → parse → resolve → plan → attempt → relay → record |
| `lib/ir.ts` | The representation every protocol is translated through |
| `lib/chat.ts`, `lib/anthropic.ts`, `lib/responses.ts`, `lib/gemini.ts` | A reader and a writer per protocol, whole and streaming |
| `lib/model.ts` | `provider/model`, `group/<id>`, bare ids |
| `lib/routing.ts` | Candidate order, failure classification, rests |
| `lib/keys.ts` | Tokens, per-key model limits |
| `lib/config.ts` | Providers, groups and keys from the store and the environment |
| `lib/store.ts` | Blob and in-memory stores |
| `lib/usage.ts` | The ledger |
| `lib/http.ts` | JSON, SSE reading and writing |
| `lib/vendors/specs.ts` | The marketplace's vendor plugins, ported: base, headers, models, what to import |
| `lib/vendors/accounts.ts` | Imported accounts, their provider, and the masked listing |

The Go gateway's design references (`docs/subsystems/`) still describe the
behavior this must match; where this port differs, the difference is a row in
the table above, not a silent one.
