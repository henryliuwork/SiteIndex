import { describe, expect, it } from "vitest";
import type {
  AgentGa4Snapshot,
  AgentGscSnapshot,
  InventorySummary,
  OverviewData,
} from "../src";

const ga4: AgentGa4Snapshot = {
  version: 1,
  source: "ga4",
  site_url: "https://demo.example.test/",
  from: "2026-12-01",
  to: "2026-12-07",
  updated_at: "2026-12-08T01:00:00Z",
  totals: { sessions: 0, active_users: null, key_events: 2 },
  pages: [{ url: "https://demo.example.test/demo-item", sessions: 0, active_users: null, key_events: 1 }],
};

const gsc: AgentGscSnapshot = {
  version: 1,
  source: "gsc",
  site_url: "https://demo.example.test/",
  from: "2026-12-01",
  to: "2026-12-07",
  updated_at: "2026-12-08T01:02:00Z",
  totals: { clicks: 0, impressions: 12, ctr: 0, position: null },
  pages: [],
};

describe("Agent analytics contract", () => {
  it("keeps analytics optional for older overview bridges and models independent source states", () => {
    const legacyOverview: OverviewData = {
      kpis: [],
      attention: [],
      readme: { overview: "", focus: "" },
      agent_instruction: "",
      changelog: [],
    };
    const overviewWithSnapshots: OverviewData = {
      ...legacyOverview,
      analytics: {
        ga4: { state: "ready", data: ga4 },
        gsc: { state: "invalid", message: "GSC 快照格式无效。" },
      },
    };
    const overviewWithMissingSources: OverviewData = {
      ...legacyOverview,
      analytics: { ga4: { state: "missing" }, gsc: { state: "missing" } },
    };

    expect(legacyOverview.analytics).toBeUndefined();
    expect(overviewWithSnapshots.analytics?.ga4).toEqual({ state: "ready", data: ga4 });
    expect(overviewWithSnapshots.analytics?.gsc).toEqual({ state: "invalid", message: "GSC 快照格式无效。" });
    expect(overviewWithMissingSources.analytics?.ga4.state).toBe("missing");
  });

  it("adds optional inventory daily counts aligned with dates without changing old results", () => {
    const legacySummary: InventorySummary = {
      as_of: "2026-12-07",
      kpis: [],
      trend: { dates: [], series: [{ category: "_all", rates: [] }] },
      category_rates: [],
      category_source: "feed",
      uncategorized: 0,
      today: [],
    };
    const summaryWithCounts: InventorySummary = {
      ...legacySummary,
      trend: {
        dates: ["2026-12-06", "2026-12-07"],
        series: [{
          category: "_all",
          rates: [null, 0.5],
          counts: [{ in_stock: 0, total: 0 }, null],
        }],
      },
    };

    expect(legacySummary.trend.series[0]?.counts).toBeUndefined();
    expect(summaryWithCounts.trend.series[0]?.counts).toEqual([{ in_stock: 0, total: 0 }, null]);
    expect(gsc.totals.clicks).toBe(0);
  });
});
