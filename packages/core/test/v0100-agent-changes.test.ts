import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PATHS, type InventoryEvent, type RunLog, type SeoIssue } from "@siteindex/shared";
import {
  appendAgentActivity,
  computeProjectChanges,
  normalizeProjectRelativeOutput,
  readAgentActivity,
} from "../src";
import { validateProjectFiles } from "../src/validate";

const tempDirs: string[] = [];

async function createSyntheticProject(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "siteindex-v0100-"));
  tempDirs.push(dir);
  await mkdir(path.join(dir, "index", "logs"), { recursive: true });
  await mkdir(path.join(dir, "index", "inventory", "events"), { recursive: true });
  await mkdir(path.join(dir, "index", "seo"), { recursive: true });
  await mkdir(path.join(dir, "_outputs", "demo-edm"), { recursive: true });
  await writeFile(
    path.join(dir, PATHS.site),
    JSON.stringify({
      schema_version: "1.0.0",
      domain: "shop.example.test",
      base_url: "https://shop.example.test",
      platform: "shopify",
      currency: "USD",
      locale: "en-US",
      timezone: "UTC",
      brand: { name: "Demo Brand" },
      sitemaps: ["https://shop.example.test/sitemap.xml"],
      crawl: { adapter: "gmc_feed", feed_url: "https://shop.example.test/feed.xml", rate_limit_ms: 200 },
      categories: { mode: "feed" },
      workspace_folders: [],
      schedule: {
        daily: { enabled: false, time: "08:00" },
        validate: { enabled: false, time: "08:30" },
        weekly: { enabled: false, day: "mon", time: "09:00" },
        readme: { enabled: false, day: "mon", time: "09:30" },
        monthly: { enabled: false, day: 1, time: "10:00" },
      },
    }, null, 2) + "\n",
    "utf8",
  );
  return dir;
}

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("v0.10.0 agent activity & boundary", () => {
  it("normalizes project-relative paths and rejects escaping paths", async () => {
    const project = await createSyntheticProject();
    expect(normalizeProjectRelativeOutput(project, "./_outputs\\edm\\2026-12\\index.html"))
      .toBe("_outputs/edm/2026-12/index.html");

    const invalidPaths = ["", "   ", ".", "../escape.md", "_outputs/../../escape.md", "/etc/passwd", "C:\\Windows\\win.ini"];
    for (const bad of invalidPaths) {
      expect(() => normalizeProjectRelativeOutput(project, bad)).toThrow(
        expect.objectContaining({ code: "PATH_OUTSIDE_PROJECT" }),
      );
    }
  });

  it("appends, reads newest-first, validates paths, and never touches user _outputs/", async () => {
    const project = await createSyntheticProject();
    const sentinelPath = path.join(project, "_outputs", "demo-edm", "email.html");
    const sentinelContent = "<html><body>user-owned-output</body></html>\n";
    await writeFile(sentinelPath, sentinelContent, "utf8");
    const beforeStat = await stat(sentinelPath);

    expect(await readAgentActivity(project)).toEqual([]);

    const first = await appendAgentActivity(project, {
      agent: "claude-code",
      task: "制作冬季 EDM 初稿",
      outputs: ["_outputs/demo-edm/email.html", "_outputs/demo-edm/email.html"],
    }, { now: new Date("2026-12-04T08:00:00.000Z") });

    const second = await appendAgentActivity(project, {
      agent: "codex",
      task: "批量修复 SEO 标题",
      outputs: ["_outputs/seo/report.md"],
    }, { now: new Date("2026-12-04T09:00:00.000Z") });

    expect(first.outputs).toEqual(["_outputs/demo-edm/email.html"]);
    const all = await readAgentActivity(project);
    expect(all.map((entry) => entry.id)).toEqual([second.id, first.id]);
    expect((await readAgentActivity(project, 1)).map((entry) => entry.id)).toEqual([second.id]);

    const okReport = await validateProjectFiles(project, { selectedPath: PATHS.agentActivity, writeReport: false });
    expect(okReport.files).toHaveLength(1);
    expect(okReport.files[0]?.status).toBe("ok");

    // Boundary assertion (P1): user output file untouched
    const afterStat = await stat(sentinelPath);
    expect(await readFile(sentinelPath, "utf8")).toBe(sentinelContent);
    expect(afterStat.mtimeMs).toBe(beforeStat.mtimeMs);

    // Tamper agent_activity.jsonl with escaping path -> validator reports agent_activity_path error
    await writeFile(
      path.join(project, PATHS.agentActivity),
      JSON.stringify({ id: "bad-1", recorded_at: "2026-12-04T10:00:00.000Z", agent: "bot", task: "escape", outputs: ["../secret.txt"] }) + "\n",
      "utf8",
    );
    const badReport = await validateProjectFiles(project, { selectedPath: PATHS.agentActivity, writeReport: false });
    expect(badReport.files[0]?.status).toBe("error");
    expect(badReport.files[0]?.rule).toBe("ref");
  });
});

