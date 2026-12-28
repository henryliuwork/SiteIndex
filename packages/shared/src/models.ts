/**
 * 数据模型：与 docs/DATA_SPEC.md、schemas/*.schema.json 一一对应。
 * 字段名保持 snake_case（与磁盘上的 JSON 完全一致），不要转换为 camelCase。
 * 修改需走契约流程（见 docs/WORKSTREAMS.md §4）。
 */
import type { EdmSkuIndexPath } from "./paths";

export type ISODate = string; // YYYY-MM-DD
export type ISODateTime = string; // ISO 8601 带时区
export type Url = string;

/** 面向项目概览的 GA4 本地快照指标；缺失值为 null，0 保持为 0。 */
export interface AgentGa4Metrics {
  sessions: number | null;
  active_users: number | null;
  key_events: number | null;
}

export interface AgentGa4Page extends AgentGa4Metrics {
  url: Url;
}

/** 已绑定 Agent 写入、SiteIndex 只读的单项目 GA4 快照。 */
export interface AgentGa4Snapshot {
  version: 1;
  source: "ga4";
  site_url: Url;
  from: ISODate;
  to: ISODate;
  updated_at: ISODateTime;
  totals: AgentGa4Metrics;
  pages: AgentGa4Page[];
}

/** 面向项目概览的 Search Console 本地快照指标；ctr 为 0–1。 */
export interface AgentGscMetrics {
  clicks: number | null;
  impressions: number | null;
  ctr: number | null;
  position: number | null;
}

export interface AgentGscPage extends AgentGscMetrics {
  url: Url;
}

/** 已绑定 Agent 写入、SiteIndex 只读的单项目 GSC 快照。 */
export interface AgentGscSnapshot {
  version: 1;
  source: "gsc";
  site_url: Url;
  from: ISODate;
  to: ISODate;
  updated_at: ISODateTime;
  totals: AgentGscMetrics;
  pages: AgentGscPage[];
}

export type HistoryRange = 30 | 60 | 90 | "all";
export type SkuGroupingRule =
  | { type: "suffix"; value: string }
  | { type: "separator"; value: string }
  | {
      type: "regex";
      value: string;
      /**
       * Defaults to derived, preserving legacy synthetic-parent and collision behavior.
       * In feed mode, capture group 1 must identify an active SKU in the feed;
       * without that real parent, matching children remain ungrouped.
       * In auto mode, a unique matching feed SKU is used as parent when present;
       * otherwise a virtual parent SKU is derived from capture group 1.
       */
      parent_source?: "derived" | "feed" | "auto";
      /** 可选不区分大小写；省略或 false 保持旧行为。 */
      case_insensitive?: boolean;
    };

export type SkuGroupingMode = "auto" | "rule" | "off";
export type SkuFamilyReason = "parent_sku" | "item_group" | "same_page" | "rule";
export type SkuFamilyBasis = SkuFamilyReason | "manual" | "title_prefix";
export type SkuUnmatchedReason = "single_product" | "no_rule_match" | "collision_skipped" | "grouping_off";
export type SkuUnmatchedKind = SkuUnmatchedReason | "page_discovered";

export interface SkuRuleExample {
  parent: string;
  child: string;
}

export interface SkuGroupingConfig {
  enabled: boolean;
  rule: SkuGroupingRule;
  mode?: SkuGroupingMode;
  /** 自动识别时是否对未归组的 SKU 应用补充规则。 */
  use_fallback_rule?: boolean;
  /** 启用商品标题前半段（结合 SKU 前缀或变体特征）共同识别变体家族。 */
  use_title_prefix?: boolean;
  /** 持久化的多组父子示例（既用于推导多分支命名规则，也作为显式子→父手动绑定生效）。 */
  examples?: SkuRuleExample[];
}

export const SCHEMA_VERSION = "1.1" as const;

// ---------- 配置 ----------

export type Platform = "magento" | "wordpress" | "woocommerce" | "shopify" | "other";
export type CategoryMode = "url_rule" | "feed" | "manual";
export type CategoryMatchType = "product_type_contains" | "sku_prefix" | "url_contains" | "skus";
export type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7; // 1 = 周一 … 7 = 周日

