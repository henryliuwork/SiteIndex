---
name: siteindex-edm-mc-send
version: 1.2.0
description: 经人工审核和本次授权后，通过 Maton 或 Composio 创建 Mailchimp 草稿并回读；排期、取消或恢复均须再次确认，实际发送由用户手动完成。
reads:
  - _site-index/workspace.json
  - edm.planner
  - edm.profile
  - edm.templates
  - edm.emails
  - workspace.paths.outputs
  - DATA_ROOT/site.json
  - DATA_ROOT/ledgers/edm_campaigns.jsonl
writes:
  - workspace.paths.outputs
  - edm.emails
  - DATA_ROOT/ledgers/edm_campaigns.jsonl
---

# siteindex-edm-mc-send

## 范围与授权

- 只处理用户本次指定、审核通过且已验证的 HTML。文件输入必须是 workspace 映射目录中的 `*-ready.html`；未验证的 `*-draft.html` 不可推送。用户直接提供完整 HTML 或已验证片段时可作为本次输入，不得因此覆盖或另存用户原件。片段尚未组装/验证时交回 `siteindex-edm-build`。
- 先读 `_site-index/workspace.json`，按逻辑键定位 `edm.planner`、`edm.profile`、`edm.templates`、`edm.emails` 与可选的 `workspace.paths.outputs`，再读现有 `DATA_ROOT/ledgers/edm_campaigns.jsonl`。`outputs` 不是必需输入。映射缺失、路径冲突、目标不唯一或文件不在批准映射范围时停止，不猜测路径、不建平行目录。
- 调用平台前先读取 `DATA_ROOT/site.json`，核对 `edm.platform`。若显式配置为非 `mailchimp` 平台，向用户说明项目配置与本次目标的差异，确认是否继续 Mailchimp 流程。未获确认前暂停。
- 按字段优先使用 `edm.profile` 的单独设置。未覆盖的字段从 `DATA_ROOT/site.json` 读取项目级默认值，`edm.sender_name` 对应发件人名称 `from_name`，`edm.reply_to` 对应回复邮箱 `reply_to`，`integrations.mailchimp.audience` 用于核对默认目标受众（List）。推送前向用户展示最终发件人名称、回复邮箱和受众名称并取得确认，不展示受众 ID。
- 创建平台草稿需要用户本次明确授权。没有授权时不调用 ESP。默认只创建草稿；绝不调用 `/actions/send` 或 `Send campaign`，实际发送由用户手动完成。
- 排期、取消排期或恢复只有在用户本轮明确要求后，逐项复述受众、主题、日期、时区和时间并再次取得确认，才可执行。操作后必须按平台回读的实际状态汇报。
- `edm.profile` 只读；连接、受众、发件人等只从当前项目配置读取。凭据不进入对话、文件或日志；不得借用其他项目或账号的配置。

## 选择后端

1. 优先使用项目 `edm.profile` 中明确配置的 `maton` 或 `composio`，本轮所有调用固定使用该后端。
2. 未配置时检查当前 agent 工具描述：Maton 使用 API Gateway 的通用透传工具；Composio 使用 Mailchimp toolkit。只有一个通道可用时用该通道；两个都可用时询问用户一次；两个都不可用时报告未绑定并停止。不得回写 profile 保存本次选择。
3. Maton 懒加载时先 list → get schema → call。Composio 先枚举工具并按描述匹配，工具名可能是自然语言动作标题或带宿主前缀的 slug，不硬编码名称。找不到动作时停止，不换后端、不裸调 Mailchimp API。
4. `recipients.list_id` 和连接必须显式来自当前项目配置，不依赖账号默认受众。授权失效时请用户在对应通道重新连接，不循环重试。

## 开工前必须确认

1. 发送日期必须来自已批准计划；缺失时先问，不从文件名或注释猜。日期写入 campaign `settings.title`，并保留 `campaign_id`。
2. 用户未指定时间时使用 `edm.profile` 的默认时间和时区；汇报同时给出当地时间和对应 UTC 时间。
3. 确认目标 `*-ready.html` 文件或本次直接提供的已验证 HTML。一次处理多个文件时逐个 campaign，不合并不同活动。

