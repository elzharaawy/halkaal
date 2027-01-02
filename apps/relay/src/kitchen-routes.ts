import { schema } from '@tably/db/sqlite';
import {
  bumpTicketSchema,
  cantMakeSchema,
  kitchenItemAvailabilitySchema,
  kitchenStepSchema,
  ticketStepsSchema,
  tradingDay,
  withdrawAskSchema,
  type KitchenBoard,
  type KitchenItem,
  type KitchenTicket,
  type LineKitchen,
} from '@tably/domain';
import {
  askItem,
  canRecall,
  stationNumbers,
  stepItem,
  stepItems,
  waitsForBump,
  withdrawAsk,
  type EventActor,
  type KitchenTicketTimes,
  type OrderState,
  type RelayLine,
} from '@tably/pos-core';
import { and, desc, eq, inArray, isNotNull } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { RelayError, type DeviceContext, type RelayAuth } from './auth';
import type { RelayDb } from './db';
import { bumpTicket, saveItems } from './kitchen-states';
import { localAvailability } from './pos-routes';
import { onlineOf } from './online-routes';
import { parse } from './parse';
import { kitchenTicketOf, ticketState } from './tickets';
import type { Store, Writer } from './store';

const { liveOrders, liveTickets, itemAvailability } = schema;
type TicketRow = typeof liveTickets.$inferSelect;

const idParam = z.object({ id: z.uuid() });
const itemParam = z.object({ id: z.uuid(), lineId: z.uuid() });
const notFound = (message: string) => new RelayError(404, 'NOT_FOUND', message);
const actorOf = (d: DeviceContext): EventActor => ({
  membershipId: null,
  name: d.name,
  deviceId: d.deviceId,
});

const stateOf = ticketState;
const timesOf = (t: TicketRow): KitchenTicketTimes => ({
  status: t.status,
  doneAt: t.doneAt?.toISOString() ?? null,
  bumpedAt: t.bumpedAt?.toISOString() ?? null,
});
const linesOn = (t: TicketRow, order: OrderState) => order.lines.filter((l) => l.ticketId === t.id);

async function ordersOf(db: RelayDb, ids: string[]): Promise<Map<string, OrderState>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select()
    .from(liveOrders)
    .where(inArray(liveOrders.id, [...new Set(ids)]));
  return new Map(rows.map((r) => [r.id, r.data as OrderState]));
}

export async function ticketAndOrder(db: RelayDb, id: string) {
  const [ticket] = await db.select().from(liveTickets).where(eq(liveTickets.id, id));
  const order = ticket && (await ordersOf(db, [ticket.orderId])).get(ticket.orderId);
  if (!ticket || !order) throw notFound('Ticket not found');
  return { ticket, order };
}

/** Bring back the ticket bumped last, its items still ready: on the kitchen screen, or asked for in HQ. */
export async function recallLast(w: Writer, by: EventActor, now: Date) {
  const bumped = await w.db
    .select()
    .from(liveTickets)
    .where(and(eq(liveTickets.status, 'done'), isNotNull(liveTickets.bumpedAt)))
    .orderBy(desc(liveTickets.bumpedAt), desc(liveTickets.id));
  const orders = await ordersOf(
    w.db,
    bumped.map((t) => t.orderId),
  );
  for (const t of bumped) {
    const order = orders.get(t.orderId);
    // Served already: the one before it.
    if (!order || !canRecall(timesOf(t), order, linesOn(t, order), now)) continue;
    const row = { ...t, bumpedAt: null };
    await w.db.update(liveTickets).set({ bumpedAt: null }).where(eq(liveTickets.id, t.id));
    w.emit({
      type: 'ticket.recalled',
      occurredAt: now.toISOString(),
      by,
      ticket: ticketState(row),
      lines: [],
    });
    return { id: t.id, order };
  }
  throw new RelayError(404, 'NOTHING_TO_RECALL', 'No bumped ticket to bring back');
}

/** "86" an item here, or bring it back, and tell the cloud. */
export async function setAvailable(
  w: Writer,
  itemId: string,
  isAvailable: boolean,
  by: EventActor,
): Promise<void> {
  const updatedAt = new Date();
  await w.db
    .insert(itemAvailability)
    .values({ itemId, isAvailable, updatedAt })
    .onConflictDoUpdate({ target: itemAvailability.itemId, set: { isAvailable, updatedAt } });
  w.emit({
    type: 'item.availability_set',
    occurredAt: updatedAt.toISOString(),
    by,
    itemId,
    isAvailable,
  });
}

