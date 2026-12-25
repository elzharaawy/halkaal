import { schema } from '@tably/db/pg';
import {
  errorResponseSchema,
  onlineOrderSchema,
  onlineOrdersListSchema,
  onlinePauseSchema,
  relayOnlineAcceptedSchema,
  relayOnlineAcceptSchema,
  relayOnlineRejectSchema,
  uuidSchema,
} from '@tably/domain';
import { and, eq } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { conflict } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { notFound } from '../errors';
import { onlineList, setPause, staffViews } from '../online/online-orders';

const { onlineOrders, memberships } = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};

/**
 * Online orders at a Relay location (phase 7 slice 7, pay at pickup), for the Relay's signed requests. The cloud keeps
 * deciding (accept once, never after expiry); the Relay makes the POS order, so it is the one writer of the location's
 * live data. `requireRelay` is the Relay plugin's signature check, so these routes share its raw-body parser.
 */
export const relayOnlineRoutes: FastifyPluginAsyncZod<{
  db: Db;
  requireRelay: (req: FastifyRequest) => Promise<void>;
}> = async (app, { db, requireRelay }) => {
  async function lockHere(tx: Tx, req: FastifyRequest, id: string) {
    const [row] = await tx
      .select()
      .from(onlineOrders)
      .where(and(eq(onlineOrders.id, id), eq(onlineOrders.locationId, req.relay!.locationId)))
      .for('update');
    if (!row) throw notFound('Online order not found');
    return row;
  }

  /** The person who decided, if they are staff of this organisation (else just their name is kept). */
  async function memberOrNull(tx: Tx, membershipId: string): Promise<string | null> {
    const [m] = await tx
      .select({ id: memberships.id })
      .from(memberships)
      .where(eq(memberships.id, membershipId));
    return m?.id ?? null;
  }

  app.get(
    '/relay/online-orders',
    {
      preHandler: requireRelay,
      schema: {
        tags: ['relays'],
        summary: "Online orders of the Relay's location: waiting ones and the last day's",
        response: { 200: onlineOrdersListSchema, ...errors },
      },
    },
    async (req) => withTenant(db, req.relay!.orgId, (tx) => onlineList(tx, req.relay!.locationId)),
  );

  app.post(
    '/relay/online-orders/:id/accept',
    {
      preHandler: requireRelay,
      schema: {
        tags: ['relays'],
        summary:
          'Claim an online order for the POS order the Relay will make with `orderId`; the same id again is the same claim',
        params: z.object({ id: uuidSchema }),
        body: relayOnlineAcceptSchema,
        response: { 200: relayOnlineAcceptedSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.relay!.orgId, async (tx) => {
        let row = await lockHere(tx, req, req.params.id);
        const claimedHere = row.relayOrderId === req.body.orderId;
        if (!(row.status === 'accepted' && claimedHere)) {
          if (row.status !== 'pending')
            throw conflict(
              row.status === 'expired'
                ? 'Nobody accepted this order in time: it has expired'
                : `This order was ${row.status.replace('_', ' ')} already`,
              row.status === 'expired' ? 'ONLINE_ORDER_EXPIRED' : 'ONLINE_ORDER_DECIDED',
            );
          const now = new Date();
          // The guest is told it expired once its time is up: it can never be accepted after that.
          if (row.expiresAt <= now)
            throw conflict(
              'Nobody accepted this order in time: it has expired',
              'ONLINE_ORDER_EXPIRED',
            );
          const [claimed] = await tx
            .update(onlineOrders)
            .set({
              status: 'accepted',
              relayOrderId: req.body.orderId,
              decidedAt: now,
              decidedByMembershipId: await memberOrNull(tx, req.body.by.membershipId),
              decidedByName: req.body.by.name,
            })
            .where(eq(onlineOrders.id, row.id))
            .returning();
          row = claimed!;
        }
        return {
          onlineOrder: (await staffViews(tx, [row]))[0]!,
          lines: row.lines.map((l) => ({
            menuItemId: l.menuItemId,
            name: l.name,
            quantity: l.quantity,
            unitPriceMinor: l.unitPriceMinor,
            taxRatePpm: l.taxRatePpm,
            revenueAccountId: l.revenueAccountId,
            stationId: l.stationId,
            note: l.note,
            modifiers: l.modifiers,
          })),
        };
      }),
  );

  app.post(
    '/relay/online-orders/:id/reject',
    {
      preHandler: requireRelay,
      schema: {
        tags: ['relays'],
        summary: 'Reject an online order with a reason the guest sees',
        params: z.object({ id: uuidSchema }),
        body: relayOnlineRejectSchema,
        response: { 200: onlineOrderSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.relay!.orgId, async (tx) => {
        const row = await lockHere(tx, req, req.params.id);
        if (row.status !== 'pending')
          throw conflict(
            `This order was ${row.status.replace('_', ' ')} already`,
            'ONLINE_ORDER_DECIDED',
          );
        const [updated] = await tx
          .update(onlineOrders)
          .set({
            status: 'rejected',
            rejectReason: req.body.reason,
            decidedAt: new Date(),
            decidedByMembershipId: await memberOrNull(tx, req.body.by.membershipId),
            decidedByName: req.body.by.name,
          })
          .where(eq(onlineOrders.id, row.id))
          .returning();
        return (await staffViews(tx, [updated!]))[0]!;
      }),
  );

  app.post(
    '/relay/online-pause',
    {
      preHandler: requireRelay,
      schema: {
        tags: ['relays'],
        summary: 'Pause online orders at the Relay location for 15, 30 or 60 minutes (0 resumes)',
        body: onlinePauseSchema,
        response: { 200: onlineOrdersListSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.relay!.orgId, async (tx) => {
        if (!(await setPause(tx, req.relay!.locationId, req.body.minutes)))
          throw conflict('This location has no storefront', 'NO_STOREFRONT');
        return onlineList(tx, req.relay!.locationId);
      }),
  );
};
