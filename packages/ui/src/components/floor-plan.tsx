import { cn } from '../lib/cn';

// The plan of a room, as the terminal and HQ both draw it (docs/design/15 kitchen and terminal/floor-*.png). Everything is
// measured on the design's plan, 922 by 408, and placed by per cent, so that a table stands on the same spot of the background
// on every screen.

export const PLAN = { width: 922, height: 408 } as const;
/** A chair, and the gap between it and its table. */
const CHAIR = { width: 22, height: 10, gap: 6 } as const;

interface Shape {
  /** The table itself, without its chairs. */
  width: number;
  height: number;
  corner: string;
}

/** A table is drawn by its seats: small, for four, for six, and long. */
export function tableShape(seats: number): Shape {
  if (seats <= 2) return { width: 126, height: 80, corner: 'rounded-[18px]' };
  if (seats <= 5) return { width: 142, height: 84, corner: 'rounded-xl' };
  if (seats <= 9) return { width: 152, height: 92, corner: 'rounded-[40px]' };
  return { width: 264, height: 84, corner: 'rounded-[24px]' };
}

/** What a table takes on the plan, its chairs included. */
export function tableBox(seats: number): { width: number; height: number } {
  const { width, height } = tableShape(seats);
  return { width, height: height + 2 * (CHAIR.height + CHAIR.gap) };
}

/** How far a table can go, in per cent: its middle from side to side, its top from the top down. */
export function planLimits(seats: number): { minX: number; maxX: number; maxY: number } {
  const box = tableBox(seats);
  const half = Math.ceil((box.width / 2 / PLAN.width) * 100);
  return {
    minX: half,
    maxX: 100 - half,
    maxY: Math.floor(100 - (box.height / PLAN.height) * 100),
  };
}

/** One side's chairs: the odd one stands at the top. A table with many gets narrower ones. */
export function Chairs({ seats, side }: { seats: number; side: 'top' | 'bottom' }) {
  const n = side === 'top' ? Math.ceil(seats / 2) : Math.floor(seats / 2);
  return (
    <span
      aria-hidden
      className={cn(
        'pointer-events-none absolute inset-x-1 flex justify-center gap-[4%]',
        side === 'top' ? 'bottom-full mb-[6px]' : 'top-full mt-[6px]',
      )}
    >
      {Array.from({ length: n }, (_, i) => (
        <span key={i} className="h-[10px] min-w-0 max-w-[22px] flex-1 rounded-sm border bg-muted" />
      ))}
    </span>
  );
}

type Piece =
  /** A wall, counter or carpet; `soft` has no border. */
  | { box: [x: number, y: number, w: number, h: number]; round?: string; tone?: 'plain' | 'strong' }
  | { line: [x: number, y: number, w: number, h: number] }
  /** Round on every screen: its middle and its width. */
  | { circle: [x: number, y: number, size: number]; tone?: 'plain' }
  | { text: string; at: [x: number, y: number] };

const umbrella = (x: number): Piece[] => [
  { circle: [x, 209, 188] },
  { circle: [x, 209, 158], tone: 'plain' },
];

