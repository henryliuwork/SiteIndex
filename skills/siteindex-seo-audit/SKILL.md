---
name: siteindex-seo-audit
version: 1.1.0
description: 按项目全站 SEO 页面、问题、内链、收录历史与分析快照诊断技术及分类/商品落地页问题，输出可审核修复方案并按同 URL 复核。
reads:
  - README.md
  - _site-index/workspace.json
  - DATA_ROOT/context-brief.md
  - DATA_ROOT/site.json
  - DATA_ROOT/site/tech.json
  - DATA_ROOT/site/sitemaps.json
  - DATA_ROOT/seo/pages.jsonl
  - DATA_ROOT/seo/issues.jsonl
  - DATA_ROOT/seo/links.jsonl
  - DATA_ROOT/seo/index_history.jsonl
  - DATA_ROOT/catalog/categories.json
  - DATA_ROOT/catalog/product_details.jsonl
  - DATA_ROOT/views/products.jsonl
  - DATA_ROOT/inventory/latest.jsonl
  - DATA_ROOT/erp/snapshot.json
  - DATA_ROOT/analytics/gsc.json
  - DATA_ROOT/analytics/ga4.json
  - DATA_ROOT/gsc/history.json
  - DATA_ROOT/content/keywords.jsonl
writes:
  - DATA_ROOT/content/keywords.jsonl
---

# siteindex-seo-audit

遵循 `siteindex-data` 的路径解析、排序与不编造规则。任务指令若已指定具体 URL、页面范围或快照日期窗口，以该对象和窗口为准；不擅自替换目标或扩大比较窗口。

## 与 `siteindex-blog-writer` 的职责分工

- **本 Skill（`siteindex-seo-audit`）**：负责全站技术与索引健康排查，以及首页、分类页（`collection`）、商品落地页（`product`）、独立政策/专题页（`page`）的 On-Page SEO（Title、Meta Description、H1/H2、分类导语、商品 FAQ、Schema 结构化数据、缺 Alt 图片）与孤岛页/低入链页面内链修复方案。
- **`siteindex-blog-writer`**：负责博客文章（`blog`）的正文改稿翻新与基于计划关键词的新博客文章起草。诊断过程中若发现某篇博客需补正文或新建专题文章，只在内链或建议清单中指明交接给 `siteindex-blog-writer`，不在本 Skill 中代写整篇博客。

## 读取与优先级证据

1. 先读 `README.md` 的「工作规则与偏好」与 `_site-index/workspace.json` 解析 `DATA_ROOT` 及工作区逻辑键；再读 `DATA_ROOT/context-brief.md`、`DATA_ROOT/site.json`、`DATA_ROOT/site/tech.json` 与 `DATA_ROOT/site/sitemaps.json`，掌握站点结构、核心关键词、政策事实与 sitemap 状态。
   从 `DATA_ROOT/site.json` 读取 `seo.core_keywords` 核对页面核心词覆盖，用 `seo.competitors` 识别竞品站点，按 `seo.brand_terms` 区分品牌词与非品牌词。拟定与审查页面 `<title>` 时遵循其中的品牌词写法和标题后缀规范，避免重复追加品牌名。
2. 结合以下三张核心 SEO 表（或调用 `siteindex query <project> seo-issue-candidates --json`、`siteindex query <project> seo-page-brief <url> --json`、`siteindex query <project> seo-internal-link-context <url> --json` 及对应 stdio MCP 工具）：
   - `DATA_ROOT/seo/issues.jsonl`：核对 25+ 项检测规则、`severity`（`high` / `mid` / `low`）及 `status`（`open` / `fixed` / `ignored`）；只处理 `open` 问题，已标记 `ignored` 的条目不重复派发；
   - `DATA_ROOT/seo/pages.jsonl`：核对 `page_type`、`status_code`、`redirect_chain`、`canonical` / `canonical_status`、`indexable`、`in_sitemap`、`google_indexed`、`schema_types` / `schema_errors`、`links_internal_in`、`word_count` 与 `last_crawled`；
   - `DATA_ROOT/seo/index_history.jsonl`：结合历史收录检查轨迹区分长期未收录与近期掉收录 URL。
3. 若 `DATA_ROOT/analytics/gsc.json`、`DATA_ROOT/gsc/history.json` 或 `DATA_ROOT/analytics/ga4.json` 存在有效数据且与当前项目站点一致，结合高展现低 CTR、排名临界（如第 4–20 位）或高活跃落地页排列优化优先级；必须保留各快照自身的 `from`、`to` 与 `updated_at`，`0` 为真实有效值，`null` 或缺失为未知，绝不补 0。任一快照缺失不阻断基于本地 SEO 表的诊断。
4. 排列商品落地页优先级时，可结合 `DATA_ROOT/inventory/latest.jsonl` 的在售状态（`unknown` 保持未知，不映射成缺货）；若 `DATA_ROOT/erp/snapshot.json` 的品牌/店铺/国家范围与项目一致，可参考唯一 `matched` SKU 的 `sales_30d`（注明统计窗口与 `synced_at`，`shared` / `ambiguous` / `unmatched` 不分摊或猜测销量）。

