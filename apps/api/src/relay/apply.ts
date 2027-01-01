import { schema } from '@tably/db/pg';
import {
  addDays,
  AUDIT_OLD_PIN,
  AUDIT_REMOVED_STAFF,
  CHANGED_ELSEWHERE,
  compedQuantity,
  formatMinor,
  tradingDay,
  uuidSchema,
  type LineKitchen,
  type RelayEventEnvelope,
} from '@tably/domain';
import { bumpedAtOf, fillBumped, latestKitchenTime } from '@tably/pos-core';
import { and, eq, inArray, isNotNull, isNull, ne, notInArray, or, sql } from 'drizzle-orm';
import { setAvailability } from '../availability';
import { closedByRelay } from '../cash/hq-close';
import { keptId } from '../customers/accounts';
import { addTillCustomer, postDrawerCredit } from '../customers/till';
import type { Tx } from '../db';
import { kitchenLine, linesOfTickets } from '../kitchen/states';
import { keepRate } from '../receipts/second-currency';
import type { LedgerService } from '../ledger/ledger-service';
import { postDrawerExpense } from '../drawer-expense';
import { postCashMovement, postDrawerClose, postRefund } from '../ledger/postings';
import { settleBill } from '../ledger/settle';
import { wasteOrderSafely } from '../stock/waste';
import { scrubPosOrders, withoutOldGuest } from '../online/retention';
import { linkRelayBill } from '../online/table-requests';
import { loadOrders } from '../routes/orders';
import {
  relayEventSchema,
  type OrderEventPayload,
  type OrderMoveEventPayload,
  type OrderStatePayload,
  type PaymentRecordPayload,
  type RelayEventPayload,
  type ShiftStatePayload,
  type TicketStatePayload,
  type TimeEntryStatePayload,
} from './event-schemas';

const {
  diningTables,
  orders,
  orderLines,
  orderMoves,
  orderCounters,
  kitchenTickets,
  menuItems,
  devices,
  memberships,
  payments,
  paymentChecks,
  refundLines,
  shifts,
  cashMovements,
  approvalAlerts,
  kitchenReprints,
  auditLog,
  timeEntries,
  timeBreaks,
  locations,
  businesses,
  onlineOrders,
  customers,
  guestAccounts,
} = schema;

/** The Relay a batch came from: every event must be about its own location. */
export interface RelayScope {
  deviceId: string;
  orgId: string;
  businessId: string;
  locationId: string;
}

/** What applying needs besides the Relay: the location's clock (for trading days), currency and the ledger. */
export interface ApplyContext extends RelayScope {
  timezone: string;
  dayRolloverHour: number;
  currency: string;
  ledger: LedgerService;
  /** Cloud clock minus the Relay's (ms), measured on the batch being applied. */
  clockOffsetMs?: number;
  /** It was replaced or revoked: another Relay, or Tably itself, may have gone on since. */
  replaced: boolean;
}

/** The apply context of a Relay's event at a location (for replays from HQ). */
export async function applyContextFor(
  tx: Tx,
  relay: { deviceId: string; locationId: string },
  ledger: LedgerService,
): Promise<ApplyContext> {
  const [place] = await tx
    .select({
      orgId: locations.orgId,
      businessId: locations.businessId,
      timezone: locations.timezone,
      dayRolloverHour: locations.dayRolloverHour,
      currency: businesses.currency,
    })
    .from(locations)
    .innerJoin(businesses, eq(businesses.id, locations.businessId))
    .where(eq(locations.id, relay.locationId));
  if (!place) throw new ApplyError('UNKNOWN_LOCATION', 'Location not found');
  const [device] = await tx
    .select({ revokedAt: devices.revokedAt })
    .from(devices)
    .where(eq(devices.id, relay.deviceId));
  return {
    ...place,
    deviceId: relay.deviceId,
    locationId: relay.locationId,
    ledger,
    replaced: !!device?.revokedAt,
  };
}

/** Why an event cannot be applied (it is set aside; see quarantine). */
export class ApplyError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const at = (iso: string | null) => (iso ? new Date(iso) : null);

/** Parse an event's payload; the envelope's type must match it. */
export function parseEvent(envelope: RelayEventEnvelope): RelayEventPayload {
  const parsed = relayEventSchema.safeParse(envelope.payload);
  if (!parsed.success)
    throw new ApplyError(
      'INVALID_EVENT',
      `The event does not match its type: ${parsed.error.issues
        .slice(0, 3)
        .map((i) => `${i.path.join('.') || '(root)'} ${i.message}`)
        .join('; ')}`,
    );
  if (parsed.data.type !== envelope.type)
    throw new ApplyError(
      'INVALID_EVENT',
      `The envelope says ${envelope.type}, the event says ${parsed.data.type}`,
    );
  return parsed.data;
}

function sameLocation(relay: RelayScope, state: { locationId: string }) {
  if (state.locationId !== relay.locationId)
    throw new ApplyError(
      'WRONG_LOCATION',
      'The event is about another location than this Relay serves',
    );
}

/** The customer an order names (the kept one, when that copy was merged in HQ since), or nobody when their details were deleted in HQ since. */
async function keptCustomer(tx: Tx, relay: RelayScope, id: string): Promise<string | null> {
  const kept = await keptId(tx, id);
  const [c] = await tx
    .select({ erasedAt: customers.erasedAt, businessId: customers.businessId })
    .from(customers)
    .where(eq(customers.id, kept));
  if (c?.businessId !== relay.businessId)
    throw new ApplyError('UNKNOWN_CUSTOMER', 'The customer of the order is not in the cloud');
  return c.erasedAt ? null : kept;
}

