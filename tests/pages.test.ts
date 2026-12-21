/**
 * The marketplace's page plugins, hosted: the tab the sidebar gains, the files
 * a frame draws, the bridge its HTML asks for, and the reads it declared.
 */
import { describe, expect, it } from "vitest";
import { handle } from "../cloud-functions/lib/app.js";
import { MemoryStore } from "../cloud-functions/lib/store.js";
import { seedRow } from "./helpers/ledger.js";

const ADMIN = "admin-token";
const NOW = Date.UTC(2026, 11, 21, 12);
const PKG = "@magpie-community/page-usage";
const PAGE = {
  name: PKG,
  version: "0.1.3",
  keywords: ["magpie", "magpie-page"],
  magpie: {
    page: { title: "Usage glance", titles: { zh: "用量速览" }, file: "page/index.html", icon: "page/icon.svg" },
    permissions: ["usage:summary"],
    options: { period: "today", sort: "tokens" },
  },
};

const FILES: Record<string, string> = {
  [`${PKG}@latest/package.json`]: JSON.stringify(PAGE),
  [`${PKG}@latest/page/index.html`]: '<!doctype html><script src="_magpie/bridge.js"></script><script src="app.js"></script>',
  [`${PKG}@latest/page/app.js`]: "await magpie.ready;",
  [`${PKG}@latest/page/style.css`]: ":root{--bg:var(--magpie-bg,#fff)}",
};

function registry(): string {
  return JSON.stringify({ version: 1, plugins: [{ package: PKG, name: "Usage glance", kind: "page", community: true }] });
}

function upstream(): typeof fetch {
  const fetchOne = async (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input);
    if (url.includes("registry.json")) return new Response(registry(), { status: 200, headers: { "content-type": "application/json" } });
    for (const [suffix, body] of Object.entries(FILES)) {
      if (url.includes(suffix)) return new Response(body, { status: 200, headers: { "content-type": "text/plain" } });
    }
    return new Response("not found", { status: 404 });
  };
  return fetchOne as unknown as typeof fetch;
}

function call(path: string, init: RequestInit = {}, store = new MemoryStore()): Promise<Response> {
  return handle({
    now: () => NOW,
    request: new Request(`https://gw.example${path}`, {
      ...init,
      headers: { authorization: `Bearer ${ADMIN}`, "content-type": "application/json" },
    }),
    env: { MAGPIE_KEYS: "magpie-key", MAGPIE_ADMIN_TOKEN: ADMIN, MAGPIE_PROVIDERS: "deepseek=sk-a" },
    store,
    upstream: upstream(),
  });
}

