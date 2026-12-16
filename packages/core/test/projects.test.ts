import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { INIT_STEPS, PATHS, pathsFor, type CreateProjectInput, type DetectResult, type JobProgress, type SiteConfig } from "@siteindex/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCoreService, type CoreServiceContext } from "../src/service";
import { createProjectFiles } from "../src/projects/create";
import { readJsonl } from "../src/io/jsonl";
import { validateProjectFiles } from "../src/validate";

const FEED_PATH = path.resolve(process.cwd(), "fixtures/feeds/day1.xml");
const TEMP_DIRS: string[] = [];

function mockWebsite(initPages = false): void {
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.pathname === "/") {
      return new Response(`<!doctype html><html lang="en-CA"><head>
        <meta property="og:price:currency" content="CAD">
        <link rel="alternate" type="application/rss+xml" href="/products.xml">
        <script src="https://cdn.shopify.com/store.js"></script>
      </head></html>`, { status: 200, headers: { "content-type": "text/html" } });
    }
    if (url.pathname === "/robots.txt") {
      return new Response("User-agent: *\nDisallow: /private\nSitemap: https://example.com/sitemap.xml\n", { status: 200 });
    }
    if (url.pathname === "/sitemap.xml") {
      return new Response(`<sitemapindex><sitemap><loc>https://example.com/child.xml</loc></sitemap></sitemapindex>`, { status: 200 });
    }
    if (url.pathname === "/child.xml") {
      const paths = initPages ? ["/", "/products/feeder", "/blog/story", "/category/feeders"] : ["/a", "/b"];
      return new Response(`<urlset>${paths.map((item) => `<url><loc>https://example.com${item}</loc></url>`).join("")}</urlset>`, { status: 200 });
    }
    if (url.pathname === "/feed.html") return new Response("<!doctype html><html>login</html>", { status: 200, headers: { "content-type": "text/html" } });
    if (initPages && ["/products/feeder", "/blog/story", "/category/feeders"].includes(url.pathname)) {
      const tag = url.pathname === "/blog/story" ? "article" : "section";
      const links = '<a href="/products/feeder">Feeder</a><a href="/blog/story">Story</a>';
      return new Response(`<html><head><title>Test ${url.pathname}</title><meta name="description" content="A test page description."></head><body><main><${tag}><h1>Test page</h1><p>Useful content for this page.</p>${links}</${tag}></main></body></html>`, { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response("not found", { status: 404 });
  }));
}

function makeService(listRegisteredProjects?: CoreServiceContext["listRegisteredProjects"]) {
  return createCoreService({
    resolveProject: () => "",
    deviceId: "test-device",
    deviceName: "Test Device",
    cacheDir: path.join(os.tmpdir(), "siteindex-test-cache"),
    ...(listRegisteredProjects ? { listRegisteredProjects } : {}),
  });
}

