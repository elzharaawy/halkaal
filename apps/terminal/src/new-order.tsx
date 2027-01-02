import {
  DISCOUNT_REASONS,
  discountLabel,
  isOldDrawer,
  OTHER_DISCOUNT,
  type Floor,
  type OrderType,
  type PairedDevice,
  type PosMenu,
} from '@tably/domain';
import {
  Button,
  cn,
  Modal,
  ModalContent,
  ModalFooter,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@tably/ui';
import { ChevronDown, Delete, Package, Truck, Utensils, WifiOff, X } from 'lucide-react';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, relayLink } from './api';
import { ApprovalDialog } from './approval';
import { OldDrawerNotice } from './cashier';
import { DeliveryDialog, deliveryText } from './delivery';
import { DiscountDialog } from './discount';
import {
  addItem,
  deliveryOf,
  draftKey,
  drafts,
  editLine,
  emptyDraft,
  isEmpty,
  previewOf,
  removeLine,
  setDetails,
  setType,
  type Draft,
} from './draft';
import { CustomerDialog } from './guest-credit';
import { MenuPanel } from './menu-panel';
import { pos, type GivenApproval } from './offline';
import {
  FINGER,
  ItemPhoto,
  LineDetails,
  LineDialog,
  OFF,
  rowProps,
  showRow,
  Stepper,
  Tag,
  Totals,
  useShowNew,
} from './order-parts';
import { photos } from './photos';
import { formatMoney } from './selection';
import { ShellContext, TopBar, type Staff } from './shell';

/** How often the menu (sold out, prices) and the tables are read again while an order is being taken. */
const MENU_POLL_MS = 15_000;
const FLOOR_POLL_MS = 8_000;

const TYPES = [
  { type: 'dine_in', label: 'Dine-in', Icon: Utensils },
  { type: 'takeaway', label: 'Takeaway', Icon: Package },
  { type: 'delivery', label: 'Delivery', Icon: Truck },
] as const satisfies readonly { type: OrderType; label: string; Icon: typeof Utensils }[];

const CAPTION = 'mb-0.5 block text-body font-medium [@media(max-height:859px)]:sr-only';
const FIELD = 'h-6 w-full rounded-lg px-1.5 text-body';

/** Something was there first: the order is kept here, and the waiter says what to do. */
type Clash =
  | { kind: 'table'; name: string; orderId: string | null }
  | { kind: 'placed'; message: string; orderId: string };

/**
 * Order taking: a new order, made on this tablet and placed in one go. Until then nothing of it is on the server; the draft
 * (`draft.ts`) belongs to the person who is signed in. An order from the floor plan is opened there, as always.
 */
