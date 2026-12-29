import * as Popover from "@radix-ui/react-popover";
import { ReleaseNotesMarkdown } from "./release-notes-markdown";
import { CheckCircle2, Download, RefreshCw } from "lucide-react";
import { api, apiErrorMessage } from "../api";
import { ApiErrorNotice } from "./ApiErrorNotice";
import { Button } from "./primitives";
import { useToast } from "./overlays";
import { displayVersion, formatUpdatePercent, useAnyRunningJob, useUpdatesController, type UpdateAction, type UpdateStatus } from "../updates";
import "./update-reminder.css";

function actionFor(status: UpdateStatus): UpdateAction | "manual" | null {
  if (status.state === "available") return "download";
  if (status.state === "ready") return "install";
  if (status.state === "error") return "check";
  if (status.state === "unsupported" && status.manual_url) return "manual";
  return null;
}

function buttonLabel(status: UpdateStatus): string {
  if (status.state === "available") return "下载更新";
  if (status.state === "ready") return "重启并安装";
  if (status.state === "error") return "重试";
  if (status.state === "unsupported") return "前往下载";
  return "";
}

export function UpdateReminder({ collapsed }: { collapsed: boolean }) {
  const controller = useUpdatesController();
  const toast = useToast();
  const runningQuery = useAnyRunningJob(controller.status?.state === "ready");
  const status = controller.status;
  const updates = controller.updates;
  if (!updates || !status || status.state === "idle" || status.state === "checking") return null;

  const action = actionFor(status);
  const runAction = async () => {
    if (action === "manual" && status.state === "unsupported" && status.manual_url) {
      try { await api.shell.openExternal(status.manual_url); toast.success("已打开更新下载页面。"); }
      catch (cause) { toast.error("无法打开下载页面：" + apiErrorMessage(cause, "请稍后重试。")); }
    } else if (action && action !== "manual") await controller.run(action);
  };
  const percent = formatUpdatePercent(status.percent);
  const label = status.state === "downloading"
    ? `正在下载 ${percent}%`
    : status.state === "ready" ? "新版本已就绪"
      : status.state === "error" ? "检查更新失败"
        : `有新版本 v${displayVersion(status.latest)}`;

  if (collapsed) {
    const disabled = !action || Boolean(controller.busy);
    return <div className="si-update-collapsed-wrap">
      <button className="si-update-collapsed" type="button" aria-label={label} title={label} disabled={disabled} onClick={() => void runAction()}>
        {status.state === "ready" ? <CheckCircle2 size={18} aria-hidden="true" /> : status.state === "error" ? <RefreshCw size={18} aria-hidden="true" /> : <Download size={18} aria-hidden="true" />}
        <span className={`si-update-dot si-update-dot-${status.state}`} aria-hidden="true" />
      </button>
    </div>;
  }

  const notes = status.state !== "error" && status.notes?.trim() ? status.notes : null;
  const notesTitle = `v${displayVersion(status.latest)} 更新说明`;
  return <section className={`si-update-reminder si-update-${status.state}`} aria-label="软件更新" aria-live="polite">
    <div className="si-update-reminder-heading">
      {status.state === "error" ? <ApiErrorNotice className="si-update-error-notice" label={label} error={controller.query.error} detail={status.error} /> : <strong>{label}</strong>}
      {status.state === "available" && <span>SiteIndex {displayVersion(status.current)}</span>}
    </div>
    {status.state === "downloading" && <div className="si-update-progress" role="progressbar" aria-label="更新下载进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
      <span style={{ width: `${percent}%` }} />
    </div>}
    {status.state === "ready" && runningQuery.data && <span className="si-update-deferred">将在当前任务完成后安装</span>}
    {status.state === "ready" && runningQuery.isLoading && <small className="si-update-deferred" role="status">正在读取当前任务状态…</small>}
    {status.state === "ready" && runningQuery.projectsQuery.isError && <ApiErrorNotice className="si-update-error-notice" label="项目列表读取失败，暂时无法确认当前是否有任务运行。" error={runningQuery.projectsQuery.error} onRetry={() => void runningQuery.projectsQuery.refetch()} />}
    {status.state === "ready" && runningQuery.isError && <ApiErrorNotice className="si-update-error-notice" label="当前任务状态读取失败。" error={runningQuery.error} onRetry={() => void runningQuery.refetch()} />}
    {(action || notes) && <div className="si-update-reminder-actions">
      {action && <Button size="small" variant={status.state === "ready" ? "primary" : "default"} disabled={Boolean(controller.busy) || (status.state === "ready" && (runningQuery.isLoading || runningQuery.projectsQuery.isError || runningQuery.isError))} onClick={() => void runAction()}>
        {controller.busy === "check" ? "检查中…" : controller.busy === "download" ? "开始下载…" : controller.busy === "install" ? "正在重启…" : buttonLabel(status)}
      </Button>}
      {notes && <Popover.Root>
        <Popover.Trigger asChild><Button size="small" variant="secondary">更新说明</Button></Popover.Trigger>
        <Popover.Portal>
          <Popover.Content className="si-update-notes-popover" aria-label={notesTitle} side="right" align="end" sideOffset={8}>
            <h2>{notesTitle}</h2>
            <ReleaseNotesMarkdown content={notes} />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>}
    </div>}
  </section>;
}
