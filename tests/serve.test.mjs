import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createPreviewServer } from "../scripts/serve.mjs";

async function makeTempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "wool-serve-test-"));
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  });
  return dir;
}

function sampleSite(stamp, itemsCount = 8) {
  return {
    meta: { updatedAt: stamp, updatedLabel: stamp, nextUpdateAt: stamp, stats: { total: itemsCount } },
    items: Array.from({ length: itemsCount }, (_, i) => ({ id: `i${i}`, title: `t${i}` })),
  };
}

test("createPreviewServer serves live files, runs stale startup fetch, exposes status/refresh APIs", async (t) => {
  const rootDir = await makeTempDir(t);
  const dataDir = path.join(rootDir, "data");
  const siteDir = path.join(rootDir, "_site");
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(path.join(siteDir, "data"), { recursive: true });
  await fs.writeFile(path.join(rootDir, "index.html"), "<html>live-index</html>", "utf8");
  await fs.writeFile(path.join(siteDir, "index.html"), "<html>stale-_site-index</html>", "utf8");

  // Old site snapshot (2 hours old) -> startup must trigger an automatic fetch.
  const staleStamp = new Date(Date.now() - 2 * 3600_000).toISOString();
  await fs.writeFile(path.join(dataDir, "site.json"), JSON.stringify(sampleSite(staleStamp)), "utf8");
  await fs.writeFile(path.join(dataDir, "update-state.json"), JSON.stringify({ secret: true }), "utf8");
  await fs.writeFile(path.join(dataDir, "update.lock"), JSON.stringify({ pid: 1 }), "utf8");

  let calls = 0;
  let nextVersion = 1;
  const fakeUpdater = async ({ dataDir: targetDataDir }) => {
    calls += 1;
    const stamp = new Date(Date.now() + nextVersion++ * 1000).toISOString();
    const site = sampleSite(stamp, 10 + calls);
    await fs.writeFile(path.join(targetDataDir, "site.json"), JSON.stringify(site), "utf8");
    await new Promise((r) => setTimeout(r, 60));
    return site;
  };

  const preview = createPreviewServer({
    rootDir,
    dataDir,
    intervalMs: 3600_000,
    runUpdate: fakeUpdater,
  });
  t.after(async () => {
    await preview.close();
  });
  const address = await preview.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${address.port}`;

  // Startup auto-fetch is asynchronous: poll status until it finishes.
  let status = null;
  for (let i = 0; i < 50; i += 1) {
    status = await fetch(`${base}/api/status`).then((r) => r.json());
    if (status.lastSuccessAt && !status.updating) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(calls >= 1, "startup-stale should trigger a fetch without manual intervention");
  assert.ok(status.lastSuccessAt, "status should record lastSuccessAt");
  assert.equal(status.intervalMs, 3600_000);

  const html = await fetch(`${base}/`).then((r) => r.text());
  assert.equal(html, "<html>live-index</html>", "root must serve live index.html, not stale _site/index.html");

  const servedSite = await fetch(`${base}/data/site.json`).then((r) => r.json());
  assert.equal(servedSite.items.length, 11, "root data/site.json must reflect freshly fetched data");

  // _site/data/site.json was also synced by the server after the run.
  const syncedSite = JSON.parse(await fs.readFile(path.join(siteDir, "data", "site.json"), "utf8"));
  assert.equal(syncedSite.items.length, 11, "_site/data/site.json should be kept in sync");

  // Internal lock/state files are not publicly exposed.
  assert.equal((await fetch(`${base}/data/update-state.json`)).status, 404);
  assert.equal((await fetch(`${base}/data/update.lock`)).status, 404);

  // Manual refresh via POST /api/refresh?wait=1 runs one fetch and returns fresh status.
  const before = calls;
  const manualRes = await fetch(`${base}/api/refresh?wait=1`, { method: "POST" });
  assert.equal(manualRes.status, 200);
  const manualBody = await manualRes.json();
  assert.equal(manualBody.ok, true);
  assert.equal(manualBody.updating, false);
  assert.equal(calls, before + 1);

  // Concurrent manual trigger while running returns started:false (no overlapping runs).
  const p1 = preview.triggerUpdate("manual");
  const p2 = preview.triggerUpdate("manual");
  assert.equal(p1.started, true);
  assert.equal(p2.started, false);
  assert.equal(p1.promise, p2.promise);
  await p1.promise;
});
