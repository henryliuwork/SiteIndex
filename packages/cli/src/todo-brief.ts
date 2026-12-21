import type {
  AgentAnalyticsSource,
  AgentGa4Snapshot,
  AgentGscSnapshot,
  Kpi,
  OverviewData,
  ProjectTodo,
  ProjectTodosResult,
  Severity,
  TodoManualStatus,
  TodoRuleConfigItem,
  TodoRuleModule,
} from "@siteindex/shared";

export type TodoBriefPeriod = "daily" | "weekly";
export type TodoBriefSection = TodoRuleModule | "unknown";

export interface TodoBriefItem {
  dedupe_key: string;
  rule_id: string;
  section: TodoBriefSection;
  severity: Severity | null;
  status: TodoManualStatus;
  subject: { kind: string; key: string; label?: string };
  title: string;
  evidence: string | null;
  sources: ProjectTodo["finding"]["sources"];
  first_seen_at: string;
  last_seen_at: string;
  note: string | null;
  next_step: string;
  verification_hint: string;
}

export type TodoBriefSource<Totals> =
  | { state: "unavailable" | "missing" }
  | { state: "invalid"; message: string }
  | { state: "ready"; from: string; to: string; updated_at: string; totals: Totals };

export interface TodoBrief {
  version: 1;
  period: TodoBriefPeriod;
  scan: {
    status: ProjectTodosResult["scan"]["status"];
    evaluated_at: string | null;
    limitations: string[];
  };
  counts: {
    total: number;
    by_section: Record<TodoBriefSection, number>;
    by_status: Record<TodoManualStatus, number>;
  };
  attention: TodoBriefItem[];
  pending_review: TodoBriefItem[];
  overview: {
    state: "available" | "unavailable";
    kpis: Array<Pick<Kpi, "key" | "label" | "value" | "hint" | "tone">>;
    analytics: {
      ga4: TodoBriefSource<AgentGa4Snapshot["totals"]>;
      gsc: TodoBriefSource<AgentGscSnapshot["totals"]>;
    };
  };
}

const SEVERITY_ORDER: Record<Severity, number> = { high: 0, mid: 1, low: 2 };
const STATUS_ORDER: Record<TodoManualStatus, number> = {
  in_progress: 0,
  open: 1,
  pending_review: 2,
  done: 3,
  ignored: 4,
};

