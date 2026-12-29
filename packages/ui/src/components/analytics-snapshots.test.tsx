// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { AgentGa4Snapshot, AgentGscSnapshot, OverviewData } from "@siteindex/shared";
import { formatDateTime } from "./utils";
import {
  AnalyticsOverviewPanel,
  AnalyticsPageMetrics,
  matchAnalyticsPage,
} from "./analytics-snapshots";

afterEach(() => cleanup());

function snapshotDateTimeText(snapshot: { from: string; to: string; updated_at: string }): string {
  return `${snapshot.from} 至 ${snapshot.to} · 更新于 ${formatDateTime(snapshot.updated_at)}`;
}

const ga4Snapshot: AgentGa4Snapshot = {
  version: 1,
  source: "ga4",
  site_url: "https://metrics.example.test",
  from: "2026-12-01",
  to: "2026-12-15",
  updated_at: "2026-12-16T02:00:00.000Z",
  totals: { sessions: 0, active_users: null, key_events: 0.25 },
  pages: [
    { url: "https://metrics.example.test/guide/?ref=weekly#section", sessions: 0, active_users: null, key_events: 0.25 },
  ],
};

const gscSnapshot: AgentGscSnapshot = {
  version: 1,
  source: "gsc",
  site_url: "https://metrics.example.test",
  from: "2026-11-01",
  to: "2026-11-30",
  updated_at: "2026-12-02T06:30:00.000Z",
  totals: { clicks: null, impressions: 0, ctr: 0, position: null },
  pages: [
    { url: "https://metrics.example.test/guide?ref=weekly", clicks: 0, impressions: 0, ctr: 0, position: null },
  ],
};

describe("AnalyticsOverviewPanel", () => {
  it("shows each source's own window and time while preserving zero and missing values", () => {
    const analytics: NonNullable<OverviewData["analytics"]> = {
      ga4: { state: "ready", data: ga4Snapshot },
      gsc: { state: "ready", data: gscSnapshot },
    };
    const onCopyAgentInstruction = vi.fn();
    render(<AnalyticsOverviewPanel analytics={analytics} refreshing={false} onRefresh={vi.fn()} onCopyAgentInstruction={onCopyAgentInstruction} />);

    expect(screen.getByText(snapshotDateTimeText(ga4Snapshot))).toBeTruthy();
    expect(screen.getByText(snapshotDateTimeText(gscSnapshot))).toBeTruthy();
    expect(screen.getAllByText("0")).toHaveLength(2);
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("0.25")).toHaveLength(1);
    expect(screen.getByText("0%")).toBeTruthy();
    expect(screen.getByText("Search Console")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "复制 GA4 Agent 更新指令" }));
    fireEvent.click(screen.getByRole("button", { name: "复制 Search Console Agent 更新指令" }));
    expect(onCopyAgentInstruction.mock.calls).toEqual([["ga4"], ["gsc"]]);
  });

  it("keeps source-specific copy actions available for missing and invalid data", () => {
    const onCopy = vi.fn();
    const analytics: NonNullable<OverviewData["analytics"]> = {
      ga4: { state: "missing" },
      gsc: { state: "invalid", message: "合成 GSC 文件格式错误。" },
    };
    render(<AnalyticsOverviewPanel analytics={analytics} refreshing={false} onRefresh={vi.fn()} onCopyAgentInstruction={onCopy} />);

    expect(screen.getByText("合成 GSC 文件格式错误。")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "复制 GA4 Agent 更新指令" }));
    fireEvent.click(screen.getByRole("button", { name: "复制 Search Console Agent 更新指令" }));
    expect(onCopy.mock.calls).toEqual([["ga4"], ["gsc"]]);
  });

  it.each([undefined, { ga4: { state: "missing" }, gsc: { state: "missing" } }] as const)("shows a compact prompt and keeps all actions for %o", (analytics) => {
    const onCopy = vi.fn();
    const onRefresh = vi.fn();
    render(<AnalyticsOverviewPanel analytics={analytics} refreshing={false} onRefresh={onRefresh} onCopyAgentInstruction={onCopy} />);
    expect(screen.getByRole("heading", { name: "分析数据快照" })).toBeTruthy();
    expect(screen.getByText("暂未导入 GA4 与 Search Console 本地快照")).toBeTruthy();
    expect(screen.queryByText("暂无本地快照。")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重新读取" }));
    fireEvent.click(screen.getByRole("button", { name: "复制 GA4 指令" }));
    fireEvent.click(screen.getByRole("button", { name: "复制 Search Console 指令" }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(onCopy.mock.calls).toEqual([["ga4"], ["gsc"]]);
  });
});

describe("analytics page matching and metrics", () => {
  it("strips only hashes and trailing slashes while keeping query parameters", () => {
    expect(matchAnalyticsPage(ga4Snapshot, "https://metrics.example.test/guide?ref=weekly#overview")).toEqual({ state: "matched", page: ga4Snapshot.pages[0] });
    expect(matchAnalyticsPage(ga4Snapshot, "https://metrics.example.test/guide?ref=other")).toEqual({ state: "missing" });
  });

  it("does not guess when multiple normalized URLs match", () => {
    const duplicatePages = { pages: [
      { url: "https://metrics.example.test/guide/", sessions: 1 },
      { url: "https://metrics.example.test/guide#top", sessions: 2 },
    ] };
    expect(matchAnalyticsPage(duplicatePages, "https://metrics.example.test/guide")).toEqual({ state: "ambiguous" });
  });

  it("shows the matching page metrics, source window and caller-provided brief action", () => {
    render(<AnalyticsPageMetrics
      source="ga4"
      state={{ state: "ready", data: ga4Snapshot }}
      pageUrl="https://metrics.example.test/guide?ref=weekly"
      actions={<button type="button">复制内容更新简报</button>}
    />);

    expect(screen.getByText(snapshotDateTimeText(ga4Snapshot))).toBeTruthy();
    expect(screen.getAllByText("0")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "复制内容更新简报" })).toBeTruthy();
  });

  it("shows a clear state for invalid snapshots and unmatched pages", () => {
    const { rerender } = render(<AnalyticsPageMetrics source="gsc" state={{ state: "invalid", message: "合成快照无法读取。" }} pageUrl="https://metrics.example.test/guide" />);
    expect(screen.getByText("合成快照无法读取。")).toBeTruthy();
    rerender(<AnalyticsPageMetrics source="gsc" state={{ state: "ready", data: gscSnapshot }} pageUrl="https://metrics.example.test/other" />);
    expect(screen.getByText("当前页面没有对应的 Search Console 数据。")).toBeTruthy();
  });
});