/** Kitchen display routes on the Relay: the same as the cloud's, from the Relay's live data. */
export function registerKitchenRoutes(
  app: FastifyInstance,
  { auth, store }: { auth: RelayAuth; store: Store },
) {
  const tableName = (id: string | null) =>
    id ? (auth.venue().snapshot.tables.find((t) => t.id === id)?.name ?? null) : null;

  const kds = async (req: FastifyRequest): Promise<DeviceContext> => {
    const d = await auth.device(req);
    if (d.kind !== 'kds')
      throw new RelayError(403, 'NOT_A_KITCHEN_DISPLAY', 'This needs a kitchen display');
    return d;
  };

  const ticketDto = (
    t: TicketRow,
    order: OrderState | undefined,
    online?: { guestName: string; pickupAt: string },
  ): KitchenTicket =>
    kitchenTicketOf(stateOf(t), order, tableName, online, auth.venue().snapshot.location.timezone);

  async function items(db: RelayDb): Promise<KitchenItem[]> {
    const { snapshot } = auth.venue();
    const local = await localAvailability(db);
    return snapshot.menu.categories.flatMap((c) =>
      c.items.map((i) => ({
        id: i.id,
        name: i.name,
        categoryName: c.name,
        isAvailable: local.get(i.id) ?? !snapshot.unavailableItemIds.includes(i.id),
      })),
    );
  }

  app.get('/api/v1/kds/board', async (req): Promise<KitchenBoard> => {
    await kds(req);
    const { identity, snapshot } = auth.venue();
    const { location } = snapshot;
    const now = new Date();
    const day = tradingDay(now, location.timezone, location.dayRolloverHour);
    return store.read(async (db) => {
      const open = await db
        .select()
        .from(liveTickets)
        .where(eq(liveTickets.status, 'new'))
        .orderBy(liveTickets.sentAt, liveTickets.id);
      const done = await db.select().from(liveTickets).where(eq(liveTickets.status, 'done'));
      const orders = await ordersOf(
        db,
        [...open, ...done].map((t) => t.orderId),
      );
      const toBump = done
        .filter((t) => {
          const order = orders.get(t.orderId);
          return order && waitsForBump(timesOf(t), order, linesOn(t, order), now);
        })
        .sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime() || a.id.localeCompare(b.id));
      const online = await onlineOf(
        db,
        [...open, ...toBump].map((t) => t.orderId),
      );
      // Tickets of cancelled orders leave the board; paid orders still need cooking.
      const live = (t: TicketRow) => orders.get(t.orderId)?.status !== 'void';
      // Part of a ticket that moved to another bill was sent, and is counted, once.
      const today = done.filter(
        // One whose items were all cancelled has no time: the kitchen made nothing.
        (t) =>
          live(t) &&
          t.doneAt !== null &&
          t.splitFromId === null &&
          orders.get(t.orderId)?.tradingDay === day,
      );
      const older = (t: TicketRow) => orders.get(t.orderId)?.tradingDay !== day;
      const seconds = today.map((t) => (t.doneAt!.getTime() - t.sentAt.getTime()) / 1000);
      return {
        now: now.toISOString(),
        location: {
          id: identity.locationId,
          name: location.name,
          businessName: snapshot.business.name,
          timezone: location.timezone,
        },
        courseNames: snapshot.menu.courseNames,
        stations: snapshot.menu.stations,
        tickets: open
          .filter(live)
          .map((t) => ticketDto(t, orders.get(t.orderId), online.get(t.orderId))),
        toBump: toBump.map((t) => ticketDto(t, orders.get(t.orderId), online.get(t.orderId))),
        olderTicketIds: [...open.filter(live), ...toBump].filter(older).map((t) => t.id),
        doneToday: today.length,
        averageTicketSeconds: seconds.length
          ? Math.round(seconds.reduce((s, x) => s + x, 0) / seconds.length)
          : null,
        numbers: stationNumbers(
          snapshot.menu.stations,
          [...open, ...done].flatMap((t) => {
            const order = orders.get(t.orderId);
            return order ? [{ ...stateOf(t), order, lines: linesOn(t, order) }] : [];
          }),
          day,
          now,
        ),
      };
    });
  });

  app.post('/api/v1/kds/tickets/:id/bump', async (req) => {
    const d = await kds(req);
    const parsed = idParam.safeParse(req.params);
    if (!parsed.success) throw notFound('Ticket not found');
    // A screen from before the three lanes sends nothing.
    const { ready } = parse(bumpTicketSchema, req.body ?? {});
    const { identity } = auth.venue();
    return store.write(identity, async (w) => {
      const { ticket, order } = await ticketAndOrder(w.db, parsed.data.id);
      const by = actorOf(d);
      const next = await bumpTicket(w, ticket, order, by, new Date(), { onlyReady: ready });
      return show(w, ticket.id, next);
    });
  });

  app.post('/api/v1/kds/tickets/:id/steps', async (req) => {
    const d = await kds(req);
    const { id } = parse(idParam, req.params);
    const { steps } = parse(ticketStepsSchema, req.body);
    return store.write(auth.venue().identity, async (w) => {
      const { ticket, order } = await ticketAndOrder(w.db, id);
      const now = new Date();
      const changes = stepItems(linesOn(ticket, order), steps, now.toISOString());
      return show(w, ticket.id, await saveItems(w, order, changes, actorOf(d), now));
    });
  });

  async function show(w: Writer, ticketId: string, order: OrderState): Promise<KitchenTicket> {
    const [row] = await w.db.select().from(liveTickets).where(eq(liveTickets.id, ticketId));
    return ticketDto(row!, order, (await onlineOf(w.db, [order.id])).get(order.id));
  }

  /** One item of a ticket changes: the answer is the ticket as it then is. `change` gives null when nothing does. */
  async function changeItem(
    req: FastifyRequest,
    change: (line: RelayLine, now: string, d: DeviceContext) => LineKitchen | null,
    /** In the same write, when something changed. */
    also?: (w: Writer, line: RelayLine, d: DeviceContext) => Promise<void>,
  ): Promise<KitchenTicket> {
    const d = await kds(req);
    const { id, lineId } = parse(itemParam, req.params);
    return store.write(auth.venue().identity, async (w) => {
      const { ticket, order } = await ticketAndOrder(w.db, id);
      const line = order.lines.find((l) => l.id === lineId && l.ticketId === ticket.id);
      if (!line) throw notFound('This item moved to another ticket');
      const now = new Date();
      const kitchen = change(line, now.toISOString(), d);
      if (!kitchen) return show(w, ticket.id, order);
      await also?.(w, line, d);
      const next = await saveItems(w, order, new Map([[line.id, kitchen]]), actorOf(d), now);
      return show(w, ticket.id, next);
    });
  }

  app.post('/api/v1/kds/tickets/:id/lines/:lineId/state', async (req) => {
    const step = parse(kitchenStepSchema, req.body);
    return changeItem(req, (line, now) => stepItem(line, step, now));
  });

  app.post('/api/v1/kds/tickets/:id/lines/:lineId/cant-make', async (req) => {
    const b = parse(cantMakeSchema, req.body);
    return changeItem(
      req,
      (line, now, d) => askItem(line, b, d.name, now),
      async (w, { menuItemId }, d) => {
        if (b.soldOut && menuItemId) await setAvailable(w, menuItemId, false, actorOf(d));
      },
    );
  });

  app.post('/api/v1/kds/tickets/:id/lines/:lineId/cant-make/withdraw', async (req) => {
    const { id: askId } = parse(withdrawAskSchema, req.body);
    return changeItem(req, (line, now, d) => withdrawAsk(line, askId, d.name, now));
  });

  app.post('/api/v1/kds/recall', async (req) => {
    const d = await kds(req);
    const { identity } = auth.venue();
    return store.write(identity, async (w) => {
      const { id, order } = await recallLast(w, actorOf(d), new Date());
      return show(w, id, order);
    });
  });

  app.get('/api/v1/kds/items', async (req) => {
    await kds(req);
    return { items: await store.read(items) };
  });

  app.put('/api/v1/kds/items/:id/availability', async (req) => {
    const d = await kds(req);
    const parsed = idParam.safeParse(req.params);
    const body = kitchenItemAvailabilitySchema.safeParse(req.body);
    if (!body.success)
      throw new RelayError(400, 'VALIDATION_ERROR', 'Request is invalid', body.error.issues);
    const { identity } = auth.venue();
    return store.write(identity, async (w) => {
      const item = parsed.success
        ? (await items(w.db)).find((i) => i.id === parsed.data.id)
        : undefined;
      if (!item) throw notFound('Item not found');
      const { isAvailable } = body.data;
      await setAvailable(w, item.id, isAvailable, actorOf(d));
      return { ...item, isAvailable };
    });
  });
}
