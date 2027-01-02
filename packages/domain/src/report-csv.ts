import type { SalesTaxReport } from './bank';
import { voidApproval } from './kitchen-states';
import { formatMinor } from './money';
import type {
  ComplimentaryReport,
  DiscountsReport,
  CoversReport,
  KitchenReport,
  VoidsRefundsReport,
} from './operations-reports';
import {
  formatQuantity,
  STOCK_CATEGORIES,
  type StockBaseUnit,
  type StockCategory,
} from './quantity';
import {
  SALES_CHANNEL_LABEL,
  tillNetOf,
  type MenuClass,
  type SalesItemsReport,
  type SalesReport,
  type SalesStaffReport,
} from './report-schemas';
import {
  dayCell,
  filesTotal,
  moneyCell,
  numberCell,
  rowOf,
  timeCell,
  totalRow,
  type ReportCell,
  type ReportTable,
  type ReportValue,
} from './report-table';
import {
  valueByOwnCategory,
  type InventoryReport,
  type InventoryReportItem,
} from './stock-reports';
import { WASTE_REASON_LABEL } from './stock-schemas';
import { TABLE_REQUEST_LABEL, type TableOrdersReport } from './table-orders';
import { formatRate } from './pricing';

/*
 * Reports as tables: what HQ downloads and what a scheduled e-mail attaches (CSV, Excel or PDF) are built from the same
 * rows. The small formatters the pages share live here too.
 */

const sum = <T>(rows: readonly T[], of: (r: T) => number): number =>
  rows.reduce((n, r) => n + of(r), 0);

// ─── Sales ───────────────────────────────────────────────────────────────────

