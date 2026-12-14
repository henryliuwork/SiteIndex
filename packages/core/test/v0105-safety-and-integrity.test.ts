import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { CSV_HEADERS, PATHS, type ReadmeSaveOptions, type SiteConfig } from "@siteindex/shared";
import { afterEach, expect, it, vi } from "vitest";
import { readCsv, writeCsv } from "../src/io/csv";
import { readJsonl } from "../src/io/jsonl";
import { withLock } from "../src/io/runner-lock";
import { runWeekly } from "../src/jobs/weekly";
import { createCoreService } from "../src/service";
import { repairProjectFile, validateProjectFiles } from "../src/validate";

const roots: string[] = [];
const revision = (content: string) => createHash("sha256").update(content).digest("hex");
const repairOptions = { runJob: async () => ({ status: "ok", summary: "ok" }) };

async function setup() {
  const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-v0105-"));
  roots.push(root);
  const project = path.join(root, "synthetic");
  await cp(path.resolve("fixtures/e-v050-w0/projects/legacy"), project, { recursive: true });
  const sitePath = path.join(project, PATHS.site);
  const config = JSON.parse((await readFile(sitePath, "utf8")).replaceAll("synthetic-shop.test", "example.test")) as SiteConfig;
  config.crawl.rate_limit_ms = 0;
  await writeFile(sitePath, JSON.stringify(config, null, 2) + "\n");
  const api = createCoreService({ resolveProject: () => project, deviceId: "synthetic-device", cacheDir: path.join(root, "cache") });
  return { project, sitePath, config, api };
}

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

it.each([{ headers: CSV_HEADERS.skuMedia }, { headers: CSV_HEADERS.skuMediaV2 }, { headers: CSV_HEADERS.skuMediaV3 }])("validates V1/V2/V3 media headers and preserves metadata when tidying (%j)", async ({ headers }) => {
  const { project } = await setup();
  const mediaPath = path.join(project, PATHS.skuMedia);
  const sku = (await readJsonl(path.join(project, PATHS.skus)))[0]!.sku;
  const media = { sku, image_role: "main", image_url: "https://example.test/main.jpg", source: "cdn",
    width: 800, height: 600, updated_at: "2026-12-08", media_id: "synthetic-media-id", source_hash: "synthetic-source-hash",
    image_source_preference: "manual" };
  await writeCsv(mediaPath, [media], headers, ["sku", "image_role"]);
  const before = await readFile(mediaPath, "utf8");
  const report = await validateProjectFiles(project);
  expect(report.files.filter((file) => file.path === PATHS.skuMedia)).toEqual([
    expect.objectContaining({ status: "ok", records: 1, repair: "autofix" }),
  ]);
  expect(await readFile(mediaPath, "utf8")).toBe(before);
  await repairProjectFile(project, PATHS.skuMedia, "autofix", repairOptions);
  expect((await readFile(mediaPath, "utf8")).split("\n")[0]).toBe(CSV_HEADERS.skuMediaV3.join(","));
  expect((await readCsv(mediaPath))[0]).toMatchObject({
    sku: media.sku, image_url: media.image_url,
    media_id: headers !== CSV_HEADERS.skuMedia ? media.media_id : null,
    source_hash: headers !== CSV_HEADERS.skuMedia ? media.source_hash : null,
    image_source_preference: headers === CSV_HEADERS.skuMediaV3 ? media.image_source_preference : null,
  });
});

