import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type UseQueryResult, useQuery, useQueryClient } from "@tanstack/react-query";
import { jobLabels, ScheduleDrawer } from "./schedule-drawer";
import type { ListQuery, ProjectSummary, RunLog, ScheduleState, ScheduleVerification, ScheduleRuntimeStatus } from "@siteindex/shared";
import { api, apiErrorMessage } from "../../api";
import { ApiErrorNotice, Button, Chip, DataTable, Drawer, DrawerFooter, DrawerList, DrawerSection, DrawerState, formatDateTime, Popover, SearchInput, Select, TableToolbar, useToast } from "../../components";
import { sortRows } from "../../components/utils";
import type { ColumnDef } from "@tanstack/react-table";

type ScheduleProjectRow = {
  project: ProjectSummary;
  schedule?: ScheduleState;
  scheduleError?: unknown;
  refetchSchedule?: () => void;
  lastRun?: RunLog;
  historyError?: unknown;
  historyLoading: boolean;
};

function nextRun(schedule: ScheduleState): { job: string; at: string } | null {
  const next = schedule.next_runs
    .filter((run): run is typeof run & { at: string } => Boolean(run.at))
    .sort((left, right) => Date.parse(left.at) - Date.parse(right.at))[0];
  return next ? { job: jobLabels[next.job] ?? next.job, at: next.at } : null;
}

function runStatus(run: RunLog): { label: string; tone: "ok" | "warn" | "danger" | "neutral" } {
  if (run.status === "ok") return { label: "成功", tone: "ok" };
  if (run.status === "partial") return { label: "部分完成", tone: "warn" };
  if (run.status === "failed") return { label: "失败", tone: "danger" };
  return { label: "已跳过", tone: "neutral" };
}

function weeklyTime({ days, time }: ScheduleState["config"]["weekly"]) {
  if (!days?.length) return time;
  const labels = days.map((day) => "日一二三四五六日"[day]);
  return `${days.length === 1 ? "周" : ""}${labels.join("、")} ${time}`;
}

function ScheduleCadence({ enabled, time }: { enabled: boolean; time: string }) {
  return <div className="si-center-schedule-cadence">
    <Chip tone={enabled ? "ok" : "neutral"}>{enabled ? "已启用" : "已停用"}</Chip>
    <time>{time}</time>
  </div>;
}

type ScheduleVerificationUiState = {
  result: ScheduleVerification | null;
  checking: boolean;
  error: string;
};

function ScheduleStatusCell({ project, registered, runtimeMode, verification }: {
  project: ProjectSummary;
  registered: boolean;
  runtimeMode?: ScheduleRuntimeStatus["mode"];
  verification?: ScheduleVerificationUiState;
}) {
  const result = verification?.result;
  const error = verification?.error;
  if (project.is_runner === false && !error && result?.state !== "error") {
    const label = project.runner_device ? `${project.runner_device} 执行` : "未指定本机";
    return <Chip tone="neutral"><span className="si-center-schedule-device" title={label}>{label}</span></Chip>;
  }
  const state = error ? "error" : result?.state ?? (registered ? "ok" : "unregistered");
  // 旧桥接的校验结果可能缺少 mode，不能据此认定系统任务已注册。
  const mode = result ? result.mode : runtimeMode === "resident" ? "resident" : "system_task";
  const status = state === "ok" ? { label: mode === "resident" ? "驻留调度正常" : mode === "system_task" ? "系统任务已注册" : "运行模式未确认", tone: mode ? "ok" as const : "neutral" as const }
    : state === "unregistered" ? { label: "未注册", tone: "warn" as const }
      : state === "path_mismatch" ? { label: "路径不一致", tone: "warn" as const }
        : state === "orphaned" ? { label: "路径不存在", tone: "warn" as const }
          : { label: "校验失败", tone: "danger" as const };

  return <div className="si-center-schedule-status-cell">
    <Chip tone={status.tone}>{status.label}</Chip>
    {(result?.message || error) && <small title={error || result?.message} className={error || result?.state === "error" ? "si-center-schedule-status-error" : "si-center-schedule-status-message"} role={error || result?.state === "error" ? "alert" : "status"}>{error || result?.message}</small>}
  </div>;
}

const quickJobs = ["daily", "weekly", "validate", "readme"] as const;

