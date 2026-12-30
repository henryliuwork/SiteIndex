import { cp, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PATHS, type SiteConfig, type SkuGroupingConfig, type SkuRecord } from "@siteindex/shared";
import { expect, it } from "vitest";
import { createCoreService, readJsonl, resolveSkuFamilies, suggestSkuGroupingRule } from "../src";
import { safeCommonSkuStem } from "../src/inventory/sku-family-title";
import { groupSkuIds } from "../src/inventory/sku-grouping";

const date = "2026-12-01";
const auto: SkuGroupingConfig = { enabled: true, mode: "auto", rule: { type: "separator", value: "-" } };
const hyphen: SkuGroupingConfig = { ...auto, use_fallback_rule: true,
  rule: { type: "regex", value: "^([^-]+)-(.+)$", parent_source: "auto", case_insensitive: true } };
function record(sku: string, extra: Partial<SkuRecord> = {}): SkuRecord {
  return { sku, title: sku, product_id: sku, handle: sku.toLowerCase(), variant_title: null,
    url: "https://shop.example.test/" + sku, category: "demo", category_source: "feed", price: 20,
    compare_at_price: null, currency: "USD", image_url: null, status: "active",
    first_seen: date, last_seen: date, updated_at: date, ...extra };
}

it("restores one or many variants to their CP model without splitting another parent", () => {
  const parent = "DEMO1223CP";
  const children = ["01", "02", "01L", "02M", "2S01", "12S01", "-01", "_02", "-Red"].map((s) => parent + s);
  for (const child of children) {
    expect(resolveSkuFamilies([record(child)], auto).parentByChild.get(child)).toBe(parent);
  }
  const result = resolveSkuFamilies([...children, parent, "DEMO1223CP01CP", "DEMO1223CPITEM", "DEMO123456CP2S01"]
    .map((sku) => record(sku)), auto);
  expect(result.groups).toEqual([
    { parent, children: [...children].sort(), reason: "item_group" },
    { parent: "DEMO123456CP", children: ["DEMO123456CP2S01"], reason: "item_group" },
  ]);
  expect(result.unmatched).toEqual(["DEMO1223CP01CP", "DEMO1223CPITEM"]);
  expect(safeCommonSkuStem(["DEMO1223CP01L", "demo1223cp01M"])).toBe(parent);
  expect(safeCommonSkuStem(["DEMO1223CP2S01", "DEMO1223CP2S02"])).toBe(parent);
});

it.each(["auto", "rule"] as const)("aligns manual examples with catalog case before Feed evidence in %s", (mode) => {
  const rows = [record("PROD1001"), record("PROD1001-Red", { parent_sku: "WRONG", product_id: "12345" }),
    record("PROD1001-Blue", { product_id: "12345" }), record("DEMO1223CP", { status: "removed" }),
    record("DEMO1223CP01", { status: "removed" })];
  const result = resolveSkuFamilies(rows, { ...auto, mode, examples: [
    { parent: "prod1001", child: "prod1001-red" }, { parent: "demo1223cp", child: "prod1001-blue demo1223cp01" },
  ] });
  expect(result.byReason).toMatchObject({ manual: 2, parent_sku: 0, item_group: 0 });
  expect(Object.fromEntries(result.parentByChild)).toEqual({ "PROD1001-Red": "PROD1001", "PROD1001-Blue": "DEMO1223CP" });
});

it.each(["^(.+XY)(?:[-_]?[A-Za-z0-9]+)$", "^([A-Za-z0-9]+?\\d+[A-Za-z]{2,4})[-_]?(.+)$"])(
  "accepts a single variant with model anchor %s", (value) => {
    const config = { ...hyphen, rule: { type: "regex", value, parent_source: "auto" } } as const;
    expect(resolveSkuFamilies([record("DEMO1223XY2S01")], config).groups)
      .toEqual([{ parent: "DEMO1223XY", children: ["DEMO1223XY2S01"], reason: "rule" }]);
  });

it("uses the first hyphen with real and virtual parents while keeping isolated items independent", () => {
  const parent = "PROD1001";
  const children = ["PROD1001-Red", "PROD1001-Blue", "PROD1001-Dark-Red"];
  for (const ids of [[parent, children[0]!], [parent, ...children], children]) {
    const result = resolveSkuFamilies([...ids, "SINGLE-ITEM", "DEMO1223XY-Red"].map((sku) => record(sku)), hyphen);
    expect(result.groups).toEqual([{ parent, children: ids.filter((id) => id !== parent).sort(), reason: "rule" }]);
    expect(result.collisions).toEqual([]);
    expect(result.unmatched).toEqual(["DEMO1223XY-Red", "SINGLE-ITEM"]);
  }
  expect(resolveSkuFamilies([record("SINGLE-ITEM")], { ...hyphen, mode: "rule" }).parentByChild.get("SINGLE-ITEM")).toBe("SINGLE");
});

