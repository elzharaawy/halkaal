import { z } from 'zod';
import { uuidSchema } from './schemas';
import { salesTotalsSchema } from './shifts';

/*
 * Reports (phase 5, docs/phase-5-plan.md). A sale belongs to the day its sale entry is dated in the books, a refund
 * to the day of its reversing entry, so every report adds up to the ledger for the same days.
 */

/** The reports on the hub, in hub order. `built: false` ones show as "Later". */
export const REPORTS = [
  {
    key: 'sales-summary',
    section: 'sales',
    name: 'Sales summary',
    sub: 'Net, tax, tips, by day and hour',
    path: '/reports/sales',
    built: true,
  },
  {
    key: 'sales-items',
    section: 'sales',
    name: 'Sales by item',
    sub: 'Units, revenue, mix, margin',
    path: '/reports/sales/items',
    built: true,
  },
  {
    key: 'sales-staff',
    section: 'sales',
    name: 'Sales by staff',
    sub: 'Orders, covers, tips per person',
    path: '/reports/sales/staff',
    built: true,
  },
  {
    key: 'sales-sections',
    section: 'sales',
    name: 'Revenue by section',
    sub: 'Floor areas, takeaway, delivery, online',
    path: '/reports/sales/sections',
    built: true,
  },
  {
    key: 'sales-modifiers',
    section: 'sales',
    name: 'Modifier sales',
    sub: 'Extras sold and what they add',
    path: '/reports/sales/modifiers',
    built: true,
  },
  {
    key: 'payments',
    section: 'sales',
    name: 'Payments',
    sub: 'Every payment and refund, by method and staff',
    path: '/reports/payments',
    built: true,
  },
  {
    key: 'covers',
    section: 'operations',
    name: 'Covers & table turns',
    sub: 'Seats used, time at the table',
    path: '/reports/operations',
    built: true,
  },
  {
    key: 'kitchen-times',
    section: 'operations',
    name: 'Kitchen times',
    sub: 'Ticket to bump, by station',
    path: '/reports/operations/kitchen',
    built: true,
  },
  {
    key: 'voids-refunds',
    section: 'operations',
    name: 'Voids & refunds',
    sub: 'With reasons and approvers',
    path: '/reports/operations/voids',
    built: true,
  },
  {
    key: 'complimentary',
    section: 'operations',
    name: 'Complimentary',
    sub: 'Given free, by item, reason and staff',
    path: '/reports/operations/complimentary',
    built: true,
  },
  {
    key: 'discounts',
    section: 'operations',
    name: 'Discounts',
    sub: 'By discount, item, staff and approver',
    path: '/reports/operations/discounts',
    built: true,
  },
  {
    key: 'table-orders',
    section: 'operations',
    name: 'Table orders',
    sub: 'Sent by guests: who answered, how fast',
    path: '/reports/operations/table-orders',
    built: true,
  },
  {
    key: 'kitchen-reprints',
    section: 'operations',
    name: 'Kitchen reprints',
    sub: 'Tickets printed again: who, when and why',
    path: '/reports/operations/reprints',
    built: true,
  },
  {
    key: 'stock-value',
    section: 'inventory',
    name: 'Stock value',
    sub: 'Weighted average cost',
    path: '/reports/inventory?tab=value',
    built: true,
  },
  {
    key: 'theoretical-actual',
    section: 'inventory',
    name: 'Theoretical vs actual',
    sub: 'What sales explain',
    path: '/reports/inventory?tab=theoretical',
    built: true,
  },
  {
    key: 'waste',
    section: 'inventory',
    name: 'Waste',
    sub: 'By reason and item',
    path: '/reports/inventory?tab=waste',
    built: true,
  },
  {
    key: 'purchasing-spend',
    section: 'inventory',
    name: 'Purchasing spend',
    sub: 'By supplier and item',
    path: '/reports/purchasing',
    built: true,
  },
  {
    key: 'items-without-cost',
    section: 'inventory',
    name: 'Items without a cost',
    sub: 'Stock and dishes Tably cannot cost',
    path: '/reports/items-without-cost',
    built: true,
  },
  {
    key: 'profit-loss',
    section: 'finance',
    name: 'Profit & loss',
    sub: 'Consolidated or by location',
    path: '/finance/profit-loss',
    built: true,
  },
  {
    key: 'balance-sheet',
    section: 'finance',
    name: 'Balance sheet',
    sub: 'As of any date',
    path: '/finance/balance-sheet',
    built: true,
  },
  {
    key: 'cash-flow',
    section: 'finance',
    name: 'Cash flow',
    sub: 'Why cash went up or down',
    path: '/finance/cash-flow',
    built: true,
  },
  {
    key: 'labour',
    section: 'staff',
    name: 'Labour',
    sub: 'Cost and hours against sales, rota vs actual',
    path: '/reports/labour',
    built: true,
  },
  {
    key: 'sales-tax',
    section: 'finance',
    name: 'Sales tax report',
    sub: 'Per rate, per period',
    path: '/finance/sales-tax',
    built: true,
  },
  {
    key: 'customer-ledger',
    section: 'finance',
    name: 'Customer ledger',
    sub: 'Opening, charged, paid and closing per customer',
    path: '/reports/customer-ledger',
    built: true,
  },
  {
    key: 'supplier-aging',
    section: 'finance',
    name: 'Supplier bills by age',
    sub: 'Unpaid bills by how late, and payments',
    path: '/reports/supplier-aging',
    built: true,
  },
  {
    key: 'write-offs',
    section: 'finance',
    name: 'Write-off register',
    sub: 'Debts given up: who asked, who agreed',
    path: '/reports/write-offs',
    built: true,
  },
  {
    key: 'staff-credit',
    section: 'finance',
    name: 'Staff credit',
    sub: 'New, paid back and closing per person',
    path: '/reports/staff-credit',
    built: true,
  },
  {
    key: 'credit-transfers',
    section: 'finance',
    name: 'Credit transfers',
    sub: 'Debts moved to somebody else: who asked, who agreed',
    path: '/reports/credit-transfers',
    built: true,
  },
] as const;
export type ReportKey = (typeof REPORTS)[number]['key'];
export const REPORT_KEYS = REPORTS.map((r) => r.key) as [ReportKey, ...ReportKey[]];
export const reportKeySchema = z.enum(REPORT_KEYS);

