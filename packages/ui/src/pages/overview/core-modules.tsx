import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { InventorySummary, ProjectTodo, ProjectTodosResult, SeoIssue, SeoPageTableResult, SeoSummary } from "@siteindex/shared";
import { api } from "../../api";
import { ApiErrorNotice, Button, Chip, Notice, Segmented, useToast } from "../../components";

export type ModuleQuery<T> = { data: T | undefined; isPending: boolean; isError: boolean; error: unknown; refetch: () => unknown };

export function Module({ title, to, children }: { title: string; to: string; children: ReactNode }) {
  return <section className="si-overview-module si-panel" aria-label={title}>
    <h2><Link to={to}>{title}</Link></h2>
    {children}
  </section>;
}

export function Metric({ label, value, to, tone }: { label: string; value: string; to?: string; tone?: "danger" }) {
  const content = <><span>{label}</span><strong className={tone === "danger" ? "is-danger" : undefined}>{value}</strong></>;
  return to ? <Link className="si-overview-module-metric" to={to}>{content}</Link>
    : <div className="si-overview-module-metric">{content}</div>;
}

type ReminderModuleKey = "all" | "products" | "edm" | "runs";

function reminderModuleOf(ruleId: string): Exclude<ReminderModuleKey, "all"> {
  if (ruleId.startsWith("edm.")) return "edm";
  if (ruleId.startsWith("sync.") || ruleId.startsWith("run.")) return "runs";
  return "products";
}

const reminderModuleLabels: Record<Exclude<ReminderModuleKey, "all">, string> = {
  products: "产品",
  edm: "EDM",
  runs: "抓取任务",
};

export function TodoModule({ id, available, query }: { id: string; available: boolean; query: ModuleQuery<ProjectTodosResult> }) {
  const to = `/p/${encodeURIComponent(id)}/todos?status=active`;
  const [moduleFilter, setModuleFilter] = useState<ReminderModuleKey>("all");
  const [updatingKey, setUpdatingKey] = useState<string | null>(null);
  const [undo, setUndo] = useState<{ item: ProjectTodo; status: ProjectTodo["state"]["status"] } | null>(null);
  const toast = useToast();
  const result = query.data;
  const displayable = result?.scan.status === "complete" || result?.scan.status === "partial";
  const isPartial = result?.scan.status === "partial";
  const allUnfinished = displayable ? result.items.filter((item) => !["done", "ignored"].includes(item.state.status) && !item.state.deferred_until) : [];
  const nonSeoUnfinished = allUnfinished.filter((item) => !item.finding.rule_id.startsWith("seo."));
  const seoUnfinishedCount = allUnfinished.length - nonSeoUnfinished.length;
  const visibleReminders = nonSeoUnfinished
    .filter((item) => moduleFilter === "all" || reminderModuleOf(item.finding.rule_id) === moduleFilter)
    .sort((left, right) => right.finding.last_seen_at.localeCompare(left.finding.last_seen_at))
    .slice(0, 5);
  const canUpdate = typeof api.todos?.update === "function";

  const markDone = async (item: ProjectTodo) => {
    if (!canUpdate || updatingKey) return;
    setUpdatingKey(item.finding.dedupe_key);
    try {
      await api.todos!.update!(id, { dedupe_key: item.finding.dedupe_key, status: "done" });
      setUndo({ item, status: item.state.status });
      await query.refetch();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "标记完成失败。");
    } finally {
      setUpdatingKey(null);
    }
  };

  const undoDone = async () => {
    if (!undo || !canUpdate || updatingKey) return;
    setUpdatingKey(undo.item.finding.dedupe_key);
    try {
      await api.todos!.update!(id, { dedupe_key: undo.item.finding.dedupe_key, status: undo.status });
      setUndo(null);
      await query.refetch();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "撤销完成失败。");
    } finally {
      setUpdatingKey(null);
    }
  };

  return <Module title="系统提醒" to={to}>
    {!available ? <Notice tone="warn">当前版本未提供系统提醒数据。</Notice>
      : query.isPending ? <p role="status">正在加载系统提醒…</p>
        : query.isError ? <ApiErrorNotice label="系统提醒加载失败。" error={query.error} onRetry={() => void query.refetch()} />
          : !displayable ? <Notice tone="warn">尚无可用的规则检查结果，运行同步后将自动生成提醒。</Notice>
            : <>
              <div className="si-overview-module-metrics">
                <Metric label="运营待办" to={`/p/${encodeURIComponent(id)}/todos?status=active`} value={String(nonSeoUnfinished.length)} tone={nonSeoUnfinished.length ? "danger" : undefined} />
                <Metric label="SEO 待办" value={String(seoUnfinishedCount)} to={`/p/${encodeURIComponent(id)}/seo`} tone={seoUnfinishedCount ? "danger" : undefined} />
              </div>
              {isPartial && <p className="si-overview-module-hint">部分数据源尚未同步，当前仅展示已扫描来源的提醒。</p>}
              {undo && <p className="si-overview-module-hint" role="status">“{undo.item.finding.title}”已标为完成 <Button size="small" variant="quiet" disabled={updatingKey === undo.item.finding.dedupe_key} onClick={() => void undoDone()}>撤销</Button></p>}
              {nonSeoUnfinished.length > 0 && <div className="si-overview-reminder-filters">
                <Segmented
                  value={moduleFilter}
                  options={[
                    { value: "all", label: "全部" },
                    { value: "products", label: "产品" },
                    { value: "edm", label: "EDM" },
                    { value: "runs", label: "抓取任务" },
                  ]}
                  onChange={setModuleFilter}
                  ariaLabel="系统提醒板块筛选"
                />
              </div>}
              {visibleReminders.length ? <ul className="si-overview-module-list si-overview-reminder-list">{visibleReminders.map((item) => {
                const mod = reminderModuleOf(item.finding.rule_id);
                return <li key={item.finding.dedupe_key}>
                  <div className="si-overview-reminder-copy">
                    <Chip tone={item.finding.severity === "high" ? "danger" : item.finding.severity === "mid" ? "warn" : "neutral"}>{reminderModuleLabels[mod]}</Chip>
                    <Link to={`${to}&${new URLSearchParams({ todo: item.finding.dedupe_key, subject: item.finding.subject.key })}`} title={item.finding.title}>{item.finding.title}</Link>
                  </div>
                  {canUpdate && <Button size="small" variant="quiet" disabled={updatingKey === item.finding.dedupe_key} onClick={() => void markDone(item)}>标为完成</Button>}
                </li>;
              })}</ul> : <p className="si-overview-module-empty">当前产品、EDM 与抓取任务均无待处理提醒。</p>}
            </>}
  </Module>;
}

