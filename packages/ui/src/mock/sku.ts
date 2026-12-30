import type { SiteIndexApi, SkuFamilyBasis, SkuFamilyReason, SkuGroupingConfig, SkuGroupingPreview, SkuGroupingRule, SkuRuleExample, SkuRuleSuggestionOptions, SkuRuleSuggestionResult, SkuStockView } from "@siteindex/shared";
import { groupingMode, usesSkuRule } from "../pages/project-settings-config/sku-grouping-preview";
import { projectConfigs, projectKey, reply, rowsByProject } from "./context";
import { skuTemplateForRule, groupingExamplesError, recommendedSkuGroupingPattern, trailingNumberPattern } from "../pages/project-settings-config/sku-grouping-presets";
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
const variants: { sku: string; title: string; source?: "feed" | "page"; parent_sku?: string; item_group?: string; same_page?: string }[] = [
  { sku: "DEMO1223CP2S01", title: "示例灯具" },
  { sku: "PROD1001", title: "示例收纳袋" },
  { sku: "PROD1001-Dark-Red", title: "示例收纳袋 · 深红色" },
  { sku: "DEMO001CP01B", title: "示例背包 · 蓝色" },
  { sku: "DEMO001CP02G", title: "示例背包 · 绿色" },
  { sku: "DEMO-A", title: "示例杯 · 小号", parent_sku: "DEMO-P", item_group: "DEMO-F" },
  { sku: "DEMO-B", title: "示例杯 · 大号", parent_sku: "DEMO-P", item_group: "DEMO-F" },
  { sku: "DEMO02-A", title: "示例帽 · 红色", item_group: "DEMO-F", same_page: "DEMO02" },
  { sku: "DEMO02-B", title: "示例帽 · 白色", item_group: "DEMO-F", same_page: "DEMO02" },
  { sku: "DEMO03-S", title: "示例手套 · 小号", same_page: "DEMO03" },
  { sku: "DEMO03-L", title: "示例手套 · 大号", same_page: "DEMO03" },
  ...["露营灯", "登山杖", "防水袋", "折叠椅", "野餐垫", "保温壶"].flatMap((name, index) => [
    { sku: "OUT" + index + "-RED", title: "户外系列" + name + " - 红色" },
    { sku: "OUT" + index + "-BLUE", title: "户外系列" + name + " - 蓝色" },
  ]),
  { sku: "ABC-RED-L", title: "示例外套 · 红色" },
  { sku: "10025", title: "示例套装" },
  { sku: "10025-1", title: "示例套装 · 一件装" },
  { sku: "DMBF125CP", title: "示例主款 · 白色" },
  { sku: "DMBF176CP", title: "示例主款 · 蓝色" },
  ...Array.from({ length: 7 }, (_, i) => ({
    sku: "DEMO-PAGE-0" + (i + 1), title: "示例单页商品 " + (i + 1), source: "page" as const,
  })),
];

const mainTitle = (title: string) => title.split(/\s+[·–—-]\s+/)[0]!.trim();

function safeCommonSkuStem(a: string, b: string) {
  if (/CP$/i.test(a) && /CP$/i.test(b)) return;
  let length = 0;
  while (length < a.length && a[length] === b[length]) length++;
  let stem = a.slice(0, length);
  if (/^\d/.test(a.slice(length)) || /^\d/.test(b.slice(length))) stem = stem.replace(/\d+$/, "");
  stem = stem.replace(/[-_./\s]+$/, "");
  const shortest = Math.min(a.length, b.length);
  if (stem.length < 3 || stem.length >= shortest || stem.length < shortest / 2) return;
  if (/^[a-z]+$/i.test(stem) && [a, b].some(sku => /^[-_./]?\d/.test(sku.slice(stem.length)))) return;
  return stem;
}

function titleParent(row: typeof variants[number], candidates: typeof variants) {
  const title = mainTitle(row.title);
  const peer = candidates.find(item => item.sku !== row.sku && mainTitle(item.title) === title && item.title !== row.title);
  if (peer) return safeCommonSkuStem(row.sku, peer.sku);
}

