import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathsFor } from "@siteindex/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createCoreService } from "../src/service";

const TEMP_DIRS: string[] = [];

async function makeProject(layout: "legacy" | "workspace"): Promise<{ root: string; projectPath: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-overview-analytics-"));
  TEMP_DIRS.push(root);
  const projectPath = path.join(root, "project");
  const paths = pathsFor(layout);
  await mkdir(path.join(projectPath, paths.index), { recursive: true });
  await writeFile(path.join(projectPath, paths.site), JSON.stringify({
    schema_version: "1.1",
    domain: "demo.example.test",
    base_url: "https://demo.example.test/",
    platform: "other",
    currency: "USD",
    locale: "en-US",
    timezone: "UTC",
    brand: { name: "Demo" },
    sitemaps: [],
    crawl: { adapter: "gmc_feed", feed_url: [], rate_limit_ms: 0 },
    categories: { mode: "feed" },
  }));
  return { root, projectPath };
}

afterEach(async () => {
  await Promise.all(TEMP_DIRS.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("overview Agent analytics", () => {
  it.each(["legacy", "workspace"] as const)("reads fresh independent snapshots from the %s layout", async (layout) => {
    const { root, projectPath } = await makeProject(layout);
    const paths = pathsFor(layout);
    const ga4Path = path.join(projectPath, paths.agentGa4Snapshot);
    const gscPath = path.join(projectPath, paths.agentGscSnapshot);
    const analyticsDirectory = path.dirname(ga4Path);
    const api = createCoreService({
      resolveProject: (id) => id === "fixture" ? projectPath : path.join(projectPath, "missing"),
      deviceId: "test-device",
      cacheDir: path.join(root, "cache"),
    });

    const firstOverview = await api.overview.get("fixture");
    expect(firstOverview).toHaveProperty("analytics.ga4.state", "missing");
    expect(firstOverview).toHaveProperty("analytics.gsc.state", "missing");

    await mkdir(analyticsDirectory, { recursive: true });
    await writeFile(ga4Path, JSON.stringify({
      version: 1,
      source: "ga4",
      site_url: "https://demo.example.test/",
      from: "2026-12-01",
      to: "2026-12-07",
      updated_at: "2026-12-08T01:00:00Z",
      totals: { sessions: 0, active_users: null, key_events: 1 },
      pages: [],
    }));
    await writeFile(gscPath, "invalid fixture bytes");

    const updatedOverview = await api.overview.get("fixture");

    expect(updatedOverview).toHaveProperty("analytics.ga4.state", "ready");
    expect(updatedOverview).toHaveProperty("analytics.ga4.data.totals.sessions", 0);
    expect(updatedOverview).toHaveProperty("analytics.ga4.data.pages", []);
    expect(updatedOverview).toHaveProperty("analytics.gsc.state", "invalid");
    expect(updatedOverview).toHaveProperty("analytics.gsc.message", "GSC 快照格式无效。");
    expect(await readFile(ga4Path, "utf8")).toContain('"sessions":0');
  });
});
