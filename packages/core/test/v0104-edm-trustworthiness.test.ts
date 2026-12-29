import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CSV_HEADERS, PATHS, type InventoryLatest, type ProductView, type SiteConfig, type SkuRecord, type SkuStockView } from "@siteindex/shared";
import { afterEach, expect, it, vi } from "vitest";
import { createCoreService } from "../src/service";
import { renderEdm } from "../src/edm-render";
import { runMediaJob } from "../src/jobs/media";
import { writeCsv, readCsv } from "../src/io/csv";
import { isValidPrice } from "../src/products/price";
import { renderEdmSkuIndex } from "../src/edm/sku-index";

const roots: string[] = [];
const now = "2026-12-08T12:00:00Z";
const manual = "https://images.example.test/manual.jpg";
const gallery = "https://images.example.test/gallery.png";
const placeholder = "https://shop.example.test/Magento_Catalog/images/product/placeholder/image.jpg";
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture(image: string | null = "https://images.example.test/feed.jpg", rule = false) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-v0104-edm-"));
  roots.push(root);
  await cp(path.resolve("fixtures/expected/project"), root, { recursive: true });
  const seed = async <T>(relative: string): Promise<T> => JSON.parse((await readFile(path.join(root, relative), "utf8")).split("\n")[0]!);
  const site = JSON.parse(await readFile(path.join(root, PATHS.site), "utf8")) as SiteConfig;
  site.platform = "magento";
  site.edm = { ...site.edm, image_priority: ["feed", "manual"], discount_tiers: [10, 99] };
  site.currency = "USD";
  site.base_url = "https://shop.example.test";
  site.sku_grouping = { enabled: rule, rule: { type: "regex", value: "^(.*)-\\d+$", parent_source: "auto" } };
  await writeFile(path.join(root, PATHS.site), JSON.stringify(site));
  const skuSeed = await seed<SkuRecord>(PATHS.skus);
  const stockSeed = await seed<SkuStockView>(PATHS.skuStockView);
  const productSeed = await seed<ProductView>(PATHS.productsView);
  const values: [string, number, string | null][] = [
    ["SAME", 0, null], ["SAME-01", 30, "SAME"], ["SAME-02", 30, "SAME"],
    ["RANGE", 0, null], ["RANGE-01", 30, "RANGE"], ["RANGE-02", 50, "RANGE"],
    ["ZERO", 0, null], ["UNKNOWN", 20, null], ["STALE", 20, null], ["NOIMAGE", 20, null], ["TINY", 0.01, null],
    ["SPLIT", 0, null], ["SPLIT-01", 10, "SPLIT"], ["SPLIT-02", 20, "SPLIT"],
  ];
  const skus = values.map(([sku, price, parent_sku]): SkuRecord => ({ ...skuSeed, sku, parent_sku,
    product_id: sku, handle: sku.toLowerCase(), title: sku, price, compare_at_price: 0, currency: "USD",
    image_url: sku === "NOIMAGE" ? placeholder : image, status: "active", url: `https://shop.example.test/${sku.toLowerCase()}` }));
  const stock = skus.map((sku): SkuStockView => ({ ...stockSeed, sku: sku.sku, parent_sku: sku.parent_sku,
    stock_status: sku.sku === "UNKNOWN" ? "unknown" : sku.sku === "SPLIT-01" ? "out_of_stock" : "in_stock" }));
  const latest = stock.map((row): InventoryLatest => ({ sku: row.sku, stock_status: row.stock_status, qty: null,
    since: "2026-12-08", checked_at: row.sku === "STALE" ? "2026-12-06T00:00:00Z" : "2026-12-08T11:00:00Z" }));
  const products = skus.map((sku): ProductView => ({ ...productSeed, handle: sku.handle, product_id: sku.sku,
    title: sku.title, skus: [sku.sku], price_min: sku.price, price_max: sku.price, currency: "USD", url: sku.url,
    image_url: image, feed_image_url: image, manual_image_url: null, image_source: "feed", status: "active", exclude_edm: 0 }));
  const details = skus.map((sku) => ({ handle: sku.handle, gallery: sku.sku === "NOIMAGE" ? [placeholder] : [placeholder, gallery] }));
  const jsonl = async (relative: string, rows: readonly object[]) => writeFile(path.join(root, relative), rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
  await jsonl(PATHS.skus, skus);
  await jsonl(PATHS.skuStockView, stock);
  await jsonl(PATHS.inventoryLatest, latest);
  await jsonl(PATHS.productsView, products);
  await jsonl(PATHS.productDetails, details);
  await jsonl(PATHS.edmCampaigns, []);
  await writeCsv(path.join(root, PATHS.skuMedia), [{ sku: "RANGE", image_role: "main", image_url: manual, updated_at: "2026-12-08" },
    { sku: "SAME", image_role: "main", image_url: placeholder, updated_at: "2026-12-08" }], CSV_HEADERS.skuMediaV2, ["sku", "image_role"]);
  await writeCsv(path.join(root, PATHS.skuTags), values.map(([sku]) => ({ sku, discount_tier: sku === "TINY" ? "99" : "10", updated_at: "2026-12-08" })), CSV_HEADERS.skuTagsV2, ["sku"]);
  const api = createCoreService({ resolveProject: () => root, deviceId: "synthetic-v0104", cacheDir: path.join(root, "cache") });
  return { root, api, skus, stock, latest, site, products, details, jsonl };
}

