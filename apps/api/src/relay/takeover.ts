import { schema } from '@tably/db/pg';
import {
  CHANGED_ELSEWHERE,
  uuidSchema,
  type RelayCompare,
  type RelayNews,
  type RelayWaiting,
} from '@tably/domain';
import {
  type CashMovementRecord,
  type KitchenTicketState,
  type OrderState,
  type PaymentRecord,
  type RefundLineRecord,
  type RelayCompared,
  type RelayLine,
  type RelayTakeover,
  type ShiftState,
  type TimeEntryState,
} from '@tably/pos-core';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  max,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { unsettled } from '../cash/control';
import { keptCustomers } from '../customers/accounts';
import type { Tx } from '../db';
import { paidInKitchen } from '../kitchen/board';
import { staffViews } from '../online/online-orders';
import { keptRates } from '../receipts/second-currency';
import { lineRecord } from '../routes/orders';

const {
  devices,
  shifts,
  cashMovements,
  orders,
  orderLines,
  orderMoves,
  kitchenTickets,
  onlineOrders,
  payments,
  paymentChecks,
  refundLines,
  timeEntries,
  timeBreaks,
  relayStreams,
  syncQuarantine,
} = schema;

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/**
 * The live data a newly paired Relay takes over (plan §8.5): the orders still open at the location (to be
 * finished and paid there), paid ones whose food is not finished (`paidInKitchen`), and the drawer still open, with its
 * cash movements and the orders whose payments or closing fall in it (the drawer's expected cash and its Z report need
 * them). For a replaced Relay this is its state as of its last sync.
 */
export async function takeoverOf(
  tx: Tx,
  locationId: string,
  /** The Relay taking over. */
  deviceId: string,
): Promise<RelayTakeover> {
  const live = await liveData(tx, locationId);
  const ids = live.orders.map((o) => o.order.id);
  return {
    ...live,
    ...(await besides(tx, ids)),
    printers: await printersBefore(tx, locationId, deviceId),
    waiting: await waitingOf(tx, locationId, deviceId, [
      ...ids,
      ...(live.shift ? [live.shift.state.id] : []),
    ]),
  };
}

/** What a Relay keeps beside its bills. */
async function besides(tx: Tx, ids: string[]) {
  const moved = ids.length
    ? await tx
        .select()
        .from(orderMoves)
        .where(or(inArray(orderMoves.orderId, ids), inArray(orderMoves.toOrderId, ids)))
        .orderBy(asc(orderMoves.happenedAt), asc(orderMoves.createdAt))
    : [];
  return {
    moves: moved.map(
      ({ orgId: _o, locationId: _l, deviceId: _d, createdAt: _c, happenedAt, ...m }) => ({
        ...m,
        happenedAt: happenedAt.toISOString(),
      }),
    ),
    receiptRates: await keptRates(tx, ids),
    paymentChecks: await checkRecords(tx, ids),
    onlineOrders: await onlineOf(tx, ids),
  };
}

/** What waits in HQ about these bills and drawers, or was closed there without being booked. */
async function waitingOf(
  tx: Tx,
  locationId: string,
  /** The Relay that asks. */
  deviceId: string,
  ids: readonly string[],
): Promise<RelayWaiting[]> {
  if (ids.length === 0) return [];
  const other = sql<string | null>`${syncQuarantine.payload}->'other'->>'id'`;
  const rows = await tx
    .select({
      aggregateId: syncQuarantine.aggregateId,
      other,
      deviceId: syncQuarantine.deviceId,
      reasonCode: syncQuarantine.reasonCode,
      kept: isNotNull(syncQuarantine.keptReason),
      // The payment, refund or cash movement it would have booked.
      record: sql<string | null>`coalesce(${syncQuarantine.payload}->'payment'->>'id',
        ${syncQuarantine.payload}->'refund'->>'id', ${syncQuarantine.payload}->'movement'->>'id')`,
    })
    .from(syncQuarantine)
    .where(
      and(
        eq(syncQuarantine.locationId, locationId),
        or(eq(syncQuarantine.status, 'open'), isNotNull(syncQuarantine.keptReason)),
        or(inArray(syncQuarantine.aggregateId, [...ids]), inArray(other, [...ids])),
      ),
    );
  const byId = new Map<string, RelayWaiting>();
  for (const r of rows)
    for (const id of new Set([r.aggregateId, r.other])) {
      if (!id || !ids.includes(id)) continue;
      const w = byId.get(id) ?? { id, others: false, mine: false, dropped: [] };
      if (r.kept) w.dropped.push(id, ...(r.record ? [r.record] : []));
      else if (r.deviceId !== deviceId || r.reasonCode === CHANGED_ELSEWHERE) w.others = true;
      else w.mine = true;
      byId.set(id, w);
    }
  return [...byId.values()];
}

