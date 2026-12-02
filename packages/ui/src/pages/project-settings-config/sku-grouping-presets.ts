import type { SkuGroupingRule } from "@siteindex/shared";

export const trailingNumberPattern = "^(.+?)\\d{1,3}$";
export const recommendedSkuGroupingPattern = "^(.+[A-Za-z])\\d{2}[A-Za-z]{0,3}$";
export const cpParentSkuPattern = "^(.+CP).+$";

export type SimpleSkuGroupingKind = "letter-suffix" | "separator";
export type SimpleSkuParentSource = "auto" | "feed" | "derived";
export interface SimpleSkuGroupingSetting {
  kind: SimpleSkuGroupingKind;
  value: string;
  parentSource: SimpleSkuParentSource;
  caseInsensitive: boolean;
}

export const simpleSkuGroupingKindOptions = [
  { value: "letter-suffix", label: "父 SKU 以指定字母后缀结尾" },
  { value: "separator", label: "首个分隔符前为父 SKU" },
] as const;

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

export const skuGroupingPresetOptions = [
  { value: "recommended-two-digit", label: "父 SKU + 两位序号（可带 1–3 位字母后缀，推荐）" },
  { value: "cp-parent-any-suffix", label: "父 SKU 以 CP 结尾（后接任意非空后缀）" },
  { value: "trailing-number", label: "移除末尾数字序号" },
  { value: "suffix", label: "移除固定后缀" },
  { value: "separator", label: "按分隔符归组" },
  { value: "custom-regex", label: "自定义正则" },
] as const;

export type SkuGroupingPreset = typeof skuGroupingPresetOptions[number]["value"];

const customRegexDefault = "^(.+?)-[A-Z]$";

export function skuGroupingPresetForRule(rule: SkuGroupingRule): SkuGroupingPreset {
  if (rule.type === "suffix") return "suffix";
  if (rule.type === "separator") return "separator";
  if (rule.value === cpParentSkuPattern && rule.parent_source === "feed") return "cp-parent-any-suffix";
  if (rule.value === recommendedSkuGroupingPattern) return "recommended-two-digit";
  return rule.value === trailingNumberPattern ? "trailing-number" : "custom-regex";
}

export function skuGroupingRuleForPreset(preset: SkuGroupingPreset, current: SkuGroupingRule): SkuGroupingRule {
  if (preset === "recommended-two-digit") return { type: "regex", value: recommendedSkuGroupingPattern };
  if (preset === "cp-parent-any-suffix") return { type: "regex", value: cpParentSkuPattern, parent_source: "feed" };
  if (preset === "trailing-number") return { type: "regex", value: trailingNumberPattern };
  if (preset === "suffix") return current.type === "suffix" ? current : { type: "suffix", value: "-G" };
  if (preset === "separator") return current.type === "separator" ? current : { type: "separator", value: "-" };
  return current.type === "regex" && current.value !== recommendedSkuGroupingPattern && current.value !== trailingNumberPattern
    ? current
    : { type: "regex", value: customRegexDefault };
}

export function skuGroupingExample(rule: SkuGroupingRule): string {
  if (rule.type === "regex" && rule.value === cpParentSkuPattern) {
    return "DEMO001CP1 → DEMO001CP；DEMO001CP01BLUE → DEMO001CP";
  }
  if (rule.type === "suffix") {
    return rule.value ? `DEMO001A${rule.value} → DEMO001A` : "请填写固定后缀";
  }
  if (rule.type === "separator") {
    return rule.value ? `DEMO001A${rule.value}01 → DEMO001A` : "请填写分隔符";
  }
  const samples = ["DEMO001CP01", "DEMO001CP01B", "DEMO001CP1A01", "DEMO001CP", "DEMO001"];
  try {
    const expression = new RegExp(rule.value);
    for (const sku of samples) {
      const match = expression.exec(sku);
      if (!match) continue;
      return match[1] ? `${sku} → ${match[1]}` : `${sku} → 正则需包含父 SKU 捕获组`;
    }
    return `${samples[0]} → 当前规则未匹配示例`;
  } catch {
    return "正则格式无效，暂无法生成示例";
  }
}
