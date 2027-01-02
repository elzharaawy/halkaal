import { schema } from '@tably/db/pg';
import {
  BUMP_WAIT_HOURS,
  guestFirstName,
  kitchenStateOf,
  minuteLabel,
  tradingDay,
  type KitchenTicket,
  type StationNumbers,
} from '@tably/domain';
import {
  canRecall,
  isOff,
  localTime,
  stationNumbers,
  stillWaits,
  waitsForBump,
  type CountedTicket,
  type KitchenLineRecord,
  type KitchenTicketTimes,
} from '@tably/pos-core';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { Tx } from '../db';
import { AppError, notFound } from '../errors';
import { assertNotRelayOwned } from '../relay/owned';
import { kitchenLine, linesOfTickets, lockTicket, type TicketRow } from './states';

const {
  businesses,
  diningTables,
  kitchenStations,
  kitchenTickets,
  locations,
  onlineOrders,
  orderLines,
  orders,
} = schema;

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** Recall looks this many bumped tickets back for one that was not served yet. */
const RECALL_REACH = 50;

/** The API shape of tickets, with their order context and lines, in two queries. */
export async function loadTickets(tx: Tx, rows: TicketRow[]): Promise<KitchenTicket[]> {
  if (rows.length === 0) return [];
  const orderRows = await tx
    .select({
      id: orders.id,
      orderNumber: orders.orderNumber,
      type: orders.type,
      delivery: orders.delivery,
      serverName: sql<string>`coalesce(${orders.serverName}, ${orders.openedByName})`,
      tableName: diningTables.name,
    })
    .from(orders)
    .leftJoin(diningTables, eq(diningTables.id, orders.tableId))
    .where(
      inArray(
        orders.id,
        rows.map((r) => r.orderId),
      ),
    );
  const order = new Map(orderRows.map((o) => [o.id, o]));
  // Online orders (pay at pickup): the guest's first name and the pickup time at the location.
  const onlineRows = await tx
    .select({
      orderId: onlineOrders.orderId,
      guestName: onlineOrders.guestName,
      pickupAt: onlineOrders.pickupAt,
      timezone: locations.timezone,
    })
    .from(onlineOrders)
    .innerJoin(locations, eq(locations.id, onlineOrders.locationId))
    .where(
      inArray(
        onlineOrders.orderId,
        rows.map((r) => r.orderId),
      ),
    );
  const online = new Map(
    onlineRows.map((r) => [
      r.orderId,
      {
        guestName: guestFirstName(r.guestName),
        pickupAt: r.pickupAt.toISOString(),
        pickupLabel: minuteLabel(localTime(r.pickupAt, r.timezone).minute),
      },
    ]),
  );
  const lineRows = await tx
    .select()
    .from(orderLines)
    .where(
      inArray(
        orderLines.ticketId,
        rows.map((r) => r.id),
      ),
    )
    .orderBy(asc(orderLines.course), asc(orderLines.createdAt), asc(orderLines.id));
  return rows.map((t) => {
    const o = order.get(t.orderId);
    return {
      id: t.id,
      orderId: t.orderId,
      orderNumber: o?.orderNumber ?? 0,
      orderType: (o?.type ?? 'dine_in') as KitchenTicket['orderType'],
      tableName: o?.tableName ?? null,
      serverName: o?.serverName ?? null,
      stationId: t.stationId,
      status: t.status === 'done' ? 'done' : 'new',
      sentAt: t.sentAt.toISOString(),
      doneAt: iso(t.doneAt),
      bumpedAt: iso(t.bumpedAt),
      deliveryName: o?.delivery ? guestFirstName(o.delivery.name) : null,
      online: online.get(t.orderId) ?? null,
      lines: lineRows
        .filter((l) => l.ticketId === t.id)
        .map((l) => ({
          id: l.id,
          name: l.name,
          quantity: l.quantity,
          course: l.course,
          seat: l.seat,
          note: l.note,
          modifiers: l.modifiers.map((m) => m.name),
          status: l.status as KitchenTicket['lines'][number]['status'],
          kitchen: l.kitchen,
        })),
    };
  });
}

