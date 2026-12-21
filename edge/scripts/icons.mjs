/**
 * Give every vendor of the catalogue and every marketplace plugin a real mark.
 *
 * The official UI's assets carry 242 icons, named as the app's own presets name
 * them; the marketplace's hundred-odd plugins are named differently again, and
 * a card with no picture is a row of text. This script fills the gap in two
 * ways, in this order:
 *
 *   1. an asset whose name matches the provider's (normalised: case, `-`, `_`
 *      and separators dropped), or closely enough (a prefix, or the provider's
 *      name inside the asset's);
 *   2. the icon the marketplace's own registry gives the plugin, downloaded
 *      through jsDelivr — the raw URL it names is not reachable from here, the
 *      same file through a mirror is.
 *
 * The picture lands in `internal/gui/assets/icons/<id>-color.<ext>`, which the
 * build copies and the CDN serves, so the window's own `/icons/<id>.svg` (which
 * redirects to `-color`) finds it. A vendor nothing matches keeps the mark the
 * function draws from its name.
 *
 *   node edge/scripts/icons.mjs            # fill what is missing
 *   node edge/scripts/icons.mjs --report   # only say what the coverage is
 */
import { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const iconsDir = path.join(root, "internal", "gui", "assets", "icons");
const registry = JSON.parse(readFileSync(path.join(root, "cloud-functions", "lib", "registry.json"), "utf8"));
const presets = JSON.parse(readFileSync(path.join(root, "cloud-functions", "lib", "presets.json"), "utf8"));

const report = process.argv.includes("--report");
const assets = readdirSync(iconsDir);
const normal = (name) => name.toLowerCase().replace(/^(-color|-app)|(-color)$/g, "").replace(/[^a-z0-9]/g, "");

/** The asset for a name: an exact normalised match first, then the closest. */
function assetFor(id) {
  const wanted = normal(String(id));
  if (!wanted) return undefined;
  const byNormal = new Map();
  for (const file of assets) {
    const key = normal(file.replace(/\.[a-z0-9]+$/i, ""));
    if (!byNormal.has(key)) byNormal.set(key, file);
  }
  if (byNormal.has(wanted)) return byNormal.get(wanted);
  // a provider whose id carries a suffix: `kimi-work` is `kimi`
  for (const [key, file] of byNormal) {
    if (key.length >= 4 && (wanted.startsWith(key) || key.startsWith(wanted))) return file;
  }
  for (const [key, file] of byNormal) {
    if (key.length >= 5 && wanted.includes(key)) return file;
  }
  return undefined;
}

/** The marketplace's own icon for a package, through a mirror that answers here. */
function mirrorOf(url) {
  const raw = /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/.exec(url ?? "");
  if (raw) return `https://fastly.jsdelivr.net/gh/${raw[1]}/${raw[2]}@${raw[3]}/${raw[4]}`;
  const gh = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/raw\/([^/]+)\/(.+)$/.exec(url ?? "");
  if (gh) return `https://fastly.jsdelivr.net/gh/${gh[1]}/${gh[2]}@${gh[3]}/${gh[4]}`;
  return url ?? "";
}

/** A raster picture wrapped in an SVG, so the window's mask can draw it. */
function wrapped(mime, base64) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="48" height="48"><image href="data:${mime};base64,${base64}" width="48" height="48" preserveAspectRatio="xMidYMid meet"/></svg>`;
}

const MIME = { icon: "image/x-icon", "vnd.microsoft.icon": "image/x-icon", png: "image/png", jpeg: "image/jpeg", jpg: "image/jpeg", webp: "image/webp" };

/** The picture an entry names: an SVG as itself, anything else wrapped in one. */
function pictureOf(type, bytes) {
  const base64 = Buffer.from(bytes).toString("base64");
  if (/svg/.test(type)) return { text: Buffer.from(bytes).toString("utf8"), ext: "svg" };
  const kind = Object.keys(MIME).find((key) => type.includes(key));
  if (!kind) return undefined;
  return { text: wrapped(MIME[kind], base64), ext: "svg" };
}

async function download(url) {
  if (!url) return undefined;
  // The registry names some icons as its own asset instead of a URL.
  if (!/[:/]/.test(url)) {
    const local = assets.find((file) => file.replace(/\.[a-z0-9]+$/i, "") === url);
    if (local) return { text: readFileSync(path.join(iconsDir, local), "utf8"), ext: local.split(".").pop() };
    return undefined;
  }
  // An inline picture is the picture.
  const inline = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  if (inline) {
    const bytes = Buffer.from(inline[2], "base64");
    return pictureOf(inline[1], new Uint8Array(bytes));
  }
  try {
    const answer = await fetch(mirrorOf(url), {
      headers: { "user-agent": "Mozilla/5.0 (compatible; magpie-edge icons)", accept: "image/*" },
      signal: AbortSignal.timeout(4_000),
    });
    if (!answer.ok) return undefined;
    const type = answer.headers.get("content-type") ?? "";
    const bytes = new Uint8Array(await answer.arrayBuffer());
    if (bytes.length < 60) return undefined;
    return pictureOf(type, bytes);
  } catch {
    return undefined;
  }
}

/** The site a vendor's own name suggests, asked for its icon. */
async function fromWebsite(id) {
  const base = String(id)
    .replace(/-(cn|global|app|pass|plan|code|free|team|enterprise|tui|cli|auth|cookie|account|studio|web|decision|workers-ai|api|portal|bench|design|desktop|mac)$/g, "")
    .replace(/^(google|gcp|sap|huawei|tencent|baidu|aliyun|alibaba)-/, "");
  if (base.length < 2) return undefined;
  const hosts = [`${base}.com`, `www.${base}.com`, `${base}.ai`, `${base}.io`, `${base}.dev`, `${base}.app`, `${base}.cn`];
  for (const host of hosts.slice(0, 4)) {
    const got = await download(`https://${host}/favicon.ico`);
    if (got) return got;
  }
  return undefined;
}

