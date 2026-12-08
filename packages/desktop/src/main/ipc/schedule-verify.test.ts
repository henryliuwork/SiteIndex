import { describe, expect, it, vi } from "vitest";
import { createScheduleHandlers } from "./schedule.js";
import type { IpcContext } from "./context.js";
import type { ScheduleConfig } from "@siteindex/shared";

const config: ScheduleConfig = {
  daily: { enabled: true, days: [1], time: "02:00" },
  validate: { enabled: false, days: [1], time: "03:00" },
  weekly: { enabled: false, days: [1], time: "04:30" },
  readme: { enabled: false, days: [1], time: "05:00" },
  monthly: { enabled: false, day_of_month: 15, time: "06:15" },
  options: { wake_to_run: true, run_if_missed: true, notify_on_failure: false, validate_after_sync: false },
};

function context(verification: ReturnType<typeof vi.fn>, authorizationRequired = false) {
  const reconcileSchedules = vi.fn(async () => ({
    mode: "system" as const,
    authorization_required: authorizationRequired,
  }));
  const value = {
    core: {
      schedule: { get: vi.fn(async () => ({ config })) },
      runner: { get: vi.fn(async () => ({ is_this_device: true })) },
    },
    projects: { resolveProject: vi.fn(() => "C:\\Synthetic\\project") },
    scheduler: { verify: verification },
    reconcileSchedules,
    waitForProjectScheduleReconciliation: vi.fn(async () => undefined),
    withProject: async <T>(_id: unknown, run: (id: string) => Promise<T>) => run("synthetic-project"),
  } as unknown as IpcContext;
  return { value, reconcileSchedules };
}

describe("schedule.verify IPC", () => {
  it.each(["unregistered", "path_mismatch", "error"] as const)("repairs %s and verifies it again", async (state) => {
    const verify = vi
      .fn()
      .mockResolvedValueOnce({ state, mode: "system_task", repairable: true, message: "needs repair" })
      .mockResolvedValueOnce({ state: "ok", mode: "system_task", repairable: false });
    const { value, reconcileSchedules } = context(verify);
    const handler = createScheduleHandlers(value)["schedule.verify"];

    await expect(handler?.("synthetic-project", { repair: true })).resolves.toEqual({
      state: "ok", mode: "system_task", repairable: false, repaired: true,
    });
    expect(reconcileSchedules).toHaveBeenCalledOnce();
    expect(reconcileSchedules).toHaveBeenCalledWith(true);
    expect(verify).toHaveBeenCalledTimes(2);
  });

  it("reports when repair needs administrator authorization", async () => {
    const verify = vi.fn(async () => ({ state: "path_mismatch" as const, mode: "system_task", repairable: true }));
    const { value, reconcileSchedules } = context(verify, true);

    await expect(
      createScheduleHandlers(value)["schedule.verify"]?.("synthetic-project", { repair: true }),
    ).resolves.toMatchObject({
      state: "error",
      mode: "system_task",
      repairable: true,
      repaired: false,
      message: expect.stringContaining("管理员授权"),
    });
    expect(reconcileSchedules).toHaveBeenCalledOnce();
    expect(verify).toHaveBeenCalledOnce();
  });

  it("preserves repair metadata when registration throws", async () => {
    const { value, reconcileSchedules } = context(vi.fn(async () => ({
      state: "error", mode: "system_task", repairable: true,
    })));
    reconcileSchedules.mockRejectedValueOnce(new Error("registration failed"));
    await expect(createScheduleHandlers(value)["schedule.verify"]?.("synthetic-project", { repair: true }))
      .resolves.toMatchObject({ state: "error", mode: "system_task", repairable: true, repaired: false });
  });

  it.each([
    { state: "ok", mode: "resident", repairable: false },
    { state: "error", mode: "system_task", repairable: false },
    { state: "orphaned", mode: "system_task", repairable: false },
  ])("does not repair an ineligible verification: %j", async (verification) => {
    const { value, reconcileSchedules } = context(vi.fn(async () => verification));
    await expect(createScheduleHandlers(value)["schedule.verify"]?.("synthetic-project", { repair: true }))
      .resolves.toMatchObject({ ...verification, repaired: false });
    expect(reconcileSchedules).not.toHaveBeenCalled();
  });

  it("waits for background registration before returning verification to the project center", async () => {
    let finishRegistration!: () => void;
    const registration = new Promise<void>((resolve) => {
      finishRegistration = resolve;
    });
    const order: string[] = [];
    const verify = vi.fn(async () => {
      order.push("verify");
      return { state: "ok" as const };
    });
    const { value } = context(verify);
    value.waitForProjectScheduleReconciliation = vi.fn(async () => {
      order.push("registration-start");
      await registration;
      order.push("registration-finished");
    });
    const handler = createScheduleHandlers(value)["schedule.verify"];
    const verification = handler?.("synthetic-project");

    await Promise.resolve();
    expect(order).toEqual(["registration-start"]);
    expect(verify).not.toHaveBeenCalled();

    finishRegistration();
    await expect(verification).resolves.toMatchObject({ state: "ok" });
    expect(order).toEqual(["registration-start", "registration-finished", "verify"]);
  });

  it("adds diagnostic detail to a thrown schedule IPC error without exposing a canary", async () => {
    const { value } = context(vi.fn(async () => ({ state: "ok" as const })));
    value.scheduler.getRuntimeStatus = vi.fn(async () => {
      throw Object.assign(new Error("password=CANARY_PASSWORD"), {
        code: 5, stderr: "Authorization: Basic CANARY_BASIC",
        command: ["schtasks.exe", "/Query", "/TN", "CANARY_TASK"],
      });
    });
    const error = await Promise.resolve()
      .then(() => createScheduleHandlers(value)["schedule.status"]?.())
      .catch((reason: unknown) => reason);
    expect(error).toMatchObject({ code: "UNKNOWN", error_detail: { operation: "schedule.status",
      exitCode: 5, command: ["schtasks.exe", "/Query", "/TN", "[redacted]"] } });
    expect(JSON.stringify(error)).not.toMatch(/CANARY_PASSWORD|CANARY_BASIC|CANARY_TASK/u);
  });

  it("logs a returned verify error while preserving its state and IPC detail", async () => {
    const logError = vi.fn();
    const { value } = context(vi.fn(async () => ({ state: "error" as const,
      message: "计划任务核验失败。",
      error_detail: { code: "SCHEDULE_COMMAND_FAILED", operation: "schedule.verify",
        cause: "无法读取任务" } })));
    value.logError = logError;
    await expect(createScheduleHandlers(value)["schedule.verify"]?.("synthetic-project"))
      .resolves.toMatchObject({ state: "error", error_detail: { code: "SCHEDULE_COMMAND_FAILED" } });
    expect(logError).toHaveBeenCalledWith(expect.objectContaining({ operation: "schedule.verify",
      stack: expect.stringContaining("无法读取任务") }));
  });
});
