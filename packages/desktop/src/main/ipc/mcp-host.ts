import type { ProjectId, SiteIndexApi, SiteIndexError, SiteIndexErrorCode } from "@siteindex/shared";
import type { IpcHandlerImplementations } from "../ipc-registry.js";
import type { IpcContext } from "./context.js";
import type { McpHostProtocol, McpHostStartInput } from "../mcp-host-service.js";

type McpHostApi = NonNullable<SiteIndexApi["mcpHost"]>;
type McpHostAccess = NonNullable<Parameters<McpHostApi["createKey"]>[0]["access"]>;
type McpHostFailureCode =
  | "INVALID_INPUT"
  | "PROJECT_NOT_FOUND"
  | "ENCRYPTION_UNAVAILABLE"
  | "LOCAL_STORAGE_UNAVAILABLE"
  | "HOST_ALREADY_RUNNING"
  | "HOST_START_FAILED"
  | "OPERATIONS_UNAVAILABLE";

const HOST_FAILURES: Record<McpHostFailureCode, { code: SiteIndexErrorCode; message: string }> = {
  INVALID_INPUT: { code: "CONFIG_INVALID", message: "MCP 主机参数无效。" },
  PROJECT_NOT_FOUND: { code: "PROJECT_NOT_FOUND", message: "授权项目不存在或项目路径已变化。" },
  ENCRYPTION_UNAVAILABLE: { code: "UNKNOWN", message: "系统安全存储当前不可用。" },
  LOCAL_STORAGE_UNAVAILABLE: { code: "WRITE_FAILED", message: "MCP 主机本地配置无法读取或保存。" },
  HOST_ALREADY_RUNNING: { code: "CONFIG_INVALID", message: "MCP 主机已在其他地址运行，请先停止。" },
  HOST_START_FAILED: { code: "UNKNOWN", message: "MCP 主机无法启动，请检查地址与端口。" },
  OPERATIONS_UNAVAILABLE: { code: "UNKNOWN", message: "MCP operations 查询尚未接入。" },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalidInput(): SiteIndexError {
  return { code: "CONFIG_INVALID", message: "MCP 主机参数无效。" };
}

function mapHostError(error: unknown): unknown {
  if (!isRecord(error) || typeof error.code !== "string" || !Object.hasOwn(HOST_FAILURES, error.code)) return error;
  const failure = HOST_FAILURES[error.code as McpHostFailureCode];
  return { ...failure, detail: error.code } satisfies SiteIndexError;
}

async function invokeHost<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    throw mapHostError(error);
  }
}

export function createMcpHostHandlers(context: IpcContext): IpcHandlerImplementations {
  const host = context.mcpHost;
  if (!host) return {};

  return {
    "mcpHost.status": () => invokeHost(() => host.status()),
    "mcpHost.start": (input) => {
      if (!isRecord(input) || typeof input.address !== "string" || !Number.isInteger(input.port) ||
        Number(input.port) < 1 || Number(input.port) > 65535 ||
        (input.protocol !== undefined && input.protocol !== "http" && input.protocol !== "https")) throw invalidInput();
      const startInput: McpHostStartInput = {
        address: input.address as string,
        port: input.port as number,
        ...(input.protocol === undefined ? {} : { protocol: input.protocol as McpHostProtocol }),
      };
      return invokeHost(() => host.start(startInput));
    },
    "mcpHost.stop": () => invokeHost(() => host.stop()),
    "mcpHost.createKey": (input) => {
      if (!isRecord(input) || typeof input.label !== "string" || typeof input.projectId !== "string" ||
          Object.keys(input).some((key) => !["label", "projectId", "access"].includes(key)) ||
          (input.access !== undefined && input.access !== "basic" && input.access !== "operations")) throw invalidInput();
      const access: McpHostAccess = input.access === "operations" ? "operations" : "basic";
      const createInput = { label: input.label, projectId: input.projectId as ProjectId, access };
      return invokeHost(() => host.createKey(createInput));
    },
    "mcpHost.revokeKey": (id) => {
      if (typeof id !== "string" || !id.trim()) throw invalidInput();
      return invokeHost(() => host.revokeKey(id));
    },
  };
}