export interface ManualCategory {
  slug: string;
  name: string;
  url: string;
  match: { type: CategoryMatchType; value: string }[];
}

export interface WatchedCategory {
  name: string;
  slug?: string;
  url?: Url;
  manual?: boolean;
}

export interface JobSchedule {
  enabled: boolean;
  days?: Weekday[];
  day_of_month?: number;
  time: string; // "HH:mm"
}

export interface ScheduleConfig {
  daily: JobSchedule;
  validate: JobSchedule;
  weekly: JobSchedule;
  readme: JobSchedule;
  monthly: JobSchedule;
  options: {
    wake_to_run: boolean;
    run_if_missed: boolean;
    notify_on_failure: boolean;
    validate_after_sync: boolean;
  };
}

export interface WorkspaceFolder {
  name: string;
  default: boolean;
}

export type SiteKeyPageType = "about" | "contact" | "shipping" | "returns" | "warranty" | "faq" | "privacy" | "terms";

export interface SitePoliciesConfig {
  free_shipping_threshold?: string | null;
  shipping_summary?: string | null;
  return_summary?: string | null;
  warranty_summary?: string | null;
  support_email?: string | null;
  support_phone?: string | null;
  social_links?: Record<string, Url>;
  key_pages?: Partial<Record<SiteKeyPageType, Url>>;
}

export interface SitePolicyFact {
  value: string;
  source: "config" | "extracted";
  source_url?: Url | null;
}

export interface SiteTechProfile {
  platform: Platform;
  frontend?: string | null;
  key_pages: Partial<Record<SiteKeyPageType, Url>>;
  policies: {
    free_shipping_threshold?: SitePolicyFact | null;
    shipping_summary?: SitePolicyFact | null;
    return_summary?: SitePolicyFact | null;
    warranty_summary?: SitePolicyFact | null;
  };
  contact: {
    email?: SitePolicyFact | null;
    phone?: SitePolicyFact | null;
  };
  social_links: Record<string, Url>;
  trust_badges: string[];
  updated_at: ISODate;
}

export interface SiteConfig {
  schema_version: string;
  domain: string;
  base_url: Url;
  platform: Platform;
  currency: string;
  locale: string;
  timezone: string;
  markets?: string[];
  brand: { name: string; tagline?: string; voice?: string; audience?: string; usp?: string[] };
  policies?: SitePoliciesConfig;
  sitemaps: Url[];
  content?: {
    blog_sitemaps?: Url[];
    blog_url_patterns?: string[];
  };
  workspace?: {
    version: string;
    sections: string[];
    esp_presets: string[];
  };
  sku_grouping?: SkuGroupingConfig;
  crawl: {
    adapter: "gmc_feed";
    feed_url: Url | Url[];
    /** 无 Feed 时启用 Store API → Sitemap/HTML 回退采集；默认关闭。 */
    auto_collect_products?: boolean;
    /** 允许无价格询价商品入库；默认关闭，价格空值契约另行迁移。 */
    allow_unpriced_products?: boolean;
    sku_field?: string;
    category_depth?: number;
    missing_as?: "out_of_stock" | "removed";
    missing_removed_after_days?: number;
    max_removed_ratio?: number;
    stock_verify?: { enabled: boolean; graphql_url?: string; max_per_run?: number };
    stock_rules?: { in_stock: string[]; out_of_stock: string[]; preorder?: string[] };
    feed_generated_at?: string;
    blog_url_patterns?: string[];
    exclude_url_patterns?: string[];
    max_pages?: number;
    crawl_product_pages?: boolean;
    rate_limit_ms: number;
    user_agent?: string;
    overrides?: Record<string, Record<string, unknown>>;
  };
  categories: {
    mode: CategoryMode;
    url_pattern?: string;
    manual?: ManualCategory[];
    watched?: WatchedCategory[];
  };
  seo?: {
    core_keywords?: string[];
    competitors?: string[];
    brand_terms?: string[];
    title_range?: [number, number];
    description_range?: [number, number];
    thin_content_words?: number;
    max_url_length?: number;
    /** 省略 url 时，该规则适用于全部页面。 */
    ignore_rules?: { url?: string; rule: SeoRule }[];
  };
  edm?: {
    platform?: "mailchimp" | "wordpress" | "other";
    max_products?: number;
    cooldown_days?: number;
    utm?: { source?: string; medium?: string; campaign_template?: string };
    sender_name?: string;
    reply_to?: string;
    image_priority?: ("feed" | "manual")[];
    image_host?: { type: "wordpress" };
    /** Optional, unique integer percent values from 1 through 99. */
    discount_tiers?: number[];
  };
  /** @deprecated 2026-10-27 起软件不再管理工作区文件夹（docs/decisions/2026-10-27-data-index-focus.md），待 A/B/C 移除调用后删除。 */
  workspace_folders: WorkspaceFolder[];
  schedule: ScheduleConfig;
  integrations?: {
    linkflow?: { mcp_server?: string; create_tool?: string; project?: string };
    sales?: Record<string, unknown>;
    gsc?: Record<string, unknown>;
    mailchimp?: Record<string, unknown>;
  };
  readme?: { disabled_blocks?: ReadmeBlockId[] };
}

