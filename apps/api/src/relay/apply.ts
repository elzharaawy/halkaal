import { schema } from '@tably/db/pg';
import { type RelayEventEnvelope } from '@tably/domain';
import { and, eq, inArray, notInArray, sql } from 'drizzle-orm';
import type { Tx } from '../db';
import {
  relayEventSchema,
  type OrderStatePayload,
  type RelayEventPayload,
  type TicketStatePayload,
} from './event-schemas';

const {
  orders,
  orderLines,
  orderCounters,
  kitchenTickets,
  itemLocationOverrides,
  menuItems,
  devices,
  memberships,
} = schema;

/** The Relay a batch came from: every event must be about its own location. */
export interface RelayScope {
  deviceId: string;
  orgId: string;
  businessId: string;
  locationId: string;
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

/**
 * Write the order as the event says it now is (events carry the resulting state, so applying one is an
 * overwrite). Lines no longer in the state were pending lines removed on the Relay: they go here too.
 */
async function applyOrderState(
  tx: Tx,
  relay: RelayScope,
  s: OrderStatePayload,
  tickets: TicketStatePayload[] = [],
) {
  sameLocation(relay, s);
  if (s.orgId !== relay.orgId || s.businessId !== relay.businessId)
    throw new ApplyError('WRONG_LOCATION', 'The order belongs to another business');
  if (!s.openedByMembershipId)
    throw new ApplyError('MISSING_STAFF', 'The order has no staff member who opened it');
  const row = {
    type: s.type,
    status: s.status,
    tableId: s.tableId,
    covers: s.covers,
    note: s.note,
    version: s.version,
    closedAt: at(s.closedAt),
  };
  const [saved] = await tx
    .insert(orders)
    .values({
      id: s.id,
      orgId: relay.orgId,
      businessId: relay.businessId,
      locationId: relay.locationId,
      orderNumber: s.orderNumber,
      tradingDay: s.tradingDay,
      currency: s.currency,
      openedByMembershipId: s.openedByMembershipId,
      openedByName: s.openedByName ?? 'Staff',
      openedAt: new Date(s.openedAt),
      ...row,
    })
    .onConflictDoUpdate({
      target: orders.id,
      set: row,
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

  // Tickets before lines: sent lines point at their ticket.
  for (const t of tickets) await applyTicket(tx, relay, t);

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
    };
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
}

async function applyTicket(tx: Tx, relay: RelayScope, t: TicketStatePayload) {
  sameLocation(relay, t);
  const state = { status: t.status, doneAt: at(t.doneAt) };
  const [saved] = await tx
    .insert(kitchenTickets)
    .values({
      id: t.id,
      orgId: relay.orgId,
      locationId: relay.locationId,
      orderId: t.orderId,
      stationId: t.stationId,
      sentAt: new Date(t.sentAt),
      ...state,
    })
    .onConflictDoUpdate({
      target: kitchenTickets.id,
      set: state,
      setWhere: eq(kitchenTickets.locationId, relay.locationId),
    })
    .returning({ id: kitchenTickets.id });
  if (!saved) throw new ApplyError('WRONG_LOCATION', 'That ticket id belongs to another location');
}

/** Apply one event inside the batch transaction. Throws ApplyError (or a database error) when it cannot. */
export async function applyEvent(
  tx: Tx,
  relay: RelayScope,
  envelope: RelayEventEnvelope,
): Promise<void> {
  const e = parseEvent(envelope);
  switch (e.type) {
    case 'ticket.bumped':
    case 'ticket.recalled':
      return applyTicket(tx, relay, e.ticket);
    case 'item.availability_set': {
      const [item] = await tx
        .select({ id: menuItems.id })
        .from(menuItems)
        .where(and(eq(menuItems.id, e.itemId), eq(menuItems.businessId, relay.businessId)));
      if (!item) throw new ApplyError('UNKNOWN_ITEM', 'That menu item is not in this business');
      await tx
        .insert(itemLocationOverrides)
        .values({
          orgId: relay.orgId,
          businessId: relay.businessId,
          itemId: item.id,
          locationId: relay.locationId,
          isAvailable: e.isAvailable,
        })
        .onConflictDoUpdate({
          target: [itemLocationOverrides.itemId, itemLocationOverrides.locationId],
          set: { isAvailable: e.isAvailable, updatedAt: sql`now()` },
        });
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
      return applyOrderState(tx, relay, e.order, e.tickets);
  }
}
