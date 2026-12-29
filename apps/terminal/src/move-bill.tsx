import { newId, type Floor, type Order, type StaffListItem } from '@tably/domain';
import { Button, cn, Modal, ModalContent, ModalFooter } from '@tably/ui';
import { Minus, Plus } from 'lucide-react';
import { useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, ApiError } from './api';
import { ApprovalDialog } from './approval';
import {
  freeTables,
  movable,
  moveCount,
  openBills,
  stuckBill,
  unlocks,
  type OpenBill,
} from './bills';
import { useOnlineOrders } from './online-feed';
import { formatMoney } from './selection';
import { orderRef, shortName, ShellContext, type Staff } from './shell';

/*
 * Move a table, join two bills, move some items, hand a bill over (design: move-menu, move-table, join-bills, move-items,
 * hand-over). All of it needs the server; the order screen opens this only while it answers and nothing waits to be sent.
 */

const titleOf = (o: Pick<Order, 'tableName'>) =>
  o.tableName ? `Table ${o.tableName}` : 'Takeaway';
/** The same inside a sentence. */
const inText = (o: Pick<Order, 'tableName'>) =>
  o.tableName ? `table ${o.tableName}` : 'the takeaway';
const guests = (n: number) => `${n} guest${n === 1 ? '' : 's'}`;

/** A manager's PIN opens another waiter's bill for a while (design: protected-pin). */
export function UnlockDialog({
  orderId,
  orderNumber,
  waiter,
  me,
  onClose,
  onOpened,
}: {
  orderId: string;
  orderNumber: number | null;
  waiter: string;
  me: Staff;
  onClose: () => void;
  onOpened: () => void;
}) {
  return (
    <ApprovalDialog
      title={`Change ${shortName(waiter)}’s bill${orderNumber ? ` ${orderRef(orderNumber)}` : ''}`}
      description="open to you for 15 minutes"
      reason={`It is ${waiter}’s bill`}
      needsApproval
      permission="orders:change_others"
      destructive={false}
      confirmLabel="Open the bill"
      note="Kept with the bill: who asked and who approved. It stays their bill."
      onClose={onClose}
      onConfirm={async (_reason, approval) => {
        await api.unlock(orderId, approval!);
        unlocks.add(me.membershipId, orderId);
        onOpened();
      }}
    />
  );
}

/** Something to tap: a table, a bill, a person. */
function Tile({
  title,
  detail,
  selected,
  disabled,
  onClick,
}: {
  title: string;
  detail: string;
  selected?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'grid min-h-8 content-center rounded-lg border-2 px-1.5 py-1 text-left transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-60',
        selected ? 'border-primary bg-primary-soft' : 'border-border bg-surface hover:bg-muted',
      )}
    >
      <span className="truncate text-title-sm font-semibold">{title}</span>
      <span className="text-body text-muted-foreground">{detail}</span>
    </button>
  );
}

function Count({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (n: number) => void;
}) {
  return (
    <span className="flex shrink-0 items-center gap-0.5" role="group" aria-label={label}>
      <Button
        variant="outline"
        size="icon"
        className="size-5.5"
        aria-label={`Fewer: ${label}`}
        disabled={value <= min}
        onClick={() => onChange(value - 1)}
      >
        <Minus aria-hidden />
      </Button>
      <span className="w-4 text-center text-title-sm font-semibold tabular-nums" aria-live="polite">
        {value}
      </span>
      <Button
        variant="outline"
        size="icon"
        className="size-5.5"
        aria-label={`More: ${label}`}
        disabled={value >= max}
        onClick={() => onChange(value + 1)}
      >
        <Plus aria-hidden />
      </Button>
      <span className="min-w-4 text-body text-muted-foreground">of {max}</span>
    </span>
  );
}

