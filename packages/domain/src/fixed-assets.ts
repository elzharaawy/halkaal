import { z } from 'zod';
import { addMonths, monthDays, monthLabel } from './bank';
import { formatMinor } from './money';
import { namedAccountSchema } from './purchasing';
import { addDays } from './report-schemas';
import {
  dayCell,
  filesTotal,
  moneyCell,
  numberCell,
  rowOf,
  totalRow,
  type ReportTable,
} from './report-table';
import { uuidSchema } from './schemas';

/*
 * Fixed assets (docs/phase-9-plan.md §10): what the business owns, what it cost, what it has lost in value and what is
 * left. Straight line only, in whole months, for the books only: tax depreciation follows other rules. What is left of
 * everything in the register is account 1500 less 1590.
 */

export const ASSET_KINDS = [
  'equipment',
  'furniture',
  'computers',
  'vehicle',
  'building',
  'other',
] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];
export const ASSET_KIND_LABEL: Record<AssetKind, string> = {
  equipment: 'Equipment',
  furniture: 'Furniture',
  computers: 'Computers and tills',
  vehicle: 'Vehicle',
  building: 'Building work',
  other: 'Other',
};

/** How it is in the books when it is added: the question that keeps a purchase from being booked twice. */
export const ASSET_HOW = ['booked', 'expense', 'bank', 'owned'] as const;
export type AssetHow = (typeof ASSET_HOW)[number];
export const ASSET_HOW_LABEL: Record<AssetHow, string> = {
  booked: 'On the books already',
  expense: 'Moved from an expense',
  bank: 'Paid from the bank',
  owned: 'Owned before Tably',
};

/** What an account is for when its code cannot say (a business may use the code for something of its own). */
export const ASSET_ACCOUNT_PURPOSES = [
  'asset_cost',
  'asset_lost',
  'asset_expense',
  'asset_result',
] as const;
export type AssetAccountPurpose = (typeof ASSET_ACCOUNT_PURPOSES)[number];

export const MAX_ASSET_MONTHS = 600;
/** The same amount in the books this close by is asked about before anything is posted. */
export const MAYBE_BOOKED_DAYS = 60;

const day = z.iso.date();
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Expected YYYY-MM');
const minor = z.number().int();
const amount = minor.min(0).max(100_000_000_000);

// ─── Straight line ───────────────────────────────────────────────────────────

export interface AssetPlan {
  costMinor: number;
  /** What it is still worth after the months. */
  endValueMinor: number;
  /** Lost before Tably had it. */
  lostBeforeMinor: number;
  /** 0 = it keeps its value. */
  months: number;
  /** YYYY-MM: counts in full. */
  firstMonth: string;
}

/** What the months have to share. */
export const toSpread = (p: Omit<AssetPlan, 'firstMonth'>): number =>
  p.months === 0 ? 0 : p.costMinor - p.lostBeforeMinor - p.endValueMinor;

/** What the asset loses in its `n`-th month (1 = the first): whole cents, and the last month takes what is left over. */
export function monthLoss(p: Omit<AssetPlan, 'firstMonth'>, n: number): number {
  if (n < 1 || n > p.months) return 0;
  const all = toSpread(p);
  const each = Math.floor(all / p.months);
  return n < p.months ? each : all - each * (p.months - 1);
}

/** The month of the `n`-th loss. */
export const lossMonth = (p: Pick<AssetPlan, 'firstMonth'>, n: number): string =>
  addMonths(p.firstMonth, n - 1);

/** The months that have to be posted by `today` and are not: each is due on its last day. `until` (a month) is not in it. */
export function dueLosses(
  p: AssetPlan,
  posted: number,
  today: string,
  until?: string,
): { month: string; amountMinor: number }[] {
  const out: { month: string; amountMinor: number }[] = [];
  for (let n = posted + 1; n <= p.months; n++) {
    const m = lossMonth(p, n);
    if (monthDays(m).to > today || (until && m >= until)) break;
    out.push({ month: m, amountMinor: monthLoss(p, n) });
  }
  return out;
}

/** What an asset did to the register, day by day: to what is owned (`cost`) and to what is lost of it. */
export interface AssetEvent {
  day: string;
  costMinor: number;
  lostMinor: number;
}
export const heldOn = (events: readonly AssetEvent[], asOf: string) =>
  events
    .filter((e) => e.day <= asOf)
    .reduce(
      (n, e) => ({ costMinor: n.costMinor + e.costMinor, lostMinor: n.lostMinor + e.lostMinor }),
      { costMinor: 0, lostMinor: 0 },
    );

