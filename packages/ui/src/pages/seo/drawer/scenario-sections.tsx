import { type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { PENDING_HANDLERS, SEO_RULE_LABELS, type SeoIssue, type SiteIndexApi } from "@siteindex/shared";
import { api, isMockApi } from "../../../api";
import { Button, Chip, DrawerList, DrawerSection, DrawerState, formatDateTime, Segmented } from "../../../components";
import "./scenario-sections.css";
import { seoDataUnavailable } from "../data-quality";

export type ScenarioTab = "index" | "indexHistory" | "issues" | "links";

export interface SeoDrawerIssueActions {
  markFixed?: (issue: SeoIssue) => void;
  ignoreIssue?: (issue: SeoIssue) => void;
  ignoreRule?: (issue: SeoIssue) => void;
  restore?: (issue: SeoIssue) => void;
}

function scenarioAvailable(seo: SiteIndexApi["seo"], mock: boolean, pending: readonly string[], method: "pageBrief" | "issueCandidates" | "internalLinkContext" | "indexHistory") {
  return typeof seo[method] === "function" && (mock || !pending.includes(`seo.${method}`));
}

export function seoScenarioTabs(
  seo: SiteIndexApi["seo"],
  mock: boolean,
  pending: readonly string[] = PENDING_HANDLERS,
): ScenarioTab[] {
  const available = (method: "pageBrief" | "issueCandidates" | "internalLinkContext" | "indexHistory") => scenarioAvailable(seo, mock, pending, method);
  return [
    "index",
    ...(available("indexHistory") ? ["indexHistory"] : []),
    ...(available("pageBrief") ? ["issues"] : []),
    ...(available("internalLinkContext") ? ["links"] : []),
  ] as ScenarioTab[];
}

function PageIssues({ id, url, actions }: { id: string; url: string; actions: SeoDrawerIssueActions }) {
  const query = useQuery({ queryKey: ["seo", "pageBrief", id, url], queryFn: () => api.seo.pageBrief!(id, url) });
  const result = query.data;
  const unavailable = seoDataUnavailable(result?.metadata);
  return <div className="si-seo-scenario">
    <DrawerState loading={query.isLoading} error={query.error} errorLabel="查询失败。" onRetry={() => void query.refetch()}
      empty={!result?.data || Boolean(unavailable)} emptyTitle="SEO 数据不可用或不完整" emptyDescription={unavailable ?? "缺少这张页面的问题数据。"} emptyAction={<Button onClick={() => void query.refetch()}>重试</Button>}>
      {result?.data?.issues.length ? <ul className="si-seo-scenario-list">{result.data.issues.map((issue) =>
      <IssueRow key={`${issue.url}:${issue.rule}`} issue={issue} actions={actions} />)}</ul>
        : <DrawerState empty emptyTitle="这张页面没有 SEO 问题。" />}
    </DrawerState>
  </div>;
}

function IssueRow({ issue, actions }: { issue: SeoIssue; actions: SeoDrawerIssueActions }) {
  return <li><strong>{SEO_RULE_LABELS[issue.rule] ?? issue.rule}</strong><span>{issue.detail}</span>
    <small>{issue.severity === "high" ? "高" : issue.severity === "mid" ? "中" : "低"} · {issue.status === "open" ? "待处理" : issue.status === "fixed" ? "已处理" : "已忽略"}</small>
    {issue.status === "open" ? <div className="si-seo-scenario-actions">
      {actions.markFixed && <Button size="small" onClick={() => actions.markFixed?.(issue)}>标记已处理</Button>}
      {actions.ignoreIssue && <Button size="small" onClick={() => actions.ignoreIssue?.(issue)}>忽略此页面此问题</Button>}
      {actions.ignoreRule && <Button size="small" onClick={() => actions.ignoreRule?.(issue)}>忽略此类问题</Button>}
    </div> : actions.restore && <div className="si-seo-scenario-actions"><Button size="small" onClick={() => actions.restore?.(issue)}>恢复为待处理</Button></div>}
  </li>;
}

function LinkContext({ id, url }: { id: string; url: string }) {
  const query = useQuery({ queryKey: ["seo", "internalLinkContext", id, url], queryFn: () => api.seo.internalLinkContext!(id, url) });
  const context = query.data?.data;
  return <DrawerState loading={query.isLoading} error={query.error} empty={!query.isLoading && !query.error && !context} onRetry={() => void query.refetch()} emptyTitle="暂无内链上下文" emptyDescription="没有可用的内链上下文。">
    {context && <div className="si-seo-scenario">
      <DrawerSection title={`入链 ${context.incoming_links.length} 条`}>
        <DrawerState empty={context.incoming_links.length === 0} emptyTitle="没有入链">
          <DrawerList
            ariaLabel="入链列表"
            items={context.incoming_links.map(({ link, source_page }, index) => ({
              key: `${link.from}:${index}`,
              primary: source_page?.title || link.from,
              secondary: `${link.from} · 锚文本：${link.anchor || "（空）"}`,
            }))}
          />
        </DrawerState>
      </DrawerSection>
      <DrawerSection title={`出链 ${context.outgoing_links.length} 条`}>
        <DrawerState empty={context.outgoing_links.length === 0} emptyTitle="没有出链">
          <DrawerList
            ariaLabel="出链列表"
            items={context.outgoing_links.map(({ link, target_page }, index) => ({
              key: `${link.to}:${index}`,
              primary: target_page?.title || link.to,
              secondary: `${link.to} · 锚文本：${link.anchor || "（空）"}`,
            }))}
          />
        </DrawerState>
      </DrawerSection>
    </div>}
  </DrawerState>;
}

function indexStatusText(value: boolean | null | undefined): string {
  return value === true ? "已收录" : value === false ? "未收录" : "未检查";
}

function indexStatusTone(value: boolean | null | undefined): "ok" | "warn" | "neutral" {
  return value === true ? "ok" : value === false ? "warn" : "neutral";
}

function IndexHistory({ id, url, onCheckIndex }: { id: string; url: string; onCheckIndex?: () => void }) {
  const query = useQuery({ queryKey: ["seo", "indexHistory", id, url], queryFn: () => api.seo.indexHistory!(id, url) });
  const entries = query.data ?? [];
  return <div className="si-seo-scenario">
    <div className="si-seo-scenario-actions">
      {onCheckIndex && <Button size="small" variant="primary" onClick={onCheckIndex}>在 Google 搜索查看</Button>}
    </div>
    <DrawerState loading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}
      empty={!entries.length} emptyTitle="暂无此页面的收录检查记录" emptyDescription="使用页头「一键检查收录」记录收录状态。">
      {entries.length > 0 && <ul className="si-seo-scenario-list">{entries.map((entry, index) => {
        const changed = entry.previous_indexed !== undefined && entry.previous_indexed !== null && entry.previous_indexed !== entry.indexed;
        return <li key={`${entry.checked_at}:${index}`}>
          <div className="si-seo-scenario-actions">
            <Chip tone={indexStatusTone(entry.indexed)}>{indexStatusText(entry.indexed)}</Chip>
            {changed && <Chip tone={entry.indexed ? "ok" : "danger"}>{indexStatusText(entry.previous_indexed)} → {indexStatusText(entry.indexed)}</Chip>}
          </div>
          <small>检查时间：{formatDateTime(entry.checked_at)}</small>
        </li>;
      })}</ul>}
    </DrawerState>
  </div>;
}

export function SeoScenarioSections({ tab, id, url, overview, issueActions = {}, onCheckIndex }: { tab: ScenarioTab; id: string; url: string; overview: ReactNode; issueActions?: SeoDrawerIssueActions; onCheckIndex?: () => void }) {
  return <div className="si-seo-scenario-sections">
    {tab === "index" ? overview : tab === "indexHistory" ? <IndexHistory id={id} url={url} onCheckIndex={onCheckIndex} /> : tab === "issues" ? <PageIssues id={id} url={url} actions={issueActions} /> : <LinkContext id={id} url={url} />}
  </div>;
}

export function SeoScenarioToolbar({ tab, setTab }: { tab: ScenarioTab; setTab: (value: ScenarioTab) => void }) {
  const tabs = seoScenarioTabs(api.seo, Boolean(isMockApi));
  if (tabs.length === 1) return null;
  const labels: Record<ScenarioTab, string> = { index: "概览", indexHistory: "收录变化", issues: "问题", links: "内链" };
  return <Segmented value={tab} options={tabs.map((value) => ({ value, label: labels[value] }))} onChange={setTab} ariaLabel="页面详情分段" />;
}
