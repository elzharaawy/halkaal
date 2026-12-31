import {
  chargedQuantity,
  COMP_REASONS,
  compedQuantity,
  VOID_REASONS,
  courseName,
  formatRate,
  KITCHEN_STATE_LABEL,
  kitchenStateOf,
  menuSubtotal,
  openAskOf,
  type Order,
  type OrderLine,
  type PairedDevice,
  type PosMenu,
} from '@tably/domain';
import {
  Badge,
  Button,
  cn,
  Input,
  kitchenStateTone,
  Modal,
  ModalContent,
  ModalFooter,
  StatusPill,
} from '@tably/ui';
import {
  ArrowLeftRight,
  Check,
  Gift,
  ChevronLeft,
  Minus,
  Plus,
  ReceiptText,
  Percent,
  Printer,
  Send,
  Split,
  Trash2,
  Undo2,
  Utensils,
  Wallet,
  X,
} from 'lucide-react';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, relayLink } from './api';
import { ApprovalDialog } from './approval';
import { lockedBy, unlocks, useUnlocks } from './bills';
import { AppliedDiscounts, DiscountDialog } from './discount';
import { CustomerDialog } from './guest-credit';
import { clock } from './floor';
import { AskBox, useCutOff, waitTone } from './kitchen-alerts';
import { approvalText, useKitchen, waitOf, withKitchen } from './kitchen-feed';
import { MoveBillDialog, UnlockDialog } from './move-bill';
import { pos, useQueue } from './offline';
import { ONLINE_POLL_MS, useOnlineOrders } from './online-feed';
import { photos, usePhoto } from './photos';
import { PrintAgainDialog } from './print-again';
import { findItems, QuickAdd, quantityOf } from './quick-add';
import { orderRef, shortName, ShellContext, TopBar, type Staff } from './shell';
import { firstProblem, formatMoney, toggleOption, unitPrice, type PosItem } from './selection';

/** Course numbers to offer: every named course, plus the line's own if it has no name. */
/** How often an open order looks for items sold out or back on sale. */
const MENU_POLL_MS = 15_000;

const courseOptions = (names: readonly string[], current?: number) => {
  const n = Math.max(names.length, 1, current ?? 1);
  return Array.from({ length: n }, (_, i) => i + 1);
};

function Chips<T extends number | null>({
  label,
  value,
  options,
  onChange,
  format = String,
}: {
  label: string;
  value: T;
  options: readonly T[];
  onChange: (v: T) => void;
  format?: (v: T) => string;
}) {
  return (
    <div className="flex items-center gap-0.5" role="group" aria-label={label}>
      <span className="mr-0.5 text-body-lg text-muted-foreground">{label}</span>
      {options.map((o) => (
        <Button
          key={String(o)}
          className="h-5 min-w-5 px-1.5 text-body-lg"
          variant={o === value ? 'primary' : 'outline'}
          aria-pressed={o === value}
          onClick={() => onChange(o)}
        >
          {format(o)}
        </Button>
      ))}
    </div>
  );
}

function Stepper({
  value,
  onChange,
  label,
}: {
  value: number;
  onChange: (n: number) => void;
  label: string;
}) {
  return (
    <div
      className="flex h-7 items-center rounded-lg border bg-surface"
      role="group"
      aria-label={label}
    >
      <Button
        variant="ghost"
        className="h-full w-7 rounded-r-none"
        aria-label="Decrease"
        disabled={value <= 1}
        onClick={() => onChange(value - 1)}
      >
        <Minus aria-hidden className="size-2.5!" />
      </Button>
      <span className="w-5 text-center text-title font-semibold tabular-nums" aria-live="polite">
        {value}
      </span>
      <Button
        variant="ghost"
        className="h-full w-7 rounded-l-none"
        aria-label="Increase"
        disabled={value >= 99}
        onClick={() => onChange(value + 1)}
      >
        <Plus aria-hidden className="size-2.5!" />
      </Button>
    </div>
  );
}

const delta = (minor: number) => (minor > 0 ? `+${formatMoney(minor)}` : formatMoney(minor));

