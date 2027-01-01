import {
  type Floor,
  type FloorTable,
  type MoveItems,
  type Order,
  type OrderLine,
  type PosMenu,
  orderPlace,
} from '@tably/domain';
import { checkTakesItems, checkWaiter, PosError, UNLOCK_MINUTES, waiterOf } from '@tably/pos-core';
import { useSyncExternalStore } from 'react';
import type { Staff } from './shell';

/*
 * Tables and waiters on the till (docs/phase-10-plan.md, part 2): whose bill it is, and where it or its items can go. The
 * server decides; this is so the screen offers what will work and says why something will not.
 */

type WhoseBill = Pick<Order, 'id' | 'serverMembershipId' | 'serverName' | 'openedByName'>;

// ─── bills a manager's PIN opened ───────────────────────────────────────────

let open: ReadonlySet<string> = new Set();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const listeners = new Set<() => void>();
const keyOf = (membershipId: string, orderId: string) => `${membershipId}:${orderId}`;
const change = (next: ReadonlySet<string>) => {
  open = next;
  for (const l of listeners) l();
};
const close = (key: string) => {
  clearTimeout(timers.get(key));
  timers.delete(key);
  if (open.has(key)) change(new Set([...open].filter((k) => k !== key)));
};

/** Other waiters' bills a PIN opened on this tablet, for whom, until the time is over. The server keeps its own time. */
export const unlocks = {
  get: () => open,
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  add(membershipId: string, orderId: string) {
    const key = keyOf(membershipId, orderId);
    clearTimeout(timers.get(key));
    timers.set(
      key,
      setTimeout(() => close(key), UNLOCK_MINUTES * 60_000),
    );
    change(new Set([...open, key]));
  },
  /** Handed over, or the server says that the time is over. */
  remove: (membershipId: string, orderId: string) => close(keyOf(membershipId, orderId)),
  clear: () => {
    for (const key of [...open]) close(key);
  },
};
export const useUnlocks = () => useSyncExternalStore(unlocks.subscribe, unlocks.get);

/** Whose bill it is when this person may only look at it; null when they may change it. */
export function lockedBy(
  order: WhoseBill,
  who: {
    menu: Pick<PosMenu, 'protectWaiterBills'>;
    me: Pick<Staff, 'membershipId' | 'canChangeOthers'>;
    /** A guest's online order is nobody's. */
    online: boolean;
    open: ReadonlySet<string>;
  },
): string | null {
  const waiter = waiterOf(order);
  const now = new Date();
  try {
    checkWaiter({
      protect: who.menu.protectWaiterBills ?? false,
      waiter,
      online: who.online,
      me: who.me.membershipId,
      allowed: who.me.canChangeOthers,
      unlockedAt: who.open.has(keyOf(who.me.membershipId, order.id)) ? now : null,
      now,
    });
    return null;
  } catch (e) {
    if (e instanceof PosError) return waiter.name;
    throw e;
  }
}

/** For "My tables". An older Relay does not say whose a bill is now: then it is whoever opened it. */
export const isMine = (
  order: Pick<WhoseBill, 'serverMembershipId' | 'openedByName'>,
  me: Pick<Staff, 'membershipId' | 'displayName'>,
): boolean =>
  order.serverMembershipId
    ? order.serverMembershipId === me.membershipId
    : order.openedByName === me.displayName;

// ─── where things can go ────────────────────────────────────────────────────

/** Tables without an open bill, area by area. */
export function freeTables(floor: Floor): { area: string; tables: FloorTable[] }[] {
  const areas = new Map<string, FloorTable[]>();
  for (const t of floor.tables)
    if (!t.order && t.isActive) areas.set(t.area, [...(areas.get(t.area) ?? []), t]);
  return [...areas].map(([area, tables]) => ({ area, tables }));
}

export interface OpenBill {
  id: string;
  /** "7 · #1038" on a tile, "Table 7, #1038" in a sentence. */
  name: string;
  label: string;
  atTable: boolean;
  covers: number;
  waiter: string | null;
  totalMinor: number;
}

/** The other open bills here. */
export function openBills(floor: Floor, notThis: string): OpenBill[] {
  const of = (
    o: Pick<Order, 'id' | 'orderNumber' | 'covers' | 'totalMinor' | 'serverName' | 'openedByName'>,
    table: string | null,
    /** "Takeaway" or "Delivery", for one without a table. */
    place = '',
  ): OpenBill => ({
    id: o.id,
    name: table ? `${table} · #${o.orderNumber}` : `${place} #${o.orderNumber}`,
    label: table ? `Table ${table}, #${o.orderNumber}` : `${place} #${o.orderNumber}`,
    atTable: table !== null,
    covers: o.covers,
    waiter: o.serverName ?? o.openedByName,
    totalMinor: o.totalMinor,
  });
  return [
    ...floor.tables.flatMap((t) => (t.order ? [of(t.order, t.name)] : [])),
    ...floor.takeaways.map((o) => of(o, null, orderPlace(o))),
  ].filter((b) => b.id !== notThis);
}

/** Why nothing can be moved off or onto this bill, in the server's words; null when it can. */
export function stuckBill(order: Order, online: boolean): string | null {
  try {
    checkTakesItems({ ...order, hasPayments: order.payments.length > 0, online });
    return null;
  } catch (e) {
    if (e instanceof PosError) return e.message;
    throw e;
  }
}

/** Voided items stay where they were voided. */
export const movable = (order: Pick<Order, 'lines'>): OrderLine[] =>
  order.lines.filter((l) => l.status !== 'void');

/** What was chosen (how many of each line), as it is sent. `all`: nothing would be left, which is another action. */
export function moveCount(
  order: Pick<Order, 'lines'>,
  chosen: Readonly<Record<string, number>>,
): { lines: MoveItems['lines']; items: number; all: boolean } {
  const all = movable(order);
  const lines = all.flatMap((l) => {
    const quantity = Math.min(chosen[l.id] ?? 0, l.quantity);
    return quantity > 0 ? [{ lineId: l.id, quantity }] : [];
  });
  return {
    lines,
    items: lines.reduce((n, l) => n + l.quantity, 0),
    all: all.length > 0 && all.every((l) => (chosen[l.id] ?? 0) >= l.quantity),
  };
}
