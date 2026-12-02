import type { SiteIndexApi, SkuGroupingPreview, SkuGroupingRule } from "@siteindex/shared";
import { reply } from "./context";
import { recommendedSkuGroupingPattern, trailingNumberPattern } from "../pages/project-settings-config/sku-grouping-presets";
import { simpleSkuGroupingSettingForRule, type SimpleSkuGroupingSetting } from "../pages/project-settings-config/sku-grouping-presets";

const groupingPreview: SkuGroupingPreview = {
  parents: 2,
  children: 4,
  unmatched: 1,
  samples: [
    { parent: "DEMO001A", children: ["DEMO001A01", "DEMO001A02"] },
    { parent: "DEMO003A", children: ["DEMO003A01", "DEMO003A02"] },
  ],
  collisions: [
    { parent: "DEMO002A", children: ["DEMO002A01", "DEMO002A02"] },
  ],
};

const trailingNumberPreview: SkuGroupingPreview = {
  parents: 3,
  children: 4,
  unmatched: 1,
  samples: [
    { parent: "DEMO", children: ["DEMO001"] },
    { parent: "DEMO001CP", children: ["DEMO001CP01"] },
    { parent: "DEMO003A", children: ["DEMO003A01", "DEMO003A02"] },
  ],
  collisions: groupingPreview.collisions,
};

const recommendedPreview: SkuGroupingPreview = {
  parents: 2,
  children: 3,
  unmatched: 2,
  samples: [
    { parent: "DEMO001CP", children: ["DEMO001CP01"] },
    { parent: "DEMO003A", children: ["DEMO003A01", "DEMO003A02"] },
  ],
  collisions: groupingPreview.collisions,
};

function previewForSimpleRule(setting: SimpleSkuGroupingSetting): SkuGroupingPreview {
  const parent = setting.kind === "letter-suffix" ? `DEMO123${setting.value}` : "DEMO123";
  const childOne = setting.kind === "letter-suffix" ? `${parent}01` : `${parent}${setting.value}RED`;
  const childTwo = setting.kind === "letter-suffix" ? `demo123${setting.value.toLowerCase()}02` : `demo123${setting.value}BLUE`;
  const missingParentChild = setting.kind === "letter-suffix" ? `DEMO124${setting.value}01` : `DEMO124${setting.value}GREEN`;
  const groupedChildren = setting.caseInsensitive ? [childOne, childTwo] : [childOne];
  const unmatchedCaseChild = setting.caseInsensitive ? [] : [childTwo];

  if (setting.parentSource === "auto") {
    const virtualParent = setting.kind === "letter-suffix" ? `DEMO124${setting.value}` : "DEMO124";
    return {
      parents: 2,
      children: groupedChildren.length + 1,
      unmatched: 1 + unmatchedCaseChild.length,
      samples: [
        { parent, children: groupedChildren },
        { parent: virtualParent, children: [missingParentChild] },
      ],
    };
  }

  if (setting.parentSource === "feed") return {
    parents: 1,
    children: groupedChildren.length,
    unmatched: 2 + unmatchedCaseChild.length,
    samples: [{ parent, children: groupedChildren }],
  };

  const virtualParent = setting.kind === "letter-suffix" ? `DEMO124${setting.value}` : "DEMO124";
  const childrenOfRealParent = setting.caseInsensitive ? [childOne, childTwo] : [childOne];
  return {
    parents: 1,
    children: 1,
    unmatched: 3,
    samples: [{ parent: virtualParent, children: [missingParentChild] }],
    collisions: [{ parent, children: childrenOfRealParent }],
  };
}

function previewForRule(rule: SkuGroupingRule): SkuGroupingPreview {
  const simple = simpleSkuGroupingSettingForRule(rule);
  if (simple) return previewForSimpleRule(simple);
  if (rule.type !== "regex") return groupingPreview;
  if (rule.value === trailingNumberPattern) return trailingNumberPreview;
  if (rule.value === recommendedSkuGroupingPattern) return recommendedPreview;
  return groupingPreview;
}

export function createSkuMock(): NonNullable<SiteIndexApi["sku"]> {
  return {
    previewGrouping: (_projectId, rule) => reply(() => previewForRule(rule)),
  };
}
