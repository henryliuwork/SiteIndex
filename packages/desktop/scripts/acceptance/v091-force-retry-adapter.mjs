import { readFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import {
  assertForcedDailyResult,
  assertGuardAbort,
  createSyntheticGmcFeedServer,
  createSyntheticWorkspaceProject,
  readHistoryViaIpc,
  readJsonl,
  registerSyntheticProject,
  snapshotGuardOutputs,
  V091_DAILY_FIXTURE,
} from "./v091-force-grouping-fixtures.mjs";

const RETRY_DIALOG = "确认强制重试？";
const RETRY_BUTTON = "强制重试";
const PROJECT_ID = V091_DAILY_FIXTURE.projectId;

function assertion(message) {
  const error = new Error(message);
  error.acceptanceStatus = "assertion_failed";
  return error;
}

function runsFile(profile, projectId) {
  return path.join(profile.layout.projectRoot, projectId, "_site-index", "logs", "runs.jsonl");
}

function assertJobResult(result, expectedStatus, expectedExitCode, label) {
  if (result?.job !== "daily" || result?.status !== expectedStatus || result?.exitCode !== expectedExitCode) {
    throw assertion(`${label} returned an unexpected daily result`);
  }
}

export function assertLegacyGuardHistory(runLog, runId) {
  if (!/^\d{4}-\d{2}-\d{2}-daily$/u.test(runId)
    || runLog?.run_id !== runId || runLog?.job !== "daily" || runLog?.status !== "failed"
    || !Array.isArray(runLog?.errors) || runLog.errors.length === 0 || runLog.exit_code !== undefined) {
    throw assertion("The v0.9.0 guard record did not match its legacy status/errors fields");
  }
}

export function assertGuardHistory(runLog, runId) {
  if (!/^\d{4}-\d{2}-\d{2}-daily$/u.test(runId)
    || runLog?.run_id !== runId || runLog?.job !== "daily" || runLog?.status !== "failed"
    || runLog?.exit_code !== 3) {
    throw assertion("Daily guard history did not retain its real run date and exit code 3");
  }
}

export function findDailyHistory(history, status, exitCode) {
  const match = history.find((row) => /^\d{4}-\d{2}-\d{2}-daily$/u.test(row?.run_id)
    && row.job === "daily" && row.status === status && (exitCode === undefined || row.exit_code === exitCode));
  if (!match) throw assertion("The expected daily run was missing from Core history");
  return match;
}

export function assertExecutionHistoryLink(executionId, historyId) {
  if (!/^\d{4}-\d{2}-\d{2}-daily$/u.test(historyId)
    || typeof executionId !== "string" || !executionId.startsWith(historyId + "-")) {
    throw assertion("Desktop execution ID was not linked to its date-scoped Core history ID");
  }
}

function assertFileRun(rows, runId, status, exitCode) {
  const matches = rows.filter((row) => row.run_id === runId);
  if (matches.length !== 1 || matches[0].job !== "daily" || matches[0].status !== status
    || (exitCode !== undefined && matches[0].exit_code !== exitCode)) {
    throw assertion("runs.jsonl did not contain exactly one expected daily result");
  }
  return matches[0];
}

function assertBuffersEqual(before, after, label) {
  for (const [relative, bytes] of Object.entries(before ?? {})) {
    if (!Buffer.isBuffer(bytes) || !Buffer.isBuffer(after?.[relative]) || !bytes.equals(after[relative])) {
      throw assertion(`${label} changed protected output ${relative}`);
    }
  }
}

async function navigateToRuns(page, projectId, runId) {
  await page.evaluate(({ id, focusedRun }) => {
    window.location.hash = `#/p/${id}/runs${focusedRun ? `?run=${encodeURIComponent(focusedRun)}` : ""}`;
  }, { id: projectId, focusedRun: runId ?? "" });
  await page.getByRole("button", { name: "立即运行", exact: true }).waitFor({ state: "visible" });
}

async function beginCompletionRecording(page) {
  await page.evaluate(() => {
    if (typeof window.__v091StopRecording === "function") window.__v091StopRecording();
    window.__v091FinishedResults = [];
    window.__v091StopRecording = window.siteindex.jobs.onFinished((result) => {
      window.__v091FinishedResults.push(result);
    });
  });
}

export function resetCompletionRecordingState() {
  window.__v091FinishedResults = [];
}

async function clearCompletionRecording(page) {
  await page.evaluate(resetCompletionRecordingState);
}

async function waitForFinishedResult(page, label, timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await page.evaluate(() => window.__v091FinishedResults?.[0] ?? null);
    if (result) return result;
    await pause(200);
  }
  throw assertion(`${label} did not produce a jobs.onFinished result`);
}

