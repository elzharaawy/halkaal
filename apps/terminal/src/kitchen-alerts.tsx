import type { OrderLine } from '@tably/domain';
import { Button, Card, cn, StatusPill } from '@tably/ui';
import { ArrowLeft, BellOff, BellRing, Check, ChefHat, CircleSlash } from 'lucide-react';
import { useContext, useState } from 'react';
import { api, ApiError } from './api';
import { clock } from './floor';
import {
  itemsText,
  useKitchen,
  waitedText,
  type BillAlert,
  type FloorMark,
  type ReadyItem,
  type Wait,
} from './kitchen-feed';
import { ShellContext, TopBar } from './shell';

/** How many bills a bar names; the rest is behind "See all". */
const SHOWN = 3;

const BAR: Record<Wait, string> = {
  fresh: 'bg-success-soft text-foreground',
  warn: 'bg-warning-soft text-foreground',
  late: 'bg-danger text-on-primary',
};
const EDGE: Record<Wait, string> = {
  fresh: 'border-success',
  warn: 'border-warning',
  late: 'border-danger',
};
export const waitTone = { fresh: 'success', warn: 'warning', late: 'danger' } as const;

/** Out of reach of what these buttons need: why, in one line; null when they work. */
export function useCutOff(): string | null {
  const { online, relayDown } = useContext(ShellContext);
  return relayDown
    ? 'The Relay can’t be reached: this is what the kitchen last said, and it can’t be answered now.'
    : online
      ? null
      : 'The internet is down: this is what the kitchen last said, and it can’t be answered now.';
}

const lateKeys = (alerts: readonly BillAlert[], silenced: ReadonlySet<string>) =>
  alerts.flatMap((b) =>
    b.ready.filter((r) => r.wait === 'late' && !silenced.has(r.key)).map((r) => r.key),
  );

function BillChip({ edge, text, onClick }: { edge: string; text: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'h-5 min-w-0 truncate rounded-lg border-2 bg-surface px-1.5 text-left text-body-lg text-foreground transition-colors hover:bg-muted',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
        edge,
      )}
    >
      {text}
    </button>
  );
}

/**
 * On every screen of the waiter whose table it is: food that is ready (amber after 5 minutes, red after 10) and what the
 * kitchen cannot make. A tap opens the bill.
 */
export function KitchenBars() {
  const { me } = useContext(ShellContext);
  const { feed, open, openAll, showing } = useKitchen();
  if (!me || showing) return null;
  const ready = feed.alerts.filter((b) => b.ready.length > 0);
  const asks = feed.alerts.filter((b) => b.asks.length > 0);
  const wait: Wait = ready.some((b) => b.wait === 'late')
    ? 'late'
    : ready.some((b) => b.wait === 'warn')
      ? 'warn'
      : 'fresh';
  const calling = lateKeys(ready, feed.silenced);
  const all = (n: number) => (
    <Button
      variant="outline"
      className="h-5 shrink-0 bg-surface text-body-lg text-foreground"
      onClick={openAll}
    >
      See all{n > SHOWN ? ` (${n})` : ''}
    </Button>
  );
  return (
    <>
      {asks.length > 0 ? (
        <div
          role="alert"
          aria-label="The kitchen can’t make something"
          className="flex items-center gap-1.5 bg-danger-soft px-2 py-1 text-body-lg text-foreground"
        >
          <CircleSlash className="size-3 shrink-0 text-danger" aria-hidden />
          <strong className="shrink-0">The kitchen can’t make</strong>
          <div className="flex min-w-0 flex-1 gap-1">
            {asks.slice(0, SHOWN).map((b) => (
              <BillChip
                key={b.orderId}
                edge="border-danger"
                text={`${b.place} · ${b.asks.map((a) => `${a.quantity}× ${a.name} (${a.ask.reason})`).join(', ')}`}
                onClick={() => open(b)}
              />
            ))}
          </div>
          {all(asks.length)}
        </div>
      ) : null}
      {ready.length > 0 ? (
        <div
          role="alert"
          aria-label="Ready to serve"
          className={cn('flex items-center gap-1.5 px-2 py-1 text-body-lg', BAR[wait])}
        >
          <BellRing
            className={cn('size-3 shrink-0', calling.length > 0 && 'animate-pulse')}
            aria-hidden
          />
          <strong className="shrink-0">Ready to serve</strong>
          <div className="flex min-w-0 flex-1 gap-1">
            {ready.slice(0, SHOWN).map((b) => (
              <BillChip
                key={b.orderId}
                edge={EDGE[b.wait]}
                text={`${b.place} · ${itemsText(b.ready)} · ${waitedText(b.ready[0]!.readyAt, feed.now)}`}
                onClick={() => open(b)}
              />
            ))}
          </div>
          {calling.length > 0 ? (
            <Button
              variant="outline"
              className="h-5 shrink-0 bg-surface text-body-lg text-foreground"
              onClick={() => feed.silence(calling)}
            >
              <BellOff aria-hidden /> Silence
            </Button>
          ) : null}
          {all(ready.length)}
        </div>
      ) : null}
    </>
  );
}

