import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { SEO_RULE_LABELS, type ListQuery, type ProjectTodo, type ProjectTodosResult, type SaveTodoRulesInput, type Severity, type TodoManualHistoryEntry, type TodoManualStatus, type TodoRuleConfigItem, type TodoRuleModule, type UpdateTodoManualInput } from "@siteindex/shared";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { AlertCircle, CalendarClock, CheckCircle2, ClipboardList, Clock3, FileSearch, MinusCircle, Plus, RotateCcw, Settings2, Trash2 } from "lucide-react";
import { ApiErrorNotice, Button, Chip, ConfirmDialog, DataTable, Drawer, DrawerFooter, DrawerSection, DrawerState, EmptyState, FilterBar, formatDateTime, InfoTooltip, Input, Notice, PageFrame, PageHeader, ProjectHeader, ProjectTabPanel, SearchInput, Select, SummaryLine, TableToolbar, useToast } from "../components";
import { TodoDetailDrawer, todoPathLabel } from "./project-todos/todo-detail-drawer";
import { buildDailyOperationsInstruction, buildTodoItemInstruction, buildWeeklyTasksInstruction } from "./project-todos/instructions";
import { api, apiErrorMessage } from "../api";
import { projectQueryKeys } from "../project-queries";
import { sortRows } from "../components/utils";
import "./project-todos/page.css";

type TodoQueryFilters = { status?: TodoManualStatus | "active" | "high" | "deferred"; module?: TodoRuleModule };
const summaryFilters = [
  ["active", "未完成"], ["high", "高优"], ["pending_review", "待复核"], ["done", "已完成"],
] as const;
type TodoDraft = { status: TodoManualStatus; note: string; deferredUntil: string; deferReason: string };
class DeferralSaveError extends Error {}
const initialQuery: ListQuery<TodoQueryFilters> = { page: 1, pageSize: 50, filters: {} };

const statusLabels: Record<TodoManualStatus, string> = {
  open: "待处理",
  in_progress: "进行中",
  pending_review: "待复核",
  done: "已完成",
  ignored: "已忽略",
};

const statusTones: Record<TodoManualStatus, "neutral" | "info" | "warn" | "ok"> = {
  open: "warn",
  in_progress: "info",
  pending_review: "warn",
  done: "ok",
  ignored: "neutral",
};

const severityLabels = { high: "高", mid: "中", low: "低" } as const;
const severityTones = { high: "danger", mid: "warn", low: "neutral" } as const;
const statusOrder: Record<TodoManualStatus, number> = { open: 0, in_progress: 1, pending_review: 2, done: 3, ignored: 4 };
const severityOrder = { high: 0, mid: 1, low: 2 } as const;

const moduleLabels: Record<TodoRuleModule, string> = {
  products: "产品与库存",
  seo: "SEO",
  blog: "博客管理",
  edm: "EDM",
  runs: "抓取任务",
  custom: "自定义",
};

const moduleOrder: readonly TodoRuleModule[] = ["products", "seo", "blog", "edm", "runs", "custom"];

const fallbackRuleNames: Record<string, string> = {
  "inventory.unknown_stock": "库存状态未知",
  "inventory.feed_anomaly": "Feed 缺席但页面仍有货",
  "inventory.sku_grouping_collision": "SKU 分组碰撞",
  "inventory.stock-mismatch": "库存状态与 Feed 不一致",
  "inventory.price-gap": "价格历史日期缺口",
  catalog_gap: "产品目录缺口",
  "edm.promotable_missing_usable_image": "可推广商品缺少可用图片",
  "sync.latest_run_failed": "同步任务失败",
  "sync.data_stale": "同步数据过期",
  "seo.title-review": "SEO：页面标题复核",
  "content.blog-schema": "博客：结构化数据核对",
};

function ruleDisplayName(ruleId: string, rulesById: ReadonlyMap<string, TodoRuleConfigItem>): string {
  const configured = rulesById.get(ruleId)?.name;
  if (configured) return configured;
  if (ruleId.startsWith("seo.issue.")) {
    const key = ruleId.slice("seo.issue.".length) as keyof typeof SEO_RULE_LABELS;
    if (SEO_RULE_LABELS[key]) return `SEO：${SEO_RULE_LABELS[key]}`;
  }
  return fallbackRuleNames[ruleId] ?? ruleId;
}

