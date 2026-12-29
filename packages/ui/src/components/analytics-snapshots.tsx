import type { ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import type {
  AgentAnalyticsSource,
  AgentGa4Metrics,
  AgentGa4Page,
  AgentGa4Snapshot,
  AgentGscMetrics,
  AgentGscPage,
  AgentGscSnapshot,
  OverviewData,
} from "@siteindex/shared";
import { Button, Chip } from "./primitives";
import { Card, Notice } from "./layout-primitives";
import { DrawerMetricGrid, DrawerSection } from "./drawer-sections";
import { formatDateTime } from "./utils";

export type AnalyticsSource = "ga4" | "gsc";
type AnalyticsMetrics = AgentGa4Metrics | AgentGscMetrics;
type AnalyticsSnapshot = AgentGa4Snapshot | AgentGscSnapshot;
type AnalyticsPage = AgentGa4Page | AgentGscPage;
type ProjectAnalyticsSnapshots = NonNullable<OverviewData["analytics"]>;
type AnalyticsSnapshotState = AgentAnalyticsSource<AgentGa4Snapshot> | AgentAnalyticsSource<AgentGscSnapshot>;

const sourceLabels: Record<AnalyticsSource, string> = { ga4: "GA4", gsc: "Search Console" };

function formatCount(value: number | null): string {
  return value === null ? "—" : new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 }).format(value);
}

function formatPreciseNumber(value: number | null): string {
  return value === null ? "—" : new Intl.NumberFormat("zh-CN", { maximumSignificantDigits: 12 }).format(value);
}

function formatDecimal(value: number | null): string {
  return value === null ? "—" : new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 }).format(value);
}

function formatCtr(value: number | null): string {
  return value === null ? "—" : new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 }).format(value);
}

function snapshotMeta(snapshot: Pick<AnalyticsSnapshot, "from" | "to" | "updated_at">): string {
  return `${snapshot.from} 至 ${snapshot.to} · 更新于 ${formatDateTime(snapshot.updated_at)}`;
}

function metricItems(source: AnalyticsSource, metrics: AnalyticsMetrics) {
  if (source === "ga4" && "sessions" in metrics) {
    const value = metrics;
    return [
      { label: "会话", value: formatCount(value.sessions) },
      { label: "活跃用户", value: formatCount(value.active_users) },
      { label: "关键事件", value: formatPreciseNumber(value.key_events) },
    ];
  }
  if (!("clicks" in metrics)) return [];
  const value = metrics;
  return [
    { label: "点击", value: formatCount(value.clicks) },
    { label: "展示", value: formatCount(value.impressions) },
    { label: "点击率", value: formatCtr(value.ctr) },
    { label: "平均排名", value: formatDecimal(value.position) },
  ];
}

export interface AnalyticsOverviewPanelProps {
  analytics?: ProjectAnalyticsSnapshots;
  refreshing: boolean;
  onRefresh: () => void;
  onCopyAgentInstruction: (source: AnalyticsSource) => void;
}

function AnalyticsSourceCard({
  source,
  state,
  onCopyAgentInstruction,
}: {
  source: AnalyticsSource;
  state: AnalyticsSnapshotState;
  onCopyAgentInstruction: (source: AnalyticsSource) => void;
}) {
  const label = sourceLabels[source];
  return <Card label={`${label} 本地分析快照`} className="si-analytics-source-card">
    <div className="si-analytics-source-heading">
      <h3>{label}</h3>
      <Chip tone={state.state === "ready" ? "ok" : state.state === "invalid" ? "danger" : "neutral"}>
        {state.state === "ready" ? "可用" : state.state === "invalid" ? "读取失败" : "暂无快照"}
      </Chip>
    </div>
    {state.state === "missing" && <p className="si-analytics-source-state">暂无本地快照。</p>}
    {state.state === "invalid" && <Notice tone="error" title={`${label} 快照无效`}>{state.message}</Notice>}
    {state.state === "ready" && <>
      <p className="si-analytics-source-meta">{snapshotMeta(state.data)}</p>
      <DrawerMetricGrid items={metricItems(source, state.data.totals)} columns={source === "ga4" ? 3 : 4} className="si-analytics-metrics" />
    </>}
    <div className="si-analytics-source-actions">
      <Button type="button" size="small" variant="ghost" onClick={() => onCopyAgentInstruction(source)}>
        复制 {label} Agent 更新指令
      </Button>
    </div>
  </Card>;
}

