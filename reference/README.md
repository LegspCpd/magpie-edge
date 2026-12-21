# The original's design notes

These pages are **magpie's own** — the design references of the Go
implementation (github.com/yetone/magpie), kept here because they are the
behaviour this port has to match:

- `subsystems/` — one page per subsystem: responsibilities, sources of truth,
  runtime paths, state transitions, failure behaviour, verification.
- `reference.md` — the product's reference: every command, setting and agent.
- `code-standards.md` — the rules the original's reviews hold changes to; the
  ones that still bind this port are summarised in `AGENTS.md`.
- `translating.md`, `contributors.md`, `integrating.md`, `session-relocation.md`
  — how strings, community PRs and other tools meet the app.

The source links inside them point at Go files that are not in this repository
(they live upstream). Read them for what a subsystem *does*; the port's own
module is named in `edge/PORT.md`.
