#!/usr/bin/env node
/**
 * @siteindex/cli — 工作流 A 负责。
 * 命令表见 docs/ARCHITECTURE.md §6；退出码见 @siteindex/shared EXIT。
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { access, cp, link, mkdir, open, readFile, readdir, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  appendAgentActivity,
  atomicWrite,
  assertProjectStorageLocal,
  computeProjectChanges,
  createCoreService,
  deleteLedger,
  pathsForProject,
  resolveProjectLayout,
  renderEdm,
  upsertLedger,
  writeRunner,
  type CoreService,
  type LedgerKey,
  type LedgerName,
} from "@siteindex/core";
import {
  CLI_BIN,
  CLI_COMMANDS,
  EXIT,
  QUERY_TARGETS,
  WRITABLE_LEDGERS,
  isSiteIndexError,
  type AppSettings,
  type CliJsonOutput,
  type CreateProjectInput,
  type ExitCode,
  type JobName,
  type ListQuery,
  type ProjectId,
  type RepairAction,
  type ScheduleConfig,
  type SkillInfo,
  type ProductFilters,
  type SkuStockFilters,
  type SeoPageFilters,
  type SeoIssueFilters,
  type BlogFilters,
  type KeywordFilters,
  type SkuImageFilters,
  type EdmCandidatesQuery,
  type EdmMediaGapsQuery,
  type EdmCampaignSafetyQuery,
} from "@siteindex/shared";
import { buildTodoBrief } from "./todo-brief";

export interface CliIO {
  out: (text: string) => void;
  err: (text: string) => void;
  stdin?: () => Promise<string>;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  service?: CoreService;
  settings?: Partial<CliRuntimeSettings>;
  skillsDir?: string;
  templateDir?: string;
}

export interface CliRuntimeSettings {
  device_id?: string;
  device_name?: string;
  projects_root?: string;
  extra_projects?: string[];
  cache_dir?: string;
  skill_platforms?: AppSettings["skill_platforms"];
}

type RuntimeSettings = CliRuntimeSettings;

interface ParsedArgs {
  positionals: string[];
  options: Map<string, (string | true)[]>;
  json: boolean;
  help: boolean;
}

interface Outcome {
  exitCode: ExitCode;
  data?: unknown;
  message?: string;
  error?: { code: string; message: string };
}

interface Runtime {
  io: CliIO;
  settings: RuntimeSettings;
  cwd: string;
  env: NodeJS.ProcessEnv;
  cacheDir: string;
  deviceId: string;
  deviceName: string;
  skillsDir: string;
  service: CoreService;
}

class CliError extends Error {
  readonly code: string;
  readonly exitCode: ExitCode;
  constructor(code: string, message: string, exitCode: ExitCode = EXIT.BAD_ARGS) {
    super(message);
    this.name = "CliError";
    this.code = code;
    this.exitCode = exitCode;
  }
}

async function writeEdmIndexNoClobber(outputPath: string, content: string): Promise<"created" | "unchanged"> {
  const readExisting = async (): Promise<string | null> => {
    try { return await readFile(outputPath, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  };

  const existing = await readExisting().catch(() => {
    throw new CliError("WRITE_FAILED", "无法读取 EDM 清单目标。", EXIT.VALIDATION_FAILED);
  });
  if (existing !== null) {
    if (existing === content) return "unchanged";
    throw new CliError("EDM_INDEX_CONFLICT", "目标文件已存在且内容不同，未做修改。", EXIT.VALIDATION_FAILED);
  }

  const temporaryPath = path.join(path.dirname(outputPath), `.${path.basename(outputPath)}.tmp-${process.pid}-${randomUUID()}`);
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(temporaryPath, "wx");
    await handle.writeFile(content, "utf8");
    await handle.sync();
    await handle.close();
    handle = undefined;
    try { await link(temporaryPath, outputPath); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const racedContent = await readFile(outputPath, "utf8");
      if (racedContent === content) return "unchanged";
      throw new CliError("EDM_INDEX_CONFLICT", "目标文件已存在且内容不同，未做修改。", EXIT.VALIDATION_FAILED);
    }
    return "created";
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError("WRITE_FAILED", "无法安全创建 EDM 清单。", EXIT.VALIDATION_FAILED);
  } finally {
    await handle?.close().catch(() => undefined);
    await unlink(temporaryPath).catch(() => undefined);
  }
}

const BOOLEAN_OPTIONS = new Set(["allow-oos", "force", "json", "repair", "parent-only", "include-excluded", "auto-collect", "only-child", "clear-note", "clear-deferral"]);
const QUERY_CONTROL_OPTIONS = new Set(["page", "size", "search", "sort", "order"]);

function parseArgs(argv: readonly string[]): ParsedArgs {
  const positionals: string[] = [];
  const options = new Map<string, (string | true)[]>();
  let json = false;
  let help = false;
  let positionalOnly = false;
  const addOption = (key: string, value: string | true) => {
    const current = options.get(key) ?? [];
    current.push(value);
    options.set(key, current);
  };

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!;
    if (positionalOnly) { positionals.push(token); continue; }
    if (token === "--") { positionalOnly = true; continue; }
    if (token === "--json") { json = true; continue; }
    if (token === "--help" || token === "-h") { help = true; continue; }
    if (!token.startsWith("--")) { positionals.push(token); continue; }

    const equals = token.indexOf("=");
    const key = token.slice(2, equals < 0 ? undefined : equals);
    if (!key) throw new CliError("BAD_ARGS", "选项名称不能为空。");
    if (equals >= 0) { addOption(key, token.slice(equals + 1)); continue; }
    if (BOOLEAN_OPTIONS.has(key)) { addOption(key, true); continue; }
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new CliError("BAD_ARGS", "选项 --" + key + " 需要一个值。");
    addOption(key, value);
    index += 1;
  }
  return { positionals, options, json, help };
}

function option(options: ParsedArgs["options"], name: string): string | undefined {
  const value = options.get(name)?.[0];
  return typeof value === "string" ? value : undefined;
}

function validCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function optionEnabled(options: ParsedArgs["options"], name: string): boolean {
  const value = options.get(name)?.[0];
  return value === true || value === "true" || value === "1";
}

function booleanOption(options: ParsedArgs["options"], name: string): boolean {
  const values = options.get(name) ?? [];
  if (values.length > 1) throw new CliError("BAD_ARGS", `--${name} 只能指定一次。`);
  const value = values[0];
  if (value === undefined) return false;
  if (value === true || value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  throw new CliError("BAD_ARGS", `--${name} 只能是 true 或 false。`);
}

function repeatableStrings(options: ParsedArgs["options"], name: string): string[] {
  const values = options.get(name) ?? [];
  if (values.some((value) => typeof value !== "string" || !value.trim())) {
    throw new CliError("BAD_ARGS", `--${name} 需要非空文本。`);
  }
  return values.map((value) => typeof value === "string" ? value : "");
}

function requiredArg(args: readonly string[], index: number, usage: string): string {
  const value = args[index];
  if (!value) throw new CliError("BAD_ARGS", "用法: " + CLI_BIN + " " + usage);
  return value;
}

function parseInteger(value: string | undefined, fallback: number, label: string, minimum = 0): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < minimum) throw new CliError("BAD_ARGS", label + " 必须是大于等于 " + minimum + " 的整数。");
  return parsed;
}

function parseFilterValue(value: string | true | undefined): unknown {
  if (value === true || value === "true") return true;
  if (value === "false") return false;
  return value;
}

function queryInput(options: ParsedArgs["options"], positionals: readonly string[]): ListQuery<Record<string, unknown>> {
  const filters: Record<string, unknown> = {};
  for (const [key, values] of options) {
    if (QUERY_CONTROL_OPTIONS.has(key)) continue;
    filters[key.replaceAll("-", "_")] = parseFilterValue(values[0]);
  }
  for (const token of positionals) {
    const separator = token.indexOf("=");
    if (separator > 0) filters[token.slice(0, separator).replaceAll("-", "_")] = parseFilterValue(token.slice(separator + 1));
  }
  const page = parseInteger(option(options, "page"), 1, "--page", 1);
  const pageSize = parseInteger(option(options, "size"), 50, "--size", 0);
  const sortValue = option(options, "sort");
  let sort: ListQuery["sort"];
  if (sortValue) {
    const [field, direction] = sortValue.split(":");
    const dir = direction ?? option(options, "order") ?? "asc";
    if (!field || (dir !== "asc" && dir !== "desc")) throw new CliError("BAD_ARGS", "--sort 用 field[:asc|desc] 格式填写。");
    sort = { field, dir };
  }
  const search = option(options, "search");
  return {
    page, pageSize,
    ...(search !== undefined ? { search } : {}),
    ...(sort ? { sort } : {}),
    ...(Object.keys(filters).length ? { filters } : {}),
  };
}

function parseCsv(text: string): Record<string, string | null>[] {
  const source = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]!;
    if (quoted) {
      if (character === '"' && source[index + 1] === '"') { cell += '"'; index += 1; }
      else if (character === '"') quoted = false;
      else cell += character;
    } else if (character === '"' && cell.length === 0) quoted = true;
    else if (character === ",") { cells.push(cell); cell = ""; }
    else if (character === "\n" || character === "\r") {
      if (character === "\r" && source[index + 1] === "\n") index += 1;
      cells.push(cell); rows.push(cells); cells = []; cell = "";
    } else cell += character;
  }
  if (quoted) throw new CliError("BAD_ARGS", "CSV 输入有未闭合的引号。");
  if (cell.length || cells.length) { cells.push(cell); rows.push(cells); }
  if (!rows.length) return [];
  const headers = rows[0]!;
  return rows.slice(1).filter((row) => !(row.length === 1 && row[0] === ""))
    .map((row) => Object.fromEntries(headers.map((header, index) => {
      const value = row[index];
      return [header, value === undefined || value === "" ? null : value];
    })));
}

function parseJsonRows(text: string): Record<string, unknown>[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const parsed = trimmed.startsWith("[")
    ? JSON.parse(trimmed) as unknown
    : trimmed.split(/\r?\n/u).filter((line) => line.trim()).map((line) => JSON.parse(line) as unknown);
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  if (rows.some((row) => !row || typeof row !== "object" || Array.isArray(row))) throw new CliError("BAD_ARGS", "JSON 台账输入必须由对象组成。");
  return rows as Record<string, unknown>[];
}

function projectId(value: string): ProjectId { return value as ProjectId; }

function parseSettings(value: unknown): RuntimeSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const row = value as Record<string, unknown>;
  return {
    ...(typeof row.device_id === "string" ? { device_id: row.device_id } : {}),
    ...(typeof row.device_name === "string" ? { device_name: row.device_name } : {}),
    ...(typeof row.projects_root === "string" ? { projects_root: row.projects_root } : {}),
    ...(Array.isArray(row.extra_projects) ? { extra_projects: row.extra_projects.filter((item): item is string => typeof item === "string") } : {}),
    ...(typeof row.cache_dir === "string" ? { cache_dir: row.cache_dir } : {}),
    ...(Array.isArray(row.skill_platforms) ? { skill_platforms: row.skill_platforms as AppSettings["skill_platforms"] } : {}),
  };
}

function userDataDirectory(env: NodeJS.ProcessEnv): string {
  if (process.platform === "win32") return path.join(env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "SiteIndex");
  if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Application Support", "SiteIndex");
  return path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "SiteIndex");
}

async function readRuntimeSettings(env: NodeJS.ProcessEnv): Promise<RuntimeSettings> {
  try { return parseSettings(JSON.parse(await readFile(path.join(userDataDirectory(env), "settings.json"), "utf8")) as unknown); }
  catch { return {}; }
}

function resolveProjectPath(value: string, cwd: string, settings: RuntimeSettings): string {
  const localPath = path.resolve(cwd, value);
  const hasPathSyntax = path.isAbsolute(value) || value.startsWith(".") || value.includes("/") || value.includes("\\");
  if (hasPathSyntax || existsSync(localPath)) return localPath;
  const extra = settings.extra_projects?.find((candidate) => path.basename(candidate).toLowerCase() === value.toLowerCase());
  if (extra) return path.resolve(extra);
  return path.resolve(settings.projects_root || path.join(os.homedir(), "SiteIndex", "Projects"), value);
}

async function firstExisting(candidates: readonly string[]): Promise<string> {
  for (const candidate of candidates) {
    try { await access(candidate); return candidate; }
    catch { /* Check the next packaged or development resource location. */ }
  }
  return candidates[0] ?? process.cwd();
}

