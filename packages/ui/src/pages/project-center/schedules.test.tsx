// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";
import type { ProjectSummary, RunLog, ScheduleState, SiteIndexError } from "@siteindex/shared";
import { resetTestApiOverrides, setTestApiOverrides } from "../../api";
import { createMockApi } from "../../mock";
import { ProjectCenterPage } from "../ProjectCenterPage";
import App from "../../App";
import { ToastProvider } from "../../components/overlays";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetTestApiOverrides();
});

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
  vi.stubGlobal("ResizeObserver", class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element): void {
      this.callback([{ target, contentRect: { width: 800, height: 400 } } as ResizeObserverEntry], this as unknown as ResizeObserver);
    }
    unobserve(): void {}
    disconnect(): void {}
  });
  localStorage.clear();
});

function LocationProbe() {
  const location = useLocation();
  return <><output data-testid="current-route">{location.pathname}</output><output data-testid="search">{location.search}</output></>;
}

async function expectToast(message: string, tone: "success" | "error") {
  await waitFor(() => expect([...document.querySelectorAll(`.si-toast-${tone}`)].some((toast) => toast.textContent?.includes(message))).toBe(true), { timeout: 5000 });
}

async function renderSchedules(options: { failProjectList?: boolean; failScheduleFor?: string; failVerify?: boolean; withoutVerify?: boolean; withoutOrphanListing?: boolean; withoutOrphanRemoval?: boolean; withoutSystemTasks?: boolean; reverseProjects?: boolean; resident?: boolean; authorize?: boolean; remote?: string | null; noOrphans?: boolean; multipleOrphans?: boolean; failOrphans?: boolean; view?: string } = {}) {
  const mockApi = createMockApi();
  const sourceProjects = await mockApi.projects.list();
  const projects: ProjectSummary[] = sourceProjects.map((project, index) => ({
    ...project,
    id: index === 0 ? "cedar" : "maple",
    is_runner: index === 0 || options.remote === undefined,
    runner_device: index === 0 ? project.runner_device : options.remote ?? null,
    name: index === 0 ? "Cedar Shop" : "Maple Shop",
  }));
  if (options.reverseProjects) projects.reverse();
  const sourceSchedule = await mockApi.schedule.get("demo");
  mockApi.projects.list = vi.fn(async () => {
    if (options.failProjectList) throw { code: "UNKNOWN", message: "项目列表无法读取。" } satisfies SiteIndexError;
    return projects;
  });
  mockApi.schedule.get = vi.fn(async (id) => {
    if (id === options.failScheduleFor) throw { code: "PROJECT_UNREADABLE", message: "计划文件无法读取。" } satisfies SiteIndexError;
    return {
      ...sourceSchedule,
      config: {
        ...sourceSchedule.config,
        daily: { ...sourceSchedule.config.daily, time: id === "cedar" ? "03:00" : "02:00" },
        weekly: { ...sourceSchedule.config.weekly, time: id === "cedar" ? "04:00" : "01:00" },
      },
      registered: id === "cedar",
      next_runs: [{ job: "daily", at: id === "cedar" ? "2026-10-24T03:00:00Z" : "2026-10-23T02:00:00Z" }],
    } satisfies ScheduleState;
  });
  const status = vi.fn(async () => ({
    mode: options.resident ? "resident" as const : "system" as const,
    authorization_required: Boolean(options.authorize),
  }));
  mockApi.schedule.status = status;
  mockApi.schedule.reauthorize = vi.fn(async () => {
    options.authorize = false;
    return { mode: "system" as const, authorization_required: false };
  });
  if (options.failOrphans) mockApi.schedule.listOrphans = vi.fn(async () => { throw new Error("无法读取残留任务"); });
  if (options.noOrphans) mockApi.schedule.listOrphans = vi.fn(async () => []);
  if (options.multipleOrphans) {
    let tasks = ["old-a", "old-b"].map((taskName) => ({ taskName, path: "C:/test/" + taskName, reason: "目录不存在" }));
    mockApi.schedule.listOrphans = async () => tasks;
    mockApi.schedule.removeOrphan = async (names) => {
      tasks = tasks.filter((task) => typeof names === "string" ? task.taskName !== names : !names.includes(task.taskName));
    };
  }
  const verify = mockApi.schedule.verify;
  const verifySpy = verify ? vi.fn(verify) : undefined;
  if (verifySpy && verify) verifySpy.mockImplementation(async (id, options) => ({ ...await verify(id, options), mode: "system_task", repairable: true }));
  if (verifySpy && options.failVerify) verifySpy.mockRejectedValue({ code: "UNKNOWN", message: "校验调用失败。" } satisfies SiteIndexError);
  if (verifySpy) mockApi.schedule.verify = verifySpy;
  const removeOrphan = mockApi.schedule.removeOrphan;
  const removeOrphanSpy = removeOrphan ? vi.fn(removeOrphan) : undefined;
  if (removeOrphanSpy) mockApi.schedule.removeOrphan = removeOrphanSpy;
  const listSystemTasks = mockApi.schedule.listSystemTasks;
  const listSystemTasksSpy = listSystemTasks ? vi.fn(listSystemTasks) : undefined;
  if (listSystemTasksSpy) mockApi.schedule.listSystemTasks = listSystemTasksSpy;
  if (options.withoutVerify) delete mockApi.schedule.verify;
  if (options.withoutOrphanListing) delete mockApi.schedule.listOrphans;
  if (options.withoutOrphanRemoval) delete mockApi.schedule.removeOrphan;
  if (options.withoutSystemTasks) delete mockApi.schedule.listSystemTasks;
  mockApi.jobs.history = vi.fn(async (id) => [{
    run_id: `${id}-daily`, job: "daily", trigger: "schedule", status: "ok",
    started_at: id === "cedar" ? "2026-10-22T03:00:00Z" : "2026-10-21T02:00:00Z",
    finished_at: id === "cedar" ? "2026-10-22T03:01:00Z" : "2026-10-21T02:01:00Z",
  } satisfies RunLog]);

  setTestApiOverrides({
    api: mockApi,
    apiErrorDetails: (error: unknown) => typeof error === "object" && error !== null && "message" in error
      ? { message: String(error.message), ...( "code" in error ? { code: String(error.code) } : {}) }
      : null,
    apiErrorMessage: (_error: unknown, fallback: string) => fallback,
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<ToastProvider><QueryClientProvider client={queryClient}><MemoryRouter initialEntries={["/?view=" + (options.view ?? "schedules")]}><ProjectCenterPage /><LocationProbe /></MemoryRouter></QueryClientProvider></ToastProvider>);
  return { mockApi, projects, verifySpy, removeOrphanSpy, listSystemTasksSpy };
}

describe("项目中心定时调度", () => {
  it.each(["resident", "system_task"] as const)("显示实际调度模式 %s", async (mode) => {
    const { verifySpy } = await renderSchedules();
    verifySpy!.mockResolvedValue({ state: "ok", mode, repairable: false });
    const row = await screen.findByRole("row", { name: /Cedar Shop/ });
    fireEvent.click(within(row).getByRole("button", { name: "校验" }));
    expect(await within(row).findByText(mode === "resident" ? "驻留调度正常" : "系统任务已注册")).toBeTruthy();
  });

  it.each(["unregistered", "error", "path_mismatch"] as const)("%s 可修复时显示入口并在修复后重新校验", async (state) => {
    const { verifySpy } = await renderSchedules();
    let repaired = false;
    verifySpy!.mockImplementation(async (_id, options) => {
      if (options?.repair) { repaired = true; return { state: "ok", mode: "system_task", repaired: true }; }
      return repaired ? { state: "ok", mode: "resident", repairable: false } : { state, mode: "system_task", repairable: true };
    });
    const row = await screen.findByRole("row", { name: /Cedar Shop/ });
    fireEvent.click(within(row).getByRole("button", { name: "校验" }));
    await within(row).findByRole("button", { name: "修复" });
    await waitFor(() => expect((within(row).getByRole("button", { name: "修复" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(within(row).getByRole("button", { name: "修复" }));
    await waitFor(() => expect(verifySpy).toHaveBeenCalledTimes(3));
    expect(await screen.findByText("驻留调度正常")).toBeTruthy();
    expect(verifySpy).toHaveBeenNthCalledWith(2, "cedar", { repair: true });
    expect(verifySpy).toHaveBeenNthCalledWith(3, "cedar");
    expect(within(row).queryByRole("button", { name: "修复" })).toBeNull();
  });

  it("旧桥接缺少 mode / repairable 不推断运行模式或允许修复", async () => {
    const { verifySpy } = await renderSchedules();
    verifySpy!.mockResolvedValue({ state: "ok" });
    const row = await screen.findByRole("row", { name: /Cedar Shop/ });
    fireEvent.click(within(row).getByRole("button", { name: "校验" }));
    expect(await within(row).findByText("运行模式未确认")).toBeTruthy();
    expect(within(row).queryByRole("button", { name: "修复" })).toBeNull();
  });
  it.each([
    ["项目", "Cedar Shop"], ["每日同步", "Maple Shop"], ["每周抓取", "Maple Shop"],
    ["调度状态", "Maple Shop"], ["最近运行", "Maple Shop"], ["下次运行", "Maple Shop"],
  ])("sorts %s before pagination and restores the default order on the third click", async (column, firstAscending) => {
    await renderSchedules({ reverseProjects: column === "项目" });
    const firstDataRow = () => screen.getAllByRole("row").slice(1)[0];
    await waitFor(() => {
      expect(screen.getAllByRole("row").slice(1)).toHaveLength(2);
      expect(screen.queryAllByText("正在读取…")).toHaveLength(0);
    });
    const defaultFirst = column === "项目" ? "Maple Shop" : "Cedar Shop";
    expect(firstDataRow()?.textContent).toContain(defaultFirst);
    expect(firstAscending).not.toBe(defaultFirst);

    const header = within(screen.getByRole("columnheader", { name: column })).getByRole("button");
    fireEvent.click(header);
    expect(header.closest("th")?.getAttribute("aria-sort")).toBe("ascending");
    await waitFor(() => expect(firstDataRow()?.textContent).toContain(firstAscending));

    fireEvent.click(header);
    expect(header.closest("th")?.getAttribute("aria-sort")).toBe("descending");
    await waitFor(() => expect(firstDataRow()?.textContent).toContain(firstAscending === "Cedar Shop" ? "Maple Shop" : "Cedar Shop"));

    fireEvent.click(header);
    expect(header.closest("th")?.getAttribute("aria-sort")).toBe("none");
    await waitFor(() => expect(firstDataRow()?.textContent).toContain(defaultFirst));
  });

  it("filters the project list", async () => {
    await renderSchedules();
    expect(await screen.findByRole("row", { name: /Cedar Shop/ })).toBeTruthy();
    expect(screen.getByRole("row", { name: /Maple Shop/ })).toBeTruthy();

    fireEvent.click(screen.getByRole("combobox", { name: "按调度状态筛选" }));
    fireEvent.click(await screen.findByRole("option", { name: "未注册或待修复" }));

    expect(screen.getByRole("row", { name: /Maple Shop/ })).toBeTruthy();
    expect(screen.queryByRole("row", { name: /Cedar Shop/ })).toBeNull();
  });

  it("opens the matching project run settings when a row is clicked", async () => {
    await renderSchedules();
    const row = await screen.findByRole("row", { name: /Cedar Shop/ });
    fireEvent.click(row);
    const drawer = within(await screen.findByRole("dialog", { name: "定时任务配置" }));
    fireEvent.click(drawer.getByRole("button", { name: "前往项目运行页" }));

    await waitFor(() => expect(screen.getByTestId("current-route").textContent).toBe("/p/cedar/runs"));
  });

  it("keeps row controls keyboard-operable without triggering row navigation", async () => {
    await renderSchedules();
    const row = await screen.findByRole("row", { name: /Cedar Shop/ });
    const verifyButton = within(row).getByRole("button", { name: "校验" });
    expect(verifyButton.closest("td")?.classList.contains("is-sticky-right")).toBe(true);

    fireEvent.keyDown(verifyButton, { key: "Enter" });
    expect(screen.getByTestId("current-route").textContent).toBe("/");

    fireEvent.keyDown(row, { key: "Enter" });
    expect(await screen.findByRole("dialog", { name: "定时任务配置" })).toBeTruthy();
  });

  it("keeps a schedule read failure inside its project row", async () => {
    await renderSchedules({ failScheduleFor: "cedar" });

    expect(await screen.findByText("计划读取失败。")).toBeTruthy();
    expect(screen.getByRole("row", { name: /Maple Shop/ })).toBeTruthy();
    expect(await screen.findByText("未注册")).toBeTruthy();
    expect(screen.queryByText("项目列表加载失败。")).toBeNull();
  });

  it("verifies a schedule path and repairs a mismatch", async () => {
    const { verifySpy } = await renderSchedules();
    const row = await screen.findByRole("row", { name: /Cedar Shop/ });

    fireEvent.click(within(row).getByRole("button", { name: "校验" }));
    if (!verifySpy) throw new Error("schedule verification mock is missing");
    await waitFor(() => expect(verifySpy).toHaveBeenNthCalledWith(1, "cedar", undefined));
    await expect(verifySpy.mock.results[0]!.value).resolves.toMatchObject({ state: "path_mismatch" });
    const mismatch = await screen.findByText("路径不一致");
    expect(mismatch).toBeTruthy();

    const mismatchRow = await screen.findByRole("row", { name: /Cedar Shop/ });
    const repairButton = within(mismatchRow).getByRole("button", { name: "修复" });
    expect(repairButton.closest("td")?.classList.contains("is-sticky-right")).toBe(true);
    fireEvent.click(repairButton);
    expect(await within(mismatchRow).findByText("系统计划任务路径已修复。")).toBeTruthy();
    await expectToast("系统计划任务已修复。", "success");
    expect(verifySpy).toHaveBeenNthCalledWith(1, "cedar", undefined);
    expect(verifySpy).toHaveBeenNthCalledWith(2, "cedar", { repair: true });
  }, 15_000);

  it.each([true, false])("初载按运行模式和指定设备展示调度状态，驻留=%s", async (resident) => {
    const { verifySpy } = await renderSchedules({ resident, remote: "另一台设备" });
    const row = within(await screen.findByRole("row", { name: /Cedar Shop/ }));
    expect(await row.findByText(resident ? "驻留调度正常" : "系统任务已注册")).toBeTruthy();
    expect(row.getByText("周一 04:00")).toBeTruthy();
    expect(row.getByText("成功").parentElement?.textContent).toContain("每日同步");
    expect(await screen.findByText("另一台设备 执行")).toBeTruthy();
    expect(screen.queryByText(/^(未注册|运行模式未确认)$/)).toBeNull();
    expect(verifySpy).not.toHaveBeenCalled();
  });

  it("提供重新授权并重新加载调度状态", async () => {
    const { mockApi } = await renderSchedules({ authorize: true, remote: null });
    expect(await screen.findByText("未指定本机")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "重新授权注册" }));
    expect(mockApi.schedule.reauthorize).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByText("重新授权注册")).toBeNull());
    expect(mockApi.schedule.status).toHaveBeenCalledTimes(2);
  });

  it("从行内菜单按当前项目路径启动四种任务，保留当前路由", async () => {
    const { mockApi, projects } = await renderSchedules();
    const run = vi.spyOn(mockApi.jobs, "run").mockResolvedValue({ runId: "test-run" });
    await screen.findByRole("row", { name: /Maple Shop/ });
    for (const [job, name] of Object.entries({ daily: "每日同步", weekly: "每周抓取", validate: "数据校验", readme: "刷新 README" })) {
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
        const currentRow = screen.getByRole("row", { name: /Maple Shop/ });
        expect((within(currentRow).getByRole("button", { name: "立即运行" }) as HTMLButtonElement).disabled).toBe(false);
      });
      const currentRow = screen.getByRole("row", { name: /Maple Shop/ });
      fireEvent.click(within(currentRow).getByRole("button", { name: "立即运行" }));
      const menu = await screen.findByRole("dialog");
      fireEvent.click(within(menu).getByRole("button", { name }));
      await expectToast(name + "已启动。", "success");
      expect(run).toHaveBeenLastCalledWith({ projectPath: projects[1]!.path, job });
    }
    expect(screen.getByTestId("current-route").textContent).toBe("/");
  }, 15_000);

  it("仅在有残留时预警，打开抽屉完整列出并逐项清理", async () => {
    const { removeOrphanSpy } = await renderSchedules({ multipleOrphans: true });
    expect(await screen.findByText("残留计划任务 2")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "查看明细" }));
    const drawer = within(await screen.findByRole("dialog", { name: "待清理任务" }));
    expect(drawer.getAllByRole("listitem")).toHaveLength(2);
    expect(drawer.getByText("C:/test/old-b · 目录不存在")).toBeTruthy();
    fireEvent.click(drawer.getAllByRole("button", { name: "清理" })[0]!);
    expect(await drawer.findByText("待清理任务（1）")).toBeTruthy();
    expect(removeOrphanSpy).toHaveBeenCalledWith("old-a");
    fireEvent.click(drawer.getByRole("button", { name: "一键全部清理" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(removeOrphanSpy).toHaveBeenLastCalledWith(["old-b"]);
    expect(screen.queryByText("查看明细")).toBeNull();
  });

  it("从预警一次性清理全部残留", async () => {
    const { removeOrphanSpy } = await renderSchedules({ multipleOrphans: true });
    fireEvent.click(await screen.findByRole("button", { name: "一键全部清理" }));
    await expectToast("残留计划任务已清理。", "success");
    expect(removeOrphanSpy).toHaveBeenCalledOnce();
    expect(removeOrphanSpy).toHaveBeenCalledWith(["old-a", "old-b"]);
    await waitFor(() => expect(screen.queryByText("查看明细")).toBeNull());
  });

  it("项目列表加载失败时仍可批量清理默认 mock 中的残留任务", async () => {
    const { mockApi } = await renderSchedules({ failProjectList: true });
    expect(await screen.findByText("项目列表加载失败。")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "一键全部清理" }));
    await expectToast("残留计划任务已清理。", "success");
    expect(await mockApi.schedule.listOrphans?.()).toEqual([]);
    expect((await mockApi.schedule.listSystemTasks?.())?.map((item) => item.taskName)).toEqual(["SiteIndex-demo-daily", "SiteIndex-demo2-weekly"]);
  });

  it("hides verification controls and the orphan section when optional methods are absent", async () => {
    await renderSchedules({ withoutVerify: true, withoutOrphanListing: true, withoutSystemTasks: true });
    const row = await screen.findByRole("row", { name: /Cedar Shop/ });

    expect(within(row).queryByRole("button", { name: "校验" })).toBeNull();
    expect(within(row).queryByRole("button", { name: "修复" })).toBeNull();
    expect(screen.queryByRole("region", { name: "孤立任务" })).toBeNull();
    expect(screen.queryByRole("region", { name: "系统计划任务" })).toBeNull();
  });

  it("无残留时不展示任何清理入口，也不再查询只读系统任务", async () => {
    const { mockApi, listSystemTasksSpy } = await renderSchedules({ noOrphans: true });
    await screen.findByText("系统任务已注册");
    expect(mockApi.schedule.listOrphans).toHaveBeenCalledOnce();
    expect(listSystemTasksSpy).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /系统计划任务|孤立任务|查看明细|一键全部清理/ })).toBeNull();
    expect(screen.queryByText(/残留系统计划任务/)).toBeNull();
  });

  it("缺少清理接口时保留只读明细", async () => {
    await renderSchedules({ withoutOrphanRemoval: true });
    fireEvent.click(await screen.findByRole("button", { name: "查看明细" }));
    expect(await screen.findByText("SiteIndex-demo-orphan")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /清理/ })).toBeNull();
  });

  it("shows a Toast when schedule verification fails", async () => {
    await renderSchedules({ failVerify: true });
    const row = await screen.findByRole("row", { name: /Cedar Shop/ });
    fireEvent.click(within(row).getByRole("button", { name: "校验" }));

    await expectToast("计划任务校验失败。", "error");
  });

  it("兼容旧入口并替换为项目中心调度视图", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    window.location.hash = "#/schedules";
    try {
      setTestApiOverrides({ api: createMockApi(), isMockApi: true });
      render(<QueryClientProvider client={new QueryClient()}><App /></QueryClientProvider>);
      await waitFor(() => expect(window.location.hash).toBe("#/?view=schedules"));
      expect(await screen.findByLabelText("project-center.schedules 数据表", {}, { timeout: 5000 })).toBeTruthy();
      expect(screen.queryByRole("link", { name: "项目任务" })).toBeNull();
    } finally {
      cleanup();
      window.location.hash = "";
    }
  });

  it("项目卡片内启动任务，点击下一个定时任务进入调度视图", async () => {
    const { mockApi, projects } = await renderSchedules({ view: "projects" });
    const run = vi.spyOn(mockApi.jobs, "run").mockResolvedValue({ runId: "test-run" });
    const card = await screen.findByRole("row", { name: /Cedar Shop/ });
    fireEvent.click(within(card).getByRole("button", { name: "立即运行" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "每日同步" }));
    await expectToast("每日同步已启动。", "success");
    expect(run).toHaveBeenCalledWith({ projectPath: projects[0]!.path, job: "daily" });
    fireEvent.click(screen.getByRole("button", { name: /下一个定时任务/ }));
    expect(screen.getByTestId("search").textContent).toBe("?view=schedules");
    expect(await screen.findByLabelText("搜索项目")).toBeTruthy();
  });

  it("配置抽屉保护草稿，保存时保留未修改的任务与高级选项", async () => {
    const { mockApi } = await renderSchedules();
    const base = await mockApi.schedule.get("cedar");
    const save = vi.spyOn(mockApi.schedule, "save").mockImplementation(async (_, config) => ({ ...base, config }));
    const row = await screen.findByRole("row", { name: /Cedar Shop/ });
    fireEvent.click(within(row).getByRole("button", { name: "配置计划" }));
    const drawer = within(await screen.findByRole("dialog", { name: "定时任务配置" }));
    fireEvent.change(await drawer.findByLabelText("每日同步时间"), { target: { value: "06:15" } });
    fireEvent.click(drawer.getByLabelText("启用每月归档"));
    fireEvent.click(drawer.getByRole("button", { name: "关闭抽屉" }));
    fireEvent.click(await screen.findByText("继续编辑"));
    fireEvent.change(drawer.getByLabelText("每月归档日期"), { target: { value: "29" } });
    fireEvent.click(drawer.getByText("保存计划"));
    await expectToast("每月归档日期须为 1 到 28 日。", "error");
    expect(save).not.toHaveBeenCalled();
    fireEvent.change(drawer.getByLabelText("每月归档日期"), { target: { value: "28" } });
    fireEvent.click(drawer.getByText("保存计划"));
    await expectToast("定时任务配置已保存。", "success");
    expect(save).toHaveBeenCalledWith("cedar", { ...base.config, daily: { ...base.config.daily, time: "06:15" },
      monthly: { ...base.config.monthly, enabled: true, day_of_month: 28 } });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("残留任务查询失败时静默隐藏入口", async () => {
    const { mockApi } = await renderSchedules({ failOrphans: true });
    await screen.findByText("系统任务已注册");
    expect(mockApi.schedule.listOrphans).toHaveBeenCalledOnce();
    expect(screen.queryByText(/残留计划任务|查看明细|一键全部清理/)).toBeNull();
  });

  it("最近运行读取各项目 20 条，支持按项目筛选并打开详情", async () => {
    const { mockApi } = await renderSchedules({ view: "runs" });
    const row = await screen.findByRole("row", { name: /Cedar Shop/ });
    expect(mockApi.jobs.history).toHaveBeenCalledWith("cedar", 20);
    expect(mockApi.jobs.history).toHaveBeenCalledWith("maple", 20);
    fireEvent.click(screen.getByRole("combobox", { name: "按项目筛选" }));
    fireEvent.click(await screen.findByRole("option", { name: "Cedar Shop" }));
    expect(screen.queryByRole("row", { name: /Maple Shop/ })).toBeNull();
    fireEvent.click(row);
    expect(await screen.findByRole("dialog", { name: "运行详情" })).toBeTruthy();
  });
});
