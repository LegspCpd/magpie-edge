# magpie-edge

magpie's gateway, rewritten in TypeScript for **EdgeOne Makers** — one pool of
the plans and keys you already pay for, served to every agent from a
serverless deployment, with the official web UI.

This is **not** the desktop app. It is the gateway half of [magpie](https://github.com/yetone/magpie)
— providers, routing, failover, protocol translation, usage, keys, masking,
plugins — running where there is no computer to run it on: no disk, no Keychain,
no agent config files, a 6 MB request body and a 120-second turn.

```
agent (Claude Code, Codex, Gemini CLI, Cursor …)
   │  OpenAI Chat · OpenAI Responses · Anthropic Messages · Gemini · Ollama
   ▼
cloud-functions/[[default]].ts        one function, every route
   ├─ lib/gateway.ts                  read → parse → resolve → plan → attempt → relay → record
   ├─ lib/{chat,anthropic,responses,gemini}.ts   a reader and a writer per protocol
   ├─ lib/routing.ts                  candidate order, failure classes, rests
   ├─ lib/{keys,callerkeys,budget}.ts gateway keys, their switches, their spend caps
   ├─ lib/{providerapi,presets,model}.ts  providers, presets, model refs
   ├─ lib/{usage,usageapi,pricing}.ts the ledger, its pages, the prices
   ├─ lib/{memoryapi,mcphub}.ts       memory over MCP, the one MCP server
   ├─ lib/{ollama,artifacts,otlp}.ts  the Ollama API, published pages, traces
   ├─ lib/{syncapi,conversations}.ts  the machine's state, the gateway's sessions
   └─ lib/vendors/                    the marketplace's 13 vendor plugins, ported
```

## Quick start

```sh
npm ci
npm run check          # typecheck + static audit + 177 tests + build, about a minute
npm run dev            # the deployment on http://127.0.0.1:3426, the way the platform runs it
```

`npm run dev` builds nothing: run `npm run build` first, then `npm run dev` with
the same variables a deployment gets (`MAGPIE_KEYS`, `MAGPIE_ADMIN_USER`,
`MAGPIE_ADMIN_PASSWORD`, …). It serves `edge/dist/public` in front and the
function behind it, exactly as the platform does, so `/login` and the pages work
on loopback.

With it running, two scripts walk the UI in the Chrome already on the machine:

```sh
npm run browse   # every page, and every console error or failed read it made
npm run shots    # a screenshot per page, in edge/dist/shots/
```

To run it on EdgeOne: a project at this repository's root (it reads
`edgeone.json` and `cloud-functions/`), the build command `npm run build`, the
output folder `edge/dist/public`, and at least one environment variable:

| Variable | Example | Meaning |
| --- | --- | --- |
| `MAGPIE_KEYS` | `magpie,sk-live-1:work:claude` | Tokens allowed in (`token`, or `token:name:agent`) |
| `MAGPIE_PROVIDERS` | `deepseek=sk-…,moonshot=api.moonshot.cn/v1\|sk-…` | Preset and key, an optional `base\|` before it |
| `MAGPIE_GROUPS` | `opus=anthropic/claude-opus-4-9,openrouter/…\|smart` | Groups by `;`, members by `,`, the mode after `\|` |
| `MAGPIE_ADMIN_USER` | `you@example.com` | The admin's username or email — with the password, the login the deployment opens on |
| `MAGPIE_ADMIN_PASSWORD` | `a long passphrase` | The admin's password. **Set it**: without it there is no account and the pages answer everyone who holds a key |
| `MAGPIE_ADMIN_TOKEN` | `adm-…` | A token a program may use instead of the login |
| `MAGPIE_SESSION_SECRET` | any long random string | Signs the login cookie; without it one is derived from the account |
| `MAGPIE_ALLOW_ANONYMOUS` | `1` | Serve callers with no key — **only** for a gateway you keep private |
| `MAGPIE_SETTINGS` | `{"theme":"dark","maskSecrets":true}` | Settings fields a `settings.json` would hold |
| `DATABASE_URL` | `postgres://…` | Keep everything in Postgres (Neon) instead of Blob |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | `https://collector.example` | Send a span per request (OTLP/JSON) |

Then point an agent at it:

```sh
export ANTHROPIC_BASE_URL=https://<project>.edgeone.app
export ANTHROPIC_API_KEY=<a MAGPIE_KEYS token>
claude
```

The web UI is the official one: `internal/gui/assets`, copied by the build —
never a rewrite. Sign in at `/login` (the admin account above; five wrong tries
wait ten minutes); the session is an HttpOnly cookie that stands in for the
gateway key the pages would otherwise need, and `/logout` ends it.
An agent's wire API (`/v1/chat/completions`, `/v1/messages`, `/v1/models`, the
Ollama API) is never behind the login: it has its own gateway key.

## What it does, and what it leaves to a machine

Everything a gateway can do without a computer is here: four wire APIs in both
directions (streaming, tool calls, reasoning), a key pool per provider with
per-key rests, routing groups with failover, gateway keys with admin switches
and budgets, the usage ledger and its pages, masking, memory, sessions the
gateway itself served, published pages, traces, the Ollama API, one MCP server,
and the marketplace's vendor plugins over imported sign-ins.

What stays on a machine, because only a machine can do it: writing another
app's config files, the Library's files, reading an agent's own session files,
the tray and the TUI, the native privacy filter, and self-update. Their *state*
is served (`/api/sync/*`) so a machine can apply it; their pages say so
otherwise.

`edge/PORT.md` is the package-by-package map (139 Go packages, nothing left
pending), `edge/ROADMAP.md` the remaining polish, `edge/PARITY.md` the
feature-by-feature comparison with the original, and `reference/` the original's
own design notes.

## Layout

| Path | What |
| --- | --- |
| `cloud-functions/[[default]].ts` | The function EdgeOne calls |
| `cloud-functions/lib/` | The backend, one module per job |
| `tests/` | 160 tests (`npm test`), the only suite this project runs |
| `edge/` | Build script, docs, roadmap, parity, port map |
| `edgeone.json` | Build command, output folder, the function's 120 s limit |
| `internal/gui/assets/` | The official web UI, served as it is |
| `reference/` | The original Go implementation's design notes |

## License

MIT, as the original. The web UI under `internal/gui/assets/` and the design
notes under `reference/` come from magpie, by yetone and its contributors.
