import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import type { FileCheck, FileKind, FileStatus, ListQuery, RepairAction, ValidationReport } from "@siteindex/shared";
import type { ColumnDef } from "@tanstack/react-table";
import { api, apiErrorMessage } from "../api";
import { projectQueryKeys } from "../project-queries";
import { ApiErrorNotice, Button, Chip, ConfirmDialog, DataTable, DetailPanel, formatDateTime, InfoTooltip, ProjectHeader, ProjectTabPanel, useToast } from "../components";
import "./project-settings-files/page.css";

const settingsTabs = [
  { value: "config", label: "配置" }, { value: "categories", label: "分类" }, { value: "files", label: "本地文件" },
] as const;
const kindLabels: Record<FileKind, string> = { config: "配置", doc: "说明", sync: "自动", ledger: "台账", view: "视图" };
const statusLabels: Record<FileStatus, string> = { ok: "正常", error: "错误", missing: "缺失", conflict_copy: "冲突副本" };
const statusTones: Record<FileStatus, "ok" | "danger" | "warn" | "info"> = { ok: "ok", error: "danger", missing: "warn", conflict_copy: "warn" };
const actionLabels: Record<string, string> = { autofix: "自动修复", restore_archive: "从归档恢复", delete_copy: "删除副本" };

type FileTableRow = { rowType: "group"; rowId: string; label: string } | { rowType: "file"; rowId: string; file: FileCheck };

function SettingsNav({ id }: { id: string }) {
  return <nav className="si-files-subtabs" aria-label="设置分区">{settingsTabs.map((tab) => <Link key={tab.value} to={`/p/${id}/settings/${tab.value}`} className={tab.value === "files" ? "active" : ""} aria-current={tab.value === "files" ? "page" : undefined}>{tab.label}</Link>)}</nav>;
}

function summarize(files: FileCheck[]): ValidationReport["summary"] {
  return { total: files.length, ok: files.filter((file) => file.status === "ok").length, error: files.filter((file) => file.status === "error").length, missing: files.filter((file) => file.status === "missing").length, conflict_copy: files.filter((file) => file.status === "conflict_copy").length };
}

function groupFor(file: FileCheck): string {
  if (file.path === "README.md" || file.path.startsWith("_agent/") || file.path === "index/site.json") return "配置与说明";
  if (file.path.startsWith("index/catalog/")) return "商品目录";
  if (file.path.startsWith("index/inventory/")) return "库存";
  if (file.path.startsWith("index/seo/")) return "SEO";
  if (file.path.startsWith("index/content/")) return "内容";
  if (file.path.startsWith("index/views/")) return "页面视图";
  if (file.path.startsWith("index/design/")) return "设计规范";
  if (file.path.startsWith("index/edm/")) return "EDM";
  return "归档与其他";
}

function makeTableRows(files: FileCheck[]): FileTableRow[] {
  const groups = new Map<string, FileCheck[]>();
  files.forEach((file) => groups.set(groupFor(file), [...(groups.get(groupFor(file)) ?? []), file]));
  return [...groups].flatMap(([label, rows]) => [
    { rowType: "group" as const, rowId: "group:" + label, label },
    ...rows.map((file, index) => ({ rowType: "file" as const, rowId: `file:${file.path}:${file.rule ?? ""}:${file.line ?? ""}:${index}`, file })),
  ]);
}

function formatSize(size?: number | null): string {
  if (size == null) return "—";
  if (size < 1024) return `${size} B`;
  return `${(size / 1024).toFixed(1)} KB`;
}

function formatCheckedAt(value: string, trigger: ValidationReport["trigger"]): string {
  const source = trigger === "schedule" ? "定时任务" : trigger === "after_sync" ? "同步后" : trigger === "cli" ? "CLI" : "手动";
  return `${formatDateTime(value)}（${source}）`;
}

function repairLabel(action: RepairAction): string {
  if (action.startsWith("regenerate:")) return "重新生成";
  return actionLabels[action] ?? "修复";
}