const MARK: Record<Wait, string> = { fresh: 'bg-success', warn: 'bg-warning', late: 'bg-danger' };

/** On a table of the floor plan, for everybody: how many are ready, and a question of the kitchen. */
export function FloorBadge({ mark }: { mark: FloorMark }) {
  const badge =
    'flex h-3 min-w-3 items-center justify-center rounded-full border-2 border-surface px-0.5 text-body-sm font-bold leading-none text-on-primary';
  return (
    <span aria-hidden className="absolute -right-1 -top-1 flex">
      {mark.asks > 0 ? <span className={cn(badge, 'bg-danger')}>!</span> : null}
      {mark.ready > 0 ? <span className={cn(badge, MARK[mark.wait])}>{mark.ready}</span> : null}
    </span>
  );
}

/** Under an item the kitchen cannot make, until somebody answers. */
export function AskBox({
  line,
  canTakeOff,
  disabled,
  onTakeOff,
  onKeep,
}: {
  line: OrderLine;
  /** Taking it off changes the bill: not on a colleague's protected one. */
  canTakeOff: boolean;
  disabled: boolean;
  onTakeOff: () => void;
  onKeep: () => void;
}) {
  const ask = line.kitchen!.ask!;
  return (
    <div
      role="group"
      aria-label={`The kitchen can’t make ${line.name}`}
      className="mx-2 mb-1.5 grid gap-1 rounded-lg border border-danger bg-danger-soft p-1"
    >
      <p className="text-body-lg">
        <strong>The kitchen can’t make this:</strong> {ask.reason}
        <span className="block text-body text-muted-foreground">
          {ask.byName} · {clock(ask.at)}
        </span>
      </p>
      <div className="grid grid-cols-2 gap-1">
        <Button
          className="h-6 px-1 text-body-lg"
          disabled={disabled || !canTakeOff}
          onClick={onTakeOff}
        >
          Take it off the bill
        </Button>
        <Button
          variant="outline"
          className="h-6 px-1 text-body-lg"
          disabled={disabled}
          onClick={onKeep}
          aria-label={`Keep it: ${line.name}`}
        >
          Keep it
        </Button>
      </div>
    </div>
  );
}

