import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { CSV_HEADERS, PATHS, pathsFor, type SiteConfig, type SkuRecord, type SkuStockView } from "@siteindex/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildReadmeAutoContent,
  createCoreService,
  FeedError,
  productPageUrlKey,
  readFeeds,
  readJsonl,
  writeCsv,
  writeJsonl,
} from "../src";
import { validateProjectFiles } from "../src/validate";

const roots: string[] = [];
const paths = pathsFor("legacy");

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function makeSyntheticConfig(overrides: Partial<SiteConfig> = {}): SiteConfig {
  const dailySchedule = { enabled: true, days: [1, 2, 3, 4, 5, 6, 7] as (1 | 2 | 3 | 4 | 5 | 6 | 7)[], time: "02:00" };
  const idleSchedule = { enabled: false, days: [], time: "03:00" };
  return {
    schema_version: "1.1",
    domain: "shop.example.test",
    base_url: "https://shop.example.test",
    platform: "shopify",
    currency: "USD",
    locale: "en-US",
    timezone: "UTC",
    brand: { name: "Demo Shop" },
    sitemaps: ["https://shop.example.test/sitemap.xml"],
    crawl: {
      adapter: "gmc_feed",
      feed_url: "https://shop.example.test/feed.xml",
      rate_limit_ms: 200,
      max_pages: 50,
    },
    categories: { mode: "feed" },
    workspace_folders: [],
    schedule: {
      daily: dailySchedule,
      validate: idleSchedule,
      weekly: idleSchedule,
      readme: idleSchedule,
      monthly: idleSchedule,
      options: { wake_to_run: false, run_if_missed: false, notify_on_failure: false, validate_after_sync: false },
    },
    ...overrides,
  };
}

async function createSyntheticProject(config: SiteConfig = makeSyntheticConfig()): Promise<string> {
  const project = await mkdtemp(path.join(os.tmpdir(), "siteindex-v110-core-"));
  roots.push(project);
  await mkdir(path.join(project, paths.index), { recursive: true });
  await writeFile(path.join(project, paths.site), `${JSON.stringify(config, null, 2)}\n`, "utf8");
  await writeFile(path.join(project, paths.readme), "# Demo Shop\n\n## 项目概况\n概况\n\n## 本月重点与注意事项\n重点\n\n## 工作规则与偏好\n规则\n", "utf8");
  await writeFile(path.join(project, paths.agentsMd), "# AGENTS\n", "utf8");
  await writeFile(path.join(project, paths.claudeMd), "# CLAUDE\n", "utf8");
  for (const relative of [
    PATHS.skus, PATHS.inventoryLatest, PATHS.productsView, PATHS.skuStockView, PATHS.productDetails,
    PATHS.seoPages, PATHS.seoIssues, PATHS.seoLinks, PATHS.blogIndex, PATHS.keywords,
    PATHS.edmCampaigns, PATHS.outreach, PATHS.runs,
  ]) {
    const file = path.join(project, relative);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, "", "utf8");
  }
  await writeFile(path.join(project, paths.categories), "[]\n", "utf8");
  await mkdir(path.join(project, paths.eventsDir), { recursive: true });
  await writeFile(path.join(project, paths.dailySummary), "date,category,total,in_stock,out_of_stock,preorder,unknown\n", "utf8");
  await writeCsv(path.join(project, paths.skuMedia), [], CSV_HEADERS.skuMediaV3, ["sku", "image_role"]);
  await writeCsv(path.join(project, paths.skuTags), [], CSV_HEADERS.skuTagsV2, ["sku"]);
  return project;
}

