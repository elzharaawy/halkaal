import {
  formatMinor,
  minutesSince,
  TABLE_STATE_LABELS,
  tableState,
  type FloorTable,
  type TableState,
} from '@tably/domain';
import type { FloorMark } from './kitchen-feed';

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** What a table on the floor plan is called: a busy one with its bill, guests and minutes, as it shows them. */
export function tableLabel(table: FloorTable, now: number, mark?: FloorMark): string {
  const o = table.order;
  if (!o) return `Table ${table.name}, free`;
  return [
    `Table ${table.name}`,
    `open order ${o.orderNumber > 0 ? o.orderNumber : 'not numbered yet'}`,
    formatMinor(o.totalMinor),
    many(o.covers, 'guest'),
    many(minutesSince(o.openedAt, now), 'minute'),
    ...(tableState(o, now) === 'bill' ? ['bill requested'] : []),
    ...(mark?.ready ? [`${mark.ready} ready to serve`] : []),
    ...(mark?.asks ? ['the kitchen has a question'] : []),
  ].join(', ');
}

/** How a table stands on the tablet: food that is ready comes before everything, then as in HQ. */
export type FloorState = TableState | 'ready';
export const floorState = (
  order: FloorTable['order'],
  now: number,
  mark: FloorMark | undefined,
): FloorState => (order && mark?.ready ? 'ready' : tableState(order, now));

export const FLOOR_STATE_LABELS: Record<FloorState, string> = {
  ...TABLE_STATE_LABELS,
  ready: 'Food ready',
};

/** "42m", and "5h" or "3d" for a bill somebody left open: there is no room for more on a table. */
export function shortTime(minutes: number): string {
  if (minutes < 600) return `${minutes}m`;
  return minutes < 48 * 60 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`;
}

const SIZES = [
  ['text-body-lg', 16],
  ['text-body', 14],
] as const;

/** The largest text size at which `text` fits `room` pixels, at 0.6 of the size per letter; 13px at the least. */
export function textFor(text: string, room: number): string {
  return SIZES.find(([, px]) => text.length * px * 0.6 <= room)?.[0] ?? 'text-body-sm';
}
