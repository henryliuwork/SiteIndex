import type { ProductView, SkuGroupingRule, SkuRecord, SkuStockView, StockStatus } from "@siteindex/shared";
import { compareKeys } from "../io/compare";
import { deriveFamilyTitle, resolveSkuFamilies, type SkuFamilyResult } from "../inventory/sku-families";
import { sanitizeProductImageUrl } from "./image-url";
import { isValidPrice as positivePrice } from "./price";

function cleanProductImages(row: ProductView): ProductView {
  const feedImage = sanitizeProductImageUrl(row.feed_image_url);
  const manualImage = sanitizeProductImageUrl(row.manual_image_url);
  const image = feedImage ?? manualImage ?? sanitizeProductImageUrl(row.image_url);
  return { ...row, feed_image_url: feedImage, manual_image_url: manualImage, image_url: image,
    image_source: feedImage ? "feed" : manualImage ? "manual" : image ? row.image_source : "none" };
}

function groupedStockStatus(statuses: readonly StockStatus[]): StockStatus {
  if (statuses.some((status) => status === "in_stock")) return "in_stock";
  if (statuses.length > 0 && statuses.every((status) => status === "out_of_stock")) return "out_of_stock";
  if (statuses.some((status) => status === "preorder")) return "preorder";
  return "unknown";
}

function productStockStatus(statuses: readonly StockStatus[]): StockStatus {
  if (statuses.includes("in_stock")) return "in_stock";
  if (statuses.includes("preorder")) return "preorder";
  if (statuses.includes("out_of_stock")) return "out_of_stock";
  return "unknown";
}

function commonValue(values: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort((left, right) => right[1] - left[1] || compareKeys(left[0], right[0]))[0]?.[0] ?? "";
}

function subsetProductRow(
  row: ProductView,
  skuIds: readonly string[],
  skuById: ReadonlyMap<string, SkuRecord>,
  stockBySku: ReadonlyMap<string, SkuStockView>,
): ProductView {
  row = cleanProductImages(row);
  const selected = skuIds.flatMap((sku) => {
    const record = skuById.get(sku);
    return record ? [record] : [];
  });
  if (selected.length === 0) return { ...row, row_kind: "single", parent_sku: null };
  const statuses = selected.map((sku) => stockBySku.get(sku.sku)?.stock_status ?? "unknown");
  const prices = selected.map((sku) => sku.price).filter(positivePrice);
  const comparePrices = selected.flatMap((sku) => sku.compare_at_price === null ? [] : [sku.compare_at_price]);
  const categories = [...new Set(selected.flatMap((sku) => sku.categories ?? (sku.category ? [sku.category] : [])))].sort(compareKeys);
  return {
    ...row,
    source: selected.every((sku) => sku.source === "page") ? "page" : "feed",
    category: selected[0]!.category,
    categories,
    price_min: prices.length ? Math.min(...prices) : null,
    price_max: prices.length ? Math.max(...prices) : null,
    compare_at_max: comparePrices.length ? Math.max(...comparePrices) : null,
    on_sale: selected.some((sku) => sku.compare_at_price !== null && sku.compare_at_price > sku.price),
    variant_count: selected.length,
    skus: selected.map((sku) => sku.sku),
    in_stock_variants: statuses.filter((status) => status === "in_stock").length,
    stock_status: productStockStatus(statuses),
    row_kind: "single",
    parent_sku: null,
  };
}

