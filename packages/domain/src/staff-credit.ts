import { z } from 'zod';
import { ledgerSumsSchema } from './customer-ledger';
import { creditTransferSchema } from './credit-transfers';
import {
  creditAccountInputSchema,
  creditAccountViewSchema,
  creditPaymentInputSchema,
  creditSummarySchema,
  paymentPlaceSchema,
} from './customers';
import { namedAccountSchema } from './purchasing';
import { dayCell, filesTotal, moneyCell, rowOf, type ReportTable } from './report-table';
import { uuidSchema } from './schemas';
import { customerWriteOffSchema } from './write-offs';

/*
 * Staff credit (docs/phase-9-plan.md §9): bills staff put on an account of their own. Off until the owner turns it on. It
 * works like guest credit, on account 1060 instead of 1050; a manager approves every bill, and nobody approves their own.
 */

/** The first Relay that takes a bill on a staff account; older ones never hear of them. */
export const STAFF_CREDIT_RELAY_VERSION = '0.1.11';

const day = z.iso.date();
const minor = z.number().int();

/** What a new account starts with. */
export const staffCreditSettingsSchema = creditAccountInputSchema.extend({ enabled: z.boolean() });
export type StaffCreditSettings = z.infer<typeof staffCreditSettingsSchema>;

export const staffAccountInputSchema = creditAccountInputSchema.extend({
  membershipId: uuidSchema,
});

export const staffAccountRowSchema = creditSummarySchema.extend({
  id: uuidSchema,
  name: z.string(),
  roleName: z.string(),
  /** They no longer work here: nothing new goes on the account. */
  left: z.boolean(),
  /** The reader's own: somebody else looks after it. */
  own: z.boolean(),
  lateMinor: minor,
  lastPaymentOn: day.nullable(),
});
export type StaffAccountRow = z.infer<typeof staffAccountRowSchema>;

export const STAFF_CREDIT_CHANGES = ['settings', 'opened', 'limit', 'hold', 'release'] as const;
export type StaffCreditChangeKind = (typeof STAFF_CREDIT_CHANGES)[number];
export const staffCreditChangeSchema = z.object({
  at: z.string(),
  byName: z.string(),
  /** In words: "Limit $100.00 → $150.00". */
  what: z.string(),
});
export type StaffCreditChange = z.infer<typeof staffCreditChangeSchema>;

export const staffCreditSchema = z.object({
  businessId: uuidSchema,
  today: day,
  settings: staffCreditSettingsSchema,
  /** The business uses account 1060 for something of its own: staff credit cannot be turned on. */
  accountTaken: z.boolean(),
  tiles: z.object({
    owedMinor: minor,
    peopleOwing: z.number().int(),
    lateMinor: minor,
    paidThisMonthMinor: minor,
    wagesThisMonthMinor: minor,
  }),
  /** Account 1060, its balance, and what is on bills not closed yet. */
  owedOn: namedAccountSchema.nullable(),
  booksMinor: minor,
  onOpenBillsMinor: minor,
  matchesBooks: z.boolean(),
  rows: z.array(staffAccountRowSchema),
  /** Staff without an account, for the form; never the reader. */
  people: z.array(z.object({ membershipId: uuidSchema, name: z.string(), roleName: z.string() })),
  /** Changes of the settings, newest first. */
  changes: z.array(staffCreditChangeSchema),
  /** Venues whose Relay is too old to take a bill on a staff account. */
  oldRelay: z.array(z.string()),
});
export type StaffCredit = z.infer<typeof staffCreditSchema>;

/** A posted pay run whose results took something off this person's pay. */
export const wageDeductionSchema = z.object({
  payRunId: uuidSchema,
  from: day,
  to: day,
  paidOn: day,
  /** As the payroll provider said, for whatever reason. */
  takenOffMinor: minor,
  /** Not booked against this debt yet. */
  leftMinor: minor,
});
export type WageDeduction = z.infer<typeof wageDeductionSchema>;

export const staffAccountSchema = staffAccountRowSchema.extend({
  businessId: uuidSchema,
  today: day,
  enabled: z.boolean(),
  owedOn: namedAccountSchema.nullable(),
  account: creditAccountViewSchema,
  transfers: z.array(creditTransferSchema),
  /** Other staff with an account, to move a debt to. */
  others: z.array(
    z.object({ id: uuidSchema, name: z.string(), owedMinor: minor, limitMinor: minor }),
  ),
  writeOff: customerWriteOffSchema,
  wages: z.array(wageDeductionSchema),
  changes: z.array(staffCreditChangeSchema),
  notInSync: z.array(z.string()),
  locations: z.array(paymentPlaceSchema),
});
export type StaffAccount = z.infer<typeof staffAccountSchema>;

/** A repayment: like a guest's, or from wages, which names the pay run instead of a place and a day of its own. */
export const staffPaymentInputSchema = z.discriminatedUnion('method', [
  creditPaymentInputSchema,
  z.object({
    method: z.literal('wages'),
    id: uuidSchema,
    amountMinor: z.number().int().min(1).max(100_000_000),
    payRunId: uuidSchema,
  }),
]);
export type StaffPaymentInput = z.infer<typeof staffPaymentInputSchema>;

// ─── the report ──────────────────────────────────────────────────────────────

const staffSums = ledgerSumsSchema.extend({
  /** Of `paidMinor`, from wages. */
  wagesMinor: minor,
  /** Late on the last day. */
  lateMinor: minor,
});
export const staffCreditReportRowSchema = staffSums.extend({
  id: uuidSchema,
  name: z.string(),
  limitMinor: minor,
  /** Of the oldest bill unpaid on the last day. */
  oldestDueOn: day.nullable(),
});
export type StaffCreditReportRow = z.infer<typeof staffCreditReportRowSchema>;
export const staffCreditReportSchema = z.object({
  businessId: uuidSchema,
  from: day,
  to: day,
  rows: z.array(staffCreditReportRowSchema),
  totals: staffSums,
  onOpenBillsMinor: minor,
  account: namedAccountSchema.nullable(),
  /** Account 1060 on the evening before, and on the last day. */
  books: z.object({ openingMinor: minor, closingMinor: minor, matches: z.boolean() }),
  notInSync: z.array(z.string()),
});
export type StaffCreditReport = z.infer<typeof staffCreditReportSchema>;

export const staffCreditTables = (r: StaffCreditReport): ReportTable[] => {
  const cells = (l: StaffCreditReport['totals']) => [
    moneyCell(l.openingMinor),
    moneyCell(l.chargedMinor),
    moneyCell(0 - l.refundedMinor),
    moneyCell(0 - l.paidMinor),
    moneyCell(0 - l.wagesMinor),
    moneyCell(0 - l.writtenOffMinor),
    moneyCell(l.movedMinor),
    moneyCell(l.paidBackMinor),
    moneyCell(l.closingMinor),
    moneyCell(l.lateMinor),
  ];
  return [
    {
      title: 'Staff credit',
      head: [
        'Who',
        'Opening',
        'New',
        'Refunded',
        'Paid back',
        'Of it from wages',
        'Written off',
        'Moved',
        'Credit paid out',
        'Closing',
        'Of it late',
        'Limit',
        'Oldest due',
      ],
      rows: [
        ...r.rows.map((x) =>
          rowOf(
            x.name,
            ...cells(x),
            moneyCell(x.limitMinor),
            x.oldestDueOn ? dayCell(x.oldestDueOn) : '',
          ),
        ),
        filesTotal('Total', ...cells(r.totals), '', ''),
      ],
    },
  ];
};
