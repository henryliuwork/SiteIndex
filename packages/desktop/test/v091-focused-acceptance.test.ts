import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it, vi } from "vitest";
import { ACCEPTANCE_MATRICES, acceptanceHandlers, parseAcceptanceArgs, runFromManifest } from "../scripts/acceptance/run.mjs";
import { V091_BASELINE_MODE, V091_FOCUSED_ITEMS, V091_FOCUSED_ITEM_IDS } from "../scripts/acceptance/v091-focused-items.mjs";
import { configDifferenceFields, V091_CONFIG_GROUPS, V091_LEGACY_SECTION_GROUPS } from "../scripts/acceptance/v091-settings-adapters.mjs";
import { assertSkuSampleRowText } from "../scripts/acceptance/v091-sku-grouping-adapter.mjs";
import { V091_SKU_GROUPING_CASES } from "../scripts/acceptance/v091-force-grouping-fixtures.mjs";
import { assertExecutionHistoryLink, assertGuardHistory, assertLegacyGuardHistory, findDailyHistory, resetCompletionRecordingState } from "../scripts/acceptance/v091-force-retry-adapter.mjs";

const args = (items: string) => ["--items", items, "--baseline", "v0.9.0", "--candidate", "c/version-0.9.1",
  "--manifest", "synthetic-pins.json", "--output-dir", "synthetic-out", "--matrix", "v091"];

const noop = async () => undefined;
const completeHandler = () => ({ baselineUi: noop, verifyBaselineIpc: noop, verifyBaselineFile: noop,
  candidateUi: noop, verifyCandidateIpc: noop, verifyCandidateFile: noop });