export interface KitchenBoardCore {
  now: Date;
  location: {
    id: string;
    name: string;
    businessId: string;
    businessName: string;
    timezone: string;
    dayRolloverHour: number;
  };
  day: string;
  courseNames: string[];
  stations: { id: string; name: string }[];
  tickets: KitchenTicket[];
  /** Finished today and not served yet, by `stillWaits`. */
  ready: TicketRow[];
  /** Finished and still on the kitchen screen, by `waitsForBump`; the oldest first. */
  toBump: TicketRow[];
  /** Those of `tickets` and `toBump` from an earlier trading day. */
  olderTicketIds: string[];
  doneToday: number;
  averageTicketSeconds: number | null;
  numbers: StationNumbers[];
}

const doneOn = (locationId: string, day: string) =>
  and(
    eq(kitchenTickets.locationId, locationId),
    eq(kitchenTickets.status, 'done'),
    // Part of a ticket that moved to another bill was sent, and is counted, once.
    isNull(kitchenTickets.splitFromId),
    eq(orders.tradingDay, day),
  );

/** What the kitchen screen (`/kds/board`) and HQ's kitchen pages (`/locations/:id/kitchen-board`) both show, read once here. */
export async function loadKitchenBoardCore(
  tx: Tx,
  locationId: string,
  now: Date,
): Promise<KitchenBoardCore> {
  const [loc] = await tx
    .select({
      id: locations.id,
      name: locations.name,
      businessId: locations.businessId,
      businessName: businesses.name,
      courseNames: businesses.courseNames,
      timezone: locations.timezone,
      dayRolloverHour: locations.dayRolloverHour,
    })
    .from(locations)
    .innerJoin(businesses, eq(businesses.id, locations.businessId))
    .where(eq(locations.id, locationId));
  if (!loc) throw notFound('Location not found');

  const stations = await tx
    .select({ id: kitchenStations.id, name: kitchenStations.name })
    .from(kitchenStations)
    .where(and(eq(kitchenStations.businessId, loc.businessId), eq(kitchenStations.isActive, true)))
    .orderBy(asc(kitchenStations.sortOrder), asc(kitchenStations.name));

  // Tickets of cancelled orders leave the board; paid orders still need cooking.
  const open = await tx
    .select({
      ticket: kitchenTickets,
      order: { status: orders.status, tradingDay: orders.tradingDay },
    })
    .from(kitchenTickets)
    .innerJoin(orders, eq(orders.id, kitchenTickets.orderId))
    .where(
      and(
        eq(kitchenTickets.locationId, loc.id),
        eq(kitchenTickets.status, 'new'),
        ne(orders.status, 'void'),
      ),
    )
    .orderBy(asc(kitchenTickets.sentAt), asc(kitchenTickets.id));

  const day = tradingDay(now, loc.timezone, loc.dayRolloverHour);
  const [pace] = await tx
    .select({
      // One whose items were all cancelled has no time: the kitchen made nothing.
      done: sql<number>`count(${kitchenTickets.doneAt})::int`,
      avg: sql<
        number | null
      >`round(avg(extract(epoch from ${kitchenTickets.doneAt} - ${kitchenTickets.sentAt})))::int`,
    })
    .from(kitchenTickets)
    .innerJoin(orders, eq(orders.id, kitchenTickets.orderId))
    .where(doneOn(loc.id, day));

  // Finished today, on bills still open or paid before the food was ready: what may wait to be served.
  const finished = await tx
    .select({
      ticket: kitchenTickets,
      order: {
        status: orders.status,
        tradingDay: orders.tradingDay,
        closedAt: orders.closedAt,
      },
    })
    .from(orders)
    .innerJoin(kitchenTickets, eq(kitchenTickets.orderId, orders.id))
    .where(
      and(
        eq(orders.locationId, loc.id),
        eq(orders.tradingDay, day),
        eq(kitchenTickets.status, 'done'),
        or(
          eq(orders.status, 'open'),
          and(eq(orders.status, 'paid'), gt(kitchenTickets.doneAt, orders.closedAt)),
        ),
      ),
    )
    .orderBy(asc(kitchenTickets.doneAt), asc(kitchenTickets.id));

  // Finished and not bumped, also on a bill of last night.
  const unbumped = await tx
    .select({
      ticket: kitchenTickets,
      order: { status: orders.status, tradingDay: orders.tradingDay },
    })
    .from(kitchenTickets)
    .innerJoin(orders, eq(orders.id, kitchenTickets.orderId))
    .where(
      and(
        eq(kitchenTickets.locationId, loc.id),
        eq(kitchenTickets.status, 'done'),
        isNull(kitchenTickets.bumpedAt),
        doneLately(now),
        ne(orders.status, 'void'),
      ),
    )
    .orderBy(asc(kitchenTickets.sentAt), asc(kitchenTickets.id));

  const lines = await linesOfTickets(tx, [
    ...new Set([...open, ...finished, ...unbumped].map((r) => r.ticket.id)),
  ]);
  const linesByTicket = new Map<string, ReturnType<typeof kitchenLine>[]>();
  for (const l of lines) {
    if (!l.ticketId) continue;
    const list = linesByTicket.get(l.ticketId) ?? [];
    list.push(kitchenLine(l));
    linesByTicket.set(l.ticketId, list);
  }

  const ready = finished
    .filter(({ ticket, order }) => waitsForWaiter(order, linesByTicket.get(ticket.id) ?? []))
    .map((r) => r.ticket);

  const toBump = unbumped.filter(({ ticket, order }) =>
    waitsForBump(timesOf(ticket), order, linesByTicket.get(ticket.id) ?? [], now),
  );
  const older = [...open, ...toBump].filter((r) => r.order.tradingDay !== day);

  const tickets = await loadTickets(
    tx,
    open.map((r) => r.ticket),
  );

  const numbers = stationNumbers(
    stations,
    [...open, ...finished, ...toBump.filter((r) => r.order.tradingDay !== day)].map(
      ({ ticket: t, order }): CountedTicket => ({
        ...timesOf(t),
        stationId: t.stationId,
        sentAt: t.sentAt.toISOString(),
        order,
        lines: linesByTicket.get(t.id) ?? [],
      }),
    ),
    day,
    now,
  );

  return {
    now,
    location: loc,
    day,
    courseNames: loc.courseNames,
    stations,
    tickets,
    ready,
    toBump: toBump.map((r) => r.ticket),
    olderTicketIds: older.map((r) => r.ticket.id),
    doneToday: pace?.done ?? 0,
    averageTicketSeconds: pace?.avg ?? null,
    numbers,
  };
}

