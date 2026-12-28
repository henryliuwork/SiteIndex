import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PATHS, type SiteConfig, type SkuGroupingConfig, type SkuRecord } from "@siteindex/shared";
import { expect, it } from "vitest";
import fixture from "../../../fixtures/inputs/v120-sku-families.json";
import { buildViews, createCoreService, previewSkuFamilies, resolveGroupingMode, resolveSkuFamilies, suggestSkuGroupingRule } from "../src";
import { groupSkuIds } from "../src/inventory/sku-grouping";
import { runMediaJob } from "../src/jobs/media";
import { generateTodoRuleFindings } from "../src/todos/rule-generation";

const date = "2026-12-28";
function record(sku: string, extra: Partial<SkuRecord> = {}): SkuRecord {
  return { sku, product_id: sku, handle: sku.toLowerCase(), title: sku, variant_title: null,
    url: "https://shop.example.test/" + sku, price: 20, compare_at_price: null, currency: "USD",
    category: "demo", category_source: "feed", image_url: "https://shop.example.test/demo.jpg",
    status: "active", first_seen: date, last_seen: date, updated_at: date, ...extra };
}
const rows = fixture.map((row) => record(row.sku, { ...row, status: row.status === "removed" ? "removed" : "active" }));
const rule = { type: "regex", value: "^(.+CP)\\d{2}[A-Za-z]$", parent_source: "auto" } as const;
const auto: SkuGroupingConfig = { enabled: true, mode: "auto", rule, use_fallback_rule: true };

it.each([
  ["DEMO001CP", "DEMO001CP01B"], ["ABC", "ABC-RED-L"], ["10025", "10025-1"], ["DEMO", "demo-01"],
])("restores %s from %s including a real parent", (parent, child) => {
  const result = suggestSkuGroupingRule([record(parent), record(child)], [{ parent, child }]);
  expect(result.ok).toBe(true);
  expect(result.rule).toMatchObject({ type: "regex", parent_source: "auto" });
  if (!child.startsWith(parent)) expect(result.rule).toHaveProperty("case_insensitive", true);
  expect(groupSkuIds([parent, child], result.rule!).parentByChild.get(child)).toBe(parent);
  expect(result.preview?.children).toBe(1);
});

it("generalizes joint examples and rejects incompatible input", () => {
  const pairs = [{ parent: "DEMO001CP", child: "DEMO001CP01B" }, { parent: "DEMO002CP", child: "DEMO002CP123AB" }];
  const suggestion = suggestSkuGroupingRule(rows, pairs);
  expect(suggestion.ok).toBe(true);
  const grouped = groupSkuIds([...pairs.map((p) => p.child), "DEMO003CP42C"], suggestion.rule!);
  for (const pair of pairs) expect(grouped.parentByChild.get(pair.child)).toBe(pair.parent);
  expect(grouped.parentByChild.get("DEMO003CP42C")).toBe("DEMO003CP");
  for (const examples of [[], [{ parent: "", child: "ABC" }], [{ parent: "ABC", child: "ABC" }],
    [{ parent: "ABC", child: "ABC-1" }, { parent: "AB", child: "ABC-1" }]]) {
    expect(suggestSkuGroupingRule(rows, examples)).toMatchObject({ ok: false, reason: expect.any(String) });
  }
  expect(suggestSkuGroupingRule(rows, [{ parent: "ABC", child: "DEF" }])).toMatchObject({ ok: true, manual_only: true });
});

it("resolves structured evidence before optional rules and explains each decision", () => {
  const result = resolveSkuFamilies([...rows].reverse(), auto);
  expect(result.groups).toEqual([
    { parent: "DEMO-EXPLICIT", children: ["DEMO-VAR", "DEMO001CP01B"], reason: "parent_sku" },
    { parent: "DEMO-GMC", children: ["DEMO-A", "DEMO-B"], reason: "item_group" },
    { parent: "DEMO-REAL", children: ["BLUE", "RED"], reason: "item_group" },
    { parent: "DEMO002CP", children: ["DEMO002CP01A", "DEMO002CP02B"], reason: "item_group" },
    { parent: "PAGE", children: ["PAGE_A", "PAGE_B"], reason: "same_page" },
    { parent: "demo-page", children: ["A1", "B2"], reason: "same_page" },
  ]);
  expect(previewSkuFamilies(rows, auto)).toEqual({
    mode: "auto", parents: 6, children: 12, unmatched: 1, collisions: [],
    samples: result.groups.map((group) => ({ ...group, basis: group.reason })),
    by_reason: { parent_sku: 2, item_group: 6, same_page: 4, rule: 0 },
    conflicts: [{ sku: "DEMO001CP01B", chosen_parent: "DEMO-EXPLICIT", chosen_reason: "parent_sku", rule_parent: "DEMO001CP" }],
    unmatched_samples: [{ sku: "SINGLE", title: "SINGLE", reason: "no_rule_match" }],
  });
  const plain = resolveSkuFamilies(rows, { ...auto, use_fallback_rule: false });
  expect(plain.groups).toEqual(result.groups);
  expect(plain.unmatched).toEqual(["SINGLE"]);
  expect(plain.unmatchedSamples.every((sample) => sample.reason === "single_product")).toBe(true);
  expect(plain.conflicts).toEqual([]);
});

