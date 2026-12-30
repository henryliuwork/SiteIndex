// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import type { EdmCandidate, EdmSkuIndexExportResult, JobProgress, JobResult, RunLog, SiteIndexApi, SkuImageRow } from "@siteindex/shared";
import { resetTestApiOverrides, setTestApiOverrides } from "../api";
import { createMockApi } from "../mock";
import { EdmPage } from "./EdmPage";
import { ToastProvider } from "../components";
import { edmMediaJobMonitor, resetEdmMediaJobMonitorForTest } from "./edm/media-job-monitor";
import { resetEdmExportRetryStateForTest } from "./edm/export-retry-state";

const pendingHandlersBox = vi.hoisted(() => ({
  value: [] as string[],
  defaults: [] as string[],
}));

vi.mock("@siteindex/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@siteindex/shared")>();
  pendingHandlersBox.defaults = [...actual.PENDING_HANDLERS];
  pendingHandlersBox.value.splice(0, pendingHandlersBox.value.length, ...actual.PENDING_HANDLERS);
  return {
    ...actual,
    PENDING_HANDLERS: pendingHandlersBox.value,
  };
});

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
  delete (window as Window & { siteindexWindow?: { wordpressCredentials?: unknown } }).siteindexWindow;
  vi.stubGlobal("ResizeObserver", class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
  delete (window as Window & { siteindexWindow?: { wordpressCredentials?: unknown } }).siteindexWindow;
  pendingHandlersBox.value.splice(0, pendingHandlersBox.value.length, ...pendingHandlersBox.defaults);
  resetEdmMediaJobMonitorForTest();
  resetEdmExportRetryStateForTest();
  resetTestApiOverrides();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function LocationProbe() {
  const location = useLocation();
  const navigate = useNavigate();
  const followRoute = (path: string) => {
    navigate(path);
    window.location.hash = path;
  };
  return <><output data-testid="location">{location.pathname + location.search}</output>
    <button type="button" onClick={() => followRoute("/p/demo/runs")}>离开 EDM</button>
    <button type="button" onClick={() => followRoute("/p/demo/edm")}>返回 EDM</button>
    <button type="button" onClick={() => followRoute("/p/other/edm")}>切换项目</button>
    <button type="button" onClick={() => followRoute("/p/other/inventory")}>切换到 B 库存</button>
  </>;
}

type EdmPageTestOptions = {
  groupingMode?: "auto" | "rule" | "off";
  history?: RunLog[];
  historyByProject?: Record<string, RunLog[]>;
  exportReady?: boolean;
  exportResult?: EdmSkuIndexExportResult;
  exportError?: unknown;
  deferredExport?: boolean;
  pendingHandlers?: readonly string[];
  discountTiers?: number[];
  mediaPrepareError?: unknown;
  wordpressCredentialState?: "configured" | "not_configured" | "needs_reentry" | "unavailable";
  wordpressBaseUrl?: string;
  imageSourceMissing?: boolean;
  queryStaleTime?: number;
  summaryImplementation?: SiteIndexApi["edm"]["summary"];
  listImagesImplementation?: SiteIndexApi["edm"]["listImages"];
  scenarioMissing?: boolean;
  candidatesImplementation?: NonNullable<SiteIndexApi["edm"]["candidates"]>;
  initialPath?: string;
};

async function renderEdmPage(groupingEnabled: boolean, mockMode = true, imageRows?: SkuImageRow[], mediaReady = false, deferredMediaPrepare = false, options: EdmPageTestOptions = {}) {
  const mockApi = createMockApi();
  if (options.imageSourceMissing) delete (mockApi.edm as typeof mockApi.edm & { setImageSource?: unknown }).setImageSource;
  const project = await mockApi.projects.get("demo");
  const credentialStatus = vi.fn(async () => ({ state: options.wordpressCredentialState ?? (mediaReady ? "configured" : "not_configured") }));
  (window as Window & { siteindexWindow?: { wordpressCredentials?: { status: typeof credentialStatus } } }).siteindexWindow = {
    wordpressCredentials: { status: credentialStatus },
  };
  mockApi.projects.get = vi.fn(async (projectId) => ({
    ...project,
    summary: { ...project.summary, id: projectId },
    config: {
      ...project.config,
      ...(options.wordpressBaseUrl ? { base_url: options.wordpressBaseUrl } : {}),
      edm: { ...project.config.edm, ...(mediaReady ? { image_host: { type: "wordpress" as const } } : {}), ...(options.discountTiers ? { discount_tiers: options.discountTiers } : {}) },
      sku_grouping: {
        enabled: groupingEnabled,
        mode: options.groupingMode,
        rule: project.config.sku_grouping?.rule ?? { type: "separator", value: "-" },
      },
    },
  }));
  const summary = vi.fn(mockApi.edm.summary);
  if (options.summaryImplementation) summary.mockImplementation(options.summaryImplementation);
  mockApi.edm.summary = summary;
  const listImages = vi.fn(mockApi.edm.listImages);
  if (imageRows) listImages.mockImplementation(async () => ({ rows: imageRows, total: imageRows.length }));
  if (options.listImagesImplementation) listImages.mockImplementation(options.listImagesImplementation);
  mockApi.edm.listImages = listImages;
  if (options.scenarioMissing) {
    mockApi.edm.candidates = undefined;
    mockApi.edm.mediaGaps = undefined;
    mockApi.edm.campaignSafety = undefined;
  }
  if (options.candidatesImplementation) mockApi.edm.candidates = options.candidatesImplementation;
  const setManualImage = vi.fn(mockApi.edm.setManualImage);
  mockApi.edm.setManualImage = setManualImage;
  mockApi.jobs.history = vi.fn(async (projectId) => options.historyByProject?.[projectId] ?? options.history ?? []);
  const defaultExportResult = options.exportResult ?? { status: "created", file_name: "sku-index.md", sku_count: 1, missing_image_count: 0 } satisfies EdmSkuIndexExportResult;
  const pendingExports: Array<{
    resolve: (result: EdmSkuIndexExportResult) => void;
    reject: (error: unknown) => void;
  }> = [];
  const exportIndex = vi.fn((_projectId: string): Promise<EdmSkuIndexExportResult> => {
    if (options.deferredExport) return new Promise((resolve, reject) => {
      pendingExports.push({ resolve, reject });
    });
    if (options.exportError) return Promise.reject(options.exportError);
    return Promise.resolve(defaultExportResult);
  });
  mockApi.edm.exportIndex = options.exportReady ? exportIndex : undefined;
  let resolvePendingMediaPrepare: ((run: { runId: string }) => void) | undefined;
  const mediaPrepare = deferredMediaPrepare
    ? vi.fn(() => new Promise<{ runId: string }>((resolve) => { resolvePendingMediaPrepare = resolve; }))
    : vi.fn(async () => {
      if (options.mediaPrepareError) throw options.mediaPrepareError;
      return { runId: "demo-media-run" };
    });
  let onMediaProgress: ((progress: JobProgress) => void) | undefined;
  let onMediaFinished: ((result: JobResult) => void) | undefined;
  let activeProgressSubscriptions = 0;
  let activeFinishedSubscriptions = 0;
  if (mediaReady || options.exportReady || options.pendingHandlers !== undefined) {
    pendingHandlersBox.value.splice(0, pendingHandlersBox.value.length, ...(options.pendingHandlers ?? []));
    if (mediaReady || options.exportReady) {
      mockApi.media = { prepare: mediaPrepare };
      mockApi.jobs.onProgress = (callback) => {
        activeProgressSubscriptions += 1;
        onMediaProgress = callback;
        return () => { activeProgressSubscriptions -= 1; if (onMediaProgress === callback) onMediaProgress = undefined; };
      };
      mockApi.jobs.onFinished = (callback) => {
        activeFinishedSubscriptions += 1;
        onMediaFinished = callback;
        return () => { activeFinishedSubscriptions -= 1; if (onMediaFinished === callback) onMediaFinished = undefined; };
      };
    }
  }
  const previewGrouping = vi.fn(async () => ({
    parents: 1,
    children: 2,
    unmatched: 3,
    samples: [{ parent: "DEMO001A", children: ["DEMO001A01", "DEMO001A02"] }],
  }));
  mockApi.sku = { previewGrouping };

  setTestApiOverrides({
    api: mockApi,
    isMockApi: mockMode,
    apiErrorMessage: (error: unknown, fallback: string) =>
      typeof error === "object" && error !== null && "message" in error && typeof error.message === "string"
        ? error.message
        : fallback,
    apiErrorDetails: () => null,
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: options.queryStaleTime ?? 0 } } });
  render(
    <ToastProvider>
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[options.initialPath ?? "/p/demo/edm"]}>
        <Routes>
          <Route path="/p/:id/edm" element={<EdmPage />} />
          <Route path="/p/:id/runs" element={<div>运行页面</div>} />
          <Route path="/p/:id/inventory" element={<div>B 库存页面</div>} />
          <Route path="/p/:id/settings/config" element={<div>项目设置页</div>} />
        </Routes>
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>
    </ToastProvider>,
  );
  const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
  return {
    mockApi, queryClient, summary, listImages, previewGrouping, setManualImage, mediaPrepare, exportIndex, invalidateQueries, credentialStatus,
    resolveExport: (result = defaultExportResult, requestIndex = 0) => pendingExports[requestIndex]?.resolve(result),
    rejectExport: (error: unknown, requestIndex = 0) => pendingExports[requestIndex]?.reject(error),
    emitMediaProgress: (progress: JobProgress) => onMediaProgress?.(progress),
    emitMediaFinished: (result: JobResult) => onMediaFinished?.(result),
    resolveMediaPrepare: (runId = "demo-media-run") => resolvePendingMediaPrepare?.({ runId }),
    setHistoryData: (projectId: string, runs: RunLog[]) => queryClient.setQueryData(["job-history", projectId], runs),
    activeSubscriptions: () => ({ progress: activeProgressSubscriptions, finished: activeFinishedSubscriptions }),
  };
}

async function openMediaDemo() {
  fireEvent.click(await screen.findByRole("button", { name: "更多操作" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "交互模拟（仅本地演示，不会上传或写入台账）" }));
}

async function openMediaHistory() {
  fireEvent.click(await screen.findByRole("button", { name: "更多操作" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "最近图片任务结果" }));
}

function exportControlFor(button: HTMLElement): HTMLElement {
  const frame = button.closest(".si-page-frame") as HTMLElement;
  return frame.querySelector<HTMLElement>(".si-edm-export-control") ?? frame;
}

function mediaImageRow(sku: string, feedImageUrl: string | null, manualImageUrl: string | null = null): SkuImageRow {
  return {
    sku, title: "虚构演示商品 " + sku, variant_title: null, stock_status: "in_stock",
    feed_image_url: feedImageUrl, manual_image_url: manualImageUrl,
    used: manualImageUrl ? "manual" : feedImageUrl ? "feed" : "none",
  };
}

function enableTableRows(): void {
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
}

describe("EdmPage D-3 只读检查", () => {
  it("从概览深链恢复缺图 SKU 筛选，并同步后续视图切换到 URL", async () => {
    const { listImages } = await renderEdmPage(false, true, undefined, false, false, {
      initialPath: "/p/demo/edm?view=none",
      summaryImplementation: async () => ({ total: 99, feed: 0, manual: 0, none: 99 }),
      listImagesImplementation: async (_id, query) => ({ rows: [], total: query.filters?.view === "none" ? 7 : 20 }),
    });
    await waitFor(() => expect(listImages).toHaveBeenCalledWith("demo", expect.objectContaining({ filters: { view: "none" } })));
    expect(screen.getByTestId("location").textContent).toBe("/p/demo/edm?view=none");
    expect(await screen.findByRole("button", { name: /缺图.*7/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /缺图.*99/ })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "全部" }));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/p/demo/edm"));
  });

  it("缺手动首图同时更新 URL 和图片查询", async () => {
    const { listImages } = await renderEdmPage(false);
    fireEvent.click(await screen.findByRole("button", { name: "缺手动首图" }));
    await waitFor(() => expect(listImages).toHaveBeenCalledWith("demo", expect.objectContaining({
      filters: expect.objectContaining({ view: "no_manual" }),
    })));
    expect(screen.getByTestId("location").textContent).toBe("/p/demo/edm?view=no_manual");
  });

  it("v0.9.5 已移除 EDM 只读检查抽屉入口", async () => {
    await renderEdmPage(false);
    expect(screen.queryByRole("menuitem", { name: "EDM 只读检查" })).toBeNull();
    expect(screen.queryByRole("dialog", { name: "EDM 只读检查" })).toBeNull();
  });
});

