# SiteIndex · 数据规范（schema_version 1.1）

> 本文是数据格式的唯一依据。机器可读定义在 `schemas/`，TypeScript 类型在 `packages/shared/src/models.ts`，路径常量在 `packages/shared/src/paths.ts`——三者必须与本文一致，改动时同一个 PR 一起改。
> `reference/` 中的 Python 参考实现使用 1.0 的旧目录，路径对照见第 9 节。

## 1. 项目文件夹

> 2026-10-27 起：软件不再管理工作区文件夹，聚焦网站数据索引，见 `docs/decisions/2026-10-27-data-index-focus.md`。

```
{projects_root}/example-project/
├── README.md                     项目说明（用户区块 + 自动区块）
├── AGENTS.md                     "先阅读 README.md"
├── CLAUDE.md                     "@README.md"
├── _agent/skills/{name}/SKILL.md 软件分发的 skill + _agent/skills/manifest.json
├── index/                        ← 网站数据（软件维护，台账除外）
│   ├── site.json                 站点配置
│   ├── context-brief.md          面向 AI Agent 的 5 分钟全局认知简报（含工作区资产只读索引）
│   ├── .runner.json              执行设备
│   ├── .lock                     运行锁（仅运行中存在）
│   ├── erp/        snapshot.json  归一化 ERP 快照（不含凭据与原始表）
│   ├── site/        robots.txt · sitemaps.json · tech.json
│   ├── catalog/     skus.jsonl · product_details.jsonl · categories.json
│   ├── inventory/   latest.jsonl · events/YYYY-MM.jsonl · daily_summary.csv
│   ├── analytics/   ga4.json · gsc.json（已绑定 Agent 提供的只读快照）
│   ├── gsc/         history.json（SiteIndex 原生 Search Console 历史）
│   ├── seo/         pages.jsonl · issues.jsonl · links.jsonl
│   ├── content/     blog_index.jsonl · keywords.jsonl(台账)
│   ├── ledgers/     sku_media.csv · sku_tags.csv · edm_campaigns.jsonl · outreach.jsonl
│   ├── design/      tokens.json · brand.md · screenshots/
│   ├── views/       products.jsonl · sku_stock.jsonl
│   ├── edm/         ← 用户或 EDM 技能管理的导出文件
│   ├── reports/     daily/YYYY-MM-DD.md · weekly/YYYY-Www.md
│   ├── archive/     YYYY-MM/*.gz
│   ├── _backup/     <job>/（每个任务写入前自动保留最近 1 份有效备份与 manifest.json，不膨胀磁盘）
│   └── logs/        runs.jsonl · validation.json · jobs/{runId}.log
└── …                              ← 用户自己的工作目录（软件不创建、不读写）
```
项目目录应为每台设备本机非同步位置中的独立副本；当前版本不支持云盘同步同一份项目。SiteIndex 能尽力识别常见云同步根目录，已识别位置中的旧项目可读但不可写，需用户手动复制到本机非同步目录后重新添加。未知位置不表示已验证为本机，用户必须自行确认所选目录不受云同步服务管理。本机缓存与项目副本分开存放：`{cache_dir}/{projectId}/index.db`、`{cache_dir}/{projectId}/ui-state.json`。

workspace 布局使用 `_site-index/` 替代上图的 `index/`；`_site-index/edm/` 由 EDM 技能/用户维护。SKU 清单导出通过 Desktop 原生另存对话框交给用户选择保存位置，不再写入项目内的固定 canonical 路径。

## 2. 写入权限

| 路径 | 写入方 |
|---|---|
| `index/`（下列台账除外） | 仅 SiteIndex（执行设备的定时任务，或用户手动触发） |
| `index/edm/*`、`_site-index/edm/*` | 用户或 EDM 技能；SiteIndex 的清单导出不会写入项目内固定路径 |
| `index/site.json` | SiteIndex 设置界面 / 用户手改 |
| `index/erp/snapshot.json` | 仅 SiteIndex；保存当前项目所选 ERP 范围的归一化快照 |
| `index/analytics/ga4.json`、`index/analytics/gsc.json` | 已绑定 Agent 写入；SiteIndex 只读展示 |
| `index/content/keywords.jsonl`、`index/ledgers/*` | agent 与用户，经 `siteindex ledger` 或软件界面；手写须严格遵守格式与排序 |
| `index/logs/agent_activity.jsonl` | agent 经 `siteindex agent log` 追加写入（软件只读展示，不扫描项目工作目录） |
| `index/todos/manual-state.jsonl`、`index/todos/history.jsonl` | 软件界面，或 agent 经 `siteindex todo update` / MCP `todo_update` 写入 |
| `README.md` 用户区块 | 用户、agent、软件（README 页） |
| `README.md` 自动区块、`_agent/`、`AGENTS.md`、`CLAUDE.md` | 仅 SiteIndex |
| `index/`、`_agent/` 以外的其他目录与文件 | 用户与 agent 自由使用，软件不读写、不校验 |

## 3. 通用格式

- UTF-8 无 BOM，LF 换行
- **JSONL**：一行一个对象；按主键升序（逐字段字符串比较，不用 localeCompare）；键顺序 = schema `properties` 顺序；`JSON.stringify` 无空格
- **CSV**：首行表头（固定顺序）；按主键升序；多值 `;` 分隔；空值为空单元格
- **JSON**：2 空格缩进，末尾换行
- 日期 `YYYY-MM-DD`；时间 ISO 8601 带时区（项目 `timezone`）
- 金额为 number；货币单独字段
- URL 为绝对地址，去掉 utm_*、gclid、gbraid、wbraid、srsltid、fbclid、mc_*、_ga 与空值参数
- 空值为 `null`
- Core 数据写入为原子写（临时文件 → fsync → rename，Windows 占用重试）。EDM Save As 遵循 §3.1 的 no-clobber / 条件更新规则，不通过 Core 的通用原子写接口接收或写入用户选择的路径。

### 3.1 EDM SKU 清单（生成的 Markdown）

