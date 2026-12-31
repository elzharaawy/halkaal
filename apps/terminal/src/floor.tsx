import {
  isOldDrawer,
  minutesSince,
  TABLE_STATE_LABELS,
  TABLE_STATES,
  tableState,
  type Floor,
  type FloorTable,
  type Order,
  type PairedDevice,
  type TableState,
} from '@tably/domain';
import { Button, cn, Modal, ModalContent, SegmentedControl, tableStateLook } from '@tably/ui';
import {
  Banknote,
  Clock,
  Globe,
  ListChecks,
  Plus,
  PrinterX,
  QrCode,
  ReceiptText,
  Wallet,
  WifiOff,
} from 'lucide-react';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { ApiError } from './api';
import { isMine } from './bills';
import { OldDrawerNotice } from './cashier';
import { FloorBadge } from './kitchen-alerts';
import { useKitchen, type FloorMark } from './kitchen-feed';
import { pos, useQueue } from './offline';
import { useOnlineOrders, useTableOrders, waiting } from './online-feed';
import { formatMoney } from './selection';
import { orderRef, ShellContext, TopBar, type Staff } from './shell';
import { tableLabel, textFor } from './table-label';

const POLL_MS = 8_000;

export const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });

function TableButton({
  table,
  now,
  mark,
  selected,
  onClick,
}: {
  table: FloorTable;
  now: number;
  /** Food that is ready here, or a question of the kitchen. */
  mark: FloorMark | undefined;
  selected: boolean;
  onClick: () => void;
}) {
  const o = table.order;
  const state = tableState(o, now);
  const round = table.seats <= 2;
  const wide = table.seats >= 6;
  const total = o ? formatMoney(o.totalMinor) : '';
  const room = round ? 76 : wide ? 180 : 84;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      aria-label={tableLabel(table, now, mark)}
      style={{ left: `${table.posX}%`, top: `${table.posY}%` }}
      className={cn(
        'absolute flex -translate-x-1/2 flex-col items-center justify-center border-2 transition-colors',
        !o && 'gap-0.5',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2',
        round ? 'size-10 rounded-full' : wide ? 'h-12 w-24 rounded-lg' : 'size-12 rounded-lg',
        tableStateLook[state].box,
        selected && 'ring-4 ring-primary/40',
      )}
    >
      {o ? (
        <>
          <span
            className={cn(
              textFor(table.name, round ? 60 : room),
              'truncate font-semibold leading-tight',
              // A circle is narrower where the name stands.
              round ? 'max-w-7.5' : 'max-w-full',
            )}
          >
            {table.name}
          </span>
          <span className={cn(textFor(total, room), 'font-bold leading-tight tabular-nums')}>
            {total}
          </span>
          <span className="text-body-sm leading-tight tabular-nums text-muted-foreground">
            {o.covers} · {minutesSince(o.openedAt, now)}m
          </span>
          {mark ? <FloorBadge mark={mark} /> : null}
        </>
      ) : (
        <>
          <span className="text-title font-semibold">{table.name}</span>
          <span className="text-body-lg tabular-nums text-muted-foreground">{table.seats}</span>
        </>
      )}
    </button>
  );
}

function Legend() {
  return (
    <ul className="flex flex-wrap items-center gap-2.5 text-body-lg text-muted-foreground">
      {TABLE_STATES.map((s) => (
        <li key={s} className="flex items-center gap-1">
          <span
            aria-hidden
            className={cn('size-2.5 rounded-sm border-2', tableStateLook[s].swatch)}
          />
          {TABLE_STATE_LABELS[s]}
        </li>
      ))}
      <li className="flex items-center gap-1">
        <span aria-hidden className="size-2 rounded-full bg-success" />
        Food ready
      </li>
    </ul>
  );
}

interface OpenEntry {
  id: string;
  badge: string;
  state: TableState;
  title: string;
  detail: string;
  totalMinor: number;
  mark: FloorMark | undefined;
}

