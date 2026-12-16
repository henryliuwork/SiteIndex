import { readErpSnapshot, saveErpSnapshot } from "@siteindex/core";
import { isSiteIndexError, type ErpConnectInput, type ErpScope, type SiteIndexError, type SiteIndexErrorCode } from "@siteindex/shared";
import { ErpCredentialVaultError } from "../erp-credential-vault.js";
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

function sameScope(left: ErpScope, right: ErpScope): boolean {
  return left.brand === right.brand && left.shop === right.shop && left.country === right.country;
}

async function withLocalProject<T>(context: IpcContext, value: unknown, callback: (id: string, projectPath: string) => Promise<T>): Promise<T> {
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

    "erp.sync": (id: unknown) => safely(() => withLocalProject(context, id, async (projectId, projectPath) => {
      const project = await context.core.projects.get(projectId);
      const draft = await collectErpSnapshot({
        projectId,
        timeZone: project.config.timezone ?? "UTC",
        vault: context.erpCredentialVault,
        clientVersion: context.clientVersion,
        fetcher,
      });
      return saveErpSnapshot(projectPath, draft);
    })),

    "erp.snapshot": (id: unknown) => safely(() => withLocalProject(context, id, async (projectId, projectPath) => {
      const connection = await context.erpCredentialVault.getForProject(projectId);
      if (!connection) return null;
      const snapshot = await readErpSnapshot(projectPath);
      return snapshot && sameScope(snapshot.scope, connection.scope) ? snapshot : null;
    })),
  };
}