interface Step {
  order: Order;
  me: Staff;
  floor: Floor;
  /** The bill and the floor as they are now: another tablet changed something. */
  refresh: () => Promise<void>;
  onBack: () => void;
  onOpen: (orderId: string) => void;
  onDone: (order: Order, info: string) => void;
}

/**
 * Send one action. Its id stays the same while the dialog is open, so asking again after a lost answer does it once. A bill
 * that is somebody else's asks for a manager's PIN and then goes on.
 */
function useAction({ me, refresh }: Pick<Step, 'me' | 'refresh'>) {
  const [id] = useState(newId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [locked, setLocked] = useState<{
    orderId: string;
    waiter: string;
    again: () => Promise<void>;
  } | null>(null);
  const run = async (work: (id: string) => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work(id);
      return;
    } catch (e) {
      const whose = (e instanceof ApiError ? e.details : null) as {
        orderId?: string;
        serverName?: string;
      } | null;
      if (e instanceof ApiError && e.code === 'NOT_YOUR_BILL' && whose?.orderId) {
        unlocks.remove(me.membershipId, whose.orderId);
        setLocked({
          orderId: whose.orderId,
          waiter: whose.serverName ?? 'another waiter',
          again: () => run(work),
        });
      } else if (e instanceof ApiError && e.code === 'VERSION_CONFLICT') {
        await refresh().catch(() => undefined);
        setError('Another device changed one of the bills. This is how it is now: look again.');
      } else {
        setError(e instanceof ApiError ? e.message : 'Something went wrong');
        // The table was taken, or the bill closed: what can be chosen has changed.
        if (e instanceof ApiError && e.status === 409) await refresh().catch(() => undefined);
      }
    }
    setBusy(false);
  };
  const pin = locked ? (
    <UnlockDialog
      orderId={locked.orderId}
      orderNumber={null}
      waiter={locked.waiter}
      me={me}
      onClose={() => setLocked(null)}
      onOpened={() => {
        setLocked(null);
        void locked.again();
      }}
    />
  ) : null;
  return { busy, error, run, pin };
}

