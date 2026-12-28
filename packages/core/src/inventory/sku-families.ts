import type {
  SkuFamilyBasis, SkuFamilyReason, SkuGroupingConfig, SkuGroupingMode, SkuGroupingPreview, SkuGroupingRule,
  SkuRecord, SkuRuleExample, SkuRuleSuggestionResult, SkuUnmatchedReason,
} from "@siteindex/shared";
import { compareKeys } from "../io/compare";
import { productPageUrlKey } from "../products/url-identity";
import { deriveParentSku, groupSkuIds, normalizeRule, SkuGroupingRuleError, type SkuGroup, type SkuGroupingResult } from "./sku-grouping";
import { deriveFamilyTitle, groupByTitle, splitFamilyTitle, type FamilyRecord } from "./sku-family-title";
export { deriveFamilyTitle };

type Mode = SkuGroupingMode | "legacy_off";
type Family = SkuGroup & { reason: SkuFamilyBasis; basis?: SkuFamilyBasis };

export interface SkuFamilyResult extends SkuGroupingResult {
  mode: Mode;
  groups: Family[];
  reasonByChild: Map<string, SkuFamilyBasis>;
  unmatchedSamples: { sku: string; title: string; reason: SkuUnmatchedReason }[];
  byReason: Record<SkuFamilyBasis, number>;
  conflicts: NonNullable<SkuGroupingPreview["conflicts"]>;
}

export function resolveGroupingMode(config?: SkuGroupingConfig | null): Mode {
  if (config?.mode === "auto" || config?.mode === "rule" || config?.mode === "off") return config.mode;
  return config?.enabled === true ? "rule" : "legacy_off";
}

/** 场景查询读取原始 site.json，校验字段后保留完整配置。正则语法由分组引擎诊断。 */
export function isSkuGroupingConfig(value: unknown): value is SkuGroupingConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { enabled, mode, use_fallback_rule, use_title_prefix, examples, rule } = value as Partial<SkuGroupingConfig>;
  if (typeof enabled !== "boolean" || (mode !== undefined && !["auto", "rule", "off"].includes(mode))
    || (use_title_prefix !== undefined && typeof use_title_prefix !== "boolean")
    || (examples !== undefined && (!Array.isArray(examples) || examples.length > 500 || examples.some((pair) =>
      !pair || typeof pair.parent !== "string" || typeof pair.child !== "string")))
    || (use_fallback_rule !== undefined && typeof use_fallback_rule !== "boolean")) return false;
  if (!rule || typeof rule.value !== "string" || !rule.value.trim()) return false;
  if (rule.type !== "regex") return rule.type === "separator" || rule.type === "suffix";
  return (rule.parent_source === undefined || ["derived", "feed", "auto"].includes(rule.parent_source))
    && (rule.case_insensitive === undefined || typeof rule.case_insensitive === "boolean");
}

function childTokens(child: string) {
  return child.split(/[,，;；、\s]+/u).filter(Boolean);
}

export function normalizeRuleExamples(examples: readonly SkuRuleExample[]): SkuRuleExample[] {
  const pairs = new Map<string, SkuRuleExample>();
  for (const example of examples) {
    const parent = example.parent.trim();
    if (!parent) continue;
    for (const child of childTokens(example.child)) {
      if (parent !== child) pairs.set(JSON.stringify([parent, child]), { parent, child });
    }
  }
  return [...pairs.values()];
}

