import { describe, expect, it, vi } from "vitest";

const { showMessageBox } = vi.hoisted(() => ({ showMessageBox: vi.fn(async () => ({ response: 0 })) }));
vi.mock("electron", () => ({ dialog: { showMessageBox } }));

import { createScheduleHandlers } from "./schedule.js";
import type { IpcContext } from "./context.js";

function testContext() {
  const refresh = vi.fn(async () => [{ id: "active" as never, path: "C:\\Synthetic\\active" }]);
  const listOrphans = vi.fn(async () => [
    { taskName: "\\SiteIndex\\moved-daily", path: "C:\\Synthetic\\missing", reason: "目录不存在" },
  ]);
  const removeOrphan = vi.fn(async () => undefined);
  const context = {
    settings: { get: vi.fn(async () => ({ projects_root: "", extra_projects: [] })) },
    projects: { refresh },
    scheduler: { listOrphans, removeOrphan },
  } as unknown as IpcContext;
  return { context, refresh, listOrphans, removeOrphan };
}

describe("schedule orphan IPC confirmation", () => {
  it("requires explicit confirmation and enumerates through the project catalog", async () => {
    showMessageBox.mockClear();
    const { context, refresh, listOrphans, removeOrphan } = testContext();
    const handlers = createScheduleHandlers(context);
    await expect(handlers["schedule.listOrphans"]?.()).resolves.toHaveLength(1);
    expect(refresh).toHaveBeenCalledOnce();
    expect(listOrphans).toHaveBeenCalledWith([{ projectPath: "C:\\Synthetic\\active" }]);

    showMessageBox.mockResolvedValueOnce({ response: 0 });
    await expect(handlers["schedule.removeOrphan"]?.("\\SiteIndex\\moved-daily")).resolves.toBeUndefined();
    expect(removeOrphan).not.toHaveBeenCalled();

    showMessageBox.mockResolvedValueOnce({ response: 1 });
    await handlers["schedule.removeOrphan"]?.("\\SiteIndex\\moved-daily");
    expect(removeOrphan).toHaveBeenCalledWith("\\SiteIndex\\moved-daily");
  });

  it("rejects tasks outside the SiteIndex namespace before showing confirmation", async () => {
    showMessageBox.mockClear();
    const { context, removeOrphan } = testContext();
    await expect(
      createScheduleHandlers(context)["schedule.removeOrphan"]?.("\\Other\\backup-daily"),
    ).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });
    expect(showMessageBox).not.toHaveBeenCalled();
    expect(removeOrphan).not.toHaveBeenCalled();
  });

  it("confirms once for unique current orphans and limits the preview to eight paths", async () => {
    showMessageBox.mockClear().mockResolvedValueOnce({ response: 1 });
    const { context, listOrphans, removeOrphan } = testContext();
    const removeOrphans = vi.fn(async () => undefined);
    context.scheduler.removeOrphans = removeOrphans;
    const tasks = Array.from({ length: 10 }, (_, i) => ({
      taskName: "\\SiteIndex\\missing-" + i,
      path: "C:\\Synthetic\\missing-" + i,
      reason: "目录不存在",
    }));
    listOrphans.mockResolvedValueOnce(tasks);
    const names = tasks.slice(0, 9).map(({ taskName }) => taskName);
    await createScheduleHandlers(context)["schedule.removeOrphan"]?.([
      "", "  ", names[0]!.toLowerCase(), ...names, "\\SiteIndex\\no-longer-orphaned",
    ]);

    expect(showMessageBox).toHaveBeenCalledOnce();
    expect(showMessageBox).toHaveBeenCalledWith(expect.objectContaining({
      title: "批量清理孤立计划任务",
      message: "确认清理 9 个孤立计划任务吗？",
      detail: [...tasks.slice(0, 8).map((task) => task.taskName + "：" + task.path), "…等共 9 个"].join("\n"),
      buttons: ["取消", "全部清理"],
    }));
    expect(removeOrphans).toHaveBeenCalledOnce();
    expect(removeOrphans).toHaveBeenCalledWith(names);
    expect(removeOrphan).not.toHaveBeenCalled();
  });

  it("does not remove anything after batch cancellation", async () => {
    showMessageBox.mockClear().mockResolvedValueOnce({ response: 0 });
    const { context, removeOrphan } = testContext();
    context.scheduler.removeOrphans = vi.fn();
    await createScheduleHandlers(context)["schedule.removeOrphan"]?.(["\\SiteIndex\\moved-daily"]);
    expect(showMessageBox).toHaveBeenCalledOnce();
    expect(context.scheduler.removeOrphans).not.toHaveBeenCalled();
    expect(removeOrphan).not.toHaveBeenCalled();
  });

  it("rejects the whole batch before enumeration if any name is outside SiteIndex", async () => {
    showMessageBox.mockClear();
    const { context, refresh, removeOrphan } = testContext();
    await expect(createScheduleHandlers(context)["schedule.removeOrphan"]?.([
      "\\SiteIndex\\moved-daily", "\\Other\\backup-daily",
    ])).rejects.toMatchObject({ code: "CONFIG_INVALID", message: "只能清理名称以 SiteIndex 开头的计划任务。" });
    expect(refresh).not.toHaveBeenCalled();
    expect(showMessageBox).not.toHaveBeenCalled();
    expect(removeOrphan).not.toHaveBeenCalled();
  });

  it("skips empty batches and rejects stale selections without prompting", async () => {
    showMessageBox.mockClear();
    const { context, refresh, removeOrphan } = testContext();
    const remove = createScheduleHandlers(context)["schedule.removeOrphan"]!;
    await remove(["", "  "]);
    expect(refresh).not.toHaveBeenCalled();
    await expect(remove(["\\SiteIndex\\active-daily"])).rejects.toMatchObject({
      code: "PROJECT_NOT_FOUND", message: "该计划任务不在孤立任务列表中。",
    });
    expect(showMessageBox).not.toHaveBeenCalled();
    expect(removeOrphan).not.toHaveBeenCalled();
  });

  it("falls back to single removals after one confirmation for older schedulers", async () => {
    showMessageBox.mockClear().mockResolvedValueOnce({ response: 1 });
    const { context, listOrphans, removeOrphan } = testContext();
    const names = ["\\SiteIndex\\moved-daily", "\\SiteIndex\\moved-weekly"];
    listOrphans.mockResolvedValueOnce(names.map((taskName) => ({
      taskName, path: "C:\\Synthetic\\missing", reason: "目录不存在",
    })));
    await createScheduleHandlers(context)["schedule.removeOrphan"]?.(names);
    expect(showMessageBox).toHaveBeenCalledOnce();
    expect(removeOrphan.mock.calls).toEqual(names.map((name) => [name]));
  });
});
