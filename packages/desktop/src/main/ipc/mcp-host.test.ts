import { describe, expect, it, vi } from "vitest";
import type { McpHostCreateKeyResult, McpHostStatus, ProjectId, SiteIndexApi } from "@siteindex/shared";
import type { IpcContext } from "./context.js";
import { createMcpHostHandlers } from "./mcp-host.js";

type McpHostApi = NonNullable<SiteIndexApi["mcpHost"]>;

describe("MCP host IPC handlers", () => {
  it("forwards all methods and returns their results", async () => {
    const status: McpHostStatus = { addresses: ["192.168.77.5"], endpoint: null, certificatePem: null, keys: [] };
    const created: McpHostCreateKeyResult = {
      key: { id: "key-1", label: "Synthetic agent", projectId: "fixture-project" as ProjectId, createdAt: "2026-12-22T00:00:00Z" },
      token: "synthetic-one-time-token",
    };
    const host: McpHostApi = {
      status: vi.fn(async () => status),
      start: vi.fn(async () => status),
      stop: vi.fn(async () => status),
      createKey: vi.fn(async () => created),
      revokeKey: vi.fn(async () => undefined),
    };
    const handlers = createMcpHostHandlers({ mcpHost: host } as IpcContext);

    await expect(handlers["mcpHost.status"]?.()).resolves.toEqual(status);
    await expect(handlers["mcpHost.start"]?.({ address: "192.168.77.5", port: 18443 })).resolves.toEqual(status);
    await expect(handlers["mcpHost.start"]?.({ address: "192.168.77.5", port: 18443, protocol: "https" })).resolves.toEqual(status);
    await expect(handlers["mcpHost.stop"]?.()).resolves.toEqual(status);
    await expect(handlers["mcpHost.createKey"]?.({ label: "Synthetic agent", projectId: "fixture-project" })).resolves.toEqual(created);
    await expect(handlers["mcpHost.createKey"]?.({ label: "Synthetic operations", projectId: "fixture-project", access: "operations" })).resolves.toEqual(created);
    await expect(handlers["mcpHost.revokeKey"]?.("key-1")).resolves.toBeUndefined();
    expect(host.start).toHaveBeenCalledWith({ address: "192.168.77.5", port: 18443 });
    expect(host.start).toHaveBeenCalledWith({ address: "192.168.77.5", port: 18443, protocol: "https" });
    expect(host.createKey).toHaveBeenCalledWith({ label: "Synthetic agent", projectId: "fixture-project", access: "basic" });
    expect(host.createKey).toHaveBeenCalledWith({ label: "Synthetic operations", projectId: "fixture-project", access: "operations" });
    expect(host.revokeKey).toHaveBeenCalledWith("key-1");
  });

  it("rejects malformed inputs and keeps a missing optional host unavailable", async () => {
    const emptyStatus: McpHostStatus = { addresses: [], endpoint: null, certificatePem: null, keys: [] };
    let failStart = false;
    const start = vi.fn(async () => {
      if (failStart) throw { code: "HOST_START_FAILED" };
      return emptyStatus;
    });
    const host: McpHostApi = {
      status: async () => emptyStatus,
      start,
      stop: async () => emptyStatus,
      createKey: async () => ({ key: { id: "", label: "", projectId: "fixture" as ProjectId, createdAt: "" }, token: "synthetic" }),
      revokeKey: async () => undefined,
    };
    const handlers = createMcpHostHandlers({ mcpHost: host } as IpcContext);

    await expect(Promise.resolve().then(() => handlers["mcpHost.start"]?.(null))).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    await expect(Promise.resolve().then(() => handlers["mcpHost.start"]?.({ address: "192.168.77.5", port: 18443, protocol: "ftp" }))).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    await expect(Promise.resolve().then(() => handlers["mcpHost.createKey"]?.({ label: "Synthetic", projectId: 4 }))).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    await expect(Promise.resolve().then(() => handlers["mcpHost.createKey"]?.({ label: "Synthetic", projectId: "fixture", access: "admin" }))).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    await expect(Promise.resolve().then(() => handlers["mcpHost.createKey"]?.({ label: "Synthetic", projectId: "fixture", access: "operations", path: "C:/private" }))).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    await expect(Promise.resolve().then(() => handlers["mcpHost.revokeKey"]?.(""))).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    expect(start).not.toHaveBeenCalled();
    failStart = true;
    await expect(handlers["mcpHost.start"]?.({ address: "192.168.77.5", port: 18443 })).rejects.toMatchObject({
      code: "UNKNOWN", detail: "HOST_START_FAILED", message: "MCP 主机无法启动，请检查地址与端口。",
    });
    expect(createMcpHostHandlers({} as IpcContext)).toEqual({});
  });

  it("maps an unavailable operations reader without exposing internal errors", async () => {
    const host: McpHostApi = {
      status: async () => ({ addresses: [], endpoint: null, certificatePem: null, keys: [] }),
      start: async () => ({ addresses: [], endpoint: null, certificatePem: null, keys: [] }),
      stop: async () => ({ addresses: [], endpoint: null, certificatePem: null, keys: [] }),
      createKey: async () => { throw { code: "OPERATIONS_UNAVAILABLE", secret: "hidden" }; },
      revokeKey: async () => undefined,
    };
    const handlers = createMcpHostHandlers({ mcpHost: host } as IpcContext);
    await expect(handlers["mcpHost.createKey"]?.({ label: "Synthetic operations", projectId: "fixture", access: "operations" }))
      .rejects.toEqual({ code: "UNKNOWN", message: "MCP operations 查询尚未接入。", detail: "OPERATIONS_UNAVAILABLE" });
  });
});
