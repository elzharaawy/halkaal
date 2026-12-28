import { z } from 'zod';
import { daysLate } from './customers';
import { namedAccountSchema } from './purchasing';
import {
  dayCell,
  filesTotal,
  moneyCell,
  numberCell,
  rowOf,
  type ReportTable,
} from './report-table';
import { uuidSchema } from './schemas';

/* Unpaid supplier bills on a day, by how late they were then, and what was paid (docs/phase-9-plan.md §4.2). */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');
const minor = z.number().int();
const place = z.object({ id: uuidSchema, name: z.string() });

export const AGE_GROUPS = ['notDue', 'd1to30', 'd31to60', 'd61to90', 'over90'] as const;
export type AgeGroup = (typeof AGE_GROUPS)[number];
export const AGE_GROUP_LABEL: Record<AgeGroup, string> = {
  notDue: 'Not due',
  d1to30: '1–30',
  d31to60: '31–60',
  d61to90: '61–90',
  over90: 'Over 90',
};

/** A bill due today is not late. */
export function ageGroup(dueOn: string, today: string): AgeGroup {
  const late = daysLate(dueOn, today);
  if (late === 0) return 'notDue';
  if (late <= 30) return 'd1to30';
  if (late <= 60) return 'd31to60';
  return late <= 90 ? 'd61to90' : 'over90';
}

export const agingSchema = z.object({
  notDue: minor,
  d1to30: minor,
  d31to60: minor,
  d61to90: minor,
  over90: minor,
  totalMinor: minor,
});
export type Aging = z.infer<typeof agingSchema>;

/** What is unpaid by age; the five groups add up to the total. */
export function agingOf(bills: readonly { group: AgeGroup; unpaidMinor: number }[]): Aging {
  const out: Aging = { notDue: 0, d1to30: 0, d31to60: 0, d61to90: 0, over90: 0, totalMinor: 0 };
  for (const b of bills) {
    out[b.group] += b.unpaidMinor;
    out.totalMinor += b.unpaidMinor;
  }
  return out;
}

export const supplierAgingQuerySchema = z.object({
  /** Default: today. */
  asOf: day.optional(),
  locationId: uuidSchema.optional(),
});

export const agedBillSchema = z.object({
  id: uuidSchema,
  /** Its invoice number, else what it is for. */
  label: z.string(),
  locationId: uuidSchema,
  locationName: z.string(),
  billDate: day,
  dueDate: day,
  group: z.enum(AGE_GROUPS),
  daysLate: z.number().int(),
  unpaidMinor: minor,
});
export type AgedBill = z.infer<typeof agedBillSchema>;

export const agedSupplierSchema = agingSchema.extend({
  supplierId: uuidSchema,
  name: z.string(),
  bills: z.array(agedBillSchema),
});
export type AgedSupplier = z.infer<typeof agedSupplierSchema>;

export const supplierAgingSchema = z.object({
  businessId: uuidSchema,
  locations: z.array(place),
  asOf: day,
  /** Today for these locations: the day shown when none is asked for. */
  today: day,
  suppliers: z.array(agedSupplierSchema),
  totals: agingSchema,
  /** Account 2300, under the business's own name for it. */
  account: namedAccountSchema.nullable(),
  /** The same day in the books: only over all locations, for people who may see the books of all of them. */
  books: z
    .object({
      billsMinor: minor,
      /** Typed on 2300 by hand. */
      typedMinor: minor,
      balanceMinor: minor,
      matches: z.boolean(),
    })
    .nullable(),
});
export type SupplierAging = z.infer<typeof supplierAgingSchema>;

export const supplierPaymentsQuerySchema = z.object({
  from: day,
  to: day,
  locationId: uuidSchema.optional(),
  supplierId: uuidSchema.optional(),
});

const paidLine = z.object({
  id: uuidSchema,
  day,
  supplierId: uuidSchema,
  supplierName: z.string(),
  billId: uuidSchema,
  billLabel: z.string(),
  locationName: z.string(),
  byName: z.string().nullable(),
  amountMinor: minor,
});
export const supplierPaymentRowSchema = paidLine.extend({
  method: z.enum(['bank', 'cash']),
  reference: z.string().nullable(),
});
export const supplierCreditRowSchema = paidLine.extend({
  creditNumber: z.string().nullable(),
  reason: z.string(),
});
export const supplierPaymentsReportSchema = z.object({
  businessId: uuidSchema,
  locations: z.array(place),
  from: day,
  to: day,
  payments: z.array(supplierPaymentRowSchema),
  credits: z.array(supplierCreditRowSchema),
  totals: z.object({ bankMinor: minor, cashMinor: minor, creditsMinor: minor }),
  /** Every supplier with something on these days, whatever is chosen. */
  choices: z.array(place),
});
export type SupplierPaymentsReport = z.infer<typeof supplierPaymentsReportSchema>;
export const SUPPLIER_PAID_FROM = { bank: 'Bank', cash: 'Drawer' } as const;

export const supplierAgingTables = (r: SupplierAging): ReportTable[] => [
  {
    title: 'By supplier',
    head: ['Supplier', ...AGE_GROUPS.map((g) => AGE_GROUP_LABEL[g].replace('–', '-')), 'Unpaid'],
    rows: [
      ...r.suppliers.map((s) =>
        rowOf(s.name, ...AGE_GROUPS.map((g) => moneyCell(s[g])), moneyCell(s.totalMinor)),
      ),
      filesTotal(
        'Total',
        ...AGE_GROUPS.map((g) => moneyCell(r.totals[g])),
        moneyCell(r.totals.totalMinor),
      ),
    ],
  },
  {
    title: 'Bills',
    head: ['Supplier', 'Bill', 'Location', 'Dated', 'Due', 'Days late', 'Unpaid'],
    rows: r.suppliers.flatMap((s) =>
      s.bills.map((b) =>
        rowOf(
          s.name,
          b.label,
          b.locationName,
          dayCell(b.billDate),
          dayCell(b.dueDate),
          numberCell(b.daysLate),
          moneyCell(b.unpaidMinor),
        ),
      ),
    ),
  },
];

export const supplierPaymentsTables = (r: SupplierPaymentsReport): ReportTable[] => [
  {
    title: 'Payments',
    head: ['Day', 'Supplier', 'Bill', 'Location', 'How', 'Reference', 'By', 'Amount'],
    rows: [
      ...r.payments.map((p) =>
        rowOf(
          dayCell(p.day),
          p.supplierName,
          p.billLabel,
          p.locationName,
          SUPPLIER_PAID_FROM[p.method],
          p.reference ?? '',
          p.byName ?? '',
          moneyCell(p.amountMinor),
        ),
      ),
      filesTotal(
        'Total',
        '',
        '',
        '',
        '',
        '',
        '',
        moneyCell(r.totals.bankMinor + r.totals.cashMinor),
      ),
    ],
  },
  {
    title: 'Credit notes',
    head: ['Day', 'Supplier', 'Bill', 'Location', 'Number', 'Reason', 'By', 'Amount'],
    rows: [
      ...r.credits.map((c) =>
        rowOf(
          dayCell(c.day),
          c.supplierName,
          c.billLabel,
          c.locationName,
          c.creditNumber ?? '',
          c.reason,
          c.byName ?? '',
          moneyCell(c.amountMinor),
        ),
      ),
      filesTotal('Total', '', '', '', '', '', '', moneyCell(r.totals.creditsMinor)),
    ],
  },
];
