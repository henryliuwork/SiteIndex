import type { SiteIndexApi, Unsubscribe } from "./api";

export const API_INVOKE_METHODS = [
  "updates.check",
  "updates.download",
  "updates.install",
  "app.version",
  "app.platform",
  "mcpHost.status",
  "mcpHost.start",
  "mcpHost.stop",
  "mcpHost.createKey",
  "mcpHost.revokeKey",
  "mcpServers.list",
  "mcpServers.getJson",
  "mcpServers.upsertJson",
  "mcpServers.remove",
  "mcpServers.test",
  "settings.get",
  "settings.set",
  "settings.detectBrowser",
  "settings.cliStatus",
  "settings.installCli",
  "settings.chooseDirectory",
  "settings.sendTestNotification",
  "settings.openLogs",
  "uiState.get",
  "uiState.set",
  "todos.list",
  "todos.update",
  "todos.history",
  "todos.listRules",
  "todos.saveRules",
  "projects.list",
  "projects.get",
  "projects.detect",
  "projects.inspectFeed",
  "projects.create",
  "projects.createWorkspaceOnly",
  "projects.addExisting",
  "projects.remove",
  "projects.updateConfig",
  "workspace.check",
  "workspace.create",
  "workspace.importCheck",
  "workspace.updateDirectory",
  "overview.get",
  "inventory.summary",
  "inventory.listSkus",
  "inventory.dailyReport",
  "inventory.exportCsv",
  "inventory.skuTimeline",
  "products.list",
  "products.get",
  "products.skuBrief",
  "products.changes",
  "products.groupFamily",
  "products.setTags",
  "products.listTags",
  "products.createTag",
  "products.deleteTag",
  "products.exportCsv",
  "sku.previewGrouping",
  "sku.previewFamilies",
  "sku.suggestRule",
  "seo.summary",
  "seo.listIssues",
  "seo.pageBrief",
  "seo.issueCandidates",
  "seo.internalLinkContext",
  "seo.setIssueStatus",
  "seo.setRuleIgnored",
  "seo.listPages",
  "seo.listPageRows",
  "seo.listLinks",
  "seo.orphanPages",
  "seo.getPage",
  "seo.getRuleSettings",
  "seo.googleSiteUrl",
  "seo.checkIndex",
  "seo.indexHistory",
  "content.summary",
  "content.listBlog",
  "content.listKeywords",
  "content.listDrafts",
  "edm.summary",
  "edm.listImages",
  "edm.candidates",
  "edm.mediaGaps",
  "edm.campaignSafety",
  "edm.setManualImage",
  "edm.setImageSource",
  "edm.setDiscountTier",
  "edm.buildCommand",
  "edm.exportIndex",
  "media.prepare",
  "gsc.status",
  "gsc.connect",
  "gsc.disconnect",
  "gsc.listProperties",
  "gsc.selectProperty",
  "gsc.sync",
  "erp.status",
  "erp.connect",
  "erp.sync",
  "erp.snapshot",
  "design.get",
  "readme.get",
  "readme.saveUserBlocks",
  "readme.refresh",
  "categories.get",
  "categories.preview",
  "categories.save",
  "folders.list",
  "folders.create",
  "folders.describe",
  "folders.remove",
  "folders.open",
  "files.lastReport",
  "files.validate",
  "files.repair",
  "jobs.run",
  "jobs.cancel",
  "jobs.history",
  "jobs.running",
  "agentActivity.list",
  "agentActivity.append",
  "schedule.get",
  "schedule.save",
  "schedule.verify",
  "schedule.listOrphans",
  "schedule.removeOrphan",
  "schedule.status",
  "schedule.reauthorize",
  "schedule.listSystemTasks",
  "runner.get",
  "runner.claim",
  "skills.list",
  "skills.get",
  "skills.targets",
  "skills.install",
  "skills.syncAllProjects",
  "skills.cleanRetired",
  "shell.openPath",
  "shell.openExternal",
  "shell.copyText",
] as const;

export const API_EVENT_METHODS = [
  "projects.onChanged",
  "jobs.onProgress",
  "jobs.onFinished",
  "updates.onStatus",
] as const;

export const PENDING_HANDLERS: readonly string[] = [
  "inventory.skuTimeline",
  "sku.previewFamilies",
  "sku.suggestRule",
  "seo.indexHistory",
  "agentActivity.list",
  "agentActivity.append",
  "gsc.status",
  "gsc.connect",
  "gsc.disconnect",
  "gsc.listProperties",
  "gsc.selectProperty",
  "gsc.sync",
  "mcpServers.list",
  "mcpServers.getJson",
  "mcpServers.upsertJson",
  "mcpServers.remove",
  "mcpServers.test",
  "skills.cleanRetired",
];

export type ApiInvokeMethod = (typeof API_INVOKE_METHODS)[number];

type ApiMethodPaths<Api> = {
  [Namespace in keyof Api]-?: {
    [Method in keyof NonNullable<Api[Namespace]>]-?: NonNullable<NonNullable<Api[Namespace]>[Method]> extends (
      ...args: infer _Args
    ) => unknown
      ? `${Extract<Namespace, string>}.${Extract<Method, string>}`
      : never;
  }[keyof NonNullable<Api[Namespace]>];
}[keyof Api];

type ApiEventPaths<Api> = {
  [Namespace in keyof Api]-?: {
    [Method in keyof NonNullable<Api[Namespace]>]-?: NonNullable<NonNullable<Api[Namespace]>[Method]> extends (
      ...args: infer _Args
    ) => infer Result
      ? Result extends Unsubscribe
        ? `${Extract<Namespace, string>}.${Extract<Method, string>}`
        : never
      : never;
  }[keyof NonNullable<Api[Namespace]>];
}[keyof Api];

type Assert<T extends true> = T;
type IsExact<Left, Right> = [Left] extends [Right] ? ([Right] extends [Left] ? true : false) : false;

// SiteIndexApi 中的每个可调用方法必须且只能归入 invoke 或事件契约清单。
type ApiInvokeMethodsAreComplete = Assert<
  IsExact<Exclude<ApiMethodPaths<SiteIndexApi>, ApiEventPaths<SiteIndexApi>>, ApiInvokeMethod>
>;
type ApiEventMethodsAreComplete = Assert<IsExact<ApiEventPaths<SiteIndexApi>, ApiEventMethod>>;
type ApiMethodListsAreDisjoint = Assert<Extract<ApiInvokeMethod, ApiEventMethod> extends never ? true : false>;
export type ApiContractCoverage =
  | ApiInvokeMethodsAreComplete
  | ApiEventMethodsAreComplete
  | ApiMethodListsAreDisjoint;

export type ApiEventMethod = (typeof API_EVENT_METHODS)[number];
