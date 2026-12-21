# Parity with the original, feature by feature

The original is [magpie](https://github.com/yetone/magpie): a Go app on the
user's computer plus a local gateway. This repository keeps the gateway half and
gives up the computer half — not because it was skipped, but because a Cloud
Function is not a computer. This page is the comparison, one feature at a time,
with where each one lives here. The original's own notes are in `reference/`.

Legend: **Here** — served by this deployment. **Sync** — the machine does it and
this deployment holds the state (`/api/sync/*`). **Machine** — needs the
computer itself (a terminal, a tray, a native binary); the page says so.

## The gateway

| Original | Here |
| --- | --- |
| Four wire APIs: Chat, Responses, Messages, Gemini — served to clients and spoken upstream | **Here** — `lib/{chat,responses,anthropic,gemini}.ts`, a reader and a writer each |
| Translation between any two of them, streaming, tool calls, reasoning | **Here** — `lib/ir.ts` and the four modules; same-protocol requests are relayed as the vendor's own bytes |
| Ollama's API for a client that takes only that | **Here** — `lib/ollama.ts` |
| `/v1/magpie/route`, `/v1/magpie/trace`: what served the session's last turn, and that turn's attempts | **Here** — `lib/sessionreads.ts` |
| The status line Claude Code draws | **Here** — `lib/statusline.ts` |
| Short-lived keys, issued and revocable | **Here** — `lib/issuedkeys.ts` |
| Per-provider key pools, a key rested alone | **Here** — `lib/gateway.ts` (`keysOf`, per-key rest), `lib/routing.ts` |
| Failover over a routing group, rests by failure class | **Here** — `lib/routing.ts` |
| Affinity: a conversation stays on the account that answered it | **Here** — `lib/affinity.ts`: the session's pin is a document, and a group's `stays` says how long it holds |
| Account pools of subscription sign-ins, auto-switch on quota | **Machine** — the sign-ins live in a keychain; the marketplace vendors are ported over *imported* sign-ins (`lib/vendors/`) |
| Quota reads per subscription, reset times | **Machine** — read from the vendor's pages with the machine's cookies. `provider/balance` covers the vendors that document a balance API |
| Codex backend, Claude subscription bridge, Vertex, Bedrock SigV4, mTLS | **Machine** — each needs the vendor's own client, certificate store or signer |
| Artifacts: pages an agent publishes, served sandboxed | **Here** — `lib/artifacts.ts`, `/a/<ref>` in an opaque-origin sandbox |
| Sessions: each agent's own transcripts | **Here** for the gateway's own turns (`lib/conversations.ts`); **Sync** for an agent's files |
| Usage ledger, heatmap, request table, prices | **Here** — `lib/{usage,usageapi,pricing}.ts` |
| Budget per key | **Here** — `lib/budget.ts` |
| OTLP traces | **Here** — `lib/otlp.ts` |
| Search (a provider that cannot search, answered by a search API) | **Here** — `lib/searchapi.ts` (Tavily, Brave, Exa, Jina, SearXNG) and a `web_search` tool on the MCP server |
| The twenty-two community pages nobody published (a day card, a usage board, account usage, agent office, agent console, coding daily, harness weight, contributors, skill usage, model pricing, fingerprint, free tokens, quota, fleet, MCP tools, warmup, bench, chat, billing, UA switcher, Feishu sidebar) | **Here** — drawn by `lib/pagepack.ts` over `lib/pagereads.ts` |
| A community page plugin: its HTML in a sandboxed frame, its tab in the sidebar, the reads it declared | **Here** — `lib/pluginhost.ts`, `lib/pagebridge.ts`, served from the package through a mirror |
| A community tool plugin: its tools in the MCP server every agent shares | **Here** — `lib/calctool.ts` (calc), `lib/toolpack.ts` (winfetch, specstream, skills, memorysql, layerfs, modellens, goanyapi), `lib/searchapi.ts` (search1api, searchapi, dots) |
| A community agent plugin: the agent's model chosen here, and its requests routed by it | **Here** — `lib/agentpack.ts`, the Agents page's rows |
| A community subscription plugin: the account's endpoint and credential, the models it lists, the routing | **Here** — `lib/pluginproviders.ts`; the eleven bespoke adapters keep `lib/vendors/` |
| Every middleware plugin that is policy rather than a service: a system prompt, a model map, parameter overrides, a word guard, think tags, history trimming, fovea, Codex history and image history, tool choice, service tier, the Antigravity cloak, the privacy gate, the company guard, output strategies, empty replies, tool-arg repair, tool summaries, reserve and AgentCompass routing, notify, mail watch, session titles | **Here** — `lib/middlewareplugins.ts`, `lib/middlewarepack.ts`, from `settings.middleware` |
| The memory gateways (Hindsight, PowerContext, Nowledge Mem, Aelios, respire-memory) | **Here** — recall before a turn and capture after it, against the service the operator names |
| Discover: the community marketplace, its registry refreshed every six hours | **Here** — `lib/marketplace.ts` (a snapshot in `lib/registry.json` when no mirror answers), with the 12 subscription plugins served natively marked installed |
| One MCP server replacing the Library's several | **Here**, for what the deployment offers (`lib/mcphub.ts`); the Library's own servers are **Sync** |

## Providers and keys

| Original | Here |
| --- | --- |
| Presets a key is enough for | **Here** — `lib/presets.ts`, 19 vendors |
| Custom providers, any OpenAI-compatible base | **Here** — `provider/save`, `provider/detect` |
| Balance reads | **Here** for DeepSeek, Moonshot and SiliconFlow; a typed Balance URL is asked as the form says (admin only) |
| Gateway keys, their names, limits, admin switch | **Here** — `lib/{keys,callerkeys}.ts` |
| Subscription accounts, sign-in flows, refreshes | **Machine** for the flows; **Here** as imported sign-ins, with Factory's and Kiro's token renewal |
| Model names, aliases, visibility per agent | **Here** for the gateway's own list; the agent's own picker is **Sync** |

## The Library, agents and the machine

| Original | Here |
| --- | --- |
| Detect ~100 agents, edit their configs, restore on disconnect | **Machine**; the snapshot is kept with `PUT /api/sync/agents/<id>` |
| Library: instructions, MCP servers, skills, hooks written into agents | **Machine** for the writing; the library itself is **Sync** (`/api/sync/library`) |
| Memory: notes, digest, search | **Here** — `lib/memoryapi.ts` over MCP and the page; the digest an agent reads in its instructions is **Machine** |
| Sessions: read, search, resume, export | **Here** for the gateway's turns; **Sync** for the agents' files |
| Sync and backup over WebDAV, S3, GitHub, Drive | **Machine** for the transfer; **Here** for the stored copy, and `DATABASE_URL`/Blob for the storage |
| Privacy filter (native model), OCR, a browser bridge | **Machine** — native binaries |
| Tray, panel, window, TUI | **Machine** |

## Settings and the surface

| Original | Here |
| --- | --- |
| 333 settings fields | **Here** — every `settings/<name>` switch answers the document; a field this deployment cannot act on is named in `settings.unsupported` |
| Masking: secrets and personal data out and back | **Here** — `lib/plugins.ts` (patterns, operator rules, allow list, unmasked routes) |
| Themes, language, text size | **Here** — served with the UI; the page paints itself |
| The official web UI | **Here**, byte for byte (`internal/gui/assets`), signed in by `/boot.js?key=` |
| CLI, TUI, tray, auto-update | **Machine** |

## What is missing on purpose

Three things cannot exist on a serverless deployment, and the original's
`reference/` explains why they need the machine: the **native privacy filter**
(a C++ binary with model weights), the **terminal and desktop surfaces**
(a tray, a window, a TUI), and **self-update** (the platform owns the
deployment). Everything else is either served here or held here for the machine
that acts on it.
