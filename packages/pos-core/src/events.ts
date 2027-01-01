import type {
  ApprovalAlert,
  KeptRate,
  KitchenReprint,
  LineKitchen,
  OnlineOrder,
  OrderMove,
  RelayPrinter,
  RelayWaiting,
} from '@tably/domain';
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
  /** The table's floor area when the order was made; missing on orders from before it was kept. */
  tableArea?: string | null;
  /** Which print of the paid receipt was the first. */
  receiptPrintId?: string | null;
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
  /** Off the kitchen's screen; missing from a Relay older than 0.1.11, where "done" says so (`bumpedAtOf`). */
  bumpedAt?: string | null;
  /** Cut off this ticket when part of it moved to another bill; missing from a Relay older than 0.1.11. */
  splitFromId?: string | null;
}

/** Who did it, and the tablet it was done on. */
export interface EventActor {
  membershipId: string | null;
  name: string | null;
  deviceId: string;
  /**
   * When the Relay downloaded the HQ copy whose PIN hash signed this person in. The cloud flags the change when HQ
   * had changed their PIN (or removed them) after that copy (plan §8.4).
   */
  hqAt?: string | null;
}

/** The manager who approved it with their PIN (void, refund, paid out, recount, close outside tolerance). */
export interface EventApprover {
  membershipId: string;
  name: string;
  /** When the Relay downloaded the HQ copy that checked their PIN. */
  hqAt?: string | null;
}

interface Base<T extends string> {
  type: T;
  /** When it happened. A change a tablet made while the Relay was out of reach keeps the tablet's own time. */
  occurredAt: string;
  /** When the Relay heard of it (the same as `occurredAt` unless it came from an offline tablet). */
  receivedAt?: string;
  by: EventActor;
  /** Set when a manager approved the change (plan §8.4: the cloud checks they were still staff). */
  approvedBy?: EventApprover | null;
}

export type OrderEventType =
  | 'order.opened'
  | 'order.updated'
  | 'order.items_added'
  | 'order.line_changed'
  | 'order.items_removed'
  | 'order.sent'
  | 'order.line_voided'
  /** Items or the whole bill given free, or charged for again; `paid` when that closed the bill. */
  | 'order.comped'
  | 'order.uncomped'
  /** A discount given (or replaced) on an item or the bill, or taken off again. */
  | 'order.discounted'
  | 'order.undiscounted'
  /** A bill with nothing left to pay, closed without a payment. */
  | 'order.closed'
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
  /** Tickets made by `order.sent`, or finished because their last open item was voided. */
  tickets?: KitchenTicketState[];
  /** `order.cancelled` of an accepted online order nobody collected: the cloud closes it and logs the food as waste. */
  notCollected?: { onlineOrderId: string; reason: string };
  /** `order.sent` with the items of an order from the table a waiter accepted: the cloud notes which bill they are on. */
  tableRequestId?: string;
}

export type OrderMoveEventType =
  'order.moved' | 'order.merged' | 'order.items_moved' | 'order.handed_over' | 'order.unlocked';

/**
 * A table moved, bills joined, items moved, a bill handed over or opened with a PIN (docs/phase-10-plan.md, part 2). One event
 * for both bills, so the cloud never has an item twice or not at all: `other` is the bill the items went to.
 */
export interface OrderMoveEvent extends Base<OrderMoveEventType> {
  orderId: string;
  version: number;
  order: OrderState;
  other?: OrderState;
  /** Kitchen tickets that are the other bill's now, those cut off one included, and those they were cut off. */
  tickets?: KitchenTicketState[];
  move: OrderMove;
}

/** The first print of a paid receipt: every later one says COPY. */
export interface ReceiptPrintedEvent extends Base<'receipt.printed'> {
  orderId: string;
  printId: string;
}

export interface TicketEvent extends Base<
  /** `items_changed`: a tap on an item, a request or its answer, or items served. */
  'ticket.bumped' | 'ticket.recalled' | 'ticket.items_changed'
