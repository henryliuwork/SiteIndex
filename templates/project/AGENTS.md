# 先阅读 README.md

本项目的全部说明、数据位置、任务路由与规则都在 `README.md`。开始任何工作前完整阅读它，并按其中「任务路由」使用 `_agent/skills/` 下对应的 skill。

## 多 Agent 协作指南（GrokBot / QwenPaw / OpenMausBot / Claude Code / Codex）

- **数据只读边界**：`index/`（或工作区布局中的 `_site-index/`）下的数据文件均由 SiteIndex 抓取与维护，Agent 仅可读取，禁止直接覆盖或手动编辑。
- **各板块核心数据入口**：
  - 产品与库存：`views/products.jsonl`、`views/sku_stock.jsonl`、`inventory/latest.jsonl`、`inventory/events/`
  - SEO 与收录：`seo/pages.jsonl`、`seo/issues.jsonl`、`seo/links.jsonl`、`seo/index_history.jsonl`
  - 博客管理：`content/blog_index.jsonl`、`content/keywords.jsonl`
  - EDM 与首图：`ledgers/sku_media.csv`、`ledgers/sku_tags.csv`、`ledgers/edm_campaigns.jsonl`
  - 设计 Token：`design/tokens.json`、`design/brand.md`
- **凭据与密钥**：项目根目录 `.env` 仅供本地脚本或用户配置凭据，**严禁在任何输出、日志或对话中打印 `.env` 内容**。
- **自动备份机制**：每次抓取任务写入前，SiteIndex 会在数据目录 `_backup/<job>/` 自动保留最近 1 份有效备份（下次健康运行时覆盖，不膨胀磁盘）；若发现数据异常，可向用户说明并核对 `_backup/<job>/manifest.json`。
