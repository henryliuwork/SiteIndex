import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { pathsFor, type ErpRow, type ErpScope, type ErpSnapshot, type SiteIndexError } from "@siteindex/shared";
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

function isErpRow(value: unknown): value is ErpRow {
  if (!isRecord(value) || !isText(value.sku)) return false;
  if (value.erp_sku !== null && !isText(value.erp_sku)) return false;
  if (value.sales_30d !== null && (typeof value.sales_30d !== "number" || !Number.isFinite(value.sales_30d))) return false;
  if (value.stock_status !== null && typeof value.stock_status !== "string") return false;
  return value.match === "matched" || value.match === "unmatched" || value.match === "ambiguous" || value.match === "shared";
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

function validateInput(input: SaveErpSnapshotInput): void {
  if (!isScope(input.scope) || !isText(input.from) || !isText(input.to)
    || !isText(input.synced_at) || !Number.isFinite(Date.parse(input.synced_at))) {
    throw erpError("CONFIG_INVALID", "ERP 快照范围或时间字段无效，未更新本地快照。");
  }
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
  validateInput(input);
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

  for (const [index, row] of tableRows(input.links, "links").entries()) {
    const websiteSku = optionalLinkCell(row, "渠道子SKU", index);
    const erpSku = optionalLinkCell(row, "乐薇子SKU", index);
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
    recordUnique(salesByErpSku, erpSku, salesValue(row["销量(合计)"], index), "ERP 销量表");
  }
  const stockByErpSku = new Map<string, string | null>();
  for (const [index, row] of tableRows(input.stock, "stock").entries()) {
    const erpSku = requiredCell(row, "乐薇子SKU", "stock", index);
    const status = row["美国仓可售"];
    if (status !== null && status !== undefined && typeof status !== "string") {
      throw erpError("CONFIG_INVALID", `ERP 库存表第 ${index + 1} 行的「美国仓可售」不是文本，未更新本地快照。`);
    }
    recordUnique(stockByErpSku, erpSku, typeof status === "string" && status.trim() ? status : null, "ERP 库存表");
  }

  const rows: ErpRow[] = websiteSkus.map((sku) => {
    const candidates = [...(linksByWebsiteSku.get(sku) ?? [])].sort(compareKeys);
    if (candidates.length === 0) return { sku, erp_sku: null, sales_30d: null, stock_status: null, match: "unmatched" };
    if (candidates.length > 1) return { sku, erp_sku: null, sales_30d: null, stock_status: null, match: "ambiguous" };
    const erpSku = candidates[0]!;
    const shared = (websiteSkusByErpSku.get(erpSku)?.size ?? 0) > 1;
    return {
      sku,
      erp_sku: erpSku,
      sales_30d: shared ? null : salesByErpSku.get(erpSku) ?? null,
      stock_status: stockByErpSku.get(erpSku) ?? null,
      match: shared ? "shared" : "matched",
    };
  });
  const snapshot: ErpSnapshot = {
    scope: { brand: input.scope.brand, shop: input.scope.shop, country: input.scope.country },
    synced_at: input.synced_at,
    from: input.from,
    to: input.to,
    rows,
  };
  await atomicWrite(path.join(project, paths.erpSnapshot), `${JSON.stringify(snapshot, null, 2)}\n`);
  return snapshot;
}
