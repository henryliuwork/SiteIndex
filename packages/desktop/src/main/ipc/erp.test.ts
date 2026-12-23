import { describe, expect, it, vi } from "vitest";
import { readErpSnapshot, saveErpSnapshot } from "@siteindex/core";
import type { ErpConfirmedMappingBatch, ErpConnectInput, ErpSnapshot, ProjectId } from "@siteindex/shared";
import { createApiBridge } from "../../preload/api.js";
import { createHandlerRegistry, serializeIpcError } from "../ipc-registry.js";
import { createIpcHandlerImplementations } from "./handlers.js";
import type { IpcContext } from "./context.js";
import type { ErpCredentialVault, StoredErpConnection } from "../erp-credential-vault.js";
import type { ErpFetch, ErpToolName } from "../erp-mcp-client.js";

vi.mock("@siteindex/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@siteindex/core")>();
  return {
    ...actual,
    readErpSnapshot: vi.fn(async () => null),
    saveErpSnapshot: vi.fn(async (_projectPath: string, _input: unknown) => null),
  };
});

const projectId = "fixture-project" as ProjectId;
const projectPath = "C:/Fixture/Project";
const connectInput: ErpConnectInput = {
  endpoint: "http://10.77.0.9:8111/rpc",
  username: "fixture-user",
  password: "fixture-secret-value",
  brand: "Fixture Brand",
  shop: "Fixture Shop",
  country: "Fixture Country",
};
const storedConnection: StoredErpConnection = {
  ...connectInput,
  scope: { brand: connectInput.brand, shop: connectInput.shop, country: connectInput.country },
  scopeIds: { brand: [101], shop: [201], country: [301] },
};

function makeContext(overrides: { vault?: Partial<ErpCredentialVault>; timezone?: string } = {}) {
  const vault = {
    status: vi.fn(async () => ({ connected: false })),
    save: vi.fn(async () => undefined),
    getForProject: vi.fn(async () => null),
    ...overrides.vault,
  } as unknown as ErpCredentialVault;
  const context = {
    withProject: vi.fn(async (_value: unknown, callback: (id: ProjectId) => Promise<unknown>) => callback(projectId)),
    projects: {
      ensureProject: vi.fn(async () => undefined),
      resolveProject: vi.fn(() => projectPath),
    },
    assertProjectStorageLocal: vi.fn(async () => undefined),
    core: {
      projects: { get: vi.fn(async () => ({ config: { timezone: overrides.timezone ?? "Asia/Singapore" } })) },
    },
    erpCredentialVault: vault,
    clientVersion: "0.14.0",
  } as unknown as IpcContext;
  return { context, vault };
}

function bridgeFor(context: IpcContext, fetcher?: ErpFetch) {
  const handlers = createHandlerRegistry(createIpcHandlerImplementations(context, fetcher));
  return createApiBridge({
    invoke: async (channel, ...args) => {
      const handler = handlers.get(channel);
      if (!handler) throw new Error(`Missing IPC handler: ${channel}`);
      try {
        return await handler(...args);
      } catch (error) {
        throw serializeIpcError(error);
      }
    },
    listen: () => () => undefined,
  });
}

function rpcResponse(id: number, result: unknown): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), {
    headers: { "Content-Type": "application/json", "Mcp-Session-Id": "fixture-session" },
  });
}

function fakeErpFetcher(onTool: (name: ErpToolName, args: Record<string, unknown>) => unknown): ErpFetch {
  return async (_url, init = {}) => {
    const request = JSON.parse(String(init.body)) as Record<string, unknown>;
    if (request.method === "initialize") return rpcResponse(request.id as number, {});
    if (request.method === "notifications/initialized") return new Response(null, { status: 202 });
    const params = request.params as Record<string, unknown>;
    return rpcResponse(request.id as number, {
      structuredContent: onTool(params.name as ErpToolName, params.arguments as Record<string, unknown>),
    });
  };
}

