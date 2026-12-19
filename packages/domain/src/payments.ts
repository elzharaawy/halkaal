import { z } from 'zod';
import { allocate, money, multiply } from './money';
import type { OrderLine } from './order-schemas';
import { uuidSchema } from './schemas';

/**
 * Payments. Cash keeps what was handed over and the change; card payments are taken on a separate
 * card machine and recorded with, at most, its approval code. Card numbers are never stored.
 */
export const PAYMENT_METHODS = ['cash', 'card'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

const amountSchema = z.number().int().min(1).max(10_000_000);

export const paymentSchema = z.object({
  id: uuidSchema,
  method: z.enum(PAYMENT_METHODS),
  amountMinor: z.number().int(),
  /** Tip on top of the amount (tips payable, not sales). */
  tipMinor: z.number().int(),
  tenderedMinor: z.number().int().nullable(),
  changeMinor: z.number().int(),
  reference: z.string().nullable(),
  label: z.string().nullable(),
  takenByName: z.string(),
  createdAt: z.string(),
});
export type Payment = z.infer<typeof paymentSchema>;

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
  serverName: z.string().nullable(),
  openedAt: z.string(),
  closedAt: z.string().nullable(),
  timezone: z.string(),
  lines: z.array(
    z.object({
      name: z.string(),
      quantity: z.number().int(),
      modifiers: z.array(z.string()),
      netMinor: z.number().int(),
    }),
  ),
  subtotalMinor: z.number().int(),
  /** Tax per rate, e.g. one line "Tax 8.875%". */
  taxes: z.array(z.object({ ratePpm: z.number().int(), taxMinor: z.number().int() })),
  totalMinor: z.number().int(),
  payments: z.array(paymentSchema),
  paidMinor: z.number().int(),
  /** Tips given with the payments, shown under the total; not part of the bill. */
  tipsMinor: z.number().int(),
  balanceMinor: z.number().int(),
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
