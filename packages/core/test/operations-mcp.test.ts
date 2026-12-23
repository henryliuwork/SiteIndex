import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CSV_HEADERS, pathsFor, type EdmCampaign, type ErpSnapshot, type InventoryEvent, type ProductDetails, type ProductView, type SeoIssue, type SeoLink, type SeoPage, type SkuRecord, type SkuStockView } from "@siteindex/shared";
import { afterEach, describe, expect, it } from "vitest";
import { readOperationsMcpTool, type OperationsMcpContext } from "../src/operations-mcp";
import { createCoreService } from "../src/service";

const TEMP_DIRS: string[] = [];
const BASE = "https://shop.example.test";
const collectedAt = "2026-12-20T09:00:00.000Z";

function product(sku: string, stock: ProductView["stock_status"], priceMin: number, tags: string[]): ProductView {
  return {
    handle: `demo-${sku.toLowerCase()}`, product_id: `product-${sku}`, source: "feed", title: `Demo ${sku}`,
    url: `${BASE}/products/${sku.toLowerCase()}`, category: "Garden", categories: ["Garden"],
    price_min: priceMin, price_max: priceMin + 2, compare_at_max: null, currency: "USD", on_sale: false,
    image_url: `${BASE}/images/${sku.toLowerCase()}.jpg`, image_source: "feed", feed_image_url: `${BASE}/images/${sku.toLowerCase()}.jpg`,
    manual_image_url: null, variant_count: 1, skus: [sku], in_stock_variants: stock === "in_stock" ? 1 : 0,
    row_kind: "single", parent_sku: null, stock_status: stock, stock_since: "2026-12-19", tags, priority: null,
    exclude_edm: 0, last_featured: null, days_since_featured: null, first_seen: "2026-12-01", status: "active",
  };
}

function skuRecord(sku: string): SkuRecord {
  return {
    sku, product_id: `product-${sku}`, handle: `demo-${sku.toLowerCase()}`, title: `Demo ${sku}`, variant_title: null,
    url: `${BASE}/products/${sku.toLowerCase()}`, category: "Garden", categories: ["Garden"], category_source: "feed",
    price: 12, compare_at_price: 15, currency: "USD", image_url: `${BASE}/images/${sku.toLowerCase()}.jpg`,
    additional_images: [`${BASE}/images/${sku.toLowerCase()}-alt.jpg`], attributes: { color: "blue" }, highlights: ["Synthetic highlight"],
    status: "active", first_seen: "2026-12-01", last_seen: "2026-12-20", updated_at: "2026-12-20",
  };
}

function stock(sku: string): SkuStockView {
  return { sku, title: `Demo ${sku}`, variant_title: null, category: "Garden", price: 12, stock_status: "in_stock",
    since: "2026-12-19", days_in_status: 2, online_rate_7d: 1, online_rate_30d: 0.9, history_30d: "i".repeat(30),
    changes_30d: 1, last_change: null, last_change_at: null };
}

function page(url: string): SeoPage {
  return { url, page_type: "product", status_code: 200, title: "Demo page", title_length: 9,
    meta_description: "Synthetic page", description_length: 14, h1: "Demo", h1_count: 1,
    canonical: url, canonical_status: "self", robots_meta: null, x_robots_tag: null, indexable: true,
    in_sitemap: true, google_indexed: false, index_checked_at: "2026-12-19", schema_types: ["Product"],
    word_count: 120, last_crawled: "2026-12-20" };
}

async function writeJsonl(projectPath: string, file: string, rows: readonly object[]): Promise<void> {
  const target = path.join(projectPath, file);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, rows.length ? `${rows.map((row) => JSON.stringify(row)).join("\n")}\n` : "", "utf8");
}

