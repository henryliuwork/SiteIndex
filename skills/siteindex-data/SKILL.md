---
name: siteindex-data
version: 1.8.0
description: SiteIndex 项目数据目录、字段、查询命令与台账写入规则的基础参考。所有 SiteIndex 场景 skill 应先遵循本 skill。
reads:
  - README.md
  - AGENTS.md
  - DATA_ROOT/context-brief.md
  - DATA_ROOT/site.json
  - DATA_ROOT/site/tech.json
  - DATA_ROOT/logs/runs.jsonl
  - DATA_ROOT/logs/agent_activity.jsonl
  - DATA_ROOT/reports/
  - DATA_ROOT/
  - SiteIndex todos.list/history
writes:
  - DATA_ROOT/content/keywords.jsonl
  - DATA_ROOT/analytics/ga4.json
  - DATA_ROOT/analytics/gsc.json
  - DATA_ROOT/ledgers/sku_media.csv
  - DATA_ROOT/ledgers/sku_tags.csv
  - DATA_ROOT/ledgers/edm_campaigns.jsonl
  - DATA_ROOT/ledgers/outreach.jsonl
  - workspace.paths.outputs
  - workspace.paths.reports.inbox
  - DATA_ROOT/logs/agent_activity.jsonl (仅经 siteindex agent log 记录实际完成的工作)
  - SiteIndex todos.update (仅按用户明确要求)
---

# SiteIndex 数据使用规范

## 5 分钟全局认知接入流（任何 Agent 必读）

1. **第一步**：阅读项目根目录 `README.md`、`AGENTS.md`，了解项目概况、本月重点与注意事项（兼容旧标题『当前重点』）、工作规则与目录地图。
2. **第二步**：确定 `DATA_ROOT`：workspace 项目读取 `_site-index/workspace.json` 的 `layout`，取值为 `workspace` 时使用 `_site-index/`；legacy 项目使用 `index/`。如果 manifest 缺失或结构无效，不猜路径，停止依赖数据的写入并说明缺项。表路径使用 `DATA_ROOT/<DATA_SPEC 相对路径>`；工作区产物只按 manifest 的 `paths.<logical-key>` 解析。不得从目录名、旧项目习惯或相似项目推断路径。
3. **第三步**：阅读 `DATA_ROOT/context-brief.md`。该简报在 1 个文件中汇总了：
   - 品牌定位、受众、调性、核心 USP 与 SEO 核心关键词
   - 全站免邮门槛、配送/退换货/保修政策、官方客服与社媒主页、关键政策页 URL（标注 `[配置]` 或 `[提取自 URL]`）
   - 工作区 `01-brand` ~ `07-reports` 及 `_outputs` 下**已沉淀的文档、邮件模板、下载报表与待审产物只读清单**
   - 全站分类目录、价格带、导语摘要与代表商品 handle
   - 主推在售商品速查（含核心卖点 `highlights` 与规格参数 `specs`）、近期 EDM 活动冷却期及当前高优待办
4. **第四步**：根据具体任务按需读取下方对应数据表或调用 `siteindex query` / MCP 工具。只把台账写入 `DATA_ROOT` 中允许写入的文件；自动生成的数据由 SiteIndex 维护。GA4/GSC 快照按本 Skill 的专门规则处理。

## 任务路由

| 任务 | 使用 Skill |
|---|---|
| 查数据格式、查询或更新允许的台账、编辑 README 用户维护区块 | `siteindex-data` |
| 每日经营简报、每周优先任务与同对象复核 | `siteindex-data` |
| 全站技术/收录排查、分类页与商品落地页 SEO 诊断修复、孤岛页内链 | `siteindex-seo-audit` |
| 已有博客 SEO 更新改稿、按计划关键词起草新博客与关键词映射 | `siteindex-blog-writer` |
| 库存报告、断货波动分析与同步变更对比 | `siteindex-stock-report` |
| 商品标签、EDM 优先级、折扣档位、图片缺口/待转换排查与 SKU 手动首图 | `siteindex-sku-media-enrich` |
| EDM 计划、模板草稿、授权后的平台操作 | `siteindex-edm-plan`、`siteindex-edm-build`、`siteindex-edm-mc-send` |
| 页面视觉、专题页、Banner 或按品牌规范初始化邮件模板视觉稿 | `siteindex-page-design` |
| 外链与联盟合作候选核实、去重及进展登记（可选对接 LinkFlow） | `siteindex-link-prospect` |

