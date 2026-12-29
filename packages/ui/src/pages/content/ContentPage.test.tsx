// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import type { JobProgress, JobResult } from "@siteindex/shared";
import { resetTestApiOverrides, setTestApiOverrides } from "../../api";
import { createMockApi } from "../../mock";
import { ContentPage, blogColumns } from "../ContentPage";
import { ToastProvider } from "../../components";
import { analyticsForPage } from "../analytics/fixtures";

function SettingsRouteMarker() {
  const location = useLocation();
  return <output data-testid="settings-location">{location.pathname + location.search}</output>;
}

afterEach(() => {
  cleanup();
  resetTestApiOverrides();
  vi.unstubAllGlobals();
});

async function typeSearchAt100ms(input: HTMLInputElement, value: string) {
  for (const [index, character] of [...value].entries()) {
    fireEvent.change(input, { target: { value: value.slice(0, index + 1) } });
    expect(input.value).toBe(value.slice(0, index + 1));
    if (index < value.length - 1) await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function expectSearchSurfaceStable(table: HTMLElement, input: HTMLInputElement) {
  expect(table.isConnected).toBe(true);
  expect(table.contains(input)).toBe(true);
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("abc");
  expect(table.closest(".si-content-table-frame")?.querySelector(".si-query-loading")).toBeNull();
}

describe("ContentPage 博客重新抓取", () => {
  it.each([0, 300, 1000])("博客搜索延迟 %ims 时输入框保持挂载、焦点与 abc", async (delayMs) => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    const mockApi = createMockApi();
    const originalListBlog = mockApi.content.listBlog.bind(mockApi.content);
    let searchSettled = false;
    const listBlog = vi.fn(async (projectId, query) => {
      if (query.search) {
        if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
        const result = await originalListBlog(projectId, query);
        searchSettled = true;
        return result;
      }
      return originalListBlog(projectId, query);
    });
    mockApi.content.listBlog = listBlog;
    setTestApiOverrides({ api: mockApi, apiErrorMessage: (_error: unknown, fallback: string) => fallback });
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ToastProvider>
      <MemoryRouter initialEntries={["/p/demo/content"]}><Routes><Route path="/p/:id/content" element={<ContentPage />} /></Routes></MemoryRouter>
    </ToastProvider></QueryClientProvider>);

    const table = await screen.findByRole("region", { name: "content.blog 数据表" });
    const input = within(table).getByRole("searchbox", { name: "搜索内容" }) as HTMLInputElement;
    const previousRow = table.querySelector("tbody tr");
    expect(previousRow).toBeTruthy();
    input.focus();
    await typeSearchAt100ms(input, "abc");
    await waitFor(() => expect(listBlog).toHaveBeenCalledWith("demo", expect.objectContaining({ search: "abc" })));

    if (delayMs > 0) expect(searchSettled).toBe(false);
    expectSearchSurfaceStable(table, input);
    if (delayMs > 0) expect(table.contains(previousRow)).toBe(true);
    await waitFor(() => expect(searchSettled).toBe(true), { timeout: delayMs + 1500 });
    expectSearchSurfaceStable(table, input);
  });

  it("空博客识别状态开始搜索时搜索框保持原位", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    const mockApi = createMockApi();
    const listBlog = vi.fn(async (_projectId, query) => query.search
      ? new Promise<{ rows: never[]; total: number }>(() => {})
      : { rows: [], total: 0 });
    mockApi.content.listBlog = listBlog;
    setTestApiOverrides({ api: mockApi, apiErrorMessage: (_error: unknown, fallback: string) => fallback });
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ToastProvider>
      <MemoryRouter initialEntries={["/p/demo/content"]}><Routes><Route path="/p/:id/content" element={<ContentPage />} /></Routes></MemoryRouter>
    </ToastProvider></QueryClientProvider>);

    const table = await screen.findByRole("region", { name: "content.blog 数据表" });
    expect(await screen.findByText(/尚未配置博客识别|已配置博客识别/)).toBeTruthy();
    const input = within(table).getByRole("searchbox", { name: "搜索内容" }) as HTMLInputElement;
    input.focus();
    fireEvent.change(input, { target: { value: "abc" } });
    await waitFor(() => expect(listBlog).toHaveBeenCalledWith("demo", expect.objectContaining({ search: "abc" })));

    expect(await within(table).findByText("正在更新博客文章…")).toBeTruthy();
    expect(table.isConnected).toBe(true);
    expect({ mounted: input.isConnected, focused: document.activeElement === input, value: input.value }).toEqual({ mounted: true, focused: true, value: "abc" });
  });

  it("从概览深链恢复博客问题筛选，并同步后续切换到 URL", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    const mockApi = createMockApi();
    const listBlog = vi.spyOn(mockApi.content, "listBlog");
    setTestApiOverrides({ api: mockApi, apiErrorMessage: (_error: unknown, fallback: string) => fallback });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><ToastProvider>
      <MemoryRouter initialEntries={["/p/demo/content?issue=no_schema"]}>
        <Routes><Route path="/p/:id/content" element={<><ContentPage /><SettingsRouteMarker /></>} /></Routes>
      </MemoryRouter>
    </ToastProvider></QueryClientProvider>);
    await waitFor(() => expect(listBlog).toHaveBeenCalledWith("demo", expect.objectContaining({ filters: { issue: "no_schema" } })));
    const noLinksButton = await screen.findByRole("button", { name: /无站内链接/ });
    const frame = document.querySelector(".si-page-frame-project.is-table");
    expect(frame?.querySelector(".si-page-frame-header .si-project-header-single")).toBeTruthy();
    expect(frame?.querySelector(".si-page-frame-body .si-content-page .si-tab-panel")).toBeTruthy();
    expect(screen.getByTestId("settings-location").textContent).toBe("/p/demo/content?issue=no_schema");
    fireEvent.click(noLinksButton);
    await waitFor(() => expect(screen.getByTestId("settings-location").textContent).toBe("/p/demo/content?issue=no_links"));
    await waitFor(() => expect(listBlog).toHaveBeenCalledWith("demo", expect.objectContaining({ filters: { issue: "no_links" } })));
  });

  it("常驻按钮在非空博客列表中可用，运行时禁用并在完成后刷新博客数据", async () => {
    vi.stubGlobal("ResizeObserver", class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    });
    const mockApi = createMockApi();
    const listKeywords = vi.spyOn(mockApi.content, "listKeywords");
    const listBlog = vi.spyOn(mockApi.content, "listBlog");
    const run = vi.fn(async () => ({ runId: "weekly-refresh-1" }));
    mockApi.jobs.run = run;
    mockApi.jobs.history = vi.fn(async () => []);
    let progressHandler: ((progress: JobProgress) => void) | undefined;
    let finishedHandler: ((result: JobResult) => void) | undefined;
    mockApi.jobs.onProgress = (callback) => { progressHandler = callback; return () => { progressHandler = undefined; }; };
    mockApi.jobs.onFinished = (callback) => { finishedHandler = callback; return () => { finishedHandler = undefined; }; };

    setTestApiOverrides({
      api: mockApi,
      apiErrorMessage: (_error: unknown, fallback: string) => fallback,
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidate = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();

    render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <MemoryRouter initialEntries={["/p/demo/content"]}>
            <Routes>
              <Route path="/p/:id/content" element={<ContentPage />} />
              <Route path="/p/:id/settings/config" element={<SettingsRouteMarker />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(listBlog).toHaveBeenCalledWith("demo", expect.objectContaining({ pageSize: 50 })));
    expect(listKeywords).not.toHaveBeenCalled();
    const refreshButton = await screen.findByRole("button", { name: "重新抓取博客" });
    expect(await screen.findByRole("button", { name: /无站内链接/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /缺 schema/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /链接缺货产品/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "博客识别时间说明" })).toBeTruthy();
    expect(screen.queryByRole("group", { name: "内容摘要" })).toBeNull();
    expect(screen.queryByText(/^最近识别：/)).toBeNull();
    expect(screen.queryByRole("button", { name: /关键词映射/ })).toBeNull();
    expect(screen.getAllByRole("button", { name: "重新抓取博客" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: /无站内链接/ }));
    await waitFor(() => expect(listBlog).toHaveBeenCalledWith("demo", expect.objectContaining({
      filters: expect.objectContaining({ issue: "no_links" }),
    })));
    fireEvent.click(screen.getByRole("button", { name: /全部/ }));
    fireEvent.click(refreshButton);
    await waitFor(() => expect(run).toHaveBeenCalledWith({ projectPath: expect.any(String), job: "weekly" }));
    const runningButton = await screen.findByRole("button", { name: "抓取中…" });
    expect((runningButton as HTMLButtonElement).disabled).toBe(true);

    progressHandler?.({ runId: "weekly-refresh-1", projectPath: "D:/Demo", job: "weekly", pct: 50, step: "crawl_pages", level: "info", message: "正在识别博客文章", at: "2026-11-03T00:00:00Z" });
    expect(await screen.findByText("正在识别博客文章")).toBeTruthy();

    finishedHandler?.({ runId: "weekly-refresh-1", job: "weekly", status: "ok", exitCode: 0, summary: "抓取完成" });
    await waitFor(() => {
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ["content", "summary", "demo"] });
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ["content", "blogs", "demo"] });
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ["seo", "summary", "demo"] });
    });
    expect(await screen.findByText("博客内容已重新抓取。")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "更多操作" }));
    expect(await screen.findByRole("menuitem", { name: "导出 CSV" })).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "博客识别设置" }));
    const settingsLocation = await screen.findByTestId("settings-location");
    expect(settingsLocation.textContent).toBe("/p/demo/settings/config?section=blog-recognition");
  }, 25_000);
});

