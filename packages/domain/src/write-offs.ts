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

/*
 * Giving up what a guest owes takes two people (docs/phase-9-plan.md §6): somebody asks, somebody else agrees, and only
 * the yes posts (6600 against 1050). The register lists each on its day in the books, its undoing below zero on the day it
 * was undone, so it equals the customer ledger's "Written off" and, with what was typed by hand, account 6600.
 */

const day = z.iso.date();
const minor = z.number().int();

export const WRITE_OFF_STATUSES = ['waiting', 'approved', 'rejected', 'withdrawn'] as const;
export type WriteOffStatus = (typeof WRITE_OFF_STATUSES)[number];

export const writeOffInputSchema = z.object({
  /** Made by the form, so the same request sent twice waits once. The write-off gets it too. */
  id: uuidSchema,
  amountMinor: z.number().int().min(1).max(100_000_000),
  reason: z.string().trim().min(1, 'Say why').max(200),
  /** Ask and agree in one step: only for the one person who may write off debts at all. */
  own: z.boolean().default(false),
});
export type WriteOffInput = z.infer<typeof writeOffInputSchema>;
export const writeOffAnswerSchema = z.object({
  id: uuidSchema,
  status: z.enum(WRITE_OFF_STATUSES),
});
export const rejectWriteOffSchema = z.object({
  reason: z.string().trim().min(1, 'Say why').max(200),
});

export const writeOffRequestSchema = z.object({
  id: uuidSchema,
  /** Whose debt it is now (the one kept, after a merge). Null: deleted on request. */
  customerId: uuidSchema.nullable(),
  customerName: z.string(),
  /** Of a member of staff (1060). */
  staff: z.boolean(),
  amountMinor: minor,
  reason: z.string(),
  /** Owed when it was asked, and owed now. */
  owedMinor: minor,
  owedNowMinor: minor,
  askedByName: z.string(),
  askedAt: z.string(),
  /** The reader asked for it: they can take it back, and only a lone owner may agree. */
  mine: z.boolean(),
  /** The reader owes it: they can neither ask nor agree. */
  ownDebt: z.boolean(),
  status: z.enum(WRITE_OFF_STATUSES),
  decidedByName: z.string().nullable(),
  decidedAt: z.string().nullable(),
  decisionNote: z.string().nullable(),
});
export type WriteOffRequest = z.infer<typeof writeOffRequestSchema>;

/** On the customer's page. */
export const customerWriteOffSchema = z.object({
  waiting: z.array(writeOffRequestSchema),
  /** The reader is the only person who may write off debts: nobody else can agree. */
  alone: z.boolean(),
});

const personAt = z.object({ name: z.string(), at: z.string() });
export const writeOffRowSchema = z.object({
  /** The write-off, also on the row that takes it back. */
  writeOffId: uuidSchema,
  undo: z.boolean(),
  day,
  /** The day it was written off. */
  writtenOffOn: day,
  customerId: uuidSchema.nullable(),
  customerName: z.string(),
  staff: z.boolean(),
  /** Below zero on the row that takes it back. */
  amountMinor: minor,
  reason: z.string(),
  asked: personAt,
  /** Null: from before two people were needed. */
  agreed: personAt.extend({ ownApproval: z.boolean() }).nullable(),
  undone: personAt.extend({ reason: z.string() }).nullable(),
  entryId: uuidSchema,
  entryNo: z.number().int(),
});
export type WriteOffRow = z.infer<typeof writeOffRowSchema>;

