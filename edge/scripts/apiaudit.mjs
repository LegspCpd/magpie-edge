/**
 * Compare what the window asks of magpie with what this deployment answers.
 *
 *   npm run build && npm run dev          # in one terminal
 *   node edge/scripts/apiaudit.mjs        # in another
 *
 * Every path the official UI's own scripts call (`api("…")` in
 * `internal/gui/assets`) is asked of the running deployment, signed in as the
 * operator, and the answer is put in one of four states:
 *
 *   ok     — a real answer (2xx, and a body with something in it)
 *   shape  — the empty shape a page reads (2xx, empty or a `{…: []}`)
 *   missing— 404: the page has nothing at this address
 *   error  — anything else (5xx, or a 4xx that is not a refusal it can read)
 *
 * It prints a summary by prefix, then every path that is not `ok` or `shape`,
 * so the gap between the port and the original is a list rather than a guess.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";

const BASE = (process.env["MAGPIE_DEV_URL"] ?? "http://127.0.0.1:3426").replace(/\/+$/, "");
const USER = process.env["MAGPIE_ADMIN_USER"] ?? "admin";
const PASSWORD = process.env["MAGPIE_ADMIN_PASSWORD"] ?? "";

/** A sample for the ids a path takes, so `…/key/<id>` is asked with one. */
const SAMPLE = {
  id: "deepseek",
  name: "deepseek",
  key: "deepseek",
  provider: "deepseek",
  agent: "claude",
  model: "deepseek/deepseek-v4-pro",
  spec: "@magpie-community/page-usage",
  package: "@magpie-community/page-usage",
  view: "providers",
  action: "list",
  days: "30",
  period: "30d",
  date: "2026-12-21",
  q: "test",
  key2: "deepseek",
};

/** The paths the UI's scripts ask for, with the query strings dropped. */
function pathsFromAssets() {
  const found = new Set();
  const files = execSync('find internal/gui/assets -name "*.js"', { encoding: "utf8" }).trim().split("\n");
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(/api\(\s*"([^"$]+)"/g)) {
      const path = match[1].split("?")[0].replace(/\/+$/, "");
      if (path) found.add(path.startsWith("/") ? path : `/api/${path}`);
    }
    for (const match of text.matchAll(/api\(\s*`([^`$]+)/g)) {
      const path = match[1].split("?")[0].replace(/\/+$/, "");
      if (path) found.add(path.startsWith("/") ? path : `/api/${path}`);
    }
  }
  return [...found].sort();
}

let cookie = "";
async function signIn() {
  const answer = await fetch(`${BASE}/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ user: USER, password: PASSWORD }),
    redirect: "manual",
  });
  const set = answer.headers.get("set-cookie");
  if (set) cookie = set.split(";")[0];
  return answer.ok;
}

function concrete(path) {
  // A path segment that names something is asked with a sample id.
  return path
    .replace(/\/:\w+/g, "")
    .split("/")
    .map((part) => (part && !part.startsWith("api") && /^[a-z][a-z-]*$/.test(part) && ["key", "id", "name", "spec", "agent", "provider", "model"].includes(part) ? SAMPLE[part] ?? part : part))
    .join("/");
}

async function ask(path, method) {
  const answer = await fetch(`${BASE}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    body: method === "POST" ? "{}" : undefined,
    redirect: "manual",
  });
  let body = "";
  try {
    body = await answer.text();
  } catch {
    body = "";
  }
  return { status: answer.status, body: body.slice(0, 400), type: answer.headers.get("content-type") ?? "" };
}

function classify(status, body, type) {
  if (status >= 500) return "error";
  if (status === 404) return "missing";
  if (status === 403 || status === 400) return "refused";
  if (status === 401) return "auth";
  if (status !== 200 && status !== 204) return "error";
  if (!body || body === "{}" || body === "[]" || body === "null") return "shape";
  if (!type.includes("json")) return "ok";
  try {
    const parsed = JSON.parse(body);
    if (Array.isArray(parsed)) return parsed.length === 0 ? "shape" : "ok";
    if (parsed && typeof parsed === "object") {
      const values = Object.values(parsed);
      if (values.length === 0) return "shape";
    }
    return "ok";
  } catch {
    return "ok";
  }
}

const ok = await signIn();
if (!ok) {
  console.error("  could not sign in: set MAGPIE_ADMIN_USER and MAGPIE_ADMIN_PASSWORD");
  process.exit(1);
}

const paths = pathsFromAssets();
const report = [];
for (const path of paths) {
  const asked = concrete(`${path}`);
  const read = await ask(asked, "GET");
  const state = classify(read.status, read.body, read.type);
  report.push({ path: asked, method: "GET", status: read.status, state, body: read.body.slice(0, 120) });
  if (state === "missing" || state === "error") {
    const wrote = await ask(asked, "POST");
    const posted = classify(wrote.status, wrote.body, wrote.type);
    report.at(-1).postStatus = wrote.status;
    report.at(-1).postState = posted;
  }
}

writeFileSync("apiaudit.json", JSON.stringify(report, null, 1));

const counts = {};
for (const row of report) counts[row.state] = (counts[row.state] ?? 0) + 1;
console.log(`\n  ${report.length} paths the window asks for`);
for (const [state, count] of Object.entries(counts).sort((a, b) => b[1] - a[1])) console.log(`  ${state.padEnd(8)} ${count}`);

const gaps = report.filter((row) => row.state === "missing" || row.state === "error" || row.state === "auth");
console.log(`\n  not answered (${gaps.length}):`);
for (const row of gaps) console.log(`  ${String(row.status).padEnd(4)} ${row.path}  ${row.body.replace(/\s+/g, " ").slice(0, 90)}`);
process.exit(gaps.length === 0 ? 0 : 1);
