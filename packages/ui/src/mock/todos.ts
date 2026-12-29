import { SEO_RULE_LABELS, type ProjectTodo, type ProjectTodosResult, type SaveTodoRulesInput, type SiteIndexApi, type TodoManualHistoryEntry, type TodoManualState, type TodoRuleConfigItem, type UpdateTodoManualInput } from "@siteindex/shared";
import { clone } from "./context";

const demoResult: ProjectTodosResult = {
  scan: { status: "complete", evaluated_at: "2026-11-13T08:00:00.000Z" },
  items: [
    {
      finding: {
        dedupe_key: "demo:inventory.stock-mismatch:DEMO001CP01",
        rule_id: "inventory.stock-mismatch",
        subject: { kind: "sku", key: "DEMO001CP01", label: "演示商品 DEMO001CP01" },
        title: "库存状态与 Feed 记录不一致",
        detail: "虚构样例：Feed 与最近一次库存视图对该商品给出了不同的状态。",
        severity: "high",
        sources: [
          { path: "skus", record_key: "DEMO001CP01", collected_at: "2026-11-13T07:58:00.000Z" },
          { path: "skuStockView", record_key: "DEMO001CP01", collected_at: "2026-11-13T07:59:00.000Z" },
        ],
        first_seen_at: "2026-11-10T08:00:00.000Z",
        last_seen_at: "2026-11-13T08:00:00.000Z",
      },
      state: { dedupe_key: "demo:inventory.stock-mismatch:DEMO001CP01", status: "open", note: null, updated_at: "2026-11-13T08:00:00.000Z" },
    },
    {
      finding: {
        dedupe_key: "demo:seo.title-review:https://demo-store.example.test/products/demo-item-001",
        rule_id: "seo.title-review",
        subject: { kind: "url", key: "https://demo-store.example.test/products/demo-item-001", label: "演示商品页面" },
        title: "页面标题需要复核",
        detail: "虚构样例：页面标题与项目内核心关键词的表达不一致。",
        severity: "mid",
        sources: [
          { path: "seoPages", record_key: "https://demo-store.example.test/products/demo-item-001", collected_at: "2026-11-13T07:40:00.000Z" },
        ],
        first_seen_at: "2026-11-09T08:00:00.000Z",
        last_seen_at: "2026-11-12T09:30:00.000Z",
      },
      state: { dedupe_key: "demo:seo.title-review:https://demo-store.example.test/products/demo-item-001", status: "pending_review", note: "等待内容负责人确认新版标题。", updated_at: "2026-11-12T10:00:00.000Z" },
    },
    {
      finding: {
        dedupe_key: "demo:content.blog-schema:demo-guide",
        rule_id: "content.blog-schema",
        subject: { kind: "blog", key: "demo-guide", label: "演示指南文章" },
        title: "文章结构化数据待核对",
        detail: "虚构样例：文章索引中的 schema 检查结果需要复核。",
        severity: "low",
        sources: [
          { path: "blogIndex", record_key: "demo-guide", collected_at: "2026-11-12T11:20:00.000Z" },
        ],
        first_seen_at: "2026-11-08T12:00:00.000Z",
        last_seen_at: "2026-11-12T11:20:00.000Z",
      },
      state: { dedupe_key: "demo:content.blog-schema:demo-guide", status: "pending_review", note: "虚构记录：规则重新匹配，等待再次复核。", updated_at: "2026-11-12T15:00:00.000Z" },
    },
    {
      finding: {
        dedupe_key: "demo:inventory.price-gap:DEMO002CP01",
        rule_id: "inventory.price-gap",
        subject: { kind: "sku", key: "DEMO002CP01", label: "演示商品 DEMO002CP01" },
        title: "价格历史存在日期缺口",
        detail: "虚构样例：当前可用的价格历史未覆盖全部预期日期。",
        severity: "mid",
        sources: [
          { path: "eventsDir", record_key: "DEMO002CP01/2026-11.jsonl", collected_at: "2026-11-11T06:00:00.000Z" },
        ],
        first_seen_at: "2026-11-07T08:00:00.000Z",
        last_seen_at: "2026-11-11T06:00:00.000Z",
      },
      state: { dedupe_key: "demo:inventory.price-gap:DEMO002CP01", status: "ignored", note: "虚构记录：当前阶段暂不跟进价格历史。", updated_at: "2026-11-11T08:00:00.000Z" },
    },
  ],
};

