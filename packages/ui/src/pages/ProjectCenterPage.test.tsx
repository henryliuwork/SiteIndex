// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";
import type { ProjectDetail, ProjectSummary, SeoIssue, SiteIndexApi, SiteIndexError } from "@siteindex/shared";
import { resetTestApiOverrides, setTestApiOverrides } from "../api";
import { createMockApi } from "../mock";
import { ProjectCenterPage } from "./ProjectCenterPage";
import { ToastProvider } from "../components/overlays";

const pendingEmptyWorkspaceHandlers = [
  "projects.createWorkspaceOnly",
  "workspace.check",
];
const pendingImportHandlers = ["workspace.importCheck"];
const pendingDirectoryUpdateHandlers = ["workspace.updateDirectory"];
let pendingHandlersOverride: readonly string[] | undefined;

vi.mock("./workspace-capabilities", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./workspace-capabilities")>();
  return {
    ...actual,
    getWorkspaceCapabilities: (api: SiteIndexApi, isMockApi: boolean, pending?: readonly string[]) =>
      actual.getWorkspaceCapabilities(api, isMockApi, pendingHandlersOverride ?? pending),
  };
});

function mockWorkspaceCapabilities(pendingHandlers: readonly string[]) {
  pendingHandlersOverride = pendingHandlers;
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(480);
});

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
  pendingHandlersOverride = undefined;
  resetTestApiOverrides();
  vi.unstubAllGlobals();
});

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="current-route">{location.pathname}{location.search}</output>;
}

async function expectToast(message: string, tone: "success" | "error") {
  await waitFor(() => expect([...document.querySelectorAll(`.si-toast-${tone}`)].some((toast) => toast.textContent?.includes(message))).toBe(true));
}

