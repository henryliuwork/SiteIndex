import { useMemo, useState, type ReactNode } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import type { ErpRow, ListQuery } from "@siteindex/shared";
import { Button, DataTable, Drawer, DrawerSection, DrawerState, FilterCheckbox, SearchInput, TableToolbar } from "../../components";
import { sortRows } from "../../components/utils";

export interface ErpResultsDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  summary: ReactNode;
  rows: readonly ErpRow[];
  columns: ColumnDef<ErpRow, unknown>[];
  getRowId: (row: ErpRow) => string;
  getWebsiteSku: (row: ErpRow) => string;
  needsReview: (row: ErpRow) => boolean;
  loading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  onCopyStockReportInstruction: () => void;
}

export function formatErpSales(row: ErpRow): string {
  return row.match === "matched" && row.sales_30d != null ? row.sales_30d.toLocaleString("zh-CN") : "—";
}

export function erpResultColumns(): ColumnDef<ErpRow, unknown>[] {
  return [
    { id: "sku", accessorKey: "sku", header: "网站 SKU", meta: { width: 176, grow: 1, minWidth: 156, text: "single" }, cell: ({ row }) => <span className="si-mono">{row.original.sku}</span> },
    { id: "erp_sku", accessorKey: "erp_sku", header: "ERP SKU", meta: { width: 176, grow: 1, minWidth: 156, text: "single" }, cell: ({ row }) => <span className="si-mono">{row.original.erp_sku ?? "—"}</span> },
    { id: "sales_30d", accessorKey: "sales_30d", header: "30 天销量", meta: { width: 112, grow: 0, minWidth: 104, align: "end", text: "single", help: "只展示唯一映射到 ERP SKU 的销量。" }, cell: ({ row }) => <span className="si-mono">{formatErpSales(row.original)}</span> },
    { id: "stock_status", accessorKey: "stock_status", header: "美国仓可售状态", meta: { width: 176, grow: 1, minWidth: 152, text: "clamp2", help: "ERP 返回的美国仓可售状态原文，不代表网站库存。" }, cell: ({ row }) => row.original.stock_status ?? "—" },
    { id: "match", accessorKey: "match", header: "映射结果", meta: { width: 184, grow: 1, minWidth: 160, text: "clamp2" }, enableSorting: false, cell: ({ row }) => {
      switch (row.original.match) {
        case "matched": return "唯一匹配";
        case "unmatched": return "未匹配 ERP SKU";
        case "ambiguous": return "映射不唯一，需核对";
        case "shared": return "ERP SKU 对应多个网站 SKU，销量未重复分配";
      }
    } },
  ];
}

export function ErpResultsDrawer({
  open, onOpenChange, projectId, summary, rows, columns, getRowId, getWebsiteSku, needsReview, onCopyStockReportInstruction,
  loading = false, error = null, onRetry,
}: ErpResultsDrawerProps) {
  const [search, setSearch] = useState("");
  const [reviewOnly, setReviewOnly] = useState(false);
  const [query, setQuery] = useState<ListQuery>({ page: 1, pageSize: 50 });
  const filteredRows = useMemo(() => {
    const searchText = search.trim().toLocaleLowerCase("zh-CN");
    return rows.filter((row) => (!reviewOnly || needsReview(row))
      && (!searchText || getWebsiteSku(row).toLocaleLowerCase("zh-CN").includes(searchText)));
  }, [getWebsiteSku, needsReview, reviewOnly, rows, search]);
  const sortedRows = useMemo(() => sortRows(filteredRows, query.sort, (row, field) => {
    switch (field) {
      case "sku": return row.sku;
      case "erp_sku": return row.erp_sku;
      case "sales_30d": return row.sales_30d;
      case "stock_status": return row.stock_status;
      case "match": return row.match;
      default: return undefined;
    }
  }), [filteredRows, query.sort]);
  const pageSize = query.pageSize ?? 50;
  const pageStart = pageSize === 0 ? 0 : (Math.max(1, query.page) - 1) * pageSize;
  const pageRows = pageSize === 0 ? sortedRows : sortedRows.slice(pageStart, pageStart + pageSize);
  const close = (nextOpen: boolean) => {
    onOpenChange(nextOpen);
    if (!nextOpen) {
      setSearch("");
      setReviewOnly(false);
      setQuery({ page: 1, pageSize: 50 });
    }
  };

  return <Drawer open={open} onOpenChange={close} title="ERP 销量与库存" width="wide">
    <DrawerSection title="数据范围" actions={<Button size="small" onClick={onCopyStockReportInstruction}>复制运营建议指令</Button>}>{summary}</DrawerSection>
    <DrawerState
      loading={loading}
      loadingLabel="正在加载 ERP 结果…"
      error={error}
      errorLabel="ERP 结果加载失败。"
      onRetry={onRetry}
      empty={!loading && !error && rows.length === 0}
      emptyTitle="暂无 ERP 结果"
    >
      <DataTable
        tableId="products.erp-results"
        scopeId={projectId}
        rows={pageRows}
        total={filteredRows.length}
        columns={columns}
        query={query}
        onQueryChange={setQuery}
        getRowId={getRowId}
        height="fill"
        rowHeight={52}
        showColumnSettings={false}
        toolbar={<TableToolbar
          left={<SearchInput value={search} onSearch={(value) => { setSearch(value); setQuery((current) => ({ ...current, page: 1 })); }} label="搜索网站 SKU" placeholder="输入网站 SKU" />}
          right={<FilterCheckbox label="仅显示需核对" checked={reviewOnly} onCheckedChange={(checked) => { setReviewOnly(checked); setQuery((current) => ({ ...current, page: 1 })); }} />}
        />}
        emptyTitle={filteredRows.length === 0 ? "没有匹配的 ERP 结果" : "暂无 ERP 结果"}
        emptyDescription="修改网站 SKU 搜索条件或关闭“仅显示需核对”后重试。"
      />
    </DrawerState>
  </Drawer>;
}
