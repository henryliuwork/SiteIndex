// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMockApi } from "../mock";
import { resetTestApiOverrides, setTestApiOverrides } from "../api";
import { ToastProvider } from "./overlays";
import { WorkspaceUpdateDialog } from "./workspace-update-dialog";

afterEach(() => {
  cleanup();
  resetTestApiOverrides();
});

function renderDialog(api = createMockApi(), projectId = "demo2") {
  setTestApiOverrides({ api, isMockApi: true, apiErrorMessage: (error, fallback) =>
    typeof error === "object" && error !== null && "message" in error && typeof error.message === "string" ? error.message : fallback });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={queryClient}><ToastProvider>
    <WorkspaceUpdateDialog projectId={projectId} open onOpenChange={() => {}} />
  </ToastProvider></QueryClientProvider>);
}

function spyOnUpdateDirectory(api: ReturnType<typeof createMockApi>) {
  const method = api.workspace?.updateDirectory;
  if (!method) throw new Error("workspace update-directory mock is missing");
  const update = vi.fn(method);
  api.workspace!.updateDirectory = update;
  return update;
}

describe("WorkspaceUpdateDialog", () => {
  it("previews first, labels preserved paths, copies only relative paths, and applies missing items", async () => {
    const mockApi = createMockApi();
    const update = spyOnUpdateDirectory(mockApi);
    const copyText = vi.spyOn(mockApi.shell, "copyText");
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    setTestApiOverrides({ api: mockApi, isMockApi: true });
    render(<QueryClientProvider client={queryClient}><ToastProvider>
      <WorkspaceUpdateDialog projectId="demo2" open onOpenChange={() => {}} />
    </ToastProvider></QueryClientProvider>);

    const dialog = await screen.findByRole("dialog", { name: "更新项目工作区" });
    expect(await within(dialog).findByText("可补充的缺失内容 · 2")).toBeTruthy();
    expect(within(dialog).getByText(".siteindex-skills/README.md")).toBeTruthy();
    expect(within(dialog).getByText("_agent/skills/legacy-helper/SKILL.md")).toBeTruthy();
    expect(update).toHaveBeenNthCalledWith(1, "demo2", undefined);

    fireEvent.click(within(dialog).getByRole("button", { name: "复制给 Agent 核对目录差异的指令" }));
    await waitFor(() => expect(copyText).toHaveBeenCalledTimes(1));
    const copied = copyText.mock.calls[0]![0];
    expect(copied).toContain(".siteindex-skills/README.md");
    expect(copied).toContain("_agent/skills/legacy-helper/SKILL.md");
    expect(copied).toContain("用户确认前不要改动文件");
    expect(copied).toContain("最小映射修正方案");
    expect(copied).not.toMatch(/[A-Za-z]:[\\/]/);

    fireEvent.click(within(dialog).getByRole("button", { name: "仅补充缺失项（2）" }));
    await waitFor(() => expect(update).toHaveBeenNthCalledWith(2, "demo2", { apply: true }));
    expect(await within(dialog).findByText("本次实际新增 2 个路径")).toBeTruthy();
    expect(await screen.findByText(/项目工作区更新完成，本次新增 2 个路径/)).toBeTruthy();
    expect(within(dialog).getByText("冲突或原样保留 · 1")).toBeTruthy();
  });

  it("shows the API message on failure and lets the user retry", async () => {
    const mockApi = createMockApi();
    const update = spyOnUpdateDirectory(mockApi);
    update.mockRejectedValueOnce({ code: "PROJECT_UNREADABLE", message: "无法读取项目目录。" });
    renderDialog(mockApi);
    const dialog = await screen.findByRole("dialog", { name: "更新项目工作区" });
    expect(await within(dialog).findByText("无法读取项目目录。", { exact: true })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "重新检查" }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    expect(await within(dialog).findByText("可补充的缺失内容 · 2")).toBeTruthy();
  });

  it("does not display or copy an unsafe absolute path", async () => {
    const mockApi = createMockApi();
    const update = spyOnUpdateDirectory(mockApi).mockResolvedValue({
      issues: [{ path: "/fixture/private/SKILL.md", code: "invalid_path", message: "路径不是项目相对路径。", auto_fixable: false }],
      repaired: [],
    });
    const copyText = vi.spyOn(mockApi.shell, "copyText");
    renderDialog(mockApi);
    const dialog = await screen.findByRole("dialog", { name: "更新项目工作区" });
    expect(await within(dialog).findByText("路径无法安全展示")).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "复制给 Agent 核对目录差异的指令" })).toBeNull();
    expect(copyText).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("gracefully explains when the optional method is not available", async () => {
    const mockApi = createMockApi();
    delete mockApi.workspace?.updateDirectory;
    renderDialog(mockApi);
    expect(await screen.findByText("项目工作区更新暂不可用")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /补充缺失项/ })).toBeNull();
  });
});
