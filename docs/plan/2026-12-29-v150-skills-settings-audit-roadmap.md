# SiteIndex v1.5.0 · Skill 中心体验升级、设置页全量审计实装与库存趋势悬浮修复路线图

> 日期：2026-12-29
> 版本目标：`v1.5.0`（Windows 桌面端与 CLI / MCP）
> 跟踪看板：#1172
> 范围：Skill 中心四项体验升级（退役隐藏、无闪烁秒切、板块分类 Tab 与业务闭环排序、全视口左右等高拉伸）、项目与全局设置页全量审计（双列底边对齐与跨分组版式重平衡、输入体验与 25+ 项 `InfoTooltip` 补齐、未生效配置清理与全链路实装）、产品页库存趋势悬浮原生 `title` 气泡消除。

---

## 1. 问题诊断与全仓代码审计结论

### 1.1 Skill 中心（`SkillsPage` & `skill-service`）
1. **历史退役 Skill 干扰**：`skill-service.ts` 保留了 9 个历史退役/更名前旧名用于拒绝误覆盖，本机残留旧目录时会被 `skills.list()` 返回并在主列表中展示。界面应默认不展示 `retired === true` 的条目，仅统计并展示现役内置 Skill。
2. **切换 Skill 闪烁与布局跳动**：`SkillsPage.tsx` 中 `detailQuery` 与 `targetsQuery` 未启用 `placeholderData: keepPreviousData`，切换时 `data` 置空导致右侧「技能详情」卡片卸载、「安装位置」列表塌缩。启用 `keepPreviousData` 并在列表就绪后静默预热缓存即可消除跳动。
3. **缺少板块分类与业务流顺序**：`skill-service.ts` 按字母序 `.sort()` 排列，导致 `siteindex-edm-build`、`siteindex-edm-mc-send`、`siteindex-edm-plan` 顺序颠倒。需按业务工作流顺序（`SKILL_BUSINESS_ORDER`）统一排序，并在页内提供标准 32px `Segmented` 分类切换（`全部` / `基础与商品` / `EDM 营销` / `SEO 与内容` / `视觉设计`，无计数徽标）。
4. **双栏未随窗口高度等高拉伸**：`.si-skills-layout` 原为 `align-items: start` 且左栏限高 `72vh`、右栏正文限高 `360px`。桌面视口（`> 820px`）应令 `.si-skills-page` 占满 `.si-page-frame-body` 高度，左右双栏 `align-items: stretch` 底边对齐，左栏列表与右栏说明正文 `flex: 1; min-height: 0; overflow-y: auto` 自适应撑满剩余空间。

### 1.2 设置页面版式、控件体验与实装生效核查
1. **双列等高与版式重平衡**：
   - `.si-config-cards-grid` 由 `align-items: start` 改为 `align-items: stretch`，使同行双列卡片底边严格对齐；卡片内边距与表单行节奏使用语义 token（`--space-5` / `--gap-block`）舒展排布。
   - **品牌信息**：消除「项目说明（README）」外层 `.si-config-card` 与内层 `.si-readme-card` 的双层卡片边框套娃；内嵌用户区块升级为双列高利用率排布（第 1 排 `项目概况` ｜ `本月重点与注意事项`，第 2 排通栏 `工作规则与偏好`）。
   - **数据抓取**：移除无运行逻辑消费的冗余输入项 `Feed 生成时间`（`crawl.feed_generated_at`），平衡左右两卡高度。
   - **内容处理**：第 1 排通栏「父子 SKU 聚合规则」；第 2 排拆分为左右等高双卡——「博客内容识别」｜「库存页重点关注分类」，彻底消除原右半屏空白；第 3 排通栏「商品分类归属规则」。
   - **SEO配置**：移除与「数据抓取」重复的 `每周抓取产品页 SEO` 勾选框；移除仅 90px 高的孤立 `Google Search Console 暂未开放` 空卡（合并为本地 `analytics/*.json` 快照说明），并将「SEO 诊断规则启停」升级为 `span2` 双列网格排布。
   - **EDM配置**与**MCP配置**：同行双列卡片等高底边对齐；`LinkFlow MCP 服务` 支持关联选择当前项目已配置的 MCP 服务名。
2. **输入体验与 `<InfoTooltip>` 审计补齐**：
   - 单行输入控件保持 `--control-height`（`32px`）以符合 `ui:check` S1；多行 `textarea` 按 URL 列表/词条列表分级提升至 `rows={4}`–`rows={5}`；数字输入框补齐 `min` / `max` / `step` 并修复退格清空时强制跳 `0` 的编辑粘滞；补齐关键 placeholder。
   - 为项目设置与全局设置中 25+ 项有口径或业务解释成本的设置项统一补齐共享 `<InfoTooltip>`（如 `推荐冷却期（天）`、`每封推荐产品数`、`移除保护阈值`、`主分类层级`、`SKU 字段`、`薄内容字数阈值`、`UTM campaign 命名模板` 等）。
