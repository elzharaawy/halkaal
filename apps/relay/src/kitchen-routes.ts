import { schema } from '@tably/db/sqlite';
import {
  kitchenItemAvailabilitySchema,
  tradingDay,
  type KitchenBoard,
  type KitchenItem,
  type KitchenTicket,
} from '@tably/domain';
import type { KitchenTicketState, OrderState } from '@tably/pos-core';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { RelayError, type DeviceContext, type RelayAuth } from './auth';
import type { RelayDb } from './db';
import { localAvailability } from './pos-routes';
import type { Store } from './store';

const { liveOrders, liveTickets, itemAvailability } = schema;
type TicketRow = typeof liveTickets.$inferSelect;

const idParam = z.object({ id: z.uuid() });

const stateOf = (t: TicketRow): KitchenTicketState => ({
  id: t.id,
  orderId: t.orderId,
  locationId: t.locationId,
  stationId: t.stationId,
  status: t.status,
  sentAt: t.sentAt.toISOString(),
  doneAt: t.doneAt ? t.doneAt.toISOString() : null,
});

async function ordersOf(db: RelayDb, ids: string[]): Promise<Map<string, OrderState>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select()
    .from(liveOrders)
    .where(inArray(liveOrders.id, [...new Set(ids)]));
  return new Map(rows.map((r) => [r.id, r.data as OrderState]));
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

  function ticketDto(t: TicketRow, order: OrderState | undefined): KitchenTicket {
    const lines = (order?.lines ?? [])
      .filter((l) => l.ticketId === t.id)
      .sort(
        (a, b) =>
          a.course - b.course || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
      );
    return {
      id: t.id,
      orderId: t.orderId,
      orderNumber: order?.orderNumber ?? 0,
      orderType: order?.type === 'takeaway' ? 'takeaway' : 'dine_in',
      tableName: tableName(order?.tableId ?? null),
      serverName: order?.openedByName ?? null,
      stationId: t.stationId,
      status: t.status,
      sentAt: t.sentAt.toISOString(),
      doneAt: t.doneAt ? t.doneAt.toISOString() : null,
      lines: lines.map((l) => ({
        id: l.id,
        name: l.name,
        quantity: l.quantity,
        course: l.course,
        seat: l.seat,
        note: l.note,
        modifiers: l.modifiers.map((m) => m.name),
        status: l.status,
      })),
    };
  }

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
    const day = tradingDay(new Date(), location.timezone, location.dayRolloverHour);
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
      // Tickets of cancelled orders leave the board; paid orders still need cooking.
      const live = (t: TicketRow) => orders.get(t.orderId)?.status !== 'void';
      const today = done.filter((t) => live(t) && orders.get(t.orderId)?.tradingDay === day);
      const seconds = today.map((t) => (t.doneAt!.getTime() - t.sentAt.getTime()) / 1000);
      return {
        location: {
          id: identity.locationId,
          name: location.name,
          businessName: snapshot.business.name,
        },
        courseNames: snapshot.menu.courseNames,
        stations: snapshot.menu.stations,
        tickets: open.filter(live).map((t) => ticketDto(t, orders.get(t.orderId))),
        doneToday: today.length,
        averageTicketSeconds: seconds.length
          ? Math.round(seconds.reduce((s, x) => s + x, 0) / seconds.length)
          : null,
      };
    });
  });

  app.post('/api/v1/kds/tickets/:id/bump', async (req) => {
    const d = await kds(req);
    const parsed = idParam.safeParse(req.params);
    if (!parsed.success) throw new RelayError(404, 'NOT_FOUND', 'Ticket not found');
    const { identity } = auth.venue();
    return store.write(identity, async (w) => {
      const [ticket] = await w.db
        .select()
        .from(liveTickets)
        .where(eq(liveTickets.id, parsed.data.id));
      if (!ticket) throw new RelayError(404, 'NOT_FOUND', 'Ticket not found');
      let row: TicketRow | undefined = ticket;
      // Another screen may already have bumped it: answer with it as it is.
      if (ticket.status === 'new') {
        [row] = await w.db
          .update(liveTickets)
          .set({ status: 'done', doneAt: new Date() })
          .where(eq(liveTickets.id, ticket.id))
          .returning();
        w.emit({
          type: 'ticket.bumped',
          occurredAt: new Date().toISOString(),
          by: { membershipId: null, name: d.name, deviceId: d.deviceId },
          ticket: stateOf(row!),
        });
      }
      return ticketDto(row!, (await ordersOf(w.db, [row!.orderId])).get(row!.orderId));
    });
  });

  app.post('/api/v1/kds/recall', async (req) => {
    const d = await kds(req);
    const { identity } = auth.venue();
    return store.write(identity, async (w) => {
      const done = await w.db
        .select()
        .from(liveTickets)
        .where(eq(liveTickets.status, 'done'))
        .orderBy(desc(liveTickets.doneAt), desc(liveTickets.id));
      const orders = await ordersOf(
        w.db,
        done.map((t) => t.orderId),
      );
      const last = done.find((t) => orders.get(t.orderId)?.status !== 'void');
      if (!last) throw new RelayError(404, 'NOTHING_TO_RECALL', 'No bumped ticket to bring back');
      const [row] = await w.db
        .update(liveTickets)
        .set({ status: 'new', doneAt: null })
        .where(and(eq(liveTickets.id, last.id)))
        .returning();
      w.emit({
        type: 'ticket.recalled',
        occurredAt: new Date().toISOString(),
        by: { membershipId: null, name: d.name, deviceId: d.deviceId },
        ticket: stateOf(row!),
      });
      return ticketDto(row!, orders.get(row!.orderId));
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
      if (!item) throw new RelayError(404, 'NOT_FOUND', 'Item not found');
      const { isAvailable } = body.data;
      await w.db
        .insert(itemAvailability)
        .values({ itemId: item.id, isAvailable, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: itemAvailability.itemId,
          set: { isAvailable, updatedAt: new Date() },
        });
      w.emit({
        type: 'item.availability_set',
        occurredAt: new Date().toISOString(),
        by: { membershipId: null, name: d.name, deviceId: d.deviceId },
        itemId: item.id,
        isAvailable,
      });
      return { ...item, isAvailable };
    });
  });
}
