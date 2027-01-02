import { schema } from '@tably/db/sqlite';
import {
  ANONYMOUS_GUEST_NOTE,
  drawerHoldMessage,
  holdCode,
  holdMessage,
  RELAY_COMPARE_MAX,
  withoutGuest,
  type BillHold,
  type HeldBill,
  type HeldBills,
  type HeldCount,
  type HoldReason,
  type OnlineOrder,
  type RelayCompare,
  type RelayNews,
  type RelayOnlineAccepted,
  type RelayWaiting,
} from '@tably/domain';
import {
  bumpedAtOf,
  latestKitchenTime,
  type CashMovementRecord,
  type KitchenTicketState,
  type OrderState,
  type PaymentRecord,
  type RefundLineRecord,
  type RelayCompared,
  type RelayTakeover,
  type ShiftState,
  type TimeEntryState,
} from '@tably/pos-core';
import { and, desc, eq, inArray, lte, ne, sql } from 'drizzle-orm';
import { RelayError } from './auth';
import { saveCheck } from './cash-control';
import type { RelayDb } from './db';
import { withBumped } from './kitchen-states';
import { orderOf } from './money';
import { ticketState } from './tickets';
import { saveMove } from './waiter';

/*
 * A PC that is paired again (docs/relay-plan.md §8.9). It kept its bills from before, and the venue went on without it: on
 * another Relay, or in the cloud. So nothing of it counts until it was compared with Tably.
 *
 * The live tables always hold what Tably has. What this PC kept is set aside in `live_holds` when it takes over, and goes when
 * Tably turns out to have all of it. Where only this PC (or only HQ's list of what waits) has a payment or a change, both stay,
 * and the bill takes no change until a manager settled it in HQ.
 */

const {
  liveCashMovements,
  liveHolds,
  liveOnlineOrders,
  liveOrders,
  livePayments,
  liveReceiptRates,
  liveShifts,
  liveTickets,
  liveTimeEntries,
  outbox,
} = schema;

const REPORT_NOT_COMPARED =
  'Bills of that day are still being compared with Tably, which needs the internet. The report opens after that.';

/** A bill with what belongs to it, as Tably sends it or as this PC kept it. */
type Bill = RelayTakeover['orders'][number];
type Drawer = { state: ShiftState; movements: CashMovementRecord[] };

/** What `live_holds.data` is, by kind. */
interface BillHoldData {
  /** This PC's own bill; null = it is the live one (it was running when the two came apart). */
  bill: Bill | null;
  hereMinor: number;
  tably: HeldBill['tably'];
}
type HoldRow = typeof liveHolds.$inferSelect;
const billIn = (h: HoldRow) => h.data as BillHoldData;

// ─── setting aside ──────────────────────────────────────────────────────────

/** Bills, drawers and time entries with a change that has not reached Tably yet: they stay as they are until it has. */
async function pending(db: RelayDb): Promise<Set<string>> {
  const rows = await db
    .select({
      id: outbox.aggregateId,
      other: sql<string | null>`json_extract(${outbox.payload}, '$.other.id')`,
      ofTicket: sql<string | null>`json_extract(${outbox.payload}, '$.ticket.orderId')`,
    })
    .from(outbox)
    .where(eq(outbox.status, 'pending'));
  return new Set(rows.flatMap((r) => [r.id, r.other, r.ofTicket]).filter((id) => id !== null));
}

/**
 * Before the first answer of a new pairing is taken in: everything this PC kept goes out of the way. Only what was not sent yet
 * stays (a paired-again PC has sent everything; its queue was emptied first).
 */