/** The board as the kitchen screen gets it; HQ's has more around it. */
export const kitchenBoard = async (tx: Tx, core: KitchenBoardCore) => ({
  now: core.now.toISOString(),
  location: {
    id: core.location.id,
    name: core.location.name,
    businessName: core.location.businessName,
    timezone: core.location.timezone,
  },
  courseNames: core.courseNames,
  stations: core.stations,
  tickets: core.tickets,
  toBump: await loadTickets(tx, core.toBump),
  olderTicketIds: core.olderTicketIds,
  doneToday: core.doneToday,
  averageTicketSeconds: core.averageTicketSeconds,
  numbers: core.numbers,
});

/** The average ticket time of a trading day per station, and of tickets without one (HQ's Kitchen stations). */
export async function stationPace(
  tx: Tx,
  { location, day, stations }: Pick<KitchenBoardCore, 'location' | 'day' | 'stations'>,
): Promise<{ stationId: string | null; averageSeconds: number | null }[]> {
  const rows = await tx
    .select({
      stationId: kitchenTickets.stationId,
      done: sql<number>`count(${kitchenTickets.doneAt})::int`,
      seconds: sql<number>`coalesce(sum(extract(epoch from ${kitchenTickets.doneAt} - ${kitchenTickets.sentAt})), 0)::float8`,
    })
    .from(kitchenTickets)
    .innerJoin(orders, eq(orders.id, kitchenTickets.orderId))
    .where(doneOn(location.id, day))
    .groupBy(kitchenTickets.stationId);
  const known = new Set(stations.map((s) => s.id));
  return [...stations.map((s) => s.id), null].map((stationId) => {
    // A station that was removed: its tickets are found with the ones that never had any.
    const mine = rows.filter(
      (r) => (r.stationId && known.has(r.stationId) ? r.stationId : null) === stationId,
    );
    const done = mine.reduce((n, r) => n + r.done, 0);
    const seconds = mine.reduce((n, r) => n + r.seconds, 0);
    return { stationId, averageSeconds: done > 0 ? Math.round(seconds / done) : null };
  });
}

