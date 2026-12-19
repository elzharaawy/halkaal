import type { LineRecord, OrderRecord } from './orders';

/*
 * Events the Relay writes to its outbox (plan §6), one or more per change, in the same transaction as the
 * change. Each is a fact with everything needed to replay it in the cloud: it carries the resulting order
 * state (lines with their price, tax rate and modifier snapshots), so the cloud never prices again.
 */

/** A line as the Relay stores it: the order line plus what the ledger needs later. */
export interface RelayLine extends LineRecord {
  revenueAccountId: string | null;
  createdAt: string;
  voidedAt: string | null;
}

/** The order state carried by every order event. */
export interface OrderState extends OrderRecord {
  orgId: string;
  businessId: string;
  openedByMembershipId: string | null;
  lines: RelayLine[];
}

export interface KitchenTicketState {
  id: string;
  orderId: string;
  locationId: string;
  stationId: string | null;
  status: 'new' | 'done';
  sentAt: string;
  doneAt: string | null;
}

/** Who did it, and the tablet it was done on. */
export interface EventActor {
  membershipId: string | null;
  name: string | null;
  deviceId: string;
}

interface Base<T extends string> {
  type: T;
  occurredAt: string;
  by: EventActor;
}

export type OrderEventType =
  | 'order.opened'
  | 'order.updated'
  | 'order.items_added'
  | 'order.line_changed'
  | 'order.items_removed'
  | 'order.sent'
  | 'order.line_voided'
  | 'order.cancelled';

export interface OrderEvent extends Base<OrderEventType> {
  orderId: string;
  /** The order version this change produced. */
  version: number;
  /** The line(s) the change was about, when it was about lines. */
  lineIds?: string[];
  /** Void reason and approver, for the audit trail. */
  reason?: string;
  approvedByName?: string | null;
  order: OrderState;
  /** Tickets made by `order.sent`. */
  tickets?: KitchenTicketState[];
}

export interface TicketEvent extends Base<'ticket.bumped' | 'ticket.recalled'> {
  ticket: KitchenTicketState;
}

export interface AvailabilityEvent extends Base<'item.availability_set'> {
  itemId: string;
  isAvailable: boolean;
}

export interface DevicePairedEvent extends Base<'device.paired'> {
  device: { id: string; name: string; kind: 'terminal' | 'kds'; tokenHash: string };
}

export interface PinLockedEvent extends Base<'pin.locked'> {
  membershipId: string;
  lockedUntil: string;
}

export type RelayEvent =
  OrderEvent | TicketEvent | AvailabilityEvent | DevicePairedEvent | PinLockedEvent;

export type RelayEventType = RelayEvent['type'];

/** The aggregate an event belongs to (its order, ticket, item, device or membership). */
export function aggregateOf(event: RelayEvent): string {
  switch (event.type) {
    case 'ticket.bumped':
    case 'ticket.recalled':
      return event.ticket.id;
    case 'item.availability_set':
      return event.itemId;
    case 'device.paired':
      return event.device.id;
    case 'pin.locked':
      return event.membershipId;
    default:
      return event.orderId;
  }
}
