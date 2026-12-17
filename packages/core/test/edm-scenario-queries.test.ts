import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CSV_HEADERS, pathsFor, type ProjectLayout } from "@siteindex/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCoreService } from "../src/service";

const TEMP_DIRS: string[] = [];
const COLLECTED_AT = "2026-11-12T08:30:00.000Z";

interface SyntheticSku {
  sku: string;
  status?: "active" | "removed";
  category?: string;
  image_url?: string | null;
  currency?: string;
  handle?: string;
  url?: string;
}

interface SyntheticStock {
  sku: string;
  stock_status: "in_stock" | "out_of_stock" | "preorder" | "unknown";
}

interface SyntheticTag {
  sku: string;
  tags?: string | null;
  priority?: string | null;
  exclude_edm?: string | null;
  discount_tier?: string | null;
}

interface SyntheticMedia {
  sku: string;
  image_role: "main";
  image_url: string;
  image_source_preference?: "feed" | "manual" | null;
}

async function makeProject(layout: ProjectLayout = "legacy", options: { grouping?: boolean; timezone?: string } = {}) {
  const temp = await mkdtemp(path.join(os.tmpdir(), "siteindex-edm-scenarios-"));
  TEMP_DIRS.push(temp);
  const projectPath = path.join(temp, "synthetic-project");
  const paths = pathsFor(layout);
  await mkdir(path.join(projectPath, paths.index), { recursive: true });
  await writeFile(path.join(projectPath, paths.site), `${JSON.stringify({
    schema_version: "1.0",
    domain: "shop.example.test",
    currency: "USD",
    ...(options.timezone ? { timezone: options.timezone } : {}),
    edm: { cooldown_days: 21, image_priority: ["feed", "manual"], discount_tiers: [10] },
    ...(options.grouping ? { sku_grouping: { enabled: true, rule: { type: "separator", value: "-" } } } : {}),
  })}\n`, "utf8");
  return { projectPath, paths };
}

function sku(skuId: string, options: Omit<SyntheticSku, "sku"> = {}): Record<string, unknown> {
  return {
    sku: skuId,
    product_id: `product-${options.handle ?? skuId}`,
    handle: options.handle ?? `demo-${skuId.toLowerCase()}`,
    title: `Synthetic ${skuId}`,
    variant_title: null,
    url: options.url ?? `https://shop.example.test/products/${skuId.toLowerCase()}`,
    category: options.category ?? "Accessories",
    category_source: "feed",
    price: 20,
    compare_at_price: 25,
    currency: options.currency ?? "USD",
    image_url: options.image_url ?? null,
    status: options.status ?? "active",
  };
}

async function writeJsonl(projectPath: string, relative: string, rows: readonly object[]): Promise<void> {
  const target = path.join(projectPath, relative);
  await mkdir(path.dirname(target), { recursive: true });
  const text = rows.map((row) => JSON.stringify(row)).join("\n");
  await writeFile(target, text ? `${text}\n` : "", "utf8");
}

async function writeCsv(projectPath: string, relative: string, headers: readonly string[], rows: readonly Record<string, string | null>[]): Promise<void> {
  const target = path.join(projectPath, relative);
  await mkdir(path.dirname(target), { recursive: true });
  const lines = [headers.join(","), ...rows.map((row) => headers.map((header) => row[header] ?? "").join(","))];
  await writeFile(target, `${lines.join("\n")}\n`, "utf8");
}

