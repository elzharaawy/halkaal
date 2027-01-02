import { schema } from '@tably/db/pg';
import {
  errorResponseSchema,
  isOldDrawer,
  liveShiftsQuerySchema,
  liveShiftsSchema,
  uuidSchema,
  type LiveShifts,
} from '@tably/domain';
import { drawerDay } from '@tably/pos-core';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { closedInHq, hqCloseView, latestCloses } from '../cash/hq-close';
import { withTenant, type Db } from '../db';
import { venueLink } from '../relay/link';
import { scopeOf } from './reports';
import { shiftDto } from './shifts';

const { locations, payments, shifts } = schema;

/**
 * Live shifts (HQ > Operations): the open drawer of every venue and the shifts closed on the days asked for. Drawers are
 * opened and counted on a tablet; `cash-control.ts` closes one from here. It shows an uncounted drawer's expected cash, so
 * it needs `shifts:manage`, the right that already opens the X report; whoever counts blind stays blind.
 */
export const liveShiftRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.get(
    '/businesses/:businessId/live-shifts',
    {
      preHandler: app.requirePermission('shifts:manage'),
      schema: {
        tags: ['shifts'],
        summary: 'Open drawers with their expected cash, and past shifts with their counts',
        security: [{ bearerAuth: [] }],
        params: z.object({ businessId: uuidSchema }),
        querystring: liveShiftsQuerySchema,
        response: {
          200: liveShiftsSchema,
          400: errorResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          404: errorResponseSchema,
        },
      },
    },
    async (req): Promise<LiveShifts> =>
      withTenant(db, req.user.org, async (tx) => {
        const { from, to, offset, limit } = req.query;
        const venues = (await scopeOf(tx, req.user, req.params.businessId, req.query)).filter(
          (l) => l.kind === 'venue',
        );
        const ids = venues.map((v) => v.id);
        if (ids.length === 0)
          return { venues: [], past: [], total: 0, offset, limit, overMinor: 0, shortMinor: 0 };

        const open = await tx
          .select()
          .from(shifts)
          .where(and(inArray(shifts.locationId, ids), eq(shifts.status, 'open')));
        const live: LiveShifts['venues'] = [];
        const now = new Date();
        const closings = await latestCloses(
          tx,
          open.map((s) => s.id),
        );
        for (const v of venues) {
          const row = open.find((s) => s.locationId === v.id);
          const drawer = row ? drawerDay(row.openedAt.toISOString(), v) : null;
          const closing = row ? closings.get(row.id) : undefined;
          live.push({
            id: v.id,
            name: v.name,
            timezone: v.timezone,
            link: await venueLink(tx, v.id),
            shift: row ? await shiftDto(tx, row, true) : null,
            day: drawer?.day ?? null,
            old: isOldDrawer(drawer, now),
            closing: closing ? hqCloseView(closing) : null,
          });
        }

        // A shift belongs to the trading day it closed on, like its takings in the books.
        const closed = and(
          inArray(shifts.locationId, ids),
          eq(shifts.status, 'closed'),
          sql`((${shifts.closedAt} at time zone ${locations.timezone}) - make_interval(hours => ${locations.dayRolloverHour}))::date between ${from} and ${to}`,
        );
        const difference = sql`(${shifts.countedMinor} - ${shifts.expectedMinor})`;
        const [sum] = await tx
          .select({
            n: sql<string>`count(*)`,
            over: sql<string>`coalesce(sum(greatest(${difference}, 0)), 0)`,
            short: sql<string>`coalesce(sum(greatest(-${difference}, 0)), 0)`,
          })
          .from(shifts)
          .innerJoin(locations, eq(locations.id, shifts.locationId))
          .where(closed);
        const past = await tx
          .select({ shift: shifts, name: locations.name, timezone: locations.timezone })
          .from(shifts)
          .innerJoin(locations, eq(locations.id, shifts.locationId))
          .where(closed)
          .orderBy(desc(shifts.closedAt), desc(shifts.id))
          .limit(limit)
          .offset(offset);
        const cash = past.length
          ? await tx
              .select({
                shiftId: payments.shiftId,
                sales: sql<string>`sum(${payments.amountMinor})`,
              })
              .from(payments)
              .where(
                and(
                  inArray(
                    payments.shiftId,
                    past.map((p) => p.shift.id),
                  ),
                  eq(payments.method, 'cash'),
                  eq(payments.kind, 'payment'),
                ),
              )
              .groupBy(payments.shiftId)
          : [];
        const salesOf = new Map(cash.map((c) => [c.shiftId, Number(c.sales)]));
        const reasons = await closedInHq(
          tx,
          past.map((p) => p.shift.id),
        );
        return {
          venues: live,
          past: past.map(({ shift: s, name, timezone }) => ({
            id: s.id,
            locationName: name,
            timezone,
            drawerName: s.drawerName,
            openedAt: s.openedAt.toISOString(),
            openedByName: s.openedByName,
            // The database refuses a closed shift without these.
            closedAt: s.closedAt!.toISOString(),
            closedByName: s.closedByName,
            closeApprovedByName: s.closeApprovedByName,
            openingFloatMinor: s.openingFloatMinor,
            cashSalesMinor: salesOf.get(s.id) ?? 0,
            expectedMinor: s.expectedMinor!,
            countedMinor: s.countedMinor!,
            differenceMinor: s.countedMinor! - s.expectedMinor!,
            hqReason: reasons.get(s.id) ?? null,
          })),
          total: Number(sum?.n ?? 0),
          offset,
          limit,
          overMinor: Number(sum?.over ?? 0),
          shortMinor: Number(sum?.short ?? 0),
        };
      }),
  );
};
