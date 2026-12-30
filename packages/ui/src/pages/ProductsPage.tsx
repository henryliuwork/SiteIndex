import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Download, ExternalLink, FileText, Image as ImageIcon, MoreHorizontal, Plus, RefreshCw, Settings2, Tag, Trash2, TrendingUp, X } from "lucide-react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { EXIT, type ErpConfirmedMappingBatch, type ErpScope, type ErpSnapshot, type ErpStatus, type HistoryRange, type InventorySkuTimeline, type InventorySummary, type InventoryTimelineRange, type InventoryTimelineSegment, type ListQuery, type ProductFilters, type ProductFull, type ProductVariantStock, type SkuRecord, type SkuStockFilters, type SkuStockView, type StockStatus, type TagStat } from "@siteindex/shared";
import { api, apiErrorMessage, isMockApi } from "../api";
import { projectQueryKeys } from "../project-queries";
import { sortRows } from "../components/utils";
import { ApiErrorNotice, Button, Chip, ConfirmDialog, CopyableCell, DataTable, Drawer, DrawerKeyValueList, DrawerList, DrawerMetricGrid, DrawerSection, DrawerState, FilterBar, FilterCheckbox, FilterField, FilterGroup, FilterPopover, formatDateTime, Input, InputWithAction, Notice, PageFrame, ProjectHeader, ProjectTabPanel, SearchInput, Segmented, Select, SummaryLine, TableToolbar, useToast, stockTone, erpSnapshotQueryKey } from "../components";
import { resolveParentSkuPreference, writeParentSkuPreference } from "./parent-sku-preference";
import { formatInventoryDetailDuration, formatInventoryTableDuration, InventoryAsOfDateProvider, InventoryHistoryCell, InventoryRateCell } from "./inventory/table-cells";
import { hasFeedlessProductCollection } from "./project-settings-config/product-source";
import { requestInventorySummary, stockNames } from "./products/inventory-widgets";
import { isSkuGroupingActive } from "./project-settings-config/sku-grouping-preview";
import { SkuGroupingRuleDrawer } from "./products/sku-grouping-drawer";
import { InventoryTrendDrawer } from "./products/trend-drawer";
import { formatInStockVariants, formatPriceRange, formatProductPrice, isPositivePrice, productStockStatus, matchesFilteredStockRows, matchesProductManagementSearch, mergeProductAndStockRows, productManagementSortValue, resolveRowStockStatus, type ProductManagementRow } from "./products/merged-rows";
import { ProductScenarioSection } from "./products/drawer/scenario-sections";
import { ErpResultsDrawer, erpResultColumns } from "./products/erp-results-drawer";
import { buildStockReportInstruction, projectTaskIdentity } from "./task-instructions";

const stockOptions = [
  { value: "all", label: "全部" }, { value: "in_stock", label: "有货" }, { value: "out_of_stock", label: "缺货" },
  { value: "preorder", label: "预售" }, { value: "today", label: "今日有变化" },
] as const;
const priceOptions = [
  { value: "none", label: "全部价格" }, { value: "30", label: "近 30 天" }, { value: "60", label: "近 60 天" },
  { value: "90", label: "近 90 天" }, { value: "all", label: "有历史变动" },
] as const;
const familyRoleOptions = [
  { value: "all", label: "全部分组" }, { value: "parent", label: "聚合父商品" },
  { value: "child", label: "已归组子 SKU" }, { value: "single", label: "未归组单品" },
] as const;
const sourceOptions = [
  { value: "all", label: "全部来源" }, { value: "feed", label: "Feed" }, { value: "page", label: "页面发现" },
] as const;
type ProductManagementFilters = ProductFilters & Pick<SkuStockFilters, "status" | "watched_only" | "price_changed_within">;
type ProductManagementQuery = ListQuery<ProductManagementFilters>;
type DrawerSegment = "overview" | "variants" | "history";
type DrawerVariant = { sku: string; title: string; stock: SkuStockView | null; record: SkuRecord | null; variant: ProductVariantStock | null };
type SummaryMetric = NonNullable<SkuStockFilters["summary_metric"]>;
const summaryMetrics: readonly SummaryMetric[] = ["in_stock", "changed", "out_of_stock_7d", "fluctuating_30d"];

function parseSummaryMetric(value: string | null): SummaryMetric | null {
  return summaryMetrics.find((metric) => metric === value) ?? null;
}

function erpSnapshotMatchesCurrentScope(snapshot: ErpSnapshot | null | undefined, status: ErpStatus | undefined): snapshot is ErpSnapshot {
  return Boolean(snapshot && status?.connected && status.scope
    && snapshot.scope.brand === status.scope.brand
    && snapshot.scope.shop === status.scope.shop
    && snapshot.scope.country === status.scope.country);
}

function sameErpScope(left: ErpScope | undefined, right: ErpScope): boolean {
  return Boolean(left && left.brand === right.brand && left.shop === right.shop && left.country === right.country);
}

function initialQuery(): ProductManagementQuery { return { page: 1, pageSize: 50, filters: { parent_only: true } }; }

function productColumns(onOpen: (row: ProductManagementRow) => void, onOpenUrl: (url: string) => void, feedless: boolean): ColumnDef<ProductManagementRow, unknown>[] {
  return [
    { id: "sku", accessorFn: (row) => row.sku, header: "SKU", meta: { width: 196, grow: 0, minWidth: 160, sticky: "left", align: "start", text: "single" }, enableHiding: false, cell: ({ row }) =>
      row.original.sku ? <CopyableCell value={row.original.sku} label="复制 SKU" toastMessage="已复制 SKU"><code className={`si-product-sku${row.original.kind === "child" ? " is-child" : ""}`}>{row.original.sku}</code></CopyableCell> : "—", enableSorting: true },
    { id: "product", accessorFn: (row) => row.product.title, header: "产品名称", meta: { width: 244, grow: 2, minWidth: 204, sticky: "left", align: "start", text: "single" }, enableHiding: false, cell: ({ row }) => {
      const product = row.original.product;
      return <span className="si-product-main-cell">
        <ProductThumbnail src={product.manual_image_url ?? product.feed_image_url ?? product.image_url} />
        <span className="si-product-main-copy"><strong title={product.title}>{product.title}</strong></span>
        {row.original.kind === "child" && product.parent_sku && <Chip className="si-product-family">
          <span title={product.parent_sku}>父 {product.parent_sku}</span>
        </Chip>}
      </span>;
    }, enableSorting: true },
    { id: "stock_status", accessorFn: (row) => resolveRowStockStatus(row), header: "库存状态", meta: { cellTitle: false, width: 108, grow: 0, minWidth: 100, align: "start", text: "single" }, cell: ({ row }) => {
      const status = resolveRowStockStatus(row.original);
      if (status === "removed") return <Chip tone="neutral">已下架</Chip>;
      return <Chip tone={stockTone[status]}>{stockNames[status]}</Chip>;
    }, enableSorting: true },
    { id: "source", accessorFn: (row) => row.product.source ?? "feed", header: "来源", meta: { cellTitle: false, width: 104, grow: 0, minWidth: 96, align: "start", text: "single", help: feedless ? "无 Feed 自动采集已启用。首次及每日同步从站点页面发现商品。" : "Feed 表示商品 Feed 同步；页面发现表示从站点页面采集。" }, cell: ({ row }) => row.original.product.source === "page" ? "页面发现" : "Feed", enableSorting: false },
    { id: "days_in_status", accessorFn: (row) => row.stock?.days_in_status ?? null, header: "持续", meta: { defaultHidden: true, width: 120, grow: 0, minWidth: 112, align: "end", text: "single", help: "子 SKU 当前库存状态自最近一次状态变化起持续的天数；父 SKU 暂不展示。" }, cell: ({ row }) => <span className="si-mono">{row.original.stock ? formatInventoryTableDuration(row.original.stock) : "—"}</span>, enableSorting: true },
    { id: "online_rate_30d", accessorFn: (row) => row.stock?.online_rate_30d ?? null, header: "30 天在线率", meta: { cellTitle: false, width: 176, grow: 0, minWidth: 168, align: "end", text: "single", help: "近 30 天有记录的日期中，有货日期所占比例；无记录时不计算。" }, cell: ({ row }) => <InventoryRateCell value={row.original.stock?.online_rate_30d} />, enableSorting: true },
    { id: "history_30d", accessorFn: (row) => row.stock?.history_30d ?? "", header: "近 30 天趋势", meta: { cellTitle: false, defaultHidden: true, width: 202, grow: 0, minWidth: 202, align: "start", text: "single", help: "最近 30 个日历日每格一天，颜色表示库存状态；缺少记录的日期留空。" }, cell: ({ row }) => row.original.stock ? <InventoryHistoryCell row={row.original.stock} /> : "—", enableSorting: false },
    { id: "in_stock_variants", accessorFn: (row) => row.product.in_stock_variants, header: "有货变体", meta: { width: 104, grow: 0, minWidth: 96, align: "end", text: "single" }, cell: ({ row }) => <span className="si-mono">{formatInStockVariants(row.original)}</span>, enableSorting: true },
    { id: "price", accessorFn: (row) => productManagementSortValue(row, "price"), header: "价格", meta: { width: 112, grow: 0, minWidth: 96, align: "end", text: "single" }, cell: ({ row }) => <span className="si-mono">{formatProductPrice(row.original)}</span>, enableSorting: true },
    { id: "category", accessorFn: (row) => row.stock?.category ?? row.product.category, header: "分类", meta: { defaultHidden: true, width: 142, grow: 1, minWidth: 120, align: "start", text: "single" }, cell: ({ row }) => <code className="si-mono">{(row.original.stock?.category ?? row.original.product.category) || "—"}</code>, enableSorting: true },
    { id: "last_change", accessorFn: (row) => row.stock?.last_change_at ?? null, header: "最近变化", meta: { defaultHidden: true, width: 158, grow: 1, minWidth: 140, align: "start", text: "clamp2", help: "最近一次已记录的变化事件及日期；父 SKU 只显示库存状态变化。" }, cell: ({ row }) => row.original.stock?.last_change ? <span className="si-products-last-change"><strong>{row.original.stock.last_change_at ?? "近期"}</strong><small>{row.original.stock.last_change}</small></span> : <span className="si-muted">—</span>, enableSorting: true },
    { id: "rating", accessorFn: (row) => row.product.rating ?? null, header: "评分 / 评价数", meta: { defaultHidden: true, width: 176, grow: 0, minWidth: 168, align: "end", text: "single", help: "来自站点商品详情页的评分与评价数；未抓取到时显示“—”。" }, cell: ({ row }) => <span className="si-mono">{row.original.product.rating == null && row.original.product.review_count == null ? "—" : `${row.original.product.rating == null ? "—" : row.original.product.rating.toFixed(1)} · ${row.original.product.review_count ?? "—"}`}</span>, enableSorting: true },
    { id: "link", accessorFn: (row) => row.product.url, header: "链接", meta: { cellTitle: false, defaultHidden: true, width: 68, grow: 0, minWidth: 68, align: "center", text: "single" }, cell: ({ row }) => <Button size="small" variant="quiet" icon={<ExternalLink size={13} />} aria-label={`打开 ${row.original.product.title} 商品页`} title={`打开 ${row.original.product.title} 商品页`} onClick={(event) => { event.stopPropagation(); onOpenUrl(row.original.product.url); }} />, enableSorting: false },
    { id: "actions", header: "操作", meta: { cellTitle: false, width: 64, grow: 0, minWidth: 64, sticky: "right", align: "center", text: "single" }, enableHiding: false, cell: ({ row }) => <Button size="small" variant="quiet" icon={<MoreHorizontal size={15} />} aria-label={`查看 ${row.original.sku ?? row.original.product.title} 详情`} onClick={(event) => { event.stopPropagation(); onOpen(row.original); }} />, enableSorting: false },
  ];
}