export function RunMenu({ project }: { project: ProjectSummary }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const run = async (job: typeof quickJobs[number]) => {
    setOpen(false);
    setStarting(true);
    try {
      await api.jobs.run({ projectPath: project.path, job });
      toast.success(`${jobLabels[job]}已启动。`);
    } catch (cause) {
      toast.error(apiErrorMessage(cause, "任务启动失败。"));
    } finally {
      setStarting(false);
    }
  };
  return <Popover open={open} onOpenChange={setOpen}
    trigger={<Button size="small" disabled={starting}>立即运行</Button>}>
    <div className="si-center-schedule-run-menu">
      {quickJobs.map((job) => <Button key={job} size="small" variant="quiet" onClick={() => void run(job)}>{jobLabels[job]}</Button>)}
    </div>
  </Popover>;
}

function OrphanScheduleTasks() {
  const toast = useToast();
  const [orphanDrawerOpen, setOrphanDrawerOpen] = useState(false);
  const [cleaningTask, setCleaningTask] = useState<string | readonly string[] | null>(null);
  const orphansQuery = useQuery({
    queryKey: ["schedule", "orphans"],
    queryFn: () => api.schedule.listOrphans!(),
    retry: false,
  });
  const orphans = orphansQuery.data ?? [];
  const cleanTasks = async (names: string | readonly string[]) => {
    if (!api.schedule.removeOrphan || cleaningTask !== null) return;
    setCleaningTask(names);
    try {
      await api.schedule.removeOrphan(names);
      const refreshed = await orphansQuery.refetch();
      if (refreshed.data?.length === 0) setOrphanDrawerOpen(false);
      toast.success("残留计划任务已清理。");
    } catch (cause) {
      toast.error(apiErrorMessage(cause, "清理残留计划任务失败。"));
    } finally {
      setCleaningTask(null);
    }
  };
  if (orphansQuery.isError || !orphans.length) return null;

  const cleanAll = (small: boolean) => api.schedule.removeOrphan && (
    <Button variant="primary" size={small ? "small" : undefined} disabled={cleaningTask !== null || orphansQuery.isError}
      onClick={() => void cleanTasks(orphans.map((item) => item.taskName))}>一键全部清理</Button>
  );
  return <>
    <Chip tone="warn">残留计划任务 {orphans.length}</Chip>
    {cleanAll(true)}
    <Button size="small" onClick={() => setOrphanDrawerOpen(true)}>查看明细</Button>
    <Drawer open={orphanDrawerOpen} onOpenChange={setOrphanDrawerOpen} width="standard" title="待清理任务" description=""
      footer={<DrawerFooter><Button onClick={() => setOrphanDrawerOpen(false)}>关闭</Button>{cleanAll(false)}</DrawerFooter>}>
      <DrawerState error={orphansQuery.error} errorLabel="残留计划任务加载失败。" onRetry={() => void orphansQuery.refetch()}>
        <DrawerSection title={`待清理任务（${orphans.length}）`}>
          <DrawerList ariaLabel="待清理任务" items={orphans.map((task) => ({
            key: task.taskName,
            primary: task.taskName,
            secondary: `${task.path} · ${task.reason}`,
            trailing: api.schedule.removeOrphan
              ? <Button size="small" disabled={cleaningTask !== null} onClick={() => void cleanTasks(task.taskName)}>{cleaningTask === task.taskName ? "清理中…" : "清理"}</Button>
              : undefined,
          }))} />
        </DrawerSection>
      </DrawerState>
    </Drawer>
  </>;
}

