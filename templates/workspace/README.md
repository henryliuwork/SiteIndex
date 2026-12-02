# {{brand_name}} · 项目说明

> 本文件说明项目是什么、目录在哪。agent 的工作规则在 `AGENTS.md`，先读它。
> 带 `siteindex:auto` 标记的区块由 SiteIndex 维护，不要手动修改；其余内容由用户和 agent 维护。

## 项目概况
- 网站：{{base_url}}（{{platform_label}}）
- 目标市场：{{markets}}
- 创建时间：{{created_at}}

## 当前重点
<!-- 本月目标、进行中的事项、近期不要碰的内容 -->

## 工作规则与偏好
- 环境变量与凭据：项目根目录下的 `.env` 用于存放本项目的 API Key、Webhook 等私密配置，已被 `.gitignore` 忽略，请勿提交到公开仓库；Agent 需要调用外部服务时可按需读取 `.env` 中的配置变量，且不得在输出或日志中回显密钥值。

## 目录地图
<!-- siteindex:auto:start id="workspace-map" -->
<!-- siteindex:auto:end id="workspace-map" -->

## 数据概况
<!-- siteindex:auto:start id="index-summary" -->
<!-- siteindex:auto:end id="index-summary" -->

## 最近变更
<!-- siteindex:auto:start id="changelog" -->
<!-- siteindex:auto:end id="changelog" -->