export function NewOrderScreen({
  device,
  me,
  onOpen,
  onDrawer,
}: {
  device: PairedDevice['device'];
  me: Staff;
  /** Placed, or a bill that is there already. */
  onOpen: (orderId: string) => void;
  onDrawer: () => void;
}) {
  const { online, relayDown } = useContext(ShellContext);
  const { locationId } = device;
  const key = draftKey(locationId, me.membershipId);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [menu, setMenu] = useState<PosMenu | null>(null);
  const [floor, setFloor] = useState<Floor | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const placing = useRef(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [naming, setNaming] = useState(false);
  const [addressing, setAddressing] = useState(false);
  const [discounting, setDiscounting] = useState(false);
  const [asking, setAsking] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clash, setClash] = useState<Clash | null>(null);

  const readMenu = useCallback(
    () =>
      pos.menu(locationId).then(setMenu, (e: unknown) => {
        // Kept as it is while there is one; without any there is nothing to take an order from.
        setError((was) => was ?? (e instanceof ApiError ? e.message : 'Could not load the menu'));
      }),
    [locationId],
  );
  const readFloor = useCallback(
    () =>
      pos.floor(locationId).then(
        (f) => {
          setFloor(f);
          setNow(Date.now());
        },
        () => undefined,
      ),
    [locationId],
  );
  useEffect(() => {
    let alive = true;
    void drafts.load(key).then((d) => alive && setDraft(d));
    const first = setTimeout(() => {
      void readMenu();
      void readFloor();
    }, 0);
    const menuTimer = setInterval(() => void readMenu(), MENU_POLL_MS);
    const floorTimer = setInterval(() => void readFloor(), FLOOR_POLL_MS);
    return () => {
      alive = false;
      clearTimeout(first);
      clearInterval(menuTimer);
      clearInterval(floorTimer);
    };
  }, [key, readMenu, readFloor]);
  useEffect(() => {
    if (menu) void photos.menu(menu);
  }, [menu]);

  const change = (next: Draft) => {
    setError(null);
    setDraft(next);
    void drafts.save(next);
  };

  const lineIds = useMemo(() => draft?.lines.map((l) => l.id) ?? null, [draft]);
  useShowNew(lineIds);
  const table = floor?.tables.find((t) => t.id === draft?.tableId) ?? null;
  const view = useMemo(
    () =>
      draft && menu
        ? previewOf(draft, menu, { tableName: table?.name ?? null, staffName: me.displayName })
        : null,
    [draft, menu, table?.name, me.displayName],
  );
  // Something changed about an item: the waiter has to see which one.
  const changedId = view?.changes[0]?.lineId;
  useEffect(() => {
    if (changedId) showRow(changedId);
  }, [changedId]);

  if (!draft || !menu || !view)
    return (
      <>
        <TopBar tab="order" />
        <main className="m-auto flex flex-col items-center gap-1 text-body-lg">
          {error ? (
            <>
              <p role="alert" className="text-danger">
                {error}
              </p>
              <Button
                onClick={() => {
                  setError(null);
                  void readMenu();
                }}
              >
                Try again
              </Button>
            </>
          ) : (
            <p className="text-muted-foreground">Loading…</p>
          )}
        </main>
      </>
    );

  const { order, changes, needsApproval, discountProblem } = view;
  const dineIn = draft.type === 'dine_in';
  const delivery = deliveryOf(draft);
  // A Relay that kept its old software takes no deliveries.
  const noDelivery = !relayLink.can('delivery');
  // Taken on another tablet since it was chosen here.
  const taken = dineIn && table?.order ? table.order.id : null;
  const areas = [...new Set((floor?.tables ?? []).map((t) => t.area))]
    .map((area) => ({
      area,
      tables: (floor?.tables ?? []).filter(
        (t) => t.area === area && (!t.order || t.id === draft.tableId),
      ),
    }))
    .filter((a) => a.tables.length > 0);
  // The server says so; cut off from it, the day may have ended since its last answer.
  const drawer = floor?.drawer;
  const oldDrawer = drawer && (drawer.old || (relayDown && isOldDrawer(drawer, new Date(now))));
  const limit = menu.discounts?.limit;
  const off = draft.discount && order.discount ? discountLabel(order.discount) : null;

  /** Why it cannot be placed now; null when it can. */
  const waits = !relayLink.can('place')
    ? 'The Relay needs an update before orders can be placed here. Open the table from the floor plan.'
    : !online
      ? 'The internet is down. The order stays here until the connection returns.'
      : oldDrawer && !relayDown
        ? 'The drawer of an earlier day must be closed first.'
        : draft.lines.length === 0
          ? 'Tap an item to add it.'
          : changes.length > 0
            ? 'Decide about the marked items first.'
            : discountProblem
              ? `The discount can’t be given any more. ${discountProblem}`
              : dineIn && !draft.tableId
                ? 'Choose a table.'
                : draft.type !== 'delivery'
                  ? null
                  : noDelivery
                    ? 'The Relay needs an update before it can take deliveries.'
                    : !delivery
                      ? 'Add the name, phone number and address.'
                      : null;

  const clear = async () => {
    await drafts.clear(key);
    setDraft(emptyDraft(key));
    setError(null);
  };

  const place = async (approval: GivenApproval | null | undefined, reason: string | null) => {
    // A second tap while the first is on its way.
    if (placing.current) return;
    placing.current = true;
    setBusy(true);
    setError(null);
    try {
      const placed = await pos.place(draft, locationId, {
        totalMinor: order.totalMinor,
        reason,
        approval,
        discountLabel: `${off ?? OTHER_DISCOUNT} off the whole bill${table ? `, table ${table.name}` : ''}`,
      });
      await drafts.clear(key);
      onOpen(placed.id);
    } catch (e) {
      const { code, message, details } =
        e instanceof ApiError
          ? e
          : {
              code: null,
              message: 'Something went wrong. The order was not placed.',
              details: null,
            };
      const there = (details as { orderId?: string } | null | undefined)?.orderId ?? null;
      // A wrong PIN, or no answer: said in the window where the PIN is, and it stays open.
      const elsewhere = ['TABLE_OCCUPIED', 'ORDER_EXISTS', 'MENU_CHANGED', 'DISCOUNT_CHANGED'];
      if (asking && !elsewhere.includes(code ?? '')) throw e;
      setAsking(false);
      if (code === 'TABLE_OCCUPIED') {
        setClash({ kind: 'table', name: table?.name ?? '', orderId: there });
        void readFloor();
      } else if (code === 'ORDER_EXISTS' && there)
        setClash({ kind: 'placed', message, orderId: there });
      else if (code === 'APPROVAL_REQUIRED') setAsking(true);
      else {
        setError(message);
        void readMenu();
      }
    } finally {
      placing.current = false;
      setBusy(false);
    }
  };
  /** A discount above what staff may give needs a manager: here they enter their PIN, and say why if nobody did. */
  const tapPlace = () => {
    if (taken) setClash({ kind: 'table', name: table?.name ?? '', orderId: taken });
    else if (!needsApproval) void place(undefined, draft.discount?.reason ?? null);
    else if (me.canDiscount && !relayDown && draft.discount?.reason)
      void place(null, draft.discount.reason);
    else setAsking(true);
  };

  const line = order.lines.find((l) => l.id === editing) ?? null;

  return (
    <>
      <TopBar tab="order" />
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
      <main className="flex min-h-0 flex-1 flex-col gap-3 px-4 py-3 max-xl:px-3 max-lg:gap-1.5 max-lg:p-2 [@media(max-height:859px)]:py-2">
        {/* The tab says it too: a low screen keeps its room for the order. */}
        <div className="shrink-0 [@media(max-height:859px)]:sr-only">
          <h1 className="text-[32px] leading-5 font-bold">Order taking</h1>
          <p className="mt-0.5 text-body text-muted-foreground">
            Create orders for dine-in, takeaway, and delivery.
          </p>
        </div>
        <div className="flex min-h-0 flex-1 gap-3 max-xl:gap-2">
          <MenuPanel
            all
            menu={menu}
            covers={dineIn ? draft.covers : null}
            disabled={busy}
            onAdd={({ item, optionIds, ...how }) =>
              change(addItem(draft, menu, item, optionIds, how))
            }
          />

          <aside
            aria-label="Current order"
            className="flex max-h-full w-56 shrink-0 flex-col gap-2 self-start overflow-y-auto rounded-xl border bg-surface p-3 max-xl:w-44 max-xl:p-2 max-lg:w-43 [@media(max-height:859px)]:gap-1.25 [@media(max-height:859px)]:p-2"
          >
            <div className="flex shrink-0 items-center justify-between gap-1">
              <h2 className="text-[24px] leading-4 font-semibold">Current order</h2>
              <span className="flex h-4 items-center rounded-lg bg-muted px-1 text-caption text-muted-foreground">
                Not placed
              </span>
            </div>

            <div
              role="radiogroup"
              aria-label="Order type"
              className="flex shrink-0 gap-0.5 rounded-xl bg-muted p-0.5"
            >
              {TYPES.map(({ type, label, Icon }) => (
                <button
                  key={type}
                  type="button"
                  role="radio"
                  aria-checked={draft.type === type}
                  disabled={busy || (type === 'delivery' && noDelivery)}
                  aria-describedby={
                    type === 'delivery' && noDelivery ? 'new-order-no-delivery' : undefined
                  }
                  onClick={() => {
                    change(setType(draft, type));
                    if (type === 'delivery' && !draft.delivery) setAddressing(true);
                  }}
                  className={cn(
                    'flex h-6 min-w-0 flex-1 items-center justify-center gap-0.5 rounded-lg border border-transparent px-0.5 text-body font-medium transition-colors hover:bg-surface/60',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                    'aria-checked:border-border aria-checked:bg-surface aria-checked:text-primary aria-checked:shadow-sm',
                    'disabled:cursor-not-allowed disabled:opacity-50',
                  )}
                >
                  <Icon className="size-3 shrink-0 max-xl:hidden" aria-hidden />
                  {label}
                </button>
              ))}
            </div>
            {noDelivery ? (
              <p id="new-order-no-delivery" className="-mt-1 text-caption text-muted-foreground">
                Delivery is off: the Relay needs an update.
              </p>
            ) : null}

            <div className="grid shrink-0 grid-cols-2 gap-1.5">
              {dineIn ? (
                <div className="min-w-0">
                  <span id="new-order-table" className={CAPTION}>
                    Table
                  </span>
                  <Select
                    value={draft.tableId ?? ''}
                    disabled={busy}
                    onValueChange={(id) => id && change(setDetails(draft, { tableId: id }))}
                  >
                    <SelectTrigger
                      aria-labelledby="new-order-table"
                      className={cn(FIELD, '[&>span]:min-w-0 [&>span]:truncate')}
                    >
                      <SelectValue placeholder="Choose a table">
                        <span className={cn('truncate', taken && 'text-danger')}>
                          {table ? `Table ${table.name}` : 'Choose a table'}
                          {taken ? ' · taken' : ''}
                        </span>
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent className="max-h-50">
                      {areas.map(({ area, tables }) => (
                        <div key={area} role="group" aria-label={area}>
                          <p className="px-1.5 py-0.5 text-caption text-muted-foreground">{area}</p>
                          {tables.map((t) => (
                            <SelectItem key={t.id} value={t.id} className="h-6">
                              Table {t.name} · {t.seats} seats{t.order ? ' · taken' : ''}
                            </SelectItem>
                          ))}
                        </div>
                      ))}
                      {areas.length === 0 ? (
                        <p className="p-1.5 text-body text-muted-foreground">No table is free.</p>
                      ) : null}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
              {draft.type === 'delivery' ? (
                <div className="min-w-0">
                  <span className={CAPTION} aria-hidden>
                    Deliver to
                  </span>
                  <Button
                    variant="outline"
                    className={cn(FIELD, 'justify-start font-normal')}
                    aria-label={`Deliver to: ${delivery?.name ?? 'nobody yet'}`}
                    disabled={busy}
                    onClick={() => setAddressing(true)}
                  >
                    <span className={cn('truncate', !delivery && 'text-muted-foreground')}>
                      {delivery?.name ?? 'Add the address'}
                    </span>
                  </Button>
                </div>
              ) : null}
              <div className={cn('min-w-0', draft.type === 'takeaway' && 'col-span-2')}>
                <span className={CAPTION} aria-hidden>
                  Customer
                </span>
                <Button
                  variant="outline"
                  className={cn(FIELD, 'justify-start font-normal')}
                  aria-label={`Customer: ${draft.customer?.name ?? 'none'}`}
                  disabled={busy || !online}
                  onClick={() => setNaming(true)}
                >
                  <span className={cn('truncate', !draft.customer && 'text-muted-foreground')}>
                    {draft.customer?.name ?? 'Add a customer'}
                  </span>
                </Button>
              </div>
              {dineIn ? (
                <div className="col-span-2 flex items-center justify-between gap-1">
                  <span className="text-body font-medium">Guests</span>
                  <Stepper
                    small
                    label="Guests"
                    names={['Fewer guests', 'More guests']}
                    value={draft.covers}
                    max={100}
                    disabled={busy}
                    onChange={(covers) => change(setDetails(draft, { covers }))}
                  />
                </div>
              ) : null}
              {delivery ? (
                <p className="col-span-2 -mt-0.5 line-clamp-2 text-caption break-words text-muted-foreground">
                  {deliveryText(delivery)}
                </p>
              ) : null}
            </div>

            <ul
              aria-label="Items"
              className="-mx-0.5 flex min-h-10.5 flex-col gap-1.5 overflow-y-auto border-y px-0.5 py-2 [@media(max-height:859px)]:py-1"
            >
              {order.lines.length === 0 ? (
                <li className="py-1 text-center text-body text-muted-foreground">
                  Nothing yet. Tap an item to add it.
                </li>
              ) : null}
              {order.lines.map((l) => {
                const changed = changes.find((c) => c.lineId === l.id);
                const photoId = menu.categories
                  .flatMap((c) => c.items)
                  .find((i) => i.id === l.menuItemId)?.photoId;
                return (
                  <li key={l.id} {...rowProps(l.id)} className="grid shrink-0 gap-1">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={busy}
                        aria-label={`Change ${l.name}`}
                        onClick={() => setEditing(l.id)}
                        className="flex min-h-6 min-w-0 flex-1 items-center gap-1 rounded-lg text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                      >
                        <ItemPhoto id={photoId} className="size-5 max-xl:hidden" />
                        <LineDetails line={l}>
                          <span className="flex flex-wrap items-center gap-0.5">
                            <span className="text-caption text-muted-foreground tabular-nums">
                              {formatMoney(l.unitPriceMinor)}
                            </span>
                            {l.seat ? <Tag tone="neutral">Seat {l.seat}</Tag> : null}
                            {l.course > 1 ? (
                              <Tag tone="neutral">
                                {menu.courseNames[l.course - 1] ?? `Course ${l.course}`}
                              </Tag>
                            ) : null}
                          </span>
                        </LineDetails>
                      </button>
                      <Stepper
                        small
                        label={`Quantity of ${l.name}`}
                        names={[
                          l.quantity === 1 ? `Remove ${l.name}` : `One less ${l.name}`,
                          `One more ${l.name}`,
                        ]}
                        min={0}
                        value={l.quantity}
                        disabled={busy}
                        onChange={(quantity) =>
                          change(
                            quantity === 0
                              ? removeLine(draft, l.id)
                              : editLine(draft, l.id, { quantity }),
                          )
                        }
                      />
                      <span className="min-w-7.5 text-right text-body font-medium tabular-nums">
                        {formatMoney(l.unitPriceMinor * l.quantity)}
                      </span>
                    </div>
                    {changed ? (
                      <div
                        role="alert"
                        className="flex flex-wrap items-center gap-1 rounded-lg bg-warning-soft p-1 text-body"
                      >
                        <span className="min-w-0 flex-1 basis-20">
                          {changed.kind === 'sold_out'
                            ? `${l.name} is sold out.`
                            : changed.kind === 'price'
                              ? `${l.name} costs ${formatMoney(changed.unitPriceMinor!)} now, not ${formatMoney(l.unitPriceMinor)}.`
                              : `The options of ${l.name} have changed. Take it off and add it again.`}
                        </span>
                        {changed.kind === 'price' ? (
                          <Button
                            size="touch"
                            onClick={() =>
                              change(
                                editLine(draft, l.id, { unitPriceMinor: changed.unitPriceMinor! }),
                              )
                            }
                          >
                            Use {formatMoney(changed.unitPriceMinor!)}
                          </Button>
                        ) : null}
                        <Button
                          size="touch"
                          variant="outline"
                          onClick={() => change(removeLine(draft, l.id))}
                        >
                          Take it off
                        </Button>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>

            <Totals
              roomy
              order={order}
              discounts={
                <>
                  <dt className="flex items-center gap-1 text-muted-foreground">
                    Discount
                    <Button
                      variant="outline"
                      className={cn(FINGER, 'min-w-0 rounded-lg px-1 text-caption')}
                      disabled={busy || draft.lines.length === 0}
                      aria-label={`Discount: ${off ?? 'none'}`}
                      onClick={() => setDiscounting(true)}
                    >
                      <span className="truncate">
                        {off ?? (draft.discount ? 'Choose' : 'None')}
                      </span>
                      <ChevronDown aria-hidden />
                    </Button>
                    {draft.discount ? (
                      <Button
                        variant="ghost"
                        className="-my-0.75 size-6 px-0"
                        aria-label="Take the discount off"
                        disabled={busy}
                        onClick={() => change(setDetails(draft, { discount: null }))}
                      >
                        <X aria-hidden />
                      </Button>
                    ) : null}
                  </dt>
                  <dd className="self-center text-right font-medium">
                    −{formatMoney(order.discountMinor ?? 0)}
                  </dd>
                </>
              }
            />

            {error ? (
              <p
                role="alert"
                className="rounded-md bg-danger-soft px-1.5 py-1 text-body text-danger"
              >
                {error}
              </p>
            ) : null}
            <div className="flex shrink-0 gap-1.5">
              <Button
                variant="outline"
                className="size-7 rounded-lg px-0 [&_svg]:size-3"
                aria-label="Clear the order"
                title="Clear the order"
                disabled={busy || (isEmpty(draft) && !draft.tableId)}
                onClick={() => setClearing(true)}
              >
                <Delete aria-hidden />
              </Button>
              <Button
                size="lg"
                className={cn(OFF, 'min-w-0 flex-1 rounded-lg text-body-lg')}
                disabled={busy || waits !== null}
                aria-describedby={waits ? 'new-order-waits' : undefined}
                onClick={tapPlace}
              >
                {busy ? 'Placing…' : 'Place order'}
              </Button>
            </div>
            {waits && draft.lines.length > 0 ? (
              <p id="new-order-waits" className="text-body text-muted-foreground">
                {waits}
              </p>
            ) : null}
          </aside>
        </div>
      </main>

      {line ? (
        <LineDialog
          line={line}
          courseNames={menu.courseNames}
          covers={dineIn ? draft.covers : null}
          onClose={() => setEditing(null)}
          onSave={(patch) => {
            setEditing(null);
            change(editLine(draft, line.id, patch));
          }}
          onRemove={() => {
            setEditing(null);
            change(removeLine(draft, line.id));
          }}
        />
      ) : null}

      {addressing ? (
        <DeliveryDialog
          delivery={draft.delivery ?? null}
          name={draft.customer?.name ?? ''}
          onClose={() => setAddressing(false)}
          onSave={(to) => {
            setAddressing(false);
            change(setDetails(draft, { delivery: to }));
          }}
        />
      ) : null}

      {naming ? (
        <CustomerDialog
          order={{ locationId, customerId: draft.customer?.id ?? null }}
          onClose={() => setNaming(false)}
          onChoose={(c) => {
            setNaming(false);
            change(setDetails(draft, { customer: c ? { id: c.id, name: c.name } : null }));
          }}
        />
      ) : null}

      {discounting ? (
        <DiscountDialog
          draft
          // The discount it has is replaced, not added to.
          order={order}
          menu={menu}
          canDiscount={me.canDiscount}
          offline={relayDown}
          onClose={() => setDiscounting(false)}
          onGive={async ({ discountId, kind, value, reason }) => {
            setDiscounting(false);
            change(setDetails(draft, { discount: { discountId, kind, value, reason } }));
          }}
        />
      ) : null}

      {asking && draft.discount ? (
        <ApprovalDialog
          title={`${off ?? OTHER_DISCOUNT}: ${formatMoney(order.discountMinor ?? 0)} off this order`}
          description={
            limit && draft.discount.discountId
              ? 'more than staff can give'
              : 'typed by hand, so a manager gives it'
          }
          reasons={DISCOUNT_REASONS}
          reason={draft.discount.reason ?? undefined}
          needsApproval={!me.canDiscount || relayDown}
          permission="orders:discount"
          offline={relayDown}
          destructive={false}
          confirmLabel={me.canDiscount && !relayDown ? 'Place order' : 'Approve and place order'}
          note={`The order is placed with it, or not at all. To pay: ${formatMoney(order.subtotalMinor)} + ${formatMoney(order.taxMinor)} tax = ${formatMoney(order.totalMinor)}`}
          onClose={() => setAsking(false)}
          onConfirm={(why, approval) => place(approval ?? null, why)}
        />
      ) : null}

      <Modal open={clearing} onOpenChange={setClearing}>
        <ModalContent
          title="Clear this order?"
          description="Everything on it is taken off. It was not placed, so nothing is cancelled anywhere."
          className="max-w-56"
        >
          <ModalFooter>
            <Button variant="outline" size="lg" onClick={() => setClearing(false)}>
              Keep it
            </Button>
            <Button
              variant="destructive"
              size="lg"
              onClick={() => {
                setClearing(false);
                void clear();
              }}
            >
              Clear the order
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      <Modal open={clash !== null} onOpenChange={(o) => !o && setClash(null)}>
        {clash?.kind === 'table' ? (
          <ModalContent
            title={`Table ${clash.name} has been taken`}
            description="Somebody opened a bill for it while you were taking this order. Nothing was added to that bill, and your order is still here."
            className="max-w-64"
          >
            <ModalFooter className="flex-wrap">
              {clash.orderId ? (
                <Button variant="outline" size="lg" onClick={() => onOpen(clash.orderId!)}>
                  Open that bill
                </Button>
              ) : null}
              <Button
                size="lg"
                onClick={() => {
                  setClash(null);
                  change(setDetails(draft, { tableId: null }));
                }}
              >
                Choose another table
              </Button>
            </ModalFooter>
          </ModalContent>
        ) : clash ? (
          <ModalContent
            title="This order was placed already"
            description={clash.message}
            className="max-w-64"
          >
            <ModalFooter className="flex-wrap">
              <Button variant="outline" size="lg" onClick={() => setClash(null)}>
                Back
              </Button>
              <Button
                size="lg"
                onClick={() => void drafts.clear(key).then(() => onOpen(clash.orderId))}
              >
                Open that order
              </Button>
            </ModalFooter>
          </ModalContent>
        ) : null}
      </Modal>
    </>
  );
}