async function createRuntime(io: CliIO, browserExecutablePath?: string, projectPathOverride?: string): Promise<Runtime> {
  const env = io.env ?? process.env;
  const cwd = path.resolve(io.cwd ?? process.cwd());
  const settings = io.settings ? { ...await readRuntimeSettings(env), ...io.settings } : await readRuntimeSettings(env);
  const userData = userDataDirectory(env);
  const cacheDir = settings.cache_dir || path.join(userData, "cache");
  const deviceId = settings.device_id || createHash("sha256").update(os.hostname() + "\0" + os.homedir()).digest("hex").slice(0, 32);
  const deviceName = settings.device_name || os.hostname();
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const skillsDir = io.skillsDir ?? await firstExisting([
    path.join(moduleDir, "skills"), path.resolve(moduleDir, "../../../skills"), path.resolve(cwd, "skills"),
  ]);
  const templateDir = io.templateDir ?? await firstExisting([
    path.join(moduleDir, "templates", "project"), path.resolve(moduleDir, "../../../templates/project"), path.resolve(cwd, "templates/project"),
  ]);
  const service = io.service ?? createCoreService({
    resolveProject: (id) => projectPathOverride ?? resolveProjectPath(String(id), cwd, settings),
    deviceId, deviceName, cacheDir, templateDir, browserExecutablePath,
  });
  return { io, settings, cwd, env, cacheDir, deviceId, deviceName, skillsDir, service };
}

function outputHelp(): string {
  return "用法: " + CLI_BIN + " <命令> [参数]\n命令: " + [...CLI_COMMANDS.filter((command) => command !== "folders"), "mcp"].join(", ")
    + "\ninit <dir> --url <url> (--feed <url> | --auto-collect) [--category-rule <pattern>]"
    + "\nedm set-image <p> --sku <sku> --url <http(s) 图片地址> [--only-child]"
    + "\ntodo brief <project> --period daily|weekly --json"
    + "\ntodo update <project> <dedupe_key> [--status <状态>] [--note <文字>|--clear-note] [--defer-until YYYY-MM-DD --defer-reason <原因>|--clear-deferral]"
    + "\n运行 design / index-check 时使用 --browser <Chrome/Edge 可执行文件路径>。";
}

