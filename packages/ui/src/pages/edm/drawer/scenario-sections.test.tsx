// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { EdmCandidate, EdmCandidatesData, ScenarioQueryResult, ScenarioResultMetadata } from "@siteindex/shared";
import { resetTestApiOverrides, setTestApiOverrides } from "../../../api";
import { createMockApi } from "../../../mock";
import { EdmScenarioSections } from "./scenario-sections";

const metadata: ScenarioResultMetadata = {
  quality: "complete", sources: [{ kind: "skus", label: "商品索引" }],
  collected_at: "2026-12-08T00:00:00Z", missing_fields: [], anomalies: [],
};
const candidate: EdmCandidate = {
  sku: "DEMO-TRUST-001", title: "虚构商品", category: null, tags: [], stock_status: "in_stock",
  stock_checked_at: "2026-12-08T00:00:00Z", price: 30, compare_at_price: null, currency: "USD",
  image_url: "https://images.example.test/manual.jpg", image_source: "manual", priority: null,
  last_featured: null, exclude_edm: false, discount_tier: null, edm_ready: true, readiness_issues: [],
};
const clients: QueryClient[] = [];
afterEach(() => {
  cleanup();
  clients.splice(0).forEach((client) => client.clear());
  resetTestApiOverrides();
  vi.restoreAllMocks();
});

function mount(result: ScenarioQueryResult<EdmCandidatesData> = { data: { rows: [], total: 0 }, metadata }) {
  const api = createMockApi();
  api.edm.candidates = vi.fn(async () => result);
  api.edm.mediaGaps = vi.fn(async () => ({ data: result.data ? { rows: [], total: 0 } : null, metadata: result.metadata }));
  api.edm.campaignSafety = vi.fn(async () => ({ data: result.data ? {
    scope: "local_product_data" as const, status: "clear" as const, findings: [], checked_skus: [candidate.sku],
    campaign_date: "2026-12-08",
  } : null, metadata: result.metadata }));
  setTestApiOverrides({ api, isMockApi: true, apiErrorDetails: () => null });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  clients.push(client);
  render(<QueryClientProvider client={client}><EdmScenarioSections projectId="demo" selectedSkus={[candidate.sku]} /></QueryClientProvider>);
  return { client, api };
}

