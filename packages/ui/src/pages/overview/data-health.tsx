import { Fragment } from "react";
import { InfoTooltip } from "../../components";
import { useNavigate } from "react-router-dom";
import type { InventorySummary, RunLog, SeoSummary } from "@siteindex/shared";

interface DataHealthBarProps {
  projectId: string;
  runs: readonly RunLog[] | undefined;
  runsError?: boolean;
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

export function DataHealthBar({ projectId, runs, runsError, inventory, seo }: DataHealthBarProps) {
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
  const validateErrors = runsError ? "无法确认" : !runs ? "读取中…" : !validate ? "未校验"
    : !validate.counts || validate.counts.errors == null ? "无法确认"
      : validate.counts.errors + (validate.counts.missing ?? 0) + (validate.counts.conflict_copy ?? 0);

  const items = [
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
      onToggle: () => navigate(`/p/${projectId}/products?summary_metric=changed`),
    },
    {
      id: "health-validate",
      label: "校验异常",
      value: validateErrors,
      active: false,
      onToggle: () => navigate(`/p/${projectId}/settings/files`),
    },
  ];

  return <div className="si-summary-line" role="group" aria-label="项目数据健康状态">
    {items.map((item) => <Fragment key={item.id}>
      <button type="button" className="si-summary-line-item" aria-pressed={item.active} onClick={item.onToggle}>
        <span>{item.label}</span><strong>{item.value.toLocaleString()}</strong>
      </button>
      {item.id === "health-feed" && droppedTotal > 0 && <InfoTooltip label="Feed 丢弃统计说明" content="丢弃条目包括缺少商品 ID、SKU 重复或缺少价格或链接的记录。" />}
    </Fragment>)}
  </div>;
}
