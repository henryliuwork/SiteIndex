import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { access, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readCsv, writeCsv, type CoreService } from "@siteindex/core";
import { CSV_HEADERS, EXIT, PATHS, type CliJsonOutput, type CreateProjectInput, type InventoryLatest, type ProductGroupFamily, type ProductView, type ScenarioQueryResult, type SeoIssue, type SiteConfig, type ScheduleConfig, type SkillInfo, type SkuImageRow, type ValidationReport } from "@siteindex/shared";
import { main, type CliIO } from "../src";

const projectFixture = fileURLToPath(new URL("../../../fixtures/expected/project/", import.meta.url));
const edmContentFixture = fileURLToPath(new URL("../../../fixtures/inputs/edm/2026-10-20-halloween/content.json", import.meta.url));
const expectedEmail = fileURLToPath(new URL("../../../fixtures/expected/project/edm/2026-10-20-halloween/email.html", import.meta.url));
const expectedProducts = fileURLToPath(new URL("../../../fixtures/expected/project/edm/2026-10-20-halloween/products.json", import.meta.url));
const skillsFixture = fileURLToPath(new URL("../../../skills/", import.meta.url));
const fixtureConfig = JSON.parse(readFileSync(path.join(projectFixture, PATHS.site), "utf8")) as SiteConfig;

const testSchedule: ScheduleConfig = {
  daily: { enabled: true, days: [1, 2, 3, 4, 5, 6, 7], time: "02:00" },
  validate: { enabled: true, days: [1, 2, 3, 4, 5, 6, 7], time: "02:30" },
  weekly: { enabled: true, days: [1], time: "03:00" },
  readme: { enabled: true, days: [7], time: "05:00" },
  monthly: { enabled: true, day_of_month: 1, time: "04:00" },
  options: { wake_to_run: true, run_if_missed: true, notify_on_failure: true, validate_after_sync: true },
};

let tempRoot = "";
let projectPath = "";
let fixtureReady = false;

beforeEach(async () => {
  tempRoot = await mkdtemp(path.join(os.tmpdir(), "siteindex-cli-"));
  projectPath = path.join(tempRoot, "kingsyard");
  fixtureReady = false;
}, 30000);

afterEach(async () => {
  vi.unstubAllEnvs();
  if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
}, 30000);

async function copyFixtureProject(): Promise<void> {
  if (fixtureReady) return;
  await cp(projectFixture, projectPath, { recursive: true });
  await cp(edmContentFixture, path.join(projectPath, "edm", "2026-10-20-halloween", "content.json"));
  fixtureReady = true;
}

function collect(service?: CoreService, options: Partial<CliIO> = {}) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIO = {
    out: (value) => stdout.push(value),
    err: (value) => stderr.push(value),
    cwd: tempRoot,
    settings: { projects_root: tempRoot, cache_dir: path.join(tempRoot, "cache"), device_id: "cli-test", device_name: "CLI Test" },
    ...(service ? { service } : {}),
    ...options,
  };
  return { io, stdout, stderr };
}

function parseEnvelope<T = unknown>(text: string): CliJsonOutput<T> {
  return JSON.parse(text) as CliJsonOutput<T>;
}