describe("v1.1.0 Core & Schema upgrades", () => {
  describe("4a: GMC feed HTTP status precedence, UA retry, mislabeled text/html XML, and auto-collect fallback", () => {
    const validXml = `<?xml version="1.0" encoding="UTF-8"?>
      <rss xmlns:g="http://base.google.com/ns/1.0"><channel>
        <item>
          <g:id>DEMO-1</g:id>
          <g:title>Demo Feeder</g:title>
          <g:link>https://shop.example.test/products/demo-feeder</g:link>
          <g:price>29.00 USD</g:price>
          <g:availability>in stock</g:availability>
        </item>
      </channel></rss>`;

    it("retries 403/406 once with a compatible browser UA when using default SiteOpsBot UA", async () => {
      const seenHeaders: { ua: string | null; accept: string | null }[] = [];
      vi.stubGlobal("fetch", vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        seenHeaders.push({ ua: headers.get("user-agent"), accept: headers.get("accept") });
        if (seenHeaders.length === 1) {
          return new Response("<html><body>403 Cloudflare</body></html>", {
            status: 403,
            headers: { "content-type": "text/html; charset=utf-8" },
          });
        }
        return new Response(validXml, { status: 200, headers: { "content-type": "application/xml" } });
      }));

      const items = await readFeeds({ base_url: "https://shop.example.test", crawl: { feed_url: "https://shop.example.test/feed.xml" } });
      expect(items).toHaveLength(1);
      expect(items[0]?.id).toBe("DEMO-1");
      expect(seenHeaders).toHaveLength(2);
      expect(seenHeaders[0]?.ua).toBe("SiteOpsBot/1.0");
      expect(seenHeaders[0]?.accept).toContain("application/rss+xml");
      expect(seenHeaders[1]?.ua).toContain("Mozilla/5.0");
      expect(seenHeaders[1]?.ua).toContain("SiteIndex/1.1");
    });

    it.each([403, 404, 500, 503])("reports real HTTP %i status before HTML content-type heuristics", async (status) => {
      vi.stubGlobal("fetch", vi.fn(async () => new Response("<!doctype html><html><body>Error page</body></html>", {
        status,
        headers: { "content-type": "text/html; charset=utf-8" },
      })));

      await expect(readFeeds({ base_url: "https://shop.example.test", crawl: { feed_url: "https://shop.example.test/feed.xml" } }))
        .rejects.toMatchObject({
          code: "FEED_FETCH_FAILED",
          message: `Feed 返回 HTTP ${status}: https://shop.example.test/feed.xml`,
        } satisfies Partial<FeedError>);
    });

    it("parses valid XML feeds (plain and gzip) even when server mislabels Content-Type as text/html", async () => {
      vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith(".gz")) {
          return new Response(gzipSync(validXml), { status: 200, headers: { "content-type": "text/html" } });
        }
        return new Response(`\uFEFF  ${validXml}`, { status: 200, headers: { "content-type": "text/html; charset=UTF-8" } });
      }));

      const items = await readFeeds({
        base_url: "https://shop.example.test",
        crawl: { feed_url: ["https://shop.example.test/feed.xml", "https://shop.example.test/feed.xml.gz"] },
      });
      expect(items).toHaveLength(2);
    });

    it("still rejects HTTP 200 HTML/XHTML login pages with the exact HTML_FEED_MESSAGE", async () => {
      vi.stubGlobal("fetch", vi.fn(async () => new Response('<?xml version="1.0"?><html><body>Please sign in</body></html>', {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      })));

      await expect(readFeeds({ base_url: "https://shop.example.test", crawl: { feed_url: "https://shop.example.test/feed.xml" } }))
        .rejects.toMatchObject({
          code: "FEED_FETCH_FAILED",
          message: "这个地址返回的是网页而不是商品 feed（可能需要登录，或是 Google 表格/后台页面的链接）。请填写 Merchant Center 数据源中的'抓取网址'。",
        });
    });

    it("falls back to automatic site product collection with a warning when feed_url fails and auto_collect_products is enabled", async () => {
      const config = makeSyntheticConfig({
        platform: "shopify",
        crawl: {
          adapter: "gmc_feed",
          feed_url: "https://shop.example.test/broken-feed",
          auto_collect_products: true,
          rate_limit_ms: 200,
        },
      });
      const project = await createSyntheticProject(config);
      vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
        if (url.pathname === "/broken-feed") {
          return new Response("<html><body>Not a feed</body></html>", { status: 200, headers: { "content-type": "text/html" } });
        }
        if (url.pathname === "/products.json") {
          return Response.json({
            products: [{
              id: 1001,
              title: "Fallback Cedar Feeder",
              handle: "fallback-cedar-feeder",
              product_type: "Feeders",
              images: [{ src: "https://shop.example.test/images/cedar.jpg" }],
              variants: [{ id: 2001, sku: "SHOPIFY-FB-1", title: "Default Title", price: "34.50", available: true }],
            }],
          });
        }
        return new Response("missing", { status: 404 });
      }));

      const api = createCoreService({ resolveProject: () => project, deviceId: "test-device", cacheDir: path.join(project, "cache") });
      const result = await api.runJob({ projectPath: project, job: "daily", trigger: "manual", date: "2026-12-28" }, () => undefined);
      expect(result.status).toBe("ok");
      expect(result.summary).toContain("Feed 地址抓取失败");
      expect(result.summary).toContain("已自动回退站点商品采集");
      const skus = await readJsonl(path.join(project, paths.skus));
      expect(skus).toHaveLength(1);
      expect(skus[0]).toMatchObject({ sku: "SHOPIFY-FB-1", price: 34.5, status: "active" });
    }, 30_000);
  });

  describe("4b: validate 36-hour daily stale rule accuracy", () => {
    it("accepts partial/skipped daily runs within 36h and skips stale check when daily schedule or product sources are disabled", async () => {
      const project = await createSyntheticProject();
      const now = new Date("2026-12-28T12:00:00Z");

      // Old ok run (>48h ago), but a recent partial run (4h ago) -> should NOT be stale.
      await writeJsonl(path.join(project, paths.runs), [
        { run_id: "2026-12-26-daily", job: "daily", started_at: "2026-12-26T02:00:00Z", finished_at: "2026-12-26T02:01:00Z", status: "ok" },
        { run_id: "2026-12-28-daily", job: "daily", started_at: "2026-12-28T08:00:00Z", finished_at: "2026-12-28T08:01:00Z", status: "partial" },
      ], "run_log");
      let report = await validateProjectFiles(project, { now });
      expect(report.files.filter((f) => f.path === paths.runs && f.status === "error")).toHaveLength(0);

      // Also verify "skipped" status within 36h is treated as completed.
      await writeJsonl(path.join(project, paths.runs), [
        { run_id: "2026-12-26-daily", job: "daily", started_at: "2026-12-26T02:00:00Z", finished_at: "2026-12-26T02:01:00Z", status: "ok" },
        { run_id: "2026-12-28-daily", job: "daily", started_at: "2026-12-28T08:00:00Z", finished_at: "2026-12-28T08:01:00Z", status: "skipped" },
      ], "run_log");
      report = await validateProjectFiles(project, { now });
      expect(report.files.filter((f) => f.path === paths.runs && f.status === "error")).toHaveLength(0);

      // Only old runs (>48h ago) while daily is enabled and feed_url is configured -> SHOULD report stale.
      await writeJsonl(path.join(project, paths.runs), [
        { run_id: "2026-12-25-daily", job: "daily", started_at: "2026-12-25T02:00:00Z", finished_at: "2026-12-25T02:01:00Z", status: "partial" },
      ], "run_log");
      report = await validateProjectFiles(project, { now });
      expect(report.files.find((f) => f.path === paths.runs && f.status === "error")).toMatchObject({
        status: "error",
        rule: "stale",
        message: "最近一次成功 daily 超过 36 小时。",
      });

      // Disable daily schedule -> should NOT report stale.
      const disabledSchedule = makeSyntheticConfig();
      disabledSchedule.schedule.daily.enabled = false;
      await writeFile(path.join(project, paths.site), `${JSON.stringify(disabledSchedule, null, 2)}\n`, "utf8");
      report = await validateProjectFiles(project, { now });
      expect(report.files.filter((f) => f.path === paths.runs && f.status === "error")).toHaveLength(0);

      // Re-enable schedule, but remove feed_url and keep auto_collect_products off -> should NOT report stale.
      const noSource = makeSyntheticConfig({
        crawl: { adapter: "gmc_feed", feed_url: [], auto_collect_products: false, rate_limit_ms: 200 },
      });
      await writeFile(path.join(project, paths.site), `${JSON.stringify(noSource, null, 2)}\n`, "utf8");
      report = await validateProjectFiles(project, { now });
      expect(report.files.filter((f) => f.path === paths.runs && f.status === "error")).toHaveLength(0);
    }, 30_000);
  });

  describe("6: page-discovered -> GMC Feed multi-variant takeover without weekly regression", () => {
    it("normalizes product page URLs across variants, tracking params, trailing slashes, and OpenCart routes", () => {
      expect(productPageUrlKey("HTTPS://Shop.Example.Test/products/cedar-feeder/?variant=991&utm_source=gmc#img"))
        .toBe("https://shop.example.test/products/cedar-feeder");
      expect(productPageUrlKey("https://shop.example.test/p/lamp.html?color=red&size=L&attribute_pa_finish=matte"))
        .toBe("https://shop.example.test/p/lamp.html");
      expect(productPageUrlKey("https://shop.example.test/index.php?product_id=88&route=product/product&variant=2"))
        .toBe("https://shop.example.test/index.php?product_id=88&route=product%2Fproduct");
      expect(productPageUrlKey("https://shop.example.test/")).toBe("https://shop.example.test/");
    });

    it("takes over Shopify ?variant= and Magento item_group_id page-discovered SKUs and keeps weekly from re-adding page source", async () => {
      const config = makeSyntheticConfig({
        platform: "other",
        crawl: { adapter: "gmc_feed", feed_url: "https://shop.example.test/gmc.xml", rate_limit_ms: 0, max_pages: 50 },
      });
      const project = await createSyntheticProject(config);
      const api = createCoreService({ resolveProject: () => project, deviceId: "test-device", cacheDir: path.join(project, "cache") });

      const sitemapXml = `<urlset>
        <url><loc>https://shop.example.test/products/cedar-feeder/</loc></url>
        <url><loc>https://shop.example.test/mag-lamp-parent.html</loc></url>
      </urlset>`;
      const pageHtml = (title: string, sku: string, price: number) => `<!doctype html><html><head><title>${title}</title>
        <script type="application/ld+json">${JSON.stringify({
          "@type": "Product",
          name: title,
          sku,
          offers: { "@type": "Offer", price, priceCurrency: "USD", availability: "https://schema.org/InStock" },
        })}</script></head><body><main><h1>${title}</h1></main></body></html>`;

      let feedXml = "";
      vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
        if (url.pathname === "/sitemap.xml") return new Response(sitemapXml, { headers: { "content-type": "application/xml" } });
        if (url.pathname === "/products/cedar-feeder/" || url.pathname === "/products/cedar-feeder") {
          return new Response(pageHtml("Cedar Bird Feeder", "SHOPIFY-PAGE-1", 39), { headers: { "content-type": "text/html" } });
        }
        if (url.pathname === "/mag-lamp-parent.html") {
          return new Response(pageHtml("Garden Solar Lamp", "MAG-LAMP", 49), { headers: { "content-type": "text/html" } });
        }
        if (url.pathname === "/gmc.xml") {
          return new Response(feedXml, { headers: { "content-type": "application/xml" } });
        }
        return new Response("not found", { status: 404 });
      }));

      // Step 1: Weekly discovers both products via HTML pages (source: "page").
      const weekly1 = await api.runJob({ projectPath: project, job: "weekly", trigger: "manual", date: "2026-12-26", only: "pages" }, () => undefined);
      expect(weekly1.status).toBe("ok");
      const beforeList = await api.products.list("demo", { page: 1, pageSize: 20, filters: { source: "page" } });
      expect(beforeList.total).toBe(2);

      // Step 2: GMC Feed starts serving multi-variant child SKUs for both products.
      feedXml = `<?xml version="1.0" encoding="UTF-8"?>
        <rss xmlns:g="http://base.google.com/ns/1.0"><channel>
          <item>
            <g:id>CEDAR-GREEN</g:id>
            <g:item_group_id>SHOPIFY-GROUP-1</g:item_group_id>
            <g:title>Cedar Bird Feeder</g:title>
            <g:link>https://shop.example.test/products/cedar-feeder?variant=101</g:link>
            <g:color>Green</g:color>
            <g:price>39.00 USD</g:price>
            <g:availability>in stock</g:availability>
          </item>
          <item>
            <g:id>CEDAR-RED</g:id>
            <g:item_group_id>SHOPIFY-GROUP-1</g:item_group_id>
            <g:title>Cedar Bird Feeder</g:title>
            <g:link>https://shop.example.test/products/cedar-feeder?variant=102</g:link>
            <g:color>Red</g:color>
            <g:price>42.00 USD</g:price>
            <g:availability>out of stock</g:availability>
          </item>
          <item>
            <g:id>MAG-LAMP-BLUE</g:id>
            <g:item_group_id>MAG-LAMP</g:item_group_id>
            <g:title>Garden Solar Lamp</g:title>
            <g:link>https://shop.example.test/mag-lamp-blue.html?color=blue</g:link>
            <g:color>Blue</g:color>
            <g:price>49.00 USD</g:price>
            <g:availability>in stock</g:availability>
          </item>
          <item>
            <g:id>MAG-LAMP-WARM</g:id>
            <g:item_group_id>MAG-LAMP</g:item_group_id>
            <g:title>Garden Solar Lamp</g:title>
            <g:link>https://shop.example.test/mag-lamp-warm.html?color=warm</g:link>
            <g:color>Warm</g:color>
            <g:price>52.00 USD</g:price>
            <g:availability>in stock</g:availability>
          </item>
        </channel></rss>`;

      const daily = await api.runJob({ projectPath: project, job: "daily", trigger: "manual", date: "2026-12-27" }, () => undefined);
      expect(daily.status).toBe("ok");

      const skusAfterDaily = await readJsonl(path.join(project, paths.skus));
      expect(skusAfterDaily.find((r) => r.sku === "SHOPIFY-PAGE-1")).toMatchObject({
        source: "page", status: "removed", removed_reason: "superseded_by_feed",
      });
      expect(skusAfterDaily.find((r) => r.sku === "MAG-LAMP")).toMatchObject({
        source: "page", status: "removed", removed_reason: "superseded_by_feed",
      });
      const latestAfterDaily = await readJsonl(path.join(project, paths.inventoryLatest));
      expect(latestAfterDaily.map((r) => r.sku)).toEqual(["CEDAR-GREEN", "CEDAR-RED", "MAG-LAMP-BLUE", "MAG-LAMP-WARM"]);

      // Product list switched cleanly to Feed with 0 page-discovered ghosts.
      expect((await api.products.list("demo", { page: 1, pageSize: 20, filters: { source: "page" } })).total).toBe(0);
      const feedList = await api.products.list("demo", { page: 1, pageSize: 20, filters: { source: "feed" } });
      expect(feedList.total).toBe(2);

      const cedarDetail = await api.products.get("demo", "cedar-feeder");
      expect(cedarDetail.skus.map((s) => s.sku)).toEqual(["CEDAR-GREEN", "CEDAR-RED"]);
      expect(cedarDetail.variants?.map((v) => [v.sku, v.stock_status])).toEqual([
        ["CEDAR-GREEN", "in_stock"],
        ["CEDAR-RED", "out_of_stock"],
      ]);

      const magHandle = feedList.rows.find((r) => r.product_id === "MAG-LAMP")!.handle;
      const magDetail = await api.products.get("demo", magHandle);
      expect(magDetail.skus.map((s) => s.sku)).toEqual(["MAG-LAMP-BLUE", "MAG-LAMP-WARM"]);
      expect(magDetail.variants?.map((v) => [v.sku, v.stock_status])).toEqual([
        ["MAG-LAMP-BLUE", "in_stock"],
        ["MAG-LAMP-WARM", "in_stock"],
      ]);

      // Step 3: Subsequent weekly crawl must NOT re-write superseded page records back to active.
      const weekly2 = await api.runJob({ projectPath: project, job: "weekly", trigger: "manual", date: "2026-12-28", only: "pages" }, () => undefined);
      expect(weekly2.status).toBe("ok");
      const skusAfterWeekly = await readJsonl(path.join(project, paths.skus));
      expect(skusAfterWeekly.filter((r) => r.status === "active").map((r) => r.sku))
        .toEqual(["CEDAR-GREEN", "CEDAR-RED", "MAG-LAMP-BLUE", "MAG-LAMP-WARM"]);
      expect((await api.products.list("demo", { page: 1, pageSize: 20, filters: { source: "page" } })).total).toBe(0);
    }, 30_000);

    it("groups explicit parent_sku rows in inventory and products even when auto_collect_products is false", async () => {
      const project = await createSyntheticProject(makeSyntheticConfig({
        crawl: { adapter: "gmc_feed", feed_url: "https://shop.example.test/feed.xml", auto_collect_products: false, rate_limit_ms: 200 },
      }));
      const skuRows: SkuRecord[] = [
        {
          sku: "FAM-01", product_id: "FAM", parent_sku: "FAM", handle: "fam-01", title: "Family Red", variant_title: "Red",
          url: "https://shop.example.test/products/fam-01", category: "feeders", categories: ["feeders"], category_source: "feed",
          price: 25, compare_at_price: null, currency: "USD", image_url: null, status: "active",
          first_seen: "2026-12-20", last_seen: "2026-12-28", updated_at: "2026-12-28",
        },
        {
          sku: "FAM-02", product_id: "FAM", parent_sku: "FAM", handle: "fam-02", title: "Family Blue", variant_title: "Blue",
          url: "https://shop.example.test/products/fam-02", category: "feeders", categories: ["feeders"], category_source: "feed",
          price: 30, compare_at_price: null, currency: "USD", image_url: null, status: "active",
          first_seen: "2026-12-20", last_seen: "2026-12-28", updated_at: "2026-12-28",
        },
      ];
      const stockRows: SkuStockView[] = skuRows.map((row, idx) => ({
        sku: row.sku, title: row.title, variant_title: row.variant_title, category: row.category, price: row.price,
        stock_status: idx === 0 ? "in_stock" : "out_of_stock", since: "2026-12-20", days_in_status: 9,
        online_rate_7d: 1, online_rate_30d: 1, history_30d: (idx === 0 ? "i" : "o").repeat(30),
        changes_30d: 0, last_change: null, last_change_at: null, parent_sku: "FAM",
      }));
      await writeJsonl(path.join(project, paths.skus), skuRows as unknown as Record<string, unknown>[], "sku");
      await writeJsonl(path.join(project, paths.inventoryLatest), skuRows.map((row, idx) => ({
        sku: row.sku, stock_status: idx === 0 ? "in_stock" : "out_of_stock", qty: null, since: "2026-12-20", checked_at: "2026-12-28T00:00:00Z",
      })), "inventory_latest");
      await writeJsonl(path.join(project, paths.skuStockView), stockRows as unknown as Record<string, unknown>[], "sku_stock");
      await writeJsonl(path.join(project, paths.productsView), skuRows.map((row, idx) => ({
        handle: row.handle, product_id: row.product_id, title: row.title, url: row.url, category: row.category, categories: [row.category],
        price_min: row.price, price_max: row.price, compare_at_max: null, currency: "USD", on_sale: false,
        image_url: null, image_source: "none", feed_image_url: null, manual_image_url: null,
        variant_count: 1, skus: [row.sku], in_stock_variants: idx === 0 ? 1 : 0,
        stock_status: idx === 0 ? "in_stock" : "out_of_stock", stock_since: "2026-12-20",
        tags: [], priority: null, exclude_edm: 0, last_featured: null, days_since_featured: null,
        first_seen: "2026-12-20", status: "active",
      })), { primaryKey: ["handle"] });

      const api = createCoreService({ resolveProject: () => project, deviceId: "test-device", cacheDir: path.join(project, "cache") });
      const inv = await api.inventory.listSkus("demo", { page: 1, pageSize: 20, filters: { parent_only: true } });
      expect(inv.rows).toMatchObject([{ sku: "FAM", is_parent: true, children_count: 2, in_stock_children_count: 1 }]);
      const prods = await api.products.list("demo", { page: 1, pageSize: 20, filters: { parent_only: true } });
      expect(prods.rows).toMatchObject([{ row_kind: "parent", product_id: "FAM", variant_count: 2, skus: ["FAM-01", "FAM-02"] }]);
      const detail = await api.products.get("demo", "fam-01");
      expect(detail.skus.map((s) => s.sku)).toEqual(["FAM-01", "FAM-02"]);
      expect(detail.variants?.map((v) => v.sku)).toEqual(["FAM-01", "FAM-02"]);
    });
  });

  describe("1, 7c & 7f: siteindex-* task routing, README focus heading compatibility, and SEO/EDM schema & thresholds", () => {
    it("renders all 10 active built-in skills with siteindex- prefix in task-routing", () => {
      const blocks = buildReadmeAutoContent({
        site: { domain: "shop.example.test", platform: "shopify" },
        asOf: "2026-12-28",
        activeSkus: 2,
        activeProducts: 1,
        categories: 1,
        blogPosts: 1,
        dailySummary: [],
        events: [],
        designTokens: null,
        runs: [],
      });
      for (const skillName of [
        "siteindex-data",
        "siteindex-edm-plan",
        "siteindex-edm-build",
        "siteindex-edm-mc-send",
        "siteindex-sku-media-enrich",
        "siteindex-stock-report",
        "siteindex-seo-audit",
        "siteindex-blog-writer",
        "siteindex-link-prospect",
        "siteindex-page-design",
      ]) {
        expect(blocks["task-routing"]).toContain(`/${skillName}/SKILL.md`);
      }
    });

    it("compatibly reads, checks missing, and saves README focus block across new and legacy headings", async () => {
      const project = await createSyntheticProject();
      const readmePath = path.join(project, paths.readme);
      const api = createCoreService({ resolveProject: () => project, deviceId: "test-device", cacheDir: path.join(project, "cache") });

      // 1. Legacy heading preserved in-place on save
      await writeFile(readmePath, "# Demo\n\n## 项目概况\nA\n\n## 当前重点\n旧重点\n\n## 工作规则与偏好\nC\n", "utf8");
      const legacyRead = await api.readme.get("demo");
      expect(legacyRead.missing_user_blocks).toBeUndefined();
      expect(legacyRead.user_blocks.focus).toBe("旧重点");
      await api.readme.saveUserBlocks("demo", { ...legacyRead.user_blocks, focus: "更新后的旧标题重点" }, {
        revision: legacyRead.revision, dirty_paths: ["focus"],
      });
      const legacySavedText = await readFile(readmePath, "utf8");
      expect(legacySavedText).toContain("## 当前重点\n更新后的旧标题重点\n");
      expect(legacySavedText).not.toContain("## 本月重点与注意事项");

      // 2. New heading prioritized and preserved in-place on save
      await writeFile(readmePath, "# Demo\n\n## 项目概况\nA\n\n## 本月重点与注意事项\n12月主推新品\n\n## 工作规则与偏好\nC\n", "utf8");
      const newRead = await api.readme.get("demo");
      expect(newRead.missing_user_blocks).toBeUndefined();
      expect(newRead.user_blocks.focus).toBe("12月主推新品");
      await api.readme.saveUserBlocks("demo", { ...newRead.user_blocks, focus: "1月春季预热" }, {
        revision: newRead.revision, dirty_paths: ["focus"],
      });
      expect(await readFile(readmePath, "utf8")).toContain("## 本月重点与注意事项\n1月春季预热\n");

      // 3. Both missing -> reported as missing, and saving appends new heading ## 本月重点与注意事项
      await writeFile(readmePath, "# Demo\n\n## 项目概况\nA\n\n## 工作规则与偏好\nC\n", "utf8");
      const missingRead = await api.readme.get("demo");
      expect(missingRead.missing_user_blocks).toEqual(["focus"]);
      await api.readme.saveUserBlocks("demo", { overview: "A", focus: "补齐的新标题重点", rules: "C" });
      expect(await readFile(readmePath, "utf8")).toContain("## 本月重点与注意事项\n补齐的新标题重点\n");
    });

    it("validates new seo/edm schema fields and enforces configured thin_content_words & max_url_length in weekly", async () => {
      const config = makeSyntheticConfig({
        seo: {
          core_keywords: ["bird feeder"],
          competitors: ["competitor.example.test"],
          brand_terms: ["Demo Shop", "DemoShop"],
          thin_content_words: 120,
          max_url_length: 60,
        },
        edm: {
          platform: "mailchimp",
          max_products: 6,
          cooldown_days: 14,
          sender_name: "Demo Shop Team",
          reply_to: "hello@shop.example.test",
          utm: {
            source: "mailchimp",
            medium: "email",
            campaign_template: "{{date}}_{{theme}}",
          },
        },
      });
      const project = await createSyntheticProject(config);
      const validReport = await validateProjectFiles(project, { now: new Date("2026-12-28T12:00:00Z") });
      expect(validReport.files.find((f) => f.path === paths.site)?.status).toBe("ok");

      const longBlogUrl = "https://shop.example.test/blog/very-long-blog-slug-exceeding-sixty-chars";
      const words80 = Array.from({ length: 80 }, (_, i) => `word${i}`).join(" ");
      vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
        if (url.pathname === "/sitemap.xml") {
          return new Response(`<urlset>
            <url><loc>https://shop.example.test/</loc></url>
            <url><loc>${longBlogUrl}</loc></url>
          </urlset>`, { headers: { "content-type": "application/xml" } });
        }
        if (url.pathname === "/") {
          return new Response(`<!doctype html><html><head><title>Demo Shop Official Garden Supplies</title>
            <meta name="description" content="${"A".repeat(130)}"><link rel="canonical" href="https://shop.example.test/"></head>
            <body><main><h1>Demo Shop</h1><a href="${longBlogUrl}">Read blog</a></main></body></html>`);
        }
        return new Response(`<!doctype html><html><head><title>Demo Blog Post About Winter Birding</title>
          <meta name="description" content="${"B".repeat(130)}"><link rel="canonical" href="${longBlogUrl}">
          <script type="application/ld+json">${JSON.stringify({ "@type": "BlogPosting", headline: "Winter Birding" })}</script></head>
          <body><main><article><h1>Winter Birding</h1><p>${words80}</p></article></main></body></html>`);
      }));

      const api = createCoreService({ resolveProject: () => project, deviceId: "test-device", cacheDir: path.join(project, "cache") });
      const weekly = await api.runJob({ projectPath: project, job: "weekly", trigger: "manual", date: "2026-12-28", only: "issues" }, () => undefined);
      expect(weekly.status).toBe("ok");
      const issues = await readJsonl(path.join(project, paths.seoIssues));
      expect(issues).toEqual(expect.arrayContaining([
        expect.objectContaining({ url: longBlogUrl, rule: "url_too_long", detail: `URL length ${longBlogUrl.length} exceeds 60 characters` }),
        expect.objectContaining({ url: longBlogUrl, rule: "thin_content", detail: "Blog post has fewer than 120 words" }),
      ]));

      // Invalid schema bounds (< 50 for thin_content_words, < 40 for max_url_length) are caught by schema validation.
      const invalidConfig = makeSyntheticConfig({
        seo: { thin_content_words: 20, max_url_length: 15 },
      });
      await writeFile(path.join(project, paths.site), `${JSON.stringify(invalidConfig, null, 2)}\n`, "utf8");
      const invalidReport = await validateProjectFiles(project, { now: new Date("2026-12-28T12:00:00Z") });
      expect(invalidReport.files.find((f) => f.path === paths.site)).toMatchObject({ status: "error", rule: "schema" });
    }, 30_000);
  });
});