- `edm.exportIndex(projectId)` 只接收项目 ID，不接受 SKU 子集、文件名或输出路径。Core 按对应布局读取 `views/products`、`ledgers/sku_media` 与 `ledgers/sku_tags`，确定性渲染完整清单并把内容与统计交给 Desktop；Core 不写导出文件。
- CLI 使用独立命令 `siteindex edm export-index <project> --output <path>`；必须由调用方显式提供输出路径，缺失路径时返回参数错误且不写入。CLI 调用 Core 的只读 renderer 后只创建新文件，不覆盖任何已有文件；目标已存在且字节相同时返回 unchanged、不重写，内容不同时返回 `EDM_INDEX_CONFLICT` 并保留原文件。临时文件和 no-clobber 发布必须在目标同一目录；平台不能确认独占发布时拒绝写入。该 CLI 路径策略不改变 Desktop 的原生另存契约。
- Desktop 主进程打开原生另存对话框并负责保存。renderer 不提供路径、不接收 Markdown 内容或绝对路径；新 bridge 成功结果只向 renderer 返回不含路径分隔符的文件 basename、SKU 计数和待补图计数。`created` 表示目标此前不存在并以 no-clobber 方式创建；`updated` 表示项目目录外的已有目标已获原生覆盖确认并安全更新；`unchanged` 表示目标内容已与渲染内容相同且无需重写。取消保存对话框或系统覆盖确认时返回 `status: "cancelled"`，不得显示成功提示。
- 用户项目目录内的已有文件一律不得被覆盖；若选择了项目目录内的已有目标，返回 `EDM_INDEX_CONFLICT` 并保留原文件。用户可在项目目录内选择一个不存在的新目标，但必须先确认规范化真实目标仍位于项目根目录内、路径祖先均安全，并用 no-clobber 原语创建；任一项无法确认就拒绝写入。项目目录外的已有目标只有在原生覆盖确认完成后才可更新。保存前后若目录身份、目标类型或目标状态发生变化，或实现无法安全确认写入结果，必须 fail closed 并保留现有文件；不能依靠字符串路径前缀判断项目目录，也不能用普通“检查后无条件 rename”声称消除了 symlink/junction、目录替换或并发竞态。平台/同步盘无法提供经过验证的 no-clobber 或条件替换语义时，应拒绝写入。
- 文件首行是 `<!-- siteindex:generated:edm-sku-index:v1 -->`，其后为 `# EDM SKU Index` 标题、空行、Markdown 表格；表头顺序固定为 `SKU | 标题 | 短描述 | URL | 图片 URL | 原价 | 折扣价 | 库存`，随后一行使用相同列数的 `---` 分隔符。单元格先将 `\` 写为 `\\`，再将 `|` 写为 `\|`，CR/LF 换行写为 `<br>`；null/缺值为空单元格。金额使用不带千位分隔符和货币符号的十进制数，URL 使用规范化 HTTP(S) 地址。
- 默认按父商品/家族去重，按 §3.3 保留价格区间、真实代表 SKU 与子 SKU 追溯；仅明确变体定向活动时逐子 SKU 导出。图片按 §3.3 统一选择有效 `image_role=main` 手动图，再取 feed / gallery 抓取图，所有候选过滤占位图。EDM 清单排除 WebP；无可用图时写“待补图”。短描述来自 `sku_tags.email_blurb`。
- `edm.discount_tiers` 是用户可选的百分比档位数组，元素必须是互不重复的整数 `1..99`；省略或空数组表示未启用折扣。每个 canonical 导出行必须单独选择其中一个档位；不推断、不按行顺序分配，也不自动采用最高/最低档。选择值保存在 `sku_tags.discount_tier`，其 CSV 列追加在 `updated_at` 后。缺少该列、缺少记录、空值或 null 都表示未选择，输出“折扣价”空单元格；旧台账无需迁移即可读取。未配置的值或不是整数 `1..99` 的值在已有台账中按未选择处理；通过 `edm.setDiscountTier` 写入不存在于配置列表中的值时返回 `EDM_DISCOUNT_TIER_INVALID`，不修改文件。配置数组含重复项、非整数或越界项时按 `CONFIG_INVALID` 处理。
- 普通导出行的选择键为真实 SKU；父子分组导出行的选择键为确定性生成的父 SKU。父行读取并写入父键自己的档位，明确取代“沿用代表子 SKU 档位”的旧草案；不得从任何子 SKU 继承，也不得向子 SKU 批量传播。规则变化后暂时不再生成的父键台账行应保留并报告为失联引用，不得由自动整理删除；再次生成同一父键时恢复使用。父键只作为清单行键，不创建虚拟库存。清除选择使用 null。UI 选择入口属于 D 的 `EdmPage`，使用项目配置列出档位并通过可选的 `edm.setDiscountTier` 保存；旧 bridge 不提供该方法时必须禁用选择并保持只读。
- 折扣价以当前有效正价 `price > 0` 为基数（包括 feed 当前有效的 `sale_price`），按 `price * (100 - discount_tier) / 100` 计算；已有效的 feed sale 仍作为当前售价继续计算此档，不回退到 `compare_at_price`。父行使用可追溯代表 SKU 的当前有效正价，保留 §3.3 的区间语义；无有效正价时原价与折扣价均留空并进入待补全，不得输出父零价或 `0.00` 折扣价；折扣舍入为零时也不得输出零价供发送。每个导出行的 `site.json.currency` 与所用 SKU 的 `currency` 必须是已知 ISO 4217 字母代码并一致（大小写归一后比较）；任一导出行未知、缺失或不一致时，整个 render/export 以 `EDM_CURRENCY_INVALID` 失败且不生成/替换目标文件。Core 使用固定的 ISO 4217 币种小数位表；支持 0、2、3 位，其他或未知币种 fail closed。原价与折扣价都格式化为对应的固定小数位（例如 JPY `1250`、USD `12.50`、KWD `12.500`），不带符号或千分位。折扣乘法采用十进制精确计算，在目标币种最小单位上按 half-up 舍入（非负中点进位）；不得用二进制浮点格式化决定结果。
- 同一份输入必须产生字节一致的清单：SKU 字典序按 `compareKeys`，不含生成时间、不依赖本机 locale、用户保存位置或遍历顺序；UTF-8 无 BOM、LF、末尾一个换行。用户选定目标后，若已有文件字节已与渲染结果一致则返回 `unchanged` 且不重写；新建目标返回 `created`，实际替换已有目标返回 `updated`。
- 写入可能已经完成但 Desktop IPC 确认丢失时返回 `EDM_EXPORT_OUTCOME_UNKNOWN`（中文 message：“清单写入结果暂无法确认，可重新生成以核对。”）；调用方不得把它当作“未写入”或自动盲目重试。目标占用或无权限等确认未写入错误使用 `WRITE_FAILED`；所有错误 message/detail 不得泄露绝对路径、凭据或原始服务响应。旧 bridge 返回的 `path` 仅为迁移兼容，新 bridge 不返回该字段。

### 3.2 EDM media Job 的历史恢复字段

- 新 media Job 的最终 `JobResult` 与 `RunLog` 记录请求 SKU（去重后保持请求顺序）、`media_batch_state`、已确认的 `media_results`、结果未知 SKU、确认未开始 SKU，以及可选的 `WP_AUTH_FAILED` / `WP_FORBIDDEN` 批次错误码。
- 三组 SKU 必须无重叠且完整分区请求列表：`media_results[].sku`、`media_unknown_skus`、`media_not_started_skus`；每组成员各自保持请求顺序。`complete` 表示每个请求 SKU 都有已确认结果；`interrupted` 表示批次提前结束、未完成项均能确认尚未开始；`outcome_unknown` 表示至少一个 SKU 无法确认是否已开始处理或其外部副作用结果。`outcome_unknown` 时不能把不确定项报告为失败或未开始。
- 401/403 停批时，失败 SKU 保留在已确认结果中，`media_error_code` 说明原因，后续且能确认未开始的 SKU 列入 `media_not_started_skus`。硬退出时只保存有持久证据的完成结果；无法确认是否开始或是否成功的 SKU 列入 `media_unknown_skus`。若没有可靠进度检查点，全部未能确认的请求都标未知，不凭数组缺项推断未开始。
- `jobs.history(projectId)` 只返回该项目的记录，media 字段写回原项目 `runs.jsonl`。旧 `RunLog` 没有这些可选字段时表示结果不可恢复，不等于空结果；读取时不迁移或重写旧行。
- shared 的 `isValidMediaSkuRecoveryPartition(value)` 直接接收 `JobResult` 或 `RunLog` 原对象，并读取 `media_requested_skus`、`media_batch_state`、`media_results`、`media_unknown_skus`、`media_not_started_skus`，调用方无需改名映射；缺少字段的旧记录返回 `false`。验证器只检查对象/数组/字段类型、枚举和 SKU 分区结构，不证明外部操作的真实结果，也不证明 `reason` / `image_url` 已脱敏，脱敏责任仍在产生实时结果与历史记录的实现层。
- `reason`、`errors`、`summary` 不得包含 WordPress 用户名/口令、Authorization、凭据、原始认证响应或本机绝对路径。`image_url` 仅返回无 userinfo 和凭据参数的 HTTP(S) 地址；无法确认安全时省略。脱敏必须同时覆盖实时事件和持久历史。

### 3.3 EDM 与 Agent 数据可信度（v0.12.0）

- **A1 · 选品粒度**：EDM 与下游 Agent（含 mausbot）默认按父商品/家族去重，并保留可追溯子 SKU 列表（复用 `ProductView.skus` 与家族查询）；仅明确变体定向活动逐子 SKU 选品。代表 SKU 必须是可追溯真实 SKU；父键不创建虚拟库存，也不使家族重复计数。
- **A2 · 首图**：EDM 表格、候选查询、Markdown 导出、邮件草稿渲染共用同一有效图口径：显式逐 SKU 来源偏好 `manual` / `feed` 优先；偏好缺失/null 时沿用既有自动顺序：有效手动首图优先，其次抓取图（feed 首图，再回退 `product_details.gallery`）。所有候选经 `sanitizeProductImageUrl` 过滤占位图，并通过 EDM 图片格式校验；无效手动图不得阻断有效抓取图回退。media Job 同样接入此来源解析和 gallery 回退，转换结果仍须满足 EDM 格式要求。修改父图只修改父键，不隐式写入或覆盖子 SKU；批量覆盖子 SKU 必须为显式独立操作。
- **A3 · 价格**：沿用 §5.16 有效正价聚合，数据层保留 `price_min` / `price_max` 与 `representative_sku`；同价可用单价，异价邮件模板必须展示「起价」（如 `From $30.00`），不得把父零价或最低子价包装为全家族固定成交价。Markdown 保留既有列结构与金额格式，但代表 SKU 的价格不能被解释为全家族固定价；区间与代表关系须可通过场景/家族数据追溯。无正价不生成 `0` / `0.00` 原价或折扣价。
- **A4 · 准入与健康**：无有效正价、库存未知或过期的商品进入「待补全」，与可直接制作/发送的 EDM 候选集合分离。库存是否过期须依据最后有效核验时间和可解释的新鲜度规则判断；缺失核验证据不得视为新鲜。Agent 返回底层真实 `stock_status` 与 `stock_checked_at`，不能套用产品页将 `unknown` 显示为缺货的界面映射；项目运行时间不能替代逐 SKU 核验时间。家族准入须有对应有效价格与库存证据，不得拼接一个子 SKU 的低价和另一个的有货状态来声称该低价可成交。
- **可选候选契约**：`EdmCandidate` 增加 `price_min?: number | null`、`price_max?: number | null`、`representative_sku?: string | null`、`stock_checked_at?: string | null`、`edm_ready?: boolean`、`readiness_issues?: string[]`。`stock_checked_at` 为 ISO 8601 最后有效核验时间，无证据为 null；家族时间须能追溯到支撑其准入的真实 SKU。`edm_ready=true` 仅表示通过本地商品数据准入，不证明邮件受众、同意或 ESP 状态；省略字段表示旧结果未提供该判断，不能默认当作 true。待补全原因用 `readiness_issues` 解释，不以空数组代替未完成检查。
- **不可用与空列表**：保留 `ScenarioQueryResult` 的质量、来源、缺失字段与异常元数据；`data: null` 表示数据不可用，不等于查询成功且 `rows: []`。不完整输入不得产生“无问题”或安全检查 `clear`；手动首图保存成功后，图片列表、候选、缺图与活动安全等关联场景查询须失效重取，避免 Agent 与界面继续消费旧图。

## 4. 配置文件

### 4.1 `index/site.json`

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `schema_version` | string | ✓ | `"1.1"` |
| `domain` / `base_url` | string | ✓ | `shop.example.test` / `https://shop.example.test` |
| `platform` | enum | ✓ | `magento` `wordpress` `woocommerce` `shopify` `other` |
| `currency` `locale` `timezone` | string | ✓ | |
| `markets` | string[] | | |
| `brand` | object | ✓ | `name`✓ `tagline` `voice` `audience` `usp[]` |
| `policies` | object | | `free_shipping_threshold` `shipping_summary` `return_summary` `warranty_summary` `support_email` `support_phone` `social_links` `key_pages`（人工覆盖优先于自动提取） |
| `sitemaps` | string[] | ✓ | |
| `crawl.adapter` | string | ✓ | `gmc_feed` |
| `crawl.feed_url` | string \| string[] | ✓ | |
| `crawl.sku_field` | string | | 默认 `id` |
| `crawl.category_depth` | int | | 默认 1；feed 分类层级 |
| `crawl.missing_as` | enum | | `out_of_stock`（默认）/ `removed` |
| `crawl.missing_removed_after_days` | int | | 默认 30 |
| `crawl.max_removed_ratio` | number | | 默认 0.10 |
| `crawl.feed_generated_at` | string | | 说明性，如 `"01:00"` |
| `crawl.blog_url_patterns` / `exclude_url_patterns` | string[] | | 正则 |
| `crawl.max_pages` | int | | 默认 2000 |
| `crawl.crawl_product_pages` | bool | | 默认 true |
| `crawl.rate_limit_ms` | int | ✓ | 默认 1500，最小 200 |
| `crawl.user_agent` | string | | |
| `crawl.overrides` | object | | `{sku: {字段: 值}}` |
| `sku_grouping` | object | | 父子 SKU 识别方式与命名规则，见 §4.1.1 |
| `categories.mode` | enum | ✓ | `url_rule` / `feed` / `manual` |
| `categories.url_pattern` | string | | url_rule 模式，如 `/collections/{slug}`，多个用 `,` 分隔 |
| `categories.manual` | array | | `[{slug, name, url, match: [{type, value}]}]`，type ∈ `product_type_contains` `sku_prefix` `url_contains` `skus` |
| `seo.core_keywords` / `seo.competitors` | string[] | | |
| `seo.title_range` / `seo.description_range` | [int,int] | | 默认 `[30,60]` / `[120,160]` |
| `seo.ignore_rules` | `[{url, rule}]` | | |
| `edm.platform` | string | | `mailchimp` / `wordpress` / `other` |
| `edm.max_products` / `edm.cooldown_days` | int | | 6 / 21 |
| `edm.utm` | object | | `{source, medium}` |
| `edm.image_priority` | string[] | | 历史配置兼容保留；仅当逐 SKU 来源偏好缺失/null 时沿用自动选图顺序，显式偏好优先，见 §3.3 |
| ~~`workspace_folders`~~ | — | | 已废弃：读取时忽略，写回时去掉 |
| `schedule` | object | ✓ | 见 4.2 |
| `integrations.linkflow` | object | | `{mcp_server, create_tool, project}` |
| `integrations.sales` / `gsc` / `mailchimp` | object | | 预留，MVP 不使用 |
| `readme.disabled_blocks` | string[] | | 用户删掉的自动区块 |