Skill 查找顺序：优先读取 `workspace.paths.skills.dir`（模板默认 `.siteindex-skills/<name>/SKILL.md`）；旧项目可只读兼容 `_agent/skills/<name>/SKILL.md` 或 `_site-index/skills/<name>/SKILL.md`。不得自动迁移、复制或同时创建第二套目录。目标文件已存在时先比较差异；冲突则停止并报告项目相对路径及建议，用户指定的待审目录优先。

## 每日简报与每周派工

先确认当前项目，并优先调用 SiteIndex 结构化简报：

```bash
siteindex todo brief <project> --period daily --json
siteindex todo brief <project> --period weekly --json
```

`<project>` 沿用 CLI 现有的项目名/目录路径解析规则；从项目页发起时，优先使用指令中已核实的当前项目绝对路径。识别当前 CLI 是否支持 `todo brief`：若旧版 CLI 未提供该命令，回退到 `siteindex todo list <project> --json` 或只读 MCP `todo_list`，再结合下方项目事实补充。若已支持的命令执行失败、退出码非零或数据格式不可读，须报告失败及来源，不得当成空待办；其它可读数据只能形成标明不完整的简报。

JSON 沿用 CLI 外层 `{ok, exit_code, data}`。成功时读取 `data.version`、`period`、`scan`、`counts`、`attention`、`pending_review` 和 `overview`。`scan.status/evaluated_at/limitations` 表示本次扫描质量；`counts` 是完整计数，不能从被截断的 weekly `attention` 重算。每条任务保留 `dedupe_key`、`section`、`severity`、`status`、`subject`、`evidence`、`sources`（path、record_key、collected_at）、首次/最近发现时间、`note`、`next_step` 与 `verification_hint`。不得用自己生成的键替换原稳定键或对象。

- **每日简报**：列出全部 `open` / `in_progress` 事项，并把 `pending_review` 单列；用现有 `note` 和证据区分「需要人工处理」「Agent 可做」「待复核」。仅当现有 Skill 与证据明确支持本地工作时才归为「Agent 可做」；涉及用户决定、授权、外部效果或资料缺失时归为「需要人工处理」。输出项目实际覆盖日期与各来源窗口、采集/更新时间，不把简报生成时间当数据时间。只有单独的昨日数据或明确的昨日分日明细才称为「昨日」；多日合计即使覆盖昨天也按原窗口报告。ERP `sales_30d` 不得改写成昨日销量。
- **每周任务**：只从有证据的开放事项中派工，保留命令返回的优先顺序；回退到 list 时按 severity 高到低、同级 `in_progress` 优先、`first_seen_at` 早到晚、`dedupe_key` 稳定排序。先按 `dedupe_key` 去重，再最多列 5 项；`pending_review` 独立呈现，不占 5 项名额。`done` 和 `ignored` 只计数、不重新派发；已有 `open` / `in_progress` 项沿用原键与对象，不另造待办。
- 每项以原 `subject.kind/key/label` 指定对象，引用 `sources` 中的文件、记录键及采集时间，写明证据、下一步和可观察的验证方法。把 EDM 项交给 `siteindex-edm-plan` / `siteindex-edm-build`，非博客页面与全站技术 SEO 项交给 `siteindex-seo-audit`，博客文章项交给 `siteindex-blog-writer`；沿用 v0.16.0 已批准的活动与原文保护流程，无证据时不补凑任务。简报、草稿和复制的执行/复核指令本身不改变待办状态或备注。
- 「Agent 可做」仅表示现有 Skill 支持的本地分析或可审核草稿；不表示自动写外部服务、排期、发送、发布或执行需人确认的操作。
- `overview.state=unavailable` 不影响待办列表，但摘要中须注明概览数据不可用。GA4/GSC 只使用匹配当前项目站点的快照，保留各自 `from/to/updated_at` 和来源汇总；`0` 是有效数值，`null`/缺失是未知。ERP 快照仅在 scope 与项目一致时引用 `sales_30d`，且只对唯一 `matched` SKU 展示；同时注明 30 天窗口与 `synced_at`，不可作为日销量或网站库存。
- 按 `DATA_ROOT/logs/runs.jsonl` 和数据各自的 `checked_at`、`last_crawled`、`updated_at` 判断实际刷新时间；失败、partial、过期或扫描不完整时标为未刷新/待核实。`scan` 不是 `complete` 时，不能从未出现某条 finding 推断问题已解决，也不能把它标为 `done`。

