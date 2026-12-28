import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathsFor, type ProductDetails, type SiteConfig, type SkuRecord } from "@siteindex/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveSkuFamilies } from "../src/inventory/sku-families";
import { readJsonl, writeJsonl } from "../src/io/jsonl";
import { runWeekly } from "../src/jobs/weekly";
import { groupProductRows } from "../src/products/parent-view";
import { buildProductViews, buildViews } from "../src/views/build";

const roots: string[] = [];
const paths = pathsFor("legacy");
const base = "https://shop.example.test";
const placeholder = "/Magento_Catalog/images/product/placeholder/image.jpg";
const rule = { type: "regex" as const, value: "^(.*)-\\d+$", parent_source: "auto" as const };
const date = "2026-12-08";

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function sku(id: string, price: unknown = 20, source?: "feed" | "page"): SkuRecord {
  // 合成异常台账值，用于验证读取旧数据时的正价过滤。
  return { sku: id, product_id: id, handle: id, title: id, variant_title: null, source,
    url: `${base}/products/${id}`, category: "test", category_source: "feed", price,
    compare_at_price: null, currency: "USD", image_url: null, status: "active",
    first_seen: date, last_seen: date, updated_at: date } as SkuRecord;
}

function views(skus: SkuRecord[], details: ProductDetails[] = []) {
  return buildProductViews(skus, [], [], [], [], date, details);
}

function detail(handle: string, gallery: string[]): ProductDetails {
  return { handle, gallery, short_description: null, rating: null, review_count: null,
    breadcrumbs: [], related_handles: [], badges: [], shipping_note: null, last_crawled: date };
}

async function project() {
  const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-v0103-"));
  roots.push(root);
  const seed = JSON.parse(await readFile(path.resolve("fixtures/expected/project", paths.site), "utf8")) as SiteConfig;
  const config: SiteConfig = { ...seed, domain: "shop.example.test", base_url: base, platform: "other",
    categories: { mode: "feed" }, sitemaps: [`${base}/sitemap.xml`],
    crawl: { ...seed.crawl, rate_limit_ms: 0, max_pages: 200 } };
  await mkdir(path.join(root, paths.index), { recursive: true });
  await writeFile(path.join(root, paths.site), JSON.stringify(config));
  return { root, config };
}

interface Page { id: string; product?: Record<string, unknown>; head?: string; body?: string }
function site(pages: Page[]) {
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.pathname === "/sitemap.xml") return new Response(`<urlset>${pages.map((page) =>
      `<url><loc>${base}/products/${page.id}</loc></url>`).join("")}</urlset>`, { headers: { "content-type": "application/xml" } });
    const page = pages.find((item) => url.pathname === `/products/${item.id}`);
    if (!page) return new Response("missing", { status: 404 });
    const product = { "@type": "Product", name: page.id, sku: page.id,
      offers: { price: 20, priceCurrency: "USD" }, ...page.product };
    return new Response(`<html><head><title>${page.id}</title>${page.head ?? ""}
      <script type="application/ld+json">${JSON.stringify(product)}</script></head>
      <body><main><h1>${page.id}</h1>${page.body ?? ""}</main></body></html>`, { headers: { "content-type": "text/html" } });
  }));
}

