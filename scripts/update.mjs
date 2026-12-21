import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import * as cheerio from "cheerio";
import { XMLParser } from "fast-xml-parser";
import {
  SITE,
  newsSources,
  newsSearchQueries,
  hackerNewsQueries,
  communitySources,
  relaySources,
  AI_KEYWORDS,
  DEAL_KEYWORDS,
  STRONG_DEAL_KEYWORDS,
  COMMUNITY_KEYWORDS,
  COMMUNITY_STRONG_KEYWORDS,
  CATEGORY_LABELS,
} from "../config/sources.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA_DIR = path.join(ROOT, "data");
const CONTENT_DIR = path.join(ROOT, "content");
const NOW = new Date();
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/131.0 Safari/537.36 AIWoolDaily/1.0";

function normalizeSourceName(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/.*$/, "")
    .trim();
}

const LOW_SIGNAL_SOURCES = new Set(
  [
    "CSDN",
    "Baidu AI Cloud",
    "百度智能云",
    "手机新浪网",
    "80aj.com",
    "zgeo.net",
    "腾讯云",
    "阿里云开发者社区",
    "博客园",
    "掘金",
    "知乎",
    "Fello AI",
    "GamsGo",
    "itsdw.cn",
  ].map(normalizeSourceName),
);

const EXPLAINER_PATTERN =
  /(到底是什么|是什么|全解析|盘点|指南|教程|攻略|如何|怎么|为什么|一文|拆解|生命周期|报错|排查|安全指南|应用实践|全场景|全指南|使用建议|概念|获取方式|全流程解析|全攻略|深度解析|选型|甄别)/;

const OFFER_EXCLUDE_PATTERN =
  /(到头了|好日子|时代|为何|为什么|如何|怎么|盘点|指南|教程|攻略|全解析|全攻略|全场景|全指南|使用建议|概念|获取方式|深度解析|选型|甄别|报告|分析|评论|时评|观察|背后|意味着|影响|判刑|监控|网站|日报|第\s*\d+\s*期|收费细则|限额|收紧|免费端|别人家|多香|值不值|能干什么|开始|结束|退场|洗牌|真相|揭秘|横评|对比|排行|排行榜|一览|汇总|合集|大全|手册|FAQ|问答|解读|拆解|生命周期|报错|排查|安全指南|应用实践|发布|推出|上线|开源|融资|财报|收购|合作|签约|大会|峰会|论坛|演讲|访谈|专访|托底|高校|大学|学校|教育|every|guide|list|roundup|review|comparison|explained)/i;

const OFFER_TITLE_PATTERNS = [
  /免费领取/,
  /注册送/,
  /可领/,
  /限时免费/,
  /免费开放/,
  /免费体验/,
  /免费额度/,
  /免费使用/,
  /免费送/,
  /免费发\s*(?:token|词元)/i,
  /免费.*(?:token|tokens?|积分|额度|天|个月|年)/i,
  /赠送/,
  /学生优惠/,
  /学生认证/,
  /新用户/,
  /体验金/,
  /代金券/,
  /优惠券/,
  /free\s+(?:credits?|tier|trial|api|tokens?|plan|for students?)/i,
  /student\s+(?:offer|discount|plan|free)/i,
  /giveaway|bonus|coupon|discount/i,
];

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  cdataPropName: "#cdata",
  trimValues: true,
  parseTagValue: false,
  processEntities: false,
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasKeyword(text, keyword) {
  const haystack = String(text || "").toLowerCase();
  const needle = String(keyword || "").toLowerCase();
  if (!needle) return false;
  if (/^[a-z0-9 .+#-]+$/i.test(needle)) {
    return new RegExp(
      `(^|[^a-z0-9])${escapeRegExp(needle)}([^a-z0-9]|$)`,
      "i",
    ).test(haystack);
  }
  return haystack.includes(needle);
}

function matchesAny(text, keywords) {
  return keywords.some((keyword) => hasKeyword(text, keyword));
}

function htmlToText(html) {
  if (!html) return "";
  const safe = String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ");
  return cheerio.load(`<div>${safe}</div>`)("div")
    .first()
    .text()
    .replace(/\s+/g, " ")
    .trim();
}

function textOf(value) {
  if (value == null) return "";
  if (typeof value === "string" || typeof value === "number") {
    return String(value);
  }
  if (Array.isArray(value)) return value.map(textOf).filter(Boolean).join(" ");
  if (typeof value === "object") {
    if (value["#cdata"] != null) return textOf(value["#cdata"]);
    if (value["#text"] != null) return textOf(value["#text"]);
    if (value._ != null) return textOf(value._);
  }
  return "";
}

function cleanTitle(value) {
  return htmlToText(textOf(value)).replace(/\s+/g, " ").trim();
}

function stripReferral(url) {
  if (!url) return url;
  try {
    const parsed = new URL(url);
    for (const key of [...parsed.searchParams.keys()]) {
      if (/^(aff|ref|invite|inviteCode|inviter|code|spm|from|share|referrer)$/i.test(key)) {
        parsed.searchParams.delete(key);
      }
    }
    return parsed.toString();
  } catch {
    return url;
  }
}

function extractLink(value) {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    for (const entry of value) {
      const link = extractLink(entry);
      if (link) return link;
    }
    return "";
  }
  if (typeof value === "object") {
    return value["@_href"] || value["@_url"] || value["#text"] || value["#cdata"] || "";
  }
  return "";
}

