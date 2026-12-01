import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it, vi } from "vitest";
import { ACCEPTANCE_MATRICES, parseAcceptanceArgs, runFromManifest } from "../scripts/acceptance/run.mjs";
import { V091_BASELINE_MODE, V091_FOCUSED_ITEMS, V091_FOCUSED_ITEM_IDS } from "../scripts/acceptance/v091-focused-items.mjs";

const args = (items: string) => ["--items", items, "--baseline", "v0.9.0", "--candidate", "c/version-0.9.1",
  "--manifest", "synthetic-pins.json", "--output-dir", "synthetic-out", "--matrix", "v091"];

const noop = async () => undefined;
const completeHandler = () => ({ baselineUi: noop, verifyBaselineIpc: noop, verifyBaselineFile: noop,
  candidateUi: noop, verifyCandidateIpc: noop, verifyCandidateFile: noop });

describe("v0.9.1 focused installed acceptance skeleton", () => {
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
});
