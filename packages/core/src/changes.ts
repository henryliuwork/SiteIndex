import { readdir } from "node:fs/promises";
import path from "node:path";
import {
  pathsFor,
  type InventoryEvent,
  type ProjectChangesResult,
  type RunLog,
  type SeoIssue,
  type SiteIndexError,
} from "@siteindex/shared";
import { compareKeys } from "./io/compare";
import { readJsonl } from "./io/jsonl";
import { resolveProjectLayout } from "./io/project-layout";

function makeError(code: SiteIndexError["code"], message: string, detail?: string): SiteIndexError {
  return detail !== undefined ? { code, message, detail } : { code, message };
}

function runTimestamp(run: RunLog): string {
  return run.finished_at ?? run.started_at;
}

function compareEvents(a: InventoryEvent, b: InventoryEvent): number {
  return compareKeys(a.date, b.date)
    || compareKeys(a.sku, b.sku)
    || compareKeys(a.type, b.type)
    || compareKeys(String(a.from ?? ""), String(b.from ?? ""))
    || compareKeys(String(a.to ?? ""), String(b.to ?? ""));
}

function compareIssues(a: SeoIssue, b: SeoIssue): number {
  return compareKeys(a.first_seen, b.first_seen)
    || compareKeys(a.url, b.url)
    || compareKeys(a.rule, b.rule);
}

async function readAllInventoryEvents(eventsDir: string): Promise<InventoryEvent[]> {
  let entries: string[];
  try {
    entries = (await readdir(eventsDir))
      .filter((name) => name.endsWith(".jsonl"))
      .sort(compareKeys);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const all: InventoryEvent[] = [];
  for (const name of entries) {
    const rows = (await readJsonl(path.join(eventsDir, name)).catch(() => [])) as unknown as InventoryEvent[];
    all.push(...rows);
  }
  return all;
}

/**
 * Computes a deterministic, stable-sorted cross-table change summary for CLI `siteindex changes`.
 * Only reads files under `index/` (or `_site-index/`).
 */
export async function computeProjectChanges(
  projectRoot: string,
  sinceRunId?: string,
): Promise<ProjectChangesResult> {
  const layout = await resolveProjectLayout(projectRoot);
  const paths = pathsFor(layout);

  const runs = (await readJsonl(path.join(projectRoot, paths.runs)).catch(() => [])) as unknown as RunLog[];
  const sortedRuns = [...runs].sort((a, b) =>
    compareKeys(runTimestamp(b), runTimestamp(a)) || compareKeys(b.run_id, a.run_id));

  const latestRun = sortedRuns[0] ?? null;
  let sinceRun: RunLog | null = null;
  if (sinceRunId !== undefined) {
    const trimmed = sinceRunId.trim();
    const matched = sortedRuns.find((run) => run.run_id === trimmed);
    if (!matched) {
      throw makeError("UNKNOWN", `找不到指定的运行记录: ${trimmed}`, trimmed);
    }
    sinceRun = matched;
  } else if (sortedRuns.length >= 2) {
    sinceRun = sortedRuns[1] ?? null;
  } else {
    sinceRun = latestRun;
  }

  const sinceAt = sinceRun ? runTimestamp(sinceRun) : null;
  const latestAt = latestRun ? runTimestamp(latestRun) : null;
  const sinceDate = sinceAt ? sinceAt.slice(0, 10) : null;

  const eventsDir = path.join(projectRoot, paths.eventsDir);
  const allEvents = await readAllInventoryEvents(eventsDir);
  const filteredEvents = sinceDate
    ? allEvents.filter((event) => typeof event.date === "string" && event.date >= sinceDate)
    : allEvents;

  const newSkus = filteredEvents.filter((event) => event.type === "new_sku").sort(compareEvents);
  const removedSkus = filteredEvents.filter((event) => event.type === "removed_sku").sort(compareEvents);
  const priceChanges = filteredEvents.filter((event) => event.type === "price_change").sort(compareEvents);
  const stockChanges = filteredEvents.filter((event) => event.type === "stock_change").sort(compareEvents);

  const allIssues = (await readJsonl(path.join(projectRoot, paths.seoIssues)).catch(() => [])) as unknown as SeoIssue[];
  const newSeoIssues = allIssues
    .filter((issue) => issue.status === "open" && (!sinceDate || (typeof issue.first_seen === "string" && issue.first_seen >= sinceDate)))
    .sort(compareIssues);

  return {
    since_run_id: sinceRun?.run_id ?? null,
    latest_run_id: latestRun?.run_id ?? null,
    since_at: sinceAt,
    latest_at: latestAt,
    new_skus: newSkus,
    removed_skus: removedSkus,
    price_changes: priceChanges,
    stock_changes: stockChanges,
    new_seo_issues: newSeoIssues,
  };
}
