import type { SiteIndexApi, SkuFamilyReason, SkuGroupingConfig, SkuGroupingPreview, SkuGroupingRule, SkuRuleExample, SkuRuleSuggestionResult } from "@siteindex/shared";
import { groupingMode, usesSkuRule } from "../pages/project-settings-config/sku-grouping-preview";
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

// 合成样本的 item_group / same_page 已预先标记为多变体组，重叠证据用于验证优先级。
const variants: { sku: string; title: string; parent_sku?: string; item_group?: string; same_page?: string }[] = [
  { sku: "DEMO001CP01B", title: "示例背包 · 蓝色" },
  { sku: "DEMO001CP02G", title: "示例背包 · 绿色" },
  { sku: "DEMO-A", title: "示例杯 · 小号", parent_sku: "DEMO-P", item_group: "DEMO-F" },
  { sku: "DEMO-B", title: "示例杯 · 大号", parent_sku: "DEMO-P", item_group: "DEMO-F" },
  { sku: "DEMO02-A", title: "示例帽 · 红色", item_group: "DEMO-F", same_page: "DEMO02" },
  { sku: "DEMO02-B", title: "示例帽 · 白色", item_group: "DEMO-F", same_page: "DEMO02" },
  { sku: "DEMO03-S", title: "示例手套 · 小号", same_page: "DEMO03" },
  { sku: "DEMO03-L", title: "示例手套 · 大号", same_page: "DEMO03" },
  { sku: "ABC-RED-L", title: "示例外套 · 红色" },
  { sku: "10025", title: "示例套装" },
  { sku: "10025-1", title: "示例套装 · 一件装" },
];

function previewFamilies(config: SkuGroupingConfig): SkuGroupingPreview {
  const { rule } = config;
  const mode = groupingMode(config);
  const applyRule = usesSkuRule(config);
  const insensitive = rule.type === "regex" && rule.case_insensitive;
  const key = (sku: string) => insensitive ? sku.toLowerCase() : sku;
  const source = rule.type === "regex" ? rule.parent_source ?? "derived" : "derived";
  const regex = applyRule && rule.type === "regex" ? new RegExp(rule.value, insensitive ? "i" : "") : null;
  const by_reason = { parent_sku: 0, item_group: 0, same_page: 0, rule: 0 };
  const groups = new Map<string, SkuGroupingPreview["samples"][number]>();
  const skipped = new Map<string, string[]>();
  const conflicts: NonNullable<SkuGroupingPreview["conflicts"]> = [];
  const unmatched_samples: NonNullable<SkuGroupingPreview["unmatched_samples"]> = [];
  for (const row of variants) {
    const { sku, title } = row;
    let reason: SkuFamilyReason = "rule";
    if (mode === "auto") {
      if (row.parent_sku) reason = "parent_sku";
      else if (row.item_group) reason = "item_group";
      else if (row.same_page) reason = "same_page";
    }
    let candidate: string | undefined;
    if (applyRule && rule.value) {
      if (rule.type === "regex") candidate = regex?.exec(sku)?.[1];
      else if (rule.type === "suffix" && sku.endsWith(rule.value)) candidate = sku.slice(0, -rule.value.length);
      else if (rule.type === "separator" && sku.includes(rule.value)) candidate = sku.slice(0, sku.lastIndexOf(rule.value));
    }
    if (candidate === sku) candidate = undefined;
    const actual = candidate && variants.find(item => key(item.sku) === key(candidate!))?.sku;
    const collision = reason === "rule" && actual && source === "derived";
    const parent = reason !== "rule" ? row[reason] : collision ? undefined : actual || (source !== "feed" ? candidate : undefined);
    if (collision && actual) skipped.set(actual, [...(skipped.get(actual) ?? []), sku]);
    if (!parent) {
      unmatched_samples.push({ sku, title, reason: mode === "off" ? "grouping_off" : collision ? "collision_skipped"
        : applyRule ? "no_rule_match" : "single_product" });
      continue;
    }
    if (reason !== "rule" && candidate && key(parent) !== key(candidate)) {
      conflicts.push({ sku, chosen_parent: parent, chosen_reason: reason, rule_parent: candidate });
    }
    by_reason[reason]++;
    const group = groups.get(key(parent)) ?? { parent, children: [], reason };
    group.children.push(sku);
    groups.set(key(parent), group);
  }
  return {
    mode, by_reason, parents: groups.size, children: variants.length - unmatched_samples.length,
    samples: [...groups.values()], unmatched: unmatched_samples.length, unmatched_samples, conflicts,
    collisions: Array.from(skipped, ([parent, children]) => ({ parent, children })),
  };
}

function suggestRule(examples: SkuRuleExample[]): SkuRuleSuggestionResult {
  const patterns = new Set<string>();
  if (!examples.length) return { ok: false, reason: "请填写一组父子 SKU 示例。" };
  for (const { parent, child } of examples) {
    if (!parent.trim() || !child.trim()) return { ok: false, reason: "请填完整父 SKU 和子 SKU 示例。" };
    if (!child.startsWith(parent) || parent === child) return { ok: false, reason: "子 SKU 必须以父 SKU 开头，并包含变体后缀。" };
    const suffix = child.slice(parent.length);
    patterns.add(suffix.replace(/\d+|[A-Za-z]+|[.*+?^$(){}|[\]\\]/g, part =>
      /^\d/.test(part) ? "\\d{" + part.length + "}" : /^[A-Za-z]/.test(part) ? "[A-Za-z]{" + part.length + "}" : "\\" + part));
  }
  const suffix = patterns.size === 1 ? [...patterns][0] : "(?:" + [...patterns].join("|") + ")";
  const candidates = ["^(.+?)", "^(.+)"].flatMap(prefix => {
    const rule = { type: "regex", parent_source: "auto", value: prefix + suffix + "$" } as const;
    const expression = new RegExp(rule.value);
    if (!examples.every(({ parent, child }) => expression.exec(child)?.[1] === parent)) return [];
    const preview = previewFamilies({ mode: "rule", enabled: true, rule });
    const conflicts = previewFamilies({ mode: "auto", enabled: true, use_fallback_rule: true, rule }).conflicts!.length;
    return [{ rule, preview, conflicts }];
  });
  const best = candidates.sort((a, b) => a.conflicts - b.conflicts || b.preview.children - a.preview.children)[0];
  if (!best) return { ok: false, reason: "示例的父子关系不一致，请核对变体后缀。" };
  return { ok: true, rule: best.rule, summary: "按示例匹配末尾变体后缀，保留分隔符和数字、字母的位数。", preview: best.preview };
}

export function createSkuMock(): NonNullable<SiteIndexApi["sku"]> {
  return {
    previewFamilies: (_id, config) => reply(() => previewFamilies(config)),
    suggestRule: (_id, examples) => reply(() => suggestRule(examples)),
    previewGrouping: (_projectId, rule) => reply(() => previewForRule(rule)),
  };
}
