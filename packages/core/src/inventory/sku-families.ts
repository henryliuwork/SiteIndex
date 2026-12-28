import type {
  SkuFamilyReason, SkuGroupingConfig, SkuGroupingMode, SkuGroupingPreview, SkuGroupingRule,
  SkuRecord, SkuRuleExample, SkuRuleSuggestionResult, SkuUnmatchedReason,
} from "@siteindex/shared";
import { compareKeys } from "../io/compare";
import { productPageUrlKey } from "../products/url-identity";
import { deriveParentSku, groupSkuIds, normalizeRule, SkuGroupingRuleError, type SkuGroup, type SkuGroupingResult } from "./sku-grouping";

type Mode = SkuGroupingMode | "legacy_off";
// 待办的历史快照可能只有 SKU 和状态。
type FamilyRecord = Pick<SkuRecord, "sku" | "status"> & Partial<Pick<SkuRecord, "title" | "parent_sku" | "product_id" | "url" | "handle">>;
type Family = SkuGroup & { reason: SkuFamilyReason };

export interface SkuFamilyResult extends SkuGroupingResult {
  mode: Mode;
  groups: Family[];
  reasonByChild: Map<string, SkuFamilyReason>;
  unmatchedSamples: { sku: string; title: string; reason: SkuUnmatchedReason }[];
  byReason: Record<SkuFamilyReason, number>;
  conflicts: NonNullable<SkuGroupingPreview["conflicts"]>;
}

export function resolveGroupingMode(config?: SkuGroupingConfig | null): Mode {
  if (config?.mode === "auto" || config?.mode === "rule" || config?.mode === "off") return config.mode;
  return config?.enabled === true ? "rule" : "legacy_off";
}

/** 场景查询读取原始 site.json，校验字段后保留完整配置。正则语法由分组引擎诊断。 */
export function isSkuGroupingConfig(value: unknown): value is SkuGroupingConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { enabled, mode, use_fallback_rule, rule } = value as Partial<SkuGroupingConfig>;
  if (typeof enabled !== "boolean" || (mode !== undefined && !["auto", "rule", "off"].includes(mode))
    || (use_fallback_rule !== undefined && typeof use_fallback_rule !== "boolean")) return false;
  if (!rule || typeof rule.value !== "string" || !rule.value.trim()) return false;
  if (rule.type !== "regex") return rule.type === "separator" || rule.type === "suffix";
  return (rule.parent_source === undefined || ["derived", "feed", "auto"].includes(rule.parent_source))
    && (rule.case_insensitive === undefined || typeof rule.case_insensitive === "boolean");
}

function commonPrefix(values: string[]): string {
  let prefix = values[0] ?? "";
  for (const value of values) {
    let i = 0;
    while (i < prefix.length && prefix[i] === value[i]) i++;
    prefix = prefix.slice(0, i);
  }
  return prefix;
}

