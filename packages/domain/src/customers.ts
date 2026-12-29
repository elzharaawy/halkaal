import { namedAccountSchema } from './purchasing';
import { z } from 'zod';
import { formatMinor } from './money';
import {
  dayCell,
  filesTotal,
  moneyCell,
  numberCell,
  rowOf,
  type ReportTable,
} from './report-table';
import { uuidSchema } from './schemas';
import { creditTransferSchema } from './credit-transfers';
import { customerWriteOffSchema } from './write-offs';

/*
 * Customers and guest credit. A customer is somebody staff added with their consent; guests of online orders are never
 * copied in. Guest credit is money a guest owes the business for bills put on their account (not a gift card, not money
 * paid ahead): the sale and its tax count on the day of the bill, a later payment only moves money.
 */

const day = z.iso.date();
const minor = z.number().int();
const wholeAmount = z.number().int().min(1).max(100_000_000);

export const DEFAULT_CREDIT = { limitMinor: 20_000, dueDays: 30, holdDays: 30 } as const;
export const DELETED_CUSTOMER = 'Deleted customer';

// ─── who owes what ───────────────────────────────────────────────────────────

/** What was put on an account for one bill. */
export interface CreditBill {
  /** The bill; for an invoice, the invoice's id. */
  readonly orderId: string;
  /** When it was put on the account, and the day it is due. */
  readonly at: string;
  readonly dueOn: string;
  readonly chargedMinor: number;
  /** Given back to the account by refunds of the bill, or by credit notes. */
  readonly refundedMinor: number;
}

/**
 * What is left of each bill. A refund first lowers its own bill; what is over, and everything the guest has paid (or was
 * written off), pays the oldest bills first, by the day they are due. Below zero the guest is in credit.
 */
export function settleCredit<T extends CreditBill>(
  bills: readonly T[],
  paidMinor: number,
): { owedMinor: number; bills: (T & { leftMinor: number })[] } {
  let pool =
    paidMinor + bills.reduce((n, b) => n + Math.max(0, b.refundedMinor - b.chargedMinor), 0);
  const settled = [...bills]
    .sort(
      (a, b) =>
        a.dueOn.localeCompare(b.dueOn) ||
        a.at.localeCompare(b.at) ||
        a.orderId.localeCompare(b.orderId),
    )
    .map((b) => {
      const open = Math.max(0, b.chargedMinor - b.refundedMinor);
      const paid = Math.min(open, pool);
      pool -= paid;
      return { ...b, leftMinor: open - paid };
    });
  return {
    owedMinor: bills.reduce((n, b) => n + b.chargedMinor - b.refundedMinor, 0) - paidMinor,
    bills: settled,
  };
}

/** Which part of a payment goes to which bill, oldest first. */
export function planCreditPayment<T extends { leftMinor: number }>(
  bills: readonly T[],
  amountMinor: number,
): (T & { paysMinor: number })[] {
  let pool = amountMinor;
  return bills
    .filter((b) => b.leftMinor > 0)
    .map((b) => {
      const paysMinor = Math.min(b.leftMinor, pool);
      pool -= paysMinor;
      return { ...b, paysMinor };
    });
}

/** Days past the day it was due; 0 when it is not late. */
export const daysLate = (dueOn: string, today: string): number =>
  Math.max(0, Math.round((Date.parse(today) - Date.parse(dueOn)) / 86_400_000));

export interface CreditAging {
  notDueMinor: number;
  lateMinor: number;
  veryLateMinor: number;
}
/** What is owed by how late it is: not due yet, 1 to 30 days late, over 30. */
export function creditAging(
  bills: readonly { dueOn: string; leftMinor: number }[],
  today: string,
): CreditAging {
  const out: CreditAging = { notDueMinor: 0, lateMinor: 0, veryLateMinor: 0 };
  for (const b of bills) {
    const late = daysLate(b.dueOn, today);
    out[late === 0 ? 'notDueMinor' : late <= 30 ? 'lateMinor' : 'veryLateMinor'] += b.leftMinor;
  }
  return out;
}

export const CREDIT_HOLDS = ['by_hand', 'late'] as const;
export type CreditHold = (typeof CREDIT_HOLDS)[number];