export async function setAside(db: RelayDb): Promise<void> {
  const stay = [...(await pending(db))];
  const goes = (id: unknown) =>
    stay.length
      ? sql`${id} not in (${sql.join(
          stay.map((s) => sql`${s}`),
          sql`, `,
        )})`
      : sql`1 = 1`;
  // In one statement each: a PC may have years of bills.
  await db.run(sql`
    insert into live_holds (id, kind, location_id, why, data, opened_at)
    select o.id, 'bill', o.location_id, 'compare',
      json_object(
        'bill', json_object(
          'order', json(o.data),
          'tickets', json(coalesce((select json_group_array(json_object('id', t.id, 'orderId', t.order_id,
            'locationId', t.location_id, 'stationId', t.station_id, 'status', t.status, 'sentAt', t.sent_at,
            'doneAt', t.done_at, 'bumpedAt', t.bumped_at, 'splitFromId', t.split_from_id))
            from live_tickets t where t.order_id = o.id), '[]')),
          'payments', json(coalesce((select json_group_array(json_object('record', json(p.data),
            'lines', json(coalesce(p.lines, '[]'))))
            from live_payments p where p.order_id = o.id), '[]'))),
        'hereMinor', 0, 'tably', null),
      o.opened_at
    from live_orders o where ${goes(sql`o.id`)}
    on conflict (id) do update set why = 'compare',
      data = case when json_type(live_holds.data, '$.bill') = 'object' then live_holds.data else excluded.data end`);
  await db.run(sql`
    insert into live_holds (id, kind, location_id, why, data, opened_at)
    select s.id, 'drawer', json_extract(s.data, '$.locationId'), 'compare',
      json_object('state', json(s.data), 'movements', json(coalesce((select json_group_array(json(m.data))
        from live_cash_movements m where m.shift_id = s.id), '[]'))),
      s.opened_at
    from live_shifts s where ${goes(sql`s.id`)}
    on conflict (id) do update set why = 'compare',
      data = case when live_holds.data is null then excluded.data else live_holds.data end`);
  await db.run(sql`
    insert into live_holds (id, kind, location_id, why, data, opened_at)
    select e.id, 'time', json_extract(e.data, '$.locationId'), 'compare', e.data, e.clocked_in_at
    from live_time_entries e where e.status = 'open' and ${goes(sql`e.id`)}
    on conflict (id) do update set why = 'compare'`);
  const held = (kind: HoldRow['kind']) =>
    sql`select id from live_holds where kind = ${kind} and why = 'compare'`;
  await db.run(sql`delete from live_tickets where order_id in (${held('bill')})`);
  await db.run(sql`delete from live_payments where order_id in (${held('bill')})`);
  await db.run(sql`delete from live_orders where id in (${held('bill')})`);
  await db.run(sql`delete from live_cash_movements where shift_id in (${held('drawer')})`);
  await db.run(sql`delete from live_shifts where id in (${held('drawer')})`);
  await db.run(sql`delete from live_time_entries where id in (${held('time')})`);
}

/** As kept by `setAside`: times of tickets are the table's. */
function keptBill(data: BillHoldData): Bill | null {
  if (!data.bill) return null;
  const iso = (ms: unknown) => (ms === null ? null : new Date(ms as number | string).toISOString());
  return {
    ...data.bill,
    tickets: data.bill.tickets.map((t) => ({
      ...t,
      sentAt: iso(t.sentAt)!,
      doneAt: iso(t.doneAt),
      bumpedAt: iso(t.bumpedAt ?? null),
    })),
  };
}

// ─── what is live ───────────────────────────────────────────────────────────

async function liveBill(db: RelayDb, id: string): Promise<Bill | null> {
  const [row] = await db.select().from(liveOrders).where(eq(liveOrders.id, id));
  if (!row) return null;
  const tickets = await db.select().from(liveTickets).where(eq(liveTickets.orderId, id));
  const payments = await db.select().from(livePayments).where(eq(livePayments.orderId, id));
  return {
    order: row.data as OrderState,
    tickets: tickets.map(ticketState),
    payments: payments.map((p) => ({
      record: p.data as PaymentRecord,
      lines: (p.lines as RefundLineRecord[] | null) ?? [],
    })),
  };
}

/** When something last happened with a bill: reports and the list of closed bills go by it. */
const lastAt = (o: OrderState): Date =>
  new Date(
    Math.max(
      ...[o.openedAt, o.closedAt, ...o.lines.map((l) => l.voidedAt)].map((t) =>
        t ? Date.parse(t) : 0,
      ),
    ),
  );

/** Another bill of this PC is in its way: open at the same table, or with the same number. */
async function inTheWay(db: RelayDb, o: OrderState): Promise<boolean> {
  const [other] = await db
    .select({ id: liveOrders.id })
    .from(liveOrders)
    .where(
      and(
        ne(liveOrders.id, o.id),
        sql`((${liveOrders.locationId} = ${o.locationId} and ${liveOrders.tradingDay} = ${o.tradingDay}
            and ${liveOrders.orderNumber} = ${o.orderNumber})
          or (${o.status} = 'open' and ${liveOrders.status} = 'open' and ${liveOrders.tableId} = ${o.tableId}))`,
      ),
    )
    .limit(1);
  return other !== undefined;
}

