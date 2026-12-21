import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SITE_DIR = path.join(ROOT, "_site");
const BASE = fs.existsSync(SITE_DIR) ? SITE_DIR : ROOT;
const PORT = Number(process.env.PORT || 4173);
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url || "/", `http://${request.headers.host || "localhost"}`);
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === "/") pathname = "/index.html";
    const relative = pathname.replace(/^\/+/, "");
    const target = path.resolve(BASE, relative);
    if (!target.startsWith(BASE)) {
      response.writeHead(403);
      response.end("Forbidden");
      return;
    }
    let filePath = target;
    let stat;
    try {
      stat = await fs.promises.stat(filePath);
    } catch {
      stat = null;
    }
    if (stat?.isDirectory()) {
      filePath = path.join(filePath, "index.html");
      try {
        stat = await fs.promises.stat(filePath);
      } catch {
        stat = null;
      }
    }
    if (!stat) {
      filePath = path.join(BASE, "404.html");
      try {
        stat = await fs.promises.stat(filePath);
      } catch {
        stat = null;
      }
    }
    if (!stat) {
      response.writeHead(404);
      response.end("Not found");
      return;
    }
    const headers = {
      "content-type": MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream",
      "cache-control": filePath.endsWith("index.html") ? "no-cache" : "public, max-age=300",
    };
    response.writeHead(200, headers);
    fs.createReadStream(filePath).pipe(response);
  } catch (error) {
    response.writeHead(500);
    response.end(error.message);
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`AI 羊毛日报 preview: http://127.0.0.1:${PORT}`);
  console.log(`Serving: ${BASE}`);
});
