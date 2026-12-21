// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ColumnDef as ErpColumnDef } from "@tanstack/react-table";
import type { ErpRow } from "@siteindex/shared";
import { ErpResultsDrawer, formatErpSales } from "./erp-results-drawer";

vi.mock("../../components", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../components")>();
  return {
    ...actual,
    DataTable: ({ rows, toolbar }: { rows: readonly ErpRow[]; toolbar?: import("react").ReactNode }) => <>
      {toolbar}
      <div data-testid="erp-result-rows">{rows.map((row) => <div key={row.sku}>{row.sku}</div>)}</div>
    </>,
  };
});

const rows: ErpRow[] = [
  { sku: "DEMO-WEB-101", erp_sku: "DEMO-ERP-101", sales_30d: 4, stock_status: "Available", match: "matched" },
  { sku: "DEMO-WEB-202", erp_sku: null, sales_30d: null, stock_status: null, match: "unmatched" },
  { sku: "DEMO-WEB-303", erp_sku: "DEMO-ERP-303", sales_30d: null, stock_status: null, match: "shared" },
];

const columns: ErpColumnDef<ErpRow, unknown>[] = [
  { id: "sku", header: "网站 SKU", accessorKey: "sku", meta: { width: 180, grow: 1, minWidth: 160 } },
  { id: "erp_sku", header: "ERP SKU", accessorKey: "erp_sku", meta: { width: 180, grow: 1, minWidth: 160 } },
  { id: "sales_30d", header: "30 天销量", accessorKey: "sales_30d", meta: { width: 120, align: "end" } },
  { id: "match", header: "映射结果", accessorKey: "match", meta: { width: 140 } },
];

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) { this.callback([{ target, contentRect: { width: 820, height: 560 } } as ResizeObserverEntry], this as unknown as ResizeObserver); }
    unobserve(): void {}
    disconnect(): void {}
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderDrawer(onCopyStockReportInstruction = vi.fn()) {
  render(<ErpResultsDrawer
    open
    onOpenChange={() => {}}
    projectId="demo"
    summary={<span>2026-12-01 至 2026-12-14 · 虚构品牌 / 虚构门店 / US</span>}
    rows={rows}
    columns={columns}
    getRowId={(row) => row.sku}
    getWebsiteSku={(row) => row.sku}
    needsReview={(row) => row.match !== "matched"}
    onCopyStockReportInstruction={onCopyStockReportInstruction}
  />);
  return onCopyStockReportInstruction;
}

describe("ERP 结果抽屉展示壳", () => {
  it("只把唯一映射的销量作为数值展示，保留真实零并把缺值显示为破折号", () => {
    const matchedZero: ErpRow = { sku: "DEMO001A", erp_sku: "ERP-DEMO001", sales_30d: 0, stock_status: null, match: "matched" };
    const unmatchedWithUnexpectedSales: ErpRow = { sku: "DEMO002A", erp_sku: null, sales_30d: 5, stock_status: null, match: "unmatched" };
    expect(formatErpSales(matchedZero)).toBe("0");
    expect(formatErpSales(unmatchedWithUnexpectedSales)).toBe("—");
  });

  it("显示摘要，可按网站 SKU 搜索并筛出需核对行", async () => {
    renderDrawer();
    expect(await screen.findByRole("dialog", { name: "ERP 销量与库存" })).toBeTruthy();
    expect(screen.getByText("2026-12-01 至 2026-12-14 · 虚构品牌 / 虚构门店 / US")).toBeTruthy();
    expect(screen.getByText("DEMO-WEB-101")).toBeTruthy();

    fireEvent.change(screen.getByRole("searchbox", { name: "搜索网站 SKU" }), { target: { value: "DEMO-WEB-202" } });
    await waitFor(() => {
      expect(screen.getByText("DEMO-WEB-202")).toBeTruthy();
      expect(screen.queryByText("DEMO-WEB-101")).toBeNull();
    });

    fireEvent.change(screen.getByRole("searchbox", { name: "搜索网站 SKU" }), { target: { value: "" } });
    await waitFor(() => expect(screen.getByText("DEMO-WEB-101")).toBeTruthy());
    fireEvent.click(screen.getByRole("checkbox", { name: "仅显示需核对" }));
    await waitFor(() => {
      expect(screen.queryByText("DEMO-WEB-101")).toBeNull();
      expect(screen.getByText("DEMO-WEB-202")).toBeTruthy();
      expect(screen.getByText("DEMO-WEB-303")).toBeTruthy();
    });
  });

  it("从数据范围区调用一次运营建议指令复制动作", async () => {
    const onCopy = renderDrawer();
    fireEvent.click(await screen.findByRole("button", { name: "复制运营建议指令" }));
    expect(onCopy).toHaveBeenCalledTimes(1);
  });
});
