import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import type { ErpConfirmedMapping, ErpConfirmedMappingBatch, ErpRow, ErpScope, ErpSnapshot, ListQuery } from "@siteindex/shared";
import { Button, ColumnCheckbox, ConfirmDialog, DataTable, Drawer, DrawerSection, DrawerState, FilterCheckbox, Input, SearchInput, TableToolbar, useToast } from "../../components";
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
  scope: ErpScope;
  onConfirmMappings?: (batch: ErpConfirmedMappingBatch) => Promise<ErpSnapshot>;
}

interface ErpScopeDraft {
  selectedSkus: string[];
  erpSkuDrafts: Record<string, string>;
}

const emptyErpScopeDraft: ErpScopeDraft = { selectedSkus: [], erpSkuDrafts: {} };

function scopeKeyFor(projectId: string, scope: ErpScope): string {
  return `${projectId}\u0000${scope.brand}\u0000${scope.shop}\u0000${scope.country}`;
}

function sameScope(left: ErpScope, right: ErpScope): boolean {
  return left.brand === right.brand && left.shop === right.shop && left.country === right.country;
}

function mappingConfirmationLabel(row: ErpRow): string {
  if (row.mapping_confirmation?.status === "confirmed") {
    if (row.match === "shared") return "已确认，共享销量不分摊";
    return row.match === "matched" ? "已确认" : "确认结果待核对";
  }
  if (row.mapping_confirmation?.status === "needs_review") {
    switch (row.mapping_confirmation.reason) {
      case "not_unmatched": return "同步时已不再是未匹配行";
      case "source_conflict": return "来源关系冲突，保留权威关系";
      case "source_unverifiable": return "当前来源无法核实，待核对";
    }
  }
  switch (row.match) {
    case "matched": return "唯一匹配";
    case "unmatched": return "未匹配 ERP SKU";
    case "ambiguous": return "映射不唯一，需核对";
    case "shared": return "ERP SKU 对应多个网站 SKU，销量未重复分配";
  }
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
    { id: "match", accessorKey: "match", header: "映射结果", meta: { width: 184, grow: 1, minWidth: 160, text: "clamp2" }, enableSorting: false, cell: ({ row }) => mappingConfirmationLabel(row.original) },
  ];
}

