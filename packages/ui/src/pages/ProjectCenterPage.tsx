import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import * as Dialog from "@radix-ui/react-dialog";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { FolderOpen, MoreHorizontal, Plus } from "lucide-react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import type { CreateWorkspaceOnlyInput, Kpi, ListQuery, ProjectSummary, RunLog, SeoIssue, WorkspaceCreateInput } from "@siteindex/shared";
import { api, apiErrorMessage, isMockApi } from "../api";
import { invalidateProjectSummary, projectQueryKeys } from "../project-queries";
import { ApiErrorNotice, Button, Chip, ConfirmDialog, DataTable, Drawer, DrawerFooter, DrawerKeyValueList, DrawerList, DrawerSection, DrawerState, EmptyState, formatDateTime, InfoTooltip, Input, InputWithAction, KpiCard, Notice, PageFrame, PageHeader, SearchInput, Segmented, Select, TableToolbar, useToast } from "../components";
import { sortRows } from "../components/utils";
import { RunMenu, ScheduleTable, useScheduler } from "./project-center/schedules";
import { feedConfigurationStatus, projectWarningAction } from "./project-center/feed-action";
import { WorkspaceImportCheckDialog } from "./project-center/workspace-import-dialog";
import { WorkspaceUpdateDialog } from "../components/workspace-update-dialog";
import { workspaceDirectoryTree, workspacePathJoin } from "./new-project/workspace-preview";
import { getWorkspaceCapabilities } from "./workspace-capabilities";

type ScheduleVerification = {
  state: "ok" | "unregistered" | "path_mismatch" | "orphaned" | "error";
  message?: string;
  repaired?: boolean;
};

type ScheduleVerificationDisplay = { state: "pending" } | { state: "complete"; result: ScheduleVerification } | { state: "error"; message: string };

const jobNames: Record<string, string> = {
  init: "初始化项目", media: "处理图片", daily: "每日同步", weekly: "每周同步", monthly: "每月归档", validate: "数据校验",
  readme: "刷新 README", design: "提取设计规范", "index-check": "检查收录", views: "更新视图",
};

const platformNames: Record<ProjectSummary["platform"], string> = {
  magento: "Magento", wordpress: "WordPress", woocommerce: "WooCommerce", shopify: "Shopify", other: "其他平台",
};

function statusLabel(project: ProjectSummary): string {
  if (project.sync.state === "ok") return "同步成功";
  if (project.sync.state === "running") return "同步中";
  if (project.sync.state === "failed") return "同步失败";
  if (project.sync.state === "never") return "待配置";
  return "部分同步";
}

function projectWarning(project: ProjectSummary): { tone: "warn" | "danger"; lines: string[] } | null {
  const lines = project.warnings.filter((line) => project.storage_location !== "known_cloud_sync" || !/云同步目录|第三方同步目录/.test(line));
  const stale = project.sync.at !== null && Date.now() - new Date(project.sync.at).getTime() > 36 * 60 * 60 * 1000;
  if (stale) lines.unshift("超过 36 小时未同步");
  if (project.sync.state === "failed") lines.unshift("最近一次同步失败");
  if (lines.length === 0 && project.attention === 0 && project.sync.state !== "partial") return null;
  if (lines.length === 0 && project.attention === 0) lines.push("有数据待处理");
  return { tone: project.sync.state === "failed" ? "danger" : "warn", lines };
}

function formatSyncTime(value: string | null): string {
  if (!value) return "尚未同步";
  return formatDateTime(value);
}

function formatRunTime(value: string): string {
  return formatDateTime(value);
}

function formatRunMessage(message: string) {
  return message.replaceAll("unknown 库存", "待确认库存");
}

function runSummary(run: RunLog): string {
  if (run.errors?.length) return formatRunMessage(run.errors[0] ?? "有错误需要处理");
  const counts = run.counts;
  if (!counts || Object.keys(counts).length === 0) return run.status === "ok" ? "无变化" : "运行已结束";
  const labels: Record<string, string> = { unknown: "待确认库存", restock: "到货", out_of_stock: "缺货", oos: "缺货", price: "调价", new: "上新", removed: "移除" };
  return Object.entries(counts).slice(0, 4).map(([name, count]) => (name === "restock" ? "+" : name === "out_of_stock" || name === "oos" ? "−" : "") + count + " " + (labels[name] ?? name)).join(" · ");
}

type ProjectRunLog = RunLog & {
  project_id: string;
  project_name: string;
};

function formatRunDiagnosticText(run: ProjectRunLog): string {
  const lines = [
    `项目：${run.project_name} (${run.project_id})`,
    `任务：${jobNames[run.job] ?? run.job} (${run.run_id})`,
    `状态：${run.status}${run.exit_code != null ? ` (exit=${run.exit_code})` : ""}`,
    `开始：${run.started_at}`,
    `结束：${run.finished_at ?? "进行中"}`,
    `设备：${run.device_name ?? "本机"}`,
  ];
  if (run.errors?.length) {
    lines.push("错误：", ...run.errors.map((err) => `- ${err}`));
  }
  return lines.join("\n");
}

function RunDetail({ run, onCopyDiagnostic }: { run: ProjectRunLog; onCopyDiagnostic: (run: ProjectRunLog) => void }) {
  const statusText = run.status === "ok" ? "成功" : run.status === "partial" ? "部分完成" : run.status === "failed" ? "失败" : "已跳过";
  const showCopy = run.status === "failed" || run.status === "partial";
  return (
    <div className="si-drawer-stack">
      <DrawerSection
        title="运行信息"
        actions={showCopy ? <Button size="small" onClick={() => onCopyDiagnostic(run)}>复制诊断</Button> : undefined}
      >
        <DrawerKeyValueList items={[
          { label: "项目", value: run.project_name },
          { label: "任务", value: jobNames[run.job] ?? run.job },
          { label: "开始时间", value: formatDateTime(run.started_at) },
          { label: "结束时间", value: run.finished_at ? formatDateTime(run.finished_at) : "仍在运行" },
          { label: "执行设备", value: run.device_name ?? "本机" },
          { label: "结果", value: statusText },
        ]} />
      </DrawerSection>
      {run.errors && run.errors.length > 0 && (
        <DrawerSection title="错误记录" meta={`${run.errors.length} 条`}>
          <DrawerList
            ariaLabel="运行错误列表"
            items={run.errors.map((error, index) => ({
              key: `${index}-${error.slice(0, 24)}`,
              primary: formatRunMessage(error),
            }))}
          />
        </DrawerSection>
      )}
    </div>
  );
}

