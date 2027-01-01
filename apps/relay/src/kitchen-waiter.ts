import { schema } from '@tably/db/sqlite';
import {
  keepItemSchema,
  serveItemsSchema,
  tradingDay,
  type KitchenAlerts,
  type Order,
} from '@tably/domain';
import {
  keepItem,
  kitchenAlertsOf,
  serveItems,
  waiterOf,
  type EventActor,
  type KitchenChanges,
  type OrderState,
} from '@tably/pos-core';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { RelayError, type RelayAuth, type StaffClaims } from './auth';
import type { RelayDb } from './db';
import { failedPrints } from './failed-prints';
import { saveItems } from './kitchen-states';
import { moneyOf, orderOf } from './money';
import { parse } from './parse';
import { assertHere } from './holds';
import { loadState } from './pos-routes';
import type { PrintService } from './printing';
import type { Store } from './store';

const { liveOnlineOrders, liveOrders } = schema;
const idParam = z.object({ id: z.uuid() });
const lineParam = z.object({ id: z.uuid(), lineId: z.uuid() });
const locationParam = z.object({ locationId: z.uuid() });
const notFound = (message: string) => new RelayError(404, 'NOT_FOUND', message);

/** What the waiter sees of the kitchen and says back, on the Relay: the cloud's paths, rules and answers (phase 10 part 4). */
export function registerKitchenWaiterRoutes(
  app: FastifyInstance,
  { auth, store, printing }: { auth: RelayAuth; store: Store; printing?: PrintService },
) {
  const nameOf = (mid: string) =>
    auth.venue().snapshot.staff.find((m) => m.membershipId === mid)?.displayName ?? 'Staff';
  const tableName = (id: string | null) =>
    auth.venue().snapshot.tables.find((t) => t.id === id)?.name ?? null;
  const actor = (claims: StaffClaims): EventActor => ({
    membershipId: claims.mid,
    name: nameOf(claims.mid),
    deviceId: claims.did,
    hqAt: claims.hq ?? null,
  });

  /** Today's bills, open and paid. */
  async function todays(db: RelayDb): Promise<OrderState[]> {
    const { location } = auth.venue().snapshot;
    const rows = await db
      .select()
      .from(liveOrders)
      .where(
        and(
          eq(
            liveOrders.tradingDay,
            tradingDay(new Date(), location.timezone, location.dayRolloverHour),
          ),
          inArray(liveOrders.status, ['open', 'paid']),
        ),
      );
    return rows.map((r) => r.data as OrderState);
  }

  app.get('/api/v1/locations/:locationId/kitchen-alerts', async (req): Promise<KitchenAlerts> => {
    const claims = await auth.pos(req);
    const { locationId } = parse(locationParam, req.params);
    const venue = auth.venue();
    if (locationId !== venue.identity.locationId)
      throw new RelayError(403, 'OUT_OF_SCOPE', 'That location is outside your access');
    return store.read(async (db) => {
      const orders = await todays(db);
      const online = new Set(
        (await db.select({ id: liveOnlineOrders.orderId }).from(liveOnlineOrders)).map((o) => o.id),
      );
      return {
        now: new Date().toISOString(),
        signedInAt: new Date(claims.iat * 1000).toISOString(),
        bills: kitchenAlertsOf(
          orders.map((o) => ({
            ...o,
            tableName: tableName(o.tableId),
            serverMembershipId: waiterOf(o).membershipId,
            online: online.has(o.id),
          })),
        ),
        failedPrints: (await failedPrints(db, venue, printing?.clock() ?? new Date())).length,
      };
    });
  });

  /** Something said about items of a bill, which stays what it is. */
  async function say(
    req: FastifyRequest,
    orderId: string,
    change: (order: OrderState, by: string, now: string) => KitchenChanges,
  ): Promise<Order> {
    const claims = await auth.pos(req);
    const { identity } = auth.venue();
    return store.write(identity, async (w) => {
      const order = await loadState(w.db, orderId);
      if (!order) await assertHere(w.db, orderId);
      if (!order || order.locationId !== identity.locationId) throw notFound('Order not found');
      if (order.status === 'void')
        throw new RelayError(409, 'ORDER_CLOSED', 'This order is closed');
      const now = new Date();
      const next = await saveItems(
        w,
        order,
        change(order, nameOf(claims.mid), now.toISOString()),
        actor(claims),
        now,
      );
      return orderOf(
        next,
        tableName,
        (await moneyOf(w.db, [order.id])).get(order.id),
        auth.hq.customers.nameOf,
      );
    });
  }

  app.post('/api/v1/orders/:id/served', async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(serveItemsSchema, req.body);
    return say(req, id, (order, by, now) => {
      if (b.lineIds?.some((lineId) => !order.lines.some((l) => l.id === lineId)))
        throw notFound('Line not found');
      return serveItems(order.lines, b, by, now);
    });
  });

  app.post('/api/v1/orders/:id/lines/:lineId/keep', async (req) => {
    const { id, lineId } = parse(lineParam, req.params);
    const { askId } = parse(keepItemSchema, req.body);
    return say(req, id, (order, by, now) => {
      const line = order.lines.find((l) => l.id === lineId);
      if (!line) throw notFound('Line not found');
      const kitchen = keepItem(line, askId, by, now);
      return new Map(kitchen ? [[line.id, kitchen]] : []);
    });
  });
}
