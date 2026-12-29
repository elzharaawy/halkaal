import { z } from 'zod';
import { MAX_BILL_UNIT_PRICE_MINOR, workOutBillLine } from './bill-lines';
import { daysLate } from './customers';
import { allocate, money } from './money';
import { formatRate } from './pricing';
import { namedAccountSchema } from './purchasing';
import { divRoundHalfEven } from './quantity';
import {
  dayCell,
  filesTotal,
  moneyCell,
  rowOf,
  type ReportCell,
  type ReportTable,
} from './report-table';
import { uuidSchema } from './schemas';

/*
 * Invoices (docs/phase-9-plan.md §7). Two kinds, or sales would count twice: `sale` is work outside the till, and issuing
 * it posts the sale; `bills` puts bills already on a customer's account on paper and posts nothing. An issued invoice
 * never changes: a credit note corrects it, and never by more than the invoice.
 */

const day = z.iso.date();
const minor = z.number().int();

export const INVOICE_KINDS = ['sale', 'bills'] as const;
export type InvoiceKind = (typeof INVOICE_KINDS)[number];
export const INVOICE_KIND_LABEL: Record<InvoiceKind, string> = {
  sale: 'Work outside the till',
  bills: 'Bills already on the account',
};
export const INVOICE_STATUSES = ['draft', 'issued', 'discarded', 'withdrawn'] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export const MAX_INVOICE_LINES = 100;
export const MAX_INVOICE_BILLS = 200;
export const MAX_INVOICE_NUMBER = 900_000;

const six = (n: number) => String(n).padStart(6, '0');
export const invoiceNo = (n: number): string => `INV-${six(n)}`;
export const creditNoteNo = (n: number): string => `CN-${six(n)}`;

// ─── what a line comes to ────────────────────────────────────────────────────

export interface InvoiceLineAmounts {
  qtyMilli: number;
  unitPriceMinor: number;
  discountPpm?: number | null;
  discountMinor?: number | null;
  taxRatePpm: number;
}

/** The one place an invoice line is worked out, as on supplier bills. For an exempt customer there is no tax. */
export const workOutInvoiceLine = (line: InvoiceLineAmounts, noTax = false) =>
  workOutBillLine({ ...line, taxRatePpm: noTax ? 0 : line.taxRatePpm });

export function invoiceTotals(lines: readonly InvoiceLineAmounts[], noTax = false) {
  const worked = lines.map((l) => workOutInvoiceLine(l, noTax));
  const sum = (key: 'netMinor' | 'taxMinor' | 'totalMinor') =>
    worked.reduce((n, l) => n + l[key], 0);
  return {
    lines: worked,
    netMinor: sum('netMinor'),
    taxMinor: sum('taxMinor'),
    totalMinor: sum('totalMinor'),
    problem: worked.find((l) => l.problem)?.problem ?? null,
  };
}

export interface CreditableLine {
  readonly qtyMilli: number;
  readonly netMinor: number;
  readonly taxMinor: number;
  /** Given back before. */
  readonly creditedQtyMilli: number;
  readonly creditedNetMinor: number;
  readonly creditedTaxMinor: number;
}

/**
 * What giving back `qtyMilli` of a line comes to: the share of everything given back so far, less what was given back
 * before. So parts never add up to more than the line, and the last one gives exactly what is left. Null: more than is left.
 */
export function creditOf(
  line: CreditableLine,
  qtyMilli: number,
): { netMinor: number; taxMinor: number } | null {
  const upTo = line.creditedQtyMilli + qtyMilli;
  if (qtyMilli <= 0 || upTo > line.qtyMilli) return null;
  const share = (minor: number) =>
    Number(divRoundHalfEven(BigInt(minor) * BigInt(upTo), BigInt(line.qtyMilli)));
  return {
    netMinor: share(line.netMinor) - line.creditedNetMinor,
    taxMinor: share(line.taxMinor) - line.creditedTaxMinor,
  };
}

export interface TaxPart {
  ratePpm: number;
  netMinor: number;
  taxMinor: number;
}