function ProjectActionsMenu({
  project, onRemove, onImportCheck, onUpdateDirectory, canRemove, canImportCheck, canUpdateDirectory,
}: {
  project: ProjectSummary;
  onRemove: (project: ProjectSummary) => void;
  onImportCheck: (project: ProjectSummary) => void;
  onUpdateDirectory: (project: ProjectSummary) => void;
  canRemove: boolean;
  canImportCheck: boolean;
  canUpdateDirectory: boolean;
}) {
  const [open, setOpen] = useState(false);
  return <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
    <PopoverPrimitive.Trigger asChild>
      <button type="button" className="si-project-more" aria-label={`${project.name}更多操作`} aria-expanded={open} title="更多操作">
        <MoreHorizontal size={17} aria-hidden="true" />
      </button>
    </PopoverPrimitive.Trigger>
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content className="si-popover-content si-project-action-menu" align="end" sideOffset={6}>
        {canImportCheck && <button type="button" className="si-project-menu-action" onClick={() => { setOpen(false); onImportCheck(project); }}>识别并检查工作区</button>}
        {canUpdateDirectory && <button type="button" className="si-project-menu-action" onClick={() => { setOpen(false); onUpdateDirectory(project); }}>更新项目 Skill</button>}
        {canRemove && <button type="button" className="si-project-menu-action is-danger" onClick={() => { setOpen(false); onRemove(project); }}>移除项目</button>}
        <PopoverPrimitive.Arrow className="si-popover-arrow" />
      </PopoverPrimitive.Content>
    </PopoverPrimitive.Portal>
  </PopoverPrimitive.Root>;
}

function scheduleVerificationLabel(check: ScheduleVerificationDisplay): string {
  if (check.state === "pending") return "正在校验系统计划任务…";
  if (check.state === "error") return "系统计划任务校验失败：" + check.message;
  const labels: Record<ScheduleVerification["state"], string> = {
    ok: "已注册",
    unregistered: "未注册",
    path_mismatch: "路径不一致",
    orphaned: "路径不存在",
    error: "校验失败",
  };
  return "系统计划任务：" + labels[check.result.state] + (check.result.message ? " · " + check.result.message : "");
}

function ProjectRow({
  project, onOpenFolder, onRemove, onImportCheck, onUpdateDirectory, canImportCheck, canUpdateDirectory, scheduleVerification,
}: {
  project: ProjectSummary;
  onOpenFolder: (path: string) => void;
  onRemove: (project: ProjectSummary) => void;
  onImportCheck: (project: ProjectSummary) => void;
  onUpdateDirectory: (project: ProjectSummary) => void;
  canImportCheck: boolean;
  canUpdateDirectory: boolean;
  scheduleVerification?: ScheduleVerificationDisplay;
}) {
  const detailQuery = useQuery({ queryKey: projectQueryKeys.detail(project.id), queryFn: () => api.projects.get(project.id) });
  const knownCloudSync = project.storage_location === "known_cloud_sync";
  const warning = projectWarning(project);
  const crawl = detailQuery.data?.config.crawl;
  const feedStatus = feedConfigurationStatus(crawl?.feed_url, crawl?.auto_collect_products);
  const warningAction = projectWarningAction(project, feedStatus);
  const showFeed = warningAction === "feed" && !knownCloudSync;
  const showWarning = warning !== null || showFeed;
  const warningLines = warning?.lines ?? [];
  if (showFeed && !warningLines.some((line) => /feed/i.test(line))) warningLines.push("尚未配置有效的商品 Feed。");
  const canImportCheckForProject = canImportCheck && !knownCloudSync;
  const canUpdateDirectoryForProject = canUpdateDirectory && !knownCloudSync;
  const chips = [
    ["到货", project.today.restock], ["缺货", project.today.oos], ["调价", project.today.price],
    ["上新", project.today.new], ["移除", project.today.removed],
  ] as const;
  return (
    <article className={"si-project-row" + (showWarning ? " is-warning" : "")}>
      <div className="si-project-row-main">
        <div className="si-project-row-identity">
          <div className="si-project-row-title-line">
            <Link to={"/p/" + project.id} className="si-project-title">{project.name}</Link>
            <Chip tone={statusTone(project.sync.state)}>{statusLabel(project)}</Chip>
          </div>
          <span className="si-project-domain">{project.domain} · {platformNames[project.platform]}</span>
        </div>
        {project.sync.state !== "never" ? (
          <div className="si-project-row-metrics">
            <div className="si-project-row-stat">
              <span>SKU / 产品</span>
              <strong>{project.sku_count.toLocaleString("zh-CN")} / {project.product_count.toLocaleString("zh-CN")}</strong>
            </div>
            <div className="si-project-row-stat">
              <span>有货率</span>
              <strong>{project.online_rate === null ? "—" : (project.online_rate * 100).toFixed(1) + "%"}</strong>
            </div>
            <div className="si-project-row-stat">
              <span>博客</span>
              <strong>{project.blog_count}</strong>
            </div>
            <div className="si-project-row-changes" aria-label="今日库存变化">
              {chips.filter(([, count]) => count > 0).map(([label, count]) => (
                <Chip key={label} tone={label === "缺货" ? "danger" : label === "到货" ? "ok" : "neutral"}>{label}{label === "到货" ? " +" : " "}{count}</Chip>
              ))}
              {chips.every(([, count]) => count === 0) && <span className="si-muted">今日无变化</span>}
            </div>
          </div>
        ) : (
          <div className="si-project-row-metrics">
            <span className="si-muted">尚未完成首次同步</span>
          </div>
        )}
        <div className="si-project-row-meta">
          <span>最近同步 {formatSyncTime(project.sync.at)}</span>
          <span>执行设备 {project.runner_device ?? "—"}</span>
        </div>
        <div className="si-project-card-actions">
          {!knownCloudSync && <RunMenu project={project} />}
          <Button size="small" icon={<FolderOpen size={14} />} onClick={() => onOpenFolder(project.path)}>打开文件夹</Button>
          {(typeof api.projects.remove === "function" || canImportCheckForProject || canUpdateDirectoryForProject) && <ProjectActionsMenu
            project={project}
            onRemove={onRemove}
            onImportCheck={onImportCheck}
            onUpdateDirectory={onUpdateDirectory}
            canRemove={typeof api.projects.remove === "function"}
            canImportCheck={canImportCheckForProject}
            canUpdateDirectory={canUpdateDirectoryForProject}
          />}
        </div>
      </div>
      {knownCloudSync && <Notice className="si-project-storage-notice" tone="warn" title="已识别第三方同步目录 · 只读">当前版本仅支持查看。需要继续操作时，请手动复制到本机存储后重新添加；SiteIndex 不会自动迁移或删除项目文件。</Notice>}
      {scheduleVerification && <p className={"si-project-schedule-verification" + (scheduleVerification.state === "error" || (scheduleVerification.state === "complete" && scheduleVerification.result.state === "error") ? " is-error" : "")} role="status">{scheduleVerificationLabel(scheduleVerification)}</p>}
      {showWarning && <div className={"si-project-warning si-project-warning-" + (warning?.tone ?? "warn")}>
        <div>
          {warningLines.map((line) => <span key={line}>{line}</span>)}
          {project.attention > 0 && <Link to={`/p/${project.id}/seo`}>{project.attention} 条 SEO 问题待处理</Link>}
          {detailQuery.isError && <small>{apiErrorMessage(detailQuery.error, "暂时无法读取 Feed 配置。")}</small>}
        </div>
        <div className="si-project-warning-actions">
          {showFeed && <Link to={"/p/" + project.id + "/settings/config?section=source"}>填写 feed</Link>}
          {warningAction === "runs" && !knownCloudSync && <Link to={"/p/" + project.id + "/runs"}>{project.sync.state === "never" ? "立即同步" : project.sync.state === "failed" || project.sync.state === "partial" ? "查看运行问题" : "查看运行记录"}</Link>}
          {warningAction === "project" && warningLines.length > 0 && <Link to={"/p/" + project.id}>查看项目</Link>}
        </div>
      </div>}
    </article>
  );
}