describe("v0.9.1 focused installed acceptance skeleton", () => {
  it("matches child SKUs in the actual single-span preview sample format", () => {
    const expected = { parent: "SYN-PARENT-CP", children: ["SYN-PARENT-CP01", "SYN-PARENT-CP02"] };
    assert.doesNotThrow(() => assertSkuSampleRowText(
      "SYN-PARENT-CP\n2 个：SYN-PARENT-CP01、SYN-PARENT-CP02",
      expected,
    ));
    assert.throws(() => assertSkuSampleRowText(
      "SYN-PARENT-CP\n2 个：SYN-PARENT-CP01",
      expected,
    ), /every expected child SKU/u);
  });

  it("separates legacy baseline guard records from candidate exit-code history", () => {
    const runId = `${new Date().toISOString().slice(0, 10)}-daily`;
    const legacy = { run_id: runId, job: "daily", status: "failed", errors: ["Synthetic removal threshold"] };
    assert.doesNotThrow(() => assertLegacyGuardHistory(legacy, runId));
    assert.throws(() => assertLegacyGuardHistory({ ...legacy, exit_code: 3 }, runId), /legacy status\/errors/u);
    assert.doesNotThrow(() => assertGuardHistory({ ...legacy, exit_code: 3 }, runId));
    assert.throws(() => assertGuardHistory(legacy, runId), /exit code 3/u);
  });

  it("uses Core history IDs separately from Desktop execution IDs", () => {
    const historyId = "2026-12-01-daily";
    const executionId = historyId + "-synthetic-execution";
    const row = { run_id: historyId, job: "daily", status: "failed", errors: ["Synthetic guard"] };
    assert.equal(findDailyHistory([row], "failed", undefined), row);
    assert.notEqual(executionId, row.run_id);
    assert.doesNotThrow(() => assertExecutionHistoryLink(executionId, historyId));
    assert.throws(() => assertExecutionHistoryLink(historyId, executionId), /not linked/u);
    assert.throws(() => findDailyHistory([{ ...row, exit_code: 0 }], "failed", 3), /missing from Core history/u);
    assert.throws(() => findDailyHistory([{ ...row, run_id: executionId }], "failed", undefined),
      /missing from Core history/u);
  });

  it("uses the Core-defined unmatched count in all four grouping fixtures", () => {
    assert.deepEqual(V091_SKU_GROUPING_CASES.map(({ expected }) =>
      [expected.parents, expected.children, expected.unmatched, expected.collisions?.length ?? 0]),
    [[1, 1, 1, 0], [1, 1, 0, 0], [1, 2, 0, 0], [0, 0, 3, 2]]);
  });

  it("reports configuration differences by field and type without values", () => {
    const fields = configDifferenceFields(
      { brand: { name: "SYNTHETIC_PRIVATE_A" }, removed: ["SYNTHETIC_PRIVATE_B"] },
      { brand: { name: "SYNTHETIC_PRIVATE_C" }, removed: [] },
    );
    assert.deepEqual(fields, [
      "brand.name expected string, actual string",
      "removed[0] expected undefined, actual string",
    ]);
    assert.doesNotMatch(fields.join(" "), /SYNTHETIC_PRIVATE/u);
  });

  it("clears the completed candidate guard before force-retry assertions begin", () => {
    const runtime = globalThis as unknown as { window?: { __v091FinishedResults: unknown[] } };
    const originalWindow = runtime.window;
    runtime.window = { __v091FinishedResults: [{ status: "failed", runId: "synthetic-daily" }] };
    try {
      resetCompletionRecordingState();
      assert.deepEqual(runtime.window.__v091FinishedResults, []);
    } finally {
      if (originalWindow) runtime.window = originalWindow;
      else delete runtime.window;
    }
  });

  it("keeps the new matrix limited to four upgrade checks", () => {
    assert.equal(V091_BASELINE_MODE, "compatibility-only");
    assert.deepEqual(ACCEPTANCE_MATRICES.v091, { min: 87, max: 90, baselineRef: "v0.9.0" });
    assert.deepEqual(V091_FOCUSED_ITEM_IDS, [87, 88, 89, 90]);
    assert.deepEqual(V091_FOCUSED_ITEMS.map(({ key }) => key), [
      "daily-force-retry", "simple-sku-grouping", "multiline-sitemap", "six-project-settings-groups",
    ]);
    assert.deepEqual(parseAcceptanceArgs(args("87-90")).itemIds, [87, 88, 89, 90]);
    assert.throws(() => parseAcceptanceArgs(args("86")), /outside 87-90/u);
    assert.throws(() => parseAcceptanceArgs(args("91")), /outside 87-90/u);
    assert.equal(parseAcceptanceArgs(["--items", "1-83", "--baseline", "v0.8.4", "--candidate", "candidate",
      "--manifest", "pins", "--output-dir", "out"]).itemIds.length, 83);
  });

  it("pins v0.9.0 only as a compatibility baseline and exposes four injectable adapters", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-v091-entry-"));
    try {
      const manifest = path.join(root, "synthetic-pins.json");
      await writeFile(manifest, JSON.stringify({ baseline: { ref: "v0.9.0", kind: "release" },
        candidate: { ref: "c/version-0.9.1", kind: "run-artifact" } }));
      const options = { ...parseAcceptanceArgs(args("87-90")), manifest, outputDir: path.join(root, "out") };
      const run = vi.fn(async (_input: Record<string, unknown>) => ({ items: [], cleanup: { status: "passed" } }));
      const extraHandlers = Object.fromEntries(V091_FOCUSED_ITEM_IDS.map((id) => [id, completeHandler()]));
      await runFromManifest(options, { run, extraHandlers });
      const submitted = run.mock.calls[0]![0] as {
        itemIds: number[]; itemBounds: { min: number; max: number; baselineRef: string };
        baseline: { ref: string }; handlers: Record<number, Record<string, unknown>>;
      };
      assert.deepEqual(submitted.itemIds, [87, 88, 89, 90]);
      assert.deepEqual(submitted.itemBounds, { min: 87, max: 90, baselineRef: "v0.9.0" });
      assert.equal(submitted.baseline.ref, "v0.9.0");
      assert.deepEqual(Object.keys(submitted.handlers), ["87", "88", "89", "90"]);
      await assert.rejects(() => runFromManifest({ ...options, baselineRef: "v0.8.5" }, { run, extraHandlers }), /do not match/u);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("connects the real force-retry UI row and the three settings rows", () => {
    const handlers = acceptanceHandlers([87, 88, 89, 90], {});
    for (const id of [87, 88, 89, 90]) {
      for (const phase of ["baselineUi", "verifyBaselineIpc", "verifyBaselineFile",
        "candidateUi", "verifyCandidateIpc", "verifyCandidateFile"]) {
        assert.equal(typeof handlers[id]?.[phase], "function", `row ${id} ${phase}`);
      }
    }
    assert.deepEqual(V091_CONFIG_GROUPS.map(({ id, label }) => [id, label]), [
      ["basic-brand", "基本与品牌"], ["sources-crawl", "数据源与抓取"], ["products-categories", "产品与分类"],
      ["content-marketing", "内容与营销"], ["integrations", "集成"], ["files", "本地文件"],
    ]);
    assert.equal(V091_LEGACY_SECTION_GROUPS.length, 12);
    assert.deepEqual(V091_LEGACY_SECTION_GROUPS.find(([section]) => section === "files"), ["files", "files"]);
  });

  it("pins a Windows installed-package workflow to 87–90 and the v0.9.0 compatibility installer", async () => {
    const workflow = await readFile(new URL("../../../.github/workflows/e-windows-v091-settings-acceptance.yml", import.meta.url), "utf8");
    assert.match(workflow, /workflow_dispatch/u);
    assert.match(workflow, /v0\.9\.0 baseline EXE SHA256 mismatch/u);
    assert.match(workflow, /9e4ea826d5454fcd68b7a43cef49e478ac79b37c4008d5f2e9a88a69b89ec420/u);
    assert.match(workflow, /runId = 46377046802; artifactId = 811696629/u);
    assert.match(workflow, /--matrix v091 --items 87-90 --baseline v0\.9\.0/u);
    assert.match(workflow, /\$completed -ne 4/u);
    assert.doesNotMatch(workflow, /--matrix v085|--items 1-83/u);
    assert.match(workflow, /actions\/upload-artifact@v4/u);
  });
});