export const ProductThumbnail = memo(function ProductThumbnail({ src }: { src: string | null }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  return src && !failed ? <img src={src} alt="" width={36} height={36} decoding="async" loading="lazy" onError={() => setFailed(true)} /> : <span className="si-product-thumb-placeholder" role="img" aria-label="暂无商品图片" />;
});

function ProductPreview({ src, alt }: { src: string | null; alt: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  return <div className="si-product-detail-image">{src && !failed ? <img src={src} alt={alt} onError={() => setFailed(true)} /> : <ImageIcon size={32} aria-label="暂无商品图片" />}</div>;
}

function removedSkuReason(sku: SkuRecord): string | null {
  if (sku.status !== "removed") return null;
  if (sku.removed_reason === "feed_absent_404") return "商品页不存在（404/410）";
  if (sku.removed_reason === "feed_absent_aged") return "连续多次未见于 Feed";
  return "已从商品 Feed 移除";
}

function buildDrawerVariants(detail: ProductFull, allStockRows: readonly SkuStockView[]): DrawerVariant[] {
  const stockBySku = new Map(allStockRows.map((row) => [row.sku, row]));
  const records = new Map(detail.skus.map((row) => [row.sku, row]));
  const variants = detail.variants ?? [];
  const rows: DrawerVariant[] = variants.map((variant) => ({
    sku: variant.sku,
    title: variant.title || records.get(variant.sku)?.variant_title || "默认变体",
    stock: stockBySku.get(variant.sku) ?? null,
    record: records.get(variant.sku) ?? null,
    variant,
  }));
  const seen = new Set(rows.map((row) => row.sku));
  for (const record of detail.skus) {
    if (seen.has(record.sku)) continue;
    rows.push({ sku: record.sku, title: record.variant_title || "默认变体", stock: stockBySku.get(record.sku) ?? null, record, variant: null });
  }
  return rows.sort((left, right) => left.sku.localeCompare(right.sku));
}

function drawerVariantColumns(): ColumnDef<DrawerVariant, unknown>[] {
  return [
    { id: "sku", accessorKey: "sku", header: "SKU", meta: { width: 168, grow: 0, minWidth: 144, sticky: "left", text: "single" }, enableHiding: false, cell: ({ row }) => <span className="si-product-variant-sku">{row.original.sku}</span>, enableSorting: true },
    { id: "title", accessorKey: "title", header: "变体", meta: { width: 156, grow: 1, minWidth: 124, text: "clamp2" }, cell: ({ row }) => <span>{row.original.title}{removedSkuReason(row.original.record ?? ({ status: "active" } as SkuRecord)) && <small className="si-product-sku-reason">{removedSkuReason(row.original.record!)}</small>}</span>, enableSorting: true },
    { id: "stock_status", accessorFn: (row) => row.stock?.stock_status ?? row.variant?.stock_status ?? null, header: "库存", meta: { cellTitle: false, width: 78, grow: 0, minWidth: 74, text: "single" }, cell: ({ row }) => {
      const rawStatus = row.original.stock?.stock_status ?? row.original.variant?.stock_status;
      if (row.original.record?.status === "removed") return <Chip tone="neutral">已下架</Chip>;
      const status = rawStatus ? productStockStatus(rawStatus) : null;
      return status ? <Chip tone={stockTone[status]}>{stockNames[status]}</Chip> : <span className="si-muted">—</span>;
    } },
    { id: "days_in_status", accessorFn: (row) => row.stock?.days_in_status ?? row.variant?.days_in_status ?? null, header: "持续", meta: { width: 78, grow: 0, minWidth: 72, align: "end", text: "single" }, cell: ({ row }) => row.original.stock ? formatInventoryDetailDuration(row.original.stock) : row.original.variant ? `${row.original.variant.days_in_status} 天` : "—" },
    { id: "online_rate_30d", accessorFn: (row) => row.stock?.online_rate_30d ?? row.variant?.online_rate_30d ?? null, header: "30 天在线率", meta: { cellTitle: false, width: 148, grow: 0, minWidth: 144, align: "end", text: "single" }, cell: ({ row }) => <InventoryRateCell value={row.original.stock?.online_rate_30d ?? row.original.variant?.online_rate_30d} /> },
    { id: "history_30d", accessorFn: (row) => row.stock?.history_30d ?? row.variant?.history_30d ?? "", header: "近 30 天", meta: { cellTitle: false, width: 196, grow: 0, minWidth: 192, text: "single" }, cell: ({ row }) => row.original.stock ? <InventoryHistoryCell row={row.original.stock} /> : row.original.variant ? <InventoryHistoryCell row={row.original.variant} /> : <span className="si-muted">—</span>, enableSorting: false },
  ];
}

function ProductVariantInventory({ variants }: { variants: DrawerVariant[] }) {
  const [query, setQuery] = useState<ListQuery>({ page: 1, pageSize: 0, filters: {} });
  const columns = useMemo(drawerVariantColumns, []);
  const sortedVariants = useMemo(() => sortRows(variants, query.sort, (row, field) => {
    switch (field) {
      case "sku": return row.sku;
      case "title": return row.title;
      case "stock_status": return row.stock?.stock_status ?? row.variant?.stock_status ?? null;
      case "days_in_status": return row.stock?.days_in_status ?? row.variant?.days_in_status ?? null;
      case "online_rate_30d": return row.stock?.online_rate_30d ?? row.variant?.online_rate_30d ?? null;
      case "history_30d": return row.stock?.history_30d ?? row.variant?.history_30d ?? "";
      default: return undefined;
    }
  }), [query.sort, variants]);
  return <DataTable tableId="products.variant-stock" rows={sortedVariants} total={variants.length} columns={columns} query={query} onQueryChange={setQuery} getRowId={(row) => row.sku} height={380} rowHeight={52} showColumnSettings={false} showPagination={false} emptyTitle="暂无变体库存数据" emptyDescription="暂无该产品的变体库存。" />;
}

function ProductOverview({ detail, row, drawerVariants, tags, isSaving, onAddTag, onCreateAndAddTag, onRemoveTag, onOpenUrl }: {
  detail: ProductFull;
  drawerVariants: DrawerVariant[];
  row: ProductManagementRow;
  tags: string[];
  isSaving: boolean;
  onAddTag: (tag: string) => void;
  onCreateAndAddTag: (tag: string) => void;
  onRemoveTag: (tag: string) => void;
  onOpenUrl: (url: string) => void;
}) {
  const [existingTag, setExistingTag] = useState("");
  const [newTag, setNewTag] = useState("");
  const product = detail.product;
  const title = row.kind === "parent" ? row.product.title || product.title : product.title;
  const image = product.manual_image_url ?? product.feed_image_url ?? product.image_url ?? detail.details?.gallery[0] ?? null;
  const schemas = detail.seo?.schema_types ?? [];
  const resolvedStatus = resolveRowStockStatus(row);
  return <div className="si-product-detail">
    <div className="si-product-overview-hero">
      <ProductPreview src={image} alt={title} />
      <div className="si-product-overview-head">
        <div className="si-product-detail-title">
          <span className="si-product-overview-category">{product.category || "未分类"}</span>
          <Button size="small" variant="quiet" icon={<ExternalLink size={12} />} onClick={() => onOpenUrl(product.url)}>打开商品页</Button>
        </div>
        <strong className="si-product-hero-title">{title}</strong>
        <p className="si-product-detail-handle">
          <span>SKU {row.sku ?? product.handle}</span>
          <span>Handle {product.handle}</span>
          <span>变体 {row.kind === "parent" ? (row.product.variant_count ?? drawerVariants.length) : (product.variant_count ?? "—")}</span>
        </p>
      </div>
    </div>

    <DrawerMetricGrid
      columns={4}
      items={[
        { label: "价格", value: formatProductPrice(row) },
        {
          label: "库存状态",
          value: resolvedStatus === "removed"
            ? <Chip tone="neutral">已下架</Chip>
            : <Chip tone={stockTone[resolvedStatus]}>{stockNames[resolvedStatus]}</Chip>,
        },
        { label: "有货变体", value: formatInStockVariants(row) },
        {
          label: "评分 / 评价",
          value: product.rating == null ? "—" : `${product.rating.toFixed(1)}${product.review_count == null ? "" : ` (${product.review_count})`}`,
          hint: row.stock?.last_change_at ? `最近变更 ${row.stock.last_change_at}` : undefined,
        },
      ]}
    />

    {detail.details?.short_description && (
      <DrawerSection title="商品简介">
        <p className="si-product-overview-desc">{detail.details.short_description}</p>
      </DrawerSection>
    )}

    <DrawerSection title="标签">
      <div className="si-product-detail-tags">
        {product.tags.length
          ? product.tags.map((tag) => (
            <span className="si-product-tag" key={tag}>
              {tag}
              <button type="button" aria-label={`移除标签 ${tag}`} disabled={isSaving} onClick={() => onRemoveTag(tag)}>
                <X size={12} />
              </button>
            </span>
          ))
          : <span className="si-muted">暂无标签</span>}
      </div>
      <div className="si-product-tag-editors-row">
        <InputWithAction className="si-product-tag-editor" action={<Button disabled={!existingTag || isSaving} onClick={() => { onAddTag(existingTag); setExistingTag(""); }}><Plus size={13} />添加</Button>}>
          <Select ariaLabel="从已有标签中添加" value={existingTag} placeholder="选择已有标签" options={tags.filter((tag) => !product.tags.includes(tag)).map((tag) => ({ value: tag, label: tag }))} onValueChange={setExistingTag} />
        </InputWithAction>
        <InputWithAction className="si-product-tag-editor" action={<Button disabled={!newTag.trim() || isSaving} onClick={() => { onCreateAndAddTag(newTag.trim()); setNewTag(""); }}><Plus size={13} />新建</Button>}>
          <Input aria-label="新建并添加标签" value={newTag} onChange={(event) => setNewTag(event.target.value)} placeholder="新建标签" />
        </InputWithAction>
      </div>
    </DrawerSection>

    <DrawerSection title="SEO 与 Google 收录">
      {detail.seo ? (
        <DrawerKeyValueList
          items={[
            { label: "Title", value: detail.seo.title || "—" },
            { label: "Robots", value: detail.seo.robots_meta || "默认可索引" },
            {
              label: "Schema",
              value: (
                <div className="si-product-schema-list">
                  {schemas.length
                    ? schemas.map((schema) => <span className="si-product-schema-pill" key={schema}>{schema}</span>)
                    : <span className="si-muted">未检测到 Schema</span>}
                </div>
              ),
            },
            {
              label: "Google 收录",
              value: detail.seo.google_indexed === true
                ? <Chip tone="ok">已收录</Chip>
                : detail.seo.google_indexed === false
                  ? <Chip tone="danger">未收录</Chip>
                  : "未检查",
            },
          ]}
        />
      ) : <p className="si-muted">暂无 SEO 页面数据。</p>}
    </DrawerSection>
  </div>;
}

const timelineRangeOptions: { value: string; label: string }[] = [
  { value: "30", label: "30天" },
  { value: "60", label: "60天" },
  { value: "90", label: "90天" },
  { value: "180", label: "180天" },
  { value: "365", label: "1年" },
  { value: "all", label: "全部" },
];

const timelineStatusLabels: Record<InventoryTimelineSegment["code"], string> = {
  i: "有货",
  o: "缺货",
  p: "预售",
  u: "未知",
  ".": "无记录",
};

const timelineCodeClasses: Record<InventoryTimelineSegment["code"], string> = {
  i: "in_stock",
  o: "out_of_stock",
  p: "preorder",
  u: "unknown",
  ".": "absent",
};

function parseTimelineRange(value: string): InventoryTimelineRange {
  if (value === "all") return "all";
  const num = Number(value);
  return num === 60 || num === 90 || num === 180 || num === 365 ? num : 30;
}

function segmentTotalDays(segment: InventoryTimelineSegment): number {
  return segment.in_stock_days + segment.out_of_stock_days + segment.preorder_days + segment.unknown_days + segment.no_data_days;
}

function formatSegmentTooltip(segment: InventoryTimelineSegment): string {
  const days = segmentTotalDays(segment);
  const period = segment.start_date === segment.end_date
    ? segment.start_date
    : `${segment.start_date} ~ ${segment.end_date}（${days}天）`;
  const status = timelineStatusLabels[segment.code];
  const counts = days > 1
    ? ` · 有货 ${segment.in_stock_days} 天 / 缺货 ${segment.out_of_stock_days} 天`
    : "";
  const events = segment.events?.length
    ? ` · ${segment.events.join("；")}`
    : "";
  return `${period} · ${status}${counts}${events}`;
}

function formatParentPriceSummary(variants: readonly DrawerVariant[], fallbackRow: ProductManagementRow): string {
  const prices = variants
    .map((item) => item.stock?.price ?? item.record?.price ?? item.variant?.price)
    .filter(isPositivePrice);
  if (prices.length > 0) {
    const min = Math.min(...prices);
    const max = Math.max(...prices);
    return formatPriceRange(min, max);
  }
  return formatProductPrice(fallbackRow);
}

function InventoryTimelineBar({ timeline }: { timeline: InventorySkuTimeline }) {
  const [hoveredSegment, setHoveredSegment] = useState<InventoryTimelineSegment | null>(null);
  return <div className="si-inventory-timeline">
    <div
      className="si-inventory-timeline-bar"
      role="list"
      aria-label="库存状态时间线"
      style={{ gridTemplateColumns: `repeat(${timeline.segments.length}, minmax(0, 1fr))` }}
      onMouseLeave={() => setHoveredSegment(null)}
    >
      {timeline.segments.map((segment) => {
        const tip = formatSegmentTooltip(segment);
        const active = hoveredSegment?.start_date === segment.start_date && hoveredSegment?.end_date === segment.end_date;
        return <button
          key={`${segment.start_date}-${segment.end_date}`}
          type="button"
          role="listitem"
          className={`si-timeline-cell is-${timelineCodeClasses[segment.code]}${active ? " is-active" : ""}`}
          title={tip}
          aria-label={tip}
          onMouseEnter={() => setHoveredSegment(segment)}
          onFocus={() => setHoveredSegment(segment)}
          onBlur={() => setHoveredSegment((current) => current?.start_date === segment.start_date ? null : current)}
        />;
      })}
    </div>
    <div className="si-inventory-timeline-footer">
      <div className="si-inventory-timeline-readout" aria-live="polite">
        {hoveredSegment
          ? formatSegmentTooltip(hoveredSegment)
          : `${timeline.start_date} ~ ${timeline.end_date} · 悬停状态条查看每日库存状态`}
      </div>
      <div className="si-inventory-timeline-legend" aria-hidden="true">
        <span><i className="is-in_stock" />有货</span>
        <span><i className="is-out_of_stock" />缺货</span>
        <span><i className="is-preorder" />预售</span>
        <span><i className="is-absent" />无记录</span>
      </div>
    </div>
  </div>;
}

function HistoryContent({ projectId, row, variants, selectedSku, onSelectedSkuChange, defaultRange = 30, asOfDate, loading, error, onRetry }: {
  projectId: string;
  row: ProductManagementRow;
  variants: DrawerVariant[];
  selectedSku: string;
  onSelectedSkuChange: (sku: string) => void;
  defaultRange?: HistoryRange;
  asOfDate?: string | null;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
}) {
  const [timelineRange, setTimelineRange] = useState<InventoryTimelineRange>(() =>
    defaultRange === "all" ? "all" : defaultRange === 60 || defaultRange === 90 ? defaultRange : 30,
  );
  useEffect(() => {
    setTimelineRange(defaultRange === "all" ? "all" : defaultRange === 60 || defaultRange === 90 ? defaultRange : 30);
  }, [defaultRange, row.id]);
  const hasTimelineApi = typeof api.inventory.skuTimeline === "function";
  const timelineQuery = useQuery({
    queryKey: ["inventory", "skuTimeline", projectId, row.sku, timelineRange],
    queryFn: () => api.inventory.skuTimeline!(projectId, row.sku!, timelineRange),
    enabled: Boolean(row.sku && hasTimelineApi),
  });
  const timeline = timelineQuery.data;
  const selectedVariant = variants.find((item) => item.sku === selectedSku);
  const priceHistory = selectedVariant?.stock?.price_history;
  const visiblePrices = useMemo(() => {
    const pricePoints = priceHistory ?? [];
    const latestPriceDate = pricePoints.at(-1)?.date;
    const cutoff = timelineRange === "all" || !latestPriceDate ? null : Date.parse(latestPriceDate) - Number(timelineRange) * 86_400_000;
    return pricePoints.filter((point) => isPositivePrice(point.price) && (cutoff === null || Date.parse(point.date) >= cutoff))
      .map((point) => ({ date: point.date.slice(5), price: point.price }));
  }, [priceHistory, timelineRange]);
  const inStockChildren = variants.filter((item) => (item.stock?.stock_status ?? item.variant?.stock_status) === "in_stock").length;
  const outStockChildren = variants.filter((item) => productStockStatus(item.stock?.stock_status ?? item.variant?.stock_status ?? "unknown") === "out_of_stock").length;
  const inStockDays = timeline?.segments.reduce((sum, seg) => sum + seg.in_stock_days, 0) ?? 0;
  const outStockDays = timeline?.segments.reduce((sum, seg) => sum + seg.out_of_stock_days, 0) ?? 0;
  const effectiveOnlineRate = timeline?.online_rate ?? row.stock?.online_rate_30d ?? null;
  const resolvedParentStatus = resolveRowStockStatus(row);
  const parentPriceText = formatParentPriceSummary(variants, row);
  const currentPrice = selectedVariant
    ? selectedVariant.stock?.price ?? selectedVariant.record?.price ?? selectedVariant.variant?.price
    : row.stock?.price ?? row.product.price_min;
  const priceValues = visiblePrices.map((point) => point.price);
  const minPrice = priceValues.length > 0 ? Math.min(...priceValues) : currentPrice;
  const maxPrice = priceValues.length > 0 ? Math.max(...priceValues) : currentPrice;
  const priceChangesCount = visiblePrices.reduce((count, point, index) => (index > 0 && point.price !== visiblePrices[index - 1]!.price ? count + 1 : count), 0);

  return <div className="si-product-history">
    <div className="si-timeline-controls si-timeline-controls-top">
      <span className="si-timeline-controls-label">时间维度</span>
      <Segmented value={String(timelineRange)} options={timelineRangeOptions} onChange={(value) => setTimelineRange(parseTimelineRange(value))} ariaLabel="库存状态时间范围" />
    </div>

    <DrawerSection
      title={`库存监控 · ${row.sku ?? "产品"}`}
      meta={variants.length > 1 ? `子 SKU：${inStockChildren} 有货 / ${outStockChildren} 缺货（共 ${variants.length} 个）` : undefined}
    >
      {row.stock ? <>
        <DrawerMetricGrid
          columns={4}
          items={[
            {
              label: variants.length > 1 ? "价格区间" : "当前价格",
              value: parentPriceText,
              hint: variants.length > 1 ? `${variants.length} 个子 SKU` : undefined,
            },
            {
              label: "当前库存状态",
              value: resolvedParentStatus === "removed"
                ? "已下架"
                : stockNames[resolvedParentStatus],
              tone: resolvedParentStatus === "in_stock" ? "ok" : resolvedParentStatus === "out_of_stock" ? "danger" : "default",
              hint: variants.length > 1 ? `${inStockChildren}/${variants.length} 子 SKU 有货` : formatInventoryDetailDuration(row.stock),
            },
            {
              label: "时间范围在线率",
              value: effectiveOnlineRate == null ? "—" : `${Math.round(effectiveOnlineRate * 100)}%`,
              tone: effectiveOnlineRate == null ? "default" : effectiveOnlineRate >= 0.85 ? "ok" : effectiveOnlineRate < 0.5 ? "danger" : "warn",
              hint: row.stock.online_rate_7d != null ? `7天 ${Math.round(row.stock.online_rate_7d * 100)}%` : undefined,
            },
            {
              label: "有货 / 缺货",
              value: timeline && timeline.segments.length > 0 ? `${inStockDays} / ${outStockDays} 天` : "—",
              hint: `30天变化 ${row.stock.changes_30d} 次`,
            },
          ]}
        />
        {hasTimelineApi && row.sku ? (
          timelineQuery.isLoading ? <p className="si-muted" role="status">正在加载库存时间线…</p>
            : timelineQuery.isError ? <ApiErrorNotice label="库存时间线加载失败。" error={timelineQuery.error} onRetry={() => void timelineQuery.refetch()} />
              : timeline && timeline.segments.length > 0 ? <InventoryTimelineBar key={row.id + ":" + timelineRange} timeline={timeline} /> : <InventoryHistoryCell row={row.stock} asOfDate={asOfDate} />
        ) : <InventoryHistoryCell row={row.stock} asOfDate={asOfDate} />}
      </> : <p className="si-muted">暂无该 SKU 的库存历史。</p>}
    </DrawerSection>

    <DrawerSection
      title="价格监控"
      meta={variants.length > 1 ? "点击下方子 SKU 切换价格曲线" : "按所选子 SKU 展示真实价格"}
      actions={variants.length > 0 ? <Select ariaLabel="价格历史 SKU" value={selectedSku} options={variants.map((item) => ({ value: item.sku, label: item.sku }))} onValueChange={onSelectedSkuChange} /> : undefined}
    >
      {variants.length > 1 && (
        <div className="si-child-sku-strip" role="list" aria-label="子 SKU 价格与库存">
          {variants.map((item) => {
            const status = productStockStatus(item.stock?.stock_status ?? item.variant?.stock_status ?? "unknown");
            const itemPrice = item.stock?.price ?? item.record?.price ?? item.variant?.price;
            const active = item.sku === selectedSku;
            return (
              <button
                key={item.sku}
                type="button"
                role="listitem"
                className={`si-child-sku-pill${active ? " is-active" : ""}`}
                aria-pressed={active}
                onClick={() => onSelectedSkuChange(item.sku)}
              >
                <span className="si-child-sku-code">{item.sku}</span>
                <span className="si-child-sku-price">{formatPriceRange(itemPrice)}</span>
                {item.record?.status === "removed" ? <Chip tone="neutral">已下架</Chip> : <Chip tone={stockTone[status]}>{stockNames[status]}</Chip>}
              </button>
            );
          })}
        </div>
      )}
      <DrawerMetricGrid
        columns={4}
        items={[
          { label: "当前价格", value: formatPriceRange(currentPrice) },
          { label: "区间最低", value: formatPriceRange(minPrice) },
          { label: "区间最高", value: formatPriceRange(maxPrice) },
          { label: "调价次数", value: `${priceChangesCount} 次` },
        ]}
      />
      {loading ? <p role="status">正在加载 SKU 历史…</p> : error ? <ApiErrorNotice label="SKU 历史加载失败。" error={error} onRetry={onRetry} /> : visiblePrices.length > 0 ? <div className="si-product-history-plot"><ResponsiveContainer width="100%" height="100%"><LineChart data={visiblePrices} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}><CartesianGrid stroke="var(--color-line-soft)" vertical={false} /><XAxis dataKey="date" tick={{ fill: "var(--color-muted)", fontSize: "var(--fs-caption)" }} tickLine={false} axisLine={false} /><YAxis width={52} tickFormatter={(v: number) => formatPriceRange(v)} tick={{ fill: "var(--color-muted)", fontSize: "var(--fs-caption)" }} tickLine={false} axisLine={false} /><Tooltip formatter={(value) => [formatPriceRange(value), "价格"]} /><Line type="monotone" dataKey="price" name="价格" stroke="var(--color-chart-feeders)" strokeWidth={2} dot={visiblePrices.length <= 12 ? { r: 3 } : false} activeDot={{ r: 4 }} isAnimationActive={false} /></LineChart></ResponsiveContainer></div> : <p className="si-muted">所选 SKU 在当前时间窗内暂无价格变动记录。</p>}
    </DrawerSection>
    {row.sku && <DrawerSection title="近期价格与库存变更记录">
      <ProductScenarioSection id={projectId} sku={row.sku} tab="changes" />
    </DrawerSection>}
  </div>;
}

