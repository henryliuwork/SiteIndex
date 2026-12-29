import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CSV_HEADERS, PATHS, type EdmImageSource, type SiteConfig, type SkuRecord } from "@siteindex/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderEdm, resolveUtmCampaign } from "../src/edm-render";
import { resolveEdmImages } from "../src/edm/sku-index";
import { writeCsv } from "../src/io/csv";
import { runWeekly } from "../src/jobs/weekly";
import { buildContextBriefMarkdown, type ReadmeAutoContentInput } from "../src/readme";
import { createCoreService } from "../src/service";

const base = "https://shop.example.test";
const date = "2026-12-15";
const images = { feed: base + "/feed.jpg", manual: base + "/manual.jpg" };
const disabled = { enabled: false, time: "01:00" };
const site: SiteConfig = {
  schema_version: "1.1", domain: "shop.example.test", base_url: base, platform: "shopify",
  currency: "USD", locale: "en-US", timezone: "UTC", brand: { name: "Demo Shop" },
  sitemaps: [base + "/sitemap.xml", base + "/product_cat-sitemap.xml", base + "/post-sitemap.xml"],
  crawl: { adapter: "gmc_feed", feed_url: base + "/feed.xml", rate_limit_ms: 0 },
  categories: { mode: "url_rule", url_pattern: "/products/collections/{slug}" },
  sku_grouping: { enabled: true, rule: { type: "separator", value: "-" } },
  workspace_folders: [],
  schedule: {
    daily: disabled, weekly: disabled, monthly: disabled, validate: disabled, readme: disabled,
    options: { wake_to_run: false, run_if_missed: false, notify_on_failure: false, validate_after_sync: false },
  },
};
const item: SkuRecord = {
  sku: "DMBF101", product_id: "demo", handle: "demo", title: "Demo item", variant_title: null,
  url: base + "/item/demo", category: "demo", category_source: "feed", status: "active",
  price: 20, compare_at_price: null, currency: "USD", image_url: images.feed,
  first_seen: date, last_seen: date, updated_at: date,
};

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function project(config: SiteConfig, skus = [item]) {
  const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-settings-"));
  roots.push(root);
  const writeRows = async (relative: string, rows: readonly object[]) => {
    const target = path.join(root, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
  };
  await writeRows(PATHS.site, [config]);
  await writeRows(PATHS.skus, skus);
  return { root, writeRows };
}

describe("weekly product page setting", () => {
  it.each([false, true, undefined])("filters the sitemap queue before fetching when crawl_product_pages is %s", async (enabled) => {
    const config = { ...site, crawl: { ...site.crawl } };
    if (enabled !== undefined) config.crawl.crawl_product_pages = enabled;
    const { root } = await project(config);
    const products = ["/item/demo", "/Product/new", "/en/products/another"];
    const retained = ["/", "/products/collections/outdoors", "/products/category", "/products/story"];
    const maps = new Map([
      ["/sitemap.xml", ["/item/demo?utm_source=test", ...products.slice(1), ...retained.slice(0, 2)]],
      ["/product_cat-sitemap.xml", ["/products/category"]],
      ["/post-sitemap.xml", ["/products/story"]],
    ]);
    const requests: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      const route = new URL(url).pathname;
      const urls = maps.get(route);
      if (urls) return new Response("<urlset>" + urls.map((p) => `<url><loc>${base}${p}</loc></url>`).join("") + "</urlset>");
      requests.push(route);
      return new Response("<html><head><title>Demo</title></head><body><h1>Demo</h1></body></html>");
    });
    const expected = enabled === false ? retained : [...products, ...retained];
    const result = await runWeekly(root, config, { date, only: "pages" });
    expect(result).toMatchObject({ status: "ok", counts: { sitemap_urls: expected.length, crawled: expected.length } });
    expect(requests.sort()).toEqual(expected.sort());
  });
});