#### 4.1.1 `sku_grouping` 父子 SKU 识别（v1.4.0）

新建项目默认写入 `"sku_grouping": { "mode": "auto", "use_title_prefix": true, "enabled": true, "rule": { "type": "separator", "value": "-" } }`。保留规则不代表自动启用它。

| 字段 | 类型 | 说明 |
|---|---|---|
| `mode` | 可选枚举 | `"auto"` 自动识别，`"rule"` 按 SKU 规则分组，`"off"` 不分组（包括显式父子关系和手动示例）。指定时优先于 `enabled`。 |
| `use_fallback_rule` | 可选布尔值 | 仅在 `mode: "auto"` 且值为 `true` 时对剩余 SKU 启用第 6 级命名规则。 |
| `use_title_prefix` | 可选布尔值 | 为 `true` 时，结合商品标题主干、SKU 前缀和变体证据识别家族。旧配置缺省按 `false` 读取。 |
| `examples` | 可选对象数组 | 持久化父子示例，每项为 `{ parent, child }`，两者均为非空字符串。单行多子 SKU 按父子对展开，最多保存 500 对。用于显式手动绑定和多套命名规则合成。 |
| `enabled` | 必填布尔值 | 保留旧开关。保存新模式时，自动识别和按规则分组写 `true`，不分组写 `false`。 |
| `rule` | 必填对象 | 保留 `type` 和 `value`。即使暂不使用命名规则，也保留原规则及其选项。 |

**自动识别**按下表顺序处理在售（`status: "active"`）SKU。每个子 SKU 只归入首个命中的家族，后续依据不能改写已确定的父项。

**页面发现分流**适用于所有模式。`source: "page"` 记录可以作为 Feed 子 SKU 的父项，也可按当前模式支持的显式 `parent_sku` 或手动示例绑定。系统不把它当作候选子项参与 Feed 变体组、同商品页、标题前缀或命名规则匹配。仍独立展示的页面商品标为「页面发现产品，暂不处理」，预览用 `page_discovered` 单独计数，`page_discovered_samples` 最多返回 200 条 SKU 与标题。两字段在无此类商品时可省略。`unmatched` 只统计 Feed 未归组项。

