import { alertOutcome, alertPlace, alertRefusal, type ApprovalAlert } from '@tably/domain';
import { Button } from '@tably/ui';
import { ShieldAlert } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api } from './api';
import { ApprovalDialog } from './approval';
import { useQueue } from './offline';
import { formatMoney } from './selection';
import { ShellContext } from './shell';

const POLL_MS = 15_000;

interface Feed {
  alerts: readonly ApprovalAlert[];
  seen: (id: string) => void;
}
export const AlertsContext = createContext<Feed>({ alerts: [], seen: () => {} });

/**
 * PINs given offline that the Relay refused, from any tablet of the venue: asked for every 15 s and as soon as this
 * tablet's own waiting changes have gone.
 */
export function useApprovalAlerts(locationId: string | null, enabled: boolean): Feed {
  const [alerts, setAlerts] = useState<readonly ApprovalAlert[]>([]);
  const { pending } = useQueue();
  const load = useCallback(async () => {
    if (!locationId || !enabled) return;
    try {
      setAlerts((await api.approvalAlerts(locationId)).alerts);
    } catch {
      // Next time: what was shown stays.
    }
  }, [locationId, enabled]);
  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const timer = setInterval(() => void load(), POLL_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [load, pending]);
  const seen = useCallback((id: string) => setAlerts((all) => all.filter((a) => a.id !== id)), []);
  return { alerts, seen };
}

/** On every screen until a manager has seen it: staff cannot take it away. */
export function RefusedApprovals() {
  const { me } = useContext(ShellContext);
  const { alerts, seen } = useContext(AlertsContext);
  const [asking, setAsking] = useState<ApprovalAlert | null>(null);
  if (!me) return null;
  const a = alerts[0];
  return (
    <>
      {a ? (
        <div
          role="alert"
          aria-label="Refused manager PIN"
          className="flex items-center gap-1.5 bg-danger-soft px-2 py-1.5 text-body-lg text-foreground"
        >
          <ShieldAlert className="size-3 shrink-0 text-danger" aria-hidden />
          <span className="min-w-0 flex-1">
            <strong>
              Manager: PIN refused
              {a.amountMinor === null ? '' : ` · ${formatMoney(a.amountMinor)}`} · {alertPlace(a)} ·{' '}
              {a.staffName}.
            </strong>{' '}
            {a.kind === 'comp' ? `Gave ${a.what} free` : `Took cash out (${a.what})`} offline with{' '}
            {a.managerName}&rsquo;s PIN: {alertRefusal(a)}. {alertOutcome(a)}
            {alerts.length > 1 ? ` ${alerts.length - 1} more after this one.` : ''}
          </span>
          <Button size="lg" variant="outline" onClick={() => setAsking(a)}>
            Manager has seen it
          </Button>
        </div>
      ) : null}
      {asking ? (
        <ApprovalDialog
          title="Refused PIN"
          description={`${asking.staffName} · ${alertPlace(asking)}${
            asking.amountMinor === null ? '' : ` · ${formatMoney(asking.amountMinor)}`
          }`}
          reason={asking.kind === 'comp' ? `Gave ${asking.what} free` : asking.what}
          needsApproval={!me.canVoid}
          destructive={false}
          confirmLabel="I have seen it"
          note={alertOutcome(asking)}
          onClose={() => setAsking(null)}
          onConfirm={async (_reason, approval) => {
            await api.alertSeen(
              asking.id,
              approval ? { membershipId: approval.membershipId, pin: approval.pin } : undefined,
            );
            seen(asking.id);
            setAsking(null);
          }}
        />
      ) : null}
    </>
  );
}
