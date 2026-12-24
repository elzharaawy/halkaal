import type { TablePlan } from '@tably/domain';
import { cn } from '@tably/ui';
import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';

export type PlanTable = TablePlan['tables'][number];
export interface Spot {
  posX: number;
  posY: number;
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
/** Kept inside the floor: tables are drawn centred on posX and down from posY, as on the tablet. */
const within = (x: number, y: number): Spot => ({
  posX: clamp(Math.round(x), 6, 94),
  posY: clamp(Math.round(y), 1, 84),
});
/** Less than this is a click, not a drag. */
const DRAG_PX = 4;
const ARROWS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/**
 * An area's floor, drawn like the terminal's. Drag a table, or focus it and use the arrow keys (Shift: bigger steps);
 * `onMove` gets the place once, when it is let go. A click or Enter opens it.
 */
export function FloorMap({
  tables,
  onMove,
  onOpen,
}: {
  tables: PlanTable[];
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
    grip.current = { x: e.clientX, y: e.clientY, from: t, dragged: false };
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
      at: within(g.from.posX + (dx / box.width) * 100, g.from.posY + (dy / box.height) * 100),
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
    const at = held?.id === t.id ? held.at : t;
    setHeld({ id: t.id, at: within(at.posX + step[0] * by, at.posY + step[1] * by) });
  };

  return (
    <section
      ref={floor}
      aria-label="Floor plan"
      className="relative aspect-[4/3] w-full overflow-hidden rounded-lg border bg-surface bg-[radial-gradient(var(--tably-border)_1.5px,transparent_1.5px)] bg-size-[24px_24px]"
    >
      {tables.map((t) => {
        const at = held?.id === t.id ? held.at : t;
        const busy = t.openOrderNumber !== null;
        return (
          <button
            key={t.id}
            type="button"
            style={{ left: `${at.posX}%`, top: `${at.posY}%` }}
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
              t.seats <= 2
                ? 'size-7 rounded-full'
                : t.seats >= 6
                  ? 'h-8 w-14 rounded-lg'
                  : 'size-8 rounded-lg',
              busy ? 'border-info bg-info-soft' : 'border-border bg-surface',
              held?.id === t.id && 'z-10 border-primary shadow-modal',
            )}
          >
            <span className="max-w-full truncate px-0.5 text-body font-semibold">{t.name}</span>
            <span className="text-caption tabular-nums text-muted-foreground">{t.seats}</span>
          </button>
        );
      })}
    </section>
  );
}
