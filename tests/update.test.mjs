import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import {
  runUpdate,
  mergePreviousTimes,
  sortByLatest,
  nextUpdateAt,
  isOfferLike,
  buildFeaturedItems,
  isCommunityFreebieLead,
  cleanCommunityTitle,
  inferBenefitValue,
  htmlToText,
  relayMirrorUrls,
} from "../scripts/update.mjs";

async function makeTempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "wool-update-test-"));
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  });
  return dir;
}

function rssXml(items) {
  const body = items
    .map(
      (it) => `<item><title>${it.title}</title><link>${it.link}</link><description>${it.description || it.title}</description><pubDate>${new Date(it.publishedAt).toUTCString()}</pubDate></item>`,
    )
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Mock</title>${body}</channel></rss>`;
}

function makeMockFetch(state, nowIso) {
  return async (url) => {
    if (state.failAll) throw new Error("network down (mock)");
    if (url.includes("hn.algolia.com")) {
      return JSON.stringify({
        hits: [
          {
            objectID: "hn-1",
            title: "Show HN: Free AI credits giveaway",
            url: "https://example.com/hn-free-ai",
            created_at: new Date(new Date(nowIso).getTime() - 20 * 60_000).toISOString(),
            story_text: "free api credits for developers",
          },
        ],
      });
    }
    if (url.includes("/api/topics/latest")) {
      return JSON.stringify([]);
    }
    if (url.includes("raw.githubusercontent.com")) {
      return "# mock readme\n";
    }
    const h = crypto.createHash("md5").update(url).digest("hex").slice(0, 6);
    const base = new Date(nowIso).getTime();
    const items = state.overrideItems || [
      {
        title: `平台${h} 限时免费领取 100 万 Token 额度`,
        link: `https://example.com/deal-${h}`,
        description: `免费额度详情 ${h}，新用户注册送 token`,
        publishedAt: new Date(base - (parseInt(h, 16) % 50) * 60_000).toISOString(),
      },
      {
        title: `模型厂商 ${h} 发布新一代推理模型与 API 更新`,
        link: `https://example.com/news-${h}`,
        description: `模型发布 ${h}`,
        publishedAt: new Date(base - ((parseInt(h, 16) + 7) % 120) * 60_000).toISOString(),
      },
    ];
    return rssXml(items);
  };
}

test("nextUpdateAt aligns to the next hourly boundary in UTC", () => {
  const from = new Date("2026-12-25T07:34:12.000Z");
  assert.equal(nextUpdateAt(from), "2026-12-25T08:00:00.000Z");
  const exact = new Date("2026-12-25T08:00:00.000Z");
  assert.equal(nextUpdateAt(exact), "2026-12-25T09:00:00.000Z");
});

test("mergePreviousTimes keeps firstSeenAt stable and prevents publisher timestamp bumps", () => {
  const prev = {
    items: [
      {
        id: "a",
        url: "https://example.com/a",
        firstSeenAt: "2026-12-25T01:00:00.000Z",
        discoveredAt: "2026-12-25T01:00:00.000Z",
        publishedAt: "2026-12-24T10:00:00.000Z",
      },
    ],
  };
  const merged = mergePreviousTimes(prev, [
    {
      id: "a",
      url: "https://example.com/a",
      publishedAt: "2026-12-25T03:00:00.000Z",
      discoveredAt: "2026-12-25T03:00:00.000Z",
    },
    {
      id: "b",
      url: "https://example.com/b",
      publishedAt: "2026-12-25T02:30:00.000Z",
      discoveredAt: "2026-12-25T03:00:00.000Z",
    },
  ]);
  assert.equal(merged[0].firstSeenAt, "2026-12-25T01:00:00.000Z");
  assert.equal(merged[0].publishedAt, "2026-12-24T10:00:00.000Z", "later bumped pubDate must not replace original");
  assert.equal(merged[1].firstSeenAt, "2026-12-25T03:00:00.000Z");
});

