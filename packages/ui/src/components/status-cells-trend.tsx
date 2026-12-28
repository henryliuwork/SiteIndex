import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

export interface StatusCellsProps {
  history: string;
  label?: string;
  asOfDate?: string | null;
  since?: string | null;
  daysInStatus?: number | null;
  onlineRate30d?: number | null;
  sku?: string | null;
}

type StockCellTone = "in" | "preorder" | "out" | "unknown" | "not-listed";

interface StockCellMeta {
  code: string;
  label: string;
  tone: StockCellTone;
  color: string;
  barTop: number;
  barHeight: number;
  lineY: number;
}

const BASELINE_Y = 60;

const STATUS_META: Record<string, StockCellMeta> = {
  i: {
    code: "i",
    label: "有货",
    tone: "in",
    color: "var(--color-stock-in)",
    barTop: 10,
    barHeight: 50,
    lineY: 10,
  },
  p: {
    code: "p",
    label: "预售",
    tone: "preorder",
    color: "var(--color-stock-preorder)",
    barTop: 24,
    barHeight: 36,
    lineY: 24,
  },
  o: {
    code: "o",
    label: "缺货",
    tone: "out",
    color: "var(--color-stock-out)",
    barTop: 42,
    barHeight: 18,
    lineY: 42,
  },
  u: {
    code: "u",
    label: "未知",
    tone: "unknown",
    color: "var(--color-stock-unknown)",
    barTop: 52,
    barHeight: 8,
    lineY: 52,
  },
  "-": {
    code: "-",
    label: "未上架",
    tone: "not-listed",
    color: "var(--color-stock-not-listed)",
    barTop: 56,
    barHeight: 4,
    lineY: 56,
  },
};

const STATUS_DISPLAY_ORDER = ["i", "p", "o", "u", "-"] as const;
const TICK_INDICES = [0, 9, 19, 29] as const;
const CLOSE_DELAY_MS = 120;
const POPOVER_ESTIMATED_WIDTH = 336;
const POPOVER_ESTIMATED_HEIGHT = 232;

export function parseUtcCalendarDate(value?: string | null): Date | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T\s])/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year
    || date.getUTCMonth() !== month - 1
    || date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
}

export function addUtcDays(base: Date, deltaDays: number): Date {
  const next = new Date(base.getTime());
  next.setUTCDate(next.getUTCDate() + deltaDays);
  return next;
}