### 操作对照

| 操作 | Maton（API 透传） | Composio（工具调用） |
|---|---|---|
| 建 campaign 草稿 | `POST /mailchimp/3.0/campaigns` | `Add campaign` |
| 填 HTML | `PUT /campaigns/{id}/content` | `Set campaign content` |
| 读回内容 | `GET /campaigns/{id}/content` | `Get campaign content` |
| 读回 settings/状态 | `GET /campaigns/{id}` | `Get campaign info` |
| 改设置 | `PATCH /campaigns/{id}` | `Update campaign settings` |
| 列 campaign | `GET /campaigns` | `List campaigns` |
| 排期 | `POST /campaigns/{id}/actions/schedule` | `Schedule campaign` |
| 取消排期 | `POST /campaigns/{id}/actions/unschedule` | `Unschedule campaign` |
| 恢复排期 | `POST /campaigns/{id}/actions/resume` | `Resume campaign`（以当前工具清单为准） |
| 立即发送 | `POST /campaigns/{id}/actions/send` | `Send campaign`（本 Skill 禁止调用） |
| 发送前检查 | `GET /campaigns/{id}/send-checklist` | `Get campaign send checklist` |
| 上传素材 | File Manager API | `Upload File to File Manager` |

两种后端均须显式传 `recipients.list_id`；请求语义按 Mailchimp 当前 schema 对齐。不要根据某个工具的 2xx 响应猜测另一后端的结果。

## 草稿执行流程

### 1. 核对计划、文件与日期

- 从已批准日历读取目标活动的唯一 `campaign_id`、邮件类型、主题、受众、发送日期/时区、内容大纲和 CTA。缺项或冲突时先问，不补造。
- 核对 ready 文件与所选模板、批准计划和当前项目数据。文件头注释可能属于旧活动；核对其中主题、日期、时限、优惠和链接是否仍适用。
- 完整 HTML 原样作为平台内容。已验证片段只在用户明确提供且符合选定模板时作为输入；未验证片段退回 `siteindex-edm-build`，不在本 Skill 重做内容或布局。
- 推送前检查所有产品图片：`.webp`、包含 `/media/` 的项目站点图片、其他站点的产品图片和 `placeholder.png` 均先阻断。只向用户列对应 SKU 与缺图原因，不输出原图片 URL 或项目域名；请用户通过 Mailchimp File Manager 上传/替换为平台托管图片（如 `mcusercontent.com`），或在 SiteIndex「EDM」页运行图片准备转换、或通过 `siteindex-sku-media-enrich`（`siteindex edm set-image <project> --sku <sku> --url <url> [--only-child]`）设置合规的 JPG/PNG 手动首图并重新生成 `-ready.html` 后再继续。不要自行从其他项目换图。
- Subject 建议 10–70 字符，通常 35–50；preview text 建议 40–150 字符，与主题互补。只从批准计划、HTML 和项目数据提炼，不编造优惠、价格、库存、运费、认证或时效。

### 2. 按 campaign_id 去重

1. 在 `DATA_ROOT/ledgers/edm_campaigns.jsonl` 查唯一 `campaign_id`。存在 `mailchimp_campaign_id` 时先读回同一活动。
2. 没有平台 ID 时，按内部标题中的 `campaign_id` 查找草稿。只有唯一匹配可复用；多个匹配、查询不完整或不能确认不存在时停止，不重试创建。
3. 已有 `sent` 或 `scheduled` 时不得创建重复草稿或把状态降级。已排期 campaign 的正文需要修改时，另建新草稿供用户审核；不要尝试对排期正文 PUT。

### 3. 创建或复用草稿

只在确认不存在同活动草稿后调用 `POST /mailchimp/3.0/campaigns` 或 `Add campaign`。内部标题包含 `campaign_id` 和已批准的发送日期；邮件类型前缀只用批准计划已有值。用户未给发送时间时按 profile 默认时间和时区填入；排期时另报告 UTC 换算。

