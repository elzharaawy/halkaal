import { formatMinor, type Delivery, type Order } from '@tably/domain';
import { badRequest, conflict } from './errors';

/*
 * Order rules shared by the API (Postgres) and the Relay (SQLite). Permission checks (403) stay with the
 * callers, which know who is signed in; these only look at the order and its lines.
 */

/** A new order: dine-in needs a table, a takeaway and a delivery have none, and only a delivery goes somewhere. */
export function checkNewOrder(input: {
  type: Order['type'];
  tableId?: string | null;
  delivery?: Delivery | null | undefined;
}): void {
  if (input.type === 'dine_in' && !input.tableId)
    throw badRequest('TABLE_REQUIRED', 'Choose a table');
  if (input.type !== 'dine_in' && input.tableId)
    throw badRequest(
      'INVALID_ORDER',
      `${input.type === 'delivery' ? 'A delivery' : 'Takeaway'} has no table`,
    );
  checkDelivery(input.type, input.delivery);
  if (input.type === 'delivery' && !input.delivery)
    throw badRequest(
      'DELIVERY_DETAILS_REQUIRED',
      'A delivery needs a name, a phone number and an address',
    );
}

/** Who it goes to is a delivery's, and no other order's. */
export function checkDelivery(type: Order['type'], delivery: Delivery | null | undefined): void {
  if (delivery && type !== 'delivery')
    throw badRequest('NOT_A_DELIVERY', 'Only a delivery has an address');
}

/** Changes need an open order, and the version the client last saw (when it sends one). */
export function checkChange(
  order: {
    status: string;
    version: number;
    mergedInto?: { orderNumber: number } | null | undefined;
  },
  version?: number,
): void {
  if (order.status !== 'open')
    throw conflict(
      'ORDER_CLOSED',
      order.mergedInto
        ? `This bill was joined into #${order.mergedInto.orderNumber}`
        : 'This order is closed',
    );
  if (version !== undefined && version !== order.version)
    throw conflict(
      'VERSION_CONFLICT',
      'This order changed on another device. Refresh and try again.',
    );
}

/** Payments are never undone by an order change: the bill may not go below what was paid. */
export function checkNotBelowPaid(order: Order): void {
  if (order.balanceMinor < 0)
    throw conflict(
      'BELOW_PAID',
      `${formatMinor(order.paidMinor)} has already been paid; the bill cannot go below that`,
    );
}

/** Quantity, seat, course and note change only before the line goes to the kitchen. */
export function checkEditable(line: { status: string }): void {
  if (line.status !== 'pending')
    throw conflict('LINE_SENT', 'That line was already sent to the kitchen');
}

/**
 * Taking a line off: a new one is deleted; one already sent is voided (the caller checks `orders:void`
 * and then `requireReason`).
 */
export function removalOf(line: { status: string }): 'delete' | 'void' {
  if (line.status === 'void') throw conflict('LINE_VOID', 'That line is already void');
  return line.status === 'pending' ? 'delete' : 'void';
}

export function requireReason(reason: string | null | undefined): string {
  if (!reason) throw badRequest('REASON_REQUIRED', 'Give a reason for the void');
  return reason;
}

/** Only lines already sent are voided; new ones are removed. */
export function checkVoidable(line: { status: string }): void {
  if (line.status === 'void') throw conflict('LINE_VOID', 'That line is already void');
  if (line.status === 'pending')
    throw conflict('LINE_PENDING', 'New items are removed, not voided');
}

/** One kitchen ticket per station for the pending lines, in the order stations first appear. */
export function ticketsToSend(
  lines: readonly { id: string; status: string; stationId: string | null }[],
): { stationId: string | null; lineIds: string[] }[] {
  const pending = lines.filter((l) => l.status === 'pending');
  if (pending.length === 0) throw badRequest('NOTHING_TO_SEND', 'There is nothing new to send');
  const byStation = new Map<string | null, string[]>();
  for (const l of pending)
    byStation.set(l.stationId, [...(byStation.get(l.stationId) ?? []), l.id]);
  return [...byStation].map(([stationId, lineIds]) => ({ stationId, lineIds }));
}

/**
 * Cancelling an order opened by mistake: never once paid; when something was sent, the caller must
 * check `orders:void` (`needsVoidPermission`).
 */
export function checkCancel(input: { hasPayments: boolean; hasSent: boolean }): {
  needsVoidPermission: boolean;
} {
  if (input.hasPayments)
    throw conflict('HAS_PAYMENTS', 'This order has payments; it cannot be cancelled');
  return { needsVoidPermission: input.hasSent };
}
