import { schema } from '@tably/db/pg';
import {
  errorResponseSchema,
  itemsWithoutCostSchema,
  purchasingSpendQuerySchema,
  purchasingSpendSchema,
  recipeChangesQuerySchema,
  recipeChangesSchema,
  recipeDiff,
  tradingDay,
  transferListQuerySchema,
  transferListSchema,
  uuidSchema,
  type ItemsWithoutCost,
  type PurchasingSpend,
  type RecipeChange,
  type RecipeChanges,
  type RecipeTargetKind,
  type StockBaseUnit,
  type StockCategory,
  type TransferList,
} from '@tably/domain';
import { ONE_PORTION, recipeCost, StockError } from '@tably/stock';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertLocationAccess } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { notFound } from '../errors';
import { asRecipe, loadCosts, loadRecipeBook, type BookVersion } from '../stock/recipes';
import { likeText } from './order-lists';
import { placesOf, scopeOf } from './reports';

const { locations, menuCategories, menuItems, modifierGroups, modifierOptions, stockItems } =
  schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const params = z.object({ businessId: uuidSchema });
const uuids = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

/** What recipes are for, by kind and id: names, where they sit, and whether they are still in use. */
async function recipeTargets(tx: Tx, businessId: string) {
  const items = await tx
    .select({
      id: menuItems.id,
      name: menuItems.name,
      context: menuCategories.name,
      active: menuItems.isActive,
      priceMinor: menuItems.basePriceMinor,
    })
    .from(menuItems)
    .innerJoin(menuCategories, eq(menuCategories.id, menuItems.categoryId))
    .where(eq(menuItems.businessId, businessId))
    .orderBy(asc(menuItems.name));
  const options = await tx
    .select({
      id: modifierOptions.id,
      name: modifierOptions.name,
      context: modifierGroups.name,
      active: sql<boolean>`${modifierOptions.isActive} and ${modifierGroups.isActive}`,
      priceMinor: modifierOptions.priceDeltaMinor,
    })
    .from(modifierOptions)
    .innerJoin(modifierGroups, eq(modifierGroups.id, modifierOptions.groupId))
    .where(eq(modifierGroups.businessId, businessId))
    .orderBy(asc(modifierGroups.name), asc(modifierOptions.name));
  const stock = await tx
    .select()
    .from(stockItems)
    .where(eq(stockItems.businessId, businessId))
    .orderBy(asc(stockItems.name));
  return { items, options, stock };
}

/**
 * Inventory across a business: stock sent between locations, changes to every recipe, what was bought from whom, and
 * what Tably cannot put a cost on.
 */