async function makeProject(layout: "legacy" | "workspace" = "legacy") {
  const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-operations-mcp-"));
  TEMP_DIRS.push(root);
  const projectPath = path.join(root, "synthetic-project");
  const paths = pathsFor(layout);
  await mkdir(path.join(projectPath, paths.index), { recursive: true });
  await writeFile(path.join(projectPath, paths.site), `${JSON.stringify({
    schema_version: "1.1", domain: "shop.example.test", base_url: `${BASE}/`, platform: "other", currency: "USD",
    locale: "en-US", timezone: "UTC", brand: { name: "Demo" }, sitemaps: [],
    crawl: { adapter: "gmc_feed", feed_url: [], rate_limit_ms: 0 }, categories: { mode: "feed" },
    integrations: { gsc: { property_site_url: `${BASE}/` } },
  })}\n`, "utf8");

  const productViews = [product("DEMO-A", "in_stock", 10, ["seed"]), product("DEMO-B", "out_of_stock", 30, ["shade"]), product("DEMO-C", "in_stock", 50, ["seed"])];
  await writeJsonl(projectPath, paths.productsView, productViews);
  await writeJsonl(projectPath, paths.skus, [skuRecord("DEMO-A"), skuRecord("DEMO-B"), skuRecord("DEMO-C")]);
  await writeJsonl(projectPath, paths.skuStockView, [stock("DEMO-A"), stock("DEMO-B"), stock("DEMO-C")]);
  await writeJsonl(projectPath, paths.inventoryLatest, [
    { sku: "DEMO-A", stock_status: "in_stock", qty: 2, since: "2026-12-19", checked_at: collectedAt },
    { sku: "DEMO-B", stock_status: "out_of_stock", qty: 0, since: "2026-12-18", checked_at: collectedAt },
    { sku: "DEMO-C", stock_status: "in_stock", qty: 1, since: "2026-12-19", checked_at: collectedAt },
  ]);
  const event: InventoryEvent = { date: "2026-12-19", sku: "DEMO-A", type: "restored_sku", from: "out_of_stock", to: "in_stock", category: "Garden", title: "Demo DEMO-A" };
  await writeJsonl(projectPath, path.join(paths.eventsDir, "2026-12.jsonl"), [event]);
  await writeJsonl(projectPath, paths.runs, [{ run_id: "demo-daily", job: "daily", started_at: "2026-12-20T08:00:00Z", finished_at: collectedAt, status: "ok" }]);

  const targetUrl = `${BASE}/products/demo-demo-a`;
  const seoPage = page(targetUrl);
  const seoIssue: SeoIssue = { url: targetUrl, rule: "title_too_short", severity: "high", status: "open",
    detail: "Synthetic title is short", first_seen: "2026-12-19", last_seen: "2026-12-20" };
  const seoLink: SeoLink = { from: `${BASE}/collections/demo`, to: targetUrl, anchor: "Demo product", to_type: "product" };
  await writeJsonl(projectPath, paths.seoPages, [seoPage]);
  await writeJsonl(projectPath, paths.seoIssues, [seoIssue]);
  await writeJsonl(projectPath, paths.seoLinks, [seoLink]);
  const blog = { url: `${BASE}/blog/demo-post`, slug: "demo-post", title: "Synthetic blog", published_at: "2026-12-10", updated_at: null,
    category: "Garden", author: null, tags: ["seed"], meta_description: null, word_count: 100, has_article_schema: true,
    primary_keyword: "demo seed", links_internal: [targetUrl], links_products: ["DEMO-A"], last_crawled: "2026-12-20" };
  await writeJsonl(projectPath, paths.blogIndex, [blog]);
  await writeJsonl(projectPath, paths.keywords, [{ keyword: "demo seed", target_url: targetUrl, role: "primary", intent: "commercial",
    cluster: "demo", status: "live", search_volume: 0, current_rank: null, updated_at: "2026-12-20", note: "PRIVATE NOTE" }]);
  const details: ProductDetails = { handle: "demo-demo-a", short_description: "Synthetic detail", highlights: ["Synthetic highlight"],
    specs: { material: "wood" }, rating: null, review_count: null, breadcrumbs: ["Garden"], gallery: [`${BASE}/images/demo-a-alt.jpg`],
    related_handles: [], badges: [], shipping_note: null, last_crawled: "2026-12-20" };
  await writeJsonl(projectPath, paths.productDetails, [details]);
  const campaign: EdmCampaign = { campaign_id: "demo-campaign", date: "2026-12-18", theme: "Synthetic theme", status: "sent",
    handles: ["demo-demo-a"], send_date: "2026-12-19", recipients: 0, open_rate: 0, click_rate: null, orders: 0, revenue: 0 };
  await writeJsonl(projectPath, paths.edmCampaigns, [campaign]);

  const analyticsPath = path.join(projectPath, paths.agentGa4Snapshot);
  await mkdir(path.dirname(analyticsPath), { recursive: true });
  await writeFile(analyticsPath, JSON.stringify({ version: 1, source: "ga4", site_url: `${BASE}/`, from: "2026-12-01", to: "2026-12-20",
    updated_at: collectedAt, totals: { sessions: 0, active_users: null, key_events: 1 },
    pages: [{ url: targetUrl, sessions: 0, active_users: null, key_events: 1 }] }), "utf8");
  await writeFile(path.join(projectPath, paths.agentGscSnapshot), JSON.stringify({ version: 1, source: "gsc", site_url: `${BASE}/`,
    from: "2026-12-01", to: "2026-12-20", updated_at: collectedAt,
    totals: { clicks: 0, impressions: 10, ctr: 0, position: 2 }, pages: [{ url: targetUrl, clicks: 0, impressions: 10, ctr: 0, position: 2 }] }), "utf8");
  await mkdir(path.dirname(path.join(projectPath, paths.gscSearchAnalytics)), { recursive: true });
  await writeFile(path.join(projectPath, paths.gscSearchAnalytics), JSON.stringify({ version: 1, rows: [
    { property: `${BASE}/`, date: "2026-12-19", page: targetUrl, query: "demo query", impressions: 10, clicks: 0, ctr: 0, position: 2, collected_at: collectedAt },
    { property: "https://other.example.test/", date: "2026-12-19", page: "https://other.example.test/product", query: "hidden query", impressions: 9, clicks: 1, ctr: 0.1, position: 3, collected_at: collectedAt },
    { property: `${BASE}/`, date: "2026-12-19", page: "https://other.example.test/leaked", query: "foreign URL", impressions: 9, clicks: 1, ctr: 0.1, position: 3, collected_at: collectedAt },
  ] }), "utf8");

  const findings = Array.from({ length: 6 }, (_, index) => ({ dedupe_key: `todo-${index + 1}`, rule_id: "synthetic_rule",
    subject: { kind: "product", key: `DEMO-${index + 1}` }, title: `Synthetic finding ${index + 1}`, severity: index === 0 ? "high" : "mid",
    sources: [{ path: "skus", record_key: `DEMO-${index + 1}`, collected_at: collectedAt }], first_seen_at: `2026-12-${String(10 + index).padStart(2, "0")}T00:00:00Z`,
    last_seen_at: collectedAt }));
  await writeJsonl(projectPath, paths.todos, findings);
  const todoStates = [
    { dedupe_key: "todo-1", status: "in_progress", note: "PRIVATE NOTE", updated_at: collectedAt },
    { dedupe_key: "todo-2", status: "open", note: null, deferred_until: "2026-12-30", defer_reason: "waiting", updated_at: collectedAt },
    { dedupe_key: "todo-3", status: "pending_review", note: null, updated_at: collectedAt },
  ];
  await writeJsonl(projectPath, paths.todoStates, todoStates);

  return { root, projectPath, paths, productViews, targetUrl };
}

