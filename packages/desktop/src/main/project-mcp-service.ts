import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import type {
  ISODateTime,
  ProjectId,
  ProjectMcpServerSummary,
  ProjectMcpTestResult,
  ProjectMcpTestSnapshot,
  ProjectMcpTransport,
  SiteIndexApi,
  SiteIndexError,
} from "@siteindex/shared";
import {
  resolveWordPressCredentialDirectory,
  type SafeStorageAdapter,
} from "./wordpress-credential-vault.js";

const VAULT_FILE_PREFIX = "project-mcp-";
const VAULT_FILE_SUFFIX = ".vault.json";
const VAULT_FORMAT_VERSION = 1;
const MCP_PROTOCOL_VERSION = "2025-03-26";
const DEFAULT_CLIENT_VERSION = "1.10.0";
const DEFAULT_TEST_TIMEOUT_MS = 8_000;
const MAX_RAW_JSON_LENGTH = 256 * 1024;
const MAX_SERVER_NAME_LENGTH = 64;

const SENSITIVE_NAME_PATTERN =
  /(?:token|key|secret|password|passwd|auth|authorization|bearer|credential|pat|jwt|session|cookie|sig|signature)/iu;
const SENSITIVE_FLAG_PATTERN =
  /^-{1,2}(?:[a-z0-9_.-]*[-_.])?(?:token|key|secret|password|passwd|auth|authorization|bearer|credential|pat|apikey|jwt)$/iu;
const HTTP_HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u;
const WINDOWS_CMD_WRAPPERS = new Set(["npx", "npm", "pnpm", "yarn", "corepack"]);

export interface StoredStdioMcpConfig {
  transport: "stdio";
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd?: string;
  disabled?: boolean;
}

export interface StoredRemoteMcpConfig {
  transport: "http" | "sse";
  url: string;
  headers: Record<string, string>;
  explicitType?: "http" | "sse";
  disabled?: boolean;
}

export type StoredMcpServerConfig = StoredStdioMcpConfig | StoredRemoteMcpConfig;

interface StoredMcpServerEntry {
  config: StoredMcpServerConfig;
  updated_at: ISODateTime;
  last_test?: ProjectMcpTestSnapshot | null;
}

interface StoredProjectMcpVault {
  version: 1;
  projectId: string;
  servers: Record<string, StoredMcpServerEntry>;
}

