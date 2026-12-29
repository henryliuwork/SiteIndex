---
name: siteindex-link-prospect
version: 1.3.0
description: 按用户给定方向核实外链与联盟合作候选站点证据，通过 outreach 台账去重并在用户确认后登记进展（可选对接 LinkFlow）。
reads:
  - DATA_ROOT/site.json
  - DATA_ROOT/ledgers/outreach.jsonl
writes:
  - DATA_ROOT/ledgers/outreach.jsonl
---

# siteindex-link-prospect

先遵循 `siteindex-data` 的数据格式、路径解析与不编造规则。本 Skill 同时适用于 SEO 外链拓展与 `05-affiliate` 联盟/测评红人/内容合作伙伴搜集去重，支持纯本地 `outreach.jsonl` 台账管理，也可按项目配置可选对接 LinkFlow。

## 读哪些数据

读取 `DATA_ROOT/site.json` 的 `domain`、`brand`、`markets`、`seo.core_keywords`、`seo.competitors` 以及可选的 `integrations.linkflow`；读取 `DATA_ROOT/ledgers/outreach.jsonl` 中已有 `domain`（小写）以执行前置去重。若用户尚未明确搜寻方向、数量、渠道/网站类型或目标市场，先向用户询问确认。

对接 LinkFlow 时，读取 `integrations.linkflow.mcp_server`（MCP 服务名）、`integrations.linkflow.create_tool`（录入工具名）和 `integrations.linkflow.project`（LinkFlow 目标项目标识）。核对目标项目并取得用户确认后，才通过指定服务调用录入工具。配置不完整时说明缺项，不猜测录入目标。

## 如何筛选判断

- 为每个候选逐一核实小写 `domain`、站点/频道名称、合作类型（媒体评测、资源页外链、博客客座、联盟伙伴等）、与本站品类的相关性、页面上实际公开存在的联系方式、证据 URL 以及近期更新/活跃迹象。
- 自动排除本站域名、`seo.competitors` 中的竞品、已存在于 `DATA_ROOT/ledgers/outreach.jsonl` 的域名、明显链接农场/低质群发站，以及找不到真实内容证据的站点。
- 联系方式只能取自候选站点公开页面的真实文本；找不到公开联系方式时如实标记「公开联系方式缺失」，绝不猜测或拼接个人邮箱、社媒账号与联系人姓名。

## 写哪些台账（本地合作登记与可选 LinkFlow 对接）

1. **项目已配置且可用 LinkFlow 时**：按配置完成推送录入后，将真实返回的 `linkflow_id` 与对应状态合并写入 `DATA_ROOT/ledgers/outreach.jsonl`。若配置了 LinkFlow 但连接当前不可用，在对话或待审材料中交付核实后的候选与证据，说明连接未就绪，绝不伪造 `linkflow_id` 或声称已录入 LinkFlow。
2. **项目未配置 LinkFlow 时（直接开展外链联系或联盟合作拓展）**：
   - 先在对话或用户当次指定 / `README.md` 约定的待审位置交付核实后的候选清单与公开证据，不擅自创建固定目录，也不在未获确认前先把候选塞进台账；
   - **仅在用户明确确认收录名单后**，通过 CLI 执行合并写入：
     ```bash
     siteindex ledger upsert <project> outreach --rows <file|-> --json
     ```
   - 每条记录主键为小写 `domain`；未使用 LinkFlow 时 `linkflow_id` 填 `null`；`status` 严格使用 DATA_SPEC 枚举值 `pushed | contacted | replied | partnered | rejected | invalid`；如实记录 `added_at`（`YYYY-MM-DD`）、`topic`、`note`、`target_url` 与 `live_link`（未上线填 `null`）。
3. CLI 不可用时遵循 `siteindex-data` 按 DATA_SPEC §5.15 固定字段顺序与主键字符串升序原子合并，保留既有记录与其他合法字段；写后运行 `siteindex validate <project> --file <台账相对路径> --json` 回读核对，并逐项汇报新增、更新、去重跳过或失败原因。
