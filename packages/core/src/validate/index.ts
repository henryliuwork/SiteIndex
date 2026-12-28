import { randomUUID } from "node:crypto";
import { access, mkdir, readFile, readdir, realpath, rename, stat } from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import Ajv2020, { type AnySchema, type ErrorObject } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { CSV_HEADERS, pathsFor, type FileCheck, type FileKind, type JobName, type ProjectPaths, type RepairAction, type SiteConfig, type ValidationReport } from "@siteindex/shared";
import { atomicWrite } from "../io/atomic-write";
import { compareKeys } from "../io/compare";
import { parseCsv, readCsv, writeCsv } from "../io/csv";
import { parseJsonl, readJsonl, writeJsonl } from "../io/jsonl";
import { resolveProjectLayout } from "../io/project-layout";
import { findConflictCopies, isConflictCopy } from "../io/runner-lock";
import { readSchemaFile } from "../io/schema-file";

type Format = "json" | "jsonl" | "csv" | "text";
interface FileSpec {
  path: string;
  kind: FileKind;
  format: Format;
  schema?: string;
  arraySchema?: string;
  headers?: readonly string[];
  alternateHeaders?: readonly (readonly string[])[];
  writeHeaders?: readonly string[];
  key?: readonly string[];
  repair?: RepairAction | null;
}
export interface ValidateOptions {
  trigger?: ValidationReport["trigger"];
  selectedPath?: string;
  now?: Date;
  /** Workspace 导入检查复用格式扫描时设为 false，避免写入校验报告。 */
  writeReport?: boolean;
  /** Read-only view of files temporarily replaced by a daily output transaction. */
  readOverrides?: ReadonlyMap<string, Buffer | null>;
}
export interface RepairOptions {
  runJob: (job: JobName, only?: string) => Promise<{ status: string; summary: string; errors?: string[] }>;
}

const LEGACY_SKU_MEDIA_HEADERS = ["sku", "image_role", "image_url", "alt_text", "source", "updated_at"] as const;

