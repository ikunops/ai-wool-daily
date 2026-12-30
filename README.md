# AI 羊毛日报

每小时自动汇总**全球 + 国内**的 AI 免费额度、学生认证福利、新用户赠送、限时活动和社区中转站情报。官方来源优先，社区线索单独标注风险。

网站地址（部署后）：<https://ikunops.github.io/ai-wool-daily/>

## 这个站有什么

- **最新精选（`#featured`）**：4 张精选卡由抓取脚本自动汇总最新 AI 羊毛福利线索（自动发现的免费额度/赠送活动、社区真实免费福利线索、标题命中严格优惠规则的快讯，过滤纯提问帖并跨源合并同一活动），整组严格按发布时间 `publishedAt` 从新到旧排序（自动福利不足 4 条时才用人工精选补足并同样按时间排序）。下方最新列表汇总全部类型（含行业快讯）同样按 `publishedAt` 降序。本地预览服务后台抓取完成后，页面每 30 秒轮询 `/api/status` 并自动刷新；GitHub Pages 静态托管（无 `/api/status`）下页面每 30 秒直接拉取 `data/site.json`（绕过浏览器缓存；Pages CDN 自身缓存通常最长约 10 分钟），无需手动刷新页面。首屏大卡仍展示 `content/offers.json` 中的人工精选（`picks`）。
- **AI 消费风向**：一块深色数据看板，看 Token 烧向哪里——当前增速最快的领域、企业支出结构与未来 2-3 年增势。数据来自公开研究报告，手工维护，不参与自动抓取。
- **AI 机会风向**：另一块深色数据看板，汇总 AI 正在改变哪些行业的需求、哪些岗位在增长，以及普通人能从哪里切入。数据来自公开招聘平台与公开报告，手工维护，不参与自动抓取。两块看板分别呈现“钱/用量流向”和“人的机会”，互为补充。
- **全部情报**：可筛选、搜索、排序的福利与资讯列表（默认按「最新发布」排序，也可切换推荐 / 截止 / 官方优先）；支持收藏（localStorage）。
- **学生专区**：学生认证路线图、学生福利筛选、旧攻略避坑。
- **中转站雷达**：社区公开清单里的第三方中转站 / 公益站线索。只展示情报，不提供注册链接，不背书额度与安全性。
- **全球 AI 快讯**：官方博客、科技媒体、中文 AI 媒体的最新动态。
- **旧攻略避坑**：已经结束或容易被误读的福利（Cursor 学生年卡、ChatGPT Plus 学生免费活动、Mistral 免费 API、xAI 免费额度等）。
- **RSS / Sitemap**：`data/feed.xml`、`data/sitemap.xml`；构建时也会发布到站点根目录的 `/feed.xml`、`/sitemap.xml`。

## 每小时自动更新机制

更新逻辑在 `scripts/update.mjs`（`runUpdate()`），两个环境都会自动跑，不需要人工或模型代跑：

1. **本地预览服务（`npm run preview` / `npm start` → `scripts/serve.mjs`）**：
   - 直接以项目根目录提供页面和 `data/site.json`（不读旧的 `_site` 快照）。
   - 启动时若 `data/site.json` 缺失或超过 1 小时未更新，立即后台抓一次；之后每小时整点对齐自动抓取一次（间隔由 `config/sources.mjs` 的 `SITE.refreshHours` / `SITE.refreshMinutes` 控制，默认 1 小时）。
   - 接口：`GET /api/status` 查询下次抓取时间/正在抓取状态；`POST /api/refresh` 立即触发一次抓取（页面「立即抓取」按钮调用的就是它）。
   - 互斥与保护：同一时刻只跑一个抓取任务（内存 Promise 互斥 + `data/update.lock` 跨进程锁，过期死锁自动回收）；抓取数据写入临时文件后原子重命名，不会出现半截 JSON；若本次健康数据源过少，会保留上一份 `site.json` 不覆盖；若 `_site/` 存在会同步更新其中的数据文件。
2. **GitHub Actions（`.github/workflows/update.yml`）**：每小时整点（UTC `0 * * * *`，北京时间每小时 `:00`）运行一次，提交数据并部署到 GitHub Pages（静态托管无 `/api/*` 接口时，前端每 30 秒拉取一次 `data/site.json` 并自动渲染新数据；Pages CDN 缓存过期后即生效）。

每次抓取流程：

