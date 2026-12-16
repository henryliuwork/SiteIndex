export type AnalyticsInstructionSource = "ga4" | "gsc";

export interface AnalyticsInstructionProject {
  id: string;
  name: string;
  domain: string;
  path: string;
}

export interface AnalyticsAvailableRange {
  from: string;
  to: string;
}

const SOURCE_DETAILS: Record<AnalyticsInstructionSource, { label: string; path: string; metrics: string }> = {
  ga4: {
    label: "Google Analytics 4",
    path: "DATA_ROOT/analytics/ga4.json",
    metrics: "sessions、active_users、key_events",
  },
  gsc: {
    label: "Google Search Console",
    path: "DATA_ROOT/analytics/gsc.json",
    metrics: "clicks、impressions、ctr、position",
  },
};

export function buildAnalyticsAgentInstruction(
  source: AnalyticsInstructionSource,
  project: AnalyticsInstructionProject,
  availableRange?: AnalyticsAvailableRange | null,
): string {
  const details = SOURCE_DETAILS[source];
  const dateAvailability = availableRange
    ? `${availableRange.from} 至 ${availableRange.to}`
    : "没有可用的上次快照日期范围；先检查该来源实际数据日期，不要推测覆盖范围";

  return [
    `# 更新此项目的 ${details.label} 数据`,
    `- 项目 ID：${project.id}`,
    `- 项目名称：${project.name}`,
    `- 站点：${project.domain}`,
    `- 项目目录：${project.path}`,
    "",
    "请按此项目提供的 siteindex-data 指引，先确认项目身份与 DATA_ROOT，再读取该来源实际可用的日期范围。",
    `- 上次快照日期范围：${dateAvailability}。这表示快照已记录的窗口，不等于来源全部可用日期。`,
    "- 默认查询最近 28 个完整自然日；如果来源不能覆盖完整窗口，使用实际可用日期并在结果中如实记录 from/to。",
    `- 只写入 ${details.path}；不得修改该目录之外的项目文件或另一个分析来源文件。`,
    "- 写入前按 siteindex-data 指引确认 DATA_ROOT；workspace 项目读取 workspace manifest，legacy 项目按指引解析，不要猜测路径。",
    "- 仅在来源查询成功且结果通过格式与项目归属校验后更新快照。查询失败、无权限、数据无效或项目不匹配时，不得新建空快照，也不得覆盖已有文件。",
    `- 输出 JSON 快照：version 必须为 1，source 必须为 "${source}"，site_url 使用该项目站点，from/to 记录实际查询窗口，updated_at 使用带时区的 ISO 8601 时间，totals 使用来源汇总，pages 为页面明细数组且每项必须有 url。`,
    `- 指标字段为 ${details.metrics}。保留真实 0，缺失指标写 null；totals 必须来自来源汇总，不得从页面明细相加推算。${source === "gsc" ? " ctr 使用 0–1 比例值。" : ""}`,
    "- 完成后说明实际 from/to、更新时间、更新的文件路径，以及未能取得的数据；不要声称未完成的查询已成功。",
  ].join("\n");
}