function MyTables({ entries, onOpen }: { entries: OpenEntry[]; onOpen: (id: string) => void }) {
  const total = entries.reduce((sum, e) => sum + e.totalMinor, 0);
  return (
    <>
      <div className="flex items-baseline justify-between">
        <h2 className="text-title font-semibold">My tables</h2>
        <span className="text-body-lg tabular-nums text-muted-foreground">
          {entries.length} open · {formatMoney(total)}
        </span>
      </div>
      <div className="grid min-h-0 flex-1 auto-rows-min grid-cols-1 gap-1.5 overflow-auto">
        {entries.length === 0 ? (
          <p className="text-body-lg text-muted-foreground">Nothing open yet.</p>
        ) : null}
        {entries.map((e) => (
          <button
            key={e.id}
            type="button"
            onClick={() => onOpen(e.id)}
            aria-label={`${e.badge}, ${e.title}`}
            className="flex items-center gap-1.5 rounded-lg border bg-background p-1.5 text-left transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <span
              className={cn(
                'flex h-5 min-w-5 max-w-10 shrink-0 items-center justify-center truncate rounded-md border-2 px-0.5 text-body-lg font-semibold',
                tableStateLook[e.state].box,
              )}
            >
              {e.badge}
            </span>
            <span className="min-w-0 flex-1 leading-tight">
              <span className="block truncate text-body-lg font-semibold">{e.title}</span>
              <span className="block text-body text-muted-foreground">{e.detail}</span>
              {e.mark ? (
                <span className="block text-body font-medium">{markText(e.mark)}</span>
              ) : null}
            </span>
            <span className="text-body-lg font-semibold tabular-nums">
              {formatMoney(e.totalMinor)}
            </span>
          </button>
        ))}
      </div>
    </>
  );
}

/** "2 ready to serve · the kitchen has a question". */
const markText = (m: FloorMark) =>
  [
    m.ready > 0 ? `${m.ready} ready to serve` : null,
    m.asks > 0 ? 'The kitchen has a question' : null,
  ]
    .filter(Boolean)
    .join(' · ');

const takeawayEntry = (o: Order, now: number, mark: FloorMark | undefined): OpenEntry => ({
  id: o.id,
  badge: 'TA',
  state: o.billRequestedAt ? 'bill' : o.pendingCount > 0 ? 'seated' : 'ordered',
  title: `Takeaway ${orderRef(o.orderNumber)}`,
  detail: `${o.pendingCount > 0 ? `${o.pendingCount} unsent · ` : ''}${minutesSince(o.openedAt, now)} min`,
  totalMinor: o.totalMinor,
  mark,
});

