import { describe, expect, it } from "vitest";
import { createSkuMock } from "../sku";
import { recommendedSkuGroupingPattern, trailingNumberPattern } from "../../pages/project-settings-config/sku-grouping-presets";
import { simpleSkuGroupingRuleForSetting } from "../../pages/project-settings-config/sku-grouping-presets";

describe("SKU 分组预览 mock", () => {
  it("用 DEMO001 和 DEMO001CP01 展示两个预设的预览差异", async () => {
    const mock = createSkuMock();
    const legacy = await mock.previewGrouping("demo", { type: "regex", value: trailingNumberPattern });
    const recommended = await mock.previewGrouping("demo", { type: "regex", value: recommendedSkuGroupingPattern });

    expect(legacy.samples).toContainEqual({ parent: "DEMO", children: ["DEMO001"] });
    expect(legacy.samples).toContainEqual({ parent: "DEMO001CP", children: ["DEMO001CP01"] });
    expect(recommended.samples).not.toContainEqual({ parent: "DEMO", children: ["DEMO001"] });
    expect(recommended.samples).toContainEqual({ parent: "DEMO001CP", children: ["DEMO001CP01"] });
    expect(legacy.parents).toBeGreaterThan(recommended.parents);
    expect(legacy.unmatched).toBeLessThan(recommended.unmatched);
  });

  it("为简单规则 mock 实际/虚拟父项、大小写选项与冲突结果", async () => {
    const mock = createSkuMock();
    const actualParent = await mock.previewGrouping("demo", simpleSkuGroupingRuleForSetting({
      kind: "letter-suffix", value: "CP", parentSource: "feed", caseInsensitive: true,
    }));
    const virtualParent = await mock.previewGrouping("demo", simpleSkuGroupingRuleForSetting({
      kind: "separator", value: "-", parentSource: "derived", caseInsensitive: false,
    }));

    expect(actualParent).toMatchObject({
      parents: 1, children: 2, unmatched: 2,
      samples: [{ parent: "DEMO123CP", children: ["DEMO123CP01", "demo123cp02"] }],
    });
    expect(virtualParent).toMatchObject({
      parents: 1, children: 1, unmatched: 3,
      samples: [{ parent: "DEMO124", children: ["DEMO124-GREEN"] }],
      collisions: [{ parent: "DEMO123", children: ["DEMO123-RED"] }],
    });
  });
});

describe("家族预览与示例推断", () => {
  const mock = createSkuMock();
  const rule = { type: "separator", value: "-" } as const;
  it("结构优先，规则只补剩余 SKU，并列出冲突和同名父项", async () => {
    const auto = { mode: "auto", enabled: true, rule } as const;
    const first = await mock.previewFamilies!("demo", auto);
    expect(first.by_reason).toMatchObject({ parent_sku: 2, item_group: 2, same_page: 2, rule: 0 });
    expect(first.unmatched_samples).toContainEqual(expect.objectContaining({ reason: "single_product" }));
    const mixed = await mock.previewFamilies!("demo", { ...auto, use_fallback_rule: true });
    expect(mixed.by_reason?.rule).toBeGreaterThan(0);
    expect(mixed.samples.map(row => row.reason)).toEqual(expect.arrayContaining(["parent_sku", "item_group", "same_page", "rule"]));
    expect(mixed.children + mixed.unmatched).toBe(first.children + first.unmatched);
    expect(mixed.conflicts).toContainEqual({ sku: "DEMO-A", chosen_parent: "DEMO-P", chosen_reason: "parent_sku", rule_parent: "DEMO" });
    expect(mixed.collisions).toContainEqual({ parent: "10025", children: ["10025-1"] });
    expect(mixed.unmatched_samples?.map(row => row.reason)).toEqual(expect.arrayContaining(["no_rule_match", "collision_skipped"]));
    const off = await mock.previewFamilies!("demo", { ...auto, mode: "off" });
    expect(off.children).toBe(0);
    expect(off.unmatched_samples?.every(row => row.reason === "grouping_off")).toBe(true);
  });

  it.each([["DEMO001CP", "DEMO001CP01B"], ["ABC", "ABC-RED-L"], ["10025", "10025-1"], ["Demo", "Demo.Ab12"]])(
    "按 %s 与 %s 推断的规则可代回", async (parent, child) => {
      const result = await mock.suggestRule!("demo", [{ parent, child }]);
      expect(result.rule).toMatchObject({ type: "regex", parent_source: "auto" });
      expect(new RegExp(result.rule!.value).exec(child)?.[1]).toBe(parent);
      expect(result.preview?.mode).toBe("rule");
      if (parent === "10025") expect(result.preview?.samples).toContainEqual(expect.objectContaining({ parent, children: [child], reason: "rule", title: "示例套装" }));
      if (parent === "Demo") expect(new RegExp(result.rule!.value).test("DemoXAb12")).toBe(false);
    },
  );

  it("多分支同时还原父项，保留手动特例并拒绝歧义示例", async () => {
    const pair = { parent: "DEMO", child: "DEMO01B" };
    const inferred = await mock.suggestRule!("demo", [pair, { parent: "ABC", child: "ABC02A" }]);
    expect(inferred.rule?.value).toContain("\\d{2}[A-Za-z]{1}");
    const manual = { parent: "ABC", child: "XYZ" };
    const otherPair = { parent: "HB-100", child: "HB-100-RED" };
    const mixed = await mock.suggestRule!("demo", [pair, otherPair, manual]);
    expect(mixed).toMatchObject({ ok: true, manual_count: 1, rule_branch_count: 2 });
    for (const example of [pair, otherPair]) {
      expect(new RegExp(mixed.rule!.value).exec(example.child)?.slice(1).find(Boolean)).toBe(example.parent);
    }
    expect(await mock.suggestRule!("demo", [manual])).toMatchObject({ ok: true, manual_only: true });
    for (const other of [{ parent: "DEMO0", child: pair.child }, { parent: "ABC", child: "ABC" }]) {
      expect(await mock.suggestRule!("demo", [pair, other])).toMatchObject({ ok: false, reason: expect.any(String) });
    }
  });
});
