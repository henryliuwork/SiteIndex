import { access, cp, lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, unlink } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import {
  CSV_HEADERS,
  EXIT,
  INIT_STEPS,
  JOB_NAMES,
  PATHS,
  SITEINDEX_SKILLS_DIR,
  pathsFor,
  isSiteIndexError,
  type CreateProjectInput,
  type CreateWorkspaceOnlyInput,
  type AttentionItem,
  type BlogFilters,
  type BlogPost,
  type CategoriesConfig,
  type Category,
  type CategoryPreview,
  type ContentSummary,
  type ConfigSaveOptions,
  type DesignTokens,
  type DailySummaryRow,
  type DetectResult,
  type EdmCampaign,
  type EdmCampaignSafetyQuery,
  type EdmCandidatesQuery,
  type EdmCommandInput,
  type EdmMediaGapsQuery,
  type FeedInspectResult,
  type InventoryEvent,
  type InventoryLatest,
  type InventorySummary,
  type ISODate,
  type Keyword,
  type KeywordFilters,
  type Kpi,
  type JobRequest,
  type JobResult,
  type ListQuery,
  type ManualCategory,
  type OverviewData,
  type PageResult,
  type PathKey,
  type ProgressReporter,
  type ProductDetails,
  type ProductFilters,
  type ProductFull,
  type ProductVariantStock,
  type ProductView,
  type ProjectDetail,
  type ProjectId,
  type ProjectLayout,
  type ProjectTodo,
  type ProjectPaths,
  type ProjectSummary,
  type ProjectTodosResult,
  type ReadmeData,
  type RunLog,
  type RunnerState,
  type ScheduleState,
  type SeoIssueFilters,
  type SeoLink,
  type SeoIssue,
  type SeoPage,
  type SeoPageFilters,
  type SeoSummary,
  type SiteConfig,
  type SiteTechProfile,
  type SiteIndexApi,
  type SkuGroupingPreview,
  type SkuGroupingRule,
  type SkuRecord,
  type SkuImageFilters,
  type SkuImageRow,
  type SkuStockFilters,
  type SkuStockView,
  type StockStatus,
  type TagStat,
  type TodoManualHistoryEntry,
  type TodoManualState,
  type TodoRuleConfigItem,
  type TodoRuleFinding,
  type TodoRuleScanSummary,
  type TodoRuleSourceReference,
  type UpdateTodoManualInput,
  type RunnerInfo,
  type SiteIndexError,
  type ValidationReport,
} from "@siteindex/shared";
import { atomicWrite } from "../io/atomic-write";
import { parseCsv, readCsv, writeCsv, type CsvRow } from "../io/csv";
import { compareKeys } from "../io/compare";
import { parseJsonl, readJsonl, writeJsonl, type JsonRecord } from "../io/jsonl";
import { upsertLedger } from "../ledger";
import { pathsForProject, resolveProjectLayout } from "../io/project-layout";
import { assertProjectStorageLocal, inspectProjectStorageLocation } from "../io/project-storage";
import { emptySnapshotReason, FeedError, readFeeds, toSnapshot, type FeedSiteConfig, type FeedSnapshot } from "../crawl/gmc-feed";
import { collectWooStoreApi } from "../crawl/woo-store-api";
import { collectWooSitemapHtml } from "../crawl/woo-sitemap-html";
import { previewSkuGrouping, SkuGroupingRuleError } from "../inventory/sku-grouping";
import { previewSkuFamilies, resolveGroupingMode, resolveSkuFamilies, suggestSkuGroupingRule } from "../inventory/sku-families";
import { selectInventoryDates, type InventorySummaryRange } from "../inventory/history-range";
import {
  assertSiteNotRegistered,
  normalizeSiteDomain,
  withSiteCreateLock,
  type RegisteredProjectPath,
} from "../projects/create-guard";
import { hasPriceChangeWithin } from "../inventory/price-history";
import { parentStockRows } from "../inventory/parent-stock-view";
import { sanitizeProductImageUrl } from "../products/image-url";
import { productManagementSummary } from "../inventory/product-management-summary";
import { buildSkuInventoryTimeline } from "../inventory/sku-timeline";
import { collectShopifyProductsJson } from "../crawl/shopify-store-api";
import { groupProductRows, parentProductRow } from "../products/parent-view";
import { runDaily } from "../jobs/daily";
import { readDailyOutputTransactionOverlay, recoverDailyOutputTransaction } from "../jobs/daily-output-transaction";
import { buildViews } from "../views/build";
import { assertRunner, readRunner, withLock } from "../io/runner-lock";
import { cleanFolderName, createConfig, createProjectFiles } from "../projects/create";
import { checkWorkspaceTarget } from "../workspace/check";
import { createWorkspaceFiles } from "../workspace/create";
import { checkWorkspaceImport } from "../workspace/import-check";
import { updateWorkspaceDirectory } from "../workspace/update-directory";
import { detectSite } from "../projects/detect";
import { runWeekly } from "../jobs/weekly";
import { buildSeoIssueCounts, buildSeoRuleSettings } from "../seo/rules";
import { listSeoPageRows } from "../seo/page-table";
import { hasArticleSchema } from "../seo/article-schema";
import { readProductChanges, readProductGroupFamily, readProductSkuBrief } from "../products/scenario-queries";
import { readSeoInternalLinkContext, readSeoIssueCandidates, readSeoPageBrief } from "../seo/scenario-queries";
import { edmFamilies } from "../edm/families";
import { readEdmCampaignSafety, readEdmCandidates, readEdmMediaGaps } from "../edm/scenario-queries";
import { readTodoManualHistory, readTodoManualStates, reconcileTodoManualStates, updateTodoManualState } from "../todos/manual-store";
import { generateTodoRuleFindings, type TodoRuleEdmCandidate, type TodoRuleSnapshot } from "../todos/rule-generation";
import { runMonthly } from "../jobs/monthly";
import { describeOperationError, type CoreErrorLogEntry } from "./error-detail";
import { repairProjectFile, validateProjectFiles } from "../validate";
import { launchChromium, type BrowserLauncher } from "../browser/automation";
import { runDesign } from "../jobs/design";
import { runIndexCheck } from "../jobs/index-check";
import { runMediaJob, type WordPressCredential } from "../jobs/media";
import { configuredDiscountTiers, edmImageSourcePreference, latestLedgerRows, normalizeImagePublicUrl, renderEdmSkuIndex, resolveEdmImages, selectedTier } from "../edm/sku-index";
import {
  buildContextBriefMarkdown,
  buildReadmeAutoContent,
  parseReadmeAutoBlocks,
  README_AUTO_BLOCK_TITLES,
  replaceAutoBlocks,
  replaceReadmeAutoBlocks,
  scanWorkspaceAssets,
} from "../readme";
import { readTodoRules, saveTodoRules } from "../todos/rules-store";
import { appendAgentActivity, readAgentActivity } from "../agent-activity";
import { readAgentAnalyticsSnapshots } from "../analytics-snapshots";

export interface CoreServiceContext {
  resolveProject(id: ProjectId): string;
  deviceId: string;
  cacheDir: string;
  /** 可选应用日志入口；仅接收已脱敏的操作标识、错误码与堆栈。 */
  logError?: (entry: CoreErrorLogEntry) => void;
  /** Desktop supplies the current projects_root + extra_projects catalog for authoritative create checks. */
  listRegisteredProjects?: () => Promise<readonly RegisteredProjectPath[]>;
  deviceName?: string;
  templateDir?: string;
  /** Path to the caller-selected Chrome/Edge executable; core never discovers a system browser. */
  browserExecutablePath?: string | null;
  /** Injectable launcher for tests; production uses playwright-core Chromium. */
  browserLauncher?: BrowserLauncher;
  /** 本机凭据仅由 Desktop 主进程注入后台 Job；不得进入请求、日志或返回值。 */
  wordpressCredential?: WordPressCredential;
  /** Desktop worker 用 Core 最终执行 ID 发送 started，checkpoint、结果与事件保持同一标识。 */
  onJobStarted?: (runId: string, startedAt: string) => void;
  /** 测试专用：允许 127.0.0.1 假服务使用 HTTP；生产保持 HTTPS-only。 */
  testOnlyAllowLoopbackHttp?: boolean;
  /** 测试专用：替换媒体图片网络读取，覆盖响应大小和资源限制。 */
  testOnlyMediaFetch?: typeof fetch;
  /** 测试专用：给 AVIF WASM 线性内存设更低上限，验证解码器越界失败语义。 */
  testOnlyAvifMemoryLimitBytes?: number;
  /** 测试专用：在 daily 事务替换指定相对目标前暂停，验证真实进程中断恢复。 */
  testOnlyBeforeDailyTargetReplace?: (relativeTarget: string) => Promise<void>;
}

/**
 * Core Service 只暴露 WORKSTREAMS §2 分配给 core 的能力；桌面专属方法留给 C。
 * 共享方法签名取自 SiteIndexApi；Core 内部扩展能力在这里单独声明。
 */
export interface CoreService {
  projects: Pick<SiteIndexApi["projects"], "get" | "updateConfig" | "detect" | "inspectFeed" | "create"> & {
    createWorkspaceOnly: NonNullable<SiteIndexApi["projects"]["createWorkspaceOnly"]>;
  };
  workspace: Pick<NonNullable<SiteIndexApi["workspace"]>, "check" | "create" | "importCheck"> & {
    updateDirectory: NonNullable<NonNullable<SiteIndexApi["workspace"]>["updateDirectory"]>;
  };
  overview: SiteIndexApi["overview"];
  sku: Required<NonNullable<SiteIndexApi["sku"]>>;
  inventory: Pick<SiteIndexApi["inventory"], "summary" | "listSkus" | "dailyReport"> & {
    skuTimeline: NonNullable<SiteIndexApi["inventory"]["skuTimeline"]>;
  };
  products: Pick<SiteIndexApi["products"], "list" | "get" | "setTags" | "listTags" | "createTag" | "deleteTag"> & {
    skuBrief: NonNullable<SiteIndexApi["products"]["skuBrief"]>;
    changes: NonNullable<SiteIndexApi["products"]["changes"]>;
    groupFamily: NonNullable<SiteIndexApi["products"]["groupFamily"]>;
  };
  seo: Omit<SiteIndexApi["seo"], "checkIndex" | "setIssueStatus" | "setRuleIgnored" | "getRuleSettings" | "listPageRows"> & {
    setIssueStatus: NonNullable<SiteIndexApi["seo"]["setIssueStatus"]>;
    setRuleIgnored: NonNullable<SiteIndexApi["seo"]["setRuleIgnored"]>;
    getRuleSettings: NonNullable<SiteIndexApi["seo"]["getRuleSettings"]>;
    listPageRows: NonNullable<SiteIndexApi["seo"]["listPageRows"]>;
  };
  content: SiteIndexApi["content"];
  edm: Omit<SiteIndexApi["edm"], "setDiscountTier" | "setImageSource" | "candidates" | "mediaGaps" | "campaignSafety"> & {
    setDiscountTier: NonNullable<SiteIndexApi["edm"]["setDiscountTier"]>;
    setImageSource: NonNullable<SiteIndexApi["edm"]["setImageSource"]>;
    candidates: NonNullable<SiteIndexApi["edm"]["candidates"]>;
    mediaGaps: NonNullable<SiteIndexApi["edm"]["mediaGaps"]>;
    campaignSafety: NonNullable<SiteIndexApi["edm"]["campaignSafety"]>;
    renderIndex(id: ProjectId): Promise<{ content: string; sku_count: number; missing_image_count: number }>;
  };
  design: SiteIndexApi["design"];
  readme: SiteIndexApi["readme"];
  categories: SiteIndexApi["categories"];
  folders: Pick<SiteIndexApi["folders"], "list" | "create" | "describe">;
  files: SiteIndexApi["files"];
  schedule: SiteIndexApi["schedule"];
  runner: Pick<SiteIndexApi["runner"], "get">;
  todos: NonNullable<SiteIndexApi["todos"]>;
  agentActivity: {
    list: NonNullable<SiteIndexApi["agentActivity"]>["list"];
    append: NonNullable<NonNullable<SiteIndexApi["agentActivity"]>["append"]>;
  };
  runJob(req: JobRequest, report: ProgressReporter): Promise<JobResult>;
  invalidate(projectPath: string): void;
}

interface ProjectSnapshot {
  projectPath: string;
  config: SiteConfig;
  runner: RunnerInfo | null;
  skus: SkuRecord[];
  latest: InventoryLatest[];
  dailySummary: DailySummaryRow[];
  events: InventoryEvent[];
  historyEvents: InventoryEvent[];
  historyComplete: boolean;
  todayEventsComplete: boolean;
  products: ProductView[];
  skuStock: SkuStockView[];
  productDetails: ProductDetails[];
  seoPages: SeoPage[];
  seoIssues: SeoIssue[];
  seoLinks: SeoLink[];
  blogIndex: BlogPost[];
  keywords: Keyword[];
  skuMedia: CsvRow[];
  campaigns: EdmCampaign[];
  categories: Category[];
  runs: RunLog[];
  skuTags: CsvRow[];
  asOf: ISODate;
}

interface SnapshotCacheEntry {
  fingerprint: string;
  snapshot: Promise<ProjectSnapshot>;
}

type ProjectSummarySnapshot = Pick<ProjectSnapshot,
  "projectPath" | "config" | "runner" | "skus" | "latest" | "dailySummary" | "events" |
  "products" | "seoIssues" | "blogIndex" | "runs" | "asOf"
>;

interface ProjectSummaryCacheEntry {
  fingerprint: string;
  snapshot: Promise<ProjectSummarySnapshot>;
}

const SNAPSHOT_FILE_PATHS = [
  PATHS.site,
  PATHS.runner,
  PATHS.skus,
  PATHS.inventoryLatest,
  PATHS.dailySummary,
  PATHS.productsView,
  PATHS.skuStockView,
  PATHS.productDetails,
  PATHS.seoPages,
  PATHS.seoIssues,
  PATHS.seoLinks,
  PATHS.blogIndex,
  PATHS.keywords,
  PATHS.skuMedia,
  PATHS.edmCampaigns,
  PATHS.categories,
  PATHS.runs,
  PATHS.skuTags,
] as const;

const PROJECT_SUMMARY_FILE_PATHS = [
  PATHS.site,
  PATHS.runner,
  PATHS.skus,
  PATHS.inventoryLatest,
  PATHS.dailySummary,
  PATHS.productsView,
  PATHS.seoIssues,
  PATHS.blogIndex,
  PATHS.runs,
] as const;

const PRODUCT_FIELDS = [
  "handle", "product_id", "title", "url", "category", "categories", "price_min", "price_max",
  "compare_at_max", "currency", "on_sale", "image_url", "image_source", "feed_image_url",
  "manual_image_url", "variant_count", "skus", "in_stock_variants", "stock_status", "stock_since",
  "tags", "priority", "exclude_edm", "email_blurb", "last_featured", "days_since_featured",
  "short_description", "highlights", "specs", "attributes_summary", "custom_labels",
  "rating", "review_count", "first_seen", "status",
] as const;

const STOCK_STATUSES: readonly StockStatus[] = ["in_stock", "out_of_stock", "preorder", "unknown"];

function siteError(code: SiteIndexError["code"], message: string, detail?: string): SiteIndexError {
  return { code, message, ...(detail ? { detail } : {}) };
}

function codeUnitCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function localDate(timezone: string, now = new Date()): ISODate {
  const values = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: timezone || "UTC",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now).map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function monthFor(date: ISODate): string {
  return date.slice(0, 7);
}

function recentEventMonths(date: ISODate): string[] {
  const last = Date.parse(`${date}T00:00:00.000Z`);
  return [...new Set(Array.from({ length: 30 }, (_, offset) =>
    new Date(last - offset * 86_400_000).toISOString().slice(0, 7)))].sort(compareKeys);
}

function numberValue(value: string | null | undefined): number {
  if (value === null || value === undefined || value === "") return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as UnknownRecord
    : undefined;
}

function normalizedFeedValue(value: unknown): string | string[] | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  return undefined;
}

function feedValueHasUrl(value: string | string[]): boolean {
  return (Array.isArray(value) ? value : [value]).some((url) => url.trim() && url.trim().toLowerCase() !== "todo");
}

function configuredFeedValue(config: unknown): string | string[] | undefined {
  const root = asRecord(config);
  const crawl = asRecord(root?.crawl);
  const nestedFeed = asRecord(crawl?.feed);
  const candidates = [
    crawl?.feed_url,
    crawl?.feed_urls,
    crawl?.feed,
    nestedFeed?.feed_url,
    nestedFeed?.url,
    nestedFeed?.urls,
    root?.feed_url,
    root?.feed_urls,
  ].map(normalizedFeedValue).filter((value): value is string | string[] => value !== undefined);
  return candidates.find(feedValueHasUrl) ?? candidates[0];
}

function feedUrlsFromConfig(config: SiteConfig): string[] {
  const value = configuredFeedValue(config);
  return (Array.isArray(value) ? value : value === undefined ? [] : [value])
    .filter((url) => url.trim() && url.trim().toLowerCase() !== "todo");
}

interface ProductSourceSnapshot {
  rows: FeedSnapshot[];
  emptyReason: string;
  warnings: string[];
  filtered?: Record<string, number>;
  feedItems?: number;
}

async function productSourceSnapshot(config: SiteConfig, date: string): Promise<ProductSourceSnapshot | null> {
  const fallbackWarnings: string[] = [];
  if (feedUrlsFromConfig(config).length) {
    try {
      const items = await readFeeds(config as FeedSiteConfig);
      const snapshot = toSnapshot(items, config as FeedSiteConfig, date);
      return { rows: snapshot.rows, emptyReason: emptySnapshotReason(items, snapshot), warnings: [],
        filtered: snapshot.filtered, feedItems: items.length };
    } catch (error) {
      if (config.crawl.auto_collect_products !== true) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      fallbackWarnings.push(`Feed 地址抓取失败（${reason}），已自动回退站点商品采集`);
    }
  }
  if (!config.crawl.auto_collect_products) return null;
  const reasons: string[] = [...fallbackWarnings];
  const withFallbackWarnings = (result: ProductSourceSnapshot): ProductSourceSnapshot =>
    fallbackWarnings.length ? { ...result, warnings: [...fallbackWarnings, ...result.warnings] } : result;
  const tryShopify = async () => {
    try {
      const store = await collectShopifyProductsJson(config);
      if (store.rows.length) return withFallbackWarnings({ rows: store.rows, emptyReason: "", warnings: store.warnings, filtered: store.filtered });
      if (store.emptyReason) reasons.push(store.emptyReason);
    } catch (error) {
      reasons.push(error instanceof Error ? error.message : "Shopify /products.json 不可用。");
    }
    return null;
  };
  const tryWoo = async () => {
    try {
      const store = await collectWooStoreApi(config);
      if (store.rows.length) return withFallbackWarnings({ rows: store.rows, emptyReason: "", warnings: store.warnings, filtered: store.filtered });
      if (store.emptyReason) reasons.push(store.emptyReason);
    } catch (error) {
      reasons.push(error instanceof Error ? error.message : "WooCommerce Store API 不可用。");
    }
    return null;
  };

  if (config.platform === "shopify") {
    const shopify = await tryShopify();
    if (shopify) return shopify;
  } else if (config.platform === "woocommerce") {
    const woo = await tryWoo();
    if (woo) return woo;
  } else if (config.platform !== "magento") {
    const shopify = await tryShopify();
    if (shopify) return shopify;
    const woo = await tryWoo();
    if (woo) return woo;
  }

  const fallback = await collectWooSitemapHtml(config);
  return withFallbackWarnings({
    rows: fallback.rows,
    emptyReason: [...reasons, fallback.emptyReason].filter(Boolean).join("；"),
    warnings: fallback.warnings,
    filtered: fallback.filtered,
  });
}

function dailyResultCounts(source: ProductSourceSnapshot, daily: { status: string; counts: Record<string, number> }): Record<string, number> {
  const counts = { ...daily.counts };
  if (source.feedItems === undefined) return { ...counts, ...(source.filtered ?? {}) };
  counts.feed_items = source.feedItems;
  counts.written = daily.status === "failed" ? 0 : daily.counts.snapshot ?? 0;
  counts.new_sku = daily.counts.new_sku ?? 0;
  counts.dropped_no_id = source.filtered?.no_id ?? 0;
  counts.dropped_duplicate = source.filtered?.duplicate ?? 0;
  counts.dropped_missing_price_or_link = source.filtered?.missing_price_or_link ?? 0;
  return counts;
}

function normalizeSiteFeedConfig(config: SiteConfig): SiteConfig {
  const root = asRecord(config);
  const crawl = asRecord(root?.crawl);
  if (!root || !crawl) return config;

  const feedValue = configuredFeedValue(config);
  const normalizedCrawl = { ...crawl };
  delete normalizedCrawl.feed_urls;
  delete normalizedCrawl.feed;
  if (feedValue !== undefined) normalizedCrawl.feed_url = feedValue;

  const normalized: UnknownRecord = { ...root, crawl: normalizedCrawl };
  delete normalized.feed_url;
  delete normalized.feed_urls;
  return normalized as unknown as SiteConfig;
}

function parseDailySummary(rows: CsvRow[]): DailySummaryRow[] {
  return rows.flatMap((row) => {
    if (!row.date || !row.category) return [];
    return [{
      date: row.date,
      category: row.category,
      total: numberValue(row.total),
      in_stock: numberValue(row.in_stock),
      out_of_stock: numberValue(row.out_of_stock),
      preorder: numberValue(row.preorder),
      unknown: numberValue(row.unknown),
    }];
  });
}

function summaryAsOf(rows: readonly DailySummaryRow[], timezone: string): ISODate {
  return rows.map((row) => row.date).sort(codeUnitCompare).at(-1) ?? localDate(timezone);
}

function countTotals(rows: readonly DailySummaryRow[]): DailySummaryRow {
  return rows.reduce<DailySummaryRow>((total, row) => ({
    date: total.date,
    category: "_all",
    total: total.total + row.total,
    in_stock: total.in_stock + row.in_stock,
    out_of_stock: total.out_of_stock + row.out_of_stock,
    preorder: total.preorder + row.preorder,
    unknown: total.unknown + row.unknown,
  }), { date: rows[0]?.date ?? "", category: "_all", total: 0, in_stock: 0, out_of_stock: 0, preorder: 0, unknown: 0 });
}

function summaryTotals(rows: readonly DailySummaryRow[], date: ISODate): DailySummaryRow {
  const forDate = rows.filter((row) => row.date === date);
  return forDate.find((row) => row.category === "_all") ?? countTotals(forDate);
}

function parseEvents(rows: JsonRecord[]): InventoryEvent[] {
  return rows as unknown as InventoryEvent[];
}

type SnapshotReadOverlay = ReadonlyMap<string, Buffer | null>;

async function readJsonlAs<T>(projectPath: string, relativePath: string, paths?: ProjectPaths, overlay?: SnapshotReadOverlay): Promise<T[]> {
  const projectPaths = paths ?? await pathsForProject(projectPath);
  const absolute = absoluteProjectPath(projectPath, relativePath, projectPaths);
  const key = path.resolve(absolute);
  if (overlay?.has(key)) {
    const bytes = overlay.get(key);
    return bytes === null ? [] : parseJsonl(bytes?.toString("utf8") ?? "", absolute) as unknown as T[];
  }
  return await readJsonl(absolute) as unknown as T[];
}

async function readCsvForSnapshot(filePath: string, overlay?: SnapshotReadOverlay): Promise<CsvRow[]> {
  const key = path.resolve(filePath);
  if (overlay?.has(key)) {
    const bytes = overlay.get(key);
    return bytes === null ? [] : parseCsv(bytes?.toString("utf8") ?? "", filePath);
  }
  return readCsv(filePath);
}

async function readJsonAs<T>(projectPath: string, relativePath: string, fallback: T, paths?: ProjectPaths): Promise<T> {
  try {
    const projectPaths = paths ?? await pathsForProject(projectPath);
    return JSON.parse(await readFile(absoluteProjectPath(projectPath, relativePath, projectPaths), "utf8")) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw error;
  }
}

const PATH_KEYS: readonly PathKey[] = Object.keys(PATHS)
  .filter((key): key is PathKey => Object.hasOwn(PATHS, key))
  .sort((left, right) => PATHS[right].length - PATHS[left].length);

