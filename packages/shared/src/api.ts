/**
 * 界面 ↔ 主进程契约：window.siteindex 的完整接口。
 * - ui（工作流 B）只依赖本文件；浏览器开发时用 mock 实现它
 * - desktop（工作流 C）在 preload 暴露、在 main 用 @siteindex/core 实现它
 * - core（工作流 A）提供实现所需的查询与操作函数
 * 所有方法返回 Promise；失败时 reject 一个 SiteIndexError（见 errors.ts）。
 * 修改需走契约流程（docs/WORKSTREAMS.md §4）。
 */
import type {
  AgentGa4Snapshot,
  AgentGscSnapshot,
  BlogPost,
  CategoryMode,
  DesignTokens,
  EdmImageSource,
  EdmSkuIndexExportResult,
  FileCheck,
  HistoryRange,
  InventoryEvent,
  ISODate,
  ISODateTime,
  Keyword,
  ManualCategory,
  PageType,
  Platform,
  ProductDetails,
  ProductVariantStock,
  ProductView,
  RepairAction,
  RunLog,
  RunnerInfo,
  ScheduleConfig,
  SeoIssue,
  SeoRuleSetting,
  SeoLink,
  SeoPage,
  Severity,
  SiteConfig,
  SkuFamilyBasis,
  SkuFamilyReason,
  SkuGroupingConfig,
  SkuGroupingMode,
  SkuGroupingRule,
  SkuRecord,
  SkuRuleExample,
  SkuStockView,
  SkuUnmatchedKind,
  SkuUnmatchedReason,
  StockStatus,
  ValidationReport,
} from "./models";
import type { ErrorDetail } from "./errors";
import type { ProjectPaths } from "./paths";
import type { JobProgress, JobRequest, JobResult, SchedulableJob } from "./jobs";
import type {
  InventorySkuTimeline,
  InventoryTimelineRange,
  ProjectTodosResult,
  SaveTodoRulesInput,
  ScenarioAnomaly,
  ScenarioDataQuality,
  ScenarioQueryResult,
  SeoIndexHistoryEntry,
  TodoManualHistoryEntry,
  TodoManualState,
  TodoRuleConfigItem,
  UpdateTodoManualInput,
} from "./read-model";

// ---------- 通用 ----------

export type ProjectId = string; // 项目文件夹名的 slug
export type Unsubscribe = () => void;

/** One bearer key authorizes exactly one registered project. The token is returned only when created. */
export interface McpHostKey {
  id: string;
  label: string;
  projectId: ProjectId;
  createdAt: string;
  /** Missing access on a legacy key means basic access. */
  access?: "basic" | "operations";
}

/** Local MCP host status. `certificatePem` is the public certificate clients may use to establish trust. */
export interface McpHostStatus {
  addresses: string[];
  endpoint: string | null;
  certificatePem: string | null;
  keys: McpHostKey[];
}

export interface McpHostCreateKeyResult {
  key: McpHostKey;
  token: string;
}

export type ProjectMcpTransport = "stdio" | "http" | "sse";

export interface ProjectMcpTestSnapshot {
  ok: boolean;
  tested_at: ISODateTime;
  message: string;
  server_name?: string;
  server_version?: string;
  tool_count?: number;
  latency_ms?: number;
}

/** Redacted summary of a project-scoped external MCP server configured on this device. */
export interface ProjectMcpServerSummary {
  name: string;
  transport: ProjectMcpTransport;
  /** Redacted command preview for stdio or sanitized endpoint URL for http/sse. */
  target: string;
  env_keys: string[];
  header_keys: string[];
  disabled?: boolean;
  updated_at: ISODateTime;
  last_test?: ProjectMcpTestSnapshot | null;
}

export interface ProjectMcpTestResult extends ProjectMcpTestSnapshot {
  name: string;
  transport: ProjectMcpTransport;
}

export interface ListQuery<F = Record<string, unknown>> {
  page: number; // 从 1 开始
  pageSize: number; // 标准表格选项为 20 / 50 / 100 / 200；传 0 表示不分页（表格与导出）；保留 number 兼容旧页长调用
  search?: string;
  sort?: { field: string; dir: "asc" | "desc" };
  filters?: F;
}

// ---------- Google Search Console ----------

export type GscAuthorizationState =
  "not_configured" | "disconnected" | "connected" | "reauthorization_required" | "unavailable";

/** Local connection state only. OAuth tokens, account email and raw provider responses are never exposed. */
export interface GscAuthorizationStatus {
  state: GscAuthorizationState;
  reason?: "client_id_missing" | "encryption_unavailable" | "credentials_unreadable" | "refresh_token_rejected";
}

export interface GscProperty {
  site_url: string;
  permission_level: string;
}

/** The account's readable properties and the explicitly selected property for one SiteIndex project. */
export interface GscPropertyListData {
  properties: GscProperty[];
  selected_site_url: string | null;
}

export interface GscPropertySelection {
  site_url: string | null;
}

export type GscSyncMode = "initial_90_days" | "incremental";

export interface GscDateRange {
  start_date: ISODate;
  end_date: ISODate;
}

export interface GscMissingRange extends GscDateRange {
  reason: "no_rows" | "not_yet_available" | "not_returned";
}

export interface GscSyncMetadata {
  data_source: "google_search_console";
  property_site_url: string | null;
  requested_at: ISODateTime;
  collected_at: ISODateTime | null;
  /** Latest Search Console business date included in the response, if available. */
  data_through: ISODate | null;
  requested_range: GscDateRange | null;
  missing_ranges: GscMissingRange[];
  missing_fields: string[];
  quality: ScenarioDataQuality;
  anomalies: ScenarioAnomaly[];
}

interface GscSyncResultBase {
  mode: GscSyncMode;
  records_received: number;
  records_written: number;
  metadata: GscSyncMetadata;
}

/**
 * A failed/blocked sync preserves existing history. Successful and partial batches merge/upsert their dates;
 * neither mode replaces the complete historical dataset.
 */
export type GscSyncResult =
  | (GscSyncResultBase & { state: "complete" | "partial"; history_effect: "merged" })
  | (GscSyncResultBase & {
      state: "blocked" | "failed";
      history_effect: "preserved";
      error: { code: string; message: string };
    });

export interface GscSyncInput {
  /** First import covers the last 90 days of data available from Search Console. */
  mode: GscSyncMode;
}

/** ERP connection input; credentials are supplied to Desktop and are never project-file data. */
export interface ErpConnectInput {
  endpoint: string;
  username: string;
  password: string;
  brand: string;
  shop: string;
  country: string;
}

/** Selected ERP business scope for one project. */
export interface ErpScope {
  brand: string;
  shop: string;
  country: string;
}

/** One explicit user-confirmed website-to-ERP SKU mapping; values are exact identifiers. */
export interface ErpConfirmedMapping {
  website_sku: string;
  erp_sku: string;
}

/** Confirmation batch is bound to the current connection scope; saved mappings remain isolated per project and scope. */
export interface ErpConfirmedMappingBatch {
  scope: ErpScope;
  mappings: ErpConfirmedMapping[];
}

export type ErpMappingConfirmationReason = "not_unmatched" | "source_conflict" | "source_unverifiable";

export type ErpMappingConfirmationResult =
  | { status: "confirmed" }
  | { status: "needs_review"; reason: ErpMappingConfirmationReason };