export const writeOffRegisterSchema = z.object({
  businessId: uuidSchema,
  from: day,
  to: day,
  /** Newest first. */
  rows: z.array(writeOffRowSchema),
  totals: z.object({ writtenOffMinor: minor, undoneMinor: minor, costMinor: minor }),
  /** Every request that waits, whatever the days. */
  waiting: z.array(writeOffRequestSchema),
  /** Turned down or taken back on these days: nothing was posted. */
  closed: z.array(writeOffRequestSchema),
  /** The reader is the only person who may write off debts. */
  alone: z.boolean(),
  /** Accounts 6600, 1050 and (staff) 1060, under the business's own names. */
  account: namedAccountSchema.nullable(),
  owedOn: namedAccountSchema.nullable(),
  staffOwedOn: namedAccountSchema.nullable(),
  /** What reached 6600 on these days: this register, entries typed by hand, and the account itself. */
  books: z.object({
    registerMinor: minor,
    typedMinor: minor,
    balanceMinor: minor,
    matches: z.boolean(),
  }),
  /** Locations whose Relay is away or still sending: what a guest owes may still change. */
  notInSync: z.array(z.string()),
});
export type WriteOffRegister = z.infer<typeof writeOffRegisterSchema>;

export function writeOffTotals(
  rows: readonly Pick<WriteOffRow, 'undo' | 'amountMinor'>[],
): WriteOffRegister['totals'] {
  const sum = (undo: boolean) =>
    rows.filter((r) => r.undo === undo).reduce((n, r) => n + r.amountMinor, 0);
  const [writtenOffMinor, undoneMinor] = [sum(false), sum(true)];
  return { writtenOffMinor, undoneMinor, costMinor: writtenOffMinor + undoneMinor };
}

export const WRITE_OFF_ANSWER: Record<WriteOffStatus, string> = {
  waiting: 'Waiting',
  approved: 'Agreed',
  rejected: 'Turned down',
  withdrawn: 'Taken back',
};

/** Who agreed, in words. */
export const agreedBy = (r: Pick<WriteOffRow, 'agreed'>): string =>
  !r.agreed ? 'No second person' : r.agreed.ownApproval ? 'Own approval' : r.agreed.name;

const owes = (x: { customerName: string; staff: boolean }) =>
  x.staff ? `${x.customerName} (staff)` : x.customerName;

export const writeOffTables = (r: WriteOffRegister): ReportTable[] => [
  {
    title: 'Written off',
    head: ['Day', 'Customer', 'What', 'Reason', 'Asked by', 'Agreed by', 'Entry', 'Amount'],
    rows: [
      ...r.rows.map((x) =>
        rowOf(
          dayCell(x.day),
          owes(x),
          x.undo ? `Undone (written off ${x.writtenOffOn})` : 'Written off',
          x.undo ? (x.undone?.reason ?? '') : x.reason,
          x.undo ? '' : x.asked.name,
          x.undo ? `Undone by ${x.undone?.name ?? ''}` : agreedBy(x),
          numberCell(x.entryNo),
          moneyCell(x.amountMinor),
        ),
      ),
      filesTotal('Total', '', '', '', '', '', '', moneyCell(r.totals.costMinor)),
    ],
  },
  {
    title: 'Waiting for a second person',
    head: ['Asked', 'Customer', 'Reason', 'Asked by', 'Amount', 'Owes now'],
    rows: r.waiting.map((x) =>
      rowOf(
        timeCell(x.askedAt),
        owes(x),
        x.reason,
        x.askedByName,
        moneyCell(x.amountMinor),
        moneyCell(x.owedNowMinor),
      ),
    ),
  },
  {
    title: 'Turned down or taken back',
    head: ['Asked', 'Customer', 'Reason', 'Asked by', 'Answer', 'By', 'Why', 'Amount'],
    rows: r.closed.map((x) =>
      rowOf(
        timeCell(x.askedAt),
        owes(x),
        x.reason,
        x.askedByName,
        WRITE_OFF_ANSWER[x.status],
        x.decidedByName ?? '',
        x.decisionNote ?? '',
        moneyCell(x.amountMinor),
      ),
    ),
  },
  {
    title: 'Against account 6600',
    head: [],
    rows: [
      rowOf('In this register', moneyCell(r.books.registerMinor)),
      rowOf('Typed by hand', moneyCell(r.books.typedMinor)),
      rowOf('On the account', moneyCell(r.books.balanceMinor)),
    ],
  },
];
