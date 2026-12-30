import { useState, type ReactNode } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import type { EdmCandidate, EdmCampaignSafetyFinding, EdmMediaGap, ScenarioQueryResult } from "@siteindex/shared";
import { PENDING_HANDLERS } from "@siteindex/shared";
import { projectQueryKeys } from "../../../project-queries";
import { api, isMockApi } from "../../../api";
import { Button, Chip, DrawerKeyValueList, DrawerList, DrawerSection, DrawerState, formatDateTime, Input, Segmented } from "../../../components";
import { formatPriceRange, isPositivePrice } from "../../products/merged-rows";
import "./scenario-sections.css";

type ScenarioTab = "candidates" | "mediaGaps" | "campaignSafety";

export function availableEdmScenarioTabs(): ScenarioTab[] {
  const methods = ["candidates", "mediaGaps", "campaignSafety"] as const;
  return methods.filter((method) => typeof api.edm[method] === "function"
    && (isMockApi || !PENDING_HANDLERS.includes(`edm.${method}`)));
}

const labels: Record<ScenarioTab, string> = {
  candidates: "候选清单", mediaGaps: "缺图清单", campaignSafety: "发送前安全检查",
};

const stockLabels = { in_stock: "有货", out_of_stock: "缺货", preorder: "预售", unknown: "未知" };

function ScenarioState<T>({ query, children }: { query: UseQueryResult<ScenarioQueryResult<T>>; children: ReactNode }) {
  const result = query.data;
  const meta = result?.metadata;
  const unavailable = result?.data == null;
  const untrusted = !meta || meta.quality !== "complete" || !meta.sources.length || meta.missing_fields.length > 0
    || meta.anomalies.some((anomaly) => anomaly.severity === "unreliable");
  const reasons = [
    ...(unavailable ? ["接口未返回可用数据"] : meta?.quality === "partial" ? ["数据来源不完整"] : meta?.quality === "unreliable" ? ["数据来源不可靠"] : []),
    ...(meta?.anomalies.map((anomaly) => anomaly.message) ?? []),
    ...(meta?.missing_fields.length ? [`缺失字段：${meta.missing_fields.join("、")}`] : []),
    ...(meta?.sources.length ? [`来源：${meta.sources.map((source) => source.label ?? source.kind).join("、")}`] : ["缺少数据来源信息。"]),
  ].join("；");
  return <DrawerState loading={query.isFetching} loadingLabel="正在刷新检查结果…" error={query.error} errorLabel="场景数据加载失败。" onRetry={() => void query.refetch()}
    empty={unavailable || untrusted} emptyTitle={unavailable ? "数据不可用" : "数据暂不可信"}
    emptyDescription={`${reasons}。请先补全或重新同步项目数据后重试。`}
    emptyAction={<Button onClick={() => void query.refetch()}>重试</Button>}>
    {children}
  </DrawerState>;
}

const readinessLabels: Record<string, string> = {
  missing_valid_price: "缺少有效正价", unknown_stock: "库存未知", unavailable_stock: "当前库存不可用",
  stale_stock: "库存核验已过期", missing_image: "缺少有效首图",
};

function candidateIssues(row: EdmCandidate): string[] {
  const issues = (row.readiness_issues ?? []).map((issue) => readinessLabels[issue] ?? issue);
  if (!isPositivePrice(row.price_min) && !isPositivePrice(row.price_max) && !isPositivePrice(row.price)) issues.push("缺少有效正价");
  if (row.stock_status === "unknown") issues.push("库存未知");
  if (!row.image_url || row.image_source === "none") issues.push("缺少有效首图");
  if (row.exclude_edm) issues.push("已排除 EDM");
  if (row.edm_ready !== true && !issues.length) issues.push(row.edm_ready === false ? "准入未通过，原因未提供" : "缺少准入信息，需重新同步核验");
  return [...new Set(issues)];
}

function CandidateRows({ rows }: { rows: EdmCandidate[] }) {
  return <DrawerList ariaLabel="候选商品" items={rows.map((row) => {
    const issues = candidateIssues(row);
    const price = formatPriceRange(row.price_min ?? row.price, row.price_max ?? row.price_min ?? row.price);
    return { key: row.sku, primary: <>{row.sku} · {row.title}</>,
      trailing: <Chip tone={issues.length ? "warn" : "ok"}>{issues.length ? "待补全" : "本地数据就绪"}</Chip>,
      secondary: <>
        <DrawerKeyValueList items={[
          { label: "价格", value: price === "—" ? price : `${price}${row.currency ? ` ${row.currency}` : ""}` },
          { label: "库存", value: stockLabels[row.stock_status] },
          { label: "分类", value: row.category ?? "未分类" },
          { label: "最近库存核验", value: formatDateTime(row.stock_checked_at) },
          { label: "首图", value: row.image_source === "none" ? "待补图" : row.image_source === "manual" ? "手动首图" : "抓取首图" },
          ...(row.representative_sku ? [{ label: "代表 SKU", value: row.representative_sku }] : []),
        ]} />
        {row.image_url && <a href={row.image_url} target="_blank" rel="noreferrer">预览首图</a>}
        {issues.length > 0 && <p>待补全：{issues.join("、")}；不可直接制作或发送。</p>}
      </>,
    };
  })} />;
}