describe("ProjectCenterPage add existing project flow", () => {
  it("chooses the earliest plan and the largest stock loss across projects and opens skipped run details", async () => {
    const mockApi = createMockApi();
    const projects = (await mockApi.projects.list()).map((project, i) => ({
      ...project, today: { ...project.today, oos: i + 1 }, attention: 4, sync: { ...project.sync, state: "ok" as const },
    }));
    const plan = await mockApi.schedule.get(projects[0]!.id);
    mockApi.projects.list = async () => projects;
    mockApi.schedule.get = async (id) => ({ ...plan, next_runs: [
      { job: "daily", at: null }, { job: "monthly", at: "2030-01-02T00:00:00Z" },
      { job: "weekly", at: id === projects[1]!.id ? "2030-01-01T01:00:00+08:00" : "2030-01-01T00:00:00Z" },
    ] });
    mockApi.jobs.history = async (id) => id === projects[1]!.id ? [{
      job: "weekly", run_id: "skip/1", started_at: "2026-01-01T00:00:00Z", finished_at: "2026-01-01T00:01:00Z",
      status: "skipped", errors: ["unknown 库存占比过高"],
    }] : [];
    setTestApiOverrides({ api: mockApi, isMockApi: true });
    render(<QueryClientProvider client={new QueryClient()}><ToastProvider><MemoryRouter><ProjectCenterPage /><LocationProbe /></MemoryRouter></ToastProvider></QueryClientProvider>);
    expect(await screen.findByText(projects[1]!.name + " · 每周同步")).toBeTruthy();
    expect(screen.getByRole("link", { name: /今日新缺货/ }).getAttribute("href")).toBe("/p/demo2/products");
    expect(screen.getAllByText("同步成功")[0]!.classList.contains("si-chip-ok")).toBe(true);
    expect(screen.getAllByText("4 条 SEO 问题待处理")[1]!.getAttribute("href")).toBe("/p/demo2/seo");
    fireEvent.click(screen.getByRole("button", { name: "最近运行" }));
    fireEvent.click(await screen.findByText("已跳过"));
    expect(within(await screen.findByRole("dialog")).getByText("待确认库存占比过高")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "查看完整运行步骤" }));
    expect(screen.getByTestId("current-route").textContent).toBe("/p/demo2/runs?run=skip%2F1");
  });

  it("isolates broken registrations and retains removal without querying their business data", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    const mockApi = createMockApi();
    const healthy = (await mockApi.projects.list())[0]!;
    const broken = { ...healthy, id: "broken", name: "Broken fixture", path: "C:/Fixture/broken", load_error: "配置无法解析" };
    let registered = [broken, healthy];
    vi.spyOn(mockApi.projects, "list").mockImplementation(async () => registered);
    const history = vi.spyOn(mockApi.jobs, "history");
    const schedule = vi.spyOn(mockApi.schedule, "get");
    const remove = vi.fn(async () => { registered = [healthy]; });
    mockApi.projects.remove = remove;
    setTestApiOverrides({ api: mockApi, isMockApi: true });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><ToastProvider><MemoryRouter><ProjectCenterPage /></MemoryRouter></ToastProvider></QueryClientProvider>);
    expect(await screen.findByText("Broken fixture：项目加载失败")).toBeTruthy();
    expect(await screen.findByRole("link", { name: healthy.name })).toBeTruthy();
    expect(history.mock.calls.every(([id]) => id !== "broken")).toBe(true);
    expect(schedule.mock.calls.every(([id]) => id !== "broken")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "移除登记" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "移除项目" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("broken"));
    await waitFor(() => expect(screen.queryByText("Broken fixture：项目加载失败")).toBeNull());
  });
  it("adds a project, refreshes the center, opens its path, navigates by ID, and reports duplicates", async () => {
    const mockApi = createMockApi();
    const openPath = vi.spyOn(mockApi.shell, "openPath");
    const sourceDetail = await mockApi.projects.get("riverstone");
    const projectPath = "D:\\SiteIndex\\Cedar Shop";
    const project: ProjectSummary = {
      ...sourceDetail.summary,
      id: "cedar-shop",
      name: "Cedar Shop",
      domain: "cedar.example.test",
      path: projectPath,
      warnings: ["需要检查项目文件"],
    };
    const registered: ProjectSummary[] = [];
    const list = vi.fn(async () => [...registered]);
    const get = vi.fn(async (id: string): Promise<ProjectDetail> => ({
      ...sourceDetail,
      summary: registered.find((item) => item.id === id) ?? { ...project, id },
    }));
    const addExisting = vi.fn(async (path: string): Promise<ProjectSummary> => {
      const trimmedPath = path.trim();
      if (registered.some((item) => item.path.toLocaleLowerCase() === trimmedPath.toLocaleLowerCase())) {
        throw { code: "FOLDER_EXISTS", message: "这个项目已经添加。" } satisfies SiteIndexError;
      }
      const added = { ...project, path: trimmedPath };
      registered.push(added);
      return added;
    });
    let resolveVerification!: (value: { state: "path_mismatch"; message: string }) => void;
    const pendingVerification = new Promise<{ state: "path_mismatch"; message: string }>((resolve) => { resolveVerification = resolve; });
    const verify = vi.fn(async () => pendingVerification);
    let resolvePendingAdd!: (value: ProjectSummary) => void;
    const pendingAdd = new Promise<ProjectSummary>((resolve) => { resolvePendingAdd = resolve; });
    addExisting.mockImplementationOnce(() => pendingAdd);
    mockApi.projects.list = list;
    mockApi.projects.get = get;
    mockApi.projects.addExisting = addExisting;
    mockApi.schedule.verify = verify;
    mockApi.jobs.history = vi.fn(async () => []);

    setTestApiOverrides({
      api: mockApi,
      isMockApi: true,
      apiErrorMessage: (error: unknown, fallback: string) =>
        typeof error === "object" && error !== null && "message" in error && typeof error.message === "string"
          ? error.message
          : fallback,
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <ToastProvider>
        <QueryClientProvider client={queryClient}>
          <MemoryRouter>
            <ProjectCenterPage />
            <LocationProbe />
          </MemoryRouter>
        </QueryClientProvider>
      </ToastProvider>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "添加已有项目" }));
    const pathInput = screen.getByRole("textbox", { name: "项目文件夹路径" });
    vi.spyOn(mockApi.settings, "chooseDirectory").mockResolvedValue(projectPath);
    fireEvent.click(screen.getByRole("button", { name: "选择…" }));
    await waitFor(() => expect((pathInput as HTMLInputElement).value).toBe(projectPath));
    fireEvent.change(pathInput, { target: { value: ` ${projectPath} ` } });
    fireEvent.click(screen.getByRole("button", { name: "添加项目" }));
    expect(await screen.findByText("正在读取项目…", { exact: true })).toBeTruthy();
    expect((pathInput as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "读取中…" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "取消" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.submit(pathInput.closest("form")!);
    expect(addExisting).toHaveBeenCalledTimes(1);
    const addedProject = { ...project, path: projectPath };
    registered.push(addedProject);
    resolvePendingAdd(addedProject);

    const projectLink = await screen.findByRole("link", { name: "Cedar Shop" });
    expect(projectLink.getAttribute("href")).toBe("/p/cedar-shop");
    expect(addExisting).toHaveBeenNthCalledWith(1, projectPath);
    await expectToast("已添加项目：Cedar Shop", "success");
    await waitFor(() => expect(verify).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("正在校验系统计划任务…")).toBeTruthy();
    resolveVerification({ state: "path_mismatch", message: "系统任务指向旧路径。" });
    const projectCard = document.querySelector(".si-project-row");
    expect(projectCard).toBeTruthy();
    expect(await within(projectCard as HTMLElement).findByText(/系统计划任务：路径不一致/)).toBeTruthy();
    await waitFor(() => expect(get).toHaveBeenCalledWith("cedar-shop"));
    expect((await mockApi.projects.list())[0]?.path).toBe(projectPath);

    fireEvent.click(await screen.findByRole("button", { name: "打开文件夹" }));
    await waitFor(() => expect(mockApi.shell.openPath).toHaveBeenCalledWith(projectPath));

    fireEvent.click(screen.getByRole("button", { name: "添加已有项目" }));
    fireEvent.change(screen.getByRole("textbox", { name: "项目文件夹路径" }), { target: { value: projectPath } });
    fireEvent.click(screen.getByRole("button", { name: "添加项目" }));

    const addDialog = screen.getByRole("dialog", { name: "添加已有项目" });
    expect(await within(addDialog).findByText("这个项目已经添加。", { selector: ".si-form-error" })).toBeTruthy();
    await expectToast("这个项目已经添加。", "error");
    expect(registered).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(await screen.findAllByRole("link", { name: "Cedar Shop" })).toHaveLength(1);

    fireEvent.click(screen.getByRole("link", { name: "Cedar Shop" }));
    expect(screen.getByTestId("current-route").textContent).toBe("/p/cedar-shop");
  }, 25_000);
});

