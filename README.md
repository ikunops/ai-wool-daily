# AI 羊毛日报

每天自动汇总**全球 + 国内**的 AI 免费额度、学生认证福利、新用户赠送、限时活动和社区中转站情报。官方来源优先，社区线索单独标注风险。

网站地址（部署后）：<https://ikunops.github.io/ai-wool-daily/>

## 这个站有什么

- **今日精选**：人工核验过官方页面的高价值福利，例如 Google AI 学生计划、阿里云高校 AI 通行证、腾讯云 TokenHub、OpenAI Codex 学生福利。
- **AI 消费风向**：一块深色数据看板，汇总当前 Token / 企业 AI 支出增速最快的领域，以及未来 2-3 年增势的机构预测。数据来自公开研究，手工维护，不参与每日抓取。
- **全部情报**：可筛选、搜索、排序的福利与资讯列表；支持收藏（localStorage）。
- **学生专区**：学生认证路线图、学生福利筛选、旧攻略避坑。
- **中转站雷达**：社区公开清单里的第三方中转站 / 公益站线索。只展示情报，不提供注册链接，不背书额度与安全性。
- **全球 AI 快讯**：官方博客、科技媒体、中文 AI 媒体的最新动态。
- **旧攻略避坑**：已经结束或容易被误读的福利（Cursor 学生年卡、ChatGPT Plus 学生免费活动、Mistral 免费 API、xAI 免费额度等）。
- **RSS / Sitemap**：`data/feed.xml`、`data/sitemap.xml`；构建时也会发布到站点根目录的 `/feed.xml`、`/sitemap.xml`。

## 每日更新机制

GitHub Actions 每天 **07:30（Asia/Shanghai）** 运行一次（UTC `23:30`）：

1. 抓取官方博客、RSS、Google News 搜索、Hacker News、V2EX、NodeSeek 和社区维护的中转站清单。
2. 用 AI / 福利关键词过滤，按标题和 URL 去重；人工维护的官方福利优先保留。
3. 生成 `data/site.json`、`data/site.js`、`data/feed.xml`、`data/sitemap.xml`。
4. 提交数据变更，构建 `_site`，部署到 GitHub Pages。

`data/consumption.js` 是 AI 消费风向看板的数据文件，由人工维护；每日更新不会覆盖它。

也可以在 Actions 页面手动触发 `workflow_dispatch`。

## 本地运行

需要 Node.js 20+。

```bash
npm install
npm run update    # 抓取并生成 data/site.json 等
npm run build     # 生成 _site/
npm run preview   # http://127.0.0.1:4173
npm test          # 校验内容与生成数据
```

`npm run preview` 优先服务 `_site`；如果还没构建，则服务项目根目录。

## 部署到 GitHub Pages

1. 创建公开仓库，例如 `ikunops/ai-wool-daily`。
2. 推送 `main` 分支。
3. 在仓库 Settings → Pages 中把 Source 设为 **GitHub Actions**（或让首次 workflow 自动配置）。
4. 手动运行一次 `Update AI Wool Daily`，之后每天 07:30 自动更新。

仓库内的 `.github/workflows/update.yml` 已包含抓取、测试、提交数据、构建和部署的完整流程。

## 内容维护

- `content/offers.json`：人工核验的官方福利。新增时请填写 `id`、`title`、`summary`、`value`、`category`、`region`、`url`、`source`、`verifiedAt`、`steps`、`warning` 等字段。
- `content/community.json`：人工挑选的社区线索，必须标注 `risk: high` 和 `sourceType: community`。
- `content/guides.json`：学生认证、免费额度、中转站风险等指南。
- `content/alerts.json`：已结束或容易误读的福利。
- `config/sources.mjs`：RSS、Google News 查询、Hacker News 查询、社区源和中转站清单源。
- `data/consumption.js`：AI 消费风向的 KPI、领域信号、未来预测、领域矩阵与来源。更新时同步修改 `updatedAt`，并确保每条数据都带可访问的来源链接与日期。

## 数据口径与限制

- 自动抓取的福利会标记“自动发现 · 待核实”，**不等于官方确认**。
- 免费额度、活动时间、适用地区会变化，领取前请点一次官方链接。
- 第三方中转站 / 公益站可能跑路、限流、降级或看到你的请求内容；本站只做情报汇总，不提供注册链接，也不建议大额充值。
- 本站不提供代认证、代注册、账号买卖或绕过风控的方法。
- Google News RSS、部分中文站点在 GitHub Actions 网络环境下可能偶发失败；抓取脚本按源隔离错误，单个源失败不会阻塞整站更新。
- “AI 消费风向”是第三方研究摘要，不是本站实时抓取：Token 消耗量、Token 调用金额与企业 AI 支出是不同口径，不能直接相加；预测与判断已分别标注，不构成投资建议。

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
data/                    生成的数据与 RSS，以及手工维护的 consumption.js
tests/                   内容与数据校验
.github/workflows/        每日更新与 Pages 部署
```

## 许可

代码以 MIT 许可发布；第三方来源内容仍归原作者所有。本站仅整理公开信息，不保证完整性与时效性。
