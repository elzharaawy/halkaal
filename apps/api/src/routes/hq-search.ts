import { schema } from '@tably/db/pg';
import {
  entitled,
  errorResponseSchema,
  HQ_SEARCH_SHOWN,
  hqSearchInputSchema,
  hqSearchSchema,
  matchesCustomer,
  nameMatches,
  orderNumberOf,
  phoneEndOf,
  uuidSchema,
  type HqSearch,
  type OrderListStatus,
  type OrderType,
} from '@tably/domain';
import { and, asc, count, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AccessClaims } from '../auth/claims';
import { hasFeatureData, loadSubscription } from '../billing/plans';
import { withTenant, type Db, type Tx } from '../db';
import { forbidden } from '../errors';
import { placesOf } from './reports';

const { customers, diningTables, locations, menuCategories, menuItems, orders, stockItems } =
  schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
};

const first = <T>(all: readonly T[]) => ({
  rows: all.slice(0, HQ_SEARCH_SHOWN),
  total: all.length,
});

/** Orders with this number at the locations: the one HQ is on first, then the newest. */
async function findOrders(
  tx: Tx,
  locationIds: string[],
  number: number | null,
  here: string | null | undefined,
): Promise<HqSearch['orders']> {
  if (number === null) return { rows: [], total: 0 };
  const where = and(inArray(orders.locationId, locationIds), eq(orders.orderNumber, number));
  const [n] = await tx.select({ n: count() }).from(orders).where(where);
  const rows = await tx
    .select({
      id: orders.id,
      orderNumber: orders.orderNumber,
      tradingDay: orders.tradingDay,
      locationName: locations.name,
      type: sql<OrderType>`${orders.type}`,
      tableName: diningTables.name,
      // The orders list's rule: paid, and something of it given back since.
      status: sql<OrderListStatus>`case when ${orders.status} = 'paid' and exists (
        select 1 from payments p where p.order_id = ${orders.id} and p.kind = 'refund')
        then 'refunded' else ${orders.status} end`,
      joined: sql<boolean>`${orders.mergedInto} is not null`,
    })
    .from(orders)
    .innerJoin(locations, eq(locations.id, orders.locationId))
    .leftJoin(diningTables, eq(diningTables.id, orders.tableId))
    .where(where)
    .orderBy(
      ...(here ? [desc(sql`${orders.locationId} = ${here}::uuid`)] : []),
      desc(orders.openedAt),
      desc(orders.id),
    )
    .limit(HQ_SEARCH_SHOWN);
  return { rows, total: Number(n?.n ?? 0) };
}

/** Who may find what: the same rule as the page each result opens. */
function allowed(c: AccessClaims) {
  const has = (p: AccessClaims['perms'][number]) => c.perms.includes(p);
  return {
    // `GET /orders/:id/details`.
    orders: has('pos:use') || has('reports:read'),
    // The menu builder is the whole business's.
    menuItems: has('menu:manage') && c.lid === null,
    stockItems: has('inventory:view'),
    customers: has('customers:manage'),
  };
}

/**
 * HQ's search. Names are compared here, not in the database: what somebody types may be a guest's name or phone number,
 * and a query that fails is logged with its values. The only thing typed that reaches one is a short order number.
 */
export const hqSearchRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.post(
    '/businesses/:businessId/search',
    {
      preHandler: app.requireUser,
      // It changes nothing: a POST only so that the text is not in the address.
      config: { readOnlyOk: true },
      schema: {
        tags: ['hq'],
        summary:
          'Find orders by number, and menu items, stock items and customers by name (customers by phone too); null = not for this person or not in the plan',
        security: [{ bearerAuth: [] }],
        params: z.object({ businessId: uuidSchema }),
        body: hqSearchInputSchema,
        response: { 200: hqSearchSchema, ...errors },
      },
    },
    async (req): Promise<HqSearch> => {
      const c = req.user;
      const may = allowed(c);
      if (!Object.values(may).some(Boolean))
        throw forbidden('Your role has nothing to search here', 'MISSING_PERMISSION');
      const { businessId } = req.params;
      const { q, locationId } = req.body;
      return withTenant(db, c.org, async (tx) => {
        const places = await placesOf(tx, c, businessId, undefined);

        const foundOrders = may.orders
          ? await findOrders(
              tx,
              places.map((l) => l.id),
              orderNumberOf(q),
              locationId,
            )
          : null;

        const items = may.menuItems
          ? await tx
              .select({
                id: menuItems.id,
                name: menuItems.name,
                categoryName: menuCategories.name,
                isActive: menuItems.isActive,
              })
              .from(menuItems)
              .innerJoin(menuCategories, eq(menuCategories.id, menuItems.categoryId))
              .where(eq(menuItems.businessId, businessId))
          : null;

        const { state, plan } = await loadSubscription(tx, c.org);
        const stockShown =
          may.stockItems &&
          (entitled(state, plan, 'inventory', new Date()) ||
            (await hasFeatureData(tx, 'inventory')));
        const stock = stockShown
          ? await tx
              .select({ id: stockItems.id, name: stockItems.name, isActive: stockItems.isActive })
              .from(stockItems)
              .where(eq(stockItems.businessId, businessId))
          : null;

        const people = may.customers
          ? await tx
              .select({
                id: customers.id,
                name: customers.name,
                phone: customers.phone,
                email: customers.email,
              })
              .from(customers)
              .where(
                and(
                  eq(customers.businessId, businessId),
                  isNull(customers.erasedAt),
                  // Staff accounts are no customers.
                  isNull(customers.membershipId),
                ),
              )
              .orderBy(asc(customers.name), asc(customers.id))
          : null;

        return {
          orders: foundOrders,
          menuItems:
            items &&
            first(
              nameMatches(items, q, (i) => ({
                name: i.name,
                also: i.categoryName,
                archived: !i.isActive,
              })),
            ),
          stockItems:
            stock && first(nameMatches(stock, q, (i) => ({ name: i.name, archived: !i.isActive }))),
          customers:
            people &&
            first(
              people
                .filter((p) => matchesCustomer(p, q))
                .map((p) => ({ id: p.id, name: p.name, phoneEnd: phoneEndOf(p.phone) })),
            ),
        };
      });
    },
  );
};