/** How Tably has the records a Relay asks about now (`POST /relay/compare`). Only those of its location. */
export async function comparedOf(
  tx: Tx,
  locationId: string,
  deviceId: string,
  asked: RelayCompare,
): Promise<RelayCompared> {
  const here = eq(orders.locationId, locationId);
  const rows = asked.orderIds.length
    ? await tx
        .select()
        .from(orders)
        .where(and(here, inArray(orders.id, asked.orderIds)))
    : [];
  const ids = rows.map((r) => r.id);
  const drawers = asked.shiftIds.length
    ? await tx
        .select()
        .from(shifts)
        .where(and(eq(shifts.locationId, locationId), inArray(shifts.id, asked.shiftIds)))
    : [];
  const moved = drawers.length
    ? await tx
        .select()
        .from(cashMovements)
        .where(
          inArray(
            cashMovements.shiftId,
            drawers.map((d) => d.id),
          ),
        )
        .orderBy(asc(cashMovements.createdAt))
    : [];
  return {
    orders: await statesOf(tx, rows),
    ...(await besides(tx, ids)),
    waiting: await waitingOf(tx, locationId, deviceId, [
      ...new Set([...asked.orderIds, ...asked.shiftIds, ...asked.timeEntryIds]),
    ]),
    shifts: drawers.map((d) => ({
      state: shiftState(d),
      movements: moved.filter((m) => m.shiftId === d.id).map(movement),
    })),
    timeEntries: asked.timeEntryIds.length
      ? await timeEntriesOf(
          tx,
          and(eq(timeEntries.locationId, locationId), inArray(timeEntries.id, asked.timeEntryIds)),
        )
      : [],
  };
}

/** The events that wait or waited in HQ and a Relay should know of: not those of its own it can do nothing about. */
const notItsOwn = (deviceId: string) =>
  or(
    ne(syncQuarantine.deviceId, deviceId),
    eq(syncQuarantine.reasonCode, CHANGED_ELSEWHERE),
    isNotNull(syncQuarantine.keptReason),
  );

/** Changes with every change at the location this Relay did not do itself. The Relay only compares it with the last one. */
export async function othersMark(tx: Tx, locationId: string, deviceId: string): Promise<string> {
  const [sent] = await tx
    .select({ n: sql<string>`coalesce(sum(${relayStreams.lastSeq}), 0)` })
    .from(relayStreams)
    .where(and(eq(relayStreams.locationId, locationId), ne(relayStreams.deviceId, deviceId)));
  const [held] = await tx
    .select({
      n: count(),
      settled: count(syncQuarantine.resolvedAt),
      tried: max(syncQuarantine.lastTriedAt),
    })
    .from(syncQuarantine)
    .where(and(eq(syncQuarantine.locationId, locationId), notItsOwn(deviceId)));
  return [sent?.n ?? 0, held?.n ?? 0, held?.settled ?? 0, held?.tried?.getTime() ?? 0].join('.');
}

/** A change is stamped before it is committed: look a little further back than the last time. */
const LOOK_BACK_MS = 10 * 60_000;