## 三类核心产出方案

### 1. 技术与未收录诊断
- 针对 `http_4xx` / `http_5xx`、`redirect_chain`、`noindex`、`canonical_other` / `canonical_missing`、`not_in_sitemap` 以及 `google_indexed=false` 等高/中优问题逐 URL 归因。
- 区分预期非索引页（如过滤参数页、账户/结账页）与应收录的核心商业页（在售商品页、主力分类页），给出可核实的证据字段与分步人工修复指令（如修正内链指向最终 200 URL、修正自引用 canonical、补入 sitemap 或在 Search Console 请求重新编入索引）。

### 2. 分类页与商品落地页优化草案
- **分类页（`collection`）**：仅依据 `DATA_ROOT/catalog/categories.json`（`name`、`intro_excerpt`、`price_min`..`price_max`、`top_handles`、`in_stock_count`）与 `DATA_ROOT/site/tech.json`（免邮门槛、退换货、保修承诺）中的真实事实，结合 `DATA_ROOT/content/keywords.jsonl` 目标词，起草改前/改后 SEO Title、Meta Description、H1、分类导语草案与 `BreadcrumbList` / `CollectionPage` 结构化数据建议。
- **商品页（`product`）**：仅依据 `DATA_ROOT/catalog/product_details.jsonl` 与 `DATA_ROOT/views/products.jsonl`（`short_description`、`highlights`、`specs`、`faqs`、`warranty_note`、`shipping_note`、`rating`、`review_count`）及 `DATA_ROOT/site/tech.json` 中有真实来源的字段，起草改前/改后 Title、Meta Description、H1/H2 卖点结构、商品 FAQ 问答或 `Product` / `FAQPage` / `BreadcrumbList` JSON-LD 草案，并列出缺 Alt 图片补全建议。
- **硬性红线**：严禁编造产品参数、材质、尺寸、价格、折扣、用户评价星级/数量、免邮门槛或保修期限；来源字段为空时标为「待人工补充事实」。

### 3. 站内链接与孤岛页修复
- 利用 `DATA_ROOT/seo/links.jsonl`、`DATA_ROOT/catalog/categories.json`（`top_handles`）、`DATA_ROOT/catalog/product_details.jsonl`（`related_handles`）以及 `DATA_ROOT/content/blog_index.jsonl`（现有相关主题博客），识别 `links_internal_in` 过低或为 0 的高价值在售商品页与核心分类页。
- 给出每一条内链修复的具体同站来源 URL（必须在已索引数据中真实存在）、目标 URL、自然锚文本建议与推荐插入区块位置。

## 输出位置、关键词台账与更新后同 URL 复核

- **审阅稿保存优先级**：优先写入用户当次指定的目录，其次 `README.md`「工作规则与偏好」约定的待审位置，否则使用 `workspace.paths.outputs`，再否则使用 `workspace.paths.seo.audit`。文件名统一以 `-draft.md` 结尾；目标文件已存在或目录映射冲突时停止并报告相对路径，不覆盖既有文件，也不自动修改线上站点。
- **关键词台账更新**：草稿本身不自动改动台账。仅在用户明确确认登记关键词与目标落地页（`target_url`）映射后，才通过 `siteindex ledger upsert <project> keywords --rows <file|-> --json` 合并更新 `DATA_ROOT/content/keywords.jsonl`（严格遵守 `siteindex-data` 的小写 `keyword`、`role`、`intent`、`cluster`、`status` 必填规则，写后运行 `siteindex validate <project> --file <台账相对路径> --json` 核对）。
- **更新后同 URL 复核**：仅在用户确认后台修改已上线后，用现有 SiteIndex 抓取能力刷新并核对同一 URL 的状态码、TDK、Schema、SEO 问题状态、入链计数与收录状态。点击、展现或会话效果复盘必须对齐同一 URL、同一分析来源与等长日期窗口；缺少上线前基线或窗口不等长时明确写「无法判断影响」。

## 仅远程 MCP 的只读诊断

仅通过 Desktop MCP Host（`operations` 授权）工作时，调用 `project_overview`、`seo_issues`、`seo_page_brief`、`gsc_report`、`ga4_report`、`product_search`（以及授权范围一致时的 `erp_products`）按页读取已保存证据，保留各来源时间窗、`updated_at` 以及 `null` 与 `0` 的差异。

该模式为纯只读：不抓取线上网页、不访问本地项目文件或 `DATA_ROOT`、不写入本地 `-draft.md` 审阅稿或 `keywords.jsonl` 台账，也不执行同 URL 重新抓取。只在对话回复中交付有证据的诊断结论、改前/改后建议草案与待人工核实项。