function specsFor(paths: ProjectPaths): FileSpec[] {
  return [
    { path: paths.readme, kind: "doc", format: "text", repair: "regenerate:readme" },
    { path: paths.agentsMd, kind: "doc", format: "text" },
    { path: paths.claudeMd, kind: "doc", format: "text" },
    { path: paths.site, kind: "config", format: "json", schema: "site", repair: "autofix" },
    { path: paths.skus, kind: "sync", format: "jsonl", schema: "sku", key: ["sku"], repair: "regenerate:daily" },
    { path: paths.productDetails, kind: "sync", format: "jsonl", schema: "product_details", repair: "regenerate:weekly.product_details" },
    { path: paths.categories, kind: "sync", format: "json", arraySchema: "category", key: ["slug"], repair: "regenerate:weekly.categories" },
    { path: paths.inventoryLatest, kind: "sync", format: "jsonl", schema: "inventory_latest", key: ["sku"], repair: "regenerate:daily" },
    { path: paths.dailySummary, kind: "sync", format: "csv", headers: CSV_HEADERS.dailySummary, key: ["date", "category"], repair: "regenerate:daily" },
    { path: paths.seoPages, kind: "sync", format: "jsonl", schema: "seo_page", repair: "regenerate:weekly.pages" },
    { path: paths.seoIssues, kind: "sync", format: "jsonl", schema: "seo_issue", repair: "regenerate:weekly.issues" },
    { path: paths.seoLinks, kind: "sync", format: "jsonl", schema: "seo_link", repair: "regenerate:weekly.links" },
    { path: paths.blogIndex, kind: "sync", format: "jsonl", schema: "blog_post", repair: "regenerate:weekly.blog" },
    { path: paths.keywords, kind: "ledger", format: "jsonl", schema: "keyword", repair: "autofix" },
    { path: paths.skuMedia, kind: "ledger", format: "csv", schema: "sku_media", headers: CSV_HEADERS.skuMedia,
      alternateHeaders: [LEGACY_SKU_MEDIA_HEADERS, CSV_HEADERS.skuMediaV2, CSV_HEADERS.skuMediaV3],
      writeHeaders: CSV_HEADERS.skuMediaV3, key: ["sku", "image_role"], repair: "autofix" },
    { path: paths.skuTags, kind: "ledger", format: "csv", schema: "sku_tags", headers: CSV_HEADERS.skuTags,
      alternateHeaders: [["sku", "tags", "priority", "exclude_edm", "note", "updated_at"], CSV_HEADERS.skuTagsV2],
      writeHeaders: CSV_HEADERS.skuTagsV2, key: ["sku"], repair: "autofix" },
    { path: paths.edmCampaigns, kind: "ledger", format: "jsonl", schema: "edm_campaign", repair: "autofix" },
    { path: paths.outreach, kind: "ledger", format: "jsonl", schema: "outreach_contact", repair: "autofix" },
    { path: paths.productsView, kind: "view", format: "jsonl", key: ["handle"], repair: "regenerate:views" },
    { path: paths.skuStockView, kind: "view", format: "jsonl", schema: "sku_stock", repair: "regenerate:views" },
    { path: paths.runs, kind: "sync", format: "jsonl", schema: "run_log", repair: "autofix" },
  ];
}
const ajv = new Ajv2020({ allErrors: true, strict: false, coerceTypes: true, validateFormats: true });
addFormats(ajv);
const schemaCache = new Map<string, Promise<{ schema: AnySchema; validate: ReturnType<typeof ajv.compile> }>>();
async function getSchema(name: string) {
  let pending = schemaCache.get(name);
  if (!pending) {
    pending = readSchemaFile(name, import.meta.url, "../../../../schemas")
      .then((source) => {
        const schema = JSON.parse(source) as AnySchema;
        return { schema, validate: ajv.compile(schema) };
      });
    schemaCache.set(name, pending);
  }
  return pending;
}
function errorText(errors: ErrorObject[] | null | undefined): string {
  return (errors ?? []).slice(0, 5).map((error) => {
    const place = error.instancePath || "/";
    return place + " " + (error.message ?? "schema validation failed");
  }).join("; ");
}
function csvHeaderOptions(spec: FileSpec): readonly (readonly string[])[] {
  return [...(spec.headers ? [spec.headers] : []), ...(spec.alternateHeaders ?? [])];
}
function csvHeaderText(source: string): string {
  return source.replace(/^\uFEFF/u, "").split(/\r?\n/u, 1)[0] ?? "";
}
function csvHeaderMatches(source: string, spec: FileSpec): boolean {
  const header = csvHeaderText(source);
  return csvHeaderOptions(spec).some((candidate) => candidate.join(",") === header);
}
function expectedCsvHeaders(spec: FileSpec): string {
  return csvHeaderOptions(spec).map((headers) => headers.join(",")).join(" 或 ");
}
function localTimestamp(timezone: string, date = new Date()): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit",
    minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZoneName: "longOffset",
  }).formatToParts(date).map((part) => [part.type, part.value]));
  const offset = parts.timeZoneName === "GMT" ? "+00:00" : String(parts.timeZoneName ?? "GMT+00:00").replace(/^GMT/, "");
  return parts.year + "-" + parts.month + "-" + parts.day + "T" + parts.hour + ":" + parts.minute + ":" + parts.second + offset;
}
function insideProject(projectPath: string, value: string): { absolute: string; relative: string } {
  const normalized = value.replaceAll("\\", "/").replace(/^\.\//, "");
  if (path.posix.isAbsolute(normalized) || path.win32.isAbsolute(normalized)) throw new Error("路径必须是项目内相对路径：" + value);
  const absolute = path.resolve(projectPath, normalized);
  const relative = path.relative(projectPath, absolute);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("路径必须位于项目目录内：" + value);
  return { absolute, relative: relative.replaceAll("\\", "/") };
}
function keyFor(row: Record<string, unknown>, keys: readonly string[]): string {
  return JSON.stringify(keys.map((key) => row[key] ?? null));
}
function rowSortCompare(a: Record<string, unknown>, b: Record<string, unknown>, keys: readonly string[]): number {
  for (const key of keys) {
    const left = a[key] === null || a[key] === undefined ? "" : String(a[key]);
    const right = b[key] === null || b[key] === undefined ? "" : String(b[key]);
    const order = compareKeys(left, right);
    if (order) return order;
  }
  return 0;
}
function gitignoreGlobMatches(pattern: string, target: string): boolean {
  let source = "^";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]!;
    if (char === "\\" && index + 1 < pattern.length) {
      source += pattern[++index]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    } else if (char === "*") {
      if (pattern[index + 1] === "*") {
        index += 1;
        if (pattern[index + 1] === "/") {
          index += 1;
          source += "(?:.*/)?";
        } else source += ".*";
      } else source += "[^/]*";
    } else if (char === "?") source += "[^/]";
    else if (char === "[") {
      const end = pattern.indexOf("]", index + 1);
      if (end < 0) source += "\\[";
      else {
        source += pattern.slice(index, end + 1);
        index = end;
      }
    } else source += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(source + "$", "u").test(target);
}