/** A bill as Tably has it becomes the live one. False when another bill is in its way here. */
async function putBill(db: RelayDb, { order: taken, tickets, payments }: Bill): Promise<boolean> {
  const order = withBumped(taken, tickets);
  if (await inTheWay(db, order)) return false;
  const row = {
    locationId: order.locationId,
    status: order.status,
    tableId: order.tableId,
    tradingDay: order.tradingDay,
    orderNumber: order.orderNumber,
    version: order.version,
    data: order,
    openedAt: new Date(order.openedAt),
    updatedAt: lastAt(order),
  };
  await db
    .insert(liveOrders)
    .values({ id: order.id, ...row })
    .onConflictDoUpdate({ target: liveOrders.id, set: row });
  await db.delete(liveTickets).where(eq(liveTickets.orderId, order.id));
  for (const k of tickets) {
    const bumpedAt = bumpedAtOf(k);
    const ticket = {
      orderId: k.orderId,
      locationId: k.locationId,
      stationId: k.stationId,
      status: k.status,
      sentAt: new Date(k.sentAt),
      doneAt: k.doneAt ? new Date(k.doneAt) : null,
      bumpedAt: bumpedAt ? new Date(bumpedAt) : null,
      splitFromId: k.splitFromId ?? null,
    };
    await db
      .insert(liveTickets)
      .values({ id: k.id, ...ticket })
      .onConflictDoUpdate({ target: liveTickets.id, set: ticket });
  }
  await db.delete(livePayments).where(eq(livePayments.orderId, order.id));
  for (const { record: p, lines } of payments)
    await db.insert(livePayments).values({
      id: p.id,
      orderId: order.id,
      shiftId: p.shiftId,
      kind: p.kind,
      method: p.method,
      amountMinor: p.amountMinor,
      tipMinor: p.tipMinor,
      data: p,
      lines: p.kind === 'refund' ? lines : null,
      createdAt: new Date(p.createdAt),
    });
  return true;
}

/** A drawer as Tably has it becomes the live one. False when another one is open here. */
async function putDrawer(db: RelayDb, { state: s, movements }: Drawer): Promise<boolean> {
  if (s.status === 'open') {
    const [other] = await db
      .select({ id: liveShifts.id })
      .from(liveShifts)
      .where(and(eq(liveShifts.status, 'open'), ne(liveShifts.id, s.id)));
    if (other) return false;
  }
  const row = { status: s.status, data: s, openedAt: new Date(s.openedAt), updatedAt: new Date() };
  await db
    .insert(liveShifts)
    .values({ id: s.id, ...row })
    .onConflictDoUpdate({ target: liveShifts.id, set: row });
  await db.delete(liveCashMovements).where(eq(liveCashMovements.shiftId, s.id));
  for (const m of movements)
    await db.insert(liveCashMovements).values({
      id: m.id,
      shiftId: s.id,
      kind: m.kind,
      amountMinor: m.amountMinor,
      data: m,
      createdAt: new Date(m.createdAt),
    });
  return true;
}

/** False when the person is clocked in here with another entry. */
async function putTime(db: RelayDb, e: TimeEntryState): Promise<boolean> {
  const status = e.clockedOutAt ? ('closed' as const) : ('open' as const);
  if (status === 'open') {
    const [other] = await db
      .select({ id: liveTimeEntries.id })
      .from(liveTimeEntries)
      .where(
        and(
          eq(liveTimeEntries.membershipId, e.membershipId),
          eq(liveTimeEntries.status, 'open'),
          ne(liveTimeEntries.id, e.id),
        ),
      );
    if (other) return false;
  }
  const row = {
    membershipId: e.membershipId,
    status,
    tradingDay: e.tradingDay,
    data: e,
    clockedInAt: new Date(e.clockedInAt),
    updatedAt: new Date(),
  };
  await db
    .insert(liveTimeEntries)
    .values({ id: e.id, ...row })
    .onConflictDoUpdate({ target: liveTimeEntries.id, set: row });
  return true;
}

