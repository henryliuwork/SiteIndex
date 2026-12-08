import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CSV_HEADERS, PATHS, pathsFor, type ProductView, type ProjectLayout } from "@siteindex/shared";
import { renderEdm } from "../src";

const FIXTURE_PROJECT = path.resolve(process.cwd(), "fixtures/expected/project");
const INPUT_CONTENT = path.resolve(process.cwd(), "fixtures/inputs/edm/2026-10-20-halloween/content.json");
const EXPECTED_CAMPAIGN = path.join(FIXTURE_PROJECT, "edm/2026-10-20-halloween");
const TEMP_DIRS: string[] = [];

async function makeProject(layout: ProjectLayout = "legacy"): Promise<{ projectPath: string; campaignDir: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-edm-"));
  TEMP_DIRS.push(root);
  const projectPath = path.join(root, "project");
  const paths = pathsFor(layout);
  await mkdir(path.dirname(path.join(projectPath, paths.productsView)), { recursive: true });
  const campaignDir = path.join(projectPath, "edm/2026-10-20-halloween");
  await mkdir(campaignDir, { recursive: true });
  await cp(path.join(FIXTURE_PROJECT, PATHS.site), path.join(projectPath, paths.site));
  await cp(path.join(FIXTURE_PROJECT, PATHS.productsView), path.join(projectPath, paths.productsView));
  await cp(INPUT_CONTENT, path.join(campaignDir, "content.json"));
  // Seed source evidence for the frozen product snapshot; the expected HTML/JSON stays byte-identical.
  const products: ProductView[] = (await readFile(path.join(projectPath, paths.productsView), "utf8"))
    .trim().split("\n").map((line) => JSON.parse(line));
  const skus = products.flatMap((product) => product.skus.map((sku, index) => ({
    sku, product_id: product.product_id, handle: product.handle, title: product.title,
    url: product.url, category: product.category, price: index === 0 ? product.price_min : product.price_max,
    compare_at_price: product.compare_at_max, currency: product.currency, image_url: product.image_url,
    status: product.status,
  })));
  const stocks = products.flatMap((product) => product.skus.map((sku) => ({
    sku, title: product.title, price: product.price_min, stock_status: product.stock_status,
    checked_at: new Date().toISOString(),
  })));
  for (const [relative, rows] of [[paths.skus, skus], [paths.skuStockView, stocks], [paths.inventoryLatest, stocks], [paths.edmCampaigns, []]] as const) {
    await mkdir(path.dirname(path.join(projectPath, relative)), { recursive: true });
    await writeFile(path.join(projectPath, relative), rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
  }
  for (const [relative, headers] of [[paths.skuMedia, CSV_HEADERS.skuMediaV2], [paths.skuTags, CSV_HEADERS.skuTagsV2]] as const) {
    await mkdir(path.dirname(path.join(projectPath, relative)), { recursive: true });
    await writeFile(path.join(projectPath, relative), headers.join(",") + "\n");
  }
  return { projectPath, campaignDir };
}

afterEach(async () => {
  await Promise.all(TEMP_DIRS.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("EDM renderer", () => {
  it("matches the golden HTML and products JSON byte for byte and skips out-of-stock items", async () => {
    const { projectPath, campaignDir } = await makeProject();
    const result = await renderEdm(projectPath, "edm/2026-10-20-halloween");

    expect(result).toMatchObject({ campaign_id: "2026-10-20-halloween", included: 3 });
    expect(result.warnings).toEqual([
      "feeder-1: 当前 out_of_stock，已跳过（确需保留加 --allow-oos）",
    ]);
    expect(await readFile(path.join(campaignDir, "email.html"), "utf8"))
      .toBe(await readFile(path.join(EXPECTED_CAMPAIGN, "email.html"), "utf8"));
    expect(await readFile(path.join(campaignDir, "products.json"), "utf8"))
      .toBe(await readFile(path.join(EXPECTED_CAMPAIGN, "products.json"), "utf8"));
  }, 15_000);

  it("renders workspace projects from the workspace product view with identical fixture output", async () => {
    const { projectPath, campaignDir } = await makeProject("workspace");
    const paths = pathsFor("workspace");
    const result = await renderEdm(projectPath, "edm/2026-10-20-halloween");

    expect(result.included).toBe(3);
    expect(await readFile(path.join(campaignDir, "email.html"), "utf8"))
      .toBe(await readFile(path.join(EXPECTED_CAMPAIGN, "email.html"), "utf8"));
    expect(await readFile(path.join(campaignDir, "products.json"), "utf8"))
      .toBe(await readFile(path.join(EXPECTED_CAMPAIGN, "products.json"), "utf8"));
    await expect(readFile(path.join(projectPath, PATHS.productsView))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(path.join(projectPath, paths.productsView), "utf8"))
      .toBe(await readFile(path.join(FIXTURE_PROJECT, PATHS.productsView), "utf8"));
  }, 15_000);

  it("includes out-of-stock picks when explicitly allowed", async () => {
    const { projectPath, campaignDir } = await makeProject();
    const result = await renderEdm(projectPath, "edm/2026-10-20-halloween", { allowOos: true });
    const products = JSON.parse(await readFile(path.join(campaignDir, "products.json"), "utf8")) as {
      handle: string;
      stock_status: string;
    }[];

    expect(result.included).toBe(4);
    expect(products.find((product) => product.handle === "feeder-1")?.stock_status).toBe("out_of_stock");
    expect(result.warnings).toEqual([]);
  }, 15_000);
});
