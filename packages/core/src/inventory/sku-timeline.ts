import type {
  InventoryEvent,
  InventoryLatest,
  InventorySkuTimeline,
  InventoryTimelineRange,
  InventoryTimelineSegment,
  SkuRecord,
  SkuStockView,
  StockStatus,
} from "@siteindex/shared";
import { compareKeys } from "../io/compare";

const DAY_MS = 86_400_000;
const TARGET_PERIOD_BUCKETS = 52;

function toCode(status: StockStatus | null): InventoryTimelineSegment["code"] {
  if (status === "in_stock") return "i";
  if (status === "out_of_stock") return "o";
  if (status === "preorder") return "p";
  if (status === "unknown") return "u";
  return ".";
}

function addDays(isoDate: string, delta: number): string {
  const ms = Date.parse(`${isoDate}T00:00:00Z`);
  if (!Number.isFinite(ms)) return isoDate;
  return new Date(ms + delta * DAY_MS).toISOString().slice(0, 10);
}

function diffDays(startIso: string, endIso: string): number {
  const s = Date.parse(`${startIso}T00:00:00Z`);
  const e = Date.parse(`${endIso}T00:00:00Z`);
  if (!Number.isFinite(s) || !Number.isFinite(e)) return 0;
  return Math.max(0, Math.round((e - s) / DAY_MS));
}

function eventLabel(event: InventoryEvent): string {
  switch (event.type) {
    case "stock_change":
      return event.to === "in_stock" ? "补货有货" : event.to === "out_of_stock" ? "缺货" : `库存变更 → ${String(event.to ?? "")}`;
    case "price_change":
      return event.from != null && event.to != null ? `调价 ${event.from} → ${event.to}` : "调价";
    case "new_sku":
      return "上新";
    case "removed_sku":
      return "下架";
    case "restored_sku":
      return "恢复上架";
    case "feed_anomaly":
      return "Feed 缺席异常";
    default:
      return String(event.type);
  }
}

function statusFromEvent(event: InventoryEvent): StockStatus | null {
  if (event.type === "removed_sku") return "out_of_stock";
  if (event.type === "new_sku" || event.type === "restored_sku") return "in_stock";
  if (event.type === "stock_change" && typeof event.to === "string") {
    if (event.to === "in_stock" || event.to === "out_of_stock" || event.to === "preorder" || event.to === "unknown") {
      return event.to;
    }
  }
  return null;
}

function previousStatusFromEvent(event: InventoryEvent): StockStatus | null {
  if (event.type === "stock_change" && typeof event.from === "string") {
    if (event.from === "in_stock" || event.from === "out_of_stock" || event.from === "preorder" || event.from === "unknown") {
      return event.from;
    }
  }
  return null;
}

function statusFromHistoryChar(ch: string): StockStatus | null {
  if (ch === "i") return "in_stock";
  if (ch === "o") return "out_of_stock";
  if (ch === "p") return "preorder";
  if (ch === "u") return "unknown";
  return null;
}

