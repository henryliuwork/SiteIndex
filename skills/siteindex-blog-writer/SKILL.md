---
name: siteindex-blog-writer
version: 1.6.0
description: 按 SEO 与内容证据筛选已有博客生成更新审阅稿并同 URL 复核，或基于计划关键词与项目真实商品/政策事实起草新博客草稿。
reads:
  - README.md
  - _site-index/workspace.json
  - DATA_ROOT/context-brief.md
  - DATA_ROOT/site.json
  - DATA_ROOT/site/tech.json
  - DATA_ROOT/catalog/categories.json
  - DATA_ROOT/catalog/product_details.jsonl
  - DATA_ROOT/content/keywords.jsonl
  - DATA_ROOT/content/blog_index.jsonl
  - DATA_ROOT/seo/pages.jsonl
  - DATA_ROOT/seo/issues.jsonl
  - DATA_ROOT/seo/links.jsonl
  - DATA_ROOT/views/products.jsonl
  - DATA_ROOT/inventory/latest.jsonl
  - DATA_ROOT/analytics/ga4.json
  - DATA_ROOT/analytics/gsc.json
writes:
  - DATA_ROOT/content/keywords.jsonl
---

# siteindex-blog-writer

遵循 `siteindex-data` 的路径、排序和不编造规则。任务指令若已给出文章 URL、计划关键词或来源快照范围，以该对象和范围为准；不要换目标或扩展日期窗。

- **与 `siteindex-seo-audit` 的职责边界**：本 Skill 专注博客文章（模式一：已有博客翻新审阅稿与同 URL 复核；模式二：按计划关键词起草新博客审阅稿）。非博客的首页、分类页（`collection`）、商品落地页（`product`）On-Page SEO、孤岛页内链及全站技术与收录诊断交给 `siteindex-seo-audit`。

## 读取什么

- 先读 README 的「工作规则与偏好」及 `_site-index/workspace.json`，确认项目、逻辑路径和待审目录；再读 `DATA_ROOT/context-brief.md` 和 `DATA_ROOT/site.json` 的品牌、locale 与 SEO 设置。仅当文章涉及技术能力时读 `DATA_ROOT/site/tech.json`，涉及分类事实时读 `DATA_ROOT/catalog/categories.json`。
- 从 `DATA_ROOT/site.json` 读取 `seo.core_keywords`、`seo.competitors` 与 `seo.brand_terms`。生成或改写博客时，结合文章搜索意图在 SEO 标题与正文中自然布局相关核心词，按品牌词约定统一写法，标题遵循品牌后缀规范。用竞品清单识别外部参考站点，避免将竞品资料当作本站事实。
- 从 `DATA_ROOT/seo/issues.jsonl`、`pages.jsonl`、`links.jsonl`、`content/blog_index.jsonl` 和 `content/keywords.jsonl` 读取已有问题、关键词、内链与文章 URL。需要判断产品库存是否影响文章时，再读 `inventory/latest.jsonl`；不得把 unknown 映射成缺货。
- 如果存在并有效，参考 `DATA_ROOT/analytics/gsc.json` 的 clicks、impressions、ctr、position，以及 `DATA_ROOT/analytics/ga4.json` 的 sessions、active_users、key_events。按快照自己的站点、`from/to/updated_at` 和逐 URL 数据标来源；一个来源缺失或无效不阻断另一个来源或本地 SEO 证据。

## 如何筛选判断（模式一：已有博客更新改稿）

- 每周按证据列出 3–5 个已有 URL 的更新机会；证据不足时少于 3 个，不为凑数增加选题。说明每项问题、关键词/内链或现有分析指标及来源。没有 GSC/GA4 时可依据项目现有 SEO 与内容数据继续，但明确缺少的来源，不编造指标。
- 优先处理有明确 SEO 问题、内容缺口或现存内链机会的文章。对照标题、slug、关键词映射，避免重复主题和关键词蚕食。已复制的单页简报指定了 URL 时，对该 URL 做分析，不另换文章。
- 为一篇最合适的已有文章起草更新：先读取该 URL 的原文；结合现存问题、关键词、内链和简报中的分析来源/日期窗，说明为何选它。缺少原文或关键信息时列明缺项，不凭标题补内容。
- 改稿只使用来源支持的事实与链接，不虚构搜索量、排名、价格、库存、产品效果、流量或转化。GA4/GSC 的 `null` 是未知，不改写成 0；点击/会话变化不单独证明因果。

## 模式二：按计划关键词起草新博客审阅稿