const wanted = new Map();
for (const preset of presets) {
  if (preset.icon) wanted.set(preset.icon.replace(/-color$/, ""), undefined);
  else wanted.set(preset.id, undefined);
}
const registryEntries = (registry.plugins ?? []).filter((entry) => !entry.kind || entry.kind === "provider");
for (const entry of registryEntries) {
  const ids = Array.isArray(entry.providers) && entry.providers.length > 0 ? entry.providers : [entry.package.split("/").pop()];
  for (const id of ids) if (!wanted.has(id)) wanted.set(id, entry.icon);
}

const filled = [];
const copied = [];
const missing = [];
for (const [id, iconUrl] of wanted) {
  const has = assets.some((file) => normal(file.replace(/\.[a-z0-9]+$/i, "")) === normal(id));
  if (has) continue;
  const target = assets.find((file) => file.startsWith(`${id}-color.`)) ?? assets.find((file) => file.startsWith(`${id}.`));
  if (target) continue;
  const local = assetFor(id);
  if (local) {
    const ext = path.extname(local).slice(1);
    copyFileSync(path.join(iconsDir, local), path.join(iconsDir, `${id}-color.${ext}`));
    copied.push(`${id} ← ${local}`);
    continue;
  }
  if (report) {
    missing.push(`${id} (${iconUrl ? "registry" : "no icon"})`);
    continue;
  }
  const got = (await download(iconUrl)) ?? (await fromWebsite(id));
  if (got) {
    writeFileSync(path.join(iconsDir, `${id}-color.${got.ext}`), got.text);
    filled.push(`${id} (${got.ext})`);
  } else {
    missing.push(`${id} (${iconUrl ? "unreachable" : "no icon"})`);
  }
}

console.log(`  ${wanted.size} vendor names`);
console.log(`  ${copied.length} matched from the app's own assets`);
if (filled.length > 0) console.log(`  ${filled.length} downloaded from the marketplace`);
if (missing.length > 0) console.log(`  ${missing.length} still drawn from their name: ${missing.slice(0, 20).join(", ")}`);
if (!report && (copied.length > 0 || filled.length > 0)) console.log("  icons written into internal/gui/assets/icons");
