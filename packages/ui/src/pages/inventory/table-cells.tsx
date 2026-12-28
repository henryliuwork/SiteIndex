import { createContext, useContext, type ComponentProps, type ComponentType } from "react";
import type { SkuStockView } from "@siteindex/shared";
import { StatusCells } from "../../components";

type InventoryDuration = Pick<SkuStockView, "is_parent" | "days_in_status">;

export type InventoryHistoryRow = Pick<
  SkuStockView,
  "sku" | "since" | "days_in_status" | "history_30d" | "online_rate_30d"
>;

type StatusCellsWithContextProps = ComponentProps<typeof StatusCells> & {
  asOfDate?: string | null;
  since?: string | null;
  daysInStatus?: number | null;
  onlineRate30d?: number | null;
  sku?: string | null;
};

const StatusCellsWithContext = StatusCells as ComponentType<StatusCellsWithContextProps>;
const InventoryAsOfDateContext = createContext<string | null>(null);
export const InventoryAsOfDateProvider = InventoryAsOfDateContext.Provider;

export function formatInventoryTableDuration(row: InventoryDuration): string {
  if (row.is_parent) return "—";
  return row.days_in_status >= 60 ? "60 天+" : row.days_in_status <= 1 ? "今天" : row.days_in_status + " 天";
}

export function formatInventoryDetailDuration(row: InventoryDuration): string {
  return row.is_parent ? "—" : `${row.days_in_status} 天`;
}

export function InventoryRateCell({ value }: { value: number | null | undefined }) {
  if (value == null) return <span className="si-muted">—</span>;
  return <span className="si-rate-cell"><span className="si-rate-track"><span className={value < 0.6 ? "is-low" : ""} style={{ width: value * 100 + "%" }} /></span><span className="si-rate-value">{(value * 100).toFixed(0)}%</span></span>;
}

export function InventoryHistoryCell({ row, asOfDate }: { row: InventoryHistoryRow; asOfDate?: string | null }) {
  const inheritedAsOfDate = useContext(InventoryAsOfDateContext);
  const resolvedAsOfDate = asOfDate !== undefined ? asOfDate : inheritedAsOfDate;
  const history = row.history_30d;
  if (!history || !/[iop]/.test(history)) return <span className="si-muted">—</span>;
  return (
    <StatusCellsWithContext
      history={history}
      sku={row.sku}
      since={row.since}
      daysInStatus={row.days_in_status}
      onlineRate30d={row.online_rate_30d}
      asOfDate={resolvedAsOfDate}
    />
  );
}
