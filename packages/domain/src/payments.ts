import { z } from 'zod';
import { allocate, money, multiply } from './money';
import { deliverySchema } from './delivery';
import type { OrderLine } from './order-schemas';
import { paymentCheckStateSchema } from './payment-checks';
import { uuidSchema } from './schemas';
import { receiptSecondSchema } from './second-currency';

/**
 * Payments. Cash keeps what was handed over and the change; card payments are taken on a separate
 * card machine and recorded with, at most, its approval code. Card numbers are never stored.
 * `account` is guest credit: the bill closes, and the customer owes it.
 */
export const PAYMENT_METHODS = ['cash', 'card', 'account'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
/** Methods a report lists: guest credit only where some was used. */
export const methodsShown = (used: (m: PaymentMethod) => boolean): PaymentMethod[] =>
  PAYMENT_METHODS.filter((m) => m !== 'account' || used(m));

const amountSchema = z.number().int().min(1).max(10_000_000);

export const PAYMENT_KINDS = ['payment', 'refund'] as const;

export const paymentSchema = z.object({
  id: uuidSchema,
  /** A refund is its own reversing record (money given back), never an edit of a payment. */
  kind: z.enum(PAYMENT_KINDS),
  method: z.enum(PAYMENT_METHODS),
  amountMinor: z.number().int(),
  /** Tip on top of the amount (tips payable, not sales). */
  tipMinor: z.number().int(),
  tenderedMinor: z.number().int().nullable(),
  changeMinor: z.number().int(),
  reference: z.string().nullable(),
  label: z.string().nullable(),
  takenByName: z.string(),
  reason: z.string().nullable(),
  approvedByName: z.string().nullable(),
  /** Guest credit: whose account. */
  customerId: uuidSchema.nullish(),
  customerName: z.string().nullish(),
  /** Set on a payment a waiter took where the location checks them. */
  check: paymentCheckStateSchema.nullish(),
  createdAt: z.string(),
});
export type Payment = z.infer<typeof paymentSchema>;

/** What a closed bill says under its total: money put on an account is settled for the till, not paid. */
export function settledLine(r: { payments: readonly Payment[]; paidMinor: number }): {
  label: string;
  amountMinor: number;
} {
  const later = r.payments
    .filter((p) => p.kind === 'payment' && p.method === 'account')
    .reduce((n, p) => n + p.amountMinor, 0);
  return later > 0
    ? { label: 'To pay later', amountMinor: later }
    : { label: 'Paid in full', amountMinor: r.paidMinor };
}

/** What a bill printed before it is paid says at the top; null: it is an ordinary receipt. */
export const unpaidMark = (r: {
  closedAt: string | null;
  paidMinor: number;
  balanceMinor: number;
}): 'NOT PAID' | 'NOT PAID IN FULL' | null =>
  r.closedAt !== null || r.balanceMinor <= 0
    ? null
    : r.paidMinor > 0
      ? 'NOT PAID IN FULL'
      : 'NOT PAID';

// ─── voids, refunds and manager approval ──────────────────────────────────────

/** A manager's PIN, typed on the terminal, approving something the signed-in person may not do. */
export const approvalSchema = z.object({
  membershipId: uuidSchema,
  pin: z.string().regex(/^\d{4,6}$/),
});
export type Approval = z.infer<typeof approvalSchema>;

/** Reasons offered for voids and refunds (design: manager override); "Other" lets staff type one. */
export const VOID_REASONS = [
  'Customer changed mind',
  'Kitchen error',
  'Spilled or dropped',
  'Wrong item rung in',
] as const;
/** Reasons offered for giving something free. */
export const COMP_REASONS = [
  'Service problem',
  'Long wait',
  'Regular guest',
  'Birthday or celebration',
  'Staff meal',
] as const;
export const REFUND_REASONS = [
  'Customer complaint',
  'Wrong item served',
  'Overcharged',
  'Charged twice',
] as const;

export const reasonSchema = z.string().trim().min(1).max(200);

export const voidLineSchema = z
  .object({
    version: z.number().int().optional(),
    reason: reasonSchema.optional(),
    approval: approvalSchema.optional(),
    /** The kitchen's open request for this item: its reason and its word, instead of a manager's PIN. */
    askId: uuidSchema.optional(),
  })
  .refine((b) => b.reason || b.askId, { path: ['reason'], message: 'Give a reason for the void' });

export const refundSchema = z.object({
  method: z.enum(PAYMENT_METHODS),
  /** Card refunds: the card machine's approval code, never a card number. */
  reference: z
    .string()
    .trim()
    .max(12)
    .regex(/^[A-Za-z0-9]*$/, 'Use the approval code from the card machine')
    .nullish(),
  reason: reasonSchema,
  /** Lines and quantities to refund; leave out to refund everything not yet refunded. */
  lines: z
    .array(z.object({ lineId: uuidSchema, quantity: z.number().int().min(1).max(999) }))
    .min(1)
    .max(200)
    .optional(),
  /** To guest credit, on a bill split over several accounts: whose comes first. */
  customerId: uuidSchema.optional(),
  /** Full refunds only: give the tips back too. */
  includeTips: z.boolean().default(false),
  approval: approvalSchema.optional(),
});
export type RefundRequest = z.infer<typeof refundSchema>;

export const takePaymentSchema = z.discriminatedUnion('method', [
  z.object({
    method: z.literal('cash'),
    version: z.number().int().optional(),
    /** What goes towards the bill. */
    amountMinor: amountSchema,
    /** Cash handed over: at least the amount plus any tip; the difference is change. */
    tenderedMinor: amountSchema,
    label: z.string().trim().min(1).max(40).nullish(),
    /** Tip on top of the amount. */
    tipMinor: z.number().int().min(0).max(10_000_000).default(0),
  }),
  z.object({
    method: z.literal('card'),
    version: z.number().int().optional(),
    amountMinor: amountSchema,
    /** Approval code from the card machine. Letters and digits only: never a card number. */
    reference: z
      .string()
      .trim()
      .max(12)
      .regex(/^[A-Za-z0-9]*$/, 'Use the approval code from the card machine')
      .nullish(),
    label: z.string().trim().min(1).max(40).nullish(),
    /** Tip on top of the amount. */
    tipMinor: z.number().int().min(0).max(10_000_000).default(0),
  }),
  z.object({
    /** Guest credit: put on a customer's account, to pay later. */
    method: z.literal('account'),
    version: z.number().int().optional(),
    amountMinor: amountSchema,
    customerId: uuidSchema,
    label: z.string().trim().min(1).max(40).nullish(),
    /** No tips on guest credit: staff would be owed money nobody has paid. */
    tipMinor: z.literal(0).default(0),
    /** A manager's PIN: the account is on hold, goes over its limit, or its balance may be old. */
    approval: approvalSchema.optional(),
  }),
]);
export type TakePayment = z.infer<typeof takePaymentSchema>;

export const receiptSchema = z.object({
  businessName: z.string(),
  legalName: z.string().nullable(),
  taxNumber: z.string().nullable(),
  locationName: z.string(),
  address: z.array(z.string()),
  orderNumber: z.number().int(),
  tableName: z.string().nullable(),
  orderType: z.string(),
  /** Where a delivery goes: on paper too. Gone with the guest's details. */
  delivery: deliverySchema.nullish(),
  serverName: z.string().nullable(),
  openedAt: z.string(),
  closedAt: z.string().nullable(),
  timezone: z.string(),
  lines: z.array(
    z.object({
      name: z.string(),
      quantity: z.number().int(),
      modifiers: z.array(z.string()),
      /** Before discounts and tax. */
      netMinor: z.number().int(),
      /** How many of them were free. */
      complimentary: z.number().int(),
    }),
  ),
  /** What came off before tax, by name. The lines and the subtotal are before it. Missing in older jobs. */
  discounts: z.array(z.object({ label: z.string(), amountMinor: z.number().int() })).optional(),
  subtotalMinor: z.number().int(),
  /** Tax per rate, e.g. one line "Tax 8.875%". */
  taxes: z.array(z.object({ ratePpm: z.number().int(), taxMinor: z.number().int() })),
  totalMinor: z.number().int(),
  /** The total in the second currency, to read only; left out by an older Relay. */
  second: receiptSecondSchema.nullish(),
  payments: z.array(paymentSchema),
  paidMinor: z.number().int(),
  /** Tips given with the payments, shown under the total; not part of the bill. */
  tipsMinor: z.number().int(),
  refundedMinor: z.number().int(),
  refundedTipsMinor: z.number().int(),
  balanceMinor: z.number().int(),
  /** Settings > Receipts: the closing lines, and the logo (`GET /photos/:id?size=full`). */
  footer: z.string(),
  logoPhotoId: uuidSchema.nullable(),
  /** A paid receipt that was printed before: it says COPY. Left out by an older Relay. */
  copy: z.boolean().optional(),
});
export type Receipt = z.infer<typeof receiptSchema>;

// ─── split bills ──────────────────────────────────────────────────────────────

export interface BillPartItem {
  lineId: string;
  name: string;
  quantity: number;
  /** Shared lines are divided: this part pays 1 of `sharedBy`. */
  sharedBy: number;
  netMinor: number;
  taxMinor: number;
}

export interface BillPart {
  key: string;
  label: string;
  items: BillPartItem[];
  netMinor: number;
  taxMinor: number;
  totalMinor: number;
}

type SplitLine = Pick<OrderLine, 'id' | 'name' | 'quantity' | 'netMinor' | 'taxMinor' | 'status'>;

/**
 * Divide a bill into parts. `assign` gives a line's part key; a line with no part (or a key that is
 * not a part) is shared evenly by every part. Net and tax are divided separately with `allocate`,
 * so every part's net + tax is its total and the parts add up to the bill to the cent.
 */
export function splitBill<L extends SplitLine>(
  lines: readonly L[],
  parts: readonly { key: string; label: string }[],
  assign: (line: L) => string | null,
): BillPart[] {
  if (parts.length === 0) return [];
  const out: BillPart[] = parts.map((p) => ({
    key: p.key,
    label: p.label,
    items: [],
    netMinor: 0,
    taxMinor: 0,
    totalMinor: 0,
  }));
  const index = new Map(out.map((p, i) => [p.key, i]));
  for (const line of lines) {
    if (line.status === 'void') continue;
    const target = index.get(assign(line) ?? '');
    if (target !== undefined) {
      out[target]!.items.push({
        lineId: line.id,
        name: line.name,
        quantity: line.quantity,
        sharedBy: 1,
        netMinor: line.netMinor,
        taxMinor: line.taxMinor,
      });
      continue;
    }
    const ratios = out.map(() => 1);
    const nets = allocate(money(line.netMinor), ratios);
    const taxes = allocate(money(line.taxMinor), ratios);
    out.forEach((p, i) =>
      p.items.push({
        lineId: line.id,
        name: line.name,
        quantity: line.quantity,
        sharedBy: out.length,
        netMinor: nets[i]!.amountMinor,
        taxMinor: taxes[i]!.amountMinor,
      }),
    );
  }
  for (const p of out) {
    p.netMinor = p.items.reduce((s, i) => s + i.netMinor, 0);
    p.taxMinor = p.items.reduce((s, i) => s + i.taxMinor, 0);
    p.totalMinor = p.netMinor + p.taxMinor;
  }
  return out;
}

/** Seats 1..n where n covers the guests and every seat used on a line. */
export function seatsOf(lines: readonly Pick<OrderLine, 'seat' | 'status'>[], covers: number) {
  const used = lines.filter((l) => l.status !== 'void').map((l) => l.seat ?? 0);
  return Math.max(1, covers, ...used);
}

/** Split by seat: each line goes to its seat; lines without a seat are shared by all seats. */
export function splitBySeat(
  lines: readonly (SplitLine & Pick<OrderLine, 'seat'>)[],
  covers: number,
): BillPart[] {
  const n = seatsOf(lines, covers);
  const parts = Array.from({ length: n }, (_, i) => ({
    key: `seat:${i + 1}`,
    label: `Seat ${i + 1}`,
  }));
  return splitBill(lines, parts, (l) => (l.seat ? `seat:${l.seat}` : null));
}

/** Split evenly: `ways` parts of the amount ("1 of 3", ...), adding up to it exactly. */
export function splitEvenly(amountMinor: number, ways: number) {
  const n = Math.max(1, Math.floor(ways));
  return allocate(
    money(amountMinor),
    Array.from({ length: n }, () => 1),
  ).map((m, i) => ({
    key: `even:${i + 1}/${n}`,
    label: `${i + 1} of ${n}`,
    totalMinor: m.amountMinor,
  }));
}

/** Change for cash: what was handed over minus what goes towards the bill (never negative). */
export const changeDue = (tenderedMinor: number, amountMinor: number) =>
  Math.max(0, tenderedMinor - amountMinor);

/**
 * Quick cash buttons: the next round notes above the amount due ("$40", "$50"), at most `count`,
 * each different from the exact amount.
 */
export function quickTenders(dueMinor: number, count = 2): number[] {
  const out: number[] = [];
  for (const step of [1000, 2000, 5000, 10_000]) {
    const next = Math.ceil(dueMinor / step) * step;
    if (next > dueMinor && !out.includes(next)) out.push(next);
  }
  return out.sort((a, b) => a - b).slice(0, count);
}

// ─── tips ─────────────────────────────────────────────────────────────────────

/** Tip buttons on the payment screen (design: No tip, 15%, 18%, 20%, Custom). */
export const TIP_PRESETS = [15, 18, 20] as const;

/** A percentage tip on the amount being paid, to the cent (half-even). */
export const tipForPercent = (amountMinor: number, percent: number): number =>
  multiply(money(amountMinor), percent / 100).amountMinor;
