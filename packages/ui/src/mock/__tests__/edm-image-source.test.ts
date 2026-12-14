// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { createMockApi } from "../index";

beforeEach(() => localStorage.clear());

describe("EDM 图片来源 mock", () => {
  it("保存来源偏好并在重新创建 API 后保留；手动首图保存与清空按契约切换", async () => {
    const firstApi = createMockApi();
    const initial = await firstApi.edm.listImages("demo", { page: 1, pageSize: 100, filters: {} });
    const row = initial.rows.find((item) => item.feed_image_url);
    expect(row).toBeTruthy();
    if (!row || !firstApi.edm.setImageSource) throw new Error("mock 图片来源接口不可用");

    const selectedFeed = await firstApi.edm.setImageSource("demo", row.sku, "feed");
    expect(selectedFeed).toMatchObject({ used: "feed", preferred_source: "feed" });
    const reloadedApi = createMockApi();
    const reloaded = await reloadedApi.edm.listImages("demo", { page: 1, pageSize: 100, filters: {} });
    expect(reloaded.rows.find((item) => item.sku === row.sku)).toMatchObject({ used: "feed", preferred_source: "feed" });

    const manual = await reloadedApi.edm.setManualImage("demo", row.sku, "https://images.example.test/demo/manual-new.jpg");
    expect(manual).toMatchObject({ used: "manual", preferred_source: "manual" });
    const cleared = await reloadedApi.edm.setManualImage("demo", row.sku, null);
    expect(cleared).toMatchObject({ used: "feed", preferred_source: null });
  });
});