export interface RunnerInfo {
  device_id: string;
  device_name: string;
  claimed_at: ISODateTime;
}

export interface LockInfo extends Omit<RunnerInfo, "claimed_at"> {
  pid: number;
  job: JobName;
  started_at: ISODateTime;
  heartbeat: ISODateTime;
}

// ---------- 商品目录 ----------

export type CategorySource = "url_rule" | "feed" | "manual" | "none";

export interface SkuAttributes {
  color?: string | null;
  size?: string | null;
  material?: string | null;
  pattern?: string | null;
  gender?: string | null;
  age_group?: string | null;
  condition?: string | null;
  shipping_weight?: string | null;
}

export interface SkuRecord {
  sku: string;
  product_id: string;
  /** 入库来源；旧台账缺少此字段时保持兼容，Core 可将其视为现有 feed 记录。 */
  source?: "feed" | "page";
  parent_sku?: string | null;
  handle: string;
  title: string;
  variant_title: string | null;
  url: Url;
  category: string;
  categories?: string[];
  category_source: CategorySource;
  product_type_raw?: string | null;
  description?: string | null;
  highlights?: string[];
  attributes?: SkuAttributes;
  custom_labels?: (string | null)[];
  price: number;
  compare_at_price: number | null;
  currency: string;
  image_url: Url | null;
  additional_images?: Url[];
  gtin?: string | null;
  mpn?: string | null;
  brand?: string | null;
  status: "active" | "removed";
  removed_reason?: "feed_absent_404" | "feed_absent_aged" | "superseded_by_feed";
  first_seen: ISODate;
  last_seen: ISODate;
  updated_at: ISODate;
}

export interface ProductFaqItem {
  question: string;
  answer: string;
}

export interface ProductDetails {
  handle: string;
  short_description: string | null;
  highlights?: string[];
  specs?: Record<string, string>;
  faqs?: ProductFaqItem[];
  warranty_note?: string | null;
  rating: number | null;
  review_count: number | null;
  breadcrumbs: string[];
  gallery: Url[];
  related_handles: string[];
  badges: string[];
  shipping_note: string | null;
  last_crawled: ISODate;
}

export interface Category {
  slug: string;
  name: string;
  url: string;
  parent: string | null;
  source: CategorySource;
  title?: string | null;
  meta_description?: string | null;
  intro_excerpt?: string | null;
  price_min?: number | null;
  price_max?: number | null;
  top_handles?: string[];
  product_count?: number;
  sku_count?: number;
  in_stock_count?: number;
  intro_text_words?: number | null;
  last_seen: ISODate;
}

// ---------- 库存 ----------

export type StockStatus = "in_stock" | "out_of_stock" | "preorder" | "unknown";

export interface InventoryLatest {
  sku: string;
  stock_status: StockStatus;
  qty: number | null;
  since: ISODate;
  checked_at: ISODateTime;
}

export type InventoryEventType = "stock_change" | "price_change" | "new_sku" | "removed_sku" | "restored_sku" | "feed_anomaly";

