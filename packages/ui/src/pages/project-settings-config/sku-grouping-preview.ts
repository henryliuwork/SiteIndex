import type { SiteIndexApi, SkuFamilyBasis, SkuFamilyReason, SkuGroupingConfig, SkuGroupingMode, SkuGroupingPreview, SkuGroupingRule, SkuUnmatchedReason } from "@siteindex/shared";

export function groupingMode(config?: SkuGroupingConfig): SkuGroupingMode {
  return config?.mode ?? (config?.enabled ? "rule" : "off");
}

export const isSkuGroupingActive = (config?: SkuGroupingConfig) => groupingMode(config) !== "off";
export const usesSkuRule = (config: SkuGroupingConfig) =>
  groupingMode(config) === "rule" || (groupingMode(config) === "auto" && config.use_fallback_rule === true);

export const reasonLabels: Record<SkuFamilyReason, string> = {
  item_group: "Feed 分组", parent_sku: "父 SKU 字段", same_page: "同商品页", rule: "命名规则",
};
export const basisLabels: Record<SkuFamilyBasis, string> = {
  parent_sku: "父 SKU 字段", manual: "示例指定", item_group: "Feed 变体组",
  same_page: "同商品页", title_prefix: "标题前缀", rule: "命名规则",
};
export const unmatchedLabels: Record<SkuUnmatchedReason, string> = {
  single_product: "独立单品", no_rule_match: "未命中规则", collision_skipped: "父项同名跳过", grouping_off: "未启用分组",
};

export function reasonItems(counts: SkuGroupingPreview["by_reason"]) {
  if (!counts || !Object.keys(counts).length) return [];
  return (Object.keys(basisLabels) as SkuFamilyBasis[])
    .filter(basis => (basis !== "manual" && basis !== "title_prefix") || counts[basis] !== undefined)
    .map(basis => ({ basis, label: basisLabels[basis], value: counts[basis] ?? 0 }));
}

type PreviewInput = SkuGroupingConfig | SkuGroupingRule;

export function skuGroupingPreviewQueryKey(projectId: string, input: PreviewInput) {
  return ["sku-grouping-preview", projectId, input] as const;
}

export async function fetchSkuGroupingPreview(
  api: Pick<SiteIndexApi, "sku">,
  projectId: string,
  input: PreviewInput,
): Promise<SkuGroupingPreview> {
  if ("rule" in input && api.sku?.previewFamilies) return api.sku.previewFamilies(projectId, input);
  if (!api.sku?.previewGrouping) {
    throw new Error("当前运行环境未提供 SKU 分组预览 IPC，请更新桌面应用后重试。");
  }
  return api.sku.previewGrouping(projectId, "rule" in input ? input.rule : input);
}