function toIsoDate(value) {
  if (value == null || value === "") return null;
  if (typeof value === "number") {
    const millis = value > 10_000_000_000 ? value : value * 1000;
    const date = new Date(millis);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  const date = new Date(String(value).trim());
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function isRecent(iso, days) {
  if (!iso) return false;
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) return false;
  const now = NOW.getTime();
  return time <= now + 2 * 86400 * 1000 && now - time <= days * 86400 * 1000;
}

function normalizeTitle(title) {
  return String(title || "")
    .toLowerCase()
    .replace(/[（(].*?[)）]/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isOfferLike(title, sourceDetail) {
  if (LOW_SIGNAL_SOURCES.has(normalizeSourceName(sourceDetail))) return false;
  if (EXPLAINER_PATTERN.test(title)) return false;
  if (OFFER_EXCLUDE_PATTERN.test(title)) return false;
  return OFFER_TITLE_PATTERNS.some((pattern) => pattern.test(title));
}

function makeId(prefix, value) {
  return `${prefix}-${crypto
    .createHash("sha1")
    .update(String(value))
    .digest("hex")
    .slice(0, 12)}`;
}

function truncate(text, max = 220) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  if (value.length <= max) return value;
  return `${value.slice(0, max - 1).trim()}…`;
}

async function fetchText(url, { timeout = 22000, headers = {} } = {}) {
  let lastError;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(url, {
        redirect: "follow",
        signal: controller.signal,
        headers: {
          "user-agent": UA,
          accept: "application/rss+xml, application/atom+xml, application/json, text/html, text/plain, */*",
          "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
          ...headers,
        },
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      return await response.text();
    } catch (error) {
      lastError = error;
      if (attempt === 0) await sleep(900);
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}

function parseFeed(xml) {
  const parsed = xmlParser.parse(xml);
  const rssItems = parsed?.rss?.channel?.item;
  const atomItems = parsed?.feed?.entry;
  const rdfItems = parsed?.["rdf:RDF"]?.item;
  const rawItems = rssItems || atomItems || rdfItems || [];
  const items = Array.isArray(rawItems) ? rawItems : [rawItems];

  return items
    .map((item) => {
      const title = cleanTitle(item?.title);
      const link = extractLink(item?.link);
      const description = htmlToText(
        textOf(
          item?.description ||
            item?.summary ||
            item?.["content:encoded"] ||
            item?.content,
        ),
      );
      const publishedAt = toIsoDate(
        item?.pubDate ||
          item?.published ||
          item?.updated ||
          item?.["dc:date"] ||
          item?.date,
      );
      const sourceName = htmlToText(textOf(item?.source));
      return {
        title,
        link,
        description,
        publishedAt,
        sourceName,
      };
    })
    .filter((item) => item.title && item.link);
}

function inferCategory(text, fallback = "industry") {
  const value = String(text || "");
  if (/student|学生|校园|university|college|school/i.test(value)) return "student";
  if (/免费|free|credit|额度|token|trial|试用|赠送|coupon|优惠/i.test(value)) return "free_quota";
  if (/release|launch|发布|上线|开源|模型|model/i.test(value)) return "model";
  if (/research|paper|研究|论文|benchmark|评测/i.test(value)) return "research";
  if (/policy|regulation|监管|法案|law|safety|安全/i.test(value)) return "policy";
  if (/tool|工具|app|应用|plugin|插件/i.test(value)) return "tool";
  return fallback;
}

function sourceTypeFor(source) {
  if (source?.sourceType) return source.sourceType;
  if (source?.type === "community") return "community";
  if (source?.official === false) return "media";
  return "official";
}

function inferRegion(text, fallback = "global") {
  if (/中国|国内|大陆|阿里|腾讯|百度|智谱|讯飞|魔搭|小米|华为|字节|火山|复旦|清华|北大|高校/i.test(text)) {
    return "cn";
  }
  return fallback;
}

function makeAutoItem({
  raw,
  source,
  type,
  category,
  region,
  deal,
  community = false,
  sourceType,
  sourceDetail,
  score = 45,
}) {
  const title = raw.title;
  const summary = truncate(raw.description || raw.summary || title);
  const publishedAt = raw.publishedAt || NOW.toISOString();
  const combined = `${title} ${summary}`;
  const resolvedType = type || (community ? "community" : deal ? "offer" : "news");
  const resolvedCategory =
    category ||
    (community
      ? "community"
      : resolvedType === "offer"
        ? inferCategory(combined, "free_quota")
        : inferCategory(combined, "industry"));
  const resolvedSourceType =
    sourceType || (community ? "community" : source?.sourceType || "media");
  const url = stripReferral(raw.link);
  return {
    id: makeId(resolvedType, `${title}|${url}`),
    type: resolvedType,
    category: resolvedCategory,
    categoryLabel: CATEGORY_LABELS[resolvedCategory] || "资讯",
    title,
    summary,
    value: null,
    valueNote: resolvedType === "offer" ? "自动发现 · 待核实" : null,
    region: region || inferRegion(combined, "global"),
    tags: community
      ? ["社区线索", "第三方"]
      : resolvedType === "offer"
        ? ["自动发现", "待核实"]
        : [],
    eligibility: [],
    deadline: null,
    url,
    officialUrl: null,
    source: sourceDetail || source?.name || "未知来源",
    sourceName: source?.name || "未知来源",
    sourceDetail: sourceDetail || null,
    sourceType: resolvedSourceType,
    verified: resolvedSourceType === "official" ? true : false,
    verifiedAt: null,
    featured: null,
    risk: community ? "high" : resolvedSourceType === "official" ? "low" : "medium",
    score,
    steps: [],
    warning: community
      ? "社区线索，非官方来源；第三方中转站可能跑路或看到你的请求内容，勿大额充值、勿发送敏感数据。"
      : resolvedType === "offer"
        ? "自动抓取的优惠线索，领取前请以官方页面为准。"
        : null,
    publishedAt,
    discoveredAt: NOW.toISOString(),
    curated: false,
  };
}

async function collectRssSource(source) {
  const xml = await fetchText(source.url);
  const rawItems = parseFeed(xml);
  const items = [];
  for (const raw of rawItems) {
    const combined = `${raw.title} ${raw.description}`;
    if (source.filterAi && !matchesAny(raw.title, AI_KEYWORDS)) continue;
    if (!isRecent(raw.publishedAt, 75)) continue;
    items.push(
      makeAutoItem({
        raw,
        source,
        type: "news",
        category: null,
        region: source.region || "global",
        deal: false,
        sourceType: source.sourceType || "media",
        score: 42,
      }),
    );
    if (items.length >= (source.maxItems || 8)) break;
  }
  return items;
}

async function collectGoogleNews(query) {
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(
    query.q,
  )}&hl=${query.hl}&gl=${query.gl}&ceid=${query.ceid}`;
  const xml = await fetchText(url);
  const rawItems = parseFeed(xml);
  const items = [];
  for (const raw of rawItems) {
    const combined = `${raw.title} ${raw.description}`;
    if (!isRecent(raw.publishedAt, 90)) continue;
    const titleWithoutSource = raw.sourceName && raw.title.endsWith(` - ${raw.sourceName}`)
      ? raw.title.slice(0, -` - ${raw.sourceName}`.length)
      : raw.title;
    const sourceName = raw.sourceName || "Google News";
    if (LOW_SIGNAL_SOURCES.has(normalizeSourceName(sourceName))) continue;
    const titleDeal = matchesAny(titleWithoutSource, STRONG_DEAL_KEYWORDS);
    const titleCommunity = matchesAny(titleWithoutSource, COMMUNITY_STRONG_KEYWORDS);
    if (query.deal && !query.community && !titleDeal) continue;
    if (query.community && !titleCommunity) continue;
    const isCommunity = Boolean(query.community);
    const offerLike = isOfferLike(titleWithoutSource, sourceName);
    const item = makeAutoItem({
      raw: { ...raw, title: titleWithoutSource },
      source: { name: "Google News", sourceType: "media" },
      type: isCommunity ? "community" : query.deal && offerLike ? "offer" : "news",
      category: query.category || null,
      region: query.region || "global",
      deal: Boolean(query.deal),
      community: isCommunity,
      sourceType: isCommunity ? "community" : "media",
      sourceDetail: raw.sourceName || "Google News",
      score: isCommunity ? 38 : query.deal ? 50 : 40,
    });
    items.push(item);
    if (items.length >= 10) break;
  }
  return items;
}

async function collectHackerNews(query) {
  const url = `https://hn.algolia.com/api/v1/search_by_date?query=${encodeURIComponent(
    query.q,
  )}&tags=story&hitsPerPage=20`;
  const json = JSON.parse(await fetchText(url));
  const hits = Array.isArray(json?.hits) ? json.hits : [];
  const items = [];
  for (const hit of hits) {
    const title = cleanTitle(hit.title);
    const link =
      hit.url || `https://news.ycombinator.com/item?id=${encodeURIComponent(hit.objectID || "")}`;
    if (!title || !link) continue;
    const publishedAt = toIsoDate(hit.created_at);
    if (!isRecent(publishedAt, 120)) continue;
    const description = htmlToText(hit.story_text || "");
    const combined = `${title} ${description}`;
    if (!isOfferLike(title, "Hacker News")) continue;
    items.push(
      makeAutoItem({
        raw: {
          title,
          link,
          description,
          publishedAt,
          sourceName: "Hacker News",
        },
        source: { name: "Hacker News", sourceType: "media" },
        type: "news",
        category: query.category || null,
        region: query.region || "global",
        deal: false,
        sourceType: "media",
        sourceDetail: "Hacker News",
        score: 40,
      }),
    );
    if (items.length >= 6) break;
  }
  return items;
}

