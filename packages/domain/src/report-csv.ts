import type { SalesTaxReport } from './bank';
import { formatMinor } from './money';
import type {
  ComplimentaryReport,
  CoversReport,
  KitchenReport,
  VoidsRefundsReport,
} from './operations-reports';
import { formatQuantity, type StockCategory } from './quantity';
import {
  SALES_CHANNEL_LABEL,
  type MenuClass,
  type SalesItemsReport,
  type SalesReport,
  type SalesStaffReport,
} from './report-schemas';
import type { InventoryReport, InventoryReportItem } from './stock-reports';
import { formatRate } from './pricing';

/*
 * Reports as rows of a CSV: what HQ downloads and what a scheduled e-mail attaches are the same file. The small
 * formatters the pages share live here too.
 */

/** Amounts in a CSV are plain numbers ("1234.56", "-5.00"), so a spreadsheet can add them up. */
export const csvAmount = (minor: number): string => (minor / 100).toFixed(2);

/** Rows as a CSV file body (UTF-8 with a BOM, for spreadsheets). */
export const csvOf = (rows: readonly (readonly string[])[]): string =>
  `\uFEFF${rows
    .map((row) => row.map((v) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(','))
    .join('\r\n')}\r\n`;

// ─── Sales ───────────────────────────────────────────────────────────────────

/** The CSV of the summary: one row per day, then categories, then the totals and the books. */
export function salesRows(report: SalesReport): string[][] {
  const s = report.current;
  return [
    ['Sales summary', report.from, report.to, report.locations.map((l) => l.name).join(' + ')],
    [],
    ['Day', 'Orders', 'Net sales'],
    ...s.byDay.map((d) => [d.day, String(d.orders), csvAmount(d.netMinor)]),
    [],
    ['Category', 'Orders', 'Units', 'Net', 'Tax', 'Gross'],
    ...s.byCategory.map((c) => [
      c.name,
      String(c.orders),
      String(c.units),
      csvAmount(c.netMinor),
      csvAmount(c.taxMinor),
      csvAmount(c.grossMinor),
    ]),
    [],
    ['Channel', 'Orders', 'Net', 'Tax', 'Gross'],
    ...(s.byChannel ?? []).map((c) => [
      SALES_CHANNEL_LABEL[c.channel],
      String(c.orders),
      csvAmount(c.netMinor),
      csvAmount(c.taxMinor),
      csvAmount(c.grossMinor),
    ]),
    [],
    ['Orders', String(s.totals.orders)],
    ['Covers', String(s.totals.covers)],
    ['Net sales before refunds', csvAmount(s.totals.netSalesMinor)],
    ['Refunds (net)', csvAmount(-s.totals.refunds.netMinor)],
    ['Net sales', csvAmount(s.netMinor)],
    ['Sales tax', csvAmount(s.taxMinor)],
    ['Tips', csvAmount(s.tipsMinor)],
    ...s.totals.payments.map((p) => [`Paid by ${p.method}`, csvAmount(p.amountMinor)]),
    ['Books: net sales', csvAmount(report.ledger.netMinor)],
    ['Books: sales tax', csvAmount(report.ledger.taxMinor)],
    ['Books: tips', csvAmount(report.ledger.tipsMinor)],
  ];
}

/** Menu engineering classes as shown (design `sales-by-item`). */
export const CLASS_LABEL: Record<MenuClass, string> = {
  star: 'Star',
  plowhorse: 'Plowhorse',
  puzzle: 'Puzzle',
  dog: 'Dog',
  no_recipe: 'No recipe',
};

export function itemRows(report: SalesItemsReport): string[][] {
  return [
    ['Menu item', 'Category', 'Sold', 'Net', 'Tax', 'Mix %', 'Cost each', 'Margin each', 'Class'],
    ...report.items.map((i) => [
      i.name,
      i.categoryName,
      String(i.units),
      csvAmount(i.netMinor),
      csvAmount(i.taxMinor),
      (i.mixPpm / 10_000).toFixed(1),
      i.costEachMinor === null ? '' : csvAmount(i.costEachMinor),
      i.marginEachMinor === null ? '' : csvAmount(i.marginEachMinor),
      CLASS_LABEL[i.class],
    ]),
  ];
}

export function staffRows(report: SalesStaffReport): string[][] {
  return [
    [
      'Staff',
      'Orders',
      'Covers',
      'Net sales',
      'Average order',
      'Tips',
      'Voids',
      'Refunds',
      'Refunded',
    ],
    ...report.staff.map((x) => [
      x.name,
      String(x.orders),
      String(x.covers),
      csvAmount(x.netMinor),
      x.orders ? csvAmount(Math.round(x.netMinor / x.orders)) : '',
      csvAmount(x.tipsMinor),
      String(x.voids),
      String(x.refunds),
      csvAmount(x.refundedMinor),
    ]),
  ];
}