export function resolveSkuFamilies(records: readonly FamilyRecord[], config?: SkuGroupingConfig | null): SkuFamilyResult {
  const mode = resolveGroupingMode(config);
  const active = new Map(records.filter((row) => row.status === "active").map((row) => [row.sku, row]));
  const ids = [...active.keys()].sort(compareKeys);
  const groups = new Map<string, Family>();
  const parentByChild = new Map<string, string>();
  const reasonByChild = new Map<string, SkuFamilyReason>();
  const byReason = { parent_sku: 0, item_group: 0, same_page: 0, rule: 0 };
  const conflicts: SkuFamilyResult["conflicts"] = [];
  let collisions: SkuGroup[] = [];
  let unmatched: string[] | undefined;
  let ruleUsed = mode === "rule";

  function add(parent: string, members: string[], reason: SkuFamilyReason) {
    if (!parent || (mode !== "rule" && parentByChild.has(parent))) return;
    const group = groups.get(parent) ?? { parent, children: [], reason };
    for (const child of members) {
      if (child === parent || parentByChild.has(child) || (mode !== "rule" && groups.has(child))) continue;
      group.children.push(child);
      parentByChild.set(child, parent);
      reasonByChild.set(child, reason);
      byReason[reason]++;
    }
    if (group.children.length) groups.set(parent, group);
  }
  const available = (sku: string) => !parentByChild.has(sku) && !groups.has(sku);
  function buckets(keyOf: (row: FamilyRecord) => string | null | undefined) {
    const result = new Map<string, string[]>();
    for (const sku of ids) {
      if (!available(sku)) continue;
      const key = keyOf(active.get(sku)!);
      if (!key) continue;
      const members = result.get(key) ?? [];
      members.push(sku);
      result.set(key, members);
    }
    return result;
  }

  if (mode === "auto" || mode === "legacy_off") {
    for (const sku of ids) {
      const parent = active.get(sku)!.parent_sku?.trim();
      if (parent && parent !== sku) add(parent, [sku], "parent_sku");
    }
  }
  if (mode === "auto") {
    for (const [parent, members] of buckets((row) => row.product_id?.trim())) {
      if (members.length >= 2 || (active.has(parent) && members[0] !== parent)) add(parent, members, "item_group");
    }
    for (const members of buckets((row) => productPageUrlKey(row.url)).values()) {
      if (members.length < 2) continue;
      const prefix = commonPrefix(members).replace(/[-_./\s]+$/u, "");
      const first = active.get(members[0]!)!;
      const parent = prefix.length >= 3 ? prefix : first.handle?.trim() || first.product_id?.trim();
      if (parent) add(parent, members, "same_page");
    }
    if (config?.use_fallback_rule === true) {
      try {
        const rule = normalizeRule(config.rule);
        ruleUsed = true;
        for (const sku of ids) {
          const chosen = parentByChild.get(sku);
          if (!chosen) continue;
          const candidate = deriveParentSku(sku, rule);
          if (!candidate || candidate === chosen || (rule.type === "regex" && rule.caseInsensitive
            && candidate.toLowerCase() === chosen.toLowerCase())) continue;
          conflicts.push({ sku, chosen_parent: chosen, chosen_reason: reasonByChild.get(sku)!, rule_parent: candidate });
        }
      } catch (error) {
        if (!(error instanceof SkuGroupingRuleError)) throw error;
        // 补充规则不可用时仍保留结构证据。
      }
    }
  }
  if (ruleUsed) {
    const result = groupSkuIds(mode === "rule" ? ids : ids.filter(available), config!.rule);
    for (const group of result.groups) add(group.parent, group.children, "rule");
    collisions = result.collisions;
    // 旧规则的 unmatched 包含真实父行，计数与顺序必须保持不变。
    if (mode === "rule") unmatched = result.unmatched;
  }
  unmatched ??= ids.filter(available);
  const skipped = new Set(collisions.flatMap(({ parent, children }) => [parent, ...children]));
  const unmatchedSamples = unmatched.map((sku) => {
    const reason: SkuUnmatchedReason = mode === "off" ? "grouping_off" : skipped.has(sku) ? "collision_skipped"
      : ruleUsed ? "no_rule_match" : "single_product";
    return { sku, title: active.get(sku)!.title ?? "", reason };
  });
  const sorted = [...groups.values()].sort((a, b) => compareKeys(a.parent, b.parent));
  for (const group of sorted) {
    // 保留旧 groups 的序列化字节，预览单独显式输出 reason。
    if (mode === "rule") Object.defineProperty(group, "reason", { enumerable: false });
    else group.children.sort(compareKeys);
  }
  return { mode, groups: sorted, parentByChild, reasonByChild, byReason, conflicts, collisions, unmatched, unmatchedSamples };
}

function preview(result: SkuFamilyResult): SkuGroupingPreview {
  return {
    mode: result.mode === "legacy_off" ? "off" : result.mode,
    parents: result.groups.length, children: result.parentByChild.size,
    samples: result.groups.slice(0, 20).map(({ parent, children, reason }) => ({ parent, children: children.slice(0, 20), reason })),
    unmatched: result.unmatched.length, unmatched_samples: result.unmatchedSamples.slice(0, 20),
    collisions: result.collisions, by_reason: result.byReason, conflicts: result.conflicts,
  };
}

export function previewSkuFamilies(records: readonly SkuRecord[], config: SkuGroupingConfig): SkuGroupingPreview {
  return preview(resolveSkuFamilies(records, config));
}

function escapeLiteral(value: string): string {
  return value.replace(/[.*+?^$()|[\]{}\\]/g, "\\$&");
}