export function formatUtcIsoDate(date: Date): string {
  const year = String(date.getUTCFullYear());
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function formatUtcMonthDay(date: Date): string {
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${month}-${day}`;
}

export function resolveStatusCellsAnchorDate(options: {
  asOfDate?: string | null;
  since?: string | null;
  daysInStatus?: number | null;
  now?: Date;
}): Date {
  const explicitAnchor = parseUtcCalendarDate(options.asOfDate);
  if (explicitAnchor) return explicitAnchor;

  const sinceDate = parseUtcCalendarDate(options.since);
  if (
    sinceDate
    && typeof options.daysInStatus === "number"
    && Number.isFinite(options.daysInStatus)
    && options.daysInStatus >= 1
  ) {
    return addUtcDays(sinceDate, Math.floor(options.daysInStatus) - 1);
  }

  const fallback = options.now ?? new Date();
  return new Date(Date.UTC(fallback.getUTCFullYear(), fallback.getUTCMonth(), fallback.getUTCDate()));
}

interface DayPoint {
  index: number;
  code: string;
  meta: StockCellMeta;
  isoDate: string;
  monthDay: string;
}

interface StatusRangeSegment {
  code: string;
  label: string;
  tone: StockCellTone;
  startMonthDay: string;
  endMonthDay: string;
  days: number;
}

function resolveOnlineRatePercent(cells: readonly string[], onlineRate30d?: number | null): number {
  if (typeof onlineRate30d === "number" && Number.isFinite(onlineRate30d)) {
    const scaled = onlineRate30d <= 1 && onlineRate30d >= 0 ? onlineRate30d * 100 : onlineRate30d;
    return Math.max(0, Math.min(100, Math.round(scaled)));
  }
  const listed = cells.filter((code) => code !== "-");
  if (listed.length === 0) return 0;
  const inStockCount = listed.filter((code) => code === "i").length;
  return Math.round((inStockCount / listed.length) * 100);
}

function buildStepPath(days: readonly DayPoint[]): string {
  if (days.length === 0) return "";
  const commands: string[] = [];
  for (let index = 0; index < days.length; index += 1) {
    const day = days[index]!;
    const xStart = index * 10 + 1;
    const xEnd = index * 10 + 9;
    const y = day.meta.lineY;
    if (index === 0) {
      commands.push(`M ${xStart} ${y} H ${xEnd}`);
    } else {
      commands.push(`H ${xStart} V ${y} H ${xEnd}`);
    }
  }
  return commands.join(" ");
}

export const StatusCells = memo(function StatusCells({
  history,
  label = "近 30 日库存",
  asOfDate,
  since,
  daysInStatus,
  onlineRate30d,
  sku,
}: StatusCellsProps) {
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(29);
  const [position, setPosition] = useState<{ top: number; left: number; placement: "top" | "bottom" }>({
    top: 0,
    left: 0,
    placement: "top",
  });

  const cells = useMemo(() => history.slice(-30).padStart(30, "-").split(""), [history]);

  const anchorDate = useMemo(
    () => resolveStatusCellsAnchorDate({ asOfDate, since, daysInStatus }),
    [asOfDate, since, daysInStatus],
  );

  const days = useMemo<DayPoint[]>(() => (
    cells.map((rawCode, index) => {
      const meta = STATUS_META[rawCode] ?? STATUS_META.u!;
      const date = addUtcDays(anchorDate, index - 29);
      return {
        index,
        code: meta.code,
        meta,
        isoDate: formatUtcIsoDate(date),
        monthDay: formatUtcMonthDay(date),
      };
    })
  ), [anchorDate, cells]);

  const summary = useMemo(
    () => days.map((day) => day.meta.label).join("、"),
    [days],
  );

  const ratePercent = useMemo(
    () => resolveOnlineRatePercent(cells, onlineRate30d),
    [cells, onlineRate30d],
  );

  const statusCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const day of days) {
      counts.set(day.code, (counts.get(day.code) ?? 0) + 1);
    }
    return STATUS_DISPLAY_ORDER
      .filter((code) => (counts.get(code) ?? 0) > 0)
      .map((code) => ({
        code,
        meta: STATUS_META[code]!,
        count: counts.get(code) ?? 0,
      }));
  }, [days]);

  const recentRanges = useMemo<StatusRangeSegment[]>(() => {
    const segments: StatusRangeSegment[] = [];
    for (const day of days) {
      const last = segments[segments.length - 1];
      if (last && last.code === day.code) {
        last.endMonthDay = day.monthDay;
        last.days += 1;
      } else {
        segments.push({
          code: day.code,
          label: day.meta.label,
          tone: day.meta.tone,
          startMonthDay: day.monthDay,
          endMonthDay: day.monthDay,
          days: 1,
        });
      }
    }
    return segments.slice(-3).reverse();
  }, [days]);

  const stepPath = useMemo(() => buildStepPath(days), [days]);

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const updatePopoverPosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const popWidth = popoverRef.current?.offsetWidth || POPOVER_ESTIMATED_WIDTH;
    const popHeight = popoverRef.current?.offsetHeight || POPOVER_ESTIMATED_HEIGHT;
    const viewportWidth = window.innerWidth || 1280;
    const viewportHeight = window.innerHeight || 800;
    const margin = 12;
    const topSafeBoundary = 44;

    const centeredLeft = rect.left + rect.width / 2 - popWidth / 2;
    const left = Math.max(margin, Math.min(centeredLeft, Math.max(margin, viewportWidth - popWidth - margin)));

    const aboveTop = rect.top - popHeight - 8;
    const belowTop = rect.bottom + 8;
    if (aboveTop >= topSafeBoundary || belowTop + popHeight > viewportHeight - margin) {
      setPosition({
        top: Math.max(margin, aboveTop),
        left,
        placement: "top",
      });
    } else {
      setPosition({
        top: Math.min(belowTop, Math.max(margin, viewportHeight - popHeight - margin)),
        left,
        placement: "bottom",
      });
    }
  }, []);

  const openPopover = useCallback((initialIndex = 29) => {
    clearCloseTimer();
    setActiveIndex(Math.max(0, Math.min(29, initialIndex)));
    setOpen(true);
  }, [clearCloseTimer]);

  const scheduleClose = useCallback(() => {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setOpen(false);
    }, CLOSE_DELAY_MS);
  }, [clearCloseTimer]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePopoverPosition();
  }, [open, updatePopoverPosition]);

  useEffect(() => {
    if (!open) return;
    const handleViewportChange = () => updatePopoverPosition();
    window.addEventListener("scroll", handleViewportChange, true);
    window.addEventListener("resize", handleViewportChange);
    return () => {
      window.removeEventListener("scroll", handleViewportChange, true);
      window.removeEventListener("resize", handleViewportChange);
    };
  }, [open, updatePopoverPosition]);

  useEffect(() => () => clearCloseTimer(), [clearCloseTimer]);

  const startDate = days[0]?.isoDate ?? "";
  const endDate = days[days.length - 1]?.isoDate ?? "";
  const activeDay = days[activeIndex] ?? days[days.length - 1]!;
  const cleanSku = sku?.trim() || "";

  return (
    <>
      <span
        ref={triggerRef}
        className="si-status-cells"
        role="img"
        tabIndex={0}
        aria-label={`${label}（${startDate} ~ ${endDate}）：${summary}`}
        onMouseEnter={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          const ratio = rect.width > 0 ? (event.clientX - rect.left) / rect.width : 1;
          const idx = Number.isFinite(ratio) && event.clientX > 0 ? Math.max(0, Math.min(29, Math.floor(ratio * 30))) : 29;
          openPopover(idx);
        }}
        onMouseMove={(event) => {
          if (!open) return;
          const rect = event.currentTarget.getBoundingClientRect();
          if (rect.width <= 0 || event.clientX <= 0) return;
          const idx = Math.max(0, Math.min(29, Math.floor(((event.clientX - rect.left) / rect.width) * 30)));
          setActiveIndex(idx);
        }}
        onMouseLeave={scheduleClose}
        onFocus={() => openPopover(29)}
        onBlur={scheduleClose}
        onKeyDown={(event) => {
          if (!open) return;
          if (event.key === "Escape") {
            event.stopPropagation();
            clearCloseTimer();
            setOpen(false);
          } else if (event.key === "ArrowLeft") {
            event.preventDefault();
            setActiveIndex((prev) => Math.max(0, prev - 1));
          } else if (event.key === "ArrowRight") {
            event.preventDefault();
            setActiveIndex((prev) => Math.min(29, prev + 1));
          }
        }}
      >
        <svg viewBox="0 0 178 16" width="178" height="16" shapeRendering="crispEdges" aria-hidden="true">
          {days.map((day) => (
            <rect
              key={day.index}
              x={day.index * 6}
              y="0"
              width="4"
              height="16"
              fill={day.meta.color}
            />
          ))}
        </svg>
      </span>
      {open && typeof document !== "undefined" && createPortal(
        <div
          ref={popoverRef}
          className="si-status-trend-popover"
          role="tooltip"
          data-placement={position.placement}
          style={{ top: `${position.top}px`, left: `${position.left}px` }}
          onMouseEnter={clearCloseTimer}
          onMouseLeave={scheduleClose}
        >
          <div className="si-status-trend-header">
            <span className="si-status-trend-range">
              {cleanSku ? `${cleanSku} · ` : ""}{startDate} ~ {endDate}
            </span>
            <span className="si-status-trend-rate">30 天在线率 {ratePercent}%</span>
          </div>

          <div className="si-status-trend-readout" data-testid="status-trend-readout">
            <span className={`si-status-trend-dot is-${activeDay.meta.tone}`} aria-hidden="true" />
            <strong>{activeDay.isoDate} · {activeDay.meta.label}</strong>
          </div>

          <div className="si-status-trend-chart-wrap">
            <svg
              className="si-status-trend-svg"
              viewBox="0 0 300 64"
              width="300"
              height="64"
              aria-label="30 天库存趋势图"
            >
              <line x1="0" y1="10" x2="300" y2="10" className="si-status-trend-gridline" />
              <line x1="0" y1="42" x2="300" y2="42" className="si-status-trend-gridline" />
              <line x1="0" y1={BASELINE_Y} x2="300" y2={BASELINE_Y} className="si-status-trend-baseline" />

              {days.map((day) => {
                const isActive = day.index === activeIndex;
                return (
                  <g key={day.index}>
                    {isActive && (
                      <rect
                        x={day.index * 10}
                        y="2"
                        width="10"
                        height="60"
                        rx="2"
                        className="si-status-trend-active-band"
                      />
                    )}
                    <rect
                      x={day.index * 10 + 2}
                      y={day.meta.barTop}
                      width="6"
                      height={day.meta.barHeight}
                      rx="1"
                      fill={day.meta.color}
                      opacity={isActive ? "1" : "0.78"}
                    />
                  </g>
                );
              })}

              <path d={stepPath} className="si-status-trend-step-line" />

              <circle
                cx={activeDay.index * 10 + 5}
                cy={activeDay.meta.lineY}
                r="3"
                fill={activeDay.meta.color}
                className="si-status-trend-active-node"
              />

              {days.map((day) => (
                <rect
                  key={`hit-${day.index}`}
                  x={day.index * 10}
                  y="0"
                  width="10"
                  height="64"
                  fill="transparent"
                  data-day-index={day.index}
                  data-day-date={day.isoDate}
                  onMouseEnter={() => setActiveIndex(day.index)}
                />
              ))}
            </svg>

            <div className="si-status-trend-ticks" aria-hidden="true">
              {TICK_INDICES.map((tickIndex) => (
                <span key={tickIndex}>{days[tickIndex]?.monthDay}</span>
              ))}
            </div>
          </div>

          <div className="si-status-trend-footer">
            <div className="si-status-trend-counts">
              {statusCounts.map((item) => (
                <span key={item.code} className="si-status-trend-count-item">
                  <span className={`si-status-trend-dot is-${item.meta.tone}`} aria-hidden="true" />
                  {item.meta.label} {item.count} 天
                </span>
              ))}
            </div>
            <div className="si-status-trend-segments">
              {recentRanges.map((seg, idx) => (
                <span key={`${seg.startMonthDay}-${seg.code}-${idx}`} className="si-status-trend-segment">
                  {seg.startMonthDay} ~ {seg.endMonthDay} {seg.label}（{seg.days} 天）
                </span>
              ))}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
});