test("sortByLatest sorts newest publishedAt first and breaks ties deterministically", () => {
  const sorted = sortByLatest([
    { id: "old", publishedAt: "2026-12-24T01:00:00Z", firstSeenAt: "2026-12-24T01:00:00Z" },
    { id: "new", publishedAt: "2026-12-25T01:00:00Z", firstSeenAt: "2026-12-25T01:00:00Z" },
    { id: "mid", publishedAt: "2026-12-25T00:00:00Z", firstSeenAt: "2026-12-25T00:00:00Z" },
  ]);
  assert.deepEqual(sorted.map((x) => x.id), ["new", "mid", "old"]);
});

test("isOfferLike accepts real free-credit offers and rejects marketing/tools/reviews", () => {
  assert.equal(isOfferLike("Show HN: MyEnhancer – AI photo enhancer with daily free credits", "Hacker News"), true);
  assert.equal(isOfferLike("Free LLM API credits for developers — 10M tokens free", "Hacker News"), true);
  assert.equal(isOfferLike("某平台新用户注册送 100 万 Token 免费额度", "IT之家"), true);
  assert.equal(isOfferLike("星流算力平台 新用户注册送 5000 万 Token", "Google News"), true);
  assert.equal(isOfferLike("超算互联网平台免费领算力", "Google News"), true);
  // Query context alone must not let a non-AI title through.
  assert.equal(isOfferLike("星流平台 注册送好礼", "百度", "", "AI 会员 免费 领取"), false);
  assert.equal(isOfferLike("星流平台 注册送一个月会员", "百度", ""), true);
  assert.equal(isOfferLike("超算互联网平台注册送1000核时", "Google News"), true);
  assert.equal(isOfferLike("MacLock – a free, open-source timer to lock your Mac", "Hacker News"), false);
  assert.equal(isOfferLike("Free tools for AI agents – polls and timers", "Hacker News"), false);
  assert.equal(isOfferLike("Perplexity Pro Free Trial 2026 – 9 Legit Ways", "DemandSage"), false);
  assert.equal(isOfferLike("AI free tier will be abused. Here's what we did about it", "Hacker News"), false);
});

test("generic discovery lets brand-new AI platforms pass without hardcoded names, but not non-AI ones", () => {
  assert.equal(isCommunityFreebieLead("星流平台免费领取好礼", "", "AI 会员 免费 领取"), false);
  assert.equal(isCommunityFreebieLead("星流平台免费领取 1000 万 token 额度", ""), true);
  assert.equal(isCommunityFreebieLead("幕连 | 全平台全设备都能用的免费无线投屏APP", "", "AI free credits"), false);
  assert.equal(isCommunityFreebieLead("逊梦云- 公益免费云电脑", "", "AI 免费额度"), false);
  assert.equal(isCommunityFreebieLead("星流平台免费领取会员", ""), true);
  assert.equal(isCommunityFreebieLead("超算平台注册送1000核时", ""), true);
  assert.equal(isOfferLike("星流平台官方送5000万Token", "Google News"), true);
  assert.equal(isOfferLike("超算互联网平台免费领算力", "Google News"), true);
});

test("explicit title benefits qualify without a known AI brand, generic giveaways do not", () => {
  for (const title of ["小浣熊送Token", "小浣熊新用户注册送体验金", "小浣熊送额度"]) {
    assert.equal(isCommunityFreebieLead(title, ""), true, title);
    assert.equal(isOfferLike(title, "百度", ""), true, title);
  }
  for (const title of [
    "幕连投屏", "公益云电脑", "逊梦云", "免费领取好礼", "幕连投屏免费领取会员", "游戏注册送体验金",
    "Free college credits", "Free credit card", "小浣熊注册送体验金教程",
  ]) {
    assert.equal(isCommunityFreebieLead(title, ""), false, title);
    assert.equal(isOfferLike(title, "百度", ""), false, title);
  }
});

