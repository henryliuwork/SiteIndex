import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathsFor, type ErpRow } from "@siteindex/shared";
import { afterEach, describe, expect, it } from "vitest";
import { readErpSnapshot, saveErpSnapshot, type SaveErpSnapshotInput } from "../src/erp/snapshot";

const TEMP_DIRS: string[] = [];
const scope = { brand: "DEMO", shop: "DEMO-STORE", country: "US" };
const input: SaveErpSnapshotInput = {
  scope,
  from: "2026-11-16",
  to: "2026-12-16",
  synced_at: "2026-12-16T00:00:00Z",
  links: [
    { "渠道子SKU": "WEB-001", "乐薇子SKU": "ERP-001" },
    { "渠道子SKU": "WEB-001", "乐薇子SKU": "ERP-001" },
    { "渠道子SKU": "WEB-002", "乐薇子SKU": "ERP-001" },
    { "渠道子SKU": "WEB-003", "乐薇子SKU": "ERP-002" },
    { "渠道子SKU": "WEB-003", "乐薇子SKU": "ERP-003" },
    { "渠道子SKU": "WEB-005", "乐薇子SKU": "ERP-005" },
  ],
  sales: [
    { "乐薇子SKU": "ERP-001", "销量(合计)": 8 },
    { "乐薇子SKU": "ERP-002", "销量(合计)": 12 },
    { "乐薇子SKU": "ERP-003", "销量(合计)": 3 },
    { "乐薇子SKU": "ERP-005", "销量(合计)": 0 },
  ],
  stock: [
    { "乐薇子SKU": "ERP-001", "美国仓可售": "Available" },
    { "乐薇子SKU": "ERP-002", "美国仓可售": "Allocated" },
    { "乐薇子SKU": "ERP-003", "美国仓可售": "Unavailable" },
  ],
};

afterEach(async () => {
  await Promise.all(TEMP_DIRS.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function makeProject(layout: "legacy" | "workspace"): Promise<{ root: string; paths: ReturnType<typeof pathsFor> }> {
  const root = await mkdtemp(path.join(os.tmpdir(), `siteindex-erp-${layout}-`));
  TEMP_DIRS.push(root);
  const paths = pathsFor(layout);
  await mkdir(path.dirname(path.join(root, paths.site)), { recursive: true });
  await writeFile(path.join(root, paths.site), JSON.stringify({ domain: "example.test" }) + "\n");
  await mkdir(path.dirname(path.join(root, paths.skus)), { recursive: true });
  const skus = ["WEB-001", "WEB-002", "WEB-003", "WEB-004", "WEB-005", "WEB-REMOVED"]
    .map((sku) => JSON.stringify({ sku, status: sku === "WEB-REMOVED" ? "removed" : "active" })).join("\n");
  await writeFile(path.join(root, paths.skus), skus + "\n");
  return { root, paths };
}

describe("ERP snapshot Core IO", () => {
  it.each(["legacy", "workspace"] as const)("maps and atomically stores only active website SKUs in the %s layout", async (layout) => {
    const { root, paths } = await makeProject(layout);
    expect(await readErpSnapshot(root)).toBeNull();

    const snapshot = await saveErpSnapshot(root, input);
    const expected: ErpRow[] = [
      { sku: "WEB-001", erp_sku: "ERP-001", sales_30d: null, stock_status: "Available", match: "shared" },
      { sku: "WEB-002", erp_sku: "ERP-001", sales_30d: null, stock_status: "Available", match: "shared" },
      { sku: "WEB-003", erp_sku: null, sales_30d: null, stock_status: null, match: "ambiguous" },
      { sku: "WEB-004", erp_sku: null, sales_30d: null, stock_status: null, match: "unmatched" },
      { sku: "WEB-005", erp_sku: "ERP-005", sales_30d: 0, stock_status: null, match: "matched" },
    ];

    expect(snapshot.rows).toEqual(expected);
    expect(snapshot.scope).toEqual(scope);
    expect(await readErpSnapshot(root)).toEqual(snapshot);
    expect(JSON.parse(await readFile(path.join(root, paths.erpSnapshot), "utf8"))).toEqual(snapshot);
  });

  it("rejects incomplete mappings without replacing the last complete snapshot", async () => {
    const { root, paths } = await makeProject("legacy");
    await saveErpSnapshot(root, input);
    const file = path.join(root, paths.erpSnapshot);
    const previous = await readFile(file, "utf8");

    await expect(saveErpSnapshot(root, {
      ...input,
      links: [{ "渠道子SKU": "WEB-001" }],
    })).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    await expect(saveErpSnapshot(root, {
      ...input,
      scope: { ...scope, shop: " " },
    })).rejects.toMatchObject({ code: "CONFIG_INVALID" });

    expect(await readFile(file, "utf8")).toBe(previous);
  });

  it("ignores unlinked tab=all rows but rejects a table with mismatched columns", async () => {
    const { root } = await makeProject("legacy");
    const withUnlinkedRows = await saveErpSnapshot(root, {
      ...input,
      links: [
        ...input.links,
        { "渠道子SKU": "WEB-004", "乐薇子SKU": null },
        { "渠道子SKU": "", "乐薇子SKU": "ERP-UNLINKED" },
        { "渠道子SKU": null, "乐薇子SKU": null },
      ],
    });
    expect(withUnlinkedRows.rows.find((row) => row.sku === "WEB-004")).toMatchObject({
      erp_sku: null, sales_30d: null, match: "unmatched",
    });
    expect(withUnlinkedRows.rows).toHaveLength(5);
    await expect(saveErpSnapshot(root, { ...input, links: [{ unrelated: "wrong table" }] }))
      .rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });

  it("reports a corrupt existing snapshot instead of treating it as missing", async () => {
    const { root, paths } = await makeProject("workspace");
    const file = path.join(root, paths.erpSnapshot);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, "{\n", "utf8");

    await expect(readErpSnapshot(root)).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });
});
