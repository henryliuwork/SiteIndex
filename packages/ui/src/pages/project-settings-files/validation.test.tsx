// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { FileCheck, ValidationReport } from "@siteindex/shared";
import { createMockApi } from "../../mock";
import { resetTestApiOverrides, setTestApiOverrides } from "../../api";
import { ToastProvider } from "../../components";
import { ProjectSettingsFilesPage } from "../ProjectSettingsFilesPage";

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1200);
});
afterEach(() => { cleanup(); resetTestApiOverrides(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const file: FileCheck = { path: "index/catalog/skus.jsonl", kind: "sync", status: "error", message: "旧错误" };
function report(files: FileCheck[], checked_at = "2026-12-08T01:00:00Z"): ValidationReport {
  return { files, checked_at, trigger: "manual", summary: { total: files.length, ok: 0, error: files.length, missing: 0, conflict_copy: 0 } };
}
function setup(initial: FileCheck[]) {
  const mockApi = createMockApi();
  mockApi.files.lastReport = vi.fn(async () => report(initial));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  setTestApiOverrides({ api: mockApi, apiErrorMessage: (_error, fallback) => fallback });
  render(<QueryClientProvider client={client}><ToastProvider><MemoryRouter initialEntries={["/p/demo/settings/files"]}>
    <Routes><Route path="/p/:id/settings/files" element={<ProjectSettingsFilesPage embedded />} /></Routes>
  </MemoryRouter></ToastProvider></QueryClientProvider>);
  return { mockApi, client };
}

it("单文件保留同一路径多错误和其他文件结果，不改全量时间", async () => {
  const other = { ...file, path: "index/seo/seo_pages.jsonl", message: "其他文件错误" };
  const { mockApi, client } = setup([file, other]);
  const original = report([file, other]);
  mockApi.files.validate = vi.fn(async () => report([
    { ...file, rule: "schema", line: 1, message: "缺少 SKU" },
    { ...file, rule: "pk_duplicate", line: 2, message: "SKU 重复" },
  ], "2026-12-08T02:00:00Z"));
  const row = await screen.findByRole("row", { name: /旧错误/ });
  fireEvent.click(within(row).getByRole("button", { name: "校验" }));
  expect(await screen.findByText("缺少 SKU")).toBeTruthy();
  expect(screen.getByText("SKU 重复")).toBeTruthy();
  expect(screen.getByText("其他文件错误")).toBeTruthy();
  expect(screen.getByText(/单文件校验：/)).toBeTruthy();
  expect(client.getQueryData(["files", "demo"])).toEqual(original);
  expect(mockApi.files.validate).toHaveBeenCalledWith("demo", file.path);
});

it("删除只提交副本路径，展示真实项目隔离目录", async () => {
  const conflict = { ...file, status: "conflict_copy" as const, repair: "delete_copy" as const, conflict_copy_path: "index/catalog/skus (conflict).jsonl" };
  const { mockApi } = setup([conflict]);
  mockApi.files.repair = vi.fn(async () => ({ ...conflict, status: "ok" as const, quarantine_path: "_quarantine/actual-batch" }));
  mockApi.files.validate = vi.fn(async () => report([{ ...file, status: "ok", message: "原文件保留" }]));
  fireEvent.click(await screen.findByRole("button", { name: "删除副本" }));
  const dialog = await screen.findByRole("dialog", { name: "删除冲突副本？" });
  expect(dialog.textContent).toContain(conflict.conflict_copy_path);
  expect(dialog.textContent).not.toContain("系统回收站");
  fireEvent.click(within(dialog).getByRole("button", { name: "移至项目隔离目录" }));
  await waitFor(() => expect(mockApi.files.repair).toHaveBeenCalledWith("demo", conflict.conflict_copy_path, "delete_copy"));
  expect(await screen.findByText(/项目隔离目录：_quarantine\/actual-batch/)).toBeTruthy();
});

it("缺少副本路径时不猜测删除目标", async () => {
  const { mockApi } = setup([{ ...file, status: "conflict_copy", repair: "delete_copy" }]);
  mockApi.files.repair = vi.fn();
  fireEvent.click(await screen.findByRole("button", { name: "删除副本" }));
  expect(await screen.findByText("未返回冲突副本路径，无法安全删除。")).toBeTruthy();
  expect(mockApi.files.repair).not.toHaveBeenCalled();
});

it("新版文件目录按用途分组，筛选后可从抽屉打开目录并修复", async () => {
  const catalog = { ...file, path: "_site-index/catalog/skus.jsonl", repair: "autofix" as const };
  const { mockApi } = setup([catalog, { ...file, path: ".siteindex-skills/demo/SKILL.md", status: "ok" }]);
  const open = vi.spyOn(mockApi.shell, "openPath").mockResolvedValue();
  mockApi.files.repair = vi.fn(async () => ({ ...catalog, status: "ok" as const }));
  mockApi.files.validate = vi.fn(async () => report([{ ...catalog, status: "ok" }]));
  await screen.findByText("商品与库存");
  expect(screen.getByText("Agent 与 Skill")).toBeTruthy();
  expect(screen.getByRole("button", { name: /冲突副本\s*0/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /错误\s*1/ }));
  await waitFor(() => expect(screen.queryByText("Agent 与 Skill")).toBeNull());
  fireEvent.click(screen.getByText(catalog.path));
  const drawer = within(await screen.findByRole("dialog"));
  fireEvent.click(drawer.getByRole("button", { name: "打开所在文件夹" }));
  expect(open).toHaveBeenCalledWith(expect.stringMatching(/_site-index\/catalog$/));
  fireEvent.click(drawer.getByRole("button", { name: "修复文件" }));
  await waitFor(() => expect(mockApi.files.repair).toHaveBeenCalledWith("demo", catalog.path, "autofix"));
});
