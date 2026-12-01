import { describe, expect, it } from "vitest";
import { EXIT, type RunLog } from "../src";

describe("run log contract", () => {
  it("keeps exit codes optional for older history rows", () => {
    const legacy: RunLog = {
      run_id: "demo-daily",
      job: "daily",
      started_at: "2026-12-01T00:00:00Z",
      finished_at: null,
      status: "failed",
    };
    const guardAborted: RunLog = { ...legacy, exit_code: EXIT.GUARD_ABORTED };

    expect(legacy.exit_code).toBeUndefined();
    expect(guardAborted.exit_code).toBe(EXIT.GUARD_ABORTED);
  });
});
