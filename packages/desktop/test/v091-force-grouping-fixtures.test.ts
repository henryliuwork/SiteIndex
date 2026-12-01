import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it, vi } from "vitest";
import {
  assertForcedDailyResult,
  assertGuardAbort,
  assertSkuPreviewMatches,
  createSyntheticGmcFeedServer,
  createSyntheticWorkspaceProject,
  previewSkuGroupingViaIpc,
  prepareV091LegacySkuFixture,
  prepareV091SkuFixtures,
  readJsonl,
  runJobViaIpc,
  V091_DAILY_FIXTURE,
  V091_GUARD_OUTPUTS,
  V091_SKU_GROUPING_CASES,
} from "../scripts/acceptance/v091-force-grouping-fixtures.mjs";

function withFakeWindow<T>(value: unknown, action: () => Promise<T>): Promise<T> {
  const previous = (globalThis as typeof globalThis & { window?: unknown }).window;
  (globalThis as typeof globalThis & { window?: unknown }).window = value;
  return action().finally(() => {
    if (previous === undefined) delete (globalThis as typeof globalThis & { window?: unknown }).window;
    else (globalThis as typeof globalThis & { window?: unknown }).window = previous;
  });
}

describe("v0.9.1 force and SKU acceptance fixtures", () => {
  it("keeps daily guard samples and fixture paths synthetic", () => {
    assert.equal(V091_DAILY_FIXTURE.projectId, "synthetic-v091-daily-87");
    assert.deepEqual(Object.keys(V091_DAILY_FIXTURE), ["projectId", "allSkus"]);
    assert.equal(V091_DAILY_FIXTURE.allSkus.length, 4);
    assert.ok(V091_DAILY_FIXTURE.allSkus.every((sku) => sku.startsWith("SYN-ITEM-")));
    assert.deepEqual(V091_GUARD_OUTPUTS, [
      "_site-index/catalog/skus.jsonl",
      "_site-index/inventory/latest.jsonl",
      "_site-index/inventory/daily_summary.csv",
    ]);
    assert.ok(V091_SKU_GROUPING_CASES.every(({ projectId, skus }) =>
      projectId.startsWith("synthetic-v091-") && skus.every((sku) => /^(?:demo123cp|DEMO123CP(?:01)?|DEMO123-BLACK-(?:XL|RED))$/u.test(sku))));
    assert.deepEqual(V091_SKU_GROUPING_CASES.map(({ key }) => key), [
      "feed-parent-case-insensitive",
      "virtual-parent-case-insensitive",
      "first-delimiter",
      "ambiguous-case-parents",
    ]);
    assert.deepEqual(V091_SKU_GROUPING_CASES.map(({ setting, rule }) => [setting, rule]), [
      [{ kind: "letter-suffix", value: "CP", parentSource: "feed", caseInsensitive: true },
        { type: "regex", value: "^(.+CP)(.+)$", parent_source: "feed", case_insensitive: true }],
      [{ kind: "letter-suffix", value: "CP", parentSource: "derived", caseInsensitive: true },
        { type: "regex", value: "^(.+CP)(.+)$", parent_source: "derived", case_insensitive: true }],
      [{ kind: "separator", value: "-", parentSource: "derived", caseInsensitive: true },
        { type: "regex", value: "^(.+?)-(.+)$", parent_source: "derived", case_insensitive: true }],
      [{ kind: "letter-suffix", value: "CP", parentSource: "feed", caseInsensitive: true },
        { type: "regex", value: "^(.+CP)(.+)$", parent_source: "feed", case_insensitive: true }],
    ]);
  });

  it("serves a mutable GMC feed on loopback only", async () => {
    const feed = await createSyntheticGmcFeedServer();
    try {
      const baseline = await fetch(feed.feedUrl);
      const baselineText = await baseline.text();
      assert.equal(baseline.status, 200);
      assert.match(baselineText, /SYN-ITEM-A/u);
      assert.match(baselineText, /127\.0\.0\.1/u);
      assert.equal(feed.requestCount(), 1);

      feed.setSkus(["SYN-ITEM-A"]);
      const changed = await fetch(feed.feedUrl);
      const changedText = await changed.text();
      assert.equal(changed.status, 200);
      assert.match(changedText, /SYN-ITEM-A/u);
      assert.doesNotMatch(changedText, /SYN-ITEM-B/u);
      assert.equal(feed.requestCount(), 2);
      assert.equal(new URL(feed.feedUrl).hostname, "127.0.0.1");
    } finally {
      await feed.close();
    }
  });

  it("writes only synthetic workspace settings and SKU rows", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-v091-fixture-"));
    const projectRoot = path.join(root, "projects");
    const profile = { layout: { projectRoot } };
    try {
      const project = await createSyntheticWorkspaceProject({
        profile,
        projectId: V091_SKU_GROUPING_CASES[0]!.projectId,
        deviceId: "synthetic-device",
        skus: V091_SKU_GROUPING_CASES[0]!.skus,
      });
      const site = JSON.parse(await readFile(project.siteFile, "utf8")) as Record<string, unknown>;
      assert.equal(site.domain, "products.example.test");
      assert.equal((site.sku_grouping as { rule: { type: string } }).rule.type, "regex");
      const rows = await readJsonl(project.skuFile);
      assert.deepEqual(rows.map((row) => row.sku), [...V091_SKU_GROUPING_CASES[0]!.skus]);
      assert.ok(rows.every((row) => String(row.url).includes("products.example.test")));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("prepares registered SKU fixture projects with the legacy rule intact", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-v091-sku-fixtures-"));
    const profile = { layout: { projectRoot: path.join(root, "projects") } };
    let projectRoot = "";
    const registered = new Map<string, Record<string, unknown>>();
    const fakeWindow = { siteindex: {
      settings: {
        set: vi.fn(async (patch: { projects_root: string }) => { projectRoot = patch.projects_root; }),
        get: vi.fn(async () => ({ device_id: "synthetic-device-88" })),
      },
      projects: {
        addExisting: vi.fn(async (projectDir: string) => {
          const projectId = path.basename(projectDir);
          const siteFile = path.join(projectDir, "_site-index", "site.json");
          registered.set(projectId, JSON.parse(await readFile(siteFile, "utf8")));
          return { id: projectId };
        }),
        get: vi.fn(async (projectId: string) => ({ config: registered.get(projectId) })),
      },
    } };
    const page = { evaluate: (fn: (argument: never) => unknown, argument: unknown) =>
      withFakeWindow(fakeWindow, () => Promise.resolve(fn(argument as never))) };
    try {
      const fixtures = await prepareV091SkuFixtures(page as never, profile, vi.fn());
      assert.equal(fixtures.length, V091_SKU_GROUPING_CASES.length);
      assert.equal(projectRoot, profile.layout.projectRoot);
      for (const [index, fixture] of fixtures.entries()) {
        assert.equal(fixture.projectId, V091_SKU_GROUPING_CASES[index]!.projectId);
        assert.deepEqual(fixture.legacyGrouping, {
          enabled: true,
          rule: { type: "regex", value: "^(.+)-([A-Z]+)$" },
        });
        const runner = JSON.parse(await readFile(path.join(fixture.indexDir, ".runner.json"), "utf8"));
        assert.equal(runner.device_id, "synthetic-device-88");
      }
      const legacy = await prepareV091LegacySkuFixture(page as never, profile, vi.fn());
      assert.equal(legacy.projectId, "synthetic-v091-sku-legacy-sentinel");
      assert.deepEqual(legacy.legacyGrouping, {
        enabled: true,
        rule: { type: "regex", value: "^(.+)-([A-Z]+)$" },
      });
      assert.deepEqual((await readJsonl(legacy.skuFile)).map((row) => row.sku), [
        "SYN-LEGACY-PARENT-A", "SYN-LEGACY-PARENT-B",
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("requires guard failures to retain exit code 3 without changing protected ledgers", () => {
    const before = Object.fromEntries(V091_GUARD_OUTPUTS.map((relative) => [relative, Buffer.from("before\n")]));
    const after = Object.fromEntries(V091_GUARD_OUTPUTS.map((relative) => [relative, Buffer.from("before\n")]));
    assert.doesNotThrow(() => assertGuardAbort({
      result: { status: "failed", exitCode: 3 },
      runLog: { job: "daily", status: "failed", exit_code: 3 },
      before,
      after,
    }));
    assert.throws(() => assertGuardAbort({
      result: { status: "failed", exitCode: 3 },
      runLog: { job: "daily", status: "failed", exit_code: 3 },
      before,
      after: { ...after, [V091_GUARD_OUTPUTS[0]!]: Buffer.from("changed\n") },
    }), /changed protected output/u);
    assert.throws(() => assertGuardAbort({
      result: { status: "failed", exitCode: 3 },
      runLog: { job: "daily", status: "failed" },
      before,
      after,
    }), /exit code 3/u);
  });

  it("checks the force result, preview shape and immutable source SKU bytes", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-v091-result-"));
    try {
      const catalogDir = path.join(root, "_site-index", "catalog");
      await mkdir(catalogDir, { recursive: true });
      const skuFile = path.join(catalogDir, "skus.jsonl");
      await writeFile(skuFile, [
        { sku: "SYN-ITEM-A", status: "active" },
        { sku: "SYN-ITEM-B", status: "removed" },
        { sku: "SYN-ITEM-C", status: "removed" },
        { sku: "SYN-ITEM-D", status: "removed" },
      ].map((row) => JSON.stringify(row)).join("\n") + "\n");
      assert.deepEqual(await assertForcedDailyResult({ result: { status: "ok", exitCode: 0 }, projectDir: root }),
        { active: 1, removed: 3 });

      const groupingCase = V091_SKU_GROUPING_CASES[0]!;
      const bytes = await readFile(skuFile);
      assert.doesNotThrow(() => assertSkuPreviewMatches({ actual: groupingCase.expected,
        expected: groupingCase.expected, before: bytes, after: Buffer.from(bytes) }));
      assert.throws(() => assertSkuPreviewMatches({
        actual: { parents: 1, children: 1, samples: [{ parent: "demo123cp", children: ["demo123cp"] }], unmatched: 0 },
        expected: { parents: 1, children: 1, samples: [{ parent: "demo123cp", children: ["demo123cp"] }], unmatched: 0 },
        before: bytes,
        after: Buffer.from(bytes),
      }), /own child/u);
      assert.throws(() => assertSkuPreviewMatches({ actual: groupingCase.expected, expected: groupingCase.expected,
        before: bytes, after: Buffer.from("changed\n") }), /source SKU ledger/u);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("passes a force request through the API bridge without inventing a retry date", async () => {
    const onFinished = vi.fn();
    const run = vi.fn(async (request: Record<string, unknown>) => {
      queueMicrotask(() => onFinished({ runId: "synthetic-run-87", job: "daily", status: "ok",
        exitCode: 0, summary: "Synthetic daily completed." }));
      return { runId: "synthetic-run-87" };
    });
    const previewGrouping = vi.fn(async (_id: string, _rule: unknown) => ({
      parents: 1, children: 1, samples: [{ parent: "demo123cp", children: ["DEMO123CP01"] }], unmatched: 0,
    }));
    const fakeWindow = { siteindex: {
      jobs: { onFinished: (callback: (result: unknown) => void) => {
        onFinished.mockImplementation(callback);
        return () => undefined;
      }, run },
      sku: { previewGrouping },
    } };
    const page = { evaluate: (fn: (argument: never) => unknown, argument: unknown) =>
      withFakeWindow(fakeWindow, () => Promise.resolve(fn(argument as never))) };
    const noteIpc = vi.fn();

    const result = await runJobViaIpc(page as never, {
      projectPath: "C:\\synthetic\\projects\\daily",
      job: "daily",
      force: true,
    }, 87, noteIpc, { timeoutMs: 500 });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(run.mock.calls[0]![0], {
      projectPath: "C:\\synthetic\\projects\\daily",
      job: "daily",
      force: true,
    });
    assert.deepEqual(noteIpc.mock.calls[0]![0], { operation: "jobs.run", itemId: 87, job: "daily", force: true });

    const expected = V091_SKU_GROUPING_CASES[0]!;
    const preview = await previewSkuGroupingViaIpc(page as never, expected.projectId, expected.rule, 88, noteIpc);
    assert.equal(preview.parents, 1);
    assert.deepEqual(previewGrouping.mock.calls[0], [expected.projectId, expected.rule]);
    assert.deepEqual(noteIpc.mock.calls[1]![0], { operation: "sku.previewGrouping", itemId: 88, synthetic: true });
  });

  it("holds an installed-test Feed response until the acceptance releases it", async () => {
    const feed = await createSyntheticGmcFeedServer([V091_DAILY_FIXTURE.allSkus[0]]);
    try {
      feed.setResponsesHeld(true);
      let completed = false;
      const responsePromise = fetch(feed.feedUrl).then((response) => response.text());
      void responsePromise.then(() => { completed = true; });
      await feed.waitForRequestCount(1);
      assert.equal(completed, false);
      feed.setResponsesHeld(false);
      const body = await responsePromise;
      assert.match(body, /SYN-ITEM-A/u);
      assert.equal(feed.requestCount(), 1);
    } finally {
      await feed.close();
    }
  });
});