it.each([false, true])("deduplicates explicit families, validates prices and preserves factual readiness (configured grouping %s)", async (rule) => {
  const f = await fixture(undefined, rule);
  const all = await f.api.edm.candidates("test", { stock: "any" });
  const rows = all.data!.rows;
  expect(rows.find((row) => row.sku === "SAME")).toMatchObject({ price: 30, price_min: 30, price_max: 30, representative_sku: "SAME-01", edm_ready: true, skus: ["SAME-01", "SAME-02"] });
  expect(rows.find((row) => row.sku === "RANGE")).toMatchObject({ price_min: 30, price_max: 50, representative_sku: "RANGE-01", image_url: manual, image_source: "manual", edm_ready: true });
  expect(rows.find((row) => row.sku === "ZERO")).toMatchObject({ price: null, price_min: null, price_max: null, edm_ready: false, readiness_issues: ["missing_valid_price"] });
  expect(rows.find((row) => row.sku === "UNKNOWN")).toMatchObject({ stock_status: "unknown", stock_checked_at: "2026-12-08T11:00:00Z", edm_ready: false, readiness_issues: ["unknown_stock"] });
  expect(rows.find((row) => row.sku === "STALE")).toMatchObject({ stock_status: "in_stock", stock_checked_at: "2026-12-06T00:00:00Z", edm_ready: false, readiness_issues: ["stale_stock"] });
  expect(rows.find((row) => row.sku === "NOIMAGE")).toMatchObject({ edm_ready: false, readiness_issues: ["missing_image"] });
  expect(rows.find((row) => row.sku === "SPLIT")).toMatchObject({ stock_status: "in_stock", price_min: 10, edm_ready: false, readiness_issues: ["unavailable_stock"] });
  expect(rows.filter((row) => row.sku.startsWith("RANGE"))).toHaveLength(1);
  const ready = await f.api.edm.candidates("test", {});
  expect(ready.data!.rows.map((row) => row.sku)).toEqual(["RANGE", "SAME", "TINY"]);
  expect((await f.api.edm.candidates("test", { stock: "any", parent_only: false })).data!.rows).toHaveLength(f.skus.length);
  await f.jsonl(PATHS.inventoryLatest, []);
  expect((await f.api.edm.candidates("test", {})).data!.rows).toEqual([]);
});

it("listImages no_manual includes feed-only and imageless rows and excludes manual images", async () => {
  const { api } = await fixture();
  const all = await api.edm.listImages("test", { page: 1, pageSize: 50 });
  expect(all.rows.find((row) => row.sku === "RANGE")).toMatchObject({ manual_image_url: manual });

  const result = await api.edm.listImages("test", { page: 1, pageSize: 50, filters: { view: "no_manual" } });
  const expected = all.rows.filter((row) => row.manual_image_url === null);
  expect(result.total).toBe(expected.length);
  expect(result.rows).toEqual(expected);
  expect(result.rows.find((row) => row.sku === "TINY")).toMatchObject({
    feed_image_url: "https://images.example.test/feed.jpg", manual_image_url: null,
  });
  expect(result.rows.find((row) => row.sku === "NOIMAGE")).toMatchObject({ feed_image_url: null, manual_image_url: null });
});

