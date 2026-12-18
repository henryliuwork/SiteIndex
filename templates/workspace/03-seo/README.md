# 03-seo
任务：按 SEO 与内容证据筛选已有文章更新机会，生成一份可审核的本地改稿并复核同一 URL；不覆盖原文、不自动发布。
Skill：blog-writer；路径、数据格式和台账遵循 siteindex-data。
读取：DATA_ROOT/seo/、content/、views/；需要库存依据时读 inventory/latest.jsonl。GA4 与 GSC 仅在 DATA_ROOT/analytics/ 对应快照有效且站点/日期范围适用时使用，分别标明来源、from/to 与 updated_at；没有快照仍可按本地数据继续。
筛选：每周列出有证据的 3–5 项，不足时少于 3 项；已有单页简报指定 URL 时沿用该 URL，不改选目标。
产出：保留原文 URL、来源、日期范围、更新理由和改前/改后差异，另附 SEO 标题/描述、内链建议与人工步骤。用户当次指定或 README 约定的待审目录优先；未指定时使用 workspace.paths.outputs 审阅收件箱，若未映射再用 workspace.paths.seo.blog。
复核：用户人工更新后再用现有抓取能力检查同一 URL。效果对比须使用相同来源和等长窗口；缺少匹配基线时写明无法判断，不声称效果。
待办：由日/周简报派发的博客或 SEO 项沿用原 `dedupe_key` 与 URL；稿件和复核指令不改待办状态。人工更新后核对同一 URL 和刷新后的来源，扫描不完整时保留待复核。
