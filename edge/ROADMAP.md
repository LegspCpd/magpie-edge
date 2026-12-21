# Roadmap: magpie on EdgeOne Makers

The goal, in the owner's words: the whole backend rewritten in TypeScript so
that magpie runs on EdgeOne's serverless, with the **official** web UI served
as it is, magpie's environment variables and saved documents carried over, and
the plugins adapted too. Nothing is deployed from this repository; CI is the
build check.

This file is the work list and the honest status of it. Numbers here are
measured by tests, not estimated — `tests/coverage.test.ts` prints the UI
coverage on every run.

## Status

| Phase | What it means | State |
| --- | --- | --- |
| P0 · Foundation | `cloud-functions/[[default]].ts`, `edgeone.json`, build script, CI (`check` × 2 Node versions, `Edgeone contract`) | **done** |
| P1 · Gateway core | Four wire APIs both directions (whole and streaming), translation through one representation, same-protocol byte relay, provider presets, `provider/model` + `group/<id>` + bare ids, group failover, failure classification and rests, gateway keys with model limits, usage ledger | **done** |
| P2 · Verification | 31 tests: translation (all four protocols), a real HTTP round trip with a fake vendor, entry wiring, key handling, settings round trip | **done** |
| P3 · UI API parity | The official UI's scripts (its own pages and the ones its plugin pages draw) ask for **466** distinct `api(…)` paths. This deployment **implements 130** (27.9%: `state`, `providers`, `providers/groups`, `provider`, `provider/models`, `provider/key`, `providers/arrange`, `models`, `settings`, `usage`, `plugins`, `keys`, `groups`, `groups/template`, `groups/patterns`, `groups/save`, `provider/save`, `provider/delete`, `provider/test`, `caller-keys`, `caller-keys/models`, `groups/{delete,pick,arrange,preview,found,history,defaults,first,ofone,import,like}`, `usage/heatmap`, `usage/requests` (paged, filtered), `model-price`, `plugins/off`, every `settings/<name>` switch (one generic endpoint, a prefix entry in `UI_SERVED`), `plugins/builtin`, `plugins/npm`, `plugin-pages`, `masking/{allow,clear,import,preview,rules,route}`, the machine pages’ empty reads, `provider/{detect,move,accountmodels,balance}` (DeepSeek, Moonshot and SiliconFlow, which document a balance read), `keys/{import,rename,replace,remove}` (a key pool per provider), `accounts`, `accounts/import`, `status`), `sessions` and `sessions/one` (the gateway's own conversations, rebuilt from the ledger) and **answers 280 of 466** — a machine page replies with an empty shape or a 501 that says which machine it would need, so no page draws a parsing error | **in progress** |
| P4 · Settings and env migration | `settings.json` round-trips (unknown fields kept); `MAGPIE_KEYS`, `MAGPIE_PROVIDERS`, `MAGPIE_GROUPS`, `MAGPIE_ADMIN_TOKEN`, `MAGPIE_ALLOW_ANONYMOUS`, `MAGPIE_SETTINGS` | **partly** — see "not yet" below |
| P5 · Plugins | In-process registry with the same extension points; `redact` works; the marketplace's **13 vendor plugins are ported as built-in adapters** over imported sign-ins (`lib/vendors/`), with their base URLs, client headers and model lists | **partly** — token refresh per vendor and the JS plugin host are not ported |
| P6 · Vendor paths | Presets for 19 vendors over the four protocols | **partly** — no Vertex, Bedrock SigV4, mTLS, or subscription bridges |

## What "P3 · UI API parity" actually takes

The UI is `internal/gui/assets` — 213 scripts, `app.js` 23,777 lines — and it
was written against a Go server that has a local machine under it. The 264
paths split into four kinds, and they cost very different amounts:

1. **The gateway's own pages** (~70): providers, provider keys, models, groups,
   routing rules, keys, usage, status. These map onto state this deployment
   keeps, and are the ones worth doing next.
2. **Machine-only pages** (~110): agents, fields, drift, sessions, the library,
   WSL twins, Keychain sign-ins, tray and window calls. A server has nothing to
   answer these with. The right answer is the one the Go app already has for
   gateway mode: hide the page and say why (`gatewayMode`/`gatewayWhy`), rather
   than fake a reply.
