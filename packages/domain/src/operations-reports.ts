import { z } from 'zod';
import { KITCHEN_LATE_MINUTES, KITCHEN_WARN_MINUTES } from './order-schemas';
import { uuidSchema } from './schemas';

/*
 * Operations reports (phase 5 slice 3): covers and table turns, kitchen times, voids and refunds. They read the
 * operational records (orders, kitchen tickets, voided lines, refunds), not the ledger: a bill belongs to its order's
 * trading day, a ticket to the trading day it was sent, a void or refund to the trading day it happened.
 */

export const operationsQuerySchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD'),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD'),
  locationId: uuidSchema.optional(),
});

/** What every report by days carries: whose, where and which days. */
export const reportHeader = {
  businessId: uuidSchema,
  locations: z.array(z.object({ id: uuidSchema, name: z.string() })),
  from: z.string(),
  to: z.string(),
};

/** Monday-first is not needed: 0 = Sunday, as `Date#getDay`. */
const slotSchema = z.object({ weekday: z.number().int(), hour: z.number().int() }).nullable();

const ticketStatsSchema = z.object({
  tickets: z.number().int(),
  averageSeconds: z.number().int(),
  p90Seconds: z.number().int(),
  late: z.number().int(),
});
export type TicketStats = z.infer<typeof ticketStatsSchema>;

export const kitchenReportSchema = z.object({
  ...reportHeader,
  warnMinutes: z.number().int(),
  lateMinutes: z.number().int(),
  all: ticketStatsSchema,
  /** The previous period of the same length, for the average (null when it had no tickets). */
  previousAverageSeconds: z.number().int().nullable(),
  /** The weekday and hour with the most late tickets. */
  latePeak: slotSchema,
  stations: z.array(
    ticketStatsSchema.extend({
      stationId: uuidSchema.nullable(),
      name: z.string(),
      /** The weekday and hour with the longest average (at least 3 tickets). */
      slowest: slotSchema,
    }),
  ),
  /** Hour the ticket was sent (location time). */
  byHour: z.array(
    z.object({
      hour: z.number().int(),
      tickets: z.number().int(),
      averageSeconds: z.number().int(),
    }),
  ),
});
export type KitchenReport = z.infer<typeof kitchenReportSchema>;

/** One bumped ticket as the kitchen report counts it. */
export interface ReportTicket {
  stationId: string | null;
  stationName: string;
  /** Sent to bumped. */
  seconds: number;
  weekday: number;
  hour: number;
}

/** Nearest-rank percentile of values sorted ascending (0 when there are none). */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1]!;
}

export function ticketStats(
  seconds: readonly number[],
  lateMinutes = KITCHEN_LATE_MINUTES,
): TicketStats {
  const sorted = [...seconds].sort((a, b) => a - b);
  return {
    tickets: sorted.length,
    averageSeconds: sorted.length
      ? Math.round(sorted.reduce((s, x) => s + x, 0) / sorted.length)
      : 0,
    p90Seconds: percentile(sorted, 90),
    late: sorted.filter((s) => s >= lateMinutes * 60).length,
  };
}

const slotKey = (t: { weekday: number; hour: number }) => t.weekday * 24 + t.hour;
const slotOf = (key: number) => ({ weekday: Math.floor(key / 24), hour: key % 24 });

/** Station rows, overall figures, the hour chart and the late peak of a set of bumped tickets. */
export function kitchenSummary(tickets: readonly ReportTicket[]) {
  const lateSeconds = KITCHEN_LATE_MINUTES * 60;
  const stations = new Map<string, ReportTicket[]>();
  for (const t of tickets) {
    const key = t.stationId ?? '';
    stations.set(key, [...(stations.get(key) ?? []), t]);
  }
  const lateBySlot = new Map<number, number>();
  for (const t of tickets)
    if (t.seconds >= lateSeconds) lateBySlot.set(slotKey(t), (lateBySlot.get(slotKey(t)) ?? 0) + 1);
  const peak = [...lateBySlot].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
  const hours = new Map<number, number[]>();
  for (const t of tickets) hours.set(t.hour, [...(hours.get(t.hour) ?? []), t.seconds]);
  return {
    warnMinutes: KITCHEN_WARN_MINUTES,
    lateMinutes: KITCHEN_LATE_MINUTES,
    all: ticketStats(tickets.map((t) => t.seconds)),
    latePeak: peak ? slotOf(peak[0]) : null,
    stations: [...stations.values()]
      .map((list) => {
        const slots = new Map<number, number[]>();
        for (const t of list) slots.set(slotKey(t), [...(slots.get(slotKey(t)) ?? []), t.seconds]);
        const slowest = [...slots]
          .filter(([, xs]) => xs.length >= 3)
          .map(([k, xs]) => [k, xs.reduce((s, x) => s + x, 0) / xs.length] as const)
          .sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
        return {
          stationId: list[0]!.stationId,
          name: list[0]!.stationName,
          ...ticketStats(list.map((t) => t.seconds)),
          slowest: slowest ? slotOf(slowest[0]) : null,
        };
      })
      .sort((a, b) => b.tickets - a.tickets || a.name.localeCompare(b.name)),
    byHour: [...hours]
      .map(([hour, xs]) => ({
        hour,
        tickets: xs.length,
        averageSeconds: Math.round(xs.reduce((s, x) => s + x, 0) / xs.length),
      }))
      .sort((a, b) => a.hour - b.hour),
  };
}