export interface ProjectMcpSpawnedProcess {
  readonly pid?: number;
  readonly exitCode: number | null;
  readonly killed?: boolean;
  readonly stdin: Writable | null;
  readonly stdout: Readable | null;
  readonly stderr: Readable | null;
  kill(signal?: NodeJS.Signals | number): boolean;
  on(event: "error", listener: (error: Error) => void): this;
  on(event: "close" | "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  once(event: "error", listener: (error: Error) => void): this;
  once(event: "close" | "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
}

export interface ProjectMcpSpawnOptions {
  cwd?: string;
  env: NodeJS.ProcessEnv;
  windowsHide: true;
}

export type ProjectMcpSpawner = (
  command: string,
  args: readonly string[],
  options: ProjectMcpSpawnOptions,
) => ProjectMcpSpawnedProcess;

export type ProjectMcpFetcher = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface ProjectMcpServiceOptions {
  platform: NodeJS.Platform;
  localAppData?: string;
  homeDirectory: string;
  safeStorage: SafeStorageAdapter;
  clientVersion?: string;
  directoryOverride?: string;
  fetcher?: ProjectMcpFetcher;
  spawner?: ProjectMcpSpawner;
  testTimeoutMs?: number;
  now?: () => Date;
}

export type ProjectMcpService = NonNullable<SiteIndexApi["mcpServers"]>;

function mcpError(code: SiteIndexError["code"], message: string, detail?: string): SiteIndexError {
  return {
    code,
    message,
    ...(detail ? { detail } : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMissingFile(error: unknown): boolean {
  return isRecord(error) && error.code === "ENOENT";
}

function validateProjectId(projectId: unknown): ProjectId {
  if (typeof projectId !== "string" || !projectId.trim() || projectId.length > 256) {
    throw mcpError("PROJECT_NOT_FOUND", "项目标识无效。");
  }
  return projectId.trim() as ProjectId;
}

function validateServerName(rawName: unknown): string {
  if (typeof rawName !== "string") {
    throw mcpError("CONFIG_INVALID", "MCP 服务名称必须是非空字符串。");
  }
  const name = rawName.trim();
  if (
    !name ||
    name.length > MAX_SERVER_NAME_LENGTH ||
    name === "." ||
    name === ".." ||
    /[\\/]/u.test(name) ||
    /[\u0000-\u001f]/u.test(name)
  ) {
    throw mcpError(
      "CONFIG_INVALID",
      `MCP 服务名称无效：不能为空、不能超过 ${MAX_SERVER_NAME_LENGTH} 个字符，且不能包含路径分隔符。`,
    );
  }
  return name;
}

function parseStringMap(
  value: unknown,
  serverName: string,
  fieldLabel: "env" | "headers",
): Record<string, string> {
  if (value === undefined) return {};
  if (!isRecord(value)) {
    throw mcpError("CONFIG_INVALID", `MCP 服务 "${serverName}" 的 ${fieldLabel} 必须是字符串键值对对象。`);
  }
  const result: Record<string, string> = {};
  for (const [rawKey, rawVal] of Object.entries(value)) {
    const key = rawKey.trim();
    if (!key || typeof rawVal !== "string" || rawVal.includes("\0")) {
      throw mcpError("CONFIG_INVALID", `MCP 服务 "${serverName}" 的 ${fieldLabel} 键值必须为有效字符串。`);
    }
    if (fieldLabel === "env" && (key.includes("=") || key.includes("\0"))) {
      throw mcpError("CONFIG_INVALID", `MCP 服务 "${serverName}" 的环境变量名 "${key}" 无效。`);
    }
    if (fieldLabel === "headers" && (!HTTP_HEADER_NAME_PATTERN.test(key) || /[\r\n]/u.test(rawVal))) {
      throw mcpError("CONFIG_INVALID", `MCP 服务 "${serverName}" 的请求头 "${key}" 格式无效。`);
    }
    result[key] = rawVal;
  }
  return result;
}

function parseSingleServerConfig(serverName: string, rawConfig: unknown): StoredMcpServerConfig {
  if (!isRecord(rawConfig)) {
    throw mcpError("CONFIG_INVALID", `MCP 服务 "${serverName}" 的配置必须是 JSON 对象。`);
  }
  if (rawConfig.disabled !== undefined && typeof rawConfig.disabled !== "boolean") {
    throw mcpError("CONFIG_INVALID", `MCP 服务 "${serverName}" 的 disabled 字段必须是布尔值。`);
  }
  if (rawConfig.command !== undefined && rawConfig.url !== undefined) {
    throw mcpError("CONFIG_INVALID", `MCP 服务 "${serverName}" 不能同时配置 command 与 url。`);
  }

  const rawType = rawConfig.type;
  if (rawType !== undefined && rawType !== "stdio" && rawType !== "http" && rawType !== "sse") {
    throw mcpError("CONFIG_INVALID", `MCP 服务 "${serverName}" 的 type 仅支持 "stdio"、"http" 或 "sse"。`);
  }

  const hasStdio = rawConfig.command !== undefined || rawType === "stdio";
  const hasRemote = rawConfig.url !== undefined || rawType === "http" || rawType === "sse";

  if (hasStdio && !hasRemote) {
    if (rawConfig.url !== undefined || rawConfig.headers !== undefined) {
      throw mcpError("CONFIG_INVALID", `STDIO 模式的 MCP 服务 "${serverName}" 不能包含 url 或 headers。`);
    }
    if (typeof rawConfig.command !== "string" || !rawConfig.command.trim() || rawConfig.command.includes("\0")) {
      throw mcpError("CONFIG_INVALID", `MCP 服务 "${serverName}" 的 command 必须是非空字符串。`);
    }
    let args: string[] = [];
    if (rawConfig.args !== undefined) {
      if (
        !Array.isArray(rawConfig.args) ||
        !rawConfig.args.every((item): item is string => typeof item === "string" && !item.includes("\0"))
      ) {
        throw mcpError("CONFIG_INVALID", `MCP 服务 "${serverName}" 的 args 必须是字符串数组。`);
      }
      args = [...rawConfig.args];
    }
    let cwd: string | undefined;
    if (rawConfig.cwd !== undefined) {
      if (typeof rawConfig.cwd !== "string" || !rawConfig.cwd.trim() || rawConfig.cwd.includes("\0")) {
        throw mcpError("CONFIG_INVALID", `MCP 服务 "${serverName}" 的 cwd 必须是非空字符串。`);
      }
      cwd = rawConfig.cwd.trim();
    }
    const env = parseStringMap(rawConfig.env, serverName, "env");
    return {
      transport: "stdio",
      command: rawConfig.command.trim(),
      args,
      env,
      ...(cwd ? { cwd } : {}),
      ...(rawConfig.disabled ? { disabled: true } : {}),
    };
  }

  if (hasRemote && !hasStdio) {
    if (rawConfig.command !== undefined || rawConfig.args !== undefined || rawConfig.env !== undefined) {
      throw mcpError("CONFIG_INVALID", `HTTP/SSE 模式的 MCP 服务 "${serverName}" 不能包含 command、args 或 env。`);
    }
    if (typeof rawConfig.url !== "string" || !rawConfig.url.trim()) {
      throw mcpError("CONFIG_INVALID", `MCP 服务 "${serverName}" 的 url 必须是非空字符串。`);
    }
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawConfig.url.trim());
    } catch {
      throw mcpError("CONFIG_INVALID", `MCP 服务 "${serverName}" 的 url 不是合法的 http 或 https 地址。`);
    }
    if ((parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") || !parsedUrl.hostname) {
      throw mcpError("CONFIG_INVALID", `MCP 服务 "${serverName}" 的 url 必须使用 http: 或 https: 协议。`);
    }
    const headers = parseStringMap(rawConfig.headers, serverName, "headers");
    const explicitType = rawType === "http" || rawType === "sse" ? rawType : undefined;
    const transport: "http" | "sse" =
      explicitType ?? (/\/sse\/?$/iu.test(parsedUrl.pathname) ? "sse" : "http");
    return {
      transport,
      url: parsedUrl.toString(),
      headers,
      ...(explicitType ? { explicitType } : {}),
      ...(rawConfig.disabled ? { disabled: true } : {}),
    };
  }

  throw mcpError("CONFIG_INVALID", `MCP 服务 "${serverName}" 必须配置 command（STDIO）或 url（HTTP/SSE）。`);
}

export function parseMcpServersJson(rawJson: unknown): Array<{ name: string; config: StoredMcpServerConfig }> {
  if (typeof rawJson !== "string" || !rawJson.trim()) {
    throw mcpError("CONFIG_INVALID", "请输入有效的 MCP 服务 JSON 配置。");
  }
  if (rawJson.length > MAX_RAW_JSON_LENGTH) {
    throw mcpError("CONFIG_INVALID", "MCP 服务 JSON 配置体积超出限制。");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw mcpError("CONFIG_INVALID", "MCP 配置不是有效的 JSON 格式，请检查括号与引号。");
  }

  if (!isRecord(parsed)) {
    throw mcpError("CONFIG_INVALID", "MCP 配置顶层必须是 JSON 对象。");
  }

  let serversObject: Record<string, unknown>;
  if (Object.hasOwn(parsed, "mcpServers")) {
    if (!isRecord(parsed.mcpServers)) {
      throw mcpError("CONFIG_INVALID", "MCP 配置中的 mcpServers 字段必须是对象。");
    }
    serversObject = parsed.mcpServers;
  } else {
    if (
      typeof parsed.command === "string" ||
      typeof parsed.url === "string" ||
      Array.isArray(parsed.args)
    ) {
      throw mcpError(
        "CONFIG_INVALID",
        'MCP 配置缺少服务名称层级，请使用 { "mcpServers": { "服务名": { ... } } } 格式。',
      );
    }
    serversObject = parsed;
  }

  const rawEntries = Object.entries(serversObject);
  if (rawEntries.length === 0) {
    throw mcpError("CONFIG_INVALID", "MCP 配置中至少需要包含一个服务条目。");
  }

  const seenNames = new Set<string>();
  const entries: Array<{ name: string; config: StoredMcpServerConfig }> = [];
  for (const [rawName, rawValue] of rawEntries) {
    const name = validateServerName(rawName);
    if (seenNames.has(name)) {
      throw mcpError("CONFIG_INVALID", `MCP 配置中存在重复的服务名称 "${name}"。`);
    }
    seenNames.add(name);
    entries.push({ name, config: parseSingleServerConfig(name, rawValue) });
  }
  return entries;
}

function collectSecretValues(config: StoredMcpServerConfig): string[] {
  const candidates = new Set<string>();
  const addCandidate = (value: string) => {
    const trimmed = value.trim();
    if (trimmed.length >= 3) candidates.add(trimmed);
    const bearerMatch = /^(?:Bearer|Basic|Token)\s+(\S+)$/iu.exec(trimmed);
    if (bearerMatch?.[1] && bearerMatch[1].length >= 3) {
      candidates.add(bearerMatch[1]);
    }
  };

  if (config.transport === "stdio") {
    for (const value of Object.values(config.env)) addCandidate(value);
    for (let index = 0; index < config.args.length; index += 1) {
      const arg = config.args[index]!;
      const eqMatch = /^(-{0,2}[A-Za-z0-9_.-]+)=(.+)$/su.exec(arg);
      if (eqMatch && SENSITIVE_NAME_PATTERN.test(eqMatch[1]!)) {
        addCandidate(eqMatch[2]!);
        continue;
      }
      if (SENSITIVE_FLAG_PATTERN.test(arg) && index + 1 < config.args.length) {
        addCandidate(config.args[index + 1]!);
        index += 1;
      }
    }
  } else {
    for (const value of Object.values(config.headers)) addCandidate(value);
    try {
      const url = new URL(config.url);
      if (url.username) addCandidate(decodeURIComponent(url.username));
      if (url.password) addCandidate(decodeURIComponent(url.password));
      for (const [key, val] of url.searchParams.entries()) {
        if (SENSITIVE_NAME_PATTERN.test(key)) addCandidate(val);
      }
    } catch {
      // Validated at save time.
    }
  }

  return [...candidates].sort((left, right) => right.length - left.length);
}

export function redactMcpText(text: string, secretValues: readonly string[]): string {
  let output = text;
  for (const secret of secretValues) {
    if (secret && output.includes(secret)) {
      output = output.split(secret).join("[redacted]");
    }
  }
  return output
    .replace(/\b(?:authorization|proxy-authorization)\s*:\s*[^\r\n,;]+/giu, "Authorization: [redacted]")
    .replace(/\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{4,}/giu, "[redacted]")
    .replace(
      /\b([A-Za-z0-9_.-]*(?:token|key|secret|password|passwd|credential|auth)[A-Za-z0-9_.-]*)\s*([:=])\s*([^\s,&;"']+)/giu,
      "$1$2[redacted]",
    );
}

export function sanitizeMcpUrlTarget(rawUrl: string, secretValues: readonly string[] = []): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.username = "";
    parsed.password = "";
    parsed.hash = "";
    const queryParts: string[] = [];
    for (const [key, value] of parsed.searchParams.entries()) {
      const isSensitive =
        SENSITIVE_NAME_PATTERN.test(key) ||
        secretValues.some((secret) => secret.length >= 3 && value.includes(secret));
      queryParts.push(
        `${encodeURIComponent(key)}=${isSensitive ? "[redacted]" : encodeURIComponent(value)}`,
      );
    }
    const query = queryParts.length > 0 ? `?${queryParts.join("&")}` : "";
    return `${parsed.origin}${parsed.pathname}${query}`;
  } catch {
    return "[invalid-url]";
  }
}

export function sanitizeMcpStdioTarget(
  command: string,
  args: readonly string[],
  secretValues: readonly string[] = [],
): string {
  const sanitizedArgs: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    const eqMatch = /^(-{0,2}[A-Za-z0-9_.-]+)=(.*)$/su.exec(arg);
    if (eqMatch) {
      const flag = eqMatch[1]!;
      const value = eqMatch[2]!;
      if (
        SENSITIVE_NAME_PATTERN.test(flag) ||
        secretValues.some((secret) => secret.length >= 3 && value.includes(secret))
      ) {
        sanitizedArgs.push(`${flag}=[redacted]`);
      } else if (/^https?:\/\//iu.test(value)) {
        sanitizedArgs.push(`${flag}=${sanitizeMcpUrlTarget(value, secretValues)}`);
      } else {
        sanitizedArgs.push(redactMcpText(arg, secretValues));
      }
      continue;
    }

    if (SENSITIVE_FLAG_PATTERN.test(arg)) {
      sanitizedArgs.push(arg);
      if (index + 1 < args.length) {
        sanitizedArgs.push("[redacted]");
        index += 1;
      }
      continue;
    }

    if (/^https?:\/\//iu.test(arg)) {
      sanitizedArgs.push(sanitizeMcpUrlTarget(arg, secretValues));
      continue;
    }

    if (secretValues.some((secret) => secret.length >= 3 && arg === secret)) {
      sanitizedArgs.push("[redacted]");
      continue;
    }

    sanitizedArgs.push(redactMcpText(arg, secretValues));
  }

  return [redactMcpText(command, secretValues), ...sanitizedArgs].join(" ").trim();
}

function summarizeEntry(name: string, entry: StoredMcpServerEntry): ProjectMcpServerSummary {
  const { config } = entry;
  const secrets = collectSecretValues(config);
  if (config.transport === "stdio") {
    return {
      name,
      transport: "stdio",
      target: sanitizeMcpStdioTarget(config.command, config.args, secrets),
      env_keys: Object.keys(config.env).sort(),
      header_keys: [],
      ...(config.disabled ? { disabled: true } : {}),
      updated_at: entry.updated_at,
      last_test: entry.last_test ?? null,
    };
  }
  return {
    name,
    transport: config.transport,
    target: sanitizeMcpUrlTarget(config.url, secrets),
    env_keys: [],
    header_keys: Object.keys(config.headers).sort(),
    ...(config.disabled ? { disabled: true } : {}),
    updated_at: entry.updated_at,
    last_test: entry.last_test ?? null,
  };
}

function serializeConfigForEditor(name: string, config: StoredMcpServerConfig): string {
  const rawEntry: Record<string, unknown> =
    config.transport === "stdio"
      ? {
          command: config.command,
          args: config.args,
          ...(Object.keys(config.env).length > 0 ? { env: config.env } : {}),
          ...(config.cwd ? { cwd: config.cwd } : {}),
          ...(config.disabled ? { disabled: true } : {}),
        }
      : {
          ...(config.explicitType
            ? { type: config.explicitType }
            : config.transport === "sse"
              ? { type: "sse" }
              : {}),
          url: config.url,
          ...(Object.keys(config.headers).length > 0 ? { headers: config.headers } : {}),
          ...(config.disabled ? { disabled: true } : {}),
        };
  return JSON.stringify({ mcpServers: { [name]: rawEntry } }, null, 2);
}

function quoteWindowsCmdToken(token: string): string {
  if (token.length > 0 && !/[\s"&|<>^()%!]/u.test(token)) {
    return token;
  }
  let escaped = '"';
  let backslashes = 0;
  for (const ch of token) {
    if (ch === "\\") {
      backslashes += 1;
    } else if (ch === '"') {
      escaped += "\\".repeat(backslashes * 2 + 1) + '"';
      backslashes = 0;
    } else {
      escaped += "\\".repeat(backslashes) + ch;
      backslashes = 0;
    }
  }
  escaped += "\\".repeat(backslashes * 2) + '"';
  return escaped;
}

export interface ResolvedStdioCommand {
  file: string;
  args: string[];
  windowsVerbatimArguments: boolean;
  usesCmdShell: boolean;
}

export function resolveStdioSpawnCommand(
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  cwd?: string,
): ResolvedStdioCommand {
  if (platform !== "win32") {
    return {
      file: command,
      args: [...args],
      windowsVerbatimArguments: false,
      usesCmdShell: false,
    };
  }

  const wrapWithCmd = (resolvedCommand: string): ResolvedStdioCommand => {
    const comspec = env.ComSpec || env.COMSPEC || process.env.ComSpec || "cmd.exe";
    const commandLine = [resolvedCommand, ...args].map(quoteWindowsCmdToken).join(" ");
    return {
      file: comspec,
      args: ["/d", "/s", "/c", `"${commandLine}"`],
      windowsVerbatimArguments: true,
      usesCmdShell: true,
    };
  };

  const lower = command.toLowerCase();
  if (lower.endsWith(".cmd") || lower.endsWith(".bat")) {
    return wrapWithCmd(command);
  }
  if (lower.endsWith(".exe") || lower.endsWith(".com")) {
    return {
      file: command,
      args: [...args],
      windowsVerbatimArguments: false,
      usesCmdShell: false,
    };
  }

  const hasPathSeparator = command.includes("\\") || command.includes("/");
  const pathEnv = env.PATH ?? env.Path ?? process.env.PATH ?? "";
  const pathDirs = [
    ...(cwd ? [cwd] : []),
    ...pathEnv.split(";").map((item) => item.trim()).filter(Boolean),
  ];
  const pathExts = (env.PATHEXT ?? env.Pathext ?? process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .map((ext) => ext.trim().toLowerCase())
    .filter((ext) => ext.startsWith("."));

  const candidates = hasPathSeparator
    ? [command]
    : pathDirs.map((dir) => path.win32.join(dir, command));

  for (const baseCandidate of candidates) {
    for (const ext of pathExts) {
      const fullCandidate = `${baseCandidate}${ext}`;
      if (existsSync(fullCandidate)) {
        if (ext === ".cmd" || ext === ".bat") {
          return wrapWithCmd(fullCandidate);
        }
        return {
          file: fullCandidate,
          args: [...args],
          windowsVerbatimArguments: false,
          usesCmdShell: false,
        };
      }
    }
    if (hasPathSeparator && existsSync(baseCandidate)) {
      return {
        file: baseCandidate,
        args: [...args],
        windowsVerbatimArguments: false,
        usesCmdShell: false,
      };
    }
  }

  const bareName = path.win32.basename(lower);
  if (WINDOWS_CMD_WRAPPERS.has(bareName)) {
    return wrapWithCmd(command);
  }

  return {
    file: command,
    args: [...args],
    windowsVerbatimArguments: false,
    usesCmdShell: false,
  };
}

interface ParsedSseEvent {
  event: string;
  data: string;
}

function parseSseBlock(block: string): ParsedSseEvent | null {
  let eventName = "message";
  const dataLines: string[] = [];
  for (const rawLine of block.split(/\r?\n/u)) {
    if (!rawLine || rawLine.startsWith(":")) continue;
    if (rawLine.startsWith("event:")) {
      eventName = rawLine.slice(6).trim() || "message";
    } else if (rawLine.startsWith("data:")) {
      dataLines.push(rawLine.slice(5).replace(/^ /u, ""));
    }
  }
  if (dataLines.length === 0) return null;
  return { event: eventName, data: dataLines.join("\n") };
}

function extractServerInfo(initResult: unknown): { server_name?: string; server_version?: string } {
  if (!isRecord(initResult) || !isRecord(initResult.serverInfo)) return {};
  const name = typeof initResult.serverInfo.name === "string" && initResult.serverInfo.name.trim()
    ? initResult.serverInfo.name.trim()
    : undefined;
  const version = typeof initResult.serverInfo.version === "string" && initResult.serverInfo.version.trim()
    ? initResult.serverInfo.version.trim()
    : undefined;
  return {
    ...(name ? { server_name: name } : {}),
    ...(version ? { server_version: version } : {}),
  };
}

function extractToolCount(toolsResult: unknown): number | undefined {
  if (!isRecord(toolsResult) || !Array.isArray(toolsResult.tools)) return undefined;
  return toolsResult.tools.length;
}

function formatJsonRpcError(errorObj: Record<string, unknown>): string {
  const code = typeof errorObj.code === "number" || typeof errorObj.code === "string" ? ` (${errorObj.code})` : "";
  const msg = typeof errorObj.message === "string" && errorObj.message.trim() ? errorObj.message.trim() : "未知协议错误";
  return `JSON-RPC 错误${code}：${msg}`;
}

async function readJsonRpcFromHttpResponse(response: Response, expectedId: number): Promise<unknown> {
  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
  if (contentType.includes("text/event-stream") && response.body) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (value) buffer += decoder.decode(value, { stream: !done });
        let separatorMatch = /\r?\n\r?\n/u.exec(buffer);
        while (separatorMatch) {
          const block = buffer.slice(0, separatorMatch.index);
          buffer = buffer.slice(separatorMatch.index + separatorMatch[0].length);
          const parsedEvent = parseSseBlock(block);
          if (parsedEvent && parsedEvent.data && parsedEvent.data !== "[DONE]") {
            const payload: unknown = JSON.parse(parsedEvent.data);
            const candidates = Array.isArray(payload) ? payload : [payload];
            const matched = candidates.find((item) => isRecord(item) && item.id === expectedId);
            if (isRecord(matched)) {
              if (isRecord(matched.error)) throw new Error(formatJsonRpcError(matched.error));
              if (Object.hasOwn(matched, "result")) return matched.result;
            }
          }
          separatorMatch = /\r?\n\r?\n/u.exec(buffer);
        }
        if (done) break;
      }
      if (buffer.trim()) {
        const parsedEvent = parseSseBlock(buffer);
        if (parsedEvent && parsedEvent.data && parsedEvent.data !== "[DONE]") {
          const payload: unknown = JSON.parse(parsedEvent.data);
          const candidates = Array.isArray(payload) ? payload : [payload];
          const matched = candidates.find((item) => isRecord(item) && item.id === expectedId);
          if (isRecord(matched)) {
            if (isRecord(matched.error)) throw new Error(formatJsonRpcError(matched.error));
            if (Object.hasOwn(matched, "result")) return matched.result;
          }
        }
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    throw new Error("SSE 响应中未找到对应的 JSON-RPC 结果。");
  }

  const text = await response.text();
  if (!text.trim()) {
    throw new Error("MCP 服务返回了空响应。");
  }

  if (contentType.includes("text/event-stream") || /^event:|^data:/mu.test(text.trim())) {
    for (const block of text.split(/\r?\n\r?\n/u)) {
      const parsedEvent = parseSseBlock(block);
      if (!parsedEvent || !parsedEvent.data || parsedEvent.data === "[DONE]") continue;
      const payload: unknown = JSON.parse(parsedEvent.data);
      const candidates = Array.isArray(payload) ? payload : [payload];
      const matched = candidates.find((item) => isRecord(item) && item.id === expectedId);
      if (isRecord(matched)) {
        if (isRecord(matched.error)) throw new Error(formatJsonRpcError(matched.error));
        if (Object.hasOwn(matched, "result")) return matched.result;
      }
    }
    throw new Error("SSE 响应中未找到对应的 JSON-RPC 结果。");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("MCP 服务返回的不是有效 JSON-RPC 响应。");
  }
  const candidates = Array.isArray(parsed) ? parsed : [parsed];
  const matched = candidates.find((item) => isRecord(item) && item.id === expectedId);
  if (!isRecord(matched)) {
    throw new Error("MCP 服务响应缺少匹配的 JSON-RPC id。");
  }
  if (isRecord(matched.error)) {
    throw new Error(formatJsonRpcError(matched.error));
  }
  if (!Object.hasOwn(matched, "result")) {
    throw new Error("MCP 服务响应缺少 result 字段。");
  }
  return matched.result;
}

function resolveSseEndpoint(rawData: string, baseUrl: string): string {
  const trimmed = rawData.trim();
  if (!trimmed) throw new Error("SSE endpoint 事件缺少地址。");
  let candidate = trimmed;
  if (trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isRecord(parsed) && typeof parsed.endpoint === "string") {
        candidate = parsed.endpoint;
      } else if (isRecord(parsed) && typeof parsed.url === "string") {
        candidate = parsed.url;
      }
    } catch {
      // Treat as raw URL string.
    }
  }
  const resolved = new URL(candidate, baseUrl);
  if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
    throw new Error("SSE endpoint 协议不受支持。");
  }
  return resolved.toString();
}

async function testRemoteHttpPost(
  endpointUrl: string,
  configuredHeaders: Record<string, string>,
  fetcher: ProjectMcpFetcher,
  clientVersion: string,
  signal: AbortSignal,
): Promise<
  | { fallbackToSse: true }
  | { fallbackToSse: false; server_name?: string; server_version?: string; tool_count?: number }
> {
  let sessionId: string | undefined;

  const sendPost = async (body: Record<string, unknown>) => {
    const headers = new Headers(configuredHeaders);
    if (!headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    if (!headers.has("Accept")) headers.set("Accept", "application/json, text/event-stream");
    if (sessionId) headers.set("Mcp-Session-Id", sessionId);
    const response = await fetcher(endpointUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal,
    });
    const nextSession = response.headers.get("mcp-session-id");
    if (nextSession) sessionId = nextSession;
    return response;
  };

  const initResponse = await sendPost({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "SiteIndex", version: clientVersion },
    },
  });

  if (initResponse.status === 404 || initResponse.status === 405) {
    await initResponse.body?.cancel().catch(() => undefined);
    return { fallbackToSse: true };
  }

  if (!initResponse.ok) {
    const snippet = (await initResponse.text().catch(() => "")).trim().slice(0, 200);
    throw new Error(
      `HTTP ${initResponse.status}${initResponse.statusText ? ` ${initResponse.statusText}` : ""}${snippet ? `：${snippet}` : ""}`,
    );
  }

  const initResult = await readJsonRpcFromHttpResponse(initResponse, 1);
  const info = extractServerInfo(initResult);

  await sendPost({
    jsonrpc: "2.0",
    method: "notifications/initialized",
  })
    .then((res) => res.body?.cancel().catch(() => undefined))
    .catch(() => undefined);

  let toolCount: number | undefined;
  try {
    const toolsResponse = await sendPost({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
      params: {},
    });
    if (toolsResponse.ok) {
      const toolsResult = await readJsonRpcFromHttpResponse(toolsResponse, 2);
      toolCount = extractToolCount(toolsResult);
    } else {
      await toolsResponse.body?.cancel().catch(() => undefined);
    }
  } catch {
    // Some MCP servers expose resources/prompts without tools/list.
  }

  return {
    fallbackToSse: false,
    ...info,
    ...(toolCount !== undefined ? { tool_count: toolCount } : {}),
  };
}