请求形状示例（值只从当前项目配置或批准材料填入）：

```json
{
  "method": "POST",
  "path": "/mailchimp/3.0/campaigns",
  "connection": "<当前项目配置的连接引用>",
  "json": {
    "type": "regular",
    "recipients": { "list_id": "<当前项目配置的受众引用>" },
    "settings": {
      "title": "<campaign_id 与批准的邮件类型>",
      "subject_line": "<批准主题>",
      "preview_text": "<批准预览>",
      "from_name": "<项目配置>",
      "reply_to": "<项目配置>",
      "to_name": "<项目配置>",
      "authenticate": true,
      "auto_footer": false,
      "inline_css": false
    }
  }
}
```

按当前 Mailchimp schema 填写完整必需 settings；`auto_footer`、`inline_css` 等取项目配置与选定模板要求，不能照抄示例默认值。新建后记下返回的 campaign ID 和状态以供内部核对；不向无关对话、日志或仓库输出真实 ID。

`settings` 常见字段包括 `title`、`subject_line`、`preview_text`、`from_name`、`reply_to`、`to_name`、`authenticate`、`auto_footer`、`auto_tweet`、`fb_comments`、`folder_id`、`inline_css`、`template_id`、`timewarp`、`drag_and_drop` 和 `use_conversation`。这不是保证当前连接均支持的字段清单：按当前返回的 schema 选择，未知项不能试写。Automatic send-time optimization、Automatic resend 与 Email URL alias 若当前接口没有支持字段，交用户在平台 UI 设置，不尝试猜字段。

### 4. 写入 HTML 并回读核验

- Maton 调 `PUT /mailchimp/3.0/campaigns/{id}/content`；Composio 调 `Set campaign content`。只写完整 HTML 内容，不因传输方便重建页面或改模板。
- 随后读 `GET /mailchimp/3.0/campaigns/{id}/content` 与 `GET /mailchimp/3.0/campaigns/{id}?exclude_fields=content,report_summary,total_sent_to`，或使用对应 Composio 读取动作。
- 核对 ID、状态为 `save`/`draft`、受众 `list_id`、subject、preview、`to_name`、from/reply-to 和项目模板声明的标记与链接。退订、archive、图像、CTA 标记按所选模板与平台要求检查，不强套其他项目的清单。
- 只比较所需字段及稳定标记/结构计数，不将大段 HTML 全文读入对话。总长度可能因 HTML 实体规范化变化，不能单独证明内容一致；按本地文件与读回内容同口径比较链接、图片、表格、模板样式等计数。列出缺项，不从 2xx 推断成功。
- 任何 settings 修改前，先 GET 完整现值；Mailchimp 的 settings 可能是整体替换。PATCH 时带上完整必需设置与所有非空字段，包括 `to_name`；写后再 GET 逐项核对。未知/类型错误字段可能被静默丢弃。
- 如果内容写入结果不确定，先回读同一个 campaign；若创建结果不确定，先按 `campaign_id` 搜索，不盲目重发。

内容写入示例：

```json
{
  "method": "PUT",
  "path": "/mailchimp/3.0/campaigns/<campaign_id>/content",
  "connection": "<当前项目配置的连接引用>",
  "json": { "html": "<UTF-8 完整邮件 HTML>" }
}
```

Composio 用 `Set campaign content` 传 `campaign_id` 和 HTML 字段；由工具按结构化参数编码。需要验证某个模板标记时，可对 GET 结果做选择性查询，不读取全文。例如：

```json
{
  "method": "GET",
  "path": "/mailchimp/3.0/campaigns/<campaign_id>/content",
  "connection": "<当前项目配置的连接引用>",
  "jq": "{html_len: (.html|length), has_unsub: (.html | contains(\"*|UNSUB|*\")), has_archive: (.html | contains(\"*|ARCHIVE|*\")), email_links: (.html | split(\"utm_medium=email\") | length - 1), product_links: (.html | split(\"/products/\") | length - 1), table_open: (.html | split(\"<table\") | length - 1), table_close: (.html | split(\"</table>\") | length - 1), images: (.html | split(\"<img \") | length - 1), backslashes: (.html | split(\"\\\\\") | length - 1)}"
}
```