export function ProjectSettingsFilesPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { id = "demo" } = useParams<{ id: string }>();
  const queryClient = useQueryClient();
  const toast = useToast();
  const projectQuery = useQuery({ queryKey: projectQueryKeys.detail(id), queryFn: () => api.projects.get(id) });
  const reportQuery = useQuery({ queryKey: ["files", id], queryFn: () => api.files.lastReport(id) });
  const [tableQuery, setTableQuery] = useState<ListQuery>({ page: 1, pageSize: 20 });
  const [selected, setSelected] = useState<FileCheck | null>(null);
  const [pendingRepair, setPendingRepair] = useState<FileCheck | null>(null);
  const [checkingPath, setCheckingPath] = useState<string | null>(null);
  const [validatingAll, setValidatingAll] = useState(false);
  const [repairingPath, setRepairingPath] = useState<string | null>(null);
  const [localReports, setLocalReports] = useState<Record<string, ValidationReport>>({});
  const [lastLocalCheck, setLastLocalCheck] = useState<{ path: string; checked_at: string } | null>(null);
  const report = reportQuery.data;
  const files = useMemo(() => [...(report?.files ?? []).filter((file) => !localReports[file.path]), ...Object.values(localReports).flatMap((local) => local.files)], [report, localReports]);
  const rows = useMemo(() => makeTableRows(files), [files]);

  const saveReport = (next: ValidationReport, path?: string) => {
    if (!path) {
      queryClient.setQueryData(["files", id], next);
      setLocalReports({}); setLastLocalCheck(null);
      return;
    }
    setLocalReports((current) => ({ ...current, [path]: next }));
    setLastLocalCheck({ path, checked_at: next.checked_at });
  };

  const validateAll = async () => {
    if (validatingAll) return;
    setValidatingAll(true);
    try {
      const result = await api.files.validate(id);
      saveReport(result);
      const issues = result.summary.error + result.summary.missing + result.summary.conflict_copy;
      if (issues) toast.info(`文件校验完成：${result.summary.ok} 个正常，${issues} 个需要处理。`);
      else toast.success("全部文件校验完成。");
    } catch (error) {
      toast.error("校验失败：" + apiErrorMessage(error, "请稍后重试"));
    } finally { setValidatingAll(false); }
  };

  const validateFile = async (file: FileCheck) => {
    setCheckingPath(file.path);
    try {
      const result = await api.files.validate(id, file.path);
      saveReport(result, file.path);
      const checked = result.files.find((item) => item.path === file.path);
      if (checked?.status === "ok") toast.success(`已校验「${file.path}」。`);
      else toast.info(checked ? `「${file.path}」校验完成：${statusLabels[checked.status]}。` : `已校验「${file.path}」。`);
    } catch (error) {
      toast.error("校验失败：" + apiErrorMessage(error, "请稍后重试"));
    } finally { setCheckingPath(null); }
  };

  const repairFile = async (file: FileCheck) => {
    const action = file.repair;
    if (!action) return;
    if (action === "delete_copy" && !file.conflict_copy_path) { toast.error("未返回冲突副本路径，无法安全删除。"); return; }
    if (action === "delete_copy") { setPendingRepair(file); return; }
    await runRepair(file, action);
  };

  const runRepair = async (file: FileCheck, action: RepairAction) => {
    setRepairingPath(file.path);
    try {
      const target = action === "delete_copy" ? file.conflict_copy_path : file.path;
      if (!target) throw new Error("未返回冲突副本路径，无法安全删除。");
      const repaired = await api.files.repair(id, target, action);
      if (selected?.path === file.path) setSelected(action === "delete_copy" ? null : repaired);
      setPendingRepair(null);
      toast.success(action === "delete_copy"
        ? repaired.quarantine_path ? `已将「${target}」移至项目隔离目录：${repaired.quarantine_path}` : `已处理「${target}」，接口未返回隔离目录位置。`
        : `已完成「${file.path}」${repairLabel(action)}。`);
      const checked = await api.files.validate(id, file.path);
      saveReport(checked, file.path);
    } catch (error) {
      toast.error("修复失败：" + apiErrorMessage(error, "请稍后重试"));
    } finally { setRepairingPath(null); }
  };

  const openProjectFolder = async () => {
    try { await api.shell.openPath(projectQuery.data?.summary.path ?? ""); toast.success("已打开项目文件夹。"); }
    catch (error) { toast.error("打开失败：" + apiErrorMessage(error, "请稍后重试")); }
  };

  const columns: ColumnDef<FileTableRow, unknown>[] = [
    { id: "file", header: "文件", enableSorting: false, meta: { width: 320, grow: 2, minWidth: 220, text: "single" }, cell: ({ row }) => row.original.rowType === "group" ? <strong className="si-files-group-label">{row.original.label}</strong> : <code className="si-files-path" title={row.original.file.path}>{row.original.file.path}</code> },
    { id: "kind", header: "类型", enableSorting: false, meta: { width: 88, grow: 0, minWidth: 88, text: "single" }, cell: ({ row }) => row.original.rowType === "group" ? null : <Chip tone={row.original.file.kind === "sync" || row.original.file.kind === "view" ? "ok" : "neutral"}>{kindLabels[row.original.file.kind]}</Chip> },
    { id: "records", header: "记录", enableSorting: false, meta: { width: 96, grow: 0, minWidth: 80, align: "end", text: "single" }, cell: ({ row }) => row.original.rowType === "group" ? null : <span className="si-files-number">{row.original.file.records == null ? "—" : `${row.original.file.records.toLocaleString("zh-CN")}${row.original.file.kind === "doc" ? "" : " 行"}`}</span> },
    { id: "size", header: "大小", enableSorting: false, meta: { width: 96, grow: 0, minWidth: 80, align: "end", text: "single" }, cell: ({ row }) => row.original.rowType === "group" ? null : <span className="si-files-number">{formatSize(row.original.file.size)}</span> },
    { id: "modified", header: "最近修改", enableSorting: false, meta: { width: 140, grow: 0, minWidth: 128, text: "single" }, cell: ({ row }) => row.original.rowType === "group" ? null : <code className="si-files-date">{formatDateTime(row.original.file.modified_at)}</code> },
    { id: "status", header: "状态", enableSorting: false, meta: { width: 220, grow: 1, minWidth: 160, text: "single" }, cell: ({ row }) => row.original.rowType === "group" ? null : <div className="si-files-status"><Chip tone={statusTones[row.original.file.status]}>{statusLabels[row.original.file.status]}</Chip>{row.original.file.message && <span>{row.original.file.message}</span>}</div> },
    { id: "actions", header: "操作", enableSorting: false, meta: { width: 170, grow: 0, minWidth: 160, text: "single" }, cell: ({ row }) => {
      if (row.original.rowType === "group") return null;
      const file = row.original.file;
      return <div className="si-files-actions"><Button size="small" disabled={validatingAll || checkingPath === file.path || repairingPath === file.path} onClick={() => void validateFile(file)}>{checkingPath === file.path ? "校验中…" : "校验"}</Button>{file.status !== "ok" && file.repair && <Button size="small" variant={file.repair === "delete_copy" ? "danger" : "quiet"} disabled={validatingAll || checkingPath === file.path || repairingPath === file.path} onClick={() => void repairFile(file)}>{repairingPath === file.path ? "处理中…" : repairLabel(file.repair)}</Button>}</div>;
    } },
  ];

  if (projectQuery.isLoading) return embedded ? <section id="files" className="si-files-embedded" aria-labelledby="files-heading"><h2 id="files-heading">本地文件校验</h2><div className="si-query-loading" role="status">正在加载项目信息…</div></section> : <div className="si-page-loading" role="status">正在加载项目信息…</div>;
  if (projectQuery.isError || !projectQuery.data) return embedded ? <section id="files" className="si-files-embedded" aria-labelledby="files-heading"><h2 id="files-heading">本地文件校验</h2><ApiErrorNotice label="项目信息加载失败。" error={projectQuery.error} onRetry={() => void projectQuery.refetch()} /></section> : <ApiErrorNotice page label="项目本地文件页面加载失败。" error={projectQuery.error} onRetry={() => void projectQuery.refetch()} />;
  const project = projectQuery.data.summary;
  const summary = summarize(files);
  const sectionActions = <><Button onClick={() => void openProjectFolder()}>打开项目文件夹</Button><Button variant="primary" disabled={validatingAll} onClick={() => void validateAll()}>{validatingAll ? "校验中…" : "一键校验全部"}</Button></>;
  const filesContent = <>
    {reportQuery.isLoading ? <div className="si-query-loading" role="status">正在读取本地文件校验报告…</div> : reportQuery.isError ? <ApiErrorNotice label="本地文件校验报告加载失败。" error={reportQuery.error} onRetry={() => void reportQuery.refetch()} /> : <>
      <section className="si-files-summary" aria-label="文件校验统计"><div><span>文件</span><strong>{summary.total}</strong></div><div><span>正常</span><strong className="is-ok">{summary.ok}</strong></div><div><span>错误</span><strong className="is-error">{summary.error}</strong></div><div><span>缺失</span><strong className="is-warn">{summary.missing}</strong></div><div><span>冲突副本</span><strong className="is-warn">{summary.conflict_copy}</strong></div><small>{report ? `上次全部校验：${formatCheckedAt(report.checked_at, report.trigger)}` : "尚无全量校验记录"}</small>{lastLocalCheck && <small>单文件校验：{lastLocalCheck.path} · {formatDateTime(lastLocalCheck.checked_at)}</small>}<InfoTooltip label="文件修复方式说明" content="重新生成只重建可抓取文件；台账可从归档恢复，其他可修复项依校验报告执行自动修复。" /></section>
      <section className="si-files-table-card"><DataTable<FileTableRow> tableId="settings.files" scopeId={id} rows={rows} total={rows.length} columns={columns} query={tableQuery} onQueryChange={setTableQuery} onRowClick={(row) => { if (row.rowType === "file") setSelected(row.file); }} getRowId={(row) => row.rowId} height={610} rowHeight={48} showPagination={false} emptyTitle="还没有本地文件记录" emptyDescription="点击「一键校验全部」读取项目中的文件与数据状态。" /></section>
    </>}
    <DetailPanel open={Boolean(selected)} onClose={() => setSelected(null)} title={selected?.path ?? "文件详情"}>{selected && <dl className="si-detail-list"><div><dt>类型</dt><dd>{kindLabels[selected.kind]}</dd></div><div><dt>记录数</dt><dd>{selected.records == null ? "—" : selected.records.toLocaleString("zh-CN")}</dd></div><div><dt>大小</dt><dd>{formatSize(selected.size)}</dd></div><div><dt>最近修改</dt><dd>{formatDateTime(selected.modified_at)}</dd></div><div><dt>状态</dt><dd><Chip tone={statusTones[selected.status]}>{statusLabels[selected.status]}</Chip></dd></div>{selected.rule && <div><dt>校验规则</dt><dd>{selected.rule}</dd></div>}{selected.message && <div><dt>原因</dt><dd>{selected.message}</dd></div>}{selected.line != null && <div><dt>行号</dt><dd>{selected.line.toLocaleString("zh-CN")}</dd></div>}{selected.repair && <div><dt>可用操作</dt><dd>{repairLabel(selected.repair)}</dd></div>}</dl>}</DetailPanel>
    <ConfirmDialog open={Boolean(pendingRepair)} onOpenChange={(open) => { if (!open) setPendingRepair(null); }} title="删除冲突副本？" description={`仅处理冲突副本「${pendingRepair?.conflict_copy_path ?? "路径未返回"}」，保留原文件。副本将移至项目内隔离目录，完成后显示实际位置。`} confirmLabel={repairingPath ? "处理中…" : "移至项目隔离目录"} onConfirm={() => pendingRepair?.repair ? runRepair(pendingRepair, pendingRepair.repair) : undefined} />
  </>;

  if (embedded) return <section id="files" className="si-files-embedded" aria-labelledby="files-heading">
    <div className="si-files-embedded-heading"><div><h2 id="files-heading">本地文件校验</h2><p>{project.path}</p></div><div>{sectionActions}</div></div>
    {filesContent}
  </section>;

  return <div className="si-page si-files-page">
    <ProjectHeader project={project} activeTab="settings" hasTabPanel subtitle={project.path} actions={sectionActions} />
    <ProjectTabPanel projectId={project.id} tab="settings">
    <SettingsNav id={id} />
    {filesContent}
    </ProjectTabPanel>
  </div>;
}
