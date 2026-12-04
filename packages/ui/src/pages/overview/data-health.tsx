import { useNavigate } from "react-router-dom";
import type { InventorySummary, RunLog, SeoSummary } from "@siteindex/shared";
import { SummaryLine, type SummaryLineItem } from "../../components";

interface DataHealthBarProps {
  projectId: string;
  runs: readonly RunLog[] | undefined;
  inventory: InventorySummary | undefined;
  seo: SeoSummary | undefined;
}

function latestByJob(runs: readonly RunLog[] | undefined, job: RunLog["job"]): RunLog | undefined {
  return runs?.find((run) => run.job === job);
}

function numericKpi(seo: SeoSummary | undefined): number | null {
  const first = seo?.kpis.find((kpi) => /页|page/i.test(kpi.label));
  if (!first) return null;
  const parsed = Number(String(first.value).replace(/,/g, ""));
  return Number.isFinite(parsed) ? parsed : null;
}

export function DataHealthBar({ projectId, runs, inventory, seo }: DataHealthBarProps) {
  const navigate = useNavigate();
  const daily = latestByJob(runs, "daily");
  const weekly = latestByJob(runs, "weekly");
  const validate = latestByJob(runs, "validate");

  const droppedTotal =
    (daily?.counts?.dropped_no_id ?? 0)
    + (daily?.counts?.dropped_duplicate ?? 0)
    + (daily?.counts?.dropped_missing_price_or_link ?? 0);

  const feedValue = daily?.counts?.feed_items ?? daily?.counts?.written ?? inventory?.product_management?.total_rows ?? 0;
  const pagesValue = weekly?.counts?.pages ?? numericKpi(seo) ?? 0;
  const todayChanges = inventory?.today.length ?? 0;
  const validateErrors = (validate?.counts?.error ?? 0) + (validate?.counts?.missing ?? 0);

  const items: SummaryLineItem[] = [
    {
      id: "health-feed",
      label: droppedTotal > 0 ? `Feed 条目（丢弃 ${droppedTotal}）` : "Feed 条目",
      value: feedValue,
      active: false,
      onToggle: () => navigate(`/p/${projectId}/products`),
    },
    {
      id: "health-pages",
      label: "抓取页面",
      value: pagesValue,
      active: false,
      onToggle: () => navigate(`/p/${projectId}/seo`),
    },
    {
      id: "health-changes",
      label: "今日库存变更",
      value: todayChanges,
      active: false,
      onToggle: () => navigate(`/p/${projectId}/products`),
    },
    {
      id: "health-validate",
      label: "校验异常",
      value: validateErrors,
      active: false,
      onToggle: () => navigate(`/p/${projectId}/runs`),
    },
  ];

  return <SummaryLine items={items} ariaLabel="项目数据健康状态" />;
}
