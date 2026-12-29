// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { GscSettingsCard } from "./gsc-settings-card";
import { ToastProvider } from "../../components";
import { resetTestApiOverrides, setTestApiOverrides } from "../../api";
import { createMockApi } from "../../mock";
import { analyticsForPage } from "../analytics/fixtures";

afterEach(() => { cleanup(); resetTestApiOverrides(); });

it("显示本地快照状态并可复制两个来源的更新指令", async () => {
  const api = createMockApi();
  const project = (await api.projects.get("demo")).summary;
  const overview = await api.overview.get(project.id);
  const analytics = analyticsForPage("https://demo.example.test/article");
  api.overview.get = vi.fn(async () => ({ ...overview, analytics: { ...analytics, ga4: { state: "missing" as const } } }));
  api.shell.copyText = vi.fn(async () => {});
  setTestApiOverrides({ api, apiErrorMessage: (_error, fallback) => fallback });
  render(<QueryClientProvider client={new QueryClient()}><ToastProvider><GscSettingsCard project={project} /></ToastProvider></QueryClientProvider>);
  expect(await screen.findByText(/Search Console · 已就绪/)).toBeTruthy();
  expect(screen.getByText(/GA4 · 未导入/)).toBeTruthy();
  for (const source of ["GA4", "GSC"]) {
    fireEvent.click(screen.getByRole("button", { name: "复制 " + source + " 更新指令" }));
    await waitFor(() => expect(api.shell.copyText).toHaveBeenCalledWith(expect.stringContaining("analytics/" + source.toLowerCase() + ".json")));
  }
  expect(screen.queryByRole("combobox")).toBeNull();
});
