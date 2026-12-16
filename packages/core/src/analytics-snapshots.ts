import { readFile } from "node:fs/promises";
import type { ISODate, ISODateTime, Url } from "@siteindex/shared";

type AnalyticsSource = "ga4" | "gsc";

export interface CoreGa4Metrics {
  sessions: number | null;
  active_users: number | null;
  key_events: number | null;
}

export interface CoreGa4Page extends CoreGa4Metrics {
  url: Url;
}

export interface CoreGa4Snapshot {
  version: 1;
  source: "ga4";
  site_url: Url;
  from: ISODate;
  to: ISODate;
  updated_at: ISODateTime;
  totals: CoreGa4Metrics;
  pages: CoreGa4Page[];
}

export interface CoreGscMetrics {
  clicks: number | null;
  impressions: number | null;
  ctr: number | null;
  position: number | null;
}

export interface CoreGscPage extends CoreGscMetrics {
  url: Url;
}

export interface CoreGscSnapshot {
  version: 1;
  source: "gsc";
  site_url: Url;
  from: ISODate;
  to: ISODate;
  updated_at: ISODateTime;
  totals: CoreGscMetrics;
  pages: CoreGscPage[];
}

export type CoreAnalyticsSource<T> =
  | { state: "missing" }
  | { state: "invalid"; message: string }
  | { state: "ready"; data: T };

export interface CoreAnalyticsSnapshots {
  ga4: CoreAnalyticsSource<CoreGa4Snapshot>;
  gsc: CoreAnalyticsSource<CoreGscSnapshot>;
}

interface SnapshotEnvelope<Source extends AnalyticsSource> {
  version: 1;
  source: Source;
  site_url: Url;
  from: ISODate;
  to: ISODate;
  updated_at: ISODateTime;
  totals: Record<string, unknown>;
  pages: unknown[];
}

type LoadedSnapshot =
  | { state: "missing" }
  | { state: "invalid"; message: string }
  | { state: "loaded"; value: unknown };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function httpUrl(value: unknown): URL | null {
  if (typeof value !== "string") return null;
  try {
    const parsed = new URL(value);
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username || parsed.password) return null;
    return parsed;
  } catch {
    return null;
  }
}

function belongsToProject(value: unknown, projectUrl: string): value is string {
  const candidate = httpUrl(value);
  const project = httpUrl(projectUrl);
  if (!candidate || !project) return false;
  const host = (hostname: string) => hostname.toLowerCase().replace(/^www\./, "");
  return host(candidate.hostname) === host(project.hostname) && candidate.port === project.port;
}