### 人审、执行与复核

待办状态沿用 `open`、`in_progress`、`pending_review`、`done`、`ignored` 与现有历史。只读简报与用户审核不写状态/备注；只有用户明确要求修改时，才通过 `siteindex todo update <project> <dedupe_key> ...` 或 `todo_update` 写入用户明确指定的字段，其他字段保持原值。

用户确认人工动作已执行后，先按同一 `dedupe_key` 与同一 SKU、URL、活动或任务对象重新读取来源，确认有关数据已刷新并完成扫描。只有完整、时间晚于该动作且同对象证据符合 `verification_hint` 时，才向用户报告可完成；扫描失败、partial、旧数据或对象不一致均留作待复核。简报不得自行标记 `done`，也不建立额外审批记录或调度任务。

### 保存位置与重复派工

输出简报时，使用用户当次指定位置，其次 README「工作规则与偏好」约定的位置，再使用 `_site-index/workspace.json` 的 `paths.outputs`，最后使用 `paths.reports.inbox`。所有路径均经 manifest 解析；冲突或无法确定时不要创建固定目录，改在对话说明。保存的是待审简报，不覆盖数据源或原始报表。重复运行沿用相同的 `dedupe_key` 和状态；同一个待办只出现一次，已完成或已忽略项不重新派发。

### 跨次接续、暂缓与 ERP 人审

- 每次日报或周任务先按 workspace 映射读取最近一份同类交接稿，再查对应 `todo history`、`DATA_ROOT/logs/agent_activity.jsonl` 和原数据来源。旧稿与活动日志是交接线索，不替代本次扫描；保留原 `dedupe_key` 和对象，重新核对来源时间与当前状态，避免重复派发。
- 只有待办结果实际返回 `deferred_until`、`defer_reason` 和相应 history 时，才按暂缓决定执行。用项目时区判断业务日；业务日早于到期日不派发，到期后按同一 key 与对象重读。只有 complete scan 仍找到同一 finding，且来源采集日期不早于到期日，才可转为待复核；证据不足、来源缺失或扫描非 complete 时保留原状态和暂缓决定，不自动判完成。`done` / `ignored` 不因暂缓重开。当前 CLI/UI 未提供该决定时，不把日期塞入 `note`、不另造状态或提醒文件；说明决定尚未记录，保留人工处理。
- 对 ERP `unmatched`、`ambiguous`、`shared` 行，交审时列出网站 SKU、可核实候选及快照的 brand/shop/country 范围。只有项目与范围绑定的明确确认入口可用时才记录映射；不直接改写快照、不猜测或分摊销量。用户确认后成功同步，再回读同一范围的快照核实结果；缺失、错误或范围不符时不使用该数据。
- Skill 中心显示的是内置 `SkillInfo.version`、`has_update`、退役状态与目标状态（`latest` / `outdated` / `not_installed` / `unknown_path`）；不暴露目标副本版本号时不得推断。`local_newer` 表示本地副本较新，保持原样，不覆盖或同步。
- 项目目录更新先看应用中的 `workspace.updateDirectory` 预览：只在用户明确确认后新增 `auto_fixable=true` 的缺项；`false` 的冲突只报告并保留。以返回的 `repaired` 作为本次真实新增路径。接口未提供时只说明不可用，不编造 CLI 命令；不要扫描、迁移或覆盖用户目录。

### 仅记录实际完成的 Agent 活动

只有某项工作确实完成后，才可用现有命令记录实际 Agent 活动和项目内相对输出路径：

```bash
siteindex agent log <project> --agent "OpenMausBot" --task "<实际完成的工作>" --output "<项目内相对路径>"
```

不得用计划、草稿、未执行建议或未回读的外部操作冒充完成记录。下一次运行可读取该日志和 `siteindex todo history`，但是否完成仍按同一对象刷新后的来源证据判断。

## 数据目录

