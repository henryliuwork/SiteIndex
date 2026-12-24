import { describe, expect, it } from "vitest";
import type { SkuImageRow } from "@siteindex/shared";
import { buildSelectedImageUrlCopy, isEdmCompatibleImageUrl, isPendingConversionImageUrl, previewImageUrl, rowNeedsConversion } from "./image-state";

function row(sku: string, used: SkuImageRow["used"], feed: string | null, manual: string | null, preferred?: SkuImageRow["preferred_source"]): SkuImageRow {
  return { sku, title: sku, variant_title: null, stock_status: "in_stock", feed_image_url: feed, manual_image_url: manual, used, ...(preferred !== undefined ? { preferred_source: preferred } : {}) };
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

  it("不把其他来源的备用图或待转换图当成可复制图片，且统计缺失项", () => {
    const rows = [
      row("DEMO-A", "none", "https://images.example.test/a-feed.jpg", null),
      row("DEMO-WEBP", "none", "https://images.example.test/a-feed.webp", null),
    ];
    expect(buildSelectedImageUrlCopy(rows, ["DEMO-A", "DEMO-WEBP", "DEMO-MISSING"])).toEqual({ urls: [], missingCount: 3 });
  });
});

describe("EDM 图片兼容性与预览选择", () => {
  it("识别兼容 JPG/PNG（含查询参数与 data URI）与待转换 URL", () => {
    expect(isEdmCompatibleImageUrl(null)).toBe(false);
    expect(isEdmCompatibleImageUrl("data:image/png;base64,AAAA")).toBe(true);
    expect(isEdmCompatibleImageUrl("data:image/jpeg;base64,AAAA")).toBe(true);
    expect(isEdmCompatibleImageUrl("data:image/webp;base64,AAAA")).toBe(false);
    expect(isEdmCompatibleImageUrl("https://images.example.test/item.JPG")).toBe(true);
    expect(isEdmCompatibleImageUrl("https://images.example.test/item.webp?format=png")).toBe(true);
    expect(isEdmCompatibleImageUrl("https://images.example.test/item.jpg?fm=webp")).toBe(false);
    expect(isPendingConversionImageUrl("https://images.example.test/item.webp")).toBe(true);
    expect(isPendingConversionImageUrl("")).toBe(false);
  });

  it("手动图优先生效，待转换按偏好回退预览，两个兼容图但 used=none 时保持缺图契约", () => {
    expect(rowNeedsConversion(row("DEMO-TRUST", "none", "https://images.example.test/f.jpg", "https://images.example.test/m.jpg"))).toBe(false);
    expect(previewImageUrl(row("DEMO-TRUST", "none", "https://images.example.test/f.jpg", "https://images.example.test/m.jpg"))).toBeNull();
    expect(previewImageUrl(row("DEMO-MANUAL", "manual", "https://images.example.test/f.webp", "https://images.example.test/m.jpg"))).toBe("https://images.example.test/m.jpg");
    expect(previewImageUrl(row("DEMO-PEND-M", "none", "https://images.example.test/f.webp", "https://images.example.test/m.webp", null))).toBe("https://images.example.test/m.webp");
    expect(previewImageUrl(row("DEMO-PEND-F", "none", "https://images.example.test/f.webp", "https://images.example.test/m.webp", "feed"))).toBe("https://images.example.test/f.webp");
  });
});
