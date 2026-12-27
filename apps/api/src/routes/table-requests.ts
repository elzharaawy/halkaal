import { schema } from '@tably/db/pg';
import {
  acceptTableRequestSchema,
  errorResponseSchema,
  orderSchema,
  rejectTableRequestSchema,
  tablePauseSchema,
  tableRequestSchema,
  tableRequestsListSchema,
  uuidSchema,
} from '@tably/domain';
import { eq } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { canAccessLocation, conflict } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { forbidden, notFound } from '../errors';
import { assertVenue } from '../head-office';
import {
  assertAnswerable,
  pauseTableOrders,
  putOnBill,
  staffTableRequests,
  tableRequestList,
  type TableRequestRow,
} from '../online/table-requests';
import { assertNotRelayOwned } from '../relay/owned';
import { loadOrders } from './orders';

const { tableRequests, locations, memberships, users, orders } = schema;

const bearer = [{ bearerAuth: [] }];
const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};

/**
 * Orders from the table for waiters (docs/phase-8-plan.md §10): the list, accept (on the table's bill and to the kitchen), reject
 * with a reason the guests see, and the pause. `tables:answer` at the location. At a Relay location its Relay answers.
 */
export const tableRequestRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  /** A waiter's PIN session on a tablet, or somebody signed in to HQ. */
  const answer = async (req: FastifyRequest) => {
    await app.requireAuth(req);
    if (!req.user.perms.includes('tables:answer'))
      throw forbidden('Missing permission tables:answer', 'MISSING_PERMISSION');
  };

  async function requireLocation(tx: Tx, req: FastifyRequest, locationId: string) {
    const [loc] = await tx.select().from(locations).where(eq(locations.id, locationId));
    if (!loc || !canAccessLocation(req.user, loc)) throw notFound('Location not found');
    return loc;
  }

  async function lockRequest(tx: Tx, req: FastifyRequest, id: string): Promise<TableRequestRow> {
    const [row] = await tx
      .select()
      .from(tableRequests)
      .where(eq(tableRequests.id, id))
      .for('update');
    if (!row || !canAccessLocation(req.user, { id: row.locationId, businessId: row.businessId }))
      throw notFound('Order from the table not found');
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

  app.get(
    '/locations/:locationId/table-requests',
    {
      preHandler: answer,
      config: { feature: 'storefront' },
      schema: {
        tags: ['table orders'],
        summary: 'Orders guests sent from their tables: the last 24 hours and any still waiting',
        security: bearer,
        params: z.object({ locationId: uuidSchema }),
        response: { 200: tableRequestsListSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const loc = await requireLocation(tx, req, req.params.locationId);
        return tableRequestList(tx, loc.id);
      }),
  );

  app.post(
    '/table-requests/:id/accept',
    {
      preHandler: answer,
      schema: {
        tags: ['table orders'],
        summary: "Accept an order from the table: on the table's bill and to the kitchen, once",
        security: bearer,
        params: z.object({ id: uuidSchema }),
        body: acceptTableRequestSchema,
        response: { 200: z.object({ request: tableRequestSchema, order: orderSchema }), ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        let row = await lockRequest(tx, req, req.params.id);
        // Accepted already, by somebody else or a retry: the same bill.
        if (row.status !== 'accepted' || !row.orderId) {
          const now = new Date();
          assertAnswerable(row, now);
          await assertNotRelayOwned(tx, row.locationId);
          await assertVenue(tx, row.locationId);
          const who = { membershipId: req.user.mid, name: await whoAmI(tx, req.user.mid) };
          const orderId = await putOnBill(tx, row, who, req.body.covers, now);
          const [updated] = await tx
            .update(tableRequests)
            .set({
              status: 'accepted',
              orderId,
              decidedAt: now,
              decidedByMembershipId: who.membershipId,
              decidedByName: who.name,
            })
            .where(eq(tableRequests.id, row.id))
            .returning();
          row = updated!;
        }
        const [order] = await tx.select().from(orders).where(eq(orders.id, row.orderId!));
        return {
          request: (await staffTableRequests(tx, [row]))[0]!,
          order: (await loadOrders(tx, [order!]))[0]!,
        };
      }),
  );

  app.post(
    '/table-requests/:id/reject',
    {
      preHandler: answer,
      schema: {
        tags: ['table orders'],
        summary: 'Do not accept an order from the table, with a reason the guests see',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        body: rejectTableRequestSchema,
        response: { 200: tableRequestSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const row = await lockRequest(tx, req, req.params.id);
        const now = new Date();
        assertAnswerable(row, now);
        await assertNotRelayOwned(tx, row.locationId);
        const [updated] = await tx
          .update(tableRequests)
          .set({
            status: 'rejected',
            rejectReason: req.body.reason,
            decidedAt: now,
            decidedByMembershipId: req.user.mid,
            decidedByName: await whoAmI(tx, req.user.mid),
          })
          .where(eq(tableRequests.id, row.id))
          .returning();
        return (await staffTableRequests(tx, [updated!]))[0]!;
      }),
  );

  app.post(
    '/locations/:locationId/table-pause',
    {
      preHandler: answer,
      config: { feature: 'storefront' },
      schema: {
        tags: ['table orders'],
        summary: 'Pause orders from the table for 15, 30 or 60 minutes (0 takes them again)',
        security: bearer,
        params: z.object({ locationId: uuidSchema }),
        body: tablePauseSchema,
        response: { 200: tableRequestsListSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const loc = await requireLocation(tx, req, req.params.locationId);
        if (!(await pauseTableOrders(tx, loc.id, req.body.minutes)))
          throw conflict('This location has no storefront', 'NO_STOREFRONT');
        return tableRequestList(tx, loc.id);
      }),
  );
};
