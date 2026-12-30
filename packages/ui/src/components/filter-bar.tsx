import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Button } from "./primitives";

interface FilterRowMetric {
  top: number;
  height: number;
}

export function calculateFilterBarCollapseHeight(items: readonly FilterRowMetric[]): number | null {
  const sortedItems = [...items].sort((a, b) => a.top - b.top);
  const rowBottoms: number[] = [];

  sortedItems.forEach(({ top, height }) => {
    const bottom = top + height;
    const currentRowIndex = rowBottoms.length - 1;
    const currentRowBottom = rowBottoms[currentRowIndex];

    if (currentRowBottom === undefined || top >= currentRowBottom) {
      rowBottoms.push(bottom);
    } else {
      rowBottoms[currentRowIndex] = Math.max(currentRowBottom, bottom);
    }
  });

  return rowBottoms.length > 2 ? rowBottoms[1] ?? null : null;
}

export function FilterBar({ children, className = "" }: { children: ReactNode; className?: string }) {
  const itemsRef = useRef<HTMLDivElement>(null);
  const [collapseHeight, setCollapseHeight] = useState<number | null>(null);
  const [expanded, setExpanded] = useState(false);
  const itemsId = useId();

  const measureRows = useCallback(() => {
    const items = itemsRef.current;
    if (!items) return;

    const containerTop = items.getBoundingClientRect().top;
    const metrics = Array.from(items.children).map((child) => {
      const rect = child.getBoundingClientRect();
      return { top: Math.round(rect.top - containerTop), height: Math.ceil(rect.height) };
    });
    const next = calculateFilterBarCollapseHeight(metrics);
    setCollapseHeight((prev) => prev === next ? prev : next);
  }, []);

  useEffect(() => {
    measureRows();
    const items = itemsRef.current;
    if (!items) return;
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measureRows);
    observer?.observe(items);
    Array.from(items.children).forEach((child) => observer?.observe(child));
    const changes = new MutationObserver((records) => {
      for (const { addedNodes, removedNodes } of records) {
        removedNodes.forEach((node) => { if (node instanceof Element) observer?.unobserve(node); });
        addedNodes.forEach((node) => { if (node instanceof Element) observer?.observe(node); });
      }
      measureRows();
    });
    changes.observe(items, { childList: true });
    return () => { changes.disconnect(); observer?.disconnect(); };
  }, [measureRows]);

  const canCollapse = collapseHeight !== null;
  return (
    <div role="group" aria-label="筛选条件" className={"si-filter-bar" + (className ? " " + className : "") + (canCollapse && !expanded ? " is-collapsed" : "")}>
      <div
        className="si-filter-bar-items"
        id={itemsId}
        ref={itemsRef}
        style={collapseHeight === null ? undefined : { "--si-filter-bar-collapse-height": `${collapseHeight}px` } as CSSProperties}
      >{children}</div>
      {canCollapse && <Button
        className="si-filter-bar-toggle"
        size="small"
        variant="quiet"
        type="button"
        aria-expanded={expanded}
        aria-controls={itemsId}
        onClick={() => setExpanded((value) => !value)}
      >{expanded ? "收起筛选" : "更多筛选"}</Button>}
    </div>
  );
}
