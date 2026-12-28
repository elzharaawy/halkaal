import { z } from 'zod';
import { allocate, money } from './money';
import { uuidSchema } from './schemas';

/**
 * Bank and clearing (phase 5 slice 7): card payouts, cash deposits, matching the bank statement, sales tax and tips.
 * Everything here needs `finance:view` to read and `finance:manage` to record, business-wide.
 */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Expected YYYY-MM');
const cents = z.number().int();
const positive = z.number().int().positive().max(100_000_000_00);
const reference = z.string().trim().max(60).nullish();

/** A record posted by mistake is undone (its entry reversed), never deleted. */
export const undoInputSchema = z.object({ reason: z.string().trim().min(1).max(200) });

const recorded = {
  id: uuidSchema,
  /** The day it posted on. */
  entryDate: day,
  reference: z.string().nullable(),
  byName: z.string(),
  undone: z.object({ byName: z.string(), reason: z.string(), at: z.string() }).nullable(),
};

// ─── Card payouts and cash deposits ──────────────────────────────────────────

export const cardSettlementInputSchema = z
  .object({
    locationId: uuidSchema,
    /** The day the money reached the bank. */
    paidOn: day,
    /** Card sales it covers. */
    from: day,
    to: day,
    grossMinor: positive,
    feesMinor: z.number().int().min(0),
    reference,
  })
  .refine((s) => s.from <= s.to, {
    message: 'The first day must not be after the last',
    path: ['from'],
  })
  .refine((s) => s.feesMinor <= s.grossMinor, {
    message: 'Fees cannot be more than the card sales paid out',
    path: ['feesMinor'],
  });
export type CardSettlementInput = z.infer<typeof cardSettlementInputSchema>;

export const bankDepositInputSchema = z.object({
  locationId: uuidSchema,
  paidOn: day,
  amountMinor: positive,
  /** The closed drawers this cash came from (each is deposited once). */
  shiftIds: z.array(uuidSchema).max(200).default([]),
  /** The deposit slip's number. */
  reference,
});
export type BankDepositInput = z.infer<typeof bankDepositInputSchema>;

export const cardSettlementSchema = z.object({
  ...recorded,
  locationId: uuidSchema,
  locationName: z.string(),
  from: day,
  to: day,
  grossMinor: cents,
  feesMinor: cents,
  netMinor: cents,
});
export type CardSettlement = z.infer<typeof cardSettlementSchema>;

export const bankDepositSchema = z.object({
  ...recorded,
  locationId: uuidSchema,
  locationName: z.string(),
  amountMinor: cents,
  shifts: z.number().int(),
});
export type BankDeposit = z.infer<typeof bankDepositSchema>;

export const bankOverviewSchema = z.object({
  businessId: uuidSchema,
  locations: z.array(
    z.object({
      id: uuidSchema,
      name: z.string(),
      today: day,
      /** 1010 Card clearing at this location. */
      cardMinor: cents,
      /** Days whose card sales are not paid out yet, oldest first; adds up to `cardMinor` when that is positive. */
      cardDays: z.array(z.object({ day, amountMinor: cents })),
      /** 1020 Cash in transit at this location. */
      cashMinor: cents,
      /** Closed drawers not deposited yet: counted cash less the float. */
      drawers: z.array(
        z.object({ id: uuidSchema, name: z.string(), closedAt: z.string(), takingsMinor: cents }),
      ),
    }),
  ),
  /** This month: fees booked to 6400, and the card sales those payouts covered. */
  feesMinor: cents,
  feesOnMinor: cents,
  settlements: z.array(cardSettlementSchema),
  deposits: z.array(bankDepositSchema),
});
export type BankOverview = z.infer<typeof bankOverviewSchema>;

// ─── Matching the bank statement ─────────────────────────────────────────────

export const bankMatchInputSchema = z.object({
  statementDate: day,
  /** The closing balance the bank prints; negative when overdrawn. */
  balanceMinor: cents,
  /** Lines of 1100 on this statement. */
  lineIds: z.array(uuidSchema).max(5_000),
});
export type BankMatchInput = z.infer<typeof bankMatchInputSchema>;

export const bankMatchSchema = z.object({
  businessId: uuidSchema,
  today: day,
  /** What earlier matched statements add up to: the opening balance of the next one. */
  matchedMinor: cents,
  /** 1100 in the books, matched or not. */
  bookMinor: cents,
  /** Lines of 1100 not on a matched statement, oldest first. */
  lines: z.array(
    z.object({
      id: uuidSchema,
      entryId: uuidSchema,
      ref: z.string(),
      entryDate: day,
      sourceType: z.string().nullable(),
      description: z.string(),
      /** Money in is positive, money out negative. */
      amountMinor: cents,
    }),
  ),
  omitted: z.number().int(),
  /** Newest first; only the newest can be undone. */
  statements: z.array(
    z.object({
      id: uuidSchema,
      statementDate: day,
      balanceMinor: cents,
      lines: z.number().int(),
      byName: z.string(),
      at: z.string(),
    }),
  ),
});
export type BankMatch = z.infer<typeof bankMatchSchema>;

// ─── Sales tax ───────────────────────────────────────────────────────────────

export const salesTaxQuerySchema = z.object({ month });

export const salesTaxRowSchema = z.object({
  ratePpm: z.number().int(),
  /** The tax category's name today ("Sales tax"). */
  name: z.string(),
  locationId: uuidSchema,
  locationName: z.string(),
  taxableMinor: cents,
  collectedMinor: cents,
  refundedMinor: cents,
  netTaxMinor: cents,
});
export type SalesTaxRow = z.infer<typeof salesTaxRowSchema>;

