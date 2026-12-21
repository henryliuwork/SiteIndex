import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import type { ListQuery, ProjectTodo, Severity, TodoManualState, TodoManualStatus, UpdateTodoManualInput } from "@siteindex/shared";
import { SEO_RULE_LABELS } from "@siteindex/shared";
import { api, apiErrorMessage } from "../../api";
import { ApiErrorNotice, Button, Chip, DataTable, EmptyState, FilterBar, Notice, SearchInput, Select, TableToolbar, formatDateTime, useToast } from "../../components";
import { sortRows } from "../../components/utils";
import { TodoDetailDrawer } from "../project-todos/todo-detail-drawer";

type SeoTodoFilters = { status?: "active" | "deferred" | TodoManualStatus };
const statusLabels: Record<TodoManualStatus, string> = { open: "待处理", in_progress: "处理中", pending_review: "待复核", done: "已完成", ignored: "已忽略" };
const statusTones: Record<TodoManualStatus, "warn" | "info" | "ok" | "neutral"> = { open: "warn", in_progress: "info", pending_review: "info", done: "ok", ignored: "neutral" };
const severityLabels: Record<Severity, string> = { high: "高", mid: "中", low: "低" };
const severityTones: Record<Severity, "danger" | "warn" | "neutral"> = { high: "danger", mid: "warn", low: "neutral" };

function seoRuleName(ruleId: string): string {
  if (ruleId.startsWith("seo.issue.")) {
    const key = ruleId.slice("seo.issue.".length) as keyof typeof SEO_RULE_LABELS;
    if (SEO_RULE_LABELS[key]) return `SEO：${SEO_RULE_LABELS[key]}`;
  }
  return ruleId;
}

