import type { FloorRoom, FloorTable } from '@tably/domain';
import { minutesSince } from '@tably/domain';
import { Chairs, cn, floorStateLook, PLAN, RoomBackground, tableBox, tableShape } from '@tably/ui';
import { LayoutGrid } from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { layoutTables } from './floor-layout';
import { FloorBadge } from './kitchen-alerts';
import type { FloorMark } from './kitchen-feed';
import { formatMoney } from './selection';
import {
  FLOOR_STATE_LABELS,
  floorState,
  shortTime,
  tableLabel,
  textFor,
  type FloorState,
} from './table-label';

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const two = (n: number) => String(n).padStart(2, '0');

/** The areas as a row of equal buttons; with many of them it scrolls sideways. Arrow keys move between them. */
export function AreaTabs({
  areas,
  value,
  onChange,
}: {
  areas: string[];
  value: string;
  onChange: (area: string) => void;
}) {
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    const next = areas[areas.indexOf(value) + step];
    if (!step || !next) return;
    e.preventDefault();
    onChange(next);
    e.currentTarget.querySelectorAll<HTMLElement>('[role=tab]')[areas.indexOf(next)]?.focus();
  };
  return (
    <div
      role="tablist"
      aria-label="Areas"
      onKeyDown={key}
      // Equal buttons, each at least as wide as its name.
      className="grid shrink-0 auto-cols-[minmax(max-content,1fr)] grid-flow-col gap-1 overflow-x-auto rounded-xl border bg-surface p-0.5"
    >
      {areas.map((a) => (
        <button
          key={a}
          type="button"
          role="tab"
          aria-selected={a === value}
          tabIndex={a === value ? 0 : -1}
          // The chosen one is in view also after a reload.
          ref={(el) => {
            if (el && a === value) el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
          }}
          onClick={() => onChange(a)}
          className={cn(
            'h-6 min-w-14 rounded-md bg-background px-2 text-body font-medium text-muted-foreground transition-colors hover:text-foreground',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary',
            'aria-selected:bg-primary aria-selected:text-on-primary aria-selected:focus-visible:ring-on-primary',
          )}
        >
          <span className="block max-w-32 truncate mx-auto">{a}</span>
        </button>
      ))}
    </div>
  );
}

function PlanTable({
  table,
  now,
  mark,
  selected,
  onClick,
  box,
}: {
  table: FloorTable;
  now: number;
  /** Food that is ready here, or a question of the kitchen. */
  mark: FloorMark | undefined;
  selected: boolean;
  onClick: () => void;
  box: { x: number; y: number; width: number; height: number };
}) {
  const o = table.order;
  const state = floorState(o, now, mark);
  const look = floorStateLook[state];
  const shape = tableShape(table.seats);
  const total = o ? formatMoney(o.totalMinor) : '';
  // What is left for words once the round corners are off.
  const room = box.width - 22;
  return (
    <div
      className="absolute"
      style={{ left: box.x, top: box.y + (box.height - shape.height) / 2, width: box.width }}
    >
      <Chairs seats={table.seats} side="top" />
      <button
        type="button"
        onClick={onClick}
        aria-pressed={selected}
        aria-label={tableLabel(table, now, mark)}
        style={{ height: shape.height }}
        className={cn(
          'relative flex w-full flex-col items-center justify-center border-2 px-1 transition-colors',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2',
          shape.corner,
          look.box,
          selected && 'ring-4 ring-primary/40',
        )}
      >
        <span
          className={cn(
            table.name.length * 11 <= room ? 'text-title-sm' : textFor(table.name, room),
            'max-w-full truncate leading-[1.3] font-semibold',
          )}
        >
          {table.name}
        </span>
        {o ? (
          // A bill of four figures on a small table: the minutes go under it.
          <span className="flex max-w-full flex-wrap items-baseline justify-center gap-x-0.5 leading-[1.35] tabular-nums">
            <span className={cn(textFor(total, room - 34), 'font-bold')}>{total}</span>
            <span className="text-caption leading-[1.25] whitespace-nowrap text-muted-foreground">
              {shortTime(minutesSince(o.openedAt, now))}
            </span>
          </span>
        ) : (
          <span className="text-caption text-muted-foreground tabular-nums">
            {many(table.seats, 'seat')}
          </span>
        )}
        <span
          className={cn(
            'flex max-w-full items-center gap-0.5 text-caption whitespace-nowrap',
            look.text,
          )}
        >
          <span aria-hidden className={cn('size-0.75 shrink-0 rounded-full', look.dot)} />
          <span className="truncate">{FLOOR_STATE_LABELS[state]}</span>
        </span>
        {o && mark ? <FloorBadge mark={mark} /> : null}
      </button>
      <Chairs seats={table.seats} side="bottom" />
    </div>
  );
}