it("accepts and preserves a V3 preference-only media row", async () => {
  const { project } = await setup();
  const mediaPath = path.join(project, PATHS.skuMedia);
  const sku = (await readJsonl(path.join(project, PATHS.skus)))[0]!.sku;
  const marker = { sku, image_role: "main", image_url: null, alt_text: null, source: null,
    width: null, height: null, updated_at: "2026-12-08", media_id: null, source_hash: null,
    image_source_preference: "feed" };
  await writeCsv(mediaPath, [marker], CSV_HEADERS.skuMediaV3, ["sku", "image_role"]);
  const before = await readFile(mediaPath, "utf8");
  const report = await validateProjectFiles(project);
  expect(report.files.filter((file) => file.path === PATHS.skuMedia)).toEqual([
    expect.objectContaining({ status: "ok", records: 1, repair: "autofix" }),
  ]);
  expect(await readFile(mediaPath, "utf8")).toBe(before);
  await repairProjectFile(project, PATHS.skuMedia, "autofix", repairOptions);
  expect((await readCsv(mediaPath))[0]).toMatchObject(marker);
  expect((await readFile(mediaPath, "utf8")).split("\n")[0]).toBe(CSV_HEADERS.skuMediaV3.join(","));
});

it("keeps unknown media headers intact and backs up current bytes before archive restoration", async () => {
  const { project } = await setup();
  const mediaPath = path.join(project, PATHS.skuMedia);
  const current = "sku,unrecognized\r\nSYN-001,valuable-current-data\r\n";
  await mkdir(path.dirname(mediaPath), { recursive: true });
  await writeFile(mediaPath, current);
  const report = await validateProjectFiles(project);
  expect(report.files).toContainEqual(expect.objectContaining({ path: PATHS.skuMedia, rule: "header", status: "error" }));
  await expect(repairProjectFile(project, PATHS.skuMedia, "autofix", repairOptions)).rejects.toThrow("原文件未修改");
  expect(await readFile(mediaPath, "utf8")).toBe(current);
  const archived = CSV_HEADERS.skuMedia.join(",") + "\n";
  const archivePath = path.join(project, PATHS.archiveDir, "2026-11", PATHS.skuMedia + ".gz");
  await mkdir(path.dirname(archivePath), { recursive: true });
  await writeFile(archivePath, gzipSync(archived));
  await repairProjectFile(project, PATHS.skuMedia, "restore_archive", repairOptions);
  expect(await readFile(mediaPath, "utf8")).toBe(archived);
  const quarantine = path.join(project, PATHS.archiveDir, "quarantine");
  const backups = await readdir(quarantine, { recursive: true });
  const backup = backups.find((name) => path.basename(name).startsWith("sku_media.csv."));
  expect(backup).toBeDefined();
  expect(await readFile(path.join(quarantine, backup!), "utf8")).toBe(current);
});

it.each(["truncated", "http-error", "forbidden", "network-error"])("weekly preserves unchecked issues and pages during %s", async (mode) => {
  const { project, config } = await setup();
  const urls = Array.from({ length: mode === "network-error" ? 6 : 2 }, (_, i) => `https://example.test/page-${i + 1}`);
  await writeFile(path.join(project, PATHS.seoIssues), "");
  let secondRun = false;
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    if (input.endsWith("sitemap.xml")) return new Response(`<urlset>${urls.map((url) => `<url><loc>${url}</loc></url>`).join("")}</urlset>`);
    if (secondRun && input === urls[1]) {
      if (mode === "network-error") throw new Error("synthetic fetch failed");
      if (mode === "http-error") return new Response("temporary failure", { status: 503 });
      if (mode === "forbidden") return new Response("access denied", { status: 403 });
    }
    const title = secondRun || urls.indexOf(input) > 1 ? `<title>Unique corrected title for ${input}</title>` : "";
    return new Response(`<html><head>${title}</head><body><main><h1>Example</h1></main></body></html>`);
  }));
  await runWeekly(project, config, { date: "2026-12-01" });
  const oldIssues = await readJsonl(path.join(project, PATHS.seoIssues));
  expect(oldIssues.filter((issue) => issue.rule === "title_missing" && issue.status === "open")).toHaveLength(2);
  const oldPages = await readJsonl(path.join(project, PATHS.seoPages));
  // Duplicate titles require coverage beyond the successfully fetched page.
  const crossPage = { ...oldIssues.find((issue) => issue.url === urls[0])!, rule: "title_duplicate", status: "open" };
  await writeFile(path.join(project, PATHS.seoIssues), [...oldIssues, crossPage].map((row) => JSON.stringify(row)).join("\n") + "\n");
  secondRun = true;
  if (mode === "truncated") config.crawl.max_pages = 1;
  const result = await runWeekly(project, config, { date: "2026-12-08" });
  expect(result.status).not.toBe("failed");
  const issues = await readJsonl(path.join(project, PATHS.seoIssues));
  expect(issues).toContainEqual(expect.objectContaining({ url: urls[0], rule: "title_missing", status: "fixed" }));
  expect(issues).toContainEqual(oldIssues.find((issue) => issue.url === urls[1] && issue.rule === "title_missing"));
  expect(issues).toContainEqual(crossPage);
  const pages = await readJsonl(path.join(project, PATHS.seoPages));
  expect(pages).toHaveLength(urls.length);
  expect(pages).toContainEqual(oldPages.find((page) => page.url === urls[1]));
});