/** What changed at the location since, without this Relay (`GET /relay/news`). */
export async function newsFor(
  tx: Tx,
  locationId: string,
  deviceId: string,
  since: Date | null,
): Promise<RelayNews> {
  const now = new Date();
  const [relay] = await tx
    .select({ pairedAt: devices.createdAt })
    .from(devices)
    .where(eq(devices.id, deviceId));
  const from = new Date((since ?? relay?.pairedAt ?? now).getTime() - LOOK_BACK_MS);
  const other = sql<string | null>`${syncQuarantine.payload}->'other'->>'id'`;
  const waited = await tx
    .select({ id: syncQuarantine.aggregateId, other, type: syncQuarantine.type })
    .from(syncQuarantine)
    .where(
      and(
        eq(syncQuarantine.locationId, locationId),
        notItsOwn(deviceId),
        or(
          gte(syncQuarantine.quarantinedAt, from),
          gte(syncQuarantine.lastTriedAt, from),
          gte(syncQuarantine.resolvedAt, from),
        ),
      ),
    );
  const named = [
    ...new Set(
      waited
        .filter((w) => !w.type.startsWith('ticket.'))
        .flatMap((w) => [w.id, w.other])
        .filter((id): id is string => uuidSchema.safeParse(id).success),
    ),
  ];
  const changed = await tx
    .select({ id: orders.id, status: orders.status })
    .from(orders)
    .where(
      and(
        eq(orders.locationId, locationId),
        or(
          and(
            isNotNull(orders.relayDeviceId),
            ne(orders.relayDeviceId, deviceId),
            gte(orders.updatedAt, from),
          ),
          named.length ? inArray(orders.id, named) : undefined,
        ),
      ),
    );
  const cooking = new Set(await paidInKitchen(tx, locationId, now));
  const drawers = await tx
    .select({ id: shifts.id, status: shifts.status })
    .from(shifts)
    .where(eq(shifts.locationId, locationId))
    .orderBy(desc(shifts.openedAt))
    .limit(3);
  const clocked = await tx
    .select({ id: timeEntries.id })
    .from(timeEntries)
    .where(and(eq(timeEntries.locationId, locationId), isNull(timeEntries.clockedOutAt)));
  // One that is waiting only, and never came in, is named too: the Relay may have its own of it.
  const known = new Set(changed.map((o) => o.id));
  return {
    at: now.toISOString(),
    orders: [
      ...changed.map((o) => ({ id: o.id, live: o.status === 'open' || cooking.has(o.id) })),
      ...named.filter((id) => !known.has(id)).map((id) => ({ id, live: false })),
    ],
    shiftIds: drawers.map((d) => d.id),
    timeEntryIds: clocked.map((e) => e.id),
  };
}

/** The online orders these bills were made from, unless their guests' details are gone already. */
async function onlineOf(tx: Tx, orderIds: readonly string[]) {
  if (orderIds.length === 0) return [];
  const ids = [...orderIds];
  const rows = await tx
    .select()
    .from(onlineOrders)
    .where(
      and(
        eq(onlineOrders.status, 'accepted'),
        isNull(onlineOrders.anonymisedAt),
        or(inArray(onlineOrders.orderId, ids), inArray(onlineOrders.relayOrderId, ids)),
      ),
    );
  return staffViews(tx, rows);
}

/** What was said about the payments of these orders. */
async function checkRecords(
  tx: Tx,
  orderIds: readonly string[],
): Promise<NonNullable<RelayTakeover['paymentChecks']>> {
  if (orderIds.length === 0) return [];
  const rows = await tx
    .select()
    .from(paymentChecks)
    .where(inArray(paymentChecks.orderId, [...orderIds]))
    .orderBy(asc(paymentChecks.checkedAt), asc(paymentChecks.id));
  return rows.map((c) => ({
    id: c.id,
    paymentId: c.paymentId,
    orderId: c.orderId,
    outcome: c.outcome,
    note: c.note,
    byMembershipId: c.byMembershipId,
    byName: c.byName,
    at: c.checkedAt.toISOString(),
  }));
}

/** The printers of the location's last other Relay, so replacing a broken venue PC does not mean typing them in again. */
async function printersBefore(tx: Tx, locationId: string, deviceId: string) {
  const [last] = await tx
    .select({ printers: relayStreams.printers })
    .from(relayStreams)
    .where(
      and(
        eq(relayStreams.locationId, locationId),
        ne(relayStreams.deviceId, deviceId),
        isNotNull(relayStreams.printersAt),
      ),
    )
    .orderBy(desc(relayStreams.printersAt))
    .limit(1);
  return last?.printers ?? [];
}