function legacyReason(reason: SkuFamilyBasis): reason is SkuFamilyReason {
  return reason !== "manual" && reason !== "title_prefix";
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
  const reasonByChild = new Map<string, SkuFamilyBasis>();
  const byReason: Record<SkuFamilyBasis, number> = { parent_sku: 0, manual: 0, item_group: 0, same_page: 0, title_prefix: 0, rule: 0 };
  const conflicts: SkuFamilyResult["conflicts"] = [];
  let collisions: SkuGroup[] = [];
  let unmatched: string[] | undefined;
  let ruleUsed = false;

  function add(parent: string, members: string[], reason: SkuFamilyBasis) {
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
  if ((mode === "auto" || mode === "rule") && config?.examples?.length) {
    for (const { parent, child } of normalizeRuleExamples(config.examples)) {
      if (active.has(child)) add(parent, [child], "manual");
    }
  }
  function matchTitles() {
    groupByTitle(active, ids, available, (parent, members) => add(parent, members, "title_prefix"));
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
    if (config?.use_title_prefix === true) matchTitles();
  }
  if (mode === "rule" || (mode === "auto" && config?.use_fallback_rule === true)) {
    try {
      const rule = normalizeRule(config!.rule);
      ruleUsed = true;
      for (const sku of ids) {
        const chosen = parentByChild.get(sku);
        if (!chosen) continue;
        const candidate = deriveParentSku(sku, rule);
        if (!candidate || candidate === chosen || (rule.type === "regex" && rule.caseInsensitive
          && candidate.toLowerCase() === chosen.toLowerCase())) continue;
        const basis = reasonByChild.get(sku)!;
        conflicts.push({ sku, chosen_parent: chosen, rule_parent: candidate, ...(legacyReason(basis)
          ? { chosen_reason: basis } : { chosen_reason: "parent_sku" as const, chosen_basis: basis }) });
      }
    } catch (error) {
      if (mode === "rule" || !(error instanceof SkuGroupingRuleError)) throw error;
      // 自动模式下补充规则不可用时仍保留结构证据。
    }
  }
  if (ruleUsed) {
    // 手动指定的真实父项仍可供 feed 规则查找，但不能被规则重新当作子项。
    const manualParents = new Set([...groups.values()].filter((group) => group.reason === "manual").map((group) => group.parent));
    const result = groupSkuIds(ids.filter((sku) => available(sku) || manualParents.has(sku)), config!.rule);
    for (const group of result.groups) {
      add(group.parent, manualParents.size ? group.children.filter((sku) => !manualParents.has(sku)) : group.children, "rule");
    }
    collisions = result.collisions;
    // 旧规则的 unmatched 包含真实父行，计数与顺序必须保持不变。
    if (mode === "rule" && !byReason.manual && !config?.use_title_prefix) unmatched = result.unmatched;
  }
  if (mode === "rule" && config?.use_title_prefix === true) matchTitles();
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
    if (mode !== "rule" || byReason.manual || group.reason === "title_prefix") group.children.sort(compareKeys);
  }
  return { mode, groups: sorted, parentByChild, reasonByChild, byReason, conflicts, collisions, unmatched, unmatchedSamples };
}

