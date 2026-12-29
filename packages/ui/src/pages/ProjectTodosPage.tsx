import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { SEO_RULE_LABELS, type ListQuery, type PathKey, type ProjectTodo, type ProjectTodosResult, type SaveTodoRulesInput, type Severity, type TodoManualHistoryEntry, type TodoManualStatus, type TodoRuleConfigItem, type TodoRuleModule, type UpdateTodoManualInput } from "@siteindex/shared";
import { useParams, useSearchParams } from "react-router-dom";
import { AlertCircle, CalendarClock, CheckCircle2, ClipboardList, Clock3, FileSearch, MinusCircle, Plus, RotateCcw, Settings2, Trash2 } from "lucide-react";
import { ApiErrorNotice, Button, Chip, DataTable, Drawer, DrawerFooter, DrawerSection, DrawerState, EmptyState, FilterBar, formatDateTime, InfoTooltip, Input, Notice, PageFrame, PageHeader, ProjectHeader, ProjectTabPanel, SearchInput, Select, TableToolbar, useToast } from "../components";
import { TodoDetailDrawer } from "./project-todos/todo-detail-drawer";
import { buildDailyOperationsInstruction, buildTodoItemInstruction, buildWeeklyTasksInstruction } from "./project-todos/instructions";
import { api, apiErrorMessage, isMockApi } from "../api";
import { projectQueryKeys } from "../project-queries";
import { sortRows } from "../components/utils";
import "./project-todos/page.css";

type TodoQueryFilters = { status?: TodoManualStatus | "active" | "deferred"; module?: TodoRuleModule };
type TodoUpdateSubmission =
  | { dedupe_key: string; field: "status"; input: Extract<UpdateTodoManualInput, { status: TodoManualStatus }> }
  | { dedupe_key: string; field: "note"; input: Extract<UpdateTodoManualInput, { note: string | null }> }
  | { dedupe_key: string; field: "deferral"; input: Extract<UpdateTodoManualInput, { deferred_until: string | null }> };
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

function todoSortValue(item: ProjectTodo, field: string): unknown {
  switch (field) {
    case "finding": return item.finding.title;
    case "rule": return item.finding.rule_id;
    case "status": return statusOrder[item.state.status];
    case "severity": return item.finding.severity ? severityOrder[item.finding.severity] : null;
    case "last_seen": return Date.parse(item.finding.last_seen_at);
    default: return undefined;
  }
}
const pathLabels: Partial<Record<PathKey, string>> = {
  site: "项目配置",
  skus: "商品 Feed",
  inventoryLatest: "库存记录",
  seoPages: "SEO 页面",
  seoIssues: "SEO 问题",
  blogIndex: "博客索引",
  categories: "分类数据",
  productsView: "产品视图",
  skuStockView: "库存视图",
  todos: "规则待办",
  todoStates: "待办状态",
  todoHistory: "待办操作记录",
};

function StatusChip({ status }: { status: TodoManualStatus }) {
  return <Chip tone={statusTones[status]}>{statusLabels[status]}</Chip>;
}

function scanSummary(status: "not_run" | "complete" | "partial" | "failed", evaluatedAt: string | null) {
  const evaluated = evaluatedAt ? `最近检查于 ${formatDateTime(evaluatedAt)}` : "尚无检查时间记录";
  if (status === "complete") return { tone: null, title: "", message: evaluated } as const;
  if (status === "partial") return { tone: "warn" as const, title: "检查结果不完整", message: `${evaluated}。尚未读取或信任全部规则来源；当前列表不能证明未出现的待办已经解决。` };
  if (status === "failed") return { tone: "error" as const, title: "规则检查失败", message: `${evaluated}。已保留可用的待办记录；缺失项不能视为已完成。` };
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
  return `到期复核：${statusLabels[entry.from_status]} → ${statusLabels[entry.to_status]}；暂缓至 ${entry.deferred_until}（${entry.defer_reason}）；检查于 ${formatDateTime(entry.evidence.observed_at)}；证据：${entry.evidence.sources.map((source) => `${source.path}/${source.record_key} · ${formatDateTime(source.collected_at)}`).join("；")}`;
}

function historyIcon(entry: TodoManualHistoryEntry) {
  if (entry.action === "status_changed") return <CheckCircle2 size={16} aria-hidden="true" />;
  if (entry.action === "note_changed") return <ClipboardList size={16} aria-hidden="true" />;
  if (entry.action === "defer_changed") return entry.to_deferred_until ? <CalendarClock size={16} aria-hidden="true" /> : <RotateCcw size={16} aria-hidden="true" />;
  return <AlertCircle size={16} aria-hidden="true" />;
}

