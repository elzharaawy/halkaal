import { schema } from '@tably/db/pg';
import {
  kitchenStateOf,
  minuteLabel,
  tradingDay,
  type KitchenTicket,
  type StationNumbers,
} from '@tably/domain';
import {
  isOff,
  localTime,
  recallItems,
  stationNumbers,
  stillWaits,
  type CountedTicket,
} from '@tably/pos-core';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import type { Tx } from '../db';
import { AppError, notFound } from '../errors';
import { assertNotRelayOwned } from '../relay/owned';
import { kitchenLine, linesOfTickets, lockTicket, saveKitchen, type TicketRow } from './states';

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

/** Recall looks this many finished tickets back for one that was not served yet. */
const RECALL_REACH = 50;

/** The API shape of tickets, with their order context and lines, in two queries. */
export async function loadTickets(tx: Tx, rows: TicketRow[]): Promise<KitchenTicket[]> {
  if (rows.length === 0) return [];
  const orderRows = await tx
    .select({
      id: orders.id,
      orderNumber: orders.orderNumber,
      type: orders.type,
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
        guestName: r.guestName.trim().split(/\s+/)[0] ?? r.guestName,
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
      orderType: o?.type === 'takeaway' ? 'takeaway' : 'dine_in',
      tableName: o?.tableName ?? null,
      serverName: o?.serverName ?? null,
      stationId: t.stationId,
      status: t.status === 'done' ? 'done' : 'new',
      sentAt: t.sentAt.toISOString(),
      doneAt: iso(t.doneAt),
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
  /** Those of them from an earlier trading day. */
  olderTicketIds: string[];
  /** Finished today and not served yet, by `stillWaits`. */
  ready: TicketRow[];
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

  const lines = await linesOfTickets(
    tx,
    [...open, ...finished].map((r) => r.ticket.id),
  );
  const linesByTicket = new Map<string, ReturnType<typeof kitchenLine>[]>();
  for (const l of lines) {
    if (!l.ticketId) continue;
    const list = linesByTicket.get(l.ticketId) ?? [];
    list.push(kitchenLine(l));
    linesByTicket.set(l.ticketId, list);
  }

  const ready = finished
    .filter(({ ticket, order }) =>
      (linesByTicket.get(ticket.id) ?? []).some((l) => {
        const { state, at } = kitchenStateOf(l);
        return (
          !isOff(l) &&
          state === 'ready' &&
          stillWaits({ status: order.status, closedAt: iso(order.closedAt) }, at!)
        );
      }),
    )
    .map((r) => r.ticket);

  const tickets = await loadTickets(
    tx,
    open.map((r) => r.ticket),
  );

  const numbers = stationNumbers(
    stations,
    [...open, ...finished].map(({ ticket: t, order }): CountedTicket => ({
      stationId: t.stationId,
      status: t.status as CountedTicket['status'],
      sentAt: t.sentAt.toISOString(),
      doneAt: iso(t.doneAt),
      order,
      lines: linesByTicket.get(t.id) ?? [],
    })),
    day,
    now,
  );

  return {
    location: loc,
    day,
    courseNames: loc.courseNames,
    stations,
    tickets,
    olderTicketIds: open.filter((r) => r.order.tradingDay !== day).map((r) => r.ticket.id),
    ready,
    doneToday: pace?.done ?? 0,
    averageTicketSeconds: pace?.avg ?? null,
    numbers,
  };
}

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

/** Bring back the ticket finished last at a location without a Relay: what the last tap or bump made ready goes back. */
export async function recallLatestTicket(tx: Tx, locationId: string): Promise<KitchenTicket> {
  await assertNotRelayOwned(tx, locationId);
  const last = await tx
    .select({ id: kitchenTickets.id })
    .from(kitchenTickets)
    .innerJoin(orders, eq(orders.id, kitchenTickets.orderId))
    .where(
      and(
        eq(kitchenTickets.locationId, locationId),
        eq(kitchenTickets.status, 'done'),
        isNotNull(kitchenTickets.doneAt),
        ne(orders.status, 'void'),
      ),
    )
    .orderBy(desc(kitchenTickets.doneAt), desc(kitchenTickets.id))
    .limit(RECALL_REACH);
  for (const { id } of last) {
    const lines = (await linesOfTickets(tx, [id])).map(kitchenLine);
    // Served already: the one before it.
    if (!recallItems({ doneAt: null }, lines)) continue;
    const ticket = await lockTicket(tx, locationId, id);
    if (ticket.status !== 'done') continue;
    const back = recallItems(
      { doneAt: iso(ticket.doneAt) },
      (await linesOfTickets(tx, [id])).map(kitchenLine),
    );
    if (!back) continue;
    await saveKitchen(tx, back);
    const [updated] = await tx
      .update(kitchenTickets)
      .set({ status: 'new', doneAt: null })
      .where(eq(kitchenTickets.id, id))
      .returning();
    return (await loadTickets(tx, [updated!]))[0]!;
  }
  throw new AppError(404, 'NOTHING_TO_RECALL', 'No bumped ticket to bring back');
}
