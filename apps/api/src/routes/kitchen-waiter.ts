import { schema } from '@tably/db/pg';
import {
  errorResponseSchema,
  keepItemSchema,
  kitchenAlertsSchema,
  orderSchema,
  serveItemsSchema,
  tradingDay,
  uuidSchema,
  type Order,
} from '@tably/domain';
import { keepItem, kitchenAlertsOf, serveItems, type KitchenChanges } from '@tably/pos-core';
import { asc, eq } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { canAccessLocation, conflict } from '../authz';
import { withTenant, type Db } from '../db';
import { forbidden, notFound } from '../errors';
import { alertOrders, kitchenLine, saveKitchen } from '../kitchen/states';
import { memberName } from '../orders/moves';
import { assertNotRelayOwned } from '../relay/owned';
import { loadOrders } from './orders';

const { locations, orderLines, orders } = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
type LineRow = typeof orderLines.$inferSelect;

/**
 * What the waiter sees of the kitchen and says back (docs/phase-10-plan.md, part 4). None of it changes the bill, so none of
 * it raises its version, and all of it is open to everybody on a colleague's protected bill.
 */
export const kitchenWaiterRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const usePos = async (req: FastifyRequest) => {
    await app.requireAuth(req);
    if (!req.user.perms.includes('pos:use'))
      throw forbidden('Missing permission pos:use', 'MISSING_PERMISSION');
  };

  app.get(
    '/locations/:locationId/kitchen-alerts',
    {
      preHandler: usePos,
      schema: {
        tags: ['orders'],
        summary: 'Food that is ready and not served, and what the kitchen says it cannot make',
        security: bearer,
        params: z.object({ locationId: uuidSchema }),
        response: { 200: kitchenAlertsSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const [loc] = await tx
          .select()
          .from(locations)
          .where(eq(locations.id, req.params.locationId));
        if (!loc) throw notFound('Location not found');
        if (!canAccessLocation(req.user, loc))
          throw forbidden('That location is outside your access', 'OUT_OF_SCOPE');
        const now = new Date();
        const day = tradingDay(now, loc.timezone, loc.dayRolloverHour);
        return {
          now: now.toISOString(),
          signedInAt: new Date((req.user.iat ?? 0) * 1000).toISOString(),
          bills: kitchenAlertsOf(await alertOrders(tx, loc.id, day)),
          // Only a Relay prints for the kitchen.
          failedPrints: null,
        };
      }),
  );

  /** Something said about items of a bill, which stays what it is. */
  async function say(
    req: FastifyRequest,
    orderId: string,
    change: (lines: LineRow[], by: string, now: string) => KitchenChanges,
  ): Promise<Order> {
    return withTenant(db, req.user.org, async (tx) => {
      const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for('update');
      if (!order) throw notFound('Order not found');
      if (!canAccessLocation(req.user, { id: order.locationId, businessId: order.businessId }))
        throw forbidden('That order is outside your access', 'OUT_OF_SCOPE');
      await assertNotRelayOwned(tx, order.locationId);
      if (order.status === 'void') throw conflict('This order is closed', 'ORDER_CLOSED');
      const lines = await tx
        .select()
        .from(orderLines)
        .where(eq(orderLines.orderId, order.id))
        .orderBy(asc(orderLines.id));
      await saveKitchen(
        tx,
        change(lines, await memberName(tx, req.user.mid), new Date().toISOString()),
      );
      return (await loadOrders(tx, [order]))[0]!;
    });
  }

  app.post(
    '/orders/:id/served',
    {
      preHandler: usePos,
      schema: {
        tags: ['orders'],
        summary:
          'Mark ready items as served (all of them without `lineIds`), or take that back. The bill and its version do not change.',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        body: serveItemsSchema,
        response: { 200: orderSchema, ...errors },
      },
    },
    async (req) =>
      say(req, req.params.id, (lines, by, now) => {
        const known = new Set(lines.map((l) => l.id));
        if (req.body.lineIds?.some((id) => !known.has(id))) throw notFound('Line not found');
        return serveItems(lines.map(kitchenLine), req.body, by, now);
      }),
  );

  app.post(
    '/orders/:id/lines/:lineId/keep',
    {
      preHandler: usePos,
      schema: {
        tags: ['orders'],
        summary:
          'Answer the kitchen, which cannot make this item: keep it. The bill does not change.',
        security: bearer,
        params: z.object({ id: uuidSchema, lineId: uuidSchema }),
        body: keepItemSchema,
        response: { 200: orderSchema, ...errors },
      },
    },
    async (req) =>
      say(req, req.params.id, (lines, by, now) => {
        const line = lines.find((l) => l.id === req.params.lineId);
        if (!line) throw notFound('Line not found');
        const kitchen = keepItem(kitchenLine(line), req.body.askId, by, now);
        return new Map(kitchen ? [[line.id, kitchen]] : []);
      }),
  );
};
