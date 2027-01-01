import {
  chargedQuantity,
  compedQuantity,
  courseName,
  formatRate,
  menuSubtotal,
  type Order,
  type OrderLine,
} from '@tably/domain';
import { Button, cn, Input, Modal, ModalContent, ModalFooter, StatusPill } from '@tably/ui';
import { Check, Gift, Minus, Plus, Printer, Trash2, Utensils } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { clock } from './floor';
import { usePhoto } from './photos';
import { firstProblem, formatMoney, toggleOption, unitPrice, type PosItem } from './selection';

/*
 * What the two order screens share: an open order (`order-screen.tsx`) and a new one (`new-order.tsx`).
 * The menu beside them is `menu-panel.tsx`.
 */

/** A button drawn lower than 48px that a finger still hits as if it were: the rows around it leave the room. */
export const FINGER =
  "relative after:absolute after:inset-x-0 after:top-1/2 after:h-6 after:-translate-y-1/2 after:content-['']";
/** Not now: grey instead of faded, so its words stay readable. */
export const OFF =
  'disabled:border-border disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100';
/** One of the smaller buttons under an order. */
export const TOOL = cn(FINGER, OFF, 'min-w-fit flex-1 basis-[30%] gap-0.5 rounded-lg px-1');

export const courseOptions = (names: readonly string[], current?: number) => {
  const n = Math.max(names.length, 1, current ?? 1);
  return Array.from({ length: n }, (_, i) => i + 1);
};
/** Shared by everybody, or the seat it is for. */
export const seatOptions = (covers: number) =>
  [null, ...Array.from({ length: Math.min(covers, 20) }, (_, i) => i + 1)] as (number | null)[];
export const seatName = (seat: number | null) => (seat === null ? 'Shared' : String(seat));

export function Chips<T extends number | null>({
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
    <div className="flex flex-wrap items-center gap-1" role="group" aria-label={label}>
      <span className="mr-0.5 text-body text-muted-foreground">{label}</span>
      {options.map((o) => (
        <Button
          key={String(o)}
          variant="outline"
          className={cn(
            FINGER,
            'h-5 min-w-6 rounded-lg px-1.5 aria-pressed:border-primary aria-pressed:bg-primary-soft aria-pressed:text-primary',
          )}
          aria-pressed={o === value}
          onClick={() => onChange(o)}
        >
          {format(o)}
        </Button>
      ))}
    </div>
  );
}

/** − n +, 48px high. `small`: in a line of an order; `min` 0 when one less takes it off. */
export function Stepper({
  value,
  onChange,
  label,
  min = 1,
  max = 99,
  small = false,
  names = ['Decrease', 'Increase'],
  disabled = false,
}: {
  value: number;
  onChange: (n: number) => void;
  label: string;
  min?: number;
  max?: number;
  small?: boolean;
  names?: readonly [string, string];
  disabled?: boolean;
}) {
  const side = cn('h-full shrink-0 px-0', small ? 'w-4.25 [&_svg]:size-3' : 'w-7 [&_svg]:size-2.5');
  return (
    <div
      className={cn(
        'flex shrink-0 items-center rounded-lg border bg-surface',
        small ? 'h-6' : 'h-7',
      )}
      role="group"
      aria-label={label}
    >
      <Button
        variant="ghost"
        className={cn(side, 'rounded-r-none')}
        aria-label={names[0]}
        disabled={disabled || value <= min}
        onClick={() => onChange(value - 1)}
      >
        <Minus aria-hidden />
      </Button>
      <span
        className={cn(
          'text-center font-semibold tabular-nums',
          small ? 'min-w-2.5 text-body' : 'w-5 text-title',
        )}
        aria-live="polite"
      >
        {value}
      </span>
      <Button
        variant="ghost"
        className={cn(side, 'rounded-l-none')}
        aria-label={names[1]}
        disabled={disabled || value >= max}
        onClick={() => onChange(value + 1)}
      >
        <Plus aria-hidden />
      </Button>
    </div>
  );
}

/** The item's photo once the tablet has it, else the fork; the same size, so nothing jumps when it arrives. */
export function ItemPhoto({
  id,
  className,
}: {
  id: string | null | undefined;
  className?: string;
}) {
  const url = usePhoto(id);
  return (
    <span
      className={cn(
        'flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted text-muted-foreground',
        className,
      )}
      aria-hidden
    >
      {url ? (
        <img src={url} alt="" decoding="async" className="size-full object-cover" />
      ) : (
        <Utensils className="size-3" />
      )}
    </span>
  );
}

