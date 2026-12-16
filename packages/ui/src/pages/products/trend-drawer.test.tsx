// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InventorySummary } from "@siteindex/shared";
import { InventoryTrendDrawer } from "./trend-drawer";

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe(): void {} unobserve(): void {} disconnect(): void {} });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function makeSummary(overrides: Partial<InventorySummary> = {}): InventorySummary {
  const dates = [
    "2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29",
    "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03",
  ];
  return {
    as_of: "2026-12-03",
    kpis: [],
    timezone: "UTC",
    uncategorized: 3,
    category_source: "manual",
    category_rates: [
      { category: "bird-feeders", total: 30, rate: 0.5, watched: true, manual: true },
      { category: "bird-houses", total: 30, rate: 0.8, watched: false, manual: true },
    ],
    trend: {
      dates,
      series: [
        // 末端单日断崖：12-02 为 0.90 -> 12-03 跌至 0.50（较 7 天前 -40pp）
        { category: "bird-feeders", rates: [0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 0.5] },
        { category: "bird-houses", rates: [0.7, 0.7, 0.75, 0.75, 0.75, 0.8, 0.8, 0.8] },
      ],
    },
    today: [
      { type: "oos", sku: "DEMO-001", title: "虚构喂鸟器一号长名称用于验证两行折行不截断", detail: "库存变为缺货" },
      { type: "restock", sku: "DEMO-002", title: "虚构喂鸟器二号", detail: "重新到货" },
      { type: "price", sku: "DEMO-003", title: "虚构鸟屋三号", detail: "$39.99 → $34.99" },
      { type: "new", sku: "DEMO-004", title: "虚构新品四号", detail: "首次出现" },
      { type: "removed", sku: "DEMO-005", title: "虚构下架五号", detail: "已下架" },
      { type: "feed_anomaly", sku: "DEMO-006", title: "虚构异常六号", detail: "Feed 缺失" },
    ],
    ...overrides,
  };
}

describe("InventoryTrendDrawer (v0.9.8 W3)", () => {
  it("按在线率升序展示分类表、较 7 天前变化(pp)、关注星标、未归类行与今日变化折叠", () => {
    render(
      <InventoryTrendDrawer
        open
        onOpenChange={vi.fn()}
        summary={makeSummary()}
        loading={false}
        error={null}
        onRetry={vi.fn()}
        project={undefined}
        range={30}
        onRangeChange={vi.fn()}
        selectedCategories={null}
        onSelectedCategoriesChange={vi.fn()}
        watchedCategories={[{ name: "喂鸟器", slug: "bird-feeders" }]}
        showDefaultCategories
        onShowDefaultCategories={vi.fn()}
        onManage={vi.fn()}
        onSelectCategory={vi.fn()}
      />,
    );

    const dialog = screen.getByRole("dialog", { name: /库存趋势与分类在线率/ });
    expect(screen.queryByRole("tooltip", { name: "库存趋势数据口径说明" })).toBeNull();
    // 吸顶工具条含周期 Segmented（7天/30天/90天）与设置关注分类
    expect(within(dialog).getByRole("group", { name: "在线率趋势周期" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "设置关注分类" })).toBeTruthy();

    // 分类表默认按在线率升序，含在线/总数、较 7 天前 pp 与关注星标（不含“关注”文字标签）
    const catTable = dialog.querySelector<HTMLTableElement>(".si-trend-category-table")!;
    const rows = within(catTable).getAllByRole("row").slice(1);
    expect(rows[0]?.textContent).toContain("喂鸟器");
    expect(rows[0]?.textContent).toContain("15 / 30");
    expect(rows[0]?.textContent).toContain("-40pp");
    expect(within(rows[0]!).getByLabelText("已关注分类")).toBeTruthy();
    expect(rows[1]?.textContent).toContain("bird-houses");
    expect(rows[1]?.textContent).toContain("+10pp");
    expect(rows[2]?.textContent).toContain("未归类");

    // 今日变化超过 5 条默认折叠为 5 条，点击展开显示第 6 条
    expect(within(dialog).getByText("DEMO-005")).toBeTruthy();
    expect(within(dialog).queryByText("DEMO-006")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "展开全部 6 条" }));
    expect(within(dialog).getByText("DEMO-006")).toBeTruthy();
  });

  it("未归类数为 0 时不显示未归类行", () => {
    render(
      <InventoryTrendDrawer
        open
        onOpenChange={vi.fn()}
        summary={makeSummary({ uncategorized: 0 })}
        loading={false}
        error={null}
        onRetry={vi.fn()}
        project={undefined}
        range={30}
        onRangeChange={vi.fn()}
        selectedCategories={null}
        onSelectedCategoriesChange={vi.fn()}
        watchedCategories={[]}
        showDefaultCategories
        onShowDefaultCategories={vi.fn()}
        onManage={vi.fn()}
        onSelectCategory={vi.fn()}
      />,
    );
    const dialog = screen.getByRole("dialog", { name: /库存趋势与分类在线率/ });
    expect(within(dialog).queryByText("未归类")).toBeNull();
  });

  it("关注分类筛选不丢失其余曲线的分类名称，且同值曲线用独立图例标识", () => {
    render(
      <InventoryTrendDrawer
        open
        onOpenChange={vi.fn()}
        summary={makeSummary({
          trend: { dates: ["2026-12-03"], series: [
            { category: "bird-feeders", rates: [0.7] },
            { category: "bird-houses", rates: [0.7] },
          ] },
        })}
        loading={false}
        error={null}
        onRetry={vi.fn()}
        project={undefined}
        range={30}
        onRangeChange={vi.fn()}
        selectedCategories={["bird-feeders", "bird-houses"]}
        onSelectedCategoriesChange={vi.fn()}
        watchedCategories={[{ name: "喂鸟器", slug: "bird-feeders" }]}
        categoryNames={{ "bird-houses": "鸟屋" }}
        showDefaultCategories={false}
        onShowDefaultCategories={vi.fn()}
        onManage={vi.fn()}
        onSelectCategory={vi.fn()}
      />,
    );
    const dialog = screen.getByRole("dialog", { name: /库存趋势与分类在线率/ });
    const legend = within(dialog).getByRole("list", { name: "趋势图例" });
    expect(legend.textContent).toContain("喂鸟器");
    expect(legend.textContent).toContain("鸟屋");
    expect(legend.textContent).not.toContain("bird-houses");
    expect(within(legend).getAllByText("70%")).toHaveLength(2);
  });

  it("选择 90 天时请求真实的 90 天范围", () => {
    const onRangeChange = vi.fn();
    render(
      <InventoryTrendDrawer
        open
        onOpenChange={vi.fn()}
        summary={makeSummary()}
        loading={false}
        error={null}
        onRetry={vi.fn()}
        project={undefined}
        range={30}
        onRangeChange={onRangeChange}
        selectedCategories={null}
        onSelectedCategoriesChange={vi.fn()}
        watchedCategories={[]}
        showDefaultCategories
        onShowDefaultCategories={vi.fn()}
        onManage={vi.fn()}
        onSelectCategory={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "90 天" }));
    expect(onRangeChange).toHaveBeenCalledWith(90);
  });
});
