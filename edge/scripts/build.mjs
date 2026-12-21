/**
 * The build EdgeOne Makers runs on its own builders, and CI runs on every push.
 *
 * The platform builds this repository itself: it installs from package.json,
 * runs `npm run build`, and publishes `edge/dist/public` as the static site
 * while `cloud-functions/` becomes the function. So this script has to work in
 * an environment this project does not control:
 *
 * - **no devDependencies assumed.** A platform that installs with
 *   `NODE_ENV=production` has no esbuild, and a build that fails for a missing
 *   bundler fails the deployment. The bundle is therefore optional: the
 *   platform compiles `cloud-functions/` itself, and the bundle here is a check
 *   of what would ship — run strictly in CI (`MAGPIE_STRICT_BUILD=1`), and
 *   skipped with a note where the bundler is not installed.
 * - **the UI comes from `internal/gui/assets`**, the official one, copied as it
 *   is. Its absence is a hard failure: an empty site is never a deployment.
 */
import { cp, mkdir, readFile, rm, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const dist = path.join(root, "edge", "dist");
const publicDir = path.join(dist, "public");
const functionsDir = path.join(dist, "cloud-functions");
const entry = path.join(root, "cloud-functions", "[[default]].ts");
const strict = process.env.MAGPIE_STRICT_BUILD === "1";

/** What a Cloud Function may not reach: no writable disk, no child processes. */
const FORBIDDEN = ["node:fs/promises", "node:child_process", "node:cluster", "node:worker_threads"];

async function main() {
  await rm(dist, { recursive: true, force: true });
  await mkdir(publicDir, { recursive: true });
  await mkdir(functionsDir, { recursive: true });

  if (!existsSync(entry)) {
    throw new Error(`the function's entry is missing: ${path.relative(root, entry)}`);
  }

  await copyUI();

  let esbuild;
  try {
    esbuild = await import("esbuild");
  } catch {
    const why = "esbuild is not installed (a production install), so the bundle check was skipped — the platform compiles cloud-functions/ itself";
    if (strict) throw new Error(why);
    console.log(`  ! ${why}`);
    return;
  }

  try {
    const size = await bundleFunction(esbuild.build);
    guard(size);
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    if (strict) throw error;
    // A guard that fails a deployment is worse than a guard that says so.
    console.log(`  ! the bundle check failed: ${why}`);
  }
}

async function copyUI() {
  const assets = path.join(root, "internal", "gui", "assets");
  if (!existsSync(assets)) throw new Error("the official UI is missing: internal/gui/assets");
  await cp(assets, publicDir, {
    recursive: true,
    filter: (source) => !source.includes(`${path.sep}tests${path.sep}`),
  });
  console.log("  UI → edge/dist/public");
}

async function bundleFunction(build) {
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

  for (const input of inputs.filter((done) => done.startsWith("cloud-functions/"))) {
    const text = await readFile(path.join(root, input), "utf8").catch(() => "");
    for (const module of FORBIDDEN) {
      if (text.includes(`"${module}"`) || text.includes(`'${module}'`)) {
        throw new Error(`${input} imports ${module}, which a Cloud Function cannot rely on`);
      }
    }
  }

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

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