it("rejects stale README revisions and patches only selected sections without losing mausbot changes", async () => {
  const { project, api } = await setup();
  const readmePath = path.join(project, PATHS.readme);
  await writeFile(readmePath, "# Example\r\n\r\n## 项目概况\r\nOld overview\r\n\r\n## 当前重点\r\nOld focus\r\n\r\n## 工作规则与偏好\r\nKeep rules\r\n");
  const rev1 = await api.readme.get("synthetic");
  const mausbot = (await readFile(readmePath, "utf8")).replace("Old focus", "mausbot priority\r\n  keep spacing");
  await writeFile(readmePath, mausbot);
  const blocks = { ...rev1.user_blocks, overview: "Updated overview" };
  await expect(api.readme.saveUserBlocks("synthetic", blocks, { revision: rev1.revision, dirty_paths: ["overview"] }))
    .rejects.toMatchObject({ code: "CONFIG_INVALID", error_detail: { operation: "readme.saveUserBlocks" } });
  expect(await readFile(readmePath, "utf8")).toBe(mausbot);
  const rev2 = await api.readme.get("synthetic");
  expect(rev2.revision).toBe(revision(mausbot));
  await api.readme.saveUserBlocks("synthetic", blocks, { revision: rev2.revision, dirty_paths: ["overview"] });
  const saved = await api.readme.get("synthetic");
  expect(saved.revision).not.toBe(rev2.revision);
  expect(saved.user_blocks).toEqual({ ...rev2.user_blocks, overview: blocks.overview });
  expect(await readFile(readmePath, "utf8")).toBe(mausbot.replace("Old overview", "Updated overview"));
  await api.readme.saveUserBlocks("synthetic", blocks, { revision: saved.revision, dirty_paths: [] });
  expect((await api.readme.get("synthetic")).revision).toBe(saved.revision);
  await expect(api.readme.saveUserBlocks("synthetic", { ...blocks, focus: "" }, { dirty_paths: ["focus"] }))
    .rejects.toMatchObject({ code: "CONFIG_INVALID" });
  await expect(api.readme.saveUserBlocks("synthetic", blocks, { dirty_paths: ["unknown"] } as unknown as ReadmeSaveOptions))
    .rejects.toMatchObject({ code: "CONFIG_INVALID" });
  await api.readme.saveUserBlocks("synthetic", blocks, { clear: ["focus"] });
  expect((await api.readme.get("synthetic")).user_blocks).toEqual({ ...saved.user_blocks, focus: "" });
});

