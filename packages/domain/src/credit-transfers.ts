import { z } from 'zod';
import { namedAccountSchema } from './purchasing';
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
import { WRITE_OFF_ANSWER, WRITE_OFF_STATUSES } from './write-offs';

/*
 * A debt moved from one customer to another, or between two staff (docs/phase-9-plan.md §9). One person asks, another who
 * is no party to it agrees, and only the yes posts: both lines on 1050 (or 1060), so what is owed in total stays.
 */

const day = z.iso.date();
const minor = z.number().int();

export const creditTransferInputSchema = z.object({
  /** Made by the form, so the same request sent twice waits once. */
  id: uuidSchema,
  toId: uuidSchema,
  amountMinor: z.number().int().min(1).max(100_000_000),
  reason: z.string().trim().min(1, 'Say why').max(200),
});
export type CreditTransferInput = z.infer<typeof creditTransferInputSchema>;
export const transferAnswerSchema = z.object({
  id: uuidSchema,
  status: z.enum(WRITE_OFF_STATUSES),
});
export const rejectTransferSchema = z.object({
  reason: z.string().trim().min(1, 'Say why').max(200),
});

const partySchema = z.object({
  /** Null: a customer deleted on request. */
  id: uuidSchema.nullable(),
  name: z.string(),
  /** Now. */
  owedMinor: minor,
  limitMinor: minor,
});
export type TransferParty = z.infer<typeof partySchema>;

export const creditTransferSchema = z.object({
  id: uuidSchema,
  /** Between two staff (1060); else between two customers (1050). */
  staff: z.boolean(),
  from: partySchema,
  to: partySchema,
  amountMinor: minor,
  reason: z.string(),
  status: z.enum(WRITE_OFF_STATUSES),
  askedByName: z.string(),
  askedAt: z.string(),
  /** The reader asked for it. */
  mine: z.boolean(),
  /** The reader is one of the two staff. */
  party: z.boolean(),
  decidedByName: z.string().nullable(),
  decidedAt: z.string().nullable(),
  decisionNote: z.string().nullable(),
  /** Agreed: its day in the books, and until when it is due. */
  entryDate: day.nullable(),
  dueOn: day.nullable(),
  undone: z.object({ byName: z.string(), at: z.string(), reason: z.string() }).nullable(),
});
export type CreditTransfer = z.infer<typeof creditTransferSchema>;

export const transferRowSchema = z.object({
  /** The transfer, also on the row that takes it back. */
  transferId: uuidSchema,
  undo: z.boolean(),
  day,
  staff: z.boolean(),
  from: z.object({ id: uuidSchema.nullable(), name: z.string() }),
  to: z.object({ id: uuidSchema.nullable(), name: z.string() }),
  /** Below zero on the row that takes it back. */
  amountMinor: minor,
  /** Of the transfer; on the row that takes it back, of that. */
  reason: z.string(),
  askedByName: z.string(),
  /** Who agreed; on the row that takes it back, who undid it. */
  byName: z.string(),
  undone: z.boolean(),
  entryId: uuidSchema,
  entryNo: z.number().int(),
});
export type TransferRow = z.infer<typeof transferRowSchema>;

const totalsSchema = z.object({
  /** Moved, undone ones included. */
  customersMinor: minor,
  staffMinor: minor,
  /** Taken back on these days: below zero. */
  undoneMinor: minor,
});
export const transferRegisterSchema = z.object({
  businessId: uuidSchema,
  from: day,
  to: day,
  rows: z.array(transferRowSchema),
  totals: totalsSchema,
  waiting: z.array(creditTransferSchema),
  /** Turned down or taken back on these days: nothing was posted. */
  closed: z.array(creditTransferSchema),
  /** Accounts 1050 and 1060, under the business's own names. */
  accounts: z.array(namedAccountSchema),
  /** Every entry of a transfer left its account as it was. */
  matches: z.boolean(),
  notInSync: z.array(z.string()),
});
export type TransferRegister = z.infer<typeof transferRegisterSchema>;

export function transferTotals(
  rows: readonly Pick<TransferRow, 'undo' | 'staff' | 'amountMinor'>[],
): z.infer<typeof totalsSchema> {
  const sum = (of: (r: Pick<TransferRow, 'undo' | 'staff'>) => boolean) =>
    rows.filter(of).reduce((n, r) => n + r.amountMinor, 0);
  return {
    customersMinor: sum((r) => !r.undo && !r.staff),
    staffMinor: sum((r) => !r.undo && r.staff),
    undoneMinor: sum((r) => r.undo),
  };
}

const kindOf = (staff: boolean) => (staff ? 'Staff' : 'Customers');
export const transferTables = (r: TransferRegister): ReportTable[] => [
  {
    title: 'Moved',
    head: ['Day', 'Kind', 'From', 'To', 'What', 'Reason', 'Asked by', 'By', 'Entry', 'Amount'],
    rows: [
      ...r.rows.map((x) =>
        rowOf(
          dayCell(x.day),
          kindOf(x.staff),
          x.from.name,
          x.to.name,
          x.undo ? 'Undone' : 'Moved',
          x.reason,
          x.askedByName,
          x.byName,
          numberCell(x.entryNo),
          moneyCell(x.amountMinor),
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
        '',
        '',
        moneyCell(r.rows.reduce((n, x) => n + x.amountMinor, 0)),
      ),
    ],
  },
  {
    title: 'Waiting for a second person',
    head: ['Asked', 'Kind', 'From', 'To', 'Reason', 'Asked by', 'Amount'],
    rows: r.waiting.map((x) =>
      rowOf(
        timeCell(x.askedAt),
        kindOf(x.staff),
        x.from.name,
        x.to.name,
        x.reason,
        x.askedByName,
        moneyCell(x.amountMinor),
      ),
    ),
  },
  {
    title: 'Turned down or taken back',
    head: ['Asked', 'Kind', 'From', 'To', 'Reason', 'Asked by', 'Answer', 'By', 'Why', 'Amount'],
    rows: r.closed.map((x) =>
      rowOf(
        timeCell(x.askedAt),
        kindOf(x.staff),
        x.from.name,
        x.to.name,
        x.reason,
        x.askedByName,
        WRITE_OFF_ANSWER[x.status],
        x.decidedByName ?? '',
        x.decisionNote ?? '',
        moneyCell(x.amountMinor),
      ),
    ),
  },
];
