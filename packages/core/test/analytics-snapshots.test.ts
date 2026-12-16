import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readAgentAnalyticsSnapshots } from "../src/analytics-snapshots";

const TEMP_DIRS: string[] = [];

async function makePaths(): Promise<{ directory: string; ga4Path: string; gscPath: string }> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "siteindex-agent-analytics-"));
  TEMP_DIRS.push(directory);
  return {
    directory,
    ga4Path: path.join(directory, "ga4.json"),
    gscPath: path.join(directory, "gsc.json"),
  };
}

afterEach(async () => {
  await Promise.all(TEMP_DIRS.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("Agent analytics snapshot reads", () => {
  it("keeps sources independent and preserves zeros and empty page lists", async () => {
    const { ga4Path, gscPath } = await makePaths();
    await writeFile(ga4Path, JSON.stringify({
      version: 1,
      source: "ga4",
      site_url: "https://demo.example.test/",
      from: "2026-12-01",
      to: "2026-12-07",
      updated_at: "2026-12-08T01:00:00Z",
      totals: { sessions: 0, active_users: null, key_events: 2 },
      pages: [],
    }));
    await writeFile(gscPath, "{\"invalid\":");

    const snapshots = await readAgentAnalyticsSnapshots({
      ga4Path,
      gscPath,
      projectUrl: "https://demo.example.test/",
    });

    expect(snapshots.ga4).toMatchObject({
      state: "ready",
      data: { totals: { sessions: 0, active_users: null, key_events: 2 }, pages: [] },
    });
    expect(snapshots.gsc).toEqual({ state: "invalid", message: "GSC 快照格式无效。" });
  });

  it("reports absent files as missing without reading another directory", async () => {
    const { ga4Path, gscPath } = await makePaths();

    const snapshots = await readAgentAnalyticsSnapshots({
      ga4Path,
      gscPath,
      projectUrl: "https://demo.example.test/",
    });

    expect(snapshots).toEqual({ ga4: { state: "missing" }, gsc: { state: "missing" } });
  });

  it("rejects snapshots that claim another project or contain out-of-range GSC metrics", async () => {
    const { ga4Path, gscPath } = await makePaths();
    await writeFile(ga4Path, JSON.stringify({
      version: 1,
      source: "ga4",
      site_url: "https://other.example.test/",
      from: "2026-12-01",
      to: "2026-12-07",
      updated_at: "2026-12-08T01:00:00Z",
      totals: { sessions: 1, active_users: 1, key_events: 0 },
      pages: [],
    }));
    await writeFile(gscPath, JSON.stringify({
      version: 1,
      source: "gsc",
      site_url: "https://demo.example.test/",
      from: "2026-12-01",
      to: "2026-12-07",
      updated_at: "2026-12-08T01:00:00Z",
      totals: { clicks: 1, impressions: 2, ctr: 1.2, position: 1 },
      pages: [{ url: "https://other.example.test/page", clicks: 1, impressions: 2, ctr: 0.5, position: 1 }],
    }));

    const snapshots = await readAgentAnalyticsSnapshots({
      ga4Path,
      gscPath,
      projectUrl: "https://demo.example.test/",
    });

    expect(snapshots.ga4).toEqual({ state: "invalid", message: "GA4 快照格式无效或站点不匹配。" });
    expect(snapshots.gsc).toEqual({ state: "invalid", message: "GSC 快照格式无效或站点不匹配。" });
  });
});
