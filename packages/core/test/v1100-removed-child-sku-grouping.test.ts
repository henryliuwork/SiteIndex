import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PATHS, type ProjectId, type SiteConfig, type SkuRecord } from "@siteindex/shared";
import { createCoreService } from "../src";
import { buildViews } from "../src/views/build";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function makeSku(sku: string, overrides: Partial<SkuRecord> = {}): SkuRecord {
  return {
    sku,
    product_id: sku,
    handle: sku.toLowerCase(),
    title: `Demo Product ${sku}`,
    variant_title: sku.slice(-2),
    url: `https://demo.example.test/products/${sku.toLowerCase()}`,
    category: "outdoor",
    category_source: "feed",
    price: 39.99,
    compare_at_price: null,
    currency: "USD",
    image_url: `https://cdn.demo.example.test/${sku}.jpg`,
    first_seen: "2026-12-01",
    last_seen: "2026-12-29",
    updated_at: "2026-12-29",
    status: "active",
    source: "feed",
    ...overrides,
  };
}

async function setupProject(mode: "auto" | "rule", skus: SkuRecord[]) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "siteindex-v1100-removed-child-"));
  dirs.push(dir);
  await cp(path.resolve("fixtures/expected/project"), dir, { recursive: true });
  const sitePath = path.join(dir, PATHS.site);
  const site: SiteConfig = JSON.parse(await readFile(sitePath, "utf8"));
  await writeFile(sitePath, JSON.stringify({
    ...site,
    sku_grouping: {
      enabled: true,
      mode,
      use_fallback_rule: true,
      rule: { type: "regex", value: "^(.+CP)[-_]?([A-Za-z0-9]+)$", parent_source: "auto", case_insensitive: true },
    },
  }));
  const writeJsonl = (rel: string, rows: object[]) =>
    writeFile(path.join(dir, rel), rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
  await writeJsonl(PATHS.skus, skus);
  await writeJsonl(
    PATHS.inventoryLatest,
    skus.filter((row) => row.status === "active").map((row) => ({
      sku: row.sku,
      stock_status: "in_stock",
      qty: null,
      price: row.price,
      since: "2026-12-01",
      checked_at: "2026-12-29T08:00:00Z",
    })),
  );
  await buildViews(dir, { now: new Date("2026-12-29T08:00:00Z") });
  const service = createCoreService({ resolveProject: () => dir, deviceId: "demo", cacheDir: path.join(dir, "cache") });
  return { dir, service };
}

describe("v1.10.0 removed child SKU grouping", () => {
  it.each(["auto", "rule"] as const)(
    "folds removed child SKUs into their parent drawer without listing them as standalone rows (%s mode)",
    async (mode) => {
      const skus: SkuRecord[] = [
        makeSku("DEMO1223CP01", { status: "active", variant_title: "Red" }),
        makeSku("DEMO1223CP02", { status: "removed", removed_reason: "feed_absent_404", variant_title: "Blue" }),
        makeSku("DEMO9000CP01", { status: "removed", removed_reason: "feed_absent_aged", variant_title: "Small" }),
        makeSku("DEMO9000CP02", { status: "removed", removed_reason: "feed_absent_404", variant_title: "Large" }),
        makeSku("SOLO-001", { status: "removed", removed_reason: "feed_absent_404", variant_title: null }),
        makeSku("DEMO1223CP99", { status: "removed", removed_reason: "superseded_by_feed", source: "page" }),
      ];
      const { service } = await setupProject(mode, skus);

      const parentOnly = await service.products.list("demo" as ProjectId, { page: 1, pageSize: 0, filters: { parent_only: true } });
      expect(parentOnly.rows.map((row) => [row.product_id, row.row_kind, row.status])).toEqual([
        ["DEMO1223CP", "parent", "active"],
        ["DEMO9000CP", "parent", "removed"],
        ["SOLO-001", "single", "removed"],
      ]);
      // Active parent metrics remain purely active
      const activeParent = parentOnly.rows.find((row) => row.product_id === "DEMO1223CP")!;
      expect(activeParent.variant_count).toBe(1);
      expect(activeParent.in_stock_variants).toBe(1);

      // Opening the active parent drawer includes both the active child and the removed child (excluding superseded_by_feed)
      const activeDetail = await service.products.get("demo" as ProjectId, activeParent.handle);
      expect(activeDetail.skus.map((sku) => [sku.sku, sku.status, sku.removed_reason ?? null])).toEqual([
        ["DEMO1223CP01", "active", null],
        ["DEMO1223CP02", "removed", "feed_absent_404"],
      ]);
      expect((activeDetail.variants ?? []).map((v) => v.sku)).toEqual(["DEMO1223CP01"]);

      // Opening the all-removed parent drawer lists both removed children
      const removedParent = parentOnly.rows.find((row) => row.product_id === "DEMO9000CP")!;
      const removedDetail = await service.products.get("demo" as ProjectId, removedParent.handle);
      expect(removedDetail.skus.map((sku) => [sku.sku, sku.status])).toEqual([
        ["DEMO9000CP01", "removed"],
        ["DEMO9000CP02", "removed"],
      ]);

      // Flat child view marks removed child SKUs as child with parent_sku
      const flat = await service.products.list("demo" as ProjectId, { page: 1, pageSize: 0, filters: {} });
      expect(flat.rows.find((row) => row.product_id === "DEMO1223CP02")).toMatchObject({
        row_kind: "child",
        parent_sku: "DEMO1223CP",
      });
    },
  );
});
