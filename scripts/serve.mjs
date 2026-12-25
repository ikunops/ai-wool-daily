import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runUpdate } from "./update.mjs";
import { SITE } from "../config/sources.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA_DIR = path.join(ROOT, "data");
const STATE_PATH = path.join(DATA_DIR, "update-state.json");
const INTERVAL_MS = Math.max(
  1,
  (Number(SITE.refreshHours) || 0) * 60 + (Number(SITE.refreshMinutes) || 0) || 60,
) * 60 * 1000;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(body);
}

async function readSiteFile(dataDir = DATA_DIR) {
  try {
    return JSON.parse(await fsp.readFile(path.join(dataDir, "site.json"), "utf8"));
  } catch {
    return null;
  }
}

async function readPersistedState(stateFile = STATE_PATH) {
  try {
    return JSON.parse(await fsp.readFile(stateFile, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Sync freshly generated data files into `_site/` when that build directory
 * exists, so anything still serving `_site` does not read stale data.
 */
async function syncBuiltSiteData(dataDir = DATA_DIR, siteDir = path.join(ROOT, "_site")) {
  try {
    const st = await fsp.stat(siteDir);
    if (!st.isDirectory()) return;
  } catch {
    return; // No _site directory to keep in sync.
  }
  const targetData = path.join(siteDir, "data");
  await fsp.mkdir(targetData, { recursive: true });
  for (const name of ["site.json", "site.js", "feed.xml", "sitemap.xml"]) {
    try {
      await fsp.copyFile(path.join(dataDir, name), path.join(targetData, name));
    } catch {
      // File may not exist yet; skip.
    }
  }
  for (const name of ["feed.xml", "sitemap.xml"]) {
    try {
      await fsp.copyFile(path.join(dataDir, name), path.join(siteDir, name));
    } catch {
      // Skip.
    }
  }
}

/**
 * Create the local preview server with built-in hourly auto-fetching.
 *
 * - Serves live project files from ROOT (so `data/` updates are never masked
 *   by a stale `_site/` snapshot); `/feed.xml` and `/sitemap.xml` map to `data/`.
 * - Runs `runUpdate` automatically on startup when `data/site.json` is missing
 *   or older than the refresh interval, and at each aligned interval boundary.
 * - Exposes `GET /api/status` and `POST /api/refresh` for the browser.
 * - Persists run state in `data/update-state.json` for restart recovery.
 */
export function createPreviewServer(options = {}) {
  const rootDir = options.rootDir ? path.resolve(options.rootDir) : ROOT;
  const dataDir = options.dataDir ? path.resolve(options.dataDir) : DATA_DIR;
  const stateFile = path.join(dataDir, "update-state.json");
  const intervalMs = options.intervalMs || INTERVAL_MS;
  const updater = options.runUpdate || runUpdate;
  const autoStart = options.autoStart !== false;
  const staleThresholdMs = options.staleThresholdMs ?? intervalMs;

  const statusState = {
    updating: false,
    lastStartedAt: null,
    lastFinishedAt: null,
    lastSuccessAt: null,
    lastError: null,
    lastTrigger: null,
  };
  let timer = null;
  let disposed = false;
  let currentRun = null;

  async function persistState(extra = {}) {
    try {
      await fsp.mkdir(dataDir, { recursive: true });
      const tmp = `${stateFile}.tmp-${process.pid}`;
      await fsp.writeFile(tmp, `${JSON.stringify({ ...statusState, ...extra }, null, 2)}\n`, "utf8");
      await fsp.rename(tmp, stateFile);
    } catch {
      // Persisting status must never crash the server.
    }
  }

  function msUntilNextBoundary(fromMs = Date.now()) {
    const next = Math.floor(fromMs / intervalMs) * intervalMs + intervalMs;
    return Math.max(1000, next - fromMs);
  }

  function nextBoundaryIso() {
    return new Date(Date.now() + msUntilNextBoundary()).toISOString();
  }

  function scheduleNext() {
    if (disposed) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      triggerUpdate("schedule");
      scheduleNext();
    }, msUntilNextBoundary());
    if (typeof timer.unref === "function") timer.unref();
  }

  function triggerUpdate(trigger = "manual") {
    if (currentRun) return { started: false, promise: currentRun };
    statusState.updating = true;
    statusState.lastStartedAt = new Date().toISOString();
    statusState.lastTrigger = trigger;
    statusState.lastError = null;
    void persistState();

    currentRun = Promise.resolve()
      .then(() =>
        updater({
          dataDir,
          onProgress: undefined,
        }),
      )
      .then(async (site) => {
        if (disposed) return site;
        statusState.lastFinishedAt = new Date().toISOString();
        if (site && !site.skipped && site.meta?.updatedAt) {
          statusState.lastSuccessAt = site.meta.updatedAt;
        } else if (site?.skipped) {
          statusState.lastError = "已有抓取任务正在运行（锁被占用）";
        }
        await syncBuiltSiteData(dataDir, path.join(rootDir, "_site"));
        await persistState();
        return site;
      })
      .catch(async (error) => {
        if (disposed) return null;
        statusState.lastFinishedAt = new Date().toISOString();
        statusState.lastError = error?.message || String(error);
        await persistState();
        console.warn(`[auto-update] ${statusState.lastError}`);
        return null;
      })
      .finally(() => {
        statusState.updating = false;
        currentRun = null;
      });
    return { started: true, promise: currentRun };
  }

  async function getStatus() {
    const site = await readSiteFile(dataDir);
    const persisted = await readPersistedState(stateFile);
    return {
      ok: true,
      autoUpdate: true,
      updating: statusState.updating,
      intervalMs,
      lastStartedAt: statusState.lastStartedAt || persisted?.lastStartedAt || null,
      lastFinishedAt: statusState.lastFinishedAt || persisted?.lastFinishedAt || null,
      lastSuccessAt: statusState.lastSuccessAt || persisted?.lastSuccessAt || null,
      lastError: statusState.lastError || null,
      updatedAt: site?.meta?.updatedAt || null,
      updatedLabel: site?.meta?.updatedLabel || null,
      nextUpdateAt:
        nextBoundaryIso(),
      itemsCount: Array.isArray(site?.items) ? site.items.length : 0,
    };
  }

  const server = http.createServer(async (request, response) => {
    try {
      let url;
      try {
        url = new URL(request.url || "/", `http://${request.headers.host || "127.0.0.1"}`);
      } catch {
        response.writeHead(400);
        response.end("Bad request");
        return;
      }

      if (url.pathname === "/api/status") {
        sendJson(response, 200, await getStatus());
        return;
      }

      if (url.pathname === "/api/refresh") {
        if (request.method !== "POST" && request.method !== "GET") {
          response.writeHead(405);
          response.end("Method not allowed");
          return;
        }
        const { started, promise } = triggerUpdate("manual");
        if (url.searchParams.get("wait") === "1") {
          await promise;
          sendJson(response, 200, { ok: true, updating: false, started, ...(await getStatus()) });
        } else {
          sendJson(response, started ? 202 : 200, {
            ok: true,
            updating: true,
            started,
          });
        }
        return;
      }

      let pathname;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        response.writeHead(400);
        response.end("Bad request");
        return;
      }
      if (pathname === "/") pathname = "/index.html";
      // Root-level RSS/sitemap links point at the freshly generated data files.
      if (pathname === "/feed.xml") pathname = "/data/feed.xml";
      if (pathname === "/sitemap.xml") pathname = "/data/sitemap.xml";

      const relative = pathname.replace(/^\/+/, "");
      const target = path.resolve(rootDir, relative);
      if (target !== rootDir && !target.startsWith(rootDir + path.sep)) {
        response.writeHead(403);
        response.end("Forbidden");
        return;
      }
      const normalizedRel = relative.replace(/\\/g, "/").replace(/^\/+/, "");
      if (normalizedRel === "data" || normalizedRel.startsWith("data/")) {
        // Never expose internal lock / state / temp files as public static content.
        const sub = normalizedRel.slice(5);
        const base = sub.toLowerCase();
        if (
          !sub ||
          sub.includes("/") ||
          base.startsWith("update") ||
          base.endsWith(".lock") ||
          base.endsWith(".tmp") ||
          base.includes(".tmp-")
        ) {
          response.writeHead(404);
          response.end("Not found");
          return;
        }
      }
      if (normalizedRel.split("/").some((seg) => seg.startsWith(".") && seg !== ".")) {
        response.writeHead(404);
        response.end("Not found");
        return;
      }

      let filePath = target;
      let stat;
      try {
        stat = await fsp.stat(filePath);
      } catch {
        stat = null;
      }
      if (stat?.isDirectory()) {
        filePath = path.join(filePath, "index.html");
        try {
          stat = await fsp.stat(filePath);
        } catch {
          stat = null;
        }
      }

      let statusCode = 200;
      if (!stat?.isFile()) {
        statusCode = 404;
        filePath = path.join(rootDir, "404.html");
        try {
          stat = await fsp.stat(filePath);
        } catch {
          stat = null;
        }
      }
      if (!stat?.isFile()) {
        response.writeHead(404);
        response.end("Not found");
        return;
      }

      const headers = {
        "content-type": MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream",
        "cache-control": "no-cache",
      };
      response.writeHead(statusCode, headers);
      const stream = fs.createReadStream(filePath);
      stream.on("error", () => {
        if (!response.headersSent) response.writeHead(500);
        response.end();
      });
      stream.pipe(response);
    } catch (error) {
      if (!response.headersSent) response.writeHead(500);
      response.end(error.message);
    }
  });

  async function startBackgroundSchedule() {
    const persisted = await readPersistedState(stateFile);
    if (persisted && !statusState.updating && !statusState.lastStartedAt) {
      statusState.lastStartedAt = persisted.lastStartedAt || null;
      statusState.lastFinishedAt = persisted.lastFinishedAt || null;
      statusState.lastSuccessAt = persisted.lastSuccessAt || null;
    }
    if (disposed) return;
    const site = await readSiteFile(dataDir);
    const updatedAtMs = site?.meta?.updatedAt ? new Date(site.meta.updatedAt).getTime() : 0;
    const isStale = !site || !Number.isFinite(updatedAtMs) || Date.now() - updatedAtMs >= staleThresholdMs;
    if (isStale) {
      triggerUpdate("startup-stale");
    }
    scheduleNext();
  }

  return {
    server,
    triggerUpdate,
    getStatus,
    startBackgroundSchedule,
    async listen(port = Number(process.env.PORT || 4173), host = process.env.HOST || "127.0.0.1") {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => {
          server.off("error", reject);
          resolve();
        });
      });
      if (autoStart) {
        void startBackgroundSchedule().catch((error) => {
          console.warn(`[auto-update] startup schedule failed: ${error.message}`);
        });
      }
      return server.address();
    },
    async close() {
      disposed = true;
      clearTimeout(timer);
      if (currentRun) await Promise.race([currentRun, new Promise((r) => setTimeout(r, 5000))]);
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectRun) {
  const preview = createPreviewServer();
  preview
    .listen()
    .then((address) => {
      console.log(`AI 羊毛日报 preview: http://${address.address}:${address.port}`);
      console.log(`Serving live root + hourly auto-update (every ${INTERVAL_MS / 60000} min)`);
    })
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
}