function isIsoDate(value: unknown): value is ISODate {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isIsoDateTime(value: unknown): value is ISODateTime {
  return typeof value === "string"
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && Number.isFinite(Date.parse(value));
}

function metric(value: unknown): number | null | undefined {
  if (value === null) return null;
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function ga4Metrics(row: Record<string, unknown>): CoreGa4Metrics | null {
  const sessions = metric(row.sessions);
  const activeUsers = metric(row.active_users);
  const keyEvents = metric(row.key_events);
  if (sessions === undefined || activeUsers === undefined || keyEvents === undefined) return null;
  return { sessions, active_users: activeUsers, key_events: keyEvents };
}

function gscMetrics(row: Record<string, unknown>): CoreGscMetrics | null {
  const clicks = metric(row.clicks);
  const impressions = metric(row.impressions);
  const ctr = metric(row.ctr);
  const position = metric(row.position);
  if (clicks === undefined || impressions === undefined || ctr === undefined || position === undefined) return null;
  if (ctr !== null && ctr > 1) return null;
  return { clicks, impressions, ctr, position };
}

function envelope<Source extends AnalyticsSource>(
  value: unknown,
  source: Source,
  projectUrl: string,
): SnapshotEnvelope<Source> | null {
  if (!isRecord(value) || value.version !== 1 || value.source !== source) return null;
  if (!belongsToProject(value.site_url, projectUrl)) return null;
  if (!isIsoDate(value.from) || !isIsoDate(value.to) || value.from > value.to) return null;
  if (!isIsoDateTime(value.updated_at) || !isRecord(value.totals) || !Array.isArray(value.pages)) return null;
  return {
    version: 1,
    source,
    site_url: value.site_url,
    from: value.from,
    to: value.to,
    updated_at: value.updated_at,
    totals: value.totals,
    pages: value.pages,
  };
}

function ga4Page(value: unknown, projectUrl: string): CoreGa4Page | null {
  if (!isRecord(value) || !belongsToProject(value.url, projectUrl)) return null;
  const metrics = ga4Metrics(value);
  return metrics ? { url: value.url, ...metrics } : null;
}

function gscPage(value: unknown, projectUrl: string): CoreGscPage | null {
  if (!isRecord(value) || !belongsToProject(value.url, projectUrl)) return null;
  const metrics = gscMetrics(value);
  return metrics ? { url: value.url, ...metrics } : null;
}

function mapPages<T>(values: unknown[], parse: (value: unknown) => T | null): T[] | null {
  const pages: T[] = [];
  for (const value of values) {
    const page = parse(value);
    if (!page) return null;
    pages.push(page);
  }
  return pages;
}

function parseGa4(value: unknown, projectUrl: string): CoreGa4Snapshot | null {
  const data = envelope(value, "ga4", projectUrl);
  if (!data) return null;
  const totals = ga4Metrics(data.totals);
  const pages = mapPages(data.pages, (page) => ga4Page(page, projectUrl));
  return totals && pages ? { ...data, totals, pages } : null;
}

function parseGsc(value: unknown, projectUrl: string): CoreGscSnapshot | null {
  const data = envelope(value, "gsc", projectUrl);
  if (!data) return null;
  const totals = gscMetrics(data.totals);
  const pages = mapPages(data.pages, (page) => gscPage(page, projectUrl));
  return totals && pages ? { ...data, totals, pages } : null;
}

async function loadJson(filePath: string, label: string): Promise<LoadedSnapshot> {
  let content: string;
  try {
    content = await readFile(filePath, "utf8");
  } catch (error) {
    if (isRecord(error) && error.code === "ENOENT") return { state: "missing" };
    return { state: "invalid", message: `${label} 快照无法读取。` };
  }
  try {
    return { state: "loaded", value: JSON.parse(content) as unknown };
  } catch {
    return { state: "invalid", message: `${label} 快照格式无效。` };
  }
}

async function readGa4(filePath: string, projectUrl: string): Promise<CoreAnalyticsSource<CoreGa4Snapshot>> {
  const loaded = await loadJson(filePath, "GA4");
  if (loaded.state !== "loaded") return loaded;
  const data = parseGa4(loaded.value, projectUrl);
  return data ? { state: "ready", data } : { state: "invalid", message: "GA4 快照格式无效或站点不匹配。" };
}

async function readGsc(filePath: string, projectUrl: string): Promise<CoreAnalyticsSource<CoreGscSnapshot>> {
  const loaded = await loadJson(filePath, "GSC");
  if (loaded.state !== "loaded") return loaded;
  const data = parseGsc(loaded.value, projectUrl);
  return data ? { state: "ready", data } : { state: "invalid", message: "GSC 快照格式无效或站点不匹配。" };
}

/** 读取两份互不阻断的只读快照；调用方传入布局解析后的文件路径。 */
export async function readAgentAnalyticsSnapshots(input: {
  ga4Path: string;
  gscPath: string;
  projectUrl: string;
}): Promise<CoreAnalyticsSnapshots> {
  const [ga4, gsc] = await Promise.all([
    readGa4(input.ga4Path, input.projectUrl),
    readGsc(input.gscPath, input.projectUrl),
  ]);
  return { ga4, gsc };
}