1. 抓取官方博客、RSS、Google News 搜索（含 site:linux.do「福利羊毛」/免费试用与 site:nodeseek.com 免费福利社区检索）、通用福利发现查询（百度 / Bing 检索「注册送」「新用户免费额度」「算力/试用」「白嫖」及 V2EX / LINUX DO / NodeSeek / X 社区，不依赖品牌白名单，新平台出现时也能被搜到）、Hacker News、V2EX 各 AI 节点 Atom（OpenAI / Claude / Gemini / DeepSeek，按发帖时间而非回复时间排序，链接去掉 #reply 锚点）、V2EX API、NodeSeek RSS 和社区维护的中转站清单。
2. 用 AI / 福利关键词过滤，按标题和 URL 去重；社区精选只保留明确可领取的免费福利（免费额度、赠送、体验金、优惠码、限时免费试用等），剔除纯提问求助、个人吐槽（“没重置”“订阅掉了”）、非 AI 羊毛（游戏喜+1、餐饮话费）与版块落地页，并清理标题尾部的 `- LINUX DO` / `- 福利羊毛` / ` - <来源>` 后缀；精选卡片展示推断出的具体利益点（如 `$200 额度`、`免费 2 周`、`送 3.5 元`、`首月免费`）。合并上次抓取记录保留原始 `firstSeenAt` 且防止 `publishedAt` 被编辑时间顶高，避免旧闻被顶到最前。
3. 按最新时间排序生成 `data/site.json`、`data/site.js`、`data/feed.xml`、`data/sitemap.xml`（`featured` 为按 `publishedAt` 降序的精选福利线索前 24 条，`latest` 为全部类型按 `publishedAt` 降序前 24 条，`picks` 为人工精选，`offers/news/community` 分类列表保持独立）。

`data/consumption.js` 与 `data/opportunity.js` 分别是“AI 消费风向”和“AI 机会风向”看板的数据文件，由人工维护；自动更新不会覆盖它们。

也可以在 Actions 页面手动触发 `workflow_dispatch`，或在页面点击「立即抓取」（本地服务下）手动触发一次。

## 本地运行

需要 Node.js 20+。

```bash
npm install
npm run update    # 抓取并生成 data/site.json 等
npm run build     # 生成 _site/
npm run preview   # http://127.0.0.1:4173（自带每小时整点自动抓取 + /api/refresh + /api/status）
npm test          # 校验内容与生成数据
```

`npm run preview` 服务项目根目录的实时文件（保证 `data/` 刚抓完的新数据立即被读到）；手动跑一次抓取可执行 `npm run update`。

## 部署到 GitHub Pages

1. 创建公开仓库，例如 `ikunops/ai-wool-daily`。
2. 推送 `main` 分支。
3. 在仓库 Settings → Pages 中把 Source 设为 **GitHub Actions**（或让首次 workflow 自动配置）。
4. 手动运行一次 `Update AI Wool Daily`，之后每小时整点自动更新。

仓库内的 `.github/workflows/update.yml` 已包含抓取、测试、提交数据、构建和部署的完整流程。

## 内容维护

- `content/offers.json`：人工核验的官方福利。新增时请填写 `id`、`title`、`summary`、`value`、`category`、`region`、`url`、`source`、`verifiedAt`、`steps`、`warning` 等字段。
- `content/community.json`：人工挑选的社区线索，必须标注 `risk: high` 和 `sourceType: community`。
- `content/guides.json`：学生认证、免费额度、中转站风险等指南。
- `content/alerts.json`：已结束或容易误读的福利。
- `config/sources.mjs`：RSS、Google News 查询、Hacker News 查询、社区源和中转站清单源。
- `data/consumption.js`：AI 消费风向的 KPI、支出结构、增速信号、未来预测、领域矩阵与来源。更新时同步修改 `updatedAt`，确保每条数据带可访问的来源链接与日期。
- `data/opportunity.js`：AI 机会风向的 KPI、机会流向、行业需求变化、未来增势、切入建议与来源。更新时同步修改 `updatedAt`，并确保每条数据都带可访问的来源链接与日期。

## 数据口径与限制

- 自动抓取的福利会标记“自动发现 · 待核实”，**不等于官方确认**。
- 免费额度、活动时间、适用地区会变化，领取前请点一次官方链接。
- 第三方中转站 / 公益站可能跑路、限流、降级或看到你的请求内容；本站只做情报汇总，不提供注册链接，也不建议大额充值。
- 本站不提供代认证、代注册、账号买卖或绕过风控的方法。
- Google News RSS、部分中文站点在 GitHub Actions 网络环境下可能偶发失败；抓取脚本按源隔离错误，单个源失败不会阻塞整站更新。
- “AI 消费风向”与“AI 机会风向”是公开研究与公开招聘平台数据的摘要，不是本站实时抓取；不同机构的统计口径、周期与地域不同，不能直接相加或简单外推；预测、调研与招聘数据已分别标注，不构成投资建议。

## 目录

```text
index.html               页面骨架
assets/styles.css        视觉样式
assets/app.js            数据渲染、筛选、搜索、收藏
assets/og.png            社交分享预览图
config/sources.mjs       数据源与关键词
content/                 人工维护的福利、社区线索、指南、避坑
scripts/update.mjs       抓取、过滤、去重、生成数据
scripts/build-site.mjs   生成 _site
scripts/serve.mjs        本地预览服务器
data/                    生成的数据与 RSS，以及手工维护的 consumption.js / opportunity.js
tests/                   内容与数据校验
.github/workflows/        每小时自动更新与 Pages 部署
```

## 许可

代码以 MIT 许可发布；第三方来源内容仍归原作者所有。本站仅整理公开信息，不保证完整性与时效性。