type HadOrder = Pick<
  typeof orders.$inferSelect,
  'version' | 'relayDeviceId' | 'relayVersion' | 'locationId'
>;

async function hadOrder(tx: Tx, id: string): Promise<HadOrder | undefined> {
  const [had] = await tx
    .select({
      version: orders.version,
      relayDeviceId: orders.relayDeviceId,
      relayVersion: orders.relayVersion,
      locationId: orders.locationId,
    })
    .from(orders)
    .where(eq(orders.id, id))
    .for('update');
  return had;
}

/**
 * Whether what a Relay says builds on the newest bill. Each change raises the version by one, so the same version twice is a
 * change the Relay did not know of: on the Relay that took its place, on the one before it, or in HQ. Two events of one
 * change have the same version: its own.
 */
function buildsOnNewest(ctx: ApplyContext, had: HadOrder, version: number): boolean {
  if (version !== had.version) return version > had.version;
  // Kept from before the writer was noted: only a Relay that still runs the location may say it again.
  if (!had.relayDeviceId) return !ctx.replaced;
  return had.relayDeviceId === ctx.deviceId && had.relayVersion === had.version;
}

/** A replaced Relay numbered a bill like the one that took its place did: a number of its own, far from the day's. */
async function freeNumber(tx: Tx, s: OrderStatePayload): Promise<number> {
  const used = new Set(
    (
      await tx
        .select({ n: orders.orderNumber })
        .from(orders)
        .where(and(eq(orders.locationId, s.locationId), eq(orders.tradingDay, s.tradingDay)))
    ).map((o) => o.n),
  );
  let n = s.orderNumber;
  while (used.has(n)) n += 1_000;
  return n;
}

/** The order's own row, as the event says it now is. */
async function applyOrderRow(tx: Tx, relay: ApplyContext, sent: OrderStatePayload) {
  const s = withoutOldGuest(sent);
  sameLocation(relay, s);
  if (s.orgId !== relay.orgId || s.businessId !== relay.businessId)
    throw new ApplyError('WRONG_LOCATION', 'The order belongs to another business');
  if (!s.openedByMembershipId)
    throw new ApplyError('MISSING_STAFF', 'The order has no staff member who opened it');
  const had = await hadOrder(tx, s.id);
  if (had?.locationId === relay.locationId && !buildsOnNewest(relay, had, s.version))
    throw new ApplyError(
      CHANGED_ELSEWHERE,
      'The bill was changed or paid somewhere else since this Relay last heard of it. Nothing of this change is booked',
    );
  if (s.status === 'open' && s.tableId) {
    const [there] = await tx
      .select({ number: orders.orderNumber })
      .from(orders)
      .where(and(eq(orders.tableId, s.tableId), eq(orders.status, 'open'), ne(orders.id, s.id)));
    if (there)
      throw new ApplyError(
        'TABLE_OCCUPIED',
        `Order ${there.number} is open at that table now. Once it is closed, this can be tried again`,
      );
  }
  const row = {
    relayDeviceId: relay.deviceId,
    relayVersion: s.version,
    type: s.type,
    status: s.status,
    tableId: s.tableId,
    covers: s.covers,
    note: s.note,
    version: s.version,
    billRequestedAt: at(s.billRequestedAt ?? null),
    closedAt: at(s.closedAt),
    // Left out by a Relay from before discounts: what the cloud has stays (here and on the lines).
    discount: s.discount,
    customerId: s.customerId ? await keptCustomer(tx, relay, s.customerId) : s.customerId,
    // Left out by a Relay older than 0.1.11: what the cloud has stays.
    serverMembershipId: s.serverMembershipId,
    serverName: s.serverName,
    splitAt: s.splitAt === undefined ? undefined : at(s.splitAt),
    mergedInto: s.mergedInto,
    receiptPrintedAt: s.receiptPrintedAt === undefined ? undefined : at(s.receiptPrintedAt),
    receiptPrintId: s.receiptPrintId,
    delivery: s.delivery,
  };
  let tableArea = s.tableArea ?? null;
  if (s.tableArea === undefined && s.tableId) {
    const [table] = await tx
      .select({ area: diningTables.area })
      .from(diningTables)
      .where(eq(diningTables.id, s.tableId));
    tableArea = table?.area ?? null;
  }
  const [saved] = await tx
    .insert(orders)
    .values({
      id: s.id,
      orgId: relay.orgId,
      businessId: relay.businessId,
      locationId: relay.locationId,
      orderNumber: relay.replaced && !had ? await freeNumber(tx, s) : s.orderNumber,
      tradingDay: s.tradingDay,
      currency: s.currency,
      openedByMembershipId: s.openedByMembershipId,
      openedByName: s.openedByName ?? 'Staff',
      openedAt: new Date(s.openedAt),
      tableArea,
      ...row,
    })
    .onConflictDoUpdate({
      target: orders.id,
      // The area goes with the guests when they move to another table.
      set: { ...row, tableArea: s.tableArea },
      // Never take over an order of another location (ids come from the Relay).
      setWhere: eq(orders.locationId, relay.locationId),
    })
    .returning({ id: orders.id });
  if (!saved) throw new ApplyError('WRONG_LOCATION', 'That order id belongs to another location');

  // The Relay numbers the location's orders; keep the cloud counter at least as far.
  await tx
    .insert(orderCounters)
    .values({
      orgId: relay.orgId,
      locationId: relay.locationId,
      tradingDay: s.tradingDay,
      lastNumber: s.orderNumber,
    })
    .onConflictDoUpdate({
      target: [orderCounters.locationId, orderCounters.tradingDay],
      set: { lastNumber: sql`greatest(${orderCounters.lastNumber}, excluded.last_number)` },
    });
}

