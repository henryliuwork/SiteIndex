import type { ErpConnectInput, ErpScope } from "@siteindex/shared";
import type { ErpCredentialVault, ErpIdentifier, ErpScopeIds, StoredErpConnection } from "./erp-credential-vault.js";
import { normalizeErpEndpoint } from "./erp-endpoint.js";

const PROTOCOL_VERSION = "2025-03-26";
const PAGE_LIMIT = 1000;
const TOOL_ALLOWLIST: readonly ErpToolName[] = [
  "resolve_entity", "query_channel_product_sync", "query_sales", "query_goods_stock",
];

export type ErpToolName =
  | "resolve_entity"
  | "query_channel_product_sync"
  | "query_sales"
  | "query_goods_stock";

export class ErpMcpError extends Error {
  constructor(readonly code: "INVALID_INPUT" | "REMOTE_UNAVAILABLE" | "REDIRECT_REJECTED" | "REMOTE_ERROR" | "INVALID_RESPONSE" | "SCOPE_NOT_MATCHED" | "SCOPE_AMBIGUOUS" | "NOT_CONNECTED" | "INCOMPLETE_DATA") {
    const messages = {
      INVALID_INPUT: "ERP 连接信息无效。",
      REMOTE_UNAVAILABLE: "ERP 服务暂时不可用。",
      REDIRECT_REJECTED: "ERP 服务返回了不允许的跳转。",
      REMOTE_ERROR: "ERP 服务拒绝了只读请求。",
      INVALID_RESPONSE: "ERP 服务返回的数据格式无法识别。",
      SCOPE_NOT_MATCHED: "ERP 品牌、店铺或国家未匹配，请核对填写名称。",
      SCOPE_AMBIGUOUS: "ERP 品牌、店铺或国家匹配到多个结果，请缩小范围。",
      NOT_CONNECTED: "该项目尚未连接 ERP。",
      INCOMPLETE_DATA: "ERP 返回数据不完整或范围不一致，未更新本地快照。",
    } as const;
    super(messages[code]);
    this.name = "ErpMcpError";
  }
}

export interface ErpSnapshotDraft {
  scope: ErpScope;
  from: string;
  to: string;
  synced_at: string;
  links: Record<string, unknown>[];
  sales: Record<string, unknown>[];
  stock: Record<string, unknown>[];
}

export type ErpFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface ErpMcpClientOptions {
  endpoint: string;
  username: string;
  password: string;
  clientVersion: string;
  fetcher?: ErpFetch;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isErpIdentifier(value: unknown): value is ErpIdentifier {
  return (typeof value === "string" && Boolean(value.trim())) || (typeof value === "number" && Number.isFinite(value));
}

function isErpIdentifierList(value: unknown): value is ErpIdentifier[] {
  return Array.isArray(value) && value.length > 0 && value.every(isErpIdentifier);
}

function endpointUrl(value: string): string {
  try {
    return normalizeErpEndpoint(value);
  } catch {
    throw new ErpMcpError("INVALID_INPUT");
  }
}

function parseSse(text: string): unknown[] {
  const messages: unknown[] = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("\n");
    if (!data || data === "[DONE]") continue;
    try {
      messages.push(JSON.parse(data) as unknown);
    } catch {
      throw new ErpMcpError("INVALID_RESPONSE");
    }
  }
  return messages;
}

function decodeResponse(text: string, contentType: string): unknown[] {
  if (!text.trim()) return [];
  if (contentType.toLowerCase().includes("text/event-stream")) return parseSse(text);
  try {
    return [JSON.parse(text) as unknown];
  } catch {
    throw new ErpMcpError("INVALID_RESPONSE");
  }
}