/** Local connection state only; credentials are not exposed. */
export interface ErpStatus {
  connected: boolean;
  scope?: ErpScope;
}

/** One website SKU's normalized match to the source ERP tables. */
export interface ErpRow {
  /** Website SKU; never replaced with an ERP identifier. */
  sku: string;
  erp_sku: string | null;
  sales_30d: number | null;
  /** Raw sellable status text from the configured US warehouse, not website availability. */
  stock_status: string | null;
  match: "matched" | "unmatched" | "ambiguous" | "shared";
  /** Optional result of an explicit user confirmation; it never overrides conflicting source-table relationships. */
  mapping_confirmation?: ErpMappingConfirmationResult;
}

/** Normalized project snapshot; raw source tables and credentials are not included. */
export interface ErpSnapshot {
  scope: ErpScope;
  synced_at: string;
  from: string;
  to: string;
  rows: ErpRow[];
}

export type PageSize = 0 | 20 | 50 | 100 | 200;

export interface PageResult<T> {
  rows: T[];
  total: number;
}

/** 父 SKU 是规则推导出的候选父项，且该 SKU 本身存在于 feed；children 为命中它的子 SKU。 */
export interface SkuGroupingCollision {
  parent: string;
  children: string[];
}

/** 父子 SKU 分组预览，计数仅描述识别出的父子关系，不代表父 SKU 库存。 */
export interface SkuGroupingPreview {
  parents: number;
  children: number;
  mode?: SkuGroupingMode;
  /** 各识别依据命中的子 SKU 数。 */
  by_reason?: Partial<Record<SkuFamilyBasis, number>>;
  samples: {
    parent: string;
    title?: string;
    children: string[];
    reason?: SkuFamilyReason;
    basis?: SkuFamilyBasis;
  }[];
  unmatched: number;
  unmatched_samples?: {
    sku: string;
    title?: string;
    reason: SkuUnmatchedReason;
    suggested_parent?: string;
    kind?: SkuUnmatchedKind;
    source?: "feed" | "page";
  }[];
  /** 页面发现且无子变体的商品数量（暂不处理，不计入 Feed 未归组 unmatched）。 */
  page_discovered?: number;
  /** 最多展示 200 条暂不处理的页面发现商品。 */
  page_discovered_samples?: { sku: string; title?: string }[];
  conflicts?: {
    sku: string;
    chosen_parent: string;
    chosen_reason: SkuFamilyReason;
    chosen_basis?: SkuFamilyBasis;
    rule_parent: string;
  }[];
  /** 仅报告被现有真实 SKU 阻止的候选分组，不改变归组行为。 */
  collisions?: SkuGroupingCollision[];
}

export type { SkuRuleExample } from "./models";

export interface SkuRuleSuggestionOptions {
  mode?: SkuGroupingMode;
  existing_rule?: SkuGroupingRule;
  use_title_prefix?: boolean;
}

export interface SkuRuleSuggestionResult {
  ok: boolean;
  manual_only?: boolean;
  manual_count?: number;
  rule_branch_count?: number;
  preserved_existing_rule?: boolean;
  added_children?: number;
  rule?: SkuGroupingRule;
  summary?: string;
  reason?: string;
  preview?: SkuGroupingPreview;
}

export interface Kpi {
  key: string;
  label: string;
  value: string;
  hint?: string;
  tone?: "default" | "ok" | "warn" | "danger";
  reserved?: boolean; // 预留指标（虚线卡片）
  link?: string; // 路由，如 "/p/kingsyard/inventory"
}

// ---------- 软件设置 ----------

export interface SkillPlatform {
  id: string; // 内置包括 "claude-code"、"codex"、"agents-dir"，也允许自定义
  name: string;
  dir: string;
  detected: boolean;
}

export interface AppSettings {
  device_id: string;
  device_name: string;
  projects_root: string;
  extra_projects: string[];
  /** 仅用于本机项目中心隐藏；项目文件保持不变。 */
  hidden_projects?: string[];
  close_to_tray?: boolean;
  launch_at_login?: boolean;
  cache_dir: string;
  browser: { channel: "msedge" | "chrome" | "custom"; executable_path: string | null };
  notify: { on_failure: boolean; on_success: boolean; oos_threshold: number | null; dingtalk_webhook: string | null };
  skill_platforms: SkillPlatform[];
  conflict_patterns: string[];
}

/** IPC-only revision metadata; the revision is not stored in settings.json. */
export interface AppSettingsSnapshot extends AppSettings {
  revision?: string;
}

/** Existing complete patches remain valid; protected saves may submit individual nested fields. */
export type SettingsPatch = Partial<Omit<AppSettings, "browser" | "notify">> & {
  browser?: Partial<AppSettings["browser"]>;
  notify?: Partial<AppSettings["notify"]>;
};

/** Optional protected-save path. Without options, existing callers keep their previous behavior. */
export interface ConfigSaveOptions {
  revision?: string;
  dirty_paths?: string[];
  clear?: string[];
}

/** 本机缓存中的项目界面偏好，不写入项目云盘目录。 */
export interface ProjectUiState {
  columns: Record<string, string[]>;
  page_sizes: Record<string, 20 | 50 | 100>;
  /** 已保存的表格排序；缺省表示尚未保存，null 表示清除该表的排序。 */
  sorts?: Record<string, NonNullable<ListQuery["sort"]> | null>;
}

export interface BrowserStatus {
  available: boolean;
  name: string | null; // "Microsoft Edge 141"
  path: string | null;
}

export interface CliStatus {
  installed: boolean;
  path: string | null;
}

// ---------- 项目 ----------

export type SyncState = "ok" | "partial" | "failed" | "never" | "running";

export interface ProjectSummary {
  id: ProjectId;
  name: string;
  path: string;
  domain: string;
  platform: Platform;
  sync: { state: SyncState; at: ISODateTime | null; job: string | null };
  sku_count: number;
  product_count: number;
  online_rate: number | null; // 0–1
  blog_count: number;
  today: { restock: number; oos: number; price: number; new: number; removed: number };
  attention: number; // 待处理提醒数
  warnings: string[]; // 卡片上的异常说明，如 "尚未填写 GMC feed"
  /** 单项目加载失败时的脱敏错误；仍保留登记标识供展示与移除，不代表有效业务数据。 */
  load_error?: string | null;
  /** Only set when the path matches a known sync root; absence does not certify local storage. */
  storage_location?: "known_cloud_sync";
  runner_device: string | null;
  is_runner: boolean;
}

export interface ProjectDetail {
  summary: ProjectSummary;
  config: SiteConfig;
  runner: RunnerInfo | null;
  /** Hash of the raw site.json bytes loaded with config; optional for older bridges. */
  config_revision?: string;
}

/** A partial field patch for protected project saves; arrays remain whole-field values. */
export type SiteConfigPatch = Omit<Partial<SiteConfig>, "brand" | "crawl"> & {
  brand?: Partial<SiteConfig["brand"]>;
  crawl?: Partial<SiteConfig["crawl"]>;
};