function buildChildDailyMap(
  sku: string,
  startDate: string,
  endDate: string,
  latest: InventoryLatest | undefined,
  record: SkuRecord | undefined,
  stockView: SkuStockView | undefined,
  events: readonly InventoryEvent[],
  observedDateSet: ReadonlySet<string> | null,
): { daily: Map<string, StockStatus | null>; eventsByDate: Map<string, string[]> } {
  const daily = new Map<string, StockStatus | null>();
  const eventsByDate = new Map<string, string[]>();
  const skuEvents = events
    .filter((event) => event.sku === sku && event.date)
    .sort((a, b) => compareKeys(a.date, b.date));

  for (const event of skuEvents) {
    const list = eventsByDate.get(event.date) ?? [];
    list.push(eventLabel(event));
    eventsByDate.set(event.date, list);
  }

  const firstSeen = record?.first_seen || skuEvents[0]?.date || latest?.since || null;
  const totalDays = diffDays(startDate, endDate);

  // Build authoritative map from real history_30d when available (respects "-" no-data days).
  const history30d = stockView?.history_30d?.trim();
  const historyMap = new Map<string, StockStatus | null>();
  let historyStartDay: string | null = null;
  let historyHasLeadingGap = false;
  if (history30d && history30d.length > 0) {
    historyStartDay = addDays(endDate, -(history30d.length - 1));
    historyHasLeadingGap = history30d[0] === "-" || history30d[0] === ".";
    for (let i = 0; i < history30d.length; i += 1) {
      const dayOffsetFromEnd = history30d.length - 1 - i;
      const day = addDays(endDate, -dayOffsetFromEnd);
      historyMap.set(day, statusFromHistoryChar(history30d[i]!));
    }
  }

  const hasEventsBeforeHistory = historyStartDay
    ? skuEvents.some((ev) => compareKeys(ev.date, historyStartDay!) < 0)
    : false;

  // Walk backwards from endDate using latest status and event transitions,
  // but never fabricate status for dates without real recorded data.
  let currentStatus: StockStatus | null = latest?.stock_status ?? stockView?.stock_status ?? null;
  const statusEventsDesc = skuEvents
    .filter((event) => statusFromEvent(event) !== null)
    .reverse();
  let eventIdx = 0;

  for (let offset = totalDays; offset >= 0; offset -= 1) {
    const day = addDays(startDate, offset);
    while (eventIdx < statusEventsDesc.length && compareKeys(statusEventsDesc[eventIdx]!.date, day) > 0) {
      const prev = previousStatusFromEvent(statusEventsDesc[eventIdx]!);
      if (prev) currentStatus = prev;
      eventIdx += 1;
    }
    const sameDayEvents = statusEventsDesc.filter((e) => e.date === day);
    if (sameDayEvents.length > 0) {
      const applied = statusFromEvent(sameDayEvents[0]!);
      if (applied) currentStatus = applied;
    }

    if (historyMap.has(day)) {
      const observed = historyMap.get(day) ?? null;
      daily.set(day, observed);
      if (observed !== null) currentStatus = observed;
    } else if (firstSeen && compareKeys(day, firstSeen) < 0) {
      daily.set(day, null);
    } else if (historyStartDay && compareKeys(day, historyStartDay) < 0 && historyHasLeadingGap && !hasEventsBeforeHistory && (!observedDateSet || !observedDateSet.has(day))) {
      // No recorded data at the start of the 30d window and no earlier events/sync runs.
      daily.set(day, null);
    } else if (observedDateSet && observedDateSet.size > 0 && !observedDateSet.has(day) && sameDayEvents.length === 0) {
      // No daily sync ran on this historical date -> keep as no-data instead of fabricating.
      daily.set(day, null);
    } else {
      daily.set(day, currentStatus);
    }

    for (const e of sameDayEvents) {
      const prev = previousStatusFromEvent(e);
      if (prev) currentStatus = prev;
    }
    while (eventIdx < statusEventsDesc.length && statusEventsDesc[eventIdx]!.date === day) {
      eventIdx += 1;
    }
  }

  return { daily, eventsByDate };
}

function aggregateParentStatus(statuses: (StockStatus | null)[]): StockStatus | null {
  const known = statuses.filter((s): s is StockStatus => s !== null);
  if (known.length === 0) return null;
  if (known.includes("in_stock")) return "in_stock";
  if (known.includes("preorder")) return "preorder";
  if (known.every((s) => s === "out_of_stock")) return "out_of_stock";
  return "unknown";
}

function dominantCode(counts: { i: number; o: number; p: number; u: number; dot: number }): InventoryTimelineSegment["code"] {
  const known = counts.i + counts.o + counts.p + counts.u;
  if (known === 0) return ".";
  if (counts.o > 0 && counts.i === 0 && counts.p === 0) return "o";
  if (counts.i >= counts.o && counts.i >= counts.p && counts.i >= counts.u) return "i";
  if (counts.o >= counts.p && counts.o >= counts.u) return "o";
  if (counts.p >= counts.u) return "p";
  return "u";
}

