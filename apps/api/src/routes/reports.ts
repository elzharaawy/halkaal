import { schema } from '@tably/db/pg';
import {
  daysBetween,
  errorResponseSchema,
  MAX_REPORT_DAYS,
  previousPeriod,
  reportFavouritesSchema,
  reportKeySchema,
  menuEngineering,
  modifierReportSchema,
  operationsQuerySchema,
  salesItemsQuerySchema,
  salesItemsReportSchema,
  salesReportSchema,
  salesStaffReportSchema,
  salesSummaryQuerySchema,
  sectionReportSchema,
  uuidSchema,
  type ModifierReport,
  type ReportKey,
  type SalesItemsReport,
  type SalesReport,
  type SalesStaffReport,
  type SectionReport,
} from '@tably/domain';
import { mergeItems, mergeStaff } from '@tably/pos-core';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { and2, assertLocationAccess, locationScope } from '../authz';
import type { AccessClaims } from '../auth/claims';
import { withTenant, type Db, type Tx } from '../db';
import { AppError, forbidden, notFound } from '../errors';
import {
  ledgerSales,
  loadRollups,
  loadSalesSummary,
  matchesLedger,
  modifierSales,
  sectionSales,
} from '../reports/sales';
import { menuItemCosts } from '../stock/recipes';

const { locations, menuCategories, menuItems, reportFavourites } = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];

/**
 * Reports (phase 5 slices 1 and 2): the sales summary, sales by item and by staff, and the hub's favourites. `reports:read` follows the member's
 * scope: a location manager sees their own location, a business-wide member every location of the business.
 */
export function assertRange(from: string, to: string): void {
  if (from > to) throw new AppError(400, 'BAD_RANGE', 'The range ends before it starts');
  if (daysBetween(from, to).length > MAX_REPORT_DAYS)
    throw new AppError(400, 'RANGE_TOO_LONG', `At most ${MAX_REPORT_DAYS} days at a time`);
}

/** Checks the range and the member's scope; returns the locations the report covers, by name. */
export async function scopeOf(
  tx: Tx,
  c: AccessClaims,
  businessId: string,
  q: { from: string; to: string; locationId?: string | undefined },
) {
  assertRange(q.from, q.to);
  return placesOf(tx, c, businessId, q.locationId);
}

