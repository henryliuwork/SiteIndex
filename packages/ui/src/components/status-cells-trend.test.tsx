// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StatusCells, formatUtcIsoDate, resolveStatusCellsAnchorDate } from "./primitives";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("StatusCells 30-day stock trend popover", () => {
  it("removes the native long title tooltip and renders the 30-day SVG strip", () => {
    const history = "i".repeat(16) + "o".repeat(14);
    render(<StatusCells history={history} asOfDate="2026-12-28" sku="SKU-100" />);

    const strip = screen.getByRole("img", { name: /近 30 日库存（2026-11-29 ~ 2026-12-28）/ });
    expect(strip.getAttribute("title")).toBeNull();
    expect(strip.textContent).not.toContain("近 30 日第 1 日");
    expect(strip.querySelectorAll("svg rect")).toHaveLength(30);
  });

  it("derives real calendar dates from asOfDate or since + daysInStatus - 1", () => {
    const fromAsOf = resolveStatusCellsAnchorDate({
      asOfDate: "2026-12-28",
      since: "2026-12-01",
      daysInStatus: 5,
    });
    expect(formatUtcIsoDate(fromAsOf)).toBe("2026-12-28");

    const fromSinceAndDays = resolveStatusCellsAnchorDate({
      since: "2026-12-15",
      daysInStatus: 14,
    });
    expect(formatUtcIsoDate(fromSinceAndDays)).toBe("2026-12-28");

    const fallbackNow = resolveStatusCellsAnchorDate({
      asOfDate: "invalid-date",
      since: "2026-02-30",
      daysInStatus: 0,
      now: new Date("2026-12-25T18:30:00Z"),
    });
    expect(formatUtcIsoDate(fallbackNow)).toBe("2026-12-25");
  });

  it("shows the portal trend card on hover, updates daily readout across day cells, and delays closing", () => {
    vi.useFakeTimers();
    const history = "i".repeat(10) + "p".repeat(6) + "o".repeat(14);
    render(
      <StatusCells
        history={history}
        since="2026-12-15"
        daysInStatus={14}
        sku="DEMO-001"
      />,
    );

    const strip = screen.getByRole("img", { name: /近 30 日库存/ });
    fireEvent.mouseEnter(strip);

    const tooltip = screen.getByRole("tooltip");
    expect(tooltip.parentElement).toBe(document.body);
    expect(tooltip.textContent).toContain("DEMO-001 · 2026-11-29 ~ 2026-12-28");
    expect(tooltip.textContent).toContain("30 天在线率 33%");
    expect(tooltip.textContent).toContain("有货 10 天");
    expect(tooltip.textContent).toContain("预售 6 天");
    expect(tooltip.textContent).toContain("缺货 14 天");
    expect(tooltip.textContent).toContain("12-15 ~ 12-28 缺货（14 天）");
    expect(tooltip.textContent).toContain("12-09 ~ 12-14 预售（6 天）");
    expect(tooltip.textContent).toContain("11-29 ~ 12-08 有货（10 天）");

    // Verify 4 calendar ticks (Day 1, 10, 20, 30)
    expect(tooltip.textContent).toContain("11-29");
    expect(tooltip.textContent).toContain("12-08");
    expect(tooltip.textContent).toContain("12-18");
    expect(tooltip.textContent).toContain("12-28");

    const readout = screen.getByTestId("status-trend-readout");
    expect(readout.textContent).toBe("2026-12-28 · 缺货");

    // Move across specific day columns inside the SVG trend chart
    const day0Hit = tooltip.querySelector('rect[data-day-index="0"]')!;
    fireEvent.mouseEnter(day0Hit);
    expect(readout.textContent).toBe("2026-11-29 · 有货");

    const day12Hit = tooltip.querySelector('rect[data-day-index="12"]')!;
    fireEvent.mouseEnter(day12Hit);
    expect(readout.textContent).toBe("2026-12-11 · 预售");

    // Moving cursor from trigger into popover within 120ms keeps it open
    fireEvent.mouseLeave(strip);
    act(() => {
      vi.advanceTimersByTime(60);
    });
    fireEvent.mouseEnter(tooltip);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.queryByRole("tooltip")).toBeTruthy();

    // Leaving the popover closes it after the 120ms grace delay
    fireEvent.mouseLeave(tooltip);
    act(() => {
      vi.advanceTimersByTime(130);
    });
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("supports keyboard focus, arrow-key day navigation, and Escape dismissal", () => {
    const history = "-".repeat(5) + "u".repeat(5) + "i".repeat(20);
    render(<StatusCells history={history} asOfDate="2026-12-28" onlineRate30d={0.8} />);

    const strip = screen.getByRole("img", { name: /近 30 日库存/ });
    fireEvent.focus(strip);

    const tooltip = screen.getByRole("tooltip");
    expect(tooltip.textContent).toContain("30 天在线率 80%");
    const readout = screen.getByTestId("status-trend-readout");
    expect(readout.textContent).toBe("2026-12-28 · 有货");

    for (let step = 0; step < 22; step += 1) {
      fireEvent.keyDown(strip, { key: "ArrowLeft" });
    }
    expect(readout.textContent).toBe("2026-12-06 · 未知");

    for (let step = 0; step < 5; step += 1) {
      fireEvent.keyDown(strip, { key: "ArrowLeft" });
    }
    expect(readout.textContent).toBe("2026-12-01 · 未上架");

    fireEvent.keyDown(strip, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});
