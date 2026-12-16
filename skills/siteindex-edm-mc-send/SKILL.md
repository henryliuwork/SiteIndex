---
name: siteindex-edm-mc-send
version: 1.0.0
description: 校验并提交用户授权的 EDM 草稿。所有路径从 workspace.json 的逻辑键读取。
reads:
  - _site-index/workspace.json
  - edm.sku_index
  - edm.profile
writes:
  - DATA_ROOT/ledgers/edm_campaigns.jsonl
---

# siteindex-edm-mc-send

## 数据目录与路径

- 首先读取 `_site-index/workspace.json`。所有板块和 EDM 文件路径必须按其中的逻辑键解析，不得硬编码目录名或根据旧项目习惯推断位置。
- 商品清单使用 `edm.sku_index`；运行配置使用 `edm.profile`；邮件模板、策略和成品目录分别使用 `edm.templates`、`edm.strategy`、`edm.emails`。
- 无法读取映射或配置缺失时先询问用户，不创建猜测的目录。
- 缺少必要运行参数时先向用户提问，并将用户确认的信息写入 `edm.profile` 对应文件。
- 外部邮件服务和连接信息一律视为项目配置项；不记录账号、连接标识或受众 ID。
- 运行记录写入 `DATA_ROOT/ledgers/edm_campaigns.jsonl` 台账；不得改写自动导出的 SKU 清单。

## 职责边界
- 输入：用户授权处理的 EDM 草稿文件（通常以 -draft.html 结尾），或用户直接提供的 HTML。
- 输出：经用户本次明确授权后，在配置的邮件平台创建或更新草稿；写入后回读确认。未授权时仅提供待审 HTML。
- **默认不排期、不发送、不改订阅者或其他受众**。只有用户本轮明确授权并确认受众、主题和时间后，才执行对应动作。
- 不制作内容、不校验 HTML；这些工作交给 siteindex-edm-build。
## 第 0 步（强制）：读项目配置
```
workspace.paths.edm.profile（从项目的 workspace.json 逻辑键解析）
```
必要字段由用户确认并记录在映射的 profile 文件中；缺失时只询问缺项，不猜测。
不存在或缺字段 → **停下来要值**，绝不凭接口默认值或其他项目配置代填。
账号可包含多个受众。只操作用户本次明确指定且配置确认的受众；不要枚举或更改其他受众。
## 开工前必须确认
1. **发送日期**：没给就先问。日期写进 campaign 的 `settings.title`，方便在草稿列表定位。
2. **发送时间**：没指定用配置里的默认时间（常见 20:00），时区按配置（常见 PT）。汇报里同时给出 UTC 换算值。
3. 要推的是哪个文件/哪段 HTML；同批多个文件**逐个建 campaign**，不合并。
## 执行流程
### 1. 读文件、判断形态
```powershell
该项按项目配置处理，不包含固定站点资料。
"size=$($c.Length)"
"doctype=$($c -match '(?i)<!DOCTYPE')  html=$($c -match '(?i)<html')  body=$($c -match '(?i)<body')  unsub=$($c -match 'UNSUB')  style=$($c -match '(?i)<style')  footer=$($c -match '(?i)footer')"
```
- body-only 邮件仅在用户要求组装时使用 workspace.paths.edm.templates 中的模板补齐；交给 siteindex-edm-build 处理，不跳过模板校验。
- 已是完整邮件（含 `*|UNSUB|*`）→ 原样推送，**不要重复拼页眉页脚**（会双份 logo/双份退订）。
- 批量清洗或改写一律生成副本，不覆盖用户原始文件。
### 2. 写 subject 与 preview text（从内容里来，不凭空编）
- `subject_line`：10–70 字符为主（最佳 35–50），讲清"利益点 + 品类/对象"。带折扣时把折扣写进主题。
- `preview_text`：40–150 字符，与主题互补、不重复主题原话；有优惠码就写明码与截止语义。
- 文件头部注释可能沿用旧活动信息；日期、折扣和时限必须与本次用户材料逐项核对，不一致时先确认，不得照抄过期内容。
- 不编造折扣、价格、库存、运费、认证、时效。文件里没写的数字不进主题/预览。禁全大写堆砌与过多 emoji。
### 3. 创建 campaign（草稿）
工具入口：使用当前项目明确配置并授权的邮件平台连接；先读取该连接提供的操作说明与字段 schema。
```json
{
  "method": "POST",
   "path": "<由当前连接 schema 提供的 campaign endpoint>",
  "connection": "<配置里的 connection>",
  "json": {
    "type": "regular",
    "recipients": { "list_id": "<配置里的 list_id>" },
    "settings": {
      "title": "[{PREFIX}-{TYPE}] 活动简称 - `{sku}` HH:MM PT",
      "subject_line": "...",
      "preview_text": "...",
      "from_name": "<配置>",
      "reply_to": "<配置>",
      "to_name": "<配置，通常是 *|FNAME|*>",
      "authenticate": true,
      "auto_footer": false,
      "inline_css": false
    }
  }
}
```
- 标题和类型前缀按当前项目计划填写，不依赖某个固定平台或特定 Skill 名称。
- 页脚行为遵循 profile 与所选模板的配置；没有依据时不补加平台页脚。
- 记录返回的 campaign id 与实际状态；初始状态以平台读回为准。
- 上面 `settings` 里全部字段构成**完整必要字段集**，任何后续修改都必须整份带上（见坑 14）。
### 4. 填 HTML 内容
```json
{ "method": "PUT", "path": "<由当前连接 schema 提供的 campaign content endpoint>",
  "connection": "<配置>", "json": { "html": "<完整邮件 HTML>" } }
```
只提交当前平台 schema 要求的 HTML 字段；成功后仍须回读验证。
### 5. 回读验证（必做，不能只看接口 200）
```json
{ "method": "GET", "path": "<由当前连接 schema 提供的 campaign content endpoint>",
  "jq": "{html_len: (.html|length), has_UNSUB: (.html | contains(\"*|UNSUB|*\")), has_ARCHIVE: (.html | contains(\"*|ARCHIVE|*\")), has_logo: (.html | contains(\"<品牌标识串>\"))}" }
```
按当前平台 schema 回读并核对 campaign 状态、主题、预览文案、受众、发件人与回复地址。
任何一项不符时停止后续动作；按 schema 修正用户明确要求的字段，再次回读确认。
### 6. 大 HTML 的 token 完整性比对
不要仅以 HTML 总长度判断内容一致；选取与本次内容相关的稳定 token 或结构计数，并与本地草稿同口径比对。
```json
{ "method": "GET", "path": "<由当前连接 schema 提供的 campaign content endpoint>",
  "jq": "{len: (.html|length), utm_email: (.html | split(\"utm_medium=email\") | length - 1), sku_links: (.html | split(\"/products/\") | length - 1), table_open: (.html | split(\"<table\") | length - 1), table_close: (.html | split(\"</table>\") | length - 1), img: (.html | split(\"<img \") | length - 1)}" }
```
本地与平台回读的编码或规范化方式可能不同；比较结构标记和本次实际使用的链接参数，不输出邮件全文。
### 7. 改文件状态 + 汇报
本地草稿保持 -draft；只有用户明确授权且平台回读确认状态变化后，才更新相应文件状态。
汇报逐封给出：campaign ID、内部标题、subject、preview、受众（list 名 + id）、当前状态、内容字节数与 token 比对结论、**预定发送时间（本地时区 + UTC 双写）**、archive_url，以及"请在后台审核后手动排期"。原样贴关键 JSON 字段值，不做美化。
### 8. 仅当用户明确要求排期时
走完第 5–6 步验证、把受众/主题/时间逐项复述拿到确认后，才允许：
```json
{ "method": "POST", "path": "<由当前连接 schema 提供的 schedule endpoint>",
  "connection": "<配置>", "json": { "schedule_time": "`{sku}`:MM:SS+00:00" } }
```
- `schedule_time` 必须是 **UTC** ISO8601（PT 20:00 冬令时 → 次日 `04:00+00:00`，夏令时 `03:00`）。
排期动作返回后必须重新读取 campaign，确认实际状态与时间；无法核实时停止并报告。
- 撤销、暂停或恢复行为依邮件平台而异；先读取当前连接 schema，取得用户明确授权后执行，并回读确认实际状态。
- 恢复排期只在平台支持且用户再次明确授权时执行；回读不出最终状态时不得宣称成功。
- 排期后的设置改动同样受坑 14 约束，改完必回读。
## 常见风险
- 写操作的 HTTP 成功响应不等于字段已保存；必须按当前连接 schema 回读。
- 更新整体替换型设置时先读取完整现值，只提交用户授权的变更，并回读确认其他字段未丢失。
- 不假定各邮件平台的状态、HTML 归一化、排期或撤销行为相同；以连接当前返回的说明与数据为准。
- 无法确认受众、时间、权限或写入结果时停止，不重试可能产生重复活动的操作。
- 凭据、连接标识、受众标识和邮件全文不得输出到日志或公开材料。

