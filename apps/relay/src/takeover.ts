import { schema } from '@tably/db/sqlite';
import { relayPrinterInputSchema } from '@tably/domain';
import type { RelayTakeover } from '@tably/pos-core';
import { NEWS_AT, NEWS_MARK } from './compare';
import type { RelayDb } from './db';
import { setAside, settle } from './holds';
import { deleteMeta } from './meta';

const { printers } = schema;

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
 * drawer with its cash movements, and orders with their tickets and payments. What the PC kept from an earlier pairing is set
 * aside first and compared (`holds.ts`): the venue went on without it, so none of it counts by itself. No events are written:
 * this is the cloud's own state coming down, not a change. Run inside a transaction, so it is all taken or not at all (the
 * next first pull tries again).
 */
export async function takeOver(db: RelayDb, t: RelayTakeover): Promise<TakeoverResult> {
  await setAside(db);
  await deleteMeta(db, NEWS_MARK, NEWS_AT);
  const shifts = t.shift ? [t.shift] : [];
  const timeEntries = t.timeEntries ?? [];
  const later = new Set(
    await settle(
      db,
      {
        orderIds: t.orders.map((o) => o.order.id),
        shiftIds: shifts.map((s) => s.state.id),
        timeEntryIds: timeEntries.map((e) => e.id),
      },
      {
        orders: t.orders,
        receiptRates: t.receiptRates ?? [],
        moves: t.moves ?? [],
        paymentChecks: t.paymentChecks ?? [],
        onlineOrders: t.onlineOrders ?? [],
        waiting: t.waiting ?? [],
        shifts,
        timeEntries,
      },
    ),
  );
  const taken = (id: string) => !later.has(id);
  const result: TakeoverResult = {
    shiftId: shifts.map((s) => s.state.id).find(taken) ?? null,
    orders: t.orders.filter((o) => taken(o.order.id)).length,
    timeEntries: timeEntries.filter((e) => taken(e.id)).length,
    printers: 0,
    // Something of this PC's own, not sent yet, is in the way.
    skipped: [
      ...shifts.filter((s) => !taken(s.state.id)).map((s) => `drawer ${s.state.id}`),
      ...t.orders.filter((o) => !taken(o.order.id)).map((o) => `order ${o.order.orderNumber}`),
      ...timeEntries.filter((e) => !taken(e.id)).map((e) => `time entry ${e.id}`),
    ],
  };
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