async function testRemoteSse(
  sseUrl: string,
  configuredHeaders: Record<string, string>,
  fetcher: ProjectMcpFetcher,
  clientVersion: string,
  outerSignal: AbortSignal,
  allowPostFallback: boolean,
): Promise<{ server_name?: string; server_version?: string; tool_count?: number }> {
  const sseAbort = new AbortController();
  const onOuterAbort = () => sseAbort.abort(outerSignal.reason);
  if (outerSignal.aborted) sseAbort.abort(outerSignal.reason);
  else outerSignal.addEventListener("abort", onOuterAbort, { once: true });

  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  try {
    const getHeaders = new Headers(configuredHeaders);
    getHeaders.set("Accept", "text/event-stream");
    const getResponse = await fetcher(sseUrl, {
      method: "GET",
      headers: getHeaders,
      signal: sseAbort.signal,
    });

    if ((getResponse.status === 404 || getResponse.status === 405) && allowPostFallback) {
      await getResponse.body?.cancel().catch(() => undefined);
      const postAttempt = await testRemoteHttpPost(
        sseUrl,
        configuredHeaders,
        fetcher,
        clientVersion,
        outerSignal,
      );
      if (!postAttempt.fallbackToSse) {
        return postAttempt;
      }
    }

    if (!getResponse.ok) {
      const snippet = (await getResponse.text().catch(() => "")).trim().slice(0, 200);
      throw new Error(
        `HTTP ${getResponse.status}${getResponse.statusText ? ` ${getResponse.statusText}` : ""}${snippet ? `：${snippet}` : ""}`,
      );
    }

    const messageResults = new Map<number, { result?: unknown; error?: Error }>();
    const messageWaiters = new Map<
      number,
      { resolve: (value: unknown) => void; reject: (reason: Error) => void }
    >();
    let endpointResolved: string | null = null;
    let resolveEndpoint!: (url: string) => void;
    let rejectEndpoint!: (error: Error) => void;
    const endpointPromise = new Promise<string>((resolve, reject) => {
      resolveEndpoint = resolve;
      rejectEndpoint = reject;
    });

    const handleSseEvent = (evt: ParsedSseEvent) => {
      if (evt.event === "endpoint") {
        try {
          const resolved = resolveSseEndpoint(evt.data, sseUrl);
          if (!endpointResolved) {
            endpointResolved = resolved;
            resolveEndpoint(resolved);
          }
        } catch (err) {
          rejectEndpoint(err instanceof Error ? err : new Error(String(err)));
        }
        return;
      }
      if (!evt.data || evt.data === "[DONE]") return;
      try {
        const parsed: unknown = JSON.parse(evt.data);
        const candidates = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of candidates) {
          if (!isRecord(item) || typeof item.id !== "number") continue;
          const waiter = messageWaiters.get(item.id);
          if (isRecord(item.error)) {
            const err = new Error(formatJsonRpcError(item.error));
            if (waiter) {
              messageWaiters.delete(item.id);
              waiter.reject(err);
            } else {
              messageResults.set(item.id, { error: err });
            }
          } else if (Object.hasOwn(item, "result")) {
            if (waiter) {
              messageWaiters.delete(item.id);
              waiter.resolve(item.result);
            } else {
              messageResults.set(item.id, { result: item.result });
            }
          }
        }
      } catch {
        // Ignore non-JSON keepalive events.
      }
    };

    const waitForSseMessage = (id: number): Promise<unknown> => {
      const existing = messageResults.get(id);
      if (existing) {
        messageResults.delete(id);
        return existing.error ? Promise.reject(existing.error) : Promise.resolve(existing.result);
      }
      return new Promise<unknown>((resolve, reject) => {
        const abortHandler = () => {
          messageWaiters.delete(id);
          reject(new Error("连接测试超时。"));
        };
        if (outerSignal.aborted) {
          abortHandler();
          return;
        }
        outerSignal.addEventListener("abort", abortHandler, { once: true });
        messageWaiters.set(id, {
          resolve: (val) => {
            outerSignal.removeEventListener("abort", abortHandler);
            resolve(val);
          },
          reject: (err) => {
            outerSignal.removeEventListener("abort", abortHandler);
            reject(err);
          },
        });
      });
    };

    if (getResponse.body) {
      reader = getResponse.body.getReader();
      const activeReader = reader;
      void (async () => {
        const decoder = new TextDecoder();
        let buffer = "";
        try {
          while (true) {
            const { value, done } = await activeReader.read();
            if (value) buffer += decoder.decode(value, { stream: !done });
            let match = /\r?\n\r?\n/u.exec(buffer);
            while (match) {
              const block = buffer.slice(0, match.index);
              buffer = buffer.slice(match.index + match[0].length);
              const parsed = parseSseBlock(block);
              if (parsed) handleSseEvent(parsed);
              match = /\r?\n\r?\n/u.exec(buffer);
            }
            if (done) {
              if (buffer.trim()) {
                const parsed = parseSseBlock(buffer);
                if (parsed) handleSseEvent(parsed);
              }
              break;
            }
          }
          if (!endpointResolved) {
            rejectEndpoint(new Error("SSE 流已结束但未返回 endpoint 事件。"));
          }
        } catch (err) {
          if (!endpointResolved) {
            rejectEndpoint(err instanceof Error ? err : new Error(String(err)));
          }
          for (const [, waiter] of messageWaiters) {
            waiter.reject(err instanceof Error ? err : new Error(String(err)));
          }
          messageWaiters.clear();
        }
      })();
    } else {
      const fullText = await getResponse.text();
      for (const block of fullText.split(/\r?\n\r?\n/u)) {
        const parsed = parseSseBlock(block);
        if (parsed) handleSseEvent(parsed);
      }
      if (!endpointResolved) {
        rejectEndpoint(new Error("SSE 响应未包含 endpoint 事件。"));
      }
    }

    const postUrl = await endpointPromise;

    const postMessage = async (payload: Record<string, unknown>, expectedId?: number): Promise<unknown> => {
      const postHeaders = new Headers(configuredHeaders);
      if (!postHeaders.has("Content-Type")) postHeaders.set("Content-Type", "application/json");
      if (!postHeaders.has("Accept")) postHeaders.set("Accept", "application/json, text/event-stream");
      const postRes = await fetcher(postUrl, {
        method: "POST",
        headers: postHeaders,
        body: JSON.stringify(payload),
        signal: outerSignal,
      });
      if (!postRes.ok && postRes.status !== 202 && postRes.status !== 204) {
        const snippet = (await postRes.text().catch(() => "")).trim().slice(0, 200);
        throw new Error(
          `HTTP ${postRes.status}${postRes.statusText ? ` ${postRes.statusText}` : ""}${snippet ? `：${snippet}` : ""}`,
        );
      }
      if (expectedId === undefined) {
        await postRes.body?.cancel().catch(() => undefined);
        return undefined;
      }
      if (postRes.status === 202 || postRes.status === 204) {
        await postRes.body?.cancel().catch(() => undefined);
        return waitForSseMessage(expectedId);
      }
      const text = await postRes.text();
      if (!text.trim() || text.trim().toLowerCase() === "accepted" || text.trim().toLowerCase() === "ok") {
        return waitForSseMessage(expectedId);
      }
      const syntheticResponse = new Response(text, {
        status: postRes.status,
        headers: postRes.headers,
      });
      return readJsonRpcFromHttpResponse(syntheticResponse, expectedId);
    };

    const initResult = await postMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "SiteIndex", version: clientVersion },
        },
      },
      1,
    );
    const info = extractServerInfo(initResult);

    await postMessage({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    }).catch(() => undefined);

    let toolCount: number | undefined;
    try {
      const toolsResult = await postMessage(
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/list",
          params: {},
        },
        2,
      );
      toolCount = extractToolCount(toolsResult);
    } catch {
      // Optional if server does not implement tools/list.
    }

    return {
      ...info,
      ...(toolCount !== undefined ? { tool_count: toolCount } : {}),
    };
  } finally {
    outerSignal.removeEventListener("abort", onOuterAbort);
    sseAbort.abort();
    await reader?.cancel().catch(() => undefined);
  }
}

