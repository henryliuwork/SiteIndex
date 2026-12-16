import type { InventorySummary } from "@siteindex/shared";

export const DEFAULT_TREND_CATEGORY_LIMIT = 3;
export const MAX_TREND_CATEGORY_LIMIT = 5;

export type TrendPoint = Record<string, string | number | null>;

export type TrendCount = Exclude<NonNullable<InventorySummary["trend"]["series"][number]["counts"]>[number], null>;
export type InventoryTrendSeries = InventorySummary["trend"]["series"][number];

export function trendDeltaPp(
  dates: readonly string[],
  rates: readonly (number | null)[] | undefined,
): { text: string; tone: "ok" | "danger" | "neutral" } {
  const latestDate = dates.at(-1);
  if (!latestDate || !rates) return { text: "—", tone: "neutral" };

  const previousDate = new Date(`${latestDate}T00:00:00.000Z`);
  previousDate.setUTCDate(previousDate.getUTCDate() - 7);
  const previousIndex = dates.indexOf(previousDate.toISOString().slice(0, 10));
  const latestIndex = dates.length - 1;
  const latest = rates[latestIndex];
  const previous = previousIndex >= 0 ? rates[previousIndex] : null;
  if (typeof latest !== "number" || typeof previous !== "number") return { text: "—", tone: "neutral" };

  const diff = Math.round((latest - previous) * 100);
  if (diff > 0) return { text: `+${diff}pp`, tone: "ok" };
  if (diff < 0) return { text: `${diff}pp`, tone: "danger" };
  return { text: "0pp", tone: "neutral" };
}

export function trendAxisDate(value: string): string {
  return value.slice(5);
}

export function trendCountAtDate(
  series: InventoryTrendSeries,
  dates: readonly string[],
  date: string | undefined,
): TrendCount | null {
  if (!date) return null;
  const index = dates.indexOf(date);
  return index < 0 ? null : series.counts?.[index] ?? null;
}

export function defaultTrendCategories(summary: InventorySummary): string[] {
  const available = summary.trend.series.map((series) => series.category);
  const availableSet = new Set(available);
  const watched = summary.category_rates.filter((category) => category.watched).map((category) => category.category);
  const prioritized = [...watched.filter((category) => availableSet.has(category)), ...available];
  return [...new Set(prioritized)].slice(0, DEFAULT_TREND_CATEGORY_LIMIT);
}

export function trendPoints(summary: InventorySummary, selectedCategories: readonly string[]): TrendPoint[] {
  const selected = new Set(selectedCategories);
  return summary.trend.dates.map((date, index) => {
    const point: TrendPoint = { day: date.slice(5) };
    for (const series of summary.trend.series) {
      if (selected.has(series.category)) point[series.category] = series.rates[index] ?? null;
    }
    return point;
  });
}

export function toggleTrendCategory(selection: readonly string[], category: string): string[] {
  if (selection.includes(category)) return selection.filter((item) => item !== category);
  if (selection.length >= MAX_TREND_CATEGORY_LIMIT) return [...selection];
  return [...selection, category];
}