function filterFinding(item: ProjectTodo, search: string, status: string, moduleFilter: string, rulesById: ReadonlyMap<string, TodoRuleConfigItem>): boolean {
  if (status === "deferred" ? !item.state.deferred_until : status === "active" ? ["done", "ignored"].includes(item.state.status) || Boolean(item.state.deferred_until) : status && (item.state.status !== status || Boolean(item.state.deferred_until))) return false;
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
  const [searchParams] = useSearchParams();
  const [query, setQuery] = useState<ListQuery<TodoQueryFilters>>(() => ({ ...initialQuery,
    filters: { status: searchParams.get("status") === "active" ? "active" : undefined },
  }));
  const openedTodoKey = useRef<string | null>(null);
  const [selectedDedupeKey, setSelectedKey] = useState<string | null>(null);
  const [draftBase, setDraftBase] = useState({ status: "open" as TodoManualStatus, note: "", deferredUntil: "", deferReason: "" });
  const [draftStatus, setDraftStatus] = useState<TodoManualStatus>("open");
  const [draftNote, setDraftNote] = useState("");
  const [draftDeferredUntil, setDraftDeferredUntil] = useState("");
  const [draftDeferReason, setDraftDeferReason] = useState("");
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
  const hasUnsavedChanges = draftStatus !== draftBase.status || draftNote !== draftBase.note || draftDeferredUntil !== draftBase.deferredUntil || draftDeferReason !== draftBase.deferReason;
  useEffect(() => {
    if (!selectedTodo) return;
    if (draftStatus === draftBase.status && selectedTodo.state.status !== draftBase.status) {
      setDraftStatus(selectedTodo.state.status);
      setDraftBase((current) => ({ ...current, status: selectedTodo.state.status }));
    }
    if (draftNote === draftBase.note && (selectedTodo.state.note ?? "") !== draftBase.note) {
      setDraftNote(selectedTodo.state.note ?? "");
      setDraftBase((current) => ({ ...current, note: selectedTodo.state.note ?? "" }));
    }
    const savedDeferredUntil = selectedTodo.state.deferred_until ?? "";
    if (draftDeferredUntil === draftBase.deferredUntil && savedDeferredUntil !== draftBase.deferredUntil) {
      setDraftDeferredUntil(savedDeferredUntil);
      setDraftBase((current) => ({ ...current, deferredUntil: savedDeferredUntil }));
    }
    const savedDeferReason = selectedTodo.state.defer_reason ?? "";
    if (draftDeferReason === draftBase.deferReason && savedDeferReason !== draftBase.deferReason) {
      setDraftDeferReason(savedDeferReason);
      setDraftBase((current) => ({ ...current, deferReason: savedDeferReason }));
    }
  }, [selectedTodo, draftStatus, draftNote, draftDeferredUntil, draftDeferReason, draftBase]);
  const historyQuery = useQuery({
    queryKey: ["project-todo-history", id, selectedDedupeKey],
    queryFn: () => todosApi!.history(id, selectedDedupeKey!),
    enabled: Boolean(selectedDedupeKey && hasHistoryApi),
    retry: false,
  });
  const updateMutation = useMutation({
    mutationFn: ({ input }: TodoUpdateSubmission) => todosApi!.update(id, input),
    onSuccess: async (state, submission) => {
      queryClient.setQueryData<ProjectTodosResult>(["project-todos", id], (current) => current ? { ...current, items: current.items.map((item) => item.finding.dedupe_key === submission.dedupe_key ? { ...item, state } : item) } : current);
      setDraftBase((current) => ({
        ...current,
        ...(submission.field === "status" ? { status: state.status } : {}),
        ...(submission.field === "note" ? { note: state.note ?? "" } : {}),
        ...(submission.field === "deferral" ? { deferredUntil: state.deferred_until ?? "", deferReason: state.defer_reason ?? "" } : {}),
      }));
      if (submission.field === "status") setDraftStatus(state.status);
      else if (submission.field === "note") setDraftNote(state.note ?? "");
      else {
        setDraftDeferredUntil(state.deferred_until ?? "");
        setDraftDeferReason(state.defer_reason ?? "");
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["project-todos", id], exact: true }),
        queryClient.invalidateQueries({ queryKey: ["project-todo-history", id, submission.dedupe_key], exact: true }),
      ]);
      toast.success(submission.field === "status" ? "待办状态已保存。" : submission.field === "note" ? "待办备注已保存。" : state.deferred_until ? "暂缓决定已保存。" : "暂缓已取消。");
    },
    onError: (error, submission) => {
      const fallback = submission.field === "status" ? "待办状态保存失败，请重试。" : submission.field === "note" ? "待办备注保存失败，请重试。" : "暂缓决定保存失败，请重试。";
      toast.error(apiErrorMessage(error, fallback));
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
  const sortedItems = useMemo(() => sortRows(filteredItems, query.sort, todoSortValue), [filteredItems, query.sort]);
  const pageSize = query.pageSize > 0 ? query.pageSize : filteredItems.length;
  const pageOffset = Math.max(0, query.page - 1) * pageSize;
  const rows = sortedItems.slice(pageOffset, pageOffset + pageSize);
  const selectTodo = (item: ProjectTodo) => {
    if (updateMutation.isPending || (selectedDedupeKey !== item.finding.dedupe_key && hasUnsavedChanges && !window.confirm("放弃未保存的修改并切换待办？"))) return;
    if (selectedDedupeKey === item.finding.dedupe_key) return;
    setSelectedKey(item.finding.dedupe_key);
    setDraftBase({ status: item.state.status, note: item.state.note ?? "", deferredUntil: item.state.deferred_until ?? "", deferReason: item.state.defer_reason ?? "" });
    setDraftStatus(item.state.status);
    setDraftNote(item.state.note ?? "");
    setDraftDeferredUntil(item.state.deferred_until ?? "");
    setDraftDeferReason(item.state.defer_reason ?? "");
  };
  useEffect(() => {
    const key = searchParams.get("todo");
    if (!key || openedTodoKey.current === key || !todosQuery.data) return;
    openedTodoKey.current = key;
    const item = todosQuery.data.items.find(({ finding }) => finding.dedupe_key === key);
    if (item) selectTodo(item);
  }, [searchParams, todosQuery.data]);
  const saveStatus = () => {
    if (!selectedTodo || !hasUpdateApi || selectedTodo.state.status === draftStatus) return;
    updateMutation.mutate({
      dedupe_key: selectedTodo.finding.dedupe_key,
      field: "status",
      input: { dedupe_key: selectedTodo.finding.dedupe_key, status: draftStatus },
    });
  };
  const saveNote = () => {
    if (!selectedTodo || !hasUpdateApi || selectedTodo.state.note === (draftNote.trim() || null)) return;
    updateMutation.mutate({
      dedupe_key: selectedTodo.finding.dedupe_key,
      field: "note",
      input: { dedupe_key: selectedTodo.finding.dedupe_key, note: draftNote.trim() || null },
    });
  };
  const saveDeferral = () => {
    if (!selectedTodo || !hasUpdateApi || updateMutation.isPending || selectedTodo.state.deferred_until || !["open", "in_progress"].includes(selectedTodo.state.status) || !draftDeferredUntil || !draftDeferReason.trim()) return;
    updateMutation.mutate({
      dedupe_key: selectedTodo.finding.dedupe_key,
      field: "deferral",
      input: { dedupe_key: selectedTodo.finding.dedupe_key, deferred_until: draftDeferredUntil, defer_reason: draftDeferReason.trim() },
    });
  };
  const cancelDeferral = () => {
    if (!selectedTodo || !hasUpdateApi || updateMutation.isPending || !selectedTodo.state.deferred_until) return;
    updateMutation.mutate({
      dedupe_key: selectedTodo.finding.dedupe_key,
      field: "deferral",
      input: { dedupe_key: selectedTodo.finding.dedupe_key, deferred_until: null },
    });
  };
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
        <StatusChip status={row.original.state.status} />
        {row.original.state.deferred_until && <Chip tone="info">暂缓至 {row.original.state.deferred_until}</Chip>}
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
  const scanStatus = scan ? scanSummary(scan.status, scan.evaluated_at) : null;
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
      待办页面和规则数据契约已准备好，但当前桌面桥接没有提供读取方法。请升级到包含 Core 与 Desktop 待办接线的版本后重试。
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
    {isMockApi && <Notice tone="info" title="虚构演示数据">当前待办与来源记录均为本地合成样例，不对应真实项目检查结果。</Notice>}
    {todosQuery.isError && <ApiErrorNotice label="待办刷新失败，保留当前草稿。" error={todosQuery.error} onRetry={() => void todosQuery.refetch()} />}
    {scanStatus?.tone && <Notice tone={scanStatus.tone} title={scanStatus.title}>{scanStatus.message}</Notice>}

    <DataTable<ProjectTodo, TodoQueryFilters>
      tableId="project.todos"
      scopeId={id}
      rows={todosQuery.isFetching ? [] : rows}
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

    <TodoDetailDrawer
      todo={selectedTodo}
      selectedKey={selectedDedupeKey}
      hasUnsavedChanges={hasUnsavedChanges}
      onClose={() => { setSelectedKey(null); setDraftStatus("open"); setDraftNote(""); setDraftDeferredUntil(""); setDraftDeferReason(""); setDraftBase({ status: "open", note: "", deferredUntil: "", deferReason: "" }); }}
      ruleName={selectedTodo ? ruleDisplayName(selectedTodo.finding.rule_id, rulesById) : ""}
      draftStatus={draftStatus}
      onDraftStatusChange={setDraftStatus}
      draftNote={draftNote}
      onDraftNoteChange={setDraftNote}
      hasUpdateApi={hasUpdateApi}
      isUpdating={updateMutation.isPending}
      onSaveStatus={saveStatus}
      onSaveNote={saveNote}
      draftDeferredUntil={draftDeferredUntil}
      onDraftDeferredUntilChange={setDraftDeferredUntil}
      draftDeferReason={draftDeferReason}
      onDraftDeferReasonChange={setDraftDeferReason}
      onSaveDeferral={saveDeferral}
      onCancelDeferral={cancelDeferral}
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