export function parentProductRow(
  parent: string,
  childSkus: readonly string[],
  productBySku: ReadonlyMap<string, ProductView>,
  skuById: ReadonlyMap<string, SkuRecord>,
  stockBySku: ReadonlyMap<string, SkuStockView>,
  titleSource: "family" | "product" = "family",
): ProductView | null {
  const source = childSkus.flatMap((sku) => {
    const row = productBySku.get(sku);
    return row ? [{ sku, row }] : [];
  })[0];
  if (!source) return null;
  const records = childSkus.flatMap((sku) => {
    const record = skuById.get(sku);
    return record ? [record] : [];
  });
  const statuses = childSkus.map((sku) => stockBySku.get(sku)?.stock_status ?? "unknown");
  const sourceRows = [...new Set(childSkus.flatMap((sku) => {
    const row = productBySku.get(sku);
    return row ? [row] : [];
  }))];
  const categories = [...new Set(records.flatMap((record) => record.categories ?? (record.category ? [record.category] : [])))].sort(compareKeys);
  const tags = [...new Set(sourceRows.flatMap((row) => row.tags))].sort(compareKeys);
  const childPrices = records.filter((record) => record.sku !== parent).map((record) => record.price).filter(positivePrice);
  const parentPrice = skuById.get(parent)?.price;
  const prices = childPrices.length ? childPrices : positivePrice(parentPrice) ? [parentPrice] : [];
  const comparePrices = records.flatMap((record) => record.compare_at_price === null ? [] : [record.compare_at_price]);
  const stockStatus = groupedStockStatus(statuses);
  const stockSince = childSkus.flatMap((sku) => {
    const stock = stockBySku.get(sku);
    return stock?.stock_status === stockStatus ? [stock.since] : [];
  }).sort(compareKeys)[0] ?? null;
  const feedImage = childSkus.map((sku) => sanitizeProductImageUrl(productBySku.get(sku)?.feed_image_url)
    ?? sanitizeProductImageUrl(skuById.get(sku)?.image_url)).find((image) => image !== null) ?? null;
  const manualImage = childSkus.map((sku) => sanitizeProductImageUrl(productBySku.get(sku)?.manual_image_url))
    .find((image) => image !== null) ?? null;
  return {
    ...source.row,
    title: titleSource === "product" ? source.row.title
      : skuById.get(parent)?.title || deriveFamilyTitle(records.map((record) => record.title), source.row.title),
    source: records.every((record) => record.source === "page") ? "page" : "feed",
    feed_image_url: feedImage,
    manual_image_url: manualImage,
    image_url: feedImage ?? manualImage,
    image_source: feedImage ? "feed" : manualImage ? "manual" : "none",
    handle: source.row.handle,
    product_id: parent,
    category: commonValue(records.map((record) => record.category)),
    categories,
    price_min: prices.length ? Math.min(...prices) : null,
    price_max: prices.length ? Math.max(...prices) : null,
    compare_at_max: comparePrices.length ? Math.max(...comparePrices) : null,
    currency: records[0]?.currency ?? source.row.currency,
    on_sale: records.some((record) => record.compare_at_price !== null && record.compare_at_price > record.price),
    variant_count: childSkus.length,
    skus: [...childSkus],
    in_stock_variants: statuses.filter((status) => status === "in_stock").length,
    row_kind: "parent",
    parent_sku: null,
    stock_status: stockStatus,
    stock_since: stockSince,
    tags,
    priority: sourceRows.flatMap((row) => row.priority === null ? [] : [row.priority]).reduce<number | null>((max, value) => Math.max(max ?? value, value), null),
    exclude_edm: sourceRows.some((row) => row.exclude_edm === 1) ? 1 : 0,
    status: "active",
  };
}

function isNonSupersededRemoved(sku: SkuRecord): boolean {
  return sku.status === "removed" && sku.removed_reason !== "superseded_by_feed";
}