async function collectCommunitySource(source) {
  if (source.type === "json-v2ex") {
    const json = JSON.parse(await fetchText(source.url));
    const topics = Array.isArray(json) ? json : [];
    const items = [];
    for (const topic of topics) {
      const title = cleanTitle(topic?.title);
      const description = htmlToText(topic?.content || "");
      const combined = `${title} ${description}`;
      const publishedAt = toIsoDate(topic?.created);
      if (!title || !isRecent(publishedAt, 45)) continue;
      if (!matchesAny(title, COMMUNITY_STRONG_KEYWORDS)) continue;
      if (!matchesAny(combined, AI_KEYWORDS) && !/api|token|gpt|claude|gemini|deepseek/i.test(combined)) {
        continue;
      }
      items.push(
        makeAutoItem({
          raw: {
            title,
            link: topic.url || `https://www.v2ex.com/t/${topic.id}`,
            description,
            publishedAt,
            sourceName: "V2EX",
          },
          source: { ...source, sourceType: "community" },
          type: "community",
          category: "community",
          region: "cn",
          deal: true,
          community: true,
          sourceType: "community",
          sourceDetail: `V2EX · ${topic?.node?.title || "社区"}`,
          score: 36,
        }),
      );
      if (items.length >= (source.maxItems || 20)) break;
    }
    return items;
  }

  const xml = await fetchText(source.url);
  const rawItems = parseFeed(xml);
  const items = [];
  for (const raw of rawItems) {
    const combined = `${raw.title} ${raw.description}`;
    if (!isRecent(raw.publishedAt, 45)) continue;
    if (!matchesAny(raw.title, COMMUNITY_STRONG_KEYWORDS)) continue;
    if (!matchesAny(combined, AI_KEYWORDS) && !/api|token|gpt|claude|gemini|deepseek/i.test(combined)) {
      continue;
    }
    items.push(
      makeAutoItem({
        raw,
        source: { ...source, sourceType: "community" },
        type: "community",
        category: "community",
        region: source.region || "cn",
        deal: true,
        community: true,
        sourceType: "community",
        sourceDetail: source.name,
        score: 36,
      }),
    );
    if (items.length >= (source.maxItems || 20)) break;
  }
  return items;
}

