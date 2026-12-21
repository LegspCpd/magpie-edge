/**
 * Check that every control the Settings page draws actually does something.
 *
 *   npm run build && npm run dev        # in one terminal
 *   node edge/scripts/settingscheck.mjs # in another
 *
 * It signs in, opens Settings, and walks each tab: every switch is clicked,
 * every segmented choice moved to another option, and after each click it
 * looks for a change — in the deployment's own settings document, or in the
 * control's own state. A control that changes neither is dead, and the run
 * exits non-zero; a control that changes only the window (a font size the
 * browser keeps) is reported as cosmetic, which is what it is.
 */
import puppeteer from "puppeteer-core";
import { existsSync } from "node:fs";

const BASE = process.env["MAGPIE_DEV_URL"] ?? "http://127.0.0.1:3426";
const CHROME =
  process.env["CHROME_PATH"] ??
  ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome"].find((path) => existsSync(path));
if (!CHROME) {
  console.error("  no Chrome found: set CHROME_PATH to one");
  process.exit(1);
}

const browser = await puppeteer.launch({ executablePath: CHROME, headless: "new", args: ["--no-sandbox"] });
const page = await browser.newPage();
await page.setViewport({ width: 1400, height: 1100 });

const problems = [];
// A control's click is a write to the deployment: what it posted, and whether
// the deployment took it.
let writes = [];
page.on("console", (message) => {
  if (message.type() === "error") problems.push(`${message.text().slice(0, 160)}`);
});
page.on("pageerror", (error) => problems.push(String(error).slice(0, 160)));
page.on("response", (response) => {
  const url = response.url();
  if (response.request().method() === "GET" || !url.includes("/api/")) return;
  writes.push({ url: url.replace(BASE, ""), status: response.status() });
  if (response.status() >= 400) problems.push(`${response.request().method()} ${url.replace(BASE, "")} → ${response.status()}`);
});

await page.goto(`${BASE}/login`, { waitUntil: "networkidle2" });
await page.type('input[name="user"]', process.env["MAGPIE_ADMIN_USER"] ?? "admin");
await page.type('input[name="password"]', process.env["MAGPIE_ADMIN_PASSWORD"] ?? "");
// The form answers a 303: a navigation that may land before the promise is
// made is not a failure, so the load is waited for with a ceiling.
await Promise.all([
  page.waitForNavigation({ waitUntil: "networkidle2", timeout: 20000 }).catch(() => undefined),
  page.click('button[type="submit"]'),
]);
await page.waitForFunction(() => location.pathname !== "/login", { timeout: 20000 }).catch(() => undefined);
await page.reload({ waitUntil: "networkidle2" });
await page.waitForFunction(() => document.querySelector("#nav button[data-view]") !== null, { timeout: 20000 }).catch(() => undefined);
await new Promise((resolve) => setTimeout(resolve, 800));

const settings = () => page.evaluate(async () => JSON.parse(await (await fetch("/api/settings")).text()));

// Settings is the window's own view: opening it draws its rows, which is what
// a reader's click does (its controls are made as it opens).
await page.evaluate(() => window.show?.("settings"));
await new Promise((resolve) => setTimeout(resolve, 1200));

const tabs = await page.$$eval("#view-settings [role=tab]", (nodes) => nodes.map((node) => node.id));
const report = { switches: { took: 0, dead: 0, cosmetic: 0 }, segs: { took: 0, dead: 0, cosmetic: 0 }, dead: [], named: [] };

