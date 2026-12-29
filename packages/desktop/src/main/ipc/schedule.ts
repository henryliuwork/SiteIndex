import { dialog } from "electron";
import type { ScheduleState } from "@siteindex/shared";
import type { IpcHandlerImplementations } from "../ipc-registry.js";
import type { IpcContext } from "./context.js";
import { invalidSchedule, isScheduleConfig } from "./validators.js";
import type { ScheduleRuntimeStatus } from "../scheduler/schedule.js";
import { scheduleErrorDetail, scheduleIpcError } from "../error-detail.js";
import { desktopErrorLogEntry } from "../diagnostic-log.js";

export function createScheduleHandlers(context: IpcContext): IpcHandlerImplementations {
  const handlers: IpcHandlerImplementations = {
    "schedule.get": async (id) =>
      context.withProject(id, async (projectId) => {
        const state = await context.core.schedule.get(projectId);
        return { ...await context.scheduler.getState(projectId, context.projects.resolveProject(projectId), state.config),
          revision: state.revision };
      }),
    "schedule.save": async (id, config, options) =>
      context.withProject(id, async (projectId) => {
        if (!isScheduleConfig(config)) throw invalidSchedule();
        const saved = await context.core.schedule.save(projectId, config,
          options as Parameters<typeof context.core.schedule.save>[2]);
        const runner = await context.core.runner.get(projectId);
        await context.reconcileSchedules(true);
        const state = await context.scheduler.getState(
          projectId,
          context.projects.resolveProject(projectId),
          saved.config,
        );
        // 非执行设备只保存配置，不注册系统任务；提示由界面根据执行设备状态显示，
        // 不再弹出阻塞 IPC 的原生对话框。
        if (!runner.is_this_device) return { ...state, revision: saved.revision, registered: false } satisfies ScheduleState;
        return { ...state, revision: saved.revision };
      }),
    "schedule.verify": async (id, options) =>
      context.withProject(id, async (projectId) => {
        await context.waitForProjectScheduleReconciliation?.(projectId);
        const [schedule, runner] = await Promise.all([
          context.core.schedule.get(projectId),
          context.core.runner.get(projectId),
        ]);
        const definition = {
          projectId,
          projectPath: context.projects.resolveProject(projectId),
          config: schedule.config,
          isThisDevice: runner.is_this_device,
        };
        let verification = await context.scheduler.verify(definition);
        let repaired = false;
        if (
          options &&
          typeof options === "object" &&
          "repair" in options &&
          options.repair === true &&
          verification.repairable
        ) {
          let status: ScheduleRuntimeStatus;
          try {
            status = await context.reconcileSchedules(true);
          } catch (error) {
            return {
              ...verification,
              state: "error" as const,
              message: "计划任务修复失败，请查看诊断信息。",
              repaired: false,
              error_detail: scheduleErrorDetail("schedule.verify.repair", error),
            };
          }
          if (status.authorization_required) {
            return {
              ...verification,
              state: "error" as const,
              mode: status.mode === "resident" ? "resident" as const : "system_task" as const,
              message: "计划任务需要管理员授权，授权后请重新核验。",
              repaired: false,
              error_detail: scheduleErrorDetail("schedule.verify.repair",
                Object.assign(new Error("计划任务需要管理员授权。"), { code: "AUTHORIZATION_REQUIRED" })),
            };
          }
          verification = await context.scheduler.verify(definition);
          repaired = verification.state === "ok";
        }
        return {
          ...verification,
          ...(options && typeof options === "object" && "repair" in options && options.repair === true
            ? { repaired }
            : {}),
        };
      }),
    "schedule.status": () => context.scheduler.getRuntimeStatus(),
    "schedule.reauthorize": () => context.reconcileSchedules(true),
    "schedule.listOrphans": async () => {
      const entries = await context.projects.refresh(await context.settings.get());
      return context.scheduler.listOrphans(entries.map(({ path: projectPath }) => ({ projectPath })));
    },
    "schedule.listSystemTasks": async () => {
      const entries = await context.projects.refresh(await context.settings.get());
      const projects = await Promise.all(
        entries.map(async ({ id, path: projectPath }) => ({
          projectId: id,
          projectPath,
          config: await context.core.schedule
            .get(id)
            .then(({ config }) => config)
            .catch(() => null),
        })),
      );
      return context.scheduler.listSystemTasks(projects);
    },
    "schedule.removeOrphan": async (taskName) => {
      const batch = Array.isArray(taskName);
      const names = batch ? taskName.filter((name) => typeof name === "string" && name.trim()) : [taskName];
      const requested = new Set<string>();
      for (const name of names) {
        if (typeof name !== "string" || !name.replace(/^\\+/, "").toLowerCase().startsWith("siteindex")) {
          throw { code: "CONFIG_INVALID", message: "只能清理名称以 SiteIndex 开头的计划任务。" };
        }
        requested.add(name.toLowerCase());
      }
      if (!requested.size) return;
      const entries = await context.projects.refresh(await context.settings.get());
      const orphans = await context.scheduler.listOrphans(entries.map(({ path: projectPath }) => ({ projectPath })));
      const matched = orphans.filter((item) => requested.delete(item.taskName.toLowerCase()));
      const orphan = matched[0];
      if (!orphan) throw { code: "PROJECT_NOT_FOUND", message: "该计划任务不在孤立任务列表中。" };
      if (batch) {
        const lines = matched.slice(0, 8).map((item) => `${item.taskName}：${item.path}`);
        if (matched.length > 8) lines.push(`…等共 ${matched.length} 个`);
        const confirmation = await dialog.showMessageBox({
          type: "warning",
          title: "批量清理孤立计划任务",
          message: `确认清理 ${matched.length} 个孤立计划任务吗？`,
          detail: lines.join("\n"),
          buttons: ["取消", "全部清理"],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        if (confirmation.response !== 1) return;
        if (context.scheduler.removeOrphans) {
          await context.scheduler.removeOrphans(matched.map((item) => item.taskName));
        } else {
          for (const item of matched) await context.scheduler.removeOrphan(item.taskName);
        }
        return;
      }
      const confirmation = await dialog.showMessageBox({
        type: "warning",
        title: "清理孤立计划任务",
        message: `确认删除计划任务“${orphan.taskName}”吗？`,
        detail: `项目路径：${orphan.path}\n原因：${orphan.reason}`,
        buttons: ["取消", "删除任务"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (confirmation.response !== 1) return;
      await context.scheduler.removeOrphan(orphan.taskName);
    },
  };
  return Object.fromEntries(Object.entries(handlers).map(([operation, handler]) => [operation,
    async (...args: unknown[]) => {
      try {
        const result = await handler(...args);
        if (operation === "schedule.verify" && result && typeof result === "object" &&
          "state" in result && result.state === "error") {
          const detail = "error_detail" in result && result.error_detail && typeof result.error_detail === "object"
            && "cause" in result.error_detail ? result.error_detail.cause : undefined;
          try { context.logError?.(desktopErrorLogEntry(operation,
            new Error(typeof detail === "string" ? detail : "计划任务核验返回错误状态。"))); }
          catch { /* Keep the verification result. */ }
        }
        return result;
      }
      catch (error) {
        try { context.logError?.(desktopErrorLogEntry(operation, error)); } catch { /* Keep the original error. */ }
        throw scheduleIpcError(operation, error);
      }
    },
  ])) as IpcHandlerImplementations;
}
