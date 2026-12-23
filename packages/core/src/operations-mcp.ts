import { access, readFile } from "node:fs/promises";
import path from "node:path";
import type {
  EdmCampaign,
  ErpSnapshot,
  ProjectId,
  ScenarioDataQuality,
  ScenarioQueryResult,
  SeoIssue,
  TodoRuleFinding,
} from "@siteindex/shared";
import { compareKeys } from "./io/compare";
import { readJsonl } from "./io/jsonl";
import { pathsForProject } from "./io/project-layout";
import { readTodoManualStates } from "./todos/manual-store";
import { readTodoRules } from "./todos/rules-store";
import type { CoreService } from "./service";

type PageArgs = { page?: number; limit?: number };

/** 参数名与 MCP tool 名保持一一对应，Desktop 可直接复用该映射校验调用。 */
export interface OperationsMcpToolArgs {
  project_overview: Record<string, never>;
  product_search: PageArgs & {
    q?: string;
    category?: string;
    tag?: string;
    stock?: "in" | "out" | "other";
    price_min?: number;
    price_max?: number;
  };
  inventory_changes: PageArgs & { sku?: string; from?: string; to?: string };
  erp_products: PageArgs & { sku?: string; match?: "matched" | "unmatched" | "ambiguous" | "shared" };
  ga4_report: PageArgs & { url?: string };
  gsc_report: PageArgs & { url?: string; view?: "pages" | "queries"; query?: string; from?: string; to?: string };
  seo_issues: PageArgs & { url?: string; rule?: string; status?: SeoIssue["status"]; severity?: SeoIssue["severity"] };
  edm_history: PageArgs & { status?: EdmCampaign["status"]; handle?: string; from?: string; to?: string };
  content_search: PageArgs & { kind?: "blog" | "keyword"; q?: string; url?: string };
  todo_brief: { period?: "daily" | "weekly" };
  product_sku_brief: { sku: string };
  edm_candidates: PageArgs & { q?: string; category?: string; tag?: string; stock?: "in_stock" | "any"; ready_only?: boolean };
  seo_page_brief: { url: string };
}

export type OperationsMcpToolName = keyof OperationsMcpToolArgs;

export interface OperationsMcpContext {
  /** Resolved and authorized project path supplied by the Desktop caller. */
  projectPath: string;
  /** Snapshot already scoped to the current Desktop ERP connection, or null when unavailable. */
  erpSnapshot: ErpSnapshot | null;
}

interface GscHistoryRow {
  property: string;
  date: string;
  page: string;
  query: string;
  impressions: number;
  clicks: number;
  ctr: number;
  position: number;
  collected_at: string;
}

function record(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Error(`MCP 参数 ${key} 必须是文本。`);
  const trimmed = value.trim();
  return trimmed || undefined;
}

function optionalNumber(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`MCP 参数 ${key} 必须是有限数字。`);
  return value;
}

function optionalBoolean(args: Record<string, unknown>, key: string): boolean | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw new Error(`MCP 参数 ${key} 必须是布尔值。`);
  return value;
}

function choice<T extends string>(args: Record<string, unknown>, key: string, allowed: readonly T[], fallback?: T): T | undefined {
  const value = optionalString(args, key);
  if (value === undefined) return fallback;
  const selected = allowed.find((item) => item === value);
  if (selected === undefined) throw new Error(`MCP 参数 ${key} 的值无效。`);
  return selected;
}

function pageArgs(args: Record<string, unknown>): { page: number; limit: number } {
  const page = optionalNumber(args, "page") ?? 1;
  const limit = optionalNumber(args, "limit") ?? 20;
  return {
    page: Math.max(1, Math.floor(page)),
    limit: Math.max(1, Math.min(50, Math.floor(limit))),
  };
}

function page<T>(rows: readonly T[], args: Record<string, unknown>): { total: number; rows: T[] } {
  const range = pageArgs(args);
  const start = (range.page - 1) * range.limit;
  return { total: rows.length, rows: rows.slice(start, start + range.limit) };
}

function lower(value: string): string { return value.toLocaleLowerCase("en-US"); }

function dateArg(args: Record<string, unknown>, key: string): string | undefined {
  const value = optionalString(args, key);
  if (value === undefined) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value) || !Number.isFinite(Date.parse(`${value}T00:00:00Z`))) {
    throw new Error(`MCP 参数 ${key} 必须是 YYYY-MM-DD 日期。`);
  }
  return value;
}

function dateRange(args: Record<string, unknown>): { from?: string; to?: string } {
  const from = dateArg(args, "from");
  const to = dateArg(args, "to");
  if (from && to && from > to) throw new Error("MCP 日期范围无效：from 不能晚于 to。");
  return { from, to };
}