const timesOf = (t: TicketRow): KitchenTicketTimes => ({
  status: t.status as KitchenTicketTimes['status'],
  doneAt: iso(t.doneAt),
  bumpedAt: iso(t.bumpedAt),
});
/** Finished so lately that it may still stand on the kitchen's table. */
const doneLately = (now: Date) =>
  gt(kitchenTickets.doneAt, new Date(now.getTime() - BUMP_WAIT_HOURS * 3_600_000));

/** Something on a finished ticket is ready and nobody served it yet. */
const waitsForWaiter = (
  order: { status: string; closedAt: Date | null },
  lines: readonly KitchenLineRecord[],
): boolean =>
  lines.some((l) => {
    const { state, at } = kitchenStateOf(l);
    return (
      !isOff(l) &&
      state === 'ready' &&
      stillWaits({ status: order.status, closedAt: iso(order.closedAt) }, at!)
    );
  });

/** A venue that only prints its tickets finishes none of them: a Relay gets the newest of thousands, not all. */
const MOST_UNFINISHED = 500;

/**
 * The bills paid before their food was done whose tickets are still on a screen: to make, to bump, or ready for the
 * waiter. A Relay that takes over gets them besides the open bills (`relay/takeover.ts`), or they could only be seen in HQ.
 */
export async function paidInKitchen(tx: Tx, locationId: string, now: Date): Promise<string[]> {
  const ofPaid = (which: SQL | undefined) =>
    tx
      .select({
        ticket: kitchenTickets,
        order: { status: orders.status, closedAt: orders.closedAt },
      })
      .from(kitchenTickets)
      .innerJoin(orders, eq(orders.id, kitchenTickets.orderId))
      .where(and(eq(kitchenTickets.locationId, locationId), eq(orders.status, 'paid'), which))
      .orderBy(desc(kitchenTickets.sentAt), desc(kitchenTickets.id));
  const toMake = await ofPaid(eq(kitchenTickets.status, 'new')).limit(MOST_UNFINISHED);
  const finished = await ofPaid(and(eq(kitchenTickets.status, 'done'), doneLately(now)));
  const lines = (
    await linesOfTickets(
      tx,
      finished.map((r) => r.ticket.id),
    )
  ).map(kitchenLine);
  const waiting = finished.filter(({ ticket, order }) => {
    const mine = lines.filter((l) => l.ticketId === ticket.id);
    return waitsForBump(timesOf(ticket), order, mine, now) || waitsForWaiter(order, mine);
  });
  return [...new Set([...toMake, ...waiting].map((r) => r.ticket.orderId))];
}

/** Bring back the ticket bumped last at a location without a Relay, its items still ready. */
export async function recallLatestTicket(tx: Tx, locationId: string): Promise<KitchenTicket> {
  await assertNotRelayOwned(tx, locationId);
  const now = new Date();
  const last = await tx
    .select({ id: kitchenTickets.id, status: orders.status })
    .from(kitchenTickets)
    .innerJoin(orders, eq(orders.id, kitchenTickets.orderId))
    .where(
      and(
        eq(kitchenTickets.locationId, locationId),
        eq(kitchenTickets.status, 'done'),
        doneLately(now),
        isNotNull(kitchenTickets.bumpedAt),
        ne(orders.status, 'void'),
      ),
    )
    .orderBy(desc(kitchenTickets.bumpedAt), desc(kitchenTickets.id))
    .limit(RECALL_REACH);
  const lines = (
    await linesOfTickets(
      tx,
      last.map((t) => t.id),
    )
  ).map(kitchenLine);
  for (const { id, status } of last) {
    // Served already: the one before it.
    const made = lines.some((l) => l.ticketId === id && kitchenStateOf(l).state === 'ready');
    if (!made) continue;
    const ticket = await lockTicket(tx, locationId, id);
    const held = (await linesOfTickets(tx, [id])).map(kitchenLine);
    if (!canRecall(timesOf(ticket), { status }, held, now)) continue;
    const [back] = await tx
      .update(kitchenTickets)
      .set({ bumpedAt: null })
      .where(eq(kitchenTickets.id, id))
      .returning();
    return (await loadTickets(tx, [back!]))[0]!;
  }
  throw new AppError(404, 'NOTHING_TO_RECALL', 'No bumped ticket to bring back');
}