function compareKeys(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareTodos(left: ProjectTodo, right: ProjectTodo): number {
  const leftSeverity = left.finding.severity ? SEVERITY_ORDER[left.finding.severity] : 3;
  const rightSeverity = right.finding.severity ? SEVERITY_ORDER[right.finding.severity] : 3;
  return leftSeverity - rightSeverity
    || STATUS_ORDER[left.state.status] - STATUS_ORDER[right.state.status]
    || compareKeys(left.finding.first_seen_at, right.finding.first_seen_at)
    || compareKeys(left.finding.dedupe_key, right.finding.dedupe_key);
}

function uniqueTodos(items: readonly ProjectTodo[]): ProjectTodo[] {
  const seen = new Set<string>();
  return [...items].sort(compareTodos).filter((item) => {
    if (seen.has(item.finding.dedupe_key)) return false;
    seen.add(item.finding.dedupe_key);
    return true;
  });
}

function compactText(value: string | undefined, maxLength: number): string | null {
  if (!value?.trim()) return null;
  const text = value.trim();
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

function analyticsBrief<T extends AgentGa4Snapshot | AgentGscSnapshot>(
  source: AgentAnalyticsSource<T> | undefined,
): TodoBriefSource<T["totals"]> {
  if (!source) return { state: "unavailable" };
  if (source.state === "missing") return { state: "missing" };
  if (source.state === "invalid") return { state: "invalid", message: "快照格式无效或项目不匹配。" };
  return {
    state: "ready",
    from: source.data.from,
    to: source.data.to,
    updated_at: source.data.updated_at,
    totals: source.data.totals,
  };
}

function nextStep(status: TodoManualStatus): string {
  if (status === "in_progress") return "继续处理并按来源记录复核；确认完成后再用 todo update 更新状态。";
  if (status === "pending_review") return "复核依据与当前结果，再决定是否恢复处理或更新状态。";
  if (status === "open") return "按依据核对来源记录并处理；确认完成后再用 todo update 更新状态。";
  return "查看原始依据，确认后再决定是否更新待办状态。";
}

function verificationHint(scanStatus: ProjectTodosResult["scan"]["status"]): string {
  if (scanStatus === "complete") return "复查 sources 指向的记录，并确认后续完整扫描结果。";
  return "扫描不完整；复查 sources 指向的记录，不能因列表中缺少问题就判定已解决。";
}

function toBriefItem(
  item: ProjectTodo,
  section: TodoBriefSection,
  scanStatus: ProjectTodosResult["scan"]["status"],
): TodoBriefItem {
  return {
    dedupe_key: item.finding.dedupe_key,
    rule_id: item.finding.rule_id,
    section,
    severity: item.finding.severity ?? null,
    status: item.state.status,
    subject: {
      kind: item.finding.subject.kind,
      key: item.finding.subject.key,
      ...(item.finding.subject.label ? { label: item.finding.subject.label } : {}),
    },
    title: compactText(item.finding.title, 300) ?? item.finding.rule_id,
    evidence: compactText(item.finding.detail, 800),
    sources: item.finding.sources,
    first_seen_at: item.finding.first_seen_at,
    last_seen_at: item.finding.last_seen_at,
    note: compactText(item.state.note ?? undefined, 500),
    next_step: nextStep(item.state.status),
    verification_hint: verificationHint(scanStatus),
  };
}

function availableKpis(overview: OverviewData | null): TodoBrief["overview"]["kpis"] {
  if (!overview) return [];
  return overview.kpis
    .filter((kpi) => !kpi.reserved && kpi.value.trim() !== "" && kpi.value !== "—")
    .map(({ key, label, value, hint, tone }) => ({
      key, label, value,
      ...(hint ? { hint } : {}),
      ...(tone ? { tone } : {}),
    }));
}

export function buildTodoBrief(input: {
  period: TodoBriefPeriod;
  todos: ProjectTodosResult;
  rules?: readonly TodoRuleConfigItem[];
  overview: OverviewData | null;
}): TodoBrief {
  const unique = uniqueTodos(input.todos.items);
  const ruleModules = new Map((input.rules ?? []).map((rule) => [rule.id, rule.module]));
  const sectionFor = (item: ProjectTodo): TodoBriefSection => ruleModules.get(item.finding.rule_id) ?? "unknown";
  const bySection: Record<TodoBriefSection, number> = {
    products: 0, seo: 0, blog: 0, edm: 0, runs: 0, custom: 0, unknown: 0,
  };
  const byStatus: Record<TodoManualStatus, number> = {
    open: 0, in_progress: 0, pending_review: 0, done: 0, ignored: 0,
  };
  for (const item of unique) {
    bySection[sectionFor(item)] += 1;
    byStatus[item.state.status] += 1;
  }

  const active = unique.filter((item) => (item.state.status === "open" || item.state.status === "in_progress")
    && !item.state.deferred_until);
  const selected = input.period === "weekly" ? active.slice(0, 5) : active;
  const limitations: string[] = [];
  if (input.todos.scan.status !== "complete") {
    const description: Record<ProjectTodosResult["scan"]["status"], string> = {
      complete: "",
      partial: "规则扫描仅部分完成；缺失项不能视为已解决。",
      failed: "规则扫描失败；待办可能不完整，缺失项不能视为已解决。",
      not_run: "规则扫描未运行；不能依据缺失项判断已解决。",
    };
    limitations.push(description[input.todos.scan.status]);
  }
  if (!input.rules) limitations.push("规则板块映射不可用；未映射的规则归入 unknown。");

  return {
    version: 1,
    period: input.period,
    scan: {
      status: input.todos.scan.status,
      evaluated_at: input.todos.scan.evaluated_at,
      limitations,
    },
    counts: { total: unique.length, by_section: bySection, by_status: byStatus },
    attention: selected.map((item) => toBriefItem(item, sectionFor(item), input.todos.scan.status)),
    pending_review: unique
      .filter((item) => item.state.status === "pending_review" && !item.state.deferred_until)
      .map((item) => toBriefItem(item, sectionFor(item), input.todos.scan.status)),
    overview: {
      state: input.overview ? "available" : "unavailable",
      kpis: availableKpis(input.overview),
      analytics: {
        ga4: analyticsBrief(input.overview?.analytics?.ga4),
        gsc: analyticsBrief(input.overview?.analytics?.gsc),
      },
    },
  };
}
