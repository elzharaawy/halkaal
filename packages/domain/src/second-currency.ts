import { z } from 'zod';
import { uuidSchema } from './schemas';

/*
 * The second currency on printed bills (docs/phase-9-plan.md §8): one line under the total, for the guest to read. Money
 * itself stays in dollars: nothing here is ever paid, reported or posted.
 */

/** The first Relay that prints the line. */
export const SECOND_CURRENCY_RELAY_VERSION = '0.1.11';

export const SECOND_CURRENCY = 'SOS';
export const SECOND_CURRENCY_NAME = 'Somali shilling (SOS)';
/** What people pay with: the amount is rounded to a multiple of one of these, in whole shillings. */
export const RATE_STEPS = [1, 10, 50, 100, 500, 1000, 5000] as const;
export const DEFAULT_RATE_STEP = 100;
/** One million shillings for a dollar. */
export const MAX_RATE_MILLI = 1_000_000_000;
/** A rate is typed each day. */
export const OLD_RATE_MS = 24 * 60 * 60_000;

/** The rate a bill is printed with. */
export const printRateSchema = z.object({
  currency: z.literal(SECOND_CURRENCY),
  /** For one dollar, in thousandths: 571.5 is 571_500. */
  rateMilli: z.number().int().positive().max(MAX_RATE_MILLI),
  step: z.literal([...RATE_STEPS]),
});
export type PrintRate = z.infer<typeof printRateSchema>;

/** Rate × total, rounded half to even to whole steps. Exact at any size. */
export function secondAmount(totalMinor: number, rate: PrintRate): number {
  const step = BigInt(rate.step);
  const top = BigInt(totalMinor) * BigInt(rate.rateMilli);
  // Cents × thousandths, over 100 cents × 1000 thousandths × the step.
  const unit = 100_000n * step;
  const whole = top / unit;
  const twice = (top % unit) * 2n;
  const up = twice > unit || (twice === unit && whole % 2n === 1n);
  return Number((whole + (up ? 1n : 0n)) * step);
}

/** On a receipt; null (or left out, in an older job): no second line. */
export const receiptSecondSchema = z.object({
  currency: z.literal(SECOND_CURRENCY),
  amount: z.number().int(),
  rateMilli: z.number().int(),
  /** The rate of the first print; false: today's, on the screen only. */
  kept: z.boolean(),
});
export type ReceiptSecond = z.infer<typeof receiptSecondSchema>;

export const secondOf = (
  totalMinor: number,
  rate: PrintRate | null | undefined,
  kept: boolean,
): ReceiptSecond | null =>
  rate && totalMinor > 0
    ? {
        currency: rate.currency,
        amount: secondAmount(totalMinor, rate),
        rateMilli: rate.rateMilli,
        kept,
      }
    : null;

/** "571.5". */
export const rateText = (rateMilli: number): string =>
  (rateMilli / 1000).toLocaleString('en-US', { maximumFractionDigits: 3 });

/** "about SOS 58,500 (rate 571.5)": plain letters, as receipt printers have no more. */
export const secondLine = (s: Pick<ReceiptSecond, 'currency' | 'amount' | 'rateMilli'>): string =>
  `about ${s.currency} ${s.amount.toLocaleString('en-US')} (rate ${rateText(s.rateMilli)})`;

/** A typed rate ("571.5", "10,250") in thousandths; null when it is not one. */
export function readRate(text: string): number | null {
  const m = /^(\d{1,3}(?:,\d{3})+|\d{1,7})(?:\.(\d{1,3}))?$/.exec(text.trim());
  if (!m) return null;
  const milli = Number(m[1]!.replaceAll(',', '')) * 1000 + Number((m[2] ?? '').padEnd(3, '0'));
  return milli >= 1 && milli <= MAX_RATE_MILLI ? milli : null;
}

/** 20% or more away from the last one: probably a slip of the finger. */
export const isRateJump = (last: number | null, next: number): boolean =>
  last !== null && Math.abs(next - last) * 5 >= last;

export const isOldRate = (setAt: string | Date | null, now: number): boolean =>
  setAt !== null && now - new Date(setAt).getTime() > OLD_RATE_MS;

/** What a Relay sends up at a bill's first print. */
export const keptRateSchema = printRateSchema.extend({ id: uuidSchema, orderId: uuidSchema });
export type KeptRate = z.infer<typeof keptRateSchema>;

// ─── Settings > Second currency ──────────────────────────────────────────────

export const secondCurrencyRateInputSchema = z.object({
  rateMilli: printRateSchema.shape.rateMilli,
  /** The person saw how far it is from the last one. */
  confirmJump: z.boolean().default(false),
});
export const secondCurrencyInputSchema = z.object({
  enabled: z.boolean(),
  step: printRateSchema.shape.step,
});

export const RATE_CHANGES = ['rate', 'same_rate', 'on', 'off', 'rounding'] as const;
export type RateChange = (typeof RATE_CHANGES)[number];
export const RATE_CHANGE_LABEL: Record<RateChange, string> = {
  rate: 'New rate',
  same_rate: 'Same rate again',
  on: 'Turned on',
  off: 'Turned off',
  rounding: 'New rounding',
};

export const secondCurrencySchema = z.object({
  businessId: uuidSchema,
  enabled: z.boolean(),
  rateMilli: z.number().int().nullable(),
  step: printRateSchema.shape.step,
  rateSetAt: z.string().nullable(),
  rateSetBy: z.string().nullable(),
  /** On, and typed more than a day ago. */
  old: z.boolean(),
  /** The latest 100, newest first. */
  history: z.array(
    z.object({
      at: z.string(),
      byName: z.string(),
      what: z.array(z.enum(RATE_CHANGES)),
      rateMilli: z.number().int().nullable(),
      step: z.number().int(),
    }),
  ),
  /** Venues whose Relay prints bills without the line until it is updated. */
  oldRelay: z.array(z.string()),
});
export type SecondCurrency = z.infer<typeof secondCurrencySchema>;