function createInput(projectsRoot: string): CreateProjectInput {
  return {
    url: "https://example.com",
    feed_urls: [FEED_PATH],
    sku_field: "id",
    category_depth: 2,
    missing_as: "out_of_stock",
    brand: { name: "Example Shop", tagline: "Useful goods", audience: "Shoppers" },
    markets: ["CA"],
    projects_root: projectsRoot,
    folder_name: "example-shop",
    workspace_folders: ["seo", "产品", "custom"],
  };
}

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(TEMP_DIRS.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("project service", () => {
  it.skipIf(process.platform !== "win32")("creates exactly projects_root\\folder_name on Windows", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-win-project-root-"));
    TEMP_DIRS.push(root);
    const detected: DetectResult = {
      input: "https://example.com",
      final_url: "https://example.com/",
      redirect_status: null,
      robots: { found: true, disallow_count: 0, sitemaps: ["https://example.com/sitemap.xml"] },
      sitemaps: [],
      total_urls: 0,
      platform: "other",
      platform_evidence: "test",
      frontend: null,
      locale: null,
      currency: null,
      feed_candidates: [],
    };

    const created = await createProjectFiles({ ...createInput(root), folder_name: "kingsyard" }, detected);

    expect(created.path).toBe(path.resolve(root, "kingsyard"));
    expect(await readdir(root)).toEqual(["kingsyard"]);
    expect(await readdir(created.path)).toContain(PATHS.index.split(path.sep)[0] ?? "index");
    expect(await readdir(created.path)).not.toContain("siteindex");
  }, 15_000);

  it("detects platform, locale, currency, robots and nested sitemaps", async () => {
    mockWebsite();
    const result = await makeService().projects.detect("example.com");

    expect(result).toMatchObject({
      final_url: "https://example.com/",
      platform: "shopify",
      locale: "en-CA",
      currency: "CAD",
      robots: { found: true, disallow_count: 1 },
      total_urls: 2,
      feed_candidates: ["https://example.com/products.xml"],
    });
    expect(result.sitemaps).toEqual([
      { url: "https://example.com/sitemap.xml", type: "index", url_count: 1, role: "index" },
      { url: "https://example.com/child.xml", type: "urlset", url_count: 2, role: "other" },
    ]);
  });

  it("inspects feed coverage, skipped rows, stock and category counts", async () => {
    const result = await makeService().projects.inspectFeed([FEED_PATH], { sku_field: "id", category_depth: 2 });

    expect(result.items).toBeGreaterThan(0);
    expect(result.usable_skus).toBeGreaterThan(0);
    expect(result.products).toBeGreaterThan(0);
    expect(result.skipped.duplicate + result.skipped.missing_price_or_link + result.skipped.no_id).toBeGreaterThan(0);
    expect(Object.keys(result.stock).sort()).toEqual(["in_stock", "out_of_stock", "preorder", "unknown"]);
    expect(result.field_coverage.find((field) => field.field === "price")?.pct).toBeGreaterThan(0);
    expect(result.samples.length).toBeGreaterThan(0);
  });

  it("rejects a registered domain after normalizing scheme, www, case and path", async () => {
    mockWebsite();
    const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-duplicate-domain-"));
    TEMP_DIRS.push(root);
    const registeredPath = path.join(root, "registered-outside-root");
    const registeredSitePath = path.join(registeredPath, PATHS.site);
    await mkdir(path.dirname(registeredSitePath), { recursive: true });
    const registeredSite = '{"domain":"HTTPS://WWW.Example.com/catalog/"}\n';
    await writeFile(registeredSitePath, registeredSite, "utf8");
    const projectsRoot = path.join(root, "new-projects");
    const api = makeService(async () => [{ id: "existing-store", path: registeredPath }]);

    await expect(api.projects.create({
      ...createInput(projectsRoot),
      url: "http://example.COM/",
      folder_name: "second-store",
    })).rejects.toMatchObject({
      code: "FOLDER_EXISTS",
      message: "这个网站已经登记在项目“existing-store”中，不能重复创建。请打开现有项目。",
    });

    expect(await readFile(registeredSitePath, "utf8")).toBe(registeredSite);
    await expect(readdir(projectsRoot)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("allows a distinct subdomain while checking registered extra projects", async () => {
    mockWebsite();
    const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-distinct-subdomain-"));
    TEMP_DIRS.push(root);
    const registeredPath = path.join(root, "registered-outside-root");
    const registeredSitePath = path.join(registeredPath, PATHS.site);
    await mkdir(path.dirname(registeredSitePath), { recursive: true });
    await writeFile(registeredSitePath, '{"domain":"shop.example.com"}\n', "utf8");
    const projectsRoot = path.join(root, "new-projects");
    const api = makeService(async () => [{ id: "shop", path: registeredPath }]);

    const created = await api.projects.create({
      ...createInput(projectsRoot),
      url: "https://example.com",
      folder_name: "example-main-site",
    });

    expect(created.id).toBe("example-main-site");
    expect(await readFile(path.join(projectsRoot, created.id, PATHS.site), "utf8")).toContain('"domain": "example.com"');
  });

  it("allows different domains to share a brand name", async () => {
    mockWebsite();
    const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-same-brand-different-domains-"));
    TEMP_DIRS.push(root);
    const api = makeService();

    const first = await api.projects.create({
      ...createInput(root),
      url: "https://example.com",
      folder_name: "example-store",
    });
    const second = await api.projects.create({
      ...createInput(root),
      url: "https://other.example",
      folder_name: "other-store",
    });
    const firstConfig = JSON.parse(await readFile(path.join(root, first.id, PATHS.site), "utf8")) as SiteConfig;
    const secondConfig = JSON.parse(await readFile(path.join(root, second.id, PATHS.site), "utf8")) as SiteConfig;

    expect(firstConfig.brand.name).toBe("Example Shop");
    expect(secondConfig.brand.name).toBe(firstConfig.brand.name);
    expect([firstConfig.domain, secondConfig.domain]).toEqual(["example.com", "other.example"]);
    expect((await readdir(root)).sort()).toEqual(["example-store", "other-store"]);
  });

  it("checks the project root even when the Desktop callback only lists extra projects", async () => {
    mockWebsite();
    const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-root-registration-check-"));
    TEMP_DIRS.push(root);
    const projectsRoot = path.join(root, "projects");
    const registeredPath = path.join(projectsRoot, "existing-main-store");
    const sitePath = path.join(registeredPath, PATHS.site);
    await mkdir(path.dirname(sitePath), { recursive: true });
    const originalSite = '{"domain":"https://www.example.com/catalog/"}\n';
    await writeFile(sitePath, originalSite, "utf8");
    const extraProjectPath = path.join(root, "desktop-extra-project");
    await mkdir(path.dirname(path.join(extraProjectPath, PATHS.site)), { recursive: true });
    await writeFile(path.join(extraProjectPath, PATHS.site), '{"domain":"other.example"}\n', "utf8");
    const api = makeService(async () => [{ id: "extra-project", path: extraProjectPath }]);

    await expect(api.projects.create({
      ...createInput(projectsRoot),
      folder_name: "second-example-store",
    })).rejects.toMatchObject({
      code: "FOLDER_EXISTS",
      message: "这个网站已经登记在项目“existing-main-store”中，不能重复创建。请打开现有项目。",
    });

    expect(await readFile(sitePath, "utf8")).toBe(originalSite);
    await expect(readdir(path.join(projectsRoot, "second-example-store"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses an existing SiteIndex directory without changing its data", async () => {
    mockWebsite();
    const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-no-overwrite-existing-project-"));
    TEMP_DIRS.push(root);
    const projectPath = path.join(root, "example-shop");
    const sitePath = path.join(projectPath, PATHS.site);
    const existingRowsPath = path.join(projectPath, PATHS.skus);
    await mkdir(path.dirname(existingRowsPath), { recursive: true });
    const originalSite = '{"domain":"existing.example","brand":{"name":"Keep me"}}\n';
    const originalRows = '{"sku":"KEEP-1","status":"active"}\n';
    const originalReadme = "# Existing SiteIndex project\n";
    await Promise.all([
      writeFile(sitePath, originalSite, "utf8"),
      writeFile(existingRowsPath, originalRows, "utf8"),
      writeFile(path.join(projectPath, PATHS.readme), originalReadme, "utf8"),
    ]);

    await expect(makeService().projects.create(createInput(root))).rejects.toMatchObject({
      code: "FOLDER_EXISTS",
      message: "目标目录已经是 SiteIndex 项目。为保护已有项目，本次没有修改目录内容。",
    });

    expect(await readFile(sitePath, "utf8")).toBe(originalSite);
    expect(await readFile(existingRowsPath, "utf8")).toBe(originalRows);
    expect(await readFile(path.join(projectPath, PATHS.readme), "utf8")).toBe(originalReadme);
    expect((await readdir(projectPath)).sort()).toEqual([PATHS.readme, PATHS.index.split(path.sep)[0]].sort());
  });

  it("allows only one concurrent create for the same canonical domain", async () => {
    mockWebsite();
    const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-concurrent-create-"));
    TEMP_DIRS.push(root);
    const api = makeService();
    const results = await Promise.allSettled([
      api.projects.create({ ...createInput(root), folder_name: "first-store", url: "https://example.com" }),
      api.projects.create({ ...createInput(root), folder_name: "second-store", url: "http://www.example.com/" }),
    ]);
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({ status: "rejected", reason: { code: "FOLDER_EXISTS" } });
    expect((await readdir(root)).filter((entry) => entry.endsWith("-store"))).toHaveLength(1);
  }, 15_000);

  it("allows only one concurrent create for the same destination path", async () => {
    mockWebsite();
    const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-concurrent-create-path-"));
    TEMP_DIRS.push(root);
    const api = makeService();
    const results = await Promise.allSettled([
      api.projects.create({ ...createInput(root), folder_name: "shared-folder", url: "https://example.com" }),
      api.projects.create({ ...createInput(root), folder_name: "shared-folder", url: "https://other.example" }),
    ]);
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({ status: "rejected", reason: { code: "FOLDER_EXISTS" } });
    expect(await readdir(root)).toEqual(["shared-folder"]);
    expect(await readFile(path.join(root, "shared-folder", PATHS.site), "utf8"))
      .toMatch(/"domain": "(example\.com|other\.example)"/u);
  }, 15_000);

  it("writes no-feed auto collection settings before init and validates site.json", async () => {
    mockWebsite();
    const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-auto-create-"));
    TEMP_DIRS.push(root);
    await makeService().projects.create({ ...createInput(root), feed_urls: [], auto_collect_products: true,
      categories: { mode: "url_rule", url_pattern: "/shop/{slug}" } });
    const projectPath = path.join(root, "example-shop");
    const config = JSON.parse(await readFile(path.join(projectPath, PATHS.site), "utf8")) as SiteConfig;
    expect(config.crawl).toMatchObject({ feed_url: [], auto_collect_products: true });
    expect(config.categories).toEqual({ mode: "url_rule", url_pattern: "/shop/{slug}" });
    expect((await validateProjectFiles(projectPath, { selectedPath: PATHS.site, writeReport: false })).files)
      .toMatchObject([{ path: PATHS.site, status: "ok" }]);
    expect(await readJsonl(path.join(projectPath, PATHS.runs))).toEqual([]);
  }, 20_000);

  it("creates files immediately, then completes the init job with progress for every step", async () => {
    mockWebsite(true);
    const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-create-"));
    TEMP_DIRS.push(root);
    const feedPath = path.join(root, "feed.xml");
    await writeFile(feedPath, '<?xml version="1.0"?><rss xmlns:g="http://base.google.com/ns/1.0"><channel><item><g:id>F-1</g:id><g:title>Feeder</g:title><g:link>https://example.com/products/feeder</g:link><g:price>10 USD</g:price><g:availability>in stock</g:availability><g:product_type>Feeders</g:product_type></item></channel></rss>');
    const result = await makeService().projects.create({ ...createInput(root), feed_urls: [feedPath],
      categories: { mode: "url_rule", url_pattern: "/category/{slug}" }, auto_collect_products: true });
    const projectPath = path.join(root, "example-shop");
    const config = JSON.parse(await readFile(path.join(projectPath, PATHS.site), "utf8")) as SiteConfig;

    expect(result).toEqual({ id: "example-shop", runId: expect.stringMatching(/^\d{4}-\d{2}-\d{2}-init$/) });
    expect(config).toMatchObject({ domain: "example.com", platform: "shopify", currency: "CAD" });
    expect(config.categories).toEqual({ mode: "url_rule", url_pattern: "/category/{slug}" });
    expect(config.crawl.auto_collect_products).toBe(true);
    expect(config).not.toHaveProperty("workspace_folders");
    expect(await readJsonl(path.join(projectPath, PATHS.skus))).toEqual([]);
    expect(await readJsonl(path.join(projectPath, PATHS.runs))).toEqual([]);
    const manifest = JSON.parse(await readFile(path.join(projectPath, PATHS.skillsManifest), "utf8")) as {
      skills: { name: string }[];
      hashes: Record<string, string>;
    };
    expect(manifest.skills.length).toBeGreaterThan(0);
    const skillContent = await readFile(path.join(projectPath, PATHS.skillsDir, manifest.skills[0]!.name, "SKILL.md"), "utf8");
    expect(skillContent).toContain("version:");
    expect(manifest.hashes[manifest.skills[0]!.name]).toBe(createHash("sha256").update(skillContent).digest("hex"));
    expect(await readdir(projectPath)).not.toContain("seo");
    expect(await readdir(projectPath)).not.toContain("产品");
    expect(await readdir(projectPath)).not.toContain("custom");
    expect(await readdir(projectPath)).not.toContain(PATHS.aboutFile);
    expect(await readFile(path.join(projectPath, PATHS.readme), "utf8")).not.toContain('id="folder-map"');
    const sitePath = path.join(projectPath, PATHS.site);
    const site = JSON.parse(await readFile(sitePath, "utf8")) as SiteConfig;
    site.crawl.rate_limit_ms = 200;
    await writeFile(sitePath, JSON.stringify(site, null, 2) + "\n");
    const progress: Pick<JobProgress, "step" | "pct">[] = [];
    const init = await makeService().runJob({ projectPath, job: "init", trigger: "manual", date: "2026-10-22" }, (event) => progress.push(event));
    expect(init.status, JSON.stringify(init.steps)).toBe("ok");
    expect(init.steps?.map((step) => step.key)).toEqual([...INIT_STEPS]);
    expect(init.steps?.filter((step) => step.status === "failed")).toEqual([]);
    expect(init.steps?.at(-1)).toMatchObject({ key: "schedule", status: "skipped" });
    expect(progress.every((event) => !event.step || INIT_STEPS.includes(event.step as typeof INIT_STEPS[number]))).toBe(true);
    expect((await readJsonl(path.join(projectPath, PATHS.skus))).length).toBeGreaterThan(0);
    expect((await readJsonl(path.join(projectPath, PATHS.productsView))).length).toBeGreaterThan(0);
    const initRun = (await readJsonl(path.join(projectPath, PATHS.runs))).find((row) => row.run_id === init.runId);
    expect(initRun).toMatchObject({ job: "init", status: "ok", steps: init.steps });
  }, 60_000);

  it("continues weekly when the feed is a webpage and reports a Chinese daily failure", async () => {
    mockWebsite(true);
    const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-init-html-feed-"));
    TEMP_DIRS.push(root);
    await makeService().projects.create({ ...createInput(root), feed_urls: ["https://example.com/feed.html"] });
    const projectPath = path.join(root, "example-shop");
    const sitePath = path.join(projectPath, PATHS.site);
    const site = JSON.parse(await readFile(sitePath, "utf8")) as SiteConfig;
    site.crawl.rate_limit_ms = 200;
    site.categories = { mode: "url_rule", url_pattern: "/category/" };
    await writeFile(sitePath, JSON.stringify(site, null, 2) + "\n");
    const result = await makeService().runJob({ projectPath, job: "init", trigger: "manual", date: "2026-10-22" }, () => undefined);
    expect(result.status).toBe("partial");
    expect(result.steps?.find((step) => step.key === "daily")).toMatchObject({ status: "failed", message: expect.stringContaining("网页而不是商品 feed") });
    expect(result.steps?.find((step) => step.key === "weekly")?.status, JSON.stringify(result.steps)).toBe("ok");
    expect((await readJsonl(path.join(projectPath, PATHS.seoPages))).length).toBeGreaterThan(0);
    expect(result.errors?.join(" ")).toContain("网页而不是商品 feed");
    const initRun = (await readJsonl(path.join(projectPath, PATHS.runs))).find((row) => row.run_id === result.runId);
    expect(initRun).toMatchObject({ job: "init", status: "partial", steps: result.steps });
  }, 60_000);

  it("indexes sitemap pages when a newly created project has no GMC feed", async () => {
    mockWebsite(true);
    const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-init-no-feed-"));
    TEMP_DIRS.push(root);
    const api = makeService();
    await api.projects.create({ ...createInput(root), feed_urls: [] });
    const projectPath = path.join(root, "example-shop");
    const sitePath = path.join(projectPath, PATHS.site);
    const site = JSON.parse(await readFile(sitePath, "utf8")) as SiteConfig;
    site.crawl.rate_limit_ms = 200;
    site.categories = { mode: "url_rule", url_pattern: "/category/" };
    await writeFile(sitePath, JSON.stringify(site, null, 2) + "\n");

    const result = await api.runJob({ projectPath, job: "init", trigger: "manual", date: "2026-10-22" }, () => undefined);

    expect(result.status, JSON.stringify(result.steps)).toBe("ok");
    expect(result.steps?.find((step) => step.key === "daily")).toMatchObject({
      status: "skipped",
      message: expect.stringContaining("未配置 GMC Feed"),
    });
    expect(result.steps?.find((step) => step.key === "weekly")?.status).toBe("ok");
    expect((await readJsonl(path.join(projectPath, PATHS.seoPages))).length).toBeGreaterThan(0);
    const initRun = (await readJsonl(path.join(projectPath, PATHS.runs))).find((row) => row.run_id === result.runId);
    expect(initRun).toMatchObject({ job: "init", status: "ok", steps: result.steps });
  }, 60_000);

  it("continues non-product indexing with an empty feed and preserves existing inventory data", async () => {
    mockWebsite(true);
    const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-init-empty-feed-"));
    TEMP_DIRS.push(root);
    const feedPath = path.join(root, "synthetic-feed.xml");
    await writeFile(feedPath, '<?xml version="1.0"?><rss xmlns:g="http://base.google.com/ns/1.0"><channel><item><g:id>DEMO-FEED-1</g:id><g:title>Synthetic feeder</g:title><g:link>https://example.com/products/feeder</g:link><g:price>10 USD</g:price><g:availability>in stock</g:availability></item></channel></rss>');
    const api = makeService();
    await api.projects.create({ ...createInput(root), feed_urls: [feedPath] });
    const projectPath = path.join(root, "example-shop");
    const sitePath = path.join(projectPath, PATHS.site);
    const site = JSON.parse(await readFile(sitePath, "utf8")) as SiteConfig;
    site.crawl.rate_limit_ms = 200;
    await writeFile(sitePath, JSON.stringify(site, null, 2) + "\n");

    const initial = await api.runJob({ projectPath, job: "init", trigger: "manual", date: "2026-10-22" }, () => undefined);
    expect(initial.status, JSON.stringify(initial.steps)).toBe("ok");
    expect((await readJsonl(path.join(projectPath, PATHS.skus))).map((row) => row.sku)).toContain("DEMO-FEED-1");

    const protectedPaths = [PATHS.skus, PATHS.inventoryLatest, PATHS.dailySummary] as const;
    const beforeEmptyFeed = await Promise.all(protectedPaths.map((relativePath) => readFile(path.join(projectPath, relativePath))));
    const emptyFeedSite = JSON.parse(await readFile(sitePath, "utf8")) as SiteConfig;
    emptyFeedSite.crawl.feed_url = [];
    await writeFile(sitePath, JSON.stringify(emptyFeedSite, null, 2) + "\n");

    const result = await api.runJob({ projectPath, job: "init", trigger: "manual", date: "2026-10-23" }, () => undefined);

    expect(result.status).toBe("ok");
    expect(result.steps?.find((step) => step.key === "daily")).toMatchObject({
      status: "skipped",
      message: expect.stringContaining("未配置 GMC Feed"),
    });
    expect(result.steps?.find((step) => step.key === "weekly")?.status).toBe("ok");
    expect((await readJsonl(path.join(projectPath, PATHS.seoPages))).length).toBeGreaterThan(0);
    const afterEmptyFeed = await Promise.all(protectedPaths.map((relativePath) => readFile(path.join(projectPath, relativePath))));
    expect(afterEmptyFeed).toEqual(beforeEmptyFeed);

    const daily = await api.runJob({ projectPath, job: "daily", trigger: "manual", date: "2026-10-24" }, () => undefined);
    expect(daily).toMatchObject({ job: "daily", status: "skipped", exitCode: 0,
      errors: ["未配置 GMC Feed，商品同步已跳过，现有库存数据保持不变。"] });
    const afterStandaloneDaily = await Promise.all(protectedPaths.map((relativePath) => readFile(path.join(projectPath, relativePath))));
    expect(afterStandaloneDaily).toEqual(beforeEmptyFeed);
    const dailyRun = (await readJsonl(path.join(projectPath, PATHS.runs))).find((row) => row.run_id === daily.runId);
    expect(dailyRun).toMatchObject({ job: "daily", status: "skipped", errors: daily.errors });
  }, 60_000);

  it("preserves existing user folders, _about.md and README in the chosen project directory", async () => {
    mockWebsite();
    const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-existing-workspace-"));
    TEMP_DIRS.push(root);
    const projectPath = path.join(root, "example-shop");
    await mkdir(path.join(projectPath, "custom"), { recursive: true });
    await writeFile(path.join(projectPath, PATHS.aboutFile), "根目录旧说明\n");
    await writeFile(path.join(projectPath, "custom", PATHS.aboutFile), "自定义目录旧说明\n");
    await writeFile(path.join(projectPath, "custom", "notes.txt"), "自定义内容保持不变\n");
    await writeFile(path.join(projectPath, "user-file.txt"), "根目录用户文件保持不变\n");
    const originalReadme = '# 用户 README\n\n<!-- siteindex:auto:start id="folder-map" -->\n旧内容\n<!-- siteindex:auto:end id="folder-map" -->\n';
    await writeFile(path.join(projectPath, PATHS.readme), originalReadme);

    await expect(makeService().projects.create(createInput(root))).resolves.toMatchObject({ id: "example-shop" });
    expect(await readFile(path.join(projectPath, PATHS.aboutFile), "utf8")).toBe("根目录旧说明\n");
    expect(await readFile(path.join(projectPath, "custom", PATHS.aboutFile), "utf8")).toBe("自定义目录旧说明\n");
    expect(await readFile(path.join(projectPath, "custom", "notes.txt"), "utf8")).toBe("自定义内容保持不变\n");
    expect(await readFile(path.join(projectPath, "user-file.txt"), "utf8")).toBe("根目录用户文件保持不变\n");
    expect(await readFile(path.join(projectPath, PATHS.readme), "utf8")).toBe(originalReadme);
    expect(await readdir(projectPath)).toContain(PATHS.index.split(path.sep)[0]);
  }, 60_000);

  it("creates a workspace from the New Project Wizard payload and canonicalizes esp.mailchimp", async () => {
    mockWebsite();
    const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-project-create-workspace-"));
    TEMP_DIRS.push(root);
    const workspacePaths = pathsFor("workspace");

    const result = await makeService().projects.create({
      ...createInput(root),
      workspace: { enabled: true, platform: "woocommerce", esp_presets: ["esp.mailchimp"] },
    });
    const projectPath = path.join(root, "example-shop");
    const config = JSON.parse(await readFile(path.join(projectPath, workspacePaths.site), "utf8")) as SiteConfig;
    const manifest = JSON.parse(await readFile(path.join(projectPath, workspacePaths.index, "workspace.json"), "utf8")) as {
      esp_presets: string[];
    };

    expect(result.id).toBe("example-shop");
    expect(config.crawl.feed_url).toEqual([FEED_PATH]);
    expect(config.workspace?.esp_presets).toEqual(["mailchimp"]);
    expect(manifest.esp_presets).toEqual(["mailchimp"]);
    expect(await readdir(projectPath)).toContain("_site-index");
    expect(await readdir(projectPath)).not.toContain("index");
  }, 60_000);
});