// ─── Input ───────────────────────────────────────────────────────────────────

const words = {
  name: z.string().trim().min(1, 'Give it a name').max(80),
  kind: z.enum(ASSET_KINDS),
  note: z.string().trim().max(200).default(''),
};

export const assetInputSchema = z
  .object({
    /** Made by the form: the same one sent twice is added once. */
    id: uuidSchema,
    locationId: uuidSchema,
    ...words,
    how: z.enum(ASSET_HOW),
    /** The line in the books it comes from: for `booked` and `expense`. */
    lineId: uuidSchema.nullish(),
    /** The day it posts; `booked` posts nothing and has the day of its line. */
    entryDate: day.nullish(),
    costMinor: minor.min(1, 'Give what it cost').max(100_000_000_000),
    endValueMinor: amount.default(0),
    lostBeforeMinor: amount.default(0),
    months: z.number().int().min(0).max(MAX_ASSET_MONTHS),
    firstMonth: month,
    /** Seen: the books have the same amount near that day, and it is something else. */
    notBooked: z.boolean().default(false),
  })
  .superRefine((a, ctx) => {
    const fail = (path: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [path], message });
    const line = a.how === 'booked' || a.how === 'expense';
    if (line && !a.lineId) fail('lineId', 'Choose where it is in the books');
    if (!line && a.lineId) fail('lineId', 'Nothing in the books belongs to this one');
    if (a.how !== 'booked' && !a.entryDate) fail('entryDate', 'Choose a day');
    if (a.how !== 'owned' && a.lostBeforeMinor > 0)
      fail('lostBeforeMinor', 'Only what was owned before has lost value already');
    if (a.lostBeforeMinor > a.costMinor) fail('lostBeforeMinor', 'More than it cost');
    if (a.months > 0 && toSpread(a) <= 0)
      fail('endValueMinor', 'Nothing is left to spread over the months');
  });
export type AssetInput = z.infer<typeof assetInputSchema>;

export const assetEditSchema = z
  .object({ name: words.name, kind: words.kind, note: z.string().trim().max(200) })
  .partial()
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Nothing to change');
export type AssetEdit = z.infer<typeof assetEditSchema>;

const reason = z.string().trim().min(1, 'Say why').max(200);
export const assetUndoSchema = z.object({ reason, entryDate: day.optional() });

export const DISPOSAL_KINDS = ['sold', 'scrapped'] as const;
export type DisposalKind = (typeof DISPOSAL_KINDS)[number];
export const assetDisposalInputSchema = z
  .object({
    id: uuidSchema,
    kind: z.enum(DISPOSAL_KINDS),
    entryDate: day,
    /** Paid into the bank. */
    paidMinor: amount.default(0),
    reason,
  })
  .refine((d) => d.kind === 'sold' || d.paidMinor === 0, {
    path: ['paidMinor'],
    message: 'What was scrapped brought no money in',
  });
export type AssetDisposalInput = z.infer<typeof assetDisposalInputSchema>;

export const assetsQuerySchema = z.object({
  asOf: day.optional(),
  locationId: uuidSchema.optional(),
});
export const ASSET_LINE_ACCOUNTS = ['equipment', 'expense'] as const;
export const assetLinesQuerySchema = z.object({
  on: z.enum(ASSET_LINE_ACCOUNTS),
  q: z.string().trim().max(80).optional(),
});

// ─── Views ───────────────────────────────────────────────────────────────────

/** A line of the books an asset can stand for: on 1500, or on an expense account. */
export const assetLineSchema = z.object({
  lineId: uuidSchema,
  entryId: uuidSchema,
  entryNo: minor,
  day,
  description: z.string(),
  source: z.enum(['supplier_bill', 'expense', 'manual']),
  billId: uuidSchema.nullable(),
  account: namedAccountSchema,
  locationId: uuidSchema.nullable(),
  amountMinor: minor,
  /** Less credit notes and what assets stand for already. */
  leftMinor: minor,
});
export type AssetLine = z.infer<typeof assetLineSchema>;
export const assetLinesSchema = z.object({ lines: z.array(assetLineSchema) });

export const ASSET_STATUSES = ['in_use', 'sold', 'scrapped', 'undone'] as const;
export type AssetStatus = (typeof ASSET_STATUSES)[number];
export const ASSET_STATUS_LABEL: Record<AssetStatus, string> = {
  in_use: 'In use',
  sold: 'Sold',
  scrapped: 'Scrapped',
  undone: 'Undone',
};