it("keeps legacy rule output and distinguishes explicit off from legacy", () => {
  const config = { enabled: true, rule: { type: "separator", value: "-" } } as const;
  const input = [...rows, record("DEMO"), record("OTHER-1"), record("OTHER-2")];
  const ids = input.filter((r) => r.status === "active").map((r) => r.sku);
  const old = groupSkuIds(ids, config.rule);
  for (const mode of [undefined, "rule"] as const) {
    const { groups, collisions, unmatched, parentByChild, unmatchedSamples } = resolveSkuFamilies(input, { ...config, mode });
    expect(groups.every((group) => group.reason === "rule")).toBe(true);
    expect(previewSkuFamilies(input, { ...config, mode }).samples[0]?.reason).toBe("rule");
    expect(JSON.stringify({ groups, collisions, unmatched })).toBe(JSON.stringify({
      groups: old.groups, collisions: old.collisions, unmatched: old.unmatched,
    }));
    expect([...parentByChild]).toEqual([...old.parentByChild]);
    expect(unmatchedSamples.find((s) => s.sku === "DEMO-A")?.reason).toBe("collision_skipped");
  }
  expect(resolveGroupingMode(null)).toBe("legacy_off");
  expect(resolveSkuFamilies(input, { ...config, enabled: false }).groups).toHaveLength(1);
  expect(resolveSkuFamilies(input, { ...config, mode: "off" })).toMatchObject({
    groups: [], unmatched: ids.sort(), unmatchedSamples: ids.map((sku) => ({ sku, reason: "grouping_off" })),
  });
});

it("uses real parent rows, applies fallback only to remaining rows and caps preview samples", () => {
  const input = [record("REAL", { product_id: "other" }), record("VAR", { product_id: " REAL " }),
    record("PAGE"), record("PAGE-1", { url: "https://shop.example.test/PAGE" }),
    record("SOLO"), record("SOLO-1")];
  const config = { ...auto, rule: { type: "separator", value: "-" } } as const;
  const result = resolveSkuFamilies(input, config);
  expect(result.groups).toEqual([{ parent: "PAGE", children: ["PAGE-1"], reason: "same_page" },
    { parent: "REAL", children: ["VAR"], reason: "item_group" }]);
  expect(result.collisions).toEqual([{ parent: "SOLO", children: ["SOLO-1"] }]);
  expect(result.unmatchedSamples.map((s) => s.reason)).toEqual(["collision_skipped", "collision_skipped"]);
  const extra = Array.from({ length: 25 }, (_, i) => [record("X" + i, { parent_sku: "DEMO" }),
    record("Y" + i, { parent_sku: "F" + i }), record("Z" + i)]).flat();
  const preview = previewSkuFamilies(extra, auto);
  expect(preview.samples).toHaveLength(26);
  expect(preview.samples[0]?.children).toHaveLength(20);
  expect(preview.unmatched_samples).toHaveLength(25);
});