export interface DetectResult {
  input: string;
  final_url: string;
  redirect_status: number | null;
  robots: { found: boolean; disallow_count: number; sitemaps: string[] };
  sitemaps: { url: string; type: "index" | "urlset"; url_count: number;
    role?: "product" | "category" | "blog" | "index" | "other" }[];
  category_prefix_candidates?: string[];
  total_urls: number;
  platform: Platform;
  platform_evidence: string;
  frontend: string | null;
  locale: string | null;
  currency: string | null;
  feed_candidates: string[];
}

export interface FeedInspectResult {
  items: number;
  usable_skus: number;
  products: number;
  skipped: { duplicate: number; missing_price_or_link: number; no_id: number };
  stock: Record<StockStatus, number>;
  field_coverage: { field: string; pct: number }[];
  category_distribution: { slug: string; count: number }[];
  samples: (Pick<SkuRecord, "sku" | "title" | "variant_title" | "category" | "price"> & {
    stock_status: StockStatus;
  })[];
}

export interface CreateProjectInput {
  url: string;
  feed_urls: string[];
  sku_field: string;
  category_depth: number;
  missing_as: "out_of_stock" | "removed";
  /** 首次 init 前写入的分类规则；省略时沿用默认配置。 */
  categories?: SiteConfig["categories"];
  /** 首次 init 前启用无 Feed 商品采集；省略时保持旧行为。 */
  auto_collect_products?: boolean;
  brand: SiteConfig["brand"];
  markets: string[];
  projects_root: string;
  folder_name: string;
  /** @deprecated 2026-10-27 起软件不再管理工作区文件夹（docs/decisions/2026-10-27-data-index-focus.md），待 A/B/C 移除调用后删除。 */
  workspace_folders: string[];
  workspace?: {
    enabled: boolean;
    platform: "magento2" | "woocommerce" | "shopify" | "other";
    esp_presets: string[];
  };
}

export interface WorkspaceCheckResult {
  ok: boolean;
  invalid_entries: string[];
}

export interface WorkspaceCreateInput {
  targetDir: string;
  domain: string;
  brand: SiteConfig["brand"];
  platform: "magento2" | "woocommerce" | "shopify" | "other";
  markets?: string[];
  esp_presets: string[];
}

export interface WorkspaceCreateResult {
  path: string;
  created: string[];
}

export interface WorkspaceImportIssue {
  path: string;
  code: string;
  message: string;
  auto_fixable: boolean;
}

export interface WorkspaceImportCheckResult {
  issues: WorkspaceImportIssue[];
  repaired: string[];
}

export type CreateWorkspaceOnlyInput = Pick<
  CreateProjectInput,
  "url" | "brand" | "markets" | "projects_root" | "folder_name"
> & {
  workspace: NonNullable<CreateProjectInput["workspace"]>;
};

// ---------- 概览 ----------

export interface AttentionItem {
  severity: Severity;
  text: string;
  link: string;
  link_label: string;
}

export interface OverviewData {
  kpis: Kpi[];
  attention: AttentionItem[];
  readme: { overview: string; focus: string };
  agent_instruction: string; // "进入 …，先完整阅读 README.md …"
  changelog: { date: ISODate; text: string }[];
  /** 已绑定 Agent 提供的本地分析快照；旧 bridge 可省略，两个来源独立报状态。 */
  analytics?: {
    ga4: AgentAnalyticsSource<AgentGa4Snapshot>;
    gsc: AgentAnalyticsSource<AgentGscSnapshot>;
  };
}

export type AgentAnalyticsSource<T> =
  | { state: "missing" }
  | { state: "invalid"; message: string }
  | { state: "ready"; data: T };

// ---------- 库存 ----------

export interface InventorySummary {
  as_of: ISODate;
  kpis: Kpi[];
  trend: {
    dates: ISODate[];
    series: {
      category: string;
      rates: (number | null)[];
      /** 可选日计数与 dates 同序；null 表示该业务日缺少分类数据。 */
      counts?: ({ in_stock: number; total: number } | null)[];
    }[];
  };
  category_rates: { category: string; rate: number; total: number; watched?: boolean; manual?: boolean }[];
  category_source: CategoryMode;
  timezone?: string;
  uncategorized: number;
  today: { type: "restock" | "oos" | "price" | "new" | "removed" | "feed_anomaly"; sku: string; title: string; detail?: string }[];
  /** 默认父商品/独立 SKU 行的摘要；父组只计子 SKU，独立 SKU 计自身。旧 bridge 可省略。 */
  product_management?: {
    /** 最近真实业务日；null 表示尚无业务核验，其他计数为 0 也不能解读为已核验。 */
    as_of: ISODate | null;
    total_rows: number;
    in_stock_rows: number;
    /** 0–1 比率；例如 0.25 在界面显示为 25%。 */
    online_rate: number | null;
    /** 最近业务日发生库存变化的去重行数；没有业务日时为 null。 */
    changed_rows: number | null;
    /** 整组连续缺货至少 7 个日历日的行数；无可用历史时为 null。 */
    out_of_stock_7d_rows: number | null;
    /** 近 30 天有货/无货直接切换至少 2 次的行数；无可用历史时为 null。 */
    fluctuating_30d_rows: number | null;
  };
}

export interface SkuStockFilters {
  status?: StockStatus | "today";
  category?: string;
  parent_only?: boolean;
  watched_only?: boolean;
  price_changed_within?: HistoryRange;
  /** 摘要点击筛选；隐含默认父商品/独立 SKU 行视图，并与其他条件取交集。 */
  summary_metric?: "in_stock" | "changed" | "out_of_stock_7d" | "fluctuating_30d";
}

// ---------- 产品 ----------

export interface ProductFilters {
  stock?: "in" | "out" | "other";
  tag?: string;
  category?: string;
  parent_only?: boolean;
  family_role?: "parent" | "child" | "single";
  source?: "feed" | "page";
}

export interface ProductFull {
  product: ProductView;
  skus: SkuRecord[];
  details: ProductDetails | null;
  seo: Pick<SeoPage, "url" | "title" | "robots_meta" | "schema_types" | "google_indexed"> | null;
  variants?: ProductVariantStock[];
}

/** One feed SKU and its latest stored stock view; missing companion records remain null. */
export interface ProductSkuBrief {
  sku: SkuRecord;
  stock: SkuStockView | null;
}

/** A SKU's direct, stored inventory events. An empty array means no events; unavailable data uses a null result envelope. */
export type ProductChanges = InventoryEvent[];

/** Inventory for one real feed SKU that belongs to a returned family. A derived parent may be absent because no parent SKU exists in the feed. */
export interface ProductGroupFamilyMember {
  sku: string;
  role: "parent" | "child" | "single";
  /** Null means this member has no usable stored stock row; the query metadata identifies the missing source or field. */
  stock: SkuStockView | null;
}

/** Stored SKU family relationships; parent identifiers do not imply a parent inventory entity. */
export interface ProductGroupFamily {
  sku: string;
  role: "parent" | "child" | "single" | "collision";
  parent_sku: string | null;
  child_skus: string[];
  collision: SkuGroupingCollision | null;
  /** Optional for older bridges; when present, contains only real feed SKUs with their stored stock row or null. */
  members?: ProductGroupFamilyMember[];
}

export interface TagStat {
  tag: string;
  products: number;
}

// ---------- SEO ----------

export interface SeoSummary {
  kpis: Kpi[];
  crawled_at: ISODateTime | null;
  title_range: [number, number];
  description_range: [number, number];
  issue_counts?: { rule: string; label: string; severity: Severity; count: number }[];
}