export function FloorScreen({
  device,
  me,
  onOpen,
  onClosedBills,
  onDrawer,
  onCashier,
  onChecks,
  onClock,
  onOnline,
  onTableOrders,
  onFailedPrints,
}: {
  device: PairedDevice['device'];
  me: Staff;
  onOpen: (orderId: string) => void;
  onClosedBills: () => void;
  onDrawer: () => void;
  onCashier: () => void;
  onChecks: () => void;
  onClock: () => void;
  onOnline: () => void;
  onTableOrders: () => void;
  onFailedPrints: () => void;
}) {
  const { online, relayDown } = useContext(ShellContext);
  const { feed } = useOnlineOrders();
  const { feed: tables } = useTableOrders();
  const { feed: kitchen } = useKitchen();
  const tablesWaiting = waiting(tables.list?.requests ?? []).length;
  const onlineWaiting = waiting(feed.list?.orders ?? []).length;
  const [floor, setFloor] = useState<Floor | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [area, setAreaState] = useState<string | null>(() =>
    sessionStorage.getItem('tably.floorArea'),
  );
  const setArea = (a: string) => {
    sessionStorage.setItem('tably.floorArea', a);
    setAreaState(a);
  };
  const [now, setNow] = useState(() => Date.now());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [picking, setPicking] = useState<FloorTable | 'takeaway' | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  const { pending } = useQueue();

  const load = useCallback(async () => {
    try {
      const f = await pos.floor(device.locationId);
      if (!alive.current) return;
      setFloor(f);
      setError(null);
      setNow(Date.now());
    } catch (e) {
      if (alive.current) setError(e instanceof ApiError ? e.message : 'Could not load the floor');
    }
  }, [device.locationId]);

  useEffect(() => {
    alive.current = true;
    const first = setTimeout(() => void load(), 0);
    const timer = setInterval(() => void load(), POLL_MS);
    return () => {
      alive.current = false;
      clearTimeout(first);
      clearInterval(timer);
    };
    // Also at once when the Relay answers a change made offline: a bill it did not give free is owed again.
  }, [load, pending]);

  const areas = [...new Set(floor?.tables.map((t) => t.area) ?? [])];
  const currentArea = area && areas.includes(area) ? area : (areas[0] ?? null);
  const shown = floor?.tables.filter((t) => t.area === currentArea) ?? [];
  const selected = shown.find((t) => t.id === selectedId && !t.order) ?? null;
  // The server says so; cut off from it, the day may have ended since its last answer.
  const drawer = floor?.drawer;
  const oldDrawer = drawer && (drawer.old || (relayDown && isOldDrawer(drawer, new Date(now))));
  // Without the Relay nobody can close that drawer: the notice stays, orders go on.
  const noNewOrders = !!oldDrawer && !relayDown;
  const toCheck = me.canCheckPayments ? (floor?.paymentsToCheck ?? 0) : 0;

  const mine: OpenEntry[] = [
    ...(floor?.tables ?? [])
      .filter((t) => t.order && isMine(t.order, me))
      .map((t) => {
        const o = t.order!;
        const state = tableState(o, now);
        return {
          id: o.id,
          badge: t.name,
          state,
          title: TABLE_STATE_LABELS[state],
          detail: `${o.covers} cover${o.covers === 1 ? '' : 's'} · ${minutesSince(o.openedAt, now)} min`,
          totalMinor: o.totalMinor,
          mark: kitchen.marks.get(o.id),
        };
      }),
    // Takeaways have no place on the plan, so every open one is listed here.
    ...(floor?.takeaways ?? []).map((o) => takeawayEntry(o, now, kitchen.marks.get(o.id))),
  ];

  const start = async (covers: number) => {
    if (!picking) return;
    setBusy(true);
    try {
      const order =
        picking === 'takeaway'
          ? await pos.openOrder({ locationId: device.locationId, type: 'takeaway', covers: 1 })
          : await pos.openOrder({
              locationId: device.locationId,
              type: 'dine_in',
              tableId: picking.id,
              covers,
            });
      setPicking(null);
      onOpen(order.id);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'TABLE_OCCUPIED') {
        const id = (e.details as { orderId?: string } | undefined)?.orderId;
        setPicking(null);
        if (id) onOpen(id);
        else void load();
      } else {
        setError(e instanceof ApiError ? e.message : 'Could not open the order');
        setPicking(null);
      }
    } finally {
      setBusy(false);
    }
  };

  const onTable = (t: FloorTable) => {
    if (t.order) onOpen(t.order.id);
    else setSelectedId(t.id === selectedId ? null : t.id);
  };

  return (
    <>
      <TopBar>
        {areas.length > 0 && currentArea ? (
          <SegmentedControl
            label="Areas"
            size="lg"
            value={currentArea}
            options={areas.map((a) => ({ value: a, label: a }))}
            onChange={setArea}
          />
        ) : null}
      </TopBar>
      {!online ? (
        <div
          role="alert"
          className="flex items-center gap-1.5 bg-warning-soft px-2 py-1.5 text-body-lg text-foreground"
        >
          <WifiOff className="size-2.5 shrink-0 text-warning" aria-hidden />
          The internet is down. Orders can’t be saved until the connection returns.
        </div>
      ) : null}
      {oldDrawer ? (
        <OldDrawerNotice day={drawer.day} offline={relayDown} onDrawer={onDrawer} />
      ) : null}
      <main className="grid min-h-0 flex-1 gap-2.5 p-2 lg:grid-cols-[minmax(0,1fr)_336px]">
        <div className="flex min-h-0 flex-col gap-1.5">
          <Legend />
          {error ? (
            <p role="alert" className="rounded-md bg-danger-soft px-1.5 py-1 text-danger">
              {error}
            </p>
          ) : null}
          <section
            aria-label="Floor plan"
            className="relative min-h-40 flex-1 rounded-lg border bg-surface bg-[radial-gradient(var(--tably-border)_1.5px,transparent_1.5px)] bg-size-[24px_24px]"
          >
            {floor === null ? (
              <p className="absolute inset-0 flex items-center justify-center text-body-lg text-muted-foreground">
                Loading…
              </p>
            ) : shown.length === 0 ? (
              <p className="absolute inset-0 flex items-center justify-center text-body-lg text-muted-foreground">
                No tables yet. Add them in HQ.
              </p>
            ) : (
              shown.map((t) => (
                <TableButton
                  key={t.id}
                  table={t}
                  now={now}
                  mark={t.order ? kitchen.marks.get(t.order.id) : undefined}
                  selected={t.id === selected?.id}
                  onClick={() => onTable(t)}
                />
              ))
            )}
          </section>
        </div>

        <aside aria-label="My tables" className="flex min-h-0 flex-col gap-1.5">
          <MyTables entries={mine} onOpen={onOpen} />
          <div className="grid grid-cols-2 gap-1">
            <Button
              variant="outline"
              size="lg"
              disabled={noNewOrders}
              onClick={() => setPicking('takeaway')}
            >
              <Plus aria-hidden /> Takeaway
            </Button>
            <Button variant="outline" size="lg" disabled={relayDown} onClick={onClosedBills}>
              <ReceiptText aria-hidden /> Closed bills
            </Button>
          </div>
          <div className={cn('grid gap-1', me.canSeeCashier && 'grid-cols-2')}>
            <Button variant="outline" size="lg" onClick={onDrawer}>
              <Wallet aria-hidden /> Cash drawer
            </Button>
            {me.canSeeCashier ? (
              <Button variant="outline" size="lg" disabled={relayDown} onClick={onCashier}>
                <Banknote aria-hidden /> Cashier
              </Button>
            ) : null}
          </div>
          {toCheck > 0 ? (
            <Button variant="outline" size="lg" disabled={relayDown} onClick={onChecks}>
              <ListChecks aria-hidden /> Check payments ({toCheck})
            </Button>
          ) : null}
          {kitchen.failedPrints ? (
            <Button
              variant="outline"
              size="lg"
              className="border-danger text-danger"
              disabled={relayDown}
              onClick={onFailedPrints}
            >
              <PrinterX aria-hidden /> Failed prints ({kitchen.failedPrints})
            </Button>
          ) : null}
          <Button variant="outline" size="lg" onClick={onClock}>
            <Clock aria-hidden /> Clock in / out
          </Button>
          {tables.list?.on || (tables.list?.requests.length ?? 0) > 0 ? (
            <Button
              variant={tablesWaiting > 0 ? 'primary' : 'outline'}
              size="lg"
              onClick={onTableOrders}
            >
              <QrCode aria-hidden /> Table orders
              {tablesWaiting > 0 ? ` (${tablesWaiting} waiting)` : ''}
              {tables.list?.pausedUntil ? ' · paused' : ''}
            </Button>
          ) : null}
          {feed.list?.storefront || (feed.list?.orders.length ?? 0) > 0 ? (
            <Button
              variant={onlineWaiting > 0 ? 'primary' : 'outline'}
              size="lg"
              onClick={onOnline}
            >
              <Globe aria-hidden /> Online orders
              {onlineWaiting > 0 ? ` (${onlineWaiting} waiting)` : ''}
              {feed.list?.pausedUntil ? ' · paused' : ''}
            </Button>
          ) : null}
          <Button
            size="lg"
            disabled={!selected || noNewOrders}
            onClick={() => selected && setPicking(selected)}
          >
            {selected ? `Open table ${selected.name}` : 'Choose a free table'}
          </Button>
        </aside>
      </main>

      <Modal open={picking !== null} onOpenChange={(o) => !o && setPicking(null)}>
        <ModalContent
          title={
            picking === 'takeaway' ? 'New takeaway order' : `Open table ${picking?.name ?? ''}`
          }
          description={picking === 'takeaway' ? undefined : 'How many guests?'}
        >
          {picking === 'takeaway' ? (
            <Button size="lg" disabled={busy} onClick={() => void start(1)}>
              <Plus aria-hidden /> Start order
            </Button>
          ) : (
            <div className="grid grid-cols-4 gap-1">
              {Array.from({ length: Math.max(8, picking?.seats ?? 8) }, (_, i) => i + 1).map(
                (n) => (
                  <Button
                    key={n}
                    size="lg"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void start(n)}
                  >
                    {n}
                  </Button>
                ),
              )}
            </div>
          )}
        </ModalContent>
      </Modal>
    </>
  );
}
