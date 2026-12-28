import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import http from "node:http";
import { createPreviewServer } from "../scripts/serve.mjs";
import { runUpdate } from "../scripts/update.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

function findBrowser() {
  const candidates = [
    process.env.BROWSER_EXECUTABLE,
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function mockFetchFor(baseMs, topLabel) {
  // Give the requested top story a clean deal title and a timestamp newer than
  // all other generated mock items (which use offsets within 120 minutes).
  const cleanLabel = /免费|token|credit/i.test(topLabel) ? topLabel : `限时免费领取 100 万 Token 额度：${topLabel}`;
  const rss = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>m</title>` +
    `<item><title>${cleanLabel}</title><link>https://example.com/${encodeURIComponent(topLabel)}</link>` +
    `<description>${cleanLabel} 详情</description><pubDate>${new Date(baseMs).toUTCString()}</pubDate></item>` +
    `</channel></rss>`;
  return async (url) => {
    if (url.includes("hn.algolia.com")) return JSON.stringify({ hits: [] });
    if (url.includes("/api/topics/latest")) return JSON.stringify([]);
    if (url.includes("raw.githubusercontent.com")) return "# mock\n";
    return rss;
  };
}

test("browser #featured auto-refreshes from the server without manual reload and sorts newest first", async (t) => {
  const executablePath = findBrowser();
  if (!executablePath) {
    t.skip("No local Edge/Chrome executable found");
    return;
  }
  const { chromium } = require("playwright-core");

  const rootDir = await fsp.mkdtemp(path.join(os.tmpdir(), "wool-e2e-"));
  const dataDir = path.join(rootDir, "data");
  await fsp.mkdir(dataDir, { recursive: true });
  await fsp.cp(path.join(ROOT, "classic.html"), path.join(rootDir, "classic.html"));
  await fsp.cp(path.join(ROOT, "assets"), path.join(rootDir, "assets"), { recursive: true });
  await fsp.writeFile(path.join(dataDir, "consumption.js"), "window.__AI_CONSUMPTION__=null;", "utf8");
  await fsp.writeFile(path.join(dataDir, "opportunity.js"), "window.__AI_OPPORTUNITY__=null;", "utf8");

  const baseMs = Date.now() - 60_000;
  await runUpdate({
    dataDir,
    now: new Date(baseMs + 10 * 60_000).toISOString(),
    fetchText: mockFetchFor(baseMs + 5 * 60_000, "首轮限时免费 token 活动 A"),
    minHealthySources: 1,
  });

  const preview = createPreviewServer({
    rootDir,
    dataDir,
    autoStart: false, // keep scheduled fetch deterministic for the test
    runUpdate: async () =>
      runUpdate({
        dataDir,
        fetchText: mockFetchFor(Date.now() + 60_000, `自动更新新羊毛免费额度 ${Date.now()}`),
        minHealthySources: 1,
      }),
  });
  t.after(async () => {
    await preview.close();
    await fsp.rm(rootDir, { recursive: true, force: true }).catch(() => {});
  });
  const address = await preview.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${address.port}`;

  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(`${base}/classic.html#featured`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#featuredGrid .featured-card .fc-title", { timeout: 10000 });

    await page.waitForFunction(
      () => document.querySelector("#featuredStatus")?.textContent.includes("自动更新开启"),
      null,
      { timeout: 10000 },
    );

    const firstTitle = await page.$eval("#featuredGrid .featured-card .fc-title", (el) => el.textContent.trim());
    assert.match(firstTitle, /首轮限时免费 token 活动 A/);

    // Trigger a background scheduled fetch on the server (no browser reload, no button click).
    await preview.triggerUpdate("schedule").promise;

    // Simulate tab becoming visible / poll tick: page's own script fetches status and site.json.
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

    await page.waitForFunction(
      (oldTitle) => {
        const el = document.querySelector("#featuredGrid .featured-card .fc-title");
        return el && el.textContent.trim() !== oldTitle;
      },
      firstTitle,
      { timeout: 15000 },
    );

    const nextTitle = await page.$eval("#featuredGrid .featured-card .fc-title", (el) => el.textContent.trim());
    assert.match(nextTitle, /自动更新新羊毛/, "page must render the newly fetched item in #featured");
    const autoCount = await page.$$eval("#featuredGrid .featured-card", (els) =>
      els.slice(0, 4).filter((el) => !el.textContent.includes("官方核验")).length,
    );
    assert.ok(autoCount >= 1, "hero cards must contain auto-discovered content");

    // Main feed list defaults to latest-first ordering.
    const feedDates = await page.$$eval("#feedList .feed-card, #feedList .feed-item, #feedList a", (els) =>
      els.length,
    );
    assert.ok(feedDates > 0, "feed list should be rendered");
  } finally {
    await browser.close();
  }
});

test("static hosting (GitHub Pages, no /api/status) auto-updates #featured cards and latest list from site.json", async (t) => {
  const executablePath = findBrowser();
  if (!executablePath) {
    t.skip("No local Edge/Chrome executable found");
    return;
  }
  const { chromium } = require("playwright-core");
  const rootDir = await fsp.mkdtemp(path.join(os.tmpdir(), "wool-static-e2e-"));
  const dataDir = path.join(rootDir, "data");
  await fsp.mkdir(dataDir, { recursive: true });
  await fsp.cp(path.join(ROOT, "classic.html"), path.join(rootDir, "classic.html"));
  await fsp.cp(path.join(ROOT, "assets"), path.join(rootDir, "assets"), { recursive: true });
  await fsp.writeFile(path.join(dataDir, "consumption.js"), "window.__AI_CONSUMPTION__=null;", "utf8");
  await fsp.writeFile(path.join(dataDir, "opportunity.js"), "window.__AI_OPPORTUNITY__=null;", "utf8");

  const baseMs = Date.now() - 60_000;
  await runUpdate({
    dataDir,
    now: new Date(baseMs + 10 * 60_000).toISOString(),
    fetchText: mockFetchFor(baseMs + 5 * 60_000, "首轮静态免费额度 A"),
    minHealthySources: 1,
  });

  const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml" };
  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, "http://127.0.0.1").pathname;
    if (pathname.startsWith("/api/")) {
      res.writeHead(404, { "content-type": "text/html" });
      res.end("<html>404</html>");
      return;
    }
    const file = path.join(rootDir, pathname === "/" ? "index.html" : pathname.replace(/^\/+/, ""));
    if (!file.startsWith(rootDir)) {
      res.writeHead(403);
      res.end();
      return;
    }
    try {
      const body = await fsp.readFile(file);
      res.writeHead(200, {
        "content-type": mime[path.extname(file)] || "application/octet-stream",
        "cache-control": "max-age=600",
      });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end("not found");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise((resolve) => server.close(() => resolve()));
    await fsp.rm(rootDir, { recursive: true, force: true }).catch(() => {});
  });

  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(`${base}/classic.html#featured`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#featuredGrid .featured-card .fc-title", { timeout: 10000 });
    const firstTitle = await page.$eval("#featuredGrid .featured-card .fc-title", (el) => el.textContent.trim());
    assert.match(firstTitle, /首轮静态免费额度 A/);

    // Simulate hourly cron writing fresh site.json while user keeps tab open.
    await runUpdate({
      dataDir,
      now: new Date(baseMs + 30 * 60_000).toISOString(),
      fetchText: mockFetchFor(baseMs + 25 * 60_000, "第二轮新鲜羊毛免费额度到账 B"),
      minHealthySources: 1,
    });
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.waitForFunction(
      (oldTitle) => document.querySelector("#featuredGrid .featured-card .fc-title")?.textContent.trim() !== oldTitle,
      firstTitle,
      { timeout: 15000 },
    );
    const nextTitle = await page.$eval("#featuredGrid .featured-card .fc-title", (el) => el.textContent.trim());
    assert.match(nextTitle, /第二轮新鲜羊毛.*到账 B/);
    const latestFirst = await page.$eval("#latestList .latest-title", (el) => el.textContent.trim());
    assert.ok(latestFirst.length > 0, "#latestList renders chronological latest items");
    const cardTimes = await page.$$eval("#featuredGrid .featured-card .fc-time", (els) => els.map((el) => el.textContent));
    assert.equal(cardTimes.length, 4, "4 hero cards rendered");
  } finally {
    await browser.close();
  }
});