export interface SeoIssueFilters {
  severity?: Severity;
  status?: SeoIssue["status"];
  rules?: string[];
}

export interface SeoPageFilters {
  page_type?: PageType;
  indexed?: "yes" | "no" | "unchecked";
}

/** SEO 单表筛选。问题条件必须命中同一条问题；各条件之间取交集。 */
export interface SeoPageTableFilters extends SeoPageFilters, SeoIssueFilters {
  /** true/false 分别表示该 URL 有/没有任意 open 问题，与问题条件独立。 */
  has_open_issues?: boolean;
  /** 摘要点击筛选的是页面集合，不能把问题条数当成页面数。 */
  summary?: "open" | "new" | "unindexed" | "fixed";
}

/** 显式排序在全量筛选后、分页前执行；open_* 对应 open_issue_counts，new_open_issues 对应 new_open_issue_count；并列按 URL 的 compareKeys 顺序。 */
export type SeoPageTableSortField = "url" | "title" | "page_type" | "google_indexed"
  | "open_high" | "open_mid" | "open_low" | "new_open_issues"
  | "links_internal_in" | "links_internal_out" | "last_issue_change_date";

export interface SeoPageTableQuery extends Omit<ListQuery<SeoPageTableFilters>, "sort"> {
  sort?: { field: SeoPageTableSortField; dir: "asc" | "desc" };
  /** open_issue_targets 的范围；新调用显式用 filtered，page_all 须用户选择；省略保留旧的页面全部 open 目标语义。 */
  scope?: "filtered" | "page_all";
}

/** SEO 单表行是读取时聚合的视图，不写回 seo/pages.jsonl。 */
export interface SeoPageTableRow extends SeoPage {
  /** 仅来自 open 问题、尚未进入 seo_pages 的 URL 占位行；与 google_indexed 的收录状态无关。 */
  unindexed?: boolean;
  /** 此 URL 的全部 open 问题数，不随问题筛选条件改变。 */
  open_issue_counts: { high: number; mid: number; low: number };
  /** 同一 URL 中，first_seen 等于最近一次 SEO 抓取日期的 open 问题数。 */
  new_open_issue_count: number;
  /** 命中 rules/severity/status 的问题条数；未给问题条件时是该 URL 的全部问题数。 */
  matching_issue_count: number;
  /** 实际 open 目标；scope=filtered 时仅含当前筛选命中问题，page_all 或省略时保留该 URL 全部 open 问题。 */
  open_issue_targets: { url: SeoIssue["url"]; rule: SeoIssue["rule"] }[];
  /** 最近可证实的问题首次发现、自动修复或人工处理日期；旧记录无法确定时为 null。不是页面内容变化时间。 */
  last_issue_change_date: ISODate | null;
  /** 最近可证实的人工处理时间；旧记录缺失 handled_at 时为 null。 */
  last_issue_handled_at: ISODateTime | null;
}

export interface SeoPageTableSummary {
  /** 最后一次 SEO 抓取日期，取已有 SeoPage.last_crawled 的最大值。 */
  latest_crawl_date: ISODate | null;
  /** 以下均为全站去重页面数，不受当前查询筛选/分页影响。 */
  open_pages: number;
  new_pages: number;
  unindexed_pages: number;
  fixed_pages: number;
}

export interface SeoPageTableResult extends PageResult<SeoPageTableRow> {
  /** total 是当前筛选后的页面数；summary 是全站摘要。 */
  summary: SeoPageTableSummary;
}

/** Existing index records returned for one SEO page; absent information stays absent in `page`. */
export interface SeoPageBrief {
  page: SeoPage;
  issues: SeoIssue[];
  incoming_links: SeoLink[];
  outgoing_links: SeoLink[];
}

/** A page's stored SEO links and the indexed records for their endpoints; no recommendations are inferred. */
export interface SeoInternalLinkContext {
  page: SeoPage;
  incoming_links: { link: SeoLink; source_page: SeoPage | null }[];
  outgoing_links: { link: SeoLink; target_page: SeoPage | null }[];
}

// ---------- 内容 ----------

export interface ContentSummary {
  kpis: Kpi[];
  uncovered_core_keywords: string[];
}

export interface BlogFilters {
  issue?: "no_links" | "no_schema" | "links_oos";
}

export interface KeywordFilters {
  role?: Keyword["role"];
  status?: Keyword["status"];
}

export interface DraftRow {
  date: ISODate;
  slug: string;
  folder: string;
  files: string[];
  status: "brief" | "draft" | "published";
}

// ---------- EDM ----------

export interface SkuImageRow {
  sku: string;
  title: string;
  variant_title: string | null;
  stock_status: StockStatus;
  feed_image_url: string | null;
  manual_image_url: string | null;
  /** 商品页或 Store API 抓取的完整图集；旧项目可省略。 */
  gallery_urls?: string[];
  used: "feed" | "manual" | "none";
  /** 已保存的 EDM 首图来源偏好；缺失或 null 表示旧的自动选择逻辑。 */
  preferred_source?: EdmImageSource | null;
  /** 已配置且有效的折扣百分比；未配置、未选择或旧台账缺列时为空。 */
  discount_tier?: number | null;
}

export interface SkuImageFilters {
  view?: "in_stock" | "no_feed" | "no_manual" | "has_manual" | "none";
  parent_only?: boolean;
}

export interface EdmCommandInput {
  theme: string;
  count: number;
  promo_code?: string;
  /** Optional target SKUs selected or filtered in the EDM page. */
  skus?: string[];
}

/** Deterministic product-data filters for the EDM candidate pool; no AI ranking or external lookup is implied. */
export interface EdmCandidatesQuery {
  /** Exact normalized category match. */
  category?: string;
  /** Exact normalized tag match. */
  tag?: string;
  /** Defaults to in-stock rows; `any` also includes other stock states. */
  stock?: "in_stock" | "any";
  /** 默认按父商品/家族去重；仅明确变体定向活动时设为 false，家族映射沿用现有分组规则。 */
  parent_only?: boolean;
  /** Defaults to false; when true, rows marked `exclude_edm` are included with that flag visible. */
  include_excluded?: boolean;
  /** Maximum rows returned. `total` remains the count before this limit. */
  limit?: number;
}

/** A factual product row for local EDM planning; it is not an AI-generated recommendation. */
export interface EdmCandidate {
  sku: string;
  /** 已知的公开商品页链接；缺失或未知时为 null/省略。 */
  product_url?: string | null;
  title: string;
  category: string | null;
  tags: string[];
  stock_status: StockStatus;
  /** 最后有效库存核验时间；未知或过期状态不得据此伪装为有货。 */
  stock_checked_at?: string | null;
  price: number | null;
  /** 家族有效正价区间；无有效正价时为 null，异价邮件展示起价。 */
  price_min?: number | null;
  price_max?: number | null;
  /** 可追溯的真实代表 SKU，不将父占位零价作为售价。 */
  representative_sku?: string | null;
  compare_at_price: number | null;
  currency: string | null;
  image_url: string | null;
  image_source: "feed" | "manual" | "none";
  priority: number | null;
  last_featured: ISODate | null;
  exclude_edm: boolean;
  discount_tier: number | null;
  /** true 仅表示本地商品数据满足 EDM 准入；旧结果缺失此字段不表示可发送。 */
  edm_ready?: boolean;
  /** 待补全原因；无有效正价、库存未知或过期均须阻止进入可发送候选集。 */
  readiness_issues?: string[];
}