describe("v0.10.0 computeProjectChanges", () => {
  it("returns stable-sorted changes since a given runId and errors on unknown runId", async () => {
    const project = await createSyntheticProject();
    const runs: RunLog[] = [
      {
        run_id: "run-001",
        job: "daily",
        trigger: "manual",
        started_at: "2026-12-01T08:00:00.000Z",
        finished_at: "2026-12-01T08:01:00.000Z",
        status: "ok",
        counts: { skus: 10 },
      },
      {
        run_id: "run-002",
        job: "daily",
        trigger: "manual",
        started_at: "2026-12-03T08:00:00.000Z",
        finished_at: "2026-12-03T08:01:00.000Z",
        status: "ok",
        counts: { skus: 11 },
      },
    ];
    await writeFile(path.join(project, PATHS.runs), runs.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");

    const events: InventoryEvent[] = [
      { date: "2026-11-30", sku: "OLD-01", type: "new_sku", from: null, to: "in_stock", category: "demo", title: "Old" },
      { date: "2026-12-03", sku: "SKU-B", type: "new_sku", from: null, to: "in_stock", category: "demo", title: "Item B" },
      { date: "2026-12-03", sku: "SKU-A", type: "new_sku", from: null, to: "in_stock", category: "demo", title: "Item A" },
      { date: "2026-12-03", sku: "SKU-C", type: "price_change", from: 29.99, to: 24.99, category: "demo", title: "Item C" },
      { date: "2026-12-03", sku: "SKU-D", type: "stock_change", from: "in_stock", to: "out_of_stock", category: "demo", title: "Item D" },
      { date: "2026-12-03", sku: "SKU-E", type: "removed_sku", from: "active", to: "removed", category: "demo", title: "Item E" },
    ];
    await writeFile(
      path.join(project, PATHS.eventsDir, "2026-12.jsonl"),
      events.map((e) => JSON.stringify(e)).join("\n") + "\n",
      "utf8",
    );

    const issues: SeoIssue[] = [
      { url: "https://shop.example.test/b", rule: "title_missing", severity: "high", detail: "missing", first_seen: "2026-12-03", last_seen: "2026-12-03", status: "open" },
      { url: "https://shop.example.test/a", rule: "title_missing", severity: "high", detail: "missing", first_seen: "2026-12-03", last_seen: "2026-12-03", status: "open" },
      { url: "https://shop.example.test/old", rule: "h1_missing", severity: "mid", detail: "old", first_seen: "2026-11-20", last_seen: "2026-12-03", status: "open" },
      { url: "https://shop.example.test/fixed", rule: "h1_missing", severity: "mid", detail: "fixed", first_seen: "2026-12-03", last_seen: "2026-12-03", status: "fixed" },
    ];
    await writeFile(path.join(project, PATHS.seoIssues), issues.map((i) => JSON.stringify(i)).join("\n") + "\n", "utf8");

    const changes = await computeProjectChanges(project, "run-001");
    expect(changes.since_run_id).toBe("run-001");
    expect(changes.latest_run_id).toBe("run-002");
    expect(changes.new_skus.map((e) => e.sku)).toEqual(["SKU-A", "SKU-B"]);
    expect(changes.removed_skus.map((e) => e.sku)).toEqual(["SKU-E"]);
    expect(changes.price_changes.map((e) => e.sku)).toEqual(["SKU-C"]);
    expect(changes.stock_changes.map((e) => e.sku)).toEqual(["SKU-D"]);
    expect(changes.new_seo_issues.map((i) => i.url)).toEqual([
      "https://shop.example.test/a",
      "https://shop.example.test/b",
    ]);

    await expect(computeProjectChanges(project, "nonexistent-run")).rejects.toMatchObject({ code: "UNKNOWN" });
  });
});
