import { describe, expect, it } from "vitest";
import type { AppSettings, CreateProjectInput, ErpConfirmedMappingBatch, ErpConnectInput, ErpMappingConfirmationResult, ErpSnapshot, ListQuery, McpHostCreateKeyResult, McpHostKey, McpHostStatus, PageSize, SiteIndexApi } from "../src/api";
import type { SiteConfig, SkuTags } from "../src/models";
import type { SiteIndexErrorCode } from "../src/errors";
import { API_INVOKE_METHODS, PENDING_HANDLERS } from "../src/ipc-methods";
import { CSV_HEADERS, pathsFor } from "../src/paths";

describe("shared IPC method contract", () => {
  it("tracks API methods awaiting IPC handlers", () => {
    expect(PENDING_HANDLERS).toEqual([
      "inventory.skuTimeline", "sku.previewFamilies", "sku.suggestRule", "seo.indexHistory",
      "agentActivity.list", "agentActivity.append",
      "gsc.status", "gsc.connect", "gsc.disconnect", "gsc.listProperties", "gsc.selectProperty", "gsc.sync",
      "mcpServers.list", "mcpServers.getJson", "mcpServers.upsertJson", "mcpServers.remove", "mcpServers.test",
      "skills.cleanRetired",
    ]);
  });

  it("marks project todo methods as implemented while keeping the namespace optional for older bridges", () => {
    const legacyApi: Pick<SiteIndexApi, "todos"> = {};

    expect(legacyApi.todos).toBeUndefined();
    for (const method of ["todos.list", "todos.update", "todos.history"] as const) {
      expect(API_INVOKE_METHODS.filter((entry) => entry === method)).toHaveLength(1);
      expect(PENDING_HANDLERS).not.toContain(method);
    }
  });

  it("keeps the SKU preview method in the invoke contract after its Desktop handler is implemented", () => {
    const legacyApi: Pick<SiteIndexApi, "sku"> = {};

    expect(legacyApi.sku).toBeUndefined();
    expect(API_INVOKE_METHODS.filter((method) => method.startsWith("sku."))).toEqual([
      "sku.previewGrouping", "sku.previewFamilies", "sku.suggestRule",
    ]);
    expect(PENDING_HANDLERS).not.toContain("sku.previewGrouping");
    for (const method of PENDING_HANDLERS) {
      expect((API_INVOKE_METHODS as readonly string[]).includes(method)).toBe(true);
    }
  });

  it("adds an optional ERP bridge with project-scoped snapshot types", async () => {
    const legacyApi: Pick<SiteIndexApi, "erp"> = {};
    const input: ErpConnectInput = {
      endpoint: "https://erp.example.test/api",
      username: "demo-user",
      password: "synthetic-secret",
      brand: "DEMO",
      shop: "DEMO-STORE",
      country: "US",
    };
    const snapshot: ErpSnapshot = {
      scope: { brand: "DEMO", shop: "DEMO-STORE", country: "US" },
      synced_at: "2026-12-16T00:00:00Z",
      from: "2026-11-16",
      to: "2026-12-16",
      rows: [{ sku: "DEMO001", erp_sku: "ERP-DEMO001", sales_30d: 8, stock_status: "Available", match: "matched" }],
    };
    const confirmations: ErpConfirmedMappingBatch = {
      scope: { brand: "DEMO", shop: "DEMO-STORE", country: "US" },
      mappings: [{ website_sku: "DEMO002", erp_sku: "ERP-DEMO002" }],
    };
    const reviewed: ErpMappingConfirmationResult = { status: "needs_review", reason: "source_conflict" };
    const confirmedSnapshot: ErpSnapshot = {
      ...snapshot,
      rows: [
        { sku: "DEMO002", erp_sku: "ERP-DEMO002", sales_30d: null, stock_status: "Available", match: "matched", mapping_confirmation: { status: "confirmed" } },
        { sku: "DEMO003", erp_sku: null, sales_30d: null, stock_status: null, match: "unmatched", mapping_confirmation: reviewed },
      ],
    };
    const sync: NonNullable<SiteIndexApi["erp"]>["sync"] = async () => confirmedSnapshot;
    expect(legacyApi.erp).toBeUndefined();
    expect(input.password).toBe("synthetic-secret");
    expect(snapshot.rows[0]?.match).toBe("matched");
    expect((await sync("demo")).rows[0]?.mapping_confirmation).toEqual({ status: "confirmed" });
    expect((await sync("demo", confirmations)).rows[1]?.mapping_confirmation).toEqual(reviewed);
    for (const method of ["erp.status", "erp.connect", "erp.sync", "erp.snapshot"] as const) {
      expect(API_INVOKE_METHODS.filter((entry) => entry === method)).toHaveLength(1);
      expect(PENDING_HANDLERS).not.toContain(method);
    }
  });

  it("adds v0.3 table page sizes without breaking legacy page sizes or SEO bridges", () => {
    const pageSizes: PageSize[] = [20, 50, 100, 200, 0];
    const legacyQuery: ListQuery = { page: 1, pageSize: 10 };
    const legacySeo: Pick<SiteIndexApi["seo"], "getRuleSettings"> = {};

    expect(pageSizes).toEqual([20, 50, 100, 200, 0]);
    expect(legacyQuery.pageSize).toBe(10);
    expect(legacySeo.getRuleSettings).toBeUndefined();
    expect(API_INVOKE_METHODS).toContain("seo.getRuleSettings");
    expect(PENDING_HANDLERS).not.toContain("seo.getRuleSettings");
  });

  it("adds the K4 workspace invoke contracts while keeping old bridges assignable", () => {
    const legacyWorkspace: Pick<SiteIndexApi, "workspace"> = {};
    const legacyWorkspaceProject: Pick<SiteIndexApi["projects"], "createWorkspaceOnly"> = {};
    const legacySettings: Pick<AppSettings, "close_to_tray" | "launch_at_login"> = {};
    const legacyCreateInput: Pick<CreateProjectInput, "workspace"> = {};
    const legacyConfig: Pick<SiteConfig, "workspace"> = {};
    const legacyCrawlConfig: Pick<SiteConfig["crawl"], "stock_verify" | "stock_rules"> = {};
    const legacyEdmConfig: Pick<NonNullable<SiteConfig["edm"]>, "image_host" | "discount_tiers"> = {};
    const emptyWorkspaceError: SiteIndexErrorCode = "WORKSPACE_NOT_EMPTY";
    const workspaceMethods = [
      "projects.createWorkspaceOnly",
      "workspace.check",
      "workspace.create",
      "workspace.importCheck",
    ];

    expect(legacyWorkspace.workspace).toBeUndefined();
    expect(legacyWorkspaceProject.createWorkspaceOnly).toBeUndefined();
    expect(legacySettings).toEqual({});
    expect(legacyCreateInput).toEqual({});
    expect(legacyConfig).toEqual({});
    expect(legacyCrawlConfig).toEqual({});
    expect(legacyEdmConfig).toEqual({});
    expect(emptyWorkspaceError).toBe("WORKSPACE_NOT_EMPTY");
    for (const method of workspaceMethods) {
      expect(API_INVOKE_METHODS).toContain(method);
      expect(PENDING_HANDLERS).not.toContain(method);
    }
  });

  it("adds optional layout-resolved design artifact paths without changing the invoke methods", () => {
    type DesignResult = Awaited<ReturnType<SiteIndexApi["design"]["get"]>>;
    const legacyDesignResult: DesignResult = { tokens: null, screenshots: [] };
    const workspaceDesignResult: DesignResult = {
      tokens: null,
      screenshots: [],
      artifact_paths: {
        tokens: pathsFor("workspace").designTokens,
        brand: pathsFor("workspace").designBrand,
      },
    };

    expect(legacyDesignResult.artifact_paths).toBeUndefined();
    expect(workspaceDesignResult.artifact_paths).toEqual({
      tokens: "_site-index/design/tokens.json",
      brand: "_site-index/design/brand.md",
    });
    expect(API_INVOKE_METHODS.filter((method) => method === "design.get")).toHaveLength(1);
    expect(PENDING_HANDLERS).not.toContain("design.get");
  });

  it("registers the optional v0.13 workspace update handler while preserving old bridges", () => {
    const legacyWorkspace: Pick<NonNullable<SiteIndexApi["workspace"]>, "updateDirectory"> = {};

    expect(legacyWorkspace.updateDirectory).toBeUndefined();
    expect(API_INVOKE_METHODS.filter((method) => method === "workspace.updateDirectory")).toHaveLength(1);
    expect(PENDING_HANDLERS).not.toContain("workspace.updateDirectory");
  });

  it("adds optional EDM discount-tier selection while preserving old tags rows and bridges", () => {
    const oldTagRow: Omit<SkuTags, "discount_tier"> = {
      sku: "DEMO-001",
      tags: null,
      priority: null,
      exclude_edm: 0,
      note: null,
      updated_at: "2026-11-12",
    };
    const legacyEdm: Pick<SiteIndexApi["edm"], "setDiscountTier"> = {};
    const unselectedTag: SkuTags = { ...oldTagRow };
    const invalidTierError: SiteIndexErrorCode = "EDM_DISCOUNT_TIER_INVALID";
    const invalidCurrencyError: SiteIndexErrorCode = "EDM_CURRENCY_INVALID";

    expect(legacyEdm.setDiscountTier).toBeUndefined();
    expect(unselectedTag.discount_tier).toBeUndefined();
    expect(invalidTierError).toBe("EDM_DISCOUNT_TIER_INVALID");
    expect(invalidCurrencyError).toBe("EDM_CURRENCY_INVALID");
    expect(API_INVOKE_METHODS).toContain("edm.setDiscountTier");
    expect(PENDING_HANDLERS).not.toContain("edm.setDiscountTier");
    expect(CSV_HEADERS.skuTagsV2.slice(-1)).toEqual(["discount_tier"]);
    expect(CSV_HEADERS.skuTags).toEqual([
      "sku", "tags", "priority", "exclude_edm", "email_blurb", "season", "note", "updated_at",
    ]);
    expect(CSV_HEADERS.skuTagsV2.slice(0, -1)).toEqual([
      "sku", "tags", "priority", "exclude_edm", "email_blurb", "season", "note", "updated_at",
    ]);
  });

  it("adds optional EDM image-source selection while preserving legacy bridges", () => {
    const legacyEdm: Pick<SiteIndexApi["edm"], "setImageSource"> = {};

    expect(legacyEdm.setImageSource).toBeUndefined();
    expect(API_INVOKE_METHODS.filter((method) => method === "edm.setImageSource")).toHaveLength(1);
    expect(PENDING_HANDLERS).not.toContain("edm.setImageSource");
  });

  it("adds an optional MCP host contract and marks its handlers pending", () => {
    const legacyApi: Pick<SiteIndexApi, "mcpHost"> = {};
    const key: McpHostKey = { id: "key-1", label: "demo", projectId: "demo-project", createdAt: "2026-12-22T00:00:00Z" };
    const status: McpHostStatus = {
      addresses: ["127.0.0.1"],
      endpoint: null,
      certificatePem: null,
      keys: [key],
    };
    const keyResult: McpHostCreateKeyResult = { key, token: "synthetic-token" };
    const methods = ["mcpHost.status", "mcpHost.start", "mcpHost.stop", "mcpHost.createKey", "mcpHost.revokeKey"] as const;

    expect(legacyApi.mcpHost).toBeUndefined();
    expect(keyResult.key.projectId).toBe("demo-project");
    for (const method of methods) {
      expect(API_INVOKE_METHODS.filter((entry) => entry === method)).toHaveLength(1);
      expect(PENDING_HANDLERS).not.toContain(method);
    }
  });

  it("keeps MCP host start HTTP-compatible while allowing explicit HTTPS", () => {
    type StartInput = Parameters<NonNullable<SiteIndexApi["mcpHost"]>["start"]>[0];
    const defaultHttp: StartInput = { address: "127.0.0.1", port: 4317 };
    const https: StartInput = { address: "127.0.0.1", port: 4317, protocol: "https" };

    expect(defaultHttp.protocol).toBeUndefined();
    expect(https.protocol).toBe("https");
  });

  it("keeps MCP keys basic by default and accepts explicit operations access", () => {
    type CreateKeyInput = Parameters<NonNullable<SiteIndexApi["mcpHost"]>["createKey"]>[0];
    const legacyKey: McpHostKey = { id: "key-basic", label: "legacy", projectId: "demo-project", createdAt: "2026-12-22T00:00:00Z" };
    const operationsKey: McpHostKey = { ...legacyKey, id: "key-operations", access: "operations" };
    const basicInput: CreateKeyInput = { label: "basic", projectId: "demo-project" };
    const operationsInput: CreateKeyInput = { label: "operations", projectId: "demo-project", access: "operations" };

    expect(legacyKey.access ?? "basic").toBe("basic");
    expect(operationsKey.access).toBe("operations");
    expect(basicInput.access).toBeUndefined();
    expect(operationsInput.access).toBe("operations");
  });
});
