import { describe, expect, it } from "vitest";
import {
  collectErpSnapshot,
  connectErp,
  createErpMcpClient,
  ErpMcpError,
  lastCompleteDateRange,
  type ErpFetch,
  type ErpToolName,
} from "./erp-mcp-client.js";
import type { ErpConnectInput } from "@siteindex/shared";
import type { ErpScopeIds, StoredErpConnection } from "./erp-credential-vault.js";

const credentials: ErpConnectInput = {
  endpoint: "http://10.77.0.9:8111/rpc",
  username: "fixture-user",
  password: "fixture-secret-value",
  brand: "Fixture Brand",
  shop: "Fixture Shop",
  country: "Fixture Country",
};
const scopeIds: ErpScopeIds = { brand: [101, 102], shop: [201], country: [301] };
const stored: StoredErpConnection = {
  endpoint: credentials.endpoint,
  username: credentials.username,
  password: credentials.password,
  scope: { brand: credentials.brand, shop: credentials.shop, country: credentials.country },
  scopeIds,
};

function response(message: unknown, options: { status?: number; contentType?: string; session?: string } = {}): Response {
  const headers = new Headers({ "Content-Type": options.contentType ?? "application/json" });
  if (options.session) headers.set("Mcp-Session-Id", options.session);
  return new Response(options.status === 202 ? null : JSON.stringify(message), { status: options.status ?? 200, headers });
}

function rpcResponse(id: number, result: unknown, sse = false): Response {
  const message = { jsonrpc: "2.0", id, result };
  if (!sse) return response(message, { session: "fixture-session" });
  return new Response(`event: message\ndata: ${JSON.stringify(message)}\n\n`, {
    headers: { "Content-Type": "text/event-stream", "Mcp-Session-Id": "fixture-session" },
  });
}

function initializedFetcher(onTool: (name: ErpToolName, args: Record<string, unknown>) => unknown, sseTool?: string) {
  const requests: Array<{ body: Record<string, unknown>; init: RequestInit }> = [];
  const fetcher: ErpFetch = async (_url, init = {}) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    requests.push({ body, init });
    if (body.method === "initialize") return rpcResponse(body.id as number, { protocolVersion: "2025-03-26" });
    if (body.method === "notifications/initialized") return response({}, { status: 202, session: "fixture-session" });
    const params = body.params as Record<string, unknown>;
    const name = params.name as ErpToolName;
    const args = params.arguments as Record<string, unknown>;
    const content = onTool(name, args);
    const result = { structuredContent: content };
    return rpcResponse(body.id as number, result, name === sseTool);
  };
  return { fetcher, requests };
}

