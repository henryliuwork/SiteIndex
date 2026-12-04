import type { ProductView, SkuStockView, StockStatus } from "@siteindex/shared";

export interface ProductManagementRow {
  id: string;
  product: ProductView;
  sku: string | null;
  kind: "parent" | "child" | "single";
  stock: SkuStockView | null;
}

/**
 * Resolve effective stock status for display/sorting.
 * For parent SKUs with known child counts: any child in stock => in_stock;
 * only marked out_of_stock when all child SKUs are out of stock.
 */
export function resolveRowStockStatus(row: ProductManagementRow): StockStatus | "removed" {
  if (row.product.status === "removed") return "removed";
  if (row.kind === "parent") {
    const inStockChildren = row.stock?.in_stock_children_count ?? row.product.in_stock_variants;
    const totalChildren = row.stock?.children_count ?? row.product.variant_count;
    if (typeof inStockChildren === "number" && typeof totalChildren === "number" && totalChildren > 0) {
      if (inStockChildren > 0) return "in_stock";
      const rawStatus = row.stock?.stock_status ?? row.product.stock_status;
      return rawStatus === "preorder" ? "preorder" : "out_of_stock";
    }
  }
  return row.stock?.stock_status ?? row.product.stock_status;
}

export function productManagementSortValue(row: ProductManagementRow, field: string): unknown {
  switch (field) {
    case "sku": return row.sku ?? row.product.handle;
    case "product": return row.product.title;
    case "stock_status": return resolveRowStockStatus(row);
    case "days_in_status": return row.stock?.days_in_status ?? null;
    case "online_rate_30d": return row.stock?.online_rate_30d ?? null;
    case "in_stock_variants": return row.product.in_stock_variants;
    case "price": return row.kind === "parent" ? row.product.price_min : row.stock?.price ?? row.product.price_min;
    case "category": return row.stock?.category ?? row.product.category;
    case "last_change": return row.stock?.last_change_at ?? null;
    case "rating": return row.product.rating ?? null;
    default: return undefined;
  }
}

export function mergeProductAndStockRows(
  products: readonly ProductView[],
  stockRows: readonly SkuStockView[],
  requireStock: boolean,
): ProductManagementRow[] {
  const stocksBySku = new Map(stockRows.map((row) => [row.sku, row]));
  return products.flatMap((product) => {
    const isParent = product.row_kind === "parent";
    const skus: (string | null)[] = isParent
      ? [product.product_id]
      : product.skus.length > 0
        ? [...new Set(product.skus)]
        : [null];
    return skus.flatMap((sku) => {
      const stock = sku ? stocksBySku.get(sku) ?? null : null;
      if (requireStock && !stock) return [];
      const kind = isParent ? "parent" : product.row_kind === "child" ? "child" : "single";
      return [{ id: `${product.handle}:${sku ?? "no-sku"}`, product, sku, kind, stock }];
    });
  });
}

/** A filtered stock view is only usable when every canonical row appears exactly once. */
export function matchesFilteredStockRows(rows: readonly ProductManagementRow[], stockRows: readonly SkuStockView[]): boolean {
  const expected = new Set(stockRows.map((row) => row.sku));
  const actual = rows.map((row) => row.stock?.sku).filter((sku): sku is string => Boolean(sku));
  return expected.size === stockRows.length && actual.length === rows.length
    && actual.length === expected.size && new Set(actual).size === actual.length
    && actual.every((sku) => expected.has(sku));
}

export function matchesProductManagementSearch(row: ProductManagementRow, search: string): boolean {
  const needle = search.trim().toLocaleLowerCase("zh-CN");
  if (!needle) return true;
  const searchable = [
    row.product.title,
    row.product.handle,
    row.product.product_id,
    row.product.category,
    ...row.product.categories,
    ...row.product.tags,
    ...row.product.skus,
    row.sku ?? "",
    row.stock?.title ?? "",
    row.stock?.variant_title ?? "",
  ].join(" ").toLocaleLowerCase("zh-CN");
  return searchable.includes(needle);
}

export function formatProductPrice(row: ProductManagementRow): string {
  if (row.kind === "parent") {
    if (row.product.price_min === null) return "—";
    if (row.product.price_max === null || row.product.price_min === row.product.price_max) return row.product.price_min.toFixed(2);
    return row.product.price_min.toFixed(2) + "–" + row.product.price_max.toFixed(2);
  }
  if (row.stock) return row.stock.price.toFixed(2);
  if (row.product.price_min === null) return "—";
  if (row.product.price_max === null || row.product.price_min === row.product.price_max) return row.product.price_min.toFixed(2);
  return row.product.price_min.toFixed(2) + "–" + row.product.price_max.toFixed(2);
}

export function formatInStockVariants(row: ProductManagementRow): string {
  if (row.kind !== "parent" || typeof row.product.in_stock_variants !== "number" || typeof row.product.variant_count !== "number") return "—";
  return `${row.product.in_stock_variants}/${row.product.variant_count}`;
}