function GapRows({ rows }: { rows: EdmMediaGap[] }) {
  return <DrawerList items={rows.map((row) => ({ key: row.sku, primary: `${row.sku} · ${row.title}`,
    secondary: `${row.reason === "webp_only" ? "仅有不兼容的图片格式" : "没有图片来源"} · ${stockLabels[row.stock_status]}`,
  }))} />;
}

function FindingRows({ findings }: { findings: EdmCampaignSafetyFinding[] }) {
  return <DrawerList items={findings.map((finding, index) => ({ key: `${finding.code}:${finding.sku ?? ""}:${index}`,
    primary: finding.sku ?? "活动", secondary: finding.message,
    trailing: <Chip tone={finding.severity === "blocker" ? "danger" : "warn"}>{finding.severity === "blocker" ? "阻断" : "提醒"}</Chip>,
  }))} />;
}

function Candidates({ projectId }: { projectId: string }) {
  const { data: groupingKey } = useQuery({
    queryKey: projectQueryKeys.detail(projectId),
    queryFn: () => api.projects.get(projectId),
    select: project => project.config_revision ?? JSON.stringify(project.config.sku_grouping ?? null),
    enabled: false,
  });
  const query = useQuery({ queryKey: ["edm", "scenario", "candidates", projectId, groupingKey], queryFn: () => api.edm.candidates!(projectId, { limit: 50 }) });
  const data = query.data?.data;
  const ready = data?.rows.filter((row) => !candidateIssues(row).length) ?? [];
  const incomplete = data?.rows.filter((row) => candidateIssues(row).length > 0) ?? [];
  return <ScenarioState query={query}><DrawerState empty={data?.rows.length === 0} emptyTitle="暂无符合条件的候选 SKU。">
    <p>匹配 {data?.total} 个 SKU，展示前 {data?.rows.length} 个，按 SKU 顺序排列。</p>
    {ready.length > 0 && <DrawerSection title="候选清单"><CandidateRows rows={ready} /></DrawerSection>}
    {incomplete.length > 0 && <DrawerSection title="待补全"><CandidateRows rows={incomplete} /></DrawerSection>}
  </DrawerState></ScenarioState>;
}

function MediaGaps({ projectId }: { projectId: string }) {
  const query = useQuery({ queryKey: ["edm", "scenario", "mediaGaps", projectId], queryFn: () => api.edm.mediaGaps!(projectId, { limit: 50 }) });
  const data = query.data?.data;
  return <ScenarioState query={query}><DrawerState empty={data?.rows.length === 0} emptyTitle="当前没有缺少 EDM 兼容图片的 SKU。">
    <p>共 {data?.total} 个缺图 SKU；这里展示前 {data?.rows.length} 个。</p><GapRows rows={data?.rows ?? []} />
  </DrawerState></ScenarioState>;
}

function localDate(): string {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function CampaignSafety({ projectId, skus }: { projectId: string; skus: string[] }) {
  const [campaignDate, setCampaignDate] = useState(localDate);
  const query = useQuery({
    queryKey: ["edm", "scenario", "campaignSafety", projectId, campaignDate, skus],
    queryFn: () => api.edm.campaignSafety!(projectId, { campaign_date: campaignDate, skus }),
    enabled: skus.length > 0 && Boolean(campaignDate),
  });
  return <div className="si-edm-scenario-safety">
    <label>活动日期 <Input type="date" aria-label="活动日期" value={campaignDate} onChange={(event) => setCampaignDate(event.target.value)} /></label>
    <p>检查当前表格选中的 {skus.length} 个 SKU；只核对本地产品数据，不检查邮件、受众或发送平台。</p>
    {skus.length === 0 || !campaignDate ? <p>请先在图片表勾选 SKU 并选择活动日期。</p>
      : <ScenarioState query={query}>{query.data?.data && <>
            <Chip tone={query.data.data.status === "clear" ? "ok" : query.data.data.status === "blocked" ? "danger" : "warn"}>{query.data.data.status === "clear" ? "本地数据通过" : query.data.data.status === "blocked" ? "存在阻断项" : "需要人工复核"}</Chip>
            {query.data.data.findings.length ? <FindingRows findings={query.data.data.findings} /> : <p>未发现本地产品数据问题。</p>}
          </>}</ScenarioState>}
  </div>;
}

export function EdmScenarioSections({ projectId, selectedSkus }: { projectId: string; selectedSkus: string[] }) {
  const available = availableEdmScenarioTabs();
  const [tab, setTab] = useState<ScenarioTab>(available[0] ?? "candidates");
  const active = available.includes(tab) ? tab : available[0];
  if (!active) return null;
  return <DrawerSection className="si-edm-scenario-sections">
    <Segmented value={active} options={available.map((value) => ({ value, label: labels[value] }))} onChange={setTab} ariaLabel="EDM 只读检查分段" />
    {active === "candidates" ? <Candidates projectId={projectId} /> : active === "mediaGaps" ? <MediaGaps projectId={projectId} /> : <CampaignSafety projectId={projectId} skus={selectedSkus} />}
  </DrawerSection>;
}
