import { lstat, readFile, unlink } from "node:fs/promises";
import path from "node:path";
import {
  pathsFor,
  type ErpConfirmedMapping,
  type ErpConfirmedMappingBatch,
  type ErpMappingConfirmationResult,
  type ErpRow,
  type ErpScope,
  type ErpSnapshot,
  type SiteIndexError,
} from "@siteindex/shared";
import { atomicWrite } from "../io/atomic-write";
import { compareKeys } from "../io/compare";
import { readJsonl } from "../io/jsonl";
import { assertProjectStorageLocal } from "../io/project-storage";
import { resolveProjectLayout } from "../io/project-layout";

export interface SaveErpSnapshotInput {
  scope: ErpScope;
  from: string;
  to: string;
  synced_at: string;
  links: Record<string, unknown>[];
  sales: Record<string, unknown>[];
  stock: Record<string, unknown>[];
  confirmationBatch?: ErpConfirmedMappingBatch;
}

interface StoredErpConfirmation extends ErpConfirmedMapping {
  scope: ErpScope;
}

interface ErpConfirmationFile {
  version: 1;
  mappings: StoredErpConfirmation[];
}

function erpError(code: SiteIndexError["code"], message: string, detail?: string): Error & SiteIndexError {
  return Object.assign(new Error(message), { code, ...(detail ? { detail } : {}) });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isScope(value: unknown): value is ErpScope {
  return isRecord(value) && isText(value.brand) && isText(value.shop) && isText(value.country);
}

function sameScope(left: ErpScope, right: ErpScope): boolean {
  return left.brand === right.brand && left.shop === right.shop && left.country === right.country;
}

function scopeKey(scope: ErpScope): string {
  return JSON.stringify([scope.brand, scope.shop, scope.country]);
}

function confirmationKey(scope: ErpScope, websiteSku: string): string {
  return JSON.stringify([scope.brand, scope.shop, scope.country, websiteSku]);
}

function isMappingConfirmationResult(value: unknown): value is ErpMappingConfirmationResult {
  if (!isRecord(value)) return false;
  if (value.status === "confirmed") return true;
  return value.status === "needs_review"
    && (value.reason === "not_unmatched" || value.reason === "source_conflict" || value.reason === "source_unverifiable");
}

function isErpRow(value: unknown): value is ErpRow {
  if (!isRecord(value) || !isText(value.sku)) return false;
  if (value.erp_sku !== null && !isText(value.erp_sku)) return false;
  if (value.sales_30d !== null && (typeof value.sales_30d !== "number" || !Number.isFinite(value.sales_30d))) return false;
  if (value.stock_status !== null && typeof value.stock_status !== "string") return false;
  if (value.mapping_confirmation !== undefined && !isMappingConfirmationResult(value.mapping_confirmation)) return false;
  return value.match === "matched" || value.match === "unmatched" || value.match === "ambiguous" || value.match === "shared";
}

function isStoredErpConfirmation(value: unknown): value is StoredErpConfirmation {
  return isRecord(value) && isScope(value.scope) && isText(value.website_sku) && isText(value.erp_sku);
}

async function readErpConfirmations(filePath: string): Promise<{ file: ErpConfirmationFile; source: string | null }> {
  let source: string;
  try {
    source = await readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { file: { version: 1, mappings: [] }, source: null };
    throw erpError("PROJECT_UNREADABLE", "无法读取 ERP SKU 对应确认。", filePath);
  }
  let value: unknown;
  try { value = JSON.parse(source); }
  catch { throw erpError("CONFIG_INVALID", "ERP SKU 对应确认 JSON 格式无效，未更新快照。", filePath); }
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.mappings) || !value.mappings.every(isStoredErpConfirmation)) {
    throw erpError("CONFIG_INVALID", "ERP SKU 对应确认文件格式无效，未更新快照。", filePath);
  }
  const keys = new Set<string>();
  for (const mapping of value.mappings) {
    const key = confirmationKey(mapping.scope, mapping.website_sku);
    if (keys.has(key)) throw erpError("CONFIG_INVALID", "ERP SKU 对应确认文件包含重复的网站 SKU，未更新快照。", filePath);
    keys.add(key);
  }
  return { file: { version: 1, mappings: value.mappings }, source };
}

function sortedConfirmations(mappings: StoredErpConfirmation[]): StoredErpConfirmation[] {
  return [...mappings].sort((left, right) =>
    compareKeys(scopeKey(left.scope), scopeKey(right.scope)) || compareKeys(left.website_sku, right.website_sku));
}

function isErpSnapshot(value: unknown): value is ErpSnapshot {
  return isRecord(value)
    && isScope(value.scope)
    && isText(value.synced_at)
    && Number.isFinite(Date.parse(value.synced_at))
    && isText(value.from)
    && isText(value.to)
    && Array.isArray(value.rows)
    && value.rows.every(isErpRow);
}

