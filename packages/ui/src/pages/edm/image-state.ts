import type { Query, QueryClient } from "@tanstack/react-query";
import type { SkuImageRow } from "@siteindex/shared";

export function usedImageUrl(row: SkuImageRow): string | null {
  return row.used === "manual" ? row.manual_image_url : row.used === "feed" ? row.feed_image_url : null;
}

export function isEdmCompatibleImageUrl(url: string | null | undefined): boolean {
  const trimmed = url?.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("data:image/jpeg") || lower.startsWith("data:image/png")) return true;
  try {
    const parsed = new URL(trimmed, "https://siteindex.invalid");
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    for (const [key, value] of parsed.searchParams.entries()) {
      const param = key.toLowerCase();
      if (param === "format" || param === "fm" || param === "ext") {
        const format = value.trim().toLowerCase().replace(/^\./, "");
        return format === "jpg" || format === "jpeg" || format === "png";
      }
    }
    return /\.(?:jpe?g|png)$/i.test(parsed.pathname);
  } catch {
    return false;
  }
}

export function isPendingConversionImageUrl(url: string | null | undefined): boolean {
  return Boolean(url?.trim()) && !isEdmCompatibleImageUrl(url);
}

export function rowNeedsConversion(row: SkuImageRow): boolean {
  return row.used === "none" && (isPendingConversionImageUrl(row.manual_image_url) || isPendingConversionImageUrl(row.feed_image_url));
}

export function previewImageUrl(row: SkuImageRow): string | null {
  const active = usedImageUrl(row);
  if (active) return active;
  if (!rowNeedsConversion(row)) return null;
  return row.preferred_source === "feed"
    ? row.feed_image_url ?? row.manual_image_url
    : row.manual_image_url ?? row.feed_image_url;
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