export interface InventoryEvent {
  date: ISODate;
  sku: string;
  type: InventoryEventType;
  from: unknown;
  to: unknown;
  category: string;
  title: string;
}

export interface DailySummaryRow {
  date: ISODate;
  category: string; // "_all" = 全站
  total: number;
  in_stock: number;
  out_of_stock: number;
  preorder: number;
  unknown: number;
}

// ---------- SEO ----------

export type PageType = "home" | "collection" | "product" | "blog" | "page" | "other";

export type SeoRule =
  | "http_4xx"
  | "http_5xx"
  | "redirect_chain"
  | "noindex"
  | "canonical_other"
  | "canonical_missing"
  | "not_in_sitemap"
  | "title_missing"
  | "title_too_short"
  | "title_too_long"
  | "desc_missing"
  | "desc_too_short"
  | "desc_too_long"
  | "title_length"
  | "desc_length"
  | "title_duplicate"
  | "desc_duplicate"
  | "h1_missing"
  | "h1_multiple"
  | "schema_missing"
  | "schema_error"
  | "img_alt_missing"
  | "hreflang_invalid"
  | "url_too_long"
  | "thin_content"
  | "orphan";

export interface SeoPage {
  url: Url;
  page_type: PageType;
  status_code: number;
  final_url?: Url | null;
  redirect_chain?: Url[];
  response_ms?: number | null;
  title: string | null;
  title_length: number;
  meta_description: string | null;
  description_length: number;
  meta_keywords?: string | null;
  h1: string | null;
  h1_count: number;
  h2?: string[];
  canonical: Url | null;
  canonical_status: "self" | "other" | "missing";
  robots_meta: string | null;
  x_robots_tag: string | null;
  indexable: boolean;
  in_sitemap: boolean;
  google_indexed?: boolean | null;
  index_checked_at?: ISODate | null;
  hreflang?: { lang: string; url: Url }[];
  og?: { title?: string | null; description?: string | null; image?: Url | null };
  twitter_card?: string | null;
  schema_types: string[];
  schema_errors?: string[];
  word_count: number | null;
  images_total?: number;
  images_missing_alt?: number;
  links_internal_out?: number;
  links_external_out?: number;
  links_internal_in?: number;
  last_crawled: ISODate;
}

export type Severity = "high" | "mid" | "low";

export interface SeoIssue {
  url: Url;
  rule: SeoRule;
  severity: Severity;
  detail: string;
  status: "open" | "fixed" | "ignored";
  first_seen: ISODate;
  last_seen: ISODate;
  /** 最近一次人工状态变更时间；旧记录可以缺失，weekly 重建时应保留。 */
  handled_at?: ISODateTime | null;
  /** 今后 weekly 自动改变问题状态的业务日期；普通重抓不更新，旧记录可缺失。 */
  auto_status_changed_on?: ISODate;
}

export interface SeoRuleSetting {
  rule: SeoRule;
  name: string;
  description: string;
  severity: Severity;
  pending_count: number;
  ignored: boolean;
  ignored_urls: Url[];
}

export interface SeoLink {
  from: Url;
  to: Url;
  anchor: string;
  to_type: "product" | "collection" | "blog" | "page";
  nofollow?: boolean;
}

// ---------- 内容 ----------

export interface BlogPost {
  url: Url;
  slug: string;
  title: string;
  published_at: ISODate;
  updated_at: ISODate | null;
  category: string | null;
  author: string | null;
  tags: string[];
  meta_description: string | null;
  excerpt?: string | null;
  word_count: number | null;
  reading_minutes?: number | null;
  outline?: string[];
  /** 是否包含 Article/BlogPosting Schema；缺失表示尚未确认，不由 has_faq 推断。 */
  has_article_schema?: boolean;
  has_faq?: boolean;
  faq_questions?: string[];
  featured_image?: Url | null;
  primary_keyword?: string | null;
  links_internal: Url[];
  links_products: string[];
  links_in?: number;
  linked_out_of_stock?: string[];
  last_crawled: ISODate;
}