export function previewSkuFamilies(records: readonly SkuRecord[], config: SkuGroupingConfig): SkuGroupingPreview {
  const result = resolveSkuFamilies(records, config);
  const { parent_sku, item_group, same_page, rule, manual, title_prefix } = result.byReason;
  const active = new Map(records.filter((row) => row.status === "active").map((row) => [row.sku, row.title]));
  const parents = new Set(result.groups.map(({ parent }) => parent));
  const titleParents = new Map<string, string>();
  const normalize = (title: string) => title.trim().replace(/\s+/gu, " ").toLowerCase();
  for (const { parent, children } of result.groups) {
    for (const sku of [parent, ...children]) {
      const title = normalize(active.get(sku) ?? "");
      const stem = splitFamilyTitle(title)?.stem ?? (sku === parent ? title : "");
      if (stem.length < 6) continue;
      const previous = titleParents.get(stem);
      titleParents.set(stem, previous === undefined || previous === parent ? parent : "");
    }
  }
  function suggestParent(sku: string, title: string) {
    for (let i = sku.length - 1; i >= 3; i--) {
      const key = sku.slice(0, i);
      if (parents.has(key) || active.has(key)) return key;
    }
    const value = normalize(title);
    const key = titleParents.get(splitFamilyTitle(value)?.stem ?? value);
    return key !== sku ? key : undefined;
  }
  return {
    mode: result.mode === "legacy_off" ? "off" : result.mode,
    parents: result.groups.length, children: result.parentByChild.size,
    samples: result.groups.slice(0, 200).map(({ parent, children, reason }) => {
      const titles = children.map((sku) => active.get(sku) ?? "");
      const title = active.get(parent)?.trim() || deriveFamilyTitle(titles, titles[0] ?? "");
      return { parent, children: children.slice(0, 20), basis: reason, ...(legacyReason(reason) ? { reason } : {}),
        ...(title && title !== parent && !children.includes(title) ? { title } : {}) };
    }),
    unmatched: result.unmatched.length,
    unmatched_samples: result.unmatchedSamples.slice(0, 200).map((sample) => {
      const suggested_parent = suggestParent(sample.sku, sample.title);
      return suggested_parent ? { ...sample, suggested_parent } : sample;
    }),
    collisions: result.collisions, conflicts: result.conflicts,
    by_reason: { parent_sku, item_group, same_page, rule, ...(manual ? { manual } : {}), ...(title_prefix ? { title_prefix } : {}) },
  };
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

function clusterKey({ parent, child }: SkuRuleExample) {
  const tail = parent.match(/[A-Za-z]+$/)?.[0];
  const anchor = tail ? (tail === parent ? "letters" : "end:" + tail.toLowerCase()) : /\d$/.test(parent) ? "digits" : "other";
  const suffix = child.slice(parent.length);
  const separator = suffix.match(/^[^A-Za-z\d]+/)?.[0] ?? "";
  return JSON.stringify([anchor, separator, /^\d/.test(suffix.slice(separator.length)) ? "digits" : "letters"]);
}

function selectBranch(cluster: SkuRuleExample[], pairs: SkuRuleExample[], ids: string[],
  structure: SkuFamilyResult, insensitive: boolean): string | undefined {
  const suffix = suffixPattern(cluster);
  const tail = cluster[0]!.parent.match(/[A-Za-z]+$/)?.[0];
  const captures = ["(.+?)", "(.+)"];
  if (tail && cluster.every(({ parent }) => parent.length > tail.length && parent.endsWith(tail))) {
    captures.unshift("(.+" + tail + ")");
  } else if (cluster.every(({ parent }) => /\d$/.test(parent))) {
    captures.unshift("(.*\\d)");
  } else if (cluster.every(({ parent }) => /^[A-Za-z]+$/.test(parent))) {
    captures.unshift("([A-Za-z]+)");
  }
  let best: { branch: string; score: number[] } | undefined;
  for (const capture of captures) {
    const branch = capture + suffix;
    const rule = { type: "regex", value: "^" + branch + "$", case_insensitive: insensitive, parent_source: "auto" } as const;
    const normalized = normalizeRule(rule);
    const wrong = pairs.some((pair) => {
      const { parent, child } = pair;
      const guessed = deriveParentSku(child, normalized);
      return guessed ? guessed.toLowerCase() !== parent.toLowerCase() : cluster.includes(pair);
    });
    if (wrong) continue;
    const result = groupSkuIds(ids, rule);
    let conflicts = 0;
    for (const [child, parent] of result.parentByChild) {
      const chosen = structure.parentByChild.get(child);
      if (chosen && chosen !== parent) conflicts++;
    }
    const singles = result.groups.filter((group) => group.children.length === 1).length;
    const score = [result.collisions.length, conflicts, singles - result.parentByChild.size, singles];
    const difference = best ? score.findIndex((value, i) => value !== best!.score[i]) : -1;
    if (!best || (difference >= 0 && score[difference]! < best.score[difference]!)) best = { branch, score };
  }
  return best?.branch;
}

export function suggestSkuGroupingRule(records: readonly SkuRecord[], examples: readonly SkuRuleExample[]): SkuRuleSuggestionResult {
  if (examples.length > 500) return { ok: false, reason: "最多支持 500 组父子 SKU 示例。" };
  if (!examples.length || examples.some(({ parent, child }) => {
    const tokens = childTokens(child);
    return !parent.trim() || !tokens.length || tokens.includes(parent.trim());
  })) return { ok: false, reason: "请提供非空且不同的父、子 SKU 示例。" };
  const pairs = normalizeRuleExamples(examples);
  if (new Set(pairs.map(({ child }) => child)).size !== pairs.length) {
    return { ok: false, reason: "同一个子 SKU 不能指定给多个父 SKU。" };
  }
  const prefixPairs = pairs.filter(({ parent, child }) =>
    child.length > parent.length && child.toLowerCase().startsWith(parent.toLowerCase()));
  const manual_count = pairs.length - prefixPairs.length;
  if (!prefixPairs.length) return {
    ok: true, manual_only: true, manual_count, rule_branch_count: 0,
    summary: "已记录 " + manual_count + " 组手动指定父子映射（无前缀派生规律，保存配置后直接按示例归组）。",
  };

  const insensitive = prefixPairs.some(({ parent, child }) => !child.startsWith(parent));
  const clusters = new Map<string, SkuRuleExample[]>();
  for (const pair of prefixPairs) {
    const key = clusterKey(pair);
    const cluster = clusters.get(key) ?? [];
    cluster.push(pair);
    clusters.set(key, cluster);
  }
  const structure = resolveSkuFamilies(records, { enabled: true, mode: "auto", rule: { type: "separator", value: "-" } });
  const ids = records.filter((row) => row.status === "active").map((row) => row.sku);
  const branches: string[] = [];
  const failure = { ok: false, reason: "示例之间的规律不一致，无法用同一条规则准确还原所有父 SKU。" };
  for (const cluster of clusters.values()) {
    const branch = selectBranch(cluster, prefixPairs, ids, structure, insensitive);
    if (!branch) return failure;
    branches.push(branch);
  }
  const expression = branches.length === 1 ? branches[0] : "(?:" + branches.join("|") + ")";
  const rule: SkuGroupingRule = { type: "regex", value: "^" + expression + "$", parent_source: "auto",
    ...(insensitive ? { case_insensitive: true } : {}) };
  // 不带手动映射单独验证正则，避免示例绑定掩盖错误捕获。
  const restored = groupSkuIds(prefixPairs.flatMap(({ parent, child }) => [parent, child]), rule);
  if (prefixPairs.some(({ parent, child }) => restored.parentByChild.get(child) !== parent)) return failure;
  const preview = previewSkuFamilies(records, { enabled: true, mode: "rule", rule, examples: pairs });
  const summary = "生成 " + branches.length + " 个规则分支，保留 " + manual_count + " 组手动特例。匹配 "
    + preview.parents + " 个父 SKU、" + preview.children + " 个子 SKU。";
  return { ok: true, rule, manual_count, rule_branch_count: branches.length, summary, preview };
}
