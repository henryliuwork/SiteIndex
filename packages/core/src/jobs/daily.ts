import { readFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { CSV_HEADERS, EXIT, pathsFor, type CategoryMode } from "@siteindex/shared";
import { atomicWrite } from "../io/atomic-write";
import { compareKeys } from "../io/compare";
import { categorySlugForUrl } from "./category-url-rule";
import { parseCsv, writeCsv } from "../io/csv";
import { parseJsonl, readJsonl, writeJsonl, type JsonRecord } from "../io/jsonl";
import { resolveProjectLayout } from "../io/project-layout";
import { withLock } from "../io/runner-lock";
import {
  assertDailyOutputInputsUnchanged,
  captureDailyOutputInputBytes,
  persistDailyOutputTransaction,
  recoverDailyOutputTransaction,
} from "./daily-output-transaction";
import { verifyMissingStock } from "./stock-verifier";
import { productPageUrlKey } from "../products/url-identity";

type StockStatus = "in_stock" | "out_of_stock" | "preorder" | "unknown";
type EventType = "stock_change" | "price_change" | "new_sku" | "removed_sku" | "restored_sku" | "feed_anomaly";
type DailyStatus = "ok" | "partial" | "failed";
type StockCounts = Record<"total" | StockStatus, number>;

interface CategoryMatch { type: "product_type_contains" | "sku_prefix" | "url_contains" | "skus"; value: string }
interface ManualCategory { slug: string; match?: CategoryMatch[] }
interface DailySite {
  domain: string;
  base_url?: string;
  timezone?: string;
  schema_version?: string;
  crawl?: {
    missing_as?: "out_of_stock" | "removed";
    missing_removed_after_days?: number;
    max_removed_ratio?: number;
    rate_limit_ms?: number;
    stock_verify?: { enabled: boolean; graphql_url?: string; max_per_run?: number };
    stock_rules?: { in_stock: string[]; out_of_stock: string[]; preorder?: string[] };
    overrides?: Record<string, Record<string, unknown>>;
  };
  categories?: { mode: CategoryMode; url_pattern?: string; manual?: ManualCategory[] };
}
export type DailySnapshot = JsonRecord & { sku: string };
export interface DailyOptions {
  date?: string;
  emptyFeedReason?: string;
  now?: Date | (() => Date);
  maxRemovedRatio?: number;
  force?: boolean;
  /** @internal Deterministic gate for testing external edits between calculation and commit. */
  beforeOutputCommit?: () => Promise<void>;
  /** @internal Test-only barrier immediately before an atomic daily target replacement. */
  testOnlyBeforeTargetReplace?: (relativeTarget: string) => Promise<void>;
}
export interface DailyResult {
  exitCode: number;
  status: DailyStatus;
  counts: Record<string, number>;
  errors: string[];
}

const STOCK_STATES: readonly StockStatus[] = ["in_stock", "out_of_stock", "preorder", "unknown"];
const STOCK_VERIFY_CURSOR_VERSION = 1;
const STOCK_VERIFY_CURSOR_FILE = "stock-verification-cursor.json";
interface StockVerifyCursor {
  version: 1;
  last_sku?: string;
  pending_skus: string[];
}
const TRACKED = ["product_id", "handle", "title", "variant_title", "url", "category", "categories", "category_source",
  "price", "compare_at_price", "currency", "image_url", "parent_sku"] as const;
const OPTIONAL_TRACKED = ["product_type_raw", "description", "highlights", "attributes", "custom_labels"] as const;
const TRACKING_QUERY = /^(utm_|gclid$|gbraid$|wbraid$|srsltid$|fbclid$|mc_|_ga$|attribute_pa_)/i;

function catalogUrlKey(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    for (const key of [...url.searchParams.keys()]) if (TRACKING_QUERY.test(key)) url.searchParams.delete(key);
    url.searchParams.sort();
    url.hash = "";
    return url.toString();
  } catch { return null; }
}

function hasMeaningfulOptionalValue(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value).length > 0;
  return true;
}

function nowDate(now: DailyOptions["now"]): Date {
  return now instanceof Date ? new Date(now) : typeof now === "function" ? now() : new Date();
}

