import { X509Certificate } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectId } from "@siteindex/shared";
import {
  createMcpHostCertificate,
  createMcpHostService,
  isAllowedMcpHostAddress,
  validateMcpHostRequestTarget,
  type McpHostProtocol,
  type McpHostOperationsToolCall,
  type McpHostService,
} from "./mcp-host-service.js";

const PROJECT_ID = "synthetic-project" as ProjectId;
const ADDRESS = "192.168.77.5";
const PORT = 18443;
const EXPECTED_HOST = `${ADDRESS}:${PORT}`;

let root: string;
let projectPath: string;
let service: McpHostService;
let handler: ((request: Request) => Promise<Response>) | null;
let listenerProtocol: McpHostProtocol;
let calls: Array<{ projectId: ProjectId; name: string; args: unknown }>;
let generateCertificate: ReturnType<typeof vi.fn>;

function fakeSafeStorage() {
  return {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (value: string) => Buffer.from(`synthetic-encrypted:${value}`, "utf8"),
    decryptStringAsync: async (value: Buffer) => ({ result: value.toString("utf8").slice("synthetic-encrypted:".length), shouldReEncrypt: false }),
  };
}

function createService(
  vaultPath: string,
  resolveProject: () => string = () => projectPath,
  readOperationsTool?: (projectId: ProjectId, call: McpHostOperationsToolCall, context: { projectPath: string }) => Promise<unknown>,
) {
  return createMcpHostService({
    vaultPath,
    appVersion: "synthetic-version",
    safeStorage: fakeSafeStorage(),
    resolveProject: () => resolveProject(),
    getLocalIPv4Addresses: () => [ADDRESS, "100.64.8.2", "203.0.113.9"],
    generateCertificate,
    readTool: async (projectId, call) => {
      calls.push({ projectId, name: call.name, args: call.args });
      return { data: { synthetic: true }, metadata: { collected_at: "2026-12-01T00:00:00Z", quality: "complete", missing_fields: [] } };
    },
    ...(readOperationsTool ? { readOperationsTool } : {}),
    createListener: (certificate, host, requestHandler, protocol) => {
      expect(host).toBe(EXPECTED_HOST);
      listenerProtocol = protocol;
      if (protocol === "http") expect(certificate).toBeNull();
      if (protocol === "https") expect(certificate?.certificatePem).toContain("synthetic-public-");
      handler = requestHandler;
      return {
        listen: async (address, port) => {
          expect(address).toBe(ADDRESS);
          expect(port).toBe(PORT);
        },
        close: async () => { handler = null; },
      };
    },
  });
}

async function postRequest(token: string, body: unknown, overrides: Record<string, string> = {}) {
  if (!handler) throw new Error("synthetic listener was not started");
  return handler(new Request(`${listenerProtocol}://${EXPECTED_HOST}/mcp`, {
    method: "POST",
    headers: {
      host: EXPECTED_HOST,
      origin: `${listenerProtocol}://${EXPECTED_HOST}`,
      authorization: `Bearer ${token}`,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      "mcp-protocol-version": "2025-03-26",
      ...overrides,
    },
    body: JSON.stringify(body),
  }));
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "siteindex-mcp-host-synthetic-"));
  projectPath = path.join(root, "project-one");
  const alternatePath = path.join(root, "project-two");
  await mkdir(projectPath);
  await mkdir(alternatePath);
  handler = null;
  listenerProtocol = "http";
  calls = [];
  generateCertificate = vi.fn(async (address: string) => ({
    privateKeyPem: `synthetic-private-${address}`,
    certificatePem: `synthetic-public-${address}`,
  }));
  service = createService(path.join(root, "mcp-host.vault.json"));
});

afterEach(async () => {
  handler = null;
  await rm(root, { recursive: true, force: true });
});

