import {
  INVENTORY_REPORT_TABS,
  REPORT_RANGES,
  type InventoryReportTab,
  type ReportRange,
} from '@tably/domain';

/** Inventory reports (phase 4 slice 8). Tabs, amounts and rows are shared with the scheduled e-mails' CSV. */
export {
  actualOf,
  actualValueOf,
  averageCostLabel as avgCost,
  belowPar,
  INVENTORY_REPORT_TABS as REPORT_TABS,
  inventoryRows as reportRows,
  reportMoney as money,
  reportQuantity as qty,
  signedQuantity as signedQty,
  signedReportMoney as signedMoney,
  theoreticalRows,
  type InventoryReportTab as ReportTab,
} from '@tably/domain';

export const RANGE_LABEL: Record<ReportRange, string> = {
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
  count: 'Since last count',
};

export const tabOf = (v: string | null): InventoryReportTab =>
  INVENTORY_REPORT_TABS.some((t) => t.key === v) ? (v as InventoryReportTab) : 'theoretical';
export const rangeOf = (v: string | null): ReportRange =>
  REPORT_RANGES.includes(v as ReportRange) ? (v as ReportRange) : '7d';

export const pct = (part: number, whole: number) =>
  whole > 0 ? `${((part * 100) / whole).toFixed(1)}%` : '–';
export const day = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