- **选题与防蚕食查重**：从用户当次指定选题或 `DATA_ROOT/content/keywords.jsonl` 中 `status="planned"` 的关键词出发，先对照 `DATA_ROOT/content/blog_index.jsonl` 与 `DATA_ROOT/seo/pages.jsonl` 的标题、`slug`、`primary_keyword` 及现有 `DATA_ROOT/content/keywords.jsonl` 的 `target_url` 做意图查重；若已存在同一搜索意图的页面，优先建议转为模式一的已有文章翻新，避免重复新建导致关键词蚕食。
- **真实在售商品与政策事实引用**：文章中提及或推荐的商品，只从 `DATA_ROOT/views/products.jsonl` 与 `DATA_ROOT/catalog/product_details.jsonl` 中选取 `DATA_ROOT/inventory/latest.jsonl` 当前在售（`in_stock`）的真实商品（`unknown` 不当作在售，也不映射成缺货），严格依据 `short_description`、`highlights`、`specs`、`faqs` 的真实字段撰写，绝不编造参数、价格、评价或功效；涉及全站免邮门槛、配送、退换货或保修说明时，只引用 `DATA_ROOT/site/tech.json` 或 `DATA_ROOT/context-brief.md`；文中所有站内链接只指向 `DATA_ROOT/seo/pages.jsonl`、`DATA_ROOT/catalog/categories.json`、`DATA_ROOT/views/products.jsonl`、`DATA_ROOT/content/blog_index.jsonl` 中真实存在的同站 URL。
- **新稿结构与台账登记**：输出包含建议 `slug`、SEO Title / Meta Description、H1/H2 大纲、FAQ 问答（可选附 `Article` / `FAQPage` JSON-LD Schema 建议）、双向内链清单（新文链出的分类/商品/文章 URL + 建议反向链入新文的既有老文章 URL 与锚文本）及完整正文的独立 `-draft.md` 审阅稿。保存位置优先级与下文一致（用户当次指定 → `README.md` 约定 → `workspace.paths.outputs` → `workspace.paths.seo.blog`），遇到同名冲突停止，不自动发布；仅在用户明确确认登记后，才用 `siteindex ledger upsert <project> keywords --rows <file|-> --json` 更新关键词的 `drafting` 或 `live` 状态。

## 写什么与写到哪里

- 输出一份独立 Markdown 审阅稿，包含目标 URL、选择理由、原文来源、问题与关键词证据、可用快照来源及其 `from/to/updated_at`、改前/改后差异、建议 SEO 标题与描述、内链建议和人工更新步骤。保留原文 URL，不改原文，不发布。
- 输出位置顺序：用户当次指定的待审目录优先；否则使用 README 约定的项目待审位置；若 README 未指定且 workspace 映射有 `workspace.paths.outputs`，使用该审阅收件箱；再否则用 `workspace.paths.seo.blog`。目录映射冲突时停止，不创建平行目录。
- 不修改 SEO、文章或关键词台账来表示草稿。只有用户确认登记关键词映射时，才用 `siteindex ledger upsert` 更新 `DATA_ROOT/content/keywords.jsonl`。

## 更新后复核

- 只有用户确认文章已人工更新后，才用现有 SiteIndex 抓取能力重新核对同一 URL 的页面、SEO 问题、关键词与内链；不自动发布或改站点。若现有抓取入口不能单页抓取，使用其支持的范围并只比较目标 URL。
- 后续效果复盘对齐同一 URL、同一数据来源及相同长度的日期窗口，并记录新的 `from/to/updated_at`。缺少更新前基线、快照范围不等长或来源不同，明确写「无法判断影响」，不补造对照。

## 数据写入规则

用户确认写关键词映射时，经 `siteindex ledger upsert <project> keywords --rows <file|-> --json` 合并更新。命令不可用时保留待提交副本，不直接覆盖台账。新映射必须包含 DATA_SPEC 要求的真实字段；没有用户确认的计划不占用台账。

## 仅远程 MCP 的内容机会分析

使用 Desktop MCP Host 时，以用户指定的精确 URL 调用 `seo_page_brief`、`seo_issues`、`gsc_report`、`ga4_report` 和 `content_search(kind="blog", url=...)`；保留各来源的真实时间窗与更新时间，不跨项目或猜测 URL 关联。该入口只读已保存数据，不抓取网页、不访问本地项目文件、不写文章或关键词台账。

`content_search` 或 SEO 摘要若没有完整文章原文，不根据标题、摘要或关键词补写事实；请用户粘贴原文/必要片段后再起草。材料足够时可在回复中给出优先级、理由和供审核的修改建议，但不得声称已保存、更新或复核线上页面。人工更新后的同 URL 抓取复核不属于远程 MCP 的能力。