function dateParts(date: Date, timezone: string): Record<string, string> {
  return Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZoneName: "longOffset",
  }).formatToParts(date).map(({ type, value }) => [type, value]));
}

function isoInZone(date: Date, timezone = "UTC"): string {
  const parts = dateParts(date, timezone);
  const suffix = parts.timeZoneName === "GMT" ? "+00:00" : (parts.timeZoneName ?? "GMT+00:00").replace(/^GMT/, "");
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${suffix}`;
}

function dayInZone(date: Date, timezone = "UTC"): string {
  const parts = dateParts(date, timezone);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function isStockStatus(value: unknown): value is StockStatus {
  return typeof value === "string" && (STOCK_STATES as readonly string[]).includes(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readStockVerifyCursor(filePath: string): Promise<StockVerifyCursor> {
  try {
    const value: unknown = JSON.parse(await readFile(filePath, "utf8"));
    if (!isRecord(value) || value.version !== STOCK_VERIFY_CURSOR_VERSION) {
      return { version: STOCK_VERIFY_CURSOR_VERSION, pending_skus: [] };
    }
    return {
      version: STOCK_VERIFY_CURSOR_VERSION,
      ...(typeof value.last_sku === "string" && value.last_sku ? { last_sku: value.last_sku } : {}),
      pending_skus: Array.isArray(value.pending_skus)
        ? [...new Set(value.pending_skus.filter((sku: unknown): sku is string => typeof sku === "string" && sku.length > 0))]
        : [],
    };
  } catch {
    return { version: STOCK_VERIFY_CURSOR_VERSION, pending_skus: [] };
  }
}

function serializeStockVerifyCursor(state: StockVerifyCursor): string {
  return `${JSON.stringify({
    version: STOCK_VERIFY_CURSOR_VERSION,
    ...(state.last_sku ? { last_sku: state.last_sku } : {}),
    pending_skus: state.pending_skus,
  })}\n`;
}

function slugify(value: string): string {
  return value.toLowerCase().replaceAll("&", " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "uncategorized";
}

function categoryFor(site: DailySite, sku: string, snapshot: DailySnapshot): { category: string; categories: string[]; source?: string } {
  const config = site.categories;
  if (!config) return {
    category: String(snapshot.category || "uncategorized"),
    categories: Array.isArray(snapshot.categories) && snapshot.categories.length ? snapshot.categories.map(String) : [String(snapshot.category || "uncategorized")],
  };
  if (config.mode === "feed") {
    const category = String(snapshot.category || "uncategorized");
    return { category, categories: Array.isArray(snapshot.categories) && snapshot.categories.length ? snapshot.categories.map(String) : [category], source: "feed" };
  }
  if (config.mode === "url_rule") {
    const slug = typeof snapshot.url === "string" ? categorySlugForUrl(snapshot.url, config.url_pattern) : null;
    if (slug) return { category: slug, categories: [slug], source: "url_rule" };
    return { category: "uncategorized", categories: ["uncategorized"], source: "none" };
  }
  if (config.mode === "manual") {
    for (const category of config.manual ?? []) {
      if ((category.match ?? []).some((match) => matchesManualRule(match, sku, snapshot))) {
        return { category: category.slug, categories: [category.slug], source: "manual" };
      }
    }
    return { category: "uncategorized", categories: ["uncategorized"], source: "none" };
  }
  const feedCategory = String(snapshot.category || "uncategorized");
  return { category: feedCategory, categories: [feedCategory], source: "none" };
}

function matchesManualRule(rule: CategoryMatch, sku: string, snapshot: DailySnapshot): boolean {
  const needle = rule.value.trim().toLowerCase();
  if (!needle) return false;
  if (rule.type === "sku_prefix") return sku.toLowerCase().startsWith(needle);
  if (rule.type === "skus") return rule.value.split(/[,;|]/).some((value) => value.trim() === sku);
  if (rule.type === "url_contains") return String(snapshot.url ?? "").toLowerCase().includes(needle);
  const source = [snapshot.product_type, snapshot.category, ...(Array.isArray(snapshot.categories) ? snapshot.categories : [])]
    .filter((value): value is string => typeof value === "string").join(" ").toLowerCase();
  return source.includes(needle) || source.includes(slugify(rule.value));
}

function equalValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

function eventLabel(row: JsonRecord): string {
  const title = String(row.title || row.sku || "");
  return row.variant_title ? `${title} / ${String(row.variant_title)}` : title;
}

function formatReportValue(value: unknown): string {
  return typeof value === "number" && Number.isInteger(value) ? `${value}.0` : String(value);
}

function roundHalfEven(value: number, digits: number): string {
  const scale = 10 ** digits;
  const scaled = value * 100 * scale;
  const floor = Math.floor(scaled);
  const fraction = scaled - floor;
  let rounded: number;
  if (Math.abs(fraction - 0.5) < 1e-10) rounded = floor % 2 === 0 ? floor : floor + 1;
  else rounded = Math.round(scaled);
  return (rounded / scale).toFixed(digits);
}

function renderReport(
  site: DailySite,
  day: string,
  agg: Map<string, StockCounts>,
  prev: Map<string, CsvRow>,
  events: JsonRecord[],
  skus: Map<string, JsonRecord>,
  latest: Map<string, JsonRecord>,
): string {
  const by = new Map<string, JsonRecord[]>();
  for (const event of events) {
    const key = event.type === "stock_change" ? `stock:${String(event.to)}` : String(event.type);
    const list = by.get(key) ?? [];
    list.push(event);
    by.set(key, list);
  }
  const all = agg.get("_all") ?? emptyCounts();
  const rate = all.total ? all.in_stock / all.total : 0;
  const lines = [
    `# ${site.domain} 库存日报 · ${day}`, "",
    `- 在售 SKU：**${all.total}**，有货 ${all.in_stock}（${roundHalfEven(rate, 1)}%），缺货 ${all.out_of_stock}，预售 ${all.preorder}，未知 ${all.unknown}`,
    `- 新到货 **${(by.get("stock:in_stock") ?? []).length}**｜新缺货 **${(by.get("stock:out_of_stock") ?? []).length}**｜调价 ${(by.get("price_change") ?? []).length}｜上新 ${(by.get("new_sku") ?? []).length}｜下架 ${(by.get("removed_sku") ?? []).length}`, "",
  ];

  const section = (title: string, key: string, format: (event: JsonRecord) => string) => {
    const items = by.get(key) ?? [];
    if (!items.length) return;
    lines.push(`## ${title}（${items.length}）`, "");
    items.sort((a, b) => compareKeys(String(a.category ?? ""), String(b.category ?? "")) || compareKeys(String(a.title ?? ""), String(b.title ?? "")));
    for (const event of items) lines.push(`- \`${String(event.sku)}\` ${String(event.title)} · ${String(event.category)}${format(event)}`);
    lines.push("");
  };

  section("新到货", "stock:in_stock", (event) => `（原 ${String(event.from)}）`);
  section("新缺货", "stock:out_of_stock", () => "");
  section("转预售", "stock:preorder", () => "");
  section("状态未知", "stock:unknown", (event) => `（原 ${String(event.from)}）`);
  section("调价", "price_change", (event) => `：${formatReportValue(event.from)} → ${formatReportValue(event.to)}`);
  section("上新", "new_sku", (event) => `：${formatReportValue(event.to)}`);
  section("下架/消失", "removed_sku", () => "");
  section("Feed 缺席但页面有货", "feed_anomaly", () => "（页面仍显示有货，请检查 feed）");

  lines.push("## 分类概览", "", "| 分类 | 在售 | 有货 | 缺货 | 有货率 | 较前日缺货 |", "|---|---:|---:|---:|---:|---:|");
  for (const category of [...agg.keys()].filter((key) => key !== "_all").sort(compareKeys)) {
    const counts = agg.get(category)!;
    const previous = prev.get(category);
    const delta = previous ? counts.out_of_stock - Number.parseInt(String(previous.out_of_stock ?? "0"), 10) : null;
    const deltaText = delta === null ? "—" : delta > 0 ? `+${delta}` : String(delta);
    const percentage = counts.total ? roundHalfEven(counts.in_stock / counts.total, 0) : "0";
    lines.push(`| ${category} | ${counts.total} | ${counts.in_stock} | ${counts.out_of_stock} | ${percentage}% | ${deltaText} |`);
  }
  lines.push("");

  const longOutOfStock = [...latest.entries()]
    .filter(([sku, row]) => row.stock_status === "out_of_stock" && skus.get(sku)?.status === "active")
    .map(([sku, row]) => [String(row.since ?? ""), sku] as const)
    .sort((a, b) => compareKeys(a[0], b[0]) || compareKeys(a[1], b[1])).slice(0, 15);
  if (longOutOfStock.length) {
    lines.push("## 缺货时间最长（前 15）", "");
    for (const [since, sku] of longOutOfStock) lines.push(`- \`${sku}\` ${eventLabel(skus.get(sku)!)} · 自 ${since}`);
    lines.push("");
  }
  return lines.join("\n");
}