const demoHistory: Record<string, TodoManualHistoryEntry[]> = {
  "demo:inventory.stock-mismatch:DEMO001CP01": [
    { event_id: "demo-event-stock-1", dedupe_key: "demo:inventory.stock-mismatch:DEMO001CP01", action: "status_changed", from_status: null, to_status: "open", changed_at: "2026-11-10T08:00:00.000Z" },
    { event_id: "demo-event-stock-2", dedupe_key: "demo:inventory.stock-mismatch:DEMO001CP01", action: "note_changed", note: "等待下一次同步复核。", changed_at: "2026-11-10T09:00:00.000Z" },
  ],
  "demo:seo.title-review:https://demo-store.example.test/products/demo-item-001": [
    { event_id: "demo-event-seo-1", dedupe_key: "demo:seo.title-review:https://demo-store.example.test/products/demo-item-001", action: "status_changed", from_status: "open", to_status: "pending_review", changed_at: "2026-11-12T10:00:00.000Z" },
  ],
  "demo:content.blog-schema:demo-guide": [
    { event_id: "demo-event-blog-1", dedupe_key: "demo:content.blog-schema:demo-guide", action: "status_changed", from_status: "open", to_status: "done", changed_at: "2026-11-12T14:00:00.000Z" },
    { event_id: "demo-event-blog-2", dedupe_key: "demo:content.blog-schema:demo-guide", action: "rule_reopened", from_status: "done", to_status: "pending_review", rule_id: "content.blog-schema", absence_confirmed_at: "2026-11-11T08:00:00.000Z", changed_at: "2026-11-12T15:00:00.000Z" },
  ],
  "demo:inventory.price-gap:DEMO002CP01": [],
};

export function createTodosMock(): NonNullable<SiteIndexApi["todos"]> {
  const projects = new Map<string, ReturnType<typeof createProjectTodos>>();
  function project(id: string) {
    if (!projects.has(id)) projects.set(id, createProjectTodos());
    return projects.get(id)!;
  }
  return {
    list: async (id) => project(id).list(),
    listRules: async (id) => project(id).listRules(),
    saveRules: async (id, input) => project(id).saveRules(input),
    update: async (id, input) => project(id).update(input),
    history: async (id, key) => project(id).history(key),
  };
}

