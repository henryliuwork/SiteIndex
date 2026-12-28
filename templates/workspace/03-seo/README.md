# 03-seo
任务：诊断全站技术/收录与分类页、商品落地页 SEO 问题，或按证据筛选已有博客生成更新稿、基于计划关键词起草新博客草稿，并按同一 URL 复核；不覆盖原文、不自动修改或发布线上页面。
Skill：全站技术与分类/商品落地页 SEO 诊断修复用 siteindex-seo-audit；已有博客更新改稿与计划关键词新博客草稿用 siteindex-blog-writer；路径、数据格式和关键词台账遵循 siteindex-data。
读取：DATA_ROOT/seo/、DATA_ROOT/content/、DATA_ROOT/catalog/、DATA_ROOT/views/、DATA_ROOT/site/tech.json；需要库存与销量依据时读 DATA_ROOT/inventory/latest.jsonl 与同范围唯一匹配的 DATA_ROOT/erp/snapshot.json。GA4 与 GSC 仅在 DATA_ROOT/analytics/ 或 DATA_ROOT/gsc/history.json 有效且站点/日期范围适用时使用，分别标明来源、from/to 与 updated_at；没有快照仍可按本地数据继续。
筛选：已有博客每周列出有证据的 3–5 项（不足时少于 3 项），新博客先查重防蚕食；全站与落地页问题排除 ignored 项并结合状态码、收录、入链与展现优先级排序。已有单页简报指定 URL 时沿用该 URL，不改选目标。
产出：生成以 `-draft.md` 结尾的审阅稿，保留目标 URL、来源与时间窗、诊断或改前/改后差异、TDK/Schema/内链建议与人工步骤。用户当次指定或 README 约定的待审目录优先；未指定时使用 workspace.paths.outputs 审阅收件箱，再未映射时全站/落地页诊断回退 workspace.paths.seo.audit、博客稿件回退 workspace.paths.seo.blog。
复核：用户人工更新或上线后再用现有抓取能力检查同一 URL。效果对比须使用相同来源和等长窗口；缺少匹配基线时写明无法判断，不声称效果。
待办：由日/周简报派发的 SEO 或博客项沿用原 `dedupe_key` 与 URL；稿件和复核指令不改待办状态。人工更新后核对同一 URL 和刷新后的来源，扫描不完整时保留待复核。
