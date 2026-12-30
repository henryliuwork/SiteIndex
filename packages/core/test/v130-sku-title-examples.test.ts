import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PATHS, type SiteConfig, type SkuGroupingConfig, type SkuRecord } from "@siteindex/shared";
import { expect, it } from "vitest";
import { buildViews, createCoreService, deriveFamilyTitle, previewSkuFamilies, resolveSkuFamilies, suggestSkuGroupingRule } from "../src";
import { isSkuGroupingConfig, normalizeRuleExamples } from "../src/inventory/sku-families";
import { groupSkuIds } from "../src/inventory/sku-grouping";

const date = "2026-12-28";
const auto: SkuGroupingConfig = { mode: "auto", enabled: true, use_title_prefix: true, rule: { type: "separator", value: "-" } };
function record(sku: string, title = sku, extra: Partial<SkuRecord> = {}): SkuRecord {
  return { sku, title, handle: sku.toLowerCase(), product_id: sku, variant_title: null,
    url: "https://shop.example.test/" + sku, price: 24, compare_at_price: null, currency: "USD",
    category: "demo", category_source: "feed", image_url: null, status: "active",
    first_seen: date, last_seen: date, updated_at: date, ...extra };
}

const examples = [
  { parent: " DEMO001CP ", child: "DEMO001CP01B, DEMO001CP02G、DEMO001CP01B" },
  { parent: "HB-100", child: "HB-100-RED; HB-100-GREEN" },
  { parent: "10025", child: "10025-2PK 10025-4PK" },
  { parent: "DEMO-PARENT", child: "ODD-RED" },
];
it("synthesizes independent branches and binds exceptions in both modes", () => {
  const pairs = normalizeRuleExamples(examples);
  expect(pairs).toHaveLength(7);
  const rows = [...pairs.map(({ child }) => record(child)), record("DEMO002CP03R"), record("HB-200-BLUE"), record("10026-8PK")];
  const suggestion = suggestSkuGroupingRule(rows, examples);
  expect(suggestion).toMatchObject({ ok: true, manual_count: 1, rule_branch_count: 3, preview: { children: 10 } });
  const rule = suggestion.rule!;
  expect(rule.value).toMatch(/^\^\(\?:/);
  const inferred = groupSkuIds(rows.map((r) => r.sku), rule);
  for (const { parent, child } of pairs.slice(0, -1)) expect(inferred.parentByChild.get(child)).toBe(parent);
  for (const mode of ["auto", "rule"] as const) {
    const config = { ...auto, mode, rule, examples, use_fallback_rule: true };
    const result = resolveSkuFamilies(rows, config);
    for (const { parent, child } of pairs) {
      expect(result.reasonByChild.get(child)).toBe("manual");
      expect(result.parentByChild.get(child)).toBe(parent);
    }
    expect(result.parentByChild.get("DEMO002CP03R")).toBe("DEMO002CP");
    if (mode === "auto") {
      expect(result.byReason).toMatchObject({ manual: 7, item_group: 1, rule: 0 });
      expect(result.unmatched).toEqual(["10026-8PK", "HB-200-BLUE"]);
    } else {
      expect(result.parentByChild.get("HB-200-BLUE")).toBe("HB-200");
      expect(result.parentByChild.get("10026-8PK")).toBe("10026");
      expect(result.byReason).toMatchObject({ manual: 7, item_group: 0, rule: 3 });
    }
  }
});

it("keeps manual-only suggestions separate, validates inputs and explains conflicts", () => {
  const rows = [record("ODD-RED"), record("ODD-BLUE", undefined, { parent_sku: "EXPLICIT" })];
  const manual = [{ parent: "DEMO", child: "ODD-RED，ODD-BLUE" }];
  const only = suggestSkuGroupingRule(rows, manual);
  expect(only).toMatchObject({ ok: true, manual_only: true, manual_count: 2, rule_branch_count: 0 });
  expect(only.rule).toBeUndefined();
  const config = { ...auto, examples: manual, use_fallback_rule: true };
  expect(resolveSkuFamilies(rows, { ...config, mode: "rule" }).groups).toMatchObject([
    { parent: "DEMO", children: ["ODD-BLUE", "ODD-RED"], reason: "manual" },
  ]);
  const preview = previewSkuFamilies(rows, config);
  expect(preview.by_reason).toMatchObject({ manual: 2, parent_sku: 0 });
  expect(preview.samples).toEqual([{ parent: "DEMO", children: ["ODD-BLUE", "ODD-RED"], basis: "manual" }]);
  expect(preview.conflicts).toContainEqual({ sku: "ODD-RED", chosen_parent: "DEMO",
    chosen_reason: "parent_sku", chosen_basis: "manual", rule_parent: "ODD" });
  for (const child of [" ", "DEMO, OTHER", "ODD-RED"]) {
    expect(suggestSkuGroupingRule(rows, [...manual, { parent: child === "ODD-RED" ? "OTHER" : "DEMO", child }]).ok).toBe(false);
  }
  const many = Array.from({ length: 500 }, (_, i) => ({ parent: "DEMO", child: "ODD" + i }));
  expect(suggestSkuGroupingRule([], many)).toMatchObject({ ok: true, manual_count: 500 });
  expect(suggestSkuGroupingRule([], [...many, ...manual]).ok).toBe(false);
  expect(isSkuGroupingConfig(config)).toBe(true);
  expect(isSkuGroupingConfig({ ...config, examples: [{ parent: 3, child: "X" }] })).toBe(false);
  expect(isSkuGroupingConfig({ ...config, use_title_prefix: "true" })).toBe(false);
});

const stem = "Solar Metal Bird Feeder";
const variants = [record("DEMO205BL", stem + " - Blue"), record("DEMO205GR", stem + " - Green", { price: 32, compare_at_price: 40 })];
it("keeps a manual parent available to a feed-only rule and reports title conflicts", () => {
  const rows = [record("DEMO"), record("ODD"), record("DEMO-01")];
  const result = resolveSkuFamilies(rows, { ...auto, mode: "rule", examples: [{ parent: "DEMO", child: "ODD" }],
    rule: { type: "regex", value: "^(.+)-[0-9]+$", parent_source: "feed" } });
  expect(result.groups[0]?.children).toEqual(["DEMO-01", "ODD"]);
  expect(result.byReason).toMatchObject({ manual: 1, rule: 1 });
  const preview = previewSkuFamilies(variants, { ...auto, use_fallback_rule: true,
    rule: { type: "regex", value: "^(DEMO).+$" } });
  expect(preview.conflicts).toHaveLength(2);
  expect(preview.conflicts?.[0]).toMatchObject({ chosen_basis: "title_prefix", chosen_parent: "DEMO205", rule_parent: "DEMO" });
});

it("matches explicit, bracketed and word prefixes with independent SKU or attribute evidence", () => {
  const rows = [...variants, record("PACK-A", "Garden Seed Station (2 Pack)"), record("PACK-B", "Garden Seed Station (4 Pack)"),
    record("CAT001BL", "Deluxe Platform Feeder Blue"), record("CAT001GR", "Deluxe Platform Feeder Green"),
    record("DEMO101", "Brand Metal Feeder Classic"), record("DEMO308", "Brand Metal Feeder Pro"),
    record("XYRED01", "Large Garden Bench - Red"), record("XYBLUE02", "Large Garden Bench - Blue")];
  const result = resolveSkuFamilies(rows.reverse(), auto);
  expect(result.unmatched).toEqual(["DEMO101", "DEMO308"]);
  expect(result.byReason.title_prefix).toBe(8);
  expect(Object.fromEntries(result.parentByChild)).toMatchObject({
    DEMO205BL: "DEMO205", DEMO205GR: "DEMO205", "PACK-A": "PACK", CAT001GR: "CAT001", XYRED01: "xyblue02",
  });
  expect(resolveSkuFamilies(rows, { ...auto, use_title_prefix: undefined }).groups).toHaveLength(0);
  expect(resolveSkuFamilies(rows, { ...auto, mode: "rule" }).byReason).toMatchObject({ title_prefix: 6, rule: 2 });
  expect(resolveSkuFamilies([...variants, record("REAL", stem.toUpperCase())], auto).groups[0]?.parent).toBe("REAL");
  expect(resolveSkuFamilies([record("DEMO101", stem + " - Green"), record("DEMO308", stem + " - Red")], auto).groups).toEqual([]);
  expect(resolveSkuFamilies([record("XYRED01", stem + " - Red"), record("XYBLUE02", stem + " - Blue", { category: "other" })], auto).groups).toEqual([]);
  expect(deriveFamilyTitle(["Garden Seed Station [2 Pack]", "Garden Seed Station （4 Pack）"], "fallback")).toBe("Garden Seed Station");
  expect(deriveFamilyTitle(["Different - Green", "Other - Red"], "fallback")).toBe("fallback");
});

it("provides bounded previews and suggests existing parents by SKU or title", () => {
  const rows = [...variants, record("DEMO205X"), record("OTHER", stem + " - White")];
  const preview = previewSkuFamilies(rows, { ...auto, use_title_prefix: false, examples: [{ parent: "DEMO205", child: "DEMO205BL DEMO205GR" }] });
  expect(preview.samples[0]?.title).toBe(stem);
  expect(preview.unmatched_samples?.map((row) => row.suggested_parent)).toEqual(["DEMO205", "DEMO205"]);
  const many = Array.from({ length: 205 }, (_, i) => [record("X" + i, undefined, { parent_sku: "F" + i }), record("Y" + i)]).flat();
  const capped = previewSkuFamilies(many, auto);
  expect(capped.samples).toHaveLength(200);
  expect(capped.unmatched_samples).toHaveLength(200);
});

it("round trips examples and aggregates a cross-handle family without altering stored product views", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "demo-title-"));
  try {
    await cp(path.resolve("fixtures/expected/project"), root, { recursive: true });
    const sitePath = path.join(root, PATHS.site);
    const site: SiteConfig = JSON.parse(await readFile(sitePath, "utf8"));
    const rows = [...variants, record("SINGLE")];
    const jsonl = (file: string, data: object[]) => writeFile(path.join(root, file), data.map((r) => JSON.stringify(r)).join("\n") + "\n");
    await writeFile(sitePath, JSON.stringify({ ...site, sku_grouping: { ...auto, use_title_prefix: false } }));
    await jsonl(PATHS.skus, rows);
    await jsonl(PATHS.inventoryLatest, rows.map(({ sku }) => ({ sku, stock_status: sku === "DEMO205GR" ? "out_of_stock" : "in_stock",
      qty: null, since: date, checked_at: date + "T00:00:00Z" })));
    await buildViews(root, { date });
    const api = createCoreService({ resolveProject: () => root, deviceId: "demo", cacheDir: path.join(root, "cache") });
    const before = await api.projects.get("demo");
    const dirty_paths = ["sku_grouping.examples", "sku_grouping.use_title_prefix"];
    await api.projects.updateConfig("demo", { sku_grouping: { ...auto, examples } }, { revision: before.config_revision, dirty_paths });
    const saved = await api.projects.get("demo");
    expect(saved.config.sku_grouping).toEqual({ ...auto, examples });
    await api.products.setTags("demo", "demo205bl", ["blue"]);
    await api.products.setTags("demo", "demo205gr", ["green"]);
    const file = path.join(root, PATHS.productsView);
    const stored = await readFile(file);
    const list = async (family_role: "parent" | "child" | "single") =>
      (await api.products.list("demo", { page: 1, pageSize: 0, filters: { family_role, parent_only: family_role === "parent" } })).rows;
    const parents = await list("parent");
    expect(parents).toMatchObject([{ product_id: "DEMO205", title: stem, variant_count: 2 }]);
    expect((await list("child")).map((r) => r.parent_sku)).toEqual(["DEMO205", "DEMO205"]);
    expect(await list("single")).toMatchObject([{ product_id: "SINGLE" }]);
    const detail = await api.products.get("demo", parents[0]!.handle);
    expect(detail.product).toMatchObject({ title: stem, skus: ["DEMO205BL", "DEMO205GR"], variant_count: 2,
      in_stock_variants: 1, price_min: 24, price_max: 32, compare_at_max: 40, tags: ["blue", "green"] });
    expect(detail.variants?.map((row) => row.sku)).toEqual(detail.product.skus);
    expect(await readFile(file)).toEqual(stored);
    const cleared = { ...auto, use_title_prefix: false, examples: [] };
    await api.projects.updateConfig("demo", { sku_grouping: cleared },
      { revision: saved.config_revision, dirty_paths, clear: ["sku_grouping.examples"] });
    expect((await api.projects.get("demo")).config.sku_grouping).toEqual(cleared);
    expect(JSON.parse(await readFile(sitePath, "utf8"))).toMatchObject({ sku_grouping: cleared, seo: before.config.seo });
    expect(await list("parent")).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 20_000);

it("resolves 10,000 active SKUs using the title stage in under one second", () => {
  const rows = Array.from({ length: 5000 }, (_, i) => [
    record("DEMO" + i + "BL", stem + " " + i + " - Blue"), record("DEMO" + i + "GR", stem + " " + i + " - Green"),
  ]).flat();
  const start = performance.now();
  const result = resolveSkuFamilies(rows, { ...auto, use_fallback_rule: true });
  expect(performance.now() - start).toBeLessThan(1000);
  expect(result.byReason.title_prefix).toBe(10_000);
  expect(result.groups).toHaveLength(5000);
});