function absoluteProjectPath(projectPath: string, relativePath: string, paths: ProjectPaths): string {
  for (const key of PATH_KEYS) {
    const legacyPath = PATHS[key];
    if (relativePath === legacyPath) return path.join(projectPath, paths[key]);
    if (relativePath.startsWith(`${legacyPath}/`)) {
      return path.join(projectPath, paths[key], relativePath.slice(legacyPath.length + 1));
    }
  }
  return path.join(projectPath, relativePath);
}

async function projectFilePath(projectPath: string, relativePath: string): Promise<string> {
  return absoluteProjectPath(projectPath, relativePath, await pathsForProject(projectPath));
}

async function readSiteConfigSource(projectPath: string): Promise<{ config: SiteConfig; content: string }> {
  const configPath = await projectFilePath(projectPath, PATHS.site);
  let content: string;
  try {
    content = await readFile(configPath, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") throw siteError("PROJECT_NOT_FOUND", "找不到项目配置文件", configPath);
    throw siteError("PROJECT_UNREADABLE", "无法读取项目配置文件", String(error));
  }
  try {
    const parsed = JSON.parse(content) as Partial<SiteConfig>;
    const defaultSchedule: SiteConfig["schedule"] = {
      daily: { enabled: true, days: [1, 2, 3, 4, 5, 6, 7], time: "02:00" },
      validate: { enabled: true, days: [1, 2, 3, 4, 5, 6, 7], time: "02:30" },
      weekly: { enabled: true, days: [1], time: "03:00" },
      readme: { enabled: true, days: [7], time: "05:00" },
      monthly: { enabled: true, day_of_month: 1, time: "04:00" },
      options: { wake_to_run: true, run_if_missed: true, notify_on_failure: true, validate_after_sync: true },
    };
    const schedule = parsed.schedule;
    const config = {
      ...parsed,
      categories: parsed.categories ?? { mode: "feed" },
      workspace_folders: [], // 旧字段只为兼容 shared 类型；不读取其内容。
      schedule: {
        ...defaultSchedule,
        ...schedule,
        daily: { ...defaultSchedule.daily, ...schedule?.daily },
        validate: { ...defaultSchedule.validate, ...schedule?.validate },
        weekly: { ...defaultSchedule.weekly, ...schedule?.weekly },
        readme: { ...defaultSchedule.readme, ...schedule?.readme },
        monthly: { ...defaultSchedule.monthly, ...schedule?.monthly },
        options: { ...defaultSchedule.options, ...schedule?.options },
      },
    } as SiteConfig;
    return { config: normalizeSiteFeedConfig(config), content };
  } catch {
    throw siteError("CONFIG_INVALID", "项目配置文件不是有效 JSON", "项目配置 JSON 解析失败");
  }
}

async function readSiteConfig(projectPath: string): Promise<SiteConfig> {
  return (await readSiteConfigSource(projectPath)).config;
}

function serializeSiteConfig(config: SiteConfig): string {
  return `${JSON.stringify(config, (key, value) => key === "workspace_folders" ? undefined : value, 2)}\n`;
}

function configRevision(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

function configPathValue(record: UnknownRecord, keyPath: string): unknown {
  let value: unknown = record;
  for (const key of keyPath.split(".")) {
    if (!key || key === "__proto__" || key === "constructor" || key === "prototype") {
      throw siteError("CONFIG_INVALID", "配置字段路径无效。", keyPath);
    }
    const parent = asRecord(value);
    if (!parent || !Object.hasOwn(parent, key)) throw siteError("CONFIG_INVALID", "配置字段未随请求提交。", keyPath);
    value = parent[key];
  }
  if (value === undefined) throw siteError("CONFIG_INVALID", "配置字段未随请求提交。", keyPath);
  return value;
}

function mergeConfigFields(base: UnknownRecord, patch: UnknownRecord, options?: ConfigSaveOptions, prefix = ""): UnknownRecord {
  const next = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      throw siteError("CONFIG_INVALID", "配置字段名无效。", key);
    }
    if (!prefix && key === "workspace_folders") continue;
    const keyPath = prefix ? `${prefix}.${key}` : key;
    if (options?.dirty_paths && !options.dirty_paths.some((dirty) =>
      dirty === keyPath || dirty.startsWith(`${keyPath}.`) || keyPath.startsWith(`${dirty}.`))) continue;
    if (value === undefined) continue;
    const object = asRecord(value);
    if (object) {
      next[key] = mergeConfigFields(asRecord(base[key]) ?? {}, object, options, keyPath);
    } else {
      const previous = base[key];
      const clearsValue = value === "" || value === null || (Array.isArray(value) && value.length === 0);
      const hadValue = previous !== undefined && previous !== null && previous !== ""
        && (!Array.isArray(previous) || previous.length > 0);
      if (options && clearsValue && hadValue && !options.clear?.includes(keyPath)) {
        throw siteError("CONFIG_INVALID", "清空已有配置需要明确的清空操作。", keyPath);
      }
      next[key] = value;
    }
  }
  return next;
}

type SeoIgnoreRule = { url?: string; rule: SeoIssue["rule"] };

function normalizeSeoIgnoreRules(rules: readonly SeoIgnoreRule[]): SeoIgnoreRule[] {
  const unique = new Map<string, SeoIgnoreRule>();
  for (const entry of rules) {
    const url = entry.url || undefined;
    unique.set(`${entry.rule}\n${url ?? ""}`, url ? { url, rule: entry.rule } : { rule: entry.rule });
  }
  return [...unique.values()].sort((left, right) => compareKeys(left.rule, right.rule) || compareKeys(left.url ?? "", right.url ?? ""));
}

async function snapshotFingerprint(
  projectPath: string,
  basePaths: readonly string[] = SNAPSHOT_FILE_PATHS,
  ignoredAbsolutePaths?: ReadonlySet<string>,
): Promise<string> {
  const paths = await pathsForProject(projectPath);
  let eventFiles: string[];
  try {
    eventFiles = (await readdir(path.join(projectPath, paths.eventsDir)))
      .filter((name) => /^\d{4}-\d{2}\.jsonl$/.test(name))
      .map((name) => `${PATHS.eventsDir}/${name}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    eventFiles = [];
  }

  const filePaths = [...basePaths, ...eventFiles].sort(compareKeys);
  const entries = await Promise.all(filePaths.map(async (relativePath) => {
    const absolute = path.resolve(absoluteProjectPath(projectPath, relativePath, paths));
    if (ignoredAbsolutePaths?.has(absolute)) return `${relativePath}\u0000transaction-overlay`;
    try {
      const file = await stat(absolute);
      return `${relativePath}\u0000${file.dev}\u0000${file.ino}\u0000${file.size}\u0000${file.mtimeMs}\u0000${file.ctimeMs}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return `${relativePath}\u0000missing`;
      throw error;
    }
  }));
  return entries.join("\n");
}

async function loadSnapshot(projectPath: string, overlay?: SnapshotReadOverlay): Promise<ProjectSnapshot> {
  const config = await readSiteConfig(projectPath);
  const paths = await pathsForProject(projectPath);
  try {
    const [runner, skus, latest, dailyCsv, products, skuStock, productDetails, seoPages, seoIssues, seoLinks, blogIndex, keywords, skuMedia, campaigns, categories, runs, skuTags] = await Promise.all([
      readRunner(projectPath),
      readJsonlAs<SkuRecord>(projectPath, PATHS.skus, paths, overlay),
      readJsonlAs<InventoryLatest>(projectPath, PATHS.inventoryLatest, paths, overlay),
      readCsvForSnapshot(path.join(projectPath, paths.dailySummary), overlay),
      readJsonlAs<ProductView>(projectPath, PATHS.productsView, paths, overlay),
      readJsonlAs<SkuStockView>(projectPath, PATHS.skuStockView, paths, overlay),
      readJsonlAs<ProductDetails>(projectPath, PATHS.productDetails, paths, overlay),
      readJsonlAs<SeoPage>(projectPath, PATHS.seoPages, paths, overlay),
      readJsonlAs<SeoIssue>(projectPath, PATHS.seoIssues, paths, overlay),
      readJsonlAs<SeoLink>(projectPath, PATHS.seoLinks, paths, overlay),
      readJsonlAs<BlogPost>(projectPath, PATHS.blogIndex, paths, overlay),
      readJsonlAs<Keyword>(projectPath, PATHS.keywords, paths, overlay),
      readCsvForSnapshot(path.join(projectPath, paths.skuMedia), overlay),
      readJsonlAs<EdmCampaign>(projectPath, PATHS.edmCampaigns, paths, overlay),
      readJsonAs<Category[]>(projectPath, PATHS.categories, [], paths),
      readJsonlAs<RunLog>(projectPath, PATHS.runs, paths, overlay),
      readCsvForSnapshot(path.join(projectPath, paths.skuTags), overlay),
    ]);
    const dailySummary = parseDailySummary(dailyCsv);
    const asOf = summaryAsOf(dailySummary, config.timezone);
    const months = recentEventMonths(asOf);
    const monthAvailable = await Promise.all(months.map(async (month) => {
      const absolute = path.resolve(absoluteProjectPath(projectPath, `${PATHS.eventsDir}/${month}.jsonl`, paths));
      if (overlay?.has(absolute)) return overlay.get(absolute) !== null;
      try { await access(absolute); return true; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
        throw error;
      }
    }));
    const monthRows = await Promise.all(months.map((month) =>
      readJsonlAs<InventoryEvent>(projectPath, `${PATHS.eventsDir}/${month}.jsonl`, paths, overlay)));
    const events = monthRows[months.indexOf(monthFor(asOf))] ?? [];
    const historyEvents = monthRows.flat();
    return {
      projectPath,
      config,
      runner,
      skus,
      latest,
      dailySummary,
      events,
      historyEvents,
      historyComplete: monthAvailable.every(Boolean),
      todayEventsComplete: monthAvailable[months.indexOf(monthFor(asOf))] ?? false,
      products,
      skuStock,
      productDetails,
      seoPages,
      seoIssues,
      seoLinks,
      blogIndex,
      keywords,
      skuMedia,
      campaigns,
      categories,
      runs,
      skuTags,
      asOf,
    };
  } catch (error) {
    if (isSiteIndexError(error)) throw error;
    throw siteError("PROJECT_UNREADABLE", "无法读取项目数据文件", String(error));
  }
}

async function loadProjectSummarySnapshot(projectPath: string, overlay?: SnapshotReadOverlay): Promise<ProjectSummarySnapshot> {
  const config = await readSiteConfig(projectPath);
  const paths = await pathsForProject(projectPath);
  try {
    const [runner, skus, latest, dailyCsv, products, seoIssues, blogIndex, runs] = await Promise.all([
      readRunner(projectPath),
      readJsonlAs<SkuRecord>(projectPath, PATHS.skus, paths, overlay),
      readJsonlAs<InventoryLatest>(projectPath, PATHS.inventoryLatest, paths, overlay),
      readCsvForSnapshot(path.join(projectPath, paths.dailySummary), overlay),
      readJsonlAs<ProductView>(projectPath, PATHS.productsView, paths, overlay),
      readJsonlAs<SeoIssue>(projectPath, PATHS.seoIssues, paths, overlay),
      readJsonlAs<BlogPost>(projectPath, PATHS.blogIndex, paths, overlay),
      readJsonlAs<RunLog>(projectPath, PATHS.runs, paths, overlay),
    ]);
    const dailySummary = parseDailySummary(dailyCsv);
    const asOf = summaryAsOf(dailySummary, config.timezone);
    const events = parseEvents(await readJsonlAs<InventoryEvent>(projectPath, `${PATHS.eventsDir}/${monthFor(asOf)}.jsonl`, paths, overlay) as unknown as JsonRecord[]);
    return { projectPath, config, runner, skus, latest, dailySummary, events, products, seoIssues, blogIndex, runs, asOf };
  } catch (error) {
    if (isSiteIndexError(error)) throw error;
    throw siteError("PROJECT_UNREADABLE", "无法读取项目数据文件", String(error));
  }
}

function compareValue(left: unknown, right: unknown): number {
  if (left === right) return 0;
  if (left === null || left === undefined) return 1;
  if (right === null || right === undefined) return -1;
  if (typeof left === "number" && typeof right === "number") return left < right ? -1 : left > right ? 1 : 0;
  if (typeof left === "boolean" && typeof right === "boolean") return left === right ? 0 : left ? 1 : -1;
  return codeUnitCompare(String(left), String(right));
}

function searchable(value: unknown): string {
  if (Array.isArray(value)) return value.map(searchable).join(" ");
  if (value === null || value === undefined) return "";
  return String(value).toLowerCase();
}

function paginate<T extends object>(
  rows: readonly T[],
  query: ListQuery<unknown>,
  searchFields: (row: T) => readonly unknown[],
  defaultSortField: string,
  defaultKey: (row: T) => string,
): PageResult<T> {
  const needle = query.search?.trim().toLowerCase();
  const filtered = needle
    ? rows.filter((row) => searchFields(row).some((value) => searchable(value).includes(needle)))
    : [...rows];
  const requestedSort = query.sort;
  const hasSortField = requestedSort ? filtered.some((row) => Object.hasOwn(row, requestedSort.field)) : false;
  const field = requestedSort && hasSortField ? requestedSort.field : defaultSortField;
  const direction = requestedSort && hasSortField && requestedSort.dir === "desc" ? -1 : 1;
  const compareRows = (left: T, right: T) => {
    const a = (left as Record<string, unknown>)[field];
    const b = (right as Record<string, unknown>)[field];
    return compareValue(a, b) * direction || codeUnitCompare(defaultKey(left), defaultKey(right));
  };
  let alreadySorted = !requestedSort || !hasSortField;
  for (let index = 1; alreadySorted && index < filtered.length; index += 1) {
    if (compareRows(filtered[index - 1]!, filtered[index]!) > 0) alreadySorted = false;
  }
  const sorted = alreadySorted ? filtered : [...filtered].sort(compareRows);
  if (query.pageSize === 0) return { rows: sorted, total: sorted.length };
  const page = Math.max(1, Math.floor(query.page || 1));
  const pageSize = Math.max(1, Math.floor(query.pageSize || 20));
  const start = (page - 1) * pageSize;
  return { rows: sorted.slice(start, start + pageSize), total: sorted.length };
}

function tagsFor(row: ProductView): readonly string[] {
  return Array.isArray(row.tags) ? row.tags : [];
}

function todayCounts(events: readonly InventoryEvent[], date: ISODate): ProjectSummary["today"] {
  const result: ProjectSummary["today"] = { restock: 0, oos: 0, price: 0, new: 0, removed: 0 };
  for (const event of events) {
    if (event.date !== date) continue;
    if (event.type === "stock_change" && event.to === "in_stock") result.restock += 1;
    else if (event.type === "stock_change" && event.to === "out_of_stock") result.oos += 1;
    else if (event.type === "price_change") result.price += 1;
    else if (event.type === "new_sku" || event.type === "restored_sku") result.new += 1;
    else if (event.type === "removed_sku") result.removed += 1;
  }
  return result;
}

function projectSummary(
  snapshot: ProjectSummarySnapshot,
  id: ProjectId,
  deviceId: string,
  deviceName: string | undefined,
  storageLocation: Awaited<ReturnType<typeof inspectProjectStorageLocation>>,
): ProjectSummary {
  const activeSkus = snapshot.skus.filter((row) => row.status === "active");
  const activeProducts = snapshot.products.filter((row) => row.status === "active");
  const productCount = activeProducts.length || new Set(activeSkus.map((row) => row.handle)).size;
  const latestBySku = new Map(snapshot.latest.map((row) => [row.sku, row]));
  const onlineRate = activeSkus.length
    ? activeSkus.filter((row) => latestBySku.get(row.sku)?.stock_status === "in_stock").length / activeSkus.length
    : null;
  const syncJobs = new Set(["init", "daily", "weekly", "monthly", "index-check", "design"]);
  const latestRun = snapshot.runs.filter((run) => syncJobs.has(run.job))
    .sort((a, b) => codeUnitCompare(b.started_at, a.started_at))[0];
  const warnings = feedUrlsFromConfig(snapshot.config).length || snapshot.config.crawl.auto_collect_products
    ? [] : ["尚未填写 GMC feed"];
  if (storageLocation.status === "known-cloud") {
    warnings.push("此项目位于已知云同步目录，当前仅支持只读查看。请手动复制到本机目录后重新添加。");
  }
  const runner = snapshot.runner;
  return {
    id,
    name: snapshot.config.brand.name || path.basename(snapshot.projectPath),
    path: snapshot.projectPath,
    domain: snapshot.config.domain,
    platform: snapshot.config.platform,
    sync: {
      state: latestRun?.status === "skipped" ? "partial" : latestRun?.status ?? "never",
      at: latestRun?.finished_at ?? latestRun?.started_at ?? null,
      job: latestRun?.job ?? null,
    },
    sku_count: activeSkus.length,
    product_count: productCount,
    online_rate: onlineRate,
    blog_count: snapshot.blogIndex.length,
    today: todayCounts(snapshot.events, snapshot.asOf),
    attention: snapshot.seoIssues.filter((issue) => issue.status === "open").length,
    warnings,
    ...(storageLocation.status === "known-cloud" ? { storage_location: "known_cloud_sync" as const } : {}),
    runner_device: runner?.device_id === deviceId && deviceName ? deviceName : runner?.device_name ?? null,
    is_runner: runner?.device_id === deviceId,
  };
}

function inventoryEvents(snapshot: ProjectSnapshot): InventorySummary["today"] {
  const entries: InventorySummary["today"] = [];
  for (const event of snapshot.events) {
    if (event.date !== snapshot.asOf) continue;
    let type: InventorySummary["today"][number]["type"] | null = null;
    if (event.type === "stock_change" && event.to === "in_stock") type = "restock";
    else if (event.type === "stock_change" && event.to === "out_of_stock") type = "oos";
    else if (event.type === "price_change") type = "price";
    else if (event.type === "new_sku" || event.type === "restored_sku") type = "new";
    else if (event.type === "removed_sku") type = "removed";
    else if (event.type === "feed_anomaly") type = "feed_anomaly";
    if (type) entries.push({
      type,
      sku: event.sku,
      title: event.title,
      detail: event.type === "stock_change" || event.type === "price_change"
        ? `${String(event.from)} → ${String(event.to)}`
        : event.type === "feed_anomaly" ? "Feed 缺席，但页面仍显示有货。" : undefined,
    });
  }
  return entries.sort((a, b) => codeUnitCompare(a.sku, b.sku) || codeUnitCompare(a.type, b.type));
}

interface MergedCategoryRate {
  category: string;
  total: number;
  inStock: number;
  watched: boolean;
  manual: boolean;
  tokens: Set<string>;
}

interface CategoryRateCandidate {
  category: string;
  tokens: string[];
  priority: number;
  total: number;
  inStock: number;
  watched: boolean;
  manual: boolean;
}

function normalizedCategoryLabel(value: string): string {
  return value.normalize("NFKC").trim().toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
}

