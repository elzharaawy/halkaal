import {
  chargedQuantity,
  COMP_REASONS,
  compedQuantity,
  VOID_REASONS,
  courseName,
  isBillHeld,
  KITCHEN_STATE_LABEL,
  kitchenStateOf,
  openAskOf,
  type Order,
  type OrderLine,
  type PairedDevice,
  type PosMenu,
  orderPlace,
  typedPhoneLabel,
} from '@tably/domain';
import { Button, cn, kitchenStateTone, StatusPill } from '@tably/ui';
import { Check, ChevronLeft, RotateCcw } from 'lucide-react';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, relayLink } from './api';
import { ApprovalDialog } from './approval';
import { lockedBy, unlocks, useUnlocks } from './bills';
import { DeliveryDialog } from './delivery';
import { AppliedDiscounts, DiscountDialog } from './discount';
import { CustomerDialog } from './guest-credit';
import { clock } from './floor';
import { AskBox, useCutOff, waitTone } from './kitchen-alerts';
import { approvalText, useKitchen, waitOf, withKitchen } from './kitchen-feed';
import { MenuPanel, type Chosen } from './menu-panel';
import { MoveBillDialog, UnlockDialog } from './move-bill';
import { pos, useQueue } from './offline';
import { ONLINE_POLL_MS, useOnlineOrders } from './online-feed';
import {
  FINGER,
  LineDetails,
  LineDialog,
  OFF,
  rowProps,
  Stepper,
  Tag,
  TOOL,
  Totals,
  useShowNew,
} from './order-parts';
import { photos } from './photos';
import { PrintAgainDialog } from './print-again';
import { formatMoney } from './selection';
import { orderRef, shortName, ShellContext, TopBar, type Staff } from './shell';

/** How often an open order looks for items sold out or back on sale. */
const MENU_POLL_MS = 15_000;

/** Two in a row, one with longer words on its own. */
const HALF = cn(TOOL, 'basis-[45%]');
const HINT = 'rounded-lg bg-muted p-1.5 text-body text-muted-foreground';

const LINE_TAG = {
  pending: { tone: 'plain', label: 'Not sent' },
  sent: { tone: 'primary', label: 'Sent' },
  void: { tone: 'danger', label: 'Void' },
} as const;

function LineRow({
  line,
  now,
  disabled,
  quiet,
  canTakeOff,
  onClick,
  onServe,
  onTakeOff,
  onKeep,
}: {
  line: OrderLine;
  now: number;
  /** Another waiter's bill, or one on hold: to look at only. What is said to the kitchen changes nothing on it, so that stays open. */
  disabled: boolean;
  /** The kitchen's buttons are off. */
  quiet: boolean;
  canTakeOff: boolean;
  onClick: () => void;
  onServe: (served: boolean) => void;
  onTakeOff: () => void;
  onKeep: () => void;
}) {
  const void_ = line.status === 'void';
  const kitchen = line.status === 'sent' ? kitchenStateOf(line) : null;
  const tag = kitchen
    ? {
        tone:
          kitchen.state === 'ready' && kitchen.at
            ? waitTone[waitOf(kitchen.at, now)]
            : kitchenStateTone[kitchen.state],
        label: KITCHEN_STATE_LABEL[kitchen.state],
      }
    : LINE_TAG[line.status];
  const free = void_ ? 0 : compedQuantity(line);
  const ready = kitchen?.state === 'ready';
  const served = kitchen?.state === 'served';
  return (
    <li className="border-b" {...rowProps(line.id)}>
      {/* The button for the kitchen stands under the price, beside what opens the line. */}
      <div className="relative">
        <button
          type="button"
          disabled={disabled}
          onClick={onClick}
          className={cn(
            'flex min-h-9 w-full gap-1 px-2 py-1.5 text-left text-body transition-colors enabled:hover:bg-muted',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary',
            line.status === 'pending' && 'bg-primary-soft',
            void_ && 'opacity-60',
            (ready || served) && 'min-h-10.5',
          )}
        >
          <span className="min-w-2 shrink-0 text-muted-foreground tabular-nums">
            {line.quantity}×
          </span>
          <LineDetails line={line}>
            {line.status === 'void' && line.voidReason ? (
              <span className="text-body text-muted-foreground">
                Void: {line.voidReason}
                {approvalText({
                  approvedByName: line.voidApprovedByName,
                  askedByName: line.voidAskedByName,
                })}
              </span>
            ) : null}
            {free > 0
              ? line.comps?.map((c, i) => (
                  <span key={i} className="text-body text-muted-foreground">
                    Free: {c.reason}
                    {c.approvedByName ? ` · approved by ${c.approvedByName}` : ''}
                  </span>
                ))
              : null}
            <span className="flex flex-wrap items-center gap-0.5">
              <Tag tone={tag.tone}>
                {tag.label}
                {kitchen?.at ? ` ${clock(kitchen.at)}` : ''}
              </Tag>
              {free > 0 ? (
                <Tag tone="success">
                  {free === line.quantity ? 'Complimentary' : `${free} complimentary`}
                </Tag>
              ) : null}
              {line.seat ? <Tag tone="neutral">Seat {line.seat}</Tag> : null}
            </span>
          </LineDetails>
          <span
            className={cn(
              'shrink-0 text-right font-medium tabular-nums',
              void_ && 'line-through',
              served && 'min-w-5',
              ready && 'min-w-9',
            )}
          >
            {formatMoney(line.netMinor + (line.discountMinor ?? 0))}
          </span>
        </button>
        {ready ? (
          <Button
            className={cn(FINGER, 'absolute right-2 top-4 px-1.5')}
            disabled={quiet}
            onClick={() => onServe(true)}
            aria-label={`Served: ${line.name}`}
          >
            Served
          </Button>
        ) : null}
        {served ? (
          <Button
            variant="ghost"
            className="absolute right-1.25 top-3.25 size-6 px-0 [&_svg]:size-3"
            disabled={quiet}
            onClick={() => onServe(false)}
            aria-label={`Not served after all: ${line.name}`}
            title="Not served after all"
          >
            <RotateCcw aria-hidden />
          </Button>
        ) : null}
      </div>
      {line.status === 'sent' && openAskOf(line) ? (
        <AskBox
          line={line}
          canTakeOff={canTakeOff}
          disabled={quiet}
          onTakeOff={onTakeOff}
          onKeep={onKeep}
        />
      ) : null}
    </li>
  );
}

