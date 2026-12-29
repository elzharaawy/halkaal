import { z } from 'zod';
import { undoInputSchema } from './bank';
import { dayCell, moneyCell, rowOf, totalRow, type ReportTable } from './report-table';
import { journalSourceLabel } from './finance';
import { uuidSchema } from './schemas';

/**
 * Expenses: everything on the books' operating and other expense accounts (6 to 9), whatever posted it, and a form to
 * record one. Cost of sales (5) stays out: it comes from stock. Reading needs `finance:view`, recording
 * `finance:manage`, business-wide. A mistake is undone (the opposite entry), never deleted.
 */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');
const cents = z.number().int();

/** The drawer's own difference at a count: nobody types an expense there. */
export const OVER_SHORT_CODE = '6100';

/** Whether an account belongs on the expenses list. */
export const isExpenseAccount = (a: { type: string; code: string }): boolean =>
  a.type === 'expense' && !a.code.startsWith('5');

/**
 * Whether staff may put cash from the drawer on it: not cost of sales, the drawer's own accounts (over/short, and
 * "Paid outs", which is a cash out without a category), card fees, payroll or what fixed assets lose (`purpose`).
 */
export const isDrawerExpenseAccount = (a: {
  type: string;
  code: string;
  isActive: boolean;
  purpose?: string | null;
}): boolean =>
  a.isActive &&
  !a.purpose &&
  isExpenseAccount(a) &&
  ![OVER_SHORT_CODE, '6200', '6400', '6600'].includes(a.code) &&
  !a.code.startsWith('7');

export const EXPENSE_PAID_FROM = ['bank', 'drawer'] as const;
export type ExpensePaidFrom = (typeof EXPENSE_PAID_FROM)[number];

/** Where an expense came from, and the journal sources behind each choice (`other`: everything else). */
export const EXPENSE_SOURCES = {
  recorded: { label: 'Recorded here', types: ['expense'] },
  bills: { label: 'Supplier bills', types: ['supplier_bill', 'supplier_credit'] },
  drawer: { label: 'Cash drawer', types: ['cash_movement', 'shift_close'] },
  payroll: { label: 'Payroll', types: ['pay_run'] },
  assets: {
    label: 'Fixed assets',
    types: ['fixed_asset', 'fixed_asset_undo', 'depreciation', 'asset_disposal'],
  },
  other: { label: 'Other', types: [] },
} as const satisfies Record<string, { label: string; types: readonly string[] }>;
export type ExpenseSource = keyof typeof EXPENSE_SOURCES;
export const EXPENSE_SOURCE_KEYS = Object.keys(EXPENSE_SOURCES) as [
  ExpenseSource,
  ...ExpenseSource[],
];

// ─── The receipt's photo ─────────────────────────────────────────────────────

export const RECEIPT_MAX_BYTES = 5 * 1024 * 1024;
/** Base64 of the largest photo. */
const RECEIPT_MAX_BASE64 = Math.ceil(RECEIPT_MAX_BYTES / 3) * 4;
/** Room for the photo and the rest of the form. */
export const RECEIPT_BODY_LIMIT = RECEIPT_MAX_BASE64 + 16 * 1024;
export const RECEIPT_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type ReceiptType = (typeof RECEIPT_TYPES)[number];

