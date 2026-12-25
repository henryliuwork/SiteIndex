import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "react-router-dom";
import type { ReadmeData } from "@siteindex/shared";
import { PATHS } from "@siteindex/shared";
import { api, apiErrorMessage } from "../api";
import { useUnsavedChanges } from "../components/use-unsaved-changes";
import { useReadmeRefresh } from "./readme/use-readme-refresh";
import { projectQueryKeys } from "../project-queries";
import { ApiErrorNotice, Button, Card, formatDateTime, InfoTooltip, Notice, PageFrame, ProjectHeader, ProjectTabPanel, useToast } from "../components";
const blockTitles: Record<string, string> = {
  "index-summary": "网站数据速览",
  "task-routing": "任务路由",
  "data-guide": "数据指南",
  "design-summary": "设计规范速览",
  changelog: "变更记录",
};
const userBlockTitles: Record<keyof ReadmeData["user_blocks"], string> = {
  overview: "项目概况",
  focus: "当前重点",
  rules: "工作规则与偏好",
};

export function buildReadmeEditInstruction(projectPath: string): string {
  const normalizedPath = projectPath.trim().replace(/[\\/]+$/, "");
  const locationLine = normalizedPath ? `项目路径：${normalizedPath}` : `目标文件：当前项目根目录 ${PATHS.readme}`;
  return [
    "# 编辑项目 README 用户维护区块",
    locationLine,
    `1. 先阅读项目 ${PATHS.readme}，并遵循 siteindex-data 的 README 用户维护区块编辑边界。`,
    "2. 仅按用户明确要求补充或修改「项目概况」「当前重点」「工作规则与偏好」三个用户维护区块。",
    "3. 写入前先展示修改前后对比并等待用户确认。",
    `4. 严禁修改 <!-- siteindex:auto:... --> 自动生成区块、${PATHS.agentsMd}、${PATHS.claudeMd} 或数据目录文件。`,
  ].join("\n");
}

function latestUpdate(data: ReadmeData | undefined): string {
  const value = data?.auto_blocks.find((block) => block.id === "index-summary")?.updated_at;
  if (!value) return "网站数据速览自动区块：暂无更新时间";
  return `网站数据速览自动区块更新于 ${formatDateTime(value)}`;
}

function UserBlocksCard({ blocks, missingBlocks, onChange, onReset, onSave, saving }: {
  blocks: ReadmeData["user_blocks"];
  missingBlocks?: ReadmeData["missing_user_blocks"];
  onChange: (key: keyof ReadmeData["user_blocks"], value: string) => void;
  onReset: () => void;
  onSave: () => void;
  saving: boolean;
}) {
  const fields: { key: keyof ReadmeData["user_blocks"]; label: string; rows: number; placeholder: string }[] = [
    { key: "overview", label: "项目概况", rows: 4, placeholder: "补充项目背景、业务模式或主营品类…" },
    { key: "focus", label: "当前重点", rows: 3, placeholder: "记录本月目标、进行中的事项或近期注意事项…" },
    { key: "rules", label: "工作规则与偏好", rows: 4, placeholder: "约定文案调性、命名规范、成果目录或 Agent 必遵规则…" },
  ];
  return <Card className="si-readme-card si-readme-user-card" label="README 用户区块">
    <div className="si-readme-card-heading"><h2>用户区块</h2><InfoTooltip label="用户区块说明" content="由你和 Agent 编辑，直接持久化到项目 README.md，SiteIndex 不会自动覆盖。" /></div>
    {missingBlocks?.length ? <Notice tone="warn" title="README 段落缺失">缺少：{missingBlocks.map((key) => userBlockTitles[key]).join("、")}。保存后会补齐标题并写入内容。</Notice> : null}
    {fields.map(({ key, label, rows, placeholder }) => <label className="si-readme-field" key={key}>
      <span>{label}</span>
      <textarea className="si-readme-textarea" rows={rows} value={blocks[key]} placeholder={placeholder} onChange={(event) => onChange(key, event.target.value)} aria-label={label} />
    </label>)}
    <div className="si-readme-edit-actions">
      <Button disabled={saving} onClick={onReset}>撤销</Button>
      <Button variant="primary" disabled={saving} onClick={onSave}>{saving ? "保存中…" : "保存"}</Button>
    </div>
  </Card>;
}

