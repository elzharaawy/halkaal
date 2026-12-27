import { schema } from '@tably/db/pg';
import {
  errorResponseSchema,
  moveCategoryItemsSchema,
  stockCategoriesSchema,
  stockCategoryInputSchema,
  stockCategoryQuerySchema,
  stockCategoryRowSchema,
  stockCategoryUpdateSchema,
  uuidSchema,
  type StockCategories,
  type StockCategoryChange,
  type StockCategoryRow,
} from '@tably/domain';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AccessClaims } from '../auth/claims';
import {
  assertBusinessExists,
  assertBusinessWide,
  assertLocationAccess,
  conflict,
  isUniqueViolation,
} from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { AppError, forbidden, notFound } from '../errors';
import { addCategory, archivedCategory, recordCategoryChange } from '../stock/categories';

const { locations, stockCategories, stockCategoryChanges, stockItems } = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const CHANGES_SHOWN = 50;

const nameTaken = (name: string) =>
  conflict(
    `There is already a category called ${name}. To make them one, move the items there.`,
    'CATEGORY_EXISTS',
  );

/**
 * What the categories of a business hold: at one venue, or in all of them. Every item is in one category or in none and
 * every level is of one item, so the rows and "no category" always add up to the stock list.
 */
export async function loadStockCategories(
  tx: Tx,
  businessId: string,
  locationId: string | null,
): Promise<Omit<StockCategories, 'changes'>> {
  const { rows } = await tx.execute<Record<string, string | null>>(sql`
    select i.category_id, count(*) filter (where i.is_active) as items,
      count(*) filter (where not i.is_active) as archived_items,
      coalesce(sum(v.value), 0) as value,
      coalesce(sum(v.value) filter (where i.is_active), 0) as active_value
    from stock_items i
    left join (
      select stock_item_id, sum(value_minor) as value from stock_levels
      where business_id = ${businessId} ${locationId ? sql`and location_id = ${locationId}` : sql``}
      group by 1
    ) v on v.stock_item_id = i.id
    where i.business_id = ${businessId} group by 1`);
  const total = await tx.execute<{ value: string }>(sql`
    select coalesce(sum(value_minor), 0) as value from stock_levels
    where business_id = ${businessId} ${locationId ? sql`and location_id = ${locationId}` : sql``}`);
  const held = (id: string | null) => {
    const r = rows.find((x) => x.category_id === id);
    return {
      items: Number(r?.items ?? 0),
      archivedItems: Number(r?.archived_items ?? 0),
      valueMinor: Number(r?.value ?? 0),
      activeValueMinor: Number(r?.active_value ?? 0),
    };
  };
  const categories = await tx
    .select()
    .from(stockCategories)
    .where(eq(stockCategories.businessId, businessId))
    .orderBy(asc(sql`lower(${stockCategories.name})`));
  return {
    businessId,
    locationId,
    categories: categories.map((c) => ({
      id: c.id,
      name: c.name,
      isActive: c.isActive,
      ...held(c.id),
    })),
    none: held(null),
    stockValueMinor: Number(total.rows[0]!.value),
  };
}

