import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function readJson(file) {
  return JSON.parse(await fs.readFile(path.join(ROOT, file), "utf8"));
}

test("curated offers are complete, unique, and use https", async () => {
  const offers = await readJson("content/offers.json");
  assert.ok(offers.length >= 20, "expected at least 20 curated offers");
  const ids = new Set();
  for (const offer of offers) {
    assert.ok(offer.id, "offer needs an id");
    assert.ok(!ids.has(offer.id), `duplicate offer id: ${offer.id}`);
    ids.add(offer.id);
    for (const field of ["title", "summary", "value", "category", "region", "url", "source"]) {
      assert.ok(offer[field], `${offer.id} missing ${field}`);
    }
    assert.match(offer.url, /^https:\/\//, `${offer.id} url should be https`);
    assert.equal(offer.sourceType, "official", `${offer.id} should be an official source`);
    assert.equal(offer.verified, true, `${offer.id} should be verified`);
    assert.ok(Array.isArray(offer.tags), `${offer.id} tags should be an array`);
    assert.ok(Array.isArray(offer.steps), `${offer.id} steps should be an array`);
    assert.ok(offer.warning, `${offer.id} needs a warning`);
  }
});

test("curated community leads are explicitly high risk", async () => {
  const leads = await readJson("content/community.json");
  assert.ok(leads.length >= 3);
  for (const lead of leads) {
    assert.equal(lead.sourceType, "community");
    assert.equal(lead.risk, "high");
    assert.equal(lead.verified, false);
    assert.match(lead.url, /^https:\/\//);
    assert.ok(lead.warning);
  }
});

test("guides and alerts have readable copy and source links", async () => {
  const guides = await readJson("content/guides.json");
  const alerts = await readJson("content/alerts.json");
  assert.ok(guides.length >= 3);
  assert.ok(alerts.length >= 4);
  for (const guide of guides) {
    assert.ok(guide.title && guide.summary && guide.kicker);
    assert.ok(Array.isArray(guide.steps) && guide.steps.length >= 3);
  }
  for (const alert of alerts) {
    assert.ok(alert.title && alert.summary && alert.verdict);
    assert.match(alert.url, /^https:\/\//);
  }
});