async function runDailyFromUi(page, itemId, noteIpc, label) {
  await clearCompletionRecording(page);
  await page.getByRole("button", { name: "立即运行", exact: true }).click();
  await page.getByRole("button", { name: "每日同步", exact: true }).click();
  noteIpc({ operation: "jobs.run", itemId, job: "daily", source: "installed-ui" });
  return waitForFinishedResult(page, label);
}

async function assertNotRunning(page, projectId, itemId, noteIpc, label) {
  noteIpc({ operation: "jobs.running", itemId, phase: label });
  const running = await page.evaluate((id) => window.siteindex.jobs.running(id), projectId);
  if (running !== null) throw assertion(`${label} unexpectedly left a daily job running`);
}

async function waitUntilRetryDisabled(page, retryButton) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (await retryButton.isDisabled()) return;
    await pause(100);
  }
  throw assertion("The retry action remained enabled while the confirmed daily job was running");
}

async function waitUntilVisible(locator, label) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (await locator.isVisible()) return;
    await pause(100);
  }
  throw assertion(`${label} was not visible during the running daily job`);
}

export function v091ForceRetryHandlers(ids) {
  return Object.fromEntries(ids.filter((id) => id === 87).map((id) => [id, forceRetryAdapter()]));
}

function forceRetryAdapter() {
  let feed;
  let projectId;
  let projectDir;
  let sourceRunId;
  let sourceExecutionRunId;
  let retryRunId;
  let candidateGuardExecutionId;
  let baselineRunsBytes;
  let baselineGuardOutputs;
  let forcedRunResult;
  let forcedRunId;
  let finalGuardRunId;
  let finalGuardOutputs;
  let cancellationVerified = false;
  let forcedFinishCount = 0;
  let restoredGuardVerified = false;

  return {
    reportEvidence: () => ({ execution_and_history_ids_separate: sourceExecutionRunId !== sourceRunId,
      cancelled_retry_started_no_job: cancellationVerified, confirmed_retry_finish_count: forcedFinishCount,
      ordinary_guard_still_blocks: restoredGuardVerified }),
    async baselineUi({ page, profile, noteIpc }) {
      feed = await createSyntheticGmcFeedServer(V091_DAILY_FIXTURE.allSkus);
      const fixture = await createSyntheticWorkspaceProject({
        profile,
        projectId: PROJECT_ID,
        feedUrl: feed.feedUrl,
        skus: [],
        legacyGrouping: false,
      });
      projectDir = fixture.projectDir;
      const registered = await registerSyntheticProject(page, profile, projectDir, 87, noteIpc);
      projectId = registered.projectId;
      await beginCompletionRecording(page);
      await navigateToRuns(page, projectId);

      feed.setSkus(V091_DAILY_FIXTURE.allSkus);
      const initial = await runDailyFromUi(page, 87, noteIpc, "Initial synthetic daily sync");
      assertJobResult(initial, "ok", 0, "Initial synthetic daily sync");

      feed.setSkus([V091_DAILY_FIXTURE.allSkus[0]]);
      const beforeGuard = await snapshotGuardOutputs(projectDir);
      const blocked = await runDailyFromUi(page, 87, noteIpc, "Baseline removal-threshold guard");
      assertJobResult(blocked, "failed", 3, "Baseline removal-threshold guard");
      sourceExecutionRunId = blocked.runId;
      const history = await readHistoryViaIpc(page, projectId, 87, noteIpc);
      const guardLog = findDailyHistory(history, "failed", undefined);
      sourceRunId = guardLog.run_id;
      assertExecutionHistoryLink(sourceExecutionRunId, sourceRunId);
      assertLegacyGuardHistory(guardLog, sourceRunId);
      assertBuffersEqual(beforeGuard, await snapshotGuardOutputs(projectDir), "Baseline guard refusal");
    },
    async verifyBaselineIpc({ page, noteIpc }) {
      if (!projectId || !sourceRunId) throw new Error("v0.9.1 row 87 baseline UI did not create its guard record");
      const history = await readHistoryViaIpc(page, projectId, 87, noteIpc);
      assertLegacyGuardHistory(history.find((row) => row.run_id === sourceRunId), sourceRunId);
    },
    async verifyBaselineFile({ profile }) {
      if (!projectId || !sourceRunId) throw new Error("v0.9.1 row 87 baseline identity is missing");
      const rows = await readJsonl(runsFile(profile, projectId));
      const legacyGuard = assertFileRun(rows, sourceRunId, "failed");
      assertLegacyGuardHistory(legacyGuard, sourceRunId);
      baselineRunsBytes = await readFile(runsFile(profile, projectId));
      baselineGuardOutputs = await snapshotGuardOutputs(projectDir);
    },
    async candidateUi({ page, profile, noteIpc }) {
      if (!projectId || !sourceRunId || !baselineRunsBytes || !baselineGuardOutputs) {
        throw new Error("v0.9.1 row 87 compatibility snapshot is missing");
      }
      if (!(await readFile(runsFile(profile, projectId))).equals(baselineRunsBytes)) {
        throw assertion("Candidate startup changed the baseline run history before the retry");
      }
      assertBuffersEqual(baselineGuardOutputs, await snapshotGuardOutputs(projectDir),
        "Candidate startup");
      await navigateToRuns(page, projectId, sourceRunId);
      const legacyEntry = page.getByTestId(`runs-history-entry-${sourceRunId}`);
      await legacyEntry.waitFor({ state: "visible" });
      if (await legacyEntry.getByRole("button", { name: RETRY_BUTTON, exact: true }).count() !== 0) {
        throw assertion("The legacy baseline guard failure exposed a force-retry action");
      }
      await beginCompletionRecording(page);
      await navigateToRuns(page, projectId);
      const beforeCandidateGuard = await snapshotGuardOutputs(projectDir);
      const candidateGuard = await runDailyFromUi(page, 87, noteIpc, "Candidate removal-threshold guard");
      assertJobResult(candidateGuard, "failed", 3, "Candidate removal-threshold guard");
      candidateGuardExecutionId = candidateGuard.runId;
      const candidateHistory = await readHistoryViaIpc(page, projectId, 87, noteIpc);
      const candidateGuardLog = findDailyHistory(candidateHistory, "failed", 3);
      retryRunId = candidateGuardLog.run_id;
      assertExecutionHistoryLink(candidateGuardExecutionId, retryRunId);
      assertGuardAbort({ result: candidateGuard, runLog: candidateGuardLog,
        before: beforeCandidateGuard, after: await snapshotGuardOutputs(projectDir) });
      assertGuardHistory(candidateGuardLog, retryRunId);
      const candidateRows = await readJsonl(runsFile(profile, projectId));
      assertFileRun(candidateRows, retryRunId, "failed", 3);
      // Core history is date-scoped; a same-day candidate guard replaces the legacy row with that ID.
      if (retryRunId === sourceRunId && candidateRows.filter((row) => row.run_id === sourceRunId).length !== 1) {
        throw assertion("Same-day daily history did not keep exactly one row for its run ID");
      }
      await clearCompletionRecording(page);
      await navigateToRuns(page, projectId, retryRunId);
      const historyEntry = page.getByTestId(`runs-history-entry-${retryRunId}`);
      await historyEntry.waitFor({ state: "visible" });
      const retryButton = historyEntry.getByRole("button", { name: RETRY_BUTTON, exact: true });
      await retryButton.waitFor({ state: "visible" });
      if (await retryButton.isDisabled()) throw assertion("The recorded daily guard failure was not eligible for retry");

      const runsBeforeCancel = await readFile(runsFile(profile, projectId));
      const historyBeforeCancel = await readHistoryViaIpc(page, projectId, 87, noteIpc);
      const outputsBeforeCancel = await snapshotGuardOutputs(projectDir);
      const requestsBeforeCancel = feed.requestCount();
      await retryButton.click();
      const cancelDialog = page.getByRole("dialog", { name: RETRY_DIALOG });
      await cancelDialog.waitFor({ state: "visible" });
      await cancelDialog.getByRole("button", { name: "取消", exact: true }).click();
      await cancelDialog.waitFor({ state: "hidden" });
      await assertNotRunning(page, projectId, 87, noteIpc, "after retry cancellation");
      const cancelledResults = await page.evaluate(() => window.__v091FinishedResults ?? []);
      if (cancelledResults.length !== 0 || feed.requestCount() !== requestsBeforeCancel) {
        throw assertion("Cancelling the retry started a job or requested the synthetic Feed");
      }
      if (!(await readFile(runsFile(profile, projectId))).equals(runsBeforeCancel)) {
        throw assertion("Cancelling the retry changed runs.jsonl");
      }
      const historyAfterCancel = await readHistoryViaIpc(page, projectId, 87, noteIpc);
      if (JSON.stringify(historyAfterCancel) !== JSON.stringify(historyBeforeCancel)) {
        throw assertion("Cancelling the retry changed the displayed job history");
      }
      assertBuffersEqual(outputsBeforeCancel, await snapshotGuardOutputs(projectDir), "Retry cancellation");

      feed.setSkus([V091_DAILY_FIXTURE.allSkus[0]]);
      feed.setResponsesHeld(true);
      const requestsBeforeConfirm = feed.requestCount();
      try {
        await retryButton.click();
        const confirmDialog = page.getByRole("dialog", { name: RETRY_DIALOG });
        await confirmDialog.waitFor({ state: "visible" });
        await confirmDialog.getByRole("button", { name: "确认强制重试", exact: true }).click();
        noteIpc({ operation: "jobs.run", itemId: 87, job: "daily", force: true,
          retryOf: retryRunId, source: "confirmed-installed-ui" });
        await feed.waitForRequestCount(requestsBeforeConfirm + 1);
        noteIpc({ operation: "jobs.running", itemId: 87, phase: "confirmed-retry-held-at-feed" });
        const running = await page.evaluate((id) => window.siteindex.jobs.running(id), projectId);
        if (running?.job !== "daily" || !running.runId || running.runId === retryRunId
          || running.runId === candidateGuardExecutionId) {
          throw assertion("Confirmed retry did not start a distinct Desktop execution");
        }
        forcedRunId = running.runId;
        await waitUntilRetryDisabled(page, retryButton);
        await waitUntilVisible(page.getByRole("progressbar", { name: "任务进度" }), "Daily job progress");
      } finally {
        feed.setResponsesHeld(false);
      }

      forcedRunResult = await waitForFinishedResult(page, "Confirmed daily retry");
      assertJobResult(forcedRunResult, "ok", 0, "Confirmed daily retry");
      if (forcedRunResult.runId !== forcedRunId || forcedRunId === candidateGuardExecutionId) {
        throw assertion("The confirmed retry completion did not match the active daily run");
      }
      await assertNotRunning(page, projectId, 87, noteIpc, "after confirmed retry");
      forcedFinishCount = await page.evaluate(() => window.__v091FinishedResults?.length ?? 0);
      if (forcedFinishCount !== 1) throw assertion("Confirmed UI retry did not produce exactly one finished result");
      if (feed.requestCount() !== requestsBeforeConfirm + 1) {
        throw assertion("Confirming the retry did not issue exactly one synthetic Feed request");
      }
      const forcedRows = await assertForcedDailyResult({ result: forcedRunResult, projectDir });
      const historyAfterRetry = await readHistoryViaIpc(page, projectId, 87, noteIpc);
      const forcedRecord = findDailyHistory(historyAfterRetry, "ok", undefined);
      assertExecutionHistoryLink(forcedRunResult.runId, forcedRecord.run_id);
      assertFileRun(await readJsonl(runsFile(profile, projectId)), forcedRecord.run_id, "ok");

      feed.setSkus(V091_DAILY_FIXTURE.allSkus);
      const restored = await runDailyFromUi(page, 87, noteIpc, "Restored ordinary daily sync");
      assertJobResult(restored, "ok", 0, "Restored ordinary daily sync");
      feed.setSkus([V091_DAILY_FIXTURE.allSkus[0]]);
      const beforeFinalGuard = await snapshotGuardOutputs(projectDir);
      const finalGuard = await runDailyFromUi(page, 87, noteIpc, "Candidate ordinary guard after retry");
      assertJobResult(finalGuard, "failed", 3, "Candidate ordinary guard after retry");
      const finalHistory = await readHistoryViaIpc(page, projectId, 87, noteIpc);
      const finalGuardLog = findDailyHistory(finalHistory, "failed", 3);
      finalGuardRunId = finalGuardLog.run_id;
      assertExecutionHistoryLink(finalGuard.runId, finalGuardRunId);
      assertGuardAbort({ result: finalGuard, runLog: finalGuardLog,
        before: beforeFinalGuard, after: await snapshotGuardOutputs(projectDir) });
      assertGuardHistory(finalGuardLog, finalGuardRunId);
      finalGuardOutputs = beforeFinalGuard;
      if (forcedRows.active !== 1 || forcedRows.removed !== V091_DAILY_FIXTURE.allSkus.length - 1) {
        throw assertion("Forced retry ledger counts did not match the synthetic Feed change");
      }
      cancellationVerified = true;
      restoredGuardVerified = true;
    },
    async verifyCandidateIpc({ page, noteIpc }) {
      if (!finalGuardRunId) throw new Error("v0.9.1 row 87 candidate guard identity is missing");
      const history = await readHistoryViaIpc(page, projectId, 87, noteIpc);
      assertGuardHistory(history.find((row) => row.run_id === finalGuardRunId), finalGuardRunId);
    },
    async verifyCandidateFile({ profile }) {
      if (!finalGuardRunId || !finalGuardOutputs) throw new Error("v0.9.1 row 87 final guard snapshot is missing");
      assertFileRun(await readJsonl(runsFile(profile, projectId)), finalGuardRunId, "failed", 3);
      assertBuffersEqual(finalGuardOutputs, await snapshotGuardOutputs(projectDir), "Final normal guard");
    },
    async cleanupSystem() {
      await feed?.close();
      feed = undefined;
    },
  };
}