export const assetRowSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  kind: z.enum(ASSET_KINDS),
  note: z.string(),
  locationId: uuidSchema,
  locationName: z.string(),
  how: z.enum(ASSET_HOW),
  onBooksFrom: day,
  /** On the day asked for. */
  status: z.enum(ASSET_STATUSES),
  /** Its last change of status, when it is not in use. */
  closedOn: day.nullable(),
  months: minor,
  monthsPosted: minor,
  firstMonth: month,
  /** What it cost, also when it is gone. */
  boughtMinor: minor,
  costMinor: minor,
  lostMinor: minor,
  leftMinor: minor,
  /** The next month's loss: 0 when nothing is left to lose. */
  nextLossMinor: minor,
});
export type AssetRow = z.infer<typeof assetRowSchema>;

export const assetRegisterSchema = z.object({
  businessId: uuidSchema,
  asOf: day,
  today: day,
  lockedThrough: day.nullable(),
  accounts: z.object({
    cost: namedAccountSchema,
    lost: namedAccountSchema,
    expense: namedAccountSchema,
    result: namedAccountSchema,
  }),
  /** The bank and opening equity, as an entry names them. */
  bank: namedAccountSchema.nullable(),
  equity: namedAccountSchema.nullable(),
  places: z.array(z.object({ id: uuidSchema, name: z.string(), today: day })),
  rows: z.array(assetRowSchema),
  closed: z.array(assetRowSchema),
  totals: z.object({ costMinor: minor, lostMinor: minor, leftMinor: minor }),
  /** The month of `asOf`: what it posts, or posted. */
  month: z.object({ month, lossMinor: minor, posted: z.boolean() }),
  /** On 1500, and no asset stands for it. */
  waiting: z.array(assetLineSchema),
  /** Only for all venues together: accounts have no venue of their own. */
  books: z
    .object({
      costMinor: minor,
      lostMinor: minor,
      /** On 1500 and not in the register. */
      notInRegisterMinor: minor,
      /** Register and what is not in it yet = 1500 less 1590. */
      matches: z.boolean(),
    })
    .nullable(),
});
export type AssetRegister = z.infer<typeof assetRegisterSchema>;

export const assetEntrySchema = z.object({
  day,
  what: z.string(),
  entryId: uuidSchema,
  entryNo: minor,
  /** What it did to what is left. */
  amountMinor: minor,
  leftMinor: minor,
  /** The day it belongs to, when its month was locked. */
  lateOf: day.nullable(),
});
const undone = z.object({ byName: z.string(), at: z.string(), on: day, reason: z.string() });
export const assetDetailSchema = z.object({
  businessId: uuidSchema,
  today: day,
  asset: assetRowSchema,
  endValueMinor: minor,
  lostBeforeMinor: minor,
  lastLossMinor: minor,
  addedByName: z.string(),
  addedAt: z.string(),
  /** Where it was in the books, for `booked` and `expense`. */
  line: assetLineSchema.nullable(),
  entries: z.array(assetEntrySchema),
  disposal: z
    .object({
      id: uuidSchema,
      kind: z.enum(DISPOSAL_KINDS),
      day,
      paidMinor: minor,
      /** Above zero: a gain. */
      resultMinor: minor,
      reason: z.string(),
      byName: z.string(),
      at: z.string(),
    })
    .nullable(),
  undone: undone.nullable(),
  /** The first day a sale or an undo can have: its last entry's. */
  notBefore: day,
  lockedThrough: day.nullable(),
  accounts: assetRegisterSchema.shape.accounts,
  history: z.array(z.object({ at: z.string(), byName: z.string(), what: z.string() })),
});
export type AssetDetail = z.infer<typeof assetDetailSchema>;

/** What `MAYBE_BOOKED` answers with: things in the books that could be this purchase. */
export const maybeBookedSchema = z.object({
  lines: z.array(assetLineSchema),
  assets: z.array(z.object({ id: uuidSchema, name: z.string(), day })),
});
export type MaybeBooked = z.infer<typeof maybeBookedSchema>;

export const assetMonths = (r: Pick<AssetRow, 'months' | 'monthsPosted'>): string =>
  r.months === 0 ? 'Keeps its value' : `${r.monthsPosted} of ${r.months}`;

