import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CSV_HEADERS, pathsFor, type ProjectLayout, type SeoIssue, type SeoPage, type SiteConfig } from "@siteindex/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCoreService } from "../src/service";
import { listSeoPageRows } from "../src/seo/page-table";
import { runDesign } from "../src/jobs/design";
import { runWeekly } from "../src/jobs/weekly";
import { readJsonl } from "../src/io/jsonl";
import type { BrowserSession } from "../src/browser/automation";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return { ...actual, rename: vi.fn(actual.rename) };
});

const base = "https://example.test";
const day = "2026-12-08";
const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});

async function project(layout: ProjectLayout = "legacy") {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "siteindex-v0106-"));
  roots.push(root);
  const paths = pathsFor(layout);
  const config = JSON.parse(await fs.readFile("fixtures/inputs/site.json", "utf8")) as SiteConfig;
  Object.assign(config, { domain: "example.test", base_url: `${base}/`, timezone: "UTC", platform: "other",
    brand: { name: "Synthetic" }, seo: {}, categories: { mode: "feed" },
    sitemaps: [`${base}/sitemap.xml`], crawl: { adapter: "gmc_feed", feed_url: "", rate_limit_ms: 0 } });
  async function write(relative: string, content: string) {
    await fs.mkdir(path.dirname(path.join(root, relative)), { recursive: true });
    await fs.writeFile(path.join(root, relative), content);
  }
  const jsonl = (relative: string, rows: unknown[]) => write(relative, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
  await write(paths.site, JSON.stringify(config));
  const service = createCoreService({ resolveProject: () => root, cacheDir: path.join(root, "cache"), deviceId: "synthetic-device" });
  return { root, paths, config, write, jsonl, service };
}

function page(slug: string, types: string[] = []): SeoPage {
  return { url: `${base}/${slug}`, page_type: "blog", status_code: 200, title: slug, title_length: slug.length,
    meta_description: null, description_length: 0, h1: null, h1_count: 0, canonical: null, canonical_status: "missing",
    robots_meta: null, x_robots_tag: null, indexable: true, in_sitemap: true, google_indexed: null,
    schema_types: types, word_count: null, last_crawled: day };
}
function issue(slug: string, rule: SeoIssue["rule"], severity: SeoIssue["severity"] = "high", status: SeoIssue["status"] = "open"): SeoIssue {
  return { url: `${base}/${slug}`, rule, severity, status, detail: rule, first_seen: day, last_seen: day };
}