describe("EdmPage SKU 图集", () => {
  it("SKU 快捷复制保留完整值且不选中行或打开抽屉", async () => {
    enableTableRows();
    const row = mediaImageRow("DEMO-COPY-001", null);
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await renderEdmPage(false, true, [row]);
    fireEvent.click(await screen.findByRole("button", { name: "复制 SKU" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(row.sku));
    expect(await screen.findByText("已复制 SKU")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect((screen.getByRole("checkbox", { name: "选择第 1 行" }) as HTMLInputElement).checked).toBe(false);
  });

  it("在行详情展示图集，选中图片后保存为手动首图并刷新缓存", async () => {
    enableTableRows();
    const sku = "DEMO-GALLERY-001";
    const urls = ["https://images.example.test/demo/front.webp", "https://images.example.test/demo/detail.webp"];
    const row = { ...mediaImageRow(sku, null), gallery_urls: urls };
    const { setManualImage, invalidateQueries } = await renderEdmPage(false, true, [row]);
    fireEvent.click(await screen.findByText(row.title));

    const dialog = screen.getByRole("dialog");
    const gallery = within(dialog).getByRole("region", { name: "已抓取图片" });
    expect(within(gallery).getAllByRole("img")).toHaveLength(2);
    expect(within(gallery).getAllByRole("button", { name: "设为手动首图" })).toHaveLength(2);
    fireEvent.click(within(gallery).getAllByRole("button", { name: "设为手动首图" })[1]!);

    await waitFor(() => expect(setManualImage).toHaveBeenCalledWith("demo", sku, urls[1]));
    await waitFor(() => expect(within(gallery).getByText("当前手动首图")).toBeTruthy());
    expect(within(dialog).getByDisplayValue(urls[1]!)).toBeTruthy();
    expect(invalidateQueries).toHaveBeenCalledWith({ predicate: expect.any(Function) }, { throwOnError: true });
  }, 30_000);

  it("旧记录没有图集时仍展示单张当前图片", async () => {
    enableTableRows();
    const row = mediaImageRow("DEMO-LEGACY-001", "https://images.example.test/demo/legacy.webp");
    await renderEdmPage(false, true, [row]);
    fireEvent.click(await screen.findByText(row.title));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryByRole("region", { name: "已抓取图片" })).toBeNull();
    expect(within(dialog).getByRole("img", { name: row.sku + " 当前使用图片" })).toBeTruthy();
  }, 30_000);
});

describe("EdmPage Agent 选品交接", () => {
  it("只复制所选 SKU，并从 Core EDM 候选数据带出家族价格与核验信息", async () => {
    enableTableRows();
    const rows = [mediaImageRow("DEMO-HANDOFF-A", null), mediaImageRow("DEMO-HANDOFF-B", null)];
    const candidate: EdmCandidate = {
      sku: rows[0]!.sku, title: rows[0]!.title, category: null, tags: [], stock_status: "in_stock",
      stock_checked_at: "2026-12-10T08:30:00.000Z", price: 12, price_min: 12, price_max: 18,
      representative_sku: "DEMO-HANDOFF-A-1", compare_at_price: null, currency: "USD",
      image_url: "https://images.example.test/handoff-a.jpg", image_source: "feed", priority: null,
      last_featured: null, exclude_edm: false, discount_tier: null,
      product_url: "https://shop.example.test/products/handoff-a",
    };
    const candidates = vi.fn(async (_projectId: string, _query: Parameters<NonNullable<SiteIndexApi["edm"]["candidates"]>>[1]) => ({
      data: { rows: [candidate], total: 1 },
      metadata: { sources: [{ kind: "mock-index" }], collected_at: null, missing_fields: [], quality: "complete" as const, anomalies: [] },
    }));
    const { mockApi } = await renderEdmPage(false, true, rows, false, false, {
      candidatesImplementation: candidates as NonNullable<SiteIndexApi["edm"]["candidates"]>,
    });
    const copyText = vi.spyOn(mockApi.shell, "copyText");

    const table = await screen.findByRole("region", { name: "edm.images 数据表" });
    fireEvent.click(within(table).getByRole("checkbox", { name: "选择第 1 行" }));
    fireEvent.click(await screen.findByRole("button", { name: "复制本期选品给 Agent" }));

    await waitFor(() => expect(copyText).toHaveBeenCalledTimes(1));
    expect(candidates).toHaveBeenCalledWith("demo", { stock: "any", parent_only: false, include_excluded: true });
    const copied = String(copyText.mock.calls[0]?.[0]);
    expect(copied).toContain("DEMO-HANDOFF-A");
    expect(copied).toContain("家族价格范围");
    expect(copied).toContain("https://shop.example.test/products/handoff-a");
    expect(copied).not.toContain("DEMO-HANDOFF-B");
    expect(copied).not.toContain("虚构演示商品 DEMO-HANDOFF-B");
    expect(await screen.findByText("已复制 1 个所选 SKU 的交接文本。")).toBeTruthy();
  });
});

describe("EdmPage D-5", () => {
  it("使用项目表格外框，项目头不重复显示站点信息", async () => {
    await renderEdmPage(true);
    expect(await screen.findByRole("table")).toBeTruthy();
    const frame = document.querySelector(".si-page-frame-project.is-table");
    const header = frame?.querySelector(".si-page-frame-header .si-project-header-single");
    expect(header).toBeTruthy();
    expect(header?.textContent).not.toContain("demo-store.example.test");
    expect(frame?.querySelector(".si-page-frame-body .si-edm-page .si-tab-panel")).toBeTruthy();
  });

  it("将缺图数量放在筛选项中，页头提供打开项目文件夹圆形按钮并移除生成命令", async () => {
    await renderEdmPage(true);
    const missingImageButton = await screen.findByRole("button", { name: /^缺图\s+\d+$/ });
    expect(missingImageButton.closest(".si-edm-filterbar")).toBeTruthy();
    expect(screen.getByRole("button", { name: "首图选择规则" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "EDM 任务与提示" })).toBeNull();
    expect(screen.getByRole("button", { name: "打开项目文件夹" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "生成命令" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "更多操作" }));
    expect(screen.getByRole("menuitem", { name: "交互模拟（仅本地演示，不会上传或写入台账）" })).toBeTruthy();
  });

  it("显示标准 DataTable 分页与父 SKU 筛选，并向 IPC 传入 parent_only", async () => {
    const { listImages } = await renderEdmPage(true, true, undefined, false, false, {
      summaryImplementation: async () => ({ total: 18, feed: 10, manual: 2, none: 6 }),
    });
    const parentFilter = await screen.findByRole("checkbox", { name: "仅展示父 SKU" });
    expect(parentFilter.closest(".si-filter-popover-checkbox")?.querySelector(".si-checkbox-row")).toBeTruthy();
    const imageRuleTooltip = screen.getByRole("button", { name: "首图选择规则" });
    expect(imageRuleTooltip.closest(".si-edm-info-item")?.textContent).toContain("首图");
    expect(screen.queryByRole("button", { name: "折扣档位说明" })).toBeNull();
    const skuHeader = screen.getByRole("table").querySelector<HTMLTableCellElement>("thead th:nth-child(2)");
    expect(skuHeader?.textContent).toContain("SKU");
    expect(skuHeader?.classList.contains("is-sticky-left")).toBe(true);
    expect(skuHeader?.style.left).toBe("40px");
    expect(screen.getByRole("combobox", { name: "每页条数" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "50" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "100" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "200" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "全部" })).toBeTruthy();
    const missing = await screen.findByRole("button", { name: /缺图/ });
    fireEvent.click(missing);
    await waitFor(() => expect(listImages).toHaveBeenCalledWith("demo", expect.objectContaining({
      filters: expect.objectContaining({ view: "none" }),
    })));

    await screen.findByRole("button", { name: "列设置" });
    fireEvent.click(screen.getByRole("checkbox", { name: "仅展示父 SKU" }));
    await waitFor(() => expect(listImages).toHaveBeenCalledWith("demo", expect.objectContaining({
      filters: expect.objectContaining({ parent_only: true }),
    })));
  }, 15_000);

  it("SKU 清单导出契约和后端未就绪时不显示导出入口", async () => {
    await renderEdmPage(true);

    expect(await screen.findByRole("button", { name: "打开项目文件夹" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "生成命令" })).toBeNull();
    expect(screen.queryByRole("button", { name: /导出.*清单/ })).toBeNull();
  }, 15_000);

  it("mock export is visible but reports no file was written", async () => {
    const { exportIndex } = await renderEdmPage(true, true, undefined, false, false, {
      exportReady: true,
      exportResult: { status: "cancelled", sku_count: 0, missing_image_count: 0 },
    });
    fireEvent.click(await screen.findByRole("button", { name: "导出 SKU 清单" }));
    await waitFor(() => expect(exportIndex).toHaveBeenCalledWith("demo"));
    expect(await screen.findByText("演示模式：未写入文件。")).toBeTruthy();
    expect(screen.queryByText(/清单已保存/)).toBeNull();
  }, 15_000);

  it("多选后在表格工具栏原位显示复制 SKU，按逗号拼接复制到剪贴板", async () => {
    const rows = [
      mediaImageRow("SKU-ALPHA", "https://demo-store.example.test/demo/a.jpg"),
      mediaImageRow("SKU-BETA", "https://demo-store.example.test/demo/b.jpg"),
    ];
    const { mockApi } = await renderEdmPage(true, true, rows);
    const copyText = vi.spyOn(mockApi.shell, "copyText");
    fireEvent.click(await screen.findByRole("checkbox", { name: "选择当前页全部行" }));
    const copyBtn = await screen.findByRole("button", { name: "复制 SKU" });
    expect(copyBtn.closest(".si-edm-selection-toolbar")).toBeTruthy();
    fireEvent.click(copyBtn);
    await waitFor(() => expect(copyText).toHaveBeenCalledWith("SKU-ALPHA,SKU-BETA"));
    expect(await screen.findByText("已复制 2 个 SKU。")).toBeTruthy();
  }, 15_000);

  it("复制当前生效图片 URL，多行换行且不查询 WordPress 凭据", async () => {
    const rows = [
      mediaImageRow("DEMO-COPY-MANUAL", "https://images.example.test/demo/feed.jpg", "https://images.example.test/demo/manual.jpg"),
      mediaImageRow("DEMO-COPY-FEED", "https://images.example.test/demo/other.jpg"),
    ];
    const { mockApi, credentialStatus } = await renderEdmPage(true, true, rows);
    const copyText = vi.spyOn(mockApi.shell, "copyText");
    fireEvent.click(await screen.findByRole("checkbox", { name: "选择当前页全部行" }));
    fireEvent.click(await screen.findByRole("button", { name: "复制图片 URL" }));

    await waitFor(() => expect(copyText).toHaveBeenCalledWith([
      "https://images.example.test/demo/manual.jpg",
      "https://images.example.test/demo/other.jpg",
    ].join("\n")));
    expect(credentialStatus).not.toHaveBeenCalled();
    expect(await screen.findByText("已复制 2 个图片 URL。")).toBeTruthy();
  }, 15_000);

  it("未保存首图提供取消或仅复制已保存版本，均不写入草稿", async () => {
    enableTableRows();
    const row = mediaImageRow("DEMO-COPY-SAVED", "https://images.example.test/demo/feed.jpg", "https://images.example.test/demo/saved.jpg");
    const { mockApi, setManualImage } = await renderEdmPage(true, true, [row]);
    const copyText = vi.spyOn(mockApi.shell, "copyText");
    fireEvent.click(await screen.findByRole("checkbox", { name: "选择当前页全部行" }));
    fireEvent.change(await screen.findByRole("textbox", { name: `${row.sku} 手动首图地址` }), { target: { value: "https://images.example.test/demo/unsaved.jpg" } });
    fireEvent.click(screen.getByRole("button", { name: "复制图片 URL" }));
    const prompt = await screen.findByRole("dialog", { name: "所选商品有未保存的手动首图" });
    fireEvent.click(within(prompt).getByRole("button", { name: "取消" }));
    expect(setManualImage).not.toHaveBeenCalled();
    expect(copyText).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "复制图片 URL" }));
    const savedChoice = await screen.findByRole("dialog", { name: "所选商品有未保存的手动首图" });
    fireEvent.click(within(savedChoice).getByRole("button", { name: "仅复制已保存版本" }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith("https://images.example.test/demo/saved.jpg"));
    expect(setManualImage).not.toHaveBeenCalled();
  }, 15_000);

  it("保存后复制等待读回并采用 Agent 当前使用的首图", async () => {
    enableTableRows();
    const row = { ...mediaImageRow("DEMO-COPY-AFTER-SAVE", "https://images.example.test/demo/feed.jpg", "https://images.example.test/demo/saved.jpg"), preferred_source: "manual" as const };
    const otherRow = mediaImageRow("DEMO-COPY-OTHER-DRAFT", "https://images.example.test/demo/other-feed.jpg");
    let currentRows = [row, otherRow];
    const { mockApi, listImages, setManualImage } = await renderEdmPage(true, true, currentRows);
    listImages.mockImplementation(async () => ({ rows: currentRows, total: currentRows.length }));
    setManualImage.mockImplementation(async (_id, sku, url) => {
      currentRows = currentRows.map((item) => item.sku === sku ? { ...item, manual_image_url: url, used: url ? "manual" : "feed" } : item);
      return currentRows.find((item) => item.sku === sku)!;
    });
    const copyText = vi.spyOn(mockApi.shell, "copyText");
    const table = await screen.findByRole("region", { name: "edm.images 数据表" });
    const toolbar = table.querySelector(".si-table-toolbar");
    const skuHeader = within(table).getByRole("columnheader", { name: "SKU" });
    fireEvent.click(await within(table).findByRole("checkbox", { name: "选择第 1 行" }));
    expect(table.querySelector(".si-table-toolbar")).toBe(toolbar);
    expect(within(table).getByRole("columnheader", { name: "SKU" })).toBe(skuHeader);
    fireEvent.change(await screen.findByRole("textbox", { name: `${row.sku} 手动首图地址` }), { target: { value: "https://images.example.test/demo/new-manual.jpg" } });
    const otherDraft = "https://images.example.test/demo/other-unsaved.jpg";
    fireEvent.change(await screen.findByRole("textbox", { name: `${otherRow.sku} 手动首图地址` }), { target: { value: otherDraft } });
    fireEvent.click(screen.getByRole("button", { name: "复制图片 URL" }));
    const prompt = await screen.findByRole("dialog", { name: "所选商品有未保存的手动首图" });
    fireEvent.click(within(prompt).getByRole("button", { name: "保存后复制" }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith("https://images.example.test/demo/new-manual.jpg"));
    expect(await screen.findByText("已保存 1 条手动首图并复制 1 个图片 URL。")).toBeTruthy();
    expect((screen.getByRole("textbox", { name: `${otherRow.sku} 手动首图地址` }) as HTMLInputElement).value).toBe(otherDraft);
    setManualImage.mockRejectedValueOnce(new Error("synthetic save failure"));
    fireEvent.click(await screen.findByRole("checkbox", { name: "选择第 2 行" }));
    fireEvent.click(screen.getByRole("button", { name: "复制图片 URL" }));
    fireEvent.click(await within(await screen.findByRole("dialog", { name: "所选商品有未保存的手动首图" })).findByRole("button", { name: "保存后复制" }));
    expect(await screen.findByText("已保存 0 条手动首图；1 条保存失败，草稿已保留，图片 URL 未复制。")).toBeTruthy();
    expect(copyText).toHaveBeenCalledTimes(1);
  }, 15_000);

  it("部分缺图时仅复制有图项并报告数量，全缺图时不改剪贴板", async () => {
    enableTableRows();
    const rows = [
      mediaImageRow("DEMO-COPY-AVAILABLE", "https://images.example.test/demo/available.jpg"),
      mediaImageRow("DEMO-COPY-MISSING-A", null),
      mediaImageRow("DEMO-COPY-MISSING-B", null),
    ];
    const { mockApi } = await renderEdmPage(true, true, rows);
    const copyText = vi.spyOn(mockApi.shell, "copyText");
    fireEvent.click(await screen.findByRole("checkbox", { name: "选择第 1 行" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "选择第 2 行" }));
    fireEvent.click(screen.getByRole("button", { name: "复制图片 URL" }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith("https://images.example.test/demo/available.jpg"));
    expect(await screen.findByText("已复制 1 个图片 URL；另有 1 个 SKU 缺少当前图片。")).toBeTruthy();
  }, 15_000);

  it("全部缺图时不写剪贴板", async () => {
    const rows = [mediaImageRow("DEMO-COPY-MISSING-A", null), mediaImageRow("DEMO-COPY-MISSING-B", null)];
    const { mockApi } = await renderEdmPage(true, true, rows);
    const copyText = vi.spyOn(mockApi.shell, "copyText");
    fireEvent.click(await screen.findByRole("checkbox", { name: "选择当前页全部行" }));
    fireEvent.click(screen.getByRole("button", { name: "复制图片 URL" }));
    expect(copyText).not.toHaveBeenCalled();
    expect(await screen.findByText("所选 2 个 SKU 均没有当前可用图片，剪贴板未更改。")).toBeTruthy();
  }, 15_000);

  it("行内来源下拉调用可选 IPC，并在旧版接口缺失时展示只读状态", async () => {
    enableTableRows();
    const row = mediaImageRow("DEMO-SOURCE-001", "https://images.example.test/demo/feed.jpg", "https://images.example.test/demo/manual.jpg");
    const { mockApi } = await renderEdmPage(true, true, [row]);
    const sourceApi = mockApi.edm as typeof mockApi.edm & { setImageSource: (id: string, sku: string, source: "feed" | "manual") => Promise<SkuImageRow> };
    const setImageSource = vi.fn(async () => ({ ...row, used: "feed" as const }));
    sourceApi.setImageSource = setImageSource;
    fireEvent.click(await screen.findByRole("combobox", { name: "DEMO-SOURCE-001 Agent 使用图片来源" }));
    fireEvent.click(await screen.findByRole("option", { name: "抓取首图" }));
    await waitFor(() => expect(setImageSource).toHaveBeenCalledWith("demo", row.sku, "feed"));

    cleanup();
    await renderEdmPage(true, true, [row], false, false, { imageSourceMissing: true });
    expect(await screen.findByText("手动首图")).toBeTruthy();
  }, 15_000);

  it("抓取首图偏好失效但手动首图仍有效时允许切回，并复制时不回退", async () => {
    enableTableRows();
    const manualUrl = "https://images.example.test/demo/saved-manual.jpg";
    const row: SkuImageRow = {
      ...mediaImageRow("DEMO-SOURCE-RECOVERY", null, manualUrl),
      used: "none",
      preferred_source: "feed",
    };
    const { mockApi } = await renderEdmPage(true, true, [row]);
    const copyText = vi.spyOn(mockApi.shell, "copyText");
    const sourceApi = mockApi.edm as typeof mockApi.edm & { setImageSource: (id: string, sku: string, source: "feed" | "manual") => Promise<SkuImageRow> };
    const setImageSource = vi.fn(async () => ({ ...row, used: "manual" as const, preferred_source: "manual" as const }));
    sourceApi.setImageSource = setImageSource;
    const table = await screen.findByRole("region", { name: "edm.images 数据表" });

    expect(within(table).getByRole("combobox", { name: `${row.sku} Agent 使用图片来源` }).textContent).toContain("抓取首图（当前缺图）");
    fireEvent.click(await screen.findByRole("checkbox", { name: "选择当前页全部行" }));
    fireEvent.click(screen.getByRole("button", { name: "复制图片 URL" }));
    expect(copyText).not.toHaveBeenCalled();
    expect(await screen.findByText("所选 1 个 SKU 均没有当前可用图片，剪贴板未更改。")).toBeTruthy();

    fireEvent.click(within(table).getByRole("combobox", { name: `${row.sku} Agent 使用图片来源` }));
    const unavailable = await screen.findByRole("option", { name: "抓取首图（当前缺图）" });
    expect(unavailable.hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("option", { name: "手动首图" }));
    await waitFor(() => expect(setImageSource).toHaveBeenCalledWith("demo", row.sku, "manual"));
  }, 15_000);

  it("移除折扣档位列及说明", async () => {
    await renderEdmPage(true, false, undefined, false, false, { discountTiers: [] });
    expect(await screen.findByRole("button", { name: "列设置" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "折扣档位说明" })).toBeNull();
    expect(screen.queryByText("折扣档位")).toBeNull();
  }, 15_000);

  it("显式关闭分组优先于旧开关，旧版预览仍可引导到项目设置", async () => {
    const { mockApi, previewGrouping } = await renderEdmPage(true, true, undefined, false, false, { groupingMode: "off" });
    fireEvent.click(await screen.findByRole("checkbox", { name: "仅展示父 SKU" }));

    expect(await screen.findByRole("dialog", { name: "配置父子 SKU 规则" })).toBeTruthy();
    expect(await screen.findByText(/已匹配/)).toBeTruthy();
    expect(mockApi.sku?.previewGrouping).toHaveBeenCalledWith("demo", expect.objectContaining({ type: expect.any(String) }));
    expect(previewGrouping).toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "前往设置修改规则" }));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/p/demo/settings/config?section=sku-grouping"));
  }, 15_000);

  it("清单原型默认完整范围，所选范围隔离输出并演示幂等重生成", async () => {
    const rows = [
      mediaImageRow("DEMO-EXPORT-001", "https://demo-store.example.test/demo/one.jpg"),
      mediaImageRow("DEMO-EXPORT-002", "https://demo-store.example.test/demo/two.jpg"),
    ];
    await renderEdmPage(true, true, rows);
    await openMediaDemo();
    fireEvent.click(screen.getByText("展开 EDM 导出与重启恢复原型（仅本地 mock）"));

    const fullScope = screen.getByRole("radio", { name: /全项目 SKU/ });
    const selectedScope = screen.getByRole("radio", { name: /当前选中 SKU/ });
    expect(fullScope.hasAttribute("checked") || (fullScope as HTMLInputElement).checked).toBe(true);
    expect(selectedScope.parentElement?.textContent).toContain("未来设想");
    expect(selectedScope.parentElement?.textContent).toContain("未确认");
    expect((selectedScope as HTMLInputElement).disabled).toBe(true);

    fireEvent.click(await screen.findByRole("checkbox", { name: "选择当前页全部行" }));
    expect((selectedScope as HTMLInputElement).disabled).toBe(false);
    fireEvent.click(selectedScope);
    fireEvent.click(screen.getByRole("button", { name: "预览未来所选 SKU 副本（未确认，2）" }));
    expect(screen.getByText(/未来设想（尚未确认）：仅包含当前选择的 2 个 SKU/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "确认模拟" }));
    expect(await screen.findByText(/未来设想预览了 2 个 SKU 的独立副本；不影响全项目清单，也没有写入文件/)).toBeTruthy();

    fireEvent.click(fullScope);
    fireEvent.click(screen.getByRole("button", { name: "生成完整清单（模拟）" }));
    fireEvent.click(screen.getByRole("button", { name: "确认模拟" }));
    expect(await screen.findByText(/全项目清单首次生成完成。演示没有写入文件/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "更新完整清单（模拟）" }));
    fireEvent.click(screen.getByRole("button", { name: "确认模拟" }));
    expect(await screen.findByText(/重复生成且内容未变化/)).toBeTruthy();
  }, 15_000);

  it.each([
    ["interrupted", "应用关闭时中断", "中断时状态未知", "尚未开始"],
    ["permission-stopped", "403 权限错误后停止", "WordPress 权限不足（403），批次已停止", "尚未开始"],
  ] as const)("重启恢复原型展示 %s 的逐 SKU 状态与项目归属", async (scenario, option, result, unstarted) => {
    await renderEdmPage(true);
    await openMediaDemo();
    fireEvent.click(screen.getByText("展开 EDM 导出与重启恢复原型（仅本地 mock）"));
    if (scenario !== "interrupted") {
      fireEvent.click(screen.getByRole("combobox", { name: "模拟恢复场景" }));
      fireEvent.click(await screen.findByRole("option", { name: option }));
    }
    fireEvent.click(screen.getByRole("button", { name: "模拟重启并恢复结果" }));

    const recovery = await screen.findByRole("region", { name: "重启恢复原型结果" });
    expect(within(recovery).getByText(/恢复归属项目：/)).toBeTruthy();
    expect(within(recovery).getByText(result)).toBeTruthy();
    expect(within(recovery).getAllByText(unstarted)).toHaveLength(2);
    expect(within(recovery).getByRole("list", { name: "恢复逐 SKU 结果示例" })).toBeTruthy();
  }, 15_000);

  it("切换项目后重置清单与恢复原型状态及所选 SKU", async () => {
    const rows = [mediaImageRow("DEMO-PROJECT-SWITCH-001", "https://demo-store.example.test/demo/one.jpg")];
    await renderEdmPage(true, true, rows);
    await openMediaDemo();
    fireEvent.click(screen.getByText("展开 EDM 导出与重启恢复原型（仅本地 mock）"));
    fireEvent.click(screen.getByRole("button", { name: "生成完整清单（模拟）" }));
    fireEvent.click(screen.getByRole("button", { name: "确认模拟" }));
    expect(await screen.findByText(/全项目清单首次生成完成/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "模拟重启并恢复结果" }));
    expect(await screen.findByRole("region", { name: "重启恢复原型结果" })).toBeTruthy();
    fireEvent.click(await screen.findByRole("checkbox", { name: "选择当前页全部行" }));
    fireEvent.click(screen.getByRole("radio", { name: /当前选中 SKU/ }));

    fireEvent.click(screen.getByRole("button", { name: "切换项目" }));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/p/other/edm"));
    fireEvent.click(await screen.findByText("展开 EDM 导出与重启恢复原型（仅本地 mock）"));

    const fullScope = screen.getByRole("radio", { name: /全项目 SKU/ });
    const selectedScope = screen.getByRole("radio", { name: /当前选中 SKU/ });
    expect((fullScope as HTMLInputElement).checked).toBe(true);
    expect((selectedScope as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByRole("button", { name: "生成完整清单（模拟）" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "重启恢复原型结果" })).toBeNull();
  }, 15_000);
});

