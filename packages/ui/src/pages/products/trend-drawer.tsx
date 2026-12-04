import { useMemo, useState } from "react";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { ChevronDown, Star } from "lucide-react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { HistoryRange, InventorySummary, ProjectSummary, WatchedCategory } from "@siteindex/shared";
import { isMockApi } from "../../api";
import { Button, Chip, Drawer, DrawerSection, DrawerState, InfoTooltip, Segmented } from "../../components";
import { selectInventoryCategoryRates } from "../inventory/categories";
import { DEFAULT_TREND_CATEGORY_LIMIT, MAX_TREND_CATEGORY_LIMIT, defaultTrendCategories, toggleTrendCategory } from "../inventory/trend";
import "./trend-drawer.css";

type TrendRangeOption = "7" | "30" | "90";

const LINE_COLORS = [
  "var(--color-chart-feeders)",
  "var(--color-chart-baths)",
  "var(--color-chart-houses)",
  "var(--color-info)",
  "var(--color-stock-preorder)",
];

function formatRate(value: number | null | undefined): string {
  return value === null || value === undefined ? "—" : `${Math.round(value * 100)}%`;
}

function platformName(project: ProjectSummary | undefined): string {
  const names: Record<ProjectSummary["platform"], string> = {
    magento: "Magento",
    wordpress: "WordPress",
    woocommerce: "WooCommerce",
    shopify: "Shopify",
    other: "其他平台",
  };
  return project ? names[project.platform] : "";
}

function categorySourceLabel(summary: InventorySummary, project: ProjectSummary | undefined): string {
  if (summary.category_source === "manual") return `手动配置${project ? `（${platformName(project)}）` : ""}`;
  if (summary.category_source === "feed") return "Feed 分类字段";
  return "URL 规则";
}

function formatDeltaPp(seriesRates: readonly (number | null)[] | undefined, datesCount: number): { text: string; tone: "ok" | "danger" | "neutral" } {
  if (!seriesRates || datesCount < 7) return { text: "—", tone: "neutral" };
  const latest = seriesRates[datesCount - 1];
  const prev7 = seriesRates[Math.max(0, datesCount - 7)];
  if (typeof latest !== "number" || typeof prev7 !== "number") return { text: "—", tone: "neutral" };
  const diff = Math.round((latest - prev7) * 100);
  if (diff > 0) return { text: `+${diff}pp`, tone: "ok" };
  if (diff < 0) return { text: `${diff}pp`, tone: "danger" };
  return { text: "0pp", tone: "neutral" };
}

function EndOfLineLabel({
  x,
  y,
  index,
  lastIndex,
  label,
  value,
  color,
}: {
  x?: number;
  y?: number;
  index?: number;
  lastIndex: number;
  label: string;
  value?: number | null;
  color: string;
}) {
  if (index !== lastIndex || typeof x !== "number" || typeof y !== "number" || typeof value !== "number") return null;
  const shortName = label.length > 12 ? `${label.slice(0, 11)}…` : label;
  return (
    <text x={x + 6} y={y + 4} fill={color} fontSize={11} fontWeight={600} fontFamily="var(--font-sans)">
      {shortName} {Math.round(value * 100)}%
    </text>
  );
}

interface TrendTooltipPayloadItem {
  dataKey?: string;
  name?: string;
  value?: number | null;
  color?: string;
}