/** The summary: one row per day, then categories, channels, the totals and the books. */
export function salesTables(report: SalesReport): ReportTable[] {
  const s = report.current;
  const channels = s.byChannel ?? [];
  const before = report.previous?.summary;
  const compared = (label: string, of: (x: typeof s) => number, isMoney = true) => {
    const cell = isMoney ? (v: number) => moneyCell(v) : (v: number) => numberCell(v);
    return rowOf(label, cell(of(s)), cell(of(before!)), cell(of(s) - of(before!)));
  };
  return [
    {
      title: 'Report',
      only: 'csv',
      head: [],
      rows: [
        rowOf(
          'Sales summary',
          dayCell(report.from),
          dayCell(report.to),
          report.locations.map((l) => l.name).join(' + '),
        ),
      ],
    },
    {
      title: 'By day',
      head: ['Day', 'Orders', 'Net sales'],
      rows: [
        ...s.byDay.map((d) => rowOf(dayCell(d.day), numberCell(d.orders), moneyCell(d.netMinor))),
        filesTotal(
          'Total',
          numberCell(sum(s.byDay, (d) => d.orders)),
          moneyCell(sum(s.byDay, (d) => d.netMinor)),
        ),
      ],
    },
    {
      title: 'By category',
      head: ['Category', 'Orders', 'Units', 'Net', 'Tax', 'Gross'],
      rows: [
        ...s.byCategory.map((c) =>
          rowOf(
            c.name,
            numberCell(c.orders),
            numberCell(c.units),
            moneyCell(c.netMinor),
            moneyCell(c.taxMinor),
            moneyCell(c.grossMinor),
          ),
        ),
        // One order can hold several categories: its count does not add up, so the total leaves it out.
        filesTotal(
          'Total',
          '',
          numberCell(sum(s.byCategory, (c) => c.units)),
          moneyCell(sum(s.byCategory, (c) => c.netMinor)),
          moneyCell(sum(s.byCategory, (c) => c.taxMinor)),
          moneyCell(sum(s.byCategory, (c) => c.grossMinor)),
        ),
      ],
    },
    {
      title: 'By channel',
      head: ['Channel', 'Orders', 'Net', 'Tax', 'Gross'],
      rows: [
        ...channels.map((c) =>
          rowOf(
            SALES_CHANNEL_LABEL[c.channel],
            numberCell(c.orders),
            moneyCell(c.netMinor),
            moneyCell(c.taxMinor),
            moneyCell(c.grossMinor),
          ),
        ),
        filesTotal(
          'Total',
          numberCell(sum(channels, (c) => c.orders)),
          moneyCell(sum(channels, (c) => c.netMinor)),
          moneyCell(sum(channels, (c) => c.taxMinor)),
          moneyCell(sum(channels, (c) => c.grossMinor)),
        ),
      ],
    },
    {
      title: 'Totals',
      head: [],
      rows: [
        rowOf('Orders', numberCell(s.totals.orders)),
        rowOf('Covers', numberCell(s.totals.covers)),
        rowOf('Net sales before refunds', moneyCell(s.totals.netSalesMinor)),
        filesTotal(
          'Discounts, already off net sales',
          moneyCell((s.totals.discountsMinor ?? 0) - (s.totals.refunds.discountMinor ?? 0)),
        ),
        rowOf('Refunds (net)', moneyCell(-s.totals.refunds.netMinor)),
        ...(s.invoices ? [rowOf('Invoices (net)', moneyCell(s.netMinor - tillNetOf(s)))] : []),
        rowOf('Net sales', moneyCell(s.netMinor)),
        rowOf('Sales tax', moneyCell(s.taxMinor)),
        rowOf('Tips', moneyCell(s.tipsMinor)),
        ...s.totals.payments.map((p) => rowOf(`Paid by ${p.method}`, moneyCell(p.amountMinor))),
        rowOf('Books: net sales', moneyCell(report.ledger.netMinor)),
        rowOf('Books: sales tax', moneyCell(report.ledger.taxMinor)),
        rowOf('Books: tips', moneyCell(report.ledger.tipsMinor)),
      ],
    },
    ...(report.previous
      ? [
          {
            title: 'Compared with the period before',
            only: 'files' as const,
            head: [
              '',
              `${report.from} to ${report.to}`,
              `${report.previous.from} to ${report.previous.to}`,
              'Change',
            ],
            rows: [
              compared('Orders', (x) => x.totals.orders, false),
              compared('Covers', (x) => x.totals.covers, false),
              compared('Net sales', (x) => x.netMinor),
              compared('Sales tax', (x) => x.taxMinor),
              compared('Tips', (x) => x.tipsMinor),
            ],
          },
        ]
      : []),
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

export function itemTables(report: SalesItemsReport): ReportTable[] {
  const items = report.items;
  return [
    {
      title: 'Sales by item',
      head: [
        'Menu item',
        'Category',
        'Sold',
        'Net',
        'Tax',
        'Mix %',
        'Cost each',
        'Margin each',
        'Class',
      ],
      rows: [
        ...items.map((i) =>
          rowOf(
            i.name,
            i.categoryName,
            numberCell(i.units),
            moneyCell(i.netMinor),
            moneyCell(i.taxMinor),
            numberCell(i.mixPpm / 10_000, 1),
            i.costEachMinor === null ? '' : moneyCell(i.costEachMinor),
            i.marginEachMinor === null ? '' : moneyCell(i.marginEachMinor),
            CLASS_LABEL[i.class],
          ),
        ),
        filesTotal(
          'Total',
          '',
          numberCell(sum(items, (i) => i.units)),
          moneyCell(sum(items, (i) => i.netMinor)),
          moneyCell(sum(items, (i) => i.taxMinor)),
          '',
          '',
          '',
          '',
        ),
      ],
    },
  ];
}

export function staffTables(report: SalesStaffReport): ReportTable[] {
  const cells = (x: Omit<SalesStaffReport['staff'][number], 'name' | 'membershipId'>) => [
    numberCell(x.orders),
    numberCell(x.covers),
    moneyCell(x.netMinor),
    x.orders ? moneyCell(Math.round(x.netMinor / x.orders)) : '',
    moneyCell(x.tipsMinor),
    numberCell(x.voids),
    numberCell(x.refunds),
    moneyCell(x.refundedMinor),
  ];
  const all = report.staff;
  return [
    {
      title: 'Sales by staff',
      head: [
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
      rows: [
        ...all.map((x) => rowOf(x.name, ...cells(x))),
        filesTotal(
          'Total',
          ...cells({
            orders: sum(all, (x) => x.orders),
            covers: sum(all, (x) => x.covers),
            netMinor: sum(all, (x) => x.netMinor),
            tipsMinor: sum(all, (x) => x.tipsMinor),
            voids: sum(all, (x) => x.voids),
            refunds: sum(all, (x) => x.refunds),
            refundedMinor: sum(all, (x) => x.refundedMinor),
          }),
        ),
      ],
    },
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

export function kitchenTables(r: KitchenReport): ReportTable[] {
  const cells = (s: KitchenReport['all']) => [
    numberCell(s.tickets),
    numberCell(s.averageSeconds),
    numberCell(s.p90Seconds),
    numberCell(s.late),
  ];
  return [
    {
      title: 'Kitchen times',
      head: [
        'Station',
        'Tickets',
        'Average seconds',
        '90th percentile seconds',
        'Late',
        'Slowest hour',
      ],
      rows: [
        ...r.stations.map((s) => rowOf(s.name, ...cells(s), slotLabel(s.slowest))),
        totalRow('All', ...cells(r.all), ''),
      ],
    },
  ];
}

export function coversTables(r: CoversReport): ReportTable[] {
  return [
    {
      title: 'Covers and table turns',
      head: ['Day', 'Bills', 'Covers', 'Bills with a table', 'Average seconds at the table'],
      rows: [
        ...r.byDay.map((d) =>
          rowOf(
            dayCell(d.day),
            numberCell(d.orders),
            numberCell(d.covers),
            numberCell(d.tableOrders),
            d.averageTableSeconds === null ? '' : numberCell(d.averageTableSeconds),
          ),
        ),
        filesTotal(
          'Total',
          numberCell(r.orders),
          numberCell(r.covers),
          numberCell(r.tableOrders),
          r.averageTableSeconds === null ? '' : numberCell(r.averageTableSeconds),
        ),
      ],
    },
  ];
}

export function complimentaryTables(r: ComplimentaryReport): ReportTable[] {
  const total = (label: string, rows: ComplimentaryReport['byItem']): ReportTable => ({
    title: `By ${label.toLowerCase()}`,
    head: [label, 'Quantity', 'Menu price before tax'],
    rows: rows.map((t) => rowOf(t.name, numberCell(t.quantity), moneyCell(t.amountMinor))),
  });
  return [
    {
      title: 'Complimentary',
      head: [
        'When',
        'Order',
        'Item',
        'Quantity',
        'Menu price before tax',
        'Reason',
        'By',
        'Approved by',
      ],
      rows: [
        ...r.rows.map((x) =>
          rowOf(
            timeCell(x.at, x.timezone),
            numberCell(x.orderNumber),
            x.item,
            numberCell(x.quantity),
            moneyCell(x.amountMinor),
            x.reason,
            x.byName,
            x.approvedByName ?? '',
          ),
        ),
        totalRow('All', '', '', numberCell(r.quantity), moneyCell(r.amountMinor), '', '', ''),
      ],
    },
    total('Item', r.byItem),
    total('Reason', r.byReason),
    total('Staff', r.byStaff),
    {
      title: 'Cost',
      head: [],
      rows: [rowOf('Cost of ingredients', '', moneyCell(r.costMinor))],
    },
  ];
}

export function tableOrdersTables(r: TableOrdersReport): ReportTable[] {
  const time = (seconds: number | null) => (seconds === null ? '' : numberCell(seconds));
  return [
    {
      title: 'Table orders',
      head: [
        'Sent',
        'Location',
        'Table',
        'Items',
        'With tax',
        'Result',
        'Reason',
        'Answered by',
        'Seconds to answer',
        'Bill',
      ],
      rows: r.rows.map((x) =>
        rowOf(
          timeCell(x.at, x.timezone),
          x.locationName,
          x.tableName,
          x.items,
          moneyCell(x.totalMinor),
          TABLE_REQUEST_LABEL[x.status],
          x.rejectReason ?? '',
          x.byName ?? '',
          time(x.seconds),
          x.orderNumber === null ? '' : numberCell(x.orderNumber),
        ),
      ),
    },
    {
      title: 'By waiter',
      head: ['Who', 'Accepted', 'Rejected', 'Not answered', 'Average seconds to accept'],
      rows: [
        ...r.byWaiter.map((w) =>
          rowOf(
            w.name,
            numberCell(w.accepted),
            numberCell(w.rejected),
            '',
            time(w.averageAcceptSeconds),
          ),
        ),
        ...(r.expired ? [rowOf('Nobody', '', '', numberCell(r.expired), '')] : []),
        totalRow(
          'All',
          numberCell(r.accepted),
          numberCell(r.rejected),
          numberCell(r.expired),
          time(r.averageAcceptSeconds),
        ),
      ],
    },
    {
      title: 'Put on bills',
      head: [],
      rows: [rowOf('Accepted, with tax', moneyCell(r.acceptedMinor))],
    },
  ];
}

export function discountTables(r: DiscountsReport): ReportTable[] {
  const total = (label: string, rows: DiscountsReport['byItem']): ReportTable => ({
    title: `By ${label.toLowerCase()}`,
    head: [label, 'Times', 'Discount before tax'],
    rows: rows.map((t) => rowOf(t.name, numberCell(t.count), moneyCell(t.amountMinor))),
  });
  return [
    {
      title: 'Discounts',
      head: [
        'When',
        'Order',
        'Discount',
        'On',
        'Amount before tax',
        'Reason',
        'By',
        'Approved by',
        'After the bill was asked for',
      ],
      rows: [
        ...r.rows.map((x) =>
          rowOf(
            timeCell(x.at, x.timezone),
            numberCell(x.orderNumber),
            x.discount,
            x.item ?? 'Whole bill',
            moneyCell(x.amountMinor),
            x.reason ?? '',
            x.byName,
            x.approvedByName ?? '',
            x.afterBill ? 'Yes' : '',
          ),
        ),
        totalRow('Given', '', '', '', moneyCell(r.givenMinor), '', '', '', ''),
        totalRow('Taken back by refunds', '', '', '', moneyCell(-r.refundedMinor), '', '', '', ''),
        totalRow('All (account 4900)', '', '', '', moneyCell(r.amountMinor), '', '', '', ''),
      ],
    },
    total('Discount', r.byDiscount),
    total('Item', r.byItem),
    total('Staff', r.byStaff),
    total('Approver', r.byApprover),
  ];
}

export type VoidsKind = 'void' | 'refund';
export const voidsKindOf = (v: string | null): VoidsKind | null =>
  v === 'void' || v === 'refund' ? v : null;

/** Every void and refund, or only one kind (the page's filter). */
export function voidsTables(r: VoidsRefundsReport, kind: VoidsKind | null = null): ReportTable[] {
  const rows = r.rows.filter((x) => kind === null || x.kind === kind);
  const total = (label: string, t: { amountMinor: number }) =>
    filesTotal(label, '', '', '', moneyCell(t.amountMinor), '', '', '');
  return [
    {
      title: 'Voids and refunds',
      head: ['When', 'Kind', 'Order', 'What', 'Amount', 'Reason', 'By', 'Approved by'],
      rows: [
        ...rows.map((x) =>
          rowOf(
            timeCell(x.at, x.timezone),
            x.kind,
            numberCell(x.orderNumber),
            x.what,
            moneyCell(x.amountMinor),
            x.reason ?? '',
            x.byName,
            voidApproval(x) ?? '',
          ),
        ),
        ...(kind === 'refund' ? [] : [total('Total voids', r.voids)]),
        ...(kind === 'void' ? [] : [total('Total refunds', r.refunds)]),
      ],
    },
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

/** What one kg, litre or piece costs on average; null with nothing on hand. */
/** What one kg, litre or each costs when a quantity has this value; null for nothing. */
export function costPerUnit(
  valueMinor: number,
  qtyMilli: number,
  unit: StockBaseUnit,
): { minor: number; per: string } | null {
  if (qtyMilli <= 0) return null;
  const size = unit === 'each' ? 1_000 : 1_000_000; // each, or one kg / L
  return {
    minor: Math.round((valueMinor * size) / qtyMilli),
    per: unit === 'each' ? 'each' : unit === 'g' ? 'kg' : 'L',
  };
}
const averageCost = (i: InventoryReportItem) =>
  costPerUnit(i.valueMinor, i.onHandMilli, i.baseUnit);
export function averageCostLabel(i: InventoryReportItem): string {
  const cost = averageCost(i);
  return cost ? `${formatMinor(cost.minor)} / ${cost.per}` : '–';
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

export const quantityCell = (
  milli: number,
  i: Unit,
  text = reportQuantity(milli, i),
): ReportValue => ({
  type: 'quantity',
  milli,
  unit: i.baseUnit,
  text,
});
const signedQuantityCell = (milli: number, i: Unit) =>
  quantityCell(milli, i, signedQuantity(milli, i));
const shownMoney = (v: number) => moneyCell(v, reportMoney(v));

/** What was wasted, most money first (the Waste tab). */
export const wastedItems = (items: readonly InventoryReportItem[]): InventoryReportItem[] =>
  items.filter((i) => i.wasteMilli !== 0).sort((a, b) => b.wasteValueMinor - a.wasteValueMinor);

/** The table behind each tab of the inventory reports, then the tab's totals. */
export function inventoryTables(report: InventoryReport, tab: InventoryReportTab): ReportTable[] {
  const items = report.items;
  const value = sum(items, (i) => i.valueMinor);
  switch (tab) {
    case 'value': {
      const own = valueByOwnCategory(items);
      const share = (v: number): ReportCell =>
        value > 0
          ? { type: 'percent', value: v / value, text: `${((v * 100) / value).toFixed(1)}%` }
          : '';
      const rows = (withOwn: boolean) =>
        items.map((i) => {
          const cost = averageCost(i);
          return rowOf(
            i.name,
            ...(withOwn ? [i.ownCategory?.name ?? 'No category'] : []),
            STOCK_CATEGORY_LABEL[i.category],
            i.area ?? '',
            quantityCell(i.onHandMilli, i),
            cost ? moneyCell(cost.minor, averageCostLabel(i), cost.per) : '–',
            shownMoney(i.valueMinor),
            i.parMilli ? quantityCell(i.parMilli, i) : '',
            belowPar(i) ? 'yes' : '',
          );
        });
      const after = ['Area', 'On hand', 'Average cost', 'Value', 'Par', 'Below par'];
      return [
        // The CSV keeps its columns, where "Category" is the type.
        {
          title: 'Stock value',
          only: 'csv',
          head: ['Stock item', 'Category', ...after],
          rows: rows(false),
        },
        {
          title: 'By category',
          only: 'files',
          head: ['Category', 'Items', 'Value', 'Share'],
          rows: [
            ...own.map((g) =>
              rowOf(
                g.isActive ? g.name : `${g.name} (archived)`,
                numberCell(g.items),
                moneyCell(g.valueMinor),
                share(g.valueMinor),
              ),
            ),
            totalRow('Total', numberCell(sum(own, (g) => g.items)), moneyCell(value), share(value)),
          ],
        },
        {
          title: 'Stock value',
          only: 'files',
          head: ['Stock item', 'Category', 'Type', ...after],
          rows: [...rows(true), totalRow('Total', '', '', '', '', '', moneyCell(value), '', '')],
        },
        {
          title: 'By type',
          only: 'files',
          head: ['Type', 'Value'],
          rows: [
            ...STOCK_CATEGORIES.map((c) =>
              rowOf(
                STOCK_CATEGORY_LABEL[c],
                moneyCell(
                  sum(
                    items.filter((i) => i.category === c),
                    (i) => i.valueMinor,
                  ),
                ),
              ),
            ),
            totalRow('Total', moneyCell(value)),
          ],
        },
      ];
    }
    case 'usage':
      return [
        {
          title: 'Usage',
          head: ['Stock item', 'Opening', 'Received', 'Transfers', 'Used', 'Closing', 'Used value'],
          rows: [
            ...items.map((i) =>
              rowOf(
                i.name,
                quantityCell(i.openingMilli, i),
                quantityCell(i.receivedMilli, i),
                signedQuantityCell(i.transferMilli, i),
                quantityCell(actualOf(i), i),
                quantityCell(i.onHandMilli, i),
                shownMoney(actualValueOf(i)),
              ),
            ),
            filesTotal('Total', '', '', '', '', '', moneyCell(sum(items, actualValueOf))),
          ],
        },
      ];
    case 'theoretical': {
      const rows = theoreticalRows(items);
      const gap = (i: InventoryReportItem) => -(i.wasteValueMinor + i.countValueMinor) || 0;
      return [
        {
          title: 'Theoretical vs actual',
          head: ['Stock item', 'Should have used', 'Actually used', 'Difference', 'Value'],
          rows: [
            ...rows.map((i) =>
              rowOf(
                i.name,
                quantityCell(i.soldMilli, i),
                quantityCell(actualOf(i), i),
                signedQuantityCell(actualOf(i) - i.soldMilli, i),
                moneyCell(gap(i), signedReportMoney(gap(i))),
              ),
            ),
            filesTotal('Total', '', '', '', moneyCell(sum(rows, gap))),
          ],
        },
        {
          title: 'Cost of sales',
          only: 'files',
          head: [],
          rows: [
            rowOf('Theoretical cost of sales', moneyCell(report.theoreticalMinor)),
            rowOf('Actual cost of sales', moneyCell(report.actualMinor)),
            rowOf('Difference', moneyCell(report.theoreticalMinor - report.actualMinor)),
            rowOf('Net sales', moneyCell(report.salesNetMinor)),
            rowOf('Sold without a recipe', numberCell(report.soldWithoutRecipe)),
          ],
        },
        wasteByReason(report),
      ];
    }
    case 'waste': {
      const rows = wastedItems(items);
      return [
        {
          title: 'Waste',
          head: ['Stock item', 'Wasted', 'Value'],
          rows: [
            ...rows.map((i) =>
              rowOf(i.name, quantityCell(i.wasteMilli, i), shownMoney(i.wasteValueMinor)),
            ),
            filesTotal('Total', '', moneyCell(sum(rows, (i) => i.wasteValueMinor))),
          ],
        },
        wasteByReason(report),
      ];
    }
    case 'prices':
      return [
        {
          title: 'Price changes',
          head: ['Received', 'Stock item', 'Supplier', 'Unit', 'Before', 'Now', 'Change'],
          rows: report.priceChanges.map((p) =>
            rowOf(
              {
                type: 'time',
                at: p.receivedAt,
                dateOnly: true,
                text: new Date(p.receivedAt).toLocaleDateString('en-US', {
                  month: 'short',
                  day: 'numeric',
                  timeZone: report.timezone,
                }),
              },
              p.itemName,
              p.supplierName,
              p.unitName,
              moneyCell(p.previousMinor, formatMinor(p.previousMinor)),
              moneyCell(p.priceMinor, formatMinor(p.priceMinor)),
              {
                type: 'percent',
                value: p.changePpm / 1_000_000,
                text: `${p.changePpm > 0 ? '+' : '−'}${(Math.abs(p.changePpm) / 10_000).toFixed(1)}%`,
              },
            ),
          ),
        },
      ];
  }
}

function wasteByReason(report: InventoryReport): ReportTable {
  return {
    title: 'Waste by reason',
    only: 'files',
    head: ['Reason', 'Value'],
    rows: [
      ...report.waste.map((w) => rowOf(WASTE_REASON_LABEL[w.reason], moneyCell(w.valueMinor))),
      totalRow('Total', moneyCell(sum(report.waste, (w) => w.valueMinor))),
    ],
  };
}

// ─── Sales tax ───────────────────────────────────────────────────────────────

export function salesTaxTables(r: SalesTaxReport): ReportTable[] {
  const cells = (x: {
    taxableMinor: number;
    collectedMinor: number;
    refundedMinor: number;
    netTaxMinor: number;
  }): ReportCell[] => [
    moneyCell(x.taxableMinor),
    moneyCell(x.collectedMinor),
    moneyCell(-x.refundedMinor || 0),
    moneyCell(x.netTaxMinor),
  ];
  return [
    {
      title: 'Sales tax',
      head: ['Rate', 'Location', 'Taxable sales', 'Tax collected', 'Refunded', 'Net tax'],
      rows: [
        ...r.rows.map((x) =>
          rowOf(`${x.name} ${formatRate(x.ratePpm)}`, x.locationName, ...cells(x)),
        ),
        totalRow('Total', '', ...cells(r)),
        ...(r.exempt ?? []).map((x) =>
          rowOf('Exempt customers, no tax', x.locationName, moneyCell(x.netMinor), '', '', ''),
        ),
        rowOf('Paid', '', '', '', '', moneyCell(r.paidMinor)),
        totalRow('Due', '', '', '', '', moneyCell(r.dueMinor)),
      ],
    },
  ];
}