- README.md / AGENTS.md：项目概况、Agent 工作规则、用户维护区块与 SiteIndex 自动区块。
- DATA_ROOT/context-brief.md：面向 AI Agent 的 5 分钟全局认知简报（含工作区现有文件只读索引）。
- DATA_ROOT/site.json：站点、品牌、政策覆盖（`policies`）、抓取、分类、SEO、EDM 与计划配置；没有表主键。
  - 读取父子 SKU 家族时先看 `sku_grouping.mode`。`auto` 按 `parent_sku` → 示例指定（`manual`）→ Feed 变体组（`item_group_id` 存入 `product_id`）→ 标准化商品页 URL → 可选标题前缀 → 补充命名规则（仅 `use_fallback_rule: true`）依次识别，首个命中优先。`rule` 依次使用示例指定、命名规则、可选标题前缀。`off` 不分组。
  - `examples` 是已保存的多组 `{ parent, child }` 映射，直接指定子项归属，也可用于合成多套命名规则。无前缀规律的示例仍有效。仅当 `use_title_prefix: true` 时，才结合标题主干、SKU 前缀和变体证据识别剩余项，缺省关闭，不能仅凭标题相似归组。
  - `source: "page"` 商品暂不参与自动子变体拆分。可作为 Feed 子项的父 SKU，或沿用当前模式允许的显式父项、手动指定关系。其余按独立商品读取，标为「页面发现产品，暂不处理」，不计入 Feed 未归组（`unmatched`）。不要根据页面标题或型号自行补造子 SKU。
  - 旧项目缺少 `mode` 时，`enabled: true` 沿用原规则，否则只保留已有的显式父子关系。不要自行启用自动识别或回写配置。
- DATA_ROOT/.runner.json、DATA_ROOT/.lock：执行设备和运行锁，由 SiteIndex 维护。
- DATA_ROOT/site/：robots.txt、sitemaps.json、tech.json（全站免邮/退换/保修政策、关键页面 URL、联系方式与社媒链接）。
- DATA_ROOT/catalog/：sku 主表、产品详情、分类。
- DATA_ROOT/inventory/：当前库存、库存事件、每日分类汇总。
- DATA_ROOT/analytics/（可选）：由已绑定相应账号的 Agent 提供的 GA4 与 GSC 聚合快照；SiteIndex 只读取，不连接账号、不自动同步。
- DATA_ROOT/analytics/ga4.json（可选）：GA4 聚合快照；无文件时表示当前没有可读的 GA4 快照。
- DATA_ROOT/analytics/gsc.json（可选）：Search Console 聚合快照；与 SiteIndex 自有的 `seo/index_history.jsonl` 分开，不修改原生 GSC 历史。
- DATA_ROOT/erp/snapshot.json（可选，只读）：先核对 scope 中的品牌、店铺、国家，并说明统计区间 from 至 to 和同步时间 synced_at。文件缺失时仅报告网站数据。
  - 按 rows[].sku 关联网站 SKU。只有 match 为 matched 且 sales_30d 有值时才引用近 30 个完整日的销量。零是有效值，缺失不能填零。
  - unmatched、ambiguous、shared 分别表示未匹配、多个候选、多个网站 SKU 共用一个 ERP 子 SKU。列出待核对项，不分摊或重复累计销量。
  - stock_status 是 ERP 美国仓可售状态。原样引用，不推算补货数量或售罄天数。网站是否可购买仍查网站库存。Magento 变更只提出人工处理建议。
- DATA_ROOT/seo/：页面、问题、内链。
- DATA_ROOT/content/：博客索引和关键词映射台账。
- DATA_ROOT/ledgers/：手动首图、产品标签、EDM campaign、外链去重台账。
- DATA_ROOT/design/：tokens.json、brand.md、screenshots/。
- DATA_ROOT/views/：按 SKU 或产品聚合的只读视图。
- DATA_ROOT/reports/：daily 与 weekly 报告。
- DATA_ROOT/archive/、DATA_ROOT/logs/：归档、运行记录、校验报告和 Job 日志。
- DATA_ROOT/ 以外的项目文件和目录由用户管理：只在 README「工作规则与偏好」约定或用户当次指定的位置创建或修改文件；不要主动扫描、移动、改名或删除其他文件。

## 表、主键与关键字段

路径均相对于项目根目录。★ 表示主键；复合主键按列出的字段组成。

从 SKU 主表（`skus.jsonl`）读取在售商品时，只取 `status: "active"`。旧记录缺少 `source` 时按 Feed 读取。对应变体进入 Feed 后，`daily` 自动用 Feed 记录替换页面发现商品。同 SKU 原位更新并移除页面标记。若匹配到同一商品的不同 SKU，旧页面记录标为 `status: "removed"`、`removed_reason: "superseded_by_feed"`，仅作历史追溯，不与在售 Feed 变体重复统计。