/**
 * Write the order as the event says it now is (events carry the resulting state, so applying one is an
 * overwrite). Lines no longer in the state were pending lines removed on the Relay: they go here too.
 */
async function applyOrderState(
  tx: Tx,
  relay: ApplyContext,
  sent: OrderStatePayload,
  /** When it happened there. */
  occurredAt: string,
  tickets: TicketStatePayload[] = [],
) {
  const s = withoutOldGuest(sent);
  await applyOrderRow(tx, relay, s);
  // Tickets before lines: sent lines point at their ticket.
  for (const t of tickets) await applyTicket(tx, relay, t, occurredAt);
  const cookedSince = relay.replaced
    ? await newerKitchen(
        tx,
        s.lines.map((l) => l.id),
        occurredAt,
      )
    : new Set<string>();

  for (const l of s.lines) {
    const line = {
      menuItemId: l.menuItemId,
      name: l.name,
      quantity: l.quantity,
      unitPriceMinor: l.unitPriceMinor,
      taxRatePpm: l.taxRatePpm,
      revenueAccountId: l.revenueAccountId,
      seat: l.seat,
      course: l.course,
      note: l.note,
      modifiers: l.modifiers,
      status: l.status,
      stationId: l.stationId,
      ticketId: l.ticketId,
      sentAt: at(l.sentAt),
      voidReason: l.voidReason,
      voidedAt: at(l.voidedAt),
      voidedByName: l.voidedByName,
      voidApprovedByName: l.voidApprovedByName,
      voidAskedByName: l.voidAskedByName,
      kitchen: cookedSince.has(l.id) ? undefined : l.kitchen,
      // Left out by an older Relay: what the cloud has stays.
      comps: l.comps,
      alcohol: l.alcohol,
      discount: l.discount,
      carried: l.carried,
    };
    if (compedQuantity(l) > l.quantity)
      throw new ApplyError('INVALID_EVENT', 'More of a line was given free than was ordered');
    const [kept] = await tx
      .insert(orderLines)
      .values({
        id: l.id,
        orgId: relay.orgId,
        orderId: s.id,
        createdAt: new Date(l.createdAt),
        ...line,
      })
      .onConflictDoUpdate({
        target: orderLines.id,
        set: line,
        setWhere: eq(orderLines.orderId, s.id),
      })
      .returning({ id: orderLines.id });
    if (!kept) throw new ApplyError('WRONG_ORDER', 'A line id belongs to another order');
  }

  const ids = s.lines.map((l) => l.id);
  const gone = await tx
    .select({ id: orderLines.id, status: orderLines.status })
    .from(orderLines)
    .where(
      and(eq(orderLines.orderId, s.id), ids.length ? notInArray(orderLines.id, ids) : undefined),
    );
  if (gone.some((l) => l.status !== 'pending'))
    throw new ApplyError('LINE_DROPPED', 'A line sent to the kitchen is missing from the order');
  if (gone.length)
    await tx.delete(orderLines).where(
      inArray(
        orderLines.id,
        gone.map((l) => l.id),
      ),
    );
  // An online order the Relay claimed for this order (slice 7): link it now that the order is in the cloud.
  await tx
    .update(onlineOrders)
    .set({ orderId: s.id })
    .where(
      and(
        eq(onlineOrders.relayOrderId, s.id),
        eq(onlineOrders.locationId, relay.locationId),
        isNull(onlineOrders.orderId),
      ),
    );
  // Its guest's details are already gone (retention, 90 days): the Relay's copy may still carry them in the note.
  const [anonymised] = await tx
    .select({ id: onlineOrders.id })
    .from(onlineOrders)
    .where(
      and(
        or(eq(onlineOrders.orderId, s.id), eq(onlineOrders.relayOrderId, s.id)),
        isNotNull(onlineOrders.anonymisedAt),
      ),
    )
    .limit(1);
  if (anonymised) await scrubPosOrders(tx, [s.id]);
}

/** Lines the kitchen or a waiter did something with after this: what a replaced Relay says of them late is older. */
async function newerKitchen(tx: Tx, ids: string[], occurredAt: string): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await tx
    .select({ id: orderLines.id, kitchen: orderLines.kitchen })
    .from(orderLines)
    .where(inArray(orderLines.id, ids));
  return new Set(
    rows
      .filter((l) => latestKitchenTime(l.kitchen as LineKitchen | null) > Date.parse(occurredAt))
      .map((l) => l.id),
  );
}

async function applyTicket(
  tx: Tx,
  relay: ApplyContext,
  t: TicketStatePayload,
  occurredAt: string,
  /** It may be another bill's now. */
  moved = false,
) {
  sameLocation(relay, t);
  const state = { status: t.status, doneAt: at(t.doneAt), bumpedAt: at(bumpedAtOf(t)) };
  if (relay.replaced && !moved && (await touchedSince(tx, t.id, occurredAt))) return;
  const [saved] = await tx
    .insert(kitchenTickets)
    .values({
      id: t.id,
      orgId: relay.orgId,
      locationId: relay.locationId,
      orderId: t.orderId,
      stationId: t.stationId,
      sentAt: new Date(t.sentAt),
      splitFromId: t.splitFromId,
      ...state,
    })
    .onConflictDoUpdate({
      target: kitchenTickets.id,
      set: moved ? { ...state, orderId: t.orderId, splitFromId: t.splitFromId } : state,
      setWhere: eq(kitchenTickets.locationId, relay.locationId),
    })
    .returning({ id: kitchenTickets.id });
  if (!saved) throw new ApplyError('WRONG_LOCATION', 'That ticket id belongs to another location');
}