/** The part of a bill that is on an account, before tax and per tax rate: shared like the bill, to the cent. */
export function partOnAccount(
  bill: readonly TaxPart[],
  amountMinor: number,
): { netMinor: number; taxMinor: number; taxes: TaxPart[] } {
  const weights = bill.flatMap((t) => [t.netMinor, t.taxMinor]);
  const shares = weights.some((w) => w > 0)
    ? allocate(money(amountMinor), weights).map((m) => m.amountMinor)
    : weights.map((_, i) => (i === 0 ? amountMinor : 0));
  const taxes = bill
    .map((t, i) => ({
      ratePpm: t.ratePpm,
      netMinor: shares[i * 2]!,
      taxMinor: shares[i * 2 + 1]!,
    }))
    .filter((t) => t.netMinor !== 0 || t.taxMinor !== 0);
  return {
    netMinor: taxes.reduce((n, t) => n + t.netMinor, 0),
    taxMinor: taxes.reduce((n, t) => n + t.taxMinor, 0),
    taxes,
  };
}

/**
 * Which payments paid one invoice. Payments go to the oldest due first, whichever they were meant for, so this follows
 * them in that order: `bills` as `settleCredit` sorts them, `payments` as they were made. Money paid back to the
 * customer is below zero: it takes back the latest payments. The parts add up to what `settleCredit` counts as paid.
 */
export function paymentsOn<P extends { amountMinor: number }>(
  bills: readonly { orderId: string; chargedMinor: number; refundedMinor: number }[],
  payments: readonly P[],
  id: string,
): P[] {
  // What came back over a bill's own amount pays the others first.
  let base = bills.reduce((n, x) => n + Math.max(0, x.refundedMinor - x.chargedMinor), 0);
  const kept: P[] = [];
  for (const p of payments) {
    if (p.amountMinor > 0) {
      kept.push({ ...p });
      continue;
    }
    let back = -p.amountMinor;
    while (back > 0 && kept.length > 0) {
      const last = kept.at(-1)!;
      const taken = Math.min(back, last.amountMinor);
      back -= taken;
      kept[kept.length - 1] = { ...last, amountMinor: last.amountMinor - taken };
      if (taken === last.amountMinor) kept.pop();
    }
    base -= back;
  }
  let from = 0;
  for (const b of bills) {
    const open = Math.max(0, b.chargedMinor - b.refundedMinor);
    if (b.orderId === id) {
      let at = base;
      return kept.flatMap((p) => {
        const start = at;
        at += p.amountMinor;
        const part = Math.min(at, from + open) - Math.max(start, from);
        return part > 0 ? [{ ...p, amountMinor: part }] : [];
      });
    }
    from += open;
  }
  return [];
}

// ─── the form ────────────────────────────────────────────────────────────────

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((s) => s || null);

export const invoiceLineInputSchema = z
  .object({
    description: z.string().trim().min(1, 'Say what it is').max(200),
    accountId: uuidSchema,
    /** Three decimals: 1.5 = 1_500. */
    qtyMilli: z.number().int().min(1).max(1_000_000_000),
    unitPriceMinor: z.number().int().min(0).max(MAX_BILL_UNIT_PRICE_MINOR),
    /** As typed: a share or an amount, at most one of them. */
    discountPpm: z.number().int().min(0).max(1_000_000).nullish(),
    discountMinor: z.number().int().min(0).max(MAX_BILL_UNIT_PRICE_MINOR).nullish(),
    /** One of the business's own rates; null = no tax on this line. */
    taxCategoryId: uuidSchema.nullable(),
  })
  .refine((l) => l.discountPpm == null || l.discountMinor == null, 'One discount per line');
export type InvoiceLineInput = z.infer<typeof invoiceLineInputSchema>;

const formShape = {
  customerId: uuidSchema,
  locationId: uuidSchema,
  theirOrderNo: optionalText(60),
  /** Days after the invoice day; null = as many as the customer's account has. */
  dueDays: z.number().int().min(0).max(365).nullable().default(null),
  note: optionalText(500),
  /** The customer pays no sales tax; their record says why. */
  noTax: z.boolean().default(false),
};
const linesSchema = z.array(invoiceLineInputSchema).min(1, 'Add a line').max(MAX_INVOICE_LINES);
const orderIdsSchema = z
  .array(uuidSchema)
  .min(1, 'Choose a bill')
  .max(MAX_INVOICE_BILLS)
  .refine((ids) => new Set(ids).size === ids.length, 'A bill is listed twice');

