// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ColumnDef } from "@tanstack/react-table";
import type { ErpConfirmedMappingBatch, ErpRow, ErpSnapshot } from "@siteindex/shared";
import { ErpResultsDrawer, erpResultColumns, formatErpSales } from "./erp-results-drawer";
import { ToastProvider } from "../../components";

vi.mock("../../components", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../components")>();
  return {
    ...actual,
    DataTable: ({ rows, toolbar, columns }: { rows: readonly ErpRow[]; toolbar?: import("react").ReactNode; columns?: ColumnDef<ErpRow, unknown>[] }) => <>
      {toolbar}
      <div data-testid="erp-result-rows">{rows.map((row) => <div key={row.sku} data-testid={`erp-row-${row.sku}`}>
        {columns?.map((column) => <div key={column.id}>{typeof column.cell === "function" ? column.cell({ row: { original: row } } as never) : null}</div>)}
      </div>)}</div>
    </>,
  };
});

const rows: ErpRow[] = [
  { sku: "DEMO-WEB-101", erp_sku: "DEMO-ERP-101", sales_30d: 4, stock_status: "Available", match: "matched", mapping_confirmation: { status: "needs_review", reason: "source_conflict" } },
  { sku: "DEMO-WEB-202", erp_sku: null, sales_30d: null, stock_status: null, match: "unmatched" },
  { sku: "DEMO-WEB-303", erp_sku: "DEMO-ERP-303", sales_30d: null, stock_status: null, match: "shared" },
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

function renderDrawer(onCopyStockReportInstruction = vi.fn(), onConfirmMappings?: (batch: ErpConfirmedMappingBatch) => Promise<ErpSnapshot>) {
  render(<ToastProvider><ErpResultsDrawer
    open
    onOpenChange={() => {}}
    projectId="demo"
    scope={{ brand: "Synthetic brand", shop: "Synthetic shop", country: "US" }}
    summary={<span>2026-12-01 至 2026-12-14 · 虚构品牌 / 虚构门店 / US</span>}
    rows={rows}
    columns={erpResultColumns()}
    getRowId={(row) => row.sku}
    getWebsiteSku={(row) => row.sku}
    needsReview={(row) => row.match !== "matched" || row.mapping_confirmation?.status === "needs_review"}
    onCopyStockReportInstruction={onCopyStockReportInstruction}
    onConfirmMappings={onConfirmMappings}
  /></ToastProvider>);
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
      expect(screen.getByText("DEMO-WEB-101")).toBeTruthy();
      expect(screen.getByText("来源关系冲突，保留权威关系")).toBeTruthy();
      expect(screen.getByText("DEMO-WEB-202")).toBeTruthy();
      expect(screen.getByText("DEMO-WEB-303")).toBeTruthy();
    });
  });

  it("从数据范围区调用一次运营建议指令复制动作", async () => {
    const onCopy = renderDrawer();
    fireEvent.click(await screen.findByRole("button", { name: "复制运营建议指令" }));
    expect(onCopy).toHaveBeenCalledTimes(1);
  });

  it("只允许选择未匹配行并预览范围绑定的人工输入后同步", async () => {
    const onConfirm = vi.fn(async (batch: ErpConfirmedMappingBatch) => ({
      scope: batch.scope,
      synced_at: "2026-12-20T08:00:00.000Z",
      from: "2026-12-01T00:00:00.000Z",
      to: "2026-12-20T00:00:00.000Z",
      rows: rows.map((row) => row.sku === "DEMO-WEB-202"
        ? { ...row, erp_sku: batch.mappings[0]?.erp_sku ?? null, sales_30d: 5, match: "matched" as const, mapping_confirmation: { status: "confirmed" as const } }
        : row),
    }));
    renderDrawer(vi.fn(), onConfirm);
    expect(screen.queryByRole("checkbox", { name: "核对 DEMO-WEB-101" })).toBeNull();
    const checkbox = await screen.findByRole("checkbox", { name: "核对 DEMO-WEB-202" });
    fireEvent.click(checkbox);
    const input = await screen.findByRole("textbox", { name: "手工 ERP SKU（DEMO-WEB-202）" });
    input.focus();
    for (const character of "DEMO-ERP-202") {
      const previous = (input as HTMLInputElement).value;
      fireEvent.change(input, { target: { value: previous + character } });
      expect(screen.getByRole("textbox", { name: "手工 ERP SKU（DEMO-WEB-202）" })).toBe(input);
      expect(document.activeElement).toBe(input);
    }
    expect((input as HTMLInputElement).value).toBe("DEMO-ERP-202");
    expect(screen.getByText("同步时核对")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "确认并同步（1 条）" }));
    const dialog = await screen.findByRole("dialog", { name: "确认并同步 ERP 映射" });
    expect(dialog.textContent).toContain("Synthetic brand / Synthetic shop / US");
    expect(dialog.textContent).toContain("DEMO-WEB-202 → DEMO-ERP-202");
    fireEvent.click(within(dialog).getByRole("button", { name: "确认并同步" }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith({
      scope: { brand: "Synthetic brand", shop: "Synthetic shop", country: "US" },
      mappings: [{ website_sku: "DEMO-WEB-202", erp_sku: "DEMO-ERP-202" }],
    }));
    expect(await screen.findByText("已确认 1 条 ERP 映射。")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "手工 ERP SKU（DEMO-WEB-202）" })).toBeNull();
  });

  it("未核实的确认结果保留手工输入并显示来源原因，不报已保存", async () => {
    const onConfirm = vi.fn(async (batch: ErpConfirmedMappingBatch) => ({
      scope: batch.scope,
      synced_at: "2026-12-20T08:00:00.000Z",
      from: "2026-12-01T00:00:00.000Z",
      to: "2026-12-20T00:00:00.000Z",
      rows: rows.map((row) => row.sku === "DEMO-WEB-202"
        ? { ...row, mapping_confirmation: { status: "needs_review" as const, reason: "source_unverifiable" as const } }
        : row),
    }));
    function StatefulDrawer() {
      const [currentRows, setCurrentRows] = useState(rows);
      return <ToastProvider><ErpResultsDrawer
        open onOpenChange={() => {}} projectId="demo"
        scope={{ brand: "Synthetic brand", shop: "Synthetic shop", country: "US" }}
        summary={<span>synthetic scope</span>} rows={currentRows} columns={erpResultColumns()}
        getRowId={(row) => row.sku} getWebsiteSku={(row) => row.sku}
        needsReview={(row) => row.match !== "matched" || row.mapping_confirmation?.status === "needs_review"}
        onCopyStockReportInstruction={() => {}}
        onConfirmMappings={async (batch) => { const readback = await onConfirm(batch); setCurrentRows(readback.rows); return readback; }}
      /></ToastProvider>;
    }
    render(<StatefulDrawer />);
    fireEvent.click(await screen.findByRole("checkbox", { name: "核对 DEMO-WEB-202" }));
    const input = await screen.findByRole("textbox", { name: "手工 ERP SKU（DEMO-WEB-202）" });
    fireEvent.change(input, { target: { value: "DEMO-ERP-UNKNOWN" } });
    fireEvent.click(screen.getByRole("button", { name: "确认并同步（1 条）" }));
    const dialog = await screen.findByRole("dialog", { name: "确认并同步 ERP 映射" });
    fireEvent.click(within(dialog).getByRole("button", { name: "确认并同步" }));
    expect(await screen.findByText("当前来源无法核实，待核对")).toBeTruthy();
    expect(await screen.findByText("本批未确认成功，输入已保留供修正。")).toBeTruthy();
    expect((screen.getByRole("textbox", { name: "手工 ERP SKU（DEMO-WEB-202）" }) as HTMLInputElement).value).toBe("DEMO-ERP-UNKNOWN");
  });

  it("抽屉关闭时保护未同步输入，并可选择继续编辑或放弃", async () => {
    renderDrawer(vi.fn(), vi.fn(async (batch) => ({ scope: batch.scope, synced_at: "2026-12-20T08:00:00.000Z", from: "2026-12-01", to: "2026-12-20", rows })));
    fireEvent.click(await screen.findByRole("checkbox", { name: "核对 DEMO-WEB-202" }));
    const input = await screen.findByRole("textbox", { name: "手工 ERP SKU（DEMO-WEB-202）" });
    fireEvent.change(input, { target: { value: "DEMO-ERP-REVIEW" } });
    fireEvent.click(screen.getByRole("button", { name: "关闭抽屉" }));
    let dialog = await screen.findByRole("dialog", { name: "放弃未同步的 ERP SKU？" });
    fireEvent.click(within(dialog).getByRole("button", { name: "继续编辑" }));
    expect(screen.getByRole("textbox", { name: "手工 ERP SKU（DEMO-WEB-202）" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "关闭抽屉" }));
    dialog = await screen.findByRole("dialog", { name: "放弃未同步的 ERP SKU？" });
    fireEvent.click(within(dialog).getByRole("button", { name: "放弃修改" }));
    expect(screen.queryByRole("textbox", { name: "手工 ERP SKU（DEMO-WEB-202）" })).toBeNull();
  });
});