test("buildFeaturedItems puts newest auto-discovered offers on top and keeps latest chronological", () => {
  const items = [
    { id: "cur-new", type: "offer", curated: true, publishedAt: "2026-12-25T10:00:00Z" },
    { id: "auto-1", type: "offer", curated: false, publishedAt: "2026-12-25T08:00:00Z" },
    { id: "news-1", type: "news", publishedAt: "2026-12-25T07:30:00Z" },
    { id: "auto-2", type: "offer", curated: false, publishedAt: "2026-12-25T06:00:00Z" },
    { id: "auto-3", type: "offer", curated: false, publishedAt: "2026-12-25T05:00:00Z" },
    { id: "auto-4", type: "offer", curated: false, publishedAt: "2026-12-25T04:00:00Z" },
    { id: "auto-5", type: "offer", curated: false, publishedAt: "2026-12-25T03:00:00Z" },
  ];
  const { featured, latest } = buildFeaturedItems(items);
  // featured = auto-discovered benefits sorted strictly newest-first (curated
  // backfills below them in pure time order; plain news goes to `latest`).
  assert.deepEqual(featured.map((i) => i.id), ["auto-1", "auto-2", "auto-3", "auto-4", "auto-5"]);
  const ftimes = featured.map((i) => new Date(i.publishedAt).getTime());
  for (let i = 1; i < ftimes.length; i += 1) assert.ok(ftimes[i - 1] >= ftimes[i], "featured must be globally time-desc");
  assert.deepEqual(latest.map((i) => i.id), ["cur-new", "auto-1", "news-1", "auto-2", "auto-3", "auto-4", "auto-5"]);
});

test("buildFeaturedItems filters question-only community threads and dedupes cross-source event stories", () => {
  const base = Date.UTC(2026, 11, 25, 8, 0, 0);
  const items = [
    { id: "q", type: "community", curated: false, title: "看看你们的GPT有免费优惠吗", publishedAt: new Date(base).toISOString() },
    { id: "c1", type: "community", curated: false, title: "GPT 活动：新用户免费领一个月 Team 会员", publishedAt: new Date(base - 60_000).toISOString() },
    { id: "d1", type: "offer", curated: false, title: "全国首个Token自由岛落地浙江黄龙岛！登岛即可免费申领一年千问办公会员", publishedAt: new Date(base - 120_000).toISOString() },
    { id: "d2", type: "offer", curated: false, title: "黄龙岛推国内首个「Token Free」海岛 旅居创业者全年可免费申领Token", publishedAt: new Date(base - 180_000).toISOString() },
    { id: "n1", type: "news", curated: false, title: "某大厂因 AI 算力涨价调整数据中心建设计划", publishedAt: new Date(base - 30_000).toISOString() },
  ];
  const { featured } = buildFeaturedItems(items);
  assert.deepEqual(featured.map((i) => i.id), ["c1", "d2"]);
});

test("buildFeaturedItems keeps the original report per platform and benefit before slicing", () => {
  const items = [
    { id: "later", source: "IT之家", title: "星河平台活动：送1920核时", publishedAt: "2026-12-25T10:00:00Z", score: 99 },
    { id: "recruit", source: "快科技", title: "星河平台招募推荐官，免费领1920核时", publishedAt: "2026-12-25T09:30:00Z" },
    { id: "copy", source: "凤凰网", title: "星河平台推荐官 可领1920核时！", publishedAt: "2026-12-25T09:00:00Z" },
    { id: "other", source: "IT之家", title: "银河平台推荐官 可领1920核时", publishedAt: "2026-12-25T08:00:00Z" },
    { id: "tokens", source: "凤凰网", title: "星河平台推荐官 可领1920 Token", publishedAt: "2026-12-25T07:00:00Z" },
    { id: "first", source: "驱动之家", title: "星河平台推荐官 可领1920核时", publishedAt: "2026-12-25T06:00:00Z" },
  ].map((item) => ({ ...item, type: "offer" }));
  const { featured, latest } = buildFeaturedItems(items);
  assert.deepEqual(featured.map((i) => i.id), ["other", "tokens", "first"]);
  assert.deepEqual(latest.map((i) => i.id), ["other", "tokens", "first"]);
  assert.deepEqual(buildFeaturedItems(items, 1).featured.map((i) => i.id), ["other"]);
});

test("event ties use higher score then smaller id, independent of discovery order", () => {
  const items = [
    { id: "a", score: 10, title: "NovaMind 免费领取 Tokens" },
    { id: "c", score: 20, title: "Novamind 活动送Token", firstSeenAt: "2026-12-26T00:00:00Z" },
    { id: "b", score: 20, title: "novamind 新用户注册送词元" },
  ].map((item) => ({ ...item, type: "offer", publishedAt: "2026-12-25T00:00:00Z" }));
  for (const order of [items, items.toReversed()]) {
    assert.deepEqual(buildFeaturedItems(order).featured.map((i) => i.id), ["b"]);
  }
});