export function SeoTodosPanel({ id }: { id: string }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [query, setQuery] = useState<ListQuery<SeoTodoFilters>>({ page: 1, pageSize: 50, filters: { status: "active" } });
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [draftStatus, setDraftStatus] = useState<TodoManualStatus>("open");
  const [draftNote, setDraftNote] = useState("");

  const hasListApi = typeof api.todos?.list === "function";
  const hasUpdateApi = typeof api.todos?.update === "function";
  const todosQuery = useQuery({
    queryKey: ["project-todos", id],
    queryFn: () => api.todos!.list(id),
    enabled: hasListApi,
  });

  const seoItems = useMemo(() => (todosQuery.data?.items ?? []).filter((item) => item.finding.rule_id.startsWith("seo.")), [todosQuery.data]);
  const filtered = useMemo(() => {
    const search = query.search?.trim().toLowerCase() ?? "";
    const statusFilter = query.filters?.status ?? "active";
    return seoItems.filter((item) => {
      const statusOk = statusFilter === "active"
        ? !item.state.deferred_until && (item.state.status === "open" || item.state.status === "in_progress" || item.state.status === "pending_review")
        : statusFilter === "deferred"
          ? Boolean(item.state.deferred_until)
          : !item.state.deferred_until && item.state.status === statusFilter;
      if (!statusOk) return false;
      if (!search) return true;
      return [item.finding.title, item.finding.detail ?? "", seoRuleName(item.finding.rule_id), item.state.note ?? ""].join(" ").toLowerCase().includes(search);
    });
  }, [seoItems, query]);

  const pageStart = (query.page - 1) * query.pageSize;
  const sorted = useMemo(() => sortRows(filtered, query.sort, (item, field) => {
    switch (field) {
      case "finding": return item.finding.title;
      case "rule": return seoRuleName(item.finding.rule_id);
      case "status": return item.state.status;
      case "severity": return item.finding.severity;
      case "last_seen": return item.finding.last_seen_at;
      default: return undefined;
    }
  }), [filtered, query.sort]);
  const rows = query.pageSize === 0 ? sorted : sorted.slice(pageStart, pageStart + query.pageSize);
  const selectedTodo = useMemo(() => seoItems.find((item) => item.finding.dedupe_key === selectedKey) ?? null, [seoItems, selectedKey]);

  const updateMutation = useMutation({
    mutationFn: (input: UpdateTodoManualInput) => api.todos!.update!(id, input),
    onSuccess: (nextState: TodoManualState) => {
      setDraftStatus(nextState.status);
      setDraftNote(nextState.note ?? "");
      void queryClient.invalidateQueries({ queryKey: ["project-todos", id] });
      toast.success("SEO 待办状态已更新。");
    },
    onError: (error) => toast.error(apiErrorMessage(error, "更新 SEO 待办失败。")),
  });

  const openTodo = (item: ProjectTodo) => {
    setSelectedKey(item.finding.dedupe_key);
    setDraftStatus(item.state.status);
    setDraftNote(item.state.note ?? "");
  };

  const columns = useMemo<ColumnDef<ProjectTodo, unknown>[]>(() => [
    {
      id: "finding",
      header: "SEO 待办",
      accessorFn: (item) => item.finding.title,
      cell: ({ row }) => <div className="si-seo-issue-cell">
        <strong>{row.original.finding.title}</strong>
        {row.original.finding.detail && <span>{row.original.finding.detail}</span>}
      </div>,
      meta: { width: 340, grow: 2, minWidth: 240, text: "clamp2" },
    },
    {
      id: "rule",
      header: "规则来源",
      accessorFn: (item) => seoRuleName(item.finding.rule_id),
      cell: ({ row }) => <span>{seoRuleName(row.original.finding.rule_id)}</span>,
      meta: { width: 180, grow: 1, minWidth: 140 },
    },
    {
      id: "status",
      header: "状态",
      accessorFn: (item) => item.state.status,
      cell: ({ row }) => <div className="si-seo-todo-status">
        <Chip tone={statusTones[row.original.state.status]}>{statusLabels[row.original.state.status]}</Chip>
        {row.original.state.deferred_until && <span>暂缓至 {row.original.state.deferred_until}</span>}
      </div>,
      meta: { width: 110, grow: 0, minWidth: 100 },
    },
    {
      id: "severity",
      header: "级别",
      accessorFn: (item) => item.finding.severity ?? "",
      cell: ({ row }) => row.original.finding.severity
        ? <Chip tone={severityTones[row.original.finding.severity]}>{severityLabels[row.original.finding.severity]}</Chip>
        : <span className="si-muted">—</span>,
      meta: { width: 90, grow: 0, minWidth: 80 },
    },
    {
      id: "last_seen",
      header: "最近发现",
      accessorFn: (item) => item.finding.last_seen_at,
      cell: ({ row }) => <span>{formatDateTime(row.original.finding.last_seen_at)}</span>,
      meta: { width: 150, grow: 0, minWidth: 140 },
    },
  ], []);

  if (!hasListApi) return <EmptyState title="当前环境尚未接入待办数据">升级桌面端后即可在此查看 SEO 待办。</EmptyState>;
  if (todosQuery.isLoading && !todosQuery.data) return <div className="si-query-loading" role="status">正在加载 SEO 待办…</div>;
  if (todosQuery.isError) return <ApiErrorNotice label="SEO 待办加载失败。" error={todosQuery.error} onRetry={() => void todosQuery.refetch()} />;
  if (todosQuery.data?.scan.status !== "complete") return <Notice tone="warn" title="SEO 待办数据不可用或不完整" action={<Button onClick={() => void todosQuery.refetch()}>重试</Button>}>{todosQuery.data?.scan.status === "failed" ? "扫描失败，无法确认待办结果。" : todosQuery.data?.scan.status === "partial" ? "扫描数据来源不完整，无法确认是否还有 SEO 问题。" : "尚未完成扫描，无法确认 SEO 待办。"}</Notice>;

  return <>
    <DataTable<ProjectTodo, SeoTodoFilters>
      tableId="seo.todos"
      scopeId={id}
      rows={rows}
      total={filtered.length}
      columns={columns}
      query={query}
      onQueryChange={(next) => setQuery((current) => ({ ...next, search: current.search, filters: current.filters }))}
      onRowClick={openTodo}
      getRowId={(item) => item.finding.dedupe_key}
      height="fill"
      rowHeight={56}
      emptyTitle="当前没有匹配的 SEO 待办"
      emptyDescription="调整筛选条件或完成 SEO 抓取后刷新。"
      toolbar={<TableToolbar className="si-seo-table-toolbar"
        left={<>
          <SearchInput label="搜索 SEO 待办" placeholder="搜索标题、规则或备注" value={query.search ?? ""} onSearch={(search) => setQuery((current) => ({ ...current, page: 1, search: search || undefined }))} />
          <FilterBar className="si-seo-filterbar">
            <Select
              ariaLabel="SEO 待办状态筛选"
              value={query.filters?.status ?? "active"}
              options={[
                { value: "active", label: "未完成" },
                { value: "deferred", label: "暂缓中" },
                { value: "open", label: "待处理" },
                { value: "pending_review", label: "待复核" },
                { value: "done", label: "已完成" },
                { value: "ignored", label: "已忽略" },
              ]}
              onValueChange={(value) => setQuery((current) => ({ ...current, page: 1, filters: { status: value as SeoTodoFilters["status"] } }))}
            />
          </FilterBar>
        </>}
        right={<span className="si-table-result-count">显示 {rows.length} / {filtered.length} 条</span>}
      />}
    />
    <TodoDetailDrawer
      todo={selectedTodo}
      selectedKey={selectedKey}
      onClose={() => setSelectedKey(null)}
      ruleName={selectedTodo ? seoRuleName(selectedTodo.finding.rule_id) : ""}
      draftStatus={draftStatus}
      onDraftStatusChange={setDraftStatus}
      draftNote={draftNote}
      onDraftNoteChange={setDraftNote}
      hasUpdateApi={hasUpdateApi}
      isUpdating={updateMutation.isPending}
      onSaveStatus={() => selectedTodo && updateMutation.mutate({ dedupe_key: selectedTodo.finding.dedupe_key, status: draftStatus })}
      onSaveNote={() => selectedTodo && updateMutation.mutate({ dedupe_key: selectedTodo.finding.dedupe_key, note: draftNote.trim() || null })}
      statusOptions={[
        { value: "open", label: "待处理" },
        { value: "pending_review", label: "待复核" },
        { value: "done", label: "已完成" },
        { value: "ignored", label: "已忽略" },
      ]}
      statusSelectAriaLabel="修改待办状态"
      noteTextareaAriaLabel="编辑 SEO 待办备注"
      showSources={false}
    />
  </>;
}
