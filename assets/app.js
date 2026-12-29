(() => {
  "use strict";

  document.documentElement.classList.add("js");

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const MONTH_DAY = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
  });

  const FILTERS = [
    { id: "all", label: "全部" },
    { id: "offer", label: "羊毛" },
    { id: "student", label: "学生" },
    { id: "new_user", label: "新用户" },
    { id: "free_tier", label: "免费层" },
    { id: "limited", label: "限时" },
    { id: "cn", label: "国内" },
    { id: "global", label: "海外" },
    { id: "community", label: "中转站" },
    { id: "news", label: "资讯" },
    { id: "saved", label: "收藏" },
  ];

  const CATEGORY_LABELS = {
    student: "学生认证",
    free_quota: "免费额度",
    new_user: "新用户",
    limited: "限时活动",
    free_tier: "免费层",
    cloud: "云资源",
    community: "社区线索",
    model: "模型发布",
    industry: "行业动态",
    research: "研究前沿",
    tool: "工具更新",
    policy: "政策监管",
  };

  let DATA = null;
  let MARKET = null;
  let OPPORTUNITY = null;
  let revealObserver = null;
  let toastTimer = null;
  let searchTimer = null;
  let liveApiAvailable = null;
  let livePolling = false;
  let manualRefreshing = false;
  let lastStatusError = null;
  let lastKnownStatus = null;

  const state = {
    filter: "all",
    query: "",
    sort: "latest",
    hideExpired: true,
    visible: 12,
    saved: readSaved(),
  };

  function readSaved() {
    try {
      const raw = localStorage.getItem("ai-wool-daily:saved");
      const parsed = raw ? JSON.parse(raw) : [];
      return new Set(Array.isArray(parsed) ? parsed.filter(Boolean) : []);
    } catch {
      return new Set();
    }
  }

  function persistSaved() {
    try {
      localStorage.setItem("ai-wool-daily:saved", JSON.stringify([...state.saved]));
    } catch {
      // Private mode or storage disabled: bookmarks still work for this page view.
    }
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function safeUrl(value) {
    try {
      const url = new URL(String(value || ""), window.location.href);
      if (url.protocol === "http:" || url.protocol === "https:") return url.href;
    } catch {
      // Invalid URL.
    }
    return "#";
  }

  function icon(name, className = "") {
    return `<svg${className ? ` class="${className}"` : ""} aria-hidden="true"><use href="#icon-${name}"></use></svg>`;
  }

  function categoryLabel(item) {
    return item.categoryLabel || CATEGORY_LABELS[item.category] || "资讯";
  }

  function regionLabel(region) {
    if (region === "cn") return "国内";
    if (region === "global") return "海外";
    return "其他";
  }

  function formatDay(iso) {
    if (!iso) return "--";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "--";
    return MONTH_DAY.format(date).replace(/\//g, ".");
  }

  function relativeTime(rawOrMs) {
    const iso = typeof rawOrMs === "number" ? new Date(rawOrMs).toISOString() : rawOrMs;
    if (!iso) return "时间未知";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "时间未知";
    const diff = Date.now() - date.getTime();
    if (diff < 60_000) return "刚刚";
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
    if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
    if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
    return formatDay(iso);
  }

  function deadlineInfo(item) {
    if (!item.deadline) return null;
    const end = new Date(`${item.deadline}T23:59:59+08:00`).getTime();
    if (Number.isNaN(end)) return null;
    const days = Math.ceil((end - Date.now()) / 86_400_000);
    if (days < 0) return { label: "已截止", className: "is-over", urgent: false, expired: true };
    if (days === 0) return { label: "今天截止", className: "is-urgent", urgent: true, expired: false };
    if (days <= 3) return { label: `剩 ${days} 天`, className: "is-urgent", urgent: true, expired: false };
    return { label: `剩 ${days} 天`, className: "", urgent: false, expired: false };
  }

  function isExpired(item) {
    return Boolean(deadlineInfo(item)?.expired);
  }

  function sourceBadge(item) {
    if (item.sourceType === "official") {
      return `<span class="badge badge-official">${icon("shield")}官方</span>`;
    }
    if (item.sourceType === "community") {
      return `<span class="badge badge-community">${icon("warning")}社区线索</span>`;
    }
    if (item.verified === false) {
      return `<span class="badge badge-unverified">待核实</span>`;
    }
    return `<span class="badge badge-media">媒体</span>`;
  }

  function matchesFilter(item, filter) {
    if (filter === "all") return true;
    if (filter === "offer") return item.type === "offer";
    if (filter === "student") return item.category === "student";
    if (filter === "new_user") return item.category === "new_user";
    if (filter === "free_tier") return item.category === "free_tier";
    if (filter === "limited") return item.category === "limited";
    if (filter === "cn") return item.region === "cn";
    if (filter === "global") return item.region !== "cn";
    if (filter === "community") return item.type === "community";
    if (filter === "news") return item.type === "news";
    if (filter === "saved") return state.saved.has(item.id);
    return true;
  }

  function matchesQuery(item, query) {
    if (!query) return true;
    const haystack = [
      item.title,
      item.summary,
      item.source,
      item.sourceDetail,
      item.value,
      item.valueNote,
      item.categoryLabel,
      categoryLabel(item),
      regionLabel(item.region),
      ...(item.tags || []),
      ...(item.eligibility || []),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return query
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
      .every((token) => haystack.includes(token));
  }

  function sortItems(items) {
    const sorted = [...items];
    if (state.sort === "latest") {
      sorted.sort((a, b) => sortTime(b) - sortTime(a));
    } else if (state.sort === "deadline") {
      sorted.sort((a, b) => {
        const aTime = a.deadline ? new Date(`${a.deadline}T23:59:59+08:00`).getTime() : Infinity;
        const bTime = b.deadline ? new Date(`${b.deadline}T23:59:59+08:00`).getTime() : Infinity;
        if (aTime !== bTime) return aTime - bTime;
        return (b.score || 0) - (a.score || 0);
      });
    } else if (state.sort === "official") {
      const rank = { official: 0, community: 2, media: 1 };
      sorted.sort((a, b) => {
        const aRank = a.curated ? -1 : (rank[a.sourceType] ?? 1);
        const bRank = b.curated ? -1 : (rank[b.sourceType] ?? 1);
        if (aRank !== bRank) return aRank - bRank;
        return (b.score || 0) - (a.score || 0);
      });
    } else {
      sorted.sort((a, b) => {
        const scoreDiff = (b.score || 0) - (a.score || 0);
        if (scoreDiff !== 0) return scoreDiff;
        return sortTime(b) - sortTime(a);
      });
    }
    return sorted;
  }

  function sortTime(item) {
    const raw = item?.publishedAt || item?.firstSeenAt || item?.discoveredAt;
    const ms = raw ? new Date(raw).getTime() : NaN;
    return Number.isFinite(ms) ? ms : 0;
  }

  function featuredItems() {
    const byTime = (a, b) => {
      const diff = sortTime(b) - sortTime(a);
      if (diff !== 0) return diff;
      const firstDiff = String(b.firstSeenAt || "").localeCompare(String(a.firstSeenAt || ""));
      if (firstDiff !== 0) return firstDiff;
      return (b.score || 0) - (a.score || 0);
    };
    const all = DATA?.featured || [];
    // `featured` is strictly newest-first by publishedAt (legacy payloads may
    // mix order, so sorting here is both idempotent and backwards-safe).
    return [...all].sort(byTime);
  }

  function latestFeedItems() {
    const list = Array.isArray(DATA?.latest) && DATA.latest.length
      ? DATA.latest
      : DATA?.items || [];
    return [...list].sort((a, b) => sortTime(b) - sortTime(a));
  }

  function itemKindLabel(item) {
    if (item.type === "news") return "快讯";
    if (item.type === "community") return item.value && item.value !== "线索" ? item.value : "线索";
    return item.value || "福利";
  }

  function getFilteredItems() {
    return sortItems(
      DATA.items.filter(
        (item) =>
          matchesFilter(item, state.filter) &&
          matchesQuery(item, state.query) &&
          (!state.hideExpired || !isExpired(item)),
      ),
    );
  }

  function renderHero() {
    const { meta, featured, offers, picks } = DATA;
    const top =
      (Array.isArray(picks) && picks[0]) ||
      offers.find((item) => item.curated && item.featured) ||
      offers.find((item) => item.curated) ||
      featured[0] ||
      offers[0];
    const heroCard = $("#heroCard");
    if (heroCard && top) {
      const info = deadlineInfo(top);
      heroCard.innerHTML = `
        <div class="pick-top">
          <span>TODAY'S TOP PICK</span>
          <span class="pick-live">${top.verified === false ? "待核实" : "官方核验"}</span>
        </div>
        <div class="pick-value">${escapeHtml(top.value || "免费")}</div>
        <div class="pick-value-note">${escapeHtml(top.valueNote || "以官方页面为准")}</div>
        <h2 class="pick-title">${escapeHtml(top.title)}</h2>
        <p class="pick-summary">${escapeHtml(top.summary)}</p>
        <div class="pick-footer">
          <div class="pick-meta">
            <strong>${escapeHtml(top.source || "官方来源")}</strong>
            <span>${info ? info.label : "长期 / 以官网为准"}</span>
          </div>
          <a class="pick-link" href="${safeUrl(top.url)}" target="_blank" rel="noopener noreferrer nofollow">
            查看官方
            ${icon("arrow")}
          </a>
        </div>
      `;
    }

    const issueDate = $("#issueDate");
    const updateLabel = $("#updateLabel");
    if (issueDate) issueDate.textContent = `${meta.edition} / ${meta.weekday}`;
    if (updateLabel) {
      updateLabel.textContent = `更新于 ${meta.updatedLabel}${liveApiAvailable ? " · 每小时自动抓取" : ""}`;
    }

    const stats = $("#heroStats");
    if (stats) {
      const values = [
        [meta.stats.total, "今日情报"],
        [meta.stats.official, "官方来源"],
        [meta.stats.student, "学生福利"],
        [meta.stats.community, "中转站线索"],
      ];
      stats.innerHTML = values
        .map(
          ([value, label]) => `
            <div class="stat">
              <span class="stat-value">${Number(value) || 0}</span>
              <span class="stat-label">${label}</span>
            </div>`,
        )
        .join("");
    }

    const footerYear = $("#footerYear");
    const footerUpdated = $("#footerUpdated");
    const footerNext = $("#footerNext");
    if (footerYear) footerYear.textContent = String(new Date().getFullYear());
    if (footerUpdated) footerUpdated.textContent = meta.updatedLabel;
    if (footerNext) footerNext.textContent = meta.nextUpdateLabel;
  }

  function renderDeadlines() {
    const track = $("#deadlineTrack");
    if (!track) return;
    const items = DATA.expiring || [];
    if (!items.length) {
      track.innerHTML = `<span class="deadline-item">近期没有即将截止的福利，慢慢看。</span>`;
      return;
    }
    track.innerHTML = items
      .slice(0, 6)
      .map((item) => {
        const info = deadlineInfo(item);
        if (!info) return "";
        return `
          <a class="deadline-item" href="${safeUrl(item.url)}" target="_blank" rel="noopener noreferrer nofollow">
            <span class="deadline-days ${info.urgent ? "is-urgent" : ""}">${info.label}</span>
            <span class="deadline-title">${escapeHtml(item.title)}</span>
          </a>`;
      })
      .join("");
  }

  function renderFeatured() {
    const grid = $("#featuredGrid");
    if (!grid) return;
    const items = featuredItems();
    if (!items.length) {
      grid.innerHTML = `<div class="empty-state"><strong>最新精选正在整理。</strong><p>脚本抓取完成后会自动更新到这里。</p></div>`;
      const latestListEmpty = $("#latestList");
      if (latestListEmpty) latestListEmpty.innerHTML = "";
      return;
    }
    const variants = [
      "featured-card--lead featured-card--dark",
      "featured-card--small featured-card--orange",
      "featured-card--small featured-card--lime",
      "featured-card--wide featured-card--blue",
    ];
    grid.innerHTML = items
      .slice(0, 4)
      .map((item, index) => {
        const info = deadlineInfo(item);
        const className = variants[index] || "featured-card--wide featured-card--cream";
        const timeLabel = relativeTime(sortTime(item));
        return `
          <a class="featured-card ${className} reveal" href="${safeUrl(item.url)}" target="_blank" rel="noopener noreferrer nofollow">
            <span class="fc-watermark" aria-hidden="true">${escapeHtml(itemKindLabel(item).slice(0, 1))}</span>
            <div class="fc-top">
              <span class="fc-type">${escapeHtml(categoryLabel(item))} · ${escapeHtml(regionLabel(item.region))}</span>
              <span class="fc-time">${escapeHtml(timeLabel)}</span>
            </div>
            <h3 class="fc-title">${escapeHtml(item.title)}</h3>
            <p class="fc-summary">${escapeHtml(item.summary)}</p>
            <div class="fc-bottom">
              <div>
                <div class="fc-value">${escapeHtml(itemKindLabel(item))}</div>
                <span class="fc-value-note">${escapeHtml(item.sourceDetail || item.source || "")}</span>
              </div>
              <span class="fc-arrow">${icon("arrow")}</span>
            </div>
            ${info ? `<span class="fc-deadline">${icon("clock")} ${info.label}</span>` : ""}
          </a>`;
      })
      .join("");

    const latestList = $("#latestList");
    if (latestList) {
      latestList.innerHTML = latestFeedItems()
        .slice(0, 12)
        .map((item) => {
          const tag = item.type === "news" ? "快讯" : item.type === "community" ? "社区线索" : categoryLabel(item);
          return `
            <a class="latest-row" href="${safeUrl(item.url)}" target="_blank" rel="noopener noreferrer nofollow">
              <span class="latest-tag ${item.type === "community" ? "is-community" : item.type === "offer" ? "is-offer" : ""}">${escapeHtml(tag)}</span>
              <span class="latest-title">${escapeHtml(item.title)}</span>
              <span class="latest-source">${escapeHtml(item.sourceDetail || item.source || "")}</span>
              <span class="latest-time" title="${escapeHtml(item.publishedAt || "")}">${escapeHtml(relativeTime(sortTime(item)))}</span>
            </a>`;
        })
        .join("");
    }
  }

  function renderMarket() {
    const board = $("#marketBoard");
    if (!board) return;
    const market = MARKET;
    if (!market) {
      board.innerHTML = `<p class="market-loading">AI 消费风向数据暂未加载。</p>`;
      return;
    }
    const updated = $("#marketUpdated");
    if (updated) updated.textContent = `数据截至 ${market.updatedAt || "--"}`;

    const kpis = (market.kpis || [])
      .map(
        (kpi) => `
          <div class="market-kpi">
            <span class="mk-label">${escapeHtml(kpi.label)}</span>
            <div class="mk-value">${escapeHtml(kpi.value)}<span class="mk-unit">${escapeHtml(kpi.unit)}</span></div>
            <span class="mk-delta">${escapeHtml(kpi.delta)}</span>
            <div class="mk-source"><a href="${safeUrl(kpi.url)}" target="_blank" rel="noopener noreferrer nofollow">${escapeHtml(kpi.source)}</a> · ${escapeHtml(kpi.date)}</div>
          </div>`,
      )
      .join("");

    const spend = market.spend || {};
    const spendRows = (spend.items || [])
      .map((item) => {
        const share = Math.max(0, Math.min(100, Number(item.share) || 0));
        return `
          <div class="spend-row">
            <div class="spend-top">
              <span class="spend-name">${escapeHtml(item.name)}</span>
              <span class="spend-val">$${Number(item.value || 0).toFixed(1)}B · ${share}%</span>
            </div>
            <div class="spend-track"><i class="spend-fill" style="width:${share}%"></i></div>
            <span class="spend-note">${escapeHtml(item.note)}</span>
          </div>`;
      })
      .join("");

    const agent = market.agentShare || {};
    const agentShare = agent.label
      ? `
        <div class="agent-share">
          <span class="agent-share-label">${escapeHtml(agent.label)}</span>
          <div class="agent-bar">
            <span>${escapeHtml(agent.fromLabel)}</span>
            <div class="agent-track"><i style="width:${Math.max(0, Math.min(100, Number(agent.from) || 0))}%"></i></div>
            <b>${escapeHtml(agent.from)}%</b>
          </div>
          <div class="agent-bar agent-bar--to">
            <span>${escapeHtml(agent.toLabel)}</span>
            <div class="agent-track"><i style="width:${Math.max(0, Math.min(100, Number(agent.to) || 0))}%"></i></div>
            <b>${escapeHtml(agent.to)}%</b>
          </div>
          <span class="agent-share-source"><a href="${safeUrl(agent.url)}" target="_blank" rel="noopener noreferrer nofollow">${escapeHtml(agent.source)}</a> · ${escapeHtml(agent.date)}</span>
        </div>`
      : "";

    const signals = (market.signals || [])
      .map(
        (signal, index) => `
          <div class="signal-item">
            <span class="signal-rank">${String(index + 1).padStart(2, "0")}</span>
            <div class="signal-body">
              <div class="signal-top">
                <h4>${escapeHtml(signal.title)}</h4>
                <span class="signal-tag">${escapeHtml(signal.tag)}</span>
              </div>
              <p>${escapeHtml(signal.text)}</p>
              <span class="signal-meta">来源：<a href="${safeUrl(signal.url)}" target="_blank" rel="noopener noreferrer nofollow">${escapeHtml(signal.source)}</a> · ${escapeHtml(signal.date)}</span>
            </div>
          </div>`,
      )
      .join("");

    const forecasts = (market.forecasts || [])
      .map(
        (item) => `
          <div class="forecast-card">
            <span class="forecast-tag">${escapeHtml(item.tag)}</span>
            <div class="forecast-value">${escapeHtml(item.value)}</div>
            <div class="forecast-label">${escapeHtml(item.label)}</div>
            <p class="forecast-detail">${escapeHtml(item.detail)}</p>
            <span class="forecast-source"><a href="${safeUrl(item.url)}" target="_blank" rel="noopener noreferrer nofollow">${escapeHtml(item.source)}</a> · ${escapeHtml(item.date)}</span>
          </div>`,
      )
      .join("");

    const matrix = (market.matrix || [])
      .map(
        (row) => `
          <tr>
            <td data-label="领域">${escapeHtml(row.domain)}</td>
            <td data-label="当前消费信号">${escapeHtml(row.now)}</td>
            <td data-label="未来 2-3 年"><span class="matrix-kind">${escapeHtml(row.futureKind)}</span>${escapeHtml(row.future)}</td>
            <td data-label="依据"><a href="${safeUrl(row.url)}" target="_blank" rel="noopener noreferrer nofollow">${escapeHtml(row.source)}</a></td>
          </tr>`,
      )
      .join("");

    const sources = (market.sources || [])
      .map(
        (source) => `
          <span><a href="${safeUrl(source.url)}" target="_blank" rel="noopener noreferrer nofollow">${escapeHtml(source.name)}</a><span>${escapeHtml(source.date)}</span></span>`,
      )
      .join("");

    const price = market.priceNote || {};
    const priceNote = price.text
      ? `<div class="market-price-note"><strong>价格</strong><span>${escapeHtml(price.text)} <a href="${safeUrl(price.url)}" target="_blank" rel="noopener noreferrer nofollow">${escapeHtml(price.source)} · ${escapeHtml(price.date)}</a></span></div>`
      : "";

    board.innerHTML = `
      <div class="market-kpis">${kpis}</div>
      <div class="market-grid">
        <div class="market-panel">
          <div class="mp-head">
            <div>
              <span class="mp-kicker">SPEND</span>
              <h3>${escapeHtml(spend.title)}</h3>
            </div>
            <span class="mp-total">${escapeHtml(spend.total)}</span>
          </div>
          <p class="mp-sub">${escapeHtml(spend.subtitle)}</p>
          <div class="spend-bars">${spendRows}</div>
          ${spend.takeaway ? `<p class="mp-takeaway">${escapeHtml(spend.takeaway)}</p>` : ""}
          ${agentShare}
          <p class="mp-sub mp-foot">来源：<a href="${safeUrl(spend.url)}" target="_blank" rel="noopener noreferrer nofollow">${escapeHtml(spend.source)}</a> · ${escapeHtml(spend.date)}</p>
        </div>
        <div class="market-panel">
          <div class="mp-head">
            <div>
              <span class="mp-kicker">SIGNAL</span>
              <h3>当前增速信号</h3>
            </div>
          </div>
          <div class="signal-list">${signals}</div>
        </div>
      </div>
      <div class="market-forecast-head">
        <div>
          <span class="mp-kicker">NEXT 2–3 YEARS</span>
          <h3>未来增势：机构怎么押注</h3>
        </div>
        <p>预测口径不同，仅用于看方向，不构成投资建议。</p>
      </div>
      <div class="market-forecasts">${forecasts}</div>
      <div class="market-panel market-matrix">
        <div class="mp-head">
          <div>
            <span class="mp-kicker">MATRIX</span>
            <h3>领域矩阵：当前 vs 未来</h3>
          </div>
        </div>
        <div class="matrix-scroll">
          <table class="matrix-table">
            <thead>
              <tr><th>领域</th><th>当前消费信号</th><th>未来 2-3 年</th><th>依据</th></tr>
            </thead>
            <tbody>${matrix}</tbody>
          </table>
        </div>
      </div>
      ${priceNote}
      <div class="market-sources">
        <span class="mp-kicker">SOURCES</span>
        <div class="market-source-list">${sources}</div>
        <p class="market-note">${escapeHtml(market.note)}</p>
      </div>`;
  }

  function renderOpportunity() {
    const board = $("#opportunityBoard");
    if (!board) return;
    const market = OPPORTUNITY;
    if (!market) {
      board.innerHTML = `<p class="market-loading">AI 机会风向数据暂未加载。</p>`;
      return;
    }
    const updated = $("#opportunityUpdated");
    if (updated) updated.textContent = `数据截至 ${market.updatedAt || "--"}`;

    const kpis = (market.kpis || [])
      .map(
        (kpi) => `
          <div class="market-kpi">
            <span class="mk-label">${escapeHtml(kpi.label)}</span>
            <div class="mk-value">${escapeHtml(kpi.value)}<span class="mk-unit">${escapeHtml(kpi.unit)}</span></div>
            <span class="mk-delta">${escapeHtml(kpi.delta)}</span>
            <div class="mk-source"><a href="${safeUrl(kpi.url)}" target="_blank" rel="noopener noreferrer nofollow">${escapeHtml(kpi.source)}</a> · ${escapeHtml(kpi.date)}</div>
          </div>`,
      )
      .join("");

    const lanes = (market.lanes || [])
      .map(
        (lane) => `
          <div class="lane-item">
            <div class="lane-stat">${escapeHtml(lane.stat)}</div>
            <div class="lane-body">
              <h4>${escapeHtml(lane.title)}</h4>
              <p>${escapeHtml(lane.text)}</p>
              <span class="lane-source"><a href="${safeUrl(lane.url)}" target="_blank" rel="noopener noreferrer nofollow">${escapeHtml(lane.source)}</a> · ${escapeHtml(lane.date)}</span>
            </div>
          </div>`,
      )
      .join("");

    const rows = (market.rows || [])
      .map(
        (row) => `
          <tr>
            <td data-label="行业 / 领域">${escapeHtml(row.industry)}</td>
            <td data-label="需求变化">${escapeHtml(row.change)}</td>
            <td data-label="普通人的切入点">${escapeHtml(row.chance)}</td>
            <td data-label="依据"><a href="${safeUrl(row.url)}" target="_blank" rel="noopener noreferrer nofollow">${escapeHtml(row.source)}</a></td>
          </tr>`,
      )
      .join("");

    const trends = (market.trends || [])
      .map(
        (item) => `
          <div class="forecast-card">
            <span class="forecast-tag">${escapeHtml(item.kind)}</span>
            <div class="forecast-value">${escapeHtml(item.value)}</div>
            <div class="forecast-label">${escapeHtml(item.label)}</div>
            <p class="forecast-detail">${escapeHtml(item.detail)}</p>
            <span class="forecast-source"><a href="${safeUrl(item.url)}" target="_blank" rel="noopener noreferrer nofollow">${escapeHtml(item.source)}</a> · ${escapeHtml(item.date)}</span>
          </div>`,
      )
      .join("");

    const actions = (market.actions || [])
      .map(
        (action) => `
          <div class="action-card">
            <h4>${escapeHtml(action.title)}</h4>
            <p>${escapeHtml(action.text)}</p>
            <span class="action-source"><a href="${safeUrl(action.url)}" target="_blank" rel="noopener noreferrer nofollow">${escapeHtml(action.source)}</a> · ${escapeHtml(action.date)}</span>
          </div>`,
      )
      .join("");

    const sources = (market.sources || [])
      .map(
        (source) => `
          <span><a href="${safeUrl(source.url)}" target="_blank" rel="noopener noreferrer nofollow">${escapeHtml(source.name)}</a><span>${escapeHtml(source.date)}</span></span>`,
      )
      .join("");

    board.innerHTML = `
      <div class="market-kpis">${kpis}</div>
      <div class="market-grid">
        <div class="market-panel">
          <div class="mp-head">
            <div><h3>机会流向</h3></div>
          </div>
          <div class="lane-list">${lanes}</div>
        </div>
        <div class="market-panel market-actions">
          <div class="mp-head">
            <div><h3>怎么切入</h3></div>
          </div>
          <div class="action-grid">${actions}</div>
        </div>
      </div>
      <div class="market-panel market-matrix">
        <div class="mp-head">
          <div><h3>哪些行业在涨</h3></div>
        </div>
        <div class="matrix-scroll">
          <table class="matrix-table">
            <thead>
              <tr><th>行业 / 领域</th><th>需求变化</th><th>普通人的切入点</th><th>依据</th></tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </div>
      <div class="market-forecast-head">
        <div><h3>未来增势</h3></div>
        <p>预测与招聘数据仅用于看方向。</p>
      </div>
      <div class="market-forecasts">${trends}</div>
      <div class="market-sources">
        <h3 class="market-sources-title">来源</h3>
        <div class="market-source-list">${sources}</div>
        <p class="market-note">${escapeHtml(market.note)}</p>
      </div>`;
  }

  function renderChips() {
    const container = $("#filterChips");
    if (!container) return;
    container.innerHTML = FILTERS.map((filter) => {
      const count = DATA.items.filter((item) => matchesFilter(item, filter.id)).length;
      return `
        <button class="chip ${state.filter === filter.id ? "is-active" : ""}" type="button" role="tab"
          aria-selected="${state.filter === filter.id}" data-filter="${filter.id}">
          ${filter.label}<span class="chip-count">${count}</span>
        </button>`;
    }).join("");
  }

  function renderFeed() {
    const list = $("#feedList");
    const empty = $("#emptyState");
    const loadMore = $("#loadMore");
    const resultCount = $("#resultCount");
    const activeFilter = $("#activeFilter");
    if (!list) return;

    const filtered = getFilteredItems();
    const visible = filtered.slice(0, state.visible);
    list.innerHTML = visible.map(renderFeedItem).join("");
    const hasItems = filtered.length > 0;
    if (empty) empty.hidden = hasItems;
    if (loadMore) {
      loadMore.hidden = filtered.length <= state.visible;
      loadMore.textContent = `加载更多（还有 ${Math.max(0, filtered.length - state.visible)} 条）`;
    }
    if (resultCount) {
      resultCount.textContent = hasItems
        ? `显示 ${visible.length} / ${filtered.length} 条`
        : "0 条结果";
    }
    if (activeFilter) {
      const label = FILTERS.find((filter) => filter.id === state.filter)?.label || "全部";
      activeFilter.textContent = state.query ? `搜索“${state.query}”` : `筛选：${label}`;
    }
    observeReveals();
  }

  function renderFeedItem(item) {
    const info = deadlineInfo(item);
    const isNews = item.type === "news";
    const isCommunity = item.type === "community";
    const isOffer = item.type === "offer";
    const value = item.value || (isNews ? "NEWS" : isCommunity ? "社区" : "线索");
    const valueNote = item.valueNote || (isNews ? "AI 资讯" : isCommunity ? "第三方 · 高风险" : "自动发现 · 待核实");
    const valueClass = item.category === "student" ? "is-student" : isCommunity ? "is-community" : isNews ? "is-news" : "";
    const saved = state.saved.has(item.id);
    const source = item.sourceDetail || item.source || "未知来源";
    return `
      <article class="feed-item reveal" data-id="${escapeHtml(item.id)}">
        <div class="value-box ${valueClass}">
          <span class="v">${escapeHtml(value)}</span>
          <span class="n">${escapeHtml(valueNote)}</span>
        </div>
        <div class="item-body">
          <div class="item-meta">
            ${sourceBadge(item)}
            <span>${escapeHtml(source)}</span>
            <span class="sep">/</span>
            <span>${escapeHtml(relativeTime(item.publishedAt))}</span>
            <span class="sep">/</span>
            <span>${escapeHtml(regionLabel(item.region))}</span>
            ${isCommunity ? `<span class="sep">/</span><span>${escapeHtml(item.risk === "high" ? "高风险" : "需核实")}</span>` : ""}
          </div>
          <h3 class="item-title">
            <a href="${safeUrl(item.url)}" target="_blank" rel="noopener noreferrer nofollow">${escapeHtml(item.title)}</a>
          </h3>
          <p class="item-summary">${escapeHtml(item.summary)}</p>
          ${isOffer && info ? `<div class="item-tags"><span class="deadline-pill ${info.className}">${info.label}</span></div>` : ""}
          <div class="item-footer">
            <div class="item-actions">
              <a class="text-link" href="${safeUrl(item.url)}" target="_blank" rel="noopener noreferrer nofollow">
                ${isOffer ? "查看官方" : isCommunity ? "查看社区原帖" : "查看原文"}
                ${icon("arrow")}
              </a>
            </div>
            <button class="save-btn ${saved ? "is-saved" : ""}" type="button" data-save-id="${escapeHtml(item.id)}"
              aria-label="${saved ? "取消收藏" : "收藏"}：${escapeHtml(item.title)}" aria-pressed="${saved}">
              ${icon(saved ? "bookmark-filled" : "bookmark")}
            </button>
          </div>
        </div>
      </article>`;
  }

  function renderSidebar() {
    const sideAlerts = $("#sideAlerts");
    if (sideAlerts) {
      sideAlerts.innerHTML = (DATA.alerts || [])
        .slice(0, 3)
        .map(
          (alert) => `
            <div class="alert-mini">
              <span class="verdict">${escapeHtml(alert.verdict)}</span>
              <strong>${escapeHtml(alert.title)}</strong>
            </div>`,
        )
        .join("");
    }

    const sideSources = $("#sideSources");
    if (sideSources) {
      sideSources.innerHTML = (DATA.sources || [])
        .slice(0, 10)
        .map(
          (source) => `
            <span class="source-pill" title="${escapeHtml(source.error || "抓取成功")}">
              <i class="source-dot ${source.ok ? "" : "is-fail"}"></i>${escapeHtml(source.name)}
            </span>`,
        )
        .join("");
    }
  }

  function renderRelays() {
    const grid = $("#relayGrid");
    if (!grid) return;
    const relays = DATA.relays || [];
    if (!relays.length) {
      grid.innerHTML = `
        <div class="relay-card">
          <div class="relay-top"><span class="relay-risk">高风险 · 第三方</span><span class="relay-status">暂无</span></div>
          <h3 class="relay-name">今天没有抓到新的中转站线索</h3>
          <p class="relay-claim">社区清单可能暂时不可达，稍后再看。</p>
        </div>`;
      return;
    }
    grid.innerHTML = relays
      .slice(0, 8)
      .map(
        (relay) => `
          <article class="relay-card reveal">
            <div class="relay-top">
              <span class="relay-risk">高风险 · 第三方</span>
              <span class="relay-status">${escapeHtml(relay.status || "未标注")}</span>
            </div>
            <h3 class="relay-name">${escapeHtml(relay.name)}</h3>
            <div class="relay-domain">${escapeHtml(relay.domain || "域名未标注")}</div>
            <p class="relay-claim">${escapeHtml(relay.claim || "额度以社区清单为准")}</p>
            <div class="relay-models">${escapeHtml(relay.models || "模型列表见来源")}</div>
            <div class="relay-foot">
              <span>来源：${escapeHtml(relay.source)}</span>
              <a href="${safeUrl(relay.sourceUrl)}" target="_blank" rel="noopener noreferrer nofollow">社区清单 ${icon("arrow")}</a>
            </div>
          </article>`,
      )
      .join("");
  }

  function diverseNews(items, count) {
    const picked = [];
    const seen = new Set();
    for (const item of items) {
      const key = item.sourceDetail || item.source || "unknown";
      if (seen.has(key)) continue;
      seen.add(key);
      picked.push(item);
      if (picked.length >= count) return picked;
    }
    for (const item of items) {
      if (picked.includes(item)) continue;
      picked.push(item);
      if (picked.length >= count) break;
    }
    return picked;
  }

  function renderNews() {
    const grid = $("#newsGrid");
    if (!grid) return;
    const news = diverseNews(DATA.news || [], 6);
    if (!news.length) {
      grid.innerHTML = `<div class="empty-state"><strong>今天还没有抓到 AI 快讯。</strong><p>稍后再刷新看看。</p></div>`;
      return;
    }
    grid.innerHTML = news
      .map(
        (item) => `
          <article class="news-item reveal">
            <div class="news-date">
              <strong>${escapeHtml(formatDay(item.publishedAt).slice(0, 2))}</strong>
              ${escapeHtml(formatDay(item.publishedAt).slice(3))}
            </div>
            <div>
              <span class="news-source">${escapeHtml(item.sourceDetail || item.source || "AI News")} · ${escapeHtml(relativeTime(item.publishedAt))}</span>
              <h3 class="news-title">
                <a href="${safeUrl(item.url)}" target="_blank" rel="noopener noreferrer nofollow">${escapeHtml(item.title)}</a>
              </h3>
            </div>
          </article>`,
      )
      .join("");
  }

  function renderAlerts() {
    const grid = $("#alertsGrid");
    if (!grid) return;
    grid.innerHTML = (DATA.alerts || [])
      .map(
        (alert) => `
          <article class="alert-card reveal">
            <span class="verdict">${escapeHtml(alert.verdict)}</span>
            <h3>${escapeHtml(alert.title)}</h3>
            <p>${escapeHtml(alert.summary)}</p>
            <a href="${safeUrl(alert.url)}" target="_blank" rel="noopener noreferrer nofollow">
              查看来源 ${icon("arrow")}
            </a>
          </article>`,
      )
      .join("");
  }

  function renderSources() {
    const grid = $("#sourceGrid");
    if (!grid) return;
    grid.innerHTML = (DATA.sources || [])
      .slice(0, 20)
      .map(
        (source) => `
          <span class="source-chip" title="${escapeHtml(source.error || "抓取成功")}">
            <i class="source-dot ${source.ok ? "" : "is-fail"}"></i>${escapeHtml(source.name)}
          </span>`,
      )
      .join("");
  }

  function observeReveals() {
    const elements = $$(".reveal:not(.is-visible)");
    if (!elements.length) return;
    if (!("IntersectionObserver" in window)) {
      elements.forEach((element) => element.classList.add("is-visible"));
      return;
    }
    if (!revealObserver) {
      revealObserver = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (entry.isIntersecting) {
              entry.target.classList.add("is-visible");
              revealObserver.unobserve(entry.target);
            }
          });
        },
        { rootMargin: "0px 0px -8% 0px", threshold: 0.02 },
      );
    }
    elements.forEach((element) => revealObserver.observe(element));
  }

  function showToast(message) {
    const toast = $("#toast");
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add("is-visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("is-visible"), 2600);
  }

  function toggleSave(id) {
    const item = DATA.items.find((entry) => entry.id === id);
    if (!item) return;
    if (state.saved.has(id)) {
      state.saved.delete(id);
      showToast("已取消收藏");
    } else {
      state.saved.add(id);
      showToast("已收藏，下次打开还在");
    }
    persistSaved();
    renderChips();
    renderFeed();
  }

  function applyFilter(filter, shouldScroll = false) {
    if (!FILTERS.some((entry) => entry.id === filter)) return;
    state.filter = filter;
    state.visible = 12;
    renderChips();
    renderFeed();
    if (shouldScroll) {
      const feed = $("#feed");
      if (feed) feed.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  function bindEvents() {
    const chips = $("#filterChips");
    if (chips) {
      chips.addEventListener("click", (event) => {
        const button = event.target.closest("[data-filter]");
        if (!button) return;
        applyFilter(button.dataset.filter);
      });
    }

    document.addEventListener("click", (event) => {
      const saveButton = event.target.closest("[data-save-id]");
      if (saveButton) {
        event.preventDefault();
        toggleSave(saveButton.dataset.saveId);
        return;
      }
      const filterLink = event.target.closest("a[data-filter]");
      if (filterLink) {
        event.preventDefault();
        applyFilter(filterLink.dataset.filter, true);
      }
    });

    const searchJump = $("#searchJump");
    if (searchJump) {
      searchJump.addEventListener("click", () => {
        const feed = $("#feed");
        if (feed) feed.scrollIntoView({ behavior: "smooth", block: "start" });
        const input = $("#searchInput");
        if (input) setTimeout(() => input.focus(), 350);
      });
    }

    const searchInput = $("#searchInput");
    if (searchInput) {
      searchInput.addEventListener("input", () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
          state.query = searchInput.value.trim();
          state.visible = 12;
          renderFeed();
        }, 140);
      });
    }

    const sortSelect = $("#sortSelect");
    if (sortSelect) {
      sortSelect.addEventListener("change", () => {
        state.sort = sortSelect.value;
        state.visible = 12;
        renderFeed();
      });
    }

    const expiredToggle = $("#expiredToggle");
    if (expiredToggle) {
      expiredToggle.addEventListener("click", () => {
        state.hideExpired = !state.hideExpired;
        expiredToggle.classList.toggle("is-on", state.hideExpired);
        expiredToggle.setAttribute("aria-pressed", String(state.hideExpired));
        expiredToggle.textContent = state.hideExpired ? "隐藏已截止" : "显示已截止";
        state.visible = 12;
        renderFeed();
      });
    }

    const loadMore = $("#loadMore");
    if (loadMore) {
      loadMore.addEventListener("click", () => {
        state.visible += 12;
        renderFeed();
      });
    }
  }

  function syncHeaderOffset() {
    const header = $(".site-header");
    if (!header) return;
    const apply = () => {
      document.documentElement.style.setProperty(
        "--header-h",
        `${Math.round(header.getBoundingClientRect().height)}px`,
      );
    };
    apply();
    if ("ResizeObserver" in window) {
      new ResizeObserver(apply).observe(header);
    } else {
      window.addEventListener("resize", apply);
    }
  }

  function renderAll() {
    renderHero();
    renderDeadlines();
    renderFeatured();
    renderMarket();
    renderOpportunity();
    renderChips();
    renderFeed();
    renderSidebar();
    renderRelays();
    renderNews();
    renderAlerts();
    renderSources();
    observeReveals();
  }

  async function loadData() {
    try {
      const response = await fetch(`./data/site.json?ts=${Date.now()}`, { cache: "no-store" });
      if (response.ok) {
        const json = await response.json();
        if (json && Array.isArray(json.items)) return json;
      }
    } catch {
      // Fall back to embedded script data (e.g. file:// or offline).
    }
    if (window.__SITE_DATA__) return window.__SITE_DATA__;
    throw new Error("data/site.json 加载失败");
  }

  async function fetchWithTimeout(url, options = {}, timeoutMs = 4500) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...options, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  function formatClock(iso) {
    if (!iso) return "--:--";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "--:--";
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone: "Asia/Shanghai",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(date);
  }

  function renderLiveStatus(status = lastKnownStatus) {
    const statusEl = $("#featuredStatus");
    const dot = $("#liveDot");
    const btn = $("#featuredRefreshBtn");
    const statusUp = liveApiAvailable !== false;

    if (dot) {
      dot.classList.toggle("is-updating", Boolean(status?.updating || manualRefreshing));
      dot.classList.toggle("is-error", Boolean(lastStatusError && !status?.updating));
    }
    if (btn) {
      btn.hidden = !statusUp;
      btn.disabled = Boolean(manualRefreshing || status?.updating);
      btn.textContent = manualRefreshing || status?.updating ? "抓取中…" : "立即抓取";
    }
    if (!statusEl) return;

    if (statusUp && (status?.updating || manualRefreshing)) {
      statusEl.textContent = "正在后台抓取最新情报，完成后自动更新本页…";
      return;
    }
    if (lastStatusError) {
      statusEl.textContent = lastStatusError;
      return;
    }
    if (statusUp && status) {
      const autoLabel = status.intervalMs
        ? `每 ${Math.max(1, Math.round(status.intervalMs / 60000))} 分钟抓取`
        : "每小时抓取";
      statusEl.textContent = `自动更新开启 · ${autoLabel} · 下次 ${formatClock(status.nextUpdateAt)}`;
    } else {
      const iso = DATA?.meta?.nextUpdateAt || DATA?.meta?.nextUpdateLabel || "";
      statusEl.textContent = `每小时自动更新 · 下次约 ${formatClock(iso)}`;
    }
  }

  async function applyFreshData(reason = "auto") {
    const next = await loadData();
    if (!next || !Array.isArray(next.items)) return false;
    const prevTop = featuredItems()[0]?.title || "";
    const prevTotal = DATA?.items?.length || 0;
    const unchanged =
      next.meta?.updatedAt &&
      next.meta.updatedAt === DATA?.meta?.updatedAt &&
      prevTotal === next.items.length;
    DATA = next;
    if (!unchanged || reason === "initial") renderAll();
    if (reason !== "initial") {
      const nextTop = featuredItems()[0]?.title || "";
      if (prevTop !== nextTop || prevTotal !== next.items.length) {
        showToast("已自动更新最新情报");
      }
    }
    return true;
  }

  async function checkForUpdates({ forceData = false } = {}) {
    if (livePolling || !DATA) return;
    livePolling = true;
    try {
      let status = null;
      if (liveApiAvailable !== false) {
        try {
          const res = await fetchWithTimeout(`./api/status?ts=${Date.now()}`, { cache: "no-store" });
          if (res.ok) {
            const payload = await res.json();
            if (payload && typeof payload.updating === "boolean") {
              status = payload;
              lastKnownStatus = status;
              liveApiAvailable = true;
              if (!status.lastError) lastStatusError = null;
            } else {
              liveApiAvailable = false;
            }
          } else {
            liveApiAvailable = false;
          }
        } catch {
          liveApiAvailable = false;
        }
      }
      renderLiveStatus(status);

      const serverUpdatedAt = status?.updatedAt || null;
      const dataChanged =
        Boolean(forceData) ||
        (serverUpdatedAt && serverUpdatedAt !== DATA.meta?.updatedAt);

      if (dataChanged && !status?.updating) {
        await applyFreshData("auto");
      } else if (liveApiAvailable === false && !status?.updating) {
        // Static hosting (GitHub Pages) has no /api/status: always pull
        // data/site.json bypassing the browser HTTP cache (GitHub Pages' own
        // CDN may still cache for up to ~10 min; changes then render in place).
        lastStatusError = null;
        renderLiveStatus(null);
        await applyFreshData("static");
      }
    } catch (error) {
      lastStatusError = `自动更新状态检查失败：${error.message}`;
      renderLiveStatus(null);
    } finally {
      livePolling = false;
    }
  }

  async function triggerManualRefresh() {
    if (manualRefreshing) return;
    manualRefreshing = true;
    renderLiveStatus({ updating: true });
    showToast("正在抓取最新情报…");
    let succeeded = false;
    try {
      const res = await fetchWithTimeout("./api/refresh", { method: "POST" }, 8000);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const beforeUpdatedAt = DATA?.meta?.updatedAt || "";
      const deadline = Date.now() + 150_000;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 3000));
        const statusRes = await fetchWithTimeout("./api/status", { cache: "no-store" }, 5000);
        if (!statusRes.ok) break;
        const status = await statusRes.json();
        lastKnownStatus = status;
        renderLiveStatus(status);
        if (!status.updating) {
          await applyFreshData("manual");
          lastStatusError = status.lastError ? `本次抓取提示：${status.lastError}` : null;
          succeeded = !status.lastError || status.updatedAt !== beforeUpdatedAt;
          if (status.updatedAt === beforeUpdatedAt && !status.lastError) {
            showToast("已检查数据源，暂无新内容");
          } else if (!succeeded) {
            showToast(status.lastError || "抓取失败，已保留原数据");
          }
          break;
        }
      }
    } catch (error) {
      const statusMatch = /HTTP (\d+)/.exec(error.message || "");
      const code = statusMatch ? Number(statusMatch[1]) : 0;
      if (code === 404 || code === 405) {
        // Static hosting (e.g. GitHub Pages) has no /api/refresh: the hourly
        // GitHub Actions job does the fetching, the page only re-reads data.
        liveApiAvailable = false;
        try {
          await applyFreshData("static");
          lastStatusError = null;
          showToast("线上为静态托管，已重新读取最新数据；自动抓取由 GitHub Actions 每小时执行");
        } catch (readError) {
          lastStatusError = "读取最新数据失败：" + (readError.message || readError);
          showToast("读取最新数据失败，请稍后重试");
        }
      } else {
        lastStatusError = "立即抓取失败（本地预览服务需在线）：" + error.message;
        showToast("立即抓取失败，请确认本地预览服务在运行");
      }
    } finally {
      manualRefreshing = false;
      renderLiveStatus();
      void checkForUpdates();
    }
    return succeeded;
  }

  function startAutoUpdateLoop() {
    const btn = $("#featuredRefreshBtn");
    if (btn) btn.addEventListener("click", triggerManualRefresh);

    void checkForUpdates({ forceData: true });
    let tick = 0;
    setInterval(() => {
      if (document.visibilityState === "hidden") return;
      tick += 1;
      // Local server: cheap /api/status poll every 30s; static hosting: pull
      // site.json every tick (30s) bypassing browser cache (CDN TTL still applies).
      const forceData = liveApiAvailable === false ? true : false;
      void checkForUpdates({ forceData });
    }, 30_000);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") void checkForUpdates();
    });
  }

  async function init() {
    syncHeaderOffset();
    try {
      DATA = await loadData();
      MARKET = window.__AI_CONSUMPTION__ || null;
      OPPORTUNITY = window.__AI_OPPORTUNITY__ || null;
      if (!DATA || !Array.isArray(DATA.items)) throw new Error("site data is empty");
      bindEvents();
      renderAll();
      startAutoUpdateLoop();
    } catch (error) {
      console.error(error);
      const heroCard = $("#heroCard");
      if (heroCard) {
        heroCard.innerHTML = `
          <div class="pick-top"><span>TODAY'S TOP PICK</span><span class="pick-live">加载失败</span></div>
          <div class="pick-value">!</div>
          <h2 class="pick-title">今日数据还没生成</h2>
          <p class="pick-summary">请先运行 <code>npm run update</code>，或稍后刷新页面。</p>`;
      }
      showToast("数据加载失败，请稍后刷新");
    }
  }

  init();
})();