| 优先级 | 识别依据 | 如何确定父 SKU |
|---|---|---|
| 1 | 显式父项 `parent_sku` | 使用非空且不同于自身的 `parent_sku`。有同名在售 SKU 时使用实际父项，否则使用虚拟父项。 |
| 2 | 示例指定 `manual` | 将 `examples` 中的在售子项 `child` 直接归入 `parent`，无需命中前缀或命名规则。 |
| 3 | Feed 变体组 `item_group` | 依次检查组 ID、可配置子码和 Feed 变体属性，见下文。字段提取见 §5.1。 |
| 4 | 同商品页 `same_page` | 至少两个不同 SKU 的标准化商品页 URL 相同。优先用通过词界检查的公共主干，否则依次回退到 `handle`、`product_id`。 |
| 5 | 标题前缀 `title_prefix` | 仅在 `use_title_prefix: true` 且通过下述共同匹配检查时归组。优先用组内真实父项，其次用不与外部在售 SKU 冲突的有效公共 SKU 前缀，再依次尝试首个成员的 `handle`、`product_id`。 |
| 6 | 命名规则 `rule` | 仅对剩余 SKU 应用已启用的补充规则。`suffix` 去掉指定后缀，`separator` 取最后一个分隔符之前的部分，`regex` 取首个非空捕获组。 |

**按 SKU 规则**（`mode: "rule"`）只依次执行示例指定 → 命名规则 → 可选的标题前缀补充识别。此模式的命名规则不受 `use_fallback_rule` 控制。

**Feed 变体组**按以下顺序处理尚未归组的 Feed 记录。

1. **组 ID**。至少两个 SKU 共享非空 `product_id` 时，以该值为父键。仅一个在售变体时，组 ID 须与子 SKU 不同，且满足以下任一条件：有同名在售父项，或组 ID 长度至少为 3 且在目录历史中出现过（含 `superseded_by_feed`），或组 ID 长度至少为 3 且是子 SKU 的前缀（忽略大小写）。历史父键只用于识别，不恢复已移除的商品。
2. **可配置子码**。父码由 2–8 个字母、2–5 位数字和 `CP` 组成。子码在父码后接 1–3 位数字和可选的 1–3 个字母，或接 `-` / `_` 和 1–6 个字母或数字。满足下列任一条件即可归组：目录中已有该父码，至少两个子码共享该父码，或尾码为两位数字加 1–2 个字母。无尾码的 `*CP` 主款本身不按此规则拆分。
3. **变体属性**。至少两个同分类、同主标题的 SKU 各有 `variant_title` 或 `attributes` 中的 `color`、`size`、`material`、`pattern` 之一，且公共主干通过词界检查时，以该主干归组。

**公共 SKU 主干的词界检查**忽略大小写求最长公共前缀。若前缀在任一成员的连续数字中间截断，退回整个未取全的数字段，再去掉末尾分隔符。用作推导父键的主干至少 3 个字符，长度须达到最短子码的 50% 且短于最短子码。纯字母主干后接数字型号，或至少两个成员的剩余型号均以 `CP` 结尾时，拒绝用该主干归组。

- `DMBF125CP01B` 和 `DMBF125CP02G` 的变体序号须整段去掉，父键为 `DMBF125CP`。
- `DMBF125CP` 和 `DMBF176CP` 是两个主款。公共前缀退回到纯字母部分后不再推导父键，禁止按残缺型号或相似标题合并。

**同商品页**使用 `productPageUrlKey`，去掉片段、路径末尾多余的斜杠、追踪参数（如 `utm_*`）和变体参数（如 `variant`、`color`、`variation_id`、`child_id`、`simple_id`、`oid`、`v`、`sku`、`selected_*`、`super_attribute[...]`），保留并排序 `route`、`product_id` 等路由参数。

**标题共同匹配**先提取末尾括号或分隔符前的相同主干（至少 6 个字符，含至少 2 个英文词或 4 个汉字，覆盖原标题的 55% 以上）。对剩余项按词或汉字边界提取公共前缀（至少 12 个字符，含至少 3 个英文词或 6 个汉字，覆盖各标题的 65% 以上）。

- 两种匹配都要求分类一致，且成员能通过非空、互异的 `variant_title`、变体属性组合或标题差异尾段区分。若依据尾段，每个尾段都须含颜色、尺码、包装数量、容量或尺寸等变体词。多个 `*CP` 主款不得按标题合并。
- 无显式分隔时，公共 SKU 主干必须通过词界检查。有显式分隔时，若标题主干至少含 3 个英文词或 6 个汉字，SKU 公共前缀以至少两个字母或数字开头，可在前缀偏短时另选父键，仍须排除纯字母前缀后接数字型号的情形。

**示例与规则合成**要求父子 SKU 不同，同一子 SKU 只能指定一个父项。生成规则时，按父码结构和变体尾码合成正则。传入 `existing_rule` 时，保留能匹配当前 Feed 且与新示例、已识别归属不冲突的有效正则分支，再合并新分支。无前缀规律的特例仍按 `manual` 绑定。若全部为特例，返回 `manual_only: true`，保留已有规则。

**自动模式补充规则**仅在 `use_fallback_rule: true` 时处理剩余 Feed SKU。若推导父键在目录及历史中均不存在，至少要有两个子项共享该父键，孤立单品保持独立。即便命中多项，也不得将多个 `*CP` 主款截到同一段残缺的数字型号。这两项限制仅适用于 `auto`，`rule` 模式沿用原命名规则行为。

**命名规则与预览**在两种模式下共用相同的正则选项。`parent_source` 可选 `auto`（优先唯一同名在售父项，否则可推导虚拟父项）、`feed`（必须有实际父项）或 `derived`（默认，推导虚拟父项，遇同名在售 SKU 跳过）。预览按子 SKU 统计 `by_reason`，分组样例优先读 `basis`，兼容旧字段 `reason`。命名规则推断与已定父项不同时保留原归属，在 `conflicts` 中列出差异，与同名跳过的 `collisions` 分开记录。识别结果不回写 `catalog/skus.jsonl`。

**读取旧项目时**不补写配置，不重算或改写历史快照。缺少 `mode` 时按以下方式处理。

- `enabled: true` 沿用原规则，等同于 `"rule"`，保持 v1.1.0 的输出逐字节一致。
- `enabled: false` 或整个 `sku_grouping` 缺失时，仅保留原有的显式 `parent_sku` 关系，不启用第 2–6 级。此行为与显式 `"off"` 有别。切换到自动识别须由用户确认并保存。

### 4.2 `schedule`
```json
{
  "daily":    {"enabled": true,  "days": [1,2,3,4,5,6,7], "time": "02:00"},
  "validate": {"enabled": true,  "days": [1,2,3,4,5,6,7], "time": "02:30"},
  "weekly":   {"enabled": true,  "days": [1], "time": "03:00"},
  "readme":   {"enabled": true,  "days": [7], "time": "05:00"},
  "monthly":  {"enabled": true,  "day_of_month": 1, "time": "04:00"},
  "options":  {"wake_to_run": true, "run_if_missed": true, "notify_on_failure": true, "validate_after_sync": true}
}
```
`days`：1 = 周一 … 7 = 周日。

### 4.3 `index/.runner.json` / `index/.lock`
```json
{"device_id": "uuid", "device_name": "Henry-PC", "claimed_at": "…"}
{"device_id": "uuid", "device_name": "Henry-PC", "pid": 1234, "job": "daily", "started_at": "…", "heartbeat": "…"}
```

## 5. 数据表

主键 ★；必填 ✓。

### 5.1 `catalog/skus.jsonl`（★sku · 每日 · feed）
`sku`★ `product_id`✓ `parent_sku` `handle`✓ `title`✓ `variant_title` `url`✓ `category`✓ `categories` `category_source`✓(`url_rule`/`feed`/`manual`/`none`) `product_type_raw` `description` `highlights` `attributes` `custom_labels` `price`✓ `compare_at_price` `currency`✓ `image_url` `additional_images` `gtin` `mpn` `brand` `status`✓(`active`/`removed`) `removed_reason` `first_seen`✓ `last_seen`✓ `updated_at`✓

