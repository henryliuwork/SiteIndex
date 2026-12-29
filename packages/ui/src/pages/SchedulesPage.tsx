import { useState } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import type { ListQuery, ProjectSummary, RunLog, ScheduleState, ScheduleVerification, ScheduleRuntimeStatus } from "@siteindex/shared";
import { api, apiErrorMessage } from "../api";
import { projectQueryKeys } from "../project-queries";
import { ApiErrorNotice, Button, Chip, DataTable, Drawer, DrawerFooter, DrawerList, DrawerSection, DrawerState, EmptyState, formatDateTime, Notice, PageFrame, PageHeader, Popover, Select, TableSection, useToast } from "../components";
import { sortRows } from "../components/utils";
import type { ColumnDef } from "@tanstack/react-table";
import "./schedules/page.css";

type ScheduleProjectRow = {
  project: ProjectSummary;
  schedule?: ScheduleState;
  scheduleError?: unknown;
  refetchSchedule?: () => void;
  lastRun?: RunLog;
  historyError?: unknown;
  historyLoading: boolean;
};

const jobLabels: Record<string, string> = {
  daily: "每日同步",
  validate: "数据校验",
  weekly: "每周抓取",
  readme: "刷新 README",
  monthly: "每月归档",
  "index-check": "检查收录",
  views: "更新视图",
  init: "项目初始化",
  design: "提取设计规范",
  media: "图片 URL 处理",
};

function nextRun(schedule: ScheduleState): { job: string; at: string } | null {
  const next = schedule.next_runs
    .filter((run): run is typeof run & { at: string } => Boolean(run.at))
    .sort((left, right) => left.at.localeCompare(right.at))[0];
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
  return <div className="si-schedule-cadence">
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
    return <Chip tone="neutral"><span className="si-schedule-device" title={label}>{label}</span></Chip>;
  }
  const state = error ? "error" : result?.state ?? (registered ? "ok" : "unregistered");
  // 旧桥接的校验结果可能缺少 mode，不能据此认定系统任务已注册。
  const mode = result ? result.mode : runtimeMode === "resident" ? "resident" : "system_task";
  const status = state === "ok" ? { label: mode === "resident" ? "驻留调度正常" : mode === "system_task" ? "系统任务已注册" : "运行模式未确认", tone: mode ? "ok" as const : "neutral" as const }
    : state === "unregistered" ? { label: "未注册", tone: "warn" as const }
      : state === "path_mismatch" ? { label: "路径不一致", tone: "warn" as const }
        : state === "orphaned" ? { label: "路径不存在", tone: "warn" as const }
          : { label: "校验失败", tone: "danger" as const };

  return <div className="si-schedule-status-cell">
    <Chip tone={status.tone}>{status.label}</Chip>
    {(result?.message || error) && <small title={error || result?.message} className={error || result?.state === "error" ? "si-schedule-status-error" : "si-schedule-status-message"} role={error || result?.state === "error" ? "alert" : "status"}>{error || result?.message}</small>}
  </div>;
}

const quickJobs = ["daily", "weekly", "validate", "readme"] as const;

