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

function scopeKey(projectId: ProjectId, scope: ErpScope): string {
  return `${projectId}\u0000${scope.brand}\u0000${scope.shop}\u0000${scope.country}`;
}

const verifiedErpSkus = new Set(["ERP-001", "ERP-002", "ERP-003", "ERP-004"]);

export function createErpMock(): ErpMockApi {
  const statuses = new Map<ProjectId, ErpStatus>();
  const snapshots = new Map<ProjectId, ErpSnapshot>();
  const confirmedMappings = new Map<string, Map<string, string>>();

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
    async sync(id, confirmationBatch) {
      const status = statuses.get(id);
      if (!status?.connected || !status.scope) throw { code: "ERP_NOT_CONNECTED", message: "请先连接并保存 ERP 设置。" };
      const snapshot = syntheticSnapshot(status.scope);
      const key = scopeKey(id, status.scope);
      let saved = confirmedMappings.get(key);
      if (!saved) {
        saved = new Map();
        confirmedMappings.set(key, saved);
      }
      const results = new Map<string, ErpRow["mapping_confirmation"]>();
      if (confirmationBatch) {
        const batchMatchesScope = scopeKey(id, confirmationBatch.scope) === key;
        for (const mapping of confirmationBatch.mappings) {
          const row = snapshot.rows.find((item) => item.sku === mapping.website_sku);
          if (!batchMatchesScope || row?.match !== "unmatched" || saved.has(mapping.website_sku)) {
            results.set(mapping.website_sku, { status: "needs_review", reason: "not_unmatched" });
          } else if (!verifiedErpSkus.has(mapping.erp_sku)) {
            results.set(mapping.website_sku, { status: "needs_review", reason: "source_unverifiable" });
          } else {
            saved.set(mapping.website_sku, mapping.erp_sku);
          }
        }
      }
      const effective = new Map<string, string>();
      for (const row of snapshot.rows) {
        if (row.match === "matched" && row.erp_sku) effective.set(row.sku, row.erp_sku);
        const confirmed = saved.get(row.sku);
        if (confirmed) effective.set(row.sku, confirmed);
      }
      const skuCounts = new Map<string, number>();
      for (const erpSku of effective.values()) skuCounts.set(erpSku, (skuCounts.get(erpSku) ?? 0) + 1);
      snapshot.rows = snapshot.rows.map((row) => {
        const result = results.get(row.sku);
        const erpSku = saved.get(row.sku) ?? (row.match === "matched" ? row.erp_sku : undefined);
        if (!erpSku) return { ...row, ...(result ? { mapping_confirmation: result } : {}) };
        const shared = (skuCounts.get(erpSku) ?? 0) > 1;
        return {
          ...row,
          erp_sku: erpSku,
          sales_30d: shared ? null : row.sku === "SKU-002" && saved.has(row.sku) ? 12 : row.sales_30d,
          match: shared ? "shared" : "matched",
          ...(saved.has(row.sku) ? { mapping_confirmation: { status: "confirmed" as const } } : {}),
        };
      });
      snapshots.set(id, snapshot);
      return snapshot;
    },
    async snapshot(id) {
      return snapshots.get(id) ?? null;
    },
  };
}
