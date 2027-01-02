import { schema } from '@tably/db/pg';
import {
  DASHBOARD_ATTENTION_DAYS,
  DASHBOARD_LOW_ITEMS,
  DASHBOARD_ORDERS,
  DASHBOARD_SUPPLIERS,
  errorResponseSchema,
  inventoryDashboardSchema,
  openOrders,
  tradingDay,
  uuidSchema,
  type InventoryDashboard,
  type StockBaseUnit,
} from '@tably/domain';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertLocationAccess } from '../authz';
import { withTenant, type Db } from '../db';
import { notFound } from '../errors';
import { assertVenue } from '../head-office';
import { loadAttention } from '../stock/attention';
import { inventoryLiveSince } from '../stock/deduct';
import { isLow, levelHere, onHandMilli } from '../stock/low';
import { latestReconciliation } from '../stock/reconcile-job';
import { loadBills, orderSummaries } from '../stock/purchases';
import { loadStockCategories } from './stock-categories';
import { loadStoragePlaces } from './storage-places';

const { locations, purchaseOrders, stockItems, stockLevels, supplierBills } = schema;

/** One venue's stock at a glance (design `inventory-dashboard`). No sums of its own: see `inventoryDashboardSchema`. */
export const inventoryDashboardRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.get(
    '/locations/:locationId/inventory-dashboard',
    {
      preHandler: app.requirePermission('inventory:dashboard'),
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: "A venue's stock value, low items, suppliers owed and orders on their way",
        security: [{ bearerAuth: [] }],
        params: z.object({ locationId: uuidSchema }),
        response: {
          200: inventoryDashboardSchema,
          400: errorResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          404: errorResponseSchema,
          409: errorResponseSchema,
        },
      },
    },
    async (req): Promise<InventoryDashboard> =>
      withTenant(db, req.user.org, async (tx) => {
        const [loc] = await tx
          .select()
          .from(locations)
          .where(eq(locations.id, req.params.locationId));
        if (!loc) throw notFound('Location not found');
        assertLocationAccess(req.user, loc);
        await assertVenue(tx, loc.id);
        const now = new Date();
        const today = tradingDay(now, loc.timezone, loc.dayRolloverHour);

        const places = await loadStoragePlaces(tx, loc);
        const { categories, none } = await loadStockCategories(tx, loc.businessId, loc.id);
        const [held] = await tx
          .select({
            items: sql<number>`count(*) filter (where ${stockLevels.qtyMilli} > 0)`.mapWith(Number),
          })
          .from(stockLevels)
          .where(eq(stockLevels.locationId, loc.id));
        const low = await tx
          .select({
            stockItemId: stockItems.id,
            name: stockItems.name,
            baseUnit: sql<StockBaseUnit>`${stockItems.baseUnit}`,
            qtyMilli: onHandMilli,
            parMilli: sql<number>`${stockItems.parMilli}`.mapWith(Number),
          })
          .from(stockItems)
          .innerJoin(locations, eq(locations.businessId, stockItems.businessId))
          .leftJoin(stockLevels, levelHere)
          .where(and(eq(locations.id, loc.id), isLow(tx)))
          .orderBy(
            asc(sql`${onHandMilli}::numeric / ${stockItems.parMilli}`),
            asc(stockItems.name),
          );

        const bills = (
          await loadBills(tx, eq(supplierBills.locationId, loc.id), () => today, false)
        ).filter((b) => b.balanceMinor > 0);
        const suppliers = new Map<string, InventoryDashboard['suppliers']['most'][number]>();
        for (const b of bills) {
          const s = suppliers.get(b.supplierId) ?? {
            supplierId: b.supplierId,
            name: b.supplierName,
            unpaid: 0,
            overdue: 0,
            owedMinor: 0,
          };
          s.unpaid += 1;
          if (b.status === 'overdue') s.overdue += 1;
          s.owedMinor += b.balanceMinor;
          suppliers.set(b.supplierId, s);
        }

        const orders = openOrders(
          await orderSummaries(
            tx,
            await tx
              .select()
              .from(purchaseOrders)
              .where(
                and(
                  eq(purchaseOrders.locationId, loc.id),
                  inArray(purchaseOrders.status, ['sent', 'part_received']),
                ),
              )
              .orderBy(asc(purchaseOrders.number)),
          ),
          tradingDay(now, loc.timezone, 0), // the calendar day, as on the orders page
        );
        const attention = await loadAttention(tx, loc, DASHBOARD_ATTENTION_DAYS);

        return {
          locationId: loc.id,
          counted: (await inventoryLiveSince(tx, loc.id)) !== null,
          stock: { valueMinor: places.stockValueMinor, items: held!.items },
          low: { count: low.length, items: low.slice(0, DASHBOARD_LOW_ITEMS) },
          suppliers: {
            owedMinor: bills.reduce((s, b) => s + b.balanceMinor, 0),
            unpaid: bills.length,
            overdue: bills.filter((b) => b.status === 'overdue').length,
            most: [...suppliers.values()]
              .sort((a, b) => b.owedMinor - a.owedMinor || a.name.localeCompare(b.name))
              .slice(0, DASHBOARD_SUPPLIERS),
          },
          orders: {
            open: orders.open.length,
            totalMinor: orders.totalMinor,
            arriving: orders.arriving.length,
            overdue: orders.overdue.length,
            next: orders.open.slice(0, DASHBOARD_ORDERS).map((o) => ({
              id: o.id,
              number: o.number,
              supplierName: o.supplierName,
              expectedDate: o.expectedDate,
              overdue: orders.overdue.includes(o),
              totalMinor: o.totalMinor,
            })),
          },
          categories: [
            ...categories.map((c) => ({ id: c.id, name: c.name, valueMinor: c.valueMinor })),
            { id: null, name: 'No category', valueMinor: none.valueMinor },
          ]
            .filter((c) => c.valueMinor !== 0)
            .sort((a, b) => b.valueMinor - a.valueMinor),
          places: places.places
            .filter((p) => p.isActive || p.valueMinor !== 0)
            .map((p) => ({ id: p.id, name: p.name, kind: p.kind, valueMinor: p.valueMinor })),
          attention: {
            noRecipe: attention.noRecipe.length,
            failed: attention.failed.length,
            below: attention.negative.length,
          },
          reconciliation: await latestReconciliation(tx, loc.businessId),
        };
      }),
  );
};