function sameSiteUrl(value: string, baseUrl: string): boolean {
  try {
    const candidate = new URL(value);
    const base = new URL(baseUrl);
    const hostname = (host: string) => host.toLowerCase().replace(/^www\./u, "");
    return (candidate.protocol === "http:" || candidate.protocol === "https:")
      && !candidate.username && !candidate.password
      && hostname(candidate.hostname) === hostname(base.hostname)
      && candidate.port === base.port;
  } catch { return false; }
}

function selectedGscPropertyMatches(property: string, baseUrl: string): boolean {
  const value = property.trim();
  if (value.startsWith("sc-domain:")) {
    const host = value.slice("sc-domain:".length).toLowerCase().replace(/^www\./u, "");
    try {
      const base = new URL(baseUrl);
      return host === base.hostname.toLowerCase().replace(/^www\./u, "");
    } catch { return false; }
  }
  return sameSiteUrl(value, baseUrl);
}

function safeMetadata(result: ScenarioQueryResult<unknown> | undefined): ScenarioQueryResult<unknown>["metadata"] {
  if (!result) return { sources: [], collected_at: null, missing_fields: [], quality: "unreliable", anomalies: [] };
  return {
    sources: result.metadata.sources.map(({ kind }) => ({ kind })),
    collected_at: result.metadata.collected_at,
    missing_fields: [...result.metadata.missing_fields],
    quality: result.metadata.quality,
    anomalies: result.metadata.anomalies.map(({ code, severity, message }) => ({ code, severity, message })),
  };
}

function result<T>(
  data: T | null,
  source: string,
  collectedAt: string | null = null,
  missingFields: string[] = [],
  quality?: ScenarioDataQuality,
): ScenarioQueryResult<T> {
  return {
    data,
    metadata: {
      sources: [{ kind: source }],
      collected_at: collectedAt,
      missing_fields: missingFields,
      quality: quality ?? (data === null || missingFields.length ? "partial" : "complete"),
      anomalies: [],
    },
  };
}

function dateContains(value: string, from?: string, to?: string): boolean {
  return (!from || value >= from) && (!to || value <= to);
}

function safeEventValue(value: unknown): string | number | boolean | null {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? value : null;
}

function safeTodoText(value: string): string {
  return value.replace(/file:\/\/\/[^\s]+/giu, "[本机路径已隐藏]")
    .replace(/(?:[A-Za-z]:[\\/]|\\\\|(?:^|\s)\/(?:[^\s/]+\/)+)[^\s]*/gu, "[本机路径已隐藏]");
}

function safeTodoKey(value: string): string | null {
  if (value.toLowerCase().includes("file:") || /^[A-Za-z]:[\\/]/u.test(value) || /^\\\\/u.test(value)
    || (!value.includes("://") && /[\\/]/u.test(value))) return null;
  return value;
}

function isCampaign(value: Record<string, unknown>): value is Record<string, unknown> & EdmCampaign {
  return typeof value.campaign_id === "string" && typeof value.date === "string"
    && typeof value.theme === "string" && (value.status === "draft" || value.status === "scheduled" || value.status === "sent")
    && Array.isArray(value.handles) && value.handles.every((handle) => typeof handle === "string");
}

function isGscHistoryRow(value: unknown): value is GscHistoryRow {
  const row = record(value);
  return Boolean(row && typeof row.property === "string" && typeof row.date === "string"
    && /^\d{4}-\d{2}-\d{2}$/u.test(row.date) && typeof row.page === "string" && typeof row.query === "string"
    && typeof row.collected_at === "string" && Number.isFinite(Date.parse(row.collected_at))
    && [row.impressions, row.clicks, row.ctr, row.position].every((metric) => typeof metric === "number" && Number.isFinite(metric)));
}

function isTodoFinding(value: unknown): value is TodoRuleFinding {
  const row = record(value);
  const subject = row ? record(row.subject) : null;
  return Boolean(row && typeof row.dedupe_key === "string" && typeof row.rule_id === "string"
    && typeof row.title === "string" && subject && typeof subject.kind === "string" && typeof subject.key === "string"
    && typeof row.first_seen_at === "string" && typeof row.last_seen_at === "string" && Array.isArray(row.sources));
}

function todoSeverity(value: TodoRuleFinding["severity"]): number {
  return value === "high" ? 0 : value === "mid" ? 1 : value === "low" ? 2 : 3;
}

function todoItem(finding: TodoRuleFinding, state: { status: string }) {
  const subject = finding.subject;
  const nextStep = state.status === "pending_review" ? "复核最新依据并决定后续状态。"
    : state.status === "in_progress" ? "继续处理，并按来源记录核验结果。" : "检查来源记录并确定处理方式。";
  return {
    key: safeTodoKey(finding.dedupe_key),
    rule: finding.rule_id,
    subject: { kind: subject.kind, key: safeTodoKey(subject.key), ...(subject.label ? { label: safeTodoText(subject.label) } : {}) },
    title: safeTodoText(finding.title),
    severity: finding.severity ?? null,
    status: state.status,
    first_seen_at: finding.first_seen_at,
    last_seen_at: finding.last_seen_at,
    sources: finding.sources.map(({ record_key, collected_at }) => ({ key: safeTodoKey(record_key), collected_at })),
    next_step: nextStep,
    verification_hint: "基于已保存扫描结果；需要当前结论时请运行对应同步后复核。",
  };
}