describe("ERP Desktop IPC", () => {
  it("exposes status through preload and only returns non-secret connection state", async () => {
    const { context, vault } = makeContext({
      vault: { status: vi.fn(async () => ({ connected: true, scope: storedConnection.scope })) },
    });
    const api = bridgeFor(context);

    await expect(api.erp?.status(projectId)).resolves.toEqual({ connected: true, scope: storedConnection.scope });
    expect(context.projects.resolveProject).toHaveBeenCalledWith(projectId);
    expect(context.assertProjectStorageLocal).toHaveBeenCalledWith(projectPath);
    expect(vault.status).toHaveBeenCalledWith(projectId);
    expect(JSON.stringify(await api.erp?.status(projectId))).not.toContain(connectInput.password);
  });

  it("resolves the selected scope before saving credentials and returns only the scope", async () => {
    const { context, vault } = makeContext();
    const idsByType = { brand: [101], shop: [201], country: [301] };
    const fetcher = fakeErpFetcher((name, args) => {
      expect(name).toBe("resolve_entity");
      const type = args.type as keyof typeof idsByType;
      return { results: [{ status: "matched", candidates: [{ ids: idsByType[type] }] }] };
    });
    const api = bridgeFor(context, fetcher);

    await expect(api.erp?.connect(projectId, connectInput)).resolves.toEqual({ connected: true, scope: storedConnection.scope });
    expect(vault.save).toHaveBeenCalledWith(projectId, connectInput, idsByType);
    expect(context.assertProjectStorageLocal).toHaveBeenCalledWith(projectPath);
    expect(JSON.stringify(await api.erp?.status(projectId))).not.toContain(connectInput.password);
  });

  it("uses the project path and timezone for complete sync, then saves via Core", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-16T16:30:00.000Z"));
    const snapshot: ErpSnapshot = {
      scope: storedConnection.scope,
      synced_at: "2026-12-16T16:30:00.000Z",
      from: "2026-11-17",
      to: "2026-12-16",
      rows: [],
    };
    vi.mocked(saveErpSnapshot).mockResolvedValueOnce(snapshot);
    const { context } = makeContext({ vault: { getForProject: vi.fn(async () => storedConnection) } });
    const salesRequests: Record<string, unknown>[] = [];
    const fetcher = fakeErpFetcher((name, args) => {
      if (name === "query_channel_product_sync") return { rows: [{ "渠道子SKU": "fixture-channel", "乐薇子SKU": "fixture-erp-sku" }] };
      if (name === "query_sales") {
        salesRequests.push(args);
        return { rows: [{ "乐薇子SKU": "fixture-erp-sku", "销量(合计)": 3 }] };
      }
      if (name === "query_goods_stock") return { rows: [{ "乐薇子SKU": "fixture-erp-sku", "美国仓可售": "少量" }] };
      throw new Error("unexpected tool");
    });
    const api = bridgeFor(context, fetcher);

    try {
      await expect(api.erp?.sync(projectId)).resolves.toEqual(snapshot);
      expect(context.core.projects.get).toHaveBeenCalledWith(projectId);
      expect(context.projects.resolveProject).toHaveBeenCalledWith(projectId);
      expect(context.assertProjectStorageLocal).toHaveBeenCalledWith(projectPath);
      expect(salesRequests[0]).toMatchObject({ beginDate: "2026-11-17", endDate: "2026-12-16" });
      expect(saveErpSnapshot).toHaveBeenCalledWith(projectPath, expect.objectContaining({
        from: "2026-11-17", to: "2026-12-16", scope: storedConnection.scope,
      }));
    } finally {
      vi.useRealTimers();
    }
  });

  it("passes an explicit confirmation batch to Core and preserves per-row results", async () => {
    const snapshot: ErpSnapshot = {
      scope: storedConnection.scope,
      synced_at: "2026-12-16T16:30:00.000Z",
      from: "2026-11-17",
      to: "2026-12-16",
      rows: [
        {
          sku: "WEB-001", erp_sku: "ERP-001", sales_30d: 8, stock_status: "Available", match: "matched",
          mapping_confirmation: { status: "confirmed" },
        },
        {
          sku: "WEB-002", erp_sku: null, sales_30d: null, stock_status: null, match: "unmatched",
          mapping_confirmation: { status: "needs_review", reason: "source_unverifiable" },
        },
      ],
    };
    const confirmationBatch: ErpConfirmedMappingBatch = {
      scope: storedConnection.scope,
      mappings: [{ website_sku: "WEB-001", erp_sku: "ERP-001" }],
    };
    vi.mocked(saveErpSnapshot).mockResolvedValueOnce(snapshot);
    const { context, vault } = makeContext({ vault: { getForProject: vi.fn(async () => storedConnection) } });
    const fetcher = fakeErpFetcher((name) => {
      if (name === "query_channel_product_sync") return { rows: [{ "渠道子SKU": "fixture-channel", "乐薇子SKU": "fixture-erp-sku" }] };
      if (name === "query_sales") return { rows: [{ "乐薇子SKU": "fixture-erp-sku", "销量(合计)": 8 }] };
      if (name === "query_goods_stock") return { rows: [{ "乐薇子SKU": "fixture-erp-sku", "美国仓可售": "Available" }] };
      throw new Error("unexpected tool");
    });
    const api = bridgeFor(context, fetcher);

    await expect(api.erp?.sync(projectId, confirmationBatch)).resolves.toEqual(snapshot);
    expect(vault.getForProject).toHaveBeenCalledOnce();
    expect(context.assertProjectStorageLocal).toHaveBeenCalledWith(projectPath);
    expect(saveErpSnapshot).toHaveBeenCalledWith(projectPath, expect.objectContaining({
      scope: storedConnection.scope,
      confirmationBatch,
    }));
  });

  it("rejects a confirmation batch from another connection scope before fetching or saving", async () => {
    vi.mocked(saveErpSnapshot).mockClear();
    let fetchCalls = 0;
    const fetcher: ErpFetch = async () => {
      fetchCalls += 1;
      throw new Error("unexpected remote request");
    };
    const { context } = makeContext({ vault: { getForProject: vi.fn(async () => storedConnection) } });
    const api = bridgeFor(context, fetcher);
    const confirmationBatch: ErpConfirmedMappingBatch = {
      scope: { ...storedConnection.scope, shop: "Other Fixture Shop" },
      mappings: [{ website_sku: "WEB-001", erp_sku: "ERP-001" }],
    };

    const error = await api.erp?.sync(projectId, confirmationBatch).catch((value: unknown) => value);
    expect(error).toMatchObject({ code: "CONFIG_INVALID" });
    expect(fetchCalls).toBe(0);
    expect(saveErpSnapshot).not.toHaveBeenCalled();
  });

  it("does not show a snapshot from a previous connection scope", async () => {
    const oldSnapshot = { scope: { brand: "Old Brand", shop: "Old Shop", country: "Old Country" } } as ErpSnapshot;
    vi.mocked(readErpSnapshot).mockResolvedValueOnce(oldSnapshot);
    const { context } = makeContext({ vault: { getForProject: vi.fn(async () => storedConnection) } });
    const api = bridgeFor(context);

    await expect(api.erp?.snapshot(projectId)).resolves.toBeNull();
    expect(readErpSnapshot).toHaveBeenCalledWith(projectPath);
  });

  it("returns the snapshot only when it matches the active connection scope", async () => {
    const currentSnapshot = { scope: storedConnection.scope } as ErpSnapshot;
    vi.mocked(readErpSnapshot).mockResolvedValueOnce(currentSnapshot);
    const { context } = makeContext({ vault: { getForProject: vi.fn(async () => storedConnection) } });
    const api = bridgeFor(context);

    await expect(api.erp?.snapshot(projectId)).resolves.toEqual(currentSnapshot);
    expect(readErpSnapshot).toHaveBeenCalledWith(projectPath);
  });

  it("returns a safe IPC error when a remote failure mentions the credential", async () => {
    const { context } = makeContext();
    const fetcher: ErpFetch = async () => { throw new Error(connectInput.password); };
    const api = bridgeFor(context, fetcher);

    const error = await api.erp?.connect(projectId, connectInput).catch((value: unknown) => value);
    expect(error).toMatchObject({ code: "UNKNOWN", message: "ERP 服务暂时不可用。" });
    expect(JSON.stringify(error)).not.toContain(connectInput.password);
    expect(JSON.stringify(error)).not.toContain(connectInput.username);
  });
});