function normalizedCategoryUrl(value: string): string {
  const trimmed = value.normalize("NFKC").trim();
  if (!trimmed) return "";
  try {
    const url = new URL(trimmed);
    url.search = "";
    url.hash = "";
    url.pathname = url.pathname.toLowerCase().replace(/\/+$/, "") || "/";
    return url.toString();
  } catch {
    return trimmed.toLowerCase().replace(/[?#].*$/, "").replace(/\/+$/, "");
  }
}

function categoryIdentityTokens(identity: { name?: string; slug?: string; url?: string }): string[] {
  const tokens = new Set<string>();
  for (const value of [identity.name, identity.slug]) {
    if (typeof value !== "string") continue;
    const label = normalizedCategoryLabel(value);
    if (label) tokens.add(`label:${label}`);
  }
  if (typeof identity.url === "string" && identity.url.trim()) {
    const normalizedUrl = normalizedCategoryUrl(identity.url);
    if (normalizedUrl) tokens.add(`url:${normalizedUrl}`);
  }
  return [...tokens].sort(codeUnitCompare);
}

function categoryFallbackKey(identity: { name?: string; slug?: string; url?: string }): string {
  if (identity.slug?.trim()) return identity.slug.trim();
  if (identity.url?.trim()) {
    try {
      const part = new URL(identity.url).pathname.split("/").filter(Boolean).at(-1);
      if (part) return decodeURIComponent(part);
    } catch { /* 继续使用名称作为分类键。 */ }
  }
  return identity.name?.trim() ?? "";
}

function mergedCategoryRates(snapshot: ProjectSnapshot): MergedCategoryRate[] {
  const candidates: CategoryRateCandidate[] = [];
  const add = (
    identity: { name?: string; slug?: string; url?: string },
    options: Omit<CategoryRateCandidate, "category" | "tokens"> & { category?: string },
  ) => {
    const tokens = categoryIdentityTokens(identity);
    const category = options.category?.trim() || categoryFallbackKey(identity);
    if (!tokens.length || !category || category === "_all") return;
    candidates.push({ ...options, category, tokens });
  };

  for (const row of snapshot.dailySummary) {
    if (row.date !== snapshot.asOf || !row.category.trim() || row.category === "_all") continue;
    add({ slug: row.category }, {
      category: row.category,
      priority: 0,
      total: row.total,
      inStock: row.in_stock,
      watched: false,
      manual: false,
    });
  }
  for (const category of snapshot.categories) {
    add(category, {
      category: category.slug,
      priority: 1,
      total: 0,
      inStock: 0,
      watched: false,
      manual: category.source === "manual",
    });
  }
  if (snapshot.config.categories.mode === "manual") {
    for (const category of snapshot.config.categories.manual ?? []) {
      add(category, {
        category: category.slug,
        priority: 2,
        total: 0,
        inStock: 0,
        watched: false,
        manual: true,
      });
    }
  }
  for (const category of snapshot.config.categories.watched ?? []) {
    add(category, {
      priority: 3,
      total: 0,
      inStock: 0,
      watched: true,
      manual: category.manual === true,
    });
  }

  const parents = candidates.map((_, index) => index);
  const find = (index: number): number => {
    const parent = parents[index]!;
    if (parent === index) return index;
    parents[index] = find(parent);
    return parents[index]!;
  };
  const union = (left: number, right: number) => {
    const leftRoot = find(left);
    const rightRoot = find(right);
    if (leftRoot !== rightRoot) parents[Math.max(leftRoot, rightRoot)] = Math.min(leftRoot, rightRoot);
  };
  const tokenOwners = new Map<string, number>();
  candidates.forEach((candidate, index) => {
    for (const token of candidate.tokens) {
      const owner = tokenOwners.get(token);
      if (owner === undefined) tokenOwners.set(token, index);
      else union(owner, index);
    }
  });

  const groups = new Map<number, CategoryRateCandidate[]>();
  candidates.forEach((candidate, index) => {
    const root = find(index);
    const group = groups.get(root) ?? [];
    group.push(candidate);
    groups.set(root, group);
  });
  return [...groups.values()].map((group) => {
    const canonical = [...group].sort((left, right) => left.priority - right.priority || codeUnitCompare(left.category, right.category))[0]!;
    return {
      category: canonical.category,
      total: group.reduce((total, candidate) => total + candidate.total, 0),
      inStock: group.reduce((total, candidate) => total + candidate.inStock, 0),
      watched: group.some((candidate) => candidate.watched),
      manual: group.some((candidate) => candidate.manual),
      tokens: new Set(group.flatMap((candidate) => candidate.tokens).concat(categoryIdentityTokens({ slug: canonical.category }))),
    };
  }).sort((left, right) => codeUnitCompare(left.category, right.category));
}

function snapshotFamilies(snapshot: ProjectSnapshot, includeRemoved = false) {
  try {
    const config = snapshot.config.sku_grouping;
    const sourceSkus = includeRemoved
      ? snapshot.skus
        .filter((row) => row.status === "active" || (row.status === "removed" && row.removed_reason !== "superseded_by_feed"))
        .map((row) => row.status === "active" ? row : { ...row, status: "active" as const })
      : snapshot.skus;
    if (resolveGroupingMode(config) === "legacy_off" && snapshot.config.crawl.auto_collect_products) {
      // 早期自动采集项目可能只在库存视图中保存了显式关系。
      const stored = new Map(snapshot.skuStock.map((row) => [row.sku, row.parent_sku]));
      return resolveSkuFamilies(sourceSkus.map((row) => ({
        ...row, parent_sku: row.parent_sku ?? stored.get(row.sku),
      })), config);
    }
    return resolveSkuFamilies(sourceSkus, config);
  } catch (error) {
    if (error instanceof SkuGroupingRuleError) throw siteError(error.code, error.message, error.detail);
    throw error;
  }
}

function defaultProductStockRows(snapshot: ProjectSnapshot, parentOnly = true) {
  const families = snapshotFamilies(snapshot);
  // 旧版独立库存快照可能包含目录中没有的 SKU，保留其已存的规则结果。
  const catalog = families.mode === "rule" && !snapshot.config.sku_grouping?.mode
    ? new Set(snapshot.skus.map((row) => row.sku)) : null;
  const stock = snapshot.skuStock.map((row) => {
    if (catalog && !catalog.has(row.sku)) return row;
    const parent = families.parentByChild.get(row.sku);
    return parent === row.parent_sku ? row : { ...row, parent_sku: parent ?? null };
  });
  const grouped = parentOnly && stock.some((row) => row.parent_sku)
    ? parentStockRows(stock, snapshot.asOf, "explicit") : null;
  return { grouped, rows: grouped?.rows ?? stock, stock, families };
}

function productManagementForSnapshot(snapshot: ProjectSnapshot, rows: ReturnType<typeof defaultProductStockRows>) {
  return productManagementSummary({
    rows: rows.rows,
    childrenByParent: rows.grouped?.childrenByParent ?? new Map(),
    skus: snapshot.skus,
    latest: snapshot.latest,
    events: snapshot.historyEvents,
    asOf: snapshot.dailySummary.length ? snapshot.asOf : null,
    historyComplete: snapshot.historyComplete,
    todayEventsComplete: snapshot.todayEventsComplete,
  });
}

function inventorySummary(snapshot: ProjectSnapshot, range: InventorySummaryRange): InventorySummary {
  const dates = selectInventoryDates(snapshot.dailySummary, range);
  const categories = [...new Set(snapshot.dailySummary.map((row) => row.category).filter((category) => category !== "_all"))].sort(codeUnitCompare);
  const byCategoryDate = new Map(snapshot.dailySummary.map((row) => [`${row.category}\u0000${row.date}`, row]));
  const trend = categories.map((category) => {
    const rows = dates.map((date) => byCategoryDate.get(`${category}\u0000${date}`));
    return {
      category,
      rates: rows.map((row) => {
        return row && row.total > 0 ? row.in_stock / row.total : null;
      }),
      counts: rows.map((row) => row ? { in_stock: row.in_stock, total: row.total } : null),
    };
  });
  const totals = summaryTotals(snapshot.dailySummary, snapshot.asOf);
  const rate = totals.total ? totals.in_stock / totals.total : 0;
  const categoryRates = snapshot.config.categories.watched === undefined
    ? snapshot.dailySummary.filter((row) => row.date === snapshot.asOf && row.category !== "_all")
      .sort((a, b) => codeUnitCompare(a.category, b.category))
      .map((row) => ({ category: row.category, rate: row.total ? row.in_stock / row.total : 0, total: row.total }))
    : mergedCategoryRates(snapshot).map((row) => ({
      category: row.category,
      rate: row.total ? row.inStock / row.total : 0,
      total: row.total,
      watched: row.watched,
      manual: row.manual,
    }));
  const productRows = defaultProductStockRows(snapshot);
  return {
    as_of: snapshot.asOf,
    kpis: [
      { key: "total", label: "在售 SKU", value: String(totals.total) },
      { key: "in_stock", label: "有货 SKU", value: String(totals.in_stock), tone: "ok" },
      { key: "online_rate", label: "有货率", value: `${(rate * 100).toFixed(1)}%`, tone: rate > 0.8 ? "ok" : "warn" },
      { key: "out_of_stock", label: "缺货 SKU", value: String(totals.out_of_stock), tone: totals.out_of_stock ? "warn" : "ok" },
    ],
    trend: { dates, series: trend },
    category_rates: categoryRates,
    category_source: snapshot.config.categories?.mode ?? "feed",
    timezone: snapshot.config.timezone,
    uncategorized: snapshot.skus.filter((row) => row.status === "active" && row.category === "uncategorized").length,
    today: inventoryEvents(snapshot),
    product_management: productManagementForSnapshot(snapshot, productRows).summary,
  };
}

function filterProducts(
  rows: readonly ProductView[],
  filters: ProductFilters | undefined,
  skuSourceBySku?: ReadonlyMap<string, "feed" | "page">,
): ProductView[] {
  return rows.filter((row) => {
    if (filters?.family_role && (row.row_kind ?? "single") !== filters.family_role) return false;
    if (filters?.stock === "in" && row.stock_status !== "in_stock") return false;
    if (filters?.stock === "out" && row.stock_status !== "out_of_stock") return false;
    if (filters?.stock === "other" && (row.stock_status === "in_stock" || row.stock_status === "out_of_stock")) return false;
    if (filters?.tag && !tagsFor(row).includes(filters.tag.toLowerCase())) return false;
    if (filters?.category && row.category !== filters.category && !row.categories.includes(filters.category)) return false;
    if (filters?.source && skuSourceBySku) {
      const sources = row.skus.map((sku) => skuSourceBySku.get(sku) ?? "feed");
      const rowSource: "feed" | "page" = sources.length > 0 && sources.every((src) => src === "page") ? "page" : "feed";
      if (rowSource !== filters.source) return false;
    }
    return true;
  });
}

function blogMatchesIssue(row: BlogPost, issue: NonNullable<BlogFilters["issue"]>, pagesByUrl: ReadonlyMap<string, SeoPage>): boolean {
  if (issue === "no_links") return row.links_internal.length === 0 && row.links_products.length === 0;
  if (issue === "links_oos") return (row.linked_out_of_stock?.length ?? 0) > 0;
  const page = pagesByUrl.get(row.url);
  if (page) return !hasArticleSchema(page.schema_types);
  return row.has_article_schema === false;
}

function normalizedTags(tags: readonly string[]): string[] {
  return [...new Set(tags.flatMap((value) => value.split(";")).map((tag) => tag.trim().toLowerCase()).filter(Boolean))]
    .sort(codeUnitCompare);
}

function aggregateTags(skus: readonly SkuRecord[], tagRows: readonly CsvRow[], handle: string): Pick<ProductView, "tags" | "priority" | "exclude_edm"> {
  const active = skus.filter((sku) => sku.handle === handle && sku.status === "active");
  const selected = active.length ? active : skus.filter((sku) => sku.handle === handle);
  const rowBySku = new Map(tagRows.map((row) => [String(row.sku ?? ""), row]));
  const tags = new Set<string>();
  let priority: number | null = null;
  let excludeEdm: 0 | 1 = 0;
  for (const sku of selected) {
    const row = rowBySku.get(sku.sku);
    const values = typeof row?.tags === "string" ? row.tags.split(";") : [];
    for (const value of values) if (value.trim()) tags.add(value.trim().toLowerCase());
    const rawPriority = typeof row?.priority === "string" ? row.priority : "";
    if (rawPriority) {
      const parsed = Number.parseInt(rawPriority, 10);
      if (Number.isFinite(parsed)) priority = Math.max(priority ?? 0, parsed);
    }
    if (row?.exclude_edm === "1") excludeEdm = 1;
  }
  return { tags: [...tags].sort(codeUnitCompare), priority, exclude_edm: excludeEdm };
}

function applyProductManualImage(row: ProductView, mediaBySku: ReadonlyMap<string, CsvRow>, extraKeys: readonly string[] = []): ProductView {
  const keys = [...new Set([...extraKeys, row.product_id, ...row.skus].filter(Boolean))];
  const manualImage = keys.map((sku) => sanitizeProductImageUrl(mediaBySku.get(sku)?.image_url)).find((url): url is string => url !== null)
    ?? sanitizeProductImageUrl(row.manual_image_url);
  if (!manualImage) return row;
  const feedImage = sanitizeProductImageUrl(row.feed_image_url);
  const explicitPref = keys.map((sku) => edmImageSourcePreference(mediaBySku.get(sku))).find((pref): pref is "feed" | "manual" => pref !== null) ?? null;
  const useManual = explicitPref === "manual" || !feedImage;
  if (!useManual && row.manual_image_url === manualImage) return row;
  return { ...row, manual_image_url: manualImage, ...(useManual ? { image_url: manualImage, image_source: "manual" as const } : {}) };
}

function imageRowForSku(
  sku: SkuRecord,
  latestBySku: ReadonlyMap<string, InventoryLatest>,
  mediaBySku: ReadonlyMap<string, CsvRow>,
  details: readonly Pick<ProductDetails, "handle" | "gallery">[] = [],
): SkuImageRow {
  const images = resolveEdmImages([sku.sku], new Map([[sku.sku, sku]]), mediaBySku, details, latestBySku);
  return {
    sku: sku.sku,
    title: sku.title,
    variant_title: sku.variant_title,
    stock_status: latestBySku.get(sku.sku)?.stock_status ?? "unknown",
    feed_image_url: images.feed_image_url ?? images.feed_source_url,
    manual_image_url: images.manual_image_url ?? images.manual_source_url,
    used: images.image_source,
    preferred_source: images.preferred_source,
  };
}

function parentImageRow(
  parent: string,
  children: readonly string[],
  skuById: ReadonlyMap<string, SkuRecord>,
  latestBySku: ReadonlyMap<string, InventoryLatest>,
  mediaBySku: ReadonlyMap<string, CsvRow>,
  details: readonly Pick<ProductDetails, "handle" | "gallery">[] = [],
): SkuImageRow | null {
  const imageSkus = [parent, ...children];
  const representative = imageSkus.flatMap((sku) => {
    const record = skuById.get(sku);
    return record ? [record] : [];
  })[0];
  if (!representative) return null;
  const statuses = children.map((sku) => latestBySku.get(sku)?.stock_status ?? "unknown");
  const stockStatus: StockStatus = statuses.includes("in_stock") ? "in_stock"
    : statuses.length > 0 && statuses.every((status) => status === "out_of_stock") ? "out_of_stock"
      : statuses.includes("preorder") ? "preorder" : "unknown";
  const images = resolveEdmImages(imageSkus, skuById, mediaBySku, details, latestBySku);
  return {
    sku: parent,
    title: representative.title,
    variant_title: null,
    stock_status: stockStatus,
    feed_image_url: images.feed_image_url ?? images.feed_source_url,
    manual_image_url: images.manual_image_url ?? images.manual_source_url,
    used: images.image_source,
    preferred_source: images.preferred_source,
  };
}

function setError(error: unknown): SiteIndexError {
  if (isSiteIndexError(error)) return error;
  return siteError("WRITE_FAILED", "写入项目数据失败", String(error));
}

const TODO_FINDING_FIELDS = [
  "dedupe_key", "rule_id", "subject", "title", "detail", "severity", "sources", "first_seen_at", "last_seen_at",
] as const;

function isTodoRuleFinding(value: unknown): value is TodoRuleFinding {
  const finding = asRecord(value);
  const subject = asRecord(finding?.subject);
  const sources = finding?.sources;
  const isoDateTime = (date: unknown) => typeof date === "string" && Number.isFinite(Date.parse(date));
  return Boolean(finding && typeof finding.dedupe_key === "string" && finding.dedupe_key
    && typeof finding.rule_id === "string" && typeof finding.title === "string"
    && subject && typeof subject.kind === "string" && typeof subject.key === "string"
    && (subject.label === undefined || typeof subject.label === "string")
    && (finding.detail === undefined || typeof finding.detail === "string")
    && (finding.severity === undefined || finding.severity === "high" || finding.severity === "mid" || finding.severity === "low")
    && Array.isArray(sources) && sources.length > 0 && sources.every((source) => {
      const ref = asRecord(source);
      return Boolean(ref && typeof ref.path === "string" && Object.hasOwn(PATHS, ref.path)
        && typeof ref.record_key === "string" && ref.record_key && isoDateTime(ref.collected_at));
    })
    && isoDateTime(finding.first_seen_at) && isoDateTime(finding.last_seen_at));
}

async function readTodoFindings(projectPath: string): Promise<TodoRuleFinding[]> {
  const rows = await readJsonl(await projectFilePath(projectPath, PATHS.todos));
  return rows.map((row) => {
    if (!isTodoRuleFinding(row)) throw new Error("待办规则结果文件无效，未进行修改。");
    return row;
  });
}

async function writeTodoFindings(projectPath: string, findings: readonly TodoRuleFinding[]): Promise<void> {
  await writeJsonl(await projectFilePath(projectPath, PATHS.todos), findings as unknown as JsonRecord[], {
    primaryKey: ["dedupe_key"], fieldOrder: TODO_FINDING_FIELDS,
  });
}

const CUSTOM_TODO_PREFIX = "custom:";

function mergeTodoFindings(
  previous: readonly TodoRuleFinding[],
  current: readonly TodoRuleFinding[],
  scan: TodoRuleScanSummary,
  customRules: readonly TodoRuleConfigItem[],
  observedAt: string,
): TodoRuleFinding[] {
  const previousByKey = new Map(previous.map((finding) => [finding.dedupe_key, finding]));
  const merged = new Map(current.map((finding) => {
    const old = previousByKey.get(finding.dedupe_key);
    return [finding.dedupe_key, old ? { ...finding, first_seen_at: old.first_seen_at } : finding] as const;
  }));
  // 人工检查项以当前配置为准，扫描不完整时也不能从旧结果恢复已停用或删除的项。
  for (const rule of customRules) {
    if (rule.enabled === false) continue;
    const key = CUSTOM_TODO_PREFIX + rule.id;
    const old = previousByKey.get(key);
    const detail = rule.description ?? rule.condition;
    merged.set(key, {
      dedupe_key: key,
      rule_id: rule.id,
      subject: { kind: "manual_check", key: rule.id, label: rule.name },
      title: rule.name,
      ...(detail ? { detail } : {}),
      severity: rule.severity,
      sources: [{ path: "todoRules", record_key: rule.id, collected_at: old?.last_seen_at ?? observedAt }],
      first_seen_at: old?.first_seen_at ?? observedAt,
      last_seen_at: observedAt,
    });
  }
  if (scan.status !== "complete") {
    for (const finding of previous) {
      if (!finding.dedupe_key.startsWith(CUSTOM_TODO_PREFIX) && !merged.has(finding.dedupe_key)) {
        merged.set(finding.dedupe_key, finding);
      }
    }
  }
  return [...merged.values()].sort((left, right) => compareKeys(left.dedupe_key, right.dedupe_key));
}

function projectTodoItems(findings: readonly TodoRuleFinding[], states: readonly TodoManualState[]): ProjectTodo[] {
  const stateByKey = new Map(states.map((state) => [state.dedupe_key, state]));
  return findings.map((finding) => ({
    finding,
    state: stateByKey.get(finding.dedupe_key) ?? {
      dedupe_key: finding.dedupe_key, status: "open", note: null, updated_at: finding.first_seen_at,
    },
  }));
}

const STOCK_STATUS_VALUES: readonly StockStatus[] = ["in_stock", "out_of_stock", "preorder", "unknown"];
const INSPECTED_FEED_FIELDS = ["title", "link", "price", "availability", "image_link", "brand", "product_type", "item_group_id"] as const;

function feedBaseUrl(feedUrls: readonly string[]): string {
  for (const feedUrl of feedUrls) {
    try {
      const parsed = new URL(feedUrl);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") return parsed.origin;
    } catch { /* 本地 feed 没有站点 URL；使用不可路由的基准域名解析相对链接 */ }
  }
  return "https://siteindex.invalid";
}

async function inspectFeeds(feedUrls: string[], opts: { sku_field: string; category_depth: number }): Promise<FeedInspectResult> {
  try {
    const site: FeedSiteConfig = {
      base_url: feedBaseUrl(feedUrls),
      timezone: "UTC",
      crawl: { feed_url: feedUrls, sku_field: opts.sku_field || "id", category_depth: opts.category_depth },
    };
    const items = await readFeeds(site);
    const snapshot = toSnapshot(items, site, localDate("UTC"));
    if (!snapshot.rows.length) throw new FeedError("FEED_FETCH_FAILED", emptySnapshotReason(items, snapshot));
    const stock = Object.fromEntries(STOCK_STATUS_VALUES.map((status) => [status, snapshot.stats[status] ?? 0])) as Record<StockStatus, number>;
    const present = (value: unknown): boolean => value !== undefined && value !== null && String(value).trim() !== "";
    const field_coverage = [opts.sku_field || "id", ...INSPECTED_FEED_FIELDS]
      .filter((field, index, all) => all.indexOf(field) === index)
      .map((field) => ({ field, pct: items.length ? Math.round(items.filter((item) => present(item[field])).length * 1000 / items.length) / 10 : 0 }));
    const categories = new Map<string, number>();
    for (const row of snapshot.rows) categories.set(row.category, (categories.get(row.category) ?? 0) + 1);
    const samples = snapshot.rows.slice(0, 5).map((row) => ({
      sku: row.sku,
      title: row.title,
      variant_title: row.variant_title,
      category: row.category,
      price: row.price,
      stock_status: row.stock_status,
    }));
    return {
      items: items.length,
      usable_skus: snapshot.rows.length,
      products: new Set(snapshot.rows.map((row) => row.handle)).size,
      skipped: {
        duplicate: snapshot.filtered.duplicate,
        missing_price_or_link: snapshot.filtered.missing_price_or_link,
        no_id: snapshot.filtered.no_id,
      },
      stock,
      field_coverage,
      category_distribution: [...categories].sort(([left], [right]) => codeUnitCompare(left, right))
        .map(([slug, count]) => ({ slug, count })),
      samples,
    };
  } catch (error) {
    if (error instanceof FeedError) throw siteError(error.code, error.message);
    if (isSiteIndexError(error)) throw error;
    throw siteError("FEED_FETCH_FAILED", "读取或解析 feed 失败", error instanceof Error ? error.message : String(error));
  }
}

function zonedTimestamp(timezone: string, date = new Date()): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: timezone || "UTC",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZoneName: "longOffset",
  }).formatToParts(date).map(({ type, value }) => [type, value]));
  const offset = parts.timeZoneName === "GMT" ? "+00:00" : String(parts.timeZoneName ?? "GMT+00:00").replace(/^GMT/, "");
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${offset}`;
}

function jobFailure(req: JobRequest, runId: string, exitCode: number, summary: string, errors: string[]): JobResult {
  return { runId, job: req.job, status: "failed", exitCode, summary, errors };
}

function requestedMediaSkus(req: JobRequest): string[] {
  if (req.job !== "media" || !Array.isArray(req.skus)) return [];
  const seen = new Set<string>();
  const requested: string[] = [];
  for (const sku of req.skus) {
    if (typeof sku !== "string" || !sku.trim() || seen.has(sku)) continue;
    seen.add(sku);
    requested.push(sku);
  }
  return requested;
}

function mediaNotStartedFields(req: JobRequest) {
  const requested = requestedMediaSkus(req);
  return {
    media_requested_skus: requested,
    media_batch_state: "interrupted" as const,
    media_results: [],
    media_unknown_skus: [],
    media_not_started_skus: requested,
  };
}

function thrownExitCode(error: unknown): number {
  if (typeof error === "object" && error !== null && "exitCode" in error && typeof error.exitCode === "number") return error.exitCode;
  if (isSiteIndexError(error)) {
    if (error.code === "LOCKED") return EXIT.LOCKED;
    if (error.code === "NOT_RUNNER") return EXIT.NOT_RUNNER;
    if (error.code === "PROJECT_CLOUD_SYNC_UNSUPPORTED") return EXIT.VALIDATION_FAILED;
    if (error.code === "FEED_FETCH_FAILED" || error.code === "FEED_EMPTY") return EXIT.SOURCE_FAILED;
    if (error.code === "BROWSER_UNAVAILABLE") return EXIT.BROWSER_UNAVAILABLE;
    if (error.code === "CONFIG_INVALID" || error.code === "PATH_OUTSIDE_PROJECT") return EXIT.VALIDATION_FAILED;
  }
  return EXIT.VALIDATION_FAILED;
}

async function appendRunLog(projectPath: string, record: RunLog): Promise<void> {
  const filePath = await projectFilePath(projectPath, PATHS.runs);
  const rows = await readJsonl(filePath);
  const next = rows.filter((row) => row.run_id !== record.run_id);
  next.push(record as unknown as JsonRecord);
  await writeJsonl(filePath, next, "run_log");
}

function readmeSection(markdown: string, title: string): { start: number; end: number; body: string } | null {
  const heading = `## ${title}`;
  const lines = markdown.match(/[^\r\n]*(?:\r?\n|$)/g) ?? [];
  let offset = 0;
  let start = -1;
  for (const line of lines) {
    if (start >= 0 && (/^##\s+/.test(line) || /^<!-- siteindex:auto:start\b/.test(line))) {
      return { start, end: offset, body: markdown.slice(start, offset).trim() };
    }
    if (start < 0 && line.trim() === heading) start = offset + line.length;
    offset += line.length;
  }
  return start < 0 ? null : { start, end: markdown.length, body: markdown.slice(start).trim() };
}

const README_USER_SECTION_TITLES = {
  overview: ["项目概况"],
  focus: ["本月重点与注意事项", "当前重点"],
  rules: ["工作规则与偏好"],
} as const;

function findReadmeUserSection(
  markdown: string,
  key: keyof typeof README_USER_SECTION_TITLES,
): { title: string; section: { start: number; end: number; body: string } } | null {
  for (const title of README_USER_SECTION_TITLES[key]) {
    const section = readmeSection(markdown, title);
    if (section) return { title, section };
  }
  return null;
}

function readmeUserBlocks(markdown: string): ReadmeData["user_blocks"] {
  return {
    overview: findReadmeUserSection(markdown, "overview")?.section.body ?? "",
    focus: findReadmeUserSection(markdown, "focus")?.section.body ?? "",
    rules: findReadmeUserSection(markdown, "rules")?.section.body ?? "",
  };
}

function missingReadmeUserBlocks(markdown: string): NonNullable<ReadmeData["missing_user_blocks"]> {
  return (["overview", "focus", "rules"] as const).filter((key) => findReadmeUserSection(markdown, key) === null);
}

function replaceReadmeSection(markdown: string, title: string, content: string): string {
  const section = readmeSection(markdown, title);
  const body = content.trim();
  const eol = markdown.includes("\r\n") ? "\r\n" : "\n";
  if (!section) {
    const prefix = markdown.replace(/(?:\r?\n)*$/, "");
    return `${prefix ? `${prefix}${eol}${eol}` : ""}## ${title}${eol}${body}${eol}`;
  }
  if (section.body === body) return markdown;
  const suffix = markdown.slice(section.end);
  return `${markdown.slice(0, section.start)}${body}${eol}${suffix ? eol : ""}${suffix}`;
}