export interface EdmCandidatesData {
  /** Factual rows are returned in deterministic SKU order; they are not scored or ranked recommendations. */
  rows: EdmCandidate[];
  /** Number of rows matching the filters before `limit` is applied. */
  total: number;
}

/** Filters for the read-only report of products without an EDM-compatible image. */
export interface EdmMediaGapsQuery {
  /** Optional exact set of real SKU or configured parent-row keys. */
  skus?: string[];
  /** Defaults to in-stock rows; `any` also includes other stock states. */
  stock?: "in_stock" | "any";
  /** Uses configured SKU grouping; includes parent rows and ungrouped singles when true. */
  parent_only?: boolean;
  /** Maximum rows returned. `total` remains the count before this limit. */
  limit?: number;
}

export interface EdmMediaGap {
  sku: string;
  title: string;
  stock_status: StockStatus;
  /** `missing` means no indexed image source; `webp_only` means sources exist but none is EDM-compatible. */
  reason: "missing" | "webp_only";
  feed_image_url: string | null;
  manual_image_url: string | null;
}

export interface EdmMediaGapsData {
  rows: EdmMediaGap[];
  /** Number of gaps matching the filters before `limit` is applied. */
  total: number;
}

/** Product selection and campaign date to check against local indexed EDM data; this query never writes or sends. */
export interface EdmCampaignSafetyQuery {
  campaign_date: ISODate;
  /** Selected real feed SKU keys or configured parent-row keys; duplicate entries may be reported as findings. */
  skus: string[];
}

export type EdmCampaignSafetyFindingCode =
  | "duplicate_sku"
  | "sku_not_found"
  | "out_of_stock"
  | "excluded_from_edm"
  | "missing_image"
  | "webp_only"
  | "cooldown_active"
  | "discount_tier_invalid"
  | "currency_mismatch";

export interface EdmCampaignSafetyFinding {
  code: EdmCampaignSafetyFindingCode;
  severity: "blocker" | "warning";
  sku?: string;
  field?: string;
  message: string;
}

/** Local product-data preflight only; it does not inspect email HTML, consent, audience or ESP state. */
export interface EdmCampaignSafetyData {
  scope: "local_product_data";
  /** `clear` requires complete local inputs; incomplete inputs must be represented as `needs_review` plus partial metadata. */
  status: "clear" | "needs_review" | "blocked";
  checked_skus: string[];
  findings: EdmCampaignSafetyFinding[];
}

// ---------- README / 文件夹 / 分类 ----------

export interface ReadmeData {
  /** README.md 原始字节的 revision；只经 IPC 传递，不写入文档。 */
  revision?: string;
  user_blocks: { overview: string; focus: string; rules: string };
  auto_blocks: { id: string; title: string; updated_at: ISODateTime | null; schedule: string }[];
  /** User sections whose headings are absent from README.md. */
  missing_user_blocks?: (keyof ReadmeData["user_blocks"])[];
  /** @deprecated 2026-10-27 起软件不再管理工作区文件夹（docs/decisions/2026-10-27-data-index-focus.md），待 A/B/C 移除调用后删除。 */
  folder_map: FolderRow[];
}

export type ReadmeUserSectionKey = keyof ReadmeData["user_blocks"];

/** 保留完整 blocks 参数；仅更新 dirty_paths 指定区块，清空须显式列入 clear。 */
export interface ReadmeSaveOptions extends ConfigSaveOptions {
  dirty_paths?: ReadmeUserSectionKey[];
  clear?: ReadmeUserSectionKey[];
}

export interface FolderRow {
  name: string;
  description: string; // _about.md 第一段；空 = 待补充说明
  default: boolean;
  files: number;
  modified_at: ISODateTime | null;
}

export interface CategoriesConfig {
  mode: CategoryMode;
  url_pattern?: string;
  manual?: ManualCategory[];
}

export interface CategoryPreview {
  /** 保存并回读后的 site.json revision；只经 IPC 传递。 */
  revision?: string;
  categories: { slug: string; name: string; url: string; sku_count: number }[];
  uncategorized: number;
  multi_matched: number;
  candidates: { url: string; product_links: number; configured: boolean }[]; // 来自 sitemap 的候选分类页
}

// ---------- 运行 / 计划 / 执行设备 ----------

export interface ScheduleState {
  /** 与 config 同次读取的 site.json revision；只经 IPC 传递。 */
  revision?: string;
  config: ScheduleConfig;
  registered: boolean; // 已注册到系统计划任务
  next_runs: { job: string; at: ISODateTime | null }[];
}

export interface ScheduleVerificationDetail {
  job: SchedulableJob;
  state: string;
  message: string;
  expected?: string;
  actual?: string;
}

export interface ScheduleVerification {
  state: "ok" | "unregistered" | "path_mismatch" | "orphaned" | "error";
  /** 实际运行模式；缺失表示旧 bridge 未报告，不能据此认定已注册系统任务。 */
  mode?: "system_task" | "resident";
  /** 当前是否可请求修复，与 repaired（已执行修复）区分；缺失表示未报告。 */
  repairable?: boolean;
  message?: string;
  repaired?: boolean;
  details?: ScheduleVerificationDetail[];
  error_detail?: ErrorDetail;
}

export interface SystemTaskRow {
  taskName: string;
  /** null 表示任务未关联到当前登记项目。 */
  projectId: ProjectId | null;
  orphaned: boolean;
  job: SchedulableJob;
  systemState: "Ready" | "Running" | "Disabled";
  lastRunAt: ISODateTime | null;
  lastResult: string | null;
  nextRunAt: ISODateTime | null;
  triggerSummary: string;
  commandPath: string | null;
  /** null 表示孤立任务没有可供比较的项目配置。 */
  configMatches: boolean | null;
  differences: string[];
}

export interface ScheduleRuntimeStatus {
  mode: "system" | "resident";
  authorization_required: boolean;
}

export interface RunnerState {
  runner: RunnerInfo | null;
  this_device: { device_id: string; device_name: string };
  is_this_device: boolean;
}

// ---------- Skill ----------

export interface SkillInfo {
  name: string;
  version: string;
  description: string;
  has_update: boolean; // 项目中的版本落后于软件内置
  /** 内置分发已停止；已安装的副本由用户管理，不自动删除。 */
  retired?: boolean;
  reads: string[];
  writes: string[];
}

export interface SkillTargetStatus {
  target_id: string; // "project:kingsyard" | "claude-code" | …
  name: string;
  dir: string | null;
  status: "latest" | "outdated" | "not_installed" | "unknown_path";
  /** 本地版本高于内置版本；安装或同步时不覆盖。 */
  local_newer?: boolean;
}

export interface SkillRetiredCleanupSkipped {
  name: string;
  target_id: string;
  target_name: string;
  dir: string;
  reason: string;
}

