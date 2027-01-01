import { schema } from '@tably/db/pg';
import {
  bumpItems,
  checkReady,
  settleTicket,
  type AlertOrder,
  type KitchenChanges,
  type KitchenLineRecord,
} from '@tably/pos-core';
import { and, asc, eq, inArray, or, sql } from 'drizzle-orm';
import { conflict } from '../authz';
import type { Tx } from '../db';
import { notFound } from '../errors';

/*
 * How far the kitchen is with each item, in the cloud (docs/phase-10-plan.md, part 4). Whoever changes it holds the bill's
 * row, then the ticket's, like everything that moves items; the bill's version stays as it is.
 */

const { diningTables, kitchenTickets, onlineOrders, orderLines, orders } = schema;
export type TicketRow = typeof kitchenTickets.$inferSelect;
type LineRow = typeof orderLines.$inferSelect;

export const kitchenLine = (l: LineRow): KitchenLineRecord => ({
  id: l.id,
  status: l.status as KitchenLineRecord['status'],
  ticketId: l.ticketId,
  sentAt: l.sentAt?.toISOString() ?? null,
  kitchen: l.kitchen,
});

/** A ticket of this location to change, with its bill held first. */
export async function lockTicket(tx: Tx, locationId: string, id: string): Promise<TicketRow> {
  const mine = and(eq(kitchenTickets.id, id), eq(kitchenTickets.locationId, locationId));
  const [seen] = await tx
    .select({ orderId: kitchenTickets.orderId })
    .from(kitchenTickets)
    .where(mine);
  if (!seen) throw notFound('Ticket not found');
  await tx.select({ id: orders.id }).from(orders).where(eq(orders.id, seen.orderId)).for('update');
  const [row] = await tx.select().from(kitchenTickets).where(mine).for('update');
  if (row!.orderId !== seen.orderId)
    throw conflict('This ticket just moved to another table. Try again.', 'TICKET_MOVED');
  return row!;
}

export const linesOfTickets = async (tx: Tx, ticketIds: readonly string[]): Promise<LineRow[]> =>
  ticketIds.length === 0
    ? []
    : tx
        .select()
        .from(orderLines)
        .where(inArray(orderLines.ticketId, [...ticketIds]))
        .orderBy(asc(orderLines.createdAt), asc(orderLines.id));

export async function saveKitchen(tx: Tx, changes: KitchenChanges): Promise<void> {
  for (const [id, kitchen] of changes)
    await tx.update(orderLines).set({ kitchen }).where(eq(orderLines.id, id));
}

/** Look at these tickets again after their items changed: done when nothing is left to make. */
export async function settleTickets(
  tx: Tx,
  ticketIds: readonly (string | null)[],
): Promise<TicketRow[]> {
  const ids = [...new Set(ticketIds.filter((id): id is string => id !== null))].sort();
  if (ids.length === 0) return [];
  const rows = await tx
    .select()
    .from(kitchenTickets)
    .where(inArray(kitchenTickets.id, ids))
    .orderBy(asc(kitchenTickets.id))
    .for('update');
  const lines = await linesOfTickets(tx, ids);
  const out: TicketRow[] = [];
  for (const t of rows) {
    const now = settleTicket(lines.filter((l) => l.ticketId === t.id).map(kitchenLine));
    // One that was done keeps the time it had.
    if (now.status === t.status) {
      out.push(t);
      continue;
    }
    const [saved] = await tx
      .update(kitchenTickets)
      // Finished just now it waits for its bump; with something to make again the bump is undone.
      .set({
        status: now.status,
        doneAt: now.doneAt ? new Date(now.doneAt) : null,
        bumpedAt: null,
      })
      .where(eq(kitchenTickets.id, t.id))
      .returning();
    out.push(saved!);
  }
  return out;
}

/** Write what changed on one ticket's items, and the ticket with it. */
export async function changeItems(
  tx: Tx,
  ticket: TicketRow,
  changes: KitchenChanges,
): Promise<TicketRow> {
  if (changes.size === 0) return ticket;
  await saveKitchen(tx, changes);
  return (await settleTickets(tx, [ticket.id]))[0]!;
}

/**
 * Bump: the ticket leaves the kitchen screen. `onlyReady`: not before it is finished. Otherwise everything left becomes ready
 * first, and it stays while the waiter has to answer about an item. Bumped twice, it was bumped the first time.
 */
export async function bumpTicket(
  tx: Tx,
  ticket: TicketRow,
  { onlyReady = false } = {},
): Promise<TicketRow> {
  if (onlyReady) checkReady(ticket);
  const now = new Date();
  const done =
    ticket.status === 'done'
      ? ticket
      : await changeItems(
          tx,
          ticket,
          bumpItems((await linesOfTickets(tx, [ticket.id])).map(kitchenLine), now.toISOString()),
        );
  if (done.status !== 'done' || done.bumpedAt) return done;
  const [bumped] = await tx
    .update(kitchenTickets)
    .set({ bumpedAt: now })
    .where(eq(kitchenTickets.id, ticket.id))
    .returning();
  return bumped!;
}

/** Today's bills with something ready or asked, as the till's alerts read them. */
export async function alertOrders(tx: Tx, locationId: string, day: string): Promise<AlertOrder[]> {
  const rows = await tx
    .select({ line: orderLines, order: orders, tableName: diningTables.name })
    .from(orders)
    .innerJoin(orderLines, eq(orderLines.orderId, orders.id))
    .leftJoin(diningTables, eq(diningTables.id, orders.tableId))
    .where(
      and(
        eq(orders.locationId, locationId),
        eq(orders.tradingDay, day),
        inArray(orders.status, ['open', 'paid']),
        eq(orderLines.status, 'sent'),
        or(
          sql`${orderLines.kitchen}->>'readyAt' is not null and ${orderLines.kitchen}->>'servedAt' is null`,
          sql`${orderLines.kitchen}->'ask'->>'status' = 'open'`,
        ),
      ),
    );
  if (rows.length === 0) return [];
  const byOrder = new Map<string, AlertOrder>();
  const online = new Set(
    (
      await tx
        .select({ id: onlineOrders.orderId })
        .from(onlineOrders)
        .where(inArray(onlineOrders.orderId, [...new Set(rows.map((r) => r.order.id))]))
    ).map((o) => o.id),
  );
  for (const { line, order, tableName } of rows) {
    const seen = byOrder.get(order.id);
    const lines = [
      ...(seen?.lines ?? []),
      { ...kitchenLine(line), name: line.name, quantity: line.quantity },
    ];
    byOrder.set(order.id, {
      id: order.id,
      orderNumber: order.orderNumber,
      type: order.type as AlertOrder['type'],
      status: order.status as AlertOrder['status'],
      tableId: order.tableId,
      tableName,
      closedAt: order.closedAt?.toISOString() ?? null,
      serverMembershipId: order.serverMembershipId ?? order.openedByMembershipId,
      online: online.has(order.id),
      lines,
    });
  }
  return [...byOrder.values()];
}
