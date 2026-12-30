import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams, useSearchParams } from "react-router-dom";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { EXIT, type JobName, type JobProgress, type JobResult, type JobSchedule, type RunLog, type RunLogStep, type RunnerState, type ScheduleConfig, type ScheduleRuntimeStatus, type SchedulableJob, type Weekday } from "@siteindex/shared";
import { Activity, Clipboard, FolderOpen, Pencil, Square } from "lucide-react";
import { api, apiErrorMessage } from "../api";
import { invalidateProjectDataQueries, invalidateProjectSummary, projectQueryKeys } from "../project-queries";
import { ApiErrorNotice, Button, Chip, ConfirmDialog, formatDateTime, InfoTooltip, Notice, PageFrame, Popover, ProjectHeader, ProjectTabPanel, Segmented, Select, useToast } from "../components";
import { getMediaRecoveryDisplay } from "./edm/media-recovery";
import "./runs/page.css";

const jobLabels: Record<string, string> = {
  daily: "每日同步", weekly: "每周同步", monthly: "每月同步", validate: "数据校验", readme: "刷新 README", design: "提取设计规范", "index-check": "检查 Google 索引", views: "重建视图", init: "项目初始化", media: "图片 URL 处理",
};
const taskItems: { key: SchedulableJob | "design"; hint: string; description: string }[] = [
  { key: "daily", hint: "商品与库存", description: "读取 Feed，更新 SKU、库存、日报和视图。" },
  { key: "weekly", hint: "页面、博客与 SEO", description: "读取 Sitemap，更新页面、博客和分类。" },
  { key: "monthly", hint: "站点概况与归档", description: "更新站点概况和设计规范，生成月度归档。" },
  { key: "design", hint: "站点视觉样式", description: "用浏览器打开页面，提取颜色、字体等设计规范。" },
  { key: "validate", hint: "本地文件检查", description: "逐个校验数据文件与引用。" },
  { key: "readme", hint: "项目说明", description: "刷新 README 的自动生成区块。" },
];
const weekdays: { value: Weekday; label: string }[] = [
  { value: 1, label: "一" }, { value: 2, label: "二" }, { value: 3, label: "三" }, { value: 4, label: "四" },
  { value: 5, label: "五" }, { value: 6, label: "六" }, { value: 7, label: "日" },
];
const optionLabels: { key: keyof ScheduleConfig["options"]; label: string }[] = [
  { key: "wake_to_run", label: "到点唤醒电脑执行" },
  { key: "run_if_missed", label: "错过后开机尽快补跑" },
  { key: "notify_on_failure", label: "失败时发送系统通知" },
  { key: "validate_after_sync", label: "每次同步结束后自动校验写入的文件" },
];

type ActiveRun = { runId: string; job: JobName };
type ScheduleDraft = JobSchedule;
const cloneSchedule = (schedule: ScheduleConfig): ScheduleConfig => JSON.parse(JSON.stringify(schedule)) as ScheduleConfig;