const TAG = {
  neutral: 'bg-muted text-muted-foreground',
  plain: 'bg-surface text-primary',
  primary: 'bg-primary-soft text-primary',
  info: 'bg-info-soft text-info',
  success: 'bg-success-soft text-success',
  warning: 'bg-warning-soft text-warning',
  danger: 'bg-danger-soft text-danger',
} as const;
/** A small label on a line of the order: how far it is, its seat. */
export const Tag = ({ tone, children }: { tone: keyof typeof TAG; children: ReactNode }) => (
  <span className={cn('flex h-3 items-center rounded-md px-1 text-caption font-medium', TAG[tone])}>
    {children}
  </span>
);

const rowId = (lineId: string) => `line-${lineId}`;
/** On the row of a line, for `useShowNew`. */
export const rowProps = (lineId: string) => ({ id: rowId(lineId) });
export const showRow = (lineId: string) =>
  document.getElementById(rowId(lineId))?.scrollIntoView?.({ block: 'nearest' });
/** On a low screen the list of items scrolls: what was just added is brought into view. */
export function useShowNew(lineIds: readonly string[] | null) {
  const seen = useRef<ReadonlySet<string> | null>(null);
  useEffect(() => {
    if (!lineIds) return;
    const before = seen.current;
    seen.current = new Set(lineIds);
    const added = before && lineIds.findLast((id) => !before.has(id));
    if (added) showRow(added);
  }, [lineIds]);
}

/** What was ordered: its name, the options, what the kitchen must know in red, then whatever the screen adds. */
export function LineDetails({
  line,
  children,
}: {
  line: Pick<OrderLine, 'name' | 'modifiers' | 'note' | 'status'>;
  children?: ReactNode;
}) {
  return (
    <span className="grid min-w-0 flex-1 justify-items-start gap-0.5">
      <span className={cn('text-body font-medium', line.status === 'void' && 'line-through')}>
        {line.name}
      </span>
      {line.modifiers.length > 0 ? (
        <span className="text-caption text-muted-foreground">
          {line.modifiers.map((m) => m.name).join(', ')}
        </span>
      ) : null}
      {line.note ? <span className="text-body text-danger">{line.note}</span> : null}
      {children}
    </span>
  );
}

/** Subtotal, what is off it, tax and total: always the figures pos-core worked out. */
export function Totals({
  order,
  discounts,
  roomy = false,
  children,
}: {
  order: Pick<Order, 'lines' | 'subtotalMinor' | 'discount' | 'taxMinor' | 'totalMinor'>;
  /** Rows between the subtotal and the tax. */
  discounts?: ReactNode;
  /** A line above the total, and more room. */
  roomy?: boolean;
  children?: ReactNode;
}) {
  const rates = [
    ...new Set(order.lines.filter((l) => l.status !== 'void').map((l) => l.taxRatePpm)),
  ];
  return (
    <dl
      className={cn(
        'grid shrink-0 grid-cols-[auto_minmax(0,1fr)] gap-x-1 text-body tabular-nums',
        roomy ? 'gap-y-2 [@media(max-height:859px)]:gap-y-1' : 'gap-y-0.5',
      )}
    >
      <dt className="text-muted-foreground">Subtotal</dt>
      <dd className="text-right font-medium">{formatMoney(menuSubtotal(order))}</dd>
      {discounts}
      <dt className="text-muted-foreground">
        {rates.length === 1 ? `Tax ${formatRate(rates[0]!)}` : 'Tax'}
      </dt>
      <dd className="text-right font-medium">{formatMoney(order.taxMinor)}</dd>
      {roomy ? <div role="presentation" className="col-span-2 border-t" /> : null}
      <dt className="self-center text-title-sm font-bold">Total</dt>
      <dd className="text-right text-[28px] leading-4.5 font-bold">
        {formatMoney(order.totalMinor)}
      </dd>
      {children}
    </dl>
  );
}

const delta = (minor: number) => (minor > 0 ? `+${formatMoney(minor)}` : formatMoney(minor));

/** The options of an item: what must be chosen, how many, and a note for the kitchen. */
export function ModifierDialog({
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

/** A line of the order. Not sent yet: change or remove it. Sent: void it, give it free, print it again. */
export function LineDialog({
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
  /** How many seats to choose from; null: nobody sits at a table. */
  covers: number | null;
  /** Sent lines: ask for a reason (and a manager when needed) to void it. */
  onVoid?: () => void;
  /** Sent lines: give it (or some of it) free. */
  onComp?: () => void;
  /** Charge for what was given free again. */
  onUncomp?: () => void;
  /** Sent lines at a venue with a Relay: its kitchen ticket again. Null: nothing here prints for the kitchen. */
  onPrintAgain?: (() => void) | null;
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
            {covers !== null ? (
              <Chips
                label="Seat"
                value={seat}
                options={seatOptions(covers)}
                format={seatName}
                onChange={setSeat}
              />
            ) : null}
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
