import { schema } from '@tably/db/pg';
import {
  daysBetween,
  errorResponseSchema,
  MAX_REPORT_DAYS,
  previousPeriod,
  reportFavouritesSchema,
  reportKeySchema,
  salesReportSchema,
  salesSummaryQuerySchema,
  uuidSchema,
  type ReportKey,
  type SalesReport,
} from '@tably/domain';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { and2, assertLocationAccess, locationScope } from '../authz';
import { withTenant, type Db } from '../db';
import { AppError, forbidden, notFound } from '../errors';
import { ledgerSales, loadSalesSummary, matchesLedger } from '../reports/sales';

const { locations, reportFavourites } = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];

/**
 * Reports (phase 5 slice 1): the sales summary and the hub's favourites. `reports:read` follows the member's
 * scope: a location manager sees their own location, a business-wide member every location of the business.
 */
export const reportRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const read = app.requirePermission('reports:read');

  app.get(
    '/businesses/:businessId/sales-summary',
    {
      preHandler: read,
      schema: {
        tags: ['reports'],
        summary: 'Sales summary of a range of trading days, with the previous period and the books',
        security: bearer,
        params: z.object({ businessId: uuidSchema }),
        querystring: salesSummaryQuerySchema,
        response: { 200: salesReportSchema, ...errors },
      },
    },
    async (req): Promise<SalesReport> => {
      const { from, to, locationId, compare } = req.query;
      if (from > to) throw new AppError(400, 'BAD_RANGE', 'The range ends before it starts');
      if (daysBetween(from, to).length > MAX_REPORT_DAYS)
        throw new AppError(400, 'RANGE_TOO_LONG', `At most ${MAX_REPORT_DAYS} days at a time`);
      const c = req.user;
      if (c.bid && c.bid !== req.params.businessId)
        throw forbidden('That business is outside your access', 'OUT_OF_SCOPE');

      return withTenant(db, c.org, async (tx) => {
        const rows = await tx
          .select()
          .from(locations)
          .where(
            and2(
              eq(locations.businessId, req.params.businessId),
              locationId ? eq(locations.id, locationId) : undefined,
              locationId ? undefined : locationScope(c),
            ),
          )
          .orderBy(asc(locations.name));
        if (locationId) {
          const [loc] = rows;
          if (!loc) throw notFound('Location not found');
          assertLocationAccess(c, loc);
        } else if (rows.length === 0) throw notFound('Business not found');

        const base = { businessId: req.params.businessId, locations: rows };
        const current = await loadSalesSummary(tx, { ...base, from, to });
        const ledger = await ledgerSales(tx, { ...base, from, to });
        const prev = compare === 'previous' ? previousPeriod(from, to) : null;
        return {
          businessId: req.params.businessId,
          locations: rows.map((l) => ({ id: l.id, name: l.name })),
          from,
          to,
          current,
          previous: prev
            ? { ...prev, summary: await loadSalesSummary(tx, { ...base, ...prev }) }
            : null,
          ledger,
          matchesLedger: matchesLedger(current, ledger),
        };
      });
    },
  );

  app.get(
    '/me/report-favourites',
    {
      preHandler: app.requireUser,
      schema: {
        tags: ['reports'],
        summary: 'The reports I starred on the hub',
        security: bearer,
        response: { 200: reportFavouritesSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const rows = await tx
          .select({ key: reportFavourites.reportKey })
          .from(reportFavourites)
          .where(eq(reportFavourites.membershipId, req.user.mid))
          .orderBy(asc(reportFavourites.createdAt));
        const known = new Set<string>(reportKeySchema.options);
        return { keys: rows.map((r) => r.key).filter((k): k is ReportKey => known.has(k)) };
      }),
  );

  const keyParam = z.object({ key: reportKeySchema });

  app.put(
    '/me/report-favourites/:key',
    {
      preHandler: app.requireUser,
      schema: {
        tags: ['reports'],
        summary: 'Star a report (starring it again changes nothing)',
        security: bearer,
        params: keyParam,
        response: { 204: z.null(), ...errors },
      },
    },
    async (req, reply) => {
      await withTenant(db, req.user.org, (tx) =>
        tx
          .insert(reportFavourites)
          .values({ orgId: req.user.org, membershipId: req.user.mid, reportKey: req.params.key })
          .onConflictDoNothing(),
      );
      return reply.code(204).send(null);
    },
  );

  app.delete(
    '/me/report-favourites/:key',
    {
      preHandler: app.requireUser,
      schema: {
        tags: ['reports'],
        summary: 'Unstar a report',
        security: bearer,
        params: keyParam,
        response: { 204: z.null(), ...errors },
      },
    },
    async (req, reply) => {
      await withTenant(db, req.user.org, (tx) =>
        tx
          .delete(reportFavourites)
          .where(
            and(
              eq(reportFavourites.membershipId, req.user.mid),
              eq(reportFavourites.reportKey, req.params.key),
            ),
          ),
      );
      return reply.code(204).send(null);
    },
  );
};