const ROOMS = {
  plain: [],
  bar: [
    { box: [108, 59, 706, 102], round: 'rounded-[20px]' },
    { line: [133, 139, 656, 1] },
    ...[191, 385, 579, 773].map((x): Piece => ({ line: [x, 68, 1, 24] })),
    { text: 'Bar counter', at: [461, 108] },
    { box: [37, 57, 32, 111], round: 'rounded-lg' },
    { box: [852, 57, 32, 111], round: 'rounded-lg' },
    { line: [387, 364, 148, 1] },
    { text: 'Service entry', at: [461, 383] },
  ],
  dining: [
    { box: [38, 34, 355, 333], round: 'rounded-[20px]' },
    { box: [440, 34, 443, 333], round: 'rounded-[20px]', tone: 'plain' },
    { box: [49, 83, 8, 233], round: 'rounded-sm', tone: 'strong' },
    { text: 'Banquettes', at: [215, 50] },
    { text: 'Main dining', at: [661, 50] },
    { line: [416, 84, 1, 240] },
  ],
  pods: [
    { box: [376, 95, 170, 222], round: 'rounded-[24px]' },
    { line: [397, 202, 128, 1] },
    { text: 'Service', at: [461, 176] },
    { text: 'Station', at: [461, 222] },
    { text: 'Pod A', at: [192, 52] },
    { text: 'Pod B', at: [730, 52] },
    { text: 'Pod C', at: [192, 217] },
    { text: 'Pod D', at: [730, 217] },
    { line: [59, 76, 1, 251] },
    { line: [861, 76, 1, 251] },
  ],
  private: [
    { box: [87, 43, 748, 189], round: 'rounded-[24px]' },
    { text: 'Private dining', at: [461, 70] },
    { line: [96, 247, 252, 1] },
    { line: [574, 247, 252, 1] },
    { text: 'Side tables', at: [461, 248] },
    { box: [66, 282, 26, 68], round: 'rounded-md' },
    { box: [829, 282, 26, 68], round: 'rounded-md' },
  ],
  garden: [
    { box: [55, 37, 812, 45], round: 'rounded-full' },
    ...[100, 140, 782, 822].map((x): Piece => ({ circle: [x, 59, 20], tone: 'plain' })),
    { text: 'Garden border', at: [461, 59] },
    ...[193, 461, 729].flatMap(umbrella),
    { line: [126, 340, 670, 1] },
    { text: 'Garden walk', at: [461, 365] },
  ],
  terrace: [
    { box: [48, 36, 826, 38], round: 'rounded-xl' },
    { line: [70, 43, 782, 1] },
    { text: 'Outer railing', at: [461, 59] },
    { line: [50, 84, 1, 246] },
    { line: [872, 84, 1, 246] },
    { line: [74, 218, 774, 1] },
    { line: [74, 228, 774, 1] },
    { text: 'Open deck', at: [461, 370] },
  ],
} satisfies Record<string, Piece[]>;

export type RoomBackgroundKey = keyof typeof ROOMS;

const x = (px: number) => `${(px / PLAN.width) * 100}%`;
const y = (px: number) => `${(px / PLAN.height) * 100}%`;

/**
 * What stands in the room, behind its tables: decoration only. It fills its parent, takes no taps and is not read out.
 * A key this app does not know (a newer HQ) is drawn as the plain room.
 */
export function RoomBackground({
  room,
  labels = true,
}: {
  room: string;
  /** Without its words: a small picture of the room. */
  labels?: boolean;
}) {
  const pieces: readonly Piece[] = ROOMS[room as RoomBackgroundKey] ?? ROOMS.plain;
  return (
    <div
      aria-hidden
      data-room={room in ROOMS ? room : 'plain'}
      className={cn(
        'pointer-events-none absolute inset-0 select-none overflow-hidden rounded-[inherit]',
        pieces.length === 0 &&
          'bg-[radial-gradient(var(--tably-border)_1.5px,transparent_1.5px)] bg-size-[24px_24px]',
      )}
    >
      {pieces.map((p, i) => {
        if ('text' in p)
          return labels ? (
            <span
              key={i}
              style={{ left: x(p.at[0]), top: y(p.at[1]) }}
              className="absolute -translate-x-1/2 -translate-y-1/2 text-caption whitespace-nowrap text-muted-foreground uppercase"
            >
              {p.text}
            </span>
          ) : null;
        if ('circle' in p)
          return (
            <span
              key={i}
              style={{ left: x(p.circle[0]), top: y(p.circle[1]), width: x(p.circle[2]) }}
              className={cn(
                'absolute aspect-square -translate-x-1/2 -translate-y-1/2 rounded-full border',
                p.tone !== 'plain' && 'bg-muted',
              )}
            />
          );
        const [left, top, w, h] = 'line' in p ? p.line : p.box;
        const place = { left: x(left), top: y(top) };
        if ('line' in p)
          return (
            <span
              key={i}
              style={{ ...place, width: w > 1 ? x(w) : 1, height: h > 1 ? y(h) : 1 }}
              className="absolute bg-border"
            />
          );
        return (
          <span
            key={i}
            style={{ ...place, width: x(w), height: y(h) }}
            className={cn(
              'absolute',
              p.round,
              p.tone === 'strong' ? 'bg-border' : 'border',
              p.tone === undefined && 'bg-muted',
            )}
          />
        );
      })}
    </div>
  );
}