function RunMenu({ project }: { project: ProjectSummary }) {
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
    <div className="si-schedule-run-menu">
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
  if (orphansQuery.isError && !orphanDrawerOpen) {
    return <ApiErrorNotice label="残留计划任务加载失败。" error={orphansQuery.error} onRetry={() => void orphansQuery.refetch()} />;
  }
  if (!orphans.length) return null;

  const cleanAll = (small: boolean) => api.schedule.removeOrphan && (
    <Button variant="primary" size={small ? "small" : undefined} disabled={cleaningTask !== null || orphansQuery.isError}
      onClick={() => void cleanTasks(orphans.map((item) => item.taskName))}>一键全部清理</Button>
  );
  return <>
    <Notice tone="warn" title={`检测到 ${orphans.length} 个已移除项目的残留系统计划任务`}
      action={<div className="si-schedule-actions">{cleanAll(true)}
        <Button size="small" onClick={() => setOrphanDrawerOpen(true)}>查看明细</Button>
      </div>}>
      这些任务指向已移除或迁移的旧项目目录，仍在系统中定时触发。
    </Notice>
    <Drawer open={orphanDrawerOpen} onOpenChange={setOrphanDrawerOpen} width="standard" title="残留系统计划任务"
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

export function SchedulesPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [selectedProject, setSelectedProject] = useState("all");
  const [query, setQuery] = useState<ListQuery>({ page: 1, pageSize: 50 });
  const [verificationByProject, setVerificationByProject] = useState<Record<string, ScheduleVerificationUiState>>({});
  const [authorizing, setAuthorizing] = useState(false);
  const projectsQuery = useQuery({ queryKey: projectQueryKeys.list, queryFn: () => api.projects.list() });
  const projects = projectsQuery.data ?? [];
  const scheduleQueries = useQueries({ queries: projects.map((project) => ({
    queryKey: ["schedule", project.id],
    queryFn: () => api.schedule.get(project.id),
    retry: false,
  })) });
  const historyQueries = useQueries({ queries: projects.map((project) => ({
    queryKey: ["runs", project.id, "recent"],
    queryFn: () => api.jobs.history(project.id, 1),
    retry: false,
  })) });
  const runtimeStatusQuery = useQuery({
    queryKey: ["schedule", "runtime-status"],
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
      await queryClient.invalidateQueries({ queryKey: ["schedule"] });
      !status.authorization_required ? toast.success("系统计划任务已重新注册。") : toast.info("授权未完成，仍使用软件驻留调度。");
    } catch (cause) {
      toast.error(apiErrorMessage(cause, "重新授权注册失败。"));
    } finally {
      setAuthorizing(false);
    }
  };
  const runVerification = async (projectId: string, repair = false) => {
    const verify = api.schedule.verify;
    if (!verify || verificationByProject[projectId]?.checking) return;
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
      else toast.info(result.message ?? (repair ? "计划任务修复未完成。" : "计划任务校验发现路径或注册状态不一致。"));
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
    }
  };
  const visibleProjects = selectedProject === "all" ? projects : projects.filter((project) => project.id === selectedProject);
  const rows: ScheduleProjectRow[] = visibleProjects.map((project) => {
    const projectIndex = projects.findIndex((candidate) => candidate.id === project.id);
    const scheduleQuery = scheduleQueries[projectIndex];
    const historyQuery = historyQueries[projectIndex];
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
  const sortedRows = sortRows(rows, query.sort, (row, field) => {
    switch (field) {
      case "project": return row.project.name;
      case "daily": return row.schedule?.config.daily.time;
      case "weekly": return row.schedule?.config.weekly.time;
      case "system_status": return (verificationByProject[row.project.id]?.result?.state ?? (row.schedule?.registered ? "ok" : "unregistered")) === "ok" ? 1 : 0;
      case "last_run": return row.lastRun?.finished_at ?? row.lastRun?.started_at;
      case "next_run": return row.schedule ? nextRun(row.schedule)?.at : undefined;
      default: return undefined;
    }
  });
  const pageRows = query.pageSize === 0 ? sortedRows : sortedRows.slice((query.page - 1) * query.pageSize, query.page * query.pageSize);
  const mode = runtimeStatusQuery.data?.mode === "system" ? "系统计划任务" : runtimeStatusQuery.data?.mode === "resident" ? "软件常驻（关闭软件后不执行）" : undefined;

  const columns: ColumnDef<ScheduleProjectRow, unknown>[] = [
    {
      id: "project", accessorFn: (row) => `${row.project.name} ${row.project.domain}`, header: "项目",
      meta: { width: 116, grow: 2, minWidth: 108, text: "clamp2" },
      cell: ({ row: { original: { project } } }) => <div className="si-schedule-project"><strong>{project.name}</strong><small>{project.domain}</small></div>,
    },
    {
      id: "daily", accessorFn: (row) => row.schedule?.config.daily.time ?? "", header: "每日同步",
      meta: { width: 100, grow: 1, minWidth: 100 },
      cell: ({ row: { original } }) => original.schedule
        ? <ScheduleCadence {...original.schedule.config.daily} />
        : original.scheduleError ? <ApiErrorNotice label="计划读取失败。" error={original.scheduleError} onRetry={original.refetchSchedule} /> : <span className="si-muted">正在读取…</span>,
    },
    {
      id: "weekly", accessorFn: (row) => row.schedule ? weeklyTime(row.schedule.config.weekly) : "", header: "每周抓取",
      meta: { width: 116, grow: 1, minWidth: 116 },
      cell: ({ row: { original } }) => original.schedule
        ? <ScheduleCadence enabled={original.schedule.config.weekly.enabled} time={weeklyTime(original.schedule.config.weekly)} />
        : <span className="si-muted">{original.scheduleError ? "—" : "正在读取…"}</span>,
    },
    {
      id: "system_status", accessorFn: (row) => row.project.is_runner === false ? row.project.runner_device ?? "未指定本机" : row.schedule?.registered ? "已注册" : "未注册",
      header: "调度状态", meta: { width: 144, grow: 1, minWidth: 144, text: "single" },
      cell: ({ row: { original } }) => original.scheduleError ? <span className="si-muted">读取失败</span> : original.schedule
        ? <ScheduleStatusCell project={original.project} registered={original.schedule.registered} runtimeMode={runtimeStatusQuery.data?.mode} verification={verificationByProject[original.project.id]} />
        : <span className="si-muted">正在读取…</span>,
    },
    {
      id: "last_run", accessorFn: (row) => row.lastRun?.finished_at ?? row.lastRun?.started_at ?? "", header: "最近一次运行",
      meta: { width: 148, grow: 2, minWidth: 144 },
      cell: ({ row: { original: { historyError, historyLoading, lastRun } } }) => {
        if (historyError) return <ApiErrorNotice label="运行记录读取失败。" error={historyError} />;
        if (!lastRun) return <span className="si-muted">{historyLoading ? "正在读取…" : "暂无运行记录"}</span>;
        const status = runStatus(lastRun);
        return <div className="si-schedule-last-run">
          <div><Chip tone={status.tone}>{status.label}</Chip>{jobLabels[lastRun.job]}</div>
          <time>{formatDateTime(lastRun.finished_at ?? lastRun.started_at)}</time>
        </div>;
      },
    },
    {
      id: "next_run", accessorFn: (row) => row.schedule ? nextRun(row.schedule)?.at ?? "" : "", header: "下一次运行",
      meta: { width: 130, grow: 1, minWidth: 126 },
      cell: ({ row: { original } }) => {
        if (!original.schedule) return <span className="si-muted">{original.scheduleError ? "—" : "正在读取…"}</span>;
        const next = nextRun(original.schedule);
        return next ? <div className="si-schedule-next-run">{next.job}<time>{formatDateTime(next.at)}</time></div> : <span className="si-muted">暂无计划</span>;
      },
    },
    { id: "actions", accessorFn: (row) => row.project.id, header: "操作", enableSorting: false, meta: { width: 224, grow: 1, minWidth: 224, sticky: "right", align: "end" }, cell: ({ row }) => {
      const project = row.original.project;
      const verification = verificationByProject[project.id];
      const checking = verification?.checking ?? false;
      const canVerify = typeof api.schedule.verify === "function";
      return <div className="si-schedule-actions">
        <RunMenu project={project} />
        {canVerify && <Button size="small" disabled={checking} onClick={(event) => { event.stopPropagation(); void runVerification(project.id); }}>{checking ? "校验中…" : "校验"}</Button>}
        {canVerify && verification?.result?.repairable === true && <Button size="small" variant="primary" disabled={checking} onClick={(event) => { event.stopPropagation(); void runVerification(project.id, true); }}>{checking ? "修复中…" : "修复"}</Button>}
        <Link className="si-button si-button-small" to={`/p/${project.id}/runs`}>去配置</Link>
      </div>;
    } },
  ];

  const openProjectRuns = (row: ScheduleProjectRow) => navigate(`/p/${row.project.id}/runs`);
  return <PageFrame kind="global" scroll="table" header={<PageHeader title="项目任务" meta={mode ? `当前模式：${mode}` : undefined} />}>
    <div className="si-page si-schedules-page">
    {runtimeStatusQuery.isError && <Notice tone="error" title="计划任务运行模式读取失败。">{apiErrorMessage(runtimeStatusQuery.error, "请稍后重试。")}</Notice>}
    {runtimeStatusQuery.data?.authorization_required && typeof api.schedule.reauthorize === "function" && (
      <Notice tone="warn" action={<Button size="small" variant="primary" disabled={authorizing} onClick={() => void reauthorize()}>重新授权注册</Button>}>
        注册系统计划任务需要重新授权。
      </Notice>
    )}
    {typeof api.schedule.listOrphans === "function" && <OrphanScheduleTasks />}
    {projectsQuery.isLoading ? <EmptyState title="正在加载项目计划…">正在读取项目及其计划配置。</EmptyState>
      : projectsQuery.isError ? <ApiErrorNotice page label="项目列表加载失败。" error={projectsQuery.error} onRetry={() => void projectsQuery.refetch()} />
        : projects.length === 0 ? <EmptyState title="还没有项目">添加项目后会在这里汇总计划任务。</EmptyState>
          : <TableSection><DataTable
            tableId="schedules.projects"
            rows={pageRows}
            total={rows.length}
            columns={columns}
            query={query}
            onQueryChange={(next) => setQuery(next)}
            getRowId={(row) => row.project.id}
            onRowClick={openProjectRuns}
            height="fill"
            rowHeight={76}
            toolbar={<div className="si-schedule-filter"><span>按项目筛选</span><Select ariaLabel="按项目筛选" value={selectedProject} options={[{ value: "all", label: "全部项目" }, ...projects.map((project) => ({ value: project.id, label: project.name }))]} onValueChange={(value) => { setSelectedProject(value); setQuery((current) => ({ ...current, page: 1 })); }} /></div>}
            emptyTitle="没有找到所选项目"
            emptyDescription="请选择其他项目，或改为查看全部项目。"
          /></TableSection>}
    </div>
  </PageFrame>;
}
