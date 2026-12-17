---
name: siteindex-edm-mc-send
version: 1.1.0
description: 经人工审核和本次单独授权后创建 Mailchimp 草稿、去重并回读；发送和排期由用户手动完成。
reads:
  - _site-index/workspace.json
  - edm.planner
  - edm.profile
  - edm.templates
  - edm.emails
  - DATA_ROOT/ledgers/edm_campaigns.jsonl
writes:
  - DATA_ROOT/ledgers/edm_campaigns.jsonl
---

# siteindex-edm-mc-send

## 创建 Mailchimp 草稿

1. 只处理人工审核通过且用户本次明确授权“创建 Mailchimp 草稿”的文件。没有该授权时只提供本地待审稿，不访问平台。
2. 读取 `_site-index/workspace.json`、批准的 `workspace.paths.edm.planner`、用户审核后的 `*-draft.html`、`edm.profile` 与现有 `DATA_ROOT/ledgers/edm_campaigns.jsonl`。核对 `campaign_id`、活动日期/主题、受众、subject、preview text、完整 HTML、连接和当前平台 schema。缺失或冲突时停止询问；发送时间不是创建草稿的前提。
3. 先去重：按 `campaign_id` 查台账的 `mailchimp_campaign_id`；有 ID 时先回读该活动。无 ID 时按平台 schema 查找唯一匹配该 `campaign_id` 的现有草稿。唯一匹配则复用，不另建；多个匹配或无法确认不存在时停止，不猜测、不重试创建。若台账状态已是 `sent`，不得创建新草稿或降级状态。
4. 仅在确认没有同活动草稿后，通过当前配置连接和 schema 创建 Mailchimp 草稿。内部标题携带 `campaign_id` 以便之后识别；受众与发件信息只能取当前项目的明确配置。不要更新订阅者、其他受众或无关活动。

创建设置：按当前连接 schema 提交完整必需设置。标准 regular 邮件至少核对 `recipients.list_id`、`settings.title`、`subject_line`、`preview_text`、`from_name`、`reply_to` 与 `to_name`；`title` 含 `campaign_id`。`authenticate`、`auto_footer`、`inline_css` 等布尔字段遵循当前连接文档与项目模板，不照抄其他项目值；如果平台对设置使用整体替换，修改时先读完整现值并提交完整必要对象。
5. 按平台当前 content schema 将完整 HTML 写入刚创建/复用的 campaign；不要重复组装 HTML 或覆盖本地原件。若响应未确认保存，回读同一活动和 content endpoint。核对 campaign ID、返回 ID、状态为 draft、受众、subject、preview text、from/reply-to/to-name 及 HTML。只比较当前模板声明的标记与稳定链接，不输出整封邮件；不确定时停止，不重试创建。
6. 回读确认后，按 `campaign_id` 幂等合并 `mailchimp_campaign_id` 和实际草稿状态到活动台账。使用 `siteindex ledger upsert <project> edm_campaigns --rows <file|-> --json`；如 CLI 不可用，按 `siteindex-data` 对该主键合并并保留其他字段。草稿状态不得覆盖已有 `sent`，不把平台创建成功响应当成发送证据。
7. 汇报本地文件、campaign_id、平台 ID、回读状态与未解决差异；不输出密码、连接标识、受众 ID 或邮件全文。若操作结果不确定，先读回确认，不重复创建。

## 记录用户手动发送的真实结果

只有用户已在邮件平台手动发送，并明确要求更新本地台账时才运行此流程。证据须来自平台导出或用户本次提供的发送记录；逐项匹配唯一 `campaign_id`，核实实际发送日期和可用的收件人数、点击率、订单、收入等指标。不能确认已发送或实际日期时不写 `status=sent`。

以真实发送日期写入 `send_date`，并将 `status` 更新为 `sent`；只更新证据实际提供且 DATA_SPEC 声明的字段。缺失指标保持原值/未知，不填 0。先读现有行，再用 ledger upsert 按 `campaign_id` 合并；保留已有 `date`、主题、handle、平台 ID 和其他字段。更新后重新读取该行核对状态、日期和指标。只提供已发送数据供复盘，不从草稿或计划推断发送结果。

## 边界

- 本 Skill 不发送、不排期、不暂停或恢复活动；发送和排期始终由用户手动完成。
- 复盘报告默认只读，单独的台账更新必须有真实证据和用户明确要求。
- 凭据由当前应用/连接安全提供，不索取、不复制、不输出。不得借用其他项目的配置或数据。