function tableRows(rows: unknown, name: string): Record<string, unknown>[] {
  if (!Array.isArray(rows) || !rows.every(isRecord)) {
    throw erpError("CONFIG_INVALID", `ERP ${name} 表格式无效，未更新本地快照。`);
  }
  return rows;
}

function requiredCell(row: Record<string, unknown>, column: string, table: string, index: number): string {
  const value = row[column];
  if (!isText(value)) {
    throw erpError("CONFIG_INVALID", `ERP ${table} 表第 ${index + 1} 行缺少有效的「${column}」字段，未更新本地快照。`);
  }
  return value.trim();
}

function optionalLinkCell(row: Record<string, unknown>, column: string, index: number): string | null {
  if (!Object.hasOwn(row, column)) {
    throw erpError("CONFIG_INVALID", `ERP links 表缺少「${column}」列，未更新本地快照。`);
  }
  const value = row[column];
  if (value === null || value === undefined || (typeof value === "string" && !value.trim())) return null;
  if (!isText(value)) {
    throw erpError("CONFIG_INVALID", `ERP links 表第 ${index + 1} 行的「${column}」格式无效，未更新本地快照。`);
  }
  return value.trim();
}

function salesValue(value: unknown, index: number): number | null {
  if (value === null || value === undefined || (typeof value === "string" && !value.trim())) return null;
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value.trim()) : Number.NaN;
  if (!Number.isFinite(parsed)) {
    throw erpError("CONFIG_INVALID", `ERP 销量表第 ${index + 1} 行的「销量(合计)」不是有效数字，未更新本地快照。`);
  }
  return parsed;
}

function recordUnique<T>(map: Map<string, T>, key: string, value: T, label: string): void {
  if (!map.has(key)) {
    map.set(key, value);
    return;
  }
  if (map.get(key) !== value) throw erpError("CONFIG_INVALID", `${label}存在重复且内容冲突的 ERP SKU，未更新本地快照。`);
}

function validateInput(input: SaveErpSnapshotInput): ErpConfirmedMapping[] | undefined {
  if (!isScope(input.scope) || !isText(input.from) || !isText(input.to)
    || !isText(input.synced_at) || !Number.isFinite(Date.parse(input.synced_at))) {
    throw erpError("CONFIG_INVALID", "ERP 快照范围或时间字段无效，未更新本地快照。");
  }
  const batch: unknown = input.confirmationBatch;
  if (batch === undefined) return undefined;
  if (!isRecord(batch) || !isScope(batch.scope) || !Array.isArray(batch.mappings) || !batch.mappings.every(isRecord)) {
    throw erpError("CONFIG_INVALID", "ERP SKU 对应确认批次格式无效，未更新本地数据。");
  }
  if (!sameScope(batch.scope, input.scope)) {
    throw erpError("CONFIG_INVALID", "ERP SKU 对应确认范围与本次同步范围不一致，未更新本地数据。");
  }
  const mappings: ErpConfirmedMapping[] = [];
  for (const mapping of batch.mappings) {
    if (!isText(mapping.website_sku) || !isText(mapping.erp_sku)) {
      throw erpError("CONFIG_INVALID", "ERP SKU 对应确认缺少有效的网站 SKU 或 ERP SKU，未更新本地数据。");
    }
    mappings.push({ website_sku: mapping.website_sku.trim(), erp_sku: mapping.erp_sku.trim() });
  }
  return mappings;
}