describe("ProjectCenterPage attention list", () => {
  async function renderAttentionList(options: { withoutStatus?: boolean; deferStatus?: boolean } = {}) {
    const mockApi = createMockApi();
    const sourceProjects = await mockApi.projects.list();
    const reminders = ["最近提醒 1", "最近提醒 2", "最近提醒 3", "更早的提醒"];
    let attention = reminders.length;
    const projects: ProjectSummary[] = sourceProjects.map((project, index) => index === 0
      ? { ...project, attention, warnings: [] }
      : { ...project, attention: 0, warnings: [] });
    const issueRows: SeoIssue[] = reminders.map((detail, index) => ({
      url: "https://demo.example.test/page-" + index,
      rule: "title_missing",
      severity: "high",
      detail,
      status: "open",
      first_seen: "2026-11-01",
      last_seen: "2026-11-0" + (4 - index),
    }));
    mockApi.projects.list = vi.fn(async () => projects.map((project, index) => index === 0 ? { ...project, attention } : project));
    mockApi.jobs.history = vi.fn(async () => []);
    const listIssues = vi.fn(async (_id, query) => {
      const filtered = issueRows.filter((issue) => !query.filters?.status || issue.status === query.filters.status);
      return {
        rows: filtered
        .sort((a, b) => b.last_seen.localeCompare(a.last_seen))
        .slice((query.page - 1) * query.pageSize, query.page * query.pageSize),
        total: filtered.length,
      };
    });
    mockApi.seo.listIssues = listIssues;
    let rejectPending!: (error: SiteIndexError) => void;
    const pendingStatus = new Promise<void>((_resolve, reject) => { rejectPending = reject; });
    const setIssueStatus = vi.fn(async (_id: ProjectSummary["id"], input: { targets: { url: string; rule: SeoIssue["rule"] }[]; status: SeoIssue["status"] }) => {
      if (options.deferStatus) await pendingStatus;
      let updated = 0;
      for (const issue of issueRows) {
        if (!input.targets.some((target) => target.url === issue.url && target.rule === issue.rule) || issue.status === input.status) continue;
        if (issue.status === "open" && input.status !== "open") attention -= 1;
        if (issue.status !== "open" && input.status === "open") attention += 1;
        issue.status = input.status;
        updated += 1;
      }
      return { updated };
    });
    mockApi.seo.setIssueStatus = setIssueStatus;
    if (options.withoutStatus) delete mockApi.seo.setIssueStatus;

    setTestApiOverrides({
      api: mockApi,
      isMockApi: true,
      apiErrorMessage: (error: unknown, fallback: string) =>
        typeof error === "object" && error !== null && "message" in error && typeof error.message === "string"
          ? error.message
          : fallback,
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(["seo", "summary", sourceProjects[0]!.id], await mockApi.seo.summary(sourceProjects[0]!.id));
    render(
      <ToastProvider>
        <QueryClientProvider client={queryClient}>
          <MemoryRouter><ProjectCenterPage /></MemoryRouter>
        </QueryClientProvider>
      </ToastProvider>,
    );
    return { mockApi, projects, reminders, queryClient, listIssues, setIssueStatus, rejectPending };
  }

  it("expands reminders by project and links to open SEO issues", async () => {
    const { mockApi, projects, reminders } = await renderAttentionList();

    fireEvent.click(await screen.findByRole("button", { name: /待处理提醒/ }));
    const panel = screen.getByRole("region", { name: "待处理提醒列表" });
    await within(panel).findByText("最近提醒 1");
    expect(within(panel).getByText(projects[0]!.name)).toBeTruthy();
    expect(within(panel).getByText("显示前 3 / 4 条")).toBeTruthy();
    expect(within(panel).getByText("https://demo.example.test/page-0")).toBeTruthy();
    for (const message of reminders.slice(0, 3)) expect(within(panel).getByText(message)).toBeTruthy();
    expect(within(panel).queryByText("更早的提醒")).toBeNull();
    expect(mockApi.seo.listIssues).toHaveBeenCalledWith(projects[0]!.id, {
      page: 1, pageSize: 3, sort: { field: "last_seen", dir: "desc" }, filters: { status: "open" },
    });
    expect(within(panel).getByRole("link", { name: "去处理" }).getAttribute("href"))
      .toBe("/p/" + projects[0]!.id + "/seo?status=open");
  });

  it("marks only the selected reminder handled and refreshes the project count and reminder page", async () => {
    const { mockApi, reminders, queryClient, listIssues } = await renderAttentionList();
    fireEvent.click(await screen.findByRole("button", { name: /待处理提醒/ }));
    const panel = screen.getByRole("region", { name: "待处理提醒列表" });
    const row = (await within(panel).findByText(reminders[0]!)).closest("li")!;

    fireEvent.click(within(row).getByRole("button", { name: "已处理" }));

    await waitFor(() => expect(mockApi.seo.setIssueStatus).toHaveBeenCalledWith("demo", {
      targets: [{ url: "https://demo.example.test/page-0", rule: "title_missing" }], status: "fixed",
    }));
    await expectToast("提醒已标记为已处理。", "success");
    expect(await within(panel).findByText(reminders[3]!)).toBeTruthy();
    expect(within(panel).queryByText(reminders[0]!)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "关闭抽屉" }));
    await waitFor(() => expect(within(screen.getByRole("button", { name: /待处理提醒/ }).closest(".si-kpi-card") as HTMLElement).getByText("3")).toBeTruthy());
    expect(queryClient.getQueryState(["seo", "summary", "demo"])?.isInvalidated).toBe(true);
    expect(listIssues).toHaveBeenCalledTimes(2);
  });

  it("ignores one reminder through setIssueStatus", async () => {
    const { mockApi, reminders } = await renderAttentionList();
    fireEvent.click(await screen.findByRole("button", { name: /待处理提醒/ }));
    const panel = screen.getByRole("region", { name: "待处理提醒列表" });
    const row = (await within(panel).findByText(reminders[0]!)).closest("li")!;

    fireEvent.click(within(row).getByRole("button", { name: "忽略" }));

    await waitFor(() => expect(mockApi.seo.setIssueStatus).toHaveBeenCalledWith("demo", {
      targets: [{ url: "https://demo.example.test/page-0", rule: "title_missing" }], status: "ignored",
    }));
    await expectToast("提醒已忽略。", "success");
    expect(await within(panel).findByText(reminders[3]!)).toBeTruthy();
    expect(within(panel).queryByText(reminders[0]!)).toBeNull();
  });

  it("shows the API error beside one reminder and disables only that reminder during the request", async () => {
    const { reminders, rejectPending } = await renderAttentionList({ deferStatus: true });
    fireEvent.click(await screen.findByRole("button", { name: /待处理提醒/ }));
    const panel = screen.getByRole("region", { name: "待处理提醒列表" });
    const row = (await within(panel).findByText(reminders[0]!)).closest("li")!;
    const otherRow = (await within(panel).findByText(reminders[1]!)).closest("li")!;

    fireEvent.click(within(row).getByRole("button", { name: "已处理" }));
    await waitFor(() => expect((within(row).getByRole("button", { name: "已处理" }) as HTMLButtonElement).disabled).toBe(true));
    expect((within(otherRow).getByRole("button", { name: "已处理" }) as HTMLButtonElement).disabled).toBe(false);
    rejectPending({ code: "WRITE_FAILED", message: "提醒状态保存失败，请重试。" });

    expect(await within(row).findByRole("alert")).toHaveProperty("textContent", "提醒状态保存失败，请重试。");
    await expectToast("提醒状态保存失败，请重试。", "error");
    expect(within(panel).getByText(reminders[0]!)).toBeTruthy();
  });

  it("hides actions when the optional status method is absent", async () => {
    const { reminders } = await renderAttentionList({ withoutStatus: true });
    fireEvent.click(await screen.findByRole("button", { name: /待处理提醒/ }));
    const panel = screen.getByRole("region", { name: "待处理提醒列表" });
    const row = (await within(panel).findByText(reminders[0]!)).closest("li")!;
    expect(within(row).queryByRole("button", { name: "已处理" })).toBeNull();
    expect(within(row).queryByRole("button", { name: "忽略" })).toBeNull();
  });
});