async function liveData(tx: Tx, locationId: string): Promise<RelayTakeover> {
  const [open] = await tx
    .select()
    .from(shifts)
    .where(and(eq(shifts.locationId, locationId), eq(shifts.status, 'open')));
  // Orders still open here are finished and paid on the Relay, payments still to check are checked there, and food
  // somebody paid for already is made and served there.
  const stillOpen = and(
    eq(orders.locationId, locationId),
    or(
      eq(orders.status, 'open'),
      inArray(orders.id, await paidInKitchen(tx, locationId, new Date())),
      inArray(
        orders.id,
        tx.select({ id: payments.orderId }).from(payments).where(unsettled(tx, locationId)),
      ),
    ),
  );
  if (!open) {
    const rows = await tx.select().from(orders).where(stillOpen).orderBy(asc(orders.openedAt));
    return {
      shift: null,
      orders: await statesOf(tx, rows),
      timeEntries: await openTimeEntries(tx, locationId),
    };
  }
  const movements = await tx
    .select()
    .from(cashMovements)
    .where(eq(cashMovements.shiftId, open.id))
    .orderBy(asc(cashMovements.createdAt));
  const since = open.openedAt;
  const paidIn = tx
    .select({ id: payments.orderId })
    .from(payments)
    .where(and(eq(payments.locationId, locationId), gte(payments.createdAt, since)));
  const rows = await tx
    .select()
    .from(orders)
    .where(
      or(
        stillOpen,
        and(
          eq(orders.locationId, locationId),
          or(gte(orders.closedAt, since), inArray(orders.id, paidIn)),
        ),
      ),
    )
    .orderBy(asc(orders.openedAt));
  return {
    shift: { state: shiftState(open), movements: movements.map(movement) },
    orders: await statesOf(tx, rows),
    timeEntries: await openTimeEntries(tx, locationId),
  };
}

/** People still clocked in at the location (phase 6 slice 3): they take breaks and clock out on the Relay. */
export const openTimeEntries = (tx: Tx, locationId: string): Promise<TimeEntryState[]> =>
  timeEntriesOf(tx, and(eq(timeEntries.locationId, locationId), isNull(timeEntries.clockedOutAt)));

async function timeEntriesOf(tx: Tx, which: SQL | undefined): Promise<TimeEntryState[]> {
  const rows = await tx
    .select()
    .from(timeEntries)
    .where(which)
    .orderBy(asc(timeEntries.clockedInAt), asc(timeEntries.id));
  if (rows.length === 0) return [];
  const bs = await tx
    .select()
    .from(timeBreaks)
    .where(
      inArray(
        timeBreaks.entryId,
        rows.map((r) => r.id),
      ),
    )
    .orderBy(asc(timeBreaks.startedAt), asc(timeBreaks.id));
  return rows.map((e) => ({
    id: e.id,
    locationId: e.locationId,
    membershipId: e.membershipId,
    jobRoleId: e.jobRoleId,
    tradingDay: e.tradingDay,
    clockedInAt: e.clockedInAt.toISOString(),
    clockedOutAt: iso(e.clockedOutAt),
    breaks: bs
      .filter((b) => b.entryId === e.id)
      .map((b) => ({
        id: b.id,
        startedAt: b.startedAt.toISOString(),
        endedAt: iso(b.endedAt),
        paid: b.paid,
      })),
  }));
}

