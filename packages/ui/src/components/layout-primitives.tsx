import { useState, type KeyboardEvent, type ReactNode } from "react";
import * as Popover from "@radix-ui/react-popover";
import * as Tooltip from "@radix-ui/react-tooltip";
import { AlertCircle, ChevronDown, Copy, Info, MoreHorizontal, TriangleAlert, X } from "lucide-react";
import { Button } from "./primitives";

export function Card({ children, className = "", label }: { children: ReactNode; className?: string; label?: string }) {
  return <section aria-label={label} className={"si-card" + (className ? " " + className : "")}>{children}</section>;
}

export interface PageHeaderOverflowAction {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  danger?: boolean;
  icon?: ReactNode;
}

export interface HeaderInstructionAction {
  label: string;
  description: string;
  onSelect: () => void;
  disabled?: boolean;
}

function onMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const enabled = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:enabled'));
  if (!enabled.length) return;
  event.preventDefault();
  const current = enabled.findIndex((node) => node === document.activeElement);
  const last = enabled.length - 1;
  const target = event.key === "Home" ? 0 : event.key === "End" ? last
    : event.key === "ArrowDown" ? (current + 1) % enabled.length
      : current <= 0 ? last : current - 1;
  enabled[target]?.focus();
}

export function CopyInstructionsMenu({ items }: { items: readonly HeaderInstructionAction[] }) {
  const [open, setOpen] = useState(false);
  if (!items.length) return null;
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Popover.Trigger asChild>
      <Button variant="secondary" className="si-copy-instructions-trigger" aria-haspopup="menu" aria-expanded={open}>
        <Copy size={14} aria-hidden="true" /><span>复制指令</span>
        <ChevronDown size={14} aria-hidden="true" className="si-copy-instructions-chevron" />
      </Button>
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content className="si-page-header-menu si-copy-instructions-menu" role="menu" aria-label="复制指令" align="end" sideOffset={4} onKeyDown={onMenuKeyDown}>
        <Tooltip.Provider delayDuration={120}>
          {items.map((item) => <Tooltip.Root key={item.label}>
            <Tooltip.Trigger asChild>
              <button type="button" role="menuitem" aria-description={item.description} disabled={item.disabled}
                className="si-page-header-menu-item" onClick={() => { setOpen(false); item.onSelect(); }}>
                {item.label}
              </button>
            </Tooltip.Trigger>
            <Tooltip.Portal>
              <Tooltip.Content className="si-tooltip si-info-tooltip-content" side="left" sideOffset={8}>
                {item.description}
              </Tooltip.Content>
            </Tooltip.Portal>
          </Tooltip.Root>)}
        </Tooltip.Provider>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}

export function PageHeaderActions({ actions, promoted = [], instructions = [], overflow = [], trailing, className = "si-page-header-actions" }: {
  actions?: ReactNode;
  promoted?: readonly PageHeaderOverflowAction[];
  instructions?: readonly HeaderInstructionAction[];
  overflow?: readonly PageHeaderOverflowAction[];
  trailing?: ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  if (!actions && !promoted.length && !instructions.length && !overflow.length && !trailing) return null;
  return <div className={className}>
    {actions}
    {promoted.map((item) => <Button key={item.label} variant="secondary" disabled={item.disabled} onClick={item.onSelect} data-promoted-action="true" icon={item.icon}>{item.label}</Button>)}
    <CopyInstructionsMenu items={instructions} />
    {overflow.length > 0 && <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <Button variant="ghost" size="small" className="si-page-header-more" aria-label="更多操作" title="更多操作" aria-haspopup="menu" aria-expanded={open}>
          <MoreHorizontal size={16} aria-hidden="true" /><span>更多</span>
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="si-page-header-menu" role="menu" aria-label="更多操作" align="end" sideOffset={4} onKeyDown={onMenuKeyDown}>
          {overflow.map((item) => <button
            key={item.label}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            className={"si-page-header-menu-item" + (item.danger ? " is-danger" : "")}
            onClick={() => { item.onSelect(); setOpen(false); }}
          >
            {item.icon && <span aria-hidden="true">{item.icon}</span>}
            {item.label}
          </button>)}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>}
    {trailing}
  </div>;
}

export function PageHeader({ title, meta, actions, instructions, overflow = [] }: {
  title: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  instructions?: readonly HeaderInstructionAction[];
  overflow?: readonly PageHeaderOverflowAction[];
}) {
  return (
    <header className="si-page-header">
      <div className="si-page-header-copy">
        <h1>{title}</h1>
        {meta && <div className="si-page-header-meta">{meta}</div>}
      </div>
      <PageHeaderActions actions={actions} instructions={instructions} overflow={overflow} />
    </header>
  );
}

export function Notice({ tone = "info", title, children, action, onDismiss, className = "" }: {
  tone?: "info" | "warn" | "error";
  title?: ReactNode;
  children: ReactNode;
  action?: ReactNode;
  onDismiss?: () => void;
  className?: string;
}) {
  const Icon = tone === "error" ? AlertCircle : tone === "warn" ? TriangleAlert : Info;
  return (
    <div className={"si-notice si-notice-" + tone + (className ? " " + className : "")} role={tone === "error" ? "alert" : "status"}>
      <Icon size={16} aria-hidden="true" />
      <div className="si-notice-copy">{title && <strong>{title}</strong>}<div>{children}</div></div>
      {action && <div className="si-notice-action">{action}</div>}
      {onDismiss && <Button variant="ghost" size="small" className="si-notice-close" aria-label="关闭提示" title="关闭提示" onClick={onDismiss}><X size={14} aria-hidden="true" /></Button>}
    </div>
  );
}

export function EmptyState({ icon, title, children, action }: {
  icon?: ReactNode;
  title?: ReactNode;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="si-empty-state" role="status">
      {icon && <div className="si-empty-state-icon" aria-hidden="true">{icon}</div>}
      {title && <h2>{title}</h2>}
      <p>{children}</p>
      {action && <div className="si-empty-state-action">{action}</div>}
    </div>
  );
}