test("dated originals beat undated reports and matching curated backfills", () => {
  const items = [
    { id: "unknown", type: "offer", title: "小浣熊送Token", score: 100 },
    { id: "original", type: "community", title: "小浣熊Token免费领取", publishedAt: "2026-12-24T00:00:00Z" },
    { id: "curated", type: "offer", title: "小浣熊免费领词元", curated: true },
    { id: "backfill", type: "offer", title: "小浣熊赠送会员", curated: true },
  ];
  assert.deepEqual(buildFeaturedItems(items).featured.map((i) => i.id), ["original", "backfill"]);
});

test("titles without a clear subject or benefit still use near-duplicate matching only", () => {
  const items = [
    { id: "a", title: "新用户免费领取100万Token" },
    { id: "b", title: "新用户免费领取100万Token！" },
    { id: "c", title: "送Token" },
    { id: "d", title: "星河平台抽奖" },
    { id: "e", title: "星河平台试用" },
  ].map((item) => ({ ...item, type: "offer" }));
  assert.deepEqual(buildFeaturedItems(items).featured.map((i) => i.id), ["a", "c", "d", "e"]);
});

test("isOfferLike rejects security commentary, library aggregators, and rhetorical clickbait", () => {
  assert.equal(isOfferLike("Free AI Credits are Becoming an Automated ATM for Cyberattacks", "HackerNoon"), false);
  assert.equal(isOfferLike("‘The most powerful models sit behind subscriptions many young people can’t afford’: Ex-Meta exec Clara Shih gives Gen Z jobseekers free AI credits", "Fortune"), false);
  assert.equal(isOfferLike("Show HN: Freelm – a library that pools free LLM API tiers, with failover", "Hacker News"), false);
  assert.equal(isOfferLike("啥岛的土特产，是免费Token啊？", "腾讯新闻"), false);
  assert.equal(isOfferLike("MyEnhancer – AI photo enhancer with daily free credits", "Hacker News"), true);
  assert.equal(isOfferLike("Free credits for AI tokens, GPUs and Agentic tools", "Hacker News"), true);
});

test("runUpdate writes atomically, preserves firstSeenAt on rerun, and orders featured by time", async (t) => {
  const dataDir = await makeTempDir(t);
  const nowIso = "2026-12-25T04:00:00.000Z"; // 12:00 Shanghai
  const state = {};
  const mockFetch = makeMockFetch(state, nowIso);

  const site1 = await runUpdate({
    dataDir,
    fetchText: mockFetch,
    now: nowIso,
    minHealthySources: 3,
  });
  assert.ok(site1.meta.updatedAt);
  assert.ok(site1.items.length >= 5);
  assert.ok(site1.featured.length >= 3);
  assert.ok(site1.picks.length >= 1, "curated picks should still be present for hero");
  assert.ok(!("lock" in site1));

  const times = site1.featured.map((x) => new Date(x.publishedAt).getTime());
  for (let i = 1; i < times.length; i += 1) assert.ok(times[i - 1] >= times[i]);

  // Second run an hour later with one newly published story and an edited pubDate on an old story.
  const nowIso2 = "2026-12-25T05:00:00.000Z";
  const laterMock = makeMockFetch(state, nowIso2);
  const sampleOld = site1.news[0];
  const rerun = await runUpdate({
    dataDir,
    now: nowIso2,
    minHealthySources: 3,
    fetchText: async (url) => {
      const xml = await laterMock(url);
      if (!xml.includes("<rss")) return xml;
      const injected = [
        `<item><title>${sampleOld.title}</title><link>${sampleOld.url}</link><pubDate>${new Date(nowIso2).toUTCString()}</pubDate></item>`,
        `<item><title>全新平台限时免费领取 500 万 Token</title><link>https://example.com/fresh-deal</link><pubDate>${new Date(nowIso2).toUTCString()}</pubDate></item>`,
      ].join("");
      return xml.replace("</channel>", `${injected}</channel>`);
    },
  });

  const sameOld = rerun.items.find((x) => x.id === sampleOld.id);
  assert.ok(sameOld, "existing item should survive rerun");
  assert.equal(sameOld.publishedAt, sampleOld.publishedAt, "publisher bump must not rewrite original pubDate");
  assert.equal(sameOld.firstSeenAt, sampleOld.firstSeenAt, "firstSeenAt must stay stable across hourly runs");
  assert.equal(rerun.featured[0].url, "https://example.com/fresh-deal", "newly published deal should top #featured");
  assert.notEqual(rerun.meta.updatedAt, site1.meta.updatedAt);
  assert.equal(rerun.meta.nextUpdateAt, "2026-12-25T06:00:00.000Z");

  const onDisk = JSON.parse(await fs.readFile(path.join(dataDir, "site.json"), "utf8"));
  assert.equal(onDisk.meta.updatedAt, rerun.meta.updatedAt);
  const leftovers = (await fs.readdir(dataDir)).filter((f) => f.includes(".tmp"));
  assert.equal(leftovers.length, 0, "atomic write must leave no temp files behind");
});