/** Orders as the Relay keeps them (pos-core `OrderState`), with tickets, payments and refund lines. */
export async function statesOf(
  tx: Tx,
  rows: (typeof orders.$inferSelect)[],
): Promise<RelayTakeover['orders']> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const lines = await tx
    .select()
    .from(orderLines)
    .where(inArray(orderLines.orderId, ids))
    .orderBy(asc(orderLines.course), asc(orderLines.createdAt), asc(orderLines.id));
  const tickets = await tx
    .select()
    .from(kitchenTickets)
    .where(inArray(kitchenTickets.orderId, ids));
  const money = await tx
    .select()
    .from(payments)
    .where(inArray(payments.orderId, ids))
    .orderBy(asc(payments.createdAt), asc(payments.id));
  const given = money.length
    ? await tx
        .select()
        .from(refundLines)
        .where(
          inArray(
            refundLines.paymentId,
            money.map((p) => p.id),
          ),
        )
    : [];
  // A merged copy goes down as the customer that was kept: the Relay knows no other.
  const whose = await keptCustomers(tx, [
    ...new Set([...rows, ...money].flatMap((x) => (x.customerId ? [x.customerId] : []))),
  ]);
  return rows.map((o) => {
    const order: OrderState = {
      id: o.id,
      orgId: o.orgId,
      businessId: o.businessId,
      locationId: o.locationId,
      orderNumber: o.orderNumber,
      tradingDay: o.tradingDay,
      type: o.type as OrderState['type'],
      status: o.status as OrderState['status'],
      tableId: o.tableId,
      tableArea: o.tableArea,
      covers: o.covers,
      note: o.note,
      version: o.version,
      currency: o.currency,
      openedAt: o.openedAt.toISOString(),
      openedByName: o.openedByName,
      openedByMembershipId: o.openedByMembershipId,
      billRequestedAt: iso(o.billRequestedAt),
      closedAt: iso(o.closedAt),
      serverMembershipId: o.serverMembershipId,
      serverName: o.serverName,
      splitAt: iso(o.splitAt),
      mergedInto: o.mergedInto,
      delivery: o.delivery,
      receiptPrintedAt: iso(o.receiptPrintedAt),
      receiptPrintId: o.receiptPrintId,
      discount: o.discount,
      customerId: o.customerId ? (whose.get(o.customerId)?.id ?? null) : null,
      lines: lines
        .filter((l) => l.orderId === o.id)
        .map((l): RelayLine => ({
          ...lineRecord(l),
          revenueAccountId: l.revenueAccountId,
          createdAt: l.createdAt.toISOString(),
          voidedAt: iso(l.voidedAt),
        })),
    };
    return {
      order,
      tickets: tickets
        .filter((t) => t.orderId === o.id)
        .map((t): KitchenTicketState => ({
          id: t.id,
          orderId: t.orderId,
          locationId: t.locationId,
          stationId: t.stationId,
          status: t.status as KitchenTicketState['status'],
          sentAt: t.sentAt.toISOString(),
          doneAt: iso(t.doneAt),
          bumpedAt: iso(t.bumpedAt),
          splitFromId: t.splitFromId,
        })),
      payments: money
        .filter((p) => p.orderId === o.id)
        .map((p) => ({
          record: {
            id: p.id,
            kind: p.kind as PaymentRecord['kind'],
            method: p.method as PaymentRecord['method'],
            amountMinor: p.amountMinor,
            tipMinor: p.tipMinor,
            tenderedMinor: p.tenderedMinor,
            changeMinor: p.changeMinor,
            reference: p.reference,
            label: p.label,
            customerId: p.customerId ? (whose.get(p.customerId)?.id ?? null) : null,
            shiftId: p.shiftId,
            takenByMembershipId: p.takenByMembershipId,
            takenByName: p.takenByName,
            reason: p.reason,
            approvedByName: p.approvedByName,
            toCheck: p.toCheck,
            createdAt: p.createdAt.toISOString(),
          },
          lines: given
            .filter((g) => g.paymentId === p.id)
            .map((g): RefundLineRecord => ({
              orderLineId: g.orderLineId,
              quantity: g.quantity,
              netMinor: g.netMinor,
              taxMinor: g.taxMinor,
              discountMinor: g.discountMinor,
            })),
        })),
    };
  });
}

function shiftState(s: typeof shifts.$inferSelect): ShiftState {
  return {
    id: s.id,
    locationId: s.locationId,
    drawerName: s.drawerName,
    status: s.status as ShiftState['status'],
    openingFloatMinor: s.openingFloatMinor,
    openedByMembershipId: s.openedByMembershipId,
    openedByName: s.openedByName,
    openedAt: s.openedAt.toISOString(),
    countedAt: iso(s.countedAt),
    countedByName: s.countedByName,
    expectedMinor: s.expectedMinor,
    countedMinor: s.countedMinor,
    differenceMinor: s.differenceMinor,
    countDetail: s.countDetail as ShiftState['countDetail'],
    closedByName: s.closedByName,
    closeApprovedByName: s.closeApprovedByName,
    closedAt: iso(s.closedAt),
  };
}

function movement(m: typeof cashMovements.$inferSelect): CashMovementRecord {
  return {
    id: m.id,
    kind: m.kind as CashMovementRecord['kind'],
    amountMinor: m.amountMinor,
    reason: m.reason,
    createdByName: m.createdByName,
    approvedByName: m.approvedByName,
    createdAt: m.createdAt.toISOString(),
  };
}
