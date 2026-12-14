import { readFile } from "node:fs/promises";
import path from "node:path";
import Ajv2020, { type AnySchema } from "ajv/dist/2020.js";
import { CSV_HEADERS, LEDGER_PATHS, pathsFor, type PathKey, type SiteIndexError } from "@siteindex/shared";
import { parseCsv, writeCsv } from "./io/csv";
import { readJsonl, type JsonRecord, writeJsonl } from "./io/jsonl";
import { resolveProjectLayout } from "./io/project-layout";
import { assertProjectStorageLocal } from "./io/project-storage";
import { readSchemaFile } from "./io/schema-file";

export type LedgerName = keyof typeof LEDGER_PATHS;
export type LedgerKey = string | readonly string[];

export interface LedgerMutationResult {
  added: number;
  updated: number;
  deleted: number;
  total: number;
}

export interface LedgerMutationOptions {
  /** Test and deterministic callers may supply a clock; otherwise the site timezone is used. */
  now?: Date;
}

interface LedgerSchema {
  properties?: Record<string, unknown>;
  "x-primary-key"?: string[];
}

interface LedgerSpec {
  schema: string;
  format: "csv" | "jsonl";
  headers?: readonly string[];
  acceptedHeaders?: readonly (readonly string[])[];
}

const LEGACY_SKU_MEDIA_HEADERS = ["sku", "image_role", "image_url", "alt_text", "source", "updated_at"] as const;

const LEDGER_SPECS: Record<LedgerName, LedgerSpec> = {
  keywords: { schema: "keyword", format: "jsonl" },
  sku_media: {
    schema: "sku_media",
    format: "csv",
    headers: CSV_HEADERS.skuMediaV3,
    acceptedHeaders: [LEGACY_SKU_MEDIA_HEADERS, CSV_HEADERS.skuMedia, CSV_HEADERS.skuMediaV2, CSV_HEADERS.skuMediaV3],
  },
  // 早期模板只有六列；这些字段均保留在后续表头中，可安全升级到 V2。
  sku_tags: {
    schema: "sku_tags",
    format: "csv",
    headers: CSV_HEADERS.skuTagsV2,
    acceptedHeaders: [
      ["sku", "tags", "priority", "exclude_edm", "note", "updated_at"],
      CSV_HEADERS.skuTags,
      CSV_HEADERS.skuTagsV2,
    ],
  },
  edm_campaigns: { schema: "edm_campaign", format: "jsonl" },
  outreach: { schema: "outreach_contact", format: "jsonl" },
};

const LEDGER_PATH_KEYS = {
  keywords: "keywords",
  sku_media: "skuMedia",
  sku_tags: "skuTags",
  edm_campaigns: "edmCampaigns",
  outreach: "outreach",
} as const satisfies Record<LedgerName, PathKey>;

const schemaCache = new Map<string, Promise<LedgerSchema>>();

async function readLedgerSchema(name: string): Promise<LedgerSchema> {
  let schema = schemaCache.get(name);
  if (!schema) {
    schema = readSchemaFile(name, import.meta.url, "../../../schemas")
      .then((text) => JSON.parse(text) as LedgerSchema);
    schemaCache.set(name, schema);
  }
  return schema;
}

function configError(message: string): Error & SiteIndexError {
  return Object.assign(new Error(message), { code: "CONFIG_INVALID" as const });
}

function keyValue(value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (typeof value === "boolean") return value ? "True" : "False";
  return String(value);
}

function rowKey(row: JsonRecord, primaryKey: readonly string[]): string {
  return JSON.stringify(primaryKey.map((field) => keyValue(row[field])));
}

function normalizeRow(ledger: LedgerName, input: JsonRecord, fields: readonly string[], today: string): JsonRecord {
  const row = { ...input };
  if (ledger === "keywords" && row.keyword) {
    row.keyword = typeof row.keyword === "string" ? row.keyword.trim().toLowerCase() : row.keyword;
  }
  if (ledger === "outreach" && row.domain) {
    row.domain = typeof row.domain === "string"
      ? row.domain.trim().toLowerCase().replace(/^www\./, "")
      : row.domain;
  }
  if (fields.includes("updated_at") && !Object.hasOwn(row, "updated_at")) row.updated_at = today;
  if (ledger === "outreach" && !Object.hasOwn(row, "added_at")) row.added_at = today;
  return row;
}

async function todayForProject(sitePath: string, now: Date): Promise<string> {
  let timezone: string | undefined;
  let configText: string;
  try {
    configText = await readFile(sitePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw Object.assign(new Error("项目配置不存在。"), { code: "PROJECT_NOT_FOUND" as const });
    }
    throw Object.assign(new Error("无法读取项目配置。"), { code: "PROJECT_UNREADABLE" as const });
  }
  try {
    const config = JSON.parse(configText) as { timezone?: unknown };
    if (typeof config.timezone === "string") timezone = config.timezone;
  } catch {
    throw configError("项目 site.json 格式无效。");
  }

  if (timezone) {
    try {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
      }).formatToParts(now);
      const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
      return `${values.year}-${values.month}-${values.day}`;
    } catch {
      // Python reference falls back to the local date when the configured timezone is invalid.
    }
  }
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

