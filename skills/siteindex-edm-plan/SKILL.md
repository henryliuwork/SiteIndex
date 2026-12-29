---
name: siteindex-edm-plan
version: 1.5.0
description: 按项目已批准的 EDM 日历、实际商品数据和活动历史制定可审核计划。
reads:
  - _site-index/workspace.json
  - edm.planner
  - edm.strategy
  - edm.templates
  - DATA_ROOT/site.json
  - DATA_ROOT/views/products.jsonl
  - DATA_ROOT/inventory/latest.jsonl
  - DATA_ROOT/ledgers/sku_tags.csv
  - DATA_ROOT/ledgers/sku_media.csv
  - DATA_ROOT/ledgers/edm_campaigns.jsonl
  - DATA_ROOT/erp/snapshot.json
writes:
  - DATA_ROOT/ledgers/edm_campaigns.jsonl
---

# siteindex-edm-plan

本 Skill 负责读取项目现有策略和批准日历、筛选有证据的商品、给出计划与排除理由，以及基于本地已发送记录做复盘。不制作 HTML，不连接或写入邮件平台；本地邮件草稿交给 `siteindex-edm-build`。平台草稿仅在人工审核后由 `siteindex-edm-mc-send` 处理。

用户明确要求调整策略时，读取并展示现有 `workspace.paths.edm.strategy` 内容，按证据提出增量修改；得到用户确认后才更新，保留未涉及内容与修改记录。不在普通选品/出稿任务中要求创建或改写 profile。

## 读取数据

- 先读 `_site-index/workspace.json`，所有项目文件都按逻辑键解析，不硬编码目录。
- 按 `workspace.paths.edm.planner` 读取用户已批准的日历/活动条目，按 `workspace.paths.edm.strategy` 读取适用策略；模板路径来自 `workspace.paths.edm.templates`。
- 从 `DATA_ROOT/site.json` 读取以下项目设置，用户另有指定时以本次批准计划为准。
  - 通过 `edm.platform` 识别目标发信平台（`mailchimp` / `wordpress` / `other`）。新建 Mailchimp 活动计划时，以 `integrations.mailchimp.audience` 作为默认受众 `audience` 的参考值。
  - 单封邮件自动选品时，主推与辅推商品合计不超过 `edm.max_products`，缺省按 6 款。按 `edm.cooldown_days` 检查重复推广。
  - 逐 SKU 显式图片来源偏好优先，未指定时按 `edm.image_priority` 核对项目默认首图顺序。用 `edm.discount_tiers` 核对商品折扣档位，只有活动已批准的折扣才可使用。
  - 读取 `edm.utm` 的 `source` 和 `medium` 作为默认追踪来源与媒介。新计划未指定 `utm_campaign` 时，可按 `campaign_template` 的命名规范拟定，交用户审核。
- 商品候选与 handle 使用 `DATA_ROOT/views/products.jsonl`（可结合 `is_new`、`restocked_at`、`price_dropped_at`、`on_sale`、`highlights`、`rating`、`review_count` 筛选上新、补货、降价或高口碑卖点商品）；用 `DATA_ROOT/inventory/latest.jsonl` 核对底层库存状态和 `checked_at`。SKU 标签、选品备注与折扣档位从 `DATA_ROOT/ledgers/sku_tags.csv`（`priority`、`email_blurb`、`discount_tier`、`exclude_edm`）读取，首图来源从 `DATA_ROOT/ledgers/sku_media.csv` 与商品视图读取。
- 历史活动读取 `DATA_ROOT/ledgers/edm_campaigns.jsonl`。`DATA_ROOT/erp/snapshot.json` 是可选来源，只能在项目范围一致且 SKU 唯一匹配时使用；未匹配、多重匹配或共享映射的 ERP 销量不得分配给单个网站 SKU。
- 先看当前商品有效正价和库存核验时间。无有效正价、库存未知或过期的商品标记为待补全，不当作可直接制作/发送候选。保留原始库存状态与核验时间。

## 制定计划

