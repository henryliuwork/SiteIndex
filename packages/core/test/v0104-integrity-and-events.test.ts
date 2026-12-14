import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CSV_HEADERS, pathsFor, type SiteConfig, type SkuRecord } from "@siteindex/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readCsv, writeCsv } from "../src/io/csv";
import { readJsonl, writeJsonl } from "../src/io/jsonl";
import { runWeekly } from "../src/jobs/weekly";
import { createCoreService } from "../src/service";
import { buildViews } from "../src/views/build";

const roots: string[] = [];
const paths = pathsFor("legacy");
const base = "https://shop.example.test";
const firstDay = "2026-12-07";
const secondDay = "2026-12-08";

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function sku(id: string): SkuRecord {
  return { sku: id, product_id: id, handle: id, title: id, variant_title: null,
    url: `${base}/products/${id}`, category: "test", category_source: "feed", price: 20,
    compare_at_price: null, currency: "USD", image_url: null, status: "active",
    first_seen: firstDay, last_seen: firstDay, updated_at: firstDay };
}

async function project() {
  const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-v0104-integrity-"));
  roots.push(root);
  const seed = JSON.parse(await readFile(path.resolve("fixtures/expected/project", paths.site), "utf8")) as SiteConfig;
  const config: SiteConfig = { ...seed, schema_version: "1.1", domain: "shop.example.test", base_url: base,
    platform: "other", timezone: "UTC", categories: { mode: "feed" }, sitemaps: [`${base}/sitemap.xml`],
    sku_grouping: { enabled: true, rule: { type: "regex", value: "^(.*)-\\d+$", parent_source: "auto" } },
    crawl: { ...seed.crawl, rate_limit_ms: 0, max_pages: 20 } };
  await mkdir(path.join(root, paths.index), { recursive: true });
  await writeFile(path.join(root, paths.site), JSON.stringify(config));
  const api = createCoreService({ resolveProject: () => root, deviceId: "synthetic-device", cacheDir: path.join(root, "cache") });
  return { root, config, api };
}

async function seedProducts(root: string, rows: SkuRecord[]) {
  await writeJsonl(path.join(root, paths.skus), rows as unknown as Record<string, unknown>[], "sku");
  await writeJsonl(path.join(root, paths.inventoryLatest), rows.filter((row) => row.status === "active").map((row) => ({
    sku: row.sku, stock_status: "in_stock", qty: null, since: firstDay, checked_at: `${firstDay}T08:00:00Z`,
  })), "inventory_latest");
  await writeJsonl(path.join(root, paths.runs), [{ run_id: "synthetic-daily", job: "daily", trigger: "manual",
    started_at: `${firstDay}T08:00:00Z`, finished_at: `${firstDay}T08:01:00Z`, status: "ok" }], "run_log");
  await buildViews(root, { date: firstDay });
}