it("shares the mixed families across queries, persisted views, media and mode changes", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "demo-families-"));
  try {
    await cp(path.resolve("fixtures/expected/project"), root, { recursive: true });
    const sitePath = path.join(root, PATHS.site);
    const site: SiteConfig = JSON.parse(await readFile(sitePath, "utf8"));
    site.sku_grouping = auto;
    const latest = rows.filter((row) => row.status === "active").map(({ sku }) => ({
      sku, stock_status: sku === "RED" ? "out_of_stock" as const : "in_stock" as const,
      qty: null, since: date, checked_at: date + "T00:00:00Z",
    }));
    const jsonl = (file: string, data: object[]) => writeFile(path.join(root, file), data.map((r) => JSON.stringify(r)).join("\n") + "\n");
    await writeFile(sitePath, JSON.stringify(site));
    await jsonl(PATHS.skus, rows);
    await jsonl(PATHS.inventoryLatest, latest);
    await buildViews(root, { date });
    const stockPath = path.join(root, PATHS.skuStockView);
    const stored = (await readFile(stockPath, "utf8")).trim().split("\n").map((s) => JSON.parse(s) as { sku: string; parent_sku?: string });
    const api = createCoreService({ resolveProject: () => root, deviceId: "demo", cacheDir: path.join(root, "cache") });
    const query = { page: 1, pageSize: 0, filters: { parent_only: true } };
    const expected = resolveSkuFamilies(rows, auto);
    const parents = expected.groups.map((group) => group.parent);
    expect(await api.sku.previewFamilies("demo", auto)).toEqual(previewSkuFamilies(rows, auto));
    expect((await api.sku.suggestRule("demo", [{ parent: "DEMO002CP", child: "DEMO002CP01A" }])).ok).toBe(true);
    const products = (await api.products.list("demo", query)).rows.filter((r) => r.row_kind === "parent");
    const stock = (await api.inventory.listSkus("demo", query)).rows.filter((r) => r.is_parent);
    const edm = (await api.edm.candidates("demo", { parent_only: true, stock: "any" })).data!.rows;
    expect(products.map((r) => r.product_id).sort()).toEqual(parents);
    expect(stock.map((r) => r.sku).sort()).toEqual(parents);
    expect(edm.map((r) => r.sku).sort()).toEqual([...parents, "SINGLE"].sort());
    for (const { parent, children } of expected.groups) {
      expect(stored.filter((r) => r.parent_sku === parent).map((r) => r.sku)).toEqual(children);
      expect(products.find((r) => r.product_id === parent)?.skus.filter((id) => id !== parent)).toEqual(children);
      expect(stock.find((r) => r.sku === parent)?.children_count).toBe(children.length);
      expect(edm.find((r) => r.sku === parent)).toMatchObject({ skus: children });
      expect((await api.products.groupFamily("demo", parent)).data).toMatchObject({ role: "parent", child_skus: children });
      for (const child of children) {
        expect((await api.products.groupFamily("demo", child)).data).toMatchObject({ parent_sku: parent, child_skus: children });
        expect((await api.inventory.listSkus("demo", { ...query, search: child })).rows.some((r) => r.sku === parent)).toBe(true);
      }
    }
    expect(products.find((r) => r.product_id === "DEMO-REAL")).toMatchObject({
      price_min: 25, price_max: 35, variant_count: 2, in_stock_variants: 1, stock_status: "in_stock",
    });
    expect((await api.products.get("demo", "page_a")).variants?.map((r) => r.sku)).toEqual(["PAGE_A", "PAGE_B"]);
    expect((await api.inventory.summary("demo")).product_management?.total_rows).toBe(7);
    const media = await runMediaJob({ runId: "demo", checkpointPath: path.join(root, "demo.json"),
      mediaLedgerPath: path.join(root, PATHS.skuMedia), mediaLedger: [], skus: rows, latest, config: site,
      requestedSkus: parents, date });
    expect(media.media_results.map((r) => [r.sku, r.status])).toEqual(parents.map((parent) => [parent, "recorded"]));

    // 切换后不重建视图，确保旧父项不会被再次采用。
    for (const mode of ["off", "rule", undefined] as const) {
      site.sku_grouping = { ...auto, mode, enabled: false };
      await writeFile(sitePath, JSON.stringify(site));
      api.invalidate(root);
      const ids = resolveSkuFamilies(rows, site.sku_grouping).groups.map((g) => g.parent);
      expect((await api.products.list("demo", query)).rows.filter((r) => r.row_kind === "parent").map((r) => r.product_id).sort()).toEqual(ids);
      expect((await api.inventory.listSkus("demo", query)).rows.filter((r) => r.is_parent).map((r) => r.sku).sort()).toEqual(ids);
      const candidates = (await api.edm.candidates("demo", { parent_only: true, stock: "any" })).data!.rows;
      expect(candidates.filter((r) => ids.includes(r.sku)).map((r) => r.sku).sort()).toEqual(ids);
      if (mode === "off") expect(candidates).toHaveLength(latest.length);
    }
    await buildViews(root, { date });
    expect(await readFile(stockPath, "utf8")).not.toContain("parent_sku");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 20_000);

it("only creates collision todos for unclaimed fallback children", () => {
  const collected_at = date + "T00:00:00Z";
  const empty = { status: "complete", collected_at, rows: [] } as const;
  const config: SkuGroupingConfig = { ...auto, rule: { type: "separator", value: "-" } };
  const input = [...rows, record("DEMO"), record("OTHER"), record("OTHER-1")];
  const result = generateTodoRuleFindings({
    observed_at: collected_at, seo_issues: empty, runs: empty, inventory_events: empty, inventory_latest: empty,
    edm_candidates: empty, site: { ...empty, rows: [{ sku_grouping: config }] }, skus: { ...empty, rows: input },
  });
  expect(result.findings.filter((f) => f.rule_id === "inventory.sku_grouping_collision").map((f) => f.subject.key)).toEqual(["OTHER"]);
});

it("resolves 10,000 active SKUs in less than one second", () => {
  const input = Array.from({ length: 10_000 }, (_, i) => record("DEMO" + Math.floor(i / 2) + "-" + i % 2,
    { url: "https://shop.example.test/p/" + Math.floor(i / 2) }));
  const start = performance.now();
  const result = resolveSkuFamilies(input, auto);
  expect(performance.now() - start).toBeLessThan(1000);
  expect(result.parentByChild.size).toBe(10_000);
});