async function readGscHistory(projectPath: string, property: string): Promise<{ rows: GscHistoryRow[] | null; invalid: boolean }> {
  const paths = await pathsForProject(projectPath);
  let value: unknown;
  try { value = JSON.parse(await readFile(path.join(projectPath, paths.gscSearchAnalytics), "utf8")) as unknown; }
  catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return { rows: null, invalid: false };
    return { rows: null, invalid: true };
  }
  const envelope = record(value);
  if (!envelope || envelope.version !== 1 || !Array.isArray(envelope.rows)) return { rows: null, invalid: true };
  const rows = envelope.rows.filter(isGscHistoryRow).filter((row) => row.property === property);
  return { rows, invalid: rows.length !== envelope.rows.length && envelope.rows.some((row) => !isGscHistoryRow(row)) };
}

/** One read-only entry point for all v1.1.0 operations MCP tools. */
export async function readOperationsMcpTool(
  service: CoreService,
  projectId: ProjectId,
  name: OperationsMcpToolName,
  args: OperationsMcpToolArgs[OperationsMcpToolName],
  context: OperationsMcpContext,
): Promise<ScenarioQueryResult<unknown>> {
  const input = record(args);
  if (!input) throw new Error("MCP 参数必须是对象。");

  if (name === "project_overview") {
    const [project, overview] = await Promise.all([service.projects.get(projectId), service.overview.get(projectId)]);
    const summary = project.summary;
    const analytics = overview.analytics;
    const safeAnalytics = analytics ? {
      ga4: analytics.ga4.state === "ready" ? {
        state: "ready", from: analytics.ga4.data.from, to: analytics.ga4.data.to,
        updated_at: analytics.ga4.data.updated_at, totals: analytics.ga4.data.totals,
      } : { state: analytics.ga4.state },
      gsc: analytics.gsc.state === "ready" ? {
        state: "ready", from: analytics.gsc.data.from, to: analytics.gsc.data.to,
        updated_at: analytics.gsc.data.updated_at, totals: analytics.gsc.data.totals,
      } : { state: analytics.gsc.state },
    } : { ga4: { state: "missing" }, gsc: { state: "missing" } };
    return result({
      sync: { state: summary.sync.state, at: summary.sync.at, job: summary.sync.job },
      counts: { skus: summary.sku_count, products: summary.product_count, blogs: summary.blog_count, attention: summary.attention },
      online_rate: summary.online_rate,
      today: summary.today,
      kpis: overview.kpis.map(({ key, label, value, tone }) => ({ key, label, value, ...(tone ? { tone } : {}) })),
      analytics: safeAnalytics,
    }, "project-overview", summary.sync.at);
  }

  if (name === "product_search") {
    const q = optionalString(input, "q");
    const category = optionalString(input, "category");
    const tag = optionalString(input, "tag");
    const stock = choice(input, "stock", ["in", "out", "other"] as const);
    const priceMin = optionalNumber(input, "price_min");
    const priceMax = optionalNumber(input, "price_max");
    if (priceMin !== undefined && priceMax !== undefined && priceMin > priceMax) throw new Error("MCP 价格范围无效。");
    const list = await service.products.list(projectId, { page: 1, pageSize: 0 });
    const needle = q ? lower(q) : null;
    const rows = list.rows.filter((row) => {
      if (category && ![row.category, ...row.categories].some((value) => lower(value) === lower(category))) return false;
      if (tag && !row.tags.some((value) => lower(value) === lower(tag))) return false;
      if (stock === "in" && row.stock_status !== "in_stock") return false;
      if (stock === "out" && row.stock_status !== "out_of_stock") return false;
      if (stock === "other" && row.stock_status !== "preorder" && row.stock_status !== "unknown") return false;
      if (priceMin !== undefined && (row.price_max === null || row.price_max < priceMin)) return false;
      if (priceMax !== undefined && (row.price_min === null || row.price_min > priceMax)) return false;
      return !needle || lower([row.handle, row.title, row.url, row.category, ...row.categories, ...row.tags, ...row.skus].join(" ")).includes(needle);
    }).sort((left, right) => compareKeys(left.handle, right.handle));
    return result({ total: rows.length, rows: page(rows, input).rows.map((row) => ({
      handle: row.handle, title: row.title, url: row.url, source: row.source ?? "feed",
      category: row.category, categories: [...row.categories], tags: [...row.tags], skus: [...row.skus],
      row_kind: row.row_kind ?? "single", parent_sku: row.parent_sku ?? null,
      variant_count: row.variant_count, in_stock_variants: row.in_stock_variants,
      price_min: row.price_min, price_max: row.price_max, currency: row.currency, stock_status: row.stock_status,
      last_featured: row.last_featured,
    })) }, "product-index");
  }

  if (name === "inventory_changes") {
    const sku = optionalString(input, "sku");
    const { from, to } = dateRange(input);
    const source = await service.products.changes(projectId, sku);
    if (!source.data) return { data: null, metadata: safeMetadata(source) };
    const rows = source.data.filter((event) => dateContains(event.date, from, to))
      .sort((left, right) => compareKeys(right.date, left.date) || compareKeys(left.sku, right.sku) || compareKeys(left.type, right.type));
    const resultPage = page(rows, input);
    return { data: { total: resultPage.total, rows: resultPage.rows.map((event) => ({
      date: event.date, sku: event.sku, type: event.type, from: safeEventValue(event.from), to: safeEventValue(event.to),
      category: event.category, title: safeTodoText(event.title),
    })) }, metadata: safeMetadata(source) };
  }

  if (name === "erp_products") {
    const sku = optionalString(input, "sku");
    const match = choice(input, "match", ["matched", "unmatched", "ambiguous", "shared"] as const);
    const snapshot = context.erpSnapshot;
    if (!snapshot) return result(null, "erp-snapshot", null, ["erp_snapshot"]);
    const needle = sku ? lower(sku) : null;
    const rows = snapshot.rows.filter((row) => (!match || row.match === match)
      && (!needle || lower(row.sku).includes(needle) || lower(row.erp_sku ?? "").includes(needle)))
      .sort((left, right) => compareKeys(left.sku, right.sku)).map((row) => ({
        sku: row.sku, erp_sku: row.erp_sku, sales_30d: row.sales_30d, stock_status: row.stock_status, match: row.match,
        mapping_confirmation: row.mapping_confirmation?.status === "needs_review"
          ? { status: row.mapping_confirmation.status, reason: row.mapping_confirmation.reason }
          : row.mapping_confirmation ? { status: row.mapping_confirmation.status } : null,
      }));
    return result({ scope: snapshot.scope, from: snapshot.from, to: snapshot.to, synced_at: snapshot.synced_at, ...page(rows, input) }, "erp-snapshot", snapshot.synced_at);
  }

  if (name === "ga4_report") {
    const url = optionalString(input, "url");
    const [project, overview] = await Promise.all([service.projects.get(projectId), service.overview.get(projectId)]);
    if (url && !sameSiteUrl(url, project.config.base_url)) return result(null, "ga4-snapshot", null, ["url_out_of_scope"], "unreliable");
    const source = overview.analytics?.ga4;
    if (!source || source.state !== "ready") return result(null, "ga4-snapshot", null, ["ga4_snapshot"]);
    const rows = url ? source.data.pages.filter((row) => row.url === url) : source.data.pages;
    return result({ from: source.data.from, to: source.data.to, updated_at: source.data.updated_at,
      totals: source.data.totals, ...page(rows, input) }, "ga4-snapshot", source.data.updated_at);
  }

  if (name === "gsc_report") {
    const url = optionalString(input, "url");
    const view = choice(input, "view", ["pages", "queries"] as const, "pages")!;
    const query = optionalString(input, "query");
    const { from, to } = dateRange(input);
    const project = await service.projects.get(projectId);
    if (url && !sameSiteUrl(url, project.config.base_url)) return result(null, "gsc-snapshot", null, ["url_out_of_scope"], "unreliable");
    if (view === "pages") {
      const overview = await service.overview.get(projectId);
      const source = overview.analytics?.gsc;
      if (!source || source.state !== "ready") return result(null, "gsc-snapshot", null, ["gsc_snapshot"]);
      if (!sameSiteUrl(source.data.site_url, project.config.base_url)) return result(null, "gsc-snapshot", null, ["gsc_snapshot_out_of_scope"], "unreliable");
      if ((from !== undefined || to !== undefined) && (from !== source.data.from || to !== source.data.to)) {
        return result(null, "gsc-snapshot", null, ["requested_window_not_in_snapshot"]);
      }
      const rows = url ? source.data.pages.filter((row) => row.url === url) : source.data.pages;
      return result({ source: "agent_snapshot", property: null, from: source.data.from, to: source.data.to, updated_at: source.data.updated_at,
        totals: source.data.totals, ...page(rows, input) }, "gsc-snapshot", source.data.updated_at);
    }
    const selectedProperty = project.config.integrations?.gsc?.property_site_url;
    const property = typeof selectedProperty === "string" && selectedProperty.trim() ? selectedProperty.trim() : undefined;
    if (!property) return result(null, "gsc-history", null, ["selected_gsc_property"]);
    if (!selectedGscPropertyMatches(property, project.config.base_url)) return result(null, "gsc-history", null, ["selected_gsc_property_out_of_scope"], "unreliable");
    const history = await readGscHistory(context.projectPath, property);
    if (!history.rows) return result(null, "gsc-history", null, ["gsc_history"], history.invalid ? "unreliable" : "partial");
    const rows = history.rows.filter((row) => sameSiteUrl(row.page, project.config.base_url) && (!url || row.page === url)
      && (!query || lower(row.query).includes(lower(query))) && dateContains(row.date, from, to))
      .sort((left, right) => compareKeys(right.date, left.date) || compareKeys(left.page, right.page) || compareKeys(left.query, right.query));
    const collectedAt = rows.map((row) => row.collected_at).sort(compareKeys).at(-1) ?? null;
    const projectedRows = page(rows, input).rows.map((row) => ({ property: row.property, date: row.date, page: row.page, query: row.query,
      impressions: row.impressions, clicks: row.clicks, ctr: row.ctr, position: row.position, collected_at: row.collected_at }));
    return result({ property, from: rows.map((row) => row.date).sort(compareKeys)[0] ?? null,
      to: rows.map((row) => row.date).sort(compareKeys).at(-1) ?? null,
      requested_range: { from: from ?? null, to: to ?? null }, total: rows.length, rows: projectedRows },
    "gsc-history", collectedAt, history.invalid ? ["invalid_gsc_history_rows"] : [], history.invalid ? "partial" : undefined);
  }

  if (name === "seo_issues") {
    const url = optionalString(input, "url");
    const rule = optionalString(input, "rule");
    const status = choice(input, "status", ["open", "fixed", "ignored"] as const);
    const severity = choice(input, "severity", ["high", "mid", "low"] as const);
    const project = await service.projects.get(projectId);
    if (url && !sameSiteUrl(url, project.config.base_url)) return result(null, "seo-issues", null, ["url_out_of_scope"], "unreliable");
    const source = await service.seo.listIssues(projectId, { page: 1, pageSize: 0 });
    const rows = source.rows.filter((issue) => sameSiteUrl(issue.url, project.config.base_url)
      && (!url || issue.url === url) && (!rule || issue.rule === rule)
      && (!status || issue.status === status) && (!severity || issue.severity === severity))
      .sort((left, right) => compareKeys(left.url, right.url) || compareKeys(left.rule, right.rule))
      .map((issue) => ({ url: issue.url, rule: issue.rule, severity: issue.severity, status: issue.status,
        detail: safeTodoText(issue.detail), first_seen: issue.first_seen, last_seen: issue.last_seen,
        handled_at: issue.handled_at ?? null, auto_status_changed_on: issue.auto_status_changed_on ?? null }));
    const resultPage = page(rows, input);
    return result({ total: resultPage.total, rows: resultPage.rows }, "seo-issues", null);
  }

  if (name === "edm_history") {
    const status = choice(input, "status", ["draft", "scheduled", "sent"] as const);
    const handle = optionalString(input, "handle");
    const { from, to } = dateRange(input);
    const paths = await pathsForProject(context.projectPath);
    const raw = await readJsonl(path.join(context.projectPath, paths.edmCampaigns));
    const rows = raw.map(record).filter((row): row is Record<string, unknown> & EdmCampaign => Boolean(row && isCampaign(row)))
      .filter((campaign) => (!status || campaign.status === status) && (!handle || campaign.handles.includes(handle))
        && dateContains(campaign.status === "sent" ? campaign.send_date ?? campaign.date : campaign.date, from, to))
      .sort((left, right) => compareKeys(right.send_date ?? right.date, left.send_date ?? left.date) || compareKeys(left.campaign_id, right.campaign_id))
      .map(({ campaign_id, date: campaignDate, theme, status: campaignStatus, handles, send_date, recipients, open_rate, click_rate, orders, revenue }) => ({
        campaign_id, date: campaignDate, theme, status: campaignStatus, handles: [...handles], send_date: send_date ?? null,
        recipients: recipients ?? null, open_rate: open_rate ?? null, click_rate: click_rate ?? null, orders: orders ?? null, revenue: revenue ?? null,
      }));
    return result(page(rows, input), "edm-campaigns");
  }

  if (name === "content_search") {
    const kind = choice(input, "kind", ["blog", "keyword"] as const, "blog")!;
    const q = optionalString(input, "q");
    const url = optionalString(input, "url");
    const project = url ? await service.projects.get(projectId) : null;
    if (url && project && !sameSiteUrl(url, project.config.base_url)) return result(null, "content-index", null, ["url_out_of_scope"], "unreliable");
    const needle = q ? lower(q) : null;
    if (kind === "blog") {
      const source = await service.content.listBlog(projectId, { page: 1, pageSize: 0 });
      const rows = source.rows.filter((row) => (!url || row.url === url)
        && (!needle || lower([row.title, row.slug, row.category ?? "", row.primary_keyword ?? "", ...row.tags].join(" ")).includes(needle)))
        .sort((left, right) => compareKeys(right.published_at, left.published_at) || compareKeys(left.url, right.url))
        .map(({ url: postUrl, slug, title, published_at, updated_at, category, tags, primary_keyword, has_article_schema, word_count, links_internal, links_products }) => ({
          url: postUrl, slug, title, published_at, updated_at, category, tags: [...tags], primary_keyword: primary_keyword ?? null,
          has_article_schema: has_article_schema ?? null, word_count, links_internal: [...links_internal], links_products: [...links_products],
        }));
      return result(page(rows, input), "content-blog");
    }
    const source = await service.content.listKeywords(projectId, { page: 1, pageSize: 0 });
    const rows = source.rows.filter((row) => (!url || row.target_url === url)
      && (!needle || lower([row.keyword, row.cluster, row.intent, row.status].join(" ")).includes(needle)))
      .sort((left, right) => compareKeys(left.keyword, right.keyword))
      .map(({ keyword, target_url, role, intent, cluster, status: keywordStatus, priority, search_volume, current_rank, rank_checked_at, updated_at }) => ({
        keyword, target_url, role, intent, cluster, status: keywordStatus, priority: priority ?? null,
        search_volume: search_volume ?? null, current_rank: current_rank ?? null, rank_checked_at: rank_checked_at ?? null, updated_at,
      }));
    return result(page(rows, input), "content-keywords");
  }

  if (name === "todo_brief") {
    const period = choice(input, "period", ["daily", "weekly"] as const, "daily")!;
    const paths = await pathsForProject(context.projectPath);
    const [rawFindings, states, rules] = await Promise.all([
      readJsonl(path.join(context.projectPath, paths.todos)), readTodoManualStates(context.projectPath), readTodoRules(context.projectPath),
    ]);
    const disabledRuleIds = new Set([...rules.disabledIds, ...rules.rules.filter((rule) => !rule.enabled).map((rule) => rule.id)]);
    const deduplicated = new Map<string, TodoRuleFinding>();
    for (const raw of rawFindings) {
      if (!isTodoFinding(raw) || disabledRuleIds.has(raw.rule_id)) continue;
      const previous = deduplicated.get(raw.dedupe_key);
      if (!previous || compareKeys(previous.last_seen_at, raw.last_seen_at) < 0) deduplicated.set(raw.dedupe_key, raw);
    }
    const stateByKey = new Map(states.map((state) => [state.dedupe_key, state]));
    const active = [...deduplicated.values()].map((finding) => ({
      finding,
      state: stateByKey.get(finding.dedupe_key) ?? { dedupe_key: finding.dedupe_key, status: "open", note: null, updated_at: finding.first_seen_at },
    }));
    const deferred = active.filter(({ state }) => (state.status === "open" || state.status === "in_progress") && "deferred_until" in state && Boolean(state.deferred_until));
    const attention = active.filter(({ state }) => (state.status === "open" || state.status === "in_progress")
      && !("deferred_until" in state && Boolean(state.deferred_until)));
    const pendingReview = active.filter(({ state }) => state.status === "pending_review");
    const ordered = (rows: typeof active) => [...rows].sort((left, right) => todoSeverity(left.finding.severity) - todoSeverity(right.finding.severity)
      || Number(right.state.status === "in_progress") - Number(left.state.status === "in_progress")
      || compareKeys(left.finding.first_seen_at, right.finding.first_seen_at) || compareKeys(left.finding.dedupe_key, right.finding.dedupe_key));
    const byStatus: Record<string, number> = { open: 0, in_progress: 0, pending_review: 0, done: 0, ignored: 0, deferred: deferred.length };
    const bySection: Record<string, number> = {};
    for (const item of active) {
      const status = item.state.status;
      if ((status === "open" || status === "in_progress") && "deferred_until" in item.state && item.state.deferred_until) continue;
      if (Object.hasOwn(byStatus, status)) byStatus[status] = (byStatus[status] ?? 0) + 1;
      bySection[item.finding.subject.kind] = (bySection[item.finding.subject.kind] ?? 0) + 1;
    }
    const attentionRows = ordered(attention);
    const pendingRows = ordered(pendingReview);
    const outputLimit = period === "weekly" ? 5 : 50;
    const pendingLimit = 50;
    const latestAt = [...deduplicated.values()].map((finding) => finding.last_seen_at).sort(compareKeys).at(-1) ?? null;
    return result({ period, freshness: { realtime: false, scan_status: "not_checked", message: "仅读取已保存待办台账，未触发扫描；缺失记录不表示问题已解决。" },
      counts: { by_status: byStatus, by_section: bySection, attention: attentionRows.length, pending_review: pendingRows.length },
      attention: attentionRows.slice(0, outputLimit).map(({ finding, state }) => todoItem(finding, state)),
      pending_review: pendingRows.slice(0, pendingLimit).map(({ finding, state }) => todoItem(finding, state)),
      has_more: { attention: attentionRows.length > outputLimit, pending_review: pendingRows.length > pendingLimit } },
    "saved-todo-ledger", latestAt, ["todo_scan_status"]);
  }

  if (name === "product_sku_brief") {
    const sku = optionalString(input, "sku");
    if (!sku) throw new Error("MCP 参数 sku 不能为空。");
    const brief = await service.products.skuBrief(projectId, sku);
    if (!brief.data) return { data: null, metadata: safeMetadata(brief) };
    const [family, project] = await Promise.all([
      service.products.groupFamily(projectId, sku), service.projects.get(projectId),
    ]);
    const product = await service.products.get(projectId, brief.data.sku.handle);
    const erp = context.erpSnapshot;
    const erpRow = erp?.rows.find((row) => row.sku === sku) ?? null;
    return { data: {
      sku: {
        sku: brief.data.sku.sku, product_id: brief.data.sku.product_id, handle: brief.data.sku.handle,
        title: brief.data.sku.title, variant_title: brief.data.sku.variant_title, url: brief.data.sku.url,
        category: brief.data.sku.category, categories: brief.data.sku.categories ?? [], parent_sku: brief.data.sku.parent_sku ?? null,
        price: brief.data.sku.price, compare_at_price: brief.data.sku.compare_at_price, currency: brief.data.sku.currency,
        status: brief.data.sku.status, image_url: brief.data.sku.image_url, additional_images: brief.data.sku.additional_images ?? [],
        attributes: brief.data.sku.attributes ?? null, highlights: brief.data.sku.highlights ?? [], updated_at: brief.data.sku.updated_at,
      },
      stock: brief.data.stock ? {
        stock_status: brief.data.stock.stock_status, since: brief.data.stock.since,
        online_rate_7d: brief.data.stock.online_rate_7d, online_rate_30d: brief.data.stock.online_rate_30d,
        history_30d: brief.data.stock.history_30d, last_change: brief.data.stock.last_change, last_change_at: brief.data.stock.last_change_at,
      } : null,
      product: { handle: product.product.handle, url: product.product.url, title: product.product.title,
        specs: product.details?.specs ?? null, highlights: product.details?.highlights ?? product.product.highlights ?? [],
        gallery: product.details?.gallery ?? [] },
      family: family.data ? { role: family.data.role, parent_sku: family.data.parent_sku, child_skus: family.data.child_skus,
        collision: family.data.collision, members: family.data.members?.map((member) => ({ sku: member.sku, role: member.role,
          stock_status: member.stock?.stock_status ?? null })) ?? [] } : null,
      erp: erpRow && erp ? { scope: erp.scope, from: erp.from, to: erp.to, synced_at: erp.synced_at,
        erp_sku: erpRow.erp_sku, sales_30d: erpRow.sales_30d, stock_status: erpRow.stock_status,
        match: erpRow.match, mapping_confirmation: erpRow.mapping_confirmation ?? null } : null,
    }, metadata: safeMetadata(brief) };
  }

  if (name === "edm_candidates") {
    const q = optionalString(input, "q");
    const category = optionalString(input, "category");
    const tag = optionalString(input, "tag");
    const stock = choice(input, "stock", ["in_stock", "any"] as const, "in_stock")!;
    const readyOnly = optionalBoolean(input, "ready_only") ?? false;
    const [source, products] = await Promise.all([
      service.edm.candidates(projectId, { category, tag, stock, parent_only: true, include_excluded: true }),
      service.products.list(projectId, { page: 1, pageSize: 0 }),
    ]);
    if (!source.data) return { data: null, metadata: safeMetadata(source) };
    const needle = q ? lower(q) : null;
    const rows = source.data.rows.filter((row) => (!readyOnly || row.edm_ready === true && !row.exclude_edm)
      && (!needle || lower([row.sku, row.representative_sku ?? "", row.title, row.category ?? "", ...row.tags].join(" ")).includes(needle)))
      .sort((left, right) => compareKeys(left.sku, right.sku))
      .map((row) => {
        const product = products.rows.find((candidate) => candidate.skus.includes(row.representative_sku ?? row.sku))
          ?? products.rows.find((candidate) => candidate.handle === row.sku);
        return {
          sku: row.sku, representative_sku: row.representative_sku ?? null, family_skus: product ? [...product.skus] : [row.sku],
          handle: product?.handle ?? null, product_url: row.product_url ?? product?.url ?? null,
          title: row.title, category: row.category, tags: [...row.tags], stock_status: row.stock_status,
          stock_checked_at: row.stock_checked_at ?? null, price: row.price, price_min: row.price_min ?? null,
          price_max: row.price_max ?? null, currency: row.currency, image_url: row.image_url,
          image_source: row.image_source, edm_ready: row.edm_ready ?? null,
          discount_tier: row.discount_tier ?? null,
          readiness_issues: row.readiness_issues ? [...row.readiness_issues] : [],
          exclude_edm: row.exclude_edm, last_featured: row.last_featured,
        };
      });
    return { data: page(rows, input), metadata: safeMetadata(source) };
  }

  if (name === "seo_page_brief") {
    const url = optionalString(input, "url");
    if (!url) throw new Error("MCP 参数 url 不能为空。");
    const project = await service.projects.get(projectId);
    if (!sameSiteUrl(url, project.config.base_url)) return result(null, "seo-page", null, ["url_out_of_scope"], "unreliable");
    if (!service.seo.pageBrief) return result(null, "seo-page", null, ["seo_page_brief_unavailable"], "unreliable");
    const [brief, overview, keywords, blogs] = await Promise.all([
      service.seo.pageBrief(projectId, url), service.overview.get(projectId),
      service.content.listKeywords(projectId, { page: 1, pageSize: 0 }),
      service.content.listBlog(projectId, { page: 1, pageSize: 0 }),
    ]);
    if (!brief.data) return { data: null, metadata: safeMetadata(brief) };
    const ga4Matches = overview.analytics?.ga4.state === "ready"
      ? overview.analytics.ga4.data.pages.filter((row) => row.url === url) : [];
    const gscReady = overview.analytics?.gsc.state === "ready"
      && sameSiteUrl(overview.analytics.gsc.data.site_url, project.config.base_url);
    const gscMatches = gscReady && overview.analytics?.gsc.state === "ready"
      ? overview.analytics.gsc.data.pages.filter((row) => row.url === url) : [];
    const ga4 = ga4Matches.length === 1 ? ga4Matches[0]! : null;
    const gsc = gscMatches.length === 1 ? gscMatches[0]! : null;
    const matchingKeywords = keywords.rows.filter((row) => row.target_url === url).map((row) => ({
      keyword: row.keyword, role: row.role, intent: row.intent, cluster: row.cluster, status: row.status,
      search_volume: row.search_volume ?? null, current_rank: row.current_rank ?? null,
    }));
    const matchingBlogs = blogs.rows.filter((row) => sameSiteUrl(row.url, project.config.base_url)
      && (row.url === url || row.links_internal.includes(url))).map((row) => ({
      url: row.url, title: row.title, published_at: row.published_at, primary_keyword: row.primary_keyword ?? null,
    }));
    return { data: {
      page: { url: brief.data.page.url, page_type: brief.data.page.page_type, status_code: brief.data.page.status_code,
        title: brief.data.page.title, meta_description: brief.data.page.meta_description, h1: brief.data.page.h1,
        canonical: brief.data.page.canonical, canonical_status: brief.data.page.canonical_status,
        robots_meta: brief.data.page.robots_meta, indexable: brief.data.page.indexable, in_sitemap: brief.data.page.in_sitemap,
        google_indexed: brief.data.page.google_indexed, index_checked_at: brief.data.page.index_checked_at ?? null,
        last_crawled: brief.data.page.last_crawled },
      issues: brief.data.issues.map(({ rule, severity, status, detail, first_seen, last_seen }) => ({ rule, severity, status, detail, first_seen, last_seen })),
      incoming_links: brief.data.incoming_links.filter((link) => sameSiteUrl(link.from, project.config.base_url))
        .map(({ from, anchor, to_type, nofollow }) => ({ url: from, anchor, to_type, nofollow: nofollow ?? false })),
      outgoing_links: brief.data.outgoing_links.filter((link) => sameSiteUrl(link.to, project.config.base_url))
        .map(({ to, anchor, to_type, nofollow }) => ({ url: to, anchor, to_type, nofollow: nofollow ?? false })),
      analytics: {
        ga4: { state: overview.analytics?.ga4.state ?? "missing", from: overview.analytics?.ga4.state === "ready" ? overview.analytics.ga4.data.from : null,
          to: overview.analytics?.ga4.state === "ready" ? overview.analytics.ga4.data.to : null,
          updated_at: overview.analytics?.ga4.state === "ready" ? overview.analytics.ga4.data.updated_at : null,
          ambiguous: ga4Matches.length > 1, row: ga4 },
        gsc: { source: "agent_snapshot", state: overview.analytics?.gsc.state ?? "missing",
          from: overview.analytics?.gsc.state === "ready" ? overview.analytics.gsc.data.from : null,
          to: overview.analytics?.gsc.state === "ready" ? overview.analytics.gsc.data.to : null,
          updated_at: overview.analytics?.gsc.state === "ready" ? overview.analytics.gsc.data.updated_at : null,
          ambiguous: gscMatches.length > 1, row: gsc },
      },
      keywords: matchingKeywords, related_content: matchingBlogs,
    }, metadata: safeMetadata(brief) };
  }

  throw new Error("不支持的 operations MCP 工具。");
}
