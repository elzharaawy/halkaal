import { schema } from '@tably/db/sqlite';
import {
  bumpItems,
  checkReady,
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
    // Finished just now it waits for its bump; with something to make again the bump is undone.
    const set = {
      status: now.status,
      doneAt: now.doneAt ? new Date(now.doneAt) : null,
      bumpedAt: null,
    };
    await db.update(liveTickets).set(set).where(eq(liveTickets.id, row.id));
    changed.push(ticketState({ ...row, ...set }));
  }
  return changed;
}

/** Save what changed on an order's items, settle their tickets and tell the cloud, one event per ticket. The order as it then is. */
export async function saveItems(
  w: Writer,
  order: OrderState,
  changes: KitchenChanges,
  by: EventActor,
  now: Date,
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
      type: 'ticket.items_changed',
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

/**
 * Bump: the ticket leaves the kitchen screen, here or in HQ. `onlyReady`: not before it is finished. Otherwise everything left
 * becomes ready first, and it stays while the waiter has to answer about an item. Bumped twice, it was bumped the first time.
 */
export async function bumpTicket(
  w: Writer,
  ticket: typeof liveTickets.$inferSelect,
  order: OrderState,
  by: EventActor,
  now: Date,
  { onlyReady = false } = {},
): Promise<OrderState> {
  if (onlyReady) checkReady(ticket);
  if (ticket.bumpedAt) return order;
  const changes = bumpItems(
    order.lines.filter((l) => l.ticketId === ticket.id),
    now.toISOString(),
  );
  const next = changes.size > 0 ? { ...order, lines: withKitchen(order.lines, changes) } : order;
  if (changes.size > 0) await saveState(w.db, next);
  const [settled] = await settleTickets(w.db, next, [ticket.id]);
  const done = (settled ?? ticket).status === 'done';
  // Only questions to the waiter are left: nothing changes.
  if (!done && changes.size === 0) return order;
  if (done)
    await w.db.update(liveTickets).set({ bumpedAt: now }).where(eq(liveTickets.id, ticket.id));
  const [row] = await w.db.select().from(liveTickets).where(eq(liveTickets.id, ticket.id));
  w.emit({
    type: 'ticket.bumped',
    occurredAt: now.toISOString(),
    by,
    ticket: ticketState(row!),
    // Always there: without them the cloud takes the event for one of an older Relay.
    lines: [...changes].map(([id, kitchen]) => ({ id, kitchen })),
  });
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