function AddExistingDialog({ open, onOpenChange, onAdded, returnFocusRef }: { open: boolean; onOpenChange: (open: boolean) => void; onAdded: (project: ProjectSummary) => void; returnFocusRef: { current: HTMLElement | null } }) {
  const toast = useToast();
  const [path, setPath] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting.current) return;
    if (!path.trim()) { setError("请输入项目文件夹路径。"); return; }
    submitting.current = true;
    setSaving(true);
    setError("");
    try {
      const project = await api.projects.addExisting(path.trim());
      onAdded(project);
      toast.success("已添加项目：" + project.name);
      onOpenChange(false); setPath("");
    } catch (cause) {
      const message = apiErrorMessage(cause, "添加项目失败，请重试。");
      setError(message);
      toast.error(message);
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  };
  return (
    <Dialog.Root open={open} onOpenChange={(nextOpen) => {
      if (!nextOpen && submitting.current) return;
      onOpenChange(nextOpen);
    }}>
      <Dialog.Portal>
        <Dialog.Overlay className="si-dialog-overlay" />
        <Dialog.Content
          className="si-confirm-dialog si-add-project-dialog"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const target = returnFocusRef.current;
            returnFocusRef.current = null;
            if (target?.isConnected) target.focus();
          }}
        >
          <Dialog.Title className="si-dialog-title">添加已有项目</Dialog.Title>
          <Dialog.Description className="si-dialog-description">选择本机存储中的 SiteIndex 项目文件夹。未显示同步目录提示不代表路径已验证为本机。</Dialog.Description>
          <form onSubmit={submit} aria-busy={saving}>
            <label className="si-field-label" htmlFor="existing-project-path">项目文件夹路径</label>
            <InputWithAction action={<Button type="button" disabled={saving} onClick={async () => {
              try {
                const selected = await api.settings.chooseDirectory(path.trim() || undefined);
                if (selected) { setPath(selected); setError(""); toast.success("项目文件夹已选择。"); }
              } catch (cause) {
                const message = apiErrorMessage(cause, "选择项目文件夹失败。");
                setError(message);
                toast.error(message);
              }
            }}>选择…</Button>}>
              <Input id="existing-project-path" autoFocus value={path} disabled={saving} onChange={(event) => setPath(event.target.value)} placeholder="D:\SiteIndex\projects\项目名" />
            </InputWithAction>
            {error && <p className="si-form-error" role="alert">{error}</p>}
            {saving && <p className="si-muted" role="status" aria-live="polite">正在读取项目…</p>}
            <div className="si-dialog-actions">
              <Button type="button" disabled={saving} onClick={() => onOpenChange(false)}>取消</Button>
              <Button type="submit" variant="primary" disabled={saving}>{saving ? "读取中…" : "添加项目"}</Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function CreateWorkspaceDialog({
  open, onOpenChange, defaultRoot, onCreated, returnFocusRef,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultRoot: string;
  onCreated: (id: string) => void;
  returnFocusRef: { current: HTMLElement | null };
}) {
  const toast = useToast();
  const [url, setUrl] = useState("");
  const [brandName, setBrandName] = useState("");
  const [projectsRoot, setProjectsRoot] = useState("");
  const [folderName, setFolderName] = useState("");
  const [markets, setMarkets] = useState("US");
  const [platform, setPlatform] = useState<WorkspaceCreateInput["platform"]>("other");
  const [mailchimp, setMailchimp] = useState(true);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const targetPath = workspacePathJoin(projectsRoot, folderName);
  const submitLock = useRef(false);

  useEffect(() => {
    if (open) {
      setProjectsRoot(defaultRoot);
      setError("");
    }
  }, [open, defaultRoot]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const createWorkspaceOnly = api.projects.createWorkspaceOnly;
    if (!createWorkspaceOnly || submitLock.current) return;
    const cleanUrl = url.trim();
    const cleanRoot = projectsRoot.trim();
    const cleanFolder = folderName.trim();
    const cleanBrand = brandName.trim();
    if (!cleanUrl || !cleanRoot || !cleanFolder || !cleanBrand) {
      setError("请填写网站地址、品牌名、项目根目录和文件夹名。");
      return;
    }
    submitLock.current = true;
    setSaving(true);
    setError("");
    try {
      const normalizedUrl = /^https?:\/\//i.test(cleanUrl) ? cleanUrl : "https://" + cleanUrl;
      const check = api.workspace?.check;
      if (typeof check === "function") {
        const result = await check(workspacePathJoin(cleanRoot, cleanFolder));
        if (!result.ok) {
          const message = result.invalid_entries.length
            ? "目标目录不是空目录：" + result.invalid_entries.slice(0, 10).join("、")
            : "目标目录不是空目录，请选择一个空目录。";
          setError(message);
          toast.error(message);
          return;
        }
      }
      const created = await createWorkspaceOnly({
        url: normalizedUrl,
        brand: { name: cleanBrand },
        markets: markets.split(/[，,]/).map((market) => market.trim()).filter(Boolean),
        projects_root: cleanRoot,
        folder_name: cleanFolder,
        workspace: { enabled: true, platform, esp_presets: mailchimp ? ["mailchimp"] : [] },
      } satisfies CreateWorkspaceOnlyInput);
      onCreated(created.id);
      toast.success("空工作区已创建。");
      onOpenChange(false);
      setUrl(""); setBrandName(""); setFolderName(""); setMarkets("US"); setPlatform("other"); setMailchimp(true);
    } catch (cause) {
      const message = apiErrorMessage(cause, "创建空工作区失败，请重试。");
      setError(message);
      toast.error(message);
    } finally {
      submitLock.current = false;
      setSaving(false);
    }
  };

  return <Dialog.Root open={open} onOpenChange={(nextOpen) => {
    if (saving) return;
    onOpenChange(nextOpen);
  }}>
    <Dialog.Portal>
      <Dialog.Overlay className="si-dialog-overlay" />
      <Dialog.Content
        className="si-confirm-dialog si-add-project-dialog si-workspace-create-dialog"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const target = returnFocusRef.current;
          returnFocusRef.current = null;
          if (target?.isConnected) target.focus();
        }}
      >
        <Dialog.Title className="si-dialog-title">创建空工作区</Dialog.Title>
        <Dialog.Description className="si-dialog-description">生成 Agent 工作区和 SiteIndex 数据目录，不执行抓取任务。</Dialog.Description>
        <form onSubmit={(event) => void submit(event)} aria-busy={saving}>
          <label className="si-field-label" htmlFor="workspace-site-url">网站地址</label>
          <input id="workspace-site-url" className="si-text-field" value={url} disabled={saving} onChange={(event) => setUrl(event.target.value)} placeholder="https://example.com" />
          <label className="si-field-label" htmlFor="workspace-brand-name">品牌名</label>
          <input id="workspace-brand-name" className="si-text-field" value={brandName} disabled={saving} onChange={(event) => setBrandName(event.target.value)} />
          <div className="si-workspace-create-grid">
            <label className="si-field-label" htmlFor="workspace-market">目标市场<input id="workspace-market" className="si-text-field" value={markets} disabled={saving} onChange={(event) => setMarkets(event.target.value)} placeholder="US, CA" /></label>
            <label className="si-field-label" htmlFor="workspace-platform">电商平台<select id="workspace-platform" className="si-text-field" value={platform} disabled={saving} onChange={(event) => setPlatform(event.target.value as WorkspaceCreateInput["platform"])}><option value="magento2">Magento 2</option><option value="woocommerce">WooCommerce</option><option value="shopify">Shopify</option><option value="other">其他平台</option></select></label>
          </div>
          <label className="si-workspace-create-checkbox"><input type="checkbox" checked={mailchimp} disabled={saving} onChange={(event) => setMailchimp(event.target.checked)} />Mailchimp 预设</label>
          <label className="si-field-label" htmlFor="workspace-projects-root">项目根目录</label>
          <InputWithAction action={<Button type="button" disabled={saving} onClick={async () => {
            try { const selected = await api.settings.chooseDirectory(projectsRoot || undefined); if (selected) { setProjectsRoot(selected); toast.success("项目根目录已选择。"); } }
            catch (cause) { const message = apiErrorMessage(cause, "选择项目根目录失败，请重试。"); setError(message); toast.error(message); }
          }}>选择</Button>}><Input id="workspace-projects-root" value={projectsRoot} disabled={saving} onChange={(event) => setProjectsRoot(event.target.value)} /></InputWithAction>
          <label className="si-field-label" htmlFor="workspace-folder-name">项目文件夹名</label>
          <input id="workspace-folder-name" className="si-text-field" value={folderName} disabled={saving} onChange={(event) => setFolderName(event.target.value)} />
          <div className="si-wizard-path"><span>将创建</span><code>{targetPath || "请填写项目根目录和文件夹名"}</code></div>
          {error && <p className="si-form-error" role="alert">{error}</p>}
          <section className="si-workspace-create-preview"><h3>目录预览</h3><pre>{workspaceDirectoryTree(folderName || "[项目文件夹]")}</pre></section>
          <div className="si-dialog-actions"><Button type="button" disabled={saving} onClick={() => onOpenChange(false)}>取消</Button><Button type="submit" variant="primary" disabled={saving}>{saving ? "正在创建…" : "创建空工作区"}</Button></div>
        </form>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