/** The file of the register: assets, what is not in it yet, and the accounts. */
export const assetTables = (r: AssetRegister): ReportTable[] => [
  {
    title: `Fixed assets on ${r.asOf}`,
    head: ['Asset', 'Kind', 'Venue', 'On the books', 'Months', 'Cost', 'Lost', 'Left'],
    rows: [
      ...r.rows.map((x) =>
        rowOf(
          x.name,
          ASSET_KIND_LABEL[x.kind],
          x.locationName,
          dayCell(x.onBooksFrom),
          assetMonths(x),
          moneyCell(x.costMinor),
          moneyCell(x.lostMinor),
          moneyCell(x.leftMinor),
        ),
      ),
      totalRow(
        'Total',
        '',
        '',
        '',
        '',
        moneyCell(r.totals.costMinor),
        moneyCell(r.totals.lostMinor),
        moneyCell(r.totals.leftMinor),
      ),
    ],
  },
  {
    title: 'Sold, scrapped and undone',
    head: ['Asset', 'Kind', 'Venue', 'What', 'Day', 'Months', 'Cost'],
    rows: r.closed.map((x) =>
      rowOf(
        x.name,
        ASSET_KIND_LABEL[x.kind],
        x.locationName,
        ASSET_STATUS_LABEL[x.status],
        x.closedOn ? dayCell(x.closedOn) : '',
        numberCell(x.monthsPosted),
        moneyCell(x.boughtMinor),
      ),
    ),
  },
  {
    title: 'Not in the register yet',
    head: ['Day', 'What', 'Amount'],
    rows: [
      ...r.waiting.map((l) => rowOf(dayCell(l.day), l.description, moneyCell(l.leftMinor))),
      ...(r.waiting.length
        ? [filesTotal('Total', '', moneyCell(r.waiting.reduce((n, l) => n + l.leftMinor, 0)))]
        : []),
    ],
  },
  ...(r.books
    ? [
        {
          title: 'Against the books',
          head: ['What', 'Amount'],
          rows: [
            rowOf('Left in the register', moneyCell(r.totals.leftMinor)),
            rowOf(
              `On ${r.accounts.cost.code} and not in the register`,
              moneyCell(r.books.notInRegisterMinor),
            ),
            rowOf(`${r.accounts.cost.code} ${r.accounts.cost.name}`, moneyCell(r.books.costMinor)),
            rowOf(
              `${r.accounts.lost.code} ${r.accounts.lost.name}`,
              moneyCell(0 - r.books.lostMinor),
            ),
          ],
        },
      ]
    : []),
];

export interface AssetPreviewLine {
  day: string;
  what: string;
  debit: string;
  credit: string;
  amountMinor: number;
}

/** What adding an asset will post, for the form: the purchase, and the months that have ended. */
export function assetPreview(
  a: AssetPlan & { how: AssetHow; day: string; today: string },
  names: {
    cost: string;
    lost: string;
    expense: string;
    bank: string;
    equity: string;
    from: string;
  },
): { lines: AssetPreviewLine[]; then: string | null } {
  const lines: AssetPreviewLine[] = [];
  const add = (what: string, credit: string, amountMinor: number, on = a.day) => {
    if (amountMinor > 0) lines.push({ day: on, what, debit: names.cost, credit, amountMinor });
  };
  if (a.how === 'bank') add(ASSET_HOW_LABEL.bank, names.bank, a.costMinor);
  if (a.how === 'expense') add(ASSET_HOW_LABEL.expense, names.from, a.costMinor);
  if (a.how === 'owned') {
    add('Lost already', names.lost, a.lostBeforeMinor);
    add(ASSET_HOW_LABEL.owned, names.equity, a.costMinor - a.lostBeforeMinor);
  }
  const due = dueLosses(a, 0, a.today);
  for (const d of due)
    if (d.amountMinor > 0)
      lines.push({
        day: monthDays(d.month).to,
        what: monthLabel(d.month),
        debit: names.expense,
        credit: names.lost,
        amountMinor: d.amountMinor,
      });
  const next = due.length + 1;
  if (next > a.months) return { lines, then: null };
  const [each, last] = [monthLoss(a, next), monthLoss(a, a.months)];
  const end = monthLabel(lossMonth(a, a.months));
  return {
    lines,
    then:
      next === a.months
        ? `Then ${formatMinor(last)} in ${end}, the last month`
        : `Then ${formatMinor(each)} each month on its last day${last === each ? '' : `, ${formatMinor(last)} in the last one`}, until ${end}`,
  };
}

/** The day a month's loss is posted for: its last day, or later when the asset was not in the register then. */
export const lossDay = (m: string, notBefore: string): string => {
  const { to } = monthDays(m);
  return to < notBefore ? notBefore : to;
};

/** From when the same amount in the books is worth asking about. */
export const maybeBookedRange = (on: string) => ({
  from: addDays(on, -MAYBE_BOOKED_DAYS),
  to: addDays(on, MAYBE_BOOKED_DAYS),
});
