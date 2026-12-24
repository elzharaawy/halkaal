import { schema } from '@tably/db/pg';
import {
  addDays,
  dashboardDays,
  dashboardQuerySchema,
  dashboardSchema,
  entitled,
  errorResponseSchema,
  SETUP_STEPS,
  tradingDay,
  uuidSchema,
  type Dashboard,
  type SetupStepKey,
  type StockBaseUnit,
} from '@tably/domain';
import { localTime } from '@tably/pos-core';
import {
  and,
  asc,
  count,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  min,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { hasFeatureData, loadSubscription } from '../billing/plans';
import { withTenant, type Db, type Tx } from '../db';
import { clock, dashboardSales, hasSold, silentRelays } from '../reports/dashboard';
import { scopeOf } from './reports';

const {
  devices,
  diningTables,
  locations,
  memberships,
  menuItems,
  orders,
  stockItems,
  stockItemUnits,
  stockLevels,
  storefrontHours,
  storefronts,
  taxCategories,
} = schema;

type Loc = typeof locations.$inferSelect;
const LOW_STOCK_SHOWN = 4;

/** Tables with an open order now, of the tables in use at the locations. */
async function openTables(tx: Tx, ids: string[]) {
  const busy = exists(
    tx
      .select({ id: orders.id })
      .from(orders)
      .where(and(eq(orders.tableId, diningTables.id), eq(orders.status, 'open'))),
  );
  const [row] = await tx
    .select({ total: count(), open: sql<number>`count(*) filter (where ${busy})::int` })
    .from(diningTables)
    .where(and(inArray(diningTables.locationId, ids), eq(diningTables.isActive, true)));
  return { open: Number(row?.open ?? 0), total: Number(row?.total ?? 0) };
}

/** Whether the venue's opening hours (its storefront's) have it open today, and when it opens next. */
async function dayOf(tx: Tx, loc: Loc, now: Date): Promise<NonNullable<Dashboard['day']>> {
  const today = tradingDay(now, loc.timezone, loc.dayRolloverHour);
  const hours = await tx
    .select({
      weekday: storefrontHours.weekday,
      opens: storefrontHours.opensMinute,
      closedOn: storefrontHours.closedOn,
    })
    .from(storefrontHours)
    .innerJoin(storefronts, eq(storefronts.id, storefrontHours.storefrontId))
    .where(eq(storefronts.locationId, loc.id));
  const closed = new Set(hours.flatMap((h) => (h.closedOn ? [h.closedOn] : [])));
  const opensOn = (day: string) => {
    if (closed.has(day)) return null;
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    const at = hours.flatMap((h) => (h.weekday === weekday && h.opens !== null ? [h.opens] : []));
    return at.length ? Math.min(...at) : null;
  };
  const weekly = hours.some((h) => h.weekday !== null);
  const state = closed.has(today)
    ? 'closed'
    : !weekly
      ? 'unknown'
      : opensOn(today) === null
        ? 'closed'
        : 'open';
  let next: { day: string; minute: number } | null = null;
  if (state === 'closed')
    for (let i = 1; i <= 31 && !next; i++) {
      const day = addDays(today, i);
      const minute = opensOn(day);
      if (minute !== null) next = { day, minute };
    }
  const [first] = await tx
    .select({ at: min(orders.openedAt) })
    .from(orders)
    .where(
      and(eq(orders.locationId, loc.id), eq(orders.tradingDay, today), ne(orders.status, 'void')),
    );
  return {
    state,
    next,
    firstOrderAt: first?.at ? clock(localTime(first.at, loc.timezone).minute) : null,
  };
}

/** Items below par where they are held, the emptiest first: the sidebar's count and the inventory report's. */
async function lowStock(tx: Tx, ids: string[], mayOrder: boolean) {
  const where = and(
    inArray(stockLevels.locationId, ids),
    eq(stockItems.isActive, true),
    gt(stockItems.parMilli, 0),
    lt(stockLevels.qtyMilli, stockItems.parMilli),
  );
  const [n] = await tx
    .select({ n: count() })
    .from(stockLevels)
    .innerJoin(stockItems, eq(stockItems.id, stockLevels.stockItemId))
    .where(where);
  const rows = await tx
    .select({
      stockItemId: stockItems.id,
      name: stockItems.name,
      locationId: locations.id,
      locationName: locations.name,
      baseUnit: stockItems.baseUnit,
      qtyMilli: stockLevels.qtyMilli,
      parMilli: stockItems.parMilli,
      isPrepared: stockItems.isPrepared,
      hasUnit: sql<boolean>`${exists(
        tx
          .select({ id: stockItemUnits.id })
          .from(stockItemUnits)
          .where(eq(stockItemUnits.stockItemId, stockItems.id)),
      )}`,
    })
    .from(stockLevels)
    .innerJoin(stockItems, eq(stockItems.id, stockLevels.stockItemId))
    .innerJoin(locations, eq(locations.id, stockLevels.locationId))
    .where(where)
    .orderBy(
      sql`${stockLevels.qtyMilli}::numeric / ${stockItems.parMilli}`,
      asc(stockItems.name),
      asc(locations.name),
    )
    .limit(LOW_STOCK_SHOWN);
  return {
    count: Number(n?.n ?? 0),
    items: rows.map(({ isPrepared, hasUnit, ...r }) => ({
      ...r,
      baseUnit: r.baseUnit as StockBaseUnit,
      parMilli: r.parMilli ?? 0,
      canOrder: mayOrder && !isPrepared && hasUnit,
    })),
  };
}

/** What a business needs before its first sale, and which of it is there. */
async function setupOf(tx: Tx, businessId: string, venues: string[]) {
  const any = async (rows: PromiseLike<unknown[]>) => (await rows).length > 0;
  const here = venues.length > 0;
  const done: Record<SetupStepKey, boolean> = {
    location: here,
    tax: await any(
      tx
        .select({ id: taxCategories.id })
        .from(taxCategories)
        .where(and(eq(taxCategories.businessId, businessId), eq(taxCategories.isActive, true)))
        .limit(1),
    ),
    menu: await any(
      tx
        .select({ id: menuItems.id })
        .from(menuItems)
        .where(and(eq(menuItems.businessId, businessId), eq(menuItems.isActive, true)))
        .limit(1),
    ),
    tables:
      here &&
      (await any(
        tx
          .select({ id: diningTables.id })
          .from(diningTables)
          .where(and(inArray(diningTables.locationId, venues), eq(diningTables.isActive, true)))
          .limit(1),
      )),
    // Somebody who can sign in on a terminal at one of the venues.
    staff:
      here &&
      (await any(
        tx
          .select({ id: memberships.id })
          .from(memberships)
          .where(
            and(
              eq(memberships.isActive, true),
              isNotNull(memberships.pinHash),
              or(
                inArray(memberships.locationId, venues),
                and(
                  isNull(memberships.locationId),
                  or(isNull(memberships.businessId), eq(memberships.businessId, businessId)),
                ),
              ),
            ),
          )
          .limit(1),
      )),
    // A Relay's tablets are paired on its own console, so a Relay counts too.
    terminal:
      here &&
      (await any(
        tx
          .select({ id: devices.id })
          .from(devices)
          .where(
            and(
              inArray(devices.locationId, venues),
              inArray(devices.kind, ['terminal', 'relay']),
              isNull(devices.revokedAt),
            ),
          )
          .limit(1),
      )),
    sale: false,
  };
  return SETUP_STEPS.map((s) => ({ ...s, done: done[s.key] }));
}

/** HQ's dashboard: every signed-in member may ask; each part is null without its permission. */
export const dashboardRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.get(
    '/businesses/:businessId/dashboard',
    {
      preHandler: app.requireUser,
      schema: {
        tags: ['hq'],
        summary:
          'The dashboard: sales against the same weekday up to the same time, open tables, low stock, silent Relays, setup (null = no permission)',
        security: [{ bearerAuth: [] }],
        params: z.object({ businessId: uuidSchema }),
        querystring: dashboardQuerySchema,
        response: {
          200: dashboardSchema,
          400: errorResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          404: errorResponseSchema,
        },
      },
    },
    async (req): Promise<Dashboard> =>
      withTenant(db, req.user.org, async (tx) => {
        const c = req.user;
        const { businessId } = req.params;
        const { range, locationId } = req.query;
        const now = new Date();
        const custom =
          range === 'custom' ? { from: req.query.from!, to: req.query.to! } : undefined;
        const rows = await scopeOf(tx, c, businessId, {
          from: custom?.from ?? '2000-01-01',
          to: custom?.to ?? '2000-01-01',
          locationId,
        });
        const may = (...perms: string[]) => perms.some((p) => c.perms.includes(p as never));
        const ids = rows.map((l) => l.id);
        const venues = rows.filter((l) => l.kind === 'venue');
        const silent = await silentRelays(tx, ids, now);

        const sales = may('reports:read')
          ? await dashboardSales(tx, { businessId, locations: rows, range, custom, now, silent })
          : null;

        const { state, plan } = await loadSubscription(tx, c.org);
        const inventory = entitled(state, plan, 'inventory', now);
        const stockShown =
          may('inventory:view') && (inventory || (await hasFeatureData(tx, 'inventory')));
        const settingUp =
          may('location:manage', 'menu:manage', 'staff:manage', 'devices:manage') &&
          !(sales ? sales.everSold : await hasSold(tx, ids));

        const todays = rows.map((l) => tradingDay(now, l.timezone, l.dayRolloverHour));
        const first = rows[0]!;
        const hours = new Set(rows.map((l) => Math.floor(localTime(now, l.timezone).minute / 60)));
        const days = custom ?? dashboardDays(range, todays[0]!);
        const [one] = venues;
        return {
          businessId,
          locations: rows.map((l) => ({ id: l.id, name: l.name })),
          range,
          ...days,
          mixedDays: !custom && new Set(todays).size > 1,
          now: now.toISOString(),
          dayRolloverHour: first.dayRolloverHour,
          nowHour:
            days.from === days.to && days.to === todays[0] && hours.size === 1
              ? [...hours][0]!
              : null,
          sales,
          tables: may('reports:read', 'pos:use', 'location:manage')
            ? await openTables(tx, ids)
            : null,
          day:
            range === 'today' && venues.length === 1 && rows.length === 1 && one
              ? await dayOf(tx, one, now)
              : null,
          lowStock: stockShown
            ? await lowStock(tx, ids, inventory && may('inventory:manage'))
            : null,
          offline: rows
            .filter((l) => silent.has(l.id))
            .map((l) => ({
              locationId: l.id,
              name: l.name,
              timezone: l.timezone,
              lastSyncAt: silent.get(l.id)?.toISOString() ?? null,
            })),
          setup: settingUp
            ? await setupOf(
                tx,
                businessId,
                venues.map((v) => v.id),
              )
            : null,
        };
      }),
  );
};
