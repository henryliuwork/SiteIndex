// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { EXIT, type ErpSnapshot, type InventorySummary, type JobResult, type ListQuery, type ProductFilters, type ProductFull, type ProductView, type SkuStockFilters, type SkuStockView } from "@siteindex/shared";
import { resetTestApiOverrides, setTestApiOverrides } from "../api";
import { projectConfigs, productsByProject, rowsByProject } from "../mock/context";
import { writeParentSkuPreference } from "./parent-sku-preference";
import { skuTemplateRule } from "./project-settings-config/sku-grouping-presets";
import { createMockApi } from "../mock";
import { ToastProvider } from "../components";
import { ProductsPage, ProductThumbnail } from "./ProductsPage";
import { route as inventoryRoute } from "./inventory/route";
import { formatInStockVariants, formatPriceRange, formatProductPrice, matchesFilteredStockRows, mergeProductAndStockRows, productManagementSortValue, resolveRowStockStatus } from "./products/merged-rows";
import { sortRows } from "../components/utils";
import { projectQueryKeys } from "../project-queries";

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal("ResizeObserver", class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("si-table-scroll") ? 400 : 0;
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("si-table-scroll") || this.classList.contains("si-summary-line") ? 1200 : 0;
  });
});

afterEach(() => {
  cleanup();
  resetTestApiOverrides();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function mockProductsBreakpoint() {
  const media = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", (query: string) => query === "(max-width: 1620px)" ? media : null);
  return (narrow: boolean) => act(() => {
    media.matches = narrow;
    media.dispatchEvent(new Event("change"));
  });
}

function makeProduct(overrides: Partial<ProductView> & Pick<ProductView, "handle" | "title">): ProductView {
  const { handle, title, ...rest } = overrides;
  return {
    handle,
    product_id: "demo-product-" + handle,
    title,
    url: "https://demo-store.example.test/products/" + handle,
    category: "演示分类",
    categories: ["演示分类"],
    price_min: 24,
    price_max: 24,
    compare_at_max: null,
    currency: "USD",
    on_sale: false,
    image_url: null,
    image_source: "none",
    feed_image_url: null,
    manual_image_url: null,
    variant_count: null,
    skus: [],
    in_stock_variants: null,
    row_kind: "single",
    parent_sku: null,
    stock_status: "in_stock",
    stock_since: "2026-11-01",
    tags: [],
    priority: null,
    exclude_edm: 0,
    email_blurb: null,
    last_featured: null,
    days_since_featured: null,
    is_new: false,
    restocked_at: null,
    price_dropped_at: null,
    first_seen: "2026-11-01",
    status: "active",
    ...rest,
  };
}

function makeStock(sku: string, price: number, overrides: Partial<SkuStockView> = {}): SkuStockView {
  return {
    sku,
    title: "虚构组合商品",
    variant_title: "虚构款式",
    category: "演示分类",
    price,
    stock_status: "in_stock",
    since: "2026-11-01",
    days_in_status: 5,
    online_rate_7d: 1,
    online_rate_30d: 0.8,
    history_30d: "i".repeat(30),
    changes_30d: 2,
    last_change: "stock_change",
    last_change_at: "2026-11-12",
    parent_sku: null,
    price_history: [
      { date: "2026-11-10", price: price - 2 },
      { date: "2026-11-12", price },
    ],
    ...overrides,
  };
}

const parent = makeProduct({
  handle: "demo-family",
  title: "虚构组合商品",
  product_id: "DEMO001A",
  row_kind: "parent",
  price_min: 20,
  price_max: 40,
  variant_count: 2,
  in_stock_variants: 1,
  skus: ["DEMO001A01", "DEMO001A02"],
  rating: 4.8,
  review_count: 23,
});
const child = makeProduct({
  handle: "demo-family-child",
  title: "虚构组合商品子款",
  product_id: "demo-child-product",
  row_kind: "child",
  parent_sku: "DEMO001A",
  price_min: 27,
  price_max: 27,
  variant_count: null,
  in_stock_variants: null,
  skus: ["DEMO001A01"],
});
const parentStock = makeStock("DEMO001A", 20, { is_parent: true, children_count: 2, in_stock_children_count: 1 });
const childStocks = [
  makeStock("DEMO001A01", 27, { parent_sku: "DEMO001A", variant_title: "蓝色款" }),
  makeStock("DEMO001A02", 40, { parent_sku: "DEMO001A", stock_status: "out_of_stock", online_rate_30d: null, variant_title: "绿色款" }),
];
const productManagement: NonNullable<InventorySummary["product_management"]> = {
  as_of: "2026-11-12", total_rows: 1, in_stock_rows: 1, online_rate: 1,
  changed_rows: 1, out_of_stock_7d_rows: 0, fluctuating_30d_rows: 0,
};

async function renderProductsPage(options: {
  queryClient?: QueryClient;
  projectReady?: Promise<void>;
  products?: ProductView[];
  parentStocks?: SkuStockView[];
  stockRows?: SkuStockView[];
  detail?: ProductFull;
  groupingEnabled?: boolean;
  groupingMode?: "auto" | "rule" | "off";
  feedlessCollection?: boolean;
  syncAt?: string;
  initialPath?: string;
  productManagement?: InventorySummary["product_management"];
  metricRows?: Partial<Record<NonNullable<SkuStockFilters["summary_metric"]>, SkuStockView[]>>;
  erpSnapshot?: ErpSnapshot;
  erpStatusScope?: ErpSnapshot["scope"];
} = {}) {
  const products = options.products ?? [parent, child];
  const parentStocks = options.parentStocks ?? [parentStock];
  const stockRows = options.stockRows ?? [parentStock, ...childStocks];
  const mockApi = createMockApi();
  if (options.erpSnapshot) {
    const snapshot = options.erpSnapshot;
    mockApi.erp = {
      status: vi.fn(async () => ({ connected: true, scope: options.erpStatusScope ?? snapshot.scope })),
      connect: vi.fn(async () => ({ connected: true, scope: snapshot.scope })),
      sync: vi.fn(async () => snapshot),
      snapshot: vi.fn(async () => snapshot),
    };
  }
  const project = await mockApi.projects.get("demo");
  const originalSummary = mockApi.inventory.summary;
  mockApi.inventory.summary = vi.fn(async (id, range) => ({ ...await originalSummary(id, range), product_management: options.productManagement }));
  mockApi.projects.get = vi.fn(async () => {
    await options.projectReady;
    return {
      ...project,
      summary: options.syncAt
        ? { ...project.summary, sync: { ...project.summary.sync, state: "ok" as const, at: options.syncAt } }
        : project.summary,
      config: {
        ...project.config,
        crawl: options.feedlessCollection ? { ...project.config.crawl, feed_url: "", auto_collect_products: true } : project.config.crawl,
        sku_grouping: { mode: options.groupingMode, enabled: options.groupingEnabled !== false, rule: { type: "regex" as const, value: "^(.+?)\\d{2}$" } },
      },
    };
  });
  mockApi.products.list = vi.fn(async (_id: string, query: ListQuery<ProductFilters>) => {
    const rows = query.filters?.parent_only
      ? products.filter((product) => product.row_kind !== "child")
      : products.filter((product) => product.row_kind !== "parent");
    const filtered = rows.filter((row) => !query.filters?.source || (row.source ?? "feed") === query.filters.source);
    return { rows: filtered, total: filtered.length };
  });
  mockApi.inventory.listSkus = vi.fn(async (_id: string, query: ListQuery<SkuStockFilters>) => {
    const rows = query.filters?.summary_metric ? options.metricRows?.[query.filters.summary_metric] ?? [] : query.filters?.parent_only ? parentStocks : stockRows;
    return { rows, total: rows.length };
  });
  if (options.detail) mockApi.products.get = vi.fn(async () => options.detail!);
  setTestApiOverrides({ api: mockApi, isMockApi: true, apiErrorMessage: (_error: unknown, fallback: string) => fallback, apiErrorDetails: () => null });
  const queryClient = options.queryClient ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function CurrentLocation() {
    const location = useLocation();
    return <output data-testid="current-location">{location.pathname}{location.search}{location.hash}</output>;
  }
  render(
    <ToastProvider>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[options.initialPath ?? "/p/demo/products"]}>
          <Routes>
            <Route path={inventoryRoute.path} element={inventoryRoute.element} />
            <Route path="/p/:id/products" element={<><ProductsPage /><CurrentLocation /></>} />
            <Route path="*" element={<CurrentLocation />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </ToastProvider>,
  );
  return mockApi;
}

function findCell(row: HTMLElement, headerName: string): string | undefined {
  const table = row.closest("table");
  const headers = Array.from(table?.querySelectorAll("thead th") ?? []);
  const index = headers.findIndex((header) => header.textContent?.trim().includes(headerName));
  return index < 0 ? undefined : row.querySelectorAll("td")[index]?.textContent?.trim();
}

describe("产品页正价与来源库存口径", () => {
  it("卡片保存手动特例后直接返回产品页，覆盖旧父项与平铺偏好", async () => {
    const originals = { config: projectConfigs.demo, rows: rowsByProject.demo, products: productsByProject.demo };
    const mockApi = createMockApi();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    const originalScroll = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = vi.fn();
    try {
      projectConfigs.demo = { ...originals.config, sku_grouping: { mode: "auto", enabled: true, rule: skuTemplateRule("CP") } };
      rowsByProject.demo = [makeStock("DEMO1223CP01", 25, { parent_sku: "PROD1001" })];
      productsByProject.demo = [makeProduct({ handle: "demo", title: "示例商品", skus: ["DEMO1223CP01"] })];
      localStorage.setItem("siteindex.parentSku.demo", "false");
      setTestApiOverrides({ api: mockApi, isMockApi: true });
      function StubGroupingSave() {
        const navigate = useNavigate();
        return <button type="button" onClick={async () => {
          const detail = await mockApi.projects.get("demo");
          await mockApi.projects.updateConfig("demo", {
            sku_grouping: { mode: "auto", enabled: true, rule: skuTemplateRule("CP"), examples: [{ parent: "DEMO1223CP", child: "demo1223cp01" }] },
          }, { revision: detail.config_revision, dirty_paths: ["sku_grouping.examples"] });
          writeParentSkuPreference("demo", true);
          const refreshed = await mockApi.projects.get("demo");
          client.setQueryData(projectQueryKeys.detail("demo"), refreshed);
          navigate("/p/demo/products");
        }}>保存并返回产品页</button>;
      }
      render(<ToastProvider><QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/p/demo/products"]}>
          <Routes>
            <Route path="/p/:id/products" element={<ProductsPage />} />
            <Route path="/p/:id/settings/config" element={<StubGroupingSave />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider></ToastProvider>);
      await screen.findByText("DEMO1223CP01", { selector: ".si-product-sku" }, { timeout: 5000 });
      fireEvent.click(screen.getByRole("button", { name: "更多操作" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "SKU 父子规则预览与设置" }, { timeout: 5000 }));
      fireEvent.click(await screen.findByText("前往设置修改规则", {}, { timeout: 5000 }));
      fireEvent.click(await screen.findByText("保存并返回产品页", {}, { timeout: 5000 }));
      const sku = await screen.findByText("DEMO1223CP", { selector: ".si-product-sku" }, { timeout: 5000 });
      expect(screen.getByRole("button", { name: "仅父 SKU" }).getAttribute("aria-pressed")).toBe("true");
      expect(screen.queryByText("DEMO1223CP01", { selector: ".si-product-sku" })).toBeNull();
      expect(findCell(sku.closest("tr")!, "库存状态")).toContain("有货");
      expect((await mockApi.inventory.listSkus("demo", { page: 1, pageSize: 0, filters: { parent_only: true } })).rows)
        .toMatchObject([{ sku: "DEMO1223CP", children_count: 1 }]);
    } finally {
      cleanup();
      client.clear();
      HTMLElement.prototype.scrollIntoView = originalScroll;
      projectConfigs.demo = originals.config;
      rowsByProject.demo = originals.rows;
      productsByProject.demo = originals.products;
    }
  }, 15_000);

  it("产品与库存按模板同步归组，实际父项只出现一次且不计为子项", async () => {
    const config = projectConfigs.demo;
    const stocks = rowsByProject.demo;
    const products = productsByProject.demo;
    const api = createMockApi();
    try {
      rowsByProject.demo = ["PROD1001", "PROD1001-Red", "PROD1001-Dark-Red", "DEMO1223CP2S01"].map((sku, i) => makeStock(sku, i * 10));
      productsByProject.demo = rowsByProject.demo.map(({ sku }) => makeProduct({ handle: sku, title: sku, skus: [sku] }));
      const query = { page: 1, pageSize: 0, filters: { parent_only: true } };
      for (const [rule, parent, count] of [[skuTemplateRule(), "PROD1001", 2], [skuTemplateRule("CP"), "DEMO1223CP", 1]] as const) {
        projectConfigs.demo = { ...config, sku_grouping: { mode: "auto", enabled: true, use_fallback_rule: true, rule } };
        const inventory = await api.inventory.listSkus("demo", query);
        const list = await api.products.list("demo", query);
        expect(inventory.rows.filter(row => row.sku === parent)).toMatchObject([{ is_parent: true, children_count: count }]);
        expect(list.rows.filter(row => row.row_kind === "parent")).toMatchObject([{ product_id: parent, variant_count: count }]);
        expect(matchesFilteredStockRows(mergeProductAndStockRows(list.rows, inventory.rows, true), inventory.rows)).toBe(true);
      }
    } finally {
      projectConfigs.demo = config;
      rowsByProject.demo = stocks;
      productsByProject.demo = products;
    }
  });

  it("项目配置延迟返回时只初始化一次父 SKU 偏好", async () => {
    let releaseProject!: () => void;
    const projectReady = new Promise<void>((resolve) => { releaseProject = resolve; });
    window.localStorage.setItem("siteindex.parentSku.demo", "false");
    const mockApi = await renderProductsPage({ projectReady });
    expect(screen.getByText("正在加载项目信息…")).toBeTruthy();
    await act(async () => { releaseProject(); });
    const row = await screen.findByText("虚构组合商品子款", { selector: "strong" });
    expect(row).toBeTruthy();
    expect(screen.getByRole("button", { name: "显示子 SKU" }).getAttribute("aria-pressed")).toBe("true");
    expect(mockApi.products.list).toHaveBeenLastCalledWith("demo", expect.objectContaining({ filters: expect.objectContaining({ parent_only: undefined }) }));
  });

  it("后台项目配置重取与分组开关变化保留搜索、筛选、排序和选中抽屉", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const mockApi = await renderProductsPage({ queryClient });
    await screen.findByRole("table");
    fireEvent.click(screen.getByRole("button", { name: "显示子 SKU" }));
    await screen.findByText("虚构组合商品子款", { selector: "strong" });
    const input = screen.getByRole("searchbox", { name: "搜索产品与 SKU" }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "虚构" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.click(within(document.querySelector(".si-products-filter-wide") as HTMLElement).getByRole("checkbox", { name: "仅关注分类" }));
    const row = await screen.findByText("虚构组合商品子款", { selector: "strong" });
    fireEvent.click(screen.getByRole("button", { name: "SKU" }));
    const sortHeader = screen.getByRole("columnheader", { name: /SKU/ });
    expect(sortHeader.getAttribute("aria-sort")).toBe("ascending");
    const watched = within(document.querySelector(".si-products-filter-wide") as HTMLElement).getByRole("checkbox", { name: "仅关注分类" });
    fireEvent.click(row);
    const drawer = await screen.findByRole("dialog");
    let calls = vi.mocked(mockApi.products.list).mock.calls.length;
    const project = await mockApi.projects.get("demo");
    for (const enabled of [false, true]) {
      let finishRefetch!: () => void;
      const ready = new Promise<void>((resolve) => { finishRefetch = resolve; });
      vi.mocked(mockApi.projects.get).mockImplementationOnce(async () => {
        await ready;
        return { ...project, config: { ...project.config, sku_grouping: { ...project.config.sku_grouping!, enabled } } };
      });
      let refetch!: Promise<void>;
      await act(async () => { refetch = queryClient.invalidateQueries({ queryKey: projectQueryKeys.detail("demo") }); });
      expect(input.isConnected).toBe(true);
      expect(drawer.isConnected).toBe(true);
      await act(async () => { finishRefetch(); await refetch; });
      expect(input.value).toBe("虚构");
      expect(watched.getAttribute("aria-checked")).toBe("true");
      expect(sortHeader.getAttribute("aria-sort")).toBe("ascending");
      expect(drawer.isConnected).toBe(true);
      expect(screen.getByRole("dialog")).toBe(drawer);
      await waitFor(() => expect(vi.mocked(mockApi.products.list).mock.calls.length).toBeGreaterThan(calls));
      calls = vi.mocked(mockApi.products.list).mock.calls.length;
      expect(screen.getByRole("button", { name: enabled ? "显示子 SKU" : "仅父 SKU", hidden: true }).getAttribute("aria-pressed")).toBe("true");
    }
  });

  it("SKU 快捷复制保留完整值且不打开行抽屉", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const mockApi = await renderProductsPage();
    const get = vi.spyOn(mockApi.products, "get");
    fireEvent.click(await screen.findByRole("button", { name: "复制 SKU" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("DEMO001A"));
    expect(await screen.findByText("已复制 SKU")).toBeTruthy();
    expect(get).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each([
    [0, 0, "—"], [null, null, "—"], [undefined, undefined, "—"],
    [-1, 0, "—"], [NaN, Infinity, "—"], [39.99, 39.99, "39.99"],
    [30, 44.99, "30.00–44.99"], [0, 39.99, "39.99"], [39.99, null, "39.99"],
    [undefined, 39.99, "39.99"], [39.99, -1, "39.99"],
  ])("价格端点 %s / %s 显示 %s", (min, max, expected) => {
    expect(formatPriceRange(min, max)).toBe(expected);
  });
  it.each([0, -1, NaN, Infinity])("子 SKU 自身价格 %s 无效时不回退父价", (price) => {
    expect(formatProductPrice({ id: "child", product: child, sku: "DEMO001A01", kind: "child", stock: makeStock("DEMO001A01", price) })).toBe("—");
  });
  it("父行零价与缺价显示破折号，同价单价、异价区间、单端正价正常显示", async () => {
    const cases = [[0, 0, "—"], [null, null, "—"], [39.99, 39.99, "39.99"], [30, 44.99, "30.00–44.99"], [null, 39.99, "39.99"]] as const;
    const products = cases.map(([min, max], index) => makeProduct({ ...parent, handle: `price-${index}`, product_id: `PRICE-${index}`, price_min: min, price_max: max }));
    await renderProductsPage({ products, parentStocks: [] });
    await screen.findByRole("button", { name: "查看 PRICE-0 详情" });
    for (const [index, [, , expected]] of cases.entries()) {
      const row = screen.getByRole("button", { name: `查看 PRICE-${index} 详情` }).closest("tr")!;
      expect(findCell(row, "价格")).toBe(expected);
    }
  });
  it("子 SKU 表格零价不展示父价", async () => {
    await renderProductsPage({ stockRows: [makeStock("DEMO001A01", 0)], products: [child] });
    fireEvent.click(await screen.findByRole("button", { name: "显示子 SKU" }));
    const row = (await screen.findByRole("button", { name: "查看 DEMO001A01 详情" })).closest("tr")!;
    expect(findCell(row, "价格")).toBe("—");
  });
  it("来源独立成列，unknown 按缺货展示并纳入缺货筛选，来源筛选保持内联", async () => {
    const products = (["unknown", "out_of_stock", "in_stock", "preorder", "unknown"] as const).map((stock_status, index) => makeProduct({
      handle: `source-${index}`, title: `虚构来源商品 ${index}`, product_id: `SOURCE-${index}`, skus: [`SOURCE-${index}`],
      source: index % 2 ? "feed" : "page", stock_status, status: index === 4 ? "removed" : "active",
    }));
    const mockApi = await renderProductsPage({ products, parentStocks: [] });
    await screen.findByRole("button", { name: "查看 SOURCE-0 详情" });
    const expectedStatuses = ["缺货", "缺货", "有货", "预售", "已下架"];
    for (const [index, expected] of expectedStatuses.entries()) {
      const row = screen.getByRole("button", { name: `查看 SOURCE-${index} 详情` }).closest("tr")!;
      expect(findCell(row, "库存状态")).toBe(expected);
      expect(findCell(row, "来源")).toBe(index % 2 ? "Feed" : "页面发现");
    }
    const wideFilters = within(document.querySelector(".si-products-filter-wide") as HTMLElement);
    const sourceFilter = wideFilters.getByRole("combobox", { name: "商品来源" });
    expect(sourceFilter.closest(".si-table-toolbar")).toBeTruthy();
    fireEvent.click(wideFilters.getByRole("combobox", { name: "库存状态" }));
    fireEvent.click(await screen.findByRole("option", { name: "缺货" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "查看 SOURCE-2 详情" })).toBeNull());
    expect(await screen.findByRole("button", { name: "查看 SOURCE-0 详情" })).toBeTruthy();
    expect(await screen.findByRole("button", { name: "查看 SOURCE-1 详情" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "查看 SOURCE-4 详情" })).toBeNull();
    for (const source of ["page", "feed"]) {
      fireEvent.click(sourceFilter);
      fireEvent.click(await screen.findByRole("option", { name: source === "page" ? "页面发现" : "Feed" }));
      await waitFor(() => expect(mockApi.products.list).toHaveBeenLastCalledWith("demo", expect.objectContaining({ filters: expect.objectContaining({ source }) })));
      await waitFor(() => expect(screen.queryByRole("button", { name: `查看 SOURCE-${source === "page" ? 1 : 0} 详情` })).toBeNull());
      expect(await screen.findByRole("button", { name: `查看 SOURCE-${source === "page" ? 0 : 1} 详情` })).toBeTruthy();
    }
    expect(products[0]!.stock_status).toBe("unknown");
  });
  it("产品 mock 提供两种来源并按来源过滤", async () => {
    const api = createMockApi();
    for (const source of ["feed", "page"] as const) {
      const result = await api.products.list("demo", { page: 1, pageSize: 0, filters: { source } });
      expect(result.rows.length).toBeGreaterThan(0);
      expect(result.rows.every((row) => row.source === source)).toBe(true);
    }
  });
  it.each([
    [0, -1, "—"], [39.99, 39.99, "39.99"], [30, 44.99, "30.00–44.99"], [0, 39.99, "39.99"],
  ])("抽屉过滤无效子价 %s / %s，库存 unknown 与表格一致", async (first, second, expected) => {
    const product = { ...parent, stock_status: "unknown" as const, price_min: 0, price_max: 0, in_stock_variants: 0 };
    const stocks = childStocks.map((stock, index) => ({ ...stock, price: index ? second : first, stock_status: "unknown" as const, price_history: [{ date: "2026-11-12", price: 0 }] }));
    const variants = stocks.map((stock) => ({ sku: stock.sku, title: stock.title, stock_status: stock.stock_status, since: stock.since, days_in_status: stock.days_in_status, price: stock.price, history_30d: stock.history_30d, online_rate_30d: stock.online_rate_30d }));
    await renderProductsPage({ products: [product], parentStocks: [{ ...parentStock, price: 0, in_stock_children_count: 0, stock_status: "unknown" }], stockRows: stocks, detail: { product, skus: [], variants, details: null, seo: null } });
    fireEvent.click(await screen.findByRole("button", { name: "查看 DEMO001A 详情" }));
    const drawer = await screen.findByRole("dialog");
    await within(drawer).findByRole("heading", { name: "SEO 与 Google 收录" });
    expect(within(drawer).getByText("库存状态").closest(".si-drawer-metric-card")?.textContent).toContain("缺货");
    expect(within(drawer).getByText("价格", { exact: true }).closest(".si-drawer-metric-card")?.querySelector("strong")?.textContent).toBe("—");
    fireEvent.click(within(drawer).getByRole("button", { name: "价格与库存监控" }));
    await waitFor(() => expect(within(drawer).getByText("价格区间").closest(".si-drawer-metric-card")?.querySelector("strong")?.textContent).toBe(expected));
    expect(within(drawer).getByText("当前库存状态").closest(".si-drawer-metric-card")?.textContent).toContain("缺货");
    expect(drawer.textContent).not.toContain("$");
    const pills = within(drawer).getByRole("list", { name: "子 SKU 价格与库存" });
    expect(pills.querySelector(".si-child-sku-price")?.textContent).toBe(first > 0 ? first.toFixed(2) : "—");
    expect(within(drawer).getByText("当前价格", { exact: true }).closest(".si-drawer-metric-card")?.querySelector("strong")?.textContent).toBe(first > 0 ? first.toFixed(2) : "—");
    expect(within(pills).getAllByText("缺货")).toHaveLength(2);
  });
});
describe("合并后的产品管理表", () => {
  it("缩略图加载失败后更换地址会恢复图片", async () => {
    const { container, rerender } = render(<ProductThumbnail src="https://demo-store.example.test/broken.png" />);
    const image = container.querySelector("img")!;
    fireEvent.error(image);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByRole("img", { name: "暂无商品图片" })).toBeTruthy();

    const newSrc = "https://demo-store.example.test/valid.png";
    rerender(<ProductThumbnail src={newSrc} />);
    await waitFor(() => expect(container.querySelector("img")?.getAttribute("src")).toBe(newSrc));
    expect(screen.queryByRole("img", { name: "暂无商品图片" })).toBeNull();
  });

  it("产品管理每个可排序字段都按展示字段重排", () => {
    const makeSortableParent = (name: "alpha" | "zulu"): ProductView => {
      const values = name === "alpha"
        ? { sku: "DEMO-A", title: "Alpha 虚构商品", status: "in_stock" as const, days: 2, rate: 0.25, variants: 1, price: 20, category: "Alpha 分类", rating: 2 }
        : { sku: "DEMO-Z", title: "Zulu 虚构商品", status: "out_of_stock" as const, days: 12, rate: 0.85, variants: 4, price: 80, category: "Zulu 分类", rating: 4.8 };
      return makeProduct({
        handle: name, title: values.title, product_id: values.sku, row_kind: "parent", skus: [`${values.sku}-01`],
        stock_status: values.status, price_min: values.price, price_max: values.price, category: values.category, categories: [values.category],
        in_stock_variants: values.variants, variant_count: 5, rating: values.rating,
      });
    };
    const products = [makeSortableParent("zulu"), makeSortableParent("alpha")];
    const stocks = products.map((product) => {
      const isAlpha = product.handle === "alpha";
      return makeStock(product.product_id, isAlpha ? 20 : 80, {
        is_parent: true,
        stock_status: isAlpha ? "in_stock" : "out_of_stock",
        days_in_status: isAlpha ? 2 : 12,
        online_rate_30d: isAlpha ? 0.25 : 0.85,
        category: isAlpha ? "Alpha 分类" : "Zulu 分类",
        last_change_at: isAlpha ? "2026-11-01" : "2026-11-12",
      });
    });
    const rows = mergeProductAndStockRows(products, stocks, false);
    const sortableFields = ["sku", "product", "days_in_status", "online_rate_30d", "in_stock_variants", "price", "category", "last_change", "rating"];

    for (const field of sortableFields) {
      expect(sortRows(rows, { field, dir: "asc" }, productManagementSortValue).map((row) => row.product.handle), field)
        .toEqual(["alpha", "zulu"]);
    }

    // 父 SKU 库存状态按子 SKU 聚合：有任意子 SKU 有货即为有货，全部缺货才为缺货
    const oosZulu = makeProduct({
      handle: "zulu", title: "Zulu 虚构商品", product_id: "DEMO-Z", row_kind: "parent", skus: ["DEMO-Z-01"],
      stock_status: "out_of_stock", in_stock_variants: 0, variant_count: 5,
    });
    const stockSortRows = mergeProductAndStockRows([oosZulu, products[1]!], stocks, false);
    expect(sortRows(stockSortRows, { field: "stock_status", dir: "asc" }, productManagementSortValue).map((row) => row.product.handle), "stock_status")
      .toEqual(["alpha", "zulu"]);
    expect(resolveRowStockStatus(rows[0]!)).toBe("in_stock");
    expect(resolveRowStockStatus(stockSortRows[0]!)).toBe("out_of_stock");
  });

  it("产品名称排序按真实标题值重排列", async () => {
    const products = [
      makeProduct({ handle: "sort-z", title: "Zulu 虚构商品", product_id: "DEMO-SORT-Z", row_kind: "single" }),
      makeProduct({ handle: "sort-a", title: "Alpha 虚构商品", product_id: "DEMO-SORT-A", row_kind: "single" }),
    ];
    await renderProductsPage({ products, parentStocks: [], stockRows: [] });
    const table = await screen.findByRole("table");
    fireEvent.click(within(table).getByRole("button", { name: "产品名称" }));

    await waitFor(() => expect(table.querySelector(".si-table tbody tr[data-row-id] .si-product-main-cell strong")?.textContent).toBe("Alpha 虚构商品"));
  });

  it("表格筛选条件直接内联展示并支持勾选仅关注分类", async () => {
    const setNarrow = mockProductsBreakpoint();
    const mockApi = await renderProductsPage();
    await screen.findByRole("table");
    const wideFilters = document.querySelector(".si-products-filter-wide") as HTMLElement;
    expect(document.querySelector(".si-products-filter-narrow")).toBeNull();
    for (const label of ["库存状态", "分类", "价格变动", "标签"]) {
      expect(within(wideFilters).getByRole("combobox", { name: label })).toBeTruthy();
    }
    const filters = within(wideFilters);
    const watched = filters.getByRole("checkbox", { name: "仅关注分类" });
    fireEvent.click(watched);
    await waitFor(() => expect(mockApi.inventory.listSkus).toHaveBeenLastCalledWith("demo", expect.objectContaining({
      filters: expect.objectContaining({ watched_only: true }),
    })));
    setNarrow(true);
    expect(document.querySelector(".si-products-filter-wide")).toBeNull();
    const narrowFilters = document.querySelector(".si-products-filter-narrow") as HTMLElement;
    expect(within(narrowFilters).getByRole("checkbox", { name: "仅关注分类" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(narrowFilters.querySelector('button[aria-haspopup="dialog"]')!);
    const popover = await screen.findByRole("dialog", { name: "更多产品筛选" });
    for (const label of ["价格变动", "商品来源", "标签"]) {
      expect(within(popover).getByRole("combobox", { name: label })).toBeTruthy();
    }
  });

  it("整列无值时默认隐藏并在列设置标注无数据，真实值不被标空", async () => {
    const empty = makeProduct({ handle: "demo-empty", title: "虚构无指标商品", product_id: "DEMOEMPTY", price_min: null, price_max: null, skus: ["DEMOEMPTY"] });
    await renderProductsPage({ products: [empty], parentStocks: [] });
    const table = await screen.findByRole("table");
    await within(table).findByText("虚构无指标商品", { selector: "strong" });
    expect(within(table).queryByRole("columnheader", { name: "有货变体" })).toBeNull();
    expect(within(table).queryByRole("columnheader", { name: "30 天在线率" })).toBeNull();
    expect(within(table).queryByRole("columnheader", { name: "价格" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "列设置" }));
    for (const label of ["有货变体 · 无数据", "30 天在线率 · 无数据", "价格 · 无数据", "最近变化 · 无数据", "评分 / 评价数 · 无数据"]) {
      expect(await screen.findByRole("checkbox", { name: label })).toBeTruthy();
    }
  });

  it("在线率与价格有真实值时不标记为无数据", async () => {
    await renderProductsPage();
    await screen.findByRole("table");
    fireEvent.click(screen.getByRole("button", { name: "列设置" }));
    expect(screen.queryByRole("checkbox", { name: "30 天在线率 · 无数据" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "价格 · 无数据" })).toBeNull();
  });

  it("五个非自明表头显示与 Core 口径一致的说明", async () => {
    await renderProductsPage();
    const table = await screen.findByRole("table");
    await within(table).findByText("虚构组合商品", { selector: "strong" });
    expect(within(table).getByRole("button", { name: "30 天在线率说明" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "列设置" }));
    for (const name of ["持续", "近 30 天趋势", "最近变化", "评分 / 评价数"]) {
      fireEvent.click(await screen.findByRole("checkbox", { name }));
    }
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    for (const name of ["持续", "近 30 天趋势", "最近变化", "评分 / 评价数"]) {
      expect(within(table).getByRole("button", { name: `${name}说明` })).toBeTruthy();
    }
  });
  it("使用项目表格外框，项目头不重复显示站点和同步时间", async () => {
    await renderProductsPage({ syncAt: "2026-11-12T10:00:00Z" });
    expect(await screen.findByRole("table")).toBeTruthy();
    const frame = document.querySelector(".si-page-frame-project.is-table");
    const header = frame?.querySelector(".si-page-frame-header .si-project-header-single");
    expect(header).toBeTruthy();
    expect(header?.textContent).not.toContain("demo-store.example.test");
    expect(header?.textContent).not.toContain("2026-11-12");
    expect(frame?.querySelector(".si-page-frame-body .si-products-page .si-tab-panel")).toBeTruthy();
  });

  it("摘要只使用真实契约字段；字段缺失或无业务日时显示明确空态", async () => {
    await renderProductsPage();
    expect(await screen.findByText("当前运行环境未提供产品管理摘要。")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "产品管理摘要" })).toBeNull();
  });

  it("没有业务日期时不展示摘要计数", async () => {
    await renderProductsPage({ productManagement: { ...productManagement, as_of: null } });
    expect(await screen.findByText("尚无产品管理业务日期，摘要暂不可用。")).toBeTruthy();
  });

  it("摘要点击请求 Core 同语义库存行、清理旧筛选，再点取消并同步 URL", async () => {
    const mockApi = await renderProductsPage({ productManagement, metricRows: { changed: [parentStock] } });
    expect(await screen.findByRole("group", { name: "产品管理摘要" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /今日变化/ }));
    await waitFor(() => expect(mockApi.inventory.listSkus).toHaveBeenLastCalledWith("demo", expect.objectContaining({ filters: expect.objectContaining({ parent_only: true, summary_metric: "changed", status: undefined }) })));
    expect(screen.getByTestId("current-location").textContent).toContain("summary_metric=changed");
    expect(within(screen.getByRole("group", { name: "产品管理摘要" })).getByRole("button", { name: /今日变化/ }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(screen.getByRole("group", { name: "产品管理摘要" })).getByRole("button", { name: /今日变化/ }));
    await waitFor(() => expect(screen.getByTestId("current-location").textContent).toBe("/p/demo/products"));
  });

  it("摘要深链刷新后恢复筛选，缺失或重复产品行时不显示错误结果", async () => {
    const mockApi = await renderProductsPage({ productManagement, metricRows: { in_stock: [parentStock] }, initialPath: "/p/demo/products?summary_metric=in_stock" });
    await waitFor(() => expect(mockApi.inventory.listSkus).toHaveBeenCalledWith("demo", expect.objectContaining({ filters: expect.objectContaining({ parent_only: true, summary_metric: "in_stock" }) })));
    expect(within(await screen.findByRole("group", { name: "产品管理摘要" })).getByRole("button", { name: /在线率/ }).getAttribute("aria-pressed")).toBe("true");
    expect(matchesFilteredStockRows(mergeProductAndStockRows([parent, parent], [parentStock], true), [parentStock])).toBe(false);
  });

  it("缺失产品行时不展示错误的库存筛选结果", async () => {
    await renderProductsPage({ productManagement, metricRows: { in_stock: [parentStock, makeStock("DEMO-MISSING", 18)] }, initialPath: "/p/demo/products?summary_metric=in_stock" });
    expect(await screen.findByText("产品与库存行尚未对齐")).toBeTruthy();
  });

  it("从摘要进入后搜索时不把本地搜索结果误报为库存行不一致", async () => {
    await renderProductsPage({ productManagement, metricRows: { in_stock: [parentStock] }, initialPath: "/p/demo/products?summary_metric=in_stock" });
    await screen.findByRole("group", { name: "产品管理摘要" });
    const input = screen.getByRole("searchbox", { name: "搜索产品与 SKU" }) as HTMLInputElement;
    input.focus();
    fireEvent.change(input, { target: { value: "不存在的虚构商品" } });
    expect(await screen.findByText("没有匹配的产品或 SKU")).toBeTruthy();
    expect(screen.queryByText("产品与库存行尚未对齐")).toBeNull();
    expect({ mounted: input.isConnected, focused: document.activeElement === input, value: input.value }).toEqual({ mounted: true, focused: true, value: "不存在的虚构商品" });
  });

  it("本地筛选每隔 100ms 输入 abc 时保持搜索框焦点和表格行", async () => {
    const mockApi = await renderProductsPage({ products: [{ ...parent, title: "abc 虚构组合商品" }, child] });
    const table = await screen.findByRole("region", { name: "products.merged 数据表" });
    const input = within(table).getByRole("searchbox", { name: "搜索产品与 SKU" }) as HTMLInputElement;
    await within(table).findByText("abc 虚构组合商品");
    const listCalls = vi.mocked(mockApi.products.list).mock.calls.length;
    input.focus();
    for (const value of ["a", "ab", "abc"]) {
      fireEvent.change(input, { target: { value } });
      expect({ mounted: input.isConnected, focused: document.activeElement === input, value: input.value }).toEqual({ mounted: true, focused: true, value });
      expect(within(table).queryByText("正在更新产品与库存…")).toBeNull();
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(table.isConnected).toBe(true);
    expect(within(table).getByText("abc 虚构组合商品")).toBeTruthy();
    expect(within(table).queryByText("正在更新产品与库存…")).toBeNull();
    expect(document.activeElement).toBe(input);
    expect(vi.mocked(mockApi.products.list).mock.calls.length).toBe(listCalls);
  });

  it("历史不足的摘要项不显示虚构 0", async () => {
    await renderProductsPage({ productManagement: { ...productManagement, out_of_stock_7d_rows: null, fluctuating_30d_rows: null } });
    expect(await screen.findByText("历史数据不足，部分摘要指标暂不可用。")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /长期缺货/ })).toBeNull();
  });
  it("从文章深链带入搜索词，只自动打开一次对应子 SKU 的父商品", async () => {
    await renderProductsPage({ initialPath: "/p/demo/products?q=DEMO001A02&sku=DEMO001A02" });
    const dialog = await screen.findByRole("dialog", { name: parent.title });
    expect(within(dialog).getByText("SKU " + parent.product_id)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "关闭抽屉" }));
    expect((await screen.findByRole("searchbox", { name: "搜索产品与 SKU" }) as HTMLInputElement).value).toBe("DEMO001A02");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("无 Feed 自动采集已配置时不提示商品来源未配置", async () => {
    await renderProductsPage({ feedlessCollection: true });
    const help = await screen.findByRole("button", { name: "来源说明" });
    expect(screen.queryByText("无 Feed 自动采集已启用")).toBeNull();
    fireEvent.focus(help);
    expect(await screen.findByText(/无 Feed 自动采集已启用/)).toBeTruthy();
    expect(screen.queryByText(/未配置商品来源|每日库存同步未启用/)).toBeNull();
  }, 15_000);

  it("项目头不重复显示侧栏已有的同步时间", async () => {
    await renderProductsPage({ syncAt: new Date(2026, 10, 8, 17, 0).toISOString() });

    expect(await screen.findByRole("table")).toBeTruthy();
    expect(document.querySelector(".si-project-header-sync")).toBeNull();
    expect(screen.queryByText(/最近同步|11-08 17:00/)).toBeNull();
    expect(screen.queryByText(/今天/)).toBeNull();
  }, 15_000);

  it("保留旧库存路径重定向到合并后的产品管理页", async () => {
    await renderProductsPage({ initialPath: "/p/demo/inventory?stock=out_of_stock#sku-42" });

    expect((await screen.findByTestId("current-location")).textContent).toBe("/p/demo/products?stock=out_of_stock#sku-42");
    expect(await screen.findByRole("table")).toBeTruthy();
  });

  it("默认仅显示父 SKU，切换后显示子 SKU", async () => {
    const mockApi = await renderProductsPage();
    const table = await screen.findByRole("table");
    const headers = within(table).getAllByRole("columnheader");
    expect(headers[0]?.textContent).toContain("SKU");
    expect(headers[0]?.classList.contains("is-sticky-left")).toBe(true);
    expect(headers[0]?.style.left).toBe("0px");
    expect(headers[1]?.textContent).toContain("产品名称");
    expect(headers[1]?.classList.contains("is-sticky-left")).toBe(true);
    await within(table).findByText("虚构组合商品", { selector: "strong" });
    const parentRow = screen.getByText("虚构组合商品", { selector: "strong" }).closest("tr")!;
    expect(parentRow.querySelector(".si-product-sku")?.textContent).toBe("DEMO001A");
    expect(parentRow.querySelector("td:first-child .si-product-sku")?.textContent).toBe("DEMO001A");
    expect(parentRow.querySelector("td:first-child")?.classList.contains("is-sticky-left")).toBe(true);
    expect(parentRow.querySelector("td:first-child")?.getAttribute("style")).toContain("left: 0px");
    expect(parentRow.querySelector("td:nth-child(2)")?.classList.contains("is-sticky-left")).toBe(true);
    expect(parentRow.querySelector("td:nth-child(2)")?.getAttribute("style")).toContain("left:");
    expect(parentRow.querySelector(".si-product-main-copy")?.textContent).toBe("虚构组合商品");
    expect(parentRow.querySelector(".si-product-main-copy strong")?.getAttribute("title")).toBe("虚构组合商品");
    expect(findCell(parentRow, "产品名称")).toBe(parent.title);
    expect(findCell(parentRow, "有货变体")).toBe("1/2");
    expect(parentRow.querySelector("td:nth-child(2)")?.textContent).not.toContain("DEMO001A");
    fireEvent.click(screen.getByRole("button", { name: "列设置" }));
    expect(screen.getByRole("checkbox", { name: "SKU" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("checkbox", { name: "产品名称" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(within(table).queryByText("虚构组合商品子款", { selector: "strong" })).toBeNull();
    expect(screen.getByRole("group", { name: "SKU 展示模式" })).toBeTruthy();
    expect(mockApi.products.list).toHaveBeenCalledWith("demo", expect.objectContaining({ filters: expect.objectContaining({ parent_only: true }) }));

    fireEvent.click(screen.getByRole("button", { name: "显示子 SKU" }));
    await within(table).findByText("虚构组合商品子款", { selector: "strong" });
    const childRow = screen.getByText("虚构组合商品子款", { selector: "strong" }).closest("tr")!;
    expect(within(childRow).getByText("父 DEMO001A")).toBeTruthy();
    expect(childRow.querySelector("td:first-child .si-product-sku.is-child")?.textContent).toBe("DEMO001A01");
    expect(childRow.querySelector("td:first-child")?.classList.contains("is-sticky-left")).toBe(true);
    expect(childRow.querySelector("td:first-child")?.getAttribute("style")).toContain("left: 0px");
    expect(childRow.querySelector("td:nth-child(2)")?.textContent).not.toContain("DEMO001A01");
    await waitFor(() => expect(mockApi.products.list).toHaveBeenLastCalledWith("demo", expect.objectContaining({ filters: expect.objectContaining({ parent_only: undefined }) })));
  });

  it("无需 ERP 快照也可以从页头复制当前项目库存与调价简报", async () => {
    const mockApi = await renderProductsPage();
    const copy = vi.spyOn(mockApi.shell, "copyText");
    fireEvent.click(await screen.findByRole("button", { name: "复制指令" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "库存与调价简报" }));
    await waitFor(() => expect(copy).toHaveBeenCalledWith(expect.stringContaining("库存与调价简报")));
    expect(copy.mock.calls[0]?.[0]).toContain("项目路径：");
  });

  it("分组状态同步切换视角、透传查询并按行类型过滤单品", async () => {
    const setNarrow = mockProductsBreakpoint();
    const single = makeProduct({ handle: "solo", title: "独立款", product_id: "SOLO", row_kind: "single", skus: ["SOLO"] });
    const api = await renderProductsPage({ products: [parent, single, child] });
    await screen.findByText("独立款");
    for (const [role, label, expected] of [
      ["parent", "聚合父商品", parent.title], ["child", "已归组子 SKU", "父 DEMO001A"], ["single", "未归组单品", "独立款"],
    ] as const) {
      const select = within(document.querySelector<HTMLElement>(".si-products-filter-wide")!).getByRole("combobox", { name: "分组状态" });
      fireEvent.click(select);
      fireEvent.click(await screen.findByRole("option", { name: label }));
      await waitFor(() => expect(api.products.list).toHaveBeenLastCalledWith("demo", expect.objectContaining({
        filters: expect.objectContaining({ family_role: role, parent_only: role === "parent" || undefined }),
      })));
      expect(await screen.findByText(expected)).toBeTruthy();
      expect(screen.getAllByRole("button", { name: /^查看 .* 详情$/ })).toHaveLength(1);
      setNarrow(true);
      expect(screen.getByText("更多筛选 · 1")).toBeTruthy();
      setNarrow(false);
    }
  }, 15_000);

  it("跨 handle 父商品概况沿用聚合标题、变体数和价格区间", async () => {
    await renderProductsPage({ detail: { product: { ...child, variant_count: 1 }, skus: [], variants: [], details: null, seo: null } });
    fireEvent.click(await screen.findByRole("button", { name: "查看 DEMO001A 详情" }));
    const drawer = within(await screen.findByRole("dialog", { name: parent.title }));
    expect(await drawer.findByText("变体 2")).toBeTruthy();
    expect(drawer.getByText(parent.title, { selector: "strong" })).toBeTruthy();
    expect(drawer.getByText("20.00–40.00")).toBeTruthy();
  });

  it("已下架归入库存状态列，名称列仍只显示图片与名称", async () => {
    const removed = makeProduct({ handle: "demo-removed", title: "虚构下架商品", product_id: "DEMOREMOVED", skus: ["DEMOREMOVED"], status: "removed" });
    await renderProductsPage({ products: [removed], parentStocks: [], stockRows: [] });
    const table = await screen.findByRole("table");
    const row = (await within(table).findByText("虚构下架商品", { selector: "strong" })).closest("tr")!;
    expect(findCell(row, "库存状态")).toBe("已下架");
    expect(row.querySelector(".si-product-main-copy")?.textContent).toBe("虚构下架商品");
  });

  it("各列按内容对齐，链接和操作列保持紧凑固定宽度", async () => {
    await renderProductsPage();
    const table = await screen.findByRole("table");
    fireEvent.click(screen.getByRole("button", { name: "列设置" }));
    for (const name of ["持续", "近 30 天趋势", "分类", "最近变化", "评分 / 评价数", "链接"]) {
      fireEvent.click(screen.getByRole("checkbox", { name: name }));
    }
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    const headers = within(table).getAllByRole("columnheader");
    const cells = (await within(table).findByText("虚构组合商品", { selector: "strong" })).closest("tr")!.querySelectorAll("td");
    for (const name of ["SKU", "产品名称", "库存状态", "近 30 天趋势", "分类", "最近变化"]) {
      const index = headers.findIndex((header) => header.textContent?.includes(name));
      expect(headers[index]?.style.textAlign).toBe("left");
      expect(cells[index]?.style.textAlign).toBe("left");
    }
    for (const name of ["持续", "30 天在线率", "有货变体", "价格", "评分 / 评价数"]) {
      const index = headers.findIndex((header) => header.textContent?.includes(name));
      expect(headers[index]?.style.textAlign).toBe("right");
      expect(cells[index]?.style.textAlign).toBe("right");
    }
    for (const name of ["链接", "操作"]) {
      const index = headers.findIndex((header) => header.textContent?.includes(name));
      expect(headers[index]?.style.textAlign).toBe("center");
      expect(cells[index]?.style.textAlign).toBe("center");
    }
    const tableWidth = Number.parseFloat(table.style.width);
    const widths = [...table.querySelectorAll("colgroup col")].map((column) => Number.parseFloat((column as HTMLTableColElement).style.width) * tableWidth / 100);
    expect(widths[headers.findIndex(header => header.textContent === "SKU")]).toBeCloseTo(196);
    expect(widths[headers.findIndex((header) => header.textContent?.includes("近 30 天趋势"))]).toBeGreaterThanOrEqual(202);
    expect(widths[headers.findIndex((header) => header.textContent?.includes("链接"))]).toBeCloseTo(68);
    expect(widths[headers.findIndex((header) => header.textContent?.includes("操作"))]).toBeCloseTo(64);
  });

  it("开启 30 天趋势列时，父子行都在独立列显示比例和真实趋势", async () => {
    await renderProductsPage({
      parentStocks: [makeStock("DEMO001A", 20, { is_parent: true, online_rate_30d: 0.5, history_30d: "io".repeat(15) })],
      stockRows: [
        makeStock("DEMO001A", 20, { is_parent: true, online_rate_30d: 0.5, history_30d: "io".repeat(15) }),
        makeStock("DEMO001A01", 27, { parent_sku: "DEMO001A", online_rate_30d: 0.8, history_30d: "---------u" + "i".repeat(16) + "o".repeat(4) }),
      ],
    });
    const table = await screen.findByRole("table");
    fireEvent.click(screen.getByRole("button", { name: "列设置" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "近 30 天趋势" }));
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    const headers = within(table).getAllByRole("columnheader").map((header) => header.textContent?.trim());
    expect(headers.indexOf("近 30 天趋势")).toBe(headers.indexOf("30 天在线率") + 1);
    const parentRow = (await within(table).findByText("虚构组合商品", { selector: "strong" })).closest("tr")!;
    expect(findCell(parentRow, "30 天在线率")).toBe("50%");
    expect(parentRow.querySelector(".si-status-cells")?.getAttribute("aria-label")).toContain("有货、缺货");
    expect(parentRow.querySelectorAll(".si-status-cells svg rect")).toHaveLength(30);
    expect(parentRow.querySelector(".si-status-cells")?.closest(".si-cell-1")?.getAttribute("title")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "显示子 SKU" }));
    const childRow = (await within(table).findByText("虚构组合商品子款", { selector: "strong" })).closest("tr")!;
    expect(findCell(childRow, "30 天在线率")).toBe("80%");
    expect(childRow.querySelector(".si-status-cells")?.getAttribute("aria-label")).toContain("有货、缺货");
    expect(childRow.querySelector(".si-status-cells")?.closest(".si-cell-1")?.getAttribute("title")).toBeNull();
    expect(table.querySelector('[title*="---------"]')).toBeNull();
  });

  it("链接列仅显示有提示的图标按钮，并打开对应商品页", async () => {
    const mockApi = await renderProductsPage();
    mockApi.shell.openExternal = vi.fn().mockResolvedValue(undefined);
    const table = await screen.findByRole("table");
    await within(table).findByText("虚构组合商品", { selector: "strong" });
    fireEvent.click(screen.getByRole("button", { name: "列设置" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "链接" }));
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    const button = await within(table).findByRole("button", { name: "打开 虚构组合商品 商品页" });
    expect(button.getAttribute("title")).toBe("打开 虚构组合商品 商品页");
    expect(button.textContent).toBe("");
    fireEvent.click(button);
    await waitFor(() => expect(mockApi.shell.openExternal).toHaveBeenCalledWith(parent.url));
  });

  it("父 SKU 价格显示范围，子 SKU 显示自己的价格且只在父行显示有货变体数", async () => {
    await renderProductsPage();
    const table = await screen.findByRole("table");
    const parentRow = (await within(table).findByText("虚构组合商品", { selector: "strong" })).closest("tr")!;
    expect(findCell(parentRow, "价格")).toBe("20.00–40.00");
    expect(findCell(parentRow, "有货变体")).toBe("1/2");
    expect(findCell(parentRow, "评分 / 评价数")).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "列设置" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "评分 / 评价数" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "最近变化" }));
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(findCell(parentRow, "评分 / 评价数")).toBe("4.8 · 23"));
    expect(findCell(parentRow, "最近变化")).toContain("stock_change");
    expect(within(table).queryByText("30 天销量")).toBeNull();
    expect(within(table).queryByText("30 天销售额")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "显示子 SKU" }));
    const childRow = (await within(table).findByText("虚构组合商品子款", { selector: "strong" })).closest("tr")!;
    expect(findCell(childRow, "价格")).toBe("27.00");
    expect(findCell(childRow, "有货变体")).toBe("—");
  });

  it("缺少任一产品变体计数时显示破折号，不拿 SKU 分组数代替", () => {
    const missingVariantCount = makeProduct({ handle: "demo-missing-count", title: "虚构缺少计数产品", row_kind: "parent", variant_count: null, in_stock_variants: 2 });
    const missingStockCount = makeProduct({ handle: "demo-missing-stock", title: "虚构缺少有货计数产品", row_kind: "parent", variant_count: 3, in_stock_variants: null });
    const base = { id: "test", sku: "DEMO001A", stock: parentStock };
    expect(formatInStockVariants({ ...base, product: parent, kind: "parent" })).toBe("1/2");
    expect(formatInStockVariants({ ...base, product: missingVariantCount, kind: "parent" })).toBe("—");
    expect(formatInStockVariants({ ...base, product: missingStockCount, kind: "parent" })).toBe("—");
    expect(formatInStockVariants({ ...base, product: parent, kind: "child" })).toBe("—");
  });

  it("行详情使用共享分段并可切换概况、变体库存和历史", async () => {
    const variants = childStocks.map((stock) => ({
      sku: stock.sku,
      title: stock.variant_title ?? "虚构款式",
      stock_status: stock.stock_status,
      since: stock.since,
      days_in_status: stock.days_in_status,
      price: stock.price,
      history_30d: stock.history_30d,
      online_rate_30d: stock.online_rate_30d,
    }));
    const detail: ProductFull = { product: parent, skus: [], details: null, seo: null, variants };
    await renderProductsPage({ detail });
    const table = await screen.findByRole("table");
    await within(table).findByText("虚构组合商品", { selector: "strong" });
    fireEvent.click(screen.getByRole("button", { name: "查看 DEMO001A 详情" }));

    const drawer = await screen.findByRole("dialog");
    await within(drawer).findByRole("heading", { name: "SEO 与 Google 收录" });
    expect(within(drawer).getByRole("group", { name: "产品详情分段" })).toBeTruthy();
    fireEvent.click(within(drawer).getByRole("button", { name: "变体库存" }));
    const variantTable = await within(drawer).findByRole("table");
    expect(within(drawer).queryByRole("heading", { name: /变体库存/ })).toBeNull();
    expect(within(variantTable).getAllByRole("columnheader")[0]?.classList.contains("is-sticky-left")).toBe(true);
    fireEvent.click(within(drawer).getByRole("button", { name: "价格与库存监控" }));
    expect(await within(drawer).findByRole("heading", { name: "价格监控" })).toBeTruthy();
    expect(within(drawer).getByRole("combobox", { name: "价格历史 SKU" })).toBeTruthy();
  });

  it("变体库存按标题排序后应改变行顺序", async () => {
    const variants = childStocks.map((stock, index) => ({
      sku: stock.sku,
      title: index === 0 ? "Zulu 虚构变体" : "Alpha 虚构变体",
      stock_status: stock.stock_status,
      since: stock.since,
      days_in_status: stock.days_in_status,
      price: stock.price,
      history_30d: stock.history_30d,
      online_rate_30d: stock.online_rate_30d,
    }));
    const detail: ProductFull = { product: parent, skus: [], details: null, seo: null, variants };
    await renderProductsPage({ detail });
    const productTable = await screen.findByRole("table");
    await within(productTable).findByText("虚构组合商品", { selector: "strong" });
    fireEvent.click(screen.getByRole("button", { name: "查看 DEMO001A 详情" }));
    const drawer = await screen.findByRole("dialog");
    fireEvent.click(await within(drawer).findByRole("button", { name: "变体库存" }));
    const variantTable = await within(drawer).findByRole("table");
    fireEvent.click(within(variantTable).getByRole("button", { name: "变体" }));

    await waitFor(() => expect(variantTable.querySelector(".si-table tbody tr[data-row-id]")?.textContent).toContain("Alpha 虚构变体"));
  });

  it("变体库存按 SKU 降序后应反转行顺序", async () => {
    const variants = childStocks.map((stock) => ({
      sku: stock.sku,
      title: stock.variant_title ?? "虚构变体",
      stock_status: stock.stock_status,
      since: stock.since,
      days_in_status: stock.days_in_status,
      price: stock.price,
      history_30d: stock.history_30d,
      online_rate_30d: stock.online_rate_30d,
    }));
    const detail: ProductFull = { product: parent, skus: [], details: null, seo: null, variants };
    await renderProductsPage({ detail });
    const productTable = await screen.findByRole("table");
    await within(productTable).findByText("虚构组合商品", { selector: "strong" });
    fireEvent.click(screen.getByRole("button", { name: "查看 DEMO001A 详情" }));
    const drawer = await screen.findByRole("dialog");
    fireEvent.click(await within(drawer).findByRole("button", { name: "变体库存" }));
    const variantTable = await within(drawer).findByRole("table");
    const skuHeader = within(variantTable).getByRole("button", { name: "SKU" });
    fireEvent.click(skuHeader);
    fireEvent.click(skuHeader);

    await waitFor(() => expect(variantTable.querySelector(".si-table tbody tr[data-row-id]")?.textContent).toContain("DEMO001A02"));
  });

  it("变体库存状态、持续天数和在线率排序都会改变行序", async () => {
    const firstStock = childStocks[0]!;
    const secondStock = childStocks[1]!;
    const variants = [
      { sku: firstStock.sku, title: "Zulu 虚构变体", stock_status: "out_of_stock" as const, since: firstStock.since, days_in_status: 10, price: 27, history_30d: firstStock.history_30d, online_rate_30d: 0.8 },
      { sku: secondStock.sku, title: "Alpha 虚构变体", stock_status: "in_stock" as const, since: secondStock.since, days_in_status: 2, price: 40, history_30d: secondStock.history_30d, online_rate_30d: 0.2 },
    ];
    const detail: ProductFull = { product: parent, skus: [], details: null, seo: null, variants };
    const variantStocks = [
      makeStock("DEMO001A01", 27, { parent_sku: "DEMO001A", stock_status: "out_of_stock", days_in_status: 10, online_rate_30d: 0.8 }),
      makeStock("DEMO001A02", 40, { parent_sku: "DEMO001A", stock_status: "in_stock", days_in_status: 2, online_rate_30d: 0.2 }),
    ];
    await renderProductsPage({ detail, stockRows: [parentStock, ...variantStocks] });
    const productTable = await screen.findByRole("table");
    await within(productTable).findByText("虚构组合商品", { selector: "strong" });
    fireEvent.click(screen.getByRole("button", { name: "查看 DEMO001A 详情" }));
    const drawer = await screen.findByRole("dialog");
    fireEvent.click(await within(drawer).findByRole("button", { name: "变体库存" }));
    const variantTable = await within(drawer).findByRole("table");
    const expectedFirstSku = [
      ["库存", "DEMO001A02"],
      ["持续", "DEMO001A02"],
      ["30 天在线率", "DEMO001A02"],
    ] as const;

    for (const [header, expectedSku] of expectedFirstSku) {
      fireEvent.click(within(variantTable).getByRole("button", { name: header }));
      await waitFor(() => expect(variantTable.querySelector(".si-table tbody tr[data-row-id]")?.textContent).toContain(expectedSku));
    }
    expect(within(variantTable).queryByRole("button", { name: "近 30 天" })).toBeNull();
  });

  it("保留趋势抽屉，并把今日日报与标签管理收在更多菜单", async () => {
    await renderProductsPage();
    fireEvent.click(await screen.findByRole("button", { name: "更多操作" }));
    expect(await screen.findByRole("menuitem", { name: "趋势与分类在线率" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "导出 CSV" })).toBeTruthy();
    expect(await screen.findByRole("menuitem", { name: "查看今日日报" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "标签管理" })).toBeTruthy();
  });

  it("只有当前 ERP 范围有快照时才显示入口，并展示正式快照摘要", async () => {
    await renderProductsPage();
    fireEvent.click(await screen.findByRole("button", { name: "更多操作" }));
    expect(screen.queryByRole("menuitem", { name: "ERP 销量与库存" })).toBeNull();
    resetTestApiOverrides();
    cleanup();

    const snapshot: ErpSnapshot = {
      scope: { brand: "DEMO", shop: "DEMO-STORE", country: "US" },
      synced_at: "2026-12-16T04:00:00.000Z",
      from: "2026-11-16",
      to: "2026-12-16",
      rows: [
        { sku: "DEMO001A", erp_sku: "ERP-DEMO001", sales_30d: 0, stock_status: "Available", match: "matched" },
        { sku: "DEMO002A", erp_sku: null, sales_30d: null, stock_status: null, match: "unmatched" },
      ],
    };
    const mismatchApi = await renderProductsPage({ erpSnapshot: snapshot, erpStatusScope: { ...snapshot.scope, shop: "OTHER-STORE" } });
    fireEvent.click(await screen.findByRole("button", { name: "更多操作" }));
    expect(screen.queryByRole("menuitem", { name: "ERP 销量与库存" })).toBeNull();
    expect(mismatchApi.erp?.snapshot).toHaveBeenCalledWith("demo");
    cleanup();
    resetTestApiOverrides();

    const mockApi = await renderProductsPage({ erpSnapshot: snapshot });
    fireEvent.click(await screen.findByRole("button", { name: "更多操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "ERP 销量与库存" }));
    const drawer = await screen.findByRole("dialog", { name: "ERP 销量与库存" });
    expect(within(drawer).getByText(/2026-11-16 至 2026-12-16/)).toBeTruthy();
    expect(within(drawer).getByText(/DEMO \/ DEMO-STORE \/ US/)).toBeTruthy();
    expect(mockApi.erp?.snapshot).toHaveBeenCalledWith("demo");
  });

  it("ERP 批量映射部分成功时由页面只发一次汇总通知，并保留待核对输入", async () => {
    const scope = { brand: "DEMO", shop: "DEMO-STORE", country: "US" };
    const snapshot: ErpSnapshot = {
      scope, synced_at: "2026-12-16T04:00:00.000Z", from: "2026-11-16", to: "2026-12-16",
      rows: [
        { sku: "DEMO-WEB-101", erp_sku: null, sales_30d: null, stock_status: null, match: "unmatched" },
        { sku: "DEMO-WEB-202", erp_sku: null, sales_30d: null, stock_status: null, match: "unmatched" },
        { sku: "DEMO-WEB-303", erp_sku: null, sales_30d: null, stock_status: null, match: "unmatched" },
      ],
    };
    const readback: ErpSnapshot = {
      ...snapshot,
      rows: [
        { sku: "DEMO-WEB-101", erp_sku: "DEMO-ERP-101", sales_30d: 3, stock_status: "Available", match: "matched", mapping_confirmation: { status: "confirmed" } },
        { sku: "DEMO-WEB-202", erp_sku: null, sales_30d: null, stock_status: null, match: "unmatched", mapping_confirmation: { status: "needs_review", reason: "source_unverifiable" } },
        { sku: "DEMO-WEB-303", erp_sku: null, sales_30d: null, stock_status: null, match: "unmatched" },
      ],
    };
    let nextReadback = snapshot;
    let syncResponse = readback;
    let failNextSync = false;
    const mockApi = await renderProductsPage({ erpSnapshot: snapshot });
    mockApi.erp!.sync = vi.fn(async () => {
      if (failNextSync) throw new Error("synthetic ERP sync failure");
      nextReadback = syncResponse;
      return nextReadback;
    });
    mockApi.erp!.snapshot = vi.fn(async () => nextReadback);
    fireEvent.click(await screen.findByRole("button", { name: "更多操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "ERP 销量与库存" }));
    const drawer = await screen.findByRole("dialog", { name: "ERP 销量与库存" });
    fireEvent.click(await within(drawer).findByRole("checkbox", { name: "核对 DEMO-WEB-101" }));
    fireEvent.click(await within(drawer).findByRole("checkbox", { name: "核对 DEMO-WEB-202" }));
    const firstInput = await within(drawer).findByRole("textbox", { name: "手工 ERP SKU（DEMO-WEB-101）" });
    for (const [index, character] of Array.from("DEMO-ERP-101").entries()) {
      fireEvent.change(firstInput, { target: { value: `DEMO-ERP-101`.slice(0, index + 1) } });
      expect(document.body.contains(firstInput), `input remains mounted after character ${character}`).toBe(true);
      expect(within(drawer).getByRole("textbox", { name: "手工 ERP SKU（DEMO-WEB-101）" })).toBe(firstInput);
    }
    fireEvent.change(await within(drawer).findByRole("textbox", { name: "手工 ERP SKU（DEMO-WEB-202）" }), { target: { value: "DEMO-ERP-202" } });
    fireEvent.click(within(drawer).getByRole("button", { name: "确认并同步（2 条）" }));
    const confirm = await screen.findByRole("dialog", { name: "确认并同步 ERP 映射" });
    fireEvent.click(within(confirm).getByRole("button", { name: "确认并同步" }));
    const notification = await screen.findByText("已确认 1 条；1 条仍需核对，输入已保留。");
    expect(notification).toBeTruthy();
    expect(screen.getAllByText("已确认 1 条；1 条仍需核对，输入已保留。")).toHaveLength(1);
    expect((within(drawer).getByRole("textbox", { name: "手工 ERP SKU（DEMO-WEB-202）" }) as HTMLInputElement).value).toBe("DEMO-ERP-202");
    expect(within(drawer).getByText("当前来源无法核实，待核对")).toBeTruthy();

    syncResponse = { ...readback, rows: [readback.rows[0]!, { ...readback.rows[1]!, erp_sku: "DEMO-ERP-202", sales_30d: 2, match: "matched", mapping_confirmation: { status: "confirmed" } }, readback.rows[2]!] };
    fireEvent.click(within(drawer).getByRole("button", { name: "确认并同步（1 条）" }));
    const retryConfirm = await screen.findByRole("dialog", { name: "确认并同步 ERP 映射" });
    fireEvent.click(within(retryConfirm).getByRole("button", { name: "确认并同步" }));
    expect(await screen.findByText("已确认 1 条 ERP 映射。")).toBeTruthy();
    expect(screen.getAllByText("已确认 1 条 ERP 映射。")).toHaveLength(1);

    failNextSync = true;
    fireEvent.click(await within(drawer).findByRole("checkbox", { name: "核对 DEMO-WEB-303" }));
    fireEvent.change(await within(drawer).findByRole("textbox", { name: "手工 ERP SKU（DEMO-WEB-303）" }), { target: { value: "DEMO-ERP-303" } });
    fireEvent.click(within(drawer).getByRole("button", { name: "确认并同步（1 条）" }));
    const failedConfirm = await screen.findByRole("dialog", { name: "确认并同步 ERP 映射" });
    fireEvent.click(within(failedConfirm).getByRole("button", { name: "确认并同步" }));
    const failure = await screen.findByText("ERP 映射同步或回读失败，输入已保留供修正。");
    expect(failure).toBeTruthy();
    expect(screen.getAllByText("ERP 映射同步或回读失败，输入已保留供修正。")).toHaveLength(1);
    expect((within(drawer).getByRole("textbox", { name: "手工 ERP SKU（DEMO-WEB-303）" }) as HTMLInputElement).value).toBe("DEMO-ERP-303");
  });

  it("ERP 抽屉先排序再分页，第二页显示下一段合成结果", async () => {
    const snapshot: ErpSnapshot = {
      scope: { brand: "DEMO", shop: "DEMO-STORE", country: "US" },
      synced_at: "2026-12-16T04:00:00.000Z",
      from: "2026-11-16",
      to: "2026-12-16",
      rows: Array.from({ length: 55 }, (_, index) => ({
        sku: `DEMO-WEB-${String(index).padStart(3, "0")}`,
        erp_sku: `DEMO-ERP-${String(index).padStart(3, "0")}`,
        sales_30d: index,
        stock_status: "Available",
        match: "matched" as const,
      })),
    };
    await renderProductsPage({ erpSnapshot: snapshot });
    fireEvent.click(await screen.findByRole("button", { name: "更多操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "ERP 销量与库存" }));
    const drawer = await screen.findByRole("dialog", { name: "ERP 销量与库存" });
    const table = await within(drawer).findByRole("table");
    expect(within(table).getByText("DEMO-WEB-000")).toBeTruthy();
    expect(within(table).queryByText("DEMO-WEB-050")).toBeNull();
    const salesSort = within(table).getByRole("button", { name: "30 天销量" });
    fireEvent.click(salesSort);
    fireEvent.click(salesSort);
    await waitFor(() => {
      expect(within(table).getByText("DEMO-WEB-054")).toBeTruthy();
      expect(within(table).queryByText("DEMO-WEB-000")).toBeNull();
    });
    fireEvent.click(within(drawer).getByRole("button", { name: "下一页" }));
    await waitFor(() => {
      expect(within(table).getByText("DEMO-WEB-004")).toBeTruthy();
      expect(within(table).queryByText("DEMO-WEB-054")).toBeNull();
    });
  });

  it("自动模式优先于旧开关，抽屉显示结构依据、未归组原因与设置入口", async () => {
    const mock = await renderProductsPage({ groupingMode: "auto", groupingEnabled: false });
    const families = vi.spyOn(mock.sku!, "previewFamilies");
    await screen.findByRole("table");
    expect(screen.queryByText("父 SKU 分组尚未启用")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "更多操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "SKU 父子规则预览与设置" }));
    const drawer = within(await screen.findByRole("dialog", { name: "SKU 父子规则预览" }));
    expect(drawer.getByText("自动识别")).toBeTruthy();
    expect(await drawer.findAllByText("Feed 变体组")).toHaveLength(2);
    expect(drawer.getByText("标题前缀识别")).toBeTruthy();
    expect(drawer.getByText("示例与手动指定")).toBeTruthy();
    expect(drawer.getByText("示例指定")).toBeTruthy();
    expect(drawer.getByText("标题前缀")).toBeTruthy();
    expect(drawer.getByText(/示例杯 · DEMO-A/)).toBeTruthy();
    expect(drawer.getAllByText("独立单品").length).toBeGreaterThan(0);
    expect(drawer.getByText("页面发现暂不处理").parentElement?.textContent).toContain("7 个");
    expect(drawer.getByText("页面发现产品（暂不处理）")).toBeTruthy();
    const pages = within(drawer.getByRole("list", { name: "页面发现产品" }));
    expect(pages.getAllByText("暂不处理")).toHaveLength(6);
    expect(pages.getByText("DEMO-PAGE-01")).toBeTruthy();
    expect(drawer.queryByText("DEMO-PAGE-07")).toBeNull();
    expect(families).toHaveBeenCalledWith("demo", expect.objectContaining({ mode: "auto", enabled: false }));
    fireEvent.click(drawer.getByRole("button", { name: "前往设置修改规则" }));
    await waitFor(() => expect(screen.getByTestId("current-location").textContent).toBe("/p/demo/settings/config?section=sku-grouping"));
  }, 15_000);

  it("分组未启用时只显示一份提示，规则预览仍有单独入口", async () => {
    await renderProductsPage({ groupingEnabled: false });
    expect(await screen.findByText("父 SKU 分组尚未启用")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "更多操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "SKU 父子规则预览与设置" }));
    expect(await screen.findByRole("dialog", { name: "SKU 父子规则预览" })).toBeTruthy();
    expect(screen.getAllByText("父 SKU 分组尚未启用")).toHaveLength(1);
  });

  it("抽屉收敛为概况、变体库存与价格与库存监控，移除未完成的 SKU 简报与父子归并建议", async () => {
    const detail: ProductFull = { product: parent, skus: [], details: null, seo: null, variants: [] };
    await renderProductsPage({ detail });
    fireEvent.click(await screen.findByRole("button", { name: "查看 DEMO001A 详情" }));
    const drawer = await screen.findByRole("dialog");
    expect(await within(drawer).findByRole("button", { name: "价格与库存监控" })).toBeTruthy();
    expect(within(drawer).queryByRole("button", { name: "SKU 简报" })).toBeNull();
    expect(within(drawer).queryByRole("button", { name: "父子归并建议" })).toBeNull();
  }, 15_000);

  it("价格与库存监控内置近期变更记录加载与空态", async () => {
    const detail: ProductFull = { product: parent, skus: [], details: null, seo: null, variants: [] };
    const mockApi = await renderProductsPage({ detail });
    let finish!: (value: Awaited<ReturnType<NonNullable<typeof mockApi.products.changes>>>) => void;
    mockApi.products.changes = vi.fn(() => new Promise<Awaited<ReturnType<NonNullable<typeof mockApi.products.changes>>>>((resolve) => { finish = resolve; }));
    fireEvent.click(await screen.findByRole("button", { name: "查看 DEMO001A 详情" }));
    const drawer = await screen.findByRole("dialog");
    fireEvent.click(await within(drawer).findByRole("button", { name: "价格与库存监控" }));
    expect(await within(drawer).findByText(/正在加载查询结果/)).toBeTruthy();
    finish({ data: [], metadata: { sources: [], collected_at: null, missing_fields: [], quality: "complete", anomalies: [] } });
    expect(await within(drawer).findByText("此 SKU 暂无变更记录。")).toBeTruthy();
  }, 15_000);
});

describe("产品页每日同步保护提示", () => {
  it("GUARD_ABORTED 可直达对应运行记录", async () => {
    const mockApi = await renderProductsPage();
    mockApi.jobs.run = vi.fn(async () => ({ runId: "demo-guarded-daily" }));
    let finish: ((result: JobResult) => void) | undefined;
    mockApi.jobs.onFinished = vi.fn((callback) => { finish = callback; return () => undefined; });

    fireEvent.click(await screen.findByRole("button", { name: "立即同步" }));
    expect(await screen.findByText("正在启动库存同步…")).toBeTruthy();
    await waitFor(() => expect(finish).toBeTypeOf("function"));
    finish?.({ runId: "demo-guarded-daily", job: "daily", status: "failed", exitCode: EXIT.GUARD_ABORTED, summary: "商品消失比例保护已拦截本次同步" });

    expect(await screen.findByText("每日同步被商品消失比例保护拦截")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "查看运行记录" }));
    expect(screen.getByTestId("current-location").textContent).toBe("/p/demo/runs?run=demo-guarded-daily");
  });

  it("主表商品缩略图优先使用手动首图", async () => {
    const manualProduct = makeProduct({
      ...parent,
      image_url: "https://images.example.test/demo/legacy.jpg",
      feed_image_url: "https://images.example.test/demo/feed.jpg",
      manual_image_url: "https://images.example.test/demo/manual.jpg",
    });
    await renderProductsPage({ products: [manualProduct] });
    const table = await screen.findByRole("table");
    expect(table.querySelector(".si-product-main-cell img")?.getAttribute("src")).toBe("https://images.example.test/demo/manual.jpg");
  });

  it("变体库存回退分支与历史抽屉回退分支统一渲染 InventoryHistoryCell 状态条", async () => {
    const fallbackVariant = {
      sku: "DEMO-VARIANT-ONLY",
      title: "仅变体快照款",
      stock_status: "in_stock" as const,
      since: "2026-11-08",
      days_in_status: 5,
      price: 29,
      history_30d: "i".repeat(25) + "o".repeat(5),
      online_rate_30d: 25 / 30,
    };
    const detail: ProductFull = { product: parent, skus: [], details: null, seo: null, variants: [fallbackVariant] };
    const mockApi = await renderProductsPage({ productManagement, stockRows: [parentStock], detail });
    mockApi.inventory.skuTimeline = undefined;

    fireEvent.click(await screen.findByRole("button", { name: "查看 DEMO001A 详情" }));
    const drawer = await screen.findByRole("dialog");
    fireEvent.click(await within(drawer).findByRole("button", { name: "变体库存" }));
    const variantTable = await within(drawer).findByRole("table");
    expect(variantTable.querySelector(".si-status-cells-text")).toBeNull();
    expect(variantTable.querySelectorAll(".si-status-cells svg rect")).toHaveLength(30);

    fireEvent.click(within(drawer).getByRole("button", { name: "价格与库存监控" }));
    await waitFor(() => expect(drawer.querySelectorAll(".si-product-history .si-status-cells svg rect")).toHaveLength(30));
  });
});