function extractPayload(result: unknown): unknown {
  if (!isRecord(result)) throw new ErpMcpError("INVALID_RESPONSE");
  if (result.structuredContent !== undefined) return result.structuredContent;
  if (Array.isArray(result.content)) {
    const textPart = result.content.find((part) => isRecord(part) && typeof part.text === "string");
    if (isRecord(textPart) && typeof textPart.text === "string") {
      try {
        return JSON.parse(textPart.text) as unknown;
      } catch {
        throw new ErpMcpError("INVALID_RESPONSE");
      }
    }
  }
  throw new ErpMcpError("INVALID_RESPONSE");
}

export function createErpMcpClient(options: ErpMcpClientOptions) {
  if (
    typeof options.username !== "string" || !options.username.trim() || options.username.length > 256 ||
    typeof options.password !== "string" || !options.password.trim() || options.password.length > 2048 ||
    typeof options.clientVersion !== "string" || !options.clientVersion.trim()
  ) throw new ErpMcpError("INVALID_INPUT");
  const endpoint = endpointUrl(options.endpoint);
  const fetcher = options.fetcher ?? globalThis.fetch;
  let sessionId: string | undefined;
  let nextId = 1;
  let initialized = false;

  async function post(message: Record<string, unknown>, expectedId?: number): Promise<unknown> {
    let response: Response;
    try {
      const headers = new Headers({
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "X-ERP-User": options.username.trim(),
        "X-ERP-Password": options.password,
      });
      if (sessionId) headers.set("Mcp-Session-Id", sessionId);
      response = await fetcher(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(message),
        redirect: "manual",
      });
    } catch {
      throw new ErpMcpError("REMOTE_UNAVAILABLE");
    }

    const responseSession = response.headers.get("Mcp-Session-Id");
    if (responseSession) sessionId = responseSession;
    if (response.status >= 300 && response.status < 400) throw new ErpMcpError("REDIRECT_REJECTED");
    if (!response.ok && response.status !== 202) throw new ErpMcpError("REMOTE_UNAVAILABLE");
    if (expectedId === undefined) return undefined;

    let messages: unknown[];
    try {
      messages = decodeResponse(await response.text(), response.headers.get("Content-Type") ?? "");
    } catch (error) {
      if (error instanceof ErpMcpError) throw error;
      throw new ErpMcpError("INVALID_RESPONSE");
    }
    const envelope = messages.find((item) => isRecord(item) && item.id === expectedId);
    if (!isRecord(envelope)) throw new ErpMcpError("INVALID_RESPONSE");
    if (isRecord(envelope.error)) throw new ErpMcpError("REMOTE_ERROR");
    if (!Object.hasOwn(envelope, "result")) throw new ErpMcpError("INVALID_RESPONSE");
    return envelope.result;
  }

  async function request(method: string, params: Record<string, unknown>): Promise<unknown> {
    const id = nextId++;
    return post({ jsonrpc: "2.0", id, method, params }, id);
  }

  async function initialize(): Promise<void> {
    if (initialized) return;
    await request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "SiteIndex", version: options.clientVersion },
    });
    await post({ jsonrpc: "2.0", method: "notifications/initialized" });
    initialized = true;
  }

  return {
    async callTool(name: ErpToolName, args: Record<string, unknown>): Promise<unknown> {
      if (!TOOL_ALLOWLIST.includes(name)) throw new ErpMcpError("INVALID_INPUT");
      await initialize();
      const result = await request("tools/call", { name, arguments: args });
      return extractPayload(result);
    },
  };
}

