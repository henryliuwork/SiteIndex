import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PATHS, type ProductView, type SkuRecord, type SkuStockView } from "@siteindex/shared";
import { afterEach, expect, it } from "vitest";
import { sanitizeProductImageUrl, toSnapshot } from "../src";
import { createCoreService } from "../src/service";
import { groupProductRows } from "../src/products/parent-view";
import { parentStockRows } from "../src/inventory/parent-stock-view";
import { normalizeEdmImageUrl, renderEdmSkuIndex } from "../src/edm/sku-index";

const placeholder = "https://shop.example.test/static/version1792044779/graphql/_view/en_US/Magento_Catalog/images/product/placeholder/image.jpg";
const realImage = "https://images.example.test/child.jpg";
const rule = { type: "regex" as const, value: "^(.*)-\\d+$", parent_source: "auto" as const };
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

it.each([undefined, null, "", placeholder, placeholder.toUpperCase(),
  "https://shop.example.test/static/version123/graphql/_view/image.jpg", "ftp://images.example.test/a.jpg",
  "https://user:password@images.example.test/a.jpg"])("rejects invalid or placeholder product image %s", (url) => {
  expect(sanitizeProductImageUrl(url)).toBeNull();
});

it("filters placeholders from EDM and feed ingestion", () => {
  expect(normalizeEdmImageUrl(placeholder)).toBeNull();
  for (const image_link of [placeholder, "https://user:password@images.example.test/a.jpg"]) {
    const result = toSnapshot([{ id: "DEMO", link: "https://shop.example.test/demo", title: "Demo", price: "10 USD", image_link }],
      { base_url: "https://shop.example.test", currency: "USD", timezone: "UTC" }, "2026-12-07");
    expect(result.rows[0]?.image_url).toBeNull();
  }
});

it.each([placeholder, null, realImage])("deduplicates auto parents, aggregates child stock and falls back from parent image %s", async (parentImage) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-v0101-"));
  roots.push(root);
  await cp(path.resolve("fixtures/expected/project"), root, { recursive: true });
  const site = JSON.parse(await readFile(path.join(root, PATHS.site), "utf8"));
  site.sku_grouping = { enabled: true, rule };
  await writeFile(path.join(root, PATHS.site), JSON.stringify(site));
  const seed = async <T>(relative: string): Promise<T> => JSON.parse((await readFile(path.join(root, relative), "utf8")).split("\n")[0]!);
  const skuSeed = await seed<SkuRecord>(PATHS.skus);
  const stockSeed = await seed<SkuStockView>(PATHS.skuStockView);
  const productSeed = await seed<ProductView>(PATHS.productsView);
  const ids = ["DEMO", "DEMO-01", "DEMO-02", "DERIVED-01", "EMPTY", "EMPTY-01", "SINGLE"];
  const skus = ids.map((sku): SkuRecord => ({ ...skuSeed, sku, product_id: sku, handle: sku,
    image_url: sku === "DEMO" ? parentImage : sku === "DEMO-02" || sku === "DERIVED-01" ? realImage : placeholder }));
  const stock = ids.map((sku): SkuStockView => ({ ...stockSeed, sku,
    stock_status: sku === "DEMO-02" || sku === "DERIVED-01" ? "in_stock" : "unknown",
    parent_sku: sku.includes("-") ? sku.split("-")[0]! : null }));
  const products = ids.map((sku): ProductView => ({ ...productSeed, handle: sku, product_id: sku, skus: [sku] }));
  for (const [relative, rows] of [
    [PATHS.skus, skus], [PATHS.skuStockView, stock], [PATHS.productsView, products],
    [PATHS.inventoryLatest, stock.map((row) => ({ sku: row.sku, stock_status: row.stock_status, since: "2026-12-07", qty: null, checked_at: "2026-12-07T00:00:00Z" }))],
  ] as const) await writeFile(path.join(root, relative), rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
  const api = createCoreService({ resolveProject: () => root, deviceId: "v0101-test", cacheDir: path.join(root, "cache") });
  const query = { page: 1, pageSize: 0, filters: { parent_only: true } };
  const images = await api.edm.listImages("fixture", query);
  const inventory = await api.inventory.listSkus("fixture", query);
  const groupedProducts = groupProductRows(products, skus, stock, rule, true);
  const groupedStock = parentStockRows(stock, "2026-12-07", "auto").rows;
  for (const rows of [images.rows, inventory.rows, groupedStock]) {
    expect(rows.map((row) => row.sku).sort()).toEqual(["DEMO", "DERIVED", "EMPTY", "SINGLE"]);
    expect(rows.find((row) => row.sku === "DEMO")?.stock_status).toBe("in_stock");
  }
  expect(groupedProducts.map((row) => row.product_id).sort()).toEqual(["DEMO", "DERIVED", "EMPTY", "SINGLE"]);
  expect(groupedProducts.find((row) => row.product_id === "DEMO")).toMatchObject({ stock_status: "in_stock", variant_count: 2 });
  expect(images.rows.find((row) => row.sku === "DEMO")).toMatchObject({ feed_image_url: realImage, used: "feed" });
  expect(images.rows.find((row) => row.sku === "EMPTY")).toMatchObject({ feed_image_url: null, manual_image_url: null, used: "none" });
  expect((await api.edm.listImages("fixture", { page: 1, pageSize: 0 })).rows.find((row) => row.sku === "SINGLE"))
    .toMatchObject({ feed_image_url: null, used: "none" });
  const rendered = renderEdmSkuIndex({ products, skus, stock, skuMedia: [], skuTags: [], siteCurrency: "USD", grouping: { enabled: true, rule } });
  expect(rendered.skuCount).toBe(4);
  expect(rendered.content).not.toContain("placeholder");
});