/** Whether the ticket, or an item on it, was finished, bumped or tapped after this. */
async function touchedSince(tx: Tx, ticketId: string, occurredAt: string): Promise<boolean> {
  const [t] = await tx
    .select({ doneAt: kitchenTickets.doneAt, bumpedAt: kitchenTickets.bumpedAt })
    .from(kitchenTickets)
    .where(eq(kitchenTickets.id, ticketId));
  if (!t) return false;
  const since = Date.parse(occurredAt);
  if ((t.doneAt?.getTime() ?? 0) > since || (t.bumpedAt?.getTime() ?? 0) > since) return true;
  const on = await tx
    .select({ id: orderLines.id })
    .from(orderLines)
    .where(eq(orderLines.ticketId, ticketId));
  return (
    (
      await newerKitchen(
        tx,
        on.map((l) => l.id),
        occurredAt,
      )
    ).size > 0
  );
}

/** The kitchen tapped, bumped or recalled, or a waiter served: the ticket, and its items. Never the bill. */
async function applyTicketItems(
  tx: Tx,
  relay: ApplyContext,
  { ticket, lines, occurredAt }: Extract<RelayEventPayload, { ticket: unknown }>,
) {
  // Sent late by a Relay that was replaced: what was done with the ticket since is how it stands.
  if (relay.replaced && (await touchedSince(tx, ticket.id, occurredAt))) return;
  await applyTicket(tx, relay, ticket, occurredAt);
  const changes = lines
    ? new Map(lines.map((l) => [l.id, l.kitchen]))
    : // An older Relay says only that the whole ticket was bumped, or brought back.
      fillBumped((await linesOfTickets(tx, [ticket.id])).map(kitchenLine), {
        status: ticket.status,
        doneAt: ticket.doneAt,
      });
  for (const [id, kitchen] of changes)
    await tx
      .update(orderLines)
      .set({ kitchen })
      .where(and(eq(orderLines.id, id), eq(orderLines.ticketId, ticket.id)));
}

/**
 * A table moved, bills joined, items moved, a bill handed over or opened with a PIN. Both bills come in one event and are
 * written in this one step: the other bill first (it may be new), then its tickets and lines leave the first.
 */
async function applyMove(tx: Tx, ctx: ApplyContext, e: OrderMoveEventPayload) {
  if (e.orderId !== e.order.id || e.move.orderId !== e.order.id)
    throw new ApplyError('INVALID_EVENT', 'The event names another order than it carries');
  if ((e.move.toOrderId ?? undefined) !== e.other?.id)
    throw new ApplyError('INVALID_EVENT', 'The event does not carry the bill the items went to');
  if (e.other) {
    await applyOrderRow(tx, ctx, e.other);
    for (const t of e.tickets ?? []) await applyTicket(tx, ctx, t, e.occurredAt, true);
    if (e.other.lines.length)
      await tx
        .update(orderLines)
        .set({ orderId: e.other.id })
        .where(
          and(
            eq(orderLines.orderId, e.order.id),
            inArray(
              orderLines.id,
              e.other.lines.map((l) => l.id),
            ),
          ),
        );
    await applyOrderState(tx, ctx, e.other, e.occurredAt);
  }
  // A bill opened for somebody with a PIN has not changed: only who opened it is new.
  const had = e.type === 'order.unlocked' ? await hadOrder(tx, e.order.id) : undefined;
  if (!had || buildsOnNewest(ctx, had, e.order.version))
    await applyOrderState(tx, ctx, e.order, e.occurredAt);
  await tx
    .insert(orderMoves)
    .values({
      ...e.move,
      orgId: ctx.orgId,
      locationId: ctx.locationId,
      // The tablet it was done on.
      deviceId: uuidSchema.safeParse(e.by.deviceId).success ? e.by.deviceId : ctx.deviceId,
      happenedAt: new Date(e.move.happenedAt),
    })
    .onConflictDoNothing({ target: orderMoves.id });
}

/**
 * The trading day an event belongs to: when it happened on the Relay, in the location's time zone, not when it
 * reached the cloud. A Saturday outage synced on Monday still posts to Saturday (plan §7).
 */
export const dayOf = (ctx: ApplyContext, occurredAt: string) =>
  tradingDay(new Date(occurredAt), ctx.timezone, ctx.dayRolloverHour);

async function loadOrder(tx: Tx, id: string) {
  const [row] = await tx.select().from(orders).where(eq(orders.id, id));
  if (!row) throw new ApplyError('UNKNOWN_ORDER', 'The order is not in the cloud');
  return { row, order: (await loadOrders(tx, [row]))[0]! };
}

/** The guest credit account an event names, locked: of the kept customer, when that copy was merged in HQ since. */
async function accountIn(tx: Tx, ctx: ApplyContext, customerId: string | null) {
  const [account] = customerId
    ? await tx
        .select()
        .from(guestAccounts)
        .where(
          and(
            eq(guestAccounts.customerId, await keptId(tx, customerId)),
            eq(guestAccounts.businessId, ctx.businessId),
          ),
        )
        .for('update')
    : [];
  if (!account)
    throw new ApplyError('UNKNOWN_CUSTOMER', 'The guest credit account is not in the cloud');
  return account;
}

