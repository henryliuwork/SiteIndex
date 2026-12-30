import { describe, expect, it, vi } from "vitest";
import { scheduleIpcError } from "../error-detail.js";
import { createSystemScheduler } from "./schedule.js";
import { runWindowsConsoleCommand } from "./windows-tasks.js";

const consoleCall = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (original) => {
  const { promisify } = await import("node:util");
  const real = await original<typeof import("node:child_process")>();
  const execFile = vi.fn((_file, _args, _options, callback) => callback(null, Buffer.from("936")));
  return { ...real, execFile: Object.assign(execFile, { [promisify.custom]: consoleCall }) };
});

describe("default Windows scheduler runner", () => {
  it("uses byte output for system listing and orphan removal, decoding CP936 diagnostics", async () => {
    const taskName = "\\SiteIndex\\demo-daily";
    const missing = Buffer.from("b4edcef33a20cfb5cdb3d5d2b2bbb5bdd6b8b6a8b5c4cec4bcfea1a3", "hex");
    consoleCall.mockImplementation(async (_file, args) => {
      if (args.includes("/FO")) return { stdout: Buffer.from('"' + taskName + '","N/A","Ready"') };
      throw { code: 1, stdout: missing, stderr: missing };
    });
    const scheduler = createSystemScheduler({ platform: "win32", executablePath: "demo.exe" });
    expect(await scheduler.listSystemTasks([])).toMatchObject([{ taskName }]);
    await scheduler.removeOrphan(taskName);
    expect(consoleCall.mock.calls.map(([, args]) => args[0])).toEqual(["/Query", "/Query", "/Query", "/Delete"]);
    for (const [, , options] of consoleCall.mock.calls) expect(options.encoding).toBe("buffer");
    const args = ["/Query", "/TN", taskName, "/XML"];
    await expect(runWindowsConsoleCommand("schtasks.exe", args)).rejects.toMatchObject({
      command: ["schtasks.exe", ...args], code: 1, exitCode: 1,
      stdout: "错误: 系统找不到指定的文件。", stderr: "错误: 系统找不到指定的文件。",
    });
  });

  it("summarizes sanitized failures without exposing stack frames or credentials", () => {
    const error = Object.assign(new Error("token=CANARY_CAUSE"), {
      exitCode: -1, stderr: "命令被拦截 password=CANARY_SECRET\n    at CANARY_STACK (demo.js:2:1)",
      command: ["schtasks.exe", "/TN", "CANARY_TASK"],
    });
    const result = scheduleIpcError("schedule.listOrphans", error);
    expect(result.detail).toBe("命令被拦截 [redacted]，退出码 -1");
    expect(JSON.stringify(result)).not.toContain("CANARY");
    expect(scheduleIpcError("schedule.verify", {
      error_detail: { code: "UNKNOWN", operation: "schedule.verify", cause: "任务服务不可用" },
    }).detail).toBe("任务服务不可用");
  });
});