只有当前项目模板要求对应 merge tag 时才把它列为验收项。`plain_text` 由平台按当前行为生成；不要无依据覆盖。各 token 期望值都从本地 ready 文件按相同口径统计，逐类比对；邮件不含某类 token 时不要制造期望值。

### 5. 记台账与本地状态

- 回读确认为草稿后，用 `siteindex ledger upsert <project> edm_campaigns --rows <file|-> --json` 按 `campaign_id` 合并 `mailchimp_campaign_id` 与真实 `draft` 状态。CLI 不可用时遵循 `siteindex-data` 的主键合并规则。只写 DATA_SPEC 声明字段，保留 date、theme、handles、已有平台 ID 与其他字段；缺失指标不填 0。
- 平台草稿确认成功后，才可把映射目录中已审核文件从 `-ready.html` 改名为 `-drafted.html`。只改状态后缀，不改内容、不移目录、不覆盖；目标已存在时保留原文件并报告。直接提供的 HTML 没有本地受管文件时不创建文件。
- 报告本地相对路径、`campaign_id`、平台 ID、实际回读状态和校验差异。不要输出凭据、连接标识、受众 ID 或邮件全文。

## 排期、取消与恢复

1. 只有用户本轮明确要求排期时才进入此流程。完成草稿读回后，调用 `GET /campaigns/{id}/send-checklist` / `Get campaign send checklist`，区分 warning 与阻断并如实报告；再逐项复述受众、主题、用户本地时区的日期时间及 UTC 换算值，要求用户再次确认。
2. 确认后调用 `POST /mailchimp/3.0/campaigns/{id}/actions/schedule` 或 `Schedule campaign`，`schedule_time` 使用 UTC ISO 8601。
3. 204 / `null` 空响应体不是成功证据。立即读 `GET /campaigns/{id}` 或 `Get campaign info`。只有 `status == "schedule"` 且 `send_time` 与请求中的 UTC 时间逐字一致才算成功。
4. 回读成功后，按 `campaign_id` 更新台账为 DATA_SPEC 支持的 `scheduled`，并把 `-drafted.html` 改名为 `-scheduled.html`。目标冲突时不覆盖，准确报告平台状态与本地文件差异。
5. 取消排期会把平台状态改为 `paused`，不回到 `draft`；恢复排期使用 `POST /actions/resume` / `Resume campaign`，不是再次调用 schedule。用户明确要求取消或恢复后，也要先复述目标活动与当前读回状态，再取得确认，并在动作后回读。
6. 取消后不改 HTML 内容或文件名。DATA_SPEC 的台账 `status` 只支持 `draft` / `scheduled` / `sent`，因此 paused 时不写非法状态，也不伪造回退；保留现有文件与最后合法台账值，并如实报告平台 `paused` 与本地 `scheduled` 记录的差异。恢复后只有回读确认 `schedule` 才继续报告已排期。之后任何操作都先读回平台状态。实际发送仍由用户手动完成。

## 记录用户手动发送结果

只有用户明确要求更新，且提供平台导出或可核实的实际发送证据时才写 `sent`。按唯一 `campaign_id` 核实实际发送日期和真实存在、且由 DATA_SPEC 定义的指标；日期写 `send_date`，缺失指标保留未知。先读取现有行，再按主键 upsert 并保留其他字段，写后重新读取核对。平台草稿、排期时间或计划内容都不是发送证据；只读复盘不改台账。

## 可靠性经验（27 条）

