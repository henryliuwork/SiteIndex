import type {
  SkuFamilyBasis, SkuFamilyReason, SkuGroupingConfig, SkuGroupingMode, SkuGroupingPreview, SkuGroupingRule,
  SkuRecord, SkuRuleExample, SkuRuleSuggestionOptions, SkuRuleSuggestionResult, SkuUnmatchedReason,
} from "@siteindex/shared";
import { compareKeys } from "../io/compare";
import { productPageUrlKey } from "../products/url-identity";
import { deriveParentSku, groupSkuIds, normalizeRule, SkuGroupingRuleError, type SkuGroup, type SkuGroupingResult } from "./sku-grouping";
import { deriveFamilyTitle, groupByTitle, isPlausibleVariantStem, isVariantLabel, safeCommonSkuStem, splitFamilyTitle, type FamilyRecord } from "./sku-family-title";
export { deriveFamilyTitle };

type Mode = SkuGroupingMode | "legacy_off";
type Family = SkuGroup & { reason: SkuFamilyBasis; basis?: SkuFamilyBasis };

export interface SkuFamilyResult extends SkuGroupingResult {
  mode: Mode;
  groups: Family[];
  reasonByChild: Map<string, SkuFamilyBasis>;
  pageDiscovered: { sku: string; title: string }[];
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

function attributeGroup(row: FamilyRecord) {
  const a = row.attributes;
  if (!row.variant_title?.trim() && ![a?.color, a?.size, a?.material, a?.pattern].some((v) => v?.trim())) return;
  const title = row.title?.trim().replace(/\s+/gu, " ").toLowerCase();
  if (title) return JSON.stringify([row.category?.trim() || "uncategorized", splitFamilyTitle(title)?.stem ?? title]);
}

const configurableChild = /^([A-Za-z]{2,8}\d{2,6}CP)[-_]?([A-Za-z0-9]{1,12})$/i;

function configurableParent({ sku }: FamilyRecord) {
  const match = configurableChild.exec(sku);
  const suffix = match?.[2];
  if (!match || !suffix || /CP$/i.test(suffix) || (!/\d/.test(suffix) && !isVariantLabel(suffix))) return;
  return match[1]!.toLowerCase();
}

function hasModelAnchor(rule: SkuGroupingRule, parent: string) {
  if (rule.type !== "regex" || !/\d+[A-Za-z]{2,6}$/.test(parent)) return false;
  const capture = /^\^\(([^()]+)\)/.exec(rule.value)?.[1];
  if (!capture) return false;
  const literal = /[A-Za-z]{2,6}$/.exec(capture)?.[0];
  return literal ? parent.toLowerCase().endsWith(literal.toLowerCase()) : capture.endsWith("\\d+[A-Za-z]{2,4}");
}

export function resolveSkuFamilies(records: readonly FamilyRecord[], config?: SkuGroupingConfig | null): SkuFamilyResult {
  const mode = resolveGroupingMode(config);
  const allKnownSkus = new Set(records.map((row) => row.sku));
  const knownByLower = new Map([...allKnownSkus].map((sku) => [sku.toLowerCase(), sku]));
  const active = new Map(records.filter((row) => row.status === "active").map((row) => [row.sku, row]));
  const ids = [...active.keys()].sort(compareKeys);
  const isPage = (sku: string) => active.get(sku)?.source === "page";
  const feedIds = ids.filter((sku) => !isPage(sku));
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
    for (const sku of feedIds) {
      if (!available(sku)) continue;
      const key = keyOf(active.get(sku)!);
      if (!key) continue;
      const members = result.get(key) ?? [];
      members.push(sku);
      result.set(key, members);
    }
    return result;
  }

