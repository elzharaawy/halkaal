import { milliToDecimal, type PurchaseOrderStatus } from '@tably/domain';
import type { BadgeTone } from '@tably/ui';

export const PO_LABEL: Record<PurchaseOrderStatus, string> = {
  draft: 'Draft',
  sent: 'Sent',
  part_received: 'Part received',
  received: 'Received',
  cancelled: 'Cancelled',
};
export const PO_TONE: Record<PurchaseOrderStatus, BadgeTone> = {
  draft: 'neutral',
  sent: 'info',
  part_received: 'warning',
  received: 'success',
  cancelled: 'danger',
};

export const poNumber = (n: number) => `PO-${String(n).padStart(4, '0')}`;

/** Purchase units from milli: 20_000 -> "20", 2_500 -> "2.5". */
export function unitsText(milli: number): string {
  const d = milliToDecimal(milli);
  return d.includes('.') ? d.replace(/0+$/, '').replace(/\.$/, '') : d;
}

/** Typed purchase units ("20", "2.5") as milli; null when it is not a number with at most 3 decimals. */
export function readUnits(text: string): number | null {
  const m = /^(\d{1,7})(?:\.(\d{1,3}))?$/.exec(text.trim());
  if (!m) return null;
  return Number(m[1]) * 1000 + Number((m[2] ?? '').padEnd(3, '0'));
}

/** "Thu 22 Dec" for a YYYY-MM-DD date (no time zone shifting). */
export function shortDate(date: string | null, withWeekday = true): string {
  if (!date) return '—';
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', {
    timeZone: 'UTC',
    ...(withWeekday ? { weekday: 'short' } : {}),
    day: 'numeric',
    month: 'short',
  });
}

/** Percent text for a change in ppm: 81_633 -> "+8.2%". */
export const percentText = (ppm: number) =>
  `${ppm >= 0 ? '+' : '−'}${(Math.abs(ppm) / 10_000).toFixed(1)}%`;
