import { describe, expect, expectTypeOf, it } from "vitest";
import type {
  SkuFamilyBasis, SkuFamilyReason, SkuGroupingMode, SkuRuleSuggestionOptions, SkuUnmatchedKind, SkuUnmatchedReason,
} from "@siteindex/shared";
import type { ProductFilters, ProjectId, SiteIndexApi, SkuGroupingPreview, SkuRuleExample, SkuRuleSuggestionResult } from "../src/api";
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

  it("round-trips page discoveries separately from unmatched feed samples", () => {
    type Unmatched = NonNullable<SkuGroupingPreview["unmatched_samples"]>[number];
    expectTypeOf<SkuUnmatchedReason>().toEqualTypeOf<
      "single_product" | "no_rule_match" | "collision_skipped" | "grouping_off"
    >();
    expectTypeOf<SkuUnmatchedKind>().toEqualTypeOf<SkuUnmatchedReason | "page_discovered">();
    expectTypeOf<Unmatched["reason"]>().toEqualTypeOf<SkuUnmatchedReason>();
    expectTypeOf<Unmatched["kind"]>().toEqualTypeOf<SkuUnmatchedKind | undefined>();
    expectTypeOf<Unmatched["source"]>().toEqualTypeOf<"feed" | "page" | undefined>();
    expectTypeOf<SkuGroupingPreview["page_discovered"]>().toEqualTypeOf<number | undefined>();
    expectTypeOf<SkuGroupingPreview["page_discovered_samples"]>().toEqualTypeOf<
      { sku: string; title?: string }[] | undefined
    >();
    const preview: SkuGroupingPreview = {
      parents: 0, children: 0, samples: [],
      unmatched: 1,
      unmatched_samples: [
        { sku: "DMBF125CP", reason: "single_product", kind: "single_product", source: "feed" },
      ],
      page_discovered: 2,
      page_discovered_samples: [{ sku: "DMBF176CP", title: "示例商品" }, { sku: "DMBF203CP" }],
    };
    expect(JSON.parse(JSON.stringify(preview))).toStrictEqual(preview);
  });

  it("round-trips title matching and three example pairs including a manual exception", () => {
    expectTypeOf<SkuGroupingConfig["use_title_prefix"]>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<SkuGroupingConfig["examples"]>().toEqualTypeOf<SkuRuleExample[] | undefined>();
    const config: SkuGroupingConfig = {
      enabled: true, mode: "auto", rule: { type: "separator", value: "-" },
      use_title_prefix: true,
      examples: [
        { parent: "DEMO001CP", child: "DEMO001CP01B" },
        { parent: "DEMO002", child: "DEMO002-RED" },
        { parent: "DEMO003", child: "DEMO-LEGACY" },
      ],
    };
    expect(JSON.parse(JSON.stringify(config))).toStrictEqual(config);
  });

  it("includes manual and title evidence, family titles and suggested parents in previews", () => {
    type Sample = SkuGroupingPreview["samples"][number];
    type Unmatched = NonNullable<SkuGroupingPreview["unmatched_samples"]>[number];
    type Conflict = NonNullable<SkuGroupingPreview["conflicts"]>[number];
    expectTypeOf<SkuFamilyReason>().toEqualTypeOf<"parent_sku" | "item_group" | "same_page" | "rule">();
    expectTypeOf<SkuFamilyBasis>().toEqualTypeOf<SkuFamilyReason | "manual" | "title_prefix">();
    expectTypeOf<SkuGroupingPreview["by_reason"]>().toEqualTypeOf<Partial<Record<SkuFamilyBasis, number>> | undefined>();
    expectTypeOf<Sample["reason"]>().toEqualTypeOf<SkuFamilyReason | undefined>();
    expectTypeOf<Sample["basis"]>().toEqualTypeOf<SkuFamilyBasis | undefined>();
    expectTypeOf<Sample["title"]>().toEqualTypeOf<string | undefined>();
    expectTypeOf<Unmatched["title"]>().toEqualTypeOf<string | undefined>();
    expectTypeOf<Unmatched["suggested_parent"]>().toEqualTypeOf<string | undefined>();
    expectTypeOf<Conflict["chosen_reason"]>().toEqualTypeOf<SkuFamilyReason>();
    expectTypeOf<Conflict["chosen_basis"]>().toEqualTypeOf<SkuFamilyBasis | undefined>();
    const preview: SkuGroupingPreview = {
      parents: 2, children: 3, unmatched: 1,
      by_reason: { manual: 1, title_prefix: 2 },
      samples: [
        { parent: "DEMO003", children: ["DEMO-LEGACY"], basis: "manual" },
        { parent: "DEMO004", title: "示例商品", children: ["DEMO004BL", "DEMO004GR"], basis: "title_prefix" },
      ],
      conflicts: [
        { sku: "DEMO-LEGACY", chosen_parent: "DEMO003", chosen_reason: "rule", chosen_basis: "manual", rule_parent: "DEMO" },
      ],
      unmatched_samples: [
        { sku: "DEMO004X", title: "示例商品特别款", reason: "no_rule_match", suggested_parent: "DEMO004" },
      ],
    };
    expect(preview.by_reason?.manual).toBe(preview.samples[0]?.children.length);
    expect(preview.by_reason?.title_prefix).toBe(preview.samples[1]?.children.length);
    expect(preview.conflicts?.[0]?.chosen_basis).toBe(preview.samples[0]?.basis);
    expect(preview.unmatched_samples?.[0]?.suggested_parent).toBe(preview.samples[1]?.parent);
    expect(JSON.parse(JSON.stringify(preview))).toStrictEqual(preview);
  });

  it("distinguishes manual-only suggestions from multiple rule branches", () => {
    expectTypeOf<SkuRuleSuggestionResult["manual_only"]>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<SkuRuleSuggestionResult["manual_count"]>().toEqualTypeOf<number | undefined>();
    expectTypeOf<SkuRuleSuggestionResult["rule_branch_count"]>().toEqualTypeOf<number | undefined>();
    const manual: SkuRuleSuggestionResult = { ok: true, manual_only: true, manual_count: 1, rule_branch_count: 0 };
    const mixed: SkuRuleSuggestionResult = {
      ok: true, manual_only: false, manual_count: 1, rule_branch_count: 2,
      rule: { type: "regex", value: "^(?:(.+CP)[0-9]{2}[A-Z]|(.+)-[A-Z]+)$" },
    };
    expect(manual).not.toHaveProperty("rule");
    expect(JSON.parse(JSON.stringify([manual, mixed]))).toStrictEqual([manual, mixed]);
  });

  it("supports filtering products by parent, child or single role", () => {
    expectTypeOf<ProductFilters["family_role"]>().toEqualTypeOf<"parent" | "child" | "single" | undefined>();
    const filters: ProductFilters[] = [{}, { family_role: "parent" }, { family_role: "child" }, { family_role: "single" }];
    expect(filters.map(filter => filter.family_role)).toEqual([undefined, "parent", "child", "single"]);
  });

  it("supports legacy and incremental rule suggestions with serializable options and results", async () => {
    type SuggestRule = NonNullable<SkuApi["suggestRule"]>;
    expectTypeOf<SuggestRule>().toEqualTypeOf<
      (id: ProjectId, examples: SkuRuleExample[], options?: SkuRuleSuggestionOptions) => Promise<SkuRuleSuggestionResult>
    >();
    expectTypeOf<SkuRuleSuggestionOptions>().toEqualTypeOf<{
      mode?: SkuGroupingMode;
      existing_rule?: SkuGroupingRule;
      use_title_prefix?: boolean;
    }>();
    expectTypeOf<SkuRuleSuggestionResult["preserved_existing_rule"]>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<SkuRuleSuggestionResult["added_children"]>().toEqualTypeOf<number | undefined>();

    const examples = [{ parent: "DMBF125CP", child: "DMBF125CP01B" }];
    const options: SkuRuleSuggestionOptions = {
      mode: "auto", existing_rule: { type: "regex", value: "^(DMBF176CP)[0-9]{2}[A-Z]$" }, use_title_prefix: false,
    };
    const legacy: SuggestRule = async (_id: ProjectId, _examples: SkuRuleExample[]) => ({ ok: true });
    const suggestRule: SuggestRule = async (id, pairs, opts) => {
      if (!opts) return legacy(id, pairs);
      return { ok: true, preserved_existing_rule: !!opts.existing_rule, added_children: pairs.length };
    };
    expect(await suggestRule("demo", examples)).toStrictEqual({ ok: true });
    const result = await suggestRule("demo", examples, options);
    expect(result).toStrictEqual({ ok: true, preserved_existing_rule: true, added_children: 1 });
    expect(JSON.parse(JSON.stringify({ options, result }))).toStrictEqual({ options, result });
  });

  it("supports a suggested rule with a preview or a failure reason alone", () => {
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
