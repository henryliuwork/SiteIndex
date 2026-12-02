// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import type { SiteConfig } from "@siteindex/shared";
import { resetTestApiOverrides, setTestApiOverrides } from "../api";
import { createMockApi } from "../mock";
import { ProjectSettingsConfigPage } from "./ProjectSettingsConfigPage";
import { ToastProvider } from "../components/overlays";

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
});

afterEach(() => {
  cleanup();
  resetTestApiOverrides();
  vi.restoreAllMocks();
});

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname + location.search}</output>;
}

async function renderSettings(initialEntry: string, omitGsc = false, initialGscProperty?: string) {
  const mockApi = createMockApi();
  if (omitGsc) mockApi.gsc = undefined;
  if (initialGscProperty) {
    const originalGetProject = mockApi.projects.get.bind(mockApi.projects);
    vi.spyOn(mockApi.projects, "get").mockImplementation(async (id) => {
      const project = await originalGetProject(id);
      return {
        ...project,
        config: {
          ...project.config,
          integrations: {
            ...project.config.integrations,
            gsc: { ...project.config.integrations?.gsc, property_site_url: initialGscProperty, keep_fixture_value: true },
          },
        },
      };
    });
    await mockApi.gsc?.connect();
    await mockApi.gsc?.selectProperty("demo", initialGscProperty);
  }
  const getProject = mockApi.projects.get.bind(mockApi.projects);
  vi.spyOn(mockApi.projects, "get").mockImplementation(async (id) => ({
    ...await getProject(id), config_revision: "synthetic-revision",
  }));
  const originalUpdateConfig = mockApi.projects.updateConfig.bind(mockApi.projects);
  const updateConfig = vi.spyOn(mockApi.projects, "updateConfig").mockImplementation(originalUpdateConfig);
  const originalSaveCategories = mockApi.categories.save.bind(mockApi.categories);
  const saveCategories = vi.spyOn(mockApi.categories, "save").mockImplementation(async (id, config) => {
    const result = await originalSaveCategories(id, config);
    const currentProject = await mockApi.projects.get(id);
    await originalUpdateConfig(id, { ...currentProject.config, categories: config });
    return result;
  });
  const validateFiles = vi.spyOn(mockApi.files, "validate");
  setTestApiOverrides({
    api: mockApi,
    isMockApi: true,
    apiErrorMessage: (error: unknown, fallback: string) => (error as { message?: string } | null)?.message ?? fallback,
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={[initialEntry]}>
          <Routes><Route path="/p/:id/settings/:section" element={<ProjectSettingsConfigPage />} /></Routes>
          <LocationProbe />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { mockApi, updateConfig, saveCategories, validateFiles };
}

describe("项目设置单页区块", () => {
  it("六组只显示当前分区，切组保留站点地图草稿且保存会解析仍聚焦的文本", async () => {
    const { updateConfig } = await renderSettings("/p/demo2/settings/config?section=crawl");
    const sitemap = await screen.findByRole("textbox", { name: "站点地图（每行一个地址）" }) as HTMLTextAreaElement;
    expect(sitemap.tagName).toBe("TEXTAREA");
    expect(sitemap.rows).toBeGreaterThanOrEqual(3);
    fireEvent.focus(sitemap);
    fireEvent.change(sitemap, { target: { value: "https://demo.example.test/sitemap-main.xml\n\nhttps://demo.example.test/sitemap-extra.xml\n" } });

    fireEvent.click(screen.getByRole("tab", { name: "内容与营销" }));
    const keywords = await screen.findByRole("textbox", { name: "核心关键词（每行一项）" }) as HTMLTextAreaElement;
    expect(screen.queryByRole("textbox", { name: "站点地图（每行一个地址）" })).toBeNull();
    fireEvent.change(keywords, { target: { value: "demo search term" } });

    fireEvent.click(screen.getByRole("tab", { name: "数据源与抓取" }));
    const restoredSitemap = await screen.findByRole("textbox", { name: "站点地图（每行一个地址）" }) as HTMLTextAreaElement;
    expect(restoredSitemap.value).toBe("https://demo.example.test/sitemap-main.xml\n\nhttps://demo.example.test/sitemap-extra.xml\n");
    fireEvent.focus(restoredSitemap);
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));

    await waitFor(() => expect(updateConfig).toHaveBeenCalledOnce());
    const [projectId, patch, options] = updateConfig.mock.calls[0]!;
    expect(projectId).toBe("demo2");
    expect(patch?.sitemaps).toEqual([
      "https://demo.example.test/sitemap-main.xml",
      "https://demo.example.test/sitemap-extra.xml",
    ]);
    expect(patch?.seo?.core_keywords).toEqual(["demo search term"]);
    expect(options?.dirty_paths).toEqual(expect.arrayContaining(["sitemaps", "seo.core_keywords"]));
  }, 20_000);

  it("六个设置组复用 Tabs 的双向关联与键盘焦点", async () => {
    await renderSettings("/p/demo/settings/config");
    await screen.findByRole("tablist", { name: "项目设置分组" });
    const groups = [
      ["基本与品牌", "config-group-panel-basic-brand"],
      ["数据源与抓取", "config-group-panel-sources-crawl"],
      ["产品与分类", "config-group-panel-products-categories"],
      ["内容与营销", "config-group-panel-content-marketing"],
      ["集成", "config-group-panel-integrations"],
      ["本地文件", "config-group-panel-files"],
    ] as const;

    for (const [label, panelId] of groups) {
      const tab = screen.getByRole("tab", { name: label });
      fireEvent.click(tab);
      await waitFor(() => expect(tab.getAttribute("aria-selected")).toBe("true"));
      expect(tab.getAttribute("aria-controls")).toBe(panelId);
      expect(document.getElementById(panelId)?.getAttribute("aria-labelledby")).toBe(tab.id);
    }

    const firstTab = screen.getByRole("tab", { name: "基本与品牌" });
    fireEvent.click(firstTab);
    fireEvent.keyDown(firstTab, { key: "ArrowRight" });
    const nextTab = screen.getByRole("tab", { name: "数据源与抓取" });
    await waitFor(() => expect(nextTab.getAttribute("aria-selected")).toBe("true"));
    await waitFor(() => expect(document.activeElement).toBe(nextTab));
  }, 20_000);

  it("关键词草稿保留内部与末尾空格、回车和重复空行，失焦后保存为去重词组", async () => {
    const { updateConfig } = await renderSettings("/p/demo2/settings/config?section=seo");
    updateConfig.mockImplementation(async (_id, config) => config as SiteConfig);
    const keywords = await screen.findByRole("textbox", { name: "核心关键词（每行一项）" }) as HTMLTextAreaElement;
    fireEvent.change(keywords, { target: { value: "bird feeder " } });
    expect(keywords.value).toBe("bird feeder ");
    fireEvent.change(keywords, { target: { value: "bird feeder \na b\n\nc d  \na b\n" } });
    expect(keywords.value).toBe("bird feeder \na b\n\nc d  \na b\n");
    expect(updateConfig).not.toHaveBeenCalled();
    fireEvent.blur(keywords);
    expect(keywords.value).toBe("bird feeder \na b\n\nc d  \na b\n");
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(updateConfig).toHaveBeenCalledWith("demo2", {
      seo: { core_keywords: ["bird feeder", "a b", "c d"] },
    }, { revision: "synthetic-revision", dirty_paths: ["seo.core_keywords"], clear: [] }));
  }, 20_000);

  it("保存仍在编辑的多行草稿时才解析，且不清空未修改的列表字段", async () => {
    const { updateConfig } = await renderSettings("/p/demo2/settings/config?section=seo");
    updateConfig.mockImplementation(async (_id, config) => config as SiteConfig);
    const keywords = await screen.findByRole("textbox", { name: "核心关键词（每行一项）" }) as HTMLTextAreaElement;
    fireEvent.change(keywords, { target: { value: "a b\nc d  \n\n" } });
    expect(keywords.value).toBe("a b\nc d  \n\n");
    const competitors = screen.getByRole("textbox", { name: "竞品域名（每行一个）" }) as HTMLTextAreaElement;
    fireEvent.change(competitors, { target: { value: "rival.example.test \n\npeer.example.test\nrival.example.test" } });
    expect(competitors.value).toBe("rival.example.test \n\npeer.example.test\nrival.example.test");
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(updateConfig).toHaveBeenCalledOnce());
    const submitted = updateConfig.mock.calls[0]?.[1];
    expect(submitted?.seo?.core_keywords).toEqual(["a b", "c d"]);
    expect(submitted?.seo?.competitors).toEqual(["rival.example.test", "peer.example.test"]);
    expect(submitted?.brand).toBeUndefined();
    expect(submitted?.content).toBeUndefined();
    expect(updateConfig.mock.calls[0]?.[2]?.dirty_paths).toEqual(["seo.core_keywords", "seo.competitors"]);
  }, 20_000);

  it("无 Feed 商品采集开关可保存到抓取配置", async () => {
    const { updateConfig } = await renderSettings("/p/demo2/settings/config?section=crawl");
    const toggle = await screen.findByRole("checkbox", { name: "无 Feed 时自动采集商品" }) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    fireEvent.focus(screen.getByRole("button", { name: "自动采集商品说明" }));
    expect((await screen.findByRole("tooltip")).textContent).toContain("无 Feed 同步优先使用 WooCommerce Store API；不可用时回退商品 Sitemap/HTML。");
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(updateConfig).toHaveBeenCalledWith("demo2", {
      crawl: { auto_collect_products: true },
    }, { revision: "synthetic-revision", dirty_paths: ["crawl.auto_collect_products"], clear: [] }));
  }, 20_000);

  it("保留旧高级规则，切换后通过 Core 预览简单规则、父项来源和大小写选项", async () => {
    const { mockApi } = await renderSettings("/p/demo2/settings/config?section=sku-grouping");
    const previewGrouping = vi.spyOn(mockApi.sku!, "previewGrouping");
    const editorMode = await screen.findByLabelText("规则编辑方式") as HTMLSelectElement;
    expect(editorMode.value).toBe("advanced");
    expect((screen.getByRole("textbox", { name: /规则值/ }) as HTMLInputElement).value).toBe("-");

    fireEvent.change(editorMode, { target: { value: "simple" } });
    const kind = await screen.findByLabelText("分组方式") as HTMLSelectElement;
    expect((screen.getByLabelText("父 SKU 字母后缀") as HTMLInputElement).value).toBe("CP");
    expect((screen.getByLabelText("父项来源") as HTMLSelectElement).value).toBe("feed");
    expect((screen.getByLabelText("大小写不敏感") as HTMLInputElement).checked).toBe(true);
    await waitFor(() => expect(previewGrouping).toHaveBeenLastCalledWith("demo2", {
      type: "regex", value: "^(.+CP)(.+)$", parent_source: "feed", case_insensitive: true,
    }));

    fireEvent.change(kind, { target: { value: "separator" } });
    expect((screen.getByLabelText("分隔符") as HTMLInputElement).value).toBe("-");
    fireEvent.change(screen.getByLabelText("父项来源"), { target: { value: "derived" } });
    fireEvent.click(screen.getByLabelText("大小写不敏感"));
    await waitFor(() => expect(previewGrouping).toHaveBeenLastCalledWith("demo2", {
      type: "regex", value: "^(.+?)-(.+)$", parent_source: "derived", case_insensitive: false,
    }));
    await screen.findByText(/有 1 个父 SKU 本身也是在售 SKU/);
    expect(screen.getByText(/未匹配/)).toBeTruthy();
  }, 20_000);

  it("WooCommerce 与 WordPress 平台可分别显示并保存", async () => {
    const { updateConfig } = await renderSettings("/p/demo2/settings/config");
    const platform = await screen.findByLabelText("平台") as HTMLSelectElement;
    expect(platform.value).toBe("woocommerce");
    expect([...platform.options].map((option) => option.value)).toContain("wordpress");
    fireEvent.change(platform, { target: { value: "wordpress" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(updateConfig).toHaveBeenCalledWith("demo2", { platform: "wordpress" }, {
      revision: "synthetic-revision", dirty_paths: ["platform"], clear: [],
    }));
  }, 30_000);

  it("逐条编辑多个分类前缀，预览只显示 Core 返回的匹配结果", async () => {
    const { saveCategories } = await renderSettings("/p/demo2/settings/config?section=categories");
    const first = await screen.findByRole("textbox", { name: "分类 URL 规则 1" }) as HTMLInputElement;
    expect(first.value).toBe("/shop/{slug}");
    expect((screen.getByRole("textbox", { name: "分类 URL 规则 2" }) as HTMLInputElement).value).toBe("/product-category/{slug}");
    expect(screen.getByRole("button", { name: "分类 URL 前缀说明" })).toBeTruthy();
    await screen.findByText("预览匹配 2 个分类");

    fireEvent.click(screen.getByRole("button", { name: "+ 添加前缀" }));
    fireEvent.change(screen.getByRole("textbox", { name: "分类 URL 规则 3" }), { target: { value: "/collections/{slug}" } });
    expect(screen.getByText("规则已修改，预览后可查看匹配的分类。")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "预览匹配结果" }));
    await screen.findByText("预览匹配 3 个分类");

    fireEvent.click(screen.getByRole("button", { name: "删除分类 URL 规则 2" }));
    expect((screen.getByRole("textbox", { name: "分类 URL 规则 2" }) as HTMLInputElement).value).toBe("/collections/{slug}");
    fireEvent.click(screen.getByRole("button", { name: "保存并重新归类" }));
    await waitFor(() => expect(saveCategories).toHaveBeenCalledWith("demo2", expect.objectContaining({
      url_pattern: "/shop/{slug}, /collections/{slug}",
    })));
  }, 20_000);

  it.each([
    ["/p/demo/settings/categories", "categories", "分类设置", "产品与分类", 3],
    ["/p/demo/settings/files", "files", "本地文件校验", "本地文件", 1],
    ["/p/demo/settings/config?section=categories", "categories", "分类设置", "产品与分类", 3],
  ] as const)("旧入口 %s 仍落到统一设置页的 %s 区块", async (entry, section, heading, group, sectionCount) => {
    await renderSettings(entry);

    expect(await screen.findByRole("heading", { name: heading })).toBeTruthy();
    const frame = document.querySelector(".si-page-frame-project.is-content");
    expect(frame?.querySelector(".si-page-frame-header .si-project-header-single")).toBeTruthy();
    expect(frame?.querySelector(".si-page-frame-body .si-project-config-page .si-tab-panel")).toBeTruthy();
    expect(document.getElementById(section)).toBeTruthy();
    expect(screen.getByRole("tablist", { name: "项目设置分组" }).querySelectorAll('[role="tab"]')).toHaveLength(6);
    expect(screen.getByRole("tab", { name: group }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("navigation", { name: `${group}配置区块` }).querySelectorAll("button")).toHaveLength(sectionCount);
    await waitFor(() => expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalledWith({ block: "start" }));
    expect(screen.getByTestId("location").textContent).toBe(entry);
  }, 20_000);

  it.each([
    "/p/demo/settings/categories",
    "/p/demo/settings/config?section=categories",
  ])("%s 的分类模式使用可聚焦按钮并保留选择状态和说明", async (entry) => {
    await renderSettings(entry);
    const manual = await screen.findByRole("button", { name: "手动配置" }) as HTMLButtonElement;
    const feed = screen.getByRole("button", { name: "Feed 分类字段" }) as HTMLButtonElement;
    expect(manual.getAttribute("aria-pressed")).toBe("true");
    expect(feed.getAttribute("aria-pressed")).toBe("false");
    expect(document.getElementById(feed.getAttribute("aria-describedby")!)?.textContent).toContain("读取 feed 的 product_type");
    feed.focus();
    expect(document.activeElement).toBe(feed);
    fireEvent.click(feed);
    expect(feed.getAttribute("aria-pressed")).toBe("true");
    expect(manual.getAttribute("aria-pressed")).toBe("false");
  }, 20_000);

  it("分类识别保存只提交已保存的 watched，保留未保存关注分类和配置草稿", async () => {
    const { mockApi, updateConfig, saveCategories, validateFiles } = await renderSettings("/p/demo/settings/config");
    const domain = await screen.findByLabelText("域名") as HTMLInputElement;
    fireEvent.change(domain, { target: { value: "saved.example.test" } });
    fireEvent.click(screen.getByRole("tab", { name: "产品与分类" }));
    fireEvent.change(screen.getByPlaceholderText("例如：户外灯具"), { target: { value: "自定义关注分类" } });
    fireEvent.change(screen.getByPlaceholderText("例如：outdoor-lights"), { target: { value: "demo-watched-category" } });
    fireEvent.change(screen.getByPlaceholderText("https://example.com/collections/lights"), { target: { value: "https://demo-store.example.test/collections/demo-watched-category" } });
    fireEvent.click(screen.getByRole("button", { name: "添加关注分类" }));

    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(updateConfig).toHaveBeenCalledWith("demo", {
      categories: { watched: expect.arrayContaining([expect.objectContaining({ slug: "demo-watched-category" })]) },
      domain: "saved.example.test",
    }, { revision: "synthetic-revision", dirty_paths: expect.arrayContaining(["domain", "categories.watched"]), clear: [] }));
    await waitFor(async () => expect((await mockApi.projects.get("demo")).config.categories.watched).toEqual(expect.arrayContaining([expect.objectContaining({ slug: "demo-watched-category" })])));
    await screen.findByText("配置已保存。");

    updateConfig.mockClear();
    fireEvent.change(screen.getByPlaceholderText("例如：户外灯具"), { target: { value: "未保存关注分类" } });
    fireEvent.change(screen.getByPlaceholderText("例如：outdoor-lights"), { target: { value: "unsaved-watched-category" } });
    fireEvent.change(screen.getByPlaceholderText("https://example.com/collections/lights"), { target: { value: "https://demo-store.example.test/collections/unsaved-watched-category" } });
    fireEvent.click(screen.getByRole("button", { name: "添加关注分类" }));

    fireEvent.click(screen.getByRole("tab", { name: "基本与品牌" }));
    fireEvent.change(await screen.findByLabelText("一句话定位"), { target: { value: "尚未保存的品牌草稿" } });

    fireEvent.click(screen.getByRole("tab", { name: "产品与分类" }));
    fireEvent.click(await screen.findByRole("button", { name: "保存并重新归类" }));
    await waitFor(() => expect(saveCategories).toHaveBeenCalledOnce());
    await waitFor(async () => expect((await mockApi.projects.get("demo")).config.categories.watched).toEqual(expect.arrayContaining([expect.objectContaining({ slug: "demo-watched-category" })])));
    expect((await mockApi.projects.get("demo")).config.categories.watched).not.toEqual(expect.arrayContaining([expect.objectContaining({ slug: "unsaved-watched-category" })]));
    expect(saveCategories).toHaveBeenCalledWith("demo", expect.objectContaining({
      watched: expect.arrayContaining([expect.objectContaining({ slug: "demo-watched-category" })]),
    }));
    expect(updateConfig).not.toHaveBeenCalled();
    expect(screen.getByText("未保存关注分类")).toBeTruthy();
    expect((screen.getByLabelText("一句话定位") as HTMLInputElement).value).toBe("尚未保存的品牌草稿");

    fireEvent.click(screen.getByRole("tab", { name: "本地文件" }));
    fireEvent.click(await screen.findByRole("button", { name: "一键校验全部" }));
    await waitFor(() => expect(validateFiles).toHaveBeenCalledWith("demo"));
  }, 20_000);

  it("旧 Desktop bridge 缺少 GSC 方法时仍能编辑并保存本地项目配置", async () => {
    const { updateConfig } = await renderSettings("/p/demo/settings/config?section=integrations", true);

    expect(await screen.findByText("暂未开放")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "基本与品牌" }));
    fireEvent.change(await screen.findByLabelText("一句话定位"), { target: { value: "本地设置仍可使用" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));

    await waitFor(() => expect(updateConfig).toHaveBeenCalledWith("demo", { brand: { tagline: "本地设置仍可使用" } }, {
      revision: "synthetic-revision", dirty_paths: ["brand.tagline"], clear: [],
    }));
  }, 20_000);

  it("GSC 尚未开放时保存其他设置仍保留已有属性与未保存草稿", async () => {
    const { updateConfig } = await renderSettings(
      "/p/demo/settings/config?section=integrations",
      false,
      "sc-domain:demo.example.test",
    );
    updateConfig.mockImplementation(async (_id, config) => config as SiteConfig);

    expect(await screen.findByText("暂未开放")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Search Console 属性" })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "基本与品牌" }));
    fireEvent.change(await screen.findByLabelText("一句话定位"), { target: { value: "保留的未保存草稿" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));

    await waitFor(() => expect(updateConfig).toHaveBeenCalledWith("demo", { brand: { tagline: "保留的未保存草稿" } }, {
      revision: "synthetic-revision", dirty_paths: ["brand.tagline"], clear: [],
    }));
  }, 20_000);

  it("缺少 GSC bridge 时保存其他设置也不清除原有 GSC 配置", async () => {
    const { updateConfig } = await renderSettings(
      "/p/demo/settings/config?section=integrations",
      true,
      "sc-domain:demo.example.test",
    );
    updateConfig.mockImplementation(async (_id, config) => config as SiteConfig);

    expect(await screen.findByText("暂未开放")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "基本与品牌" }));
    fireEvent.change(await screen.findByLabelText("一句话定位"), { target: { value: "清除后保留的草稿" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));

    await waitFor(() => expect(updateConfig).toHaveBeenCalledOnce());
    const savedConfig = updateConfig.mock.calls[0]?.[1];
    expect(savedConfig?.brand?.tagline).toBe("清除后保留的草稿");
    expect(savedConfig?.integrations).toBeUndefined();
  }, 20_000);

  it("只提交修改的字段，显式清空后可重新加载且保留其他字段", async () => {
    const { mockApi, updateConfig } = await renderSettings("/p/demo2/settings/config");
    const before = await mockApi.projects.get("demo2");
    fireEvent.change(await screen.findByLabelText("一句话定位"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(updateConfig).toHaveBeenCalledWith("demo2", { brand: { tagline: "" } }, {
      revision: "synthetic-revision", dirty_paths: ["brand.tagline"], clear: ["brand.tagline"],
    }));
    await waitFor(async () => expect((await mockApi.projects.get("demo2")).config.brand.tagline).toBe(""), { timeout: 5_000 });
    const reloaded = await mockApi.projects.get("demo2");
    expect(reloaded.config.brand.name).toBe(before.config.brand.name);
  }, 20_000);

  it("旧草稿冲突时保留输入且提示刷新，不写入配置", async () => {
    const { mockApi, updateConfig } = await renderSettings("/p/demo2/settings/config");
    const original = (await mockApi.projects.get("demo2")).config.brand.tagline;
    updateConfig.mockRejectedValue({ code: "CONFIG_INVALID", message: "配置已在别处更新，请刷新后再保存。" });
    fireEvent.change(await screen.findByLabelText("一句话定位"), { target: { value: "未保存的虚构草稿" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    expect(await screen.findByText(/配置已在别处更新，请刷新后再保存/)).toBeTruthy();
    expect((screen.getByLabelText("一句话定位") as HTMLInputElement).value).toBe("未保存的虚构草稿");
    expect((await mockApi.projects.get("demo2")).config.brand.tagline).toBe(original);
    expect(updateConfig.mock.calls[0]?.[2]?.revision).toBe("synthetic-revision");
  }, 20_000);

  it("空保存不写入；清空已有多行列表须带显式 clear", async () => {
    const { updateConfig } = await renderSettings("/p/demo2/settings/config");
    const usp = await screen.findByRole("textbox", { name: "核心卖点（每行一项）" });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    expect(await screen.findByText("配置未更改。")).toBeTruthy();
    expect(updateConfig).not.toHaveBeenCalled();
    fireEvent.change(usp, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(updateConfig).toHaveBeenCalledWith("demo2", { brand: { usp: [] } }, {
      revision: "synthetic-revision", dirty_paths: ["brand.usp"], clear: ["brand.usp"],
    }));
  }, 20_000);
});
