/** Tables open longer than this are flagged (design: "Over 90 min"). */
export const LONG_TABLE_MINUTES = 90;

export const TABLE_STATES = ['available', 'seated', 'ordered', 'bill', 'long'] as const;
export type TableState = (typeof TABLE_STATES)[number];

export const TABLE_STATE_LABELS: Record<TableState, string> = {
  available: 'Available',
  seated: 'Seated',
  ordered: 'Ordered',
  bill: 'Bill requested',
  long: `Over ${LONG_TABLE_MINUTES} min`,
};

export const minutesSince = (iso: string, now: number): number =>
  Math.max(0, Math.round((now - new Date(iso).getTime()) / 60_000));

/**
 * How a table stands, the same on the tablet and in HQ. Seated: open, something not sent yet (or nothing ordered).
 * Ordered: everything is with the kitchen. Bill requested comes before "over 90 min": it is what someone must act on.
 */
export function tableState(
  order: {
    openedAt: string;
    allSent: boolean;
    totalMinor: number;
    billRequestedAt?: string | null | undefined;
  } | null,
  now: number,
): TableState {
  if (!order) return 'available';
  if (order.billRequestedAt) return 'bill';
  if (minutesSince(order.openedAt, now) >= LONG_TABLE_MINUTES) return 'long';
  return order.allSent && order.totalMinor > 0 ? 'ordered' : 'seated';
}