async function insertPayment(tx: Tx, ctx: ApplyContext, orderId: string, p: PaymentRecordPayload) {
  if (p.shiftId) {
    const [shift] = await tx
      .select({ locationId: shifts.locationId })
      .from(shifts)
      .where(eq(shifts.id, p.shiftId));
    if (shift?.locationId !== ctx.locationId)
      throw new ApplyError('UNKNOWN_SHIFT', 'The drawer shift of the payment is not in the cloud');
  } else if (p.method === 'cash')
    throw new ApplyError('NO_OPEN_SHIFT', 'A cash payment must belong to a drawer shift');
  // The bill closed at the venue whatever the account stood at: it counts, and HQ shows an account over its limit.
  let dueOn: string | null = null;
  let customerId: string | null = null;
  if (p.method === 'account') {
    const account = await accountIn(tx, ctx, p.customerId ?? null);
    customerId = account.customerId;
    if (p.kind === 'payment') dueOn = addDays(dayOf(ctx, p.createdAt), account.dueDays);
  }
  await tx.insert(payments).values({
    id: p.id,
    orgId: ctx.orgId,
    businessId: ctx.businessId,
    locationId: ctx.locationId,
    orderId,
    shiftId: p.shiftId,
    kind: p.kind,
    method: p.method,
    amountMinor: p.amountMinor,
    tipMinor: p.tipMinor,
    tenderedMinor: p.tenderedMinor,
    changeMinor: p.changeMinor,
    reference: p.reference,
    label: p.label,
    takenByMembershipId: p.takenByMembershipId,
    takenByName: p.takenByName,
    reason: p.reason,
    approvedByName: p.approvedByName,
    toCheck: p.kind === 'payment' && (p.toCheck ?? false),
    customerId,
    dueOn,
    createdAt: new Date(p.createdAt),
  });
}

/** Write the shift as the event says it now is. A closed shift is never changed again. */
async function applyShiftState(tx: Tx, ctx: ApplyContext, s: ShiftStatePayload) {
  sameLocation(ctx, s);
  const state = {
    status: s.status,
    countedAt: at(s.countedAt),
    countedByName: s.countedByName,
    expectedMinor: s.expectedMinor,
    countedMinor: s.countedMinor,
    differenceMinor: s.differenceMinor,
    countDetail: s.countDetail,
    closedByName: s.closedByName,
    closeApprovedByName: s.closeApprovedByName,
    closedAt: at(s.closedAt),
  };
  const [saved] = await tx
    .insert(shifts)
    .values({
      id: s.id,
      orgId: ctx.orgId,
      businessId: ctx.businessId,
      locationId: ctx.locationId,
      drawerName: s.drawerName,
      openingFloatMinor: s.openingFloatMinor,
      openedByMembershipId: s.openedByMembershipId,
      openedByName: s.openedByName,
      openedAt: new Date(s.openedAt),
      ...state,
    })
    .onConflictDoUpdate({
      target: shifts.id,
      set: state,
      setWhere: and(eq(shifts.locationId, ctx.locationId), eq(shifts.status, 'open')),
    })
    .returning();
  if (!saved)
    throw new ApplyError('SHIFT_CLOSED', 'The shift is closed (or belongs to another location)');
  return saved;
}

/**
 * The event that closes a bill (the payment that pays it, or giving the rest of it free) posts its sale, once (the
 * entry's source is the order). Stock deducts with the recipes in force when it happened (the tablet's time), never the
 * sync time.
 */
async function settlePaid(
  tx: Tx,
  ctx: ApplyContext,
  e: { occurredAt: string; order: OrderStatePayload },
) {
  const { row, order } = await loadOrder(tx, e.order.id);
  if (order.balanceMinor !== 0)
    throw new ApplyError(
      'UNBALANCED',
      `The order is marked paid, but ${formatMinor(order.balanceMinor)} is still owed`,
    );
  await settleBill(tx, ctx.ledger, row, order, new Date(e.occurredAt), dayOf(ctx, e.occurredAt));
}

async function applyMoney(
  tx: Tx,
  ctx: ApplyContext,
  e: Extract<RelayEventPayload, { type: 'payment.captured' | 'refund.issued' }>,
) {
  if (e.orderId !== e.order.id)
    throw new ApplyError('INVALID_EVENT', 'The event names another order than it carries');
  await applyOrderState(tx, ctx, e.order, e.occurredAt);
  const day = dayOf(ctx, e.occurredAt);
  if (e.type === 'payment.captured') {
    await insertPayment(tx, ctx, e.order.id, e.payment);
    if (e.order.status !== 'paid') return;
    return settlePaid(tx, ctx, e);
  }
  const lineIds = new Set(e.order.lines.map((l) => l.id));
  if (e.lines.some((l) => !lineIds.has(l.orderLineId)))
    throw new ApplyError('INVALID_EVENT', 'The refund gives back a line of another order');
  await insertPayment(tx, ctx, e.order.id, e.refund);
  // None when only the tip went back this way.
  if (e.lines.length > 0)
    await tx.insert(refundLines).values(
      e.lines.map((l) => ({
        orgId: ctx.orgId,
        paymentId: e.refund.id,
        orderLineId: l.orderLineId,
        quantity: l.quantity,
        netMinor: l.netMinor,
        taxMinor: l.taxMinor,
        discountMinor: l.discountMinor,
        createdAt: new Date(e.refund.createdAt),
      })),
    );
  const { row, order } = await loadOrder(tx, e.order.id);
  if (order.refundedMinor > order.paidMinor || order.refundedTipsMinor > order.tipsMinor)
    throw new ApplyError('OVER_REFUND', 'The refunds would give back more than was paid');
  if (e.lines.reduce((n, l) => n + l.netMinor + l.taxMinor, 0) !== e.refund.amountMinor)
    throw new ApplyError('INVALID_EVENT', 'The refund lines do not add up to the refund');
  await postRefund(tx, ctx.ledger, {
    row,
    refundId: e.refund.id,
    method: e.refund.method,
    customerId: e.refund.customerId ?? null,
    amountMinor: e.refund.amountMinor,
    tipMinor: e.refund.tipMinor,
    parts: e.lines.map((l) => ({
      lineId: l.orderLineId,
      netMinor: l.netMinor,
      taxMinor: l.taxMinor,
      discountMinor: l.discountMinor,
    })),
    entryDate: day,
  });
}