/** Why an account is on hold: somebody put it there, or its oldest unpaid bill is `holdDays` late (null: never). */
export function creditHold(a: {
  heldByHand: boolean;
  oldestDueOn: string | null;
  holdDays: number | null;
  today: string;
}): CreditHold | null {
  if (a.heldByHand) return 'by_hand';
  return a.holdDays !== null &&
    a.oldestDueOn !== null &&
    daysLate(a.oldestDueOn, a.today) >= Math.max(1, a.holdDays)
    ? 'late'
    : null;
}

/** An account as the till sees it. */
export const posCreditSchema = z.object({
  owedMinor: minor,
  limitMinor: minor,
  hold: z.enum(CREDIT_HOLDS).nullable(),
  /** The Relay has not heard from the cloud: bills put on the account elsewhere may be missing. */
  mayBeOld: z.boolean(),
  /**
   * A staff account (docs/phase-9-plan.md §9), and whether a bill may go on it: `off` = staff credit is off, `left` = they no
   * longer work here. `shown` false: the numbers above are blank, only people who may approve see them.
   */
  staff: z.object({ state: z.enum(['open', 'off', 'left']), shown: z.boolean() }).nullish(),
});
export type PosCredit = z.infer<typeof posCreditSchema>;

export type CreditProblem = 'hold' | 'limit' | 'old';
/** Why this amount needs a manager; empty when staff may put it on the account themselves. */
export function creditProblems(credit: PosCredit, amountMinor: number): CreditProblem[] {
  const out: CreditProblem[] = [];
  if (credit.hold) out.push('hold');
  if (credit.owedMinor + amountMinor > credit.limitMinor) out.push('limit');
  if (credit.mayBeOld) out.push('old');
  return out;
}
export const creditProblemText = (p: CreditProblem, credit: PosCredit): string =>
  ({
    hold:
      credit.hold === 'late' ? 'the account is on hold: a bill is late' : 'the account is on hold',
    limit: `it goes over the ${formatMinor(credit.limitMinor)} limit`,
    old: 'this location is offline, so the balance may be old',
  })[p];

/** A customer as the till finds them: enough to tell two apart, no more. */
export const posCustomerSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  isCompany: z.boolean(),
  /** The last four digits of their phone. */
  phoneEnd: z.string().nullable(),
  /** Null: no account open. */
  credit: posCreditSchema.nullable(),
  /** Staff: whose account it is, so the till does not offer them as the manager who approves it. */
  membershipIds: z.array(uuidSchema).optional(),
});
export type PosCustomer = z.infer<typeof posCustomerSchema>;
export const posCustomersSchema = z.object({ customers: z.array(posCustomerSchema) });
export type PosCustomers = z.infer<typeof posCustomersSchema>;
export const posCustomerQuerySchema = z.object({
  q: z.string().trim().max(80).default(''),
  /** Only those with an account open. */
  credit: z.enum(['true', 'false']).default('false'),
});
export const POS_CUSTOMERS_SHOWN = 12;

export const digitsOf = (s: string) => s.replace(/\D/g, '');
/** A phone number to compare: digits only, without the US country code. */
export const phoneKey = (phone: string): string => {
  const d = digitsOf(phone);
  return d.length === 11 && d.startsWith('1') ? d.slice(1) : d;
};
export const phoneEndOf = (phone: string | null): string | null =>
  phone ? digitsOf(phone).slice(-4) || null : null;

/** Whether a customer answers a search: every word in the name or e-mail, or digits in the phone. */
export function matchesCustomer(
  c: { name: string; phone?: string | null; phoneEnd?: string | null; email?: string | null },
  q: string,
): boolean {
  const query = q.trim().toLowerCase();
  if (!query) return true;
  const hay = `${c.name} ${c.email ?? ''}`.toLowerCase();
  if (query.split(/\s+/).every((w) => hay.includes(w))) return true;
  const digits = digitsOf(query);
  return digits.length >= 3 && digitsOf(c.phone ?? c.phoneEnd ?? '').includes(digits);
}