describe("ContentPage 任务指令复制", () => {
  it("从页头复制本期内容任务指令并显示成功提示", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    const mockApi = createMockApi();
    const copyText = vi.spyOn(mockApi.shell, "copyText");
    setTestApiOverrides({ api: mockApi, apiErrorMessage: (_error: unknown, fallback: string) => fallback });
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ToastProvider>
      <MemoryRouter initialEntries={["/p/demo/content"]}><Routes><Route path="/p/:id/content" element={<ContentPage />} /></Routes></MemoryRouter>
    </ToastProvider></QueryClientProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "复制指令" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "内容选题规划" }));
    await waitFor(() => expect(copyText).toHaveBeenCalledTimes(1));
    expect(copyText.mock.calls[0]?.[0]).toContain("项目路径：");
    expect(copyText.mock.calls[0]?.[0]).toContain("blog-writer");
    expect(await screen.findByText("内容任务指令已复制。")).toBeTruthy();
  });

  it("剪贴板失败时显示错误提示", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    const mockApi = createMockApi();
    vi.spyOn(mockApi.shell, "copyText").mockRejectedValue(new Error("合成剪贴板故障"));
    setTestApiOverrides({ api: mockApi, apiErrorMessage: (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback });
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ToastProvider>
      <MemoryRouter initialEntries={["/p/demo/content"]}><Routes><Route path="/p/:id/content" element={<ContentPage />} /></Routes></MemoryRouter>
    </ToastProvider></QueryClientProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "复制指令" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "文章结果复核" }));
    expect((await screen.findByRole("alert")).textContent).toContain("合成剪贴板故障");
  });
});

