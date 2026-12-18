import type { Order, OrderLine, PairedDevice, PosMenu } from '@tably/domain';
import { Badge, Button, Modal, ModalContent, ModalFooter } from '@tably/ui';
import { ArrowLeft, ChefHat, Lock, Minus, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Staff } from './App';
import { api, ApiError } from './api';
import { clock } from './floor';
import { firstProblem, formatMoney, toggleOption, unitPrice, type PosItem } from './selection';

const COURSES = [1, 2, 3, 4];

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
    <div className="flex items-center gap-1" role="group" aria-label={label}>
      <span className="text-sm text-muted-foreground">{label}</span>
      {options.map((o) => (
        <Button
          key={String(o)}
          size="sm"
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
    <div className="flex items-center gap-1" role="group" aria-label={label}>
      <Button
        variant="outline"
        size="icon"
        aria-label="Decrease"
        disabled={value <= 1}
        onClick={() => onChange(value - 1)}
      >
        <Minus aria-hidden />
      </Button>
      <span className="w-4 text-center text-lg font-semibold" aria-live="polite">
        {value}
      </span>
      <Button
        variant="outline"
        size="icon"
        aria-label="Increase"
        disabled={value >= 99}
        onClick={() => onChange(value + 1)}
      >
        <Plus aria-hidden />
      </Button>
    </div>
  );
}

function ModifierDialog({
  item,
  onClose,
  onAdd,
}: {
  item: PosItem;
  onClose: () => void;
  onAdd: (optionIds: string[], quantity: number, note: string) => void;
}) {
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [quantity, setQuantity] = useState(1);
  const [note, setNote] = useState('');
  const problem = firstProblem(item, chosen);
  return (
    <Modal open onOpenChange={(o) => !o && onClose()}>
      <ModalContent
        title={item.name}
        description={item.description ?? undefined}
        className="max-h-[90dvh] overflow-auto"
      >
        {item.modifierGroups.map((g) => (
          <fieldset key={g.id} className="grid gap-1">
            <legend className="text-sm font-semibold">
              {g.name}{' '}
              <span className="font-normal text-muted-foreground">
                {g.minSelect > 0 ? 'required' : 'optional'}
                {g.maxSelect > 1 ? `, up to ${g.maxSelect}` : ''}
              </span>
            </legend>
            <div className="flex flex-wrap gap-1">
              {g.options.map((o) => (
                <Button
                  key={o.id}
                  variant={chosen.has(o.id) ? 'primary' : 'outline'}
                  aria-pressed={chosen.has(o.id)}
                  onClick={() => setChosen((c) => toggleOption(g, c, o.id))}
                >
                  {o.name}
                  {o.priceDeltaMinor !== 0
                    ? ` ${o.priceDeltaMinor > 0 ? '+' : ''}${formatMoney(o.priceDeltaMinor)}`
                    : ''}
                </Button>
              ))}
            </div>
          </fieldset>
        ))}
        <input
          aria-label="Note for the kitchen"
          placeholder="Note for the kitchen (optional)"
          value={note}
          maxLength={200}
          onChange={(e) => setNote(e.target.value)}
          className="h-5 rounded-md border bg-background px-1.5 text-sm"
        />
        {problem ? <p className="text-sm text-muted-foreground">{problem}</p> : null}
        <ModalFooter className="items-center justify-between">
          <Stepper value={quantity} onChange={setQuantity} label="Quantity" />
          <Button
            disabled={problem !== null}
            onClick={() => onAdd([...chosen], quantity, note.trim())}
          >
            Add · {formatMoney(unitPrice(item, chosen) * quantity)}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

function LineDialog({
  line,
  covers,
  canVoid,
  onClose,
  onSave,
  onRemove,
}: {
  line: OrderLine;
  covers: number;
  canVoid: boolean;
  onClose: () => void;
  onSave: (patch: {
    quantity: number;
    seat: number | null;
    course: number;
    note: string | null;
  }) => void;
  onRemove: (reason?: string) => void;
}) {
  const [quantity, setQuantity] = useState(line.quantity);
  const [seat, setSeat] = useState<number | null>(line.seat);
  const [course, setCourse] = useState(line.course);
  const [note, setNote] = useState(line.note ?? '');
  const [reason, setReason] = useState('');
  const sent = line.status === 'sent';
  return (
    <Modal open onOpenChange={(o) => !o && onClose()}>
      <ModalContent
        title={line.name}
        description={
          sent
            ? `Sent to the kitchen at ${clock(line.sentAt ?? new Date().toISOString())}`
            : undefined
        }
      >
        {sent ? (
          canVoid ? (
            <>
              <input
                aria-label="Reason for the void"
                placeholder="Reason (required)"
                value={reason}
                maxLength={200}
                onChange={(e) => setReason(e.target.value)}
                className="h-5 rounded-md border bg-background px-1.5 text-sm"
              />
              <ModalFooter>
                <Button
                  variant="destructive"
                  disabled={reason.trim() === ''}
                  onClick={() => onRemove(reason.trim())}
                >
                  <Trash2 aria-hidden /> Void item
                </Button>
              </ModalFooter>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              Items already sent can only be voided by a manager.
            </p>
          )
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
            <Chips label="Course" value={course} options={COURSES} onChange={setCourse} />
            <input
              aria-label="Note for the kitchen"
              placeholder="Note for the kitchen"
              value={note}
              maxLength={200}
              onChange={(e) => setNote(e.target.value)}
              className="h-5 rounded-md border bg-background px-1.5 text-sm"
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

function LineRow({ line, onClick }: { line: OrderLine; onClick: () => void }) {
  const void_ = line.status === 'void';
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        className={`flex w-full gap-1 rounded-md px-1 py-0.75 text-left hover:bg-muted ${void_ ? 'opacity-60' : ''}`}
      >
        <span className="w-3 shrink-0 font-semibold">{line.quantity}×</span>
        <span className="min-w-0 flex-1">
          <span className={`font-medium ${void_ ? 'line-through' : ''}`}>{line.name}</span>
          {line.modifiers.length > 0 ? (
            <span className="block text-xs text-muted-foreground">
              {line.modifiers.map((m) => m.name).join(', ')}
            </span>
          ) : null}
          {line.note ? (
            <span className="block text-xs italic text-muted-foreground">“{line.note}”</span>
          ) : null}
          <span className="mt-0.25 flex items-center gap-0.5">
            {line.seat ? <Badge>Seat {line.seat}</Badge> : null}
            {line.status === 'sent' ? (
              <Badge tone="success">
                <Lock className="size-1.5" aria-hidden /> Sent{' '}
                {line.sentAt ? clock(line.sentAt) : ''}
              </Badge>
            ) : null}
            {void_ ? <Badge tone="danger">Void</Badge> : null}
          </span>
        </span>
        <span className={`shrink-0 font-medium ${void_ ? 'line-through' : ''}`}>
          {formatMoney(line.netMinor)}
        </span>
      </button>
    </li>
  );
}

export function OrderScreen({
  orderId,
  device,
  me,
  onBack,
}: {
  orderId: string;
  device: PairedDevice['device'];
  me: Staff;
  onBack: () => void;
}) {
  const [order, setOrder] = useState<Order | null>(null);
  const [menu, setMenu] = useState<PosMenu | null>(null);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [seat, setSeat] = useState<number | null>(null);
  const [course, setCourse] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState<PosItem | null>(null);
  const [editing, setEditing] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    Promise.all([api.order(orderId), api.menu(device.locationId)]).then(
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

  /** Run a change against the current version; recover cleanly when another device got there first. */
  const run = useCallback(
    async (change: (version: number) => Promise<Order>, done?: string) => {
      if (!order) return;
      setBusy(true);
      setError(null);
      setInfo(null);
      try {
        setOrder(await change(order.version));
        if (done) setInfo(done);
      } catch (e) {
        if (e instanceof ApiError && (e.code === 'VERSION_CONFLICT' || e.code === 'LINE_SENT')) {
          setOrder(await api.order(orderId).catch(() => order));
          setError(
            'This order was changed on another device. It has been refreshed; please try again.',
          );
        } else if (e instanceof ApiError && e.code === 'ORDER_CLOSED') {
          onBack();
        } else {
          setError(e instanceof ApiError ? e.message : 'Something went wrong');
        }
      } finally {
        setBusy(false);
      }
    },
    [order, orderId, onBack],
  );

  const category = menu?.categories.find((c) => c.id === categoryId) ?? menu?.categories[0];
  const byCourse = useMemo(() => {
    const groups = new Map<number, OrderLine[]>();
    for (const l of order?.lines ?? []) groups.set(l.course, [...(groups.get(l.course) ?? []), l]);
    return [...groups.entries()].sort(([a], [b]) => a - b);
  }, [order]);

  if (!order || !menu) {
    return (
      <main className="m-auto flex flex-col items-center gap-1">
        {error ? (
          <p role="alert" className="text-danger">
            {error}
          </p>
        ) : (
          <p className="text-muted-foreground">Loading…</p>
        )}
        {error ? <Button onClick={onBack}>Back to the floor</Button> : null}
      </main>
    );
  }

  const addItem = (item: PosItem, optionIds: string[], quantity: number, note: string) =>
    run((version) =>
      api.addLine(order.id, {
        version,
        menuItemId: item.id,
        quantity,
        modifierOptionIds: optionIds,
        seat,
        course,
        note: note || null,
      }),
    );

  const editLine = order.lines.find((l) => l.id === editing) ?? null;
  const covers = order.covers;
  const title = order.tableName ? `Table ${order.tableName}` : 'Takeaway';
  const hasSent = order.lines.some((l) => l.status === 'sent');

  return (
    <main className="flex min-h-0 flex-1">
      <section className="flex min-w-0 flex-1 flex-col gap-1.5 p-2" aria-label="Menu">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={onBack}>
            <ArrowLeft aria-hidden /> Floor
          </Button>
          {order.type === 'dine_in' ? (
            <>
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
            </>
          ) : null}
          <Chips label="Course" value={course} options={COURSES} onChange={setCourse} />
        </div>

        <div className="flex gap-1 overflow-x-auto" role="tablist" aria-label="Menu categories">
          {menu.categories.map((c) => (
            <Button
              key={c.id}
              role="tab"
              aria-selected={c.id === category?.id}
              variant={c.id === category?.id ? 'primary' : 'outline'}
              onClick={() => setCategoryId(c.id)}
            >
              {c.name}
            </Button>
          ))}
        </div>

        <div className="grid flex-1 auto-rows-min grid-cols-2 gap-1.5 overflow-auto sm:grid-cols-3 xl:grid-cols-4">
          {category?.items.map((item) => (
            <button
              key={item.id}
              type="button"
              disabled={busy}
              onClick={() =>
                item.modifierGroups.length > 0 ? setPicking(item) : void addItem(item, [], 1, '')
              }
              className="flex min-h-10 flex-col justify-between rounded-lg border bg-background p-1.5 text-left transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            >
              <span className="font-medium">{item.name}</span>
              <span className="text-sm text-muted-foreground">
                {formatMoney(item.priceMinor)}
                {item.modifierGroups.length > 0 ? ' · options' : ''}
              </span>
            </button>
          ))}
          {category && category.items.length === 0 ? (
            <p className="col-span-full text-muted-foreground">
              Nothing available in this category.
            </p>
          ) : null}
        </div>
      </section>

      <aside aria-label="Order" className="flex w-48 shrink-0 flex-col border-l bg-background">
        <div className="border-b p-2">
          <div className="flex items-baseline justify-between">
            <h1 className="text-lg font-semibold">{title}</h1>
            <span className="text-sm text-muted-foreground">Order #{order.orderNumber}</span>
          </div>
          <div className="flex items-center justify-between text-sm text-muted-foreground">
            <span>
              {order.type === 'dine_in' ? `${covers} guest${covers === 1 ? '' : 's'} · ` : ''}
              {order.openedByName} · {clock(order.openedAt)}
            </span>
            {order.type === 'dine_in' ? (
              <span className="flex items-center gap-0.5">
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label="Fewer guests"
                  disabled={busy || covers <= 1}
                  onClick={() =>
                    void run((v) => api.updateOrder(order.id, { version: v, covers: covers - 1 }))
                  }
                >
                  <Minus aria-hidden />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label="More guests"
                  disabled={busy || covers >= 100}
                  onClick={() =>
                    void run((v) => api.updateOrder(order.id, { version: v, covers: covers + 1 }))
                  }
                >
                  <Plus aria-hidden />
                </Button>
              </span>
            ) : null}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-auto p-1" aria-label="Order lines">
          {order.lines.length === 0 ? (
            <p className="p-2 text-center text-sm text-muted-foreground">Tap an item to add it.</p>
          ) : null}
          {byCourse.map(([c, lines]) => (
            <section key={c} aria-label={`Course ${c}`}>
              <h2 className="px-1 pt-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Course {c}
              </h2>
              <ul>
                {lines.map((l) => (
                  <LineRow key={l.id} line={l} onClick={() => setEditing(l.id)} />
                ))}
              </ul>
            </section>
          ))}
        </div>

        <div className="grid gap-1 border-t p-2">
          {error ? (
            <p role="alert" className="rounded-md bg-danger/10 px-1.5 py-1 text-sm text-danger">
              {error}
            </p>
          ) : null}
          {info ? (
            <p role="status" className="text-sm text-success">
              {info}
            </p>
          ) : null}
          <dl className="grid grid-cols-2 gap-x-1 text-sm">
            <dt className="text-muted-foreground">Subtotal</dt>
            <dd className="text-right">{formatMoney(order.subtotalMinor)}</dd>
            <dt className="text-muted-foreground">Tax</dt>
            <dd className="text-right">{formatMoney(order.taxMinor)}</dd>
            <dt className="text-lg font-semibold">Total</dt>
            <dd className="text-right text-lg font-semibold">{formatMoney(order.totalMinor)}</dd>
          </dl>
          <Button
            size="lg"
            disabled={busy || order.pendingCount === 0}
            onClick={() =>
              void run(
                async (v) => (await api.send(order.id, v)).order,
                `Sent ${order.pendingCount} item${order.pendingCount === 1 ? '' : 's'} to the kitchen`,
              )
            }
          >
            <ChefHat aria-hidden /> Send to kitchen
            {order.pendingCount > 0 ? ` (${order.pendingCount})` : ''}
          </Button>
          {order.lines.length === 0 || !hasSent || me.canVoid ? (
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                if (window.confirm('Cancel this order? Unsent items will be discarded.'))
                  void run((v) => api.cancel(order.id, v)).then(onBack);
              }}
            >
              Cancel order
            </Button>
          ) : null}
        </div>
      </aside>

      {picking ? (
        <ModifierDialog
          item={picking}
          onClose={() => setPicking(null)}
          onAdd={(ids, qty, note) => {
            const item = picking;
            setPicking(null);
            void addItem(item, ids, qty, note);
          }}
        />
      ) : null}

      {editLine ? (
        <LineDialog
          line={editLine}
          covers={covers}
          canVoid={me.canVoid}
          onClose={() => setEditing(null)}
          onSave={(patch) => {
            setEditing(null);
            void run((v) => api.updateLine(order.id, editLine.id, { version: v, ...patch }));
          }}
          onRemove={(reason) => {
            setEditing(null);
            void run((v) => api.removeLine(order.id, editLine.id, v, reason));
          }}
        />
      ) : null}
    </main>
  );
}