/** What the bills have beside them: moves, checked payments, the rate a bill was printed with, and whose online order it was. */
export async function putBeside(
  db: RelayDb,
  t: Pick<RelayTakeover, 'receiptRates' | 'moves' | 'paymentChecks' | 'onlineOrders'>,
): Promise<void> {
  for (const { orderId, ...r } of t.receiptRates ?? []) {
    const data = { currency: r.currency, rateMilli: r.rateMilli, step: r.step };
    await db
      .insert(liveReceiptRates)
      .values({ orderId, data, printedAt: new Date() })
      .onConflictDoUpdate({ target: liveReceiptRates.orderId, set: { data } });
  }
  for (const m of t.moves ?? []) await saveMove(db, m);
  for (const c of t.paymentChecks ?? []) await saveCheck(db, c);
  for (const o of t.onlineOrders ?? []) {
    if (!o.orderId) continue;
    const [live] = await db
      .select({ id: liveOrders.id })
      .from(liveOrders)
      .where(eq(liveOrders.id, o.orderId));
    if (live) await putOnline(db, o.orderId, o);
  }
}

/**
 * An online order somebody accepted before this Relay: as if it had been here, so the kitchen sees whose it is, the till
 * can close it as not collected, and its guest's details go when their time is up (`forgetGuests`, from the day it was placed).
 */
async function putOnline(db: RelayDb, orderId: string, onlineOrder: OnlineOrder): Promise<void> {
  // The lines only make the bill, which is there.
  const data: RelayOnlineAccepted = { onlineOrder, lines: [] };
  const row = {
    orderId,
    status:
      onlineOrder.status === 'not_collected' ? ('not_collected' as const) : ('accepted' as const),
    guestName: onlineOrder.guestName,
    pickupAt: new Date(onlineOrder.pickupAt),
    data,
    updatedAt: new Date(),
  };
  await db
    .insert(liveOnlineOrders)
    .values({
      id: onlineOrder.id,
      ...row,
      claimedByMembershipId: '',
      claimedByName: onlineOrder.decidedByName ?? '',
      claimedByDeviceId: '',
      createdAt: new Date(onlineOrder.createdAt),
    })
    .onConflictDoUpdate({ target: liveOnlineOrders.id, set: row });
}

// ─── comparing ──────────────────────────────────────────────────────────────

const none = { others: false, mine: false, dropped: [] as string[] };

/** Money this PC took or gave back that Tably does not have, unless HQ said to leave it at that. */
const onlyHere = (mine: Bill, theirs: Bill | null, dropped: readonly string[]) =>
  mine.payments.filter(
    ({ record }) =>
      !theirs?.payments.some((p) => p.record.id === record.id) && !dropped.includes(record.id),
  );

const worth = (payments: Bill['payments']) =>
  payments.reduce(
    (n, { record: p }) => n + (p.kind === 'refund' ? -1 : 1) * (p.amountMinor + p.tipMinor),
    0,
  );

function inTably(theirs: Bill | null): HeldBill['tably'] {
  if (!theirs) return null;
  const o = orderOf(
    theirs.order,
    () => null,
    theirs.payments.map((p) => ({ record: p.record, lines: p.lines })),
  );
  return { status: o.status, totalMinor: o.totalMinor, paidMinor: o.paidMinor };
}

const holdRow = async (db: RelayDb, id: string): Promise<HoldRow | null> =>
  (await db.select().from(liveHolds).where(eq(liveHolds.id, id)))[0] ?? null;

async function hold(
  db: RelayDb,
  kind: HoldRow['kind'],
  why: HoldReason,
  r: { id: string; locationId: string; openedAt: string; data: unknown },
): Promise<void> {
  await db
    .insert(liveHolds)
    .values({
      id: r.id,
      kind,
      why,
      locationId: r.locationId,
      data: r.data,
      openedAt: new Date(r.openedAt),
    })
    .onConflictDoUpdate({ target: liveHolds.id, set: { why, data: r.data } });
}

const release = (db: RelayDb, id: string) => db.delete(liveHolds).where(eq(liveHolds.id, id));

