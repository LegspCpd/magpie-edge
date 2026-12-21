/**
 * Walk every page of the official UI against a running deployment and report
 * what broke: a script error, a request the page could not read, a page that
 * drew nothing.
 *
 *   npm run build && npm run dev      # in one terminal
 *   node edge/scripts/browse.mjs      # in another
 *
 * It signs in at `/login` with the account the deployment was started with
 * (`MAGPIE_ADMIN_USER` / `MAGPIE_ADMIN_PASSWORD` from the environment), then
 * opens each view the sidebar offers, waits for its reads, and records every
 * console error and every response a page treats as a failure. A page whose
 * reads answer 501 is a page this deployment does not serve, which is the kind
 * of finding this looks for.
 *
 * The browser is the Chrome already on this machine (`CHROME_PATH` overrides
 * the two usual places); nothing is downloaded.
 */
import puppeteer from "puppeteer-core";
import { existsSync } from "node:fs";

const BASE = process.env["MAGPIE_DEV_URL"] ?? "http://127.0.0.1:3426";
const CHROME =
  process.env["CHROME_PATH"] ??
  ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((path) => existsSync(path));

if (!CHROME) {
  console.error("  no Chrome found: set CHROME_PATH to one");
  process.exit(1);
}

const findings = [];
const browser = await puppeteer.launch({ executablePath: CHROME, headless: "new", args: ["--no-sandbox", "--disable-gpu"] });
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 860 });

page.on("console", (message) => {
  if (message.type() !== "error") return;
  findings.push({ where: page.url(), kind: "console", text: message.text().slice(0, 300) });
});
page.on("pageerror", (error) => findings.push({ where: page.url(), kind: "pageerror", text: String(error).slice(0, 300) }));
page.on("requestfailed", (request) => {
  // ERR_ABORTED is the walk moving on before a frame finished: not a fault.
  if ((request.failure()?.errorText ?? "").includes("ERR_ABORTED")) return;
  findings.push({ where: page.url(), kind: "requestfailed", text: `${request.url()} ${request.failure()?.errorText ?? ""}` });
});
page.on("response", (response) => {
  const status = response.status();
  if (status < 400) return;
  findings.push({ where: page.url(), kind: `http ${status}`, text: response.url() });
});

await page.goto(`${BASE}/login`, { waitUntil: "networkidle2" });
const user = process.env["MAGPIE_ADMIN_USER"] ?? "admin";
const password = process.env["MAGPIE_ADMIN_PASSWORD"] ?? "";
if (password) {
  await page.type('input[name="user"]', user);
  await page.type('input[name="password"]', password);
  await Promise.all([page.waitForNavigation({ waitUntil: "networkidle2" }), page.click('button[type="submit"]')]);
}

// The sidebar's own views, then the plugin pages it draws after its own
// reads come back: a page that is not there yet is waited for, so a walked
// run covers every tab the window ends up with.
await page.waitForSelector("#nav button[data-view]", { timeout: 15000 }).catch(() => {});
await new Promise((resolve) => setTimeout(resolve, 2500));
const views = await page.$$eval("#nav button[data-view]", (buttons) => buttons.map((button) => button.dataset.view));
const report = [];
for (const view of ["", ...views]) {
  const before = findings.length;
  if (view) {
    const ok = await page.evaluate((name) => {
      const button = document.querySelector(`#nav button[data-view="${name}"]`);
      if (!button) return false;
      button.click();
      return true;
    }, view);
    if (!ok) continue;
  }
  await new Promise((resolve) => setTimeout(resolve, 1200));
  const state = await page.evaluate(() => ({
    views: [...document.querySelectorAll("main.view")].filter((main) => !main.hidden).map((main) => main.id),
    text: (document.body.innerText ?? "").slice(0, 200).replace(/\s+/g, " "),
  }));
  report.push({ view: view || "landing", open: state.views, findings: findings.length - before, text: state.text });
}

await browser.close();

console.log(`  ${report.length} views walked against ${BASE}`);
for (const entry of report) {
  const mark = entry.findings > 0 ? "✗" : "✓";
  console.log(`  ${mark} ${entry.view.padEnd(12)} ${entry.findings} finding(s) · open: ${entry.open.join(",") || "none"}`);
}
if (findings.length > 0) {
  console.log("");
  const seen = new Set();
  for (const finding of findings) {
    const key = `${finding.kind} ${finding.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    console.log(`  ✗ ${finding.kind}: ${finding.text}`);
  }
  process.exitCode = 1;
}
