/**
 * @siteindex/core — 工作流 A 负责。
 * 纯 Node 逻辑：抓取、库存 diff、视图、SEO、校验、README、台账、Job 编排。
 * 禁止依赖 electron；所有文件路径通过 @siteindex/shared 的 PATHS 获取。
 * 实现清单见 docs/tasks/A-core.md。
 */
import { SCHEMA_VERSION } from "@siteindex/shared";
export { atomicWrite } from "./io/atomic-write";
export { pathsForProject, resolveProjectLayout } from "./io/project-layout";
export { readCsv, writeCsv } from "./io/csv";
export { compareKeys } from "./io/compare";
export { deriveFamilyTitle, resolveGroupingMode, resolveSkuFamilies, previewSkuFamilies, suggestSkuGroupingRule } from "./inventory/sku-families";
export type { SkuFamilyResult } from "./inventory/sku-families";
export { sanitizeProductImageUrl } from "./products/image-url";
export { productPageUrlKey } from "./products/url-identity";
export { readJsonl, writeJsonl } from "./io/jsonl";
export { renderEdm } from "./edm-render";
export type { EdmRenderOptions, EdmRenderResult } from "./edm-render";
export {
  buildContextBriefMarkdown,
  buildReadmeAutoContent,
  parseReadmeAutoBlocks,
  README_AUTO_BLOCK_TITLES,
  replaceReadmeAutoBlocks,
  scanWorkspaceAssets,
} from "./readme";
export type {
  ReadmeAutoBlockId,
  ReadmeAutoContent,
  ReadmeAutoContentInput,
  WorkspaceAssetFile,
  WorkspaceAssetSection,
} from "./readme";
export { deleteLedger, upsertLedger } from "./ledger";
export type { LedgerKey, LedgerMutationOptions, LedgerMutationResult, LedgerName } from "./ledger";
export { assertRunner, CoreIOError, findConflictCopies, isConflictCopy, readRunner, withLock, writeRunner } from "./io/runner-lock";
export { assertProjectStorageLocal, inspectProjectStorageLocation } from "./io/project-storage";
export type { ProjectStorageAssessment } from "./io/project-storage";
export { applyFeedOverrides, FeedError, parseFeed, readFeeds, toSnapshot, writeSnapshot } from "./crawl/gmc-feed";
export type { FeedItem, FeedSiteConfig, FeedSnapshot, SnapshotResult, StockStatus } from "./crawl/gmc-feed";
export { runDaily, runDailyFromFile } from "./jobs/daily";
export type { DailyOptions, DailyResult, DailySnapshot } from "./jobs/daily";
export type { MediaJobCheckpoint } from "./jobs/media";
export { buildViews } from "./views/build";
export type { BuildViewsOptions, BuildViewsResult } from "./views/build";
export { createCoreService } from "./service";
export type { CoreService, CoreServiceContext } from "./service";
export { syncProjectSearchAnalytics } from "./gsc/project-service";
export type { GscProjectSyncOptions } from "./gsc/project-service";
export { readErpSnapshot, saveErpSnapshot } from "./erp/snapshot";
export type { SaveErpSnapshotInput } from "./erp/snapshot";

export { backupJobOutputs, type JobBackupResult } from "./io/job-backup";
export {
  appendAgentActivity,
  normalizeProjectRelativeOutput,
  readAgentActivity,
  type AppendAgentActivityOptions,
} from "./agent-activity";
export { computeProjectChanges } from "./changes";
export { readRemoteMcpTool } from "./remote-mcp";
export type { RemoteMcpService, RemoteMcpToolArgs, RemoteMcpToolName, RemoteMcpToolResultMap } from "./remote-mcp";
export { readOperationsMcpTool } from "./operations-mcp";
export type { OperationsMcpContext, OperationsMcpToolArgs, OperationsMcpToolName } from "./operations-mcp";
export const CORE_SCHEMA_VERSION = SCHEMA_VERSION;