function TrendTooltipContent({
  active,
  label,
  payload,
  countsByCategory,
}: {
  active?: boolean;
  label?: string;
  payload?: readonly TrendTooltipPayloadItem[];
  countsByCategory: Map<string, { inStock: number; total: number; label: string }>;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="si-trend-tooltip">
      <div className="si-trend-tooltip-date">日期 {label}</div>
      <div className="si-trend-tooltip-rows">
        {payload.map((entry) => {
          const cat = String(entry.dataKey ?? entry.name ?? "");
          const info = countsByCategory.get(cat);
          const rate = typeof entry.value === "number" ? entry.value : null;
          const estimatedInStock = info && rate !== null ? Math.round(rate * info.total) : info?.inStock;
          return (
            <div key={cat} className="si-trend-tooltip-row">
              <span className="si-trend-tooltip-name">
                <i style={{ backgroundColor: entry.color }} aria-hidden="true" />
                <span>{info?.label ?? cat}</span>
              </span>
              <span className="si-trend-tooltip-val">
                {formatRate(rate)}
                {info && info.total > 0 && typeof estimatedInStock === "number" && (
                  <small> ({estimatedInStock}/{info.total})</small>
                )}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export interface InventoryTrendDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  summary: InventorySummary | undefined;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  project: ProjectSummary | undefined;
  range: HistoryRange;
  onRangeChange: (range: HistoryRange) => void;
  selectedCategories: string[] | null;
  onSelectedCategoriesChange: (categories: string[]) => void;
  watchedCategories: WatchedCategory[];
  showDefaultCategories: boolean;
  onShowDefaultCategories: (show: boolean) => void;
  onManage: () => void;
  onSelectCategory: (category: string) => void;
}

export function InventoryTrendDrawer({
  open,
  onOpenChange,
  summary,
  loading,
  error,
  onRetry,
  project,
  range,
  onRangeChange,
  selectedCategories,
  onSelectedCategoriesChange,
  watchedCategories,
  showDefaultCategories,
  onShowDefaultCategories,
  onManage,
  onSelectCategory,
}: InventoryTrendDrawerProps) {
  const [windowMode, setWindowMode] = useState<TrendRangeOption>(range === 90 ? "90" : "30");
  const [searchTerm, setSearchTerm] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [todayExpanded, setTodayExpanded] = useState(false);

  const defaults = useMemo(() => (summary ? defaultTrendCategories(summary) : []), [summary]);
  const selection = selectedCategories ?? defaults;
  const selectedSet = useMemo(() => new Set(selection), [selection]);

  const seriesByCategory = useMemo(() => {
    const map = new Map<string, (number | null)[]>();
    if (!summary) return map;
    for (const s of summary.trend.series) map.set(s.category, s.rates);
    return map;
  }, [summary]);

  const visibleSeries = useMemo(
    () => (summary ? summary.trend.series.filter((s) => selectedSet.has(s.category)) : []),
    [summary, selectedSet],
  );

  const colorByCategory = useMemo(() => {
    const map = new Map<string, string>();
    visibleSeries.forEach((s, index) => {
      map.set(s.category, LINE_COLORS[index % LINE_COLORS.length]!);
    });
    return map;
  }, [visibleSeries]);

  const categoryRows = useMemo(() => {
    if (!summary) return [];
    const base = selectInventoryCategoryRates(summary, watchedCategories, showDefaultCategories);
    return [...base].sort((left, right) => {
      if (left.total === 0 && right.total === 0) return left.label.localeCompare(right.label);
      if (left.total === 0) return 1;
      if (right.total === 0) return -1;
      return left.rate - right.rate || left.label.localeCompare(right.label);
    });
  }, [summary, watchedCategories, showDefaultCategories]);

  const countsByCategory = useMemo(() => {
    const map = new Map<string, { inStock: number; total: number; label: string }>();
    for (const row of categoryRows) {
      map.set(row.category, { inStock: Math.round(row.rate * row.total), total: row.total, label: row.label });
    }
    return map;
  }, [categoryRows]);

  const sliceCount = windowMode === "7" ? 7 : windowMode === "90" ? 90 : 30;
  const slicedDates = useMemo(() => {
    if (!summary) return [];
    return summary.trend.dates.slice(-sliceCount);
  }, [summary, sliceCount]);

  const points = useMemo(() => {
    if (!summary) return [];
    const offset = Math.max(0, summary.trend.dates.length - slicedDates.length);
    return slicedDates.map((date, idx) => {
      const sourceIndex = offset + idx;
      const point: Record<string, string | number | null> = { day: date.slice(5), fullDate: date };
      for (const s of visibleSeries) {
        point[s.category] = s.rates[sourceIndex] ?? null;
      }
      return point;
    });
  }, [summary, slicedDates, visibleSeries]);

  const availableCategories = useMemo(
    () => (summary ? summary.trend.series.map((s) => s.category) : []),
    [summary],
  );
  const filteredPickerCategories = useMemo(() => {
    const needle = searchTerm.trim().toLocaleLowerCase("zh-CN");
    if (!needle) return availableCategories;
    return availableCategories.filter((cat) => {
      const label = countsByCategory.get(cat)?.label ?? cat;
      return cat.toLocaleLowerCase("zh-CN").includes(needle) || label.toLocaleLowerCase("zh-CN").includes(needle);
    });
  }, [availableCategories, countsByCategory, searchTerm]);

  const handleRangeSwitch = (next: TrendRangeOption) => {
    setWindowMode(next);
    if (next === "90" && isMockApi) {
      onRangeChange(90);
    } else if (range !== 30) {
      onRangeChange(30);
    }
  };

  const todayEvents = summary?.today ?? [];
  const visibleTodayEvents = todayExpanded ? todayEvents : todayEvents.slice(0, 5);
  const hasOneDate = slicedDates.length === 1;

  const toolbar = summary ? (
    <div className="si-trend-drawer-toolbar">
      <div className="si-trend-drawer-toolbar-left">
        <Segmented
          value={windowMode}
          options={[
            { value: "7", label: "7 天" },
            { value: "30", label: "30 天" },
            { value: "90", label: "90 天", disabled: !isMockApi },
          ]}
          onChange={(val) => handleRangeSwitch(val as TrendRangeOption)}
          ariaLabel="在线率趋势周期"
        />
        <PopoverPrimitive.Root open={pickerOpen} onOpenChange={setPickerOpen}>
          <PopoverPrimitive.Trigger asChild>
            <Button size="small" variant="secondary" aria-label="选择趋势分类">
              <span>分类 {visibleSeries.length}/{MAX_TREND_CATEGORY_LIMIT}</span>
              <ChevronDown size={14} aria-hidden="true" />
            </Button>
          </PopoverPrimitive.Trigger>
          <PopoverPrimitive.Portal>
            <PopoverPrimitive.Content className="si-popover-content si-trend-picker-popover" align="start" sideOffset={6}>
              <input
                type="search"
                className="si-trend-picker-search"
                value={searchTerm}
                onChange={(event) => setSearchTerm(event.target.value)}
                placeholder="搜索分类"
                aria-label="搜索趋势分类"
              />
              <div className="si-trend-picker-list" role="group" aria-label="趋势图分类">
                {filteredPickerCategories.length > 0 ? filteredPickerCategories.map((category) => {
                  const checked = selectedSet.has(category);
                  const display = countsByCategory.get(category)?.label ?? category;
                  return (
                    <label key={category} className="si-trend-picker-item">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!checked && visibleSeries.length >= MAX_TREND_CATEGORY_LIMIT}
                        onChange={() => onSelectedCategoriesChange(toggleTrendCategory(selection, category))}
                      />
                      <span title={display}>{display}</span>
                    </label>
                  );
                }) : <p className="si-muted">没有匹配的分类。</p>}
              </div>
              <div className="si-trend-picker-footer">
                <label className="si-trend-picker-switch">
                  <input
                    type="checkbox"
                    checked={showDefaultCategories}
                    onChange={(event) => onShowDefaultCategories(event.target.checked)}
                  />
                  <span>展示默认分类</span>
                </label>
                <div className="si-trend-picker-actions">
                  <Button size="small" variant="quiet" disabled={visibleSeries.length === 0} onClick={() => onSelectedCategoriesChange([])}>清除</Button>
                  <Button size="small" variant="quiet" onClick={() => onSelectedCategoriesChange(defaults)}>默认 {DEFAULT_TREND_CATEGORY_LIMIT} 类</Button>
                </div>
              </div>
            </PopoverPrimitive.Content>
          </PopoverPrimitive.Portal>
        </PopoverPrimitive.Root>
      </div>
      <Button size="small" variant="secondary" onClick={onManage}>设置关注分类</Button>
    </div>
  ) : undefined;

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      width="wide"
      toolbar={toolbar}
      title={
        <>
          <span>库存趋势与分类在线率</span>
          <InfoTooltip
            content="趋势使用 Core 返回的真实业务日期（UTC）；单日数据保留单点，不补造历史。"
            label="库存趋势数据口径说明"
          />
        </>
      }
    >
      <DrawerState
        loading={loading}
        loadingLabel="正在加载库存概览…"
        error={error}
        errorLabel="库存概览加载失败。"
        onRetry={onRetry}
        empty={!loading && !error && !summary}
        emptyTitle="暂无库存趋势数据"
      >
        {summary && (
          <div className="si-trend-drawer-stack">
            <DrawerSection
              title="在线率趋势"
              meta={slicedDates.length > 0 ? `${slicedDates[0]} ~ ${slicedDates[slicedDates.length - 1]}` : "暂无历史日期"}
            >
              {hasOneDate && <p className="si-trend-single-day-note" role="status">目前仅有 1 个业务日期，后续每日同步自动形成趋势。</p>}
              {slicedDates.length === 0 ? (
                <DrawerState empty emptyTitle="暂无历史趋势数据" />
              ) : visibleSeries.length === 0 ? (
                <DrawerState empty emptyTitle="未选择趋势分类" emptyDescription="点击下方分类表中的色点或在工具条勾选分类即可展示曲线。" />
              ) : (
                <div className="si-trend-drawer-plot">
                  <ResponsiveContainer width="100%" height={240}>
                    <LineChart data={points} margin={{ top: 12, right: 120, bottom: 4, left: 0 }}>
                      <CartesianGrid stroke="var(--color-line-soft)" vertical={false} />
                      <XAxis
                        dataKey="day"
                        tick={{ fill: "var(--color-muted)", fontSize: 11 }}
                        tickLine={false}
                        axisLine={false}
                        interval={Math.max(0, Math.floor(points.length / 6) - 1)}
                      />
                      <YAxis
                        domain={[0, 1]}
                        ticks={[0, 0.25, 0.5, 0.75, 1]}
                        tickFormatter={(value: number) => `${Math.round(value * 100)}%`}
                        tick={{ fill: "var(--color-muted)", fontSize: 11 }}
                        tickLine={false}
                        axisLine={false}
                        width={42}
                      />
                      <Tooltip
                        cursor={{ stroke: "var(--color-line-strong)", strokeDasharray: "3 3" }}
                        content={(props) => (
                          <TrendTooltipContent
                            active={props.active}
                            label={typeof props.label === "string" ? props.label : undefined}
                            payload={props.payload as readonly TrendTooltipPayloadItem[] | undefined}
                            countsByCategory={countsByCategory}
                          />
                        )}
                      />
                      {visibleSeries.map((series, index) => {
                        const color = LINE_COLORS[index % LINE_COLORS.length]!;
                        const displayName = countsByCategory.get(series.category)?.label ?? series.category;
                        return (
                          <Line
                            key={series.category}
                            type="monotone"
                            dataKey={series.category}
                            name={displayName}
                            stroke={color}
                            strokeWidth={2.2}
                            dot={hasOneDate ? { r: 3.5 } : false}
                            activeDot={{ r: 4 }}
                            connectNulls={false}
                            isAnimationActive={false}
                            label={(props) => (
                              <EndOfLineLabel
                                x={typeof props.x === "number" ? props.x : undefined}
                                y={typeof props.y === "number" ? props.y : undefined}
                                index={props.index}
                                lastIndex={points.length - 1}
                                label={displayName}
                                value={typeof props.value === "number" ? props.value : null}
                                color={color}
                              />
                            )}
                          />
                        );
                      })}
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              )}
            </DrawerSection>

            <DrawerSection title="分类在线率" meta={`${categoryRows.length} 个分类`}>
              {categoryRows.length === 0 ? (
                <DrawerState empty emptyTitle="暂无分类数据" emptyDescription="可点击右上角“设置关注分类”配置需要关注的分类。" />
              ) : (
                <table className="si-trend-category-table">
                  <thead>
                    <tr>
                      <th>
                        <span className="si-trend-th-with-help">
                          <span>分类</span>
                          <InfoTooltip content={`分类来源：${categorySourceLabel(summary, project)}`} label="分类来源说明" />
                        </span>
                      </th>
                      <th>在线率</th>
                      <th className="is-num">在线 / 总数</th>
                      <th className="is-num">较 7 天前</th>
                    </tr>
                  </thead>
                  <tbody>
                    {categoryRows.map((item) => {
                      const activeColor = colorByCategory.get(item.category);
                      const isShown = Boolean(activeColor);
                      const hasSeries = seriesByCategory.has(item.category);
                      const delta = formatDeltaPp(seriesByCategory.get(item.category), summary.trend.dates.length);
                      return (
                        <tr key={item.category}>
                          <td>
                            <div className="si-trend-cat-cell">
                              <button
                                type="button"
                                className={`si-trend-dot-toggle${isShown ? " is-active" : ""}`}
                                disabled={!hasSeries || (!isShown && visibleSeries.length >= MAX_TREND_CATEGORY_LIMIT)}
                                aria-pressed={isShown}
                                aria-label={isShown ? `在趋势图中隐藏 ${item.label}` : `在趋势图中显示 ${item.label}`}
                                title={isShown ? "点击在趋势图中隐藏" : "点击在趋势图中显示"}
                                onClick={() => onSelectedCategoriesChange(toggleTrendCategory(selection, item.category))}
                              >
                                <span style={isShown ? { backgroundColor: activeColor, borderColor: activeColor } : undefined} />
                              </button>
                              <button
                                type="button"
                                className="si-trend-cat-link"
                                onClick={() => onSelectCategory(item.category)}
                                title={item.label}
                              >
                                <span>{item.label}</span>
                              </button>
                              {item.watched && <Star size={13} className="si-trend-watched-star" aria-label="已关注分类" />}
                            </div>
                          </td>
                          <td>
                            {item.total > 0 ? (
                              <div className="si-trend-rate-cell">
                                <span
                                  className="si-category-track"
                                  role="progressbar"
                                  aria-label={`${item.label}在线率`}
                                  aria-valuemin={0}
                                  aria-valuemax={100}
                                  aria-valuenow={Math.round(item.rate * 100)}
                                >
                                  <span className={item.rate < 0.6 ? "is-low" : ""} style={{ width: `${Math.max(0, Math.min(100, item.rate * 100))}%` }} />
                                </span>
                                <span className="si-trend-rate-val">{formatRate(item.rate)}</span>
                              </div>
                            ) : (
                              <span className="si-muted">暂无数据</span>
                            )}
                          </td>
                          <td className="is-num">{item.total > 0 ? `${Math.round(item.rate * item.total)} / ${item.total}` : "—"}</td>
                          <td className={`is-num si-trend-delta-${delta.tone}`}>{delta.text}</td>
                        </tr>
                      );
                    })}
                    {summary.uncategorized > 0 && (
                      <tr className="si-trend-uncategorized-row">
                        <td>
                          <div className="si-trend-cat-cell">
                            <span className="si-trend-dot-placeholder" aria-hidden="true" />
                            <span>未归类</span>
                          </div>
                        </td>
                        <td><span className="si-muted">—</span></td>
                        <td className="is-num">{summary.uncategorized}</td>
                        <td className="is-num"><span className="si-muted">—</span></td>
                      </tr>
                    )}
                  </tbody>
                </table>
              )}
            </DrawerSection>

            <DrawerSection
              title="今日变化"
              meta={todayEvents.length > 0 ? `${todayEvents.length} 条` : undefined}
              actions={todayEvents.length > 5 ? (
                <Button size="small" variant="quiet" onClick={() => setTodayExpanded((v) => !v)}>
                  {todayExpanded ? "收起" : `展开全部 ${todayEvents.length} 条`}
                </Button>
              ) : undefined}
            >
              {todayEvents.length === 0 ? (
                <DrawerState empty emptyTitle="今天没有库存变化" />
              ) : (
                <table className="si-trend-changes-table">
                  <thead>
                    <tr>
                      <th className="si-trend-col-status">状态</th>
                      <th className="si-trend-col-sku">SKU</th>
                      <th>产品名</th>
                      <th className="si-trend-col-detail">说明</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleTodayEvents.map((item, index) => {
                      const label = item.type === "feed_anomaly" ? "Feed 异常" : item.type === "restock" ? "到货" : item.type === "oos" ? "缺货" : item.type === "price" ? "调价" : item.type === "new" ? "上新" : "已下架";
                      const tone = item.type === "feed_anomaly" || item.type === "oos" || item.type === "removed" ? "danger" : item.type === "restock" ? "ok" : item.type === "new" ? "info" : "warn";
                      return (
                        <tr key={`${item.sku}-${index}`}>
                          <td><Chip tone={tone}>{label}</Chip></td>
                          <td className="si-trend-sku-cell">{item.sku}</td>
                          <td><span className="si-cell-2" title={item.title}>{item.title}</span></td>
                          <td className="si-muted">{item.detail || "—"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </DrawerSection>
          </div>
        )}
      </DrawerState>
    </Drawer>
  );
}
