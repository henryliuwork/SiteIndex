import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CSV_HEADERS, PATHS, type InventoryLatest, type ProductView, type SiteConfig, type SkuRecord, type SkuStockView } from "@siteindex/shared";
import { afterEach, expect, it, vi } from "vitest";
import { groupProductRows } from "../src/products/parent-view";
import { createCoreService } from "../src/service";
import { buildViews } from "../src/views/build";
import { runMediaJob } from "../src/jobs/media";
import { readCsv, writeCsv } from "../src/io/csv";

const placeholder = "https://shop.example.test/static/version123/graphql/_view/en_US/Magento_Catalog/images/product/placeholder/image.jpg";
const realImage = "https://images.example.test/child.jpg";
const manualImage = "https://images.example.test/manual.png";
const rule = { type: "regex" as const, value: "^(.*)-\\d+$", parent_source: "auto" as const };
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

async function fixture(parentImage: string | null = placeholder) {
  const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-v0102-"));
  roots.push(root);
  await cp(path.resolve("fixtures/expected/project"), root, { recursive: true });
  const seed = async <T>(relative: string): Promise<T> => JSON.parse((await readFile(path.join(root, relative), "utf8")).split("\n")[0]!);
  const config = JSON.parse(await readFile(path.join(root, PATHS.site), "utf8")) as SiteConfig;
  config.sku_grouping = { enabled: true, rule };
  await writeFile(path.join(root, PATHS.site), JSON.stringify(config));
  const skuSeed = await seed<SkuRecord>(PATHS.skus);
  const stockSeed = await seed<SkuStockView>(PATHS.skuStockView);
  const productSeed = await seed<ProductView>(PATHS.productsView);
  const skus = ["P", "P-01", "P-02", "SOLO"].map((sku): SkuRecord => ({ ...skuSeed, sku, product_id: sku, handle: sku,
    image_url: sku === "P" ? parentImage : sku === "P-02" ? realImage : placeholder }));
  const stock = skus.map(({ sku }): SkuStockView => ({ ...stockSeed, sku, parent_sku: null,
    stock_status: sku === "P-02" || sku === "SOLO" ? "in_stock" : "unknown" }));
  const latest: InventoryLatest[] = stock.map(({ sku, stock_status }) => ({ sku, stock_status, qty: null, since: "2026-12-07", checked_at: "2026-12-07T00:00:00Z" }));
  const products = skus.map(({ sku, image_url }): ProductView => ({ ...productSeed, handle: sku, product_id: sku, skus: [sku],
    image_url, feed_image_url: image_url, manual_image_url: placeholder, image_source: image_url ? "feed" : "none" }));
  for (const [relative, rows] of [[PATHS.skus, skus], [PATHS.skuStockView, stock], [PATHS.inventoryLatest, latest], [PATHS.productsView, products]] as const)
    await writeFile(path.join(root, relative), rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
  await writeCsv(path.join(root, PATHS.skuMedia), skus.map(({ sku }) => ({ sku, image_role: "main", image_url: placeholder })), CSV_HEADERS.skuMedia, ["sku", "image_role"]);
  const api = createCoreService({ resolveProject: () => root, deviceId: "v0102-test", cacheDir: path.join(root, "cache") });
  return { root, config, skus, stock, latest, products, api };
}

it.each([placeholder, null, "https://images.example.test/parent.jpg"])("returns a valid parent thumbnail for %s", async (parentImage) => {
  const { skus, stock, products, api } = await fixture(parentImage);
  for (const rows of [groupProductRows(products, skus, stock, rule, true),
    (await api.products.list("fixture", { page: 1, pageSize: 0, filters: { parent_only: true } })).rows])
    expect(rows.find((row) => row.product_id === "P")).toMatchObject({ image_url: parentImage && parentImage !== placeholder ? parentImage : realImage, image_source: "feed", manual_image_url: null });
  const emptyViews = products.map((row) => ({ ...row, image_url: null, feed_image_url: null }));
  expect(groupProductRows(emptyViews, skus, stock, rule, true).find((row) => row.product_id === "P")?.image_url)
    .toBe(parentImage && parentImage !== placeholder ? parentImage : realImage);
});

it("cleans single, child and subset rows and falls back to a manual parent image", async () => {
  const { skus, stock, products } = await fixture();
  for (const parentOnly of [false, true]) {
    const rows = groupProductRows(products, skus, stock, rule, parentOnly);
    expect(rows.find((row) => row.product_id === "SOLO")).toMatchObject({ image_url: null, image_source: "none", feed_image_url: null, manual_image_url: null });
    expect(JSON.stringify(rows)).not.toContain("placeholder");
  }
  const mixed = [{ ...products[1]!, skus: ["P-01", "SOLO"] }];
  expect(groupProductRows(mixed, skus, stock, rule, true).find((row) => row.row_kind === "single"))
    .toMatchObject({ skus: ["SOLO"], image_url: null, image_source: "none" });
  const manual = products.map((row) => ({ ...row, feed_image_url: placeholder, manual_image_url: row.product_id === "P-02" ? manualImage : placeholder }));
  expect(groupProductRows(manual, skus.map((sku) => ({ ...sku, image_url: null })), stock, rule, true)[0])
    .toMatchObject({ image_url: manualImage, image_source: "manual", feed_image_url: null });
});

it("filters legacy feed/manual placeholders when rebuilding views and counting EDM images", async () => {
  const { root, api } = await fixture();
  await buildViews(root, { date: "2026-12-07" });
  expect(await readFile(path.join(root, PATHS.productsView), "utf8")).not.toContain("placeholder");
  expect(await api.edm.summary("fixture")).toMatchObject({ total: 4, feed: 1, manual: 0, none: 3 });
});

it.each(["in_stock", "out_of_stock"] as const)("treats placeholders as missing and aggregates child stock as %s", async (status) => {
  const { root, stock, api } = await fixture();
  await writeFile(path.join(root, PATHS.skuStockView), stock.map((row) => JSON.stringify({ ...row, stock_status: row.sku.startsWith("P-") ? status : row.stock_status })).join("\n") + "\n");
  const candidates = await api.edm.candidates("fixture", { parent_only: true, stock: "any" });
  expect(candidates.data?.rows.find((row) => row.sku === "P")).toMatchObject({ stock_status: status, image_url: realImage, image_source: "feed" });
  const gaps = await api.edm.mediaGaps("fixture", { stock: "any" });
  expect(gaps.data?.rows.map((row) => [row.sku, row.reason])).toEqual([["SOLO", "missing"]]);
  const variantGaps = await api.edm.mediaGaps("fixture", { stock: "any", parent_only: false });
  expect(variantGaps.data?.rows.map((row) => [row.sku, row.reason])).toEqual([["P", "missing"], ["P-01", "missing"], ["SOLO", "missing"]]);
});

it("selects the real child image for media and rejects a standalone placeholder before processing", async () => {
  const { root, config, skus, latest } = await fixture();
  const fetchImpl = vi.fn<typeof fetch>();
  const result = await runMediaJob({ runId: "v0102-media", checkpointPath: path.join(root, "media-checkpoint.json"),
    mediaLedgerPath: path.join(root, PATHS.skuMedia), config, skus, latest, mediaLedger: [], requestedSkus: ["P", "SOLO"], date: "2026-12-07", fetchImpl });
  expect(result.media_results).toMatchObject([{ sku: "P", status: "recorded", image_url: realImage }, { sku: "SOLO", status: "failed", reason: "没有可用的商品源图片。" }]);
  expect(await readCsv(path.join(root, PATHS.skuMedia))).toEqual([expect.objectContaining({ sku: "P-02", image_url: realImage })]);
  expect(fetchImpl).not.toHaveBeenCalled();
});