| 路径 | 主键 | 关键字段 |
|---|---|---|
| DATA_ROOT/catalog/skus.jsonl | sku | product_id、parent_sku、handle、title、variant_title、url、category、categories、category_source、product_type_raw、description、highlights、attributes（color/size/material/pattern/shipping_weight 等）、custom_labels、price、currency、image_url、status、first_seen、last_seen、updated_at |
| DATA_ROOT/catalog/product_details.jsonl | handle | short_description（真实产品短描述 ≤300 字）、highlights（核心卖点 ≤8 条）、specs（结构化规格表 ≤20 项）、faqs（页面问答 ≤10 条）、warranty_note、rating、review_count、breadcrumbs、gallery、related_handles、badges、shipping_note、last_crawled |
| DATA_ROOT/catalog/categories.json | slug | name、url、parent、source、title、meta_description、intro_excerpt（分类导语摘要 ≤240 字）、price_min、price_max、top_handles（代表商品 ≤5 个）、product_count、sku_count、in_stock_count、intro_text_words、last_seen |
| DATA_ROOT/inventory/latest.jsonl | sku | stock_status、qty、since、checked_at |
| DATA_ROOT/inventory/events/YYYY-MM.jsonl | date + sku + type | from、to、category、title；type 为 stock_change、price_change、new_sku、removed_sku、restored_sku 或 feed_anomaly |
| DATA_ROOT/inventory/daily_summary.csv | date + category | total、in_stock、out_of_stock、preorder、unknown |
| DATA_ROOT/analytics/ga4.json | version=1 快照 | source=`ga4`、site_url、from、to、updated_at、totals.sessions/active_users/key_events、pages[].url/sessions/active_users/key_events（指标可为 null） |
| DATA_ROOT/analytics/gsc.json | version=1 快照 | source=`gsc`、site_url、from、to、updated_at、totals.clicks/impressions/ctr/position、pages[].url/clicks/impressions/ctr/position（指标可为 null；ctr 范围 0–1） |
| DATA_ROOT/seo/pages.jsonl | url | page_type、status_code、title、meta_description、canonical、indexable、in_sitemap、google_indexed、schema_types、links_internal_in、last_crawled |
| DATA_ROOT/seo/issues.jsonl | url + rule | severity、detail、status、first_seen、last_seen |
| DATA_ROOT/seo/links.jsonl | from + to + anchor | to_type、nofollow |
| DATA_ROOT/content/blog_index.jsonl | url | slug、title、published_at、category、tags、meta_description、excerpt（正文首段摘要 ≤240 字）、word_count、outline、has_faq、faq_questions（FAQ 问题列表 ≤10 条）、primary_keyword、links_internal、links_products、links_in、linked_out_of_stock |
| DATA_ROOT/content/keywords.jsonl | keyword（小写） | target_url、role、intent、cluster、status、priority、source、note、updated_at；搜索量、难度、排名字段为预留 |
| DATA_ROOT/ledgers/sku_media.csv | sku + image_role | image_url、alt_text、source、width、height、updated_at、media_id、source_hash、image_source_preference |
| DATA_ROOT/ledgers/sku_tags.csv | sku | tags、priority、exclude_edm、email_blurb、season、note、updated_at、discount_tier |
| DATA_ROOT/ledgers/edm_campaigns.jsonl | campaign_id | date、theme、status、subject、preheader、handles、promo_code、send_date、mailchimp_campaign_id |
| DATA_ROOT/ledgers/outreach.jsonl | domain（小写） | added_at、status、linkflow_id、topic、note、target_url、live_link |
| DATA_ROOT/views/products.jsonl | handle | product_id、title、url、category、price_min、price_max、currency、image_url、image_source、variant_count、skus、stock_status、tags、priority、exclude_edm、email_blurb、short_description、highlights、specs、attributes_summary、custom_labels、rating、review_count、first_seen、status |
| DATA_ROOT/views/sku_stock.jsonl | sku | title、variant_title、category、price、stock_status、since、days_in_status、online_rate_7d、online_rate_30d、history_30d、last_change_at |
| DATA_ROOT/logs/runs.jsonl | run_id | job、trigger、device_name、started_at、finished_at、status、counts、errors |
| DATA_ROOT/logs/validation.json | 不适用（报告） | checked_at、trigger、summary、files[].path、kind、status、rule、message、line、repair |
| DATA_ROOT/design/tokens.json、DATA_ROOT/design/brand.md | 不适用 | colors、typography、spacing、radius、buttons、email_safe 及面向 Agent 的视觉与 EDM 邮件安全内联样式规范手册 |
| DATA_ROOT/site/sitemaps.json、DATA_ROOT/site/tech.json | 不适用 | sitemap 与全站技术/政策档案（`key_pages`、`policies` 免邮/退换/保修、`contact` 客服邮箱电话、`social_links`、`trust_badges`） |