export const newInvoiceSchema = z.discriminatedUnion('kind', [
  z.object({ id: uuidSchema, kind: z.literal('sale'), ...formShape, lines: linesSchema }),
  z.object({ id: uuidSchema, kind: z.literal('bills'), ...formShape, orderIds: orderIdsSchema }),
]);
export type NewInvoice = z.infer<typeof newInvoiceSchema>;
/** A draft is replaced as a whole. `lines` for a typed one, `orderIds` for bills. */
export const updateInvoiceSchema = z.object({
  ...formShape,
  version: z.number().int(),
  lines: linesSchema.optional(),
  orderIds: orderIdsSchema.optional(),
});
export type UpdateInvoice = z.infer<typeof updateInvoiceSchema>;

export const issueInvoiceSchema = z.object({
  /** The draft as it was seen. */
  version: z.number().int(),
  /** The day of the sale. */
  day,
  dueOn: day,
  /** They were told that it goes over the limit, or that the account is on hold. */
  acceptLimit: z.boolean().default(false),
});
export type IssueInvoice = z.infer<typeof issueInvoiceSchema>;

export const withdrawInvoiceSchema = z.object({
  reason: z.string().trim().min(1, 'Say why').max(200),
});

export const CREDIT_NOTE_REASONS = ['Wrong price', 'Not delivered', 'Agreed afterwards'] as const;
export const newCreditNoteSchema = z.object({
  id: uuidSchema,
  day,
  reason: z.string().trim().min(1, 'Say why').max(200),
  /** Null: everything that is left. */
  lines: z
    .array(z.object({ lineId: uuidSchema, qtyMilli: z.number().int().min(1) }))
    .min(1)
    .max(MAX_INVOICE_LINES)
    .refine((l) => new Set(l.map((x) => x.lineId)).size === l.length, 'A line is listed twice')
    .nullable(),
});
export type NewCreditNote = z.infer<typeof newCreditNoteSchema>;

export const sendInvoiceSchema = z.object({
  id: uuidSchema,
  to: z.email('Type a full e-mail address').max(200),
  /** Send this credit note of it instead. */
  creditNoteId: uuidSchema.nullish(),
});
export type SendInvoice = z.infer<typeof sendInvoiceSchema>;

// ─── what HQ shows ───────────────────────────────────────────────────────────

/** Names, addresses and terms as they were when it was issued. */
export const invoicePrintedSchema = z.object({
  seller: z.object({
    name: z.string(),
    legalName: z.string().nullable(),
    address: z.string().nullable(),
    taxNumber: z.string().nullable(),
  }),
  customer: z.object({
    name: z.string(),
    address: z.string().nullable(),
    taxNumber: z.string().nullable(),
  }),
  howToPay: z.string().nullable(),
});
export type InvoicePrinted = z.infer<typeof invoicePrintedSchema>;

export const exemptionSchema = z.object({ reason: z.string(), certificate: z.string() });
export type Exemption = z.infer<typeof exemptionSchema>;

const taxPartSchema = z.object({
  /** Null: no name kept, a bill's rate. */
  name: z.string().nullable(),
  ratePpm: z.number().int(),
  netMinor: minor,
  taxMinor: minor,
});
export type InvoiceTax = z.infer<typeof taxPartSchema>;

export const invoiceLineSchema = z.object({
  id: uuidSchema,
  description: z.string(),
  accountId: uuidSchema,
  accountName: z.string(),
  qtyMilli: z.number().int(),
  unitPriceMinor: minor,
  discountPpm: z.number().int().nullable(),
  discountMinor: minor,
  taxCategoryId: uuidSchema.nullable(),
  taxName: z.string().nullable(),
  taxRatePpm: z.number().int(),
  netMinor: minor,
  taxMinor: minor,
  totalMinor: minor,
  creditedQtyMilli: z.number().int(),
  creditedNetMinor: minor,
  creditedTaxMinor: minor,
});
export type InvoiceLine = z.infer<typeof invoiceLineSchema>;