async function populate(
  projectPath: string,
  paths: ReturnType<typeof pathsFor>,
  options: { skus: SyntheticSku[]; stock?: SyntheticStock[]; tags?: SyntheticTag[]; media?: SyntheticMedia[]; lastFeatured?: Record<string, string | null>; campaigns?: readonly Record<string, unknown>[] },
): Promise<void> {
  await Promise.all([
    writeJsonl(projectPath, paths.skus, options.skus.map(({ sku: skuId, ...overrides }) => sku(skuId, overrides))),
    writeJsonl(projectPath, paths.skuStockView, (options.stock ?? options.skus.map(({ sku: skuId }) => ({ sku: skuId, stock_status: "in_stock" as const }))).map((row) => ({
      sku: row.sku, title: `Synthetic ${row.sku}`, stock_status: row.stock_status, price: 20,
    }))),
    writeJsonl(projectPath, paths.inventoryLatest, (options.stock ?? options.skus.map((row) => ({ sku: row.sku, stock_status: "in_stock" }))).map((row) => ({
      ...row, checked_at: COLLECTED_AT,
    }))),
    writeJsonl(projectPath, paths.edmCampaigns, options.campaigns ?? options.skus.flatMap((row) => {
      const date = options.lastFeatured?.[row.sku];
      return date ? [{
        campaign_id: `synthetic-campaign-${row.sku}`,
        date,
        theme: "Synthetic campaign",
        status: "sent",
        handles: [row.handle ?? `demo-${row.sku.toLowerCase()}`],
      }] : [];
    })),
    writeJsonl(projectPath, paths.runs, [{
      run_id: "synthetic-daily", job: "daily", started_at: "2026-11-12T08:00:00.000Z",
      finished_at: COLLECTED_AT, status: "ok",
    }]),
    writeCsv(projectPath, paths.skuMedia,
      (options.media ?? []).some((row) => row.image_source_preference !== undefined) ? CSV_HEADERS.skuMediaV3 : CSV_HEADERS.skuMediaV2,
      (options.media ?? []).map((row) => ({
      sku: row.sku, image_role: row.image_role, image_url: row.image_url,
      alt_text: null, source: "cdn", width: null, height: null, updated_at: "2026-11-12",
      media_id: null, source_hash: null, image_source_preference: row.image_source_preference ?? null,
      }))),
    writeCsv(projectPath, paths.skuTags, CSV_HEADERS.skuTagsV2, (options.tags ?? []).map((row) => ({
      sku: row.sku, tags: row.tags ?? null, priority: row.priority ?? null,
      exclude_edm: row.exclude_edm ?? null, email_blurb: null, season: null, note: null,
      updated_at: "2026-11-12", discount_tier: row.discount_tier ?? null,
    }))),
  ]);
}

function service(projectPath: string) {
  return createCoreService({
    resolveProject: () => projectPath,
    deviceId: "synthetic-test-device",
    cacheDir: path.join(path.dirname(projectPath), "cache"),
  });
}