- `category`：按 `categories.mode` 计算；manual 模式按规则顺序匹配第一个命中；未命中为 `uncategorized`
- `image_url`：feed `image_link`（**抓取首图**）
- `product_type_raw`、`description`（≤300 字纯文本）、`highlights`（≤8 条）、`attributes`（color/size/material/pattern/gender/age_group/condition/shipping_weight）、`custom_labels`（custom_label_0..4）为可选增强字段
- **价格有效性（v0.10.3）**：Magento 等平台的 configurable 父 SKU 在 feed/页面中常无真实价格（`price <= 0` 或缺失）。构建产品视图与父 SKU 聚合行时仅纳入有效正价（`price > 0`），完整聚合与展示规则见 §5.16；不得将占位零价当作真实售价。
- **移除原因兼容（v0.10.4）**：`removed_reason` 的合法值包括 `feed_absent_404`、`feed_absent_aged`、`superseded_by_feed`。daily 写入的 `superseded_by_feed` 表示页面发现记录已被 feed 记录取代；产品/EDM 场景与 MCP 读取校验须与共享枚举一致，不得将该合法值判为整份 SKU 文件无效或返回伪空结果。

**Feed 解析与父级字段（v1.4.0）**

| Feed 信号 | `catalog/skus.jsonl` 写入规则 |
|---|---|
| 显式父码 | 依次读取 `parent_sku`、`configurable_sku`、`master_sku`。去除首尾空白后，非空且不同于自身 SKU 才写入 `parent_sku`。 |
| 变体组 ID | 依次读取 `item_group_id`、`item_groupid`、`itemgroupid`、`group_id`、`parent_id`、`parent_item_id`，缺失时回退到显式父码。组 ID 写入 `product_id`，单个在售变体也保留。 |
| Shopify 复合 ID | 仍无组 ID 时，从 `shopify_<两位国家码>_<product_id>_<variant_id>` 中提取数字商品 ID 作为组 ID，保留变体自身的 SKU。 |
| 共享 `<g:canonical_link>` | 仅对仍无组 ID 的记录，按规范化后的 canonical URL 聚合。至少两条记录共享时统一 `handle`，用通过词界检查的公共 SKU 主干作为 `product_id`，否则用该 `handle`。仍无分组依据时保留 Feed 的 `id` 作为 `product_id`。 |

`source` 为可选来源标记。页面发现记录写 `source: "page"`，Feed 记录可省略该字段。后续 `daily` 同步到对应 Feed 变体时，同 SKU 原位更新并移除页面标记。若 SKU 不同但商品页、`handle` 或父级标识匹配，旧页面记录标为 `status: "removed"`、`removed_reason: "superseded_by_feed"`。在售商品只读取接替它的 Feed 记录。

### 5.2 `catalog/product_details.jsonl`（★handle · 每周 · 产品页）
`handle`★ `short_description` `highlights` `specs` `faqs` `warranty_note` `rating` `review_count` `breadcrumbs` `gallery` `related_handles` `badges` `shipping_note` `last_crawled`✓
- `short_description`：优先提取产品页短描述容器（≤300 字），其次 JSON-LD `Product.description`，最后回退 `meta_description`
- `highlights`（核心卖点 bullets ≤8 条）、`specs`（规格参数字典 ≤20 项，按键名 `compareKeys` 排序）、`faqs`（页面问答 ≤10 条）、`warranty_note` 为可选增强字段

**页面发现商品数据完整度（v0.10.3，`source: "page"`）**：

- 首图按 JSON-LD `Product.image` → `og:image` / `twitter:image` → 页面商品图集（`product_details.gallery`）顺序回退；每一级的所有候选 URL 均须经 `sanitizeProductImageUrl` 占位图过滤器过滤，无有效图时才进入下一级，禁止占位图阻断回退。
- 库存须从页面 JSON-LD `offer.availability`（`InStock` / `OutOfStock` / `PreOrder` 等）及页面 HTML 库存信号提取，写入库存数据并在后续抓取中持续更新，不得硬编码为 `unknown`。确实无可识别信号时才保留 `unknown`。
- `ProductView.source` 标记商品来源：`"feed"` 表示进入 feed 同步，`"page"` 表示仅通过 sitemap/页面抓取发现；来源与库存状态解耦，不得以来源推断库存。

### 5.3 `catalog/categories.json`（★slug · 每周）
数组：`slug`★ `name`✓ `url`✓(未匹配为 `""`) `parent` `source`✓ `title` `meta_description` `intro_excerpt` `price_min` `price_max` `top_handles` `product_count` `sku_count` `in_stock_count` `intro_text_words` `last_seen`✓

### 5.4 `inventory/latest.jsonl`（★sku · 每日）
`sku`★ `stock_status`✓(`in_stock`/`out_of_stock`/`preorder`/`unknown`) `qty` `since`✓ `checked_at`✓

页面发现商品同样依据 §5.2 的页面信号更新库存；产品页将 `unknown` 按「缺货」展示仅是界面规则，不得据此改写底层真实库存状态或商品来源。

`checked_at` 的有效核验语义与 EDM/Agent 准入见 §3.3：抓取失败或无有效库存证据不能冒充一次成功核验；底层未知状态须如实保留，不能以本次 Job 运行时间掩盖数据过期。

### 5.5 `inventory/events/YYYY-MM.jsonl`（★date+sku+type · 每日追加）
`date`★ `sku`★ `type`★(`stock_change`/`price_change`/`new_sku`/`removed_sku`/`restored_sku`/`feed_anomaly`) `from` `to` `category`✓ `title`✓
- `feed_anomaly`：本次成功且完整的 feed 未包含仍 active 的 SKU，但产品页核验判断为有货；作为库存事件保存，不写入 SEO 问题。Core 通过 `inventory.summary.today[]` 返回 `type: "feed_anomaly"` 供界面消费。
- **weekly 页面库存事件（v0.10.4）**：weekly 核验页面发现 SKU 时，若本次库存状态与更新前不同，必须按本次实际核验日期追加 `stock_change`，`from` / `to` 分别记录旧/新状态，并同步更新 `latest` 的状态、`since` 与有效 `checked_at`；状态未变不制造变化事件。沿用既有事件主键与幂等规则，不得只覆盖 `latest` 导致历史回推曲线被反向改写。随后用本次更新后的库存重算派生视图和博客 `linked_out_of_stock`，不得沿用 weekly 开始前的快照（P1-5）。

### 5.6 `inventory/daily_summary.csv`（★date+category）
`date,category,total,in_stock,out_of_stock,preorder,unknown`；每天每分类一行 + `_all`；只计 active

库存概览趋势的 `InventorySummary.trend.series[]` 可选返回 `counts[]`，与 `dates[]` 按位置一一对应，记录每日 `in_stock` 与 `total`；没有该日分类记录时对应值为 `null`。总数为 0 时在线率不可用，不应显示为 0%。此 API 字段不改变 `daily_summary.csv` 的存储格式。

### 5.7 `seo/pages.jsonl`（★url · 每周 · sitemap 全部页面，含产品页与博客）
`url`★ `page_type`✓(`home`/`collection`/`product`/`blog`/`page`/`other`) `status_code`✓ `final_url` `redirect_chain` `response_ms` `title` `title_length` `meta_description` `description_length` `meta_keywords` `h1` `h1_count` `h2` `canonical` `canonical_status`(`self`/`other`/`missing`) `robots_meta` `x_robots_tag` `indexable`✓ `in_sitemap`✓ `google_indexed`(bool?) `index_checked_at` `hreflang` `og` `twitter_card` `schema_types` `schema_errors` `word_count` `images_total` `images_missing_alt` `links_internal_out` `links_external_out` `links_internal_in` `last_crawled`✓

### 5.8 `seo/issues.jsonl`（★url+rule · 每周）
`url`★ `rule`★ `severity`✓(`high`/`mid`/`low`) `detail`✓ `status`✓(`open`/`fixed`/`ignored`) `first_seen`✓ `last_seen`✓