function categorySlug(value: string): string {
  return value.toLowerCase().replaceAll("&", " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "uncategorized";
}

function matchManualCategory(sku: SkuRecord, category: ManualCategory): boolean {
  return (category.match ?? []).some((rule) => {
    const value = rule.value.trim();
    if (!value) return false;
    if (rule.type === "product_type_contains") {
      const source = [sku.category, ...(sku.categories ?? [])].filter(Boolean).join(" ").toLowerCase();
      return source.includes(value.toLowerCase()) || source.includes(categorySlug(value));
    }
    if (rule.type === "sku_prefix") return sku.sku.toLowerCase().startsWith(value.toLowerCase());
    if (rule.type === "url_contains") return sku.url.toLowerCase().includes(value.toLowerCase());
    return rule.value.split(/[,;|]/).some((candidate) => candidate.trim() === sku.sku);
  });
}

interface UrlRuleMatch {
  slug: string;
  url: string;
}

function urlRuleMatches(value: string, patterns: string): UrlRuleMatch[] {
  let url: URL;
  try { url = new URL(value); } catch { return []; }
  const matches = new Map<string, UrlRuleMatch>();
  for (const pattern of patterns.split(",").map((item) => item.trim()).filter(Boolean)) {
    const escaped = pattern.split("{slug}").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("([^/]+)");
    const match = new RegExp(`^${escaped}(?:/|$)`, "i").exec(url.pathname);
    if (!match?.[1]) continue;
    let valueSlug = match[1];
    try { valueSlug = decodeURIComponent(valueSlug); } catch { /* malformed escape stays encoded, as in daily sync */ }
    const slug = categorySlug(valueSlug);
    const categoryPath = match[0].replace(/\/$/, "");
    if (!matches.has(slug)) matches.set(slug, { slug, url: `${url.origin}${categoryPath}` });
  }
  return [...matches.values()];
}

function normalizeCategoryUrl(value: string): string {
  try {
    const url = new URL(value);
    return `${url.origin}${url.pathname.replace(/\/$/, "") || "/"}`;
  } catch { return ""; }
}

function validateCategoriesConfig(config: CategoriesConfig): void {
  if (!config || !["url_rule", "feed", "manual"].includes(config.mode)) {
    throw siteError("CONFIG_INVALID", "分类模式无效。", String((config as { mode?: unknown } | null)?.mode));
  }
  if (config.url_pattern !== undefined && typeof config.url_pattern !== "string") {
    throw siteError("CONFIG_INVALID", "分类 URL 规则必须是文本。");
  }
  if (config.manual !== undefined && !Array.isArray(config.manual)) {
    throw siteError("CONFIG_INVALID", "手动分类必须是数组。");
  }
}

function categoryPreview(snapshot: ProjectSnapshot, config: CategoriesConfig): CategoryPreview {
  validateCategoriesConfig(config);
  const activeSkus = snapshot.skus.filter((sku) => sku.status === "active");
  const counts = new Map<string, { name: string; url: string; sku_count: number }>();
  const addCategory = (value: { slug: string; name: string; url: string }, increment = false, preferName = false) => {
    const current = counts.get(value.slug);
    if (!current) {
      counts.set(value.slug, { ...value, sku_count: increment ? 1 : 0 });
      return;
    }
    if (preferName && value.name) current.name = value.name;
    if (!current.url && value.url) current.url = value.url;
    if (increment) current.sku_count += 1;
  };
  let uncategorized = 0;
  let multiMatched = 0;

  if (config.mode === "manual") {
    for (const category of config.manual ?? []) {
      addCategory({ slug: category.slug, name: category.name, url: category.url });
    }
  }

  for (const sku of activeSkus) {
    let matches: { slug: string; name: string; url: string }[] = [];
    if (config.mode === "feed") {
      const slugs = [...new Set(sku.categories?.length ? sku.categories : [sku.category || "uncategorized"])]
        .filter((slug) => slug && slug !== "uncategorized");
      matches = slugs.map((slug) => ({ slug, name: slug, url: "" }));
    } else if (config.mode === "manual") {
      const matchingCategories = (config.manual ?? []).filter((category) => matchManualCategory(sku, category));
      if (matchingCategories.length > 1) multiMatched += 1;
      matches = matchingCategories.slice(0, 1).map((category) => ({ slug: category.slug, name: category.name, url: category.url }));
    } else {
      const results = urlRuleMatches(sku.url, config.url_pattern ?? "");
      if (results.length > 1) multiMatched += 1;
      matches = results.slice(0, 1).map((result) => ({ ...result, name: result.slug }));
    }
    if (config.mode === "feed" && matches.length > 1) multiMatched += 1;
    if (!matches.length) {
      uncategorized += 1;
      continue;
    }
    for (const match of matches) addCategory(match, true);
  }

  const feedSlugs = new Set(activeSkus.flatMap((sku) => sku.categories?.length ? sku.categories : [sku.category])
    .filter((slug): slug is string => !!slug && slug !== "uncategorized"));
  const productLinks = new Map<string, number>();
  for (const link of snapshot.seoLinks) {
    if (link.to_type === "product") productLinks.set(link.from, (productLinks.get(link.from) ?? 0) + 1);
  }
  const candidates = snapshot.seoPages.filter((page) => page.page_type === "collection").map((page) => {
    const ruleMatches = config.mode === "url_rule" ? urlRuleMatches(page.url, config.url_pattern ?? "") : [];
    const pathParts = new URL(page.url).pathname.split("/").filter(Boolean);
    const pageSlug = categorySlug(pathParts.at(-1)?.replace(/\.(html?|php)$/i, "") ?? "");
    const feedCategory = config.mode === "feed" && feedSlugs.has(pageSlug);
    const manualCategory = config.mode === "manual" ? (config.manual ?? []).find((category) => normalizeCategoryUrl(category.url) === normalizeCategoryUrl(page.url)) : undefined;
    if (ruleMatches.length) {
      const rule = ruleMatches[0]!;
      addCategory({ slug: rule.slug, name: page.h1 || page.title || rule.slug, url: page.url }, false, true);
    } else if (feedCategory) {
      const current = counts.get(pageSlug);
      if (current) addCategory({ slug: pageSlug, name: page.h1 || page.title || current.name, url: page.url }, false, true);
    }
    return {
      url: page.url,
      product_links: productLinks.get(page.url) ?? 0,
      configured: config.mode === "url_rule" ? ruleMatches.length > 0 : config.mode === "feed" ? feedCategory : !!manualCategory,
    };
  }).sort((a, b) => codeUnitCompare(a.url, b.url));
  return {
    categories: [...counts].sort(([a], [b]) => codeUnitCompare(a, b)).map(([slug, row]) => ({ slug, ...row })),
    uncategorized,
    multi_matched: multiMatched,
    candidates,
  };
}

function applyCategoryConfig(skus: SkuRecord[], config: CategoriesConfig): SkuRecord[] {
  validateCategoriesConfig(config);
  return skus.map((sku) => {
    if (config.mode === "feed") {
      const categories = [...new Set(sku.categories?.length ? sku.categories : [sku.category || "uncategorized"])];
      return { ...sku, categories, category: categories[0] ?? "uncategorized", category_source: "feed" };
    }
    if (config.mode === "manual") {
      const match = (config.manual ?? []).find((category) => matchManualCategory(sku, category));
      return { ...sku, categories: match ? [match.slug] : ["uncategorized"], category: match?.slug ?? "uncategorized", category_source: match ? "manual" : "none" };
    }
    const match = urlRuleMatches(sku.url, config.url_pattern ?? "")[0];
    return { ...sku, categories: match ? [match.slug] : ["uncategorized"], category: match?.slug ?? "uncategorized", category_source: match ? "url_rule" : "none" };
  });
}

function safeWorkspaceOutputDirectory(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const tick = String.fromCharCode(96);
  let relative = value.trim();
  if (relative.startsWith(tick) && relative.endsWith(tick)) relative = relative.slice(1, -1);
  if (!relative || relative.includes("\\") || path.posix.isAbsolute(relative) || /^[A-Za-z]:/u.test(relative)) return null;
  const segments = relative.split("/");
  return segments.every((segment) => segment && segment !== "." && segment !== "..") ? segments.join("/") : null;
}

async function workspaceOutputDirectory(projectPath: string): Promise<string> {
  const paths = pathsFor("workspace");
  const [manifest, readme] = await Promise.all([
    readJsonAs<unknown>(projectPath, path.posix.join(PATHS.index, "workspace.json"), null, paths),
    readFile(path.join(projectPath, PATHS.readme), "utf8").catch(() => ""),
  ]);
  let readmePath: string | null = null;
  const explicitOutput = /^\s*(?:[-*]\s*)?(?:待审(?:产物)?目录|输出目录)\s*[：:]\s*(.+?)\s*$/imu.exec(readme);
  readmePath = safeWorkspaceOutputDirectory(explicitOutput?.[1]);
  try {
    const workspaceMap = parseReadmeAutoBlocks(readme).find((block) => block.id === "workspace-map")?.content ?? "";
    const match = /^\s*-\s*outputs\s*(?:→|->|:)\s*(.+?)\s*$/mu.exec(workspaceMap);
    readmePath ??= safeWorkspaceOutputDirectory(match?.[1]);
  } catch {
    // A malformed README block does not override the project manifest path.
  }
  if (readmePath) return readmePath;
  const manifestPaths = unknownRecord(unknownRecord(manifest)?.paths);
  return safeWorkspaceOutputDirectory(manifestPaths?.outputs) ?? "_outputs";
}

async function buildReadmeAndBriefContent(snapshot: ProjectSnapshot) {
  const layout = await resolveProjectLayout(snapshot.projectPath);
  const paths = pathsFor(layout);
  const [designTokens, techProfile, skillsDir, outputsDir] = await Promise.all([
    readJsonAs<DesignTokens | null>(snapshot.projectPath, paths.designTokens, null, paths),
    readJsonAs<SiteTechProfile | null>(snapshot.projectPath, paths.tech, null, paths),
    projectSkillsDirectory(snapshot.projectPath, layout),
    layout === "workspace" ? workspaceOutputDirectory(snapshot.projectPath) : Promise.resolve(undefined),
  ]);
  const workspaceAssets = layout === "workspace"
    ? await scanWorkspaceAssets(snapshot.projectPath, snapshot.config.workspace?.sections, outputsDir)
    : undefined;
  const input = {
    site: snapshot.config,
    layout,
    asOf: snapshot.asOf,
    activeSkus: snapshot.skus.filter((sku) => sku.status === "active").length,
    activeProducts: snapshot.products.filter((product) => product.status === "active").length,
    categories: snapshot.categories.length,
    blogPosts: snapshot.blogIndex.length,
    dailySummary: snapshot.dailySummary,
    events: snapshot.events,
    designTokens,
    runs: snapshot.runs,
    categoryRows: snapshot.categories,
    productRows: snapshot.products,
    techProfile,
    seoIssues: snapshot.seoIssues,
    edmCampaigns: snapshot.campaigns,
    workspaceAssets,
    skillsDir,
    outputsDir,
  };
  return {
    blocks: buildReadmeAutoContent(input),
    briefMarkdown: buildContextBriefMarkdown(input),
  };
}

function isUnknownRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unknownRecord(value: unknown): Record<string, unknown> | null {
  return isUnknownRecord(value) ? value : null;
}

function workspaceMap(manifest: unknown, site: SiteConfig, skillsDir: string, outputsDir: string): string {
  const value = unknownRecord(manifest);
  const sections = Array.isArray(value?.sections)
    ? value.sections.flatMap((section) => {
      const entry = unknownRecord(section);
      return typeof entry?.dir === "string" ? [entry.dir] : [];
    })
    : site.workspace?.sections ?? [];
  const rawPaths = unknownRecord(value?.paths);
  const entries = Object.entries({ ...(rawPaths ?? {}), outputs: outputsDir, "skills.root": skillsDir })
    .filter((entry): entry is [string, string] => typeof entry[1] === "string")
    .sort(([left], [right]) => compareKeys(left, right));
  return [
    "### 工作区板块",
    ...sections.map((section) => "- " + section),
    "",
    "### 常用路径",
    ...entries.map(([key, relativePath]) => "- " + key + " → " + relativePath),
  ].join("\n");
}

function installedSkills(value: unknown, skillsDir: string): string {
  const skillRecords = unknownRecord(value);
  const skills = Array.isArray(skillRecords?.skills)
    ? skillRecords.skills.flatMap((skill) => {
      const entry = unknownRecord(skill);
      return typeof entry?.name === "string" && typeof entry.version === "string"
        ? [{ name: entry.name, version: entry.version }]
        : [];
    })
    : [];
  return skills.sort((left, right) => compareKeys(left.name, right.name))
    .map((skill) => "- `" + skillsDir + "/" + skill.name + "/SKILL.md` · " + skill.version).join("\n") || "暂无技能。";
}

async function projectSkillsDirectory(projectPath: string, layout: ProjectLayout): Promise<string> {
  const candidates = layout === "workspace"
    ? [SITEINDEX_SKILLS_DIR, pathsFor("workspace").skillsDir]
    : [pathsFor("legacy").skillsDir];
  for (const relative of candidates) {
    try {
      const info = await lstat(path.join(projectPath, relative));
      if (info.isDirectory() && !info.isSymbolicLink()) return relative;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return layout === "workspace" ? SITEINDEX_SKILLS_DIR : pathsFor("legacy").skillsDir;
}

async function workspaceReadmeBlocks(
  projectPath: string,
  snapshot: ProjectSnapshot,
  blocks: Awaited<ReturnType<typeof buildReadmeAndBriefContent>>["blocks"],
) {
  const paths = pathsFor("workspace");
  const manifest = await readJsonAs<unknown>(projectPath, path.posix.join(PATHS.index, "workspace.json"), null, paths);
  const skillsDir = await projectSkillsDirectory(projectPath, "workspace");
  const skills = await readJsonAs<unknown>(projectPath, path.posix.join(skillsDir, "manifest.json"), null, paths);
  const outputsDir = await workspaceOutputDirectory(projectPath);
  const presets = snapshot.config.workspace?.esp_presets ?? [];
  return {
    readme: {
      "workspace-map": workspaceMap(manifest, snapshot.config, skillsDir, outputsDir),
      "index-summary": blocks["index-summary"],
      changelog: blocks.changelog,
    },
    agents: {
      "agents-core": "项目：" + snapshot.config.brand.name + "（" + snapshot.config.domain + "）。SiteIndex 数据统一位于 "
        + paths.index + "/（首次接入请先读 `" + paths.contextBrief + "` 5分钟掌握全貌）。不要读取或输出根目录 .env 内容。",
      "task-routing": blocks["task-routing"],
      "data-guide": blocks["data-guide"],
      "design-summary": blocks["design-summary"],
      "skills-installed": installedSkills(skills, skillsDir),
      "esp-presets": presets.map((preset) => "- " + preset).join("\n") || "暂无渠道预设。",
    },
  };
}

async function refreshReadmeFile(projectPath: string, snapshot: ProjectSnapshot): Promise<void> {
  const layout = await resolveProjectLayout(projectPath);
  const paths = pathsFor(layout);
  const readmePath = path.join(projectPath, paths.readme);
  let markdown: string;
  try { markdown = await readFile(readmePath, "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    markdown = "# 项目说明\n";
  }
  const { blocks, briefMarkdown } = await buildReadmeAndBriefContent(snapshot);
  const disabled = new Set<string>(snapshot.config.readme?.disabled_blocks ?? []);
  if (layout === "workspace") {
    const generated = await workspaceReadmeBlocks(projectPath, snapshot, blocks);
    markdown = replaceAutoBlocks(markdown, generated.readme, disabled);
    const agentsPath = path.join(projectPath, paths.agentsMd);
    let agents: string;
    try { agents = await readFile(agentsPath, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      agents = "# Agent 工作手册\n";
    }
    await atomicWrite(agentsPath, replaceAutoBlocks(agents, generated.agents));
  } else {
    markdown = replaceReadmeAutoBlocks(markdown, blocks, disabled);
  }
  await atomicWrite(readmePath, markdown);
  const briefPath = path.join(projectPath, paths.contextBrief);
  await mkdir(path.dirname(briefPath), { recursive: true });
  await atomicWrite(briefPath, briefMarkdown);
}

export function createCoreService(ctx: CoreServiceContext): CoreService {
  const cache = new Map<string, SnapshotCacheEntry>();
  const projectSummaryCache = new Map<string, ProjectSummaryCacheEntry>();
  const createdTags = new Map<string, Set<string>>();
  const readQueues = new Map<string, Promise<void>>();
  const resolve = (id: ProjectId) => path.resolve(ctx.resolveProject(id));
  const withOperationError = async <T>(
    operation: string,
    run: (setProjectPath: (projectPath: string) => void) => Promise<T>,
  ): Promise<T> => {
    let projectPath: string | undefined;
    try {
      return await run((value) => { projectPath = value; });
    } catch (error) {
      const diagnostic = describeOperationError(error, operation, projectPath);
      try { ctx.logError?.(diagnostic.log); } catch { /* 日志失败不能遮蔽原始操作错误。 */ }
      throw diagnostic.error;
    }
  };
  const invalidate = (projectPath: string) => {
    const key = path.resolve(projectPath);
    cache.delete(key);
    projectSummaryCache.delete(key);
  };
  // Called only while holding the project lock; never merge a cached configuration.
  const saveConfigSection = async (
    projectPath: string, section: "categories" | "schedule", value: CategoriesConfig | ScheduleState["config"], options?: ConfigSaveOptions,
  ) => {
    const source = await readSiteConfigSource(projectPath);
    if (options?.revision !== undefined && options.revision !== configRevision(source.content)) {
      throw siteError("CONFIG_INVALID", "配置已在别处更新，请刷新后再保存。");
    }
    const { revision: _revision, ...sectionValue } = value as unknown as UnknownRecord;
    const patch = { [section]: sectionValue };
    for (const field of [...(options?.dirty_paths ?? []), ...(options?.clear ?? [])]) {
      if (field !== section && !field.startsWith(`${section}.`)) throw siteError("CONFIG_INVALID", "保存字段超出当前配置分区。", field);
      configPathValue(patch, field);
    }
    if (options?.clear?.some((field) => options.dirty_paths && !options.dirty_paths.includes(field))) {
      throw siteError("CONFIG_INVALID", "清空字段必须是本次修改的字段。");
    }
    const base = { ...JSON.parse(source.content) as UnknownRecord, [section]: source.config[section] };
    const config = options
      ? mergeConfigFields(base, patch, options) as unknown as SiteConfig
      : { ...base, [section]: sectionValue } as unknown as SiteConfig;
    if (section === "categories") validateCategoriesConfig(config.categories);
    if (options && JSON.stringify(config[section]) === JSON.stringify(source.config[section])) {
      return { config, revision: configRevision(source.content) };
    }
    const serialized = serializeSiteConfig(config);
    const sitePath = await projectFilePath(projectPath, PATHS.site);
    await atomicWrite(sitePath, serialized);
    if (await readFile(sitePath, "utf8") !== serialized) throw siteError("WRITE_FAILED", "配置写入后读回不一致，请重试。");
    invalidate(projectPath);
    return { config, revision: configRevision(serialized) };
  };
  const serializeRead = async <T>(projectPath: string, read: () => Promise<T>): Promise<T> => {
    const key = path.resolve(projectPath);
    const previous = readQueues.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolveGate) => { release = resolveGate; });
    const queued = previous.then(() => gate);
    readQueues.set(key, queued);
    await previous;
    try {
      return await read();
    } finally {
      release();
      if (readQueues.get(key) === queued) readQueues.delete(key);
    }
  };
  const load = async (projectPath: string): Promise<ProjectSnapshot> => {
    const key = path.resolve(projectPath);
    return serializeRead(key, async () => {
      const paths = pathsFor(await resolveProjectLayout(key));
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const overlay = await readDailyOutputTransactionOverlay(key, paths);
        const ignored = overlay ? new Set(overlay.files.keys()) : undefined;
        const before = await snapshotFingerprint(key, SNAPSHOT_FILE_PATHS, ignored);
        const fingerprint = `${before}\ntransaction:${overlay?.signature ?? "none"}`;
        const existing = cache.get(key);
        if (existing?.fingerprint === fingerprint) return existing.snapshot;

        const snapshot = await loadSnapshot(key, overlay?.files);
        const after = await snapshotFingerprint(key, SNAPSHOT_FILE_PATHS, ignored);
        const overlayAfter = await readDailyOutputTransactionOverlay(key, paths);
        if (before !== after || (overlayAfter && overlayAfter.signature !== overlay?.signature)
          || (!overlay && overlayAfter)) continue;

        cache.set(key, { fingerprint, snapshot: Promise.resolve(snapshot) });
        return snapshot;
      }
      throw siteError("PROJECT_UNREADABLE", "daily 数据正在变化，无法取得一致快照，请稍后重试。", key);
    });
  };
  const loadProjectSummary = async (projectPath: string): Promise<ProjectSummarySnapshot> => {
    const key = path.resolve(projectPath);
    return serializeRead(key, async () => {
      const paths = pathsFor(await resolveProjectLayout(key));
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const overlay = await readDailyOutputTransactionOverlay(key, paths);
        const ignored = overlay ? new Set(overlay.files.keys()) : undefined;
        const before = await snapshotFingerprint(key, PROJECT_SUMMARY_FILE_PATHS, ignored);
        const fingerprint = `${before}\ntransaction:${overlay?.signature ?? "none"}`;
        const existing = projectSummaryCache.get(key);
        if (existing?.fingerprint === fingerprint) return existing.snapshot;

        const snapshot = await loadProjectSummarySnapshot(key, overlay?.files);
        const after = await snapshotFingerprint(key, PROJECT_SUMMARY_FILE_PATHS, ignored);
        const overlayAfter = await readDailyOutputTransactionOverlay(key, paths);
        if (before !== after || (overlayAfter && overlayAfter.signature !== overlay?.signature)
          || (!overlay && overlayAfter)) continue;

        projectSummaryCache.set(key, { fingerprint, snapshot: Promise.resolve(snapshot) });
        return snapshot;
      }
      throw siteError("PROJECT_UNREADABLE", "daily 数据正在变化，无法取得一致快照，请稍后重试。", key);
    });
  };

  const runJob: CoreService["runJob"] = async (req, report) => {
    const projectPath = path.resolve(req.projectPath);
    const mediaRunToken = req.job === "media" ? randomUUID() : null;
    let runId = mediaRunToken ? `media-${mediaRunToken}` : `${new Date().toISOString().slice(0, 10)}-${req.job}`;
    // Reject before media-start notifications, locks, runs, or error logs.
    await assertProjectStorageLocal(projectPath);
    if (req.job === "media") {
      try { ctx.onJobStarted?.(runId, new Date().toISOString()); }
      catch {
        const failure = jobFailure(req, runId, EXIT.SOURCE_FAILED, "无法报告媒体任务启动。", ["媒体任务启动通知失败，未开始处理。"]);
        return { ...failure, ...mediaNotStartedFields(req) };
      }
    }
    let config: SiteConfig;
    let requestedDate = req.date;
    try {
      await access(projectPath);
      config = await readSiteConfig(projectPath);
      if (requestedDate && !/^\d{4}-\d{2}-\d{2}$/.test(requestedDate)) {
        const failure = jobFailure(req, runId, EXIT.BAD_ARGS, "Job 日期格式无效。", [requestedDate]);
        return req.job === "media" ? { ...failure, ...mediaNotStartedFields(req) } : failure;
      }
      requestedDate ??= localDate(config.timezone);
    } catch (error) {
      const failure = jobFailure(req, runId, thrownExitCode(error),
        isSiteIndexError(error) ? error.message : "项目不可读。", [error instanceof Error ? error.message : String(error)]);
      return req.job === "media"
        ? { ...failure, summary: "媒体项目无法读取或配置无效，未启动处理。", errors: ["媒体项目无法读取或配置无效，未启动处理。"], ...mediaNotStartedFields(req) }
        : failure;
    }
    if (req.job !== "media") runId = `${requestedDate}-${req.job}`;
    if (!(JOB_NAMES as readonly string[]).includes(req.job)) {
      return jobFailure(req, runId, EXIT.BAD_ARGS, "不支持的 Job。", [String(req.job)]);
    }

    const startedAt = zonedTimestamp(config.timezone);

    try {
      // 定时设备检查必须先于锁文件和 runs 写入，非执行设备不修改项目。
      await assertRunner(projectPath, ctx.deviceId, req.trigger);
    } catch (error) {
      const code = thrownExitCode(error);
      const message = isSiteIndexError(error) ? error.message : "无法检查项目执行设备。";
      if (code === EXIT.NOT_RUNNER) {
        const safeMessage = req.job === "media" ? "此设备不是项目执行设备，媒体任务未开始。" : message;
        const skipped: JobResult = { runId, job: req.job, status: "skipped", exitCode: code, summary: safeMessage };
        return req.job === "media" ? { ...skipped, ...mediaNotStartedFields(req) } : skipped;
      }
      const failure = jobFailure(req, runId, code, message, [message]);
      return req.job === "media"
        ? { ...failure, summary: "无法启动媒体任务。", errors: ["无法启动媒体任务。"], ...mediaNotStartedFields(req) }
        : failure;
    }

    let tempRoot: string | null = null;
    const initSteps: NonNullable<JobResult["steps"]> = [];
    const progress = (pct: number | null, step: string, message: string, level: "info" | "warn" | "error" = "info") => {
      report({ pct, step, level, message });
    };

    try {
      const result = await withLock(projectPath, async (): Promise<JobResult> => {
        let executionPath = projectPath;
        if (req.dryRun) {
          tempRoot = await mkdtemp(path.join(os.tmpdir(), "siteindex-dry-run-"));
          executionPath = path.join(tempRoot, "project");
          await cp(projectPath, executionPath, { recursive: true, force: false, errorOnExist: false });
        }
        const executionPaths = await pathsForProject(executionPath);
        if (req.dryRun) {
          try { await unlink(path.join(executionPath, executionPaths.lock)); }
          catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          }
        }
        const recoverOutputs = async () => recoverDailyOutputTransaction(executionPath, executionPaths);
        await recoverOutputs();

        let jobResult: JobResult;
        if (req.job === "init") {
          const steps = initSteps;
          const errors: string[] = [];
          const counts: Record<string, number> = {};
          const record = (key: (typeof INIT_STEPS)[number], status: "ok" | "failed" | "skipped", message: string, pct: number) => {
            steps.push({ key, status, message });
            if (status === "failed") errors.push(message);
            progress(pct, key, message, status === "failed" ? "error" : "info");
          };
          for (const [key, relative, label, pct] of [
            ["folders", executionPaths.index, "数据目录已创建", 5],
            ["config", executionPaths.site, "项目配置已创建", 10],
            ["readme", executionPaths.readme, "项目说明已创建", 15],
            ["skills", executionPaths.skillsManifest, "项目 skills 已安装", 20],
          ] as const) {
            try { await access(path.join(executionPath, relative)); record(key, "ok", label, pct); }
            catch { record(key, "failed", `${label.replace("已", "未")}：${relative} 不存在。`, pct); }
          }
          if (!feedUrlsFromConfig(config).length && !config.crawl.auto_collect_products) {
            record("daily", "skipped", "未配置 GMC Feed，商品同步已跳过，现有库存数据保持不变。", 45);
          } else {
            progress(25, "daily", "正在采集商品并同步库存");
            try {
              const snapshot = (await productSourceSnapshot(config, requestedDate))!;
              const daily = await runDaily(executionPath, snapshot.rows, { date: requestedDate, force: req.force,
                emptyFeedReason: snapshot.emptyReason });
              Object.assign(counts, dailyResultCounts(snapshot, daily));
              const message = daily.status === "failed"
                ? `每日同步失败：${daily.errors.join("；") || "数据源未生成有效数据。"}`
                : daily.status === "partial" ? `每日同步部分完成：${daily.errors.join("；") || "部分库存状态未知。"}`
                  : `每日同步完成。${snapshot.warnings.join("；")}`;
              record("daily", daily.status === "ok" ? "ok" : "failed", message, 45);
            } catch (error) {
              record("daily", "failed", `每日同步失败：${isSiteIndexError(error) ? error.message : error instanceof Error ? error.message : String(error)}`, 45);
            }
          }
          progress(50, "weekly", "正在同步 SEO 页面与内容");
          try {
            await recoverOutputs();
            const weekly = await runWeekly(executionPath, config, { date: requestedDate,
              onProgress: (_step, message) => progress(55, "weekly", message) });
            Object.assign(counts, weekly.counts);
            const message = weekly.status === "failed" ? `每周同步失败：${weekly.errors.join("；") || "抓取结果为空。"}`
              : weekly.status === "partial" ? `每周同步部分完成：${weekly.errors.join("；")}` : "每周同步完成。";
            record("weekly", weekly.status === "ok" ? "ok" : "failed", message, 65);
          } catch (error) {
            record("weekly", "failed", `每周同步失败：${error instanceof Error ? error.message : String(error)}`, 65);
          }
          const viewErrors: string[] = [];
          progress(70, "views", "正在生成视图并校验项目文件");
          try {
            await recoverOutputs();
            const built = await buildViews(executionPath, { date: requestedDate });
            counts.products = built.products;
            counts.sku_stock = built.skuStock;
          } catch (error) { viewErrors.push(`视图生成失败：${error instanceof Error ? error.message : String(error)}`); }
          try {
            await recoverOutputs();
            const validation = await validateProjectFiles(executionPath, { trigger: req.trigger });
            if (validation.summary.error || validation.summary.missing || validation.summary.conflict_copy) {
              const files = validation.files.filter((file) => ["error", "missing", "conflict_copy"].includes(file.status));
              viewErrors.push(`文件校验失败：${files.slice(0, 5).map((file) => `${file.path}：${file.message ?? file.rule ?? "校验错误"}`).join("；")}`);
            }
          } catch (error) { viewErrors.push(`文件校验失败：${error instanceof Error ? error.message : String(error)}`); }
          record("views", viewErrors.length ? "failed" : "ok", viewErrors.join("；") || "数据视图与文件校验完成。", 85);
          progress(90, "readme", "正在刷新 README 自动区块");
          try {
            await recoverOutputs();
            invalidate(executionPath);
            await refreshReadmeFile(executionPath, await load(executionPath));
            const readme = steps.find((step) => step.key === "readme");
            if (readme?.status === "ok") readme.message = "README 自动区块已刷新。";
            progress(95, "readme", "README 自动区块已刷新。");
          } catch (error) {
            const message = `README 刷新失败：${error instanceof Error ? error.message : String(error)}`;
            const readme = steps.find((step) => step.key === "readme");
            if (readme) { readme.status = "failed"; readme.message = message; errors.push(message); }
            progress(95, "readme", message, "error");
          }
          record("schedule", "skipped", "定时任务由桌面端注册。", 99);
          const completed = steps.filter((step) => step.status === "ok").length;
          const status = errors.length ? completed ? "partial" : "failed" : "ok";
          jobResult = { runId, job: req.job, status, exitCode: errors.length ? EXIT.SOURCE_FAILED : EXIT.OK,
            summary: status === "ok" ? "项目初始化完成。" : status === "partial" ? "项目初始化部分完成，请查看失败步骤。" : "项目初始化失败。",
            counts, ...(errors.length ? { errors } : {}), steps };
        } else if (req.job === "daily") {
          if (!feedUrlsFromConfig(config).length && !config.crawl.auto_collect_products) {
            const summary = "未配置 GMC Feed，商品同步已跳过，现有库存数据保持不变。";
            jobResult = {
              runId,
              job: req.job,
              status: "skipped",
              exitCode: EXIT.OK,
              summary,
              errors: [summary],
            };
            progress(90, "daily", jobResult.summary, "warn");
          } else {
            progress(5, "feed", "正在采集商品数据");
            const snapshot = (await productSourceSnapshot(config, requestedDate))!;
            progress(35, "daily", "正在合并商品与库存数据");
            const daily = await runDaily(executionPath, snapshot.rows, {
              date: requestedDate,
              force: req.force,
              emptyFeedReason: snapshot.emptyReason,
              ...(ctx.testOnlyBeforeDailyTargetReplace
                ? { testOnlyBeforeTargetReplace: ctx.testOnlyBeforeDailyTargetReplace }
                : {}),
            });
            if (daily.status !== "failed") {
              progress(80, "views", "正在生成产品与库存视图");
              await buildViews(executionPath, { date: requestedDate });
            }
            jobResult = {
              runId,
              job: req.job,
              status: daily.status,
              exitCode: daily.exitCode,
              summary: daily.status === "failed" ? `每日同步失败：${daily.errors.join("；") || "数据源未生成有效数据。"}`
                : daily.status === "partial" ? "每日同步完成，包含库存未知项。" : `每日同步完成。${snapshot.warnings.join("；")}`,
              counts: dailyResultCounts(snapshot, daily),
              ...(daily.errors.length ? { errors: daily.errors } : {}),
            };
          }
        } else if (req.job === "views") {
          progress(10, "views", "正在重新生成数据视图");
          const built = await buildViews(executionPath, { date: requestedDate });
          jobResult = {
            runId, job: req.job, status: "ok", exitCode: EXIT.OK, summary: "数据视图已更新。",
            counts: { products: built.products, sku_stock: built.skuStock },
          };
        } else if (req.job === "readme") {
          progress(20, "readme", "正在刷新 README 自动区块");
          await refreshReadmeFile(executionPath, await load(executionPath));
          jobResult = { runId, job: req.job, status: "ok", exitCode: EXIT.OK, summary: "README 已更新。" };
        } else if (req.job === "weekly") {
          const weekly = await runWeekly(executionPath, config, {
            date: requestedDate,
            only: req.only,
            onProgress: (step, message) => progress(15 + Math.round(70 * (["pages", "issues", "links", "blog", "product_details", "categories"].indexOf(step) + 1) / 6), step, message),
          });
          if (weekly.status !== "failed" && Number(weekly.counts.page_catalog_changed ?? 0) > 0) {
            progress(90, "views", "正在更新新发现产品的产品与库存视图");
            await buildViews(executionPath, { date: requestedDate });
          }
          jobResult = {
            runId, job: req.job, status: weekly.status,
            exitCode: weekly.status === "failed" ? EXIT.SOURCE_FAILED : EXIT.OK,
            summary: weekly.status === "failed" ? "每周同步失败。" : weekly.status === "partial" ? "每周同步完成，部分页面抓取失败。" : "每周同步完成。",
            ...(Object.keys(weekly.counts).length ? { counts: weekly.counts } : {}),
            ...(weekly.errors.length ? { errors: weekly.errors } : {}),
          };
        } else if (req.job === "monthly") {
          const monthly = await runMonthly({
            projectPath: executionPath,
            config,
            date: requestedDate,
            executablePath: ctx.browserExecutablePath ?? "",
            launchBrowser: ctx.browserLauncher ?? launchChromium,
            onProgress: (step, message) => {
              const pct = step === "metadata" ? 15 : step === "design" ? 45 : 82;
              progress(pct, step, message);
            },
          });
          jobResult = {
            runId, job: req.job, status: "ok", exitCode: EXIT.OK,
            summary: `每月归档完成：刷新 ${monthly.sitemaps} 个 sitemap，采集 ${monthly.design_pages} 个设计页面，归档 ${monthly.archived_files} 个文件。`,
            counts: {
              sitemaps: monthly.sitemaps,
              total_urls: monthly.total_urls,
              design_pages: monthly.design_pages,
              screenshots: monthly.screenshots,
              archived_files: monthly.archived_files,
              archived_bytes: monthly.archived_bytes,
            },
          };
        } else if (req.job === "design") {
          progress(10, "design", "正在采集首页、分类页和产品页的设计信息");
          if (!ctx.browserExecutablePath?.trim()) {
            throw siteError("BROWSER_UNAVAILABLE", "请由调用方提供 Chrome 或 Edge 的 executablePath。");
          }
          const design = await runDesign({
            projectPath: executionPath,
            config,
            executablePath: ctx.browserExecutablePath,
            launchBrowser: ctx.browserLauncher ?? launchChromium,
          });
          jobResult = {
            runId, job: req.job, status: "ok", exitCode: EXIT.OK,
            summary: `设计信息已提取，采集 ${design.targets} 个页面并保存 ${design.screenshots} 张截图。`,
            counts: { pages: design.targets, screenshots: design.screenshots },
          };
        } else if (req.job === "index-check") {
          progress(10, "index-check", "正在准备 Google 收录检查");
          if (!ctx.browserExecutablePath?.trim()) {
            throw siteError("BROWSER_UNAVAILABLE", "请由调用方提供 Chrome 或 Edge 的 executablePath。");
          }
          const indexCheck = await runIndexCheck({
            projectPath: executionPath,
            pages: await readJsonlAs<SeoPage>(executionPath, executionPaths.seoPages),
            executablePath: ctx.browserExecutablePath,
            launchBrowser: ctx.browserLauncher ?? launchChromium,
          });
          const summary = indexCheck.captcha
            ? `遇到 Google 验证，已停止检查；已检查 ${indexCheck.checked} 个，${indexCheck.unchecked} 个尚未检查。结果仅供参考，以 Search Console 为准。`
            : `Google 收录检查完成：已收录 ${indexCheck.indexed} 个，未收录 ${indexCheck.not_indexed} 个，未检查 ${indexCheck.unchecked} 个。结果仅供参考，以 Search Console 为准。`;
          jobResult = {
            runId, job: req.job, status: indexCheck.captcha ? "partial" : "ok", exitCode: EXIT.OK, summary,
            counts: { checked: indexCheck.checked, indexed: indexCheck.indexed, not_indexed: indexCheck.not_indexed, unchecked: indexCheck.unchecked },
          };
        } else if (req.job === "media") {
          progress(5, "media", "正在准备商品图片");
          const snapshot = await load(executionPath);
          const media = await runMediaJob({
            runId,
            checkpointPath: path.join(executionPath, executionPaths.jobLogsDir, `${runId}.media.json`),
            mediaLedgerPath: path.join(executionPath, executionPaths.skuMedia),
            config,
            skus: snapshot.skus,
            latest: snapshot.latest,
            mediaLedger: snapshot.skuMedia,
            productDetails: snapshot.productDetails,
            requestedSkus: requestedMediaSkus(req),
            credential: ctx.wordpressCredential,
            date: requestedDate,
            rateLimitMs: config.crawl.rate_limit_ms,
            ...(ctx.testOnlyMediaFetch ? { fetchImpl: ctx.testOnlyMediaFetch } : {}),
            ...(ctx.testOnlyAvifMemoryLimitBytes !== undefined
              ? { testOnlyAvifMemoryLimitBytes: ctx.testOnlyAvifMemoryLimitBytes }
              : {}),
            allowLoopbackHttpForTests: ctx.testOnlyAllowLoopbackHttp,
            onProgress: (done, total) => progress(total ? 10 + Math.round(done * 80 / total) : 90, "media", "已处理 " + done + " / " + total + " 个商品图片请求。"),
          });
          jobResult = {
            runId,
            job: req.job,
            status: media.status,
            exitCode: media.status === "failed" ? EXIT.SOURCE_FAILED : EXIT.OK,
            summary: media.summary,
            counts: media.counts,
            ...(media.errors?.length ? { errors: media.errors } : {}),
            media_requested_skus: media.media_requested_skus,
            media_batch_state: media.media_batch_state,
            media_results: media.media_results,
            media_unknown_skus: media.media_unknown_skus,
            media_not_started_skus: media.media_not_started_skus,
            ...(media.media_error_code ? { media_error_code: media.media_error_code } : {}),
          };
        } else if (req.job === "validate") {
          progress(35, "validate", "正在校验项目文件");
          const validation = await validateProjectFiles(executionPath, { trigger: req.trigger });
          const hasErrors = validation.summary.error > 0 || validation.summary.missing > 0 || validation.summary.conflict_copy > 0;
          jobResult = {
            runId, job: req.job, status: hasErrors ? "failed" : "ok",
            exitCode: hasErrors ? EXIT.VALIDATION_FAILED : EXIT.OK,
            summary: hasErrors ? "项目校验发现错误。" : "项目校验通过。",
            counts: { files: validation.summary.total, errors: validation.summary.error, missing: validation.summary.missing, conflict_copy: validation.summary.conflict_copy },
            ...(hasErrors ? { errors: validation.files.filter((file) => file.status === "error" || file.status === "missing" || file.status === "conflict_copy").map((file) => file.path + ": " + (file.message ?? file.rule ?? "validation error")) } : {}),
          };
        } else {
          const message = `Job「${req.job}」尚未接入 core 执行器。`;
          jobResult = jobFailure(req, runId, EXIT.SOURCE_FAILED, message, [message]);
        }

        if ((req.job === "daily" || req.job === "weekly")
          && (jobResult.status === "ok" || jobResult.status === "partial")
          && config.schedule.options.validate_after_sync) {
          progress(94, "validate", "同步后正在校验本次生成的数据");
          const validation = await validateProjectFiles(executionPath, { trigger: "after_sync" });
          if (validation.summary.error || validation.summary.missing || validation.summary.conflict_copy) {
            jobResult = {
              ...jobResult,
              status: jobResult.status === "ok" ? "partial" : jobResult.status,
              errors: [...(jobResult.errors ?? []), "同步后校验发现 " + validation.summary.error + " 个错误、" + validation.summary.missing + " 个缺失文件和 " + validation.summary.conflict_copy + " 个冲突副本。"],
            };
          }
        }

        if (!req.dryRun) {
          const existing = (await readJsonl(path.join(executionPath, executionPaths.runs))).find((row) => row.run_id === runId);
          const record = {
            run_id: runId,
            job: req.job,
            trigger: req.trigger,
            device_name: ctx.deviceName ?? (await readRunner(projectPath))?.device_name ?? "SiteIndex",
            started_at: typeof existing?.started_at === "string" ? existing.started_at : startedAt,
            finished_at: zonedTimestamp(config.timezone),
            status: jobResult.status,
            ...(jobResult.exitCode !== undefined && jobResult.exitCode !== EXIT.OK ? { exit_code: jobResult.exitCode } : {}),
            ...(jobResult.counts ? { counts: jobResult.counts } : {}),
            ...(jobResult.errors ? { errors: jobResult.errors } : {}),
            ...(req.job === "init" ? { steps: jobResult.steps ?? initSteps } : {}),
            ...(req.job === "media" ? {
              media_requested_skus: jobResult.media_requested_skus,
              media_batch_state: jobResult.media_batch_state,
              media_results: jobResult.media_results,
              media_unknown_skus: jobResult.media_unknown_skus,
              media_not_started_skus: jobResult.media_not_started_skus,
              ...(jobResult.media_error_code ? { media_error_code: jobResult.media_error_code } : {}),
            } : {}),
          };
          await appendRunLog(projectPath, record);
        }
        return jobResult;
      }, { deviceId: ctx.deviceId, deviceName: ctx.deviceName, job: req.job });
      const finalStep = req.job === "init" ? "schedule" : "done";
      if (result.status === "ok" || result.status === "partial") progress(100, finalStep, result.summary);
      else if (result.status === "skipped") progress(100, finalStep, result.summary, "warn");
      else progress(null, finalStep, result.summary, "error");
      return result;
    } catch (error) {
      if (isSiteIndexError(error) && error.code === "PROJECT_CLOUD_SYNC_UNSUPPORTED") throw error;
      const exitCode = thrownExitCode(error);
      const message = isSiteIndexError(error) ? error.message : error instanceof Error ? error.message : String(error);
      if (exitCode === EXIT.LOCKED || exitCode === EXIT.NOT_RUNNER) {
        const safeMessage = req.job === "media"
          ? exitCode === EXIT.NOT_RUNNER ? "此设备不是项目执行设备，媒体任务未开始。" : "项目当前无法启动媒体任务。"
          : message;
        const skipped: JobResult = { runId, job: req.job, status: "skipped", exitCode, summary: safeMessage, errors: [safeMessage] };
        return req.job === "media" ? { ...skipped, ...mediaNotStartedFields(req) } : skipped;
      }
      if (req.job === "media") {
        const requested = requestedMediaSkus(req);
        const safeMessage = "媒体任务中断，未确认的商品图片结果已标记为未知。";
        const failedResult: JobResult = {
          runId,
          job: req.job,
          status: requested.length ? "partial" : "failed",
          exitCode,
          summary: safeMessage,
          errors: [safeMessage],
          media_requested_skus: requested,
          media_batch_state: "outcome_unknown",
          media_results: [],
          media_unknown_skus: requested,
          media_not_started_skus: [],
        };
        try {
          await appendRunLog(projectPath, {
            run_id: runId, job: req.job, trigger: req.trigger, device_name: ctx.deviceName ?? "SiteIndex",
            started_at: startedAt, finished_at: zonedTimestamp(config.timezone), status: "partial", errors: [safeMessage],
            media_requested_skus: requested, media_batch_state: "outcome_unknown", media_results: [],
            media_unknown_skus: requested, media_not_started_skus: [],
          });
        } catch { /* 保留可返回的未知结果 */ }
        progress(null, "failed", safeMessage, "error");
        return failedResult;
      }
      const failedResult = jobFailure(req, runId, exitCode, req.job === "daily" ? `每日同步失败：${message}` : "Job 执行失败。", [message]);
      const failureSteps = req.job === "init" ? INIT_STEPS.map((key) => initSteps.find((step) => step.key === key) ?? {
        key,
        status: key === "schedule" ? "skipped" as const : "failed" as const,
        message: key === "schedule" ? "定时任务由桌面端注册。" : `初始化中断，未执行此步骤：${message}`,
      }) : undefined;
      const failed = failureSteps ? { ...failedResult, steps: failureSteps } : failedResult;
      try {
        const failureRecord = {
          run_id: runId, job: req.job, trigger: req.trigger,
          device_name: ctx.deviceName ?? "SiteIndex", started_at: startedAt,
          finished_at: zonedTimestamp(config.timezone), status: "failed" as const, exit_code: exitCode, errors: [message],
          ...(failureSteps ? { steps: failureSteps } : {}),
        };
        await appendRunLog(projectPath, failureRecord);
      } catch { /* 项目不可写时保留可返回的 JobResult */ }
      progress(null, req.job === "init" ? "config" : "failed", message, "error");
      return failed;
    } finally {
      invalidate(projectPath);
      if (tempRoot) {
        invalidate(path.join(tempRoot, "project"));
        await rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  };

  const projects: CoreService["projects"] = {
    get: async (id) => {
      const projectPath = resolve(id);
      const snapshot = await loadProjectSummary(projectPath);
      const source = await readSiteConfigSource(projectPath);
      const storageLocation = await inspectProjectStorageLocation(projectPath);
      return { summary: projectSummary(snapshot, id, ctx.deviceId, ctx.deviceName, storageLocation),
        config: source.config, config_revision: configRevision(source.content), runner: snapshot.runner };
    },
    updateConfig: async (id, patch, options) => withOperationError("projects.updateConfig", async (setProjectPath) => {
      const projectPath = resolve(id);
      setProjectPath(projectPath);
      await assertProjectStorageLocal(projectPath);
      return withLock(projectPath, async () => {
        const source = await readSiteConfigSource(projectPath);
        const incoming = asRecord(patch);
        if (!incoming) throw siteError("CONFIG_INVALID", "配置更新内容无效。");
        if (!Object.keys(incoming).length && !options?.clear?.length) return source.config;
        if (options?.dirty_paths?.length === 0 && !options.clear?.length) return source.config;
        if (options?.revision !== undefined && options.revision !== configRevision(source.content)) {
          throw siteError("CONFIG_INVALID", "配置已在别处更新，请刷新后再保存。");
        }
        for (const field of [...(options?.dirty_paths ?? []), ...(options?.clear ?? [])]) configPathValue(incoming, field);
        if (options?.clear?.some((field) => options.dirty_paths && !options.dirty_paths.includes(field))) {
          throw siteError("CONFIG_INVALID", "清空字段必须是本次修改的字段。");
        }
        const patchCrawl = asRecord(incoming.crawl);
        const hasFeedPatch = patchCrawl && ["feed_url", "feed_urls", "feed"].some((key) => Object.hasOwn(patchCrawl, key));
        const prepared: UnknownRecord = hasFeedPatch ? {
          ...incoming, crawl: { ...patchCrawl, feed_url: configuredFeedValue({ crawl: patchCrawl }) ?? [] },
        } : incoming;
        const merged = mergeConfigFields(asRecord(source.config) ?? {}, prepared, options);
        const config = normalizeSiteFeedConfig({ ...merged, workspace_folders: [] } as unknown as SiteConfig);
        if (options && serializeSiteConfig(config) === serializeSiteConfig(source.config)) return source.config;
        const serialized = serializeSiteConfig(config);
        const sitePath = await projectFilePath(projectPath, PATHS.site);
        await atomicWrite(sitePath, serialized);
        if (await readFile(sitePath, "utf8") !== serialized) {
          throw siteError("WRITE_FAILED", "配置写入后读回不一致，请重试。");
        }
        try {
          if (JSON.stringify(config.sku_grouping ?? null) !== JSON.stringify(source.config.sku_grouping ?? null)) {
            const paths = await pathsForProject(projectPath);
            try {
              await access(path.join(projectPath, paths.skus));
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code === "ENOENT") return config;
              throw error;
            }
            const summary = parseDailySummary(await readCsv(path.join(projectPath, paths.dailySummary)));
            // 与分类保存相同，buildViews 在当前异步操作中复用项目锁。
            await buildViews(projectPath, { date: summaryAsOf(summary, config.timezone) });
          }
          return config;
        } finally {
          invalidate(projectPath);
        }
      });
    }),
    detect: detectSite,
    inspectFeed: inspectFeeds,
    create: async (input: CreateProjectInput) => {
      const targetDir = path.resolve(path.resolve(input.projects_root), cleanFolderName(input.folder_name));
      await assertProjectStorageLocal(targetDir);
      const detected = await detectSite(input.url);
      const domain = normalizeSiteDomain(detected.final_url);
      if (!domain) throw siteError("CONFIG_INVALID", "无法识别网站域名，暂不能创建项目。", detected.final_url);
      return withSiteCreateLock(domain, async () => {
        await assertSiteNotRegistered(domain, input.projects_root, ctx.listRegisteredProjects);
        if (input.workspace?.enabled) {
          const folderName = cleanFolderName(input.folder_name);
          const projectsRoot = path.resolve(input.projects_root);
          const targetDir = path.resolve(projectsRoot, folderName);
          const relative = path.relative(projectsRoot, targetDir);
          if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
            throw siteError("CONFIG_INVALID", "工作区目录必须位于 projects_root 内。", targetDir);
          }
          const config = createConfig(input, detected);
          const created = await createWorkspaceFiles({
            targetDir,
            domain,
            brand: input.brand,
            platform: input.workspace.platform,
            markets: input.markets,
            esp_presets: input.workspace.esp_presets,
          }, { templateDir: ctx.templateDir, siteConfig: config, baseUrl: detected.final_url });
          invalidate(created.path);
          return { id: folderName, runId: `${localDate(config.timezone)}-init` };
        }
        const created = await createProjectFiles(input, detected, ctx.templateDir);
        invalidate(created.path);
        return { id: created.id, runId: `${localDate(created.config.timezone)}-init` };
      });
    },
    createWorkspaceOnly: async (input: CreateWorkspaceOnlyInput) => {
      const domain = normalizeSiteDomain(input.url);
      if (!domain) throw siteError("CONFIG_INVALID", "请输入有效的网站地址。", input.url);
      const folderName = cleanFolderName(input.folder_name);
      const projectsRoot = path.resolve(input.projects_root);
      const targetDir = path.resolve(projectsRoot, folderName);
      const relative = path.relative(projectsRoot, targetDir);
      if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
        throw siteError("CONFIG_INVALID", "工作区目录必须位于 projects_root 内。", targetDir);
      }
      await assertProjectStorageLocal(targetDir);
      return withSiteCreateLock(domain, async () => {
        await assertSiteNotRegistered(domain, projectsRoot, ctx.listRegisteredProjects);
        const created = await createWorkspaceFiles({
          targetDir,
          domain,
          brand: input.brand,
          platform: input.workspace.platform,
          markets: input.markets,
          esp_presets: input.workspace.esp_presets,
        }, { templateDir: ctx.templateDir });
        invalidate(created.path);
        return { id: folderName };
      });
    },
  };

  const workspace: CoreService["workspace"] = {
    check: checkWorkspaceTarget,
    create: (input) => createWorkspaceFiles(input, { templateDir: ctx.templateDir }),
    importCheck: async (id, options) => {
      const projectPath = resolve(id);
      if (options?.apply) await assertProjectStorageLocal(projectPath);
      return checkWorkspaceImport(projectPath, { apply: options?.apply, templateDir: ctx.templateDir });
    },
    updateDirectory: async (id, options) => {
      const projectPath = resolve(id);
      if (options?.apply) await assertProjectStorageLocal(projectPath);
      return updateWorkspaceDirectory(projectPath, { apply: options?.apply, templateDir: ctx.templateDir });
    },
  };

  const sku: CoreService["sku"] = {
    previewFamilies: async (id, config) => {
      const snapshot = await load(resolve(id));
      try {
        return previewSkuFamilies(snapshot.skus, config);
      } catch (error) {
        if (error instanceof SkuGroupingRuleError) throw siteError(error.code, error.message, error.detail);
        throw error;
      }
    },
    suggestRule: async (id, examples, options) => suggestSkuGroupingRule((await load(resolve(id))).skus, examples, options),
    previewGrouping: async (id, rule: SkuGroupingRule): Promise<SkuGroupingPreview> => {
      const snapshot = await load(resolve(id));
      try {
        return previewSkuGrouping(snapshot.skus.filter((row) => row.status === "active").map((row) => row.sku), rule);
      } catch (error) {
        if (error instanceof SkuGroupingRuleError) {
          throw siteError(error.code, error.message, error.detail);
        }
        throw error;
      }
    },
  };

  const inventory: CoreService["inventory"] = {
    summary: async (id, days = 14) => inventorySummary(await load(resolve(id)), days),
    listSkus: async (id, query) => {
      const snapshot = await load(resolve(id));
      const filters = query.filters;
      const priceRange = filters?.price_changed_within;
      const parentRows = defaultProductStockRows(snapshot, Boolean(filters?.parent_only || filters?.summary_metric));
      const metrics = filters?.summary_metric ? productManagementForSnapshot(snapshot, parentRows) : null;
      const { grouped, rows: source } = parentRows;
      const realSkus = new Set(snapshot.skus.map((row) => row.sku));
      const relatedRows = (row: SkuStockView): readonly SkuStockView[] =>
        row.is_parent ? [...(realSkus.has(row.sku) ? [row] : []), ...(grouped?.childrenByParent.get(row.sku) ?? [])] : [row];
      const todaySkus = new Set(snapshot.events.filter((event) => event.date === snapshot.asOf).map((event) => event.sku));
      const watchedCategoryTokens = filters?.watched_only
        ? new Set(mergedCategoryRates(snapshot).filter((category) => category.watched).flatMap((category) => [...category.tokens]))
        : null;
      const rows = source.filter((row) => {
        if (filters?.summary_metric && !metrics?.matches(row.sku, filters.summary_metric)) return false;
        if (filters?.status === "today" && !relatedRows(row).some((child) => todaySkus.has(child.sku))) return false;
        if (filters?.status && filters.status !== "today" && row.stock_status !== filters.status) return false;
        if (filters?.category && row.category !== filters.category) return false;
        if (priceRange
          && !relatedRows(row).some((child) => hasPriceChangeWithin(child.price_history, priceRange, snapshot.asOf))) return false;
        if (watchedCategoryTokens && !categoryIdentityTokens({ slug: row.category }).some((token) => watchedCategoryTokens.has(token))) return false;
        return true;
      });
      return paginate(rows, query, (row) => [row.sku, row.title, row.variant_title, row.category,
        ...(row.is_parent ? (grouped?.childrenByParent.get(row.sku) ?? []).map((child) => child.sku) : [])], "sku", (row) => row.sku);
    },
    dailyReport: async (id, date) => {
      const projectPath = resolve(id);
      const paths = await pathsForProject(projectPath);
      await load(projectPath);
      try {
        return await readFile(path.join(projectPath, paths.dailyReportsDir, date + ".md"), "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw siteError("PROJECT_UNREADABLE", "无法读取库存日报", String(error));
      }
    },
    skuTimeline: async (id, sku, range) => {
      const projectPath = resolve(id);
      const paths = await pathsForProject(projectPath);
      const snapshot = await load(projectPath);
      const eventDirectory = absoluteProjectPath(projectPath, PATHS.eventsDir, paths);
      let events: InventoryEvent[] = [];
      try {
        const files = (await readdir(eventDirectory)).filter((name) => /^\d{4}-\d{2}\.jsonl$/u.test(name)).sort(compareKeys);
        const chunks = await Promise.all(files.map((name) => readJsonl(path.join(eventDirectory, name)).catch(() => [])));
        events = chunks.flat() as unknown as InventoryEvent[];
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT" && (error as NodeJS.ErrnoException).code !== "ENOTDIR") throw error;
      }
      const { rows: stockRows, stock, families } = defaultProductStockRows(snapshot);
      const observedDates = [...new Set(snapshot.dailySummary.map((row) => row.date).filter(Boolean))].sort(compareKeys);
      return buildSkuInventoryTimeline({
        sku,
        range,
        latest: snapshot.latest,
        skus: snapshot.skus,
        events,
        skuStock: [...stockRows, ...stock],
        childSkus: families.groups.find((group) => group.parent === sku)?.children ?? [],
        asOfDate: observedDates.at(-1),
        observedDates,
      });
    },
  };

  const products: CoreService["products"] = {
    list: async (id, query) => {
      const snapshot = await load(resolve(id));
      const families = snapshotFamilies(snapshot);
      const hasRemoved = snapshot.skus.some((row) => row.status === "removed" && row.removed_reason !== "superseded_by_feed");
      const allFamilies = hasRemoved ? snapshotFamilies(snapshot, true) : families;
      const sourceRows = families.groups.length || allFamilies.groups.length || families.mode === "rule" || families.mode === "auto"
        ? groupProductRows(snapshot.products, snapshot.skus, snapshot.skuStock, families, Boolean(query.filters?.parent_only), "family", allFamilies)
        : snapshot.products;
      const mediaBySku = latestLedgerRows(snapshot.skuMedia.filter((row) => row.image_role === "main"), "sku");
      const hydratedRows = sourceRows.map((row) => applyProductManualImage(row, mediaBySku));
      const skuSourceBySku = new Map<string, "feed" | "page">(
        snapshot.skus.map((sku) => [sku.sku, sku.source === "page" ? "page" : "feed"]),
      );
      const rows = filterProducts(hydratedRows, query.filters, skuSourceBySku);
      return paginate(rows, query, (row) => [row.handle, row.title, row.product_id, row.skus, row.category, row.categories, row.tags], "handle", (row) => row.handle);
    },
    get: async (id, handle): Promise<ProductFull> => {
      const snapshot = await load(resolve(id));
      const found = snapshot.products.find((row) => row.handle === handle);
      if (!found) throw siteError("UNKNOWN", "找不到指定产品", handle);
      const seoPage = snapshot.seoPages.find((row) => row.url === found.url);
      const families = snapshotFamilies(snapshot);
      const nonSuperseded = snapshot.skus.filter((row) => row.status === "active" || (row.status === "removed" && row.removed_reason !== "superseded_by_feed"));
      const hasRemoved = nonSuperseded.some((row) => row.status === "removed");
      const allFamilies = hasRemoved ? snapshotFamilies(snapshot, true) : families;
      const active = snapshot.skus.filter((row) => row.status === "active");
      const activeSkuRows = active.filter((row) => row.handle === handle);
      const handleSkuRows = nonSuperseded.filter((row) => row.handle === handle);
      const relatedSkuIds = new Set(activeSkuRows.map((row) => row.sku));
      const relatedRemovedSkuIds = new Set(handleSkuRows.filter((row) => row.status === "removed").map((row) => row.sku));
      const relatedParents = new Set<string>();
      for (const row of activeSkuRows) {
        const parent = families.parentByChild.get(row.sku);
        if (parent) relatedParents.add(parent);
      }
      for (const row of handleSkuRows) {
        const parent = allFamilies.parentByChild.get(row.sku);
        if (parent) relatedParents.add(parent);
      }
      for (const group of families.groups) {
        if (!relatedParents.has(group.parent) && !relatedSkuIds.has(group.parent)) continue;
        relatedParents.add(group.parent);
        relatedSkuIds.add(group.parent);
        for (const child of group.children) relatedSkuIds.add(child);
      }
      for (const group of allFamilies.groups) {
        if (!relatedParents.has(group.parent) && !relatedSkuIds.has(group.parent) && !relatedRemovedSkuIds.has(group.parent)) continue;
        relatedParents.add(group.parent);
        for (const member of [group.parent, ...group.children]) {
          const rec = nonSuperseded.find((row) => row.sku === member);
          if (rec?.status === "removed") relatedRemovedSkuIds.add(member);
        }
      }
      const mediaBySku = latestLedgerRows(snapshot.skuMedia.filter((row) => row.image_role === "main"), "sku");
      let product = applyProductManualImage(found, mediaBySku, relatedParents.size === 1 ? [...relatedParents] : []);
      const stockBySku = new Map(snapshot.skuStock.map((row) => [row.sku, row]));
      const latestBySku = new Map(snapshot.latest.map((row) => [row.sku, row]));
      const skuById = new Map(snapshot.skus.map((row) => [row.sku, row]));
      const variants: ProductVariantStock[] = [...relatedSkuIds].sort(compareKeys).flatMap((sku) => {
        if (skuById.get(sku)?.status !== "active") return [];
        const stock = stockBySku.get(sku);
        if (stock) {
          return [{
            sku: stock.sku,
            title: stock.title,
            stock_status: stock.stock_status,
            since: stock.since,
            days_in_status: stock.days_in_status,
            price: stock.price,
            history_30d: stock.history_30d,
            online_rate_30d: stock.online_rate_30d,
          }];
        }
        const record = skuById.get(sku);
        if (!record) return [];
        const latestRow = latestBySku.get(sku);
        const since = latestRow?.since ?? record.first_seen;
        return [{
          sku: record.sku,
          title: record.title,
          stock_status: latestRow?.stock_status ?? "unknown",
          since,
          days_in_status: Math.max(
            0,
            Math.round((Date.parse(`${snapshot.asOf}T00:00:00Z`) - Date.parse(`${since}T00:00:00Z`)) / 86_400_000) + 1,
          ),
          price: record.price,
          history_30d: "-".repeat(30),
          online_rate_30d: null,
        }];
      });
      if (families.mode !== "off" && families.mode !== "legacy_off" && relatedParents.size === 1
        && variants.some(({ sku }) => skuById.get(sku)?.handle !== handle)) {
        const [parent] = relatedParents;
        const productBySku = new Map<string, ProductView>();
        for (const row of snapshot.products) {
          for (const sku of row.skus) if (relatedSkuIds.has(sku)) productBySku.set(sku, row);
        }
        const summary = parentProductRow(parent!, variants.map(({ sku }) => sku), productBySku,
          new Map(active.map((row) => [row.sku, row])), stockBySku);
        if (summary) {
          product = { ...product, title: summary.title, skus: summary.skus, variant_count: variants.length,
            in_stock_variants: variants.filter((row) => row.stock_status === "in_stock").length,
            price_min: summary.price_min, price_max: summary.price_max, compare_at_max: summary.compare_at_max,
            tags: summary.tags, on_sale: summary.on_sale };
        }
      }
      const removedFamilySkus = nonSuperseded.filter((row) => relatedRemovedSkuIds.has(row.sku));
      const baseSkus = !activeSkuRows.length
        ? snapshot.skus.filter((row) => row.handle === handle)
        : families.mode === "rule"
          ? activeSkuRows
          : active.filter((row) => relatedSkuIds.has(row.sku));
      const seenSkus = new Set(baseSkus.map((row) => row.sku));
      const familySkus = [...baseSkus, ...removedFamilySkus.filter((row) => !seenSkus.has(row.sku))]
        .sort((a, b) => compareKeys(a.sku, b.sku));
      return {
        product,
        skus: familySkus,
        variants,
        details: snapshot.productDetails.find((row) => row.handle === handle) ?? null,
        seo: seoPage ? {
          url: seoPage.url,
          title: seoPage.title,
          robots_meta: seoPage.robots_meta,
          schema_types: seoPage.schema_types,
          google_indexed: seoPage.google_indexed,
        } : null,
      };
    },
    skuBrief: async (id, sku) => readProductSkuBrief(resolve(id), sku),
    changes: async (id, sku) => readProductChanges(resolve(id), sku),
    groupFamily: async (id, sku) => readProductGroupFamily(resolve(id), sku),
    setTags: async (id, handle, inputTags) => {
      const projectPath = resolve(id);
      return withLock(projectPath, async () => {
        await recoverDailyOutputTransaction(projectPath, pathsFor(await resolveProjectLayout(projectPath)));
        const snapshot = await load(projectPath);
        if (!snapshot.products.some((row) => row.handle === handle)) throw siteError("UNKNOWN", "找不到指定产品", handle);
        const activeSkus = snapshot.skus.filter((row) => row.handle === handle && row.status === "active");
        const selected = activeSkus.length ? activeSkus : snapshot.skus.filter((row) => row.handle === handle);
        const tags = normalizedTags(inputTags);
        const bySku = new Map(snapshot.skuTags.map((row) => [String(row.sku ?? ""), row]));
        const updatedAt = localDate(snapshot.config.timezone);
        for (const sku of selected) {
          const previous = bySku.get(sku.sku);
          bySku.set(sku.sku, {
            ...previous,
            sku: sku.sku,
            tags: tags.join(";") || null,
            priority: previous?.priority ?? null,
            exclude_edm: previous?.exclude_edm ?? "0",
            email_blurb: previous?.email_blurb ?? null,
            season: previous?.season ?? null,
            note: previous?.note ?? null,
            updated_at: updatedAt,
          });
        }
        const tagRows = [...bySku.values()];
        try {
          await writeCsv(await projectFilePath(projectPath, PATHS.skuTags), tagRows, CSV_HEADERS.skuTags, ["sku"]);
          const viewRows = await readJsonl(await projectFilePath(projectPath, PATHS.productsView));
          const view = viewRows.find((row) => row.handle === handle);
          if (view) {
            Object.assign(view, aggregateTags(snapshot.skus, tagRows, handle));
            await writeJsonl(await projectFilePath(projectPath, PATHS.productsView), viewRows, {
              primaryKey: ["handle"], fieldOrder: PRODUCT_FIELDS,
              floatFields: ["price_min", "price_max", "compare_at_max"],
            });
          }
        } catch (error) {
          invalidate(projectPath);
          throw setError(error);
        }
        invalidate(projectPath);
        return tags;
      }, { deviceId: ctx.deviceId, deviceName: ctx.deviceName, job: "products-set-tags" });
    },
    listTags: async (id) => {
      const projectPath = resolve(id);
      const snapshot = await load(projectPath);
      const counts = new Map<string, number>();
      for (const product of snapshot.products) {
        for (const tag of new Set(tagsFor(product))) counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
      for (const tag of createdTags.get(projectPath) ?? []) if (!counts.has(tag)) counts.set(tag, 0);
      return [...counts].sort(([a], [b]) => codeUnitCompare(a, b)).map(([tag, count]) => ({ tag, products: count }));
    },
    createTag: async (id, tag) => {
      const normalized = normalizedTags([tag])[0];
      if (!normalized) throw siteError("UNKNOWN", "标签不能为空。");
      const projectPath = resolve(id);
      const snapshot = await load(projectPath);
      const counts = new Map<string, number>();
      for (const product of snapshot.products) for (const current of new Set(tagsFor(product))) counts.set(current, (counts.get(current) ?? 0) + 1);
      const created = createdTags.get(projectPath) ?? new Set<string>();
      created.add(normalized);
      createdTags.set(projectPath, created);
      if (!counts.has(normalized)) counts.set(normalized, 0);
      return [...counts].sort(([a], [b]) => codeUnitCompare(a, b)).map(([name, products]) => ({ tag: name, products }));
    },
    deleteTag: async (id, tag) => {
      const normalized = tag.trim().toLowerCase();
      const projectPath = resolve(id);
      return withLock(projectPath, async () => {
        await recoverDailyOutputTransaction(projectPath, pathsFor(await resolveProjectLayout(projectPath)));
        createdTags.get(projectPath)?.delete(normalized);
        const snapshot = await load(projectPath);
        const changed = snapshot.skuTags.map((row) => ({ ...row }));
        for (const row of changed) {
          if (typeof row.tags !== "string") continue;
          row.tags = row.tags.split(";").map((value) => value.trim().toLowerCase()).filter((value) => value && value !== normalized).join(";") || null;
        }
        try {
          await writeCsv(await projectFilePath(projectPath, PATHS.skuTags), changed, CSV_HEADERS.skuTags, ["sku"]);
          const viewRows = await readJsonl(await projectFilePath(projectPath, PATHS.productsView));
          for (const view of viewRows) {
            if (typeof view.handle === "string") Object.assign(view, aggregateTags(snapshot.skus, changed, view.handle));
          }
          await writeJsonl(await projectFilePath(projectPath, PATHS.productsView), viewRows, {
            primaryKey: ["handle"], fieldOrder: PRODUCT_FIELDS,
            floatFields: ["price_min", "price_max", "compare_at_max"],
          });
        } catch (error) {
          throw setError(error);
        }
        invalidate(projectPath);
        const refreshed = await load(projectPath);
        const counts = new Map<string, number>();
        for (const product of refreshed.products) for (const current of new Set(tagsFor(product))) counts.set(current, (counts.get(current) ?? 0) + 1);
        return [...counts].sort(([a], [b]) => codeUnitCompare(a, b)).map(([name, products]) => ({ tag: name, products }));
      }, { deviceId: ctx.deviceId, deviceName: ctx.deviceName, job: "products-delete-tag" });
    },
  };

  const overview: CoreService["overview"] = {
    get: async (id): Promise<OverviewData> => {
      const projectPath = resolve(id);
      const snapshot = await load(projectPath);
      const projectPaths = pathsFor(await resolveProjectLayout(projectPath));
      const analytics = await readAgentAnalyticsSnapshots({
        ga4Path: path.join(projectPath, projectPaths.agentGa4Snapshot),
        gscPath: path.join(projectPath, projectPaths.agentGscSnapshot),
        projectUrl: snapshot.config.base_url,
      });
      const readme = await readFile(await projectFilePath(projectPath, PATHS.readme), "utf8").catch(() => "");
      const userBlocks = readmeUserBlocks(readme);
      const activeSkus = snapshot.skus.filter((row) => row.status === "active").length;
      const activeProducts = snapshot.products.filter((row) => row.status === "active").length;
      const openIssues = snapshot.seoIssues.filter((issue) => issue.status === "open");
      const rate = activeSkus ? snapshot.latest.filter((row) => row.stock_status === "in_stock").length / activeSkus : null;
      const kpis: Kpi[] = [
        { key: "products", label: "在售产品", value: String(activeProducts || new Set(snapshot.skus.filter((row) => row.status === "active").map((row) => row.handle)).size) },
        { key: "skus", label: "在售 SKU", value: String(activeSkus) },
        { key: "online_rate", label: "有货率", value: rate === null ? "—" : `${(rate * 100).toFixed(1)}%`, tone: rate !== null && rate > 0.8 ? "ok" : "warn" },
        { key: "attention", label: "待处理 SEO 问题", value: String(openIssues.length), tone: openIssues.length ? "warn" : "ok" },
      ];
      const severityOrder = { high: 0, mid: 1, low: 2 } as const;
      const attention: AttentionItem[] = buildSeoIssueCounts(openIssues)
        .filter((item) => item.count > 0)
        .sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity] || b.count - a.count || codeUnitCompare(a.rule, b.rule))
        .slice(0, 5)
        .map((item) => ({
          severity: item.severity,
          text: `${item.rule === "desc_missing" ? "Meta description 缺失" : item.label}：${item.count} 个页面`,
          link: `/p/${encodeURIComponent(id)}/seo?rule=${encodeURIComponent(item.rule)}&status=open`,
          link_label: "查看 SEO 问题",
        }));
      if (!feedUrlsFromConfig(snapshot.config).length) {
        attention.unshift({ severity: "mid", text: "尚未填写 GMC feed", link: `/p/${id}/settings`, link_label: "配置 feed" });
      }
      const changelog = [...snapshot.runs].sort((a, b) => codeUnitCompare(b.started_at, a.started_at)).slice(0, 8)
        .map((run) => ({ date: run.started_at.slice(0, 10), text: `${run.job} · ${run.status}` }));
      const result = {
        kpis,
        attention,
        readme: { overview: userBlocks.overview, focus: userBlocks.focus },
        agent_instruction: `进入 ${path.basename(projectPath)} 后，先完整阅读 README.md，再按任务读取对应 index/ 数据。`,
        changelog,
        analytics,
      };
      return result;
    },
  };

  const seo: CoreService["seo"] = {
    getRuleSettings: async (id) => {
      const snapshot = await load(resolve(id));
      return buildSeoRuleSettings(snapshot.seoIssues, snapshot.config.seo?.ignore_rules ?? []);
    },
    summary: async (id): Promise<SeoSummary> => {
      const snapshot = await load(resolve(id));
      const open = snapshot.seoIssues.filter((issue) => issue.status === "open");
      const crawled = snapshot.seoPages.map((page) => page.last_crawled).sort(codeUnitCompare).at(-1);
      const titleRange = snapshot.config.seo?.title_range ?? [30, 60];
      const descriptionRange = snapshot.config.seo?.description_range ?? [120, 160];
      return {
        kpis: [
          { key: "pages", label: "抓取页面", value: String(snapshot.seoPages.length) },
          { key: "indexable", label: "可收录页面", value: String(snapshot.seoPages.filter((page) => page.indexable).length) },
          { key: "issues", label: "开放问题", value: String(open.length), tone: open.length ? "warn" : "ok" },
          { key: "high", label: "高优先级", value: String(open.filter((issue) => issue.severity === "high").length), tone: "danger" },
        ],
        crawled_at: crawled ? `${crawled}T00:00:00.000Z` : null,
        title_range: [...titleRange] as [number, number],
        description_range: [...descriptionRange] as [number, number],
        issue_counts: buildSeoIssueCounts(snapshot.seoIssues),
      };
    },
    listIssues: async (id, query) => {
      const snapshot = await load(resolve(id));
      const rows = snapshot.seoIssues.filter((issue) => (!query.filters?.severity || issue.severity === query.filters.severity)
        && (!query.filters?.status || issue.status === query.filters.status)
        && (!query.filters?.rules?.length || query.filters.rules.includes(issue.rule)));
      return paginate(rows, query, (row) => [row.url, row.rule, row.detail, row.severity, row.status], "severity", (row) => `${row.url}\u0000${row.rule}`);
    },
    pageBrief: async (id, url) => readSeoPageBrief(resolve(id), url),
    issueCandidates: async (id, url) => readSeoIssueCandidates(resolve(id), url),
    internalLinkContext: async (id, url) => readSeoInternalLinkContext(resolve(id), url),
    setIssueStatus: async (id, input): Promise<{ updated: number }> => {
      const projectPath = resolve(id);
      return withLock(projectPath, async () => {
        try {
          const [config, issues] = await Promise.all([
            readSiteConfig(projectPath),
            readJsonlAs<SeoIssue>(projectPath, PATHS.seoIssues),
          ]);
          const targets = new Map(input.targets.map((target) => [`${target.url}\n${target.rule}`, target]));
          const targetKeys = new Set(targets.keys());
          const currentIgnoreRules = config.seo?.ignore_rules ?? [];
          const ignoreRules: SeoIgnoreRule[] = input.status === "ignored"
            ? [...currentIgnoreRules, ...[...targets.values()].map(({ url, rule }) => ({ url, rule }))]
            : currentIgnoreRules.filter((entry) => !entry.url || !targetKeys.has(`${entry.url}\n${entry.rule}`));
          const nextIgnoreRules = normalizeSeoIgnoreRules(ignoreRules);
          const rulesChanged = JSON.stringify(currentIgnoreRules) !== JSON.stringify(nextIgnoreRules);
          const handledAt = new Date().toISOString();
          const nextIssues = issues.map((issue) => {
            if (!targetKeys.has(`${issue.url}\n${issue.rule}`) || issue.status === input.status) return issue;
            return { ...issue, status: input.status, handled_at: handledAt };
          });
          const updated = issues.reduce((count, issue, index) => count + (issue.status !== nextIssues[index]?.status ? 1 : 0), 0);
          if (rulesChanged) {
            const nextConfig: SiteConfig = { ...config, seo: { ...config.seo, ignore_rules: nextIgnoreRules } };
            await atomicWrite(await projectFilePath(projectPath, PATHS.site), serializeSiteConfig(nextConfig));
          }
          if (updated) await writeJsonl(await projectFilePath(projectPath, PATHS.seoIssues), nextIssues as unknown as JsonRecord[], "seo_issue");
          return { updated };
        } catch (error) {
          throw setError(error);
        } finally {
          invalidate(projectPath);
        }
      }, { deviceId: ctx.deviceId, deviceName: ctx.deviceName, job: "seo-set-issue-status" });
    },
    setRuleIgnored: async (id, rule, ignored): Promise<{ updated: number }> => {
      const projectPath = resolve(id);
      return withLock(projectPath, async () => {
        try {
          const [config, issues] = await Promise.all([
            readSiteConfig(projectPath),
            readJsonlAs<SeoIssue>(projectPath, PATHS.seoIssues),
          ]);
          const currentIgnoreRules = config.seo?.ignore_rules ?? [];
          const ignoreRules = ignored
            ? [...currentIgnoreRules, { rule }]
            : currentIgnoreRules.filter((entry) => entry.rule !== rule || !!entry.url);
          const nextIgnoreRules = normalizeSeoIgnoreRules(ignoreRules);
          const rulesChanged = JSON.stringify(currentIgnoreRules) !== JSON.stringify(nextIgnoreRules);
          const handledAt = new Date().toISOString();
          const nextIssues = issues.map((issue) => {
            if (issue.rule !== rule) return issue;
            if (ignored && issue.status === "open") return { ...issue, status: "ignored" as const, handled_at: handledAt };
            if (!ignored && issue.status === "ignored"
              && !nextIgnoreRules.some((entry) => entry.rule === rule && entry.url === issue.url)) {
              return { ...issue, status: "open" as const, handled_at: handledAt };
            }
            return issue;
          });
          const updated = issues.reduce((count, issue, index) => count + (issue.status !== nextIssues[index]?.status ? 1 : 0), 0);
          if (rulesChanged) {
            const nextConfig: SiteConfig = { ...config, seo: { ...config.seo, ignore_rules: nextIgnoreRules } };
            await atomicWrite(await projectFilePath(projectPath, PATHS.site), serializeSiteConfig(nextConfig));
          }
          if (updated) await writeJsonl(await projectFilePath(projectPath, PATHS.seoIssues), nextIssues as unknown as JsonRecord[], "seo_issue");
          return { updated };
        } catch (error) {
          throw setError(error);
        } finally {
          invalidate(projectPath);
        }
      }, { deviceId: ctx.deviceId, deviceName: ctx.deviceName, job: "seo-set-rule-ignored" });
    },
    listPages: async (id, query) => {
      const snapshot = await load(resolve(id));
      const rows = snapshot.seoPages.filter((page) => {
        if (query.filters?.page_type && page.page_type !== query.filters.page_type) return false;
        if (query.filters?.indexed === "yes" && page.google_indexed !== true) return false;
        if (query.filters?.indexed === "no" && page.google_indexed !== false) return false;
        if (query.filters?.indexed === "unchecked" && page.google_indexed !== null && page.google_indexed !== undefined) return false;
        return true;
      });
      return paginate(rows, query, (row) => [row.url, row.title, row.meta_description, row.page_type], "url", (row) => row.url);
    },
    listPageRows: async (id, query) => {
      const snapshot = await load(resolve(id));
      return listSeoPageRows(snapshot.seoPages, snapshot.seoIssues, query, snapshot.config.timezone);
    },
    listLinks: async (id, query) => {
      const snapshot = await load(resolve(id));
      return paginate(snapshot.seoLinks, query, (row) => [row.from, row.to, row.anchor, row.to_type], "from", (row) => `${row.from}\u0000${row.to}\u0000${row.anchor}`);
    },
    orphanPages: async (id) => {
      const snapshot = await load(resolve(id));
      return snapshot.seoPages.filter((page) => page.indexable && (page.links_internal_in ?? 0) === 0)
        .map((page) => page.url).sort(codeUnitCompare);
    },
    getPage: async (id, url) => {
      const snapshot = await load(resolve(id));
      return snapshot.seoPages.find((page) => page.url === url)
        ?? listSeoPageRows([], snapshot.seoIssues.filter((issue) => issue.url === url), { page: 1, pageSize: 0 }).rows[0] ?? null;
    },
    googleSiteUrl: async (url) => {
      let parsed: URL;
      try { parsed = new URL(url.includes("://") ? url : `https://${url}`); }
      catch { throw siteError("UNKNOWN", "网站地址无效。", url); }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw siteError("UNKNOWN", "网站地址必须使用 HTTP 或 HTTPS。", url);
      return `https://www.google.com/search?q=${encodeURIComponent(`site:${parsed.hostname}${parsed.pathname}`)}`;
    },
    indexHistory: async (id, url) => {
      const projectPath = resolve(id);
      const paths = await pathsForProject(projectPath);
      const historyPath = path.join(projectPath, paths.seoIndexHistory);
      try {
        const raw = await readFile(historyPath, "utf8");
        const entries = raw
          .split(/\r?\n/u)
          .filter((line) => line.trim().length > 0)
          .flatMap((line) => {
            try { return [JSON.parse(line) as import("@siteindex/shared").SeoIndexHistoryEntry]; }
            catch { return []; }
          });
        const filtered = url ? entries.filter((entry) => entry.url === url) : entries;
        return filtered.sort((a, b) => codeUnitCompare(b.checked_at, a.checked_at));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw siteError("PROJECT_UNREADABLE", "无法读取收录状态变化历史。", String(error));
      }
    },
  };

  const content: CoreService["content"] = {
    summary: async (id): Promise<ContentSummary> => {
      const snapshot = await load(resolve(id));
      const keywords = new Set(snapshot.keywords.map((row) => row.keyword.toLowerCase()));
      const uncovered = (snapshot.config.seo?.core_keywords ?? []).filter((keyword) => !keywords.has(keyword.toLowerCase()));
      const pagesByUrl = new Map(snapshot.seoPages.map((page) => [page.url, page]));
      const noSchema = snapshot.blogIndex.filter((row) => blogMatchesIssue(row, "no_schema", pagesByUrl)).length;
      const noLinks = snapshot.blogIndex.filter((row) => blogMatchesIssue(row, "no_links", pagesByUrl)).length;
      const linksOos = snapshot.blogIndex.filter((row) => blogMatchesIssue(row, "links_oos", pagesByUrl)).length;
      return {
        kpis: [
          { key: "blogs", label: "博客文章", value: String(snapshot.blogIndex.length) },
          { key: "no_schema", label: "缺少 schema", value: String(noSchema) },
          { key: "no_links", label: "正文无站内链接", value: String(noLinks) },
          { key: "links_oos", label: "链接到缺货产品", value: String(linksOos), tone: linksOos ? "warn" : "ok" },
          { key: "keywords", label: "关键词", value: String(snapshot.keywords.length) },
          { key: "uncovered", label: "未映射核心关键词", value: String(uncovered.length), tone: uncovered.length ? "warn" : "ok" },
        ],
        uncovered_core_keywords: uncovered,
      };
    },
    listBlog: async (id, query) => {
      const snapshot = await load(resolve(id));
      const pagesByUrl = new Map(snapshot.seoPages.map((page) => [page.url, page]));
      const rows = snapshot.blogIndex.map((row) => {
        const page = pagesByUrl.get(row.url);
        return page ? { ...row, has_article_schema: hasArticleSchema(page.schema_types) } : row;
      }).filter((row) => !query.filters?.issue || blogMatchesIssue(row, query.filters.issue, pagesByUrl));
      return paginate(rows, query, (row) => [row.url, row.title, row.slug, row.author, row.category, row.tags], "published_at", (row) => row.url);
    },
    listKeywords: async (id, query) => {
      const snapshot = await load(resolve(id));
      const rows = snapshot.keywords.filter((row) => (!query.filters?.role || row.role === query.filters.role)
        && (!query.filters?.status || row.status === query.filters.status));
      return paginate(rows, query, (row) => [row.keyword, row.target_url, row.cluster, row.intent, row.note], "keyword", (row) => row.keyword);
    },
    listDrafts: async () => [], // 旧接口保留；工作文件归用户管理。
  };

  const edm: CoreService["edm"] = {
    renderIndex: async (id) => {
      const projectPath = resolve(id);
      return withLock(projectPath, async () => {
        try {
          const layout = await resolveProjectLayout(projectPath);
          const paths = pathsFor(layout);
          await recoverDailyOutputTransaction(projectPath, paths);
          const snapshot = await load(projectPath);
          const rendered = renderEdmSkuIndex({
            products: snapshot.products,
            productDetails: snapshot.productDetails,
            skus: snapshot.skus,
            stock: snapshot.skuStock,
            skuMedia: snapshot.skuMedia,
            skuTags: snapshot.skuTags,
            siteCurrency: snapshot.config.currency,
            discountTiers: snapshot.config.edm?.discount_tiers,
            grouping: snapshot.config.sku_grouping,
          });
          return {
            content: rendered.content,
            sku_count: rendered.skuCount,
            missing_image_count: rendered.missingImageCount,
          };
        } catch (error) {
          if (error instanceof SkuGroupingRuleError) {
            throw siteError("CONFIG_INVALID", "SKU 分组规则无效，无法渲染 EDM 清单。");
          }
          if (isSiteIndexError(error)) {
            switch (error.code) {
              case "LOCKED":
                throw siteError(error.code, error.message);
              case "PROJECT_NOT_FOUND":
                throw siteError("PROJECT_NOT_FOUND", "找不到项目配置文件，无法渲染 EDM 清单。");
              case "CONFIG_INVALID":
                throw siteError("CONFIG_INVALID", "项目配置无效，无法渲染 EDM 清单。");
              case "EDM_CURRENCY_INVALID":
                throw siteError(error.code, error.message);
              default:
                throw siteError("WRITE_FAILED", "读取项目数据或渲染 EDM 清单失败。");
            }
          }
          throw siteError("WRITE_FAILED", "读取项目数据或渲染 EDM SKU 清单失败。");
        }
      }, { deviceId: ctx.deviceId, deviceName: ctx.deviceName, job: "edm-render-index" });
    },
    setDiscountTier: async (id, sku, discountTier) => {
      const projectPath = resolve(id);
      return withLock(projectPath, async () => {
        await recoverDailyOutputTransaction(projectPath, pathsFor(await resolveProjectLayout(projectPath)));
        const snapshot = await load(projectPath);
        const tiers = configuredDiscountTiers(snapshot.config.edm?.discount_tiers);
        if (discountTier !== null && (!Number.isInteger(discountTier) || !tiers.has(discountTier))) {
          throw siteError("EDM_DISCOUNT_TIER_INVALID", "折扣档位必须是项目已配置的百分比。");
        }
        await upsertLedger(projectPath, "sku_tags", [{ sku, discount_tier: discountTier }]);
        invalidate(projectPath);
        return { sku, discount_tier: discountTier };
      }, { deviceId: ctx.deviceId, deviceName: ctx.deviceName, job: "edm-set-discount-tier" });
    },
    candidates: async (id, query: EdmCandidatesQuery) => readEdmCandidates(resolve(id), query),
    mediaGaps: async (id, query: EdmMediaGapsQuery) => readEdmMediaGaps(resolve(id), query),
    campaignSafety: async (id, query: EdmCampaignSafetyQuery) => readEdmCampaignSafety(resolve(id), query),
    summary: async (id) => {
      const snapshot = await load(resolve(id));
      const result = { total: snapshot.products.length, feed: 0, manual: 0, none: 0 };
      for (const product of snapshot.products) result[product.image_source] += 1;
      return result;
    },
    listImages: async (id, query) => {
      const snapshot = await load(resolve(id));
      const activeSkus = snapshot.skus.filter((sku) => sku.status === "active");
      const skuById = new Map(activeSkus.map((sku) => [sku.sku, sku]));
      const latestBySku = new Map(snapshot.latest.map((row) => [row.sku, row]));
      const families = edmFamilies(activeSkus, snapshot.config.sku_grouping);
      const parentOnly = query.filters?.parent_only !== false;
      const childrenByParent = new Map(families.map((group) => [group.parent, group.children]));
      const media = latestLedgerRows(snapshot.skuMedia.filter((row) => row.image_role === "main"), "sku");
      let sourceRows: SkuImageRow[];
      const imageRow = (sku: SkuRecord) => imageRowForSku(sku, latestBySku, media, snapshot.productDetails);
      if (parentOnly) {
        const grouped = new Set(families.flatMap((group) => [group.parent, ...group.children]));
        sourceRows = [...families.flatMap(({ parent, children }) => {
          const row = parentImageRow(parent, children, skuById, latestBySku, media, snapshot.productDetails);
          return row ? [row] : [];
        }), ...activeSkus.filter((sku) => !grouped.has(sku.sku)).map(imageRow)];
      } else sourceRows = activeSkus.map(imageRow);
      sourceRows = sourceRows.map((row) => {
        const ids = [row.sku, ...(parentOnly ? childrenByParent.get(row.sku) ?? [] : [])];
        const images = resolveEdmImages(ids, skuById, media, snapshot.productDetails, latestBySku);
        return {
          ...row,
          feed_image_url: images.feed_image_url ?? images.feed_source_url,
          manual_image_url: images.manual_image_url ?? images.manual_source_url,
          used: images.image_source,
          preferred_source: images.preferred_source,
        };
      }).sort((a, b) => compareKeys(a.sku, b.sku));
      const galleries = new Map(snapshot.productDetails.map((detail) => [detail.handle, detail.gallery]));
      const tagsBySku = latestLedgerRows(snapshot.skuTags, "sku");
      const tiers = configuredDiscountTiers(snapshot.config.edm?.discount_tiers);
      const rows = sourceRows.map((row) => {
        const handle = skuById.get(row.sku)?.handle
          ?? childrenByParent.get(row.sku)?.map((child) => skuById.get(child)?.handle).find((value) => !!value);
        const first = row.used === "feed" ? row.feed_image_url
          : row.used === "manual" ? row.manual_image_url
          : (row.manual_image_url ?? row.feed_image_url);
        const gallery = [...new Set([first, ...(handle ? galleries.get(handle) ?? [] : [])]
          .map(sanitizeProductImageUrl).filter((url): url is string => !!url))];
        return { ...row, discount_tier: selectedTier(tagsBySku.get(row.sku)?.discount_tier, tiers),
          ...(gallery.length > 1 ? { gallery_urls: gallery } : {}) };
      }).filter((row) => {
        if (query.filters?.view === "in_stock") return row.stock_status === "in_stock";
        if (query.filters?.view === "no_feed") return row.feed_image_url === null;
        if (query.filters?.view === "no_manual") return row.manual_image_url === null;
        if (query.filters?.view === "has_manual") return row.manual_image_url !== null;
        if (query.filters?.view === "none") return row.feed_image_url === null && row.manual_image_url === null;
        return true;
      });
      return paginate(rows, query, (row) => [row.sku, row.title, row.variant_title, ...(childrenByParent.get(row.sku) ?? [])], "sku", (row) => row.sku);
    },
    setManualImage: async (id, sku, imageUrl) => {
      const projectPath = resolve(id);
      return withLock(projectPath, async () => {
        await recoverDailyOutputTransaction(projectPath, pathsFor(await resolveProjectLayout(projectPath)));
        const snapshot = await load(projectPath);
        const record = snapshot.skus.find((row) => row.sku === sku);
        const activeSkus = snapshot.skus.filter((row) => row.status === "active");
        const parentGroup = edmFamilies(activeSkus, snapshot.config.sku_grouping).find((group) => group.parent === sku);
        const targetSkus = record || parentGroup ? [sku] : [];
        if (targetSkus.length === 0) throw siteError("UNKNOWN", "找不到指定 SKU。", sku);
        let normalizedUrl: string | null = null;
        if (imageUrl !== null) {
          const checked = normalizeImagePublicUrl(imageUrl);
          if (!checked.url) {
            throw siteError(
              "UNKNOWN",
              checked.needsReview
                ? "图片地址必须是有效的 HTTP/HTTPS URL，且不含认证信息、片段或未识别查询参数。"
                : "图片地址不能为空或使用系统占位图。",
            );
          }
          normalizedUrl = checked.url;
        }
        const updatedAt = localDate(snapshot.config.timezone);
        const targetSet = new Set(targetSkus);
        const previousMain = new Map(snapshot.skuMedia.filter((row) => row.image_role === "main").map((row) => [row.sku, row]));
        const rows = snapshot.skuMedia.filter((row) => !(targetSet.has(String(row.sku ?? "")) && row.image_role === "main"));
        if (normalizedUrl) {
          for (const targetSku of targetSkus) {
            const previous = previousMain.get(targetSku);
            if (previous?.image_url === normalizedUrl) {
              rows.push({ ...previous, updated_at: updatedAt, image_source_preference: "manual" });
            } else {
              rows.push({
                sku: targetSku, image_role: "main", image_url: normalizedUrl, alt_text: null,
                source: /mailchimp|mcusercontent\.com/i.test(normalizedUrl) ? "mailchimp" : "cdn",
                width: null, height: null, updated_at: updatedAt, media_id: null, source_hash: null,
                image_source_preference: "manual",
              });
            }
          }
        } else {
          for (const targetSku of targetSkus) rows.push({
            sku: targetSku, image_role: "main", image_url: null, alt_text: null, source: null,
            width: null, height: null, updated_at: updatedAt, media_id: null, source_hash: null,
            image_source_preference: "feed",
          });
        }
        await writeCsv(await projectFilePath(projectPath, PATHS.skuMedia), rows, CSV_HEADERS.skuMediaV3, ["sku", "image_role"]);
        await buildViews(projectPath, { date: snapshot.asOf });
        invalidate(projectPath);
        const after = await load(projectPath);
        const afterMedia = latestLedgerRows(after.skuMedia.filter((row) => row.image_role === "main"), "sku");
        if (parentGroup) {
          const afterSkuById = new Map(after.skus.filter((row) => row.status === "active").map((row) => [row.sku, row]));
          const afterLatestBySku = new Map(after.latest.map((row) => [row.sku, row]));
          const parentRow = parentImageRow(parentGroup.parent, parentGroup.children, afterSkuById, afterLatestBySku, afterMedia, after.productDetails);
          if (parentRow) return parentRow;
        }
        const afterRecord = after.skus.find((row) => row.sku === sku);
        if (!afterRecord) throw siteError("UNKNOWN", "找不到指定 SKU。", sku);
        return imageRowForSku(afterRecord, new Map(after.latest.map((row) => [row.sku, row])), afterMedia, after.productDetails);
      }, { deviceId: ctx.deviceId, deviceName: ctx.deviceName, job: "edm-set-manual-image" });
    },
    setImageSource: async (id, sku, source) => {
      const projectPath = resolve(id);
      return withLock(projectPath, async () => {
        await recoverDailyOutputTransaction(projectPath, pathsFor(await resolveProjectLayout(projectPath)));
        if (source !== "feed" && source !== "manual") throw siteError("UNKNOWN", "图片来源必须是 feed 或 manual。", String(source));
        const snapshot = await load(projectPath);
        const record = snapshot.skus.find((row) => row.sku === sku);
        const activeSkus = snapshot.skus.filter((row) => row.status === "active");
        const parentGroup = edmFamilies(activeSkus, snapshot.config.sku_grouping).find((group) => group.parent === sku);
        if (!record && !parentGroup) throw siteError("UNKNOWN", "找不到指定 SKU。", sku);
        const currentMedia = latestLedgerRows(snapshot.skuMedia.filter((row) => row.image_role === "main"), "sku");
        const currentRow = currentMedia.get(sku);
        const skuById = new Map(activeSkus.map((row) => [row.sku, row]));
        const currentLatest = new Map(snapshot.latest.map((row) => [row.sku, row]));
        const currentImages = resolveEdmImages(parentGroup ? [sku, ...parentGroup.children] : [sku], skuById,
          currentMedia, snapshot.productDetails, currentLatest);
        if (source === "manual" && !(currentImages.manual_image_url ?? currentImages.manual_source_url)) {
          throw siteError("UNKNOWN", "请先为该 SKU 设置有效的手动图片地址。", sku);
        }
        const changed = currentRow?.image_source_preference !== source;
        const rows = snapshot.skuMedia.map((row) => row.sku === sku && row.image_role === "main" && changed
          ? { ...row, image_source_preference: source } : row);
        if (!currentRow && changed) rows.push({
          sku, image_role: "main", image_url: null, alt_text: null, source: null,
          width: null, height: null, updated_at: localDate(snapshot.config.timezone), media_id: null,
          source_hash: null, image_source_preference: source,
        });
        if (changed) {
          await writeCsv(await projectFilePath(projectPath, PATHS.skuMedia), rows, CSV_HEADERS.skuMediaV3, ["sku", "image_role"]);
          await buildViews(projectPath, { date: snapshot.asOf });
          invalidate(projectPath);
        }
        const after = changed ? await load(projectPath) : snapshot;
        const afterMedia = latestLedgerRows(after.skuMedia.filter((row) => row.image_role === "main"), "sku");
        if (parentGroup) {
          const afterSkuById = new Map(after.skus.filter((row) => row.status === "active").map((row) => [row.sku, row]));
          const afterLatestBySku = new Map(after.latest.map((row) => [row.sku, row]));
          const parentRow = parentImageRow(parentGroup.parent, parentGroup.children, afterSkuById, afterLatestBySku, afterMedia, after.productDetails);
          if (parentRow) return parentRow;
        }
        const afterRecord = after.skus.find((row) => row.sku === sku);
        if (!afterRecord) throw siteError("UNKNOWN", "找不到指定 SKU。", sku);
        return imageRowForSku(afterRecord, new Map(after.latest.map((row) => [row.sku, row])), afterMedia, after.productDetails);
      }, { deviceId: ctx.deviceId, deviceName: ctx.deviceName, job: "edm-set-image-source" });
    },
    buildCommand: async (id, input: EdmCommandInput) => {
      const projectPath = resolve(id);
      const snapshot = await load(projectPath);
      const paths = await pathsForProject(projectPath);
      const quote = (value: string) => `"${value.replace(/"/g, '\\"')}"`;
      const brandName = snapshot.config.brand.name || id;
      const theme = input.theme.trim() || "当前 EDM 活动";
      const requestedSkus = (input.skus ?? []).map((sku) => sku.trim()).filter(Boolean);
      const fallbackSkus = snapshot.skuStock
        .filter((row) => row.stock_status === "in_stock")
        .slice(0, Math.max(1, Math.min(input.count || 12, 20)))
        .map((row) => row.sku);
      const targetSkus = requestedSkus.length ? requestedSkus : fallbackSkus;
      const baseCmd = `siteindex edm render ${quote(id)} ${quote("<用户指定的活动目录>")}`;
      const renderCmd = input.promo_code ? `${baseCmd} --promo-code ${quote(input.promo_code)}` : baseCmd;
      const lines = [
        `请使用 edm-builder 技能为「${brandName}」准备并生成 EDM 邮件：`,
        `- 项目目录：${projectPath}`,
        `- 活动主题：${theme}`,
        `- 目标商品（${targetSkus.length || input.count} 个）：${targetSkus.length ? targetSkus.slice(0, 30).join(", ") : "按库存有货且可推广商品筛选"}`,
      ];
      if (input.promo_code) lines.push(`- 优惠码：${input.promo_code}`);
      lines.push(
        `- 参考数据：先阅读 ${paths.readme}、${paths.contextBrief}、${paths.skuMedia} 与 ${paths.designBrand}`,
        `- 渲染命令：${renderCmd}`,
      );
      return lines.join("\n");
    },
  };

  const design: CoreService["design"] = {
    get: async (id) => {
      const projectPath = resolve(id);
      const paths = await pathsForProject(projectPath);
      const designDir = path.dirname(path.join(projectPath, paths.designTokens));
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const before = await stat(designDir).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return null;
          throw error;
        });
        const tokens = await readJsonAs<DesignTokens | null>(projectPath, paths.designTokens, null, paths);
        const screenshotsPath = path.join(projectPath, paths.designScreenshots);
        const names = await readdir(screenshotsPath).catch(() => []);
        const after = await stat(designDir).catch(() => null);
        if (before?.ino !== after?.ino || before?.mtimeMs !== after?.mtimeMs) continue;
        // A staged batch means the missing directory may be between the two publication renames.
        if (!before && (await readdir(path.dirname(designDir))).some((name) => name.startsWith(`${path.basename(designDir)}.batch-`))) continue;
        return {
          tokens,
          screenshots: names.sort(codeUnitCompare).map((name) => ({ name, path: path.join(screenshotsPath, name) })),
          artifact_paths: { tokens: paths.designTokens, brand: paths.designBrand },
        };
      }
      throw siteError("PROJECT_UNREADABLE", "设计采集批次正在发布，请稍后重试。");
    },
  };

  const readme: CoreService["readme"] = {
    get: async (id): Promise<ReadmeData> => withOperationError("readme.get", async (setProjectPath) => {
      const projectPath = resolve(id);
      setProjectPath(projectPath);
      const snapshot = await load(projectPath);
      const readmePath = await projectFilePath(projectPath, PATHS.readme);
      const markdown = await readFile(readmePath, "utf8").catch(() => "");
      const updatedAt = await stat(readmePath).then((value) => value.mtime.toISOString()).catch(() => null);
      const auto_blocks = parseReadmeAutoBlocks(markdown)
        .map(({ id }) => ({
          id,
          title: (README_AUTO_BLOCK_TITLES as Record<string, string>)[id] ?? id,
          updated_at: updatedAt,
          schedule: Object.entries(snapshot.config.schedule)
            .filter(([, value]) => "enabled" in value && value.enabled)
            .map(([job, value]) => `${job} ${(value as { time: string }).time}`)
            .join("、"),
        }));
      const missing_user_blocks = missingReadmeUserBlocks(markdown);
      return {
        revision: configRevision(markdown), user_blocks: readmeUserBlocks(markdown), auto_blocks, folder_map: [],
        ...(missing_user_blocks.length ? { missing_user_blocks } : {}),
      };
    }),
    saveUserBlocks: async (id, blocks, options) => withOperationError("readme.saveUserBlocks", async (setProjectPath) => {
      const projectPath = resolve(id);
      setProjectPath(projectPath);
      await assertProjectStorageLocal(projectPath);
      await withLock(projectPath, async () => {
        const readmePath = await projectFilePath(projectPath, PATHS.readme);
        const current = await readFile(readmePath, "utf8").catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return "";
          throw error;
        });
        if (options?.revision !== undefined && options.revision !== configRevision(current)) {
          throw siteError("CONFIG_INVALID", "README 已在别处更新，请刷新后再保存。");
        }
        const blockKeys = ["overview", "focus", "rules"] as const;
        if (options && !options.dirty_paths && !options.clear) throw siteError("CONFIG_INVALID", "README 保存必须指定修改的区块。");
        const selected = new Set<string>(options ? [...(options.dirty_paths ?? []), ...(options.clear ?? [])] : blockKeys);
        let markdown = current || "# 项目说明\n";
        for (const key of selected) {
          if (!(blockKeys as readonly string[]).includes(key)) throw siteError("CONFIG_INVALID", "README 区块无效。", key);
          const section = key as keyof typeof README_USER_SECTION_TITLES;
          const value = options?.clear?.includes(section) ? "" : blocks[section];
          if (typeof value !== "string") throw siteError("CONFIG_INVALID", "README 区块内容无效。", key);
          if (options && !value.trim() && !options.clear?.includes(section) && readmeUserBlocks(current)[section]) {
            throw siteError("CONFIG_INVALID", "清空已有 README 区块需要明确的清空操作。", key);
          }
          const targetTitle = findReadmeUserSection(markdown, section)?.title ?? README_USER_SECTION_TITLES[section][0];
          markdown = replaceReadmeSection(markdown, targetTitle, value);
        }
        if (!selected.size || markdown === current) return;
        await atomicWrite(readmePath, markdown);
        if (await readFile(readmePath, "utf8") !== markdown) {
          throw siteError("WRITE_FAILED", "README 用户区块写入后回读校验不一致，请检查 README.md 权限与内容。", readmePath);
        }
        invalidate(projectPath);
      }, { deviceId: ctx.deviceId, deviceName: ctx.deviceName, job: "readme-save" });
    }),
    refresh: async (id) => withOperationError("readme.refresh", async (setProjectPath) => {
      const projectPath = resolve(id);
      setProjectPath(projectPath);
      const result = await runJob({ projectPath, job: "readme", trigger: "manual" }, () => undefined);
      if (result.status === "failed") throw siteError("WRITE_FAILED", result.summary, result.errors?.join("\n"));
      return { runId: result.runId };
    }),
  };

  const folders: CoreService["folders"] = {
    list: async () => [],
    create: async () => [],
    describe: async () => [],
  };

  const categories: CoreService["categories"] = {
    get: async (id) => withOperationError("categories.get", async (setProjectPath) => {
      const projectPath = resolve(id);
      setProjectPath(projectPath);
      const source = await readSiteConfigSource(projectPath);
      return { ...source.config.categories, revision: configRevision(source.content) };
    }),
    preview: async (id, config) => categoryPreview(await load(resolve(id)), config),
    save: async (id, config, options) => withOperationError("categories.save", async (setProjectPath) => {
      const projectPath = resolve(id);
      setProjectPath(projectPath);
      await assertProjectStorageLocal(projectPath);
      return withLock(projectPath, async () => {
        await recoverDailyOutputTransaction(projectPath, pathsFor(await resolveProjectLayout(projectPath)));
        const snapshot = await load(projectPath);
        const saved = await saveConfigSection(projectPath, "categories", config, options);
        config = saved.config.categories;
        const preview = categoryPreview(snapshot, config);
        const skus = applyCategoryConfig(snapshot.skus, config);
        try {
          await writeJsonl(await projectFilePath(projectPath, PATHS.skus), skus as unknown as JsonRecord[], "sku");
          const latest = new Map(snapshot.latest.map((row) => [row.sku, row.stock_status]));
          const categoryRows: Category[] = preview.categories.map((category) => {
            const members = skus.filter((sku) => sku.status === "active" && (sku.category === category.slug || sku.categories?.includes(category.slug)));
            return {
              slug: category.slug,
              name: category.name,
              url: category.url,
              parent: null,
              source: config.mode,
              product_count: new Set(members.map((sku) => sku.handle)).size,
              sku_count: members.length,
              in_stock_count: members.filter((sku) => latest.get(sku.sku) === "in_stock").length,
              intro_text_words: null,
              last_seen: snapshot.asOf,
            };
          });
          await atomicWrite(await projectFilePath(projectPath, PATHS.categories), `${JSON.stringify(categoryRows, null, 2)}\n`);
          await buildViews(projectPath, { date: snapshot.asOf });
        } catch (error) {
          invalidate(projectPath);
          throw setError(error);
        }
        invalidate(projectPath);
        return { ...preview, revision: saved.revision };
      }, { deviceId: ctx.deviceId, deviceName: ctx.deviceName, job: "categories-save" });
    }),
  };

  const schedule: CoreService["schedule"] = {
    get: async (id): Promise<ScheduleState> => {
      const source = await readSiteConfigSource(resolve(id));
      const config = source.config.schedule;
      const next_runs = (["daily", "validate", "weekly", "readme", "monthly"] as const).map((job) => ({ job, at: null }));
      return { config, revision: configRevision(source.content), registered: false, next_runs };
    },
    save: async (id, config, options) => withOperationError("schedule.save", async (setProjectPath) => {
      const projectPath = resolve(id);
      setProjectPath(projectPath);
      await assertProjectStorageLocal(projectPath);
      return withLock(projectPath, async () => {
        const saved = await saveConfigSection(projectPath, "schedule", config, options);
        return { config: saved.config.schedule, revision: saved.revision, registered: false,
          next_runs: (["daily", "validate", "weekly", "readme", "monthly"] as const).map((job) => ({ job, at: null })) };
      }, { deviceId: ctx.deviceId, deviceName: ctx.deviceName, job: "schedule-save" });
    }),
  };

  const runner: CoreService["runner"] = {
    get: async (id): Promise<RunnerState> => {
      const projectPath = resolve(id);
      const runnerInfo = await readRunner(projectPath);
      const thisDevice = { device_id: ctx.deviceId, device_name: ctx.deviceName ?? "SiteIndex" };
      return { runner: runnerInfo?.device_id === ctx.deviceId && ctx.deviceName
        ? { ...runnerInfo, device_name: ctx.deviceName } : runnerInfo,
      this_device: thisDevice, is_this_device: runnerInfo?.device_id === thisDevice.device_id };
    },
  };

  const todos: CoreService["todos"] = {
    list: async (id): Promise<ProjectTodosResult> => {
      const projectPath = resolve(id);
      const lockOptions = { deviceId: ctx.deviceId, deviceName: ctx.deviceName, job: "todos-scan" };
      try {
        return await withLock(projectPath, async () => {
          const previous = await readTodoFindings(projectPath);
          const observedAt = new Date().toISOString();
          let generated: ReturnType<typeof generateTodoRuleFindings> | null = null;
          let timezone = "UTC";
          try {
            const snapshot = await load(projectPath);
            timezone = snapshot.config.timezone || "UTC";
            const paths = await pathsForProject(projectPath);
            const collectedAt = async (relativePath: string): Promise<string | null> => {
              try { return (await stat(absoluteProjectPath(projectPath, relativePath, paths))).mtime.toISOString(); }
              catch (error) {
                if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "ENOTDIR") return null;
                throw error;
              }
            };
            const [seoAt, skusAt, latestAt, siteAt, stockViewAt, mediaAt, tagsAt] = await Promise.all([
              collectedAt(PATHS.seoIssues), collectedAt(PATHS.skus), collectedAt(PATHS.inventoryLatest),
              collectedAt(PATHS.site), collectedAt(PATHS.skuStockView),
              collectedAt(PATHS.skuMedia), collectedAt(PATHS.skuTags),
            ]);
            const eventDirectory = absoluteProjectPath(projectPath, PATHS.eventsDir, paths);
            let eventRows: InventoryEvent[] = [];
            let eventsAt: string | null = null;
            let eventsStatus: TodoRuleSnapshot<InventoryEvent>["status"] = "partial";
            try {
              const eventFiles = (await readdir(eventDirectory)).filter((name) => /^\d{4}-\d{2}\.jsonl$/u.test(name)).sort(compareKeys);
              const [rowsByMonth, stamps] = await Promise.all([
                Promise.all(eventFiles.map((name) => readJsonlAs<InventoryEvent>(projectPath, `${PATHS.eventsDir}/${name}`, paths))),
                Promise.all(eventFiles.map(async (name) => {
                  try { return (await stat(path.join(eventDirectory, name))).mtime.toISOString(); }
                  catch (error) {
                    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
                    throw error;
                  }
                })),
              ]);
              eventRows = rowsByMonth.flat();
              const presentStamps = stamps.filter((stamp): stamp is string => stamp !== null).sort(compareKeys);
              eventsAt = presentStamps.at(-1) ?? (eventFiles.length ? null : await collectedAt(PATHS.eventsDir));
              eventsStatus = eventFiles.length ? stamps.every((stamp) => stamp !== null) ? "complete" : "partial"
                : eventsAt ? "complete" : "partial";
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== "ENOENT" && (error as NodeJS.ErrnoException).code !== "ENOTDIR") throw error;
            }
            const ruleSnapshot = <T>(
              rows: readonly T[],
              at: string | null,
              status: TodoRuleSnapshot<T>["status"] = at ? "complete" : "partial",
            ): TodoRuleSnapshot<T> => ({
              status, collected_at: at, rows,
            });
            const edmResult = await readEdmCandidates(projectPath, { stock: "any", include_excluded: true });
            const edmStatus: TodoRuleSnapshot<TodoRuleEdmCandidate>["status"] = edmResult.metadata.quality === "unreliable"
              ? "failed"
              : edmResult.metadata.quality === "complete" && edmResult.data ? "complete" : "partial";
            const skuKeys = new Set(snapshot.skus.map((row) => row.sku));
            const stockKeys = new Set(snapshot.skuStock.map((row) => row.sku));
            const mediaKeys = new Set(snapshot.skuMedia.map((row) => String(row.sku ?? "")));
            const tagKeys = new Set(snapshot.skuTags.map((row) => String(row.sku ?? "")));
            const source = (sourcePath: PathKey, recordKey: string, at: string | null): TodoRuleSourceReference | null =>
              at && recordKey ? { path: sourcePath, record_key: recordKey, collected_at: at } : null;
            const edmCandidates = (edmResult.data?.rows ?? []).map((candidate) => ({
              candidate,
              sources: [
                skuKeys.has(candidate.sku) ? source("skus", candidate.sku, skusAt) : null,
                stockKeys.has(candidate.sku) ? source("skuStockView", candidate.sku, stockViewAt) : null,
                mediaKeys.has(candidate.sku) ? source("skuMedia", candidate.sku, mediaAt) : null,
                tagKeys.has(candidate.sku) ? source("skuTags", candidate.sku, tagsAt) : null,
                source("site", "edm", siteAt),
              ].filter((item): item is TodoRuleSourceReference => item !== null),
            }));
            generated = generateTodoRuleFindings({
              observed_at: observedAt,
              seo_issues: ruleSnapshot(snapshot.seoIssues, seoAt),
              skus: ruleSnapshot(snapshot.skus, skusAt),
              inventory_latest: ruleSnapshot(snapshot.latest, latestAt),
              inventory_events: ruleSnapshot(eventRows, eventsAt, eventsStatus),
              site: ruleSnapshot([{ sku_grouping: snapshot.config.sku_grouping }], siteAt),
              edm_candidates: { status: edmStatus, collected_at: edmResult.metadata.collected_at, rows: edmCandidates },
              runs: ruleSnapshot(snapshot.runs, await collectedAt(PATHS.runs)),
            });
            const catalogGaps = previous.filter((finding) => finding.rule_id === "catalog_gap");
            if (catalogGaps.length) {
              const findingsByKey = new Map(generated.findings.map((finding) => [finding.dedupe_key, finding]));
              for (const finding of catalogGaps) if (!findingsByKey.has(finding.dedupe_key)) findingsByKey.set(finding.dedupe_key, finding);
              generated = { ...generated, findings: [...findingsByKey.values()] };
            }
          } catch {
            generated = null;
          }

          const { disabledIds, customRules } = await readTodoRules(projectPath);
          const scan: TodoRuleScanSummary = generated?.scan ?? { status: "failed", evaluated_at: observedAt };
          const filteredGenerated = generated?.findings.filter((finding) => !disabledIds.has(finding.rule_id)) ?? [];
          const findings = mergeTodoFindings(previous, filteredGenerated, scan, customRules, observedAt);
          if (generated && scan.status !== "not_run") await writeTodoFindings(projectPath, findings);
          const visibleFindings = findings.filter((finding) => !disabledIds.has(finding.rule_id));
          const states = generated
            ? await reconcileTodoManualStates(projectPath, findings, scan, timezone)
            : await readTodoManualStates(projectPath);
          return { items: projectTodoItems(visibleFindings, states), scan };
        }, lockOptions);
      } catch (error) {
        if (isSiteIndexError(error) && (error.code === "LOCKED" || error.code === "PROJECT_CLOUD_SYNC_UNSUPPORTED")) {
          const [previous, states, { disabledIds, customRules }] = await Promise.all([
            readTodoFindings(projectPath),
            readTodoManualStates(projectPath),
            readTodoRules(projectPath),
          ]);
          const scan: TodoRuleScanSummary = { status: "not_run", evaluated_at: null };
          const findings = mergeTodoFindings(previous, [], scan, customRules, new Date().toISOString());
          const visibleFindings = findings.filter((finding) => !disabledIds.has(finding.rule_id));
          return { items: projectTodoItems(visibleFindings, states), scan };
        }
        throw setError(error);
      }
    },
    update: async (id, input: UpdateTodoManualInput): Promise<TodoManualState> => {
      const projectPath = resolve(id);
      return withLock(projectPath, async () => {
        const exists = input.dedupe_key.startsWith(CUSTOM_TODO_PREFIX)
          ? (await readTodoRules(projectPath)).customRules.some((rule) =>
            rule.enabled !== false && CUSTOM_TODO_PREFIX + rule.id === input.dedupe_key)
          : (await readTodoFindings(projectPath)).some((finding) => finding.dedupe_key === input.dedupe_key);
        if (!exists) {
          throw siteError("UNKNOWN", "待办项已不存在或尚未扫描，请刷新待办列表后重试。", input.dedupe_key);
        }
        try { return await updateTodoManualState(projectPath, input); }
        catch (error) { throw setError(error); }
      }, { deviceId: ctx.deviceId, deviceName: ctx.deviceName, job: "todos-update" });
    },
    history: async (id, dedupeKey): Promise<TodoManualHistoryEntry[]> => {
      try { return await readTodoManualHistory(resolve(id), dedupeKey); }
      catch (error) { throw setError(error); }
    },
    listRules: async (id) => withOperationError("todos.listRules", async (setProjectPath) => {
      const projectPath = resolve(id);
      setProjectPath(projectPath);
      const { rules } = await readTodoRules(projectPath);
      return rules;
    }),
    saveRules: async (id, input) => withOperationError("todos.saveRules", async (setProjectPath) => {
      const projectPath = resolve(id);
      setProjectPath(projectPath);
      await assertProjectStorageLocal(projectPath);
      return withLock(projectPath, async () => {
        const rules = await saveTodoRules(projectPath, input);
        invalidate(projectPath);
        return rules;
      }, { deviceId: ctx.deviceId, deviceName: ctx.deviceName, job: "todos-rules-save" });
    }),
  };

  const validateProject = async (id: ProjectId, selectedPath?: string, trigger: ValidationReport["trigger"] = "manual"): Promise<ValidationReport> => {
    const projectPath = resolve(id);
    try {
      const paths = pathsFor(await resolveProjectLayout(projectPath));
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const overlay = await readDailyOutputTransactionOverlay(projectPath, paths);
        const ignored = overlay ? new Set(overlay.files.keys()) : undefined;
        const before = await snapshotFingerprint(projectPath, SNAPSHOT_FILE_PATHS, ignored);
        const report = await validateProjectFiles(projectPath, {
          trigger,
          ...(selectedPath ? { selectedPath } : {}),
          ...(overlay ? { readOverrides: overlay.files } : {}),
        });
        const after = await snapshotFingerprint(projectPath, SNAPSHOT_FILE_PATHS, ignored);
        const overlayAfter = await readDailyOutputTransactionOverlay(projectPath, paths);
        if (before === after && (!overlayAfter || overlayAfter.signature === overlay?.signature) && (overlay || !overlayAfter)) return report;
      }
      throw siteError("PROJECT_UNREADABLE", "daily 数据正在变化，无法完成一致校验，请稍后重试。", projectPath);
    } catch (error) {
      if (error instanceof Error && /路径必须/.test(error.message)) throw siteError("PATH_OUTSIDE_PROJECT", "校验路径必须位于项目目录内。", selectedPath ?? "");
      throw setError(error);
    }
  };

  const files: CoreService["files"] = {
    lastReport: async (id) => await readJsonAs<ValidationReport | null>(resolve(id), PATHS.validation, null),
    validate: validateProject,
    repair: async (id, relativePath, action) => {
      const projectPath = resolve(id);
      const normalized = relativePath.replaceAll("\\", "/").replace(/^\.\//, "");
      let repairResult: { quarantine_path: string } | void;
      try {
        repairResult = await withLock(projectPath, async () => {
          await recoverDailyOutputTransaction(projectPath, pathsFor(await resolveProjectLayout(projectPath)));
          return repairProjectFile(projectPath, relativePath, action, {
            runJob: (job, only) => runJob({ projectPath, job, trigger: "manual", ...(only ? { only } : {}) }, () => undefined),
          });
        }, { deviceId: ctx.deviceId, deviceName: ctx.deviceName, job: "file-repair" });
      } catch (error) {
        if (error instanceof Error && /路径必须/.test(error.message)) throw siteError("PATH_OUTSIDE_PROJECT", "修复路径必须位于项目目录内。", relativePath);
        throw siteError("WRITE_FAILED", error instanceof Error ? error.message : String(error));
      }
      invalidate(projectPath);
      const report = await validateProject(id, normalized);
      return { ...(report.files.find((check) => check.path === normalized) ?? {
        path: normalized, kind: "sync", status: "ok", message: "修复已完成。",
      }), ...(repairResult ?? {}), ...(action === "delete_copy" ? { conflict_copy_path: normalized } : {}) };
    },
  };

  const agentActivity: CoreService["agentActivity"] = {
    list: async (id, limit) => {
      try { return await readAgentActivity(resolve(id), limit); }
      catch (error) { throw setError(error); }
    },
    append: async (id, input) => {
      const projectPath = resolve(id);
      try {
        return await appendAgentActivity(projectPath, input, {
          deviceId: ctx.deviceId,
          deviceName: ctx.deviceName,
        });
      } catch (error) {
        throw setError(error);
      }
    },
  };

  return { projects, workspace, overview, sku, inventory, products, seo, content, edm, design, readme, categories, folders, files, schedule, runner, todos, agentActivity, runJob, invalidate };
}