/** Longest range a report computes on demand (slice 2 adds rollups). */
export const MAX_REPORT_DAYS = 366;

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');

export const salesSummaryQuerySchema = z.object({
  from: isoDay,
  to: isoDay,
  /** One location; left out = every location the member may see in the business. */
  locationId: uuidSchema.optional(),
  compare: z.enum(['previous', 'none']).default('previous'),
});

/** Where an order came from: taken in the venue, or ordered on the storefront (an online order, paid at the till). */
export const ORDER_CHANNELS = ['venue', 'online'] as const;
export type OrderChannel = (typeof ORDER_CHANNELS)[number];
/** The same, and sales that never were an order: typed invoices. */
export const SALES_CHANNELS = [...ORDER_CHANNELS, 'invoice'] as const;
export type SalesChannel = (typeof SALES_CHANNELS)[number];
export const SALES_CHANNEL_LABEL: Record<SalesChannel, string> = {
  venue: 'In venue',
  online: 'Online orders',
  invoice: 'Invoices',
};

/** One period of the sales summary. */
export const salesSummarySchema = z.object({
  /** Sales and refunds as the Z report counts them (before refunds come off). */
  totals: salesTotalsSchema,
  /** After refunds: what the books show for the period. */
  netMinor: z.number().int(),
  taxMinor: z.number().int(),
  tipsMinor: z.number().int(),
  /** The till's net per order: before tax, after refunds, rounded. Invoices are left out. */
  averageOrderMinor: z.number().int(),
  /** Every day of the period, net after refunds. */
  byDay: z.array(
    z.object({ day: z.string(), orders: z.number().int(), netMinor: z.number().int() }),
  ),
  /** Hour the bill was paid (0-23, location time), net before refunds. */
  byHour: z.array(
    z.object({ hour: z.number().int(), orders: z.number().int(), netMinor: z.number().int() }),
  ),
  /** Menu categories, after refunds; lines without a menu item are "Other". */
  byCategory: z.array(
    z.object({
      categoryId: uuidSchema.nullable(),
      name: z.string(),
      orders: z.number().int(),
      units: z.number().int(),
      netMinor: z.number().int(),
      taxMinor: z.number().int(),
      grossMinor: z.number().int(),
    }),
  ),
  /** Both order channels, and Invoices when there are any; after refunds, adding up to `netMinor` and `taxMinor`. */
  byChannel: z.array(
    z.object({
      channel: z.enum(SALES_CHANNELS),
      orders: z.number().int(),
      netMinor: z.number().int(),
      taxMinor: z.number().int(),
      grossMinor: z.number().int(),
    }),
  ),
  /** Typed invoices and credit notes of the period, when there are any: in the net and tax, in nothing that counts orders. */
  invoices: z.object({ issued: z.number().int(), creditNotes: z.number().int() }).optional(),
});
export type SalesSummary = z.infer<typeof salesSummarySchema>;

/** What the till sold: net sales without the invoices. */
export const tillNetOf = (s: Pick<SalesSummary, 'netMinor' | 'byChannel'>): number =>
  s.netMinor - ((s.byChannel ?? []).find((c) => c.channel === 'invoice')?.netMinor ?? 0);

/** The books for the same days and locations: revenue, sales tax and tips from the entries of sales, refunds, invoices and credit notes. */
export const ledgerSalesSchema = z.object({
  netMinor: z.number().int(),
  taxMinor: z.number().int(),
  tipsMinor: z.number().int(),
});
export type LedgerSales = z.infer<typeof ledgerSalesSchema>;

export const salesReportSchema = z.object({
  businessId: uuidSchema,
  locations: z.array(z.object({ id: uuidSchema, name: z.string() })),
  from: z.string(),
  to: z.string(),
  current: salesSummarySchema,
  previous: z.object({ from: z.string(), to: z.string(), summary: salesSummarySchema }).nullable(),
  ledger: ledgerSalesSchema,
  /** The summary's net, tax and tips after refunds equal the books (invariant 2). */
  matchesLedger: z.boolean(),
});
export type SalesReport = z.infer<typeof salesReportSchema>;