async function applyDrawer(
  tx: Tx,
  ctx: ApplyContext,
  e: Extract<
    RelayEventPayload,
    { type: 'shift.opened' | 'shift.counted' | 'shift.closed' | 'cash.moved' }
  >,
) {
  const day = dayOf(ctx, e.occurredAt);
  if (e.type === 'shift.opened' && e.shift.status !== 'open')
    throw new ApplyError('INVALID_EVENT', 'An opened shift must be open');
  if (
    e.type === 'shift.closed' &&
    (e.shift.status !== 'closed' || e.shift.differenceMinor === null)
  )
    throw new ApplyError('INVALID_EVENT', 'A closed shift must be closed, with its count');
  const shift = await applyShiftState(tx, ctx, e.shift);
  if (e.type === 'cash.moved') {
    const m = e.movement;
    await tx.insert(cashMovements).values({
      id: m.id,
      orgId: ctx.orgId,
      shiftId: shift.id,
      kind: m.kind,
      amountMinor: m.amountMinor,
      reason: m.reason,
      createdByName: m.createdByName,
      approvedByName: m.approvedByName,
      createdAt: new Date(m.createdAt),
    });
    if (e.expense && m.kind === 'out')
      await postDrawerExpense(tx, ctx.ledger, {
        shift,
        currency: ctx.currency,
        movementId: m.id,
        amountMinor: m.amountMinor,
        ...e.expense,
        byName: m.createdByName,
        entryDate: day,
      });
    else if (e.credit && m.kind === 'in') {
      const { customerId } = await accountIn(tx, ctx, e.credit.customerId);
      await postDrawerCredit(tx, ctx.ledger, {
        shift,
        currency: ctx.currency,
        movementId: m.id,
        customerId,
        amountMinor: m.amountMinor,
        byName: m.createdByName,
        entryDate: day,
      });
    } else
      await postCashMovement(tx, ctx.ledger, {
        shift,
        currency: ctx.currency,
        movementId: m.id,
        kind: m.kind,
        amountMinor: m.amountMinor,
        reason: m.reason,
        entryDate: day,
      });
  } else if (e.type === 'shift.closed') {
    await postDrawerClose(tx, ctx.ledger, {
      shift,
      currency: ctx.currency,
      countedMinor: e.shift.countedMinor ?? 0,
      differenceMinor: e.shift.differenceMinor ?? 0,
      entryDate: day,
    });
    // Asked for in HQ: only now is that done.
    if (e.hqCloseId) await closedByRelay(tx, shift.id, e.hqCloseId);
  }
}

/**
 * Plan §8.4: someone removed in HQ, or whose PIN HQ changed, can keep using a Relay's tablets until it next hears
 * from the cloud. Their change still counts (the sale happened); the audit log records it for HQ. Both the person
 * who made the change and the manager who approved it are checked.
 */
async function flagStaff(
  tx: Tx,
  relay: ApplyContext,
  envelope: RelayEventEnvelope,
  e: {
    by: Omit<Person, 'membershipId'> & { membershipId: string | null; deviceId: string };
    approvedBy?: Person | null;
  },
): Promise<void> {
  const people: { p: Person; role: 'made' | 'approved' }[] = [];
  if (e.by.membershipId)
    people.push({ p: { ...e.by, membershipId: e.by.membershipId }, role: 'made' });
  if (e.approvedBy) people.push({ p: e.approvedBy, role: 'approved' });
  const at = new Date(envelope.occurredAt);
  for (const { p, role } of people) {
    const [m] = await tx
      .select({
        isActive: memberships.isActive,
        deactivatedAt: memberships.deactivatedAt,
        pinChangedAt: memberships.pinChangedAt,
      })
      .from(memberships)
      .where(eq(memberships.id, p.membershipId));
    const who = p.name ?? 'Someone';
    const did = role === 'made' ? 'made a change' : 'approved a change';
    const flags: { kind: string; summary: string; extra: Record<string, unknown> }[] = [];
    // Deactivated before this happened (an old deactivation without a time counts too).
    if (!m || (!m.isActive && (!m.deactivatedAt || m.deactivatedAt <= at)))
      flags.push({
        kind: AUDIT_REMOVED_STAFF,
        summary: `${who} was removed in HQ but still ${did} on a Relay tablet`,
        extra: { removedAt: m?.deactivatedAt?.toISOString() ?? null },
      });
    // A new PIN set in HQ before this, after the copy the Relay checked their PIN against: the old one worked.
    else if (
      m.pinChangedAt &&
      m.pinChangedAt <= at &&
      p.hqAt &&
      m.pinChangedAt.getTime() > Date.parse(p.hqAt)
    )
      flags.push({
        kind: AUDIT_OLD_PIN,
        summary: `${who} ${did} on a Relay tablet with the PIN HQ had replaced`,
        extra: { pinChangedAt: m.pinChangedAt.toISOString(), relayCopyAt: p.hqAt },
      });
    for (const f of flags)
      await tx
        .insert(auditLog)
        .values({
          orgId: relay.orgId,
          locationId: relay.locationId,
          kind: f.kind,
          membershipId: m ? p.membershipId : null,
          actorName: p.name,
          summary: f.summary,
          details: {
            type: envelope.type,
            aggregateId: envelope.aggregateId,
            role,
            tabletId: e.by.deviceId,
            ...f.extra,
          },
          deviceId: relay.deviceId,
          seq: envelope.seq,
          occurredAt: at,
        })
        .onConflictDoNothing();
  }
}

