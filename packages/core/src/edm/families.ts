import type { SkuGroupingRule, SkuRecord } from "@siteindex/shared";
import { groupSkuIds } from "../inventory/sku-grouping";
import { compareKeys } from "../io/compare";

/** Explicit parent links supplement configured grouping and work without a grouping rule. */
export function edmFamilies(skus: readonly SkuRecord[], grouping?: { enabled: boolean; rule: SkuGroupingRule } | null) {
  const active = skus.filter((row) => row.status === "active");
  const byChild = new Map<string, string>();
  if (grouping?.enabled) for (const group of groupSkuIds(active.map((row) => row.sku), grouping.rule).groups) {
    for (const child of group.children) byChild.set(child, group.parent);
  }
  const byProduct = new Map<string, SkuRecord[]>();
  for (const row of active) byProduct.set(row.product_id, [...(byProduct.get(row.product_id) ?? []), row]);
  for (const [parent, members] of byProduct) if (!grouping?.enabled && parent && members.length > 1) {
    for (const row of members) if (row.sku !== parent && !byChild.has(row.sku)) byChild.set(row.sku, parent);
  }
  for (const row of active) if (row.parent_sku && row.parent_sku !== row.sku) byChild.set(row.sku, row.parent_sku);
  const groups = new Map<string, string[]>();
  for (const [child, parent] of byChild) groups.set(parent, [...(groups.get(parent) ?? []), child]);
  return [...groups].map(([parent, children]) => ({ parent, children: children.sort(compareKeys) }))
    .sort((a, b) => compareKeys(a.parent, b.parent));
}
