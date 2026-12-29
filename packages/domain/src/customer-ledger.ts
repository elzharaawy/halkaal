import { z } from 'zod';
import {
  CREDIT_ENTRY_METHODS,
  CREDIT_PAYOUT_LABEL,
  type CreditEntryMethod,
  type CreditPayoutMethod,
} from './customers';
import { namedAccountSchema } from './purchasing';
import { dayCell, filesTotal, moneyCell, rowOf, totalRow, type ReportTable } from './report-table';
import { uuidSchema } from './schemas';

/*
 * What every customer owed between two days (docs/phase-9-plan.md §4). Amounts come from the records, days from their
 * journal entries, so the ledger equals account 1050 on every day. An undone record stays on its day; its opposite counts
 * below zero on the day it was undone.
 */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');
const minor = z.number().int();

export const LEDGER_KINDS = [
  'bill',
  'refund',
  'invoice',
  'credit_note',
  'payment',
  'write_off',
  'payout',
  'moved_in',
  'moved_out',
] as const;
export type LedgerKind = (typeof LEDGER_KINDS)[number];

export interface LedgerMovement {
  readonly day: string;
  readonly kind: LedgerKind;
  /** Above zero, or below it when it takes an earlier one back. */
  readonly amountMinor: number;
}

const ADDS: readonly LedgerKind[] = ['bill', 'invoice', 'payout', 'moved_in'];
/** What a movement does to what is owed: bills, invoices, credit paid back and debts moved here add to it, the rest takes off. */
export const ledgerEffect = (m: LedgerMovement): number =>
  ADDS.includes(m.kind) ? m.amountMinor : 0 - m.amountMinor;

export const ledgerSumsSchema = z.object({
  openingMinor: minor,
  chargedMinor: minor,
  refundedMinor: minor,
  paidMinor: minor,
  writtenOffMinor: minor,
  paidBackMinor: minor,
  /** Debts moved here less those moved away: zero over everybody. */
  movedMinor: minor,
  /** Opening + charged - refunded - paid - written off + paid back + moved. Below zero: in credit. */
  closingMinor: minor,
});
export type LedgerSums = z.infer<typeof ledgerSumsSchema>;

const COLUMN = {
  bill: 'chargedMinor',
  refund: 'refundedMinor',
  invoice: 'chargedMinor',
  credit_note: 'refundedMinor',
  payment: 'paidMinor',
  write_off: 'writtenOffMinor',
  payout: 'paidBackMinor',
  moved_in: 'movedMinor',
  moved_out: 'movedMinor',
} as const satisfies Record<LedgerKind, keyof LedgerSums>;

const noSums = (): LedgerSums => ({
  openingMinor: 0,
  chargedMinor: 0,
  refundedMinor: 0,
  paidMinor: 0,
  writtenOffMinor: 0,
  paidBackMinor: 0,
  movedMinor: 0,
  closingMinor: 0,
});

/** The sums of one customer from `from` to `to`; movements after `to` are left out. */
export function ledgerOf(
  movements: readonly LedgerMovement[],
  from: string,
  to: string,
): LedgerSums {
  const out = noSums();
  for (const m of movements) {
    if (m.day > to) continue;
    if (m.day < from) out.openingMinor += ledgerEffect(m);
    else out[COLUMN[m.kind]] += m.kind === 'moved_out' ? 0 - m.amountMinor : m.amountMinor;
    out.closingMinor += ledgerEffect(m);
  }
  return out;
}

export function addLedgers(all: readonly LedgerSums[]): LedgerSums {
  const out = noSums();
  for (const l of all) for (const k of Object.keys(out) as (keyof LedgerSums)[]) out[k] += l[k];
  return out;
}

export const customerLedgerQuerySchema = z.object({ from: day, to: day });

export const customerLedgerRowSchema = ledgerSumsSchema.extend({
  /** Null: the customers whose details were deleted, together. */
  customerId: uuidSchema.nullable(),
  name: z.string(),
  isCompany: z.boolean(),
});
export type CustomerLedgerRow = z.infer<typeof customerLedgerRowSchema>;

export const customerLedgerSchema = z.object({
  businessId: uuidSchema,
  from: day,
  to: day,
  rows: z.array(customerLedgerRowSchema),
  totals: ledgerSumsSchema,
  /** Put on accounts for bills that are not closed yet: in no figure above, and not in the books. */
  onOpenBillsMinor: minor,
  /** Account 1050, under the business's own name for it. */
  account: namedAccountSchema.nullable(),
  /** Its balance on the evening before, and on the last day. */
  books: z.object({ openingMinor: minor, closingMinor: minor, matches: z.boolean() }),
  /** Locations whose Relay is away or still sending: their latest bills may be missing. */
  notInSync: z.array(z.string()),
});
export type CustomerLedger = z.infer<typeof customerLedgerSchema>;

