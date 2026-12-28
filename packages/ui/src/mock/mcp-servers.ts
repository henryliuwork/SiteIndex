import type {
  ProjectId,
  ProjectMcpServerSummary,
  ProjectMcpTestResult,
  ProjectMcpTestSnapshot,
  ProjectMcpTransport,
  SiteIndexApi,
} from "@siteindex/shared";

interface StoredMcpServerEntry {
  name: string;
  transport: ProjectMcpTransport;
  target: string;
  env_keys: string[];
  header_keys: string[];
  disabled?: boolean;
  updated_at: string;
  last_test?: ProjectMcpTestSnapshot | null;
  rawConfig: Record<string, unknown>;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function redactArg(arg: string): string {
  if (/^--(?:token|key|secret|password|auth)[\w-]*=/i.test(arg)) {
    const eq = arg.indexOf("=");
    return `${arg.slice(0, eq + 1)}***`;
  }
  return arg;
}

function sanitizeEndpointUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("MCP 服务 URL 必须是合法的 http:// 或 https:// 地址。");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("MCP 服务 URL 仅支持 http:// 或 https:// 协议。");
  }
  return `${parsed.origin}${parsed.pathname}`;
}

export function parseStandardMcpServersJson(rawJson: string): Array<{
  name: string;
  transport: ProjectMcpTransport;
  target: string;
  env_keys: string[];
  header_keys: string[];
  disabled?: boolean;
  rawConfig: Record<string, unknown>;
}> {
  const trimmed = rawJson.trim();
  if (!trimmed) throw new Error("请粘贴标准 mcpServers JSON 配置。");

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : "格式无效";
    throw new Error(`JSON 语法错误：${detail}`);
  }

  if (!isPlainRecord(parsed)) {
    throw new Error("MCP 配置必须是 JSON 对象。");
  }

  let serversRecord: Record<string, unknown>;
  if ("mcpServers" in parsed) {
    if (!isPlainRecord(parsed.mcpServers)) {
      throw new Error("mcpServers 字段必须是包含服务定义的 JSON 对象。");
    }
    serversRecord = parsed.mcpServers;
  } else if ("command" in parsed || "url" in parsed || "serverUrl" in parsed || "endpoint" in parsed) {
    throw new Error("请使用 { \"mcpServers\": { \"服务名\": { ... } } } 格式包裹服务名称。");
  } else {
    serversRecord = parsed;
  }

  const entries = Object.entries(serversRecord);
  if (entries.length === 0) {
    throw new Error("mcpServers 中至少需要包含 1 个 MCP 服务配置。");
  }

  return entries.map(([rawName, rawEntry]) => {
    const name = rawName.trim();
    if (!name) throw new Error("MCP 服务名称不能为空。");
    if (!isPlainRecord(rawEntry)) {
      throw new Error(`服务「${name}」的配置必须是 JSON 对象。`);
    }

    const command = typeof rawEntry.command === "string" ? rawEntry.command.trim() : "";
    const endpointCandidate = typeof rawEntry.url === "string"
      ? rawEntry.url.trim()
      : typeof rawEntry.serverUrl === "string"
        ? rawEntry.serverUrl.trim()
        : typeof rawEntry.endpoint === "string"
          ? rawEntry.endpoint.trim()
          : "";

    if (!command && !endpointCandidate) {
      throw new Error(`服务「${name}」缺少有效的 command（STDIO）或 url（HTTP/SSE）字段。`);
    }

    let transport: ProjectMcpTransport;
    let target: string;

    if (command) {
      transport = "stdio";
      const args: string[] = [];
      if (rawEntry.args !== undefined) {
        if (!Array.isArray(rawEntry.args) || rawEntry.args.some((item) => typeof item !== "string")) {
          throw new Error(`服务「${name}」的 args 必须是字符串数组。`);
        }
        args.push(...rawEntry.args.map((item) => redactArg(item)));
      }
      target = [command, ...args].join(" ").trim();
    } else {
      target = sanitizeEndpointUrl(endpointCandidate);
      const rawType = typeof rawEntry.transport === "string"
        ? rawEntry.transport.toLowerCase()
        : typeof rawEntry.type === "string"
          ? rawEntry.type.toLowerCase()
          : "";
      if (rawType === "sse" || (!rawType && /\/sse\/?$/i.test(target))) {
        transport = "sse";
      } else if (!rawType || rawType === "http" || rawType === "streamable-http" || rawType === "streamable_http") {
        transport = "http";
      } else {
        throw new Error(`服务「${name}」的传输协议「${rawType}」不受支持，请使用 stdio、http 或 sse。`);
      }
    }

    if (rawEntry.env !== undefined && !isPlainRecord(rawEntry.env)) {
      throw new Error(`服务「${name}」的 env 必须是键值对对象。`);
    }
    if (rawEntry.headers !== undefined && !isPlainRecord(rawEntry.headers)) {
      throw new Error(`服务「${name}」的 headers 必须是键值对对象。`);
    }

    const env_keys = isPlainRecord(rawEntry.env) ? Object.keys(rawEntry.env).sort() : [];
    const header_keys = isPlainRecord(rawEntry.headers) ? Object.keys(rawEntry.headers).sort() : [];
    const disabled = typeof rawEntry.disabled === "boolean" ? rawEntry.disabled : undefined;

    return {
      name,
      transport,
      target,
      env_keys,
      header_keys,
      ...(disabled !== undefined ? { disabled } : {}),
      rawConfig: JSON.parse(JSON.stringify(rawEntry)) as Record<string, unknown>,
    };
  });
}