describe("v0.10.6 SEO union and target scope", () => {
  it("unions only open issue URLs, deduplicates and paginates without inventing crawl/index facts", async () => {
    const p = await project();
    const issues = [issue("missing", "not_in_sitemap"), issue("missing", "desc_missing"),
      issue("indexed", "desc_missing"), issue("fixed", "title_missing", "mid", "fixed"),
      issue("ignored", "title_missing", "mid", "ignored")];
    await p.jsonl(p.paths.seoPages, [page("indexed")]);
    await p.jsonl(p.paths.seoIssues, issues);
    const result = await p.service.seo.listPageRows("test", { page: 1, pageSize: 1, filters: { rules: ["not_in_sitemap"] } });
    expect(result.total).toBe(1);
    expect(result.summary).toMatchObject({ open_pages: 2, unindexed_pages: 0 });
    expect(result.rows[0]).toMatchObject({ url: `${base}/missing`, unindexed: true, title: null,
      google_indexed: null, last_crawled: "", status_code: 0 });
    expect(await p.service.seo.getPage("test", `${base}/missing`)).toMatchObject({ unindexed: true });
    expect((await p.service.seo.listIssues("test", { page: 1, pageSize: 0, search: `${base}/missing` })).total).toBe(2);
    const all = await p.service.seo.listPageRows("test", { page: 1, pageSize: 0 });
    expect(all.total).toBe(2);
    expect(listSeoPageRows([], issues, { page: 1, pageSize: 0, filters: { indexed: "no" } }).total).toBe(0);
    expect(await readJsonl(path.join(p.root, p.paths.seoPages))).toHaveLength(1);
  });

  it("resolves filtered targets across pages; omitted/page_all retain all open targets and counts", async () => {
    const p = await project();
    const pages = [page("a"), page("b")];
    const issues = pages.flatMap((_, i) => [issue(i ? "b" : "a", "desc_missing"), issue(i ? "b" : "a", "title_missing", "mid")]);
    await p.jsonl(p.paths.seoPages, pages);
    await p.jsonl(p.paths.seoIssues, issues);
    const query = { page: 1, pageSize: 0, scope: "filtered" as const, filters: { rules: ["desc_missing" as const], severity: "high" as const } };
    const result = await p.service.seo.listPageRows("test", query);
    expect(result.rows.flatMap((row) => row.open_issue_targets)).toHaveLength(2);
    expect(result.rows[0]?.open_issue_counts).toEqual({ high: 1, mid: 1, low: 0 });
    for (const scope of [undefined, "page_all"] as const) {
      expect(listSeoPageRows(pages, issues, { ...query, scope }).rows[0]?.open_issue_targets).toHaveLength(2);
    }
    expect(listSeoPageRows(pages, issues, { ...query, filters: { rules: ["desc_missing"], severity: "mid" } }).total).toBe(0);
    expect(listSeoPageRows(pages, issues, { ...query, filters: {}, search: "title_missing" }).rows[0]?.open_issue_targets)
      .toEqual([{ url: `${base}/a`, rule: "title_missing" }]);
    expect(listSeoPageRows(pages, issues, { ...query, filters: {}, search: "/a" }).rows[0]?.open_issue_targets).toHaveLength(2);
    await p.service.seo.setIssueStatus("test", { targets: result.rows.flatMap((row) => row.open_issue_targets), status: "fixed" });
    const stored = await readJsonl(path.join(p.root, p.paths.seoIssues));
    expect(stored.filter((row) => row.rule === "title_missing").every((row) => row.status === "open")).toBe(true);
    expect(stored.filter((row) => row.rule === "desc_missing").every((row) => row.status === "fixed")).toBe(true);
  });
});

describe("v0.10.6 article Schema is independent from FAQ", () => {
  it("derives confirmed states from weekly SEO facts and leaves old unconfirmed data unknown", async () => {
    const p = await project();
    const cases = [
      { slug: "article", types: ["https://schema.org/Article"], faq: false, article: true },
      { slug: "faq", types: ["FAQPage"], faq: true, article: false },
      { slug: "both", types: ["BlogPosting", "FAQPage"], faq: true, article: true },
      { slug: "neither", types: [], faq: false, article: false },
      { slug: "news", types: ["NewsArticle"], faq: false, article: true },
    ];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      const body = url.endsWith("sitemap.xml")
        ? `<urlset>${cases.map((c) => `<url><loc>${base}/blog/${c.slug}</loc></url>`).join("")}</urlset>`
        : `<html><head><title>Sample</title><script type="application/ld+json">${JSON.stringify({ "@type": cases.find((c) => url.endsWith(c.slug))?.types ?? [] })}</script></head><body><article><h1>Sample</h1><p>Synthetic example article for regression testing.</p></article></body></html>`;
      return new Response(body, { status: 200, headers: { "content-type": url.endsWith(".xml") ? "application/xml" : "text/html" } });
    }));
    const weekly = await runWeekly(p.root, p.config, { date: day });
    expect(weekly.counts.blog, JSON.stringify(weekly)).toBe(cases.length);
    const stored = await readJsonl(path.join(p.root, p.paths.blogIndex));
    expect(stored).toHaveLength(cases.length);
    // New API facts do not change the persisted blog schema or golden serialization.
    expect(stored.every((row) => !Object.hasOwn(row, "has_article_schema"))).toBe(true);
    await p.jsonl(p.paths.blogIndex, [...stored, { ...stored[0], url: `${base}/old`, slug: "old", has_faq: true }]);
    const posts = await p.service.content.listBlog("test", { page: 1, pageSize: 0 });
    for (const c of cases) expect(posts.rows.find((row) => row.slug === c.slug)).toMatchObject({ has_faq: c.faq, has_article_schema: c.article });
    expect(posts.rows.find((row) => row.slug === "old")).not.toHaveProperty("has_article_schema");
    const missing = await p.service.content.listBlog("test", { page: 1, pageSize: 0, filters: { issue: "no_schema" } });
    expect(missing.rows.map((row) => row.slug).sort()).toEqual(["faq", "neither"]);
    const summary = await p.service.content.summary("test");
    expect(summary.kpis.find((kpi) => kpi.key === "no_schema")?.value).toBe("2");
  });
});