> {
  ticket: KitchenTicketState;
  /** The items it changed, as they now are. Missing from a Relay older than 0.1.11. */
  lines?: { id: string; kitchen: LineKitchen }[];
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

// ─── money (the cloud applies these from slice 5; the Relay writes them from slice 6) ──────────

/** A payment or refund as the Relay records it (insert-only, like the cloud's `payments`). */
export interface PaymentRecord {
  id: string;
  kind: 'payment' | 'refund';
  method: 'cash' | 'card' | 'account';
  /** Guest credit: whose account (their name stays out of events: it can be deleted on request). */
  customerId?: string | null;
  /** Towards the bill (refunds: given back from it). */
  amountMinor: number;
  tipMinor: number;
  /** Cash payments: handed over (amount + tip + change). */
  tenderedMinor: number | null;
  changeMinor: number;
  /** The card machine's approval code, never a card number. */
  reference: string | null;
  label: string | null;
  /** The drawer shift it belongs to (required for cash). */
  shiftId: string | null;
  takenByMembershipId: string;
  takenByName: string;
  /** Somebody who may confirm payments has to look at it (missing from a Relay older than 0.1.11). */
  toCheck?: boolean;
  /** Refunds: why, and the manager who approved it. */
  reason: string | null;
  approvedByName: string | null;
  createdAt: string;
}

/** A payment taken. When it pays the bill in full the order state says `paid` and the cloud posts the sale. */
export interface PaymentCapturedEvent extends Base<'payment.captured'> {
  orderId: string;
  version: number;
  order: OrderState;
  payment: PaymentRecord;
}

/** What somebody said about a payment a waiter took. Nothing of the payment, the bill or the books changes. */
export interface PaymentCheckRecord {
  /** Made by the tablet. */
  id: string;
  paymentId: string;
  orderId: string;
  outcome: 'confirmed' | 'problem';
  note: string | null;
  byMembershipId: string;
  byName: string;
  at: string;
}

export interface PaymentCheckedEvent extends Base<'payment.checked'> {
  orderId: string;
  check: PaymentCheckRecord;
}

/** What a refund gave back for one line. */
export interface RefundLineRecord {
  orderLineId: string;
  /** 0 on a refund given back in several ways: another of its payments counts the item, this one only shares its cost. */
  quantity: number;
  netMinor: number;
  taxMinor: number;
  /** Its share of the line's discounts (missing from a Relay older than 0.1.5). */
  discountMinor?: number;
}

export interface RefundIssuedEvent extends Base<'refund.issued'> {
  orderId: string;
  version: number;
  order: OrderState;
  refund: PaymentRecord;
  lines: RefundLineRecord[];
}

/** A drawer shift as it is after the change (the cloud's `shifts` row). */
export interface ShiftState {
  id: string;
  locationId: string;
  drawerName: string;
  status: 'open' | 'closed';
  openingFloatMinor: number;
  openedByMembershipId: string;
  openedByName: string;
  openedAt: string;
  countedAt: string | null;
  countedByName: string | null;
  expectedMinor: number | null;
  countedMinor: number | null;
  differenceMinor: number | null;
  countDetail: Record<string, number> | null;
  closedByName: string | null;
  closeApprovedByName: string | null;
  closedAt: string | null;
}

export interface ShiftEvent extends Base<'shift.opened' | 'shift.counted' | 'shift.closed'> {
  shift: ShiftState;
  /** `shift.closed` that HQ asked for: which closing of its this is. */
  hqCloseId?: string;
}

export interface CashMovementRecord {
  id: string;
  kind: 'in' | 'out';
  amountMinor: number;
  reason: string;
  createdByName: string;
  approvedByName: string | null;
  createdAt: string;
}

export interface CashMovedEvent extends Base<'cash.moved'> {
  shift: ShiftState;
  movement: CashMovementRecord;
  /** Cash out for an expense: the cloud records it under the movement's id, on this category. */
  expense?: { accountId: string; note: string | null };
  /** Cash in from a guest paying what they owe: the cloud records it under the movement's id, off their account. */
  credit?: { customerId: string };
}

/**
 * Somebody staff added at the till. The only event with a customer's details: the Relay empties it once the cloud has it
 * (`forgetNames`), and so does the quarantine.
 */
export interface CustomerAddedEvent extends Base<'customer.added'> {
  customer: { id: string; name: string; phone: string };
}

/** A break within a time entry (phase 6 slice 3). */
export interface TimeBreakState {
  id: string;
  startedAt: string;
  endedAt: string | null;
  paid: boolean;
}

/**
 * A time entry as it is after the change (the cloud's `time_entries` row with its `time_breaks`). A clock-in
 * opens one, breaks start and end inside it, a clock-out closes it; a closed entry never changes again.
 */
export interface TimeEntryState {
  id: string;
  locationId: string;
  membershipId: string;
  jobRoleId: string | null;
  tradingDay: string;
  clockedInAt: string;
  clockedOutAt: string | null;
  breaks: TimeBreakState[];
}

export interface TimeEvent extends Base<
  'time.clocked_in' | 'time.break_started' | 'time.break_ended' | 'time.clocked_out'
> {
  entry: TimeEntryState;
}

/** A manager's PIN given on a tablet while it was cut off, refused when the Relay checked it: nothing changed. */
export interface ApprovalRefusedEvent extends Base<'approval.refused'> {
  alert: ApprovalAlert;
}

/** A kitchen ticket printed again. Nothing changes by it: not the order, the ticket or its times. */
export interface TicketReprintedEvent extends Base<'ticket.reprinted'> {
  reprint: KitchenReprint;
}

/** A bill printed for the first time with the second currency on: the rate it keeps. Nothing of the bill changes. */
export interface ReceiptRateKeptEvent extends Base<'receipt.rate_kept'> {
  kept: KeptRate;
}

export type RelayEvent =
  | OrderEvent
  | OrderMoveEvent
  | ReceiptPrintedEvent
  | TicketEvent
  | AvailabilityEvent
  | DevicePairedEvent
  | PinLockedEvent
  | PaymentCapturedEvent
  | PaymentCheckedEvent
  | RefundIssuedEvent
  | ShiftEvent
  | CashMovedEvent
  | CustomerAddedEvent
  | TimeEvent
  | ApprovalRefusedEvent
  | TicketReprintedEvent
  | ReceiptRateKeptEvent;

export type RelayEventType = RelayEvent['type'];

/** An order the Relay takes over from the cloud, with its kitchen tickets and its payments and refunds. */
export interface TakeoverOrder {
  order: OrderState;
  tickets: KitchenTicketState[];
  payments: { record: PaymentRecord; lines: RefundLineRecord[] }[];
}

/**
 * What a newly paired Relay takes over from the cloud (its first HQ data answer): the orders still open at the
 * location, paid ones whose food is not finished, and the drawer still open there (the cloud's, or a replaced Relay's
 * as of its last sync) with its cash movements and the orders whose money belongs to it, so they are finished, counted
 * and closed on the Relay.
 */
export interface RelayTakeover {
  shift: { state: ShiftState; movements: CashMovementRecord[] } | null;
  orders: TakeoverOrder[];
  /** People still clocked in at the location, so they clock out on the Relay (phase 6 slice 3). */
  timeEntries?: TimeEntryState[];
  /** The printers of the Relay this one replaces, as it last reported them (`@tably/domain` `RelayPrinter`). */
  printers?: RelayPrinter[];
  /** The second currency's rate of the bills above that were printed before. */
  receiptRates?: KeptRate[];
  /** What was moved and handed over on the bills above, and the PINs that opened them. */
  moves?: OrderMove[];
  /** What was said about their payments. */
  paymentChecks?: PaymentCheckRecord[];
  /** Those of them that guests ordered online: whose they are, and until when the Relay may know it. */
  onlineOrders?: OnlineOrder[];
  /** What waits in HQ about them and the drawer. */
  waiting?: RelayWaiting[];
}

/** How Tably has the records a Relay asked about (`@tably/domain` `relayComparedSchema`, typed). */
export interface RelayCompared extends Pick<
  RelayTakeover,
  'orders' | 'receiptRates' | 'moves' | 'paymentChecks' | 'onlineOrders'
> {
  waiting: RelayWaiting[];
  shifts: { state: ShiftState; movements: CashMovementRecord[] }[];
  timeEntries: TimeEntryState[];
}

/** The aggregate an event belongs to (its order, ticket, item, device or membership). */
export function aggregateOf(event: RelayEvent): string {
  switch (event.type) {
    case 'ticket.bumped':
    case 'ticket.recalled':
    case 'ticket.items_changed':
      return event.ticket.id;
    case 'item.availability_set':
      return event.itemId;
    case 'device.paired':
      return event.device.id;
    case 'pin.locked':
      return event.membershipId;
    case 'shift.opened':
    case 'shift.counted':
    case 'shift.closed':
    case 'cash.moved':
      return event.shift.id;
    case 'time.clocked_in':
    case 'time.break_started':
    case 'time.break_ended':
    case 'time.clocked_out':
      return event.entry.id;
    case 'customer.added':
      return event.customer.id;
    // Its own: never held behind the order it is about.
    case 'approval.refused':
      return event.alert.id;
    case 'ticket.reprinted':
      return event.reprint.id;
    case 'receipt.rate_kept':
      return event.kept.id;
    default:
      return event.orderId;
  }
}
