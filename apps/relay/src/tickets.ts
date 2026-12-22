import { minuteLabel, type KitchenTicket } from '@tably/domain';
import { localTime, type KitchenTicketState, type OrderState } from '@tably/pos-core';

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
    orderType: order?.type === 'takeaway' ? 'takeaway' : 'dine_in',
    tableName: tableName(order?.tableId ?? null),
    serverName: order?.openedByName ?? null,
    stationId: t.stationId,
    status: t.status,
    sentAt: t.sentAt,
    doneAt: t.doneAt,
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
    })),
  };
}
