// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { resetTestApiOverrides, setTestApiOverrides } from "../api";
import { createMockApi } from "../mock";
import { SkillsPage } from "./SkillsPage";
import { ToastProvider } from "../components/overlays";

afterEach(() => {
  cleanup();
  resetTestApiOverrides();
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
    fireEvent.click(await screen.findByRole("radio", { name: /stock-report/ }));
    const install = (await screen.findAllByRole("button", { name: /^(安装|更新|重新安装)$/ }))[0]!;
    const before = [list.mock.calls.length, detail.mock.calls.length, targets.mock.calls.length];
    fireEvent.click(install);
    await waitFor(() => {
      expect(list.mock.calls.length).toBeGreaterThan(before[0]!);
      expect(detail.mock.calls.length).toBeGreaterThan(before[1]!);
      expect(targets.mock.calls.length).toBeGreaterThan(before[2]!);
    });
  });
  it("lists seo-audit and the unified sku-media-enrich v2.0.0 Skill", async () => {
    const mockApi = createMockApi();
    setTestApiOverrides({ api: mockApi, isMockApi: true, apiErrorMessage: (_error: unknown, fallback: string) => fallback });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><ToastProvider><MemoryRouter><SkillsPage /></MemoryRouter></ToastProvider></QueryClientProvider>);

    const seoRadio = await screen.findByRole("radio", { name: /seo-audit/ });
    expect(seoRadio.closest(".si-skill-choice")?.textContent).toContain("1.0.0");
    fireEvent.click(seoRadio);
    expect(await screen.findByText(/诊断全站技术问题及分类\/商品落地页 SEO/)).toBeTruthy();
    expect(await mockApi.skills.get("seo-audit")).toMatchObject({
      info: { version: "1.0.0", writes: ["index/content/keywords.jsonl"] },
    });

    const tagRadio = screen.getByRole("radio", { name: /sku-media-enrich/ });
    expect(tagRadio.closest(".si-skill-choice")?.textContent).toContain("2.0.0");
    fireEvent.click(tagRadio);
    expect(await screen.findByText(/通过 siteindex edm set-image 写入手动首图/)).toBeTruthy();
    expect(screen.getByText(/--only-child/)).toBeTruthy();
    expect(screen.getByText(/siteindex views/)).toBeTruthy();
    expect((await mockApi.skills.get("sku-media-enrich")).info.writes).toEqual([
      "index/ledgers/sku_tags.csv",
      "index/ledgers/sku_media.csv",
    ]);
  });

  it("keeps the 11-item Skill list independently scrollable and identifies MC Send in full", async () => {
    const mockApi = createMockApi();
    const currentSkills = await mockApi.skills.list();
    const detail = await mockApi.skills.get("sku-media-enrich");
    const targets = await mockApi.skills.targets("sku-media-enrich");
    const extraNames = ["example-skill-09", "example-skill-10", "siteindex-edm-mc-send"];
    const fixture = [...currentSkills, ...extraNames.map((name) => ({
      name,
      version: "1.0.0",
      description: "合成测试 Skill",
      has_update: false,
      reads: [],
      writes: [],
    }))];
    vi.spyOn(mockApi.skills, "list").mockResolvedValue(fixture);
    vi.spyOn(mockApi.skills, "get").mockImplementation(async (name) => ({ ...detail, info: { ...detail.info, name } }));
    vi.spyOn(mockApi.skills, "targets").mockResolvedValue(targets);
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
    await expect(mockApi.skills.targets("stock-report")).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ target_id: "agents-dir", name: "Agents 通用目录", status: "not_installed" }),
    ]));
  });

  it("shows a newer local version without offering an overwrite action", async () => {
    const mockApi = createMockApi();
    const install = vi.spyOn(mockApi.skills, "install");
    setTestApiOverrides({ api: mockApi, isMockApi: true, apiErrorMessage: (_error: unknown, fallback: string) => fallback });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><ToastProvider><MemoryRouter><SkillsPage /></MemoryRouter></ToastProvider></QueryClientProvider>);

    fireEvent.click(await screen.findByRole("radio", { name: /stock-report/ }));
    expect((screen.getByRole("radio", { name: /stock-report/ }) as HTMLInputElement).checked).toBe(true);
    const status = await screen.findByText("本地版本较新（不覆盖）");
    const targetRow = status.closest(".si-skill-target");
    expect(targetRow).toBeTruthy();
    expect(within(targetRow as HTMLElement).queryByRole("button")).toBeNull();
    expect(install).not.toHaveBeenCalled();
    await expect(mockApi.skills.install("stock-report", "codex")).resolves.toMatchObject({
      status: "latest",
      local_newer: true,
    });
  });

  it("orders the right column as install targets first, scrollable skill body second, and data read/write info last", async () => {
    const mockApi = createMockApi();
    setTestApiOverrides({ api: mockApi, isMockApi: true, apiErrorMessage: (_error: unknown, fallback: string) => fallback });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><ToastProvider><MemoryRouter><SkillsPage /></MemoryRouter></ToastProvider></QueryClientProvider>);

    fireEvent.click(await screen.findByRole("radio", { name: /stock-report/ }));
    const targetsCard = await screen.findByLabelText("Skill 安装位置");
    const detailCard = await screen.findByLabelText("stock-report 详情");
    const skillBody = within(detailCard).getByLabelText("技能说明正文");
    const ioGrid = within(detailCard).getByLabelText("数据读写范围");

    expect(Boolean(targetsCard.compareDocumentPosition(detailCard) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(Boolean(targetsCard.compareDocumentPosition(skillBody) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(Boolean(skillBody.compareDocumentPosition(ioGrid) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(within(targetsCard).getByRole("button", { name: "复制安装说明" })).toBeTruthy();
    expect(within(targetsCard).getAllByRole("button", { name: "管理平台目录" })).toHaveLength(1);
    expect(within(detailCard).getByRole("button", { name: "复制全文" })).toBeTruthy();
  });
});