3. **设置项全链路实装生效核查与接线修复**：
   - `crawl.crawl_product_pages`：在 `packages/core/src/jobs/weekly.ts` 实装生效——当显式设为 `false` 时，每周 Sitemap 抓取跳过已知商品 URL 与商品详情页路径的 HTML SEO 抓取，仅抓取首页、分类、博客与普通页面（默认 `true` 保持既有黄金行为不变）。
   - `edm.image_priority`：打通 `packages/core/src/edm/sku-index.ts`（`resolveEdmImages`）、`packages/core/src/edm/scenario-queries.ts`（`readSiteSource`、`candidateRows`、`baseCandidateRows`、`aggregateParent`）、`packages/core/src/service/index.ts` 与 `packages/core/src/views/build.ts`——单 SKU 存在显式 `image_source_preference` 时仍以显式偏好优先（v0.12.0 规范）；无显式偏好时严格按 `site.edm.image_priority`（默认 `["manual", "feed"]`，可配置为 `["feed", "manual"]`）选图。
   - `edm.utm.campaign_template`：在 `packages/core/src/edm-render.ts` 支持按模板占位符（`{campaign_id}`、`{date}`、`{theme}`）生成 `utm_campaign`（未配置模板时回退 `campaignId`）。
   - `seo.brand_terms`、`edm.{platform, max_products, sender_name}`、`integrations.mailchimp.audience`、`integrations.linkflow.{mcp_server, create_tool, project}`：打通 `packages/core/src/readme.ts`（`context-brief.md`）、`packages/ui/src/pages/edm/task-instructions.ts` 以及内置 `skills/siteindex-{seo-audit,blog-writer,edm-plan,edm-build,edm-mc-send,link-prospect}/SKILL.md`。

### 1.3 产品页近 30 天库存趋势原生 `title` 悬浮串修复
- **根因**：共享 `DataTable`（`packages/ui/src/components/table.tsx`）对所有 `cell.getValue()` 为 `string | number` 的单元格外层 `<div class="si-cell-1">` 自动写入 `title={String(titleValue)}`；产品页主表与抽屉变体表的 `history_30d` 列 `accessorFn` 返回 `"---------uuuoooooooooooiiiiiiio"` 等原始状态串，悬停时浏览器原生 `title` 气泡叠加盖在 `<StatusCells>` 趋势图浮层之上。
- **方案**：`ColumnMeta` 新增 `cellTitle?: boolean`（显式为 `false` 时不渲染外层 `div[title]`），对 `history_30d` 及状态徽标/进度条/操作按钮等自定义组件列设为 `cellTitle: false`，保留纯文本省略列的完整 `title` 提示。

---

## 2. 工作流拆分与门禁计划

| 顺序 | PR / 分支 | 目录归属 | 核心交付 |
|---|---|---|---|
| 1 | `PR-docs [docs]` `docs/v150-skills-settings-roadmap` | `docs/` | 本计划文档并通过 `pnpm check:docs` |
| 2 | `PR-A [A]` `a/v150-core-settings-wiring` | `packages/core/` | `crawl_product_pages`、`edm.image_priority`、`utm.campaign_template`、`context-brief.md` 配置输出实装及单测（46 份黄金文件零回归） |
| 3 | `PR-C [C]` `c/v150-skills-order-and-contracts` | `packages/desktop/`、`skills/` | `skill-service.ts` 业务流顺序 `SKILL_BUSINESS_ORDER`、6 个内置 `SKILL.md` 配置字段契约升级与 `skill-service.test.ts` 同步 |
| 4 | `PR-B [B]` `b/v150-skills-center-and-table-title` | `packages/ui/src/components/`、`SkillsPage`、`ReadmePage`、`AppSettingsPage`、`mock/` | `DataTable` `meta.cellTitle`、Skill 中心退役隐藏/零闪烁预热/5 分类 `Segmented`/全视口双栏等高、README 内嵌双列去套娃、全局设置 `InfoTooltip` |
| 5 | `PR-D [D]` `d/v150-project-settings-and-trend-cell` | `ProjectSettingsConfigPage`、`ProductsPage`、`EdmPage` | 项目设置页双列等高与 6 个分组空间重平衡、多行与数字输入体验优化、22+ 处 `InfoTooltip`、EDM 指令同步、产品页库存趋势列去除原生 `title`、4 视口 `ui:check` 108/108 |
| 6 | `PR-Ver [C]` `c/v150-release` | `packages/desktop/`、`packages/cli/` | 版本号升至 `1.5.0`、Windows CI 与 Release 打包发布 `SiteIndex-Setup-1.5.0.exe` |