const phoneSchema = z
  .string()
  .trim()
  .max(30)
  .regex(/^[+0-9 ().-]*$/, 'Use digits, spaces and + ( ) . -')
  .refine((s) => s === '' || digitsOf(s).length >= 7, 'That phone number is too short');
const consentSchema = z.literal(
  true,
  'Ask the customer first: their details are kept only if they agree',
);
const customerNameSchema = z.string().trim().min(1, 'Type a name').max(80);

/** Staff add somebody at the till: a name and a phone number. An account and its limit are opened in HQ only. */
export const tillCustomerInputSchema = z.object({
  /** Made by the tablet, so the same customer sent twice is added once. */
  id: uuidSchema,
  name: customerNameSchema,
  phone: phoneSchema.refine((s) => s !== '', 'Type a phone number'),
  consent: consentSchema,
});
export type TillCustomerInput = z.infer<typeof tillCustomerInputSchema>;
export const tillCustomerSchema = z.object({
  customer: posCustomerSchema,
  /** That phone number was already a customer's: nobody was added, this is them. */
  existing: z.boolean(),
});
export type TillCustomer = z.infer<typeof tillCustomerSchema>;

// ─── on the Relay ────────────────────────────────────────────────────────────

/**
 * What a Relay needs to put bills on accounts without the cloud. Sent beside the HQ copy, not in it: balances change all
 * day. `lastSeq`: the Relay's own events counted in these balances; it adds what it did since.
 */
export const relayCustomersSchema = z.object({
  version: z.string(),
  lastSeq: z.number().int(),
  /** Left out when `version` is the one the Relay asked with. */
  data: z
    .object({
      holdDays: z.number().int().nullable(),
      customers: z.array(
        z.object({
          id: uuidSchema,
          name: z.string(),
          isCompany: z.boolean(),
          phoneEnd: z.string().nullable(),
          credit: z
            .object({
              owedMinor: minor,
              limitMinor: minor,
              heldByHand: z.boolean(),
              oldestDueOn: day.nullable(),
            })
            .nullable(),
          /** A staff account: every membership of that person, and whether a bill may go on it (Relay 0.1.11). */
          staff: z
            .object({ membershipIds: z.array(uuidSchema), state: z.enum(['open', 'off', 'left']) })
            .optional(),
        }),
      ),
    })
    .optional(),
});
export type RelayCustomers = z.infer<typeof relayCustomersSchema>;
export type RelayCustomer = NonNullable<RelayCustomers['data']>['customers'][number];

// ─── HQ: customers ───────────────────────────────────────────────────────────

const customerFields = z.object({
  name: customerNameSchema,
  isCompany: z.boolean().default(false),
  phone: phoneSchema.nullish(),
  email: z.union([z.literal(''), z.email('Type a full e-mail address').max(200)]).nullish(),
  note: z.string().trim().max(500).nullish(),
  /** They agreed to offers by e-mail; the day they said so is kept. */
  offersOk: z.boolean().default(false),
  /** For invoices. Left out: stays as it is. */
  billingAddress: z.string().trim().max(300).nullish(),
  taxNumber: z.string().trim().max(40).nullish(),
  /** Why they pay no sales tax (a school, a reseller), with their certificate's number: both, or neither. */
  exemptReason: z.string().trim().max(100).nullish(),
  exemptCertificate: z.string().trim().max(60).nullish(),
});
const bothOrNeither = (c: { exemptReason?: string | null; exemptCertificate?: string | null }) =>
  !c.exemptReason === !c.exemptCertificate;
const BOTH = 'Give the reason and the number of the certificate, or neither';
export const customerInputSchema = customerFields.refine(bothOrNeither, BOTH);
export type CustomerInput = z.infer<typeof customerInputSchema>;
/** Adding someone needs their word that their details may be kept. */
export const newCustomerSchema = customerFields
  .extend({ consent: consentSchema })
  .refine(bothOrNeither, BOTH);

