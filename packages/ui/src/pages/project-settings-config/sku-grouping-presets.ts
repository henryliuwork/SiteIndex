import type { SkuGroupingRule, SkuRuleExample } from "@siteindex/shared";

export const trailingNumberPattern = "^(.+?)\\d{1,3}$";
export const recommendedSkuGroupingPattern = "^(.+[A-Za-z])\\d{2}[A-Za-z]{0,3}$";
const markerTail = ")[-_]?([A-Za-z0-9]+)$";
const firstHyphenPattern = "^([^-]+)-(.+)$";
export const cpParentSkuPattern = "^(.+CP" + markerTail;

export function skuTemplateRule(marker?: string): SkuGroupingRule {
  return {
    type: "regex", parent_source: "auto", case_insensitive: true,
    value: marker === undefined ? firstHyphenPattern : "^(.+" + escapeRegexLiteral(marker) + markerTail,
  };
}

export function skuTemplateForRule(rule: SkuGroupingRule) {
  if (rule.type !== "regex" || rule.parent_source !== "auto" || !rule.case_insensitive) return null;
  if (rule.value === firstHyphenPattern) return { kind: "separator", value: "-", label: '首连字符 "-" 变体' } as const;
  if (rule.value.startsWith("^(.+") && rule.value.endsWith(markerTail)) {
    const value = rule.value.slice(4, -markerTail.length);
    if (/^[A-Za-z]*$/.test(value)) return { kind: "letter-suffix", value, label: "父 SKU 固定结尾（" + value + "）" } as const;
  }
  return null;
}

export type SimpleSkuGroupingKind = "letter-suffix" | "separator";
export type SimpleSkuParentSource = "auto" | "feed" | "derived";
export interface SimpleSkuGroupingSetting {
  kind: SimpleSkuGroupingKind;
  value: string;
  parentSource: SimpleSkuParentSource;
  caseInsensitive: boolean;
}

export const simpleSkuParentSourceOptions = [
  { value: "auto", label: "自动（优先实际父 SKU，无则虚拟归组）" },
  { value: "derived", label: "虚拟父 SKU（由子 SKU 推导）" },
  { value: "feed", label: "实际父 SKU（必须存在于 Feed）" },
] as const;

function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function unescapeRegexLiteral(value: string): string {
  return value.replace(/\\(.)/g, "$1");
}

export function simpleSkuGroupingValueError(kind: SimpleSkuGroupingKind, value: string): string | null {
  if (!value.trim()) return kind === "letter-suffix" ? "请输入父 SKU 末尾字母。" : "请输入分隔符。";
  if (value !== value.trim()) return "请移除首尾空格。";
  if (kind === "letter-suffix" && !/^[A-Za-z]+$/.test(value)) return "末尾标记只支持英文字母，例如 CP。";
  return null;
}

export function expandExamples(rows: SkuRuleExample[]): SkuRuleExample[] {
  return rows.flatMap(({ parent, child }) => parent.trim()
    ? child.split(/[\s,，、]+/).filter(Boolean).map(sku => ({ parent: parent.trim(), child: sku }))
    : []);
}

export function parseExamplePaste(text: string): SkuRuleExample[] {
  return text.split(/\r?\n/).filter(line => line.trim()).map((line, index) => {
    const match = /^([^\s,，、:：]+?)\s*(?:->|[:：,，、]|\s)\s*(.+)$/.exec(line.trim());
    if (!match || !/[^\s,，、]/.test(match[2]!)) throw new Error("请核对第 " + (index + 1) + " 行的父、子 SKU。");
    return { parent: match[1]!, child: match[2]! };
  });
}

export function groupingExamplesError(examples: SkuRuleExample[]): string | null {
  if (examples.length > 500) return "最多支持 500 组父子 SKU 示例。";
  const parents = new Map<string, string>();
  for (const { parent, child } of examples) {
    const childKey = child.toLowerCase();
    const parentKey = parent.toLowerCase();
    if (parentKey === childKey) return "父 SKU 和子 SKU 不能相同。";
    if (parents.has(childKey) && parents.get(childKey) !== parentKey) return "同一子 SKU 不能指定多个父 SKU。";
    parents.set(childKey, parentKey);
  }
  return null;
}

export function simpleSkuGroupingRuleForSetting(setting: SimpleSkuGroupingSetting): SkuGroupingRule {
  const literal = escapeRegexLiteral(setting.value);
  const value = setting.kind === "letter-suffix"
    ? `^(.+${literal})(.+)$`
    : `^(.+?)${literal}(.+)$`;
  return {
    type: "regex",
    value,
    parent_source: setting.parentSource,
    case_insensitive: setting.caseInsensitive,
  };
}

export function simpleSkuGroupingSettingForRule(rule: SkuGroupingRule): SimpleSkuGroupingSetting | null {
  if (rule.type !== "regex" || (rule.parent_source !== "auto" && rule.parent_source !== "feed" && rule.parent_source !== "derived") || typeof rule.case_insensitive !== "boolean") return null;
  const common = { parentSource: rule.parent_source, caseInsensitive: rule.case_insensitive };
  const template = skuTemplateForRule(rule);
  if (template?.value) return { ...common, kind: template.kind, value: template.value };
  const letterPrefix = "^(.+";
  const letterSuffix = ")(.+)$";
  if (rule.value.startsWith(letterPrefix) && rule.value.endsWith(letterSuffix)) {
    const value = unescapeRegexLiteral(rule.value.slice(letterPrefix.length, -letterSuffix.length));
    const candidate: SimpleSkuGroupingSetting = { ...common, kind: "letter-suffix", value };
    if (/^[A-Za-z]+$/.test(value) && simpleSkuGroupingRuleForSetting(candidate).value === rule.value) return candidate;
  }

  const separatorPrefix = "^(.+?)";
  const separatorSuffix = "(.+)$";
  if (rule.value.startsWith(separatorPrefix) && rule.value.endsWith(separatorSuffix)) {
    const value = unescapeRegexLiteral(rule.value.slice(separatorPrefix.length, -separatorSuffix.length));
    const candidate: SimpleSkuGroupingSetting = { ...common, kind: "separator", value };
    if (value && simpleSkuGroupingRuleForSetting(candidate).value === rule.value) return candidate;
  }
  return null;
}

export const modeLabels = { auto: "自动识别", rule: "仅按 SKU 规则", off: "不分组" } as const;
export const ruleLabels = { regex: "正则表达式", separator: "分隔符", suffix: "固定后缀" } as const;

export function groupingRuleError(rule: SkuGroupingRule): string | null {
  if (skuTemplateForRule(rule)?.value === "") return "请输入父 SKU 末尾字母。";
  if (!rule.value.trim()) return "请填写规则值。";
  if (rule.type === "regex") {
    try { new RegExp(rule.value); } catch { return "正则表达式语法无效。"; }
  }
  return null;
}