function uniqueEntityIds(payload: unknown): ErpIdentifier[] {
  if (!isRecord(payload) || !Array.isArray(payload.results)) throw new ErpMcpError("INVALID_RESPONSE");
  if (payload.results.length === 0) throw new ErpMcpError("SCOPE_NOT_MATCHED");
  if (payload.results.length !== 1) throw new ErpMcpError("SCOPE_AMBIGUOUS");
  const first = payload.results[0];
  if (!isRecord(first)) throw new ErpMcpError("INVALID_RESPONSE");
  if (first.status === "unmatched" || (Array.isArray(first.candidates) && first.candidates.length === 0))
    throw new ErpMcpError("SCOPE_NOT_MATCHED");
  if (first.status === "ambiguous") throw new ErpMcpError("SCOPE_AMBIGUOUS");
  if (first.status !== "matched" || !Array.isArray(first.candidates)) throw new ErpMcpError("INVALID_RESPONSE");
  if (first.candidates.length !== 1) throw new ErpMcpError("SCOPE_AMBIGUOUS");
  const ids = first.candidates[0] && isRecord(first.candidates[0]) ? first.candidates[0].ids : undefined;
  if (!isErpIdentifierList(ids)) throw new ErpMcpError("SCOPE_AMBIGUOUS");
  return ids;
}

export async function connectErp(options: {
  projectId: string;
  input: ErpConnectInput;
  vault: Pick<ErpCredentialVault, "save">;
  clientVersion: string;
  fetcher?: ErpFetch;
}): Promise<{ connected: true; scope: ErpScope }> {
  if (![options.input.brand, options.input.shop, options.input.country].every((value) =>
    typeof value === "string" && value.trim() && value.length <= 256)) {
    throw new ErpMcpError("INVALID_INPUT");
  }
  const client = createErpMcpClient({ ...options.input, clientVersion: options.clientVersion, fetcher: options.fetcher });
  const resolve = async (type: "brand" | "shop" | "country", name: string) =>
    uniqueEntityIds(await client.callTool("resolve_entity", { type, names: [name.trim()] }));
  const brand = await resolve("brand", options.input.brand);
  const shop = await resolve("shop", options.input.shop);
  const country = await resolve("country", options.input.country);
  const scope: ErpScope = { brand: options.input.brand.trim(), shop: options.input.shop.trim(), country: options.input.country.trim() };
  const scopeIds: ErpScopeIds = { brand, shop, country };
  await options.vault.save(options.projectId, options.input, scopeIds);
  return { connected: true, scope };
}

function localDate(value: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(value);
  const part = (type: string) => parts.find((item) => item.type === type)?.value;
  const year = part("year");
  const month = part("month");
  const day = part("day");
  if (!year || !month || !day) throw new ErpMcpError("INVALID_INPUT");
  return `${year}-${month}-${day}`;
}

export function lastCompleteDateRange(timeZone: string, now = new Date()): { from: string; to: string } {
  try {
    const [year, month, day] = localDate(now, timeZone).split("-").map(Number);
    const toUtc = Date.UTC(year!, month! - 1, day!) - 24 * 60 * 60 * 1000;
    const fromUtc = toUtc - 29 * 24 * 60 * 60 * 1000;
    const format = (date: number) => new Date(date).toISOString().slice(0, 10);
    return { from: format(fromUtc), to: format(toUtc) };
  } catch {
    throw new ErpMcpError("INVALID_INPUT");
  }
}

function pageRows(payload: unknown): { rows: Record<string, unknown>[]; total?: number; returned?: number; truncated?: boolean } {
  if (!isRecord(payload) || !Array.isArray(payload.rows) || !payload.rows.every(isRecord)) throw new ErpMcpError("INVALID_RESPONSE");
  const total = typeof payload.total === "number" && Number.isInteger(payload.total) && payload.total >= 0 ? payload.total : undefined;
  const returned = typeof payload.returned === "number" && Number.isInteger(payload.returned) && payload.returned >= 0 ? payload.returned : undefined;
  if (payload.total !== undefined && total === undefined) throw new ErpMcpError("INVALID_RESPONSE");
  if (payload.returned !== undefined && returned === undefined) throw new ErpMcpError("INVALID_RESPONSE");
  if (payload.truncated !== undefined && typeof payload.truncated !== "boolean") throw new ErpMcpError("INVALID_RESPONSE");
  return { rows: payload.rows, total, returned, truncated: payload.truncated as boolean | undefined };
}