  if ((mode === "auto" || mode === "rule") && config?.examples?.length) {
    const activeByLower = new Map([...active.keys()].map((sku) => [sku.toLowerCase(), sku]));
    for (const { parent, child } of normalizeRuleExamples(config.examples)) {
      const canonicalChild = active.has(child) ? child : activeByLower.get(child.toLowerCase());
      const canonicalParent = active.has(parent) ? parent : knownByLower.get(parent.toLowerCase()) ?? parent;
      if (canonicalChild) add(canonicalParent, [canonicalChild], "manual");
    }
  }
  if (mode === "auto" || mode === "legacy_off") {
    for (const sku of ids) {
      const parent = active.get(sku)!.parent_sku?.trim();
      if (parent && parent !== sku) add(parent, [sku], "parent_sku");
    }
  }
  function matchTitles() {
    groupByTitle(active, ids, available, (parent, members) => add(parent, members, "title_prefix"));
  }
  if (mode === "auto") {
    for (const [parent, members] of buckets((row) => row.product_id?.trim())) {
      const first = members[0]!;
      if (members.length >= 2 || (first !== parent && (active.has(parent) || (parent.length >= 3
        && (allKnownSkus.has(parent) || first.toLowerCase().startsWith(parent.toLowerCase())))))) {
        add(parent, members, "item_group");
      }
    }
    for (const [key, members] of buckets(configurableParent)) {
      add(knownByLower.get(key) ?? members[0]!.slice(0, key.length), members, "item_group");
    }
    for (const members of buckets(attributeGroup).values()) {
      if (members.length < 2) continue;
      const stem = safeCommonSkuStem(members);
      if (isPlausibleVariantStem(stem, members)) add(stem, members, "item_group");
    }
    for (const members of buckets((row) => productPageUrlKey(row.url)).values()) {
      if (members.length < 2) continue;
      const prefix = safeCommonSkuStem(members);
      const first = active.get(members[0]!)!;
      const parent = isPlausibleVariantStem(prefix, members) ? prefix : first.handle?.trim() || first.product_id?.trim();
      if (parent) add(members.find((sku) => sku.toLowerCase() === parent.toLowerCase()) ?? parent, members, "same_page");
    }
    if (config?.use_title_prefix === true) matchTitles();
  }
  if (mode === "rule" || (mode === "auto" && config?.use_fallback_rule === true)) {
    try {
      const rule = normalizeRule(config!.rule);
      ruleUsed = true;
      for (const sku of feedIds) {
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
    // 页面商品与手动指定的真实父项可供规则查找，不参与子码匹配。
    const lookupPages = config!.rule.type === "regex" && (config!.rule.parent_source === "auto" || config!.rule.parent_source === "feed");
    const parentOnly = ids.filter((sku) => (lookupPages && isPage(sku) && !parentByChild.has(sku)) || groups.get(sku)?.reason === "manual");
    const result = groupSkuIds(feedIds.filter(available), config!.rule, parentOnly);
    for (const group of result.groups) {
      if (mode === "auto" && group.children.length < 2 && !allKnownSkus.has(group.parent)
        && !groups.has(group.parent) && !hasModelAnchor(config!.rule, group.parent)) continue;
      // 补充正则也不能把多个 CP 主款截成同一个残缺的数字型号。
      if (mode === "auto" && /\d$/.test(group.parent) && group.children.filter((sku) =>
        sku.toLowerCase().startsWith(group.parent.toLowerCase()) && /^\d.*CP$/i.test(sku.slice(group.parent.length))).length >= 2) continue;
      add(group.parent, group.children, "rule");
    }
    collisions = result.collisions;
    // 旧规则的 unmatched 包含真实父行，计数与顺序必须保持不变。
    if (mode === "rule" && ids.length === feedIds.length && !byReason.manual && !config?.use_title_prefix) unmatched = result.unmatched;
  }
  if (mode === "rule" && config?.use_title_prefix === true) matchTitles();
  unmatched ??= feedIds.filter(available);
  const pageDiscovered = ids.filter((sku) => isPage(sku) && available(sku)).map((sku) => ({ sku, title: active.get(sku)!.title ?? "" }));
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
  return { mode, groups: sorted, parentByChild, reasonByChild, byReason, conflicts, collisions, unmatched, unmatchedSamples, pageDiscovered };
}

export function previewSkuFamilies(records: readonly SkuRecord[], config: SkuGroupingConfig): SkuGroupingPreview {
  return familyPreview(records, resolveSkuFamilies(records, config));
}

function familyPreview(records: readonly SkuRecord[], result: SkuFamilyResult): SkuGroupingPreview {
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
    const safe = (key: string) => key.length >= 3 && key !== sku &&
      (!sku.toLowerCase().startsWith(key.toLowerCase()) || safeCommonSkuStem([key, sku]) === key);
    for (let i = sku.length - 1; i >= 3; i--) {
      const key = sku.slice(0, i);
      if ((parents.has(key) || active.has(key)) && safe(key)) return key;
    }
    const value = normalize(title);
    const key = titleParents.get(splitFamilyTitle(value)?.stem ?? value);
    return key && safe(key) ? key : undefined;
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
    ...(result.pageDiscovered.length ? {
      page_discovered: result.pageDiscovered.length, page_discovered_samples: result.pageDiscovered.slice(0, 200),
    } : {}),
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

const parentShapes = [/^[A-Za-z]{2,8}\d{2,6}CP$/i, /^[A-Za-z]{2,8}-\d{2,5}$/, /^[A-Za-z]{2,8}\d{2,5}$/];

function clusterKey({ parent, child }: SkuRuleExample) {
  const tail = parent.match(/[A-Za-z]+$/)?.[0];
  const anchor = tail ? (tail === parent ? "letters" : "end:" + tail.toLowerCase()) : /\d$/.test(parent) ? "digits" : "other";
  const suffix = child.slice(parent.length);
  const separator = suffix.match(/^[^A-Za-z\d]+/)?.[0] ?? "";
  return JSON.stringify([anchor, parentShapes.findIndex((shape) => shape.test(parent)), separator,
    /^\d/.test(suffix.slice(separator.length)) ? "digits" : "letters"]);
}

function selectBranch(cluster: SkuRuleExample[], pairs: SkuRuleExample[], ids: string[],
  structure: SkuFamilyResult, insensitive: boolean, allKnownSkus: Set<string>): string | undefined {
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
  const shape = parentShapes.find((pattern) => pattern.test(cluster[0]!.parent));
  if (shape) captures.unshift("(" + shape.source.slice(1, -1) + ")");
  const general = new Set<string>();
  if (tail && /^[A-Za-z]{2,6}$/.test(tail) && cluster.every(({ parent, child }) =>
    /^[A-Za-z]{2,8}\d{2,6}[A-Za-z]+$/.test(parent) && parent.endsWith(tail)
    && /^[-_]?[A-Za-z0-9]{1,12}$/.test(child.slice(parent.length)))) {
    const anchor = escapeLiteral(tail);
    general.add("([A-Za-z]{2,8}\\d{2,6}" + anchor + ")(?![-_]?[A-Za-z0-9]*" + anchor + "$)[-_]?[A-Za-z0-9]{1,12}");
  }
  const sep = cluster[0]!.child[cluster[0]!.parent.length];
  if ((sep === "-" || sep === "_") && cluster.every(({ parent, child }) =>
    !parent.includes(sep) && child[parent.length] === sep)) {
    general.add("([^" + sep + "]+)" + sep + "[A-Za-z0-9][A-Za-z0-9_-]*");
  }
  let best: { branch: string; score: number[] } | undefined;
  for (const branch of [...general, ...captures.map((capture) => capture + suffix)]) {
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
    const singles = result.groups.filter((group) => group.children.length === 1 && !allKnownSkus.has(group.parent)).length;
    // 先排除碰撞和结构冲突。同等安全时优先使用不锁死示例长度的分支。
    const score = [result.collisions.length, conflicts, general.has(branch) ? 0 : 1, singles,
      shape && branch !== captures[0] + suffix ? 1 : 0, -result.parentByChild.size];
    const difference = best ? score.findIndex((value, i) => value !== best!.score[i]) : -1;
    if (!best || (difference >= 0 && score[difference]! < best.score[difference]!)) best = { branch, score };
  }
  return best?.branch;
}

// 仅拆最外层非捕获组，保留后缀里的选择、字符集和转义竖线。
function existingBranches(value: string): string[] {
  if (!value.startsWith("^") || !value.endsWith("$")) return [];
  const body = value.slice(1, -1);
  if (!body.startsWith("(?:") || !body.endsWith(")")) return [body];
  const branches: string[] = [];
  let start = 3;
  let depth = 0;
  let inClass = false;
  for (let i = start; i < body.length - 1; i++) {
    const c = body[i];
    if (c === "\\") { i++; continue; }
    if (c === "[") inClass = true;
    if (c === "]") inClass = false;
    if (inClass) continue;
    if (c === "(") depth++;
    if (c === ")" && --depth < 0) return [body];
    if (c === "|" && !depth) {
      branches.push(body.slice(start, i));
      start = i + 1;
    }
  }
  return [...branches, body.slice(start, -1)];
}

function validExistingRule(rule?: SkuGroupingRule) {
  if (!rule) return;
  try {
    normalizeRule(rule);
    return rule;
  } catch (error) {
    if (!(error instanceof SkuGroupingRuleError)) throw error;
  }
}

export function suggestSkuGroupingRule(records: readonly SkuRecord[], examples: readonly SkuRuleExample[],
  options?: SkuRuleSuggestionOptions): SkuRuleSuggestionResult {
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

  const existing = validExistingRule(options?.existing_rule);
  const insensitive = prefixPairs.some(({ parent, child }) => !child.startsWith(parent))
    || (existing?.type === "regex" && existing.case_insensitive === true);
  const clusters = new Map<string, SkuRuleExample[]>();
  for (const pair of prefixPairs) {
    const key = clusterKey(pair);
    const cluster = clusters.get(key) ?? [];
    cluster.push(pair);
    clusters.set(key, cluster);
  }
  const structure = resolveSkuFamilies(records, { enabled: true, mode: "auto", use_title_prefix: options?.use_title_prefix,
    rule: { type: "separator", value: "-" } });
  const ids = records.filter((row) => row.status === "active" && row.source !== "page").map((row) => row.sku);
  const allKnownSkus = new Set(records.map((row) => row.sku));
  const retained = existing?.type === "regex" ? existingBranches(existing.value).filter((branch) => {
    const candidate = { ...existing, value: "^" + branch + "$", case_insensitive: insensitive };
    const normalized = normalizeRule(candidate);
    const matches = (a: string, b: string) => insensitive ? a.toLowerCase() === b.toLowerCase() : a === b;
    for (const { parent, child } of prefixPairs) {
      const guess = deriveParentSku(child, normalized);
      if (guess && !matches(guess, parent)) return false;
    }
    const result = groupSkuIds(ids, candidate);
    if (!result.groups.length) return false;
    for (const [child, parent] of result.parentByChild) {
      const chosen = structure.parentByChild.get(child);
      if (chosen && !matches(chosen, parent)) return false;
    }
    return true;
  }) : [];
  const combined = new Set(retained);
  const failure = { ok: false, reason: "示例之间的规律不一致，无法用同一条规则准确还原所有父 SKU。" };
  for (const cluster of clusters.values()) {
    const branch = selectBranch(cluster, prefixPairs, ids, structure, insensitive, allKnownSkus);
    if (!branch) return failure;
    combined.add(branch);
  }
  const branches = [...combined];
  const expression = branches.length === 1 ? branches[0] : "(?:" + branches.join("|") + ")";
  const rule: SkuGroupingRule = { type: "regex", value: "^" + expression + "$", parent_source: "auto",
    ...(insensitive ? { case_insensitive: true } : {}) };
  // 不带手动映射单独验证正则，避免示例绑定掩盖错误捕获。
  const restored = groupSkuIds(prefixPairs.flatMap(({ parent, child }) => [parent, child]), rule);
  if (prefixPairs.some(({ parent, child }) => restored.parentByChild.get(child) !== parent)) return failure;
  const mode = options?.mode === "auto" ? "auto" : "rule";
  const config: SkuGroupingConfig = { enabled: true, mode, use_fallback_rule: mode === "auto",
    use_title_prefix: options?.use_title_prefix, rule };
  const before = existing ? resolveSkuFamilies(records, { ...config, rule: existing }) : mode === "auto" ? structure : undefined;
  const after = resolveSkuFamilies(records, { ...config, examples: pairs });
  const preview = familyPreview(records, after);
  const added_children = [...after.parentByChild.keys()].filter((sku) => !before?.parentByChild.has(sku)).length;
  const summary = (mode === "auto" ? "自动识别" : "按 SKU 规则") + "预览，共 " + branches.length
    + " 个规则分支，保留 " + new Set(retained).size + " 个旧分支和 " + manual_count + " 组手动特例。匹配 "
    + preview.parents + " 个父 SKU、" + preview.children + " 个子 SKU，新增归组 " + added_children + " 个子 SKU。";
  return { ok: true, rule, manual_count, rule_branch_count: branches.length, summary, preview, added_children,
    ...(retained.length ? { preserved_existing_rule: true } : {}) };
}
