import { SEO_RULE_LABELS, type AgentAnalyticsSource, type AgentGa4Snapshot, type AgentGscSnapshot, type BlogPost, type OverviewData, type SeoIssue, type SeoLink, type SiteIndexApi } from "@siteindex/shared";
import { formatDateTime, matchAnalyticsPage } from "../../components";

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

function formatMetric(value: number | null, suffix = ""): string {
  return value === null ? "未提供" : `${value.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}${suffix}`;
}

function analyticsSourceLines(
  source: "ga4",
  state: AgentAnalyticsSource<AgentGa4Snapshot> | undefined,
  url: string,
): { lines: string[]; missing?: string };
function analyticsSourceLines(
  source: "gsc",
  state: AgentAnalyticsSource<AgentGscSnapshot> | undefined,
  url: string,
): { lines: string[]; missing?: string };
function analyticsSourceLines(
  source: "ga4" | "gsc",
  state: AgentAnalyticsSource<AgentGa4Snapshot> | AgentAnalyticsSource<AgentGscSnapshot> | undefined,
  url: string,
): { lines: string[]; missing?: string } {
  const label = source === "ga4" ? "GA4" : "Search Console";
  const sourceCode = source === "ga4" ? "GA4" : "GSC";
  if (!state || state.state === "missing") {
    return { lines: [`- ${label}：没有可用的本地分析快照。`], missing: `${sourceCode} 分析快照缺失` };
  }
  if (state.state === "invalid") {
    return { lines: [`- ${label}：本地快照无效，未读取指标（${state.message}）。`], missing: `${sourceCode} 分析快照无效` };
  }

  const snapshot = state.data;
  const pages: readonly { url: string }[] = snapshot.pages;
  const matched = matchAnalyticsPage({ pages }, url);
  const lines = [`- 来源窗口：${snapshot.from} 至 ${snapshot.to}；更新时间：${formatDateTime(snapshot.updated_at)}；来源：本地 ${label} 快照。`];
  if (matched.state === "missing") {
    lines.push("- 当前 URL 没有唯一匹配的页面指标；不从其他页面推测。");
    return { lines, missing: `${label} 未匹配到当前页面指标` };
  }
  if (matched.state === "ambiguous") {
    lines.push("- 多个页面地址匹配，无法确认数据归属；不展示页面指标。");
    return { lines, missing: `${label} 当前页面指标存在多个匹配` };
  }

  if (source === "ga4") {
    const page = matched.page as unknown as AgentGa4Snapshot["pages"][number];
    lines.push(`- 页面指标：会话 ${formatMetric(page.sessions)}；活跃用户 ${formatMetric(page.active_users)}；关键事件 ${formatMetric(page.key_events)}。`);
  } else {
    const page = matched.page as unknown as AgentGscSnapshot["pages"][number];
    lines.push(`- 页面指标：点击 ${formatMetric(page.clicks)}；展现 ${formatMetric(page.impressions)}；点击率 ${formatMetric(page.ctr === null ? null : page.ctr * 100, "%")}；平均排名 ${formatMetric(page.position)}。`);
  }
  return { lines };
}

export async function buildContentUpdateBrief(
  siteIndexApi: SiteIndexApi,
  projectId: string,
  url: string,
  knownArticle?: BlogPost | null,
  fallbackTitle?: string | null,
  analytics?: OverviewData["analytics"],
  analyticsUnavailable = false,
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
  const ga4 = analyticsSourceLines("ga4", analytics?.ga4, url);
  const gsc = analyticsSourceLines("gsc", analytics?.gsc, url);
  if (analyticsUnavailable && !analytics) missingFields.push("项目分析快照读取失败");
  else {
    if (ga4.missing) missingFields.push(ga4.missing);
    if (gsc.missing) missingFields.push(gsc.missing);
  }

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
  lines.push("", "## 已有分析快照");
  if (analyticsUnavailable && !analytics) {
    lines.push("- 项目概览读取失败，无法确认 GA4 / Search Console 本地快照状态；请在概览刷新后重试，不要推测指标。");
  } else {
    lines.push(...ga4.lines, ...gsc.lines);
  }
  lines.push("- 这些指标仅作更新参考；缺失、无效或无法唯一匹配时保持未提供，不推算，也不触发同步。");
  lines.push("", "## 数据缺失状态");
  for (const field of missingFields) lines.push(`- ${field}`);
  lines.push(
    "",
    "## 后续工作",
    "请先打开上述 URL 阅读原文，再按项目现有 blog-writer 规范和内容模板在本地起草更新稿；不要把本简报当作文章正文，也不要直接覆盖线上内容。完成后回到同一 URL 复核并记录结果。",
  );
  return { text: lines.join("\n"), missingFields };
}
