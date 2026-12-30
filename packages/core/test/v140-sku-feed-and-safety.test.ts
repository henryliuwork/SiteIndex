import type { SkuGroupingConfig, SkuRecord } from "@siteindex/shared";
import { expect, it } from "vitest";
import { parseFeed, toSnapshot } from "../src/crawl/gmc-feed";
import { previewSkuFamilies, resolveSkuFamilies, suggestSkuGroupingRule } from "../src/inventory/sku-families";
import { isPlausibleVariantStem, safeCommonSkuStem } from "../src/inventory/sku-family-title";
import { groupSkuIds } from "../src/inventory/sku-grouping";
import { productPageUrlKey } from "../src/products/url-identity";

const base_url = "https://shop.example.test";
const date = "2026-12-28";
const title = "Brand Recycled Plastic Double Suet Bird Feeders";
const auto: SkuGroupingConfig = { mode: "auto", enabled: true, use_title_prefix: true, use_fallback_rule: true,
  rule: { type: "separator", value: "-" } };
function record(sku: string, extra: Partial<SkuRecord> = {}): SkuRecord {
  return { sku, title: sku, product_id: sku, handle: sku.toLowerCase(), variant_title: null, url: base_url + "/" + sku,
    category: "demo", category_source: "feed", price: 10, compare_at_price: null, image_url: null, currency: "USD",
    status: "active", first_seen: date, last_seen: date, updated_at: date, ...extra };
}

it("keeps full numeric blocks, original case and configurable model boundaries", () => {
  expect(safeCommonSkuStem([])).toBe("");
  expect(safeCommonSkuStem(["DMBF125CP", "DMBF176CP"])).toBe("DMBF");
  expect(safeCommonSkuStem(["DMBF125CP01B", "dmbf125cp02G"])).toBe("DMBF125CP");
  expect(safeCommonSkuStem(["Demo-10", "DEMO-101"])).toBe("Demo");
  expect(isPlausibleVariantStem("DEMO", ["DEMO101", "DEMO308"])).toBe(false);
  expect(isPlausibleVariantStem("DMBF1", ["DMBF125CP", "DMBF176CP"])).toBe(false);
  expect(isPlausibleVariantStem("DMBF125CP", ["DMBF125CP", "DMBF125CP01B"])).toBe(false);
});

it.each([" ", " - "])("rejects different CP models and ordinary title tails with separator %j", (sep) => {
  const rows = [record("DMBF125CP", { title: title + sep + "Blue" }), record("DMBF176CP", { title: title + sep + "Green" })];
  const preview = previewSkuFamilies([...rows, record("DMBF1")], auto);
  expect(preview).toMatchObject({ parents: 0, unmatched: 3 });
  expect(preview.unmatched_samples?.every((row) => !row.suggested_parent)).toBe(true);
  expect(resolveSkuFamilies(rows, { ...auto, rule: { type: "regex", value: "^(.+)\\d{2}CP$" } }).groups).toEqual([]);
  const pair = (a: string, b: string) => resolveSkuFamilies([record("POST100BL", { title: title + sep + a, category: "" }),
    record("POST100GR", { title: title + sep + b, category: "uncategorized" })], auto);
  expect(pair("Wall Bracket", "Pole Mount").groups).toEqual([]);
  expect(pair("Red Hook For Garden Fence", "Blue Tray For Patio Rails").groups).toEqual([]);
  expect(pair("16 oz", "24 oz").byReason.title_prefix).toBe(2);
  expect(pair("2 count", "4 count").byReason.title_prefix).toBe(2);
  expect(pair("Left", "Right").byReason.title_prefix).toBe(2);
});

it("claims a page parent from Feed children while keeping independent pages separate", () => {
  const rows = [record("DMBF125CP", { source: "page", title }), record("DMBF125CP01B"), record("DMBF125CP02G"),
    record("DMBF176CP", { source: "page", title })];
  expect(previewSkuFamilies(rows, auto)).toMatchObject({
    parents: 1, children: 2, unmatched: 0, page_discovered: 1, page_discovered_samples: [{ sku: "DMBF176CP", title }],
    samples: [{ parent: "DMBF125CP", basis: "item_group", children: ["DMBF125CP01B", "DMBF125CP02G"] }],
  });
  const pages = Array.from({ length: 205 }, (_, i) => record("PAGE-" + i, { source: "page", product_id: "PAGE", url: base_url }));
  const preview = previewSkuFamilies(pages, auto);
  expect(preview).toMatchObject({ parents: 0, unmatched: 0, page_discovered: 205 });
  expect(preview.page_discovered_samples).toHaveLength(200);
  expect(previewSkuFamilies([record("DMBF125CP01B")], auto)).not.toHaveProperty("page_discovered");
});