async function readAllPages(
  client: ReturnType<typeof createErpMcpClient>,
  tool: Exclude<ErpToolName, "resolve_entity">,
  baseArgs: Record<string, unknown>,
  pageSize: number,
): Promise<Record<string, unknown>[]> {
  const all: Record<string, unknown>[] = [];
  let expectedTotal: number | undefined;
  for (let page = 1; page <= PAGE_LIMIT; page++) {
    const data = pageRows(await client.callTool(tool, { ...baseArgs, page, ...(tool === "query_channel_product_sync" ? { pageSize } : {}) }));
    if (data.total !== undefined && expectedTotal !== undefined && data.total !== expectedTotal) throw new ErpMcpError("INCOMPLETE_DATA");
    if (data.total !== undefined) expectedTotal = data.total;
    if (data.returned !== undefined && data.returned < data.rows.length) throw new ErpMcpError("INCOMPLETE_DATA");
    all.push(...data.rows);
    if (expectedTotal !== undefined) {
      if (all.length > expectedTotal) throw new ErpMcpError("INCOMPLETE_DATA");
      if (all.length === expectedTotal) {
        if (data.truncated === true) throw new ErpMcpError("INCOMPLETE_DATA");
        return all;
      }
      if (data.rows.length === 0) throw new ErpMcpError("INCOMPLETE_DATA");
      continue;
    }
    if (data.truncated === true || data.rows.length >= pageSize) continue;
    return all;
  }
  throw new ErpMcpError("INCOMPLETE_DATA");
}

function requireColumns(rows: Record<string, unknown>[], names: string[]): void {
  if (rows.some((row) => names.some((name) => !Object.hasOwn(row, name)))) throw new ErpMcpError("INCOMPLETE_DATA");
}

export async function collectErpSnapshot(options: {
  projectId: string;
  timeZone: string;
  vault: Pick<ErpCredentialVault, "getForProject">;
  clientVersion: string;
  now?: Date;
  fetcher?: ErpFetch;
}): Promise<ErpSnapshotDraft> {
  const credential: StoredErpConnection | null = await options.vault.getForProject(options.projectId);
  if (!credential) throw new ErpMcpError("NOT_CONNECTED");
  const client = createErpMcpClient({ ...credential, clientVersion: options.clientVersion, fetcher: options.fetcher });
  const now = options.now ?? new Date();
  const { from, to } = lastCompleteDateRange(options.timeZone, now);
  const { brand, shop, country } = credential.scopeIds;
  const links = await readAllPages(client, "query_channel_product_sync", {
    view: "web", mode: "list", tab: "all", brandIds: brand, shopIds: shop, countryIds: country,
  }, 50);
  const sales = await readAllPages(client, "query_sales", {
    view: "web_sales_detail", beginDate: from, endDate: to, metric: "sales", dimension: "sku",
    byShop: true, byCountry: true, brandIds: brand, shopIds: shop, countryIds: country,
  }, 100);
  const stock = await readAllPages(client, "query_goods_stock", {
    groupBySite: true, shelf: "all", brandIds: brand, shopIds: shop, countryIds: country,
  }, 100);
  requireColumns(links, ["渠道子SKU", "乐薇子SKU"]);
  requireColumns(sales, ["乐薇子SKU", "销量(合计)"]);
  requireColumns(stock, ["乐薇子SKU", "美国仓可售"]);
  const matches = (actual: unknown, expected: ErpIdentifier[]) => expected.some((id) => String(id) === String(actual));
  for (const row of [...links, ...sales, ...stock]) {
    if ((row.SiteShopId != null && !matches(row.SiteShopId, shop)) ||
        (row.CountryId != null && !matches(row.CountryId, country))) throw new ErpMcpError("INCOMPLETE_DATA");
  }
  return { scope: credential.scope, from, to, synced_at: now.toISOString(), links, sales, stock };
}