/** Give an item, some of it, or the whole bill free: a reason, and a manager's PIN when needed. */
function CompDialog({
  line,
  order,
  canComp,
  offline,
  onClose,
  onGive,
}: {
  /** Null: the whole bill. */
  line: OrderLine | null;
  order: Order;
  canComp: boolean;
  offline: boolean;
  onClose: () => void;
  onGive: (given: Omit<Parameters<typeof pos.comp>[1], 'version'>, what: string) => Promise<void>;
}) {
  const left = line ? chargedQuantity(line) : 0;
  const [quantity, setQuantity] = useState(left);
  const what = line ? `${quantity}× ${line.name}` : 'the whole bill';
  return (
    <ApprovalDialog
      title={`Give ${what} free (${formatMoney(line ? line.unitPriceMinor * quantity : order.subtotalMinor)})`}
      description={
        line
          ? 'before tax'
          : offline
            ? 'before tax · the bill closes once the PIN is checked'
            : 'before tax · the bill closes with nothing to pay'
      }
      reasons={COMP_REASONS}
      needsApproval={!canComp || offline}
      offline={offline}
      destructive={false}
      confirmLabel={canComp && !offline ? 'Give free' : 'Approve and give free'}
      note="Nothing is charged and no sales tax is due on it. The ingredients still leave stock, as a complimentary cost, and it is reported with this reason and who gave it."
      onClose={onClose}
      onConfirm={(reason, approval, commandId) =>
        onGive(
          {
            lines: line ? [{ lineId: line.id, quantity }] : undefined,
            reason,
            label: `Give ${what} free${order.tableName ? `, table ${order.tableName}` : ''}`,
            approval: approval ?? null,
            commandId,
          },
          what,
        )
      }
    >
      {left > 1 ? (
        <div className="flex items-center gap-1 pb-1">
          <span className="text-title-sm font-semibold">How many</span>
          {Array.from({ length: Math.min(left, 6) }, (_, i) => (i === 5 ? left : i + 1)).map(
            (n) => (
              <Button
                key={n}
                variant={n === quantity ? 'primary' : 'outline'}
                aria-pressed={n === quantity}
                aria-label={`${n} free`}
                onClick={() => setQuantity(n)}
              >
                {n}
              </Button>
            ),
          )}
        </div>
      ) : null}
    </ApprovalDialog>
  );
}