function manualImageUrl(raw: string): string {
  let parsed: URL;
  try { parsed = new URL(raw); }
  catch { throw new CliError("BAD_ARGS", "--url 必须是有效的 HTTP 或 HTTPS 图片地址。"); }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new CliError("BAD_ARGS", "--url 必须是无账号密码的 HTTP 或 HTTPS 图片地址。");
  }
  if ([...parsed.searchParams.keys()].some((key) => /^(x-amz-|x-goog-|signature$|sig$|token$|expires$|key-pair-id$)/i.test(key))) {
    throw new CliError("BAD_ARGS", "--url 不能使用带签名或凭据的临时链接。");
  }
  return parsed.href;
}

function success(data: unknown, message?: string): Outcome {
  return { exitCode: EXIT.OK, data, ...(message ? { message } : {}) };
}

function failure(exitCode: ExitCode, code: string, message: string, data?: unknown): Outcome {
  return { exitCode, error: { code, message }, ...(data !== undefined ? { data } : {}) };
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (isSiteIndexError(error)) return error.message;
  if (error && typeof error === "object" && "message" in error && typeof error.message === "string") return error.message;
  return String(error);
}

function errorCode(error: unknown): string {
  if (error instanceof CliError) return error.code;
  if (isSiteIndexError(error)) return error.code;
  if (error && typeof error === "object" && "code" in error && typeof error.code === "string") return error.code;
  return "UNKNOWN";
}

function errorExitCode(error: unknown): ExitCode {
  if (error instanceof CliError) return error.exitCode;
  if (error && typeof error === "object" && "exitCode" in error && typeof error.exitCode === "number") {
    const code = error.exitCode;
    if (Object.values(EXIT).some((value) => value === code)) return code as ExitCode;
  }
  switch (errorCode(error)) {
    case "CONFIG_INVALID": return EXIT.VALIDATION_FAILED;
    case "PROJECT_CLOUD_SYNC_UNSUPPORTED": return EXIT.VALIDATION_FAILED;
    case "GUARD_ABORTED": return EXIT.GUARD_ABORTED;
    case "LOCKED": return EXIT.LOCKED;
    case "NOT_RUNNER": return EXIT.NOT_RUNNER;
    case "BROWSER_UNAVAILABLE": return EXIT.BROWSER_UNAVAILABLE;
    case "PATH_OUTSIDE_PROJECT":
    case "FOLDER_PROTECTED":
    case "FOLDER_EXISTS":
    case "BAD_ARGS": return EXIT.BAD_ARGS;
    default: return EXIT.SOURCE_FAILED;
  }
}

function emitOutcome(io: CliIO, json: boolean, outcome: Outcome): void {
  if (json) {
    const payload: CliJsonOutput = {
      ok: outcome.exitCode === EXIT.OK,
      exit_code: outcome.exitCode,
      ...(outcome.data !== undefined ? { data: outcome.data } : {}),
      ...(outcome.error ? { error: outcome.error } : {}),
    };
    io.out(JSON.stringify(payload));
  } else if (outcome.exitCode === EXIT.OK) {
    io.out(outcome.message ?? JSON.stringify(outcome.data, null, 2));
  } else {
    io.err(outcome.error?.message ?? outcome.message ?? "命令执行失败。");
    if (outcome.data !== undefined) io.err(JSON.stringify(outcome.data, null, 2));
  }
}

async function stdinText(io: CliIO): Promise<string> {
  if (io.stdin) return await io.stdin();
  return await new Promise((resolve, reject) => {
    let input = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk: string) => { input += chunk; });
    process.stdin.once("end", () => resolve(input));
    process.stdin.once("error", reject);
  });
}

async function readRows(runtime: Runtime, ledger: LedgerName, rowsPath: string): Promise<Record<string, unknown>[]> {
  const text = rowsPath === "-" ? await stdinText(runtime.io) : await readFile(path.resolve(runtime.cwd, rowsPath), "utf8");
  return ledger === "sku_media" || ledger === "sku_tags" ? parseCsv(text) : parseJsonRows(text);
}

const LEDGER_KEYS: Record<LedgerName, readonly string[]> = {
  keywords: ["keyword"], sku_media: ["sku", "image_role"], sku_tags: ["sku"],
  edm_campaigns: ["campaign_id"], outreach: ["domain"],
};

function deleteKeys(ledger: LedgerName, raw: readonly string[]): LedgerKey[] {
  const count = LEDGER_KEYS[ledger].length;
  if (count === 1) return [...raw];
  if (raw.every((value) => value.includes("|"))) return [...raw];
  if (raw.length % count !== 0) throw new CliError("BAD_ARGS", "台账 " + ledger + " 的删除键需要字段 " + LEDGER_KEYS[ledger].join("、") + "；复合键可用 | 连接。");
  const keys: LedgerKey[] = [];
  for (let index = 0; index < raw.length; index += count) keys.push(raw.slice(index, index + count));
  return keys;
}