/** The kitchen's side of a ticket is the newest of both: a tap does not change the bill's version. */
function newestKitchen(mine: Bill, theirs: Bill): Bill {
  const touched = (b: Bill, t: KitchenTicketState) =>
    Math.max(
      t.doneAt ? Date.parse(t.doneAt) : 0,
      Date.parse(bumpedAtOf(t) ?? '') || 0,
      ...b.order.lines
        .filter((l) => l.ticketId === t.id)
        .map((l) => latestKitchenTime(l.kitchen ?? null)),
    );
  const kept = new Map(
    mine.tickets
      .filter((t) => {
        const other = theirs.tickets.find((x) => x.id === t.id);
        return other && touched(mine, t) >= touched(theirs, other);
      })
      .map((t) => [t.id, t]),
  );
  const line = new Map(mine.order.lines.map((l) => [l.id, l]));
  return {
    ...theirs,
    tickets: theirs.tickets.map((t) => kept.get(t.id) ?? t),
    order: {
      ...theirs.order,
      lines: theirs.order.lines.map((l) =>
        l.ticketId && kept.has(l.ticketId) && line.has(l.id)
          ? { ...l, kitchen: line.get(l.id)!.kitchen }
          : l,
      ),
    },
  };
}

/** What became of one record: `later` = something here is in its way, so it is asked for again. */
type Outcome = 'done' | 'later';

/** One bill, compared: the one Tably has is the live one; what only this PC has stays beside it, and shuts the bill. */
async function settleBill(
  db: RelayDb,
  id: string,
  theirs: Bill | null,
  waits: RelayWaiting | undefined,
  unsent: ReadonlySet<string>,
): Promise<Outcome> {
  const { others, mine: own, dropped } = waits ?? none;
  const held = await holdRow(db, id);
  const kept = held ? keptBill(billIn(held)) : null;
  if (!kept) {
    const live = await liveBill(db, id);
    if (live) return settleRunning(db, live, theirs, waits, unsent, held);
    // Not here at all: another Relay's.
    if (!theirs) return 'done';
    if (!(await putBill(db, theirs))) return 'later';
    if (others)
      await hold(db, 'bill', 'conflict', {
        id,
        locationId: theirs.order.locationId,
        openedAt: theirs.order.openedAt,
        data: { bill: null, hereMinor: 0, tably: inTably(theirs) } satisfies BillHoldData,
      });
    return 'done';
  }
  if (!others && own && held!.why === 'conflict') return 'done';
  const extra = onlyHere(kept, theirs, dropped);
  const dropsIt = !theirs && dropped.includes(id);
  const agrees = theirs !== null && !others && extra.length === 0;
  if (theirs && !(await putBill(db, theirs))) return 'later';
  if (agrees) await release(db, id);
  else
    await hold(db, 'bill', dropsIt && !others ? 'settled' : 'conflict', {
      id,
      locationId: kept.order.locationId,
      openedAt: kept.order.openedAt,
      data: {
        bill: billIn(held!).bill,
        hereMinor: worth(extra),
        tably: inTably(theirs),
      } satisfies BillHoldData,
    });
  return 'done';
}

/** A bill this PC was running with when something else happened to it: on the Relay before it, or in HQ. */
async function settleRunning(
  db: RelayDb,
  live: Bill,
  theirs: Bill | null,
  waits: RelayWaiting | undefined,
  unsent: ReadonlySet<string>,
  held: HoldRow | null,
): Promise<Outcome> {
  const { id, locationId, openedAt } = live.order;
  if (unsent.has(id)) return 'later';
  const { others, mine: own, dropped } = waits ?? none;
  if (!others && (own || !theirs)) return 'done';
  const extra = onlyHere(live, theirs, dropped);
  if (others || extra.length > 0) {
    // Its own stays the live one: the kitchen is cooking from it.
    await hold(db, 'bill', 'conflict', {
      id,
      locationId,
      openedAt,
      data: {
        bill: null,
        hereMinor: worth(extra),
        tably: inTably(theirs),
      } satisfies BillHoldData,
    });
    return 'done';
  }
  const newer = theirs!.order.version >= live.order.version;
  if ((newer || held) && !(await putBill(db, newestKitchen(live, theirs!)))) return 'later';
  if (held) await release(db, id);
  return 'done';
}