const invoiceBillShape = {
  orderId: uuidSchema,
  orderNumber: z.number().int(),
  day,
  locationName: z.string(),
  dueOn: day,
  netMinor: minor,
  taxMinor: minor,
  /** What of the bill is on the account. */
  totalMinor: minor,
};
export const invoiceBillSchema = z.object({
  ...invoiceBillShape,
  /** Still owed on that bill now. */
  leftMinor: minor,
});
export type InvoiceBill = z.infer<typeof invoiceBillSchema>;

const entryLink = z.object({ id: uuidSchema, ref: z.string() }).nullable();
const doneBy = z.object({ byName: z.string(), at: z.string() });

export const creditNoteSchema = z.object({
  id: uuidSchema,
  number: z.string(),
  day,
  reason: z.string(),
  netMinor: minor,
  taxMinor: minor,
  totalMinor: minor,
  lines: z.array(
    z.object({
      lineId: uuidSchema,
      description: z.string(),
      qtyMilli: z.number().int(),
      netMinor: minor,
      taxMinor: minor,
    }),
  ),
  byName: z.string(),
  at: z.string(),
  entry: entryLink,
});
export type CreditNote = z.infer<typeof creditNoteSchema>;

export const invoiceMailSchema = z.object({
  id: uuidSchema,
  creditNote: z.string().nullable(),
  /** Null: removed with the customer's details. */
  to: z.string().nullable(),
  byName: z.string(),
  at: z.string(),
  status: z.enum(['sending', 'sent', 'failed']),
});

export const INVOICE_STATES = [
  'draft',
  'to_pay',
  'late',
  'paid',
  'credited',
  'document',
  'withdrawn',
  'discarded',
] as const;
export type InvoiceState = (typeof INVOICE_STATES)[number];
export const INVOICE_STATE_LABEL: Record<InvoiceState, string> = {
  draft: 'Draft',
  to_pay: 'To be paid',
  late: 'Late',
  paid: 'Paid',
  credited: 'Given back',
  document: 'For bills',
  withdrawn: 'Withdrawn',
  discarded: 'Thrown away',
};

/** How an invoice stands today. What is owed for bills is on the bills, not on the paper. */
export function invoiceState(
  i: {
    kind: InvoiceKind;
    status: InvoiceStatus;
    dueOn: string | null;
    totalMinor: number;
    creditedMinor: number;
    leftMinor: number;
  },
  today: string,
): InvoiceState {
  if (i.status !== 'issued') return i.status;
  if (i.kind === 'bills') return 'document';
  if (i.creditedMinor >= i.totalMinor) return 'credited';
  if (i.leftMinor === 0) return 'paid';
  return i.dueOn !== null && daysLate(i.dueOn, today) > 0 ? 'late' : 'to_pay';
}

const invoiceShape = {
  id: uuidSchema,
  kind: z.enum(INVOICE_KINDS),
  status: z.enum(INVOICE_STATUSES),
  state: z.enum(INVOICE_STATES),
  number: z.string().nullable(),
  /** The invoice day: the day of the sale. */
  day: day.nullable(),
  dueOn: day.nullable(),
  daysLate: z.number().int(),
  netMinor: minor,
  taxMinor: minor,
  totalMinor: minor,
  /** Given back by credit notes. */
  creditedMinor: minor,
  /** Still owed: worked out, because payments go to the oldest due first. Null on a draft. */
  leftMinor: minor.nullable(),
};

