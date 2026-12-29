import { useEffect, useImperativeHandle, useState, type RefObject } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PATHS, type ReadmeData } from "@siteindex/shared";
import { api, apiErrorMessage } from "../../api";
import { ApiErrorNotice, Button, InfoTooltip, Notice, useToast } from "../../components";
import { buildReadmeEditInstruction } from "../ReadmePage";
import { useReadmeRefresh } from "../readme/use-readme-refresh";
import type { SettingsEditor } from "./unsaved-navigation";

const titles = { overview: "项目概况", focus: "本月重点与注意事项", rules: "工作规则与偏好" };
const keys = Object.keys(titles) as (keyof ReadmeData["user_blocks"])[];

// 设置页需要在切组前等待写入和回读。保留第一次编辑时的版本，后台刷新不覆盖草稿。
export function SettingsReadmeEditor({ projectId, projectPath, editorRef, onDirtyChange }: {
  projectId: string;
  projectPath: string;
  editorRef: RefObject<SettingsEditor | null>;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const client = useQueryClient();
  const toast = useToast();
  const { refreshing, refresh } = useReadmeRefresh(projectId, projectPath);
  const readmeQuery = useQuery({ queryKey: ["readme", projectId], queryFn: () => api.readme.get(projectId) });
  const [draft, setDraft] = useState<{ original: ReadmeData; blocks: ReadmeData["user_blocks"] } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const original = draft?.original ?? readmeQuery.data;
  const blocks = draft?.blocks ?? original?.user_blocks;
  const dirty = Boolean(draft);
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);
  const discard = () => { setDraft(null); setSaveError(""); };
  const save = async () => {
    if (saving || !original || !blocks) return false;
    const changed = keys.filter(key => blocks[key] !== original.user_blocks[key] || original.missing_user_blocks?.includes(key));
    if (!changed.length) return true;
    setSaving(true);
    try {
      if (!original.revision) throw new Error("README 缺少版本信息，请重新载入后保存。");
      await api.readme.saveUserBlocks(projectId, blocks, {
        revision: original.revision, dirty_paths: changed, clear: changed.filter(key => blocks[key] === ""),
      });
      const latest = await api.readme.get(projectId);
      if (changed.some(key => latest.missing_user_blocks?.includes(key) || latest.user_blocks[key] !== blocks[key]))
        throw new Error("README 回读与草稿不一致。");
      client.setQueryData(["readme", projectId], latest);
      discard();
      toast.success("README 用户区块已保存到项目 README.md。");
      return true;
    } catch (error) {
      const message = apiErrorMessage(error, error instanceof Error ? error.message : "保存用户区块失败。");
      setSaveError(message);
      toast.error(message);
      return false;
    } finally { setSaving(false); }
  };
  useImperativeHandle(editorRef, () => ({ save, discard }));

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
      if (result.data) { discard(); toast.success("README 已重新载入。"); }
    } catch (cause) { toast.error(apiErrorMessage(cause, "重新载入 README 失败，草稿已保留。")); }
  };

  return <div className="si-readme-panel" id="readme">
    <div className="si-config-card-title">
      <div className="si-readme-card-heading"><h2 id="readme-heading">项目说明（README）</h2>
        <InfoTooltip label="用户区块说明" content="这三个区块由你和 Agent 编辑，保存到项目 README.md 后不会被自动覆盖。" /></div>
      <div className="si-config-feed-actions">
        <Button size="small" onClick={() => void onOpen()}>在编辑器中打开</Button>
        <Button size="small" onClick={() => void onCopy()}>复制指令</Button>
        <Button size="small" disabled={refreshing || saving} onClick={() => void refresh()}>{refreshing ? "刷新中…" : "刷新自动区块"}</Button>
      </div>
    </div>
    {saveError && <Notice tone="warn" title="README 保存失败，草稿已保留" action={<Button onClick={() => void reload()}>重新载入</Button>}>{saveError}</Notice>}
    {readmeQuery.isError && <ApiErrorNotice label="README 内容加载失败。" error={readmeQuery.error} onRetry={() => void readmeQuery.refetch()} />}
    {readmeQuery.isLoading && <div role="status">正在加载 README…</div>}
    {original && blocks && <div className="si-readme-user-embedded" aria-label="README 用户区块">
      {original.missing_user_blocks?.length ? <Notice tone="warn" title="README 段落缺失">缺少{original.missing_user_blocks.map(key => titles[key]).join("、")}，保存后会补齐标题。</Notice> : null}
      <div className="si-readme-fields-grid">
        {keys.map(key => <label key={key} className="si-readme-field">
          <span>{titles[key]}</span>
          <textarea className="si-readme-textarea" rows={4} aria-label={titles[key]} disabled={saving} value={blocks[key]} onChange={event => {
            const next = { ...blocks, [key]: event.target.value };
            setDraft(keys.some(k => next[k] !== original.user_blocks[k]) ? { original, blocks: next } : null);
          }} />
        </label>)}
      </div>
      <div className="si-readme-edit-actions">
        <Button disabled={saving} onClick={() => { if (!dirty || window.confirm("放弃未保存的 README 修改？")) discard(); }}>撤销</Button>
        <Button variant="primary" disabled={saving} onClick={() => void save()}>{saving ? "保存中…" : "保存"}</Button>
      </div>
    </div>}
  </div>;
}