async function settleDrawer(
  db: RelayDb,
  id: string,
  theirs: Drawer | null,
  waits: RelayWaiting | undefined,
  unsent: ReadonlySet<string>,
): Promise<Outcome> {
  if (unsent.has(id)) return 'later';
  const { others, mine: own, dropped } = waits ?? none;
  const held = await holdRow(db, id);
  const kept = held?.data as Drawer | null | undefined;
  if (!kept && !theirs) return 'done';
  // One of its own changes waits in HQ for another reason: as before, this PC goes on with its own.
  if (!kept && own && !others) return 'done';
  const extra = (kept?.movements ?? []).filter(
    (m) => !theirs?.movements.some((t) => t.id === m.id) && !dropped.includes(m.id),
  );
  const conflict = others || extra.length > 0 || (!theirs && !dropped.includes(id));
  if (theirs) {
    const [live] = await db
      .select({ data: liveShifts.data })
      .from(liveShifts)
      .where(eq(liveShifts.id, id));
    // While both are on record in HQ, this PC's own movements stay in the drawer it is running.
    if (!(live && others && !kept) && !(await putDrawer(db, theirs))) return 'later';
  }
  const { state } = theirs ?? kept!;
  if (conflict || !theirs)
    await hold(db, 'drawer', conflict ? 'conflict' : 'settled', {
      id,
      locationId: state.locationId,
      openedAt: state.openedAt,
      data: kept ?? null,
    });
  else if (held) await release(db, id);
  return 'done';
}

async function settleTime(
  db: RelayDb,
  id: string,
  theirs: TimeEntryState | null,
  waits: RelayWaiting | undefined,
  unsent: ReadonlySet<string>,
): Promise<Outcome> {
  if (unsent.has(id)) return 'later';
  const { others, mine: own, dropped } = waits ?? none;
  const held = await holdRow(db, id);
  if (!held && (others || own)) return 'done';
  if (theirs) {
    if (!(await putTime(db, theirs))) return 'later';
    if (held && !others) await release(db, id);
  }
  if (held && (others || !theirs))
    await db
      .update(liveHolds)
      .set({ why: dropped.includes(id) && !others ? 'settled' : 'conflict' })
      .where(eq(liveHolds.id, id));
  return 'done';
}

/** Take in what the cloud answered about these records. Returns those that have to be asked for again. */
export async function settle(
  db: RelayDb,
  asked: RelayCompare,
  answer: RelayCompared,
): Promise<string[]> {
  const unsent = await pending(db);
  const waits = new Map(answer.waiting.map((w) => [w.id, w]));
  const later: string[] = [];
  const note = (id: string, outcome: Outcome) => {
    if (outcome === 'later') later.push(id);
  };
  for (const id of asked.shiftIds) {
    const theirs = answer.shifts.find((s) => s.state.id === id) ?? null;
    note(id, await settleDrawer(db, id, theirs, waits.get(id), unsent));
  }
  // Closed ones first: a table or number one of them leaves is free for the next.
  const bills = new Map(answer.orders.map((o) => [o.order.id, o]));
  const ids = [...asked.orderIds].sort(
    (a, b) =>
      Number(bills.get(a)?.order.status === 'open') - Number(bills.get(b)?.order.status === 'open'),
  );
  for (const id of ids)
    note(id, await settleBill(db, id, bills.get(id) ?? null, waits.get(id), unsent));
  for (const id of asked.timeEntryIds) {
    const theirs = answer.timeEntries.find((e) => e.id === id) ?? null;
    note(id, await settleTime(db, id, theirs, waits.get(id), unsent));
  }
  await putBeside(db, answer);
  return later;
}

/** The records set aside that wait to be compared, newest first. */
export async function toCompare(
  db: RelayDb,
  locationId: string,
  without: ReadonlySet<string>,
): Promise<RelayCompare | null> {
  const rows = await db
    .select({ id: liveHolds.id, kind: liveHolds.kind })
    .from(liveHolds)
    .where(and(eq(liveHolds.why, 'compare'), eq(liveHolds.locationId, locationId)))
    .orderBy(desc(liveHolds.openedAt))
    .limit(RELAY_COMPARE_MAX + without.size);
  const ids = (kind: HoldRow['kind']) =>
    rows.filter((r) => r.kind === kind && !without.has(r.id)).map((r) => r.id);
  const asked = {
    orderIds: ids('bill').slice(0, RELAY_COMPARE_MAX),
    shiftIds: ids('drawer').slice(0, RELAY_COMPARE_MAX),
    timeEntryIds: ids('time').slice(0, RELAY_COMPARE_MAX),
  };
  return Object.values(asked).some((list) => list.length > 0) ? asked : null;
}