### GA4 / GSC 聚合快照

这些是已授权 Agent 提供的可选来源，不是 SiteIndex 的 OAuth、定时同步或联网抓取功能。Agent 必须使用其已绑定且获准访问的 GA4/Search Console 账号；不得要求用户把账号凭据复制到项目，也不得调用 SiteIndex 外的未授权账号。

- 写入前核对当前项目与账号中选定的网站/资源一致，并确认用户指定的 `from`、`to` 日期范围；日期必须是 `YYYY-MM-DD`。项目或范围不明确时先询问，不自行挑选其他站点或扩大时间窗。
- GA4 文件 `DATA_ROOT/analytics/ga4.json` 的 `source` 必须为 `ga4`；指标仅为 `sessions`、`active_users`、`key_events`。GSC 文件 `DATA_ROOT/analytics/gsc.json` 的 `source` 必须为 `gsc`；指标仅为 `clicks`、`impressions`、`ctr`、`position`。
- 两种快照均包含 `version: 1`、`source`、`site_url`、`from`、`to`、`updated_at`、`totals`、`pages`。`updated_at` 使用带时区的 ISO 8601 时间。`pages` 可为空；每项按 `url` 标识页面并包含该来源的上述指标。
- `totals` 与每条 `pages[]` 记录都必须包含该来源列出的全部指标字段；每个指标使用数字或 `null`。真实的 `0` 必须保留为 `0`；缺失值写 `null`，不可补零。GA4 与 GSC 各自独立读取、验证和保存；一个来源不可用不阻止另一个来源的有效快照。
- `totals` 必须采用来源返回的汇总指标，不得通过相加 `pages` 推算；不得纳入用户级或其他非聚合数据。不得把 GA4/GSC 快照写进 `seo/index_history.jsonl` 或覆盖 SiteIndex 维护的数据。
- 只有在来源请求、完整性检查和格式校验均成功后才替换对应快照。认证/权限/网络失败、响应不完整或写入失败时保留旧文件；如果原文件不存在，则保持缺失并报告原因。写入同目录临时文件后原子替换，使用 UTF-8 无 BOM、2 空格缩进并以换行结尾；写后重新读取并核对 `source`、项目资源、日期范围和指标。
- 两个文件分别提交，不能因一个失败而清空或重写另一个。SiteIndex 只读展示这些快照，不会替 Agent 获取数据或刷新数据。

#### 可复制的最小合成示例

以下片段只演示结构；站点与页面地址均使用保留测试域 `.example.test`，不得把示例指标当作项目事实。

GA4（`DATA_ROOT/analytics/ga4.json`）：

```json
{
  "version": 1,
  "source": "ga4",
  "site_url": "https://shop.example.test/",
  "from": "2026-12-01",
  "to": "2026-12-07",
  "updated_at": "2026-12-08T02:00:00Z",
  "totals": { "sessions": 0, "active_users": null, "key_events": 0 },
  "pages": [
    { "url": "https://shop.example.test/", "sessions": 0, "active_users": null, "key_events": 0 }
  ]
}
```

GSC（`DATA_ROOT/analytics/gsc.json`）：

```json
{
  "version": 1,
  "source": "gsc",
  "site_url": "https://shop.example.test/",
  "from": "2026-12-01",
  "to": "2026-12-07",
  "updated_at": "2026-12-08T02:00:00Z",
  "totals": { "clicks": 3, "impressions": 20, "ctr": 0.15, "position": 4.2 },
  "pages": [
    { "url": "https://shop.example.test/", "clicks": 3, "impressions": 20, "ctr": 0.15, "position": 4.2 }
  ]
}
```

`sku_media.csv` 的 `image_source_preference` 是可选的逐 SKU 来源偏好：`feed` 或 `manual`。空值/缺失表示沿用自动选图；父 SKU 的偏好不传播给子 SKU。`products.jsonl` 的 `image_source` 与 `image_url` 表示当前实际解析出的来源与图片地址。

