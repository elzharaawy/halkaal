import { guestFirstName, minuteLabel, type KitchenTicket } from '@tably/domain';
import type { schema } from '@tably/db/sqlite';
import { localTime, waiterOf, type KitchenTicketState, type OrderState } from '@tably/pos-core';

/** A stored ticket as events and the kitchen read it. */
export const ticketState = (t: typeof schema.liveTickets.$inferSelect): KitchenTicketState => ({
  id: t.id,
  orderId: t.orderId,
  locationId: t.locationId,
  stationId: t.stationId,
  status: t.status,
  sentAt: t.sentAt.toISOString(),
  doneAt: t.doneAt ? t.doneAt.toISOString() : null,
  bumpedAt: t.bumpedAt ? t.bumpedAt.toISOString() : null,
  splitFromId: t.splitFromId,
});

/** A ticket as the kitchen sees it (display and printed ticket): its lines by course, then time. */
export function kitchenTicketOf(
  t: KitchenTicketState,
  order: OrderState | undefined,
  tableName: (id: string | null) => string | null,
  /** An online order (pay at pickup): the guest's first name and the pickup time, shown at the location's time. */
  online?: { guestName: string; pickupAt: string } | null,
  timezone?: string,
): KitchenTicket {
  const lines = (order?.lines ?? [])
    .filter((l) => l.ticketId === t.id)
    .sort(
      (a, b) =>
        a.course - b.course || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
    );
  return {
    id: t.id,
    orderId: t.orderId,
    orderNumber: order?.orderNumber ?? 0,
    orderType: order?.type ?? 'dine_in',
    tableName: tableName(order?.tableId ?? null),
    serverName: order ? waiterOf(order).name : null,
    stationId: t.stationId,
    status: t.status,
    sentAt: t.sentAt,
    doneAt: t.doneAt,
    bumpedAt: t.bumpedAt ?? null,
    deliveryName: order?.delivery ? guestFirstName(order.delivery.name) : null,
    online:
      online && timezone
        ? {
            ...online,
            pickupLabel: minuteLabel(localTime(new Date(online.pickupAt), timezone).minute),
          }
        : null,
    lines: lines.map((l) => ({
      id: l.id,
      name: l.name,
      quantity: l.quantity,
      course: l.course,
      seat: l.seat,
      note: l.note,
      modifiers: l.modifiers.map((m) => m.name),
      status: l.status,
      kitchen: l.kitchen ?? null,
    })),
  };
}