/** What a picture is, from its first bytes (a file's name and claimed type prove nothing); null = not one we keep. */
export function receiptTypeOf(b: Uint8Array): ReceiptType | null {
  const at = (from: number, bytes: readonly number[]) => bytes.every((x, i) => b[from + i] === x);
  if (at(0, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (at(0, [0x52, 0x49, 0x46, 0x46]) && at(8, [0x57, 0x45, 0x42, 0x50])) return 'image/webp';
  return null;
}

const photo = z
  .string()
  .min(1)
  .max(RECEIPT_MAX_BASE64, 'The photo is larger than 5 MB')
  .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'The photo did not arrive whole');
export const receiptInputSchema = z.object({ photo });

export const expenseInputSchema = z.object({
  /** Made by the form: sending the same expense twice records it once. */
  id: uuidSchema,
  locationId: uuidSchema,
  paidOn: day,
  accountId: uuidSchema,
  amountMinor: z.number().int().positive().max(100_000_000_00),
  /** `drawer` = cash from the open drawer, today (a paid-out its count sees). */
  paidFrom: z.enum(EXPENSE_PAID_FROM),
  note: z.string().trim().max(200).nullish(),
  /** The receipt's photo, base64. */
  photo: photo.nullish(),
});
export type ExpenseInput = z.infer<typeof expenseInputSchema>;
export const undoExpenseSchema = undoInputSchema;

// ─── The list ────────────────────────────────────────────────────────────────

export const EXPENSES_PAGE_SIZE = 50;
export const expensesQuerySchema = z.object({
  from: day,
  to: day,
  locationId: uuidSchema.optional(),
  accountId: uuidSchema.optional(),
  source: z.enum(EXPENSE_SOURCE_KEYS).optional(),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(1000).default(EXPENSES_PAGE_SIZE),
});

export const expenseRowSchema = z.object({
  /** The journal line. */
  id: uuidSchema,
  entryId: uuidSchema,
  ref: z.string(),
  entryDate: day,
  description: z.string(),
  category: z.string(),
  locationName: z.string().nullable(),
  sourceType: z.string().nullable(),
  /** The opposite of an earlier entry. */
  isReversal: z.boolean(),
  /** What it adds to expenses: negative for reversals, credits and a drawer that was over. */
  amountMinor: cents,
  /** The record behind it, when it was recorded on the Expenses page. */
  expense: z
    .object({
      id: uuidSchema,
      paidFrom: z.enum(EXPENSE_PAID_FROM),
      byName: z.string(),
      hasReceipt: z.boolean(),
      undone: z.object({ byName: z.string(), reason: z.string() }).nullable(),
    })
    .nullable(),
});
export type ExpenseRow = z.infer<typeof expenseRowSchema>;

export const expenseListSchema = z.object({
  businessId: uuidSchema,
  from: day,
  to: day,
  rows: z.array(expenseRowSchema),
  total: z.number().int(),
  offset: z.number().int(),
  limit: z.number().int(),
  /** Of every row the filters leave, not only this page. */
  totalMinor: cents,
  byCategory: z.array(z.object({ accountId: uuidSchema, name: z.string(), amountMinor: cents })),
  /** Expense accounts; `open` ones can be recorded to. */
  categories: z.array(
    z.object({ id: uuidSchema, code: z.string(), name: z.string(), open: z.boolean() }),
  ),
  /** Where an expense can be recorded, its trading day now, and whether its drawer can pay. */
  places: z.array(
    z.object({
      id: uuidSchema,
      name: z.string(),
      today: day,
      drawer: z.enum(['open', 'closed', 'counted', 'relay']),
    }),
  ),
  /** Nothing can be dated on or before this day (locked months). */
  lockedThrough: day.nullable(),
});
export type ExpenseList = z.infer<typeof expenseListSchema>;

export const PAID_FROM_LABEL: Record<ExpensePaidFrom, string> = {
  bank: 'Bank',
  drawer: 'Cash drawer',
};

/** Where the money came from, as far as the entry says. */
export function expensePaidFrom(r: Pick<ExpenseRow, 'expense' | 'sourceType'>): string {
  if (r.expense) return PAID_FROM_LABEL[r.expense.paidFrom];
  if (r.sourceType === 'cash_movement') return PAID_FROM_LABEL.drawer;
  if (r.sourceType === 'supplier_bill') return 'On account';
  return '';
}

export function expenseTables(list: ExpenseList): ReportTable[] {
  return [
    {
      title: 'Expenses',
      head: [
        'Date',
        'Entry',
        'Category',
        'Description',
        'Location',
        'Source',
        'Paid from',
        'Recorded by',
        'Receipt',
        'Undone',
        'Amount',
      ],
      rows: [
        ...list.rows.map((r) =>
          rowOf(
            dayCell(r.entryDate),
            r.ref,
            r.category,
            r.description,
            r.locationName ?? '',
            r.isReversal ? 'Reversal' : journalSourceLabel(r.sourceType),
            expensePaidFrom(r),
            r.expense?.byName ?? '',
            r.expense?.hasReceipt ? 'yes' : '',
            r.expense?.undone && !r.isReversal ? r.expense.undone.reason : '',
            moneyCell(r.amountMinor),
          ),
        ),
        totalRow('Total', '', '', '', '', '', '', '', '', '', moneyCell(list.totalMinor)),
      ],
    },
  ];
}
