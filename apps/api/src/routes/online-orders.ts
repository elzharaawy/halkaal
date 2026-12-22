import { schema } from '@tably/db/pg';
import {
  errorResponseSchema,
  notCollectedResultSchema,
  notCollectedSchema,
  onlineOrderSchema,
  onlineOrdersListSchema,
  onlinePauseSchema,
  orderSchema,
  rejectOnlineOrderSchema,
  uuidSchema,
} from '@tably/domain';
import { and, desc, eq, gte, inArray, or, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { makeAuthorise } from '../approval';
import type { AuthService } from '../auth/service';
import { canAccessLocation, conflict } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { forbidden, notFound } from '../errors';
import { assertVenue } from '../head-office';
import { expireDue, makePosOrder, staffViews } from '../online/online-orders';
import type { LedgerService } from '../ledger/ledger-service';
import { assertNotRelayOwned } from '../relay/owned';
import { wasteOrder } from '../stock/waste';
import { loadOrders } from './orders';

const { onlineOrders, storefronts, locations, memberships, users, orders, orderLines, payments } =
  schema;

const bearer = [{ bearerAuth: [] }];
const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};

/**
 * Online orders for staff (phase 7 slice 6, pay at pickup): the list, accept (a takeaway POS order sent to the kitchen),
 * reject with a reason, and the pause switch. `pos:use` at the location, like the terminal (plan §8).
 */