async function testStdioServer(
  config: StoredStdioMcpConfig,
  spawner: ProjectMcpSpawner | undefined,
  platform: NodeJS.Platform,
  clientVersion: string,
  signal: AbortSignal,
): Promise<{ server_name?: string; server_version?: string; tool_count?: number }> {
  const mergedEnv: NodeJS.ProcessEnv = {
    ...process.env,
    ...config.env,
  };

  let usedWindowsCmdShell = false;
  let child: ProjectMcpSpawnedProcess;
  if (spawner) {
    child = spawner(config.command, config.args, {
      ...(config.cwd ? { cwd: config.cwd } : {}),
      env: mergedEnv,
      windowsHide: true,
    });
  } else {
    const resolved = resolveStdioSpawnCommand(config.command, config.args, mergedEnv, platform, config.cwd);
    usedWindowsCmdShell = resolved.usesCmdShell;
    child = spawn(resolved.file, resolved.args, {
      ...(config.cwd ? { cwd: config.cwd } : {}),
      env: mergedEnv,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      windowsVerbatimArguments: resolved.windowsVerbatimArguments,
    });
  }

  let stderrBuffer = "";
  let stdoutBuffer = "";
  const results = new Map<number, { result?: unknown; error?: Error }>();
  const waiters = new Map<number, { resolve: (val: unknown) => void; reject: (err: Error) => void }>();
  let terminalError: Error | null = null;

  const failAllWaiters = (error: Error) => {
    terminalError = error;
    for (const [, waiter] of waiters) waiter.reject(error);
    waiters.clear();
  };

  const onAbort = () => {
    failAllWaiters(new Error("连接测试超时。"));
  };
  if (signal.aborted) onAbort();
  else signal.addEventListener("abort", onAbort, { once: true });

  child.stderr?.on("data", (chunk: Buffer | string) => {
    if (stderrBuffer.length < 2048) {
      stderrBuffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    }
  });

  const handleStdoutLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.startsWith("{")) return;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (!isRecord(parsed) || typeof parsed.id !== "number") return;
      const waiter = waiters.get(parsed.id);
      if (isRecord(parsed.error)) {
        const err = new Error(formatJsonRpcError(parsed.error));
        if (waiter) {
          waiters.delete(parsed.id);
          waiter.reject(err);
        } else {
          results.set(parsed.id, { error: err });
        }
      } else if (Object.hasOwn(parsed, "result")) {
        if (waiter) {
          waiters.delete(parsed.id);
          waiter.resolve(parsed.result);
        } else {
          results.set(parsed.id, { result: parsed.result });
        }
      }
    } catch {
      // Ignore non-JSON diagnostic lines written before JSON-RPC response.
    }
  };

  child.stdout?.on("data", (chunk: Buffer | string) => {
    stdoutBuffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    let newlineIndex = stdoutBuffer.indexOf("\n");
    while (newlineIndex >= 0) {
      const line = stdoutBuffer.slice(0, newlineIndex);
      stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
      handleStdoutLine(line);
      newlineIndex = stdoutBuffer.indexOf("\n");
    }
  });

  child.on("error", (error: Error) => {
    failAllWaiters(new Error(`进程启动失败：${error.message}`));
  });

  child.on("close", (code) => {
    if (stdoutBuffer.trim()) {
      handleStdoutLine(stdoutBuffer);
      stdoutBuffer = "";
    }
    if (waiters.size > 0) {
      const stderrSnippet = stderrBuffer.trim().slice(0, 300);
      failAllWaiters(
        new Error(
          `MCP 进程提前退出（退出码 ${code ?? "未知"}）${stderrSnippet ? `：${stderrSnippet}` : ""}`,
        ),
      );
    }
  });

  const waitForResponse = (id: number): Promise<unknown> => {
    const existing = results.get(id);
    if (existing) {
      results.delete(id);
      return existing.error ? Promise.reject(existing.error) : Promise.resolve(existing.result);
    }
    if (terminalError) return Promise.reject(terminalError);
    return new Promise<unknown>((resolve, reject) => {
      waiters.set(id, { resolve, reject });
    });
  };

  const writeJsonRpc = (payload: Record<string, unknown>): void => {
    if (!child.stdin) throw new Error("MCP 进程标准输入不可用。");
    child.stdin.write(`${JSON.stringify(payload)}\n`);
  };

  try {
    writeJsonRpc({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "SiteIndex", version: clientVersion },
      },
    });
    const initResult = await waitForResponse(1);
    const info = extractServerInfo(initResult);

    writeJsonRpc({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });

    let toolCount: number | undefined;
    try {
      writeJsonRpc({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
        params: {},
      });
      const toolsResult = await waitForResponse(2);
      toolCount = extractToolCount(toolsResult);
    } catch {
      // If tools/list is unsupported after successful initialize, keep handshake successful.
    }

    return {
      ...info,
      ...(toolCount !== undefined ? { tool_count: toolCount } : {}),
    };
  } finally {
    signal.removeEventListener("abort", onAbort);
    try {
      child.stdin?.end();
    } catch {
      // Ignore cleanup error on closed pipe.
    }
    try {
      if (child.exitCode === null && !child.killed) {
        child.kill();
        if (platform === "win32" && usedWindowsCmdShell && typeof child.pid === "number") {
          const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
            windowsHide: true,
            stdio: "ignore",
          });
          killer.on("error", () => undefined);
          killer.unref();
        }
      }
    } catch {
      // Best-effort subprocess termination.
    }
  }
}

