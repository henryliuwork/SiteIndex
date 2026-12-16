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
});