function mockService() {
  const jobResult = { runId: "2026-10-26-weekly", job: "weekly", status: "ok", exitCode: EXIT.OK, summary: "每周同步完成。" };
  const report: ValidationReport = { checked_at: "2026-10-26T00:00:00Z", trigger: "manual", summary: { total: 1, ok: 1, error: 0, missing: 0, conflict_copy: 0 }, files: [] };
  const queryResult = { rows: [{ handle: "sample" }], total: 1 };
  const service = {
    projects: {
      detect: vi.fn(async (url: string) => ({ input: url, platform: "other" })),
      create: vi.fn(async (_input: unknown) => ({ id: "kingsyard", runId: "2026-10-26-daily" })),
      get: vi.fn(async () => ({ config: { ...fixtureConfig, schedule: testSchedule } })),
      inspectFeed: vi.fn(async () => ({ items: 16, usable_skus: 16 })),
    },
    runJob: vi.fn(async () => jobResult),
    files: {
      validate: vi.fn(async () => report),
      repair: vi.fn(async (_id: string, file: string) => ({ path: file, status: "ok" })),
    },
    products: {
      list: vi.fn(async () => queryResult),
      skuBrief: vi.fn(async (_id: string, _sku: string) => ({
        data: null,
        metadata: { sources: [], collected_at: null, missing_fields: [], quality: "complete" as const, anomalies: [] },
      })),
      changes: vi.fn(async (_id: string, _sku?: string) => ({
        data: [],
        metadata: { sources: [], collected_at: null, missing_fields: [], quality: "complete" as const, anomalies: [] },
      })),
      groupFamily: vi.fn(async (_id: string, sku: string): Promise<ScenarioQueryResult<ProductGroupFamily>> => ({
        data: { sku, role: "single", parent_sku: null, child_skus: [], collision: null, members: [{ sku, role: "single", stock: null }] },
        metadata: { sources: [], collected_at: null, missing_fields: [], quality: "complete" as const, anomalies: [] },
      })),
    },
    inventory: { listSkus: vi.fn(async () => queryResult) },
    seo: {
      listPages: vi.fn(async () => queryResult),
      listIssues: vi.fn(async () => queryResult),
      pageBrief: vi.fn(async (_id: string, _url: string): Promise<ScenarioQueryResult<null>> => ({
        data: null,
        metadata: { sources: [], collected_at: null, missing_fields: [], quality: "complete", anomalies: [] },
      })),
      issueCandidates: vi.fn(async (_id: string, _url?: string): Promise<ScenarioQueryResult<SeoIssue[]>> => ({
        data: [],
        metadata: { sources: [], collected_at: null, missing_fields: [], quality: "complete", anomalies: [] },
      })),
      internalLinkContext: vi.fn(async (_id: string, _url: string): Promise<ScenarioQueryResult<null>> => ({
        data: null,
        metadata: { sources: [], collected_at: null, missing_fields: [], quality: "complete", anomalies: [] },
      })),
    },
    content: { listBlog: vi.fn(async () => queryResult), listKeywords: vi.fn(async () => queryResult) },
    edm: {
      listImages: vi.fn(async () => queryResult),
      setManualImage: vi.fn(async (_id: string, sku: string, url: string | null) => ({ sku, manual_image_url: url })),
      candidates: vi.fn(async (_id: string, _query: unknown) => ({
        data: { rows: [], total: 0 },
        metadata: { sources: [], collected_at: null, missing_fields: [], quality: "complete" as const, anomalies: [] },
      })),
      mediaGaps: vi.fn(async (_id: string, _query: unknown) => ({
        data: { rows: [], total: 0 },
        metadata: { sources: [], collected_at: null, missing_fields: [], quality: "complete" as const, anomalies: [] },
      })),
      campaignSafety: vi.fn(async (_id: string, _query: unknown) => ({
        data: { scope: "local_product_data" as const, status: "clear" as const, checked_skus: [], findings: [] },
        metadata: { sources: [], collected_at: null, missing_fields: [], quality: "complete" as const, anomalies: [] },
      })),
      renderIndex: vi.fn(async () => ({ content: "# Synthetic EDM\n", sku_count: 2, missing_image_count: 1 })),
    },
    categories: {
      get: vi.fn(async () => ({ mode: "feed" })),
      preview: vi.fn(async () => ({ categories: [], uncategorized: 0, multi_matched: 0, candidates: [] })),
      save: vi.fn(async () => ({ categories: [], uncategorized: 0, multi_matched: 0, candidates: [] })),
    },
    folders: {
      list: vi.fn(async () => []), create: vi.fn(async () => []), describe: vi.fn(async () => []),
    },
    schedule: {
      get: vi.fn(async () => ({ config: testSchedule, registered: false, next_runs: [] })),
      save: vi.fn(async (_id: string, config: ScheduleConfig) => ({ config, registered: false, next_runs: [] })),
    },
    runner: { get: vi.fn(async () => ({ runner: null, this_device: { device_id: "cli-test", device_name: "CLI Test" }, is_this_device: false })) },
    invalidate: vi.fn(),
  };
  return { service: service as unknown as CoreService, methods: service };
}