describe("ProjectCenterPage create empty workspace flow", () => {
  it("creates and opens a workspace-only project when the optional API exists", async () => {
    const mockApi = createMockApi();
    mockApi.jobs.history = vi.fn(async () => []);
    const createWorkspaceOnly = vi.spyOn(mockApi.projects, "createWorkspaceOnly");
    setTestApiOverrides({
      api: mockApi,
      isMockApi: false,
      apiErrorMessage: (error: unknown, fallback: string) =>
        typeof error === "object" && error !== null && "message" in error && typeof error.message === "string"
          ? error.message
          : fallback,
    });
    mockWorkspaceCapabilities([]);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <ToastProvider>
        <QueryClientProvider client={queryClient}>
          <MemoryRouter>
            <ProjectCenterPage />
            <LocationProbe />
          </MemoryRouter>
        </QueryClientProvider>
      </ToastProvider>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "创建空工作区" }));
    fireEvent.change(screen.getByRole("textbox", { name: "网站地址" }), { target: { value: "empty-workspace.example.test" } });
    fireEvent.change(screen.getByRole("textbox", { name: "品牌名" }), { target: { value: "Empty Workspace" } });
    fireEvent.change(screen.getByRole("textbox", { name: "项目根目录" }), { target: { value: "D:/Projects" } });
    fireEvent.change(screen.getByRole("textbox", { name: "项目文件夹名" }), { target: { value: "empty-workspace" } });
    fireEvent.click(screen.getAllByRole("button", { name: "创建空工作区" }).at(-1)!);

    await waitFor(() => expect(createWorkspaceOnly).toHaveBeenCalledWith(expect.objectContaining({
      url: "https://empty-workspace.example.test",
      projects_root: "D:/Projects",
      folder_name: "empty-workspace",
      workspace: { enabled: true, platform: "other", esp_presets: ["mailchimp"] },
    })));
    await waitFor(() => expect(screen.getByTestId("current-route").textContent).toMatch(/^\/p\/mock-/));
    expect(await screen.findByRole("link", { name: "Empty Workspace" })).toBeTruthy();
    const created = await mockApi.projects.list();
    expect(created.some(({ path }) => path === "D:/Projects/empty-workspace")).toBe(true);
  }, 25_000);

  it("hides the empty workspace action when the optional API is absent", async () => {
    const mockApi = createMockApi();
    delete mockApi.projects.createWorkspaceOnly;
    mockApi.jobs.history = vi.fn(async () => []);
    setTestApiOverrides({ api: mockApi, isMockApi: true, apiErrorMessage: (_error: unknown, fallback: string) => fallback });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<ToastProvider><QueryClientProvider client={queryClient}><MemoryRouter><ProjectCenterPage /></MemoryRouter></QueryClientProvider></ToastProvider>);

    await screen.findByRole("button", { name: "添加已有项目" });
    expect(screen.queryByRole("button", { name: "创建空工作区" })).toBeNull();
  }, 25_000);

  it("hides a Desktop workspace stub while its handler is pending and explains why", async () => {
    const mockApi = createMockApi();
    mockApi.jobs.history = vi.fn(async () => []);
    setTestApiOverrides({ api: mockApi, isMockApi: false, apiErrorMessage: (_error: unknown, fallback: string) => fallback });
    mockWorkspaceCapabilities(pendingEmptyWorkspaceHandlers);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<ToastProvider><QueryClientProvider client={queryClient}><MemoryRouter><ProjectCenterPage /></MemoryRouter></QueryClientProvider></ToastProvider>);

    await screen.findByText("桌面端尚未接入空工作区创建和目录检查操作；现有项目添加与普通新建流程仍可使用。");
    expect(screen.queryByRole("button", { name: "创建空工作区" })).toBeNull();
  }, 25_000);
});

