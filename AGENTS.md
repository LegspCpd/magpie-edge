# Notes for coding agents

This repository is **magpie-edge**: the gateway half of magpie, rewritten in
TypeScript to run on EdgeOne Makers. The original Go implementation is
[upstream](https://github.com/yetone/magpie); its design notes are in
`reference/` and are the behaviour this port must match.

## What runs, and what is checked

- Every route is served by `cloud-functions/[[default]].ts`; the work lives in
  `cloud-functions/lib/`, one module per job.
- `npm run check` is the whole check: `tsc --noEmit`, `vitest` (161 tests) and
  the build (which copies the official UI and bundles the function with guards).
  CI runs it on Node 20 and 22, a contract job, and the platform's own build (a production install and `npm run build`) — about a minute.
- There is no other test suite. The original's Go tests are not here.

## Rules that come from the original's own code standards

`reference/code-standards.md` is the original's, and the rules that still bind
this port are:

- **A failed read, parse or hash means "unknown"** — never "empty", "none" or
  "equal". A store that cannot be read answers an error, and a write that would
  overwrite what it could not read is refused.
- **Whatever the environment holds is not written into the store.** A key,
  provider or group from `MAGPIE_KEYS` / `MAGPIE_PROVIDERS` / `MAGPIE_GROUPS` is
  read-only from the API (a write answers 409); deleting one leaves a tombstone
  so it does not come back.
- **Credentials never leave the operator's layer.** A stored credential goes to
  its own vendor's origin and nowhere else; revealing one needs the admin token;
  a URL a caller chose is asked with the caller's own token, never the stored
  one; a published page runs in a sandbox with no same-origin power.
- **A change that touches no Go file cannot break the original** — there are no
  Go files. Every change lands on `main` and runs the port's own check.

## Adding a capability

1. Find the original's behaviour in `reference/subsystems/` (and the source link
   it names).
2. Write the module under `cloud-functions/lib/`, with the route wired in
   `lib/app.ts` and the path added to `UI_SERVED` (and `UI_WRITE` if it writes)
   so the coverage harness counts it.
3. Add a test under `tests/` that fails without the change.
4. Update `edge/README.md` (routes, environment), `edge/PORT.md` (the package's
   status) and `edge/PARITY.md` (the feature).