function csvField(value: unknown): string {
  const text = value == null ? "" : String(value);
  return `"${text.replace(/"/g, '""')}"`;
}

function ProductTagManager({ tagsQuery, newTag, setNewTag, onCreate, onDelete }: {
  tagsQuery: { data?: TagStat[]; error: unknown; isLoading: boolean; isError: boolean; refetch: () => Promise<unknown> };
  newTag: string;
  setNewTag: (value: string) => void;
  onCreate: () => void;
  onDelete: (tag: string) => void;
}) {
  return <>
    <InputWithAction className="si-tag-manager-create" action={<Button variant="primary" disabled={!newTag.trim()} onClick={onCreate}><Plus size={14} />创建标签</Button>}><Input aria-label="新标签名称" value={newTag} onChange={(event) => setNewTag(event.target.value)} placeholder="输入新标签名称" onKeyDown={(event) => { if (event.key === "Enter") onCreate(); }} /></InputWithAction>
    {tagsQuery.isLoading ? <p className="si-muted" role="status">正在加载标签…</p> : tagsQuery.isError ? <ApiErrorNotice label="标签列表加载失败。" error={tagsQuery.error} onRetry={() => void tagsQuery.refetch()} /> : <>
      <ul className="si-tag-manager-list">{(tagsQuery.data ?? []).map((item) => <li key={item.tag}><span className="si-product-tag">{item.tag}</span><small>{item.products} 个产品</small><Button size="small" variant="quiet" icon={<Trash2 size={14} />} onClick={() => onDelete(item.tag)}>删除</Button></li>)}</ul>
      {!tagsQuery.data?.length && <div className="si-empty-state">暂无标签。</div>}
    </>}
  </>;
}