## 查询与台账命令

query 只读已索引的数据。项目参数可传项目目录或项目名；字段筛选通过选项传入，翻页用 page 和 size。

### MCP 工具映射

以下工具由 CLI stdio 当前公布；待办更新会改动指定待办字段，其余为只读。

| 任务 | CLI stdio MCP 工具 |
|---|---|
| SEO 页面摘要、问题候选、内链上下文 | `seo_page_brief`、`seo_issue_candidates`、`seo_internal_link_context` |
| 商品摘要、变更和父子 SKU 家族 | `product_sku_brief`、`product_changes`、`product_group_family` |
| EDM 候选、图片缺口、安全检查 | `edm_candidates`、`edm_media_gaps`、`edm_campaign_safety` |
| 查看或更新项目待办 | `todo_list`、`todo_update` |

MCP 工具名不是 CLI 子命令；参数以当前工具 schema 为准。

### Desktop 远程 MCP operations（v1.1.0）

**MCP-only 远程 operations 工具只由 Desktop MCP Host 的 operations 授权提供，不是 CLI stdio 能力；basic 密钥只保留原三项工具。** 调用范围由密钥绑定的单一项目决定，参数中不传项目路径、密钥或授权级别。

新增的只读工具为：`project_overview`、`product_search`、`inventory_changes`、`erp_products`、`ga4_report`、`gsc_report`、`seo_issues`、`edm_history`、`content_search`、`todo_brief`；operations 授权下的 `product_sku_brief`、`edm_candidates`、`seo_page_brief` 使用扩展结果。列表筛选后分页，`page` 从 1 开始，`limit` 默认 20、最大 50；先读 `total`，再按需获取剩余页。保留来源时间/窗口、`null` 与 `0` 的差异。ERP 只按当前连接范围返回，shared SKU 不分摊销量。工具不暴露项目路径、凭据、任意日志或个人备注。

- **运营简报**：以 `project_overview` 核对健康状态和各来源更新时间；用 `todo_brief(period="daily"|"weekly")` 获取全量待处理/待复核摘要；按需用库存、产品、ERP、GA4/GSC、SEO、EDM 和内容工具补充证据。周待办最多 5 项，暂缓项不进入派工。只输出来源能支持的结论；MCP 不提供的待审目录、活动日历或人工确认状态要向用户索取。
- **EDM 选品**：用 `edm_candidates` 过滤并分页，再用 `edm_history` 查实际活动记录；只有当 `erp_products` 的项目范围与当前授权范围一致且 SKU 唯一匹配时才引用销量。MCP 不读取模板或批准日历、不访问 Mailchimp，也不能写本地 HTML/台账；若用户未提供批准日期、主题或模板，先标缺失。该模式仅在回复中给出候选与排除理由，不声称已建稿、排期或发送。
- **SEO/内容更新**：以用户给定的准确 URL 调用 `seo_page_brief`、`seo_issues`、`gsc_report`、`ga4_report` 和 `content_search(kind="blog", url=...)`。页面/分析关联只接受相同项目下的精确 URL，不猜非唯一映射。若工具结果没有完整原文，要求用户提供原文后再写实质改稿；MCP-only 模式不抓取网页、不访问本地项目、不写文件或台账，只在回复中产出有证据的机会和待补项。

远程工具名与 CLI 子命令不是同一接口，参数以 Desktop Host 当前公布的 schema 为准；不要把远程 operations 工具描述成本机 stdio 能力。

~~~~bash
siteindex query <project> products --stock in --page 1 --size 50 --json
siteindex query <project> sku-stock --status out_of_stock --page 1 --size 50 --json
siteindex query <project> keywords --status planned --page 1 --size 50 --json
siteindex query <project> edm-media-gaps --stock in_stock --json
siteindex query <project> edm-campaign-safety --date 2026-12-25 --sku DEMO-001 --json
siteindex edm set-image <project> --sku DEMO-001 --url https://cdn.example.test/p.jpg --only-child
siteindex changes <project> --since <runId> --json
~~~~

台账优先通过 ledger 命令合并写入，不能用整文件覆盖来丢弃其他记录。rows 文件按台账格式提供 JSON/JSONL；sku_media 和 sku_tags 使用固定表头 CSV。标准输入可用短横线。

