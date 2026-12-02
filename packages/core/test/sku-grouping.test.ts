import { readFile } from "node:fs/promises";
import path from "node:path";
import type { SkuGroupingRule } from "@siteindex/shared";
import { describe, expect, it } from "vitest";
import { groupSkuIds, previewSkuGrouping, SkuGroupingRuleError } from "../src/inventory/sku-grouping";

const GROUPING_FIXTURE = path.resolve(process.cwd(), "fixtures/sku-grouping/193-skus.json");
const collisionRuleCases: { name: string; skus: string[]; rule: SkuGroupingRule; children: string[] }[] = [
  {
    name: "suffix",
    skus: ["DEMO001A", "DEMO001A01"],
    rule: { type: "suffix", value: "01" },
    children: ["DEMO001A01"],
  },
  {
    name: "separator",
    skus: ["DEMO001A", "DEMO001A-02", "DEMO001A-01"],
    rule: { type: "separator", value: "-" },
    children: ["DEMO001A-01", "DEMO001A-02"],
  },
  {
    name: "regex",
    skus: ["DEMO001A", "DEMO001A02", "DEMO001A01"],
    rule: { type: "regex", value: "^(.+?)\\d{1,3}$" },
    children: ["DEMO001A01", "DEMO001A02"],
  },
];

