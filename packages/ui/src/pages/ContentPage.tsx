import { useCallback, useEffect, useMemo, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { ExternalLink } from "lucide-react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import type { AgentGscSnapshot, BlogFilters, BlogPost, JobProgress, JobResult, Keyword, KeywordFilters, ListQuery } from "@siteindex/shared";
import { api, apiErrorMessage } from "../api";
import { invalidateProjectSummary, projectQueryKeys } from "../project-queries";
import { AnalyticsPageMetrics, ApiErrorNotice, Button, Chip, DataTable, Drawer, DrawerSection, DrawerFooter, DrawerKeyValueList, DrawerState, FilterBar, FilterPill, InfoTooltip, Notice, PageFrame, ProjectHeader, ProjectTabPanel, SearchInput, Segmented, TableToolbar, formatDateTime, useToast } from "../components";
import { sortRows } from "../components/utils";
import { blogIndexNotice, blogRecognitionCounts, blogRecognitionNeedsRecrawl, getBlogRecognitionConfigUpdatedAt, hasBlogRecognitionConfig } from "./content/blog-recognition";
import { CopyContentUpdateBriefButton } from "./content/copy-content-update-brief";
import { buildContentOpportunityInstruction, buildContentReviewInstruction } from "./task-instructions";
import { ContentCalendarView, articleSchemaLabel } from "./content/ContentCalendarView";

type ContentView = "blog" | "calendar" | "keywords";
export const SHOW_KEYWORD_MAPPING = false;
type IssueFilter = BlogFilters["issue"] | "all";
type RoleFilter = KeywordFilters["role"] | "all";
type StatusFilter = KeywordFilters["status"] | "all";
const initialBlogQuery: ListQuery<BlogFilters> = { page: 1, pageSize: 50, filters: {} };
const initialKeywordQuery: ListQuery<KeywordFilters> = { page: 1, pageSize: 50, filters: {} };
function issueFromUrl(params: URLSearchParams): BlogFilters["issue"] | undefined {
  const issue = params.get("issue");
  return issue === "no_links" || issue === "no_schema" || issue === "links_oos" ? issue : undefined;
}
const blogIssues: { value: IssueFilter; label: string }[] = [
  { value: "all", label: "全部" }, { value: "no_links", label: "无站内链接" },
  { value: "no_schema", label: "缺 schema" }, { value: "links_oos", label: "链接缺货产品" },
];
const roleOptions: { value: RoleFilter; label: string }[] = [
  { value: "all", label: "全部" }, { value: "primary", label: "主词" }, { value: "secondary", label: "次词" },
];
const statusOptions: { value: StatusFilter; label: string }[] = [
  { value: "all", label: "全部状态" }, { value: "live", label: "已上线" }, { value: "planned", label: "计划" }, { value: "drafting", label: "撰写中" },
];
const blogSummaryMetrics = [
  { key: "no_links", label: "无站内链接" },
  { key: "no_schema", label: "缺少 Schema" },
  { key: "links_oos", label: "链接缺货产品" },
] as const;
const intentLabels: Record<Keyword["intent"], string> = { informational: "信息型", commercial: "商业调研", transactional: "交易型", navigational: "导航型" };
const keywordStatusLabels: Record<Keyword["status"], string> = { planned: "计划", drafting: "撰写中", live: "已上线" };

function displayPath(url: string | null): string { if (!url) return "未分配"; try { return new URL(url).pathname; } catch { return url; } }
function csvCell(value: unknown): string { return '"' + String(value ?? "").replaceAll('"', '""') + '"'; }
function downloadCsv(filename: string, header: string[], rows: unknown[][]) {
  const csv = [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
  const objectUrl = URL.createObjectURL(new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" }));
  const anchor = document.createElement("a"); anchor.href = objectUrl; anchor.download = filename; anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
}

function isAllMissing<T>(rows: readonly T[], valueFor: (row: T) => unknown): boolean {
  return rows.length > 0 && rows.every((row) => {
    const value = valueFor(row);
    return value == null || (typeof value === "string" && value.trim() === "");
  });
}

// 与 matchAnalyticsPage 一致：保留查询参数，忽略片段和路径末尾斜杠。
function normalizeAnalyticsUrl(url: string): string {
  const withoutHash = url.split("#", 1)[0] ?? "";
  const queryIndex = withoutHash.indexOf("?");
  const path = queryIndex < 0 ? withoutHash : withoutHash.slice(0, queryIndex);
  const query = queryIndex < 0 ? "" : withoutHash.slice(queryIndex);
  return path.replace(/\/+$/, "") + query;
}

function indexGscPages(pages: AgentGscSnapshot["pages"] | undefined) {
  const index = new Map<string, AgentGscSnapshot["pages"][number] | undefined>();
  for (const page of pages ?? []) {
    const key = normalizeAnalyticsUrl(page.url);
    // 多条记录匹配同一 URL 时无法判定归属。
    index.set(key, index.has(key) ? undefined : page);
  }
  return index;
}

export function blogColumns(rows: readonly BlogPost[] = [], onOpenUrl?: (url: string) => void, gsc?: AgentGscSnapshot | ReturnType<typeof indexGscPages>): ColumnDef<BlogPost, unknown>[] {
  const index = gsc instanceof Map ? gsc : indexGscPages(gsc?.pages);
  const metrics = new Map(rows.map(post => [post.url, index.get(normalizeAnalyticsUrl(post.url))]));
  return [
    { id: "title", accessorKey: "title", header: "标题", meta: { width: 340, grow: 2, minWidth: 220, text: "clamp2" }, enableHiding: false, cell: ({ row }) => <span className="si-content-title-cell"><strong>{row.original.title}</strong><code>{row.original.slug}</code></span>, enableSorting: true },
    { id: "published_at", accessorKey: "published_at", header: "发布", meta: { width: 112, grow: 0, minWidth: 100, text: "single" }, cell: ({ row }) => <code className="si-content-date">{row.original.published_at}</code>, enableSorting: true },
    { id: "word_count", accessorKey: "word_count", header: "字数", meta: { width: 80, grow: 0, minWidth: 72, align: "end", text: "single", ...(isAllMissing(rows, (row) => row.word_count) ? { allEmpty: true } : {}) }, cell: ({ row }) => row.original.word_count ?? "—", enableSorting: true },
    { id: "primary_keyword", accessorKey: "primary_keyword", header: "主关键词", meta: { width: 180, grow: 1, minWidth: 140, text: "single", defaultHidden: true, ...(isAllMissing(rows, (row) => row.primary_keyword) ? { allEmpty: true } : {}) }, cell: ({ row }) => row.original.primary_keyword || <span className="si-muted">未登记</span>, enableSorting: true },
    { id: "links_internal", accessorKey: "links_internal", header: "内链 出/入", meta: { width: 104, grow: 0, minWidth: 96, align: "end", text: "single" }, cell: ({ row }) => (row.original.links_internal.length + " / " + (row.original.links_in ?? 0)), enableSorting: false },
    { id: "schema", accessorKey: "has_article_schema", header: "文章 Schema", meta: { width: 176, grow: 0, minWidth: 164, text: "single" }, cell: ({ row }) => <Chip tone={row.original.has_article_schema === true ? "ok" : row.original.has_article_schema === false ? "danger" : "neutral"}>{articleSchemaLabel(row.original)}</Chip>, enableSorting: rows.some((row) => row.has_article_schema !== undefined) },
    { id: "has_faq", accessorKey: "has_faq", header: "FAQ", meta: { width: 80, minWidth: 72, text: "single" }, cell: ({ row }) => row.original.has_faq ? "有" : "无", enableSorting: true },
    { id: "impressions", header: "展现", meta: { width: 88, grow: 0, minWidth: 80, align: "end", text: "single", allEmpty: isAllMissing(rows, row => metrics.get(row.url)?.impressions) }, cell: ({ row }) => metrics.get(row.original.url)?.impressions ?? "—" },
    { id: "clicks", header: "点击", meta: { width: 88, grow: 0, minWidth: 80, align: "end", text: "single", allEmpty: isAllMissing(rows, row => metrics.get(row.url)?.clicks) }, cell: ({ row }) => metrics.get(row.original.url)?.clicks ?? "—" },
    { id: "actions", header: "链接", meta: { width: 64, grow: 0, minWidth: 64, sticky: "right", align: "center", text: "single" }, enableHiding: false, enableSorting: false, cell: ({ row }) => <Button size="small" variant="quiet" icon={<ExternalLink size={14} />} aria-label={`打开 ${row.original.title}`} title="打开文章" onClick={(event) => { event.stopPropagation(); onOpenUrl?.(row.original.url); }} /> },
  ];
}

export function keywordColumns(rows: readonly Keyword[] = []): ColumnDef<Keyword, unknown>[] {
  return [
    { id: "keyword", accessorKey: "keyword", header: "关键词", meta: { width: 260, grow: 2, minWidth: 200, text: "clamp2" }, enableHiding: false, cell: ({ row }) => <span className="si-content-keyword-cell"><strong>{row.original.keyword}</strong><small>{intentLabels[row.original.intent]}</small></span>, enableSorting: true },
    { id: "role", accessorKey: "role", header: "类型", meta: { width: 84, grow: 0, minWidth: 76, text: "single" }, cell: ({ row }) => <Chip tone={row.original.role === "primary" ? "info" : "neutral"}>{row.original.role === "primary" ? "主词" : "次词"}</Chip>, enableSorting: true },
    { id: "target_url", accessorKey: "target_url", header: "目标页面", meta: { width: 320, grow: 2, minWidth: 220, text: "single", ...(isAllMissing(rows, (row) => row.target_url) ? { allEmpty: true } : {}) }, cell: ({ row }) => <code className="si-content-url">{displayPath(row.original.target_url)}</code>, enableSorting: true },
    { id: "cluster", accessorKey: "cluster", header: "主题簇", meta: { width: 170, grow: 1, minWidth: 130, text: "single" }, enableSorting: true },
    { id: "status", accessorKey: "status", header: "状态", meta: { width: 86, grow: 0, minWidth: 78, text: "single" }, cell: ({ row }) => <Chip tone={row.original.status === "live" ? "ok" : row.original.status === "drafting" ? "warn" : "neutral"}>{keywordStatusLabels[row.original.status]}</Chip>, enableSorting: true },
    { id: "search_volume", accessorKey: "search_volume", header: "搜索量", meta: { width: 92, grow: 0, minWidth: 84, align: "end", reserved: true, text: "single", ...(isAllMissing(rows, (row) => row.search_volume) ? { allEmpty: true } : {}) }, cell: ({ row }) => row.original.search_volume ?? "—" },
    { id: "current_rank", accessorKey: "current_rank", header: "排名", meta: { width: 76, grow: 0, minWidth: 68, align: "end", reserved: true, text: "single", ...(isAllMissing(rows, (row) => row.current_rank) ? { allEmpty: true } : {}) }, cell: ({ row }) => row.original.current_rank ?? "—" },
  ];
}

export function ContentPage() {
  const { id = "demo" } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [view, setView] = useState<ContentView>("blog");
  const [blogQuery, setBlogQuery] = useState<ListQuery<BlogFilters>>(() => ({ ...initialBlogQuery, filters: { issue: issueFromUrl(searchParams) }, search: searchParams.get("q") ?? undefined }));
  const [keywordQuery, setKeywordQuery] = useState(initialKeywordQuery);
  const [selectedKey, setSelectedKey] = useState<{ kind: "blog" | "keyword"; key: string } | null>(() => searchParams.get("article") ? { kind: "blog", key: searchParams.get("article")! } : null);
  const setSelected = (item: BlogPost | Keyword | null) => setSelectedKey(item ? "title" in item ? { kind: "blog", key: item.url } : { kind: "keyword", key: item.keyword } : null);
  const [recrawlRunId, setRecrawlRunId] = useState<string | null>(null);
  const [recrawlStarting, setRecrawlStarting] = useState(false);
  const [recrawlProgress, setRecrawlProgress] = useState("");
  useEffect(() => {
    const issue = issueFromUrl(searchParams);
    setBlogQuery((current) => current.filters?.issue === issue ? current : { ...current, page: 1, filters: { ...current.filters, issue } });
  }, [searchParams]);
  const setBlogIssue = (issue: BlogFilters["issue"] | undefined) => {
    setBlogQuery((current) => ({ ...current, page: 1, filters: { ...current.filters, issue } }));
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      if (issue) next.set("issue", issue); else next.delete("issue");
      return next;
    }, { replace: true });
  };
  const queryClient = useQueryClient();
  const toast = useToast();
  const projectQuery = useQuery({ queryKey: projectQueryKeys.detail(id), queryFn: () => api.projects.get(id) });
  const analyticsOverviewQuery = useQuery({ queryKey: ["overview", id], queryFn: () => api.overview.get(id) });
  const summaryQuery = useQuery({ queryKey: ["content", "summary", id], queryFn: () => api.content.summary(id) });
  const seoSummaryQuery = useQuery({ queryKey: ["seo", "summary", id], queryFn: () => api.seo.summary(id) });
  const jobHistoryQuery = useQuery({ queryKey: ["job-history", id], queryFn: () => api.jobs.history(id, 30) });
  const blogListQuery = useQuery({ queryKey: ["content", "blogs", id, blogQuery], queryFn: () => api.content.listBlog(id, blogQuery.sort?.field === "schema"
    ? { ...blogQuery, sort: { ...blogQuery.sort, field: "has_article_schema" } }
    : blogQuery), placeholderData: keepPreviousData });
  const keywordListQuery = useQuery({ queryKey: ["content", "keywords", id, keywordQuery], queryFn: () => api.content.listKeywords(id, keywordQuery), enabled: SHOW_KEYWORD_MAPPING, placeholderData: keepPreviousData });
  const currentArticle = selectedKey?.kind === "blog" ? blogListQuery.data?.rows.find(post => post.url === selectedKey.key) : undefined;
  const selectedBlogsQuery = useQuery({ queryKey: ["content", "blogs-calendar", id],
    queryFn: () => api.content.listBlog(id, { page: 1, pageSize: 0, filters: {} }), enabled: selectedKey?.kind === "blog" && view !== "calendar" && !currentArticle && blogListQuery.isSuccess && !blogListQuery.isFetching });
  const selected = selectedKey?.kind === "blog" ? (view === "calendar" ? undefined : currentArticle) ?? selectedBlogsQuery.data?.rows.find((post) => post.url === selectedKey.key) ?? null
    : selectedKey?.kind === "keyword" ? keywordListQuery.data?.rows.find((item) => item.keyword === selectedKey.key) ?? null : null;
  const project = projectQuery.data?.summary;
  const summary = summaryQuery.data;
  const blogs = blogListQuery.data;
  // 排序指示立即变化，临时保留的行同步排序，响应到达后采用服务端分页结果。
  const blogRows = useMemo(() => {
    const rows = blogs?.rows ?? [];
    if (!blogListQuery.isPlaceholderData || !blogQuery.sort) return rows;
    return sortRows(rows, blogQuery.sort, (post, field) =>
      field === "schema" ? post.has_article_schema : post[field as keyof BlogPost]);
  }, [blogs?.rows, blogListQuery.isPlaceholderData, blogQuery.sort]);
  const keywords = keywordListQuery.data;
  const blogConfig = projectQuery.data?.config.content;
  const blogConfigCounts = blogRecognitionCounts(blogConfig);
  const blogRecognitionConfigured = hasBlogRecognitionConfig(blogConfig);
  const blogConfigUpdatedAt = getBlogRecognitionConfigUpdatedAt(id);
  const latestSuccessfulWeeklyStartedAt = useMemo(() => [...(jobHistoryQuery.data ?? [])]
    .filter((run) => run.job === "weekly" && run.status === "ok" && run.finished_at)
    .sort((left, right) => Date.parse(right.started_at) - Date.parse(left.started_at))[0]?.started_at ?? null,
  [jobHistoryQuery.data]);
  const canCheckBlogFreshness = !jobHistoryQuery.isLoading && !jobHistoryQuery.isError;
  const blogNeedsRecrawl = canCheckBlogFreshness && blogRecognitionNeedsRecrawl(
    blogRecognitionConfigured, blogConfigUpdatedAt, latestSuccessfulWeeklyStartedAt,
  );
  const hasBlogFilters = Boolean(blogQuery.search || blogQuery.filters?.issue);
  const showBlogRecognitionEmpty = view === "blog" && blogs?.total === 0 && !hasBlogFilters;
  const lastRecognizedAt = seoSummaryQuery.data?.crawled_at ?? null;
  const blogListNotice = blogIndexNotice(blogConfig, blogConfigUpdatedAt, latestSuccessfulWeeklyStartedAt, blogs?.total ?? 0);
  const blogSummaryCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const { key } of blogSummaryMetrics) {
      const value = summary?.kpis.find((item) => item.key === key)?.value;
      if (value !== undefined && /^\d+$/.test(value)) map.set(key, Number(value));
    }
    return map;
  }, [summary]);
  const viewOptions: { value: ContentView; label: string }[] = [
    { value: "blog" as const, label: "文章列表" },
    { value: "calendar" as const, label: "内容日历" },
    ...(SHOW_KEYWORD_MAPPING ? [{ value: "keywords" as const, label: "关键词映射" }] : []),
  ];
  const activeQuery = view === "keywords" ? keywordListQuery : blogListQuery;
  const openExternal = useCallback(async (url: string, label: string) => {
    try { await api.shell.openExternal(url); toast.success(`已打开${label}。`); }
    catch (cause) { toast.error(apiErrorMessage(cause, `无法打开${label}。`)); }
  }, [toast]);
  const gsc = analyticsOverviewQuery.data?.analytics?.gsc;
  const gscPages = gsc?.state === "ready" ? gsc.data.pages : undefined;
  const gscIndex = useMemo(() => indexGscPages(gscPages), [gscPages]);
  const blogColumnDefs = useMemo(() => blogColumns(blogs?.rows ?? [], (url) => void openExternal(url, "文章"), gscIndex), [blogs?.rows, openExternal, gscIndex]);
  const keywordColumnDefs = useMemo(() => keywordColumns(keywords?.rows ?? []), [keywords?.rows]);

  useEffect(() => {
    if (!recrawlRunId) return;
    const unsubscribeProgress = api.jobs.onProgress((progress: JobProgress) => {
      if (progress.runId === recrawlRunId) setRecrawlProgress(progress.message);
    });
    const unsubscribeFinished = api.jobs.onFinished((result: JobResult) => {
      if (result.runId !== recrawlRunId) return;
      setRecrawlRunId(null);
      setRecrawlProgress("");
      result.status === "ok" ? toast.success("博客内容已重新抓取。") : toast.error(result.summary);
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ["content", "summary", id] }),
        queryClient.invalidateQueries({ queryKey: ["content", "blogs", id] }),
        queryClient.invalidateQueries({ queryKey: ["content", "blogs-calendar", id] }),
        queryClient.invalidateQueries({ queryKey: ["seo", "summary", id] }),
        queryClient.invalidateQueries({ queryKey: ["job-history", id] }),
        invalidateProjectSummary(queryClient, id),
      ]);
    });
    return () => { unsubscribeProgress(); unsubscribeFinished(); };
  }, [recrawlRunId, id, queryClient, toast]);

  const recrawlBlogs = async () => {
    if (!project?.path || recrawlStarting || recrawlRunId) return;
    setRecrawlStarting(true);
    setRecrawlProgress("正在启动 SEO 抓取…");
    try {
      const run = await api.jobs.run({ projectPath: project.path, job: "weekly" });
      setRecrawlRunId(run.runId);
    } catch (cause) {
      setRecrawlProgress("");
      toast.error(apiErrorMessage(cause, "重新抓取启动失败。"));
    } finally {
      setRecrawlStarting(false);
    }
  };

  const blogEmptyState = !blogRecognitionConfigured ? "unconfigured"
    : jobHistoryQuery.isError ? "history-error"
      : !canCheckBlogFreshness ? "checking"
        : blogNeedsRecrawl ? (latestSuccessfulWeeklyStartedAt ? "stale" : "never-crawled") : "no-match";

  const setSearch = (search: string) => {
    if (view === "blog") setBlogQuery((current) => ({ ...current, page: 1, search: search || undefined }));
    else setKeywordQuery((current) => ({ ...current, page: 1, search: search || undefined }));
  };
  const exportRows = async () => {
    try {
      if (view !== "keywords") {
        const result = await api.content.listBlog(id, { ...blogQuery, page: 1, pageSize: 0, sort: blogQuery.sort?.field === "schema" ? { ...blogQuery.sort, field: "has_article_schema" } : blogQuery.sort });
        downloadCsv(id + "-blog-content.csv", ["标题", "Slug", "发布日期", "字数", "主关键词", "内链出", "内链入", "链接产品", "缺货产品", "文章 Schema", "FAQ"], result.rows.map((row) => [row.title, row.slug, row.published_at, row.word_count, row.primary_keyword, row.links_internal.join("; "), row.links_in, row.links_products.join("; "), row.linked_out_of_stock?.join("; "), articleSchemaLabel(row), row.has_faq ? "有" : "无"]));
      } else if (view === "keywords") {
        const result = await api.content.listKeywords(id, { ...keywordQuery, page: 1, pageSize: 0 });
        downloadCsv(id + "-content-keywords.csv", ["关键词", "类型", "意图", "主题簇", "目标页面", "状态", "搜索量", "当前排名"], result.rows.map((row) => [row.keyword, row.role, row.intent, row.cluster, row.target_url, row.status, row.search_volume, row.current_rank]));
      }
      toast.success("当前列表已导出 CSV。");
    } catch (cause) { toast.error(apiErrorMessage(cause, "导出失败。")); }
  };
  const openProjectFolder = async () => {
    try { await api.shell.openPath(projectQuery.data?.summary.path ?? ""); toast.success("已打开项目文件夹。"); }
    catch (cause) { toast.error(apiErrorMessage(cause, "无法打开项目文件夹。")); }
  };
  if (projectQuery.isLoading) return <div className="si-page-loading" role="status">正在加载项目信息…</div>;
  if (projectQuery.isError || !project) return <ApiErrorNotice page label="项目内容加载失败。" error={projectQuery.error} onRetry={() => void projectQuery.refetch()} />;

  const taskContext = {
    projectId: id,
    projectName: project.name,
    projectPath: project.path,
    domain: project.domain,
    baseUrl: projectQuery.data?.config.base_url ?? "",
  };
  const copyPageInstruction = async (text: string, label: string) => {
    try {
      await api.shell.copyText(text);
      toast.success(`${label}已复制。`);
    } catch (cause) {
      toast.error(apiErrorMessage(cause, `${label}复制失败，剪贴板未更新。`));
    }
  };

  const blogRecognitionNote = `博客识别配置：Sitemap ${blogConfigCounts.sitemaps} 条、URL 规则 ${blogConfigCounts.rules} 条；最近识别${seoSummaryQuery.isLoading ? "时间读取中" : seoSummaryQuery.isError ? "时间读取失败" : lastRecognizedAt ? `于 ${formatDateTime(lastRecognizedAt)}` : "时间未知"}`;
  const productLinks = (keys?: string[]) => keys?.length ? <span className="si-content-links">{keys.map(key =>
    <Link key={key} to={'/p/' + id + '/products?' + new URLSearchParams({ q: key, sku: key })}>{key}</Link>)}</span> : "无";
  const tableToolbar = <TableToolbar className="si-content-toolbar si-content-toolbar-table"
    left={<>
      <SearchInput value={(view === "blog" ? blogQuery : keywordQuery).search ?? ""} onSearch={setSearch} label="搜索内容" placeholder={view === "keywords" ? "搜索关键词或主题簇" : "搜索标题或关键词"} />
      {view === "blog" && <FilterBar className="si-content-filterbar">{blogIssues.map((item) => {
        const count = item.value && item.value !== "all" ? blogSummaryCounts.get(item.value) : undefined;
        return <FilterPill key={item.value} currentValue={blogQuery.filters?.issue ?? "all"} value={item.value} onValueChange={(value) => setBlogIssue(!value || value === "all" ? undefined : value)}>{count !== undefined ? `${item.label} ${count}` : item.label}</FilterPill>;
      })}</FilterBar>}
      {view === "keywords" && <FilterBar className="si-content-filterbar">{roleOptions.map((item) => <FilterPill key={item.value} currentValue={keywordQuery.filters?.role ?? "all"} value={item.value} onValueChange={(value) => setKeywordQuery((current) => ({ ...current, page: 1, filters: { ...current.filters, role: !value || value === "all" ? undefined : value } }))}>{item.label}</FilterPill>)}{statusOptions.map((item) => <FilterPill key={item.value} currentValue={keywordQuery.filters?.status ?? "all"} value={item.value} onValueChange={(value) => setKeywordQuery((current) => ({ ...current, page: 1, filters: { ...current.filters, status: !value || value === "all" ? undefined : value } }))}>{item.label}</FilterPill>)}</FilterBar>}
    </>}
    right={<>
      <InfoTooltip label="博客识别时间说明" content={blogRecognitionNote} />
      <span className="si-table-result-count">显示 {view === "blog" ? blogs?.rows.length ?? 0 : keywords?.rows.length ?? 0} / {view === "blog" ? blogs?.total ?? 0 : keywords?.total ?? 0} 条</span>
    </>}
  />;

  return <PageFrame kind="project" scroll="table" header={<ProjectHeader project={project} activeTab="content" hasTabPanel actions={<><Button variant="primary" disabled={recrawlStarting || Boolean(recrawlRunId) || !project.path} onClick={() => void recrawlBlogs()}>{recrawlStarting ? "正在启动…" : recrawlRunId ? "抓取中…" : "重新抓取博客"}</Button><Button onClick={() => navigate(`/p/${id}/settings/config?section=blog-recognition`)}>博客识别设置</Button></>} overflow={[
    { label: "导出 CSV", onSelect: () => void exportRows() },
    ]} instructions={[
    { label: "内容选题规划", description: "交由 Agent 基于核心关键词覆盖与在售商品规划本期博客选题与大纲。", onSelect: () => void copyPageInstruction(buildContentOpportunityInstruction(taskContext), "内容任务指令") },
    { label: "文章结果复核", description: "交由 Agent 复核当前或近期博客文章的内链、关联商品库存与 SEO 要素。", onSelect: () => void copyPageInstruction(buildContentReviewInstruction(taskContext, selected && "title" in selected ? selected.url : undefined), "内容结果复核指令") },
  ]} />}>
    <div className="si-page si-content-page">
    <ProjectTabPanel projectId={project.id} tab="content">
    {recrawlProgress && <Notice tone="info" title="博客抓取进行中">{recrawlProgress}</Notice>}
    {view === "blog" && blogListNotice && <Notice tone="warn">{blogListNotice}</Notice>}
    {summaryQuery.isError && <ApiErrorNotice label="内容概览加载失败。" error={summaryQuery.error} onRetry={() => void summaryQuery.refetch()} />}
    <div className="si-content-view-switch">
      <Segmented value={view} options={viewOptions} onChange={setView} ariaLabel="博客管理视图" />
    </div>
    <div className={`si-content-table-frame${view === "blog" && showBlogRecognitionEmpty ? " is-recognition-empty" : ""}`}>
      {view === "calendar" ? (
        <ContentCalendarView projectId={id} onSelectPost={setSelected} onOpenUrl={(url) => void openExternal(url, "文章")} />
      ) : activeQuery.isLoading && !activeQuery.data ? <div className="si-query-loading" role="status">正在加载{view === "blog" ? "博客文章" : "关键词映射"}…</div> : activeQuery.isError && !activeQuery.data ? <ApiErrorNotice label={`${view === "blog" ? "博客文章" : "关键词映射"}加载失败。`} error={activeQuery.error} onRetry={() => void activeQuery.refetch()} /> : <>
        {activeQuery.isError && <ApiErrorNotice label={`${view === "blog" ? "博客文章" : "关键词映射"}更新失败，仍显示上次结果。`} error={activeQuery.error} onRetry={() => void activeQuery.refetch()} />}
        {view === "blog" && <DataTable tableId="content.blog" rows={showBlogRecognitionEmpty ? [] : blogRows} total={showBlogRecognitionEmpty ? 0 : blogs?.total ?? 0} columns={blogColumnDefs} query={blogQuery} onQueryChange={setBlogQuery} onRowClick={setSelected} getRowId={(row) => row.url} height="fill" rowHeight={52} showPagination emptyTitle={activeQuery.isFetching ? "正在更新博客文章…" : showBlogRecognitionEmpty ? "" : "没有博客文章"} emptyDescription={activeQuery.isFetching || showBlogRecognitionEmpty ? "" : "调整筛选条件或检查内容目录。"} toolbar={tableToolbar} />}
        {view === "keywords" && <DataTable tableId="content.keywords" rows={keywords?.rows ?? []} total={keywords?.total ?? 0} columns={keywordColumnDefs} query={keywordQuery} onQueryChange={setKeywordQuery} onRowClick={setSelected} getRowId={(row) => row.keyword} height="fill" rowHeight={52} showPagination emptyTitle={activeQuery.isFetching ? "正在更新关键词…" : "没有关键词"} emptyDescription={activeQuery.isFetching ? "" : "在关键词台账中添加目标关键词。"} toolbar={tableToolbar} />}
        {view === "blog" && showBlogRecognitionEmpty && <div className="si-content-blog-empty">
          {blogEmptyState === "unconfigured" && <><strong>尚未配置博客识别</strong><p>请添加博客 Sitemap 或 URL 规则，设置后系统会在 SEO 抓取中识别博客文章。</p><Link to={`/p/${id}/settings/config?section=blog-recognition`}>去设置</Link></>}
          {blogEmptyState === "checking" && <p role="status">正在确认最近一次 SEO 抓取是否使用了当前博客配置…</p>}
          {blogEmptyState === "stale" && <><strong>博客识别配置已更新，需重新抓取后才会识别。</strong><p>重新抓取会使用当前博客 Sitemap 和 URL 规则。</p></>}
          {blogEmptyState === "never-crawled" && <><strong>已配置博客识别，但尚无成功的 SEO 抓取记录。</strong><p>重新抓取后，系统会按当前博客 Sitemap 和 URL 规则识别文章。</p></>}
          {blogEmptyState === "history-error" && <><strong>已配置博客识别，但暂时无法读取最近抓取记录。</strong><p>可重新抓取以确认当前配置对应的博客数据。</p></>}
          {blogEmptyState === "no-match" && <><strong>已配置博客识别，最近抓取未发现符合规则的文章。</strong><p>请检查博客 Sitemap 和 URL 规则。</p></>}
          {blogEmptyState !== "checking" && blogEmptyState !== "unconfigured" && <div className="si-content-links">
            <Button onClick={() => void recrawlBlogs()} disabled={recrawlStarting || Boolean(recrawlRunId) || !project.path}>重新抓取博客</Button>
            <Button onClick={() => navigate('/p/' + id + '/settings/config?section=blog-recognition')}>博客识别设置</Button>
          </div>}

        </div>}
      </>}
    </div>
    <Drawer open={Boolean(selected) || selectedKey?.kind === "blog"} onOpenChange={open => { if (!open) setSelected(null); }} width="standard"
      title={selected && "title" in selected ? selected.title : "内容详情"}
      description={selected && "url" in selected ? (/^https?:\/\//i.test(selected.url) ? selected.url : "博客文章 · " + selected.url.replace(/[。！？]/g, "").slice(0, 38)) : undefined}
      footer={<DrawerFooter>
        <Button onClick={() => setSelected(null)}>关闭</Button>
        {selected && "title" in selected && <Button variant="primary" onClick={() => void openExternal(selected.url, "文章")}>打开文章页面</Button>}
        {selected && "keyword" in selected && selected.target_url && <Button variant="primary" onClick={() => void openExternal(selected.target_url!, "目标页面")}>打开目标页面</Button>}
      </DrawerFooter>}>
      {selectedKey?.kind === "blog" && !selected && <DrawerState loading={blogListQuery.isLoading || selectedBlogsQuery.isFetching}
        error={selectedBlogsQuery.error ?? blogListQuery.error} onRetry={() => void selectedBlogsQuery.refetch()}
        empty emptyTitle="文章已不在最新索引中" />}
      {selected && "title" in selected && <>
        <DrawerSection title="文章信息" actions={<CopyContentUpdateBriefButton projectId={id} url={selected.url} article={selected}
          analytics={analyticsOverviewQuery.data?.analytics} analyticsUnavailable={analyticsOverviewQuery.isError && !analyticsOverviewQuery.data}
          analyticsLoading={analyticsOverviewQuery.isLoading && !analyticsOverviewQuery.data} />}>
          <DrawerKeyValueList items={[
            { label: "发布日期", value: selected.published_at }, { label: "字数", value: selected.word_count ?? "未统计" },
            { label: "类别", value: selected.category || "—" }, { label: "主关键词", value: selected.primary_keyword || "未登记" },
            { label: "Slug", value: selected.slug }, { label: "页面描述", value: selected.meta_description || "缺失" },
            { label: "结构化数据", value: articleSchemaLabel(selected) }, { label: "FAQ", value: selected.has_faq ? "有" : "无" },
          ]} />
        </DrawerSection>
        <DrawerSection title="内链与商品"><DrawerKeyValueList items={[
          { label: "内链出 / 入", value: selected.links_internal.length + " / " + (selected.links_in ?? 0) },
          { label: "关联商品", value: productLinks(selected.links_products) },
          { label: "缺货关联商品", value: productLinks(selected.linked_out_of_stock) },
        ]} /></DrawerSection>
        <DrawerState loading={analyticsOverviewQuery.isLoading} error={analyticsOverviewQuery.error} onRetry={() => void analyticsOverviewQuery.refetch()}>
          <AnalyticsPageMetrics source="ga4" state={analyticsOverviewQuery.data?.analytics?.ga4 ?? { state: "missing" }} pageUrl={selected.url} />
          <AnalyticsPageMetrics source="gsc" state={gsc ?? { state: "missing" }} pageUrl={selected.url} />
        </DrawerState>
      </>}
      {selected && "keyword" in selected && <DrawerSection title={selected.keyword}><DrawerKeyValueList items={[
        { label: "类型", value: selected.role === "primary" ? "主词" : "次词" },
        { label: "搜索意图", value: intentLabels[selected.intent] }, { label: "主题簇", value: selected.cluster },
        { label: "状态", value: keywordStatusLabels[selected.status] }, { label: "目标页面", value: selected.target_url || "未分配" },
        { label: "搜索量", value: selected.search_volume ?? "预留" }, { label: "当前排名", value: selected.current_rank ?? "预留" },
        { label: "备注", value: selected.note || "—" },
      ]} /></DrawerSection>}
    </Drawer>
    </ProjectTabPanel>
    </div>
  </PageFrame>;
}
import "./content/page.css";
