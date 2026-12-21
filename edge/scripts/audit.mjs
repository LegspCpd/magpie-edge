/**
 * A static scan of the port's own source: the failures a type checker does not
 * catch, and the smells a reviewer would otherwise have to count by hand.
 *
 * Hard failures (exit 1): a secret in the source, `eval`/`new Function`, an
 * unbounded loop, `process.env` read instead of the deployment's `env`, and a
 * `console.log` left in a module that runs per request.
 *
 * Warnings (printed, exit 0): `any`, empty catches, TODOs, the biggest files,
 * and exports nothing else references.
 */
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const source = path.join(root, "cloud-functions");

const failures = [];
const warnings = [];

async function filesUnder(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await filesUnder(full)));
    else if (entry.name.endsWith(".ts")) out.push(full);
  }
  return out;
}

const files = await filesUnder(source);
const texts = new Map();
for (const file of files) texts.set(file, await readFile(file, "utf8"));

const rel = (file) => path.relative(root, file).replace(/\\/g, "/");

// ---- the hard failures -------------------------------------------------------
const SECRETS = [
  { name: "an OpenAI-style key", pattern: /\bsk-[A-Za-z0-9]{20,}\b/ },
  { name: "a GitHub token", pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { name: "an AWS key id", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "a private key", pattern: /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
];

for (const [file, text] of texts) {
  for (const { name, pattern } of SECRETS) {
    // The masking patterns name these shapes on purpose; a literal is what
    // matters, so a line that is a regex source is skipped.
    for (const line of text.split("\n")) {
      if (/new RegExp|\/\^|\/\\b|pattern:/.test(line)) continue;
      if (pattern.test(line)) failures.push(`${rel(file)}: ${name} looks hard-coded: ${line.trim().slice(0, 80)}`);
    }
  }
  if (/\beval\s*\(/.test(text)) failures.push(`${rel(file)}: eval()`);
  if (/new\s+Function\s*\(/.test(text)) failures.push(`${rel(file)}: new Function()`);
  if (/\bwhile\s*\(\s*true\s*\)/.test(text) || /for\s*\(\s*;\s*;\s*\)/.test(text)) {
    failures.push(`${rel(file)}: an unbounded loop`);
  }
  if (/process\.env\b/.test(text)) failures.push(`${rel(file)}: reads process.env instead of the deployment's env`);
  if (/\bconsole\.log\s*\(/.test(text)) failures.push(`${rel(file)}: console.log in a module that runs per request`);
}

// ---- the smells --------------------------------------------------------------
const exportsByName = new Map();
for (const [file, text] of texts) {
  for (const match of text.matchAll(/export (?:async )?function ([A-Za-z0-9_]+)/g)) {
    const list = exportsByName.get(match[1]) ?? [];
    list.push(rel(file));
    exportsByName.set(match[1], list);
  }
}

let anyCount = 0;
let emptyCatch = 0;
let todos = 0;
const sizes = [];
for (const [file, text] of texts) {
  anyCount += (text.match(/:\s*any\b/g) ?? []).length;
  emptyCatch += (text.match(/catch\s*(\([^)]*\))?\s*\{\s*\}/g) ?? []).length;
  todos += (text.match(/TODO|FIXME|XXX/g) ?? []).length;
  sizes.push({ file: rel(file), lines: text.split("\n").length });
}

// A test that imports an export is a use of it: the corpus is both trees.
const testsDir = path.join(root, "tests");
const testTexts = [];
for (const file of await filesUnder(testsDir)) testTexts.push(await readFile(file, "utf8"));
const corpus = [...texts.values(), ...testTexts].join("\n");

for (const [name, where] of exportsByName) {
  const uses = corpus.split(name).length - 1;
  if (uses <= 1) warnings.push(`export ${name} (${where.join(", ")}) is not referenced anywhere`);
}

sizes.sort((a, b) => b.lines - a.lines);
warnings.push(`${anyCount} explicit any, ${emptyCatch} empty catches, ${todos} TODO/FIXME`);
warnings.push(`largest modules: ${sizes.slice(0, 5).map((entry) => `${entry.file} (${entry.lines})`).join(", ")}`);

// ---- the report --------------------------------------------------------------
console.log(`  scanned ${files.length} modules under cloud-functions/`);
for (const warning of warnings) console.log(`  · ${warning}`);
if (failures.length > 0) {
  console.error("\n  failures:");
  for (const failure of failures) console.error(`  ✗ ${failure}`);
  process.exit(1);
}
console.log("  ✓ no secrets, no eval, no unbounded loops, no process.env, no console.log");
