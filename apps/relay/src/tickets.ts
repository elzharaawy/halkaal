import type { KitchenTicket } from '@tably/domain';
import type { KitchenTicketState, OrderState } from '@tably/pos-core';

/** A ticket as the kitchen sees it (display and printed ticket): its lines by course, then time. */
export function kitchenTicketOf(
  t: KitchenTicketState,
  order: OrderState | undefined,
  tableName: (id: string | null) => string | null,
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
    online: null,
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
