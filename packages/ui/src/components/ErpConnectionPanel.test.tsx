// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { SiteIndexApi } from "@siteindex/shared";
import { resetTestApiOverrides, setTestApiOverrides } from "../api";
import { createMockApi } from "../mock";
import type { ErpMockApi } from "../mock/erp";
import { erpSnapshotQueryKey, ErpConnectionPanel } from "./ErpConnectionPanel";
import { ToastProvider } from "./overlays";

function erpOf(api: SiteIndexApi): ErpMockApi {
  const erp = (api as SiteIndexApi & { erp?: ErpMockApi }).erp;
  if (!erp) throw new Error("synthetic ERP mock is missing");
  return erp;
}

function renderPanel(api: SiteIndexApi, projectId: string) {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  setTestApiOverrides({
    api,
    isMockApi: true,
    apiErrorMessage: (error, fallback) => typeof error === "object" && error !== null && "message" in error && typeof error.message === "string" ? error.message : fallback,
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><ToastProvider><ErpConnectionPanel projectId={projectId} /></ToastProvider></QueryClientProvider>);
  return { client, ...view };
}

afterEach(() => {
  cleanup();
  resetTestApiOverrides();
  vi.unstubAllGlobals();
});

describe("ErpConnectionPanel", () => {
  it("tests and saves a synthetic connection, then syncs only after an explicit click", async () => {
    const api = createMockApi();
    const erp = erpOf(api);
    const connect = vi.spyOn(erp, "connect");
    const sync = vi.spyOn(erp, "sync");
    const { client } = renderPanel(api, "synthetic-erp-project");
    const invalidate = vi.spyOn(client, "invalidateQueries");

    await screen.findByLabelText("ERP 接口地址");
    expect(screen.getByText("HTTP 仅限可信内网，建议使用 HTTPS。", { exact: true })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("ERP 接口地址"), { target: { value: "http://erp.example.test/api" } });
    fireEvent.change(screen.getByLabelText("登录名"), { target: { value: "synthetic-user" } });
    fireEvent.change(screen.getByLabelText("密码"), { target: { value: "synthetic-secret" } });
    fireEvent.change(screen.getByLabelText("品牌"), { target: { value: "Synthetic Brand" } });
    fireEvent.change(screen.getByLabelText("店铺"), { target: { value: "Demo Shop" } });
    fireEvent.change(screen.getByLabelText("国家"), { target: { value: "US" } });
    fireEvent.click(screen.getByRole("button", { name: "测试连接并保存" }));

    await waitFor(() => expect(connect).toHaveBeenCalledWith("synthetic-erp-project", {
      endpoint: "http://erp.example.test/api",
      username: "synthetic-user",
      password: "synthetic-secret",
      brand: "Synthetic Brand",
      shop: "Demo Shop",
      country: "US",
    }));
    expect(await screen.findByText("品牌 Synthetic Brand · 店铺 Demo Shop · 国家 US")).toBeTruthy();
    expect(sync).not.toHaveBeenCalled();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: erpSnapshotQueryKey("synthetic-erp-project"), exact: true });
    fireEvent.click(screen.getByRole("button", { name: "重新配置" }));
    expect((await screen.findByLabelText("密码") as HTMLInputElement).value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "取消" }));

    fireEvent.click(screen.getByRole("button", { name: "同步 ERP 数据" }));
    expect(await screen.findByText("上次同步完成：4 条记录。")).toBeTruthy();
    await waitFor(() => expect(sync).toHaveBeenCalledTimes(1));
    expect(screen.getByText(/上次同步 12-16 .* · 4 条/)).toBeTruthy();
  });

  it("keeps the previous snapshot and its date visible when sync fails", async () => {
    const api = createMockApi();
    const erp = erpOf(api);
    const projectId = "synthetic-sync-failure";
    await erp.connect(projectId, {
      endpoint: "https://erp.example.test/api",
      username: "synthetic-user",
      password: "synthetic-secret",
      brand: "Synthetic Brand",
      shop: "Demo Shop",
      country: "US",
    });
    const oldSnapshot = await erp.sync(projectId);
    const sync = vi.spyOn(erp, "sync").mockRejectedValueOnce({ code: "ERP_UNAVAILABLE", message: "合成 ERP 服务暂不可用。" });
    const { client } = renderPanel(api, projectId);

    expect(await screen.findByText("上次同步完成：4 条记录。")).toBeTruthy();
    expect(client.getQueryData(erpSnapshotQueryKey(projectId))).toEqual(oldSnapshot);
    fireEvent.click(await screen.findByRole("button", { name: "同步 ERP 数据" }));
    expect((await screen.findAllByText("合成 ERP 服务暂不可用。", { exact: true })).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/上次同步 12-16 .* · 4 条/)).toBeTruthy();
    expect(screen.getByText("上次同步完成：4 条记录。")).toBeTruthy();
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it("clears unsaved credentials when switching projects", async () => {
    const api = createMockApi();
    await erpOf(api).connect("synthetic-project-a", {
      endpoint: "https://erp.example.test/api",
      username: "synthetic-user",
      password: "synthetic-secret",
      brand: "Synthetic Brand A",
      shop: "Demo Shop",
      country: "US",
    });
    const view = renderPanel(api, "synthetic-project-a");
    expect(await screen.findByText("品牌 Synthetic Brand A · 店铺 Demo Shop · 国家 US")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重新配置" }));
    await screen.findByLabelText("ERP 接口地址");
    fireEvent.change(screen.getByLabelText("ERP 接口地址"), { target: { value: "https://erp.example.test/api" } });
    fireEvent.change(screen.getByLabelText("登录名"), { target: { value: "synthetic-user" } });
    fireEvent.change(screen.getByLabelText("密码"), { target: { value: "synthetic-secret" } });

    view.rerender(<QueryClientProvider client={view.client}><ToastProvider><ErpConnectionPanel projectId="synthetic-project-b" /></ToastProvider></QueryClientProvider>);
    await screen.findByLabelText("ERP 接口地址");
    await waitFor(() => expect((screen.getByLabelText("ERP 接口地址") as HTMLInputElement).value).toBe(""));
    expect((screen.getByLabelText("登录名") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("密码") as HTMLInputElement).value).toBe("");
    expect(screen.queryByText("品牌 Synthetic Brand A · 店铺 Demo Shop · 国家 US")).toBeNull();
    expect(screen.queryByRole("button", { name: "同步 ERP 数据" })).toBeNull();
  });

  it("hides a cached snapshot from the prior ERP scope after reconfiguration", async () => {
    const api = createMockApi();
    const erp = erpOf(api);
    const projectId = "synthetic-scope-change";
    await erp.connect(projectId, {
      endpoint: "https://erp.example.test/api",
      username: "synthetic-user",
      password: "synthetic-secret",
      brand: "Old Synthetic Brand",
      shop: "Demo Shop",
      country: "US",
    });
    const oldSnapshot = await erp.sync(projectId);
    const { client } = renderPanel(api, projectId);
    const invalidate = vi.spyOn(client, "invalidateQueries");
    expect(await screen.findByText("品牌 Old Synthetic Brand · 店铺 Demo Shop · 国家 US")).toBeTruthy();
    expect(await screen.findByText("上次同步完成：4 条记录。")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "重新配置" }));
    fireEvent.change(screen.getByLabelText("ERP 接口地址"), { target: { value: "https://erp.example.test/api" } });
    fireEvent.change(screen.getByLabelText("登录名"), { target: { value: "synthetic-user" } });
    fireEvent.change(screen.getByLabelText("密码"), { target: { value: "synthetic-secret" } });
    fireEvent.change(screen.getByLabelText("品牌"), { target: { value: "New Synthetic Brand" } });
    fireEvent.change(screen.getByLabelText("店铺"), { target: { value: "Demo Shop" } });
    fireEvent.change(screen.getByLabelText("国家"), { target: { value: "US" } });
    fireEvent.click(screen.getByRole("button", { name: "测试连接并保存" }));

    expect(await screen.findByText("品牌 New Synthetic Brand · 店铺 Demo Shop · 国家 US")).toBeTruthy();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: erpSnapshotQueryKey(projectId), exact: true });
    await waitFor(() => expect(screen.queryByText(/上次同步 12-16 .* · 4 条/)).toBeNull());
    expect(client.getQueryData(erpSnapshotQueryKey(projectId))).toEqual(oldSnapshot);
    expect(screen.queryByText("上次同步完成：4 条记录。")).toBeNull();
  });

  it("renders nothing when the optional ERP namespace is absent", () => {
    const api = createMockApi();
    delete (api as SiteIndexApi & { erp?: ErpMockApi }).erp;
    const { container } = renderPanel(api, "synthetic-no-erp");
    expect(container.querySelector(".si-erp-connection-panel")).toBeNull();
    expect(screen.queryByText(/ERP 连接失败/)).toBeNull();
  });
});
