import { schema } from '@tably/db/pg';
import {
  addDays,
  CLOSING_RECENT_DAYS,
  closingsQuerySchema,
  closingsSchema,
  errorResponseSchema,
  startClosingSchema,
  startedClosingSchema,
  uuidSchema,
  type ClosingPlace,
  type Closings,
  type StoragePlaceKind,
} from '@tably/domain';
import { and, eq, gte, ne, or, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertLocationAccess, conflict, isUniqueViolation } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { AppError, notFound } from '../errors';
import { assertVenue } from '../head-office';
import { closingRefusals, countedEveryDay, salesMissing, venueDay } from '../stock/closings';
import { chosenPlace } from '../stock/places';

const {
  kitchenStations,
  locations,
  memberships,
  stationPlaces,
  stockCountLines,
  stockCounts,
  storagePlaces,
  users,
} = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const locationParam = z.object({ locationId: uuidSchema });

/** Daily closing (docs/phase-8-plan.md §8). A closing is counted, posted and cancelled through the stock count's own routes. */
export const stockClosingRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const closing = app.requirePermission('inventory:closing');

  async function venueOf(tx: Tx, req: FastifyRequest, locationId: string) {
    const [loc] = await tx.select().from(locations).where(eq(locations.id, locationId));
    if (!loc) throw notFound('Location not found');
    assertLocationAccess(req.user, loc);
    await assertVenue(tx, loc.id);
    return loc;
  }

  app.get(
    '/locations/:locationId/closings',
    {
      preHandler: closing,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'The daily closings of a venue: the places of one day, and the last two weeks',
        security: [{ bearerAuth: [] }],
        params: locationParam,
        querystring: closingsQuerySchema,
        response: { 200: closingsSchema, ...errors },
      },
    },
    async (req): Promise<Closings> =>
      withTenant(db, req.user.org, async (tx) => {
        const loc = await venueOf(tx, req, req.params.locationId);
        const today = venueDay(loc, new Date());
        const day = req.query.day ?? today;
        const since = addDays(today, 1 - CLOSING_RECENT_DAYS);
        const places = await tx
          .select()
          .from(storagePlaces)
          .where(eq(storagePlaces.locationId, loc.id))
          .orderBy(sql`lower(${storagePlaces.name})`);
        const stations = await tx
          .select({ placeId: stationPlaces.placeId, name: kitchenStations.name })
          .from(stationPlaces)
          .innerJoin(kitchenStations, eq(kitchenStations.id, stationPlaces.stationId))
          .where(and(eq(stationPlaces.locationId, loc.id), eq(kitchenStations.isActive, true)))
          .orderBy(sql`lower(${kitchenStations.name})`);
        const taken = new Set(stations.map((s) => s.placeId));
        const rows = await tx
          .select({
            count: stockCounts,
            net: sql<string>`coalesce(sum(${stockCountLines.adjustmentValueMinor}), 0)`,
            by: sql<
              string[]
            >`coalesce(array_agg(distinct ${stockCountLines.countedByName}) filter (where ${stockCountLines.countedByName} is not null), '{}')`,
          })
          .from(stockCounts)
          .leftJoin(stockCountLines, eq(stockCountLines.countId, stockCounts.id))
          .where(
            and(
              eq(stockCounts.locationId, loc.id),
              ne(stockCounts.status, 'cancelled'),
              or(eq(stockCounts.closingDay, day), gte(stockCounts.closingDay, since)),
            ),
          )
          .groupBy(stockCounts.id);
        const everyDay = places.filter((p) => p.isActive && countedEveryDay(p, taken));
        const refusals = await closingRefusals(
          tx,
          loc,
          day,
          places.map((p) => p.id),
        );
        const of = (d: string) => rows.filter((r) => r.count.closingDay === d);
        const list = places
          .map((p): ClosingPlace & { shown: boolean } => {
            const r = of(day).find((c) => c.count.placeId === p.id);
            const refusal = r ? undefined : refusals.get(p.id);
            return {
              // an archived place keeps the closings it had
              shown: p.isActive || r !== undefined,
              placeId: p.id,
              name: p.name,
              kind: p.kind as StoragePlaceKind,
              stations: stations.filter((s) => s.placeId === p.id).map((s) => s.name),
              everyDay: everyDay.includes(p),
              closing: r
                ? {
                    id: r.count.id,
                    status: r.count.status as 'open' | 'counted' | 'posted',
                    countedBy: r.by,
                    submittedAt: r.count.submittedAt?.toISOString() ?? null,
                    postedByName: r.count.postedByName,
                    postedAt: r.count.postedAt?.toISOString() ?? null,
                    differenceMinor: r.count.status === 'posted' ? Number(r.net) : null,
                    salesMayBeMissing: r.count.salesMayBeMissing,
                  }
                : null,
              refusal: refusal
                ? { code: refusal.code, message: refusal.message, countId: refusal.countId }
                : null,
            };
          })
          .filter((p) => p.shown)
          .sort((a, b) => Number(b.everyDay) - Number(a.everyDay))
          .map(({ shown: _, ...p }) => p);
        return {
          locationId: loc.id,
          today,
          day,
          places: list,
          recent: Array.from({ length: CLOSING_RECENT_DAYS }, (_, i) => {
            const d = addDays(today, -i);
            const posted = of(d).filter((r) => r.count.status === 'posted');
            return {
              day: d,
              posted: posted.filter((r) => everyDay.some((p) => p.id === r.count.placeId)).length,
              of: everyDay.length,
              differenceMinor: posted.reduce((s, r) => s + Number(r.net), 0),
            };
          }),
          salesMissing: await salesMissing(tx, loc),
        };
      }),
  );

  app.post(
    '/locations/:locationId/closings',
    {
      preHandler: closing,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary:
          "Start the closing of a place for a trading day; answers the day's closing when there is one, also a posted one",
        security: [{ bearerAuth: [] }],
        params: locationParam,
        body: startClosingSchema,
        response: { 200: startedClosingSchema, 201: startedClosingSchema, ...errors },
      },
    },
    async (req, reply) => {
      const { created, row } = await withTenant(db, req.user.org, async (tx) => {
        const loc = await venueOf(tx, req, req.params.locationId);
        const { placeId, day } = req.body;
        const there = async () =>
          (
            await tx
              .select()
              .from(stockCounts)
              .where(
                and(
                  eq(stockCounts.locationId, loc.id),
                  eq(stockCounts.placeId, placeId),
                  eq(stockCounts.closingDay, day),
                  ne(stockCounts.status, 'cancelled'),
                ),
              )
          )[0];
        const existing = await there();
        if (existing) return { created: false, row: existing };
        const place = await chosenPlace(tx, loc.id, placeId);
        const refusal = (await closingRefusals(tx, loc, day, [place.id])).get(place.id);
        if (refusal) throw new AppError(refusal.status, refusal.code, refusal.message);
        const [who] = await tx
          .select({ name: users.displayName })
          .from(memberships)
          .innerJoin(users, eq(users.id, memberships.userId))
          .where(eq(memberships.id, req.user.mid));
        try {
          const [made] = await tx.transaction((sp) =>
            sp
              .insert(stockCounts)
              .values({
                orgId: req.user.org,
                businessId: loc.businessId,
                locationId: loc.id,
                placeId: place.id,
                kind: 'regular',
                status: 'open',
                closingDay: day,
                startedByName: who?.name ?? 'Staff',
              })
              .returning(),
          );
          return { created: true, row: made! };
        } catch (err) {
          if (!isUniqueViolation(err)) throw err;
          // somebody else started it at the same moment
          const other = await there();
          if (other) return { created: false, row: other };
          throw conflict('Another count of this place is in progress', 'COUNT_OPEN');
        }
      });
      return reply
        .code(created ? 201 : 200)
        .send({ id: row.id, status: row.status as 'open' | 'counted' | 'posted' });
    },
  );
};