describe("v0.10.4 integrity and events", () => {
  it("accepts superseded page records without invalidating SKU brief or family queries", async () => {
    const { root, api } = await project();
    await seedProducts(root, [sku("P-1"), sku("P-2"), {
      ...sku("OLD"), source: "page", status: "removed", removed_reason: "superseded_by_feed",
    }]);
    const brief = await api.products.skuBrief!("fixture", "P-1");
    expect(brief.data?.sku.sku).toBe("P-1");
    expect(brief.metadata).toMatchObject({ quality: "complete", missing_fields: [], anomalies: [] });
    const family = await api.products.groupFamily!("fixture", "P-1");
    expect(family.data).toMatchObject({ parent_sku: "P", child_skus: ["P-1", "P-2"] });
    expect(family.metadata).toMatchObject({ quality: "complete", missing_fields: [], anomalies: [] });
  });

  it("preserves V2 rows and real-parent child images, invalidating media IDs only for replaced URLs", async () => {
    const { root, api } = await project();
    await seedProducts(root, [sku("P"), sku("P-1"), sku("OTHER"), sku("NEW")]);
    const ledger = ["P", "P-1", "OTHER"].map((id, i) => ({ sku: id, image_role: "main",
      image_url: `${base}/${id}.jpg`, alt_text: `Image ${id}`, source: "wordpress",
      width: "800", height: "600", updated_at: firstDay, media_id: String(100 + i), source_hash: `hash-${id}` }));
    const mediaPath = path.join(root, paths.skuMedia);
    await writeCsv(mediaPath, ledger, CSV_HEADERS.skuMediaV2, ["sku", "image_role"]);
    const initial = await readCsv(mediaPath);
    await api.edm.setManualImage("fixture", "NEW", `${base}/new.jpg`);
    let saved = await readCsv(mediaPath);
    for (const row of initial) expect(saved.find((item) => item.sku === row.sku)).toMatchObject(row);
    expect((await readFile(mediaPath, "utf8")).split("\n")[0]).toBe(CSV_HEADERS.skuMediaV3.join(","));

    await api.edm.setManualImage("fixture", "P", `${base}/P.jpg`);
    expect((await readCsv(mediaPath)).find((row) => row.sku === "P")).toMatchObject({
      ...initial.find((row) => row.sku === "P"), image_source_preference: "manual", updated_at: expect.any(String),
    });
    const nonTargets = saved.filter((row) => row.sku !== "P");
    await api.edm.setManualImage("fixture", "P", `${base}/replacement.jpg`);
    saved = await readCsv(mediaPath);
    expect(saved.filter((row) => row.sku !== "P")).toEqual(nonTargets);
    expect(saved.find((row) => row.sku === "P")).toMatchObject({
      image_url: `${base}/replacement.jpg`, media_id: null, source_hash: null,
    });
    await api.edm.setManualImage("fixture", "P", null);
    saved = await readCsv(mediaPath);
    expect(saved.filter((row) => row.sku !== "P")).toEqual(nonTargets);
    expect(saved.find((row) => row.sku === "P")).toMatchObject({
      image_role: "main", image_url: null, source: null, image_source_preference: "feed",
    });
    expect((await readFile(mediaPath, "utf8")).split("\n")[0]).toBe(CSV_HEADERS.skuMediaV3.join(","));
  });

  it("records weekly stock changes, preserves past stock and immediately updates blog links", async () => {
    const { root, config } = await project();
    let availability = "InStock";
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.pathname === "/sitemap.xml") return new Response(`<urlset>
        <url><loc>${base}/products/PAGE</loc></url><url><loc>${base}/blog/story</loc></url></urlset>`,
      { headers: { "content-type": "application/xml" } });
      const isProduct = url.pathname === "/products/PAGE";
      const data = isProduct ? { "@type": "Product", name: "Page product", sku: "PAGE", category: "test",
        offers: { price: 20, priceCurrency: "USD", availability: `https://schema.org/${availability}` } }
        : { "@type": "BlogPosting", headline: "Story" };
      return new Response(`<html><head><title>Synthetic page</title>
        <script type="application/ld+json">${JSON.stringify(data)}</script></head>
        <body><main><h1>Synthetic page</h1><p>Test content.</p>
        <a href="${base}/products/PAGE">Product</a></main></body></html>`,
      { headers: { "content-type": "text/html" } });
    }));
    // 首次抓取前目录为空，分类步骤沿用原快照，下一次才有分类计数。
    expect(await runWeekly(root, config, { date: firstDay })).toMatchObject({
      status: "partial", errors: ["categories 结果为空，未覆盖现有数据。"],
    });
    await buildViews(root, { date: firstDay });
    expect((await readJsonl(path.join(root, paths.skus)))[0]).toMatchObject({ sku: "PAGE", source: "page" });
    expect((await readJsonl(path.join(root, paths.skuStockView)))[0]?.history_30d).toBe("-".repeat(29) + "i");
    const eventPath = path.join(root, paths.eventsDir, "2026-12.jsonl");
    expect(await readJsonl(eventPath)).toEqual([]);
    availability = "OutOfStock";
    expect((await runWeekly(root, config, { date: secondDay })).status).toBe("ok");
    const events = await readJsonl(eventPath);
    expect(events).toEqual([{ date: secondDay, sku: "PAGE", type: "stock_change", from: "in_stock",
      to: "out_of_stock", category: "uncategorized", title: "Page product" }]);
    expect((await readJsonl(path.join(root, paths.inventoryLatest)))[0]).toMatchObject({
      stock_status: "out_of_stock", since: secondDay, checked_at: expect.any(String),
    });
    expect((await readJsonl(path.join(root, paths.blogIndex)))[0]?.linked_out_of_stock).toEqual(["PAGE"]);
    await buildViews(root, { date: secondDay });
    expect((await readJsonl(path.join(root, paths.skuStockView)))[0]).toMatchObject({
      history_30d: "-".repeat(28) + "io", stock_status: "out_of_stock", changes_30d: 1,
    });
    await runWeekly(root, config, { date: secondDay });
    expect(await readJsonl(eventPath)).toEqual(events);
    // 模拟同日另一轮库存核验，沿用 daily 的 date/sku/type 去重主键。
    availability = "InStock";
    await runWeekly(root, config, { date: secondDay });
    expect(await readJsonl(eventPath)).toEqual(events);
    expect((await readJsonl(path.join(root, paths.blogIndex)))[0]?.linked_out_of_stock).toBeUndefined();
    availability = "OutOfStock";
    await runWeekly(root, config, { date: "2026-12-09" });
    availability = "InStock";
    await runWeekly(root, config, { date: "2026-12-10" });
    expect((await readJsonl(eventPath)).at(-1)).toMatchObject({
      date: "2026-12-10", from: "out_of_stock", to: "in_stock",
    });
  });
});