~~~~bash
siteindex ledger upsert <project> keywords --rows <file|-> --json
siteindex ledger upsert <project> sku_media --rows <file|-> --json
siteindex ledger upsert <project> sku_tags --rows <file|-> --json
siteindex ledger upsert <project> edm_campaigns --rows <file|-> --json
siteindex ledger upsert <project> outreach --rows <file|-> --json
siteindex ledger delete <project> <ledger> <primary-key> --json
~~~~

只向允许 agent/user 写入的台账提交变更：keywords、sku_media、sku_tags、edm_campaigns、outreach。写入前读取当前记录，按主键合并；先验证新增值来自用户、README 或可信的项目数据。命令不可用时，按下一节直接读写允许的台账文件。

### 关键词台账必填字段与枚举

`keywords` 必须经 `siteindex ledger upsert` 写入；命令不可用时保留待提交副本，不直接覆盖台账。其数据文件为 `DATA_ROOT/content/keywords.jsonl`。

- 新记录必须包含 `keyword`（小写）、`target_url`（字符串或 null）、`role`、`intent`、`cluster`（字符串）、`status`；`updated_at` 为 `YYYY-MM-DD`，CLI 缺省按项目时区补当天日期。
- `role` 仅 `primary` / `secondary`；同一目标 URL 只能有一个 `primary`。
- `intent` 仅 `informational` / `commercial` / `transactional` / `navigational`。
- `status` 仅 `planned` / `drafting` / `live`。观测状态、主题分类不能替代这些枚举；额外分析信息可保留在扩展字段中。
- 不以 `checked_at` 替代 `updated_at`，不以 `notes` 替代 `note`；不确定的业务字段先保留待确认，不自行编造。部分更新保留已有字段；提交后运行 `siteindex validate <project> --file <台账相对路径> --json` 回读确认。

## 直接读写格式与排序

- 文本使用 UTF-8 无 BOM、LF 换行；JSONL 每行一个紧凑 JSON 对象，无空格。
- JSONL 对象键顺序严格遵循对应 schema 的 properties 顺序；记录按主键逐字段字符串升序，使用普通字符串比较，不用 localeCompare。
- CSV 使用 DATA_SPEC 定义的固定列顺序；记录按主键升序；多值用分号分隔，空值写空单元格。
- JSON 使用 2 空格缩进并以换行结尾。日期为 YYYY-MM-DD；时间为带时区的 ISO 8601；空值为 null。
- 合并时保留其他行和未知但合法的字段；不要重排字段、改写无关值或修改自动生成数据。
- 直接落盘应先写同目录临时文件，再原子替换目标文件；不要留下半截文件。
- 默认只写上述台账路径；GA4/GSC 文件只能按本 Skill 的专门快照流程写入。README 用户区块仅在用户明确要求时编辑；不要写入 SiteIndex 维护的其他数据。

### README 用户维护区块编辑边界

- 仅在用户明确要求时修改项目根目录 `README.md` 的「项目概况」「本月重点与注意事项（兼容旧标题『当前重点』）」「工作规则与偏好」三个用户维护区块；不确定业务事实时先询问用户，保留未要求修改的原文。
- 写入前必须向用户展示修改前后的差异对比并取得明确确认。
- 严禁改动任何 `<!-- siteindex:auto:... -->` 自动生成区块，不创建或修改 `_about.md`，不得遍历或管理用户工作目录，也不得借编辑 README 改动 `AGENTS.md`、`CLAUDE.md` 或 `DATA_ROOT/` 下的任何数据文件。

## 不得编造

不得编造 SKU、价格、库存状态或数量、图片 URL，也不得编造商品材质、尺寸、容量、核心卖点、免邮门槛、退换货或保修期限。
- 商品事实（卖点、规格参数、变体属性、短描述）优先直接从 `DATA_ROOT/views/products.jsonl`（或 `DATA_ROOT/catalog/product_details.jsonl`）的 `highlights`、`specs`、`attributes_summary`、`short_description`、`email_blurb` 读取。
- 全站政策（免邮门槛、配送、退换货、保修、客服邮箱电话、社媒链接、关键页面 URL）从 `DATA_ROOT/site/tech.json` 或 `DATA_ROOT/context-brief.md` 读取。
- 缺失、冲突或数据过期时应说明来源和日期并询问用户；没有来源的值保持空/null 或标注「待补充」，绝不能用相似产品补齐。