export const CUSTOMER_FILTERS = ['all', 'recent', 'lapsed', 'credit'] as const;
export type CustomerFilter = (typeof CUSTOMER_FILTERS)[number];
export const CUSTOMER_FILTER_LABEL: Record<CustomerFilter, string> = {
  all: 'All',
  recent: 'Came in the last 30 days',
  lapsed: 'Not seen for 90 days',
  credit: 'Guest credit',
};
export const customersQuerySchema = z.object({
  q: z.string().trim().max(80).optional(),
  filter: z.enum(CUSTOMER_FILTERS).default('all'),
});
/** Rows a list page shows; the export has them all. */
export const CUSTOMERS_SHOWN = 200;

export const creditSummarySchema = z.object({
  owedMinor: minor,
  limitMinor: minor,
  dueDays: z.number().int(),
  hold: z.enum(CREDIT_HOLDS).nullable(),
  overLimit: z.boolean(),
  oldestDueOn: day.nullable(),
});
export type CreditSummary = z.infer<typeof creditSummarySchema>;

export const customerRowSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  isCompany: z.boolean(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  since: day,
  /** Paid bills under their name, at the locations the reader may see. */
  visits: z.number().int(),
  /** Before tax, after refunds. */
  spentMinor: minor,
  lastVisitOn: day.nullable(),
  credit: creditSummarySchema.nullable(),
});
export type CustomerRow = z.infer<typeof customerRowSchema>;

export const customersSchema = z.object({
  businessId: uuidSchema,
  today: day,
  tiles: z.object({
    customers: z.number().int(),
    addedThisMonth: z.number().int(),
    recent: z.number().int(),
    owedMinor: minor,
    accountsOwing: z.number().int(),
    offersOk: z.number().int(),
  }),
  /** How many the filter and search leave; `rows` stops at `CUSTOMERS_SHOWN`. */
  found: z.number().int(),
  rows: z.array(customerRowSchema),
});
export type Customers = z.infer<typeof customersSchema>;

const creditBillViewSchema = z.object({
  /** The bill, or (null) the invoice below. */
  orderId: uuidSchema.nullable(),
  orderNumber: z.number().int().nullable(),
  invoice: z.object({ id: uuidSchema, number: z.string() }).nullable(),
  /** A debt moved here from this customer (or colleague). */
  movedFrom: z.string().nullable(),
  day: day,
  locationName: z.string(),
  dueOn: day,
  daysLate: z.number().int(),
  chargedMinor: minor,
  refundedMinor: minor,
  leftMinor: minor,
  /** The manager whose PIN let it through. */
  approvedByName: z.string().nullable(),
});
export type CreditBillView = z.infer<typeof creditBillViewSchema>;

export const CREDIT_PAYMENT_METHODS = ['bank', 'card', 'cash'] as const;
export type CreditPaymentMethod = (typeof CREDIT_PAYMENT_METHODS)[number];
/** How a guest in credit gets their money back. */
export const CREDIT_PAYOUT_METHODS = ['bank', 'cash'] as const;
export type CreditPayoutMethod = (typeof CREDIT_PAYOUT_METHODS)[number];
export const CREDIT_PAYOUT_LABEL: Record<CreditPayoutMethod, string> = {
  bank: 'Bank transfer',
  cash: 'Cash, from the open drawer',
};
/** What the drawer calls that cash. */
export const CREDIT_PAID_BACK_REASON = 'Guest credit paid back';
export const CREDIT_PAYMENT_LABEL: Record<CreditPaymentMethod, string> = {
  bank: 'Bank transfer',
  card: 'Card machine',
  cash: 'Cash, into the open drawer',
};

/** A repayment by staff may also be what the payroll provider took off their pay. */
export const CREDIT_ENTRY_METHODS = [...CREDIT_PAYMENT_METHODS, 'wages'] as const;
export type CreditEntryMethod = (typeof CREDIT_ENTRY_METHODS)[number];

const creditEntryViewSchema = z.object({
  id: uuidSchema,
  kind: z.enum(['payment', 'write_off', 'payout']),
  entryDate: day,
  method: z.enum(CREDIT_ENTRY_METHODS).nullable(),
  amountMinor: minor,
  reference: z.string().nullable(),
  /** Why it was written off. */
  reason: z.string().nullable(),
  /** From wages: the days of that pay run. */
  payRun: z.object({ from: day, to: day }).nullable(),
  locationName: z.string().nullable(),
  byName: z.string(),
  undone: z.object({ byName: z.string(), reason: z.string(), at: z.string() }).nullable(),
});
export type CreditEntryView = z.infer<typeof creditEntryViewSchema>;