describe("v0.10.3 positive prices and product source", () => {
  it.each([
    [0, [39.99, 39.99], 39.99, 39.99],
    [0, [30, 44.99], 30, 44.99],
    [1, [0, null, -5, 30, NaN, Infinity], 30, 30],
    [0, [0, null, -1], null, null],
    [25, [0, null, -1], 25, 25],
    [0, [], null, null],
    [null, [], null, null],
    [29, [], 29, 29],
  ])("aggregates parent %s and child prices %j", (parentPrice, childPrices, min, max) => {
    const skus = [sku("P", parentPrice), ...childPrices.map((price, index) => sku(`P-${index + 1}`, price))];
    const parent = groupProductRows(views(skus), skus, [], rule, true)[0];
    expect(parent).toMatchObject({ price_min: min, price_max: max, source: "feed" });
  });

  it("filters zero, missing, negative, non-finite and non-number prices from product views", () => {
    const skus = [0, null, -4, undefined, NaN, Infinity, "12", 39.99]
      .map((price, i) => ({ ...sku(`S${i}`), price, handle: "shared" } as SkuRecord));
    expect(views(skus)[0]).toMatchObject({ price_min: 39.99, price_max: 39.99 });
    expect(views(skus.slice(0, -1))[0]).toMatchObject({ price_min: null, price_max: null });
    expect(views([sku("ZERO", 0)])[0]).toMatchObject({ price_min: null, price_max: null });
  });

  it("propagates page/feed source through product, parent, child and subset rows", () => {
    for (const source of ["page", "feed", undefined] as const) {
      const skus = [sku("P", 0, source), sku("P-1", 30, "page"), sku("P-2", 40, "page")];
      const expected = source === "page" ? "page" : "feed";
      expect(views(skus.map((item) => ({ ...item, handle: "shared" })))[0]?.source).toBe(expected);
      expect(groupProductRows(views(skus), skus, [], rule, false).find((row) => row.product_id === "P-1"))
        .toMatchObject({ source: "page", row_kind: "single" });
      const manual = resolveSkuFamilies(skus, { enabled: true, rule, examples: [{ parent: "P", child: "P-1 P-2" }] });
      expect(groupProductRows(views(skus), skus, [], manual, true)[0]).toMatchObject({ source: expected, row_kind: "parent" });
      expect(groupProductRows(views(skus), skus, [], manual, false).find((row) => row.product_id === "P-1"))
        .toMatchObject({ source: "page", row_kind: "child" });
    }
    const skus = [sku("P-1", 30), { ...sku("SOLO", 0, "page"), handle: "P-1" }];
    expect(groupProductRows(views(skus), skus, [], rule, true).find((row) => row.row_kind === "single"))
      .toMatchObject({ source: "page", skus: ["SOLO"], price_min: null, price_max: null });
  });

  it("uses the first safe gallery image before manual media when the SKU image is invalid", () => {
    const item = { ...sku("P"), image_url: `${base}${placeholder}` };
    const details = [detail("P", [`${base}${placeholder}`, "javascript:bad", `${base}/gallery.jpg`])];
    const result = buildProductViews([item], [], [{ sku: "P", image_role: "main", image_url: `${base}/manual.jpg` }], [], [], date, details);
    expect(result[0]).toMatchObject({ feed_image_url: `${base}/gallery.jpg`, image_url: `${base}/gallery.jpg`, image_source: "feed" });
  });
});

