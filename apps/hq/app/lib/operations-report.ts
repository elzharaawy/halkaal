import type { CoversReport, KitchenReport, VoidsRefundsReport } from '@tably/domain';
import { day } from './reports';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "8 min 40 s", "45 s", "1 h 12 min". */
export function duration(seconds: number): string {
  const s = Math.round(seconds);
  if (s < 60) return `${s} s`;
  if (s < 3600) {
    const m = Math.floor(s / 60);
    const r = s % 60;
    return r ? `${m} min ${String(r).padStart(2, '0')} s` : `${m} min`;
  }
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** "−0:35" / "+1:10": a change in minutes and seconds. */
export function signedClock(seconds: number): string {
  const s = Math.abs(Math.round(seconds));
  return `${seconds < 0 ? '−' : seconds > 0 ? '+' : ''}${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** "Fri 8 pm". */
export function slotLabel(slot: { weekday: number; hour: number } | null): string {
  if (!slot) return '–';
  const h = slot.hour % 12 || 12;
  return `${WEEKDAYS[slot.weekday] ?? ''} ${h} ${slot.hour < 12 ? 'am' : 'pm'}`;
}

/** "Fri 19 Dec 7:48 pm" in the browser's time zone. */
export const whenLabel = (iso: string) =>
  new Date(iso).toLocaleString('en-US', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });

export const share = (part: number, whole: number) =>
  whole > 0 ? `${((part * 100) / whole).toFixed(1)}%` : '–';

const plain = (minor: number) => (minor / 100).toFixed(2);

export function kitchenRows(r: KitchenReport): string[][] {
  return [
    ['Station', 'Tickets', 'Average seconds', '90th percentile seconds', 'Late', 'Slowest hour'],
    ...r.stations.map((s) => [
      s.name,
      String(s.tickets),
      String(s.averageSeconds),
      String(s.p90Seconds),
      String(s.late),
      slotLabel(s.slowest),
    ]),
    [
      'All',
      String(r.all.tickets),
      String(r.all.averageSeconds),
      String(r.all.p90Seconds),
      String(r.all.late),
      '',
    ],
  ];
}

export function coversRows(r: CoversReport): string[][] {
  return [
    ['Day', 'Bills', 'Covers', 'Bills with a table', 'Average seconds at the table'],
    ...r.byDay.map((d) => [
      d.day,
      String(d.orders),
      String(d.covers),
      String(d.tableOrders),
      d.averageTableSeconds === null ? '' : String(d.averageTableSeconds),
    ]),
  ];
}

export function voidsRows(r: VoidsRefundsReport): string[][] {
  return [
    ['When', 'Kind', 'Order', 'What', 'Amount', 'Reason', 'By', 'Approved by'],
    ...r.rows.map((x) => [
      x.at,
      x.kind,
      String(x.orderNumber),
      x.what,
      plain(x.amountMinor),
      x.reason ?? '',
      x.byName,
      x.approvedByName ?? '',
    ]),
  ];
}

export const dayLabel = day;
