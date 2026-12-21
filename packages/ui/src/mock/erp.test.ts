import { describe, expect, it } from "vitest";
import { createErpMock } from "./erp";

describe("ERP mock", () => {
  it("按项目隔离连接状态和合成快照", async () => {
    const erp = createErpMock();
    await erp.connect("demo", {
      endpoint: "https://erp.example.test/api",
      username: "synthetic-user",
      password: "synthetic-password",
      brand: "DEMO",
      shop: "DEMO-STORE",
      country: "US",
    });

    expect(await erp.status("demo")).toEqual({ connected: true, scope: { brand: "DEMO", shop: "DEMO-STORE", country: "US" } });
    expect(await erp.status("other")).toEqual({ connected: false });
    expect(await erp.snapshot("other")).toBeNull();
    expect((await erp.sync("demo")).rows).toHaveLength(4);
    expect(await erp.snapshot("other")).toBeNull();
  });

  it("仅保存当前范围可核实的未匹配确认，无法核实项保留待核对", async () => {
    const erp = createErpMock();
    const connection = { endpoint: "https://erp.example.test/api", username: "synthetic-user", password: "synthetic-password", brand: "DEMO", shop: "DEMO-STORE", country: "US" };
    await erp.connect("demo", connection);
    const scope = { brand: "DEMO", shop: "DEMO-STORE", country: "US" };
    const rejected = await erp.sync("demo", { scope, mappings: [{ website_sku: "SKU-002", erp_sku: "ERP-UNKNOWN" }] });
    expect(rejected.rows.find((row) => row.sku === "SKU-002")).toMatchObject({ match: "unmatched", mapping_confirmation: { status: "needs_review", reason: "source_unverifiable" } });
    const result = await erp.sync("demo", { scope, mappings: [{ website_sku: "SKU-002", erp_sku: "ERP-001" }] });
    const confirmed = result.rows.find((row) => row.sku === "SKU-002");
    expect(confirmed).toMatchObject({ erp_sku: "ERP-001", match: "shared", sales_30d: null, mapping_confirmation: { status: "confirmed" } });
    expect((await erp.sync("demo")).rows.find((row) => row.sku === "SKU-002")).toMatchObject({ erp_sku: "ERP-001", match: "shared", sales_30d: null, mapping_confirmation: { status: "confirmed" } });
  });
});