export function buildSkuInventoryTimeline(params: {
  sku: string;
  range: InventoryTimelineRange;
  latest: readonly InventoryLatest[];
  skus: readonly SkuRecord[];
  events: readonly InventoryEvent[];
  skuStock: readonly SkuStockView[];
  asOfDate?: string;
  observedDates?: readonly string[];
}): InventorySkuTimeline {
  const { sku, range, latest, skus, events, skuStock } = params;
  const stockRow = skuStock.find((row) => row.sku === sku);
  const childSkusFromStock = skuStock.filter((row) => !row.is_parent && row.parent_sku === sku).map((row) => row.sku);
  const childSkusFromRecords = skus.filter((row) => row.parent_sku === sku && row.sku !== sku).map((row) => row.sku);
  const childSkus = [...new Set([...childSkusFromStock, ...childSkusFromRecords])];
  const targetSkus = childSkus.length > 0 ? childSkus : [sku];

  const latestBySku = new Map(latest.map((row) => [row.sku, row]));
  const recordBySku = new Map(skus.map((row) => [row.sku, row]));
  const stockBySku = new Map(skuStock.map((row) => [row.sku, row]));

  const candidateDates: string[] = [];
  if (params.asOfDate) candidateDates.push(params.asOfDate);
  for (const s of targetSkus) {
    const rec = recordBySku.get(s);
    if (rec?.last_seen) candidateDates.push(rec.last_seen);
    const lat = latestBySku.get(s);
    if (lat?.since) candidateDates.push(lat.since);
  }
  for (const ev of events) {
    if (targetSkus.includes(ev.sku) && ev.date) candidateDates.push(ev.date);
  }
  const endDate = candidateDates.sort(compareKeys).at(-1) ?? new Date().toISOString().slice(0, 10);

  const earliestCandidates: string[] = [];
  for (const s of targetSkus) {
    const rec = recordBySku.get(s);
    if (rec?.first_seen) earliestCandidates.push(rec.first_seen);
  }
  for (const ev of events) {
    if (targetSkus.includes(ev.sku) && ev.date) earliestCandidates.push(ev.date);
  }
  const earliestKnown = earliestCandidates.sort(compareKeys)[0] ?? addDays(endDate, -29);

  const startDate = range === "all"
    ? earliestKnown
    : addDays(endDate, -(Number(range) - 1));

  const observedDateSet = params.observedDates && params.observedDates.length > 0
    ? new Set(params.observedDates)
    : null;
  const childMaps = targetSkus.map((s) =>
    buildChildDailyMap(s, startDate, endDate, latestBySku.get(s), recordBySku.get(s), stockBySku.get(s) ?? (s === sku ? stockRow : undefined), events, observedDateSet),
  );

  const totalDays = diffDays(startDate, endDate) + 1;
  const dailyEntries: { date: string; status: StockStatus | null; events: string[] }[] = [];
  let totalInStock = 0;
  let totalKnown = 0;

  for (let i = 0; i < totalDays; i += 1) {
    const date = addDays(startDate, i);
    const statuses = childMaps.map((m) => m.daily.get(date) ?? null);
    const status = targetSkus.length > 1 ? aggregateParentStatus(statuses) : (statuses[0] ?? null);
    const dayEvents = [...new Set(childMaps.flatMap((m) => m.eventsByDate.get(date) ?? []))];
    if (status !== null) {
      totalKnown += 1;
      if (status === "in_stock") totalInStock += 1;
    }
    dailyEntries.push({ date, status, events: dayEvents });
  }

  const useDaily = range === 30 || range === 60 || range === 90 || totalDays <= 90;
  const granularity: "day" | "period" = useDaily ? "day" : "period";
  const segments: InventoryTimelineSegment[] = [];

  if (useDaily) {
    for (const entry of dailyEntries) {
      const code = toCode(entry.status);
      segments.push({
        start_date: entry.date,
        end_date: entry.date,
        code,
        in_stock_days: code === "i" ? 1 : 0,
        out_of_stock_days: code === "o" ? 1 : 0,
        preorder_days: code === "p" ? 1 : 0,
        unknown_days: code === "u" ? 1 : 0,
        no_data_days: code === "." ? 1 : 0,
        ...(entry.events.length ? { events: entry.events } : {}),
      });
    }
  } else {
    const bucketSize = Math.max(2, Math.ceil(totalDays / TARGET_PERIOD_BUCKETS));
    for (let i = 0; i < dailyEntries.length; i += bucketSize) {
      const slice = dailyEntries.slice(i, i + bucketSize);
      if (!slice.length) continue;
      const counts = { i: 0, o: 0, p: 0, u: 0, dot: 0 };
      const bucketEvents: string[] = [];
      for (const entry of slice) {
        const code = toCode(entry.status);
        if (code === "i") counts.i += 1;
        else if (code === "o") counts.o += 1;
        else if (code === "p") counts.p += 1;
        else if (code === "u") counts.u += 1;
        else counts.dot += 1;
        for (const ev of entry.events) {
          if (!bucketEvents.includes(ev)) bucketEvents.push(ev);
        }
      }
      segments.push({
        start_date: slice[0]!.date,
        end_date: slice.at(-1)!.date,
        code: dominantCode(counts),
        in_stock_days: counts.i,
        out_of_stock_days: counts.o,
        preorder_days: counts.p,
        unknown_days: counts.u,
        no_data_days: counts.dot,
        ...(bucketEvents.length ? { events: bucketEvents.slice(0, 6) } : {}),
      });
    }
  }

  return {
    sku,
    range,
    granularity,
    start_date: startDate,
    end_date: endDate,
    online_rate: totalKnown > 0 ? totalInStock / totalKnown : null,
    segments,
  };
}