describe("EDM 场景数据可信度", () => {
  it.each(["候选清单", "缺图清单", "发送前安全检查"])("%s 的 data:null 显示不可用原因和来源，重试后恢复有效空结果", async (tab) => {
    const result = { data: null, metadata: { ...metadata, quality: "unreliable" as const,
      missing_fields: ["skus"], anomalies: [{ code: "SOURCE_INVALID", severity: "unreliable" as const, message: "商品索引损坏，无法读取" }],
    } };
    const { api } = mount(result);
    fireEvent.click(screen.getByRole("button", { name: tab }));
    expect(await screen.findByText("数据不可用")).toBeTruthy();
    expect(screen.getByText(/商品索引损坏，无法读取.*缺失字段：skus.*来源：商品索引/)).toBeTruthy();
    expect(screen.queryByText(/暂无符合条件|当前没有缺少|本地数据通过|未发现本地产品数据问题/)).toBeNull();
    if (tab === "候选清单") {
      vi.mocked(api.edm.candidates!).mockResolvedValue({ data: { rows: [], total: 0 }, metadata });
      fireEvent.click(screen.getByRole("button", { name: "重试" }));
      expect(await screen.findByText("暂无符合条件的候选 SKU。")).toBeTruthy();
    }
  });

  it.each(["partial", "unreliable"] as const)("metadata 为 %s 时，即使 data 是空列表也不展示成功空态或安全通过", async (quality) => {
    mount({ data: { rows: [], total: 0 }, metadata: { ...metadata, quality } });
    expect(await screen.findByText("数据暂不可信")).toBeTruthy();
    expect(screen.queryByText("暂无符合条件的候选 SKU。")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "缺图清单" }));
    expect(await screen.findByText("数据暂不可信")).toBeTruthy();
    expect(screen.queryByText("当前没有缺少 EDM 兼容图片的 SKU。")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "发送前安全检查" }));
    expect(await screen.findByText("数据暂不可信")).toBeTruthy();
    expect(screen.queryByText("本地数据通过")).toBeNull();
  });

  it("缺失字段或来源时，不能用 complete 标记掩盖不完整数据", async () => {
    mount({ data: { rows: [], total: 0 }, metadata: { ...metadata, sources: [], missing_fields: ["stock"] } });
    expect(await screen.findByText("数据暂不可信")).toBeTruthy();
    expect(screen.getByText(/缺失字段：stock.*缺少数据来源信息/)).toBeTruthy();
  });

  it("只有数据完整且成功的空列表显示无候选、无缺图", async () => {
    mount();
    expect(await screen.findByText("暂无符合条件的候选 SKU。")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "缺图清单" }));
    expect(await screen.findByText("当前没有缺少 EDM 兼容图片的 SKU。")).toBeTruthy();
  });

  it("安全检查重取中和失败后不保留旧通过结论", async () => {
    const { api, client } = mount();
    fireEvent.click(screen.getByRole("button", { name: "发送前安全检查" }));
    expect(await screen.findByText("本地数据通过")).toBeTruthy();
    let rejectRefresh: ((error: Error) => void) | undefined;
    vi.mocked(api.edm.campaignSafety!).mockImplementation(() => new Promise((_resolve, reject) => { rejectRefresh = reject; }));
    const refresh = client.invalidateQueries({ queryKey: ["edm", "scenario", "campaignSafety", "demo"] });
    expect(await screen.findByText("正在刷新检查结果…")).toBeTruthy();
    expect(screen.queryByText("本地数据通过")).toBeNull();
    rejectRefresh!(new Error("虚构读取失败"));
    await refresh;
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText("本地数据通过")).toBeNull();
    expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
  });

  it.each([0, null])("价格 %s 显示 —，不会显示零价，待补全与候选清单分开", async (price) => {
    const incomplete = { ...candidate, sku: "DEMO-INCOMPLETE", price, edm_ready: false,
      readiness_issues: ["missing_valid_price", "unknown_stock", "stale_stock", "missing_image"] };
    mount({ data: { rows: [candidate, incomplete], total: 2 }, metadata });
    const lists = await screen.findAllByRole("list", { name: "候选商品" });
    const ready = lists.find((list) => within(list).queryByText(/DEMO-TRUST-001/))!;
    const pending = lists.find((list) => within(list).queryByText(/DEMO-INCOMPLETE/))!;
    expect(within(ready).getByText("本地数据就绪")).toBeTruthy();
    expect(within(pending).getByText("—")).toBeTruthy();
    expect(within(pending).getByText(/待补全：缺少有效正价、库存未知、库存核验已过期、缺少有效首图/)).toBeTruthy();
    expect(within(pending).queryByText("本地数据就绪")).toBeNull();
    expect(pending.textContent).not.toMatch(/\b0\.00\b/);
  });

  it("家族优先显示有效正价区间、代表 SKU 与 Core 返回的手动首图", async () => {
    mount({ data: { rows: [{ ...candidate, price: 0, price_min: 30, price_max: 50, representative_sku: "DEMO-CHILD" }], total: 1 }, metadata });
    expect(await screen.findByText("30.00–50.00 USD")).toBeTruthy();
    expect(screen.getByText("DEMO-CHILD")).toBeTruthy();
    expect(screen.getByText("未分类")).toBeTruthy();
    expect(screen.getByText("手动首图")).toBeTruthy();
    expect(screen.getByRole("link", { name: "预览首图" }).getAttribute("href")).toBe(candidate.image_url);
  });

  it("旧结果缺少 edm_ready 时不推断为可发送", async () => {
    mount({ data: { rows: [{ ...candidate, edm_ready: undefined, readiness_issues: undefined }], total: 1 }, metadata });
    await waitFor(() => expect(screen.getByText(/缺少准入信息，需重新同步核验/)).toBeTruthy());
    expect(screen.queryByText("本地数据就绪")).toBeNull();
  });
});
