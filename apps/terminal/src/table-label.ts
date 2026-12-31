import { formatMinor, minutesSince, tableState, type FloorTable } from '@tably/domain';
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

const SIZES = [
  ['text-body-lg', 16],
  ['text-body', 14],
] as const;

/** The largest text size at which `text` fits `room` pixels, at 0.6 of the size per letter; 13px at the least. */
export function textFor(text: string, room: number): string {
  return SIZES.find(([, px]) => text.length * px * 0.6 <= room)?.[0] ?? 'text-body-sm';
}
