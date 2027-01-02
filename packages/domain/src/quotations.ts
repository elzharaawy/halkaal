import { z } from 'zod';
import { invoiceLineInputSchema, exemptionSchema, MAX_INVOICE_LINES } from './invoices';
import { namedAccountSchema } from './purchasing';
import { uuidSchema } from './schemas';

/*
 * Quotations (docs/phase-9-plan.md §7.12). One books nothing. What was sent never changes: a change is a new version with a
 * new secret link. A yes to the last version sent, before its last day ended, makes one draft invoice.
 */

const day = z.iso.date();
const minor = z.number().int();

export const quotationNo = (n: number): string => `QUO-${String(n).padStart(6, '0')}`;

export const QUOTATION_DAYS = 30;
export const MAX_QUOTATION_DAYS = 366;
/** The part of the storefront's address before the secret: `<storefront site>/q/<token>`. */
export const QUOTATION_PATH = 'q';

export const QUOTATION_STATUSES = ['draft', 'sent', 'withdrawn', 'discarded'] as const;
export type QuotationStatus = (typeof QUOTATION_STATUSES)[number];
export const QUOTATION_STATES = [
  'draft',
  'waiting',
  'accepted',
  'declined',
  'ended',
  'withdrawn',
  'discarded',
] as const;
export type QuotationState = (typeof QUOTATION_STATES)[number];
export const QUOTATION_STATE_LABEL: Record<QuotationState, string> = {
  draft: 'Draft',
  waiting: 'Waiting',
  accepted: 'Accepted',
  declined: 'Declined',
  ended: 'Ended',
  withdrawn: 'Withdrawn',
  discarded: 'Thrown away',
};

/** How a quotation stands today: that of the last version sent. The last day counts until it ends for the business. */
export function quotationState(
  q: { status: QuotationStatus; lastDay: string | null; answer: 'yes' | 'no' | null },
  today: string,
): QuotationState {
  if (q.status !== 'sent') return q.status;
  if (q.answer) return q.answer === 'yes' ? 'accepted' : 'declined';
  return q.lastDay !== null && q.lastDay < today ? 'ended' : 'waiting';
}

// ─── the form ────────────────────────────────────────────────────────────────

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((s) => s || null);

const formShape = {
  /** The heading the customer sees: "Team lunch". */
  title: z.string().trim().min(1, 'Say what it is for').max(120),
  note: optionalText(500),
  noTax: z.boolean().default(false),
  lines: z.array(invoiceLineInputSchema).min(1, 'Add a line').max(MAX_INVOICE_LINES),
};
const whoShape = { customerId: uuidSchema, locationId: uuidSchema };

export const newQuotationSchema = z.object({ id: uuidSchema, ...whoShape, ...formShape });
export type NewQuotation = z.infer<typeof newQuotationSchema>;
/** The version not sent yet is replaced as a whole. For whom and where are fixed once one was sent. */
export const updateQuotationSchema = z.object({
  ...whoShape,
  ...formShape,
  revision: z.number().int(),
});
export type UpdateQuotation = z.infer<typeof updateQuotationSchema>;

export const sendQuotationSchema = z.object({
  /** The draft as it was seen, and which version it is: only the same one counts as sent before. */
  revision: z.number().int(),
  versionId: uuidSchema,
  lastDay: day,
});
export type SendQuotation = z.infer<typeof sendQuotationSchema>;

export const mailQuotationSchema = z.object({
  id: uuidSchema,
  to: z.email('Type a full e-mail address').max(200),
});
export type MailQuotation = z.infer<typeof mailQuotationSchema>;

export const withdrawQuotationSchema = z.object({
  reason: z.string().trim().min(1, 'Say why').max(200),
});

const answerShape = {
  answer: z.enum(['yes', 'no']),
  name: z.string().trim().min(1, 'Type a name').max(80),
  /** Why not. */
  reason: optionalText(300),
};
/** An answer given by phone, written down by staff. */
export const recordAnswerSchema = z.object({ versionId: uuidSchema, ...answerShape });
export type RecordAnswer = z.infer<typeof recordAnswerSchema>;

