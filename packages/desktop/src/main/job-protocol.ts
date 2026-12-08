import type { AppSettings, JobName, JobProgress, JobRequest, JobResult, JobTrigger } from "@siteindex/shared";
import { isValidMediaSkuRecoveryPartition, type MediaSkuRecoveryPartition } from "@siteindex/shared";
import type { WordPressCredential } from "../shared/wordpress-credential-types.js";

export type JobStartRequest = Omit<JobRequest, "trigger"> & { trigger: JobTrigger };

export interface JobWorkerContext {
  deviceId: string;
  deviceName: string;
  cacheDir: string;
  browserPath?: string | null;
  /** E2E harness only. Production main never enables HTTP loopback for media. */
  testOnlyAllowLoopbackHttp?: boolean;
  /** Main-to-worker only. Never part of JobRequest, argv, or environment. */
  wordpressCredential?: WordPressCredential;
}

export interface JobWorkerStartMessage {
  type: "run";
  request: JobStartRequest;
  context: JobWorkerContext;
}

export type JobWorkerMessage =
  | { type: "ready" }
  | { type: "started"; runId: string; startedAt: string }
  | { type: "progress"; progress: JobProgress }
  | { type: "finished"; result: JobResult; oosRate: number | null }
  | { type: "fatal"; message: string };

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isJobName(value: unknown): value is JobName {
  return (
    value === "daily" ||
    value === "weekly" ||
    value === "monthly" ||
    value === "validate" ||
    value === "readme" ||
    value === "design" ||
    value === "index-check" ||
    value === "views" ||
    value === "init" ||
    value === "media"
  );
}

export function isJobProgress(value: unknown): value is JobProgress {
  if (!isRecord(value)) return false;
  return (
    typeof value.runId === "string" &&
    typeof value.projectPath === "string" &&
    isJobName(value.job) &&
    (typeof value.pct === "number" || value.pct === null) &&
    (value.level === "info" || value.level === "warn" || value.level === "error") &&
    typeof value.message === "string" &&
    typeof value.at === "string"
  );
}

export function isJobResult(value: unknown): value is JobResult {
  if (!isRecord(value)) return false;
  const isCompleteResult =
    typeof value.runId === "string" &&
    isJobName(value.job) &&
    (value.status === "ok" || value.status === "partial" || value.status === "failed" || value.status === "skipped") &&
    typeof value.exitCode === "number" &&
    typeof value.summary === "string";
  if (!isCompleteResult) return false;
  return value.job !== "media" || isValidMediaSkuRecoveryPartition(value);
}

export function matchesMediaRecoveryRequest(
  value: unknown,
  requestedSkus: readonly string[],
): value is MediaSkuRecoveryPartition {
  if (!isValidMediaSkuRecoveryPartition(value)) return false;
  const expected = [...new Set(requestedSkus)];
  return (
    value.media_requested_skus.length === expected.length &&
    value.media_requested_skus.every((sku, index) => sku === expected[index])
  );
}

export function shouldNotify(settings: AppSettings, result: JobResult, oosRate: number | null, notifyOnFailure?: boolean): boolean {
  if (result.status === "skipped") return false;
  const failed = result.status === "failed" || (result.status === "partial" && (
    (result.errors?.length ?? 0) > 0 || result.steps?.some((step) => step.status === "failed") ||
    result.media_results?.some((step) => step.status === "failed")
  ));
  if (failed) return settings.notify.on_failure && notifyOnFailure !== false;
  if ((result.status === "ok" || result.status === "partial") && settings.notify.on_success) return true;
  const threshold = settings.notify.oos_threshold;
  return (
    result.job === "daily" &&
    result.status !== "failed" &&
    threshold !== null &&
    oosRate !== null &&
    oosRate >= threshold
  );
}