export const invoiceSchema = z.object({
  ...invoiceShape,
  businessId: uuidSchema,
  version: z.number().int(),
  today: day,
  customer: z.object({
    /** Null: their details were deleted. */
    id: uuidSchema.nullable(),
    name: z.string(),
    email: z.string().nullable(),
  }),
  location: z.object({ id: uuidSchema, name: z.string() }),
  theirOrderNo: z.string().nullable(),
  dueDays: z.number().int().nullable(),
  note: z.string().nullable(),
  noTax: z.boolean(),
  exempt: exemptionSchema.nullable(),
  /** Null on a draft. */
  printed: invoicePrintedSchema.nullable(),
  taxes: z.array(taxPartSchema),
  lines: z.array(invoiceLineSchema),
  bills: z.array(invoiceBillSchema),
  creditNotes: z.array(creditNoteSchema),
  paidMinor: minor,
  payments: z.array(
    z.object({ day, method: z.string().nullable(), byName: z.string(), amountMinor: minor }),
  ),
  /** The journal entry, for people who see the books of the whole business. */
  entry: entryLink,
  createdBy: doneBy,
  updatedByName: z.string(),
  issued: doneBy.nullable(),
  /** Thrown away or withdrawn. */
  closed: doneBy.extend({ reason: z.string().nullable() }).nullable(),
  mails: z.array(invoiceMailSchema),
  /** False: no mail service is set up, so nothing can be sent. */
  emailConfigured: z.boolean(),
  /** What issuing a draft would do to the account. */
  account: z
    .object({
      owedMinor: minor,
      limitMinor: minor,
      dueDays: z.number().int(),
      onHold: z.boolean(),
    })
    .nullable(),
  nextNumber: z.string(),
  /** The quotation whose yes made it. */
  quotation: z.object({ id: uuidSchema, number: z.string() }).nullable(),
  /** On a draft: tax rates on it that are different now. Saving it again uses today's. */
  changedRates: z.array(z.string()),
  /** What issuing posts, under the business's own names of the accounts. */
  owedOn: namedAccountSchema.nullable(),
  taxOn: namedAccountSchema.nullable(),
});
export type Invoice = z.infer<typeof invoiceSchema>;

export const INVOICE_FILTERS = ['all', 'draft', 'to_pay', 'late', 'paid'] as const;
export type InvoiceFilter = (typeof INVOICE_FILTERS)[number];
export const INVOICE_FILTER_LABEL: Record<InvoiceFilter, string> = {
  all: 'All',
  draft: 'Drafts',
  to_pay: 'To be paid',
  late: 'Late',
  paid: 'Paid',
};
export const inInvoiceFilter = (s: InvoiceState, f: InvoiceFilter): boolean =>
  f === 'all' ||
  (f === 'to_pay'
    ? s === 'to_pay' || s === 'late'
    : f === 'paid'
      ? s === 'paid' || s === 'credited'
      : s === f);

export const invoicesQuerySchema = z.object({
  from: day,
  to: day,
  filter: z.enum(INVOICE_FILTERS).default('all'),
  customerId: uuidSchema.optional(),
});

export const invoiceRowSchema = z.object({
  ...invoiceShape,
  customerId: uuidSchema.nullable(),
  /** As printed; the customer's own name on a draft. */
  customerName: z.string(),
  locationName: z.string(),
  /** The note, or the first line. */
  about: z.string(),
  bills: z.number().int(),
});
export type InvoiceRow = z.infer<typeof invoiceRowSchema>;

export const invoiceListSchema = z.object({
  businessId: uuidSchema,
  from: day,
  to: day,
  today: day,
  /** Whatever the days chosen, at the locations the reader may see. */
  tiles: z.object({
    toPayMinor: minor,
    toPay: z.number().int(),
    lateMinor: minor,
    late: z.number().int(),
    mostDaysLate: z.number().int(),
    /** Typed invoices of this month, and less this month's credit notes. */
    invoicedMinor: minor,
    afterCreditNotesMinor: minor,
    drafts: z.number().int(),
  }),
  /** Newest first; drafts have no day and are always there. */
  rows: z.array(invoiceRowSchema),
});
export type InvoiceList = z.infer<typeof invoiceListSchema>;

export const uninvoicedBillsSchema = z.object({
  bills: z.array(z.object(invoiceBillShape)),
});
export type UninvoicedBills = z.infer<typeof uninvoicedBillsSchema>;

/** What the form needs. */
export const invoiceOptionsSchema = z.object({
  businessId: uuidSchema,
  today: day,
  nextNumber: z.string(),
  /** Those with an account open. */
  customers: z.array(
    z.object({
      id: uuidSchema,
      name: z.string(),
      owedMinor: minor,
      limitMinor: minor,
      dueDays: z.number().int(),
      onHold: z.boolean(),
      exempt: exemptionSchema.nullable(),
    }),
  ),
  venues: z.array(z.object({ id: uuidSchema, name: z.string() })),
  accounts: z.array(namedAccountSchema),
  /** Proposed on each line; null: the person chooses. */
  accountId: uuidSchema.nullable(),
  dueDays: z.number().int().nullable(),
  taxes: z.array(z.object({ id: uuidSchema, name: z.string(), ratePpm: z.number().int() })),
  taxCategoryId: uuidSchema.nullable(),
  owedOn: namedAccountSchema.nullable(),
  taxOn: namedAccountSchema.nullable(),
});
export type InvoiceOptions = z.infer<typeof invoiceOptionsSchema>;