export interface SkillRetiredCleanupResult {
  /** 本次跨已登记项目与平台目录实际移除的退役旧版目录数量。 */
  removed_count: number;
  /** 至少移除了 1 份旧副本的退役 Skill 名称列表。 */
  removed_skills: string[];
  /** 因云盘只读保护、非普通目录或权限限制跳过的目标项。 */
  skipped: SkillRetiredCleanupSkipped[];
}

export interface UpdateStatus {
  state: "idle" | "checking" | "available" | "downloading" | "ready" | "error" | "unsupported";
  current: string;
  latest?: string;
  percent?: number;
  notes?: string;
  error?: string;
  manual_url?: string;
}

// ---------- 主接口 ----------

// ---------- Agent 活动与增量变更（v0.10.0） ----------

/** bot 经 `siteindex agent log` 追加上报的单条活动记录，存放于 `logs/agent_activity.jsonl`。 */
export interface AgentActivityEntry {
  id: string;
  recorded_at: ISODateTime;
  agent: string;
  task: string;
  /** 项目内相对路径列表（正斜杠）；严禁越出项目根目录。 */
  outputs: string[];
}

export interface AppendAgentActivityInput {
  agent: string;
  task: string;
  outputs?: string[];
}

/** `siteindex changes --since <runId>` 汇总的跨表稳定排序变更清单（仅 CLI，P3）。 */
export interface ProjectChangesResult {
  since_run_id: string | null;
  latest_run_id: string | null;
  since_at: ISODateTime | null;
  latest_at: ISODateTime | null;
  new_skus: InventoryEvent[];
  removed_skus: InventoryEvent[];
  price_changes: InventoryEvent[];
  stock_changes: InventoryEvent[];
  new_seo_issues: SeoIssue[];
}

