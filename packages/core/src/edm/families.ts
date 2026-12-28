import type { SkuGroupingConfig, SkuRecord } from "@siteindex/shared";
import { resolveSkuFamilies } from "../inventory/sku-families";

export function edmFamilies(skus: readonly SkuRecord[], grouping?: SkuGroupingConfig | null) {
  return resolveSkuFamilies(skus, grouping).groups;
}
