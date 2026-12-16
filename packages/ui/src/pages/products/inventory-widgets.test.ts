import { afterEach, describe, expect, it, vi } from "vitest";
import { resetTestApiOverrides, setTestApiOverrides } from "../../api";
import { createMockApi } from "../../mock";
import { requestInventorySummary } from "./inventory-widgets";

afterEach(() => {
  resetTestApiOverrides();
  vi.restoreAllMocks();
});

describe("requestInventorySummary", () => {
  it("passes the supported real 90-day range through to inventory.summary", async () => {
    const mockApi = createMockApi();
    const summary = vi.spyOn(mockApi.inventory, "summary");
    setTestApiOverrides({ api: mockApi, isMockApi: false });

    await requestInventorySummary("demo", 90);

    expect(summary).toHaveBeenCalledWith("demo", 90);
  });
});
