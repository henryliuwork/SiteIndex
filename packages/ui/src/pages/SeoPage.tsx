import { useCallback, useEffect, useMemo, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { AlertTriangle, ExternalLink, FileDown, Globe2, MoreHorizontal, RefreshCw, Settings2 } from "lucide-react";
import { useParams, useSearchParams } from "react-router-dom";
import { SEO_RULE_LABELS, gradeDescriptionLength, gradeTitleLength } from "@siteindex/shared";
import type {
  JobProgress, JobResult, ListQuery, PageType, SeoIssue, SeoIssueFilters, SeoLink,
  SeoPage as SeoRecord, SeoPageFilters, SeoRuleSetting, Severity,
} from "@siteindex/shared";
import { api, apiErrorMessage } from "../api";
import { projectQueryKeys } from "../project-queries";
import { AnalyticsPageMetrics, ApiErrorNotice, Button, Chip, DataTable, Drawer, DrawerKeyValueList, DrawerList, DrawerSection, DrawerState, EmptyState, FilterBar, InfoTooltip, KpiCard, LengthBadge, Notice, PageFrame, ProjectHeader, ProjectTabPanel, SearchInput, Segmented, formatDateTime, useToast } from "../components";
import { SeoFilterChip, SeoMultiFilter, SeoSingleFilter } from "./seo/filters";
import { SeoScenarioSections, SeoScenarioToolbar, type ScenarioTab } from "./seo/drawer/scenario-sections";
import { CopyContentUpdateBriefButton } from "./content/copy-content-update-brief";
import { buildContentOpportunityInstruction, buildContentReviewInstruction } from "./task-instructions";
import { SeoPageTable, queryFromUrl, listSeoRows } from "./seo/page-table";
import { SeoUrlCell } from "./seo/url-cell";
import { searchTextFromSearchParams, seoRouteFiltersFromSearchParams, updateSeoSearchParams, type SeoSearchParamPatch, type SeoView } from "./seo/query-params";

const pageTypes: { value: PageType | "all"; label: string }[] = [
  { value: "all", label: "全部" }, { value: "home", label: "首页" }, { value: "collection", label: "分类" },
  { value: "product", label: "产品" }, { value: "blog", label: "博客" }, { value: "page", label: "页面" }, { value: "other", label: "其他" },
];
const severityOptions: { value: Severity | "all"; label: string }[] = [
  { value: "all", label: "全部" }, { value: "high", label: "高" }, { value: "mid", label: "中" }, { value: "low", label: "低" },
];
const pageTypeLabels: Record<PageType, string> = { home: "首页", collection: "分类", product: "产品", blog: "博客", page: "页面", other: "其他" };
const issueLabels: Record<string, string> = SEO_RULE_LABELS;
const severityLabels: Record<Severity, string> = { high: "高", mid: "中", low: "低" };
const severityTones: Record<Severity, "danger" | "warn" | "neutral"> = { high: "danger", mid: "warn", low: "neutral" };
const statusLabels: Record<SeoIssue["status"], string> = { open: "待处理", fixed: "已处理", ignored: "已忽略" };
const statusTones: Record<SeoIssue["status"], "warn" | "ok" | "neutral"> = { open: "warn", fixed: "ok", ignored: "neutral" };
const initialIssueQuery: ListQuery<SeoIssueFilters> = { page: 1, pageSize: 50, filters: {} };
const initialPageQuery: ListQuery<SeoPageFilters> = { page: 1, pageSize: 50, filters: {} };
const initialLinkQuery: ListQuery = { page: 1, pageSize: 50, filters: {} };

function displayPath(url: string): string {
  try { const parsed = new URL(url); return parsed.pathname + parsed.search; }
  catch { return url; }
}

function gradeLabel(length: number, kind: "title" | "description", range: [number, number]): string {
  const grade = kind === "title" ? gradeTitleLength(length, range) : gradeDescriptionLength(length, range);
  return grade === "good" ? "最佳" : grade === "fair" ? "可接受" : "需修改";
}

function csvCell(value: string): string {
  return '"' + value.replaceAll('"', '""') + '"';
}

interface IssueActionHandlers {
  markFixed?: (issue: SeoIssue) => void;
  ignoreIssue?: (issue: SeoIssue) => void;
  ignoreRule?: (issue: SeoIssue) => void;
  restore?: (issue: SeoIssue) => void;
}

function IssueActionMenu({ issue, handlers }: { issue: SeoIssue; handlers: IssueActionHandlers }) {
  const label = issueLabels[issue.rule] ?? issue.rule;
  // 首次展开后保留触发器，关闭时 Radix 可以恢复键盘焦点。
  const [open, setOpen] = useState<boolean | null>(null);
  const menuItems = (issue.status === "open" ? [
    handlers.markFixed && { label: "标记已处理", action: handlers.markFixed },
    handlers.ignoreIssue && { label: "忽略此页面此问题", action: handlers.ignoreIssue },
    handlers.ignoreRule && { label: "忽略此类问题", action: handlers.ignoreRule },
  ] : [handlers.restore && { label: "恢复为待处理", action: handlers.restore }])
    .filter((item): item is { label: string; action: (issue: SeoIssue) => void } => Boolean(item));
  if (!menuItems.length) return null;

  const trigger = <Button variant="ghost" size="small" className="si-seo-row-action" aria-label={`问题操作：${label}`} title="问题操作"
    aria-haspopup="dialog" aria-expanded={open ?? false}
    onClick={(event) => { event.stopPropagation(); if (open === null) setOpen(true); }}>
    <MoreHorizontal size={16} aria-hidden="true" />
  </Button>;
  if (open === null) return trigger;
  return <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
    <PopoverPrimitive.Trigger asChild>{trigger}</PopoverPrimitive.Trigger>
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content className="si-seo-issue-menu" role="menu" aria-label={`问题操作：${label}`} align="end" sideOffset={4} onClick={(event) => event.stopPropagation()}>
        {menuItems.map(({ label: itemLabel, action }) => <button key={itemLabel} type="button" role="menuitem" onClick={() => { setOpen(false); action(issue); }}>{itemLabel}</button>)}
      </PopoverPrimitive.Content>
    </PopoverPrimitive.Portal>
  </PopoverPrimitive.Root>;
}

export function issueColumns(actions?: IssueActionHandlers, baseUrl?: string): ColumnDef<SeoIssue, unknown>[] {
  const columns: ColumnDef<SeoIssue, unknown>[] = [
    { id: "url", accessorKey: "url", header: "页面", meta: { width: 320, grow: 2, minWidth: 220, text: "single" }, enableHiding: false, cell: ({ row }) => <SeoUrlCell url={row.original.url} baseUrl={baseUrl}><code className="si-seo-url" title={row.original.url}>{displayPath(row.original.url)}</code></SeoUrlCell>, enableSorting: true },
    { id: "problem", accessorKey: "detail", header: "问题", meta: { width: 220, grow: 1, minWidth: 160, text: "clamp2" }, enableHiding: false, cell: ({ row }) => <span className="si-seo-issue-cell"><strong>{issueLabels[row.original.rule] ?? row.original.rule}</strong><span title={row.original.detail}>{row.original.detail}</span></span>, enableSorting: false },
    { id: "severity", accessorKey: "severity", header: "级别", meta: { width: 88, grow: 0, minWidth: 88, text: "single" }, cell: ({ row }) => <Chip tone={severityTones[row.original.severity]}>{severityLabels[row.original.severity]}</Chip>, enableSorting: true },
    { id: "status", accessorKey: "status", header: "状态", meta: { width: 88, grow: 0, minWidth: 88, text: "single" }, cell: ({ row }) => <Chip tone={statusTones[row.original.status]}>{statusLabels[row.original.status]}</Chip>, enableSorting: true },
    { id: "last_seen", accessorKey: "last_seen", header: "发现于", meta: { width: 140, grow: 0, minWidth: 140, text: "single" }, cell: ({ row }) => <code className="si-seo-date">{row.original.last_seen.slice(5)}</code>, enableSorting: true },
  ];
  if (actions && Object.values(actions).some(Boolean)) columns.push({
    id: "actions", header: "操作", meta: { width: 68, grow: 0, minWidth: 68, text: "single", sticky: "right" }, enableHiding: false,
    cell: ({ row }) => <IssueActionMenu issue={row.original} handlers={actions} />,
    enableSorting: false,
  });
  return columns;
}

export function pageColumns(titleRange: [number, number], descriptionRange: [number, number], baseUrl?: string): ColumnDef<SeoRecord, unknown>[] {
  return [
    { id: "url", accessorKey: "url", header: "URL", meta: { width: 300, grow: 2, minWidth: 220, text: "single" }, enableHiding: false, cell: ({ row }) => <SeoUrlCell url={row.original.url} baseUrl={baseUrl}><code className="si-seo-url">{displayPath(row.original.url)}</code></SeoUrlCell>, enableSorting: true },
    { id: "title", accessorKey: "title", header: "标题", meta: { width: 280, grow: 2, minWidth: 220, text: "single" }, enableHiding: false, cell: ({ row }) => <span className="si-seo-page-title">{row.original.title || "无 Title"}</span>, enableSorting: true },
    { id: "page_type", accessorKey: "page_type", header: "类型", meta: { width: 88, grow: 0, minWidth: 88, text: "single" }, cell: ({ row }) => <Chip tone="neutral">{pageTypeLabels[row.original.page_type]}</Chip>, enableSorting: true },
    { id: "title_length", accessorKey: "title_length", header: "Title 长度", meta: { width: 96, grow: 0, minWidth: 80, align: "end", text: "single" }, cell: ({ row }) => <span className="si-seo-length-cell">{row.original.title_length}<LengthBadge length={row.original.title_length} kind="title" range={titleRange} /></span>, enableSorting: true },
    { id: "description_length", accessorKey: "description_length", header: "Description 长度", meta: { width: 96, grow: 0, minWidth: 80, align: "end", text: "single" }, cell: ({ row }) => <span className="si-seo-length-cell">{row.original.description_length}<LengthBadge length={row.original.description_length} kind="description" range={descriptionRange} /></span>, enableSorting: true },
    { id: "google_indexed", accessorKey: "google_indexed", header: "收录", meta: { width: 88, grow: 0, minWidth: 88, text: "single" }, cell: ({ row }) => <Chip tone={row.original.google_indexed === true ? "ok" : row.original.google_indexed === false ? "danger" : "neutral"}>{row.original.google_indexed === true ? "已收录" : row.original.google_indexed === false ? "未收录" : "未检查"}</Chip>, enableSorting: true },
  ];
}

export function linkColumns(): ColumnDef<SeoLink, unknown>[] {
  return [
    { id: "from", accessorKey: "from", header: "来源页面", meta: { width: 320, grow: 2, minWidth: 220, text: "single" }, enableHiding: false, cell: ({ row }) => <code className="si-seo-url">{displayPath(row.original.from)}</code>, enableSorting: true },
    { id: "anchor", accessorKey: "anchor", header: "锚文本", meta: { width: 220, grow: 1, minWidth: 160, text: "clamp2" }, enableHiding: false, cell: ({ row }) => row.original.anchor || "（空锚文本）", enableSorting: true },
    { id: "to", accessorKey: "to", header: "目标页面", meta: { width: 320, grow: 2, minWidth: 220, text: "single" }, enableHiding: false, cell: ({ row }) => <span className="si-seo-link-target"><code>{displayPath(row.original.to)}</code>{row.original.nofollow && <Chip tone="warn">nofollow</Chip>}</span>, enableSorting: true },
    { id: "to_type", accessorKey: "to_type", header: "类型", meta: { width: 88, grow: 0, minWidth: 88, text: "single" }, cell: ({ row }) => <Chip tone="neutral">{pageTypeLabels[row.original.to_type === "page" ? "page" : row.original.to_type]}</Chip>, enableSorting: true },
  ];
}

function SeoDetail({
  page, titleRange, descriptionRange, onOpen, onCheckIndex,
}: {
  page: SeoRecord;
  titleRange: [number, number];
  descriptionRange: [number, number];
  onOpen: () => void;
  onCheckIndex: () => void;
}) {
  const schemaTypes = page.schema_types.length ? page.schema_types : [];
  return <div className="si-seo-detail">
    <div className="si-seo-detail-actions"><Button size="small" onClick={onOpen}><ExternalLink size={13} />打开页面</Button><Button size="small" onClick={onCheckIndex}><Globe2 size={13} />在 Google 搜索查看</Button></div>
    <DrawerSection title="收录与抓取"><DrawerKeyValueList items={[
      { label: "Google 收录", value: <><Chip tone={page.google_indexed === true ? "ok" : page.google_indexed === false ? "danger" : "neutral"}>{page.google_indexed === true ? "已收录" : page.google_indexed === false ? "未收录" : "未检查"}</Chip><InfoTooltip label="Google 收录说明" content="收录检查仅供参考，最终以 Search Console 中的数据为准。" /></> },
      { label: "可索引", value: <Chip tone={page.indexable ? "ok" : "warn"}>{page.indexable ? "是" : "否"}</Chip> },
      { label: "检查日期", value: page.index_checked_at || "未检查" },
      { label: "HTTP 状态", value: <>{page.status_code}{page.response_ms != null && " · " + page.response_ms + " ms"}</> },
      { label: "Sitemap", value: <Chip tone={page.in_sitemap ? "ok" : "neutral"}>{page.in_sitemap ? "是" : "否"}</Chip> },
      { label: "最近抓取", value: page.last_crawled },
    ]} /></DrawerSection>
    <DrawerSection title="页面元数据"><DrawerKeyValueList items={[
      { label: "Title", value: <><span className="si-seo-detail-length">{page.title || "—"}<LengthBadge length={page.title_length} kind="title" range={titleRange} /><small>{gradeLabel(page.title_length, "title", titleRange)}</small></span><InfoTooltip label="Title说明" content={`长度按当前规则的 ${titleRange[0]}–${titleRange[1]} 字分级，颜色表示是否落在建议范围内。`} /></> },
      { label: "Description", value: <><span className="si-seo-detail-length">{page.meta_description || "—"}<LengthBadge length={page.description_length} kind="description" range={descriptionRange} /><small>{gradeLabel(page.description_length, "description", descriptionRange)}</small></span><InfoTooltip label="Description说明" content={`长度按当前规则的 ${descriptionRange[0]}–${descriptionRange[1]} 字分级，颜色表示是否落在建议范围内。`} /></> },
      { label: "Keywords", value: page.meta_keywords || "—" },
      { label: "H1", value: <>{page.h1}{page.h1_count > 1 && <Chip tone="warn">{page.h1_count} 个</Chip>}</> },
      { label: "H2", value: page.h2?.join(" · ") || "—" },
      { label: "Canonical", value: <span>{page.canonical || "缺失"} <Chip tone={page.canonical_status === "self" ? "ok" : page.canonical_status === "other" ? "warn" : "danger"}>{page.canonical_status === "self" ? "自身" : page.canonical_status === "other" ? "其他页面" : "缺失"}</Chip></span> },
      { label: "Meta robots", value: page.robots_meta || "默认" },
      { label: "X-Robots-Tag", value: page.x_robots_tag || "—" },
      { label: "hreflang", value: page.hreflang?.length ? page.hreflang.map((item) => item.lang + " → " + displayPath(item.url)).join(" · ") : "无" },
      { label: "Open Graph", value: [page.og?.title, page.og?.description, page.og?.image].filter(Boolean).join(" · ") || "—" },
      { label: "Twitter Card", value: page.twitter_card || "—" },
    ]} /></DrawerSection>
    <DrawerSection title="结构化数据与内容"><DrawerKeyValueList items={[
      { label: "Schema", value: <span className="si-seo-schema-list">{schemaTypes.length ? schemaTypes.map((schema) => <span className="si-seo-schema-pill" key={schema}>{schema}</span>) : <span className="si-muted">未检测到 Schema</span>}</span> },
      ...(page.schema_errors?.length ? [{ label: "Schema 错误", value: page.schema_errors.join("；") }] : []),
      { label: "字数", value: page.word_count ?? "未统计" },
      { label: "图片 Alt", value: <>{page.images_missing_alt ?? 0} / {page.images_total ?? 0} 缺失</> },
      { label: "站内链接出 / 入", value: <>{page.links_internal_out ?? 0} / {page.links_internal_in ?? 0}</> },
      { label: "外链出站", value: page.links_external_out ?? 0 },
    ]} /></DrawerSection>
  </div>;
}

export function SeoPage() {
  const { id = "demo" } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const orphanOnly = searchParams.get("orphan") === "1";
  const [scenarioTab, setScenarioTab] = useState<ScenarioTab>("index");
  const [tableQuery, setTableQuery] = useState(() => queryFromUrl(searchParams));
  useEffect(() => { setTableQuery((current) => ({ ...current, ...queryFromUrl(searchParams) })); }, [searchParams]);
  const criteria = { search: tableQuery.search, filters: tableQuery.filters };
  const allPageRowsQuery = useQuery({ queryKey: ["seo", "pageRows", id, criteria, "all", orphanOnly],
    queryFn: () => listSeoRows(id, { ...criteria, page: 1, pageSize: 0, scope: "filtered" }, orphanOnly), enabled: Boolean(api.seo.listPageRows) });
  const initialRouteFilters = seoRouteFiltersFromSearchParams(searchParams);
  const queryClient = useQueryClient();
  const toast = useToast();
  const [view, setView] = useState<SeoView>(() => initialRouteFilters.view);
  const [issueQuery, setIssueQuery] = useState<ListQuery<SeoIssueFilters>>(() => ({ ...initialIssueQuery, filters: initialRouteFilters.issues, search: searchTextFromSearchParams(searchParams) || undefined }));
  const [pageQuery, setPageQuery] = useState<ListQuery<SeoPageFilters>>(() => ({ ...initialPageQuery, filters: initialRouteFilters.pages, search: searchTextFromSearchParams(searchParams) || undefined }));
  const [linkQuery, setLinkQuery] = useState<ListQuery>(() => ({ ...initialLinkQuery, search: searchTextFromSearchParams(searchParams) || undefined }));
  const [selectedUrl, setSelectedUrl] = useState<string | null>(null);
  const [selectedUnindexed, setSelectedUnindexed] = useState(false);
  const [selectedLink, setSelectedLink] = useState<SeoLink | null>(null);
  const [selectedIssues, setSelectedIssues] = useState<SeoIssue[]>([]);
  const [ruleSettingsOpen, setRuleSettingsOpen] = useState(false);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [runKind, setRunKind] = useState<"crawl" | "index-check" | null>(null);
  const [progressText, setProgressText] = useState("");
  const [progressPct, setProgressPct] = useState<number | null>(null);
  const projectQuery = useQuery({ queryKey: projectQueryKeys.detail(id), queryFn: () => api.projects.get(id) });
  const summaryQuery = useQuery({ queryKey: ["seo", "summary", id], queryFn: () => api.seo.summary(id) });
  const issuesQuery = useQuery({ enabled: !api.seo.listPageRows, queryKey: ["seo", "issues", id, issueQuery], queryFn: () => api.seo.listIssues(id, issueQuery), placeholderData: keepPreviousData });
  const pagesQuery = useQuery({ enabled: !api.seo.listPageRows, queryKey: ["seo", "pages", id, pageQuery], queryFn: () => api.seo.listPages(id, pageQuery), placeholderData: keepPreviousData });
  const linksQuery = useQuery({ enabled: !api.seo.listPageRows, queryKey: ["seo", "links", id, linkQuery], queryFn: () => api.seo.listLinks(id, linkQuery), placeholderData: keepPreviousData });
  const orphansQuery = useQuery({ enabled: !api.seo.listPageRows, queryKey: ["seo", "orphans", id], queryFn: () => api.seo.orphanPages(id) });
  const detailQuery = useQuery({ queryKey: ["seo", "page", id, selectedUrl], queryFn: () => api.seo.getPage(id, selectedUrl ?? ""), enabled: Boolean(selectedUrl) && !selectedUnindexed });
  const analyticsOverviewQuery = useQuery({ queryKey: ["overview", id], queryFn: () => api.overview.get(id), enabled: Boolean(selectedUrl) && !selectedUnindexed });
  const unindexedIssuesQuery = useQuery({ queryKey: ["seo", "issues", id, "unindexed", selectedUrl],
    queryFn: async () => (await api.seo.listIssues(id, { page: 1, pageSize: 0, search: selectedUrl! })).rows.filter((issue) => issue.url === selectedUrl),
    enabled: Boolean(selectedUrl && selectedUnindexed) });
  const getRuleSettings = api.seo.getRuleSettings;
  const ruleSettingsQuery = useQuery({
    queryKey: ["seo", "rule-settings", id],
    queryFn: () => getRuleSettings ? getRuleSettings(id) : Promise.reject(new Error("当前桌面版本暂不支持 SEO 规则设置。")),
    enabled: ruleSettingsOpen && Boolean(getRuleSettings),
  });
  const summary = summaryQuery.data;
  const project = projectQuery.data?.summary;
  const baseUrl = projectQuery.data?.config?.base_url;
  const titleRange = summary?.title_range ?? [30, 60];
  const descriptionRange = summary?.description_range ?? [120, 160];
  const issueList = issuesQuery.data;
  const pageList = pagesQuery.data;
  const linkList = linksQuery.data;
  const pageColumnDefs = useMemo(() => pageColumns(titleRange, descriptionRange, baseUrl), [titleRange, descriptionRange, baseUrl]);
  const linkColumnDefs = useMemo(linkColumns, []);
  const views = [
    { value: "issues" as const, label: "问题 " + (issueList?.total ?? 0) },
    { value: "pages" as const, label: "页面 " + (pageList?.total ?? 0) },
    { value: "links" as const, label: "内链" },
  ];
  const activeListQuery = view === "issues" ? issuesQuery : view === "pages" ? pagesQuery : linksQuery;
  const busy = Boolean(activeRunId || runKind);
  const ruleFilters = useMemo(() => {
    const counts = new Map<string, { rule: string; label: string; count: number }>();
    if (summary?.issue_counts?.length) {
      for (const item of summary.issue_counts) {
        const current = counts.get(item.rule);
        counts.set(item.rule, {
          rule: item.rule,
          label: item.label || issueLabels[item.rule] || item.rule,
          count: (current?.count ?? 0) + item.count,
        });
      }
    } else {
      for (const issue of issueList?.rows ?? []) {
        const current = counts.get(issue.rule);
        counts.set(issue.rule, {
          rule: issue.rule,
          label: issueLabels[issue.rule] ?? issue.rule,
          count: (current?.count ?? 0) + 1,
        });
      }
    }
    return [...counts.values()].sort((left, right) => right.count - left.count || left.label.localeCompare(right.label, "zh-CN"));
  }, [issueList?.rows, summary?.issue_counts]);
  const selectedRules = issueQuery.filters?.rules ?? [];
  const filteredIssueCount = api.seo.listPageRows ? allPageRowsQuery.data?.rows.reduce((count, row) => count + row.open_issue_targets.length, 0) ?? 0 : issueList?.total ?? 0;
  const setIssueStatus = api.seo.setIssueStatus;
  const setRuleIgnored = api.seo.setRuleIgnored;
  const canSelectIssues = Boolean(setIssueStatus && issueQuery.filters?.status === "open");
  const issueRows = issueList?.rows ?? [];
  const selectedIssueKeys = useMemo(() => new Set(selectedIssues.map(({ url, rule }) => `${url}:${rule}`)), [selectedIssues]);
  const issueSelectionColumn = useMemo<ColumnDef<SeoIssue, unknown> | null>(() => {
    if (!canSelectIssues) return null;
    return {
      id: "selection", header: () => <input type="checkbox" aria-label="选择当前页全部行" checked={issueRows.length > 0 && issueRows.every((issue) => selectedIssueKeys.has(`${issue.url}:${issue.rule}`))} onChange={(event) => {
        const checked = event.currentTarget.checked;
        setSelectedIssues((current) => {
          const next = new Map(current.map((issue) => [`${issue.url}:${issue.rule}`, issue]));
          for (const issue of issueRows) {
            const key = `${issue.url}:${issue.rule}`;
            if (checked) next.set(key, issue); else next.delete(key);
          }
          return [...next.values()];
        });
      }} />, enableSorting: false, enableHiding: false,
      meta: { width: 40, grow: 0, minWidth: 40, align: "center", text: "single", sticky: "left" },
      cell: ({ row }) => <input type="checkbox" aria-label={`选择第 ${row.index + 1} 行`} checked={selectedIssueKeys.has(`${row.original.url}:${row.original.rule}`)} onChange={(event) => {
        const issue = row.original;
        const checked = event.currentTarget.checked;
        setSelectedIssues((current) => checked
          ? current.some((item) => item.url === issue.url && item.rule === issue.rule) ? current : [...current, issue]
          : current.filter((item) => item.url !== issue.url || item.rule !== issue.rule));
      }} />,
    };
  }, [canSelectIssues, issueRows, selectedIssueKeys]);
  const selectionScope = JSON.stringify({ page: issueQuery.page, search: issueQuery.search, filters: issueQuery.filters, sort: issueQuery.sort });
  const writeSearchParams = (patch: SeoSearchParamPatch) => setSearchParams((current) => updateSeoSearchParams(current, patch), { replace: true });

  const refreshIssueData = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["seo", "summary", id] }),
      queryClient.invalidateQueries({ queryKey: ["seo", "issues", id] }),
      queryClient.invalidateQueries({ queryKey: ["seo", "pageRows", id] }),
      queryClient.invalidateQueries({ queryKey: ["seo", "pageBrief", id] }),
      queryClient.invalidateQueries({ queryKey: ["seo", "issueCandidates", id] }),
      queryClient.invalidateQueries({ queryKey: ["seo", "rule-settings", id] }),
      queryClient.invalidateQueries({ queryKey: ["overview", id] }),
    ]);
  }, [id, queryClient]);

  const updateIssueStatus = useCallback(async (
    targets: { url: string; rule: SeoIssue["rule"] }[],
    status: SeoIssue["status"],
    confirmation?: string,
  ) => {
    if (!setIssueStatus || (confirmation && !window.confirm(confirmation))) return;
    try {
      const result = await setIssueStatus(id, { targets, status });
      await refreshIssueData();
      toast.success(`已更新 ${result.updated} 条`);
      setSelectedIssues([]);
    } catch (cause) { toast.error(apiErrorMessage(cause, "SEO 问题更新失败。")); }
  }, [id, refreshIssueData, setIssueStatus, toast]);

  const ignoreIssueRule = useCallback(async (rule: SeoIssue["rule"], ignored: boolean) => {
    const label = issueLabels[rule] ?? rule;
    if (!setRuleIgnored || !window.confirm(`${ignored ? "忽略" : "恢复"}“${label}”规则？\n影响范围：全站同一规则。`)) return;
    try {
      const result = await setRuleIgnored(id, rule, ignored);
      await refreshIssueData();
      toast.success(`已更新 ${result.updated} 条`);
    } catch (cause) { toast.error(apiErrorMessage(cause, "SEO 规则设置失败。")); }
  }, [id, refreshIssueData, setRuleIgnored, toast]);

  const issueActionHandlers = useMemo<IssueActionHandlers>(() => ({
    ...(setIssueStatus ? {
      markFixed: (issue: SeoIssue) => void updateIssueStatus(
        [{ url: issue.url, rule: issue.rule }], "fixed",
        `将“${issueLabels[issue.rule] ?? issue.rule}”标记为已处理？\n影响范围：单条 SEO 问题（${displayPath(issue.url)}）。`,
      ),
      ignoreIssue: (issue: SeoIssue) => void updateIssueStatus(
        [{ url: issue.url, rule: issue.rule }], "ignored",
        `忽略此页面此问题？\n影响范围：此页面的这条 SEO 问题（${displayPath(issue.url)}）。`,
      ),
      restore: (issue: SeoIssue) => void updateIssueStatus(
        [{ url: issue.url, rule: issue.rule }], "open",
        `恢复“${issueLabels[issue.rule] ?? issue.rule}”问题？\n影响范围：单条 SEO 问题（${displayPath(issue.url)}）。`,
      ),
    } : {}),
    ...(setRuleIgnored ? { ignoreRule: (issue: SeoIssue) => void ignoreIssueRule(issue.rule, true) } : {}),
  }), [ignoreIssueRule, setIssueStatus, setRuleIgnored, updateIssueStatus]);
  const issueColumnDefs = useMemo(() => [...(issueSelectionColumn ? [issueSelectionColumn] : []), ...issueColumns(issueActionHandlers, baseUrl)], [issueActionHandlers, issueSelectionColumn, baseUrl]);

  useEffect(() => {
    const routeFilters = seoRouteFiltersFromSearchParams(searchParams);
    const search = searchTextFromSearchParams(searchParams) || undefined;
    setView(routeFilters.view);
    setIssueQuery({ ...initialIssueQuery, filters: routeFilters.issues, search });
    setPageQuery({ ...initialPageQuery, filters: routeFilters.pages, search });
    setLinkQuery({ ...initialLinkQuery, search });
  }, [id, searchParams]);

  useEffect(() => {
    setSelectedIssues([]);
  }, [selectionScope]);

  useEffect(() => {
    setSelectedUrl(null); setSelectedLink(null); setSelectedIssues([]);
  }, [id]);

  const setStatusFilter = (value: "all" | SeoIssue["status"]) => {
    const status = value === "all" ? undefined : value;
    setIssueQuery((current) => ({ ...current, page: 1, filters: { ...current.filters, status } }));
    writeSearchParams({ status: status ?? null });
  };

  const handleBulkResolve = async () => {
    if (!setIssueStatus) return;
    try {
      const targets = api.seo.listPageRows
        ? (await listSeoRows(id, { ...tableQuery, page: 1, pageSize: 0, scope: "filtered" }, orphanOnly)).rows.flatMap((row) => row.open_issue_targets)
        : (await api.seo.listIssues(id, { ...issueQuery, page: 1, pageSize: 0 })).rows.map(({ url, rule }) => ({ url, rule }));
      if (!targets.length || !window.confirm(`将当前筛选结果中的 ${targets.length} 条待处理 SEO 问题标记为已处理？\n影响范围：当前筛选命中的所有页面。`)) return;
      const updated = await setIssueStatus(id, {
        targets,
        status: "fixed",
      });
      await refreshIssueData();
      toast.success(`已更新 ${updated.updated} 条`);
    } catch (cause) { toast.error(apiErrorMessage(cause, "批量处理 SEO 问题失败。")); }
  };

  const handleSelectedIssues = async (status: "fixed" | "ignored") => {
    if (!setIssueStatus || selectedIssues.length === 0) return;
    const count = selectedIssues.length;
    const action = status === "fixed" ? "标记为已处理" : "忽略";
    if (!window.confirm(`将已选择的 ${count} 条 SEO 问题${action}？\n影响范围：所选问题。`)) return;
    try {
      const result = await setIssueStatus(id, {
        targets: selectedIssues.map(({ url, rule }) => ({ url, rule })),
        status,
      });
      await refreshIssueData();
      toast.success(`已更新 ${result.updated} 条`);
      setSelectedIssues([]);
    } catch (cause) { toast.error(apiErrorMessage(cause, "批量处理 SEO 问题失败。")); }
  };

  useEffect(() => {
    if (!activeRunId) return;
    const unsubscribeProgress = api.jobs.onProgress((progress: JobProgress) => {
      if (progress.runId !== activeRunId) return;
      setProgressText(progress.message); setProgressPct(progress.pct);
    });
    const unsubscribeFinished = api.jobs.onFinished((result: JobResult) => {
      if (result.runId !== activeRunId) return;
      setActiveRunId(null); setRunKind(null); setProgressPct(null); setProgressText("");
      if (result.status === "ok") toast.success(runKind === "index-check" ? "收录检查已完成。" : "SEO 页面已重新抓取。");
      else toast.error(result.summary);
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ["seo", "summary", id] }),
        queryClient.invalidateQueries({ queryKey: ["seo", "issues", id] }),
        queryClient.invalidateQueries({ queryKey: ["seo", "rule-settings", id] }),
        queryClient.invalidateQueries({ queryKey: ["seo", "pages", id] }),
        queryClient.invalidateQueries({ queryKey: ["seo", "pageRows", id] }),
        queryClient.invalidateQueries({ queryKey: ["seo", "links", id] }),
        queryClient.invalidateQueries({ queryKey: ["seo", "orphans", id] }),
      ]);
    });
    return () => { unsubscribeProgress(); unsubscribeFinished(); };
  }, [activeRunId, id, queryClient, runKind, toast]);

  const changeView = (next: SeoView) => {
    setView(next);
    writeSearchParams({ view: next === "issues" ? null : next });
  };
  const setSearch = (search: string) => {
    writeSearchParams({ q: search || null });
    if (view === "issues") setIssueQuery((current) => ({ ...current, page: 1, search: search || undefined }));
    else if (view === "pages") setPageQuery((current) => ({ ...current, page: 1, search: search || undefined }));
    else setLinkQuery((current) => ({ ...current, page: 1, search: search || undefined }));
  };
  const setSeverity = (value: Severity | "all") => {
    const severity = value === "all" ? undefined : value;
    setIssueQuery((current) => ({ ...current, page: 1, filters: { ...current.filters, severity } }));
    writeSearchParams({ severity: severity ?? null });
  };
  const toggleRule = (rule: string) => {
    const nextRules = selectedRules.includes(rule) ? selectedRules.filter((item) => item !== rule) : [...selectedRules, rule];
    setIssueQuery((current) => ({ ...current, page: 1, filters: { ...current.filters, rules: nextRules.length ? nextRules : undefined } }));
    writeSearchParams({ rule: nextRules });
  };
  const setRules = (rules: string[]) => {
    setIssueQuery((current) => ({ ...current, page: 1, filters: { ...current.filters, rules: rules.length ? rules : undefined } }));
    writeSearchParams({ rule: rules });
  };
  const clearIssueStatus = () => {
    setIssueQuery((current) => ({ ...current, page: 1, filters: { ...current.filters, status: undefined } }));
    writeSearchParams({ status: null });
  };
  const setPageType = (value: PageType | "all") => {
    const pageType = value === "all" ? undefined : value;
    setPageQuery((current) => ({ ...current, page: 1, filters: { ...current.filters, page_type: pageType } }));
    writeSearchParams({ page_type: pageType ?? null });
  };
  const setIndexed = (value: "all" | "yes" | "no" | "unchecked") => {
    const indexed = value === "all" ? undefined : value;
    setPageQuery((current) => ({ ...current, page: 1, filters: { ...current.filters, indexed } }));
    writeSearchParams({ indexed: indexed ?? null });
  };
  const selectedConditions: { label: string; onRemove: () => void }[] = view === "issues" ? [
    ...(issueQuery.filters?.severity ? [{ label: `严重级别 · ${severityLabels[issueQuery.filters.severity]}`, onRemove: () => setSeverity("all") }] : []),
    ...(issueQuery.filters?.status ? [{ label: `状态 · ${issueQuery.filters.status === "open" ? "待处理" : issueQuery.filters.status === "fixed" ? "已处理" : "已忽略"}`, onRemove: clearIssueStatus }] : []),
    ...selectedRules.map((rule) => ({ label: `问题类型 · ${issueLabels[rule] ?? rule}`, onRemove: () => toggleRule(rule) })),
  ] : view === "pages" ? [
    ...(pageQuery.filters?.page_type ? [{ label: `页面类型 · ${pageTypeLabels[pageQuery.filters.page_type]}`, onRemove: () => setPageType("all") }] : []),
    ...(pageQuery.filters?.indexed ? [{ label: `收录状态 · ${{ yes: "已收录", no: "未收录", unchecked: "未检查" }[pageQuery.filters.indexed]}`, onRemove: () => setIndexed("all") }] : []),
  ] : [];

  const openPage = async (url: string) => {
    try { await api.shell.openExternal(url); toast.success("已打开页面。"); }
    catch (cause) { toast.error(apiErrorMessage(cause, "无法打开页面。")); }
  };
  const checkSingleIndex = async (url: string) => {
    try { const searchUrl = await api.seo.googleSiteUrl(url); await api.shell.openExternal(searchUrl); toast.success("已打开 Google 搜索。"); }
    catch (cause) { toast.error(apiErrorMessage(cause, "无法打开 Google 搜索。")); }
  };
  const recrawl = async () => {
    if (!project || busy) return;
    setProgressText("正在启动 SEO 页面抓取…"); setRunKind("crawl");
    try { const run = await api.jobs.run({ projectPath: project.path, job: "weekly" }); setActiveRunId(run.runId); }
    catch (cause) { setRunKind(null); setProgressText(""); toast.error(apiErrorMessage(cause, "重新抓取启动失败。")); }
  };
  const checkIndex = async () => {
    if (busy) return;
    setProgressText("正在启动收录检查…"); setRunKind("index-check");
    try { const run = await api.seo.checkIndex(id); setActiveRunId(run.runId); }
    catch (cause) { setRunKind(null); setProgressText(""); toast.error(apiErrorMessage(cause, "收录检查启动失败。")); }
  };
  const exportIssues = async () => {
    try {
      if (api.seo.listPageRows) {
        const result = await listSeoRows(id, { ...tableQuery, page: 1, pageSize: 0, scope: "filtered" }, orphanOnly);
        const lines = [["页面", "标题", "抓取状态", "筛选命中待处理问题"].map(csvCell).join(","), ...result.rows.map((row) => [row.url, row.unindexed ? "" : row.title ?? "", row.unindexed ? "未抓取" : "已抓取", row.open_issue_targets.map((target) => issueLabels[target.rule] ?? target.rule).join("；")].map(csvCell).join(","))];
        const url = URL.createObjectURL(new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" }));
        const anchor = document.createElement("a"); anchor.href = url; anchor.download = id + "-seo-pages.csv"; anchor.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 0);
        toast.success("当前筛选页面已导出。");
        return;
      }
      const result = await api.seo.listIssues(id, { ...issueQuery, page: 1, pageSize: 0 });
      const lines = [["级别", "页面", "问题", "说明", "状态", "首次发现", "最近发现", "处理时间"].join(",")];
      result.rows.forEach((issue) => lines.push([
        severityLabels[issue.severity], issue.url, issueLabels[issue.rule] ?? issue.rule, issue.detail, statusLabels[issue.status], issue.first_seen, issue.last_seen, issue.handled_at ?? "",
      ].map(csvCell).join(",")));
      const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a"); anchor.href = url; anchor.download = id + "-seo-issues.csv"; anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
      toast.success("问题清单已导出。");
    } catch (cause) { toast.error(apiErrorMessage(cause, "问题清单导出失败。")); }
  };
  const showPageDetail = (url: string, link: SeoLink | null = null, unindexed = false) => { setScenarioTab("index"); setSelectedUrl(url); setSelectedLink(link); setSelectedUnindexed(unindexed); };

  if (projectQuery.isLoading) return <div className="si-page-loading" role="status">正在加载项目信息…</div>;
  if (projectQuery.isError || !project) return <ApiErrorNotice page label="项目 SEO 页面加载失败。" error={projectQuery.error} onRetry={() => void projectQuery.refetch()} />;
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

  return <PageFrame kind="project" scroll="table" header={<ProjectHeader
      project={project}
      activeTab="seo"
      hasTabPanel
      actions={<>
        <Button variant="primary" disabled={busy} icon={<Globe2 size={14} />} onClick={() => void checkIndex()}>{runKind === "index-check" ? "检查中…" : "一键检查收录"}</Button>
        <Button icon={<Settings2 size={14} />} onClick={() => setRuleSettingsOpen(true)}>规则设置</Button>
        <Button icon={<FileDown size={14} />} onClick={() => void exportIssues()}>导出</Button>
      </>}
      instructions={[
        { label: "SEO 修复规划", description: "交由 Agent 读取站点 SEO 问题与收录状态，输出分批修复方案。", onSelect: () => void copyPageInstruction(buildContentOpportunityInstruction(taskContext), "SEO 任务指令") },
        { label: "页面结果复核", description: "交由 Agent 针对所选页面或近期改动复核 Title、Meta、H1 与内链合规性。", onSelect: () => void copyPageInstruction(buildContentReviewInstruction(taskContext, selectedUrl ?? undefined), "SEO 结果复核指令") },
      ]}
      overflow={[
        { label: runKind === "crawl" ? "正在重新抓取…" : "重新抓取 SEO 数据", onSelect: () => void recrawl(), disabled: busy, icon: <RefreshCw size={14} /> },
        ...(setIssueStatus && (api.seo.listPageRows || issueQuery.filters?.status === "open") ? [{ label: `批量处理当前筛选结果（${filteredIssueCount} 条）`, onSelect: () => void handleBulkResolve(), disabled: busy || (Boolean(api.seo.listPageRows) && (allPageRowsQuery.isFetching || allPageRowsQuery.isError)) || filteredIssueCount === 0 }] : []),
      ]}
    />}>
    <div className={`si-page si-seo-page${api.seo.listPageRows ? " has-page-table" : ""}`}>
    <ProjectTabPanel projectId={project.id} tab="seo">
      {!api.seo.listPageRows && <>
        <div className="si-seo-kpis">{summaryQuery.isLoading ? <div className="si-query-loading" role="status">正在加载 SEO 概览…</div> : summaryQuery.isError || !summary ? <ApiErrorNotice label="SEO 概览加载失败。" error={summaryQuery.error} onRetry={() => void summaryQuery.refetch()} /> : summary.kpis.map((metric) => <KpiCard key={metric.key} metric={metric} />)}</div>
        {summary?.crawled_at && <p className="si-seo-data-date">SEO 抓取数据截至 {formatDateTime(summary.crawled_at)}</p>}
      </>}
      {progressText && <Notice className="si-seo-progress" tone="info">{progressText}{progressPct != null && ` · ${progressPct}%`}</Notice>}
      {api.seo.listPageRows ? <SeoPageTable query={tableQuery} setQuery={setTableQuery} id={id} summary={summary} baseUrl={baseUrl} onOpen={(url, unindexed) => showPageDetail(url, null, unindexed)} /> : <>
      <div className="si-seo-view-switch">
        <Segmented value={view} options={views} onChange={changeView} ariaLabel="SEO 视图" />
      </div>
      {activeListQuery.isLoading && !activeListQuery.data ? <div className="si-query-loading" role="status">正在加载{view === "issues" ? "问题清单" : view === "pages" ? "页面列表" : "内链列表"}…</div> : activeListQuery.isError && !activeListQuery.data ? <ApiErrorNotice label={`${view === "issues" ? "SEO 问题清单" : view === "pages" ? "SEO 页面列表" : "SEO 内链列表"}加载失败。`} error={activeListQuery.error} onRetry={() => void activeListQuery.refetch()} /> : <>
        {activeListQuery.isError && <ApiErrorNotice label="SEO 列表更新失败，仍显示上次结果。" error={activeListQuery.error} onRetry={() => void activeListQuery.refetch()} />}
        {view === "issues" && <DataTable
          tableId="seo.issues.v2" rows={issueRows} total={issueList?.total ?? 0} columns={issueColumnDefs}
          query={issueQuery} onQueryChange={setIssueQuery} onRowClick={(row) => showPageDetail(row.url)}
          getRowId={(row) => row.url + ":" + row.rule} height="fill" rowHeight={52}
          toolbar={selectedIssues.length > 0 ? <div className="si-seo-selection-toolbar"><span>已选择 {selectedIssues.length} 条待处理问题</span>
            <Button size="small" onClick={() => void handleSelectedIssues("fixed")}>标记已处理</Button>
            <Button size="small" onClick={() => void handleSelectedIssues("ignored")}>忽略所选</Button>
            <Button size="small" onClick={() => setSelectedIssues([])}>取消选择</Button>
          </div> : <div className="si-seo-table-toolbar"><SearchInput value={issueQuery.search ?? ""} onSearch={setSearch} label="搜索 SEO 数据" placeholder="搜索 URL 或标题" /><FilterBar className="si-seo-filterbar">
            <SeoSingleFilter label="严重级别" value={issueQuery.filters?.severity ?? "all"} options={severityOptions} onChange={setSeverity} />
            <SeoSingleFilter label="状态" value={issueQuery.filters?.status ?? "all"} options={[
              { value: "all", label: "全部状态" }, { value: "open", label: "待处理" }, { value: "fixed", label: "已处理" }, { value: "ignored", label: "已忽略" },
            ]} onChange={setStatusFilter} />
            <SeoMultiFilter label="问题类型" values={selectedRules} options={ruleFilters.map(({ rule, label, count }) => ({ value: rule, label, count }))} onChange={setRules} />
          </FilterBar><span className="si-seo-result-count">显示 {issueList?.rows.length ?? 0} / {issueList?.total ?? 0} 条</span></div>}
          emptyTitle={activeListQuery.isFetching ? "正在更新 SEO 问题…" : "没有待处理问题"} emptyDescription={activeListQuery.isFetching ? "" : "当前筛选条件下没有 SEO 问题。"}
        />}
        {view === "pages" && <DataTable tableId="seo.pages" rows={pageList?.rows ?? []} total={pageList?.total ?? 0} columns={pageColumnDefs} query={pageQuery} onQueryChange={setPageQuery} onRowClick={(row) => showPageDetail(row.url)} getRowId={(row) => row.url} height="fill" rowHeight={40} emptyTitle={activeListQuery.isFetching ? "正在更新 SEO 页面…" : "没有页面数据"} emptyDescription={activeListQuery.isFetching ? "" : "重新抓取后会显示页面详情。"} toolbar={<div className="si-seo-table-toolbar"><SearchInput value={pageQuery.search ?? ""} onSearch={setSearch} label="搜索 SEO 数据" placeholder="搜索 URL 或标题" /><FilterBar className="si-seo-filterbar"><SeoSingleFilter label="页面类型" value={pageQuery.filters?.page_type ?? "all"} options={pageTypes} onChange={setPageType} /><SeoSingleFilter label="收录状态" value={pageQuery.filters?.indexed ?? "all"} options={[{ value: "all", label: "全部" }, { value: "yes", label: "已收录" }, { value: "no", label: "未收录" }, { value: "unchecked", label: "未检查" }]} onChange={setIndexed} /></FilterBar><span className="si-seo-result-count">显示 {pageList?.rows.length ?? 0} / {pageList?.total ?? 0} 条</span></div>} />}
        {view === "links" && <DataTable tableId="seo.links" rows={linkList?.rows ?? []} total={linkList?.total ?? 0} columns={linkColumnDefs} query={linkQuery} onQueryChange={setLinkQuery} onRowClick={(row) => showPageDetail(row.to, row)} getRowId={(row) => row.from + ":" + row.to + ":" + row.anchor} height="fill" rowHeight={52} emptyTitle={activeListQuery.isFetching ? "正在更新 SEO 内链…" : "没有内链数据"} emptyDescription={activeListQuery.isFetching ? "" : "重新抓取后会检查站内链接。"} toolbar={<div className="si-seo-table-toolbar"><SearchInput value={linkQuery.search ?? ""} onSearch={setSearch} label="搜索 SEO 数据" placeholder="搜索 URL 或标题" /><span className="si-seo-result-count">显示 {linkList?.rows.length ?? 0} / {linkList?.total ?? 0} 条</span></div>} />}
      </>}
      {view === "links" && <details className="si-seo-orphans">
        <summary><AlertTriangle size={14} />孤立页面 {orphansQuery.data?.length ?? "—"} 个</summary>
        <div className="si-seo-orphans-list">
          {orphansQuery.isLoading ? <span role="status">正在加载孤立页面…</span> : orphansQuery.isError ? <ApiErrorNotice label="孤立页面加载失败。" error={orphansQuery.error} onRetry={() => void orphansQuery.refetch()} /> : orphansQuery.data?.length ? orphansQuery.data.map((url) => <button type="button" key={url} onClick={() => showPageDetail(url)}><code>{displayPath(url)}</code><span>查看详情</span></button>) : <span>没有孤立页面。</span>}
        </div>
      </details>}
      </>}
    </ProjectTabPanel>
    <Drawer open={Boolean(selectedUrl)} width="standard" description={selectedUrl}
      toolbar={!selectedUnindexed && <SeoScenarioToolbar tab={scenarioTab} setTab={setScenarioTab} />} onOpenChange={(open) => { if (!open) { setSelectedUrl(null); setSelectedLink(null); } }} title={(!selectedUnindexed && detailQuery.data?.title) || (selectedUrl ? displayPath(selectedUrl) : "页面详情")}>
      {selectedUnindexed && <DrawerSection title="未抓取页面的问题">
        <DrawerState loading={unindexedIssuesQuery.isLoading} error={unindexedIssuesQuery.isError ? unindexedIssuesQuery.error : null} onRetry={() => void unindexedIssuesQuery.refetch()} empty={unindexedIssuesQuery.isSuccess && !unindexedIssuesQuery.data.length} emptyTitle="该 URL 已没有问题记录">
          <DrawerList ariaLabel="未抓取 URL 问题" items={(unindexedIssuesQuery.data ?? []).map((issue) => ({ key: `${issue.url}:${issue.rule}`, primary: <>{issueLabels[issue.rule] ?? issue.rule} <Chip tone={statusTones[issue.status]}>{statusLabels[issue.status]}</Chip></>, secondary: issue.detail, trailing: <IssueActionMenu issue={issue} handlers={issueActionHandlers} /> }))} />
        </DrawerState>
      </DrawerSection>}
      {selectedUrl && !selectedUnindexed && <SeoScenarioSections tab={scenarioTab} key={selectedUrl} id={id} url={selectedUrl} issueActions={issueActionHandlers} onCheckIndex={() => void checkSingleIndex(selectedUrl)} overview={<>
        {selectedLink && <DrawerSection title="内链关系"><div className="si-seo-selected-link"><span>来源：{displayPath(selectedLink.from)}</span><span>锚文本：{selectedLink.anchor || "（空锚文本）"}</span><span>目标类型：{pageTypeLabels[selectedLink.to_type]}</span>{selectedLink.nofollow && <Chip tone="warn">nofollow</Chip>}</div></DrawerSection>}
        <DrawerState
          loading={detailQuery.isLoading}
          loadingLabel="正在加载页面详情…"
          error={detailQuery.isError ? detailQuery.error : null}
          errorLabel="页面详情加载失败。"
          onRetry={() => void detailQuery.refetch()}
          empty={!detailQuery.isLoading && !detailQuery.isError && !detailQuery.data}
          emptyTitle="暂无页面 SEO 数据"
          emptyDescription="没有找到该页面的 SEO 数据。"
        >
          {detailQuery.data && <>
            {detailQuery.data.page_type === "blog" && <CopyContentUpdateBriefButton projectId={id} url={detailQuery.data.url} fallbackTitle={detailQuery.data.title}
              analytics={analyticsOverviewQuery.data?.analytics} analyticsUnavailable={analyticsOverviewQuery.isError && !analyticsOverviewQuery.data}
              analyticsLoading={analyticsOverviewQuery.isLoading && !analyticsOverviewQuery.data} />}
            <SeoDetail
              page={detailQuery.data} titleRange={titleRange} descriptionRange={descriptionRange}
              onOpen={() => void openPage(detailQuery.data!.url)} onCheckIndex={() => void checkSingleIndex(detailQuery.data!.url)}
            />
            {analyticsOverviewQuery.data && <AnalyticsPageMetrics source="gsc"
              state={analyticsOverviewQuery.data.analytics?.gsc ?? { state: "missing" }} pageUrl={detailQuery.data.url} />}
            {analyticsOverviewQuery.isError && !analyticsOverviewQuery.data && <Notice tone="error" title="Search Console 页面数据读取失败"
              action={<Button size="small" onClick={() => void analyticsOverviewQuery.refetch()}>重试</Button>}>项目分析快照读取失败。</Notice>}
          </>}
        </DrawerState>
      </>} />}
    </Drawer>
    <Drawer
      open={ruleSettingsOpen}
      onOpenChange={setRuleSettingsOpen}
      title={
        <>
          <span>SEO 规则设置</span>
          <InfoTooltip content="查看待处理数量、调整全站规则或恢复单页检查。" label="SEO 规则设置说明" />
        </>
      }
    >
      {!getRuleSettings ? <Notice tone="warn" title="当前环境暂不支持规则设置">当前桌面版本尚未接入 seo.getRuleSettings，请更新后重试。</Notice>
        : <DrawerState
          loading={ruleSettingsQuery.isLoading}
          loadingLabel="正在加载 SEO 规则…"
          error={ruleSettingsQuery.isError ? ruleSettingsQuery.error : null}
          errorLabel="SEO 规则加载失败。"
          onRetry={() => void ruleSettingsQuery.refetch()}
          empty={!ruleSettingsQuery.isLoading && !ruleSettingsQuery.isError && !ruleSettingsQuery.data?.length}
          emptyTitle="没有 SEO 规则"
          emptyDescription="当前环境没有返回规则设置。"
        >
          {ruleSettingsQuery.data && ruleSettingsQuery.data.length > 0 && <DrawerList
            ariaLabel="SEO 规则列表"
            items={ruleSettingsQuery.data.map((setting) => ({
              key: setting.rule,
              primary: <div className="si-seo-rule-setting-heading"><div><strong>{setting.name}</strong><Chip tone={severityTones[setting.severity]}>{severityLabels[setting.severity]}</Chip></div><span>待处理 {setting.pending_count} 条</span></div>,
              secondary: <>
                <div>{setting.description}</div>
                {setting.ignored_urls.length > 0 && <div className="si-seo-rule-setting-urls">
                  <strong>按页面忽略（{setting.ignored_urls.length}）</strong>
                  {setting.ignored_urls.map(url => <div key={url}>
                    <span>{url}</span>
                    {setIssueStatus && <Button size="small" onClick={() => void updateIssueStatus(
                      [{ url, rule: setting.rule }], "open",
                    )}>恢复检查（取消单页忽略）</Button>}
                  </div>)}
                </div>}
              </>,
              trailing: setRuleIgnored ? <Button size="small" variant={setting.ignored ? "quiet" : "secondary"} onClick={() => void ignoreIssueRule(setting.rule, !setting.ignored)}>{setting.ignored ? "恢复此规则" : "忽略此规则"}</Button> : undefined,
            }))}
          />}
        </DrawerState>}
    </Drawer>
    </div>
  </PageFrame>;
}
import "./seo/page.css";
