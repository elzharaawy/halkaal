import { phoneLabel, type OnlineOrder } from '@tably/domain';
import { Button, Card, cn, StatusPill } from '@tably/ui';
import { ArrowLeft, Check, PauseCircle, PlayCircle, ShoppingBag, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, ApiError } from './api';
import { ApprovalDialog } from './approval';
import { clock } from './floor';
import { timeLeft, toCollect, useOnlineOrders, waiting } from './online-feed';
import { formatMoney } from './selection';
import { orderRef, TopBar, type Staff } from './shell';

const REJECT_REASONS = ['Kitchen too busy', 'Item not available', 'Closing soon'] as const;
const NOT_COLLECTED_REASONS = ['Guest did not come', 'Guest cancelled by phone'] as const;

function Lines({ order }: { order: OnlineOrder }) {
  return (
    <ul className="grid gap-0.5 text-body-lg">
      {order.lines.map((l, i) => (
        <li key={i} className="flex justify-between gap-1">
          <span className="min-w-0">
            <span className="font-semibold">{l.quantity}×</span> {l.name}
            {l.modifiers.length ? (
              <span className="block text-body text-muted-foreground">
                {l.modifiers.join(', ')}
              </span>
            ) : null}
            {l.note ? (
              <span className="block text-body text-muted-foreground">“{l.note}”</span>
            ) : null}
          </span>
          <span className="tabular-nums">{formatMoney(l.grossMinor)}</span>
        </li>
      ))}
    </ul>
  );
}

function Guest({ order }: { order: OnlineOrder }) {
  return (
    <div className="leading-tight">
      <div className="text-title-sm font-semibold">
        {order.guestName}
        {order.number ? ` · ${orderRef(order.number)}` : ''}
      </div>
      <div className="text-body text-muted-foreground">
        {phoneLabel(order.guestPhone)} · pickup {clock(order.pickupAt)}
      </div>
      {order.note ? <div className="text-body text-muted-foreground">“{order.note}”</div> : null}
    </div>
  );
}

const STATUS_TONE = {
  pending: 'warning',
  accepted: 'info',
  rejected: 'danger',
  expired: 'neutral',
  not_collected: 'danger',
} as const;
const statusLabel = (o: OnlineOrder) =>
  o.status === 'accepted'
    ? o.paid
      ? 'Paid'
      : 'To collect'
    : {
        pending: 'Waiting',
        rejected: 'Rejected',
        expired: 'Expired',
        not_collected: 'Not collected',
      }[o.status];

/**
 * Online orders on the terminal (pay at pickup): accept (a takeaway order goes to the kitchen) or reject with a reason
 * the guest sees, the orders to collect and pay at the till (or close as not collected), today's others, and the
 * switch that pauses online ordering for 15 / 30 / 60 minutes. Accepting, rejecting and pausing need `pos:use`;
 * closing an order as not collected voids food already made, so it needs `orders:void` or a manager's PIN.
 */
