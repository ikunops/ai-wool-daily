(() => {
  "use strict";

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const esc = (value) => String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
  const icons = {
    settings: "m9.5 4 .7-2h3.6l.7 2 2.1 1.2 2.1-.4 1.8 3.1-1.4 1.6v3l1.4 2-1.8 3.1-2.1-.3-2.1 1.3-.7 2.4h-3.6l-.7-2.4-2.1-1.3-2.1.3-1.8-3.1 1.4-2v-3L3.5 7.9l1.8-3.1 2.1.4ZM15.5 11.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0Z",
    arrow: "M4 12h16m-6-6 6 6-6 6",
    out: "M5 19 19 5M6 5h13v13",
    prev: "m15 6-6 6 6 6",
    next: "m9 6 6 6-6 6",
    down: "m6 9 6 6 6-6",
    close: "m6 6 12 12M6 18 18 6",
    star: "M12 2.5 15 8.6 22 9.6 17 14.5 18.1 21.4 12 18.1 5.9 21.4 7 14.5 2 9.6 9 8.6Z",
    heart: "M12 21 3.6 12.6C-2.3 6.2 6.2-.7 12 5.8 17.8-.7 26.3 6.2 20.4 12.6Z",
    bookmark: "M6 3h12q1 0 1 1v17l-7-4-7 4V4q0-1 1-1Z",
    search: "M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0Zm-2 5.5 5 5",
    bell: "M4 17h16l-1.5-3.5V10a6.5 6.5 0 0 0-13 0v3.5ZM10 20q2 3 4 0M12 2v1",
    clock: "M22 12A10 10 0 1 1 2 12a10 10 0 1 1 20 0ZM12 6v6l4 2",
    pulse: "M2 13h5l4-10 4 18 3-8h4",
    all: "M3 3h7v7H3Zm11 0h7v7h-7ZM3 14h7v7H3Zm11 0h7v7h-7Z",
    offer: "M2 8h20v5H2ZM4 13v8h16v-8m-8 8V8C.5 8 6-3 12 8c6-11 11.5 0 0 0Z",
    student: "m1 9 11-5 11 5-11 5Zm4 2v6q7 5 14 0v-6m3-1v6",
    news: "M5 4h16v15q0 2-2 2H5q-3 0-3-3V9h3v9m4-10h8m-8 4h8m-8 4h5",
    community: "M21.5 11.5c0 6.8-6.5 10.6-13 8.5l-6 1.5 1.7-5.2C-.3 10 4.8 3 12 3q9.5 0 9.5 8.5ZM8 12h.1m3.9 0h.1m3.9 0h.1",
    verified: "m12 2 3 1.6 3.4.5 1.4 3.1 2 2.8-.7 3.3-.1 3.4-2.7 2-2.2 2.6-3.3.1L12 22l-3.5-1-3-1.5L4 16.4l-1.5-3 .5-3.3.5-3.5L6.6 5 9 2.8Z M8 12l3 3 5-6",
    sort: "M4 6h16M4 12h11M4 18h6",
    calendar: "M3 5h18v16H3Zm0 5h18M7 2v5m10-5v5m-9 8h8m-4-3v6",
    sparkle: "M10 3Q11 12 19 13Q11 14 10 22Q9 14 1 13Q9 12 10 3ZM19 2v6m-3-3h6",
  };
  function icon(name) {
    const glyph = name === "bookmark"
      ? `<path class="signal-art" d="${icons.star}"/><path class="pulse-art" d="${icons.heart}"/><path class="terminal-art" d="${icons.bookmark}"/>`
      : `<path d="${icons[name]}"/>`;
    return `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24">${glyph}</svg>`;
  }

  const root = document.documentElement;
  const search = $("[data-query]");
  const settings = $("#settings");
  const dialog = $("#previewModal");
  const themes = {
    signal: ["Signal", "情报雷达"],
    pulse: ["Pulse", "福利广场"],
    terminal: ["Terminal", "情报观测站"],
    classic: ["Classic", "原版日报"],
  };
  const savedKey = "ai-wool-daily:preview-saved";
  const pageSize = 12;
  const categories = { all: "全部", offer: "羊毛福利", student: "学生认证", news: "行业快讯", community: "社区线索" };
  const regions = { cn: "国内", global: "海外" };
  const isStudent = item => item.category === "student" || item.tags?.some(tag => tag.includes("学生"));
  const state = {
    filter: "all", query: "", date: "", sort: "latest", officialOnly: false,
    saved: loadSaved(), selected: 0, limit: pageSize,
  };
  let library;
  let results = [];
  let deadlines = [];
  let lastUpdatedAt = "";
  let refreshing = false;

  function loadSaved() {
    try {
      const value = JSON.parse(localStorage.getItem(savedKey));
      return new Set(Array.isArray(value) ? value : []);
    } catch { return new Set(); }
  }

  function persist(key, value) {
    try { localStorage.setItem(key, value); }
    catch { $("#settings-note").textContent = "浏览器存储不可用，偏好和收藏仅在本页有效。"; }
  }

  async function loadData() {
    if (location.protocol === "file:") {
      if (!window.__SITE_DATA__) {
        await new Promise((resolve, reject) => {
          const script = document.createElement("script");
          script.onload = resolve;
          script.onerror = reject;
          script.src = "./data/site.js";
          document.head.append(script);
        });
      }
      return window.__SITE_DATA__;
    }
    const response = await fetch("./data/site.json", { cache: "no-store" });
    if (!response.ok) throw new Error("HTTP " + response.status);
    return response.json();
  }

  const dayMs = 86400000;
  const shanghaiDay = ms => new Date(ms + 8 * 3600000).toISOString().slice(0, 10);
  const shortDay = day => day.slice(5).replace("-", "/");
  const format = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const pad = n => String(n).padStart(2, "0");

  // One record per ID. Picks are ordered references, not a second set of records.
  function buildLibrary({ items, meta, picks = [], sources }) {
    const publishedCounts = new Map();
    const entries = items.map(item => {
      const at = Date.parse(item.publishedAt || item.discoveredAt);
      const day = Number.isFinite(at) ? shanghaiDay(at) : "";
      publishedCounts.set(day, (publishedCounts.get(day) || 0) + 1);
      const keywords = [item.title, item.summary, item.source, item.sourceName, item.categoryLabel,
        item.value, item.valueNote, regions[item.region], ...(item.tags || []), ...(item.eligibility || [])];
      return {
        ...item, at, day,
        time: day ? format.format(at) : "",
        until: item.deadline ? Date.parse(item.deadline + "T00:00:00+08:00") + dayMs : null,
        keywords: keywords.join(" ").toLowerCase(),
      };
    });
    const byId = new Map(entries.map(item => [item.id, item]));
    const last = Date.parse(meta.updatedAt || meta.generatedAt);
    const series = Array.from({ length: 7 }, (_, index) => {
      const date = shanghaiDay(last - (6 - index) * dayMs);
      return { date, amount: publishedCounts.get(date) || 0 };
    });
    const stats = [
      [entries.length, "收录情报"],
      [entries.filter(item => item.type === "offer").length, "羊毛福利"],
      [entries.filter(isStudent).length, "学生计划"],
      [entries.filter(item => item.verified).length, "官方核验"],
      [sources?.length ?? meta.stats?.sources ?? 0, "数据来源"],
    ];
    return { items: entries, byId, series, stats, meta, picks: picks.map(p => byId.get(p.id)).filter(Boolean) };
  }

  function filterResults() {
    const query = state.query.toLowerCase();
    const now = Date.now();
    const matching = library.items.filter(item => {
      if (query && !item.keywords.includes(query)) return false;
      if (state.date && item.day !== state.date) return false;
      if (state.officialOnly && !item.verified) return false;
      if (state.filter === "saved") return state.saved.has(item.id);
      if (state.filter === "student") return isStudent(item);
      return state.filter === "all" || item.type === state.filter;
    });
    const order = item => !item.until ? Infinity : item.until > now ? item.until : Number.MAX_VALUE;
    if (state.sort === "score") matching.sort((a, b) => (b.score || 0) - (a.score || 0));
    if (state.sort === "latest") matching.sort((a, b) => (b.at || 0) - (a.at || 0));
    if (state.sort === "deadline") matching.sort((a, b) => order(a) - order(b));
    return matching;
  }

  function remaining(item) {
    const days = Math.ceil((item.until - Date.now()) / dayMs);
    if (days < 1) return "已截止";
    if (days === 1) return "今天截止";
    return days <= 8 ? `还剩 ${days - 1} 天` : shortDay(item.deadline) + " 截止";
  }

  function safeUrl(value) {
    try {
      const url = new URL(value);
      if (["http:", "https:"].includes(url.protocol)) return url.href;
    } catch { /* Omit missing or malformed links. */ }
    return "";
  }

  const marks = {
    Google: '<path fill="#4285f4" d="M22.6 12.2c0-.8-.1-1.5-.2-2.2H12v4.3h6a5.2 5.2 0 0 1-2.2 3.4v2.8h3.6c2-1.9 3.2-4.7 3.2-8.3Z"/><path fill="#34a853" d="M12 23c3 0 5.5-1 7.4-2.6l-3.6-2.8c-3.4 2.3-8.6 1-10-3.5H2.2v3A11 11 0 0 0 12 23Z"/><path fill="#fbbc04" d="M5.8 14.1a7 7 0 0 1 0-4.2v-3H2.2a11 11 0 0 0 0 10.2Z"/><path fill="#ea4335" d="M12 5.4q2.6 0 4.3 1.7l3.3-3.2C14.4-1 5.8.4 2.2 6.9l3.6 3A6.6 6.6 0 0 1 12 5.4Z"/>',
    阿里云: '<path fill="#ff6500" d="M3 4h7L8 7 4 8v8l4 1 2 3H3q-3 0-3-3V7q0-3 3-3Zm18 0h-7l2 3 4 1v8l-4 1-2 3h7q3 0 3-3V7q0-3-3-3ZM8 11h8v2H8Z"/>',
    腾讯云: '<path d="M12 6C8-1-2 9 3 17c4 6 8-5 14-7q6-2 5 4-.5 4-5 4H7" stroke="#1972ff" fill="none" stroke-width="2.7"/><path d="M8 4Q11 2 17 10" stroke="#05b8ed" stroke-width="2.7" fill="none"/>',
    OpenAI: Array.from({length: 6}, (_, i) => `<path transform="rotate(${60 * i} 12 12)" d="M8.5 14V6a5 5 0 0 1 9.4-1" stroke="#252526" stroke-width="1.6" fill="none"/>`).join(""),
    GitHub: '<path fill="#222" d="M12 1a11 11 0 0 0-3.5 21.4V20c-3 .6-3-1-4-2q-1.6-1.4.4-.8 2 2 3.6 1l.8-1.5C3 16 4 9 5.8 8L6 5q1.7-.2 3.1 1h5.8Q17 5 18 5l.2 3C20 10 21 16 14.7 16.7l.8 1.5v4A11 11 0 0 0 12 1"/>',
    "TechCrunch AI": '<path fill="#08a458" d="M0 5h14v5H9v9H5v-9H0Zm14 5h5v4h5v5H14Zm5-5h5v5h-5Z"/>',
  };

  function sourceMark(item) {
    const brand = item.source || item.sourceName || "AI";
    const mark = Object.hasOwn(marks, brand) && marks[brand];
    if (mark) return `<span class="source-mark logo" aria-hidden="true"><svg viewBox="0 0 24 24">${mark}</svg></span>`;
    const letters = /^[A-Za-z]/.test(brand) ? brand.slice(0, 2) : brand.slice(0, 1);
    const tone = brand === "IT之家" ? 0 : brand.charCodeAt(0) % 5;
    return `<span class="source-mark tone-${tone}" aria-hidden="true">${esc(letters)}</span>`;
  }

  function saveButton(item, withText = false) {
    const saved = state.saved.has(item.id);
    const label = saved ? "取消收藏" : "收藏";
    return `<button class="favorite${withText ? " with-text" : ""}" data-save="${esc(item.id)}" title="${label}" aria-label="${label}" aria-pressed="${saved}">${icon("bookmark")}${withText ? `<span>${label}</span>` : ""}</button>`;
  }

  function trust(item) {
    if (item.verified) return `<span class="trust verified">${icon("verified")}官方核验</span>`;
    if (item.risk === "high") return '<span class="trust caution">社区线索 · 注意风险</span>';
    return `<span class="trust">${item.type === "news" ? "媒体报道" : "待核实"}</span>`;
  }

  function source(item) {
    return esc(item.source || item.sourceName || "未知来源");
  }

  function renderOverview() {
    const { meta, stats, picks } = library;
    $("#issue").textContent = meta.issue;
    $("#date").textContent = [meta.edition, meta.weekday].join(" ");
    $("#updated").textContent = meta.updatedLabel.slice(-5) + " 更新";
    $("#tagline").textContent = meta.tagline;
    $(".stats").innerHTML = stats.map(([n, label]) => `<div><dt>${label}</dt><dd>${n}</dd></div>`).join("");
    if (!picks.length) {
      $("#today").hidden = true;
      return;
    }
    if (picks.length > 1) {
      $("#slides").innerHTML = `<button data-step="-1" aria-label="上一条精选">${icon("prev")}</button>
        ${picks.map((_, i) => `<button data-slide="${i}" aria-label="第 ${i + 1} 条精选"></button>`).join("")}
        <button data-step="1" aria-label="下一条精选">${icon("next")}</button>`;
    }
    showPick(0);
  }

  function showPick(index) {
    const { picks } = library;
    state.selected = (index + picks.length) % picks.length;
    const item = picks[state.selected];
    $("#pick").innerHTML = `
      <div class="pick-tag">${icon("sparkle")}今日精选<i></i>${esc(item.categoryLabel)}</div>
      <strong class="pick-value">${esc(item.value)}</strong>
      <div class="pick-copy"><h2>${esc(item.title)}</h2><p>${esc(item.valueNote || item.summary)}</p></div>
      <div class="pick-actions">
        <button class="primary" data-item-id="${esc(item.id)}">查看领取方式${icon("arrow")}</button>
        ${saveButton(item)}
      </div>`;
    $$("[data-slide]").forEach((button, i) => button.setAttribute("aria-pressed", i === state.selected));
  }

  function entry(item) {
    const tag = esc(item.categoryLabel || categories[item.type]);
    const ends = item.until ? `<span class="ends">${icon("clock")}${remaining(item)}</span>` : "";
    return `<article class="entry" data-type="${esc(item.type)}">
      <time class="stamp"><b>${shortDay(item.day)}</b> ${item.time}</time>
      <div class="card">
        <div class="entry-head">${sourceMark(item)}
          <div class="byline"><b>${source(item)}</b><span>${esc(regions[item.region] || "全球")}</span></div>
          ${trust(item)}${saveButton(item)}
        </div>
        <h3><button class="entry-open" data-item-id="${esc(item.id)}">${esc(item.title)}</button></h3>
        <p>${esc(item.summary || item.valueNote)}</p>
        <div class="ticket-foot">
          <strong>${esc(item.value)}</strong><span class="type-tag">${tag}</span>${ends}${icon("arrow")}
        </div>
      </div>
    </article>`;
  }

  function updateSaved() {
    const total = library.items.filter(item => state.saved.has(item.id)).length;
    $("[data-saved-count]").textContent = total || "";
    $('[data-filter="saved"]').setAttribute("aria-label", total ? `我的收藏 ${total} 条` : "我的收藏");
    $$("[data-save]").forEach(button => {
      const saved = state.saved.has(button.dataset.save);
      const label = saved ? "取消收藏" : "收藏";
      button.setAttribute("aria-pressed", saved);
      button.setAttribute("aria-label", label);
      button.title = label;
      if ($("span", button)) $("span", button).textContent = label;
    });
    if (state.filter === "saved") renderResults();
  }

  function renderResults() {
    results = filterResults();
    const saved = state.filter === "saved";
    const filters = [saved && "我的收藏", state.date && shortDay(state.date), state.query && `“${esc(state.query)}”`].filter(Boolean);
    $$("[data-filter]").forEach(button => button.setAttribute("aria-pressed", button.dataset.filter === state.filter));
    $$("[data-day]").forEach(button => button.setAttribute("aria-pressed", button.dataset.day === state.date));
    $("[data-official]").setAttribute("aria-pressed", state.officialOnly);
    $("[data-count]").textContent = results.length;
    $(".result-info").innerHTML = `<span class="${filters.length ? "" : "sr-only"}">${filters.join(" · ")}${filters.length ? " · " : ""}${results.length} 条结果</span>
      ${filters.length ? `<button data-reset>重置 ${icon("close")}</button>` : ""}`;
    $(".feed").replaceChildren();
    if (results.length) renderPage(0);
    else {
      $(".feed").innerHTML = `<div class="empty">${icon(saved ? "bookmark" : "search")}
        <h3>${saved && filters.length === 1 && !state.officialOnly ? "还没有收藏" : "没有找到匹配的内容"}</h3>
        <button data-reset>查看全部</button></div>`;
      $(".more").replaceChildren();
    }
  }

  function renderPage(from) {
    $(".feed").insertAdjacentHTML("beforeend", results.slice(from, state.limit).map(entry).join(""));
    $(".more").innerHTML = results.length > state.limit
      ? `<button data-more>加载更多 <span>${state.limit} / ${results.length}</span>${icon("down")}</button>` : "";
  }

  function applyFilters(changes, align = false) {
    Object.assign(state, changes, { limit: pageSize });
    renderResults();
    if (align || $("#board").getBoundingClientRect().top < $(".masthead").offsetHeight) {
      $("#board").scrollIntoView({ behavior: "instant" });
    }
  }

  function renderTrend() {
    const { series } = library;
    const peak = Math.max(1, ...series.map(point => point.amount));
    let line = "";
    let previousY;
    const buttons = series.map(({ date, amount }, i) => {
      const x = i * 50 + 25;
      const y = 91 - amount / peak * 63;
      line += i ? ` C${x - 28} ${previousY} ${x - 22} ${y} ${x} ${y}` : `M${x} ${y}`;
      previousY = y;
      const label = shortDay(date);
      return `<button data-day="${date}" style="--y:${y}px" aria-label="${label} ${amount} 条发布，筛选当天">
        <span>${label}</span> <b>${amount}</b><i></i>
      </button>`;
    }).join("");
    $("#chart").innerHTML = `<svg viewBox="0 0 350 100" preserveAspectRatio="none" aria-hidden="true">
      <defs><linearGradient id="shade" x1="0" y1="0" x2="0" y2="1">
        <stop stop-color="currentColor" stop-opacity=".36"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/>
      </linearGradient></defs>
      <path d="M0 28H350 M0 60H350 M0 92H350" stroke="var(--line)" stroke-dasharray="3 4"/>
      <path fill="url(#shade)" d="${line} V100H25Z"/>
      <path fill="none" stroke="currentColor" stroke-width="2.25" d="${line}" vector-effect="non-scaling-stroke"/>
    </svg>${buttons}`;
  }

  function renderDeadlines() {
    const now = Date.now();
    deadlines = library.items.filter(item => item.until > now).sort((a, b) => a.until - b.until);
    $("[data-due-count]").textContent = deadlines.length || "";
    $("nav [data-deadlines]").setAttribute("aria-label", deadlines.length ? `截止提醒 ${deadlines.length} 条` : "截止提醒");
    $("#expiring").innerHTML = deadlines.slice(0, 2).map(item =>
      `<button data-item-id="${esc(item.id)}"><span>${esc(item.title.split("：")[0])}</span><b>${esc(item.value)}</b>${icon("next")}</button>`).join("");
    $("#clock").innerHTML = deadlines.length ? ["天", "时", "分", "秒"].map(unit =>
      `<span><b>00</b>${unit}</span>`).join("") : "暂无待截止的活动";
  }

  let today = shanghaiDay(Date.now());
  function tick() {
    const now = Date.now();
    if (today !== shanghaiDay(now)) {
      today = shanghaiDay(now);
      renderDeadlines();
      renderResults();
      if (dialog.open) {
        if (dialog.dataset.detail) showDetail(library.byId.get(dialog.dataset.detail));
        else showDeadlines();
      }
    }
    if (!deadlines.length) return;
    const left = Math.max(0, Math.ceil((deadlines[0].until - now) / 1000));
    const parts = [left / 86400, left / 3600 % 24, left / 60 % 60, left % 60];
    $$("#clock b").forEach((number, i) => {
      const value = pad(Math.floor(parts[i]));
      if (value !== number.textContent) number.textContent = value;
    });
  }

  function showDialog(content, itemId = "") {
    dialog.dataset.detail = itemId;
    dialog.innerHTML = `<div class="sheet">
      <button class="dismiss" data-close-modal aria-label="关闭" autofocus>${icon("close")}</button>
      ${content}</div>`;
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
    $(".dismiss", dialog).focus({ preventScroll: true });
  }

  function showDetail(item) {
    const url = safeUrl(item.officialUrl || item.url);
    const steps = (item.steps || []).map(step =>
      `<li>${typeof step === "string" ? esc(step) : `<b>${esc(step.title)}</b> ${esc(step.text)}`}</li>`).join("");
    const end = item.until ? `<div class="due-info">${icon("clock")}${esc(item.deadline)} · ${remaining(item)}
      ${item.until > Date.now() ? `<button data-calendar="${esc(item.id)}">${icon("calendar")}加入日历</button>` : ""}</div>` : "";
    showDialog(`<div class="entry-head">${sourceMark(item)}<div>${source(item)}
        <div class="byline">${trust(item)} · ${item.day} ${item.time}</div></div></div>
      <h2 id="dialog-title">${esc(item.title)}</h2>
      <div class="facts">
        <span>${esc(item.categoryLabel)}</span><span>${esc(regions[item.region] || "全球")}</span>
        <strong>${esc(item.value)}</strong>${esc(item.valueNote)}
      </div>
      <p>${esc(item.summary)}</p>
      ${end}
      ${item.eligibility?.length ? `<h3>适用条件</h3><p>${item.eligibility.map(esc).join(" · ")}</p>` : ""}
      ${steps ? `<h3>领取步骤</h3><ol>${steps}</ol>` : ""}
      ${item.warning ? `<div class="notice">${esc(item.warning)}</div>` : ""}
      <div class="detail-actions">
        ${url ? `<a class="primary" target="_blank" href="${esc(url)}" rel="noopener noreferrer">${item.verified ? "前往官网" : "查看来源"}${icon("out")}</a>` : ""}
        ${saveButton(item, true)}
      </div>`, item.id);
  }

  function showDeadlines() {
    const rows = deadlines.map(item => `<button class="due-row" data-item-id="${esc(item.id)}">
      ${sourceMark(item)}
      <span><b>${esc(item.title)}</b><small>${esc(item.deadline)} · ${remaining(item)}</small></span>${icon("next")}
    </button>`).join("");
    showDialog(`<h2 id="dialog-title">截止提醒</h2>
      <p>${rows ? "按北京时间排列，打开详情可将截止日加入日历。" : "暂无待截止的活动"}</p>${rows}`);
  }

  function exportCalendar(item) {
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, "") + "Z";
    const date = item.deadline.replace(/-/g, "");
    const end = new Date(Date.parse(item.deadline) + dayMs).toISOString().slice(0, 10).replace(/-/g, "");
    const sanitize = value => String(value).replace(/([\\;,])/g, "\\$1").replace(/\r?\n/g, "\\n");
    const lines = [
      "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//AI Wool Daily//ZH", "BEGIN:VEVENT",
      `UID:${sanitize(item.id)}-${date}@ai-wool-daily`, `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${date}`, `DTEND;VALUE=DATE:${end}`,
      `SUMMARY:截止提醒 · ${sanitize(item.title)}`, `URL:${safeUrl(item.officialUrl || item.url)}`,
      "BEGIN:VALARM", "TRIGGER:-P1D", "ACTION:DISPLAY", "DESCRIPTION:活动明天截止",
      "END:VALARM", "END:VEVENT", "END:VCALENDAR", ""
    ];
    const file = new Blob([lines.join("\r\n")], { type: "text/calendar;charset=utf-8" });
    const link = document.createElement("a");
    link.download = item.id + ".ics";
    link.href = URL.createObjectURL(file);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  }

  // Switching themes changes presentation only. The feed, controls, and timer stay mounted.
  let planetDrawn = false;
  function applyTheme(theme) {
    root.dataset.theme = theme;
    const [name, section] = themes[theme];
    $("[data-theme-name]").textContent = name;
    $$("[data-section-name]").forEach(el => { el.textContent = section; });
    document.title = `AI 羊毛日报 · ${name} ${section}`;
    $('meta[name="theme-color"]').content = theme === "classic"
      ? "#0c1a28"
      : getComputedStyle(root).getPropertyValue("--ground").trim();
    if (theme === "classic") {
      const frame = $("#classicFrame");
      if (frame && !frame.getAttribute("src") && frame.dataset.src) {
        frame.src = frame.dataset.src;
      }
    }
    if (theme === "terminal" && !planetDrawn) {
      drawPlanet();
      planetDrawn = true;
    }
  }

  function switchTheme(theme) {
    persist("ai-wool-daily:theme", theme);
    // Classic keeps the original edition inside the same page, so there is no
    // navigation between two "versions" anymore.
    if (theme === "classic" || root.dataset.theme === "classic") {
      applyTheme(theme);
      if (settings.open) settings.close();
      window.scrollTo(0, 0);
      return;
    }
    const top = $(".masthead").offsetHeight;
    const board = $("#board");
    // Anchor to the first visible card when switching deep in the list.
    let anchor = null;
    if (library && board.getBoundingClientRect().top <= top + 32) {
      anchor = $(".feed").getBoundingClientRect().top < top
        ? $$(".entry").find(el => el.getBoundingClientRect().bottom > top)
        : board;
    }
    const offset = anchor?.getBoundingClientRect().top;
    const commit = () => {
      applyTheme(theme);
      if (anchor) window.scrollBy({ top: anchor.getBoundingClientRect().top - offset, behavior: "instant" });
    };
    if (root.hasAttribute("data-reduced") || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      commit();
    } else if (document.startViewTransition) {
      document.startViewTransition(commit);
    } else {
      commit();
      $("main").animate?.([{ opacity: 0.45 }, { opacity: 1 }], { duration: 260, easing: "ease-out" });
    }
  }

  function initAppearance() {
    $$("[data-icon]").forEach(el => { el.outerHTML = icon(el.dataset.icon); });
    applyTheme(root.dataset.theme);
    $(`input[value="${root.dataset.theme}"]`, settings).checked = true;
    $$("[data-settings]").forEach(el => {
      el.addEventListener("click", event => {
        event.preventDefault();
        settings.showModal();
      });
    });
    settings.addEventListener("change", event => switchTheme(event.target.value));
    // The original edition is embedded as a theme; it asks the parent page to
    // switch themes instead of navigating to another document.
    window.addEventListener("message", event => {
      if (!event.data || event.data.type !== "ai-wool-theme" || !themes[event.data.theme]) return;
      const frame = $("#classicFrame");
      if (frame && event.source !== frame.contentWindow) return;
      switchTheme(event.data.theme);
    });
    const motion = $("#motion");
    motion.setAttribute("aria-checked", root.hasAttribute("data-reduced"));
    motion.addEventListener("click", () => {
      const reduced = root.toggleAttribute("data-reduced");
      motion.setAttribute("aria-checked", reduced);
      persist("ai-wool-daily:reduce-motion", reduced ? "1" : "0");
    });
    for (const sheet of [dialog, settings]) {
      sheet.addEventListener("click", event => {
        if (event.target === sheet || event.target.closest("[data-close-modal]")) sheet.close();
      });
    }
    return true;
  }

  function bindShowcase() {
    const banner = $("#today");
    let start;
    banner.addEventListener("touchstart", event => {
      start = event.touches.length === 1 ? event.touches[0] : null;
    }, { passive: true });
    banner.addEventListener("touchcancel", () => { start = null; });
    banner.addEventListener("touchend", event => {
      if (!start) return;
      const dx = event.changedTouches[0].clientX - start.clientX;
      const dy = event.changedTouches[0].clientY - start.clientY;
      if (Math.abs(dx) > Math.max(Math.abs(dy), 50)) showPick(state.selected - Math.sign(dx));
      start = null;
    });
    banner.addEventListener("keydown", event => {
      if (library.picks.length > 1 && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
        event.preventDefault();
        showPick(state.selected + (event.key === "ArrowRight" ? 1 : -1));
        $("[data-slide][aria-pressed=true]").focus({ preventScroll: true });
      }
    });
  }

  function bindControls() {
    $(".channels").innerHTML = Object.entries(categories).map(([key, label]) =>
      `<button data-filter="${key}">${icon(key)}<span>${label.slice(0, 2)}<span class="full">${label.slice(2)}</span></span></button>`).join("");
    state.query = search.value.trim();
    state.sort = $("[data-sort]").value;
    search.addEventListener("input", () => applyFilters({ query: search.value.trim() }, true));
    $("[data-sort]").addEventListener("change", event => applyFilters({ sort: event.target.value }));
    document.addEventListener("keydown", event => {
      if (dialog.open || settings.open || event.target === search || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === "/") {
        event.preventDefault();
        search.focus();
      }
    });
    document.addEventListener("click", event => {
      const button = event.target.closest("button") || event.target.closest(".entry")?.querySelector(".entry-open");
      if (!button) {
        if (event.target.closest("#today")) showDetail(library.picks[state.selected]);
        return;
      }
      const { itemId, save, filter, day, step, slide, calendar } = button.dataset;
      if (itemId) showDetail(library.byId.get(itemId));
      else if (button.matches("[data-deadlines]")) showDeadlines();
      else if (calendar) exportCalendar(library.byId.get(calendar));
      else if (save) {
        if (state.saved.has(save)) state.saved.delete(save);
        else state.saved.add(save);
        persist(savedKey, JSON.stringify([...state.saved]));
        updateSaved();
      } else if (step) showPick(state.selected + Number(step));
      else if (slide !== undefined) showPick(Number(slide));
      else if (button.matches("[data-reset]") || filter === "saved") {
        search.value = "";
        applyFilters({ query: "", date: "", officialOnly: false, filter: filter && state.filter !== "saved" ? "saved" : "all" }, true);
      } else if (filter) applyFilters({ filter });
      else if (button.matches("[data-official]")) applyFilters({ officialOnly: !state.officialOnly });
      else if (day) applyFilters({ date: day === state.date ? "" : day }, true);
      else if (button.matches("[data-more]")) {
        const from = state.limit;
        state.limit += pageSize;
        renderPage(from);
        $$(".entry-open")[from]?.focus({ preventScroll: true });
      }
    });
    window.addEventListener("storage", event => {
      if (event.key !== savedKey) return;
      state.saved = loadSaved();
      updateSaved();
    });
  }

  // Draw once at a fixed resolution. Only the orbital beacons animate after paint.
  function drawPlanet() {
    const canvas = $("#planet");
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const { width, height } = canvas;
    const pixels = ctx.createImageData(width, height);
    let seed = 371;
    function random() {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    }

    const field = Float32Array.from({ length: 256 * 256 }, random);
    function noise(x, y) {
      const column = Math.floor(x), row = Math.floor(y);
      const a = (row & 255) << 8, b = ((row + 1) & 255) << 8;
      const l = column & 255, r = (column + 1) & 255;
      const u = x - column, v = y - row;
      return (field[a+l] * (1-u) + field[a+r] * u) * (1-v)
        + (field[b+l] * (1-u) + field[b+r] * u) * v;
    }
    // The rim is a circular arc. Foreshortening increases towards the horizon.
    for (let y = 0; y < height; y++) {
      for (let x = 180; x < width; x++) {
        const i = (y * width + x) * 4;
        const dx = x - 1390, dy = y - 1410;
        const depth = 1300 - Math.sqrt(dx * dx + dy * dy);
        const light = Math.exp(-Math.pow((x - 965) / 330, 2));
        const glow = (.34 + light) * Math.exp(-Math.abs(depth) / 63);
        const rim = (.38 + light) * Math.exp(-Math.abs(depth) / 4);
        const grain = random();
        let blue = 0, violet = 0, white = 0;
        if (depth >= 0) {
          const u = x - depth * .55;
          const v = Math.sqrt(depth) * 28;
          const hills = noise(u / 89, v / 71) * .4 + noise(u / 29, v / 27) * .25
            + noise(u / 9, v / 8) * .17 + noise(u / 3, v / 4) * .12 + grain * .06;
          const clouds = Math.abs(hills - .48) * 6;
          const lum = Math.exp(-depth / 81);
          blue = lum * (14 + 135 * clouds);
          violet = blue * light * .65;
          if (hills > .55 && grain > .82) white = (hills - .55) * (grain - .82) * 6500 * lum;
        } else {
          const dust = noise(x / 156, y / 87) * .6 + noise(x / 50, y / 32) * .4;
          violet = glow * dust * 70;
          blue = dust * 32;
          if (grain > .997) white = 220 * random();
        }
        const bloom = light * Math.exp(-Math.abs(depth) / 16);
        white += 145 * rim + grain * 5;
        pixels.data[i] = 8 + violet + 32 * glow + blue * .3 + 135 * bloom + white;
        pixels.data[i+1] = 9 + violet * .42 + 19 * glow + blue * .29 + 77 * bloom + white;
        pixels.data[i+2] = 19 + violet + 86 * glow + blue + 215 * bloom + white;
        pixels.data[i+3] = 255;
      }
    }
    ctx.putImageData(pixels, 0, 0);
    ctx.globalCompositeOperation = "lighter";
    function flare(x, y, rx, ry, color) {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(rx, ry);
      const fill = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      fill.addColorStop(0, color);
      fill.addColorStop(1, "transparent");
      ctx.fillStyle = fill;
      ctx.fillRect(-1, -1, 2, 2);
      ctx.restore();
    }
    flare(965, 181, 140, 75, "#803e95");
    flare(965, 181, 205, 1.8, "#b795ec");
    flare(965, 181, 33, 22, "#ffeafe");
    flare(965, 181, 1.4, 53, "#d1afff");
  }

  function applyData(data) {
    library = buildLibrary(data);
    lastUpdatedAt = library.meta?.updatedAt || "";
    renderOverview();
    renderTrend();
    renderDeadlines();
    updateSaved();
    renderResults();
  }

  async function refreshData() {
    if (refreshing || location.protocol === "file:") return;
    refreshing = true;
    try {
      const data = await loadData();
      if (!data || !Array.isArray(data.items)) return;
      const nextAt = data.meta?.updatedAt || "";
      if ((nextAt && nextAt !== lastUpdatedAt) || data.items.length !== library.items.length) {
        applyData(data);
      }
    } catch {
      /* Keep the last good data if the refresh request fails. */
    } finally {
      refreshing = false;
    }
  }

  async function init() {
    if (initAppearance() === false) return;
    try {
      library = buildLibrary(await loadData());
      lastUpdatedAt = library.meta?.updatedAt || "";
    } catch {
      $(".loading").innerHTML = '日报数据暂时不可用。<button class="primary">重新加载</button>';
      $(".loading button").onclick = () => location.reload();
      return;
    }
    renderOverview();
    renderTrend();
    renderDeadlines();
    tick();
    setInterval(tick, 1000);
    bindShowcase();
    bindControls();
    updateSaved();
    renderResults();
    $(".loading").remove();
    $(".overview").hidden = $(".workspace").hidden = false;
    setInterval(() => {
      if (document.visibilityState === "visible") void refreshData();
    }, 60_000);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") void refreshData();
    });
  }

  init();
})();