规则与默认级别：

| rule | 级别 | 条件 |
|---|---|---|
| `http_4xx` / `http_5xx` | high | 状态码 |
| `redirect_chain` | mid | 跳转 ≥ 2 次 |
| `noindex` | low | robots_meta 或 X-Robots-Tag 含 noindex |
| `canonical_other` | mid | canonical 指向其他 URL |
| `canonical_missing` | low | |
| `not_in_sitemap` | low | 页面被站内链接但不在 sitemap |
| `title_missing` / `desc_missing` | mid | |
| `title_length` / `desc_length` | low | 超出 site.json 范围 |
| `title_duplicate` / `desc_duplicate` | mid | 多个页面相同 |
| `h1_missing` / `h1_multiple` | low | |
| `schema_missing` | mid | 产品页无 Product；博客无 Article/BlogPosting |
| `schema_error` | mid | 必填属性缺失 |
| `img_alt_missing` | low | |
| `thin_content` | low | 博客 < 300 词、分类页介绍 < 50 词 |
| `orphan` | low | 站内无入链 |

`seo.ignore_rules` 命中的标为 `ignored`；上次存在、本次实际成功检查且确认对应问题已消失的标为 `fixed`（保留 30 天后删除）。**weekly 部分抓取保护（v0.10.5）**：受数量上限、截断、取消或抓取失败影响时，只能关闭本次实际成功检查 URL 的旧问题；未检查或检查失败 URL 的旧记录及状态必须保留，不能因其未出现在本次结果中就推断问题已解决。跨页面规则所需范围不完整时，不得推断旧问题消失。

### 5.9 `seo/links.jsonl`（★from+to+anchor · 每周）
`from`★ `to`★ `anchor`★ `to_type`✓(`product`/`collection`/`blog`/`page`) `nofollow`；只记正文区域（排除 header/nav/footer/aside）

### 5.10 `content/blog_index.jsonl`（★url · 每周）
`url`★ `slug`✓ `title`✓ `published_at`✓ `updated_at` `category` `author` `tags` `meta_description` `excerpt` `word_count` `reading_minutes` `outline` `has_faq` `faq_questions` `featured_image` `primary_keyword` `links_internal` `links_products` `links_in` `linked_out_of_stock` `last_crawled`✓

### 5.11 `content/keywords.jsonl`（★keyword · 台账）
`keyword`★(小写) `target_url`✓(可 null) `role`✓(`primary`/`secondary`) `intent`✓(`informational`/`commercial`/`transactional`/`navigational`) `cluster`✓(字符串) `status`✓(`planned`/`drafting`/`live`) `priority` `source` `note` `search_volume`(预留) `difficulty`(预留) `current_rank`(预留) `rank_checked_at`(预留) `updated_at`✓(`YYYY-MM-DD`)

### 5.12 `ledgers/sku_media.csv`（★sku+image_role · 台账）
`sku,image_role,image_url,alt_text,source,width,height,updated_at,media_id,source_hash,image_source_preference`
- **手动首图** = `image_role=main` 的行；EDM 页"手动输入的首图 URL"读写这里
- `source`：`mailchimp`（域名含 mcusercontent.com / mailchimp）、`cdn` 或 `wordpress`
- **V1/V2 校验兼容（v0.12.0）**：读取与文件校验必须接受 8 列 V1、既有 10 列 V2，以及末尾追加 `image_source_preference` 的 11 列扩展 V2 精确表头；合法旧/扩展 V2 不得被报为表头错误或引导从归档恢复旧表。读取旧台账时不改写文件；首次写入时才把表头扩展为 `sku,image_role,image_url,alt_text,source,width,height,updated_at,media_id,source_hash,image_source_preference`，保留所有旧列值，新列对旧行留空。
- `media_id` 为 WordPress 媒体 ID；`source_hash` 为原始图片内容指纹，用于同 SKU、同源图的重试去重。凭据不得写入此台账。
- **V2 字段保护（v0.12.0）**：任何写入入口（包括手动保存首图、media Job、台账 upsert/删除重写及整理）必须输出 11 列扩展 V2 表头；不得退回旧表头。修改一行不得丢弃其他行的 `media_id`、`source_hash`、`image_source_preference` 或其他已有字段；目标行未修改的字段也须保留，只有显式替换原图使旧媒体关联失效时才可按操作语义更新其 ID/指纹。`image_source_preference` 可为 `feed` 或 `manual`；未设置/null 时按 §3.3 A2 自动选择，且只对当前 SKU 生效。写入有效手动 URL 时偏好设为 `manual`；清空手动 URL 时恢复 `feed`。未知表头报错并保留原文件，不得靠丢列完成写入。父键图片与子 SKU 图片独立，覆盖范围遵循 §3.3 A2。

### 5.13 `ledgers/sku_tags.csv`（★sku · 台账）
旧表头为 `sku,tags,priority,exclude_edm,email_blurb,season,note,updated_at`；V2 表头只在末尾追加 `discount_tier`。读取与校验必须接受这两个精确表头；旧表头等价于每行 `discount_tier=null`。`discount_tier` 为可选整数 `1..99`，并且在该项目 `edm.discount_tiers` 中配置。任何新建或修改写入（包括 upsert、删除后重写、autofix 整理）均输出 V2，保留已存在的档位值；从旧表升级时末列为空。不能识别的表头应报错并保持原文件，不可通过 autofix 丢弃未知列。旧版软件不会保留 V2 新列，用户若要保留选档，应避免用不支持该列的旧版软件写入台账。

普通行的 `sku` 键为实际 feed SKU；父行折扣选择使用 `sku_grouping` 当前规则确定性生成的父 SKU 键，校验引用时须承认当前有效父键。父键不是库存 SKU，不得据此创建 SKU、库存行或价格历史。过期父键行必须保留并作为失联引用提示，自动整理不得删除其中的折扣档位。tags 小写 `;` 分隔；以产品为单位操作时写入该产品全部 active 变体

### 5.14 `ledgers/edm_campaigns.jsonl`（★campaign_id · 台账）
`campaign_id`★(`YYYY-MM-DD-slug`) `date`✓ `theme`✓ `status`✓(`draft`/`scheduled`/`sent`) `subject` `preheader` `audience` `handles`✓ `promo_code` `utm_campaign` `mailchimp_campaign_id` `send_date` + 预留：`recipients` `open_rate` `click_rate` `orders` `revenue`

### 5.15 `ledgers/outreach.jsonl`（★domain · 台账）
`domain`★ `added_at`✓ `status`✓ `linkflow_id` `topic` `note` `target_url` `live_link`

### 5.16 `views/products.jsonl`（★handle · 每日 · 生成）
`handle`★ `product_id` `title` `url` `category` `categories` `price_min` `price_max` `compare_at_max` `currency` `on_sale` `image_url` `image_source`(`feed`/`manual`/`none`) `feed_image_url` `manual_image_url` `variant_count` `skus` `in_stock_variants` `stock_status` `stock_since` `tags` `priority` `exclude_edm` `email_blurb` `last_featured` `days_since_featured` `is_new` `restocked_at` `price_dropped_at` `short_description` `highlights` `specs` `attributes_summary` `custom_labels` `rating` `review_count` `seo_issue_count` `units_30d`(预留) `revenue_30d`(预留) `sales_rank`(预留) `first_seen` `status`

**图片规则（v0.12.0）**：EDM 与 Agent 消费此视图时沿用 §3.3 A2：显式逐 SKU `image_source_preference` 优先；缺失/null 时沿用既有自动顺序（有效手动首图 → 抓取图 feed → gallery）。所有候选过滤占位图；均无有效候选为 `none`。抓取图的 gallery 回退继续归入既有 `image_source=feed`（抓取来源）兼容值，不新增来源枚举；父 SKU 的偏好不传播到子 SKU。
**库存聚合**：任一变体有货即 `in_stock`，否则 `preorder` > `out_of_stock` > `unknown`。

