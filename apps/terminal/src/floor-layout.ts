/** Between two tables, so that a finger hits one of them. */
const GAP = 8;

export interface Placed {
  id: string;
  /** Left and top corner, in pixels. */
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Wanted {
  id: string;
  /** Per cent of the plan: the table's middle from the left, its top from the top, as HQ keeps them. */
  posX: number;
  posY: number;
  width: number;
  height: number;
}

const overlaps = (a: Omit<Placed, 'id'>, b: Omit<Placed, 'id'>) =>
  a.x < b.x + b.width + GAP &&
  b.x < a.x + a.width + GAP &&
  a.y < b.y + b.height + GAP &&
  b.y < a.y + a.height + GAP;

/**
 * Where each table of an area is drawn on a plan of this size: at its own place, kept inside the walls. Where two would
 * lie on each other at this size, the second one goes to the nearest free place, and the plan gets taller when it is full.
 * Only on this screen: the places HQ saved stay as they are.
 */
export function layoutTables(
  tables: readonly Wanted[],
  plan: { width: number; height: number },
): { tables: Placed[]; height: number } {
  const clamp = (n: number, max: number) => Math.max(0, Math.min(n, max));
  const wanted = tables
    .map((t) => ({
      id: t.id,
      width: Math.min(t.width, plan.width),
      height: t.height,
      x: clamp((t.posX / 100) * plan.width - t.width / 2, plan.width - t.width),
      y: clamp((t.posY / 100) * plan.height, plan.height - t.height),
    }))
    // Always the same picture, whatever order the tables come in.
    .sort((a, b) => a.y - b.y || a.x - b.x || (a.id < b.id ? -1 : 1));

  const placed: Placed[] = [];
  for (const t of wanted) {
    const free = (x: number, y: number) =>
      x >= 0 &&
      y >= 0 &&
      x + t.width <= plan.width &&
      !placed.some((p) => overlaps({ ...t, x, y }, p));
    let best = { x: t.x, y: t.y };
    if (!free(t.x, t.y)) {
      // The nearest free place touches the edges of the tables in the way.
      const xs = [t.x, ...placed.flatMap((p) => [p.x + p.width + GAP, p.x - t.width - GAP])];
      const ys = [t.y, ...placed.flatMap((p) => [p.y + p.height + GAP, p.y - t.height - GAP])];
      let least = Infinity;
      for (const y of ys)
        for (const x of xs) {
          // Growing the plan is the last thing to do.
          const grows = Math.max(0, y + t.height - plan.height);
          const far = (x - t.x) ** 2 + (y - t.y) ** 2 + grows * 1e6;
          if (far < least && free(x, y)) {
            least = far;
            best = { x, y };
          }
        }
    }
    placed.push({ id: t.id, width: t.width, height: t.height, ...best });
  }
  return {
    tables: placed,
    height: Math.max(plan.height, ...placed.map((p) => p.y + p.height)),
  };
}
