import type { SiteIndexApi, Unsubscribe } from "@siteindex/shared";
import { ipcChannel } from "../shared/ipc-contract.js";

export interface IpcTransport {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  listen(channel: string, listener: (payload: unknown) => void): Unsubscribe;
}

const IPC_ERROR_PREFIX = "__SITEINDEX_IPC_ERROR__:";
type UiStateApi = NonNullable<SiteIndexApi["uiState"]>;
type UpdatesApi = NonNullable<SiteIndexApi["updates"]>;
type McpHostApi = NonNullable<SiteIndexApi["mcpHost"]>;
type McpServersApi = NonNullable<SiteIndexApi["mcpServers"]>;
type SkuApi = NonNullable<SiteIndexApi["sku"]>;
type WorkspaceApi = NonNullable<SiteIndexApi["workspace"]>;
type MediaApi = NonNullable<SiteIndexApi["media"]>;
type GscApi = NonNullable<SiteIndexApi["gsc"]>;
type TodosApi = NonNullable<SiteIndexApi["todos"]>;
type ErpApi = NonNullable<SiteIndexApi["erp"]>;

function decodeIpcError(error: unknown): unknown {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "object" && error !== null && "message" in error && typeof error.message === "string"
        ? error.message
        : null;
  if (!message) return error;
  const prefixIndex = message.indexOf(IPC_ERROR_PREFIX);
  if (prefixIndex < 0) return error;

  try {
    const payload: unknown = JSON.parse(message.slice(prefixIndex + IPC_ERROR_PREFIX.length));
    if (
      typeof payload === "object" &&
      payload !== null &&
      "code" in payload &&
      typeof payload.code === "string" &&
      "message" in payload &&
      typeof payload.message === "string"
    ) {
      return payload;
    }
    return { code: "UNKNOWN", message: "桌面服务返回了无效错误信息" };
  } catch {
    return { code: "UNKNOWN", message: "桌面服务返回了无效错误信息" };
  }
}

