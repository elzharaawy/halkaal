import { PAYMENT_CHECK_LABEL, type PaymentCheckState } from '@tably/domain';
import { StatusPill } from '@tably/ui';

const TONE = { to_check: 'warning', confirmed: 'success', problem: 'danger' } as const;

/** Whether somebody checked a payment a waiter took; nothing where nobody has to. */
export function CheckPill({ check }: { check: PaymentCheckState | null | undefined }) {
  return check ? (
    <StatusPill tone={TONE[check.status]}>{PAYMENT_CHECK_LABEL[check.status]}</StatusPill>
  ) : null;
}

/** Who said what about it, in words. */
export const checkNotes = (check: PaymentCheckState | null | undefined): string[] =>
  (check?.checks ?? []).map((c) =>
    c.outcome === 'confirmed'
      ? `Confirmed by ${c.byName}${c.note ? `: ${c.note}` : ''}`
      : `Problem reported by ${c.byName}: ${c.note ?? ''}`,
  );
