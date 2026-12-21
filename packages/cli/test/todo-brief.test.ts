import { describe, expect, it } from "vitest";
import type { OverviewData, ProjectTodo, ProjectTodosResult, TodoRuleConfigItem } from "@siteindex/shared";
import { buildTodoBrief } from "../src/todo-brief";

function todo(input: {
  key: string;
  status: ProjectTodo["state"]["status"];
  severity?: "high" | "mid" | "low";
  firstSeen?: string;
  deferredUntil?: string;
  rule?: string;
  subject?: { kind: string; key: string; label?: string };
  detail?: string;
}): ProjectTodo {
  const timestamp = input.firstSeen ?? "2026-12-01T00:00:00.000Z";
  return {
    finding: {
      dedupe_key: input.key,
      rule_id: input.rule ?? "inventory.unknown_stock",
      subject: input.subject ?? { kind: "sku", key: "DEMO-001" },
      title: `合成待办 ${input.key}`,
      ...(input.detail ? { detail: input.detail } : {}),
      ...(input.severity ? { severity: input.severity } : {}),
      sources: [{ path: "skus", record_key: "DEMO-001", collected_at: timestamp }],
      first_seen_at: timestamp,
      last_seen_at: "2026-12-04T00:00:00.000Z",
    },
    state: {
      dedupe_key: input.key, status: input.status, note: null, updated_at: timestamp,
      ...(input.deferredUntil ? { deferred_until: input.deferredUntil, defer_reason: "等待复核" } : {}),
    },
  };
}

function todos(items: ProjectTodo[], status: ProjectTodosResult["scan"]["status"] = "complete"): ProjectTodosResult {
  return { items, scan: { status, evaluated_at: "2026-12-04T00:00:00.000Z" } };
}

const rules: TodoRuleConfigItem[] = [
  { id: "inventory.unknown_stock", name: "库存未知", module: "products", severity: "mid", builtin: true, enabled: true },
  { id: "seo.example", name: "SEO 检查", module: "seo", severity: "high", builtin: false, enabled: true },
];

