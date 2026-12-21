# The port, package by package

magpie is 2.1 million lines of Go across 139 packages. A Cloud Function is a
different machine from the one that code was written for — no disk, no browser,
no user's agents, no long-lived process — so "port everything" is not "port
every package". This page is the map: every package, what it does, and where it
stands here. The status is one of

- **ported** — a module under `cloud-functions/lib/` does its job on this side;
- **pending** — portable, not written yet (the work list);
- **n/a (machine)** — its job needs the computer it runs on (a user's agent
  files, the tray, the window, a long-lived process). Its *page* answers with an
  empty shape or a 501 that says which machine it would need.

Measured by `git ls-files '*.go' | xargs wc -l`, newest first.

## The gateway and what serves it

| Package | Lines | Job | Here |
| --- | --- | --- | --- |
| `gateway` | 625,587 | The local gateway: four wire APIs, translation, routing, failover, streaming, artifacts, MCP hub | **ported** in `lib/gateway.ts`, `ir.ts`, `chat.ts`, `anthropic.ts`, `responses.ts`, `gemini.ts`, `routing.ts`, `app.ts`, plus the artifact host (`lib/artifacts.ts`), the MCP hub (`lib/mcphub.ts`) and the Ollama API (`lib/ollama.ts`) |
| `provider` | 325,638 | Vendors, models, keys, subscription accounts, quotas, presets | **ported** in `lib/presets.ts`, `vendor`s (accounts), `model.ts`, `providerapi.ts`, `keys.ts`; the subscription *sign-in flows* are **n/a** (they read a machine's keychain) — imported sign-ins instead |
| `agent` | 233,773 | ~100 coding agents: detection and config wiring | **the file writes stay the machine's; the state is served**: `PUT /api/sync/agents/<id>` keeps a machine's config snapshot here and another machine applies it. The Agents page still answers an empty list (nothing is installed *here*) |
| `gui` | 154,074 | The Wails desktop shell and the JSON API behind the window | **partly ported**: the JSON API's gateway/provider/routing/usage/settings routes are served (`lib/app.ts`); the window, tray and native calls are **n/a** |
| `library` | 153,650 | Instructions, MCP servers, skills, hooks written into agents | **the writing stays the machine's; the library is served**: `POST`/`GET /api/sync/library` keeps the instructions, servers and skills here for any machine to apply |
| `sessions` | 104,620 | Reading each agent's own session files | **ported**: the gateway's own conversations are rebuilt from the ledger (`lib/conversations.ts`), and `POST`/`GET /api/sync/sessions` holds an agent's own session rows for another machine |
| `cli` | 60,690 | The `magpie` command | **n/a**: a deployment has no terminal; its *settings* and *providers* commands are the API |
| `usage` | 55,848 | The ledger, its caches and exports | **ported** in `lib/usage.ts`, `usageapi.ts`, `pricing.ts` (the binary shard caches are replaced by one row per document) |
| `plugin` | 53,858 | The JS plugin host (moejs) | **partly**: the plugin *contract* runs in process (`lib/plugins.ts`); the host process is **n/a** |
| `redact` | 29,861 | Scrubbing secrets out of logs and archives | **ported** in `lib/plugins.ts` (`maskText`, allow list, rules) |
| `davsync` | 28,813 | WebDAV/S3/GitHub sync and encrypted backups | **the transfer stays the machine's; the copies live here**: the sync API above is the deployment's side of it, and a backup is a document in the same store |
| `pii` | 21,212 | The native privacy filter (C++) | **n/a**: a native process with model weights |
| `update` | 19,267 | Self-update, the launcher, signature checks | **n/a**: the platform serves the deployment |
| `catalog` | 17,410 | The model catalog and its metadata | **ported** in `lib/presets.ts` and the model list |
| `proc` | 13,495 | Process control (start, stop, wait) | **n/a (machine)** |
| `edit` | 12,006 | Editing another app's config files safely | **n/a (machine)** |
| `tui`, `claudetui`, `tuidrive` | 21,112 | The terminal UI and driving an agent's TUI | **n/a (machine)** |
| `settings` | 10,546 | The settings document | **ported** in `lib/settings.ts`, `settingsapi.ts` |
| `netproxy` | 10,340 | Proxies, tunnels, HTTP/1.1 choices | **partly**: a provider's proxy can be set in its config; tunnel modes are **n/a** |
| `access` | 8,724 | Gateway keys and their limits | **ported** in `lib/keys.ts`, `callerkeys.ts` |
| `memory` | 8,341 | The memory MCP server and its digest | **ported** in `lib/memoryapi.ts`: `/mcp/memory` (tools `memory_add`, `memory_search`) and the Memory page's reads over Blob. The digest written into an agent's instructions stays the machine's |
| `artifact` | 8,190 | Pages agents publish for the user | **ported** in `lib/artifacts.ts`: `POST /api/artifacts` stores a page, `/a/<ref>` serves it with a strict sandbox, `GET /api/artifacts` lists them |
| `backup` | 7,400 | Sealed backup files | **the transfer stays the machine's; the copies live here**: a backup is a document in the same store (`/api/sync/*`), and `DATABASE_URL`/Blob is where it stays |
| `codexcat` | 5,462 | Codex's own file formats | **n/a (machine)** |
| `appdir` | 4,850 | Where magpie keeps its files | **n/a**: a function has no files; the Blob store takes its place |
| `middleware` | 3,913 | The JS gateway middleware chain | **partly**: in-process middleware exists; the JS modules are **n/a** |
| `usageapi` | 3,543 | The remote usage API | **ported** in `lib/usageapi.ts` |
| `routes` | 2,699 | Routing strategies | **ported** in `lib/routing.ts` (order, rotation, least-used, weight, smart, cheapest, speed) |
| `budget` | 2,694 | Per-key spend caps | **ported** in `lib/budget.ts`: a key's tokens or dollars in a window, checked against the ledger before its request goes out (`caller-keys/budget-key` sets it) |
| `otlp` | 2,663 | OpenTelemetry export | **ported** in `lib/otlp.ts`: one span per request to `${OTEL_EXPORTER_OTLP_ENDPOINT}/v1/traces` (OTLP/JSON), best effort |
| `masking` | 2,494 | The masking rules editor | **ported** in `maskingapi.ts` |
| `fasttools`, `skillscan`, `imgmask`, `ppocr`, `imagemcp`, `browsermcp` | 13,000 | Agent-side helpers, local OCR, a browser bridge | **n/a (machine)** |

Everything smaller than ~1,700 lines is a helper (a cache, a lock, a clock, a
tiny format) that this side either does with the platform's own tools or does
not need at all; `edge/ROADMAP.md` lists the ones with a page still to answer.

## What "ported" holds to

A package is ported when its behaviour has a module here **and** a test that
would fail without it. The tests are `tests/*.ts`; `npm test` prints both the
count and how much of the UI's own `api()` surface is answered.

## What is left, in the order worth doing

1. `otlp` — traces to a collector, from the ledger's rows.
2. `artifact` — a page host over static files and Blob.
3. The gateway's remaining routes: the Ollama API (a small shim), `/v1/magpie/*`
   reads, the MCP hub.

## The database

A deployment that sets `DATABASE_URL` keeps everything above in Postgres
instead of Blob: `lib/pgstore.ts` is the same `Store` interface over Neon's
HTTP driver (one table, `magpie_docs`, a document per name, a listing by
prefix). Nothing above it changes — providers, groups, keys, settings, the
ledger, memory, conversations and the sync documents all use the same calls.
Without `DATABASE_URL` the Blob store answers, and without either the instance's
memory answers and every write is refused.
