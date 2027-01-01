import {
  isOldDrawer,
  minutesSince,
  tableState,
  type Floor,
  type FloorTable,
  type Order,
  type PairedDevice,
  orderPlace,
} from '@tably/domain';
import { Button, cn, Modal, ModalContent } from '@tably/ui';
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
  type LucideIcon,
} from 'lucide-react';
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { ApiError } from './api';
import { isMine } from './bills';
import { OldDrawerNotice } from './cashier';
import { HeldBillsNotice } from './held-bills';
import { AreaTabs, RoomCard } from './floor-room';
import { useKitchen } from './kitchen-feed';
import { MyTables, type OpenGroup } from './my-tables';
import { pos, useQueue } from './offline';
import { useOnlineOrders, useTableOrders, waiting } from './online-feed';
import { orderRef, ShellContext, TopBar, type Staff } from './shell';

const POLL_MS = 8_000;

export const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });

/** One of the buttons under "My tables". */
function Action({
  icon: Icon,
  wide = false,
  loud = false,
  className,
  children,
  ...props
}: {
  icon: LucideIcon;
  /** A row of its own: its words are longer. */
  wide?: boolean;
  /** Somebody waits for it. */
  loud?: boolean;
  disabled?: boolean;
  className?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      variant={loud ? 'primary' : 'ghost'}
      size="touch"
      className={cn(wide && 'col-span-2', className)}
      {...props}
    >
      <Icon aria-hidden /> {children}
    </Button>
  );
}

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
  onHeldBills,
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
  onHeldBills: () => void;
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
  const shown = useMemo(
    () => floor?.tables.filter((t) => t.area === currentArea) ?? [],
    [floor, currentArea],
  );
  const selected = shown.find((t) => t.id === selectedId && !t.order) ?? null;
  // The server says so; cut off from it, the day may have ended since its last answer.
  const drawer = floor?.drawer;
  const oldDrawer = drawer && (drawer.old || (relayDown && isOldDrawer(drawer, new Date(now))));
  // Without the Relay nobody can close that drawer: the notice stays, orders go on.
  const noNewOrders = !!oldDrawer && !relayDown;
  const toCheck = me.canCheckPayments ? (floor?.paymentsToCheck ?? 0) : 0;

  const withoutTable = (type: Order['type']) =>
    (floor?.takeaways ?? [])
      .filter((o) => o.type === type)
      .map((o) => ({
        id: o.id,
        title: `${orderPlace(o)} ${orderRef(o.orderNumber)}`,
        detail: [
          o.delivery?.name,
          o.pendingCount > 0 ? `${o.pendingCount} unsent` : null,
          `${minutesSince(o.openedAt, now)} min`,
        ]
          .filter(Boolean)
          .join(' · '),
        totalMinor: o.totalMinor,
        state: o.billRequestedAt ? ('bill' as const) : null,
        mark: kitchen.marks.get(o.id),
      }));
  const mine: OpenGroup[] = [
    {
      title: 'Dine-in',
      entries: (floor?.tables ?? [])
        .filter((t) => t.order && isMine(t.order, me))
        .map((t) => {
          const o = t.order!;
          return {
            id: o.id,
            title: `Table ${t.name}`,
            detail: `${o.covers} cover${o.covers === 1 ? '' : 's'} · ${minutesSince(o.openedAt, now)} min`,
            totalMinor: o.totalMinor,
            state: tableState(o, now),
            mark: kitchen.marks.get(o.id),
          };
        }),
    },
    {
      // They have no place on the plan, so every open one is listed here.
      title: 'Takeaway',
      entries: withoutTable('takeaway'),
    },
    { title: 'Delivery', entries: withoutTable('delivery') },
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
      <TopBar tab="floor" />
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
      <HeldBillsNotice held={floor?.heldBills} offline={relayDown} onOpen={onHeldBills} />
      {/* Below 1024px the page scrolls and the buttons stand at the bottom of the screen. */}
      <main className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3 max-lg:gap-2 max-lg:px-2 max-lg:pt-2 max-lg:pb-26 [@media(max-height:859px)]:gap-1.5 [@media(max-height:859px)]:py-2 [@media(max-height:859px)]:max-lg:pb-26">
        <div className="shrink-0">
          <h1 className="text-[32px] leading-5 font-bold [@media(max-height:859px)]:text-[24px] [@media(max-height:859px)]:leading-4">
            Floor plan
          </h1>
          <p className="mt-0.5 text-body text-muted-foreground [@media(max-height:859px)]:hidden">
            Find a table, check its status, or start a takeaway.
          </p>
        </div>
        {error ? (
          <p role="alert" className="rounded-md bg-danger-soft px-1.5 py-1 text-danger">
            {error}
          </p>
        ) : null}
        <div className="grid min-h-0 flex-1 gap-3 max-lg:flex-none max-lg:gap-2 lg:grid-cols-[minmax(0,1fr)_320px] xl:grid-cols-[minmax(0,1fr)_376px]">
          <div className="flex min-h-0 min-w-0 flex-col gap-2 [@media(max-height:859px)]:gap-1.5">
            {currentArea ? (
              <>
                <AreaTabs areas={areas} value={currentArea} onChange={setArea} />
                <RoomCard
                  // Another area starts at the top of its plan.
                  key={currentArea}
                  area={currentArea}
                  number={areas.indexOf(currentArea) + 1}
                  of={areas.length}
                  tables={shown}
                  room={floor?.rooms?.find((r) => r.area === currentArea)}
                  locationName={device.locationName}
                  now={now}
                  marks={kitchen.marks}
                  selectedId={selected?.id ?? null}
                  onTable={onTable}
                />
              </>
            ) : (
              <p className="flex min-h-40 flex-1 items-center justify-center rounded-xl border bg-surface text-body-lg text-muted-foreground">
                {floor === null ? 'Loading…' : 'No tables yet. Add them in HQ.'}
              </p>
            )}
          </div>

          <aside
            aria-label="My tables"
            className="flex min-h-0 flex-col gap-1.5 rounded-xl border bg-surface p-2"
          >
            <MyTables groups={mine} onOpen={onOpen} />
            <div className="grid grid-cols-2 gap-x-0.5 rounded-lg bg-background p-1 max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:z-10 max-lg:grid-cols-5 max-lg:rounded-none max-lg:border-t max-lg:bg-surface">
              <Button
                size="lg"
                className="col-span-full mb-1"
                disabled={!selected || noNewOrders}
                onClick={() => selected && setPicking(selected)}
              >
                {selected ? `Open table ${selected.name}` : 'Choose a free table'}
              </Button>
              <Action icon={Plus} disabled={noNewOrders} onClick={() => setPicking('takeaway')}>
                Takeaway
              </Action>
              <Action icon={ReceiptText} disabled={relayDown} onClick={onClosedBills}>
                Closed bills
              </Action>
              <Action icon={Wallet} onClick={onDrawer}>
                Cash drawer
              </Action>
              {me.canSeeCashier ? (
                <Action icon={Banknote} disabled={relayDown} onClick={onCashier}>
                  Cashier
                </Action>
              ) : null}
              <Action
                icon={Clock}
                // Alone on its row, as on the design.
                className={cn(me.canSeeCashier && 'lg:col-span-2')}
                onClick={onClock}
              >
                Clock in / out
              </Action>
              {tables.list?.on || (tables.list?.requests.length ?? 0) > 0 ? (
                <Action icon={QrCode} wide loud={tablesWaiting > 0} onClick={onTableOrders}>
                  Table orders
                  {tablesWaiting > 0 ? ` (${tablesWaiting} waiting)` : ''}
                  {tables.list?.pausedUntil ? ' · paused' : ''}
                </Action>
              ) : null}
              {feed.list?.storefront || (feed.list?.orders.length ?? 0) > 0 ? (
                <Action icon={Globe} wide loud={onlineWaiting > 0} onClick={onOnline}>
                  Online orders
                  {onlineWaiting > 0 ? ` (${onlineWaiting} waiting)` : ''}
                  {feed.list?.pausedUntil ? ' · paused' : ''}
                </Action>
              ) : null}
              {toCheck > 0 ? (
                <Action icon={ListChecks} wide disabled={relayDown} onClick={onChecks}>
                  Check payments ({toCheck})
                </Action>
              ) : null}
              {kitchen.failedPrints ? (
                <Action
                  icon={PrinterX}
                  wide
                  className="text-danger"
                  disabled={relayDown}
                  onClick={onFailedPrints}
                >
                  Failed prints ({kitchen.failedPrints})
                </Action>
              ) : null}
            </div>
          </aside>
        </div>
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
