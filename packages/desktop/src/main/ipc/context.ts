import { assertProjectStorageLocal as assertCoreProjectStorageLocal, type CoreService, type CoreServiceContext } from "@siteindex/core";
import type {
  AppSettings,
  EdmSkuIndexExportResult,
  GscSyncInput,
  GscSyncResult,
  ProjectId,
  SiteIndexApi,
  SiteIndexError,
} from "@siteindex/shared";
import type { GscProjectSyncOptions } from "@siteindex/core";
import type { JobManager } from "../job-manager.js";
import type { ProjectCatalog } from "../project-catalog.js";
import type { ScheduleRuntimeStatus, SystemScheduler } from "../scheduler/schedule.js";
import type { SettingsStore } from "../settings-store.js";
import type { UiStateStore } from "../ui-state-store.js";
import type { UpdateService } from "../update-service.js";
import type { SkillService } from "../skill-service.js";
import type { DesktopIntegrations } from "../desktop-integrations.js";
import type { AddExistingTimingCallback, AddExistingTraceWriter } from "../add-existing-trace.js";
import type { GscOAuthService } from "../gsc-oauth.js";
import type { ErpCredentialVault } from "../erp-credential-vault.js";

export interface IpcDependencies {
  logError?: CoreServiceContext["logError"];
  settings: SettingsStore;
  uiState: UiStateStore;
  updates: UpdateService;
  mcpHost?: NonNullable<SiteIndexApi["mcpHost"]>;
  mcpServers?: NonNullable<SiteIndexApi["mcpServers"]>;
  core: CoreService;
  projects: ProjectCatalog;
  /** Optional test seam; production defaults to Core's authoritative classifier. */
  assertProjectStorageLocal?: (projectPath: string) => Promise<void>;
  settingsChanged: (value: AppSettings, reconcile?: boolean, onTiming?: AddExistingTimingCallback) => Promise<void>;
  jobs: JobManager;
  saveEdmSkuIndex?: (
    projectRoot: string,
    rendered: Awaited<ReturnType<CoreService["edm"]["renderIndex"]>>,
  ) => Promise<EdmSkuIndexExportResult>;
  scheduler: SystemScheduler;
  reconcileSchedules: (
    allowElevation: boolean,
    knownEntries?: Awaited<ReturnType<ProjectCatalog["refresh"]>>,
    onTiming?: AddExistingTimingCallback,
    removedProjectIds?: string[],
  ) => Promise<ScheduleRuntimeStatus>;
  reconcileProjectScheduleInBackground?: (id: ProjectId) => void;
  waitForProjectScheduleReconciliation?: (id: ProjectId) => Promise<void>;
  traceAddExisting?: AddExistingTraceWriter;
  onRunnerClaimed?: (id: ProjectId, projectPath: string) => Promise<void>;
  notifyProjectChanged?: (id: ProjectId) => void;
  gscOAuth: GscOAuthService;
  gscClientIdConfigured: boolean;
  syncGscProjectSearchAnalytics: (
    projectPath: string,
    input: GscSyncInput,
    options: GscProjectSyncOptions,
  ) => Promise<GscSyncResult>;
  skills: SkillService;
  desktopIntegrations: DesktopIntegrations;
  erpCredentialVault: ErpCredentialVault;
  clientVersion: string;
}

export interface IpcContext extends IpcDependencies {
  assertProjectStorageLocal(projectPath: string): Promise<void>;
  withProject<T>(value: unknown, callback: (id: ProjectId) => Promise<T>): Promise<T>;
}

export function createIpcContext(dependencies: IpcDependencies): IpcContext {
  return {
    ...dependencies,
    assertProjectStorageLocal: dependencies.assertProjectStorageLocal ?? assertCoreProjectStorageLocal,
    async withProject<T>(value: unknown, callback: (id: ProjectId) => Promise<T>): Promise<T> {
      if (typeof value !== "string" || !value.trim()) {
        throw {
          code: "PROJECT_NOT_FOUND",
          message: "项目标识无效。",
          detail: String(value),
        } satisfies SiteIndexError;
      }
      const id = value as ProjectId;
      await dependencies.projects.ensureProject(id, await dependencies.settings.get());
      return callback(id);
    },
  };
}