function ModifierDialog({
  item,
  startQuantity,
  stationName,
  onClose,
  onAdd,
}: {
  item: PosItem;
  /** What was typed on the quantity pad. */
  startQuantity: number;
  stationName: string | null;
  onClose: () => void;
  onAdd: (optionIds: string[], quantity: number, note: string) => void;
}) {
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [quantity, setQuantity] = useState(startQuantity);
  const [note, setNote] = useState('');
  const problem = firstProblem(item, chosen);
  const description = [
    item.description,
    formatMoney(item.priceMinor),
    stationName ? `Station: ${stationName}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <Modal open onOpenChange={(o) => !o && onClose()}>
      <ModalContent title={item.name} description={description} className="max-w-86 gap-2.5">
        {item.modifierGroups.map((g) => {
          const required = g.minSelect > 0;
          const rule = required
            ? g.minSelect === g.maxSelect
              ? `Required · pick ${g.minSelect}`
              : `Required · ${g.minSelect} to ${g.maxSelect}`
            : g.maxSelect > 1
              ? `Optional · up to ${g.maxSelect}`
              : 'Optional';
          return (
            <fieldset key={g.id} className="grid gap-1">
              <legend className="mb-1 flex items-center gap-1">
                <span className="text-title-sm font-semibold">{g.name}</span>
                <StatusPill tone={required ? 'danger' : 'neutral'}>{rule}</StatusPill>
              </legend>
              <div className="grid grid-cols-3 gap-1">
                {g.options.map((o) => {
                  const on = chosen.has(o.id);
                  return (
                    <button
                      key={o.id}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setChosen((c) => toggleOption(g, c, o.id))}
                      className={cn(
                        'flex h-7 items-center gap-1 rounded-lg border bg-surface px-2 text-left text-body-lg transition-colors',
                        'hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                        on && 'border-2 border-primary bg-primary-soft px-[15px]',
                      )}
                    >
                      {on ? <Check className="size-2.5 shrink-0 text-primary" aria-hidden /> : null}
                      <span className="min-w-0 flex-1 truncate">{o.name}</span>
                      {o.priceDeltaMinor !== 0 ? (
                        <span className="tabular-nums text-muted-foreground">
                          {delta(o.priceDeltaMinor)}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </fieldset>
          );
        })}
        <label className="grid grid-cols-[auto_1fr] items-center gap-3">
          <span className="text-title-sm font-semibold">Note to kitchen</span>
          <Input
            placeholder="e.g. cut in 8, well done"
            value={note}
            maxLength={200}
            onChange={(e) => setNote(e.target.value)}
            className="h-6 text-body-lg"
          />
        </label>
        {problem ? <p className="text-body-lg text-muted-foreground">{problem}</p> : null}
        <ModalFooter className="items-center justify-between">
          <Stepper value={quantity} onChange={setQuantity} label="Quantity" />
          <div className="flex gap-1">
            <Button variant="ghost" size="lg" onClick={onClose}>
              Cancel
            </Button>
            <Button
              size="lg"
              disabled={problem !== null}
              onClick={() => onAdd([...chosen], quantity, note.trim())}
            >
              Add to order · {formatMoney(unitPrice(item, chosen) * quantity)}
            </Button>
          </div>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/** " · served at 18:20 by Marco Rossi". */
const servedText = ({ kitchen }: OrderLine): string =>
  kitchen?.servedAt
    ? ` · served at ${clock(kitchen.servedAt)}${kitchen.servedByName ? ` by ${kitchen.servedByName}` : ''}`
    : '';

function LineDialog({
  line,
  courseNames,
  covers,
  onVoid,
  onComp,
  onUncomp,
  onPrintAgain,
  onClose,
  onSave,
  onRemove,
}: {
  line: OrderLine;
  courseNames: readonly string[];
  covers: number;
  /** Sent lines: ask for a reason (and a manager when needed) to void it. */
  onVoid: () => void;
  /** Sent lines: give it (or some of it) free. */
  onComp: () => void;
  /** Charge for what was given free again. */
  onUncomp: () => void;
  /** Sent lines at a venue with a Relay: its kitchen ticket again. Null: nothing here prints for the kitchen. */
  onPrintAgain: (() => void) | null;
  onClose: () => void;
  onSave: (patch: {
    quantity: number;
    seat: number | null;
    course: number;
    note: string | null;
  }) => void;
  onRemove: () => void;
}) {
  const [quantity, setQuantity] = useState(line.quantity);
  const [seat, setSeat] = useState<number | null>(line.seat);
  const [course, setCourse] = useState(line.course);
  const [note, setNote] = useState(line.note ?? '');
  const sent = line.status === 'sent';
  return (
    <Modal open onOpenChange={(o) => !o && onClose()}>
      <ModalContent
        title={line.name}
        description={
          sent
            ? `Sent to the kitchen at ${clock(line.sentAt ?? new Date().toISOString())}${servedText(line)}`
            : undefined
        }
      >
        {sent ? (
          <>
            <p className="text-body-lg text-muted-foreground">
              Already sent to the kitchen. Void it if the guest does not get it, or give it free if
              they do. Both need a reason, and staff need a manager&rsquo;s PIN.
            </p>
            <ModalFooter className="flex-wrap">
              {onPrintAgain && line.ticketId ? (
                <Button variant="outline" size="lg" onClick={onPrintAgain}>
                  <Printer aria-hidden /> Print again
                </Button>
              ) : null}
              {compedQuantity(line) > 0 ? (
                <Button variant="outline" size="lg" onClick={onUncomp}>
                  Charge for it again
                </Button>
              ) : null}
              {chargedQuantity(line) > 0 ? (
                <Button variant="outline" size="lg" onClick={onComp}>
                  <Gift aria-hidden /> Give free
                </Button>
              ) : null}
              <Button variant="destructive" size="lg" onClick={onVoid}>
                <Trash2 aria-hidden /> Void item
              </Button>
            </ModalFooter>
          </>
        ) : (
          <>
            <Stepper value={quantity} onChange={setQuantity} label="Quantity" />
            <Chips
              label="Seat"
              value={seat}
              options={
                [null, ...Array.from({ length: Math.min(covers, 20) }, (_, i) => i + 1)] as (
                  number | null
                )[]
              }
              format={(v) => (v === null ? 'Shared' : String(v))}
              onChange={setSeat}
            />
            <Chips
              label="Course"
              value={course}
              options={courseOptions(courseNames, line.course)}
              onChange={setCourse}
              format={(c) => courseName(courseNames, c)}
            />
            <Input
              aria-label="Note for the kitchen"
              placeholder="Note for the kitchen"
              value={note}
              maxLength={200}
              onChange={(e) => setNote(e.target.value)}
            />
            <ModalFooter className="justify-between">
              <Button variant="outline" onClick={() => onRemove()}>
                <Trash2 aria-hidden /> Remove
              </Button>
              <Button onClick={() => onSave({ quantity, seat, course, note: note.trim() || null })}>
                Save
              </Button>
            </ModalFooter>
          </>
        )}
      </ModalContent>
    </Modal>
  );
}

const LINE_PILL = {
  pending: { tone: 'info', label: 'New' },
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
  /** Another waiter's bill: to look at only. What is said to the kitchen changes nothing on it, so that stays open. */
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
  const pill = kitchen
    ? {
        tone:
          kitchen.state === 'ready' && kitchen.at
            ? waitTone[waitOf(kitchen.at, now)]
            : kitchenStateTone[kitchen.state],
        label: KITCHEN_STATE_LABEL[kitchen.state],
      }
    : LINE_PILL[line.status];
  const free = void_ ? 0 : compedQuantity(line);
  return (
    <li className="border-b">
      <div className="flex items-center">
        <button
          type="button"
          disabled={disabled}
          onClick={onClick}
          className={cn(
            'flex min-w-0 flex-1 gap-1.5 px-2 py-1.5 text-left text-title-sm transition-colors enabled:hover:bg-muted',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary',
            line.status === 'pending' && 'bg-primary-soft/60',
            void_ && 'opacity-60',
          )}
        >
          <span className="w-4 shrink-0 tabular-nums">{line.quantity}×</span>
          <span className="grid min-w-0 flex-1 justify-items-start gap-0.5">
            <span className={cn(void_ && 'line-through')}>{line.name}</span>
            {line.modifiers.length > 0 ? (
              <span className="text-body-lg text-muted-foreground">
                {line.modifiers.map((m) => m.name).join(', ')}
              </span>
            ) : null}
            {line.note ? <span className="text-body-lg text-danger">{line.note}</span> : null}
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
              <StatusPill tone={pill.tone}>
                {pill.label}
                {kitchen?.at ? ` ${clock(kitchen.at)}` : ''}
              </StatusPill>
              {free > 0 ? (
                <StatusPill tone="success">
                  {free === line.quantity ? 'Complimentary' : `${free} complimentary`}
                </StatusPill>
              ) : null}
              {line.seat ? <Badge>Seat {line.seat}</Badge> : null}
            </span>
          </span>
          <span className={cn('shrink-0 tabular-nums', void_ && 'line-through')}>
            {formatMoney(line.netMinor + (line.discountMinor ?? 0))}
          </span>
        </button>
        {kitchen?.state === 'ready' ? (
          <Button
            className="mr-1.5 h-6 shrink-0 px-1.5 text-body-lg"
            disabled={quiet}
            onClick={() => onServe(true)}
            aria-label={`Served: ${line.name}`}
          >
            Served
          </Button>
        ) : null}
        {kitchen?.state === 'served' ? (
          <Button
            variant="ghost"
            className="mr-1 size-6 shrink-0 p-0 text-muted-foreground"
            disabled={quiet}
            onClick={() => onServe(false)}
            aria-label={`Not served after all: ${line.name}`}
            title="Not served after all"
          >
            <Undo2 aria-hidden />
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

/** The item's photo once the tablet has it; its place is the same size before that, so cards never jump. */
function ItemPhoto({ id }: { id: string | null | undefined }) {
  const url = usePhoto(id);
  return (
    <span
      className="flex h-8 w-full items-center justify-center overflow-hidden rounded-md bg-muted"
      aria-hidden
    >
      {url ? (
        <img src={url} alt="" decoding="async" className="size-full object-cover" />
      ) : (
        <Utensils className="size-3 text-muted-foreground" />
      )}
    </span>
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
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [seat, setSeat] = useState<number | null>(null);
  const [course, setCourse] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState<{ item: PosItem; quantity: number } | null>(null);
  const [search, setSearch] = useState('');
  /** The digits on the quantity pad: how many the next tap adds. */
  const [typed, setTyped] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [voiding, setVoiding] = useState<string | null>(null);
  /** The line being given free, or the whole bill. */
  const [comping, setComping] = useState<string | 'bill' | null>(null);
  const [reprinting, setReprinting] = useState<string | null>(null);
  const [discounting, setDiscounting] = useState(false);
  const [naming, setNaming] = useState(false);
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

  // How far the kitchen is. Only that: the bill stays the copy on the screen, with its version.
  const listening = order !== null && !busy && !unsynced && cutOff === null;
  useEffect(() => {
    if (!listening) return;
    const timer = setInterval(() => {
      const before = changes.current;
      void pos.order(orderId).then(
        (now) => {
          if (before === changes.current) setOrder((mine) => mine && withKitchen(mine, now));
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

  const category = menu?.categories.find((c) => c.id === categoryId) ?? menu?.categories[0];
  const byCourse = useMemo(() => {
    const groups = new Map<number, OrderLine[]>();
    for (const l of order?.lines ?? []) groups.set(l.course, [...(groups.get(l.course) ?? []), l]);
    return [...groups.entries()].sort(([a], [b]) => a - b);
  }, [order]);

  if (!order || !menu) {
    return (
      <>
        <TopBar>
          <span className="text-title-sm text-muted-foreground">Ordering</span>
        </TopBar>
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
        <TopBar>
          <span className="text-title-sm text-muted-foreground">Ordering</span>
        </TopBar>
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

  /** Whose bill it is, when this person may only look at it. */
  const waiter = lockedBy(order, {
    menu,
    me,
    online: (feed.list?.orders ?? []).some((o) => o.orderId === order.id),
    open: opened,
  });
  /** Nothing on the bill can be changed now. */
  const off = busy || waiter !== null;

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

  const addItem = (item: PosItem, optionIds: string[], quantity: number, note: string) =>
    run((version) =>
      pos.addLine(order.id, {
        version,
        menuItemId: item.id,
        quantity,
        modifierOptionIds: optionIds,
        seat,
        course,
        note: note || null,
      }),
    );

  const found = findItems(menu, search);
  const shown = found ?? category?.items ?? [];
  /** The pad is for one tap: it goes back to 1 at once, also when that tap opens the item's options. */
  const tapItem = (item: PosItem) => {
    const quantity = quantityOf(typed);
    setTyped('');
    if (item.modifierGroups.length > 0) setPicking({ item, quantity });
    else void addItem(item, [], quantity, '');
  };

  const editLine = order.lines.find((l) => l.id === editing) ?? null;
  const voidLine = order.lines.find((l) => l.id === voiding) ?? null;
  const reprintLine = order.lines.find((l) => l.id === reprinting) ?? null;
  const compLine = order.lines.find((l) => l.id === comping) ?? null;
  const billable = order.lines.some((l) => l.status === 'sent');
  const covers = order.covers;
  const title = order.tableName ? `Table ${order.tableName}` : 'Takeaway';
  const hasSent = order.lines.some((l) => l.status === 'sent');

  const readyLines = order.lines.filter(
    (l) => l.status === 'sent' && kitchenStateOf(l).state === 'ready',
  );
  const readyCount = readyLines.reduce((n, l) => n + l.quantity, 0);
  const quiet = busy || unsynced || cutOff !== null;

  const rates = [
    ...new Set(order.lines.filter((l) => l.status !== 'void').map((l) => l.taxRatePpm)),
  ];
  const taxLabel = rates.length === 1 ? `Tax ${formatRate(rates[0]!)}` : 'Tax';
  const stationName = (id: string | null | undefined) =>
    menu.stations.find((st) => st.id === id)?.name ?? null;

  return (
    <>
      <TopBar>
        <span className="text-title-sm text-muted-foreground">Ordering</span>
      </TopBar>
      <main className="flex min-h-0 flex-1">
        <aside
          aria-label="Order"
          className="flex w-46 shrink-0 flex-col overflow-y-auto border-r bg-surface"
        >
          <div className="flex items-center gap-1.5 border-b p-2">
            <Button
              variant="outline"
              size="icon"
              className="size-6"
              aria-label="Floor"
              onClick={onBack}
            >
              <ChevronLeft className="size-2.5!" aria-hidden />
            </Button>
            <div className="min-w-0 flex-1 leading-tight">
              <h1 className="truncate text-title font-semibold">
                {title}
                {order.type === 'dine_in' ? ` · ${covers} cover${covers === 1 ? '' : 's'}` : ''}
              </h1>
              <p className="truncate text-body-lg text-muted-foreground">
                {orderRef(order.orderNumber)}
                {order.serverName || order.openedByName
                  ? ` · ${shortName(order.serverName ?? order.openedByName!)}`
                  : ''}{' '}
                · opened {clock(order.openedAt)}
              </p>
            </div>
            {order.billRequestedAt ? (
              <StatusPill tone="warning">Bill requested</StatusPill>
            ) : (
              <StatusPill tone="info">Open</StatusPill>
            )}
          </div>
          {waiter ? (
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
          {order.type === 'dine_in' ? (
            <div className="flex items-center justify-between border-b px-2 py-1 text-body-lg text-muted-foreground">
              Covers
              <span className="flex items-center gap-0.5">
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Fewer guests"
                  disabled={off || covers <= 1}
                  onClick={() =>
                    void run((v) => pos.updateOrder(order.id, { version: v, covers: covers - 1 }))
                  }
                >
                  <Minus aria-hidden />
                </Button>
                <span className="w-3 text-center tabular-nums text-foreground">{covers}</span>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="More guests"
                  disabled={off || covers >= 100}
                  onClick={() =>
                    void run((v) => pos.updateOrder(order.id, { version: v, covers: covers + 1 }))
                  }
                >
                  <Plus aria-hidden />
                </Button>
              </span>
            </div>
          ) : null}
          <button
            type="button"
            disabled={off || !online}
            onClick={() => setNaming(true)}
            className="flex h-6 shrink-0 items-center justify-between gap-1 border-b px-2 text-body-lg text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary disabled:opacity-60"
          >
            Customer
            <span
              className={cn(
                'truncate',
                order.customerName ? 'font-medium text-foreground' : 'text-primary',
              )}
            >
              {order.customerName ?? (order.customerId ? 'Added' : 'Add')}
            </span>
          </button>

          {readyLines.length > 1 ? (
            <div className="flex items-center justify-between gap-1 border-b bg-success-soft px-2 py-1 text-body-lg">
              <strong>{readyCount} ready to serve</strong>
              <Button
                className="h-5 text-body-lg"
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

          <div className="min-h-20 flex-1 overflow-auto" aria-label="Order lines">
            {order.lines.length === 0 ? (
              <p className="p-2 text-center text-body-lg text-muted-foreground">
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
                      disabled={waiter !== null}
                      quiet={quiet}
                      canTakeOff={waiter === null}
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

          <div className="grid gap-1.5 border-t p-2">
            {error ? (
              <p role="alert" className="rounded-md bg-danger-soft px-1.5 py-1 text-danger">
                {error}
              </p>
            ) : null}
            {info ? (
              <p role="status" className="text-body-lg text-success">
                {info}
              </p>
            ) : null}
            <dl className="grid grid-cols-2 gap-x-1 gap-y-0.5 text-body-lg tabular-nums">
              <dt className="text-muted-foreground">Subtotal</dt>
              <dd className="text-right text-muted-foreground">
                {formatMoney(menuSubtotal(order))}
              </dd>
              <AppliedDiscounts
                order={order}
                busy={off}
                onRemove={(lineId, label) =>
                  void run((v) => pos.undiscount(order.id, lineId, v), `Took ${label} off again`)
                }
              />
              <dt className="text-muted-foreground">{taxLabel}</dt>
              <dd className="text-right text-muted-foreground">{formatMoney(order.taxMinor)}</dd>
              <dt className="mt-0.5 text-display font-bold">Total</dt>
              <dd className="mt-0.5 text-right text-display font-bold">
                {formatMoney(order.totalMinor)}
              </dd>
              {order.paidMinor > 0 ? (
                <>
                  <dt className="text-success">Paid</dt>
                  <dd className="text-right text-success">{formatMoney(order.paidMinor)}</dd>
                  <dt className="font-semibold">Left to pay</dt>
                  <dd className="text-right font-semibold">{formatMoney(order.balanceMinor)}</dd>
                </>
              ) : null}
            </dl>
            {order.balanceMinor > 0 ? (
              <div className="grid grid-cols-[auto_auto_1fr] gap-1">
                <Button
                  variant="outline"
                  size="lg"
                  className="gap-0.5 px-1 text-body"
                  disabled={off || !hasSent}
                  onClick={() => setDiscounting(true)}
                >
                  <Percent aria-hidden /> Discount
                </Button>
                <Button
                  variant="outline"
                  size="lg"
                  className="gap-0.5 px-1 text-body"
                  disabled={off || order.pendingCount > 0 || relayDown || unsynced}
                  onClick={onSplit}
                >
                  <Split aria-hidden /> Split bill
                </Button>
                <Button
                  variant="outline"
                  size="lg"
                  className="gap-0.5 px-1 text-body"
                  disabled={busy || order.pendingCount > 0 || relayDown || unsynced}
                  onClick={onPrintBill}
                >
                  <Printer aria-hidden /> Print bill
                </Button>
              </div>
            ) : null}
            <div className={cn('grid gap-1', order.balanceMinor > 0 && 'grid-cols-2')}>
              <Button
                size="lg"
                className="gap-0.5 px-1 text-body"
                variant={order.pendingCount > 0 ? 'primary' : 'outline'}
                disabled={off || order.pendingCount === 0}
                onClick={() =>
                  void run(
                    async (v) => (await pos.send(order.id, v)).order,
                    `Sent ${order.pendingCount} item${order.pendingCount === 1 ? '' : 's'} to the kitchen`,
                  )
                }
              >
                <Send aria-hidden /> Send to kitchen
                {order.pendingCount > 0 ? ` (${order.pendingCount})` : ''}
              </Button>
              {order.balanceMinor > 0 ? (
                <Button
                  size="lg"
                  disabled={
                    off || order.pendingCount > 0 || relayDown || unsynced || !me.canTakePayments
                  }
                  title={me.canTakePayments ? undefined : 'Your role does not take payments'}
                  onClick={onPay}
                >
                  <Wallet aria-hidden /> Pay {formatMoney(order.balanceMinor)}
                </Button>
              ) : null}
            </div>
            <div className="flex flex-wrap justify-center empty:hidden">
              {order.billRequestedAt || (order.balanceMinor > 0 && order.pendingCount === 0) ? (
                <Button
                  variant="ghost"
                  className="px-1 aria-pressed:bg-warning-soft aria-pressed:text-warning"
                  aria-pressed={Boolean(order.billRequestedAt)}
                  disabled={busy}
                  onClick={() =>
                    void run((v) =>
                      pos.updateOrder(order.id, {
                        version: v,
                        billRequested: !order.billRequestedAt,
                      }),
                    )
                  }
                >
                  <ReceiptText aria-hidden /> Bill asked for
                </Button>
              ) : null}
              <Button
                variant="ghost"
                className="px-1"
                disabled={off || relayDown || unsynced || !online}
                onClick={() => {
                  setInfo(null);
                  setError(null);
                  setMoving(true);
                }}
              >
                <ArrowLeftRight aria-hidden /> Move or hand over
              </Button>
              {order.balanceMinor > 0 && order.paidMinor === 0 && order.pendingCount === 0 ? (
                <Button
                  variant="ghost"
                  className="px-1"
                  disabled={off}
                  onClick={() => setComping('bill')}
                >
                  <Gift aria-hidden /> Give the whole bill free
                </Button>
              ) : null}
              {order.paidMinor === 0 && (order.lines.length === 0 || !hasSent || me.canVoid) ? (
                <Button
                  variant="ghost"
                  className="px-1"
                  disabled={off}
                  onClick={() => {
                    if (window.confirm('Cancel this order? Unsent items will be discarded.'))
                      void run((v) => pos.cancel(order.id, v)).then(onBack);
                  }}
                >
                  <X aria-hidden /> Cancel order
                </Button>
              ) : null}
            </div>
            {order.balanceMinor === 0 && billable && order.pendingCount === 0 ? (
              <Button
                size="lg"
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
            {unchecked ? (
              <p role="note" className="text-body text-warning">
                Given free with a PIN that has not been checked yet. The bill stays open until the
                Relay is back and the PIN is right.
              </p>
            ) : null}
            {order.balanceMinor > 0 && (relayDown || unsynced) ? (
              <p className="text-body text-muted-foreground">
                {relayDown
                  ? 'Payments need the Relay. Keep taking the order; pay when it is back.'
                  : 'Sending this order to the Relay. You can pay in a moment.'}
              </p>
            ) : null}
            {order.pendingCount > 0 && order.totalMinor > 0 ? (
              <p className="text-body text-muted-foreground">
                Send new items to the kitchen before taking payment.
              </p>
            ) : null}
          </div>
        </aside>

        <section className="flex min-w-0 flex-1 flex-col gap-2 p-2" aria-label="Menu">
          <div
            className="flex gap-1 overflow-x-auto pb-0.5"
            role="tablist"
            aria-label="Menu categories"
          >
            {menu.categories.map((c) => (
              <button
                key={c.id}
                type="button"
                role="tab"
                aria-selected={found === null && c.id === category?.id}
                onClick={() => {
                  setSearch('');
                  setCategoryId(c.id);
                }}
                className="h-6 shrink-0 rounded-full border bg-surface px-2.5 text-title-sm transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary aria-selected:border-primary aria-selected:bg-primary aria-selected:text-on-primary"
              >
                {c.name}
              </button>
            ))}
          </div>
          <QuickAdd search={search} onSearch={setSearch} typed={typed} onTyped={setTyped} />
          <div className="flex flex-wrap items-center gap-2">
            {order.type === 'dine_in' ? (
              <Chips
                label="Seat"
                value={seat}
                options={
                  [null, ...Array.from({ length: Math.min(covers, 20) }, (_, i) => i + 1)] as (
                    number | null
                  )[]
                }
                format={(v) => (v === null ? 'Shared' : String(v))}
                onChange={setSeat}
              />
            ) : null}
            <Chips
              label="Course"
              value={course}
              options={courseOptions(menu.courseNames)}
              onChange={setCourse}
              format={(c) => courseName(menu.courseNames, c)}
            />
          </div>

          <div className="grid flex-1 auto-rows-min grid-cols-2 gap-1.5 overflow-auto sm:grid-cols-3 xl:grid-cols-4">
            {shown.map((item) => (
              <button
                key={item.id}
                type="button"
                disabled={off}
                onClick={() => tapItem(item)}
                className="flex flex-col gap-1 rounded-lg border bg-surface p-1.5 text-left transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-60"
              >
                <ItemPhoto id={item.photoId} />
                <span className="font-semibold text-title-sm">{item.name}</span>
                <span className="text-body-lg tabular-nums text-muted-foreground">
                  {formatMoney(item.priceMinor)}
                  {item.modifierGroups.length > 0 ? ' · options' : ''}
                </span>
              </button>
            ))}
            {category && shown.length === 0 ? (
              <p className="col-span-full text-body-lg text-muted-foreground">
                {found ? 'No item with that name.' : 'Nothing available in this category.'}
              </p>
            ) : null}
          </div>
        </section>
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

      {picking ? (
        <ModifierDialog
          item={picking.item}
          startQuantity={picking.quantity}
          stationName={stationName(picking.item.stationId)}
          onClose={() => setPicking(null)}
          onAdd={(ids, qty, note) => {
            const { item } = picking;
            setPicking(null);
            void addItem(item, ids, qty, note);
          }}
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
