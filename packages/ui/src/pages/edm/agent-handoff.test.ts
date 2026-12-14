import { describe, expect, it } from "vitest";
import type { EdmCandidate, SkuImageRow } from "@siteindex/shared";
import { formatDateTime } from "../../components";
import { buildEdmAgentHandoff } from "./agent-handoff";

const selectedRows: SkuImageRow[] = [
  { sku: "DEMO001-A", title: "演示商品 A", variant_title: null, stock_status: "in_stock", feed_image_url: null, manual_image_url: null, used: "none" },
  { sku: "DEMO002-B", title: "演示商品 B", variant_title: null, stock_status: "unknown", feed_image_url: null, manual_image_url: null, used: "none" },
];

const candidates: EdmCandidate[] = [
  {
    sku: "DEMO001-A", title: "演示商品 A", category: null, tags: [], stock_status: "in_stock", stock_checked_at: "2026-12-10T08:30:00.000Z",
    price: 12, price_min: 12, price_max: 18, representative_sku: "DEMO001-A1", compare_at_price: null, currency: "USD",
    image_url: "https://images.example.test/demo-a.jpg", image_source: "manual", priority: null, last_featured: null, exclude_edm: false, discount_tier: null,
    ...{ product_url: "https://shop.example.test/products/demo-a" },
  },
];

describe("buildEdmAgentHandoff", () => {
  it("includes only selected SKUs and preserves family starting-price semantics", () => {
    const text = buildEdmAgentHandoff("演示项目", selectedRows, candidates);
    expect(text).toContain("以下 2 个 SKU 来自 EDM 表格本次手动选择");
    const formatUsd = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", currencyDisplay: "code" }).format(value);
    expect(text).toContain(`起价 ${formatUsd(12)}（家族价格范围 ${formatUsd(12)}–${formatUsd(18)}）`);
    expect(text).toContain("商品页 URL：https://shop.example.test/products/demo-a");
    expect(text).toContain("有效图片 URL：https://images.example.test/demo-a.jpg");
    expect(text).toContain("库存状态：有货");
    expect(text).toContain(`最后库存核验：${formatDateTime("2026-12-10T08:30:00.000Z")}`);
    expect(text).toContain("SKU：`DEMO002-B`");
    expect(text).toContain("商品页 URL：未提供");
    expect(text).toContain("价格：未提供");
    expect(text).toContain("库存状态：未知");
    expect(text).toContain("最后库存核验：未提供");
  });

  it.each([
    { candidate: { exclude_edm: true, edm_ready: true }, message: "已标记不参加 EDM" },
    { candidate: { exclude_edm: false, edm_ready: false, readiness_issues: ["stock_stale"] }, message: "EDM 数据未满足准入条件或已过期" },
  ])("用现有候选状态标明需要复核：$message", ({ candidate, message }) => {
    const text = buildEdmAgentHandoff("演示项目", selectedRows.slice(0, 1), [{ ...candidates[0]!, ...candidate }]);
    expect(text).toContain(`提醒：${message}`);
  });

  it("缺少币种时标注未提供，不把数字当作有币种价格", () => {
    const text = buildEdmAgentHandoff("演示项目", selectedRows.slice(0, 1), [{ ...candidates[0]!, currency: null, price_min: 1.234, price_max: 1.234 }]);
    expect(text).toContain("价格：1.234（币种未提供）");
  });
});