export function OnlineOrdersScreen({
  me,
  locationId,
  onBack,
  onOpenOrder,
}: {
  me: Staff;
  locationId: string;
  onBack: () => void;
  onOpenOrder: (orderId: string) => void;
}) {
  const { feed } = useOnlineOrders();
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<OnlineOrder | null>(null);
  const [closing, setClosing] = useState<OnlineOrder | null>(null);

  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);

  const orders = feed.list?.orders ?? [];
  const pending = waiting(orders);
  const collect = toCollect(orders);
  const others = orders.filter((o) => !pending.includes(o) && !collect.includes(o));
  const pausedUntil = feed.list?.pausedUntil ?? null;

  const run = async (key: string, work: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
    } finally {
      setBusy(null);
      void feed.reload();
    }
  };

  const accept = (o: OnlineOrder) =>
    run(o.id, async () => {
      const { order } = await api.acceptOnline(o.id);
      setNotice(
        `Accepted ${o.guestName}'s order: ${orderRef(order.orderNumber)} is with the kitchen`,
      );
    });

  const pause = (minutes: 0 | 15 | 30 | 60) =>
    run('pause', async () => {
      feed.setList(await api.pauseOnline(locationId, minutes));
      setNotice(
        minutes === 0 ? 'Taking online orders again' : `Online orders paused for ${minutes} min`,
      );
    });

  return (
    <>
      <TopBar>
        <span className="text-title-sm font-semibold">Online orders</span>
      </TopBar>
      <main className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto p-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button variant="outline" size="lg" onClick={onBack}>
            <ArrowLeft aria-hidden /> Back
          </Button>
          {feed.list && !feed.list.storefront ? (
            <span className="text-body-lg text-muted-foreground">
              This location has no published storefront.
            </span>
          ) : null}
          <div className="ml-auto flex flex-wrap items-center gap-1">
            {pausedUntil ? (
              <>
                <StatusPill tone="warning">Paused until {clock(pausedUntil)}</StatusPill>
                <Button size="lg" disabled={busy === 'pause'} onClick={() => void pause(0)}>
                  <PlayCircle aria-hidden /> Take orders again
                </Button>
              </>
            ) : (
              <>
                <StatusPill tone="success">Taking online orders</StatusPill>
                {([15, 30, 60] as const).map((m) => (
                  <Button
                    key={m}
                    size="lg"
                    variant="outline"
                    disabled={busy === 'pause'}
                    onClick={() => void pause(m)}
                    aria-label={`Pause online orders for ${m} minutes`}
                  >
                    <PauseCircle aria-hidden /> {m} min
                  </Button>
                ))}
              </>
            )}
          </div>
        </div>
        {error ? (
          <p role="alert" className="rounded-md bg-danger-soft px-1.5 py-1 text-danger">
            {error}
          </p>
        ) : null}
        {notice ? (
          <p role="status" className="rounded-md bg-success-soft px-1.5 py-1 text-foreground">
            {notice}
          </p>
        ) : null}

        <section aria-label="Waiting to accept" className="grid gap-1.5">
          <h2 className="text-title font-semibold">Waiting to accept ({pending.length})</h2>
          {pending.length === 0 ? (
            <p className="text-body-lg text-muted-foreground">No online orders waiting.</p>
          ) : null}
          <div className="grid gap-1.5 md:grid-cols-2 xl:grid-cols-3">
            {pending.map((o) => (
              <Card
                key={o.id}
                data-testid="online-waiting"
                className="flex flex-col gap-1.5 border-2 border-warning p-2"
              >
                <div className="flex items-start justify-between gap-1">
                  <Guest order={o} />
                  <span
                    className="text-title font-bold tabular-nums text-warning"
                    aria-label={`${timeLeft(o.expiresAt, now)} left to accept`}
                  >
                    {timeLeft(o.expiresAt, now)}
                  </span>
                </div>
                <Lines order={o} />
                <div className="flex justify-between border-t pt-1 text-title-sm font-semibold">
                  <span>Total, paid at pickup</span>
                  <span className="tabular-nums">{formatMoney(o.totalMinor)}</span>
                </div>
                <div className="grid grid-cols-2 gap-1">
                  <Button
                    size="lg"
                    variant="outline"
                    disabled={busy !== null}
                    onClick={() => setRejecting(o)}
                    aria-label={`Reject ${o.guestName}'s order`}
                  >
                    <X aria-hidden /> Reject
                  </Button>
                  <Button
                    size="lg"
                    disabled={busy !== null}
                    onClick={() => void accept(o)}
                    aria-label={`Accept ${o.guestName}'s order`}
                  >
                    <Check aria-hidden /> Accept
                  </Button>
                </div>
              </Card>
            ))}
          </div>
        </section>

        <section aria-label="To collect" className="grid gap-1.5">
          <h2 className="text-title font-semibold">To collect and pay ({collect.length})</h2>
          {collect.length === 0 ? (
            <p className="text-body-lg text-muted-foreground">Nothing to collect.</p>
          ) : null}
          <div className="grid gap-1">
            {collect.map((o) => (
              <Card
                key={o.id}
                data-testid="online-collect"
                className="flex flex-wrap items-center gap-1.5 p-1.5"
              >
                <ShoppingBag className="size-2.5 text-primary" aria-hidden />
                <div className="min-w-0 flex-1">
                  <Guest order={o} />
                </div>
                <span className="text-title-sm font-semibold tabular-nums">
                  {formatMoney(o.totalMinor)}
                </span>
                <Button
                  size="lg"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() => setClosing(o)}
                  aria-label={`${o.guestName}'s order was not collected`}
                >
                  Not collected
                </Button>
                {o.orderId ? (
                  <Button size="lg" onClick={() => onOpenOrder(o.orderId!)}>
                    Open to pay
                  </Button>
                ) : null}
              </Card>
            ))}
          </div>
        </section>

        {others.length > 0 ? (
          <section aria-label="Earlier today" className="grid gap-1">
            <h2 className="text-title font-semibold">Earlier</h2>
            {others.map((o) => (
              <div
                key={o.id}
                className={cn(
                  'flex flex-wrap items-center gap-1.5 rounded-lg border bg-surface p-1.5',
                )}
              >
                <StatusPill tone={o.paid ? 'success' : STATUS_TONE[o.status]}>
                  {statusLabel(o)}
                </StatusPill>
                <span className="min-w-0 flex-1 text-body-lg">
                  {o.guestName} · pickup {clock(o.pickupAt)}
                  {o.rejectReason ? ` · ${o.rejectReason}` : ''}
                  {o.closedReason ? ` · ${o.closedReason}` : ''}
                </span>
                <span className="text-body-lg tabular-nums">{formatMoney(o.totalMinor)}</span>
              </div>
            ))}
          </section>
        ) : null}
      </main>

      {rejecting ? (
        <ApprovalDialog
          title={`Reject ${rejecting.guestName}'s order`}
          description={`${formatMoney(rejecting.totalMinor)}, pickup ${clock(rejecting.pickupAt)}`}
          reasons={REJECT_REASONS}
          needsApproval={false}
          confirmLabel="Reject order"
          note="The guest sees this reason on their order page. Nothing is sent to the kitchen."
          onClose={() => setRejecting(null)}
          onConfirm={async (reason) => {
            await api.rejectOnline(rejecting.id, reason);
            setNotice(`Rejected ${rejecting.guestName}'s order`);
            setRejecting(null);
            void feed.reload();
          }}
        />
      ) : null}
      {closing ? (
        <ApprovalDialog
          title={`${closing.guestName}'s order was not collected`}
          description={`${formatMoney(closing.totalMinor)}, pickup ${clock(closing.pickupAt)}`}
          reasons={NOT_COLLECTED_REASONS}
          needsApproval={!me.canVoid}
          confirmLabel={me.canVoid ? 'Close order' : 'Approve and close'}
          note="The order is voided: nothing is sold or posted as a sale. The food made for it is logged as waste."
          onClose={() => setClosing(null)}
          onConfirm={async (reason, approval) => {
            const { waste } = await api.notCollected(closing.id, reason, approval);
            setNotice(
              `Closed ${closing.guestName}'s order as not collected${
                waste === null
                  ? '; the food is logged as waste when the Relay syncs'
                  : waste.items
                    ? `; waste logged: ${formatMoney(waste.valueMinor)}`
                    : ''
              }`,
            );
            setClosing(null);
            void feed.reload();
          }}
        />
      ) : null}
    </>
  );
}