// ─── what HQ shows ───────────────────────────────────────────────────────────

const doneBy = z.object({ byName: z.string(), at: z.string() });
const taxSchema = z.object({
  name: z.string().nullable(),
  ratePpm: z.number().int(),
  netMinor: minor,
  taxMinor: minor,
});

export const quotationLineSchema = z.object({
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
});
export type QuotationLine = z.infer<typeof quotationLineSchema>;

/** Names and addresses as they were when it was sent. */
export const quotationPrintedSchema = z.object({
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
});
export type QuotationPrinted = z.infer<typeof quotationPrintedSchema>;

export const quotationAnswerSchema = z.object({
  answer: z.enum(['yes', 'no']),
  /** Null: the customer was deleted. */
  name: z.string().nullable(),
  reason: z.string().nullable(),
  at: z.string(),
  /** Who wrote it down, when it came by phone; null = on the link. */
  recordedBy: z.string().nullable(),
});
export type QuotationAnswer = z.infer<typeof quotationAnswerSchema>;

export const quotationVersionSchema = z.object({
  id: uuidSchema,
  no: z.number().int(),
  title: z.string(),
  note: z.string().nullable(),
  noTax: z.boolean(),
  exempt: exemptionSchema.nullable(),
  netMinor: minor,
  taxMinor: minor,
  totalMinor: minor,
  taxes: z.array(taxSchema),
  lines: z.array(quotationLineSchema),
  lastDay: day.nullable(),
  sent: doneBy.nullable(),
  /** The customer's page; null = not sent, or its key was changed since: a new version makes a new link. */
  link: z.string().nullable(),
  printed: quotationPrintedSchema.nullable(),
  answer: quotationAnswerSchema.nullable(),
});
export type QuotationVersion = z.infer<typeof quotationVersionSchema>;

export const quotationSchema = z.object({
  id: uuidSchema,
  businessId: uuidSchema,
  number: z.string().nullable(),
  nextNumber: z.string(),
  status: z.enum(QUOTATION_STATUSES),
  state: z.enum(QUOTATION_STATES),
  revision: z.number().int(),
  today: day,
  customer: z.object({
    /** Null: their details were deleted. */
    id: uuidSchema.nullable(),
    name: z.string(),
    email: z.string().nullable(),
    /** An invoice can only be issued on a guest credit account. */
    hasAccount: z.boolean(),
  }),
  location: z.object({ id: uuidSchema, name: z.string() }),
  /** Newest first. The first one may be a change not sent yet. */
  versions: z.array(quotationVersionSchema),
  /** Made by the yes. */
  invoice: z
    .object({ id: uuidSchema, number: z.string().nullable(), status: z.string() })
    .nullable(),
  created: doneBy,
  updatedByName: z.string(),
  closed: doneBy.extend({ reason: z.string().nullable() }).nullable(),
  mails: z.array(
    z.object({
      id: uuidSchema,
      version: z.number().int(),
      to: z.string().nullable(),
      byName: z.string(),
      at: z.string(),
      status: z.enum(['sending', 'sent', 'failed']),
    }),
  ),
  emailConfigured: z.boolean(),
});
export type Quotation = z.infer<typeof quotationSchema>;

export const lastSent = (q: Pick<Quotation, 'versions'>): QuotationVersion | null =>
  q.versions.find((v) => v.sent !== null) ?? null;
export const unsent = (q: Pick<Quotation, 'versions'>): QuotationVersion | null =>
  q.versions.find((v) => v.sent === null) ?? null;