describe("siteindex CLI", () => {
  it("sets a parent image on every child and reports the old manual values", async () => {
    const { service, methods } = mockService();
    const imageRows = new Map<string, string | null>([["CHILD-A", "https://cdn.example.test/old.jpg"], ["CHILD-B", null]]);
    vi.mocked(service.edm.listImages).mockImplementation(async () => ({
      rows: [...imageRows].map(([sku, manual_image_url]) => ({
        sku, title: sku, variant_title: null, stock_status: "in_stock", feed_image_url: null,
        manual_image_url, used: manual_image_url ? "manual" : "none",
      } satisfies SkuImageRow)), total: imageRows.size,
    }));
    vi.mocked(service.products.list).mockResolvedValue({ rows: [{
      product_id: "PARENT", row_kind: "parent", skus: ["CHILD-A", "CHILD-B"],
    } as ProductView], total: 1 });
    methods.edm.setManualImage.mockImplementation(async (_id, sku, url) => {
      imageRows.set(sku, url);
      return { sku, manual_image_url: url };
    });
    const t = collect(service);
    const argv = ["edm", "set-image", "kingsyard", "--sku", "PARENT", "--url", "https://cdn.example.test/new.jpg", "--json"];
    expect(await main(argv, t.io)).toBe(EXIT.OK);
    const first = parseEnvelope<{ written_skus: string[]; previous: { sku: string; manual_image_url: string | null }[];
      replaced: { sku: string }[]; unchanged_skus: string[] }>(t.stdout.at(-1)!);
    expect(first.data?.written_skus).toEqual(["CHILD-A", "CHILD-B"]);
    expect(first.data?.previous).toEqual([
      { sku: "CHILD-A", manual_image_url: "https://cdn.example.test/old.jpg" },
      { sku: "CHILD-B", manual_image_url: null },
    ]);
    expect(first.data?.replaced.map((row) => row.sku)).toEqual(["CHILD-A"]);
    expect(methods.edm.setManualImage.mock.calls.map((call) => call[1])).toEqual(["CHILD-A", "CHILD-B"]);
    expect(await main(["edm", "set-image", "kingsyard", "--sku", "CHILD-B", "--url", "https://cdn.example.test/new.jpg", "--json"], t.io)).toBe(EXIT.OK);
    const repeated = parseEnvelope<{ written_skus: string[]; unchanged_skus: string[] }>(t.stdout.at(-1)!);
    expect(repeated.data).toMatchObject({ written_skus: [], unchanged_skus: ["CHILD-A", "CHILD-B"] });
    expect(methods.edm.setManualImage).toHaveBeenCalledTimes(2);
  });

  it("limits --only-child to one real SKU and rejects missing or unsafe image targets", async () => {
    const { service, methods } = mockService();
    vi.mocked(service.edm.listImages).mockResolvedValue({ rows: [{
      sku: "CHILD-A", title: "A", variant_title: null, stock_status: "in_stock",
      feed_image_url: null, manual_image_url: null, used: "none",
    }], total: 1 });
    const t = collect(service);
    expect(await main(["edm", "set-image", "kingsyard", "--sku", "CHILD-A", "--url", "https://cdn.example.test/a.jpg", "--only-child", "--json"], t.io)).toBe(EXIT.OK);
    expect(methods.edm.setManualImage).toHaveBeenCalledWith("kingsyard", "CHILD-A", "https://cdn.example.test/a.jpg");
    expect(methods.products.list).toHaveBeenCalledWith("kingsyard", { page: 1, pageSize: 0, filters: { parent_only: true } });
    vi.mocked(service.products.list).mockResolvedValue({ rows: [{
      product_id: "PARENT", row_kind: "parent", skus: ["PARENT", "CHILD-A"],
    } as ProductView], total: 1 });
    expect(await main(["edm", "set-image", "kingsyard", "--sku", "PARENT", "--url", "https://cdn.example.test/a.jpg", "--only-child", "--json"], t.io)).toBe(EXIT.BAD_ARGS);
    for (const url of ["file:///tmp/a.jpg", "https://user:secret@cdn.example.test/a.jpg", "https://cdn.example.test/a.jpg?X-Amz-Signature=test"]) {
      expect(await main(["edm", "set-image", "kingsyard", "--sku", "CHILD-A", "--url", url, "--json"], t.io)).toBe(EXIT.BAD_ARGS);
      expect(parseEnvelope(t.stdout.at(-1)!).error?.code).toBe("BAD_ARGS");
    }
    expect(await main(["edm", "set-image", "kingsyard", "--sku", "UNKNOWN", "--url", "https://cdn.example.test/a.jpg", "--only-child", "--json"], t.io)).toBe(EXIT.BAD_ARGS);
    expect(methods.edm.setManualImage).toHaveBeenCalledTimes(1);
    vi.mocked(service.edm.listImages).mockRejectedValueOnce(new Error("项目不存在"));
    expect(await main(["edm", "set-image", "missing-project", "--sku", "CHILD-A", "--url", "https://cdn.example.test/a.jpg", "--json"], t.io)).toBe(EXIT.SOURCE_FAILED);
    expect(parseEnvelope(t.stdout.at(-1)!).error?.message).toContain("项目不存在");
  });
  it("keeps cloud-storage rejection structured for run and direct project writes", async () => {
    const cloudRoot = path.join(tempRoot, "synthetic-cloud-sync");
    const cloudProject = path.join(cloudRoot, "legacy-project");
    await mkdir(cloudRoot, { recursive: true });
    await cp(projectFixture, cloudProject, { recursive: true });
    vi.stubEnv("OneDrive", cloudRoot);
    const runsPath = path.join(cloudProject, PATHS.runs);
    const runsBefore = await readFile(runsPath);
    const lockPath = path.join(cloudProject, PATHS.lock);

    const run = collect();
    expect(await main(["run", cloudProject, "daily", "--json"], run.io)).toBe(EXIT.VALIDATION_FAILED);
    expect(parseEnvelope(run.stdout[0]!).error?.code).toBe("PROJECT_CLOUD_SYNC_UNSUPPORTED");
    expect(await readFile(runsPath)).toEqual(runsBefore);
    await expect(readFile(lockPath)).rejects.toMatchObject({ code: "ENOENT" });

    const sync = collect();
    expect(await main(["skills", "sync", cloudProject, "--json"], sync.io)).toBe(EXIT.VALIDATION_FAILED);
    expect(parseEnvelope(sync.stdout[0]!).error?.code).toBe("PROJECT_CLOUD_SYNC_UNSUPPORTED");
    expect(await readFile(runsPath)).toEqual(runsBefore);
    await expect(readFile(lockPath)).rejects.toMatchObject({ code: "ENOENT" });
  }, 30_000);

  it("prints help and wraps argument errors as --json output", async () => {
    const help = collect();
    expect(await main([], help.io)).toBe(EXIT.OK);
    expect(help.stdout[0]).toContain("siteindex");
    expect(help.stdout[0]).not.toContain("folders");

    const invalid = collect();
    expect(await main(["init", "project", "--json"], invalid.io)).toBe(EXIT.BAD_ARGS);
    expect(parseEnvelope(invalid.stdout[0]!).error?.code).toBe("BAD_ARGS");
  });

  it("exports the EDM SKU index only to an explicit no-clobber path", async () => {
    const { service, methods } = mockService();
    const outputPath = path.join(tempRoot, "sku-index.md");
    const t = collect(service);

    expect(await main(["edm", "export-index", "kingsyard", "--output", outputPath, "--json"], t.io)).toBe(EXIT.OK);
    expect(methods.edm.renderIndex).toHaveBeenCalledWith("kingsyard");
    expect(await readFile(outputPath, "utf8")).toBe("# Synthetic EDM\n");

    expect(await main(["edm", "export-index", "kingsyard", "--output", outputPath, "--json"], t.io)).toBe(EXIT.OK);
    expect(parseEnvelope<{ status: string }>(t.stdout.at(-1)!).data).toMatchObject({ status: "unchanged" });

    const protectedPath = path.join(tempRoot, "keep.md");
    await writeFile(protectedPath, "user content\n", "utf8");
    const conflict = collect(service);
    expect(await main(["edm", "export-index", "kingsyard", "--output", protectedPath, "--json"], conflict.io))
      .toBe(EXIT.VALIDATION_FAILED);
    expect(parseEnvelope(conflict.stdout[0]!).error?.code).toBe("EDM_INDEX_CONFLICT");
    expect(await readFile(protectedPath, "utf8")).toBe("user content\n");

    const missingOutput = collect(service);
    expect(await main(["edm", "export-index", "kingsyard", "--json"], missingOutput.io)).toBe(EXIT.BAD_ARGS);
  }, 15_000);

  it("routes detect, init, feed inspect and run options to core", async () => {
    const { service, methods } = mockService();
    const t = collect(service);
    expect(await main(["detect", "https://example.test", "--json"], t.io)).toBe(EXIT.OK);
    expect(methods.projects.detect).toHaveBeenCalledWith("https://example.test");

    expect(await main(["init", "new-shop", "--url", "https://example.test", "--feed", "https://example.test/feed.xml", "--name", "Example", "--json"], t.io)).toBe(EXIT.OK);
    const input = methods.projects.create.mock.calls[0]?.[0] as CreateProjectInput;
    expect(input.folder_name).toBe("new-shop");
    expect(input.workspace_folders).toEqual([]);
    expect(await main(["init", "auto-shop", "--url", "https://example.test", "--auto-collect",
      "--category-rule", "/shop/{slug}", "--json"], t.io)).toBe(EXIT.OK);
    expect(methods.projects.create).toHaveBeenLastCalledWith(expect.objectContaining({
      feed_urls: [], auto_collect_products: true, categories: { mode: "url_rule", url_pattern: "/shop/{slug}" },
    }));
    expect(methods.runJob).toHaveBeenCalledWith(expect.objectContaining({ job: "init", trigger: "cli",
      projectPath: path.join(tempRoot, "auto-shop") }), expect.any(Function));
    const alternateRoot = path.join(tempRoot, "projects");
    const alternate = collect(service, { settings: { projects_root: alternateRoot, cache_dir: path.join(tempRoot, "cache") } });
    expect(await main(["init", "another-shop", "--url", "https://example.test", "--auto-collect"], alternate.io)).toBe(EXIT.OK);
    expect(methods.runJob).toHaveBeenLastCalledWith(expect.objectContaining({
      projectPath: path.join(alternateRoot, "another-shop"), job: "init",
    }), expect.any(Function));
    const missing = collect(service);
    expect(await main(["init", "no-feed", "--url", "https://example.test", "--json"], missing.io)).toBe(EXIT.BAD_ARGS);
    expect(parseEnvelope(missing.stdout[0]!).error?.message).toContain("--feed 或 --auto-collect");
    expect(await main(["init", "new-shop", "--url", "https://example.test", "--feed", "https://example.test/feed.xml", "--folders", "seo", "--json"], t.io)).toBe(EXIT.BAD_ARGS);

    expect(await main(["feed", "inspect", "kingsyard", "--json"], t.io)).toBe(EXIT.OK);
    expect(methods.projects.inspectFeed).toHaveBeenCalledWith([fixtureConfig.crawl.feed_url], { sku_field: "id", category_depth: 2 });

    expect(await main(["run", "kingsyard", "weekly", "--date", "2026-10-25", "--force", "--only", "links", "--json"], t.io)).toBe(EXIT.OK);
    expect(methods.runJob).toHaveBeenLastCalledWith(expect.objectContaining({ job: "weekly", trigger: "cli", date: "2026-10-25", force: true, only: "links" }), expect.any(Function));
  });

  it("runs a real feedless init through daily with synthetic Woo pages", async () => {
    const base = "https://shop.example.test";
    vi.stubGlobal("fetch", vi.fn(async (request: string | URL | Request) => {
      const url = new URL(typeof request === "string" ? request : request instanceof URL ? request.href : request.url);
      if (url.pathname.startsWith("/wp-json/")) return new Response("unavailable", { status: 404 });
      if (url.pathname === "/") return new Response('<html><body class="woocommerce">Sample shop</body></html>');
      if (url.pathname === "/robots.txt") return new Response(`Sitemap: ${base}/sitemap_index.xml`);
      if (url.pathname === "/sitemap_index.xml")
        return new Response(`<sitemapindex><sitemap><loc>${base}/product-sitemap.xml</loc></sitemap>
          <sitemap><loc>${base}/post-sitemap.xml</loc></sitemap></sitemapindex>`);
      if (url.pathname === "/product-sitemap.xml")
        return new Response(`<urlset><url><loc>${base}/product/demo-item/</loc></url></urlset>`);
      if (url.pathname === "/post-sitemap.xml")
        return new Response(`<urlset><url><loc>${base}/journal/demo-post/</loc></url></urlset>`);
      if (url.pathname === "/product/demo-item/") return new Response(`<html><head><title>Demo item</title>
        <script type="application/ld+json">{"@type":"Product","sku":"DEMO-CLI-01","name":"Demo item",
        "offers":{"price":"12.50","priceCurrency":"USD","availability":"InStock"}}</script></head>
        <body class="woocommerce"><h1>Demo item</h1><a href="/journal/demo-post/">Article</a></body></html>`);
      if (url.pathname === "/journal/demo-post/") return new Response(`<html><title>Demo post</title>
        <script type="application/ld+json">{"@type":"BlogPosting","headline":"Demo post"}</script>
        <body class="single-post"><article><h1>Demo post</h1><a href="/product/demo-item/">Product</a></article></body></html>`);
      return new Response("missing", { status: 404 });
    }));
    const t = collect();
    const result = await main(["init", "feedless", "--url", base, "--auto-collect", "--json"], t.io);
    expect(result, t.stdout.at(-1)).toBe(EXIT.OK);
    const config = JSON.parse(await readFile(path.join(tempRoot, "feedless", PATHS.site), "utf8")) as SiteConfig;
    expect(config.crawl.feed_url).toEqual([]);
    expect(config.crawl.auto_collect_products).toBe(true);
    const skus = await readFile(path.join(tempRoot, "feedless", PATHS.skus), "utf8");
    expect(skus).toContain("DEMO-CLI-01");
  }, 60_000);

  it("passes a caller-selected browser path to design and index-check jobs", async () => {
    await copyFixtureProject();
    const seoPagesPath = path.join(projectPath, PATHS.seoPages);
    await mkdir(path.dirname(seoPagesPath), { recursive: true });
    await writeFile(seoPagesPath, JSON.stringify({ url: "https://example.test/page" }) + "\n");
    const t = collect();
    for (const job of ["design", "index-check"]) {
      const exit = await main(["run", projectPath, job, "--browser", path.join(tempRoot, "missing-browser"), "--json"], t.io);
      expect(exit).toBe(EXIT.BROWSER_UNAVAILABLE);
      expect(parseEnvelope(t.stdout.at(-1)!).error?.message).toContain("无法启动调用方提供的浏览器");
    }
  }, 30_000);

  it("supports validate repair, views and all query targets", async () => {
    const { service, methods } = mockService();
    const t = collect(service);
    const repairedReport: ValidationReport = {
      checked_at: "2026-10-26T00:00:00Z",
      trigger: "manual",
      summary: { total: 1, ok: 1, error: 0, missing: 0, conflict_copy: 0 },
      files: [],
    };
    expect(await main(["validate", "kingsyard", "--repair", "--file", "index/seo/links.jsonl", "--json"], t.io)).toBe(EXIT.OK);
    expect(methods.files.repair).not.toHaveBeenCalled();
    expect(methods.files.validate).toHaveBeenCalledWith("kingsyard", "index/seo/links.jsonl");

    const failedReport: ValidationReport = {
      ...repairedReport,
      summary: { total: 1, ok: 0, error: 1, missing: 0, conflict_copy: 0 },
      files: [{ path: "index/seo/links.jsonl", kind: "sync", status: "error", repair: "autofix" }],
    };
    methods.files.validate.mockResolvedValueOnce(failedReport).mockResolvedValueOnce(repairedReport);
    expect(await main(["validate", "kingsyard", "--repair", "--json"], t.io)).toBe(EXIT.OK);
    expect(methods.files.repair).toHaveBeenCalledWith("kingsyard", "index/seo/links.jsonl", "autofix");

    expect(await main(["views", "kingsyard", "--json"], t.io)).toBe(EXIT.OK);
    expect(methods.runJob).toHaveBeenLastCalledWith(expect.objectContaining({ job: "views", trigger: "cli" }), expect.any(Function));

    const targets = ["products", "sku-stock", "seo-pages", "seo-issues", "blog", "keywords", "sku-media"];
    for (const target of targets) {
      expect(await main(["query", "kingsyard", target, "--page", "2", "--size", "20", "--json"], t.io)).toBe(EXIT.OK);
    }
    expect(methods.products.list).toHaveBeenCalledWith("kingsyard", expect.objectContaining({ page: 2, pageSize: 20 }));
  });

  it("routes the three SEO scenario query targets and passes exact URLs", async () => {
    const { service, methods } = mockService();
    const t = collect(service);
    const pageUrl = "https://shop.example.test/synthetic-page";

    expect(await main(["query", "kingsyard", "seo-page-brief", pageUrl, "--json"], t.io)).toBe(EXIT.OK);
    expect(await main(["query", "kingsyard", "seo-issue-candidates", "--url", pageUrl, "--json"], t.io)).toBe(EXIT.OK);
    expect(await main(["query", "kingsyard", "seo-issue-candidates", "--json"], t.io)).toBe(EXIT.OK);
    expect(await main(["query", "kingsyard", "seo-internal-link-context", "--url", pageUrl, "--json"], t.io)).toBe(EXIT.OK);

    expect(methods.seo.pageBrief).toHaveBeenCalledWith("kingsyard", pageUrl);
    expect(methods.seo.issueCandidates).toHaveBeenNthCalledWith(1, "kingsyard", pageUrl);
    expect(methods.seo.issueCandidates).toHaveBeenNthCalledWith(2, "kingsyard", undefined);
    expect(methods.seo.internalLinkContext).toHaveBeenCalledWith("kingsyard", pageUrl);
    expect(t.stdout).toHaveLength(4);
    expect(t.stdout.every((line) => parseEnvelope(line).ok)).toBe(true);
  });

  it("routes EDM scenario query options and repeated SKU selections to read-only Core methods", async () => {
    const { service, methods } = mockService();
    const t = collect(service);

    expect(await main([
      "query", "kingsyard", "edm-candidates", "--category", "Accessories", "--tag", "summer",
      "--stock", "any", "--parent-only", "--include-excluded", "--limit", "12", "--json",
    ], t.io)).toBe(EXIT.OK);
    expect(methods.edm.candidates).toHaveBeenCalledWith("kingsyard", {
      category: "Accessories", tag: "summer", stock: "any", parent_only: true, include_excluded: true, limit: 12,
    });

    expect(await main([
      "query", "kingsyard", "edm-media-gaps", "--sku", "DEMO-A", "--sku", "DEMO-B", "--stock", "any", "--json",
    ], t.io)).toBe(EXIT.OK);
    expect(methods.edm.mediaGaps).toHaveBeenCalledWith("kingsyard", { skus: ["DEMO-A", "DEMO-B"], stock: "any" });

    expect(await main([
      "query", "kingsyard", "edm-campaign-safety", "--date", "2026-11-30", "--sku", "DEMO-A", "--sku", "DEMO-A", "--json",
    ], t.io)).toBe(EXIT.OK);
    expect(methods.edm.campaignSafety).toHaveBeenCalledWith("kingsyard", {
      campaign_date: "2026-11-30", skus: ["DEMO-A", "DEMO-A"],
    });
  });

  it("rejects invalid EDM scenario options before calling Core", async () => {
    const { service, methods } = mockService();
    const t = collect(service);

    expect(await main(["query", "kingsyard", "edm-candidates", "--stock", "preorder", "--json"], t.io)).toBe(EXIT.BAD_ARGS);
    expect(await main(["query", "kingsyard", "edm-campaign-safety", "--sku", "DEMO-A", "--json"], t.io)).toBe(EXIT.BAD_ARGS);
    expect(methods.edm.candidates).not.toHaveBeenCalled();
    expect(methods.edm.campaignSafety).not.toHaveBeenCalled();
  });

  it("requires URLs for page-specific SEO queries and reports an unavailable optional Core method", async () => {
    const { service, methods } = mockService();
    const t = collect(service);
    expect(await main(["query", "kingsyard", "seo-page-brief", "--json"], t.io)).toBe(EXIT.BAD_ARGS);
    expect(methods.seo.pageBrief).not.toHaveBeenCalled();

    Reflect.deleteProperty(methods.seo, "pageBrief");
    expect(await main(["query", "kingsyard", "seo-page-brief", "https://shop.example.test/synthetic-page", "--json"], t.io)).toBe(EXIT.SOURCE_FAILED);
    expect(parseEnvelope(t.stdout.at(-1)!).error?.code).toBe("CORE_METHOD_UNAVAILABLE");
  });

  it("routes product scenario queries with positional and --sku arguments", async () => {
    const { service, methods } = mockService();
    const t = collect(service);

    expect(await main(["query", "kingsyard", "product-sku-brief", "DEMO-001", "--json"], t.io)).toBe(EXIT.OK);
    expect(await main(["query", "kingsyard", "product-group-family", "--sku", "DEMO-002", "--json"], t.io)).toBe(EXIT.OK);
    expect(await main(["query", "kingsyard", "product-changes", "--json"], t.io)).toBe(EXIT.OK);
    expect(await main(["query", "kingsyard", "product-changes", "DEMO-003", "--json"], t.io)).toBe(EXIT.OK);
    expect(await main(["query", "kingsyard", "product-changes", "--sku", "DEMO-004", "--json"], t.io)).toBe(EXIT.OK);

    expect(methods.products.skuBrief).toHaveBeenCalledWith("kingsyard", "DEMO-001");
    expect(methods.products.groupFamily).toHaveBeenCalledWith("kingsyard", "DEMO-002");
    expect(methods.products.changes).toHaveBeenNthCalledWith(1, "kingsyard");
    expect(methods.products.changes).toHaveBeenNthCalledWith(2, "kingsyard", "DEMO-003");
    expect(methods.products.changes).toHaveBeenNthCalledWith(3, "kingsyard", "DEMO-004");
    expect(parseEnvelope<ScenarioQueryResult<ProductGroupFamily>>(t.stdout[1]!).data?.data?.members).toEqual([
      { sku: "DEMO-002", role: "single", stock: null },
    ]);
    expect(t.stdout).toHaveLength(5);
    expect(t.stdout.every((line) => parseEnvelope(line).ok)).toBe(true);
  });

  it("requires SKU for product-specific queries and reports unavailable optional methods", async () => {
    const { service, methods } = mockService();
    const t = collect(service);
    expect(await main(["query", "kingsyard", "product-sku-brief", "--json"], t.io)).toBe(EXIT.BAD_ARGS);
    expect(await main(["query", "kingsyard", "product-group-family", "--json"], t.io)).toBe(EXIT.BAD_ARGS);
    expect(methods.products.skuBrief).not.toHaveBeenCalled();

    Reflect.deleteProperty(methods.products, "groupFamily");
    expect(await main(["query", "kingsyard", "product-group-family", "DEMO-005", "--json"], t.io)).toBe(EXIT.SOURCE_FAILED);
    expect(parseEnvelope(t.stdout.at(-1)!).error?.code).toBe("CORE_METHOD_UNAVAILABLE");
  });

  it("upserts JSONL and CSV rows and deletes ledger keys from the fixture project", async () => {
    await copyFixtureProject();
    const t = collect(mockService().service);
    const row = { keyword: " New Keyword ", target_url: null, role: "secondary", intent: "commercial", cluster: "feeders", status: "planned", updated_at: "2026-10-26" };
    expect(await main(["ledger", "upsert", projectPath, "keywords", "--rows", "-", "--json"], { ...t.io, stdin: async () => JSON.stringify(row) + "\n" })).toBe(EXIT.OK);
    const keywords = await readFile(path.join(projectPath, PATHS.keywords), "utf8");
    expect(keywords).toContain('"keyword":"new keyword"');
    expect(await main(["ledger", "delete", projectPath, "keywords", "new keyword", "--json"], t.io)).toBe(EXIT.OK);
    expect((await readFile(path.join(projectPath, PATHS.keywords), "utf8")).toLowerCase()).not.toContain("new keyword");

    const mediaPath = path.join(projectPath, PATHS.skuMedia);
    await writeCsv(mediaPath, [{ sku: "TEST-CLI", image_role: "main", image_url: "https://example.test/image.jpg",
      alt_text: "Initial", source: "cdn", width: 640, height: 480, updated_at: "2026-10-26",
      media_id: "synthetic-media-42", source_hash: "synthetic-hash-42" }], CSV_HEADERS.skuMediaV2, ["sku", "image_role"]);
    const csvInput = "sku,image_role,image_url,alt_text,source,width,height,updated_at,image_source_preference\n"
      + "TEST-CLI,main,https://example.test/image.jpg,Updated,cdn,640,480,2026-10-27,manual\n";
    expect(await main(["ledger", "upsert", projectPath, "sku_media", "--rows", "-", "--json"], { ...t.io, stdin: async () => csvInput })).toBe(EXIT.OK);
    let mediaText = await readFile(mediaPath, "utf8");
    expect(mediaText.split("\n", 1)[0]).toBe(CSV_HEADERS.skuMediaV3.join(","));
    expect((await readCsv(mediaPath))[0]).toMatchObject({
      image_source_preference: "manual", media_id: "synthetic-media-42", source_hash: "synthetic-hash-42",
    });
    const partialUpdate = "sku,image_role,image_url,updated_at\nTEST-CLI,main,https://example.test/updated.jpg,2026-10-28\n";
    expect(await main(["ledger", "upsert", projectPath, "sku_media", "--rows", "-", "--json"], {
      ...t.io, stdin: async () => partialUpdate,
    })).toBe(EXIT.OK);
    mediaText = await readFile(mediaPath, "utf8");
    expect(mediaText).toContain("https://example.test/updated.jpg");
    expect((await readCsv(mediaPath))[0]).toMatchObject({
      image_source_preference: "manual", media_id: "synthetic-media-42", source_hash: "synthetic-hash-42",
    });
    expect(await main(["ledger", "delete", projectPath, "sku_media", "TEST-CLI", "main", "--json"], t.io)).toBe(EXIT.OK);
  }, 30_000);

  it("renders EDM golden files and includes out-of-stock products only when allowed", async () => {
    await copyFixtureProject();
    // A4 requires fresh per-SKU evidence; leave the historical golden fixtures unchanged.
    const inventoryPath = path.join(projectPath, PATHS.inventoryLatest);
    const checkedAt = new Date().toISOString();
    const inventory = (await readFile(inventoryPath, "utf8")).trim().split("\n")
      .map((line) => ({ ...JSON.parse(line) as InventoryLatest, checked_at: checkedAt }));
    await writeFile(inventoryPath, inventory.map((row) => JSON.stringify(row)).join("\n") + "\n");

    // The frozen six-column media ledger predates the supported headers; normalize only this copy.
    const mediaPath = path.join(projectPath, PATHS.skuMedia);
    await writeCsv(mediaPath, await readCsv(mediaPath), CSV_HEADERS.skuMediaV2, ["sku", "image_role"]);

    // A2 changes only these valid manual images and their sources in the legacy golden output.
    let goldenEmail = await readFile(expectedEmail, "utf8");
    const goldenProducts = JSON.parse(await readFile(expectedProducts, "utf8")) as Pick<ProductView, "handle" | "image_url" | "image_source">[];
    for (const [handle, imageUrl] of [
      ["feeder-0", "https://mcusercontent.com/abc123/images/kybf000.jpg"],
      ["feeder-2", "https://mcusercontent.com/abc123/images/kybf002.jpg"],
    ] as const) {
      const product = goldenProducts.find((row) => row.handle === handle)!;
      goldenEmail = goldenEmail.replace(product.image_url!, imageUrl);
      product.image_url = imageUrl;
      product.image_source = "manual";
    }
    const t = collect(mockService().service);
    const args = ["edm", "render", projectPath, "edm/2026-10-20-halloween", "--json"];
    expect(await main(args, t.io)).toBe(EXIT.OK);
    const defaultIncluded = parseEnvelope<{ included: number }>(t.stdout[0]!).data?.included ?? 0;
    expect(defaultIncluded).toBe(3);
    expect(await readFile(path.join(projectPath, "edm", "2026-10-20-halloween", "email.html"), "utf8"))
      .toBe(goldenEmail);
    expect(await readFile(path.join(projectPath, "edm", "2026-10-20-halloween", "products.json"), "utf8"))
      .toBe(JSON.stringify(goldenProducts, null, 2) + "\n");

    expect(await main(["edm", "render", projectPath, "edm/2026-10-20-halloween", "--allow-oos", "--json"], t.io)).toBe(EXIT.OK);
    const output = parseEnvelope<{ included: number }>(t.stdout.at(-1)!);
    expect(output.data?.included).toBeGreaterThan(defaultIncluded);
  }, 30_000);

  it("supports categories, schedule and runner operations while leaving legacy folders alone", async () => {
    const { service, methods } = mockService();
    await mkdir(path.join(projectPath, PATHS.index), { recursive: true });
    const config: SiteConfig = {
      ...fixtureConfig,
      schedule: testSchedule,
      workspace_folders: [{ name: "cli-campaigns", default: false }],
    };
    await writeFile(path.join(projectPath, PATHS.site), JSON.stringify(config, null, 2) + "\n", "utf8");
    await mkdir(path.join(projectPath, "cli-campaigns"));
    await writeFile(path.join(projectPath, "cli-campaigns", PATHS.aboutFile), "用户说明\n");
    const t = collect(service);
    expect(await main(["categories", "preview", projectPath, "--json"], t.io)).toBe(EXIT.OK);
    expect(await main(["categories", "apply", projectPath, "--json"], t.io)).toBe(EXIT.OK);
    expect(methods.categories.preview).toHaveBeenCalled();
    expect(methods.categories.save).toHaveBeenCalled();

    expect(await main(["folders", "delete", projectPath, "cli-campaigns", "--json"], t.io)).toBe(EXIT.BAD_ARGS);
    expect(await readFile(path.join(projectPath, "cli-campaigns", PATHS.aboutFile), "utf8")).toBe("用户说明\n");
    expect(methods.folders.list).not.toHaveBeenCalled();
    expect(methods.folders.create).not.toHaveBeenCalled();
    expect(methods.folders.describe).not.toHaveBeenCalled();

    expect(await main(["schedule", "install", projectPath, "--json"], t.io)).toBe(EXIT.OK);
    expect(await main(["schedule", "remove", projectPath, "--json"], t.io)).toBe(EXIT.OK);
    expect(await main(["schedule", "list", projectPath, "--json"], t.io)).toBe(EXIT.OK);
    const savedSchedule = methods.schedule.save.mock.calls.at(-1)?.[1];
    expect(savedSchedule?.daily.enabled).toBe(false);
    expect(methods.schedule.get).toHaveBeenCalled();

    expect(await main(["runner", "claim", projectPath, "--json"], t.io)).toBe(EXIT.OK);
    expect(JSON.parse(await readFile(path.join(projectPath, PATHS.runner), "utf8")).device_id).toBe("cli-test");
    expect(await main(["runner", "show", projectPath, "--json"], t.io)).toBe(EXIT.OK);
    expect(methods.runner.get).toHaveBeenCalled();
  }, 30000);

  it("lists, syncs and installs packaged skills", async () => {
    await copyFixtureProject();
    const targetDir = path.join(tempRoot, "codex-skills");
    await mkdir(targetDir, { recursive: true });
    const t = collect(mockService().service, {
      skillsDir: skillsFixture,
      settings: {
        projects_root: tempRoot,
        cache_dir: path.join(tempRoot, "cache"),
        skill_platforms: [{ id: "test-codex", name: "Test Codex", dir: targetDir, detected: true }],
      },
    });
    expect(await main(["skills", "list", "--json"], t.io)).toBe(EXIT.OK);
    const list = parseEnvelope<SkillInfo[]>(t.stdout.at(-1)!).data ?? [];
    expect(list.length).toBeGreaterThan(0);
    expect(await main(["skills", "sync", projectPath, "--json"], t.io)).toBe(EXIT.OK);
    expect(await readFile(path.join(projectPath, PATHS.skillsManifest), "utf8")).toContain('"skills"');

    const workspaceProject = path.join(tempRoot, "workspace-project");
    await mkdir(path.join(workspaceProject, "_site-index"), { recursive: true });
    await writeFile(path.join(workspaceProject, "_site-index", "site.json"), "{}\n", "utf8");
    expect(await main(["skills", "sync", workspaceProject, "--json"], t.io)).toBe(EXIT.OK);
    expect(await readFile(path.join(workspaceProject, "_site-index/skills/manifest.json"), "utf8")).toContain('"skills"');
    await expect(access(path.join(workspaceProject, "_agent"))).rejects.toMatchObject({ code: "ENOENT" });

    expect(await main(["skills", "install", list[0]!.name, "--platform", "test-codex", "--json"], t.io)).toBe(EXIT.OK);
    expect(await readFile(path.join(targetDir, list[0]!.name, "SKILL.md"), "utf8")).toContain("name:");
  }, 30000);
});
