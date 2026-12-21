/**
 * Run the deployment on this machine, the way the platform runs it.
 *
 * EdgeOne builds `cloud-functions/` into a function and serves
 * `edge/dist/public` in front of it; this does the same on loopback, so a
 * change can be tried without deploying: build first (`npm run build`), then
 *
 *   MAGPIE_KEYS=magpie MAGPIE_ADMIN_USER=you MAGPIE_ADMIN_PASSWORD=secret \
 *     node edge/scripts/dev.mjs
 *
 * and open http://127.0.0.1:3426 — the official UI, signed in at `/login`, with
 * the gateway at the same address. Environment variables come from this shell's
 * environment (a `.env` file beside the repository is read too, as `KEY=value`
 * lines, because a deployment's variables are set in a panel and a developer
 * wants the same names).
 */
import { createServer } from "node:http";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const publicDir = path.join(root, "edge", "dist", "public");
const bundle = path.join(root, "edge", "dist", "cloud-functions", "[default].js");
const port = Number(process.env["PORT"] ?? 3426);

const TYPES = {
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

async function dotenv() {
  const file = path.join(root, ".env");
  if (!existsSync(file)) return;
  for (const line of (await readFile(file, "utf8")).split("\n")) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!match || line.trim().startsWith("#")) continue;
    const name = match[1];
    const value = (match[2] ?? "").replace(/^["']|["']$/g, "");
    if (name && process.env[name] === undefined) process.env[name] = value;
  }
}

/**
 * The store this run keeps, on disk.
 *
 * The platform binds a Blob store or a database; a local run has neither, and
 * a store that keeps nothing in memory makes every switch in Settings answer
 * "no persistent store bound" — which is a deployment's refusal, not a bug in
 * the switch. So a dev run keeps the same documents in `.devstore/`, and the
 * pages and plugins behave exactly as they do deployed.
 */
function fileStore(dir) {
  const pathOf = (name) => path.join(dir, encodeURIComponent(name));
  const decode = (file) => decodeURIComponent(path.basename(file));
  return {
    persistent: true,
    async get(name) {
      try {
        return JSON.parse(await readFile(pathOf(name), "utf8"));
      } catch {
        return undefined;
      }
    },
    async put(name, value) {
      await mkdir(dir, { recursive: true });
      await writeFile(pathOf(name), JSON.stringify(value));
    },
    async append(name, rows) {
      const current = await this.get(name);
      await this.put(name, [...(Array.isArray(current) ? current : []), ...rows]);
    },
    async tail(name, limit) {
      const current = await this.get(name);
      return (Array.isArray(current) ? current : []).slice(-limit).reverse();
    },
    async list(prefix) {
      try {
        const files = await readdir(dir);
        return files.map(decode).filter((name) => name.startsWith(prefix)).sort();
      } catch {
        return [];
      }
    },
  };
}

async function main() {
  await dotenv();
  if (!existsSync(bundle)) {
    console.error("  edge/dist/cloud-functions/[default].js is missing: run `npm run build` first");
    process.exit(1);
  }
  const { onRequest } = await import(`file://${bundle.replace(/\\/g, "/")}`);
  // `.devstore/` beside the repository, unless the run names its own.
  const store = fileStore(path.resolve(root, process.env["MAGPIE_DEV_STORE"] ?? ".devstore"));

  const server = createServer(async (incoming, outgoing) => {
    const url = new URL(incoming.url ?? "/", `http://127.0.0.1:${port}`);
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;

    // A file the site has is served as itself: that is the platform's order
    // (static first, the function after).
    const file = await staticFile(url.pathname);
    if (file) {
      outgoing.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" });
      outgoing.end(await readFile(file));
      return;
    }

    const request = new Request(url, {
      method: incoming.method ?? "GET",
      headers: incoming.headers,
      body: incoming.method === "GET" || incoming.method === "HEAD" ? undefined : body,
    });
    const response = await onRequest({ request, env: process.env, store });
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) {
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        outgoing.write(Buffer.from(value));
      }
    }
    outgoing.end();
  });

  server.listen(port, "127.0.0.1", () => {
    console.log(`  store · ${path.resolve(root, process.env["MAGPIE_DEV_STORE"] ?? ".devstore")}`);
    const keys = process.env["MAGPIE_KEYS"] ? "keys set" : "no MAGPIE_KEYS: the gateway will refuse every turn";
    const account = process.env["MAGPIE_ADMIN_PASSWORD"] ? "admin login on" : "no admin account: the pages answer key holders";
    console.log(`  magpie-edge · http://127.0.0.1:${port} · ${keys} · ${account}`);
  });
}

async function staticFile(pathname) {
  const clean = decodeURIComponent(pathname).replace(/^\/+/, "");
  const candidate = path.join(publicDir, clean === "" ? "index.html" : clean);
  // Never outside the site.
  if (!candidate.startsWith(publicDir)) return undefined;
  try {
    const info = await stat(candidate);
    if (info.isDirectory()) {
      const index = path.join(candidate, "index.html");
      return existsSync(index) ? index : undefined;
    }
    return candidate;
  } catch {
    return undefined;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
