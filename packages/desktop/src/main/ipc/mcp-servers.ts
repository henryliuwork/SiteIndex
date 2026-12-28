import type { SiteIndexError } from "@siteindex/shared";
import { desktopErrorLogEntry } from "../diagnostic-log.js";
import { settingsIpcError } from "../error-detail.js";
import type { IpcHandlerImplementations } from "../ipc-registry.js";
import type { IpcContext } from "./context.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalidInput(message = "MCP 服务参数无效。"): SiteIndexError {
  return { code: "CONFIG_INVALID", message };
}

export function createMcpServersHandlers(context: IpcContext): IpcHandlerImplementations {
  const service = context.mcpServers;
  if (!service) return {};

  const handlers: IpcHandlerImplementations = {
    "mcpServers.list": (id) => context.withProject(id, (projectId) => service.list(projectId)),
    "mcpServers.getJson": (id, name) => {
      if (typeof name !== "string" || !name.trim()) throw invalidInput("MCP 服务名称无效。");
      return context.withProject(id, (projectId) => service.getJson(projectId, name));
    },
    "mcpServers.upsertJson": (id, rawJson, options) => {
      if (typeof rawJson !== "string") throw invalidInput("请输入有效的 MCP 服务 JSON 配置。");
      if (
        options !== undefined &&
        (!isRecord(options) ||
          (options.previousName !== undefined && typeof options.previousName !== "string") ||
          Object.keys(options).some((key) => key !== "previousName"))
      ) {
        throw invalidInput();
      }
      const parsedOptions =
        isRecord(options) && typeof options.previousName === "string"
          ? { previousName: options.previousName }
          : undefined;
      return context.withProject(id, (projectId) => service.upsertJson(projectId, rawJson, parsedOptions));
    },
    "mcpServers.remove": (id, name) => {
      if (typeof name !== "string" || !name.trim()) throw invalidInput("MCP 服务名称无效。");
      return context.withProject(id, (projectId) => service.remove(projectId, name));
    },
    "mcpServers.test": (id, name) => {
      if (typeof name !== "string" || !name.trim()) throw invalidInput("MCP 服务名称无效。");
      return context.withProject(id, (projectId) => service.test(projectId, name));
    },
  };

  return Object.fromEntries(
    Object.entries(handlers).map(([operation, handler]) => [
      operation,
      async (...args: unknown[]) => {
        try {
          return await handler!(...args);
        } catch (error) {
          try {
            context.logError?.(desktopErrorLogEntry(operation, error));
          } catch {
            // Preserve original IPC error if logging fails.
          }
          throw settingsIpcError(operation, error);
        }
      },
    ]),
  ) as IpcHandlerImplementations;
}