it("allows explicit page bindings and page parents without using page rows as rule candidates", () => {
  const rows = [record("POST-100", { source: "page" }), record("POST-100-RED"), record("POST-100-BLU", { source: "page" })];
  const result = resolveSkuFamilies(rows, { ...auto, mode: "rule", rule: { type: "regex", value: "^(.+)-.+$", parent_source: "feed" } });
  expect(result.groups).toEqual([{ parent: "POST-100", children: ["POST-100-RED"] }]);
  expect(result.pageDiscovered.map((row) => row.sku)).toEqual(["POST-100-BLU"]);
  expect(result.unmatched).toEqual([]);
  expect(resolveSkuFamilies(rows, auto).parentByChild.get("POST-100-RED")).toBe("POST-100");
  const manual = resolveSkuFamilies(rows, { ...auto, examples: [{ parent: "POST-100", child: "POST-100-BLU" }] });
  expect(manual.reasonByChild.get("POST-100-BLU")).toBe("manual");
  expect(manual.pageDiscovered).toEqual([]);
  expect(resolveSkuFamilies([record("PAGE", { source: "page", parent_sku: "POST" })]).byReason.parent_sku).toBe(1);
});

it("parses explicit parents, group aliases, shared canonical links and Shopify IDs from Feed XML", () => {
  const items = [
    ["MOD100BL", "<g:item_group_id>MOD100</g:item_group_id>"],
    ["A01", "<parent_sku>MAIN</parent_sku>"], ["A02", "<configurable_sku>MAIN</configurable_sku>"],
    ["A03", "<master_sku>MAIN</master_sku>"], ["A04", "<parent_id>GROUP</parent_id>"],
    ["A05", "<g:item_groupid>GROUP</g:item_groupid>"],
    ["MOD200X01B", "<g:canonical_link>/garden?utm_source=test</g:canonical_link><g:color>Blue</g:color>"],
    ["MOD200X02G", "<g:canonical_link>/garden</g:canonical_link><g:color>Green</g:color>"],
    ["SET-X", "<g:canonical_link>/station</g:canonical_link>"], ["BOX-Y", "<g:canonical_link>/station</g:canonical_link>"],
    ["shopify_US_1234_567", ""], ["shopify_US_1234_890", ""],
  ];
  const xml = '<rss xmlns:g="http://shop.example.test/g"><channel>' + items.map(([id, tags]) =>
    "<item><g:id>" + id + "</g:id><link>/" + id + "</link><g:price>10 USD</g:price>" + tags + "</item>").join("") + "</channel></rss>";
  const { rows } = toSnapshot(parseFeed(xml), { base_url }, date);
  expect(rows.slice(1, 4).map((row) => row.parent_sku)).toEqual(["MAIN", "MAIN", "MAIN"]);
  expect(rows.slice(6, 8)).toMatchObject([{ product_id: "MOD200X", handle: "garden", variant_title: "Blue" },
    { product_id: "MOD200X", handle: "garden", variant_title: "Green" }]);
  const result = resolveSkuFamilies(rows.map((row) => record(row.sku, row)), auto);
  expect(Object.fromEntries(result.parentByChild)).toEqual({
    MOD100BL: "MOD100", A01: "MAIN", A02: "MAIN", A03: "MAIN", A04: "GROUP", A05: "GROUP",
    MOD200X01B: "MOD200X", MOD200X02G: "MOD200X", "SET-X": "station", "BOX-Y": "station",
    shopify_US_1234_567: "1234", shopify_US_1234_890: "1234",
  });
});

