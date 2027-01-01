import { schema } from '@tably/db/sqlite';
import { relayPrinterInputSchema, type OnlineOrder, type RelayOnlineAccepted } from '@tably/domain';
import { bumpedAtOf, type RelayTakeover } from '@tably/pos-core';
import { and, eq } from 'drizzle-orm';
import { saveCheck } from './cash-control';
import type { RelayDb } from './db';
import { withBumped } from './kitchen-states';
import { saveReceiptRate } from './receipt-rates';
import { saveMove } from './waiter';

const { liveShifts, liveCashMovements, liveOrders, liveTickets, livePayments, liveTimeEntries } =
  schema;
const { liveOnlineOrders, printers } = schema;

export interface TakeoverResult {
  shiftId: string | null;
  orders: number;
  /** Open time entries taken over (people still clocked in; phase 6 slice 3). */
  timeEntries: number;
  /** Printers set up as they were on the Relay before this one. */
  printers: number;
  skipped: string[];
}

/**
 * Take over the live data the cloud hands a newly paired Relay (its first HQ data answer, plan §8.5): the open
 * drawer with its cash movements, and orders with their tickets and payments. Nothing it already holds is
 * replaced, and no events are written: this is the cloud's own state coming down, not a change. Run inside a
 * transaction, so it is all taken or not at all (the next first pull tries again).
 */
export async function takeOver(db: RelayDb, t: RelayTakeover): Promise<TakeoverResult> {
  const result: TakeoverResult = {
    shiftId: null,
    orders: 0,
    timeEntries: 0,
    printers: 0,
    skipped: [],
  };
  if (t.shift) {
    const s = t.shift.state;
    const [mine] = await db
      .select({ id: liveShifts.id })
      .from(liveShifts)
      .where(eq(liveShifts.id, s.id));
    const [other] = await db
      .select({ id: liveShifts.id })
      .from(liveShifts)
      .where(eq(liveShifts.status, 'open'));
    if (!mine && other && s.status === 'open') result.skipped.push(`drawer ${s.id}`);
    else if (!mine) {
      await db.insert(liveShifts).values({
        id: s.id,
        status: s.status,
        data: s,
        openedAt: new Date(s.openedAt),
        updatedAt: new Date(),
      });
      for (const m of t.shift.movements)
        await db
          .insert(liveCashMovements)
          .values({
            id: m.id,
            shiftId: s.id,
            kind: m.kind,
            amountMinor: m.amountMinor,
            data: m,
            createdAt: new Date(m.createdAt),
          })
          .onConflictDoNothing();
      result.shiftId = s.id;
    }
  }
  const saved = new Set<string>();
  for (const { order: taken, tickets, payments } of t.orders) {
    const order = withBumped(taken, tickets);
    const [held] = await db
      .select({ id: liveOrders.id })
      .from(liveOrders)
      .where(eq(liveOrders.id, order.id));
    if (held) continue;
    // A table already taken here, or a number already used: keep what the Relay has, say what was left.
    const [made] = await db
      .insert(liveOrders)
      .values({
        id: order.id,
        locationId: order.locationId,
        status: order.status,
        tableId: order.tableId,
        tradingDay: order.tradingDay,
        orderNumber: order.orderNumber,
        version: order.version,
        data: order,
        openedAt: new Date(order.openedAt),
        updatedAt: new Date(order.closedAt ?? order.openedAt),
      })
      .onConflictDoNothing()
      .returning({ id: liveOrders.id });
    if (!made) {
      result.skipped.push(`order ${order.orderNumber}`);
      continue;
    }
    result.orders += 1;
    saved.add(order.id);
    for (const k of tickets) {
      const bumpedAt = bumpedAtOf(k);
      await db
        .insert(liveTickets)
        .values({
          id: k.id,
          orderId: k.orderId,
          locationId: k.locationId,
          stationId: k.stationId,
          status: k.status,
          sentAt: new Date(k.sentAt),
          doneAt: k.doneAt ? new Date(k.doneAt) : null,
          bumpedAt: bumpedAt ? new Date(bumpedAt) : null,
          splitFromId: k.splitFromId ?? null,
        })
        .onConflictDoNothing();
    }
    for (const p of payments)
      await db
        .insert(livePayments)
        .values({
          id: p.record.id,
          orderId: order.id,
          shiftId: p.record.shiftId,
          kind: p.record.kind,
          method: p.record.method,
          amountMinor: p.record.amountMinor,
          tipMinor: p.record.tipMinor,
          data: p.record,
          lines: p.record.kind === 'refund' ? p.lines : null,
          createdAt: new Date(p.record.createdAt),
        })
        .onConflictDoNothing();
  }
  for (const r of t.receiptRates ?? []) await saveReceiptRate(db, r, new Date());
  for (const m of t.moves ?? []) await saveMove(db, m);
  for (const c of t.paymentChecks ?? []) await saveCheck(db, c);
  for (const o of t.onlineOrders ?? [])
    if (o.orderId && saved.has(o.orderId)) await saveOnline(db, o.orderId, o);
  // People still clocked in: they take breaks and clock out here (one open entry each, the Relay's own first).
  for (const e of t.timeEntries ?? []) {
    const [held] = await db
      .select({ id: liveTimeEntries.id })
      .from(liveTimeEntries)
      .where(eq(liveTimeEntries.id, e.id));
    if (held) continue;
    const [other] = await db
      .select({ id: liveTimeEntries.id })
      .from(liveTimeEntries)
      .where(
        and(eq(liveTimeEntries.membershipId, e.membershipId), eq(liveTimeEntries.status, 'open')),
      );
    if (other) {
      result.skipped.push(`time entry ${e.id}`);
      continue;
    }
    await db.insert(liveTimeEntries).values({
      id: e.id,
      membershipId: e.membershipId,
      status: e.clockedOutAt ? 'closed' : 'open',
      tradingDay: e.tradingDay,
      data: e,
      clockedInAt: new Date(e.clockedInAt),
      updatedAt: new Date(),
    });
    result.timeEntries += 1;
  }
  // The printers of the Relay this one replaces, unless some were set up here already.
  const [set] = await db.select({ id: printers.id }).from(printers).limit(1);
  for (const p of set ? [] : (t.printers ?? [])) {
    const settings = relayPrinterInputSchema.safeParse(p);
    if (!settings.success) continue;
    await db.insert(printers).values({ id: p.id, ...settings.data });
    result.printers += 1;
  }
  return result;
}

/**
 * An online order somebody accepted before this Relay: as if it had been here, so the kitchen sees whose it is, the till
 * can close it as not collected, and its guest's details go when their time is up (`forgetGuests`, from the day it was placed).
 */
async function saveOnline(db: RelayDb, orderId: string, onlineOrder: OnlineOrder): Promise<void> {
  // The lines only make the bill, which is there.
  const data: RelayOnlineAccepted = { onlineOrder, lines: [] };
  await db
    .insert(liveOnlineOrders)
    .values({
      id: onlineOrder.id,
      orderId,
      status: 'accepted',
      claimedByMembershipId: '',
      claimedByName: onlineOrder.decidedByName ?? '',
      claimedByDeviceId: '',
      guestName: onlineOrder.guestName,
      pickupAt: new Date(onlineOrder.pickupAt),
      data,
      createdAt: new Date(onlineOrder.createdAt),
      updatedAt: new Date(),
    })
    .onConflictDoNothing();
}