test("runUpdate refuses to overwrite previous good data when too few sources are healthy", async (t) => {
  const dataDir = await makeTempDir(t);
  const nowIso = "2026-12-25T04:00:00.000Z";
  const good = await runUpdate({
    dataDir,
    now: nowIso,
    minHealthySources: 3,
    fetchText: makeMockFetch({}, nowIso),
  });
  await assert.rejects(
    runUpdate({
      dataDir,
      now: "2026-12-25T05:00:00.000Z",
      minHealthySources: 3,
      fetchText: makeMockFetch({ failAll: true }, nowIso),
    }),
    /健康数据源过少/,
  );
  const after = JSON.parse(await fs.readFile(path.join(dataDir, "site.json"), "utf8"));
  assert.equal(after.meta.updatedAt, good.meta.updatedAt, "previous snapshot must be untouched");
  assert.equal(after.items.length, good.items.length);
  const lockExists = await fs.stat(path.join(dataDir, "update.lock")).then(() => true, () => false);
  assert.equal(lockExists, false, "lock must be released even when update fails");
});

test("isCommunityFreebieLead keeps real AI freebies and rejects forum noise", () => {
  const good = [
    "【OpenLux】12/25｜客户端GPT-4o 免费用，留 ID 送 3.5 元体验额度",
    "GPT活动免费领Team：Business标准席位首月$0",
    "赠送2周grok bot",
    "Claude 新用户注册送 100 万 token 额度",
    "grok 免费使用两周",
    "geeksforgeeks的gpt一个月优惠码",
    "超算平台注册送 1000 核时",
    "超算平台注册送1000核时",
  ];
  for (const title of good) {
    assert.equal(isCommunityFreebieLead(title, "AI GPT Claude token"), true, title);
    assert.equal(
      isCommunityFreebieLead(title, "AI GPT Claude token"),
      true,
      `no-extra-text must not be required: ${title}`,
    );
    assert.equal(isCommunityFreebieLead(title, ""), true, `title-only AI context: ${title}`);
  }

  const noise = [
    // 帮助/提问
    "求一个能用的 Claude 中转，有没有大哥分享一下？",
    "grok bot14天试用过不了的可以试试去grok订阅更容易通过",
    "gpt team plus 0元试用的心得",
    // 吐槽/个人状态
    "Grok bot白嫖订阅掉了",
    "今天 gpt 没有重置，我不中了，剩余 1%的额度",
    "Gemini 额度刷新竟然没改周重置时间，真香！",
    // 非 AI 羊毛
    "EPIC 喜+1：免费领取《星之海》！",
    "肯德基疯狂星期四免费领汉堡",
    "Gear浏览器Pro高级版免费1年，兑换码先到先得【无aff】",
    // 免费加速不是送额度（且没有给会员/额度）
    "官方活动GPT 1.5倍免费加速",
    // 没重置找人白嫖：非确定性可领福利
    "今天 GPT 没有重置 但是可以白嫖一个月 team 有条件的可以试试看",
    // 工具自荐（非额度/会员羊毛，留在实时最新列表即可）
    "年度 AI 搭子：纯本地生成你的 2026 AI 年度回忆（开源免费 / 零上传）",
    "做了一个免费免登录的 GEO（AI 搜索可读性）在线检测工作台，顺带开源了本地 CLI / MCP 工具箱",
    // 版块落地页
    "使用 福利羊毛 标记的话题 - LINUX DO",
  ];
  for (const title of noise) {
    assert.equal(
      isCommunityFreebieLead(title, "AI额度 AI额度 token 我建了个频道每天汇总免费福利 AI GPT"),
      false,
      title,
    );
  }
});

