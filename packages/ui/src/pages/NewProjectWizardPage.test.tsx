// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import type { JobResult, SiteIndexApi } from "@siteindex/shared";
import { INIT_STEPS } from "@siteindex/shared";
import { resetTestApiOverrides, setTestApiOverrides } from "../api";
import { createMockApi } from "../mock";
import { NewProjectWizardPage } from "./NewProjectWizardPage";
import { WizardDraftProvider } from "./wizard-state";
import { ToastProvider } from "../components/overlays";

const pendingWizardHandlers = [
  "workspace.check",
  "workspace.create",
];
let removeTestFinishedListener: (() => void) | undefined;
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

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  removeTestFinishedListener?.();
  removeTestFinishedListener = undefined;
  pendingHandlersOverride = undefined;
  resetTestApiOverrides();
});

function LocationProbe() {
  return <output data-testid="current-route">{useLocation().pathname}</output>;
}

describe("NewProjectWizardPage workspace step", () => {
  it("sends Woo multi-prefix rules and no-Feed collection in the create request", async () => {
    const mockApi = createMockApi();
    mockApi.workspace = undefined;
    const createProject = vi.spyOn(mockApi.projects, "create");
    const updateConfig = vi.spyOn(mockApi.projects, "updateConfig");
    setTestApiOverrides({ api: mockApi, isMockApi: true, apiErrorMessage: (_error: unknown, fallback: string) => fallback });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<ToastProvider><QueryClientProvider client={queryClient}><WizardDraftProvider>
      <MemoryRouter initialEntries={["/new/url"]}><Routes><Route path="/new/*" element={<NewProjectWizardPage />} /></Routes><LocationProbe /></MemoryRouter>
    </WizardDraftProvider></QueryClientProvider></ToastProvider>);

    fireEvent.change(await screen.findByRole("textbox", { name: "网站地址" }), { target: { value: "woo.example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "检测" }));
    const sitemapList = await screen.findByRole("list", { name: "Sitemap 类型" });
    for (const role of ["索引", "商品", "分类", "文章"]) expect(within(sitemapList).getByText(role)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "下一步：数据源" }));
    expect(await screen.findByText("未发现 GMC Feed，可直接继续")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "跳过 Feed，稍后配置" })).toBeNull();
    const autoCollect = screen.getByRole("checkbox", { name: "自动采集商品" }) as HTMLInputElement;
    expect(autoCollect.checked).toBe(true);
    fireEvent.click(autoCollect);
    expect(autoCollect.checked).toBe(false);
    fireEvent.click(autoCollect);
    expect(autoCollect.checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "使用 /shop/{slug}" }));
    fireEvent.click(screen.getByRole("button", { name: "使用 /product-category/{slug}" }));
    const rules = screen.getByRole("textbox", { name: "分类前缀（逗号分隔）" }) as HTMLInputElement;
    expect(rules.value).toBe("/shop/{slug}, /product-category/{slug}");
    fireEvent.change(rules, { target: { value: "/shop, /custom/{slug}" } });
    expect(screen.getByText("将保存：/shop/{slug}，/custom/{slug}")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "下一步：品牌配置" }));
    fireEvent.click(await screen.findByRole("button", { name: "创建项目" }));
    await waitFor(() => expect(createProject).toHaveBeenCalledWith(expect.objectContaining({
      categories: { mode: "url_rule", url_pattern: "/shop/{slug}, /custom/{slug}" },
      auto_collect_products: true,
      feed_urls: [],
    })));
    expect(updateConfig).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId("current-route").textContent).toBe("/new/done"));
    expect((await mockApi.projects.get("woo")).config.categories.url_pattern).toBe("/shop/{slug}, /custom/{slug}");
    await waitFor(() => expect(screen.getByRole("heading", { name: "项目创建完成", level: 1 })).toBeTruthy(), { timeout: 10_000 });
    const dailyStep = screen.getByText("首次每日同步").closest(".si-wizard-progress-row") as HTMLElement;
    expect(within(dailyStep).getByText("完成")).toBeTruthy();
  }, 30_000);

  it("explains the supported no-Feed collection path in the Woo tooltip", async () => {
    const mockApi = createMockApi();
    mockApi.workspace = undefined;
    setTestApiOverrides({ api: mockApi, isMockApi: true, apiErrorMessage: (_error: unknown, fallback: string) => fallback });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<ToastProvider><QueryClientProvider client={queryClient}><WizardDraftProvider>
      <MemoryRouter initialEntries={["/new/url"]}><Routes><Route path="/new/*" element={<NewProjectWizardPage />} /></Routes></MemoryRouter>
    </WizardDraftProvider></QueryClientProvider></ToastProvider>);

    fireEvent.change(await screen.findByRole("textbox", { name: "网站地址" }), { target: { value: "woo.example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "检测" }));
    const next = await screen.findByRole("button", { name: "下一步：数据源" });
    await waitFor(() => expect((next as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(next);
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    fireEvent.focus(await screen.findByRole("button", { name: "无 Feed 时的商品采集" }));
    expect((await screen.findByRole("tooltip")).textContent).toContain("开启自动采集后，首次同步会按站点平台特征（Shopify / WooCommerce / Magento）采集商品，不可用时回退商品 Sitemap/HTML；关闭则跳过商品同步。");
  });

  it("checks the selected destination and sends the workspace options with project creation", async () => {
    const mockApi = createMockApi();
    const createProject = vi.spyOn(mockApi.projects, "create");
    const inspectFeed = vi.spyOn(mockApi.projects, "inspectFeed");
    const checkWorkspace = vi.spyOn(mockApi.workspace!, "check");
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
          <WizardDraftProvider>
            <MemoryRouter initialEntries={["/new/url"]}>
              <Routes><Route path="/new/*" element={<NewProjectWizardPage />} /></Routes>
              <LocationProbe />
            </MemoryRouter>
          </WizardDraftProvider>
        </QueryClientProvider>
      </ToastProvider>,
    );

    fireEvent.change(await screen.findByRole("textbox", { name: "网站地址" }), { target: { value: "shop.example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "检测" }));
    const nextToSource = await screen.findByRole("button", { name: "下一步：数据源" });
    await waitFor(() => expect((nextToSource as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(nextToSource);
    fireEvent.click(await screen.findByRole("button", { name: "检测 Feed" }));
    await screen.findByText("可用 SKU");
    expect(inspectFeed).toHaveBeenCalledWith(["https://shop.example.test/products.json"], expect.any(Object));
    const nextToBrand = screen.getByRole("button", { name: "下一步：品牌配置" });
    await waitFor(() => expect((nextToBrand as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(nextToBrand);
    const storageHelp = await screen.findByRole("button", { name: "项目存储规则" });
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    fireEvent.focus(storageHelp);
    expect((await screen.findByRole("tooltip")).textContent).toContain("仅支持本机非同步目录");
    const usp = screen.getByLabelText("添加核心卖点");
    fireEvent.change(usp, { target: { value: " 轻巧 " } });
    fireEvent.blur(usp);
    fireEvent.change(usp, { target: { value: " 耐用 " } });
    fireEvent.click(await screen.findByRole("button", { name: "下一步：Agent 工作区" }));

    expect((await screen.findByRole("checkbox", { name: /创建 Agent 工作区/ }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("checkbox", { name: "Mailchimp" }) as HTMLInputElement).checked).toBe(true);
    await screen.findByText("目标目录为空，可以继续。");
    await waitFor(() => expect(checkWorkspace).toHaveBeenCalledWith("D:/SiteIndex/projects/shop"));
    expect(screen.getByRole("heading", { name: "将生成的目录树" })).toBeTruthy();
    const preview = screen.getByText((_content, element) => element?.tagName === "PRE");
    expect(preview.textContent).toContain("_site-index/");
    expect(preview.textContent).toContain("esp.mailchimp.md");
    expect(preview.textContent).toContain(".siteindex-skills/");
    expect(preview.textContent).not.toContain(".env");

    fireEvent.click(screen.getByRole("button", { name: "创建项目" }));
    await waitFor(() => expect(createProject).toHaveBeenCalledWith(expect.objectContaining({
      brand: expect.objectContaining({ usp: ["轻巧", "耐用"] }),
      feed_urls: ["https://shop.example.test/products.json"],
      auto_collect_products: false,
      workspace: { enabled: true, platform: "shopify", esp_presets: ["mailchimp"] },
    })));
    await waitFor(() => expect(screen.getByTestId("current-route").textContent).toBe("/new/done"));
  }, 30_000);

  it("keeps collection enabled after skipping a Shopify feed and locks navigation on completion", async () => {
    const mockApi = createMockApi();
    const create = vi.spyOn(mockApi.projects, "create");
    const result = await mockApi.projects.detect("shop.example.test");
    vi.spyOn(mockApi.projects, "detect").mockResolvedValue({
      ...result, robots: { found: false, sitemaps: [], disallow_count: 0 }, sitemaps: [], locale: null, currency: null,
    });
    setTestApiOverrides({ api: mockApi, isMockApi: true });
    render(<ToastProvider><QueryClientProvider client={new QueryClient()}><WizardDraftProvider>
      <MemoryRouter initialEntries={["/new/url"]}><NewProjectWizardPage /></MemoryRouter>
    </WizardDraftProvider></QueryClientProvider></ToastProvider>);
    const url = await screen.findByRole("textbox", { name: "网站地址" }) as HTMLInputElement;
    expect(url.value).toBe("");
    fireEvent.change(url, { target: { value: "shop.example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "检测" }));
    expect((await screen.findByText("未发现 Sitemap")).closest(".is-warn")).toBeTruthy();
    expect(screen.getByText("未找到 robots.txt").closest(".is-neutral")).toBeTruthy();
    expect(screen.getByText("未识别语言 / 未识别币种").closest(".is-neutral")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "下一步：数据源" }));
    fireEvent.click(await screen.findByRole("button", { name: "跳过 Feed，稍后配置" }));
    expect(await screen.findByText("商品自动采集已启用")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "下一步：Agent 工作区" }));
    await screen.findByText("目标目录为空，可以继续。");
    expect(screen.queryByText("尚未配置 GMC Feed")).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "创建 Agent 工作区" }));
    fireEvent.click(screen.getByRole("button", { name: "创建项目" }));
    await screen.findByText("已生成的项目文件");
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ auto_collect_products: true, feed_urls: [] }));
    expect(within(screen.getByRole("list", { name: "新建项目步骤" })).queryByRole("link")).toBeNull();
    expect(document.querySelector("pre")?.textContent).not.toContain("_site-index/");
    expect(document.querySelector("pre")?.textContent).toContain(".siteindex-skills/");
  }, 30_000);

  it("skips product sync when configuring the feed later on an unsupported platform", async () => {
    const mockApi = createMockApi();
    mockApi.workspace = undefined;
    const detected = await mockApi.projects.detect("shop.example.test");
    vi.spyOn(mockApi.projects, "detect").mockResolvedValue({ ...detected, platform: "other" });
    const initResults: JobResult[] = [];
    removeTestFinishedListener = mockApi.jobs.onFinished((result) => {
      if (result.job === "init") initResults.push(result);
    });
    const createProject = vi.spyOn(mockApi.projects, "create");
    const inspectFeed = vi.spyOn(mockApi.projects, "inspectFeed");
    setTestApiOverrides({ api: mockApi, isMockApi: true, apiErrorMessage: (_error: unknown, fallback: string) => fallback });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <ToastProvider>
        <QueryClientProvider client={queryClient}>
          <WizardDraftProvider>
            <MemoryRouter initialEntries={["/new/url"]}>
              <Routes><Route path="/new/*" element={<NewProjectWizardPage />} /></Routes>
              <LocationProbe />
            </MemoryRouter>
          </WizardDraftProvider>
        </QueryClientProvider>
      </ToastProvider>,
    );

    fireEvent.change(await screen.findByRole("textbox", { name: "网站地址" }), { target: { value: "shop.example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "检测" }));
    const nextToSource = await screen.findByRole("button", { name: "下一步：数据源" });
    await waitFor(() => expect((nextToSource as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(nextToSource);
    fireEvent.click(await screen.findByRole("button", { name: "跳过 Feed，稍后配置" }));

    const feedSkippedNotice = "创建项目后可在项目设置补充。未配置 Feed 时，首次商品同步会跳过；配置 Feed 后可运行每日同步。";
    expect(await screen.findByText(feedSkippedNotice)).toBeTruthy();
    expect(screen.getByTestId("current-route").textContent).toBe("/new/brand");
    await waitFor(() => {
      expect((screen.getByLabelText("品牌名") as HTMLInputElement).value).toBe("Shop");
      expect((screen.getByLabelText(/项目根目录/) as HTMLInputElement).value).toBe("D:/SiteIndex/projects");
      expect((screen.getByLabelText("项目文件夹名") as HTMLInputElement).value).toBe("shop");
    });
    fireEvent.click(screen.getByRole("button", { name: "创建项目" }));
    await waitFor(() => expect(createProject).toHaveBeenCalledWith(expect.objectContaining({ feed_urls: [], auto_collect_products: false })));
    expect(inspectFeed).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId("current-route").textContent).toBe("/new/done"));
    expect(await screen.findByText(feedSkippedNotice + "完成页会显示每一步的实际结果。")).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("heading", { name: "创建完成，部分步骤已跳过", level: 1 })).toBeTruthy(), { timeout: 10_000 });
    const initResult = initResults.at(-1);
    expect(initResult?.status).toBe("ok");
    expect(initResult?.exitCode).toBe(0);
    expect(initResult?.errors ?? []).toEqual([]);
    expect(initResult?.steps?.find(({ key }) => key === "daily")).toEqual({
      key: "daily",
      status: "skipped",
      message: "未配置 GMC Feed，商品同步已跳过，现有库存数据保持不变。",
    });
    const dailyStep = screen.getByText("首次每日同步").closest(".si-wizard-progress-row") as HTMLElement | null;
    expect(dailyStep).toBeTruthy();
    expect(dailyStep?.classList.contains("is-skipped")).toBe(true);
    expect(within(dailyStep!).getByText("已跳过")).toBeTruthy();
    const dailyReason = within(dailyStep!).getByText("未配置 GMC Feed，商品同步已跳过，现有库存数据保持不变。");
    expect(dailyReason).toBeTruthy();
    expect(dailyReason.getAttribute("role")).toBeNull();
    expect(screen.queryByText(/首次每日同步可能失败|首次每日同步失败：尚未配置 GMC Feed/)).toBeNull();
  }, 30_000);

  it("keeps the workspace step hidden when the optional API is absent", async () => {
    const mockApi = createMockApi();
    mockApi.workspace = undefined;
    setTestApiOverrides({ api: mockApi, isMockApi: true, apiErrorMessage: (_error: unknown, fallback: string) => fallback });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<ToastProvider><QueryClientProvider client={queryClient}><WizardDraftProvider><MemoryRouter initialEntries={["/new/url"]}><Routes><Route path="/new/*" element={<NewProjectWizardPage />} /></Routes></MemoryRouter></WizardDraftProvider></QueryClientProvider></ToastProvider>);

    fireEvent.change(await screen.findByRole("textbox", { name: "网站地址" }), { target: { value: "shop.example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "检测" }));
    const nextToSource = await screen.findByRole("button", { name: "下一步：数据源" });
    await waitFor(() => expect((nextToSource as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(nextToSource);
    fireEvent.click(await screen.findByRole("button", { name: "检测 Feed" }));
    await screen.findByText("可用 SKU");
    const nextToBrand = screen.getByRole("button", { name: "下一步：品牌配置" });
    await waitFor(() => expect((nextToBrand as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(nextToBrand);

    expect(await screen.findByRole("button", { name: "创建项目" })).toBeTruthy();
    expect(screen.queryByText("Agent 工作区")).toBeNull();
  }, 30_000);

  it("keeps a pending Desktop workspace stub unavailable and explains the limitation", async () => {
    const mockApi = createMockApi();
    mockApi.jobs.history = vi.fn(async () => []);
    setTestApiOverrides({ api: mockApi, isMockApi: false, apiErrorMessage: (_error: unknown, fallback: string) => fallback });
    mockWorkspaceCapabilities(pendingWizardHandlers);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<ToastProvider><QueryClientProvider client={queryClient}><WizardDraftProvider><MemoryRouter initialEntries={["/new/url"]}><Routes><Route path="/new/*" element={<NewProjectWizardPage />} /></Routes></MemoryRouter></WizardDraftProvider></QueryClientProvider></ToastProvider>);

    fireEvent.change(await screen.findByRole("textbox", { name: "网站地址" }), { target: { value: "shop.example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "检测" }));
    const nextToSource = await screen.findByRole("button", { name: "下一步：数据源" });
    await waitFor(() => expect((nextToSource as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(nextToSource);
    fireEvent.click(await screen.findByRole("button", { name: "检测 Feed" }));
    await screen.findByText("可用 SKU");
    const nextToBrand = screen.getByRole("button", { name: "下一步：品牌配置" });
    await waitFor(() => expect((nextToBrand as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(nextToBrand);

    expect(await screen.findByText("桌面端尚未接入工作区检查和创建操作；仍可继续创建并初始化 SiteIndex 项目。")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "下一步：Agent 工作区" })).toBeNull();
    expect(screen.getByRole("button", { name: "创建项目" })).toBeTruthy();
  }, 30_000);
});


describe("v0.10.5 wizard timing", () => {
  it("keeps the SKU input mounted and focused until the changed parsing settings are rechecked", async () => {
    const mock = createMockApi(); mock.workspace = undefined;
    setTestApiOverrides({ api: mock, isMockApi: true });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><ToastProvider><WizardDraftProvider><MemoryRouter initialEntries={["/new/url"]}><Routes><Route path="/new/*" element={<NewProjectWizardPage />} /></Routes></MemoryRouter></WizardDraftProvider></ToastProvider></QueryClientProvider>);
    fireEvent.change(await screen.findByRole("textbox", { name: "网站地址" }), { target: { value: "shop.example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "检测" }));
    const next = await screen.findByRole("button", { name: "下一步：数据源" });
    await waitFor(() => expect((next as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(next);
    fireEvent.click(await screen.findByRole("button", { name: "检测 Feed" }));
    const sku = await screen.findByLabelText("SKU 字段") as HTMLInputElement;
    sku.focus();
    for (const value of ["s", "sk", "sku"]) fireEvent.change(sku, { target: { value } });
    expect(screen.getByLabelText("SKU 字段")).toBe(sku);
    expect(document.activeElement).toBe(sku);
    expect(sku.value).toBe("sku");
    expect(screen.getByText("解析设置已修改，需重新检测 Feed。")).toBeTruthy();
    expect((screen.getByRole("button", { name: "下一步：品牌配置" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "重新检测" }));
    await waitFor(() => expect((screen.getByRole("button", { name: "下一步：品牌配置" }) as HTMLButtonElement).disabled).toBe(false));
  });

  it.each([["ok", "event"], ["failed", "event"], ["ok", "history"]] as const)("receives a fast %s init result through %s", async (status, delivery) => {
    const mock = createMockApi(); mock.workspace = undefined;
    let finish: (result: JobResult) => void = () => undefined;
    vi.spyOn(mock.jobs, "onFinished").mockImplementation((cb) => { finish = cb; return () => undefined; });
    const result: JobResult = { runId: "fast-init", job: "init", status, exitCode: status === "ok" ? 0 : 1, summary: "Fast fixture",
      steps: INIT_STEPS.map((key) => ({ key, status: status === "failed" && key === "daily" ? "failed" : "ok" })) };
    vi.spyOn(mock.jobs, "history").mockResolvedValue(delivery === "history" ? [{ run_id: result.runId, job: "init", status, steps: result.steps,
      started_at: "2026-12-08T00:00:00Z", finished_at: "2026-12-08T00:00:01Z" }] : []);
    vi.spyOn(mock.projects, "create").mockImplementation(async () => {
      if (delivery === "event") finish(result);
      return { id: "woo", runId: "fast-init" };
    });
    setTestApiOverrides({ api: mock, isMockApi: true });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><ToastProvider><WizardDraftProvider><MemoryRouter initialEntries={["/new/url"]}><Routes><Route path="/new/*" element={<NewProjectWizardPage />} /></Routes></MemoryRouter></WizardDraftProvider></ToastProvider></QueryClientProvider>);
    fireEvent.change(await screen.findByRole("textbox", { name: "网站地址" }), { target: { value: "woo.example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "检测" }));
    const next = await screen.findByRole("button", { name: "下一步：数据源" });
    await waitFor(() => expect((next as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(next);
    fireEvent.click(await screen.findByRole("button", { name: "下一步：品牌配置" }));
    fireEvent.click(await screen.findByRole("button", { name: "创建项目" }));
    expect(await screen.findByRole("heading", { name: status === "ok" ? "项目创建完成" : "创建完成，但有步骤失败" }, { timeout: 10_000 })).toBeTruthy();
  }, 30_000);
});