function StepDialog({
  title,
  description,
  className,
  error,
  confirm,
  disabled,
  onBack,
  onConfirm,
  onClose,
  children,
}: {
  title: string;
  description: string;
  className: string;
  error: string | null;
  confirm: string;
  disabled: boolean;
  onBack: () => void;
  onConfirm: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Modal open onOpenChange={(o) => !o && onClose()}>
      <ModalContent title={title} description={description} className={className}>
        <div className="max-h-[56dvh] overflow-auto p-0.25">{children}</div>
        {error ? (
          <p
            role="alert"
            className="rounded-lg bg-danger-soft px-1.5 py-1 text-body-lg text-danger"
          >
            {error}
          </p>
        ) : null}
        <ModalFooter>
          <Button variant="outline" size="lg" onClick={onBack}>
            Back
          </Button>
          <Button size="lg" disabled={disabled} onClick={onConfirm}>
            {confirm}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

const Nothing = ({ children }: { children: ReactNode }) => (
  <p className="text-body-lg text-muted-foreground">{children}</p>
);

function MoveTable({ order, me, floor, refresh, onBack, onDone, onClose }: Step & Closing) {
  const [tableId, setTableId] = useState<string | null>(null);
  const { busy, error, run, pin } = useAction({ me, refresh });
  const areas = freeTables(floor);
  const table = areas.flatMap((a) => a.tables).find((t) => t.id === tableId);
  if (pin) return pin;
  return (
    <StepDialog
      title={`Move ${inText(order)}`}
      description="Choose a free table"
      className="max-w-95"
      error={error}
      confirm={table ? `Move to ${table.name}` : 'Move'}
      disabled={!table || busy}
      onBack={onBack}
      onClose={onClose}
      onConfirm={() =>
        void run(async (id) =>
          onDone(
            await api.moveTable(order.id, { id, tableId: table!.id, version: order.version }),
            `Moved to table ${table!.name}`,
          ),
        )
      }
    >
      <div className="grid gap-2">
        {areas.length === 0 ? <Nothing>No table is free.</Nothing> : null}
        {areas.map((a) => (
          <section key={a.area} aria-label={a.area} className="grid gap-1">
            <h3 className="text-title-sm font-semibold">{a.area}</h3>
            <div className="grid grid-cols-4 gap-1">
              {a.tables.map((t) => (
                <Tile
                  key={t.id}
                  title={t.name}
                  detail={`${t.seats} seat${t.seats === 1 ? '' : 's'}`}
                  selected={t.id === tableId}
                  onClick={() => setTableId(t.id)}
                />
              ))}
            </div>
          </section>
        ))}
      </div>
    </StepDialog>
  );
}

/** The bill that was chosen, as it is now: its version goes along, and whether it can take items. */
function useChosenBill(id: string | null, isOnline: (orderId: string) => boolean) {
  const [bill, setBill] = useState<Order | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const load = useCallback(async (orderId: string) => {
    setFailed(null);
    try {
      setBill(await api.order(orderId));
    } catch (e) {
      setFailed(e instanceof ApiError ? e.message : 'Could not load that bill');
    }
  }, []);
  const chosen = bill?.id === id ? bill : null;
  return {
    bill: chosen,
    stuck: failed ?? (chosen ? stuckBill(chosen, isOnline(chosen.id)) : null),
    load,
  };
}

function useIsOnline() {
  const { feed } = useOnlineOrders();
  return (orderId: string) => (feed.list?.orders ?? []).some((o) => o.orderId === orderId);
}

const billDetail = (b: OpenBill) =>
  [
    b.name.startsWith('Takeaway') ? null : guests(b.covers),
    b.waiter ? shortName(b.waiter) : null,
    formatMoney(b.totalMinor),
  ]
    .filter(Boolean)
    .join(' · ');

function JoinBills({ order, me, floor, refresh, onBack, onOpen, onClose }: Step & Closing) {
  const [toId, setToId] = useState<string | null>(null);
  const { bill: into, stuck, load } = useChosenBill(toId, useIsOnline());
  const { busy, error, run, pin } = useAction({
    me,
    refresh: async () => {
      await refresh();
      if (toId) await load(toId);
    },
  });
  if (pin) return pin;
  const bills = openBills(floor, order.id);
  const chosen = bills.find((b) => b.id === toId);
  const waiter = into?.serverName ?? into?.openedByName;
  return (
    <StepDialog
      title={`Join bill ${orderRef(order.orderNumber)} with`}
      description={`Everything on ${inText(order)} goes onto the bill you choose`}
      className="max-w-102"
      error={error}
      confirm={into ? `Join into ${orderRef(into.orderNumber)}` : 'Join'}
      disabled={!into || stuck !== null || busy}
      onBack={onBack}
      onClose={onClose}
      onConfirm={() =>
        void run(async (id) => {
          const joined = await api.mergeOrder(order.id, {
            id,
            toOrderId: into!.id,
            version: order.version,
            toVersion: into!.version,
          });
          onOpen(joined.id);
        })
      }
    >
      <div className="grid grid-cols-2 gap-3">
        <div className="grid content-start gap-1" role="group" aria-label="Open bills">
          {bills.length === 0 ? <Nothing>There is no other open bill.</Nothing> : null}
          {bills.map((b) => (
            <Tile
              key={b.id}
              title={b.name}
              detail={billDetail(b)}
              selected={b.id === toId}
              onClick={() => {
                setToId(b.id);
                void load(b.id);
              }}
            />
          ))}
        </div>
        <div className="grid content-start gap-1.5">
          {stuck ? (
            <p role="note" className="rounded-lg bg-warning-soft px-1.5 py-1 text-body-lg">
              {stuck}.
            </p>
          ) : into && chosen ? (
            <>
              <h3 className="text-title-sm font-semibold">After joining</h3>
              <dl className="grid grid-cols-[1fr_auto] gap-y-1 text-body-lg tabular-nums">
                <dt>
                  {titleOf(order)}, {orderRef(order.orderNumber)}
                </dt>
                <dd className="text-right">{formatMoney(order.totalMinor)}</dd>
                <dt>{chosen.label}</dt>
                <dd className="text-right">{formatMoney(into.totalMinor)}</dd>
                <dt className="border-t pt-1 font-semibold">{chosen.label}</dt>
                <dd className="border-t pt-1 text-right font-semibold" aria-label="Joined total">
                  {formatMoney(order.totalMinor + into.totalMinor)}
                </dd>
              </dl>
              <p className="text-body-lg text-muted-foreground">
                {guests(Math.min(100, order.covers + into.covers))}
                {waiter ? ` · waiter ${shortName(waiter)}` : ''}
                <br />
                Every item keeps its price and discount.
              </p>
              <p className="rounded-lg bg-warning-soft px-1.5 py-1 text-body-lg">
                This cannot be undone. Items can be moved back one by one.
              </p>
            </>
          ) : (
            <Nothing>Choose the bill to keep.</Nothing>
          )}
        </div>
      </div>
    </StepDialog>
  );
}

function MoveItemsStep({ order, me, floor, refresh, onBack, onDone, onClose }: Step & Closing) {
  const [chosen, setChosen] = useState<Record<string, number>>({});
  const [to, setTo] = useState<{ table: string } | { bill: string } | null>(null);
  const [covers, setCovers] = useState(1);
  const billId = to && 'bill' in to ? to.bill : null;
  const { bill: onto, stuck, load } = useChosenBill(billId, useIsOnline());
  const { busy, error, run, pin } = useAction({
    me,
    refresh: async () => {
      await refresh();
      if (billId) await load(billId);
    },
  });
  if (pin) return pin;
  const areas = freeTables(floor);
  const tables = areas.flatMap((a) => a.tables);
  const bills = openBills(floor, order.id);
  const table = to && 'table' in to ? tables.find((t) => t.id === to.table) : undefined;
  const bill = bills.find((b) => b.id === billId);
  const { lines, items, all } = moveCount(order, chosen);
  const what = items > 0 ? `${items} item${items === 1 ? '' : 's'}` : 'items';
  const where = table?.name ?? bill?.name;
  return (
    <StepDialog
      title={`Move items from ${inText(order)}`}
      description="Choose what goes, then where"
      className="max-w-120"
      error={error}
      confirm={where ? `Move ${what} to ${where}` : `Move ${what}`}
      disabled={items === 0 || all || busy || !(table || (onto && !stuck))}
      onBack={onBack}
      onClose={onClose}
      onConfirm={() =>
        void run(async (id) => {
          const moved = await api.moveItems(order.id, {
            id,
            version: order.version,
            lines,
            covers: Math.min(covers, order.covers),
            ...(table ? { tableId: table.id } : { toOrderId: onto!.id, toVersion: onto!.version }),
          });
          const there = moved.to.tableName ? `table ${moved.to.tableName}` : 'the takeaway';
          onDone(moved.from, `Moved ${what} to ${there}, ${orderRef(moved.to.orderNumber)}`);
        })
      }
    >
      <div className="grid grid-cols-2 gap-3">
        <div className="grid content-start gap-1" role="group" aria-label="Items">
          <h3 className="text-title-sm font-semibold">Items</h3>
          {movable(order).map((l) => {
            const n = chosen[l.id] ?? 0;
            return (
              <div
                key={l.id}
                className={cn(
                  'flex min-h-8 items-center gap-1 rounded-lg border-2 px-1.5 py-1',
                  n > 0 ? 'border-primary bg-primary-soft' : 'border-border bg-surface',
                )}
              >
                <span className="min-w-0 flex-1 leading-tight">
                  <span className="block truncate text-title-sm font-semibold">{l.name}</span>
                  <span className="block truncate text-body text-muted-foreground">
                    {l.modifiers.map((m) => `${m.name} · `).join('')}
                    {formatMoney(l.unitPriceMinor)} each
                    {l.status === 'pending' ? ' · not sent' : ''}
                  </span>
                </span>
                <Count
                  label={l.name}
                  value={n}
                  min={0}
                  max={l.quantity}
                  onChange={(q) => setChosen({ ...chosen, [l.id]: q })}
                />
              </div>
            );
          })}
          {all ? (
            <p role="note" className="rounded-lg bg-warning-soft px-1.5 py-1 text-body-lg">
              That is everything. Go back, and move the table or join the bills instead.
            </p>
          ) : null}
        </div>
        <div className="grid content-start gap-1">
          <h3 className="text-title-sm font-semibold">To a free table</h3>
          {tables.length === 0 ? <Nothing>No table is free.</Nothing> : null}
          <div className="grid grid-cols-4 gap-1" role="group" aria-label="Free tables">
            {tables.map((t) => (
              <Tile
                key={t.id}
                title={t.name}
                detail={`${t.seats} seat${t.seats === 1 ? '' : 's'}`}
                selected={t.id === table?.id}
                onClick={() => setTo({ table: t.id })}
              />
            ))}
          </div>
          {table && order.covers > 1 ? (
            <div className="flex items-center justify-between gap-1 text-body-lg">
              Guests who go along
              <Count
                label="Guests who go along"
                value={Math.min(covers, order.covers)}
                min={1}
                max={order.covers}
                onChange={setCovers}
              />
            </div>
          ) : null}
          <h3 className="mt-1 text-title-sm font-semibold">Or onto an open bill</h3>
          {bills.length === 0 ? <Nothing>There is no other open bill.</Nothing> : null}
          <div className="grid grid-cols-2 gap-1" role="group" aria-label="Open bills">
            {bills.map((b) => (
              <Tile
                key={b.id}
                title={b.name}
                detail={billDetail(b)}
                selected={b.id === billId}
                onClick={() => {
                  setTo({ bill: b.id });
                  void load(b.id);
                }}
              />
            ))}
          </div>
          {stuck ? (
            <p role="note" className="rounded-lg bg-warning-soft px-1.5 py-1 text-body-lg">
              {stuck}.
            </p>
          ) : null}
        </div>
      </div>
    </StepDialog>
  );
}

function HandOver({ order, me, refresh, onBack, onDone, onClose }: Step & Closing) {
  const shell = useContext(ShellContext);
  const [staff, setStaff] = useState<StaffListItem[]>(shell.staff);
  const [toId, setToId] = useState<string | null>(null);
  const { busy, error, run, pin } = useAction({ me, refresh });
  // Who is on shift now, not when this tablet was signed in.
  useEffect(() => {
    let live = true;
    api.staff().then(
      (s) => live && setStaff(s.staff),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);
  if (pin) return pin;
  const people = staff
    .filter((s) => s.membershipId !== order.serverMembershipId)
    .sort((a, b) => Number(b.onShift) - Number(a.onShift));
  const to = people.find((s) => s.membershipId === toId);
  return (
    <StepDialog
      title={`Give ${inText(order)} to`}
      description="Reports keep who opened the bill and who took each payment"
      className="max-w-80"
      error={error}
      confirm={to ? `Hand over to ${to.displayName.split(' ')[0]}` : 'Hand over'}
      disabled={!to || busy}
      onBack={onBack}
      onClose={onClose}
      onConfirm={() =>
        void run(async (id) => {
          const given = await api.handOver(order.id, {
            id,
            version: order.version,
            membershipId: to!.membershipId,
          });
          // What a PIN opened ends with a handover.
          unlocks.remove(me.membershipId, order.id);
          onDone(given, `This is ${to!.displayName}’s bill now`);
        })
      }
    >
      <div className="grid gap-1" role="group" aria-label="Staff">
        {people.length === 0 ? <Nothing>Nobody else can sign in here.</Nothing> : null}
        {people.map((s) => (
          <Tile
            key={s.membershipId}
            title={s.membershipId === me.membershipId ? `${s.displayName} (you)` : s.displayName}
            detail={`${(s.roleName ?? s.role).replace(/^./, (c) => c.toUpperCase())}${s.onShift ? ' · on shift' : ''}`}
            selected={s.membershipId === toId}
            onClick={() => setToId(s.membershipId)}
          />
        ))}
      </div>
    </StepDialog>
  );
}

interface Closing {
  onClose: () => void;
}

/** The four things to do with a bill as a whole, and the dialog of the one that was chosen. */
export function MoveBillDialog({
  order,
  me,
  onOrder,
  onOpen,
  onDone,
  onClose,
}: {
  order: Order;
  me: Staff;
  /** Read again: another device changed it. */
  onOrder: (order: Order) => void;
  /** Go to another bill: this one was joined into it. */
  onOpen: (orderId: string) => void;
  onDone: (order: Order, info: string) => void;
  onClose: () => void;
}) {
  const [step, setStep] = useState<'table' | 'join' | 'items' | 'hand' | null>(null);
  const [floor, setFloor] = useState<Floor | null>(null);
  const [error, setError] = useState<string | null>(null);
  const isOnline = useIsOnline();
  const { id, locationId } = order;
  const load = useCallback(async () => setFloor(await api.floor(locationId)), [locationId]);
  useEffect(() => {
    let live = true;
    api.floor(locationId).then(
      (f) => live && setFloor(f),
      (e: unknown) =>
        live && setError(e instanceof ApiError ? e.message : 'Could not load the floor'),
    );
    return () => {
      live = false;
    };
  }, [locationId]);

  if (step && floor) {
    const props = {
      order,
      me,
      floor,
      refresh: async () => {
        await load();
        onOrder(await api.order(id));
      },
      onBack: () => setStep(null),
      onOpen,
      onDone,
      onClose,
    };
    if (step === 'table') return <MoveTable {...props} />;
    if (step === 'join') return <JoinBills {...props} />;
    if (step === 'items') return <MoveItemsStep {...props} />;
    return <HandOver {...props} />;
  }

  const stuck = stuckBill(order, isOnline(id));
  const items = movable(order).reduce((n, l) => n + l.quantity, 0);
  return (
    <Modal open onOpenChange={(o) => !o && onClose()}>
      <ModalContent
        title={`${titleOf(order)}, bill ${orderRef(order.orderNumber)}`}
        description="What do you want to do?"
        className="max-w-90"
      >
        <div className="grid grid-cols-2 gap-1.5">
          <Tile
            title="Move to another table"
            detail={order.tableId ? 'The whole order, to a free table' : 'A takeaway has no table'}
            disabled={!floor || !order.tableId}
            onClick={() => setStep('table')}
          />
          <Tile
            title="Join with another bill"
            detail={stuck ?? 'Everything goes onto that bill'}
            disabled={!floor || stuck !== null}
            onClick={() => setStep('join')}
          />
          <Tile
            title="Move some items"
            detail={
              stuck ??
              (items < 2 ? 'There are not two items on it' : 'To another bill or a free table')
            }
            disabled={!floor || stuck !== null || items < 2}
            onClick={() => setStep('items')}
          />
          <Tile
            title="Hand over"
            detail="To another waiter"
            disabled={!floor}
            onClick={() => setStep('hand')}
          />
        </div>
        {error ? (
          <p role="alert" className="text-body-lg text-danger">
            {error}
          </p>
        ) : null}
        <p className="text-body-lg text-muted-foreground">
          Nothing is sent to the kitchen again. The kitchen screen shows the new table.
        </p>
        <ModalFooter>
          <Button variant="outline" size="lg" onClick={onClose}>
            Cancel
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
