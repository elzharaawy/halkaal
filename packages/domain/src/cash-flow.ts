import { z } from 'zod';
import type { AccountType } from './enums';
import { MANUAL_FORMS } from './manual-entries';
import { moneyCell, rowOf, totalRow, type ReportTable } from './report-table';
import { uuidSchema } from './schemas';

/**
 * The cash flow statement (docs/phase-9-plan.md §5): why there is more or less cash than at the start. Every line is the
 * account on the other side of the cash, straight from the journal. Reading needs `finance:cash_flow`, business-wide.
 */

/** What an account is on the statement. `cash` = its balance is cash. */
export const CASH_FLOW_KINDS = ['cash', 'operating', 'investing', 'financing'] as const;
export type CashFlowKind = (typeof CASH_FLOW_KINDS)[number];
export const CASH_FLOW_PARTS = ['operating', 'investing', 'financing'] as const;
export type CashFlowPart = (typeof CASH_FLOW_PARTS)[number];

export const CASH_FLOW_LABEL: Record<CashFlowKind, string> = {
  cash: 'Counts as cash',
  operating: 'Operating',
  investing: 'Investing',
  financing: 'Financing',
};

/** Card payments not paid out yet: cash, on a line of its own. */
export const CARD_CASH_CODE = '1010';
/** Cash on hand, card clearing, cash in transit and the bank: always cash. */
export const CASH_CODES: readonly string[] = ['1000', CARD_CASH_CODE, '1020', '1100'];

type Marked = { code: string; type: AccountType; cashFlow: CashFlowKind | null };

/** What an account is when the business has not chosen. */
export const defaultCashFlow = (a: Pick<Marked, 'code' | 'type'>): CashFlowKind =>
  CASH_CODES.includes(a.code) ? 'cash' : a.type === 'equity' ? 'financing' : 'operating';

export const cashFlowKindOf = (a: Marked): CashFlowKind =>
  CASH_CODES.includes(a.code) ? 'cash' : (a.cashFlow ?? defaultCashFlow(a));

/** What a business may choose for an account; only an asset can be cash. */
export const cashFlowChoices = (type: AccountType): readonly CashFlowKind[] =>
  type === 'asset' ? CASH_FLOW_KINDS : CASH_FLOW_PARTS;

/** A line: an account, or the part of 1050 that bills put on guests' accounts or that guests paid. */
export const CASH_LINE_PATTERN = /^[0-9a-f-]{36}(:charged|:paid)?$/;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');
const cents = z.number().int();

const filters = {
  from: day,
  to: day,
  locationId: uuidSchema.optional(),
  /** Cash accounts left out for one look, by id, with commas. */
  without: z
    .string()
    .max(2_000)
    .optional()
    .transform((v) => (v ? v.split(',') : []))
    .pipe(z.array(uuidSchema).max(50)),
};
export const cashFlowQuerySchema = z.object(filters);
export type CashFlowQuery = z.infer<typeof cashFlowQuerySchema>;

export const cashFlowEntriesQuerySchema = z.object({
  ...filters,
  line: z.string().regex(CASH_LINE_PATTERN),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type CashFlowEntriesQuery = z.infer<typeof cashFlowEntriesQuerySchema>;

const heldSchema = z.object({ cashMinor: cents, cardMinor: cents, totalMinor: cents });

export const cashFlowSchema = z.object({
  businessId: uuidSchema,
  from: day,
  to: day,
  locationId: uuidSchema.nullable(),
  locationName: z.string().nullable(),
  /** The accounts that are cash, and whether this look counts them. */
  accounts: z.array(
    z.object({ id: uuidSchema, code: z.string(), name: z.string(), included: z.boolean() }),
  ),
  opening: heldSchema,
  closing: heldSchema,
  /** The entries that raised cash, and those that lowered it. */
  inMinor: cents,
  outMinor: cents,
  sections: z.array(
    z.object({
      key: z.enum(CASH_FLOW_PARTS),
      label: z.string(),
      lines: z.array(
        z.object({ key: z.string(), code: z.string(), label: z.string(), amountMinor: cents }),
      ),
      totalMinor: cents,
    }),
  ),
  /** Entries of no location on these days: in the whole business's statement only. */
  noVenue: z.object({ entries: cents, changeMinor: cents }),
  /** Opening cash and every line add up to the closing balance of the cash accounts in the books. */
  matches: z.boolean(),
});
export type CashFlowReport = z.infer<typeof cashFlowSchema>;

export const cashFlowEntriesSchema = z.object({
  businessId: uuidSchema,
  from: day,
  to: day,
  line: z.object({ key: z.string(), code: z.string(), label: z.string() }),
  entries: z.array(
    z.object({
      id: uuidSchema,
      ref: z.string(),
      entryDate: day,
      description: z.string(),
      sourceType: z.string().nullable(),
      form: z.enum(MANUAL_FORMS).nullable(),
      locationName: z.string().nullable(),
      /** What it did to cash on this line, and to all cash. */
      amountMinor: cents,
      cashMinor: cents,
    }),
  ),
  totalMinor: cents,
  total: cents,
  offset: cents,
  limit: cents,
});
export type CashFlowEntries = z.infer<typeof cashFlowEntriesSchema>;

export const CASH_HELD_LABEL = {
  cash: 'Cash and bank',
  card: 'Card payments not yet paid out',
} as const;

export function cashFlowTables(r: CashFlowReport): ReportTable[] {
  const held = (label: string, h: CashFlowReport['opening']) => [
    rowOf(label, CASH_HELD_LABEL.cash, moneyCell(h.cashMinor)),
    rowOf(label, CASH_HELD_LABEL.card, moneyCell(h.cardMinor)),
    totalRow(label, 'Total', moneyCell(h.totalMinor)),
  ];
  return [
    {
      title: 'Cash flow',
      head: ['Part', 'Line', 'Amount'],
      rows: [
        ...held('Opening cash', r.opening),
        ...r.sections.flatMap((s) => [
          ...s.lines.map((l) => rowOf(s.label, l.label, moneyCell(l.amountMinor))),
          totalRow(s.label, 'Total', moneyCell(s.totalMinor)),
        ]),
        ...held('Closing cash', r.closing),
      ],
    },
    {
      title: 'Cash in and out',
      head: [],
      rows: [
        rowOf('Cash in', moneyCell(r.inMinor)),
        rowOf('Cash out', moneyCell(r.outMinor)),
        ...(r.noVenue.changeMinor !== 0 || r.noVenue.entries > 0
          ? [
              rowOf(
                r.locationId
                  ? 'Not here: entries of no location'
                  : 'Of which entries of no location',
                moneyCell(r.noVenue.changeMinor),
              ),
            ]
          : []),
      ],
    },
  ];
}
