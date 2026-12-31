import { z } from 'zod';

export const PAYMENT_CHECK_OUTCOMES = ['confirmed', 'problem'] as const;
export type PaymentCheckOutcome = (typeof PAYMENT_CHECK_OUTCOMES)[number];

/** Somebody looked at a payment a waiter took. It changes neither the payment nor the bill nor the books. */
export const paymentCheckSchema = z.object({
  outcome: z.enum(PAYMENT_CHECK_OUTCOMES),
  /** What is wrong; may be empty on a confirmation. */
  note: z.string().nullable(),
  byName: z.string(),
  at: z.string(),
});
export type PaymentCheck = z.infer<typeof paymentCheckSchema>;

/** On a payment that is checked, or waits for it. Null or missing: nothing to check. */
export const paymentCheckStateSchema = z.object({
  status: z.enum(['to_check', ...PAYMENT_CHECK_OUTCOMES]),
  /** Oldest first: a problem may be confirmed later. */
  checks: z.array(paymentCheckSchema),
});
export type PaymentCheckState = z.infer<typeof paymentCheckStateSchema>;

export function paymentCheckState(
  toCheck: boolean,
  checks: readonly PaymentCheck[],
): PaymentCheckState | null {
  if (!toCheck) return null;
  const sorted = [...checks].sort((a, b) => a.at.localeCompare(b.at));
  return {
    status: sorted.some((c) => c.outcome === 'confirmed')
      ? 'confirmed'
      : sorted.length
        ? 'problem'
        : 'to_check',
    checks: sorted,
  };
}

export const PAYMENT_CHECK_LABEL: Record<PaymentCheckState['status'], string> = {
  to_check: 'To check',
  confirmed: 'Checked',
  problem: 'Problem',
};