async function edmProject(edm: SiteConfig["edm"], family = false) {
  const skus = family ? ["RED", "BLUE"].map((color) => ({ ...item, sku: item.sku + "-" + color })) : [item];
  const { root, writeRows } = await project({ ...site, edm }, skus);
  const now = new Date().toISOString();
  const stock = skus.map(({ sku }) => ({ sku, title: item.title, price: item.price, stock_status: "in_stock", checked_at: now }));
  await writeRows(PATHS.skuStockView, stock);
  await writeRows(PATHS.inventoryLatest, stock);
  await writeRows(PATHS.productsView, [{
    ...item, skus: skus.map((row) => row.sku), categories: [item.category], tags: [], price_min: 20, price_max: 20,
    image_source: "feed", feed_image_url: images.feed, manual_image_url: images.manual, stock_status: "in_stock", exclude_edm: 0,
  }]);
  await writeRows(PATHS.runs, [{ job: "daily", status: "ok", started_at: now, finished_at: now }]);
  await writeRows(PATHS.edmCampaigns, []);
  await writeCsv(path.join(root, PATHS.skuTags), [], CSV_HEADERS.skuTagsV2, ["sku"]);
  const media = (family ? [item, ...skus] : skus).map(({ sku }) => ({
    sku, image_role: "main", image_url: images.manual, updated_at: date, image_source_preference: null,
  }));
  await writeCsv(path.join(root, PATHS.skuMedia), media, CSV_HEADERS.skuMediaV3, ["sku"]);
  const api = createCoreService({ resolveProject: () => root, deviceId: "demo", cacheDir: path.join(root, "cache") });
  return { root, api, writeRows };
}

describe("EDM default image priority", () => {
  it.each(["feed", "manual"] as const)("uses %s first unless the SKU explicitly selects the other source", async (first) => {
    const other = first === "feed" ? "manual" : "feed";
    const priority: EdmImageSource[] = [first, other];
    const catalog = new Map([[item.sku, item]]);
    const media = new Map([[item.sku, { image_url: images.manual }]]);
    expect(resolveEdmImages([item.sku], catalog, media).image_url).toBe(images.manual);
    expect(resolveEdmImages([item.sku], catalog, media, [], undefined, priority).image_url).toBe(images[first]);
    const explicit = new Map([[item.sku, { image_url: images.manual, image_source_preference: other }]]);
    expect(resolveEdmImages([item.sku], catalog, explicit, [], undefined, priority).image_url).toBe(images[other]);

    const { api } = await edmProject({ image_priority: priority });
    const check = async (source: EdmImageSource, preference: EdmImageSource | null) => {
      const list = await api.edm.listImages("demo", { page: 1, pageSize: 10 });
      expect(list.rows).toMatchObject([{ sku: item.sku, used: source, preferred_source: preference }]);
      const candidates = await api.edm.candidates("demo", { parent_only: false });
      expect(candidates.data?.rows).toMatchObject([{ sku: item.sku, image_source: source, image_url: images[source] }]);
      expect((await api.edm.renderIndex("demo")).content).toContain(images[source]);
    };
    await check(first, null);
    await expect(api.edm.setImageSource!("demo", item.sku, other)).resolves.toMatchObject({ used: other });
    await check(other, other);
  });

  it("keeps parent and child preferences independent with feed first", async () => {
    const { api } = await edmProject({ image_priority: ["feed", "manual"] }, true);
    const parents = async () => (await api.edm.candidates("demo", { parent_only: true })).data?.rows;
    expect(await parents()).toMatchObject([{ sku: item.sku, image_url: images.feed }]);
    await expect(api.edm.setImageSource!("demo", item.sku, "manual")).resolves.toMatchObject({ used: "manual" });
    expect(await parents()).toMatchObject([{ sku: item.sku, image_url: images.manual }]);
    const children = await api.edm.listImages("demo", { page: 1, pageSize: 10, filters: { parent_only: false } });
    expect(children.rows.map((row) => row.used)).toEqual(["feed", "feed"]);
  });
});

