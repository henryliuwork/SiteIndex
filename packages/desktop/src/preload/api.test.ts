import { describe, expect, it, vi } from "vitest";
import { createApiBridge } from "./api.js";

describe("MCP host API bridge", () => {
  it("forwards status, start, stop, createKey, and revokeKey", async () => {
    const status = { addresses: ["192.168.77.5"], endpoint: null, certificatePem: null, keys: [] };
    const created = {
      key: { id: "key-1", label: "Synthetic agent", projectId: "fixture-project", createdAt: "2026-12-22T00:00:00Z" },
      token: "synthetic-one-time-token",
    };
    const responses: unknown[] = [status, status, status, status, created, undefined];
    const invoke = vi.fn(async () => responses.shift());
    const bridge = createApiBridge({ invoke, listen: () => () => undefined });

    await expect(bridge.mcpHost?.status()).resolves.toEqual(status);
    await expect(bridge.mcpHost?.start({ address: "192.168.77.5", port: 18443 })).resolves.toEqual(status);
    await expect(bridge.mcpHost?.start({ address: "192.168.77.5", port: 18443, protocol: "https" })).resolves.toEqual(status);
    await expect(bridge.mcpHost?.stop()).resolves.toEqual(status);
    await expect(bridge.mcpHost?.createKey({ label: "Synthetic agent", projectId: "fixture-project" })).resolves.toEqual(created);
    await expect(bridge.mcpHost?.revokeKey("key-1")).resolves.toBeUndefined();
    expect(invoke.mock.calls).toEqual([
      ["si:mcpHost.status"],
      ["si:mcpHost.start", { address: "192.168.77.5", port: 18443 }],
      ["si:mcpHost.start", { address: "192.168.77.5", port: 18443, protocol: "https" }],
      ["si:mcpHost.stop"],
      ["si:mcpHost.createKey", { label: "Synthetic agent", projectId: "fixture-project" }],
      ["si:mcpHost.revokeKey", "key-1"],
    ]);
  });
});

