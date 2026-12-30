// @vitest-environment jsdom
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";
import { resetTestApiOverrides, setTestApiOverrides } from "../api";
import { createMockApi } from "../mock";
import { mockSkills, mockSkillTargets } from "../mock/context";
import { SKILL_GROUPS, SKILL_ORDER, SkillsPage } from "./SkillsPage";
import { SkillMarkdown } from "./skills/skill-markdown";
import { ToastProvider } from "../components/overlays";

const initialTargetStatuses = Object.fromEntries(
  Object.entries(mockSkillTargets).map(([name, list]) => [
    name,
    list.map((item) => ({ target_id: item.target_id, status: item.status, dir: item.dir })),
  ]),
);

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});

afterEach(() => {
  cleanup();
  localStorage.removeItem("siteindex.skills.retiredDismissedNames");
  vi.unstubAllGlobals();
  resetTestApiOverrides();
  for (const [name, snapshots] of Object.entries(initialTargetStatuses)) {
    const targets = mockSkillTargets[name] ?? [];
    for (const snap of snapshots) {
      const target = targets.find((item) => item.target_id === snap.target_id);
      if (target) {
        target.status = snap.status;
        target.dir = snap.dir;
      }
    }
  }
});

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname}{location.search}</output>;
}

async function openTargets() {
  fireEvent.click(await screen.findByRole("button", { name: /^安装位置/ }));
  return screen.findByRole("dialog", { name: /安装位置/ });
}