// 按段合并同形后缀，分隔符只按字面量匹配。
function suffixPattern(pairs: readonly SkuRuleExample[]): string {
  const shapes = new Map<string, string[][]>();
  for (const { parent, child } of pairs) {
    const parts = child.slice(parent.length).match(/\d+|[A-Za-z]+|[^A-Za-z\d]+/g)!;
    const key = JSON.stringify(parts.map((part) => /^\d/.test(part) ? "digit" : /^[A-Za-z]/.test(part) ? "letters" : part));
    const shape = shapes.get(key) ?? [];
    shape.push(parts);
    shapes.set(key, shape);
  }
  const patterns = [...shapes.values()].map((shape) => shape[0]!.map((part, i) => {
    const token = /^\d/.test(part) ? "\\d" : /^[A-Za-z]/.test(part) ? "[A-Za-z]" : null;
    if (!token) return escapeLiteral(part);
    const lengths = shape.map((parts) => parts[i]!.length);
    const min = Math.min(...lengths);
    const max = Math.max(...lengths);
    return token + "{" + (min === max ? min : min + "," + max) + "}";
  }).join(""));
  return patterns.length === 1 ? patterns[0]! : "(?:" + patterns.join("|") + ")";
}

export function suggestSkuGroupingRule(records: readonly SkuRecord[], examples: readonly SkuRuleExample[]): SkuRuleSuggestionResult {
  const pairs = examples.map(({ parent, child }) => ({ parent: parent.trim(), child: child.trim() }));
  if (!pairs.length || pairs.some(({ parent, child }) => !parent || !child || parent === child)) {
    return { ok: false, reason: "请提供至少一对非空且不同的父、子 SKU 示例。" };
  }
  if (pairs.some(({ parent, child }) => child.length <= parent.length || !child.toLowerCase().startsWith(parent.toLowerCase()))) {
    return { ok: false, reason: "子 SKU 示例需以父 SKU 示例为前缀（如 DEMO001CP → DEMO001CP01B）；无前缀规律的商品建议使用自动识别。" };
  }
  const insensitive = pairs.some(({ parent, child }) => !child.startsWith(parent));
  const suffix = suffixPattern(pairs);
  const tails = pairs.map(({ parent }) => parent.match(/[A-Za-z]+$/)?.[0] ?? "");
  const tail = commonPrefix(tails.map((s) => [...(insensitive ? s.toLowerCase() : s)].reverse().join("")));
  const captures = ["(.+?)", "(.+)"];
  if (tail && pairs.every(({ parent }) => parent.length > tail.length)) captures.unshift("(.+" + [...tail].reverse().join("") + ")");
  const structure = resolveSkuFamilies(records, { enabled: true, mode: "auto", rule: { type: "separator", value: "-" } });
  const sampleIds = pairs.flatMap(({ parent, child }) => [parent, child]);
  let best: { rule: SkuGroupingRule; result: SkuFamilyResult; score: number[] } | undefined;
  for (const capture of captures) {
    const rule: SkuGroupingRule = { type: "regex", value: "^" + capture + suffix + "$", parent_source: "auto",
      ...(insensitive ? { case_insensitive: true } : {}) };
    const restored = groupSkuIds(sampleIds, rule);
    if (!pairs.every(({ parent, child }) => restored.parentByChild.get(child) === parent)) continue;
    const result = resolveSkuFamilies(records, { enabled: true, mode: "rule", rule });
    let conflicts = 0;
    for (const [child, parent] of result.parentByChild) {
      const chosen = structure.parentByChild.get(child);
      if (chosen && chosen !== parent) conflicts++;
    }
    const singles = result.groups.filter((group) => group.children.length === 1).length;
    const score = [result.collisions.length, conflicts, singles - result.parentByChild.size, singles];
    const difference = best ? score.findIndex((value, i) => value !== best!.score[i]) : -1;
    if (!best || (difference >= 0 && score[difference]! < best.score[difference]!)) best = { rule, result, score };
  }
  if (!best) return { ok: false, reason: "示例之间的规律不一致，无法用同一条规则准确还原所有父 SKU。" };
  const summary = "匹配 " + best.result.groups.length + " 个父 SKU、" + best.result.parentByChild.size + " 个子 SKU。";
  return { ok: true, rule: best.rule, summary, preview: preview(best.result) };
}
