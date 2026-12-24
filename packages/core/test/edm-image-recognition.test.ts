import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PATHS, type InventoryLatest, type ProductView, type SiteConfig, type SkuRecord, type SkuStockView } from "@siteindex/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toSnapshot } from "../src/crawl/gmc-feed";
import { collectWooSitemapHtml } from "../src/crawl/woo-sitemap-html";
import { runMediaJob } from "../src/jobs/media";
import { createCoreService } from "../src/service";

const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function makeSyntheticProject() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime("2026-12-10T12:00:00Z");
  const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-edm-img-"));
  roots.push(root);
  await cp(path.resolve("fixtures/expected/project"), root, { recursive: true });
  const seed = async <T>(rel: string): Promise<T> => JSON.parse((await readFile(path.join(root, rel), "utf8")).split("\n")[0]!);
  const site = JSON.parse(await readFile(path.join(root, PATHS.site), "utf8")) as SiteConfig;
  site.base_url = "https://shop.example.test";
  site.currency = "USD";
  site.sku_grouping = { enabled: true, rule: { type: "regex", value: "^(DEMO-FAM)-\\d+$", parent_source: "auto" } };
  await writeFile(path.join(root, PATHS.site), JSON.stringify(site));
  const [skuSeed, stockSeed, productSeed] = await Promise.all([
    seed<SkuRecord>(PATHS.skus), seed<SkuStockView>(PATHS.skuStockView), seed<ProductView>(PATHS.productsView),
  ]);
  const specs: Array<[string, string | null]> = [
    ["DEMO-CDN", "https://cdn.example.test/p/cdn.jpg?v=1701234567&width=800&utm_source=feed"],
    ["DEMO-WEBP", "https://cdn.example.test/p/item.webp?v=1701234567"],
    ["DEMO-FAM-01", "https://cdn.example.test/p/fam-01.jpg"],
    ["DEMO-FAM-02", "https://cdn.example.test/p/fam-02.jpg"],
  ];
  const skus = specs.map(([sku, image_url]): SkuRecord => ({
    ...skuSeed, sku, product_id: sku, handle: sku.toLowerCase(), title: `Synthetic ${sku}`,
    url: `https://shop.example.test/products/${sku.toLowerCase()}`, price: 25, compare_at_price: null,
    currency: "USD", image_url, status: "active",
  }));
  const stock = skus.map((s): SkuStockView => ({ ...stockSeed, sku: s.sku, title: s.title, price: s.price, stock_status: "in_stock", parent_sku: null }));
  const latest = skus.map((s): InventoryLatest => ({ sku: s.sku, stock_status: "in_stock", qty: null, since: "2026-12-10", checked_at: "2026-12-10T11:00:00Z" }));
  const products = skus.map((s): ProductView => ({
    ...productSeed, handle: s.handle, product_id: s.sku, title: s.title, url: s.url, skus: [s.sku],
    price_min: s.price, price_max: s.price, currency: "USD", image_url: s.image_url, feed_image_url: s.image_url,
    manual_image_url: null, image_source: s.image_url ? "feed" : "none", status: "active", exclude_edm: 0,
  }));
  const saveJsonl = (rel: string, rows: readonly object[]) => writeFile(path.join(root, rel), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  await Promise.all([
    saveJsonl(PATHS.skus, skus), saveJsonl(PATHS.skuStockView, stock), saveJsonl(PATHS.inventoryLatest, latest),
    saveJsonl(PATHS.productsView, products), saveJsonl(PATHS.productDetails, []), saveJsonl(PATHS.edmCampaigns, []),
    saveJsonl(PATHS.runs, [{ run_id: "2026-12-10-daily", job: "daily", trigger: "manual", device_name: "test", started_at: "2026-12-10T10:55:00Z", finished_at: "2026-12-10T11:00:00Z", status: "ok" }]),
    writeFile(path.join(root, PATHS.skuMedia), "sku,image_role,image_url,alt_text,source,width,height,updated_at\n"),
  ]);
  return { root, api: createCoreService({ resolveProject: () => root, deviceId: "edm-img-test", cacheDir: path.join(root, "cache") }) };
}

