import { schema } from '@tably/db/sqlite';
import {
  fillBumped,
  settleTicket,
  withKitchen,
  type EventActor,
  type KitchenChanges,
  type KitchenTicketState,
  type OrderState,
} from '@tably/pos-core';
import { eq, inArray } from 'drizzle-orm';
import type { RelayDb } from './db';
import { saveState } from './pos-routes';
import type { Writer } from './store';
import { ticketState } from './tickets';

/*
 * How far the kitchen is with each item, on the Relay (docs/phase-10-plan.md, part 4). An item's state is part of its line in
 * the order's record; the order keeps its version, because nothing of the bill changes.
 */

const { liveTickets } = schema;

/** Look at these tickets of the order again after its items changed: done when nothing is left to make. Those that changed. */
export async function settleTickets(
  db: RelayDb,
  order: Pick<OrderState, 'lines'>,
  ticketIds: readonly (string | null)[],
): Promise<KitchenTicketState[]> {
  const ids = [...new Set(ticketIds.filter((id): id is string => id !== null))];
  if (ids.length === 0) return [];
  const rows = await db.select().from(liveTickets).where(inArray(liveTickets.id, ids));
  const changed: KitchenTicketState[] = [];
  for (const row of rows) {
    const now = settleTicket(order.lines.filter((l) => l.ticketId === row.id));
    // One that was done keeps the time it had.
    if (now.status === row.status) continue;
    const set = { status: now.status, doneAt: now.doneAt ? new Date(now.doneAt) : null };
    await db.update(liveTickets).set(set).where(eq(liveTickets.id, row.id));
    changed.push(ticketState({ ...row, ...set }));
  }
  return changed;
}

/**
 * Save what changed on an order's items, settle their tickets and tell the cloud, one event per ticket. The order as it then
 * is; `type` for a ticket bumped or recalled as a whole.
 */
export async function saveItems(
  w: Writer,
  order: OrderState,
  changes: KitchenChanges,
  by: EventActor,
  now: Date,
  type: 'ticket.bumped' | 'ticket.recalled' | 'ticket.items_changed' = 'ticket.items_changed',
): Promise<OrderState> {
  if (changes.size === 0) return order;
  const next = { ...order, lines: withKitchen(order.lines, changes) };
  await saveState(w.db, next);
  const touched = next.lines.filter((l) => changes.has(l.id));
  const ids = [...new Set(touched.flatMap((l) => l.ticketId ?? []))];
  await settleTickets(w.db, next, ids);
  for (const id of ids) {
    const [row] = await w.db.select().from(liveTickets).where(eq(liveTickets.id, id));
    if (!row) continue;
    w.emit({
      type,
      occurredAt: now.toISOString(),
      by,
      ticket: ticketState(row),
      lines: touched
        .filter((l) => l.ticketId === id)
        .map((l) => ({ id: l.id, kitchen: changes.get(l.id)! })),
    });
  }
  return next;
}

/** An order taken over from a Relay that knew whole tickets only: its bumped tickets' items are ready. */
export function withBumped(order: OrderState, tickets: readonly KitchenTicketState[]): OrderState {
  let { lines } = order;
  for (const t of tickets)
    if (t.status === 'done' && t.doneAt)
      lines = withKitchen(
        lines,
        fillBumped(
          lines.filter((l) => l.ticketId === t.id),
          t,
        ),
      );
  return { ...order, lines };
}
