import {
  formatQuantity,
  REPORT_RANGES,
  type InventoryReport,
  type InventoryReportItem,
  type ReportRange,
} from '@tably/domain';
import { formatMoney } from './money';
import { CATEGORY_LABEL } from './quantity';

/** Inventory reports (phase 4 slice 8): tabs, ranges and the rows each tab shows (the page and its CSV). */
export const REPORT_TABS = [
  { key: 'value', label: 'Stock value' },
  { key: 'usage', label: 'Usage' },
  { key: 'theoretical', label: 'Theoretical vs actual' },
  { key: 'waste', label: 'Waste' },
  { key: 'prices', label: 'Price changes' },
] as const;
export type ReportTab = (typeof REPORT_TABS)[number]['key'];
export const RANGE_LABEL: Record<ReportRange, string> = {
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
  count: 'Since last count',
};

export const tabOf = (v: string | null): ReportTab =>
  REPORT_TABS.some((t) => t.key === v) ? (v as ReportTab) : 'theoretical';
export const rangeOf = (v: string | null): ReportRange =>
  REPORT_RANGES.includes(v as ReportRange) ? (v as ReportRange) : '7d';

export const qty = (milli: number, i: Pick<InventoryReportItem, 'baseUnit'>) =>
  `${milli < 0 ? '−' : ''}${formatQuantity(Math.abs(milli), i.baseUnit)}`;
export const signedQty = (milli: number, i: Pick<InventoryReportItem, 'baseUnit'>) =>
  milli === 0
    ? qty(0, i)
    : `${milli > 0 ? '+' : '−'}${formatQuantity(Math.abs(milli), i.baseUnit)}`;
export const money = (v: number) => (v < 0 ? `−${formatMoney(-v)}` : formatMoney(v));
export const signedMoney = (v: number) =>
  v === 0 ? formatMoney(0) : `${v > 0 ? '+' : '−'}${formatMoney(Math.abs(v))}`;
export const pct = (part: number, whole: number) =>
  whole > 0 ? `${((part * 100) / whole).toFixed(1)}%` : '–';
export const day = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
export const avgCost = (i: InventoryReportItem) => {
  if (i.onHandMilli <= 0) return '–';
  const per = i.baseUnit === 'each' ? 1_000 : 1_000_000; // each, or one kg / L
  const unit = i.baseUnit === 'each' ? 'each' : i.baseUnit === 'g' ? 'kg' : 'L';
  return `${formatMoney(Math.round((i.valueMinor * per) / i.onHandMilli))} / ${unit}`;
};
/** Used (actual) and its value: what sales took, wasted and lost in counts. */
export const actualOf = (i: InventoryReportItem) => i.soldMilli + i.wasteMilli + i.countMilli;
export const actualValueOf = (i: InventoryReportItem) =>
  i.soldValueMinor + i.wasteValueMinor + i.countValueMinor;
export const belowPar = (i: InventoryReportItem) =>
  i.parMilli !== null && i.parMilli > 0 && i.onHandMilli < i.parMilli;

/** The rows behind each tab, shared by the page and the CSV export. */
export function reportRows(report: InventoryReport, tab: ReportTab): string[][] {
  const items = report.items;
  switch (tab) {
    case 'value':
      return [
        ['Stock item', 'Category', 'Area', 'On hand', 'Average cost', 'Value', 'Par', 'Below par'],
        ...items.map((i) => [
          i.name,
          CATEGORY_LABEL[i.category],
          i.area ?? '',
          qty(i.onHandMilli, i),
          avgCost(i),
          money(i.valueMinor),
          i.parMilli ? qty(i.parMilli, i) : '',
          belowPar(i) ? 'yes' : '',
        ]),
      ];
    case 'usage':
      return [
        ['Stock item', 'Opening', 'Received', 'Transfers', 'Used', 'Closing', 'Used value'],
        ...items.map((i) => [
          i.name,
          qty(i.openingMilli, i),
          qty(i.receivedMilli, i),
          signedQty(i.transferMilli, i),
          qty(actualOf(i), i),
          qty(i.onHandMilli, i),
          money(actualValueOf(i)),
        ]),
      ];
    case 'theoretical':
      return [
        ['Stock item', 'Should have used', 'Actually used', 'Difference', 'Value'],
        ...theoreticalRows(items).map((i) => [
          i.name,
          qty(i.soldMilli, i),
          qty(actualOf(i), i),
          signedQty(actualOf(i) - i.soldMilli, i),
          signedMoney(-(i.wasteValueMinor + i.countValueMinor)),
        ]),
      ];
    case 'waste':
      return [
        ['Stock item', 'Wasted', 'Value'],
        ...items
          .filter((i) => i.wasteMilli !== 0)
          .sort((a, b) => b.wasteValueMinor - a.wasteValueMinor)
          .map((i) => [i.name, qty(i.wasteMilli, i), money(i.wasteValueMinor)]),
      ];
    case 'prices':
      return [
        ['Received', 'Stock item', 'Supplier', 'Unit', 'Before', 'Now', 'Change'],
        ...report.priceChanges.map((p) => [
          new Date(p.receivedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
          p.itemName,
          p.supplierName,
          p.unitName,
          formatMoney(p.previousMinor),
          formatMoney(p.priceMinor),
          `${p.changePpm > 0 ? '+' : '−'}${(Math.abs(p.changePpm) / 10_000).toFixed(1)}%`,
        ]),
      ];
  }
}

/** Items that moved, the largest gap between theory and the shelf first. */
export const theoreticalRows = (items: InventoryReportItem[]) =>
  items
    .filter((i) => i.soldMilli !== 0 || actualOf(i) !== 0)
    .sort(
      (a, b) =>
        Math.abs(b.wasteValueMinor + b.countValueMinor) -
          Math.abs(a.wasteValueMinor + a.countValueMinor) || a.name.localeCompare(b.name),
    );
