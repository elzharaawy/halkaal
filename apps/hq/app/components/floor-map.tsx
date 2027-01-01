import type { TablePlan } from '@tably/domain';
import { cn, PLAN, planLimits, RoomBackground, tableBox, tableShape } from '@tably/ui';
import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';

export type PlanTable = TablePlan['tables'][number];
export interface Spot {
  posX: number;
  posY: number;
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
/** Kept inside the floor: tables are drawn centred on posX and down from posY, as on the tablet. */
const within = (x: number, y: number, seats: number): Spot => {
  const { minX, maxX, maxY } = planLimits(seats);
  return { posX: clamp(Math.round(x), minX, maxX), posY: clamp(Math.round(y), 0, maxY) };
};
/** A length on the tablet's plan, at this plan's size. */
const scaled = (px: number) => `${(px / PLAN.width) * 100}cqw`;
/** Less than this is a click, not a drag. */
const DRAG_PX = 4;
const ARROWS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/**
 * An area's floor, drawn like the terminal's: the same room, tables of the same shape, smaller. Drag a table, or focus it and use the arrow keys (Shift: bigger steps);
 * `onMove` gets the place once, when it is let go. A click or Enter opens it.
 */
export function FloorMap({
  tables,
  background,
  onMove,
  onOpen,
}: {
  tables: PlanTable[];
  /** What stands in the room. */
  background: string;
  onMove: (id: string, to: Spot) => void;
  onOpen: (id: string) => void;
}) {
  const floor = useRef<HTMLElement>(null);
  /** Under the hand now: where it is, and where it was picked up. */
  const [held, setHeld] = useState<{ id: string; at: Spot } | null>(null);
  const grip = useRef<{ x: number; y: number; from: Spot; dragged: boolean } | null>(null);
  const dragged = useRef(false);

  const down = (e: PointerEvent<HTMLButtonElement>, t: PlanTable) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    grip.current = {
      x: e.clientX,
      y: e.clientY,
      from: within(t.posX, t.posY, t.seats),
      dragged: false,
    };
    dragged.current = false;
  };
  const move = (e: PointerEvent<HTMLButtonElement>, t: PlanTable) => {
    const g = grip.current;
    const box = floor.current?.getBoundingClientRect();
    if (!g || !box) return;
    const [dx, dy] = [e.clientX - g.x, e.clientY - g.y];
    if (!g.dragged && Math.hypot(dx, dy) < DRAG_PX) return;
    g.dragged = true;
    dragged.current = true;
    setHeld({
      id: t.id,
      at: within(
        g.from.posX + (dx / box.width) * 100,
        g.from.posY + (dy / box.height) * 100,
        t.seats,
      ),
    });
  };
  const drop = (t: PlanTable) => {
    grip.current = null;
    if (held?.id !== t.id) return;
    setHeld(null);
    if (held.at.posX !== t.posX || held.at.posY !== t.posY) onMove(t.id, held.at);
  };
  const cancel = () => {
    grip.current = null;
    setHeld(null);
  };
  const key = (e: KeyboardEvent<HTMLButtonElement>, t: PlanTable) => {
    const step = ARROWS[e.key];
    if (!step) return;
    e.preventDefault();
    const by = e.shiftKey ? 5 : 1;
    const at = held?.id === t.id ? held.at : within(t.posX, t.posY, t.seats);
    setHeld({ id: t.id, at: within(at.posX + step[0] * by, at.posY + step[1] * by, t.seats) });
  };

  return (
    <section
      ref={floor}
      aria-label="Floor plan"
      style={{ aspectRatio: `${PLAN.width} / ${PLAN.height}` }}
      className="@container relative w-full overflow-hidden rounded-xl border bg-surface"
    >
      <RoomBackground room={background} />
      {tables.map((t) => {
        const at = held?.id === t.id ? held.at : within(t.posX, t.posY, t.seats);
        const shape = tableShape(t.seats);
        // The tablet draws chairs above it.
        const chairs = (tableBox(t.seats).height - shape.height) / 2;
        const busy = t.openOrderNumber !== null;
        return (
          <button
            key={t.id}
            type="button"
            style={{
              left: `${at.posX}%`,
              top: `calc(${at.posY}% + ${scaled(chairs)})`,
              width: scaled(shape.width),
              height: scaled(shape.height),
            }}
            aria-label={`Table ${t.name}, ${t.seats} seats${busy ? ', open order' : ''}. Arrow keys move it`}
            onPointerDown={(e) => down(e, t)}
            onPointerMove={(e) => move(e, t)}
            onPointerUp={() => drop(t)}
            onPointerCancel={cancel}
            onKeyDown={(e) => key(e, t)}
            onKeyUp={(e) => (ARROWS[e.key] ? drop(t) : undefined)}
            onBlur={() => drop(t)}
            onClick={() => {
              if (!dragged.current) onOpen(t.id);
              dragged.current = false;
            }}
            className={cn(
              'absolute flex -translate-x-1/2 cursor-grab touch-none flex-col items-center justify-center border-2 active:cursor-grabbing',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2',
              t.seats > 5 ? 'rounded-[20px]' : 'rounded-lg',
              busy ? 'border-info bg-info-soft' : 'border-border bg-surface',
              held?.id === t.id && 'z-10 border-primary shadow-modal',
            )}
          >
            <span className="max-w-full truncate px-0.5 text-caption font-semibold @min-[560px]:text-body">
              {t.name}
            </span>
            <span className="text-caption tabular-nums text-muted-foreground @max-[420px]:hidden">
              {t.seats} {t.seats === 1 ? 'seat' : 'seats'}
            </span>
          </button>
        );
      })}
    </section>
  );
}
