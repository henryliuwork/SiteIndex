import { SEO_RULE_LABELS, type BlogPost, type SeoIssue, type SeoLink, type SiteIndexApi } from "@siteindex/shared";

export interface ContentUpdateBrief {
  text: string;
  missingFields: string[];
}

function severityLabel(value: SeoIssue["severity"]): string {
  return value === "high" ? "高" : value === "mid" ? "中" : "低";
}

function formatLinks(article: BlogPost | null, links: SeoLink[] | null, url: string): string[] {
  const rows: string[] = [];
  const seen = new Set<string>();
  for (const link of links ?? []) {
    if (link.from !== url && link.to !== url) continue;
    const key = `${link.from}\0${link.to}\0${link.anchor}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(link.from === url
      ? `出链：${link.to}（锚文本：${link.anchor || "未记录"}）`
      : `入链：${link.from} → ${link.to}（锚文本：${link.anchor || "未记录"}）`);
  }
  for (const link of article?.links_internal ?? []) {
    const key = `${url}\0${link}\0`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(`出链：${link}（内容文章索引，锚文本未提供）`);
  }
  return rows;
}

export async function buildContentUpdateBrief(
  siteIndexApi: SiteIndexApi,
  projectId: string,
  url: string,
  knownArticle?: BlogPost | null,
  fallbackTitle?: string | null,
): Promise<ContentUpdateBrief> {
  const articleQuery = knownArticle
    ? Promise.resolve({ rows: [knownArticle], total: 1 })
    : siteIndexApi.content.listBlog(projectId, { page: 1, pageSize: 0, search: url, filters: {} });
  const [articleResult, issuesResult, keywordsResult, linksResult] = await Promise.allSettled([
    articleQuery,
    siteIndexApi.seo.listIssues(projectId, { page: 1, pageSize: 0, search: url, filters: { status: "open" } }),
    siteIndexApi.content.listKeywords(projectId, { page: 1, pageSize: 0, filters: {} }),
    siteIndexApi.seo.listLinks(projectId, { page: 1, pageSize: 0, search: url }),
  ]);
  const article = articleResult.status === "fulfilled"
    ? articleResult.value.rows.find((row) => row.url === url) ?? null
    : null;
  const issues = issuesResult.status === "fulfilled"
    ? issuesResult.value.rows.filter((issue) => issue.url === url && issue.status === "open")
    : null;
  const keywords = keywordsResult.status === "fulfilled"
    ? keywordsResult.value.rows.filter((keyword) => keyword.target_url === url)
    : null;
  const links = linksResult.status === "fulfilled"
    ? linksResult.value.rows.filter((link) => link.from === url || link.to === url)
    : null;
  const knownLinks = formatLinks(article, links, url);
  const missingFields: string[] = [];

  if (!article) missingFields.push("内容文章索引未返回该 URL 的文章记录");
  if (!article?.title && !fallbackTitle) missingFields.push("文章标题未提供");
  if (articleResult.status === "rejected") missingFields.push("内容文章索引读取失败");
  if (issues === null) missingFields.push("SEO 问题台账读取失败");
  if (keywords === null) missingFields.push("关键词台账读取失败");
  if (links === null) missingFields.push("SEO 内链索引读取失败");
  if (article && !article.last_crawled) missingFields.push("文章最近抓取时间未记录");
  if (issuesResult.status === "fulfilled" && issues?.length === 0) missingFields.push("当前没有待处理 SEO 问题记录");
  if (keywordsResult.status === "fulfilled" && keywords?.length === 0 && !article?.primary_keyword) missingFields.push("未登记主关键词或指向该 URL 的关键词");
  if (linksResult.status === "fulfilled" && knownLinks.length === 0) missingFields.push("内链索引没有该 URL 的已知入链或出链");
  missingFields.push("当前 UI 接口未提供 URL 级 GSC 指标；如项目已有本地历史，可按同一页面和日期窗口核对");

  const title = article?.title || fallbackTitle || "未提供";
  const lines = [
    "# 内容更新简报",
    `- 页面 URL：${url}`,
    `- 标题：${title}`,
    `- 文章来源：内容文章索引${article?.last_crawled ? `；最近抓取 ${article.last_crawled}` : "；最近抓取时间未提供"}`,
    "",
    "## 更新理由：已有待处理 SEO 问题",
  ];
  if (issues === null) lines.push("- SEO 问题台账当前不可读取，无法确认问题列表。");
  else if (issues.length === 0) lines.push("- 当前问题台账没有该 URL 的待处理 SEO 问题；不要把未确认的问题写成既有问题。");
  else for (const issue of issues) {
    lines.push(`- ${SEO_RULE_LABELS[issue.rule] ?? issue.rule}（${severityLabel(issue.severity)}）：${issue.detail}；最近发现 ${issue.last_seen}；来源：SEO 问题台账。`);
  }
  lines.push("", "## 关键词");
  if (article?.primary_keyword) lines.push(`- 主关键词：${article.primary_keyword}（来源：内容文章索引）`);
  if (keywords === null) lines.push("- 关键词台账当前不可读取。");
  else for (const keyword of keywords) lines.push(`- ${keyword.keyword}${keyword.role === "primary" ? "（主词）" : "（次词）"}；意图 ${keyword.intent}；来源：关键词台账；更新时间 ${keyword.updated_at}。`);
  if (keywords?.length === 0 && !article?.primary_keyword) lines.push("- 未登记。");
  lines.push("", "## 已知内链");
  if (links === null) lines.push("- SEO 内链索引当前不可读取。");
  else if (knownLinks.length === 0) lines.push("- 未找到已知入链或出链。");
  else for (const link of knownLinks) lines.push(`- ${link}`);
  lines.push(`- 来源：SEO 内链索引与内容文章索引；内链索引没有独立采集时间，文章索引最近抓取时间为 ${article?.last_crawled ?? "未提供"}。`);
  lines.push("- GSC（可选）：当前 UI 接口没有 URL 级点击、展示或排名查询；如项目已有本地历史，请只读核对 _site-index/gsc/history.json（旧项目可能位于 index/gsc/history.json）中同一页面与日期窗口。没有历史数据时继续，不要推测指标或触发同步。");
  lines.push("", "## 数据缺失状态");
  for (const field of missingFields) lines.push(`- ${field}`);
  lines.push(
    "",
    "## 后续工作",
    "请先打开上述 URL 阅读原文，再按项目现有 blog-writer 规范和内容模板在本地起草更新稿；不要把本简报当作文章正文，也不要直接覆盖线上内容。完成后回到同一 URL 复核并记录结果。",
  );
  return { text: lines.join("\n"), missingFields };
}