function parseMarkdownTable(markdown) {
  const lines = String(markdown || "").split(/\r?\n/);
  const tables = [];
  let current = null;
  for (const line of lines) {
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const cells = line
        .trim()
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((cell) => cell.trim());
      if (!current) {
        current = { header: cells, rows: [] };
        tables.push(current);
      } else if (cells.every((cell) => /^:?-{2,}:?$/.test(cell.replace(/\s/g, "")))) {
        continue;
      } else {
        current.rows.push(cells);
      }
    } else if (current) {
      current = null;
    }
  }
  return tables;
}

function parseMarkdownLink(cell) {
  const match = String(cell || "").match(/\[([^\]]+)\]\(([^)]+)\)/);
  if (!match) return { text: String(cell || "").replace(/\*\*/g, "").trim(), url: "" };
  return { text: match[1].replace(/\*\*/g, "").trim(), url: match[2].trim() };
}

function columnIndex(header, names) {
  for (const name of names) {
    const index = header.findIndex((cell) => cell.includes(name));
    if (index >= 0) return index;
  }
  return -1;
}

async function collectRelays(source) {
  const markdown = await fetchText(source.url);
  const tables = parseMarkdownTable(markdown);
  const relays = [];
  for (const table of tables) {
    const nameIndex = columnIndex(table.header, ["站点", "名称"]);
    const statusIndex = columnIndex(table.header, ["状态"]);
    const domainIndex = columnIndex(table.header, ["域名"]);
    const claimIndex = columnIndex(table.header, ["赠额", "首日可得", "额度"]);
    const modelsIndex = columnIndex(table.header, ["模型"]);
    const registerIndex = columnIndex(table.header, ["注册"]);
    const noteIndex = columnIndex(table.header, ["备注", "说明"]);
    const updatedIndex = columnIndex(table.header, ["更新日期", "更新"]);
    if (nameIndex < 0 || claimIndex < 0) continue;
    for (const row of table.rows) {
      if (row.length <= nameIndex) continue;
      const link = parseMarkdownLink(row[nameIndex]);
      const registerLink = registerIndex >= 0 ? parseMarkdownLink(row[registerIndex]) : { url: "" };
      const name = link.text.replace(/公益站|API|注册/g, "").trim();
      if (!name || /^站点$/.test(name)) continue;
      const url = stripReferral(link.url || registerLink.url);
      let domain = "";
      try {
        domain = url ? new URL(url).hostname : "";
      } catch {
        domain = domainIndex >= 0 ? row[domainIndex] || "" : "";
      }
      const cleanCell = (value) =>
        htmlToText(String(value || "").replace(/<br\s*\/?>/gi, " · "))
          .replace(/\*\*/g, "")
          .replace(/(?:invite|aff|ref|inviteCode|referrer)=[A-Za-z0-9_-]+/gi, "邀请码")
          .trim();
      const status = cleanCell(statusIndex >= 0 ? row[statusIndex] || "" : "");
      const compositionIndex = columnIndex(table.header, ["额度构成"]);
      const claimParts = [
        row[claimIndex],
        compositionIndex >= 0 ? row[compositionIndex] : null,
      ].filter(Boolean);
      const claim = claimParts.map(cleanCell).join(" · ").replace(/\*\*/g, "").trim();
      const models = cleanCell(modelsIndex >= 0 ? row[modelsIndex] || "" : "");
      const note = cleanCell(noteIndex >= 0 ? row[noteIndex] || "" : "");
      const updated = cleanCell(updatedIndex >= 0 ? row[updatedIndex] || "" : "");
      relays.push({
        id: makeId("relay", `${source.id}|${name}|${domain}`),
        name,
        domain: domain || (domainIndex >= 0 ? row[domainIndex] || "" : ""),
        status: status.replace(/[^\p{L}\p{N}\s/.-]/gu, "").trim() || "未标注",
        claim: truncate(claim, 120),
        models: truncate(models, 120),
        note: truncate(note, 160),
        updatedAt: updated.replace(/\*\*/g, "").trim(),
        source: source.name,
        sourceUrl: source.repoUrl,
        risk: "high",
        verified: false,
        url: url || null,
      });
      if (relays.length >= (source.maxItems || 10)) break;
    }
    if (relays.length >= (source.maxItems || 10)) break;
  }
  return relays;
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;
  async function run() {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      try {
        results[index] = await worker(items[index], index);
      } catch (error) {
        results[index] = { error };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

function nextUpdateAt() {
  const now = new Date();
  const shanghai = new Date(now.getTime() + 8 * 3600 * 1000);
  const year = shanghai.getUTCFullYear();
  const month = shanghai.getUTCMonth();
  const day = shanghai.getUTCDate();
  let target = new Date(Date.UTC(year, month, day, SITE.updateHour - 8, SITE.updateMinute, 0));
  if (target.getTime() <= now.getTime()) {
    target = new Date(target.getTime() + 86400 * 1000);
  }
  return target.toISOString();
}

function formatShanghai(iso) {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  })
    .format(new Date(iso))
    .replace(/\//g, "-");
}

function escapeXml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function buildFeed(items) {
  const link = SITE.pagesUrl;
  const entries = items
    .slice(0, 40)
    .map(
      (item) => `    <item>
      <title>${escapeXml(item.title)}</title>
      <link>${escapeXml(item.url)}</link>
      <guid isPermaLink="true">${escapeXml(item.url)}</guid>
      <pubDate>${new Date(item.publishedAt || NOW).toUTCString()}</pubDate>
      <description>${escapeXml(
        [item.summary, item.value ? `额度：${item.value}` : "", item.deadline ? `截止：${item.deadline}` : ""]
          .filter(Boolean)
          .join(" · "),
      )}</description>
      <category>${escapeXml(item.categoryLabel || item.category || "资讯")}</category>
    </item>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(SITE.name)}</title>
    <link>${escapeXml(link)}</link>
    <description>${escapeXml(SITE.description)}</description>
    <language>zh-CN</language>
    <lastBuildDate>${NOW.toUTCString()}</lastBuildDate>
    <atom:link href="${escapeXml(`${link}feed.xml`)}" rel="self" type="application/rss+xml" />
${entries}
  </channel>
</rss>
`;
}

function buildSitemap() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${escapeXml(SITE.pagesUrl)}</loc>
    <lastmod>${NOW.toISOString().slice(0, 10)}</lastmod>
    <changefreq>daily</changefreq>
    <priority>1.0</priority>
  </url>
  <url>
    <loc>${escapeXml(`${SITE.pagesUrl}feed.xml`)}</loc>
    <lastmod>${NOW.toISOString().slice(0, 10)}</lastmod>
    <changefreq>daily</changefreq>
    <priority>0.6</priority>
  </url>
</urlset>
`;
}

async function main() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const [curatedOffers, curatedCommunity, guides, alerts] = await Promise.all([
    fs.readFile(path.join(CONTENT_DIR, "offers.json"), "utf8").then(JSON.parse),
    fs.readFile(path.join(CONTENT_DIR, "community.json"), "utf8").then(JSON.parse),
    fs.readFile(path.join(CONTENT_DIR, "guides.json"), "utf8").then(JSON.parse),
    fs.readFile(path.join(CONTENT_DIR, "alerts.json"), "utf8").then(JSON.parse),
  ]);

  const sourceRecords = [];
  const autoItems = [];
  const allRelays = [];

  // Official / media feeds
  const feedResults = await mapLimit(newsSources, 6, async (source) => {
    try {
      const items = await collectRssSource(source);
      sourceRecords.push({
        id: source.id,
        name: source.name,
        type: "rss",
        url: source.url,
        region: source.region,
        ok: true,
        count: items.length,
        lastFetchedAt: NOW.toISOString(),
      });
      return items;
    } catch (error) {
      sourceRecords.push({
        id: source.id,
        name: source.name,
        type: "rss",
        url: source.url,
        region: source.region,
        ok: false,
        count: 0,
        error: error.message,
        lastFetchedAt: NOW.toISOString(),
      });
      console.warn(`[feed] ${source.name}: ${error.message}`);
      return [];
    }
  });
  for (const result of feedResults) {
    if (Array.isArray(result)) autoItems.push(...result);
  }

  // Google News search queries
  const searchResults = await mapLimit(newsSearchQueries, 4, async (query) => {
    try {
      const items = await collectGoogleNews(query);
      sourceRecords.push({
        id: query.id,
        name: `Google News · ${query.q}`,
        type: "search",
        url: `https://news.google.com/rss/search?q=${encodeURIComponent(query.q)}`,
        region: query.region,
        ok: true,
        count: items.length,
        lastFetchedAt: NOW.toISOString(),
      });
      return items;
    } catch (error) {
      sourceRecords.push({
        id: query.id,
        name: `Google News · ${query.q}`,
        type: "search",
        url: `https://news.google.com/rss/search?q=${encodeURIComponent(query.q)}`,
        region: query.region,
        ok: false,
        count: 0,
        error: error.message,
        lastFetchedAt: NOW.toISOString(),
      });
      console.warn(`[search] ${query.q}: ${error.message}`);
      return [];
    }
  });
  for (const result of searchResults) {
    if (Array.isArray(result)) autoItems.push(...result);
  }

  // Hacker News
  const hnResults = await mapLimit(hackerNewsQueries, 3, async (query) => {
    try {
      const items = await collectHackerNews(query);
      sourceRecords.push({
        id: query.id,
        name: `Hacker News · ${query.q}`,
        type: "search",
        url: `https://hn.algolia.com/?query=${encodeURIComponent(query.q)}`,
        region: query.region,
        ok: true,
        count: items.length,
        lastFetchedAt: NOW.toISOString(),
      });
      return items;
    } catch (error) {
      sourceRecords.push({
        id: query.id,
        name: `Hacker News · ${query.q}`,
        type: "search",
        url: `https://hn.algolia.com/?query=${encodeURIComponent(query.q)}`,
        region: query.region,
        ok: false,
        count: 0,
        error: error.message,
        lastFetchedAt: NOW.toISOString(),
      });
      console.warn(`[hn] ${query.q}: ${error.message}`);
      return [];
    }
  });
  for (const result of hnResults) {
    if (Array.isArray(result)) autoItems.push(...result);
  }

  // Community sources
  const communityResults = await mapLimit(communitySources, 3, async (source) => {
    try {
      const items = await collectCommunitySource(source);
      sourceRecords.push({
        id: source.id,
        name: source.name,
        type: "community",
        url: source.url,
        region: source.region,
        ok: true,
        count: items.length,
        lastFetchedAt: NOW.toISOString(),
      });
      return items;
    } catch (error) {
      sourceRecords.push({
        id: source.id,
        name: source.name,
        type: "community",
        url: source.url,
        region: source.region,
        ok: false,
        count: 0,
        error: error.message,
        lastFetchedAt: NOW.toISOString(),
      });
      console.warn(`[community] ${source.name}: ${error.message}`);
      return [];
    }
  });
  for (const result of communityResults) {
    if (Array.isArray(result)) autoItems.push(...result);
  }

  // Relay lists
  const relayResults = await mapLimit(relaySources, 2, async (source) => {
    try {
      const relays = await collectRelays(source);
      sourceRecords.push({
        id: source.id,
        name: source.name,
        type: "relay-list",
        url: source.repoUrl,
        region: "global",
        ok: true,
        count: relays.length,
        lastFetchedAt: NOW.toISOString(),
      });
      return relays;
    } catch (error) {
      sourceRecords.push({
        id: source.id,
        name: source.name,
        type: "relay-list",
        url: source.repoUrl,
        region: "global",
        ok: false,
        count: 0,
        error: error.message,
        lastFetchedAt: NOW.toISOString(),
      });
      console.warn(`[relay] ${source.name}: ${error.message}`);
      return [];
    }
  });
  for (const result of relayResults) {
    if (Array.isArray(result)) allRelays.push(...result);
  }

  const todayMidnight = new Date(
    `${formatShanghai(NOW.toISOString()).slice(0, 10)}T00:00:00+08:00`,
  ).toISOString();

  // Curated offers
  const curated = curatedOffers.map((offer, index) => ({
    ...offer,
    id: offer.id || makeId("offer", offer.title),
    type: "offer",
    categoryLabel: CATEGORY_LABELS[offer.category] || "福利",
    sourceName: offer.source,
    sourceDetail: null,
    sourceType: offer.sourceType || "official",
    featured: offer.featured || null,
    risk: offer.risk || "low",
    score: offer.score ?? 60,
    publishedAt: offer.verifiedAt
      ? new Date(`${offer.verifiedAt}T00:00:00+08:00`).toISOString()
      : todayMidnight,
    discoveredAt: NOW.toISOString(),
    curated: true,
  }));

  const curatedCommunityItems = curatedCommunity.map((item, index) => ({
    ...item,
    type: "community",
    categoryLabel: CATEGORY_LABELS.community,
    sourceName: item.source,
    sourceDetail: item.source,
    sourceType: "community",
    featured: null,
    risk: "high",
    score: item.score ?? 38,
    publishedAt: todayMidnight,
    discoveredAt: NOW.toISOString(),
    curated: true,
  }));

  // Deduplicate, prefer curated/higher score
  const combined = [...curated, ...curatedCommunityItems, ...autoItems];
  const byTitle = new Map();
  const byUrl = new Map();
  const deduped = [];
  for (const item of combined.sort((a, b) => (b.score || 0) - (a.score || 0))) {
    const titleKey = normalizeTitle(item.title);
    const urlKey = item.url ? item.url.split("#")[0] : "";
    if (titleKey && byTitle.has(titleKey)) continue;
    if (urlKey && byUrl.has(urlKey)) continue;
    byTitle.set(titleKey, item);
    if (urlKey) byUrl.set(urlKey, item);
    deduped.push(item);
  }

  const offers = deduped.filter((item) => item.type === "offer");
  const news = deduped
    .filter((item) => item.type === "news")
    .sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt));
  const community = deduped
    .filter((item) => item.type === "community")
    .sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt));

  // Keep the page useful, not endless.
  const limitedOffers = [
    ...offers.filter((item) => item.curated),
    ...offers.filter((item) => !item.curated).slice(0, 20),
  ].sort((a, b) => (b.score || 0) - (a.score || 0));
  const limitedNews = news.slice(0, 70);
  const limitedCommunity = community.slice(0, 24);

  // Relays: dedupe by domain/name, cap total.
  const seenRelays = new Set();
  const relays = [];
  for (const relay of allRelays) {
    const key = normalizeTitle(relay.name);
    if (seenRelays.has(key)) continue;
    seenRelays.add(key);
    relays.push(relay);
    if (relays.length >= 20) break;
  }

  const items = [...limitedOffers, ...limitedNews, ...limitedCommunity];
  const expiring = limitedOffers.filter((item) => {
    if (!item.deadline) return false;
    const deadline = new Date(`${item.deadline}T23:59:59+08:00`).getTime();
    return deadline >= NOW.getTime() && deadline - NOW.getTime() <= 14 * 86400 * 1000;
  });

  const stats = {
    total: items.length,
    offers: limitedOffers.length,
    curated: curated.length,
    student: items.filter((item) => item.category === "student").length,
    cn: items.filter((item) => item.region === "cn").length,
    global: items.filter((item) => item.region !== "cn").length,
    community: limitedCommunity.length,
    news: limitedNews.length,
    official: items.filter((item) => item.sourceType === "official").length,
    expiring: expiring.length,
    relays: relays.length,
    sources: sourceRecords.length,
  };

  const shanghaiNow = new Date(NOW.getTime() + 8 * 3600 * 1000);
  const shanghaiToday = Date.UTC(
    shanghaiNow.getUTCFullYear(),
    shanghaiNow.getUTCMonth(),
    shanghaiNow.getUTCDate(),
  );
  const launchDay = Date.UTC(2026, 11, 21);
  const issueNumber = Math.max(1, Math.floor((shanghaiToday - launchDay) / 86400000) + 1);

  const site = {
    meta: {
      siteName: SITE.name,
      englishName: SITE.englishName,
      tagline: SITE.tagline,
      description: SITE.description,
      repoUrl: SITE.repoUrl,
      pagesUrl: SITE.pagesUrl,
      timezone: SITE.timezone,
      generatedAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
      updatedLabel: formatShanghai(NOW.toISOString()),
      nextUpdateAt: nextUpdateAt(),
      nextUpdateLabel: formatShanghai(nextUpdateAt()),
      edition: new Intl.DateTimeFormat("zh-CN", {
        timeZone: "Asia/Shanghai",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      })
        .format(NOW)
        .replace(/\//g, "."),
      weekday: new Intl.DateTimeFormat("zh-CN", {
        timeZone: "Asia/Shanghai",
        weekday: "long",
      }).format(NOW),
      issue: `VOL. ${String(issueNumber).padStart(3, "0")}`,
      stats,
    },
    featured: limitedOffers
      .filter((item) => item.featured)
      .sort((a, b) => a.featured - b.featured)
      .slice(0, 4),
    expiring,
    offers: limitedOffers,
    news: limitedNews,
    community: limitedCommunity,
    items,
    relays,
    sources: sourceRecords,
    guides,
    alerts,
  };

  await Promise.all([
    fs.writeFile(path.join(DATA_DIR, "site.json"), `${JSON.stringify(site, null, 2)}\n`),
    fs.writeFile(
      path.join(DATA_DIR, "site.js"),
      `window.__SITE_DATA__ = ${JSON.stringify(site)};\n`,
    ),
    fs.writeFile(path.join(DATA_DIR, "feed.xml"), buildFeed(items)),
    fs.writeFile(path.join(DATA_DIR, "sitemap.xml"), buildSitemap()),
  ]);

  console.log(
    JSON.stringify(
      {
        updatedAt: site.meta.updatedLabel,
        stats,
        sourcesOk: sourceRecords.filter((source) => source.ok).length,
        sourcesFailed: sourceRecords.filter((source) => !source.ok).length,
        relays: relays.length,
        topPick: site.featured[0]?.title || null,
      },
      null,
      2,
    ),
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