/** Everything the kitchen has for this waiter, bill by bill: served, silenced, answered, or opened. */
export function KitchenScreen({
  onBack,
  onOpen,
  onRefund,
}: {
  onBack: () => void;
  onOpen: (orderId: string) => void;
  /** A paid bill cannot be changed: its money is given back. */
  onRefund: (orderId: string) => void;
}) {
  const { feed } = useKitchen();
  const cutOff = useCutOff();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const off = busy || cutOff !== null;
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
    }
    await feed.reload();
    setBusy(false);
  };
  const serve = (b: BillAlert, items: readonly ReadyItem[]) =>
    void run(() => api.serve(b.orderId, { served: true, lineIds: items.map((i) => i.lineId) }));
  const ready = feed.alerts.filter((b) => b.ready.length > 0);
  const asks = feed.alerts.filter((b) => b.asks.length > 0);
  return (
    <>
      <TopBar>
        <span className="text-title-sm font-semibold">Kitchen</span>
      </TopBar>
      <main className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto p-2">
        <div>
          <Button variant="outline" size="lg" onClick={onBack}>
            <ArrowLeft aria-hidden /> Back
          </Button>
        </div>
        {cutOff ? (
          <p role="note" className="rounded-md bg-warning-soft px-1.5 py-1 text-body-lg">
            {cutOff}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="rounded-md bg-danger-soft px-1.5 py-1 text-danger">
            {error}
          </p>
        ) : null}
        {asks.length > 0 ? (
          <section aria-label="The kitchen can’t make" className="grid gap-1.5">
            <h2 className="text-title font-semibold">The kitchen can’t make</h2>
            <div className="grid gap-1.5 md:grid-cols-2 xl:grid-cols-3">
              {asks.map((b) => (
                <Card
                  key={b.orderId}
                  className="flex flex-col gap-1.5 border-2 border-danger p-2 text-body-lg"
                >
                  <h3 className="text-title-sm font-semibold">{b.place}</h3>
                  {b.asks.map((a) => (
                    <div key={a.ask.id} className="grid gap-1">
                      <p>
                        {a.quantity}× {a.name}: {a.ask.reason}
                        <span className="block text-body text-muted-foreground">
                          {a.ask.byName} · {clock(a.ask.at)}
                        </span>
                      </p>
                      {b.paid ? (
                        <Button
                          size="lg"
                          variant="outline"
                          disabled={off}
                          onClick={() => void run(() => api.keep(b.orderId, a.lineId, a.ask.id))}
                          aria-label={`Keep it: ${a.name}, ${b.place}`}
                        >
                          Keep it
                        </Button>
                      ) : null}
                    </div>
                  ))}
                  {b.paid ? (
                    <>
                      <p className="text-body">
                        This bill is paid, so nothing can be taken off it. If the guest does not get
                        it, a refund is needed.
                      </p>
                      <Button size="lg" disabled={off} onClick={() => onRefund(b.orderId)}>
                        Refund
                      </Button>
                    </>
                  ) : (
                    <Button size="lg" onClick={() => onOpen(b.orderId)}>
                      Open the order to answer
                    </Button>
                  )}
                </Card>
              ))}
            </div>
          </section>
        ) : null}
        <section aria-label="Ready to serve" className="grid gap-1.5">
          <h2 className="text-title font-semibold">Ready to serve</h2>
          {ready.length === 0 ? (
            <p className="flex items-center gap-1 text-body-lg text-muted-foreground">
              <ChefHat className="size-2.5" aria-hidden /> Nothing waits for you.
            </p>
          ) : null}
          <div className="grid gap-1.5 md:grid-cols-2 xl:grid-cols-3">
            {ready.map((b) => (
              <Card
                key={b.orderId}
                className={cn('flex flex-col gap-1.5 border-2 p-2', EDGE[b.wait])}
              >
                <h3 className="text-title-sm font-semibold">
                  {b.place}
                  {b.paid ? ' · paid' : ''}
                </h3>
                <ul className="grid gap-1">
                  {b.ready.map((r) => (
                    <li key={r.key} className="flex items-center gap-1 text-body-lg">
                      <span className="min-w-0 flex-1">
                        {r.quantity}× {r.name}{' '}
                        <StatusPill tone={waitTone[r.wait]}>
                          {waitedText(r.readyAt, feed.now)}
                        </StatusPill>
                      </span>
                      {r.wait === 'late' ? (
                        <Button
                          size="lg"
                          variant="ghost"
                          className="px-1.5"
                          disabled={feed.silenced.has(r.key)}
                          onClick={() => feed.silence([r.key])}
                          aria-label={`${feed.silenced.has(r.key) ? 'Silenced' : 'Silence'}: ${r.name}`}
                        >
                          <BellOff aria-hidden />
                        </Button>
                      ) : null}
                      <Button
                        size="lg"
                        variant="outline"
                        disabled={off}
                        onClick={() => serve(b, [r])}
                        aria-label={`Served: ${r.name}`}
                      >
                        Served
                      </Button>
                    </li>
                  ))}
                </ul>
                <div className={cn('mt-auto grid gap-1', !b.paid && 'grid-cols-2')}>
                  {b.paid ? null : (
                    <Button size="lg" variant="outline" onClick={() => onOpen(b.orderId)}>
                      Open order
                    </Button>
                  )}
                  <Button size="lg" disabled={off} onClick={() => serve(b, b.ready)}>
                    <Check aria-hidden /> All served
                  </Button>
                </div>
              </Card>
            ))}
          </div>
        </section>
      </main>
    </>
  );
}
