// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { DesignTokens, SiteIndexApi } from "@siteindex/shared";
import { resetTestApiOverrides, setTestApiOverrides } from "../api";
import { DesignPage } from "./DesignPage";
import { parseDesignColor } from "./design/color-format";
import { ToastProvider } from "../components";

const tokensFixture: DesignTokens = {
  extracted_at: "2026-11-10T10:00:00Z",
  source_pages: ["https://demo.example.test/"],
  css_variables: { "--color-primary": "#2F5D3A", "--font-body": "Inter" },
  color: {
    primary: "#2F5D3A", text: "#222222", background: "#FFFFFF", palette: [],
    roles: {
      primary: { value: "#2F5D3A", source: "--color-primary", confidence: 0.98 },
      secondary: null,
      text: { value: "#222222", source: "body color", confidence: 0.9 },
      text_muted: null,
      background: { value: "#FFFFFF", source: "html background-color", confidence: 0.96 },
      surface: null,
      border: null,
      sale: null,
      link: { value: "#2B6480", source: "a color", confidence: 0.88 },
    },
  },
  typography: {
    font_families: { heading: "Lora, serif", body: "Inter, sans-serif", mono: "Consolas, monospace" },
    scale: {
      h1: { size: "40px", weight: 700, line_height: "48px", letter_spacing: "-0.02em" },
      h2: { size: "28px", weight: 600, line_height: "36px" },
      h3: { size: "20px", weight: 600, line_height: "28px" },
      h4: { size: "18px", weight: 600, line_height: "26px" },
      h5: { size: "16px", weight: 600, line_height: "24px" },
      h6: { size: "14px", weight: 600, line_height: "20px" },
      body: { size: "16px", weight: 400, line_height: "26px" },
      small: { size: "13px", weight: 400, line_height: "20px" },
      caption: { size: "12px", weight: 400, line_height: "18px" },
    },
  },
  spacing: [], radius: [], shadow: [], components: {}, assets: {},
  buttons: {
    primary: { background: "#2F5D3A", text_color: "#FFFFFF", border: null, border_radius: "4px", padding: "12px 24px", font_size: "14px", font_weight: 600 },
    secondary: { background: null, text_color: "#2F5D3A", border: "1px solid #2F5D3A", border_radius: "4px", padding: "12px 24px", font_size: "14px", font_weight: 600 },
    outline: { background: null, text_color: "#2F5D3A", border: "1px solid #2F5D3A", border_radius: "4px", padding: "12px 24px", font_size: "14px", font_weight: 600 },
  },
};

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
});