/**
 * Of what changed elsewhere, the records to ask for: those this PC has, and bills still open that it does not have. A bill set
 * aside and not compared yet is compared anyway.
 */
export async function concerned(db: RelayDb, news: RelayNews): Promise<RelayCompare[]> {
  const has = new Set<string>();
  const ids = news.orders.map((o) => o.id);
  for (let i = 0; i < ids.length; i += 500) {
    const some = ids.slice(i, i + 500);
    for (const r of await db
      .select({ id: liveOrders.id })
      .from(liveOrders)
      .where(inArray(liveOrders.id, some)))
      has.add(r.id);
    for (const r of await db
      .select({ id: liveHolds.id })
      .from(liveHolds)
      .where(and(inArray(liveHolds.id, some), eq(liveHolds.why, 'conflict'))))
      has.add(r.id);
  }
  // Conflicts are asked about each time: HQ may have settled one by booking what came before it.
  const open = await db
    .select({ id: liveHolds.id, kind: liveHolds.kind })
    .from(liveHolds)
    .where(eq(liveHolds.why, 'conflict'));
  const conflicts = (kind: HoldRow['kind']) => open.filter((h) => h.kind === kind).map((h) => h.id);
  const clocked = await db
    .select({ id: liveTimeEntries.id })
    .from(liveTimeEntries)
    .where(eq(liveTimeEntries.status, 'open'));
  const drawers = await db
    .select({ id: liveShifts.id })
    .from(liveShifts)
    .where(eq(liveShifts.status, 'open'));
  const orderIds = [
    ...new Set([
      ...news.orders.filter((o) => o.live || has.has(o.id)).map((o) => o.id),
      ...conflicts('bill'),
    ]),
  ];
  const shiftIds = [
    ...new Set([...news.shiftIds, ...drawers.map((d) => d.id), ...conflicts('drawer')]),
  ];
  const timeEntryIds = [
    ...new Set([...news.timeEntryIds, ...clocked.map((e) => e.id), ...conflicts('time')]),
  ];
  const parts: RelayCompare[] = [];
  for (
    let i = 0;
    i === 0 || [orderIds, shiftIds, timeEntryIds].some((l) => l.length > i);
    i += RELAY_COMPARE_MAX
  )
    parts.push({
      orderIds: orderIds.slice(i, i + RELAY_COMPARE_MAX),
      shiftIds: shiftIds.slice(i, i + RELAY_COMPARE_MAX),
      timeEntryIds: timeEntryIds.slice(i, i + RELAY_COMPARE_MAX),
    });
  return parts;
}

// ─── what the till sees ─────────────────────────────────────────────────────

export const billHeld = (why: HoldReason) => new RelayError(409, holdCode(why), holdMessage(why));

/** Why nothing may be changed or paid on this bill now, or null. */
export async function holdOf(db: RelayDb, orderId: string): Promise<BillHold | null> {
  const row = await holdRow(db, orderId);
  return row?.kind === 'bill' ? { why: row.why, message: holdMessage(row.why) } : null;
}

/** Before any change to a bill. */
export async function assertNotHeld(db: RelayDb, orderId: string): Promise<void> {
  const held = await holdOf(db, orderId);
  if (held) throw billHeld(held.why);
}

/** Before something that does not touch the bill itself: held, and there is nothing of it to work with. */
export async function assertHere(db: RelayDb, orderId: string): Promise<void> {
  const held = await holdOf(db, orderId);
  if (!held) return;
  const [live] = await db
    .select({ id: liveOrders.id })
    .from(liveOrders)
    .where(eq(liveOrders.id, orderId));
  if (!live) throw billHeld(held.why);
}

export async function assertDrawerHere(db: RelayDb, shiftId: string): Promise<void> {
  const row = await holdRow(db, shiftId);
  if (row?.kind !== 'drawer') return;
  const why = row.why === 'compare' ? 'compare' : 'conflict';
  throw new RelayError(409, holdCode(why), drawerHoldMessage(why));
}