/** The business's locations the member may see, by name, or the one asked for. */
export async function placesOf(
  tx: Tx,
  c: AccessClaims,
  businessId: string,
  locationId: string | undefined,
) {
  if (c.bid && c.bid !== businessId)
    throw forbidden('That business is outside your access', 'OUT_OF_SCOPE');
  const rows = await tx
    .select()
    .from(locations)
    .where(
      and2(
        eq(locations.businessId, businessId),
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
  return rows;
}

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
      const { from, to, compare } = req.query;
      return withTenant(db, req.user.org, async (tx) => {
        const rows = await scopeOf(tx, req.user, req.params.businessId, req.query);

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
    '/businesses/:businessId/sales-items',
    {
      preHandler: read,
      schema: {
        tags: ['reports'],
        summary:
          'Menu items sold over a range, with mix, recipe cost, margin and menu engineering class',
        security: bearer,
        params: z.object({ businessId: uuidSchema }),
        querystring: salesItemsQuerySchema,
        response: { 200: salesItemsReportSchema, ...errors },
      },
    },
    async (req): Promise<SalesItemsReport> =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const { from, to, categoryId } = req.query;
        const rows = await scopeOf(tx, req.user, businessId, req.query);
        const rollups = await loadRollups(tx, { businessId, locations: rows, from, to });
        const menu = await tx
          .select({ id: menuItems.id, name: menuItems.name, categoryId: menuItems.categoryId })
          .from(menuItems)
          .where(eq(menuItems.businessId, businessId));
        const nameOf = new Map(menu.map((m) => [m.id, m.name]));
        const categories = await tx
          .select({ id: menuCategories.id, name: menuCategories.name })
          .from(menuCategories)
          .where(eq(menuCategories.businessId, businessId))
          .orderBy(asc(menuCategories.sortOrder), asc(menuCategories.name));

        // Cost per location (average costs differ), weighted by what each location sold.
        const costTotal = new Map<string, number>();
        const uncosted = new Set<string>();
        for (const loc of rows) {
          const sold = mergeItems(
            rollups.filter((r) => r.locationId === loc.id).map((r) => r.data.items),
          ).filter((i) => i.menuItemId && i.units > 0);
          if (sold.length === 0) continue;
          const costs = await menuItemCosts(
            tx,
            businessId,
            loc.id,
            sold.map((i) => i.menuItemId!),
          );
          for (const i of sold) {
            const each = costs.get(i.menuItemId!);
            if (each === null || each === undefined) uncosted.add(i.menuItemId!);
            else costTotal.set(i.menuItemId!, (costTotal.get(i.menuItemId!) ?? 0) + each * i.units);
          }
        }

        const all = mergeItems(rollups.map((r) => r.data.items))
          .map((i) => ({ ...i, name: (i.menuItemId && nameOf.get(i.menuItemId)) || i.name }))
          .filter((i) => i.units !== 0 || i.netMinor !== 0)
          .filter((i) => !categoryId || i.categoryId === categoryId);
        const units = all.reduce((t, i) => t + Math.max(0, i.units), 0);
        const priced = all.map((i) => {
          const costed =
            i.menuItemId !== null && !uncosted.has(i.menuItemId) && costTotal.has(i.menuItemId);
          const costEachMinor =
            costed && i.units > 0 ? Math.round(costTotal.get(i.menuItemId!)! / i.units) : null;
          return {
            ...i,
            mixPpm: units > 0 ? Math.round((Math.max(0, i.units) * 1_000_000) / units) : 0,
            costEachMinor,
            marginEachMinor:
              costEachMinor === null ? null : Math.round(i.netMinor / i.units) - costEachMinor,
          };
        });
        const classes = menuEngineering(priced);
        const items = priced.map((i, n) => ({ ...i, class: classes[n]! }));
        const noCost = items.filter((i) => i.costEachMinor === null);
        return {
          businessId,
          locations: rows.map((l) => ({ id: l.id, name: l.name })),
          from,
          to,
          categories,
          items,
          totals: {
            units,
            netMinor: items.reduce((t, i) => t + i.netMinor, 0),
            costMinor: items.reduce(
              (t, i) => t + (i.costEachMinor === null ? 0 : i.costEachMinor * i.units),
              0,
            ),
            uncostedNetMinor: noCost.reduce((t, i) => t + i.netMinor, 0),
            withoutRecipe: noCost.length,
          },
        };
      }),
  );

  app.get(
    '/businesses/:businessId/sales-staff',
    {
      preHandler: read,
      schema: {
        tags: ['reports'],
        summary: 'Orders, covers, net sales, tips, voids and refunds per person over a range',
        security: bearer,
        params: z.object({ businessId: uuidSchema }),
        querystring: salesItemsQuerySchema.omit({ categoryId: true }),
        response: { 200: salesStaffReportSchema, ...errors },
      },
    },
    async (req): Promise<SalesStaffReport> =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const { from, to } = req.query;
        const rows = await scopeOf(tx, req.user, businessId, req.query);
        const rollups = await loadRollups(tx, { businessId, locations: rows, from, to });
        return {
          businessId,
          locations: rows.map((l) => ({ id: l.id, name: l.name })),
          from,
          to,
          staff: mergeStaff(rollups.map((r) => r.data.staff)),
        };
      }),
  );

  app.get(
    '/businesses/:businessId/sales-sections',
    {
      preHandler: read,
      schema: {
        tags: ['reports'],
        summary: 'Net sales by floor area, takeaway, delivery and online orders over a range',
        security: bearer,
        params: z.object({ businessId: uuidSchema }),
        querystring: operationsQuerySchema,
        response: { 200: sectionReportSchema, ...errors },
      },
    },
    async (req): Promise<SectionReport> =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const { from, to } = req.query;
        const rows = await scopeOf(tx, req.user, businessId, req.query);
        const sections = await sectionSales(
          tx,
          { businessId, locations: rows, from, to },
          new Map(rows.map((l) => [l.id, l.name])),
        );
        return {
          businessId,
          locations: rows.map((l) => ({ id: l.id, name: l.name })),
          from,
          to,
          sections,
          netMinor: sections.reduce((n, s) => n + s.netMinor, 0),
          taxMinor: sections.reduce((n, s) => n + s.taxMinor, 0),
        };
      }),
  );

  app.get(
    '/businesses/:businessId/sales-modifiers',
    {
      preHandler: read,
      schema: {
        tags: ['reports'],
        summary: 'Modifier options sold over a range and what they added to sales',
        security: bearer,
        params: z.object({ businessId: uuidSchema }),
        querystring: operationsQuerySchema,
        response: { 200: modifierReportSchema, ...errors },
      },
    },
    async (req): Promise<ModifierReport> =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const { from, to } = req.query;
        const rows = await scopeOf(tx, req.user, businessId, req.query);
        return {
          businessId,
          locations: rows.map((l) => ({ id: l.id, name: l.name })),
          from,
          to,
          ...(await modifierSales(tx, { businessId, locations: rows, from, to })),
        };
      }),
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