it.each([
  ["PROD1001", "PROD1001-Red", ["PROD1001-Blue", "PROD1001-Green", "PROD1001-Dark-Red"]],
  ["DEMO1223CP", "DEMO1223CP01", ["DEMO1223CP01L", "DEMO1223CP02M", "DEMO1223CP2S01", "DEMO102CP2S01"]],
  ["10025", "10025_2PK", ["10025_12PK", "10025_Dark-Red"]],
] as const)("generalizes a single %s example even before other variants arrive", (parent, child, variants) => {
  const suggestion = suggestSkuGroupingRule([record(child)], [{ parent, child }]);
  expect(suggestion.ok).toBe(true);
  const groups = groupSkuIds([parent, child, ...variants], suggestion.rule!);
  expect(groups.collisions).toEqual([]);
  for (const sku of [child, ...variants]) {
    expect(groups.parentByChild.get(sku)).toBe(sku === "DEMO102CP2S01" ? "DEMO102CP" : parent);
  }
});

it("rebuilds both views and refreshes warm queries on rule and example saves without daily", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "demo-instant-"));
  try {
    await cp(path.resolve("fixtures/expected/project"), root, { recursive: true });
    const sitePath = path.join(root, PATHS.site);
    const site: SiteConfig = JSON.parse(await readFile(sitePath, "utf8"));
    await writeFile(sitePath, JSON.stringify({ ...site, sku_grouping: auto }));
    const ids = ["PROD1001-Dark-Red", "PROD1001-Red"];
    const rows = [...ids.map((sku) => record(sku)), record("DEMO1223CP", { status: "removed", removed_reason: "superseded_by_feed" })];
    const jsonl = (file: string, data: object[]) => writeFile(path.join(root, file), data.map((r) => JSON.stringify(r)).join("\n") + "\n");
    await jsonl(PATHS.skus, rows);
    await jsonl(PATHS.inventoryLatest, ids.map((sku) => ({ sku, stock_status: "in_stock", since: date, checked_at: date + "T00:00:00Z" })));
    await writeFile(path.join(root, PATHS.dailySummary), "date,category,total\n2026-12-07,_all,2\n2026-12-02,_all,2\n");
    const productsFile = path.join(root, PATHS.productsView);
    const stockFile = path.join(root, PATHS.skuStockView);
    await writeFile(productsFile, "");
    await writeFile(stockFile, "");
    const api = createCoreService({ resolveProject: () => root, deviceId: "demo", cacheDir: path.join(root, "cache") });
    const query = { page: 1, pageSize: 0, filters: { parent_only: true } };
    const products = async () => (await api.products.list("demo", query)).rows.filter((r) => r.row_kind === "parent");
    const inventory = async () => (await api.inventory.listSkus("demo", query)).rows.filter((r) => r.is_parent);
    expect(await products()).toEqual([]);
    expect(await inventory()).toEqual([]);
    const saves: [string, SkuGroupingConfig][] = [
      ["PROD1001", hyphen],
      ["DEMO1223CP", { ...hyphen, examples: [{ parent: "demo1223cp", child: ids.join(",").toLowerCase() }] }],
    ];
    for (const [parent, sku_grouping] of saves) {
      const { config_revision } = await api.projects.get("demo");
      await api.projects.updateConfig("demo", { sku_grouping }, { revision: config_revision, dirty_paths: ["sku_grouping"] });
      expect(await readJsonl(stockFile)).toMatchObject(ids.map((sku) => ({ sku, parent_sku: parent, days_in_status: 7 })));
      expect(await readJsonl(productsFile)).toMatchObject(ids.map((sku) => ({ skus: [sku] })));
      expect(await products()).toMatchObject([{ product_id: parent, skus: ids }]);
      expect(await inventory()).toMatchObject([{ sku: parent, children_count: 2 }]);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 20_000);

it("skips missing catalogs and uses the project date without a daily summary", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "demo-empty-"));
  try {
    await cp(path.resolve("fixtures/expected/project"), root, { recursive: true });
    const api = createCoreService({ resolveProject: () => root, deviceId: "demo", cacheDir: path.join(root, "cache") });
    for (const file of [PATHS.skus, PATHS.inventoryLatest, PATHS.dailySummary, PATHS.skuStockView, PATHS.productsView]) {
      await unlink(path.join(root, file));
    }
    const timezone = "Pacific/Kiritimati";
    await api.projects.updateConfig("demo", { timezone, sku_grouping: hyphen });
    await expect(readFile(path.join(root, PATHS.skuStockView))).rejects.toMatchObject({ code: "ENOENT" });
    const today = new Intl.DateTimeFormat("sv-SE", { timeZone: timezone }).format(new Date());
    await writeFile(path.join(root, PATHS.skus), JSON.stringify(record("DEMO1223CP01", { first_seen: today })) + "\n");
    await api.projects.updateConfig("demo", { sku_grouping: { ...hyphen, use_fallback_rule: false } });
    expect(await readJsonl(path.join(root, PATHS.skuStockView))).toMatchObject([
      { sku: "DEMO1223CP01", parent_sku: "DEMO1223CP", days_in_status: 1, stock_status: "unknown" },
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
