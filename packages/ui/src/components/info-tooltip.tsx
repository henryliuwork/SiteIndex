import * as Tooltip from "@radix-ui/react-tooltip";
import { Info } from "lucide-react";
import { createContext, useContext, type ReactNode } from "react";
import "./info-tooltip.css";

export const SharedTooltipContext = createContext(false);

export function SharedTooltipProvider({ children }: { children: ReactNode }) {
  return <SharedTooltipContext.Provider value={true}>
    <Tooltip.Provider delayDuration={100} skipDelayDuration={200} disableHoverableContent>
      {children}
    </Tooltip.Provider>
  </SharedTooltipContext.Provider>;
}

export function InfoTooltip({ label, content }: { label: string; content: ReactNode }) {
  const shared = useContext(SharedTooltipContext);
  const tooltip = (
    <Tooltip.Root delayDuration={100} disableHoverableContent>
      <Tooltip.Trigger asChild>
        <button type="button" className="si-info-tooltip-trigger" aria-label={label}>
          <Info size={14} aria-hidden="true" />
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content className="si-info-tooltip-content" sideOffset={6} collisionPadding={8}>
          {content}
          <Tooltip.Arrow className="si-info-tooltip-arrow" />
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
  return shared ? tooltip : <Tooltip.Provider delayDuration={100} disableHoverableContent>{tooltip}</Tooltip.Provider>;
}