test("htmlToText strips Google News double-escaped <a>/<font> markup", () => {
  const encoded =
    '&lt;a href="https://news.google.com/rss/articles/abc?oc=5" target="_blank"&gt;官方活动GPT 免费领&lt;/a&gt;&amp;nbsp;&amp;nbsp;&lt;font color="#6f6f6f"&gt;NodeSeek&lt;/font&gt;';
  const text = htmlToText(encoded);
  assert.ok(!text.includes("<a"), `unexpected markup: ${text}`);
  assert.ok(text.includes("官方活动GPT 免费领"));
  assert.ok(text.includes("NodeSeek"));
  assert.equal(htmlToText("<div>Plain text</div>"), "Plain text");
});

test("cleanCommunityTitle strips source suffixes and board labels", () => {
  assert.equal(
    cleanCommunityTitle("GPT 免费领 1000 次额度 - 福利羊毛 - LINUX DO - LINUX DO", "LINUX DO"),
    "GPT 免费领 1000 次额度",
  );
  assert.equal(
    cleanCommunityTitle("注册送 5 刀 API 额度 - nodeseek", "NodeSeek"),
    "注册送 5 刀 API 额度",
  );
});

test("inferBenefitValue extracts concrete freebie amounts for cards", () => {
  assert.equal(inferBenefitValue("Devin AI 免费领取 $200 Cloud Credit"), "$200 额度");
  assert.equal(inferBenefitValue("客户端 GPT-4o 免费用，留 ID 送 3.5 元体验额度"), "送 3.5 元");
  assert.equal(inferBenefitValue("赠送2周grok bot"), "免费 2 周");
  assert.equal(inferBenefitValue("GPT Business 标准席位首月$0"), "首月免费");
});

function relayMarkdown(prefix, count = 6) {
  const rows = Array.from({ length: count }, (_, i) => {
    const n = i + 1;
    return `| [${prefix}${n} 公益站](https://relay-${prefix}-${n}.example.com/reg?aff=abc123) | 正常 | \`relay-${n}.example.com\` | 注册送 $10 额度 | GPT-4o | 2026-12-25 |`;
  });
  return [
    "| 站点 | 状态 | 域名 | 赠额 | 模型 | 更新日期 |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows,
    "",
  ].join("\n");
}