describe("a hosted page plugin", () => {
  it("gives the sidebar a tab with the files and reads it declared", async () => {
    const answer = await call("/api/plugin-pages");
    expect(answer.status).toBe(200);
    const pages = (await answer.json()) as Record<string, unknown>[];
    // The published package, and the five pages this deployment draws itself
    // (`lib/pagepack.ts`): the ones that read something worth reading.
    expect(pages.length).toBe(6);
    const usage = pages.find((page) => page["key"] === "plugin-page-usage");
    expect(usage).toMatchObject({
      key: "plugin-page-usage",
      title: "Usage glance",
      titles: { zh: "用量速览" },
      spec: PKG,
      reads: ["usage:summary"],
      url: `/plugin-hosting/@magpie-community~page-usage/page/index.html`,
    });
    const drawn = pages.find((page) => page["key"] === "plugin-page-day-card");
    expect(drawn).toMatchObject({ title: "Day card", spec: "@magpie-community/page-day-card" });
    expect(drawn!["reads"]).toContain("usage:day");
  });

  it("draws a page of its own for a package nobody published", async () => {
    const html = await call("/plugin-hosting/@magpie-community~page-day-card/index.html");
    expect(html.status).toBe(200);
    expect(html.headers.get("content-type")).toContain("text/html");
    const body = await html.text();
    expect(body).toContain('data-kind="usage:day"');
    expect(body).toContain("_magpie/bridge.js");

    const script = await call("/plugin-hosting/@magpie-community~page-day-card/app.js");
    expect(script.status).toBe(200);
    expect(await script.text()).toContain("magpie.read");
  });

  it("serves the page's own files and the bridge its HTML asks for", async () => {
    const html = await call("/plugin-hosting/@magpie-community~page-usage/page/index.html");
    expect(html.status).toBe(200);
    expect(html.headers.get("content-type")).toContain("text/html");
    expect(html.headers.get("content-security-policy")).toContain("connect-src 'none'");
    expect(await html.text()).toContain("_magpie/bridge.js");

    const bridge = await call("/plugin-hosting/@magpie-community~page-usage/page/_magpie/bridge.js");
    expect(bridge.status).toBe(200);
    expect(bridge.headers.get("content-type")).toContain("javascript");
    expect(await bridge.text()).toContain("window.magpie");

    const css = await call("/plugin-hosting/@magpie-community~page-usage/page/style.css");
    expect(css.headers.get("content-type")).toContain("text/css");
  });

  it("keeps a page to the reads its package declared", async () => {
    const allowed = await call("/api/plugin-pages/read", {
      method: "POST",
      body: JSON.stringify({ spec: PKG, read: "usage:summary", params: { period: "7d" } }),
    });
    expect(allowed.status).toBe(200);
    const summary = (await allowed.json()) as { calls: number; models: unknown[] };
    expect(summary.calls).toBe(0);
    expect(summary.models).toEqual([]);

    const refused = await call("/api/plugin-pages/read", {
      method: "POST",
      body: JSON.stringify({ spec: PKG, read: "usage:day" }),
    });
    expect(refused.status).toBe(403);
  });

  it("counts the ledger for usage:summary", async () => {
    const store = new MemoryStore();
    await seedRow(store, { id: "a", at: NOW - 1000, provider: "deepseek", model: "deepseek-v4-pro", status: 200, inTokens: 1000, outTokens: 500, agent: "cli" });
    await seedRow(store, { id: "b", at: NOW - 2000, provider: "deepseek", model: "deepseek-v4-pro", status: 200, inTokens: 500, outTokens: 250, agent: "cli" });
    const answer = await call(
      "/api/plugin-pages/read",
      { method: "POST", body: JSON.stringify({ spec: PKG, read: "usage:summary", params: {} }) },
      store,
    );
    const summary = (await answer.json()) as { calls: number; input: number; output: number; models: { model: string; calls: number }[] };
    expect(summary.calls).toBe(2);
    expect(summary.input).toBe(1500);
    expect(summary.output).toBe(750);
    expect(summary.models[0]).toMatchObject({ model: "deepseek-v4-pro", calls: 2 });
  });

  it("keeps a page's own options over its package's defaults", async () => {
    const store = new MemoryStore();
    const read = await call("/api/plugin-pages/options", { method: "POST", body: JSON.stringify({ spec: PKG }) }, store);
    expect(await read.json()).toEqual({ period: "today", sort: "tokens" });

    const wrote = await call("/api/plugin-pages/options", { method: "POST", body: JSON.stringify({ spec: PKG, options: { period: "30d" } }) }, store);
    expect(wrote.status).toBe(200);
    const again = await call("/api/plugin-pages/options", { method: "POST", body: JSON.stringify({ spec: PKG }) }, store);
    expect(await again.json()).toEqual({ period: "30d", sort: "tokens" });
  });

  it("does not hide a page behind a mirror that failed once", async () => {
    // A first read where no mirror answers, then one where the package is
    // there: the page must appear on the second, not six hours later.
    const store = new MemoryStore();
    const failing = (async () => new Response("nope", { status: 404 })) as unknown as typeof fetch;
    await handle({
      now: () => NOW,
      request: new Request("https://gw.example/api/plugin-pages", { headers: { authorization: `Bearer ${ADMIN}` } }),
      env: { MAGPIE_ADMIN_TOKEN: ADMIN, MAGPIE_PROVIDERS: "deepseek=sk-a" },
      store,
      upstream: failing,
    });
    const answer = await call("/api/plugin-pages", {}, store);
    const pages = (await answer.json()) as Record<string, unknown>[];
    expect(pages.some((page) => page["key"] === "plugin-page-usage")).toBe(true);
  });

  it("answers a file no package holds with a 404", async () => {
    const answer = await call("/plugin-hosting/@magpie-community~page-usage/page/nope.js");
    expect(answer.status).toBe(404);
  });
});