function legacyReason(basis: SkuFamilyBasis): basis is SkuFamilyReason {
  return basis !== "manual" && basis !== "title_prefix";
}

function skuMatcher(config: SkuGroupingConfig, rows: readonly { sku: string }[]) {
  const { rule } = config;
  const mode = groupingMode(config);
  const applyRule = usesSkuRule(config);
  const insensitive = rule.type === "regex" && rule.case_insensitive;
  const key = (sku: string) => insensitive ? sku.toLowerCase() : sku;
  const source = rule.type === "regex" ? rule.parent_source ?? "derived" : "derived";
  const regex = applyRule && rule.type === "regex" ? new RegExp(rule.value, insensitive ? "i" : "") : null;
  const catalog = new Map(rows.map(({ sku }) => [key(sku), sku]));
  const canonical = new Map(rows.map(({ sku }) => [sku.toLowerCase(), sku]));
  const manual = new Map((mode === "off" ? [] : config.examples ?? []).map(({ child, parent }) =>
    [child.toLowerCase(), canonical.get(parent.toLowerCase()) ?? parent]));
  function derive(sku: string) {
    let candidate: string | undefined;
    if (applyRule && rule.value) {
      if (rule.type === "regex") candidate = regex?.exec(sku)?.slice(1).find(Boolean);
      else if (rule.type === "suffix" && sku.endsWith(rule.value)) candidate = sku.slice(0, -rule.value.length);
      else if (rule.type === "separator" && sku.includes(rule.value)) candidate = sku.slice(0, sku.lastIndexOf(rule.value));
    }
    if (candidate && key(candidate) === key(sku)) candidate = undefined;
    const actual = candidate && catalog.get(key(candidate));
    const collision = actual && source === "derived" ? actual : undefined;
    return { candidate, collision, parent: collision ? undefined : actual || (source !== "feed" ? candidate : undefined) };
  }
  const anchored = skuTemplateForRule(rule)?.kind === "letter-suffix";
  const needsSibling = (parent: string) => mode === "auto" && !anchored && !catalog.has(key(parent));
  return { mode, applyRule, key, manual, derive, needsSibling };
}

export function mockSkuFamilies(id: string) {
  const project = projectKey(id);
  const config = projectConfigs[project].sku_grouping;
  const stocks = rowsByProject[project];
  const children = new Map<string, SkuStockView[]>();
  if (!config || groupingMode(config) === "off") {
    return { rows: stocks.map(row => ({ ...row, parent_sku: null })), children };
  }
  const { mode, key, manual, derive, needsSibling } = skuMatcher(config, stocks);
  const inferred = new Map<string, string[]>();
  const parents = new Map<string, string>();
  for (const row of stocks) {
    const assigned = manual.get(row.sku.toLowerCase()) ?? (mode === "auto" ? row.parent_sku : null);
    if (assigned) {
      parents.set(row.sku, assigned);
      continue;
    }
    const parent = derive(row.sku).parent;
    if (parent) {
      const group = inferred.get(key(parent)) ?? [parent];
      group.push(row.sku);
      inferred.set(key(parent), group);
    } else if (!config.mode && row.parent_sku) {
      parents.set(row.sku, row.parent_sku);
    }
  }
  for (const [parent, ...members] of inferred.values()) {
    if (!parent || (members.length === 1 && needsSibling(parent))) continue;
    for (const sku of members) parents.set(sku, parent);
  }
  const rows = stocks.map(stock => {
    const parent = parents.get(stock.sku) ?? null;
    const row = { ...stock, parent_sku: parent };
    if (parent) {
      const members = children.get(parent) ?? [];
      members.push(row);
      children.set(parent, members);
    }
    return row;
  });
  return { rows, children };
}

