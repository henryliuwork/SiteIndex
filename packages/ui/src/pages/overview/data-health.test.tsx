// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { RunLog } from "@siteindex/shared";
import { DataHealthBar } from "./data-health";

afterEach(cleanup);
describe("概览校验健康条", () => {
  it.each([
    [{ errors: 2, missing: 1, conflict_copy: 3 }, "6"],
    [{ errors: 0, missing: 0, conflict_copy: 4 }, "4"],
    [{ errors: 0, missing: 0, conflict_copy: 0 }, "0"],
  ])("合计真实校验字段 %o", (counts, expected) => {
    const run: RunLog = { run_id: "validation", job: "validate", counts, started_at: "2026-12-08T08:00:00Z", finished_at: "2026-12-08T08:01:00Z", status: "ok" };
    render(<MemoryRouter><DataHealthBar projectId="demo" runs={[run]} inventory={undefined} seo={undefined} /></MemoryRouter>);
    expect(within(screen.getByRole("group", { name: "项目数据健康状态" })).getByRole("button", { name: `校验异常${expected}` })).toBeTruthy();
  });
  it.each([[false, "未校验"], [true, "无法确认"]] as const)("没有校验结果或查询失败时不显示零", (runsError, expected) => {
    render(<MemoryRouter><DataHealthBar projectId="demo" runs={[]} runsError={runsError} inventory={undefined} seo={undefined} /></MemoryRouter>);
    expect(screen.getByRole("button", { name: `校验异常${expected}` }).textContent).not.toContain("0");
  });
});