async function mutateLedger(
  projectPath: string,
  ledger: LedgerName,
  rows: readonly JsonRecord[],
  deleteKeys: readonly LedgerKey[],
  options: LedgerMutationOptions,
): Promise<LedgerMutationResult> {
  await assertProjectStorageLocal(projectPath);
  const spec = LEDGER_SPECS[ledger];
  if (!spec) throw configError(`不支持的台账: ${String(ledger)}`);
  const schema = await readLedgerSchema(spec.schema);
  const fields = Object.keys(schema.properties ?? {});
  const primaryKey = schema["x-primary-key"] ?? [];
  if (!primaryKey.length) throw configError(`台账 ${ledger} 缺少主键定义。`);

  const paths = pathsFor(await resolveProjectLayout(projectPath));
  const filePath = path.join(projectPath, paths[LEDGER_PATH_KEYS[ledger]]);
  let current: JsonRecord[];
  if (spec.format === "csv") {
    let source: string | null;
    try { source = await readFile(filePath, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") source = null;
      else throw error;
    }
    if (source === null) current = [];
    else {
      const header = source.replace(/^\uFEFF/u, "").split(/\r?\n/u, 1)[0] ?? "";
      if (spec.acceptedHeaders && !spec.acceptedHeaders.some((candidate) => candidate.join(",") === header)) {
        throw configError(`台账 ${ledger} 的 CSV 表头无法识别，未修改原文件。`);
      }
      current = parseCsv(source, filePath) as JsonRecord[];
    }
  } else current = await readJsonl(filePath);
  const indexed = new Map<string, JsonRecord>();
  for (const row of current) indexed.set(rowKey(row, primaryKey), row);

  let deleted = 0;
  for (const rawKey of deleteKeys) {
    const parts = typeof rawKey === "string" ? rawKey.split("|") : [...rawKey];
    if (parts.length !== primaryKey.length) {
      throw configError(`台账 ${ledger} 的删除键需要 ${primaryKey.length} 个字段 (${primaryKey.join("+")})。`);
    }
    const key = JSON.stringify(parts);
    if (indexed.delete(key)) deleted += 1;
  }

  const today = await todayForProject(path.join(projectPath, paths.site), options.now ?? new Date());
  let added = 0;
  let updated = 0;
  for (const input of rows) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw configError(`台账 ${ledger} 的每行都必须是 JSON 对象。`);
    }
    const row = normalizeRow(ledger, input, fields, today);
    if (primaryKey.some((field) => row[field] === null || row[field] === undefined || row[field] === "")) {
      throw configError(`台账 ${ledger} 缺少主键 ${primaryKey.join("+")}。`);
    }
    if (spec.format === "csv") {
      for (const [field, value] of Object.entries(row)) if (Array.isArray(value)) row[field] = value.join(";");
    }

    const key = rowKey(row, primaryKey);
    const existing = indexed.get(key);
    if (existing) {
      Object.assign(existing, row);
      updated += 1;
    } else {
      indexed.set(key, row);
      added += 1;
    }
  }

  const output = [...indexed.values()];
  if (ledger === "keywords") {
    // Validate the merged rows so partial updates remain valid and a bad batch never reaches disk.
    const validate = new Ajv2020({ allErrors: true, strict: false }).compile(schema as AnySchema);
    for (const [index, row] of output.entries()) {
      if (!validate(row)) {
        const details = (validate.errors ?? []).map((error) => `${error.instancePath || "/"} ${error.message}`).join("; ");
        throw configError(`关键词台账第 ${index + 1} 行不符合 keyword.schema.json：${details}`);
      }
    }
  }
  if (spec.format === "csv") {
    await writeCsv(filePath, output, spec.headers ?? [], primaryKey);
  } else {
    await writeJsonl(filePath, output, spec.schema);
  }
  return { added, updated, deleted, total: output.length };
}

/** 插入或部分更新台账记录，并按 schema 主键排序写回。 */
export function upsertLedger(
  projectPath: string,
  ledger: LedgerName,
  rows: readonly JsonRecord[],
  options: LedgerMutationOptions = {},
): Promise<LedgerMutationResult> {
  return mutateLedger(projectPath, ledger, rows, [], options);
}

/** 按 schema 主键删除台账记录；复合主键可用字段数组或以 | 连接的字符串。 */
export function deleteLedger(
  projectPath: string,
  ledger: LedgerName,
  keys: readonly LedgerKey[],
  options: LedgerMutationOptions = {},
): Promise<LedgerMutationResult> {
  return mutateLedger(projectPath, ledger, [], keys, options);
}
