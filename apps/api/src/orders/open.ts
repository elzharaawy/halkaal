import { schema } from '@tably/db/pg';
import { tradingDay, type Delivery, type GivenDiscount, type Order } from '@tably/domain';
import { ticketsToSend } from '@tably/pos-core';
import { and, eq, inArray } from 'drizzle-orm';
import type { Tx } from '../db';
import { AppError, notFound } from '../errors';
import { takeOrderNumber } from '../online/online-orders';

/*
 * Opening an order and sending its items, as the till's routes do it: one by one (`POST /orders`, `/lines`, `/send`) or all
 * in one go (`POST /orders/place`).
 */

const { businesses, diningTables, kitchenTickets, orderLines, orders } = schema;

const occupied = (orderId?: string) =>
  new AppError(
    409,
    'TABLE_OCCUPIED',
    'That table already has an open order',
    orderId ? { orderId } : undefined,
  );

const openAt = async (tx: Tx, tableId: string) =>
  (
    await tx
      .select({ id: orders.id })
      .from(orders)
      .where(and(eq(orders.tableId, tableId), eq(orders.status, 'open')))
  )[0]?.id;

/** Two tablets took the same table at the same moment: the one that lost is told which bill is there now. */
export const tableTaken = async (tx: Tx, tableId: string | null | undefined) =>
  occupied(tableId ? await openAt(tx, tableId) : undefined);

/** A new order with the next number of its trading day, on a table of this location that is free, or on none. */
export async function openOrder(
  tx: Tx,
  loc: typeof schema.locations.$inferSelect,
  who: { membershipId: string; name: string },
  order: {
    id?: string;
    type: Order['type'];
    tableId?: string | null | undefined;
    covers: number;
    note?: string | null | undefined;
    customerId?: string | null | undefined;
    delivery?: Delivery | null | undefined;
    discount?: GivenDiscount | null;
  },
  now: Date,
): Promise<typeof orders.$inferSelect> {
  let tableArea: string | null = null;
  if (order.tableId) {
    const [table] = await tx
      .select()
      .from(diningTables)
      .where(and(eq(diningTables.id, order.tableId), eq(diningTables.locationId, loc.id)))
      // Against its removal in HQ at the same moment (`tables.ts`).
      .for('share');
    if (!table || !table.isActive) throw notFound('Table not found');
    tableArea = table.area;
    const existing = await openAt(tx, table.id);
    if (existing) throw occupied(existing);
  }
  const [biz] = await tx
    .select({ currency: businesses.currency })
    .from(businesses)
    .where(eq(businesses.id, loc.businessId));
  const day = tradingDay(now, loc.timezone, loc.dayRolloverHour);
  const [row] = await tx
    .insert(orders)
    .values({
      ...(order.id ? { id: order.id } : {}),
      orgId: loc.orgId,
      businessId: loc.businessId,
      locationId: loc.id,
      orderNumber: await takeOrderNumber(tx, { orgId: loc.orgId, locationId: loc.id }, day),
      tradingDay: day,
      type: order.type,
      tableId: order.tableId ?? null,
      tableArea,
      covers: order.covers,
      note: order.note ?? null,
      customerId: order.customerId ?? null,
      delivery: order.delivery ?? null,
      discount: order.discount ?? null,
      currency: biz!.currency,
      openedAt: now,
      openedByMembershipId: who.membershipId,
      openedByName: who.name,
    })
    .returning();
  return row!;
}

/** Everything on the order that is not sent yet goes to the kitchen, one ticket per station. */
export async function sendPending(
  tx: Tx,
  order: { id: string; orgId: string; locationId: string },
  now: Date,
): Promise<string[]> {
  const pending = await tx
    .select({ id: orderLines.id, status: orderLines.status, stationId: orderLines.stationId })
    .from(orderLines)
    .where(and(eq(orderLines.orderId, order.id), eq(orderLines.status, 'pending')));
  const ticketIds: string[] = [];
  for (const { stationId, lineIds } of ticketsToSend(pending)) {
    const [ticket] = await tx
      .insert(kitchenTickets)
      .values({
        orgId: order.orgId,
        locationId: order.locationId,
        orderId: order.id,
        stationId,
        sentAt: now,
      })
      .returning({ id: kitchenTickets.id });
    ticketIds.push(ticket!.id);
    await tx
      .update(orderLines)
      .set({ status: 'sent', sentAt: now, ticketId: ticket!.id })
      .where(inArray(orderLines.id, lineIds));
  }
  return ticketIds;
}