/** Adds query-only product parent rows without changing the persisted products view. */
export function groupProductRows(
  products: readonly ProductView[],
  skus: readonly SkuRecord[],
  stockRows: readonly SkuStockView[],
  grouping: SkuGroupingRule | SkuFamilyResult,
  parentOnly: boolean,
  titleSource: "family" | "product" = "family",
  allFamilies?: SkuFamilyResult,
): ProductView[] {
  const activeSkus = skus.filter((sku) => sku.status === "active");
  const removedSkus = skus.filter(isNonSupersededRemoved);
  const activeFamilies = "groups" in grouping ? grouping
    : resolveSkuFamilies(activeSkus, { enabled: true, rule: grouping });
  const { groups, parentByChild } = activeFamilies;
  const resolvedAllFamilies = allFamilies
    ?? (!("groups" in grouping) && removedSkus.length > 0
      ? resolveSkuFamilies(
        [...activeSkus, ...removedSkus.map((sku) => ({ ...sku, status: "active" as const }))],
        { enabled: true, rule: grouping },
      )
      : undefined);
  const skuById = new Map(activeSkus.map((sku) => [sku.sku, sku]));
  const removedSkuById = new Map(removedSkus.map((sku) => [sku.sku, sku]));
  const allSkuById = new Map([...activeSkus, ...removedSkus].map((sku) => [sku.sku, sku]));
  const combinedParentByChild = new Map(parentByChild);
  if (resolvedAllFamilies) {
    for (const [child, parent] of resolvedAllFamilies.parentByChild) {
      if (!combinedParentByChild.has(child) && removedSkuById.has(child)) {
        combinedParentByChild.set(child, parent);
      }
    }
  }
  const stockBySku = new Map(stockRows.map((row) => [row.sku, row]));
  const productBySku = new Map<string, ProductView>();
  for (const row of [...products].sort((left, right) => compareKeys(left.handle, right.handle))) {
    for (const sku of row.skus) if (!productBySku.has(sku)) productBySku.set(sku, row);
  }

  if (!parentOnly) {
    return products.map((row) => {
      row = cleanProductImages(row);
      row = { ...row, source: row.skus.every((sku) => allSkuById.get(sku)?.source === "page") ? "page" : "feed" };
      const parents = [...new Set(row.skus.flatMap((sku) => {
        const parent = combinedParentByChild.get(sku);
        return parent ? [parent] : [];
      }))];
      if (row.skus.length > 0 && parents.length === 1 && row.skus.every((sku) => combinedParentByChild.get(sku) === parents[0])) {
        return { ...row, row_kind: "child", parent_sku: parents[0]!, variant_count: null, in_stock_variants: null };
      }
      return { ...row, row_kind: "single", parent_sku: null };
    });
  }

  const activeParentIds = new Set(groups.map((group) => group.parent));
  const parentRows = groups.flatMap(({ parent, children }) => {
    const hasRealParent = skuById.has(parent);
    const members = hasRealParent ? [parent, ...children] : children;
    const row = parentProductRow(parent, members, productBySku, skuById, stockBySku, titleSource);
    if (!row || !hasRealParent) return row ? [row] : [];
    const childStocks = children.map((sku) => stockBySku.get(sku));
    const status = groupedStockStatus(childStocks.map((stock) => stock?.stock_status ?? "unknown"));
    return [{ ...row,
      stock_status: status,
      stock_since: status === "out_of_stock" && childStocks.every((stock) => stock)
        ? childStocks.map((stock) => stock!.since).sort(compareKeys).at(-1) ?? null : null,
      variant_count: children.length,
      in_stock_variants: childStocks.filter((stock) => stock?.stock_status === "in_stock").length,
    }];
  });
  const removedOnlyParentRows = (resolvedAllFamilies?.groups ?? []).flatMap(({ parent, children }) => {
    if (activeParentIds.has(parent)) return [];
    const removedChildren = children.filter((sku) => removedSkuById.has(sku));
    if (!removedChildren.length) return [];
    const hasRealParent = allSkuById.has(parent);
    const members = hasRealParent ? [parent, ...removedChildren] : removedChildren;
    const row = parentProductRow(parent, members, productBySku, allSkuById, stockBySku, titleSource);
    if (!row) return [];
    return [{
      ...row,
      status: "removed" as const,
      stock_status: "unknown" as const,
      stock_since: null,
      variant_count: 0,
      in_stock_variants: 0,
    }];
  });
  const groupedParents = new Set([
    ...groups.filter((group) => skuById.has(group.parent)).map((group) => group.parent),
    ...(resolvedAllFamilies?.groups ?? []).filter((group) => allSkuById.has(group.parent)).map((group) => group.parent),
  ]);
  const singles: ProductView[] = [];
  for (const row of products) {
    const ungrouped = row.skus.filter((sku) => !combinedParentByChild.has(sku) && !groupedParents.has(sku));
    if (ungrouped.length > 0) singles.push(subsetProductRow(row, ungrouped, skuById, stockBySku));
  }
  return [...parentRows, ...removedOnlyParentRows, ...singles].sort((left, right) => compareKeys(left.handle, right.handle));
}