describe("ContentPage DataTable 列契约", () => {
  it.each([
    [true, false, "有文章 Schema"], [false, true, "缺少文章 Schema"],
    [true, true, "有文章 Schema"], [false, false, "缺少文章 Schema"],
    [undefined, true, "文章 Schema 未确认"],
  ] as const)("文章 Schema=%s / FAQ=%s 独立显示", async (article, faq, label) => {
    const api = createMockApi();
    const post = { ...(await api.content.listBlog("demo", { page: 1, pageSize: 1 })).rows[0]!, has_article_schema: article, has_faq: faq };
    const columns = blogColumns([post]);
    for (const id of ["schema", "has_faq"]) {
      const cell = columns.find((column) => column.id === id)!.cell;
      if (typeof cell !== "function") throw new Error("Missing cell renderer");
      render(<div data-testid={id}>{cell({ row: { original: post } } as never)}</div>);
    }
    expect(screen.getByTestId("schema").textContent).toBe(label);
    expect(screen.getByTestId("has_faq").textContent).toBe(faq ? "有" : "无");
  });

  it("日历、导出及详情使用文章 Schema，刷新详情按 URL 派生且产品带定位参数", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1200);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(500);
    vi.stubGlobal("ResizeObserver", class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(target: Element) { this.callback([{ target, contentRect: { width: 1200, height: 500 } } as ResizeObserverEntry], this as unknown as ResizeObserver); }
      unobserve() {} disconnect() {}
    });
    const api = createMockApi();
    const post = { ...(await api.content.listBlog("demo", { page: 1, pageSize: 1 })).rows[0]!, title: "合成文章", has_article_schema: true, has_faq: false, links_products: ["SKU-001"], linked_out_of_stock: ["SKU-002"] };
    const overview = await api.overview.get("demo");
    api.overview.get = vi.fn(async () => ({ ...overview, analytics: analyticsForPage(post.url) }));
    const copyText = vi.spyOn(api.shell, "copyText");
    api.content.listBlog = vi.fn(async () => ({ rows: [post], total: 1 }));
    setTestApiOverrides({ api, apiErrorMessage: (_error, fallback) => fallback });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let csv = "";
    vi.stubGlobal("Blob", class { constructor(parts: string[]) { csv = parts.join(""); } });
    URL.createObjectURL = vi.fn(() => "blob:test"); URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<QueryClientProvider client={client}><ToastProvider><MemoryRouter initialEntries={["/p/demo/content"]}><Routes><Route path="/p/:id/content" element={<ContentPage />} /></Routes></MemoryRouter></ToastProvider></QueryClientProvider>);
    expect(await screen.findByText("有文章 Schema")).toBeTruthy();
    const table = within(screen.getByRole("region", { name: "content.blog 数据表" }));
    expect(await table.findByText("82")).toBeTruthy();
    expect(table.getByText("5")).toBeTruthy();
    fireEvent.click(screen.getByText("合成文章"));
    const details = within(await screen.findByRole("dialog"));
    expect(details.getByText("关联商品")).toBeTruthy();
    expect(api.content.listBlog).not.toHaveBeenCalledWith("demo", expect.objectContaining({ pageSize: 0 }));
    fireEvent.click(details.getByRole("button", { name: "关闭抽屉" }));
    fireEvent.click(screen.getByRole("button", { name: "更多操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "导出 CSV" }));
    await waitFor(() => expect(csv).toContain('"有文章 Schema","无"'));
    fireEvent.click(screen.getByRole("button", { name: "内容日历" }));
    expect(await screen.findByText("有文章 Schema")).toBeTruthy();
    csv = "";
    fireEvent.click(screen.getByRole("button", { name: "更多操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "导出 CSV" }));
    await waitFor(() => expect(csv).toContain("合成文章"));
    fireEvent.click(screen.getByText("合成文章"));
    const drawer = await screen.findByRole("dialog");
    expect(await within(drawer).findByText("有文章 Schema")).toBeTruthy();
    expect(within(drawer).getByRole("link", { name: "SKU-002" }).getAttribute("href")).toBe("/p/demo/products?q=SKU-002&sku=SKU-002");
    expect(await within(drawer).findByText("GA4 页面数据")).toBeTruthy();
    expect(await within(drawer).findByText("Search Console 页面数据")).toBeTruthy();
    const briefButton = within(drawer).getByRole("button", { name: "复制内容更新简报" });
    await waitFor(() => expect((briefButton as unknown as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(briefButton);
    await waitFor(() => expect(copyText).toHaveBeenCalledWith(expect.stringContaining(`页面 URL：${post.url}`)));
    expect(copyText.mock.calls[0]?.[0]).toContain("在本地起草更新稿");
    expect(copyText.mock.calls[0]?.[0]).toContain("会话 17；活跃用户 11；关键事件 2");
    expect(copyText.mock.calls[0]?.[0]).toContain("点击 5；展现 82；点击率 6.1%；平均排名 7.6");
    client.setQueryData(["content", "blogs-calendar", "demo"], { rows: [{ ...post, title: "刷新后的文章", has_article_schema: false }], total: 1 });
    expect(await within(drawer).findByText("缺少文章 Schema")).toBeTruthy();
    expect(within(drawer).getByRole("heading", { name: "刷新后的文章" })).toBeTruthy();
    client.setQueryData(["content", "blogs-calendar", "demo"], { rows: [], total: 0 });
    expect(await within(drawer).findByText("文章已不在最新索引中")).toBeTruthy();
    expect(within(drawer).queryByText("刷新后的文章")).toBeNull();
  });

  it("文章 Schema 排序按 has_article_schema 排序，与 FAQ 分离", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    const mockApi = createMockApi();
    const source = await mockApi.content.listBlog("demo", { page: 1, pageSize: 0 });
    const noSchema = { ...source.rows[7]!, url: "https://demo-store.example.test/z-sort-case", slug: "z-sort-case", title: "无 Schema 虚构文章", has_article_schema: false, has_faq: true, published_at: "2026-11-20" };
    const hasSchema = { ...source.rows[0]!, url: "https://demo-store.example.test/a-sort-case", slug: "a-sort-case", title: "有 Schema 虚构文章", has_article_schema: true, has_faq: false, published_at: "2026-11-01" };
    const rows = [hasSchema, noSchema];
    const listBlog = vi.fn(async (_id, query) => {
      const field = query.sort?.field ?? "published_at";
      const sorted = [...rows].sort((left, right) => {
        const a = (left as unknown as Record<string, unknown>)[field];
        const b = (right as unknown as Record<string, unknown>)[field];
        const primary = a == null || b == null ? 0 : String(a).localeCompare(String(b));
        return primary || left.url.localeCompare(right.url);
      });
      const start = (query.page - 1) * query.pageSize;
      return query.pageSize === 0 ? { rows: sorted, total: sorted.length } : { rows: sorted.slice(start, start + query.pageSize), total: sorted.length };
    });
    mockApi.content.listBlog = listBlog;
    setTestApiOverrides({ api: mockApi, apiErrorMessage: (_error: unknown, fallback: string) => fallback });
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ToastProvider>
      <MemoryRouter initialEntries={["/p/demo/content"]}><Routes><Route path="/p/:id/content" element={<ContentPage />} /></Routes></MemoryRouter>
    </ToastProvider></QueryClientProvider>);

    const table = await screen.findByRole("region", { name: "content.blog 数据表" });
    fireEvent.click(within(table).getByRole("button", { name: "文章 Schema" }));
    await waitFor(() => expect(listBlog).toHaveBeenCalledWith("demo", expect.objectContaining({ sort: { field: "has_article_schema", dir: "asc" } })));
    const sortedResult = await (listBlog.mock.results.at(-1)?.value as Promise<Awaited<ReturnType<typeof mockApi.content.listBlog>>> | undefined);
    expect(sortedResult?.rows.map((row) => row.url)).toEqual([noSchema.url, hasSchema.url]);
  });

  it("标题和关键词必显，只有当前结果整列缺值时才标记为空", async () => {
    const mockApi = createMockApi();
    setTestApiOverrides({ api: mockApi, apiErrorMessage: (_error: unknown, fallback: string) => fallback });
    const { blogColumns, keywordColumns } = await import("../ContentPage");
    const blogResult = await mockApi.content.listBlog("demo", { page: 1, pageSize: 50 });
    const keywordResult = await mockApi.content.listKeywords("demo", { page: 1, pageSize: 50 });
    const blog = blogResult.rows[0]!;
    const keyword = keywordResult.rows[0]!;

    const blogDefs = blogColumns([
      { ...blog, word_count: null, primary_keyword: null },
      { ...blog, word_count: 420, primary_keyword: "虚构关键词" },
    ]);
    const emptyBlogDefs = blogColumns([{ ...blog, word_count: null, primary_keyword: null }]);
    const keywordDefs = keywordColumns([
      { ...keyword, target_url: null, search_volume: null, current_rank: null },
      { ...keyword, target_url: "https://demo.example.test/guide", search_volume: 120, current_rank: 8 },
    ]);
    const emptyKeywordDefs = keywordColumns([{ ...keyword, target_url: null, search_volume: null, current_rank: null }]);
    const byId = (columns: readonly { id?: string; enableHiding?: boolean; meta?: { allEmpty?: boolean; align?: string } }[], id: string) => columns.find((column) => column.id === id);

    expect(byId(blogDefs, "title")?.enableHiding).toBe(false);
    expect(byId(keywordDefs, "keyword")?.enableHiding).toBe(false);
    expect(byId(blogDefs, "word_count")?.meta?.allEmpty).toBeUndefined();
    expect(byId(blogDefs, "primary_keyword")?.meta?.allEmpty).toBeUndefined();
    expect(byId(emptyBlogDefs, "word_count")?.meta?.allEmpty).toBe(true);
    expect(byId(emptyBlogDefs, "primary_keyword")?.meta?.allEmpty).toBe(true);
    expect(byId(keywordDefs, "target_url")?.meta?.allEmpty).toBeUndefined();
    expect(byId(emptyKeywordDefs, "target_url")?.meta?.allEmpty).toBe(true);
    expect(byId(emptyKeywordDefs, "search_volume")?.meta?.allEmpty).toBe(true);
    expect(byId(emptyKeywordDefs, "current_rank")?.meta?.allEmpty).toBe(true);
    expect(byId(blogDefs, "links_products")).toBeUndefined();
    expect(byId(blogDefs, "actions")?.meta?.align).toBe("center");
  });
});
