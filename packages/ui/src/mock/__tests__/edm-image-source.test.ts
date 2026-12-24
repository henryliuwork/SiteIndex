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

  it("非兼容 webp 源图标记 used=none，拒绝切换为生效来源并在缺口与安全检查中标为 webp_only", async () => {
    const api = createMockApi();
    const initial = await api.edm.listImages("demo", { page: 1, pageSize: 100, filters: {} });
    const webpRow = initial.rows.find((item) => item.feed_image_url?.endsWith(".webp") && !item.manual_image_url);
    expect(webpRow).toMatchObject({ used: "none" });
    if (!webpRow || !api.edm.setImageSource || !api.edm.mediaGaps || !api.edm.campaignSafety) throw new Error("mock EDM 接口不可用");

    await expect(api.edm.setImageSource("demo", webpRow.sku, "feed")).rejects.toThrow("所选图片来源当前没有可用图片。");
    const gaps = await api.edm.mediaGaps("demo", { stock: "any", skus: [webpRow.sku] });
    expect(gaps.data?.rows).toEqual([expect.objectContaining({ sku: webpRow.sku, reason: "webp_only" })]);
    const safety = await api.edm.campaignSafety("demo", { campaign_date: "2026-10-22", skus: [webpRow.sku] });
    expect(safety.data?.findings).toEqual(expect.arrayContaining([expect.objectContaining({ sku: webpRow.sku, code: "webp_only" })]));
  });
});