export const stockListRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const view = app.requirePermission('inventory:view');

  app.get(
    '/businesses/:businessId/stock-transfers',
    {
      preHandler: view,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'Stock sent between locations over a range of trading days, newest first',
        security: bearer,
        params,
        querystring: transferListQuerySchema,
        response: { 200: transferListSchema, ...errors },
      },
    },
    async (req): Promise<TransferList> =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const { from, to, locationId, direction, q, offset, limit } = req.query;
        const places = await scopeOf(tx, req.user, businessId, req.query);
        const at = uuids(places.map((l) => l.id));
        const sent = sql`t.from_location_id in (${at})`;
        const got = sql`t.to_location_id in (${at})`;
        const where = sql`t.business_id = ${businessId}
          and ${!locationId || !direction ? sql`(${sent} or ${got})` : direction === 'out' ? sent : got}
          and ((t.occurred_at at time zone f.timezone) - make_interval(hours => f.day_rollover_hour))::date
            between ${from} and ${to}
          ${q ? sql`and i.name ilike ${likeText(q)}` : sql``}`;
        const source = sql`stock_transfers t
          join locations f on f.id = t.from_location_id
          join locations d on d.id = t.to_location_id
          join stock_items i on i.id = t.stock_item_id`;
        const sums = await tx.execute<{ n: string; value: string }>(
          sql`select count(*) as n, coalesce(sum(t.value_minor), 0) as value from ${source} where ${where}`,
        );
        const page = await tx.execute<{
          id: string;
          item_id: string;
          item: string;
          unit: StockBaseUnit;
          from_id: string;
          from_name: string;
          to_id: string;
          to_name: string;
          timezone: string;
          qty: string;
          value: string;
          note: string | null;
          by_name: string;
          at: string;
        }>(sql`
          select t.id, i.id as item_id, i.name as item, i.base_unit as unit, f.id as from_id, f.name as from_name,
            d.id as to_id, d.name as to_name, f.timezone, t.qty_milli as qty, t.value_minor as value, t.note,
            t.by_name, to_char(t.occurred_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at
          from ${source} where ${where}
          order by t.occurred_at desc, t.id desc limit ${limit} offset ${offset}`);
        return {
          businessId,
          from,
          to,
          rows: page.rows.map((r) => ({
            id: r.id,
            stockItemId: r.item_id,
            stockItemName: r.item,
            baseUnit: r.unit,
            fromLocationId: r.from_id,
            fromLocationName: r.from_name,
            toLocationId: r.to_id,
            toLocationName: r.to_name,
            timezone: r.timezone,
            qtyMilli: Number(r.qty),
            valueMinor: Number(r.value),
            note: r.note,
            byName: r.by_name,
            occurredAt: r.at,
          })),
          total: Number(sums.rows[0]?.n ?? 0),
          offset,
          limit,
          valueMinor: Number(sums.rows[0]?.value ?? 0),
        };
      }),
  );

  app.get(
    '/businesses/:businessId/recipe-changes',
    {
      preHandler: view,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'Changes to every recipe of the business, latest first, with what changed',
        security: bearer,
        params,
        querystring: recipeChangesQuerySchema,
        response: { 200: recipeChangesSchema, ...errors },
      },
    },
    async (req): Promise<RecipeChanges> =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const { kind, q, offset, limit } = req.query;
        const [place] = await placesOf(tx, req.user, businessId, undefined);
        const { items, options, stock } = await recipeTargets(tx, businessId);
        const book = await loadRecipeBook(tx, businessId);
        const stockById = new Map(stock.map((s) => [s.id, s]));
        type Target = Pick<RecipeChange, 'name' | 'context' | 'baseUnit' | 'archived'>;
        const targets: { kind: RecipeTargetKind; id: string; target: Target }[] = [
          ...items.map((i) => ({
            kind: 'menu_item' as const,
            id: i.id,
            target: { name: i.name, context: i.context, baseUnit: null, archived: !i.active },
          })),
          ...options.map((o) => ({
            kind: 'modifier_option' as const,
            id: o.id,
            target: { name: o.name, context: o.context, baseUnit: null, archived: !o.active },
          })),
          ...stock.map((s) => ({
            kind: 'stock_item' as const,
            id: s.id,
            target: {
              name: s.name,
              context: 'Prepared item',
              baseUnit: s.baseUnit as StockBaseUnit,
              archived: !s.isActive,
            },
          })),
        ];
        const wanted = q?.toLowerCase();
        const changes = targets
          .filter(
            (t) =>
              (!kind || t.kind === kind) &&
              (!wanted || t.target.name.toLowerCase().includes(wanted)),
          )
          .flatMap((t) => {
            const versions = book.versions(t.kind, t.id);
            // Newest first: what a version replaced is the one after it.
            return versions.map((v, i) => ({ ...t, version: v, before: versions[i + 1] ?? null }));
          })
          .sort(
            (a, b) =>
              b.version.createdAt.localeCompare(a.version.createdAt) ||
              b.version.id.localeCompare(a.version.id),
          );
        const rowOf = (c: (typeof changes)[number]): RecipeChange => {
          const v: BookVersion = c.version;
          const diff = recipeDiff(c.before, v);
          return {
            id: v.id,
            kind: c.kind,
            targetId: c.id,
            ...c.target,
            savedAt: v.createdAt,
            validFrom: v.validFrom,
            savedByName: v.createdByName,
            note: v.note,
            first: c.before === null,
            yield: diff.yield,
            lines: diff.lines.map((l) => {
              const item = stockById.get(l.stockItemId);
              return {
                ...l,
                name: item?.name ?? 'Stock item',
                baseUnit: (item?.baseUnit ?? 'each') as StockBaseUnit,
              };
            }),
          };
        };
        return {
          businessId,
          timezone: place!.timezone,
          rows: changes.slice(offset, offset + limit).map(rowOf),
          total: changes.length,
          offset,
          limit,
        };
      }),
  );

  app.get(
    '/businesses/:businessId/purchasing-spend',
    {
      preHandler: view,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'What was bought over a range of trading days, by supplier and by stock item',
        security: bearer,
        params,
        querystring: purchasingSpendQuerySchema,
        response: { 200: purchasingSpendSchema, ...errors },
      },
    },
    async (req): Promise<PurchasingSpend> =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        const { from, to, supplierId } = req.query;
        const places = await scopeOf(tx, req.user, businessId, req.query);
        const at = uuids(places.map((l) => l.id));
        // A credit note counts on the day it is in the books, like a delivery and a bill.
        const credits = sql`supplier_credits c
          join supplier_bills b on b.id = c.bill_id
          join journal_entries je on je.source_type = 'supplier_credit' and je.source_id = c.id::text
          where c.location_id in (${at}) and je.entry_date between ${from} and ${to}`;
        const rows = await tx.execute<{
          id: string;
          name: string;
          deliveries: string;
          goods: string;
          extra: string;
          expenses: string;
          credits: string;
        }>(sql`
          select s.id, s.name, sum(x.deliveries) as deliveries, sum(x.goods) as goods, sum(x.extra) as extra,
            sum(x.expenses) as expenses, sum(x.credits) as credits
          from (
            select supplier_id, 1 as deliveries, goods_minor as goods, extra_minor as extra, 0 as expenses, 0 as credits
            from goods_receipts where location_id in (${at}) and entry_date between ${from} and ${to}
            union all
            select supplier_id, 0, 0, 0, total_minor, 0 from supplier_bills
            where location_id in (${at}) and kind = 'expense' and bill_date between ${from} and ${to}
            union all
            select b.supplier_id, 0, 0, 0, 0, c.amount_minor from ${credits}
          ) x join suppliers s on s.id = x.supplier_id
          group by s.id, s.name`);
        const only = (column: ReturnType<typeof sql>) =>
          supplierId ? sql`and ${column} = ${supplierId}::uuid` : sql``;
        const bought = await tx.execute<{
          id: string;
          name: string;
          category: StockCategory;
          unit: StockBaseUnit;
          deliveries: string;
          qty: string;
          value: string;
          credits: string;
        }>(sql`
          select i.id, i.name, i.category, i.base_unit as unit, count(distinct x.receipt_id) as deliveries,
            sum(x.qty) as qty, sum(x.value) as value, sum(x.credits) as credits
          from (
            select l.stock_item_id, r.id as receipt_id, l.qty_milli as qty, l.value_minor as value, 0 as credits
            from goods_receipt_lines l join goods_receipts r on r.id = l.receipt_id
            where r.location_id in (${at}) and r.entry_date between ${from} and ${to} ${only(sql`r.supplier_id`)}
            union all
            select c.stock_item_id, null, 0, 0, c.amount_minor from ${credits}
              and c.stock_item_id is not null ${only(sql`b.supplier_id`)}
          ) x join stock_items i on i.id = x.stock_item_id
          group by i.id, i.name, i.category, i.base_unit`);
        const all = rows.rows.map((r) => {
          const [goodsMinor, extraMinor] = [Number(r.goods), Number(r.extra)];
          const [expensesMinor, creditsMinor] = [Number(r.expenses), Number(r.credits)];
          return {
            supplierId: r.id,
            name: r.name,
            deliveries: Number(r.deliveries),
            goodsMinor,
            extraMinor,
            expensesMinor,
            creditsMinor,
            totalMinor: goodsMinor + extraMinor + expensesMinor - creditsMinor,
          };
        });
        return {
          businessId,
          locations: places.map((l) => ({ id: l.id, name: l.name })),
          from,
          to,
          suppliers: all
            .filter((s) => !supplierId || s.supplierId === supplierId)
            .sort((a, b) => b.totalMinor - a.totalMinor || a.name.localeCompare(b.name)),
          items: bought.rows
            .map((r) => ({
              stockItemId: r.id,
              name: r.name,
              category: r.category,
              baseUnit: r.unit,
              deliveries: Number(r.deliveries),
              qtyMilli: Number(r.qty),
              valueMinor: Number(r.value),
              creditsMinor: Number(r.credits),
            }))
            .sort((a, b) => b.valueMinor - a.valueMinor || a.name.localeCompare(b.name)),
          choices: all
            .map((s) => ({ id: s.supplierId, name: s.name }))
            .sort((a, b) => a.name.localeCompare(b.name)),
        };
      }),
  );

  app.get(
    '/locations/:locationId/items-without-cost',
    {
      preHandler: view,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'Stock items without a cost at a location, and the menu items they leave uncosted',
        security: bearer,
        params: z.object({ locationId: uuidSchema }),
        response: { 200: itemsWithoutCostSchema, ...errors },
      },
    },
    async (req): Promise<ItemsWithoutCost> =>
      withTenant(db, req.user.org, async (tx) => {
        const [loc] = await tx
          .select()
          .from(locations)
          .where(eq(locations.id, req.params.locationId));
        if (!loc) throw notFound('Location not found');
        assertLocationAccess(req.user, loc);
        const { businessId } = loc;
        const now = new Date();
        const { items, options, stock } = await recipeTargets(tx, businessId);
        const book = await loadRecipeBook(tx, businessId);
        const costs = await loadCosts(tx, businessId, loc.id);
        const onHand = new Map(
          (
            await tx
              .select({ id: schema.stockLevels.stockItemId, qty: schema.stockLevels.qtyMilli })
              .from(schema.stockLevels)
              .where(
                and(
                  eq(schema.stockLevels.locationId, loc.id),
                  eq(schema.stockLevels.businessId, businessId),
                ),
              )
          ).map((l) => [l.id, l.qty]),
        );
        const nameOf = new Map(stock.map((s) => [s.id, s.name]));
        // Something worth $0.00 has no cost either: a recipe that counts on it is too cheap.
        const costed = (id: string) => {
          const c = costs(id);
          return c && c.valueMinor > 0 ? c : null;
        };
        const sub = book.subRecipesAt(now);
        /** Ingredients without a cost; empty when the recipe can be costed; null when it cannot be read at all. */
        const missingIn = (v: BookVersion, quantityMilli: number): string[] | null => {
          try {
            return recipeCost(asRecipe(v), quantityMilli, costed, sub).missing.map(
              (id) => nameOf.get(id) ?? 'Stock item',
            );
          } catch (err) {
            if (err instanceof StockError) return null;
            throw err;
          }
        };

        const usedIn = new Map<string, number>();
        const menu: ItemsWithoutCost['menu'] = [];
        const inForce = (kind: RecipeTargetKind, id: string) => {
          const v = book.at(kind, id, now);
          for (const s of new Set(v?.lines.map((l) => l.stockItemId) ?? []))
            usedIn.set(s, (usedIn.get(s) ?? 0) + 1);
          return v;
        };
        for (const [kind, list] of [
          ['menu_item', items],
          ['modifier_option', options],
        ] as const)
          for (const t of list) {
            if (!t.active) continue;
            const v = inForce(kind, t.id);
            const row = {
              kind,
              id: t.id,
              name: t.name,
              context: t.context,
              priceMinor: t.priceMinor,
            };
            if (!v) {
              // An option without a recipe ("no onions") usually uses nothing: only dishes need one.
              if (kind === 'menu_item') menu.push({ ...row, reason: 'no_recipe', missing: [] });
              continue;
            }
            const missing = missingIn(v, ONE_PORTION);
            if (missing === null || missing.length)
              menu.push({ ...row, reason: 'incomplete', missing: missing ?? [] });
          }

        const active = stock.filter((s) => s.isActive);
        const prepared = new Map(
          active.filter((s) => s.isPrepared).map((s) => [s.id, inForce('stock_item', s.id)]),
        );
        const rows: ItemsWithoutCost['stock'] = [];
        for (const s of active) {
          const v = prepared.get(s.id);
          let reason: ItemsWithoutCost['stock'][number]['reason'] | null = null;
          let missing: string[] = [];
          if (v) {
            // Made in house: it costs what its recipe does.
            const without = missingIn(v, v.yieldMilli);
            if (without === null || without.length) {
              reason = 'incomplete';
              missing = without ?? [];
            }
          } else if (!costed(s.id))
            reason = costs(s.id) ? 'zero_value' : s.isPrepared ? 'no_recipe' : 'no_price';
          if (reason)
            rows.push({
              stockItemId: s.id,
              name: s.name,
              category: s.category as StockCategory,
              baseUnit: s.baseUnit as StockBaseUnit,
              isPrepared: s.isPrepared,
              onHandMilli: onHand.get(s.id) ?? 0,
              reason,
              missing,
              usedIn: usedIn.get(s.id) ?? 0,
            });
        }
        return {
          businessId,
          location: { id: loc.id, name: loc.name },
          day: tradingDay(now, loc.timezone, loc.dayRolloverHour),
          stock: rows.sort((a, b) => b.usedIn - a.usedIn || a.name.localeCompare(b.name)),
          menu,
          checked: { stock: active.length, menu: items.filter((i) => i.active).length },
        };
      }),
  );
};