describe("createApiBridge IPC errors", () => {
  it("preserves a production media readiness error through the transparent bridge", async () => {
    const invoke = vi.fn(async () => {
      throw new Error(
        'Error invoking remote method \'si:media.prepare\': Error: __SITEINDEX_IPC_ERROR__:{"code":"NOT_IMPLEMENTED","message":"当前桌面版本尚未接入媒体准备 Core Job。","detail":"Core media Job 尚未就绪。"}',
      );
    });
    const bridge = createApiBridge({ invoke, listen: () => () => undefined });

    await expect(bridge.media?.prepare({ project: "fixture-project", skus: ["fixture-sku"] })).rejects.toMatchObject({
      code: "NOT_IMPLEMENTED",
      message: "当前桌面版本尚未接入媒体准备 Core Job。",
    });
    expect(invoke).toHaveBeenCalledWith("si:media.prepare", { project: "fixture-project", skus: ["fixture-sku"] });
  });

  it("forwards EDM index export through the API bridge", async () => {
    const exported = {
      status: "created" as const,
      path: "_site-index/edm/sku-index.md" as const,
      sku_count: 2,
      missing_image_count: 1,
    };
    const invoke = vi.fn(async () => exported);
    const bridge = createApiBridge({ invoke, listen: () => () => undefined });

    await expect(bridge.edm.exportIndex?.("fixture-project")).resolves.toEqual(exported);
    expect(invoke).toHaveBeenCalledWith("si:edm.exportIndex", "fixture-project");
  });

  it("forwards per-SKU EDM image source selections through the API bridge", async () => {
    const rows = [
      { sku: "fictional-sku", preferred_source: "manual" as const },
      { sku: "fictional-sku", preferred_source: "feed" as const },
    ];
    const invoke = vi.fn(async () => rows.shift());
    const bridge = createApiBridge({ invoke, listen: () => () => undefined });

    await expect(bridge.edm.setImageSource?.("fixture-project", "fictional-sku", "manual")).resolves.toEqual({
      sku: "fictional-sku",
      preferred_source: "manual",
    });
    await expect(bridge.edm.setImageSource?.("fixture-project", "fictional-sku", "feed")).resolves.toEqual({
      sku: "fictional-sku",
      preferred_source: "feed",
    });
    expect(invoke.mock.calls).toEqual([
      ["si:edm.setImageSource", "fixture-project", "fictional-sku", "manual"],
      ["si:edm.setImageSource", "fixture-project", "fictional-sku", "feed"],
    ]);
  });

  it("forwards EDM discount tier selection and clearing through the API bridge", async () => {
    const results = [
      { sku: "parent-row", discount_tier: 25 },
      { sku: "parent-row", discount_tier: null },
    ];
    const invoke = vi.fn(async () => results.shift());
    const bridge = createApiBridge({ invoke, listen: () => () => undefined });

    await expect(bridge.edm.setDiscountTier?.("fixture-project", "parent-row", 25)).resolves.toEqual({
      sku: "parent-row",
      discount_tier: 25,
    });
    await expect(bridge.edm.setDiscountTier?.("fixture-project", "parent-row", null)).resolves.toEqual({
      sku: "parent-row",
      discount_tier: null,
    });
    expect(invoke.mock.calls).toEqual([
      ["si:edm.setDiscountTier", "fixture-project", "parent-row", 25],
      ["si:edm.setDiscountTier", "fixture-project", "parent-row", null],
    ]);
  });

  it("restores an uncertain EDM export outcome without reporting success", async () => {
    const bridge = createApiBridge({
      invoke: async () => {
        throw new Error(
          'Error invoking remote method \'si:edm.exportIndex\': Error: __SITEINDEX_IPC_ERROR__:{"code":"EDM_EXPORT_OUTCOME_UNKNOWN","message":"无法确认清单写入结果，请检查文件后重试。","detail":"写入后确认丢失"}',
        );
      },
      listen: () => () => undefined,
    });

    await expect(bridge.edm.exportIndex?.("fixture-project")).rejects.toMatchObject({
      code: "EDM_EXPORT_OUTCOME_UNKNOWN",
      message: "无法确认清单写入结果，请检查文件后重试。",
      detail: "写入后确认丢失",
    });
  });

  it("passes persisted media recovery fields through jobs.history without filling old records", async () => {
    const rows = [
      {
        run_id: "2026-11-10-media-current",
        job: "media" as const,
        started_at: "2026-11-10T10:00:00.000Z",
        finished_at: "2026-11-10T10:05:00.000Z",
        status: "partial" as const,
        media_requested_skus: ["fixture-sku-a", "fixture-sku-b"],
        media_batch_state: "outcome_unknown" as const,
        media_results: [{ sku: "fixture-sku-a", status: "uploaded" as const }],
        media_unknown_skus: ["fixture-sku-b"],
        media_not_started_skus: [],
      },
      {
        run_id: "2026-11-09-media-old",
        job: "media" as const,
        started_at: "2026-11-09T10:00:00.000Z",
        finished_at: "2026-11-09T10:05:00.000Z",
        status: "failed" as const,
      },
    ];
    const invoke = vi.fn(async () => rows);
    const bridge = createApiBridge({ invoke, listen: () => () => undefined });

    await expect(bridge.jobs.history("fixture-project", 50)).resolves.toEqual(rows);
    expect(invoke).toHaveBeenCalledWith("si:jobs.history", "fixture-project", 50);
  });

  it("forwards workspace checks, creation, import checks, and directory updates", async () => {
    const check = { ok: true, invalid_entries: [] };
    const created = { path: "C:/Fixture/workspace", created: ["README.md"] };
    const imported = { issues: [], repaired: ["_site-index/workspace.json"] };
    const updated = { issues: [], repaired: [".siteindex-skills"] };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === "si:workspace.check") return check;
      if (channel === "si:workspace.create") return created;
      if (channel === "si:workspace.importCheck") return imported;
      if (channel === "si:workspace.updateDirectory") return updated;
      return undefined;
    });
    const bridge = createApiBridge({ invoke, listen: () => () => undefined });
    const workspaceInput = {
      targetDir: "C:/Fixture/workspace",
      domain: "fixture.example.test",
      brand: { name: "Fixture", voice: "清晰" },
      platform: "other" as const,
      esp_presets: [],
    };

    await expect(bridge.workspace?.check("C:/Fixture/workspace")).resolves.toEqual(check);
    await expect(bridge.workspace?.create(workspaceInput)).resolves.toEqual(created);
    await expect(bridge.workspace?.importCheck("fixture-project", { apply: true })).resolves.toEqual(imported);
    await expect(bridge.workspace?.updateDirectory?.("fixture-project", { apply: true })).resolves.toEqual(updated);
    expect(invoke.mock.calls).toEqual([
      ["si:workspace.check", "C:/Fixture/workspace"],
      ["si:workspace.create", workspaceInput],
      ["si:workspace.importCheck", "fixture-project", { apply: true }],
      ["si:workspace.updateDirectory", "fixture-project", { apply: true }],
    ]);
  });

  it("forwards empty workspace project creation through the API bridge", async () => {
    const created = { id: "fixture-workspace" };
    const input = {
      url: "https://fixture.example.test",
      brand: { name: "Fixture Workspace" },
      markets: ["US"],
      projects_root: "C:/Fixture/projects",
      folder_name: "fixture-workspace",
      workspace: { enabled: true, platform: "woocommerce" as const, esp_presets: ["mailchimp"] },
    };
    const invoke = vi.fn(async () => created);
    const bridge = createApiBridge({ invoke, listen: () => () => undefined });

    await expect(bridge.projects.createWorkspaceOnly?.(input)).resolves.toEqual(created);
    expect(invoke).toHaveBeenCalledWith("si:projects.createWorkspaceOnly", input);
  });

  it("forwards Todo findings, manual status and notes, and history through the API bridge", async () => {
    const findingResult = {
      items: [],
      scan: { status: "complete" as const, evaluated_at: "2026-11-13T10:00:00.000Z" },
    };
    const statusResult = {
      dedupe_key: "todo:v1:fixture",
      status: "in_progress" as const,
      note: null,
      updated_at: "2026-11-13T10:01:00.000Z",
    };
    const noteResult = { ...statusResult, note: "synthetic review note", updated_at: "2026-11-13T10:02:00.000Z" };
    const historyResult = [
      {
        event_id: "fixture-event-1",
        dedupe_key: "todo:v1:fixture",
        action: "status_changed" as const,
        from_status: "open" as const,
        to_status: "in_progress" as const,
        changed_at: "2026-11-13T10:01:00.000Z",
      },
    ];
    const responses = [findingResult, statusResult, noteResult, historyResult];
    const invoke = vi.fn(async () => responses.shift());
    const bridge = createApiBridge({ invoke, listen: () => () => undefined });

    await expect(bridge.todos?.list("fixture-project")).resolves.toEqual(findingResult);
    await expect(
      bridge.todos?.update("fixture-project", { dedupe_key: "todo:v1:fixture", status: "in_progress" }),
    ).resolves.toEqual(statusResult);
    await expect(
      bridge.todos?.update("fixture-project", { dedupe_key: "todo:v1:fixture", note: "synthetic review note" }),
    ).resolves.toEqual(noteResult);
    await expect(bridge.todos?.history("fixture-project", "todo:v1:fixture")).resolves.toEqual(historyResult);
    expect(invoke.mock.calls).toEqual([
      ["si:todos.list", "fixture-project"],
      ["si:todos.update", "fixture-project", { dedupe_key: "todo:v1:fixture", status: "in_progress" }],
      ["si:todos.update", "fixture-project", { dedupe_key: "todo:v1:fixture", note: "synthetic review note" }],
      ["si:todos.history", "fixture-project", "todo:v1:fixture"],
    ]);
  });

  it("forwards read-only system task listing through the API bridge", async () => {
    const rows = [
      {
        taskName: "\\SiteIndex\\fixture-store-daily",
        projectId: "fixture-store",
        orphaned: false,
        job: "daily",
        systemState: "Ready",
        lastRunAt: null,
        lastResult: "0",
        nextRunAt: "2026-11-06T02:00:00+08:00",
        triggerSummary: "每个工作日 02:00",
        commandPath: "C:\\Fixture\\SiteIndex.exe",
        configMatches: true,
        differences: [],
      },
    ];
    const invoke = vi.fn(async (channel: string) => (channel === "si:schedule.listSystemTasks" ? rows : undefined));
    const bridge = createApiBridge({ invoke, listen: () => () => undefined });

    await expect(bridge.schedule.listSystemTasks?.()).resolves.toEqual(rows);
    expect(invoke).toHaveBeenCalledWith("si:schedule.listSystemTasks");
  });

  it("forwards listing and removal of orphaned system tasks", async () => {
    const orphan = {
      taskName: "\\SiteIndex\\sample-store-daily",
      path: "C:\\Fixture\\sample-store",
      reason: "missing",
    };
    const invoke = vi.fn(async (channel: string) => (channel === "si:schedule.listOrphans" ? [orphan] : undefined));
    const bridge = createApiBridge({ invoke, listen: () => () => undefined });

    await expect(bridge.schedule.listOrphans?.()).resolves.toEqual([
      { taskName: "\\SiteIndex\\sample-store-daily", path: "C:\\Fixture\\sample-store", reason: "missing" },
    ]);
    await expect(bridge.schedule.removeOrphan?.("\\SiteIndex\\sample-store-daily")).resolves.toBeUndefined();
    expect(invoke.mock.calls).toEqual([
      ["si:schedule.listOrphans"],
      ["si:schedule.removeOrphan", "\\SiteIndex\\sample-store-daily"],
    ]);
  });

  it("forwards project removal and restores a task cleanup warning", async () => {
    const invoke = vi.fn(async () => {
      throw new Error(
        'Error invoking remote method: __SITEINDEX_IPC_ERROR__:{"code":"UNKNOWN","message":"项目已取消登记，但注销系统计划任务需要管理员授权。"}',
      );
    });
    const bridge = createApiBridge({ invoke, listen: () => () => undefined });
    await expect(bridge.projects.remove?.("fictional")).rejects.toMatchObject({
      code: "UNKNOWN",
      message: expect.stringContaining("项目已取消登记"),
    });
    expect(invoke).toHaveBeenCalledWith("si:projects.remove", "fictional");
  });
  it("restores a serialized error when Electron prefixes the remote method context", async () => {
    const bridge = createApiBridge({
      invoke: async () => {
        throw new Error(
          'Error invoking remote method \'si:projects.inspectFeed\': Error: __SITEINDEX_IPC_ERROR__:{"code":"FEED_INVALID","message":"Feed 地址无效","detail":"HTTP 403"}',
        );
      },
      listen: () => () => undefined,
    });

    await expect(
      bridge.projects.inspectFeed(["https://example.test/feed.xml"], {
        sku_field: "id",
        category_depth: 2,
      }),
    ).rejects.toMatchObject({
      code: "FEED_INVALID",
      message: "Feed 地址无效",
      detail: "HTTP 403",
    });
  });

  it("preserves unrelated transport errors", async () => {
    const transportError = new Error("IPC channel unavailable");
    const bridge = createApiBridge({
      invoke: async () => {
        throw transportError;
      },
      listen: () => () => undefined,
    });

    await expect(bridge.projects.inspectFeed([], { sku_field: "id", category_depth: 2 })).rejects.toBe(transportError);
  });

  it("forwards SKU grouping previews through the API bridge", async () => {
    const result = {
      parents: 1,
      children: 2,
      samples: [{ parent: "parent", children: ["parent-A", "parent-B"] }],
      unmatched: 1,
    };
    const invoke = vi.fn(async () => result);
    const bridge = createApiBridge({ invoke, listen: () => () => undefined });
    const rule = { type: "suffix" as const, value: "-A" };

    await expect(bridge.sku?.previewGrouping("demo", rule)).resolves.toEqual(result);
    expect(invoke).toHaveBeenCalledWith("si:sku.previewGrouping", "demo", rule);
  });

  it("restores Core validation errors from SKU grouping IPC", async () => {
    const bridge = createApiBridge({
      invoke: async () => {
        throw new Error(
          'Error invoking remote method \'si:sku.previewGrouping\': Error: __SITEINDEX_IPC_ERROR__: {"code":"CONFIG_INVALID","message":"SKU 分组规则无效","detail":"正则表达式语法无效"}',
        );
      },
      listen: () => () => undefined,
    });

    await expect(bridge.sku?.previewGrouping("demo", { type: "regex", value: "[" })).rejects.toMatchObject({
      code: "CONFIG_INVALID",
      message: "SKU 分组规则无效",
      detail: "正则表达式语法无效",
    });
  });

  it("forwards SEO issue and rule status updates through the API bridge", async () => {
    const results = [{ updated: 1 }, { updated: 2 }, { updated: 2 }, { updated: 1 }];
    const invoke = vi.fn(async () => results.shift());
    const bridge = createApiBridge({ invoke, listen: () => () => undefined });
    const singleInput = {
      targets: [{ url: "https://shop.example.test/page-a", rule: "desc_missing" as const }],
      status: "ignored" as const,
    };
    const batchInput = {
      targets: [
        { url: "https://shop.example.test/page-a", rule: "desc_missing" as const },
        { url: "https://shop.example.test/page-b", rule: "title_missing" as const },
      ],
      status: "fixed" as const,
    };

    await expect(bridge.seo.setIssueStatus?.("demo", singleInput)).resolves.toEqual({ updated: 1 });
    await expect(bridge.seo.setIssueStatus?.("demo", batchInput)).resolves.toEqual({ updated: 2 });
    await expect(bridge.seo.setRuleIgnored?.("demo", "desc_missing", true)).resolves.toEqual({ updated: 2 });
    await expect(bridge.seo.setRuleIgnored?.("demo", "desc_missing", false)).resolves.toEqual({ updated: 1 });
    expect(invoke.mock.calls).toEqual([
      ["si:seo.setIssueStatus", "demo", singleInput],
      ["si:seo.setIssueStatus", "demo", batchInput],
      ["si:seo.setRuleIgnored", "demo", "desc_missing", true],
      ["si:seo.setRuleIgnored", "demo", "desc_missing", false],
    ]);
  });

  it("forwards SEO rule settings through the API bridge", async () => {
    const settings = [
      {
        rule: "title_missing" as const,
        name: "缺少标题",
        description: "页面缺少标题。",
        severity: "high" as const,
        pending_count: 3,
        ignored: false,
        ignored_urls: [],
      },
    ];
    const invoke = vi.fn(async () => settings);
    const bridge = createApiBridge({ invoke, listen: () => () => undefined });

    await expect(bridge.seo.getRuleSettings?.("demo")).resolves.toEqual(settings);
    expect(invoke).toHaveBeenCalledWith("si:seo.getRuleSettings", "demo");
  });
});
