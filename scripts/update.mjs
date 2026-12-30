import fs from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as cheerio from "cheerio";
import { XMLParser } from "fast-xml-parser";
import {
  SITE,
  newsSources,
  newsSearchQueries,
  discoveryQueries,
  hackerNewsQueries,
  communitySources,
  relaySources,
  AI_KEYWORDS,
  DEAL_KEYWORDS,
  COMMUNITY_KEYWORDS,
  COMMUNITY_STRONG_KEYWORDS,
  CATEGORY_LABELS,
} from "../config/sources.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA_DIR = path.join(ROOT, "data");
const CONTENT_DIR = path.join(ROOT, "content");
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/131.0 Safari/537.36 AIWoolDaily/1.0";

function validIso(value) {
  if (value == null || value === "") return null;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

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
  /(到头了|好日子|时代|为何|为什么|如何|怎么|盘点|指南|教程|攻略|全解析|全攻略|全场景|全指南|使用建议|概念|获取方式|深度解析|选型|甄别|报告|分析|评论|时评|观察|背后|意味着|影响|判刑|监控|网站|日报|第\s*\d+\s*期|收费细则|限额|收紧|免费端|别人家|多香|值不值|能干什么|开始|结束|退场|洗牌|真相|揭秘|横评|对比|排行|排行榜|一览|汇总|合集|大全|手册|FAQ|问答|解读|拆解|生命周期|报错|排查|安全指南|应用实践|发布|推出|上线|开源|融资|财报|收购|合作|签约|大会|峰会|论坛|演讲|访谈|专访|托底|高校|大学|学校|教育|滥用|诈骗|网络犯罪|攻击|ATM|cyberattacks?|becoming\s+an?\b|are\s+becoming|becoming\s+the\b|as\s+the\s+\w+\s+(?:gives?|offers?|hands?|provides?)|gives?\s+.*\s+free\s+ai\s+credits|free\s+ai\s+credits\s+are\s+becoming|the\s+free\s+(?:ai\s+)?(?:tier|credits?)\s+(?:party|party's|is\s+(?:over|ending|dead))|免费.*(?:终结|到头|消失|成为历史)|abused|library|pools?\s+free\s+(?:llm|api)|aggregator|every|guide|list|roundup|review|comparison|explained)/i;

// Vague question-style clickbait headlines ("啥岛的土特产，是免费Token啊？")
// are explainers/commentary rather than actionable offer pages.
const QUESTION_RHETORIC_PATTERN = /(啥|什么|哪[个里]?|为何|凭啥).{0,16}[?？]$|[啊呀呢]啊?[?？]$/;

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
  /免费.*(?:token|tokens?|积分|额度|核时|算力券|天|个月|年)/i,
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

// Specific free-quota / free-token / student-discount benefit phrasing. Generic
// "free software" (e.g. "a free timer app") must not be filed as an AI 羊毛 offer.
const STRICT_DEAL_PATTERN =
  /(?:免费|限免).{0,12}(?:token|tokens|额度|api|算力|算力券|核时|调用|积分|词元|次数|代金券|会员|套餐)|(?:token|tokens|额度|积分|算力|算力券|核时).{0,10}(?:免费|限免|赠送|白嫖|羊毛)|白嫖|赠送|注册送|(?:送|领取|可领).{0,12}(?:tokens?|credits?|额度|积分|词元|核时|算力|api|会员)|免费.{0,8}(?:领取|试用|体验|使用|天|个月|年|月)|学生.{0,8}(?:优惠|免费|福利|认证|折扣)|代金券|优惠券|体验金|新用户.{0,8}(?:送|赠|免费|领|福利)|free\s+(?:[\w$-]+\s+){0,2}(?:tokens?|credits?|tier|tiers|quota|trial)|(?:tokens?|credits?)\s+(?:for\s+free|giveaway|bonus)|free\s*\$\s*\d+|\$\s*\d+\s+(?:in\s+)?free\s+credits?|giveaway|student\s+(?:discount|offer|free|plan)|\b\d+\s*(?:free\s+)?credits?\b/i;

const AI_DEAL_CONTEXT_PATTERN =
  /ai|人工智能|大模型|模型|llm|gpt|claude|gemini|grok|deepseek|qwen|千问|通义|文心|豆包|混元|kimi|glm|智谱|星火|minimax|mistral|openai|anthropic|openrouter|nvidia|英伟达|copilot|cursor|agent|智能体|算力|算力券|核时|token|tokens|llm|gpu|推理|向量|embedding|开发者|api|中转站|公益站|云\b|阿里云|腾讯云|火山|百炼|硅基流动|魔搭|modelscope|hugging\s*face|github|超算/i;

// STRICT_DEAL_PATTERN also matches generic wording like "注册送" and
// "免费领取". Only a concrete benefit can stand in for a missing AI brand.
function hasStrictAiBenefit(title) {
  return STRICT_DEAL_PATTERN.test(title) && /tokens?|词元|额度|体验金|核时|算力|api|会员|credits?/i.test(title);
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  cdataPropName: "#cdata",
  trimValues: true,
  parseTagValue: false,
  processEntities: false,
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Overridable during runUpdate({ fetchText, now }) so tests can run offline and
// concurrent runs are serialized by the in-process mutex below.
let fetchTextImpl = null;
let activeNow = null;
const LOCK_STALE_MS = 10 * 60 * 1000;
let inProcessRun = null;

function getNowMs() {
  return (activeNow || new Date()).getTime();
}

function getNowIso() {
  return new Date(getNowMs()).toISOString();
}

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

export function htmlToText(html) {
  if (!html) return "";
  const safe = String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ");
  let text = cheerio.load(`<div>${safe}</div>`)("div")
    .first()
    .text()
    .trim();
  // Google News RSS encodes its inner HTML (`&lt;a ...&gt;&amp;nbsp;...`), so one
  // cheerio pass returns literal `<a ...>` markup. Keep unescaping/stripping
  // until real tags stop appearing (up to 3 passes) — never judge from `safe`,
  // because after pass 1 `safe` still holds the original `&lt;`.
  for (let pass = 0; pass < 3 && /<\s*\/?\s*(?:a|span|font|div|br|p)\b[^>]*>/i.test(text); pass += 1) {
    text = cheerio.load(`<div>${text}</div>`)("div")
      .first()
      .text();
  }
  return text.replace(/\s+/g, " ").trim();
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

function isRecent(iso, days, nowMs = getNowMs()) {
  if (!iso) return false;
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) return false;
  return time <= nowMs + 2 * 86400 * 1000 && nowMs - time <= days * 86400 * 1000;
}

/**
 * Merge newly fetched entries with the previous snapshot.
 * - Keeps the original `firstSeenAt` (and the earliest `discoveredAt`) so hourly
 *   runs never pretend an old link was just discovered.
 * - Keeps publishedAt monotonic for an existing id so editors updating a feed
 *   item's timestamp cannot bump an old story to the top of "latest".
 */
export function mergePreviousTimes(previousSite, items) {
  const byId = new Map();
  const byUrl = new Map();
  for (const old of previousSite?.items || []) {
    if (old?.id) byId.set(old.id, old);
    const urlKey = old?.url ? String(old.url).split("#")[0] : "";
    if (urlKey && !byUrl.has(urlKey)) byUrl.set(urlKey, old);
  }
  return items.map((item) => {
    const prev = byId.get(item.id) || byUrl.get(String(item.url || "").split("#")[0]);
    if (!prev) {
      const firstSeenAt = item.firstSeenAt || item.discoveredAt || item.publishedAt;
      return { ...item, firstSeenAt, firstSeenLabel: formatShanghai(firstSeenAt) };
    }
    const firstSeenAt = validIso(prev.firstSeenAt) || validIso(prev.discoveredAt) || item.firstSeenAt;
    const prevPub = validIso(prev.publishedAt);
    const nextPub = validIso(item.publishedAt);
    const publishedAt = prevPub && nextPub && nextPub !== prevPub
      ? (new Date(nextPub).getTime() > new Date(prevPub).getTime() ? prevPub : nextPub)
      : nextPub || prevPub || item.publishedAt;
    const discoveredAt = validIso(prev.discoveredAt) || item.discoveredAt;
    return {
      ...item,
      publishedAt,
      firstSeenAt,
      firstSeenLabel: formatShanghai(firstSeenAt),
      discoveredAt,
    };
  });
}

function effectiveTime(item) {
  const value = item?.publishedAt || item?.firstSeenAt || item?.discoveredAt;
  const time = value ? new Date(value).getTime() : NaN;
  return Number.isFinite(time) ? time : 0;
}

/** Milliseconds used for "latest" ordering: original publish time first, discovery time as fallback. */
export function itemSortTime(item) {
  return effectiveTime(item);
}

export function sortByLatest(items) {
  return [...(items || [])].sort((a, b) => {
    const diff = effectiveTime(b) - effectiveTime(a);
    if (diff !== 0) return diff;
    const firstDiff = String(b.firstSeenAt || "").localeCompare(String(a.firstSeenAt || ""));
    if (firstDiff !== 0) return firstDiff;
    return (b.score || 0) - (a.score || 0) || String(a.id || "").localeCompare(String(b.id || ""));
  });
}

function titleTokens(title) {
  const clean = String(title || "").toLowerCase();
  const tokens = new Set();
  // Latin words/tokens (token, api, credits, model names) stay whole words.
  for (const match of clean.matchAll(/[a-z0-9]{2,}/g)) tokens.add(match[0]);
  // Chinese: run bigrams only inside pure CJK runs so mixed "免费token" does
  // not emit noisy cross-script bigrams like "费t"/"n啊".
  for (const run of clean.matchAll(/[一-鿿]+/g)) {
    const text = run[0];
    if (text.length === 1) tokens.add(text);
    for (let i = 0; i < text.length - 1; i += 1) tokens.add(text.slice(i, i + 2));
  }
  return tokens;
}

const EVENT_ACTION = /(?:免费|限免|赠送?|送|可领|领取|申领|白嫖|\bfree\b|giveaway)/.source;
const EVENT_BENEFIT = /(tokens?|词元|额度|体验金|核时|算力券?|api|会员|优惠码|credits?)/.source;
const EVENT_ACTION_FIRST = new RegExp(`${EVENT_ACTION}[^;。!?]{0,20}?${EVENT_BENEFIT}`);
const EVENT_BENEFIT_FIRST = new RegExp(`${EVENT_BENEFIT}\\s*${EVENT_ACTION}`);
const BENEFIT_ALIASES = { tokens: "token", 词元: "token", credits: "credit", 算力券: "算力" };

function eventKeyForItem(item) {
  const title = String(item.title || "").normalize("NFKC").toLowerCase();
  // The same island campaign is reported as both free tokens and a membership.
  if (/黄龙岛|自由岛|token\s*free.{0,4}岛/.test(title) && /token/.test(title)) return "黄龙岛:token";

  const offer = title.match(EVENT_ACTION_FIRST) || title.match(EVENT_BENEFIT_FIRST);
  if (!offer) return "";

  // Keep the leading product, dropping media labels and campaign wording.
  const lead = title
    .slice(0, offer.index)
    .split(";").at(-1)
    .replace(/^.*(?:快讯|早报|晚报|show hn)\s*:\s*/, "")
    .replace(/^(.+?平台).*/, "$1")
    .split(/推荐官|活动|官方|开启|启动|推出|注册|新用户|限时|年终|邀请|福利/)[0];
  const subject = lead.match(/^[\s【「"]*([a-z一-鿿][a-z0-9一-鿿-]+)/)?.[1];
  if (!subject || (/[一-鿿]/.test(subject) && subject.length > 12)) return "";
  if (/^(?:ai|平台|用户|分享.*|会员|额度|tokens?|api|credits?)$/.test(subject)) return "";
  return `${subject}:${BENEFIT_ALIASES[offer[1]] || offer[1]}`;
}

function compareEventReports(a, b) {
  // An undated result cannot displace a known original publication.
  const published = (item) => {
    const time = new Date(item.publishedAt ?? NaN).getTime();
    return Number.isFinite(time) ? time : Infinity;
  };
  return (
    published(a) - published(b) ||
    (b.score || 0) - (a.score || 0) ||
    String(a.id || "").localeCompare(String(b.id || ""))
  );
}

function isNearDuplicate(item, kept, keptTokens, eventKeys) {
  const tokens = titleTokens(item.title);
  for (let i = 0; i < kept.length; i += 1) {
    // Known events have already been grouped. Similar boilerplate alone must
    // not merge different platforms or benefits.
    if (eventKeys.has(item) && eventKeys.has(kept[i])) continue;
    const other = keptTokens[i];
    let inter = 0;
    for (const t of tokens) if (other.has(t)) inter += 1;
    if (
      tokens.size &&
      other.size &&
      inter >= 5 &&
      inter / Math.min(tokens.size, other.size) >= 0.5
    ) {
      return true;
    }
  }
  return false;
}

const QUESTION_ONLY_PATTERN =
  /[?？]|[吗嘛]\s*[?？!！]*$|[呢么]\s*[?？]*$|有没有|请问|求助|哪里|怎么(?:领|买|办|搞|用|开|刷|弄)?|如何|为啥|为什么|开什么|用什么|哪个|哪些|求.{0,4}(?:车|渠道|链接|分享|推荐|方法)|能不能|要不要|可不可以|行不行|无法(?:购买|开通|支付|领取|领|注册)|买不了/;
const COMMUNITY_BENEFIT_PATTERN =
  /白嫖|免费|羊毛|赠送|注册送|可领|领取|送了|优惠码|体验金|试用|重置|(?:额度|会员|福利).{0,6}(?:送|领)|发.{0,6}(?:额度|token|福利)|(?:额度|token|福利).{0,6}(?:送|领)|free\s+(?:credit|token|quota|trial|tier)|giveaway/i;

// Non-AI giveaways that frequently appear on community "福利羊毛" boards.
const NON_AI_GIVEAWAY_PATTERN =
  /EPIC|喜\+|喜➕|Steam|游戏|黑胶|网易云|QQ音乐|酷狗|牛奶|奶茶|肯德基|麦当劳|汉堡|话费|流量卡|手机卡|电话卡|投屏|云电脑|\b(?:college|academic|course)\s+credits?\b|\bcredit\s+cards?\b|KVM|独服|VPS|家宽|奈飞|Netflix|Disney\+?|Spotify|星之海|Win\s*11|Office|杀毒|Gear\s*浏览器|浏览器Pro/i;
const BOARD_LANDING_PATTERN =
  /^使用.+标记的话题|^热门.*话题$|^最新.*话题$|^(?:福利羊毛|搞七捻三|开发调优|资源荟萃|前沿快讯|人工智能)$|新的理想型社区/i;

export function isQuestionOnlyTitle(title) {
  return QUESTION_ONLY_PATTERN.test(String(title || "").trim());
}

function isNonAiGiveawayTitle(title) {
  const value = String(title || "");
  if (!NON_AI_GIVEAWAY_PATTERN.test(value)) return false;
  return !AI_DEAL_CONTEXT_PATTERN.test(value);
}

/**
 * Strip Google News trailing source label and forum board suffixes, e.g.
 * "… - 福利羊毛 - LINUX DO" / "… - LINUX DO" / "… - NodeSeek".
 */
export function cleanCommunityTitle(title, sourceName = "") {
  let value = String(title || "").replace(/\s+/g, " ").trim();
  for (let pass = 0; pass < 3; pass += 1) {
    if (sourceName) {
      const suffix = new RegExp(`\\s*-\\s*${escapeRegExp(sourceName.trim())}\\s*$`, "i");
      if (suffix.test(value)) value = value.replace(suffix, "").trim();
    }
    value = value
      .replace(/\s*-\s*(?:福利羊毛|搞七捻三|资源荟萃|开发调优|前沿快讯|人工智能)\s*$/i, "")
      .replace(/\s*-\s*第\s*\d+\s*页\s*$/i, "")
      .replace(/\s*-\s*(?:LINUX\s*DO|NodeSeek)\s*$/i, "")
      .trim();
  }
  return value.replace(/^【富可敌国】\s*/, "").trim();
}

/**
 * Community freebie lead: mentions a free quota / giveaway / trial benefit and
 * an AI/API context, without being a pure help question or non-AI giveaway.
 */
export function isCommunityFreebieLead(title, extraText = "", contextText = "") {
  const clean = String(title || "").trim();
  if (!clean) return false;
  if (BOARD_LANDING_PATTERN.test(clean) || isNonAiGiveawayTitle(clean)) return false;
  if (isQuestionOnlyTitle(clean)) return false;
  // Personal quota/renewal diaries ("GPT 没有重置，我不中了" / "白嫖订阅掉了"
  // / "0元试用的心得" / "订阅更容易通过") are not claimable freebies.
  if (
    /掉了|白嫖订阅|试用的心得|更容易通过|过不了的|订阅更容易|学会了|真香|好好学学|留档$|我不中了|剩余\s*\d/i.test(
      clean,
    )
  ) {
    return false;
  }
  if (/没有重置|没重置/.test(clean) && !/免费领.{0,6}(?:team|plus|pro|会员)/i.test(clean)) return false;
  // Pure bandwidth/speed-up promos ("GPT 1.5倍免费加速") are not quota/freebie
  // benefits — skip them unless they also hand out credit/tokens/membership.
  if (/免费加速/.test(clean) && !/token|额度|credits?|会员|plus|pro|team|送.{0,4}(?:天|月)/i.test(clean)) return false;
  // Tool self-promotion ("做了一个开源免费的 XX 工具" / "纯本地生成 XX 小工具")
  // is not a claimable token/quota freebie; keep it in `latest` news feed only.
  if (
    /(?:做了|开发|写|开源)(?:了|一个|个)|纯本地(?:生成|运行|部署)?|开源免费|免费工具|免费神器|工具箱|在线(?:工具|检测|生成)/i.test(
      clean,
    ) &&
    !/(?:送|赠|领|白嫖).{0,8}(?:额度|token|credits?|积分|会员|月|天|周|元|\$)/i.test(clean)
  ) {
    return false;
  }
  // Must describe an actual benefit being given (赠送/领取/免费使用/免费试用/
  // $X credit), not merely the word "重置" or a generic "免费加速".
  if (/重置/.test(clean) && !/送|赠|免费|领取|白嫖|credit|额度\s*\d/i.test(clean)) return false;
  const strictBenefit = hasStrictAiBenefit(clean) && !EXPLAINER_PATTERN.test(clean);
  if (!strictBenefit) {
    if (!/免费|白嫖|赠|送|领取|可领|\$\s*\d|credit|优惠码|体验金/i.test(clean)) return false;
    if (!COMMUNITY_BENEFIT_PATTERN.test(clean)) return false;
  }
  if (/(跑路|骗局|避雷|风控|封号|测评|评测|横向对比|收费细则|涨价|缩水|割韭菜)/.test(clean)) return false;
  // Require the AI context to be in the title itself. The search query that
  // discovered a post ("AI 免费额度") is too broad to prove that an untitled
  // generic giveaway (screen-mirroring app, cloud PC, browser) is an AI freebie.
  return strictBenefit || matchesAny(clean, AI_KEYWORDS) || AI_DEAL_CONTEXT_PATTERN.test(clean);
}

/**
 * Short concrete benefit label for an auto-discovered card (e.g. "$200 额度",
 * "免费 2 周", "送 3.5 元", "$0 首月"), falling back to 免费额度 / 社区福利.
 */
export function inferBenefitValue(title, type = "offer") {
  const text = String(title || "");
  const months = text.match(/(?:首月|第一个月|1\s*个?月|一个月).{0,8}(?:\$0|0\s*元|免费)/i);
  if (months) return "首月免费";
  if (/\$0(?!\d)|0\s*元\s*(?:试用|体验|免费)/i.test(text)) return "$0 试用";
  const moneyCredit = text.match(/\$\s*(\d+(?:\.\d+)?)\s*(?:免费|free|Cloud\s+Credit|credits?|额度)?/i);
  if (moneyCredit && Number(moneyCredit[1]) > 0 && /credit|额度|赠|送|领|free|claim/i.test(text)) {
    return `$${moneyCredit[1]} 额度`;
  }
  const rmbGift = text.match(/送\s*(\d+(?:\.\d+)?)\s*(?:元|块)/);
  if (rmbGift) return `送 ${rmbGift[1]} 元`;
  const tokenMatch = text.match(/(\d+(?:\.\d+)?\s*[万wW亿]?)\s*(?:token|tokens|词元)/i);
  if (tokenMatch) return `免费 ${tokenMatch[1].replace(/\s+/g, "")} Token`;
  const duration = text.match(/免费.{0,6}?(\d+\s*(?:天|周|个月|月|年|小时))/);
  if (duration) return `免费 ${duration[1].replace(/\s+/g, "")}`;
  const weeks = text.match(/(\d+)\s*(?:周|周免费|weeks?)\s*(?:免费|试用)?/i);
  if (weeks && /免费|试用|赠|送|trial/i.test(text)) return `免费 ${weeks[1]} 周`;
  if (/优惠码/.test(text)) return "优惠码";
  if (/体验金/.test(text)) return "送体验金";
  if (/学生/.test(text)) return "学生优惠";
  if (/试用|trial/i.test(text)) return type === "offer" ? "免费试用" : "限时试用";
  if (type === "community") return "免费福利";
  return "免费额度";
}

/**
 * A `#featured` candidate: auto-discovered (non-curated) free-quota offers,
 * genuine community freebie leads (not pure question/help posts), or news items
 * whose title explicitly matches strict free-token/credit deal patterns.
 */
function isBenefitItem(item) {
  if (!item || item.curated) return false;
  const title = String(item.title || "");
  if (isNonAiGiveawayTitle(title) || BOARD_LANDING_PATTERN.test(title)) return false;
  if (item.type === "offer") {
    if (item.sourceType === "community") {
      if (isQuestionOnlyTitle(title) || isNonAiGiveawayTitle(title)) return false;
      if (/(掉了|试用的心得|更容易通过|我不中了)/.test(title)) return false;
      if (/没有重置|没重置/.test(title) && !/可以白嫖|免费领/.test(title)) return false;
    }
    return true;
  }
  if (item.type === "community") {
    return isCommunityFreebieLead(title, item.summary || "", item.contextHint || "");
  }
  if (item.type === "news") {
    return STRICT_DEAL_PATTERN.test(title) && !EXPLAINER_PATTERN.test(title) && !OFFER_EXCLUDE_PATTERN.test(title);
  }
  return false;
}

/**
 * `#featured` board:
 * - `featured`: cross-source-deduplicated auto-discovered AI 羊毛福利线索
 *   (offers + genuine community freebie leads + strict deal-title news),
 *   **the whole array sorted strictly newest-first by `publishedAt`** so the
 *   4 hero cards (`slice(0, 4)`) and any downstream slice are chronological.
 *   Curated editor offers only backfill when fewer than 4 auto benefits exist
 *   (still re-sorted together by time so order never breaks).
 * - `latest`: all types (including news and curated), with one original report
 *   per benefit event, strictly newest-first by `publishedAt`.
 */
export function buildFeaturedItems(items, limit = 24) {
  const list = Array.isArray(items) ? items : [];
  const benefits = list.filter(isBenefitItem);
  const eventKeys = new Map();
  const originals = new Map();
  // Pick originals before newest-first fuzzy matching can discard them.
  for (const item of benefits) {
    const key = eventKeyForItem(item);
    if (!key) continue;
    eventKeys.set(item, key);
    const current = originals.get(key);
    if (!current || compareEventReports(item, current) < 0) originals.set(key, item);
  }
  const isOriginal = (item) => !eventKeys.has(item) || originals.get(eventKeys.get(item)) === item;
  const benefitSorted = sortByLatest(benefits.filter(isOriginal));
  const picked = [];
  const tokenList = [];
  for (const item of benefitSorted) {
    if (isNearDuplicate(item, picked, tokenList, eventKeys)) continue;
    picked.push(item);
    tokenList.push(titleTokens(item.title));
  }
  if (picked.length < 4) {
    const curatedOffers = sortByLatest(list.filter((i) => i.curated && i.type === "offer"));
    for (const item of curatedOffers) {
      const key = eventKeyForItem(item);
      if (originals.has(key) || picked.some((d) => d.id === item.id)) continue;
      if (key) originals.set(key, item);
      picked.push(item);
    }
  }
  return {
    featured: sortByLatest(picked).slice(0, limit),
    latest: sortByLatest(list.filter(isOriginal)).slice(0, 24),
  };
}

function normalizeTitle(title) {
  return String(title || "")
    .toLowerCase()
    .replace(/[（(].*?[)）]/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isOfferLike(title, sourceDetail, extraText = "", contextText = "") {
  if (LOW_SIGNAL_SOURCES.has(normalizeSourceName(sourceDetail))) return false;
  if (EXPLAINER_PATTERN.test(title)) return false;
  if (OFFER_EXCLUDE_PATTERN.test(title)) return false;
  if (BOARD_LANDING_PATTERN.test(title) || isNonAiGiveawayTitle(title)) return false;
  if (
    (QUESTION_RHETORIC_PATTERN.test(title) || QUESTION_ONLY_PATTERN.test(title)) &&
    !/免费领取|注册送|立即领|现已开放/.test(title)
  ) {
    return false;
  }
  const combined = `${title} ${extraText}`;
  // AI context must come from the result itself (title/description), never
  // solely from the discovery query: that lets non-AI "免费领取" ads slip in.
  const aiContext = AI_DEAL_CONTEXT_PATTERN.test(combined);
  if (!aiContext) return hasStrictAiBenefit(title);
  if (STRICT_DEAL_PATTERN.test(title)) return true;
  return (
    OFFER_TITLE_PATTERNS.some((pattern) => pattern.test(title)) &&
    /(?:token|credits?|额度|积分|算力|api)/i.test(combined)
  );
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

async function httpFetchText(url, { timeout = 22000, headers = {} } = {}) {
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

function fetchText(url, options) {
  return (fetchTextImpl || httpFetchText)(url, options);
}

/**
 * Compute the next hourly refresh boundary (aligned to SITE.refreshHours /
 * SITE.refreshMinutes, falling back to every hour on the hour).
 */
export function nextUpdateAt(from = new Date()) {
  const stepMinutes =
    (Number(SITE.refreshHours) || 0) * 60 + (Number(SITE.refreshMinutes) || 0);
  const stepMs = Math.max(1, stepMinutes) * 60 * 1000;
  const nowMs = from instanceof Date ? from.getTime() : new Date(from).getTime();
  const nextMs = Math.floor(nowMs / stepMs) * stepMs + stepMs;
  return new Date(nextMs).toISOString();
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
  contextHint,
  score = 45,
}) {
  const title = raw.title;
  const summary = truncate(raw.description || raw.summary || title);
  const publishedAt = raw.publishedAt || getNowIso();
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
    value:
      resolvedType === "offer"
        ? inferBenefitValue(title, "offer")
        : resolvedType === "community"
          ? inferBenefitValue(title, "community")
          : "快讯",
    valueNote:
      resolvedType === "offer"
        ? "自动发现 · 待核实"
        : resolvedType === "community"
          ? "社区线报 · 自辨风险"
          : null,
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
    contextHint: contextHint || null,
    sourceType: resolvedSourceType,
    verified: resolvedType === "news" && resolvedSourceType === "official",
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
    discoveredAt: getNowIso(),
    curated: false,
  };
}

async function collectRssSource(source) {
  const xml = await fetchText(source.url);
  const rawItems = [...parseFeed(xml)].sort(
    (a, b) => (new Date(b.publishedAt || 0).getTime() || 0) - (new Date(a.publishedAt || 0).getTime() || 0),
  );
  const items = [];
  for (const raw of rawItems) {
    const combined = `${raw.title} ${raw.description}`;
    if (source.filterAi && !matchesAny(raw.title, AI_KEYWORDS)) continue;
    if (!isRecent(raw.publishedAt, 75)) continue;
    items.push(
      makeAutoItem({
        raw,
        source,
        type: isOfferLike(raw.title, source.name, raw.description) ? "offer" : "news",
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
  const rawItems = [...parseFeed(xml)].sort(
    (a, b) => (new Date(b.publishedAt || 0).getTime() || 0) - (new Date(a.publishedAt || 0).getTime() || 0),
  );
  const items = [];
  const maxAgeDays = query.maxAgeDays || (query.community ? 7 : 90);
  const maxItems = query.maxItems || 10;
  for (const raw of rawItems) {
    if (!isRecent(raw.publishedAt, maxAgeDays)) continue;
    const titleWithoutSource = cleanCommunityTitle(raw.title, raw.sourceName);
    const combined = `${titleWithoutSource} ${raw.description || ""}`;
    const rawSourceName = String(raw.sourceName || "").trim();
    const isForumSource = /linux\.do|nodeseek/i.test(rawSourceName);
    const sourceName = rawSourceName || "Google News";
    if (LOW_SIGNAL_SOURCES.has(normalizeSourceName(sourceName))) continue;
    if (isNonAiGiveawayTitle(titleWithoutSource) || BOARD_LANDING_PATTERN.test(titleWithoutSource)) continue;
    const offerLike = isOfferLike(titleWithoutSource, sourceName, raw.description, query.q);
    const titleDeal = offerLike;
    const communityLike = query.community
      ? isCommunityFreebieLead(titleWithoutSource, combined, query.q) ||
        (matchesAny(titleWithoutSource, COMMUNITY_STRONG_KEYWORDS) &&
          !isQuestionOnlyTitle(titleWithoutSource) &&
          (matchesAny(combined, AI_KEYWORDS) || AI_DEAL_CONTEXT_PATTERN.test(combined)))
      : false;
    if (query.deal && !query.community && !titleDeal) continue;
    if (query.community && !communityLike) continue;
    const isCommunity = Boolean(query.community);
    const displaySource = isCommunity && isForumSource
      ? rawSourceName.replace(/\s+/g, " ").trim()
      : raw.sourceName || "Google News";
    let summaryText = raw.description || "";
    if (isCommunity) {
      const plainDesc = htmlToText(summaryText)
        .replace(new RegExp(escapeRegExp(titleWithoutSource), "gi"), "")
        .replace(/福利羊毛|搞七捻三|资源荟萃|开发调优/g, " ")
        .replace(new RegExp(escapeRegExp(displaySource), "gi"), " ")
        .replace(/google\s*news/gi, " ")
        .replace(/[\s|·\-—_]+/g, "")
        .trim();
      if (plainDesc.length < 6) {
        summaryText = `${displaySource} 社区免费福利线报，点击查看原帖确认领取条件。`;
      }
    }
    const item = makeAutoItem({
      raw: { ...raw, title: titleWithoutSource, description: summaryText },
      source: { name: "Google News", sourceType: "media" },
      type: isCommunity ? "community" : offerLike ? "offer" : "news",
      category: query.category || null,
      region: query.region || "global",
      deal: isCommunity ? false : Boolean(query.deal),
      community: isCommunity,
      sourceType: isCommunity ? "community" : "media",
      sourceDetail: isCommunity && isForumSource
        ? rawSourceName.replace(/\s+/g, " ").trim()
        : raw.sourceName || "Google News",
      contextHint: query.q,
      score: isCommunity ? 38 : query.deal ? 50 : 40,
    });
    items.push(item);
    if (items.length >= maxItems) break;
  }
  return items;
}

// Recognize forum/community domains from a result link or title/snippet so
// generic search queries (Baidu/Bing, no platform names) surface threads.
function forumNameFor(...parts) {
  const value = parts.filter(Boolean).join(" ").toLowerCase();
  if (/linux\.do/.test(value)) return "LINUX DO";
  if (/nodeseek\.com/.test(value)) return "NodeSeek";
  if (/v2ex\.com/.test(value)) return "V2EX";
  if (/(?:x\.com|twitter\.com)/.test(value)) return "X";
  return "";
}

function parseBaiduDate(text) {
  const value = String(text || "");
  const ymd = value.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  if (ymd) {
    const iso = `${ymd[1]}-${String(ymd[2]).padStart(2, "0")}-${String(ymd[3]).padStart(2, "0")}T00:00:00+08:00`;
    const time = new Date(iso).getTime();
    if (Number.isFinite(time)) return new Date(time).toISOString();
  }
  const dashed = value.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (dashed) {
    const iso = `${dashed[1]}-${String(dashed[2]).padStart(2, "0")}-${String(dashed[3]).padStart(2, "0")}T00:00:00+08:00`;
    const time = new Date(iso).getTime();
    if (Number.isFinite(time)) return new Date(time).toISOString();
  }
  const rel = value.match(/(\d+)\s*(分钟|小时|天)前/);
  if (rel) {
    const unitMs = { 分钟: 60_000, 小时: 3_600_000, 天: 86_400_000 }[rel[2]];
    return new Date(getNowMs() - Number(rel[1]) * unitMs).toISOString();
  }
  return null;
}

/**
 * Generic Baidu HTML search: discovers freebies on any (including brand-new)
 * platform without hardcoding platform names. The query itself supplies the AI
 * context for titles that only say "XX 注册送 1000 万".
 */
async function collectBaiduSearch(query) {
  const maxItems = query.maxItems || 10;
  const maxAgeDays = query.maxAgeDays || 30;
  const url = `https://www.baidu.com/s?wd=${encodeURIComponent(query.q)}&rn=${Math.min(
    20,
    maxItems + 8,
  )}`;
  const html = await fetchText(url, {
    headers: { "accept-language": "zh-CN,zh;q=0.9", accept: "text/html,application/xhtml+xml,*/*" },
  });
  const $ = cheerio.load(html);
  const items = [];
  const seen = new Set();
  $("h3").each((_, el) => {
    if (items.length >= maxItems) return;
    const anchor = $(el).find("a").first();
    let link = String(anchor.attr("href") || "").trim();
    if (link.startsWith("/")) link = `https://www.baidu.com${link}`;
    const title = cleanCommunityTitle(cleanTitle(anchor.text()), "");
    if (!title || !link || seen.has(link)) return;
    // Baidu's "精选笔记" / "相关搜索" aggregator pages just echo the query and
    // are not a concrete platform offer.
    if (/精选笔记|相关搜索|_百度搜索|百度一下/.test(title)) return;
    seen.add(link);
    const container = $(el).closest("div.result, div.c-container");
    const block = container.length ? container : $(el).parent().parent().parent();
    const blockText = block.text().replace(/\s+/g, " ").trim();
    if (blockText.slice(0, 24).includes("广告")) return;
    const publishedAt = parseBaiduDate(blockText);
    if (publishedAt && !isRecent(publishedAt, maxAgeDays)) return;
    const snippet = blockText.replace(title, "").replace(/\s+/g, " ").trim().slice(0, 300);
    const forum = forumNameFor(link, title, blockText);
    const offerLike = isOfferLike(title, forum || "百度", snippet, query.q);
    const communityLike = isCommunityFreebieLead(title, snippet, query.q);
    if (forum && !offerLike && !communityLike) return;
    if (!forum && !offerLike) return;
    const isCommunity = Boolean(forum);
    items.push(
      makeAutoItem({
        raw: {
          title,
          link,
          description: snippet || title,
          publishedAt: publishedAt || new Date(getNowMs() - 12 * 3_600_000).toISOString(),
          sourceName: forum || "百度",
        },
        source: { name: "百度", sourceType: isCommunity ? "community" : "media" },
        type: isCommunity ? "community" : "offer",
        category: query.category || null,
        region: query.region || "cn",
        deal: !isCommunity,
        community: isCommunity,
        sourceType: isCommunity ? "community" : "media",
        sourceDetail: isCommunity ? `${forum} · 百度搜索` : "百度搜索",
        contextHint: query.q,
        score: isCommunity ? 38 : 46,
      }),
    );
  });
  return items;
}

/**
 * Generic Bing RSS search (also covers site:x.com / site:v2ex.com / site:linux.do
 * queries). Bing may degrade result quality in some regions, so it is wired as a
 * best-effort discovery engine alongside Baidu and Google News.
 */
async function collectBingSearch(query) {
  const maxItems = query.maxItems || 10;
  const maxAgeDays = query.maxAgeDays || 30;
  const url = `https://www.bing.com/search?q=${encodeURIComponent(query.q)}&format=rss&setlang=${
    query.hl || "zh-CN"
  }&cc=${query.cc || "CN"}&count=${Math.min(30, maxItems + 10)}`;
  const xml = await fetchText(url, {
    headers: { accept: "application/rss+xml, application/xml, text/xml, */*" },
  });
  const rawItems = [...parseFeed(xml)].sort(
    (a, b) =>
      (new Date(b.publishedAt || 0).getTime() || 0) - (new Date(a.publishedAt || 0).getTime() || 0),
  );
  const items = [];
  for (const raw of rawItems) {
    if (items.length >= maxItems) break;
    if (raw.publishedAt && !isRecent(raw.publishedAt, maxAgeDays)) continue;
    const title = cleanCommunityTitle(raw.title, raw.sourceName);
    if (!title || !raw.link) continue;
    if (/精选笔记|相关搜索|_百度搜索|百度一下/.test(title)) continue;
    if (BOARD_LANDING_PATTERN.test(title) || isNonAiGiveawayTitle(title)) continue;
    const description = htmlToText(raw.description || "");
    // Use only the result itself for forum detection: Bing sometimes ignores
    // `site:` and returns x.com posts for a site:nodeseek.com query, which used
    // to mislabel them as "NodeSeek · Bing 搜索".
    const forum = forumNameFor(raw.link, title, raw.sourceName);
    const offerLike = isOfferLike(title, forum || "Bing", description, query.q);
    const communityLike = isCommunityFreebieLead(title, description, query.q);
    if (forum && !offerLike && !communityLike) continue;
    if (!forum && !offerLike) continue;
    const isCommunity = Boolean(forum);
    items.push(
      makeAutoItem({
        raw: {
          ...raw,
          title,
          description: description || title,
          publishedAt: raw.publishedAt || getNowIso(),
        },
        source: { name: "Bing", sourceType: isCommunity ? "community" : "media" },
        type: isCommunity ? "community" : "offer",
        category: query.category || null,
        region: query.region || "global",
        deal: !isCommunity,
        community: isCommunity,
        sourceType: isCommunity ? "community" : "media",
        sourceDetail: isCommunity ? `${forum} · Bing 搜索` : "Bing 搜索",
        contextHint: query.q,
        score: isCommunity ? 38 : 46,
      }),
    );
  }
  return items;
}

async function collectHackerNews(query) {
  const url = `https://hn.algolia.com/api/v1/search_by_date?query=${encodeURIComponent(
    query.q,
  )}&tags=story&hitsPerPage=30`;
  const json = JSON.parse(await fetchText(url));
  const hits = Array.isArray(json?.hits) ? json.hits : [];
  const items = [];
  for (const hit of hits) {
    const title = cleanTitle(hit.title);
    const link =
      hit.url || `https://news.ycombinator.com/item?id=${encodeURIComponent(hit.objectID || "")}`;
    if (!title || !link) continue;
    const publishedAt = toIsoDate(hit.created_at);
    if (!isRecent(publishedAt, 45)) continue;
    const description = htmlToText(hit.story_text || "");
    const combined = `${title} ${description}`;
    const offerLike = isOfferLike(title, "Hacker News", description);
    if (!offerLike) continue;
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
        type: "offer",
        category: query.category || null,
        region: query.region || "global",
        deal: true,
        sourceType: "media",
        sourceDetail: "Hacker News",
        score: 40,
      }),
    );
    if (items.length >= 6) break;
  }
  return items;
}

function hasCommunityAiContext(title, description) {
  const combined = `${title} ${description}`;
  return (
    hasStrictAiBenefit(title) ||
    matchesAny(combined, AI_KEYWORDS) ||
    /api|token|gpt|claude|gemini|deepseek/i.test(combined)
  );
}

async function collectCommunitySource(source) {
  const maxAgeDays = source.maxAgeDays || 14;
  if (source.type === "json-v2ex") {
    const json = JSON.parse(await fetchText(source.url));
    const topics = Array.isArray(json) ? json : [];
    const items = [];
    for (const topic of topics) {
      const title = cleanCommunityTitle(topic?.title, "V2EX");
      const description = htmlToText(topic?.content || "");
      const publishedAt = toIsoDate(topic?.created);
      if (!title || !isRecent(publishedAt, maxAgeDays)) continue;
      if (isQuestionOnlyTitle(title) || isNonAiGiveawayTitle(title)) continue;
      if (!isCommunityFreebieLead(title, description)) continue;
      if (!hasCommunityAiContext(title, description)) continue;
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
  const rawItems = [...parseFeed(xml)].sort(
    (a, b) => (new Date(b.publishedAt || 0).getTime() || 0) - (new Date(a.publishedAt || 0).getTime() || 0),
  );
  const items = [];
  for (const raw of rawItems) {
    if (!isRecent(raw.publishedAt, maxAgeDays)) continue;
    const isV2exAtom = source.type === "v2ex-atom";
    const link = isV2exAtom ? String(raw.link || "").split("#")[0] : raw.link;
    if (!link) continue;
    const title = cleanCommunityTitle(raw.title, source.name);
    if (BOARD_LANDING_PATTERN.test(title) || isNonAiGiveawayTitle(title)) continue;
    if (!isCommunityFreebieLead(title, raw.description)) continue;
    if (!hasCommunityAiContext(title, raw.description)) continue;
    items.push(
      makeAutoItem({
        raw: { ...raw, title, link },
        source: { ...source, sourceType: "community" },
        type: "community",
        category: "community",
        region: source.region || "cn",
        deal: true,
        community: true,
        sourceType: "community",
        sourceDetail: source.name,
        score: 40,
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

// Fallback mirrors for raw.githubusercontent.com files (used only when the
// primary raw URL fails or yields an unusable table, so healthy runs add 0
// extra requests). Verified to serve identical README bytes.
export function relayMirrorUrls(url) {
  const match = String(url || "").match(
    /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/,
  );
  if (!match) return [];
  const [, owner, repo, branch, filePath] = match;
  return [
    `https://cdn.jsdelivr.net/gh/${owner}/${repo}@${branch}/${filePath}`,
    `https://gh-proxy.com/${url}`,
  ];
}

// A real relay list README always has at least a couple of rows; fewer means
// the response was empty, truncated, or an HTML error/placeholder page.
const MIN_RELAYS_PER_SOURCE = 2;

function parseRelaysFromMarkdown(markdown, source) {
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

async function collectRelays(source) {
  const candidates = [source.url, ...relayMirrorUrls(source.url)];
  let lastError = null;
  let bestRelays = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const url = candidates[i];
    try {
      const markdown = await fetchText(url, i === 0 ? undefined : { timeout: 12000 });
      const parsed = parseRelaysFromMarkdown(markdown, source);
      if (parsed.length >= MIN_RELAYS_PER_SOURCE) {
        if (i > 0) {
          console.warn(`[relay] ${source.name}: 已从镜像源恢复 (${new URL(url).hostname})`);
        }
        return parsed;
      }
      if (parsed.length > bestRelays.length) bestRelays = parsed;
    } catch (error) {
      lastError = error;
    }
  }
  if (bestRelays.length > 0) return bestRelays;
  if (lastError) throw lastError;
  return bestRelays;
}

function isSafeRelaySourceUrl(value) {
  return (
    typeof value === "string" &&
    value.startsWith("https://github.com/") &&
    !/[?&](aff|ref|invite|inviteCode)=/i.test(value)
  );
}

function normalizeRelaySourceUrl(relay) {
  if (isSafeRelaySourceUrl(relay?.sourceUrl)) return relay.sourceUrl;
  const matched = relaySources.find(
    (source) => source.name === relay?.source || source.id === relay?.source,
  );
  return matched && isSafeRelaySourceUrl(matched.repoUrl) ? matched.repoUrl : null;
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

function formatShanghai(iso) {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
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
      <pubDate>${new Date(item.publishedAt || getNowIso()).toUTCString()}</pubDate>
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
    <lastBuildDate>${new Date(getNowMs()).toUTCString()}</lastBuildDate>
    <atom:link href="${escapeXml(`${link}feed.xml`)}" rel="self" type="application/rss+xml" />
${entries}
  </channel>
</rss>
`;
}

function buildSitemap() {
  const lastmod = new Date(getNowMs()).toISOString();
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${escapeXml(SITE.pagesUrl)}</loc>
    <lastmod>${lastmod}</lastmod>
    <changefreq>hourly</changefreq>
    <priority>1.0</priority>
  </url>
  <url>
    <loc>${escapeXml(`${SITE.pagesUrl}feed.xml`)}</loc>
    <lastmod>${lastmod}</lastmod>
    <changefreq>hourly</changefreq>
    <priority>0.6</priority>
  </url>
</urlset>
`;
}

async function writeFileAtomic(targetPath, content) {
  const tmpPath = `${targetPath}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  await fs.writeFile(tmpPath, content);
  await fs.rename(tmpPath, targetPath);
}

async function readPreviousSite(dataDir) {
  try {
    return JSON.parse(await fs.readFile(path.join(dataDir, "site.json"), "utf8"));
  } catch {
    return null;
  }
}

async function runUpdateInner({
  dataDir = DATA_DIR,
  contentDir = CONTENT_DIR,
  minHealthySources = 3,
  allowPartial = false,
} = {}) {
  await fs.mkdir(dataDir, { recursive: true });
  const previousSite = await readPreviousSite(dataDir);
  const previousByKey = new Map();
  for (const old of previousSite?.items || []) {
    if (old?.id) previousByKey.set(`id:${old.id}`, old);
    if (old?.url) previousByKey.set(`url:${old.url.split("#")[0]}`, old);
  }
  const [curatedOffers, curatedCommunity, guides, alerts] = await Promise.all([
    fs.readFile(path.join(contentDir, "offers.json"), "utf8").then(JSON.parse),
    fs.readFile(path.join(contentDir, "community.json"), "utf8").then(JSON.parse),
    fs.readFile(path.join(contentDir, "guides.json"), "utf8").then(JSON.parse),
    fs.readFile(path.join(contentDir, "alerts.json"), "utf8").then(JSON.parse),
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
        lastFetchedAt: getNowIso(),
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
        lastFetchedAt: getNowIso(),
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
        lastFetchedAt: getNowIso(),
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
        lastFetchedAt: getNowIso(),
      });
      console.warn(`[search] ${query.q}: ${error.message}`);
      return [];
    }
  });
  for (const result of searchResults) {
    if (Array.isArray(result)) autoItems.push(...result);
  }

  // Generic discovery searches (Baidu / Bing), no platform names hardcoded:
  // catches new platforms' signup/token freebies via query-level keywords.
  const discoveryResults = await mapLimit(discoveryQueries || [], 2, async (query) => {
    const engineLabel = query.engine === "baidu" ? "百度" : "Bing";
    const engineUrl =
      query.engine === "baidu"
        ? `https://www.baidu.com/s?wd=${encodeURIComponent(query.q)}`
        : `https://www.bing.com/search?q=${encodeURIComponent(query.q)}&format=rss`;
    try {
      const items =
        query.engine === "baidu" ? await collectBaiduSearch(query) : await collectBingSearch(query);
      sourceRecords.push({
        id: query.id,
        name: `${engineLabel} · ${query.q}`,
        type: "search",
        url: engineUrl,
        region: query.region,
        ok: true,
        count: items.length,
        lastFetchedAt: getNowIso(),
      });
      return items;
    } catch (error) {
      sourceRecords.push({
        id: query.id,
        name: `${engineLabel} · ${query.q}`,
        type: "search",
        url: engineUrl,
        region: query.region,
        ok: false,
        count: 0,
        error: error.message,
        lastFetchedAt: getNowIso(),
      });
      console.warn(`[discovery] ${query.q}: ${error.message}`);
      return [];
    }
  });
  for (const result of discoveryResults) {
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
        lastFetchedAt: getNowIso(),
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
        lastFetchedAt: getNowIso(),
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
        lastFetchedAt: getNowIso(),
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
        lastFetchedAt: getNowIso(),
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
        lastFetchedAt: getNowIso(),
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
        lastFetchedAt: getNowIso(),
      });
      console.warn(`[relay] ${source.name}: ${error.message}`);
      return [];
    }
  });
  for (const result of relayResults) {
    if (Array.isArray(result)) allRelays.push(...result);
  }

  const healthyWithData = sourceRecords.filter((source) => source.ok && source.count > 0).length;
  if (
    !allowPartial &&
    previousSite?.items?.length &&
    healthyWithData < minHealthySources
  ) {
    throw new Error(
      `本次抓取健康数据源过少（${healthyWithData} 个有数据，阈值 ${minHealthySources}），已保留上一次数据不覆盖。`,
    );
  }

  const shanghaiDate = formatShanghai(getNowIso()).slice(0, 10);
  const todayMidnight = new Date(`${shanghaiDate}T00:00:00+08:00`).toISOString();
  const stablePublishedAt = (entry, fallbackIso) => {
    if (entry.publishedAt && validIso(entry.publishedAt)) return validIso(entry.publishedAt);
    const prev = previousByKey.get(`id:${entry.id || makeId("offer", entry.title)}`) ||
      previousByKey.get(`id:${entry.id}`) ||
      (entry.url ? previousByKey.get(`url:${entry.url.split("#")[0]}`) : null);
    if (prev && validIso(prev.publishedAt)) return validIso(prev.publishedAt);
    return fallbackIso;
  };

  // Curated offers
  const curated = curatedOffers.map((offer) => ({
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
    publishedAt: stablePublishedAt(offer, offer.verifiedAt
      ? new Date(`${offer.verifiedAt}T00:00:00+08:00`).toISOString()
      : todayMidnight),
    discoveredAt:
      validIso(previousByKey.get(`id:${offer.id || makeId("offer", offer.title)}`)?.discoveredAt) ||
      getNowIso(),
    curated: true,
  }));

  const curatedCommunityItems = curatedCommunity.map((item) => ({
    ...item,
    id: item.id || makeId("community", item.title),
    type: "community",
    categoryLabel: CATEGORY_LABELS.community,
    sourceName: item.source,
    sourceDetail: item.source,
    sourceType: "community",
    featured: null,
    risk: "high",
    score: item.score ?? 38,
    publishedAt: stablePublishedAt(item, todayMidnight),
    discoveredAt: validIso(previousByKey.get(`id:${item.id || makeId("community", item.title)}`)?.discoveredAt) || getNowIso(),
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

  const merged = mergePreviousTimes(previousSite, deduped);
  const offers = merged.filter((item) => item.type === "offer");
  const news = sortByLatest(merged.filter((item) => item.type === "news"));
  const community = sortByLatest(merged.filter((item) => item.type === "community"));

  // Keep the page useful, not endless.
  const limitedOffers = [
    ...offers.filter((item) => item.curated),
    ...sortByLatest(offers.filter((item) => !item.curated)).slice(0, 24),
  ];
  const limitedNews = news.slice(0, 70);
  const limitedCommunity = community.slice(0, 24);

  // Relays: dedupe by domain/name, cap total. If live upstreams returned fewer
  // than 5 usable leads (e.g. raw.githubusercontent.com outage or truncated
  // README), backfill from the previous good snapshot so the section never
  // collapses during a transient outage.
  const seenRelays = new Set();
  const relays = [];
  const pushRelay = (relay) => {
    if (!relay || typeof relay.name !== "string" || !relay.name.trim()) return;
    if (typeof relay.claim !== "string" || !relay.claim.trim()) return;
    const key = normalizeTitle(relay.name);
    if (!key || seenRelays.has(key)) return;
    const sourceUrl = normalizeRelaySourceUrl(relay);
    if (!sourceUrl) return;
    seenRelays.add(key);
    relays.push({ ...relay, sourceUrl, risk: "high" });
  };
  for (const relay of allRelays) {
    pushRelay(relay);
    if (relays.length >= 20) break;
  }
  if (
    relays.length < 5 &&
    Array.isArray(previousSite?.relays) &&
    previousSite.relays.length >= relays.length
  ) {
    const before = relays.length;
    for (const relay of previousSite.relays) {
      pushRelay(relay);
      if (relays.length >= 20) break;
    }
    if (relays.length > before) {
      console.warn(
        `[relay] 实时源仅 ${before} 条，已从上次快照回补 ${relays.length - before} 条公益站线索`,
      );
    }
  }

  const items = [...limitedOffers, ...limitedNews, ...limitedCommunity];
  const sortedItems = sortByLatest(items);
  const { featured, latest } = buildFeaturedItems(items);
  const expiring = limitedOffers.filter((item) => {
    if (!item.deadline) return false;
    const deadline = new Date(`${item.deadline}T23:59:59+08:00`).getTime();
    return deadline >= getNowMs() && deadline - getNowMs() <= 14 * 86400 * 1000;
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

  const nowDate = new Date(getNowMs());
  const nowIso = getNowIso();
  const shanghaiNow = new Date(getNowMs() + 8 * 3600 * 1000);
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
      refreshIntervalMinutes:
        (Number(SITE.refreshHours) || 0) * 60 + (Number(SITE.refreshMinutes) || 0) || 60,
      generatedAt: nowIso,
      updatedAt: nowIso,
      updatedLabel: formatShanghai(nowIso),
      nextUpdateAt: nextUpdateAt(nowDate),
      nextUpdateLabel: formatShanghai(nextUpdateAt(nowDate)),
      edition: new Intl.DateTimeFormat("zh-CN", {
        timeZone: "Asia/Shanghai",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      })
        .format(nowDate)
        .replace(/\//g, "."),
      weekday: new Intl.DateTimeFormat("zh-CN", {
        timeZone: "Asia/Shanghai",
        weekday: "long",
      }).format(nowDate),
      issue: `VOL. ${String(issueNumber).padStart(3, "0")}`,
      stats,
    },
    // `#featured`: 4 hero cards = newest auto-discovered AI 羊毛福利 (newest first);
    // `latest` = strict chronological feed for #latestList.
    featured,
    latest,
    // Curated editor picks stay available separately for the hero card.
    picks: limitedOffers
      .filter((item) => item.curated && item.featured)
      .sort((a, b) => (a.featured || 99) - (b.featured || 99))
      .slice(0, 4),
    expiring,
    offers: limitedOffers,
    news: limitedNews,
    community: limitedCommunity,
    items: sortedItems,
    relays,
    sources: sourceRecords,
    guides,
    alerts,
  };

  await Promise.all([
    writeFileAtomic(path.join(dataDir, "site.json"), `${JSON.stringify(site, null, 2)}\n`),
    writeFileAtomic(
      path.join(dataDir, "site.js"),
      `window.__SITE_DATA__ = ${JSON.stringify(site)};\n`,
    ),
    writeFileAtomic(path.join(dataDir, "feed.xml"), buildFeed(sortedItems)),
    writeFileAtomic(path.join(dataDir, "sitemap.xml"), buildSitemap()),
  ]);

  console.log(
    JSON.stringify(
      {
        updatedAt: site.meta.updatedLabel,
        stats,
        sourcesOk: sourceRecords.filter((source) => source.ok).length,
        sourcesFailed: sourceRecords.filter((source) => !source.ok).length,
        relays: relays.length,
        topFeatured: site.featured[0]?.title || null,
        topPick: site.picks[0]?.title || null,
      },
      null,
      2,
    ),
  );
  return site;
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== "ESRCH";
  }
}

async function isLockStale(lockPath) {
  const stat = await fs.stat(lockPath);
  if (Date.now() - stat.mtimeMs > LOCK_STALE_MS) return true;
  try {
    const payload = JSON.parse(await fs.readFile(lockPath, "utf8"));
    if (Number.isInteger(payload?.pid) && payload.pid !== process.pid && !isPidAlive(payload.pid)) {
      return true;
    }
  } catch {
    // Unreadable/partial lock content: rely on mtime staleness only.
  }
  return false;
}

/**
 * Acquire an exclusive cross-process update lock in `dataDir`.
 * Returns an async `release` function, or `null` if another live run holds it.
 * Stale locks (>10 min old or holding a dead PID) are reclaimed.
 */
export async function acquireUpdateLock(dataDir = DATA_DIR) {
  await fs.mkdir(dataDir, { recursive: true });
  const lockPath = path.join(dataDir, "update.lock");
  const token = crypto.randomUUID();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = await fs.open(
        lockPath,
        fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY,
        0o644,
      );
      await handle.writeFile(
        JSON.stringify({ token, pid: process.pid, at: new Date().toISOString() }),
      );
      await handle.close();
      return async function release() {
        try {
          const current = JSON.parse(await fs.readFile(lockPath, "utf8"));
          if (current?.token === token) await fs.unlink(lockPath);
        } catch {
          // Already removed or reclaimed; never delete someone else's lock.
        }
      };
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      try {
        if (await isLockStale(lockPath)) {
          await fs.unlink(lockPath);
          continue;
        }
      } catch {
        // Lock disappeared concurrently: retry once.
        continue;
      }
      return null;
    }
  }
  return null;
}

/**
 * Fetch all configured sources and write the site data snapshot.
 * Serialized within the process and across processes via `update.lock`.
 * Options (`dataDir`, `contentDir`, `fetchText`, `now`, `minHealthySources`,
 * `allowPartial`) exist for offline tests and embedding.
 */
export function runUpdate(options = {}) {
  if (inProcessRun) return inProcessRun;
  const dataDir = options.dataDir ? path.resolve(options.dataDir) : DATA_DIR;
  const run = (async () => {
    const release = await acquireUpdateLock(dataDir);
    if (!release) {
      return { skipped: true, reason: "locked", ...(await readPreviousSite(dataDir) || {}) };
    }
    const prevFetch = fetchTextImpl;
    const prevNow = activeNow;
    try {
      if (typeof options.fetchText === "function") fetchTextImpl = options.fetchText;
      if (options.now != null) activeNow = new Date(options.now);
      const site = await runUpdateInner({
        dataDir,
        contentDir: options.contentDir ? path.resolve(options.contentDir) : CONTENT_DIR,
        minHealthySources: options.minHealthySources ?? 3,
        allowPartial: Boolean(options.allowPartial),
      });
      return site;
    } finally {
      fetchTextImpl = prevFetch;
      activeNow = prevNow;
      await release();
    }
  })();
  inProcessRun = run.finally(() => {
    inProcessRun = null;
  });
  return inProcessRun;
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectRun) {
  runUpdate().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
