import { z } from 'zod';
import { CASH_FLOW_KINDS } from './cash-flow';
import { CANCEL_KINDS, MANUAL_FORMS } from './manual-entries';
import { ACCOUNT_TYPES, type AccountType } from './enums';
import { uuidSchema } from './schemas';

/**
 * Finance (phase 5 slice 4): the chart of accounts, the journal, the general ledger and the trial balance. Money
 * reports read the ledger only. `finance:view` reads, `finance:manage` changes accounts; both need business-wide
 * access.
 */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');

/** Account codes are 4 to 6 digits; the first digit says the type (1 asset, 2 liability, 3 equity, 4 / 8 revenue). */
export const ACCOUNT_CODE_PATTERN = /^\d{4,6}$/;

const CODE_DIGITS: Record<AccountType, readonly string[]> = {
  asset: ['1'],
  liability: ['2'],
  equity: ['3'],
  revenue: ['4', '8'],
  expense: ['5', '6', '7', '9'],
};

/** Whether a code fits its type (1xxx assets, 2xxx liabilities, 3xxx equity, 4xxx / 8xxx revenue, else expenses). */
export function codeFitsType(code: string, type: AccountType): boolean {
  return ACCOUNT_CODE_PATTERN.test(code) && CODE_DIGITS[type].includes(code[0]!);
}

export const ACCOUNT_TYPE_LABEL: Record<AccountType, string> = {
  asset: 'Asset',
  liability: 'Liability',
  equity: 'Equity',
  revenue: 'Revenue',
  expense: 'Expense',
};

/** Section headings of the chart, in chart order. */
export const ACCOUNT_SECTIONS: readonly { type: AccountType; label: string }[] = [
  { type: 'asset', label: 'Assets' },
  { type: 'liability', label: 'Liabilities' },
  { type: 'equity', label: 'Equity' },
  { type: 'revenue', label: 'Revenue' },
  { type: 'expense', label: 'Expenses' },
];

/** Assets and expenses grow with debits; the rest with credits. */
export const normalBalance = (type: AccountType): 'debit' | 'credit' =>
  type === 'asset' || type === 'expense' ? 'debit' : 'credit';

/** An entry's reference: its number in the business's journal, sequential and gapless ("JE-000123"). */
export function journalRef(entryNo: number): string {
  return `JE-${String(entryNo).padStart(6, '0')}`;
}

/** The entry number a search names: "JE-000123", "je-123", "000123" or "123"; null for anything else. */
export function journalNoOf(text: string): number | null {
  const m = /^(?:JE-?)?0*(\d{1,9})$/i.exec(text.trim());
  return m ? Number(m[1]) : null;
}

/** What posted an entry, as the journal shows it. Unknown sources show their raw type. */
export const JOURNAL_SOURCE_LABEL: Record<string, string> = {
  order: 'Sale',
  refund: 'Refund',
  invoice: 'Invoice',
  credit_note: 'Credit note',
  cash_movement: 'Cash in / out',
  shift_close: 'Drawer over / short',
  goods_receipt: 'Delivery',
  supplier_bill: 'Supplier bill',
  supplier_payment: 'Bill payment',
  supplier_credit: 'Supplier credit',
  stock_opening: 'Opening stock',
  stock_item_opening: 'Opening stock',
  stock_count: 'Stock count',
  stock_sale: 'Cost of sales',
  stock_shortfall: 'Stock shortfall',
  stock_waste: 'Waste',
  stock_to_kitchen: 'Stock to a kitchen',
  stock_from_kitchen: 'Stock back from a kitchen',
  stock_audit: 'Full count',
  stock_method_put_back: 'Inventory method',
  stock_method_change: 'Inventory method',
  stock_return: 'Stock return',
  stock_rerun: 'Deduction re-run',
  manual: 'Manual entry',
  shift_takings: 'Drawer takings',
  bank_deposit: 'Cash deposit',
  card_settlement: 'Card payout',
  tax_payment: 'Sales tax payment',
  tip_payout: 'Tips paid out',
  pay_run: 'Payroll',
  expense: 'Expense',
  guest_credit_payment: 'Guest credit payment',
  guest_credit_write_off: 'Guest credit written off',
  guest_credit_payout: 'Guest credit paid back',
  credit_transfer: 'Debt moved',
  fixed_asset: 'Fixed asset',
  fixed_asset_undo: 'Fixed asset undone',
  depreciation: 'Depreciation',
  asset_disposal: 'Asset sold or scrapped',
};

export const journalSourceLabel = (type: string | null): string =>
  type === null ? 'Manual' : (JOURNAL_SOURCE_LABEL[type] ?? type.replace(/_/g, ' '));