## 排错入口
按当前已配置连接提供的错误说明排查；不要把其他项目或平台的账号、路径、配置用于本项目。
**凭据一律不进聊天、不写进文件、不回显**；配置文件只存连接标识与环境变量名。
## 验收标准
- 初始状态必须通过平台回读确认；缺少受众、标题或必要字段时停止。
- subject、preview text、title、from_name、reply_to、to_name 全部非空且与内容一致；

- 回读内容里 `*|UNSUB|*` 与 `*|ARCHIVE|*` 均为 true、无重复页眉页脚、第 6 步各分类 token 与本地文件逐类对齐（总字符允许因 `&amp;` 归一化变短，见坑 17）；
- `settings.to_name` 回读确认为配置值（曾被部分写入清空过，必须显式核对，见坑 14）；
- 反斜杠计数为 0、字体与主色 token 计数与本地一致（坑 19/20/22）；
- 只有用户明确要求排期时才执行排期；否则保持草稿并告知用户自行审核。
- 本地文件名和状态只按实际平台状态更新；不要把未排期草稿标成已排期。
- 排期时间以平台回读值为准；空值或状态不明时不得宣称排期成功。

## 数据与安全边界

- SKU、商品名、价格、库存、图片 URL、受众与连接标识必须来自当前项目数据或用户明确提供；不得编造、借用其他项目的数据或写入示例真值。
- 凭据由 SiteIndex 或用户配置读取；不要请求、复制、记录或输出密码、密钥、受众 ID、连接 ID。
- 创建草稿和改写台账前先读取现有内容；写入后回读核对。没有用户明确授权时不排期、不发送。
