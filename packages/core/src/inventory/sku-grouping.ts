import type { SkuGroupingPreview, SkuGroupingRule } from "@siteindex/shared";
import { compareKeys } from "../io/compare";

const MAX_PREVIEW_GROUPS = 20;
const MAX_PREVIEW_CHILDREN = 20;

export interface SkuGroup {
  parent: string;
  children: string[];
}

export interface SkuGroupingResult {
  groups: SkuGroup[];
  collisions: SkuGroup[];
  unmatched: string[];
  parentByChild: ReadonlyMap<string, string>;
}

export class SkuGroupingRuleError extends Error {
  readonly code = "CONFIG_INVALID" as const;

  readonly detail: string;

  constructor(message: string) {
    super(`SKU 分组规则无效：${message}`);
    this.name = "SkuGroupingRuleError";
    this.detail = message;
  }
}

type NormalizedRule =
  | { type: "suffix" | "separator"; value: string }
  | { type: "regex"; value: string; expression: RegExp; parentSource: "derived" | "feed" | "auto"; caseInsensitive: boolean };

export function normalizeRule(input: unknown): NormalizedRule {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new SkuGroupingRuleError("规则必须包含类型和值。");
  }
  const candidate = input as Record<string, unknown>;
  if (candidate.type !== "suffix" && candidate.type !== "separator" && candidate.type !== "regex") {
    throw new SkuGroupingRuleError("规则类型必须是 suffix、separator 或 regex。");
  }
  if (typeof candidate.value !== "string" || candidate.value.trim().length === 0) {
    throw new SkuGroupingRuleError("规则值不能为空。");
  }
  if (candidate.type !== "regex") return { type: candidate.type, value: candidate.value };
  if (candidate.parent_source !== undefined && candidate.parent_source !== "derived" && candidate.parent_source !== "feed" && candidate.parent_source !== "auto") {
    throw new SkuGroupingRuleError("父 SKU 来源必须是 auto、derived 或 feed。");
  }
  if (candidate.case_insensitive !== undefined && typeof candidate.case_insensitive !== "boolean") {
    throw new SkuGroupingRuleError("case_insensitive 必须是布尔值。");
  }
  try {
    const caseInsensitive = candidate.case_insensitive === true;
    return {
      type: "regex", value: candidate.value, expression: new RegExp(candidate.value, caseInsensitive ? "i" : ""),
      parentSource: candidate.parent_source ?? "derived", caseInsensitive,
    };
  } catch {
    throw new SkuGroupingRuleError("正则表达式语法无效。");
  }
}

export function deriveParentSku(sku: string, rule: NormalizedRule): string | null {
  if (!sku.trim()) return null;
  let parent: string | undefined;
  if (rule.type === "suffix") {
    if (!sku.endsWith(rule.value) || sku.length <= rule.value.length) return null;
    parent = sku.slice(0, -rule.value.length);
  } else if (rule.type === "separator") {
    const separatorIndex = sku.lastIndexOf(rule.value);
    if (separatorIndex <= 0) return null;
    parent = sku.slice(0, separatorIndex);
  } else if (rule.type === "regex") {
    const match = rule.expression.exec(sku);
    parent = match?.slice(1).find((group) => Boolean(group?.trim()));
  }
  const caseInsensitive = rule.type === "regex" && rule.caseInsensitive;
  if (!parent?.trim() || (caseInsensitive ? parent.toLowerCase() === sku.toLowerCase() : parent === sku)) return null;
  return parent;
}

/**
 * Groups feed SKUs using the same suffix, last-separator and first-nonempty-capture
 * semantics as the project settings preview. Derived mode treats a feed SKU
 * as a collision; explicit feed mode groups only parents present in the feed.
 */
export function groupSkuIds(skus: readonly string[], inputRule: SkuGroupingRule, parentOnly: readonly string[] = []): SkuGroupingResult {
  const rule = normalizeRule(inputRule);
  const uniqueSkus = [...new Set(skus)].sort(compareKeys);
  const caseInsensitive = rule.type === "regex" && rule.caseInsensitive;
  const keyFor = (sku: string) => caseInsensitive ? sku.toLowerCase() : sku;
  const feedSkusByKey = new Map<string, string[]>();
  for (const sku of [...uniqueSkus, ...parentOnly]) {
    const key = keyFor(sku);
    const rows = feedSkusByKey.get(key) ?? [];
    rows.push(sku);
    feedSkusByKey.set(key, rows);
  }
  const candidates = new Map<string, { parents: Set<string>; children: string[] }>();

  for (const sku of uniqueSkus) {
    const parent = deriveParentSku(sku, rule);
    if (!parent) continue;
    const key = keyFor(parent);
    const group = candidates.get(key) ?? { parents: new Set<string>(), children: [] };
    group.parents.add(parent);
    group.children.push(sku);
    candidates.set(key, group);
  }

  const parentSource = rule.type === "regex" ? rule.parentSource : "derived";
  const groups: SkuGroup[] = [];
  const collisions: SkuGroup[] = [];
  for (const [key, candidate] of candidates) {
    const children = [...candidate.children].sort(compareKeys);
    const derivedParents = [...candidate.parents].sort(compareKeys);
    const matchingFeedParents = feedSkusByKey.get(key) ?? [];
    if (parentSource === "feed") {
      if (matchingFeedParents.length === 1) {
        groups.push({ parent: matchingFeedParents[0]!, children });
      } else if (matchingFeedParents.length > 1) {
        for (const parent of matchingFeedParents) collisions.push({ parent, children });
      }
    } else if (parentSource === "auto") {
      if (matchingFeedParents.length === 1) {
        groups.push({ parent: matchingFeedParents[0]!, children });
      } else if (matchingFeedParents.length > 1) {
        for (const parent of matchingFeedParents) collisions.push({ parent, children });
      } else {
        groups.push({ parent: derivedParents[0]!, children });
      }
    } else if (matchingFeedParents.length > 0) {
      for (const parent of matchingFeedParents) collisions.push({ parent, children });
    } else {
      groups.push({ parent: derivedParents[0]!, children });
    }
  }
  groups.sort((left, right) => compareKeys(left.parent, right.parent));
  collisions.sort((left, right) => compareKeys(left.parent, right.parent));
  const parentByChild = new Map<string, string>();
  for (const group of groups) for (const child of group.children) parentByChild.set(child, group.parent);
  const unmatched = uniqueSkus.filter((sku) => !parentByChild.has(sku));

  return { groups, collisions, unmatched, parentByChild };
}

export function previewSkuGrouping(skus: readonly string[], rule: SkuGroupingRule): SkuGroupingPreview {
  const result = groupSkuIds(skus, rule);
  const children = result.groups.reduce((count, group) => count + group.children.length, 0);
  return {
    parents: result.groups.length,
    children,
    samples: result.groups.slice(0, MAX_PREVIEW_GROUPS).map(({ parent, children: groupChildren }) => ({
      parent,
      children: groupChildren.slice(0, MAX_PREVIEW_CHILDREN),
    })),
    unmatched: result.unmatched.length,
    ...(result.collisions.length > 0 ? { collisions: result.collisions } : {}),
  };
}
