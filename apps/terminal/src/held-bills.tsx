import { orderPlace, type HeldBill, type HeldBills, type HeldCount } from '@tably/domain';
import { Button, Card, cn, StatusPill } from '@tably/ui';
import { AlertTriangle, ArrowLeft, Lock } from 'lucide-react';
import { useCallback, useContext, useEffect, useState } from 'react';
import { api, ApiError } from './api';
import { clock } from './floor';
import { ONLINE_POLL_MS } from './online-feed';
import { formatMoney } from './selection';
import { orderRef, ShellContext, TopBar } from './shell';

/*
 * Bills the Relay lets nobody change (docs/relay-plan.md §8.9): its PC was paired again, and they are not compared with Tably
 * yet, or the two do not agree.
 */

export interface HeldNotice {
  tone: 'warning' | 'info';
  text: string;
}

/** What the floor says about them, what needs somebody first. */
export function heldNotices(held: HeldCount | null | undefined): HeldNotice[] {
  const notices: HeldNotice[] = [];
  const { compare = 0, conflict = 0 } = held ?? {};
  if (conflict > 0)
    notices.push({
      tone: 'warning',
      text: `${conflict === 1 ? '1 bill needs' : `${conflict} bills need`} a manager: Tably and this PC do not agree about ${conflict === 1 ? 'it' : 'them'}.`,
    });
  if (compare > 0)
    notices.push({
      tone: 'info',
      text: `${compare === 1 ? '1 bill' : `${compare} bills`} from before this PC was paired again ${compare === 1 ? 'is' : 'are'} being compared with Tably. ${compare === 1 ? 'It opens by itself' : 'They open by themselves'} when that is done; new orders work as always.`,
    });
  return notices;
}

export function HeldBillsNotice({
  held,
  offline,
  onOpen,
}: {
  held: HeldCount | null | undefined;
  offline: boolean;
  onOpen: () => void;
}) {
  return heldNotices(held).map((n, i) => (
    <div
      key={n.tone}
      role={n.tone === 'warning' ? 'alert' : 'note'}
      className={cn(
        'flex items-center gap-1.5 px-2 py-1.5 text-body-lg text-foreground',
        n.tone === 'warning' ? 'bg-warning-soft' : 'bg-info-soft',
      )}
    >
      {n.tone === 'warning' ? (
        <AlertTriangle className="size-3 shrink-0 text-warning" aria-hidden />
      ) : (
        <Lock className="size-3 shrink-0 text-info" aria-hidden />
      )}
      <span className="min-w-0 flex-1">{n.text}</span>
      {i === 0 ? (
        <Button
          size="lg"
          variant="outline"
          className="bg-surface"
          disabled={offline}
          onClick={onOpen}
        >
          See bills
        </Button>
      ) : null}
    </div>
  ));
}

const IN_TABLY = { open: 'Open', paid: 'Paid', void: 'Cancelled' } as const;

/** What both sides have of it. Nothing is said about Tably's side before it was asked. */
function BothSides({ bill }: { bill: HeldBill }) {
  if (bill.why === 'compare') return null;
  const { tably } = bill;
  return (
    <dl className="mt-0.5 grid grid-cols-[auto_1fr] gap-x-1.5 text-body-lg tabular-nums">
      <dt className="text-muted-foreground">Only on this PC</dt>
      <dd>
        {bill.hereMinor === 0
          ? 'Changes, no money'
          : bill.hereMinor > 0
            ? `${formatMoney(bill.hereMinor)} taken`
            : `${formatMoney(-bill.hereMinor)} given back`}
      </dd>
      <dt className="text-muted-foreground">In Tably</dt>
      <dd>
        {tably
          ? `${IN_TABLY[tably.status]} · ${formatMoney(tably.paidMinor)} of ${formatMoney(tably.totalMinor)} paid`
          : 'Not there'}
      </dd>
    </dl>
  );
}

/** Every bill nobody can change now, and why. */
export function HeldBillsScreen({
  locationId,
  onBack,
  onOpen,
}: {
  locationId: string;
  onBack: () => void;
  onOpen: (orderId: string) => void;
}) {
  const { relayDown } = useContext(ShellContext);
  const [held, setHeld] = useState<HeldBills | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setHeld(await api.heldBills(locationId));
      setError(null);
    } catch (e) {
      // Cut off, the top bar says so.
      if (e instanceof ApiError && e.code !== 'NETWORK') setError(e.message);
    }
  }, [locationId]);
  useEffect(() => {
    if (relayDown) return;
    const first = setTimeout(() => void load(), 0);
    const timer = setInterval(() => void load(), ONLINE_POLL_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [load, relayDown]);

  return (
    <>
      <TopBar>
        <span className="text-title-sm font-semibold">Bills on hold</span>
      </TopBar>
      <main className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto p-2">
        <div>
          <Button variant="outline" size="lg" onClick={onBack}>
            <ArrowLeft aria-hidden /> Back
          </Button>
        </div>
        {error ? (
          <p role="alert" className="rounded-md bg-danger-soft px-1.5 py-1 text-danger">
            {error}
          </p>
        ) : null}
        {held?.drawer ? <DrawerHeld message={held.drawer} /> : null}
        {held === null && !error ? (
          <p className="text-body-lg text-muted-foreground">Loading…</p>
        ) : null}
        {held?.bills.length === 0 ? (
          <p className="text-body-lg text-muted-foreground">
            No bill is on hold. Everything on this PC is the same as in Tably.
          </p>
        ) : null}
        <ul aria-label="Bills on hold" className="grid gap-1.5">
          {held?.bills.map((b) => (
            <li key={b.orderId}>
              <Card className="flex flex-wrap items-center gap-2 p-2">
                <div className="min-w-0 flex-1 leading-tight">
                  <h2 className="flex flex-wrap items-center gap-1 text-title-sm font-semibold">
                    {orderPlace(b)} {orderRef(b.orderNumber)}
                    <StatusPill tone={b.why === 'compare' ? 'info' : 'warning'}>
                      {b.why === 'compare' ? 'Being compared' : 'Needs a manager'}
                    </StatusPill>
                  </h2>
                  <p className="text-body-lg text-muted-foreground">
                    {b.tradingDay} · {clock(b.openedAt)}
                  </p>
                  <BothSides bill={b} />
                  <p className="mt-0.5 text-body-lg">{b.message}</p>
                </div>
                <Button
                  size="lg"
                  variant="outline"
                  disabled={relayDown}
                  onClick={() => onOpen(b.orderId)}
                  aria-label={`Look at ${orderRef(b.orderNumber)}`}
                >
                  Look at it
                </Button>
              </Card>
            </li>
          ))}
        </ul>
      </main>
    </>
  );
}

/** What the cash drawer has to do with it. */
export function DrawerHeld({ message }: { message: string }) {
  return (
    <p
      role="note"
      className="flex items-center gap-1 rounded-md bg-warning-soft px-1.5 py-1 text-body-lg"
    >
      <AlertTriangle className="size-2.5 shrink-0 text-warning" aria-hidden />
      {message}
    </p>
  );
}