export const creditAccountViewSchema = z.object({
  openedOn: day,
  openedByName: z.string(),
  held: z.object({ byName: z.string(), reason: z.string(), at: z.string() }).nullable(),
  /** Bills with something on the account, oldest due first. */
  bills: z.array(creditBillViewSchema),
  entries: z.array(creditEntryViewSchema),
});
export type CreditAccountView = z.infer<typeof creditAccountViewSchema>;
/** Where a payment can be taken. */
export const paymentPlaceSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  today: day,
  drawerOpen: z.boolean(),
});

export const customerDetailSchema = customerRowSchema.extend({
  /** The account their debt is on (1050), under the business's own name for it. */
  owedOn: namedAccountSchema.nullable(),
  businessId: uuidSchema,
  today: day,
  note: z.string().nullable(),
  offersOkOn: day.nullable(),
  billingAddress: z.string().nullable(),
  taxNumber: z.string().nullable(),
  /** Why they pay no sales tax, and who said so. */
  exempt: z
    .object({ reason: z.string(), certificate: z.string(), byName: z.string(), at: z.string() })
    .nullable(),
  addedByName: z.string(),
  bills: z.array(
    z.object({
      orderId: uuidSchema,
      orderNumber: z.number().int(),
      day: day,
      locationName: z.string(),
      discountMinor: minor,
      totalMinor: minor,
      /** Methods it was paid with. */
      paidWith: z.array(z.string()),
      refundedMinor: minor,
    }),
  ),
  favorites: z.array(
    z.object({ name: z.string(), quantity: z.number().int(), bills: z.number().int() }),
  ),
  account: creditAccountViewSchema.nullable(),
  /** Debts moved to or from them, and requests to, newest first. */
  transfers: z.array(creditTransferSchema),
  /** Write-offs asked for that wait for a second person, and whether the reader is the only one who may agree. */
  writeOff: customerWriteOffSchema,
  /** Copies of them that were merged into this one, latest first. */
  mergedFrom: z.array(z.object({ name: z.string(), byName: z.string(), at: z.string() })),
  /** Locations whose Relay has bills or payments the cloud may not have yet: the balance may still change. */
  notInSync: z.array(z.string()),
  /** Where a payment can be taken: the reader's locations. */
  locations: z.array(paymentPlaceSchema),
});
export type CustomerDetail = z.infer<typeof customerDetailSchema>;

// ─── HQ: two copies of one customer ─────────────────────────────────────────