export const onlineOrderRoutes: FastifyPluginAsyncZod<{
  db: Db;
  ledger: LedgerService;
  auth: AuthService;
}> = async (app, { db, ledger, auth }) => {
  const authorise = makeAuthorise(auth);
  const usePos = async (req: FastifyRequest) => {
    await app.requireAuth(req);
    if (!req.user.perms.includes('pos:use'))
      throw forbidden('Missing permission pos:use', 'MISSING_PERMISSION');
  };

  async function requireLocation(tx: Tx, req: FastifyRequest, locationId: string) {
    const [loc] = await tx.select().from(locations).where(eq(locations.id, locationId));
    if (!loc || !canAccessLocation(req.user, loc)) throw notFound('Location not found');
    return loc;
  }

  async function lockOnline(tx: Tx, req: FastifyRequest, id: string) {
    const [row] = await tx.select().from(onlineOrders).where(eq(onlineOrders.id, id)).for('update');
    if (!row || !canAccessLocation(req.user, { id: row.locationId, businessId: row.businessId }))
      throw notFound('Online order not found');
    return row;
  }

  async function whoAmI(tx: Tx, membershipId: string): Promise<string> {
    const [row] = await tx
      .select({ name: users.displayName })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.id, membershipId));
    return row?.name ?? 'Staff';
  }

  const listOf = async (tx: Tx, locationId: string) => {
    const now = new Date();
    await expireDue(tx, now, locationId);
    const since = new Date(now.getTime() - 24 * 60 * 60_000);
    const rows = await tx
      .select()
      .from(onlineOrders)
      .where(
        and(
          eq(onlineOrders.locationId, locationId),
          or(eq(onlineOrders.status, 'pending'), gte(onlineOrders.createdAt, since)),
        ),
      )
      .orderBy(desc(onlineOrders.createdAt))
      .limit(200);
    const [sf] = await tx
      .select({ pausedUntil: storefronts.pausedUntil, published: storefronts.published })
      .from(storefronts)
      .where(eq(storefronts.locationId, locationId));
    return {
      orders: await staffViews(tx, rows),
      pausedUntil: sf?.pausedUntil && sf.pausedUntil > now ? sf.pausedUntil.toISOString() : null,
      storefront: !!sf?.published,
    };
  };

  app.get(
    '/locations/:locationId/online-orders',
    {
      preHandler: usePos,
      schema: {
        tags: ['online orders'],
        summary: 'Online orders of the last 24 hours and any still waiting, newest first',
        security: bearer,
        params: z.object({ locationId: uuidSchema }),
        response: { 200: onlineOrdersListSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const loc = await requireLocation(tx, req, req.params.locationId);
        return listOf(tx, loc.id);
      }),
  );

  app.post(
    '/online-orders/:id/accept',
    {
      preHandler: usePos,
      schema: {
        tags: ['online orders'],
        summary: 'Accept an online order: a takeaway order with its lines, sent to the kitchen',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        response: {
          200: z.object({ onlineOrder: onlineOrderSchema, order: orderSchema }),
          ...errors,
        },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const row = await lockOnline(tx, req, req.params.id);
        if (row.status === 'accepted' && row.orderId) {
          // Accepted already (by someone else, or a retry): the same order.
          const [order] = await tx.select().from(orders).where(eq(orders.id, row.orderId));
          return {
            onlineOrder: (await staffViews(tx, [row]))[0]!,
            order: (await loadOrders(tx, [order!]))[0]!,
          };
        }
        if (row.status !== 'pending')
          throw conflict(`This order was ${row.status} already`, 'ONLINE_ORDER_DECIDED');
        const now = new Date();
        if (row.expiresAt <= now)
          throw conflict(
            'Nobody accepted this order in time: it has expired',
            'ONLINE_ORDER_EXPIRED',
          );
        await assertNotRelayOwned(tx, row.locationId);
        await assertVenue(tx, row.locationId);
        const name = await whoAmI(tx, req.user.mid);
        const orderId = await makePosOrder(tx, row, { membershipId: req.user.mid, name }, now);
        const [updated] = await tx
          .update(onlineOrders)
          .set({
            status: 'accepted',
            orderId,
            decidedAt: now,
            decidedByMembershipId: req.user.mid,
            decidedByName: name,
          })
          .where(eq(onlineOrders.id, row.id))
          .returning();
        const [order] = await tx.select().from(orders).where(eq(orders.id, orderId));
        return {
          onlineOrder: (await staffViews(tx, [updated!]))[0]!,
          order: (await loadOrders(tx, [order!]))[0]!,
        };
      }),
  );

  app.post(
    '/online-orders/:id/reject',
    {
      preHandler: usePos,
      schema: {
        tags: ['online orders'],
        summary: 'Reject an online order with a reason the guest sees',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        body: rejectOnlineOrderSchema,
        response: { 200: onlineOrderSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const row = await lockOnline(tx, req, req.params.id);
        if (row.status !== 'pending')
          throw conflict(`This order was ${row.status} already`, 'ONLINE_ORDER_DECIDED');
        const [updated] = await tx
          .update(onlineOrders)
          .set({
            status: 'rejected',
            rejectReason: req.body.reason,
            decidedAt: new Date(),
            decidedByMembershipId: req.user.mid,
            decidedByName: await whoAmI(tx, req.user.mid),
          })
          .where(eq(onlineOrders.id, row.id))
          .returning();
        return (await staffViews(tx, [updated!]))[0]!;
      }),
  );

  app.post(
    '/online-orders/:id/not-collected',
    {
      preHandler: usePos,
      schema: {
        tags: ['online orders'],
        summary:
          'Close an accepted, unpaid online order nobody collected: the order is voided, nothing is sold, the food made is logged as waste',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        body: notCollectedSchema,
        response: { 200: notCollectedResultSchema, ...errors },
      },
    },
    async (req) => {
      // Voiding food already made: `orders:void`, or a manager's PIN on the terminal (like a void).
      const approvedBy = await authorise(req, 'orders:void', req.body.approval);
      return withTenant(db, req.user.org, async (tx) => {
        const row = await lockOnline(tx, req, req.params.id);
        if (row.status === 'not_collected')
          throw conflict('This order was closed as not collected already', 'ONLINE_ORDER_DECIDED');
        if (row.status !== 'accepted' || !row.orderId)
          throw conflict('Only an accepted order can be marked not collected', 'NOT_ACCEPTED');
        await assertNotRelayOwned(tx, row.locationId);
        const [order] = await tx
          .select()
          .from(orders)
          .where(eq(orders.id, row.orderId))
          .for('update');
        if (order!.status === 'paid')
          throw conflict('This order was paid: it was collected', 'ONLINE_ORDER_PAID');
        if (order!.status !== 'open')
          throw conflict('This order was closed at the till already', 'ORDER_CLOSED');
        const [paid] = await tx
          .select({ id: payments.id })
          .from(payments)
          .where(eq(payments.orderId, order!.id))
          .limit(1);
        if (paid)
          throw conflict(
            'Part of this bill is paid: finish or refund it at the till',
            'ONLINE_ORDER_PAID',
          );
        const now = new Date();
        const who = await whoAmI(tx, req.user.mid);
        const reason = req.body.reason;
        const before = (await loadOrders(tx, [order!]))[0]!;
        const note = `Online order #${order!.orderNumber} not collected: ${reason}`;
        // Lines not sent were never made: they go, as on a cancel. Sent lines are voided and stay on record.
        await tx
          .delete(orderLines)
          .where(and(eq(orderLines.orderId, order!.id), eq(orderLines.status, 'pending')));
        await tx
          .update(orderLines)
          .set({
            status: 'void',
            voidReason: `Not collected: ${reason}`.slice(0, 200),
            voidedAt: now,
            voidedByName: who,
            voidApprovedByName: approvedBy,
          })
          .where(and(eq(orderLines.orderId, order!.id), inArray(orderLines.status, ['sent'])));
        await tx
          .update(orders)
          .set({ status: 'void', closedAt: now, version: sql`${orders.version} + 1` })
          .where(eq(orders.id, order!.id));
        const waste = await wasteOrder(tx, ledger, before, {
          reason: 'not_collected',
          note,
          byName: who,
          at: now,
        });
        const [updated] = await tx
          .update(onlineOrders)
          .set({
            status: 'not_collected',
            closedAt: now,
            closedByName: who,
            closedApprovedByName: approvedBy,
            closedReason: reason,
          })
          .where(eq(onlineOrders.id, row.id))
          .returning();
        return { onlineOrder: (await staffViews(tx, [updated!]))[0]!, waste };
      });
    },
  );

  app.post(
    '/locations/:locationId/online-pause',
    {
      preHandler: usePos,
      schema: {
        tags: ['online orders'],
        summary: 'Pause online orders for 15, 30 or 60 minutes (0 takes them again)',
        security: bearer,
        params: z.object({ locationId: uuidSchema }),
        body: onlinePauseSchema,
        response: { 200: onlineOrdersListSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const loc = await requireLocation(tx, req, req.params.locationId);
        const [sf] = await tx
          .update(storefronts)
          .set({
            pausedUntil:
              req.body.minutes === 0 ? null : new Date(Date.now() + req.body.minutes * 60_000),
          })
          .where(eq(storefronts.locationId, loc.id))
          .returning({ id: storefronts.id });
        if (!sf) throw conflict('This location has no storefront', 'NO_STOREFRONT');
        return listOf(tx, loc.id);
      }),
  );
};
