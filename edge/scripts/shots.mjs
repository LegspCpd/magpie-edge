/**
 * Screenshots of the pages, for a report: the same browser the browse script
 * drives, one image per view.
 *
 *   node edge/scripts/shots.mjs [view…]     # defaults to providers, plugins
 */
import puppeteer from "puppeteer-core";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";

const BASE = process.env["MAGPIE_DEV_URL"] ?? "http://127.0.0.1:3426";
const OUT = process.env["SHOT_DIR"] ?? path.join(process.cwd(), "edge", "dist", "shots");
const CHROME =
  process.env["CHROME_PATH"] ??
  ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((candidate) => existsSync(candidate));

const views = process.argv.slice(2);
if (views.length === 0) views.push("providers", "plugins");
if (!CHROME) {
  console.error("  no Chrome found: set CHROME_PATH to one");
  process.exit(1);
}
mkdirSync(OUT, { recursive: true });

const browser = await puppeteer.launch({ executablePath: CHROME, headless: "new", args: ["--no-sandbox", "--disable-gpu"] });
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 860, deviceScaleFactor: 2 });

await page.goto(`${BASE}/login`, { waitUntil: "networkidle2" });
const password = process.env["MAGPIE_ADMIN_PASSWORD"] ?? "";
if (password) {
  await page.type('input[name="user"]', process.env["MAGPIE_ADMIN_USER"] ?? "admin");
  await page.type('input[name="password"]', password);
  await Promise.all([page.waitForNavigation({ waitUntil: "networkidle2" }), page.click('button[type="submit"]')]);
}

for (const view of views) {
  await page.evaluate((name) => document.querySelector(`#nav button[data-view="${name}"]`)?.click(), view);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const file = path.join(OUT, `${view}.png`);
  await page.screenshot({ path: file });
  console.log(`  ${view} → ${file}`);
}

await browser.close();