export function useScheduler() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [verificationByProject, setVerificationByProject] = useState<Record<string, ScheduleVerificationUiState>>({});
  const [authorizing, setAuthorizing] = useState(false);
  const runtimeStatusQuery = useQuery({
    queryKey: ["schedule-runtime"],
    queryFn: () => api.schedule.status ? api.schedule.status() : Promise.resolve(null),
    enabled: Boolean(api.schedule.status),
    retry: false,
  });
  const reauthorize = async () => {
    if (!api.schedule.reauthorize || authorizing) return;
    setAuthorizing(true);
    try {
      const status = await api.schedule.reauthorize();
      setVerificationByProject({});
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["schedule"] }),
        queryClient.invalidateQueries({ queryKey: ["schedule-runtime"] }),
      ]);
      if (status.authorization_required) toast.error("授权未完成，仍使用软件常驻调度。");
      else toast.success("系统计划任务已重新注册。");
    } catch (cause) {
      toast.error(apiErrorMessage(cause, "重新授权注册失败。"));
    } finally {
      setAuthorizing(false);
    }
  };
  const checkingIdsRef = useRef(new Set<string>());
  const runVerification = useCallback(async (projectId: string, repair = false) => {
    const verify = api.schedule.verify;
    if (!verify || checkingIdsRef.current.has(projectId)) return;
    checkingIdsRef.current.add(projectId);
    setVerificationByProject((current) => ({
      ...current,
      [projectId]: { ...current[projectId], result: current[projectId]?.result ?? null, checking: true, error: "" },
    }));
    try {
      const repaired = await verify(projectId, repair ? { repair: true } : undefined);
      const result = repair ? await verify(projectId) : repaired;
      setVerificationByProject((current) => ({
        ...current,
        [projectId]: { result, checking: false, error: "" },
      }));
      if (repair) {
        await queryClient.invalidateQueries({ queryKey: ["schedule"] });
      }
      if (result.state === "ok") toast.success(repair ? "系统计划任务已修复。" : "计划任务校验通过。");
      else toast.error(result.message ?? (repair ? "计划任务修复未完成。" : "计划任务校验发现路径或注册状态不一致。"));
    } catch (cause) {
      const message = apiErrorMessage(cause, "计划任务校验失败。");
      setVerificationByProject((current) => ({
        ...current,
        [projectId]: {
          result: current[projectId]?.result ?? null,
          checking: false,
          error: message,
        },
      }));
      toast.error(message);
    } finally {
      checkingIdsRef.current.delete(projectId);
    }
  }, [queryClient, toast]);
  const runtimeStatus = runtimeStatusQuery.data;
  const controls = <>
    {runtimeStatusQuery.isError && <Chip tone="warn">调度模式读取失败</Chip>}
    {(runtimeStatus?.mode === "resident" || runtimeStatus?.authorization_required) && (
      <Chip tone={runtimeStatus.authorization_required ? "warn" : "neutral"}>软件常驻调度</Chip>
    )}
    {runtimeStatus?.authorization_required && api.schedule.reauthorize && (
      <Button size="small" variant="primary" disabled={authorizing} onClick={() => void reauthorize()}>重新授权注册</Button>
    )}
    {api.schedule.listOrphans && <OrphanScheduleTasks />}
  </>;
  const resetVerification = (id: string) => setVerificationByProject((current) => {
    const next = { ...current };
    delete next[id];
    return next;
  });
  return { controls, runtimeStatus, verificationByProject, runVerification, resetVerification };
}

