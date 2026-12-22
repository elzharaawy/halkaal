import type { SubscriptionView } from '@tably/domain';
import { Button } from '@tably/ui';
import { AlertTriangle, Lock } from 'lucide-react';
import { Link } from 'react-router';

const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/**
 * Every HQ page's billing banner (phase 7 §14.6, design `billing-read-only`): a warning during the 14 days of grace,
 * then the read-only notice. Paying the bill and exporting data stay open; the venue keeps working throughout.
 */
export function BillingBanner({
  subscription: s,
  canPay,
  canExport,
}: {
  subscription: Pick<
    SubscriptionView,
    | 'access'
    | 'status'
    | 'pastDueSince'
    | 'graceEndsAt'
    | 'trialEndsAt'
    | 'processor'
    | 'manual'
    | 'currentPeriodEnd'
  >;
  canPay: boolean;
  canExport: boolean;
}) {
  if (s.access === 'full') return null;
  const pay = canPay ? (
    <Button asChild>
      {/* Without a payment processor the plan page says how to contact Tably to pay (plan §0). */}
      <Link to="/settings/plan">{s.processor ? 'Pay the bill' : 'How to pay'}</Link>
    </Button>
  ) : null;
  if (s.access === 'grace') {
    const what =
      s.status === 'past_due'
        ? 'The last payment for Tably did not go through'
        : s.status === 'active' && s.manual
          ? 'The paid Tably period has ended'
          : 'The Tably trial has ended';
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning bg-warning-soft p-2"
      >
        <div className="flex items-start gap-1.5 text-body">
          <AlertTriangle className="mt-0.5 size-2.5 shrink-0 text-warning" aria-hidden />
          <p>
            <strong>{what}.</strong> Your venues keep working
            {s.graceEndsAt ? `; HQ becomes read-only on ${day(s.graceEndsAt)}` : ''} unless the bill
            is paid.
          </p>
        </div>
        {pay}
      </div>
    );
  }
  const since =
    s.status === 'cancelled'
      ? 'the subscription has ended'
      : `the subscription has been past due since ${day(
          (s.status === 'active' && s.manual ? s.currentPeriodEnd : null) ??
            s.pastDueSince ??
            s.trialEndsAt ??
            new Date().toISOString(),
        )}`;
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-danger-soft p-2"
    >
      <div className="flex items-start gap-1.5 text-body">
        <Lock className="mt-0.5 size-2.5 shrink-0 text-danger" aria-hidden />
        <p>
          <strong>HQ is read-only: {since}.</strong> The POS, kitchen display, Relay and clocking in
          and out keep working. You can still pay the bill and export your data.
        </p>
      </div>
      <div className="flex items-center gap-1">
        {pay}
        {canExport ? (
          <Button asChild variant="outline">
            <Link to="/finance/close">Export data</Link>
          </Button>
        ) : null}
      </div>
    </div>
  );
}
