import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as Dialog from "@radix-ui/react-dialog";
import type { SkillInfo, SkillTargetStatus, WorkspaceImportCheckResult } from "@siteindex/shared";
import { api, apiErrorMessage } from "../api";
import { invalidateProjectSummary } from "../project-queries";
import { Button } from "./primitives";
import { EmptyState, Notice } from "./layout-primitives";
import { useToast } from "./overlays";

function safeRelativePath(path: string): string | null {
  const normalized = path.trim().replaceAll("\\", "/");
  if (!normalized || normalized.startsWith("/") || /^[a-z]:/i.test(normalized)) return null;
  const segments = normalized.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) return null;
  return normalized;
}

function relativePaths(result: WorkspaceImportCheckResult): string[] {
  return [...new Set([...result.issues.map(({ path }) => path), ...result.repaired])]
    .map(safeRelativePath)
    .filter((path): path is string => path !== null);
}

function agentInstruction(paths: string[]): string {
  return [
    "请读取项目相对路径 _site-index/workspace.json，并对照项目现有目录逐项核对以下路径。",
    "逐项输出：逻辑键、当前映射、实际候选路径、冲突或状态、最小映射修正方案；优先保留原目录。",
    "只提出可执行建议；用户确认前不要改动文件，不要新增、编辑、删除、重命名、移动或覆盖任何文件。",
    "只使用下列项目相对路径；不要复制绝对路径、凭据或其他敏感数据。",
    ...paths.map((path) => `- ${path}`),
  ].join("\n");
}

interface ProjectSkillPreview {
  skill: SkillInfo;
  target?: SkillTargetStatus;
  error?: string;
}

function projectSkillStatusLabel(preview: ProjectSkillPreview): string {
  if (preview.error) return `状态读取失败：${preview.error}`;
  if (preview.skill.retired) return "已退役 · 保留副本";
  if (!preview.target) return "未返回本项目状态";
  if (preview.target.local_newer) return "本地版本较新（不覆盖）";
  switch (preview.target.status) {
    case "latest": return "最新";
    case "outdated": return "旧版";
    case "not_installed": return "未安装";
    case "unknown_path": return "路径未知";
  }
}

async function readProjectSkillPreview(projectId: string): Promise<ProjectSkillPreview[]> {
  if (typeof api.skills?.list !== "function" || typeof api.skills?.targets !== "function") {
    throw new Error("当前桌面端未提供 Skill 状态查询接口。");
  }
  const skills = await api.skills.list();
  return Promise.all(skills.map(async (skill) => {
    try {
      const targets = await api.skills.targets(skill.name);
      return { skill, target: targets.find(({ target_id }) => target_id === `project:${projectId}`) };
    } catch (cause) {
      return { skill, error: apiErrorMessage(cause, "无法读取此 Skill 的项目状态。") };
    }
  }));
}