async function query(runtime: Runtime, id: ProjectId, target: string, options: ParsedArgs["options"], extra: readonly string[]): Promise<unknown> {
  if (!(QUERY_TARGETS as readonly string[]).includes(target)) throw new CliError("BAD_ARGS", "不支持的 query 目标: " + target);
  if (target === "product-sku-brief" || target === "product-changes" || target === "product-group-family") {
    if ([...options.keys()].some((key) => key !== "sku")) {
      throw new CliError("BAD_ARGS", "产品场景查询只接受 --sku 参数。", EXIT.BAD_ARGS);
    }
    const skuValues = options.get("sku") ?? [];
    const optionSku = skuValues[0];
    if (skuValues.length > 1 || (optionSku !== undefined && typeof optionSku !== "string")) {
      throw new CliError("BAD_ARGS", "--sku 只能指定一次并需要一个 SKU。", EXIT.BAD_ARGS);
    }
    if (extra.length > 1 || (skuValues.length > 0 && extra.length > 0)) {
      throw new CliError("BAD_ARGS", "产品场景查询最多接受一个 SKU。", EXIT.BAD_ARGS);
    }
    const sku = typeof optionSku === "string" ? optionSku : extra[0];
    if (sku !== undefined && !sku.trim()) throw new CliError("BAD_ARGS", "SKU 不能为空。", EXIT.BAD_ARGS);
    if (target !== "product-changes" && !sku) {
      throw new CliError("BAD_ARGS", "用法: query <p> " + target + " <sku> [--json]");
    }
    if (target === "product-sku-brief") {
      const skuBrief = runtime.service.products.skuBrief;
      if (!skuBrief) throw new CliError("CORE_METHOD_UNAVAILABLE", "当前 Core 不支持 SKU 摘要查询，请更新 SiteIndex 软件。", EXIT.SOURCE_FAILED);
      return await skuBrief(id, sku ?? "");
    }
    if (target === "product-group-family") {
      const groupFamily = runtime.service.products.groupFamily;
      if (!groupFamily) throw new CliError("CORE_METHOD_UNAVAILABLE", "当前 Core 不支持 SKU 家族查询，请更新 SiteIndex 软件。", EXIT.SOURCE_FAILED);
      return await groupFamily(id, sku ?? "");
    }
    const changes = runtime.service.products.changes;
    if (!changes) throw new CliError("CORE_METHOD_UNAVAILABLE", "当前 Core 不支持商品变化记录查询，请更新 SiteIndex 软件。", EXIT.SOURCE_FAILED);
    return sku === undefined ? await changes(id) : await changes(id, sku);
  }
  if (target === "seo-page-brief" || target === "seo-internal-link-context") {
    const optionUrl = option(options, "url");
    if (extra.length > 1 || (optionUrl !== undefined && extra.length > 0)) {
      throw new CliError("BAD_ARGS", "该 SEO 查询只接受一个 URL。", EXIT.BAD_ARGS);
    }
    const url = optionUrl ?? extra[0];
    if (!url) throw new CliError("BAD_ARGS", "用法: query <p> " + target + " <url> [--json]");
    if (target === "seo-page-brief") {
      const pageBrief = runtime.service.seo.pageBrief;
      if (!pageBrief) throw new CliError("CORE_METHOD_UNAVAILABLE", "当前 Core 不支持 SEO 页面摘要查询，请更新 SiteIndex 软件。", EXIT.SOURCE_FAILED);
      return await pageBrief(id, url);
    }
    const internalLinkContext = runtime.service.seo.internalLinkContext;
    if (!internalLinkContext) throw new CliError("CORE_METHOD_UNAVAILABLE", "当前 Core 不支持 SEO 内链上下文查询，请更新 SiteIndex 软件。", EXIT.SOURCE_FAILED);
    return await internalLinkContext(id, url);
  }
  if (target === "seo-issue-candidates") {
    const optionUrl = option(options, "url");
    if (extra.length > 1 || (optionUrl !== undefined && extra.length > 0)) {
      throw new CliError("BAD_ARGS", "该 SEO 查询最多接受一个 URL。", EXIT.BAD_ARGS);
    }
    const issueCandidates = runtime.service.seo.issueCandidates;
    if (!issueCandidates) throw new CliError("CORE_METHOD_UNAVAILABLE", "当前 Core 不支持 SEO 问题候选查询，请更新 SiteIndex 软件。", EXIT.SOURCE_FAILED);
    return await issueCandidates(id, optionUrl ?? extra[0]);
  }
  if (target === "edm-candidates" || target === "edm-media-gaps" || target === "edm-campaign-safety") {
    if (extra.length) throw new CliError("BAD_ARGS", `${target} 使用命名选项，不接受位置参数。`);
    const allowed = target === "edm-candidates"
      ? new Set(["category", "tag", "stock", "parent-only", "include-excluded", "limit"])
      : target === "edm-media-gaps"
        ? new Set(["sku", "stock", "parent-only", "limit"])
        : new Set(["date", "sku"]);
    const unexpected = [...options.keys()].find((key) => !allowed.has(key));
    if (unexpected) throw new CliError("BAD_ARGS", `${target} 不支持 --${unexpected}。`);

    if (target === "edm-candidates") {
      for (const name of ["category", "tag", "stock", "limit"]) {
        if ((options.get(name)?.length ?? 0) > 1) throw new CliError("BAD_ARGS", `--${name} 只能指定一次。`);
      }
      const stock = option(options, "stock");
      if (stock !== undefined && stock !== "in_stock" && stock !== "any") {
        throw new CliError("BAD_ARGS", "--stock 只能是 in_stock 或 any。");
      }
      const method = runtime.service.edm.candidates;
      if (!method) throw new CliError("CORE_METHOD_UNAVAILABLE", "当前 Core 不支持 EDM 候选查询，请更新 SiteIndex 软件。", EXIT.SOURCE_FAILED);
      const query: EdmCandidatesQuery = {
        ...(option(options, "category") !== undefined ? { category: option(options, "category") } : {}),
        ...(option(options, "tag") !== undefined ? { tag: option(options, "tag") } : {}),
        ...(stock ? { stock } : {}),
        ...(options.has("parent-only") ? { parent_only: booleanOption(options, "parent-only") } : {}),
        ...(options.has("include-excluded") ? { include_excluded: booleanOption(options, "include-excluded") } : {}),
        ...(option(options, "limit") !== undefined ? { limit: parseInteger(option(options, "limit"), 0, "--limit", 0) } : {}),
      };
      return await method(id, query);
    }

    if (target === "edm-media-gaps") {
      for (const name of ["stock", "limit"]) {
        if ((options.get(name)?.length ?? 0) > 1) throw new CliError("BAD_ARGS", `--${name} 只能指定一次。`);
      }
      const stock = option(options, "stock");
      if (stock !== undefined && stock !== "in_stock" && stock !== "any") {
        throw new CliError("BAD_ARGS", "--stock 只能是 in_stock 或 any。");
      }
      const method = runtime.service.edm.mediaGaps;
      if (!method) throw new CliError("CORE_METHOD_UNAVAILABLE", "当前 Core 不支持 EDM 图片缺口查询，请更新 SiteIndex 软件。", EXIT.SOURCE_FAILED);
      const query: EdmMediaGapsQuery = {
        skus: repeatableStrings(options, "sku"),
        ...(stock ? { stock } : {}),
        ...(options.has("parent-only") ? { parent_only: booleanOption(options, "parent-only") } : {}),
        ...(option(options, "limit") !== undefined ? { limit: parseInteger(option(options, "limit"), 0, "--limit", 0) } : {}),
      };
      if (!options.has("sku")) delete query.skus;
      return await method(id, query);
    }

    const dates = options.get("date") ?? [];
    if (dates.length !== 1 || typeof dates[0] !== "string" || !dates[0]) {
      throw new CliError("BAD_ARGS", "edm-campaign-safety 必须且只能提供 --date YYYY-MM-DD。");
    }
    const skus = repeatableStrings(options, "sku");
    if (!skus.length) throw new CliError("BAD_ARGS", "edm-campaign-safety 至少需要一个 --sku。");
    const method = runtime.service.edm.campaignSafety;
    if (!method) throw new CliError("CORE_METHOD_UNAVAILABLE", "当前 Core 不支持 EDM 活动安全检查，请更新 SiteIndex 软件。", EXIT.SOURCE_FAILED);
    const query: EdmCampaignSafetyQuery = { campaign_date: dates[0], skus };
    return await method(id, query);
  }
  const q = queryInput(options, extra);
  switch (target) {
    case "products": return await runtime.service.products.list(id, q as unknown as ListQuery<ProductFilters>);
    case "sku-stock": return await runtime.service.inventory.listSkus(id, q as unknown as ListQuery<SkuStockFilters>);
    case "seo-pages": return await runtime.service.seo.listPages(id, q as unknown as ListQuery<SeoPageFilters>);
    case "seo-issues": return await runtime.service.seo.listIssues(id, q as unknown as ListQuery<SeoIssueFilters>);
    case "blog": return await runtime.service.content.listBlog(id, q as unknown as ListQuery<BlogFilters>);
    case "keywords": return await runtime.service.content.listKeywords(id, q as unknown as ListQuery<KeywordFilters>);
    case "sku-media": return await runtime.service.edm.listImages(id, q as unknown as ListQuery<SkuImageFilters>);
    default: throw new CliError("BAD_ARGS", "不支持的 query 目标: " + target);
  }
}

