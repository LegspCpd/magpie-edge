import puppeteer from "puppeteer-core";
const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const browser = await puppeteer.launch({ executablePath: CHROME, headless: "new", args: ["--no-sandbox"] });
const page = await browser.newPage();
page.on("console", (m) => console.log("console", m.type(), m.text().slice(0, 200)));
page.on("response", async (r) => {
  const u = r.url();
  if (!u.includes("plugin-hosting")) return;
  console.log("resp", r.status(), r.headers()["content-type"], r.headers()["access-control-allow-origin"], u.slice(-40));
});
page.on("requestfailed", (r) => console.log("failed", r.url().slice(-40), r.failure()?.errorText));
const url = "http://127.0.0.1:3460/plugin-hosting/@magpie-community~page-usage/page/index.html";
await page.goto(url, { waitUntil: "networkidle2" });
await new Promise((r) => setTimeout(r, 1500));
console.log("title:", await page.title());
await browser.close();