1. 预置动作搜索无结果不代表 Mailchimp 不可用；按后端检测使用 Maton API Gateway 透传或 Composio 工具清单。
2. 不传 `list_id` 可能选到默认受众；每次建 campaign 都从当前项目配置显式提供。
3. Maton 懒加载时走 list → get → call，不能直接调用尚未加载的工具。
4. schedule 后取消是 `paused`，不是 `draft`；`paused` 用 resume 恢复，不能再次 schedule。
5. `schedule_time` 与 `send_time` 用 UTC；报告时同时列本地时间与 UTC。
6. 草稿 `send_time: null` 是正常状态，不是失败。
7. 当前 schema 不支持的 settings 不要猜参数重试；交用户在平台 UI 设置。
8. 平台可能接受片段 HTML，但模板与平台检查清单才决定是否合格；不要重复拼外壳、页脚或模板区块。
9. 检查 merge tag 时优先用字符串包含；复杂正则与多层转义容易误判。
10. content GET 可能返回很长的 HTML；列表查询排除 `content`、`report_summary` 等大字段，只取必要字段和计数，不把全文塞入上下文。
11. 文件头注释的主题或日期可能过期；始终与当前批准计划核对。
12. checklist warning 要原样归类为提醒或阻断，不能为了消除 warning 盲目重试。
13. POST 2xx 不代表 settings 或 HTML 已正确保存，必须回读。
14. settings 可能整体替换；每次 PATCH 前 GET 完整对象，保留所有非空字段（尤其 `to_name`），写后再读回。
15. 未知或类型不符的字段可能被静默丢弃；只有回读的实际值算证据。
16. schedule 的 204 空体没有状态信息；必须核对 status 与 send_time。
17. `&amp;` 等规范化会改变总长度；不能要求字节长度相等，按模板稳定 token/结构计数比对。
18. Windows 文件读写显式使用 UTF-8；输出新文件时使用 UTF-8 无 BOM，不以默认 ANSI 处理中文。
19. 不批量替换 HTML 属性引号，避免单引号破坏内联 CSS 或属性值。
20. 转义只做一层：结构化工具负责 JSON 编码，Maton 透传也按 schema 编码一次；Composio 的 HTML 字段不手工重复转义。
21. 宿主可能截断大段 shell 输出；用定长摘要或按边界分块，不能把摘要/截断文本当原文。
22. 除退订/归档标记外，还要按当前模板检查反斜杠、字体、颜色、链接和图片计数；例如以 `utm_medium=email`、`/products/`、表格开闭标签、`<img` 作结构计数时，先确认本封邮件确实含这些内容；不硬编码其他项目的 token。
23. 创建超时或断连时先按内部标题和 `campaign_id` 查询已有活动；确认没有才重试。
24. Composio 工具名可能随宿主变化；每次枚举并按描述匹配，找不到就报告，不回退裸 API。
25. 多条 Composio 连接中只选 profile 指定的一条；授权过期时提示重连，不刷调用或借用其他连接。
26. Maton 与 Composio 同时可用时，profile 优先；未指定则先问一次，不因调用失败自动切换。
27. 已排期 campaign 的 content 可能只支持 GET、不支持 PUT；需要改正文就另建草稿供用户审核，不尝试绕过状态限制。

## 验收

- 本轮用户明确授权创建草稿；排期、取消、恢复各有明确要求并在动作前逐项复述、再次确认；
- 后端固定、连接与受众来自当前项目配置，ID 去重成功；
- 设置、状态、内容及时间均以回读核对；
- 台账按唯一 `campaign_id` 合并，不覆盖已有 `sent`，不填造指标；
- 本地受管文件仅改状态后缀，内容不变且不覆盖其他文件；实际发送由用户完成。
- 图片符合当前项目与 Mailchimp 的接收要求；不合格时先按 SKU 阻断，不输出原站点图片 URL。

## 变更记录

- **1.1.3**：图片阻断提示处补充在 SiteIndex「EDM」页运行图片准备转换或通过 `siteindex-sku-media-enrich`（`siteindex edm set-image`）设置 JPG/PNG 手动首图并重新生成 `-ready.html` 的修复路径。
- **1.1.2**：支持 Maton / Composio 双通道、settings 全量读改回读、排期二次确认、取消/恢复状态回读和 27 条可靠性经验；保留 SiteIndex `campaign_id`、workspace 映射、台账 upsert 与本地文件保护。
- **1.1.0**：引入 SiteIndex workspace 路径、`edm_campaigns` 台账和本地副本保护。