it("categories and schedule share the site revision and merge only their selected fields", async () => {
  const { sitePath, api } = await setup();
  const categories = await api.categories.get("synthetic");
  const schedule = await api.schedule.get("synthetic");
  expect(categories.revision).toBe(schedule.revision);
  const disk = JSON.parse(await readFile(sitePath, "utf8")) as SiteConfig;
  disk.brand.tagline = "mausbot latest brand";
  disk.crawl.max_pages = 321;
  disk.schedule.daily.enabled = true;
  await writeFile(sitePath, JSON.stringify(disk, null, 2) + "\n");
  const external = await readFile(sitePath, "utf8");
  await expect(api.categories.save("synthetic", { mode: "manual" }, { revision: categories.revision }))
    .rejects.toMatchObject({ code: "CONFIG_INVALID", error_detail: { operation: "categories.save" } });
  await expect(api.schedule.save("synthetic", schedule.config, { revision: schedule.revision }))
    .rejects.toMatchObject({ code: "CONFIG_INVALID", error_detail: { operation: "schedule.save" } });
  expect(await readFile(sitePath, "utf8")).toBe(external);
  const latest = await api.categories.get("synthetic");
  const categoryResult = await api.categories.save("synthetic", { mode: "manual" }, {
    revision: latest.revision, dirty_paths: ["categories.mode"],
  });
  expect(categoryResult.revision).toBe(revision(await readFile(sitePath, "utf8")));
  expect(categoryResult.revision).not.toBe(latest.revision);
  expect((await api.projects.get("synthetic")).config_revision).toBe(categoryResult.revision);
  const afterCategories = JSON.parse(await readFile(sitePath, "utf8")) as SiteConfig;
  expect(afterCategories.schedule).toEqual(disk.schedule);
  const categoryNoop = await api.categories.get("synthetic");
  await api.categories.save("synthetic", categoryNoop, { revision: categoryNoop.revision, dirty_paths: [] });
  expect(revision(await readFile(sitePath, "utf8"))).toBe(categoryResult.revision);
  const updated = await api.schedule.get("synthetic");
  expect(updated.revision).toBe(categoryResult.revision);
  const savedSchedule = await api.schedule.save("synthetic", { ...schedule.config, daily: { ...schedule.config.daily, time: "09:15" } }, {
    revision: updated.revision, dirty_paths: ["schedule.daily.time"],
  });
  expect(savedSchedule.revision).toBe(revision(await readFile(sitePath, "utf8")));
  expect(savedSchedule.revision).not.toBe(updated.revision);
  expect(savedSchedule.config).toEqual({ ...updated.config, daily: { ...updated.config.daily, time: "09:15" } });
  const persisted = JSON.parse(await readFile(sitePath, "utf8")) as SiteConfig;
  expect(persisted.brand).toEqual(disk.brand);
  expect(persisted.crawl).toEqual(disk.crawl);
  expect(persisted.categories).toMatchObject({ ...disk.categories, mode: "manual" });
  expect(persisted).not.toHaveProperty("revision");
  expect(persisted.categories).not.toHaveProperty("revision");
  expect({ ...persisted, schedule: afterCategories.schedule }).toEqual(afterCategories);
  const before = await readFile(sitePath, "utf8");
  await api.schedule.save("synthetic", savedSchedule.config, { revision: savedSchedule.revision, dirty_paths: [] });
  expect(await readFile(sitePath, "utf8")).toBe(before);
});

it("README, categories and schedule refuse writes while another project operation holds the lock", async () => {
  const { project, api } = await setup();
  const schedule = await api.schedule.get("synthetic");
  let release!: () => void;
  let acquired!: () => void;
  const ready = new Promise<void>((resolve) => { acquired = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const held = withLock(project, async () => { acquired(); await gate; });
  await ready;
  try {
    await expect(api.readme.saveUserBlocks("synthetic", { overview: "Locked", focus: "", rules: "" })).rejects.toMatchObject({ code: "LOCKED" });
    await expect(api.categories.save("synthetic", { mode: "feed" })).rejects.toMatchObject({ code: "LOCKED" });
    await expect(api.schedule.save("synthetic", schedule.config)).rejects.toMatchObject({ code: "LOCKED" });
  } finally { release(); await held; }
});
