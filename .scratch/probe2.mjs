import puppeteer from "puppeteer-core";
const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const BASE = "http://127.0.0.1:3460";
const browser = await puppeteer.launch({ executablePath: CHROME, headless: "new", args: ["--no-sandbox"] });
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 900 });
page.on("console", (m) => console.log("console", m.type(), m.text().slice(0, 300)));
page.on("response", async (r) => { if (r.url().includes("plugin-pages")) { let b = ""; try { b = (await r.text()).slice(0, 200); } catch {} console.log("api", r.status(), r.url().replace(BASE, ""), b); } });
page.on("pageerror", (e) => console.log("pageerror", String(e).slice(0, 300)));
await page.goto(`${BASE}/login`, { waitUntil: "networkidle2" });
await page.type('input[name="user"]', "me@legspcpd.asia");
await page.type('input[name="password"]', "localpass");
await Promise.all([page.waitForNavigation({ waitUntil: "networkidle2" }), page.click('button[type="submit"]')]);
await page.waitForSelector('#nav button[data-view="plugin-page-usage"]', { timeout: 10000 });
await page.evaluate(() => document.querySelector('#nav button[data-view="plugin-page-usage"]').click());
await new Promise((r) => setTimeout(r, 2500));
const frames = page.frames().map((f) => f.url());
console.log("frames", frames);
const frame = page.frames().find((f) => f.url().includes("plugin-hosting"));
if (frame) {
  const info = await frame.evaluate(() => ({
    hasMagpie: typeof window.magpie,
    theme: window.magpie && window.magpie.theme,
    ready: window.magpie ? "set" : "no",
    since: document.getElementById("since")?.textContent,
    tiles: document.getElementById("tiles")?.children.length,
    empty: document.getElementById("empty")?.textContent,
    err: document.getElementById("error")?.textContent,
  }));
  console.log("frame", JSON.stringify({ hasMagpie: info.hasMagpie, since: info.since, tiles: info.tiles, empty: info.empty, err: info.err, lang: info.theme && info.theme.lang }));
}
await browser.close();
