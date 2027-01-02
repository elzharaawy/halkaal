import { alertOutcome, alertPlace, alertRefusal, type HqApprovalAlert } from '@tably/domain';
import { Button } from '@tably/ui';
import { ShieldAlert } from 'lucide-react';
import { useFetcher } from 'react-router';
import { formatMoney } from '../lib/money';
import { timeIn } from '../lib/operations-report';

const SHOWN = 3;

/** The alerts as the sidebar's poll last brought them (`/nav-counts`, every 15 s). */
export function useApprovalAlerts(initial: readonly HqApprovalAlert[]): readonly HqApprovalAlert[] {
  const fetcher = useFetcher<{ alerts: HqApprovalAlert[] | null }>({ key: 'nav-counts' });
  return fetcher.data?.alerts ?? initial;
}

function AlertRow({ alert: a }: { alert: HqApprovalAlert }) {
  const fetcher = useFetcher<{ ok: boolean; error?: string }>();
  // Gone only once it is saved: leaving the page earlier would bring it back.
  if (fetcher.data?.ok) return null;
  return (
    <div
      role="alert"
      aria-label="Refused manager PIN"
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-danger bg-danger-soft p-2"
    >
      <div className="flex min-w-0 flex-1 items-start gap-1.5 text-body">
        <ShieldAlert className="mt-0.5 size-2.5 shrink-0 text-danger" aria-hidden />
        <p>
          <strong>
            Manager PIN refused
            {a.amountMinor === null ? '' : ` · ${formatMoney(a.amountMinor)}`} · {alertPlace(a)} ·{' '}
            {a.staffName}, {a.locationName}.
          </strong>{' '}
          On {timeIn(a.occurredAt, a.timezone)}, {a.staffName}{' '}
          {a.kind === 'comp' ? `gave ${a.what} free (${a.reason})` : `took cash out (${a.what})`} on
          an offline tablet with {a.managerName}&rsquo;s PIN: {alertRefusal(a)}. {alertOutcome(a)}
          {fetcher.data?.error ? <span className="text-danger"> {fetcher.data.error}</span> : null}
        </p>
      </div>
      <fetcher.Form method="post" action="/approval-alerts">
        <input type="hidden" name="id" value={a.id} />
        <Button type="submit" variant="outline" disabled={fetcher.state !== 'idle'}>
          Mark as seen
        </Button>
      </fetcher.Form>
    </div>
  );
}

/** Refused offline PINs on every HQ page, until a manager marks each as seen. */
export function ApprovalAlerts({ alerts }: { alerts: readonly HqApprovalAlert[] }) {
  if (alerts.length === 0) return null;
  return (
    <>
      {alerts.slice(0, SHOWN).map((a) => (
        <AlertRow key={a.id} alert={a} />
      ))}
      {alerts.length > SHOWN ? (
        <p className="text-body text-danger">
          {alerts.length - SHOWN} more refused PINs after these.
        </p>
      ) : null}
    </>
  );
}