function configsEqual(left: StoredMcpServerConfig, right: StoredMcpServerConfig): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function filePathFor(directory: string, projectId: string): string {
  const fingerprint = createHash("sha256").update(projectId, "utf8").digest("hex");
  return path.join(directory, `${VAULT_FILE_PREFIX}${fingerprint}${VAULT_FILE_SUFFIX}`);
}

export function createProjectMcpService(options: ProjectMcpServiceOptions): ProjectMcpService {
  const pendingWrites = new Map<string, Promise<void>>();
  const clientVersion = options.clientVersion ?? DEFAULT_CLIENT_VERSION;
  const testTimeoutMs = options.testTimeoutMs ?? DEFAULT_TEST_TIMEOUT_MS;
  const now = options.now ?? (() => new Date());
  const fetcher = options.fetcher ?? globalThis.fetch;

  function resolveDirectory(): string {
    if (options.directoryOverride) return options.directoryOverride;
    try {
      return resolveWordPressCredentialDirectory(options);
    } catch {
      throw mcpError("WRITE_FAILED", "本机安全存储目录不可用，无法读取或保存项目 MCP 配置。");
    }
  }

  async function ensureEncryption(): Promise<void> {
    try {
      if (await options.safeStorage.isAsyncEncryptionAvailable()) return;
    } catch {
      // Do not surface OS internal errors.
    }
    throw mcpError("WRITE_FAILED", "系统安全存储当前不可用，无法加密或解密项目 MCP 配置。");
  }

  async function readProjectVault(projectId: ProjectId): Promise<StoredProjectMcpVault> {
    const filePath = filePathFor(resolveDirectory(), projectId);
    let envelopeText: string;
    try {
      envelopeText = await readFile(filePath, "utf8");
    } catch (error) {
      if (isMissingFile(error)) {
        return { version: VAULT_FORMAT_VERSION, projectId, servers: {} };
      }
      throw mcpError("WRITE_FAILED", "无法读取本机项目 MCP 配置文件。");
    }

    await ensureEncryption();
    try {
      const envelope: unknown = JSON.parse(envelopeText);
      if (
        !isRecord(envelope) ||
        envelope.version !== VAULT_FORMAT_VERSION ||
        typeof envelope.ciphertext !== "string" ||
        !envelope.ciphertext
      ) {
        throw new Error("invalid envelope");
      }
      const decrypted = await options.safeStorage.decryptStringAsync(Buffer.from(envelope.ciphertext, "base64"));
      const payload: unknown = JSON.parse(decrypted.result);
      if (
        !isRecord(payload) ||
        payload.version !== VAULT_FORMAT_VERSION ||
        payload.projectId !== projectId ||
        !isRecord(payload.servers)
      ) {
        throw new Error("invalid payload");
      }
      const servers: Record<string, StoredMcpServerEntry> = {};
      for (const [rawName, rawEntry] of Object.entries(payload.servers)) {
        const name = validateServerName(rawName);
        if (!isRecord(rawEntry) || typeof rawEntry.updated_at !== "string" || !isRecord(rawEntry.config)) {
          throw new Error("invalid server entry");
        }
        servers[name] = {
          config: rawEntry.config as unknown as StoredMcpServerConfig,
          updated_at: rawEntry.updated_at,
          last_test: isRecord(rawEntry.last_test)
            ? (rawEntry.last_test as unknown as ProjectMcpTestSnapshot)
            : null,
        };
      }
      return { version: VAULT_FORMAT_VERSION, projectId, servers };
    } catch {
      throw mcpError("WRITE_FAILED", "本机项目 MCP 配置无法解密或已损坏，请清理后重新配置。");
    }
  }

  async function writeProjectVault(projectId: ProjectId, vault: StoredProjectMcpVault): Promise<void> {
    const filePath = filePathFor(resolveDirectory(), projectId);
    if (Object.keys(vault.servers).length === 0) {
      try {
        await unlink(filePath);
      } catch (error) {
        if (!isMissingFile(error)) {
          throw mcpError("WRITE_FAILED", "无法更新本机项目 MCP 配置文件。");
        }
      }
      return;
    }

    await ensureEncryption();
    let ciphertext: Buffer;
    try {
      ciphertext = await options.safeStorage.encryptStringAsync(JSON.stringify(vault));
    } catch {
      throw mcpError("WRITE_FAILED", "系统安全存储当前不可用，无法加密保存项目 MCP 配置。");
    }

    const envelope = JSON.stringify({
      version: VAULT_FORMAT_VERSION,
      ciphertext: ciphertext.toString("base64"),
    });
    const temporaryPath = `${filePath}.tmp-${process.pid}-${randomUUID()}`;
    try {
      await mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
      await writeFile(temporaryPath, envelope, { encoding: "utf8", flag: "wx", mode: 0o600 });
      await rename(temporaryPath, filePath);
    } catch {
      await unlink(temporaryPath).catch(() => undefined);
      throw mcpError("WRITE_FAILED", "无法写入本机项目 MCP 配置文件。");
    }
  }

  async function mutateProjectVault<T>(
    projectId: ProjectId,
    mutator: (vault: StoredProjectMcpVault) => Promise<T> | T,
  ): Promise<T> {
    const filePath = filePathFor(resolveDirectory(), projectId);
    const previous = pendingWrites.get(filePath) ?? Promise.resolve();
    let result!: T;
    const current = previous
      .catch(() => undefined)
      .then(async () => {
        const vault = await readProjectVault(projectId);
        result = await mutator(vault);
        await writeProjectVault(projectId, vault);
      });
    pendingWrites.set(filePath, current);
    try {
      await current;
      return result;
    } finally {
      if (pendingWrites.get(filePath) === current) pendingWrites.delete(filePath);
    }
  }

  function sortedSummaries(vault: StoredProjectMcpVault): ProjectMcpServerSummary[] {
    return Object.entries(vault.servers)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([name, entry]) => summarizeEntry(name, entry));
  }

  return {
    async list(id) {
      const projectId = validateProjectId(id);
      const filePath = filePathFor(resolveDirectory(), projectId);
      await (pendingWrites.get(filePath) ?? Promise.resolve()).catch(() => undefined);
      const vault = await readProjectVault(projectId);
      return sortedSummaries(vault);
    },

    async getJson(id, rawName) {
      const projectId = validateProjectId(id);
      const name = validateServerName(rawName);
      const filePath = filePathFor(resolveDirectory(), projectId);
      await (pendingWrites.get(filePath) ?? Promise.resolve()).catch(() => undefined);
      const vault = await readProjectVault(projectId);
      const entry = vault.servers[name];
      if (!entry) {
        throw mcpError("CONFIG_INVALID", `未找到名为 "${name}" 的 MCP 服务。`);
      }
      return serializeConfigForEditor(name, entry.config);
    },

    async upsertJson(id, rawJson, upsertOptions) {
      const projectId = validateProjectId(id);
      const entries = parseMcpServersJson(rawJson);
      const previousName =
        upsertOptions?.previousName !== undefined ? validateServerName(upsertOptions.previousName) : undefined;

      if (previousName !== undefined && entries.length !== 1) {
        throw mcpError("CONFIG_INVALID", "编辑单个 MCP 服务时，JSON 中只能包含一条服务配置。");
      }

      const timestamp = now().toISOString();
      return mutateProjectVault(projectId, (vault) => {
        const previousEntry = previousName ? vault.servers[previousName] : undefined;
        if (previousName && previousName !== entries[0]!.name) {
          delete vault.servers[previousName];
        }
        for (const { name, config } of entries) {
          const existing = vault.servers[name] ?? (previousName === entries[0]!.name ? previousEntry : undefined);
          const preserveTest =
            existing && configsEqual(existing.config, config)
              ? existing.last_test ?? null
              : previousEntry && previousName !== name && configsEqual(previousEntry.config, config)
                ? previousEntry.last_test ?? null
                : null;
          vault.servers[name] = {
            config,
            updated_at: timestamp,
            last_test: preserveTest,
          };
        }
        return sortedSummaries(vault);
      });
    },

    async remove(id, rawName) {
      const projectId = validateProjectId(id);
      const name = validateServerName(rawName);
      return mutateProjectVault(projectId, (vault) => {
        delete vault.servers[name];
        return sortedSummaries(vault);
      });
    },

    async test(id, rawName): Promise<ProjectMcpTestResult> {
      const projectId = validateProjectId(id);
      const name = validateServerName(rawName);
      const filePath = filePathFor(resolveDirectory(), projectId);
      await (pendingWrites.get(filePath) ?? Promise.resolve()).catch(() => undefined);
      const initialVault = await readProjectVault(projectId);
      const entry = initialVault.servers[name];
      if (!entry) {
        throw mcpError("CONFIG_INVALID", `未找到名为 "${name}" 的 MCP 服务。`);
      }

      const { config } = entry;
      const transport: ProjectMcpTransport = config.transport;
      const secrets = collectSecretValues(config);
      const startedAt = Date.now();
      const abortController = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        abortController.abort(new Error("timeout"));
      }, testTimeoutMs);

      let snapshot: ProjectMcpTestSnapshot;
      try {
        let probe: { server_name?: string; server_version?: string; tool_count?: number };
        if (config.transport === "stdio") {
          probe = await testStdioServer(
            config,
            options.spawner,
            options.platform,
            clientVersion,
            abortController.signal,
          );
        } else if (config.transport === "sse") {
          probe = await testRemoteSse(
            config.url,
            config.headers,
            fetcher,
            clientVersion,
            abortController.signal,
            true,
          );
        } else {
          const postOutcome = await testRemoteHttpPost(
            config.url,
            config.headers,
            fetcher,
            clientVersion,
            abortController.signal,
          );
          probe = postOutcome.fallbackToSse
            ? await testRemoteSse(
                config.url,
                config.headers,
                fetcher,
                clientVersion,
                abortController.signal,
                false,
              )
            : postOutcome;
        }

        const latencyMs = Math.max(0, Date.now() - startedAt);
        const serverLabel = probe.server_name
          ? `${probe.server_name}${probe.server_version ? ` v${probe.server_version}` : ""}`
          : "MCP 服务";
        const toolText = probe.tool_count !== undefined ? `，发现 ${probe.tool_count} 个工具` : "";
        snapshot = {
          ok: true,
          tested_at: now().toISOString(),
          message: `连接成功（${serverLabel}${toolText}）。`,
          ...(probe.server_name ? { server_name: probe.server_name } : {}),
          ...(probe.server_version ? { server_version: probe.server_version } : {}),
          ...(probe.tool_count !== undefined ? { tool_count: probe.tool_count } : {}),
          latency_ms: latencyMs,
        };
      } catch (error) {
        const latencyMs = Math.max(0, Date.now() - startedAt);
        const rawMessage = timedOut
          ? `连接超时（超过 ${Math.round(testTimeoutMs / 1000) || 1} 秒未完成握手）。`
          : error instanceof Error && error.message.trim()
            ? error.message.trim()
            : "MCP 服务握手失败。";
        const sanitizedMessage = redactMcpText(rawMessage, secrets).slice(0, 500);
        snapshot = {
          ok: false,
          tested_at: now().toISOString(),
          message: sanitizedMessage.startsWith("连接超时")
            ? sanitizedMessage
            : `连接失败：${sanitizedMessage}`,
          latency_ms: latencyMs,
        };
      } finally {
        clearTimeout(timer);
        abortController.abort();
      }

      await mutateProjectVault(projectId, (vault) => {
        const current = vault.servers[name];
        if (current && configsEqual(current.config, config)) {
          current.last_test = snapshot;
        }
      });

      return {
        name,
        transport,
        ...snapshot,
      };
    },
  };
}