describe("v0.10.3 weekly page catalog", () => {
  it("falls back through all safe JSON-LD, OG/Twitter and extracted gallery candidates", async () => {
    const pages: Page[] = [
      { id: "string", product: { image: "/ld.jpg" }, head: '<meta property="og:image" content="/ignored.jpg">' },
      { id: "array", product: { image: [placeholder, { "@type": "ImageObject", url: placeholder, contentUrl: "/array.jpg" }] } },
      { id: "object", product: { image: { "@type": "ImageObject", contentUrl: "/object.jpg" } } },
      { id: "og", product: { image: placeholder }, head: `<meta content='${placeholder}' property='og:image'><meta content='/og.jpg' property='og:image'>` },
      { id: "twitter", product: { image: placeholder }, head: `<meta property="og:image" content="${placeholder}"><meta content='/twitter.jpg' name='twitter:image'>` },
      { id: "gallery", product: { image: placeholder }, head: `<meta content='${placeholder}' name='twitter:image'>`,
        body: `<div class="product-gallery"><img src="${placeholder}"><img data-large-image="/gallery.jpg"></div>` },
      { id: "only-gallery", body: '<div class="product-gallery"><img src="/only-gallery.jpg"></div>' },
      { id: "none", product: { image: placeholder }, body: `<img src="${placeholder}">` },
    ];
    site(pages);
    const { root, config } = await project();
    const result = await runWeekly(root, config, { date, only: "pages" });
    expect(result.errors).toEqual([]);
    expect(result.status).toBe("ok");
    const skus = await readJsonl(path.join(root, paths.skus));
    for (const page of pages) {
      const file = page.id === "string" ? "ld" : page.id;
      expect(skus.find((row) => row.sku === page.id)?.image_url).toBe(page.id === "none" ? null : `${base}/${file}.jpg`);
    }
    await buildViews(root, { date });
    expect((await readJsonl(path.join(root, paths.productsView))).every((row) => row.source === "page")).toBe(true);
  });

  it("parses offer availability, nested AggregateOffers and scoped HTML fallback", async () => {
    const statuses = { InStock: "in_stock", OnlineOnly: "in_stock", LimitedAvailability: "in_stock",
      OutOfStock: "out_of_stock", Discontinued: "out_of_stock", SoldOut: "out_of_stock",
      PreOrder: "preorder", PreSale: "preorder", BackOrder: "preorder" };
    const pages: Page[] = Object.keys(statuses).map((availability) => ({ id: availability,
      product: { offers: { price: 20, availability: `https://schema.org/${availability}` } },
      body: '<p class="stock out-of-stock">Out of stock</p>' }));
    pages.push(
      { id: "aggregate", product: { offers: { "@type": "AggregateOffer", lowPrice: 0, offers: [
        { availability: "OutOfStock", price: -1 }, { availability: "PreOrder", price: 25 },
        { "@type": "AggregateOffer", offers: [{ availability: "InStock", price: "30" }] }] } } },
      { id: "preorder-wins", product: { offers: [{ price: 20, availability: "OutOfStock" }, { availability: "PreSale" }] } },
      { id: "out-wins", product: { offers: [{ price: 20, availability: "unknown" }, { availability: "OutOfStock" }] } },
      { id: "html-in", body: '<div class="stock available">In stock</div>' },
      { id: "html-out", body: '<p class="stock out-of-stock">Out of stock</p>' },
      { id: "html-pre", body: '<p class="stock available-on-backorder">Available on backorder</p>' },
      { id: "microdata", body: '<link itemprop="availability" href="https://schema.org/InStock">' },
      { id: "unknown", body: '<nav><p class="stock in-stock">In stock</p></nav><script>"in_stock"</script><p>Shop in stock products</p><div hidden><p class="stock in-stock">In stock</p></div>' },
    );
    site(pages);
    const { root, config } = await project();
    expect((await runWeekly(root, config, { date, only: "pages" })).status).toBe("ok");
    const stocks = await readJsonl(path.join(root, paths.inventoryLatest));
    const expected = { ...statuses, aggregate: "in_stock", "preorder-wins": "preorder", "out-wins": "out_of_stock",
      "html-in": "in_stock", "html-out": "out_of_stock", "html-pre": "preorder", microdata: "in_stock", unknown: "unknown" };
    for (const [id, stock_status] of Object.entries(expected)) expect(stocks.find((row) => row.sku === id)).toMatchObject({ stock_status });
    expect((await readJsonl(path.join(root, paths.skus))).find((row) => row.sku === "aggregate")?.price).toBe(25);
  });

  it("updates known stock on repeated crawls, preserves since, and ignores missing signals and feed SKUs", async () => {
    const pages: Page[] = [{ id: "P", product: { offers: { price: 20, availability: "InStock" } } }];
    site(pages);
    const { root, config } = await project();
    const crawl = async (day: string, hour: number) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(`${day}T${hour}:00:00Z`));
      expect((await runWeekly(root, config, { date: day, only: "pages" })).status).toBe("ok");
      return (await readJsonl(path.join(root, paths.inventoryLatest)))[0]!;
    };
    expect(await crawl(date, 10)).toMatchObject({ stock_status: "in_stock", since: date, checked_at: `${date}T10:00:00.000Z` });
    expect(await crawl(date, 11)).toMatchObject({ stock_status: "in_stock", since: date, checked_at: `${date}T11:00:00.000Z` });
    pages[0]!.product = { offers: { price: 20, availability: "OutOfStock" } };
    const changed = await crawl("2026-12-09", 12);
    expect(changed).toMatchObject({ stock_status: "out_of_stock", since: "2026-12-09", checked_at: "2026-12-09T12:00:00.000Z" });
    pages[0]!.product = { offers: { price: 20 } };
    expect(await crawl("2026-12-10", 12)).toEqual(changed);
    pages[0]!.product = { offers: { availability: "PreOrder" } };
    expect(await crawl("2026-12-11", 12)).toMatchObject({ stock_status: "preorder", since: "2026-12-11" });
    expect((await readJsonl(path.join(root, paths.skus)))[0]?.price).toBe(20);
    const feed = { ...sku("P"), source: "feed" };
    await writeJsonl(path.join(root, paths.skus), [feed]);
    const before = await readFile(path.join(root, paths.inventoryLatest), "utf8");
    await crawl("2026-12-12", 12);
    expect(await readFile(path.join(root, paths.inventoryLatest), "utf8")).toBe(before);
  });

  it("does not admit zero, negative or illegal offer prices", async () => {
    site([0, -4, "NaN", "garbage", null].map((price, i) => ({ id: `BAD${i}`, product: { offers: { price } } })));
    const { root, config } = await project();
    expect((await runWeekly(root, config, { date, only: "pages" })).counts.catalog_gap).toBe(5);
    expect(await readJsonl(path.join(root, paths.skus))).toEqual([]);
    expect(await readJsonl(path.join(root, paths.inventoryLatest))).toEqual([]);
  });
});
