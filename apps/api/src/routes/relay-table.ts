import { schema } from '@tably/db/pg';
import {
  errorResponseSchema,
  relayTableAcceptedSchema,
  relayTableAcceptSchema,
  relayTableRejectSchema,
  tablePauseSchema,
  tableRequestSchema,
  tableRequestsListSchema,
  uuidSchema,
} from '@tably/domain';
import { and, eq } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { conflict } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { notFound } from '../errors';
import {
  assertAnswerable,
  pauseTableOrders,
  staffTableRequests,
  tableRequestList,
} from '../online/table-requests';

const { diningTables, tableRequests, memberships } = schema;
const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};

/**
 * Orders from the table at a Relay location, for the Relay's signed requests: the cloud keeps the request and decides once;
 * the Relay puts the items on its bill, and that change's event names the request (`linkRelayBill`).
 */
export const relayTableRoutes: FastifyPluginAsyncZod<{
  db: Db;
  requireRelay: (req: FastifyRequest) => Promise<void>;
}> = async (app, { db, requireRelay }) => {
  async function lockHere(tx: Tx, req: FastifyRequest, id: string) {
    const [row] = await tx
      .select()
      .from(tableRequests)
      .where(and(eq(tableRequests.id, id), eq(tableRequests.locationId, req.relay!.locationId)))
      .for('update');
    if (!row) throw notFound('Order from the table not found');
    return row;
  }
  /** Who answered, if they are staff of this organisation (else just their name is kept). */
  async function memberOrNull(tx: Tx, id: string): Promise<string | null> {
    const [m] = await tx
      .select({ id: memberships.id })
      .from(memberships)
      .where(eq(memberships.id, id));
    return m?.id ?? null;
  }

  app.get(
    '/relay/table-requests',
    {
      preHandler: requireRelay,
      schema: {
        tags: ['relays'],
        summary: "Orders from the table at the Relay's location: waiting ones and the last day's",
        response: { 200: tableRequestsListSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.relay!.orgId, (tx) => tableRequestList(tx, req.relay!.locationId)),
  );

  app.post(
    '/relay/table-requests/:id/accept',
    {
      preHandler: requireRelay,
      schema: {
        tags: ['relays'],
        summary:
          'Accept an order from the table for the Relay, which puts its lines on the bill; the same claim again is the same answer',
        params: z.object({ id: uuidSchema }),
        body: relayTableAcceptSchema,
        response: { 200: relayTableAcceptedSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.relay!.orgId, async (tx) => {
        let row = await lockHere(tx, req, req.params.id);
        if (row.status !== 'accepted' || row.relayClaimId !== req.body.claimId) {
          const now = new Date();
          assertAnswerable(row, now);
          const [table] = await tx
            .select({ isActive: diningTables.isActive })
            .from(diningTables)
            .where(eq(diningTables.id, row.tableId));
          if (!table?.isActive)
            throw conflict('This table was removed: open an order at another one', 'TABLE_REMOVED');
          const [claimed] = await tx
            .update(tableRequests)
            .set({
              status: 'accepted',
              relayClaimId: req.body.claimId,
              decidedAt: now,
              decidedByMembershipId: await memberOrNull(tx, req.body.by.membershipId),
              decidedByName: req.body.by.name,
            })
            .where(eq(tableRequests.id, row.id))
            .returning();
          row = claimed!;
        }
        return {
          request: (await staffTableRequests(tx, [row]))[0]!,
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
            alcohol: l.alcohol,
          })),
        };
      }),
  );

  app.post(
    '/relay/table-requests/:id/reject',
    {
      preHandler: requireRelay,
      schema: {
        tags: ['relays'],
        summary: 'Do not accept an order from the table, with a reason the guests see',
        params: z.object({ id: uuidSchema }),
        body: relayTableRejectSchema,
        response: { 200: tableRequestSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.relay!.orgId, async (tx) => {
        const row = await lockHere(tx, req, req.params.id);
        const now = new Date();
        assertAnswerable(row, now);
        const [updated] = await tx
          .update(tableRequests)
          .set({
            status: 'rejected',
            rejectReason: req.body.reason,
            decidedAt: now,
            decidedByMembershipId: await memberOrNull(tx, req.body.by.membershipId),
            decidedByName: req.body.by.name,
          })
          .where(eq(tableRequests.id, row.id))
          .returning();
        return (await staffTableRequests(tx, [updated!]))[0]!;
      }),
  );

  app.post(
    '/relay/table-pause',
    {
      preHandler: requireRelay,
      schema: {
        tags: ['relays'],
        summary:
          'Pause orders from the table at the Relay location for 15, 30 or 60 minutes (0 takes them again)',
        body: tablePauseSchema,
        response: { 200: tableRequestsListSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.relay!.orgId, async (tx) => {
        if (!(await pauseTableOrders(tx, req.relay!.locationId, req.body.minutes)))
          throw conflict('This location has no storefront', 'NO_STOREFRONT');
        return tableRequestList(tx, req.relay!.locationId);
      }),
  );
};