function assertRelayContract(relays) {
  assert.ok(relays.length >= 5, `expected >= 5 relays, got ${relays.length}`);
  const names = new Set();
  for (const relay of relays) {
    assert.equal(relay.risk, "high");
    assert.match(relay.sourceUrl, /^https:\/\/github\.com\//);
    assert.ok(!/[?&](aff|ref|invite|inviteCode)=/i.test(relay.sourceUrl));
    assert.ok(relay.name && relay.claim);
    const key = relay.name.toLowerCase();
    assert.ok(!names.has(key), `duplicate relay name ${relay.name}`);
    names.add(key);
  }
}

test("relayMirrorUrls maps GitHub raw URLs to working mirrors and ignores other URLs", () => {
  const mirrors = relayMirrorUrls("https://raw.githubusercontent.com/jliushi/ai-relay/main/README.md");
  assert.deepEqual(mirrors, [
    "https://cdn.jsdelivr.net/gh/jliushi/ai-relay@main/README.md",
    "https://gh-proxy.com/https://raw.githubusercontent.com/jliushi/ai-relay/main/README.md",
  ]);
  assert.deepEqual(relayMirrorUrls("https://example.com/feed.xml"), []);
  assert.deepEqual(relayMirrorUrls(""), []);
});

test("runUpdate falls back to relay mirrors when raw.githubusercontent.com returns 503 or bad table", async (t) => {
  for (const rawMode of ["throw503", "badTable"]) {
    const dataDir = await makeTempDir(t);
    const nowIso = "2026-12-25T04:00:00.000Z";
    const baseMock = makeMockFetch({}, nowIso);
    const mirrorHits = [];
    const site = await runUpdate({
      dataDir,
      now: nowIso,
      minHealthySources: 3,
      fetchText: async (url, options) => {
        const host = new URL(url).hostname;
        if (host === "raw.githubusercontent.com") {
          if (rawMode === "throw503") throw new Error("HTTP 503");
          return "<html>503 Service Unavailable</html>";
        }
        if (host === "cdn.jsdelivr.net" || host === "gh-proxy.com") {
          mirrorHits.push(url);
          return url.includes("jliushi")
            ? relayMarkdown("甲", 4)
            : relayMarkdown("乙", 6);
        }
        return baseMock(url, options);
      },
    });
    assert.ok(mirrorHits.some((u) => u.startsWith("https://cdn.jsdelivr.net/")), "mirror was queried");
    assertRelayContract(site.relays);
    assert.equal(site.meta.stats.relays, site.relays.length);
  }
});

test("runUpdate backfills relays from previous snapshot when raw and mirrors all fail with 503", async (t) => {
  const dataDir = await makeTempDir(t);
  const nowIso = "2026-12-25T04:00:00.000Z";
  const seedRelays = Array.from({ length: 7 }, (_, i) => ({
    id: `relay-prev-${i + 1}`,
    name: `历史公益站${i + 1}`,
    claim: `注册送 $${10 + i} 额度`,
    source: "AI 公益站清单",
    sourceUrl: "https://github.com/jliushi/ai-relay",
    risk: "high",
    url: `https://prev-relay-${i + 1}.example.com`,
  }));
  // Seed a pre-existing data/site.json (previous good snapshot).
  const first = await runUpdate({
    dataDir,
    now: nowIso,
    minHealthySources: 3,
    fetchText: makeMockFetch({}, nowIso),
  });
  assert.equal(first.relays.length, 0);
  const seeded = { ...first, relays: seedRelays };
  await fs.writeFile(path.join(dataDir, "site.json"), JSON.stringify(seeded), "utf8");

  const laterIso = "2026-12-25T05:00:00.000Z";
  const laterBase = makeMockFetch({}, laterIso);
  const site = await runUpdate({
    dataDir,
    now: laterIso,
    minHealthySources: 3,
    fetchText: async (url, options) => {
      const host = new URL(url).hostname;
      if (
        host === "raw.githubusercontent.com" ||
        host === "cdn.jsdelivr.net" ||
        host === "gh-proxy.com"
      ) {
        throw new Error("HTTP 503");
      }
      return laterBase(url, options);
    },
  });
  assert.equal(site.meta.updatedAt, laterIso, "update still succeeds and refreshes timestamp");
  assertRelayContract(site.relays);
  assert.deepEqual(
    site.relays.map((r) => r.name),
    seedRelays.map((r) => r.name),
    "previous relay entries keep their fields and order",
  );
});

test("runUpdate merges partial live relays with previous snapshot without duplicates", async (t) => {
  const dataDir = await makeTempDir(t);
  const nowIso = "2026-12-25T04:00:00.000Z";
  const first = await runUpdate({
    dataDir,
    now: nowIso,
    minHealthySources: 3,
    fetchText: makeMockFetch({}, nowIso),
  });
  const seedRelays = Array.from({ length: 6 }, (_, i) => ({
    id: `relay-prev-${i + 1}`,
    name: i === 0 ? "重叠站点 (备用)" : `历史站点${i + 1}`,
    claim: "注册送 $20 额度",
    source: "AI 公益站清单",
    sourceUrl: "https://github.com/jliushi/ai-relay",
    risk: "high",
  }));
  await fs.writeFile(
    path.join(dataDir, "site.json"),
    JSON.stringify({ ...first, relays: seedRelays }),
    "utf8",
  );

  const laterIso = "2026-12-25T05:00:00.000Z";
  const laterBase = makeMockFetch({}, laterIso);
  const site = await runUpdate({
    dataDir,
    now: laterIso,
    minHealthySources: 3,
    fetchText: async (url, options) => {
      const u = new URL(url);
      if (u.hostname === "raw.githubusercontent.com" && u.pathname.includes("panxunying")) {
        // Live source yields 2 items; "重叠站点" normalizes to the same key as snapshot item 0.
        return [
          "| 站点 | 状态 | 域名 | 赠额 | 模型 | 更新日期 |",
          "| --- | --- | --- | --- | --- | --- |",
          "| [重叠站点](https://live-dup.example.com) | 正常 | `live-dup.example.com` | 送 $5 额度 | GPT-4o | 2026-12-25 |",
          "| [新发现甲站](https://live-new.example.com) | 正常 | `live-new.example.com` | 送 $8 额度 | GPT-4o | 2026-12-25 |",
          "",
        ].join("\n");
      }
      if (
        u.hostname === "raw.githubusercontent.com" ||
        u.hostname === "cdn.jsdelivr.net" ||
        u.hostname === "gh-proxy.com"
      ) {
        throw new Error("HTTP 503");
      }
      return laterBase(url, options);
    },
  });
  assertRelayContract(site.relays);
  assert.deepEqual(site.relays.slice(0, 2).map((r) => r.name), ["重叠站点", "新发现甲站"], "live items are kept first");
  assert.equal(site.relays.filter((r) => r.name.startsWith("重叠站点")).length, 1, "duplicate normalized name not backfilled");
});

test("direct community feeds keep title-only trial credits and reject non-AI promos", async (t) => {
  const dataDir = await makeTempDir(t);
  const now = "2026-12-30T04:00:00.000Z";
  const base = makeMockFetch({}, now);
  const fetchText = async (url) => {
    if (url.includes("/api/topics/latest")) {
      return JSON.stringify([{ id: 1, title: "小浣熊新用户注册送体验金", created: Date.parse(now) }]);
    }
    if (url.includes("nodeseek.com/rss")) {
      return rssXml([
        { title: "星河平台免费领取额度", link: "https://example.com/quota", publishedAt: now },
        { title: "幕连投屏免费领取会员", link: "https://example.com/ad", publishedAt: now },
      ]);
    }
    return base(url);
  };
  const site = await runUpdate({ dataDir, now, minHealthySources: 3, fetchText });
  assert.ok(site.featured.some((item) => item.title === "小浣熊新用户注册送体验金"));
  assert.ok(site.featured.some((item) => item.title === "星河平台免费领取额度"));
  assert.ok(!site.items.some((item) => item.url === "https://example.com/ad"));
});

test("runUpdate discovers new-platform freebies via generic Baidu/Bing queries", async (t) => {
  const dataDir = await makeTempDir(t);
  const nowIso = "2026-12-30T04:00:00.000Z";
  const nowMs = new Date(nowIso).getTime();
  const base = makeMockFetch({}, nowIso);
  const fetchText = async (url) => {
    const u = new URL(url);
    if (u.hostname === "www.baidu.com") {
      return `<html><body>
        <div class="result"><h3><a href="https://example.com/new-platform">星流平台 注册送 1000 万 token 额度</a></h3><div>1分钟前 新平台注册即送1000万token</div></div>
        <div class="result"><h3><a href="https://example.com/old">大模型 API 免费 token 盘点</a></h3><div>2026年3月25日 旧文章</div></div>
      </body></html>`;
    }
    if (u.hostname === "www.bing.com") {
      return rssXml([
        {
          title: "Novamind 新用户免费领取一千万 token",
          link: "https://x.com/novamind/status/1",
          description: "free API credits",
          publishedAt: new Date(nowMs - 3_600_000).toISOString(),
        },
      ]);
    }
    return base(url);
  };
  const site = await runUpdate({ dataDir, now: nowIso, minHealthySources: 3, fetchText });
  const discovered = site.items.find((i) => i.title.includes("星流平台"));
  assert.ok(discovered, "Baidu generic discovery should surface a brand-new platform");
  assert.equal(discovered.sourceDetail, "百度搜索");
  assert.ok(site.featured.some((i) => i.title.includes("星流平台")));
  const xItem = site.items.find((i) => i.title.includes("Novamind"));
  assert.ok(xItem, "Bing x.com community result should be captured");
  assert.equal(xItem.type, "community");
  assert.equal(xItem.sourceDetail, "X · Bing 搜索");
  assert.ok(!site.items.some((i) => i.url === "https://example.com/old"), "stale Baidu result must be filtered");
});