describe("MCP host service", () => {
  it("does not access local storage, certificates, or network interfaces until explicitly used", () => {
    const safeStorage = {
      isAsyncEncryptionAvailable: vi.fn(async () => false),
      encryptStringAsync: vi.fn(async () => Buffer.alloc(0)),
      decryptStringAsync: vi.fn(async () => ({ result: "", shouldReEncrypt: false })),
    };
    const getLocalIPv4Addresses = vi.fn(() => [] as string[]);
    const generateCertificate = vi.fn(async () => ({ privateKeyPem: "", certificatePem: "" }));
    const createListener = vi.fn(() => ({ listen: async () => undefined, close: async () => undefined }));

    expect(() => createMcpHostService({
      vaultPath: path.join(root, "mcp-host.vault.json"),
      appVersion: "synthetic-version",
      safeStorage,
      resolveProject: () => projectPath,
      readTool: async () => null,
      getLocalIPv4Addresses,
      generateCertificate,
      createListener,
    })).not.toThrow();
    expect(safeStorage.isAsyncEncryptionAvailable).not.toHaveBeenCalled();
    expect(getLocalIPv4Addresses).not.toHaveBeenCalled();
    expect(generateCertificate).not.toHaveBeenCalled();
    expect(createListener).not.toHaveBeenCalled();
  });

  it("allows only private and CGNAT IPv4 addresses", () => {
    expect(isAllowedMcpHostAddress("10.4.1.2")).toBe(true);
    expect(isAllowedMcpHostAddress("172.31.1.2")).toBe(true);
    expect(isAllowedMcpHostAddress("192.168.77.5")).toBe(true);
    expect(isAllowedMcpHostAddress("100.64.8.2")).toBe(true);
    expect(isAllowedMcpHostAddress("127.0.0.1")).toBe(false);
    expect(isAllowedMcpHostAddress("203.0.113.9")).toBe(false);
    expect(isAllowedMcpHostAddress("0.0.0.0")).toBe(false);
  });

  it("statically rejects unexpected methods, hosts, origins, and paths before Request construction", () => {
    expect(validateMcpHostRequestTarget("POST", "/mcp", EXPECTED_HOST, undefined, EXPECTED_HOST)).toMatchObject({ ok: true });
    expect(validateMcpHostRequestTarget("PUT", "/mcp", EXPECTED_HOST, undefined, EXPECTED_HOST)).toMatchObject({ ok: false, status: 405 });
    expect(validateMcpHostRequestTarget("POST", "/other", EXPECTED_HOST, undefined, EXPECTED_HOST)).toMatchObject({ ok: false, status: 404 });
    expect(validateMcpHostRequestTarget("POST", "http://203.0.113.9/mcp", EXPECTED_HOST, undefined, EXPECTED_HOST)).toMatchObject({ ok: false, status: 404 });
    expect(validateMcpHostRequestTarget("POST", "/mcp", "203.0.113.9:18443", undefined, EXPECTED_HOST)).toMatchObject({ ok: false, status: 403 });
    expect(validateMcpHostRequestTarget("POST", "/mcp", EXPECTED_HOST, "https://other.example.test", EXPECTED_HOST)).toMatchObject({ ok: false, status: 403 });
    expect(validateMcpHostRequestTarget("POST", "http://[bad/mcp", EXPECTED_HOST, undefined, EXPECTED_HOST)).toMatchObject({ ok: false, status: 400 });
  });

  it("creates a SAN certificate for a synthetic IP address", async () => {
    const certificate = await createMcpHostCertificate(ADDRESS);
    const parsed = new X509Certificate(certificate.certificatePem);
    expect(parsed.subjectAltName).toContain(`IP Address:${ADDRESS}`);
    expect(certificate.privateKeyPem).toContain("PRIVATE KEY");
  });

  it("binds an authorization to one project path and exposes only the certificate", async () => {
    const created = await service.createKey({ label: "Synthetic agent", projectId: PROJECT_ID });
    const vaultText = await readFile(path.join(root, "mcp-host.vault.json"), "utf8");
    expect(vaultText).not.toContain(created.token);
    const started = await service.start({ address: ADDRESS, port: PORT, protocol: "https" });
    expect(started).toMatchObject({
      endpoint: `https://${EXPECTED_HOST}/mcp`,
      certificatePem: `synthetic-public-${ADDRESS}`,
      keys: [created.key],
    });
    expect(JSON.stringify(started)).not.toContain("synthetic-private");
    expect(await readFile(path.join(root, "mcp-host.vault.json"), "utf8")).not.toContain("synthetic-private");

    const unauthorized = await postRequest("invalid-token-synthetic-123456789012345678901", { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(unauthorized.status).toBe(401);
    const wrongOrigin = await postRequest(created.token, { jsonrpc: "2.0", id: 2, method: "tools/list" }, { origin: "https://other.example.test" });
    expect(wrongOrigin.status).toBe(403);
    const wrongHost = await postRequest(created.token, { jsonrpc: "2.0", id: 3, method: "tools/list" }, { host: "203.0.113.9:18443" });
    expect(wrongHost.status).toBe(403);

    const initialize = await postRequest(created.token, {
      jsonrpc: "2.0",
      id: 4,
      method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "synthetic-client", version: "1" } },
    });
    expect(initialize.status).toBe(200);
    expect(await initialize.json()).toMatchObject({ result: { serverInfo: { name: "siteindex", version: "synthetic-version" } } });
    const toolList = await postRequest(created.token, { jsonrpc: "2.0", id: 5, method: "tools/list" });
    const toolListBody = await toolList.json() as { result?: { tools?: Array<{ name: string }> } };
    expect(toolList.status).toBe(200);
    expect(toolListBody.result?.tools?.map((tool) => tool.name).sort()).toEqual([
      "edm_candidates", "product_sku_brief", "seo_page_brief",
    ]);
    const toolCall = await postRequest(created.token, {
      jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "product_sku_brief", arguments: { sku: "SYN-001" } },
    });
    const toolCallText = JSON.stringify(await toolCall.json());
    expect(toolCall.status).toBe(200);
    expect(toolCallText).toContain("collected_at");
    expect(calls).toEqual([{ projectId: PROJECT_ID, name: "product_sku_brief", args: { sku: "SYN-001" } }]);
    const edmCall = await postRequest(created.token, {
      jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "edm_candidates", arguments: {} },
    });
    expect(edmCall.status).toBe(200);
    expect(calls[1]).toEqual({ projectId: PROJECT_ID, name: "edm_candidates", args: { limit: 20 } });
    const oversize = await postRequest(created.token, {
      jsonrpc: "2.0", id: 8, method: "tools/list", params: { padding: "x".repeat(65 * 1024) },
    });
    expect(oversize.status).toBe(413);
    const invalidLimit = await postRequest(created.token, {
      jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "edm_candidates", arguments: { limit: 51 } },
    });
    expect(invalidLimit.status).toBe(200);
    expect(calls).toHaveLength(2);

    const movedPath = path.join(root, "project-two");
    const movedService = createService(path.join(root, "mcp-host.vault.json"), () => movedPath);
    await movedService.start({ address: ADDRESS, port: PORT, protocol: "https" });
    const stale = await postRequest(created.token, { jsonrpc: "2.0", id: 7, method: "tools/list" });
    expect(stale.status).toBe(403);
    await movedService.stop();
    const stopped = await service.stop();
    expect(stopped).toMatchObject({ endpoint: null, keys: [created.key], certificatePem: `synthetic-public-${ADDRESS}` });
    expect(handler).toBeNull();
  });

  it("keeps a legacy key without access at basic scope", async () => {
    const created = await service.createKey({ label: "Synthetic legacy agent", projectId: PROJECT_ID });
    expect(created.key.access).toBe("basic");
    const vaultPath = path.join(root, "mcp-host.vault.json");
    const envelope = JSON.parse(await readFile(vaultPath, "utf8")) as { ciphertext: string };
    const clearText = Buffer.from(envelope.ciphertext, "base64").toString("utf8").slice("synthetic-encrypted:".length);
    const legacyVault = JSON.parse(clearText) as { keys: Array<Record<string, unknown>> };
    delete legacyVault.keys[0]?.access;
    const ciphertext = Buffer.from(`synthetic-encrypted:${JSON.stringify(legacyVault)}`, "utf8").toString("base64");
    await writeFile(vaultPath, JSON.stringify({ version: 1, ciphertext }), "utf8");

    const legacyService = createService(vaultPath);
    expect((await legacyService.status()).keys).toEqual([{ ...created.key, access: "basic" }]);
    await legacyService.start({ address: ADDRESS, port: PORT });
    const tools = await postRequest(created.token, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect((await tools.json() as { result?: { tools?: Array<{ name: string }> } }).result?.tools?.map((tool) => tool.name).sort())
      .toEqual(["edm_candidates", "product_sku_brief", "seo_page_brief"]);
    await legacyService.stop();
  });

  it("exposes strict operations schemas only for an explicitly authorized key", async () => {
    const operationsCalls: Array<{ projectId: ProjectId; call: McpHostOperationsToolCall; projectPath: string }> = [];
    const readOperationsTool = vi.fn(async (projectId: ProjectId, call: McpHostOperationsToolCall, context: { projectPath: string }) => {
      operationsCalls.push({ projectId, call, projectPath: context.projectPath });
      return { data: { synthetic: true }, metadata: { collected_at: "2026-12-01T00:00:00Z", quality: "complete", missing_fields: [] } };
    });
    const operationsService = createService(path.join(root, "operations.vault.json"), () => projectPath, readOperationsTool);
    const created = await operationsService.createKey({ label: "Synthetic operations", projectId: PROJECT_ID, access: "operations" });
    expect(created.key.access).toBe("operations");
    expect((await operationsService.status()).keys).toEqual([created.key]);
    await operationsService.start({ address: ADDRESS, port: PORT });
    const list = await postRequest(created.token, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    const names = (await list.json() as { result?: { tools?: Array<{ name: string }> } }).result?.tools?.map((tool) => tool.name).sort();
    expect(names).toEqual([
      "content_search", "edm_candidates", "edm_history", "erp_products", "ga4_report", "gsc_report",
      "inventory_changes", "product_search", "product_sku_brief", "project_overview", "seo_issues", "seo_page_brief", "todo_brief",
    ]);

    const query = await postRequest(created.token, {
      jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "product_search", arguments: { stock: "in" } },
    });
    expect(query.status).toBe(200);
    expect(operationsCalls[0]).toEqual({
      projectId: PROJECT_ID,
      projectPath,
      call: { name: "product_search", args: { stock: "in", page: 1, limit: 20 } },
    });
    const brief = await postRequest(created.token, {
      jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "todo_brief", arguments: {} },
    });
    expect(brief.status).toBe(200);
    expect(operationsCalls[1]?.call).toEqual({ name: "todo_brief", args: { period: "daily" } });

    for (const argumentsValue of [
      { stock: "in", projectId: "other-project" },
      { stock: "in", access: "basic" },
      { price_min: 20, price_max: 10 },
      { limit: 51 },
    ]) {
      await postRequest(created.token, {
        jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "product_search", arguments: argumentsValue },
      });
    }
    const invalidDateRange = await postRequest(created.token, {
      jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "inventory_changes", arguments: { from: "2026-12-31", to: "2026-12-01" } },
    });
    expect(invalidDateRange.status).toBe(200);
    expect(operationsCalls).toHaveLength(2);
    expect(readOperationsTool).toHaveBeenCalledTimes(2);
    await operationsService.stop();
  });

  it("does not create an operations key before the Core query handler is available", async () => {
    await expect(service.createKey({ label: "Synthetic operations", projectId: PROJECT_ID, access: "operations" }))
      .rejects.toMatchObject({ code: "OPERATIONS_UNAVAILABLE" });
    expect((await service.status()).keys).toEqual([]);
  });

  it("reuses the certificate across restart and removes revoked grants", async () => {
    const created = await service.createKey({ label: "Synthetic agent", projectId: PROJECT_ID });
    await service.start({ address: ADDRESS, port: PORT, protocol: "https" });
    await service.stop();
    const restarted = createService(path.join(root, "mcp-host.vault.json"));
    const status = await restarted.start({ address: ADDRESS, port: PORT, protocol: "https" });
    expect(status.certificatePem).toBe(`synthetic-public-${ADDRESS}`);
    expect(generateCertificate).toHaveBeenCalledOnce();
    await restarted.revokeKey(created.key.id);
    expect((await restarted.status()).keys).toEqual([]);
    const rejectedAfterRevoke = await postRequest(created.token, { jsonrpc: "2.0", id: 10, method: "tools/list" });
    expect(rejectedAfterRevoke.status).toBe(401);
    await restarted.stop();
  });

  it("reads a pre-protocol HTTPS vault without changing its meaning", async () => {
    await service.start({ address: ADDRESS, port: PORT, protocol: "https" });
    await service.stop();
    const vaultPath = path.join(root, "mcp-host.vault.json");
    const envelope = JSON.parse(await readFile(vaultPath, "utf8")) as { ciphertext: string };
    const legacy = JSON.parse(Buffer.from(envelope.ciphertext, "base64").toString("utf8").slice("synthetic-encrypted:".length)) as Record<string, unknown>;
    delete legacy.lastProtocol;
    const ciphertext = Buffer.from(`synthetic-encrypted:${JSON.stringify(legacy)}`, "utf8").toString("base64");
    await writeFile(vaultPath, JSON.stringify({ version: 1, ciphertext }), "utf8");

    expect(await createService(vaultPath).status()).toMatchObject({ endpoint: null, certificatePem: `synthetic-public-${ADDRESS}` });
  });

  it("defaults to HTTP without generating a certificate and rejects scheme mismatches", async () => {
    const created = await service.createKey({ label: "Synthetic HTTP agent", projectId: PROJECT_ID });
    const started = await service.start({ address: ADDRESS, port: PORT });
    expect(started).toMatchObject({ endpoint: `http://${EXPECTED_HOST}/mcp`, certificatePem: null });
    expect(generateCertificate).not.toHaveBeenCalled();
    const initialized = await postRequest(created.token, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "synthetic-client", version: "1" } },
    });
    expect(initialized.status).toBe(200);
    const toolList = await postRequest(created.token, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect(toolList.status).toBe(200);
    const wrongScheme = await postRequest(created.token, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/list",
    }, { origin: `https://${EXPECTED_HOST}` });
    expect(wrongScheme.status).toBe(403);
    await expect(service.start({ address: ADDRESS, port: PORT, protocol: "https" })).rejects.toMatchObject({ code: "HOST_ALREADY_RUNNING" });
    expect(await service.stop()).toMatchObject({ endpoint: null, certificatePem: null });
    const https = await service.start({ address: ADDRESS, port: PORT, protocol: "https" });
    expect(https).toMatchObject({ endpoint: `https://${EXPECTED_HOST}/mcp`, certificatePem: `synthetic-public-${ADDRESS}` });
    await service.stop();
  });

  it("rejects public, loopback, and unregistered bind addresses without opening a listener", async () => {
    await expect(service.start({ address: "203.0.113.9", port: PORT })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(service.start({ address: "127.0.0.1", port: PORT })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(service.start({ address: "192.168.77.6", port: PORT })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(handler).toBeNull();
  });
});