async function skillInfo(skillPath: string, fallbackName: string): Promise<SkillInfo> {
  const markdown = await readFile(path.join(skillPath, "SKILL.md"), "utf8");
  const frontMatter = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(markdown)?.[1] ?? "";
  const field = (name: string): string | undefined => new RegExp("^" + name + ":\\s*[\"']?([^\\r\\n\"']+)", "mu").exec(frontMatter)?.[1]?.trim();
  return {
    name: field("name") || fallbackName,
    version: field("version") || "0.0.0",
    description: field("description") || "",
    has_update: false,
    reads: [],
    writes: [],
  };
}

async function listSkills(skillsDir: string): Promise<{ path: string; info: SkillInfo }[]> {
  let entries;
  try { entries = await readdir(skillsDir, { withFileTypes: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  const names = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  const result: { path: string; info: SkillInfo }[] = [];
  for (const name of names) {
    const skillPath = path.join(skillsDir, name);
    try { result.push({ path: skillPath, info: await skillInfo(skillPath, name) }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  return result;
}

async function syncSkills(runtime: Runtime, project: string): Promise<{ skills: string[]; manifest: string }> {
  const projectPath = resolveProjectPath(project, runtime.cwd, runtime.settings);
  await assertProjectStorageLocal(projectPath);
  const skills = await listSkills(runtime.skillsDir);
  if (!skills.length) throw new CliError("PROJECT_NOT_FOUND", "找不到软件内置 skills 目录。", EXIT.SOURCE_FAILED);
  const paths = await pathsForProject(projectPath);
  const targetRoot = path.join(projectPath, paths.skillsDir);
  await mkdir(targetRoot, { recursive: true });
  for (const skill of skills) await cp(skill.path, path.join(targetRoot, skill.info.name), { recursive: true, force: true });
  const manifestPath = path.join(projectPath, paths.skillsManifest);
  const manifest = { schema_version: "1.0", skills: skills.map(({ info }) => ({ name: info.name, version: info.version })) };
  await atomicWrite(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  return { skills: skills.map(({ info }) => info.name), manifest: manifestPath };
}

function skillTarget(platform: string, runtime: Runtime): string {
  const configured = runtime.settings.skill_platforms?.find((item) => item.id === platform);
  if (configured?.dir) return configured.dir;
  if (platform === "claude-code") return path.join(os.homedir(), ".claude", "skills");
  if (platform === "codex") return path.join(os.homedir(), ".codex", "skills");
  throw new CliError("BAD_ARGS", "未知 platform: " + platform + "；请先在 SiteIndex 设置中配置该 skill 目录。");
}

async function execute(runtime: Runtime, parsed: ParsedArgs): Promise<Outcome> {
  const args = parsed.positionals;
  const command = requiredArg(args, 0, "<命令>");
  const rest = args.slice(1);

  if (command === "detect") {
    return success(await runtime.service.projects.detect(requiredArg(rest, 0, "detect <url>")));
  }

  if (command === "init") {
    const dir = requiredArg(rest, 0, "init <dir> --url <url> (--feed <url> | --auto-collect)");
    const url = option(parsed.options, "url");
    const feed = option(parsed.options, "feed");
    const autoCollect = booleanOption(parsed.options, "auto-collect");
    if (!url || (!feed && !autoCollect)) throw new CliError("BAD_ARGS", "init 必须提供 --url，并提供 --feed 或 --auto-collect。");
    const categoryRule = option(parsed.options, "category-rule");
    if (parsed.options.has("category-rule") && !categoryRule?.trim()) throw new CliError("BAD_ARGS", "--category-rule 不能为空。");
    const simpleName = !path.isAbsolute(dir) && !dir.includes("/") && !dir.includes("\\") && dir !== "." && dir !== "..";
    const targetPath = path.resolve(runtime.cwd, dir);
    const folderName = path.basename(targetPath);
    const missingAs = option(parsed.options, "missing-as") || "out_of_stock";
    if (missingAs !== "out_of_stock" && missingAs !== "removed") throw new CliError("BAD_ARGS", "--missing-as 只能是 out_of_stock 或 removed。");
    const input: CreateProjectInput = {
      url, feed_urls: feed ? feed.split(",").map((item) => item.trim()).filter(Boolean) : [],
      ...(autoCollect ? { auto_collect_products: true } : {}),
      ...(categoryRule ? { categories: { mode: "url_rule" as const, url_pattern: categoryRule } } : {}),
      sku_field: option(parsed.options, "sku-field") || "id",
      category_depth: parseInteger(option(parsed.options, "category-depth"), 1, "--category-depth", 1),
      missing_as: missingAs,
      brand: { name: option(parsed.options, "name") || folderName },
      markets: [],
      projects_root: simpleName ? runtime.settings.projects_root || runtime.cwd : path.dirname(targetPath),
      folder_name: folderName,
      workspace_folders: [], // shared 的旧字段仍必填，core 不再使用。
    };
    if (option(parsed.options, "folders") !== undefined) throw new CliError("BAD_ARGS", "--folders 已停用，请自行管理工作文件夹。");
    const created = await runtime.service.projects.create(input);
    if (!autoCollect) return success(created, "项目已创建。");
    const init = await runtime.service.runJob({ projectPath: path.join(input.projects_root, input.folder_name), job: "init", trigger: "cli" }, (progress) => {
      runtime.io.err(progress.message + (progress.pct === null ? "" : ` ${progress.pct}%`));
    });
    if (init.exitCode !== EXIT.OK) return failure(asExitCode(init.exitCode), "JOB_FAILED", init.summary, { ...created, init });
    return success({ ...created, init }, init.summary);
  }

  if (command === "feed") {
    if (requiredArg(rest, 0, "feed inspect <p>") !== "inspect") throw new CliError("BAD_ARGS", "用法: siteindex feed inspect <p>");
    const detail = await runtime.service.projects.get(projectId(requiredArg(rest, 1, "feed inspect <p>")));
    const feedUrls = Array.isArray(detail.config.crawl.feed_url) ? detail.config.crawl.feed_url : [detail.config.crawl.feed_url];
    return success(await runtime.service.projects.inspectFeed(feedUrls, {
      sku_field: detail.config.crawl.sku_field || "id",
      category_depth: detail.config.crawl.category_depth || 1,
    }));
  }

  if (command === "run" || command === "views") {
    const project = requiredArg(rest, 0, command + " <p>");
    const job = command === "views" ? "views" : requiredArg(rest, 1, "run <p> <daily|weekly|monthly|validate|readme|design|index-check>");
    const allowed = ["daily", "weekly", "monthly", "validate", "readme", "design", "index-check"];
    if (command === "run" && !allowed.includes(job)) throw new CliError("BAD_ARGS", "不支持的 Job: " + job);
    const result = await runtime.service.runJob({
      projectPath: resolveProjectPath(project, runtime.cwd, runtime.settings),
      job: job as JobName,
      trigger: "cli",
      ...(option(parsed.options, "date") ? { date: option(parsed.options, "date") } : {}),
      ...(option(parsed.options, "only") ? { only: option(parsed.options, "only") } : {}),
      ...(optionEnabled(parsed.options, "force") ? { force: true } : {}),
    }, (progress) => {
      const pct = progress.pct === null ? "" : " " + progress.pct + "%";
      runtime.io.err(progress.message + pct);
    });
    if (result.exitCode !== EXIT.OK) return failure(asExitCode(result.exitCode), "JOB_FAILED", result.summary + (result.errors?.length ? "\n" + result.errors.join("\n") : ""), result);
    return success(result, result.summary);
  }

  if (command === "validate") {
    const id = projectId(requiredArg(rest, 0, "validate <p> [--repair] [--file <path>]"));
    const file = option(parsed.options, "file");
    let report = await runtime.service.files.validate(id, file);
    const repaired: string[] = [];
    if (optionEnabled(parsed.options, "repair")) {
      for (const check of report.files) {
        if (check.status === "ok" || !check.repair) continue;
        const fixed = await runtime.service.files.repair(id, check.path, check.repair as RepairAction);
        repaired.push(fixed.path);
      }
      report = await runtime.service.files.validate(id, file);
    }
    const hasErrors = report.summary.error > 0 || report.summary.missing > 0 || report.summary.conflict_copy > 0;
    const data = { report, repaired };
    return hasErrors
      ? failure(EXIT.VALIDATION_FAILED, "VALIDATION_FAILED", "项目校验发现错误。", data)
      : success(data, optionEnabled(parsed.options, "repair") ? "校验完成，已执行可用修复。" : "项目校验通过。");
  }

  if (command === "query") {
    const project = requiredArg(rest, 0, "query <p> <target>");
    const target = requiredArg(rest, 1, "query <p> <target>");
    return success(await query(runtime, projectId(project), target, parsed.options, rest.slice(2)));
  }

  if (command === "ledger") {
    const operation = requiredArg(rest, 0, "ledger upsert|delete <p> <ledger> …");
    const project = requiredArg(rest, 1, "ledger " + operation + " <p> <ledger> …");
    const ledgerValue = requiredArg(rest, 2, "ledger " + operation + " <p> <ledger> …");
    if (!(WRITABLE_LEDGERS as readonly string[]).includes(ledgerValue)) throw new CliError("BAD_ARGS", "不支持的台账: " + ledgerValue);
    const ledger = ledgerValue as LedgerName;
    const projectPath = resolveProjectPath(project, runtime.cwd, runtime.settings);
    if (operation === "upsert") {
      const rowsPath = option(parsed.options, "rows");
      if (!rowsPath) throw new CliError("BAD_ARGS", "ledger upsert 必须提供 --rows <file|->。");
      const result = await upsertLedger(projectPath, ledger, await readRows(runtime, ledger, rowsPath));
      return success(result, "台账已更新: " + result.added + " 新增，" + result.updated + " 更新。");
    }
    if (operation === "delete") {
      const keys = deleteKeys(ledger, rest.slice(3));
      if (!keys.length) throw new CliError("BAD_ARGS", "ledger delete 至少需要一个主键。");
      const result = await deleteLedger(projectPath, ledger, keys);
      return success(result, "台账已删除 " + result.deleted + " 条记录。");
    }
    throw new CliError("BAD_ARGS", "ledger 只支持 upsert 或 delete。");
  }

  if (command === "edm") {
    const operation = requiredArg(rest, 0, "edm set-image <p> --sku <sku> --url <url> [--only-child] | export-index <p> --output <path> | render <p> <campaignDir>");
    if (operation === "set-image") {
      const project = projectId(requiredArg(rest, 1, "edm set-image <p> --sku <sku> --url <url> [--only-child]"));
      const sku = option(parsed.options, "sku")?.trim();
      const rawUrl = option(parsed.options, "url");
      if (rest.length !== 2 || !sku || !rawUrl || parsed.options.get("sku")?.length !== 1 || parsed.options.get("url")?.length !== 1) {
        throw new CliError("BAD_ARGS", "用法: siteindex edm set-image <p> --sku <sku> --url <url> [--only-child]");
      }
      const onlyChild = booleanOption(parsed.options, "only-child");
      const url = manualImageUrl(rawUrl);
      const images = await runtime.service.edm.listImages(project, { page: 1, pageSize: 0 });
      const previousBySku = new Map(images.rows.map((row) => [row.sku, row.manual_image_url]));
      const parents = await runtime.service.products.list(project, { page: 1, pageSize: 0, filters: { parent_only: true } });
      const groups = parents.rows.filter((row) => row.row_kind === "parent" && (row.product_id === sku || row.skus.includes(sku)));
      if (groups.length > 1) throw new CliError("BAD_ARGS", "SKU 命中多个父子分组，请先确认目标。");
      if (onlyChild && groups[0]?.product_id === sku) throw new CliError("BAD_ARGS", "--only-child 需要指定子 SKU。");
      let targets = [sku];
      if (!onlyChild && groups.length === 1) targets = groups[0]!.skus.filter((child) => child !== groups[0]!.product_id);
      if (!targets.length || targets.some((target) => !previousBySku.has(target))) {
        throw new CliError("BAD_ARGS", "找不到指定的有效 SKU 或其子 SKU，请先核对项目商品目录。");
      }
      const previous = targets.map((target) => ({ sku: target, manual_image_url: previousBySku.get(target) ?? null }));
      const writtenSkus: string[] = [];
      const unchangedSkus: string[] = [];
      for (const target of targets) {
        if (previousBySku.get(target) === url) { unchangedSkus.push(target); continue; }
        await runtime.service.edm.setManualImage(project, target, url);
        writtenSkus.push(target);
      }
      const replaced = previous.filter((row) => row.manual_image_url !== null && row.manual_image_url !== url);
      return success({ requested_sku: sku, target_skus: targets, written_skus: writtenSkus, unchanged_skus: unchangedSkus, previous, replaced },
        `手动首图已处理 ${targets.length} 个 SKU，写入 ${writtenSkus.length} 个。`);
    }
    if (operation === "export-index") {
      const project = projectId(requiredArg(rest, 1, "edm export-index <p> --output <path>"));
      const output = option(parsed.options, "output");
      if (!output) throw new CliError("BAD_ARGS", "edm export-index 必须提供 --output <path>。");
      const rendered = await runtime.service.edm.renderIndex(project);
      const outputPath = path.resolve(runtime.cwd, output);
      const status = await writeEdmIndexNoClobber(outputPath, rendered.content);
      return success({ status, output: outputPath, sku_count: rendered.sku_count, missing_image_count: rendered.missing_image_count },
        status === "created" ? "EDM SKU 清单已创建。" : "EDM SKU 清单内容未变化。");
    }
    if (operation !== "render") throw new CliError("BAD_ARGS", "用法: siteindex edm set-image <p> --sku <sku> --url <url> [--only-child] | export-index <p> --output <path> | render <p> <campaignDir> [--allow-oos]");
    const project = requiredArg(rest, 1, "edm render <p> <campaignDir>");
    const campaignDir = requiredArg(rest, 2, "edm render <p> <campaignDir>");
    const result = await renderEdm(resolveProjectPath(project, runtime.cwd, runtime.settings), campaignDir, { allowOos: optionEnabled(parsed.options, "allow-oos") });
    const warnings = result.warnings.length ? "\n" + result.warnings.join("\n") : "";
    return success(result, "EDM 已渲染，包含 " + result.included + " 个产品。" + warnings);
  }

  if (command === "categories") {
    const operation = requiredArg(rest, 0, "categories preview|apply <p>");
    const id = projectId(requiredArg(rest, 1, "categories " + operation + " <p>"));
    const config = await runtime.service.categories.get(id);
    if (operation === "preview") return success(await runtime.service.categories.preview(id, config));
    if (operation === "apply") return success(await runtime.service.categories.save(id, config), "分类已重新计算。");
    throw new CliError("BAD_ARGS", "categories 只支持 preview 或 apply。");
  }

  if (command === "schedule") {
    const operation = requiredArg(rest, 0, "schedule install|remove|list <p>");
    const id = projectId(requiredArg(rest, 1, "schedule " + operation + " <p>"));
    if (operation === "list") return success(await runtime.service.schedule.get(id));
    const current = await runtime.service.schedule.get(id);
    let config: ScheduleConfig = current.config;
    if (operation === "remove") {
      config = {
        ...current.config,
        daily: { ...current.config.daily, enabled: false },
        validate: { ...current.config.validate, enabled: false },
        weekly: { ...current.config.weekly, enabled: false },
        readme: { ...current.config.readme, enabled: false },
        monthly: { ...current.config.monthly, enabled: false },
      };
    } else if (operation !== "install") throw new CliError("BAD_ARGS", "schedule 只支持 install、remove 或 list。");
    const saved = await runtime.service.schedule.save(id, config);
    const guidance = "请打开 SiteIndex 软件后自动注册到系统计划任务。";
    return success({ ...saved, guidance }, operation === "install" ? "计划配置已保存。" + guidance : "计划已停用。请打开 SiteIndex 软件后自动移除系统计划任务。");
  }

  if (command === "runner") {
    const operation = requiredArg(rest, 0, "runner show|claim <p>");
    const project = requiredArg(rest, 1, "runner " + operation + " <p>");
    const id = projectId(project);
    if (operation === "show") return success(await runtime.service.runner.get(id));
    if (operation === "claim") {
      const projectPath = resolveProjectPath(project, runtime.cwd, runtime.settings);
      await writeRunner(projectPath, { device_id: runtime.deviceId, device_name: runtime.deviceName, claimed_at: new Date().toISOString() });
      runtime.service.invalidate(projectPath);
      return success(await runtime.service.runner.get(id), "当前设备已认领为执行设备。");
    }
    throw new CliError("BAD_ARGS", "runner 只支持 show 或 claim。");
  }

  if (command === "skills") {
    const operation = requiredArg(rest, 0, "skills list|sync <p>|install <name> --platform <id>");
    const skills = await listSkills(runtime.skillsDir);
    if (operation === "list") return success(skills.map(({ info }) => info));
    if (operation === "sync") return success(await syncSkills(runtime, requiredArg(rest, 1, "skills sync <p>")), "项目 skills 已同步。");
    if (operation === "install") {
      const name = requiredArg(rest, 1, "skills install <name> --platform <id>");
      const platform = option(parsed.options, "platform");
      if (!platform) throw new CliError("BAD_ARGS", "skills install 必须提供 --platform <id>。");
      const skill = skills.find((item) => item.info.name === name);
      if (!skill) throw new CliError("PROJECT_NOT_FOUND", "找不到内置 skill: " + name, EXIT.SOURCE_FAILED);
      const target = path.join(skillTarget(platform, runtime), skill.info.name);
      await mkdir(path.dirname(target), { recursive: true });
      await cp(skill.path, target, { recursive: true, force: true });
      return success({ name: skill.info.name, platform, path: target }, "Skill 已安装到 " + target);
    }
    throw new CliError("BAD_ARGS", "skills 只支持 list、sync 或 install。");
  }

  if (command === "agent") {
    const operation = requiredArg(rest, 0, "agent log <p> --agent <名称> --task <说明> [--output <相对路径>...]");
    if (operation !== "log") throw new CliError("BAD_ARGS", "agent 目前只支持 log。");
    const project = requiredArg(rest, 1, "agent log <p> --agent <名称> --task <说明> [--output <相对路径>...]");
    const agentName = option(parsed.options, "agent")?.trim();
    const taskDesc = option(parsed.options, "task")?.trim();
    if (!agentName || !taskDesc) {
      throw new CliError("BAD_ARGS", "agent log 必须提供 --agent <名称> 与 --task <说明>。");
    }
    const outputs = repeatableStrings(parsed.options, "output");
    const projectPath = resolveProjectPath(project, runtime.cwd, runtime.settings);
    const entry = await appendAgentActivity(
      projectPath,
      { agent: agentName, task: taskDesc, outputs },
      { deviceId: runtime.deviceId, deviceName: runtime.deviceName },
    );
    return success(entry, `已记录 Agent 活动：${entry.agent} — ${entry.task}`);
  }

  if (command === "changes") {
    const project = requiredArg(rest, 0, "changes <p> [--since <runId>]");
    const sinceRunId = option(parsed.options, "since");
    const projectPath = resolveProjectPath(project, runtime.cwd, runtime.settings);
    const changes = await computeProjectChanges(projectPath, sinceRunId);
    const summary = `变更汇总：新增 SKU ${changes.new_skus.length}，移除 ${changes.removed_skus.length}，调价 ${changes.price_changes.length}，库存变化 ${changes.stock_changes.length}，新增 SEO 问题 ${changes.new_seo_issues.length}。`;
    return success(changes, summary);
  }

  if (command === "todo") {
    const operation = requiredArg(rest, 0, "todo list <p> [--status <状态>] | brief <p> --period daily|weekly --json | update <p> <dedupe_key> [--status <状态>] [--note <文字>|--clear-note] [--defer-until YYYY-MM-DD --defer-reason <原因>|--clear-deferral] | history <p> <dedupe_key>");
    const VALID_TODO_STATUSES = new Set(["open", "in_progress", "done", "ignored", "pending_review"]);
    if (operation === "brief") {
      const id = projectId(requiredArg(rest, 1, "todo brief <p> --period daily|weekly --json"));
      const periodValues = parsed.options.get("period") ?? [];
      const period = periodValues[0];
      if (periodValues.length !== 1 || (period !== "daily" && period !== "weekly")) {
        throw new CliError("BAD_ARGS", "todo brief 必须且只能指定 --period daily 或 --period weekly。");
      }
      const [todos, rules, overview] = await Promise.all([
        runtime.service.todos.list(id),
        runtime.service.todos.listRules
          ? runtime.service.todos.listRules(id).catch(() => undefined)
          : Promise.resolve(undefined),
        runtime.service.overview.get(id).catch(() => null),
      ]);
      return success(buildTodoBrief({ period, todos, rules, overview }));
    }
    if (operation === "list") {
      const id = projectId(requiredArg(rest, 1, "todo list <p> [--status <状态>]"));
      const status = option(parsed.options, "status")?.trim();
      if (status && !VALID_TODO_STATUSES.has(status)) {
        throw new CliError("BAD_ARGS", "不支持的待办状态: " + status);
      }
      const result = await runtime.service.todos.list(id);
      const items = status ? result.items.filter((item) => item.state.status === status) : result.items;
      return success({ ...result, items }, `共 ${items.length} 条待办。`);
    }
    if (operation === "update") {
      const id = projectId(requiredArg(rest, 1, "todo update <p> <dedupe_key> [--status <状态>] [--note <文字>|--clear-note] [--defer-until YYYY-MM-DD --defer-reason <原因>|--clear-deferral]"));
      const dedupeKey = requiredArg(rest, 2, "todo update <p> <dedupe_key> [--status <状态>] [--note <文字>|--clear-note] [--defer-until YYYY-MM-DD --defer-reason <原因>|--clear-deferral]");
      const status = option(parsed.options, "status")?.trim();
      const note = option(parsed.options, "note");
      const clearNote = booleanOption(parsed.options, "clear-note");
      const deferUntilValues = parsed.options.get("defer-until") ?? [];
      const deferReasonValues = parsed.options.get("defer-reason") ?? [];
      if (deferUntilValues.length > 1 || deferReasonValues.length > 1) {
        throw new CliError("BAD_ARGS", "--defer-until 与 --defer-reason 各只能指定一次。");
      }
      const deferUntil = option(parsed.options, "defer-until");
      const deferReason = option(parsed.options, "defer-reason")?.trim();
      const setDeferral = deferUntil !== undefined && deferReason !== undefined;
      const clearDeferral = booleanOption(parsed.options, "clear-deferral");
      if (note !== undefined && clearNote) {
        throw new CliError("BAD_ARGS", "--note 与 --clear-note 不能同时使用。");
      }
      if (status !== undefined && !VALID_TODO_STATUSES.has(status)) {
        throw new CliError("BAD_ARGS", "不支持的待办状态: " + status);
      }
      if (clearDeferral && (deferUntil !== undefined || deferReason !== undefined)) {
        throw new CliError("BAD_ARGS", "--clear-deferral 不能与 --defer-until 或 --defer-reason 同时使用。");
      }
      if ((deferUntil === undefined) !== (deferReason === undefined)) {
        throw new CliError("BAD_ARGS", "设置暂缓时必须同时提供 --defer-until 与 --defer-reason。");
      }
      if (deferUntil !== undefined && (!validCalendarDate(deferUntil) || !deferReason)) {
        throw new CliError("BAD_ARGS", "--defer-until 必须是有效的 YYYY-MM-DD，--defer-reason 不能为空。");
      }
      const hasManualUpdate = status !== undefined || note !== undefined || clearNote;
      if ((clearDeferral || deferUntil !== undefined) && hasManualUpdate) {
        throw new CliError("BAD_ARGS", "暂缓操作请单独执行；不能与状态或备注更新合并。");
      }
      if (status === undefined && note === undefined && !clearNote && !clearDeferral && deferUntil === undefined) {
        throw new CliError("BAD_ARGS", "todo update 至少需要提供状态、备注或一个暂缓操作。");
      }
      const nextNote: string | null | undefined = clearNote ? null : note;
      const payload = setDeferral
        ? { dedupe_key: dedupeKey, deferred_until: deferUntil, defer_reason: deferReason }
        : clearDeferral
          ? { dedupe_key: dedupeKey, deferred_until: null }
          : status !== undefined
            ? {
                dedupe_key: dedupeKey,
                status: status as "open" | "in_progress" | "done" | "ignored" | "pending_review",
                ...(nextNote !== undefined ? { note: nextNote } : {}),
              }
            : { dedupe_key: dedupeKey, note: nextNote ?? null };
      const updated = await runtime.service.todos.update(id, payload);
      return success(updated, `待办已更新：${updated.dedupe_key}（${updated.status}）。`);
    }
    if (operation === "history") {
      const id = projectId(requiredArg(rest, 1, "todo history <p> <dedupe_key>"));
      const dedupeKey = requiredArg(rest, 2, "todo history <p> <dedupe_key>");
      const history = await runtime.service.todos.history(id, dedupeKey);
      return success(history, `共 ${history.length} 条变更历史。`);
    }
    throw new CliError("BAD_ARGS", "todo 只支持 list、update 或 history。");
  }

  throw new CliError("BAD_ARGS", "未知命令: " + command);
}

function asExitCode(value: number): ExitCode {
  return Object.values(EXIT).some((code) => code === value) ? value as ExitCode : EXIT.SOURCE_FAILED;
}

async function executeMcp(parsed: ParsedArgs, io: CliIO): Promise<number> {
  if (parsed.json) throw new CliError("BAD_ARGS", "MCP 使用 stdout 传输协议，不能与 --json 同时使用。");
  if (parsed.positionals.length !== 1) throw new CliError("BAD_ARGS", "用法: siteindex mcp --project <路径>");
  const unexpected = [...parsed.options.keys()].find((key) => key !== "project");
  if (unexpected) throw new CliError("BAD_ARGS", `mcp 不支持 --${unexpected}。`);
  const projectValues = parsed.options.get("project") ?? [];
  if (projectValues.length !== 1 || typeof projectValues[0] !== "string" || !projectValues[0].trim()) {
    throw new CliError("BAD_ARGS", "MCP 必须且只能提供 --project <路径>。");
  }
  const cwd = path.resolve(io.cwd ?? process.cwd());
  const projectPath = path.resolve(cwd, projectValues[0]);
  await resolveProjectLayout(projectPath);
  const runtime = await createRuntime(io, undefined, projectPath);
  const { serveReadOnlyMcp } = await import("./mcp");
  serveReadOnlyMcp(runtime.service, projectId("mcp-selected-project"));
  return EXIT.OK;
}

export async function main(argv: string[], io: CliIO): Promise<number> {
  const rawMcpInvocation = argv[0] === "mcp" || argv[0] === "--json" && argv[1] === "mcp";
  let json = rawMcpInvocation ? false : argv.includes("--json");
  try {
    const parsed = parseArgs(argv);
    const isMcp = parsed.positionals[0] === "mcp";
    json = isMcp ? false : parsed.json;
    if (parsed.help || !parsed.positionals.length) {
      const help = outputHelp();
      emitOutcome(io, json, success(help, help));
      return EXIT.OK;
    }
    if (isMcp) return await executeMcp(parsed, io);
    const runtime = await createRuntime(io, option(parsed.options, "browser"));
    const outcome = await execute(runtime, parsed);
    emitOutcome(io, json, outcome);
    return outcome.exitCode;
  } catch (error) {
    const outcome: Outcome = failure(errorExitCode(error), errorCode(error), errorMessage(error));
    emitOutcome(io, json, outcome);
    return outcome.exitCode;
  }
}

function runtimeIO(): CliIO {
  return {
    out: (text) => { process.stdout.write(text + "\n"); },
    err: (text) => { process.stderr.write(text + "\n"); },
  };
}

const scriptPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (scriptPath && realpathSync(scriptPath) === realpathSync(fileURLToPath(import.meta.url))) {
  void main(process.argv.slice(2), runtimeIO()).then((exitCode) => { process.exitCode = exitCode; }).catch((error: unknown) => {
    process.stderr.write(errorMessage(error) + "\n");
    process.exitCode = EXIT.SOURCE_FAILED;
  });
}