export function AnalyticsOverviewPanel({ analytics, refreshing, onRefresh, onCopyAgentInstruction }: AnalyticsOverviewPanelProps) {
  const missing = { state: "missing" } as const;
  const ga4 = analytics?.ga4 ?? missing;
  const gsc = analytics?.gsc ?? missing;
  if (ga4.state === "missing" && gsc.state === "missing") {
    return <section aria-label="本地分析快照" className="si-analytics-overview si-card si-analytics-compact">
      <div className="si-analytics-overview-heading">
        <h2>分析数据快照</h2>
        <span className="si-analytics-source-state">暂未导入 GA4 与 Search Console 本地快照</span>
      </div>
      <div className="si-analytics-compact-actions">
        <Button size="small" onClick={() => onCopyAgentInstruction("ga4")}>复制 GA4 指令</Button>
        <Button size="small" onClick={() => onCopyAgentInstruction("gsc")}>复制 Search Console 指令</Button>
        <Button size="small" disabled={refreshing} icon={<RefreshCw size={14} aria-hidden="true" />} onClick={onRefresh}>
          {refreshing ? "正在读取…" : "重新读取"}
        </Button>
      </div>
    </section>;
  }
  return <section className="si-analytics-overview" aria-label="本地分析快照">
    <div className="si-analytics-overview-heading">
      <h2>本地分析数据</h2>
      <Button type="button" size="small" variant="secondary" disabled={refreshing} icon={<RefreshCw size={14} aria-hidden="true" />} onClick={onRefresh}>
        {refreshing ? "正在刷新…" : "刷新"}
      </Button>
    </div>
    <div className="si-analytics-source-grid">
      <AnalyticsSourceCard source="ga4" state={ga4} onCopyAgentInstruction={onCopyAgentInstruction} />
      <AnalyticsSourceCard source="gsc" state={gsc} onCopyAgentInstruction={onCopyAgentInstruction} />
    </div>
  </section>;
}

export type AnalyticsPageMatch<TPage> =
  | { state: "matched"; page: TPage }
  | { state: "missing" }
  | { state: "ambiguous" };

function normalizeAnalyticsUrl(url: string): string {
  const withoutHash = url.split("#", 1)[0] ?? "";
  const queryIndex = withoutHash.indexOf("?");
  const path = queryIndex < 0 ? withoutHash : withoutHash.slice(0, queryIndex);
  const query = queryIndex < 0 ? "" : withoutHash.slice(queryIndex);
  return path.replace(/\/+$/, "") + query;
}

export function matchAnalyticsPage<TPage extends { url: string }>(
  snapshot: { pages: readonly TPage[] },
  pageUrl: string,
): AnalyticsPageMatch<TPage> {
  const target = normalizeAnalyticsUrl(pageUrl);
  const matches = snapshot.pages.filter((page) => normalizeAnalyticsUrl(page.url) === target);
  if (matches.length === 1) return { state: "matched", page: matches[0]! };
  return matches.length > 1 ? { state: "ambiguous" } : { state: "missing" };
}

type AnalyticsPageMetricsProps =
  | {
      source: "ga4";
      state: AgentAnalyticsSource<AgentGa4Snapshot>;
      pageUrl: string;
      actions?: ReactNode;
    }
  | {
      source: "gsc";
      state: AgentAnalyticsSource<AgentGscSnapshot>;
      pageUrl: string;
      actions?: ReactNode;
    };

export function AnalyticsPageMetrics(props: AnalyticsPageMetricsProps) {
  const { source, state, pageUrl, actions } = props;
  const label = sourceLabels[source];
  return <DrawerSection title={`${label} 页面数据`} actions={actions} className="si-analytics-page-metrics">
    {state.state === "missing" && <p className="si-analytics-source-state">暂无 {label} 快照。</p>}
    {state.state === "invalid" && <Notice tone="error" title={`${label} 快照读取失败`}>{state.message}</Notice>}
    {state.state === "ready" && (() => {
      const match = matchAnalyticsPage<AnalyticsPage>(state.data, pageUrl);
      if (match.state === "missing") return <Notice tone="info">当前页面没有对应的 {label} 数据。</Notice>;
      if (match.state === "ambiguous") return <Notice tone="warn">多个页面地址规范化后相同，无法确定 {label} 数据归属。</Notice>;
      return <>
        <p className="si-analytics-source-meta">{snapshotMeta(state.data)}</p>
        <DrawerMetricGrid items={metricItems(source, match.page)} columns={source === "ga4" ? 3 : 4} className="si-analytics-metrics" />
      </>;
    })()}
  </DrawerSection>;
}
