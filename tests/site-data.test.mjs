import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA_DIR = path.join(ROOT, "data");

async function readSite() {
  return JSON.parse(await fs.readFile(path.join(DATA_DIR, "site.json"), "utf8"));
}

test("generated site data is internally consistent", async () => {
  const site = await readSite();
  assert.ok(site.meta?.stats, "meta.stats missing");
  assert.ok(site.meta.updatedAt, "meta.updatedAt missing");
  assert.ok(site.meta.nextUpdateAt, "meta.nextUpdateAt missing");
  assert.equal(site.items.length, site.offers.length + site.news.length + site.community.length);
  assert.equal(site.meta.stats.total, site.items.length);
  assert.equal(site.meta.stats.offers, site.offers.length);
  assert.equal(site.meta.stats.news, site.news.length);
  assert.equal(site.meta.stats.community, site.community.length);
  assert.ok(site.featured.length >= 3, "expected at least 3 featured items");
  assert.ok(Array.isArray(site.picks), "picks (curated hero candidates) missing");
  assert.ok(
    site.picks.every((item) => item.curated && item.featured),
    "picks must remain curated editor picks",
  );
  const featuredTimes = site.featured.map((item) =>
    new Date(item.publishedAt || item.firstSeenAt || item.discoveredAt).getTime(),
  );
  for (let i = 1; i < featuredTimes.length; i += 1) {
    assert.ok(featuredTimes[i - 1] >= featuredTimes[i], "featured items must be sorted strictly by latest time desc");
  }
  if (Array.isArray(site.latest)) {
    const latestTimes = site.latest.map((i) => new Date(i.publishedAt).getTime());
    for (let i = 1; i < latestTimes.length; i += 1) {
      assert.ok(latestTimes[i - 1] >= latestTimes[i], "latest must be strictly sorted newest-first");
    }
  }
  const autoOfferCount = site.items.filter((i) => i.type === "offer" && !i.curated).length;
  if (autoOfferCount >= 4) {
    assert.ok(
      site.featured.slice(0, 4).every((i) => !i.curated && (i.type === "offer" || i.type === "community")),
      "top 4 featured cards must be auto-discovered benefit leads when enough exist",
    );
  }
  assert.ok(site.relays.length >= 5, "expected relay leads");
  assert.ok(site.sources.some((source) => source.id === "openai"));
  assert.ok(site.sources.some((source) => source.id === "v2ex"));
});