describe("deterministic SKU grouping", () => {
  it("removes a literal suffix and de-duplicates repeated feed IDs", () => {
    const result = groupSkuIds(["MUG-G", "MUG-G", "OTHER"], { type: "suffix", value: "-G" });
    expect(result.groups).toEqual([{ parent: "MUG", children: ["MUG-G"] }]);
    expect(result.unmatched).toEqual(["OTHER"]);
  });

  it("groups on the last configured separator", () => {
    const result = groupSkuIds(["FAM-B-RED", "FAM-A-BLUE", "FAM-A-RED"], { type: "separator", value: "-" });
    expect(result.groups).toEqual([
      { parent: "FAM-A", children: ["FAM-A-BLUE", "FAM-A-RED"] },
      { parent: "FAM-B", children: ["FAM-B-RED"] },
    ]);
    expect(result.unmatched).toEqual([]);
  });

  it("uses the first regex capture and produces the same order for any input order", () => {
    const rule: SkuGroupingRule = { type: "regex", value: "^(.+?)-([A-Z]+)$" };
    const input = ["Z-RED", "A-BLUE", "A-RED", "Z-BLUE"];
    const expected = groupSkuIds(input, rule);
    expect(groupSkuIds([...input].reverse(), rule)).toEqual(expected);
    expect(groupSkuIds(input, rule)).toEqual(expected);
    expect(expected.groups).toEqual([
      { parent: "A", children: ["A-BLUE", "A-RED"] },
      { parent: "Z", children: ["Z-BLUE", "Z-RED"] },
    ]);
  });

  it("keeps a single-child relationship without creating a stock entity", () => {
    const result = groupSkuIds(["SOLO-G"], { type: "suffix", value: "-G" });
    expect(result.groups).toEqual([{ parent: "SOLO", children: ["SOLO-G"] }]);
    expect([...result.parentByChild]).toEqual([["SOLO-G", "SOLO"]]);
    expect(result.unmatched).toEqual([]);
  });

  it("counts empty and unmatched IDs without making a group", () => {
    expect(previewSkuGrouping(["", "PLAIN", "NO-SUFFIX"], { type: "suffix", value: "-G" })).toEqual({
      parents: 0,
      children: 0,
      samples: [],
      unmatched: 3,
    });
  });

  it("omits the collisions field when all rule-derived parents are synthetic", () => {
    const preview = previewSkuGrouping(
      ["DEMO001A01", "DEMO001A02"],
      { type: "regex", value: "^(.+?)\\d{1,3}$" },
    );

    expect(preview).toMatchObject({ parents: 1, children: 2, unmatched: 0 });
    expect(preview.collisions).toBeUndefined();
  });

  it("reports a single feed-parent collision without changing grouping", () => {
    const preview = previewSkuGrouping(
      ["DEMO001A", "DEMO001A02", "DEMO001A01"],
      { type: "regex", value: "^(.+?)\\d{1,3}$" },
    );

    expect(preview).toMatchObject({
      parents: 0,
      children: 0,
      unmatched: 3,
      collisions: [{ parent: "DEMO001A", children: ["DEMO001A01", "DEMO001A02"] }],
    });
  });

  it("sorts multiple colliding parents and children with compareKeys", () => {
    const preview = previewSkuGrouping(
      ["DEMO002B02", "DEMO001A02", "DEMO002B", "DEMO001A01", "DEMO001A", "DEMO002B01"],
      { type: "regex", value: "^(.+?)\\d{1,3}$" },
    );

    expect(preview.collisions).toEqual([
      { parent: "DEMO001A", children: ["DEMO001A01", "DEMO001A02"] },
      { parent: "DEMO002B", children: ["DEMO002B01", "DEMO002B02"] },
    ]);
    expect(preview).toMatchObject({ parents: 0, children: 0, unmatched: 6 });
  });

  it.each(collisionRuleCases)("reports collisions for the $name rule", ({ skus, rule, children }) => {
    const preview = previewSkuGrouping(skus, rule);

    expect(preview.collisions).toEqual([{ parent: "DEMO001A", children }]);
  });

  it("groups only existing feed parents in explicit feed mode", () => {
    const rule: SkuGroupingRule = { type: "regex", value: "^(.*CP)\\d+$", parent_source: "feed" };
    const result = groupSkuIds(["DEMO001CP", "DEMO001CP01", "DEMO001CP02", "MISSINGCP01"], rule);
    expect(result.groups).toEqual([{ parent: "DEMO001CP", children: ["DEMO001CP01", "DEMO001CP02"] }]);
    expect(result.collisions).toEqual([]);
    expect(result.unmatched).toEqual(["DEMO001CP", "MISSINGCP01"]);
  });

  it("matches a unique real parent case-insensitively and preserves feed SKU spelling", () => {
    const rule: SkuGroupingRule = {
      type: "regex", value: "^(.*cp)\\d+$", parent_source: "feed", case_insensitive: true,
    };
    const result = groupSkuIds(["DEMO123CP02", "demo123cp", "DEMO123CP01"], rule);

    expect(result.groups).toEqual([{ parent: "demo123cp", children: ["DEMO123CP01", "DEMO123CP02"] }]);
    expect([...result.parentByChild]).toEqual([
      ["DEMO123CP01", "demo123cp"],
      ["DEMO123CP02", "demo123cp"],
    ]);
    expect(result.unmatched).toEqual(["demo123cp"]);
  });

  it("reports ambiguous case-folded feed parents instead of selecting one", () => {
    const rule: SkuGroupingRule = {
      type: "regex", value: "^(.*cp)\\d+$", parent_source: "feed", case_insensitive: true,
    };
    const input = ["demo123cp", "DEMO123CP01", "DEMO123CP"];
    const result = groupSkuIds(input, rule);

    expect(result.groups).toEqual([]);
    expect(result.collisions).toEqual([
      { parent: "DEMO123CP", children: ["DEMO123CP01"] },
      { parent: "demo123cp", children: ["DEMO123CP01"] },
    ]);
    expect(result.unmatched).toEqual(["DEMO123CP", "DEMO123CP01", "demo123cp"]);
    expect(groupSkuIds([...input].reverse(), rule)).toEqual(result);
  });

  it("merges case-folded derived candidates deterministically while keeping child identities", () => {
    const rule: SkuGroupingRule = { type: "regex", value: "^(.*cp)\\d+$", case_insensitive: true };
    const result = groupSkuIds(["demo123cp02", "DEMO123CP01"], rule);

    expect(result.groups).toEqual([{ parent: "DEMO123CP", children: ["DEMO123CP01", "demo123cp02"] }]);
    expect([...result.parentByChild]).toEqual([
      ["DEMO123CP01", "DEMO123CP"],
      ["demo123cp02", "DEMO123CP"],
    ]);
  });

  it("auto mode uses unique real parent when present and falls back to virtual parent when absent", () => {
    const rule: SkuGroupingRule = {
      type: "regex", value: "^(.+CP)(.+)$", parent_source: "auto", case_insensitive: true,
    };
    const result = groupSkuIds(["demo123cp", "DEMO123CP01", "DEMO123CP02", "DEMO200CP34", "DEMO200CP177"], rule);

    expect(result.groups).toEqual([
      { parent: "DEMO200CP", children: ["DEMO200CP177", "DEMO200CP34"] },
      { parent: "demo123cp", children: ["DEMO123CP01", "DEMO123CP02"] },
    ]);
    expect(result.collisions).toEqual([]);
    expect(result.unmatched).toEqual(["demo123cp"]);
  });

  it("auto mode still reports ambiguous case-folded real feed parents as collisions", () => {
    const rule: SkuGroupingRule = {
      type: "regex", value: "^(.+CP)(.+)$", parent_source: "auto", case_insensitive: true,
    };
    const result = groupSkuIds(["demo123cp", "DEMO123CP", "DEMO123CP01"], rule);

    expect(result.groups).toEqual([]);
    expect(result.collisions).toEqual([
      { parent: "DEMO123CP", children: ["DEMO123CP01"] },
      { parent: "demo123cp", children: ["DEMO123CP01"] },
    ]);
  });

  it("keeps legacy regex matching case-sensitive when the option is omitted or false", () => {
    const input = ["DEMO123CP01"];
    const omitted = groupSkuIds(input, { type: "regex", value: "^(.*cp)\\d+$" });
    const explicitFalse = groupSkuIds(input, { type: "regex", value: "^(.*cp)\\d+$", case_insensitive: false });

    expect(omitted).toEqual(explicitFalse);
    expect(omitted.groups).toEqual([]);
    expect(omitted.unmatched).toEqual(input);
  });

  it("treats a derived parent that already exists as a real SKU as a collision", () => {
    const result = groupSkuIds(["BASE-RED", "BASE-BLUE", "BASE"], { type: "separator", value: "-" });
    expect(result.groups).toEqual([]);
    expect(result.unmatched).toEqual(["BASE", "BASE-BLUE", "BASE-RED"]);
  });

  it("rejects empty values and malformed regular expressions", () => {
    expect(() => groupSkuIds(["SKU-A"], { type: "separator", value: " " })).toThrow(SkuGroupingRuleError);
    expect(() => groupSkuIds(["SKU-A"], { type: "regex", value: "[" })).toThrow("正则表达式语法无效。");
  });

  it("groups a fictional 193-SKU feed deterministically and bounds preview samples", async () => {
    const fixture = JSON.parse(await readFile(GROUPING_FIXTURE, "utf8")) as { skus: string[] };
    expect(fixture.skus).toHaveLength(193);
    const rule: SkuGroupingRule = { type: "regex", value: "^(.+)-[A-Z]+$" };
    const preview = previewSkuGrouping(fixture.skus, rule);
    expect(preview).toMatchObject({ parents: 64, children: 192, unmatched: 1 });
    expect(preview.samples).toHaveLength(20);
    expect(preview.samples[0]).toEqual({
      parent: "SAMPLE-001",
      children: ["SAMPLE-001-BLUE", "SAMPLE-001-GREEN", "SAMPLE-001-RED"],
    });
    expect(previewSkuGrouping([...fixture.skus].reverse(), rule)).toEqual(preview);
  });
});
