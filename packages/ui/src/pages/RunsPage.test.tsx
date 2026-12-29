// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { EXIT, type JobResult, type RunLog } from "@siteindex/shared";
import { resetTestApiOverrides, setTestApiOverrides } from "../api";
import { createMockApi } from "../mock";
import { RunsPage } from "./RunsPage";
import { ToastProvider } from "../components";

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  resetTestApiOverrides();
});

async function renderRunsPage(history: RunLog[], initialPath = "/p/demo/runs", allowProjectSwitch = false) {
  const mockApi = createMockApi();
  const project = await mockApi.projects.get("demo");
  mockApi.projects.get = vi.fn(async (id) => ({ ...project, summary: { ...project.summary, id } }));
  mockApi.jobs.history = vi.fn(async () => history);
  mockApi.jobs.running = vi.fn(async () => null);
  setTestApiOverrides({
    api: mockApi,
    isMockApi: true,
    apiErrorMessage: (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback,
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } });
  function ProjectSwitchControl() {
    const navigate = useNavigate();
    return <button data-testid="switch-runs-project" type="button" onClick={() => navigate("/p/demo-other/runs")}>切换项目</button>;
  }
  render(<ToastProvider><QueryClientProvider client={queryClient}>
    <MemoryRouter initialEntries={[initialPath]}><Routes><Route path="/p/:id/runs" element={<RunsPage />} /></Routes>{allowProjectSwitch && <ProjectSwitchControl />}</MemoryRouter>
  </QueryClientProvider></ToastProvider>);
  return { mockApi, queryClient };
}

async function renderRunsPageWithLogState(status: "running" | "ok" | "failed") {
  const mockApi = createMockApi();
  const project = await mockApi.projects.get("demo");
  mockApi.projects.get = vi.fn(async (id) => ({ ...project, summary: { ...project.summary, id } }));
  mockApi.jobs.running = vi.fn(async () => ({ runId: "demo-active-run", job: "daily" }));
  mockApi.jobs.onProgress = vi.fn((callback) => {
    queueMicrotask(() => {
      for (const [level, message] of [["info", "读取演示 Feed"], ["warn", "跳过演示记录"], ["error", "演示步骤失败"]] as const) {
        callback({ runId: "demo-active-run", projectPath: project.summary.path, job: "daily", pct: 25,
          step: "fetch_feed", level, message, at: "2026-11-17T00:00:00.000Z" });
      }
    });
    return () => {};
  });
  mockApi.jobs.onFinished = vi.fn((callback) => {
    if (status !== "running") queueMicrotask(() => callback({ runId: "demo-active-run", job: "daily", status, exitCode: status === "ok" ? 0 : 1, summary: status === "ok" ? "演示任务完成" : "演示任务失败" }));
    return () => {};
  });
  setTestApiOverrides({ api: mockApi, isMockApi: true, apiErrorMessage: (_error: unknown, fallback: string) => fallback });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } });
  render(<ToastProvider><QueryClientProvider client={queryClient}>
    <MemoryRouter initialEntries={["/p/demo/runs"]}><Routes><Route path="/p/:id/runs" element={<RunsPage />} /></Routes></MemoryRouter>
  </QueryClientProvider></ToastProvider>);
}

