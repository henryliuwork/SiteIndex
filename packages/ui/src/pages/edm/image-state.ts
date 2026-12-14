import type { Query, QueryClient } from "@tanstack/react-query";
import type { SkuImageRow } from "@siteindex/shared";

export function usedImageUrl(row: SkuImageRow): string | null {
  return row.used === "manual" ? row.manual_image_url : row.used === "feed" ? row.feed_image_url : null;
}

export function buildSelectedImageUrlCopy(rows: readonly SkuImageRow[], selectedSkus: readonly string[]): { urls: string[]; missingCount: number } {
  const bySku = new Map(rows.map((row) => [row.sku, row]));
  const selectedRows = selectedSkus.map((sku) => bySku.get(sku)).filter((row): row is SkuImageRow => Boolean(row));
  const urls = selectedRows.map(usedImageUrl).filter((url): url is string => Boolean(url?.trim()));
  return { urls, missingCount: selectedSkus.length - urls.length };
}

export async function refreshEdmImageQueries(queryClient: QueryClient, projectId: string): Promise<boolean> {
  const filters = { predicate: ({ queryKey: key }: Query) =>
      (key[0] === "edm" && key[key[1] === "scenario" ? 3 : 2] === projectId)
      || (["edm-candidates", "products-merged", "product", "inventory-detail-skus"].includes(String(key[0])) && key[1] === projectId)
      || (key[0] === "products" && ["skuBrief", "groupFamily"].includes(String(key[1])) && key[2] === projectId),
  };
  // 无缓存的在途请求也必须取消，避免保存前的结果覆盖新的首图结论。
  await queryClient.cancelQueries(filters);
  try {
    await queryClient.invalidateQueries(filters, { throwOnError: true });
    return true;
  } catch { return false; }
}
