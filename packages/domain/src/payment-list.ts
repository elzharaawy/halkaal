import { z } from 'zod';
import { PAYMENT_CHECK_OUTCOMES, paymentCheckStateSchema } from './payment-checks';
import { PAYMENT_KINDS, PAYMENT_METHODS } from './payments';
import {
  dayCell,
  filesTotal,
  moneyCell,
  numberCell,
  rowOf,
  timeCell,
  type ReportTable,
} from './report-table';
import { uuidSchema } from './schemas';

/**
 * Every payment and refund. Each counts on the day its sale or refund is in the books, like the sales report, so the
 * totals are the report's. Money taken towards a bill that is still open is listed too, but counts nowhere yet.
 */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');
const cents = z.number().int();

export const PAYMENTS_PAGE_SIZE = 50;
export const PAYMENTS_MAX_LIMIT = 1000;

export const paymentListQuerySchema = z.object({
  from: day,
  to: day,
  locationId: uuidSchema.optional(),
  kind: z.enum(PAYMENT_KINDS).optional(),
  method: z.enum(PAYMENT_METHODS).optional(),
  /** Who took the payment or gave the refund. */
  membershipId: uuidSchema.optional(),
  /** Payments a waiter took that wait for a check, have a problem, or were confirmed. */
  check: z.enum(['to_check', ...PAYMENT_CHECK_OUTCOMES]).optional(),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(PAYMENTS_MAX_LIMIT).default(PAYMENTS_PAGE_SIZE),
});

export const paymentRowSchema = z.object({
  id: uuidSchema,
  /** The day it counts on (still open: the trading day it was taken). */
  day,
  at: z.string(),
  timezone: z.string(),
  orderId: uuidSchema,
  orderNumber: z.number().int(),
  locationName: z.string(),
  kind: z.enum(PAYMENT_KINDS),
  method: z.enum(PAYMENT_METHODS),
  staffName: z.string(),
  amountMinor: cents,
  tipMinor: cents,
  /** Card machine's approval code. */
  reference: z.string().nullable(),
  /** The part of a split bill, or why a refund was given. */
  detail: z.string().nullable(),
  approvedByName: z.string().nullable(),
  /** Its bill is not paid in full yet: not in any total. */
  billOpen: z.boolean(),
  /** Whether somebody checked it; null when nobody has to. */
  check: paymentCheckStateSchema.nullable(),
  /** The day it belongs to, when that month was locked and it posted later. */
  lateOf: day.nullable(),
});
export type PaymentRow = z.infer<typeof paymentRowSchema>;

export const paymentTotalSchema = z.object({
  method: z.enum(PAYMENT_METHODS),
  payments: z.number().int(),
  amountMinor: cents,
  tipMinor: cents,
  refunds: z.number().int(),
  /** Given back, tips included. */
  refundedMinor: cents,
});
export type PaymentTotal = z.infer<typeof paymentTotalSchema>;

export const paymentListSchema = z.object({
  businessId: uuidSchema,
  locations: z.array(z.object({ id: uuidSchema, name: z.string() })),
  from: day,
  to: day,
  rows: z.array(paymentRowSchema),
  total: z.number().int(),
  offset: z.number().int(),
  limit: z.number().int(),
  /** Of every row the filters leave, bills still open aside. */
  totals: z.array(paymentTotalSchema),
  open: z.object({ count: z.number().int(), amountMinor: cents }),
  /** Compared with the sales report for the same days and locations; null while kind, method, staff or check is filtered. */
  matchesSales: z.boolean().nullable(),
  staff: z.array(z.object({ id: uuidSchema, name: z.string() })),
});
export type PaymentList = z.infer<typeof paymentListSchema>;

/** Taken with tips, less what was given back. */
export const netTaken = (t: Pick<PaymentTotal, 'amountMinor' | 'tipMinor' | 'refundedMinor'>) =>
  t.amountMinor + t.tipMinor - t.refundedMinor;

export const METHOD_LABEL = { cash: 'Cash', card: 'Card', account: 'Guest credit' } as const;

export function paymentTables(list: PaymentList): ReportTable[] {
  const sign = (r: PaymentRow) => (r.kind === 'refund' ? -1 : 1);
  const all = (of: (t: PaymentTotal) => number) => list.totals.reduce((n, t) => n + of(t), 0);
  return [
    {
      title: 'Payments',
      head: [
        'Day',
        'Taken at',
        'Order',
        'Location',
        'Kind',
        'Method',
        'Staff',
        'Amount',
        'Tip',
        'Total',
        'Approval code',
        'Detail',
        'Approved by',
        'Status',
      ],
      rows: list.rows.map((r) =>
        rowOf(
          dayCell(r.day),
          timeCell(r.at, r.timezone),
          numberCell(r.orderNumber),
          r.locationName,
          r.kind === 'refund' ? 'Refund' : 'Payment',
          METHOD_LABEL[r.method],
          r.staffName,
          moneyCell(sign(r) * r.amountMinor),
          moneyCell(sign(r) * r.tipMinor || 0),
          moneyCell(sign(r) * (r.amountMinor + r.tipMinor)),
          r.reference ?? '',
          r.detail ?? '',
          r.approvedByName ?? '',
          r.billOpen
            ? 'Bill still open, not in the totals'
            : r.lateOf
              ? `Late, for ${r.lateOf}`
              : '',
        ),
      ),
    },
    {
      title: 'Totals',
      head: ['Method', 'Payments', 'Amount', 'Tips', 'Refunds', 'Refunded', 'Net'],
      rows: [
        ...list.totals.map((t) =>
          rowOf(
            METHOD_LABEL[t.method],
            numberCell(t.payments),
            moneyCell(t.amountMinor),
            moneyCell(t.tipMinor),
            numberCell(t.refunds),
            moneyCell(-t.refundedMinor || 0),
            moneyCell(netTaken(t)),
          ),
        ),
        filesTotal(
          'Total',
          numberCell(all((t) => t.payments)),
          moneyCell(all((t) => t.amountMinor)),
          moneyCell(all((t) => t.tipMinor)),
          numberCell(all((t) => t.refunds)),
          moneyCell(-all((t) => t.refundedMinor) || 0),
          moneyCell(all(netTaken)),
        ),
      ],
    },
  ];
}
