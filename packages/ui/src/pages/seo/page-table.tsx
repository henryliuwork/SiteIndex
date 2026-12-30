import { useCallback, useEffect, useMemo, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { useSearchParams } from "react-router-dom";
import { SEO_RULE_LABELS } from "@siteindex/shared";
import type { PageType, SeoPageTableFilters, SeoPageTableQuery, SeoPageTableRow, SeoSummary, Severity } from "@siteindex/shared";
import { api, apiErrorMessage } from "../../api";
import { ApiErrorNotice, Button, Chip, DataTable, Drawer, DrawerFooter, DrawerSection, DrawerState, FilterBar, InfoTooltip, SearchInput, Select, SummaryLine, TableToolbar, formatDateTime, useToast } from "../../components";
import { sortRows } from "../../components/utils";
import { SeoFilterChip, SeoMultiFilter, SeoSingleFilter } from "./filters";
import { searchTextFromSearchParams, seoRouteFiltersFromSearchParams, updateSeoSearchParams } from "./query-params";
import { SeoUrlCell } from "./url-cell";

const pageTypes: { value: PageType | "all"; label: string }[] = [
  { value: "all", label: "全部" }, { value: "home", label: "首页" }, { value: "collection", label: "分类" },
  { value: "product", label: "产品" }, { value: "blog", label: "博客" }, { value: "page", label: "页面" }, { value: "other", label: "其他" },
];
const pageTypeLabels: Record<PageType, string> = { home: "首页", collection: "分类", product: "产品", blog: "博客", page: "页面", other: "其他" };
const severityLabels: Record<Severity, string> = { high: "高", mid: "中", low: "低" };
const ruleLabels: Record<string, string> = SEO_RULE_LABELS;
const indexOptions = [
  { value: "all", label: "全部" }, { value: "yes", label: "已收录" },
  { value: "no", label: "未收录" }, { value: "unchecked", label: "未检查" },
] as const;
const summaryFilters = new Set(["open", "new", "unindexed", "fixed"]);

function path(url: string) {
  try { const value = new URL(url); return value.pathname + value.search; }
  catch { return url; }
}

export function seoPageTableColumns(rows: readonly Pick<SeoPageTableRow, "links_internal_in" | "links_internal_out" | "last_issue_change_date">[] = [], baseUrl?: string): ColumnDef<SeoPageTableRow, unknown>[] {
  const linksInEmpty = rows.length > 0 && rows.every((row) => row.links_internal_in == null);
  const linksOutEmpty = rows.length > 0 && rows.every((row) => row.links_internal_out == null);
  const issueDateEmpty = rows.length > 0 && rows.every((row) => row.last_issue_change_date == null);
  return [
    { id: "url", accessorKey: "url", header: "URL", meta: { width: 130, grow: 2, minWidth: 130, text: "single" }, enableHiding: false, cell: ({ row }) =>
      <SeoUrlCell url={row.original.url} baseUrl={baseUrl}><code className="si-seo-url" title={row.original.url}>{path(row.original.url)}</code></SeoUrlCell>, enableSorting: true },
    { id: "title", accessorKey: "title", header: "标题", meta: { width: 150, grow: 2, minWidth: 150, text: "single" }, enableHiding: false, cell: ({ row }) =>
      <span className="si-seo-page-title">{row.original.unindexed ? <Chip tone="neutral">未抓取</Chip> : row.original.title || "无 Title"}</span>, enableSorting: true },
    { id: "page_type", accessorKey: "page_type", header: "类型", meta: { width: 80, grow: 0, minWidth: 80, text: "single" }, cell: ({ row }) => pageTypeLabels[row.original.page_type], enableSorting: true },
    { id: "google_indexed", accessorKey: "google_indexed", header: "收录", meta: { width: 88, grow: 0, minWidth: 88, text: "single" }, cell: ({ row }) =>
      <Chip tone={row.original.google_indexed === true ? "ok" : row.original.google_indexed === false ? "danger" : "neutral"}>{row.original.google_indexed === true ? "已收录" : row.original.google_indexed === false ? "未收录" : "未检查"}</Chip>, enableSorting: true },
    { id: "open_high", accessorFn: (row) => row.open_issue_counts.high, header: "待处理问题", meta: { width: 152, grow: 0, minWidth: 152, align: "end", text: "single" }, cell: ({ row }) => {
      const counts = row.original.open_issue_counts;
      return counts.high + counts.mid + counts.low ? <span className="si-seo-counts">高 {counts.high} · 中 {counts.mid} · 低 {counts.low}</span> : "—";
    }, enableSorting: true },
    { id: "links_internal_in", accessorKey: "links_internal_in", header: "入链", meta: { width: 64, grow: 0, minWidth: 64, align: "end", text: "single", ...(linksInEmpty ? { allEmpty: true } : {}) }, cell: ({ row }) => <span className="si-seo-number">{row.original.links_internal_in ?? "—"}</span>, enableSorting: true },
    { id: "links_internal_out", accessorKey: "links_internal_out", header: "出链", meta: { width: 64, grow: 0, minWidth: 64, align: "end", text: "single", ...(linksOutEmpty ? { allEmpty: true } : {}) }, cell: ({ row }) => <span className="si-seo-number">{row.original.links_internal_out ?? "—"}</span>, enableSorting: true },
    { id: "last_issue_change_date", accessorKey: "last_issue_change_date", header: "最近问题变化", meta: { width: 120, grow: 0, minWidth: 120, text: "single", ...(issueDateEmpty ? { allEmpty: true } : {}) }, cell: ({ row }) => <code className="si-seo-date">{row.original.last_issue_change_date?.slice(5) ?? "—"}</code>, enableSorting: true },
  ];
}

// 接口没有入链数筛选项。保留服务端排序，在分页前按当前入链数筛选。
export async function listSeoRows(id: string, query: SeoPageTableQuery, orphanOnly: boolean) {
  if (!orphanOnly) return api.seo.listPageRows!(id, query);
  const result = await api.seo.listPageRows!(id, { ...query, page: 1, pageSize: 0 });
  const matches = result.rows.filter(row => !row.unindexed && row.indexable && row.links_internal_in === 0);
  const start = (query.page - 1) * query.pageSize;
  return { ...result, rows: query.pageSize ? matches.slice(start, start + query.pageSize) : matches, total: matches.length };
}

export function queryFromUrl(params: URLSearchParams): SeoPageTableQuery {
  const route = seoRouteFiltersFromSearchParams(params);
  const summary = params.get("summary");
  return { page: 1, pageSize: 50, scope: "filtered", search: searchTextFromSearchParams(params) || undefined,
    filters: { ...route.issues, ...route.pages,
      ...(summary && summaryFilters.has(summary) ? { summary: summary as NonNullable<SeoPageTableFilters["summary"]> } : {}) } };
}

export function SeoPageTable({ id, summary, onOpen, baseUrl, query, setQuery }: { id: string; summary?: SeoSummary; onOpen: (url: string, unindexed?: boolean) => void; baseUrl?: string; query: SeoPageTableQuery; setQuery: React.Dispatch<React.SetStateAction<SeoPageTableQuery>> }) {
  const [params, setSearchParams] = useSearchParams();
  const orphanOnly = params.get("orphan") === "1";
  const queryClient = useQueryClient();
  const toast = useToast();
  const [selectedPages, setSelectedPages] = useState<SeoPageTableRow[]>([]);
  const [updating, setUpdating] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [scope, setScope] = useState<"filtered" | "page_all">("filtered");
  const targetQuery = useQuery({ queryKey: ["seo", "pageRows", id, query, "selection", scope, orphanOnly],
    queryFn: () => listSeoRows(id, { ...query, scope, page: 1, pageSize: 0 }, orphanOnly), enabled: confirmOpen });
  useEffect(() => { setSelectedPages([]); }, [query, orphanOnly]);
  const pageRows = useQuery({ queryKey: ["seo", "pageRows", id, query, orphanOnly], queryFn: () => listSeoRows(id, query, orphanOnly), placeholderData: keepPreviousData });
  const visibleRows = useMemo(() => {
    const rows = pageRows.data?.rows ?? [];
    if (!pageRows.isPlaceholderData || !query.sort) return rows;
    return sortRows(rows, query.sort, (page, field) =>
      field === "open_high" ? page.open_issue_counts.high : page[field as keyof SeoPageTableRow]);
  }, [pageRows.data?.rows, pageRows.isPlaceholderData, query.sort]);
  const selectedPageUrls = useMemo(() => new Set(selectedPages.map((page) => page.url)), [selectedPages]);
  const selectionColumn = useMemo<ColumnDef<SeoPageTableRow, unknown> | null>(() => {
    if (!api.seo.setIssueStatus) return null;
    return {
      id: "selection", header: () => <input type="checkbox" aria-label="选择当前页全部行" checked={visibleRows.length > 0 && visibleRows.every((page) => selectedPageUrls.has(page.url))} onChange={(event) => {
        const checked = event.currentTarget.checked;
        setSelectedPages((current) => {
          const next = new Map(current.map((page) => [page.url, page]));
          for (const page of visibleRows) {
            if (checked) next.set(page.url, page); else next.delete(page.url);
          }
          return [...next.values()];
        });
      }} />, enableSorting: false, enableHiding: false,
      meta: { width: 40, grow: 0, minWidth: 40, align: "center", text: "single", sticky: "left" },
      cell: ({ row }) => <input type="checkbox" aria-label={`选择第 ${row.index + 1} 行`} checked={selectedPageUrls.has(row.original.url)} onChange={(event) => {
        const page = row.original;
        const checked = event.currentTarget.checked;
        setSelectedPages((current) => checked
          ? current.some((item) => item.url === page.url) ? current : [...current, page]
          : current.filter((item) => item.url !== page.url));
      }} />,
    };
  }, [selectedPageUrls, visibleRows]);
  const defs = useMemo(() => [...(selectionColumn ? [selectionColumn] : []), ...seoPageTableColumns(visibleRows, baseUrl)], [selectionColumn, visibleRows, baseUrl]);
  const filters = query.filters ?? {};
  const write = useCallback((patch: Record<string, string | string[] | null>) =>
    setSearchParams((current) => updateSeoSearchParams(current, patch), { replace: true }), [setSearchParams]);
  const setFilter = useCallback((key: keyof SeoPageTableFilters, value: string | string[] | undefined, urlKey: string = key) => {
    setQuery((current) => ({ ...current, page: 1, filters: { ...current.filters, [key]: value } }));
    write({ [urlKey]: value == null ? null : value });
  }, [setQuery, write]);
  const selectedRules = filters.rules ?? [];
  const targets = (targetQuery.data?.rows ?? []).filter((page) => selectedPageUrls.has(page.url)).flatMap((page) => page.open_issue_targets);
  const selectedTargetCount = selectedPages.flatMap((page) => page.open_issue_targets).length;
  const pageSummary = pageRows.data?.summary;
  const summaryItems = useMemo(() => pageSummary ? ([
    { id: "open", label: "待处理问题页", value: pageSummary.open_pages },
    { id: "new", label: "本次新增", value: pageSummary.new_pages },
    { id: "unindexed", label: "未收录", value: pageSummary.unindexed_pages },
    { id: "fixed", label: "已修复", value: pageSummary.fixed_pages },
  ] as const).map((item) => ({ ...item, active: filters.summary === item.id,
    onToggle: () => setFilter("summary", filters.summary === item.id ? undefined : item.id) })) : [], [pageSummary, filters.summary, setFilter]);
  const compactSummaryOptions = pageSummary ? [
    { value: "all", label: "全部" },
    ...summaryItems.map(({ id: value, label, value: count }) => ({ value, label, count })),
  ] : [];
  const ruleOptions = (summary?.issue_counts ?? []).map((item) => ({ value: item.rule, label: item.label || ruleLabels[item.rule] || item.rule, count: item.count }));
  const selected = [
    ...(orphanOnly ? [{ label: "孤立页面", remove: () => write({ orphan: null }) }] : []),
    ...(filters.severity ? [{ label: `严重级别 · ${severityLabels[filters.severity]}`, remove: () => setFilter("severity", undefined) }] : []),
    ...(filters.status ? [{ label: `状态 · ${{ open: "待处理", fixed: "已处理", ignored: "已忽略" }[filters.status]}`, remove: () => setFilter("status", undefined) }] : []),
    ...selectedRules.map((rule) => ({ label: `问题类型 · ${ruleLabels[rule] ?? rule}`, remove: () => setFilter("rules", selectedRules.filter((item) => item !== rule), "rule") })),
    ...(filters.page_type ? [{ label: `页面类型 · ${pageTypeLabels[filters.page_type]}`, remove: () => setFilter("page_type", undefined) }] : []),
    ...(filters.indexed ? [{ label: `收录 · ${indexOptions.find((item) => item.value === filters.indexed)?.label}`, remove: () => setFilter("indexed", undefined) }] : []),
  ];
  const markSelected = async () => {
    if (!api.seo.setIssueStatus || !targets.length || updating) return;
    setUpdating(true);
    try {
      const result = await api.seo.setIssueStatus(id, { targets, status: "fixed" });
      await Promise.all(["pageRows", "summary", "issues", "pageBrief", "issueCandidates", "rule-settings"]
        .map((key) => queryClient.invalidateQueries({ queryKey: ["seo", key, id] })));
      await queryClient.invalidateQueries({ queryKey: ["overview", id] });
      toast.success(`已更新 ${result.updated} 条`);
      setSelectedPages([]);
      setConfirmOpen(false);
    } catch (cause) { toast.error(apiErrorMessage(cause, "批量处理 SEO 问题失败。")); }
    finally { setUpdating(false); }
  };

  const clearAllFilters = () => {
    setQuery((current) => ({ ...current, page: 1, filters: {} }));
    write({ orphan: null, summary: null, severity: null, status: null, rule: null, page_type: null, indexed: null });
  };

  return <>
    {pageSummary && <div className="si-seo-top-row">
      <SummaryLine items={summaryItems} ariaLabel="SEO 摘要"
        timeNote={summary?.crawled_at ? `SEO 抓取于 ${formatDateTime(summary.crawled_at)}` : undefined} />
    </div>}
    {pageRows.isLoading && !pageRows.data ? <div className="si-query-loading" role="status">正在加载 SEO 页面…</div>
      : pageRows.isError && !pageRows.data ? <ApiErrorNotice label="SEO 页面列表加载失败。" error={pageRows.error} onRetry={() => void pageRows.refetch()} />
        : <>
          {pageRows.isError && <ApiErrorNotice label="SEO 页面更新失败，仍显示上次结果。" error={pageRows.error} onRetry={() => void pageRows.refetch()} />}
          <DataTable tableId="seo.pageRows" rows={visibleRows} total={pageRows.data?.total ?? 0} columns={defs}
          query={query} onQueryChange={(next) => setQuery({ ...next, scope: "filtered" } as SeoPageTableQuery)} getRowId={(row) => row.url} onRowClick={(row) => onOpen(row.url, row.unindexed)} height="fill" rowHeight={40}
          emptyTitle={pageRows.isFetching ? "正在更新 SEO 页面…" : "没有匹配的页面"} emptyDescription={pageRows.isFetching ? "" : "调整筛选条件，或重新抓取 SEO 数据。"}
          toolbar={selectedPages.length ? <div className="si-seo-selection-toolbar"><span>已选 {selectedPages.length} 页 · 筛选命中问题 {selectedTargetCount} 条</span>
            <Button size="small" disabled={updating} onClick={() => { setScope("filtered"); setConfirmOpen(true); }}>标记所选页面的待处理问题</Button>
            <Button size="small" onClick={() => setSelectedPages([])}>取消选择</Button>
          </div> : <TableToolbar className="si-seo-table-toolbar"
            left={<>
              <SearchInput value={query.search ?? ""} onSearch={(value) => { setQuery((current) => ({ ...current, page: 1, search: value || undefined })); write({ q: value || null }); }} label="搜索 SEO 页面" placeholder="搜索 URL、标题或问题" />
              <FilterBar className="si-seo-filterbar">
                <Button aria-pressed={orphanOnly} variant={orphanOnly ? "primary" : "secondary"} onClick={() => write({ orphan: orphanOnly ? null : "1" })}>孤立页面（入链 0）</Button>
                {compactSummaryOptions.length > 0 && <div className="si-seo-compact-summary-filter">
                  <SeoSingleFilter label="SEO 摘要" value={filters.summary ?? "all"} options={compactSummaryOptions}
                    onChange={(value) => setFilter("summary", value === "all" ? undefined : value)} />
                </div>}
                <SeoSingleFilter label="页面类型" value={filters.page_type ?? "all"} options={pageTypes} onChange={(value) => setFilter("page_type", value === "all" ? undefined : value)} />
                <SeoSingleFilter label="收录状态" value={filters.indexed ?? "all"} options={[...indexOptions]} onChange={(value) => setFilter("indexed", value === "all" ? undefined : value)} />
                <SeoSingleFilter label="严重级别" value={filters.severity ?? "all"} options={[{ value: "all", label: "全部" }, ...(["high", "mid", "low"] as const).map((value) => ({ value, label: severityLabels[value] }))]} onChange={(value) => setFilter("severity", value === "all" ? undefined : value)} />
                <SeoSingleFilter label="问题状态" value={filters.status ?? "all"} options={[{ value: "all", label: "全部" }, { value: "open", label: "待处理" }, { value: "fixed", label: "已处理" }, { value: "ignored", label: "已忽略" }]} onChange={(value) => setFilter("status", value === "all" ? undefined : value)} />
                <SeoMultiFilter label="问题类型" values={selectedRules} options={ruleOptions} onChange={(values) => setFilter("rules", values, "rule")} />
                {selected.length > 0 && <Button size="small" variant="quiet" onClick={clearAllFilters}>清除筛选 ({selected.length})</Button>}
              </FilterBar>
            </>}
            right={<>
              <span className="si-table-result-count">显示 {pageRows.data?.rows.length ?? 0} / {pageRows.data?.total ?? 0} 页</span>
              {summary?.crawled_at && <span className="si-seo-compact-data-note"><InfoTooltip label="SEO 数据来源时间" content={`SEO 抓取于 ${formatDateTime(summary.crawled_at)}`} /></span>}
            </>}
          />} />
        </>}
    <Drawer open={confirmOpen} onOpenChange={setConfirmOpen} title="确认批量处理" footer={<DrawerFooter><Button onClick={() => setConfirmOpen(false)}>取消</Button><Button variant="primary" disabled={updating || targetQuery.isFetching || targetQuery.isError || !targets.length} onClick={() => void markSelected()}>确认处理 {targets.length} 条</Button></DrawerFooter>}>
      <DrawerSection title="处理范围">
        <Select ariaLabel="批量处理范围" value={scope} options={[{ value: "filtered", label: "仅当前筛选命中的待处理问题" }, { value: "page_all", label: "该页全部待处理问题" }]} onValueChange={(value) => setScope(value as typeof scope)} />
        <DrawerState loading={targetQuery.isFetching} error={targetQuery.isError ? targetQuery.error : null} onRetry={() => void targetQuery.refetch()}>
          <p>将所选 {selectedPages.length} 个页面的 {targets.length} 条待处理问题标记为已处理。</p>
        </DrawerState>
      </DrawerSection>
    </Drawer>
  </>;
}
