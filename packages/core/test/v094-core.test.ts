import { describe, expect, it, vi } from "vitest";
import { buildSkuInventoryTimeline } from "../src/inventory/sku-timeline";
import { collectShopifyProductsJson } from "../src/crawl/shopify-store-api";
import { BUILTIN_TODO_RULES } from "../src/todos/rules-store";

describe("v0.9.4 core features", () => {
  it("provides detailed judgment condition for every built-in todo rule", () => {
    expect(BUILTIN_TODO_RULES.length).toBeGreaterThan(5);
    for (const rule of BUILTIN_TODO_RULES) {
      expect(rule.condition && rule.condition.trim().length > 8).toBe(true);
    }
  });

  it("builds daily (30/60/90d) and period-aggregated (180/365d/all) inventory timelines with event annotations", () => {
    const latest = [
      { sku: "SKU-A", stock_status: "in_stock" as const, since: "2026-11-25", price: 29.99, currency: "USD", qty: null, checked_at: "2026-12-01T00:00:00Z" },
    ];
    const skus = [
      {
        sku: "SKU-A",
        product_id: "prod-a",
        handle: "prod-a",
        title: "Demo Product A",
        variant_title: null,
        url: "https://shop.example.test/products/prod-a",
        category: "feeders",
        category_source: "feed" as const,
        price: 29.99,
        compare_at_price: null,
        currency: "USD",
        image_url: null,
        status: "active" as const,
        first_seen: "2026-01-01",
        last_seen: "2026-12-01",
        updated_at: "2026-12-01T00:00:00Z",
      },
    ];
    const events = [
      { date: "2026-11-20", sku: "SKU-A", type: "stock_change" as const, from: "in_stock", to: "out_of_stock", category: "feeders", title: "Demo Product A" },
      { date: "2026-11-25", sku: "SKU-A", type: "stock_change" as const, from: "out_of_stock", to: "in_stock", category: "feeders", title: "Demo Product A" },
    ];

    const daily90 = buildSkuInventoryTimeline({
      sku: "SKU-A",
      range: 90,
      latest,
      skus,
      events,
      skuStock: [],
      asOfDate: "2026-12-01",
    });
    expect(daily90.granularity).toBe("day");
    expect(daily90.segments).toHaveLength(90);
    const oosDay = daily90.segments.find((s) => s.start_date === "2026-11-22");
    expect(oosDay?.code).toBe("o");
    const restockDay = daily90.segments.find((s) => s.start_date === "2026-11-25");
    expect(restockDay?.code).toBe("i");
    expect(restockDay?.events).toContain("补货有货");

    const yearly = buildSkuInventoryTimeline({
      sku: "SKU-A",
      range: 365,
      latest,
      skus,
      events,
      skuStock: [],
      asOfDate: "2026-12-01",
    });
    expect(yearly.granularity).toBe("period");
    expect(yearly.segments.length).toBeGreaterThan(20);
    expect(yearly.segments.length).toBeLessThanOrEqual(60);
    expect(yearly.online_rate).not.toBeNull();
  });

  it("aggregates virtual parent SKU timelines from child SKUs even without a parent stock row", () => {
    const timeline = buildSkuInventoryTimeline({
      sku: "PARENT-VIRTUAL",
      range: 30,
      latest: [
        { sku: "PARENT-VIRTUAL-01", stock_status: "in_stock", since: "2026-11-20", qty: null, checked_at: "2026-12-01T00:00:00Z" },
        { sku: "PARENT-VIRTUAL-02", stock_status: "out_of_stock", since: "2026-11-10", qty: null, checked_at: "2026-12-01T00:00:00Z" },
      ],
      skus: [
        { sku: "PARENT-VIRTUAL-01", parent_sku: "PARENT-VIRTUAL", product_id: "p1", handle: "p", title: "P", variant_title: "Red", category: "cat", category_source: "feed", price: 39.99, compare_at_price: null, currency: "USD", image_url: null, url: "https://example.test/p", first_seen: "2026-11-01", last_seen: "2026-12-01", updated_at: "2026-12-01T00:00:00Z", status: "active" },
        { sku: "PARENT-VIRTUAL-02", parent_sku: "PARENT-VIRTUAL", product_id: "p1", handle: "p", title: "P", variant_title: "Blue", category: "cat", category_source: "feed", price: 39.99, compare_at_price: null, currency: "USD", image_url: null, url: "https://example.test/p", first_seen: "2026-11-01", last_seen: "2026-12-01", updated_at: "2026-12-01T00:00:00Z", status: "active" },
      ],
      events: [],
      skuStock: [],
      asOfDate: "2026-12-01",
    });
    expect(timeline.online_rate).toBe(1);
    expect(timeline.segments.every((seg) => seg.code === "i")).toBe(true);
  });

  it("preserves history_30d no-data gaps and avoids fabricating unrecorded days in longer ranges", () => {
    const history30d = "----------iiiiiiiiiiiiiiiiiioo"; // 10 no-data, 18 in_stock, 2 out_of_stock
    const timeline = buildSkuInventoryTimeline({
      sku: "SKU-REAL",
      range: 60,
      latest: [
        { sku: "SKU-REAL", stock_status: "out_of_stock", since: "2026-12-03", qty: null, checked_at: "2026-12-04T00:00:00Z" },
      ],
      skus: [
        { sku: "SKU-REAL", product_id: "p1", handle: "p", title: "P", variant_title: null, category: "cat", category_source: "feed", price: 39.99, compare_at_price: null, currency: "USD", image_url: null, url: "https://example.test/p", first_seen: "2026-10-01", last_seen: "2026-12-04", updated_at: "2026-12-04T00:00:00Z", status: "active" },
      ],
      events: [],
      skuStock: [
        {
          sku: "SKU-REAL", title: "P", variant_title: null, category: "cat", price: 39.99,
          stock_status: "out_of_stock", since: "2026-12-03", days_in_status: 2,
          online_rate_7d: 5 / 7, online_rate_30d: 18 / 20, history_30d: history30d,
          changes_30d: 1, last_change: "stock_change", last_change_at: "2026-12-03",
        },
      ],
      asOfDate: "2026-12-04",
      observedDates: ["2026-11-15", "2026-12-04"],
    });
    expect(timeline.segments).toHaveLength(60);
    // First 40 days (30 before history_30d + 10 leading "-" in history_30d) must be no-data "."
    const noDataCount = timeline.segments.filter((seg) => seg.code === ".").length;
    const inStockCount = timeline.segments.filter((seg) => seg.code === "i").length;
    const outStockCount = timeline.segments.filter((seg) => seg.code === "o").length;
    expect(noDataCount).toBe(40);
    expect(inStockCount).toBe(18);
    expect(outStockCount).toBe(2);
    expect(timeline.online_rate).toBeCloseTo(18 / 20, 5);
  });

  it("collects Shopify products and variants from /products.json without a GMC feed", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      products: [
        {
          id: 1001,
          title: "Solar Bird Bath",
          handle: "solar-bird-bath",
          product_type: "Bird Baths",
          images: [{ src: "https://cdn.example.test/bath.jpg" }],
          variants: [
            { id: 2001, sku: "SBB-GREEN", title: "Green", price: "49.99", compare_at_price: "59.99", available: true },
            { id: 2002, sku: "SBB-BLUE", title: "Blue", price: "49.99", compare_at_price: null, available: false },
          ],
        },
      ],
    }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const result = await collectShopifyProductsJson({ base_url: "https://shop.example.test", currency: "USD" });
      expect(result.rows).toHaveLength(2);
      expect(result.rows[0]).toMatchObject({
        sku: "SBB-BLUE",
        parent_sku: "solar-bird-bath",
        stock_status: "out_of_stock",
        price: 49.99,
      });
      expect(result.rows[1]).toMatchObject({
        sku: "SBB-GREEN",
        stock_status: "in_stock",
        compare_at_price: 59.99,
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