describe("ProjectCenterPage workspace import check", () => {
  it("automatically repairs safely fixable workspace metadata in the import flow", async () => {
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    const mockApi = createMockApi();
    mockApi.jobs.history = vi.fn(async () => []);
    const importCheck = mockApi.workspace?.importCheck;
    if (!importCheck) throw new Error("workspace import-check mock is missing");
    const importCheckSpy = vi.spyOn(mockApi.workspace!, "importCheck");
    setTestApiOverrides({
      api: mockApi,
      isMockApi: true,
      apiErrorMessage: (error: unknown, fallback: string) =>
        typeof error === "object" && error !== null && "message" in error && typeof error.message === "string"
          ? error.message
          : fallback,
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<ToastProvider><QueryClientProvider client={queryClient}><MemoryRouter><ProjectCenterPage /></MemoryRouter></QueryClientProvider></ToastProvider>);

    fireEvent.click(await screen.findByRole("button", { name: "Demo Catalog更多操作" }));
    fireEvent.click(screen.getByRole("button", { name: "识别并检查工作区" }));
    const dialog = await screen.findByRole("dialog", { name: "识别并检查工作区 · Demo Catalog" });
    expect(await within(dialog).findByText("缺少的 workspace 元数据可自动补齐。", { exact: true })).toBeTruthy();
    expect(within(dialog).queryByText("site.json.workspace 需要手动补充", { exact: false })).toBeNull();
    expect(importCheckSpy).toHaveBeenNthCalledWith(1, "demo2", undefined);

    fireEvent.click(within(dialog).getByRole("button", { name: "自动补齐可修复项（3）" }));
    await expectToast("自动补齐请求完成，返回 3 个已补齐路径。", "success");
    expect(within(dialog).getByText("本次已补齐 3 个路径或区块", { exact: true })).toBeTruthy();
    expect(within(dialog).getByText("工作区导入检查通过", { exact: true })).toBeTruthy();
    expect(importCheckSpy).toHaveBeenNthCalledWith(2, "demo2", { apply: true });
    expect(within(dialog).queryByText("手动补充", { exact: false })).toBeNull();

    importCheckSpy.mockResolvedValueOnce({
      issues: [{
        path: "_site-index/site.json",
        code: "workspace_metadata_missing",
        message: "site.json 缺少 workspace 元数据。请根据 workspace.json 手动补充 workspace.version、workspace.sections 和 workspace.esp_presets。",
        auto_fixable: false,
      }],
      repaired: [],
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "重新检查" }));
    await waitFor(() => expect(importCheckSpy).toHaveBeenNthCalledWith(3, "demo2", undefined));
    expect(await within(dialog).findByText("site.json.workspace 需要手动补充", { exact: true })).toBeTruthy();
    expect(within(dialog).getAllByText("_site-index/workspace.json", { exact: true })).not.toHaveLength(0);
    for (const field of ["workspace.version", "workspace.sections", "workspace.esp_presets"]) {
      expect(within(dialog).getAllByText(field, { exact: true }).length).toBeGreaterThan(0);
    }

    importCheckSpy.mockResolvedValueOnce({
      issues: [{
        path: "_site-index/site.json",
        code: "workspace_metadata_invalid",
        message: "site.json 的 workspace 字段格式无效，请手动检查。",
        auto_fixable: false,
      }],
      repaired: [],
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "重新检查" }));
    await waitFor(() => expect(importCheckSpy).toHaveBeenNthCalledWith(4, "demo2", undefined));
    expect(await within(dialog).findByText("site.json.workspace 需要手动检查", { exact: true })).toBeTruthy();
    expect(within(dialog).getByText("自动补齐已跳过，请核对下方错误说明后修改配置。", { exact: true })).toBeTruthy();
    expect(within(dialog).getByText("site.json 的 workspace 字段格式无效，请手动检查。", { exact: true })).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: /自动补齐可修复项/ })).toBeNull();

    importCheckSpy.mockResolvedValueOnce({
      issues: [
        {
          path: "_site-index/workspace.json",
          code: "workspace_manifest_invalid",
          message: "workspace.json 无法解析：Unexpected end of JSON input",
          auto_fixable: false,
        },
        {
          path: "_site-index/site.json",
          code: "workspace_metadata_missing",
          message: "site.json 缺少 workspace 元数据。为避免覆盖用户配置，请根据 _site-index/workspace.json 手动补充 workspace.version、workspace.sections（目录名数组）和 workspace.esp_presets；若该文件缺失，请先运行自动修复，再重新检查。",
          auto_fixable: false,
        },
      ],
      repaired: [],
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "重新检查" }));
    await waitFor(() => expect(importCheckSpy).toHaveBeenNthCalledWith(5, "demo2", undefined));
    expect(within(dialog).getByText("workspace.json 需要先修复", { exact: true })).toBeTruthy();
    expect(within(dialog).getAllByText("workspace.json 无法解析：Unexpected end of JSON input", { exact: true }).length).toBeGreaterThan(0);
    expect(within(dialog).getByText("该清单当前无法作为抄录来源。请先修复清单，再重新检查 site.json.workspace 元数据。", { exact: true })).toBeTruthy();
    expect(within(dialog).queryByText(/抄录字段/)).toBeNull();
    expect(within(dialog).queryByRole("button", { name: /自动补齐可修复项/ })).toBeNull();
  }, 25_000);

  it("hides the import-check action while the Desktop handler is pending", async () => {
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    const mockApi = createMockApi();
    mockApi.jobs.history = vi.fn(async () => []);
    setTestApiOverrides({ api: mockApi, isMockApi: false, apiErrorMessage: (_error: unknown, fallback: string) => fallback });
    mockWorkspaceCapabilities([...pendingImportHandlers, ...pendingDirectoryUpdateHandlers]);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<ToastProvider><QueryClientProvider client={queryClient}><MemoryRouter><ProjectCenterPage /></MemoryRouter></QueryClientProvider></ToastProvider>);

    fireEvent.click(await screen.findByRole("button", { name: "Demo Catalog更多操作" }));
    expect(screen.queryByRole("button", { name: "识别并检查工作区" })).toBeNull();
    expect(screen.queryByRole("button", { name: "更新项目 Skill" })).toBeNull();
    expect(screen.queryByRole("dialog", { name: /识别并检查工作区/ })).toBeNull();
  });

  it("opens the optional workspace update dialog from a project action", async () => {
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    const mockApi = createMockApi();
    mockApi.jobs.history = vi.fn(async () => []);
    const updateDirectory = vi.spyOn(mockApi.workspace!, "updateDirectory");
    setTestApiOverrides({ api: mockApi, isMockApi: true });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<ToastProvider><QueryClientProvider client={queryClient}><MemoryRouter><ProjectCenterPage /></MemoryRouter></QueryClientProvider></ToastProvider>);

    fireEvent.click(await screen.findByRole("button", { name: "Demo Catalog更多操作" }));
    fireEvent.click(screen.getByRole("button", { name: "更新项目 Skill" }));
    const dialog = await screen.findByRole("dialog", { name: "更新项目工作区" });
    expect(await within(dialog).findByText("可补充的缺失内容 · 2")).toBeTruthy();
    expect(updateDirectory).toHaveBeenCalledWith("demo2", undefined);
  }, 25_000);

  it("shows the SiteIndexError message and lets the user retry", async () => {
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    const mockApi = createMockApi();
    mockApi.jobs.history = vi.fn(async () => []);
    const importCheck = mockApi.workspace?.importCheck;
    if (!importCheck) throw new Error("workspace import-check mock is missing");
    const importCheckSpy = vi.fn(importCheck);
    importCheckSpy.mockRejectedValueOnce({ code: "PROJECT_UNREADABLE", message: "无法读取工作区数据目录。" });
    mockApi.workspace!.importCheck = importCheckSpy;
    setTestApiOverrides({
      api: mockApi,
      isMockApi: true,
      apiErrorMessage: (error: unknown, fallback: string) =>
        typeof error === "object" && error !== null && "message" in error && typeof error.message === "string"
          ? error.message
          : fallback,
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<ToastProvider><QueryClientProvider client={queryClient}><MemoryRouter><ProjectCenterPage /></MemoryRouter></QueryClientProvider></ToastProvider>);

    fireEvent.click(await screen.findByRole("button", { name: "Demo Catalog更多操作" }));
    fireEvent.click(screen.getByRole("button", { name: "识别并检查工作区" }));
    const dialog = await screen.findByRole("dialog", { name: "识别并检查工作区 · Demo Catalog" });
    expect(await within(dialog).findByText("无法读取工作区数据目录。", { exact: true })).toBeTruthy();
    await expectToast("无法读取工作区数据目录。", "error");
    fireEvent.click(within(dialog).getByRole("button", { name: "重新检查" }));
    await waitFor(() => expect(importCheckSpy).toHaveBeenCalledTimes(2));
    expect(await within(dialog).findByText("缺少的 workspace 元数据可自动补齐。", { exact: true })).toBeTruthy();
  }, 25_000);

  it("recognizes a legacy project and does not offer workspace repairs", async () => {
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    const mockApi = createMockApi();
    mockApi.jobs.history = vi.fn(async () => []);
    setTestApiOverrides({ api: mockApi, isMockApi: true, apiErrorMessage: (_error: unknown, fallback: string) => fallback });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<ToastProvider><QueryClientProvider client={queryClient}><MemoryRouter><ProjectCenterPage /></MemoryRouter></QueryClientProvider></ToastProvider>);

    fireEvent.click(await screen.findByRole("button", { name: "Demo Store更多操作" }));
    fireEvent.click(screen.getByRole("button", { name: "识别并检查工作区" }));
    const dialog = await screen.findByRole("dialog", { name: "识别并检查工作区 · Demo Store" });
    expect(await within(dialog).findByText("未识别为 Agent 工作区", { exact: true })).toBeTruthy();
    expect(within(dialog).getByText("此项目没有找到工作区数据目录；本次没有修改项目文件。")).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: /自动补齐/ })).toBeNull();
  }, 25_000);
});