const mergeSideSchema = z.object({
  name: z.string(),
  isCompany: z.boolean(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  note: z.string().nullable(),
  billingAddress: z.string().nullable(),
  taxNumber: z.string().nullable(),
  exempt: z.object({ reason: z.string(), certificate: z.string() }).nullable(),
  since: day,
  offersOkOn: day.nullable(),
  visits: z.number().int(),
  spentMinor: minor,
  lastVisitOn: day.nullable(),
  credit: creditSummarySchema.nullable(),
});
export type MergeSide = z.infer<typeof mergeSideSchema>;
export const customerMergePreviewSchema = z.object({
  keepId: uuidSchema,
  otherId: uuidSchema,
  keep: mergeSideSchema,
  other: mergeSideSchema,
  /** The kept customer afterwards. */
  after: mergeSideSchema,
  /** Of the other copy, what is dropped because the kept one has its own. */
  dropped: z.array(z.object({ label: z.string(), value: z.string() })),
  /** Sent back with the merge, so what is merged is what was shown. */
  version: z.string(),
});
export type CustomerMergePreview = z.infer<typeof customerMergePreviewSchema>;
export const customerMergeQuerySchema = z.object({ otherId: uuidSchema });
export const customerMergeInputSchema = z.object({ otherId: uuidSchema, version: z.string() });

/** The kept customer's details win; what they lack comes from the other copy, and both notes stay when they fit. */
export function mergeDetails(keep: MergeSide, other: MergeSide) {
  const dropped: CustomerMergePreview['dropped'] = [];
  const drop = (label: string, value: string) => void dropped.push({ label, value });
  if (keep.name.trim().toLowerCase() !== other.name.trim().toLowerCase()) drop('Name', other.name);
  if (keep.phone && other.phone && phoneKey(keep.phone) !== phoneKey(other.phone))
    drop('Phone', other.phone);
  if (keep.email && other.email && keep.email !== other.email) drop('E-mail', other.email);
  if (keep.billingAddress && other.billingAddress && keep.billingAddress !== other.billingAddress)
    drop('Billing address', other.billingAddress);
  if (keep.taxNumber && other.taxNumber && keep.taxNumber !== other.taxNumber)
    drop('Tax number', other.taxNumber);
  if (keep.exempt && other.exempt && keep.exempt.certificate !== other.exempt.certificate)
    drop('No sales tax', `${other.exempt.reason}, ${other.exempt.certificate}`);
  let note = keep.note ?? other.note;
  if (keep.note && other.note && keep.note !== other.note) {
    const both = `${keep.note}\n${other.note}`;
    if (both.length <= 500) note = both;
    else drop('Note', other.note);
  }
  return {
    details: {
      name: keep.name,
      isCompany: keep.isCompany,
      phone: keep.phone ?? other.phone,
      email: keep.email ?? other.email,
      note,
      billingAddress: keep.billingAddress ?? other.billingAddress,
      taxNumber: keep.taxNumber ?? other.taxNumber,
      exempt: keep.exempt ?? other.exempt,
      since: keep.since < other.since ? keep.since : other.since,
      // Their yes to offers was for one address: it goes where the address goes.
      offersOkOn: keep.email ? keep.offersOkOn : other.offersOkOn,
    },
    dropped,
  };
}

// ─── HQ: guest credit ────────────────────────────────────────────────────────

const limitSchema = z.number().int().min(0).max(10_000_000);
const dueDaysSchema = z.number().int().min(0).max(365);
export const creditAccountInputSchema = z.object({
  limitMinor: limitSchema,
  dueDays: dueDaysSchema,
});
/** `reason` puts it on hold, null takes it off. A late bill keeps an account on hold whatever this says. */
export const creditHoldInputSchema = z.object({
  reason: z.string().trim().min(1).max(200).nullable(),
});
export const creditPaymentInputSchema = z.object({
  /** Made by the form, so the same payment sent twice is taken once. */
  id: uuidSchema,
  amountMinor: wholeAmount,
  paidOn: day,
  method: z.enum(CREDIT_PAYMENT_METHODS),
  locationId: uuidSchema,
  reference: z
    .string()
    .trim()
    .max(40)
    .refine((s) => digitsOf(s).length < 12, 'Never type a card number here')
    .nullish(),
});
export type CreditPaymentInput = z.infer<typeof creditPaymentInputSchema>;
export const creditPayoutInputSchema = creditPaymentInputSchema.extend({
  method: z.enum(CREDIT_PAYOUT_METHODS),
});
export type CreditPayoutInput = z.infer<typeof creditPayoutInputSchema>;
export const creditSettingsSchema = z.object({
  /** For new accounts. */
  limitMinor: limitSchema,
  dueDays: dueDaysSchema,
  /** An account whose oldest bill is this late goes on hold by itself; null = never. */
  holdDays: z.number().int().min(1).max(365).nullable(),
});
export type CreditSettings = z.infer<typeof creditSettingsSchema>;

export const CREDIT_FILTERS = ['owing', 'late', 'hold', 'over', 'all'] as const;
export type CreditFilter = (typeof CREDIT_FILTERS)[number];
export const CREDIT_FILTER_LABEL: Record<CreditFilter, string> = {
  owing: 'With a balance',
  late: 'Late',
  hold: 'On hold',
  over: 'Over the limit',
  all: 'All accounts',
};
export const creditQuerySchema = z.object({
  q: z.string().trim().max(80).optional(),
  filter: z.enum(CREDIT_FILTERS).default('owing'),
});
export const creditAccountRowSchema = creditSummarySchema.extend({
  customerId: uuidSchema,
  name: z.string(),
  isCompany: z.boolean(),
  openBills: z.number().int(),
  notDueMinor: minor,
  lateMinor: minor,
  veryLateMinor: minor,
  lastPaymentOn: day.nullable(),
});
export type CreditAccountRow = z.infer<typeof creditAccountRowSchema>;
export const guestCreditSchema = z.object({
  businessId: uuidSchema,
  today: day,
  settings: creditSettingsSchema,
  tiles: z.object({
    owedMinor: minor,
    accountsOwing: z.number().int(),
    lateMinor: minor,
    accountsLate: z.number().int(),
    paidThisMonthMinor: minor,
    chargedThisMonthMinor: minor,
    overLimit: z.number().int(),
  }),
  /** The account the debts are on (1050), under the business's own name for it. */
  owedOn: namedAccountSchema.nullable(),
  /** The balance of account 1050, and what is on bills not closed yet (in the books once they are). */
  booksMinor: minor,
  onOpenBillsMinor: minor,
  matchesBooks: z.boolean(),
  rows: z.array(creditAccountRowSchema),
});
export type GuestCredit = z.infer<typeof guestCreditSchema>;

export const creditStatusText = (c: CreditSummary): string =>
  c.hold ? 'On hold' : c.overLimit ? 'Over the limit' : 'Open';

// ─── files ───────────────────────────────────────────────────────────────────

export function customerTables(list: Pick<Customers, 'rows'>): ReportTable[] {
  return [
    {
      title: 'Customers',
      head: [
        'Customer',
        'Company',
        'Phone',
        'E-mail',
        'Since',
        'Visits',
        'Spent before tax',
        'Last visit',
        'Owes',
        'Credit limit',
        'Account',
      ],
      rows: [
        ...list.rows.map((r) =>
          rowOf(
            r.name,
            r.isCompany ? 'Yes' : '',
            r.phone ?? '',
            r.email ?? '',
            dayCell(r.since),
            numberCell(r.visits),
            moneyCell(r.spentMinor),
            r.lastVisitOn ? dayCell(r.lastVisitOn) : '',
            r.credit ? moneyCell(r.credit.owedMinor) : '',
            r.credit ? moneyCell(r.credit.limitMinor) : '',
            r.credit ? creditStatusText(r.credit) : '',
          ),
        ),
        filesTotal(
          'Total',
          '',
          '',
          '',
          '',
          numberCell(list.rows.reduce((n, r) => n + r.visits, 0)),
          moneyCell(list.rows.reduce((n, r) => n + r.spentMinor, 0)),
          '',
          moneyCell(list.rows.reduce((n, r) => n + (r.credit?.owedMinor ?? 0), 0)),
          '',
          '',
        ),
      ],
    },
  ];
}

export function guestCreditTables(list: Pick<GuestCredit, 'rows'>): ReportTable[] {
  const sum = (of: (r: CreditAccountRow) => number) =>
    moneyCell(list.rows.reduce((n, r) => n + of(r), 0));
  return [
    {
      title: 'Guest credit',
      head: [
        'Account',
        'Open bills',
        'Not due yet',
        '1-30 days late',
        'Over 30 days late',
        'Owes',
        'Limit',
        'Pays within (days)',
        'Last payment',
        'Status',
      ],
      rows: [
        ...list.rows.map((r) =>
          rowOf(
            r.name,
            numberCell(r.openBills),
            moneyCell(r.notDueMinor),
            moneyCell(r.lateMinor),
            moneyCell(r.veryLateMinor),
            moneyCell(r.owedMinor),
            moneyCell(r.limitMinor),
            numberCell(r.dueDays),
            r.lastPaymentOn ? dayCell(r.lastPaymentOn) : '',
            creditStatusText(r),
          ),
        ),
        filesTotal(
          'Total',
          numberCell(list.rows.reduce((n, r) => n + r.openBills, 0)),
          sum((r) => r.notDueMinor),
          sum((r) => r.lateMinor),
          sum((r) => r.veryLateMinor),
          sum((r) => r.owedMinor),
          '',
          '',
          '',
          '',
        ),
      ],
    },
  ];
}