describe("ERP read-only MCP transport", () => {
  it("allows private IPv4 HTTP endpoints but rejects public HTTP", () => {
    expect(() => createErpMcpClient({ ...credentials, clientVersion: "0.14.0" })).not.toThrow();
    expect(() => createErpMcpClient({ ...credentials, endpoint: "https://mcp.fixture.invalid/rpc", clientVersion: "0.14.0" })).not.toThrow();
    expect(() => createErpMcpClient({ ...credentials, endpoint: "http://203.0.113.8/rpc", clientVersion: "0.14.0" })).toThrow(ErpMcpError);
  });

  it("sends the required headers, refuses redirects, and resolves each scope entity uniquely before saving", async () => {
    let saved: { projectId: string; input: ErpConnectInput; ids: ErpScopeIds } | undefined;
    const { fetcher, requests } = initializedFetcher((name, args) => {
      expect(name).toBe("resolve_entity");
      const type = args.type as keyof ErpScopeIds;
      expect(args.names).toEqual([credentials[type]]);
      return { results: [{ status: "matched", candidates: [{ ids: scopeIds[type] }] }] };
    });
    await expect(connectErp({
      projectId: "fixture-project",
      input: credentials,
      clientVersion: "0.14.0",
      fetcher,
      vault: { save: async (projectId, input, ids) => { saved = { projectId, input, ids }; } },
    })).resolves.toEqual({ connected: true, scope: { brand: "Fixture Brand", shop: "Fixture Shop", country: "Fixture Country" } });

    expect(saved).toEqual({ projectId: "fixture-project", input: credentials, ids: scopeIds });
    expect(requests[0]!.body).toMatchObject({ method: "initialize", params: { protocolVersion: "2025-03-26" } });
    for (const request of requests) {
      const init = request.init;
      expect(init.redirect).toBe("manual");
      const headers = new Headers(init.headers);
      expect(headers.get("Content-Type")).toBe("application/json");
      expect(headers.get("Accept")).toBe("application/json, text/event-stream");
      expect(headers.get("X-ERP-User")).toBe(credentials.username);
      expect(headers.get("X-ERP-Password")).toBe(credentials.password);
    }
    expect(new Headers(requests[2]!.init.headers).get("Mcp-Session-Id")).toBe("fixture-session");
  });

  it("rejects ambiguous scope and never sends non-allowlisted tools", async () => {
    let saveCount = 0;
    const { fetcher } = initializedFetcher(() => ({ results: [{ status: "matched", candidates: [{ ids: ["one"] }, { ids: ["two"] }] }] }));
    await expect(connectErp({
      projectId: "fixture-project", input: credentials, clientVersion: "0.14.0", fetcher,
      vault: { save: async () => { saveCount++; } },
    })).rejects.toMatchObject({ code: "SCOPE_AMBIGUOUS" });
    expect(saveCount).toBe(0);

    const client = createErpMcpClient({ ...credentials, clientVersion: "0.14.0", fetcher });
    await expect(client.callTool("write_order" as ErpToolName, {})).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });

  it("does not follow an HTTP redirect", async () => {
    const redirected: ErpFetch = async () => new Response(null, { status: 302, headers: { Location: "https://mcp.fixture.invalid/next" } });
    const client = createErpMcpClient({ ...credentials, clientVersion: "0.14.0", fetcher: redirected });
    await expect(client.callTool("resolve_entity", {})).rejects.toMatchObject({ code: "REDIRECT_REJECTED" });
  });

  it("rejects an HTTP redirect without exposing response details", async () => {
    const fetcher: ErpFetch = async () => new Response("fixture-secret-value", { status: 302, headers: { Location: "https://fixture.invalid/redirect" } });
    const client = createErpMcpClient({ ...credentials, clientVersion: "0.14.0", fetcher });
    await expect(client.callTool("resolve_entity", {})).rejects.toMatchObject({ code: "REDIRECT_REJECTED" });
  });

  it("accepts JSON encoded in MCP content text over the event stream transport", async () => {
    let callCount = 0;
    const fetcher: ErpFetch = async (_url, init = {}) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      callCount++;
      if (body.method === "initialize") return rpcResponse(body.id as number, {});
      if (body.method === "notifications/initialized") return response({}, { status: 202 });
      return new Response(`data: ${JSON.stringify({
        jsonrpc: "2.0",
        id: body.id,
        result: { content: [{ type: "text", text: JSON.stringify({ results: [{ status: "matched" }] }) }] },
      })}\n\n`, { headers: { "Content-Type": "text/event-stream" } });
    };
    const client = createErpMcpClient({ ...credentials, clientVersion: "0.14.0", fetcher });
    await expect(client.callTool("resolve_entity", { type: "brand", names: ["Fixture Brand"] })).resolves.toEqual({
      results: [{ status: "matched" }],
    });
    expect(callCount).toBe(3);
  });

  it("collects all pages for the 30 complete local days and verifies any returned scope IDs", async () => {
    const pageCalls: Array<{ name: ErpToolName; args: Record<string, unknown> }> = [];
    const { fetcher, requests } = initializedFetcher((name, args) => {
      pageCalls.push({ name, args });
      const page = args.page as number;
      if (name === "query_channel_product_sync") {
        return { rows: [{ "渠道子SKU": `channel-${page}`, "乐薇子SKU": `site-${page}` }], total: 2, returned: 1, truncated: page === 1 };
      }
      if (name === "query_sales") {
        return { rows: [{ "乐薇子SKU": `site-${page}`, "销量(合计)": page, SiteShopId: "201", CountryId: "301" }], total: 2, returned: 1, truncated: page === 1 };
      }
      return { rows: [{ "乐薇子SKU": "site-stock", "美国仓可售": "少量" }], total: 1, returned: 1, truncated: false };
    }, "query_sales");
    const snapshot = await collectErpSnapshot({
      projectId: "fixture-project",
      timeZone: "Asia/Singapore",
      now: new Date("2026-12-16T12:00:00.000Z"),
      clientVersion: "0.14.0",
      fetcher,
      vault: { getForProject: async () => stored },
    });

    expect(snapshot).toMatchObject({ from: "2026-11-16", to: "2026-12-15", scope: stored.scope });
    expect(snapshot.links).toHaveLength(2);
    expect(snapshot.sales).toHaveLength(2);
    expect(snapshot.stock).toHaveLength(1);
    expect(pageCalls.map(({ name, args }) => [name, args.page])).toEqual([
      ["query_channel_product_sync", 1], ["query_channel_product_sync", 2],
      ["query_sales", 1], ["query_sales", 2], ["query_goods_stock", 1],
    ]);
    for (const { args } of pageCalls) {
      expect(args.brandIds).toEqual([101, 102]);
      expect(args.shopIds).toEqual([201]);
      expect(args.countryIds).toEqual([301]);
    }
    const salesArgs = pageCalls.find(({ name }) => name === "query_sales")!.args;
    expect(salesArgs).toMatchObject({ beginDate: "2026-11-16", endDate: "2026-12-15" });
    expect(salesArgs).not.toHaveProperty("resultMode");
    expect(salesArgs).not.toHaveProperty("granularity");
    expect(requests.some(({ body }) => body.method === "tools/call")).toBe(true);
  });

  it("does not mark a truncated final page complete even when the reported total is reached", async () => {
    const { fetcher } = initializedFetcher((name) => {
      if (name !== "query_channel_product_sync") throw new Error("later table query must not run");
      return { rows: [{ "渠道子SKU": "channel-1", "乐薇子SKU": "site-1" }], total: 1, returned: 1, truncated: true };
    });
    await expect(collectErpSnapshot({
      projectId: "fixture-project", timeZone: "UTC", fetcher, clientVersion: "0.14.0",
      vault: { getForProject: async () => stored },
    })).rejects.toMatchObject({ code: "INCOMPLETE_DATA" });
  });

  it("fails closed on a returned row from another shop and exposes no remote response text", async () => {
    const { fetcher } = initializedFetcher((name) => {
      if (name === "query_channel_product_sync") return { rows: [{ "渠道子SKU": "c", "乐薇子SKU": "s" }], total: 1, returned: 1 };
      if (name === "query_sales") return { rows: [{ "乐薇子SKU": "s", "销量(合计)": 1, SiteShopId: "other-shop", CountryId: "301" }], total: 1, returned: 1 };
      return { rows: [{ "乐薇子SKU": "s", "美国仓可售": "有货" }], total: 1, returned: 1 };
    });
    try {
      await collectErpSnapshot({ projectId: "fixture-project", timeZone: "UTC", fetcher, clientVersion: "0.14.0", vault: { getForProject: async () => stored } });
      throw new Error("expected collection to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(ErpMcpError);
      expect(error).toMatchObject({ code: "INCOMPLETE_DATA" });
      expect(String(error)).not.toContain(credentials.password);
      expect(String(error)).not.toContain("other-shop");
    }
  });

  it("uses yesterday as the end date in the project timezone", () => {
    expect(lastCompleteDateRange("America/Los_Angeles", new Date("2026-12-16T02:00:00.000Z"))).toEqual({
      from: "2026-11-15",
      to: "2026-12-14",
    });
  });
});