export function createApiBridge(transport: IpcTransport): SiteIndexApi {
  const invoke = <Method extends (...args: never[]) => Promise<unknown>>(
    method: string,
    ...args: Parameters<Method>
  ): ReturnType<Method> =>
    transport
      .invoke(ipcChannel(method), ...args)
      .catch((error: unknown) => Promise.reject(decodeIpcError(error))) as ReturnType<Method>;

  const listen = <Payload>(method: string, callback: (payload: Payload) => void): Unsubscribe =>
    transport.listen(ipcChannel(method), (payload) => callback(payload as Payload));

  const api = {
    updates: {
      check: () => invoke<UpdatesApi["check"]>("updates.check"),
      download: () => invoke<UpdatesApi["download"]>("updates.download"),
      install: () => invoke<UpdatesApi["install"]>("updates.install"),
      onStatus: (callback: Parameters<UpdatesApi["onStatus"]>[0]) => listen("updates.onStatus", callback),
    },
    mcpHost: {
      status: () => invoke<McpHostApi["status"]>("mcpHost.status"),
      start: (...args) => invoke<McpHostApi["start"]>("mcpHost.start", ...args),
      stop: () => invoke<McpHostApi["stop"]>("mcpHost.stop"),
      createKey: (...args) => invoke<McpHostApi["createKey"]>("mcpHost.createKey", ...args),
      revokeKey: (...args) => invoke<McpHostApi["revokeKey"]>("mcpHost.revokeKey", ...args),
    },
    mcpServers: {
      list: (...args) => invoke<McpServersApi["list"]>("mcpServers.list", ...args),
      getJson: (...args) => invoke<McpServersApi["getJson"]>("mcpServers.getJson", ...args),
      upsertJson: (...args) => invoke<McpServersApi["upsertJson"]>("mcpServers.upsertJson", ...args),
      remove: (...args) => invoke<McpServersApi["remove"]>("mcpServers.remove", ...args),
      test: (...args) => invoke<McpServersApi["test"]>("mcpServers.test", ...args),
    },
    app: {
      version: () => invoke<SiteIndexApi["app"]["version"]>("app.version"),
      platform: () => invoke<SiteIndexApi["app"]["platform"]>("app.platform"),
    },
    settings: {
      get: () => invoke<SiteIndexApi["settings"]["get"]>("settings.get"),
      set: (...args) => invoke<SiteIndexApi["settings"]["set"]>("settings.set", ...args),
      detectBrowser: () => invoke<SiteIndexApi["settings"]["detectBrowser"]>("settings.detectBrowser"),
      cliStatus: () => invoke<SiteIndexApi["settings"]["cliStatus"]>("settings.cliStatus"),
      installCli: () => invoke<SiteIndexApi["settings"]["installCli"]>("settings.installCli"),
      chooseDirectory: (...args) =>
        invoke<SiteIndexApi["settings"]["chooseDirectory"]>("settings.chooseDirectory", ...args),
      sendTestNotification: () =>
        invoke<NonNullable<SiteIndexApi["settings"]["sendTestNotification"]>>("settings.sendTestNotification"),
      openLogs: () => invoke<NonNullable<SiteIndexApi["settings"]["openLogs"]>>("settings.openLogs"),
    },
    uiState: {
      get: (...args) => invoke<UiStateApi["get"]>("uiState.get", ...args),
      set: (...args) => invoke<UiStateApi["set"]>("uiState.set", ...args),
    },
    todos: {
      list: (...args) => invoke<TodosApi["list"]>("todos.list", ...args),
      update: (...args) => invoke<TodosApi["update"]>("todos.update", ...args),
      history: (...args) => invoke<TodosApi["history"]>("todos.history", ...args),
      listRules: (...args) => invoke<NonNullable<TodosApi["listRules"]>>("todos.listRules", ...args),
      saveRules: (...args) => invoke<NonNullable<TodosApi["saveRules"]>>("todos.saveRules", ...args),
    },
    projects: {
      list: () => invoke<SiteIndexApi["projects"]["list"]>("projects.list"),
      get: (...args) => invoke<SiteIndexApi["projects"]["get"]>("projects.get", ...args),
      detect: (...args) => invoke<SiteIndexApi["projects"]["detect"]>("projects.detect", ...args),
      inspectFeed: (...args) => invoke<SiteIndexApi["projects"]["inspectFeed"]>("projects.inspectFeed", ...args),
      create: (...args) => invoke<SiteIndexApi["projects"]["create"]>("projects.create", ...args),
      createWorkspaceOnly: (...args) =>
        invoke<NonNullable<SiteIndexApi["projects"]["createWorkspaceOnly"]>>("projects.createWorkspaceOnly", ...args),
      addExisting: (...args) => invoke<SiteIndexApi["projects"]["addExisting"]>("projects.addExisting", ...args),
      remove: (...args) => invoke<NonNullable<SiteIndexApi["projects"]["remove"]>>("projects.remove", ...args),
      updateConfig: (...args) => invoke<SiteIndexApi["projects"]["updateConfig"]>("projects.updateConfig", ...args),
      onChanged: (callback) => listen("projects.onChanged", callback),
    },
    workspace: {
      check: (...args) => invoke<WorkspaceApi["check"]>("workspace.check", ...args),
      create: (...args) => invoke<WorkspaceApi["create"]>("workspace.create", ...args),
      importCheck: (...args) => invoke<WorkspaceApi["importCheck"]>("workspace.importCheck", ...args),
      updateDirectory: (...args) => invoke<NonNullable<WorkspaceApi["updateDirectory"]>>("workspace.updateDirectory", ...args),
    },
    overview: {
      get: (...args) => invoke<SiteIndexApi["overview"]["get"]>("overview.get", ...args),
    },
    inventory: {
      summary: (...args) => invoke<SiteIndexApi["inventory"]["summary"]>("inventory.summary", ...args),
      listSkus: (...args) => invoke<SiteIndexApi["inventory"]["listSkus"]>("inventory.listSkus", ...args),
      dailyReport: (...args) => invoke<SiteIndexApi["inventory"]["dailyReport"]>("inventory.dailyReport", ...args),
      exportCsv: (...args) => invoke<SiteIndexApi["inventory"]["exportCsv"]>("inventory.exportCsv", ...args),
      skuTimeline: (...args) =>
        invoke<NonNullable<SiteIndexApi["inventory"]["skuTimeline"]>>("inventory.skuTimeline", ...args),
    },
    products: {
      list: (...args) => invoke<SiteIndexApi["products"]["list"]>("products.list", ...args),
      get: (...args) => invoke<SiteIndexApi["products"]["get"]>("products.get", ...args),
      skuBrief: (...args) =>
        invoke<NonNullable<SiteIndexApi["products"]["skuBrief"]>>("products.skuBrief", ...args),
      changes: (...args) =>
        invoke<NonNullable<SiteIndexApi["products"]["changes"]>>("products.changes", ...args),
      groupFamily: (...args) =>
        invoke<NonNullable<SiteIndexApi["products"]["groupFamily"]>>("products.groupFamily", ...args),
      setTags: (...args) => invoke<SiteIndexApi["products"]["setTags"]>("products.setTags", ...args),
      listTags: (...args) => invoke<SiteIndexApi["products"]["listTags"]>("products.listTags", ...args),
      createTag: (...args) => invoke<SiteIndexApi["products"]["createTag"]>("products.createTag", ...args),
      deleteTag: (...args) => invoke<SiteIndexApi["products"]["deleteTag"]>("products.deleteTag", ...args),
      exportCsv: (...args) => invoke<SiteIndexApi["products"]["exportCsv"]>("products.exportCsv", ...args),
    },
    sku: {
      previewGrouping: (...args) => invoke<SkuApi["previewGrouping"]>("sku.previewGrouping", ...args),
      previewFamilies: (...args) => invoke<NonNullable<SkuApi["previewFamilies"]>>("sku.previewFamilies", ...args),
      suggestRule: (...args) => invoke<NonNullable<SkuApi["suggestRule"]>>("sku.suggestRule", ...args),
    },
    seo: {
      summary: (...args) => invoke<SiteIndexApi["seo"]["summary"]>("seo.summary", ...args),
      pageBrief: (...args) => invoke<NonNullable<SiteIndexApi["seo"]["pageBrief"]>>("seo.pageBrief", ...args),
      issueCandidates: (...args) =>
        invoke<NonNullable<SiteIndexApi["seo"]["issueCandidates"]>>("seo.issueCandidates", ...args),
      internalLinkContext: (...args) =>
        invoke<NonNullable<SiteIndexApi["seo"]["internalLinkContext"]>>("seo.internalLinkContext", ...args),
      listIssues: (...args) => invoke<SiteIndexApi["seo"]["listIssues"]>("seo.listIssues", ...args),
      setIssueStatus: (...args) =>
        invoke<NonNullable<SiteIndexApi["seo"]["setIssueStatus"]>>("seo.setIssueStatus", ...args),
      setRuleIgnored: (...args) =>
        invoke<NonNullable<SiteIndexApi["seo"]["setRuleIgnored"]>>("seo.setRuleIgnored", ...args),
      getRuleSettings: (...args) =>
        invoke<NonNullable<SiteIndexApi["seo"]["getRuleSettings"]>>("seo.getRuleSettings", ...args),
      listPages: (...args) => invoke<SiteIndexApi["seo"]["listPages"]>("seo.listPages", ...args),
      listPageRows: (...args) =>
        invoke<NonNullable<SiteIndexApi["seo"]["listPageRows"]>>("seo.listPageRows", ...args),
      listLinks: (...args) => invoke<SiteIndexApi["seo"]["listLinks"]>("seo.listLinks", ...args),
      orphanPages: (...args) => invoke<SiteIndexApi["seo"]["orphanPages"]>("seo.orphanPages", ...args),
      getPage: (...args) => invoke<SiteIndexApi["seo"]["getPage"]>("seo.getPage", ...args),
      googleSiteUrl: (...args) => invoke<SiteIndexApi["seo"]["googleSiteUrl"]>("seo.googleSiteUrl", ...args),
      checkIndex: (...args) => invoke<SiteIndexApi["seo"]["checkIndex"]>("seo.checkIndex", ...args),
      indexHistory: (...args) =>
        invoke<NonNullable<SiteIndexApi["seo"]["indexHistory"]>>("seo.indexHistory", ...args),
    },
    content: {
      summary: (...args) => invoke<SiteIndexApi["content"]["summary"]>("content.summary", ...args),
      listBlog: (...args) => invoke<SiteIndexApi["content"]["listBlog"]>("content.listBlog", ...args),
      listKeywords: (...args) => invoke<SiteIndexApi["content"]["listKeywords"]>("content.listKeywords", ...args),
      listDrafts: (...args) => invoke<SiteIndexApi["content"]["listDrafts"]>("content.listDrafts", ...args),
    },
    edm: {
      summary: (...args) => invoke<SiteIndexApi["edm"]["summary"]>("edm.summary", ...args),
      candidates: (...args) =>
        invoke<NonNullable<SiteIndexApi["edm"]["candidates"]>>("edm.candidates", ...args),
      mediaGaps: (...args) =>
        invoke<NonNullable<SiteIndexApi["edm"]["mediaGaps"]>>("edm.mediaGaps", ...args),
      campaignSafety: (...args) =>
        invoke<NonNullable<SiteIndexApi["edm"]["campaignSafety"]>>("edm.campaignSafety", ...args),
      listImages: (...args) => invoke<SiteIndexApi["edm"]["listImages"]>("edm.listImages", ...args),
      setManualImage: (...args) => invoke<SiteIndexApi["edm"]["setManualImage"]>("edm.setManualImage", ...args),
      setImageSource: (...args) =>
        invoke<NonNullable<SiteIndexApi["edm"]["setImageSource"]>>("edm.setImageSource", ...args),
      setDiscountTier: (...args) =>
        invoke<NonNullable<SiteIndexApi["edm"]["setDiscountTier"]>>("edm.setDiscountTier", ...args),
      buildCommand: (...args) => invoke<SiteIndexApi["edm"]["buildCommand"]>("edm.buildCommand", ...args),
      exportIndex: (...args) => invoke<NonNullable<SiteIndexApi["edm"]["exportIndex"]>>("edm.exportIndex", ...args),
    },
    media: {
      prepare: (...args) => invoke<MediaApi["prepare"]>("media.prepare", ...args),
    },
    gsc: {
      status: () => invoke<GscApi["status"]>("gsc.status"),
      connect: () => invoke<GscApi["connect"]>("gsc.connect"),
      disconnect: () => invoke<GscApi["disconnect"]>("gsc.disconnect"),
      listProperties: (...args) => invoke<GscApi["listProperties"]>("gsc.listProperties", ...args),
      selectProperty: (...args) => invoke<GscApi["selectProperty"]>("gsc.selectProperty", ...args),
      sync: (...args) => invoke<GscApi["sync"]>("gsc.sync", ...args),
    },
    erp: {
      status: (...args) => invoke<ErpApi["status"]>("erp.status", ...args),
      connect: (...args) => invoke<ErpApi["connect"]>("erp.connect", ...args),
      sync: (...args) => invoke<ErpApi["sync"]>("erp.sync", ...args),
      snapshot: (...args) => invoke<ErpApi["snapshot"]>("erp.snapshot", ...args),
    },
    design: {
      get: (...args) => invoke<SiteIndexApi["design"]["get"]>("design.get", ...args),
    },
    readme: {
      get: (...args) => invoke<SiteIndexApi["readme"]["get"]>("readme.get", ...args),
      saveUserBlocks: (...args) => invoke<SiteIndexApi["readme"]["saveUserBlocks"]>("readme.saveUserBlocks", ...args),
      refresh: (...args) => invoke<SiteIndexApi["readme"]["refresh"]>("readme.refresh", ...args),
    },
    categories: {
      get: (...args) => invoke<SiteIndexApi["categories"]["get"]>("categories.get", ...args),
      preview: (...args) => invoke<SiteIndexApi["categories"]["preview"]>("categories.preview", ...args),
      save: (...args) => invoke<SiteIndexApi["categories"]["save"]>("categories.save", ...args),
    },
    folders: {
      list: (...args) => invoke<SiteIndexApi["folders"]["list"]>("folders.list", ...args),
      create: (...args) => invoke<SiteIndexApi["folders"]["create"]>("folders.create", ...args),
      describe: (...args) => invoke<SiteIndexApi["folders"]["describe"]>("folders.describe", ...args),
      remove: (...args) => invoke<SiteIndexApi["folders"]["remove"]>("folders.remove", ...args),
      open: (...args) => invoke<SiteIndexApi["folders"]["open"]>("folders.open", ...args),
    },
    files: {
      lastReport: (...args) => invoke<SiteIndexApi["files"]["lastReport"]>("files.lastReport", ...args),
      validate: (...args) => invoke<SiteIndexApi["files"]["validate"]>("files.validate", ...args),
      repair: (...args) => invoke<SiteIndexApi["files"]["repair"]>("files.repair", ...args),
    },
    jobs: {
      run: (...args) => invoke<SiteIndexApi["jobs"]["run"]>("jobs.run", ...args),
      cancel: (...args) => invoke<SiteIndexApi["jobs"]["cancel"]>("jobs.cancel", ...args),
      history: (...args) => invoke<SiteIndexApi["jobs"]["history"]>("jobs.history", ...args),
      running: (...args) => invoke<SiteIndexApi["jobs"]["running"]>("jobs.running", ...args),
      onProgress: (callback) => listen("jobs.onProgress", callback),
      onFinished: (callback) => listen("jobs.onFinished", callback),
    },
    schedule: {
      get: (...args) => invoke<SiteIndexApi["schedule"]["get"]>("schedule.get", ...args),
      save: (...args) => invoke<SiteIndexApi["schedule"]["save"]>("schedule.save", ...args),
      verify: (...args) => invoke<NonNullable<SiteIndexApi["schedule"]["verify"]>>("schedule.verify", ...args),
      status: () => invoke<NonNullable<SiteIndexApi["schedule"]["status"]>>("schedule.status"),
      reauthorize: () => invoke<NonNullable<SiteIndexApi["schedule"]["reauthorize"]>>("schedule.reauthorize"),
      listOrphans: () => invoke<NonNullable<SiteIndexApi["schedule"]["listOrphans"]>>("schedule.listOrphans"),
      removeOrphan: (...args) =>
        invoke<NonNullable<SiteIndexApi["schedule"]["removeOrphan"]>>("schedule.removeOrphan", ...args),
      listSystemTasks: () =>
        invoke<NonNullable<SiteIndexApi["schedule"]["listSystemTasks"]>>("schedule.listSystemTasks"),
    },
    runner: {
      get: (...args) => invoke<SiteIndexApi["runner"]["get"]>("runner.get", ...args),
      claim: (...args) => invoke<SiteIndexApi["runner"]["claim"]>("runner.claim", ...args),
    },
    skills: {
      list: () => invoke<SiteIndexApi["skills"]["list"]>("skills.list"),
      get: (...args) => invoke<SiteIndexApi["skills"]["get"]>("skills.get", ...args),
      targets: (...args) => invoke<SiteIndexApi["skills"]["targets"]>("skills.targets", ...args),
      install: (...args) => invoke<SiteIndexApi["skills"]["install"]>("skills.install", ...args),
      syncAllProjects: () => invoke<SiteIndexApi["skills"]["syncAllProjects"]>("skills.syncAllProjects"),
      cleanRetired: () => invoke<NonNullable<SiteIndexApi["skills"]["cleanRetired"]>>("skills.cleanRetired"),
    },
    shell: {
      openPath: (...args) => invoke<SiteIndexApi["shell"]["openPath"]>("shell.openPath", ...args),
      openExternal: (...args) => invoke<SiteIndexApi["shell"]["openExternal"]>("shell.openExternal", ...args),
      copyText: (...args) => invoke<SiteIndexApi["shell"]["copyText"]>("shell.copyText", ...args),
    },
  } satisfies SiteIndexApi;

  return api;
}