export function ProductModule({ id, query }: { id: string; query: ModuleQuery<InventorySummary> }) {
  const to = `/p/${encodeURIComponent(id)}/products`;
  const summary = query.data?.product_management;
  const metrics = summary?.as_of ? [
    { key: "in_stock", label: "在线率", value: summary.online_rate == null ? "—" : `${Math.round(summary.online_rate * 100)}%` },
    { key: "changed", label: "今日变化", value: summary.changed_rows?.toString() ?? "—" },
    { key: "out_of_stock_7d", label: "长期缺货", value: summary.out_of_stock_7d_rows?.toString() ?? "—" },
    { key: "fluctuating_30d", label: "状态波动", value: summary.fluctuating_30d_rows?.toString() ?? "—" },
  ] : [];
  return <Module title="产品管理" to={to}>
    {query.isPending ? <p role="status">正在加载产品管理摘要…</p>
      : query.isError ? <ApiErrorNotice label="产品管理摘要加载失败。" error={query.error} onRetry={() => void query.refetch()} />
        : metrics.length ? <div className="si-overview-module-metrics">{metrics.map((metric) => <Metric key={metric.key} label={metric.label} value={metric.value}
          to={metric.value === "—" ? undefined : `${to}?summary_metric=${metric.key}`} tone={metric.key !== "in_stock" && metric.value !== "0" && metric.value !== "—" ? "danger" : undefined} />)}</div>
          : <p className="si-overview-module-empty">尚无产品管理业务日数据，请先同步商品。</p>}
  </Module>;
}

export function SeoModule({ id, summaryQuery, pagesQuery, hasPageRows, reminders = [], onIgnore }: {
  id: string; summaryQuery: ModuleQuery<SeoSummary>; pagesQuery: ModuleQuery<SeoPageTableResult>; hasPageRows: boolean;
  reminders?: { rule: SeoIssue["rule"]; text: string; to: string }[]; onIgnore?: (rule: SeoIssue["rule"]) => void;
}) {
  const to = `/p/${encodeURIComponent(id)}/seo`;
  const issueMetric = summaryQuery.data?.kpis.find((metric) => metric.key === "issues");
  const issues = summaryQuery.data?.crawled_at && issueMetric && /^\d+$/.test(issueMetric.value) ? issueMetric.value : "—";
  const pages = hasPageRows && pagesQuery.data?.summary.latest_crawl_date ? pagesQuery.data.summary : null;
  return <Module title="SEO" to={to}>
    {summaryQuery.isPending || (hasPageRows && pagesQuery.isPending) ? <p role="status">正在加载 SEO 摘要…</p>
      : summaryQuery.isError || pagesQuery.isError ? <ApiErrorNotice label="SEO 摘要加载失败。" error={summaryQuery.error ?? pagesQuery.error} onRetry={() => { void summaryQuery.refetch(); if (hasPageRows) void pagesQuery.refetch(); }} />
        : issues === "—" && !pages ? <p className="si-overview-module-empty">尚无 SEO 抓取数据，请先运行抓取。</p>
          : <div className="si-overview-module-metrics">
            <Metric label="待处理问题" value={issues} to={issues === "—" ? undefined : `${to}?status=open`} tone={issues !== "0" && issues !== "—" ? "danger" : undefined} />
            <Metric label="本次新增问题页" value={pages?.new_pages.toString() ?? "—"} to={pages ? `${to}?summary=new` : undefined} />
            <Metric label="未收录页面" value={pages?.unindexed_pages.toString() ?? "—"} to={pages ? `${to}?summary=unindexed` : undefined} />
          </div>}
    {!hasPageRows && !summaryQuery.isPending && !summaryQuery.isError && <p className="si-overview-module-hint">当前版本尚未提供 SEO 页面聚合。</p>}
    {reminders.length > 0 && <ul className="si-overview-module-list si-overview-seo-reminders">{reminders.slice(0, 3).map(({ rule, text, to: destination }) => <li key={rule}>
      <Link to={destination} title={text}>{text}</Link>
      {onIgnore && <Button size="small" onClick={() => onIgnore(rule)}>忽略</Button>}
    </li>)}</ul>}
  </Module>;
}