// ─── Operations ──────────────────────────────────────────────────────────────

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "Fri 8 pm". */
export function slotLabel(slot: { weekday: number; hour: number } | null): string {
  if (!slot) return '–';
  const h = slot.hour % 12 || 12;
  return `${WEEKDAYS[slot.weekday] ?? ''} ${h} ${slot.hour < 12 ? 'am' : 'pm'}`;
}

export function kitchenRows(r: KitchenReport): string[][] {
  return [
    ['Station', 'Tickets', 'Average seconds', '90th percentile seconds', 'Late', 'Slowest hour'],
    ...r.stations.map((s) => [
      s.name,
      String(s.tickets),
      String(s.averageSeconds),
      String(s.p90Seconds),
      String(s.late),
      slotLabel(s.slowest),
    ]),
    [
      'All',
      String(r.all.tickets),
      String(r.all.averageSeconds),
      String(r.all.p90Seconds),
      String(r.all.late),
      '',
    ],
  ];
}

export function coversRows(r: CoversReport): string[][] {
  return [
    ['Day', 'Bills', 'Covers', 'Bills with a table', 'Average seconds at the table'],
    ...r.byDay.map((d) => [
      d.day,
      String(d.orders),
      String(d.covers),
      String(d.tableOrders),
      d.averageTableSeconds === null ? '' : String(d.averageTableSeconds),
    ]),
  ];
}

export function complimentaryRows(r: ComplimentaryReport): string[][] {
  const total = (label: string, rows: ComplimentaryReport['byItem']) => [
    [],
    [label, 'Quantity', 'Menu price before tax'],
    ...rows.map((t) => [t.name, String(t.quantity), csvAmount(t.amountMinor)]),
  ];
  return [
    ['When', 'Order', 'Item', 'Quantity', 'Menu price before tax', 'Reason', 'By', 'Approved by'],
    ...r.rows.map((x) => [
      x.at,
      String(x.orderNumber),
      x.item,
      String(x.quantity),
      csvAmount(x.amountMinor),
      x.reason,
      x.byName,
      x.approvedByName ?? '',
    ]),
    ['All', '', '', String(r.quantity), csvAmount(r.amountMinor), '', '', ''],
    ...total('Item', r.byItem),
    ...total('Reason', r.byReason),
    ...total('Staff', r.byStaff),
    [],
    ['Cost of ingredients', '', csvAmount(r.costMinor)],
  ];
}

export function voidsRows(r: VoidsRefundsReport): string[][] {
  return [
    ['When', 'Kind', 'Order', 'What', 'Amount', 'Reason', 'By', 'Approved by'],
    ...r.rows.map((x) => [
      x.at,
      x.kind,
      String(x.orderNumber),
      x.what,
      csvAmount(x.amountMinor),
      x.reason ?? '',
      x.byName,
      x.approvedByName ?? '',
    ]),
  ];
}

// ─── Inventory ───────────────────────────────────────────────────────────────

/** Tabs of the inventory reports, each with its own rows. */
export const INVENTORY_REPORT_TABS = [
  { key: 'value', label: 'Stock value' },
  { key: 'usage', label: 'Usage' },
  { key: 'theoretical', label: 'Theoretical vs actual' },
  { key: 'waste', label: 'Waste' },
  { key: 'prices', label: 'Price changes' },
] as const;
export type InventoryReportTab = (typeof INVENTORY_REPORT_TABS)[number]['key'];

export const STOCK_CATEGORY_LABEL: Record<StockCategory, string> = {
  food: 'Food',
  beverage: 'Beverage',
  packaging: 'Packaging',
};

type Unit = Pick<InventoryReportItem, 'baseUnit'>;
export const reportQuantity = (milli: number, i: Unit): string =>
  `${milli < 0 ? '−' : ''}${formatQuantity(Math.abs(milli), i.baseUnit)}`;
export const signedQuantity = (milli: number, i: Unit): string =>
  milli === 0
    ? reportQuantity(0, i)
    : `${milli > 0 ? '+' : '−'}${formatQuantity(Math.abs(milli), i.baseUnit)}`;
/** "$1,234.56", a negative with a real minus. */
export const reportMoney = (v: number): string => (v < 0 ? `−${formatMinor(-v)}` : formatMinor(v));
export const signedReportMoney = (v: number): string =>
  v === 0 ? formatMinor(0) : `${v > 0 ? '+' : '−'}${formatMinor(Math.abs(v))}`;

