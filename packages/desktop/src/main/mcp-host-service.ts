import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { networkInterfaces } from "node:os";
import { mkdir, readFile, realpath, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { McpServer, WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/server";
import selfsigned from "selfsigned";
import * as z from "zod/v4";
import type { McpHostCreateKeyResult, McpHostKey, McpHostStatus, ProjectId, SiteIndexApi } from "@siteindex/shared";
import type { SafeStorageAdapter } from "./wordpress-credential-vault.js";

const VAULT_VERSION = 1;
const MAX_REQUEST_BODY_BYTES = 64 * 1024;

export type McpHostToolCall =
  | { name: "product_sku_brief"; args: { sku: string } }
  | { name: "edm_candidates"; args: { limit?: number } }
  | { name: "seo_page_brief"; args: { url: string } };

export type McpHostAccess = NonNullable<McpHostKey["access"]>;

type ListPage = { page: number; limit: number };
export type McpHostOperationsToolCall =
  | { name: "project_overview"; args: Record<string, never> }
  | { name: "product_search"; args: { q?: string; category?: string; tag?: string; stock?: "in" | "out" | "other"; price_min?: number; price_max?: number } & ListPage }
  | { name: "inventory_changes"; args: { sku?: string; from?: string; to?: string } & ListPage }
  | { name: "erp_products"; args: { sku?: string; match?: "matched" | "unmatched" | "ambiguous" | "shared" } & ListPage }
  | { name: "ga4_report"; args: { url?: string } & ListPage }
  | { name: "gsc_report"; args: { url?: string; view: "pages" | "queries"; query?: string; from?: string; to?: string } & ListPage }
  | { name: "seo_issues"; args: { url?: string; rule?: string; status?: "open" | "fixed" | "ignored"; severity?: "high" | "mid" | "low" } & ListPage }
  | { name: "edm_history"; args: { status?: "draft" | "scheduled" | "sent"; handle?: string; from?: string; to?: string } & ListPage }
  | { name: "content_search"; args: { kind: "blog" | "keyword"; q?: string; url?: string } & ListPage }
  | { name: "todo_brief"; args: { period: "daily" | "weekly" } }
  | { name: "product_sku_brief"; args: { sku: string } }
  | { name: "edm_candidates"; args: { q?: string; category?: string; tag?: string; stock: "in_stock" | "any"; ready_only?: boolean } & ListPage }
  | { name: "seo_page_brief"; args: { url: string } };

type PublicMcpHostKey = McpHostKey & { access: McpHostAccess };
type McpHostStatusWithAccess = Omit<McpHostStatus, "keys"> & { keys: PublicMcpHostKey[] };
type McpHostCreateKeyResultWithAccess = Omit<McpHostCreateKeyResult, "key"> & { key: PublicMcpHostKey };

interface StoredKey extends McpHostKey {
  access: McpHostAccess;
  tokenSha256: string;
  projectPathSha256: string;
}

export interface McpHostCertificate {
  privateKeyPem: string;
  certificatePem: string;
}

type McpHostApi = NonNullable<SiteIndexApi["mcpHost"]>;
export type McpHostStartInput = Parameters<McpHostApi["start"]>[0];
export type McpHostProtocol = NonNullable<McpHostStartInput["protocol"]>;

interface HostVault {
  version: 1;
  keys: StoredKey[];
  certificates: Record<string, McpHostCertificate>;
  lastAddress: string | null;
  lastPort: number | null;
  lastProtocol: McpHostProtocol;
}

interface HostRequestHandler {
  (request: Request): Promise<Response>;
}

interface HostListener {
  listen(address: string, port: number): Promise<void>;
  close(): Promise<void>;
}

export interface McpHostServiceOptions {
  vaultPath: string;
  appVersion: string;
  safeStorage: SafeStorageAdapter;
  resolveProject(projectId: ProjectId): string | Promise<string>;
  readTool(projectId: ProjectId, call: McpHostToolCall): Promise<unknown>;
  readOperationsTool?(projectId: ProjectId, call: McpHostOperationsToolCall, context: { projectPath: string }): Promise<unknown>;
  getLocalIPv4Addresses?: () => string[];
  createListener?: (
    certificate: McpHostCertificate | null,
    expectedHost: string,
    handler: HostRequestHandler,
    protocol: McpHostProtocol,
  ) => HostListener;
  generateCertificate?: (address: string) => Promise<McpHostCertificate>;
  platform?: NodeJS.Platform;
}

export class McpHostError extends Error {
  constructor(readonly code: "INVALID_INPUT" | "PROJECT_NOT_FOUND" | "ENCRYPTION_UNAVAILABLE" | "LOCAL_STORAGE_UNAVAILABLE" | "HOST_ALREADY_RUNNING" | "HOST_START_FAILED" | "OPERATIONS_UNAVAILABLE") {
    super("MCP 主机操作未能完成。");
    this.name = "McpHostError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPort(value: unknown): value is number {
  return Number.isInteger(value) && Number(value) >= 1 && Number(value) <= 65535;
}

function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

const isoDate = z.string().refine(isIsoDate, "Expected YYYY-MM-DD");
const pageSchema = z.number().int().min(1).max(1_000_000).default(1);
const limitSchema = z.number().int().min(1).max(50).default(20);
const queryText = z.string().trim().min(1).max(500).optional();
const shortFilter = z.string().trim().min(1).max(256).optional();
const urlFilter = z.string().url().max(2048).refine((value) => /^https?:\/\//i.test(value), "Expected an HTTP URL").optional();
const dateRangeRefinement = (value: { from?: string; to?: string }, context: z.RefinementCtx) => {
  if (value.from && value.to && value.from > value.to) {
    context.addIssue({ code: "custom", path: ["to"], message: "to must not precede from" });
  }
};

const projectOverviewSchema = z.object({}).strict();
const productSearchSchema = z.object({
  q: queryText,
  category: shortFilter,
  tag: shortFilter,
  stock: z.enum(["in", "out", "other"]).optional(),
  price_min: z.number().finite().nonnegative().optional(),
  price_max: z.number().finite().nonnegative().optional(),
  page: pageSchema,
  limit: limitSchema,
}).strict().superRefine((value, context) => {
  if (value.price_min !== undefined && value.price_max !== undefined && value.price_min > value.price_max) {
    context.addIssue({ code: "custom", path: ["price_max"], message: "price_max must not be below price_min" });
  }
});
const inventoryChangesSchema = z.object({
  sku: shortFilter,
  from: isoDate.optional(),
  to: isoDate.optional(),
  page: pageSchema,
  limit: limitSchema,
}).strict().superRefine(dateRangeRefinement);
const erpProductsSchema = z.object({
  sku: shortFilter,
  match: z.enum(["matched", "unmatched", "ambiguous", "shared"]).optional(),
  page: pageSchema,
  limit: limitSchema,
}).strict();
const ga4ReportSchema = z.object({ url: urlFilter, page: pageSchema, limit: limitSchema }).strict();
const gscReportSchema = z.object({
  url: urlFilter,
  view: z.enum(["pages", "queries"]).default("pages"),
  query: queryText,
  from: isoDate.optional(),
  to: isoDate.optional(),
  page: pageSchema,
  limit: limitSchema,
}).strict().superRefine(dateRangeRefinement);
const seoIssuesSchema = z.object({
  url: urlFilter,
  rule: shortFilter,
  status: z.enum(["open", "fixed", "ignored"]).optional(),
  severity: z.enum(["high", "mid", "low"]).optional(),
  page: pageSchema,
  limit: limitSchema,
}).strict();
const edmHistorySchema = z.object({
  status: z.enum(["draft", "scheduled", "sent"]).optional(),
  handle: shortFilter,
  from: isoDate.optional(),
  to: isoDate.optional(),
  page: pageSchema,
  limit: limitSchema,
}).strict().superRefine(dateRangeRefinement);
const contentSearchSchema = z.object({
  kind: z.enum(["blog", "keyword"]).default("blog"),
  q: queryText,
  url: urlFilter,
  page: pageSchema,
  limit: limitSchema,
}).strict();
const todoBriefSchema = z.object({ period: z.enum(["daily", "weekly"]).default("daily") }).strict();
const productSkuBriefSchema = z.object({ sku: z.string().trim().min(1).max(256) }).strict();
const edmCandidatesOperationsSchema = z.object({
  q: queryText,
  category: shortFilter,
  tag: shortFilter,
  stock: z.enum(["in_stock", "any"]).default("any"),
  ready_only: z.boolean().optional(),
  page: pageSchema,
  limit: limitSchema,
}).strict();
const seoPageBriefSchema = z.object({ url: z.string().url().max(2048).refine((value) => /^https?:\/\//i.test(value), "Expected an HTTP URL") }).strict();

function ipv4Bytes(address: string): number[] | null {
  const parts = address.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part))) return null;
  const bytes = parts.map(Number);
  return bytes.every((byte) => byte >= 0 && byte <= 255) ? bytes : null;
}

export function isAllowedMcpHostAddress(address: string): boolean {
  const bytes = ipv4Bytes(address);
  if (!bytes) return false;
  const a = bytes[0] ?? -1;
  const b = bytes[1] ?? -1;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

function localIPv4Addresses(): string[] {
  return Object.values(networkInterfaces())
    .flatMap((rows) => rows ?? [])
    .filter((row) => row.family === "IPv4" && !row.internal && isAllowedMcpHostAddress(row.address))
    .map((row) => row.address);
}

function defaultVault(): HostVault {
  return { version: VAULT_VERSION, keys: [], certificates: {}, lastAddress: null, lastPort: null, lastProtocol: "http" };
}

function parseVault(value: unknown): HostVault {
  if (
    !isRecord(value) || value.version !== VAULT_VERSION || !Array.isArray(value.keys) ||
    !isRecord(value.certificates) || (value.lastAddress !== null && typeof value.lastAddress !== "string") ||
    (value.lastPort !== null && !isPort(value.lastPort))
  ) throw new McpHostError("LOCAL_STORAGE_UNAVAILABLE");

  const keys = value.keys;
  if (!keys.every((item) => isRecord(item) && typeof item.id === "string" && typeof item.label === "string" &&
    typeof item.projectId === "string" && typeof item.createdAt === "string" && typeof item.tokenSha256 === "string" &&
    typeof item.projectPathSha256 === "string" &&
    (item.access === undefined || item.access === "basic" || item.access === "operations"))) {
    throw new McpHostError("LOCAL_STORAGE_UNAVAILABLE");
  }
  const storedKeys = keys.map((item) => ({ ...item, access: item.access ?? "basic" })) as StoredKey[];

  const certificates: Record<string, McpHostCertificate> = {};
  for (const [address, certificate] of Object.entries(value.certificates)) {
    if (!isAllowedMcpHostAddress(address) || !isRecord(certificate) || typeof certificate.privateKeyPem !== "string" ||
      typeof certificate.certificatePem !== "string") throw new McpHostError("LOCAL_STORAGE_UNAVAILABLE");
    certificates[address] = { privateKeyPem: certificate.privateKeyPem, certificatePem: certificate.certificatePem };
  }
  const legacyProtocol: McpHostProtocol =
    typeof value.lastAddress === "string" && certificates[value.lastAddress] ? "https" : "http";
  const lastProtocol = value.lastProtocol === undefined ? legacyProtocol : value.lastProtocol;
  if (lastProtocol !== "http" && lastProtocol !== "https") throw new McpHostError("LOCAL_STORAGE_UNAVAILABLE");
  return {
    version: VAULT_VERSION,
    keys: storedKeys,
    certificates,
    lastAddress: value.lastAddress as string | null,
    lastPort: value.lastPort as number | null,
    lastProtocol,
  };
}

function fingerprint(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

async function projectPathIdentity(projectPath: string, platform: NodeJS.Platform): Promise<string> {
  try {
    const canonical = path.normalize(await realpath(projectPath));
    return fingerprint(platform === "win32" ? canonical.toLocaleLowerCase("en-US") : canonical);
  } catch {
    throw new McpHostError("PROJECT_NOT_FOUND");
  }
}

export async function createMcpHostCertificate(address: string): Promise<McpHostCertificate> {
  const notAfterDate = new Date();
  notAfterDate.setFullYear(notAfterDate.getFullYear() + 2);
  const pems = await selfsigned.generate([{ name: "commonName", value: address }], {
    keyType: "ec",
    curve: "P-256",
    algorithm: "sha256",
    notAfterDate,
    extensions: [
      { name: "basicConstraints", cA: false, critical: true },
      { name: "keyUsage", digitalSignature: true, keyEncipherment: true, critical: true },
      { name: "extKeyUsage", serverAuth: true },
      { name: "subjectAltName", altNames: [{ type: 7, ip: address }] },
    ],
  });
  return { privateKeyPem: pems.private, certificatePem: pems.cert };
}

function secureEqualHex(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, "hex");
  const rightBytes = Buffer.from(right, "hex");
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}

function jsonResponse(status: number, code: string, message: string): Response {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export type McpHostRequestTargetValidation =
  | { ok: true; url: string }
  | { ok: false; status: number; code: string; message: string };

export function validateMcpHostRequestTarget(
  method: string,
  target: string,
  hostHeader: string | undefined,
  originHeader: string | undefined,
  expectedHost: string,
  protocol: McpHostProtocol = "http",
): McpHostRequestTargetValidation {
  if (!["GET", "POST", "DELETE"].includes(method)) {
    return { ok: false, status: 405, code: "METHOD_NOT_ALLOWED", message: "MCP method not supported." };
  }
  if (hostHeader !== expectedHost) return { ok: false, status: 403, code: "HOST_REJECTED", message: "Request host rejected." };
  if (originHeader && originHeader !== `${protocol}://${expectedHost}`) {
    return { ok: false, status: 403, code: "ORIGIN_REJECTED", message: "Request origin rejected." };
  }
  try {
    const url = new URL(target || "/", `${protocol}://${expectedHost}`);
    if (url.origin !== `${protocol}://${expectedHost}` || url.pathname !== "/mcp" || url.search || url.hash) {
      return { ok: false, status: 404, code: "NOT_FOUND", message: "MCP endpoint not found." };
    }
    return { ok: true, url: url.toString() };
  } catch {
    return { ok: false, status: 400, code: "INVALID_REQUEST", message: "MCP request is invalid." };
  }
}

function getAuthorizationToken(request: Request): string | null {
  const authorization = request.headers.get("authorization");
  if (!authorization || authorization.length > 128) return null;
  const match = /^Bearer ([A-Za-z0-9_-]{40,64})$/.exec(authorization);
  return match?.[1] ?? null;
}

async function sendResponse(response: Response, outgoing: import("node:http").ServerResponse): Promise<void> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, name) => { headers[name] = value; });
  outgoing.writeHead(response.status, headers);
  if (!response.body) {
    outgoing.end();
    return;
  }
  await pipeline(Readable.fromWeb(response.body as unknown as NodeReadableStream), outgoing);
}

function createNodeListener(
  certificate: McpHostCertificate | null,
  expectedHost: string,
  handler: HostRequestHandler,
  protocol: McpHostProtocol,
): HostListener {
  const onRequest = (incoming: IncomingMessage, outgoing: ServerResponse) => {
    const reject = (status: number, code: string, message: string) => {
      outgoing.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      outgoing.end(JSON.stringify({ error: { code, message } }));
    };
    const target = validateMcpHostRequestTarget(
      incoming.method ?? "",
      incoming.url ?? "/",
      incoming.headers.host,
      incoming.headers.origin,
      expectedHost,
      protocol,
    );
    if (!target.ok) {
      if (target.status === 405) outgoing.setHeader("Allow", "GET, POST, DELETE");
      reject(target.status, target.code, target.message);
      return;
    }
    const method = incoming.method ?? "";
    const headers = new Headers();
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (typeof value === "string") headers.set(name, value);
      else if (Array.isArray(value)) headers.set(name, value.join(", "));
    }
    const init: RequestInit & { duplex?: "half" } = { method, headers };
    if (method !== "GET" && method !== "HEAD") {
      init.body = Readable.toWeb(incoming) as unknown as BodyInit;
      init.duplex = "half";
    }
    let request: Request;
    try {
      request = new Request(target.url, init);
    } catch {
      reject(400, "INVALID_REQUEST", "MCP request is invalid.");
      return;
    }
    void handler(request).then(
      (response) => sendResponse(response, outgoing),
      () => {
        if (outgoing.headersSent) outgoing.destroy();
        else outgoing.writeHead(500, { "Content-Type": "application/json" }).end(JSON.stringify({ error: { code: "HOST_ERROR", message: "本地 MCP 请求未能完成。" } }));
      },
    ).catch(() => outgoing.destroy());
  };
  if (protocol === "https" && !certificate) throw new McpHostError("HOST_START_FAILED");
  const server = protocol === "https"
    ? createHttpsServer({ key: certificate!.privateKeyPem, cert: certificate!.certificatePem }, onRequest)
    : createHttpServer(onRequest);

  return {
    listen: (address, port) => new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => reject(error);
      server.once("error", onError);
      server.listen(port, address, () => {
        server.off("error", onError);
        resolve();
      });
    }),
    close: () => new Promise<void>((resolve, reject) => {
      if (!server.listening) return resolve();
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
}

export function createMcpHostService(options: McpHostServiceOptions) {
  const platform = options.platform ?? process.platform;
  const getAddresses = options.getLocalIPv4Addresses ?? localIPv4Addresses;
  const listenerFactory = options.createListener ?? createNodeListener;
  let running: {
    address: string;
    port: number;
    protocol: McpHostProtocol;
    certificate: McpHostCertificate | null;
    listener: HostListener;
  } | null = null;
  let writeQueue: Promise<void> = Promise.resolve();

  async function readVault(): Promise<HostVault> {
    try {
      const envelopeText = await readFile(options.vaultPath, "utf8");
      const envelope: unknown = JSON.parse(envelopeText);
      if (!isRecord(envelope) || envelope.version !== VAULT_VERSION || typeof envelope.ciphertext !== "string") {
        throw new McpHostError("LOCAL_STORAGE_UNAVAILABLE");
      }
      if (!(await options.safeStorage.isAsyncEncryptionAvailable())) throw new McpHostError("ENCRYPTION_UNAVAILABLE");
      const clearText = await options.safeStorage.decryptStringAsync(Buffer.from(envelope.ciphertext, "base64"));
      return parseVault(JSON.parse(clearText.result));
    } catch (error) {
      if (error instanceof McpHostError) throw error;
      if (isRecord(error) && error.code === "ENOENT") return defaultVault();
      throw new McpHostError("LOCAL_STORAGE_UNAVAILABLE");
    }
  }

  async function writeVault(value: HostVault): Promise<void> {
    try {
      if (!(await options.safeStorage.isAsyncEncryptionAvailable())) throw new McpHostError("ENCRYPTION_UNAVAILABLE");
      const encrypted = await options.safeStorage.encryptStringAsync(JSON.stringify(value));
      const directory = path.dirname(options.vaultPath);
      const temporaryPath = `${options.vaultPath}.tmp-${process.pid}-${randomUUID()}`;
      await mkdir(directory, { recursive: true, mode: 0o700 });
      try {
        await writeFile(temporaryPath, JSON.stringify({ version: VAULT_VERSION, ciphertext: encrypted.toString("base64") }), {
          encoding: "utf8",
          flag: "wx",
          mode: 0o600,
        });
        await rename(temporaryPath, options.vaultPath);
      } catch {
        try { await unlink(temporaryPath); } catch { /* remove encrypted temporary file if present */ }
        throw new McpHostError("LOCAL_STORAGE_UNAVAILABLE");
      }
    } catch (error) {
      if (error instanceof McpHostError) throw error;
      throw new McpHostError("LOCAL_STORAGE_UNAVAILABLE");
    }
  }

  function mutateVault<T>(change: (value: HostVault) => Promise<{ value: HostVault; result: T }> | { value: HostVault; result: T }): Promise<T> {
    const operation = writeQueue.then(async () => {
      const current = await readVault();
      const changed = await change(current);
      await writeVault(changed.value);
      return changed.result;
    });
    writeQueue = operation.then(() => undefined, () => undefined);
    return operation;
  }

  async function status(): Promise<McpHostStatusWithAccess> {
    await writeQueue;
    const vault = await readVault();
    const address = running?.address ?? vault.lastAddress;
    const protocol = running?.protocol ?? vault.lastProtocol;
    const certificate = running?.certificate ?? (protocol === "https" && address ? vault.certificates[address] ?? null : null);
    return {
      addresses: [...new Set(getAddresses().filter(isAllowedMcpHostAddress))].sort(),
      endpoint: running ? `${running.protocol}://${running.address}:${running.port}/mcp` : null,
      certificatePem: protocol === "https" ? certificate?.certificatePem ?? null : null,
      keys: vault.keys.map(({ id, label, projectId, createdAt, access }) => ({ id, label, projectId, createdAt, access })),
    };
  }

  async function handleRequest(request: Request, expectedHost: string, protocol: McpHostProtocol): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== "/mcp" || url.search || url.hash) return jsonResponse(404, "NOT_FOUND", "MCP endpoint not found.");
    if (request.headers.get("host") !== expectedHost) return jsonResponse(403, "HOST_REJECTED", "Request host rejected.");
    const origin = request.headers.get("origin");
    if (origin && origin !== `${protocol}://${expectedHost}`) return jsonResponse(403, "ORIGIN_REJECTED", "Request origin rejected.");
    const token = getAuthorizationToken(request);
    if (!token) return jsonResponse(401, "UNAUTHORIZED", "A valid bearer token is required.");

    const vault = await readVault();
    const tokenHash = fingerprint(token);
    const key = vault.keys.find((candidate) => secureEqualHex(candidate.tokenSha256, tokenHash));
    if (!key) return jsonResponse(401, "UNAUTHORIZED", "A valid bearer token is required.");

    let currentProjectPath: string;
    let currentProjectIdentity: string;
    try {
      currentProjectPath = await options.resolveProject(key.projectId);
      currentProjectIdentity = await projectPathIdentity(currentProjectPath, platform);
    } catch {
      return jsonResponse(403, "PROJECT_AUTHORIZATION_STALE", "This project authorization is no longer valid.");
    }
    if (!secureEqualHex(key.projectPathSha256, currentProjectIdentity)) {
      return jsonResponse(403, "PROJECT_AUTHORIZATION_STALE", "This project authorization is no longer valid.");
    }

    if (key.access === "operations" && !options.readOperationsTool) {
      return jsonResponse(503, "OPERATIONS_UNAVAILABLE", "Operations tools are not available.");
    }

    const server = new McpServer({ name: "siteindex", version: options.appVersion });
    const callBasic = async (input: McpHostToolCall) => {
      try {
        const data = await options.readTool(key.projectId, input);
        return { content: [{ type: "text" as const, text: JSON.stringify(data) }] };
      } catch {
        return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ error: { code: "LOCAL_QUERY_FAILED", message: "本地只读查询未能完成。" } }) }] };
      }
    };
    const callOperations = async (input: McpHostOperationsToolCall) => {
      try {
        const data = await options.readOperationsTool!(key.projectId, input, { projectPath: currentProjectPath });
        return { content: [{ type: "text" as const, text: JSON.stringify(data) }] };
      } catch {
        return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ error: { code: "LOCAL_QUERY_FAILED", message: "本地只读查询未能完成。" } }) }] };
      }
    };
    if (key.access === "basic") {
      server.registerTool("product_sku_brief", {
        description: "读取已授权项目中指定 SKU 的本地商品摘要。",
        inputSchema: z.object({ sku: z.string().trim().min(1).max(256) }).strict(),
      }, async ({ sku }) => callBasic({ name: "product_sku_brief", args: { sku } }));
      server.registerTool("edm_candidates", {
        description: "读取已授权项目中的 EDM 候选；默认最多 20 项，上限 50 项。",
        inputSchema: z.object({ limit: z.number().int().min(1).max(50).optional() }).strict(),
      }, async ({ limit }) => callBasic({ name: "edm_candidates", args: { limit: limit ?? 20 } }));
      server.registerTool("seo_page_brief", {
        description: "精确读取已授权项目中已索引 URL 的 SEO 摘要，不访问外网。",
        inputSchema: z.object({ url: z.string().url().max(2048) }).strict(),
      }, async ({ url }) => callBasic({ name: "seo_page_brief", args: { url } }));
    } else {
      server.registerTool("project_overview", {
        description: "读取已授权项目的只读摘要与数据健康信息。",
        inputSchema: projectOverviewSchema,
      }, async () => callOperations({ name: "project_overview", args: {} }));
      server.registerTool("product_search", {
        description: "按条件搜索已授权项目的商品；先筛选后分页。",
        inputSchema: productSearchSchema,
      }, async (args) => callOperations({ name: "product_search", args: productSearchSchema.parse(args) }));
      server.registerTool("inventory_changes", {
        description: "读取已保存的库存变化事件，不触发库存刷新。",
        inputSchema: inventoryChangesSchema,
      }, async (args) => callOperations({ name: "inventory_changes", args: inventoryChangesSchema.parse(args) }));
      server.registerTool("erp_products", {
        description: "按当前 ERP 连接范围读取已保存的匹配结果，不同步 ERP。",
        inputSchema: erpProductsSchema,
      }, async (args) => callOperations({ name: "erp_products", args: erpProductsSchema.parse(args) }));
      server.registerTool("ga4_report", {
        description: "读取当前项目已保存的 GA4 聚合数据。",
        inputSchema: ga4ReportSchema,
      }, async (args) => callOperations({ name: "ga4_report", args: ga4ReportSchema.parse(args) }));
      server.registerTool("gsc_report", {
        description: "读取当前项目所选 Search Console property 的已保存报告。",
        inputSchema: gscReportSchema,
      }, async (args) => callOperations({ name: "gsc_report", args: gscReportSchema.parse(args) }));
      server.registerTool("seo_issues", {
        description: "读取已保存的 SEO 问题。",
        inputSchema: seoIssuesSchema,
      }, async (args) => callOperations({ name: "seo_issues", args: seoIssuesSchema.parse(args) }));
      server.registerTool("edm_history", {
        description: "读取已记录的 EDM 活动历史。",
        inputSchema: edmHistorySchema,
      }, async (args) => callOperations({ name: "edm_history", args: edmHistorySchema.parse(args) }));
      server.registerTool("content_search", {
        description: "搜索已保存的博客索引或关键词数据。",
        inputSchema: contentSearchSchema,
      }, async (args) => callOperations({ name: "content_search", args: contentSearchSchema.parse(args) }));
      server.registerTool("todo_brief", {
        description: "读取已保存的每日或每周待办摘要；不是实时扫描。",
        inputSchema: todoBriefSchema,
      }, async (args) => callOperations({ name: "todo_brief", args: todoBriefSchema.parse(args) }));
      server.registerTool("product_sku_brief", {
        description: "读取指定 SKU 的增强本地商品摘要。",
        inputSchema: productSkuBriefSchema,
      }, async (args) => callOperations({ name: "product_sku_brief", args: productSkuBriefSchema.parse(args) }));
      server.registerTool("edm_candidates", {
        description: "读取可筛选、分页的 EDM 商品候选；每页最多 50 项。",
        inputSchema: edmCandidatesOperationsSchema,
      }, async (args) => callOperations({ name: "edm_candidates", args: edmCandidatesOperationsSchema.parse(args) }));
      server.registerTool("seo_page_brief", {
        description: "精确读取指定已索引 URL 的增强 SEO 摘要，不访问外网。",
        inputSchema: seoPageBriefSchema,
      }, async (args) => callOperations({ name: "seo_page_brief", args: seoPageBriefSchema.parse(args) }));
    }

    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
      maxRequestBodySize: MAX_REQUEST_BODY_BYTES,
    });
    await server.connect(transport);
    return transport.handleRequest(request);
  }

  return {
    status,
    async start(input: McpHostStartInput): Promise<McpHostStatus> {
      const protocol = input.protocol === undefined ? "http" : input.protocol;
      if (protocol !== "http" && protocol !== "https") throw new McpHostError("INVALID_INPUT");
      if (running) {
        if (running.address === input.address && running.port === input.port && running.protocol === protocol) return status();
        throw new McpHostError("HOST_ALREADY_RUNNING");
      }
      if (!isAllowedMcpHostAddress(input.address) || !getAddresses().includes(input.address) || !isPort(input.port)) {
        throw new McpHostError("INVALID_INPUT");
      }

      const certificate = await mutateVault(async (value) => {
        let selected: McpHostCertificate | null = null;
        if (protocol === "https") {
          selected = value.certificates[input.address] ?? await (options.generateCertificate ?? createMcpHostCertificate)(input.address);
          value.certificates[input.address] = selected;
        }
        value.lastAddress = input.address;
        value.lastPort = input.port;
        value.lastProtocol = protocol;
        return { value, result: selected };
      });
      const expectedHost = `${input.address}:${input.port}`;
      const listener = listenerFactory(certificate, expectedHost, (request) => handleRequest(request, expectedHost, protocol), protocol);
      try {
        await listener.listen(input.address, input.port);
      } catch {
        try { await listener.close(); } catch { /* listener may not have bound */ }
        throw new McpHostError("HOST_START_FAILED");
      }
      running = { address: input.address, port: input.port, protocol, certificate, listener };
      return status();
    },
    async stop(): Promise<McpHostStatus> {
      const current = running;
      if (current) {
        await current.listener.close();
        running = null;
      }
      return status();
    },
    async createKey(input: { label: string; projectId: ProjectId; access?: McpHostAccess }): Promise<McpHostCreateKeyResultWithAccess> {
      const label = input.label.trim();
      const access = input.access ?? "basic";
      if (!label || label.length > 80 || typeof input.projectId !== "string" || !input.projectId.trim() ||
          (access !== "basic" && access !== "operations")) {
        throw new McpHostError("INVALID_INPUT");
      }
      if (access === "operations" && !options.readOperationsTool) throw new McpHostError("OPERATIONS_UNAVAILABLE");
      let identity: string;
      try {
        identity = await projectPathIdentity(await options.resolveProject(input.projectId), platform);
      } catch {
        throw new McpHostError("PROJECT_NOT_FOUND");
      }
      const token = randomBytes(32).toString("base64url");
      const key: PublicMcpHostKey = { id: randomUUID(), label, projectId: input.projectId, createdAt: new Date().toISOString(), access };
      await mutateVault((value) => {
        value.keys.push({ ...key, tokenSha256: fingerprint(token), projectPathSha256: identity });
        return { value, result: undefined };
      });
      return { key, token };
    },
    async revokeKey(id: string): Promise<void> {
      if (!id.trim()) throw new McpHostError("INVALID_INPUT");
      await mutateVault((value) => {
        value.keys = value.keys.filter((key) => key.id !== id);
        return { value, result: undefined };
      });
    },
  };
}

export type McpHostService = ReturnType<typeof createMcpHostService>;