describe("todo brief", () => {
  it("counts the full deduped list and keeps review items separate from active attention", () => {
    const result = buildTodoBrief({
      period: "daily",
      todos: todos([
        todo({ key: "seo:page-a", status: "open", severity: "high", rule: "seo.example", subject: { kind: "url", key: "https://demo.example.test/page-a" } }),
        todo({ key: "sku:one", status: "in_progress", severity: "mid" }),
        todo({ key: "sku:review", status: "pending_review", severity: "low" }),
        todo({ key: "sku:done", status: "done", severity: "low" }),
        todo({ key: "sku:ignored", status: "ignored", severity: "low" }),
        todo({ key: "sku:unknown-rule", status: "open", rule: "custom.missing", deferredUntil: "2026-12-20" }),
      ], "partial"),
      rules,
      overview: null,
    });

    expect(result.counts).toEqual({
      total: 6,
      by_section: { products: 4, seo: 1, blog: 0, edm: 0, runs: 0, custom: 0, unknown: 1 },
      by_status: { open: 2, in_progress: 1, pending_review: 1, done: 1, ignored: 1 },
    });
    expect(result.attention.map((item) => item.dedupe_key)).toEqual(["seo:page-a", "sku:one"]);
    expect(result.pending_review.map((item) => item.dedupe_key)).toEqual(["sku:review"]);
    expect(result.attention[0]?.subject.key).toBe("https://demo.example.test/page-a");
    expect(result.attention[0]?.sources[0]?.path).toBe("skus");
    expect(result.overview).toEqual({
      state: "unavailable", kpis: [],
      analytics: { ga4: { state: "unavailable" }, gsc: { state: "unavailable" } },
    });
    expect(result.scan.limitations).toContain("规则扫描仅部分完成；缺失项不能视为已解决。");
    expect(result.attention[0]?.verification_hint).toContain("扫描不完整");
  });

  it("dedupes before weekly top-five selection and sorts severity, active status, first-seen, then key", () => {
    const candidateItems = [
      todo({ key: "high-open-b", status: "open", severity: "high", firstSeen: "2026-12-01T00:00:00.000Z" }),
      todo({ key: "high-progress", status: "in_progress", severity: "high", firstSeen: "2026-12-03T00:00:00.000Z" }),
      todo({ key: "high-open-a", status: "open", severity: "high", firstSeen: "2026-12-01T00:00:00.000Z" }),
      todo({ key: "high-deferred", status: "open", severity: "high", firstSeen: "2026-11-29T00:00:00.000Z", deferredUntil: "2026-12-25" }),
      todo({ key: "mid-progress", status: "in_progress", severity: "mid", firstSeen: "2026-11-30T00:00:00.000Z" }),
      todo({ key: "mid-open", status: "open", severity: "mid", firstSeen: "2026-11-30T00:00:00.000Z" }),
      todo({ key: "low-open", status: "open", severity: "low" }),
      todo({ key: "high-progress", status: "in_progress", severity: "high", firstSeen: "2026-12-03T00:00:00.000Z" }),
      todo({ key: "review", status: "pending_review", severity: "high" }),
    ];
    const result = buildTodoBrief({ period: "weekly", todos: todos(candidateItems), rules, overview: null });
    expect(result.attention.map((item) => item.dedupe_key)).toEqual([
      "high-progress", "high-open-a", "high-open-b", "mid-progress", "mid-open",
    ]);
    expect(result.pending_review.map((item) => item.dedupe_key)).toEqual(["review"]);
    expect(result.counts.total).toBe(8);
  });

  it("keeps same-subject rules independent when one is deferred", () => {
    const subject = { kind: "url", key: "https://demo.example.test/shared-page" };
    const deferred = todo({ key: "seo:title:shared-page", status: "open", rule: "seo.example", subject, deferredUntil: "2026-12-25" });
    const active = todo({ key: "seo:description:shared-page", status: "in_progress", rule: "seo.example", subject });
    active.finding.sources = [{ path: "seoIssues", record_key: "shared-page-description", collected_at: active.finding.last_seen_at }];
    const result = buildTodoBrief({ period: "weekly", todos: todos([deferred, active]), rules, overview: null });
    expect(result.counts.total).toBe(2);
    expect(result.attention.map((item) => item.dedupe_key)).toEqual(["seo:description:shared-page"]);
    expect(result.attention[0]?.sources).toEqual([
      { path: "seoIssues", record_key: "shared-page-description", collected_at: active.finding.last_seen_at },
    ]);
  });

  it("includes actual analytics windows and null/zero totals without page data", () => {
    const overview: OverviewData = {
      kpis: [
        { key: "products", label: "产品", value: "0" },
        { key: "online_rate", label: "在线率", value: "—" },
        { key: "reserved", label: "预留", value: "8", reserved: true },
      ],
      attention: [], readme: { overview: "", focus: "" }, agent_instruction: "", changelog: [],
      analytics: {
        ga4: { state: "ready", data: {
          version: 1, source: "ga4", site_url: "https://demo.example.test", from: "2026-11-01", to: "2026-11-30",
          updated_at: "2026-12-01T01:00:00.000Z", totals: { sessions: 0, active_users: null, key_events: 2 }, pages: [],
        } },
        gsc: { state: "invalid", message: "private file path must not be returned" },
      },
    };
    const result = buildTodoBrief({ period: "daily", todos: todos([]), rules, overview });
    expect(result.overview.kpis).toEqual([{ key: "products", label: "产品", value: "0" }]);
    expect(result.overview.analytics.ga4).toEqual({
      state: "ready", from: "2026-11-01", to: "2026-11-30", updated_at: "2026-12-01T01:00:00.000Z",
      totals: { sessions: 0, active_users: null, key_events: 2 },
    });
    expect(result.overview.analytics.gsc).toEqual({ state: "invalid", message: "快照格式无效或项目不匹配。" });
    expect(JSON.stringify(result)).not.toContain("private file path");
    expect(JSON.stringify(result)).not.toContain("pages");
  });
});
