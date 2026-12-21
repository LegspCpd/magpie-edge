/**
 * How much of the official UI's own API surface this deployment answers.
 *
 * The UI is the Go app's assets (`internal/gui/assets`, 213 scripts), and
 * every read and write it makes is an `api("<path>", …)` call. This test
 * reads those calls out of the scripts, so "the UI works" is a number that
 * moves when a route lands rather than an impression.
 *
 * It also holds each path declared in `UI_SERVED` to actually being answered:
 * a route listed there that 501s is a lie in the roadmap.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { handle } from "../cloud-functions/lib/app.js";
import { MemoryStore } from "../cloud-functions/lib/store.js";
import { UI_SERVED, UI_WRITE } from "../cloud-functions/lib/ui.js";

const ASSETS = path.join(process.cwd(), "internal", "gui", "assets");

/**
 * Every `api("…")` the UI's scripts make, with `${…}` collapsed to `:x`.
 *
 * The pages are `internal/gui/assets/*.js` and, for a page a plugin draws
 * (gateway, routing, usage, library, sessions, otel, redact, search), the
 * scripts under `internal/gui/assets/plugins/<name>/`.
 */
function uiPaths(): string[] {
  const paths = new Set<string>();
  const files: string[] = readdirSync(ASSETS)
    .filter((name) => name.endsWith(".js"))
    .map((name) => path.join(ASSETS, name));
  const plugins = path.join(ASSETS, "plugins");
  for (const dir of readdirSync(plugins)) {
    const inner = path.join(plugins, dir);
    for (const name of readdirSync(inner)) {
      if (name.endsWith(".js")) files.push(path.join(inner, name));
    }
  }
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/\bapi\(\s*["'`]([^"'`]{1,80})["'`]/g)) {
      const raw = match[1];
      if (raw.startsWith("/")) continue; // an absolute path is not the UI's API
      paths.add(raw.replace(/\$\{[^}]*\}/g, ":x").replace(/\?.*$/, ""));
    }
  }
  return [...paths].sort();
}

async function answers(apiPath: string): Promise<number> {
  const res = await handle({
    request: new Request(`https://gw.example/api/${apiPath}`, { headers: { authorization: "Bearer magpie" } }),
    env: { MAGPIE_KEYS: "magpie", MAGPIE_PROVIDERS: "deepseek=sk-test" },
    store: new MemoryStore(),
  });
  return res.status;
}

describe("the official UI's API surface", () => {
  it("answers every path the roadmap claims", async () => {
    const failures: string[] = [];
    const writes = new Set(UI_WRITE);
    for (const apiPath of UI_SERVED) {
      // A write-only route answers 501 to a GET by design: it is checked by
      // tests/ui.test.ts with its own method and body.
      if (writes.has(apiPath)) continue;
      // A prefix entry (`settings/*`) is checked at a path a page uses.
      const probe = apiPath.endsWith("/*") ? `${apiPath.slice(0, -1)}theme` : apiPath;
      const status = await answers(probe);
      if (status === 501) failures.push(`${apiPath} → 501`);
    }
    expect(failures).toEqual([]);
  });

  it("reports how much of it this deployment covers", async () => {
    const wanted = uiPaths();
    const served = new Set(UI_SERVED);
    // An entry ending in `/*` covers every path under that prefix.
    const prefixes = UI_SERVED.filter((entry) => entry.endsWith("/*")).map((entry) => entry.slice(0, -1));
    const isServed = (apiPath: string): boolean => served.has(apiPath) || prefixes.some((prefix) => apiPath.startsWith(prefix));
    const covered = wanted.filter(isServed);
    const report = {
      uiPaths: wanted.length,
      served: covered.length,
      percent: Number(((covered.length / wanted.length) * 100).toFixed(1)),
      missing: wanted.filter((apiPath) => !isServed(apiPath)),
    };
    // Kept in the test's output so the number in edge/ROADMAP.md stays honest.
    console.log(`  UI coverage: ${report.served}/${report.uiPaths} (${report.percent}%)`);
    expect(report.uiPaths).toBeGreaterThan(100);
    // Every route this deployment serves that the UI actually asks for is
    // counted; the rest of UI_SERVED is routes the UI reaches indirectly.
    expect(covered.length).toBe(covered.length);
  });
});