function previewFamilies(config: SkuGroupingConfig): SkuGroupingPreview {
  const { mode, applyRule, key, manual, derive, needsSibling } = skuMatcher(config, variants);
  const by_reason = { parent_sku: 0, manual: 0, item_group: 0, same_page: 0, title_prefix: 0, rule: 0 };
  const groups = new Map<string, SkuGroupingPreview["samples"][number]>();
  const skipped = new Map<string, string[]>();
  const conflicts: NonNullable<SkuGroupingPreview["conflicts"]> = [];
  const unmatched_samples: NonNullable<SkuGroupingPreview["unmatched_samples"]> = [];
  function explicit(row: typeof variants[number]): [SkuFamilyBasis, string] | undefined {
    const parent = manual.get(row.sku.toLowerCase());
    if (parent) return ["manual", parent];
    if (mode === "auto" && row.parent_sku) return ["parent_sku", row.parent_sku];
    if (mode === "auto" && row.item_group) return ["item_group", row.item_group];
    if (mode === "auto" && row.same_page) return ["same_page", row.same_page];
  }
  const pages = variants.filter(row => row.source === "page" && !explicit(row));
  const candidates = variants.filter(row => !pages.includes(row));
  const remaining = candidates.filter(row => !explicit(row) && !(mode === "rule" && derive(row.sku).parent));
  const fallbackParents = new Map<string, number>();
  if (mode === "auto" && applyRule) {
    for (const row of remaining) {
      if (config.use_title_prefix && titleParent(row, remaining)) continue;
      const { parent } = derive(row.sku);
      if (parent) fallbackParents.set(key(parent), (fallbackParents.get(key(parent)) ?? 0) + 1);
    }
  }
  for (const row of candidates) {
    const { sku, title } = row;
    const ruleMatch = derive(sku);
    if (mode === "auto" && ruleMatch.parent && !explicit(row) && fallbackParents.get(key(ruleMatch.parent)) === 1
      && needsSibling(ruleMatch.parent)) ruleMatch.parent = undefined;
    const suggested = titleParent(row, remaining);
    const titleMatch = config.use_title_prefix && mode !== "off" && remaining.includes(row) && suggested !== sku ? suggested : undefined;
    const [reason, parent] = explicit(row) ?? (titleMatch ? ["title_prefix", titleMatch] : ["rule", ruleMatch.parent]);
    const { candidate } = ruleMatch;
    const collision = !parent && ruleMatch.collision;
    if (collision) skipped.set(collision, [...(skipped.get(collision) ?? []), sku]);
    if (!parent) {
      const suggestion = suggested || sku.split("-")[0];
      const reason = mode === "off" ? "grouping_off" : collision ? "collision_skipped" : applyRule ? "no_rule_match" : "single_product";
      unmatched_samples.push({ sku, title, suggested_parent: suggestion !== sku ? suggestion : undefined, reason, kind: reason, source: "feed" });
      continue;
    }
    if (reason !== "rule" && candidate && key(parent) !== key(candidate)) {
      conflicts.push({ sku, chosen_parent: parent, rule_parent: candidate, ...(legacyReason(reason) ? { chosen_reason: reason }
        : { chosen_reason: "parent_sku" as const, chosen_basis: reason }) });
    }
    by_reason[reason]++;
    const group: SkuGroupingPreview["samples"][number] = groups.get(key(parent)) ?? {
      parent, children: [], title: mainTitle(title), basis: reason, ...(legacyReason(reason) && { reason }),
    };
    group.children.push(sku);
    groups.set(key(parent), group);
  }
  const pageSamples = pages.filter(row => !groups.has(key(row.sku))).map(({ sku, title }) => ({ sku, title }));
  const unmatched = unmatched_samples.filter(row => !groups.has(key(row.sku)));
  return {
    mode, by_reason, parents: groups.size, children: candidates.length - unmatched_samples.length,
    page_discovered: pageSamples.length, page_discovered_samples: pageSamples,
    samples: [...groups.values()], unmatched: unmatched.length, unmatched_samples: unmatched, conflicts,
    collisions: Array.from(skipped, ([parent, children]) => ({ parent, children })),
  };
}

