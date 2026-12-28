# {{brand_name}} · 项目说明

> 本文件是 {{domain}} 项目的总入口。任何 agent 接入时先完整阅读本文件。
> 「项目概况 / 本月重点与注意事项 / 工作规则与偏好」由用户维护；带 `siteindex:auto` 标记的区块由 SiteIndex 自动生成，不要手动修改。

## 项目概况
{{brand_tagline}}

- 网站：{{base_url}}（{{platform}}）
- 目标市场：{{markets}}
- 目标人群：{{brand_audience}}
- 文案调性：{{brand_voice}}

## 本月重点与注意事项
<!-- 本月目标、进行中的事项、近期不要碰的内容 -->

## 工作规则与偏好
- 在项目设置连接 ERP 并手动同步后，按 siteindex-data 读取 `DATA_ROOT/erp/snapshot.json`。ERP 凭据仅在软件内配置，勿写入项目。
- `DATA_ROOT/erp/confirmed-mappings.json` 由 SiteIndex 在用户明确确认后按范围维护；Agent 不直接编辑此文件，且它不能代替核对当前范围的 `snapshot.json`。
- GA4 / Search Console 数据仅在已有授权账号的 Agent 按 `siteindex-data` 写入可选聚合快照后可用：`DATA_ROOT/analytics/ga4.json`、`DATA_ROOT/analytics/gsc.json`。核对站点与日期范围；SiteIndex 不登录、不自动同步。访问或写入失败时保留旧快照，不把凭据写入项目。
<!-- 文案调性补充、命名规范、交付格式、哪些操作必须先确认；也可在此约定常用成果存放位置 -->
- 成果存放位置按本节约定或用户当次指定；SiteIndex 不管理项目工作目录。
- 仅将明确允许的台账写入 `DATA_ROOT` 中指定的文件；路径按 `siteindex-data` 的项目布局规则解析。数据缺失或冲突时先询问，不要编造 SKU、价格、库存、图片 URL。
- 环境变量与凭据：项目根目录下的 `.env` 用于存放本项目的 API Key、Webhook 等私密配置，已被 `.gitignore` 忽略，请勿提交到公开仓库；Agent 需要调用外部服务时可按需读取 `.env` 中的配置变量，且不得在输出或日志中回显密钥值。

<!-- siteindex:auto:start id="index-summary" -->
<!-- siteindex:auto:end id="index-summary" -->

<!-- siteindex:auto:start id="task-routing" -->
<!-- siteindex:auto:end id="task-routing" -->

<!-- siteindex:auto:start id="data-guide" -->
<!-- siteindex:auto:end id="data-guide" -->

<!-- siteindex:auto:start id="design-summary" -->
<!-- siteindex:auto:end id="design-summary" -->

<!-- siteindex:auto:start id="changelog" -->
<!-- siteindex:auto:end id="changelog" -->