describe("EDM UTM campaign template", () => {
  it.each([
    [undefined, "2026-12-15-winter-sale"],
    ["{date}-{theme}", "2026-12-15-winter-sale"],
    ["promo_{campaign_id}", "promo_2026-12-15-winter-sale"],
    ["{theme}_{date}", "winter-sale_2026-12-15"],
  ])("renders template %s in logo, product and CTA links", async (template, expected) => {
    const { root, writeRows } = await edmProject(template ? { utm: { campaign_template: template } } : undefined);
    const campaign = "2026-12-15-winter-sale";
    await writeRows(path.join(campaign, "content.json"), [{
      subject: "Demo", headline: "Winter sale", products: [{ handle: item.handle }], cta_text: "Shop", cta_url: base,
    }]);
    const result = await renderEdm(root, campaign);
    expect(result.included).toBe(1);
    const html = await readFile(result.email_path, "utf8");
    const values = [...html.matchAll(/utm_campaign=([^&"]+)/g)].map((match) => match[1]);
    expect(values.length).toBeGreaterThanOrEqual(3);
    expect(new Set(values)).toEqual(new Set([expected]));
  });

  it("handles missing dates, repeated placeholders, empty templates and empty results", () => {
    expect(resolveUtmCampaign("sale", "{date}-{theme}")).toBe("sale");
    expect(resolveUtmCampaign("sale", "promo_{date}_{theme}_{theme}-{date}")).toBe("promo_sale_sale");
    expect(resolveUtmCampaign("sale", "{date}")).toBe("sale");
    expect(resolveUtmCampaign(date, "{theme}")).toBe(date);
    expect(resolveUtmCampaign("sale__id", "   ")).toBe("sale__id");
  });
});

describe("Agent context brief", () => {
  const input: ReadmeAutoContentInput = {
    site, asOf: date, activeSkus: 0, activeProducts: 0, categories: 0, blogPosts: 0,
    dailySummary: [], events: [], designTokens: null, runs: [],
  };

  it("includes brand terms and configured EDM settings in their respective sections", () => {
    const brief = buildContextBriefMarkdown({ ...input, site: {
      ...site, seo: { brand_terms: ["Demo Shop", "Demo"] },
      edm: {
        platform: "mailchimp", max_products: 5, image_priority: ["feed", "manual"],
        sender_name: "Demo Team", reply_to: "team@shop.example.test",
        utm: { source: "newsletter", medium: "email", campaign_template: "promo_{campaign_id}" },
      },
      integrations: { mailchimp: { audience: "demo-list" } },
    } });
    expect(brief.split("## 2.")[0]).toContain("- 品牌词 / 标题后缀：Demo Shop、Demo");
    const defaults = brief.split("## 6.")[1]?.split("## 7.")[0]?.split("\n")
      .find((line) => line.startsWith("- 发信与选品默认配置："));
    for (const value of ["mailchimp", "每封最多 5 款", "feed → manual", "newsletter/email", "promo_{campaign_id}",
      "Demo Team", "team@shop.example.test", "demo-list"]) expect(defaults).toContain(value);
  });

  it("omits blank values and supports an audience without EDM settings", () => {
    const brief = buildContextBriefMarkdown({ ...input, site: { ...site, seo: { brand_terms: [] },
      edm: { cooldown_days: 7, sender_name: "  ", utm: {} }, integrations: { mailchimp: { audience: " " } } } });
    expect(brief).not.toMatch(/品牌词 \/ 标题后缀|发信与选品默认配置/);
    expect(brief).toContain("冷却期规则：7 天");
    expect(buildContextBriefMarkdown({ ...input, site: { ...site, integrations: { mailchimp: { audience: "demo" } } } }))
      .toContain("- 发信与选品默认配置：默认受众 demo\n");
  });
});
