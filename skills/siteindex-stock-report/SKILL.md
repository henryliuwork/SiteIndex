---
name: siteindex-stock-report
version: 1.4.0
description: 根据库存、变化事件与运行记录回答库存问题并生成日报、周报或趋势分析；只读。
reads:
  - DATA_ROOT/logs/runs.jsonl
  - DATA_ROOT/logs/validation.json
  - DATA_ROOT/reports/daily/
  - DATA_ROOT/inventory/events/
  - DATA_ROOT/inventory/daily_summary.csv
  - DATA_ROOT/inventory/latest.jsonl
  - DATA_ROOT/catalog/skus.jsonl
  - DATA_ROOT/views/products.jsonl
  - DATA_ROOT/views/sku_stock.jsonl
  - DATA_ROOT/erp/snapshot.json
  - DATA_ROOT/ledgers/edm_campaigns.jsonl
writes: []
---

# siteindex-stock-report

先遵循 siteindex-data 的数据格式与不编造规则。本 skill 只读取数据并在回复中交付分析，不写文件或台账。

## 读哪些数据

- 某日情况：DATA_ROOT/reports/daily/YYYY-MM-DD.md。
- 时间段变化：DATA_ROOT/inventory/events/YYYY-MM.jsonl，按 date 过滤；或调用 `siteindex changes <project> --since <runId> --json` 快速对比两次同步之间的新增、下架、调价与库存变化明细。
- 分类库存趋势：DATA_ROOT/inventory/daily_summary.csv。
- 当前 SKU 状态、持续天数、在线率与价格轨迹：DATA_ROOT/inventory/latest.jsonl、DATA_ROOT/catalog/skus.jsonl 与 DATA_ROOT/views/sku_stock.jsonl（含 `days_in_status`、`online_rate_7d`、`online_rate_30d`、`history_30d`、`changes_30d`、`price_history`）。
- 产品级库存与标签：DATA_ROOT/views/products.jsonl。
- 推品后当前库存：DATA_ROOT/ledgers/edm_campaigns.jsonl 与当前产品视图。
- 数据新鲜度：DATA_ROOT/logs/runs.jsonl；校验异常：DATA_ROOT/logs/validation.json。

## 如何筛选判断

- 先读最近 daily run。若不是今天或 status=failed，说明日期和 errors，使用最近成功数据；partial 必须标注可能不完整。
- 日报总结有货率、变化、重点分类，再列到货/缺货，并按当前有货率下降或长期缺货情况提出行动项。
- 周报统计 7 天内库存、价格、新品和下架事件；比较各分类周初与周末有货率；利用 `DATA_ROOT/views/sku_stock.jsonl` 的 `days_in_status`、`online_rate_7d`、`online_rate_30d`、`history_30d`、`changes_30d` 与 `price_history` 直接识别长期断货、反复断货波动以及近期调价联动的 SKU。
- 明确区分 SKU（变体）和产品口径；unknown 单独列出，不计作缺货。阈值判断只用数据中可核实的日期与数值。

## 四类运营建议

每条建议都写出实际 SKU（分类建议同时列真实分类 slug 和代表 SKU）、项目或 ERP 范围、来源时间窗/更新时间、实际记录主键、可复核证据、缺失或冲突、建议动作和复核条件。没有足够证据时写明缺口，不猜测、不新增阈值；只给人工评估建议，不写网站后台或项目配置。

- **库存核查**：并列核对网站 `inventory/latest.jsonl` / 变化事件与 ERP 快照。网站 `stock_status`、数量及核验时间和 ERP `stock_status` 分开呈现；后者是美国仓可售原文，不能替代网站库存。仅在项目及 brand/shop/country 范围一致、网站 SKU 唯一 `matched` 时引用 `sales_30d`，注明快照 from/to 与 synced_at；`null`、unknown、过期或来源缺失不补零。建议核对缺货、波动或两种口径不一致的具体 SKU；复核时重读同一 SKU 的新鲜数据与运行记录。
- **分类排序候选**：以相同分类定义和同一可比窗口，列出分类库存日汇总及可核对的唯一匹配销量/可售证据；按真实分类 slug 和支持判断的 SKU 展示候选及依据，不混合 SKU 与产品口径或重复累计。当前数据不提供可验证的店铺前台分类展示位置，因此只能提出人工评估候选；实际位置需由用户核实。不得把 GSC `position` 当作店铺分类位置或排序依据；无可比销量/库存证据时不排名。复核时由用户确认前台实际位置，并在同一窗口重看分类库存及销量证据。
- **推广风险**：复用 `siteindex-edm-plan` 的规则，按批准活动日期核对真实 `status=sent` 及有效 send_date/date、cooldown_days、有效正价、库存状态与 checked_at、exclude_edm 和 handle。仅把有证据的冷却冲突、库存未知/过期/缺货、无正价或排除标记列为风险；draft/scheduled 不算已推广。列明关联 campaign_id、SKU 与核验窗口。点击、订单或收入只有台账中确有对应真实指标时才比较，不推断因果；复核按同一活动和 SKU 检查后续真实发送与新库存状态。
- **选品**：涉及 EDM 候选时交给 `siteindex-edm-plan`，沿用批准日历、主选/备选与排除理由。只选有真实 handle、有效正价、未过期库存证据且未被排除/冷却阻止的商品；ERP 销量仅用于同范围唯一 `matched` SKU，不能拆分 shared 或猜测未匹配行。写明候选 SKU、销量窗口（如使用）、价格/库存证据、缺口及未选理由；复核时回读同一 SKU 的价格、库存时间与 sent 记录，不生成或修改活动、排期或发送。

引用 ERP `sales_30d` 时，行必须是当前项目与本次 scope 下唯一 `matched`；`mapping_confirmation` 缺省可用于已验证的源匹配，存在时必须为 `confirmed`，`needs_review` 不采用。shared ERP SKU 始终不分摊销量。`DATA_ROOT/erp/confirmed-mappings.json` 由 SiteIndex 在用户明确确认后按项目与 scope 维护；Agent 不直接编辑，且不能用它代替核对本次范围的 `snapshot.json`。分类排序候选只依据同类、同一时间窗的可比销量与可售证据，当前店铺展示位置需用户核实；不以 GSC `position` 代替。

## 写哪些台账

无。本 skill 只在对话中返回库存分析；如用户要求保存报告，先询问保存位置，并按用户指定的位置保存，不创建固定报告目录。

## 仅远程 MCP 的只读分析

使用 Desktop MCP Host 的 operations 授权时，以 `project_overview` 查看来源健康和更新时间；用 `product_search`、`inventory_changes` 和 `edm_history` 查网站商品、已记录变化与推广记录；需要 ERP 时再调用 `erp_products`，只使用返回的当前授权范围和唯一匹配行。列表按 `page`/`limit` 翻页（从 1 开始，默认 20、最多 50），依据 `total` 判断是否完整。

该入口仅读取已保存数据，不触发刷新，不允许访问 DATA_ROOT、本地文件、外部 ERP 或站点，也不能写报告或台账。只在对话中列出有依据的库存核查、分类排序候选、推广风险和选品建议；保留来源时间、ERP 范围、`null`/`0` 差异及缺口。没有可验证的前台分类位置时标为待人工核实，不把 GSC position 当作分类排序位置。