function rootFileIgnoredByGitignore(contents: string, fileName: string): boolean {
  let ignored = false;
  for (const rawLine of contents.split(/\r?\n/u)) {
    const line = rawLine.replace(/\s+$/u, "");
    if (!line || (line.startsWith("#") && !line.startsWith("\\#"))) continue;
    const negated = line.startsWith("!");
    const pattern = line.slice(negated ? 1 : 0).replace(/^\//u, "");
    if (!pattern || pattern.endsWith("/")) continue;
    if (gitignoreGlobMatches(pattern, fileName)) ignored = !negated;
  }
  return ignored;
}

async function appendWorkspaceIgnoreCheck(project: string, paths: ProjectPaths, checks: FileCheck[]): Promise<void> {
  const gitignorePath = path.posix.join(path.posix.dirname(paths.readme), ".gitignore");
  try {
    const contents = await readFile(path.join(project, gitignorePath), "utf8");
    if (!rootFileIgnoredByGitignore(contents, ".env")) {
      checks.push({ path: gitignorePath, kind: "config", status: "error", rule: "schema",
        message: "工作区 .gitignore 必须忽略根目录 .env，避免同步 WordPress 凭据。", repair: null });
    } else {
      checks.push({ path: gitignorePath, kind: "config", status: "ok", message: ".env 已被忽略。", repair: null });
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      checks.push({ path: gitignorePath, kind: "config", status: "missing", rule: "missing",
        message: "工作区缺少 .gitignore，必须忽略根目录 .env。", repair: null });
    } else {
      checks.push({ path: gitignorePath, kind: "config", status: "error", rule: "parse",
        message: error instanceof Error ? error.message : String(error), repair: null });
    }
  }
}

function firstRule(checks: FileCheck[], pathName: string, rule: FileCheck["rule"], message: string, specs: FileSpec[]): void {
  const spec = specs.find((item) => item.path === pathName);
  checks.push({ path: pathName, kind: spec?.kind ?? "sync", status: "error", rule, message, repair: spec?.repair ?? null });
}
function repairFor(spec: FileSpec, rule: FileCheck["rule"]): RepairAction | null {
  if (spec.kind === "ledger" && (rule === "parse" || rule === "schema" || rule === "header" || rule === "missing")) return "restore_archive";
  if (rule === "pk_duplicate" || rule === "sort") return "autofix";
  return spec.repair ?? null;
}
async function validateRows(schemaName: string, rows: Record<string, unknown>[]): Promise<string | null> {
  const schema = await getSchema(schemaName);
  for (let index = 0; index < rows.length; index += 1) {
    if (!schema.validate(rows[index])) return "第 " + (index + 1) + " 行 " + errorText(schema.validate.errors);
  }
  return null;
}
async function readDataText(absolute: string, readOverrides?: ReadonlyMap<string, Buffer | null>): Promise<string> {
  const key = path.resolve(absolute);
  if (readOverrides?.has(key)) {
    const bytes = readOverrides.get(key);
    if (bytes === null) throw Object.assign(new Error("File not found"), { code: "ENOENT" });
    return bytes?.toString("utf8") ?? "";
  }
  return readFile(absolute, "utf8");
}

async function checkData(
  spec: FileSpec,
  absolute: string,
  paths: ProjectPaths,
  readOverrides?: ReadonlyMap<string, Buffer | null>,
): Promise<{ rows: Record<string, unknown>[]; count: number; schemaError?: string; headerError?: string; line?: number }> {
  if (spec.format === "text") return { rows: [], count: 1 };
  if (spec.format === "json") {
    const value: unknown = JSON.parse(await readDataText(absolute, readOverrides));
    if (spec.arraySchema) {
      if (!Array.isArray(value)) throw new Error("应为 JSON 数组");
      const rows = value as Record<string, unknown>[];
      const schemaError = await validateRows(spec.arraySchema, rows);
      return { rows, count: rows.length, ...(schemaError ? { schemaError } : {}) };
    }
    const rows = value && typeof value === "object" && !Array.isArray(value) ? [value as Record<string, unknown>] : [];
    if (spec.path === paths.site && rows[0]) delete rows[0].workspace_folders;
    const schemaError = spec.schema ? await validateRows(spec.schema, rows) : null;
    return { rows, count: rows.length, ...(schemaError ? { schemaError } : {}) };
  }
  if (spec.format === "csv") {
    const source = await readDataText(absolute, readOverrides);
    const expected = expectedCsvHeaders(spec);
    if (!csvHeaderMatches(source, spec)) return { rows: [], count: 0, headerError: "CSV 表头应为 " + expected };
    const rows = readOverrides?.has(path.resolve(absolute))
      ? parseCsv(source, absolute) as Record<string, unknown>[]
      : await readCsv(absolute) as Record<string, unknown>[];
    const schemaError = spec.schema ? await validateRows(spec.schema, rows) : null;
    return { rows, count: rows.length, ...(schemaError ? { schemaError } : {}) };
  }
  let rows: Record<string, unknown>[];
  try {
    const source = readOverrides?.has(path.resolve(absolute)) ? await readDataText(absolute, readOverrides) : undefined;
    rows = source === undefined ? await readJsonl(absolute) : parseJsonl(source, absolute);
  }
  catch (error) {
    const match = String(error).match(/:(\d+): JSONL/);
    const parseError = new Error(error instanceof Error ? error.message : String(error));
    if (match) Object.assign(parseError, { line: Number(match[1]) });
    throw parseError;
  }
  const schemaError = spec.schema ? await validateRows(spec.schema, rows) : null;
  return { rows, count: rows.length, ...(schemaError ? { schemaError } : {}) };
}

export async function validateProjectFiles(projectPath: string, options: ValidateOptions = {}): Promise<ValidationReport> {
  const project = path.resolve(projectPath);
  const layout = await resolveProjectLayout(project);
  const paths = pathsFor(layout);
  const allSpecs = specsFor(paths);
  const siteFile = path.join(project, paths.site);
  let timezone = "UTC";
  let siteConfig: Partial<SiteConfig> | null = null;
  try {
    const config = JSON.parse(await readDataText(siteFile, options.readOverrides)) as Partial<SiteConfig>;
    siteConfig = config;
    if (typeof config.timezone === "string") timezone = config.timezone;
  } catch { /* the site file check below records a missing or malformed configuration */ }
  const selected = options.selectedPath ? insideProject(project, options.selectedPath).relative : "";
  const specs = allSpecs.filter((spec) => !selected || spec.path === selected || spec.path.startsWith(selected + "/"));
  if (!selected || selected === paths.eventsDir || selected.startsWith(paths.eventsDir + "/")) {
    const eventDirectory = path.join(project, paths.eventsDir);
    const eventNames = new Set((await readdir(eventDirectory).catch(() => []))
      .filter((name) => /^\d{4}-\d{2}\.jsonl$/.test(name)));
    for (const [absolute, bytes] of options.readOverrides ?? []) {
      const relative = path.relative(project, absolute).replaceAll("\\", "/");
      const prefix = `${paths.eventsDir}/`;
      if (!relative.startsWith(prefix)) continue;
      const name = relative.slice(prefix.length);
      if (!/^\d{4}-\d{2}\.jsonl$/.test(name)) continue;
      if (bytes === null) eventNames.delete(name);
      else eventNames.add(name);
    }
    const eventFiles = [...eventNames];
    for (const name of eventFiles.filter((item) => /^\d{4}-\d{2}\.jsonl$/.test(item))) {
      const relative = path.posix.join(paths.eventsDir, name);
      if (!selected || relative === selected || relative.startsWith(selected + "/")) {
        specs.push({ path: relative, kind: "sync", format: "jsonl", schema: "inventory_event", key: ["date", "sku", "type"], repair: "regenerate:daily" });
      }
    }
  }
  const checks: FileCheck[] = [];
  const validRows = new Map<string, Record<string, unknown>[]>();
  for (const spec of specs) {
    const absolute = path.join(project, spec.path);
    try {
      const overrideKey = path.resolve(absolute);
      const hasOverride = options.readOverrides?.has(overrideKey) ?? false;
      const overrideBytes = options.readOverrides?.get(overrideKey);
      if (hasOverride && overrideBytes === null) throw Object.assign(new Error("File not found"), { code: "ENOENT" });
      const info = hasOverride
        ? await stat(absolute).catch(() => ({ size: overrideBytes?.length ?? 0, mtime: new Date(0) }))
        : await stat(absolute);
      try {
        const data = await checkData(spec, absolute, paths, options.readOverrides);
        if (data.headerError) {
          checks.push({ path: spec.path, kind: spec.kind, status: "error", rule: "header", message: data.headerError, records: data.count, size: info.size, modified_at: info.mtime.toISOString(), repair: repairFor(spec, "header") });
          continue;
        }
        if (spec.path.startsWith(paths.eventsDir + "/")) {
          const month = path.posix.basename(spec.path, ".jsonl");
          if (data.rows.some((row) => typeof row.date !== "string" || !row.date.startsWith(month))) {
            checks.push({ path: spec.path, kind: spec.kind, status: "error", rule: "schema", message: "事件日期必须属于文件月份 " + month,
              records: data.count, size: info.size, modified_at: info.mtime.toISOString(), repair: repairFor(spec, "schema") });
            continue;
          }
        }
        validRows.set(spec.path, data.rows);
        const violations: FileCheck[] = [];
        if (data.schemaError) violations.push({ path: spec.path, kind: spec.kind, status: "error", rule: "schema", message: data.schemaError, records: data.count, size: info.size, modified_at: info.mtime.toISOString(), repair: repairFor(spec, "schema") });
        const schema = spec.schema ? (await getSchema(spec.schema)).schema as Record<string, unknown> : null;
        const keys = spec.key ?? (Array.isArray(schema?.["x-primary-key"]) ? schema["x-primary-key"] as string[] : []);
        const duplicates = new Set<string>();
        const seen = new Set<string>();
        for (const row of data.rows) {
          if (!keys.length) break;
          const key = keyFor(row, keys);
          if (seen.has(key)) duplicates.add(key);
          seen.add(key);
        }
        if (duplicates.size) {
          violations.push({ path: spec.path, kind: spec.kind, status: "error", rule: "pk_duplicate", message: "主键重复 " + duplicates.size + " 个", records: data.count, size: info.size, modified_at: info.mtime.toISOString(), repair: repairFor(spec, "pk_duplicate") });
        }
        if (keys.length && data.rows.some((row, index) => index > 0 && rowSortCompare(data.rows[index - 1]!, row, keys) > 0)) {
          violations.push({ path: spec.path, kind: spec.kind, status: "error", rule: "sort", message: "未按主键 " + keys.join(", ") + " 排序", records: data.count, size: info.size, modified_at: info.mtime.toISOString(), repair: repairFor(spec, "sort") });
        }
        if (violations.length) {
          checks.push(...violations);
          continue;
        }
        const copies = await findConflictCopies(path.dirname(absolute));
        const basename = path.basename(absolute).toLowerCase();
        const stem = path.basename(absolute, path.extname(absolute)).toLowerCase();
        const conflicts = copies.filter((copy) => {
          const name = path.basename(copy).toLowerCase();
          return name.startsWith(basename) || (path.extname(copy).toLowerCase() === path.extname(absolute).toLowerCase()
            && name.startsWith(stem) && /^[\s.(_-]/u.test(name.slice(stem.length)));
        }).sort(compareKeys);
        const conflict = conflicts[0];
        checks.push({ path: spec.path, kind: spec.kind, status: conflict ? "conflict_copy" : "ok",
          ...(conflict ? { rule: "conflict_copy", message: "发现冲突副本：" + path.basename(conflict),
            conflict_copy_path: path.relative(project, conflict).replaceAll("\\", "/") } : {}),
          records: data.count, size: info.size, modified_at: info.mtime.toISOString(), repair: conflict ? "delete_copy" : spec.repair ?? null });
      } catch (error) {
        const line = typeof error === "object" && error !== null && "line" in error ? Number(error.line) : undefined;
        checks.push({ path: spec.path, kind: spec.kind, status: "error", rule: "parse", message: error instanceof Error ? error.message : String(error),
          ...(line ? { line } : {}), records: null, size: info.size, modified_at: info.mtime.toISOString(), repair: repairFor(spec, "parse") });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") checks.push({ path: spec.path, kind: spec.kind, status: "missing", rule: "missing", message: "文件不存在。", repair: repairFor(spec, "missing") });
      else checks.push({ path: spec.path, kind: spec.kind, status: "error", rule: "parse", message: error instanceof Error ? error.message : String(error), repair: repairFor(spec, "parse") });
    }
  }
  const skuPath = paths.skus;
  if (selected && !validRows.has(skuPath)
    && [paths.inventoryLatest, paths.skuMedia, paths.skuTags].some((relative) => validRows.has(relative))) {
    try {
      const rows = parseJsonl(await readDataText(path.join(project, skuPath), options.readOverrides), skuPath);
      const schemaError = await validateRows("sku", rows);
      if (schemaError) throw new Error(schemaError);
      validRows.set(skuPath, rows);
    } catch (error) {
      for (const relative of [paths.inventoryLatest, paths.skuMedia, paths.skuTags].filter((name) => validRows.has(name))) {
        firstRule(checks, relative, "ref", "无法读取 SKU 引用依赖：" + (error instanceof Error ? error.message : String(error)), allSpecs);
      }
    }
  }
  const skuRows = validRows.get(skuPath) ?? [];
  const skus = new Set(skuRows.map((row) => String(row.sku ?? "")));
  for (const relative of [paths.inventoryLatest, paths.skuMedia, paths.skuTags]) {
    if (selected && !validRows.has(skuPath)) continue;
    const bad = (validRows.get(relative) ?? []).filter((row) => row.sku && !skus.has(String(row.sku)));
    if (bad.length) firstRule(checks, relative, "ref", bad.length + " 个 SKU 不存在，例如 " + String(bad[0]!.sku), allSpecs);
  }
  const keywords = validRows.get(paths.keywords) ?? [];
  const primaryTargets = new Map<string, number>();
  for (const row of keywords) if (row.role === "primary" && typeof row.target_url === "string" && row.target_url) {
    primaryTargets.set(row.target_url, (primaryTargets.get(row.target_url) ?? 0) + 1);
  }
  const duplicateTargets = [...primaryTargets].filter(([, count]) => count > 1);
  if (duplicateTargets.length) firstRule(checks, paths.keywords, "schema", "同一目标 URL 有多个 primary 关键词，例如 " + duplicateTargets[0]![0], allSpecs);
  const readme = checks.find((check) => check.path === paths.readme);
  if (readme?.status === "ok") {
    const contents = await readFile(path.join(project, paths.readme), "utf8");
    const markers = [...contents.matchAll(/<!-- siteindex:auto:(start|end) id="([^"]+)" -->/g)]
      .filter((match) => match[2] !== "folder-map");
    const starts = markers.filter((match) => match[1] === "start").length;
    const ends = markers.length - starts;
    if (starts !== ends) firstRule(checks, paths.readme, "readme_markers", "README 自动区块标记未成对。", allSpecs);
  }
  const runs = validRows.get(paths.runs) ?? [];
  const rawFeedUrl = siteConfig?.crawl?.feed_url;
  const feedUrls = typeof rawFeedUrl === "string" ? [rawFeedUrl] : Array.isArray(rawFeedUrl) ? rawFeedUrl : [];
  const hasConfiguredFeed = feedUrls.some((item) => typeof item === "string" && item.trim().length > 0 && item.trim().toLowerCase() !== "todo");
  const shouldCheckDailyStale = siteConfig?.schedule?.daily?.enabled !== false
    && (hasConfiguredFeed || Boolean(siteConfig?.crawl?.auto_collect_products));
  if (shouldCheckDailyStale) {
    const completedDaily = runs
      .filter((row) => row.job === "daily" && (row.status === "ok" || row.status === "partial" || row.status === "skipped"))
      .map((row) => Date.parse(String(row.finished_at ?? row.started_at ?? "")))
      .filter(Number.isFinite)
      .sort((a, b) => b - a)[0];
    if (completedDaily !== undefined && (options.now ?? new Date()).getTime() - completedDaily > 36 * 60 * 60 * 1000) {
      firstRule(checks, paths.runs, "stale", "最近一次成功 daily 超过 36 小时。", allSpecs);
    }
  }
  const gitignorePath = path.posix.join(path.posix.dirname(paths.readme), ".gitignore");
  if (layout === "workspace" && (!selected || selected === gitignorePath)) {
    await appendWorkspaceIgnoreCheck(project, paths, checks);
  }
  if (!selected || selected === paths.agentActivity) {
    const activityAbs = path.join(project, paths.agentActivity);
    try {
      const info = await stat(activityAbs);
      const raw = await readFile(activityAbs, "utf8");
      const lines = raw.split(/\r?\n/u);
      let count = 0;
      let badLine: number | undefined;
      let badMessage: string | undefined;
      let badRule: "parse" | "ref" = "parse";
      for (let idx = 0; idx < lines.length; idx += 1) {
        const trimmed = lines[idx]!.trim();
        if (!trimmed) continue;
        count += 1;
        let parsed: unknown;
        try { parsed = JSON.parse(trimmed); }
        catch { badLine = idx + 1; badRule = "parse"; badMessage = "agent_activity.jsonl 第 " + (idx + 1) + " 行不是有效 JSON。"; break; }
        const obj = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
        if (!obj || typeof obj.agent !== "string" || typeof obj.task !== "string" || typeof obj.recorded_at !== "string" || !Array.isArray(obj.outputs)) {
          badLine = idx + 1;
          badRule = "parse";
          badMessage = "agent_activity.jsonl 第 " + (idx + 1) + " 行缺少必需字段。";
          break;
        }
        for (const out of obj.outputs) {
          if (typeof out !== "string") {
            badLine = idx + 1;
            badRule = "ref";
            badMessage = "agent_activity.jsonl 第 " + (idx + 1) + " 行 outputs 必须为字符串路径。";
            break;
          }
          try { insideProject(project, out); }
          catch (err) {
            badLine = idx + 1;
            badRule = "ref";
            badMessage = err instanceof Error ? err.message : "outputs 包含越界路径。";
            break;
          }
        }
        if (badMessage) break;
      }
      if (badMessage) {
        checks.push({
          path: paths.agentActivity, kind: "sync", status: "error", rule: badRule,
          message: badMessage, ...(badLine ? { line: badLine } : {}), records: count,
          size: info.size, modified_at: info.mtime.toISOString(), repair: null,
        });
      } else {
        checks.push({
          path: paths.agentActivity, kind: "sync", status: "ok", message: "正常",
          records: count, size: info.size, modified_at: info.mtime.toISOString(), repair: null,
        });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        checks.push({
          path: paths.agentActivity, kind: "sync", status: "error", rule: "parse",
          message: error instanceof Error ? error.message : String(error), repair: null,
        });
      }
    }
  }
  const report: ValidationReport = {
    checked_at: localTimestamp(timezone, options.now),
    trigger: options.trigger ?? "manual",
    summary: {
      total: checks.length,
      ok: checks.filter((check) => check.status === "ok").length,
      error: checks.filter((check) => check.status === "error").length,
      missing: checks.filter((check) => check.status === "missing").length,
      conflict_copy: checks.filter((check) => check.status === "conflict_copy").length,
    },
    files: checks,
  };
  if (!selected && options.writeReport !== false) {
    await atomicWrite(path.join(project, paths.validation), JSON.stringify(report, null, 2) + "\n");
  }
  return report;
}

function repairSchema(pathName: string, specs: FileSpec[], paths: ProjectPaths): { schema?: string; headers?: readonly string[]; key?: readonly string[] } {
  const spec = specs.find((item) => item.path === pathName);
  if (!spec) return {};
  if (spec.path === paths.categories) return { key: ["slug"] };
  const schema = spec.schema;
  const schemaKey = spec.key ?? (schema ? undefined : undefined);
  const headers = spec.writeHeaders ?? spec.headers;
  return { ...(schema ? { schema } : {}), ...(headers ? { headers } : {}), ...(schemaKey ? { key: schemaKey } : {}) };
}
function stableKey(row: Record<string, unknown>, keys: readonly string[]): string { return keys.map((key) => String(row[key] ?? "")).join("\u0000"); }
async function autofix(projectPath: string, relative: string, absolute: string, paths: ProjectPaths): Promise<void> {
  const specs = specsFor(paths);
  const spec = specs.find((item) => item.path === relative);
  if (!spec) throw new Error("此文件暂不支持自动整理：" + relative);
  const settings = repairSchema(relative, specs, paths);
  if (spec.format === "jsonl") {
    const rows = await readJsonl(absolute);
    let keys = settings.key;
    if (!keys && settings.schema) {
      const schema = (await getSchema(settings.schema)).schema as Record<string, unknown>;
      keys = Array.isArray(schema["x-primary-key"]) ? schema["x-primary-key"] as string[] : [];
    }
    const unique = new Map<string, Record<string, unknown>>();
    for (const row of rows) unique.set(stableKey(row, keys ?? []), row);
    await writeJsonl(absolute, [...unique.values()], settings.schema ?? { primaryKey: keys ?? [] });
    return;
  }
  if (spec.format === "csv") {
    const source = await readFile(absolute, "utf8");
    if (!csvHeaderMatches(source, spec)) throw new Error("CSV 表头无法识别；原文件未修改。");
    const rows = parseCsv(source, absolute);
    const headers = settings.headers ?? spec.writeHeaders ?? spec.headers;
    if (!headers) throw new Error("缺少 CSV 表头规范：" + relative);
    const unique = new Map<string, Record<string, unknown>>();
    for (const row of rows) unique.set(stableKey(row, settings.key ?? spec.key ?? []), row);
    await writeCsv(absolute, [...unique.values()], headers, settings.key ?? spec.key ?? []);
    return;
  }
  if (spec.format === "json" && spec.arraySchema) {
    const rows = JSON.parse(await readFile(absolute, "utf8")) as Record<string, unknown>[];
    const unique = new Map(rows.map((row) => [stableKey(row, ["slug"]), row]));
    const sorted = [...unique.values()].sort((a, b) => compareKeys(String(a.slug ?? ""), String(b.slug ?? "")));
    await atomicWrite(absolute, JSON.stringify(sorted, null, 2) + "\n");
    return;
  }
  if (spec.format === "json") {
    const value = JSON.parse(await readFile(absolute, "utf8")) as Record<string, unknown>;
    if (relative === paths.site && value && typeof value === "object") delete value.workspace_folders;
    await atomicWrite(absolute, JSON.stringify(value, null, 2) + "\n");
    return;
  }
  const contents = await readFile(absolute, "utf8");
  await atomicWrite(absolute, contents.replace(/\r\n?/g, "\n").replace(/\n*$/, "\n"));
}
async function restoreArchive(projectPath: string, relative: string, absolute: string, paths: ProjectPaths): Promise<string | undefined> {
  const archiveRoot = path.join(projectPath, paths.archiveDir);
  const months = await readdir(archiveRoot, { withFileTypes: true }).catch(() => []);
  const candidates: { month: string; file: string }[] = [];
  for (const month of months.filter((item) => item.isDirectory()).map((item) => item.name).sort().reverse()) {
    const dir = path.join(archiveRoot, month);
    const visit = async (folder: string): Promise<void> => {
      for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
        const file = path.join(folder, entry.name);
        if (entry.isDirectory()) await visit(file);
        else if (entry.isFile() && entry.name.toLowerCase().endsWith(".gz")) {
          const stored = path.relative(dir, file).replaceAll("\\", "/").replace(/\.gz$/i, "");
          if (stored === relative || stored.endsWith("/" + relative)) candidates.push({ month, file });
        }
      }
    };
    await visit(dir);
    if (candidates.length) break;
  }
  const candidate = candidates.sort((a, b) => b.month.localeCompare(a.month))[0];
  if (!candidate) throw new Error("没有找到 " + relative + " 的月度归档。");
  const restored = gunzipSync(await readFile(candidate.file));
  const current = await readFile(absolute).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  let quarantinePath: string | undefined;
  if (current !== undefined) {
    const backup = path.join(archiveRoot, "quarantine", new Date().toISOString().slice(0, 10), path.basename(absolute) + "." + randomUUID());
    await atomicWrite(backup, current);
    quarantinePath = path.relative(projectPath, backup).replaceAll("\\", "/");
  }
  await mkdir(path.dirname(absolute), { recursive: true });
  await atomicWrite(absolute, restored);
  return quarantinePath;
}

export async function repairProjectFile(projectPath: string, relativePath: string, action: RepairAction, options: RepairOptions): Promise<{ quarantine_path: string } | void> {
  const project = path.resolve(projectPath);
  const layout = await resolveProjectLayout(project);
  const paths = pathsFor(layout);
  const target = insideProject(project, relativePath);
  if (action === "delete_copy") {
    if (!isConflictCopy(path.basename(target.absolute))) throw new Error("指定文件不是已识别的冲突副本：" + relativePath);
    const realRelative = path.relative(await realpath(project), await realpath(target.absolute));
    if (realRelative.startsWith("..") || path.isAbsolute(realRelative)) throw new Error("路径必须位于项目目录内：" + relativePath);
    const archive = path.join(project, paths.archiveDir, "quarantine", new Date().toISOString().slice(0, 10), path.basename(target.absolute) + "." + randomUUID());
    await mkdir(path.dirname(archive), { recursive: true });
    await rename(target.absolute, archive);
    return { quarantine_path: path.relative(project, archive).replaceAll("\\", "/") };
  }
  if (action === "autofix") { await autofix(project, target.relative, target.absolute, paths); return; }
  if (action === "restore_archive") {
    const quarantinePath = await restoreArchive(project, target.relative, target.absolute, paths);
    return quarantinePath ? { quarantine_path: quarantinePath } : undefined;
  }
  if (action.startsWith("regenerate:")) {
    const task = action.slice("regenerate:".length);
    const parts = task.split(".", 2);
    const job = parts[0] as JobName;
    const only = parts[1];
    const result = await options.runJob(job, only);
    if (result.status === "failed") throw new Error(result.summary + (result.errors?.length ? "\n" + result.errors.join("\n") : ""));
    return;
  }
  throw new Error("不支持的修复操作：" + action);
}
