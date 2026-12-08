import type { ScenarioResultMetadata } from "@siteindex/shared";

export function seoDataUnavailable(metadata: ScenarioResultMetadata | undefined): string | null {
  if (!metadata) return "缺少数据质量信息，无法确认 SEO 状态。";
  const reasons = [
    ...(!metadata.sources.length ? ["缺少 SEO 数据来源"] : []),
    ...(metadata.quality !== "complete" ? [metadata.quality === "partial" ? "数据不完整" : "数据不可信"] : []),
    ...(metadata.missing_fields.length ? [`缺少字段：${metadata.missing_fields.join("、")}`] : []),
    ...metadata.anomalies.map((item) => item.message),
  ];
  return reasons.length ? reasons.join("；") : null;
}