export interface Keyword {
  keyword: string;
  target_url: Url | null;
  role: "primary" | "secondary";
  intent: "informational" | "commercial" | "transactional" | "navigational";
  cluster: string;
  status: "planned" | "drafting" | "live";
  priority?: number | null;
  source?: string | null;
  note?: string | null;
  search_volume?: number | null; // 预留
  difficulty?: number | null; // 预留
  current_rank?: number | null; // 预留
  rank_checked_at?: ISODate | null; // 预留
  updated_at: ISODate;
}

// ---------- 台账 ----------

export interface SkuMedia {
  sku: string;
  image_role: "main" | "alt" | "lifestyle";
  image_url: Url;
  alt_text: string | null;
  source: "mailchimp" | "cdn" | "wordpress";
  width?: number | null;
  height?: number | null;
  updated_at: ISODate;
  media_id?: number | null;
  /** 原始图片内容指纹；重试遇到同一 SKU 和指纹时应复用仍可用的已上传媒体。 */
  source_hash?: string | null;
  /** EDM 首图来源的显式偏好；缺失或 null 表示沿用旧的自动选择逻辑。 */
  image_source_preference?: EdmImageSource | null;
}

export type EdmImageSource = "feed" | "manual";

/** V3 台账中仅记录父 SKU 来源偏好的行；不代表存在手动图片或可上传媒体。 */
export interface SkuMediaPreferenceRow {
  sku: string;
  image_role: "main";
  image_url: null;
  alt_text?: null;
  source: null;
  width?: null;
  height?: null;
  updated_at: ISODate;
  media_id?: null;
  source_hash?: null;
  image_source_preference: EdmImageSource;
}

/** sku_media.csv 的可读行类型；普通图片行继续使用原 SkuMedia 类型。 */
export type SkuMediaLedgerRow = SkuMedia | SkuMediaPreferenceRow;

export interface SkuTags {
  sku: string;
  tags: string | null; // 小写，";" 分隔
  priority: number | null;
  exclude_edm: 0 | 1 | null;
  email_blurb?: string | null;
  season?: string | null;
  note: string | null;
  updated_at: ISODate;
  /** 用户为该 EDM 清单行选择的折扣百分比；旧台账缺列时视为未选择。 */
  discount_tier?: number | null;
}

export interface EdmCampaign {
  campaign_id: string;
  date: ISODate;
  theme: string;
  status: "draft" | "scheduled" | "sent";
  subject?: string | null;
  preheader?: string | null;
  audience?: string | null;
  handles: string[];
  promo_code?: string | null;
  utm_campaign?: string | null;
  mailchimp_campaign_id?: string | null;
  send_date?: ISODate | null;
  recipients?: number | null; // 预留
  open_rate?: number | null; // 预留
  click_rate?: number | null; // 预留
  orders?: number | null; // 预留
  revenue?: number | null; // 预留
}

/** EDM SKU 清单另存结果。新 bridge 只返回安全文件名；path 仅供旧 bridge 兼容。 */
export interface EdmSkuIndexExportResult {
  status: "created" | "updated" | "unchanged" | "cancelled";
  /** 新 bridge 保存成功时的文件 basename，不含目录；旧 bridge 或取消时可省略。 */
  file_name?: string;
  /** @deprecated 旧 bridge 返回的固定项目相对路径；新 bridge 不返回此字段。 */
  path?: EdmSkuIndexPath;
  sku_count: number;
  missing_image_count: number;
}

export interface OutreachContact {
  domain: string;
  added_at: ISODate;
  status: "pushed" | "contacted" | "replied" | "partnered" | "rejected" | "invalid";
  linkflow_id?: string | null;
  topic?: string | null;
  note?: string | null;
  target_url?: Url | null;
  live_link?: Url | null;
}

export type LedgerName = "keywords" | "sku_media" | "sku_tags" | "edm_campaigns" | "outreach";

// ---------- 视图 ----------