export function ScheduleTable({ projects, schedules, histories, scheduler }: {
  projects: ProjectSummary[];
  schedules: UseQueryResult<ScheduleState>[];
  histories: UseQueryResult<RunLog[]>[];
  scheduler: ReturnType<typeof useScheduler>;
}) {
  const { verificationByProject, runVerification, runtimeStatus } = scheduler;
  const [selectedId, setSelectedId] = useState<string>();
  const [query, setQuery] = useState<ListQuery>({ page: 1, pageSize: 50 });
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const container = useRef<HTMLElement>(null);
  const [compact, setCompact] = useState(true);
  const rows = projects.map((project, index): ScheduleProjectRow => {
    const scheduleQuery = schedules[index];
    const historyQuery = histories[index];
    return {
      project,
      schedule: scheduleQuery?.data,
      scheduleError: scheduleQuery?.error,
      refetchSchedule: scheduleQuery ? () => { void scheduleQuery.refetch(); } : undefined,
      lastRun: historyQuery?.data?.[0],
      historyError: historyQuery?.error,
      historyLoading: Boolean(historyQuery?.isLoading),
    };
  });
  const statusGroup = useCallback((row: ScheduleProjectRow) => {
    if (row.project.is_runner === false) return "remote";
    const check = verificationByProject[row.project.id];
    if (row.scheduleError || check?.error) return "repair";
    if (!row.schedule) return "loading";
    if (check?.result) return check.result.state === "ok" ? "enabled" : "repair";
    return row.schedule.registered ? "enabled" : "repair";
  }, [verificationByProject]);
  const filtered = rows.filter((row) =>
    (filter === "all" || statusGroup(row) === filter)
    && `${row.project.name} ${row.project.domain}`.toLowerCase().includes(search.toLowerCase()));
  const sortedRows = sortRows(filtered, query.sort, (row, field) => {
    switch (field) {
      case "project": return row.project.name;
      case "daily": return row.schedule?.config.daily.time;
      case "weekly": return row.schedule?.config.weekly.time;
      case "monthly": return row.schedule ? (row.schedule.config.monthly.day_of_month ?? 1) * 10000 + Number(row.schedule.config.monthly.time.replace(":", "")) : undefined;
      case "system_status": return { repair: 0, enabled: 1, remote: 2, loading: 3 }[statusGroup(row)];
      case "last_run": return row.lastRun?.finished_at ?? row.lastRun?.started_at;
      case "next_run": return row.schedule ? nextRun(row.schedule)?.at : undefined;
      default: return undefined;
    }
  });
  const pageRows = query.pageSize === 0 ? sortedRows : sortedRows.slice((query.page - 1) * query.pageSize, query.page * query.pageSize);
  const selected = rows.find((row) => row.project.id === selectedId);

  const columns = useMemo<ColumnDef<ScheduleProjectRow, unknown>[]>(() => [
    {
      id: "project", accessorFn: (row) => `${row.project.name} ${row.project.domain}`, header: "项目", enableHiding: false,
      meta: { width: 156, grow: 2, minWidth: 128, text: "clamp2" },
      cell: ({ row: { original: { project } } }) => <div className="si-center-schedule-project"><strong>{project.name}</strong><small>{project.domain}</small></div>,
    },
    {
      id: "daily", accessorFn: (row) => row.schedule?.config.daily.time ?? "", header: "每日同步",
      meta: { width: 104, grow: 1, minWidth: 100 },
      cell: ({ row: { original } }) => original.schedule
        ? <ScheduleCadence {...original.schedule.config.daily} />
        : original.scheduleError ? <ApiErrorNotice label="计划读取失败。" error={original.scheduleError} onRetry={original.refetchSchedule} /> : <span className="si-muted">正在读取…</span>,
    },
    {
      id: "weekly", accessorFn: (row) => row.schedule ? weeklyTime(row.schedule.config.weekly) : "", header: "每周抓取",
      meta: { width: 120, grow: 1, minWidth: 112 },
      cell: ({ row: { original } }) => original.schedule
        ? <ScheduleCadence enabled={original.schedule.config.weekly.enabled} time={weeklyTime(original.schedule.config.weekly)} />
        : <span className="si-muted">{original.scheduleError ? "—" : "正在读取…"}</span>,
    },
    {
      id: "monthly", accessorFn: (row) => row.schedule?.config.monthly.time, header: "每月归档",
      meta: { width: 116, grow: 1, minWidth: 108, defaultHidden: true },
      cell: ({ row: { original: { schedule } } }) => schedule
        ? <ScheduleCadence enabled={schedule.config.monthly.enabled} time={`${schedule.config.monthly.day_of_month ?? 1} 日 ${schedule.config.monthly.time}`} />
        : "—",
    },
    {
      id: "system_status", accessorFn: (row) => row.project.is_runner === false ? row.project.runner_device ?? "未指定本机" : row.schedule?.registered ? "已注册" : "未注册",
      header: "调度状态", meta: { width: 148, grow: 1, minWidth: 140, text: "single" },
      cell: ({ row: { original } }) => original.scheduleError ? <span className="si-muted">读取失败</span> : original.schedule
        ? <ScheduleStatusCell project={original.project} registered={original.schedule.registered} runtimeMode={runtimeStatus?.mode} verification={verificationByProject[original.project.id]} />
        : <span className="si-muted">正在读取…</span>,
    },
    {
      id: "last_run", accessorFn: (row) => row.lastRun?.finished_at ?? row.lastRun?.started_at ?? "", header: "最近运行",
      meta: { width: 148, grow: 1, minWidth: 140 },
      cell: ({ row: { original: { historyError, historyLoading, lastRun } } }) => {
        if (historyError) return <ApiErrorNotice label="运行记录读取失败。" error={historyError} />;
        if (!lastRun) return <span className="si-muted">{historyLoading ? "正在读取…" : "暂无运行记录"}</span>;
        const status = runStatus(lastRun);
        return <div className="si-center-schedule-last-run">
          <div><Chip tone={status.tone}>{status.label}</Chip>{jobLabels[lastRun.job]}</div>
          <time>{formatDateTime(lastRun.finished_at ?? lastRun.started_at)}</time>
        </div>;
      },
    },
    {
      id: "next_run", accessorFn: (row) => row.schedule ? nextRun(row.schedule)?.at ?? "" : "", header: "下次运行",
      meta: { width: 132, grow: 1, minWidth: 124 },
      cell: ({ row: { original } }) => {
        if (!original.schedule) return <span className="si-muted">{original.scheduleError ? "—" : "正在读取…"}</span>;
        const next = nextRun(original.schedule);
        return next ? <div className="si-center-schedule-next-run">{next.job}<time>{formatDateTime(next.at)}</time></div> : <span className="si-muted">暂无计划</span>;
      },
    },
    { id: "actions", accessorFn: (row) => row.project.id, header: "操作", enableSorting: false, meta: { width: 224, minWidth: 216, sticky: "right", align: "end" }, cell: ({ row }) => {
      const project = row.original.project;
      const verification = verificationByProject[project.id];
      const checking = verification?.checking ?? false;
      const local = project.storage_location !== "known_cloud_sync";
      const canRepair = local && !row.original.scheduleError && statusGroup(row.original) === "repair"
        && verification?.result?.repairable !== false;
      const canVerify = typeof api.schedule.verify === "function";
      return <div className="si-center-schedule-actions" onClick={(event) => event.stopPropagation()}>
        {local && <RunMenu project={project} />}
        {canVerify && <Button size="small" disabled={checking} onClick={(event) => { event.stopPropagation(); void runVerification(project.id); }}>{checking ? "校验中…" : "校验"}</Button>}
        {canVerify && canRepair && <Button size="small" variant="primary" disabled={checking} onClick={(event) => { event.stopPropagation(); void runVerification(project.id, true); }}>{checking ? "修复中…" : "修复"}</Button>}
        <Button size="small" onClick={() => setSelectedId(project.id)}>配置计划</Button>
      </div>;
    } },
  ], [runVerification, runtimeStatus?.mode, statusGroup, verificationByProject]);

  // DataTable 仅会放大列宽。窄窗口先使用契约最小宽度，再由 grow 分配剩余空间。
  const baseWidth = columns.reduce((sum, column) => sum + (column.meta?.defaultHidden ? 0 : column.meta?.width ?? 0), 0);
  useLayoutEffect(() => {
    const scroll = container.current?.querySelector(".si-table-scroll");
    if (!scroll || typeof ResizeObserver === "undefined") return;
    const measure = () => setCompact((prev) => {
      const next = scroll.clientWidth < baseWidth;
      return prev === next ? prev : next;
    });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroll);
    return () => observer.disconnect();
  }, [baseWidth]);
  const displayColumns = useMemo(() => compact ? columns.map((column) => ({
    ...column, meta: { ...column.meta, width: column.meta?.minWidth },
  })) : columns, [columns, compact]);

  return <section className="si-center-schedules" aria-label="定时调度" ref={container}>
    <DataTable tableId="project-center.schedules" height="fill" rowHeight={76}
      rows={pageRows} total={filtered.length} columns={displayColumns} query={query} onQueryChange={setQuery}
      getRowId={(row) => row.project.id} onRowClick={(row) => setSelectedId(row.project.id)}
      toolbar={<TableToolbar left={<>
        <SearchInput label="搜索项目" placeholder="搜索项目名称或域名…" value={search}
          onSearch={(value) => { setSearch(value); setQuery((current) => ({ ...current, page: 1 })); }} />
        <Select ariaLabel="按调度状态筛选" value={filter}
          options={[{ value: "all", label: "全部状态" }, { value: "enabled", label: "已启用" },
            { value: "repair", label: "未注册或待修复" }, { value: "remote", label: "非本机执行" }]}
          onValueChange={(value) => { setFilter(value); setQuery((current) => ({ ...current, page: 1 })); }} />
      </>} right={<span className="si-table-result-count">共 {filtered.length} 个项目</span>} />}
      emptyTitle="未找到项目" />
    {selected && <ScheduleDrawer key={selected.project.id} project={selected.project}
      schedule={selected.schedule} error={selected.scheduleError} onRetry={selected.refetchSchedule}
      onChanged={() => scheduler.resetVerification(selected.project.id)} onClose={() => setSelectedId(undefined)} />}
  </section>;
}
