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

const { locations, stockDeductionIssues, stockLevels, supplierItems, suppliers } = schema;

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

        const grouped = await tx
          .select({
            menuItemId: stockDeductionIssues.menuItemId,
            name: sql<string>`max(${stockDeductionIssues.name})`,
            quantity: sql<string>`sum(${stockDeductionIssues.quantity})`,
            netMinor: sql<string>`sum(${stockDeductionIssues.netMinor})`,
          })
          .from(stockDeductionIssues)
          .where(and(inWindow, eq(stockDeductionIssues.kind, 'no_recipe')))
          .groupBy(stockDeductionIssues.menuItemId)
          .orderBy(desc(sql`sum(${stockDeductionIssues.netMinor})`));
        const book = await loadRecipeBook(tx, loc.businessId);

        const failed = await tx
          .select()
          .from(stockDeductionIssues)
          .where(and(inWindow, ne(stockDeductionIssues.kind, 'no_recipe')))
          .orderBy(desc(stockDeductionIssues.occurredAt))
          .limit(100);

        const below = await tx
          .select({ stockItemId: stockLevels.stockItemId, qtyMilli: stockLevels.qtyMilli })
          .from(stockLevels)
          .where(and(eq(stockLevels.locationId, loc.id), lt(stockLevels.qtyMilli, 0)))
          .orderBy(asc(stockLevels.qtyMilli));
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
          noRecipe: grouped.flatMap((g) =>
            g.menuItemId
              ? [
                  {
                    menuItemId: g.menuItemId,
                    name: g.name,
                    quantity: Number(g.quantity),
                    netMinor: Number(g.netMinor),
                    hasRecipeNow: book.at('menu_item', g.menuItemId, now) !== null,
                  },
                ]
              : [],
          ),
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
