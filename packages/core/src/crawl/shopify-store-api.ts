import type { SiteConfig, StockStatus } from "@siteindex/shared";
import { compareKeys } from "../io/compare";
import { FeedError, type FeedSnapshot } from "./gmc-feed";
import type { WooStoreSnapshotResult } from "./woo-store-api";

type Row = Record<string, unknown>;
type ShopifySite = Pick<SiteConfig, "base_url" | "currency">;

const PAGE_SIZE = 250;
const MAX_PAGES = 100;

function asRecord(value: unknown): Row {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Row) : {};
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asPrice(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  const text = asString(value);
  if (!text) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function absoluteUrl(value: unknown, base: string): string {
  const raw = asString(value);
  if (!raw) return "";
  try {
    const resolved = new URL(raw, `${base.replace(/\/$/u, "")}/`);
    return resolved.protocol === "https:" || resolved.protocol === "http:" ? resolved.href : "";
  } catch {
    return "";
  }
}

function slugCategory(value: string): string {
  const normalized = value.trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/gu, "-").replace(/^-+|-+$/gu, "");
  return normalized || "uncategorized";
}

function shopifyStockStatus(variant: Row): StockStatus {
  if (variant.available === true) return "in_stock";
  if (variant.available === false) return "out_of_stock";
  return "unknown";
}

/** Collects products and variants from Shopify's standard public `/products.json` endpoint. */
export async function collectShopifyProductsJson(config: ShopifySite): Promise<WooStoreSnapshotResult> {
  const base = config.base_url.replace(/\/$/u, "");
  const rows: FeedSnapshot[] = [];
  const seenSkus = new Set<string>();
  const filtered = { no_id: 0, duplicate: 0, missing_price_or_link: 0, missing_price: 0, missing_link: 0 };
  const warnings: string[] = [];

  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const url = new URL("products.json", `${base}/`);
    url.searchParams.set("limit", String(PAGE_SIZE));
    url.searchParams.set("page", String(page));

    let response: Response;
    try {
      response = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(12_000) });
    } catch {
      throw new FeedError("FEED_FETCH_FAILED", "Shopify /products.json 请求失败，将尝试 Sitemap 回退采集。");
    }
    if (!response.ok) {
      if (page === 1) {
        throw new FeedError("FEED_FETCH_FAILED", `Shopify /products.json 返回 HTTP ${response.status}，将尝试 Sitemap 回退采集。`);
      }
      break;
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      if (page === 1) throw new FeedError("FEED_FETCH_FAILED", "Shopify /products.json 返回的不是有效 JSON。");
      break;
    }

    const products = Array.isArray(asRecord(payload).products) ? (asRecord(payload).products as Row[]) : null;
    if (!products) {
      if (page === 1) throw new FeedError("FEED_FETCH_FAILED", "Shopify /products.json 响应缺少 products 数组。");
      break;
    }
    if (products.length === 0) break;

    for (const rawProduct of products) {
      const product = asRecord(rawProduct);
      const handle = asString(product.handle);
      const title = asString(product.title);
      const productUrl = handle ? `${base}/products/${encodeURIComponent(handle)}` : "";
      if (!productUrl) {
        filtered.missing_link += 1;
        filtered.missing_price_or_link += 1;
        continue;
      }
      const productType = asString(product.product_type);
      const category = productType ? slugCategory(productType) : "uncategorized";
      const images = Array.isArray(product.images) ? (product.images as Row[]) : [];
      const gallery = images.map((img) => absoluteUrl(asRecord(img).src, base)).filter(Boolean);
      const primaryImage = gallery[0] ?? null;

      const variants = Array.isArray(product.variants) ? (product.variants as Row[]) : [];
      if (variants.length === 0) {
        filtered.no_id += 1;
        continue;
      }

      const parentSku = variants.length > 1 ? (handle || String(product.id ?? "")) : null;
      for (const rawVariant of variants) {
        const variant = asRecord(rawVariant);
        const variantId = variant.id != null ? String(variant.id) : "";
        const rawSku = asString(variant.sku);
        const sku = rawSku || (variantId ? `shopify-${variantId}` : "");
        if (!sku) {
          filtered.no_id += 1;
          continue;
        }
        if (seenSkus.has(sku)) {
          filtered.duplicate += 1;
          continue;
        }
        const price = asPrice(variant.price);
        if (price === null) {
          filtered.missing_price += 1;
          filtered.missing_price_or_link += 1;
          continue;
        }
        seenSkus.add(sku);
        const compareAt = asPrice(variant.compare_at_price);
        const variantTitle = asString(variant.title);
        const cleanVariantTitle = variantTitle && variantTitle.toLowerCase() !== "default title" ? variantTitle : null;
        const featuredImg = absoluteUrl(asRecord(variant.featured_image).src, base) || primaryImage;
        rows.push({
          sku,
          product_id: String(product.id ?? handle ?? sku),
          ...(parentSku ? { parent_sku: parentSku } : {}),
          title: title || sku,
          variant_title: cleanVariantTitle,
          url: variantId ? `${productUrl}?variant=${encodeURIComponent(variantId)}` : productUrl,
          handle: handle || sku.toLowerCase(),
          category,
          categories: [category],
          price,
          compare_at_price: compareAt && compareAt > price ? compareAt : null,
          currency: config.currency || "USD",
          stock_status: shopifyStockStatus(variant),
          qty: null,
          image_url: featuredImg,
          ...(gallery.length ? { image_gallery: gallery } : {}),
        });
      }
    }

    if (products.length < PAGE_SIZE) break;
  }

  rows.sort((left, right) => compareKeys(left.sku, right.sku));
  return {
    rows,
    filtered,
    stats: {
      total_items: rows.length + filtered.no_id + filtered.duplicate + filtered.missing_price_or_link,
      kept: rows.length,
      filtered_no_id: filtered.no_id,
      filtered_duplicate: filtered.duplicate,
      filtered_missing_price_or_link: filtered.missing_price_or_link,
    },
    warnings,
    emptyReason: rows.length === 0 ? "Shopify /products.json 未返回有效商品。" : null,
  };
}