export function ErpResultsDrawer({
  open, onOpenChange, projectId, summary, rows, columns, getRowId, getWebsiteSku, needsReview, onCopyStockReportInstruction, scope, onConfirmMappings,
  loading = false, error = null, onRetry,
}: ErpResultsDrawerProps) {
  const toast = useToast();
  const [search, setSearch] = useState("");
  const [reviewOnly, setReviewOnly] = useState(false);
  const [query, setQuery] = useState<ListQuery>({ page: 1, pageSize: 50 });
  const [draftsByScope, setDraftsByScope] = useState<Record<string, ErpScopeDraft>>({});
  const scopeKey = scopeKeyFor(projectId, scope);
  const activeDraft = draftsByScope[scopeKey] ?? emptyErpScopeDraft;
  const { selectedSkus, erpSkuDrafts } = activeDraft;
  const erpSkuDraftsRef = useRef(erpSkuDrafts);
  erpSkuDraftsRef.current = erpSkuDrafts;
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmTarget, setConfirmTarget] = useState<{ projectId: string; scope: ErpScope; mappings: ErpConfirmedMapping[] } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const confirmGuard = useRef(false);
  const selectedMappings = rows
    .filter((row) => selectedSkus.includes(row.sku) && row.match === "unmatched")
    .map((row) => ({ website_sku: row.sku, erp_sku: (erpSkuDrafts[row.sku] ?? "").trim() }))
    .filter((mapping) => mapping.erp_sku.length > 0);
  const updateScopeDraft = useCallback((update: (current: ErpScopeDraft) => ErpScopeDraft) => setDraftsByScope((current) => ({
    ...current,
    [scopeKey]: update(current[scopeKey] ?? emptyErpScopeDraft),
  })), [scopeKey]);
  const toggleSku = useCallback((sku: string, checked: boolean) => updateScopeDraft((current) => ({
    ...current,
    selectedSkus: checked
      ? current.selectedSkus.includes(sku) ? current.selectedSkus : [...current.selectedSkus, sku]
      : current.selectedSkus.filter((item) => item !== sku),
  })), [updateScopeDraft]);

  const columnsWithConfirmation = useMemo<ColumnDef<ErpRow, unknown>[]>(() => {
    if (!onConfirmMappings) return columns;
    const selectionColumn: ColumnDef<ErpRow, unknown> = {
      id: "manual-confirmation",
      header: "选择",
      accessorKey: "sku",
      meta: { width: 116, grow: 0, minWidth: 108, text: "single" },
      enableSorting: false,
      cell: ({ row }) => row.original.match === "unmatched"
        ? <ColumnCheckbox
            checked={selectedSkus.includes(row.original.sku)}
            onCheckedChange={(checked) => toggleSku(row.original.sku, checked)}
            label={`核对 ${row.original.sku}`}
            disabled={confirming}
          />
        : <span className="si-muted">—</span>,
    };
    const inputColumn: ColumnDef<ErpRow, unknown> = {
      id: "manual-erp-sku",
      header: "手工确认 ERP SKU",
      accessorFn: (row) => erpSkuDrafts[row.sku] ?? "",
      meta: { width: 232, grow: 1, minWidth: 208, text: "single" },
      enableSorting: false,
      cell: ({ row }) => row.original.match === "unmatched" && selectedSkus.includes(row.original.sku)
        ? <div className="si-erp-confirm-input-wrap">
            <Input
              aria-label={`手工 ERP SKU（${row.original.sku}）`}
              autoComplete="off"
              value={erpSkuDraftsRef.current[row.original.sku] ?? ""}
              disabled={confirming}
              onChange={(event) => updateScopeDraft((current) => ({ ...current, erpSkuDrafts: { ...current.erpSkuDrafts, [row.original.sku]: event.target.value } }))}
              placeholder="输入或粘贴完整 SKU"
            />
            <span>同步时核对</span>
          </div>
        : <span className="si-muted">—</span>,
    };
    const erpSkuIndex = columns.findIndex((column) => column.id === "erp_sku");
    const insertAt = erpSkuIndex < 0 ? columns.length : erpSkuIndex + 1;
    return [selectionColumn, ...columns.slice(0, insertAt), inputColumn, ...columns.slice(insertAt)];
  }, [columns, confirming, onConfirmMappings, scopeKey, selectedSkus, toggleSku, updateScopeDraft]);

  const beginConfirm = () => {
    if (!onConfirmMappings || selectedMappings.length === 0) return;
    setConfirmTarget({ projectId, scope: { ...scope }, mappings: selectedMappings });
    setConfirmOpen(true);
  };

  const confirmMappings = async () => {
    const target = confirmTarget;
    if (!target || !onConfirmMappings || confirmGuard.current) return;
    if (target.projectId !== projectId || !sameScope(target.scope, scope)) {
      toast.error("项目或 ERP 范围已变化，未发送确认；请重新选择。输入仍保留。");
      setConfirmOpen(false);
      return;
    }
    confirmGuard.current = true;
    setConfirming(true);
    try {
      const readback = await onConfirmMappings({ scope: target.scope, mappings: target.mappings });
      if (!sameScope(readback.scope, target.scope)) throw new Error("回读范围与本批 ERP 范围不同，未显示已确认；输入仍保留。");
      if (target.projectId !== projectId || !sameScope(target.scope, scope)) {
        toast.info("本批已按原项目与范围同步回读；当前页面已切换范围，旧范围输入仍保留。");
        setConfirmOpen(false);
        return;
      }
      const confirmed = target.mappings.filter((mapping) => {
        const row = readback.rows.find((item) => item.sku === mapping.website_sku);
        return row?.mapping_confirmation?.status === "confirmed"
          && row.erp_sku === mapping.erp_sku
          && (row.match === "matched" || row.match === "shared");
      });
      const confirmedSkus = new Set(confirmed.map((mapping) => mapping.website_sku));
      const noLongerUnmatched = new Set(target.mappings.flatMap((mapping) => {
        const row = readback.rows.find((item) => item.sku === mapping.website_sku);
        return row?.mapping_confirmation?.status === "needs_review" && row.mapping_confirmation.reason === "not_unmatched"
          ? [mapping.website_sku]
          : [];
      }));
      const settledSkus = new Set([...confirmedSkus, ...noLongerUnmatched]);
      const targetKey = scopeKeyFor(target.projectId, target.scope);
      setDraftsByScope((current) => {
        const previous = current[targetKey] ?? emptyErpScopeDraft;
        return {
          ...current,
          [targetKey]: {
            selectedSkus: previous.selectedSkus.filter((sku) => !settledSkus.has(sku)),
            erpSkuDrafts: Object.fromEntries(Object.entries(previous.erpSkuDrafts).filter(([sku]) => !settledSkus.has(sku))),
          },
        };
      });
      const needsReviewCount = target.mappings.length - confirmed.length;
      if (needsReviewCount === 0) toast.success(`已确认 ${confirmed.length} 条 ERP 映射。`);
      else if (confirmed.length > 0) toast.info(`已确认 ${confirmed.length} 条；${needsReviewCount} 条仍需核对，输入已保留。`);
      else toast.error("本批未确认成功，输入已保留供修正。");
      setConfirmOpen(false);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "ERP 映射同步或回读失败，输入已保留。");
      setConfirmOpen(false);
    } finally {
      confirmGuard.current = false;
      setConfirming(false);
    }
  };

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
      setDraftsByScope((current) => {
        const next = { ...current };
        delete next[scopeKey];
        return next;
      });
      setConfirmTarget(null);
    }
  };

  const hasUnsubmittedMappings = selectedSkus.some((sku) => rows.some((row) => row.sku === sku && row.match === "unmatched"));
  return <Drawer
    open={open}
    onOpenChange={close}
    title="ERP 销量与库存"
    width="wide"
    hasUnsavedChanges={hasUnsubmittedMappings}
    unsavedTitle="放弃未同步的 ERP SKU？"
    unsavedDescription="当前批次尚未同步。继续编辑可保留输入；放弃修改会清除本批选择与输入。"
  >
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
        columns={columnsWithConfirmation}
        query={query}
        onQueryChange={setQuery}
        getRowId={getRowId}
        height="fill"
        rowHeight={52}
        showColumnSettings={false}
        toolbar={<TableToolbar
          left={<SearchInput value={search} onSearch={(value) => { setSearch(value); setQuery((current) => ({ ...current, page: 1 })); }} label="搜索网站 SKU" placeholder="输入网站 SKU" />}
          right={<>
            {onConfirmMappings && <Button disabled={confirming || selectedMappings.length === 0} onClick={beginConfirm}>确认并同步（{selectedMappings.length} 条）</Button>}
            <FilterCheckbox label="仅显示需核对" checked={reviewOnly} onCheckedChange={(checked) => { setReviewOnly(checked); setQuery((current) => ({ ...current, page: 1 })); }} />
          </>}
        />}
        emptyTitle={filteredRows.length === 0 ? "没有匹配的 ERP 结果" : "暂无 ERP 结果"}
        emptyDescription="修改网站 SKU 搜索条件或关闭“仅显示需核对”后重试。"
      />
    </DrawerState>
    <ConfirmDialog
      open={confirmOpen}
      onOpenChange={(nextOpen) => { setConfirmOpen(nextOpen); if (!nextOpen) setConfirmTarget(null); }}
      title="确认并同步 ERP 映射"
      description={confirmTarget
        ? `项目：${confirmTarget.projectId}\n范围：${confirmTarget.scope.brand} / ${confirmTarget.scope.shop} / ${confirmTarget.scope.country}\n${confirmTarget.mappings.map((mapping) => `${mapping.website_sku} → ${mapping.erp_sku}`).join("\n")}\n\n同步时会用当前范围的最新 ERP links、sales、stock 核对每项输入；不匹配或证据冲突的行会保留待核对。`
        : "确认后会在当前 ERP 范围内同步并回读本批映射。"}
      confirmLabel="确认并同步"
      cancelLabel="暂不确认"
      tone="primary"
      onConfirm={confirmMappings}
    />
  </Drawer>;
}
