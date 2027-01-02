import { schema } from '@tably/db/pg';
import {
  DEFAULT_COURSE_NAMES,
  errorResponseSchema,
  liveFloorSchema,
  tradingDay,
  uuidSchema,
  type LiveFloor,
  type LiveFloorTable,
} from '@tably/domain';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertLocationAccess } from '../authz';
import { withTenant, type Db } from '../db';
import { notFound } from '../errors';
import { assertVenue } from '../head-office';
import { venueLink } from '../relay/link';
import { loadOrders } from './orders';
import { tableDto } from './tables';

const { businesses, diningTables, kitchenTickets, locations, orders } = schema;

/**
 * Live floor (HQ > Operations): who sits where, what the kitchen still has of theirs, and who waits for the bill. Only
 * looks; moving a table is `POST /orders/:id/move`. At a Relay location it is what the Relay last sent (`link`).
 */
export const liveFloorRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.get(
    '/locations/:locationId/live-floor',
    {
      preHandler: app.requirePermission('pos:use'),
      schema: {
        tags: ['floor'],
        summary: 'Every table with its open order and how far the kitchen is with it',
        security: [{ bearerAuth: [] }],
        params: z.object({ locationId: uuidSchema }),
        response: {
          200: liveFloorSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          404: errorResponseSchema,
          409: errorResponseSchema,
        },
      },
    },
    async (req): Promise<LiveFloor> =>
      withTenant(db, req.user.org, async (tx) => {
        const [loc] = await tx
          .select()
          .from(locations)
          .where(eq(locations.id, req.params.locationId));
        if (!loc) throw notFound('Location not found');
        assertLocationAccess(req.user, loc);
        await assertVenue(tx, loc.id);
        const [biz] = await tx
          .select({ courseNames: businesses.courseNames })
          .from(businesses)
          .where(eq(businesses.id, loc.businessId));
        const tables = await tx
          .select()
          .from(diningTables)
          .where(eq(diningTables.locationId, loc.id))
          .orderBy(asc(diningTables.area), asc(diningTables.name));
        const rows = await tx
          .select()
          .from(orders)
          .where(
            and(
              eq(orders.locationId, loc.id),
              eq(orders.status, 'open'),
              sql`${orders.tableId} is not null`,
            ),
          );
        const open = await loadOrders(tx, rows);
        const tickets = rows.length
          ? await tx
              .select({ id: kitchenTickets.id, doneAt: kitchenTickets.doneAt })
              .from(kitchenTickets)
              .where(
                and(
                  inArray(
                    kitchenTickets.orderId,
                    rows.map((o) => o.id),
                  ),
                  eq(kitchenTickets.status, 'done'),
                ),
              )
          : [];
        const doneAt = new Map(tickets.map((t) => [t.id, t.doneAt?.toISOString() ?? null]));
        const [turn] = await tx
          .select({
            minutes: sql<
              string | null
            >`round(avg(extract(epoch from ${orders.closedAt} - ${orders.openedAt})) / 60)`,
          })
          .from(orders)
          .where(
            and(
              eq(orders.locationId, loc.id),
              eq(orders.tradingDay, tradingDay(new Date(), loc.timezone, loc.dayRolloverHour)),
              eq(orders.status, 'paid'),
              eq(orders.type, 'dine_in'),
            ),
          );

        const orderAt = (tableId: string): LiveFloorTable['order'] => {
          const o = open.find((x) => x.tableId === tableId);
          if (!o) return null;
          const live = o.lines.filter((l) => l.status !== 'void');
          const sent = live.filter((l) => l.status === 'sent' && l.sentAt);
          const last = sent.reduce<(typeof sent)[number] | null>(
            (a, l) =>
              !a || l.course > a.course || (l.course === a.course && l.sentAt! > a.sentAt!) ? l : a,
            null,
          );
          return {
            id: o.id,
            orderNumber: o.orderNumber,
            version: o.version,
            covers: o.covers,
            totalMinor: o.totalMinor,
            openedAt: o.openedAt,
            openedByName: o.openedByName,
            serverMembershipId: o.serverMembershipId,
            serverName: o.serverName,
            allSent: o.lines.length > 0 && o.pendingCount === 0,
            billRequestedAt: o.billRequestedAt,
            fired: last ? { course: last.course, at: last.sentAt! } : null,
            lines: live.map((l) => {
              // An item can be ready while others of its ticket are not.
              const done = l.ticketId !== null && doneAt.has(l.ticketId);
              const readyAt =
                l.kitchen?.readyAt ?? (done ? (doneAt.get(l.ticketId!) ?? l.sentAt) : null);
              return {
                id: l.id,
                name: l.name,
                quantity: l.quantity,
                course: l.course,
                stage: l.status === 'pending' ? 'held' : readyAt ? 'ready' : 'cooking',
                since: l.status === 'pending' ? null : (readyAt ?? l.sentAt),
              };
            }),
          };
        };
        return {
          tables: tables
            .map((t) => ({
              ...tableDto(t),
              order: orderAt(t.id),
            }))
            // A removed table stays until its bill is closed.
            .filter((t) => t.isActive || t.order),
          courseNames: biz?.courseNames ?? [...DEFAULT_COURSE_NAMES],
          averageTurnMinutes: turn?.minutes == null ? null : Number(turn.minutes),
          link: await venueLink(tx, loc.id),
        };
      }),
  );
};
