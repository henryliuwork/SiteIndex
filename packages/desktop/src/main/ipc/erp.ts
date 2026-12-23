import { readErpSnapshot, saveErpSnapshot } from "@siteindex/core";
import {
  isSiteIndexError,
  type ErpConfirmedMappingBatch,
  type ErpConnectInput,
  type ProjectId,
  type ErpSnapshot,
  type ErpScope,
  type SiteIndexError,
  type SiteIndexErrorCode,
} from "@siteindex/shared";
import { ErpCredentialVaultError, type ErpCredentialVault } from "../erp-credential-vault.js";
import { collectErpSnapshot, connectErp, ErpMcpError, type ErpFetch } from "../erp-mcp-client.js";
import type { IpcContext } from "./context.js";

function ipcError(code: SiteIndexErrorCode, message: string): Error & SiteIndexError {
  return Object.assign(new Error(message), { code });
}

function safeError(error: unknown): Error & SiteIndexError {
  if (error instanceof ErpMcpError) {
    if (error.code === "INVALID_INPUT" || error.code === "SCOPE_NOT_MATCHED" ||
        error.code === "SCOPE_AMBIGUOUS" || error.code === "NOT_CONNECTED") {
      return ipcError("CONFIG_INVALID", error.message);
    }
    return ipcError("UNKNOWN", error.message);
  }
  if (error instanceof ErpCredentialVaultError) {
    if (error.code === "INVALID_INPUT" || error.code === "NEEDS_REENTRY") {
      return ipcError("CONFIG_INVALID", error.code === "NEEDS_REENTRY"
        ? "ERP 凭据无法安全读取，请重新连接。"
        : "ERP 连接信息无效。");
    }
    if (error.code === "LOCAL_STORAGE_UNAVAILABLE") return ipcError("WRITE_FAILED", "无法安全保存 ERP 连接信息。");
    return ipcError("UNKNOWN", "本机加密服务不可用，无法读取或保存 ERP 连接信息。");
  }
  if (isSiteIndexError(error)) {
    switch (error.code) {
      case "PROJECT_NOT_FOUND": return ipcError("PROJECT_NOT_FOUND", "找不到指定项目。");
      case "PROJECT_CLOUD_SYNC_UNSUPPORTED": return ipcError("PROJECT_CLOUD_SYNC_UNSUPPORTED", "ERP 同步只支持本机项目目录。");
      case "PROJECT_UNREADABLE": return ipcError("PROJECT_UNREADABLE", "无法读取项目或 ERP 快照。");
      case "CONFIG_INVALID": return ipcError("CONFIG_INVALID", "ERP 配置或快照格式无效。");
      case "WRITE_FAILED": return ipcError("WRITE_FAILED", "无法保存 ERP 快照。");
      default: break;
    }
  }
  return ipcError("UNKNOWN", "ERP 操作失败，请检查连接状态后重试。");
}

async function safely<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    throw safeError(error);
  }
}

function sameScope(left: unknown, right: ErpScope): boolean {
  if (typeof left !== "object" || left === null || Array.isArray(left)) return false;
  return "brand" in left && "shop" in left && "country" in left &&
    left.brand === right.brand && left.shop === right.shop && left.country === right.country;
}

export async function readScopedErpSnapshot(
  projectPath: string,
  projectId: ProjectId,
  vault: Pick<ErpCredentialVault, "getForProject">,
): Promise<ErpSnapshot | null> {
  const connection = await vault.getForProject(projectId);
  if (!connection) return null;
  const snapshot = await readErpSnapshot(projectPath);
  return snapshot && sameScope(snapshot.scope, connection.scope) ? snapshot : null;
}

function isConfirmationBatch(value: unknown): value is ErpConfirmedMappingBatch {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  if (!("scope" in value) || !("mappings" in value) || !Array.isArray(value.mappings)) return false;
  const scope = value.scope;
  if (typeof scope !== "object" || scope === null || Array.isArray(scope)) return false;
  if (!("brand" in scope) || typeof scope.brand !== "string" ||
      !("shop" in scope) || typeof scope.shop !== "string" ||
      !("country" in scope) || typeof scope.country !== "string") return false;
  return value.mappings.every((mapping) => {
    if (typeof mapping !== "object" || mapping === null || Array.isArray(mapping)) return false;
    return "website_sku" in mapping && typeof mapping.website_sku === "string" &&
      "erp_sku" in mapping && typeof mapping.erp_sku === "string";
  });
}

async function withLocalProject<T>(context: IpcContext, value: unknown, callback: (id: ProjectId, projectPath: string) => Promise<T>): Promise<T> {
  return context.withProject(value, async (id) => {
    const projectPath = context.projects.resolveProject(id);
    await context.assertProjectStorageLocal(projectPath);
    return callback(id, projectPath);
  });
}

export function createErpHandlers(context: IpcContext, fetcher?: ErpFetch) {
  return {
    "erp.status": (id: unknown) => safely(() => withLocalProject(context, id, (projectId) =>
      context.erpCredentialVault.status(projectId))),

    "erp.connect": (id: unknown, input: unknown) => safely(() => withLocalProject(context, id, (projectId) =>
      connectErp({
        projectId,
        input: input as ErpConnectInput,
        vault: context.erpCredentialVault,
        clientVersion: context.clientVersion,
        fetcher,
      }))),

    "erp.sync": (id: unknown, rawConfirmationBatch?: unknown) => safely(() => withLocalProject(context, id, async (projectId, projectPath) => {
      if (rawConfirmationBatch !== undefined && !isConfirmationBatch(rawConfirmationBatch)) {
        throw new ErpMcpError("INVALID_INPUT");
      }
      const confirmationBatch = rawConfirmationBatch;
      let syncVault: Pick<typeof context.erpCredentialVault, "getForProject"> = context.erpCredentialVault;
      if (confirmationBatch !== undefined) {
        const connection = await context.erpCredentialVault.getForProject(projectId);
        if (!connection) throw new ErpMcpError("NOT_CONNECTED");
        if (!sameScope(confirmationBatch.scope, connection.scope)) throw new ErpMcpError("SCOPE_NOT_MATCHED");
        syncVault = { getForProject: async (requestedId) => requestedId === projectId ? connection : null };
      }
      const project = await context.core.projects.get(projectId);
      const draft = await collectErpSnapshot({
        projectId,
        timeZone: project.config.timezone ?? "UTC",
        vault: syncVault,
        clientVersion: context.clientVersion,
        fetcher,
      });
      if (confirmationBatch && !sameScope(confirmationBatch.scope, draft.scope)) {
        throw new ErpMcpError("SCOPE_NOT_MATCHED");
      }
      const input = confirmationBatch ? { ...draft, confirmationBatch } : draft;
      return saveErpSnapshot(projectPath, input);
    })),

    "erp.snapshot": (id: unknown) => safely(() => withLocalProject(context, id, async (projectId, projectPath) => {
      return readScopedErpSnapshot(projectPath, projectId, context.erpCredentialVault);
    })),
  };
}
