import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { getPath: vi.fn(), getVersion: vi.fn() },
  clipboard: { writeText: vi.fn() },
  dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() },
  shell: { openPath: vi.fn(), openExternal: vi.fn(), trashItem: vi.fn() },
}));

import { API_EVENT_METHODS, API_INVOKE_METHODS, PENDING_HANDLERS } from "@siteindex/shared";
import type { AppSettings, ProjectId, ReadmeSaveOptions, ScheduleConfig } from "@siteindex/shared";
import { createApiBridge } from "../../preload/api.js";
import { createJobManager } from "../job-manager.js";
import { createHandlerRegistry, serializeIpcError } from "../ipc-registry.js";
import { createIpcHandlerImplementations } from "./handlers.js";
import type { IpcContext } from "./context.js";

function testContext(): IpcContext {
  return {
    withProject: async <T>(_value: unknown, callback: (id: ProjectId) => Promise<T>) => callback("demo" as ProjectId),
    mcpHost: {
      status: vi.fn(async () => ({ addresses: ["192.168.77.5"], endpoint: null, certificatePem: null, keys: [] })),
      start: vi.fn(async () => ({ addresses: ["192.168.77.5"], endpoint: "https://192.168.77.5:18443/mcp", certificatePem: "synthetic-public-certificate", keys: [] })),
      stop: vi.fn(async () => ({ addresses: ["192.168.77.5"], endpoint: null, certificatePem: null, keys: [] })),
      createKey: vi.fn(async () => ({ key: { id: "synthetic-key", label: "Synthetic agent", projectId: "demo" as ProjectId, createdAt: "2026-12-22T00:00:00Z" }, token: "synthetic-one-time-token" })),
      revokeKey: vi.fn(async () => undefined),
    },
    mcpServers: {
      list: vi.fn(async () => []),
      getJson: vi.fn(async () => '{\n  "mcpServers": {}\n}'),
      upsertJson: vi.fn(async () => []),
      remove: vi.fn(async () => []),
      test: vi.fn(async () => ({
        name: "synthetic-mcp",
        transport: "http" as const,
        ok: true,
        tested_at: "2026-12-28T00:00:00Z",
        message: "连接成功。",
      })),
    },
    core: {
      workspace: {
        check: vi.fn(async () => ({ ok: true, invalid_entries: [] })),
        create: vi.fn(async () => ({ path: "C:/projects/demo", created: ["README.md"] })),
        importCheck: vi.fn(async () => ({ issues: [], repaired: [] })),
        updateDirectory: vi.fn(async () => ({ issues: [], repaired: [] })),
      },
      invalidate: vi.fn(),
      design: { get: vi.fn(async () => ({ tokens: null, screenshots: [] })) },
      projects: {
        createWorkspaceOnly: vi.fn(async () => ({ id: "workspace-demo" })),
        resolveProject: vi.fn(() => "C:/projects/demo"),
      },
      categories: {
        get: vi.fn(async () => ({ mode: "feed" })),
        preview: vi.fn(async () => ({ categories: [], unmapped: 0 })),
        save: vi.fn(async () => ({ categories: [], unmapped: 0 })),
      },
      sku: {
        previewGrouping: vi.fn(async () => ({
          parents: 1,
          children: 2,
          samples: [{ parent: "parent", children: ["parent-A", "parent-B"] }],
          unmatched: 1,
        })),
        previewFamilies: vi.fn(async () => ({
          mode: "auto",
          parents: 1,
          children: 2,
          by_reason: { item_group: 2 },
          samples: [{ parent: "DEMO", children: ["DEMO-A", "DEMO-B"], reason: "item_group" }],
          unmatched: 0,
        })),
        suggestRule: vi.fn(async () => ({
          ok: true,
          rule: { type: "regex", value: "^(.+)-[A-Za-z]$", parent_source: "auto" },
        })),
      },
      edm: {
        renderIndex: vi.fn(async () => ({
          content: "# Synthetic EDM\n",
          sku_count: 2,
          missing_image_count: 1,
        })),
      },
    },
    assertProjectStorageLocal: vi.fn(async () => undefined),
    projects: { resolveProject: vi.fn(() => "C:/projects/demo") },
    saveEdmSkuIndex: vi.fn(async () => ({
      status: "created" as const,
      file_name: "sku-index.md",
      sku_count: 2,
      missing_image_count: 1,
    })),
    jobs: {
      run: vi.fn(async () => ({ runId: "2026-10-28-index-check" })),
      runMedia: vi.fn(async () => ({ runId: "2026-10-28-media" })),
    },
    erpCredentialVault: {
      status: vi.fn(async () => ({ connected: false })),
      save: vi.fn(async () => undefined),
      getForProject: vi.fn(async () => null),
    },
    clientVersion: "0.14.0",
  } as unknown as IpcContext;
}