export const coversReportSchema = z.object({
  ...reportHeader,
  /** Paid bills of the period. */
  orders: z.number().int(),
  covers: z.number().int(),
  tableOrders: z.number().int(),
  /** Covers per paid bill, to one decimal. */
  coversPerOrder: z.number(),
  /** Opened to paid, bills with a table (null without any). */
  averageTableSeconds: z.number().int().nullable(),
  /** Active tables of the locations. */
  tables: z.number().int(),
  /** Bills with a table per table per trading day with sales, to one decimal. */
  turnsPerTableDay: z.number(),
  byDay: z.array(
    z.object({
      day: z.string(),
      orders: z.number().int(),
      covers: z.number().int(),
      tableOrders: z.number().int(),
      averageTableSeconds: z.number().int().nullable(),
    }),
  ),
  /** Covers by the hour the bill was opened (location time). */
  byHour: z.array(z.object({ hour: z.number().int(), covers: z.number().int() })),
});
export type CoversReport = z.infer<typeof coversReportSchema>;

/** A paid bill as the covers report counts it. */
export interface ReportBill {
  day: string;
  covers: number;
  /** Has a table (dine in at a table). */
  table: boolean;
  /** Opened to paid. */
  seconds: number;
  hour: number;
}

const round1 = (x: number) => Math.round(x * 10) / 10;

/** Covers, table time and turns of a set of paid bills; `days` lists every day of the range. */
export function coversSummary(
  bills: readonly ReportBill[],
  days: readonly string[],
  tables: number,
) {
  const avg = (xs: number[]) =>
    xs.length ? Math.round(xs.reduce((s, x) => s + x, 0) / xs.length) : null;
  const atTables = bills.filter((b) => b.table);
  const daysWithSales = new Set(bills.map((b) => b.day)).size;
  const hours = new Map<number, number>();
  for (const b of bills) hours.set(b.hour, (hours.get(b.hour) ?? 0) + b.covers);
  const covers = bills.reduce((s, b) => s + b.covers, 0);
  return {
    orders: bills.length,
    covers,
    tableOrders: atTables.length,
    coversPerOrder: bills.length ? round1(covers / bills.length) : 0,
    averageTableSeconds: avg(atTables.map((b) => b.seconds)),
    tables,
    turnsPerTableDay:
      tables > 0 && daysWithSales > 0 ? round1(atTables.length / (tables * daysWithSales)) : 0,
    byDay: days.map((day) => {
      const of = bills.filter((b) => b.day === day);
      return {
        day,
        orders: of.length,
        covers: of.reduce((s, b) => s + b.covers, 0),
        tableOrders: of.filter((b) => b.table).length,
        averageTableSeconds: avg(of.filter((b) => b.table).map((b) => b.seconds)),
      };
    }),
    byHour: [...hours].map(([hour, c]) => ({ hour, covers: c })).sort((a, b) => a.hour - b.hour),
  };
}

export const voidsRefundsReportSchema = z.object({
  ...reportHeader,
  voids: z.object({ count: z.number().int(), amountMinor: z.number().int() }),
  /** Given back, tips included. */
  refunds: z.object({ count: z.number().int(), amountMinor: z.number().int() }),
  /** Voids and refunds with a manager's approval, of all of them. */
  approved: z.number().int(),
  rows: z.array(
    z.object({
      kind: z.enum(['void', 'refund']),
      at: z.string(),
      /** The location's, to show the time as it was there. */
      timezone: z.string(),
      orderId: uuidSchema,
      orderNumber: z.number().int(),
      /** "Diavola × 1", several lines joined, or "Whole bill". */
      what: z.string(),
      amountMinor: z.number().int(),
      reason: z.string().nullable(),
      byName: z.string(),
      approvedByName: z.string().nullable(),
      /** A void the kitchen asked for: the screen that could not make the item. */
      askedByName: z.string().nullish(),
    }),
  ),
});
export type VoidsRefundsReport = z.infer<typeof voidsRefundsReportSchema>;

