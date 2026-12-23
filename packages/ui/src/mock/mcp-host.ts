import type { McpHostKey, McpHostStatus, SiteIndexApi } from "@siteindex/shared";

const MOCK_ADDRESSES = ["192.0.2.10", "192.0.2.11"];
const MOCK_CERTIFICATE = "-----BEGIN CERTIFICATE-----\nU1lOVEhFVElDLVNFUlZFUi1DRVJUSUZJQ0FURQ==\n-----END CERTIFICATE-----";
type McpHostProtocol = "http" | "https";

export function createMcpHostMock(): NonNullable<SiteIndexApi["mcpHost"]> {
  let endpoint: string | null = null;
  let activeProtocol: McpHostProtocol | null = null;
  let keys: McpHostKey[] = [];
  let nextKey = 1;

  const snapshot = (): McpHostStatus => ({
    addresses: [...MOCK_ADDRESSES],
    endpoint,
    certificatePem: activeProtocol === "https" ? MOCK_CERTIFICATE : null,
    keys: keys.map((key) => ({ ...key })),
  });

  return {
    async status() { return snapshot(); },
    async start({ address, port, protocol = "http" }: { address: string; port: number; protocol?: McpHostProtocol }) {
      if (!MOCK_ADDRESSES.includes(address)) throw new Error("请选择服务返回的地址。");
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("端口范围无效。");
      activeProtocol = protocol;
      endpoint = `${protocol}://${address}:${port}/mcp`;
      return snapshot();
    },
    async stop() {
      endpoint = null;
      activeProtocol = null;
      return snapshot();
    },
    async createKey({ label, projectId, access = "basic" }) {
      if (!endpoint) throw new Error("请先启动 MCP 服务。");
      const id = `mock-mcp-key-${nextKey}`;
      const key: McpHostKey = {
        id,
        label: label.trim(),
        projectId,
        createdAt: "2026-12-22T00:00:00Z",
        access,
      };
      const token = `synthetic-mcp-secret-${nextKey}`;
      nextKey += 1;
      keys = [...keys, key];
      return { key: { ...key }, token };
    },
    async revokeKey(id) { keys = keys.filter((key) => key.id !== id); },
  };
}
