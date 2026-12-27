import { schema } from '@tably/db/pg';
import {
  errorResponseSchema,
  stockAttentionSchema,
  uuidSchema,
  type StockAttention,
  type StockIssueKind,
} from '@tably/domain';
import { and, asc, desc, eq, gte, inArray, lt, ne, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertLocationAccess } from '../authz';
import { withTenant, type Db } from '../db';
import { notFound } from '../errors';
import { loadRecipeBook } from '../stock/recipes';

const {
  locations,
  stockDeductionIssues,
  stockPlaceLevels,
  storagePlaces,
  supplierItems,
  suppliers,
} = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
};

/** What needs a manager's eye at a location: sales that did not deduct, and stock below zero (design needs-attention). */
export const stockAttentionRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const view = app.requirePermission('inventory:view');

  app.get(
    '/locations/:locationId/stock-attention',
    {
      preHandler: view,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'Sales sold without a recipe or that could not deduct, and negative stock',
        security: [{ bearerAuth: [] }],
        params: z.object({ locationId: uuidSchema }),
        querystring: z.object({ days: z.coerce.number().int().min(1).max(90).default(7) }),
        response: { 200: stockAttentionSchema, ...errors },
      },
    },
    async (req): Promise<StockAttention> =>
      withTenant(db, req.user.org, async (tx) => {
        const [loc] = await tx
          .select()
          .from(locations)
          .where(eq(locations.id, req.params.locationId));
        if (!loc) throw notFound('Location not found');
        assertLocationAccess(req.user, loc);
        const now = new Date();
        const from = new Date(now.getTime() - req.query.days * 24 * 60 * 60 * 1000);
        const inWindow = and(
          eq(stockDeductionIssues.locationId, loc.id),
          gte(stockDeductionIssues.occurredAt, from),
        );

        // A re-run of deductions (slice 7) after the issue, covering its sale's trading day, has dealt with it (written
        // out in SQL: a correlated subquery built from Drizzle columns would leave them unqualified).
        const rerunSince = sql<boolean>`exists (
          select 1 from stock_deduction_runs r join orders o on o.id = stock_deduction_issues.order_id
          where r.location_id = stock_deduction_issues.location_id
            and r.created_at > stock_deduction_issues.created_at
            and o.trading_day between r.from_day and r.to_day)`;
        const book = await loadRecipeBook(tx, loc.businessId);
        const noRecipeRows = await tx
          .select({
            menuItemId: stockDeductionIssues.menuItemId,
            name: stockDeductionIssues.name,
            quantity: stockDeductionIssues.quantity,
            netMinor: stockDeductionIssues.netMinor,
            rerun: rerunSince,
          })
          .from(stockDeductionIssues)
          .where(and(inWindow, eq(stockDeductionIssues.kind, 'no_recipe')));
        const byItem = new Map<string, { name: string; quantity: number; netMinor: number }>();
        for (const r of noRecipeRows) {
          if (!r.menuItemId) continue;
          // re-run with a recipe in place: those sales deducted after all
          if (r.rerun && book.at('menu_item', r.menuItemId, now) !== null) continue;
          const cur = byItem.get(r.menuItemId) ?? { name: r.name, quantity: 0, netMinor: 0 };
          cur.quantity += r.quantity;
          cur.netMinor += r.netMinor;
          byItem.set(r.menuItemId, cur);
        }
        const grouped = [...byItem]
          .map(([menuItemId, g]) => ({ menuItemId, ...g }))
          .sort((a, b) => b.netMinor - a.netMinor);

        const failed = await tx
          .select()
          .from(stockDeductionIssues)
          .where(and(inWindow, ne(stockDeductionIssues.kind, 'no_recipe'), sql`not ${rerunSince}`))
          .orderBy(desc(stockDeductionIssues.occurredAt))
          .limit(100);

        const below = await tx
          .select({
            stockItemId: stockPlaceLevels.stockItemId,
            qtyMilli: stockPlaceLevels.qtyMilli,
            placeId: storagePlaces.id,
            placeName: storagePlaces.name,
          })
          .from(stockPlaceLevels)
          .innerJoin(storagePlaces, eq(storagePlaces.id, stockPlaceLevels.placeId))
          .where(and(eq(stockPlaceLevels.locationId, loc.id), lt(stockPlaceLevels.qtyMilli, 0)))
          .orderBy(asc(stockPlaceLevels.qtyMilli));
        // the supplier it was last bought from, to say who to call
        const sellers = below.length
          ? await tx
              .select({ stockItemId: supplierItems.stockItemId, name: suppliers.name })
              .from(supplierItems)
              .innerJoin(suppliers, eq(suppliers.id, supplierItems.supplierId))
              .where(
                inArray(
                  supplierItems.stockItemId,
                  below.map((b) => b.stockItemId),
                ),
              )
              .orderBy(desc(supplierItems.updatedAt))
          : [];
        const negative = below.map((b) => ({
          ...b,
          supplierName: sellers.find((x) => x.stockItemId === b.stockItemId)?.name ?? null,
        }));

        return {
          locationId: loc.id,
          since: from.toISOString().slice(0, 10),
          noRecipe: grouped.map((g) => ({
            ...g,
            hasRecipeNow: book.at('menu_item', g.menuItemId, now) !== null,
          })),
          failed: failed.map((f) => ({
            id: f.id,
            orderId: f.orderId,
            orderNumber: f.orderNumber,
            occurredAt: f.occurredAt.toISOString(),
            kind: f.kind as StockIssueKind,
            name: f.name,
            stockItemId: f.stockItemId,
            message: f.message,
          })),
          negative,
        };
      }),
  );
};