beforeEach(() => { vi.spyOn(Date, "now").mockReturnValue(Date.parse(COLLECTED_AT)); });

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(TEMP_DIRS.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("EDM scenario queries", () => {
  it.each(["legacy", "workspace"] as const)("returns filtered, stable factual candidates for the %s layout", async (layout) => {
    const { projectPath, paths } = await makeProject(layout);
    await populate(projectPath, paths, {
      skus: [
        { sku: "DEMO-A", image_url: "https://images.example.test/a.jpg", url: "https://shop.example.test/products/demo-a?utm_source=mail" },
        { sku: "DEMO-B", image_url: "https://images.example.test/b.jpg", category: "Accessories", url: "https://user:secret@shop.example.test/products/demo-b" },
        { sku: "DEMO-C", category: "Shoes", url: "" },
      ],
      stock: [
        { sku: "DEMO-A", stock_status: "in_stock" },
        { sku: "DEMO-B", stock_status: "out_of_stock" },
        { sku: "DEMO-C", stock_status: "in_stock" },
      ],
      tags: [
        { sku: "DEMO-A", tags: "Blue; SUMMER", priority: "4", discount_tier: "10" },
        { sku: "DEMO-B", tags: "blue" },
        { sku: "DEMO-C", tags: "summer", exclude_edm: "1" },
      ],
    });
    const edm = service(projectPath).edm;

    const defaults = await edm.candidates("synthetic", {});
    expect(defaults.data?.rows.map((row) => row.sku)).toEqual(["DEMO-A"]);
    expect(defaults.data?.total).toBe(1);
    expect(defaults.data?.rows[0]).toMatchObject({
      tags: ["blue", "summer"], stock_status: "in_stock", image_source: "feed", priority: 4, discount_tier: 10,
    });
    expect(defaults.metadata).toMatchObject({ collected_at: COLLECTED_AT, quality: "complete", missing_fields: [], anomalies: [] });

    const tagged = await edm.candidates("synthetic", { tag: " BLUE ", stock: "any", limit: 1 });
    expect(tagged.data).toMatchObject({ total: 2, rows: [{ sku: "DEMO-A" }] });
    expect(tagged.data?.rows[0]?.product_url).toBe("https://shop.example.test/products/demo-a");
    const allRows = await edm.candidates("synthetic", { stock: "any", parent_only: false, include_excluded: true });
    expect(allRows.data?.rows.map((row) => [row.sku, row.product_url])).toEqual([
      ["DEMO-A", "https://shop.example.test/products/demo-a"],
      ["DEMO-B", null],
      ["DEMO-C", null],
    ]);
    expect(JSON.stringify(allRows.data?.rows)).not.toContain("secret");
    const excluded = await edm.candidates("synthetic", { category: "shoes", include_excluded: true, stock: "any" });
    expect(excluded.data?.rows.map((row) => row.sku)).toEqual(["DEMO-C"]);
  });

  it("creates parent candidates only in the query view and retains ungrouped SKUs", async () => {
    const { projectPath, paths } = await makeProject("legacy", { grouping: true });
    await populate(projectPath, paths, {
      skus: [
        { sku: "DEMO-PARENT-RED", image_url: "https://images.example.test/one.jpg", handle: "demo-family" },
        { sku: "DEMO-PARENT-BLUE", image_url: "https://images.example.test/two.jpg", handle: "demo-family" },
        { sku: "DEMOSINGLE", image_url: "https://images.example.test/single.jpg" },
      ],
      stock: [
        { sku: "DEMO-PARENT-RED", stock_status: "in_stock" },
        { sku: "DEMO-PARENT-BLUE", stock_status: "out_of_stock" },
        { sku: "DEMOSINGLE", stock_status: "in_stock" },
      ],
      tags: [
        { sku: "DEMO-PARENT-RED", tags: "summer" },
        { sku: "DEMO-PARENT-BLUE", tags: "blue" },
      ],
    });
    const result = await service(projectPath).edm.candidates("synthetic", { parent_only: true, stock: "any" });
    expect(result.data?.rows.map((row) => row.sku)).toEqual(["DEMO-PARENT", "DEMOSINGLE"]);
    expect(result.data?.rows[0]).toMatchObject({ stock_status: "in_stock", price: 20, tags: ["blue", "summer"] });
  });

  it("uses a virtual parent's explicit image source consistently in image rows and candidates", async () => {
    const { projectPath, paths } = await makeProject("legacy", { grouping: true });
    await populate(projectPath, paths, {
      skus: [
        { sku: "DEMO-FAMILY-RED", image_url: "https://images.example.test/feed-red.jpg" },
        { sku: "DEMO-FAMILY-BLUE", image_url: "https://images.example.test/feed-blue.jpg" },
      ],
      stock: [
        { sku: "DEMO-FAMILY-RED", stock_status: "in_stock" },
        { sku: "DEMO-FAMILY-BLUE", stock_status: "out_of_stock" },
      ],
      media: [
        { sku: "DEMO-FAMILY-RED", image_role: "main", image_url: "https://images.example.test/manual-red.jpg" },
        { sku: "DEMO-FAMILY-BLUE", image_role: "main", image_url: "https://images.example.test/manual-blue.jpg" },
      ],
    });
    const edm = service(projectPath).edm;

    const selected = await edm.setImageSource("synthetic", "DEMO-FAMILY", "feed");
    expect(selected).toMatchObject({ sku: "DEMO-FAMILY", preferred_source: "feed", used: "feed",
      feed_image_url: "https://images.example.test/feed-red.jpg" });
    const imageRow = (await edm.listImages("synthetic", { page: 1, pageSize: 0, filters: { parent_only: true } }))
      .rows.find((row) => row.sku === "DEMO-FAMILY");
    const candidates = await edm.candidates("synthetic", { parent_only: true, stock: "any" });
    const candidate = candidates.data?.rows.find((row) => row.sku === "DEMO-FAMILY");
    expect(imageRow).toMatchObject({ used: "feed", preferred_source: "feed",
      feed_image_url: "https://images.example.test/feed-red.jpg" });
    expect(candidate).toMatchObject({ image_source: "feed", image_url: imageRow?.feed_image_url });
  });

  it.each([["legacy", "feed"], ["workspace", "feed"], ["legacy", "auto"], ["workspace", "auto"]] as const)("keeps a real parent once in %s/%s queries", async (layout, parent_source) => {
    const { projectPath, paths } = await makeProject(layout);
    await writeFile(path.join(projectPath, paths.site), JSON.stringify({
      schema_version: "1.0", domain: "shop.example.test", currency: "USD",
      edm: { cooldown_days: 21, image_priority: ["feed", "manual"], discount_tiers: [10] },
      sku_grouping: { enabled: true, rule: { type: "regex", value: "^(.*CP)\\d+$", parent_source } },
    }));
    await populate(projectPath, paths, {
      skus: [
        { sku: "DEMOCP", url: "https://shop.example.test/products/parent?utm_campaign=synthetic" },
        { sku: "DEMOCP01", image_url: "https://images.example.test/child.jpg", url: "https://shop.example.test/products/child" },
        { sku: "MISSINGCP01" },
      ],
      stock: [{ sku: "DEMOCP", stock_status: "out_of_stock" }, { sku: "DEMOCP01", stock_status: "in_stock" }, { sku: "MISSINGCP01", stock_status: "unknown" }],
    });
    const edm = service(projectPath).edm;
    const result = await edm.candidates("synthetic", { parent_only: true, stock: "any" });
    expect(result.data?.rows.map((row) => row.sku)).toEqual(["DEMOCP", parent_source === "auto" ? "MISSINGCP" : "MISSINGCP01"]);
    expect(result.data?.rows[0]).toMatchObject({
      stock_status: "in_stock", image_url: "https://images.example.test/child.jpg",
      product_url: "https://shop.example.test/products/parent",
    });
    const gaps = await edm.mediaGaps("synthetic", { parent_only: true, stock: "any" });
    expect(gaps.data?.rows.map((row) => row.sku)).toEqual([parent_source === "auto" ? "MISSINGCP" : "MISSINGCP01"]);
  });

  it("uses the known representative SKU page when a family has no public parent URL", async () => {
    const { projectPath, paths } = await makeProject("legacy", { grouping: true });
    await populate(projectPath, paths, {
      skus: [
        { sku: "DEMO-FAMILY-RED", url: "https://shop.example.test/products/red?utm_source=synthetic" },
        { sku: "DEMO-FAMILY-BLUE", url: "https://shop.example.test/products/blue" },
      ],
      stock: [
        { sku: "DEMO-FAMILY-RED", stock_status: "in_stock" },
        { sku: "DEMO-FAMILY-BLUE", stock_status: "out_of_stock" },
      ],
    });

    const result = await service(projectPath).edm.candidates("synthetic", { parent_only: true, stock: "any" });
    expect(result.data?.rows).toHaveLength(1);
    expect(result.data?.rows[0]).toMatchObject({
      sku: "DEMO-FAMILY",
      representative_sku: "DEMO-FAMILY-RED",
      product_url: "https://shop.example.test/products/red",
    });
  });

  it.each(["legacy", "workspace"] as const)("preserves case-insensitive real-parent grouping in %s EDM reads", async (layout) => {
    const { projectPath, paths } = await makeProject(layout);
    await writeFile(path.join(projectPath, paths.site), JSON.stringify({
      schema_version: "1.0", domain: "shop.example.test", currency: "USD",
      edm: { cooldown_days: 21, image_priority: ["feed", "manual"], discount_tiers: [10] },
      sku_grouping: { enabled: true, rule: {
        type: "regex", value: "^(.*cp)\\d+$", parent_source: "feed", case_insensitive: true,
      } },
    }));
    await populate(projectPath, paths, {
      skus: [{ sku: "demoCP" }, { sku: "DEMOCP01" }, { sku: "DEMO-SINGLE" }],
      stock: [
        { sku: "demoCP", stock_status: "out_of_stock" },
        { sku: "DEMOCP01", stock_status: "in_stock" },
        { sku: "DEMO-SINGLE", stock_status: "in_stock" },
      ],
    });

    const result = await service(projectPath).edm.candidates("synthetic", { parent_only: true, stock: "any" });
    expect(result.data?.rows.map((row) => row.sku)).toEqual(["DEMO-SINGLE", "demoCP"]);
    expect(result.data?.rows.find((row) => row.sku === "demoCP")).toMatchObject({ stock_status: "in_stock" });
  });

  it("reports absent and incompatible images without fetching or exposing unsafe URLs", async () => {
    const { projectPath, paths } = await makeProject();
    await populate(projectPath, paths, {
      skus: [
        { sku: "DEMO-WEBP", image_url: "https://images.example.test/webp.webp?utm_campaign=synthetic" },
        { sku: "DEMO-MISSING" },
        { sku: "DEMO-MANUAL", image_url: "https://user:secret@images.example.test/private.jpg" },
      ],
      media: [{ sku: "DEMO-MANUAL", image_role: "main", image_url: "https://images.example.test/manual.png" }],
    });
    const result = await service(projectPath).edm.mediaGaps("synthetic", { stock: "any" });
    expect(result.data?.rows).toEqual([
      {
        sku: "DEMO-MISSING", title: "Synthetic DEMO-MISSING", stock_status: "in_stock", reason: "missing",
        feed_image_url: null, manual_image_url: null,
      },
      {
        sku: "DEMO-WEBP", title: "Synthetic DEMO-WEBP", stock_status: "in_stock", reason: "webp_only",
        feed_image_url: "https://images.example.test/webp.webp", manual_image_url: null,
      },
    ]);
  });

  it("marks filtered unknown-stock SKUs as incomplete in candidate and media-gap metadata", async () => {
    const { projectPath, paths } = await makeProject();
    await populate(projectPath, paths, {
      skus: [
        { sku: "DEMO-STOCKED", image_url: "https://images.example.test/stocked.jpg" },
        { sku: "DEMO-STOCK-MISSING" },
      ],
      stock: [{ sku: "DEMO-STOCKED", stock_status: "in_stock" }],
    });
    const edm = service(projectPath).edm;

    const candidates = await edm.candidates("synthetic", {});
    expect(candidates.data?.rows.map((row) => row.sku)).toEqual(["DEMO-STOCKED"]);
    expect(candidates.metadata).toMatchObject({
      quality: "partial",
      missing_fields: ["views.sku_stock.sku"],
      anomalies: [expect.objectContaining({ code: "SKU_STOCK_MISSING", severity: "warning" })],
    });

    const mediaGaps = await edm.mediaGaps("synthetic", {});
    expect(mediaGaps.data).toEqual({ rows: [], total: 0 });
    expect(mediaGaps.metadata).toMatchObject({
      quality: "partial",
      missing_fields: ["views.sku_stock.sku"],
      anomalies: [expect.objectContaining({ code: "SKU_STOCK_MISSING", severity: "warning" })],
    });
  });

  it("reports local campaign blockers and warnings deterministically without sending", async () => {
    const { projectPath, paths } = await makeProject();
    await populate(projectPath, paths, {
      skus: [
        { sku: "DEMO-OK", image_url: "https://images.example.test/ok.jpg" },
        { sku: "DEMO-OOS" },
        { sku: "DEMO-WEBP", image_url: "https://images.example.test/webp.webp" },
        { sku: "DEMO-EUR", image_url: "https://images.example.test/eur.png", currency: "EUR" },
      ],
      stock: [
        { sku: "DEMO-OK", stock_status: "in_stock" },
        { sku: "DEMO-OOS", stock_status: "out_of_stock" },
        { sku: "DEMO-WEBP", stock_status: "in_stock" },
        { sku: "DEMO-EUR", stock_status: "in_stock" },
      ],
      tags: [
        { sku: "DEMO-OK", discount_tier: "10" },
        { sku: "DEMO-WEBP", exclude_edm: "1", discount_tier: "99" },
      ],
      lastFeatured: { "DEMO-WEBP": "2026-11-15" },
    });
    const result = await service(projectPath).edm.campaignSafety("synthetic", {
      campaign_date: "2026-11-30",
      skus: ["DEMO-OK", "DEMO-OOS", "DEMO-WEBP", "DEMO-EUR", "DEMO-OK", "DEMO-NOT-FOUND"],
    });
    expect(result.data?.status).toBe("blocked");
    expect(result.data?.checked_skus).toEqual(["DEMO-EUR", "DEMO-NOT-FOUND", "DEMO-OK", "DEMO-OOS", "DEMO-WEBP"]);
    expect(result.data?.findings.map(({ code, sku }) => [code, sku])).toEqual([
      ["cooldown_active", "DEMO-WEBP"],
      ["currency_mismatch", "DEMO-EUR"],
      ["discount_tier_invalid", "DEMO-WEBP"],
      ["duplicate_sku", "DEMO-OK"],
      ["excluded_from_edm", "DEMO-WEBP"],
      ["missing_image", "DEMO-OOS"],
      ["out_of_stock", "DEMO-OOS"],
      ["sku_not_found", "DEMO-NOT-FOUND"],
      ["webp_only", "DEMO-WEBP"],
    ]);
    expect(result.metadata.quality).toBe("complete");
  });

  it("counts a campaign only after it becomes sent and uses date when send_date is missing", async () => {
    const { projectPath, paths } = await makeProject();
    await populate(projectPath, paths, {
      skus: [{ sku: "DEMO-COOLDOWN", image_url: "https://images.example.test/cooldown.jpg" }],
      campaigns: [
        {
          campaign_id: "synthetic-lifecycle-campaign",
          date: "2026-11-10",
          send_date: null,
          theme: "Synthetic campaign",
          status: "draft",
          handles: ["demo-demo-cooldown"],
        },
      ],
    });

    const api = service(projectPath);
    const query = {
      campaign_date: "2026-11-30",
      skus: ["DEMO-COOLDOWN"],
    };
    const readCampaign = async (status: "draft" | "scheduled" | "sent") => {
      await writeJsonl(projectPath, paths.edmCampaigns, [{
        campaign_id: "synthetic-lifecycle-campaign", date: "2026-11-10", send_date: null,
        theme: "Synthetic campaign", status, handles: ["demo-demo-cooldown"],
      }]);
    };

    let candidates = await api.edm.candidates("synthetic", {});
    expect(candidates.data?.rows[0]?.last_featured).toBeNull();
    let result = await api.edm.campaignSafety("synthetic", query);
    expect(result.data?.findings).not.toContainEqual(expect.objectContaining({ code: "cooldown_active" }));

    await readCampaign("scheduled");
    candidates = await api.edm.candidates("synthetic", {});
    expect(candidates.data?.rows[0]?.last_featured).toBeNull();
    result = await api.edm.campaignSafety("synthetic", query);
    expect(result.data?.findings).not.toContainEqual(expect.objectContaining({ code: "cooldown_active" }));

    await readCampaign("sent");
    candidates = await api.edm.candidates("synthetic", {});
    expect(candidates.data?.rows[0]?.last_featured).toBe("2026-11-10");
    result = await api.edm.campaignSafety("synthetic", query);
    expect(result.data?.findings).toContainEqual(expect.objectContaining({ code: "cooldown_active", sku: "DEMO-COOLDOWN" }));

    await writeJsonl(projectPath, paths.edmCampaigns, [
      { campaign_id: "synthetic-lifecycle-campaign", date: "2026-11-10", send_date: null, theme: "Synthetic campaign", status: "sent", handles: ["demo-demo-cooldown"] },
      { campaign_id: "synthetic-send-date-priority", date: "2026-11-01", send_date: "2026-11-11", theme: "Synthetic campaign", status: "sent", handles: ["demo-demo-cooldown"] },
      { campaign_id: "synthetic-future-sent", date: "2026-11-01", send_date: "2026-12-10", theme: "Synthetic campaign", status: "sent", handles: ["demo-demo-cooldown"] },
    ]);
    candidates = await api.edm.candidates("synthetic", {});
    expect(candidates.data?.rows[0]?.last_featured).toBe("2026-11-11");

    result = await api.edm.campaignSafety("synthetic", query);
    expect(result.data?.findings).toContainEqual(expect.objectContaining({ code: "cooldown_active", sku: "DEMO-COOLDOWN" }));

    await writeJsonl(projectPath, paths.edmCampaigns, [
      { campaign_id: "synthetic-exact-boundary", date: "2026-11-09", send_date: null, theme: "Synthetic campaign", status: "sent", handles: ["demo-demo-cooldown"] },
    ]);
    result = await api.edm.campaignSafety("synthetic", query);
    expect(result.data?.findings).not.toContainEqual(expect.objectContaining({ code: "cooldown_active" }));

    const sitePath = path.join(projectPath, paths.site);
    const site = JSON.parse(await readFile(sitePath, "utf8")) as Record<string, unknown>;
    site.edm = { cooldown_days: 0, image_priority: ["feed", "manual"], discount_tiers: [10] };
    await writeFile(sitePath, `${JSON.stringify(site)}\n`, "utf8");
    await writeJsonl(projectPath, paths.edmCampaigns, [
      { campaign_id: "synthetic-zero-cooldown", date: "2026-11-30", send_date: null, theme: "Synthetic campaign", status: "sent", handles: ["demo-demo-cooldown"] },
    ]);
    result = await api.edm.campaignSafety("synthetic", query);
    expect(result.data?.findings).not.toContainEqual(expect.objectContaining({ code: "cooldown_active" }));
  });

  it("uses the project timezone for candidate and missing-image as-of dates", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-13T01:00:00.000Z"));
    const { projectPath, paths } = await makeProject("legacy", { timezone: "America/Los_Angeles" });
    await populate(projectPath, paths, {
      skus: [{ sku: "DEMO-TZ", handle: "demo-tz" }],
      campaigns: [
        { campaign_id: "synthetic-local-day", date: "2026-11-12", theme: "Synthetic campaign", status: "sent", handles: ["demo-tz"] },
        { campaign_id: "synthetic-utc-day", date: "2026-11-13", theme: "Synthetic campaign", status: "sent", handles: ["demo-tz"] },
      ],
    });

    const api = service(projectPath);
    const candidates = await api.edm.candidates("synthetic", { parent_only: false, stock: "any" });
    expect(candidates.data?.rows[0]?.last_featured).toBe("2026-11-12");
    const gaps = await api.edm.mediaGaps("synthetic", { parent_only: false });
    expect(gaps.data?.rows).toContainEqual(expect.objectContaining({ sku: "DEMO-TZ", reason: "missing" }));
  });

  it("does not claim a clear preflight when required indexed inputs are absent", async () => {
    const { projectPath, paths } = await makeProject();
    await writeJsonl(projectPath, paths.skus, [sku("DEMO-PARTIAL", { image_url: "https://images.example.test/partial.jpg" })]);
    const result = await service(projectPath).edm.campaignSafety("synthetic", { campaign_date: "2026-11-30", skus: ["DEMO-PARTIAL"] });
    expect(result.data?.status).toBe("needs_review");
    expect(result.data?.findings).toEqual([]);
    expect(result.metadata.quality).not.toBe("complete");
    expect(result.metadata.missing_fields).toEqual(expect.arrayContaining(["views.sku_stock", "logs.runs"]));
  });
});