describe("EdmPage 任务指令复制", () => {
  it.each([
    ["本期选品与出稿", "EDM 任务指令"],
    ["活动结果复核", "EDM 结果复核指令"],
  ])("从页头%s并覆盖项目发信和选品配置", async (action, label) => {
    const { mockApi } = await renderEdmPage(true);
    const copyText = vi.spyOn(mockApi.shell, "copyText");
    fireEvent.click(await screen.findByRole("button", { name: "复制指令" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: action }));
    await waitFor(() => expect(copyText).toHaveBeenCalledTimes(1));
    expect(copyText.mock.calls[0]?.[0]).toContain("siteindex-edm-plan");
    expect(copyText.mock.calls[0]?.[0]).toContain("项目路径：");
    expect(copyText.mock.calls[0]?.[0]).toContain("站点域名：demo-store.example.test");
    for (const field of ["site.json.edm", "platform", "max_products", "cooldown_days", "image_priority", "discount_tiers", "utm", "source", "medium", "campaign_template", "sender_name", "reply_to", "site.json.integrations.mailchimp.audience"]) {
      expect(copyText.mock.calls[0]?.[0]).toContain(field);
    }
    expect(await screen.findByText(label + "已复制。")).toBeTruthy();
  });

  it("剪贴板失败时显示错误且不声称已复制", async () => {
    const { mockApi } = await renderEdmPage(true);
    vi.spyOn(mockApi.shell, "copyText").mockRejectedValue(new Error("合成剪贴板故障"));
    fireEvent.click(await screen.findByRole("button", { name: "复制指令" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "活动结果复核" }));
    expect((await screen.findByRole("alert")).textContent).toContain("合成剪贴板故障");
  });
});