const compTotal = z.object({
  name: z.string(),
  quantity: z.number().int(),
  /** Menu price before tax. */
  amountMinor: z.number().int(),
});

/** What was given free on the bills that closed on the days (neither voids nor discounts). */
export const complimentaryReportSchema = z.object({
  ...reportHeader,
  quantity: z.number().int(),
  bills: z.number().int(),
  /** At menu price before tax: what the guests would have paid. It is in no sales figure. */
  amountMinor: z.number().int(),
  /** What the ingredients cost, from the ledger (5110): nothing before the location's first stock count. */
  costMinor: z.number().int(),
  byItem: z.array(compTotal),
  byReason: z.array(compTotal),
  /** Who gave it (not who approved it). */
  byStaff: z.array(compTotal),
  rows: z.array(
    z.object({
      at: z.string(),
      /** The location's, to show the time as it was there. */
      timezone: z.string(),
      orderId: uuidSchema,
      orderNumber: z.number().int(),
      item: z.string(),
      quantity: z.number().int(),
      amountMinor: z.number().int(),
      reason: z.string(),
      byName: z.string(),
      approvedByName: z.string().nullable(),
    }),
  ),
});
export type ComplimentaryReport = z.infer<typeof complimentaryReportSchema>;

const discountTotal = z.object({
  name: z.string(),
  /** How many times it was given; by item: how many lines had something off. */
  count: z.number().int(),
  amountMinor: z.number().int(),
});

/** Discounts on the bills whose sale is dated on the days, and what refunds of those days took back. */
export const discountsReportSchema = z.object({
  ...reportHeader,
  /** Given on these days' bills, before tax. */
  givenMinor: z.number().int(),
  /** The part of refunded items that had been off anyway: the discount goes back with them. */
  refundedMinor: z.number().int(),
  /** given - refunded: what the books have on 4900 for the same days. */
  amountMinor: z.number().int(),
  ledgerMinor: z.number().int(),
  bills: z.number().int(),
  /** Given after the guests had asked for the bill. */
  afterBill: z.number().int(),
  byDiscount: z.array(discountTotal),
  byItem: z.array(discountTotal),
  byStaff: z.array(discountTotal),
  byApprover: z.array(discountTotal),
  rows: z.array(
    z.object({
      at: z.string(),
      timezone: z.string(),
      orderId: uuidSchema,
      orderNumber: z.number().int(),
      discount: z.string(),
      /** The item, or null for the whole bill. */
      item: z.string().nullable(),
      amountMinor: z.number().int(),
      reason: z.string().nullable(),
      byName: z.string(),
      approvedByName: z.string().nullable(),
      afterBill: z.boolean(),
    }),
  ),
});
export type DiscountsReport = z.infer<typeof discountsReportSchema>;

/** Add amounts up by name, the most first. */
export function discountTotals(
  rows: readonly { name: string; amountMinor: number }[],
): DiscountsReport['byItem'] {
  const totals = new Map<string, z.infer<typeof discountTotal>>();
  for (const { name, amountMinor } of rows) {
    const t = totals.get(name) ?? { name, count: 0, amountMinor: 0 };
    totals.set(name, { name, count: t.count + 1, amountMinor: t.amountMinor + amountMinor });
  }
  return [...totals.values()].sort(
    (a, b) => b.amountMinor - a.amountMinor || a.name.localeCompare(b.name),
  );
}

/** The totals of the report's rows by item, reason and staff member, the most given first. */
export function complimentarySummary(rows: ComplimentaryReport['rows']) {
  const by = (key: (r: ComplimentaryReport['rows'][number]) => string) => {
    const totals = new Map<string, z.infer<typeof compTotal>>();
    for (const r of rows) {
      const name = key(r);
      const t = totals.get(name) ?? { name, quantity: 0, amountMinor: 0 };
      totals.set(name, {
        name,
        quantity: t.quantity + r.quantity,
        amountMinor: t.amountMinor + r.amountMinor,
      });
    }
    return [...totals.values()].sort(
      (a, b) => b.amountMinor - a.amountMinor || a.name.localeCompare(b.name),
    );
  };
  return {
    quantity: rows.reduce((n, r) => n + r.quantity, 0),
    bills: new Set(rows.map((r) => r.orderId)).size,
    amountMinor: rows.reduce((n, r) => n + r.amountMinor, 0),
    byItem: by((r) => r.item),
    byReason: by((r) => r.reason),
    byStaff: by((r) => r.byName),
  };
}
