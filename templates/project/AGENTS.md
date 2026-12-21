# 先阅读 README.md

本项目的全部说明、数据位置、任务路由与规则都在 `README.md`。开始任何工作前完整阅读它，并按其中「任务路由」使用项目根目录 `.siteindex-skills/` 下对应的 Skill。旧项目可只读兼容 `_agent/skills/` 或 `_site-index/skills/`；不得自动迁移或并行创建两套目录，发现同名内容冲突时停止并报告项目相对路径。

## 多 Agent 协作指南（GrokBot / QwenPaw / OpenMausBot / Claude Code / Codex）

- **数据读写边界**：数据根目录由 `siteindex-data` 按布局解析为 `DATA_ROOT`；SiteIndex 维护的数据文件均只读。例外仅有该 Skill 明确允许的台账，以及由已有授权账号的 Agent 按 Skill 原子写入的 `analytics/ga4.json`、`analytics/gsc.json` 聚合快照；SiteIndex 不负责连接或同步 GA4/GSC。
- **各板块核心数据入口**：
  - 产品与库存：`views/products.jsonl`、`views/sku_stock.jsonl`、`inventory/latest.jsonl`、`inventory/events/`
  - GA4 与 Search Console（可选）：`analytics/ga4.json`、`analytics/gsc.json`；只引用来源汇总和按页面聚合的数据，按 siteindex-data 核对项目与日期范围。
  - ERP（可选）：只读 `DATA_ROOT/erp/snapshot.json`，按 siteindex-data 核对经营范围、时间和 SKU 关系。
  - 人工确认的 ERP SKU 关系文件 `DATA_ROOT/erp/confirmed-mappings.json` 由 SiteIndex 按范围维护；Agent 不直接编辑，且不可代替核对当前范围的快照。
  - SEO 与收录：`seo/pages.jsonl`、`seo/issues.jsonl`、`seo/links.jsonl`、`seo/index_history.jsonl`
  - 博客管理：`content/blog_index.jsonl`、`content/keywords.jsonl`
  - EDM 与首图：`ledgers/sku_media.csv`、`ledgers/sku_tags.csv`、`ledgers/edm_campaigns.jsonl`
  - 设计 Token：`design/tokens.json`、`design/brand.md`
  - Agent 活动上报：`logs/agent_activity.jsonl`（产出完成后通过 `siteindex agent log` 上报，不要直接编辑）
- **增量变更与待办闭环（CLI）**：
  - 增量变化：`siteindex changes <project> --since <runId> --json`
  - 待办领取与回写：`siteindex todo list <project> --json`、`siteindex todo update <project> <dedupe_key> --status <状态> [--note <说明>]`
  - 产出上报：`siteindex agent log <project> --agent <名称> --task <说明> [--output <项目内相对路径>]`
- **凭据与密钥**：项目根目录 `.env` 仅供本地脚本或用户配置凭据，**严禁在任何输出、日志或对话中打印 `.env` 内容**。
- **自动备份机制**：每次抓取任务写入前，SiteIndex 会在数据目录 `_backup/<job>/` 自动保留最近 1 份有效备份（下次健康运行时覆盖，不膨胀磁盘）；若发现数据异常，可向用户说明并核对 `_backup/<job>/manifest.json`。