it("keeps routing parameters and strips only variant keys for same-page detection", () => {
  const page = base_url + "/item?product_id=42";
  for (const key of ["variation_id", "child_id", "simple_id", "oid", "v", "sku", "selected_size", "super_attribute[93]"]) {
    expect(productPageUrlKey(page + "&" + key + "=123")).toBe(page);
  }
  const result = resolveSkuFamilies([record("MOD125BL", { url: page + "&variation_id=1" }),
    record("MOD125GR", { url: page + "&super_attribute[93]=2" })], auto);
  expect(result.groups).toEqual([{ parent: "MOD125", children: ["MOD125BL", "MOD125GR"], reason: "same_page" }]);
});

it("uses historical parents, strict single child codes and variant attributes before title matching", () => {
  const rows = [record("MAIN", { status: "removed", source: "page", removed_reason: "superseded_by_feed" }),
    record("OTHER", { product_id: "MAIN" }), record("DEMO1223CP01B"), record("DEMO102CP1"),
    record("POST100BL", { title, attributes: { color: "Blue" } }), record("POST100GR", { title, variant_title: "Green" })];
  const result = resolveSkuFamilies(rows, { ...auto, use_title_prefix: false });
  expect(result.byReason.item_group).toBe(5);
  expect(Object.fromEntries(result.parentByChild)).toEqual({
    OTHER: "MAIN", DEMO1223CP01B: "DEMO1223CP", DEMO102CP1: "DEMO102CP", POST100BL: "POST100", POST100GR: "POST100",
  });
  expect(result.unmatched).toEqual([]);
});

it("adds a structured branch without losing an existing CP family or splitting a single product", () => {
  const rows = ["DMBF125CP01B", "DMBF125CP02G", "HB-100-RED", "HB-100-BLU", "HB-100-GRN", "SOLO-FEEDER-XL"].map((sku) => record(sku));
  const existing_rule = { type: "regex", value: "^([A-Za-z]{2,8}\\d{2,5}CP)\\d{2}[A-Za-z]$" } as const;
  const pairs = [{ parent: "HB-100", child: "HB-100-RED" }];
  const suggestion = suggestSkuGroupingRule(rows, pairs, { existing_rule, mode: "auto" });
  expect(suggestion).toMatchObject({ ok: true, preserved_existing_rule: true, rule_branch_count: 2,
    added_children: 3, preview: { mode: "auto", unmatched: 1, by_reason: { item_group: 2, manual: 1, rule: 2 } } });
  expect(suggestion.rule?.value).toContain("([A-Za-z]{2,8}-\\d{2,5})");
  expect(Object.fromEntries(groupSkuIds(rows.map((row) => row.sku), suggestion.rule!).parentByChild)).toEqual({
    DMBF125CP01B: "DMBF125CP", DMBF125CP02G: "DMBF125CP", "HB-100-RED": "HB-100", "HB-100-BLU": "HB-100", "HB-100-GRN": "HB-100",
  });
  const rule = { type: "regex", value: "^(.+)-[A-Z]+$" } as const;
  expect(resolveSkuFamilies(rows, { ...auto, rule }).unmatched).toEqual(["SOLO-FEEDER-XL"]);
  expect(resolveSkuFamilies(rows, { ...auto, rule, mode: "rule" }).parentByChild.get("SOLO-FEEDER-XL")).toBe("SOLO-FEEDER");
});

it("keeps nested alternatives and ignores conflicting, page-only and invalid old branches", () => {
  const rows = [record("KIT-RED"), record("KIT-BLU"), record("HB-100-RED"), record("PAGE-X", { source: "page" }),
    record("BAD-X", { parent_sku: "EXPLICIT" })];
  const pairs = [{ parent: "HB-100", child: "HB-100-RED" }];
  const existing_rule = { type: "regex", value: "^(?:(KIT)-(?:RED|BLU)|(HB)-100-RED|(BAD)-X|(PAGE)-X)$" } as const;
  const result = suggestSkuGroupingRule(rows, pairs, { existing_rule, mode: "rule" });
  expect(result).toMatchObject({ preserved_existing_rule: true, rule_branch_count: 2, preview: { mode: "rule", children: 3 } });
  expect(result.rule?.value).toContain("(KIT)-(?:RED|BLU)");
  expect(suggestSkuGroupingRule(rows, pairs, { existing_rule: { type: "regex", value: "[" } }))
    .toMatchObject({ ok: true, rule_branch_count: 1, added_children: 1 });
});