describe("EdmPage media preparation prototype", () => {
  it("仅跳过已有台账 URL，Feed JPG/PNG 直接记录，WebP 进入上传候选", async () => {
    const rows = [
      mediaImageRow("DEMO-LEDGER-001", "https://demo-store.example.test/demo/main.jpg", "https://images.example.test/demo/DEMO-LEDGER-001.jpg"),
      mediaImageRow("DEMO-FEED-JPG-001", "https://demo-store.example.test/demo/main.jpg"),
      mediaImageRow("DEMO-FEED-PNG-001", "https://demo-store.example.test/demo/main.png?variant=1"),
      mediaImageRow("DEMO-FEED-WEBP-001", "https://demo-store.example.test/demo/main.webp"),
    ];
    const { mockApi, setManualImage } = await renderEdmPage(true, true, rows);
    expect(await screen.findByRole("button", { name: "更多操作" })).toBeTruthy();
    expect(document.getElementById("si-edm-media-demo-panel")).toBeNull();
    expect("media" in mockApi).toBe(false);
    await openMediaDemo();
    expect(document.getElementById("si-edm-media-demo-panel")).toBeTruthy();
    expect(await screen.findByText("选择表格行后可预览逐 SKU 结果；该演示不调用 media.prepare、Job 或外部服务。")).toBeTruthy();
    fireEvent.click(await screen.findByRole("checkbox", { name: "选择当前页全部行" }));

    const button = (await screen.findAllByRole("button", { name: /模拟获取图片 URL/ }))[0]!;
    expect(button.hasAttribute("disabled")).toBe(false);
    fireEvent.click(button);

    expect(await screen.findByText("上传 1，记录 2，已有 URL 跳过 1")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "查看逐 SKU 明细" }));
    const results = screen.getByRole("list", { name: "模拟逐 SKU 结果" });
    expect(within(results).getByText("已上传（模拟）")).toBeTruthy();
    expect(within(results).getAllByText("原图 URL 已记录（模拟）")).toHaveLength(2);
    expect(within(results).getByText("已有 URL，已跳过（模拟）")).toBeTruthy();
    expect(setManualImage).not.toHaveBeenCalled();
  }, 15_000);

  it.each([
    ["WP_AUTH_FAILED", "401 认证失败并停批"],
    ["WP_FORBIDDEN", "403 权限不足并停批"],
  ] as const)("展示 %s 停批代码与未决行", async (errorCode, optionLabel) => {
    const rows = [
      mediaImageRow("DEMO-A-WEBP-001", "https://demo-store.example.test/demo/main.webp"),
      mediaImageRow("DEMO-B-LEDGER-001", "https://demo-store.example.test/demo/main.jpg", "https://images.example.test/demo/DEMO-B-LEDGER-001.jpg"),
      mediaImageRow("DEMO-C-FEED-PNG-001", "https://demo-store.example.test/demo/main.png"),
      mediaImageRow("DEMO-D-WEBP-001", "https://demo-store.example.test/demo/second.webp"),
    ];
    await renderEdmPage(true, true, rows);
    await openMediaDemo();
    fireEvent.click(await screen.findByRole("checkbox", { name: "选择当前页全部行" }));
    fireEvent.click(await screen.findByRole("combobox", { name: "模拟媒体准备结果" }));
    fireEvent.click(await screen.findByRole("option", { name: optionLabel }));
    fireEvent.click((await screen.findAllByRole("button", { name: /模拟获取图片 URL/ }))[0]!);

    expect(await screen.findByText(new RegExp(errorCode + ".*模拟批次提前停止.*尚未开始"))).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "查看逐 SKU 明细" }));
    const results = screen.getByRole("list", { name: "模拟逐 SKU 结果" });
    expect(within(results).getAllByText("尚未开始（模拟）")).toHaveLength(3);
    expect(within(results).queryByText("已有 URL，已跳过（模拟）")).toBeNull();
    expect(within(results).queryByText("原图 URL 已记录（模拟）")).toBeNull();
  }, 15_000);

  it.each([
    ["WP_AUTH_FAILED", "401 认证失败并停批"],
    ["WP_FORBIDDEN", "403 权限不足并停批"],
  ] as const)("%s 场景没有上传候选时不显示提前停批", async (_errorCode, optionLabel) => {
    const rows = [
      mediaImageRow("DEMO-A-LEDGER-001", "https://demo-store.example.test/demo/main.webp", "https://images.example.test/demo/DEMO-A-LEDGER-001.jpg"),
      mediaImageRow("DEMO-B-FEED-JPG-001", "https://demo-store.example.test/demo/main.jpg"),
      mediaImageRow("DEMO-C-FEED-PNG-001", "https://demo-store.example.test/demo/main.png"),
    ];
    await renderEdmPage(true, true, rows);
    await openMediaDemo();
    fireEvent.click(await screen.findByRole("checkbox", { name: "选择当前页全部行" }));
    fireEvent.click(await screen.findByRole("combobox", { name: "模拟媒体准备结果" }));
    fireEvent.click(await screen.findByRole("option", { name: optionLabel }));
    fireEvent.click((await screen.findAllByRole("button", { name: /模拟获取图片 URL/ }))[0]!);

    expect(await screen.findByText(/本批次没有触发权限失败/)).toBeTruthy();
    expect(screen.queryByText(/模拟批次提前停止/)).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "查看逐 SKU 明细" }));
    const results = screen.getByRole("list", { name: "模拟逐 SKU 结果" });
    expect(within(results).getByText("已有 URL，已跳过（模拟）")).toBeTruthy();
    expect(within(results).getAllByText("原图 URL 已记录（模拟）")).toHaveLength(2);
    expect(within(results).queryByText("尚未开始（模拟）")).toBeNull();
  }, 15_000);

  it("默认 mock 提供虚构 WebP Feed 图片作为上传候选", async () => {
    const mockApi = createMockApi();
    const page = await mockApi.edm.listImages("demo", { page: 1, pageSize: 50, filters: {} });
    expect(page.rows.some((row) => row.feed_image_url?.endsWith(".webp"))).toBe(true);
  });

  it("图片准备被版本门禁关闭时不渲染可执行按钮", async () => {
    await renderEdmPage(true, false, undefined, true, false, { pendingHandlers: ["media.prepare"] });
    await screen.findByRole("button", { name: "打开项目文件夹" });
    expect(screen.queryByText("展开 EDM 导出与重启恢复原型（仅本地 mock）")).toBeNull();
    expect(screen.queryByRole("button", { name: /模拟获取图片 URL|获取图片 URL/ })).toBeNull();
  });

  it("图片准备门禁解除且 IPC 可用时显示选择与执行操作", async () => {
    const rows = [mediaImageRow("DEMO-MEDIA-GATE-001", "https://demo-store.example.test/demo/main.webp")];
    await renderEdmPage(true, false, rows, true, false, { pendingHandlers: [] });

    expect(screen.queryByText("图片准备暂未开放", { selector: "strong" })).toBeNull();
    fireEvent.click(await screen.findByRole("checkbox", { name: "选择当前页全部行" }));
    expect(await screen.findByRole("button", { name: "上传图片到 WordPress（1）" })).toBeTruthy();
  });

  it.each(["not_configured", "unavailable"] as const)("WordPress 状态为 %s 时不展示上传入口，且按项目地址查询", async (state) => {
    const projectAddress = "http://127.0.0.1:4173";
    const { mediaPrepare, credentialStatus } = await renderEdmPage(true, false, [mediaImageRow("DEMO-WP-UNUSED-001", "https://demo-store.example.test/demo/main.webp")], true, false, { wordpressCredentialState: state, wordpressBaseUrl: projectAddress });
    await screen.findByRole("button", { name: "打开项目文件夹" });
    await waitFor(() => expect(credentialStatus).toHaveBeenCalledWith(projectAddress));
    expect(screen.queryByRole("button", { name: /上传图片到 WordPress/ })).toBeNull();
    expect(screen.queryByText(/WordPress.*未配置/)).toBeNull();
    expect(mediaPrepare).not.toHaveBeenCalled();
  });

  it("图片准备未启动错误可关闭，后续新错误仍会显示", async () => {
    const sku = "DEMO-NO-CREDENTIAL-001";
    const error = Object.assign(new Error("凭据不可用"), { code: "WP_NOT_CONFIGURED", detail: "applicationPassword=fixture-secret" });
    const { mediaPrepare } = await renderEdmPage(true, false, [mediaImageRow(sku, "https://demo-store.example.test/demo/main.webp")], true, false, { mediaPrepareError: error });
    fireEvent.click(await screen.findByRole("checkbox", { name: "选择当前页全部行" }));
    fireEvent.click(await screen.findByRole("button", { name: "上传图片到 WordPress（1）" }));

    expect(await screen.findByText("图片准备未启动", { selector: "strong" })).toBeTruthy();
    expect(await screen.findAllByText(/本机尚未配置 WordPress 凭据，任务未启动/)).toHaveLength(2);
    expect(screen.queryByText(/fixture-secret|applicationPassword/)).toBeNull();
    expect(mediaPrepare).toHaveBeenCalledWith({ project: "demo", skus: [sku] });
    const currentError = screen.getByText("图片准备未启动", { selector: "strong" }).closest(".si-notice") as HTMLElement;
    fireEvent.click(within(currentError).getByRole("button", { name: "关闭提示" }));
    expect(screen.queryByText("图片准备未启动", { selector: "strong" })).toBeNull();
    mediaPrepare.mockRejectedValueOnce(Object.assign(new Error("凭据状态已变化"), { code: "WP_NOT_CONFIGURED" }));
    fireEvent.click(await screen.findByRole("button", { name: "上传图片到 WordPress（1）" }));
    expect(await screen.findByText("图片准备未启动", { selector: "strong" })).toBeTruthy();
  });

  it("所选 SKU 上次结果未知时先要求核对，不直接重跑", async () => {
    const sku = "DEMO-UNKNOWN-RETRY-001";
    const history: RunLog[] = [{
      run_id: "demo-unknown-retry-run", job: "media", started_at: "2026-11-10T10:00:00.000Z", finished_at: "2026-11-10T10:01:00.000Z", status: "partial",
      media_requested_skus: [sku], media_batch_state: "outcome_unknown", media_results: [], media_unknown_skus: [sku], media_not_started_skus: [],
    }];
    const { mediaPrepare } = await renderEdmPage(true, false, [mediaImageRow(sku, "https://demo-store.example.test/demo/main.webp")], true, false, { history });
    fireEvent.click(await screen.findByRole("checkbox", { name: "选择当前页全部行" }));
    fireEvent.click(await screen.findByRole("button", { name: "上传图片到 WordPress（1）" }));

    const dialog = await screen.findByRole("dialog", { name: "请先核对图片处理结果" });
    expect(within(dialog).getByText(new RegExp(sku))).toBeTruthy();
    expect(within(dialog).getByText(/可能再次上传/)).toBeTruthy();
    expect(mediaPrepare).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "已核对，继续处理" }));
    await waitFor(() => expect(mediaPrepare).toHaveBeenCalledWith({ project: "demo", skus: [sku] }));
  });

  it("最近任务历史到达 100 条上限时也先提示核对范围", async () => {
    const sku = "DEMO-TRUNCATED-HISTORY-001";
    const startedAt = Date.parse("2026-11-10T00:00:00.000Z");
    const history: RunLog[] = Array.from({ length: 100 }, (_, index) => ({
      run_id: "demo-daily-history-" + index, job: "daily",
      started_at: new Date(startedAt + index * 60_000).toISOString(),
      finished_at: new Date(startedAt + index * 60_000 + 1_000).toISOString(), status: "ok",
    }));
    const { mediaPrepare } = await renderEdmPage(true, false, [mediaImageRow(sku, "https://demo-store.example.test/demo/main.webp")], true, false, { history });
    fireEvent.click(await screen.findByRole("checkbox", { name: "选择当前页全部行" }));
    fireEvent.click(await screen.findByRole("button", { name: "上传图片到 WordPress（1）" }));

    const dialog = await screen.findByRole("dialog", { name: "请先核对图片处理结果" });
    expect(within(dialog).getByText(/最近任务查询已达到 100 条上限/)).toBeTruthy();
    expect(mediaPrepare).not.toHaveBeenCalled();
  });

  it("真实模式在 Desktop 另存门禁仍关闭时不渲染可执行清单按钮", async () => {
    await renderEdmPage(true, false);

    await screen.findByRole("button", { name: "打开项目文件夹" });
    expect(screen.queryByRole("button", { name: "导出 SKU 清单" })).toBeNull();
  });

  it("另存就绪后显示安全文件名与统计，不展示旧 bridge 的项目相对路径", async () => {
    const result: EdmSkuIndexExportResult = {
      status: "updated", file_name: "sku-index.md", path: "_site-index/edm/sku-index.md", sku_count: 12, missing_image_count: 3,
    };
    const { exportIndex } = await renderEdmPage(true, false, undefined, false, false, { exportReady: true, exportResult: result });
    const button = await screen.findByRole("button", { name: "导出 SKU 清单" });
    fireEvent.click(button);

    await waitFor(() => expect(exportIndex).toHaveBeenCalledWith("demo"));
    const control = exportControlFor(button);
    expect(await within(control).findByText(/清单已更新（sku-index\.md）：12 个 SKU，待补图 3 个/)).toBeTruthy();
    expect(control.textContent).not.toContain("_site-index/edm/sku-index.md");
    expect(within(screen.getByLabelText("通知")).getByRole("status").textContent).toContain("sku-index.md");
  });

  it("A 项目另存成功时已切换到 B 不发全局 toast，返回 A 仍保留 A 的结果", async () => {
    const result: EdmSkuIndexExportResult = {
      status: "created", file_name: "sku-index-A.md", sku_count: 5, missing_image_count: 1,
    };
    const projectBResult: EdmSkuIndexExportResult = {
      status: "updated", file_name: "sku-index-B.md", sku_count: 8, missing_image_count: 2,
    };
    const { exportIndex, resolveExport } = await renderEdmPage(true, false, undefined, false, false, {
      exportReady: true, deferredExport: true,
    });
    fireEvent.click(await screen.findByRole("button", { name: "导出 SKU 清单" }));
    await waitFor(() => expect(exportIndex).toHaveBeenCalledWith("demo"));

    fireEvent.click(screen.getByRole("button", { name: "切换项目" }));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/p/other/edm"));
    const projectBButton = await screen.findByRole("button", { name: /导出 SKU 清单|正在准备 SKU 清单/ });
    const toastRegion = screen.getByLabelText("通知");
    await act(async () => {
      resolveExport(result);
      await Promise.resolve();
    });

    await waitFor(() => expect(projectBButton.hasAttribute("disabled")).toBe(false));
    expect(within(toastRegion).queryByRole("status")).toBeNull();
    expect(within(toastRegion).queryByRole("alert")).toBeNull();
    expect(exportControlFor(projectBButton).textContent).not.toContain("sku-index-A.md");
    expect(window.localStorage.getItem("siteindex:edm-export-attempt:demo")).toBeNull();

    fireEvent.click(projectBButton);
    await waitFor(() => expect(exportIndex).toHaveBeenNthCalledWith(2, "other"));
    fireEvent.click(screen.getByRole("button", { name: "返回 EDM" }));
    const projectAButton = await screen.findByRole("button", { name: /导出 SKU 清单|正在准备 SKU 清单/ });
    await waitFor(() => {
      const projectAControl = exportControlFor(projectAButton);
      expect(projectAControl.textContent).toContain("sku-index-A.md");
      expect(projectAControl.textContent).toContain("5 个 SKU");
      expect(projectAControl.textContent).toContain("待补图 1 个");
    });

    await act(async () => {
      resolveExport(projectBResult, 1);
      await Promise.resolve();
    });
    expect(within(toastRegion).queryByRole("status")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "切换项目" }));
    const completedProjectBButton = await screen.findByRole("button", { name: "导出 SKU 清单" });
    await waitFor(() => expect(exportControlFor(completedProjectBButton).textContent).toContain("sku-index-B.md"));
    expect(exportControlFor(completedProjectBButton).textContent).toContain("8 个 SKU");

    fireEvent.click(screen.getByRole("button", { name: "返回 EDM" }));
    const returnedProjectAButton = await screen.findByRole("button", { name: "导出 SKU 清单" });
    await waitFor(() => expect(exportControlFor(returnedProjectAButton).textContent).toContain("sku-index-A.md"));
  });

  it("A 项目请求在页面切到 B 库存后完成，不在 B 页面显示全局 toast", async () => {
    const result: EdmSkuIndexExportResult = {
      status: "created", file_name: "sku-index-A.md", sku_count: 5, missing_image_count: 1,
    };
    const { exportIndex, resolveExport } = await renderEdmPage(true, false, undefined, false, false, {
      exportReady: true, deferredExport: true,
    });
    fireEvent.click(await screen.findByRole("button", { name: "导出 SKU 清单" }));
    await waitFor(() => expect(exportIndex).toHaveBeenCalledWith("demo"));

    fireEvent.click(screen.getByRole("button", { name: "切换到 B 库存" }));
    expect(await screen.findByText("B 库存页面")).toBeTruthy();
    const toastRegion = screen.getByLabelText("通知");
    await act(async () => {
      resolveExport(result);
      await Promise.resolve();
    });

    expect(screen.getByText("B 库存页面")).toBeTruthy();
    expect(within(toastRegion).queryByRole("status")).toBeNull();
    expect(within(toastRegion).queryByRole("alert")).toBeNull();
    expect(window.localStorage.getItem("siteindex:edm-export-attempt:demo")).toBeNull();
  });

  it("A 项目另存结果未知时切换到 B 不提示串扰，返回 A 仍保留防重门闩", async () => {
    const unknownError = Object.assign(new Error("保存确认超时"), { code: "EDM_EXPORT_OUTCOME_UNKNOWN" });
    const { exportIndex, rejectExport } = await renderEdmPage(true, false, undefined, false, false, {
      exportReady: true, deferredExport: true,
    });
    fireEvent.click(await screen.findByRole("button", { name: "导出 SKU 清单" }));
    await waitFor(() => expect(exportIndex).toHaveBeenCalledWith("demo"));

    fireEvent.click(screen.getByRole("button", { name: "切换项目" }));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/p/other/edm"));
    const projectBButton = await screen.findByRole("button", { name: /导出 SKU 清单|正在准备 SKU 清单/ });
    const toastRegion = screen.getByLabelText("通知");
    await act(async () => {
      rejectExport(unknownError);
      await Promise.resolve();
    });

    await waitFor(() => expect(JSON.parse(window.localStorage.getItem("siteindex:edm-export-attempt:demo") ?? "{}").state).toBe("unknown"));
    await waitFor(() => expect(projectBButton.hasAttribute("disabled")).toBe(false));
    expect(exportControlFor(projectBButton).textContent).not.toContain("保存结果尚未确认");
    expect(within(toastRegion).queryByRole("status")).toBeNull();
    expect(within(toastRegion).queryByRole("alert")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "返回 EDM" }));
    const projectAButton = await screen.findByRole("button", { name: "导出 SKU 清单" });
    expect(projectAButton.hasAttribute("disabled")).toBe(true);
    expect(exportControlFor(projectAButton).textContent).toContain("清单可能已写入您选择的位置");
    expect(within(toastRegion).queryByRole("status")).toBeNull();
    expect(within(toastRegion).queryByRole("alert")).toBeNull();
    expect(exportIndex).toHaveBeenCalledTimes(1);
  });

  it("旧 bridge 仅返回 path 时仍显示统计但不展示固定相对路径", async () => {
    const result: EdmSkuIndexExportResult = {
      status: "created", path: "index/edm/sku-index.md", sku_count: 4, missing_image_count: 1,
    };
    const { exportIndex } = await renderEdmPage(true, false, undefined, false, false, { exportReady: true, exportResult: result });
    const button = await screen.findByRole("button", { name: "导出 SKU 清单" });
    fireEvent.click(button);

    const control = exportControlFor(button);
    expect(await within(control).findByText(/清单已保存：4 个 SKU，待补图 1 个/)).toBeTruthy();
    expect(control.textContent).not.toContain("index/edm/sku-index.md");
  });

  it("项目内目标冲突明确说明未覆盖，并可在项目内改用新文件名", async () => {
    const conflict = Object.assign(new Error("目标文件已存在。"), {
      code: "EDM_INDEX_CONFLICT",
      detail: "EDM_INDEX_PROJECT_FILE_EXISTS",
    });
    const { exportIndex } = await renderEdmPage(true, false, undefined, false, false, {
      exportReady: true,
      exportError: conflict,
    });
    const button = await screen.findByRole("button", { name: "导出 SKU 清单" });
    fireEvent.click(button);

    const message = "项目目录中的目标文件已存在，原文件未覆盖。可以在项目目录内改用新文件名后重试。";
    expect(await within(exportControlFor(button)).findByText(message)).toBeTruthy();
    expect((await within(screen.getByLabelText("通知")).findByRole("alert")).textContent).toContain(message);
    expect(exportIndex).toHaveBeenCalledWith("demo");
  });

  it("项目外同名不同内容时说明原文件未覆盖并要求另选文件名", async () => {
    const safeReplaceUnavailable = Object.assign(new Error("目标文件已存在且无法安全覆盖。"), {
      code: "WRITE_FAILED",
      detail: "EDM_INDEX_SAFE_REPLACE_UNAVAILABLE",
    });
    const { exportIndex } = await renderEdmPage(true, false, undefined, false, false, {
      exportReady: true,
      exportError: safeReplaceUnavailable,
    });
    const button = await screen.findByRole("button", { name: "导出 SKU 清单" });
    fireEvent.click(button);

    const message = "目标位置已有不同内容的同名文件，原文件未覆盖。请另选文件名后重试。";
    expect(await within(exportControlFor(button)).findByText(message)).toBeTruthy();
    expect((await within(screen.getByLabelText("通知")).findByRole("alert")).textContent).toContain(message);
    expect(exportIndex).toHaveBeenCalledWith("demo");
  });

  it("用户取消另存时清除进行状态和门闩，不显示成功或错误 toast", async () => {
    const result: EdmSkuIndexExportResult = { status: "cancelled", sku_count: 12, missing_image_count: 3 };
    const { exportIndex } = await renderEdmPage(true, false, undefined, false, false, { exportReady: true, exportResult: result });
    const button = await screen.findByRole("button", { name: "导出 SKU 清单" });
    const toastRegion = screen.getByLabelText("通知");
    fireEvent.click(button);

    await waitFor(() => expect(exportIndex).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(window.localStorage.getItem("siteindex:edm-export-attempt:demo")).toBeNull());
    expect(button.hasAttribute("disabled")).toBe(false);
    expect(button.textContent).toBe("导出 SKU 清单");
    expect(within(toastRegion).queryByRole("status")).toBeNull();
    expect(within(toastRegion).queryByRole("alert")).toBeNull();
    expect(exportControlFor(button).textContent).not.toContain("清单已");

    fireEvent.click(button);
    await waitFor(() => expect(exportIndex).toHaveBeenCalledTimes(2));
  });

  it("取消已确认但本机未能清除门闩时只提示本地状态，并在重进页面后继续说明暂停原因", async () => {
    const markerKey = "siteindex:edm-export-attempt:demo";
    const originalRemoveItem = window.localStorage.removeItem.bind(window.localStorage);
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation((key) => {
      if (key === markerKey) throw new Error("local storage remove unavailable");
      originalRemoveItem(key);
    });
    const result: EdmSkuIndexExportResult = { status: "cancelled", sku_count: 12, missing_image_count: 3 };
    const { exportIndex } = await renderEdmPage(true, false, undefined, false, false, { exportReady: true, exportResult: result });
    const button = await screen.findByRole("button", { name: "导出 SKU 清单" });
    const toastRegion = screen.getByLabelText("通知");
    fireEvent.click(button);

    const control = exportControlFor(button);
    expect(await within(control).findByText(/保存对话框已取消，但本机未能清除这次另存状态/)).toBeTruthy();
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(true));
    expect(JSON.parse(window.localStorage.getItem(markerKey) ?? "{}").state).toBe("pending");
    expect(within(toastRegion).queryByRole("status")).toBeNull();
    expect(within(toastRegion).queryByRole("alert")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "离开 EDM" }));
    fireEvent.click(await screen.findByRole("button", { name: "返回 EDM" }));
    const reopenedButton = await screen.findByRole("button", { name: "导出 SKU 清单" });
    expect(reopenedButton.hasAttribute("disabled")).toBe(true);
    expect(await within(exportControlFor(reopenedButton)).findByText(/本机仍保留未清除的另存状态/)).toBeTruthy();
    expect(exportControlFor(reopenedButton).textContent).not.toContain("可能已写入");
    expect(within(toastRegion).queryByRole("status")).toBeNull();
    expect(within(toastRegion).queryByRole("alert")).toBeNull();
    expect(exportIndex).toHaveBeenCalledTimes(1);
  });

  it("unchanged 显示已是最新并给出文件名与统计", async () => {
    const result: EdmSkuIndexExportResult = {
      status: "unchanged", file_name: "sku-index.md", sku_count: 12, missing_image_count: 3,
    };
    await renderEdmPage(true, false, undefined, false, false, { exportReady: true, exportResult: result });
    fireEvent.click(await screen.findByRole("button", { name: "导出 SKU 清单" }));

    const toastRegion = screen.getByLabelText("通知");
    await waitFor(() => expect(toastRegion.querySelector(".si-toast-info")?.textContent).toContain("清单已是最新（sku-index.md）：12 个 SKU，待补图 3 个"));
  });

  it("另存结果未知时提示所选位置可能已写入并保持重试禁用", async () => {
    const unknownError = Object.assign(new Error("写入确认超时"), { code: "EDM_EXPORT_OUTCOME_UNKNOWN" });
    const { exportIndex } = await renderEdmPage(true, false, undefined, false, false, { exportReady: true, exportError: unknownError });
    const button = await screen.findByRole("button", { name: "导出 SKU 清单" });
    fireEvent.click(button);

    const control = exportControlFor(button);
    expect(await within(control).findByText(/保存结果尚未确认；清单可能已写入您选择的位置/)).toBeTruthy();
    expect(within(control).getByText(/此页面不会盲目重试/)).toBeTruthy();
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(true));
    fireEvent.click(button);
    expect(exportIndex).toHaveBeenCalledTimes(1);
  });

  it("Desktop 尚未实现另存时显示明确原因并允许重试", async () => {
    const notImplemented = Object.assign(new Error("当前版本尚未接入 EDM SKU 清单生成。"), {
      code: "NOT_IMPLEMENTED",
      detail: "Core edm.exportIndex 尚未就绪。",
    });
    const { exportIndex } = await renderEdmPage(true, false, undefined, false, false, {
      exportReady: true,
      exportError: notImplemented,
    });
    const button = await screen.findByRole("button", { name: "导出 SKU 清单" });
    fireEvent.click(button);

    expect(await within(exportControlFor(button)).findByText(notImplemented.message)).toBeTruthy();
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
    fireEvent.click(button);
    await waitFor(() => expect(exportIndex).toHaveBeenCalledTimes(2));
  });

  it("本机已有结果未知标记时跨页面进入仍禁用另存", async () => {
    window.localStorage.setItem("siteindex:edm-export-attempt:demo", "unknown");
    const { exportIndex } = await renderEdmPage(true, false, undefined, false, false, { exportReady: true });
    const button = await screen.findByRole("button", { name: "导出 SKU 清单" });

    expect(button.hasAttribute("disabled")).toBe(true);
    expect(await screen.findByText(/本机仍保留未清除的另存状态/)).toBeTruthy();
    fireEvent.click(button);
    expect(exportIndex).not.toHaveBeenCalled();
    window.localStorage.setItem("siteindex:edm-export-attempt:other", "unknown");
    fireEvent.click(screen.getByRole("button", { name: "已核对位置，恢复导出" }));
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
    expect(window.localStorage.getItem("siteindex:edm-export-attempt:demo")).toBeNull();
    expect(window.localStorage.getItem("siteindex:edm-export-attempt:other")).toBe("unknown");
    expect(exportIndex).not.toHaveBeenCalled();
  });

  it("无法持久化另存门闩时不调用 IPC，并提供本机恢复路径", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("storage unavailable"); });
    const { exportIndex } = await renderEdmPage(true, false, undefined, false, false, { exportReady: true });
    fireEvent.click(await screen.findByRole("button", { name: "导出 SKU 清单" }));

    expect(await screen.findAllByText(/请求尚未发送，操作已暂停/)).not.toHaveLength(0);
    expect(screen.getByRole("button", { name: "导出 SKU 清单" }).hasAttribute("disabled")).toBe(true);
    expect(exportIndex).not.toHaveBeenCalled();
  });

  it("清单目标冲突时明确说明没有覆盖已有文件", async () => {
    const conflictError = Object.assign(new Error("目标内容冲突"), { code: "EDM_INDEX_CONFLICT" });
    const { exportIndex } = await renderEdmPage(true, false, undefined, false, false, { exportReady: true, exportError: conflictError });
    const button = await screen.findByRole("button", { name: "导出 SKU 清单" });
    fireEvent.click(button);

    const control = exportControlFor(button);
    expect(await within(control).findByText(/项目目录中的目标文件已存在，原文件未覆盖。可以在项目目录内改用新文件名后重试/)).toBeTruthy();
    expect(exportIndex).toHaveBeenCalledWith("demo");
  });

  it("进入 EDM 页后恢复最新媒体历史；旧字段缺失时不推断未开始", async () => {
    const legacyRun: RunLog = {
      run_id: "old-media-run", job: "media", started_at: "2026-11-10T10:00:00.000Z", finished_at: "2026-11-10T10:01:00.000Z", status: "partial",
      media_error_code: "WP_AUTH_FAILED",
    };
    const { mockApi } = await renderEdmPage(true, false, undefined, false, false, { history: [legacyRun] });

    await openMediaHistory();
    expect(await screen.findByText(/旧版任务记录没有逐 SKU 恢复字段/)).toBeTruthy();
    expect(screen.getByText(/WordPress 认证失败（401），媒体批次已停止/)).toBeTruthy();
    expect(screen.queryByRole("list", { name: "最近任务逐 SKU 恢复结果" })).toBeNull();
    expect(mockApi.jobs.history).toHaveBeenCalledWith("demo", 100);
    expect(screen.queryByText("已确认未开始")).toBeNull();
    expect(screen.getByText(/最近 100 条任务记录（包含所有任务类型）/)).toBeTruthy();
  });

  it("按恢复契约显示结果未知、已确认未开始与认证停批码", async () => {
    const interruptedRun: RunLog = {
      run_id: "media-403-run", job: "media", started_at: "2026-11-10T10:00:00.000Z", finished_at: "2026-11-10T10:01:00.000Z", status: "partial",
      media_requested_skus: ["DEMO-RECOVER-001", "DEMO-RECOVER-002", "DEMO-RECOVER-003"],
      media_batch_state: "outcome_unknown",
      media_results: [{ sku: "DEMO-RECOVER-001", status: "failed", reason: "虚构 403 错误" }],
      media_unknown_skus: ["DEMO-RECOVER-002"],
      media_not_started_skus: ["DEMO-RECOVER-003"],
      media_error_code: "WP_FORBIDDEN",
    };
    await renderEdmPage(true, false, undefined, false, false, { history: [interruptedRun] });

    await openMediaHistory();
    expect(await screen.findByText(/WordPress 权限不足（403），媒体批次已停止/)).toBeTruthy();
    const results = await screen.findByRole("list", { name: "最近任务逐 SKU 恢复结果" });
    expect(within(results).getByText("结果未知")).toBeTruthy();
    expect(within(results).getByText("已确认未开始")).toBeTruthy();
    expect(within(results).getByText("失败")).toBeTruthy();
  });

  it("媒体任务启动失败不会遮住最近已持久化的媒体历史", async () => {
    const historicalRun: RunLog = {
      run_id: "persisted-media-run", job: "media", started_at: new Date(Date.now() - 60_000).toISOString(),
      finished_at: new Date(Date.now() - 59_000).toISOString(), status: "ok",
      media_requested_skus: ["DEMO-PERSISTED-HISTORY-001"], media_batch_state: "complete",
      media_results: [{ sku: "DEMO-PERSISTED-HISTORY-001", status: "recorded" }], media_unknown_skus: [], media_not_started_skus: [],
    };
    const rows = [mediaImageRow("DEMO-START-FAIL-001", "https://demo-store.example.test/demo/item.webp")];
    await renderEdmPage(true, false, rows, true, false, { history: [historicalRun], mediaPrepareError: new Error("虚构 IPC 启动失败") });
    fireEvent.click(await screen.findByRole("checkbox", { name: "选择当前页全部行" }));
    fireEvent.click(await screen.findByRole("button", { name: "上传图片到 WordPress（1）" }));

    await openMediaHistory();
    expect(await screen.findByRole("list", { name: "最近任务逐 SKU 恢复结果" })).toBeTruthy();
    expect(screen.getByText("DEMO-PERSISTED-HISTORY-001")).toBeTruthy();
    expect(screen.getByText("虚构 IPC 启动失败")).toBeTruthy();
    fireEvent.click(within(screen.getByRole("dialog", { name: "最近图片任务结果" })).getByRole("button", { name: "关闭抽屉" }));
    expect(screen.getByRole("button", { name: "关闭提示" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "关闭提示" }));
    expect(screen.queryByText("最近一次图片任务启动失败")).toBeNull();
    await openMediaHistory();
    expect(await screen.findByRole("list", { name: "最近任务逐 SKU 恢复结果" })).toBeTruthy();
    expect(screen.getByText("DEMO-PERSISTED-HISTORY-001")).toBeTruthy();

    cleanup();
    resetEdmMediaJobMonitorForTest();
    const staleCredentialError = "本机尚未配置 WordPress 凭据，任务未启动。请在软件设置的 WordPress 凭据区配置后重试。";
    const activation = edmMediaJobMonitor.begin("demo", "演示项目", ["DEMO-START-FAIL-001"]);
    act(() => edmMediaJobMonitor.fail(activation, staleCredentialError));
    await renderEdmPage(true, false, rows, false, false, { history: [historicalRun] });
    expect(screen.queryByText(staleCredentialError)).toBeNull();
    expect(screen.queryByText("最近一次图片任务启动失败")).toBeNull();
    await openMediaHistory();
    expect(await screen.findByRole("list", { name: "最近任务逐 SKU 恢复结果" })).toBeTruthy();
    expect(screen.getByText("DEMO-PERSISTED-HISTORY-001")).toBeTruthy();
  });

  it("切换项目后只恢复新项目自己的媒体历史", async () => {
    const demoRun: RunLog = {
      run_id: "demo-private-media-run", job: "media", started_at: "2026-11-10T10:00:00.000Z", finished_at: "2026-11-10T10:01:00.000Z", status: "failed",
      media_requested_skus: ["DEMO-ONLY-001"], media_batch_state: "complete",
      media_results: [{ sku: "DEMO-ONLY-001", status: "uploaded" }], media_unknown_skus: [], media_not_started_skus: [],
    };
    const { mockApi } = await renderEdmPage(true, false, undefined, false, false, { historyByProject: { demo: [demoRun], other: [] } });
    await openMediaHistory();
    expect(await screen.findByText("DEMO-ONLY-001")).toBeTruthy();
    fireEvent.click(within(screen.getByRole("dialog", { name: "最近图片任务结果" })).getByRole("button", { name: "关闭抽屉" }));

    fireEvent.click(screen.getByRole("button", { name: "切换项目" }));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/p/other/edm"));

    await waitFor(() => expect(mockApi.jobs.history).toHaveBeenCalledWith("other", 100));
    expect(screen.queryByText("DEMO-ONLY-001")).toBeNull();
    expect(screen.queryByRole("region", { name: "最近一次图片处理恢复结果" })).toBeNull();
  });

  it("Core 与 Desktop handler 就绪后调用真实 IPC、展示逐 SKU 结果并刷新 EDM 缓存", async () => {
    const rows = [
      mediaImageRow("DEMO-REAL-JPG-001", "https://demo-store.example.test/demo/main.jpg"),
      mediaImageRow("DEMO-REAL-WEBP-001", "https://demo-store.example.test/demo/main.webp"),
      mediaImageRow("DEMO-REAL-WEBP-002", "https://demo-store.example.test/demo/second.webp"),
    ];
    const { mediaPrepare, invalidateQueries, emitMediaProgress, emitMediaFinished } = await renderEdmPage(true, false, rows, true);
    fireEvent.click(await screen.findByRole("checkbox", { name: "选择当前页全部行" }));
    const button = await screen.findByRole("button", { name: "上传图片到 WordPress（3）" });
    fireEvent.click(button);

    await waitFor(() => expect(mediaPrepare).toHaveBeenCalledWith({ project: "demo", skus: ["DEMO-REAL-JPG-001", "DEMO-REAL-WEBP-001", "DEMO-REAL-WEBP-002"] }));
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(true));
    emitMediaProgress({ runId: "demo-media-run", projectPath: "C:/fake/demo", job: "media", pct: 40, level: "info", message: "正在处理虚构 SKU", at: "2026-11-11T00:00:00.000Z" });
    expect(await screen.findByText(/已完成 40%.*正在处理虚构 SKU/)).toBeTruthy();
    emitMediaFinished({
      runId: "demo-media-run", job: "media", status: "partial", exitCode: 1, summary: "有 1 个 SKU 处理失败",
      media_error_code: "WP_AUTH_FAILED",
      media_requested_skus: ["DEMO-REAL-JPG-001", "DEMO-REAL-WEBP-001", "DEMO-REAL-WEBP-002"],
      media_batch_state: "interrupted",
      media_results: [{ sku: "DEMO-REAL-JPG-001", status: "recorded" }, { sku: "DEMO-REAL-WEBP-001", status: "failed", reason: "虚构测试错误" }],
      media_unknown_skus: [],
      media_not_started_skus: ["DEMO-REAL-WEBP-002"],
    });

    fireEvent.click(await screen.findByRole("button", { name: "查看逐 SKU 明细" }));
    const results = await screen.findByRole("list", { name: "图片准备逐 SKU 结果" });
    expect(within(results).getByText("原图 URL 已记录")).toBeTruthy();
    expect(within(results).getByText("失败")).toBeTruthy();
    expect(within(results).getByText("已确认未开始")).toBeTruthy();
    expect(await screen.findAllByText(/WordPress 认证失败（401），媒体批次已停止/)).toHaveLength(2);
    await waitFor(() => {
      expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["edm", "images", "demo"] });
      expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["edm", "summary", "demo"] });
    });
  }, 15_000);

  it("finished 事件先于 prepare 返回时缓存结果，避免任务永远停在处理中", async () => {
    const rows = [mediaImageRow("DEMO-RACE-001", "https://demo-store.example.test/demo/main.webp")];
    const { mediaPrepare, resolveMediaPrepare, emitMediaFinished } = await renderEdmPage(true, false, rows, true, true);
    fireEvent.click(await screen.findByRole("checkbox", { name: "选择当前页全部行" }));
    fireEvent.click(await screen.findByRole("button", { name: "上传图片到 WordPress（1）" }));
    await waitFor(() => expect(mediaPrepare).toHaveBeenCalled());

    emitMediaFinished({
      runId: "demo-media-run", job: "media", status: "ok", exitCode: 0, summary: "图片准备完成",
      media_requested_skus: ["DEMO-RACE-001"],
      media_batch_state: "complete",
      media_results: [{ sku: "DEMO-RACE-001", status: "uploaded" }],
      media_unknown_skus: [],
      media_not_started_skus: [],
    });
    resolveMediaPrepare();

    fireEvent.click(await screen.findByRole("button", { name: "查看逐 SKU 明细" }));
    const results = await screen.findByRole("list", { name: "图片准备逐 SKU 结果" });
    expect(within(results).getByText("已上传")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "关闭抽屉" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "上传图片到 WordPress（1）" }).hasAttribute("disabled")).toBe(false));
  }, 15_000);

  it("切换项目后旧任务结果不显示在新项目，也只刷新原项目缓存", async () => {
    const rows = [mediaImageRow("DEMO-OLD-PROJECT-001", "https://demo-store.example.test/demo/main.webp")];
    const { mediaPrepare, invalidateQueries, emitMediaFinished } = await renderEdmPage(true, false, rows, true);
    fireEvent.click(await screen.findByRole("checkbox", { name: "选择当前页全部行" }));
    fireEvent.click(await screen.findByRole("button", { name: "上传图片到 WordPress（1）" }));
    await waitFor(() => expect(mediaPrepare).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "切换项目" }));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/p/other/edm"));

    emitMediaFinished({
      runId: "demo-media-run", job: "media", status: "ok", exitCode: 0, summary: "图片准备完成",
      media_requested_skus: ["DEMO-OLD-PROJECT-001"],
      media_batch_state: "complete",
      media_results: [{ sku: "DEMO-OLD-PROJECT-001", status: "uploaded" }],
      media_unknown_skus: [],
      media_not_started_skus: [],
    });

    await waitFor(() => expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["edm", "images", "demo"] }));
    expect(invalidateQueries).not.toHaveBeenCalledWith({ queryKey: ["edm", "images", "other"] });
    expect(screen.queryByRole("list", { name: "图片准备逐 SKU 结果" })).toBeNull();
    expect(screen.queryByText("DEMO-OLD-PROJECT-001")).toBeNull();
  }, 15_000);

  it("离开 EDM 后保留进度、完成通知与原项目缓存刷新，并在返回后恢复逐 SKU 结果", async () => {
    const rows = [
      mediaImageRow("DEMO-BACKGROUND-001", "https://demo-store.example.test/demo/first.webp"),
      mediaImageRow("DEMO-BACKGROUND-002", "https://demo-store.example.test/demo/second.webp"),
    ];
    const { mediaPrepare, invalidateQueries, emitMediaProgress, emitMediaFinished, activeSubscriptions } = await renderEdmPage(true, false, rows, true);
    fireEvent.click(await screen.findByRole("checkbox", { name: "选择当前页全部行" }));
    fireEvent.click(await screen.findByRole("button", { name: "上传图片到 WordPress（2）" }));
    await waitFor(() => expect(mediaPrepare).toHaveBeenCalledWith({ project: "demo", skus: ["DEMO-BACKGROUND-001", "DEMO-BACKGROUND-002"] }));
    expect(activeSubscriptions()).toEqual({ progress: 1, finished: 1 });

    fireEvent.click(screen.getByRole("button", { name: "离开 EDM" }));
    expect(await screen.findByText("运行页面")).toBeTruthy();
    emitMediaProgress({ runId: "demo-media-run", projectPath: "C:/fake/demo", job: "media", pct: 70, level: "info", message: "正在处理虚构 SKU", at: "2026-11-11T00:00:00.000Z" });
    expect(await screen.findByText(/图片处理进度（.*）：正在处理虚构 SKU/)).toBeTruthy();
    emitMediaFinished({
      runId: "demo-media-run", job: "media", status: "partial", exitCode: 1, summary: "有 1 个 SKU 处理失败",
      media_requested_skus: ["DEMO-BACKGROUND-001", "DEMO-BACKGROUND-002"],
      media_batch_state: "complete",
      media_results: [
        { sku: "DEMO-BACKGROUND-001", status: "uploaded" },
        { sku: "DEMO-BACKGROUND-002", status: "failed", reason: "虚构测试错误" },
      ],
      media_unknown_skus: [],
      media_not_started_skus: [],
    });

    expect(await screen.findByText(/图片 URL 已部分处理，请检查逐 SKU 结果。/)).toBeTruthy();
    await waitFor(() => {
      expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["edm", "images", "demo"] });
      expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["edm", "summary", "demo"] });
      expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["job-history", "demo"] });
    });
    expect(activeSubscriptions()).toEqual({ progress: 0, finished: 0 });

    fireEvent.click(screen.getByRole("button", { name: "返回 EDM" }));
    fireEvent.click(await screen.findByRole("button", { name: "查看逐 SKU 明细" }));
    const results = await screen.findByRole("list", { name: "图片准备逐 SKU 结果" });
    expect(within(results).getByText("DEMO-BACKGROUND-001")).toBeTruthy();
    expect(within(results).getByText("已上传")).toBeTruthy();
    expect(within(results).getByText("DEMO-BACKGROUND-002")).toBeTruthy();
    expect(within(results).getByText("虚构测试错误")).toBeTruthy();
    expect(activeSubscriptions()).toEqual({ progress: 1, finished: 1 });
  }, 15_000);

  it("较早启动的摘要和图片请求在媒体完成后返回旧快照时仍刷新，并隔离其他项目", async () => {
    const sku = "DEMO-RETURN-001";
    const rows = [mediaImageRow(sku, null)];
    const historyByProject: Record<string, RunLog[]> = { demo: [] };
    let resolveOlderSummary: ((value: Awaited<ReturnType<SiteIndexApi["edm"]["summary"]>>) => void) | undefined;
    let resolveOlderImages: ((value: Awaited<ReturnType<SiteIndexApi["edm"]["listImages"]>>) => void) | undefined;
    let summaryCall = 0;
    let imageCall = 0;
    const summaryImplementation: SiteIndexApi["edm"]["summary"] = async () => {
      summaryCall += 1;
      if (summaryCall === 1) return new Promise((resolve) => { resolveOlderSummary = resolve; });
      return { total: 1, feed: 0, manual: 1, none: 0 };
    };
    const listImagesImplementation: SiteIndexApi["edm"]["listImages"] = async () => {
      imageCall += 1;
      if (imageCall === 1) return new Promise((resolve) => { resolveOlderImages = resolve; });
      return { rows, total: rows.length };
    };
    const { mockApi, queryClient, summary, listImages, invalidateQueries } = await renderEdmPage(true, false, rows, false, false, {
      historyByProject,
      queryStaleTime: 30_000,
      summaryImplementation,
      listImagesImplementation,
    });
    await waitFor(() => {
      expect(summary).toHaveBeenCalledTimes(1);
      expect(listImages).toHaveBeenCalledTimes(1);
      expect(resolveOlderSummary).toBeTypeOf("function");
      expect(resolveOlderImages).toBeTypeOf("function");
    });

    fireEvent.click(screen.getByRole("button", { name: "离开 EDM" }));
    expect(await screen.findByText("运行页面")).toBeTruthy();
    const finishedAtMs = Date.now() + 200;
    const finishedAt = new Date(finishedAtMs).toISOString();
    historyByProject.demo = [{
      run_id: "demo-persisted-media-run", job: "media", started_at: new Date(Date.now() - 1_000).toISOString(),
      finished_at: finishedAt, status: "partial",
      media_requested_skus: [sku, "DEMO-RETURN-002", "DEMO-RETURN-003"],
      media_batch_state: "outcome_unknown",
      media_results: [{ sku, status: "recorded" }],
      media_unknown_skus: ["DEMO-RETURN-002"],
      media_not_started_skus: ["DEMO-RETURN-003"],
    }];
    rows.splice(0, rows.length, {
      ...mediaImageRow(sku, null, "https://demo.example.test/images/refreshed.png"),
      title: "虚构更新后的商品",
    });
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, finishedAtMs - Date.now() + 20)));
    await act(async () => {
      resolveOlderSummary?.({ total: 1, feed: 0, manual: 0, none: 1 });
      resolveOlderImages?.({ rows: [mediaImageRow(sku, null)], total: 1 });
    });
    await waitFor(() => {
      const summaryState = queryClient.getQueryCache().findAll({ queryKey: ["edm", "summary", "demo"] })[0]?.state;
      const imageState = queryClient.getQueryCache().findAll({ queryKey: ["edm", "images", "demo"] })[0]?.state;
      expect(summaryState?.fetchStatus).toBe("idle");
      expect(summaryState?.dataUpdatedAt).toBeGreaterThan(finishedAtMs);
      expect(imageState?.fetchStatus).toBe("idle");
      expect(imageState?.dataUpdatedAt).toBeGreaterThan(finishedAtMs);
    });
    queryClient.setQueryData(["edm", "summary", "other"], { total: 99, feed: 0, manual: 0, none: 99 });
    queryClient.setQueryData(["edm", "images", "other", { page: 1, pageSize: 50, filters: {} }], { rows: [], total: 0 });

    fireEvent.click(screen.getByRole("button", { name: "返回 EDM" }));
    await openMediaHistory();
    const recovered = await screen.findByRole("list", { name: "最近任务逐 SKU 恢复结果" });
    expect(within(recovered).getByText("原图 URL 已记录")).toBeTruthy();
    expect(within(recovered).getByText("结果未知")).toBeTruthy();
    expect(within(recovered).getByText("已确认未开始")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /获取图片 URL/ })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "选择当前页全部行" })).toBeNull();

    await waitFor(() => {
      expect(summary).toHaveBeenCalledTimes(2);
      expect(listImages).toHaveBeenCalledTimes(2);
    });
    const refreshedImageQueries = queryClient.getQueryCache().findAll({ queryKey: ["edm", "images", "demo"] });
    expect(refreshedImageQueries.some(({ state }) =>
      (state.data as { rows?: SkuImageRow[] } | undefined)?.rows?.some((row) => row.title === "虚构更新后的商品"),
    )).toBe(true);
    const refreshedSummary = queryClient.getQueryCache().findAll({ queryKey: ["edm", "summary", "demo"] })[0]?.state.data;
    expect(refreshedSummary).toMatchObject({ manual: 1, none: 0 });
    expect(invalidateQueries.mock.calls.map(([filters]) => filters?.queryKey)).not.toContainEqual(["edm", "summary", "other"]);
    expect(invalidateQueries.mock.calls.map(([filters]) => filters?.queryKey)).not.toContainEqual(["edm", "images", "other"]);
    expect(mockApi.jobs.history).toHaveBeenCalledWith("demo", 100);
  }, 15_000);

  it("非当前筛选长请求不阻塞摘要与当前列表刷新，完成后单独刷新旧筛选", async () => {
    const sku = "DEMO-INACTIVE-FILTER-001";
    const staleRow = mediaImageRow(sku, null);
    const freshFilterRow = { ...mediaImageRow(sku, null, "https://demo.example.test/images/current.png"), title: "虚构刷新后的分类商品" };
    const freshCurrentRow = { ...mediaImageRow("DEMO-CURRENT-FILTER-001", "https://demo.example.test/images/feed.png"), title: "虚构刷新后的全部图片商品" };
    const historyByProject: Record<string, RunLog[]> = { demo: [] };
    let resolveOldFilter: ((value: Awaited<ReturnType<SiteIndexApi["edm"]["listImages"]>>) => void) | undefined;
    let hasManualCalls = 0;
    let allCalls = 0;
    let summaryCalls = 0;
    const listImagesImplementation: SiteIndexApi["edm"]["listImages"] = async (_projectId, listQuery) => {
      if (listQuery.filters?.view === "has_manual") {
        hasManualCalls += 1;
        if (hasManualCalls === 1) return new Promise((resolve) => { resolveOldFilter = resolve; });
        return { rows: [freshFilterRow], total: 1 };
      }
      allCalls += 1;
      return { rows: [allCalls === 1 ? staleRow : freshCurrentRow], total: 1 };
    };
    const summaryImplementation: SiteIndexApi["edm"]["summary"] = async () => {
      summaryCalls += 1;
      return summaryCalls === 1
        ? { total: 1, feed: 0, manual: 0, none: 1 }
        : { total: 1, feed: 1, manual: 0, none: 0 };
    };
    const { queryClient, summary, listImages, invalidateQueries } = await renderEdmPage(true, false, undefined, false, false, {
      historyByProject,
      queryStaleTime: 30_000,
      listImagesImplementation,
      summaryImplementation,
    });
    await waitFor(() => expect(listImages).toHaveBeenCalledTimes(1));
    queryClient.setQueryData(["edm", "summary", "other"], { total: 8, feed: 4, manual: 2, none: 2 });
    queryClient.setQueryData(["edm", "images", "other", { page: 1, pageSize: 50, filters: { view: "has_manual" } }], {
      rows: [mediaImageRow("DEMO-OTHER-PROJECT-001", null)], total: 1,
    });

    fireEvent.click(screen.getByRole("button", { name: "已填手动图" }));
    await waitFor(() => {
      expect(resolveOldFilter).toBeTypeOf("function");
      const query = queryClient.getQueryCache().findAll({ queryKey: ["edm", "images", "demo"] })
        .find(({ queryKey }) => (queryKey[3] as { filters?: { view?: string } }).filters?.view === "has_manual");
      expect(query?.state.data).toBeUndefined();
      expect(query?.state.fetchStatus).toBe("fetching");
    });

    fireEvent.click(screen.getByRole("button", { name: "离开 EDM" }));
    expect(await screen.findByText("运行页面")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "返回 EDM" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "全部" }).getAttribute("aria-pressed")).toBe("true"));
    const inactiveFilterQuery = queryClient.getQueryCache().findAll({ queryKey: ["edm", "images", "demo"] })
      .find(({ queryKey }) => (queryKey[3] as { filters?: { view?: string } }).filters?.view === "has_manual");
    expect(inactiveFilterQuery?.state.data).toBeUndefined();
    expect(inactiveFilterQuery?.state.fetchStatus).toBe("fetching");

    const finishedAtMs = Date.now() + 150;
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, finishedAtMs - Date.now())));
    const finishedAt = new Date(finishedAtMs).toISOString();
    historyByProject.demo = [{
      run_id: "demo-inactive-filter-run", job: "media", started_at: new Date(Date.now() - 1_000).toISOString(),
      finished_at: finishedAt, status: "ok",
      media_requested_skus: [sku], media_batch_state: "complete",
      media_results: [{ sku, status: "recorded" }], media_unknown_skus: [], media_not_started_skus: [],
    }];
    act(() => queryClient.setQueryData(["job-history", "demo"], historyByProject.demo));

    await waitFor(() => {
      expect(summary).toHaveBeenCalledTimes(2);
      expect(allCalls).toBe(2);
      const bQuery = queryClient.getQueryCache().findAll({ queryKey: ["edm", "images", "demo"] })
        .find(({ queryKey }) => !(queryKey[3] as { filters?: { view?: string } }).filters?.view);
      expect(bQuery?.state.dataUpdatedAt).toBeGreaterThan(finishedAtMs);
      expect((bQuery?.state.data as { rows: SkuImageRow[] } | undefined)?.rows[0]?.title).toBe("虚构刷新后的全部图片商品");
      const aQuery = queryClient.getQueryCache().findAll({ queryKey: ["edm", "images", "demo"] })
        .find(({ queryKey }) => (queryKey[3] as { filters?: { view?: string } }).filters?.view === "has_manual");
      expect(aQuery?.state.data).toBeUndefined();
      expect(aQuery?.state.fetchStatus).toBe("fetching");
      expect(aQuery?.state.isInvalidated).toBe(false);
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(summary).toHaveBeenCalledTimes(2);
    expect(allCalls).toBe(2);
    expect(hasManualCalls).toBe(1);
    expect(listImages).toHaveBeenCalledTimes(3);

    await act(async () => { resolveOldFilter?.({ rows: [staleRow], total: 1 }); });

    await waitFor(() => {
      const query = queryClient.getQueryCache().findAll({ queryKey: ["edm", "images", "demo"] })
        .find(({ queryKey }) => (queryKey[3] as { filters?: { view?: string } }).filters?.view === "has_manual");
      expect(query?.state.fetchStatus).toBe("idle");
      expect(query?.state.isInvalidated).toBe(true);
      expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: query?.queryKey, exact: true });
    });
    expect(hasManualCalls).toBe(1);
    expect(listImages).toHaveBeenCalledTimes(3);
    expect(invalidateQueries.mock.calls.some(([filters]) => filters?.queryKey?.[2] === "other")).toBe(false);
    expect(invalidateQueries.mock.calls.some(([filters]) => filters?.queryKey?.[1] === "summary" && filters.queryKey[2] === "other")).toBe(false);
    expect(invalidateQueries.mock.calls.some(([filters]) => filters?.queryKey?.[1] === "images" && filters.queryKey[2] === "other")).toBe(false);
    expect(queryClient.getQueryState(["edm", "summary", "other"])?.isInvalidated).toBe(false);
    expect(queryClient.getQueryCache().findAll({ queryKey: ["edm", "images", "other"] })[0]?.state.isInvalidated).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "已填手动图" }));
    await waitFor(() => expect(hasManualCalls).toBe(2));
    await waitFor(() => {
      const query = queryClient.getQueryCache().findAll({ queryKey: ["edm", "images", "demo"] })
        .find(({ queryKey }) => (queryKey[3] as { filters?: { view?: string } }).filters?.view === "has_manual");
      expect(query?.state.isInvalidated).toBe(false);
      expect((query?.state.data as { rows: SkuImageRow[] } | undefined)?.rows[0]?.title).toBe("虚构刷新后的分类商品");
    });
    expect(summary).toHaveBeenCalledTimes(2);
    expect(allCalls).toBe(2);
    expect(listImages).toHaveBeenCalledTimes(4);
  }, 15_000);

  it("返回页面时较新的外部历史覆盖旧快照，即使 runId 被复用", async () => {
    const rows = [mediaImageRow("DEMO-OLD-SNAPSHOT-001", "https://demo-store.example.test/demo/old.webp")];
    const historyByProject: Record<string, RunLog[]> = { demo: [], other: [] };
    const { mediaPrepare, emitMediaFinished } = await renderEdmPage(true, false, rows, true, false, { historyByProject });
    fireEvent.click(await screen.findByRole("checkbox", { name: "选择当前页全部行" }));
    fireEvent.click(await screen.findByRole("button", { name: "上传图片到 WordPress（1）" }));
    await waitFor(() => expect(mediaPrepare).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "离开 EDM" }));
    expect(await screen.findByText("运行页面")).toBeTruthy();
    emitMediaFinished({
      runId: "demo-media-run", job: "media", status: "ok", exitCode: 0, summary: "已处理旧快照",
      media_requested_skus: ["DEMO-OLD-SNAPSHOT-001"], media_batch_state: "complete",
      media_results: [{ sku: "DEMO-OLD-SNAPSHOT-001", status: "uploaded" }], media_unknown_skus: [], media_not_started_skus: [],
    });
    const newerStartedAt = Date.now() + 60 * 60 * 1000;
    historyByProject.demo = [{
      run_id: "demo-media-run", job: "media", started_at: new Date(newerStartedAt).toISOString(),
      finished_at: new Date(newerStartedAt + 1000).toISOString(), status: "ok",
      media_requested_skus: ["DEMO-EXTERNAL-NEWER-001"], media_batch_state: "complete",
      media_results: [{ sku: "DEMO-EXTERNAL-NEWER-001", status: "recorded" }], media_unknown_skus: [], media_not_started_skus: [],
    }];

    fireEvent.click(screen.getByRole("button", { name: "返回 EDM" }));
    await openMediaHistory();
    const results = await screen.findByRole("list", { name: "最近任务逐 SKU 恢复结果" });
    expect(within(results).getByText("DEMO-EXTERNAL-NEWER-001")).toBeTruthy();
    expect(within(results).queryByText("DEMO-OLD-SNAPSHOT-001")).toBeNull();
  }, 15_000);

  it("当前窗口接到另一窗口的媒体完成事件后刷新历史、摘要和图片列表", async () => {
    const historyByProject: Record<string, RunLog[]> = { demo: [] };
    const { mockApi, invalidateQueries, emitMediaFinished } = await renderEdmPage(true, false, undefined, true, false, { historyByProject });
    await waitFor(() => expect(mockApi.jobs.history).toHaveBeenCalledWith("demo", 100));
    const externalStartedAt = Date.now();
    historyByProject.demo = [{
      run_id: "external-media-run", job: "media", started_at: new Date(externalStartedAt).toISOString(),
      finished_at: new Date(externalStartedAt + 1000).toISOString(), status: "ok",
      media_requested_skus: ["DEMO-OTHER-WINDOW-001"], media_batch_state: "complete",
      media_results: [{ sku: "DEMO-OTHER-WINDOW-001", status: "recorded" }], media_unknown_skus: [], media_not_started_skus: [],
    }];

    emitMediaFinished({
      runId: "external-media-run", job: "media", status: "ok", exitCode: 0, summary: "媒体处理完成",
      media_requested_skus: ["DEMO-OTHER-WINDOW-001"], media_batch_state: "complete",
      media_results: [{ sku: "DEMO-OTHER-WINDOW-001", status: "recorded" }], media_unknown_skus: [], media_not_started_skus: [],
    });

    await openMediaHistory();
    const historyResults = await screen.findByRole("list", { name: "最近任务逐 SKU 恢复结果" });
    expect(within(historyResults).getByText("DEMO-OTHER-WINDOW-001")).toBeTruthy();
    await waitFor(() => {
      expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["edm", "images", "demo"] });
      expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["edm", "summary", "demo"] });
      expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["job-history", "demo"] });
    });
  }, 15_000);

  it("较新的同 runId 历史可以展示，但不会隐藏活动进度或解除防重", async () => {
    const rows = [mediaImageRow("DEMO-ACTIVE-001", "https://demo-store.example.test/demo/active.webp")];
    const { mediaPrepare, emitMediaProgress, setHistoryData } = await renderEdmPage(true, false, rows, true);
    fireEvent.click(await screen.findByRole("checkbox", { name: "选择当前页全部行" }));
    const button = await screen.findByRole("button", { name: "上传图片到 WordPress（1）" });
    fireEvent.click(button);
    await waitFor(() => expect(mediaPrepare).toHaveBeenCalledWith({ project: "demo", skus: ["DEMO-ACTIVE-001"] }));
    emitMediaProgress({ runId: "demo-media-run", projectPath: "C:/fake/demo", job: "media", pct: 40, level: "info", message: "活动任务仍在处理虚构 SKU", at: new Date().toISOString() });

    const historyStartedAt = new Date(Date.now() + 30_000);
    setHistoryData("demo", [{
      run_id: "demo-media-run", job: "media", started_at: historyStartedAt.toISOString(),
      finished_at: new Date(historyStartedAt.getTime() + 1000).toISOString(), status: "ok",
      media_requested_skus: ["DEMO-EXTERNAL-NEWER-001"], media_batch_state: "complete",
      media_results: [{ sku: "DEMO-EXTERNAL-NEWER-001", status: "recorded" }], media_unknown_skus: [], media_not_started_skus: [],
    }]);

    await openMediaHistory();
    const historyResults = await screen.findByRole("list", { name: "最近任务逐 SKU 恢复结果" });
    expect(within(historyResults).getByText("DEMO-EXTERNAL-NEWER-001")).toBeTruthy();
    expect(await screen.findByText(/已完成 40%.*活动任务仍在处理虚构 SKU/)).toBeTruthy();
    expect(button.hasAttribute("disabled")).toBe(true);
  }, 15_000);
});