function ruleModule(ruleId: string, rulesById: ReadonlyMap<string, TodoRuleConfigItem>): TodoRuleModule {
  const configured = rulesById.get(ruleId)?.module;
  if (configured) return configured;
  if (ruleId.startsWith("seo.")) return "seo";
  if (ruleId.startsWith("inventory.") || ruleId === "catalog_gap") return "products";
  if (ruleId.startsWith("content.") || ruleId.startsWith("blog.")) return "blog";
  if (ruleId.startsWith("edm.")) return "edm";
  if (ruleId.startsWith("sync.") || ruleId.startsWith("runs.")) return "runs";
  return "custom";
}

function todoSortValue(item: ProjectTodo, field: string, rules: ReadonlyMap<string, TodoRuleConfigItem>): unknown {
  switch (field) {
    case "finding": return item.finding.title;
    case "rule": return ruleDisplayName(item.finding.rule_id, rules);
    case "status": return statusOrder[item.state.status];
    case "severity": return item.finding.severity ? severityOrder[item.finding.severity] : null;
    case "last_seen": return Date.parse(item.finding.last_seen_at);
    default: return undefined;
  }
}
function StatusChip({ status }: { status: TodoManualStatus }) {
  return <Chip tone={statusTones[status]}>{statusLabels[status]}</Chip>;
}

function scanSummary(status: ProjectTodosResult["scan"]["status"]) {
  if (status === "complete") return { tone: null, title: "", message: "" } as const;
  if (status === "partial") return { tone: "warn" as const, title: "检查结果不完整", message: "部分来源暂时不可用，未列出的待办仍需确认。" };
  if (status === "failed") return { tone: "error" as const, title: "规则检查失败", message: "已保留可用的待办记录，缺失项不能视为已完成。" };
  return { tone: "info" as const, title: "规则检查尚未运行", message: "当前没有可信的规则检查结果，不能据此判断项目没有待办。" };
}

function historyLabel(entry: TodoManualHistoryEntry): string {
  if (entry.action === "status_changed") {
    return `状态：${entry.from_status ? statusLabels[entry.from_status] : "首次记录"} → ${statusLabels[entry.to_status]}`;
  }
  if (entry.action === "note_changed") return entry.note === null ? "清除了备注" : `更新备注：${entry.note}`;
  if (entry.action === "rule_reopened") return `规则再次匹配：${statusLabels[entry.from_status]} → ${statusLabels[entry.to_status]}`;
  if (entry.action === "defer_changed") {
    return entry.to_deferred_until
      ? `暂缓至 ${entry.to_deferred_until}：${entry.to_defer_reason ?? "未提供原因"}`
      : `取消暂缓（原暂缓至 ${entry.from_deferred_until ?? "未设定日期"}）`;
  }
  return `到期复核：${statusLabels[entry.from_status]} → ${statusLabels[entry.to_status]}；暂缓至 ${entry.deferred_until}（${entry.defer_reason}）；检查于 ${formatDateTime(entry.evidence.observed_at)}；证据：${entry.evidence.sources.map((source) => `${todoPathLabel(source.path)}/${source.record_key} · ${formatDateTime(source.collected_at)}`).join("；")}`;
}

function historyIcon(entry: TodoManualHistoryEntry) {
  if (entry.action === "status_changed") return <CheckCircle2 size={16} aria-hidden="true" />;
  if (entry.action === "note_changed") return <ClipboardList size={16} aria-hidden="true" />;
  if (entry.action === "defer_changed") return entry.to_deferred_until ? <CalendarClock size={16} aria-hidden="true" /> : <RotateCcw size={16} aria-hidden="true" />;
  return <AlertCircle size={16} aria-hidden="true" />;
}

function matchesStatus(item: ProjectTodo, status: string) {
  if (!status) return true;
  if (item.state.deferred_until) return status === "deferred";
  if (status === "active" || status === "high") {
    return !["done", "ignored"].includes(item.state.status) && (status !== "high" || item.finding.severity === "high");
  }
  return item.state.status === status;
}