test("items have stable ids, safe URLs, and required display fields", async () => {
  const site = await readSite();
  const ids = new Set();
  const titles = new Map();
  for (const item of site.items) {
    assert.ok(item.id, "item id missing");
    assert.ok(!ids.has(item.id), `duplicate item id: ${item.id}`);
    ids.add(item.id);
    for (const field of ["title", "summary", "value", "url", "type", "category", "region", "source", "sourceType"]) {
      assert.ok(item[field], `${item.id} missing ${field}`);
    }
    assert.match(item.url, /^https?:\/\//, `${item.id} has non-http url`);
    assert.ok(!/javascript:/i.test(item.url), `${item.id} has javascript url`);
    const titleKey = item.title.toLowerCase().replace(/\s+/g, " ").trim();
    assert.ok(!titles.has(titleKey), `duplicate title: ${item.title}`);
    titles.set(titleKey, item.id);
  }
});

test("every offer has an official or clearly-labelled source", async () => {
  const site = await readSite();
  for (const offer of site.offers) {
    assert.ok(["official", "media", "community"].includes(offer.sourceType));
    if (offer.curated) {
      assert.equal(offer.sourceType, "official");
      assert.equal(offer.verified, true);
      assert.ok(offer.steps.length > 0);
    } else {
      assert.equal(offer.verified, false);
      assert.equal(offer.valueNote, "自动发现 · 待核实");
    }
  }
});

test("relay leads never expose referral query parameters as their source", async () => {
  const site = await readSite();
  for (const relay of site.relays) {
    assert.equal(relay.risk, "high");
    assert.match(relay.sourceUrl, /^https:\/\/github\.com\//);
    assert.ok(!/[?&](aff|ref|invite|inviteCode)=/i.test(relay.sourceUrl));
    assert.ok(relay.name && relay.claim);
  }
});

test("site.js and RSS output exist and are shaped correctly", async () => {
  const js = await fs.readFile(path.join(DATA_DIR, "site.js"), "utf8");
  const feed = await fs.readFile(path.join(DATA_DIR, "feed.xml"), "utf8");
  assert.match(js, /^window\.__SITE_DATA__ = \{/);
  assert.match(feed, /<rss version="2\.0"/);
  assert.match(feed, /<channel>/);
  assert.match(feed, /<title>AI 羊毛日报<\/title>/);
  assert.match(feed, /<item>/);
});

test("AI opportunity dashboard data is present, sourced, and internally consistent", async () => {
  const raw = await fs.readFile(path.join(DATA_DIR, "opportunity.js"), "utf8");
  assert.match(raw, /^\/\*[\s\S]*?\*\/\s*window\.__AI_OPPORTUNITY__ = \{/);
  const scope = {};
  new Function("window", raw)(scope);
  const market = scope.__AI_OPPORTUNITY__;
  assert.ok(market, "opportunity data missing");
  assert.ok(market.updatedAt, "updatedAt missing");
  assert.ok(market.note, "scope note missing");
  assert.ok(market.kpis.length >= 3, "expected at least 3 KPIs");
  assert.ok(market.lanes.length >= 3, "expected at least 3 opportunity lanes");
  assert.ok(market.rows.length >= 3, "expected at least 3 industry rows");
  assert.ok(market.trends.length >= 3, "expected at least 3 trend cards");
  assert.ok(market.actions.length >= 2, "expected at least 2 action cards");
  assert.ok(market.sources.length >= 3, "expected at least 3 sources");
  const sourced = [
    ...market.kpis,
    ...market.lanes,
    ...market.rows,
    ...market.trends,
    ...market.actions,
    ...market.sources,
  ];
  for (const entry of sourced) {
    assert.match(entry.url, /^https?:\/\//, `bad or missing source URL: ${entry.url}`);
  }
  for (const row of market.rows) {
    assert.ok(row.industry && row.change && row.chance, "industry row is incomplete");
  }
});

test("AI consumption dashboard data is present, sourced, and internally consistent", async () => {
  const raw = await fs.readFile(path.join(DATA_DIR, "consumption.js"), "utf8");
  assert.match(raw, /^\/\*[\s\S]*?\*\/\s*window\.__AI_CONSUMPTION__ = \{/);
  const scope = {};
  new Function("window", raw)(scope);
  const market = scope.__AI_CONSUMPTION__;
  assert.ok(market, "consumption data missing");
  assert.ok(market.updatedAt, "updatedAt missing");
  assert.ok(market.note, "scope note missing");
  assert.ok(market.kpis.length >= 3, "expected at least 3 KPIs");
  assert.ok(market.signals.length >= 3, "expected at least 3 signals");
  assert.ok(market.forecasts.length >= 3, "expected at least 3 forecasts");
  assert.ok(market.matrix.length >= 3, "expected at least 3 matrix rows");
  assert.ok(market.sources.length >= 3, "expected at least 3 sources");
  const sourced = [
    ...market.kpis,
    ...market.signals,
    ...market.forecasts,
    ...market.matrix,
    ...market.sources,
    market.spend,
    market.agentShare,
    market.priceNote,
  ];
  for (const entry of sourced) {
    assert.match(entry.url, /^https?:\/\//, `bad or missing source URL: ${entry.url}`);
  }
  const spendShares = market.spend.items.reduce((sum, item) => sum + item.share, 0);
  assert.equal(spendShares, 100, "spend shares should add up to 100%");
});