/** Reads only the normalized snapshot for this project's detected layout. */
export async function readErpSnapshot(projectPath: string): Promise<ErpSnapshot | null> {
  const project = path.resolve(projectPath);
  const layout = await resolveProjectLayout(project);
  const relative = pathsFor(layout).erpSnapshot;
  const info = await lstat(project);
  if (!info.isDirectory() || info.isSymbolicLink()) throw erpError("PROJECT_UNREADABLE", "项目路径不是本机普通目录，无法读取 ERP 快照。", project);
  let source: string;
  try {
    source = await readFile(path.join(project, relative), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw erpError("PROJECT_UNREADABLE", "无法读取 ERP 快照。", relative);
  }
  let value: unknown;
  try { value = JSON.parse(source); }
  catch { throw erpError("CONFIG_INVALID", "ERP 快照 JSON 格式无效，未返回可能不完整的数据。", relative); }
  if (!isErpSnapshot(value)) throw erpError("CONFIG_INVALID", "ERP 快照格式无效，未返回可能不完整的数据。", relative);
  return value;
}

/** Maps the three validated source tables to active website SKUs and atomically replaces one snapshot. */
export async function saveErpSnapshot(projectPath: string, input: SaveErpSnapshotInput): Promise<ErpSnapshot> {
  const project = path.resolve(projectPath);
  const requestedMappings = validateInput(input);
  await assertProjectStorageLocal(project);
  const layout = await resolveProjectLayout(project);
  const paths = pathsFor(layout);
  const rootInfo = await lstat(project);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
    throw erpError("PROJECT_UNREADABLE", "项目路径不是本机普通目录，未写入 ERP 快照。", project);
  }

  const websiteSkuSet = new Set<string>();
  for (const row of await readJsonl(path.join(project, paths.skus))) {
    if (row.status === "active" && isText(row.sku)) websiteSkuSet.add(row.sku);
  }
  const websiteSkus = [...websiteSkuSet].sort(compareKeys);
  const linksByWebsiteSku = new Map<string, Set<string>>();
  const websiteSkusByErpSku = new Map<string, Set<string>>();
  const knownErpSkus = new Set<string>();

  for (const [index, row] of tableRows(input.links, "links").entries()) {
    const websiteSku = optionalLinkCell(row, "渠道子SKU", index);
    const erpSku = optionalLinkCell(row, "乐薇子SKU", index);
    if (erpSku) knownErpSkus.add(erpSku);
    if (!websiteSku || !erpSku) continue;
    if (!websiteSkuSet.has(websiteSku)) continue;
    const candidates = linksByWebsiteSku.get(websiteSku) ?? new Set<string>();
    candidates.add(erpSku);
    linksByWebsiteSku.set(websiteSku, candidates);
    const linkedWebsiteSkus = websiteSkusByErpSku.get(erpSku) ?? new Set<string>();
    linkedWebsiteSkus.add(websiteSku);
    websiteSkusByErpSku.set(erpSku, linkedWebsiteSkus);
  }

  const salesByErpSku = new Map<string, number | null>();
  for (const [index, row] of tableRows(input.sales, "sales").entries()) {
    const erpSku = requiredCell(row, "乐薇子SKU", "sales", index);
    knownErpSkus.add(erpSku);
    recordUnique(salesByErpSku, erpSku, salesValue(row["销量(合计)"], index), "ERP 销量表");
  }
  const stockByErpSku = new Map<string, string | null>();
  for (const [index, row] of tableRows(input.stock, "stock").entries()) {
    const erpSku = requiredCell(row, "乐薇子SKU", "stock", index);
    knownErpSkus.add(erpSku);
    const status = row["美国仓可售"];
    if (status !== null && status !== undefined && typeof status !== "string") {
      throw erpError("CONFIG_INVALID", `ERP 库存表第 ${index + 1} 行的「美国仓可售」不是文本，未更新本地快照。`);
    }
    recordUnique(stockByErpSku, erpSku, typeof status === "string" && status.trim() ? status : null, "ERP 库存表");
  }

  const confirmationPath = path.join(project, paths.erpConfirmations);
  const { file: confirmationFile, source: previousConfirmationSource } = await readErpConfirmations(confirmationPath);
  const savedByWebsiteSku = new Map(confirmationFile.mappings
    .filter((mapping) => sameScope(mapping.scope, input.scope))
    .map((mapping) => [mapping.website_sku, mapping.erp_sku] as const));
  const requestedByWebsiteSku = new Map<string, Set<string>>();
  for (const mapping of requestedMappings ?? []) {
    if (!websiteSkuSet.has(mapping.website_sku)) {
      throw erpError("CONFIG_INVALID", `确认批次包含不在库的网站 SKU「${mapping.website_sku}」，未更新本地数据。`);
    }
    const values = requestedByWebsiteSku.get(mapping.website_sku) ?? new Set<string>();
    values.add(mapping.erp_sku);
    requestedByWebsiteSku.set(mapping.website_sku, values);
  }

  const nextConfirmations = new Map(confirmationFile.mappings
    .map((mapping) => [confirmationKey(mapping.scope, mapping.website_sku), mapping] as const));
  const resolutions = websiteSkus.map((sku) => {
    const candidates = [...(linksByWebsiteSku.get(sku) ?? [])].sort(compareKeys);
    const savedErpSku = savedByWebsiteSku.get(sku);
    const requested = requestedByWebsiteSku.get(sku);
    const requestedValues = requested ? [...requested].sort(compareKeys) : [];
    let erpSku: string | null = null;
    let match: ErpRow["match"] = "unmatched";
    let mappingConfirmation: ErpMappingConfirmationResult | undefined;

    if (candidates.length > 0) {
      if (candidates.length > 1) {
        match = "ambiguous";
        if (savedErpSku) {
          mappingConfirmation = { status: "needs_review", reason: "source_conflict" };
        } else if (requestedValues.length > 0) {
          mappingConfirmation = { status: "needs_review", reason: "not_unmatched" };
        }
      } else {
        erpSku = candidates[0]!;
        match = "matched";
        if (savedErpSku && savedErpSku !== erpSku) {
          mappingConfirmation = { status: "needs_review", reason: "source_conflict" };
        } else if (requestedValues.length > 0) {
          mappingConfirmation = { status: "needs_review", reason: "not_unmatched" };
        } else if (savedErpSku) {
          mappingConfirmation = { status: "confirmed" };
        }
      }
      return { sku, erpSku, match, mappingConfirmation };
    }

    if (requestedValues.length > 1) {
      mappingConfirmation = { status: "needs_review", reason: "source_conflict" };
      if (savedErpSku && knownErpSkus.has(savedErpSku)) erpSku = savedErpSku;
      return { sku, erpSku, match: erpSku ? "matched" as const : match, mappingConfirmation };
    }

    const candidateConfirmation = requestedValues[0] ?? savedErpSku;
    if (candidateConfirmation) {
      if (knownErpSkus.has(candidateConfirmation)) {
        erpSku = candidateConfirmation;
        match = "matched";
        if (requestedValues[0] === candidateConfirmation && savedErpSku !== candidateConfirmation) {
          nextConfirmations.set(confirmationKey(input.scope, sku), {
            scope: input.scope,
            website_sku: sku,
            erp_sku: candidateConfirmation,
          });
        }
        mappingConfirmation = { status: "confirmed" };
      } else {
        if (savedErpSku && knownErpSkus.has(savedErpSku)) {
          erpSku = savedErpSku;
          match = "matched";
        }
        mappingConfirmation = { status: "needs_review", reason: "source_unverifiable" };
      }
    }
    return { sku, erpSku, match, mappingConfirmation };
  });

  for (const resolution of resolutions) {
    if (!resolution.erpSku || linksByWebsiteSku.get(resolution.sku)?.size === 1) continue;
    const linkedWebsiteSkus = websiteSkusByErpSku.get(resolution.erpSku) ?? new Set<string>();
    linkedWebsiteSkus.add(resolution.sku);
    websiteSkusByErpSku.set(resolution.erpSku, linkedWebsiteSkus);
  }
  const rows: ErpRow[] = resolutions.map(({ sku, erpSku, match, mappingConfirmation }) => {
    if (!erpSku || match === "ambiguous") {
      return {
        sku,
        erp_sku: null,
        sales_30d: null,
        stock_status: null,
        match,
        ...(mappingConfirmation ? { mapping_confirmation: mappingConfirmation } : {}),
      };
    }
    const shared = (websiteSkusByErpSku.get(erpSku)?.size ?? 0) > 1;
    return {
      sku,
      erp_sku: erpSku,
      sales_30d: shared ? null : salesByErpSku.get(erpSku) ?? null,
      stock_status: stockByErpSku.get(erpSku) ?? null,
      match: shared ? "shared" : "matched",
      ...(mappingConfirmation ? { mapping_confirmation: mappingConfirmation } : {}),
    };
  });

  const nextConfirmationMappings = sortedConfirmations([...nextConfirmations.values()]);
  const confirmationChanged = nextConfirmationMappings.some((mapping) => {
    const current = savedByWebsiteSku.get(mapping.website_sku);
    return sameScope(mapping.scope, input.scope) && current !== mapping.erp_sku;
  });
  if (confirmationChanged) {
    const nextFile: ErpConfirmationFile = { version: 1, mappings: nextConfirmationMappings };
    await atomicWrite(confirmationPath, `${JSON.stringify(nextFile, null, 2)}\n`);
  }
  const snapshot: ErpSnapshot = {
    scope: { brand: input.scope.brand, shop: input.scope.shop, country: input.scope.country },
    synced_at: input.synced_at,
    from: input.from,
    to: input.to,
    rows,
  };
  try {
    await atomicWrite(path.join(project, paths.erpSnapshot), `${JSON.stringify(snapshot, null, 2)}\n`);
  } catch (error) {
    if (confirmationChanged) {
      try {
        if (previousConfirmationSource === null) {
          await unlink(confirmationPath).catch((rollbackError: NodeJS.ErrnoException) => {
            if (rollbackError.code !== "ENOENT") throw rollbackError;
          });
        } else {
          await atomicWrite(confirmationPath, previousConfirmationSource);
        }
      } catch {
        throw erpError("PROJECT_UNREADABLE", "ERP 快照写入失败，且无法恢复原有 SKU 对应确认。", paths.erpConfirmations);
      }
    }
    throw error;
  }
  return snapshot;
}