export function averageCostLabel(i: InventoryReportItem): string {
  if (i.onHandMilli <= 0) return '–';
  const per = i.baseUnit === 'each' ? 1_000 : 1_000_000; // each, or one kg / L
  const unit = i.baseUnit === 'each' ? 'each' : i.baseUnit === 'g' ? 'kg' : 'L';
  return `${formatMinor(Math.round((i.valueMinor * per) / i.onHandMilli))} / ${unit}`;
}
/** Used (actual) and its value: what sales took, wasted and lost in counts. */
export const actualOf = (i: InventoryReportItem): number =>
  i.soldMilli + i.wasteMilli + i.countMilli;
export const actualValueOf = (i: InventoryReportItem): number =>
  i.soldValueMinor + i.wasteValueMinor + i.countValueMinor;
export const belowPar = (i: InventoryReportItem): boolean =>
  i.parMilli !== null && i.parMilli > 0 && i.onHandMilli < i.parMilli;

/** Items that moved, the largest gap between theory and the shelf first. */
export const theoreticalRows = (items: readonly InventoryReportItem[]): InventoryReportItem[] =>
  items
    .filter((i) => i.soldMilli !== 0 || actualOf(i) !== 0)
    .sort(
      (a, b) =>
        Math.abs(b.wasteValueMinor + b.countValueMinor) -
          Math.abs(a.wasteValueMinor + a.countValueMinor) || a.name.localeCompare(b.name),
    );

/** The rows behind each tab of the inventory reports. */
export function inventoryRows(report: InventoryReport, tab: InventoryReportTab): string[][] {
  const items = report.items;
  switch (tab) {
    case 'value':
      return [
        ['Stock item', 'Category', 'Area', 'On hand', 'Average cost', 'Value', 'Par', 'Below par'],
        ...items.map((i) => [
          i.name,
          STOCK_CATEGORY_LABEL[i.category],
          i.area ?? '',
          reportQuantity(i.onHandMilli, i),
          averageCostLabel(i),
          reportMoney(i.valueMinor),
          i.parMilli ? reportQuantity(i.parMilli, i) : '',
          belowPar(i) ? 'yes' : '',
        ]),
      ];
    case 'usage':
      return [
        ['Stock item', 'Opening', 'Received', 'Transfers', 'Used', 'Closing', 'Used value'],
        ...items.map((i) => [
          i.name,
          reportQuantity(i.openingMilli, i),
          reportQuantity(i.receivedMilli, i),
          signedQuantity(i.transferMilli, i),
          reportQuantity(actualOf(i), i),
          reportQuantity(i.onHandMilli, i),
          reportMoney(actualValueOf(i)),
        ]),
      ];
    case 'theoretical':
      return [
        ['Stock item', 'Should have used', 'Actually used', 'Difference', 'Value'],
        ...theoreticalRows(items).map((i) => [
          i.name,
          reportQuantity(i.soldMilli, i),
          reportQuantity(actualOf(i), i),
          signedQuantity(actualOf(i) - i.soldMilli, i),
          signedReportMoney(-(i.wasteValueMinor + i.countValueMinor)),
        ]),
      ];
    case 'waste':
      return [
        ['Stock item', 'Wasted', 'Value'],
        ...items
          .filter((i) => i.wasteMilli !== 0)
          .sort((a, b) => b.wasteValueMinor - a.wasteValueMinor)
          .map((i) => [i.name, reportQuantity(i.wasteMilli, i), reportMoney(i.wasteValueMinor)]),
      ];
    case 'prices':
      return [
        ['Received', 'Stock item', 'Supplier', 'Unit', 'Before', 'Now', 'Change'],
        ...report.priceChanges.map((p) => [
          new Date(p.receivedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
          p.itemName,
          p.supplierName,
          p.unitName,
          formatMinor(p.previousMinor),
          formatMinor(p.priceMinor),
          `${p.changePpm > 0 ? '+' : '−'}${(Math.abs(p.changePpm) / 10_000).toFixed(1)}%`,
        ]),
      ];
  }
}

// ─── Sales tax ───────────────────────────────────────────────────────────────

export function salesTaxRows(r: SalesTaxReport): string[][] {
  const row = (x: {
    taxableMinor: number;
    collectedMinor: number;
    refundedMinor: number;
    netTaxMinor: number;
  }) => [
    csvAmount(x.taxableMinor),
    csvAmount(x.collectedMinor),
    csvAmount(-x.refundedMinor || 0),
    csvAmount(x.netTaxMinor),
  ];
  return [
    ['Rate', 'Location', 'Taxable sales', 'Tax collected', 'Refunded', 'Net tax'],
    ...r.rows.map((x) => [`${x.name} ${formatRate(x.ratePpm)}`, x.locationName, ...row(x)]),
    ['Total', '', ...row(r)],
    ['Paid', '', '', '', '', csvAmount(r.paidMinor)],
    ['Due', '', '', '', '', csvAmount(r.dueMinor)],
  ];
}
