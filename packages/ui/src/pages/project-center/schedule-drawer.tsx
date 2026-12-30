import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import type { JobSchedule, ProjectSummary, ScheduleConfig, ScheduleState, Weekday } from "@siteindex/shared";
import { api, apiErrorMessage } from "../../api";
import { Button, Drawer, DrawerFooter, DrawerSection, DrawerState, Input, useToast } from "../../components";
import { useUnsavedChanges } from "../../components/use-unsaved-changes";
import { invalidateProjectSummary } from "../../project-queries";

export const jobLabels: Record<string, string> = {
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

const jobs = ["daily", "weekly", "monthly", "validate", "readme"] as const;
const weekdays: Weekday[] = [1, 2, 3, 4, 5, 6, 7];

export function ScheduleDrawer({ project, schedule, error, onRetry, onClose, onChanged }: {
  project: ProjectSummary;
  schedule?: ScheduleState;
  error?: unknown;
  onRetry?: () => void;
  onClose: () => void;
  onChanged: () => void;
}) {
  const navigate = useNavigate();
  const toast = useToast();
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  // 首次编辑时固定基准版本，后台刷新不能覆盖草稿或替换它的 revision。
  const [edit, setEdit] = useState<{ base: ScheduleState; draft: ScheduleConfig }>();
  const draft = edit?.draft ?? schedule?.config;
  const dirty = !!edit && JSON.stringify(edit.draft) !== JSON.stringify(edit.base.config);
  useUnsavedChanges(dirty);
  const readOnly = project.storage_location === "known_cloud_sync";
  const update = (job: typeof jobs[number], patch: Partial<JobSchedule>) => {
    if (!schedule || !draft) return;
    setEdit({ base: edit?.base ?? schedule, draft: { ...draft, [job]: { ...draft[job], ...patch } } });
  };

  const refresh = async () => {
    onChanged();
    await Promise.all([
      client.invalidateQueries({ queryKey: ["schedule", project.id] }),
      client.invalidateQueries({ queryKey: ["schedule-runtime"] }),
      invalidateProjectSummary(client, project.id),
    ]);
  };
  const claim = async () => {
    if (busy || readOnly) return;
    setBusy(true);
    try {
      const runner = await api.runner.claim(project.id);
      client.setQueryData(["runner", project.id], runner);
      await refresh();
      if (runner.is_this_device) toast.success("已改为本机执行。");
      else toast.error("执行设备仍未切换到本机。");
    } catch (cause) {
      toast.error(apiErrorMessage(cause, "切换执行设备失败。"));
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    if (busy || readOnly || !dirty || !draft || !edit) return;
    const day = draft.monthly.day_of_month ?? 1;
    if (!Number.isInteger(day) || day < 1 || day > 28) {
      toast.error("每月归档日期须为 1 到 28 日。");
      return;
    }
    for (const job of jobs) {
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(draft[job].time)) {
        toast.error(`请填写${jobLabels[job]}的执行时间。`);
        return;
      }
      if ((job === "weekly" || job === "readme") && draft[job].enabled && !draft[job].days?.length) {
        toast.error(`请为${jobLabels[job]}选择执行星期。`);
        return;
      }
    }
    setBusy(true);
    try {
      const saved = edit.base.revision
        ? await api.schedule.save(project.id, draft, { revision: edit.base.revision })
        : await api.schedule.save(project.id, draft);
      client.setQueryData(["schedule", project.id], saved);
      await refresh();
      toast.success("定时任务配置已保存。");
      onClose();
    } catch (cause) {
      toast.error(apiErrorMessage(cause, "保存定时任务配置失败。"));
    } finally {
      setBusy(false);
    }
  };

  return <Drawer open width="standard" title="定时任务配置" description={project.domain}
    hasUnsavedChanges={dirty} onOpenChange={(open) => { if (!open && !busy) onClose(); }}
    footer={<DrawerFooter>
      <Button disabled={busy} onClick={() => navigate(`/p/${project.id}/runs`)}>前往项目运行页</Button>
      {!readOnly && <Button variant="primary" disabled={!dirty || busy || !!error} onClick={() => void save()}>保存计划</Button>}
    </DrawerFooter>}>
    <DrawerState loading={!draft && !error} loadingLabel="正在读取定时任务…"
      error={error} errorLabel="计划读取失败。" onRetry={onRetry}>
      {draft && <>
        <DrawerSection title="执行设备" actions={!readOnly && project.is_runner === false &&
          <Button size="small" disabled={busy} onClick={() => void claim()}>改为本机执行</Button>}>
          {project.runner_device ?? (project.is_runner ? "本机" : "未指定")}
          {readOnly && " · 第三方同步目录，仅可查看"}
        </DrawerSection>
        {jobs.map((job) => {
          const item = draft[job];
          const label = jobLabels[job];
          return <DrawerSection key={job} title={label} actions={
            <label className="si-center-plan-control"><input type="checkbox" aria-label={`启用${label}`}
              checked={item.enabled} disabled={busy || readOnly}
              onChange={(event) => update(job, { enabled: event.target.checked })} />启用</label>
          }>
            <div className="si-center-plan-fields">
              {(job === "weekly" || job === "readme") && <div className="si-center-plan-days" role="group" aria-label={`${label}执行星期`}>
                {weekdays.map((day) => {
                  const days = item.days ?? [];
                  return <label key={day} className="si-center-plan-control">
                    <input type="checkbox" checked={days.includes(day)} disabled={busy || readOnly}
                      onChange={(event) => update(job, { days: event.target.checked
                        ? [...days, day].sort((a, b) => a - b) : days.filter((value) => value !== day) })} />
                    周{"日一二三四五六日"[day]}
                  </label>;
                })}
              </div>}
              {job === "monthly" && <label className="si-center-plan-control">每月
                <Input type="number" min={1} max={28} aria-label="每月归档日期" disabled={busy || readOnly}
                  value={item.day_of_month === 0 ? "" : item.day_of_month ?? 1}
                  onChange={(event) => update(job, { day_of_month: Number(event.target.value) })} />日
              </label>}
              <label className="si-center-plan-control">执行时间
                <Input type="time" aria-label={`${label}时间`} disabled={busy || readOnly} value={item.time}
                  onChange={(event) => update(job, { time: event.target.value })} />
              </label>
            </div>
          </DrawerSection>;
        })}
      </>}
    </DrawerState>
  </Drawer>;
}