describe("RunsPage 媒体任务历史", () => {
  it("三个运行子页签复用标准 Segmented 并在窄布局下正确切换", async () => {
    await renderRunsPage([]);
    const group = await screen.findByRole("group", { name: "抓取任务板块" });
    expect(group.classList.contains("si-segmented")).toBe(true);
    expect(within(group).getByRole("button", { name: "任务与计划" }).getAttribute("aria-pressed")).toBe("true");

    expect(within(group).getAllByRole("button")).toHaveLength(3);
    for (const name of ["运行历史", "Agent 活动", "任务与计划"]) {
      fireEvent.click(within(group).getByRole("button", { name }));
      expect(within(group).getByRole("button", { name }).getAttribute("aria-pressed")).toBe("true");
      expect(group.querySelectorAll("button.active")).toHaveLength(1);
    }
  });

  it("上次运行保留最新失败，不被旧成功覆盖，读取失败不冒充尚未运行", async () => {
    const { mockApi, queryClient } = await renderRunsPage([
      { run_id: "latest", job: "daily", started_at: "2026-12-08T08:00:00Z", finished_at: "2026-12-08T08:01:00Z", status: "failed" },
      { run_id: "older", job: "daily", started_at: "2026-12-07T08:00:00Z", finished_at: "2026-12-07T08:01:00Z", status: "ok" },
    ]);
    expect(await screen.findByText("上次运行：失败")).toBeTruthy();
    mockApi.jobs.history = vi.fn().mockRejectedValue(new Error("history unavailable"));
    await queryClient.invalidateQueries({ queryKey: ["job-history", "demo"] });
    await waitFor(() => expect(screen.getAllByText("上次运行：无法读取").length).toBeGreaterThan(0));
    expect(screen.queryByText("尚未运行")).toBeNull();
  });

  it("空闲后的轮询接管新任务，漏收完成事件后通过历史核实终态并继续接管", async () => {
    const { mockApi, queryClient } = await renderRunsPage([]);
    await screen.findByText("任务与定时调度");
    expect(document.querySelector(".si-run-state")).toBeNull();
    mockApi.jobs.running = vi.fn(async () => ({ runId: "scheduled", job: "daily" }));
    expect(await screen.findByRole("button", { name: "停止" }, { timeout: 4000 })).toBeTruthy();
    mockApi.jobs.running = vi.fn(async () => null);
    mockApi.jobs.history = vi.fn(async () => [{ run_id: "scheduled", job: "daily" as const, started_at: "2026-12-08T08:00:00Z", finished_at: "2026-12-08T08:01:00Z", status: "failed" as const, errors: ["合成失败原因"] }]);
    await queryClient.invalidateQueries({ queryKey: ["running-job", "demo"] });
    expect(await screen.findByText("合成失败原因")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "停止" })).toBeNull();
    mockApi.jobs.running = vi.fn(async () => ({ runId: "scheduled-next", job: "weekly" }));
    await queryClient.invalidateQueries({ queryKey: ["running-job", "demo"] });
    expect(await screen.findByRole("button", { name: "停止" })).toBeTruthy();
    expect(document.querySelector(".si-run-state")?.textContent).toContain("每周同步");
  });
  it("为每日计划行和计划任务状态提供稳定验收选择器", async () => {
    await renderRunsPage([]);

    const dailyScheduleRow = await screen.findByTestId("runs-schedule-row-daily");
    expect(dailyScheduleRow.tagName).toBe("ARTICLE");
    expect(dailyScheduleRow.classList.contains("si-schedule-row")).toBe(true);
    expect(await screen.findByTestId("runs-schedule-plan-status")).toBeTruthy();
  });

  it("六项任务均可直接运行，按实际调度契约提供五项计划编辑", async () => {
    const { mockApi } = await renderRunsPage([]);
    const save = vi.spyOn(mockApi.schedule, "save");
    const run = vi.spyOn(mockApi.jobs, "run").mockResolvedValue({ runId: "inline" });
    const daily = within(await screen.findByTestId("runs-schedule-row-daily"));
    expect(screen.getAllByTestId(/^runs-schedule-row-/)).toHaveLength(6);
    expect(screen.getAllByRole("button", { name: "编辑计划" })).toHaveLength(5);
    expect(within(screen.getByTestId("runs-schedule-row-design")).getByText("按需手动")).toBeTruthy();
    expect(within(screen.getByTestId("runs-schedule-row-readme")).getByText("编辑计划")).toBeTruthy();
    const edit = daily.getByRole("button", { name: "编辑计划" });
    await waitFor(() => expect(edit.hasAttribute("disabled")).toBe(false));
    fireEvent.click(edit);
    const dialog = within(await screen.findByRole("dialog", { name: "编辑每日同步计划" }));
    fireEvent.change(dialog.getByLabelText("执行时间"), { target: { value: "08:15" } });
    fireEvent.click(dialog.getByRole("button", { name: "保存计划" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith("demo", expect.objectContaining({ daily: expect.objectContaining({ time: "08:15" }) })));
    fireEvent.click(await daily.findByRole("button", { name: "运行每日同步" }));
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ job: "daily" }));
    expect(await screen.findByRole("progressbar", { name: "任务进度" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "运行刷新 README" }).hasAttribute("disabled")).toBe(true);
  });

  it("启用每周计划时必须选择执行星期", async () => {
    await renderRunsPage([]);
    const row = within(await screen.findByTestId("runs-schedule-row-weekly"));
    const edit = row.getByRole("button", { name: "编辑计划" });
    await waitFor(() => expect(edit.hasAttribute("disabled")).toBe(false));
    fireEvent.click(edit);
    const dialog = within(await screen.findByRole("dialog", { name: "编辑每周同步计划" }));
    const enabled = dialog.getByRole("checkbox", { name: "启用此任务" }) as HTMLInputElement;
    if (!enabled.checked) fireEvent.click(enabled);
    const days = within(dialog.getByRole("group", { name: "执行星期" }));
    for (const day of days.getAllByRole("button")) if (day.getAttribute("aria-pressed") === "true") fireEvent.click(day);
    const save = dialog.getByRole("button", { name: "保存计划" });
    expect(save.hasAttribute("disabled")).toBe(true);
    fireEvent.click(days.getByRole("button", { name: "一" }));
    expect(save.hasAttribute("disabled")).toBe(false);
  });

  it("读取计划失败仍能手动运行，禁止编辑旧计划", async () => {
    const { mockApi, queryClient } = await renderRunsPage([]);
    await screen.findByText("高级计划选项");
    mockApi.schedule.get = vi.fn().mockRejectedValue(new Error("合成计划故障"));
    await queryClient.invalidateQueries({ queryKey: ["schedule", "demo"] });
    const weekly = within(screen.getByTestId("runs-schedule-row-weekly"));
    expect(await weekly.findByText("计划读取失败")).toBeTruthy();
    expect(weekly.getByText("编辑计划").closest("button")?.disabled).toBe(true);
    const run = vi.spyOn(mockApi.jobs, "run").mockResolvedValue({ runId: "manual" });
    fireEvent.click(weekly.getByRole("button", { name: "运行每周同步" }));
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ job: "weekly" }));
  });

  it.each(["running", "ok", "failed"] as const)("%s 状态在深色控制台展示 info、warn、error 日志", async (status) => {
    await renderRunsPageWithLogState(status);
    const console = await screen.findByRole("log", { name: "运行日志" });
    expect(console.closest(".si-run-console")).toBeTruthy();
    await waitFor(() => expect(console.querySelectorAll(".si-run-log")).toHaveLength(3));
    const { formatDateTime } = await import("../components");
    expect(console.querySelector(".si-run-log code")?.textContent).toBe(formatDateTime("2026-11-17T00:00:00.000Z"));
    for (const level of ["info", "warn", "error"]) expect(console.querySelector(`.si-run-log-${level} span`)?.textContent).toBeTruthy();
    if (status === "running") {
      expect(screen.getByRole("progressbar", { name: "任务进度" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "停止" })).toBeTruthy();
    } else {
      await waitFor(() => expect(document.querySelector(".si-run-state")?.textContent).toContain(status === "ok" ? "成功" : "失败"));
    }
  }, 15000);

  it("深色日志的三级文字使用足够对比度的语义 token", () => {
    const workspaceCssPath = resolve(process.cwd(), "packages/ui/src/pages/runs/page.css");
    const css = readFileSync(existsSync(workspaceCssPath) ? workspaceCssPath : resolve(process.cwd(), "src/pages/runs/page.css"), "utf8");
    const workspaceTokensPath = resolve(process.cwd(), "packages/ui/src/styles/tokens.css");
    const tokens = readFileSync(existsSync(workspaceTokensPath) ? workspaceTokensPath : resolve(process.cwd(), "src/styles/tokens.css"), "utf8");
    const token = (name: string) => {
      const match = tokens.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`));
      if (!match) throw new Error(`缺少颜色 token：${name}`);
      return match[1]!;
    };
    const luminance = (hex: string) => {
      const channels = hex.slice(1).match(/../g)!.map((part) => parseInt(part, 16) / 255);
      const [red, green, blue] = channels.map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
      return red! * 0.2126 + green! * 0.7152 + blue! * 0.0722;
    };
    const background = luminance(token("--color-ink"));
    for (const name of ["--color-surface", "--color-line-strong", "--color-stock-preorder", "--color-danger-soft"]) {
      const foreground = luminance(token(name));
      expect((Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05)).toBeGreaterThanOrEqual(4.5);
    }
    expect(css).toMatch(/\.si-run-console\s*\{[^}]*background:\s*var\(--color-ink\)/);
    expect(css).toMatch(/\.si-run-log code\s*\{\s*color:\s*var\(--color-line-strong\)/);
    expect(css).toMatch(/\.si-run-log span\s*\{\s*color:\s*var\(--color-surface\)/);
    expect(css).toMatch(/\.si-run-log small\s*\{\s*color:\s*var\(--color-line-strong\)/);
    expect(css).toMatch(/\.si-run-log-warn span\s*\{\s*color:\s*var\(--color-stock-preorder\)/);
    expect(css).toMatch(/\.si-run-log-error span\s*\{\s*color:\s*var\(--color-danger-soft\)/);
  });

  it("保留页头选择任务运行入口", async () => {
    const { mockApi } = await renderRunsPage([]);
    const runJob = vi.spyOn(mockApi.jobs, "run");
    fireEvent.click(await screen.findByRole("button", { name: "立即运行" }));
    fireEvent.click(await screen.findByRole("button", { name: "每日同步" }));
    await waitFor(() => expect(runJob).toHaveBeenCalledWith(expect.objectContaining({ job: "daily" })));
    expect(document.querySelector(".si-run-job-card")).toBeNull();
  });

  it("仅带结构化 GUARD_ABORTED 退出码的失败每日任务显示强制重试", async () => {
    await renderRunsPage([
      { run_id: "demo-guard-aborted", job: "daily", started_at: "2026-11-20T08:00:00Z", finished_at: "2026-11-20T08:01:00Z", status: "failed", exit_code: EXIT.GUARD_ABORTED },
      { run_id: "demo-ordinary-failure", job: "daily", started_at: "2026-11-19T08:00:00Z", finished_at: "2026-11-19T08:01:00Z", status: "failed", exit_code: 1 },
      { run_id: "demo-legacy-failure", job: "daily", started_at: "2026-11-18T08:00:00Z", finished_at: "2026-11-18T08:01:00Z", status: "failed" },
      { run_id: "demo-weekly-guard", job: "weekly", started_at: "2026-11-17T08:00:00Z", finished_at: "2026-11-17T08:01:00Z", status: "failed", exit_code: EXIT.GUARD_ABORTED },
    ]);

    fireEvent.click(await screen.findByRole("button", { name: "运行历史" }));
    expect(await screen.findByTestId("runs-history-entry-demo-guard-aborted")).toBeTruthy();
    expect(within(screen.getByTestId("runs-history-entry-demo-guard-aborted")).getByRole("button", { name: "强制重试" })).toBeTruthy();
    for (const runId of ["demo-ordinary-failure", "demo-legacy-failure", "demo-weekly-guard"]) {
      expect(within(screen.getByTestId(`runs-history-entry-${runId}`)).queryByRole("button", { name: "强制重试" })).toBeNull();
    }
  });

  it("取消不请求；确认后只 force 一次，并在成功时刷新项目数据缓存", async () => {
    const sourceRun: RunLog = {
      run_id: "demo-guard-aborted", job: "daily", started_at: "2026-11-20T08:00:00Z",
      finished_at: "2026-11-20T08:01:00Z", status: "failed", exit_code: EXIT.GUARD_ABORTED,
    };
    const { mockApi, queryClient } = await renderRunsPage([sourceRun], "/p/demo/runs?run=demo-guard-aborted");
    let resolveRun!: (result: { runId: string }) => void;
    mockApi.jobs.run = vi.fn((): Promise<{ runId: string }> => new Promise((resolve) => { resolveRun = resolve; }));
    let finish: ((result: JobResult) => void) | undefined;
    mockApi.jobs.onFinished = vi.fn((callback) => { finish = callback; return () => undefined; });
    const historyEntry = await screen.findByTestId("runs-history-entry-demo-guard-aborted");
    fireEvent.click(within(historyEntry).getByRole("button", { name: "强制重试" }));
    const dialog = await screen.findByRole("dialog", { name: "确认强制重试？" });
    expect(dialog.textContent).toContain("可能按项目现有配置将商品记为缺货或下架");
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(mockApi.jobs.run).not.toHaveBeenCalled();

    fireEvent.click(within(historyEntry).getByRole("button", { name: "强制重试" }));
    const confirmButton = await screen.findByRole("button", { name: "确认强制重试" });
    fireEvent.click(confirmButton);
    const pendingConfirm = await screen.findByRole("button", { name: "正在启动…" });
    fireEvent.click(pendingConfirm);
    expect(mockApi.jobs.run).toHaveBeenCalledTimes(1);
    const project = await mockApi.projects.get("demo");
    expect(mockApi.jobs.run).toHaveBeenCalledWith({ projectPath: project.summary.path, job: "daily", force: true });
    await waitFor(() => expect(historyEntry.querySelector("button")?.hasAttribute("disabled")).toBe(true));

    queryClient.setQueryData(["products-merged", "demo"], ["stale"]);
    resolveRun({ runId: "demo-forced-retry" });
    await waitFor(() => expect(finish).toBeTypeOf("function"));
    finish?.({ runId: "demo-forced-retry", job: "daily", status: "ok", exitCode: 0, summary: "每日同步已完成" });
    await waitFor(() => expect(queryClient.getQueryState(["products-merged", "demo"])?.isInvalidated).toBe(true));
  });

  it("确认目标绑定项目；切到同 run_id 的另一项目后不发请求", async () => {
    const sourceRun: RunLog = {
      run_id: "demo-shared-run-id", job: "daily", started_at: "2026-11-20T08:00:00Z",
      finished_at: "2026-11-20T08:01:00Z", status: "failed", exit_code: EXIT.GUARD_ABORTED,
    };
    const { mockApi } = await renderRunsPage([sourceRun], "/p/demo/runs?run=demo-shared-run-id", true);
    mockApi.jobs.run = vi.fn(async () => ({ runId: "must-not-start" }));
    const historyEntry = await screen.findByTestId("runs-history-entry-demo-shared-run-id");
    fireEvent.click(within(historyEntry).getByRole("button", { name: "强制重试" }));
    await screen.findByRole("dialog", { name: "确认强制重试？" });

    fireEvent.click(screen.getByTestId("switch-runs-project"));
    await waitFor(() => expect(mockApi.jobs.history).toHaveBeenCalledWith("demo-other", 30));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "确认强制重试？" })).toBeNull());
    const staleDialog = screen.queryByRole("dialog", { name: "确认强制重试？" });
    if (staleDialog) fireEvent.click(within(staleDialog).getByRole("button", { name: "确认强制重试" }));
    expect(mockApi.jobs.run).not.toHaveBeenCalled();
  });

  it("任务卡片与展开详情不重复显示历史列表的开始时间", async () => {
    await renderRunsPage([{
      run_id: "demo-daily-history",
      job: "daily",
      started_at: "2025-01-02T03:04:00.000Z",
      finished_at: "2025-01-02T03:05:00.000Z",
      status: "ok",
    }]);

    expect(await screen.findByText("上次运行：成功")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "运行历史" }));
    const historyEntry = (await screen.findByTestId("runs-history-entry-demo-daily-history")) as HTMLElement;
    const started = historyEntry.querySelector(".si-run-history-time")?.textContent;
    expect(started).toBeTruthy();
    expect(document.querySelector(".si-runs-page")?.textContent?.split(started!)).toHaveLength(2);
    expect(within(historyEntry).queryByText(/^开始：/)).toBeNull();
  });

  it("无明细的跳过任务不误报执行设备不匹配", async () => {
    await renderRunsPage([{
      run_id: "demo-skipped-run", job: "daily", started_at: "2026-11-20T08:00:00+08:00",
      finished_at: "2026-11-20T08:00:01+08:00", status: "skipped",
    }]);
    fireEvent.click(await screen.findByRole("button", { name: "运行历史" }));
    const historyEntry = await screen.findByText("任务已跳过");
    expect(historyEntry.closest(".si-run-history-item")).toBeTruthy();
    expect(screen.queryByText("未在指定执行设备运行")).toBeNull();
  });

  it("每日同步有 Feed 丢弃时显示原因数量，零丢弃时不显示", async () => {
    await renderRunsPage([
      { run_id: "demo-dropped", job: "daily", started_at: "2026-11-20T08:00:00+08:00",
        finished_at: "2026-11-20T08:01:00+08:00", status: "partial",
        counts: { feed_items: 5, written: 2, dropped_no_id: 1, dropped_duplicate: 1, dropped_missing_price_or_link: 1 } },
      { run_id: "demo-clean", job: "daily", started_at: "2026-11-19T08:00:00+08:00",
        finished_at: "2026-11-19T08:01:00+08:00", status: "ok",
        counts: { feed_items: 2, written: 2, dropped_no_id: 0, dropped_duplicate: 0, dropped_missing_price_or_link: 0 } },
    ]);

    fireEvent.click(await screen.findByRole("button", { name: "运行历史" }));
    await screen.findByText("Feed 丢弃 3 条：缺 SKU 1 · 重复 SKU 1 · 缺价格或链接 1");
    const [dropped, clean] = document.querySelectorAll<HTMLElement>(".si-run-history-item");
    expect(dropped?.querySelector(".si-run-history-summary")?.textContent).toContain("Feed 丢弃 3");
    expect(dropped?.querySelector(".si-run-history-summary")?.textContent).not.toContain("dropped_");
    expect(clean?.textContent).not.toContain("Feed 丢弃");
  });

  it("按任务类型深链筛选，普通重跑后刷新项目数据并收起或清空日志", async () => {
    const base = { started_at: "2026-11-20T08:00:00Z", finished_at: "2026-11-20T08:01:00Z" };
    const { mockApi, queryClient } = await renderRunsPage([
      { ...base, run_id: "demo-weekly", job: "weekly", status: "failed", counts: { pages: 142, issues: 18 } },
      { ...base, run_id: "demo-daily", job: "daily", status: "ok" },
    ], "/p/demo/runs?job=weekly");
    const run = vi.spyOn(mockApi.jobs, "run").mockResolvedValue({ runId: "weekly-retry" });
    let finish: ((result: JobResult) => void) | undefined;
    mockApi.jobs.onFinished = (callback) => { finish = callback; return () => undefined; };
    fireEvent.click(await screen.findByText("抓取页面 142 · SEO 问题 18"));
    expect(screen.queryByTestId("runs-history-entry-demo-daily")).toBeNull();
    const keys = ["design", "project-todos", "overview", "products-merged"];
    for (const key of keys) queryClient.setQueryData([key, "demo"], ["stale"]);
    fireEvent.click(screen.getByRole("button", { name: "重新运行" }));
    await waitFor(() => expect(finish).toBeTypeOf("function"));
    expect(run).toHaveBeenCalledWith({ projectPath: expect.any(String), job: "weekly" });
    finish?.({ runId: "weekly-retry", job: "weekly", status: "ok", exitCode: 0, summary: "同步完成" });
    await waitFor(() => keys.forEach((key) => expect(queryClient.getQueryState([key, "demo"])?.isInvalidated).toBe(true)));
    fireEvent.click(await screen.findByRole("button", { name: "收起日志" }));
    expect(screen.queryByRole("log")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "展开日志" }));
    expect(screen.getByRole("log")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "清空日志" }));
    expect(document.querySelector(".si-run-console")).toBeNull();
  });

  it("从概览失败任务链接进入时展开对应运行日志", async () => {
    await renderRunsPage([{
      run_id: "demo-failed-run", job: "weekly", started_at: "2026-11-20T08:00:00+08:00",
      finished_at: "2026-11-20T08:01:03+08:00", status: "failed", errors: ["演示抓取失败"],
    }], "/p/demo/runs?run=demo-failed-run");
    expect((await screen.findByRole("button", { name: "运行历史" })).getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(document.querySelector<HTMLDetailsElement>(".si-run-history-item")?.open).toBe(true));
    expect(screen.getAllByText("演示抓取失败").length).toBeGreaterThan(0);
  });

  it("用逐 SKU 持久化结果生成媒体历史摘要", async () => {
    await renderRunsPage([{
      run_id: "demo-media-history",
      job: "media",
      started_at: "2026-11-12T06:00:00.000Z",
      finished_at: "2026-11-12T06:01:00.000Z",
      status: "partial",
      media_requested_skus: ["DEMO-RUN-001", "DEMO-RUN-002", "DEMO-RUN-003"],
      media_batch_state: "outcome_unknown",
      media_results: [{ sku: "DEMO-RUN-001", status: "recorded" }],
      media_unknown_skus: ["DEMO-RUN-002"],
      media_not_started_skus: ["DEMO-RUN-003"],
    }]);

    fireEvent.click(await screen.findByRole("button", { name: "运行历史" }));
    const mediaJob = await screen.findByText("图片 URL 处理", { exact: true });
    const historyEntry = mediaJob.closest("details");
    expect(historyEntry).toBeTruthy();
    expect(within(historyEntry!).getByText("记录原图 URL 1 · 结果未知 1 · 已确认未开始 1")).toBeTruthy();
  });
});