/** One menu item's sales on a day (or a range): after refunds, voids left out. Lines without a menu item by name. */
export const itemSalesSchema = z.object({
  menuItemId: uuidSchema.nullable(),
  name: z.string(),
  categoryId: uuidSchema.nullable(),
  categoryName: z.string(),
  units: z.number().int(),
  netMinor: z.number().int(),
  taxMinor: z.number().int(),
});
export type ItemSales = z.infer<typeof itemSalesSchema>;

/**
 * One person's sales: orders, covers and net (before refunds) of the orders they opened; tips of the payments they
 * took; lines they voided on those orders; refunds they gave.
 */
export const staffSalesSchema = z.object({
  name: z.string(),
  orders: z.number().int(),
  covers: z.number().int(),
  netMinor: z.number().int(),
  tipsMinor: z.number().int(),
  voids: z.number().int(),
  refunds: z.number().int(),
  refundedMinor: z.number().int(),
});
export type StaffSales = z.infer<typeof staffSalesSchema>;

/** What `daily_sales_rollups` keeps for one location and trading day (phase 5 slice 2). A cache: always rebuildable. */
export const dayRollupSchema = z.object({
  summary: salesSummarySchema,
  items: z.array(itemSalesSchema),
  staff: z.array(staffSalesSchema),
});
export type DayRollup = z.infer<typeof dayRollupSchema>;

export const MENU_CLASSES = ['star', 'plowhorse', 'puzzle', 'dog', 'no_recipe'] as const;
export type MenuClass = (typeof MENU_CLASSES)[number];

export const salesItemsQuerySchema = salesSummaryQuerySchema
  .omit({ compare: true })
  .extend({ categoryId: uuidSchema.optional() });

export const salesItemsReportSchema = z.object({
  businessId: uuidSchema,
  locations: z.array(z.object({ id: uuidSchema, name: z.string() })),
  from: z.string(),
  to: z.string(),
  categories: z.array(z.object({ id: uuidSchema, name: z.string() })),
  items: z.array(
    itemSalesSchema.extend({
      /** Share of the units sold, parts per million. */
      mixPpm: z.number().int(),
      /** One portion of the menu item's recipe in force today, at today's costs (modifiers not included). */
      costEachMinor: z.number().int().nullable(),
      /** Net per unit sold minus the cost each; null without a recipe. */
      marginEachMinor: z.number().int().nullable(),
      class: z.enum(MENU_CLASSES),
    }),
  ),
  totals: z.object({
    units: z.number().int(),
    netMinor: z.number().int(),
    costMinor: z.number().int(),
    /** Net sales of items without a recipe (not costed). */
    uncostedNetMinor: z.number().int(),
    withoutRecipe: z.number().int(),
  }),
});
export type SalesItemsReport = z.infer<typeof salesItemsReportSchema>;

export const salesStaffReportSchema = z.object({
  businessId: uuidSchema,
  locations: z.array(z.object({ id: uuidSchema, name: z.string() })),
  from: z.string(),
  to: z.string(),
  staff: z.array(staffSalesSchema),
});
export type SalesStaffReport = z.infer<typeof salesStaffReportSchema>;

/**
 * Menu engineering (Kasavana and Smith): an item is popular when its share of units is at least 70% of an even share
 * (1 / number of costed items), and profitable when its margin each is at least the units-weighted average margin of
 * the costed items. Items without a recipe are not classed.
 */
export function menuEngineering(
  items: readonly { units: number; marginEachMinor: number | null }[],
): MenuClass[] {
  const costed = items.filter((i) => i.marginEachMinor !== null && i.units > 0);
  const units = costed.reduce((s, i) => s + i.units, 0);
  if (costed.length === 0 || units === 0)
    return items.map((i) => (i.marginEachMinor === null ? 'no_recipe' : 'dog'));
  const margin = costed.reduce((s, i) => s + i.units * i.marginEachMinor!, 0) / units;
  // units / total >= 0.7 / n, kept in integers: units * n * 10 >= total * 7
  return items.map((i) => {
    if (i.marginEachMinor === null) return 'no_recipe';
    const popular = i.units > 0 && i.units * costed.length * 10 >= units * 7;
    const profitable = i.marginEachMinor >= margin;
    return popular ? (profitable ? 'star' : 'plowhorse') : profitable ? 'puzzle' : 'dog';
  });
}

export const reportFavouritesSchema = z.object({ keys: z.array(reportKeySchema) });

/** Days from `from` to `to`, both included (YYYY-MM-DD, calendar maths in UTC). */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  const end = Date.parse(`${to}T00:00:00Z`);
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= end; t += 86_400_000)
    out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/** `day` moved by `n` days. */
export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/** The period of the same length just before `from`..`to`. */
export function previousPeriod(from: string, to: string): { from: string; to: string } {
  const n = daysBetween(from, to).length;
  return { from: addDays(from, -n), to: addDays(from, -1) };
}
