// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import type { JobResult } from "@siteindex/shared";
import { resetTestApiOverrides, setTestApiOverrides } from "../api";
import { createMockApi } from "../mock";
import { ReadmeEditorPanel, ReadmePage } from "./ReadmePage";
import { ToastProvider } from "../components/overlays";

afterEach(() => {
  cleanup();
  resetTestApiOverrides();
  vi.restoreAllMocks();
});

describe("README concurrency and formal refresh", () => {
  async function setup(embedded = false) {
    const mock = createMockApi();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    setTestApiOverrides({ api: mock, apiErrorMessage: (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback });
    render(<QueryClientProvider client={client}><ToastProvider><MemoryRouter initialEntries={["/p/demo/readme"]}>
      <Link to="/other">离开</Link><Routes><Route path="/p/:id/readme" element={embedded ? <><nav><button aria-controls="other-section">其他分组</button></nav><ReadmeEditorPanel projectId="demo" projectPath="C:/demo" embedded /></> : <ReadmePage />} /><Route path="/other" element={<p>其他页面</p>} /></Routes>
    </MemoryRouter></ToastProvider></QueryClientProvider>);
    await screen.findByLabelText("项目概况");
    expect(screen.queryByLabelText("README 自动区块")).toBeNull();
    expect(screen.queryByRole("heading", { name: "自动区块" })).toBeNull();
    return { mock, client };
  }

  it.each([true, false])("uses one editor heading and a standalone card only outside embedded mode (%s)", async (embedded) => {
    await setup(embedded);
    const editor = screen.getByLabelText("README 用户区块");
    expect(editor.classList.contains("si-readme-card")).toBe(!embedded);
    expect(editor.classList.contains("si-readme-user-embedded")).toBe(embedded);
    expect(screen.getAllByRole("button", { name: "用户区块说明" })).toHaveLength(1);
    for (const label of ["项目概况", "本月重点与注意事项", "工作规则与偏好"]) {
      const field = screen.getByLabelText(label) as HTMLTextAreaElement;
      expect(field.closest(".si-readme-fields-grid")).toBeTruthy();
      expect(field.rows).toBe(4);
    }
  });

  it("retains dirty blocks during external refresh, detects conflict, and requires explicit reload", async () => {
    const { mock, client } = await setup();
    const save = vi.spyOn(mock.readme, "saveUserBlocks");
    fireEvent.change(screen.getByLabelText("项目概况"), { target: { value: "我的草稿" } });
    const remote = await mock.readme.get("demo");
    await mock.readme.saveUserBlocks("demo", { ...remote.user_blocks, focus: "Agent 新重点" });
    await act(async () => { await client.invalidateQueries({ queryKey: ["readme", "demo"] }); });
    expect((screen.getByLabelText("项目概况") as HTMLTextAreaElement).value).toBe("我的草稿");
    await waitFor(() => expect((screen.getByLabelText("本月重点与注意事项") as HTMLTextAreaElement).value).toBe("Agent 新重点"));
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await screen.findByText("README 保存失败，草稿已保留");
    expect(save).toHaveBeenLastCalledWith("demo", expect.anything(), { revision: remote.revision, dirty_paths: ["overview"], clear: [] });
    expect((screen.getByLabelText("项目概况") as HTMLTextAreaElement).value).toBe("我的草稿");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.click(screen.getByRole("button", { name: "重新载入" }));
    expect(confirm).toHaveBeenCalled();
    expect((screen.getByLabelText("项目概况") as HTMLTextAreaElement).value).toBe("我的草稿");
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "重新载入" }));
    await waitFor(() => expect(screen.queryByText("README 保存失败，草稿已保留")).toBeNull());
  });

  it("sends only dirty blocks and explicit clears, then uses the readback revision", async () => {
    const { mock } = await setup();
    const save = vi.spyOn(mock.readme, "saveUserBlocks");
    fireEvent.change(screen.getByLabelText("本月重点与注意事项"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]?.[2]).toEqual({ revision: "0", dirty_paths: ["focus"], clear: ["focus"] });
    await waitFor(() => expect((screen.getByRole("button", { name: "保存" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.change(screen.getByLabelText("工作规则与偏好"), { target: { value: "新规则" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save.mock.calls[1]?.[2]).toEqual({ revision: "1", dirty_paths: ["rules"], clear: [] });
    await waitFor(() => expect((screen.getByRole("button", { name: "保存" }) as HTMLButtonElement).disabled).toBe(false));
  });

  it("protects route changes, embedded section switches and window close", async () => {
    await setup(true);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.change(screen.getByLabelText("项目概况"), { target: { value: "未保存" } });
    fireEvent.click(screen.getByRole("button", { name: "其他分组" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    fireEvent.click(screen.getByRole("link", { name: "离开" }));
    expect(screen.queryByText("其他页面")).toBeNull();
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("link", { name: "离开" }));
    expect(await screen.findByText("其他页面")).toBeTruthy();
  });

  it.each([false, true])("uses formal jobs and catches completion before run resolves (embedded=%s)", async (embedded) => {
    const { mock } = await setup(embedded);
    let finish: (result: JobResult) => void = () => undefined;
    vi.spyOn(mock.jobs, "onFinished").mockImplementation((cb) => { finish = cb; return () => undefined; });
    const run = vi.spyOn(mock.jobs, "run").mockImplementation(async () => {
      finish({ runId: "fast-readme", job: "readme", status: "ok", exitCode: 0, summary: "完成" });
      return { runId: "fast-readme" };
    });
    const legacy = vi.spyOn(mock.readme, "refresh");
    const button = screen.getByRole("button", { name: embedded ? "刷新自动区块" : "刷新 README" });
    fireEvent.click(button);
    await waitFor(() => expect(run).toHaveBeenCalledWith({ projectPath: embedded ? "C:/demo" : expect.any(String), job: "readme" }));
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    expect(legacy).not.toHaveBeenCalled();
  });

  it("copies an inline README edit instruction with project path and user-block boundaries without calling skills.get", async () => {
    const { mock } = await setup();
    const getSkill = vi.spyOn(mock.skills, "get");
    const copyText = vi.spyOn(mock.shell, "copyText");
    const project = await mock.projects.get("demo");

    expect(screen.getByRole("button", { name: "在编辑器中打开" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "刷新 README" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "复制指令" }));
    const item = await screen.findByRole("menuitem", { name: "维护项目说明" });
    act(() => item.focus());
    expect((await screen.findByRole("tooltip")).textContent).toBe("复制带用户区块边界的提示词，交由 Agent 更新项目概况与本月重点，不改动自动生成段。");
    fireEvent.click(item);
    await waitFor(() => expect(copyText).toHaveBeenCalledOnce());
    const copied = copyText.mock.calls[0]?.[0] ?? "";
    expect(copied).toContain(project.summary.path);
    expect(copied).toContain("README.md");
    expect(copied).toContain("siteindex-data");
    expect(copied).toContain("项目概况");
    expect(copied).toContain("本月重点与注意事项");
    expect(copied).toContain("工作规则与偏好");
    expect(copied).toContain("<!-- siteindex:auto:... -->");
    expect(getSkill).not.toHaveBeenCalled();
    expect(await screen.findByText("README 编辑指令已复制。")).toBeTruthy();
  });
});

describe("ReadmePage missing user sections", () => {
  it("shows the missing heading and clears the notice after save and readback", async () => {
    const mockApi = createMockApi();
    const getReadme = mockApi.readme.get;
    const saveBlocks = mockApi.readme.saveUserBlocks;
    let missing = true;
    vi.spyOn(mockApi.readme, "get").mockImplementation(async (id) => ({
      ...await getReadme(id),
      ...(missing ? { missing_user_blocks: ["focus" as const] } : {}),
    }));
    const save = vi.spyOn(mockApi.readme, "saveUserBlocks").mockImplementation(async (id, blocks) => {
      await saveBlocks(id, blocks);
      missing = false;
    });
    setTestApiOverrides({ api: mockApi, apiErrorMessage: (_error: unknown, fallback: string) => fallback });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><ToastProvider><MemoryRouter initialEntries={["/p/demo/readme"]}>
      <Routes><Route path="/p/:id/readme" element={<ReadmePage />} /></Routes>
    </MemoryRouter></ToastProvider></QueryClientProvider>);

    expect(await screen.findByText("README 段落缺失")).toBeTruthy();
    expect(screen.getByText(/缺少：本月重点与注意事项。保存后会补齐标题并写入内容。/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.queryByText("README 段落缺失")).toBeNull());
  });
});