/**
 * Write a time entry as the event says it now is (phase 6 slice 3): the entry and its breaks are inserted the
 * first time, a break or the entry gets its end once. An end already recorded is never changed (the tables only
 * allow it once), so a replayed event changes nothing. The entry's trading day is the location's day when the
 * person clocked in, whenever it synced.
 */
async function applyTimeEntry(
  tx: Tx,
  ctx: ApplyContext,
  s: TimeEntryStatePayload,
  deviceId: string,
) {
  sameLocation(ctx, s);
  const [row] = await tx.select().from(timeEntries).where(eq(timeEntries.id, s.id));
  if (row && (row.membershipId !== s.membershipId || row.locationId !== s.locationId))
    throw new ApplyError('INVALID_EVENT', 'The time entry belongs to someone else');
  if (!row) {
    // One open entry per person: clocked in somewhere else (in the cloud, or at another Relay's location).
    const [other] = await tx
      .select({ id: timeEntries.id })
      .from(timeEntries)
      .where(
        and(
          eq(timeEntries.membershipId, s.membershipId),
          isNull(timeEntries.clockedOutAt),
          ne(timeEntries.id, s.id),
        ),
      );
    if (other)
      throw new ApplyError(
        'ALREADY_CLOCKED_IN',
        'This person is still clocked in elsewhere: clock that entry out in HQ, then replay',
      );
    await tx.insert(timeEntries).values({
      id: s.id,
      orgId: ctx.orgId,
      businessId: ctx.businessId,
      locationId: ctx.locationId,
      membershipId: s.membershipId,
      jobRoleId: s.jobRoleId,
      tradingDay: dayOf(ctx, s.clockedInAt),
      clockedInAt: new Date(s.clockedInAt),
      clockedOutAt: null,
      source: 'relay',
      // The tablet it was done on (an id the cloud knows as a device once paired).
      deviceId: uuidSchema.safeParse(deviceId).success ? deviceId : null,
    });
  }
  const known = await tx.select().from(timeBreaks).where(eq(timeBreaks.entryId, s.id));
  for (const b of s.breaks) {
    const have = known.find((k) => k.id === b.id);
    if (!have)
      await tx.insert(timeBreaks).values({
        id: b.id,
        orgId: ctx.orgId,
        entryId: s.id,
        startedAt: new Date(b.startedAt),
        endedAt: at(b.endedAt),
        paid: b.paid,
      });
    else if (b.endedAt && !have.endedAt)
      await tx
        .update(timeBreaks)
        .set({ endedAt: new Date(b.endedAt) })
        .where(eq(timeBreaks.id, b.id));
  }
  if (s.clockedOutAt && !row?.clockedOutAt)
    await tx
      .update(timeEntries)
      .set({ clockedOutAt: new Date(s.clockedOutAt) })
      .where(and(eq(timeEntries.id, s.id), isNull(timeEntries.clockedOutAt)));
}

interface Person {
  membershipId: string;
  name: string | null;
  deviceId?: string;
  hqAt?: string | null;
}

/** Apply one event inside the batch transaction. Throws ApplyError (or a database error) when it cannot. */
/**
 * An accepted online order nobody collected, closed on the Relay (slice 7): the online order becomes `not_collected`
 * and the food made for it (the lines sent to the kitchen) is logged as waste by the waste rules, as on a cloud
 * location. Stock never stops the event: a failure is a stock issue for HQ. Applied once (the stream's seq), and the
 * status moves once.
 */
async function closeNotCollected(tx: Tx, ctx: ApplyContext, e: OrderEventPayload) {
  const nc = e.notCollected!;
  const [online] = await tx
    .select()
    .from(onlineOrders)
    .where(
      and(
        eq(onlineOrders.id, nc.onlineOrderId),
        eq(onlineOrders.locationId, ctx.locationId),
        eq(onlineOrders.relayOrderId, e.order.id),
      ),
    )
    .for('update');
  if (!online || online.status !== 'accepted') return;
  const at = new Date(e.occurredAt);
  await tx
    .update(onlineOrders)
    .set({
      status: 'not_collected',
      closedAt: at,
      closedByName: e.by.name ?? 'Staff',
      closedApprovedByName: e.approvedByName ?? null,
      closedReason: nc.reason,
    })
    .where(eq(onlineOrders.id, online.id));
  const { order } = await loadOrder(tx, e.order.id);
  // The lines that went to the kitchen were made; they are voided now, so take them by when they were sent.
  const made = {
    ...order,
    lines: order.lines.filter((l) => l.sentAt).map((l) => ({ ...l, status: 'sent' as const })),
  };
  await wasteOrderSafely(
    tx,
    ctx.ledger,
    made,
    {
      reason: 'not_collected',
      note: `Online order #${order.orderNumber} not collected: ${nc.reason}`,
      byName: e.by.name ?? 'Staff',
      at,
    },
    { orgId: ctx.orgId, businessId: ctx.businessId },
  );
}