function DailyReportContent({ report }: { report: string }) {
  const sections = useMemo(() => {
    const lines = report.split(/\r?\n/);
    const groups: { title: string; items: string[] }[] = [];
    let current = { title: "今日摘要", items: [] as string[] };
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      const heading = /^#{1,4}\s+(.+)$/.exec(line);
      if (heading) {
        if (current.items.length > 0) groups.push(current);
        current = { title: heading[1]!.trim(), items: [] };
      } else {
        current.items.push(line.replace(/^[-*•]\s+/, ""));
      }
    }
    if (current.items.length > 0) groups.push(current);
    return groups;
  }, [report]);

  return (
    <div className="si-product-report-sections">
      {sections.map((section, index) => (
        <DrawerSection key={`${section.title}-${index}`} title={section.title}>
          <DrawerList
            items={section.items.map((item, itemIndex) => ({
              key: `${index}-${itemIndex}`,
              primary: item,
            }))}
          />
        </DrawerSection>
      ))}
    </div>
  );
}

function useNarrowProductsFilter() {
  const [media] = useState(() => typeof window === "undefined" ? undefined : window.matchMedia?.("(max-width: 1620px)"));
  const [narrow, setNarrow] = useState(() => media?.matches ?? false);
  useEffect(() => {
    if (!media) return;
    const update = () => setNarrow(media.matches);
    media.addEventListener("change", update);
    update();
    return () => media.removeEventListener("change", update);
  }, [media]);
  return narrow;
}