**商品来源（v0.10.3）**：`ProductView.source?: "feed" | "page"` 为可选视图字段；`feed` 表示进入 feed 同步，`page` 表示仅通过 sitemap/页面抓取发现。可选以兼容既有调用方，与 `stock_status` 及图片选择来源 `image_source` 分别表达，不得混用。页面发现商品的首图和库存数据须满足 §5.2 的完整度规范。

**父子 SKU 价格聚合（v0.10.3）**：产品视图和父 SKU 聚合行只使用有效正价（`price > 0`），不纳入缺失值、零价或负价。

- 父 SKU 行优先聚合其子 SKU 中所有有效正价；所有有效子价一致时 `price_min === price_max`，界面展示单价；存在差异时分别取最小值与最大值，展示 `price_min–price_max` 区间。父 SKU 自身的占位零价不得拉低子价区间。
- 没有有效子价时，仅父 SKU 自身的有效正价可作回退；无任何有效正价（含独立父 SKU 自身 `price <= 0` 或缺失）时，`price_min = null, price_max = null`，界面展示 `—`，严禁展示 `0` 或 `0.00`。
- 子 SKU 行仅自身 `price > 0` 时展示价格，否则展示 `—`；不以父价或兄弟 SKU 的价格代填。独立 SKU 同样只展示自身有效正价，无有效正价时两端为 `null` 并展示 `—`。

### 5.17 `views/sku_stock.jsonl`（★sku · 每日 · 生成）
`sku`★ `title` `variant_title` `category` `price` `stock_status` `since` `days_in_status` `online_rate_7d` `online_rate_30d` `history_30d` `changes_30d` `last_change` `last_change_at`
- `history_30d`：30 个字符，最旧在左，每天一个：`i` 有货 / `o` 缺货 / `p` 预售 / `u` 未知 / `-` 未上架；由 events + latest 回推
- `online_rate_*` = 有货天数 / 在售天数（`-` 不计入分母）
- `inventory.listSkus` 的 `parent_only` 展示模式按 §4.1.1 解析父子关系，临时合成父行，并保留未归组的独立 SKU。父行只存在于查询结果，不写入本文件，不作为库存实体，也不重复计入 `inventory.summary` 的 SKU 总量或汇总在线率。分类取子项众数（并列按 `compareKeys`），价格取子项最低价；搜索子 SKU 可命中父行。
- 父行 `stock_status` 与 `history_30d` 按子 SKU 状态聚合：逐日忽略子项的 `-`；若当天没有任何已上架子项，结果为 `-`；否则任一子项为 `i`，结果为 `i`；所有可用子项均为 `o`，结果为 `o`；否则任一子项为 `p`，结果为 `p`；其余结果为 `u`。当前 `stock_status` 对子项当前状态使用同一优先级。
- 父行 `online_rate_7d` / `online_rate_30d` 从聚合后的 `history_30d` 计算：分子为 `i` 天数，分母为非 `-` 天数，因此 `o`、`p`、`u` 都计入分母；窗口内没有非 `-` 天时为 `null`。
- 父行 `changes_30d`、`last_change`、`last_change_at` 从聚合后的每日状态变化计算：只统计前后两天都不是 `-` 且状态不同的相邻日；上架/恢复上架边界不计为状态变化。没有此类变化时 `last_change` 与 `last_change_at` 为 `null`。
- 当前 Core 对合成父行返回 `since = asOf`、`days_in_status = 0`；这两个值没有从聚合历史推导，不表示父级当前状态实际开始日期或已持续天数。界面与调用方不得将其作为父级状态持续时长展示；若需该语义，须另行定义和实现。

### 5.18 `logs/runs.jsonl`（★run_id）
`run_id`★(`{date}-{job}`) `job`✓ `trigger`(`schedule`/`manual`/`cli`) `device_name` `started_at`✓ `finished_at` `status`✓(`ok`/`partial`/`failed`/`skipped`) `counts` `errors`

### 5.19 `logs/validation.json`
```json
{
  "checked_at": "2026-10-20T02:30:04-07:00", "trigger": "schedule",
  "summary": {"total": 22, "ok": 18, "error": 2, "missing": 1, "conflict_copy": 1},
  "files": [
    {"path": "index/seo/links.jsonl", "kind": "sync", "status": "error", "rule": "parse",
     "message": "第 212 行 JSON 不完整", "line": 212, "records": null, "size": 24576,
     "modified_at": "…", "repair": "regenerate:weekly.links"}
  ]
}
```
`kind`：`sync` `ledger` `config` `view` `doc`；`status`：`ok` `error` `missing` `conflict_copy`；`repair`：`regenerate:{job}.{step}` / `autofix` / `restore_archive` / `delete_copy` / `null`

### 5.20 `design/tokens.json`、`site/sitemaps.json`、`site/tech.json`
同 v1.0（见 `schemas/`），tokens 增加 `email_safe: {font_stack, button_color}`。

### 5.21 `logs/agent_activity.jsonl`（追加，v0.10.0）
记录 bot 通过 `siteindex agent log` 主动上报的工作记录；软件仅读取该表展示，不扫描 `index/`、`_agent/` 以外的目录。
```json
{"id":"act-20261204-001","recorded_at":"2026-12-04T09:00:00Z","agent":"grokbot","task":"完成本周 EDM 选品草稿","outputs":["04-edm/emails/2026-12-04-winter-draft.html"]}
```
- 字段：`id`（字符串主键）、`recorded_at`（ISO 时间戳）、`agent`（非空名称）、`task`（非空任务说明）、`outputs`（项目内相对路径数组，正斜杠；路径越出项目根目录时拒绝写入，返回 `PATH_OUTSIDE_PROJECT`）。
- 缺失该文件视为空列表，旧项目无需迁移。

### 5.22 `erp/snapshot.json`（单项目当前范围快照）

路径由 `pathsFor(layout).erpSnapshot` 解析：legacy 布局为 `index/erp/snapshot.json`，workspace 布局为 `_site-index/erp/snapshot.json`。此文件只保存归一化结果，不保存连接凭据或原始 links / sales / stock 表；连接状态与凭据由 Desktop 管理。读取方须将 `scope` 与当前连接范围比较，范围不一致时不得展示为当前店铺数据。同步失败时保留此前有效快照。

```json
{
  "scope": { "brand": "DEMO", "shop": "DEMO-STORE", "country": "US" },
  "synced_at": "2026-12-16T00:00:00Z",
  "from": "2026-11-16",
  "to": "2026-12-16",
  "rows": [
    { "sku": "DEMO001", "erp_sku": "ERP-DEMO001", "sales_30d": 8, "stock_status": "Available", "match": "matched" }
  ]
}
```

- `scope`：本次连接选定的 `brand`、`shop`、`country`。
- `synced_at`：同步完成时间；`from` / `to`：ERP 返回的统计区间。
- `rows` 中 `sku` 始终是网站 SKU；`erp_sku` 为对应 ERP SKU，未匹配时为 null。`sales_30d` 仅在唯一映射时填入销量，其余情况为 null。
- `match` 为 `matched`（唯一映射）、`unmatched`（无映射）、`ambiguous`（映射不确定）或 `shared`（同一 ERP 子 SKU 对应多个网站 SKU；不重复分配销量）。
- `stock_status` 是美国仓可售状态的来源文本，不是网站可售库存；未知时为 null。
- 连接变更不迁移旧快照；只有 scope 与当前连接一致的快照才可作为当前范围数据使用。

#### `erp/confirmed-mappings.json`（用户确认的 SKU 对应）

路径由 `pathsFor(layout).erpConfirmations` 解析：legacy 布局为 `index/erp/confirmed-mappings.json`，workspace 布局为 `_site-index/erp/confirmed-mappings.json`。该项目级文件只保存用户明确核对的 website SKU → ERP SKU 与完整 scope；不保存凭据或原始 links / sales / stock 表。相同 scope 与 website SKU 的后续确认替换其旧值，其他 scope 的确认保留；切换范围不自动带入，切回原范围可复用。

