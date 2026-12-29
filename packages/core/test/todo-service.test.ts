import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CSV_HEADERS, PATHS, pathsFor, type PathKey } from "@siteindex/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCoreService } from "../src/service";
import { writeCsv } from "../src/io/csv";
import { writeJsonl, type JsonRecord } from "../src/io/jsonl";

const roots: string[] = [];

async function makeProject(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-todo-service-"));
  roots.push(root);
  const projectPath = path.join(root, "project");
  const paths = pathsFor("legacy");
  await mkdir(projectPath, { recursive: true });
  await mkdir(path.dirname(path.join(projectPath, paths.site)), { recursive: true });
  const today = new Date().toISOString().slice(0, 10);
  const previousMonth = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 0)).toISOString().slice(0, 10);
  const now = new Date().toISOString();
  const before = new Date(Date.now() - 60_000).toISOString();
  await writeFile(path.join(projectPath, paths.site), `${JSON.stringify({
    schema_version: "1.0", domain: "example.test", base_url: "https://example.test", platform: "custom",
    currency: "USD", locale: "en-US", timezone: "UTC", brand: { name: "Synthetic" },
    crawl: { feed_url: ["https://feed.example.test/products.xml"], sku_field: "id", category_depth: 1 },
    categories: { mode: "feed" }, edm: { image_priority: ["feed", "manual"] },
  }, null, 2)}\n`);

  const writeRows = (key: PathKey, rows: readonly JsonRecord[]) => writeJsonl(path.join(projectPath, paths[key]), rows, {
    primaryKey: key === "seoIssues" ? ["url", "rule"] : ["sku"],
  });
  await writeRows("skus", [
    { sku: "DEMO-UNKNOWN", product_id: "product-unknown", handle: "unknown", title: "Synthetic unknown", url: "https://example.test/products/unknown", category: "demo", categories: ["demo"], price: 10, compare_at_price: null, currency: "USD", image_url: null, status: "active", first_seen: today, last_seen: today },
    { sku: "DEMO-IMAGE", product_id: "product-image", handle: "image", title: "Synthetic image gap", url: "https://example.test/products/image", category: "demo", categories: ["demo"], price: 12, compare_at_price: null, currency: "USD", image_url: null, status: "active", first_seen: today, last_seen: today },
  ]);
  await writeRows("inventoryLatest", [
    { sku: "DEMO-UNKNOWN", date: today, stock_status: "unknown", checked_at: now },
    { sku: "DEMO-IMAGE", date: today, stock_status: "in_stock", checked_at: now },
  ]);
  await writeRows("skuStockView", [
    { sku: "DEMO-UNKNOWN", title: "Synthetic unknown", stock_status: "unknown", price: 10 },
    { sku: "DEMO-IMAGE", title: "Synthetic image gap", stock_status: "in_stock", price: 12 },
  ]);
  await writeRows("seoIssues", [{
    url: "https://example.test/products/demo", rule: "http_4xx", severity: "high", detail: "虚构页面返回 404。", status: "open",
  }]);
  await writeRows("productsView", []);
  await writeRows("productDetails", []);
  await writeRows("seoPages", []);
  await writeRows("seoLinks", []);
  await writeRows("blogIndex", []);
  await writeRows("keywords", []);
  await writeRows("edmCampaigns", []);
  await writeRows("runs", [{
    run_id: "synthetic-daily", job: "daily", trigger: "manual", device_name: "Test", started_at: before,
    finished_at: now, status: "ok",
  }]);
  await writeCsv(path.join(projectPath, paths.skuMedia), [], CSV_HEADERS.skuMedia, ["sku"]);
  await writeCsv(path.join(projectPath, paths.skuTags), [], CSV_HEADERS.skuTags, ["sku"]);
  await writeCsv(path.join(projectPath, paths.dailySummary), [{ date: today, category: "_all", total: 2, in_stock: 1, out_of_stock: 0, preorder: 0, unknown: 1 }], CSV_HEADERS.dailySummary, ["date", "category"]);
  const eventsPath = path.join(projectPath, paths.eventsDir, `${today.slice(0, 7)}.jsonl`);
  await writeJsonl(eventsPath, [], { primaryKey: ["date", "sku"] });
  await writeJsonl(path.join(projectPath, paths.eventsDir, `${previousMonth.slice(0, 7)}.jsonl`), [
    { date: previousMonth, sku: "DEMO-REMOVED", type: "feed_anomaly" },
  ], { primaryKey: ["date", "sku"] });
  return projectPath;
}

