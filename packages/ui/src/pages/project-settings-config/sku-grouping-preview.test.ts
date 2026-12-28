import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { SiteIndexApi, SkuGroupingPreview, SkuGroupingRule } from "@siteindex/shared";
import { expandExamples, parseExamplePaste } from "./sku-grouping-presets";
import { basisLabels, reasonItems, fetchSkuGroupingPreview, groupingMode, isSkuGroupingActive, skuGroupingPreviewQueryKey } from "./sku-grouping-preview";

const result: SkuGroupingPreview = {
  parents: 2,
  children: 5,
  samples: [{ parent: "DEMO001A", children: ["DEMO001A01", "DEMO001A02"] }],
  unmatched: 3,
  collisions: [{ parent: "DEMO002A", children: ["DEMO002A01", "DEMO002A02"] }],
};

describe("SKU 分组预览 IPC", () => {
  it("旧版返回四项，新增依据即使为零也保留", () => {
    expect(reasonItems({ rule: 1 })).toHaveLength(4);
    expect(reasonItems({ manual: 0, title_prefix: 2 }).map(item => item.label)).toEqual(Object.values(basisLabels));
    expect(reasonItems(undefined)).toEqual([]);
  });

  it("解析多种粘贴分隔符与单行多子项，跳过未填完整的编辑行", () => {
    expect(expandExamples([...parseExamplePaste("A\tA1\nB B1\nC -> C1\nD,D1\nE: E1, E2、E3 E4"), { parent: "", child: "X" }]))
      .toEqual(["A1", "B1", "C1", "D1", "E1", "E2", "E3", "E4"].map(child => ({ parent: child[0], child })));
    expect(() => parseExamplePaste("A A1\nB")).toThrow("第 2 行");
  });

  it("将项目与完整规则纳入查询 key", () => {
    const suffixRule: SkuGroupingRule = { type: "suffix", value: "-G" };
    const separatorRule: SkuGroupingRule = { type: "separator", value: "-" };

    expect(skuGroupingPreviewQueryKey("demo", suffixRule)).toEqual(["sku-grouping-preview", "demo", suffixRule]);
    expect(skuGroupingPreviewQueryKey("demo", suffixRule)).not.toEqual(skuGroupingPreviewQueryKey("demo", separatorRule));
    expect(skuGroupingPreviewQueryKey("other", suffixRule)).not.toEqual(skuGroupingPreviewQueryKey("demo", suffixRule));
  });

  it("直接返回 Core 对完整 SKU 集合的预览结果", async () => {
    const previewGrouping = vi.fn(async () => result);
    const api: Pick<SiteIndexApi, "sku"> = { sku: { previewGrouping } };
    const rule: SkuGroupingRule = { type: "regex", value: "^(.+?)\\d{1,3}$" };

    await expect(fetchSkuGroupingPreview(api, "demo", rule)).resolves.toBe(result);
    expect(previewGrouping).toHaveBeenCalledOnce();
    expect(previewGrouping).toHaveBeenCalledWith("demo", rule);
  });

  it("IPC 不可用时明确失败，不提供本地近似结果", async () => {
    const api: Pick<SiteIndexApi, "sku"> = {};

    await expect(fetchSkuGroupingPreview(api, "demo", { type: "separator", value: "-" }))
      .rejects.toThrow("当前运行环境未提供 SKU 分组预览 IPC");
  });

  it("识别方式优先，旧配置不补写模式", () => {
    const old = { enabled: true, rule: { type: "suffix", value: "-A" } } as const;
    expect(groupingMode(old)).toBe("rule");
    expect(groupingMode()).toBe("off");
    expect(isSkuGroupingActive({ ...old, mode: "off" })).toBe(false);
    expect(isSkuGroupingActive({ ...old, enabled: false, mode: "auto" })).toBe(true);
    expect(old).not.toHaveProperty("mode");
  });

  it("不同模式与补充规则独立缓存，仅缺少新接口时回退旧版", async () => {
    const previewGrouping = vi.fn(async () => result);
    const previewFamilies = vi.fn(async () => result);
    const config = { enabled: true, mode: "auto", rule: { type: "separator", value: "-" } } as const;
    const key = skuGroupingPreviewQueryKey("demo", config);
    expect(key).not.toEqual(skuGroupingPreviewQueryKey("demo", { ...config, mode: "rule" }));
    expect(key).not.toEqual(skuGroupingPreviewQueryKey("demo", { ...config, use_fallback_rule: true }));
    const api = { sku: { previewFamilies, previewGrouping } };
    await expect(fetchSkuGroupingPreview(api, "demo", config)).resolves.toBe(result);
    expect(previewFamilies).toHaveBeenCalledWith("demo", config);
    previewFamilies.mockRejectedValueOnce(new Error("获取失败"));
    await expect(fetchSkuGroupingPreview(api, "demo", config)).rejects.toThrow("获取失败");
    expect(previewGrouping).not.toHaveBeenCalled();
    await fetchSkuGroupingPreview({ sku: { previewGrouping } }, "demo", config);
    expect(previewGrouping).toHaveBeenCalledWith("demo", config.rule);
  });

  it("设置页保存后失效项目预览，计算全部交给 IPC", () => {
    const source = readFileSync(new URL("../ProjectSettingsConfigPage.tsx", import.meta.url), "utf8");
    const editor = readFileSync(new URL("./sku-grouping-editor.tsx", import.meta.url), "utf8");
    expect(source).toContain('queryClient.invalidateQueries({ queryKey: ["sku-grouping-preview", id] })');
    expect(editor).toContain("fetchSkuGroupingPreview(api, id, grouping)");
    expect(editor).not.toMatch(/parentSkuForRule|previewSkuGroups|api.inventory.listSkus|pageSize:\s*100/);
  });
});