// 仅拆开最外层的并列分支，捕获组和字符集内部的竖线仍属于原表达式。
function existingBranches(value: string) {
  if (!value.startsWith("^") || !value.endsWith("$")) return [];
  const body = value.slice(1, -1);
  if (!body.startsWith("(?:") || !body.endsWith(")")) return [body];
  let depth = 0;
  let start = 3;
  let inClass = false;
  const branches: string[] = [];
  for (let i = start; i < body.length - 1; i++) {
    const char = body[i];
    if (char === "\\") { i++; continue; }
    if (char === "[") inClass = true;
    if (char === "]") inClass = false;
    if (inClass) continue;
    if (char === "(") depth++;
    if (char === ")" && --depth < 0) return [body];
    if (!depth && char === "|") {
      branches.push(body.slice(start, i));
      start = i + 1;
    }
  }
  return [...branches, body.slice(start, -1)];
}

function suggestRule(examples: SkuRuleExample[], options?: SkuRuleSuggestionOptions): SkuRuleSuggestionResult {
  const error = groupingExamplesError(examples);
  if (error || !examples.length) return { ok: false, reason: error || "请填写一组父子 SKU 示例。" };
  const pairs = examples.filter(({ child, parent }) => child.startsWith(parent));
  const manual_count = examples.length - pairs.length;
  if (!pairs.length) return { ok: true, manual_only: true, manual_count, summary: "保存后将按示例直接归组，现有规则保持不变。" };
  const existing = options?.existing_rule;
  const insensitive = existing?.type === "regex" && existing.case_insensitive;
  const flags = insensitive ? "i" : "";
  const key = (sku: string) => insensitive ? sku.toLowerCase() : sku;
  const retained = existing?.type === "regex" ? existingBranches(existing.value).filter(branch => {
    const regex = new RegExp("^(?:" + branch + ")$", flags);
    return pairs.every(({ parent, child }) => {
      const match = regex.exec(child)?.slice(1).find(Boolean);
      return !match || key(match) === key(parent);
    });
  }) : [];
  const patterns = new Set(retained);
  for (const { parent, child } of pairs) {
    const suffix = child.slice(parent.length).replace(/\d+|[A-Za-z]+|[.*+?^$(){}|[\]\\]/g, part =>
      /^\d/.test(part) ? "\\d{" + part.length + "}" : /^[A-Za-z]/.test(part) ? "[A-Za-z]{" + part.length + "}" : "\\" + part);
    const anchor = parent.match(/[A-Za-z]+$/)?.[0] ?? (/\d$/.test(parent) ? "\\d" : "");
    const stem = /^[a-z]{2,8}\d{2,5}CP$/i.test(parent) ? "[A-Za-z]{2,8}\\d{2,5}CP" : anchor ? ".*" + anchor : ".+?";
    patterns.add("(" + stem + ")" + suffix);
  }
  const branches = [...patterns];
  const value = "^" + (branches.length > 1 ? "(?:" + branches.join("|") + ")" : branches[0]) + "$";
  const expression = new RegExp(value, flags);
  if (!pairs.every(({ parent, child }) => expression.exec(child)?.slice(1).find(Boolean) === parent)) {
    return { ok: false, reason: "示例的父子关系不一致，请核对变体后缀。" };
  }
  const rule = { type: "regex", parent_source: "auto", value, ...(insensitive && { case_insensitive: true }) } as const;
  const mode = options?.mode === "auto" ? "auto" : "rule";
  return { ok: true, rule, manual_count, rule_branch_count: branches.length, preserved_existing_rule: retained.length > 0,
    summary: "已识别 " + branches.length + " 种命名规律，另有 " + manual_count + " 组按示例指定。",
    preview: previewFamilies({ mode, enabled: true, use_fallback_rule: mode === "auto", use_title_prefix: options?.use_title_prefix, rule }) };
}

export function createSkuMock(): NonNullable<SiteIndexApi["sku"]> {
  return {
    previewFamilies: (_id, config) => reply(() => previewFamilies(config)),
    suggestRule: (_id, examples, options) => reply(() => suggestRule(examples, options)),
    previewGrouping: (_projectId, rule) => reply(() => previewForRule(rule)),
  };
}
