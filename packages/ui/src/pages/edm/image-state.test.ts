import { describe, expect, it } from "vitest";
import type { SkuImageRow } from "@siteindex/shared";
import { buildSelectedImageUrlCopy } from "./image-state";

function row(sku: string, used: SkuImageRow["used"], feed: string | null, manual: string | null): SkuImageRow {
  return { sku, title: sku, variant_title: null, stock_status: "in_stock", feed_image_url: feed, manual_image_url: manual, used };
}

describe("buildSelectedImageUrlCopy", () => {
  it("只返回当前生效来源的 URL，并按选中 SKU 顺序排列", () => {
    const rows = [
      row("DEMO-A", "manual", "https://images.example.test/a-feed.jpg", "https://images.example.test/a-manual.jpg"),
      row("DEMO-B", "feed", "https://images.example.test/b-feed.jpg", "https://images.example.test/b-manual.jpg"),
    ];
    expect(buildSelectedImageUrlCopy(rows, ["DEMO-B", "DEMO-A"])).toEqual({
      urls: ["https://images.example.test/b-feed.jpg", "https://images.example.test/a-manual.jpg"],
      missingCount: 0,
    });
  });

  it("不把其他来源的备用图当成当前图片，且统计缺失项", () => {
    const rows = [row("DEMO-A", "none", "https://images.example.test/a-feed.jpg", null)];
    expect(buildSelectedImageUrlCopy(rows, ["DEMO-A", "DEMO-MISSING"])).toEqual({ urls: [], missingCount: 2 });
  });
});