export const statementMovementSchema = z.object({
  day,
  /** The day it belongs to, when that month was locked already. */
  lateOf: day.nullable(),
  kind: z.enum(LEDGER_KINDS),
  /** It takes an earlier one back. */
  undo: z.boolean(),
  orderId: uuidSchema.nullable(),
  orderNumber: z.number().int().nullable(),
  /** The invoice, or the one a credit note corrects. */
  invoiceId: uuidSchema.nullable(),
  /** The number of the invoice or credit note itself. */
  invoiceNumber: z.string().nullable(),
  locationName: z.string().nullable(),
  method: z.enum(CREDIT_ENTRY_METHODS).nullable(),
  reason: z.string().nullable(),
  byName: z.string().nullable(),
  amountMinor: minor,
  balanceMinor: minor,
});
export type StatementMovement = z.infer<typeof statementMovementSchema>;

export const customerStatementSchema = z.object({
  businessId: uuidSchema,
  customer: z.object({ id: uuidSchema, name: z.string(), isCompany: z.boolean() }),
  from: day,
  to: day,
  openingMinor: minor,
  closingMinor: minor,
  /** What is owed on the last day, by how late it was then. */
  notDueMinor: minor,
  lateMinor: minor,
  veryLateMinor: minor,
  movements: z.array(statementMovementSchema),
  onOpenBillsMinor: minor,
  notInSync: z.array(z.string()),
});
export type CustomerStatement = z.infer<typeof customerStatementSchema>;

const PAID_BY: Record<CreditEntryMethod, string> = {
  bank: 'Paid by bank',
  card: 'Paid by card',
  cash: 'Paid in cash',
  wages: 'Taken off wages',
};

/** "Bill #10482", "Paid by bank", "Payment undone". */
export function movementTitle(m: StatementMovement): string {
  if (m.kind === 'bill') return `Bill #${m.orderNumber}`;
  if (m.kind === 'refund') return `Refund of bill #${m.orderNumber}`;
  if (m.kind === 'invoice') return `Invoice ${m.invoiceNumber}`;
  if (m.kind === 'credit_note') return `Credit note ${m.invoiceNumber}`;
  if (m.kind === 'payment') return m.undo ? 'Payment undone' : PAID_BY[m.method ?? 'bank'];
  // Whose it was or is now is not said: a statement goes to the customer.
  if (m.kind === 'moved_in')
    return m.undo ? 'Debt moved here, undone' : 'Moved here from another account';
  if (m.kind === 'moved_out')
    return m.undo ? 'Debt moved away, undone' : 'Moved to another account';
  if (m.kind === 'write_off') return m.undo ? 'Write-off undone' : 'Written off';
  return m.undo
    ? 'Credit paid back, undone'
    : `Credit paid back: ${CREDIT_PAYOUT_LABEL[(m.method ?? 'bank') as CreditPayoutMethod]}`;
}

/** What was added to the balance, and what was taken off it: one of the two is zero. */
export const movementSides = (m: StatementMovement) => {
  const effect = ledgerEffect(m);
  return { addedMinor: Math.max(0, effect), takenOffMinor: Math.max(0, 0 - effect) };
};

const sumCells = (l: LedgerSums) => [
  moneyCell(l.openingMinor),
  moneyCell(l.chargedMinor),
  moneyCell(0 - l.refundedMinor),
  moneyCell(0 - l.paidMinor),
  moneyCell(0 - l.writtenOffMinor),
  moneyCell(l.paidBackMinor),
  moneyCell(l.closingMinor),
  // Last, so the columns people's spreadsheets know stay where they were.
  moneyCell(l.movedMinor),
];

export const customerLedgerTables = (r: CustomerLedger): ReportTable[] => [
  {
    title: 'Customer ledger',
    head: [
      'Customer',
      'Opening',
      'Charged',
      'Refunded',
      'Paid',
      'Written off',
      'Paid back',
      'Closing',
      'Moved',
    ],
    rows: [
      ...r.rows.map((x) => rowOf(x.name, ...sumCells(x))),
      filesTotal('Total', ...sumCells(r.totals)),
    ],
  },
];

export const customerStatementTables = (s: CustomerStatement): ReportTable[] => [
  {
    title: 'Movements',
    head: ['Day', 'What', 'Where', 'Charged', 'Paid or taken off', 'Balance'],
    rows: [
      rowOf(dayCell(s.from), 'Opening balance', '', '', '', moneyCell(s.openingMinor)),
      ...s.movements.map((m) => {
        const { addedMinor, takenOffMinor } = movementSides(m);
        return rowOf(
          dayCell(m.day),
          `${movementTitle(m)}${m.lateOf ? ` (late, for ${m.lateOf})` : ''}`,
          m.locationName ?? '',
          addedMinor ? moneyCell(addedMinor) : '',
          takenOffMinor ? moneyCell(takenOffMinor) : '',
          moneyCell(m.balanceMinor),
        );
      }),
      totalRow(dayCell(s.to), 'Closing balance', '', '', '', moneyCell(s.closingMinor)),
    ],
  },
  {
    title: 'Owed on the last day',
    head: [],
    rows: [
      rowOf('Not due yet', moneyCell(s.notDueMinor)),
      rowOf('1-30 days late', moneyCell(s.lateMinor)),
      rowOf('Over 30 days late', moneyCell(s.veryLateMinor)),
    ],
  },
];