function api(projectPath: string) {
  return createCoreService({ resolveProject: () => projectPath, deviceId: "synthetic-device", cacheDir: path.join(path.dirname(projectPath), "cache") });
}

afterEach(async () => {
  await Promise.all(TEMP_DIRS.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("operations MCP read projections", () => {
  it.each(["legacy", "workspace"] as const)("uses the %s data root and filters before paging", async (layout) => {
    const fixture = await makeProject(layout);
    const checkedAt = new Date().toISOString();
    await writeFile(path.join(fixture.projectPath, fixture.paths.skuTags), [
      CSV_HEADERS.skuTagsV2.join(","),
      `DEMO-A,,,,,,,${checkedAt.slice(0, 10)},15`,
      `DEMO-C,,,1,,,,${checkedAt.slice(0, 10)},`,
      "",
    ].join("\n"), "utf8");
    await writeJsonl(fixture.projectPath, fixture.paths.inventoryLatest, [
      { sku: "DEMO-A", stock_status: "in_stock", qty: 2, since: "2026-12-19", checked_at: checkedAt },
      { sku: "DEMO-C", stock_status: "in_stock", qty: 1, since: "2026-12-19", checked_at: checkedAt },
    ]);
    const service = api(fixture.projectPath);
    const context: OperationsMcpContext = { projectPath: fixture.projectPath, erpSnapshot: {
      scope: { brand: "Demo", shop: "Synthetic", country: "US" }, synced_at: collectedAt, from: "2026-11-21", to: "2026-12-20",
      rows: [
        { sku: "DEMO-A", erp_sku: "ERP-A", sales_30d: 0, stock_status: "available", match: "matched" },
        { sku: "DEMO-B", erp_sku: null, sales_30d: null, stock_status: null, match: "unmatched" },
      ],
    } };

    const products = await readOperationsMcpTool(service, "fixture", "product_search", { stock: "in", price_min: 8, price_max: 15, page: 1, limit: 1 }, context);
    expect(products.data).toMatchObject({ total: 1, rows: [{ handle: "demo-demo-a", price_min: 10, stock_status: "in_stock" }] });
    const erp = await readOperationsMcpTool(service, "fixture", "erp_products", { match: "matched", page: 1, limit: 1 }, context);
    expect(erp.data).toMatchObject({ total: 1, rows: [{ sku: "DEMO-A", sales_30d: 0 }] });
    const changes = await readOperationsMcpTool(service, "fixture", "inventory_changes", { sku: "DEMO-A", from: "2026-12-19", to: "2026-12-20" }, context);
    expect(changes.data).toMatchObject({ total: 1, rows: [{ sku: "DEMO-A", type: "restored_sku" }] });
    const seo = await readOperationsMcpTool(service, "fixture", "seo_issues", { status: "open", severity: "high", url: fixture.targetUrl }, context);
    expect(seo.data).toMatchObject({ total: 1, rows: [{ rule: "title_too_short", status: "open" }] });
    const campaign = await readOperationsMcpTool(service, "fixture", "edm_history", { status: "sent", handle: "demo-demo-a", from: "2026-12-19", to: "2026-12-19" }, context);
    expect(campaign.data).toMatchObject({ total: 1, rows: [{ campaign_id: "demo-campaign", recipients: 0, revenue: 0 }] });
    const content = await readOperationsMcpTool(service, "fixture", "content_search", { kind: "keyword", q: "demo", url: fixture.targetUrl }, context);
    expect(content.data).toMatchObject({ total: 1, rows: [{ keyword: "demo seed", search_volume: 0 }] });
    const blogs = await readOperationsMcpTool(service, "fixture", "content_search", { q: "synthetic", url: `${BASE}/blog/demo-post` }, context);
    expect(blogs.data).toMatchObject({ total: 1, rows: [{ slug: "demo-post", has_article_schema: true }] });
    const edm = await readOperationsMcpTool(service, "fixture", "edm_candidates", { q: "DEMO-A", stock: "any", ready_only: false, page: 1, limit: 10 }, context);
    expect(edm.data).toMatchObject({ total: 1, rows: [{ sku: "DEMO-A", handle: "demo-demo-a", representative_sku: "DEMO-A", discount_tier: 15 }] });
    const allEdm = await readOperationsMcpTool(service, "fixture", "edm_candidates", { stock: "any", ready_only: false, page: 1, limit: 10 }, context);
    expect(allEdm.data).toMatchObject({ rows: expect.arrayContaining([
      expect.objectContaining({ sku: "DEMO-B", discount_tier: null }),
      expect.objectContaining({ sku: "DEMO-C", discount_tier: null, edm_ready: true, exclude_edm: true }),
    ]) });
    const readyEdm = await readOperationsMcpTool(service, "fixture", "edm_candidates", { stock: "any", ready_only: true, page: 1, limit: 10 }, context);
    expect(readyEdm.data).toMatchObject({ total: 1, rows: [expect.objectContaining({ sku: "DEMO-A", discount_tier: 15 })] });
    const overview = await readOperationsMcpTool(service, "fixture", "project_overview", {}, context);
    expect(overview.data).toMatchObject({ sync: { state: "ok" }, analytics: { ga4: { state: "ready", from: "2026-12-01" } } });
  });

  it("keeps GSC queries inside the selected property and returns exact same-site reports", async () => {
    const fixture = await makeProject();
    const service = api(fixture.projectPath);
    const context: OperationsMcpContext = { projectPath: fixture.projectPath, erpSnapshot: null };
    const queryRows = await readOperationsMcpTool(service, "fixture", "gsc_report", { view: "queries", query: "demo", url: fixture.targetUrl }, context);
    expect(queryRows.data).toMatchObject({ total: 1, rows: [{ query: "demo query", clicks: 0 }] });
    expect(JSON.stringify(queryRows)).not.toContain("hidden query");
    expect(JSON.stringify(queryRows)).not.toContain("foreign URL");
    const pageRows = await readOperationsMcpTool(service, "fixture", "gsc_report", { view: "pages", url: fixture.targetUrl }, context);
    expect(pageRows.data).toMatchObject({ totals: { clicks: 0, ctr: 0 }, total: 1, rows: [{ clicks: 0 }] });
    const ga4 = await readOperationsMcpTool(service, "fixture", "ga4_report", { url: fixture.targetUrl }, context);
    expect(ga4.data).toMatchObject({ totals: { sessions: 0, active_users: null }, total: 1, rows: [{ sessions: 0 }] });
    const outside = await readOperationsMcpTool(service, "fixture", "gsc_report", { view: "queries", url: "https://other.example.test/page" }, context);
    expect(outside.data).toBeNull();
    expect(outside.metadata.quality).toBe("unreliable");

    await writeFile(path.join(fixture.projectPath, fixture.paths.site), `${JSON.stringify({
      schema_version: "1.1", domain: "shop.example.test", base_url: `${BASE}/`, platform: "other", currency: "USD",
      locale: "en-US", timezone: "UTC", brand: { name: "Demo" }, sitemaps: [],
      crawl: { adapter: "gmc_feed", feed_url: [], rate_limit_ms: 0 }, categories: { mode: "feed" },
    })}\n`, "utf8");
    const pagesWithoutSelectedProperty = await readOperationsMcpTool(service, "fixture", "gsc_report", { view: "pages", url: fixture.targetUrl }, context);
    const queriesWithoutSelectedProperty = await readOperationsMcpTool(service, "fixture", "gsc_report", { view: "queries" }, context);
    expect(pagesWithoutSelectedProperty.data).toMatchObject({ source: "agent_snapshot", property: null, total: 1 });
    expect(queriesWithoutSelectedProperty.data).toBeNull();
  });

  it("returns deferred and pending-review todo states without writing manual decisions", async () => {
    const fixture = await makeProject();
    const service = api(fixture.projectPath);
    const context: OperationsMcpContext = { projectPath: fixture.projectPath, erpSnapshot: null };
    const statePath = path.join(fixture.projectPath, fixture.paths.todoStates);
    const before = await readFile(statePath, "utf8");
    const result = await readOperationsMcpTool(service, "fixture", "todo_brief", { period: "weekly" }, context);
    const after = await readFile(statePath, "utf8");
    expect(result.data).toMatchObject({
      period: "weekly", freshness: { realtime: false, scan_status: "not_checked" },
      counts: { by_status: { in_progress: 1, open: 3, pending_review: 1, deferred: 1 } },
      attention: [{ key: "todo-1", status: "in_progress" }, { key: "todo-4" }, { key: "todo-5" }, { key: "todo-6" }],
      pending_review: [{ key: "todo-3", status: "pending_review" }],
    });
    expect(JSON.stringify(result)).not.toContain("PRIVATE NOTE");
    expect(before).toBe(after);
  });

  it("enhances SKU and SEO briefs with local facts and exact URL associations", async () => {
    const fixture = await makeProject();
    const context: OperationsMcpContext = { projectPath: fixture.projectPath, erpSnapshot: {
      scope: { brand: "Demo", shop: "Synthetic", country: "US" }, synced_at: collectedAt, from: "2026-11-21", to: "2026-12-20",
      rows: [{ sku: "DEMO-A", erp_sku: "ERP-A", sales_30d: 0, stock_status: "available", match: "matched" }],
    } };
    const service = api(fixture.projectPath);
    const skuResult = await readOperationsMcpTool(service, "fixture", "product_sku_brief", { sku: "DEMO-A" }, context);
    expect(skuResult.data).toMatchObject({ sku: { attributes: { color: "blue" }, image_url: `${BASE}/images/demo-a.jpg` },
      product: { handle: "demo-demo-a", specs: { material: "wood" } }, erp: { erp_sku: "ERP-A", sales_30d: 0, match: "matched" } });
    const seoResult = await readOperationsMcpTool(service, "fixture", "seo_page_brief", { url: fixture.targetUrl }, context);
    expect(seoResult.data).toMatchObject({ page: { url: fixture.targetUrl, google_indexed: false },
      issues: [{ rule: "title_too_short", detail: "Synthetic title is short" }],
      analytics: { ga4: { row: { sessions: 0 } }, gsc: { row: { clicks: 0 } } },
      keywords: [{ keyword: "demo seed" }], related_content: [{ url: `${BASE}/blog/demo-post` }] });
    await writeFile(path.join(fixture.projectPath, fixture.paths.agentGa4Snapshot), JSON.stringify({ version: 1, source: "ga4",
      site_url: `${BASE}/`, from: "2026-12-01", to: "2026-12-20", updated_at: collectedAt,
      totals: { sessions: 0, active_users: null, key_events: 1 }, pages: [
        { url: fixture.targetUrl, sessions: 0, active_users: null, key_events: 1 },
        { url: fixture.targetUrl, sessions: 1, active_users: 1, key_events: 0 },
      ] }), "utf8");
    await writeFile(path.join(fixture.projectPath, fixture.paths.agentGscSnapshot), JSON.stringify({ version: 1, source: "gsc",
      site_url: `${BASE}/`, from: "2026-12-01", to: "2026-12-20", updated_at: collectedAt,
      totals: { clicks: 0, impressions: 10, ctr: 0, position: 2 }, pages: [
        { url: fixture.targetUrl, clicks: 0, impressions: 10, ctr: 0, position: 2 },
        { url: fixture.targetUrl, clicks: 1, impressions: 12, ctr: 0.1, position: 3 },
      ] }), "utf8");
    const ambiguousAnalytics = await readOperationsMcpTool(service, "fixture", "seo_page_brief", { url: fixture.targetUrl }, context);
    expect(ambiguousAnalytics.data).toMatchObject({ analytics: { ga4: { ambiguous: true, row: null }, gsc: { ambiguous: true, row: null } } });
    expect(JSON.stringify(skuResult)).not.toContain(fixture.projectPath);
    expect(JSON.stringify(seoResult)).not.toContain("PRIVATE NOTE");
  });
});
