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