export interface ProductView {
  handle: string;
  product_id: string;
  /** 商品来源：feed 表示进入 feed 同步；page 表示仅通过 sitemap/页面抓取发现 */
  source?: "feed" | "page";
  title: string;
  url: Url;
  category: string;
  categories: string[];
  price_min: number | null;
  price_max: number | null;
  compare_at_max: number | null;
  currency: string;
  on_sale: boolean;
  image_url: Url | null;
  image_source: "feed" | "manual" | "none";
  feed_image_url: Url | null;
  manual_image_url: Url | null;
  variant_count: number | null;
  skus: string[];
  in_stock_variants: number | null;
  row_kind?: "parent" | "child" | "single";
  parent_sku?: string | null;
  stock_status: StockStatus;
  stock_since: ISODate | null;
  tags: string[];
  priority: number | null;
  exclude_edm: 0 | 1;
  email_blurb?: string | null;
  last_featured: ISODate | null;
  days_since_featured: number | null;
  is_new?: boolean;
  restocked_at?: ISODate | null;
  price_dropped_at?: ISODate | null;
  short_description?: string | null;
  highlights?: string[];
  specs?: Record<string, string>;
  attributes_summary?: Record<string, string[]>;
  custom_labels?: string[];
  rating?: number | null;
  review_count?: number | null;
  seo_issue_count?: number;
  units_30d?: number | null; // 预留
  revenue_30d?: number | null; // 预留
  sales_rank?: number | null; // 预留
  first_seen: ISODate;
  status: "active" | "removed";
}

/** history_30d：30 个字符，最旧在左：i 有货 / o 缺货 / p 预售 / u 未知 / - 未上架 */
export type DayState = "i" | "o" | "p" | "u" | "-";

export interface SkuStockView {
  sku: string;
  title: string;
  variant_title: string | null;
  category: string;
  price: number;
  stock_status: StockStatus;
  since: ISODate;
  days_in_status: number;
  online_rate_7d: number | null;
  online_rate_30d: number | null;
  history_30d: string;
  changes_30d: number;
  last_change: string | null;
  last_change_at: ISODate | null;
  parent_sku?: string | null;
  price_history?: { date: ISODate; price: number }[];
  is_parent?: boolean;
  children_count?: number;
  in_stock_children_count?: number;
}

export type ProductVariantStock = Pick<
  SkuStockView,
  "sku" | "title" | "stock_status" | "since" | "days_in_status" | "price" | "history_30d" | "online_rate_30d"
>;

// ---------- 日志与校验 ----------

export type JobName = "daily" | "weekly" | "monthly" | "validate" | "readme" | "design" | "index-check" | "views" | "init" | "media";

export interface RunLogStep {
  key: string;
  status: "ok" | "failed" | "skipped";
  message?: string;
}

export type MediaBatchState = "complete" | "interrupted" | "outcome_unknown";

export interface MediaPrepareSkuResult {
  sku: string;
  /** recorded 表示 jpg/png 原图 URL 直接写入台账，没有上传；skipped_has_url 表示台账原本已有 URL。 */
  status: "uploaded" | "reused" | "recorded" | "skipped_has_url" | "failed";
  /** 脱敏后的原因；不得包含凭据、授权头、口令或原始认证响应。 */
  reason?: string;
  /** 只返回无 userinfo、无凭据参数的 HTTP(S) 图片地址；无法安全返回时省略。 */
  image_url?: Url;
}

export interface RunLog {
  run_id: string;
  job: JobName;
  trigger?: "schedule" | "manual" | "cli";
  device_name?: string;
  started_at: ISODateTime;
  finished_at: ISODateTime | null;
  status: "ok" | "partial" | "failed" | "skipped";
  /** 可选任务退出码；旧历史记录可省略。 */
  exit_code?: number;
  counts?: Record<string, number>;
  errors?: string[];
  steps?: RunLogStep[];
  /** 仅 media Job 使用；历史 RunLog 缺少这些字段时表示旧记录无法恢复逐 SKU 结果。 */
  media_requested_skus?: string[];
  media_batch_state?: MediaBatchState;
  /** 已确认的逐 SKU 结果，保持请求顺序；未知和未开始项分别列在下方字段。 */
  media_results?: MediaPrepareSkuResult[];
  media_unknown_skus?: string[];
  media_not_started_skus?: string[];
  media_error_code?: "WP_AUTH_FAILED" | "WP_FORBIDDEN";
}

