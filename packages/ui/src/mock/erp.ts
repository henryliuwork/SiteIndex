import type { ErpConnectInput, ErpRow, ErpScope, ErpSnapshot, ErpStatus, ProjectId, SiteIndexApi } from "@siteindex/shared";

// Synthetic browser-only ERP data. The credentials are never persisted by this mock.
export type ErpMockApi = NonNullable<SiteIndexApi["erp"]>;

function syntheticSnapshot(scope: ErpScope): ErpSnapshot {
  return {
    scope: { ...scope },
    synced_at: "2026-12-16T02:00:00.000Z",
    from: "2026-12-01T00:00:00.000Z",
    to: "2026-12-15T23:59:59.000Z",
    rows: [
      { sku: "SKU-001", erp_sku: "ERP-001", sales_30d: 24, stock_status: "Available", match: "matched" },
      { sku: "SKU-002", erp_sku: null, sales_30d: null, stock_status: "Out of stock", match: "unmatched" },
      { sku: "SKU-003", erp_sku: "ERP-003", sales_30d: null, stock_status: "Available", match: "ambiguous" },
      { sku: "SKU-004", erp_sku: "ERP-004", sales_30d: null, stock_status: "Limited", match: "shared" },
    ],
  };
}

export function createErpMock(): ErpMockApi {
  const statuses = new Map<ProjectId, ErpStatus>();
  const snapshots = new Map<ProjectId, ErpSnapshot>();

  return {
    async status(id) {
      return statuses.get(id) ?? { connected: false };
    },
    async connect(id, input) {
      if (!input.endpoint.trim() || !input.username.trim() || !input.password || !input.brand.trim() || !input.shop.trim() || !input.country.trim()) {
        throw { code: "CONFIG_INVALID", message: "请填写完整的 ERP 连接信息。" };
      }
      const scope = { brand: input.brand.trim(), shop: input.shop.trim(), country: input.country.trim() };
      const status = { connected: true, scope };
      statuses.set(id, status);
      return status;
    },
    async sync(id) {
      const status = statuses.get(id);
      if (!status?.connected || !status.scope) throw { code: "ERP_NOT_CONNECTED", message: "请先连接并保存 ERP 设置。" };
      const snapshot = syntheticSnapshot(status.scope);
      snapshots.set(id, snapshot);
      return snapshot;
    },
    async snapshot(id) {
      return snapshots.get(id) ?? null;
    },
  };
}