1. 以批准日历中的活动日期、主题和活动类型为准。页面交接没有批准的日历条目时，不自行创建日期、主题或稳定活动 ID；先向用户确认。若日期、主题已批准但缺少 `campaign_id`，以批准日期和主题生成确定性的 `YYYY-MM-DD-slug`，并先查台账是否已存在。
2. 冷却天数读取 `DATA_ROOT/site.json` 的 `edm.cooldown_days`，字段缺失时用数据规范默认值 21 天。判断某活动是否已推广只看 `status=sent`。有效日期优先用 `send_date`，缺失时回退 `date`；日期无效或晚于该目标活动的基准日期时，不计入已发送历史或冷却。仅当有效日期不晚于基准日期且处于冷却天数内的 `sent` 活动才阻止重复推荐。
3. `draft` 与 `scheduled` 不计入过去推广或冷却；未来日期的记录也不计入。需要时把仍处于 `scheduled` 的条目作为未来计划单独注明，不伪装成已发送或已验证结果。日期缺失的记录保留并标记日期未知，不推断。
4. 在合格商品中推荐主选与备选；每项说明库存/核验时间、价格范围或缺失、相关性及冷却检查结果。列出被排除的 SKU 与具体理由（如缺货、未知/过期、无正价、冷却中、无可靠 handle），不为凑数补选商品。
5. 将推荐商品映射到 `views/products.jsonl` 的真实 `handle`。仅唯一、可验证的映射才能写入活动记录；没有可靠映射时放入审阅清单，不猜 handle。
6. 选定候选 SKU 后，优先运行 `siteindex query <project> edm-campaign-safety --date <YYYY-MM-DD> --sku <sku> --json` 与 `siteindex query <project> edm-media-gaps --stock in_stock --json`（或调用 stdio MCP `edm_campaign_safety` / `edm_media_gaps`）做活动安全与图片格式前置核验：若候选商品缺图，或源图为 `.webp` 等非直接邮件兼容格式（`待转换`），须在计划配套审阅清单中显式标注「推送平台前需先通过 SiteIndex 图片准备（WordPress 转换）或由 `siteindex-sku-media-enrich` 设置 JPG/PNG 手动首图」。

## 输出与台账

- 计划写入 workspace 映射的 planner 位置。保留来源：批准活动条目、策略、商品/库存/ERP 数据及其可用更新时间。
- 按 `campaign_id` 对 `DATA_ROOT/ledgers/edm_campaigns.jsonl` 幂等 upsert。仅写 DATA_SPEC 已声明的字段；`handles` 写可验证的产品 handle。SKU 列表、模板路径、证据来源和人工审批清单没有台账字段，放在同一待审草稿的配套清单中，不新增 JSONL 字段。
- 新建本地计划/HTML 草稿状态为 `draft`；平台草稿状态须由回读确认。没有发送凭据不得设为 `sent`，不能凭计划日期设为 `scheduled`；更新已存在记录时，绝不把 `sent` 或 `scheduled` 降为 `draft`。
- 冲突或重复 ID 时先读取现行记录，再按同一 ID 更新，不追加第二条。不能安全确定目标记录时停止并说明冲突。

## 复盘

复盘默认只读本地已发送记录与可信导出/用户提供的数据。按批准计划中可确认的邮件类型分开比较；类型缺失或不明确时归为未分类，不凭主题猜类型。以已发送证据、点击、订单和收入为核心，保持来源、活动类型与窗口可比，注明来源和更新时间；缺数据写未知，不填 0，不把相关性说成因果。缺少已发送证据或可比窗口时写无法判断，不生成绩效结论。

## 记录真实发送结果

只有用户明确要求更新台账，且提供平台导出或可核实的实际发送凭据时，才登记发送结果。按唯一 `campaign_id` 匹配；核实真实发送日期后将状态设为 `sent`，以实际日期写 `send_date`。仅更新证据中真实存在且 DATA_SPEC 声明的指标（如 recipients、click_rate、orders、revenue）；没有的字段保持原值/未知，不填 0。先读取现有行，使用 `siteindex ledger upsert <project> edm_campaigns --rows <file|-> --json` 按主键合并；CLI 不可用时按 `siteindex-data` 直接合并并保留其他记录和字段。写入后回读核对。只读复盘不改台账；计划或 HTML 草稿更新不得把已存在的 `sent` 或 `scheduled` 状态降级。

## 安全边界

- 本 Skill 不调用邮件平台、不创建平台草稿、不排期、不发送。复盘只读本地记录与可信导出；规划及草稿只按上文规则写入本地计划/台账。人工审核后，平台草稿由 `siteindex-edm-mc-send` 在用户单独授权时处理。
- 不编造 SKU、价格、库存、图片 URL、折扣、handle、活动日期、表现指标或审批状态。
- 凭据、受众 ID、连接标识和邮件正文不得写入台账或日志.

## 仅远程 MCP 的只读选品

当只能使用 Desktop MCP Host 时，调用 `project_overview` 核对来源状态，再用 `edm_candidates` 查看可发送候选并按需翻页；以 `edm_history` 核对真实活动历史。仅在当前项目和 ERP 授权范围一致时用 `erp_products` 参考唯一匹配 SKU 的销量，不给 shared SKU 分摊。MCP 工具只读取已保存资料，不访问 DATA_ROOT 或外部服务，也不写活动台账、模板、HTML 或平台草稿。

远程 MCP 不提供批准日历、策略或模板内容。用户未在当前对话提供已批准的活动日期/主题时，只能给候选与排除理由，不自行定活动；也不得声称已生成本地计划/邮件草稿、创建平台草稿、排期或发送。保留每个结果的来源时间、价格/库存缺口和 `null`，不补零。