function toSummary(entry: StoredMcpServerEntry): ProjectMcpServerSummary {
  return {
    name: entry.name,
    transport: entry.transport,
    target: entry.target,
    env_keys: [...entry.env_keys],
    header_keys: [...entry.header_keys],
    ...(entry.disabled !== undefined ? { disabled: entry.disabled } : {}),
    updated_at: entry.updated_at,
    last_test: entry.last_test ? { ...entry.last_test } : null,
  };
}

function defaultSeedEntries(): Map<string, StoredMcpServerEntry> {
  const map = new Map<string, StoredMcpServerEntry>();
  map.set("demo-search-mcp", {
    name: "demo-search-mcp",
    transport: "stdio",
    target: "npx -y @example/site-search-mcp",
    env_keys: ["SITE_SCOPE"],
    header_keys: [],
    updated_at: "2026-12-20T09:00:00Z",
    last_test: {
      ok: true,
      tested_at: "2026-12-20T09:30:00Z",
      message: "连接正常",
      server_name: "demo-search-mcp",
      server_version: "1.0.0",
      tool_count: 4,
      latency_ms: 42,
    },
    rawConfig: {
      command: "npx",
      args: ["-y", "@example/site-search-mcp"],
      env: {
        SITE_SCOPE: "synthetic-demo",
      },
    },
  });
  return map;
}

export function createMcpServersMock(): NonNullable<SiteIndexApi["mcpServers"]> {
  const byProject = new Map<ProjectId, Map<string, StoredMcpServerEntry>>();

  const ensureProject = (id: ProjectId): Map<string, StoredMcpServerEntry> => {
    let store = byProject.get(id);
    if (!store) {
      store = defaultSeedEntries();
      byProject.set(id, store);
    }
    return store;
  };

  const listProject = (id: ProjectId): ProjectMcpServerSummary[] =>
    [...ensureProject(id).values()].map(toSummary);

  return {
    async list(id) {
      return listProject(id);
    },
    async getJson(id, name) {
      const store = ensureProject(id);
      const entry = store.get(name);
      if (!entry) throw new Error(`未找到名为「${name}」的 MCP 服务。`);
      return JSON.stringify({ mcpServers: { [entry.name]: entry.rawConfig } }, null, 2);
    },
    async upsertJson(id, rawJson, options) {
      const parsed = parseStandardMcpServersJson(rawJson);
      if (options?.previousName && parsed.length !== 1) {
        throw new Error("编辑单条 MCP 服务时，JSON 中只能包含 1 个服务配置。");
      }
      const store = ensureProject(id);
      const now = "2026-12-28T02:00:00Z";
      if (options?.previousName && options.previousName !== parsed[0]!.name) {
        store.delete(options.previousName);
      }
      for (const item of parsed) {
        const previous = store.get(item.name);
        store.set(item.name, {
          ...item,
          updated_at: now,
          last_test: previous && JSON.stringify(previous.rawConfig) === JSON.stringify(item.rawConfig)
            ? previous.last_test ?? null
            : null,
        });
      }
      return listProject(id);
    },
    async remove(id, name) {
      const store = ensureProject(id);
      store.delete(name);
      return listProject(id);
    },
    async test(id, name): Promise<ProjectMcpTestResult> {
      const store = ensureProject(id);
      const entry = store.get(name);
      if (!entry) throw new Error(`未找到名为「${name}」的 MCP 服务。`);
      const snapshot: ProjectMcpTestSnapshot = {
        ok: true,
        tested_at: "2026-12-28T02:05:00Z",
        message: "握手成功",
        server_name: entry.name,
        server_version: "1.0.0",
        tool_count: 5,
        latency_ms: 36,
      };
      entry.last_test = snapshot;
      return {
        ...snapshot,
        name: entry.name,
        transport: entry.transport,
      };
    },
  };
}