function createProjectTodos() {
  const state = clone(demoResult);
  const manual = new Map<string, ProjectTodo>();
  const history = clone(demoHistory);
  let eventNumber = 0;
  let rules: TodoRuleConfigItem[] = [
    { id: "inventory.unknown_stock", name: "库存状态未知", module: "products", description: "在售 SKU 最新库存状态为未知时生成待办。", condition: "当 SKU 的 stock_status 为 unknown 时触发。", severity: "mid", builtin: true, enabled: true },
    { id: "inventory.feed_anomaly", name: "Feed 缺席但页面仍有货", module: "products", description: "商品从 Feed 消失但页面仍显示有货时生成高优待办。", condition: "当最新同步记录中存在 type = feed_anomaly 的事件时触发。", severity: "high", builtin: true, enabled: true },
    { id: "inventory.sku_grouping_collision", name: "SKU 分组碰撞", module: "products", description: "推算出的父 SKU 与现有子 SKU 冲突时提醒核查分组规则。", condition: "当规则推算出的父 SKU 与已存在的子 SKU 重名时触发。", severity: "mid", builtin: true, enabled: true },
    ...Object.entries(SEO_RULE_LABELS).slice(0, 6).map(([rule, label]) => ({
      id: `seo.issue.${rule}`,
      name: `SEO：${label}`,
      module: "seo" as const,
      description: `当页面存在「${label}」问题时生成待办。`,
      condition: `当页面被检测到「${label}」且未被忽略时触发。`,
      severity: "mid" as const,
      builtin: true,
      enabled: true,
    })),
    { id: "edm.promotable_missing_usable_image", name: "可推广商品缺少可用图片", module: "edm", description: "可参与 EDM 推广的有货商品缺少可用图片 URL 时生成待办。", condition: "当有货且可推广的 SKU 缺少有效图片 URL 时触发。", severity: "mid", builtin: true, enabled: true },
    { id: "sync.latest_run_failed", name: "同步任务失败", module: "runs", description: "最近一次每日或每周同步失败或部分失败时生成待办。", condition: "当最近一次 daily 或 weekly 同步状态为 failed 或 partial 时触发。", severity: "high", builtin: true, enabled: true },
    { id: "sync.data_stale", name: "同步数据过期", module: "runs", description: "每日同步超过 36 小时或每周同步超过 14 天未成功时提醒。", condition: "当距上次成功 daily 同步超过 36 小时，或 weekly 同步超过 14 天时触发。", severity: "mid", builtin: true, enabled: true },
  ];

  const items = () => [
    ...state.items,
    ...rules.filter((rule) => !rule.builtin && rule.enabled !== false).map((rule) => manual.get(rule.id)!),
  ];
  return {
    list: () => clone({ ...state, items: items() }),
    listRules: () => clone(rules),
    saveRules: (input: SaveTodoRulesInput) => {
      const disabled = new Set(input.disabled_builtin_ids);
      const builtins = rules.filter((rule) => rule.builtin).map((rule) => ({ ...rule, enabled: !disabled.has(rule.id) }));
      const customs = input.custom_rules.map((rule) => ({ ...rule, builtin: false }));
      const now = new Date().toISOString();
      for (const rule of customs) {
        const dedupe_key = `custom:${rule.id}`;
        const previous = manual.get(rule.id);
        manual.set(rule.id, {
          finding: {
            dedupe_key, rule_id: rule.id, title: rule.name, detail: rule.description, severity: rule.severity,
            subject: { kind: "manual_check", key: rule.id, label: rule.name },
            sources: [{ path: "todoRules", record_key: rule.id, collected_at: now }],
            first_seen_at: previous?.finding.first_seen_at ?? now, last_seen_at: now,
          },
          state: previous?.state ?? { dedupe_key, status: "open", note: null, updated_at: now },
        });
      }
      rules = [...builtins, ...customs];
      return clone(rules);
    },
    update: (input: UpdateTodoManualInput) => {
      const current = items().find(({ finding }) => finding.dedupe_key === input.dedupe_key);
      if (!current) throw new Error("演示待办不存在。");
      const nextState: TodoManualState = {
        ...current.state,
        ...(input.status === undefined ? {} : { status: input.status }),
        ...(input.note === undefined ? {} : { note: input.note }),
        updated_at: new Date().toISOString(),
      };
      const events: TodoManualHistoryEntry[] = [];
      if (input.status !== undefined && input.status !== current.state.status) {
        events.push({ event_id: `demo-event-${++eventNumber}`, dedupe_key: input.dedupe_key, action: "status_changed", from_status: current.state.status, to_status: input.status, changed_at: nextState.updated_at });
      }
      if (input.note !== undefined && input.note !== current.state.note) {
        events.push({ event_id: `demo-event-${++eventNumber}`, dedupe_key: input.dedupe_key, action: "note_changed", note: input.note, changed_at: nextState.updated_at });
      }
      const active = nextState.status === "open" || nextState.status === "in_progress";
      if (!active && input.deferred_until) throw new Error("仅待处理或进行中的待办可以暂缓。");
      if (input.deferred_until !== undefined || !active) {
        const previousDate = current.state.deferred_until ?? null;
        const previousReason = current.state.defer_reason ?? null;
        const nextDate = input.deferred_until ?? null;
        const nextReason: string | null = nextDate === null ? null : input.defer_reason ?? null;
        if (previousDate !== nextDate || previousReason !== nextReason) {
          if (nextDate === null) {
            delete nextState.deferred_until;
            delete nextState.defer_reason;
          } else {
            nextState.deferred_until = nextDate;
            nextState.defer_reason = input.defer_reason;
          }
          events.push({
            event_id: `demo-event-${++eventNumber}`,
            dedupe_key: input.dedupe_key,
            action: "defer_changed",
            from_status: current.state.status,
            to_status: nextState.status,
            from_deferred_until: previousDate,
            to_deferred_until: nextDate,
            from_defer_reason: previousReason,
            to_defer_reason: nextReason,
            changed_at: nextState.updated_at,
          });
        }
      }
      current.state = nextState;
      history[input.dedupe_key] = [...(history[input.dedupe_key] ?? []), ...events];
      return clone(nextState);
    },
    history: (dedupeKey: string) => clone(history[dedupeKey] ?? []),
  };
}