function statusTone(status: ProjectSummary["sync"]["state"] | RunLog["status"]) {
  return status === "failed" ? "danger" : status === "partial" || status === "never" ? "warn" : status === "ok" ? "ok" : "neutral";
}

function CenterStatus({ status }: { status: RunLog["status"] }) {
  return <Chip tone={statusTone(status)}>{status === "ok" ? "成功" : status === "failed" ? "失败" : status === "partial" ? "提醒" : "已跳过"}</Chip>;
}

function AttentionIssueTrailing({ project, issue }: { project: ProjectSummary; issue: SeoIssue }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const statusMutation = useMutation({
    mutationFn: (status: "fixed" | "ignored") => {
      if (!api.seo.setIssueStatus) throw new Error("该功能暂不可用。");
      return api.seo.setIssueStatus(project.id, { targets: [{ url: issue.url, rule: issue.rule }], status });
    },
    onSuccess: async (_result, status) => {
      await Promise.all([
        invalidateProjectSummary(queryClient, project.id),
        queryClient.invalidateQueries({ queryKey: ["projects", project.id, "seo", "issues", "open", "recent"], exact: true }),
        queryClient.invalidateQueries({ queryKey: ["seo", "issues", project.id] }),
        queryClient.invalidateQueries({ queryKey: ["seo", "summary", project.id] }),
      ]);
      toast.success(status === "fixed" ? "提醒已标记为已处理。" : "提醒已忽略。");
    },
    onError: (cause) => toast.error(apiErrorMessage(cause, "更新提醒状态失败，请重试。")),
  });
  const canSetStatus = typeof api.seo.setIssueStatus === "function" && project.storage_location !== "known_cloud_sync";

  if (!canSetStatus) return null;
  return (
    <div className="si-center-attention-actions">
      <Button size="small" disabled={statusMutation.isPending} onClick={() => statusMutation.mutate("fixed")}>已处理</Button>
      <Button size="small" disabled={statusMutation.isPending} onClick={() => statusMutation.mutate("ignored")}>忽略</Button>
      {statusMutation.isError && <small className="si-center-attention-action-error" role="alert">{apiErrorMessage(statusMutation.error, "更新提醒状态失败，请重试。")}</small>}
    </div>
  );
}