export type FileKind = "sync" | "ledger" | "config" | "view" | "doc";
export type FileStatus = "ok" | "error" | "missing" | "conflict_copy";
export type ValidationRule =
  | "missing"
  | "parse"
  | "schema"
  | "header"
  | "pk_duplicate"
  | "sort"
  | "ref"
  | "conflict_copy"
  | "stale"
  | "readme_markers";
/** regenerate:{job}[.{step}] | autofix | restore_archive | delete_copy */
export type RepairAction = `regenerate:${string}` | "autofix" | "restore_archive" | "delete_copy";

export interface FileCheck {
  path: string; // 相对项目根目录，正斜杠
  kind: FileKind;
  status: FileStatus;
  rule?: ValidationRule | null;
  message?: string | null;
  line?: number | null;
  records?: number | null;
  size?: number | null;
  modified_at?: ISODateTime | null;
  repair?: RepairAction | null;
  /** 实际冲突副本路径，相对项目根目录、正斜杠；delete_copy 使用此路径。 */
  conflict_copy_path?: string | null;
  /** 实际隔离目录，相对项目根目录、正斜杠；不代表系统回收站。 */
  quarantine_path?: string | null;
}

export interface ValidationReport {
  checked_at: ISODateTime;
  trigger: "schedule" | "manual" | "after_sync" | "cli";
  summary: { total: number; ok: number; error: number; missing: number; conflict_copy: number };
  files: FileCheck[];
}

// ---------- 设计规范 ----------

export type DesignColorRole = "primary" | "secondary" | "text" | "text_muted" | "background" | "surface" | "border" | "sale" | "link";

/** v2 颜色角色；无法可靠识别的角色由角色映射设为 null。confidence 范围为 0 到 1。 */
export interface DesignColorRoleValue {
  value: string;
  source: string;
  confidence: number;
}

export type DesignColorRoles = Record<DesignColorRole, DesignColorRoleValue | null>;

/** v2 字号阶层名称；保留通用 string 键，以兼容已有 tokens.json 中的其他字号键。 */
export type DesignTypographyScaleKey = "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "body" | "small" | "caption";

export interface DesignTypographyScaleValue {
  size: string;
  weight: number;
  line_height: string;
  letter_spacing?: string;
}

export type DesignButtonVariant = "primary" | "secondary" | "outline";

export interface DesignButtonTokens {
  background: string | null;
  text_color: string | null;
  border: string | null;
  border_radius: string | null;
  padding: string | null;
  font_size: string | null;
  font_weight: number | null;
  hover_background?: string | null;
}

export type DesignButtons = Record<DesignButtonVariant, DesignButtonTokens | null>;

export interface DesignTokens {
  extracted_at: ISODateTime;
  source_pages: Url[];
  css_variables: Record<string, string>;
  color: {
    primary: string | null;
    secondary?: string | null;
    text: string | null;
    text_muted?: string | null;
    background: string | null;
    surface?: string | null;
    border?: string | null;
    sale?: string | null;
    palette: { value: string; count: number }[];
    /** v2 按用途提取颜色，未取得可信值时对应角色为 null。 */
    roles?: DesignColorRoles;
  };
  typography: {
    font_families: { heading?: string; body?: string; mono?: string };
    /** v2 使用 h1–h6、body、small、caption 键；旧的其他键继续兼容。 */
    scale: Record<string, DesignTypographyScaleValue>;
  };
  /** v2 写入按频率归一化后的最多 6 个值；旧文件仍按原数组读取。 */
  spacing: string[];
  /** v2 写入按频率归一化后的最多 6 个值；旧文件仍按原数组读取。 */
  radius: string[];
  /** v2 写入按频率归一化后的最多 6 个值；旧文件仍按原数组读取。 */
  shadow: string[];
  components: Record<string, Record<string, string | number>>;
  assets: { logo?: Url | null; favicon?: Url | null };
  email_safe?: { font_stack?: string; button_color?: string };
  /** v2 按钮规范；暂未识别的按钮变体为 null。 */
  buttons?: DesignButtons;
}
// ---------- README ----------

export type ReadmeBlockId = "index-summary" | "folder-map" | "task-routing" | "data-guide" | "design-summary" | "changelog";
