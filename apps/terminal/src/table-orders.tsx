import { TABLE_REQUEST_LABEL, type TableRequest } from '@tably/domain';
import { Button, Card, StatusPill } from '@tably/ui';
import { ArrowLeft, Check, Minus, PauseCircle, PlayCircle, Plus, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, ApiError } from './api';
import { ApprovalDialog } from './approval';
import { clock } from './floor';
import { timeLeft, useTableOrders, waiting } from './online-feed';
import { formatMoney } from './selection';
import { orderRef, TopBar } from './shell';

const REJECT_REASONS = ['Sold out tonight', 'Please order with your waiter', 'Kitchen closed'];
const TONE = {
  pending: 'warning',
  accepted: 'success',
  rejected: 'danger',
  expired: 'neutral',
} as const;

function Waiting({
  request: r,
  now,
  busy,
  onAccept,
  onReject,
}: {
  request: TableRequest;
  now: number;
  busy: boolean;
  onAccept: (covers: number) => void;
  onReject: () => void;
}) {
  const [covers, setCovers] = useState(1);
  const alcohol = [...new Set(r.lines.filter((l) => l.alcohol).map((l) => l.name))];
  return (
    <Card
      data-testid="table-waiting"
      className="flex flex-col gap-1.5 border-2 border-warning p-2"
      aria-label={`Table ${r.tableName}`}
    >
      <div className="flex items-start justify-between gap-1">
        <div className="leading-tight">
          <div className="text-title font-bold">Table {r.tableName}</div>
          <div className="text-body-lg text-muted-foreground">
            {r.bill
              ? `Goes on bill ${orderRef(r.bill.number)}, ${formatMoney(r.bill.totalMinor)} so far`
              : 'Opens a new bill'}
          </div>
        </div>
        <span
          className="text-title font-bold tabular-nums text-warning"
          aria-label={`${timeLeft(r.expiresAt, now)} left to answer`}
        >
          {timeLeft(r.expiresAt, now)}
        </span>
      </div>
      {r.bill ? null : (
        <div className="flex items-center justify-between text-body-lg">
          <span>Guests</span>
          <span className="flex items-center gap-1.5">
            <Button
              size="lg"
              variant="outline"
              disabled={covers <= 1}
              onClick={() => setCovers((n) => n - 1)}
              aria-label={`Fewer guests at table ${r.tableName}`}
            >
              <Minus aria-hidden />
            </Button>
            <strong className="min-w-3 text-center tabular-nums">{covers}</strong>
            <Button
              size="lg"
              variant="outline"
              disabled={covers >= 100}
              onClick={() => setCovers((n) => n + 1)}
              aria-label={`More guests at table ${r.tableName}`}
            >
              <Plus aria-hidden />
            </Button>
          </span>
        </div>
      )}
      {alcohol.length > 0 ? (
        <p className="rounded-lg bg-warning-soft px-1.5 py-1 text-body-lg">
          <strong>Check age</strong>: {alcohol.join(', ')}
        </p>
      ) : null}
      <ul className="grid gap-1 text-body-lg">
        {r.lines.map((l, i) => (
          <li key={i} className="flex justify-between gap-1">
            <span className="min-w-0">
              {l.quantity} × {l.name}
              {l.modifiers.length ? (
                <span className="block text-body text-muted-foreground">
                  {l.modifiers.join(', ')}
                </span>
              ) : null}
              {l.note ? (
                <span className="block text-body text-muted-foreground">“{l.note}”</span>
              ) : null}
            </span>
            <span className="tabular-nums">{formatMoney(l.netMinor)}</span>
          </li>
        ))}
      </ul>
      <div className="flex justify-between border-t pt-1 text-title-sm font-semibold">
        <span>With tax</span>
        <span className="tabular-nums">{formatMoney(r.totalMinor)}</span>
      </div>
      <div className="grid grid-cols-2 gap-1">
        <Button
          size="lg"
          variant="outline"
          disabled={busy}
          onClick={onReject}
          aria-label={`Reject table ${r.tableName}'s order`}
        >
          <X aria-hidden /> Reject
        </Button>
        <Button
          size="lg"
          disabled={busy}
          onClick={() => onAccept(covers)}
          aria-label={`Accept table ${r.tableName}'s order`}
        >
          <Check aria-hidden /> Accept
        </Button>
      </div>
    </Card>
  );
}

/**
 * Orders guests sent from their tables (docs/phase-8-plan.md §10, design terminal-table-orders): accept puts the items on the
 * table's bill and sends them to the kitchen, reject tells the guests why; the pause stops new ones for a while.
 * Needs `tables:answer`.
 */