const LEGEND: FloorState[] = ['available', 'seated', 'ordered', 'bill', 'long', 'ready'];

function Legend() {
  return (
    <ul className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-muted-foreground">
      {LEGEND.map((s) => (
        <li key={s} className="flex items-center gap-1">
          <span
            aria-hidden
            className={cn('size-1.5 rounded-full border-2', floorStateLook[s].box)}
          />
          {FLOOR_STATE_LABELS[s]}
        </li>
      ))}
    </ul>
  );
}

/** How large an element is on the screen, kept up to date. */
function useSize() {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () =>
      setSize((s) =>
        s?.width === el.clientWidth && s.height === el.clientHeight
          ? s
          : { width: el.clientWidth, height: el.clientHeight },
      );
    read();
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return [ref, size] as const;
}

/** One area of the floor: its name, how many tables are free, the plan, and what the colours mean. */
export function RoomCard({
  area,
  number,
  of,
  tables,
  room,
  locationName,
  now,
  marks,
  selectedId,
  onTable,
}: {
  area: string;
  /** "ROOM 01 / 06". */
  number: number;
  of: number;
  tables: FloorTable[];
  room: FloorRoom | undefined;
  locationName: string;
  now: number;
  marks: ReadonlyMap<string, FloorMark>;
  selectedId: string | null;
  onTable: (t: FloorTable) => void;
}) {
  const [ref, size] = useSize();
  const free = tables.filter((t) => !t.order).length;
  const seats = tables.reduce((n, t) => n + t.seats, 0);
  const plan = useMemo(() => {
    if (!size) return null;
    // On a narrow plan the tables get a little narrower; their words stay as they are.
    const scale = Math.min(1, Math.max(0.86, size.width / PLAN.width));
    return layoutTables(
      tables.map((t) => {
        const box = tableBox(t.seats);
        return { ...t, width: Math.round(box.width * scale), height: box.height };
      }),
      size,
    );
  }, [tables, size]);
  const byId = new Map(tables.map((t) => [t.id, t]));
  return (
    <section
      aria-label="Floor plan"
      className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-surface max-lg:flex-none"
    >
      <header className="flex min-h-11.5 items-center justify-between gap-2 px-3 [@media(max-height:859px)]:min-h-8">
        <h2 className="flex min-w-0 items-center gap-1.5 text-[24px] leading-4 font-semibold">
          <LayoutGrid className="size-3 shrink-0" aria-hidden />
          <span className="truncate">{area}</span>
        </h2>
        <span
          className={cn(
            'flex h-5.5 shrink-0 items-center rounded-md px-1.5 text-body font-medium [@media(max-height:859px)]:h-4.5',
            free > 0 ? 'bg-primary-soft text-primary' : 'bg-muted text-muted-foreground',
          )}
        >
          {free === 0 ? 'No table available' : many(free, 'available table')}
        </span>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-1.25 bg-background px-3.25 pt-2 pb-2.5 text-body text-muted-foreground max-lg:px-2 [@media(max-height:859px)]:py-1.5">
        <p className="flex items-center justify-between gap-2">
          <span className="shrink-0 font-medium tabular-nums">
            ROOM {two(number)} / {two(of)}
          </span>
          <span className="truncate">{room?.description}</span>
        </p>
        <div
          ref={ref}
          className="min-h-30 flex-1 overflow-x-hidden overflow-y-auto rounded-[24px] border bg-surface text-foreground max-lg:h-51 max-lg:flex-none"
        >
          {/* The background is as tall as the tables need, so that they keep their place on it. */}
          <div className="relative" style={{ height: plan?.height ?? '100%' }}>
            <RoomBackground room={room?.background ?? 'plain'} />
            {plan?.tables.map((box) => {
              const t = byId.get(box.id)!;
              return (
                <PlanTable
                  key={t.id}
                  table={t}
                  box={box}
                  now={now}
                  mark={t.order ? marks.get(t.order.id) : undefined}
                  selected={t.id === selectedId}
                  onClick={() => onTable(t)}
                />
              );
            })}
          </div>
        </div>
        <p className="flex items-center justify-between gap-2">
          <span className="font-medium tabular-nums">
            {many(tables.length, 'table')} · {many(seats, 'seat')}
          </span>
          <span className="truncate text-caption">{locationName}</span>
        </p>
      </div>
      <footer className="px-3 py-2.5 [@media(max-height:859px)]:py-1.5">
        <Legend />
      </footer>
    </section>
  );
}
