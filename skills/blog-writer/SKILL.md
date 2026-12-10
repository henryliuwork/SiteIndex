---
name: blog-writer
version: 1.1.1
description: 基于项目品牌、关键词映射、博客索引与产品数据规划或撰写 SEO 博客，并在需要时登记关键词映射。
reads:
  - README.md
  - index/context-brief.md
  - index/site.json
  - index/site/tech.json
  - index/content/keywords.jsonl
  - index/content/blog_index.jsonl
  - index/seo/pages.jsonl
  - index/views/products.jsonl
writes:
  - index/content/keywords.jsonl
---

# blog-writer

先遵循 siteindex-data 的数据格式与不编造规则。

## 读哪些数据

先读 README 与 `index/context-brief.md` 掌握品牌定位、分类价格带、全站政策与现有博客资产；再读 `index/site.json` 的 brand、locale、seo.core_keywords；`index/content/keywords.jsonl`、`index/content/blog_index.jsonl`（含 `excerpt` 首段摘要与 `faq_questions` 已覆盖的 FAQ 问题）、`index/seo/pages.jsonl`、`index/views/products.jsonl`（含商品 `short_description`、`highlights` 卖点与 `specs` 规格表）。涉及分类导购时读取 `index/catalog/categories.json`（含 `intro_excerpt`、`price_min/max`、`top_handles`）。

## 如何筛选判断

- 检查主关键词是否已映射 target_url；已映射时指出现有目标，先询问用户是否要更新该页面或换角度，避免关键词蚕食。
- 对照博客标题、slug、primary_keyword 与 SEO 页面，排除重复主题。用明确的匹配数据说明候选理由。
- 用户要求选题时，提供 5 个候选及关键词、搜索意图、相关页面和理由；不编造搜索量、难度、排名或市场数据。
- 草稿按 locale 写作；主关键词自然出现在标题、首段和至少一个小标题。只有数据或用户资料能支持的链接、产品、品牌信息才可写入；不捏造价格、库存、产品效果或评测。
- 文章内容与 brief 交付给用户；保存位置由 README 工作规则或用户当次指定。没有用户指定时不要创建固定草稿目录。

## 写哪些台账

仅在用户确认登记关键词映射时，经 `siteindex ledger upsert <project> keywords --rows <file|-> --json` 合并更新关键词台账（workspace 为 `_site-index/content/keywords.jsonl`）。命令不可用时保留待提交副本，不直接覆盖台账。

新记录必填 `keyword`（小写）、`target_url`（真实 URL 或 null）、`role`（`primary`/`secondary`）、`intent`（`informational`/`commercial`/`transactional`/`navigational`）、`cluster`（字符串）、`status`（`planned`/`drafting`/`live`）及 `updated_at`（`YYYY-MM-DD`，CLI 可补当天日期）。这些业务字段必须反映用户确认的计划；没有确认的主题不要占用台账。观测状态与主题分类不能替代 intent/status 枚举。字段顺序、主键排序和编码由 CLI 维护，提交后按 siteindex-data 指引校验回读。
