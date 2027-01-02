import { schema } from '@tably/db/pg';
import {
  errorResponseSchema,
  hqApprovalAlertsSchema,
  uuidSchema,
  type OrderType,
} from '@tably/domain';
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { and2, assertLocationAccess, locationScope } from '../authz';
import { withTenant, type Db } from '../db';
import { notFound } from '../errors';

const { approvalAlerts, locations, memberships, orders, users } = schema;
const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
};

/** Manager PINs given offline that a Relay refused (`approval.refused`): on every HQ page until a manager saw them. */
export const approvalAlertRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  // Everyone who could have approved it: the same permission as giving something free.
  const guard = app.requirePermission('orders:void');

  app.get(
    '/me/approval-alerts',
    {
      preHandler: guard,
      schema: {
        tags: ['hq'],
        summary:
          'Refused offline approvals nobody has seen in HQ yet, oldest first, where I may look',
        security: [{ bearerAuth: [] }],
        response: { 200: hqApprovalAlertsSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const rows = await tx
          .select({
            a: approvalAlerts,
            orderType: orders.type,
            name: locations.name,
            timezone: locations.timezone,
          })
          .from(approvalAlerts)
          .innerJoin(locations, eq(locations.id, approvalAlerts.locationId))
          // Not there while the order is set aside.
          .leftJoin(orders, eq(orders.id, approvalAlerts.orderId))
          .where(and2(locationScope(req.user), isNull(approvalAlerts.seenAt)))
          .orderBy(asc(approvalAlerts.refusedAt))
          .limit(50);
        return {
          alerts: rows.map(({ a, orderType, name, timezone }) => ({
            id: a.id,
            kind: a.kind,
            orderId: a.orderId,
            orderNumber: a.orderNumber,
            tableName: a.tableName,
            orderType: orderType as OrderType | null,
            amountMinor: a.amountMinor,
            what: a.what,
            reason: a.reason,
            staffName: a.staffName,
            managerName: a.managerName,
            refusal: a.refusal,
            occurredAt: a.occurredAt.toISOString(),
            refusedAt: a.refusedAt.toISOString(),
            locationId: a.locationId,
            locationName: name,
            timezone,
          })),
        };
      }),
  );

  app.post(
    '/approval-alerts/:id/seen',
    {
      preHandler: guard,
      // Reading a warning is not a change to the business's data: it works while HQ is read-only.
      config: { readOnlyOk: true },
      schema: {
        tags: ['hq'],
        summary: 'I have seen this refused approval (seeing it again changes nothing)',
        security: [{ bearerAuth: [] }],
        params: z.object({ id: uuidSchema }),
        response: { 204: z.null(), ...errors },
      },
    },
    async (req, reply) => {
      await withTenant(db, req.user.org, async (tx) => {
        const [row] = await tx
          .select({ loc: locations })
          .from(approvalAlerts)
          .innerJoin(locations, eq(locations.id, approvalAlerts.locationId))
          .where(eq(approvalAlerts.id, req.params.id));
        if (!row) throw notFound('Alert not found');
        assertLocationAccess(req.user, row.loc);
        const [me] = await tx
          .select({ name: users.displayName })
          .from(memberships)
          .innerJoin(users, eq(users.id, memberships.userId))
          .where(eq(memberships.id, req.user.mid));
        await tx
          .update(approvalAlerts)
          .set({ seenAt: new Date(), seenByName: me?.name ?? 'A manager' })
          .where(and(eq(approvalAlerts.id, req.params.id), isNull(approvalAlerts.seenAt)));
      });
      return reply.code(204).send(null);
    },
  );
};