export function ProductsPage() {
  const narrowFilter = useNarrowProductsFilter();
  const { id = "demo" } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const summaryMetric = parseSummaryMetric(searchParams.get("summary_metric"));
  const queryClient = useQueryClient();
  const toast = useToast();
  const urlSearch = searchParams.get("q") ?? undefined;
  const targetSku = searchParams.get("sku");
  const pendingSku = useRef(targetSku);
  const [query, setQuery] = useState<ProductManagementQuery>(() => ({ ...initialQuery(), search: urlSearch }));
  const groupingHintKey = "siteindex:grouping-hint:" + id;
  const [dismissedHint, setDismissedHint] = useState<string | null>(null);
  const [selectedRow, setSelectedRow] = useState<ProductManagementRow | null>(null);
  const [drawerSegment, setDrawerSegment] = useState<DrawerSegment>("overview");
  const [selectedHistorySku, setSelectedHistorySku] = useState("");
  const [historyRange, setHistoryRange] = useState<HistoryRange>(30);
  const [trendSelection, setTrendSelection] = useState<{ projectId: string; categories: string[] } | null>(null);
  const [showDefaultCategories, setShowDefaultCategories] = useState<boolean | null>(null);
  const [categoriesExpanded, setCategoriesExpanded] = useState(false);
  const [trendDrawerOpen, setTrendDrawerOpen] = useState(false);
  const [groupingDrawerOpen, setGroupingDrawerOpen] = useState(false);
  const [erpDrawerOpen, setErpDrawerOpen] = useState(false);
  const [tagDialogOpen, setTagDialogOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [report, setReport] = useState<string | null>(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportError, setReportError] = useState<unknown>(null);
  const [newTag, setNewTag] = useState("");
  const [deleteTag, setDeleteTag] = useState<string | null>(null);
  const [isSavingTags, setIsSavingTags] = useState(false);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [syncMessage, setSyncMessage] = useState("");
  const [guardAbortRunId, setGuardAbortRunId] = useState<string | null>(null);

  const projectQuery = useQuery({ queryKey: projectQueryKeys.detail(id), queryFn: () => api.projects.get(id) });
  const erpSnapshotQuery = useQuery({
    queryKey: erpSnapshotQueryKey(id),
    queryFn: () => api.erp!.snapshot(id),
    enabled: Boolean(api.erp?.snapshot),
    retry: false,
  });
  const erpStatusQuery = useQuery({
    queryKey: ["erp-status", id],
    queryFn: () => api.erp!.status(id),
    enabled: Boolean(api.erp?.status),
    retry: false,
  });
  const erpColumns = useMemo(erpResultColumns, []);
  const config = projectQuery.data?.config;
  const groupingKey = `${projectQuery.data?.config_revision ?? ""}:${JSON.stringify(config?.sku_grouping ?? null)}`;
  const parentOnly = Boolean(query.filters?.parent_only);
  const productListQuery = useQuery({
    queryKey: ["products-merged", id, parentOnly, query.filters?.tag, query.filters?.source, query.filters?.family_role, groupingKey],
    queryFn: () => api.products.list(id, { page: 1, pageSize: 0, filters: { parent_only: parentOnly || undefined, tag: query.filters?.tag, source: query.filters?.source, family_role: query.filters?.family_role } }),
    enabled: Boolean(projectQuery.data),
    placeholderData: (previous) => previous,
  });
  const inventoryListQuery = useQuery({
    queryKey: ["inventory-skus-merged", id, parentOnly, query.filters?.status, query.filters?.watched_only, query.filters?.price_changed_within, summaryMetric, groupingKey],
    queryFn: () => api.inventory.listSkus(id, { page: 1, pageSize: 0, filters: {
      parent_only: parentOnly || undefined,
      // 缺货包含仅在产品页按缺货展示的 unknown；保留其他库存筛选的服务端口径。
      status: query.filters?.status === "out_of_stock" ? undefined : query.filters?.status,
      watched_only: query.filters?.watched_only,
      price_changed_within: query.filters?.price_changed_within,
      summary_metric: summaryMetric ?? undefined,
    } }),
    enabled: Boolean(projectQuery.data),
    placeholderData: (previous) => previous,
  });
  const tagsQuery = useQuery({ queryKey: ["product-tags", id], queryFn: () => api.products.listTags(id) });
  const detailQuery = useQuery({ queryKey: ["product", id, selectedRow?.product.handle, groupingKey], queryFn: () => api.products.get(id, selectedRow?.product.handle ?? ""), enabled: Boolean(selectedRow), placeholderData: (previous) => previous });
  const detailStockQuery = useQuery({ queryKey: ["inventory-detail-skus", id, groupingKey], queryFn: () => api.inventory.listSkus(id, { page: 1, pageSize: 0, filters: {} }), enabled: Boolean(selectedRow), staleTime: 60_000 });
  const summaryQuery = useQuery({ queryKey: ["inventory-summary", id, historyRange, groupingKey], queryFn: () => requestInventorySummary(id, historyRange), enabled: Boolean(projectQuery.data) });
  const trendCategoriesQuery = useQuery({ queryKey: ["categories", id], queryFn: () => api.categories.get(id), enabled: trendDrawerOpen });
  const openExternal = useCallback(async (url: string) => {
    try { await api.shell.openExternal(url); toast.success("已打开商品页。"); }
    catch (cause) { toast.error(apiErrorMessage(cause, "无法打开商品页。")); }
  }, [toast]);
  const copyStockReportInstruction = async () => {
    if (!project) return;
    const context = {
      projectId: id,
      projectName: project.name,
      projectPath: project.path,
      domain: project.domain,
      baseUrl: config?.base_url ?? "",
    };
    const instruction = [
      showErpResults && erpSnapshot ? buildStockReportInstruction(context, erpSnapshot)
        : [projectTaskIdentity(context), "仅读取本项目已同步的站点数据，不使用 ERP 数据，不执行写入或发布。"].join("\n"),
      "请按最新同步记录整理库存与调价简报，列出缺货风险、近期价格变化与重点分类表现。标明数据来源与时间，缺失或过期的信息单独说明。",
    ].join("\n\n");
    try {
      await api.shell.copyText(instruction);
      toast.success("运营建议指令已复制。");
    } catch (cause) {
      toast.error(apiErrorMessage(cause, "运营建议指令复制失败，剪贴板未更新。"));
    }
  };
  const confirmErpMappings = useCallback(async (batch: ErpConfirmedMappingBatch): Promise<ErpSnapshot> => {
    try {
      if (!api.erp?.sync || !api.erp.status || !api.erp.snapshot) throw new Error("当前环境不支持 ERP 映射确认与回读。");
      const before = await api.erp.status(id);
      if (!before.connected || !sameErpScope(before.scope, batch.scope)) throw new Error("当前 ERP 范围已变化，未发送本批确认；请刷新后重新核对。");
      const synced = await api.erp.sync(id, batch);
      if (!sameErpScope(synced.scope, batch.scope)) throw new Error("同步返回的 ERP 范围与确认批次不一致。");
      const [after, readback] = await Promise.all([api.erp.status(id), api.erp.snapshot(id)]);
      if (!readback) throw new Error("同步后未能读取 ERP 快照，未显示已确认。");
      if (!after.connected || !sameErpScope(after.scope, batch.scope) || !sameErpScope(readback.scope, batch.scope)) {
        throw new Error("回读时 ERP 范围已变化，未显示已确认。");
      }
      queryClient.setQueryData(erpSnapshotQueryKey(id), readback);
      const confirmed = batch.mappings.filter((mapping) => {
        const row = readback.rows.find((item) => item.sku === mapping.website_sku);
        return row?.mapping_confirmation?.status === "confirmed"
          && row.erp_sku === mapping.erp_sku
          && (row.match === "matched" || row.match === "shared");
      }).length;
      const needsReview = batch.mappings.length - confirmed;
      if (needsReview === 0) toast.success(`已确认 ${confirmed} 条 ERP 映射。`);
      else if (confirmed > 0) toast.info(`已确认 ${confirmed} 条；${needsReview} 条仍需核对，输入已保留。`);
      else toast.error("本批未确认成功，输入已保留供修正。");
      return readback;
    } catch (cause) {
      const message = apiErrorMessage(cause, "ERP 映射同步或回读失败，输入已保留供修正。");
      toast.error(message);
      throw new Error(message);
    }
  }, [id, queryClient, toast]);
  const project = projectQuery.data?.summary;
  const erpSnapshot = erpSnapshotQuery.data;
  const showErpResults = erpSnapshotMatchesCurrentScope(erpSnapshot, erpStatusQuery.data) && erpSnapshot.rows.length > 0;
  const feedlessCollectionConfigured = hasFeedlessProductCollection(config);
  const watchedCategories = config?.categories.watched ?? [];
  const trendCategoryNames = useMemo(() => {
    const names: Record<string, string> = {};
    for (const category of trendCategoriesQuery.data?.manual ?? []) {
      names[category.slug] = category.name;
      names[category.name] = category.name;
    }
    for (const category of watchedCategories) {
      if (category.slug) names[category.slug] = category.name;
      names[category.name] = category.name;
    }
    return names;
  }, [trendCategoriesQuery.data?.manual, watchedCategories]);
  const groupingEnabled = isSkuGroupingActive(config?.sku_grouping);
  const selectedTrendCategories = trendSelection?.projectId === id ? trendSelection.categories : null;
  const displayDefaultCategories = showDefaultCategories ?? watchedCategories.length === 0;
  const summary = summaryQuery.data;
  const asOfDate = summary?.product_management?.as_of ?? summary?.trend.dates.at(-1) ?? null;
  const allStockRows = inventoryListQuery.data?.rows ?? [];
  const productRows = productListQuery.data?.rows ?? [];
  const needsInventoryMatch = Boolean((query.filters?.status && query.filters.status !== "out_of_stock") || query.filters?.watched_only || query.filters?.price_changed_within || summaryMetric);
  const unfilteredRows = useMemo(() => mergeProductAndStockRows(productRows, allStockRows, needsInventoryMatch),
    [productRows, allStockRows, needsInventoryMatch]);
  const mergedRows = useMemo(() => unfilteredRows
    .filter((row) => !query.filters?.family_role || row.kind === query.filters.family_role)
    .filter((row) => !query.filters?.category || row.product.categories.includes(query.filters.category) || row.product.category === query.filters.category || row.stock?.category === query.filters.category)
    .filter((row) => query.filters?.status !== "out_of_stock" || resolveRowStockStatus(row) === "out_of_stock")
    .filter((row) => matchesProductManagementSearch(row, query.search ?? "")),
  [unfilteredRows, query.filters?.family_role, query.filters?.category, query.filters?.status, query.search]);
  const filteredStockMismatch = Boolean(summaryMetric && !query.filters?.family_role && !query.search && !query.filters?.category && !query.filters?.tag
    && productListQuery.data && inventoryListQuery.data
    && !productListQuery.isFetching && !inventoryListQuery.isFetching
    && !matchesFilteredStockRows(mergedRows, allStockRows));
  const sortedRows = useMemo(() => {
    return sortRows(mergedRows, query.sort, productManagementSortValue);
  }, [mergedRows, query.sort]);
  const openProduct = useCallback((row: ProductManagementRow) => {
    setSelectedHistorySku("");
    setSelectedRow(row);
    setDrawerSegment("overview");
  }, []);
  // 仅数据本身决定空列，搜索与本地筛选不改变默认列。
  const { variantsEmpty, rateEmpty, priceEmpty, changeEmpty, ratingEmpty } = useMemo(() => {
    const check = parentOnly && unfilteredRows.length > 0;
    return {
      variantsEmpty: check && unfilteredRows.every((row) => formatInStockVariants(row) === "—"),
      rateEmpty: check && unfilteredRows.every((row) => row.stock?.online_rate_30d == null),
      priceEmpty: check && unfilteredRows.every((row) => formatProductPrice(row) === "—"),
      changeEmpty: check && unfilteredRows.every((row) => !row.stock?.last_change),
      ratingEmpty: check && unfilteredRows.every((row) => row.product.rating == null && row.product.review_count == null),
    };
  }, [parentOnly, unfilteredRows]);
  const columns = useMemo(() => {
    const empty: Record<string, boolean> = {
      in_stock_variants: variantsEmpty, online_rate_30d: rateEmpty, price: priceEmpty, last_change: changeEmpty, rating: ratingEmpty,
    };
    return productColumns(openProduct, openExternal, feedlessCollectionConfigured)
      .map((column) => empty[column.id ?? ""] ? { ...column, meta: { ...column.meta, allEmpty: true } } : column);
  }, [openProduct, openExternal, feedlessCollectionConfigured, variantsEmpty, rateEmpty, priceEmpty, changeEmpty, ratingEmpty]);
  const start = query.pageSize === 0 ? 0 : (query.page - 1) * query.pageSize;
  const tableRows = filteredStockMismatch ? [] : query.pageSize === 0 ? sortedRows : sortedRows.slice(start, start + query.pageSize);
  const tableIsUpdating = Boolean((productListQuery.isFetching && productListQuery.data) || (inventoryListQuery.isFetching && inventoryListQuery.data));
  const categoryOptions = useMemo(() => [
    { value: "all", label: "全部分类" },
    ...[...new Set(productRows.flatMap((row) => [...row.categories, row.category]).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, "zh-CN")).map((value) => ({ value, label: value })),
  ], [productRows]);
  const detail = detailQuery.data;
  const drawerVariants = useMemo(() => detail ? buildDrawerVariants(detail, detailStockQuery.data?.rows ?? []) : [], [detail, detailStockQuery.data?.rows]);

  useEffect(() => {
    try { setDismissedHint(localStorage.getItem(groupingHintKey) ? groupingHintKey : null); } catch { setDismissedHint(null); }
    setQuery({ ...initialQuery(), search: urlSearch });
    setSelectedRow(null); setDrawerSegment("overview"); setSelectedHistorySku(""); setHistoryRange(30); setTrendSelection(null); setShowDefaultCategories(null); setCategoriesExpanded(false); setTrendDrawerOpen(false); setGroupingDrawerOpen(false); setErpDrawerOpen(false); setTagDialogOpen(false); setReportOpen(false); setDeleteTag(null); setGuardAbortRunId(null);
  }, [id]);
  useEffect(() => {
    if (!projectQuery.isSuccess) return;
    const preferredParent = resolveParentSkuPreference(id, groupingEnabled, true);
    setQuery((current) => current.filters?.parent_only === preferredParent ? current
      : { ...current, filters: { ...current.filters, parent_only: preferredParent } });
  }, [id, projectQuery.isSuccess, groupingEnabled]);
  useEffect(() => {
    pendingSku.current = targetSku;
    setQuery(current => ({ ...current, page: 1, search: urlSearch }));
  }, [id, urlSearch, targetSku]);
  useEffect(() => {
    const sku = pendingSku.current;
    if (!sku || !projectQuery.data || tableIsUpdating || query.search !== urlSearch || !productListQuery.data
      || parentOnly !== resolveParentSkuPreference(id, groupingEnabled, true)) return;
    const row = sortedRows.find(item => item.sku === sku)
      ?? sortedRows.find(item => item.product.skus.includes(sku) || item.product.product_id === sku);
    if (!row) return;
    pendingSku.current = null;
    const page = query.pageSize ? Math.floor(sortedRows.indexOf(row) / query.pageSize) + 1 : 1;
    setQuery(current => ({ ...current, page }));
    openProduct(row);
  }, [id, sortedRows, projectQuery.data, tableIsUpdating, productListQuery.data, query.search, query.pageSize, urlSearch, parentOnly, groupingEnabled, openProduct]);
  useEffect(() => {
    if (!activeRunId) return;
    const unsubscribeProgress = api.jobs.onProgress((progress) => { if (progress.runId === activeRunId) setSyncMessage(progress.message); });
    const unsubscribeFinished = api.jobs.onFinished((result) => {
      if (result.runId !== activeRunId) return;
      setSyncMessage(""); setActiveRunId(null);
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ["inventory-summary", id] }),
        queryClient.invalidateQueries({ queryKey: ["inventory-skus-merged", id] }),
        queryClient.invalidateQueries({ queryKey: ["inventory-detail-skus", id] }),
        queryClient.invalidateQueries({ queryKey: ["products-merged", id] }),
      ]);
      if (result.status === "ok") toast.success("库存同步已完成。");
      else {
        if (result.job === "daily" && result.status === "failed" && result.exitCode === EXIT.GUARD_ABORTED) setGuardAbortRunId(result.runId);
        toast.error(result.summary || "库存同步失败。");
      }
    });
    return () => { unsubscribeProgress(); unsubscribeFinished(); };
  }, [activeRunId, id, queryClient, toast]);

  const onSearch = (search: string) => setQuery((current) => ({ ...current, page: 1, search: search || undefined }));
  const onFilter = <K extends keyof ProductManagementFilters>(key: K, value: ProductManagementFilters[K] | undefined) => setQuery((current) => ({ ...current, page: 1, filters: { ...current.filters, [key]: value } }));
  const secondaryFilterCount = [query.filters?.price_changed_within, query.filters?.source, query.filters?.tag, query.filters?.family_role].filter((value) => value !== undefined).length;
  const onTableQueryChange = (next: ProductManagementQuery) => setQuery((current) => ({ ...next, search: current.search, filters: current.filters }));
  const onViewChange = (value: "parent" | "child") => {
    if (summaryMetric) {
      const next = new URLSearchParams(searchParams);
      next.delete("summary_metric");
      setSearchParams(next);
    }
    writeParentSkuPreference(id, value === "parent");
    setQuery(current => ({ ...current, page: 1, filters: {
      ...current.filters, parent_only: value === "parent",
      family_role: current.filters?.family_role === "single" ? "single" : undefined,
    } }));
  };
  const familyRoleFilter = <Select ariaLabel="分组状态" value={query.filters?.family_role ?? "all"} options={familyRoleOptions}
    onValueChange={value => {
      const role = familyRoleOptions.find(option => option.value === value)?.value;
      if ((role === "parent" && !parentOnly) || (role === "child" && parentOnly)) onViewChange(role);
      onFilter("family_role", role === "all" ? undefined : role);
    }} />;
  const onSummaryToggle = useCallback((metric: SummaryMetric) => {
    setQuery({ ...initialQuery(), filters: { parent_only: parentOnly } });
    const next = new URLSearchParams(searchParams);
    if (summaryMetric === metric) next.delete("summary_metric");
    else next.set("summary_metric", metric);
    setSearchParams(next);
  }, [parentOnly, searchParams, summaryMetric, setSearchParams]);
  const productManagement = summary?.product_management;
  const summaryItems = useMemo(() => productManagement?.as_of ? [
    productManagement.online_rate == null ? null : { id: "in_stock", label: "在线率（%）", value: Math.round(productManagement.online_rate * 100), active: summaryMetric === "in_stock", onToggle: () => onSummaryToggle("in_stock") },
    productManagement.changed_rows == null ? null : { id: "changed", label: "今日变化", value: productManagement.changed_rows, active: summaryMetric === "changed", onToggle: () => onSummaryToggle("changed") },
    productManagement.out_of_stock_7d_rows == null ? null : { id: "out_of_stock_7d", label: "长期缺货", value: productManagement.out_of_stock_7d_rows, active: summaryMetric === "out_of_stock_7d", onToggle: () => onSummaryToggle("out_of_stock_7d") },
    productManagement.fluctuating_30d_rows == null ? null : { id: "fluctuating_30d", label: "状态波动", value: productManagement.fluctuating_30d_rows, active: summaryMetric === "fluctuating_30d", onToggle: () => onSummaryToggle("fluctuating_30d") },
  ].filter((item): item is NonNullable<typeof item> => item !== null) : [], [productManagement, summaryMetric, onSummaryToggle]);

  const exportCsv = () => {
    try {
      const headers = ["SKU", "产品", "库存状态", "持续", "30 天在线率", "30 天趋势", "有货变体", "价格", "分类", "链接", "标签", "评分", "评价数", "最近变化", "变化日期"];
      const values = sortedRows.map((row) => [
        row.sku, row.product.title, resolveRowStockStatus(row) === "removed" ? "已下架" : stockNames[productStockStatus(row.stock?.stock_status ?? row.product.stock_status)], row.stock ? formatInventoryTableDuration(row.stock) : "—",
        row.stock?.online_rate_30d == null ? "—" : `${(row.stock.online_rate_30d * 100).toFixed(0)}%`, row.stock?.history_30d ?? "—", formatInStockVariants(row), formatProductPrice(row),
        row.stock?.category ?? row.product.category, row.product.url, row.product.tags.join("、"), row.product.rating ?? "—", row.product.review_count ?? "—", row.stock?.last_change ?? "—", row.stock?.last_change_at ?? "—",
      ]);
      const csv = "\uFEFF" + [headers, ...values].map((line) => line.map(csvField).join(",")).join("\r\n");
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
      const anchor = document.createElement("a"); anchor.href = url; anchor.download = `${id}-products.csv`; anchor.click();
      URL.revokeObjectURL(url);
      toast.success("产品管理 CSV 已导出。");
    } catch (cause) { toast.error(apiErrorMessage(cause, "产品管理 CSV 导出失败。")); }
  };
  const runSync = async () => {
    if (!project) return;
    setGuardAbortRunId(null);
    try { setSyncMessage("正在启动库存同步…"); const run = await api.jobs.run({ projectPath: project.path, job: "daily" }); setActiveRunId(run.runId); }
    catch (cause) { setSyncMessage(""); toast.error(apiErrorMessage(cause, "同步任务启动失败。")); }
  };
  const loadReport = async () => {
    setReportLoading(true); setReportError(null);
    try { setReport(await api.inventory.dailyReport(id, summary?.as_of ?? new Date().toISOString().slice(0, 10))); }
    catch (cause) { setReportError(cause); }
    finally { setReportLoading(false); }
  };
  const openReport = async () => { setReportOpen(true); await loadReport(); };
  const openGroupingSettings = () => { setGroupingDrawerOpen(false); navigate(`/p/${id}/settings/config?section=sku-grouping`); };
  const openCategorySettings = () => { setTrendDrawerOpen(false); navigate(`/p/${id}/settings/config?section=watched-categories`); };

  const updateTags = async (tags: string[]) => {
    if (!detail) return;
    setIsSavingTags(true);
    try {
      const saved = await api.products.setTags(id, detail.product.handle, tags);
      queryClient.setQueryData<ProductFull>(["product", id, detail.product.handle], (current) => current ? { ...current, product: { ...current.product, tags: saved } } : current);
      await Promise.all([queryClient.invalidateQueries({ queryKey: ["products-merged", id] }), queryClient.invalidateQueries({ queryKey: ["product-tags", id] })]);
      toast.success("标签已保存。");
    } catch (cause) { toast.error(apiErrorMessage(cause, "标签保存失败。")); }
    finally { setIsSavingTags(false); }
  };
  const createAndAddTag = async (name: string) => {
    if (!detail || !name) return;
    setIsSavingTags(true);
    try {
      await api.products.createTag(id, name);
      const saved = await api.products.setTags(id, detail.product.handle, [...detail.product.tags, name]);
      queryClient.setQueryData<ProductFull>(["product", id, detail.product.handle], (current) => current ? { ...current, product: { ...current.product, tags: saved } } : current);
      await Promise.all([queryClient.invalidateQueries({ queryKey: ["products-merged", id] }), queryClient.invalidateQueries({ queryKey: ["product-tags", id] })]);
      setNewTag(""); toast.success("标签已创建并添加。");
    } catch (cause) { toast.error(apiErrorMessage(cause, "标签创建失败。")); }
    finally { setIsSavingTags(false); }
  };
  const createManagedTag = async () => {
    const name = newTag.trim();
    if (!name) return;
    try { await api.products.createTag(id, name); await queryClient.invalidateQueries({ queryKey: ["product-tags", id] }); setNewTag(""); toast.success("标签已创建。"); }
    catch (cause) { toast.error(apiErrorMessage(cause, "标签创建失败。")); }
  };
  const removeManagedTag = async () => {
    if (!deleteTag) return;
    try { await api.products.deleteTag(id, deleteTag); await Promise.all([queryClient.invalidateQueries({ queryKey: ["product-tags", id] }), queryClient.invalidateQueries({ queryKey: ["products-merged", id] })]); setDeleteTag(null); toast.success("标签已删除。"); }
    catch (cause) { toast.error(apiErrorMessage(cause, "标签删除失败。")); }
  };

  if (projectQuery.isLoading) return <div className="si-page-loading" role="status">正在加载项目信息…</div>;
  if (projectQuery.isError || !project) return <ApiErrorNotice page label="项目产品管理页面加载失败。" error={projectQuery.error} onRetry={() => void projectQuery.refetch()} />;
  return <PageFrame kind="project" scroll="table" header={<ProjectHeader project={project} activeTab="products" hasTabPanel
       actions={<Button variant="primary" icon={<RefreshCw size={14} />} disabled={Boolean(activeRunId)} onClick={() => void runSync()}>{activeRunId ? "同步中…" : "立即同步"}</Button>}
      instructions={[
        { label: "库存与调价简报", description: "交由 Agent 基于最新同步数据梳理缺货风险、近期调价与重点分类表现。", onSelect: () => void copyStockReportInstruction() },
      ]}
      overflow={[
         { label: "趋势与分类在线率", onSelect: () => setTrendDrawerOpen(true), icon: <TrendingUp size={14} /> },
         { label: "导出 CSV", onSelect: exportCsv, icon: <Download size={14} /> },
        { label: "查看今日日报", onSelect: () => void openReport(), icon: <FileText size={14} /> },
        { label: "标签管理", onSelect: () => setTagDialogOpen(true), icon: <Tag size={14} /> },
        { label: "SKU 父子规则预览与设置", onSelect: () => setGroupingDrawerOpen(true), icon: <Settings2 size={14} /> },
        ...(showErpResults ? [{ label: "ERP 销量与库存", onSelect: () => setErpDrawerOpen(true) }] : []),
      ]}
    />}><InventoryAsOfDateProvider value={asOfDate}>
    <div className="si-page si-products-page">
    <ProjectTabPanel projectId={project.id} tab="products">
      {syncMessage && <Notice tone="info" title="库存同步进行中">{syncMessage}</Notice>}
      {guardAbortRunId && <Notice tone="warn" title="每日同步被商品消失比例保护拦截" action={<Button size="small" onClick={() => navigate(`/p/${id}/runs?run=${encodeURIComponent(guardAbortRunId)}`)}>查看运行记录</Button>}>本次同步未执行；可在运行记录中查看拦截原因。</Notice>}
      {!groupingEnabled && dismissedHint !== groupingHintKey && <Notice tone="warn" title="父 SKU 分组尚未启用"
        action={<Button size="small" onClick={() => setGroupingDrawerOpen(true)}>查看规则预览</Button>}
        onDismiss={() => { setDismissedHint(groupingHintKey); try { localStorage.setItem(groupingHintKey, "1"); } catch { /* 本次访问仍保持关闭 */ } }}>
        当前按独立 SKU 展示。启用规则后，产品表会显示父 SKU 汇总。
      </Notice>}
      {productListQuery.isError && <ApiErrorNotice className="si-inventory-query-state" label="产品列表更新失败。" error={productListQuery.error} onRetry={() => void productListQuery.refetch()} />}
      {inventoryListQuery.isError && <ApiErrorNotice className="si-inventory-query-state" label="库存指标加载失败。" error={inventoryListQuery.error} onRetry={() => void inventoryListQuery.refetch()} />}
      {filteredStockMismatch && <Notice tone="warn" title="筛选结果暂不可显示">产品行与库存筛选结果不一致，请同步后重试。</Notice>}
      <div className="si-products-summary-row">
        {summaryQuery.isLoading ? <span className="si-products-summary-state" role="status">正在加载产品管理摘要…</span> : summaryQuery.isError || !summary ? <ApiErrorNotice label="产品管理摘要加载失败。" error={summaryQuery.error} onRetry={() => void summaryQuery.refetch()} /> : summaryItems.length ? <>
          <SummaryLine items={summaryItems} ariaLabel="产品管理摘要" />
          {summaryItems.length < 4 && <span className="si-products-summary-state" role="status">历史数据不足，部分摘要指标暂不可用。</span>}
        </> : <span className="si-products-summary-state" role="status">{!productManagement ? "当前运行环境未提供产品管理摘要。" : productManagement.as_of ? "历史数据不足，产品管理摘要暂不可用。" : "尚无产品管理业务日期，摘要暂不可用。"}</span>}
      </div>
      {productListQuery.isLoading || inventoryListQuery.isLoading ? <div className="si-query-loading" role="status">正在加载产品与库存数据…</div> : <div className="si-products-table-frame">
        <DataTable tableId="products.merged" scopeId={id} rows={tableRows} total={filteredStockMismatch ? 0 : sortedRows.length} columns={columns} query={query} onQueryChange={onTableQueryChange} onRowClick={openProduct} getRowId={(row) => row.id} height="fill" rowHeight={52} emptyTitle={tableIsUpdating ? "正在更新产品与库存…" : filteredStockMismatch ? "产品与库存行尚未对齐" : "没有匹配的产品或 SKU"} emptyDescription={tableIsUpdating ? "" : filteredStockMismatch ? "请同步后重试；当前不展示不准确的筛选结果。" : query.filters?.watched_only ? "关注分类中没有符合当前筛选条件的 SKU。" : "请修改搜索文字或筛选条件。"}
          toolbar={<TableToolbar className="si-products-toolbar"
            left={<>
              <SearchInput value={query.search ?? ""} onSearch={onSearch} label="搜索产品与 SKU" placeholder="搜索 SKU、产品、变体、分类或标签" />
              {!narrowFilter ? <FilterBar className="si-products-filter-conditions si-products-filter-wide">
                <Select ariaLabel="库存状态" value={query.filters?.status ?? "all"} onValueChange={(value) => onFilter("status", !value || value === "all" ? undefined : value as SkuStockFilters["status"])} options={stockOptions} />
                <Select ariaLabel="分类" value={query.filters?.category ?? "all"} onValueChange={(value) => onFilter("category", !value || value === "all" ? undefined : value)} options={categoryOptions} />
                <Select ariaLabel="价格变动" value={query.filters?.price_changed_within?.toString() ?? "none"} onValueChange={(value) => onFilter("price_changed_within", value === "none" ? undefined : value === "all" ? "all" : Number(value) as 30 | 60 | 90)} options={priceOptions} />
                <Select ariaLabel="商品来源" value={query.filters?.source ?? "all"} onValueChange={(value) => onFilter("source", !value || value === "all" ? undefined : value as ProductFilters["source"])} options={sourceOptions} />
                {familyRoleFilter}
                <Select ariaLabel="标签" value={query.filters?.tag ?? "all"} onValueChange={(value) => onFilter("tag", !value || value === "all" ? undefined : value)} options={[{ value: "all", label: "全部标签" }, ...(tagsQuery.data ?? []).map((item) => ({ value: item.tag, label: item.tag }))]} />
                <FilterCheckbox label="仅关注分类" checked={Boolean(query.filters?.watched_only)} onCheckedChange={(checked) => onFilter("watched_only", checked || undefined)} />
              </FilterBar> : <div className="si-products-filter-narrow">
                <FilterBar className="si-products-filter-conditions">
                  <Select ariaLabel="库存状态" value={query.filters?.status ?? "all"} onValueChange={(value) => onFilter("status", !value || value === "all" ? undefined : value as SkuStockFilters["status"])} options={stockOptions} />
                  <Select ariaLabel="分类" value={query.filters?.category ?? "all"} onValueChange={(value) => onFilter("category", !value || value === "all" ? undefined : value)} options={categoryOptions} />
                </FilterBar>
                <FilterPopover label="更多产品筛选" trigger={<Button>更多筛选{secondaryFilterCount ? ` · ${secondaryFilterCount}` : ""}</Button>}>
                  <FilterGroup>
                    <FilterField label="价格变动"><Select ariaLabel="价格变动" value={query.filters?.price_changed_within?.toString() ?? "none"} onValueChange={(value) => onFilter("price_changed_within", value === "none" ? undefined : value === "all" ? "all" : Number(value) as 30 | 60 | 90)} options={priceOptions} /></FilterField>
                    <FilterField label="商品来源"><Select ariaLabel="商品来源" value={query.filters?.source ?? "all"} onValueChange={(value) => onFilter("source", !value || value === "all" ? undefined : value as ProductFilters["source"])} options={sourceOptions} /></FilterField>
                    <FilterField label="分组状态">{familyRoleFilter}</FilterField>
                    <FilterField label="标签"><Select ariaLabel="标签" value={query.filters?.tag ?? "all"} onValueChange={(value) => onFilter("tag", !value || value === "all" ? undefined : value)} options={[{ value: "all", label: "全部标签" }, ...(tagsQuery.data ?? []).map((item) => ({ value: item.tag, label: item.tag }))]} /></FilterField>
                  </FilterGroup>
                </FilterPopover>
                <FilterCheckbox label="仅关注分类" checked={Boolean(query.filters?.watched_only)} onCheckedChange={(checked) => onFilter("watched_only", checked || undefined)} />
              </div>}
              {tagsQuery.isError && <ApiErrorNotice label="标签筛选加载失败。" error={tagsQuery.error} onRetry={() => void tagsQuery.refetch()} />}
            </>}
            right={<>
              <Segmented value={parentOnly ? "parent" : "child"} options={[{ value: "parent", label: "仅父 SKU" }, { value: "child", label: "显示子 SKU" }]} onChange={onViewChange} ariaLabel="SKU 展示模式" />
              <span className="si-table-result-count">显示 {tableRows.length} / {sortedRows.length} 条</span>
            </>}
          />}
        />
      </div>}
    </ProjectTabPanel>

    <Drawer
      open={Boolean(selectedRow)}
      onOpenChange={(open) => { if (!open) setSelectedRow(null); }}
      title={selectedRow?.product.title ?? "产品详情"}
      description={selectedRow?.sku ? `SKU ${selectedRow.sku}` : undefined}
      width="wide"
      toolbar={detail && selectedRow ? (
        <Segmented
          value={drawerSegment}
          options={[{ value: "overview", label: "概况" }, { value: "variants", label: "变体库存" }, { value: "history", label: "价格与库存监控" }]}
          onChange={(value) => setDrawerSegment(value)}
          ariaLabel="产品详情分段"
        />
      ) : undefined}
    >
      <DrawerState
        loading={detailQuery.isLoading}
        loadingLabel="正在加载产品详情…"
        error={detailQuery.isError ? detailQuery.error : null}
        errorLabel="产品详情加载失败。"
        onRetry={() => void detailQuery.refetch()}
        empty={!detailQuery.isLoading && !detailQuery.isError && (!detail || !selectedRow)}
        emptyTitle="没有找到该产品的详情"
      >
        {detail && selectedRow && <>
          {drawerSegment === "overview" && <ProductOverview detail={detail} row={selectedRow} drawerVariants={drawerVariants} tags={(tagsQuery.data ?? []).map((item) => item.tag)} isSaving={isSavingTags}
            onAddTag={(name) => void updateTags([...detail.product.tags, name])}
            onCreateAndAddTag={(name) => void createAndAddTag(name)}
            onRemoveTag={(name) => void updateTags(detail.product.tags.filter((tagName) => tagName !== name))}
            onOpenUrl={(url) => void openExternal(url)}
          />}
          {drawerSegment === "variants" && <section className="si-product-variant-section">
            {detail.variants === undefined ? <Notice tone="warn" title="当前运行环境未提供变体库存">请更新桌面应用后重试。</Notice> : drawerVariants.length ? <ProductVariantInventory variants={drawerVariants} /> : <DrawerState empty emptyTitle="暂无变体库存数据" />}
          </section>}
          {drawerSegment === "history" && <HistoryContent projectId={id} row={selectedRow} variants={drawerVariants} selectedSku={selectedHistorySku || drawerVariants[0]?.sku || ""} onSelectedSkuChange={setSelectedHistorySku} defaultRange={query.filters?.price_changed_within ?? 90} asOfDate={asOfDate} loading={detailStockQuery.isLoading} error={detailStockQuery.error} onRetry={() => void detailStockQuery.refetch()} />}
        </>}
      </DrawerState>
    </Drawer>

    <Drawer open={tagDialogOpen} onOpenChange={setTagDialogOpen} title="标签管理">
      <ProductTagManager tagsQuery={tagsQuery} newTag={newTag} setNewTag={setNewTag} onCreate={() => void createManagedTag()} onDelete={setDeleteTag} />
    </Drawer>
    <ConfirmDialog open={Boolean(deleteTag)} onOpenChange={(open) => { if (!open) setDeleteTag(null); }} title="删除标签？" description={deleteTag ? `将从所有“${deleteTag}”产品中移除该标签。` : "删除标签后无法恢复。"} confirmLabel="删除标签" tone="danger" onConfirm={() => void removeManagedTag()} />
    <SkuGroupingRuleDrawer
      open={groupingDrawerOpen}
      onOpenChange={setGroupingDrawerOpen}
      projectId={id}
      grouping={config?.sku_grouping}
      title="SKU 父子规则预览"
      helpText="分组预览不代表父 SKU 的库存或在线率。"
      onOpenSettings={openGroupingSettings}
    />
    <InventoryTrendDrawer
      open={trendDrawerOpen}
      onOpenChange={setTrendDrawerOpen}
      summary={summary}
      loading={summaryQuery.isLoading}
      error={summaryQuery.isError ? summaryQuery.error : null}
      onRetry={() => void summaryQuery.refetch()}
      project={project}
      range={historyRange}
      onRangeChange={setHistoryRange}
      selectedCategories={selectedTrendCategories}
      onSelectedCategoriesChange={(categories) => setTrendSelection({ projectId: id, categories })}
      watchedCategories={watchedCategories}
      categoryNames={trendCategoryNames}
      showDefaultCategories={displayDefaultCategories}
      onShowDefaultCategories={setShowDefaultCategories}
      onManage={openCategorySettings}
      onSelectCategory={(category) => { onFilter("category", category); setTrendDrawerOpen(false); }}
    />
    {erpSnapshot && erpStatusQuery.data?.scope && <ErpResultsDrawer
      open={erpDrawerOpen && showErpResults}
      onOpenChange={setErpDrawerOpen}
      projectId={id}
      scope={erpStatusQuery.data.scope}
      summary={<span>{erpSnapshot.from} 至 {erpSnapshot.to} · 同步于 {formatDateTime(erpSnapshot.synced_at)} · {erpSnapshot.scope.brand} / {erpSnapshot.scope.shop} / {erpSnapshot.scope.country}</span>}
      rows={erpSnapshot.rows}
      columns={erpColumns}
      getRowId={(row) => row.sku}
      getWebsiteSku={(row) => row.sku}
      needsReview={(row) => row.match !== "matched" || row.mapping_confirmation?.status === "needs_review"}
      onCopyStockReportInstruction={() => void copyStockReportInstruction()}
      onConfirmMappings={api.erp ? confirmErpMappings : undefined}
      loading={erpSnapshotQuery.isLoading}
      error={erpSnapshotQuery.isError ? erpSnapshotQuery.error : null}
      onRetry={() => void erpSnapshotQuery.refetch()}
    />}
    <Drawer open={reportOpen} onOpenChange={setReportOpen} title="今日日报">
      <DrawerState
        loading={reportLoading}
        loadingLabel="正在读取今日日报…"
        error={reportError}
        errorLabel="今日日报读取失败。"
        onRetry={() => void loadReport()}
        empty={!reportLoading && !reportError && !(report ?? "").trim()}
        emptyTitle="暂无今日日报"
      >
        <DailyReportContent report={report ?? ""} />
      </DrawerState>
    </Drawer>
    </div></InventoryAsOfDateProvider>
  </PageFrame>;
}

import "./products/page.css";
import "./products/inventory-widgets.css";