export const taxPaymentSchema = z.object({ ...recorded, month, amountMinor: cents });
export type TaxPayment = z.infer<typeof taxPaymentSchema>;

export const salesTaxReportSchema = z.object({
  businessId: uuidSchema,
  month,
  today: day,
  rows: z.array(salesTaxRowSchema),
  taxableMinor: cents,
  collectedMinor: cents,
  refundedMinor: cents,
  netTaxMinor: cents,
  refunds: z.number().int(),
  /** Credit notes of the month, when there are any. */
  creditNotes: z.number().int().optional(),
  /** Sold without tax to customers who are exempt, less credit notes: in no figure above. */
  exempt: z
    .array(z.object({ locationId: uuidSchema, locationName: z.string(), netMinor: cents }))
    .optional(),
  paidMinor: cents,
  dueMinor: cents,
  /** The net tax equals what sales, refunds, invoices and credit notes posted to 2100 in the month. */
  matchesLedger: z.boolean(),
  payments: z.array(taxPaymentSchema),
});
export type SalesTaxReport = z.infer<typeof salesTaxReportSchema>;

export const taxPaymentInputSchema = z.object({
  month,
  paidOn: day,
  amountMinor: positive,
  reference,
});
export type TaxPaymentInput = z.infer<typeof taxPaymentInputSchema>;

// ─── Tips ────────────────────────────────────────────────────────────────────

export const TIP_PAYOUT_METHODS = ['cash', 'bank'] as const;
export type TipPayoutMethod = (typeof TIP_PAYOUT_METHODS)[number];

export const tipPayoutInputSchema = z.object({
  membershipId: uuidSchema,
  amountMinor: positive,
  /** `cash` = from the open drawer (a paid-out on its count), `bank` = a transfer. */
  method: z.enum(TIP_PAYOUT_METHODS).default('cash'),
});
export type TipPayoutInput = z.infer<typeof tipPayoutInputSchema>;

export const tipPayoutSchema = z.object({
  ...recorded,
  membershipId: uuidSchema,
  staffName: z.string(),
  /** `payroll`: card tips paid through a pay run (phase 6 slice 7), part of its entry; it cannot be undone here. */
  method: z.enum([...TIP_PAYOUT_METHODS, 'payroll']),
  amountMinor: cents,
});
export type TipPayout = z.infer<typeof tipPayoutSchema>;

export const tipsReportSchema = z.object({
  businessId: uuidSchema,
  locationId: uuidSchema,
  locationName: z.string(),
  weekFrom: day,
  today: day,
  /** 2200 Tips payable at this location. */
  heldMinor: cents,
  weekCardMinor: cents,
  weekCashMinor: cents,
  weekPaidMinor: cents,
  /** Can the drawer pay now, and if not, why (the bank always can). */
  drawer: z.enum(['open', 'closed', 'counted', 'relay']),
  staff: z.array(
    z.object({
      membershipId: uuidSchema,
      name: z.string(),
      weekEarnedMinor: cents,
      weekPaidMinor: cents,
      /** Everything earned less everything paid out; negative when a tip was refunded after it was paid out. */
      owedMinor: cents,
      lastPaidOn: day.nullable(),
    }),
  ),
  payouts: z.array(tipPayoutSchema),
});
export type TipsReport = z.infer<typeof tipsReportSchema>;

export interface TipRecord {
  readonly orderId: string;
  readonly kind: 'payment' | 'refund';
  readonly method: string;
  readonly tipMinor: number;
  readonly membershipId: string;
  readonly day: string;
}
export interface EarnedTip {
  readonly membershipId: string;
  readonly method: string;
  readonly day: string;
  /** Negative for a tip given back. */
  readonly amountMinor: number;
}

/**
 * Whose tips they are: a tip belongs to the person who took the payment. A refunded tip comes off the people who took
 * that order's tips (in proportion), not off whoever gave the refund.
 */
export function earnedTips(records: readonly TipRecord[]): EarnedTip[] {
  const out: EarnedTip[] = [];
  const byOrder = new Map<string, TipRecord[]>();
  for (const r of records)
    if (r.tipMinor > 0) byOrder.set(r.orderId, [...(byOrder.get(r.orderId) ?? []), r]);
  for (const list of byOrder.values()) {
    const given = list.filter((r) => r.kind === 'payment');
    for (const r of given)
      out.push({
        membershipId: r.membershipId,
        method: r.method,
        day: r.day,
        amountMinor: r.tipMinor,
      });
    for (const r of list.filter((x) => x.kind === 'refund')) {
      const shares = given.length
        ? allocate(
            money(r.tipMinor),
            given.map((g) => g.tipMinor),
          ).map((m, i) => ({ to: given[i]!.membershipId, minor: m.amountMinor }))
        : [{ to: r.membershipId, minor: r.tipMinor }];
      for (const s of shares)
        if (s.minor > 0)
          out.push({ membershipId: s.to, method: r.method, day: r.day, amountMinor: -s.minor });
    }
  }
  return out;
}

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** "November 2026" of "2026-11". */
export const monthLabel = (m: string): string =>
  `${MONTH_NAMES[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

/** First and last day of "2026-11". */
export function monthDays(m: string): { from: string; to: string } {
  const last = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate();
  return { from: `${m}-01`, to: `${m}-${String(last).padStart(2, '0')}` };
}

/** The month `n` months later (negative: earlier). */
export function addMonths(m: string, n: number): string {
  const d = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}

/** Monday of the day's week. */
export function weekStart(d: string): string {
  const t = Date.parse(`${d}T00:00:00Z`);
  const back = (new Date(t).getUTCDay() + 6) % 7;
  return new Date(t - back * 86_400_000).toISOString().slice(0, 10);
}