3. **Sign-in flows** (~30): OAuth/paste/device-code against vendors. Only an
   API-key provider works without a browser callback; these need their own
   design (a link the operator opens), not a straight port.
4. **Plugins and appearance** (~50): plugin lists, plugin pages, wallpaper,
   locale. `plugins` is answered; the rest is mostly settings.

So the target is not 264/264 — it is *every path of kind 1 answered, and every
path of kinds 2–4 either hidden by gateway mode or answered with the UI's own
`code: "not_on_server"` shape*, which it renders as a message instead of
failing to parse.

## Next slices, in order

| Slice | Routes | Why first |
| --- | --- | --- |
| S1 · landed | `provider` (save/delete/test), `provider/models`, `provider/key`, `providers/arrange` | The Providers page is the first thing a user opens |
| S2 | `provider` (add/update/delete), `providers/import`, `presets` | Adding a provider from the UI rather than the environment |
| S3 · landed | `groups` list and save, `groups/{delete,pick,arrange,preview,found,history,defaults,first,ofone,import,like}` | The Routing page: a group made, pinned, previewed and deleted; the community gallery and imports answer why |
| S4 · partly | `usage` (summary), `usage/heatmap`, `usage/requests` (paged, filtered), `model-price`, `plugins/off` (read and set), `usage/{clear,arrange,deleted,spendcaps,recap}` | The Usage page over the ledger; the request table and its filters are still to do |
| S5 | `keys` write, `key/issue`, `key/revoke` | Gateway keys from the UI |
| S6 · landed | every `settings/<name>` switch, answered with the flat document | Settings page; a field this deployment cannot act on is stored and named in `unsupported` |
| S7 | `plugins/*` (enable, options, pages) | The Plugins page over the in-process registry |
| S9 · landed | `caller-keys`, `caller-keys/models`, and its actions (`add-key`, `rename-key`, `limit-key`, `models-key`, `admin-key`, `reset-limit-key`, `move-key`, `copy-key`, `off-key`, `delete-key`) | The Gateway page: a key made, limited and copied from the UI, with the machine-only switches answering why |
| S8 | `accounts/*` (list, import, device flows) | The imported sign-ins the vendor adapters serve; a device-code flow works without a callback and is worth adding per vendor |

Each slice lands with a test in `tests/ui.test.ts` pinning the field names the
UI reads, and moves the number in `tests/coverage.test.ts`.

## Not yet, and why (kept honest)

- **The JS plugin host** (`internal/plugin`, moejs, `host.js`): a plugin there
  runs in a long-lived process with its own state and its own timers. A Cloud
  Function has neither. What is portable is the plugin *contract* — middleware,
  a routing strategy, a tool — and that is what `cloud-functions/lib/plugins.ts`
  serves. Third-party plugin packages would need a per-request sandbox
  (`node:vm` in the Node runtime) or an Edge Function of their own.
- **Subscription sign-ins** (ChatGPT, Claude, Copilot, Gemini): magpie reads
  them from the machine it runs on (Keychain, `auth.json`, cookies) and pools
  the accounts. A deployment has no such files, and a browser-callback flow has
  nowhere to land. This is the single biggest behavioral difference from the
  desktop app, and it is a design question, not a port.
- **Vendor signers**: Vertex AI (service-account JWT), Bedrock (SigV4), mTLS
  relays, Claude's Code Assist bridge. Each needs its own auth path; WebCrypto
  can do the first two, and they are worth doing when someone needs them.
- **Affinity and pricing**: a conversation pinned to one account, and the price
  table behind Budget and the cost columns.
- **Bodies over 6 MB**: the platform's limit. The gateway says 413 with the
  size rather than truncating.

## Constraints this work keeps

1. The Go tree stays; this is a second implementation, and the Go build and its
   tests keep passing (`go build ./...`, `go vet ./...` were run at the base
   commit and on every push).
2. The UI is the official one, copied from `internal/gui/assets` by the build —
   never a rewrite, never a fork of the assets.
3. Nothing is deployed; `edgeone.json` and the route file are what an EdgeOne
   project at the repository root would build.
4. A route that is not served answers `code: "not_on_server"`, never a 404 with
   HTML or a fake success.
