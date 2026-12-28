// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { resetTestApiOverrides, setTestApiOverrides } from "../api";
import { createMockApi } from "../mock";
import { mockSkillTargets } from "../mock/context";
import { SkillsPage } from "./SkillsPage";
import { ToastProvider } from "../components/overlays";

const initialTargetStatuses = Object.fromEntries(
  Object.entries(mockSkillTargets).map(([name, list]) => [
    name,
    list.map((item) => ({ target_id: item.target_id, status: item.status, dir: item.dir })),
  ]),
);

afterEach(() => {
  cleanup();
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

describe("SkillsPage skill catalog", () => {
  it("refreshes the catalog, detail and targets after installing one Skill", async () => {
    const mockApi = createMockApi();
    const list = vi.spyOn(mockApi.skills, "list");
    const detail = vi.spyOn(mockApi.skills, "get");
    const targets = vi.spyOn(mockApi.skills, "targets");
    setTestApiOverrides({ api: mockApi, isMockApi: true });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><ToastProvider><MemoryRouter><SkillsPage /></MemoryRouter></ToastProvider></QueryClientProvider>);
    fireEvent.click(await screen.findByRole("radio", { name: /siteindex-stock-report/ }));
    const install = (await screen.findAllByRole("button", { name: /^(安装|更新|重新安装)$/ }))[0]!;
    const before = [list.mock.calls.length, detail.mock.calls.length, targets.mock.calls.length];
    fireEvent.click(install);
    await waitFor(() => {
      expect(list.mock.calls.length).toBeGreaterThan(before[0]!);
      expect(detail.mock.calls.length).toBeGreaterThan(before[1]!);
      expect(targets.mock.calls.length).toBeGreaterThan(before[2]!);
    });
  });

  it("lists siteindex-seo-audit and the unified siteindex-sku-media-enrich v2.0.0 Skill", async () => {
    const mockApi = createMockApi();
    setTestApiOverrides({ api: mockApi, isMockApi: true, apiErrorMessage: (_error: unknown, fallback: string) => fallback });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><ToastProvider><MemoryRouter><SkillsPage /></MemoryRouter></ToastProvider></QueryClientProvider>);

    const seoRadio = await screen.findByRole("radio", { name: /siteindex-seo-audit/ });
    expect(seoRadio.closest(".si-skill-choice")?.textContent).toContain("1.0.0");
    fireEvent.click(seoRadio);
    expect(await screen.findByText(/诊断全站技术问题及分类\/商品落地页 SEO/)).toBeTruthy();
    expect(await mockApi.skills.get("siteindex-seo-audit")).toMatchObject({
      info: { version: "1.0.0", writes: ["index/content/keywords.jsonl"] },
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

  it("keeps the 11-item Skill list independently scrollable and identifies MC Send in full", async () => {
    const mockApi = createMockApi();
    setTestApiOverrides({ api: mockApi, isMockApi: true, apiErrorMessage: (_error: unknown, fallback: string) => fallback });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><ToastProvider><MemoryRouter><SkillsPage /></MemoryRouter></ToastProvider></QueryClientProvider>);

    const mcSend = await screen.findByRole("radio", { name: /siteindex-edm-mc-send/ });
    const list = mcSend.closest(".si-skill-choice-list");
    expect(within(list as HTMLElement).getAllByRole("radio")).toHaveLength(11);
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

  it("labels retired edm-builder, retains its Agents directory copy, and offers no install action", async () => {
    const mockApi = createMockApi();
    const install = vi.spyOn(mockApi.skills, "install");
    setTestApiOverrides({
      api: mockApi,
      isMockApi: true,
      apiErrorMessage: (_error: unknown, fallback: string) => fallback,
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider><MemoryRouter><SkillsPage /></MemoryRouter></ToastProvider>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("1.1.0 · 已退役")).toBeTruthy();
    expect(await screen.findByText("此 Skill 已退役")).toBeTruthy();
    expect(await screen.findByText("Agents 通用目录")).toBeTruthy();
    expect(await screen.findByText("已退役 · 保留副本")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "安装" })).toBeNull();
    expect(screen.queryByRole("button", { name: "更新" })).toBeNull();
    expect(screen.queryByRole("button", { name: "复制安装说明" })).toBeNull();
    expect(install).not.toHaveBeenCalled();

    await expect(mockApi.skills.install("edm-builder", "agents-dir")).rejects.toMatchObject({
      code: "CONFIG_INVALID",
      message: "此 Skill 已退役，不能重新安装。",
    });
    await expect(mockApi.skills.targets("siteindex-stock-report")).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ target_id: "agents-dir", name: "Agents 通用目录", status: "not_installed" }),
    ]));
  });

  it("shows a newer local version without offering an overwrite action", async () => {
    const mockApi = createMockApi();
    const install = vi.spyOn(mockApi.skills, "install");
    setTestApiOverrides({ api: mockApi, isMockApi: true, apiErrorMessage: (_error: unknown, fallback: string) => fallback });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><ToastProvider><MemoryRouter><SkillsPage /></MemoryRouter></ToastProvider></QueryClientProvider>);

    fireEvent.click(await screen.findByRole("radio", { name: /siteindex-stock-report/ }));
    expect((screen.getByRole("radio", { name: /siteindex-stock-report/ }) as HTMLInputElement).checked).toBe(true);
    const status = await screen.findByText("本地版本较新（不覆盖）");
    const targetRow = status.closest(".si-skill-target");
    expect(targetRow).toBeTruthy();
    expect(within(targetRow as HTMLElement).queryByRole("button")).toBeNull();
    expect(install).not.toHaveBeenCalled();
    await expect(mockApi.skills.install("siteindex-stock-report", "codex")).resolves.toMatchObject({
      status: "latest",
      local_newer: true,
    });
  });

  it("orders the right column as install targets first, scrollable skill body second, and data read/write info last", async () => {
    const mockApi = createMockApi();
    setTestApiOverrides({ api: mockApi, isMockApi: true, apiErrorMessage: (_error: unknown, fallback: string) => fallback });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><ToastProvider><MemoryRouter><SkillsPage /></MemoryRouter></ToastProvider></QueryClientProvider>);

    fireEvent.click(await screen.findByRole("radio", { name: /siteindex-stock-report/ }));
    const targetsCard = await screen.findByLabelText("Skill 安装位置");
    const detailCard = await screen.findByLabelText("siteindex-stock-report 详情");
    const skillBody = within(detailCard).getByLabelText("技能说明正文");
    const ioGrid = within(detailCard).getByLabelText("数据读写范围");

    expect(Boolean(targetsCard.compareDocumentPosition(detailCard) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(Boolean(targetsCard.compareDocumentPosition(skillBody) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(Boolean(skillBody.compareDocumentPosition(ioGrid) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(within(targetsCard).getByRole("button", { name: "复制安装说明" })).toBeTruthy();
    expect(within(targetsCard).getAllByRole("button", { name: "管理平台目录" })).toHaveLength(1);
    expect(within(detailCard).queryByRole("button", { name: "复制全文" })).toBeNull();
    expect(within(detailCard).getByRole("button", { name: "一键复制" })).toBeTruthy();
  });

  it("defaults to reading mode Markdown, switches to Raw mode, and copies the raw body via hover button", async () => {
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
      const targetsCard = await screen.findByLabelText("Skill 安装位置");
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
});