/** What an entry is called in the journal: one made by a form of its own says so. */
export const journalEntryLabel = (e: {
  sourceType: string | null;
  form: (typeof MANUAL_FORMS)[number] | null;
}): string => (e.form === 'transfer' ? 'Balance transfer' : journalSourceLabel(e.sourceType));

// ─── Chart of accounts ───────────────────────────────────────────────────────

export const financeAccountSchema = z.object({
  id: uuidSchema,
  code: z.string(),
  name: z.string(),
  type: z.enum(ACCOUNT_TYPES),
  reportGroup: z.string().nullable(),
  /** Fed only by Tably's own flows (decision 5): no manual lines, cannot be renamed or archived. */
  isSystem: z.boolean(),
  /** Tably posts to it by code (the starter chart): it cannot be archived. */
  isBuiltIn: z.boolean(),
  isActive: z.boolean(),
  /** What it is on the cash flow statement; null = by its type. */
  cashFlow: z.enum(CASH_FLOW_KINDS).nullable(),
  /** All-time balance on the account's normal side (positive = normal). */
  balanceMinor: z.number().int(),
  lines: z.number().int(),
});
export type FinanceAccount = z.infer<typeof financeAccountSchema>;

export const chartOfAccountsSchema = z.object({
  businessId: uuidSchema,
  accounts: z.array(financeAccountSchema),
});
export type ChartOfAccounts = z.infer<typeof chartOfAccountsSchema>;

const reportGroup = z
  .string()
  .trim()
  .max(60)
  .transform((v) => (v === '' ? null : v))
  .nullable();

export const createAccountSchema = z
  .object({
    code: z.string().trim().regex(ACCOUNT_CODE_PATTERN, 'Codes are 4 to 6 digits'),
    name: z.string().trim().min(1).max(80),
    type: z.enum(ACCOUNT_TYPES),
    reportGroup: reportGroup.optional(),
  })
  .refine((a) => codeFitsType(a.code, a.type), {
    message:
      'The code does not fit the type (1 assets, 2 liabilities, 3 equity, 4 revenue, 5-7 expenses)',
    path: ['code'],
  });
export type CreateAccount = z.infer<typeof createAccountSchema>;

export const updateAccountSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  reportGroup: reportGroup.optional(),
  isActive: z.boolean().optional(),
  cashFlow: z.enum(CASH_FLOW_KINDS).nullable().optional(),
});
export type UpdateAccount = z.infer<typeof updateAccountSchema>;

export const ACCOUNT_CHANGE_FIELDS = ['name', 'report_group', 'cash_flow', 'is_active'] as const;
export const accountChangesSchema = z.object({
  /** Newest first. */
  changes: z.array(
    z.object({
      id: uuidSchema,
      field: z.enum(ACCOUNT_CHANGE_FIELDS),
      before: z.string().nullable(),
      after: z.string().nullable(),
      byName: z.string(),
      at: z.string(),
    }),
  ),
});
export type AccountChanges = z.infer<typeof accountChangesSchema>;

// ─── Journal ─────────────────────────────────────────────────────────────────

export const JOURNAL_PAGE_SIZE = 50;

export const journalQuerySchema = z.object({
  from: day,
  to: day,
  locationId: uuidSchema.optional(),
  accountId: uuidSchema.optional(),
  /** Words of the description, or an entry number ("JE-000123", "123"). */
  q: z.string().trim().max(100).optional(),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(JOURNAL_PAGE_SIZE),
  /** Leave out changed and deleted entries with what cancels them (the page's default; never an export's). */
  hideCancelled: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});
export type JournalQuery = z.infer<typeof journalQuerySchema>;

export const journalEntryRowSchema = z.object({
  id: uuidSchema,
  /** Sequential per business. */
  number: z.number().int(),
  ref: z.string(),
  entryDate: day,
  description: z.string(),
  sourceType: z.string().nullable(),
  sourceId: z.string().nullable(),
  /** The form that made a manual entry; null = typed as a journal. */
  form: z.enum(MANUAL_FORMS).nullable(),
  locationId: uuidSchema.nullable(),
  locationName: z.string().nullable(),
  /** Total of the debits (= the credits). */
  totalMinor: z.number().int(),
  reversesEntryId: uuidSchema.nullable(),
  /** It was changed or deleted, or it is what cancels such an entry: together they add up to nothing. */
  cancelled: z.enum(CANCEL_KINDS).nullable(),
  postedAt: z.string(),
});
export type JournalEntryRow = z.infer<typeof journalEntryRowSchema>;

