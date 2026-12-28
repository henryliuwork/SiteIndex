import { describe, expect, expectTypeOf, it } from "vitest";
import type { ProjectId, SiteIndexApi, SkuGroupingPreview, SkuRuleExample, SkuRuleSuggestionResult } from "../src/api";
import type { SiteConfig, SkuGroupingConfig, SkuGroupingRule } from "../src/models";

type SkuApi = NonNullable<SiteIndexApi["sku"]>;

describe("SKU grouping preview contract", () => {
  it("preserves legacy regex rules and represents an explicit real feed parent", () => {
    const legacy: SkuGroupingRule = { type: "regex", value: "^(.+CP).+$" };
    const realParent: SkuGroupingRule = { ...legacy, parent_source: "feed" };
    const derived: SkuGroupingRule = { ...legacy, parent_source: "derived" };
    const insensitive: SkuGroupingRule = { ...realParent, case_insensitive: true };

    expect(legacy).not.toHaveProperty("parent_source");
    expect(legacy).not.toHaveProperty("case_insensitive");
    expect(JSON.parse(JSON.stringify(realParent))).toEqual({
      type: "regex", value: "^(.+CP).+$", parent_source: "feed",
    });
    expect(derived.parent_source).toBe("derived");
    expect(insensitive.case_insensitive).toBe(true);
  });

  it("keeps collision reports optional for existing consumers", () => {
    const legacyPreview: SkuGroupingPreview = {
      parents: 0,
      children: 0,
      samples: [],
      unmatched: 3,
    };
    const previewWithReport: SkuGroupingPreview = {
      ...legacyPreview,
      collisions: [{ parent: "BASE", children: ["BASE-BLUE", "BASE-RED"] }],
    };

    expect(legacyPreview).not.toHaveProperty("collisions");
    expect(previewWithReport.collisions).toEqual([
      { parent: "BASE", children: ["BASE-BLUE", "BASE-RED"] },
    ]);
  });

  it("accepts legacy configs, samples and bridges without the family methods", async () => {
    const config: SkuGroupingConfig = { enabled: true, rule: { type: "separator", value: "-" } };
    const sample = { parent: "DEMO", children: ["DEMO-A", "DEMO-B"] };
    const legacy: SkuApi = {
      previewGrouping: async () => ({ parents: 1, children: 2, samples: [sample], unmatched: 0 }),
    };

    expectTypeOf<SiteConfig["sku_grouping"]>().toEqualTypeOf<SkuGroupingConfig | undefined>();
    expectTypeOf(config.enabled).toEqualTypeOf<boolean>();
    expectTypeOf(config.rule).toEqualTypeOf<SkuGroupingRule>();
    expect(legacy.previewFamilies).toBeUndefined();
    expect(legacy.suggestRule).toBeUndefined();
    const preview = await legacy.previewGrouping("demo", config.rule);
    expect(preview.samples[0]).toEqual(sample);
    expect(preview.mode).toBeUndefined();
  });

  it("preserves family evidence, unmatched samples and conflicts in the preview payload", async () => {
    expectTypeOf<NonNullable<SkuApi["previewFamilies"]>>().toEqualTypeOf<
      (id: ProjectId, config: SkuGroupingConfig) => Promise<SkuGroupingPreview>
    >();
    const previewFamilies: SkuApi["previewFamilies"] = async (_id, config) => ({
      mode: config.mode,
      parents: 1,
      children: 2,
      by_reason: { item_group: 2 },
      samples: [{ parent: "DEMO-GROUP", children: ["DEMO-A", "DEMO-B"], reason: "item_group" }],
      unmatched: 2,
      unmatched_samples: [
        { sku: "DEMO1", title: "示例单品", reason: "single_product" },
        { sku: "DEMO2", reason: "no_rule_match" },
      ],
      conflicts: config.use_fallback_rule ? [
        { sku: "DEMO-A", chosen_parent: "DEMO-GROUP", chosen_reason: "item_group", rule_parent: "DEMO" },
        { sku: "DEMO-B", chosen_parent: "DEMO-GROUP", chosen_reason: "item_group", rule_parent: "DEMO" },
      ] : [],
    });
    const preview = await previewFamilies("demo", {
      enabled: true, mode: "auto", rule: { type: "separator", value: "-" }, use_fallback_rule: true,
    });
    expect(preview.mode).toBe("auto");
    expect(preview.by_reason?.item_group).toBe(preview.children);
    expect(preview.conflicts?.[0]?.chosen_reason).toBe(preview.samples[0]?.reason);
    expect(preview.unmatched_samples).toHaveLength(preview.unmatched);
    expect(JSON.parse(JSON.stringify(preview))).toStrictEqual(preview);
  });

  it("supports a suggested rule with a preview or a failure reason alone", () => {
    expectTypeOf<NonNullable<SkuApi["suggestRule"]>>().toEqualTypeOf<
      (id: ProjectId, examples: SkuRuleExample[]) => Promise<SkuRuleSuggestionResult>
    >();
    const example: SkuRuleExample = { parent: "DEMO", child: "DEMO-A" };
    const success: SkuRuleSuggestionResult = {
      ok: true,
      rule: { type: "regex", value: "^(.+)-[A-Za-z]$", parent_source: "auto" },
      summary: "去掉末尾的连字符和一个字母",
      preview: {
        mode: "rule", parents: 1, children: 1, unmatched: 0, by_reason: { rule: 1 },
        samples: [{ parent: example.parent, children: [example.child], reason: "rule" }],
      },
    };
    const failure: SkuRuleSuggestionResult = { ok: false, reason: "示例没有共同前缀" };
    expect(success.preview?.samples[0]?.children).toContain(example.child);
    expect(failure.reason).toBeTruthy();
    expect(failure.rule).toBeUndefined();
  });
});