it.each(["https://images.example.test/feed.jpg", null, placeholder])("uses the same valid manual/gallery image at all four exits (feed %s)", async (image) => {
  const f = await fixture(image);
  const images = await f.api.edm.listImages("test", { page: 1, pageSize: 0 });
  const range = images.rows.find((row) => row.sku === "RANGE")!;
  expect(range).toMatchObject({ used: "manual", manual_image_url: manual });
  const same = images.rows.find((row) => row.sku === "SAME")!;
  expect(same).toMatchObject({ used: "feed", feed_image_url: image && image !== placeholder ? image : gallery });
  const candidates = await f.api.edm.candidates("test", {});
  expect(candidates.data!.rows.find((row) => row.sku === "RANGE")!.image_url).toBe(range.manual_image_url);
  const markdown = await f.api.edm.renderIndex("test");
  const line = markdown.content.split("\n").find((row) => row.startsWith("| RANGE |"))!;
  expect(line).toContain(`| ${manual} | 30.00 | 27.00 |`);
  expect(markdown.content).not.toMatch(/\| 0(?:\.00)? \|/u);
  expect(markdown.content.split("\n").find((row) => row.startsWith("| TINY |"))).toContain("| 0.01 |  | ");
  const campaign = path.join(f.root, "edm", "synthetic-v0104");
  await mkdir(campaign, { recursive: true });
  await writeFile(path.join(campaign, "content.json"), JSON.stringify({ subject: "Demo", headline: "Demo", cta_text: "Shop", cta_url: "https://shop.example.test", products: [{ handle: "range" }, { handle: "range-01" }, { handle: "same" }, { handle: "zero" }, { handle: "unknown" }, { handle: "stale" }] }));
  const result = await renderEdm(f.root, campaign);
  expect(result.included).toBe(2);
  const snapshot = JSON.parse(await readFile(result.products_path, "utf8"));
  expect(snapshot[0]).toMatchObject({ image_url: manual, price_min: 30, price_max: 50 });
  const html = await readFile(result.email_path, "utf8");
  expect(html).toContain(`src="${manual}"`);
  expect(html).toContain("From $30.00");
  expect(html).not.toContain("$0.00");
  const child = (await f.api.edm.listImages("test", { page: 1, pageSize: 0, filters: { parent_only: false } })).rows.find((row) => row.sku === "RANGE-01")!;
  expect(child.manual_image_url).toBeNull();
});

it("media preparation falls back to the sanitized gallery and parent edits leave child ledger entries untouched", async () => {
  const f = await fixture(placeholder);
  const outcome = await runMediaJob({ runId: "synthetic", checkpointPath: path.join(f.root, "media-checkpoint.json"),
    mediaLedgerPath: path.join(f.root, PATHS.skuMedia), skus: f.skus, latest: f.latest, config: f.site,
    productDetails: f.details, mediaLedger: [{ sku: "SAME-01", image_role: "main", image_url: placeholder }], requestedSkus: ["SAME-01"], date: "2026-12-08" });
  expect(outcome.media_results).toEqual([{ sku: "SAME-01", status: "recorded", image_url: gallery }]);
  await f.api.edm.setManualImage("test", "SAME", manual);
  const ledger = await readCsv(path.join(f.root, PATHS.skuMedia));
  expect(ledger.find((row) => row.sku === "SAME-01")!.image_url).toBe(gallery);
  expect(ledger.find((row) => row.sku === "SAME")!.image_url).toBe(manual);
});

it("resolves a derived parent's own manual image without creating a stock SKU", async () => {
  const f = await fixture();
  await f.jsonl(PATHS.skus, f.skus.filter((row) => row.sku !== "RANGE"));
  const before = await readFile(path.join(f.root, PATHS.inventoryLatest));
  const candidate = (await f.api.edm.candidates("test", {})).data!.rows.find((row) => row.sku === "RANGE")!;
  expect(candidate).toMatchObject({ image_url: manual, image_source: "manual", edm_ready: true });
  expect((await f.api.edm.renderIndex("test")).content.split("\n").find((row) => row.startsWith("| RANGE |"))).toContain(manual);
  expect(await readFile(path.join(f.root, PATHS.inventoryLatest))).toEqual(before);
});

it("rejects nonfinite and nonpositive prices and never renders a zero discount", async () => {
  for (const price of [null, undefined, 0, -1, NaN, Infinity]) expect(isValidPrice(price)).toBe(false);
  const f = await fixture();
  const output = renderEdmSkuIndex({ products: f.products, skus: f.skus, stock: f.stock, skuMedia: [],
    skuTags: [{ sku: "TINY", discount_tier: "99" }], siteCurrency: "USD", discountTiers: [99] });
  expect(output.content).not.toMatch(/\| 0(?:\.00)? \|/u);
});