function AttentionDetails({ project }: { project: ProjectSummary }) {
  const issuesQuery = useQuery({
    queryKey: ["projects", project.id, "seo", "issues", "open", "recent"],
    queryFn: () => api.seo.listIssues(project.id, {
      page: 1,
      pageSize: 3,
      sort: { field: "last_seen", dir: "desc" },
      filters: { status: "open" },
    }),
  });
  const issues = issuesQuery.data?.rows ?? [];
  return (
    <DrawerSection
      title={project.name}
      meta={project.attention > 3 ? `显示前 3 / ${project.attention} 条` : <Chip tone="warn">{project.attention} 条待处理</Chip>}
      actions={<Link className="si-button si-button-small" to={"/p/" + project.id + "/seo?status=open"}>{project.storage_location === "known_cloud_sync" ? "查看问题" : "去处理"}</Link>}
    >
      {project.storage_location === "known_cloud_sync" && <p className="si-center-attention-readonly" role="note">已识别为第三方同步目录；提醒仅可查看。</p>}
      <DrawerState
        loading={issuesQuery.isLoading}
        loadingLabel="正在读取最近提醒…"
        error={issuesQuery.isError ? issuesQuery.error : null}
        errorLabel="提醒加载失败。"
        onRetry={() => void issuesQuery.refetch()}
        empty={!issuesQuery.isLoading && !issuesQuery.isError && issues.length === 0}
        emptyTitle="暂无可展示的待处理提醒"
      >
        <DrawerList
          ariaLabel={`${project.name} 待处理提醒`}
          items={issues.map((issue) => ({
            key: `${project.id}:${issue.url}:${issue.rule}`,
            primary: issue.detail,
            secondary: <><span>{issue.url}</span> · {issue.last_seen}</>,
            trailing: <AttentionIssueTrailing project={project} issue={issue} />,
          }))}
        />
      </DrawerState>
    </DrawerSection>
  );
}

function AttentionList({ projects }: { projects: ProjectSummary[] }) {
  const pendingProjects = projects.filter((project) => project.attention > 0);
  return (
    <section id="si-center-attention-panel" className="si-center-attention-panel" aria-label="待处理提醒列表">
      <DrawerState
        empty={pendingProjects.length === 0}
        emptyTitle="当前没有待处理提醒"
      >
        {pendingProjects.map((project) => <AttentionDetails project={project} key={project.id} />)}
      </DrawerState>
    </section>
  );
}

type ProjectCardRow = { id: string; card: ReactNode };
const projectColumns: ColumnDef<ProjectCardRow>[] = [{
  id: "project", header: "项目", enableHiding: false, enableSorting: false,
  meta: { width: 800, grow: 1, text: "single", cellTitle: false },
  cell: ({ row }) => row.original.card,
}];

