// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { McpHostStatus } from "@siteindex/shared";
import { resetTestApiOverrides, setTestApiOverrides } from "../../api";
import { ToastProvider } from "../../components/overlays";
import { createMockApi } from "../../mock";
import { McpHostSettings } from "./mcp-host";

afterEach(() => {
  cleanup();
  resetTestApiOverrides();
});

function renderMcpHost(api = createMockApi()) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  setTestApiOverrides({ api, isMockApi: true, apiErrorMessage: (_error: unknown, fallback: string) => fallback });
  render(<QueryClientProvider client={queryClient}><ToastProvider><McpHostSettings /></ToastProvider></QueryClientProvider>);
  return { api, queryClient, host: api.mcpHost! };
}

describe("software settings MCP Host", () => {
  it("starts on a returned address, creates a one-time project config, and revokes independently", async () => {
    const { api, queryClient, host } = renderMcpHost();
    const start = vi.spyOn(host, "start");
    const createKey = vi.spyOn(host, "createKey");
    const revokeKey = vi.spyOn(host, "revokeKey");
    const copyText = vi.spyOn(api.shell, "copyText");
    expect(await screen.findByText("已停止")).toBeTruthy();
    expect((screen.getByLabelText("MCP 服务端口") as HTMLInputElement).value).toBe("9601");
    expect(screen.getByRole("combobox", { name: "MCP 服务连接模式" }).textContent).toContain("HTTP 简易模式");
    expect(screen.getByText("HTTP 明文模式")).toBeTruthy();
    const accessSelect = await screen.findByRole("combobox", { name: "MCP 密钥授权范围" });
    expect(accessSelect.textContent).toContain("基础只读（3 项）");
    fireEvent.click(screen.getByRole("button", { name: "启动服务" }));
    await screen.findByText("运行中 · HTTP 明文");
    fireEvent.click(screen.getByRole("button", { name: "复制地址" }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith("http://192.0.2.10:9601/mcp"));
    copyText.mockClear();
    expect(screen.getByRole("button", { name: "授权范围说明" })).toBeTruthy();
    expect(start).toHaveBeenCalledWith({ address: "192.0.2.10", port: 9601 });
    expect(screen.queryByText("服务器公钥证书（客户端信任用）")).toBeNull();

    const projects = await api.projects.list();
    const selectedProject = projects[0]!;
    fireEvent.click(accessSelect);
    fireEvent.click(screen.getByRole("option", { name: "运营只读（13 项）" }));
    expect(screen.getByText("运营只读包含敏感项目数据")).toBeTruthy();
    expect(screen.getByText(/ERP、流量与待办/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("密钥名称"), { target: { value: "Operations client" } });
    fireEvent.click(screen.getByRole("button", { name: "创建密钥" }));
    const secretDialog = await screen.findByRole("dialog", { name: "设备连接配置（仅显示一次）" });
    await waitFor(() => expect(createKey).toHaveBeenCalledWith({ label: "Operations client", projectId: selectedProject.id, access: "operations" }));
    const configText = secretDialog.querySelector(".si-mcp-secret-config")?.textContent ?? "";
    expect(configText).toContain('"mcpServers"');
    expect(configText).toContain("http://192.0.2.10:9601/mcp");
    expect(configText).toContain("Bearer synthetic-mcp-secret-1");
    fireEvent.click(screen.getByRole("button", { name: "复制连接地址" }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith("http://192.0.2.10:9601/mcp"));
    fireEvent.click(screen.getByRole("button", { name: "复制访问密钥" }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith("synthetic-mcp-secret-1"));
    fireEvent.click(screen.getByRole("button", { name: "复制完整配置" }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith(configText));
    expect(JSON.stringify(queryClient.getQueryCache().getAll().map((query) => query.state.data))).not.toContain("synthetic-mcp-secret-1");

    fireEvent.click(screen.getByRole("button", { name: "关闭一次性配置" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "设备连接配置（仅显示一次）" })).toBeNull());
    expect(document.body.textContent).not.toContain("synthetic-mcp-secret-1");
    expect(screen.getByText("Operations client")).toBeTruthy();
    expect(screen.getByText("运营只读 · 13 项")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "MCP 密钥授权范围" }).textContent).toContain("基础只读（3 项）");

    fireEvent.change(screen.getByLabelText("密钥名称"), { target: { value: "Basic client" } });
    fireEvent.click(screen.getByRole("button", { name: "创建密钥" }));
    const basicDialog = await screen.findByRole("dialog", { name: "设备连接配置（仅显示一次）" });
    await waitFor(() => expect(createKey).toHaveBeenLastCalledWith({ label: "Basic client", projectId: selectedProject.id, access: "basic" }));
    fireEvent.click(within(basicDialog).getByRole("button", { name: "关闭一次性配置" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "设备连接配置（仅显示一次）" })).toBeNull());
    expect(screen.getByText("基础只读 · 3 项")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "停止服务" }));
    await screen.findByText("已停止");
    expect(screen.getByText("Operations client")).toBeTruthy();
    expect(screen.getByText("Basic client")).toBeTruthy();
    const operationsRow = screen.getByText("Operations client").closest(".si-mcp-host-key");
    expect(operationsRow).toBeTruthy();
    fireEvent.click(within(operationsRow as HTMLElement).getByRole("button", { name: "撤销密钥" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "撤销密钥" }));
    await waitFor(() => expect(revokeKey).toHaveBeenCalledWith(expect.any(String)));
    await waitFor(() => expect(screen.queryByText("Operations client")).toBeNull());
    expect(screen.getByText("Basic client")).toBeTruthy();

    fireEvent.click(screen.getByRole("combobox", { name: "MCP 服务连接模式" }));
    fireEvent.click(screen.getByRole("option", { name: "HTTPS" }));
    fireEvent.click(screen.getByRole("button", { name: "启动服务" }));
    await screen.findByText("运行中 · HTTPS");
    expect(start).toHaveBeenLastCalledWith({ address: "192.0.2.10", port: 9601, protocol: "https" });
    fireEvent.click(screen.getByText("服务器公钥证书（客户端信任用）"));
    const certificatePem = (await host.status()).certificatePem;
    fireEvent.click(screen.getByRole("button", { name: "复制证书" }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith(certificatePem));
  });

  it("explains when no private address or registered project is available", async () => {
    const api = createMockApi();
    const host = api.mcpHost!;
    const status = await host.status();
    vi.spyOn(host, "status").mockResolvedValue({ ...status, addresses: [] } satisfies McpHostStatus);
    vi.spyOn(api.projects, "list").mockResolvedValue([]);
    renderMcpHost(api);

    expect(await screen.findByText("没有可用的私网或 VPN 地址，暂时无法启动。")).toBeTruthy();
    expect(screen.getByText("暂无已登记项目")).toBeTruthy();
    expect((screen.getByRole("button", { name: "启动服务" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("尚未创建项目访问密钥。")).toBeTruthy();
  });

  it("degrades to a clear unsupported state when an older API has no optional MCP Host namespace", async () => {
    const api = createMockApi();
    Reflect.deleteProperty(api, "mcpHost");
    renderMcpHost(api);

    expect(await screen.findByText("此版本没有提供 MCP Host 接口，服务不会启动，也不会修改网络设置。")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "启动服务" })).toBeNull();
  });

  it("treats legacy keys without an access field as basic read-only", async () => {
    const api = createMockApi();
    const projects = await api.projects.list();
    const host = api.mcpHost!;
    const status = await host.status();
    vi.spyOn(host, "status").mockResolvedValue({
      ...status,
      keys: [{ id: "legacy-key", label: "Legacy client", projectId: projects[0]!.id, createdAt: "2026-12-22T00:00:00Z" }],
    });
    renderMcpHost(api);

    expect(await screen.findByText("Legacy client")).toBeTruthy();
    expect(screen.getByText("基础只读 · 3 项")).toBeTruthy();
    expect(screen.queryByText("运营只读 · 13 项")).toBeNull();
  });
});