function filterFinding(item: ProjectTodo, search: string, status: string, moduleFilter: string, rulesById: ReadonlyMap<string, TodoRuleConfigItem>): boolean {
  if (!matchesStatus(item, status)) return false;
  if (moduleFilter && ruleModule(item.finding.rule_id, rulesById) !== moduleFilter) return false;
  if (!search) return true;
  const value = [
    item.finding.title,
    item.finding.detail,
    item.finding.rule_id,
    ruleDisplayName(item.finding.rule_id, rulesById),
    item.finding.subject.kind,
    item.finding.subject.key,
    item.finding.subject.label,
    item.state.note,
    item.state.deferred_until,
    item.state.defer_reason,
    ...item.finding.sources.flatMap((source) => [source.path, source.record_key]),
  ].filter(Boolean).join(" ").toLocaleLowerCase("zh-CN");
  return value.includes(search);
}

export function ProjectTodosPage() {
  const { id = "demo" } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [query, setQuery] = useState<ListQuery<TodoQueryFilters>>(() => ({ ...initialQuery,
    filters: { status: searchParams.get("status") === "active" ? "active" : undefined },
  }));
  const openedTodoKey = useRef<string | null>(null);
  const [selectedDedupeKey, setSelectedKey] = useState<string | null>(null);
  const [draft, setDraft] = useState<Partial<TodoDraft>>({});
  const [switchTarget, setSwitchTarget] = useState<string | null>(null);
  const [rulesDrawerOpen, setRulesDrawerOpen] = useState(false);
  const [rulesDraft, setRulesDraft] = useState<TodoRuleConfigItem[]>([]);
  const [newRuleName, setNewRuleName] = useState("");
  const [newRuleModule, setNewRuleModule] = useState<TodoRuleModule>("products");
  const [newRuleSeverity, setNewRuleSeverity] = useState<Severity>("mid");
  const [newRuleDescription, setNewRuleDescription] = useState("");
  const todosApi = api.todos;
  const hasListApi = typeof todosApi?.list === "function";
  const hasUpdateApi = typeof todosApi?.update === "function";
  const hasHistoryApi = typeof todosApi?.history === "function";
  const hasRulesApi = typeof todosApi?.listRules === "function" && typeof todosApi?.saveRules === "function";
  const queryClient = useQueryClient();
  const toast = useToast();
  const projectQuery = useQuery({ queryKey: projectQueryKeys.detail(id), queryFn: () => api.projects.get(id) });
  const todosQuery = useQuery({
    queryKey: ["project-todos", id],
    queryFn: () => todosApi!.list(id),
    enabled: hasListApi,
    placeholderData: (previous, query) => query?.queryKey[1] === id ? keepPreviousData(previous) : undefined,
    retry: false,
  });
  const rulesQuery = useQuery({
    queryKey: ["project-todo-rules", id],
    queryFn: () => todosApi!.listRules!(id),
    enabled: hasRulesApi,
    retry: false,
  });
  const rulesById = useMemo(() => new Map((rulesQuery.data ?? []).map((rule) => [rule.id, rule])), [rulesQuery.data]);
  const saveRulesMutation = useMutation({
    mutationFn: (input: SaveTodoRulesInput) => todosApi!.saveRules!(id, input),
    onSuccess: async (saved) => {
      queryClient.setQueryData(["project-todo-rules", id], saved);
      setRulesDraft(saved);
      await queryClient.invalidateQueries({ queryKey: ["project-todos", id], exact: true });
      setRulesDrawerOpen(false);
      toast.success("待办规则配置已保存。");
    },
    onError: (error) => {
      toast.error(apiErrorMessage(error, "保存规则配置失败，请重试。"));
    },
  });
  const openRulesDrawer = () => {
    setRulesDraft(rulesQuery.data ?? []);
    setRulesDrawerOpen(true);
  };
  const toggleRuleEnabled = (ruleId: string, enabled: boolean) => {
    setRulesDraft((current) => current.map((rule) => rule.id === ruleId ? { ...rule, enabled } : rule));
  };
  const removeCustomRule = (ruleId: string) => {
    setRulesDraft((current) => current.filter((rule) => rule.builtin || rule.id !== ruleId));
  };
  const addCustomRule = () => {
    const name = newRuleName.trim();
    if (!name) return;
    const slug = `custom.${Date.now().toString(36)}`;
    setRulesDraft((current) => [
      ...current,
      {
        id: slug,
        name,
        module: newRuleModule,
        description: newRuleDescription.trim() || undefined,
        severity: newRuleSeverity,
        builtin: false,
        enabled: true,
      },
    ]);
    setNewRuleName("");
    setNewRuleDescription("");
  };
  const saveRulesConfig = () => {
    if (!hasRulesApi || saveRulesMutation.isPending) return;
    const disabled_builtin_ids = rulesDraft.filter((rule) => rule.builtin && !rule.enabled).map((rule) => rule.id);
    const custom_rules = rulesDraft
      .filter((rule) => !rule.builtin)
      .map(({ builtin: _builtin, ...rest }) => rest);
    saveRulesMutation.mutate({ disabled_builtin_ids, custom_rules });
  };
  const selectedTodo = todosQuery.data?.items.find((item) => item.finding.dedupe_key === selectedDedupeKey) ?? null;
  const saved = selectedTodo?.state;
  const draftStatus = draft.status ?? saved?.status ?? "open";
  const draftNote = draft.note ?? saved?.note ?? "";
  const canDefer = draftStatus === "open" || draftStatus === "in_progress";
  const draftDeferredUntil = draft.deferredUntil ?? saved?.deferred_until ?? "";
  const draftDeferReason = draft.deferReason ?? saved?.defer_reason ?? "";
  const deferralChanged = canDefer && (draftDeferredUntil !== (saved?.deferred_until ?? "") || draftDeferReason !== (saved?.defer_reason ?? ""));
  const hasUnsavedChanges = saved ? draftStatus !== saved.status || draftNote !== (saved.note ?? "") || deferralChanged : false;
  const historyQuery = useQuery({
    queryKey: ["project-todo-history", id, selectedDedupeKey],
    queryFn: () => todosApi!.history(id, selectedDedupeKey!),
    enabled: Boolean(selectedDedupeKey && hasHistoryApi),
    retry: false,
  });
  const updateMutation = useMutation({
    mutationFn: async ({ first, deferral }: { first: UpdateTodoManualInput; deferral?: UpdateTodoManualInput }) => {
      // 接口要求暂缓与状态、备注分开写入。每次成功后同步缓存，失败时只需重试剩余修改。
      const write = async (input: UpdateTodoManualInput) => {
        const state = await todosApi!.update(id, input);
        queryClient.setQueryData<ProjectTodosResult>(["project-todos", id], (current) => current && ({
          ...current, items: current.items.map((item) => item.finding.dedupe_key === input.dedupe_key ? { ...item, state } : item),
        }));
      };
      await write(first);
      if (deferral) {
        try { await write(deferral); }
        catch (error) {
          setDraft(({ deferredUntil, deferReason }) => ({ deferredUntil, deferReason }));
          throw new DeferralSaveError("状态或备注已保存，暂缓未保存。" + apiErrorMessage(error, "请重试。"));
        }
      }
    },
    onSuccess: (_, { first }) => {
      if (first.deferred_until === null) {
        setDraft(({ status, note }) => ({ status, note }));
        toast.success("暂缓已取消。");
      } else {
        setDraft({});
        toast.success("待办修改已保存。");
      }
    },
    onError: (error) => toast.error(error instanceof DeferralSaveError ? error.message : apiErrorMessage(error, "待办修改保存失败，请重试。")),
    onSettled: async (_, __, { first }) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["project-todos", id], exact: true }),
        queryClient.invalidateQueries({ queryKey: ["project-todo-history", id, first.dedupe_key], exact: true }),
      ]);
    },
  });

  const allItems = todosQuery.data?.items ?? [];
  const search = (query.search ?? "").trim().toLocaleLowerCase("zh-CN");
  const statusFilter = query.filters?.status ?? "";
  const moduleFilter = query.filters?.module ?? "";
  const filteredItems = useMemo(
    () => allItems.filter((item) => filterFinding(item, search, statusFilter, moduleFilter, rulesById)),
    [allItems, search, statusFilter, moduleFilter, rulesById],
  );
  const sortedItems = useMemo(() => sortRows(filteredItems, query.sort, (item, field) => todoSortValue(item, field, rulesById)), [filteredItems, query.sort, rulesById]);
  const pageSize = query.pageSize > 0 ? query.pageSize : filteredItems.length;
  const pageOffset = Math.max(0, query.page - 1) * pageSize;
  const rows = sortedItems.slice(pageOffset, pageOffset + pageSize);
  const openTodo = (key: string | null) => {
    setSelectedKey(key);
    setDraft({});
  };
  const selectTodo = (item: ProjectTodo) => {
    const key = item.finding.dedupe_key;
    if (updateMutation.isPending || selectedDedupeKey === key) return;
    if (hasUnsavedChanges) setSwitchTarget(key);
    else openTodo(key);
  };
  useEffect(() => {
    const key = searchParams.get("todo");
    const subject = searchParams.get("subject");
    if (!key && !subject) { openedTodoKey.current = null; return; }
    const target = JSON.stringify([id, key, subject]);
    if (openedTodoKey.current === target || updateMutation.isPending) return;
    const item = todosQuery.data?.items.find(({ finding }) => key ? finding.dedupe_key === key : finding.subject.key === subject);
    if (!item) return;
    openedTodoKey.current = target;
    selectTodo(item);
  }, [id, searchParams, todosQuery.data, updateMutation.isPending]);

  const saveChanges = () => {
    if (!saved || !hasUpdateApi || updateMutation.isPending || !hasUnsavedChanges) return;
    const dedupe_key = saved.dedupe_key;
    const note = draftNote.trim() || null;
    const noteChanged = draftNote !== (saved.note ?? "");
    const manual: UpdateTodoManualInput | undefined = draftStatus !== saved.status
      ? { dedupe_key, status: draftStatus, ...(noteChanged ? { note } : {}) }
      : noteChanged ? { dedupe_key, note } : undefined;
    const deferral: UpdateTodoManualInput | undefined = deferralChanged
      ? { dedupe_key, deferred_until: draftDeferredUntil, defer_reason: draftDeferReason.trim() } : undefined;
    if (manual) updateMutation.mutate({ first: manual, deferral });
    else if (deferral) updateMutation.mutate({ first: deferral });
  };
  const summaryItems = useMemo(() => summaryFilters.map(([status, label]) => ({
    id: status, label, active: statusFilter === status,
    value: allItems.filter((item) => matchesStatus(item, status)).length,
    onToggle: () => setQuery((current) => ({ ...current, page: 1, filters: {
      ...current.filters, status: current.filters?.status === status ? undefined : status,
    } })),
  })), [allItems, statusFilter]);
  const columns = useMemo<ColumnDef<ProjectTodo, unknown>[]>(() => [
    {
      id: "finding",
      header: "待办事项",
      accessorFn: (item) => item.finding.title,
      cell: ({ row }) => <div className="si-todo-finding-cell">
        <strong>{row.original.finding.title}</strong>
        {row.original.finding.detail && <small>{row.original.finding.detail}</small>}
      </div>,
      meta: { width: 360, grow: 2, minWidth: 260, text: "clamp2" },
    },
    {
      id: "rule",
      header: "规则来源",
      accessorFn: (item) => ruleDisplayName(item.finding.rule_id, rulesById),
      cell: ({ row }) => {
        const mod = ruleModule(row.original.finding.rule_id, rulesById);
        return <div className="si-todo-rule-cell">
          <strong>{ruleDisplayName(row.original.finding.rule_id, rulesById)}</strong>
          <small>{moduleLabels[mod]} · {row.original.finding.sources.length} 个来源记录</small>
        </div>;
      },
      meta: { width: 240, grow: 1, minWidth: 180, text: "clamp2" },
    },
    {
      id: "status",
      header: "状态",
      accessorFn: (item) => item.state.status,
      cell: ({ row }) => <div className="si-todo-status-cell">
        {row.original.state.deferred_until
          ? <Chip tone="info">暂缓至 {row.original.state.deferred_until.slice(5)}</Chip>
          : <StatusChip status={row.original.state.status} />}
      </div>,
      meta: { width: 120, grow: 0, minWidth: 110 },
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
  ], [rulesById]);

  const project = projectQuery.data?.summary;
  const scan = todosQuery.data?.scan;
  const scanStatus = scan ? scanSummary(scan.status) : null;
  const taskContext = project ? {
    projectId: id,
    projectName: project.name,
    projectPath: project.path,
    domain: project.domain,
    baseUrl: projectQuery.data?.config.base_url ?? "",
  } : null;
  const copyInstruction = async (text: string, label: string) => {
    try {
      await api.shell.copyText(text);
      toast.success(`${label}已复制。`);
    } catch (cause) {
      toast.error(apiErrorMessage(cause, `${label}复制失败，剪贴板未更新。`));
    }
  };
  const copyTodoInstruction = (todo: ProjectTodo, mode: "execute" | "review" | "deferred") => {
    if (!taskContext) return;
    void copyInstruction(buildTodoItemInstruction(taskContext, todo, mode, historyQuery.data), mode === "review" ? "复核指令" : mode === "deferred" ? "暂缓说明" : "执行指令");
  };
  const pageHeader = project
    ? <ProjectHeader project={project} activeTab="todos" hasTabPanel actions={hasRulesApi ? <Button icon={<Settings2 size={14} />} onClick={openRulesDrawer}>规则配置</Button> : undefined} instructions={taskContext ? [
      { label: "每日经营简报", description: "交由 Agent 汇总今日高优待办、库存与页面异动及优先处理建议。", onSelect: () => void copyInstruction(buildDailyOperationsInstruction(taskContext), "每日经营简报指令") },
      { label: "本周优先任务", description: "交由 Agent 按本周节奏梳理待办闭环清单与建议执行顺序。", onSelect: () => void copyInstruction(buildWeeklyTasksInstruction(taskContext), "本周任务指令") },
    ] : undefined} />
    : <PageHeader title="项目待办" meta="规则结果、人工状态和检查记录" />;

  if (projectQuery.isLoading) return <div className="si-page-loading" role="status">正在打开项目待办…</div>;
  if (projectQuery.isError || !project) return <div className="si-page si-project-todos-page">
    {pageHeader}
    <ApiErrorNotice page label="无法读取项目信息" error={projectQuery.error} onRetry={() => void projectQuery.refetch()} />
  </div>;

  if (!hasListApi) return <PageFrame kind="project" scroll="content" header={pageHeader}><div className="si-page si-project-todos-page">
    <ProjectTabPanel projectId={project.id} tab="todos"><Notice tone="warn" title="当前运行环境尚未接入项目待办">
      待办页面和规则数据契约已准备好，但当前桌面桥接没有提供读取方法。请升级应用后重试。
    </Notice></ProjectTabPanel>
  </div></PageFrame>;

  if (todosQuery.isPending) return <PageFrame kind="project" scroll="content" header={pageHeader}><div className="si-page si-project-todos-page">
    <ProjectTabPanel projectId={project.id} tab="todos"><div className="si-todo-loading" role="status">正在读取项目待办…</div></ProjectTabPanel>
  </div></PageFrame>;

  if (!todosQuery.data) return <PageFrame kind="project" scroll="content" header={pageHeader}><div className="si-page si-project-todos-page">
    <ProjectTabPanel projectId={project.id} tab="todos"><ApiErrorNotice page label="项目待办读取失败" error={todosQuery.error} detail="未将读取失败解释为“没有待办”。" onRetry={() => void todosQuery.refetch()} /></ProjectTabPanel>
  </div></PageFrame>;

  const emptyTitle = allItems.length > 0 ? "没有匹配的待办"
    : scan?.status === "complete" ? "当前没有待办"
      : scan?.status === "partial" ? "暂时没有可确认的待办"
        : scan?.status === "failed" ? "检查失败，无法确认待办状态" : "没有可用的检查结果";
  const emptyDescription = allItems.length > 0 ? "清除搜索或调整状态筛选后重试。"
    : scan?.status === "complete" ? "最近一次完整检查没有发现需要展示的项目待办。"
      : scan?.status === "partial" ? "部分来源不可用；请在检查完整后再判断项目是否有待办。"
        : scan?.status === "failed" ? "请稍后重试，或检查失败的来源文件。"
          : "运行一次规则检查后，可信的结果会显示在这里。";

  return <PageFrame kind="project" scroll="table" header={pageHeader}><div className="si-page si-project-todos-page">
    <ProjectTabPanel projectId={project.id} tab="todos">
    <SummaryLine ariaLabel="待办概况" items={summaryItems} timeNote={scan?.evaluated_at ? `最近检查于 ${formatDateTime(scan.evaluated_at)}` : "尚无检查时间记录"} />
    {todosQuery.isError && <ApiErrorNotice label="待办刷新失败，保留当前草稿。" error={todosQuery.error} onRetry={() => void todosQuery.refetch()} />}
    {scanStatus?.tone && <Notice tone={scanStatus.tone} title={scanStatus.title} action={<Button size="small" onClick={() => navigate(`/p/${id}/runs`)}>前往运行页同步</Button>}>{scanStatus.message}</Notice>}

    <DataTable<ProjectTodo, TodoQueryFilters>
      tableId="project.todos"
      scopeId={id}
      rows={rows}
      total={filteredItems.length}
      columns={columns}
      query={query}
      onQueryChange={(next) => setQuery((current) => ({ ...next, search: current.search, filters: current.filters }))}
      onRowClick={selectTodo}
      getRowId={(item) => item.finding.dedupe_key}
      height="fill"
      rowHeight={58}
      emptyTitle={todosQuery.isFetching ? "正在更新项目待办…" : emptyTitle}
      emptyDescription={todosQuery.isFetching ? "" : emptyDescription}
      toolbar={<TableToolbar className="si-todo-toolbar"
        left={<>
          <SearchInput label="搜索项目待办" placeholder="搜索标题、规则、来源或备注" value={query.search ?? ""} onSearch={(search) => setQuery((current) => ({ ...current, page: 1, search: search || undefined }))} />
          <FilterBar className="si-todo-filter-bar">
            <Select
              ariaLabel="待办板块筛选"
              value={query.filters?.module ?? "all"}
              options={[
                { value: "all", label: "全部板块" },
                ...moduleOrder.map((value) => ({ value, label: moduleLabels[value] })),
              ]}
              onValueChange={(value) => setQuery((current) => ({
                ...current,
                page: 1,
                filters: { ...current.filters, module: value === "all" ? undefined : value as TodoRuleModule },
              }))}
            />
            <Select
              ariaLabel="待办状态筛选"
              value={query.filters?.status ?? "all"}
              options={[
                { value: "all", label: "全部状态" },
                { value: "active", label: "未完成" },
                { value: "high", label: "高优" },
                { value: "deferred", label: "暂缓中" },
                ...Object.entries(statusLabels).map(([value, label]) => ({ value, label })),
              ]}
              onValueChange={(value) => setQuery((current) => ({
                ...current,
                page: 1,
                filters: { ...current.filters, status: value === "all" ? undefined : value as TodoQueryFilters["status"] },
              }))}
            />
          </FilterBar>
        </>}
        right={<span className="si-table-result-count">显示 {rows.length} / {filteredItems.length} 条</span>}
      />}
    />
    </ProjectTabPanel>

    <ConfirmDialog open={Boolean(switchTarget)} onOpenChange={(open) => { if (!open) setSwitchTarget(null); }}
      title="放弃未保存的修改？" description="切换待办将丢弃本次编辑。" confirmLabel="放弃并切换" onConfirm={() => openTodo(switchTarget)} />
    <TodoDetailDrawer
      todo={selectedTodo}
      selectedKey={selectedDedupeKey}
      hasUnsavedChanges={hasUnsavedChanges}
      onClose={() => openTodo(null)}
      ruleName={selectedTodo ? ruleDisplayName(selectedTodo.finding.rule_id, rulesById) : ""}
      draftStatus={draftStatus}
      onDraftStatusChange={(status) => setDraft({ ...draft, status })}
      draftNote={draftNote}
      onDraftNoteChange={(note) => setDraft({ ...draft, note })}
      hasUpdateApi={hasUpdateApi}
      isUpdating={updateMutation.isPending}
      onSave={saveChanges}
      draftDeferredUntil={draftDeferredUntil}
      onDraftDeferredUntilChange={(deferredUntil) => setDraft({ ...draft, deferredUntil })}
      draftDeferReason={draftDeferReason}
      onDraftDeferReasonChange={(deferReason) => setDraft({ ...draft, deferReason })}
      onCancelDeferral={() => saved && updateMutation.mutate({ first: { dedupe_key: saved.dedupe_key, deferred_until: null } })}
      enableDeferral
      history={{
        available: hasHistoryApi,
        loading: historyQuery.isPending,
        error: historyQuery.isError ? historyQuery.error : null,
        entries: historyQuery.data,
        onRetry: () => void historyQuery.refetch(),
        renderLabel: historyLabel,
        renderIcon: historyIcon,
      }}
      onCopyInstruction={copyTodoInstruction}
    />

    <Drawer
      open={rulesDrawerOpen}
      onOpenChange={setRulesDrawerOpen}
      title={
        <>
          <span>待办规则配置</span>
          <InfoTooltip content="内置规则自动检查；人工检查项仅用于跟踪，需人工核对，不会自动扫描或判定通过。" label="待办规则配置说明" />
        </>
      }
      width="wide"
      hasUnsavedChanges={Boolean(
        rulesDrawerOpen && (
          newRuleName.trim().length > 0
          || newRuleDescription.trim().length > 0
          || JSON.stringify(rulesDraft) !== JSON.stringify(rulesQuery.data ?? [])
        )
      )}
      footer={
        <DrawerFooter>
          <Button onClick={() => setRulesDrawerOpen(false)} disabled={saveRulesMutation.isPending}>取消</Button>
          <Button variant="primary" disabled={saveRulesMutation.isPending} onClick={saveRulesConfig}>{saveRulesMutation.isPending ? "保存中…" : "保存规则配置"}</Button>
        </DrawerFooter>
      }
    >
      <div className="si-todo-rules-drawer">
        <DrawerSection title="新建人工检查项" className="si-todo-rules-create">
          <p>跟踪规则需人工核对，不会自动扫描或判定通过。</p>
          <div className="si-todo-rules-create-grid">
            <Input aria-label="规则名称" value={newRuleName} onChange={(event) => setNewRuleName(event.target.value)} placeholder="规则名称（例如：每周检查新品首图）" />
            <Select
              ariaLabel="所属板块"
              value={newRuleModule}
              options={moduleOrder.map((value) => ({ value, label: moduleLabels[value] }))}
              onValueChange={(value) => setNewRuleModule(value as TodoRuleModule)}
            />
            <Select
              ariaLabel="规则级别"
              value={newRuleSeverity}
              options={[{ value: "high", label: "高" }, { value: "mid", label: "中" }, { value: "low", label: "低" }]}
              onValueChange={(value) => setNewRuleSeverity(value as Severity)}
            />
          </div>
          <div className="si-todo-rules-create-row">
            <Input aria-label="规则说明" value={newRuleDescription} onChange={(event) => setNewRuleDescription(event.target.value)} placeholder="规则说明（选填）" />
            <Button disabled={!newRuleName.trim()} icon={<Plus size={14} />} onClick={addCustomRule}>添加规则</Button>
          </div>
        </DrawerSection>

        <DrawerState
          loading={rulesQuery.isLoading}
          loadingLabel="正在加载检测规则…"
          error={rulesQuery.isError ? rulesQuery.error : null}
          errorLabel="检测规则加载失败"
          onRetry={() => void rulesQuery.refetch()}
        >
          {moduleOrder.map((mod) => {
            const group = rulesDraft.filter((rule) => rule.module === mod);
            if (!group.length) return null;
            return <DrawerSection className="si-todo-rules-group" key={mod} title={moduleLabels[mod]} meta={`${group.filter((rule) => rule.enabled).length} / ${group.length} 已启用`}>
              <ul>
                {group.map((rule) => <li key={rule.id} className={rule.enabled ? undefined : "is-disabled"}>
                  <label className="si-todo-rule-toggle">
                    <input type="checkbox" checked={rule.enabled} onChange={(event) => toggleRuleEnabled(rule.id, event.target.checked)} />
                    <span className="si-todo-rule-info">
                      <strong>{rule.name}</strong>
                      {rule.description && <small>{rule.description}</small>}
                      {rule.condition && <span className="si-todo-rule-condition">判断逻辑：{rule.condition}</span>}
                    </span>
                  </label>
                  <div className="si-todo-rule-meta">
                    <Chip tone={severityTones[rule.severity]}>{severityLabels[rule.severity]}</Chip>
                    <Chip tone={rule.builtin ? "neutral" : "info"}>{rule.builtin ? "内置" : "人工检查项"}</Chip>
                    {!rule.builtin && <Button size="small" variant="quiet" icon={<Trash2 size={14} />} aria-label={`删除规则 ${rule.name}`} onClick={() => removeCustomRule(rule.id)}>删除</Button>}
                  </div>
                </li>)}
              </ul>
            </DrawerSection>;
          })}
        </DrawerState>
      </div>
    </Drawer>
  </div></PageFrame>;
}
