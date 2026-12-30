import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSystemScheduler, parseWindowsTaskNamesCsv } from "./schedule.js";
import type { WindowsTaskRegistrar } from "./windows-tasks.js";

const tempRoots: string[] = [];
afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("orphan scheduled tasks", () => {
  it("parses CSV names while retaining only the SiteIndex namespace", () => {
    expect(
      parseWindowsTaskNamesCsv(
        '"FIXTURE-PC","\\SiteIndex\\old-store-daily","N/A","Ready"\r\n"FIXTURE-PC","\\Other\\backup","N/A","Ready"\r\n"SiteIndex - removed-weekly","N/A","Ready"',
      ),
    ).toEqual(["\\SiteIndex\\old-store-daily", "SiteIndex - removed-weekly"]);
  });

  it("lists only SiteIndex tasks whose project path is missing or unregistered", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "siteindex-orphan-list-"));
    tempRoots.push(directory);
    const activePath = path.join(directory, "active-project");
    const missingPath = path.join(directory, "moved-project");
    await mkdir(activePath);
    const queried: string[] = [];
    const scheduler = createSystemScheduler({
      platform: "win32",
      executablePath: "unused.exe",
      runCommand: async (_file, args) => {
        if (args[0] === "/Query" && args[1] === "/FO") {
          return `"\\SiteIndex\\moved-daily","N/A","Ready"\r\n"\\SiteIndex\\active-daily","N/A","Ready"\r\n"\\Other\\backup","N/A","Ready"`;
        }
        const taskName = args[2] ?? "";
        queried.push(taskName);
        const projectPath = taskName.includes("moved") ? missingPath : activePath;
        return `<Task><Actions><Exec><Arguments>--run-job &quot;${projectPath}&quot; daily</Arguments></Exec></Actions></Task>`;
      },
    });

    await expect(scheduler.listOrphans([{ projectPath: activePath }])).resolves.toEqual([
      { taskName: "\\SiteIndex\\moved-daily", path: missingPath, reason: "任务指向的项目路径已不存在。" },
    ]);
    expect(queried).toEqual(["\\SiteIndex\\moved-daily", "\\SiteIndex\\active-daily"]);
  });

  it("uses inline COM XML when the CSV succeeds but the localized XML query fails", async () => {
    const taskName = "\\SiteIndex\\demo-daily";
    const runCommand = vi.fn(async (file: string, args: string[]) => {
      if (file === "powershell.exe") return JSON.stringify([{
        taskName, xml: '<Task><Arguments>--run-job "C:\\demo" daily</Arguments></Task>',
      }]);
      if (args.includes("/FO")) return `"${taskName}","N/A","Ready"`;
      throw new Error("系统找不到指定的文件。");
    });
    const scheduler = createSystemScheduler({ platform: "win32", executablePath: "demo.exe", runCommand });
    expect(await scheduler.listOrphans([])).toMatchObject([{ taskName, path: "C:\\demo" }]);
    expect(runCommand).toHaveBeenCalledTimes(3);
  });

  it("refuses to remove names outside SiteIndex and deletes only the requested task", async () => {
    const reconcile = vi.fn(async (..._args: Parameters<WindowsTaskRegistrar["reconcile"]>) => ({
      mode: "system" as const,
      authorization_required: false,
      registered_task_names: [],
    }));
    const scheduler = createSystemScheduler({
      platform: "win32",
      executablePath: "unused.exe",
      windowsTaskRegistrar: { reconcile },
    });

    await expect(scheduler.removeOrphan("\\Other\\backup-daily")).rejects.toThrow("SiteIndex");
    expect(reconcile).not.toHaveBeenCalled();
    await scheduler.removeOrphan("\\SiteIndex\\moved-daily");
    expect(reconcile).toHaveBeenCalledWith([], ["\\SiteIndex\\moved-daily"], [], true, "system");
  });

  it("uses one Windows batch and updates only the selected cache entries after authorization", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "siteindex-orphan-batch-"));
    tempRoots.push(directory);
    const runtimeStatePath = path.join(directory, "state.json");
    const names = ["\\SiteIndex\\moved-daily", "\\SiteIndex\\moved-weekly"];
    const remaining = "\\SiteIndex\\other-monthly";
    const orphaned = [...names, remaining].map((taskName) => ({
      taskName, path: "C:\\Synthetic\\missing", reason: "目录不存在",
    }));
    const state = {
      mode: "system", authorization_required: false,
      registered_task_names: [...names, remaining], orphaned_tasks: orphaned,
    };
    await writeFile(runtimeStatePath, JSON.stringify(state));
    const reconcile = vi.fn<WindowsTaskRegistrar["reconcile"]>()
      .mockResolvedValueOnce({ mode: "resident", authorization_required: true, registered_task_names: [] })
      .mockResolvedValueOnce({ mode: "system", authorization_required: false, registered_task_names: [] });
    const scheduler = createSystemScheduler({
      platform: "win32", executablePath: "unused.exe", runtimeStatePath, windowsTaskRegistrar: { reconcile },
    });

    await expect(scheduler.removeOrphans!([...names, "\\Other\\backup"])).rejects.toThrow("SiteIndex");
    expect(reconcile).not.toHaveBeenCalled();
    await expect(scheduler.removeOrphans!(names)).rejects.toThrow("管理员授权");
    expect(await readFile(runtimeStatePath, "utf8")).toBe(JSON.stringify(state));
    await scheduler.removeOrphans!(names);
    expect(reconcile.mock.calls).toEqual([
      [[], names, [], true, "system"],
      [[], names, [], true, "system"],
    ]);
    expect(JSON.parse(await readFile(runtimeStatePath, "utf8"))).toMatchObject({
      registered_task_names: [remaining], orphaned_tasks: [orphaned[2]],
    });
  });
});
