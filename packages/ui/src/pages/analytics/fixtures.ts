import type { OverviewData } from "@siteindex/shared";

export function analyticsForPage(url: string): NonNullable<OverviewData["analytics"]> {
  const siteUrl = new URL(url).origin + "/";
  return {
    ga4: {
      state: "ready",
      data: {
        version: 1,
        source: "ga4",
        site_url: siteUrl,
        from: "2026-11-01",
        to: "2026-11-28",
        updated_at: "2026-11-29T12:30:00Z",
        totals: { sessions: 120, active_users: 90, key_events: 3 },
        pages: [{ url, sessions: 17, active_users: 11, key_events: 2 }],
      },
    },
    gsc: {
      state: "ready",
      data: {
        version: 1,
        source: "gsc",
        site_url: siteUrl,
        from: "2026-10-31",
        to: "2026-11-27",
        updated_at: "2026-11-29T13:45:00Z",
        totals: { clicks: 21, impressions: 340, ctr: 0.0617, position: 8.4 },
        pages: [{ url, clicks: 5, impressions: 82, ctr: 0.061, position: 7.6 }],
      },
    },
  };
}