export const journalListSchema = z.object({
  businessId: uuidSchema,
  from: day,
  to: day,
  entries: z.array(journalEntryRowSchema),
  /** Entries matching the filters, all pages. */
  total: z.number().int(),
  /** Those left out by `hideCancelled`, in none of the above. */
  cancelledHidden: z.number().int(),
  offset: z.number().int(),
  limit: z.number().int(),
});
export type JournalList = z.infer<typeof journalListSchema>;

const entryLink = z.object({ id: uuidSchema, ref: z.string() });

export const journalEntryDetailSchema = z.object({
  businessId: uuidSchema,
  entry: journalEntryRowSchema,
  lines: z.array(
    z.object({
      lineNo: z.number().int(),
      accountId: uuidSchema,
      code: z.string(),
      name: z.string(),
      debitMinor: z.number().int(),
      creditMinor: z.number().int(),
      memo: z.string().nullable(),
    }),
  ),
  /** What the source is, read from its record ("Order #431", "PO-12"); `refId` is the record HQ opens. */
  source: z
    .object({ label: z.string(), refId: z.string().nullable(), day: day.nullable() })
    .nullable(),
  reverses: z.object({ id: uuidSchema, ref: z.string() }).nullable(),
  reversedBy: z.array(z.object({ id: uuidSchema, ref: z.string(), entryDate: day })),
  /** The change or deletion this entry belongs to, whichever of its entries it is. */
  cancellation: z
    .object({
      how: z.enum(CANCEL_KINDS),
      byName: z.string(),
      at: z.string(),
      reason: z.string(),
      original: entryLink,
      opposite: entryLink,
      autoReversal: entryLink.nullable(),
      autoOpposite: entryLink.nullable(),
      corrected: entryLink.nullable(),
    })
    .nullable(),
  /** The entry this one was posted in place of. */
  corrects: entryLink.nullable(),
  /** For the member asking: a posted entry typed by hand, not cancelled yet, and the permission. */
  canChange: z.boolean(),
  canDelete: z.boolean(),
});
export type JournalEntryDetail = z.infer<typeof journalEntryDetailSchema>;

// ─── General ledger and trial balance ────────────────────────────────────────

/** Rows the general ledger returns at most (newest first); the totals always cover the whole range. */
export const LEDGER_MAX_ROWS = 1000;
/** The most an export asks for: a busy account's whole year. */
export const LEDGER_EXPORT_ROWS = 100_000;

export const generalLedgerQuerySchema = z.object({
  accountId: uuidSchema,
  from: day,
  to: day,
  locationId: uuidSchema.optional(),
  limit: z.coerce.number().int().min(1).max(LEDGER_EXPORT_ROWS).default(LEDGER_MAX_ROWS),
});
export type GeneralLedgerQuery = z.infer<typeof generalLedgerQuerySchema>;

export const generalLedgerSchema = z.object({
  businessId: uuidSchema,
  account: financeAccountSchema.omit({ balanceMinor: true, lines: true }),
  from: day,
  to: day,
  /** Balances on the account's normal side. */
  openingMinor: z.number().int(),
  debitMinor: z.number().int(),
  creditMinor: z.number().int(),
  closingMinor: z.number().int(),
  debitLines: z.number().int(),
  creditLines: z.number().int(),
  /** Newest first; `balanceMinor` = the balance after the line. */
  rows: z.array(
    z.object({
      entryId: uuidSchema,
      ref: z.string(),
      entryDate: day,
      description: z.string(),
      memo: z.string().nullable(),
      sourceType: z.string().nullable(),
      locationName: z.string().nullable(),
      debitMinor: z.number().int(),
      creditMinor: z.number().int(),
      balanceMinor: z.number().int(),
    }),
  ),
  /** Lines in the range beyond the `limit` asked for (the oldest ones), not listed. */
  omitted: z.number().int(),
});
export type GeneralLedger = z.infer<typeof generalLedgerSchema>;

export const trialBalanceQuerySchema = z.object({
  asOf: day,
  locationId: uuidSchema.optional(),
});

export const trialBalanceReportSchema = z.object({
  businessId: uuidSchema,
  asOf: day,
  /** Accounts with a balance; each balance in the debit or the credit column. */
  rows: z.array(
    z.object({
      accountId: uuidSchema,
      code: z.string(),
      name: z.string(),
      type: z.enum(ACCOUNT_TYPES),
      debitMinor: z.number().int(),
      creditMinor: z.number().int(),
    }),
  ),
  totalDebitMinor: z.number().int(),
  totalCreditMinor: z.number().int(),
  balanced: z.boolean(),
});
export type TrialBalanceReport = z.infer<typeof trialBalanceReportSchema>;