export function OrderScreen({
  orderId,
  device,
  me,
  onBack,
  onOpen,
  onPay,
  onSplit,
  onPrintBill,
}: {
  orderId: string;
  device: PairedDevice['device'];
  me: Staff;
  onBack: () => void;
  /** Another bill: this one was joined into it. */
  onOpen: (orderId: string) => void;
  onPay: () => void;
  onSplit: () => void;
  onPrintBill: () => void;
}) {
  const [order, setOrder] = useState<Order | null>(null);
  const [menu, setMenu] = useState<PosMenu | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [voiding, setVoiding] = useState<string | null>(null);
  /** The line being given free, or the whole bill. */
  const [comping, setComping] = useState<string | 'bill' | null>(null);
  const [reprinting, setReprinting] = useState<string | null>(null);
  const [discounting, setDiscounting] = useState(false);
  const [naming, setNaming] = useState(false);
  const [addressing, setAddressing] = useState(false);
  const [moving, setMoving] = useState(false);
  /** Asking for a manager's PIN to change another waiter's bill. */
  const [unlocking, setUnlocking] = useState(false);
  const opened = useUnlocks();
  const { feed: kitchen } = useKitchen();
  const cutOff = useCutOff();
  /** Raised with every change made here: an answer asked for before it is older than what is on the screen. */
  const changes = useRef(0);
  const { feed } = useOnlineOrders();
  const { relayDown, online } = useContext(ShellContext);
  /** It was on hold while it was open here: say what became of it when it is closed after that. */
  const [wasHeld, setWasHeld] = useState(false);
  const queue = useQueue();
  // Changes made offline are not on the Relay yet: the bill cannot be paid, and when they have all gone
  // out this tablet takes the Relay's copy of the order again (its version, numbers and kitchen tickets).
  const unsynced = queue.orderIds.includes(orderId);
  const unchecked = queue.unchecked.includes(orderId);
  const wasUnsynced = useRef(false);
  useEffect(() => {
    if (unsynced) {
      wasUnsynced.current = true;
      return;
    }
    if (!wasUnsynced.current) return;
    wasUnsynced.current = false;
    void pos.order(orderId).then(
      // A bill given free offline is closed by the Relay once the PIN was right.
      (o) => (o.status === 'open' ? setOrder(o) : onBack()),
      () => undefined,
    );
  }, [unsynced, orderId, onBack]);

  useEffect(() => {
    let alive = true;
    Promise.all([pos.order(orderId), pos.menu(device.locationId)]).then(
      ([o, m]) => {
        if (!alive) return;
        setOrder(o);
        setMenu(m);
        if (o.hold) setWasHeld(true);
      },
      (e) => alive && setError(e instanceof ApiError ? e.message : 'Could not load the order'),
    );
    return () => {
      alive = false;
    };
  }, [orderId, device.locationId]);

  // Its photos come in behind it; the cards do not wait.
  useEffect(() => {
    if (menu) void photos.menu(menu);
  }, [menu]);

  // An item sold out (or back) in HQ or the kitchen while this order is open; offline, the menu stays as it is.
  const refreshMenu = useCallback(
    () => pos.menu(device.locationId).then(setMenu, () => undefined),
    [device.locationId],
  );
  useEffect(() => {
    const timer = setInterval(() => void refreshMenu(), MENU_POLL_MS);
    return () => clearInterval(timer);
  }, [refreshMenu]);

  // How far the kitchen is. Only that: the bill stays the copy on the screen, with its version. One on hold is shown as the
  // Relay has it each time: it may change there, and is free again by itself.
  const listening = order !== null && !busy && (unsynced || cutOff === null);
  useEffect(() => {
    if (!listening) return;
    const timer = setInterval(() => {
      const before = changes.current;
      void pos.order(orderId).then(
        (now) => {
          if (before !== changes.current) return;
          if (now.hold) setWasHeld(true);
          setOrder((mine) => mine && (mine.hold || now.hold ? now : withKitchen(mine, now)));
        },
        () => undefined, // next time
      );
    }, ONLINE_POLL_MS);
    return () => clearInterval(timer);
  }, [listening, orderId]);

  /** Run a change against the current version; recover cleanly when another device got there first. */
  const run = useCallback(
    async (change: (version: number) => Promise<Order>, done?: string) => {
      if (!order) return;
      changes.current += 1;
      setBusy(true);
      setError(null);
      setInfo(null);
      try {
        setOrder(await change(order.version));
        if (done) setInfo(done);
      } catch (e) {
        if (e instanceof ApiError && (e.code === 'VERSION_CONFLICT' || e.code === 'LINE_SENT')) {
          setOrder(await pos.order(orderId).catch(() => order));
          setError(
            'This order was changed on another device. It has been refreshed; please try again.',
          );
        } else if (e instanceof ApiError && e.code === 'ORDER_CLOSED') {
          // Joined into another bill on another tablet: say which one instead of closing without a word.
          const now = await pos.order(orderId).catch(() => null);
          if (now?.mergedInto) setOrder(now);
          else onBack();
        } else if (e instanceof ApiError && isBillHeld(e.code)) {
          // The note on the bill says why.
          setWasHeld(true);
          setOrder(await pos.order(orderId).catch(() => order));
        } else if (e instanceof ApiError && e.code === 'NOT_YOUR_BILL') {
          // Handed over, protected since, or the time a PIN opened it for is over.
          unlocks.remove(me.membershipId, orderId);
          setOrder(await pos.order(orderId).catch(() => order));
          await refreshMenu();
          setError(e.message);
        } else {
          setError(e instanceof ApiError ? e.message : 'Something went wrong');
          void refreshMenu();
        }
      } finally {
        setBusy(false);
      }
    },
    [order, orderId, onBack, refreshMenu, me.membershipId],
  );

  const lineIds = useMemo(() => order?.lines.map((l) => l.id) ?? null, [order]);
  useShowNew(lineIds);
  const byCourse = useMemo(() => {
    const groups = new Map<number, OrderLine[]>();
    for (const l of order?.lines ?? []) groups.set(l.course, [...(groups.get(l.course) ?? []), l]);
    return [...groups.entries()].sort(([a], [b]) => a - b);
  }, [order]);

  if (!order || !menu) {
    return (
      <>
        <TopBar tab="order" />
        <main className="m-auto flex flex-col items-center gap-1 text-body-lg">
          {error ? (
            <p role="alert" className="text-danger">
              {error}
            </p>
          ) : (
            <p className="text-muted-foreground">Loading…</p>
          )}
          {error ? <Button onClick={onBack}>Back to the floor</Button> : null}
        </main>
      </>
    );
  }

  if (order.mergedInto) {
    const { orderId: into, orderNumber } = order.mergedInto;
    return (
      <>
        <TopBar tab="order" />
        <main className="m-auto flex max-w-60 flex-col items-center gap-2 text-center text-body-lg">
          <h1 className="text-title font-semibold">
            Bill {orderRef(order.orderNumber)} was joined into {orderRef(orderNumber)}
          </h1>
          <p className="text-muted-foreground">
            Everything on it is there now. If you just added something here, add it there.
          </p>
          <div className="flex gap-1">
            <Button variant="outline" size="lg" onClick={onBack}>
              Back to the floor
            </Button>
            <Button size="lg" onClick={() => onOpen(into)}>
              Open {orderRef(orderNumber)}
            </Button>
          </div>
        </main>
      </>
    );
  }

  if (wasHeld && !order.hold && order.status !== 'open') {
    return (
      <>
        <TopBar tab="order" />
        <main className="m-auto flex max-w-60 flex-col items-center gap-2 text-center text-body-lg">
          <h1 className="text-title font-semibold">
            Bill {orderRef(order.orderNumber)} is {order.status === 'paid' ? 'paid' : 'cancelled'}
          </h1>
          <p className="text-muted-foreground">
            {order.status === 'paid'
              ? 'Tably has it as paid, so there is nothing left to pay. It is under Closed bills.'
              : 'Tably has it as cancelled.'}
          </p>
          <Button size="lg" onClick={onBack}>
            Back to the floor
          </Button>
        </main>
      </>
    );
  }

  /** Whose bill it is, when this person may only look at it. */
  const waiter = lockedBy(order, {
    menu,
    me,
    online: (feed.list?.orders ?? []).some((o) => o.orderId === order.id),
    open: opened,
  });
  /** Nothing on the bill can be changed now. */
  const held = order.hold ?? null;
  const off = busy || waiter !== null || held !== null;

  /** Something said to the kitchen: the bill and its version stay as they are. */
  const say = async (work: () => Promise<Order>, done: string) => {
    changes.current += 1;
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const now = await work();
      setOrder((mine) => mine && withKitchen(mine, now));
      setInfo(done);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
      // Somebody else was first: show what it is now.
      const now = await pos.order(orderId).catch(() => null);
      if (now) setOrder((mine) => mine && withKitchen(mine, now));
    } finally {
      setBusy(false);
      void kitchen.reload();
    }
  };
  /** The kitchen cannot make it: the void that exists, on its word. */
  const takeOff = (line: OrderLine) =>
    run(async (version) => {
      try {
        return await api.voidLine(order.id, line.id, { version, askId: openAskOf(line)!.id });
      } catch (e) {
        if (e instanceof ApiError && e.code === 'BELOW_PAID')
          throw new ApiError(
            e.status,
            e.code,
            `Part of this bill is paid already, so ${line.name} can’t be taken off it. A refund is needed: take the rest first, then give the money back under Closed bills.`,
          );
        throw e;
      } finally {
        void kitchen.reload();
      }
    }, `Took ${line.name} off the bill`);

  const add = ({ item, optionIds, ...how }: Chosen) =>
    void run((version) =>
      pos.addLine(order.id, {
        version,
        menuItemId: item.id,
        modifierOptionIds: optionIds,
        ...how,
      }),
    );

  const editLine = order.lines.find((l) => l.id === editing) ?? null;
  const voidLine = order.lines.find((l) => l.id === voiding) ?? null;
  const reprintLine = order.lines.find((l) => l.id === reprinting) ?? null;
  const compLine = order.lines.find((l) => l.id === comping) ?? null;
  const billable = order.lines.some((l) => l.status === 'sent');
  const covers = order.covers;
  const title = orderPlace(order);
  const hasSent = order.lines.some((l) => l.status === 'sent');

  const readyLines = order.lines.filter(
    (l) => l.status === 'sent' && kitchenStateOf(l).state === 'ready',
  );
  const readyCount = readyLines.reduce((n, l) => n + l.quantity, 0);
  const quiet = busy || unsynced || cutOff !== null || held?.why === 'compare';

  const dineIn = order.type === 'dine_in';
  const stationName = (id: string | null | undefined) =>
    menu.stations.find((st) => st.id === id)?.name ?? null;

  return (
    <>
      <TopBar tab="order" />
      <main className="flex min-h-0 flex-1 gap-3 px-4 py-3 max-xl:gap-2 max-xl:px-3 max-lg:p-2 [@media(max-height:859px)]:py-2">
        <aside
          aria-label="Order"
          className="flex w-50 shrink-0 flex-col overflow-y-auto rounded-xl border bg-surface max-xl:w-44 max-lg:w-40"
        >
          <div className="flex min-h-11 shrink-0 items-center gap-1.5 border-b px-2 py-1 [@media(max-height:859px)]:min-h-8">
            <Button
              variant="outline"
              className="size-6 bg-background px-0 [&_svg]:size-3"
              aria-label="Floor"
              onClick={onBack}
            >
              <ChevronLeft aria-hidden />
            </Button>
            <div className="min-w-0 flex-1">
              <h1 className="truncate text-[24px] leading-4 font-semibold">{title}</h1>
              <p className="truncate text-body text-muted-foreground">
                {orderRef(order.orderNumber)}
                {order.serverName || order.openedByName
                  ? ` · ${shortName(order.serverName ?? order.openedByName!)}`
                  : ''}{' '}
                · {clock(order.openedAt)}
              </p>
            </div>
            {held ? (
              <StatusPill tone="warning">On hold</StatusPill>
            ) : order.billRequestedAt ? (
              <StatusPill tone="warning">Bill requested</StatusPill>
            ) : (
              <StatusPill tone="info">Open</StatusPill>
            )}
          </div>
          {held ? (
            <div role="note" className="border-b bg-warning-soft px-2 py-1 text-body">
              <p className="text-title-sm font-semibold">
                {held.why === 'compare'
                  ? 'Not compared with Tably yet'
                  : 'Nobody can change this bill'}
              </p>
              <p>{held.message}</p>
            </div>
          ) : waiter ? (
            <div role="note" className="flex items-center gap-1 border-b bg-warning-soft px-2 py-1">
              <div className="min-w-0 flex-1">
                <p className="text-title-sm font-semibold">{shortName(waiter)}&rsquo;s bill</p>
                <p className="text-body">
                  Look and print only. A manager&rsquo;s PIN lets you change it.
                </p>
              </div>
              <Button
                variant="outline"
                disabled={relayDown || unsynced || !online}
                onClick={() => setUnlocking(true)}
              >
                Change bill
              </Button>
            </div>
          ) : null}
          {/* One row on a low screen: the items need the room. */}
          <div className="shrink-0 divide-y border-b [@media(max-height:859px)]:flex [@media(max-height:859px)]:divide-x [@media(max-height:859px)]:divide-y-0">
            <div className="flex min-h-9 min-w-0 flex-1 items-center justify-between gap-1 px-2 [@media(max-height:859px)]:min-h-7">
              <span className="shrink-0 text-body font-medium">Customer</span>
              <Button
                variant="secondary"
                className={cn(
                  FINGER,
                  'h-5 min-w-0 shrink rounded-lg bg-primary-soft px-1.5 text-primary hover:bg-primary-soft/70',
                )}
                disabled={off || !online}
                aria-label={`Customer: ${order.customerName ?? (order.customerId ? 'Added' : 'Add')}`}
                onClick={() => setNaming(true)}
              >
                <span className="truncate">
                  {order.customerName ?? (order.customerId ? 'Added' : 'Add')}
                </span>
              </Button>
            </div>
            {dineIn ? (
              <div className="flex min-h-8 shrink-0 items-center justify-between gap-1 px-2">
                <span className="text-body font-medium">Covers</span>
                <Stepper
                  small
                  label="Covers"
                  names={['Fewer guests', 'More guests']}
                  value={covers}
                  max={100}
                  disabled={off}
                  onChange={(n) =>
                    void run((v) => pos.updateOrder(order.id, { version: v, covers: n }))
                  }
                />
              </div>
            ) : null}
          </div>
          {order.type === 'delivery' ? (
            <div
              role="group"
              aria-label="Deliver to"
              className="flex shrink-0 items-start gap-1 border-b px-2 py-1"
            >
              <p className="min-w-0 flex-1 overflow-y-auto text-body max-h-17">
                <span aria-hidden className="block text-caption text-muted-foreground">
                  Deliver to
                </span>
                {order.delivery ? (
                  <>
                    <span className="block font-semibold break-words">{order.delivery.name}</span>
                    <span className="block">{typedPhoneLabel(order.delivery.phone)}</span>
                    <span className="block break-words whitespace-pre-line text-muted-foreground">
                      {order.delivery.address}
                    </span>
                  </>
                ) : (
                  <span className="text-muted-foreground">
                    The guest&rsquo;s details were deleted.
                  </span>
                )}
              </p>
              {order.delivery ? (
                <Button
                  variant="secondary"
                  className={cn(
                    FINGER,
                    'h-5 shrink-0 rounded-lg bg-primary-soft px-1.5 text-primary hover:bg-primary-soft/70',
                  )}
                  aria-label="Change where it goes"
                  disabled={off || !online}
                  onClick={() => setAddressing(true)}
                >
                  Change
                </Button>
              ) : null}
            </div>
          ) : null}

          {readyLines.length > 1 ? (
            <div className="flex shrink-0 items-center justify-between gap-1 border-b bg-success-soft px-2 py-1 text-body">
              <strong>{readyCount} ready to serve</strong>
              <Button
                className={cn(FINGER, 'px-1.5')}
                disabled={quiet}
                onClick={() =>
                  void say(
                    () => api.serve(order.id, { served: true }),
                    'Everything ready is served',
                  )
                }
              >
                <Check aria-hidden /> All served
              </Button>
            </div>
          ) : null}
          {cutOff && hasSent ? (
            <p className="border-b bg-warning-soft px-2 py-1 text-body">{cutOff} </p>
          ) : null}

          <div className="min-h-18 flex-1 overflow-auto" aria-label="Order lines">
            {order.lines.length === 0 ? (
              <p className="p-2 text-center text-body text-muted-foreground">
                Tap an item to add it.
              </p>
            ) : null}
            {byCourse.map(([c, lines]) => (
              <section key={c} aria-label={courseName(menu.courseNames, c)}>
                {byCourse.length > 1 ? (
                  <h2 className="bg-background px-2 py-0.5 text-caption font-semibold uppercase tracking-wide text-muted-foreground">
                    {courseName(menu.courseNames, c)}
                  </h2>
                ) : null}
                <ul>
                  {lines.map((l) => (
                    <LineRow
                      key={l.id}
                      line={l}
                      now={kitchen.now || Date.now()}
                      disabled={waiter !== null || held !== null}
                      quiet={quiet}
                      canTakeOff={waiter === null && held === null}
                      onClick={() => setEditing(l.id)}
                      onServe={(served) =>
                        void say(
                          () => api.serve(order.id, { served, lineIds: [l.id] }),
                          served ? `Served ${l.name}` : `${l.name} still has to be served`,
                        )
                      }
                      onTakeOff={() => void takeOff(l)}
                      onKeep={() =>
                        void say(
                          () => api.keep(order.id, l.id, openAskOf(l)!.id),
                          `Told the kitchen to make ${l.name}`,
                        )
                      }
                    />
                  ))}
                </ul>
              </section>
            ))}
          </div>

          <div className="grid shrink-0 gap-1.5 border-t p-2">
            {error ? (
              <p role="alert" className="rounded-md bg-danger-soft px-1.5 py-1 text-danger">
                {error}
              </p>
            ) : null}
            {info ? (
              <p role="status" className="text-body text-success">
                {info}
              </p>
            ) : null}
            <Totals
              order={order}
              discounts={
                <AppliedDiscounts
                  order={order}
                  busy={off}
                  onRemove={(lineId, label) =>
                    void run((v) => pos.undiscount(order.id, lineId, v), `Took ${label} off again`)
                  }
                />
              }
            >
              {order.paidMinor > 0 ? (
                <>
                  <dt className="text-success">Paid</dt>
                  <dd className="text-right text-success">{formatMoney(order.paidMinor)}</dd>
                  <dt className="font-semibold">Left to pay</dt>
                  <dd className="text-right font-semibold">{formatMoney(order.balanceMinor)}</dd>
                </>
              ) : null}
            </Totals>
            {order.balanceMinor > 0 ? (
              <div className="flex flex-wrap gap-x-1 gap-y-1.5">
                <Button
                  variant="outline"
                  className={TOOL}
                  disabled={off || !hasSent}
                  onClick={() => setDiscounting(true)}
                >
                  Discount
                </Button>
                <Button
                  variant="outline"
                  className={TOOL}
                  disabled={off || order.pendingCount > 0 || relayDown || unsynced}
                  onClick={onSplit}
                >
                  Split bill
                </Button>
                <Button
                  variant="outline"
                  className={TOOL}
                  disabled={
                    busy || held !== null || order.pendingCount > 0 || relayDown || unsynced
                  }
                  onClick={onPrintBill}
                >
                  Print bill
                </Button>
              </div>
            ) : null}
            <div className="flex gap-1">
              <Button
                size="lg"
                className={cn(
                  OFF,
                  'min-w-0 flex-1 rounded-lg px-1 text-body-lg max-lg:text-body-sm',
                )}
                variant={order.pendingCount > 0 ? 'primary' : 'outline'}
                disabled={off || order.pendingCount === 0}
                onClick={() =>
                  void run(
                    async (v) => (await pos.send(order.id, v)).order,
                    `Sent ${order.pendingCount} item${order.pendingCount === 1 ? '' : 's'} to the kitchen`,
                  )
                }
              >
                Send to kitchen
                {order.pendingCount > 0 ? ` (${order.pendingCount})` : ''}
              </Button>
              {order.balanceMinor > 0 ? (
                <Button
                  size="lg"
                  className={cn(
                    OFF,
                    'min-w-0 flex-1 rounded-lg px-1 text-body-lg max-lg:text-body-sm',
                  )}
                  disabled={
                    off || order.pendingCount > 0 || relayDown || unsynced || !me.canTakePayments
                  }
                  title={me.canTakePayments ? undefined : 'Your role does not take payments'}
                  onClick={onPay}
                >
                  Pay {formatMoney(order.balanceMinor)}
                </Button>
              ) : null}
            </div>
            {order.balanceMinor === 0 && billable && order.pendingCount === 0 ? (
              <Button
                size="lg"
                className="rounded-lg"
                disabled={off || unchecked}
                onClick={() =>
                  void run(async (v) => {
                    const closed = await pos.closeFree(order.id, v);
                    onBack();
                    return closed;
                  })
                }
              >
                <Check aria-hidden /> Close bill · nothing to pay
              </Button>
            ) : null}
            <div className="flex flex-wrap gap-x-1 gap-y-1.5">
              {order.billRequestedAt || (order.balanceMinor > 0 && order.pendingCount === 0) ? (
                <Button
                  variant="outline"
                  className={cn(
                    HALF,
                    'aria-pressed:border-warning aria-pressed:bg-warning-soft aria-pressed:text-warning',
                  )}
                  aria-pressed={Boolean(order.billRequestedAt)}
                  disabled={busy || held !== null}
                  onClick={() =>
                    void run((v) =>
                      pos.updateOrder(order.id, {
                        version: v,
                        billRequested: !order.billRequestedAt,
                      }),
                    )
                  }
                >
                  {order.billRequestedAt ? <Check aria-hidden /> : null} Bill asked for
                </Button>
              ) : null}
              <Button
                variant="outline"
                className={HALF}
                disabled={off || relayDown || unsynced || !online}
                onClick={() => {
                  setInfo(null);
                  setError(null);
                  setMoving(true);
                }}
              >
                Move or hand over
              </Button>
              {order.balanceMinor > 0 && order.paidMinor === 0 && order.pendingCount === 0 ? (
                <Button
                  variant="outline"
                  className={HALF}
                  disabled={off}
                  onClick={() => setComping('bill')}
                >
                  Give the whole bill free
                </Button>
              ) : null}
              {order.paidMinor === 0 && (order.lines.length === 0 || !hasSent || me.canVoid) ? (
                <Button
                  variant="outline"
                  className={HALF}
                  disabled={off}
                  onClick={() => {
                    if (window.confirm('Cancel this order? Unsent items will be discarded.'))
                      void run((v) => pos.cancel(order.id, v)).then(onBack);
                  }}
                >
                  Cancel order
                </Button>
              ) : null}
            </div>
            {unchecked ? (
              <p role="note" className="text-body text-warning">
                Given free with a PIN that has not been checked yet. The bill stays open until the
                Relay is back and the PIN is right.
              </p>
            ) : null}
            {order.balanceMinor > 0 && (relayDown || unsynced) ? (
              <p className={HINT}>
                {relayDown
                  ? 'Payments need the Relay. Keep taking the order; pay when it is back.'
                  : 'Sending this order to the Relay. You can pay in a moment.'}
              </p>
            ) : null}
            {order.pendingCount > 0 && order.totalMinor > 0 ? (
              <p className={HINT}>Send new items to the kitchen before taking payment.</p>
            ) : null}
          </div>
        </aside>

        <MenuPanel menu={menu} covers={dineIn ? covers : null} disabled={off} onAdd={add} />
      </main>

      {unlocking && waiter ? (
        <UnlockDialog
          orderId={order.id}
          orderNumber={order.orderNumber}
          waiter={waiter}
          me={me}
          onClose={() => setUnlocking(false)}
          onOpened={() => {
            setUnlocking(false);
            setError(null);
            setInfo('The bill is open to you for 15 minutes');
          }}
        />
      ) : null}
      {moving ? (
        <MoveBillDialog
          order={order}
          me={me}
          onOrder={setOrder}
          onOpen={onOpen}
          onDone={(changed, text) => {
            setMoving(false);
            setOrder(changed);
            setInfo(text);
          }}
          onClose={() => setMoving(false)}
        />
      ) : null}

      {editLine ? (
        <LineDialog
          line={editLine}
          courseNames={menu.courseNames}
          covers={covers}
          onVoid={() => {
            setEditing(null);
            if (relayDown || unsynced) {
              setInfo(null);
              setError('Voiding a sent item needs the Relay. Try again when it is back.');
              return;
            }
            setVoiding(editLine.id);
          }}
          onComp={() => {
            setEditing(null);
            setComping(editLine.id);
          }}
          onUncomp={() => {
            setEditing(null);
            void run((v) => pos.uncomp(order.id, editLine.id, v), `Charging for ${editLine.name}`);
          }}
          onPrintAgain={
            relayLink.get().onRelay
              ? () => {
                  setEditing(null);
                  if (relayDown || unsynced) {
                    setInfo(null);
                    setError('Printing needs the Relay. Try again when it is back.');
                    return;
                  }
                  setReprinting(editLine.id);
                }
              : null
          }
          onClose={() => setEditing(null)}
          onSave={(patch) => {
            setEditing(null);
            void run((v) => pos.updateLine(order.id, editLine.id, { version: v, ...patch }));
          }}
          onRemove={() => {
            setEditing(null);
            void run((v) => pos.removeLine(order.id, editLine.id, v));
          }}
        />
      ) : null}
      {reprintLine ? (
        <PrintAgainDialog
          order={order}
          line={reprintLine}
          sentAt={clock(reprintLine.sentAt ?? new Date().toISOString())}
          stationName={stationName(reprintLine.stationId)}
          onClose={() => setReprinting(null)}
          onPrinted={(text) => {
            setReprinting(null);
            setError(null);
            setInfo(text);
          }}
        />
      ) : null}
      {comping === 'bill' || compLine ? (
        <CompDialog
          line={compLine}
          order={order}
          canComp={me.canVoid}
          offline={relayDown || unsynced}
          onClose={() => setComping(null)}
          onGive={async (given, what) => {
            const updated = await pos.comp(order.id, { ...given, version: order.version });
            setComping(null);
            if (updated.status !== 'open') {
              onBack();
              return;
            }
            setOrder(updated);
            setInfo(`Gave ${what} free`);
          }}
        />
      ) : null}
      {addressing ? (
        <DeliveryDialog
          delivery={order.delivery ?? null}
          onClose={() => setAddressing(false)}
          onSave={(delivery) => {
            setAddressing(false);
            return run(
              (v) => pos.updateOrder(order.id, { version: v, delivery }),
              'Changed where it goes',
            );
          }}
        />
      ) : null}
      {naming ? (
        <CustomerDialog
          order={order}
          onClose={() => setNaming(false)}
          onChoose={(c) => {
            setNaming(false);
            void run(
              (v) =>
                pos.updateOrder(
                  order.id,
                  { version: v, customerId: c?.id ?? null },
                  c?.name ?? null,
                ),
              c ? `This is ${c.name}'s bill` : 'Took the name off',
            );
          }}
        />
      ) : null}
      {discounting ? (
        <DiscountDialog
          order={order}
          menu={menu}
          canDiscount={me.canDiscount}
          offline={relayDown || unsynced}
          onClose={() => setDiscounting(false)}
          onGive={async (given, what) => {
            const updated = await pos.discount(order.id, { ...given, version: order.version });
            setDiscounting(false);
            setOrder(updated);
            setInfo(`Gave ${what}`);
          }}
        />
      ) : null}
      {voidLine ? (
        <ApprovalDialog
          title={`Void ${voidLine.quantity}× ${voidLine.name} (${formatMoney(voidLine.grossMinor)})`}
          description="already sent to kitchen"
          reasons={VOID_REASONS}
          needsApproval={!me.canVoid}
          confirmLabel={me.canVoid ? 'Void item' : 'Approve void'}
          note="The bill is not paid yet, so the void takes the item off it and posts nothing to the ledger. It stays on record with this reason, who asked and who approved."
          onClose={() => setVoiding(null)}
          onConfirm={async (reason, approval) => {
            const updated = await api.voidLine(order.id, voidLine.id, {
              version: order.version,
              reason,
              approval,
            });
            setOrder(updated);
            setVoiding(null);
            setInfo(`Voided ${voidLine.name}`);
          }}
        />
      ) : null}
    </>
  );
}
