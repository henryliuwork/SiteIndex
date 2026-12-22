import { describe, expect, it } from "vitest";
import type { ProductSkuBrief, ScenarioQueryResult, SeoPageBrief, SkuRecord, SkuStockView } from "@siteindex/shared";
import { readRemoteMcpTool, type RemoteMcpService } from "../src/remote-mcp";

const metadata: ScenarioQueryResult<null>["metadata"] = {
  sources: [{ kind: "local-index" }],
  collected_at: "2026-12-20T10:00:00Z",
  missing_fields: [],
  quality: "complete",
  anomalies: [],
};

function productBrief(): ScenarioQueryResult<ProductSkuBrief> {
  const sku: SkuRecord & { local_path: string } = {
    sku: "DEMO-001",
    product_id: "product-demo-1",
    source: "feed",
    parent_sku: null,
    handle: "demo-product",
    title: "Demo product",
    variant_title: null,
    url: "https://shop.example.test/products/demo-product",
    category: "feeders",
    category_source: "feed",
    price: 12.5,
    compare_at_price: null,
    currency: "USD",
    image_url: null,
    status: "active",
    first_seen: "2026-12-01",
    last_seen: "2026-12-20",
    updated_at: "2026-12-20",
    local_path: "synthetic-private-path",
  };
  const stock: SkuStockView = {
    sku: sku.sku,
    title: sku.title,
    variant_title: null,
    category: sku.category,
    price: sku.price,
    stock_status: "in_stock",
    since: "2026-12-18",
    days_in_status: 3,
    online_rate_7d: 1,
    online_rate_30d: 0.9,
    history_30d: "111111111111111111111111111111",
    changes_30d: 1,
    last_change: "out_of_stock → in_stock",
    last_change_at: "2026-12-18",
  };
  return { data: { sku, stock }, metadata };
}

describe("readRemoteMcpTool", () => {
  it("returns curated SKU facts and only safe query metadata", async () => {
    let received: { projectId: string; sku: string } | undefined;
    const service: RemoteMcpService = {
      products: { skuBrief: async (projectId, sku) => { received = { projectId, sku }; return productBrief(); } },
      edm: { candidates: async () => ({ data: null, metadata }) },
      seo: { pageBrief: async () => ({ data: null, metadata }) },
    };

    const result = await readRemoteMcpTool(service, "demo-project", "product_sku_brief", { sku: "DEMO-001" });

    expect(received).toEqual({ projectId: "demo-project", sku: "DEMO-001" });
    expect(result.data?.sku).toEqual({
      sku: "DEMO-001",
      product_id: "product-demo-1",
      title: "Demo product",
      variant_title: null,
      url: "https://shop.example.test/products/demo-product",
      category: "feeders",
      parent_sku: null,
      price: 12.5,
      currency: "USD",
      status: "active",
      updated_at: "2026-12-20",
    });
    expect(result.metadata).toEqual({ collected_at: metadata.collected_at, quality: "complete", missing_fields: [] });
    expect(JSON.stringify(result)).not.toContain("synthetic-private-path");
  });

  it("defaults EDM candidates to 20 and caps the result at 50", async () => {
    const limits: number[] = [];
    const service: RemoteMcpService = {
      products: { skuBrief: async () => ({ data: null, metadata }) },
      edm: { candidates: async (_projectId, query) => {
        limits.push(query.limit ?? -1);
        return { data: { total: 0, rows: [] }, metadata };
      } },
      seo: { pageBrief: async () => ({ data: null, metadata }) },
    };

    await readRemoteMcpTool(service, "demo-project", "edm_candidates", {});
    await readRemoteMcpTool(service, "demo-project", "edm_candidates", { limit: 80 });

    expect(limits).toEqual([20, 50]);
  });

  it("looks up SEO pages only through the exact indexed URL query", async () => {
    let receivedUrl: string | undefined;
    const pageResult: ScenarioQueryResult<SeoPageBrief> = { data: null, metadata };
    const service: RemoteMcpService = {
      products: { skuBrief: async () => ({ data: null, metadata }) },
      edm: { candidates: async () => ({ data: null, metadata }) },
      seo: { pageBrief: async (_projectId, url) => { receivedUrl = url; return pageResult; } },
    };

    const result = await readRemoteMcpTool(service, "demo-project", "seo_page_brief", {
      url: "https://shop.example.test/products/demo-product",
    });

    expect(receivedUrl).toBe("https://shop.example.test/products/demo-product");
    expect(result.data).toBeNull();
    expect(result.metadata.collected_at).toBe(metadata.collected_at);
  });
});