export function TableOrdersScreen({
  locationId,
  onBack,
}: {
  locationId: string;
  onBack: () => void;
}) {
  const { feed } = useTableOrders();
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<TableRequest | null>(null);

  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);

  const requests = feed.list?.requests ?? [];
  const pending = waiting(requests);
  const earlier = requests.filter((r) => r.status !== 'pending');
  const pausedUntil = feed.list?.pausedUntil ?? null;

  const run = async (work: () => Promise<string>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setNotice(await work());
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
    } finally {
      await feed.reload();
      setBusy(false);
    }
  };
  const accept = (r: TableRequest, covers: number) =>
    run(async () => {
      const { order } = await api.acceptTable(r.id, covers);
      return `Accepted table ${r.tableName}'s order: it is on bill ${orderRef(order.orderNumber)} and with the kitchen`;
    });
  const pause = (minutes: 0 | 15 | 30 | 60) =>
    run(async () => {
      feed.setList(await api.pauseTables(locationId, minutes));
      return minutes === 0 ? 'Taking table orders again' : `Table orders paused for ${minutes} min`;
    });

  return (
    <>
      <TopBar>
        <span className="text-title-sm font-semibold">Table orders</span>
      </TopBar>
      <main className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto p-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button variant="outline" size="lg" onClick={onBack}>
            <ArrowLeft aria-hidden /> Back
          </Button>
          <div className="ml-auto flex flex-wrap items-center gap-1">
            {feed.list && !feed.list.on ? (
              <StatusPill tone="neutral">Table orders are off</StatusPill>
            ) : pausedUntil ? (
              <>
                <StatusPill tone="warning">Paused until {clock(pausedUntil)}</StatusPill>
                <Button size="lg" disabled={busy} onClick={() => void pause(0)}>
                  <PlayCircle aria-hidden /> Take orders again
                </Button>
              </>
            ) : (
              <>
                <StatusPill tone="success">Taking table orders</StatusPill>
                {([15, 30, 60] as const).map((m) => (
                  <Button
                    key={m}
                    size="lg"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void pause(m)}
                    aria-label={`Pause table orders for ${m} minutes`}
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

        <section aria-label="Waiting for an answer" className="grid gap-1.5">
          <h2 className="text-title font-semibold">Waiting for an answer ({pending.length})</h2>
          {pending.length === 0 ? (
            <p className="text-body-lg text-muted-foreground">No table is waiting.</p>
          ) : null}
          <div className="grid items-start gap-1.5 md:grid-cols-2 xl:grid-cols-3">
            {pending.map((r) => (
              <Waiting
                key={r.id}
                request={r}
                now={now}
                busy={busy}
                onAccept={(covers) => void accept(r, covers)}
                onReject={() => setRejecting(r)}
              />
            ))}
          </div>
        </section>

        {earlier.length > 0 ? (
          <section aria-label="Earlier" className="grid gap-1">
            <h2 className="text-title font-semibold">Earlier</h2>
            {earlier.map((r) => (
              <div
                key={r.id}
                data-testid="table-earlier"
                className="flex flex-wrap items-center gap-1.5 rounded-lg border bg-surface p-1.5"
              >
                <StatusPill tone={TONE[r.status]}>{TABLE_REQUEST_LABEL[r.status]}</StatusPill>
                <span className="min-w-0 flex-1 text-body-lg">
                  Table {r.tableName} ·{' '}
                  {r.decidedByName
                    ? `${r.decidedByName}, ${clock(r.decidedAt!)}`
                    : clock(r.createdAt)}
                  {r.rejectReason ? ` · ${r.rejectReason}` : ''}
                  {r.status === 'accepted'
                    ? r.orderNumber
                      ? ` · bill ${orderRef(r.orderNumber)}`
                      : ' · not on a bill yet'
                    : ''}
                </span>
                <span className="text-body-lg tabular-nums">{formatMoney(r.totalMinor)}</span>
              </div>
            ))}
          </section>
        ) : null}
      </main>

      {rejecting ? (
        <ApprovalDialog
          title={`Reject table ${rejecting.tableName}'s order`}
          description={`${formatMoney(rejecting.totalMinor)} with tax`}
          reasons={REJECT_REASONS}
          needsApproval={false}
          confirmLabel="Reject order"
          note="The guests see this reason on their phone. Nothing goes on the bill or to the kitchen."
          onClose={() => setRejecting(null)}
          onConfirm={async (reason) => {
            await api.rejectTable(rejecting.id, reason);
            setNotice(`Rejected table ${rejecting.tableName}'s order`);
            setRejecting(null);
            void feed.reload();
          }}
        />
      ) : null}
    </>
  );
}