describe("EDM image recognition, pending conversion sources, and parent manual sync", () => {
  it("recognizes bounded CDN query params on feed and manual images while rejecting unsafe URLs", async () => {
    const { api } = await makeSyntheticProject();
    let list = await api.edm.listImages("demo", { page: 1, pageSize: 20 });
    expect(list.rows.find((r) => r.sku === "DEMO-CDN")).toMatchObject({
      feed_image_url: "https://cdn.example.test/p/cdn.jpg?v=1701234567&width=800", used: "feed",
    });
    const saved = await api.edm.setManualImage("demo", "DEMO-CDN", "https://cdn.example.test/p/manual.png?fit=800,800&ssl=1");
    expect(saved).toMatchObject({
      manual_image_url: "https://cdn.example.test/p/manual.png?fit=800%2C800&ssl=1", used: "manual", preferred_source: "manual",
    });
    await expect(api.edm.setManualImage("demo", "DEMO-CDN", "https://cdn.example.test/p/manual.png?token=opaque"))
      .rejects.toMatchObject({ code: "UNKNOWN" });
  });

  it("preserves .webp feed and manual URLs with used=none in listImages and webp_only in candidates/mediaGaps", async () => {
    const { api } = await makeSyntheticProject();
    await api.edm.setManualImage("demo", "DEMO-CDN", "https://cdn.example.test/p/manual.webp?v=1701234567");
    const list = await api.edm.listImages("demo", { page: 1, pageSize: 20 });
    expect(list.rows.find((r) => r.sku === "DEMO-WEBP")).toMatchObject({
      feed_image_url: "https://cdn.example.test/p/item.webp?v=1701234567", manual_image_url: null, used: "none",
    });
    expect(list.rows.find((r) => r.sku === "DEMO-CDN")).toMatchObject({
      manual_image_url: "https://cdn.example.test/p/manual.webp?v=1701234567", used: "none", preferred_source: "manual",
    });
    const candidates = await api.edm.candidates("demo", {});
    expect(candidates.data?.rows.map((r) => r.sku)).toEqual(["DEMO-FAM"]);
    const gaps = await api.edm.mediaGaps("demo", { stock: "any" });
    expect(gaps.data?.rows).toEqual([
      expect.objectContaining({ sku: "DEMO-CDN", reason: "webp_only", manual_image_url: "https://cdn.example.test/p/manual.webp?v=1701234567" }),
      expect.objectContaining({ sku: "DEMO-WEBP", reason: "webp_only", feed_image_url: "https://cdn.example.test/p/item.webp?v=1701234567" }),
    ]);
  });

  it("uses pending manual source URL in runMediaJob when ledger lacks a compatible JPG/PNG", async () => {
    const { root, api } = await makeSyntheticProject();
    await api.edm.setManualImage("demo", "DEMO-FAM", "https://cdn.example.test/p/fam-manual.webp");
    const fetched: string[] = [];
    const jpegHeader = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    const site = JSON.parse(await readFile(path.join(root, PATHS.site), "utf8")) as SiteConfig;
    const skus = (await readFile(path.join(root, PATHS.skus), "utf8")).trim().split("\n").map((l) => JSON.parse(l) as SkuRecord);
    const latest = (await readFile(path.join(root, PATHS.inventoryLatest), "utf8")).trim().split("\n").map((l) => JSON.parse(l) as InventoryLatest);
    const outcome = await runMediaJob({
      runId: "test-manual-media", checkpointPath: path.join(root, "media-cp.json"), mediaLedgerPath: path.join(root, PATHS.skuMedia),
      config: site, skus, latest, mediaLedger: [{ sku: "DEMO-FAM", image_role: "main", image_url: "https://cdn.example.test/p/fam-manual-cdn", image_source_preference: "manual" }],
      requestedSkus: ["DEMO-FAM"], date: "2026-12-10",
      fetchImpl: async (input) => {
        fetched.push(String(input));
        return new Response(jpegHeader, { status: 200, headers: { "content-type": "image/jpeg" } });
      },
    });
    expect(fetched).toEqual(["https://cdn.example.test/p/fam-manual-cdn"]);
    expect(outcome.media_results).toEqual([{ sku: "DEMO-FAM", status: "recorded", image_url: "https://cdn.example.test/p/fam-manual-cdn" }]);
  });

  it("syncs a parent SKU manual image across edm.listImages and products.list without overwriting children", async () => {
    const { api } = await makeSyntheticProject();
    const manualParent = "https://cdn.example.test/p/fam-parent-manual.jpg?v=99&width=800";
    await api.edm.setManualImage("demo", "DEMO-FAM", manualParent);
    const edmRows = await api.edm.listImages("demo", { page: 1, pageSize: 20, filters: { parent_only: true } });
    expect(edmRows.rows.find((r) => r.sku === "DEMO-FAM")).toMatchObject({
      manual_image_url: manualParent, used: "manual", preferred_source: "manual",
    });
    const productRows = await api.products.list("demo", { page: 1, pageSize: 20, filters: { parent_only: true } });
    expect(productRows.rows.find((r) => r.product_id === "DEMO-FAM")).toMatchObject({
      image_url: manualParent, manual_image_url: manualParent, image_source: "manual",
    });
    const childProducts = await api.products.list("demo", { page: 1, pageSize: 20, filters: { parent_only: false } });
    expect(childProducts.rows.find((r) => r.product_id === "DEMO-FAM-01")).toMatchObject({
      image_url: "https://cdn.example.test/p/fam-01.jpg", image_source: "feed",
    });
  });

  it("does not short-circuit on lazy data:image placeholders in Woo HTML or missing primary GMC image_link", async () => {
    const pages: Record<string, string> = {
      "/sitemap_index.xml": "<urlset><url><loc>https://shop.example.test/product/lazy-a/</loc></url><url><loc>https://shop.example.test/product/lazy-b/</loc></url></urlset>",
      "/product/lazy-a/": `<html><head><script type="application/ld+json">{"@type":"Product","sku":"DEMO-LAZY-A","name":"Lazy A","image":"https://cdn.example.test/jsonld-a.jpg","offers":{"@type":"Offer","price":"19.00","priceCurrency":"USD","availability":"InStock"}}</script></head><body><div class="woocommerce-product-gallery"><img src="data:image/svg+xml,%3Csvg/%3E" data-lazy-src="https://cdn.example.test/lazy-a.jpg"></div></body></html>`,
      "/product/lazy-b/": `<html><head><script type="application/ld+json">{"@type":"Product","sku":"DEMO-LAZY-B","name":"Lazy B","image":"https://cdn.example.test/jsonld-b.jpg","offers":{"@type":"Offer","price":"21.00","priceCurrency":"USD","availability":"InStock"}}</script></head><body><div class="woocommerce-product-gallery"><img src="data:image/svg+xml,%3Csvg/%3E"></div></body></html>`,
    };
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const pathname = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url).pathname;
      return new Response(pages[pathname] ?? "", { status: pages[pathname] ? 200 : 404 });
    }));
    const woo = await collectWooSitemapHtml({
      base_url: "https://shop.example.test/", currency: "USD", sitemaps: ["https://shop.example.test/sitemap_index.xml"],
      crawl: { adapter: "gmc_feed", feed_url: [], rate_limit_ms: 0 },
    });
    expect(woo.rows.map((r) => [r.sku, r.image_url])).toEqual([
      ["DEMO-LAZY-A", "https://cdn.example.test/lazy-a.jpg"],
      ["DEMO-LAZY-B", "https://cdn.example.test/jsonld-b.jpg"],
    ]);
    const gmc = toSnapshot([{
      id: "DEMO-GMC", title: "Synthetic GMC", link: "https://shop.example.test/p/gmc", price: "15.00 USD",
      image_link: "https://shop.example.test/Magento_Catalog/images/product/placeholder/image.jpg",
      additional_image_link: "https://cdn.example.test/gmc-alt.jpg",
    }], { base_url: "https://shop.example.test", currency: "USD" }, "2026-12-10");
    expect(gmc.rows[0]?.image_url).toBe("https://cdn.example.test/gmc-alt.jpg");
  });
});
