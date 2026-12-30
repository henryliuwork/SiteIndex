// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import type { SiteConfig } from "@siteindex/shared";
import { resetTestApiOverrides, setTestApiOverrides } from "../api";
import { projectConfigs } from "../mock/context";
import { createMockApi } from "../mock";
import { projectQueryKeys } from "../project-queries";
import { ProjectSettingsConfigPage } from "./ProjectSettingsConfigPage";
import { ToastProvider } from "../components/overlays";

configure({ asyncUtilTimeout: 5000 });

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
  const navigate = useNavigate();
  return <><output data-testid="location">{location.pathname + location.search}</output><button onClick={() => navigate("/p/demo/overview")}>离开设置</button></>;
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
  let revision = "synthetic-revision";
  vi.spyOn(mockApi.projects, "get").mockImplementation(async (id) => ({
    ...await getProject(id), config_revision: revision,
  }));
  const getCategories = mockApi.categories.get.bind(mockApi.categories);
  vi.spyOn(mockApi.categories, "get").mockImplementation(async (id) => ({ ...await getCategories(id), revision }));
  const originalUpdateConfig = mockApi.projects.updateConfig.bind(mockApi.projects);
  const updateConfig = vi.spyOn(mockApi.projects, "updateConfig").mockImplementation(originalUpdateConfig);
  const originalSaveCategories = mockApi.categories.save.bind(mockApi.categories);
  const saveCategories = vi.spyOn(mockApi.categories, "save").mockImplementation(async (id, config) => {
    const result = await originalSaveCategories(id, config);
    const currentProject = await mockApi.projects.get(id);
    await originalUpdateConfig(id, { ...currentProject.config, categories: config });
    revision = "synthetic-category-revision";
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
          <Routes><Route path="/p/:id/settings/:section" element={<ProjectSettingsConfigPage />} /><Route path="/p/:id/overview" element={<div>概览目标</div>} /></Routes>
          <LocationProbe />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { mockApi, updateConfig, saveCategories, validateFiles, queryClient };
}

describe("项目设置横向分组与双列配置", () => {
  it("目标市场保留原始中英文分隔符，页头保存同时写入 README 并回读", async () => {
    const { mockApi, updateConfig } = await renderSettings("/p/demo/settings/config");
    const saveBlocks = vi.spyOn(mockApi.readme, "saveUserBlocks");
    const markets = await screen.findByLabelText("目标市场（逗号分隔）") as HTMLInputElement;
    fireEvent.change(markets, { target: { value: "US, CA， NZ, " } });
    expect(markets.value).toBe("US, CA， NZ, ");
    fireEvent.change(await screen.findByLabelText("本月重点与注意事项"), { target: { value: "演示草稿" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(saveBlocks).toHaveBeenCalledWith("demo", expect.objectContaining({ focus: "演示草稿" }), expect.objectContaining({ dirty_paths: ["focus"] })));
    await waitFor(() => expect(updateConfig).toHaveBeenCalledWith("demo", { markets: ["US", "CA", "NZ"] }, expect.objectContaining({ dirty_paths: ["markets"] })));
    await screen.findByText("配置已保存。");
    fireEvent.change(screen.getByLabelText("本月重点与注意事项"), { target: { value: "另一份草稿" } });
    fireEvent.click(screen.getByRole("tab", { name: "本地文件" }));
    expect(await screen.findByText("有未保存的修改")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "放弃修改" }));
    await screen.findByText("本地文件校验");
    expect(screen.queryByRole("button", { name: "保存配置" })).toBeNull();
    expect(screen.queryByRole("button", { name: "以 JSON 编辑" })).toBeNull();
  });

  it("图片托管启用后可以显式清除，不覆盖其他设置", async () => {
    const { updateConfig } = await renderSettings("/p/demo/settings/config?section=edm");
    const host = await screen.findByLabelText("图片托管方式") as HTMLSelectElement;
    fireEvent.change(host, { target: { value: "wordpress" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await screen.findByText("配置已保存。");
    expect(updateConfig).toHaveBeenCalledWith("demo", { edm: { image_host: { type: "wordpress" } } }, expect.objectContaining({ clear: [] }));
    fireEvent.change(host, { target: { value: "none" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(updateConfig).toHaveBeenLastCalledWith("demo", { edm: { image_host: null } }, expect.objectContaining({ clear: ["edm.image_host"] })));
    await waitFor(() => expect((screen.getByRole("button", { name: "保存配置" }) as HTMLButtonElement).disabled).toBe(false));
    expect(host.value).toBe("none");
  });

  it("MCP配置分组挂载 ERP 设置表单且没有嵌套表单", async () => {
    await renderSettings("/p/demo/settings/config?section=integrations");
    const endpoint = await screen.findByLabelText("ERP 接口地址");
    const form = endpoint.closest("form");
    expect(form).toBeTruthy();
    expect(form?.parentElement?.closest("form")).toBeNull();
    expect(document.querySelectorAll("form")).toHaveLength(1);
  });

  it("目录检查弹窗不切换设置区并保留未保存配置草稿", async () => {
    const { mockApi, updateConfig } = await renderSettings("/p/demo/settings/config?section=crawl");
    const updateDirectory = vi.spyOn(mockApi.workspace!, "updateDirectory");
    const importCheck = vi.spyOn(mockApi.workspace!, "importCheck");
    const sitemap = await screen.findByRole("textbox", { name: "站点地图（每行一个地址）" }) as HTMLTextAreaElement;
    const draftValue = "https://demo.example.test/sitemap-main.xml\n\nhttps://demo.example.test/sitemap-review.xml\n";
    fireEvent.change(sitemap, { target: { value: draftValue } });

    fireEvent.click(screen.getByRole("button", { name: "更多操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "检查并更新项目目录" }));
    await screen.findByRole("dialog", { name: "更新项目工作区" });
    await waitFor(() => expect(updateDirectory).toHaveBeenCalledWith("demo", undefined));
    expect(importCheck).not.toHaveBeenCalled();
    expect(screen.getByTestId("location").textContent).toBe("/p/demo/settings/config?section=crawl");
    await screen.findByRole("button", { name: "重新检查" });
    fireEvent.click(await screen.findByRole("button", { name: "关闭" }));

    const restoredSitemap = await screen.findByRole("textbox", { name: "站点地图（每行一个地址）" }) as HTMLTextAreaElement;
    expect(restoredSitemap.value).toBe(draftValue);
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(updateConfig).toHaveBeenCalledOnce());
    expect(updateConfig.mock.calls[0]?.[1]?.sitemaps).toEqual([
      "https://demo.example.test/sitemap-main.xml",
      "https://demo.example.test/sitemap-review.xml",
    ]);
  }, 20_000);

  it("切组先确认，继续编辑保留原始文本，保存并离开解析仍聚焦的草稿", async () => {
    const { updateConfig } = await renderSettings("/p/demo2/settings/config?section=crawl");
    const sitemap = await screen.findByRole("textbox", { name: "站点地图（每行一个地址）" }) as HTMLTextAreaElement;
    expect(sitemap.tagName).toBe("TEXTAREA");
    expect(sitemap.rows).toBeGreaterThanOrEqual(3);
    fireEvent.focus(sitemap);
    fireEvent.change(sitemap, { target: { value: "https://demo.example.test/sitemap-main.xml\n\nhttps://demo.example.test/sitemap-extra.xml\n" } });

    fireEvent.click(screen.getByRole("tab", { name: "SEO配置" }));
    expect(await screen.findByRole("dialog", { name: "有未保存的修改" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    expect(sitemap.value).toBe("https://demo.example.test/sitemap-main.xml\n\nhttps://demo.example.test/sitemap-extra.xml\n");
    fireEvent.click(screen.getByRole("tab", { name: "SEO配置" }));
    fireEvent.click(screen.getByRole("button", { name: "保存并离开" }));
    const keywords = await screen.findByRole("textbox", { name: "核心关键词（每行一项）" }) as HTMLTextAreaElement;
    fireEvent.change(keywords, { target: { value: "demo search term" } });
    fireEvent.click(screen.getByRole("tab", { name: "数据抓取" }));
    fireEvent.click(screen.getByRole("button", { name: "放弃修改" }));
    const restoredSitemap = await screen.findByRole("textbox", { name: "站点地图（每行一个地址）" }) as HTMLTextAreaElement;
    expect(restoredSitemap.value).toBe("https://demo.example.test/sitemap-main.xml\nhttps://demo.example.test/sitemap-extra.xml");

    await waitFor(() => expect(updateConfig).toHaveBeenCalledOnce());
    const [projectId, patch, options] = updateConfig.mock.calls[0]!;
    expect(projectId).toBe("demo2");
    expect(patch?.sitemaps).toEqual([
      "https://demo.example.test/sitemap-main.xml",
      "https://demo.example.test/sitemap-extra.xml",
    ]);
    expect(patch?.seo).toBeUndefined();
    expect(options?.dirty_paths).toEqual(["sitemaps"]);
  }, 20_000);

  it("七个顶部横向设置分组使用 Segmented tablist 导航并关联对应 tabpanel", async () => {
    await renderSettings("/p/demo/settings/config");
    const tablist = await screen.findByRole("tablist", { name: "项目设置分组" });
    expect(tablist.classList.contains("si-segmented")).toBe(true);
    expect(document.querySelector(".si-config-outline")).toBeNull();
    expect(within(tablist).getAllByRole("tab")).toHaveLength(7);

    const groups = [
      ["品牌信息", "brand-info", "basic"],
      ["数据抓取", "data-crawl", "source"],
      ["内容处理", "content-processing", "sku-grouping"],
      ["SEO配置", "seo-config", "seo"],
      ["EDM配置", "edm-config", "edm"],
      ["MCP配置", "mcp-config", "mcp"],
      ["本地文件", "files", "files"],
    ] as const;

    for (const [label, groupId, targetSectionId] of groups) {
      const tab = screen.getByRole("tab", { name: label });
      fireEvent.click(tab);
      await waitFor(() => expect(tab.getAttribute("aria-selected")).toBe("true"));
      expect(tab.id).toBe(`config-group-tab-${groupId}`);
      expect(tab.getAttribute("aria-controls")).toBe(`config-group-panel-${groupId}`);
      const panel = document.getElementById(`config-group-panel-${groupId}`);
      expect(panel?.getAttribute("role")).toBe("tabpanel");
      expect(panel?.getAttribute("aria-labelledby")).toBe(`config-group-tab-${groupId}`);
      expect(document.getElementById(targetSectionId)).toBeTruthy();
    }

    const firstTab = screen.getByRole("tab", { name: "品牌信息" });
    fireEvent.click(firstTab);
    fireEvent.keyDown(firstTab, { key: "ArrowRight" });
    await waitFor(() => expect(screen.getByRole("tab", { name: "数据抓取" }).getAttribute("aria-selected")).toBe("true"));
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

  it.each([
    ["crawl", "请求间隔（毫秒）", "0", "", "100", "400"],
    ["edm", "每封推荐产品数", "1", "24", "1", "12"],
    ["edm", "推荐冷却期（天）", "0", "", "1", "14"],
  ])("%s 的%s可清空重输，留空失焦时恢复有效值", async (section, label, min, max, step, next) => {
    await renderSettings("/p/demo/settings/config?section=" + section);
    const input = await screen.findByLabelText(label) as HTMLInputElement;
    expect([input.min, input.max, input.step]).toEqual([min, max, step]);
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "" } });
    expect(input.value).toBe("");
    fireEvent.change(input, { target: { value: next } });
    fireEvent.blur(input);
    expect(input.value).toBe(next);
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
    expect(input.value).toBe(next);
  });

  it("无 Feed 商品采集开关与缺货转下架天数可保存到抓取配置", async () => {
    const { updateConfig } = await renderSettings("/p/demo2/settings/config?section=crawl");
    const toggle = await screen.findByRole("checkbox", { name: "无 Feed 时自动采集商品" }) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    expect(screen.queryByLabelText("Feed 生成时间")).toBeNull();
    expect(screen.getByRole("checkbox", { name: "每周抓取产品页 SEO" })).toBeTruthy();
    fireEvent.focus(screen.getByRole("button", { name: "自动采集商品说明" }));
    expect((await screen.findByRole("tooltip")).textContent).toContain("无 Feed 时自动按站点平台特征（Shopify / WooCommerce / Magento）采集商品，不可用时回退商品 Sitemap/HTML。");
    fireEvent.click(toggle);
    fireEvent.change(screen.getByLabelText("缺货转下架天数"), { target: { value: "14" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(updateConfig).toHaveBeenCalledWith("demo2", {
      crawl: { auto_collect_products: true, missing_removed_after_days: 14 },
    }, { revision: "synthetic-revision", dirty_paths: ["crawl.auto_collect_products", "crawl.missing_removed_after_days"], clear: [] }));
  }, 20_000);

  it("SEO配置支持品牌词、薄内容与 URL 阈值保存，并支持诊断规则一键忽略与启用", async () => {
    const { mockApi, updateConfig } = await renderSettings("/p/demo2/settings/config?section=seo");
    updateConfig.mockImplementation(async (_id, config) => config as SiteConfig);
    const setRuleIgnored = vi.spyOn(mockApi.seo, "setRuleIgnored");

    const rulesList = await screen.findByRole("list", { name: "内置 SEO 诊断规则" });
    const firstRuleRow = rulesList.querySelector(".si-seo-rule-row") as HTMLElement;
    expect(firstRuleRow).toBeTruthy();
    fireEvent.click(within(firstRuleRow).getByRole("button", { name: "忽略规则" }));
    await waitFor(() => expect(setRuleIgnored).toHaveBeenCalledWith("demo2", expect.any(String), true));
    expect(await within(firstRuleRow).findByRole("button", { name: "启用规则" })).toBeTruthy();

    fireEvent.change(screen.getByRole("textbox", { name: "品牌词 / 标题后缀词（每行一项）" }), {
      target: { value: "Synthetic Brand \nOfficial Store\n" },
    });
    fireEvent.change(screen.getByLabelText("薄内容字数阈值"), { target: { value: "350" } });
    fireEvent.change(screen.getByLabelText("URL 最大长度阈值"), { target: { value: "120" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));

    await waitFor(() => expect(updateConfig).toHaveBeenCalledWith("demo2", {
      seo: {
        brand_terms: ["Synthetic Brand", "Official Store"],
        thin_content_words: 350,
        max_url_length: 120,
      },
    }, {
      revision: "synthetic-revision",
      dirty_paths: ["seo.thin_content_words", "seo.max_url_length", "seo.brand_terms"],
      clear: [],
    }));
  }, 20_000);

  it("EDM配置校验并保存折扣档位、UTM 命名模板与发信人默认值，保留旧首图配置", async () => {
    const { updateConfig } = await renderSettings("/p/demo2/settings/config?section=edm");
    updateConfig.mockImplementation(async (_id, config) => config as SiteConfig);

    const tiersInput = await screen.findByLabelText("可选折扣档位（%）") as HTMLInputElement;
    fireEvent.change(tiersInput, { target: { value: "0, 120" } });
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect((screen.getByRole("button", { name: "保存配置" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(tiersInput, { target: { value: "10, 15, 20, 15, 30" } });
    expect(screen.queryByLabelText("默认首图优先级")).toBeNull();
    expect(screen.getByRole("button", { name: "首图与选品规则说明" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("UTM campaign 命名模板"), { target: { value: "{date}-{theme}" } });
    fireEvent.change(screen.getByLabelText("默认发件人名称"), { target: { value: "Synthetic Brand Team" } });
    fireEvent.change(screen.getByLabelText("默认回复邮箱"), { target: { value: "team@demo.example.test" } });

    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(updateConfig).toHaveBeenCalledWith("demo2", {
      edm: {
        utm: { campaign_template: "{date}-{theme}" },
        discount_tiers: [10, 15, 20, 30],
        sender_name: "Synthetic Brand Team",
        reply_to: "team@demo.example.test",
      },
    }, {
      revision: "synthetic-revision",
      dirty_paths: [
        "edm.utm.campaign_template",
        "edm.sender_name",
        "edm.reply_to",
        "edm.discount_tiers",
      ],
      clear: [],
    }));
  }, 20_000);

  it("MCP配置支持标准 JSON 弹窗添加、编辑回填、连接测试与二次确认删除", async () => {
    const { mockApi } = await renderSettings("/p/demo/settings/config?section=mcp");
    const upsertSpy = vi.spyOn(mockApi.mcpServers!, "upsertJson");
    const getJsonSpy = vi.spyOn(mockApi.mcpServers!, "getJson");
    const testSpy = vi.spyOn(mockApi.mcpServers!, "test");
    const removeSpy = vi.spyOn(mockApi.mcpServers!, "remove");

    const list = await screen.findByRole("list", { name: "已添加的 MCP 服务" });
    expect(within(list).getByText("demo-search-mcp")).toBeTruthy();
    expect(within(list).getByText("STDIO")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "添加MCP" }));
    const addDialog = await screen.findByRole("dialog", { name: "添加 MCP 服务" });
    const textarea = within(addDialog).getByRole("textbox", { name: "MCP 服务 JSON" });
    fireEvent.change(textarea, { target: { value: "{ invalid" } });
    expect(await within(addDialog).findByRole("alert")).toBeTruthy();
    expect((within(addDialog).getByRole("button", { name: "添加" }) as HTMLButtonElement).disabled).toBe(true);

    const newServerJson = JSON.stringify({
      mcpServers: {
        "demo-http-mcp": {
          url: "https://mcp.example.test/sse",
          headers: { "X-Site-Scope": "synthetic" },
        },
      },
    }, null, 2);
    fireEvent.change(textarea, { target: { value: newServerJson } });
    fireEvent.click(within(addDialog).getByRole("button", { name: "添加" }));
    await waitFor(() => expect(upsertSpy).toHaveBeenCalledWith("demo", newServerJson, undefined));
    expect(await within(list).findByText("demo-http-mcp")).toBeTruthy();
    expect(within(list).getByText("SSE")).toBeTruthy();
    const service = screen.getByLabelText("LinkFlow MCP 服务") as HTMLInputElement;
    await waitFor(() => expect(service.list?.querySelector('option[value="demo-http-mcp"]')).toBeTruthy());
    fireEvent.change(service, { target: { value: "custom-demo" } });
    expect(service.value).toBe("custom-demo");

    const addedRow = within(list).getByText("demo-http-mcp").closest('[role="listitem"]') as HTMLElement;
    fireEvent.click(within(addedRow).getByRole("button", { name: "测试" }));
    await waitFor(() => expect(testSpy).toHaveBeenCalledWith("demo", "demo-http-mcp"));
    expect(await within(addedRow).findByText(/5 个工具/)).toBeTruthy();

    fireEvent.click(within(addedRow).getByRole("button", { name: "编辑" }));
    await waitFor(() => expect(getJsonSpy).toHaveBeenCalledWith("demo", "demo-http-mcp"));
    const editDialog = await screen.findByRole("dialog", { name: "编辑 MCP 服务 · demo-http-mcp" });
    const editTextarea = within(editDialog).getByRole("textbox", { name: "MCP 服务 JSON" }) as HTMLTextAreaElement;
    expect(editTextarea.value).toContain("demo-http-mcp");
    const renamedJson = JSON.stringify({
      mcpServers: {
        "demo-http-v2": {
          url: "https://mcp.example.test/mcp",
          type: "http",
          headers: { "X-Site-Scope": "synthetic" },
        },
      },
    }, null, 2);
    fireEvent.change(editTextarea, { target: { value: renamedJson } });
    fireEvent.click(within(editDialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(upsertSpy).toHaveBeenCalledWith("demo", renamedJson, { previousName: "demo-http-mcp" }));
    expect(await within(list).findByText("demo-http-v2")).toBeTruthy();
    expect(within(list).queryByText("demo-http-mcp")).toBeNull();

    const renamedRow = within(list).getByText("demo-http-v2").closest('[role="listitem"]') as HTMLElement;
    fireEvent.click(within(renamedRow).getByRole("button", { name: "删除" }));
    const confirmDialog = await screen.findByRole("dialog", { name: "删除 MCP 服务？" });
    expect(removeSpy).not.toHaveBeenCalled();
    fireEvent.click(within(confirmDialog).getByRole("button", { name: "取消" }));
    expect(removeSpy).not.toHaveBeenCalled();
    expect(within(list).getByText("demo-http-v2")).toBeTruthy();

    fireEvent.click(within(renamedRow).getByRole("button", { name: "删除" }));
    const confirmDialog2 = await screen.findByRole("dialog", { name: "删除 MCP 服务？" });
    fireEvent.click(within(confirmDialog2).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(removeSpy).toHaveBeenCalledWith("demo", "demo-http-v2"));
    await waitFor(() => expect(within(list).queryByText("demo-http-v2")).toBeNull());
  }, 20_000);

  it.each([
    ["父 SKU 固定结尾标记（如 CP）", "^(.+CP)[-_]?([A-Za-z0-9]+)$", "DEMO1223CP"],
    ['父无 "-" + 子加 "-变体"（首连字符拆分）', "^([^-]+)-(.+)$", "PROD1001"],
  ])("选择 %s 后立即预览并在卡片内保存", async (label, value, parent) => {
    const original = projectConfigs.demo2;
    const pref = "siteindex.parentSku.demo2";
    localStorage.setItem(pref, "false");
    try {
      const { mockApi } = await renderSettings("/p/demo2/settings/config?section=sku-grouping");
      fireEvent.click(await screen.findByLabelText("自动识别（推荐）"));
      fireEvent.click(screen.getByLabelText(label));
      const rule = { type: "regex", value, parent_source: "auto", case_insensitive: true };
      if (parent === "DEMO1223CP") {
        const input = screen.getByLabelText("父 SKU 结尾字母") as HTMLInputElement;
        expect(input.value).toBe("CP");
        fireEvent.change(input, { target: { value: "" } });
        expect((screen.getByText("保存并应用到产品页") as HTMLButtonElement).disabled).toBe(true);
        fireEvent.change(input, { target: { value: "AB" } });
        expect((screen.getByLabelText("正则表达式") as HTMLInputElement).value).toContain("AB)");
        fireEvent.change(input, { target: { value: "CP" } });
      }
      await screen.findByText(parent, { selector: "strong" }, { timeout: 5000 });
      fireEvent.click(screen.getByText("保存并应用到产品页"));
      await screen.findByText("配置已保存。", {}, { timeout: 5000 });
      expect((await mockApi.projects.get("demo2")).config.sku_grouping).toMatchObject({ mode: "auto", use_fallback_rule: true, rule });
      expect(localStorage.getItem(pref)).toBe("true");
      expect(screen.queryByText("保存并应用到产品页")).toBeNull();
      expect(screen.getByText("前往产品页查看")).toBeTruthy();
    } finally {
      projectConfigs.demo2 = original;
      localStorage.removeItem(pref);
    }
  }, 15_000);

  it("自动模式从示例归纳时启用规则，恢复时也恢复原启用状态", async () => {
    const { mockApi } = await renderSettings("/p/demo2/settings/config?section=sku-grouping");
    const preview = vi.spyOn(mockApi.sku!, "previewFamilies");
    fireEvent.click(await screen.findByLabelText("自动识别（推荐）"));
    fireEvent.change(screen.getByLabelText("父 SKU 示例"), { target: { value: "PROD1001" } });
    fireEvent.change(screen.getByLabelText("子 SKU 示例"), { target: { value: "PROD1001-Red" } });
    fireEvent.click(screen.getByText("自动生成规则"));
    await screen.findByText("恢复原规则");
    await waitFor(() => expect(preview).toHaveBeenLastCalledWith("demo2", expect.objectContaining({
      mode: "auto", use_fallback_rule: true, rule: expect.objectContaining({ type: "regex" }),
    })));
    fireEvent.click(screen.getByText("恢复原规则"));
    expect((screen.getByLabelText("仅靠自动结构识别") as HTMLInputElement).checked).toBe(true);
  });

  it("旧正则无损回显，升级默认开启标题前缀，切换分组前保护草稿", async () => {
    const { updateConfig, mockApi } = await renderSettings("/p/demo/settings/config?section=sku-grouping");
    const upgrade = await screen.findByRole("button", { name: "切换为自动识别" });
    expect((screen.getByLabelText("仅按 SKU 规则") as HTMLInputElement).checked).toBe(true);
    const radios = screen.getByRole("radiogroup", { name: "识别方式" });
    expect(within(radios).getAllByRole("radio")).toHaveLength(3);
    expect(within(document.getElementById("sku-grouping")!).queryByRole("tablist")).toBeNull();
    const advanced = screen.getByText("高级：自定义规则（旧）");
    expect(advanced.closest("details")?.open).toBe(false);
    fireEvent.click(advanced);
    expect((screen.getByLabelText("正则表达式") as HTMLInputElement).value).toBe("^(.+?)-[A-Z]$");
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await screen.findByText("配置未更改。");
    expect(updateConfig).not.toHaveBeenCalled();

    fireEvent.click(upgrade);
    expect((screen.getByLabelText("自动识别（推荐）") as HTMLInputElement).checked).toBe(true);
    expect(screen.getByLabelText("父 SKU 示例")).toBeTruthy();
    expect((screen.getByLabelText("结合商品标题前缀共同识别") as HTMLInputElement).checked).toBe(true);
    expect(await screen.findByText("Feed 变体组 2")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "SEO配置" }));
    await screen.findByRole("dialog", { name: "有未保存的修改" });
    fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    const project = await mockApi.projects.get("demo");
    const persisted = { ...project.config, sku_grouping: { ...project.config.sku_grouping!, mode: "auto" as const, use_title_prefix: true } };
    updateConfig.mockResolvedValueOnce(persisted);
    vi.mocked(mockApi.projects.get).mockResolvedValueOnce({ ...project, config: persisted });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await screen.findByText("配置已保存。");
    expect(updateConfig).toHaveBeenCalledWith("demo", { sku_grouping: { mode: "auto", use_title_prefix: true } }, {
      dirty_paths: ["sku_grouping.mode", "sku_grouping.use_title_prefix"], clear: [], revision: "synthetic-revision",
    });
  }, 20_000);

  it("关闭分组同步 enabled，回读不一致时保留草稿", async () => {
    const { updateConfig, mockApi } = await renderSettings("/p/demo/settings/config?section=sku-grouping");
    const original = await mockApi.projects.get("demo");
    updateConfig.mockResolvedValueOnce(original.config);
    fireEvent.click(await screen.findByLabelText("不分组"));
    expect(screen.getByText(/未启用父子 SKU 分组/)).toBeTruthy();
    expect(screen.queryByText("实时分组预览")).toBeNull();
    expect(screen.queryByText("手动特例映射（最高优先级）")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await screen.findByText("配置保存失败，草稿已保留");
    expect(updateConfig).toHaveBeenCalledWith("demo", { sku_grouping: { enabled: false, mode: "off" } }, {
      dirty_paths: ["sku_grouping.enabled", "sku_grouping.mode"], clear: [], revision: "synthetic-revision",
    });
    expect((screen.getByLabelText("不分组") as HTMLInputElement).checked).toBe(true);
  });

  it("双栏工作台筛选家族，分流页面发现并将 Feed 建议带入手动归组", async () => {
    const { mockApi } = await renderSettings("/p/demo2/settings/config?section=sku-grouping");
    const suggest = vi.spyOn(mockApi.sku!, "suggestRule");
    fireEvent.click(await screen.findByLabelText("自动识别（推荐）"));
    const title = screen.getByLabelText("结合商品标题前缀共同识别") as HTMLInputElement;
    expect(title.checked).toBe(true);
    const samples = () => within(screen.getByRole("list", { name: "分组样例" }));
    await screen.findByRole("list", { name: "分组样例" });
    expect(screen.getByText("手动特例映射（最高优先级）").closest(".si-config-grouping-workbench")?.contains(screen.getByText("实时分组预览"))).toBe(true);
    expect((screen.getByText("自动生成规则") as HTMLButtonElement).disabled).toBe(true);
    expect(within(screen.getByRole("group", { name: "识别依据" })).getAllByRole("button")).toHaveLength(7);
    expect(samples().getAllByRole("listitem").length).toBeGreaterThan(8);
    fireEvent.click(screen.getByRole("button", { name: /标题前缀 \d/ }));
    expect(samples().queryByText("DEMO-P")).toBeNull();
    const search = screen.getByLabelText("搜索分组预览");
    fireEvent.change(search, { target: { value: "背包" } });
    await waitFor(() => expect(samples().getAllByRole("listitem")).toHaveLength(1));
    expect(samples().getByText("DEMO001CP")).toBeTruthy();
    fireEvent.change(search, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "全部" }));
    fireEvent.click(title);
    await waitFor(() => expect(samples().queryByText("DEMO001CP")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "页面发现 (7)" }));
    expect(screen.getAllByText("页面发现产品，暂不处理")).toHaveLength(7);
    expect(screen.getByText("DEMO-PAGE-01")).toBeTruthy();
    expect(screen.queryByText("加入示例")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Feed 未归组 / }));
    expect(screen.queryByText("DEMO-PAGE-01")).toBeNull();
    fireEvent.change(screen.getByLabelText("未归组原因"), { target: { value: "single_product" } });
    fireEvent.change(screen.getByLabelText("搜索未归组 SKU"), { target: { value: "cp01b" } });
    await waitFor(() => expect(screen.getAllByText("采纳推荐")).toHaveLength(1));
    expect(screen.getByText(/建议父项：DEMO001CP/)).toBeTruthy();
    fireEvent.click(screen.getByText("采纳推荐"));
    expect((screen.getByLabelText("父 SKU 示例") as HTMLInputElement).value).toBe("DEMO001CP");
    expect((screen.getByLabelText("子 SKU 示例") as HTMLInputElement).value).toBe("DEMO001CP01B");
    fireEvent.click(screen.getByRole("button", { name: /^已归组家族 / }));
    expect(await screen.findByText("示例指定 1")).toBeTruthy();
    expect(suggest).not.toHaveBeenCalled();
    expect((screen.getByText("自动生成规则") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByLabelText("自定义规则"));
    fireEvent.click(await screen.findByRole("button", { name: /^冲突与跳过 / }));
    expect(screen.getByText(/识别依据冲突（/)).toBeTruthy();
    expect(screen.getByText(/父 SKU 同名跳过（/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("父 SKU 示例"), { target: { value: "OTHER" } });
    fireEvent.click(screen.getByText("自动生成规则"));
    expect(await screen.findByText(/现有规则保持不变/)).toBeTruthy();
    expect(screen.queryByText("恢复原规则")).toBeNull();
    fireEvent.change(screen.getByLabelText("父 SKU 示例"), { target: { value: "DEMO001CP" } });
    fireEvent.click(screen.getByText("批量粘贴"));
    fireEvent.change(screen.getByLabelText("批量粘贴示例"), { target: { value: "ABC -> ABC-RED-L\n10025: 10025-1, 10025-2" } });
    fireEvent.click(screen.getByText("导入示例"));
    fireEvent.click(screen.getByText("自动生成规则"));
    await screen.findByText(/已生成规则/);
    expect(suggest).toHaveBeenLastCalledWith("demo2", [
      { parent: "DEMO001CP", child: "DEMO001CP01B" }, { parent: "ABC", child: "ABC-RED-L" },
      { parent: "10025", child: "10025-1" }, { parent: "10025", child: "10025-2" },
    ], { mode: "auto", existing_rule: { type: "separator", value: "-" }, use_title_prefix: false });
    expect((screen.getByLabelText("自定义规则") as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText("正则表达式") as HTMLInputElement).value).toContain("|");
    fireEvent.click(screen.getByText("恢复原规则"));
    expect((screen.getByLabelText("分隔符") as HTMLInputElement).value).toBe("-");
    expect(screen.queryByText("恢复原规则")).toBeNull();
    fireEvent.click(title);
    expect(title.checked).toBe(true);
  }, 20_000);

  it.each(["全部", "部分"])("匹配%s推荐时归并相同父项并立即刷新预览", async mode => {
    const { mockApi } = await renderSettings("/p/demo2/settings/config?section=sku-grouping");
    const preview = vi.fn<NonNullable<NonNullable<typeof mockApi.sku>["previewFamilies"]>>().mockResolvedValue({
      parents: 0, children: 0, samples: [], unmatched: 4, unmatched_samples: [
        { sku: "SAMPLE-1", reason: "single_product", suggested_parent: "GROUP" },
        { sku: "SAMPLE-2", reason: "single_product", suggested_parent: "GROUP" },
        { sku: "SAMPLE-3", reason: "single_product", suggested_parent: "OTHER" },
        { sku: "SAMPLE-4", reason: "single_product" },
      ],
    });
    mockApi.sku!.previewFamilies = preview;
    fireEvent.click(await screen.findByLabelText("自动识别（推荐）"));
    fireEvent.click(await screen.findByRole("button", { name: "Feed 未归组 (4)" }));
    const pairs = [{ parent: "GROUP", child: "SAMPLE-1" }, { parent: "GROUP", child: "SAMPLE-2" }];
    if (mode === "部分") {
      fireEvent.click(screen.getByLabelText("全选推荐（0/3）"));
      fireEvent.click(screen.getByLabelText("选择推荐归组 SAMPLE-3"));
      fireEvent.click(screen.getByText("匹配已勾选（2）"));
    } else {
      pairs.push({ parent: "OTHER", child: "SAMPLE-3" });
      fireEvent.click(screen.getByText("一键匹配全部推荐（3）"));
    }
    await waitFor(() => expect(preview).toHaveBeenLastCalledWith("demo2", expect.objectContaining({ examples: pairs })));
    expect(screen.getAllByDisplayValue("GROUP")).toHaveLength(1);
    expect(screen.getByDisplayValue("SAMPLE-1, SAMPLE-2")).toBeTruthy();
    expect(screen.getByText(mode === "部分" ? "1 组 · 2 子 SKU" : "2 组 · 3 子 SKU")).toBeTruthy();
    expect(screen.queryByText("一键匹配全部推荐（3）")).toBeNull();
    fireEvent.click(screen.getByText("加入示例"));
    expect(screen.getByDisplayValue("SAMPLE-4")).toBeTruthy();
  });

  it("粘贴去重并迁移子项，搜索后按原索引编辑和删除且保留隐藏组", async () => {
    const { mockApi } = await renderSettings("/p/demo2/settings/config?section=sku-grouping");
    const preview = vi.spyOn(mockApi.sku!, "previewFamilies");
    fireEvent.click(await screen.findByLabelText("自动识别（推荐）"));
    fireEvent.click(screen.getByText("批量粘贴"));
    fireEvent.change(screen.getByLabelText("批量粘贴示例"), { target: {
      value: "OLD: A1\nPA: A2, A2\nPB: B1\nPC: C1\nPD: D1\nPA: A1",
    } });
    fireEvent.click(screen.getByText("导入示例"));
    expect(screen.getByText("4 组 · 5 子 SKU")).toBeTruthy();
    expect(screen.getByDisplayValue("A2, A1")).toBeTruthy();
    expect(screen.queryByDisplayValue("OLD")).toBeNull();
    const search = screen.getByLabelText("搜索手动归组");
    fireEvent.change(search, { target: { value: "pc" } });
    await waitFor(() => expect(screen.getAllByLabelText(/父 SKU 示例/)).toHaveLength(1));
    fireEvent.change(screen.getByLabelText("第 3 组子 SKU 示例"), { target: { value: "C2" } });
    fireEvent.change(search, { target: { value: "b1" } });
    await waitFor(() => expect(screen.getByDisplayValue("PB")).toBeTruthy());
    fireEvent.click(screen.getByText("移除"));
    fireEvent.change(search, { target: { value: "" } });
    await waitFor(() => expect(screen.getAllByLabelText(/父 SKU 示例/)).toHaveLength(3));
    expect(screen.getByText("3 组 · 4 子 SKU")).toBeTruthy();
    expect(preview).toHaveBeenLastCalledWith("demo2", expect.objectContaining({ examples: [
      { parent: "PA", child: "A2" }, { parent: "PA", child: "A1" },
      { parent: "PC", child: "C2" }, { parent: "PD", child: "D1" },
    ] }));
    fireEvent.click(screen.getByText("清空全部"));
    expect(screen.queryByText("3 组 · 4 子 SKU")).toBeNull();
  });

  it("增量生成保留旧正则分支，恢复原规则时保留手动归组", async () => {
    const { mockApi } = await renderSettings("/p/demo/settings/config?section=sku-grouping");
    const suggest = vi.spyOn(mockApi.sku!, "suggestRule");
    fireEvent.click(await screen.findByLabelText("自动识别（推荐）"));
    fireEvent.change(screen.getByLabelText("父 SKU 示例"), { target: { value: "DEMO001CP" } });
    fireEvent.change(screen.getByLabelText("子 SKU 示例"), { target: { value: "DEMO001CP01B" } });
    fireEvent.click(screen.getByLabelText("自定义规则"));
    expect(screen.getByText("高级：自定义规则").closest("details")?.open).toBe(true);
    const regex = screen.getByLabelText("正则表达式") as HTMLInputElement;
    const original = regex.value;
    fireEvent.click(screen.getByText("自动生成规则"));
    expect(await screen.findByText(/已保留原有规则并合并新增规则/)).toBeTruthy();
    expect(suggest).toHaveBeenCalledWith("demo", [{ parent: "DEMO001CP", child: "DEMO001CP01B" }],
      { mode: "auto", existing_rule: { type: "regex", value: original }, use_title_prefix: true });
    expect(new RegExp(regex.value).exec("DEMO03-S")?.[1]).toBe("DEMO03");
    expect(new RegExp(regex.value).exec("DEMO001CP01B")?.slice(1).find(Boolean)).toBe("DEMO001CP");
    fireEvent.click(screen.getByText("恢复原规则"));
    expect(regex.value).toBe(original);
    expect((screen.getByLabelText("子 SKU 示例") as HTMLInputElement).value).toBe("DEMO001CP01B");
    expect(screen.queryByText(/已生成规则/)).toBeNull();
  });

  it("保存三行多子项示例，回读合并后逐行移除并显式清空", async () => {
    const { mockApi, updateConfig } = await renderSettings("/p/demo/settings/config?section=sku-grouping");
    await screen.findByLabelText("结合商品标题前缀补充识别");
    const examples = [
      { parent: "DEMO001CP", child: "DEMO001CP01B" }, { parent: "DEMO001CP", child: "DEMO001CP02G" },
      { parent: "ABC", child: "ABC-RED-L" }, { parent: "SET", child: "10025-1" },
    ];
    fireEvent.click(screen.getByText("+ 添加一组"));
    fireEvent.click(screen.getByText("+ 添加一组"));
    for (const [i, pair] of [examples[0]!, examples[2]!, examples[3]!].entries()) {
      fireEvent.change(screen.getAllByLabelText(/父 SKU 示例/)[i]!, { target: { value: pair.parent } });
      fireEvent.change(screen.getAllByLabelText(/子 SKU 示例/)[i]!, { target: { value: i ? pair.child : pair.child + "、 DEMO001CP02G" } });
    }
    expect(await screen.findByText("示例指定 4")).toBeTruthy();
    const families = within(screen.getByRole("list", { name: "分组样例" }));
    for (const parent of ["DEMO001CP", "ABC", "SET"]) expect(families.getByText(parent)).toBeTruthy();
    expect(screen.queryByText("第 2 组父 SKU 示例")).toBeNull();
    fireEvent.click(screen.getByText("保存配置"));
    await screen.findByText("配置已保存。");
    expect(updateConfig).toHaveBeenCalledWith("demo", { sku_grouping: { examples } }, expect.objectContaining({ clear: [] }));
    expect((await mockApi.projects.get("demo")).config.sku_grouping?.examples).toEqual(examples);
    expect(screen.getAllByLabelText(/子 SKU 示例/)).toHaveLength(3);
    expect(screen.getByDisplayValue("DEMO001CP01B, DEMO001CP02G")).toBeTruthy();
    for (const _ of screen.getAllByLabelText(/子 SKU 示例/)) fireEvent.click(screen.getAllByText("移除")[0]!);
    expect((screen.getByLabelText("父 SKU 示例") as HTMLInputElement).value).toBe("");
    fireEvent.click(screen.getByText("保存配置"));
    await waitFor(() => expect(updateConfig).toHaveBeenLastCalledWith("demo", { sku_grouping: { examples: [] } },
      expect.objectContaining({ clear: ["sku_grouping.examples"] })));
    await waitFor(async () => expect((await mockApi.projects.get("demo")).config.sku_grouping?.examples).toEqual([]));
  }, 20_000);

  it("原分隔符可编辑，高级正则校验并保留父项来源与大小写", async () => {
    const { mockApi } = await renderSettings("/p/demo2/settings/config?section=sku-grouping");
    const preview = vi.spyOn(mockApi.sku!, "previewFamilies");
    fireEvent.click(await screen.findByLabelText("仅按 SKU 规则"));
    fireEvent.click(screen.getByText(/高级：自定义规则/));
    expect((screen.getByLabelText("分隔符") as HTMLInputElement).value).toBe("-");
    fireEvent.change(screen.getByLabelText("分隔符"), { target: { value: "_" } });
    expect(preview).toHaveBeenCalledWith("demo2", { enabled: true, mode: "rule", rule: { type: "separator", value: "_" } });
    fireEvent.click(screen.getByText("改用正则表达式"));
    fireEvent.change(screen.getByLabelText("正则表达式"), { target: { value: "(" } });
    expect((screen.getByRole("button", { name: "保存配置" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("正则表达式"), { target: { value: "^(.+CP)(.+)$" } });
    fireEvent.change(screen.getByLabelText("父项来源"), { target: { value: "feed" } });
    fireEvent.click(screen.getByLabelText("大小写不敏感"));
    expect(preview).toHaveBeenLastCalledWith("demo2", { enabled: true, mode: "rule",
      rule: { type: "regex", value: "^(.+CP)(.+)$", parent_source: "feed", case_insensitive: true },
    });
  }, 15_000);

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
    }), { revision: "synthetic-revision" }));
  }, 20_000);

  it.each([
    ["/p/demo/settings/categories", "categories", "分类设置", "内容处理"],
    ["/p/demo/settings/files", "files", "本地文件校验", "本地文件"],
    ["/p/demo/settings/config?section=categories", "categories", "分类设置", "内容处理"],
    ["/p/demo/settings/config?section=blog-recognition", "blog-recognition", "博客内容识别", "内容处理"],
    ["/p/demo/settings/config?section=watched-categories", "watched-categories", "库存页重点关注分类", "内容处理"],
    ["/p/demo/settings/config?section=seo", "seo", "关键词与竞争监控", "SEO配置"],
    ["/p/demo/settings/config?section=seo-gsc", "seo-gsc", "分析快照数据源（GSC / GA4）", "SEO配置"],
    ["/p/demo/settings/config?section=edm", "edm", "选品规则与促销档位", "EDM配置"],
    ["/p/demo/settings/config?section=integrations", "integrations", "外部工具绑定（LinkFlow）", "MCP配置"],
    ["/p/demo/settings/config?section=mcp", "mcp", "MCP 服务列表", "MCP配置"],
  ] as const)("深链入口 %s 自动切到 %s 区块与对应横向分组", async (entry, section, heading, group) => {
    await renderSettings(entry);

    expect(await screen.findByRole("heading", { name: heading })).toBeTruthy();
    const frame = document.querySelector(".si-page-frame-project.is-content");
    expect(frame?.querySelector(".si-page-frame-header .si-project-header-single")).toBeTruthy();
    expect(frame?.querySelector(".si-page-frame-body .si-project-config-page .si-tab-panel")).toBeTruthy();
    expect(document.getElementById(section)).toBeTruthy();
    expect(within(screen.getByRole("tablist", { name: "项目设置分组" })).getAllByRole("tab")).toHaveLength(7);
    expect(screen.getByRole("tab", { name: group }).getAttribute("aria-selected")).toBe("true");
    await waitFor(() => expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalledWith({ block: "start" }));
    expect(vi.mocked(HTMLElement.prototype.scrollIntoView).mock.contexts).toContain(document.getElementById(section));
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
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await screen.findByText("配置已保存。");
    updateConfig.mockClear();
    fireEvent.click(screen.getByRole("tab", { name: "内容处理" }));
    fireEvent.change(screen.getByPlaceholderText("例如：户外灯具"), { target: { value: "自定义关注分类" } });
    fireEvent.change(screen.getByPlaceholderText("例如：outdoor-lights"), { target: { value: "demo-watched-category" } });
    fireEvent.change(screen.getByLabelText("分类 URL"), { target: { value: "https://demo-store.example.test/collections/demo-watched-category" } });
    fireEvent.click(screen.getByRole("button", { name: "添加关注分类" }));

    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(updateConfig).toHaveBeenCalledWith("demo", {
      categories: { watched: expect.arrayContaining([expect.objectContaining({ slug: "demo-watched-category" })]) },
    }, { revision: "synthetic-revision", dirty_paths: ["categories.watched"], clear: [] }));
    await waitFor(async () => expect((await mockApi.projects.get("demo")).config.categories.watched).toEqual(expect.arrayContaining([expect.objectContaining({ slug: "demo-watched-category" })])));
    await screen.findByText("配置已保存。");
    await waitFor(() => expect((screen.getByRole("button", { name: "保存配置" }) as HTMLButtonElement).disabled).toBe(false));

    updateConfig.mockClear();
    fireEvent.change(screen.getByPlaceholderText("例如：户外灯具"), { target: { value: "未保存关注分类" } });
    fireEvent.change(screen.getByPlaceholderText("例如：outdoor-lights"), { target: { value: "unsaved-watched-category" } });
    fireEvent.change(screen.getByLabelText("分类 URL"), { target: { value: "https://demo-store.example.test/collections/unsaved-watched-category" } });
    fireEvent.click(screen.getByRole("button", { name: "添加关注分类" }));

    fireEvent.click(await screen.findByRole("button", { name: "保存并重新归类" }));
    await waitFor(() => expect(saveCategories).toHaveBeenCalledOnce());
    await screen.findByText("分类配置已保存并重新归类。", {}, { timeout: 5000 });
    await waitFor(async () => expect((await mockApi.projects.get("demo")).config.categories.watched).toEqual(expect.arrayContaining([expect.objectContaining({ slug: "demo-watched-category" })])));
    expect((await mockApi.projects.get("demo")).config.categories.watched).not.toEqual(expect.arrayContaining([expect.objectContaining({ slug: "unsaved-watched-category" })]));
    expect(saveCategories).toHaveBeenCalledWith("demo", expect.objectContaining({
      watched: expect.arrayContaining([expect.objectContaining({ slug: "demo-watched-category" })]),
    }), { revision: "synthetic-revision" });
    expect(updateConfig).not.toHaveBeenCalled();
    expect(screen.getByText("未保存关注分类")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(updateConfig).toHaveBeenCalledWith("demo", expect.objectContaining({ categories: expect.any(Object) }), expect.objectContaining({ revision: "synthetic-category-revision" })));
    await waitFor(() => expect((screen.getByRole("button", { name: "保存配置" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("tab", { name: "品牌信息" }));
    expect((await screen.findByLabelText("域名") as HTMLInputElement).value).toBe("saved.example.test");

    fireEvent.click(screen.getByRole("tab", { name: "本地文件" }));
    fireEvent.click(await screen.findByRole("button", { name: "校验全部并保存报告" }));
    await waitFor(() => expect(validateFiles).toHaveBeenCalledWith("demo"));
  }, 20_000);

  it("旧 Desktop bridge 缺少 GSC 方法时仍能编辑并保存本地项目配置", async () => {
    const { updateConfig } = await renderSettings("/p/demo/settings/config?section=seo", true);

    expect(await screen.findByText("分析快照数据源（GSC / GA4）")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "品牌信息" }));
    fireEvent.change(await screen.findByLabelText("一句话定位"), { target: { value: "本地设置仍可使用" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));

    await waitFor(() => expect(updateConfig).toHaveBeenCalledWith("demo", { brand: { tagline: "本地设置仍可使用" } }, {
      revision: "synthetic-revision", dirty_paths: ["brand.tagline"], clear: [],
    }));
  }, 20_000);

  it("GSC 只读展示时保存其他设置仍保留已有属性与未保存草稿", async () => {
    const { updateConfig } = await renderSettings(
      "/p/demo/settings/config?section=seo",
      false,
      "sc-domain:demo.example.test",
    );
    updateConfig.mockImplementation(async (_id, config) => config as SiteConfig);

    expect(await screen.findByText("分析快照数据源（GSC / GA4）")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Search Console 属性" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "每周抓取产品页 SEO" })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "品牌信息" }));
    fireEvent.change(await screen.findByLabelText("一句话定位"), { target: { value: "保留的未保存草稿" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));

    await waitFor(() => expect(updateConfig).toHaveBeenCalledWith("demo", { brand: { tagline: "保留的未保存草稿" } }, {
      revision: "synthetic-revision", dirty_paths: ["brand.tagline"], clear: [],
    }));
  }, 20_000);

  it("缺少 GSC bridge 时保存其他设置也不清除原有 GSC 配置", async () => {
    const { updateConfig } = await renderSettings(
      "/p/demo/settings/config?section=seo",
      true,
      "sc-domain:demo.example.test",
    );
    updateConfig.mockImplementation(async (_id, config) => config as SiteConfig);

    expect(await screen.findByText("分析快照数据源（GSC / GA4）")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "品牌信息" }));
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
    const { mockApi, updateConfig, queryClient } = await renderSettings("/p/demo2/settings/config");
    const original = (await mockApi.projects.get("demo2")).config.brand.tagline;
    updateConfig.mockRejectedValue({ code: "CONFIG_INVALID", message: "配置已在别处更新，请刷新后再保存。" });
    fireEvent.change(await screen.findByLabelText("一句话定位"), { target: { value: "未保存的虚构草稿" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    expect(await screen.findByText("配置保存失败，草稿已保留")).toBeTruthy();
    expect(screen.getByRole("button", { name: "载入最新配置" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
    expect((screen.getByLabelText("一句话定位") as HTMLInputElement).value).toBe("未保存的虚构草稿");
    expect((await mockApi.projects.get("demo2")).config.brand.tagline).toBe(original);
    expect(updateConfig.mock.calls[0]?.[2]?.revision).toBe("synthetic-revision");
    await queryClient.invalidateQueries({ queryKey: projectQueryKeys.detail("demo2") });
    expect((screen.getByLabelText("一句话定位") as HTMLInputElement).value).toBe("未保存的虚构草稿");
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(updateConfig).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("button", { name: "载入最新配置" }));
    await waitFor(() => expect((screen.getByLabelText("一句话定位") as HTMLInputElement).value).toBe(original ?? ""));
  }, 20_000);

  it("分类后台刷新与 revision 冲突均保留草稿，显式载入后才采用最新规则", async () => {
    const { mockApi, saveCategories, queryClient } = await renderSettings("/p/demo2/settings/categories");
    const pattern = await screen.findByRole("textbox", { name: "分类 URL 规则 1" }) as HTMLInputElement;
    fireEvent.change(pattern, { target: { value: "/draft/{slug}" } });
    const current = await mockApi.categories.get("demo2");
    vi.mocked(mockApi.categories.get).mockResolvedValue({ ...current, url_pattern: "/external/{slug}", revision: "external-revision" });
    await queryClient.invalidateQueries({ queryKey: ["categories", "demo2"] });
    expect(pattern.value).toBe("/draft/{slug}");
    saveCategories.mockRejectedValue(new Error("配置已在别处更新"));
    fireEvent.click(screen.getByRole("button", { name: "保存并重新归类" }));
    expect(await screen.findByText("分类保存失败，草稿已保留")).toBeTruthy();
    expect(pattern.value).toBe("/draft/{slug}");
    expect(saveCategories.mock.calls[0]?.[2]).toEqual({ revision: "synthetic-revision" });
    fireEvent.click(screen.getByRole("button", { name: "载入最新配置" }));
    await waitFor(() => expect(pattern.value).toBe("/external/{slug}"));
  });

  it("离开设置页时可以继续编辑或保存并离开，保存失败则停留", async () => {
    const { updateConfig } = await renderSettings("/p/demo/settings/config");
    fireEvent.change(await screen.findByLabelText("域名"), { target: { value: "draft.example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "离开设置" }));
    expect(await screen.findByRole("dialog", { name: "有未保存的修改" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    expect(screen.getByTestId("location").textContent).toContain("settings/config");
    updateConfig.mockRejectedValueOnce(new Error("revision conflict"));
    fireEvent.click(screen.getByRole("button", { name: "离开设置" }));
    fireEvent.click(screen.getByRole("button", { name: "保存并离开" }));
    await waitFor(() => expect(updateConfig).toHaveBeenCalledOnce());
    await waitFor(() => expect((screen.getByRole("button", { name: "保存并离开" }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getByTestId("location").textContent).toContain("settings/config");
    fireEvent.click(screen.getByRole("button", { name: "保存并离开" }));
    expect(await screen.findByText("概览目标")).toBeTruthy();
  });

  it("分类草稿切组支持保存并离开，主配置不反向覆盖已保存规则", async () => {
    const { mockApi, saveCategories, updateConfig } = await renderSettings("/p/demo2/settings/categories");
    fireEvent.change(await screen.findByRole("textbox", { name: "分类 URL 规则 1" }), { target: { value: "/saved/{slug}" } });
    fireEvent.click(screen.getByRole("tab", { name: "品牌信息" }));
    fireEvent.click(screen.getByRole("button", { name: "保存并离开" }));
    expect(await screen.findByLabelText("域名", {}, { timeout: 5000 })).toBeTruthy();
    expect(saveCategories).toHaveBeenCalledOnce();
    expect(updateConfig).not.toHaveBeenCalled();
    expect((await mockApi.projects.get("demo2")).config.categories.url_pattern).toContain("/saved/{slug}");
  });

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