describe("EdmPage DataTable 列契约", () => {
  it.each(["https://images.example.test/manual.jpg", ""])("手动首图保存或清除 %s 后重取当前项目全部关联场景与产品图片查询", async (url) => {
    enableTableRows();
    const row = mediaImageRow("DEMO-TRUST-001", "https://images.example.test/feed.jpg", "https://images.example.test/old.jpg");
    const { queryClient, setManualImage, listImages, summary } = await renderEdmPage(false, false, [row]);
    setManualImage.mockResolvedValue({ ...row, manual_image_url: url || null, used: url ? "manual" : "feed" });
    const keys = [
      ["edm", "scenario", "candidates", "demo"], ["edm", "scenario", "mediaGaps", "demo"],
      ["edm", "scenario", "campaignSafety", "demo", "2026-12-08", [row.sku]],
      ["edm-candidates", "demo"], ["products-merged", "demo"], ["product", "demo", row.sku],
      ["inventory-detail-skus", "demo"], ["products", "skuBrief", "demo", row.sku], ["products", "groupFamily", "demo", row.sku],
    ];
    const fetchers = keys.map(() => vi.fn(async () => ({ refreshed: true })));
    const stops = keys.map((queryKey, index) => new QueryObserver(queryClient, { queryKey, queryFn: fetchers[index]!, staleTime: Infinity }).subscribe(() => {}));
    const otherKey = ["edm", "scenario", "candidates", "other"];
    queryClient.setQueryData(otherKey, { untouched: true });
    const inactiveKey = ["edm", "scenario", "candidates", "demo", { stock: "any" }];
    queryClient.setQueryData(inactiveKey, { stale: true });
    try {
      await waitFor(() => fetchers.forEach((fetcher) => expect(fetcher).toHaveBeenCalledTimes(1)));
      const input = await screen.findByRole("textbox", { name: `${row.sku} 手动首图地址` });
      fireEvent.change(input, { target: { value: url } });
      fireEvent.click(input.closest(".si-input-with-action")!.querySelector("button")!);
      await waitFor(() => expect(setManualImage).toHaveBeenCalledWith("demo", row.sku, url || null));
      await waitFor(() => fetchers.forEach((fetcher) => expect(fetcher).toHaveBeenCalledTimes(2)));
      expect(listImages).toHaveBeenCalledTimes(2);
      expect(summary).toHaveBeenCalledTimes(2);
      expect(queryClient.getQueryState(inactiveKey)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(otherKey)?.isInvalidated).toBe(false);
    } finally { stops.forEach((stop) => stop()); }
  });

  it("首图已保存但关联场景刷新失败时明确提示，不声称全部同步成功", async () => {
    enableTableRows();
    const row = mediaImageRow("DEMO-REFRESH-FAIL", null);
    const { queryClient, setManualImage } = await renderEdmPage(false, false, [row]);
    setManualImage.mockResolvedValue({ ...row, used: "manual", manual_image_url: "https://images.example.test/saved.jpg" });
    const observer = new QueryObserver(queryClient, { queryKey: ["edm", "scenario", "mediaGaps", "demo"], queryFn: async () => { throw new Error("虚构刷新失败"); }, retry: false });
    const stop = observer.subscribe(() => {});
    try {
      await waitFor(() => expect(observer.getCurrentResult().isError).toBe(true));
      const input = await screen.findByRole("textbox", { name: `${row.sku} 手动首图地址` });
      fireEvent.change(input, { target: { value: "https://images.example.test/saved.jpg" } });
      fireEvent.click(input.closest(".si-input-with-action")!.querySelector("button")!);
      expect(await screen.findByText(/手动首图已保存，但关联数据刷新失败/)).toBeTruthy();
      expect(screen.queryByText("手动首图已保存。")).toBeNull();
    } finally { stop(); }
  });

  it.each(["manual", "feed", "none"] as const)("Agent 来源为 %s 时，预览与打开图片严格沿用 Core 结论", async (used) => {
    enableTableRows();
    const row = { ...mediaImageRow("DEMO-IMAGE-TRUST", "https://images.example.test/feed.jpg", "https://images.example.test/manual.jpg"), used };
    const { mockApi } = await renderEdmPage(false, false, [row]);
    mockApi.shell.openExternal = vi.fn(async () => {});
    const table = await screen.findByRole("region", { name: "edm.images 数据表" });
    if (used === "none") expect(within(table).getByText("缺图", { selector: ".si-chip" })).toBeTruthy();
    else expect(within(table).getByRole("combobox", { name: `${row.sku} Agent 使用图片来源` }).textContent).toContain(used === "manual" ? "手动首图" : "抓取首图");
    fireEvent.click(within(table).getByText(row.title));
    const dialog = screen.getByRole("dialog");
    const image = within(dialog).getByRole("img", { name: row.sku + " 当前使用图片" });
    if (used === "none") {
      expect(image.getAttribute("src")).toBeNull();
      expect(within(dialog).queryByRole("button", { name: "打开原图" })).toBeNull();
    } else {
      const url = used === "manual" ? row.manual_image_url : row.feed_image_url;
      expect(image.getAttribute("src")).toBe(url);
      fireEvent.click(within(dialog).getByRole("button", { name: "打开原图" }));
      await waitFor(() => expect(mockApi.shell.openExternal).toHaveBeenCalledWith(url));
    }
  });

  it("SKU 和产品名称必显，并保留手动首图 URL 编辑控件", async () => {
    enableTableRows();
    const sku = "DEMO-TABLE-001";
    await renderEdmPage(false, true, [mediaImageRow(sku, null)]);
    const table = await screen.findByRole("region", { name: "edm.images 数据表" });
    expect(within(table).getByRole("textbox", { name: `${sku} 手动首图地址` })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "列设置" }));
    expect(screen.getByRole("checkbox", { name: "SKU" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("checkbox", { name: "产品 / 变体" }).hasAttribute("disabled")).toBe(true);
  });

  it.each([0, 300, 1000])("搜索请求延迟 %ims 时逐字输入 abc 不失焦或闪现整表加载", async (delayMs) => {
    enableTableRows();
    const rows = [
      { ...mediaImageRow("DEMO-SEARCH-001", null), title: "abc 虚构商品 1" },
      { ...mediaImageRow("DEMO-SEARCH-002", null), title: "abc 虚构商品 2" },
    ];
    const { listImages } = await renderEdmPage(false, true, rows, false, false, {
      listImagesImplementation: async (_id, query) => {
        if (!query.search) return { rows, total: rows.length };
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        return { rows: [rows[1]!, rows[0]!], total: rows.length };
      },
    });
    const table = await screen.findByRole("region", { name: "edm.images 数据表" });
    const input = within(table).getByRole("searchbox", { name: "搜索 SKU 图片" }) as HTMLInputElement;
    input.focus();
    for (const value of ["a", "ab", "abc"]) {
      fireEvent.change(input, { target: { value } });
      expect({ mounted: input.isConnected, focused: document.activeElement === input, value: input.value }).toEqual({ mounted: true, focused: true, value });
      expect(within(table).queryByText("正在更新 SKU 图片…")).toBeNull();
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await waitFor(() => expect(listImages).toHaveBeenCalledWith("demo", expect.objectContaining({ search: "abc" })));
    expect(within(table).queryByText("正在更新 SKU 图片…")).toBeNull();
    if (delayMs > 0) expect(table.querySelector('.si-table tbody tr[data-row-id] .si-edm-sku')?.textContent).toBe("DEMO-SEARCH-001");
    expect({ mounted: input.isConnected, focused: document.activeElement === input, value: input.value }).toEqual({ mounted: true, focused: true, value: "abc" });
    await waitFor(() => expect(table.querySelector('.si-table tbody tr[data-row-id] .si-edm-sku')?.textContent).toBe("DEMO-SEARCH-002"), { timeout: 2500 });
    expect({ mounted: input.isConnected, focused: document.activeElement === input, value: input.value }).toEqual({ mounted: true, focused: true, value: "abc" });
  }, 5000);

  it("产品 / 变体排序使用标题值，而不是仍按 SKU 顺序展示", async () => {
    enableTableRows();
    const rows = [
      { ...mediaImageRow("DEMO-SORT-A", null), title: "Zulu 虚构商品" },
      { ...mediaImageRow("DEMO-SORT-Z", null), title: "Alpha 虚构商品" },
    ];
    const { listImages } = await renderEdmPage(false, true, rows, false, false, {
      listImagesImplementation: async (_id, query) => {
        const field = query.sort?.field ?? "sku";
        const sorted = [...rows].sort((left, right) => {
          const a = (left as unknown as Record<string, unknown>)[field];
          const b = (right as unknown as Record<string, unknown>)[field];
          const primary = a == null || b == null ? 0 : String(a).localeCompare(String(b));
          return primary || left.sku.localeCompare(right.sku);
        });
        const start = (query.page - 1) * query.pageSize;
        return { rows: sorted.slice(start, start + query.pageSize), total: sorted.length };
      },
    });
    const table = await screen.findByRole("region", { name: "edm.images 数据表" });
    fireEvent.click(within(table).getByRole("button", { name: "产品 / 变体" }));
    await waitFor(() => expect(listImages).toHaveBeenCalledWith("demo", expect.objectContaining({ sort: { field: "title", dir: "asc" } })));
    await waitFor(() => expect(screen.getByRole("region", { name: "edm.images 数据表" }).querySelector(".si-table tbody tr[data-row-id] .si-edm-product-title")?.textContent).toBe("Alpha 虚构商品"));
  });

  it("手动首图 URL 有不同值时按该 URL 改变行顺序", async () => {
    enableTableRows();
    const rows = [
      mediaImageRow("DEMO-MANUAL-A", null, "https://images.example.test/zulu.jpg"),
      mediaImageRow("DEMO-MANUAL-Z", null, "https://images.example.test/alpha.jpg"),
    ];
    const { listImages } = await renderEdmPage(false, true, rows, false, false, {
      listImagesImplementation: async (_id, query) => {
        const field = query.sort?.field ?? "sku";
        const sorted = [...rows].sort((left, right) => {
          const a = (left as unknown as Record<string, unknown>)[field];
          const b = (right as unknown as Record<string, unknown>)[field];
          const primary = a == null || b == null ? 0 : String(a).localeCompare(String(b));
          return primary || left.sku.localeCompare(right.sku);
        });
        const start = (query.page - 1) * query.pageSize;
        return { rows: sorted.slice(start, start + query.pageSize), total: sorted.length };
      },
    });
    const table = await screen.findByRole("region", { name: "edm.images 数据表" });
    fireEvent.click(within(table).getByRole("button", { name: "手动输入的首图 URL" }));

    await waitFor(() => expect(listImages).toHaveBeenCalledWith("demo", expect.objectContaining({ sort: { field: "manual_image_url", dir: "asc" } })));
    await waitFor(() => expect(screen.getByRole("region", { name: "edm.images 数据表" }).querySelector(".si-table tbody tr[data-row-id] .si-edm-sku")?.textContent).toBe("DEMO-MANUAL-Z"));
  });

  it("自动抓取 webp 显示主表缩略图与待转换标记，手动保存 jpg 后立即切换展示手动首图", async () => {
    enableTableRows();
    let currentRow: SkuImageRow = {
      ...mediaImageRow("DEMO-WEBP-001", "https://images.example.test/demo/feed.webp"),
      used: "none",
    };
    const { mockApi, listImages, setManualImage } = await renderEdmPage(false, false);
    listImages.mockImplementation(async () => ({ rows: [currentRow], total: 1 }));
    setManualImage.mockImplementation(async (_id, _sku, url) => {
      currentRow = { ...currentRow, manual_image_url: url, used: url ? "manual" : "none", preferred_source: url ? "manual" : null };
      return currentRow;
    });
    const table = await screen.findByRole("region", { name: "edm.images 数据表" });
    expect((await within(table).findByRole("img", { name: "DEMO-WEBP-001 首图" })).getAttribute("src")).toBe("https://images.example.test/demo/feed.webp");
    expect(within(table).getByText("待转换", { selector: ".si-chip" })).toBeTruthy();

    const input = within(table).getByRole("textbox", { name: "DEMO-WEBP-001 手动首图地址" });
    fireEvent.change(input, { target: { value: "https://images.example.test/demo/manual.jpg" } });
    fireEvent.click(input.closest(".si-input-with-action")!.querySelector("button")!);

    await waitFor(() => expect(within(table).getByRole("img", { name: "DEMO-WEBP-001 首图" }).getAttribute("src")).toBe("https://images.example.test/demo/manual.jpg"));
    expect(within(table).getByRole("combobox", { name: "DEMO-WEBP-001 Agent 使用图片来源" }).textContent).toContain("手动首图");
    expect(within(table).queryByText("待转换")).toBeNull();
    mockApi.shell.openExternal = vi.fn(async () => {});
    fireEvent.click(within(table).getByText(currentRow.title));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("img", { name: "DEMO-WEBP-001 当前使用图片" }).getAttribute("src")).toBe("https://images.example.test/demo/manual.jpg");
  });

});