type CsvRow = Record<string, string | null>;
function emptyCounts(): StockCounts { return { total: 0, in_stock: 0, out_of_stock: 0, preorder: 0, unknown: 0 }; }
function addCounts(map: Map<string, StockCounts>, category: string, status: StockStatus): void {
  const counts = map.get(category) ?? emptyCounts();
  counts.total += 1;
  counts[status] += 1;
  map.set(category, counts);
}
async function appendRun(project: string, relativePath: string, record: JsonRecord): Promise<void> {
  const pathToRuns = path.join(project, relativePath);
  const rows = await readJsonl(pathToRuns);
  const next = rows.filter((row) => row.run_id !== record.run_id);
  next.push(record);
  await writeJsonl(pathToRuns, next, "run_log");
}

/** 合并一份解析后的 feed 快照，输出每日 SKU、库存、事件、汇总、日报与 runs。 */
async function runDailyWithinLock(project: string, snapshot: readonly DailySnapshot[], options: DailyOptions = {}): Promise<DailyResult> {
  const paths = pathsFor(await resolveProjectLayout(project));
  await recoverDailyOutputTransaction(project, paths);
  const sitePath = path.join(project, paths.site);
  const site = JSON.parse(await readFile(sitePath, "utf8")) as DailySite;
  const now = nowDate(options.now);
  const timezone = site.timezone ?? "UTC";
  const day = options.date ?? dayInZone(now, timezone);
  const startedAt = isoInZone(now, timezone);
  const finishedAt = isoInZone(nowDate(options.now), timezone);
  const runId = `${day}-daily`;
  const fail = async (exitCode: number, message: string, counts: Record<string, number> = {}): Promise<DailyResult> => {
    await appendRun(project, paths.runs, { run_id: runId, job: "daily", started_at: startedAt, finished_at: finishedAt,
      status: "failed", counts, errors: [message] });
    return { exitCode, status: "failed", counts, errors: [message] };
  };

  if (!snapshot.length) return fail(EXIT.SOURCE_FAILED, options.emptyFeedReason ?? "Feed 快照为空，未写入数据。");
  const overrides = site.crawl?.overrides ?? {};
  const snapBy = new Map<string, DailySnapshot>();
  for (const raw of snapshot) {
    const row = { ...raw, ...(overrides[raw.sku] ?? {}) } as DailySnapshot;
    row.sku = String(row.sku ?? "");
    row.stock_status = isStockStatus(row.stock_status) ? row.stock_status : "unknown";
    const category = categoryFor(site, row.sku, row);
    row.category = category.category;
    row.categories = category.categories;
    if (category.source) row.category_source = category.source;
    else if (site.categories) row.category_source = "none";
    else delete row.category_source;
    snapBy.set(row.sku, row);
  }

  const summaryPath = path.join(project, paths.dailySummary);
  const eventPath = path.join(project, paths.eventsDir, `${day.slice(0, 7)}.jsonl`);
  const eventRelativePath = `${paths.eventsDir}/${day.slice(0, 7)}.jsonl`;
  const initialOutputBytes = await captureDailyOutputInputBytes(project, [paths.skus, paths.inventoryLatest, paths.dailySummary]);
  const inputText = (relativePath: string) => initialOutputBytes.get(relativePath)?.toString("utf8") ?? "";
  const skuRows = parseJsonl(inputText(paths.skus), path.join(project, paths.skus));
  const latestRows = parseJsonl(inputText(paths.inventoryLatest), path.join(project, paths.inventoryLatest));
  const oldSummary = parseCsv(inputText(paths.dailySummary), summaryPath);
  await assertDailyOutputInputsUnchanged(project, initialOutputBytes);
  const skus = new Map(skuRows.map((row) => [String(row.sku), row]));
  const latest = new Map(latestRows.map((row) => [String(row.sku), row]));
  const events: JsonRecord[] = [];
  const baseline = skus.size === 0;
  const addEvent = (sku: string, type: EventType, from: unknown, to: unknown, source: JsonRecord) => {
    if (baseline) return;
    events.push({ date: day, sku, type, from, to, category: source.category ?? null, title: eventLabel(source) });
  };

  const activeFeed = new Set([...skus].filter(([, row]) => row.status === "active" && row.source !== "page").map(([sku]) => sku));
  const incomingUrls = new Set([...snapBy.values()].map((row) => catalogUrlKey(row.url)).filter((url): url is string => !!url));
  const incomingPageUrlKeys = new Set([...snapBy.values()].map((row) => productPageUrlKey(row.url)).filter((url): url is string => !!url));
  const incomingHandles = new Set([...snapBy.values()]
    .map((row) => String(row.handle ?? "").trim().toLowerCase())
    .filter((handle) => handle.length > 0));
  const incomingGroupIds = new Set([...snapBy.values()].flatMap((row) => [
    String(row.product_id ?? "").trim(),
    String(row.parent_sku ?? "").trim(),
  ]).filter((id) => id.length > 0));
  const supersededPageSkus = [...skus].filter(([, row]) => {
    if (row.status !== "active" || row.source !== "page" || snapBy.has(String(row.sku))) return false;
    const exactUrl = catalogUrlKey(row.url);
    if (exactUrl && incomingUrls.has(exactUrl)) return true;
    const pageUrl = productPageUrlKey(row.url);
    if (pageUrl && incomingPageUrlKeys.has(pageUrl)) return true;
    const handle = String(row.handle ?? "").trim().toLowerCase();
    if (handle && incomingHandles.has(handle)) return true;
    const rowSku = String(row.sku ?? "").trim();
    const rowProductId = String(row.product_id ?? "").trim();
    if ((rowSku && incomingGroupIds.has(rowSku)) || (rowProductId && incomingGroupIds.has(rowProductId))) return true;
    return false;
  }).map(([sku]) => sku).sort(compareKeys);
  const gone = [...activeFeed].filter((sku) => !snapBy.has(sku)).sort(compareKeys);
  const previousRunDate = [...activeFeed].map((sku) => String(skus.get(sku)?.last_seen ?? "")).sort(compareKeys).at(-1);
  const seenLast = [...activeFeed].filter((sku) => skus.get(sku)?.last_seen === previousRunDate);
  const newlyGone = gone.filter((sku) => seenLast.includes(sku));
  const ratio = options.maxRemovedRatio ?? site.crawl?.max_removed_ratio ?? 0.1;
  const ratioExceeded = seenLast.length > 0 && newlyGone.length / seenLast.length > ratio;
  if (ratioExceeded && !options.force) {
    const message = `本次有 ${newlyGone.length}/${seenLast.length} 个 SKU 从数据源消失，超过 ${(ratio * 100).toFixed(0)}% 保护阈值，疑似抓取/feed 不完整`;
    const result = await fail(EXIT.GUARD_ABORTED, message, { snapshot: snapBy.size, missing: gone.length });
    result.errors = [`${message}。确认无误后加 --force 重跑。`];
    return result;
  }

  for (const [sku, row] of snapBy) {
    const old = skus.get(sku);
    const rowForCatalog: JsonRecord = {};
    for (const key of TRACKED) {
      if (key === "category_source" && !site.categories) continue;
      if (key === "parent_sku" && (typeof row.parent_sku !== "string" || !row.parent_sku)) continue;
      rowForCatalog[key] = row[key] ?? null;
    }
    for (const key of OPTIONAL_TRACKED) {
      if (hasMeaningfulOptionalValue(row[key])) rowForCatalog[key] = row[key];
    }
    rowForCatalog.categories = Array.isArray(rowForCatalog.categories) && rowForCatalog.categories.length
      ? rowForCatalog.categories : rowForCatalog.category ? [rowForCatalog.category] : [];
    if (!old) {
      skus.set(sku, { sku, ...rowForCatalog, status: "active", first_seen: day, last_seen: day, updated_at: day });
      addEvent(sku, "new_sku", null, row.price ?? null, row);
      continue;
    }
    if (old.status === "removed") {
      addEvent(sku, "restored_sku", "removed", "active", row);
      delete old.removed_reason;
    }
    if (old.price !== null && old.price !== undefined && old.price !== rowForCatalog.price) {
      addEvent(sku, "price_change", old.price, rowForCatalog.price, row);
    }
    const changed = TRACKED.some((key) => key === "category_source" && !site.categories ? false : !equalValue(old[key], rowForCatalog[key]))
      || OPTIONAL_TRACKED.some((key) => Object.hasOwn(rowForCatalog, key) && !equalValue(old[key], rowForCatalog[key]))
      || old.status !== "active" || old.source !== undefined;
    Object.assign(old, rowForCatalog, { status: "active", last_seen: day });
    delete old.source;
    if (!rowForCatalog.parent_sku) delete old.parent_sku;
    if (changed) old.updated_at = day;
  }

  for (const sku of supersededPageSkus) {
    const row = skus.get(sku);
    if (!row || row.status !== "active") continue;
    row.status = "removed";
    row.removed_reason = "superseded_by_feed";
    row.updated_at = day;
    addEvent(sku, "removed_sku", "active", "removed", row);
    latest.delete(sku);
  }

  const shouldVerifyMissing = site.crawl?.stock_verify?.enabled === true && !ratioExceeded;
  const cursorPath = shouldVerifyMissing
    ? path.join(project, paths.jobLogsDir, STOCK_VERIFY_CURSOR_FILE)
    : null;
  const committedCursor = cursorPath ? await readStockVerifyCursor(cursorPath) : null;
  const missingSkus = new Set(gone);
  const pendingJournal = (committedCursor?.pending_skus ?? []).filter((sku) => missingSkus.has(sku));
  const verification = shouldVerifyMissing
    ? await verifyMissingStock(
      gone.map((sku) => ({ sku, url: String(skus.get(sku)?.url ?? "") })),
      site,
      {
        startAfterSku: committedCursor?.last_sku,
        pendingSkus: pendingJournal,
        async beforeCandidate(sku) {
          // 待处理记录先原子落盘；只有库存结果落盘后才提交 last_sku 并清空 pending。
          if (!pendingJournal.includes(sku)) pendingJournal.push(sku);
          if (cursorPath && committedCursor) {
            await atomicWrite(cursorPath, serializeStockVerifyCursor({
              ...committedCursor,
              pending_skus: pendingJournal,
            }));
          }
        },
      },
    )
    : null;
  const missingAs = site.crawl?.missing_as ?? "removed";
  const removedAfter = site.crawl?.missing_removed_after_days ?? 30;
  for (const sku of gone) {
    const row = skus.get(sku)!;
    const verified = verification?.results.get(sku);
    if (verification && !verified) continue;
    if (verified?.kind === "unavailable") continue;
    if (verified?.kind === "not_found") {
      row.status = "removed";
      row.removed_reason = "feed_absent_404";
      row.updated_at = day;
      addEvent(sku, "removed_sku", "active", "removed", row);
      latest.delete(sku);
      continue;
    }
    if (verified?.kind === "status" && verified.status !== "unknown") {
      const current = latest.get(sku);
      if (!current) {
        latest.set(sku, { sku, stock_status: verified.status, qty: null, since: day, checked_at: startedAt });
      } else {
        if (current.stock_status !== verified.status) {
          addEvent(sku, "stock_change", current.stock_status, verified.status, row);
          current.since = day;
        }
        Object.assign(current, { stock_status: verified.status, qty: null, checked_at: startedAt });
      }
      if (verified.status === "in_stock") addEvent(sku, "feed_anomaly", "feed_absent", "in_stock", row);
      continue;
    }
    if (missingAs === "out_of_stock") {
      const idle = (Date.parse(`${day}T00:00:00Z`) - Date.parse(`${String(row.last_seen)}T00:00:00Z`)) / 86_400_000;
      if (idle < removedAfter) {
        const current = latest.get(sku);
        if (current && current.stock_status !== "out_of_stock") {
          addEvent(sku, "stock_change", current.stock_status, "out_of_stock", row);
          current.stock_status = "out_of_stock";
          current.since = day;
        }
        if (current) { current.qty = null; current.checked_at = startedAt; }
        continue;
      }
    }
    row.status = "removed";
    if (missingAs === "out_of_stock") row.removed_reason = "feed_absent_aged";
    row.updated_at = day;
    addEvent(sku, "removed_sku", "active", "removed", row);
    latest.delete(sku);
  }

  for (const [sku, row] of snapBy) {
    const stockStatus = row.stock_status as StockStatus;
    const current = latest.get(sku);
    if (!current) {
      latest.set(sku, { sku, stock_status: stockStatus, qty: row.qty ?? null, since: day, checked_at: startedAt });
      continue;
    }
    if (current.stock_status !== stockStatus) {
      addEvent(sku, "stock_change", current.stock_status, stockStatus, row);
      current.since = day;
    }
    Object.assign(current, { stock_status: stockStatus, qty: row.qty ?? null, checked_at: startedAt });
  }

  const aggregate = new Map<string, StockCounts>();
  for (const [sku, row] of skus) {
    if (row.status !== "active") continue;
    const status = isStockStatus(latest.get(sku)?.stock_status) ? latest.get(sku)!.stock_status as StockStatus : "unknown";
    addCounts(aggregate, String(row.category || "uncategorized"), status);
    addCounts(aggregate, "_all", status);
  }
  const summaryWithoutCurrent = oldSummary.filter((row) => row.date !== day);
  const previousDate = summaryWithoutCurrent.map((row) => String(row.date ?? "")).sort(compareKeys).at(-1);
  const previous = new Map(summaryWithoutCurrent.filter((row) => row.date === previousDate).map((row) => [String(row.category), row]));
  const summary: Record<string, unknown>[] = [...summaryWithoutCurrent];
  for (const [category, count] of aggregate) summary.push({ date: day, category, ...count });

  const eventCount = (type: string) => events.filter((event) => event.type === type).length;
  const restock = events.filter((event) => event.type === "stock_change" && event.to === "in_stock").length;
  const oos = events.filter((event) => event.type === "stock_change" && event.to === "out_of_stock").length;
  const all = aggregate.get("_all") ?? emptyCounts();
  const counts = {
    snapshot: snapBy.size,
    active: [...skus.values()].filter((row) => row.status === "active").length,
    restock,
    out_of_stock: oos,
    price_change: eventCount("price_change"),
    new_sku: eventCount("new_sku"),
    removed_sku: eventCount("removed_sku"),
    unknown: all.unknown,
    ...(verification ? {
      stock_verified: verification.checked,
      stock_verify_unavailable: verification.unavailable,
      stock_verify_deferred: verification.deferred,
      feed_anomaly: eventCount("feed_anomaly"),
    } : {}),
  };
  const errors: string[] = [];
  if (counts.unknown > 0.05 * Math.max(counts.active, 1)) {
    errors.push(`unknown 库存占比过高: ${counts.unknown}/${counts.active}，请检查 feed 的 availability 字段或 stock_rules`);
  }
  if (verification?.unavailable) errors.push(`${verification.unavailable} 个缺席 SKU 的核验结果不可用，原库存状态已保留。`);
  if (verification?.deferred) errors.push(`${verification.deferred} 个缺席 SKU 超出本次核验上限，将在后续 daily 处理中。`);
  const eventInputBytes = await captureDailyOutputInputBytes(project, [eventRelativePath]);
  const eventBytes = eventInputBytes.get(eventRelativePath) ?? null;
  initialOutputBytes.set(eventRelativePath, eventBytes);
  await assertDailyOutputInputsUnchanged(project, eventInputBytes);
  const existingEvents = parseJsonl(eventBytes?.toString("utf8") ?? "", eventPath);
  const eventKeys = new Set(existingEvents.map((event) => [event.date, event.sku, event.type].join("\u0000")));
  const appended = events.filter((event) => {
    const key = [event.date, event.sku, event.type].join("\u0000");
    if (eventKeys.has(key)) return false;
    eventKeys.add(key);
    return true;
  });
  const outputWrites = [
    { target: eventPath, writeTo: (destination: string) => writeJsonl(destination, [...existingEvents, ...appended], "inventory_event") },
    { target: path.join(project, paths.inventoryLatest), writeTo: (destination: string) => writeJsonl(destination, [...latest.values()], "inventory_latest") },
    { target: path.join(project, paths.skus), writeTo: (destination: string) => writeJsonl(destination, [...skus.values()], "sku") },
    { target: summaryPath, writeTo: (destination: string) => writeCsv(destination, summary, CSV_HEADERS.dailySummary, ["date", "category"]) },
  ];
  // Every output batch is recoverable; verification cursor state commits only after this transaction.
  await options.beforeOutputCommit?.();
  await persistDailyOutputTransaction(
    project,
    paths,
    outputWrites,
    options.testOnlyBeforeTargetReplace
      ? { beforeTargetReplace: options.testOnlyBeforeTargetReplace }
      : undefined,
    initialOutputBytes,
  );

  if (verification && cursorPath && committedCursor) {
    if (verification.statePersistenceFailed) {
      errors.push("库存核验待处理状态写入失败；未提交轮转游标，本次未完成的 SKU 会在后续 daily 重试。");
    } else {
      const processed = new Set(verification.processedSkus);
      const remainingPending = pendingJournal.filter((sku) => !processed.has(sku));
      const lastSku = verification.processedSkus.at(-1) ?? committedCursor.last_sku;
      const cursorChanged = verification.processedSkus.length > 0
        || remainingPending.length !== committedCursor.pending_skus.length
        || remainingPending.some((sku, index) => sku !== committedCursor.pending_skus[index]);
      if (cursorChanged) {
        try {
          await atomicWrite(cursorPath, serializeStockVerifyCursor({
            version: STOCK_VERIFY_CURSOR_VERSION,
            ...(lastSku ? { last_sku: lastSku } : {}),
            pending_skus: remainingPending,
          }));
        } catch {
          errors.push("库存核验结果已保存，但轮转游标提交失败；待处理 SKU 会在后续 daily 重试。");
        }
      }
    }
  }

  const status: DailyStatus = errors.length ? "partial" : "ok";
  const report = renderReport(site, day, aggregate, previous, events, skus, latest);
  await mkdir(path.join(project, paths.dailyReportsDir), { recursive: true });
  await atomicWrite(path.join(project, paths.dailyReportsDir, `${day}.md`), report);
  await appendRun(project, paths.runs, { run_id: runId, job: "daily", started_at: startedAt, finished_at: finishedAt,
    status, counts, errors });
  return { exitCode: EXIT.OK, status, counts, errors };
}

/** Daily 的公共入口持有项目锁；runJob 中的嵌套调用由 withLock 复用同一锁。 */
export async function runDaily(project: string, snapshot: readonly DailySnapshot[], options: DailyOptions = {}): Promise<DailyResult> {
  return withLock(project, () => runDailyWithinLock(project, snapshot, options), { job: "daily" });
}

/** 与 CLI/Job 入口共用：项目锁覆盖快照读取和整个 daily 执行。 */
export async function runDailyFromFile(project: string, snapshotPath: string, options: DailyOptions = {}): Promise<DailyResult> {
  return withLock(project, async () => {
    const rows = await readJsonl(snapshotPath);
    return runDailyWithinLock(project, rows as DailySnapshot[], options);
  }, { job: "daily" });
}