describe("SkillsPage skill catalog", () => {
  function renderCatalog(mockApi: ReturnType<typeof createMockApi>) {
    setTestApiOverrides({ api: mockApi, isMockApi: true });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><ToastProvider><MemoryRouter><SkillsPage /><LocationProbe /></MemoryRouter></ToastProvider></QueryClientProvider>);
    return client;
  }

  it("sorts active Skills by workflow, filters all five categories and preserves a valid selection", async () => {
    const mockApi = createMockApi();
    const extra = ["z-extra", "a-extra"].map((name) => ({ ...mockSkills[0]!, name }));
    vi.spyOn(mockApi.skills, "list").mockResolvedValue([...extra, ...mockSkills.slice().reverse()]);
    renderCatalog(mockApi);
    const group = within(await screen.findByRole("group", { name: "Skill 板块分类" }));
    const names = () => screen.getAllByRole("radio").map((radio) => radio.closest("label")?.querySelector("code")?.textContent);
    const select = (label: string) => fireEvent.click(group.getByRole("button", { name: label }));
    expect(group.getAllByRole("button").map((button) => button.textContent)).toEqual(["全部", "基础与商品", "EDM 营销", "SEO 与内容", "视觉设计"]);
    expect(names()).toEqual([...SKILL_ORDER, "a-extra", "z-extra"]);
    select("EDM 营销");
    expect(names()).toEqual(["siteindex-edm-plan", "siteindex-edm-build", "siteindex-edm-mc-send"]);
    expect(screen.getByRole("radio", { checked: true, name: /siteindex-edm-plan/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /siteindex-edm-build/ }));
    select("全部");
    expect(screen.getByRole("radio", { checked: true, name: /siteindex-edm-build/ })).toBeTruthy();
    for (const [label, expected] of [
      ["SEO 与内容", SKILL_GROUPS.seo],
      ["视觉设计", SKILL_GROUPS.design],
      ["基础与商品", [...SKILL_GROUPS.foundation, "a-extra", "z-extra"]],
    ] as const) {
      select(label);
      expect(names()).toEqual(expected);
      expect(screen.getAllByRole("radio")[0]).toBe(screen.getByRole("radio", { checked: true }));
    }
  });

  it("preloads active Skills and keeps the body mounted without exposing stale targets throughout a pending switch", async () => {
    const mockApi = createMockApi();
    const get = mockApi.skills.get;
    const targets = mockApi.skills.targets;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const next = "siteindex-stock-report";
    const getSpy = vi.spyOn(mockApi.skills, "get").mockImplementation(async (name) => {
      if (name === next) await pending;
      return get(name);
    });
    const targetsSpy = vi.spyOn(mockApi.skills, "targets").mockImplementation(async (name) => {
      if (name === next) await pending;
      return targets(name);
    });
    const client = renderCatalog(mockApi);
    const card = await screen.findByLabelText("siteindex-data 详情");
    const body = within(card).getByLabelText("技能说明正文");
    await screen.findByRole("button", { name: "安装位置（3/6）" });
    for (const spy of [getSpy, targetsSpy]) {
      expect(spy.mock.calls.map(([name]) => name).sort()).toEqual([...SKILL_ORDER].sort());
    }
    fireEvent.click(screen.getByRole("radio", { name: /siteindex-stock-report/ }));
    expect(screen.getByLabelText("siteindex-stock-report 详情")).toBe(card);
    expect(screen.getByLabelText("技能说明正文")).toBe(body);
    expect(document.querySelector(".si-page-loading")).toBeNull();
    expect(screen.getByRole("button", { name: "一键复制" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("安装位置 · 加载中…")).toBeTruthy();
    release();
    await screen.findByRole("button", { name: "安装位置（4/6）" });
    await waitFor(() => expect(screen.getByRole("button", { name: "一键复制" }).hasAttribute("disabled")).toBe(false));
    expect(screen.getByLabelText("技能说明正文")).toBe(body);
    expect(client.getQueryData(["skills", "detail", "siteindex-data"])).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /siteindex-data/ }));
    expect(body.querySelector(".si-skill-md-table")).toBeTruthy();
    expect(getSpy).toHaveBeenCalledTimes(10);
    expect(targetsSpy).toHaveBeenCalledTimes(10);
  });

  it("refreshes the catalog, detail and targets after installing one Skill", async () => {
    const mockApi = createMockApi();
    const list = vi.spyOn(mockApi.skills, "list");
    const detail = vi.spyOn(mockApi.skills, "get");
    const targets = vi.spyOn(mockApi.skills, "targets");
    setTestApiOverrides({ api: mockApi, isMockApi: true });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><ToastProvider><MemoryRouter><SkillsPage /></MemoryRouter></ToastProvider></QueryClientProvider>);
    fireEvent.click(await screen.findByRole("radio", { name: /siteindex-stock-report/ }));
    const drawer = await openTargets();
    const install = (await within(drawer).findAllByRole("button", { name: "安装" }))[0]!;
    const name = "siteindex-stock-report";
    await waitFor(() => expect(client.isFetching({ queryKey: ["skills"] })).toBe(0));
    list.mockClear();
    detail.mockClear();
    targets.mockClear();
    fireEvent.click(install);
    await waitFor(() => {
      expect(list).toHaveBeenCalled();
      expect(detail).toHaveBeenCalledWith(name);
      expect(targets).toHaveBeenCalledWith(name);
    });
    await waitFor(() => expect(client.isFetching({ queryKey: ["skills"] })).toBe(0));
  });

  it("lists siteindex-seo-audit and the unified siteindex-sku-media-enrich v2.0.0 Skill", async () => {
    const mockApi = createMockApi();
    setTestApiOverrides({ api: mockApi, isMockApi: true, apiErrorMessage: (_error: unknown, fallback: string) => fallback });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><ToastProvider><MemoryRouter><SkillsPage /></MemoryRouter></ToastProvider></QueryClientProvider>);

    const seoRadio = await screen.findByRole("radio", { name: /siteindex-seo-audit/ });
    expect(seoRadio.closest(".si-skill-choice")?.textContent).toContain("1.1.0");
    fireEvent.click(seoRadio);
    expect(await screen.findByText(/诊断全站技术问题及分类\/商品落地页 SEO/)).toBeTruthy();
    expect(await mockApi.skills.get("siteindex-seo-audit")).toMatchObject({
      info: { version: "1.1.0", writes: ["index/content/keywords.jsonl"] },
    });

    const tagRadio = screen.getByRole("radio", { name: /siteindex-sku-media-enrich/ });
    expect(tagRadio.closest(".si-skill-choice")?.textContent).toContain("2.0.0");
    fireEvent.click(tagRadio);
    expect(await screen.findByText(/通过 siteindex edm set-image 写入手动首图/)).toBeTruthy();
    expect(screen.getAllByText(/--only-child/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/siteindex views/).length).toBeGreaterThan(0);
    expect((await mockApi.skills.get("siteindex-sku-media-enrich")).info.writes).toEqual([
      "index/ledgers/sku_tags.csv",
      "index/ledgers/sku_media.csv",
    ]);
  });

  it("keeps the 10 active Skills independently scrollable and identifies MC Send in full", async () => {
    const mockApi = createMockApi();
    setTestApiOverrides({ api: mockApi, isMockApi: true, apiErrorMessage: (_error: unknown, fallback: string) => fallback });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><ToastProvider><MemoryRouter><SkillsPage /></MemoryRouter></ToastProvider></QueryClientProvider>);

    const mcSend = await screen.findByRole("radio", { name: /siteindex-edm-mc-send/ });
    const list = mcSend.closest(".si-skill-choice-list");
    expect(within(list as HTMLElement).getAllByRole("radio")).toHaveLength(10);
    expect(screen.getByText("内置 10 个 · 2 个待同步")).toBeTruthy();
    const pageBody = document.querySelector(".si-page-frame-body") as HTMLElement;
    pageBody.scrollTop = 160;
    const pageScrollBeforeSelect = pageBody.scrollTop;
    fireEvent.click(mcSend);
    expect(pageBody.scrollTop).toBe(pageScrollBeforeSelect);
    expect((mcSend as HTMLInputElement).checked).toBe(true);
    await waitFor(() => expect(screen.getAllByText("siteindex-edm-mc-send", { selector: "code" })).toHaveLength(2));
    expect(screen.getByRole("heading", { name: "Skill 中心" })).toBeTruthy();
  });

  it("renders a top-level empty state when the Skills API returns no items", async () => {
    const mockApi = createMockApi();
    vi.spyOn(mockApi.skills, "list").mockResolvedValue([]);
    setTestApiOverrides({ api: mockApi, isMockApi: true, apiErrorMessage: (_error: unknown, fallback: string) => fallback });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(<QueryClientProvider client={queryClient}><ToastProvider><MemoryRouter><SkillsPage /></MemoryRouter></ToastProvider></QueryClientProvider>);

    const emptyHeading = await screen.findByRole("heading", { name: "当前没有可用的 Skill" });
    expect(emptyHeading.closest(".si-empty-state")).toBeTruthy();
    expect(container.querySelector(".si-page")).toBeNull();
    expect(screen.getByRole("button", { name: "重新检查" })).toBeTruthy();
  });

  it("warns about retired edm-builder, shows the empty state if only retired items remain and rejects installation", async () => {
    const mockApi = createMockApi();
    const client = renderCatalog(mockApi);
    await screen.findByRole("radio", { name: /siteindex-data/ });
    expect(screen.queryByRole("radio", { name: /edm-builder/ })).toBeNull();
    expect(screen.getByText("检测到 1 个已退役旧版 Skill 副本")).toBeTruthy();
    expect(screen.getByText(/旧版目录（edm-builder）/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "关闭提示" }));
    expect(screen.queryByText(/已退役旧版/)).toBeNull();
    vi.spyOn(mockApi.skills, "list").mockResolvedValue(mockSkills.filter((skill) => skill.retired));
    await client.invalidateQueries({ queryKey: ["skills"], exact: true });
    expect(await screen.findByRole("heading", { name: "当前没有可用的 Skill" })).toBeTruthy();
    expect(screen.queryByRole("radio")).toBeNull();

    await expect(mockApi.skills.install("edm-builder", "agents-dir")).rejects.toMatchObject({
      code: "CONFIG_INVALID",
      message: "此 Skill 已退役，不能重新安装。",
    });
    await expect(mockApi.skills.targets("siteindex-stock-report")).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ target_id: "agents-dir", name: "Agents 通用目录", status: "not_installed" }),
    ]));
  });

  it("重新进入后仍隐藏已关闭的退役提示，出现新名称时重新提示，清空后重置记录", async () => {
    const key = "siteindex.skills.retiredDismissedNames";
    const mockApi = createMockApi();
    renderCatalog(mockApi);
    fireEvent.click(await screen.findByRole("button", { name: "关闭提示" }));
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual(["edm-builder"]);
    cleanup();
    const client = renderCatalog(mockApi);
    await screen.findByRole("radio", { name: /siteindex-data/ });
    expect(screen.queryByText(/检测到 .*已退役/)).toBeNull();
    const list = vi.spyOn(mockApi.skills, "list").mockResolvedValue([...mockSkills, { ...mockSkills[0]!, name: "demo-retired", retired: true }]);
    await client.invalidateQueries({ queryKey: ["skills"], exact: true });
    fireEvent.click(await screen.findByRole("button", { name: "关闭提示" }));
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual(["edm-builder", "demo-retired"]);
    list.mockResolvedValue(mockSkills.filter((skill) => !skill.retired));
    await client.invalidateQueries({ queryKey: ["skills"], exact: true });
    await waitFor(() => expect(localStorage.getItem(key)).toBeNull());
  });

  it("确认一键清理后刷新列表、移除提示并报告清理数量，其他实例保留旧副本", async () => {
    const mockApi = createMockApi();
    const clean = vi.spyOn(mockApi.skills, "cleanRetired");
    renderCatalog(mockApi);
    fireEvent.click(await screen.findByRole("button", { name: "一键清理" }));
    const dialog = await screen.findByRole("dialog", { name: "清理已退役旧版 Skill 副本" });
    expect(clean).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "一键清理" }));
    expect(await screen.findByText("已清理 1 个已退役旧版 Skill 副本。")).toBeTruthy();
    expect(clean).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/检测到 .*已退役/)).toBeNull();
    expect(screen.queryByRole("button", { name: "一键清理" })).toBeNull();
    expect(await mockApi.skills.targets("edm-builder")).toHaveLength(0);
    expect(await createMockApi().skills.targets("edm-builder")).toHaveLength(1);
  });

  it("清理失败时保留提示并显示错误通知", async () => {
    const mockApi = createMockApi();
    mockApi.skills.cleanRetired = vi.fn().mockRejectedValue(new Error("failed"));
    renderCatalog(mockApi);
    fireEvent.click(await screen.findByRole("button", { name: "一键清理" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "一键清理" }));
    expect((await screen.findByRole("alert")).textContent).toContain("清理已退役旧版 Skill 失败。");
    expect(screen.getByText(/检测到 .*已退役/)).toBeTruthy();
  });

  it("列表错误展示脱敏原因与退出码，不重复主消息或泄露堆栈", async () => {
    const mockApi = createMockApi();
    vi.spyOn(mockApi.skills, "list").mockRejectedValue({
      code: "UNKNOWN", message: "读取失败。", detail: "读取失败。",
      error_detail: { code: "UNKNOWN", operation: "list", stderr: "目录访问被拒绝\n    at example (demo.js:1:2)", exitCode: 5 },
    });
    renderCatalog(mockApi);
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("读取失败。（UNKNOWN）")).toBeTruthy();
    expect(within(alert).getByText("目录访问被拒绝 · 退出码 5")).toBeTruthy();
    expect(alert.textContent).not.toContain("demo.js");
  });

  it("shows a newer local version without offering an overwrite action", async () => {
    const mockApi = createMockApi();
    const install = vi.spyOn(mockApi.skills, "install");
    setTestApiOverrides({ api: mockApi, isMockApi: true, apiErrorMessage: (_error: unknown, fallback: string) => fallback });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><ToastProvider><MemoryRouter><SkillsPage /></MemoryRouter></ToastProvider></QueryClientProvider>);

    fireEvent.click(await screen.findByRole("radio", { name: /siteindex-stock-report/ }));
    expect((screen.getByRole("radio", { name: /siteindex-stock-report/ }) as HTMLInputElement).checked).toBe(true);
    const open = vi.spyOn(mockApi.shell, "openPath");
    await openTargets();
    const status = await screen.findByText("本地版本较新（不覆盖）");
    const targetRow = status.closest("li");
    expect(targetRow).toBeTruthy();
    const row = within(targetRow as HTMLElement);
    expect(row.queryByRole("button", { name: /安装|更新|同步/ })).toBeNull();
    fireEvent.click(row.getByRole("button", { name: "打开目录" }));
    expect(open).toHaveBeenCalledWith("~/.codex/skills/siteindex-stock-report");
    expect(install).not.toHaveBeenCalled();
    await expect(mockApi.skills.install("siteindex-stock-report", "codex")).resolves.toMatchObject({
      status: "latest",
      local_newer: true,
    });
  });

  it("常驻摘要和复制入口，逐条复制读取路径并标明只读", async () => {
    const mockApi = createMockApi();
    const copy = vi.spyOn(mockApi.shell, "copyText");
    renderCatalog(mockApi);
    fireEvent.click(await screen.findByRole("radio", { name: /siteindex-stock-report/ }));
    const detail = within(await screen.findByLabelText("siteindex-stock-report 详情"));
    expect(detail.getByRole("button", { name: "一键复制" }).closest("header")).toBeTruthy();
    expect(screen.queryByText("复制安装说明")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(detail.getByRole("button", { name: "数据读写 · 4 读 / 只读" }));
    const drawer = within(await screen.findByRole("dialog", { name: "数据读写范围" }));
    expect(drawer.getByText("siteindex-stock-report")).toBeTruthy();
    expect(drawer.getByText("只读技能，不改写任何本地文件")).toBeTruthy();
    const paths = within(drawer.getByRole("list", { name: "读取路径列表" }));
    expect(paths.getAllByRole("listitem")).toHaveLength(4);
    fireEvent.click(paths.getAllByRole("button", { name: "复制" })[0]!);
    expect(copy).toHaveBeenCalledWith("index/reports/daily/");
    fireEvent.click(drawer.getByRole("button", { name: "关闭" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("无退役副本时不提示，列出全部 19 条读取路径及写入路径", async () => {
    const mockApi = createMockApi();
    const reads = Array.from({ length: 19 }, (_, i) => `index/test-${i}.jsonl`);
    vi.spyOn(mockApi.skills, "list").mockResolvedValue([{ ...mockSkills.find((item) => item.name === "siteindex-seo-audit")!, reads }]);
    renderCatalog(mockApi);
    fireEvent.click(await screen.findByRole("button", { name: "数据读写 · 19 读 / 1 写" }));
    expect(screen.queryByText(/已退役旧版/)).toBeNull();
    expect(within(screen.getByLabelText("读取路径列表")).getAllByRole("listitem")).toHaveLength(19);
    expect(within(screen.getByLabelText("写入路径列表")).getByText("index/content/keywords.jsonl")).toBeTruthy();
  });

  it.each([true, false])("安装目录未配置时可以进入平台设置，空列表=%s", async (empty) => {
    const mockApi = createMockApi();
    vi.spyOn(mockApi.skills, "targets").mockResolvedValue(empty ? [] : [
      { target_id: "test", name: "测试平台", dir: null, status: "unknown_path" },
    ]);
    renderCatalog(mockApi);
    const drawer = within(await openTargets());
    expect(await drawer.findByText(empty ? "尚未检测到安装位置" : "尚未配置目录")).toBeTruthy();
    fireEvent.click(drawer.getByRole("button", { name: empty ? "管理平台目录" : "管理目录" }));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/settings?tab=skills"));
  });

  it("defaults to reading mode Markdown, switches to Raw mode, and copies the raw body via header button", async () => {
    const mockApi = createMockApi();
    const copyText = vi.spyOn(mockApi.shell, "copyText");
    setTestApiOverrides({ api: mockApi, isMockApi: true, apiErrorMessage: (_error: unknown, fallback: string) => fallback });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><ToastProvider><MemoryRouter><SkillsPage /></MemoryRouter></ToastProvider></QueryClientProvider>);

    fireEvent.click(await screen.findByRole("radio", { name: /siteindex-data/ }));
    const detailCard = await screen.findByLabelText("siteindex-data 详情");
    const viewGroup = within(detailCard).getByRole("group", { name: "技能说明视图" });
    const readBtn = within(viewGroup).getByRole("button", { name: "阅读模式" });
    const rawBtn = within(viewGroup).getByRole("button", { name: "Raw 模式" });

    expect(readBtn.getAttribute("aria-pressed")).toBe("true");
    expect(rawBtn.getAttribute("aria-pressed")).toBe("false");

    const readingBody = within(detailCard).getByLabelText("技能说明正文");
    expect(readingBody.classList.contains("si-skill-body")).toBe(true);
    expect(readingBody.classList.contains("is-reading")).toBe(true);
    expect(readingBody.querySelector("table.si-skill-md-table")).toBeTruthy();
    expect(readingBody.querySelector("blockquote.si-skill-md-quote")).toBeTruthy();
    expect(readingBody.querySelector("pre.si-skill-md-pre")).toBeTruthy();

    fireEvent.click(rawBtn);
    const rawBody = within(detailCard).getByLabelText("技能说明正文");
    expect(rawBody.tagName).toBe("PRE");
    expect(rawBody.classList.contains("si-skill-body")).toBe(true);
    expect(rawBody.classList.contains("is-raw")).toBe(true);
    expect(rawBody.textContent).toContain("| 路径 | 类型 | 写入策略 |");

    fireEvent.click(within(detailCard).getByRole("button", { name: "一键复制" }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith(expect.stringContaining("# siteindex-data")));
    expect(await screen.findByText("已复制技能说明")).toBeTruthy();
  });

  it("shows 一键更新 when skills or non-project targets are outdated, syncs projects and outdated non-project targets, and hides when up-to-date", async () => {
    const mockApi = createMockApi();
    const claudeTarget = mockSkillTargets["siteindex-blog-writer"]?.find((item) => item.target_id === "claude-code");
    const codexTarget = mockSkillTargets["siteindex-blog-writer"]?.find((item) => item.target_id === "codex");
    if (claudeTarget) claudeTarget.status = "outdated";
    if (codexTarget) {
      codexTarget.status = "outdated";
      codexTarget.local_newer = true;
    }

    const syncAll = vi.spyOn(mockApi.skills, "syncAllProjects");
    const install = vi.spyOn(mockApi.skills, "install");
    setTestApiOverrides({ api: mockApi, isMockApi: true, apiErrorMessage: (_error: unknown, fallback: string) => fallback });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    try {
      render(<QueryClientProvider client={queryClient}><ToastProvider><MemoryRouter><SkillsPage /></MemoryRouter></ToastProvider></QueryClientProvider>);

      fireEvent.click(await screen.findByRole("radio", { name: /siteindex-blog-writer/ }));
      expect(await screen.findByRole("button", { name: "安装位置 · 2 待更新" })).toBeTruthy();
      const targetsCard = await openTargets();
      await within(targetsCard).findByText("Claude Code");
      const updateAllButton = within(targetsCard).getByRole("button", { name: "一键更新" });
      expect(updateAllButton.classList.contains("si-button-primary")).toBe(true);

      fireEvent.click(updateAllButton);

      await waitFor(() => {
        expect(syncAll).toHaveBeenCalledTimes(1);
        expect(install).toHaveBeenCalledTimes(1);
        expect(install).toHaveBeenCalledWith("siteindex-blog-writer", "claude-code");
      });
      expect(await screen.findByText("已一键更新所有项目的技能")).toBeTruthy();

      // Clear the synthetic local_newer flag and verify 一键更新 disappears once all skills & targets are latest
      if (codexTarget) {
        codexTarget.status = "not_installed";
        delete codexTarget.local_newer;
      }
      await queryClient.invalidateQueries({ queryKey: ["skills"] });
      await waitFor(() => {
        expect(within(targetsCard).queryByRole("button", { name: "一键更新" })).toBeNull();
      });
    } finally {
      if (codexTarget) delete codexTarget.local_newer;
    }
  });

  it("renders indented list blocks and every bundled SKILL.md without infinite loops", () => {
    const indentedSample = [
      "结合以下三张核心表：",
      "   - `DATA_ROOT/seo/issues.jsonl`：说明一",
      "     - 嵌套子项 A",
      "   - `DATA_ROOT/seo/pages.jsonl`：说明二",
      "",
      "   1. 缩进有序项一",
      "      - 嵌套无序子项",
      "   2. 缩进有序项二",
    ].join("\n");
    const { container, unmount } = render(<SkillMarkdown content={indentedSample} />);
    expect(container.textContent).toContain("DATA_ROOT/seo/issues.jsonl");
    expect(container.textContent).toContain("嵌套子项 A");
    expect(container.textContent).toContain("缩进有序项二");
    unmount();

    const skillsRoot = path.resolve(process.cwd(), "skills");
    const skillDirs = readdirSync(skillsRoot).filter((entry) => existsSync(path.join(skillsRoot, entry, "SKILL.md")));
    expect(skillDirs.length).toBeGreaterThanOrEqual(8);
    for (const dir of skillDirs) {
      const content = readFileSync(path.join(skillsRoot, dir, "SKILL.md"), "utf8");
      const rendered = render(<SkillMarkdown content={content} />);
      expect(rendered.container.querySelector(".si-skill-markdown")?.textContent?.trim().length).toBeGreaterThan(20);
      rendered.unmount();
    }
  });
});
