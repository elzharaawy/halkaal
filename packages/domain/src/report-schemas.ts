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
    built: false,
  },
  {
    key: 'sales-staff',
    section: 'sales',
    name: 'Sales by staff',
    sub: 'Orders, covers, tips per person',
    path: '/reports/sales/staff',
    built: false,
  },
  {
    key: 'covers',
    section: 'operations',
    name: 'Covers & table turns',
    sub: 'Seats used, time at the table',
    path: '/reports/operations',
    built: false,
  },
  {
    key: 'kitchen-times',
    section: 'operations',
    name: 'Kitchen times',
    sub: 'Ticket to bump, by station',
    path: '/reports/operations/kitchen',
    built: false,
  },
  {
    key: 'voids-refunds',
    section: 'operations',
    name: 'Voids & refunds',
    sub: 'With reasons and approvers',
    path: '/reports/operations/voids',
    built: false,
  },
  {
    key: 'stock-value',
    section: 'inventory',
    name: 'Stock value',
    sub: 'Weighted average cost',
    path: '/reports/inventory',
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
    key: 'profit-loss',
    section: 'finance',
    name: 'Profit & loss',
    sub: 'Consolidated or by location',
    path: '/finance/profit-loss',
    built: false,
  },
  {
    key: 'balance-sheet',
    section: 'finance',
    name: 'Balance sheet',
    sub: 'As of any date',
    path: '/finance/balance-sheet',
    built: false,
  },
  {
    key: 'sales-tax',
    section: 'finance',
    name: 'Sales tax report',
    sub: 'Per rate, per period',
    path: '/finance/sales-tax',
    built: false,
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

/** One period of the sales summary. */
export const salesSummarySchema = z.object({
  /** Sales and refunds as the Z report counts them (before refunds come off). */
  totals: salesTotalsSchema,
  /** After refunds: what the books show for the period. */
  netMinor: z.number().int(),
  taxMinor: z.number().int(),
  tipsMinor: z.number().int(),
  /** Net per order, before tax and refunds, rounded. */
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
});
export type SalesSummary = z.infer<typeof salesSummarySchema>;

/** The books for the same days and locations: revenue, sales tax and tips from sale and refund entries. */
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