export const stockCategoryRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const view = app.requirePermission('inventory:view');
  const change = app.requirePermission('inventory:categories');

  /** The venue whose values someone sees: the one asked for, their own when they have one, else every venue. */
  async function venueOf(tx: Tx, c: AccessClaims, businessId: string, asked?: string) {
    if (c.bid && c.bid !== businessId)
      throw forbidden('That business is outside your access', 'OUT_OF_SCOPE');
    const id = asked ?? c.lid;
    if (!id) return null;
    const [loc] = await tx.select().from(locations).where(eq(locations.id, id));
    if (!loc || loc.businessId !== businessId) {
      if (asked) throw notFound('Location not found');
      throw forbidden('That business is outside your access', 'OUT_OF_SCOPE');
    }
    assertLocationAccess(c, loc);
    return loc.id;
  }

  async function one(tx: Tx, businessId: string, id: string): Promise<StockCategoryRow> {
    const all = await loadStockCategories(tx, businessId, null);
    return all.categories.find((c) => c.id === id)!;
  }

  /** The category, held until the change is saved: no item can join it meanwhile. */
  async function hold(tx: Tx, c: AccessClaims, id: string) {
    const [row] = await tx
      .select()
      .from(stockCategories)
      .where(eq(stockCategories.id, id))
      .for('update');
    if (!row) throw notFound('Category not found');
    assertBusinessWide(c, row.businessId);
    return row;
  }

  async function archive(tx: Tx, c: AccessClaims, row: typeof stockCategories.$inferSelect) {
    const [used] = await tx
      .select({ n: sql<string>`count(*)` })
      .from(stockItems)
      .where(and(eq(stockItems.categoryId, row.id), eq(stockItems.isActive, true)));
    const n = Number(used!.n);
    if (n > 0)
      throw conflict(
        `${n} ${n === 1 ? 'item is' : 'items are'} in this category. Move them first; then it can be archived.`,
        'CATEGORY_IN_USE',
      );
    await tx
      .update(stockCategories)
      .set({ isActive: false, updatedAt: new Date() })
      .where(eq(stockCategories.id, row.id));
    await recordCategoryChange(tx, c, row, { kind: 'archived', before: row.name });
  }

  app.get(
    '/businesses/:businessId/stock-categories',
    {
      preHandler: view,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: "The business's own stock categories, what each holds, and who changed them",
        security: bearer,
        params: z.object({ businessId: uuidSchema }),
        querystring: stockCategoryQuerySchema,
        response: { 200: stockCategoriesSchema, ...errors },
      },
    },
    async (req): Promise<StockCategories> =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        await assertBusinessExists(tx, businessId);
        const locationId = await venueOf(tx, req.user, businessId, req.query.locationId);
        const all = await loadStockCategories(tx, businessId, locationId);
        const changes = await tx
          .select()
          .from(stockCategoryChanges)
          .where(eq(stockCategoryChanges.businessId, businessId))
          .orderBy(desc(stockCategoryChanges.createdAt), desc(stockCategoryChanges.id))
          .limit(CHANGES_SHOWN);
        return {
          ...all,
          changes: changes.map((c) => ({
            id: c.id,
            categoryId: c.categoryId,
            kind: c.kind as StockCategoryChange['kind'],
            before: c.before,
            after: c.after,
            items: c.items,
            byName: c.byName,
            at: c.createdAt.toISOString(),
          })),
        };
      }),
  );

  app.post(
    '/businesses/:businessId/stock-categories',
    {
      preHandler: change,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'Add a stock category (409 CATEGORY_EXISTS for a name in use, whatever its case)',
        security: bearer,
        params: z.object({ businessId: uuidSchema }),
        body: stockCategoryInputSchema,
        response: { 201: stockCategoryRowSchema, ...errors },
      },
    },
    async (req, reply) => {
      const { businessId } = req.params;
      assertBusinessWide(req.user, businessId);
      const out = await withTenant(db, req.user.org, async (tx) => {
        await assertBusinessExists(tx, businessId);
        const { category, isNew } = await addCategory(tx, req.user, businessId, req.body.name);
        if (!isNew)
          throw category.isActive ? nameTaken(category.name) : archivedCategory(category.name);
        return one(tx, businessId, category.id);
      });
      return reply.code(201).send(out);
    },
  );

  app.patch(
    '/stock-categories/:id',
    {
      preHandler: change,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary:
          'Rename, archive (409 CATEGORY_IN_USE with items in it) or restore a stock category',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        body: stockCategoryUpdateSchema,
        response: { 200: stockCategoryRowSchema, ...errors },
      },
    },
    async (req) => {
      const { name, isActive } = req.body;
      try {
        return await withTenant(db, req.user.org, async (tx) => {
          const row = await hold(tx, req.user, req.params.id);
          if (name !== undefined && name !== row.name) {
            await tx
              .update(stockCategories)
              .set({ name, updatedAt: new Date() })
              .where(eq(stockCategories.id, row.id));
            await recordCategoryChange(tx, req.user, row, {
              kind: 'renamed',
              before: row.name,
              after: name,
            });
            row.name = name;
          }
          if (isActive === false && row.isActive) await archive(tx, req.user, row);
          if (isActive === true && !row.isActive) {
            await tx
              .update(stockCategories)
              .set({ isActive: true, updatedAt: new Date() })
              .where(eq(stockCategories.id, row.id));
            await recordCategoryChange(tx, req.user, row, { kind: 'restored', after: row.name });
          }
          return one(tx, row.businessId, row.id);
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw nameTaken(name!);
        throw err;
      }
    },
  );

  app.post(
    '/stock-categories/:id/move-items',
    {
      preHandler: change,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary:
          'Move the items in use to another category or to none, and archive this one when asked (posts nothing)',
        security: bearer,
        params: z.object({ id: uuidSchema }),
        body: moveCategoryItemsSchema,
        response: { 200: stockCategoryRowSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { toCategoryId, archive: thenArchive } = req.body;
        const { id } = req.params;
        if (toCategoryId === id)
          throw new AppError(400, 'SAME_CATEGORY', 'Choose another category for the items');
        // Both held, always in the same order, so two moves cannot wait for each other.
        await tx
          .select({ id: stockCategories.id })
          .from(stockCategories)
          .where(inArray(stockCategories.id, toCategoryId ? [id, toCategoryId] : [id]))
          .orderBy(asc(stockCategories.id))
          .for('update');
        const from = await hold(tx, req.user, id);
        let to: typeof from | null = null;
        if (toCategoryId) {
          [to = null] = await tx
            .select()
            .from(stockCategories)
            .where(
              and(
                eq(stockCategories.id, toCategoryId),
                eq(stockCategories.businessId, from.businessId),
              ),
            );
          if (!to)
            throw new AppError(400, 'INVALID_REFERENCE', 'Unknown category for this business');
          if (!to.isActive) throw archivedCategory(to.name);
        }
        const moved = await tx
          .update(stockItems)
          .set({ categoryId: toCategoryId, updatedAt: new Date() })
          .where(and(eq(stockItems.categoryId, from.id), eq(stockItems.isActive, true)))
          .returning({ id: stockItems.id });
        if (moved.length > 0)
          await recordCategoryChange(tx, req.user, from, {
            kind: 'items_moved',
            before: from.name,
            after: to?.name ?? null,
            toCategoryId,
            items: moved.length,
          });
        if (thenArchive && from.isActive) await archive(tx, req.user, from);
        return one(tx, from.businessId, from.id);
      }),
  );
};