export function WorkspaceUpdateDialog({
  projectId, open, onOpenChange,
}: {
  projectId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const updateDirectory = api.workspace?.updateDirectory;
  const skillStatusQuery = useQuery({
    queryKey: ["workspace-update-skill-status", projectId],
    queryFn: () => readProjectSkillPreview(projectId),
    enabled: open && Boolean(projectId),
  });
  const [result, setResult] = useState<WorkspaceImportCheckResult | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const requestId = useRef(0);

  const runUpdate = useCallback(async (apply: boolean, notify: boolean) => {
    if (!projectId || typeof updateDirectory !== "function") return;
    const currentRequest = ++requestId.current;
    setBusy(true);
    setError("");
    try {
      const next = await updateDirectory(projectId, apply ? { apply: true } : undefined);
      if (currentRequest !== requestId.current) return;
      setResult(next);
      if (apply) {
        await Promise.all([
          invalidateProjectSummary(queryClient, projectId),
          queryClient.invalidateQueries({ queryKey: ["skills"] }),
          queryClient.invalidateQueries({ queryKey: ["workspace-update-skill-status", projectId] }),
        ]);
      }
      if (notify) {
        if (apply) toast.success(`项目工作区更新完成，本次新增 ${next.repaired.length} 个路径。`);
        else toast.success(next.issues.length ? `检查完成，发现 ${next.issues.length} 项差异。` : "检查完成，没有需要补充的内容。");
      }
    } catch (cause) {
      if (currentRequest !== requestId.current) return;
      const message = apiErrorMessage(cause, "项目工作区更新失败，请重试。");
      setError(message);
      toast.error(message);
    } finally {
      if (currentRequest === requestId.current) setBusy(false);
    }
  }, [projectId, queryClient, toast, updateDirectory]);

  useEffect(() => {
    if (!open) {
      requestId.current += 1;
      setBusy(false);
      setResult(null);
      setError("");
      return;
    }
    setResult(null);
    setError("");
    void runUpdate(false, false);
  }, [open, projectId, runUpdate]);

  const issues = result?.issues ?? [];
  const additions = issues.filter((issue) => issue.auto_fixable);
  const preserved = issues.filter((issue) => !issue.auto_fixable);
  const paths = result ? relativePaths(result) : [];
  const unavailable = typeof updateDirectory !== "function";

  const copyInstruction = async () => {
    if (paths.length === 0) return;
    try {
      await api.shell.copyText(agentInstruction(paths));
      toast.success("核对指令已复制。路径仅包含项目相对路径。");
    } catch (cause) {
      toast.error(apiErrorMessage(cause, "复制核对指令失败，请重试。"));
    }
  };

  return <Dialog.Root open={open} onOpenChange={(nextOpen) => {
    if (busy) return;
    onOpenChange(nextOpen);
  }}>
    <Dialog.Portal>
      <Dialog.Overlay className="si-dialog-overlay" />
      <Dialog.Content className="si-confirm-dialog si-workspace-update-dialog" aria-busy={busy}>
        <Dialog.Title className="si-dialog-title">更新项目工作区</Dialog.Title>
        <Dialog.Description className="si-dialog-description">
          先查看差异，再确认是否补充缺失内容。更新只新增缺失文件，不会覆盖、移动或修改已有文件；冲突项会原样保留。
        </Dialog.Description>
        <div className="si-workspace-update-content">
          {unavailable && <Notice tone="info" title="项目工作区更新暂不可用">当前桌面端未提供项目目录更新功能。Skill 状态仍可查看，但目录不会被修改。</Notice>}
          {busy && <p className="si-workspace-update-loading" role="status" aria-live="polite">正在检查项目工作区…</p>}
          {error && <Notice tone="error" title="更新检查失败">{error}</Notice>}
          <section className="si-workspace-update-group si-workspace-update-skill-status" aria-label="项目 Skill 版本与状态">
            <h3>项目 Skill 版本与状态</h3>
            {skillStatusQuery.isLoading && <p className="si-workspace-update-hint" role="status">正在读取 Skill 状态…</p>}
            {skillStatusQuery.isError && <Notice tone="warn" title="Skill 状态读取失败" action={<Button type="button" onClick={() => void skillStatusQuery.refetch()}>重试</Button>}>
              {apiErrorMessage(skillStatusQuery.error, "当前运行环境未提供 Skill 状态。目录差异仍可单独检查。")}
            </Notice>}
            {skillStatusQuery.data?.length === 0 && <p className="si-workspace-update-hint">接口返回了空的 Skill 清单。</p>}
            {skillStatusQuery.data && skillStatusQuery.data.length > 0 && <ul className="si-workspace-update-skill-list">
              {skillStatusQuery.data.map((preview) => <li className="si-workspace-update-skill-row" key={preview.skill.name}>
                <span className="si-workspace-update-skill-identity"><code>{preview.skill.name}</code><small>内置版本 {preview.skill.version}</small></span>
                <span className={preview.error ? "si-workspace-update-skill-state is-error" : "si-workspace-update-skill-state"}>{projectSkillStatusLabel(preview)}</span>
              </li>)}
            </ul>}
            {skillStatusQuery.data?.some(({ error: statusError }) => Boolean(statusError)) && <Button type="button" size="small" disabled={skillStatusQuery.isFetching} onClick={() => void skillStatusQuery.refetch()}>重新检查 Skill 状态</Button>}
          </section>
          {result && additions.length > 0 && <section className="si-workspace-update-group" aria-label="可补充的缺失内容">
            <h3>可补充的缺失内容 · {additions.length}</h3>
            <ul>{additions.map((issue) => <li key={issue.path + ":" + issue.code}>
              <code>{safeRelativePath(issue.path) ?? "路径无法安全展示"}</code>
              <p>{issue.message}</p>
            </li>)}</ul>
          </section>}
          {result && preserved.length > 0 && <section className="si-workspace-update-group is-preserved" aria-label="冲突或原样保留">
            <h3>冲突或原样保留 · {preserved.length}</h3>
            <p className="si-workspace-update-hint">这些项目不会被自动处理，请按建议手动核对。</p>
            <ul>{preserved.map((issue) => <li key={issue.path + ":" + issue.code}>
              <code>{safeRelativePath(issue.path) ?? "路径无法安全展示"}</code>
              <p>{issue.message}</p>
              <small>{issue.code}</small>
            </li>)}</ul>
          </section>}
          {result && result.repaired.length > 0 && <Notice tone="info" title={`本次实际新增 ${result.repaired.length} 个路径`}>
            <ul className="si-workspace-update-repaired">{result.repaired.map((path) => <li key={path}><code>{safeRelativePath(path) ?? "路径无法安全展示"}</code></li>)}</ul>
          </Notice>}
          {result && issues.length === 0 && result.repaired.length === 0 && <EmptyState title="没有需要更新的内容">现有目录保持不变。</EmptyState>}
          {result && paths.length > 0 && <Button type="button" onClick={() => void copyInstruction()}>复制给 Agent 核对目录差异的指令</Button>}
          {result && paths.length === 0 && issues.length > 0 && <p className="si-workspace-update-hint">返回路径不符合相对路径格式，未提供复制指令。</p>}
        </div>
        <div className="si-dialog-actions si-workspace-update-actions">
          {result && additions.length > 0 && <Button type="button" variant="primary" disabled={busy} onClick={() => void runUpdate(true, true)}>
            {busy ? "正在补充…" : `仅补充缺失项（${additions.length}）`}
          </Button>}
          {!unavailable && (result || error) && <Button type="button" disabled={busy} onClick={() => void runUpdate(false, true)}>重新检查</Button>}
          <Button type="button" variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>关闭</Button>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