function runDuration(run: RunLog): string {
  if (!run.finished_at) return "运行中";
  const seconds = Math.max(0, Math.round((new Date(run.finished_at).getTime() - new Date(run.started_at).getTime()) / 1000));
  return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

function feedDroppedSummary(run: RunLog): { total: number; detail: string } | null {
  if (run.job !== "daily") return null;
  const dropped = [
    ["缺 SKU", run.counts?.dropped_no_id ?? 0],
    ["重复 SKU", run.counts?.dropped_duplicate ?? 0],
    ["缺价格或链接", run.counts?.dropped_missing_price_or_link ?? 0],
  ] as const;
  const included = dropped.filter(([, count]) => count > 0);
  if (!included.length) return null;
  const total = included.reduce((sum, [, count]) => sum + count, 0);
  return { total, detail: `Feed 丢弃 ${total} 条：${included.map(([label, count]) => `${label} ${count}`).join(" · ")}` };
}

const countLabels: Record<string, string> = {
  restock: "补货", out_of_stock: "缺货", price: "调价", new: "上新", removed: "下架", error: "错误", missing: "缺失",
  feed_items: "Feed 条目", written: "写入", new_sku: "新增 SKU", removed_sku: "下架 SKU", price_change: "价格变更",
  snapshot: "库存快照", active: "在售", unknown: "库存未知", stock_verified: "库存已核验", stock_verify_unavailable: "库存无法核验",
  stock_verify_deferred: "库存延后核验", feed_anomaly: "Feed 异常", dropped_no_id: "缺商品 ID", dropped_duplicate: "重复 SKU",
  dropped_missing_price_or_link: "缺价格或链接", pages: "抓取页面", errors: "错误", issues: "SEO 问题", blogs: "博客", blog: "博客",
  conflict_copy: "冲突副本", checked: "已检查", indexed: "已收录", not_indexed: "未收录", unchecked: "未检查",
  skus: "SKU", products: "商品", sku_stock: "SKU 库存", links: "内链", product_details: "商品详情", categories: "商品分类",
  sitemap_urls: "站点地图网址", crawled: "已抓取", truncated: "截断", sitemap_depth_skipped: "超出层级跳过",
  page_catalog_changed: "目录变更", catalog_gap: "目录缺口", sitemaps: "站点地图", total_urls: "网址总数", design_pages: "设计采样页面",
  screenshots: "截图", archived_files: "归档文件", archived_bytes: "归档字节", files: "文件", total: "合计", failed: "失败",
  skipped: "跳过", updated: "更新", created: "新增", warnings: "警告",
};

function runSummary(run: RunLog): string {
  if (run.job === "media") {
    const recovery = getMediaRecoveryDisplay(run);
    if (recovery.kind !== "available") {
      return recovery.kind === "legacy" ? "旧版记录未保存逐 SKU 结果" : "逐 SKU 恢复结果不完整";
    }
    const labels: Record<string, string> = {
      uploaded: "上传", reused: "复用", recorded: "记录原图 URL", skipped_has_url: "已有 URL 跳过",
      failed: "失败", unknown: "结果未知", not_started: "已确认未开始", unavailable: "无法恢复",
    };
    const counts = new Map<string, number>();
    for (const { status } of recovery.rows) counts.set(status, (counts.get(status) ?? 0) + 1);
    const summary = [...counts].map(([status, count]) => `${labels[status] ?? status} ${count}`).join(" · ");
    return [summary || "没有逐 SKU 结果", ...(run.errors ?? [])].join(" · ");
  }
  if (run.errors?.length) return run.errors.join("；");
  const counts = run.counts;
  if (!counts || !Object.keys(counts).length) return run.status === "skipped" ? "任务已跳过" : run.status === "failed" ? "任务执行失败" : "任务已完成";
  const summary = Object.entries(counts).filter(([key]) => run.job !== "daily" || !key.startsWith("dropped_")).map(([key, count]) => `${countLabels[key] ?? "其他"} ${count}`);
  const dropped = feedDroppedSummary(run);
  if (dropped) summary.push(`Feed 丢弃 ${dropped.total}`);
  return summary.join(" · ");
}

function statusLabel(status: RunLog["status"]): string {
  return status === "ok" ? "成功" : status === "partial" ? "需处理" : status === "failed" ? "失败" : "跳过";
}

function statusTone(status: RunLog["status"]): "ok" | "warn" | "danger" | "neutral" {
  return status === "ok" ? "ok" : status === "partial" ? "warn" : status === "failed" ? "danger" : "neutral";
}

function formatRunDiagnostic(run: RunLog, projectName: string): string {
  const lines = [
    `项目：${projectName}`,
    `任务：${jobLabels[run.job] ?? run.job} (${run.run_id})`,
    `状态：${statusLabel(run.status)}${run.exit_code != null ? ` (exit=${run.exit_code})` : ""}`,
    `开始：${run.started_at}`,
    `结束：${run.finished_at ?? "进行中"}`,
    `设备：${run.device_name ?? "—"}`,
  ];
  if (run.errors?.length) {
    lines.push("错误：", ...run.errors.map((err) => `- ${err}`));
  }
  return lines.join("\n");
}

function resolveOutputPath(projectPath: string, relativeOutput: string, folder: boolean): string | null {
  const sep = projectPath.includes("\\") ? "\\" : "/";
  const base = projectPath.replace(/[\\/]+$/, "");
  const parts = relativeOutput.split(/[\\/]/);
  if (parts.some((part) => !part || part === "." || part === ".." || part.includes(":"))) return null;
  if (folder) parts.pop();
  return [base, ...parts].join(sep);
}

function canForceRetry(run: RunLog): boolean {
  return run.job === "daily" && run.status === "failed" && run.exit_code === EXIT.GUARD_ABORTED;
}

function weekdaySummary(days: Weekday[] | undefined): string {
  const selected = weekdays.filter((day) => days?.includes(day.value)).map((day) => day.label).join("、");
  return selected ? `每周${selected}` : "未选择星期";
}

function triggerLabel(trigger: RunLog["trigger"]): string {
  return trigger === "schedule" ? "定时计划" : trigger === "cli" ? "命令行" : "手动执行";
}

function stepLabel(step: string, index: number): string {
  const labels: Record<string, string> = {
    ...countLabels, ...jobLabels,
    folders: "创建项目目录", config: "项目配置", skills: "安装内置 Skill", schedule: "注册定时任务",
    feed: "读取 Feed", metadata: "刷新站点信息", archive: "归档项目数据", done: "任务结束", 启动: "启动任务",
    load_project: "读取项目配置", fetch_feed: "读取 Feed", sync_products: "同步产品", sync_inventory: "同步库存",
    generate_report: "生成库存日报", rebuild_views: "重建数据视图", fetch_sitemap: "读取 Sitemap", crawl_pages: "抓取页面",
    classify_content: "识别博客与分类", extract_design: "提取设计规范", validate_files: "校验数据文件", update_readme: "更新 README",
    archive_report: "生成月度归档", check_index: "检查 Google 索引", startup: "启动任务",
  };
  return labels[step] ?? `步骤 ${index + 1}`;
}

function stepStatusLabel(status: RunLogStep["status"]): string {
  return status === "ok" ? "完成" : status === "failed" ? "失败" : "跳过";
}

function stepStatusTone(status: RunLogStep["status"]): "ok" | "danger" | "neutral" {
  return status === "ok" ? "ok" : status === "failed" ? "danger" : "neutral";
}

export function RunsPage() {
  const [searchParams] = useSearchParams();
  const focusedRunId = searchParams.get("run");
  const { id = "demo" } = useParams<{ id: string }>();
  const queryClient = useQueryClient();
  const toast = useToast();
  const projectQuery = useQuery({ queryKey: projectQueryKeys.detail(id), queryFn: () => api.projects.get(id) });
  const scheduleQuery = useQuery({ queryKey: ["schedule", id], queryFn: () => api.schedule.get(id) });
  const scheduleRuntimeQuery = useQuery({ queryKey: ["schedule-runtime"], queryFn: () => api.schedule.status ? api.schedule.status() : Promise.resolve(null) });
  const runnerQuery = useQuery({ queryKey: ["runner", id], queryFn: () => api.runner.get(id) });
  const historyQuery = useQuery({ queryKey: ["job-history", id], queryFn: () => api.jobs.history(id, 30) });
  const hasAgentActivityApi = typeof api.agentActivity?.list === "function";
  const agentActivityQuery = useQuery({
    queryKey: ["agent-activity", id],
    queryFn: () => api.agentActivity!.list(id, 30),
    enabled: hasAgentActivityApi,
  });
  const [draft, setDraft] = useState<ScheduleConfig | null>(null);
  const [activeRun, setActiveRun] = useState<ActiveRun | null>(null);
  const [progress, setProgress] = useState<JobProgress | null>(null);
  const [runResult, setRunResult] = useState<JobResult | null>(null);
  const [logsCollapsed, setLogsCollapsed] = useState(false);
  const [logs, setLogs] = useState<JobProgress[]>([]);
  const [editingScheduleJob, setEditingScheduleJob] = useState<SchedulableJob | null>(null);
  const [scheduleDialogDraft, setScheduleDialogDraft] = useState<ScheduleDraft | null>(null);
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [reauthorizingSchedule, setReauthorizingSchedule] = useState(false);
  const [claimingRunner, setClaimingRunner] = useState(false);
  const [startingJob, setStartingJob] = useState(false);
  const runningQuery = useQuery({
    queryKey: ["running-job", id],
    queryFn: () => api.jobs.running(id),
    refetchInterval: (query) => (activeRun || startingJob || query.state.data ? 1500 : 2500),
  });
  const [forceRetryTarget, setForceRetryTarget] = useState<{ projectId: string; runId: string } | null>(null);
  const forceRetryRequestInFlight = useRef(false);
  const finishedRunIds = useRef(new Set<string>());

  useEffect(() => { if (scheduleQuery.data) setDraft(cloneSchedule(scheduleQuery.data.config)); }, [scheduleQuery.data]);
  useEffect(() => { setForceRetryTarget(null); }, [id]);
  useEffect(() => {
    setActiveRun(null); setRunResult(null); setProgress(null); setLogs([]); setLogsCollapsed(false);
    finishedRunIds.current.clear();
  }, [id]);
  useEffect(() => {
    if (!runningQuery.isSuccess) return;
    const running = runningQuery.data;
    if (running && !finishedRunIds.current.has(running.runId) && running.runId !== activeRun?.runId) {
      setActiveRun({ runId: running.runId, job: running.job as JobName });
      setProgress(null); setRunResult(null); setLogs([]); setLogsCollapsed(false);
    }
    // A missing running job is not a terminal result: verify its history first.
    if (!activeRun || running?.runId === activeRun.runId) return;
    let current = true;
    void historyQuery.refetch().then(({ data }) => {
      const run = data?.find((item) => item.run_id === activeRun.runId && item.finished_at);
      if (!current || !run) return;
      finishedRunIds.current.add(run.run_id);
      setRunResult({ runId: run.run_id, job: run.job, status: run.status, exitCode: run.exit_code ?? 0, summary: runSummary(run) });
      setActiveRun((value) => value?.runId === run.run_id ? null : value);
      setProgress(null);
      void invalidateProjectDataQueries(queryClient, id);
      void invalidateProjectSummary(queryClient, id);
    });
    return () => { current = false; };
  }, [runningQuery.data, runningQuery.isSuccess, activeRun, id, queryClient]);
  useEffect(() => {
    if (!activeRun) return;
    const stopProgress = api.jobs.onProgress((event) => {
      if (event.runId !== activeRun.runId) return;
      setProgress(event);
      setLogs((current) => [...current, event].slice(-40));
    });
    const stopFinished = api.jobs.onFinished((result) => {
      if (result.runId !== activeRun.runId) return;
      finishedRunIds.current.add(result.runId);
      setRunResult(result);
      setActiveRun(null);
      setProgress(null);
      setStartingJob(false);
      if (result.status === "ok") toast.success(`${jobLabels[result.job]}已完成。`);
      else toast.error(result.summary);
      // 项目数据失效范围已包含 design、project-todos、overview、job-history 与 running-job。
      void invalidateProjectDataQueries(queryClient, id);
      void invalidateProjectSummary(queryClient, id);
    });
    return () => { stopProgress(); stopFinished(); };
  }, [activeRun, id, queryClient, toast]);

  const history = historyQuery.data ?? [];
  const lastByJob = useMemo(() => {
    const latest = new Map<JobName, RunLog>();
    for (const run of history) if (!latest.has(run.job)) latest.set(run.job, run);
    return latest;
  }, [history]);
  const forceRetryTargetRun = forceRetryTarget?.projectId === id
    ? history.find((run) => run.run_id === forceRetryTarget.runId && canForceRetry(run))
    : undefined;

  const startJob = async (job: JobName) => {
    if (!projectQuery.data || activeRun || startingJob) return;
    setStartingJob(true);
    setProgress(null); setRunResult(null); setLogs([]); setLogsCollapsed(false);
    try {
      const run = await api.jobs.run({ projectPath: projectQuery.data.summary.path, job });
      setActiveRun({ runId: run.runId, job });
      setLogs([{ runId: run.runId, projectPath: projectQuery.data.summary.path, job, pct: 0, step: "启动", level: "info", message: `${jobLabels[job]}已启动`, at: new Date().toISOString() }]);
      setStartingJob(false);
      void queryClient.invalidateQueries({ queryKey: ["running-job", id] });
      toast.info(`${jobLabels[job]}已启动，正在执行。`);
    } catch (error) {
      setStartingJob(false);
      toast.error("启动失败：" + apiErrorMessage(error, "请稍后重试"));
    }
  };

  const confirmForceRetry = async () => {
    if (forceRetryRequestInFlight.current || activeRun || startingJob) return;
    const target = forceRetryTarget;
    const sourceRun = target?.projectId === id
      ? history.find((run) => run.run_id === target.runId && canForceRetry(run))
      : undefined;
    if (!target || target.projectId !== id || !projectQuery.data || !sourceRun) { setForceRetryTarget(null); return; }
    const projectId = target.projectId;
    const projectPath = projectQuery.data.summary.path;
    forceRetryRequestInFlight.current = true;
    setStartingJob(true);
    setProgress(null); setRunResult(null); setLogs([]); setLogsCollapsed(false);
    try {
      const run = await api.jobs.run({ projectPath, job: "daily", force: true });
      setActiveRun({ runId: run.runId, job: "daily" });
      setLogs([{ runId: run.runId, projectPath, job: "daily", pct: 0, step: "启动", level: "info", message: "每日同步强制重试已启动", at: new Date().toISOString() }]);
      void queryClient.invalidateQueries({ queryKey: ["running-job", projectId] });
      toast.info("每日同步强制重试已启动，正在执行。");
    } catch (error) {
      toast.error("强制重试启动失败：" + apiErrorMessage(error, "请稍后重试"));
    } finally {
      setStartingJob(false);
      forceRetryRequestInFlight.current = false;
      setForceRetryTarget(null);
    }
  };

  const stopJob = async () => {
    if (!activeRun) return;
    try { await api.jobs.cancel(activeRun.runId); toast.success("已发送停止请求。"); }
    catch (error) { toast.error("停止失败：" + apiErrorMessage(error, "请稍后重试")); }
  };

  const openScheduleEditor = (key: SchedulableJob) => {
    if (!draft) return;
    setEditingScheduleJob(key);
    setScheduleDialogDraft({ ...draft[key], days: draft[key].days ? [...draft[key].days] : undefined });
  };

  const updateScheduleDialog = (patch: Partial<ScheduleDraft>) => {
    setScheduleDialogDraft((current) => current ? { ...current, ...patch } : current);
  };

  const toggleScheduleDialogWeekday = (day: Weekday) => {
    if (!scheduleDialogDraft) return;
    const days = scheduleDialogDraft.days ?? [];
    updateScheduleDialog({ days: days.includes(day) ? days.filter((value) => value !== day) : [...days, day].sort((a, b) => a - b) });
  };

  const saveSchedule = async (nextDraft: ScheduleConfig | null = draft): Promise<boolean> => {
    if (!nextDraft || savingSchedule) return false;
    if (nextDraft.monthly.day_of_month == null || nextDraft.monthly.day_of_month < 1 || nextDraft.monthly.day_of_month > 31) { toast.error("每月日期须在 1 到 31 之间。"); return false; }
    setSavingSchedule(true);
    try {
      const saved = await api.schedule.save(id, nextDraft);
      queryClient.setQueryData(["schedule", id], saved);
      setDraft(cloneSchedule(saved.config));
      const runner = queryClient.getQueryData<RunnerState>(["runner", id]);
      void queryClient.invalidateQueries({ queryKey: ["schedule-runtime"] });
      const message = runner && !runner.is_this_device
        ? runner.runner ? `计划已保存，将在执行设备“${runner.runner.device_name}”上运行` : "计划已保存。尚未指定执行设备，点击“改为本机”后才会注册系统计划任务"
        : saved.registered ? "计划已保存，系统计划任务已更新" : "计划已保存，系统计划任务尚未注册，请查看上方运行模式";
      if (runner && !runner.is_this_device || !saved.registered) toast.info(message);
      else toast.success(message);
      return true;
    } catch (error) { toast.error("保存失败：" + apiErrorMessage(error, "请稍后重试")); return false; }
    finally { setSavingSchedule(false); }
  };

  const missingWeekday = editingScheduleJob !== "monthly" && Boolean(scheduleDialogDraft?.enabled && !scheduleDialogDraft.days?.length);
  const saveScheduleFromDialog = async () => {
    if (!draft || !editingScheduleJob || !scheduleDialogDraft || missingWeekday) return;
    const next = { ...draft, [editingScheduleJob]: scheduleDialogDraft };
    setDraft(next);
    if (await saveSchedule(next)) { setEditingScheduleJob(null); setScheduleDialogDraft(null); }
  };

  const reauthorizeSchedule = async () => {
    if (!api.schedule.reauthorize || reauthorizingSchedule) return;
    setReauthorizingSchedule(true);
    try {
      const status = await api.schedule.reauthorize();
      queryClient.setQueryData<ScheduleRuntimeStatus>(["schedule-runtime"], status);
      if (status.authorization_required) toast.info("授权尚未完成，请在系统提示中完成授权后重试。");
      else toast.success("已重新授权注册。");
    } catch (error) {
      toast.error("重新授权失败：" + apiErrorMessage(error, "请稍后重试"));
    } finally {
      setReauthorizingSchedule(false);
    }
  };

  const claimRunner = async () => {
    if (claimingRunner) return;
    setClaimingRunner(true);
    try {
      queryClient.setQueryData(["runner", id], await api.runner.claim(id));
      // 认领后系统计划任务会重新注册，刷新注册状态与运行模式，避免显示旧状态
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["schedule", id] }),
        queryClient.invalidateQueries({ queryKey: ["schedule-runtime"] }),
        invalidateProjectSummary(queryClient, id),
      ]);
      toast.success("本机已设为此项目的执行设备。");
    } catch (error) {
      // 认领可能已写入、只是系统计划任务注册失败，刷新状态以显示真实结果
      void queryClient.invalidateQueries({ queryKey: ["runner", id] });
      void queryClient.invalidateQueries({ queryKey: ["schedule", id] });
      void queryClient.invalidateQueries({ queryKey: ["schedule-runtime"] });
      void invalidateProjectSummary(queryClient, id);
      toast.error(apiErrorMessage(error, "设置执行设备失败，请稍后重试"));
    }
    finally { setClaimingRunner(false); }
  };

  const requestedJob = searchParams.get("job");
  const initialJob = requestedJob && Object.hasOwn(jobLabels, requestedJob) ? requestedJob : "all";
  const [historyJob, setHistoryJob] = useState(initialJob);
  const [activeTab, setActiveTab] = useState<"tasks" | "history" | "agent">(() => focusedRunId || initialJob !== "all" ? "history" : "tasks");
  useEffect(() => {
    setHistoryJob(initialJob);
    if (focusedRunId || initialJob !== "all") setActiveTab("history");
  }, [id, focusedRunId, initialJob]);
  const visibleHistory = historyJob === "all" ? history : history.filter((run) => run.job === historyJob);

  if (projectQuery.isLoading) return <div className="si-page-loading" role="status">正在加载项目信息…</div>;
  if (projectQuery.isError || !projectQuery.data) return <ApiErrorNotice page label="项目运行页面加载失败。" error={projectQuery.error} onRetry={() => void projectQuery.refetch()} />;
  const project = projectQuery.data.summary;
  const scheduleState = scheduleQuery.data;
  const runnerState: RunnerState | undefined = runnerQuery.data;
  const idle = !activeRun && !startingJob && !runResult && !runningQuery.isError;
  const openOutput = async (relative: string, folder: boolean) => {
    const path = resolveOutputPath(project.path, relative, folder);
    if (!path) { toast.error("产出路径无效，无法打开。"); return; }
    try {
      await api.shell.openPath(path);
      toast.success(folder ? "已打开产出所在文件夹。" : "已打开产出文件。");
    } catch (cause) { toast.error(apiErrorMessage(cause, folder ? "打开文件夹失败。" : "打开文件失败。")); }
  };
  const plan = scheduleQuery.isSuccess ? draft : null;

  return <DialogPrimitive.Root open={Boolean(editingScheduleJob)} onOpenChange={(open) => { if (!open) { setEditingScheduleJob(null); setScheduleDialogDraft(null); } }}>
    <PageFrame kind="project" scroll="content" header={<ProjectHeader project={project} activeTab="runs" hasTabPanel actions={<Popover align="end" trigger={<Button variant="primary" disabled={Boolean(activeRun) || startingJob}>立即运行</Button>}><div className="si-runs-job-menu">{taskItems.map(({ key: job }) => <PopoverPrimitive.Close asChild key={job}><Button variant="quiet" onClick={() => void startJob(job)}>{jobLabels[job]}</Button></PopoverPrimitive.Close>)}</div></Popover>} />}>
    <div className="si-page si-runs-page si-runs-page-v2">
      <ProjectTabPanel projectId={project.id} tab="runs">
      <div className="si-runs-tabs">
        <Segmented
          value={activeTab}
          options={[
            { value: "tasks", label: "任务与计划" },
            { value: "history", label: "运行历史" },
            { value: "agent", label: "Agent 活动" },
          ]}
          onChange={setActiveTab}
          ariaLabel="抓取任务板块"
        />
      </div>
      {activeTab !== "tasks" && activeRun && progress && <Notice tone="info" title={`${jobLabels[activeRun.job]}进行中`}>{progress.pct}% · {progress.message}</Notice>}

      {activeTab === "tasks" && <>
        {!idle && <div className={`si-run-state${activeRun || startingJob ? " is-running" : runResult?.status === "failed" ? " is-failed" : ""}`} aria-live="polite">
          <div className="si-run-state-heading"><div><span className="si-run-state-eyebrow">当前运行状态</span><strong>{activeRun ? jobLabels[activeRun.job] : startingJob ? "正在启动任务…" : runResult ? jobLabels[runResult.job] : "运行状态未知"}</strong></div>
            {activeRun || startingJob ? <Chip tone="info">{activeRun ? "运行中" : "启动中"}</Chip> : runResult ? <Chip tone={statusTone(runResult.status)}>{statusLabel(runResult.status)}</Chip> : null}
            {activeRun && <Button size="small" onClick={() => void stopJob()} icon={<Square size={12} />}>停止</Button>}
          </div>
          {activeRun ? <>
            <div className="si-run-state-progress-label"><span>{progress?.step ? `第 ${Math.max(1, [...new Set(logs.map((item) => item.step).filter((step): step is string => Boolean(step) && step !== "启动"))].indexOf(progress.step) + 1)} 步 · ${stepLabel(progress.step, 0)}` : "正在等待步骤进度"}</span><strong>{progress?.pct == null ? "进度计算中" : `${progress.pct}%`}</strong></div>
            <div className={`si-run-state-progress${progress?.pct == null ? " is-indeterminate" : ""}`} role="progressbar" aria-label="任务进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress?.pct ?? undefined}><span style={{ width: progress?.pct == null ? undefined : `${Math.max(0, Math.min(100, progress.pct))}%` }} /></div>
            <p className="si-run-state-message">{progress?.message ?? "任务已启动，正在等待执行设备反馈。"}</p>
          </> : startingJob ? <><div className="si-run-state-progress-label"><span>正在连接执行设备</span><strong>启动中</strong></div><div className="si-run-state-progress is-indeterminate" role="progressbar" aria-label="正在启动任务"><span /></div></> : <p className="si-run-state-message">{runResult?.summary ?? (runningQuery.isError ? "运行状态暂时无法确认。" : "可在下方任务行点击「运行」，或从页头选择「立即运行」。")}</p>}
          {runningQuery.isError && <ApiErrorNotice className="si-runs-inline-error" label="当前运行状态读取失败。" error={runningQuery.error} onRetry={() => void runningQuery.refetch()} />}
        </div>}
        {(activeRun || startingJob || logs.length > 0) && <div className="si-run-console">
          {!activeRun && !startingJob && <div className="si-run-console-actions">
            <Button size="small" aria-expanded={!logsCollapsed} onClick={() => setLogsCollapsed(!logsCollapsed)}>{logsCollapsed ? "展开日志" : "收起日志"}</Button>
            <Button size="small" onClick={() => setLogs([])}>清空日志</Button>
          </div>}
          {!logsCollapsed && <div className="si-run-log-list" role="log" aria-label="运行日志" aria-live="polite" aria-relevant="additions text">
            {logs.length ? logs.map((event, index) => <div key={`${event.runId}-${index}`} className={`si-run-log si-run-log-${event.level}`}><code>{formatDateTime(event.at)}</code><span>{event.message}</span>{event.step && <small>{stepLabel(event.step, index)}</small>}</div>) : <p>正在等待日志输出…</p>}
          </div>}
        </div>}
        <section className="si-runs-block si-runs-schedule">
          <div className="si-runs-block-heading"><div className="si-runs-heading-with-info"><h2>任务与定时调度</h2><InfoTooltip label="任务与定时调度说明" content="运行只执行一次。编辑计划可调整执行时间，唤醒、补跑和失败通知可在高级计划选项中设置。" /></div>
            <div className="si-schedule-mode"><span>运行模式</span>{scheduleRuntimeQuery.isLoading ? <span className="si-muted">正在读取…</span> : scheduleRuntimeQuery.isError ? <ApiErrorNotice className="si-schedule-runtime-error" label="运行模式读取失败。" error={scheduleRuntimeQuery.error} onRetry={() => void scheduleRuntimeQuery.refetch()} /> : <Chip tone={scheduleRuntimeQuery.data?.mode === "system" ? "ok" : "neutral"}>{scheduleRuntimeQuery.data?.mode === "system" ? "系统计划任务" : scheduleRuntimeQuery.data?.mode === "resident" ? "软件常驻（关闭后不执行）" : "不可用"}</Chip>}</div>
          </div>
          {scheduleRuntimeQuery.data?.authorization_required && <div className="si-schedule-auth-banner"><span>需要授权才能注册系统计划任务。</span><Button size="small" disabled={!api.schedule.reauthorize || reauthorizingSchedule} onClick={() => void reauthorizeSchedule()}>{reauthorizingSchedule ? "授权中…" : "重新授权注册"}</Button></div>}
          <div className="si-schedule-plan-status" data-testid="runs-schedule-plan-status">
            {scheduleQuery.isError
              ? <ApiErrorNotice label="定时计划加载失败。" error={scheduleQuery.error} onRetry={() => void scheduleQuery.refetch()} />
              : !scheduleState || !plan ? <span role="status">正在加载定时计划…</span>
              : <Chip tone={scheduleState.registered ? "ok" : "warn"}>{scheduleState.registered ? "已注册到任务计划程序" : "尚未注册"}</Chip>}
            <div className="si-runs-device-inline">
              {runnerQuery.isLoading ? <span className="si-muted">正在读取执行设备…</span> : runnerQuery.isError || !runnerState ? <ApiErrorNotice className="si-runs-inline-error" label="执行设备信息加载失败。" error={runnerQuery.error} onRetry={() => void runnerQuery.refetch()} /> : <>
                <Activity size={16} aria-hidden="true" /><span>计划执行设备：<strong>{runnerState.runner?.device_name ?? "尚未指定"}{runnerState.is_this_device ? "（本机）" : ""}</strong></span>
                {!runnerState.is_this_device && <Button size="small" disabled={claimingRunner} onClick={() => void claimRunner()}>{claimingRunner ? "设置中…" : "改为本机"}</Button>}
              </>}
            </div>
          </div>
          <div className="si-schedule-rows">{taskItems.map(({ key, hint, description }) => {
            const title = jobLabels[key];
            const last = lastByJob.get(key);
            const jobSchedule = key !== "design" ? plan?.[key] : null;
            const nextRun = scheduleState?.next_runs.find(run => run.job === key)?.at;
            return <article className="si-schedule-row" data-testid={`runs-schedule-row-${key}`} key={key}>
              <div className="si-schedule-row-title">
                <div className="si-runs-heading-with-info"><strong>{title}</strong><InfoTooltip label={`${title}说明`} content={description} /></div>
                <small>{hint}</small>
              </div>
              <div className="si-schedule-row-meta">
                {key === "design" ? <Chip tone="neutral">按需手动</Chip> : jobSchedule ? <>
                  <Chip tone={jobSchedule.enabled ? "ok" : "neutral"}>{jobSchedule.enabled ? "已启用" : "已停用"}</Chip>
                  <span>{key === "monthly" ? `每月 ${jobSchedule.day_of_month ?? 1} 日 ${jobSchedule.time}` : `${weekdaySummary(jobSchedule.days)} · ${jobSchedule.time}`}</span>
                  <span>下次：{jobSchedule.enabled ? nextRun ? formatDateTime(nextRun) : "等待计算" : "—"}</span>
                </> : <span>{scheduleQuery.isError ? "计划读取失败" : "正在读取计划…"}</span>}
                <span>{historyQuery.isError ? "上次运行：无法读取" : last ? `上次运行：${statusLabel(last.status)}` : historyQuery.isLoading ? "正在读取上次运行…" : "尚未运行"}</span>
              </div>
              <div className="si-schedule-row-actions">
                <Button size="small" aria-label={`运行${title}`} disabled={Boolean(activeRun) || startingJob} onClick={() => void startJob(key)}>运行</Button>
                {key !== "design" && <Button size="small" icon={<Pencil size={13} />} disabled={!plan} onClick={() => openScheduleEditor(key)}>编辑计划</Button>}
              </div>
            </article>;
          })}</div>
          {plan &&
            <details className="si-schedule-options-details"><summary>高级计划选项</summary><div className="si-schedule-options">{optionLabels.map((option) => <label key={option.key}><input type="checkbox" checked={plan.options[option.key]} onChange={(event) => setDraft((current) => current ? { ...current, options: { ...current.options, [option.key]: event.target.checked } } : current)} /><span>{option.label}</span></label>)}</div><div className="si-schedule-actions"><Button variant="primary" disabled={savingSchedule} onClick={() => void saveSchedule()}>{savingSchedule ? "保存中…" : "保存计划"}</Button></div></details>
          }
        </section>
      </>}

      {activeTab === "history" && <section className="si-runs-block si-runs-history">
        <div className="si-runs-block-heading"><h2>运行历史</h2>
          <div className="si-run-history-actions">
            <Select ariaLabel="任务类型" value={historyJob} onValueChange={setHistoryJob}
              options={[{ value: "all", label: "全部任务" }, ...Object.entries(jobLabels).map(([value, label]) => ({ value, label }))]} />
            <Button size="small" onClick={() => void historyQuery.refetch()}>刷新</Button>
          </div>
        </div>
        {historyQuery.isLoading ? <div className="si-query-loading" role="status">正在加载运行历史…</div> : historyQuery.isError ? <ApiErrorNotice label="运行历史加载失败。" error={historyQuery.error} onRetry={() => void historyQuery.refetch()} /> : visibleHistory.length ? <div className="si-run-history-list">
          {visibleHistory.map((run) => <details className="si-run-history-item" data-testid={`runs-history-entry-${run.run_id}`} key={`${run.run_id}:${focusedRunId ?? ""}`} open={run.run_id === focusedRunId ? true : undefined}>
            <summary><span className="si-run-history-time">{formatDateTime(run.started_at)}</span><strong>{jobLabels[run.job]}</strong><span className="si-run-history-trigger">{triggerLabel(run.trigger)}</span><Chip tone={statusTone(run.status)}>{statusLabel(run.status)}</Chip><span className="si-run-history-duration">{runDuration(run)}</span><span className="si-run-history-summary">{runSummary(run)}</span></summary>
            <div className="si-run-history-detail"><div className="si-run-history-context"><span>执行设备：{run.device_name ?? "—"}</span><span>结束：{run.finished_at ? formatDateTime(run.finished_at) : "进行中"}</span></div>
              {feedDroppedSummary(run) && <div className="si-run-history-context"><span>{feedDroppedSummary(run)?.detail}</span></div>}
              {run.steps?.length ? <ol className="si-run-history-steps">{run.steps.map((step, index) => <li key={`${step.key}-${index}`} className={`is-${step.status}`}><span className="si-run-step-number">{index + 1}</span><div><strong>{stepLabel(step.key, index)}</strong>{step.message && <p>{step.message}</p>}</div><Chip tone={stepStatusTone(step.status)}>{stepStatusLabel(step.status)}</Chip></li>)}</ol> : <p className="si-run-history-empty">这条记录没有返回分步结果。</p>}
              {run.errors?.length ? <div className="si-run-history-errors"><strong>失败原因</strong>{run.errors.map((error, index) => <p key={index}>{error}</p>)}</div> : null}
              <div className="si-run-history-actions">
                {run.finished_at && run.status === "failed" && taskItems.some(({ key }) => key === run.job) &&
                  <Button size="small" disabled={Boolean(activeRun) || startingJob} onClick={() => { setActiveTab("tasks"); void startJob(run.job); }}>重新运行</Button>}
                {canForceRetry(run) && <Button size="small" disabled={Boolean(activeRun) || startingJob} onClick={() => setForceRetryTarget({ projectId: id, runId: run.run_id })}>强制重试</Button>}
                {(run.status === "failed" || run.status === "partial") && (
                  <Button
                    size="small"
                    icon={<Clipboard size={13} />}
                    onClick={() => {
                      void api.shell.copyText(formatRunDiagnostic(run, project.name))
                        .then(() => toast.success("已复制运行诊断信息。"))
                        .catch((cause) => toast.error(apiErrorMessage(cause, "复制诊断信息失败。")));
                    }}
                  >
                    复制诊断
                  </Button>
                )}
              </div>
            </div>
          </details>)}
        </div> : <div className="si-run-history-empty-state"><strong>{historyJob === "all" ? "还没有运行记录" : "最近记录中没有此类任务"}</strong><span>手动执行或等待定时任务后，记录会显示在这里。</span></div>}
      </section>}

      {activeTab === "agent" && <section className="si-runs-block si-runs-agent-activity">
        <div className="si-runs-block-heading">
          <div><h2>Agent 活动</h2></div>
          {hasAgentActivityApi && <Button size="small" onClick={() => void agentActivityQuery.refetch()}>刷新</Button>}
        </div>
        {!hasAgentActivityApi ? (
          <div className="si-run-history-empty-state">
            <strong>当前运行环境未启用 Agent 活动读取</strong>
            <span>通过 CLI 运行 <code>siteindex agent log</code> 上报的记录将在桌面端接入后显示。</span>
          </div>
        ) : agentActivityQuery.isLoading ? (
          <div className="si-query-loading" role="status">正在加载 Agent 活动…</div>
        ) : agentActivityQuery.isError ? (
          <ApiErrorNotice label="Agent 活动加载失败。" error={agentActivityQuery.error} onRetry={() => void agentActivityQuery.refetch()} />
        ) : (agentActivityQuery.data?.length ?? 0) > 0 ? (
          <div className="si-run-history-list">
            {(agentActivityQuery.data ?? []).map((entry) => (
              <article className="si-schedule-row" key={entry.id} data-testid={`agent-activity-${entry.id}`}>
                <div className="si-schedule-row-title">
                  <strong>{entry.task}</strong>
                  <small>{entry.agent} · {formatDateTime(entry.recorded_at)}</small>
                  {entry.outputs.length > 0 && (
                    <div className="si-agent-activity-outputs">
                      {entry.outputs.map((relPath) => (
                        <div key={relPath} className="si-agent-activity-output-row">
                          <code>{relPath}</code>
                          <Button size="small" onClick={() => void openOutput(relPath, false)}>打开文件</Button>
                          <Button size="small" icon={<FolderOpen size={13} />} onClick={() => void openOutput(relPath, true)}>打开所在文件夹</Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </article>
            ))}
          </div>
        ) : (
          <div className="si-run-history-empty-state">
            <strong>尚无 Agent 活动记录</strong>
            <span>当外部 Agent 执行 <code>siteindex agent log</code> 上报任务与产出路径后，记录会显示在这里。</span>
          </div>
        )}
      </section>}
      </ProjectTabPanel>

      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="si-runs-dialog-overlay" />
        <DialogPrimitive.Content className="si-runs-dialog">
          <div className="si-runs-dialog-heading"><DialogPrimitive.Title>{editingScheduleJob ? `编辑${jobLabels[editingScheduleJob]}计划` : "编辑计划"}</DialogPrimitive.Title><DialogPrimitive.Close asChild><Button size="small" aria-label="关闭计划编辑">关闭</Button></DialogPrimitive.Close></div>
          <DialogPrimitive.Description>修改完成后保存一次，即更新该项目的计划任务。</DialogPrimitive.Description>
          {editingScheduleJob && scheduleDialogDraft && <>
            <label className="si-schedule-dialog-enabled"><input type="checkbox" checked={scheduleDialogDraft.enabled} onChange={(event) => updateScheduleDialog({ enabled: event.target.checked })} /><span>启用此任务</span></label>
            {editingScheduleJob === "monthly" ? <label className="si-schedule-dialog-month">每月 <input aria-label="每月几号" type="number" min={1} max={31} value={scheduleDialogDraft.day_of_month ?? 1} onChange={(event) => updateScheduleDialog({ day_of_month: Number(event.target.value) })} /> 日</label> : <div className="si-weekday-picker" role="group" aria-label="执行星期">{weekdays.map((day) => <button type="button" key={day.value} aria-pressed={scheduleDialogDraft.days?.includes(day.value) ?? false} className={scheduleDialogDraft.days?.includes(day.value) ? "active" : ""} onClick={() => toggleScheduleDialogWeekday(day.value)}>{day.label}</button>)}</div>}
            {missingWeekday && <span role="alert">请至少选择一个执行星期。</span>}
            <label className="si-schedule-dialog-time">执行时间<input aria-label="执行时间" type="time" value={scheduleDialogDraft.time} onChange={(event) => updateScheduleDialog({ time: event.target.value })} /></label>
          </>}
          <div className="si-runs-dialog-actions"><DialogPrimitive.Close asChild><Button type="button">取消</Button></DialogPrimitive.Close><Button variant="primary" disabled={savingSchedule || !scheduleDialogDraft || missingWeekday} onClick={() => void saveScheduleFromDialog()}>{savingSchedule ? "保存中…" : "保存计划"}</Button></div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
      <ConfirmDialog
        open={Boolean(forceRetryTargetRun)}
        onOpenChange={(open) => { if (!open && !forceRetryRequestInFlight.current) setForceRetryTarget(null); }}
        title="确认强制重试？"
        description="本次将忽略商品消失比例保护，可能按项目现有配置将商品记为缺货或下架。只重试当前项目的每日同步，其他校验和锁定仍会执行。"
        cancelLabel="取消"
        confirmLabel={startingJob ? "正在启动…" : "确认强制重试"}
        tone="danger"
        onConfirm={confirmForceRetry}
      />
    </div>
    </PageFrame>
  </DialogPrimitive.Root>;
}