export async function applyEvent(
  tx: Tx,
  relay: ApplyContext,
  envelope: RelayEventEnvelope,
): Promise<void> {
  const e = parseEvent(envelope);
  await flagStaff(tx, relay, envelope, e);
  switch (e.type) {
    case 'payment.captured':
    case 'refund.issued':
      return applyMoney(tx, relay, e);
    case 'shift.opened':
    case 'shift.counted':
    case 'shift.closed':
    case 'cash.moved':
      return applyDrawer(tx, relay, e);
    case 'ticket.bumped':
    case 'ticket.recalled':
    case 'ticket.items_changed':
      return applyTicketItems(tx, relay, e);
    case 'time.clocked_in':
    case 'time.break_started':
    case 'time.break_ended':
    case 'time.clocked_out':
      return applyTimeEntry(tx, relay, e.entry, e.by.deviceId);
    case 'item.availability_set': {
      const [item] = await tx
        .select({ id: menuItems.id })
        .from(menuItems)
        .where(and(eq(menuItems.id, e.itemId), eq(menuItems.businessId, relay.businessId)));
      if (!item) throw new ApplyError('UNKNOWN_ITEM', 'That menu item is not in this business');
      // When it happened by the cloud's clock; a later change made in HQ stays.
      await setAvailability(
        tx,
        {
          orgId: relay.orgId,
          businessId: relay.businessId,
          locationId: relay.locationId,
          itemId: item.id,
        },
        e.isAvailable,
        new Date(Date.parse(e.occurredAt) + (relay.clockOffsetMs ?? 0)),
      );
      return;
    }
    case 'device.paired':
      // A tablet paired on the Relay becomes a device of the location (and comes back in the snapshot).
      await tx
        .insert(devices)
        .values({
          id: e.device.id,
          orgId: relay.orgId,
          businessId: relay.businessId,
          locationId: relay.locationId,
          name: e.device.name,
          kind: e.device.kind,
          tokenHash: e.device.tokenHash,
          createdAt: new Date(e.occurredAt),
        })
        .onConflictDoNothing({ target: devices.id });
      return;
    case 'customer.added': {
      // Added in HQ with the same number in the meantime: both stay, as bills may name either.
      const [had] = await tx
        .select({ businessId: customers.businessId })
        .from(customers)
        .where(eq(customers.id, e.customer.id));
      if (had) {
        if (had.businessId !== relay.businessId)
          throw new ApplyError('INVALID_EVENT', 'That customer id belongs to another business');
        return;
      }
      await addTillCustomer(tx, {
        ...e.customer,
        orgId: relay.orgId,
        businessId: relay.businessId,
        consentOn: dayOf(relay, e.occurredAt),
        addedByName: e.by.name ?? 'Staff',
      });
      return;
    }
    case 'payment.checked': {
      const { check } = e;
      if (e.orderId !== check.orderId)
        throw new ApplyError('INVALID_EVENT', 'The check names another order than it carries');
      // The database checks that the payment is of this order and location, and waits to be checked.
      await tx
        .insert(paymentChecks)
        .values({
          id: check.id,
          orgId: relay.orgId,
          businessId: relay.businessId,
          locationId: relay.locationId,
          orderId: check.orderId,
          paymentId: check.paymentId,
          outcome: check.outcome,
          note: check.note,
          byMembershipId: check.byMembershipId,
          byName: check.byName,
          checkedAt: new Date(check.at),
        })
        .onConflictDoNothing({ target: paymentChecks.id });
      return;
    }
    case 'approval.refused':
      await tx
        .insert(approvalAlerts)
        .values({
          ...e.alert,
          orgId: relay.orgId,
          locationId: relay.locationId,
          occurredAt: new Date(e.alert.occurredAt),
          refusedAt: new Date(e.alert.refusedAt),
        })
        .onConflictDoNothing({ target: approvalAlerts.id });
      return;
    case 'ticket.reprinted': {
      const { reprint } = e;
      await tx
        .insert(kitchenReprints)
        .values({
          ...reprint,
          orgId: relay.orgId,
          locationId: relay.locationId,
          byMembershipId: e.by.membershipId,
          byName: e.by.name ?? 'Staff',
          printedAt: new Date(e.occurredAt),
          tradingDay: dayOf(relay, e.occurredAt),
        })
        .onConflictDoNothing({ target: kitchenReprints.id });
      return;
    }
    case 'order.moved':
    case 'order.merged':
    case 'order.items_moved':
    case 'order.handed_over':
    case 'order.unlocked':
      return applyMove(tx, relay, e);
    case 'receipt.printed': {
      const { row } = await loadOrder(tx, e.orderId);
      if (row.locationId !== relay.locationId)
        throw new ApplyError('WRONG_LOCATION', 'That order belongs to another location');
      await tx
        .update(orders)
        .set({ receiptPrintedAt: new Date(e.occurredAt), receiptPrintId: e.printId })
        .where(and(eq(orders.id, row.id), isNull(orders.receiptPrintedAt)));
      return;
    }
    case 'receipt.rate_kept':
      await keepRate(tx, {
        id: e.kept.id,
        orderId: e.kept.orderId,
        rateMilli: e.kept.rateMilli,
        step: e.kept.step,
        orgId: relay.orgId,
        locationId: relay.locationId,
        source: 'relay',
        printedAt: new Date(e.occurredAt),
        byMembershipId: e.by.membershipId,
        byName: e.by.name ?? 'Staff',
      });
      return;
    case 'pin.locked':
      // The lock itself happened on the Relay; record it so HQ sees it (the later of the two wins).
      await tx
        .update(memberships)
        .set({
          pinLockedUntil: sql`greatest(${memberships.pinLockedUntil}, ${new Date(e.lockedUntil)})`,
        })
        .where(eq(memberships.id, e.membershipId));
      return;
    default:
      if (e.orderId !== e.order.id)
        throw new ApplyError('INVALID_EVENT', 'The event names another order than it carries');
      await applyOrderState(tx, relay, e.order, e.occurredAt, e.tickets);
      if (e.tableRequestId) await linkRelayBill(tx, relay.locationId, e.tableRequestId, e.orderId);
      if (e.type === 'order.cancelled' && e.notCollected) await closeNotCollected(tx, relay, e);
      if ((e.type === 'order.comped' || e.type === 'order.closed') && e.order.status === 'paid')
        await settlePaid(tx, relay, e);
      return;
  }
}
