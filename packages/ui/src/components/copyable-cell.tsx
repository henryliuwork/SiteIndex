import { useEffect, useRef, useState, type ReactNode } from "react";
import * as Tooltip from "@radix-ui/react-tooltip";
import { Check, Copy } from "lucide-react";
import { useToast } from "./overlays";
import { Button } from "./primitives";

export interface CopyableCellProps {
  value: string;
  label?: string;
  toastMessage?: string;
  children: ReactNode;
  className?: string;
}

async function copyText(value: string): Promise<void> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return;
    }
  } catch {
    // 不安全上下文或剪贴板权限被拒绝时，尝试浏览器兼容路径。
  }
  const focused = document.activeElement;
  const textarea = document.createElement("textarea");
  textarea.value = value;
  textarea.readOnly = true;
  textarea.className = "si-copyable-cell-fallback";
  document.body.append(textarea);
  try {
    textarea.select();
    if (!document.execCommand("copy")) throw new Error("Clipboard copy failed");
  } finally {
    textarea.remove();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }
}

export function CopyableCell({ value, label = "复制文本", toastMessage = "已复制。", children, className = "" }: CopyableCellProps) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    setCopied(false);
    return () => clearTimeout(timer.current);
  }, [value]);

  const copy = async () => {
    try {
      await copyText(value);
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1500);
      toast.success(toastMessage);
    } catch {
      setCopied(false);
      toast.error("复制失败，请重试。");
    }
  };

  return <span className={`si-copyable-cell${className ? ` ${className}` : ""}`}>
    <span className="si-copyable-cell-text" title={value}>{children}</span>
    <Tooltip.Provider delayDuration={150}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          <Button type="button" size="small" variant="ghost" className="si-copyable-cell-button"
            aria-label={label} data-copied={copied}
            icon={copied ? <Check size={16} /> : <Copy size={16} />}
            onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") event.stopPropagation(); }}
            onClick={(event) => { event.stopPropagation(); event.preventDefault(); void copy(); }} />
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content className="si-info-tooltip-content" side="top" sideOffset={4} collisionPadding={8}>
            {label}<Tooltip.Arrow className="si-info-tooltip-arrow" />
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  </span>;
}