function apiBridgeFor(context: IpcContext) {
  const registry = createHandlerRegistry(createIpcHandlerImplementations(context));
  return createApiBridge({
    invoke: async (channel, ...args) => {
      const handler = registry.get(channel);
      if (!handler) throw new Error(`Missing IPC handler for ${channel}`);
      try {
        return await handler(...args);
      } catch (error) {
        throw serializeIpcError(error);
      }
    },
    listen: () => () => undefined,
  });
}

describe("IPC handler completeness", () => {
  it.each([true, false])("passes protected saves and revisions through preload and IPC (runner=%s)", async (isRunner) => {
    const context = testContext();
    const options: ReadmeSaveOptions = { revision: "old", dirty_paths: ["overview"], clear: ["focus"] };
    const blocks = { overview: "new", focus: "", rules: "keep" };
    const saveReadme = vi.fn(async () => undefined);
    Object.assign(context.core, {
      readme: { saveUserBlocks: saveReadme, get: vi.fn(async () => ({ revision: "readme-new" })) },
      schedule: {
        get: vi.fn(async () => ({ config: schedule, revision: "schedule-read" })),
        save: vi.fn(async () => ({ config: schedule, revision: "schedule-new" })),
      },
      runner: { get: vi.fn(async () => ({ is_this_device: isRunner })) },
    });
    const schedule: ScheduleConfig = {
      daily: { enabled: false, time: "01:00" }, validate: { enabled: false, time: "02:00" },
      weekly: { enabled: false, time: "03:00" }, readme: { enabled: false, time: "04:00" },
      monthly: { enabled: false, time: "05:00" },
      options: { wake_to_run: false, run_if_missed: false, notify_on_failure: false, validate_after_sync: false },
    };
    Object.assign(context, {
      scheduler: { getState: vi.fn(async () => ({ config: schedule, registered: true })) },
      reconcileSchedules: vi.fn(async () => ({})),
    });
    vi.mocked(context.core.categories.save).mockResolvedValueOnce({
      categories: [], uncategorized: 0, multi_matched: 0, candidates: [], revision: "categories-new",
    });
    const api = apiBridgeFor(context);
    await expect(api.readme.saveUserBlocks("demo", blocks, options)).resolves.toBeUndefined();
    expect(saveReadme).toHaveBeenCalledWith("demo", blocks, options);
    await expect(api.readme.get("demo")).resolves.toMatchObject({ revision: "readme-new" });
    const configOptions = { revision: "old", dirty_paths: ["categories.mode"], clear: ["categories.rules"] };
    await expect(api.categories.save("demo", { mode: "feed" }, configOptions)).resolves.toMatchObject({ revision: "categories-new" });
    expect(context.core.categories.save).toHaveBeenCalledWith("demo", { mode: "feed" }, configOptions);
    await expect(api.schedule.get("demo")).resolves.toMatchObject({ revision: "schedule-read" });
    await expect(api.schedule.save("demo", schedule, configOptions)).resolves.toMatchObject({
      revision: "schedule-new", registered: isRunner,
    });
    expect(context.core.schedule.save).toHaveBeenCalledWith("demo", schedule, configOptions);
    vi.mocked(context.core.schedule.save).mockRejectedValueOnce({ code: "CONFIG_INVALID", message: "配置已更新" });
    await expect(api.schedule.save("demo", schedule, configOptions)).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });

  it("forwards project config revision, dirty fields, and explicit clear to Core", async () => {
    const context = testContext();
    const patch = { seo: { core_keywords: ["bird feeder"], competitors: [] } };
    const options = { revision: "fresh-revision", dirty_paths: ["seo.core_keywords", "seo.competitors"], clear: ["seo.competitors"] };
    const updated = { seo: patch.seo };
    const updateConfig = vi.fn(async (_id: unknown, _patch: unknown, savedOptions?: { revision?: string }) => {
      if (savedOptions?.revision === "stale-revision")
        throw { code: "CONFIG_INVALID", message: "配置已在别处更新，请刷新后重试。" };
      return updated;
    });
    Object.assign(context.core.projects, { updateConfig });
    const handler = createIpcHandlerImplementations(context)["projects.updateConfig"];

    await expect(handler?.("demo", patch, options)).resolves.toBe(updated);
    expect(updateConfig).toHaveBeenCalledWith("demo", patch, options);
    await expect(handler?.("demo", patch, { ...options, revision: "stale-revision" }))
      .rejects.toMatchObject({ code: "CONFIG_INVALID" });
    await expect(handler?.("demo", patch)).resolves.toBe(updated);
    expect(updateConfig).toHaveBeenLastCalledWith("demo", patch, undefined);
  });

  it("forwards protected settings options to the store", async () => {
    const context = testContext();
    const patch = { notify: { on_failure: false } };
    const options = { revision: "synthetic-revision", dirty_paths: ["notify.on_failure"] };
    const result = { notify: { on_failure: false }, revision: "updated-revision" };
    const set = vi.fn(async () => result);
    const logError = vi.fn();
    Object.assign(context, { settings: { set }, settingsChanged: vi.fn(async () => undefined), logError });
    const handler = createIpcHandlerImplementations(context)["settings.set"];
    await expect(handler?.(patch, options)).resolves.toBe(result);
    expect(set).toHaveBeenCalledWith(patch, options);
    set.mockRejectedValueOnce({ code: "CONFIG_INVALID", message: "配置冲突" });
    await expect(handler?.(patch, options)).rejects.toMatchObject({
      code: "CONFIG_INVALID", error_detail: { code: "CONFIG_INVALID", operation: "settings.set" },
    });
    expect(logError).toHaveBeenCalledWith(expect.objectContaining({ operation: "settings.set", stack: expect.any(String) }));
  });

  it("implements every SiteIndexApi invoke method, including optional namespaces", () => {
    const implementations = createIpcHandlerImplementations(testContext());
    const apiMethods = new Set<string>(API_INVOKE_METHODS);
    const pendingMethods = new Set(PENDING_HANDLERS);
    const registeredMethods = Object.keys(implementations);
    const registeredSet = new Set(registeredMethods);
    const missingMethods = API_INVOKE_METHODS.filter((method) => !registeredSet.has(method));

    expect([...pendingMethods].filter((method) => !apiMethods.has(method))).toEqual([]);
    expect(PENDING_HANDLERS).toHaveLength(pendingMethods.size);
    expect(registeredMethods.filter((method) => !apiMethods.has(method))).toEqual([]);
    expect(missingMethods.filter((method) => !pendingMethods.has(method))).toEqual([]);
    expect(registeredSet.has("media.prepare")).toBe(true);
    expect(registeredSet.has("edm.exportIndex")).toBe(true);
    expect(registeredSet.has("edm.setDiscountTier")).toBe(true);
    expect(registeredSet.has("sku.previewFamilies")).toBe(true);
    expect(registeredSet.has("sku.suggestRule")).toBe(true);
    expect(API_INVOKE_METHODS).toContain("uiState.get");
    expect(API_INVOKE_METHODS).toContain("updates.check");
    expect(API_EVENT_METHODS).toContain("updates.onStatus");
    expect(registeredSet.has("erp.status")).toBe(true);
    expect(registeredSet.has("erp.connect")).toBe(true);
    expect(registeredSet.has("erp.sync")).toBe(true);
    expect(registeredSet.has("erp.snapshot")).toBe(true);
    expect(registeredSet.has("mcpHost.status")).toBe(true);
    expect(registeredSet.has("mcpHost.start")).toBe(true);
    expect(registeredSet.has("mcpHost.stop")).toBe(true);
    expect(registeredSet.has("mcpHost.createKey")).toBe(true);
    expect(registeredSet.has("mcpHost.revokeKey")).toBe(true);
    expect(registeredSet.has("mcpServers.list")).toBe(true);
    expect(registeredSet.has("mcpServers.getJson")).toBe(true);
    expect(registeredSet.has("mcpServers.upsertJson")).toBe(true);
    expect(registeredSet.has("mcpServers.remove")).toBe(true);
    expect(registeredSet.has("mcpServers.test")).toBe(true);
  });

  it("forwards SKU family config, examples and rule suggestion options through preload and project-scoped IPC", async () => {
    const context = testContext();
    const withProject = vi.spyOn(context, "withProject");
    const api = apiBridgeFor(context);
    const config = {
      enabled: true,
      mode: "auto",
      use_fallback_rule: true,
      rule: { type: "separator", value: "-" },
    } as const;
    const examples = [{ parent: "DEMO", child: "DEMO-A" }, { parent: "DEMO", child: "DEMO-B" }];

    await expect(api.sku?.previewFamilies?.("demo-project", config)).resolves.toMatchObject({
      mode: "auto", by_reason: { item_group: 2 },
    });
    expect(withProject).toHaveBeenNthCalledWith(1, "demo-project", expect.any(Function));
    expect(context.core.sku.previewFamilies).toHaveBeenCalledWith("demo", config);
    expect(context.core.sku.previewGrouping).not.toHaveBeenCalled();

    await expect(api.sku?.suggestRule?.("demo-project", examples)).resolves.toEqual({
      ok: true,
      rule: { type: "regex", value: "^(.+)-[A-Za-z]$", parent_source: "auto" },
    });
    expect(withProject).toHaveBeenNthCalledWith(2, "demo-project", expect.any(Function));
    expect(context.core.sku.suggestRule).toHaveBeenCalledWith("demo", examples);

    const options = { mode: "auto", existing_rule: config.rule } as const;
    await api.sku?.suggestRule?.("demo-project", examples, options);
    expect(withProject).toHaveBeenNthCalledWith(3, "demo-project", expect.any(Function));
    expect(context.core.sku.suggestRule).toHaveBeenNthCalledWith(2, "demo", examples, options);
  });

  it("passes only the rule to previewGrouping when Core lacks previewFamilies", async () => {
    const context = testContext();
    Object.assign(context.core, { sku: { previewGrouping: context.core.sku.previewGrouping } });
    const api = apiBridgeFor(context);
    const rule = { type: "separator", value: "-" } as const;

    await expect(api.sku?.previewFamilies?.("demo", { enabled: true, mode: "auto", rule })).resolves.toMatchObject({
      parents: 1, children: 2, unmatched: 1,
    });
    expect(context.core.sku.previewGrouping).toHaveBeenCalledWith("demo", rule);
  });

  it("routes project MCP server methods through the preload bridge and validates parameters", async () => {
    const context = testContext();
    const api = apiBridgeFor(context);

    await expect(api.mcpServers?.list("demo")).resolves.toEqual([]);
    await expect(
      api.mcpServers?.upsertJson("demo", '{"mcpServers":{"synthetic-mcp":{"url":"https://mcp.example.test/mcp"}}}', {
        previousName: "old-mcp",
      }),
    ).resolves.toEqual([]);
    expect(context.mcpServers?.upsertJson).toHaveBeenCalledWith(
      "demo",
      '{"mcpServers":{"synthetic-mcp":{"url":"https://mcp.example.test/mcp"}}}',
      { previousName: "old-mcp" },
    );
    await expect(api.mcpServers?.getJson("demo", "synthetic-mcp")).resolves.toContain("mcpServers");
    await expect(api.mcpServers?.test("demo", "synthetic-mcp")).resolves.toMatchObject({
      name: "synthetic-mcp",
      transport: "http",
      ok: true,
    });
    await expect(api.mcpServers?.remove("demo", "synthetic-mcp")).resolves.toEqual([]);
    await expect(api.mcpServers?.getJson("demo", "   ")).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });

  it("routes the ERP status method through the preload bridge without exposing credentials", async () => {
    const context = testContext();
    Object.assign(context.erpCredentialVault, {
      status: vi.fn(async () => ({ connected: true, scope: { brand: "Fixture Brand", shop: "Fixture Shop", country: "Fixture Country" } })),
    });
    const api = apiBridgeFor(context);

    await expect(api.erp?.status("demo")).resolves.toEqual({
      connected: true,
      scope: { brand: "Fixture Brand", shop: "Fixture Shop", country: "Fixture Country" },
    });
  });

  it("delegates design, categories, and index-check requests to core and the JobManager", async () => {
    const context = testContext();
    const implementations = createIpcHandlerImplementations(context);

    await expect(implementations["design.get"]?.("demo")).resolves.toEqual({ tokens: null, screenshots: [] });
    await expect(implementations["categories.get"]?.("demo")).resolves.toEqual({ mode: "feed" });
    await expect(implementations["categories.preview"]?.("demo", { mode: "feed" })).resolves.toEqual({
      categories: [],
      unmapped: 0,
    });
    await expect(implementations["categories.save"]?.("demo", { mode: "feed" })).resolves.toEqual({
      categories: [],
      unmapped: 0,
    });
    await expect(implementations["sku.previewGrouping"]?.("demo", { type: "suffix", value: "-A" })).resolves.toEqual({
      parents: 1,
      children: 2,
      samples: [{ parent: "parent", children: ["parent-A", "parent-B"] }],
      unmatched: 1,
    });
    await expect(implementations["seo.checkIndex"]?.("demo")).resolves.toEqual({ runId: "2026-10-28-index-check" });
    await expect(implementations["media.prepare"]?.({ project: "demo", skus: ["fictional-sku"] })).resolves.toEqual({
      runId: "2026-10-28-media",
    });
    expect(context.jobs.run).toHaveBeenCalledWith({ projectPath: "C:/projects/demo", job: "index-check" });
    expect(context.jobs.runMedia).toHaveBeenCalledWith({
      projectPath: "C:/projects/demo",
      job: "media",
      skus: ["fictional-sku"],
    });
  });

  it("routes the optional EDM discount-tier bridge method to Core and returns its result", async () => {
    const context = testContext();
    const setDiscountTier = vi.fn(async (_id: ProjectId, sku: string, discountTier: number | null) => ({
      sku,
      discount_tier: discountTier,
    }));
    Object.assign(context.core.edm, { setDiscountTier });
    const api = apiBridgeFor(context);

    await expect(api.edm.setDiscountTier?.("demo", "parent-row", 25)).resolves.toEqual({
      sku: "parent-row",
      discount_tier: 25,
    });
    expect(setDiscountTier).toHaveBeenCalledWith("demo", "parent-row", 25);
  });

  it("rejects malformed media requests before starting a worker", async () => {
    const context = testContext();
    const handler = createIpcHandlerImplementations(context)["media.prepare"];
    if (!handler) throw new Error("media.prepare handler missing");

    await expect(
      Promise.resolve().then(() => handler({ project: "demo", skus: ["fictional-sku", 1] })),
    ).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });
    await expect(Promise.resolve().then(() => handler({ project: "demo", skus: [] }))).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });
    expect(context.jobs.runMedia).not.toHaveBeenCalled();
  });

  it("keeps the real media IPC handler away from the credential vault until Core is ready", async () => {
    const settings: AppSettings = {
      device_id: "fixture-device",
      device_name: "Fixture Device",
      projects_root: "",
      extra_projects: [],
      cache_dir: "C:/Fixture/cache",
      browser: { channel: "msedge", executable_path: "C:/Fixture/msedge.exe" },
      notify: { on_failure: true, on_success: false, oos_threshold: 0.12, dingtalk_webhook: null },
      skill_platforms: [],
      conflict_patterns: [],
    };
    const getSettings = vi.fn(async () => settings);
    const getWordPressCredential = vi.fn(async () => ({
      username: "fixture-user",
      applicationPassword: "fixture-app-password",
    }));
    const fork = vi.fn(() => {
      throw new Error("media worker must stay gated");
    });
    const context = testContext();
    context.jobs = createJobManager({
      workerPath: "fixture-worker.js",
      getSettings,
      isMediaJobReady: () => false,
      getWordPressCredential,
      resolveProject: () => "C:/projects/demo",
      fork,
      emitProgress: vi.fn(),
      emitFinished: vi.fn(),
      notify: vi.fn(),
    });
    const bridge = apiBridgeFor(context);
    await expect(bridge.media?.prepare({ project: "demo", skus: ["fixture-sku"] })).rejects.toMatchObject({
      code: "NOT_IMPLEMENTED",
      message: "当前桌面版本尚未接入媒体准备 Core Job。",
    });
    expect(getSettings).not.toHaveBeenCalled();
    expect(getWordPressCredential).not.toHaveBeenCalled();
    expect(fork).not.toHaveBeenCalled();
  });

  it("routes EDM export through the Core renderer and Desktop native save service", async () => {
    const context = testContext();
    const bridge = apiBridgeFor(context);

    await expect(bridge.edm.exportIndex?.("demo")).resolves.toEqual({
      status: "created",
      file_name: "sku-index.md",
      sku_count: 2,
      missing_image_count: 1,
    });
    expect(context.core.edm.renderIndex).toHaveBeenCalledWith("demo");
    expect(context.saveEdmSkuIndex).toHaveBeenCalledWith("C:/projects/demo", {
      content: "# Synthetic EDM\n",
      sku_count: 2,
      missing_image_count: 1,
    });
  });

  it("forwards workspace validation and creation to Core without changing their inputs", async () => {
    const context = testContext();
    const implementations = createIpcHandlerImplementations(context);
    const createInput = {
      targetDir: "C:/Fixture/workspace",
      domain: "fixture.example.test",
      brand: { name: "Fixture", voice: "清晰" },
      platform: "other" as const,
      esp_presets: [],
    };

    await expect(implementations["workspace.check"]?.("C:/Fixture/workspace")).resolves.toEqual({
      ok: true,
      invalid_entries: [],
    });
    await expect(implementations["workspace.create"]?.(createInput)).resolves.toEqual({
      path: "C:/projects/demo",
      created: ["README.md"],
    });
    expect(context.core.workspace.check).toHaveBeenCalledWith("C:/Fixture/workspace");
    expect(context.core.workspace.create).toHaveBeenCalledWith(createInput);
  });

  it("forwards workspace import checks and invalidates Core after applied repairs", async () => {
    const context = testContext();
    const implementations = createIpcHandlerImplementations(context);
    const handler = implementations["workspace.importCheck"];
    const cleanResult = { issues: [], repaired: [] };
    const repairedResult = { issues: [], repaired: ["_site-index/workspace.json"] };

    vi.mocked(context.core.workspace.importCheck)
      .mockResolvedValueOnce(cleanResult)
      .mockResolvedValueOnce(repairedResult);

    await expect(handler?.("demo")).resolves.toEqual(cleanResult);
    expect(context.core.workspace.importCheck).toHaveBeenNthCalledWith(1, "demo", undefined);
    expect(context.core.invalidate).not.toHaveBeenCalled();

    await expect(handler?.("demo", { apply: true })).resolves.toEqual(repairedResult);
    expect(context.core.workspace.importCheck).toHaveBeenNthCalledWith(2, "demo", { apply: true });
    expect(context.core.invalidate).toHaveBeenCalledWith("C:/projects/demo");
  });

  it("forwards workspace directory updates, guards applied writes, and invalidates repaired projects", async () => {
    const context = testContext();
    const implementations = createIpcHandlerImplementations(context);
    const handler = implementations["workspace.updateDirectory"];
    const checkResult = {
      issues: [{ path: ".siteindex-skills", code: "directory_missing", message: "缺少技能目录。", auto_fixable: true }],
      repaired: [],
    };
    const appliedResult = { issues: [], repaired: [".siteindex-skills"] };
    vi.mocked(context.core.workspace.updateDirectory)
      .mockResolvedValueOnce(checkResult)
      .mockResolvedValueOnce(appliedResult);

    await expect(handler?.("demo")).resolves.toEqual(checkResult);
    expect(context.core.workspace.updateDirectory).toHaveBeenNthCalledWith(1, "demo", undefined);
    expect(context.assertProjectStorageLocal).not.toHaveBeenCalled();
    expect(context.core.invalidate).not.toHaveBeenCalled();

    await expect(handler?.("demo", { apply: true })).resolves.toEqual(appliedResult);
    expect(context.assertProjectStorageLocal).toHaveBeenCalledWith("C:/projects/demo");
    expect(context.core.workspace.updateDirectory).toHaveBeenNthCalledWith(2, "demo", { apply: true });
    expect(context.core.invalidate).toHaveBeenCalledWith("C:/projects/demo");
  });

  it("registers a workspace-only project handler", () => {
    const context = testContext();
    const implementations = createIpcHandlerImplementations(context);
    expect(implementations["projects.createWorkspaceOnly"]).toBeTypeOf("function");
  });
});