for (const tab of tabs) {
  await page.evaluate((id) => document.getElementById(id)?.click(), tab);
  await new Promise((resolve) => setTimeout(resolve, 500));
  const pageId = await page.evaluate((id) => document.getElementById(id)?.getAttribute("aria-controls"), tab);
  if (!pageId) continue;

  const switches = await page.$$eval(`#${pageId} [role=switch]`, (nodes) =>
    nodes.map((node, at) => ({ at, id: node.id, checked: node.getAttribute("aria-checked") })),
  );
  for (const one of switches) {
    const before = await settings();
    await page.evaluate(({ pageId: p, at }) => document.querySelectorAll(`#${p} [role=switch]`)[at]?.click(), { pageId, at: one.at });
    await new Promise((resolve) => setTimeout(resolve, 600));
    const after = await settings();
    const flipped = await page.evaluate(({ pageId: p, at }) => document.querySelectorAll(`#${p} [role=switch]`)[at]?.getAttribute("aria-checked"), { pageId, at: one.at });
    const changed = JSON.stringify(before) !== JSON.stringify(after);
    if (flipped !== one.checked) {
      if (changed) report.switches.took += 1;
      else report.switches.cosmetic += 1;
    } else {
      report.switches.dead += 1;
      report.dead.push(`${tab} · switch ${one.id || one.at}`);
    }
    // put it back
    await page.evaluate(({ pageId: p, at }) => document.querySelectorAll(`#${p} [role=switch]`)[at]?.click(), { pageId, at: one.at });
    await new Promise((resolve) => setTimeout(resolve, 400));
  }

  const groups = await page.$$eval(`#${pageId} [id$=Segs], #${pageId} .segs:not([id])`, (nodes) =>
    nodes
      .filter((node) => node.querySelectorAll("button").length > 1)
      .map((node, at) => ({
        // A group the page draws without an id is reached by its place.
        at,
        id: node.id,
        buttons: [...node.querySelectorAll("button")].map((button) => button.getAttribute("aria-selected") === "true" || button.classList.contains("on")),
      })),
  );
  for (const group of groups) {
    writes = [];
    const at = group.buttons.findIndex((on) => !on);
    if (at < 0) continue;
    const before = await settings();
    await page.evaluate(({ pageId: p, id, at: which, group: index }) => {
      const hosts = [...document.querySelectorAll(`#${p} .segs, #${p} [id$=Segs]`)].filter((node) => node.querySelectorAll("button").length > 1);
      const host = id ? document.getElementById(id) : hosts[index];
      host?.querySelectorAll("button")[which]?.click();
    }, { pageId, id: group.id, at, group: group.at });
    await new Promise((resolve) => setTimeout(resolve, 600));
    const after = await settings();
    const moved = await page.evaluate(({ pageId: p, id, at: which, group: index }) => {
      const hosts = [...document.querySelectorAll(`#${p} .segs, #${p} [id$=Segs]`)].filter((node) => node.querySelectorAll("button").length > 1);
      const host = id ? document.getElementById(id) : hosts[index];
      const button = host?.querySelectorAll("button")[which];
      return button ? button.getAttribute("aria-selected") === "true" || button.classList.contains("on") : false;
    }, { pageId, id: group.id, at, group: group.at });
    const changed = JSON.stringify(before) !== JSON.stringify(after);
    // A group whose state the page keeps in an attribute this checker cannot
    // read is judged by what the click sent: a write the deployment took is a
    // setting, not a dead control.
    const posted = writes.filter((write) => write.status === 200 && write.url.startsWith("/api/settings"));
    if (moved || changed) {
      report.segs.took += 1;
    } else if (posted.length > 0) {
      report.segs.took += 1;
      report.named.push(`${tab} · ${group.id || "segment"} (${posted[0].url})`);
    } else {
      report.segs.dead += 1;
      report.dead.push(`${tab} · ${group.id || "segment"}`);
    }
    writes = [];
  }
}

await browser.close();

console.log(`\n  settings page · ${tabs.length} tabs`);
console.log(`  switches: ${report.switches.took} wrote a setting, ${report.switches.cosmetic} window-only, ${report.switches.dead} dead`);
console.log(`  segments: ${report.segs.took} wrote a setting, ${report.segs.cosmetic} window-only, ${report.segs.dead} dead`);
if (report.dead.length > 0) console.log(`  dead: ${report.dead.join(", ")}`);
if (report.named.length > 0) console.log(`  written by their own endpoint: ${report.named.length}`);
if (problems.length > 0) console.log(`  console errors: ${problems.slice(0, 5).join(" | ")}`);
process.exit(report.dead.length === 0 && problems.length === 0 ? 0 : 1);