```json
{
  "version": 1,
  "mappings": [
    { "scope": { "brand": "DEMO", "shop": "DEMO-STORE", "country": "US" }, "website_sku": "DEMO002", "erp_sku": "ERP-DEMO002" }
  ]
}
```

`erp.sync(id, confirmationBatch?)` 的可选批次绑定本次当前 scope，只允许用户手动输入或粘贴完整 ERP SKU，不提供自动候选或模糊推断。Core 用该 scope 最新 links / sales / stock 精确核实；只有当次权威源仍为 `unmatched` 的 website SKU 才能接受新确认。逐行结果写入 `ErpRow.mapping_confirmation`：`confirmed` 表示已核实并应用；`needs_review` 的原因 `not_unmatched` 表示新提交的确认对象已经有权威映射，`source_conflict` 表示同一 website SKU 已保存的人工映射与当前权威 ERP SKU 不同，`source_unverifiable` 表示当前源不足以核实。人工映射冲突时保留权威关系，不覆盖；同批其他有效行仍可成功。

多个不同 website SKU 对应同一个有据可查的 ERP SKU 属于 `shared`，不是关系冲突；所有相关行均标 `shared`，销量为 null，不重复分摊。只有同一个 website SKU 被指向两个不同 ERP SKU 才构成关系冲突。已有权威映射的行不能提交新的人工确认；`match` 原四种值保持不变，ERP `stock_status` 继续保留仓库来源文本，不解释为网站可售状态。

### 5.23 Agent 分析快照（`analytics/ga4.json`、`analytics/gsc.json`）

legacy 路径为 `index/analytics/ga4.json` 与 `index/analytics/gsc.json`；workspace 路径为 `_site-index/analytics/ga4.json` 与 `_site-index/analytics/gsc.json`，由 `pathsFor(layout).agentGa4Snapshot` / `agentGscSnapshot` 解析。文件由已绑定 Agent 写入，SiteIndex 只读；不保存 OAuth token、凭据或连接信息，也不触发外部请求。两个来源分别读取和校验，一个来源无效不影响另一个来源。

GA4 文件结构：

```json
{
  "version": 1,
  "source": "ga4",
  "site_url": "https://demo.example.test/",
  "from": "2026-12-01",
  "to": "2026-12-07",
  "updated_at": "2026-12-08T01:00:00Z",
  "totals": { "sessions": 18, "active_users": 12, "key_events": 2 },
  "pages": [
    { "url": "https://demo.example.test/demo-item", "sessions": 5, "active_users": 4, "key_events": 1 }
  ]
}
```

GSC 文件使用相同的外层字段，`source` 为 `gsc`；`totals` 与每个 `pages[]` 项的指标为 `clicks`、`impressions`、`ctr`（0–1）和 `position`。`pages` 可为空。GA4 指标为 `sessions`、`active_users`、`key_events`。每个指标都是必需字段，缺失值写 `null`，真实的 0 保留为 0；`totals` 必须直接使用来源汇总，不能从页面行相加推算。

`site_url` 与每个 `pages[].url` 必须属于当前项目；`from` / `to` 为 `YYYY-MM-DD`，`updated_at` 为带时区的 ISO 8601 时间。读取时需检查版本、来源、时间、指标字段和项目归属；无效文件只将对应来源标为 `invalid`，错误信息不得回显文件内容或敏感信息。概览 API 的 `analytics` 是可选字段以兼容旧 bridge；每个来源分别返回 `{state:"missing"}`、`{state:"invalid",message}` 或 `{state:"ready",data}`。

### 5.24 待办人工状态与暂缓复核

`index/todos/manual-state.jsonl` 的旧 `status`（open、in_progress、pending_review、done、ignored）与 `note` 保持兼容。可选 `deferred_until`（项目业务日期 `YYYY-MM-DD`）和非空 `defer_reason` 成对保存；`todos.update` 以 `{dedupe_key,deferred_until:<日期>,defer_reason:<原因>}` 设置/改期，`deferred_until:null` 明确取消并清除暂缓原因，status 与 note 保持原值。`index/todos/history.jsonl` 以 `defer_changed` 记录日期/原因变化或取消；`defer_reviewed` 携带触发复核的 `observed_at` 与原 finding `sources`，不创建新数据台账。

到期日按项目既有 timezone 计算，日期本身可复核。暂缓项只在完整扫描仍命中同一 `dedupe_key` 且至少一个来源的业务日不早于暂缓到期日时，转为 `pending_review` 并记录一次证据；到期证据不足时保留原状态和暂缓决定，不自动完成或进入 Agent 自动派发。partial/failed/not_run 扫描不能确认缺失或清除决定；done/ignored 继续只遵循既有重开规则。不同规则项即使指向同一 subject，也保留各自的 key、状态和历史。

## 6. 数据校验规则（validate）

| 规则 id | 检查 |
|---|---|
| `missing` | 必需文件不存在 |
| `parse` | JSON / JSONL / CSV 解析失败（给出行号） |
| `schema` | 字段类型、枚举、必填（ajv） |
| `header` | CSV 表头与规范不一致 |
| `pk_duplicate` | 主键重复 |
| `sort` | 未按主键排序 |
| `ref` | 引用不存在的 SKU（latest、ledgers） |
| `conflict_copy` | 同目录存在命名冲突副本（文件名含 冲突 / conflict / 副本 / `(1)` 等，可在设置补充模式） |
| `stale` | daily 超过 36 小时未成功（项目级） |
| `readme_markers` | README 自动区块标记不成对 |
| `agent_activity_path` | `logs/agent_activity.jsonl` 的 `outputs` 含绝对路径或越出项目根目录的相对路径 |

修复映射：

| 文件 | repair |
|---|---|
| catalog/skus、inventory/* | `regenerate:daily`（用最新 feed 重跑；保护阈值仍生效） |
| seo/*、content/blog_index、catalog/product_details、catalog/categories | `regenerate:weekly.{step}` |
| views/* | `regenerate:views` |
| README.md | `regenerate:readme` |
| ledgers/*、content/keywords | 格式/排序问题 `autofix`；内容损坏 `restore_archive`（从最近月度归档恢复） |
| 冲突副本 | `delete_copy`（移到回收站） |

## 7. README 区块
标记：`<!-- siteindex:auto:start id="…" -->` … `<!-- siteindex:auto:end id="…" -->`；软件只替换标记之间内容，标记外逐字节保留；缺失区块追加到末尾，`readme.disabled_blocks` 中的不追加。
区块：`index-summary` `task-routing` `data-guide` `design-summary` `changelog`。模板见 `templates/project/README.md`，目标样例见 `templates/examples/README.generated.md`。

## 8. 工作目录（已取消管理）
软件不再创建默认工作区文件夹，也不再读写 `_about.md`。已有项目中的这些文件夹与文件原样保留；README 中残留的 `folder-map` 标记保留但不再填充，`readme_markers` 校验不因此报错。

## 9. 与参考实现（1.0）的路径对照

| 1.0（reference/） | 1.1 |
|---|---|
| `site.json` | `index/site.json` |
| `catalog/pages.jsonl` | `index/seo/pages.jsonl`（字段扩充） |
| `catalog/*`、`inventory/*`、`content/*` | `index/` 下同名 |
| `enrich/sku_media.csv` | `index/ledgers/sku_media.csv`（含义改为手动首图，增加 width/height） |
| `enrich/sku_tags.csv` | `index/ledgers/sku_tags.csv`（增加 email_blurb/season） |
| `edm/index.jsonl` | `index/ledgers/edm_campaigns.jsonl` |
| `outreach/contacted.jsonl` | `index/ledgers/outreach.jsonl` |
| `views/products.jsonl` | `index/views/products.jsonl`（图片规则改为 feed 优先） |
| `logs/runs.jsonl`、`reports/*` | `index/` 下同名 |

`fixtures/expected/` 是 1.0 参考实现的输出（已映射到新路径）。1.1 新增字段与表（seo/issues、links、product_details、sku_stock、validation、categories 规则、image 规则）没有黄金输出，由 Core 工作流按本规范实现并补充测试。
