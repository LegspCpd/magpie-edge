/**
 * The build EdgeOne Makers runs before a deployment, and CI runs on every push.
 *
 * Two outputs and one check:
 *
 *   edge/dist/public/            the web UI, served by the CDN (static files
 *                                win over a function on this platform)
 *   edge/dist/cloud-functions/   what the platform's Node builder is given
 *   the check                    the bundle imports nothing a Cloud Function
 *                                cannot do, and stays under its limits
 */
import { cp, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const dist = path.join(root, "edge", "dist");
const publicDir = path.join(dist, "public");
const functionsDir = path.join(dist, "cloud-functions");
const entry = path.join(root, "cloud-functions", "[[default]].ts");

/** What a Cloud Function may not reach: no writable disk, no child processes. */
const FORBIDDEN = ["node:fs/promises", "node:child_process", "node:cluster", "node:worker_threads"];

async function main() {
  await rm(dist, { recursive: true, force: true });
  await mkdir(publicDir, { recursive: true });
  await mkdir(functionsDir, { recursive: true });

  await copyUI();
  const size = await bundleFunction();
  guard(size);
}

async function copyUI() {
  const assets = path.join(root, "internal", "gui", "assets");
  if (!existsSync(assets)) {
    console.log("  no internal/gui/assets: skipping the UI");
    return;
  }
  await cp(assets, publicDir, {
    recursive: true,
    filter: (source) => !source.includes(`${path.sep}tests${path.sep}`),
  });
  console.log(`  UI → edge/dist/public`);
}

async function bundleFunction() {
  const result = await build({
    entryPoints: [entry],
    outfile: path.join(functionsDir, "[default].js"),
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node20",
    // The platform installs the project's dependencies; a bundle that inlines
    // them hides what actually ships.
    external: ["@edgeone/pages-blob"],
    metafile: true,
    logLevel: "warning",
  });

  const bytes = (await stat(path.join(functionsDir, "[default].js"))).size;
  console.log(`  function → edge/dist/cloud-functions/[default].js (${kb(bytes)})`);

  const inputs = Object.keys(result.metafile.inputs);
  // The function's own sources live under cloud-functions/; a bundled npm
  // package comes from node_modules, which is expected (Neon's driver is
  // bundled, the platform's Blob SDK is external).
  const outside = inputs.filter((input) => !input.startsWith("cloud-functions/") && !input.startsWith("node_modules/"));
  if (outside.length > 0) {
    throw new Error(`the function imports from outside cloud-functions/: ${outside.join(", ")}`);
  }

  for (const input of inputs.filter((entry) => entry.startsWith("cloud-functions/"))) {
    const text = await readText(path.join(root, input));
    for (const module of FORBIDDEN) {
      if (text.includes(`"${module}"`) || text.includes(`'${module}'`)) {
        throw new Error(`${input} imports ${module}, which a Cloud Function cannot rely on`);
      }
    }
  }

  await writeFile(
    path.join(functionsDir, "package.json"),
    JSON.stringify({ type: "module" }, null, 2) + "\n",
    "utf8",
  );

  return { bytes, inputs: inputs.length };
}

function guard({ bytes, inputs }) {
  // Edge Functions cap a package at 5 MB; Cloud Functions have no such cap,
  // but a function that grows past a few MB is bundled code, not source.
  const LIMIT = 5 * 1024 * 1024;
  if (bytes > LIMIT) throw new Error(`the function is ${kb(bytes)}, past the ${kb(LIMIT)} this build allows`);
  console.log(`  ✓ ${inputs} modules, ${kb(bytes)}`);
}

function kb(bytes) {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

async function readText(file) {
  const { readFile } = await import("node:fs/promises");
  try {
    return await readFile(file, "utf8");
  } catch {
    return "";
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