// ─── settings ────────────────────────────────────────────────────────────────

/** In the order they are listed when one save changed several. */
export const INVOICE_SETTINGS = ['how_to_pay', 'due_days', 'account', 'first_number'] as const;
export type InvoiceSetting = (typeof INVOICE_SETTINGS)[number];
export const INVOICE_SETTING_LABEL: Record<InvoiceSetting, string> = {
  how_to_pay: 'How to pay',
  due_days: 'Due after',
  account: 'Account for lines',
  first_number: 'First invoice',
};

export const invoiceSettingsInputSchema = z.object({
  /** Printed on every invoice: the business's bank details. */
  howToPay: optionalText(600),
  /** For new invoices; null = the days of the customer's account. */
  dueDays: z.number().int().min(0).max(365).nullable(),
  accountId: uuidSchema.nullable(),
  firstNumber: z.number().int().min(1).max(MAX_INVOICE_NUMBER),
});
export type InvoiceSettingsInput = z.infer<typeof invoiceSettingsInputSchema>;

export const invoiceSettingsSchema = z.object({
  businessId: uuidSchema,
  howToPay: z.string().nullable(),
  dueDays: z.number().int().nullable(),
  accountId: uuidSchema.nullable(),
  accounts: z.array(namedAccountSchema),
  firstNumber: z.number().int(),
  /** An invoice was issued: the numbers go on from there. */
  firstNumberFixed: z.boolean(),
  nextNumber: z.number().int(),
  lastInvoice: z.string().nullable(),
  lastCreditNote: z.string().nullable(),
  lastQuotation: z.string().nullable(),
  changes: z.array(
    z.object({
      what: z.enum(INVOICE_SETTINGS),
      before: z.string().nullable(),
      after: z.string().nullable(),
      byName: z.string(),
      at: z.string(),
    }),
  ),
});
export type InvoiceSettings = z.infer<typeof invoiceSettingsSchema>;

// ─── as files ────────────────────────────────────────────────────────────────

/** "Sales tax 8.875%". */
export const invoiceTaxLabel = (t: { name: string | null; ratePpm: number }): string =>
  `${t.name ?? 'Sales tax'} ${formatRate(t.ratePpm)}`;

export function invoiceTables(list: InvoiceList): ReportTable[] {
  const cell = (v: number | null): ReportCell => (v === null ? '' : moneyCell(v));
  const sum = (of: (r: InvoiceRow) => number) => list.rows.reduce((n, r) => n + of(r), 0);
  return [
    {
      title: 'Invoices',
      head: [
        'Number',
        'Customer',
        'Day',
        'Due',
        'For',
        'Location',
        'Before tax',
        'Tax',
        'Total',
        'Given back',
        'Still owed',
        'Status',
      ],
      rows: [
        ...list.rows.map((r) =>
          rowOf(
            r.number ?? 'Draft',
            r.customerName,
            r.day ? dayCell(r.day) : '',
            r.dueOn ? dayCell(r.dueOn) : '',
            r.about,
            r.locationName,
            moneyCell(r.netMinor),
            moneyCell(r.taxMinor),
            moneyCell(r.totalMinor),
            moneyCell(r.creditedMinor),
            // What bills still owe is on the bills.
            r.kind === 'bills' ? '' : cell(r.leftMinor),
            INVOICE_STATE_LABEL[r.state],
          ),
        ),
        // Drafts and bills from the till are in it too, so only what is owed adds up to something.
        filesTotal(
          'Still owed',
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          moneyCell(sum((r) => (r.kind === 'sale' ? (r.leftMinor ?? 0) : 0))),
          '',
        ),
      ],
    },
  ];
}
