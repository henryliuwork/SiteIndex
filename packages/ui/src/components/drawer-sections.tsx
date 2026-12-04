import type { ReactNode } from "react";
import { ApiErrorNotice } from "./ApiErrorNotice";
import { EmptyState } from "./layout-primitives";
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
      {items.map((item, index) => (
        <div key={`${item.label}-${index}`} className="si-drawer-kv-row">
          <dt>{item.label}</dt>
          <dd>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function DrawerFooter({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={className ? `si-drawer-footer-actions ${className}` : "si-drawer-footer-actions"}>{children}</div>;
}

export interface DrawerStateProps {
  loading?: boolean;
  loadingLabel?: string;
  error?: unknown;
  errorLabel?: string;
  onRetry?: () => void;
  empty?: boolean;
  emptyTitle?: string;
  emptyDescription?: ReactNode;
  emptyAction?: ReactNode;
  children?: ReactNode;
}

export function DrawerState({
  loading = false,
  loadingLabel = "正在加载…",
  error,
  errorLabel = "加载失败。",
  onRetry,
  empty = false,
  emptyTitle = "暂无数据",
  emptyDescription,
  emptyAction,
  children,
}: DrawerStateProps) {
  if (loading) {
    return <div className="si-drawer-state-loading" role="status">{loadingLabel}</div>;
  }
  if (error) {
    return <ApiErrorNotice label={errorLabel} error={error} onRetry={onRetry} />;
  }
  if (empty) {
    return <EmptyState title={emptyTitle} action={emptyAction}>{emptyDescription}</EmptyState>;
  }
  return <>{children}</>;
}

export interface DrawerListItem {
  key: string;
  primary: ReactNode;
  secondary?: ReactNode;
  trailing?: ReactNode;
  active?: boolean;
  onClick?: () => void;
}

export function DrawerList({
  items,
  className,
  ariaLabel,
}: {
  items: readonly DrawerListItem[];
  className?: string;
  ariaLabel?: string;
}) {
  return (
    <ul className={className ? `si-drawer-list ${className}` : "si-drawer-list"} aria-label={ariaLabel}>
      {items.map((item) => (
        <li
          key={item.key}
          className={`si-drawer-list-item${item.onClick ? " is-clickable" : ""}${item.active ? " is-active" : ""}`}
          onClick={item.onClick}
        >
          <div className="si-drawer-list-main">
            <div className="si-drawer-list-primary">{item.primary}</div>
            {item.secondary && <div className="si-drawer-list-secondary">{item.secondary}</div>}
          </div>
          {item.trailing && <div className="si-drawer-list-trailing">{item.trailing}</div>}
        </li>
      ))}
    </ul>
  );
}