export function ProjectCenterPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const workspaceCapabilities = getWorkspaceCapabilities(api, isMockApi);
  const projectsQuery = useQuery({ queryKey: projectQueryKeys.list, queryFn: () => api.projects.list() });
  const settingsQuery = useQuery({ queryKey: ["settings"], queryFn: () => api.settings.get() });
  const registered = projectsQuery.data ?? [];
  const projects = registered.filter((project) => !project.load_error);
  const [params, setParams] = useSearchParams();
  const requested = params.get("view");
  const view = requested === "schedules" || requested === "runs" ? requested : "projects";
  const setView = (next: "projects" | "schedules" | "runs") => {
    if (next === view) return;
    const updated = new URLSearchParams(params);
    updated.set("view", next);
    setParams(updated);
  };
  const scheduler = useScheduler();
  const schedules = useQueries({ queries: projects.map(({ id }) => ({
    queryKey: ["schedule", id], queryFn: () => api.schedule.get(id), retry: false,
  })) });
  const failedSchedule = schedules.find((schedule) => schedule.isError);
  const histories = useQueries({ queries: projects.map(({ id }) => ({
    queryKey: ["runs", id, "center", 20],
    queryFn: () => api.jobs.history(id, 20),
    enabled: view !== "projects",
    retry: false,
  })) });
  const [runSearch, setRunSearch] = useState("");
  const [runProject, setRunProject] = useState("");
  const [runStatus, setRunStatus] = useState("");
  const [addExistingOpen, setAddExistingOpen] = useState(false);
  const [createWorkspaceOpen, setCreateWorkspaceOpen] = useState(false);
  const dialogReturnFocusRef = useRef<HTMLElement | null>(null);
  const toast = useToast();
  const [settingRoot, setSettingRoot] = useState(false);
  const [selectedRun, setSelectedRun] = useState<ProjectRunLog | null>(null);
  const [projectQuery, setProjectQuery] = useState<ListQuery>({ page: 1, pageSize: 20 });
  const [runQuery, setRunQuery] = useState<ListQuery>({ page: 1, pageSize: 20 });
  const [attentionExpanded, setAttentionExpanded] = useState(false);
  const [projectToRemove, setProjectToRemove] = useState<ProjectSummary | null>(null);
  const [projectForImportCheck, setProjectForImportCheck] = useState<ProjectSummary | null>(null);
  const [projectForDirectoryUpdate, setProjectForDirectoryUpdate] = useState<ProjectSummary | null>(null);
  const [removingProject, setRemovingProject] = useState(false);
  const [scheduleVerifications, setScheduleVerifications] = useState<Record<string, ScheduleVerificationDisplay>>({});

  const runColumns = useMemo<ColumnDef<ProjectRunLog, unknown>[]>(() => [
    { id: "started_at", accessorKey: "started_at", header: "时间", meta: { width: 140, grow: 0, minWidth: 128, text: "single" }, cell: ({ row }) => <span className="si-tabular">{formatRunTime(row.original.started_at)}</span>, enableSorting: true },
    { id: "project_name", accessorKey: "project_name", header: "项目", meta: { width: 148, grow: 0, minWidth: 120, text: "single" }, cell: ({ row }) => <span className="si-run-project">{row.original.project_name}</span>, enableSorting: true },
    { id: "job", accessorKey: "job", header: "任务", meta: { width: 112, grow: 0, minWidth: 100, text: "single" }, cell: ({ row }) => <span>{jobNames[row.original.job] ?? row.original.job}</span>, enableSorting: true },
    { id: "summary", accessorFn: runSummary, header: "执行摘要", enableSorting: false, meta: { width: 280, grow: 1, minWidth: 200, text: "single" }, cell: ({ row }) => <span className="si-run-summary">{runSummary(row.original)}</span> },
    { id: "status", accessorKey: "status", header: "状态", enableSorting: false, meta: { width: 96, grow: 0, minWidth: 88, text: "single" }, cell: ({ row }) => <CenterStatus status={row.original.status} /> },
  ], []);
  const runRows = projects.flatMap((project, index) => (histories[index]?.data ?? []).map((run) => ({
    ...run, project_id: project.id, project_name: project.name,
  }))).filter((run) => (!runProject || run.project_id === runProject)
    && (!runStatus || run.status === runStatus)
    && (!runSearch || [run.project_name, jobNames[run.job], run.run_id, runSummary(run)].join(" ").toLowerCase().includes(runSearch.toLowerCase())));
  const sortedRuns = sortRows(runRows, runQuery.sort ?? { field: "started_at", dir: "desc" }, (row, field) => {
    if (field === "started_at") return Date.parse(row.started_at);
    if (field === "job") return jobNames[row.job] ?? row.job;
    return row.project_name;
  });
  const runs = runQuery.pageSize === 0 ? sortedRuns : sortedRuns.slice((runQuery.page - 1) * runQuery.pageSize, runQuery.page * runQuery.pageSize);
  const filterRuns = (update: (value: string) => void) => (value: string) => {
    update(value);
    setRunQuery((current) => ({ ...current, page: 1 }));
  };
  const failedHistory = histories.find((history) => history.isError);

  const totalAttention = projects.reduce((sum, project) => sum + project.attention, 0);
  const newOutOfStock = projects.reduce((sum, project) => sum + project.today.oos, 0);
  const mostOos = projects.filter((project) => project.today.oos > 0).sort((a, b) => b.today.oos - a.today.oos)[0];
  const nextRun = schedules.flatMap(({ data }, index) => (data?.next_runs ?? [])
    .flatMap(({ at, job }) => at ? [{ at, job, project: projects[index]!.name }] : []))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0];
  const nextTime = schedules.some((schedule) => schedule.isLoading) ? "正在读取…"
    : nextRun ? formatDateTime(nextRun.at) : failedSchedule ? "读取失败" : "暂无计划";
  const configuredRoot = settingsQuery.data?.projects_root?.trim();
  const needsRootSetup = settingsQuery.isError || (!settingsQuery.isLoading && !configuredRoot);
  const projectRoot = settingsQuery.isLoading ? "正在读取项目根目录…" : settingsQuery.isError ? "项目根目录读取失败" : configuredRoot ? configuredRoot.replaceAll("/", "\\") : "尚未设置";

  const chooseProjectsRoot = async () => {
    if (settingRoot) return;
    setSettingRoot(true);
    try {
      const selected = await api.settings.chooseDirectory(configuredRoot || undefined);
      if (!selected) return;
      const saved = await api.settings.set({ projects_root: selected });
      queryClient.setQueryData(["settings"], saved);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["settings"] }),
        queryClient.invalidateQueries({ queryKey: projectQueryKeys.list, exact: true }),
      ]);
      toast.success("项目根目录已保存。");
    } catch (cause) {
      toast.error("设置项目根目录失败：" + apiErrorMessage(cause, "请稍后重试"));
    } finally {
      setSettingRoot(false);
    }
  };

  const openFolder = async (path: string) => {
    try { await api.shell.openPath(path); toast.success("已打开项目文件夹。"); }
    catch (cause) { toast.error(apiErrorMessage(cause, "打开文件夹失败。")); }
  };
  const handleAdded = async (project: ProjectSummary) => {
    setView("projects");
    const verify = api.schedule.verify;
    if (verify) {
      setScheduleVerifications((current) => ({ ...current, [project.id]: { state: "pending" } }));
      void verify(project.id).then((result) => {
        setScheduleVerifications((current) => ({ ...current, [project.id]: { state: "complete", result } }));
        toast.success("计划任务校验完成：" + scheduleVerificationLabel({ state: "complete", result }));
      }).catch((cause: unknown) => {
        const message = apiErrorMessage(cause, "校验失败，请稍后重试。");
        setScheduleVerifications((current) => ({ ...current, [project.id]: { state: "error", message } }));
        toast.error(message);
      });
    }
    try { await invalidateProjectSummary(queryClient, project.id); }
    catch (cause) { toast.error(apiErrorMessage(cause, "项目摘要刷新失败，请稍后重试。")); }
  };

  const handleWorkspaceCreated = async (id: string) => {
    setCreateWorkspaceOpen(false);
    try { await invalidateProjectSummary(queryClient, id); }
    catch (cause) { toast.error(apiErrorMessage(cause, "项目摘要刷新失败，请稍后重试。")); }
    navigate("/p/" + id);
  };

  const removeProject = async () => {
    const project = projectToRemove;
    const remove = api.projects.remove;
    if (!project || !remove || removingProject) return;
    setRemovingProject(true);
    try {
      await remove(project.id);
      setProjectToRemove(null);
      await queryClient.invalidateQueries({ queryKey: projectQueryKeys.list, exact: true });
      queryClient.removeQueries({ queryKey: projectQueryKeys.detail(project.id), exact: true });
      queryClient.removeQueries({ queryKey: ["schedule", project.id] });
      queryClient.removeQueries({ queryKey: ["runs", project.id] });
      toast.success("已从项目中心移除：" + project.name);
    } catch (cause) {
      toast.error(apiErrorMessage(cause, "移除项目失败，请重试。"));
    } finally {
      setRemovingProject(false);
    }
  };

  const metrics: Kpi[] = [
    { key: "projects", label: "项目", value: String(projects.length) },
    { key: "attention", label: "待处理提醒", value: String(totalAttention), tone: totalAttention ? "warn" : "default" },
    { key: "today-oos", label: "今日新缺货 SKU", value: String(newOutOfStock), tone: newOutOfStock ? "danger" : "default", link: mostOos ? "/p/" + mostOos.id + "/products" : undefined },
    { key: "next-run", label: "下一个定时任务", value: nextTime, hint: nextRun ? `${nextRun.project} · ${jobNames[nextRun.job] ?? nextRun.job}` : undefined },
  ];

  return (
    <PageFrame kind="global" scroll="table" header={<PageHeader
        title="项目中心"
        meta={<div className="si-project-root-line"><span>项目根目录 <code>{projectRoot}</code></span><InfoTooltip label="项目存储规则" content="仅支持本机非同步目录；移动项目时请手动复制文件夹后重新添加。" />{needsRootSetup && <Button size="small" icon={<FolderOpen size={13} />} disabled={settingRoot} onClick={() => void chooseProjectsRoot()}>{settingRoot ? "正在选择…" : "设置项目根目录"}</Button>}</div>}
        actions={<>
          <Button icon={<FolderOpen size={15} />} onClick={(event) => { dialogReturnFocusRef.current = event.currentTarget; setAddExistingOpen(true); }}>添加已有项目</Button>
          {workspaceCapabilities.emptyWorkspaceAvailable && <Button icon={<FolderOpen size={15} />} onClick={(event) => { dialogReturnFocusRef.current = event.currentTarget; setCreateWorkspaceOpen(true); }}>创建空工作区</Button>}
          <Link className="si-button si-button-primary" to="/new/url"><Plus size={15} />新建项目</Link>
        </>}
      />}>
    <div className="si-page si-project-center">
      {workspaceCapabilities.explainEmptyWorkspaceUnavailable && <Notice tone="info" title="Agent 工作区暂不可用">桌面端尚未接入空工作区创建和目录检查操作；现有项目添加与普通新建流程仍可使用。</Notice>}
      {settingsQuery.isError && <ApiErrorNotice className="si-center-query-error" label="项目根目录读取失败。" error={settingsQuery.error} onRetry={() => void settingsQuery.refetch()} />}
      {projectsQuery.isSuccess && (
        <div className="si-center-kpis">
          {metrics.slice(0, 3).map((metric) => metric.key === "attention"
            ? <KpiCard key={metric.key} metric={metric} onClick={() => setAttentionExpanded((expanded) => !expanded)} ariaExpanded={attentionExpanded} ariaControls="si-center-attention-panel" />
            : <KpiCard key={metric.key} metric={metric} />)}
          <div className="si-center-kpi-with-retry">
            <KpiCard metric={metrics[3]!} onClick={() => setView("schedules")} />
            {failedSchedule && <ApiErrorNotice className="si-center-query-error" label="部分定时计划读取失败。" error={failedSchedule.error} onRetry={() => schedules.forEach((schedule) => { if (schedule.isError) void schedule.refetch(); })} />}
          </div>
        </div>
      )}
      <div className="si-center-views">
        <Segmented<"projects" | "schedules" | "runs"> ariaLabel="项目中心视图" value={view} onChange={setView}
          options={[{ value: "projects", label: "项目列表" }, { value: "schedules", label: "定时调度" }, { value: "runs", label: "最近运行" }]} />
        <div className="si-center-governance">{scheduler.controls}</div>
      </div>
      {projectsQuery.isLoading ? <div className="si-page-loading" role="status">正在加载项目…</div> : projectsQuery.isError ? <ApiErrorNotice page label="项目列表加载失败。" error={projectsQuery.error} onRetry={() => void projectsQuery.refetch()} /> : <>
        {view === "projects" ? <section className="si-project-list" aria-label="项目列表">
          {registered.length === 0 ? <div className="si-project-empty"><EmptyState icon={<FolderOpen size={22} />} title="还没有项目">新建项目，或添加本机存储中已有的 SiteIndex 项目文件夹。</EmptyState></div> : (
            <DataTable<ProjectCardRow> height="fill" tableId="project-center.projects" columns={projectColumns} total={registered.length}
              query={projectQuery} onQueryChange={setProjectQuery} getRowId={(project) => project.id}
              showHeader={false} showColumnSettings={false} showPagination={false} rowHeight={80}
              rows={registered.map((project) => ({
                id: project.id,
                card: project.load_error
                  ? <Notice tone="warn" title={project.name + "：项目加载失败"} action={api.projects.remove && <Button onClick={() => setProjectToRemove(project)}>移除登记</Button>}>{project.path}：{project.load_error}</Notice>
                  : <ProjectRow project={project} onOpenFolder={openFolder} onRemove={setProjectToRemove}
                      onImportCheck={setProjectForImportCheck} onUpdateDirectory={setProjectForDirectoryUpdate}
                      canImportCheck={workspaceCapabilities.importCheckAvailable}
                      canUpdateDirectory={workspaceCapabilities.updateDirectoryAvailable}
                      scheduleVerification={scheduleVerifications[project.id]} />,
              }))} />
          )}
        </section> : view === "schedules" ? (
          <ScheduleTable projects={projects} schedules={schedules} histories={histories} scheduler={scheduler} />
        ) : <section className="si-recent-runs" aria-label="最近运行">
          {failedHistory && <ApiErrorNotice label="运行记录加载失败。" error={failedHistory.error}
            onRetry={() => histories.forEach((history) => { if (history.isError) void history.refetch(); })} />}
          <DataTable
            tableId="project-center.runs"
            rows={runs}
            total={sortedRuns.length}
            columns={runColumns}
            query={runQuery}
            onQueryChange={setRunQuery}
            onRowClick={setSelectedRun}
            getRowId={(run) => `${run.project_id}:${run.run_id}`}
            height="fill"
            rowHeight={46}
            emptyTitle={histories.some((history) => history.isLoading) ? "正在加载运行记录…" : failedHistory ? "运行记录未完整加载" : "暂无运行记录"}
            toolbar={<TableToolbar left={<>
              <SearchInput label="搜索运行记录" placeholder="搜索项目、任务或摘要…" value={runSearch} onSearch={filterRuns(setRunSearch)} />
              <Select ariaLabel="按项目筛选" value={runProject} onValueChange={filterRuns(setRunProject)}
                options={[{ value: "", label: "全部项目" }, ...projects.map(({ id, name }) => ({ value: id, label: name }))]} />
              <Select ariaLabel="按运行状态筛选" value={runStatus} onValueChange={filterRuns(setRunStatus)}
                options={[{ value: "", label: "全部状态" }, { value: "ok", label: "成功" }, { value: "failed", label: "失败" }, { value: "skipped", label: "已跳过" }]} />
            </>} right={<span className="si-table-result-count">共 {sortedRuns.length} 条</span>} />}
          />
        </section>}
      </>}
      <Drawer open={attentionExpanded} onOpenChange={setAttentionExpanded} title="待处理提醒">
        <AttentionList projects={projects} />
      </Drawer>
      <AddExistingDialog open={addExistingOpen} onOpenChange={setAddExistingOpen} onAdded={(project) => void handleAdded(project)} returnFocusRef={dialogReturnFocusRef} />
      {workspaceCapabilities.emptyWorkspaceAvailable && <CreateWorkspaceDialog open={createWorkspaceOpen} onOpenChange={setCreateWorkspaceOpen} defaultRoot={configuredRoot ?? ""} onCreated={(id) => void handleWorkspaceCreated(id)} returnFocusRef={dialogReturnFocusRef} />}
      {workspaceCapabilities.importCheckAvailable && <WorkspaceImportCheckDialog
        open={Boolean(projectForImportCheck)}
        onOpenChange={(open) => { if (!open) setProjectForImportCheck(null); }}
        project={projectForImportCheck}
        available={workspaceCapabilities.importCheckAvailable}
      />}
      {workspaceCapabilities.updateDirectoryAvailable && <WorkspaceUpdateDialog
        open={Boolean(projectForDirectoryUpdate)}
        onOpenChange={(open) => { if (!open) setProjectForDirectoryUpdate(null); }}
        projectId={projectForDirectoryUpdate?.id ?? ""}
      />}
      <ConfirmDialog
        open={Boolean(projectToRemove)}
        onOpenChange={(open) => { if (!open && !removingProject) setProjectToRemove(null); }}
        title="移除项目？"
        description="仅取消登记，不会删除项目文件夹里的任何文件；同时会注销这个项目的系统计划任务。"
        confirmLabel={removingProject ? "移除中…" : "移除项目"}
        onConfirm={removeProject}
      />
      <Drawer open={Boolean(selectedRun)} onOpenChange={(open) => { if (!open) setSelectedRun(null); }} title="运行详情"
        footer={selectedRun && <DrawerFooter><Button variant="primary" onClick={() => navigate(`/p/${selectedRun.project_id}/runs?run=${encodeURIComponent(selectedRun.run_id)}`)}>查看完整运行步骤</Button></DrawerFooter>}>
        {selectedRun && <RunDetail run={selectedRun} onCopyDiagnostic={(run) => {
          void api.shell.copyText(formatRunDiagnosticText(run))
            .then(() => toast.success("已复制运行诊断信息。"))
            .catch((cause) => toast.error(apiErrorMessage(cause, "复制诊断信息失败。")));
        }} />}
      </Drawer>
    </div>
    </PageFrame>
  );
}
import "./project-center/page.css";