function AutoBlocksCard({ data }: { data: ReadmeData }) {
  return <Card className="si-readme-card si-readme-auto-card" label="README 自动区块">
    <div className="si-readme-card-heading"><h2>自动区块</h2><InfoTooltip label="自动区块说明" content={`由 SiteIndex 生成；删除标记后不会自动恢复。${latestUpdate(data)}`} /></div>
    {data.auto_blocks.map((block) => <div className="si-readme-auto-row" key={block.id}>
        <div className="si-readme-auto-label"><strong>{block.title || blockTitles[block.id] || block.id}</strong><code>{block.id}</code></div>
        <span>{block.schedule}</span>
      </div>)}
  </Card>;
}

export function ReadmeEditorPanel({ projectId, projectPath, embedded = false }: {
  projectId: string;
  projectPath: string;
  embedded?: boolean;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [draft, setDraft] = useState<ReadmeData["user_blocks"]>({ overview: "", focus: "", rules: "" });
  const [saving, setSaving] = useState(false);
  const baseline = useRef<ReadmeData | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [saveError, setSaveError] = useState("");
  const { refreshing, refresh } = useReadmeRefresh(projectId, projectPath);
  const keys = Object.keys(userBlockTitles) as (keyof ReadmeData["user_blocks"])[];
  const dirty = keys.some((key) => baseline.current && draft[key] !== baseline.current.user_blocks[key]);
  useUnsavedChanges(dirty);
  const readmeQuery = useQuery({ queryKey: ["readme", projectId], queryFn: () => api.readme.get(projectId) });
  const data = readmeQuery.data;

  useEffect(() => {
    baseline.current = null;
    setSaveError("");
  }, [projectId]);
  useEffect(() => {
    if (!data) return;
    const previous = baseline.current;
    const current = draftRef.current;
    const dirtyKeys = keys.filter((key) => previous && current[key] !== previous.user_blocks[key]);
    setDraft({ ...data.user_blocks, ...Object.fromEntries(dirtyKeys.map((key) => [key, current[key]])) });
    // 存在草稿时保留旧 revision，让 Core 检测外部并发修改。
    baseline.current = dirtyKeys.length && previous ? {
      ...data, revision: previous.revision,
      user_blocks: { ...data.user_blocks, ...Object.fromEntries(dirtyKeys.map((key) => [key, previous.user_blocks[key]])) },
    } : data;
  }, [data, projectId]);

  const onOpen = async () => {
    try { await api.shell.openPath(projectPath.replace(/[\\/]+$/, "") + "/" + PATHS.readme); toast.success("已在编辑器中打开 README.md。"); }
    catch (cause) { toast.error(apiErrorMessage(cause, "打开 README.md 失败。")); }
  };
  const onCopy = async () => {
    try {
      await api.shell.copyText(buildReadmeEditInstruction(projectPath));
      toast.success("README 编辑指令已复制。");
    } catch (cause) { toast.error(apiErrorMessage(cause, "复制 README 编辑指令失败。")); }
  };
  const reload = async () => {
    if (dirty && !window.confirm("重新载入将放弃未保存的 README 修改，继续吗？")) return;
    try {
      const result = await readmeQuery.refetch({ throwOnError: true });
      if (result.data) { baseline.current = result.data; setDraft(result.data.user_blocks); setSaveError(""); toast.success("README 已重新载入。"); }
    } catch (cause) { toast.error(apiErrorMessage(cause, "重新载入 README 失败，草稿已保留。")); }
  };
  const onSave = async () => {
    const original = baseline.current;
    if (saving || !original) return;
    const submitted = { ...draft };
    const dirtyPaths = keys.filter((key) => submitted[key] !== original.user_blocks[key] || original.missing_user_blocks?.includes(key));
    if (!dirtyPaths.length) return;
    setSaving(true);
    try {
      if (!original.revision) throw new Error("README 缺少版本信息，请重新载入后保存。");
      await api.readme.saveUserBlocks(projectId, submitted, {
        revision: original.revision, dirty_paths: dirtyPaths,
        clear: dirtyPaths.filter((key) => submitted[key] === ""),
      });
      const latest = await api.readme.get(projectId);
      baseline.current = latest;
      setDraft((current) => ({ ...latest.user_blocks, ...Object.fromEntries(keys.filter((key) => current[key] !== submitted[key]).map((key) => [key, current[key]])) }));
      queryClient.setQueryData(["readme", projectId], latest);
      setSaveError("");
      toast.success("README 用户区块已保存到项目 README.md。");
    } catch (cause) {
      const reason = apiErrorMessage(cause, cause instanceof Error ? cause.message : "保存用户区块失败。");
      setSaveError(reason); toast.error(reason);
    } finally { setSaving(false); }
  };

  return <div className="si-readme-panel" id={embedded ? "readme" : undefined}>
    {embedded && <div className="si-config-card-title">
      <h2 id="readme-heading">项目说明（README）</h2>
      <div className="si-config-feed-actions">
        <Button size="small" onClick={() => void onOpen()}>在编辑器中打开</Button>
        <Button size="small" onClick={() => void onCopy()}>复制指令</Button>
        <Button size="small" disabled={refreshing} onClick={() => void refresh()}>{refreshing ? "刷新中…" : "刷新自动区块"}</Button>
      </div>
    </div>}
    {saveError && <Notice tone="warn" title="README 保存失败，草稿已保留" action={<Button onClick={() => void reload()}>重新载入</Button>}>{saveError}</Notice>}
    {readmeQuery.isLoading ? <div className="si-page-loading" role="status">正在加载 README…</div> : readmeQuery.isError || !data ? <ApiErrorNotice label="README 内容加载失败。" error={readmeQuery.error} onRetry={() => void readmeQuery.refetch()} /> : <div className="si-readme-layout">
      <UserBlocksCard blocks={draft} missingBlocks={data.missing_user_blocks} onChange={(key, value) => setDraft((current) => ({ ...current, [key]: value }))} onReset={() => { if (!dirty || window.confirm("放弃未保存的 README 修改？")) { baseline.current = data; setDraft(data.user_blocks); setSaveError(""); } }} onSave={() => void onSave()} saving={saving} />
      <AutoBlocksCard data={data} />
    </div>}
  </div>;
}

export function ReadmePage() {
  const { id = "demo" } = useParams();
  const toast = useToast();
  const projectQuery = useQuery({ queryKey: projectQueryKeys.detail(id), queryFn: () => api.projects.get(id) });
  const project = projectQuery.data?.summary;
  const { refreshing, refresh } = useReadmeRefresh(id, project?.path ?? "");

  const onOpen = async () => {
    if (!project) return;
    try { await api.shell.openPath(project.path.replace(/[\\/]+$/, "") + "/" + PATHS.readme); toast.success("已在编辑器中打开 README.md。"); }
    catch (cause) { toast.error(apiErrorMessage(cause, "打开 README.md 失败。")); }
  };
  const onCopy = async () => {
    try {
      await api.shell.copyText(buildReadmeEditInstruction(project?.path ?? ""));
      toast.success("README 编辑指令已复制。");
    } catch (cause) { toast.error(apiErrorMessage(cause, "复制 README 编辑指令失败。")); }
  };
  const stateHeader = <div className="si-project-header si-project-header-single">README</div>;
  if (projectQuery.isLoading) return <PageFrame kind="project" scroll="content" header={stateHeader}><div className="si-page-loading" role="status">正在加载项目信息…</div></PageFrame>;
  if (projectQuery.isError || !project) return <PageFrame kind="project" scroll="content" header={stateHeader}><ApiErrorNotice page label="项目 README 页面加载失败。" error={projectQuery.error} onRetry={() => void projectQuery.refetch()} /></PageFrame>;

  return <PageFrame kind="project" scroll="content" header={<ProjectHeader project={project} activeTab="settings" hasTabPanel actions={<><Button onClick={() => void onOpen()}>在编辑器中打开</Button><Button onClick={() => void onCopy()}>复制 README 编辑指令</Button><Button variant="primary" disabled={refreshing} onClick={() => void refresh()}>{refreshing ? "刷新中…" : "刷新 README"}</Button></>} />}><div className="si-page si-readme-page">
    <ProjectTabPanel projectId={project.id} tab="settings">
      <ReadmeEditorPanel projectId={project.id} projectPath={project.path} />
    </ProjectTabPanel>
  </div></PageFrame>;
}
import "./readme/page.css";
