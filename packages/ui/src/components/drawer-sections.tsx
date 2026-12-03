import type { ReactNode } from "react";
import "./drawer-sections.css";

export interface DrawerSectionProps {
  title?: string;
  meta?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}

export function DrawerSection({ title, meta, actions, children, className }: DrawerSectionProps) {
  return (
    <section className={className ? `si-drawer-section ${className}` : "si-drawer-section"}>
      {(title || meta || actions) && (
        <div className="si-drawer-section-header">
          <div className="si-drawer-section-title">
            {title && <h4>{title}</h4>}
            {meta && <span className="si-drawer-section-meta">{meta}</span>}
          </div>
          {actions && <div className="si-drawer-section-actions">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export interface DrawerMetricItem {
  label: string;
  value: ReactNode;
  hint?: string;
  tone?: "default" | "ok" | "warn" | "danger";
}

export function DrawerMetricGrid({
  items,
  columns = 2,
  className,
}: {
  items: readonly DrawerMetricItem[];
  columns?: 2 | 3 | 4;
  className?: string;
}) {
  return (
    <div className={className ? `si-drawer-metric-grid is-cols-${columns} ${className}` : `si-drawer-metric-grid is-cols-${columns}`}>
      {items.map((item) => (
        <div key={item.label} className={`si-drawer-metric-card${item.tone && item.tone !== "default" ? ` is-${item.tone}` : ""}`}>
          <span className="si-drawer-metric-label">{item.label}</span>
          <strong className="si-drawer-metric-value">{item.value}</strong>
          {item.hint && <small className="si-drawer-metric-hint">{item.hint}</small>}
        </div>
      ))}
    </div>
  );
}

export function DrawerKeyValueList({
  items,
  className,
}: {
  items: readonly { label: string; value: ReactNode }[];
  className?: string;
}) {
  return (
    <dl className={className ? `si-drawer-kv-list ${className}` : "si-drawer-kv-list"}>
      {items.map((item) => (
        <div key={item.label} className="si-drawer-kv-row">
          <dt>{item.label}</dt>
          <dd>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