function service(projectPath: string) {
  return createCoreService({
    resolveProject: (id) => id === "demo" ? projectPath : path.join(projectPath, "missing"),
    deviceId: "todo-test-device",
    cacheDir: path.join(path.dirname(projectPath), "cache"),
  });
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("Core project todos", () => {
  const manual = {
    id: "review", name: "人工复核", module: "custom", severity: "high", enabled: true,
  } as const;

  it("keeps an enabled manual check done across complete scans with its original identity and note", async () => {
    const { todos } = service(await makeProject());
    await todos.saveRules!("demo", {
      disabled_builtin_ids: [],
      custom_rules: [{ ...manual, description: "核对清单", condition: "备用说明" }],
    });
    const first = await todos.list("demo");
    expect(first.scan.status).toBe("complete");
    const key = "custom:review";
    const initial = first.items.find(({ finding }) => finding.dedupe_key === key);
    expect(initial).toMatchObject({
      finding: {
        dedupe_key: key, rule_id: manual.id, title: manual.name, severity: "high", detail: "核对清单",
        subject: { kind: "manual_check", key: manual.id, label: manual.name },
        first_seen_at: first.scan.evaluated_at, last_seen_at: first.scan.evaluated_at,
        sources: [{ path: "todoRules", record_key: manual.id, collected_at: first.scan.evaluated_at }],
      },
      state: { status: "open", note: null },
    });

    await todos.update("demo", { dedupe_key: key, status: "done", note: "已逐项核对" });
    let lastSeen = first.scan.evaluated_at;
    for (let i = 0; i < 2; i++) {
      const next = await todos.list("demo");
      expect(next.scan.status).toBe("complete");
      const matches = next.items.filter(({ finding }) => finding.dedupe_key === key);
      expect(matches).toHaveLength(1);
      expect(matches[0]).toMatchObject({
        finding: {
          first_seen_at: first.scan.evaluated_at, last_seen_at: next.scan.evaluated_at,
          sources: [{ collected_at: lastSeen }],
        },
        state: { status: "done", note: "已逐项核对", absence_confirmed_at: null },
      });
      lastSeen = next.scan.evaluated_at;
    }
    expect((await todos.history("demo", key)).map((entry) => entry.action)).toEqual(["status_changed", "note_changed"]);
  }, 30_000);

  it("accepts manual updates before a scan and preserves deferral and ignored status", async () => {
    const { todos } = service(await makeProject());
    await todos.saveRules!("demo", {
      disabled_builtin_ids: [], custom_rules: [{ ...manual, condition: "核对条件" }, { ...manual, id: "other" }],
    });
    const key = "custom:review";
    await todos.update("demo", { dedupe_key: key, status: "in_progress", note: "等待确认" });
    await todos.update("demo", { dedupe_key: key, deferred_until: "2099-01-01", defer_reason: "下次复核" });
    await todos.update("demo", { dedupe_key: "custom:other", status: "ignored", note: "无需处理" });
    const { items } = await todos.list("demo");
    expect(items.find(({ finding }) => finding.dedupe_key === key)).toMatchObject({
      finding: { detail: "核对条件" },
      state: { status: "in_progress", note: "等待确认", deferred_until: "2099-01-01", defer_reason: "下次复核" },
    });
    const other = items.find(({ finding }) => finding.dedupe_key === "custom:other");
    expect(other?.state).toMatchObject({ status: "ignored", note: "无需处理" });
    expect(other?.finding).not.toHaveProperty("detail");
  }, 30_000);

  it.each(["complete", "partial", "failed", "LOCKED", "PROJECT_CLOUD_SYNC_UNSUPPORTED"])(
    "uses current manual rules instead of stale findings during %s", async (mode) => {
      const projectPath = await makeProject();
      const { todos } = service(projectPath);
      const paths = pathsFor("legacy");
      await todos.saveRules!("demo", {
        disabled_builtin_ids: [], custom_rules: [manual, { ...manual, id: "removed" }],
      });
      await todos.list("demo");
      const file = path.join(projectPath, paths.todos);
      const before = await readFile(file, "utf8");
      expect(before).toContain("custom:review");
      expect(before).toContain("custom:removed");
      await todos.saveRules!("demo", {
        disabled_builtin_ids: ["inventory.unknown_stock"],
        custom_rules: [{ ...manual, enabled: false }, { ...manual, id: "added" }],
      });
      for (const key of ["custom:review", "custom:removed"]) {
        await expect(todos.update("demo", { dedupe_key: key, status: "done" }))
          .rejects.toMatchObject({ message: expect.stringContaining("待办项已不存在") });
      }

      if (mode === "partial") await rm(path.join(projectPath, paths.inventoryLatest));
      if (mode === "failed") await writeFile(path.join(projectPath, paths.seoIssues), "{broken\n");
      if (mode === "LOCKED") {
        await writeFile(path.join(projectPath, paths.lock), JSON.stringify({
          host_id: "11111111-1111-4111-8111-111111111111", pid: process.pid, heartbeat: new Date().toISOString(),
        }));
      }
      if (mode === "PROJECT_CLOUD_SYNC_UNSUPPORTED") vi.stubEnv("NEXTCLOUD_ROOT", projectPath);
      try {
        const { items, scan } = await todos.list("demo");
        const readOnly = mode === "LOCKED" || mode === "PROJECT_CLOUD_SYNC_UNSUPPORTED";
        expect(scan.status).toBe(readOnly ? "not_run" : mode);
        expect(items.some(({ finding }) => finding.rule_id === "inventory.unknown_stock")).toBe(false);
        expect(items.filter(({ finding }) => finding.dedupe_key.startsWith("custom:")))
          .toMatchObject([{ finding: { dedupe_key: "custom:added" }, state: { status: "open" } }]);
        if (readOnly) expect(await readFile(file, "utf8")).toBe(before);
      } finally {
        vi.unstubAllEnvs();
      }
    }, 30_000,
  );

  it("scans local sources, preserves manual fields, and retains findings on partial or failed scans", async () => {
    const projectPath = await makeProject();
    const api = service(projectPath);
    const first = await api.todos.list("demo");
    expect(first.scan.status).toBe("complete");
    const seo = first.items.find((item) => item.finding.rule_id === "seo.issue.http_4xx");
    const unknownStock = first.items.find((item) => item.finding.rule_id === "inventory.unknown_stock");
    const edmImage = first.items.find((item) => item.finding.rule_id === "edm.promotable_missing_usable_image");
    const feedAnomaly = first.items.find((item) => item.finding.rule_id === "inventory.feed_anomaly");
    expect(seo?.finding.sources).toContainEqual(expect.objectContaining({ path: "seoIssues", record_key: "https://example.test/products/demo\u0000http_4xx" }));
    expect(unknownStock?.finding.sources.map((source) => source.path)).toEqual(expect.arrayContaining(["skus", "inventoryLatest"]));
    expect(edmImage?.finding.sources.map((source) => source.path)).toEqual(expect.arrayContaining(["skus", "skuStockView", "site"]));
    expect(feedAnomaly?.finding.subject.key).toBe("DEMO-REMOVED");
    expect(feedAnomaly?.finding.sources.map((source) => source.path)).toContain("eventsDir");
    expect(seo?.state).toMatchObject({ status: "open", note: null });
    expect(await readFile(path.join(projectPath, pathsFor("legacy").todoStates), "utf8").catch(() => "")).toBe("");
    expect(seo?.finding.sources.every((source) => Number.isFinite(Date.parse(source.collected_at)))).toBe(true);

    await new Promise((resolve) => setTimeout(resolve, 20));
    const repeated = await api.todos.list("demo");
    const repeatedSeo = repeated.items.find((item) => item.finding.dedupe_key === seo?.finding.dedupe_key);
    expect(repeatedSeo?.finding.first_seen_at).toBe(seo?.finding.first_seen_at);
    expect(Date.parse(repeatedSeo?.finding.last_seen_at ?? "") >= Date.parse(seo?.finding.last_seen_at ?? "")).toBe(true);

    await api.todos.update("demo", { dedupe_key: seo!.finding.dedupe_key, status: "in_progress", note: "合成备注" });
    await api.todos.update("demo", { dedupe_key: unknownStock!.finding.dedupe_key, status: "done", note: "缺少库存快照" });
    const afterUpdate = await api.todos.list("demo");
    expect(afterUpdate.items.find((item) => item.finding.dedupe_key === seo!.finding.dedupe_key)?.state)
      .toMatchObject({ status: "in_progress", note: "合成备注" });
    expect((await api.todos.history("demo", seo!.finding.dedupe_key)).map((event) => event.action))
      .toEqual(["status_changed", "note_changed"]);

    await api.todos.update("demo", {
      dedupe_key: seo!.finding.dedupe_key, deferred_until: "2099-01-01", defer_reason: "等待复核",
    });
    const deferred = await api.todos.list("demo");
    expect(deferred.items.find((item) => item.finding.dedupe_key === seo!.finding.dedupe_key)?.state)
      .toMatchObject({ status: "in_progress", note: "合成备注", deferred_until: "2099-01-01", defer_reason: "等待复核" });
    await api.todos.update("demo", { dedupe_key: seo!.finding.dedupe_key, deferred_until: null });
    const canceled = (await api.todos.list("demo")).items.find((item) => item.finding.dedupe_key === seo!.finding.dedupe_key)?.state;
    expect(canceled).toMatchObject({ status: "in_progress", note: "合成备注" });
    expect(canceled).not.toHaveProperty("deferred_until");
    expect((await api.todos.history("demo", seo!.finding.dedupe_key)).map((event) => event.action))
      .toEqual(["status_changed", "note_changed", "defer_changed", "defer_changed"]);

    const latestPath = path.join(projectPath, pathsFor("legacy").inventoryLatest);
    const latestBytes = await readFile(latestPath);
    await rm(latestPath);
    const partial = await api.todos.list("demo");
    expect(partial.scan.status).toBe("partial");
    expect(partial.items.find((item) => item.finding.dedupe_key === seo!.finding.dedupe_key)?.state)
      .toMatchObject({ status: "in_progress", note: "合成备注" });
    expect(partial.items.find((item) => item.finding.dedupe_key === unknownStock!.finding.dedupe_key)?.state)
      .toMatchObject({ status: "done", note: "缺少库存快照", absence_confirmed_at: null });
    expect(partial.items.some((item) => item.finding.dedupe_key === seo!.finding.dedupe_key)).toBe(true);
    await writeFile(latestPath, latestBytes);

    const issuePath = path.join(projectPath, pathsFor("legacy").seoIssues);
    const issueBytes = await readFile(issuePath);
    await writeFile(issuePath, "{broken\n");
    const failed = await api.todos.list("demo");
    expect(failed.scan.status).toBe("failed");
    expect(failed.items.find((item) => item.finding.dedupe_key === seo!.finding.dedupe_key)?.state)
      .toMatchObject({ status: "in_progress", note: "合成备注" });
    await writeFile(issuePath, issueBytes);
  }, 30_000);

  it("reopens a completed rule finding only after a complete absence and reappearance", async () => {
    const projectPath = await makeProject();
    const api = service(projectPath);
    const initial = await api.todos.list("demo");
    const seo = initial.items.find((item) => item.finding.rule_id === "seo.issue.http_4xx")!;
    await api.todos.update("demo", { dedupe_key: seo.finding.dedupe_key, status: "done", note: "人工确认" });

    const issuePath = path.join(projectPath, pathsFor("legacy").seoIssues);
    await writeJsonl(issuePath, [], { primaryKey: ["url", "rule"] });
    const absent = await api.todos.list("demo");
    expect(absent.scan.status).toBe("complete");
    expect(absent.items.some((item) => item.finding.dedupe_key === seo.finding.dedupe_key)).toBe(false);

    await writeJsonl(issuePath, [{
      url: "https://example.test/products/demo", rule: "http_4xx", severity: "high", detail: "虚构页面仍返回 404。", status: "open",
    }], { primaryKey: ["url", "rule"] });
    const returned = await api.todos.list("demo");
    expect(returned.items.find((item) => item.finding.dedupe_key === seo.finding.dedupe_key)?.state)
      .toMatchObject({ status: "pending_review", note: "人工确认", absence_confirmed_at: null });
    expect((await api.todos.history("demo", seo.finding.dedupe_key)).at(-1)).toMatchObject({
      action: "rule_reopened", from_status: "done", to_status: "pending_review",
    });
  }, 30_000);
});