function browser(beforeShot: (image: string, count: number) => Promise<void> = async () => {}) : BrowserSession {
  let shots = 0;
  const sample = { variables: {}, colors: [], roles: {}, fonts: {}, scale: {}, spacing: [], radius: [], shadow: [],
    buttons: {}, components: {}, logo: null, favicon: null };
  return {
    newPage: async () => ({ goto: async () => {}, setViewportSize: async () => {},
      screenshot: async ({ path: image }) => { await beforeShot(image, ++shots); await fs.writeFile(image, "new-shot"); return Buffer.from("new-shot"); },
      evaluate: async <T>() => sample as T, locator: () => ({ innerText: async () => "", count: async () => 0 }), close: async () => {} }),
    close: async () => {},
  };
}

describe.each(["legacy", "workspace"] as const)("v0.10.6 design and validation (%s)", (layout) => {
  it("keeps old artifacts during collection, discards failed batches and removes stale screenshots on success", async () => {
    const p = await project(layout);
    await p.write(p.paths.designTokens, JSON.stringify({ extracted_at: "old" }));
    await p.write(p.paths.designBrand, "old-brand");
    await p.write(`${p.paths.designScreenshots}/product-1440.png`, "old-shot");
    const options = { projectPath: p.root, config: p.config, executablePath: "synthetic-browser", extractedAt: day };
    await expect(runDesign({ ...options, launchBrowser: async () => browser(async (_, count) => {
      expect((await p.service.design.get("test")).tokens?.extracted_at).toBe("old");
      if (count === 2) throw new Error("synthetic capture failure");
    }) })).rejects.toThrow("synthetic capture failure");
    expect(await fs.readFile(path.join(p.root, p.paths.designBrand), "utf8")).toBe("old-brand");
    expect(await fs.readFile(path.join(p.root, p.paths.designScreenshots, "product-1440.png"), "utf8")).toBe("old-shot");
    await runDesign({ ...options, launchBrowser: async () => browser() });
    const result = await p.service.design.get("test");
    expect(result.tokens?.extracted_at).toBe(day);
    expect(result.screenshots.map((shot) => shot.name)).toEqual(["home-1440.png", "home-390.png"]);
    expect(await fs.readFile(path.join(p.root, p.paths.designBrand), "utf8")).toContain(day);
    expect((await fs.readdir(path.join(p.root, p.paths.index))).some((name) => name.includes(".batch-"))).toBe(false);
  });

  it("rolls back the directory if publication fails", async () => {
    const p = await project(layout);
    await p.write(p.paths.designTokens, JSON.stringify({ extracted_at: "old" }));
    await p.write(p.paths.designBrand, "old-brand");
    await p.write(`${p.paths.designScreenshots}/old.png`, "old-shot");
    const rename = fs.rename;
    vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (path.basename(String(from)) === "next") {
        await expect(p.service.design.get("test")).rejects.toMatchObject({ code: "PROJECT_UNREADABLE" });
        throw new Error("synthetic publish failure");
      }
      return rename(from, to);
    });
    await expect(runDesign({ projectPath: p.root, config: p.config, executablePath: "synthetic-browser", launchBrowser: async () => browser() }))
      .rejects.toThrow("synthetic publish failure");
    expect((await p.service.design.get("test")).tokens?.extracted_at).toBe("old");
    expect(await fs.readFile(path.join(p.root, p.paths.designBrand), "utf8")).toBe("old-brand");
    expect(await fs.readFile(path.join(p.root, p.paths.designScreenshots, "old.png"), "utf8")).toBe("old-shot");
  });

  it("loads SKU references read-only, preserves full reports and rejects actual orphan references", async () => {
    const p = await project(layout);
    await p.jsonl(p.paths.skus, [{ sku: "S-1", product_id: "1", handle: "sample", title: "Sample", url: `${base}/sample`,
      category: "sample", category_source: "feed", price: 10, currency: "USD", status: "active", first_seen: day, last_seen: day, updated_at: day }]);
    await p.jsonl(p.paths.inventoryLatest, [{ sku: "S-1", stock_status: "in_stock", since: day, checked_at: `${day}T00:00:00Z` }]);
    await p.write(p.paths.skuMedia, `${CSV_HEADERS.skuMedia.join(",")}\nS-1,main,${base}/image.png,,cdn,100,100,${day}\n`);
    const full = await p.service.files.validate("test");
    const persisted = await fs.readFile(path.join(p.root, p.paths.validation));
    const skuBytes = await fs.readFile(path.join(p.root, p.paths.skus));
    for (const file of [p.paths.inventoryLatest, p.paths.skuMedia]) {
      const result = await p.service.files.validate("test", file);
      expect(result.files.every((check) => check.path === file)).toBe(true);
      expect(result.files.filter((check) => check.status === "error")).toEqual([]);
    }
    expect(await fs.readFile(path.join(p.root, p.paths.skus))).toEqual(skuBytes);
    expect(await fs.readFile(path.join(p.root, p.paths.validation))).toEqual(persisted);
    expect(await p.service.files.lastReport("test")).toEqual(full);
    await p.jsonl(p.paths.inventoryLatest, [{ sku: "MISSING", stock_status: "in_stock", since: day, checked_at: `${day}T00:00:00Z` }]);
    expect((await p.service.files.validate("test", p.paths.inventoryLatest)).files.some((check) => check.rule === "ref")).toBe(true);
  });

  it("returns the actual conflict copy and quarantine paths while preserving the original", async () => {
    const p = await project(layout);
    await p.jsonl(p.paths.seoPages, [page("sample")]);
    const original = await fs.readFile(path.join(p.root, p.paths.seoPages));
    const copy = p.paths.seoPages.replace("pages.jsonl", "pages (1).jsonl");
    await p.write(copy, "synthetic conflict");
    const check = (await p.service.files.validate("test", p.paths.seoPages)).files.find((row) => row.status === "conflict_copy");
    expect(check?.conflict_copy_path).toBe(copy);
    const repaired = await p.service.files.repair("test", check!.conflict_copy_path!, "delete_copy");
    expect(repaired.quarantine_path).toMatch(new RegExp(`^${p.paths.archiveDir}/quarantine/`));
    expect(repaired.conflict_copy_path).toBe(copy);
    expect(await fs.readFile(path.join(p.root, repaired.quarantine_path!), "utf8")).toBe("synthetic conflict");
    await expect(fs.stat(path.join(p.root, copy))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await fs.readFile(path.join(p.root, p.paths.seoPages))).toEqual(original);
    await expect(p.service.files.repair("test", p.paths.seoPages, "delete_copy")).rejects.toMatchObject({ code: "WRITE_FAILED" });
    await expect(p.service.files.repair("test", "../outside (1).jsonl", "delete_copy")).rejects.toMatchObject({ code: "PATH_OUTSIDE_PROJECT" });
  });
});