export const QUOTATION_FILTERS = [
  'all',
  'draft',
  'waiting',
  'accepted',
  'declined',
  'ended',
] as const;
export type QuotationFilter = (typeof QUOTATION_FILTERS)[number];
export const QUOTATION_FILTER_LABEL: Record<QuotationFilter, string> = {
  all: 'All',
  draft: 'Drafts',
  waiting: 'Waiting for an answer',
  accepted: 'Accepted',
  declined: 'Declined',
  ended: 'Ended',
};

export const quotationsQuerySchema = z.object({
  filter: z.enum(QUOTATION_FILTERS).default('all'),
  customerId: uuidSchema.optional(),
});

export const quotationListSchema = z.object({
  businessId: uuidSchema,
  today: day,
  tiles: z.object({
    waiting: z.number().int(),
    waitingMinor: minor,
    /** Accepted, and nobody issued the draft invoice yet. */
    toInvoice: z.number().int(),
    toInvoiceMinor: minor,
    /** Waiting, with a last day within a week. */
    ending: z.number().int(),
    endingFirst: z.string().nullable(),
    drafts: z.number().int(),
  }),
  rows: z.array(
    z.object({
      id: uuidSchema,
      number: z.string().nullable(),
      state: z.enum(QUOTATION_STATES),
      customerId: uuidSchema.nullable(),
      customerName: z.string(),
      title: z.string(),
      version: z.number().int(),
      /** A changed version waits to be sent. */
      hasChange: z.boolean(),
      sentAt: z.string().nullable(),
      locationId: uuidSchema,
      lastDay: day.nullable(),
      totalMinor: minor,
      answerReason: z.string().nullable(),
    }),
  ),
});
export type QuotationList = z.infer<typeof quotationListSchema>;

export const quotationOptionsSchema = z.object({
  businessId: uuidSchema,
  today: day,
  customers: z.array(
    z.object({ id: uuidSchema, name: z.string(), exempt: exemptionSchema.nullable() }),
  ),
  venues: z.array(z.object({ id: uuidSchema, name: z.string() })),
  accounts: z.array(namedAccountSchema),
  accountId: uuidSchema.nullable(),
  taxes: z.array(z.object({ id: uuidSchema, name: z.string(), ratePpm: z.number().int() })),
  taxCategoryId: uuidSchema.nullable(),
});
export type QuotationOptions = z.infer<typeof quotationOptionsSchema>;

// ─── what the customer sees ──────────────────────────────────────────────────

const tokenSchema = z.string().min(1).max(100);
export const publicQuotationRequestSchema = z.strictObject({ token: tokenSchema });
export const publicQuotationAnswerSchema = z.strictObject({ token: tokenSchema, ...answerShape });
export type PublicQuotationAnswer = z.infer<typeof publicQuotationAnswerSchema>;

/** Listed field by field: nothing else of the business, the customer or an earlier version reaches whoever has the link. */
export const publicQuotationSchema = z.discriminatedUnion('state', [
  /** A newer version was sent: its own link shows it. */
  z.strictObject({ state: z.literal('replaced'), seller: z.string(), number: z.string() }),
  z.strictObject({
    state: z.enum(['waiting', 'accepted', 'declined', 'ended']),
    seller: z.string(),
    address: z.string().nullable(),
    customer: z.string(),
    number: z.string(),
    title: z.string(),
    note: z.string().nullable(),
    lastDay: day,
    lines: z.array(
      z.strictObject({
        description: z.string(),
        qtyMilli: z.number().int(),
        unitPriceMinor: minor,
        discountMinor: minor,
        netMinor: minor,
        taxed: z.boolean(),
      }),
    ),
    netMinor: minor,
    taxes: z.array(
      z.strictObject({ name: z.string().nullable(), ratePpm: z.number().int(), taxMinor: minor }),
    ),
    totalMinor: minor,
    /** The name given with the answer. */
    answeredBy: z.string().nullable(),
  }),
]);
export type PublicQuotation = z.infer<typeof publicQuotationSchema>;
export type PublicQuotationView = Exclude<PublicQuotation, { state: 'replaced' }>;