describe("ProjectCenterPage project removal", () => {
  it("confirms unregistering without deleting files and refreshes the center", async () => {
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    const mockApi = createMockApi();
    const remove = mockApi.projects.remove;
    if (!remove) throw new Error("project removal mock is missing");
    const removeSpy = vi.fn(remove);
    mockApi.projects.remove = removeSpy;
    mockApi.jobs.history = vi.fn(async () => []);
    setTestApiOverrides({
      api: mockApi,
      isMockApi: true,
      apiErrorMessage: (error: unknown, fallback: string) =>
        typeof error === "object" && error !== null && "message" in error && typeof error.message === "string"
          ? error.message
          : fallback,
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<ToastProvider><QueryClientProvider client={queryClient}><MemoryRouter><ProjectCenterPage /></MemoryRouter></QueryClientProvider></ToastProvider>);

    fireEvent.click(await screen.findByRole("button", { name: "Demo Catalog更多操作" }));
    fireEvent.click(screen.getByRole("button", { name: "移除项目" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("仅取消登记，不会删除项目文件夹里的任何文件；同时会注销这个项目的系统计划任务。")).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("button", { name: "移除项目" }));

    await waitFor(() => expect(removeSpy).toHaveBeenCalledWith("demo2"));
    await waitFor(() => expect(screen.queryByRole("link", { name: "Demo Catalog" })).toBeNull());
    expect((await mockApi.projects.get("demo2")).summary.path).toBeTruthy();
  });

  it("keeps import check available while hiding project removal when its method is absent", async () => {
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    const mockApi = createMockApi();
    delete mockApi.projects.remove;
    mockApi.jobs.history = vi.fn(async () => []);
    setTestApiOverrides({
      api: mockApi,
      isMockApi: true,
      apiErrorMessage: (error: unknown, fallback: string) =>
        typeof error === "object" && error !== null && "message" in error && typeof error.message === "string"
          ? error.message
          : fallback,
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<ToastProvider><QueryClientProvider client={queryClient}><MemoryRouter><ProjectCenterPage /></MemoryRouter></QueryClientProvider></ToastProvider>);

    await screen.findByRole("link", { name: "Demo Catalog" });
    fireEvent.click(screen.getByRole("button", { name: "Demo Catalog更多操作" }));
    expect(screen.getByRole("button", { name: "识别并检查工作区" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "移除项目" })).toBeNull();
  }, 25_000);
});

describe("ProjectCenterPage local-storage policy", () => {
  it("marks known sync projects read-only while keeping safe unregister available", async () => {
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    const mockApi = createMockApi();
    mockApi.jobs.history = vi.fn(async () => []);
    const sourceProjects = await mockApi.projects.list();
    const getProject = mockApi.projects.get;
    mockApi.projects.get = vi.fn(async (id) => {
      const detail = await getProject(id);
      return id === "demo" ? { ...detail, config: { ...detail.config, crawl: { ...detail.config.crawl, feed_url: "https://feed.example.test/catalog.xml" } } } : detail;
    });
    mockApi.projects.list = vi.fn(async () => sourceProjects.map((project) => project.id === "demo"
      ? { ...project, storage_location: "known_cloud_sync" as const, attention: 0, warnings: [], sync: { ...project.sync, state: "ok" as const, at: "2026-11-12T09:00:00.000Z", job: "daily" } }
      : project.id === "demo2" ? { ...project, storage_location: "known_cloud_sync" as const, attention: 1 } : project));
    setTestApiOverrides({
      api: mockApi,
      isMockApi: true,
      apiErrorMessage: (error: unknown, fallback: string) =>
        typeof error === "object" && error !== null && "message" in error && typeof error.message === "string"
          ? error.message
          : fallback,
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<ToastProvider><QueryClientProvider client={queryClient}><MemoryRouter><ProjectCenterPage /></MemoryRouter></QueryClientProvider></ToastProvider>);

    const storageHelp = await screen.findByRole("button", { name: "项目存储规则" });
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    fireEvent.focus(storageHelp);
    expect((await screen.findByRole("tooltip")).textContent).toContain("仅支持本机非同步目录");
    const projectLink = await screen.findByRole("link", { name: "Demo Store" });
    const card = projectLink.closest(".si-project-row");
    expect(card).toBeTruthy();
    expect(within(card as HTMLElement).getByText("已识别第三方同步目录 · 只读")).toBeTruthy();
    expect(within(card as HTMLElement).queryByRole("link", { name: "填写 feed" })).toBeNull();
    expect(within(card as HTMLElement).queryByRole("link", { name: "立即同步" })).toBeNull();
    await waitFor(() => expect(within(card as HTMLElement).queryByText("尚未配置有效的商品 Feed。")).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "添加已有项目" }));
    const addDialog = await screen.findByRole("dialog", { name: "添加已有项目" });
    expect(within(addDialog).getByText(/选择本机存储中的 SiteIndex 项目文件夹/)).toBeTruthy();
    fireEvent.click(within(addDialog).getByRole("button", { name: "取消" }));

    fireEvent.click(screen.getByRole("button", { name: "Demo Store更多操作" }));
    expect(screen.queryByRole("button", { name: "识别并检查工作区" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "移除项目" }));
    const removeDialog = await screen.findByRole("dialog");
    expect(within(removeDialog).getByText("仅取消登记，不会删除项目文件夹里的任何文件；同时会注销这个项目的系统计划任务。")).toBeTruthy();
    fireEvent.click(within(removeDialog).getByRole("button", { name: "取消" }));

    fireEvent.click(screen.getByRole("button", { name: /待处理提醒/ }));
    const attention = screen.getByRole("region", { name: "待处理提醒列表" });
    const cloudProject = await within(attention).findByText("Demo Catalog");
    const projectRow = cloudProject.closest("section, article");
    expect(projectRow).toBeTruthy();
    expect(within(projectRow as HTMLElement).getByText("已识别为第三方同步目录；提醒仅可查看。")).toBeTruthy();
    expect(within(projectRow as HTMLElement).queryByRole("button", { name: "已处理" })).toBeNull();
    expect(within(projectRow as HTMLElement).queryByRole("button", { name: "忽略" })).toBeNull();
  }, 25_000);
});

describe("ProjectCenterPage dialog keyboard focus", () => {
  it("returns focus to each dialog opener after Escape closes it", async () => {
    const mockApi = createMockApi();
    mockApi.jobs.history = vi.fn(async () => []);
    setTestApiOverrides({
      api: mockApi,
      isMockApi: true,
      apiErrorMessage: (_error: unknown, fallback: string) => fallback,
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<ToastProvider><QueryClientProvider client={queryClient}><MemoryRouter><ProjectCenterPage /></MemoryRouter></QueryClientProvider></ToastProvider>);

    await screen.findByRole("region", { name: "项目列表" });
    const addOpener = await screen.findByRole("button", { name: "添加已有项目" });
    addOpener.focus();
    fireEvent.click(addOpener);
    const addDialog = await screen.findByRole("dialog", { name: "添加已有项目" });
    fireEvent.keyDown(addDialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "添加已有项目" })).toBeNull());
    expect(document.activeElement).toBe(addOpener);

    const createOpener = screen.getByRole("button", { name: "创建空工作区" });
    createOpener.focus();
    fireEvent.click(createOpener);
    const createDialog = await screen.findByRole("dialog", { name: "创建空工作区" });
    fireEvent.keyDown(createDialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "创建空工作区" })).toBeNull());
    expect(document.activeElement).toBe(createOpener);
  }, 20_000);
});
