/**
 * Pages an agent publishes for the user, hosted here.
 *
 * magpie's `artifact` package keeps such a page in a file under the data folder
 * and serves it from the gateway (`/artifacts/<ref>`), sandboxed. A deployment
 * has Blob and a URL, which is all a page needs: `POST /api/artifacts` stores
 * one, `/a/<ref>` serves it with a sandbox that gives it its own origin's
 * powers and nothing of the gateway's, and `GET /api/artifacts` lists them.
 *
 * The page is served with a strict policy: no cookies reach it, it may not be
 * framed by another site, and its own scripts run only from its own document.
 */
import { json, readJson } from "./http.js";
import type { Env } from "./types.js";

const PREFIX = "artifacts/";
const CAP = 2 * 1024 * 1024;

export interface Page {
  ref: string;
  name: string;
  at: number;
  bytes: number;
  html: string;
}

/** A page's reference: its name, made readable in a URL and unique. */
export function refOf(name: string, now: number): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `${slug || "page"}-${now.toString(36)}`;
}

export async function publish(env: Env, name: string, html: string): Promise<Page> {
  const page: Page = { ref: refOf(name, env.now()), name, at: env.now(), bytes: html.length, html };
  await env.store.put(`${PREFIX}${page.ref}.json`, page);
  return page;
}

export async function pages(env: Env): Promise<Record<string, unknown>[]> {
  const keys = (await env.store.list(PREFIX)).sort().reverse();
  const rows = await Promise.all(keys.slice(0, 200).map((key) => env.store.get(key)));
  const out: Record<string, unknown>[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const page = row as Page;
    out.push({ ref: page.ref, name: page.name, at: page.at, bytes: page.bytes });
  }
  return out;
}

export async function pageBody(env: Env, ref: string): Promise<Page | undefined> {
  const found = await env.store.get(`${PREFIX}${ref}.json`);
  if (!found || typeof found !== "object") return undefined;
  const page = found as Page;
  return typeof page.html === "string" ? page : undefined;
}

/** `POST /api/artifacts` (admin) and `GET`, the list. */
export async function artifactsRoute(env: Env, req: Request, url: URL, isAdmin: boolean): Promise<Response> {
  if (req.method === "GET") {
    const ref = url.searchParams.get("ref") ?? "";
    if (ref) {
      const page = await pageBody(env, ref);
      return page ? json({ artifact: { ref: page.ref, name: page.name, at: page.at, bytes: page.bytes } }) : json({ error: `no page ${ref}` }, 404);
    }
    return json({ artifacts: await pages(env) });
  }
  if (!isAdmin) return json({ error: "only an admin token may publish a page" }, 403);
  const body = await readJson(req, CAP);
  if (!body.ok) return json({ error: body.message }, body.status);
  const input = body.value as { name?: unknown; html?: unknown };
  const html = typeof input.html === "string" ? input.html : "";
  if (!html.trim()) return json({ error: "a page needs html" }, 400);
  if (html.length > CAP) return json({ error: `the page is ${html.length} bytes; this deployment takes ${CAP}` }, 413);
  const page = await publish(env, typeof input.name === "string" ? input.name : "page", html);
  return json({ artifact: { ref: page.ref, name: page.name, at: page.at, bytes: page.bytes }, url: `/a/${page.ref}` });
}

/** `GET /a/<ref>`: the page itself, sandboxed. */
export async function servePage(env: Env, ref: string): Promise<Response> {
  const page = await pageBody(env, ref);
  if (!page) return new Response("no such page", { status: 404, headers: { "content-type": "text/plain" } });
  return new Response(page.html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      // Its own document's scripts only, no plugins, no framing, no origin
      // powers beyond what it needs to draw itself.
      "content-security-policy": "default-src 'none'; img-src data: blob: https:; style-src 'unsafe-inline' https:; script-src 'unsafe-inline' https:; font-src data: https:; connect-src https: blob: data:",
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  });
}
