# {{brand_name}} · 项目说明

> 本文件说明项目是什么、目录在哪。agent 的工作规则在 `AGENTS.md`，先读它。
> 带 `siteindex:auto` 标记的区块由 SiteIndex 维护，不要手动修改；其余内容由用户和 agent 维护。

## 项目概况
- 网站：{{base_url}}（{{platform_label}}）
- 目标市场：{{markets}}
- 创建时间：{{created_at}}

## 本月重点与注意事项
<!-- 本月目标、进行中的事项、近期不要碰的内容 -->

## 工作规则与偏好
- 在项目设置连接 ERP 并手动同步后，按 siteindex-data 读取 `DATA_ROOT/erp/snapshot.json`。ERP 凭据仅在软件内配置，勿写入项目。
- `DATA_ROOT/erp/confirmed-mappings.json` 由 SiteIndex 在用户明确确认后按范围维护；Agent 不直接编辑此文件，且它不能代替核对当前范围的 `snapshot.json`。
- GA4 / Search Console 数据仅在已有授权账号的 Agent 按 `siteindex-data` 写入可选聚合快照后可用：`DATA_ROOT/analytics/ga4.json`、`DATA_ROOT/analytics/gsc.json`。核对站点与日期范围；SiteIndex 不登录、不自动同步。访问或写入失败时保留旧快照，不把凭据写入项目。
- 环境变量与凭据：项目根目录下的 `.env` 用于存放本项目的 API Key、Webhook 等私密配置，已被 `.gitignore` 忽略，请勿提交到公开仓库；Agent 需要调用外部服务时可按需读取 `.env` 中的配置变量，且不得在输出或日志中回显密钥值。
- 项目 Skill 优先从 `workspace.paths.skills.dir`（默认 `.siteindex-skills/`）读取；旧项目可只读兼容 `_agent/skills/` 或 `_site-index/skills/`，不自动迁移。数据文件路径按 `siteindex-data` 解析，工作区产物按 `_site-index/workspace.json` 的逻辑键定位。

## 目录地图
<!-- siteindex:auto:start id="workspace-map" -->
<!-- siteindex:auto:end id="workspace-map" -->

## 数据概况
<!-- siteindex:auto:start id="index-summary" -->
<!-- siteindex:auto:end id="index-summary" -->

## 最近变更
<!-- siteindex:auto:start id="changelog" -->
<!-- siteindex:auto:end id="changelog" -->