export interface SiteIndexApi {
  updates?: {
    check(): Promise<UpdateStatus>;
    download(): Promise<void>;
    install(): Promise<void>;
    onStatus(cb: (s: UpdateStatus) => void): Unsubscribe;
  };
  app: {
    version(): Promise<string>;
    platform(): Promise<"win32" | "darwin">;
  };
  /** Optional for legacy bridges. The host is disabled until explicitly started; stopping preserves project keys. */
  mcpHost?: {
    status(): Promise<McpHostStatus>;
    start(input: { address: string; port: number; protocol?: "http" | "https" }): Promise<McpHostStatus>;
    stop(): Promise<McpHostStatus>;
    createKey(input: { label: string; projectId: ProjectId; access?: "basic" | "operations" }): Promise<McpHostCreateKeyResult>;
    revokeKey(id: string): Promise<void>;
  };
  /** Project-scoped external MCP servers managed locally by Desktop; secrets never enter tracked site.json. */
  mcpServers?: {
    list(id: ProjectId): Promise<ProjectMcpServerSummary[]>;
    getJson(id: ProjectId, name: string): Promise<string>;
    upsertJson(id: ProjectId, rawJson: string, options?: { previousName?: string }): Promise<ProjectMcpServerSummary[]>;
    remove(id: ProjectId, name: string): Promise<ProjectMcpServerSummary[]>;
    test(id: ProjectId, name: string): Promise<ProjectMcpTestResult>;
  };
  settings: {
    get(): Promise<AppSettingsSnapshot>;
    set(patch: SettingsPatch, options?: ConfigSaveOptions): Promise<AppSettingsSnapshot>;
    detectBrowser(): Promise<BrowserStatus>;
    cliStatus(): Promise<CliStatus>;
    installCli(): Promise<CliStatus>;
    chooseDirectory(defaultPath?: string): Promise<string | null>;
    /** 在不暴露 Webhook 内容的前提下发送一条通知测试消息。 */
    sendTestNotification?(): Promise<void>;
    /** 在系统文件管理器中打开应用日志目录。 */
    openLogs?(): Promise<void>;
  };
  uiState?: {
    get(id: ProjectId): Promise<ProjectUiState>;
    set(id: ProjectId, patch: Partial<ProjectUiState>): Promise<ProjectUiState>;
  };
  /**
   * Project-scoped rule findings and user-maintained review state; optional for older bridges.
   * Re-evaluation preserves status and notes for stable dedupe keys. Only a complete trusted scan can
   * persist absence_confirmed_at; partial/failed scans must retain prior findings and never confirm absence.
   * A later match after confirmed absence moves a done item to pending_review and appends rule_reopened;
   * ignored remains until user change.
   */
  todos?: {
    /** Findings include rule_id and canonical subject identity; scan status prevents gaps looking resolved. */
    list(id: ProjectId): Promise<ProjectTodosResult>;
    /** Updates status/note or sets deferral; note=null clears the note and deferred_until=null explicitly cancels deferral. */
    update(id: ProjectId, input: UpdateTodoManualInput): Promise<TodoManualState>;
    /** Returns append-only manual, deferral, and evidence-backed review events for one stable dedupe key. */
    history(id: ProjectId, dedupeKey: string): Promise<TodoManualHistoryEntry[]>;
    /** Returns built-in and custom todo detection rules for the project. */
    listRules?(id: ProjectId): Promise<TodoRuleConfigItem[]>;
    /** Persists built-in rule toggles and user-defined custom rules for the project. */
    saveRules?(id: ProjectId, input: SaveTodoRulesInput): Promise<TodoRuleConfigItem[]>;
  };
  projects: {
    list(): Promise<ProjectSummary[]>;
    get(id: ProjectId): Promise<ProjectDetail>;
    detect(url: string): Promise<DetectResult>;
    inspectFeed(feedUrls: string[], opts: { sku_field: string; category_depth: number }): Promise<FeedInspectResult>;
    create(input: CreateProjectInput): Promise<{ id: ProjectId; runId: string }>;
    createWorkspaceOnly?(input: CreateWorkspaceOnlyInput): Promise<{ id: ProjectId }>;
    addExisting(path: string): Promise<ProjectSummary>;
    /** 仅取消本机登记，不删除项目目录中的任何文件。 */
    remove?(id: ProjectId): Promise<void>;
    updateConfig(id: ProjectId, patch: SiteConfigPatch, options?: ConfigSaveOptions): Promise<SiteConfig>;
    onChanged(cb: (id: ProjectId) => void): Unsubscribe;
  };
  /** v0.4.0 workspace API；可选以兼容尚未升级的旧 bridge 与 mock。 */
  workspace?: {
    check(targetDir: string): Promise<WorkspaceCheckResult>;
    create(input: WorkspaceCreateInput): Promise<WorkspaceCreateResult>;
    importCheck(id: ProjectId, opts?: { apply?: boolean }): Promise<WorkspaceImportCheckResult>;
    /**
     * 检查并可选只补缺项目目录及内置模板内容，包括项目根目录 `.siteindex-skills`；不会改写已有文件。
     * 按现有 manifest 解析板块。不能安全推断路径或遇到同名冲突时给出建议，不创建平行目录，也不创建用户数据或凭据。
     * issue.path 是项目相对路径；auto_fixable=true 表示可新增，false 表示需保留或存在冲突；message 含可读建议。
     * repaired 只列出本次实际新增的路径。该方法可选以兼容尚未升级的旧 bridge；旧 importCheck 语义不变。
     */
    updateDirectory?(id: ProjectId, opts?: { apply?: boolean }): Promise<WorkspaceImportCheckResult>;
  };
  overview: {
    get(id: ProjectId): Promise<OverviewData>;
  };
  inventory: {
    summary(id: ProjectId, days?: 14 | HistoryRange): Promise<InventorySummary>;
    listSkus(id: ProjectId, q: ListQuery<SkuStockFilters>): Promise<PageResult<SkuStockView>>;
    dailyReport(id: ProjectId, date: ISODate): Promise<string | null>; // Markdown
    exportCsv(id: ProjectId, q: ListQuery<SkuStockFilters>): Promise<string>; // 保存后的文件路径
    /** Returns daily or period-aggregated stock timeline for a SKU across 30/60/90/180/365 days or all history. */
    skuTimeline?(id: ProjectId, sku: string, range: InventoryTimelineRange): Promise<InventorySkuTimeline>;
  };
  /** 保持命名空间可选以兼容旧 bridge 与 mock。 */
  sku?: {
    previewGrouping(id: ProjectId, rule: SkuGroupingRule): Promise<SkuGroupingPreview>;
    /** 按给定配置预览父子关系，不写入项目。 */
    previewFamilies?(id: ProjectId, config: SkuGroupingConfig): Promise<SkuGroupingPreview>;
    suggestRule?: (
      id: ProjectId,
      examples: SkuRuleExample[],
      options?: SkuRuleSuggestionOptions,
    ) => Promise<SkuRuleSuggestionResult>;
  };
  products: {
    list(id: ProjectId, q: ListQuery<ProductFilters>): Promise<PageResult<ProductView>>;
    get(id: ProjectId, handle: string): Promise<ProductFull>;
    /** Read-only SKU brief from stored catalog and stock indexes; unavailable source data is described by metadata. */
    skuBrief?(id: ProjectId, sku: string): Promise<ScenarioQueryResult<ProductSkuBrief>>;
    /** Read-only inventory event history for the project, optionally filtered to one SKU; no events is an empty array. */
    changes?(id: ProjectId, sku?: string): Promise<ScenarioQueryResult<ProductChanges>>;
    /** Read-only parent/child relation for one real feed SKU; never creates parent stock. */
    groupFamily?(id: ProjectId, sku: string): Promise<ScenarioQueryResult<ProductGroupFamily>>;
    setTags(id: ProjectId, handle: string, tags: string[]): Promise<string[]>;
    listTags(id: ProjectId): Promise<TagStat[]>;
    createTag(id: ProjectId, tag: string): Promise<TagStat[]>;
    deleteTag(id: ProjectId, tag: string): Promise<TagStat[]>;
    exportCsv(id: ProjectId, q: ListQuery<ProductFilters>): Promise<string>;
  };
  seo: {
    summary(id: ProjectId): Promise<SeoSummary>;
    listIssues(id: ProjectId, q: ListQuery<SeoIssueFilters>): Promise<PageResult<SeoIssue>>;
    /** Read-only indexed page context; absent page records resolve with data=null and metadata describing the gap. */
    pageBrief?(id: ProjectId, url: string): Promise<ScenarioQueryResult<SeoPageBrief>>;
    /** Stored open issues only, optionally narrowed to an exact indexed URL; not a generated or ranked recommendation. */
    issueCandidates?(id: ProjectId, url?: string): Promise<ScenarioQueryResult<SeoIssue[]>>;
    /** Read-only stored inbound/outbound link edges and indexed endpoint pages for one exact URL. */
    internalLinkContext?(id: ProjectId, url: string): Promise<ScenarioQueryResult<SeoInternalLinkContext>>;
    /** 按 URL + 规则键批量更新问题状态；兼容旧 bridge，待 Core/IPC 接入后成为常用方法。 */
    setIssueStatus?(id: ProjectId, input: { targets: { url: string; rule: SeoIssue["rule"] }[]; status: SeoIssue["status"] }): Promise<{ updated: number }>;
    /** 整类规则忽略状态；落盘与下次 weekly 的状态继承由 Core 实现。 */
    setRuleIgnored?(id: ProjectId, rule: SeoIssue["rule"], ignored: boolean): Promise<{ updated: number }>;
    /** 返回 SEO 规则说明、严重级别、待处理数及忽略状态。 */
    getRuleSettings?(id: ProjectId): Promise<SeoRuleSetting[]>;
    listPages(id: ProjectId, q: ListQuery<SeoPageFilters>): Promise<PageResult<SeoPage>>;
    /**
     * 可选的 SEO 单表查询，旧 bridge 和旧 listPages/listIssues 不变。
     * summary=open/new/unindexed/fixed 分别选有 open 问题、有本次新增 open 问题、
     * google_indexed=false、有 fixed 问题的 URL；“本次”是最近一次 SEO 抓取日期，
     * 同一天多次抓取视为同一天。默认排序：open high 数降序 → 本次新增 open 数降序 → URL。
     * 先在全量页面上合并问题、筛选、搜索和排序，最后按 page/pageSize 分页；pageSize=0 不分页。
     * 旧 ?rule=…&status=…&severity=… 深链由 UI 映射为 filters.rules/status/severity；
     * 旧 view=issues|pages|links 均落在本页面表，q/page_type/indexed 继续恢复。
     */
    listPageRows?(id: ProjectId, q: SeoPageTableQuery): Promise<SeoPageTableResult>;
    listLinks(id: ProjectId, q: ListQuery): Promise<PageResult<SeoLink>>;
    orphanPages(id: ProjectId): Promise<string[]>;
    getPage(id: ProjectId, url: string): Promise<SeoPage | null>;
    googleSiteUrl(url: string): Promise<string>; // 返回 https://www.google.com/search?q=site:…
    checkIndex(id: ProjectId, urls?: string[]): Promise<{ runId: string }>; // 批量，后台 Job
    /** Returns append-only Google index check history for one URL (or recent project changes when url is omitted). */
    indexHistory?(id: ProjectId, url?: string): Promise<SeoIndexHistoryEntry[]>;
  };
  content: {
    summary(id: ProjectId): Promise<ContentSummary>;
    listBlog(id: ProjectId, q: ListQuery<BlogFilters>): Promise<PageResult<BlogPost>>;
    listKeywords(id: ProjectId, q: ListQuery<KeywordFilters>): Promise<PageResult<Keyword>>;
    listDrafts(id: ProjectId): Promise<DraftRow[]>;
  };
  edm: {
    summary(id: ProjectId): Promise<{ total: number; feed: number; manual: number; none: number }>;
    listImages(id: ProjectId, q: ListQuery<SkuImageFilters>): Promise<PageResult<SkuImageRow>>;
    /** Read-only deterministic candidate facts; metadata reports the indexed sources, collection time, gaps and anomalies. */
    candidates?(id: ProjectId, query: EdmCandidatesQuery): Promise<ScenarioQueryResult<EdmCandidatesData>>;
    /** Read-only report of missing or EDM-incompatible product images; no URLs are fetched by this contract. */
    mediaGaps?(id: ProjectId, query: EdmMediaGapsQuery): Promise<ScenarioQueryResult<EdmMediaGapsData>>;
    /** Read-only local product-data preflight; never schedules, sends, or claims to validate ESP/content safety. */
    campaignSafety?(id: ProjectId, query: EdmCampaignSafetyQuery): Promise<ScenarioQueryResult<EdmCampaignSafetyData>>;
    setManualImage(id: ProjectId, sku: string, url: string | null): Promise<SkuImageRow>;
    /** 只切换指定 SKU 的 EDM 首图来源，不覆盖另一来源的图片；旧 bridge 可不提供。 */
    setImageSource?(id: ProjectId, sku: string, source: EdmImageSource): Promise<SkuImageRow>;
    /** 按 canonical 导出行键（真实 SKU 或当前规则生成的父 SKU）设置折扣档位，不向父子行传播；仅接受 site.json.edm.discount_tiers 中的百分比，null 清除。旧 bridge 可不提供。 */
    setDiscountTier?(id: ProjectId, sku: string, discountTier: number | null): Promise<{ sku: string; discount_tier: number | null }>;
    buildCommand(id: ProjectId, input: EdmCommandInput): Promise<string>;
    /**
     * 将全项目清单交由 Desktop 原生另存对话框保存；不接收 SKU 子集或 renderer 提供的路径。旧 bridge 可不提供。
     * 新 bridge 只向 renderer 返回 file_name 与统计，不返回绝对路径、文件内容或项目路径；旧 bridge 的 path 字段仅为迁移兼容。
     * 取消选择或覆盖确认时 resolve 为 status="cancelled"，调用方不得显示成功提示。已确认保存才可返回 created/updated/unchanged；
     * 写入状态不确定时返回 EDM_EXPORT_OUTCOME_UNKNOWN，调用方不得将其视为未写入或盲目重试。
     */
    exportIndex?(id: ProjectId): Promise<EdmSkuIndexExportResult>;
  };
  /** WordPress 媒体准备以后台 Job 执行；旧 bridge 可不提供此命名空间。 */
  media?: {
    prepare(input: { project: ProjectId; skus: string[] }): Promise<{ runId: string }>;
  };
  /** GSC authorization and read-only synchronization; optional until Desktop/UI wiring is implemented. */
  gsc?: {
    status(): Promise<GscAuthorizationStatus>;
    connect(): Promise<GscAuthorizationStatus>;
    disconnect(): Promise<GscAuthorizationStatus>;
    /** Read the account's properties and the current project's explicit selection, with source/quality metadata. */
    listProperties(id: ProjectId): Promise<ScenarioQueryResult<GscPropertyListData>>;
    /** Select one property returned by listProperties; null clears the current project's selection. */
    selectProperty(id: ProjectId, siteUrl: string | null): Promise<GscPropertySelection>;
    /** Initial mode imports 90 available days; incremental mode continues from committed history. */
    sync(id: ProjectId, input: GscSyncInput): Promise<GscSyncResult>;
  };
  design: {
    get(id: ProjectId): Promise<{
      tokens: DesignTokens | null;
      screenshots: { name: string; path: string }[];
      /** 由 pathsFor(layout) 解析的项目根目录相对路径；只包含规范文件，不接受任意用户路径。 */
      artifact_paths?: {
        tokens: ProjectPaths["designTokens"];
        brand: ProjectPaths["designBrand"];
      };
    }>;
  };
  readme: {
    get(id: ProjectId): Promise<ReadmeData>;
    saveUserBlocks(id: ProjectId, blocks: ReadmeData["user_blocks"], options?: ReadmeSaveOptions): Promise<void>;
    refresh(id: ProjectId): Promise<{ runId: string }>;
  };
  categories: {
    /** revision 对应 site.json 原始字节，不属于持久化分类配置。 */
    get(id: ProjectId): Promise<CategoriesConfig & { revision?: string }>;
    preview(id: ProjectId, config: CategoriesConfig): Promise<CategoryPreview>;
    save(id: ProjectId, config: CategoriesConfig, options?: ConfigSaveOptions): Promise<CategoryPreview>; // 保存并重新归类
  };
  /** @deprecated 2026-10-27 起软件不再管理工作区文件夹（docs/decisions/2026-10-27-data-index-focus.md），待 A/B/C 移除调用后删除。 */
  folders: {
    list(id: ProjectId): Promise<FolderRow[]>;
    create(id: ProjectId, name: string, description: string): Promise<FolderRow[]>;
    describe(id: ProjectId, name: string, description: string): Promise<FolderRow[]>;
    remove(id: ProjectId, name: string): Promise<FolderRow[]>; // 仅自定义文件夹；移入回收站
    open(id: ProjectId, name?: string): Promise<void>;
  };
  files: {
    lastReport(id: ProjectId): Promise<ValidationReport | null>;
    validate(id: ProjectId, path?: string): Promise<ValidationReport>;
    repair(id: ProjectId, path: string, action: RepairAction): Promise<FileCheck>;
  };
  jobs: {
    run(req: Omit<JobRequest, "trigger">): Promise<{ runId: string }>;
    cancel(runId: string): Promise<void>;
    history(id: ProjectId, limit?: number): Promise<RunLog[]>;
    running(id: ProjectId): Promise<{ runId: string; job: string } | null>;
    onProgress(cb: (p: JobProgress) => void): Unsubscribe;
    onFinished(cb: (r: JobResult) => void): Unsubscribe;
  };
  agentActivity?: {
    list(id: ProjectId, limit?: number): Promise<AgentActivityEntry[]>;
    append?(id: ProjectId, input: AppendAgentActivityInput): Promise<AgentActivityEntry>;
  };
  /** ERP credentials and network access are owned by Desktop; Core receives source tables only during save. */
  erp?: {
    status(id: ProjectId): Promise<ErpStatus>;
    connect(id: ProjectId, input: ErpConnectInput): Promise<ErpStatus>;
    sync(id: ProjectId, confirmationBatch?: ErpConfirmedMappingBatch): Promise<ErpSnapshot>;
    snapshot(id: ProjectId): Promise<ErpSnapshot | null>;
  };
  schedule: {
    get(id: ProjectId): Promise<ScheduleState>;
    save(id: ProjectId, config: ScheduleConfig, options?: ConfigSaveOptions): Promise<ScheduleState>;
    verify?(id: ProjectId, opts?: { repair?: boolean }): Promise<ScheduleVerification>;
    listOrphans?(): Promise<{ taskName: string; path: string; reason: string }[]>;
    removeOrphan?(taskName: string | readonly string[]): Promise<void>;
    listSystemTasks?(): Promise<SystemTaskRow[]>;
    status?(): Promise<ScheduleRuntimeStatus>;
    reauthorize?(): Promise<ScheduleRuntimeStatus>;
  };
  runner: {
    get(id: ProjectId): Promise<RunnerState>;
    claim(id: ProjectId): Promise<RunnerState>;
  };
  skills: {
    list(): Promise<SkillInfo[]>;
    get(name: string): Promise<{ info: SkillInfo; body: string }>;
    targets(name: string): Promise<SkillTargetStatus[]>;
    install(name: string, targetId: string): Promise<SkillTargetStatus>;
    syncAllProjects(): Promise<void>;
    /** 仅按内置白名单安全移除各项目与平台目录中的已退役旧版 Skill 副本并修剪 manifest.json；旧 bridge 可不提供。 */
    cleanRetired?(): Promise<SkillRetiredCleanupResult>;
  };
  shell: {
    openPath(path: string): Promise<void>;
    openExternal(url: string): Promise<void>; // 仅 http/https
    copyText(text: string): Promise<void>;
  };
}

declare global {
  interface Window {
    siteindex: SiteIndexApi;
  }
}
