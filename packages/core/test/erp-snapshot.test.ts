import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathsFor, type ErpRow } from "@siteindex/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readErpSnapshot, saveErpSnapshot, type SaveErpSnapshotInput } from "../src/erp/snapshot";

const injectedSnapshotFailure = vi.hoisted(() => ({ target: null as string | null }));
vi.mock("../src/io/atomic-write", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/io/atomic-write")>();
  return {
    ...actual,
    atomicWrite: (...args: Parameters<typeof actual.atomicWrite>) => {
      if (injectedSnapshotFailure.target === args[0]) {
        injectedSnapshotFailure.target = null;
        throw new Error("Injected snapshot write failure");
      }
      return actual.atomicWrite(...args);
    },
  };
});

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

describe.each(["legacy", "workspace"] as const)("ERP mapping confirmations in the %s layout", (layout) => {
  it("persists confirmations per scope, reuses them, and does not carry them into another scope", async () => {
    const { root, paths } = await makeProject(layout);
    const confirmed = await saveErpSnapshot(root, {
      ...input,
      sales: [...input.sales, { "乐薇子SKU": "ERP-004", "销量(合计)": 6 }],
      stock: [...input.stock, { "乐薇子SKU": "ERP-004", "美国仓可售": "Available" }],
      confirmationBatch: { scope, mappings: [{ website_sku: "WEB-004", erp_sku: "ERP-004" }] },
    });
    expect(confirmed.rows.find((row) => row.sku === "WEB-004")).toMatchObject({
      erp_sku: "ERP-004", sales_30d: 6, match: "matched", mapping_confirmation: { status: "confirmed" },
    });
    expect(await readErpSnapshot(root)).toEqual(confirmed);
    expect(await readFile(path.join(root, paths.erpConfirmations), "utf8")).toContain('"website_sku": "WEB-004"');

    const otherScope = { ...scope, shop: "DEMO-OTHER-STORE" };
    const switched = await saveErpSnapshot(root, { ...input, scope: otherScope });
    expect(switched.rows.find((row) => row.sku === "WEB-004")).toMatchObject({
      erp_sku: null, match: "unmatched",
    });
    const returned = await saveErpSnapshot(root, {
      ...input,
      sales: [...input.sales, { "乐薇子SKU": "ERP-004", "销量(合计)": 6 }],
      stock: [...input.stock, { "乐薇子SKU": "ERP-004", "美国仓可售": "Available" }],
    });
    expect(returned.rows.find((row) => row.sku === "WEB-004")).toMatchObject({
      erp_sku: "ERP-004", match: "matched", sales_30d: 6, mapping_confirmation: { status: "confirmed" },
    });
  });

  it("marks new confirmations for linked SKUs as not_unmatched without overriding their source mapping", async () => {
    const { root, paths } = await makeProject(layout);
    const snapshot = await saveErpSnapshot(root, {
      ...input,
      confirmationBatch: { scope, mappings: [{ website_sku: "WEB-001", erp_sku: "ERP-005" }] },
    });
    expect(snapshot.rows.find((row) => row.sku === "WEB-001")).toMatchObject({
      erp_sku: "ERP-001", match: "shared", mapping_confirmation: { status: "needs_review", reason: "not_unmatched" },
    });
    await expect(readFile(path.join(root, paths.erpConfirmations), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("reuses saved confirmation but keeps a later authoritative mapping and reports the conflict", async () => {
    const { root, paths } = await makeProject(layout);
    await saveErpSnapshot(root, {
      ...input,
      confirmationBatch: { scope, mappings: [{ website_sku: "WEB-004", erp_sku: "ERP-005" }] },
    });
    const oldConfirmations = await readFile(path.join(root, paths.erpConfirmations), "utf8");
    const conflicted = await saveErpSnapshot(root, {
      ...input,
      links: [...input.links, { "渠道子SKU": "WEB-004", "乐薇子SKU": "ERP-006" }],
    });
    expect(conflicted.rows.find((row) => row.sku === "WEB-004")).toMatchObject({
      erp_sku: "ERP-006", match: "matched", mapping_confirmation: { status: "needs_review", reason: "source_conflict" },
    });
    expect(await readFile(path.join(root, paths.erpConfirmations), "utf8")).toBe(oldConfirmations);
  });

  it("marks missing source evidence for review and keeps shared sales unallocated", async () => {
    const { root } = await makeProject(layout);
    const unverifiable = await saveErpSnapshot(root, {
      ...input,
      confirmationBatch: { scope, mappings: [{ website_sku: "WEB-004", erp_sku: "ERP-UNKNOWN" }] },
    });
    expect(unverifiable.rows.find((row) => row.sku === "WEB-004")).toMatchObject({
      erp_sku: null, match: "unmatched", mapping_confirmation: { status: "needs_review", reason: "source_unverifiable" },
    });

    const shared = await saveErpSnapshot(root, {
      ...input,
      confirmationBatch: { scope, mappings: [{ website_sku: "WEB-004", erp_sku: "ERP-001" }] },
    });
    for (const sku of ["WEB-001", "WEB-002", "WEB-004"]) {
      expect(shared.rows.find((row) => row.sku === sku)).toMatchObject({ erp_sku: "ERP-001", sales_30d: null, match: "shared" });
    }
    expect(shared.rows.find((row) => row.sku === "WEB-004")?.mapping_confirmation).toEqual({ status: "confirmed" });
  });

  it("keeps the previous confirmation and snapshot when input validation fails", async () => {
    const { root, paths } = await makeProject(layout);
    await saveErpSnapshot(root, {
      ...input,
      confirmationBatch: { scope, mappings: [{ website_sku: "WEB-004", erp_sku: "ERP-005" }] },
    });
    const snapshotPath = path.join(root, paths.erpSnapshot);
    const confirmationPath = path.join(root, paths.erpConfirmations);
    const previousSnapshot = await readFile(snapshotPath, "utf8");
    const previousConfirmations = await readFile(confirmationPath, "utf8");

    await expect(saveErpSnapshot(root, {
      ...input,
      confirmationBatch: { scope: { ...scope, shop: "OTHER-STORE" }, mappings: [{ website_sku: "WEB-004", erp_sku: "ERP-006" }] },
      sales: [{ wrong_column: "ERP-006" }],
    })).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    await expect(saveErpSnapshot(root, {
      ...input,
      confirmationBatch: { scope, mappings: [{ website_sku: "WEB-004", erp_sku: "ERP-006" }] },
      sales: [{ wrong_column: "ERP-006" }],
    })).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    expect(await readFile(snapshotPath, "utf8")).toBe(previousSnapshot);
    expect(await readFile(confirmationPath, "utf8")).toBe(previousConfirmations);
  });

  it("rolls back a written confirmation when snapshot replacement fails", async () => {
    const { root, paths } = await makeProject(layout);
    const seedInput = {
      ...input,
      sales: [...input.sales, { "乐薇子SKU": "ERP-004", "销量(合计)": 6 }],
      confirmationBatch: { scope, mappings: [{ website_sku: "WEB-004", erp_sku: "ERP-004" }] },
    };
    await saveErpSnapshot(root, seedInput);
    const snapshotPath = path.join(root, paths.erpSnapshot);
    const confirmationPath = path.join(root, paths.erpConfirmations);
    const previousSnapshot = await readFile(snapshotPath, "utf8");
    const previousConfirmations = await readFile(confirmationPath, "utf8");

    injectedSnapshotFailure.target = snapshotPath;
    try {
      await expect(saveErpSnapshot(root, {
        ...seedInput,
        confirmationBatch: { scope, mappings: [{ website_sku: "WEB-004", erp_sku: "ERP-005" }] },
      })).rejects.toThrow("Injected snapshot write failure");
    } finally {
      injectedSnapshotFailure.target = null;
    }
    expect(await readFile(confirmationPath, "utf8")).toBe(previousConfirmations);
    expect(await readFile(snapshotPath, "utf8")).toBe(previousSnapshot);

    const firstSave = await makeProject(layout);
    const firstSnapshotPath = path.join(firstSave.root, firstSave.paths.erpSnapshot);
    injectedSnapshotFailure.target = firstSnapshotPath;
    try {
      await expect(saveErpSnapshot(firstSave.root, seedInput)).rejects.toThrow("Injected snapshot write failure");
    } finally {
      injectedSnapshotFailure.target = null;
    }
    await expect(readFile(path.join(firstSave.root, firstSave.paths.erpConfirmations), "utf8"))
      .rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(firstSnapshotPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });
});