/** Before a report over bills closed until then: some of them may not have been compared yet. */
export async function assertCompared(db: RelayDb, until: string): Promise<void> {
  const [row] = await db
    .select({ id: liveHolds.id })
    .from(liveHolds)
    .where(
      and(
        eq(liveHolds.kind, 'bill'),
        eq(liveHolds.why, 'compare'),
        lte(liveHolds.openedAt, new Date(until)),
      ),
    )
    .limit(1);
  if (row) throw new RelayError(409, holdCode('compare'), REPORT_NOT_COMPARED);
}

/** This PC's own bill where Tably has none, or has not been asked: to look at. */
export async function heldBillOf(db: RelayDb, orderId: string): Promise<Bill | null> {
  const row = await holdRow(db, orderId);
  return row?.kind === 'bill' ? keptBill(billIn(row)) : null;
}

export async function heldCount(db: RelayDb, locationId: string): Promise<HeldCount> {
  const rows = await db
    .select({ why: liveHolds.why, n: sql<number>`count(*)` })
    .from(liveHolds)
    .where(and(eq(liveHolds.kind, 'bill'), eq(liveHolds.locationId, locationId)))
    .groupBy(liveHolds.why);
  const of = (why: HoldReason) => Number(rows.find((r) => r.why === why)?.n ?? 0);
  return { compare: of('compare'), conflict: of('conflict') };
}

export async function heldBillsOf(
  db: RelayDb,
  locationId: string,
  tableName: (id: string) => string | null,
): Promise<HeldBills> {
  const waiting = and(
    eq(liveHolds.locationId, locationId),
    inArray(liveHolds.why, ['conflict', 'compare']),
  );
  const rows = await db
    .select()
    .from(liveHolds)
    .where(and(eq(liveHolds.kind, 'bill'), waiting))
    .orderBy(desc(eq(liveHolds.why, 'conflict')), desc(liveHolds.openedAt))
    .limit(100);
  const bills: HeldBill[] = [];
  for (const r of rows) {
    const d = billIn(r);
    const order = d.bill?.order ?? (await liveBill(db, r.id))?.order;
    if (!order) continue;
    bills.push({
      orderId: r.id,
      orderNumber: order.orderNumber,
      tradingDay: order.tradingDay,
      type: order.type,
      tableName: order.tableId ? tableName(order.tableId) : null,
      openedAt: order.openedAt,
      why: r.why,
      message: holdMessage(r.why),
      hereMinor: d.hereMinor,
      tably: d.tably,
    });
  }
  const drawers = await db
    .select()
    .from(liveHolds)
    .where(and(eq(liveHolds.kind, 'drawer'), waiting));
  const comparing = drawers.some(
    (d) => d.why === 'compare' && (d.data as Drawer | null)?.state.status === 'open',
  );
  return {
    bills,
    drawer: drawers.some((d) => d.why === 'conflict')
      ? drawerHoldMessage('conflict')
      : comparing
        ? drawerHoldMessage('compare')
        : null,
  };
}

// ─── guests' details ────────────────────────────────────────────────────────

/** The copies kept here lose a guest's details on the same day as the bill itself (`forgetGuests`). */
export async function forgetHeldGuests(
  db: RelayDb,
  before: Date,
  onlineOrderIds: readonly string[],
): Promise<number> {
  const online = new Set(onlineOrderIds);
  const old = await db
    .select()
    .from(liveHolds)
    .where(
      and(
        eq(liveHolds.kind, 'bill'),
        sql`${liveHolds.openedAt} < ${before.getTime()}`,
        sql`(json_type(${liveHolds.data}, '$.bill.order.delivery') = 'object'
          or ${onlineOrderIds.length ? inArray(liveHolds.id, [...onlineOrderIds]) : sql`0`})`,
      ),
    );
  let forgotten = 0;
  for (const r of old) {
    const data = billIn(r);
    if (!data.bill) continue;
    const { order } = data.bill;
    const clean = online.has(r.id)
      ? {
          ...order,
          note: ANONYMOUS_GUEST_NOTE,
          lines: order.lines.map((l) => ({ ...l, note: null })),
        }
      : withoutGuest(order);
    await db
      .update(liveHolds)
      .set({ data: { ...data, bill: { ...data.bill, order: clean } } })
      .where(eq(liveHolds.id, r.id));
    forgotten += 1;
  }
  return forgotten;
}