afterEach(() => {
  cleanup();
  resetTestApiOverrides();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function createDesignApi(
  tokens: DesignTokens | null = tokensFixture,
  artifactPaths: { tokens?: string; brand?: string } | undefined = {
    tokens: "index/design/tokens.json",
    brand: "index/design/brand.md",
  },
  screenshots: { name: string; path: string }[] = [],
) {
  const copyText = vi.fn(async () => undefined);
  const openPath = vi.fn(async (_path: string) => undefined);
  const api = {
    projects: { get: vi.fn(async () => ({ summary: { id: "demo", name: "演示项目", domain: "demo.example.test", platform: "other", path: "C:/demo" } })) },
    design: { get: vi.fn(async () => ({ tokens, screenshots, ...(artifactPaths ? { artifact_paths: artifactPaths } : {}) })) },
    jobs: { onProgress: vi.fn(() => () => undefined), onFinished: vi.fn(() => () => undefined), run: vi.fn(async () => ({ runId: "run-1" })) },
    shell: { copyText, openPath, openExternal: vi.fn(async () => undefined) },
  } as unknown as SiteIndexApi;
  return { api, copyText, openPath };
}

async function renderDesignPage(api: SiteIndexApi) {
  setTestApiOverrides({
    api,
    apiErrorMessage: (error: unknown, fallback: string) =>
      typeof error === "object" && error !== null && "message" in error && typeof error.message === "string"
        ? error.message
        : fallback,
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <ToastProvider>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/p/demo/design"]}>
          <Routes><Route path="/p/:id/design" element={<DesignPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </ToastProvider>,
  );
}

describe("DesignPage Token v2", () => {
  it("将设计提取时间标注来源并放在区块说明行", async () => {
    const { api } = createDesignApi();
    await renderDesignPage(api);

    expect(await screen.findByRole("button", { name: "重新抓取设计规范" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "复制 Token（JSON）" })).toBeTruthy();

    const dateNote = await screen.findByText(/提取于/);
    expect(dateNote.classList.contains("si-design-data-date")).toBe(true);
    expect(dateNote.closest(".si-tab-panel")).toBeTruthy();
  });

  it("展示颜色角色来源与置信度、完整字号层级、按钮规范和 CSS 变量分段", async () => {
    const { api } = createDesignApi();
    await renderDesignPage(api);

    expect(await screen.findByRole("heading", { name: "颜色角色" })).toBeTruthy();
    expect(document.querySelector(".si-design-role-content code")?.textContent).toBe("--color-primary");
    expect(screen.getByText("置信度 98%")).toBeTruthy();
    const variables = document.querySelector<HTMLElement>(".si-design-css-variables");
    expect(variables?.textContent).toContain("--color-primary");
    expect(screen.queryByRole("heading", { name: "间距 · 圆角 · 阴影" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "字体与按钮" }));
    expect(screen.getByText("一级标题 H1")).toBeTruthy();
    expect(screen.getByText("六级标题 H6")).toBeTruthy();
    expect(screen.getByText("说明 Caption")).toBeTruthy();
    expect((screen.getByText("示例页面标题") as HTMLElement).dataset.fontStack).toBe("Lora, serif");
    expect((screen.getByText("这是一段用于预览正文排版的虚构文本。") as HTMLElement).dataset.fontStack).toBe("Inter, sans-serif");
    expect(screen.getByText("示例页面标题").style.fontWeight).toBe("600");
    expect(document.querySelector(".si-design-type-row .si-design-type-metrics")?.textContent).toContain("字距 -0.02em");
    expect(screen.getByRole("heading", { name: "按钮规范" })).toBeTruthy();
    expect(screen.getByText("描边按钮")).toBeTruthy();
    expect(screen.getByRole("button", { name: "更多操作" })).toBeTruthy();
  });

  it("颜色角色同时展示并分别复制 HEX 与 RGB", async () => {
    const { api, copyText } = createDesignApi();
    await renderDesignPage(api);

    const role = (await screen.findByText("主色")).closest(".si-design-role");
    if (!role) throw new Error("缺少主色卡片");
    expect(role.textContent).toContain("HEX #2F5D3A");
    expect(role.textContent).toContain("RGB rgb(47, 93, 58)");
    fireEvent.click(within(role as HTMLElement).getByRole("button", { name: /复制 HEX/ }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith("#2F5D3A"));
    fireEvent.click(within(role as HTMLElement).getByRole("button", { name: /复制 RGB/ }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith("rgb(47, 93, 58)"));
  });

  it("短 HEX 可展开，不可识别的色值不伪造格式与复制操作", async () => {
    const tokens = structuredClone(tokensFixture);
    tokens.color.roles!.primary!.value = "#abc";
    tokens.color.roles!.text!.value = "rgb(34, 34, 34)";
    tokens.color.roles!.link!.value = "var(--link-color)";
    const { api } = createDesignApi(tokens);
    await renderDesignPage(api);

    const primary = (await screen.findByText("主色")).closest(".si-design-role");
    const text = screen.getByText("正文文字").closest(".si-design-role");
    const link = screen.getByText("链接").closest(".si-design-role");
    expect(primary?.textContent).toContain("HEX #AABBCC");
    expect(primary?.textContent).toContain("RGB rgb(170, 187, 204)");
    expect(text?.textContent).toContain("HEX #222222");
    expect(link?.textContent).toContain("原值：var(--link-color)");
    expect(link?.querySelectorAll("button")).toHaveLength(0);
  });

  it("缺失的 Token v2 字段显示未识别状态，不用旧值补造", async () => {
    const tokens = structuredClone(tokensFixture);
    if (tokens.color.roles) tokens.color.roles.link = null;
    tokens.typography.font_families = {};
    delete tokens.typography.scale.h5;
    if (tokens.buttons) tokens.buttons.outline = null;
    const { api } = createDesignApi(tokens);
    await renderDesignPage(api);

    expect(await screen.findByRole("heading", { name: "颜色角色" })).toBeTruthy();
    expect(screen.getAllByText("当前页面未识别此颜色角色。").length).toBeGreaterThan(0);
    expect(screen.getAllByText("未识别", { selector: ".si-design-role-value" }).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: "字体与按钮" }));
    expect(screen.getByText("未识别此层级")).toBeTruthy();
    expect(screen.getByRole("button", { name: "字体预览说明" })).toBeTruthy();
    expect((screen.getByText("示例页面标题") as HTMLElement).dataset.fontStack).toBe("software-default");
    expect(screen.getByText("未识别此按钮变体")).toBeTruthy();
    expect(screen.getByText("未识别此按钮变体").closest(".si-design-button-heading")).toBeTruthy();
  });

  it("按钮对象存在但没有可见样式时不绘制默认预览", async () => {
    const tokens = structuredClone(tokensFixture);
    const buttons = tokens.buttons;
    const primary = buttons?.primary;
    if (!buttons || !primary) throw new Error("测试 fixture 缺少主按钮 Token");
    tokens.buttons = {
      ...buttons,
      primary: { ...primary, background: null, text_color: null, border: null },
    };
    const { api } = createDesignApi(tokens);
    await renderDesignPage(api);

    fireEvent.click(await screen.findByRole("button", { name: "字体与按钮" }));
    expect(await screen.findByRole("heading", { name: "按钮规范" })).toBeTruthy();
    const card = screen.getByRole("heading", { name: "主要按钮" }).closest(".si-design-button-variant");
    expect(card?.querySelector(".si-design-button-sample")).toBeNull();
    expect(card?.textContent).toContain("未识别此按钮变体");
    expect(card?.querySelector(".si-empty-state")).toBeNull();
    expect(card?.textContent).toContain("4px");
  });

  it("按钮视觉字段部分可用时只应用已识别样式并标出缺失字段", async () => {
    const tokens = structuredClone(tokensFixture);
    const buttons = tokens.buttons;
    const secondary = buttons?.secondary;
    if (!buttons || !secondary) throw new Error("测试 fixture 缺少次要按钮 Token");
    tokens.buttons = {
      ...buttons,
      secondary: { ...secondary, background: "#2F5D3A", text_color: null, border: null },
    };
    const { api } = createDesignApi(tokens);
    await renderDesignPage(api);

    fireEvent.click(await screen.findByRole("button", { name: "字体与按钮" }));
    expect(await screen.findByRole("heading", { name: "按钮规范" })).toBeTruthy();
    const card = screen.getByRole("heading", { name: "次要按钮" }).closest(".si-design-button-variant");
    const preview = card?.querySelector<HTMLElement>(".si-design-button-sample");
    expect(preview).not.toBeNull();
    expect(preview?.style.backgroundColor).not.toBe("");
    expect(preview?.style.color).toBe("");
    expect(preview?.style.border).toBe("");
    expect(card?.textContent).toContain("未识别");
    expect(screen.queryByRole("heading", { name: "未识别此按钮变体" })).toBeNull();
  });

  it("未提取时只引导首次采集，不误报文件路径缺失", async () => {
    const { api } = createDesignApi(null, {});
    await renderDesignPage(api);
    expect(await screen.findByText("尚未提取站点设计规范")).toBeTruthy();
    expect(screen.queryByText("部分设计文件无法打开")).toBeNull();
    expect(document.querySelector(".si-design-card")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "立即提取设计规范" }));
    await waitFor(() => expect(api.jobs.run).toHaveBeenCalledWith({ projectPath: "C:/demo", job: "design" }));
    expect(screen.getAllByRole("button", { name: "提取中…" }).every((button) => button.hasAttribute("disabled"))).toBe(true);
  });

  it("复制品牌指令包含当前项目和两份设计文件", async () => {
    const { api, copyText } = createDesignApi();
    await renderDesignPage(api);
    fireEvent.click(await screen.findByRole("button", { name: "复制指令" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "应用品牌设计规范" }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith(expect.stringMatching(/C:\/demo[\s\S]*tokens\.json[\s\S]*brand\.md/)));
  });

  it("复制按钮会把当前完整 Token JSON 交给剪贴板 API", async () => {
    const { api, copyText } = createDesignApi();
    await renderDesignPage(api);

    expect(await screen.findByRole("heading", { name: "颜色角色" })).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "复制 Token（JSON）" }));

    expect(copyText).toHaveBeenCalledWith(JSON.stringify(tokensFixture, null, 2));
    expect(await screen.findByText("Token JSON 已复制，可交给 agent 使用。")).toBeTruthy();
  });

  it.each([
    ["legacy", "index/design/tokens.json", "index/design/brand.md"],
    ["workspace", "_site-index/design/tokens.json", "_site-index/design/brand.md"],
  ])("只按 Core 返回的 %s 固定路径打开两个设计文件", async (_layout, tokensPath, brandPath) => {
    const { api, openPath } = createDesignApi(tokensFixture, { tokens: tokensPath, brand: brandPath });
    await renderDesignPage(api);

    fireEvent.click(await screen.findByRole("button", { name: "更多操作" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "打开 tokens.json" }));
    expect(openPath).toHaveBeenCalledWith(`C:/demo/${tokensPath}`);
    expect(await screen.findByText("已打开 tokens.json。")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "更多操作" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "打开 brand.md" }));
    expect(openPath).toHaveBeenCalledWith(`C:/demo/${brandPath}`);
  });

  it("缺少或不支持 artifact_paths 时隐藏文件操作并说明原因", async () => {
    const { api, openPath } = createDesignApi(tokensFixture, { tokens: "../secrets/tokens.json" });
    await renderDesignPage(api);

    expect(await screen.findByRole("heading", { name: "颜色角色" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "更多操作" })).toBeNull();
    expect(screen.getByText("暂时无法打开 tokens.json、brand.md，请重新抓取设计规范后重试。")).toBeTruthy();
    expect(openPath).not.toHaveBeenCalled();
  });

  it("打开设计文件失败时显示错误 Toast", async () => {
    const { api, openPath } = createDesignApi();
    openPath.mockRejectedValueOnce(new Error("无法访问该文件"));
    await renderDesignPage(api);

    fireEvent.click(await screen.findByRole("button", { name: "更多操作" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "打开 tokens.json" }));
    expect(await screen.findByText("无法访问该文件")).toBeTruthy();
  });

  it("解析全格式 CSS 颜色并在 rgba/rgb 角色中转换为大写 HEX 与复制", async () => {
    expect(parseDesignColor("#abc")).toEqual({ hex: "#AABBCC", rgb: "rgb(170, 187, 204)" });
    expect(parseDesignColor("#abcd")).toEqual({ hex: "#AABBCC", rgb: "rgb(170, 187, 204)" });
    expect(parseDesignColor("#abc0")).toBeNull();
    expect(parseDesignColor("#2f5d3a80")).toEqual({ hex: "#2F5D3A", rgb: "rgb(47, 93, 58)" });
    expect(parseDesignColor("#2f5d3a00")).toBeNull();
    expect(parseDesignColor("rgb(47, 93, 58)")).toEqual({ hex: "#2F5D3A", rgb: "rgb(47, 93, 58)" });
    expect(parseDesignColor("rgba(178, 106, 53, 0.85)")).toEqual({ hex: "#B26A35", rgb: "rgb(178, 106, 53)" });
    expect(parseDesignColor("rgb(43 100 128 / 80%)")).toEqual({ hex: "#2B6480", rgb: "rgb(43, 100, 128)" });
    expect(parseDesignColor("rgba(0, 0, 0, 0)")).toBeNull();
    expect(parseDesignColor("rgb(0 0 0 / 0%)")).toBeNull();
    expect(parseDesignColor("transparent")).toBeNull();
    expect(parseDesignColor("var(--brand)")).toBeNull();
    expect(parseDesignColor("rgb(260, 0, 0)")).toBeNull();

    const tokens = structuredClone(tokensFixture);
    tokens.color.roles!.primary!.value = "rgba(47, 93, 58, 0.9)";
    tokens.color.roles!.secondary = { value: "rgb(178 106 53 / 75%)", source: "button.secondary", confidence: 0.84 };
    tokens.color.roles!.surface = { value: "rgba(0, 0, 0, 0)", source: "div", confidence: 0.5 };
    const { api, copyText } = createDesignApi(tokens);
    await renderDesignPage(api);

    const primary = (await screen.findByText("主色")).closest(".si-design-role");
    const secondary = screen.getByText("辅助色").closest(".si-design-role");
    const surface = screen.getByText("内容表面").closest(".si-design-role");
    expect(primary?.textContent).toContain("HEX #2F5D3A");
    expect(primary?.textContent).toContain("RGB rgb(47, 93, 58)");
    expect(secondary?.textContent).toContain("HEX #B26A35");
    expect(surface?.textContent).toContain("原值：rgba(0, 0, 0, 0)");
    expect(surface?.querySelectorAll("button")).toHaveLength(0);

    fireEvent.click(within(primary as HTMLElement).getByRole("button", { name: /复制 HEX/ }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith("#2F5D3A"));
  });

  it("展示高频调色板并支持超过 24 项 CSS 变量折叠与展开", async () => {
    const tokens = structuredClone(tokensFixture);
    tokens.color.palette = [
      { value: "rgb(47, 93, 58)", count: 24 },
      { value: "rgba(178, 106, 53, 0.95)", count: 15 },
      { value: "rgba(0, 0, 0, 0)", count: 50 },
    ];
    tokens.css_variables = Object.fromEntries(
      Array.from({ length: 30 }, (_, index) => [`--var-${String(index + 1).padStart(2, "0")}`, `#${String(index + 10).padStart(6, "0")}`]),
    );
    const { api, copyText } = createDesignApi(tokens);
    await renderDesignPage(api);

    expect(await screen.findByRole("heading", { name: "高频调色板" })).toBeTruthy();
    expect(screen.getByText("2 色")).toBeTruthy();
    expect(screen.getByText("24 次")).toBeTruthy();
    expect(screen.getByText("15 次")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "复制调色板色值 #B26A35" }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith("#B26A35"));

    expect(screen.getByText("30 项")).toBeTruthy();
    expect(document.querySelectorAll(".si-design-variable-row")).toHaveLength(24);
    expect(screen.queryByText("--var-30")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "展开全部 30 项" }));
    expect(document.querySelectorAll(".si-design-variable-row")).toHaveLength(30);
    expect(screen.getByText("--var-30")).toBeTruthy();

    const search = screen.getByRole("searchbox", { name: "搜索 CSS 变量" });
    fireEvent.change(search, { target: { value: "#000039" } });
    await waitFor(() => expect(document.querySelectorAll(".si-design-variable-row")).toHaveLength(1));
    expect(screen.getByText("--var-30")).toBeTruthy();
    expect(document.querySelector(".si-design-variable-swatch")).toBeTruthy();
    fireEvent.change(search, { target: { value: "--VAR-01" } });
    expect(await screen.findByText("--var-01")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "收起" }));
    expect(document.querySelectorAll(".si-design-variable-row")).toHaveLength(24);
  });

  it("展示邮件安全样式速查、采样页面与品牌资产以及标准截图中文标签", async () => {
    const tokens = structuredClone(tokensFixture);
    tokens.source_pages = [
      "https://shop.example.test/",
      "https://shop.example.test/collections/featured",
      "https://shop.example.test/products/demo-item",
    ];
    tokens.assets = {
      logo: "https://shop.example.test/logo.svg",
      favicon: null,
    };
    tokens.email_safe = {
      font_stack: "Inter, Arial, sans-serif",
      button_color: "rgb(47, 93, 58)",
    };
    const screenshots = [
      { name: "home-1440.png", path: "C:/demo/index/design/screenshots/home-1440.png" },
      { name: "product-390.png", path: "C:/demo/index/design/screenshots/product-390.png" },
      { name: "custom-banner.png", path: "C:/demo/index/design/screenshots/custom-banner.png" },
    ];
    const { api, copyText, openPath } = createDesignApi(tokens, undefined, screenshots);
    await renderDesignPage(api);

    fireEvent.click(await screen.findByRole("button", { name: "字体与按钮" }));
    expect(screen.getByRole("heading", { name: "邮件安全样式速查" })).toBeTruthy();
    expect(screen.getByText("Inter, Arial, sans-serif")).toBeTruthy();
    const expectedInlineCss = "background-color: #2F5D3A; color: #FFFFFF; border-radius: 4px; padding: 12px 24px; text-decoration: none; display: inline-block; font-weight: 600;";
    expect(screen.getByText(expectedInlineCss)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /复制内联样式/ }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith(expectedInlineCss));

    fireEvent.click(screen.getByRole("button", { name: "页面截图" }));
    expect(screen.getByRole("heading", { name: "采样页面与品牌资产" })).toBeTruthy();
    expect(screen.getByText("https://shop.example.test/logo.svg")).toBeTruthy();
    expect(screen.getByAltText("Logo 预览").getAttribute("src")).toBe(tokens.assets.logo);
    fireEvent.click(screen.getByRole("button", { name: "打开链接" }));
    fireEvent.click(screen.getAllByRole("button", { name: "打开页面" })[0]!);
    expect(api.shell.openExternal).toHaveBeenCalledWith(tokens.assets.logo);
    expect(api.shell.openExternal).toHaveBeenCalledWith(tokens.source_pages[0]);
    expect(screen.getByText("Favicon").parentElement?.textContent).toContain("未识别");
    fireEvent.click(screen.getByRole("button", { name: "复制采样页面 https://shop.example.test/products/demo-item" }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith("https://shop.example.test/products/demo-item"));

    expect(screen.getByText("首页 · 桌面端 1440px")).toBeTruthy();
    expect(screen.getByText("home-1440.png")).toBeTruthy();
    expect(screen.getByText("产品页 · 移动端 390px")).toBeTruthy();
    expect(screen.getByText("product-390.png")).toBeTruthy();
    expect(screen.getByText("custom-banner.png")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "打开截图 首页 · 桌面端 1440px" }));
    await waitFor(() => expect(openPath).toHaveBeenCalledWith("C:/demo/index/design/screenshots/home-1440.png"));
  });
});
