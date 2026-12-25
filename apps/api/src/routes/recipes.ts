import { schema } from '@tably/db/pg';
import {
  errorResponseSchema,
  RECIPE_TARGETS,
  recipeCostsSchema,
  recipeDetailSchema,
  recipeInputSchema,
  recipeVersionSchema,
  uuidSchema,
  type RecipeCostRow,
  type RecipeCosts,
  type RecipeDetail,
  type RecipeTargetKind,
  type RecipeVersion,
  type StockBaseUnit,
} from '@tably/domain';
import {
  checkNesting,
  ONE_PORTION,
  recipeCost,
  StockError,
  type Recipe,
  type SubRecipeLookup,
} from '@tably/stock';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AccessClaims } from '../auth/claims';
import { assertBusinessWide, assertLocationAccess } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { AppError, forbidden, notFound } from '../errors';
import { asRecipe, loadCosts, loadRecipeBook, versionDto, type RecipeBook } from '../stock/recipes';

const {
  businesses,
  locations,
  memberships,
  users,
  menuItems,
  menuCategories,
  modifierGroups,
  modifierOptions,
  itemModifierGroups,
  stockItems,
  recipes,
  recipeLines,
} = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const businessParam = z.object({ businessId: uuidSchema });
const locationQuery = z.object({ locationId: uuidSchema.optional() });

interface Target {
  kind: RecipeTargetKind;
  id: string;
  name: string;
  priceMinor: number | null;
  baseUnit: StockBaseUnit | null;
  context: string;
}

export const recipeRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const view = app.requirePermission('inventory:view');
  const manage = app.requirePermission('inventory:manage');

  async function requireBusiness(tx: Tx, businessId: string) {
    const [b] = await tx
      .select({ id: businesses.id })
      .from(businesses)
      .where(eq(businesses.id, businessId));
    if (!b) throw notFound('Business not found');
  }

  /** Reading: anyone whose access reaches the business. */
  async function assertCanView(tx: Tx, c: AccessClaims, businessId: string) {
    if (c.bid && c.bid !== businessId)
      throw forbidden('That business is outside your access', 'OUT_OF_SCOPE');
    if (c.lid) {
      const [loc] = await tx
        .select({ businessId: locations.businessId })
        .from(locations)
        .where(eq(locations.id, c.lid));
      if (!loc || loc.businessId !== businessId)
        throw forbidden('That business is outside your access', 'OUT_OF_SCOPE');
    }
  }

  /** The location whose average costs price the recipe (it must be in the business and reachable). */
  async function costLocation(
    tx: Tx,
    req: FastifyRequest,
    businessId: string,
    locationId: string | undefined,
  ) {
    if (!locationId) return null;
    const [loc] = await tx.select().from(locations).where(eq(locations.id, locationId));
    if (!loc || loc.businessId !== businessId) throw notFound('Location not found');
    assertLocationAccess(req.user, loc);
    return loc;
  }

  async function targetOf(
    tx: Tx,
    businessId: string,
    kind: RecipeTargetKind,
    id: string,
  ): Promise<Target> {
    if (kind === 'menu_item') {
      const [row] = await tx
        .select({ item: menuItems, category: menuCategories.name })
        .from(menuItems)
        .innerJoin(menuCategories, eq(menuCategories.id, menuItems.categoryId))
        .where(and(eq(menuItems.id, id), eq(menuItems.businessId, businessId)));
      if (!row) throw notFound('Menu item not found');
      return {
        kind,
        id,
        name: row.item.name,
        priceMinor: row.item.basePriceMinor,
        baseUnit: null,
        context: row.category,
      };
    }
    if (kind === 'modifier_option') {
      const [row] = await tx
        .select({ option: modifierOptions, group: modifierGroups.name })
        .from(modifierOptions)
        .innerJoin(modifierGroups, eq(modifierGroups.id, modifierOptions.groupId))
        .where(and(eq(modifierOptions.id, id), eq(modifierGroups.businessId, businessId)));
      if (!row) throw notFound('Modifier option not found');
      return {
        kind,
        id,
        name: row.option.name,
        priceMinor: row.option.priceDeltaMinor,
        baseUnit: null,
        context: row.group,
      };
    }
    const [row] = await tx
      .select()
      .from(stockItems)
      .where(and(eq(stockItems.id, id), eq(stockItems.businessId, businessId)));
    if (!row) throw notFound('Stock item not found');
    if (!row.isPrepared)
      throw new AppError(
        400,
        'NOT_PREPARED',
        'Only a prepared item (made in house) has a recipe: mark it as prepared first',
      );
    return {
      kind,
      id,
      name: row.name,
      priceMinor: null,
      baseUnit: row.baseUnit as StockBaseUnit,
      context: 'Prepared item',
    };
  }

  /** One portion (or one batch of a prepared item) of the version in force now, at the location's costs. */
  function costOf(
    version: RecipeVersion | null,
    kind: RecipeTargetKind,
    book: RecipeBook,
    costs: Awaited<ReturnType<typeof loadCosts>> | null,
    now: Date,
  ): RecipeCostRow | null {
    if (!version || !costs) return null;
    try {
      const recipe = asRecipe(version);
      const c = recipeCost(
        recipe,
        kind === 'stock_item' ? recipe.yieldMilli : ONE_PORTION,
        costs,
        book.subRecipesAt(now),
      );
      return {
        costMinor: c.costMinor,
        complete: c.complete,
        lines: c.lines.map((l) => ({ stockItemId: l.stockItemId, costMinor: l.costMinor })),
        missing: [...c.missing],
      };
    } catch (err) {
      // a broken nesting (made before a check existed) must not hide the recipe
      if (err instanceof StockError) return null;
      throw err;
    }
  }

  async function whoAmI(tx: Tx, membershipId: string) {
    const [row] = await tx
      .select({ name: users.displayName })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.id, membershipId));
    return row?.name ?? 'Staff';
  }

  // ─── reading ───────────────────────────────────────────────────────────────

  app.get(
    '/businesses/:businessId/recipes/:kind/:id',
    {
      preHandler: view,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary:
          'The recipe of a menu item, modifier option or prepared item, with its versions and cost',
        security: bearer,
        params: businessParam.extend({ kind: z.enum(RECIPE_TARGETS), id: uuidSchema }),
        querystring: locationQuery,
        response: { 200: recipeDetailSchema, ...errors },
      },
    },
    async (req): Promise<RecipeDetail> =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId, kind, id } = req.params;
        await requireBusiness(tx, businessId);
        await assertCanView(tx, req.user, businessId);
        const target = await targetOf(tx, businessId, kind, id);
        const loc = await costLocation(tx, req, businessId, req.query.locationId);
        const book = await loadRecipeBook(tx, businessId);
        const costs = loc ? await loadCosts(tx, businessId, loc.id) : null;
        const now = new Date();
        const current = book.at(kind, id, now);

        const modifiers: RecipeDetail['modifiers'] = [];
        if (kind === 'menu_item') {
          const options = await tx
            .select({
              id: modifierOptions.id,
              name: modifierOptions.name,
              priceDeltaMinor: modifierOptions.priceDeltaMinor,
              groupName: modifierGroups.name,
            })
            .from(itemModifierGroups)
            .innerJoin(modifierGroups, eq(modifierGroups.id, itemModifierGroups.groupId))
            .innerJoin(modifierOptions, eq(modifierOptions.groupId, modifierGroups.id))
            .where(
              and(
                eq(itemModifierGroups.itemId, id),
                eq(modifierGroups.isActive, true),
                eq(modifierOptions.isActive, true),
              ),
            )
            .orderBy(
              asc(itemModifierGroups.sortOrder),
              asc(modifierOptions.sortOrder),
              asc(modifierOptions.name),
            );
          for (const o of options) {
            const v = book.at('modifier_option', o.id, now);
            modifiers.push({
              optionId: o.id,
              name: o.name,
              groupName: o.groupName,
              priceDeltaMinor: o.priceDeltaMinor,
              current: v ? versionDto(v) : null,
              cost: costOf(v, 'modifier_option', book, costs, now),
            });
          }
        }

        const unitCosts: RecipeDetail['unitCosts'] = [];
        if (costs) {
          const all = await tx
            .select({ id: stockItems.id, isPrepared: stockItems.isPrepared })
            .from(stockItems)
            .where(eq(stockItems.businessId, businessId));
          for (const s of all) {
            const v = s.isPrepared ? book.at('stock_item', s.id, now) : null;
            const batch = v ? costOf(v, 'stock_item', book, costs, now) : null;
            const level =
              v && batch?.complete
                ? { qtyMilli: v.yieldMilli, valueMinor: batch.costMinor }
                : costs(s.id);
            if (level && level.qtyMilli > 0) unitCosts.push({ stockItemId: s.id, ...level });
          }
        }

        return {
          target,
          current: current ? versionDto(current) : null,
          versions: book.versions(kind, id).map(versionDto),
          cost: costOf(current, kind, book, costs, now),
          modifiers,
          unitCosts,
        };
      }),
  );

  app.get(
    '/businesses/:businessId/recipe-costs',
    {
      preHandler: view,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'Cost of one portion of every menu item and option with a recipe, at a location',
        security: bearer,
        params: businessParam,
        querystring: z.object({ locationId: uuidSchema }),
        response: { 200: recipeCostsSchema, ...errors },
      },
    },
    async (req): Promise<RecipeCosts> =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        await requireBusiness(tx, businessId);
        await assertCanView(tx, req.user, businessId);
        const loc = await costLocation(tx, req, businessId, req.query.locationId);
        if (!loc) throw notFound('Location not found');
        const book = await loadRecipeBook(tx, businessId);
        const costs = await loadCosts(tx, businessId, loc.id);
        const now = new Date();
        const ids = await tx
          .select({ id: menuItems.id })
          .from(menuItems)
          .where(eq(menuItems.businessId, businessId));
        const options = await tx
          .select({ id: modifierOptions.id })
          .from(modifierOptions)
          .innerJoin(modifierGroups, eq(modifierGroups.id, modifierOptions.groupId))
          .where(eq(modifierGroups.businessId, businessId));
        const items: RecipeCosts['items'] = [];
        for (const { id } of ids) {
          const c = costOf(book.at('menu_item', id, now), 'menu_item', book, costs, now);
          if (c) items.push({ menuItemId: id, costMinor: c.costMinor, complete: c.complete });
        }
        const opts: RecipeCosts['options'] = [];
        for (const { id } of options) {
          const c = costOf(
            book.at('modifier_option', id, now),
            'modifier_option',
            book,
            costs,
            now,
          );
          if (c) opts.push({ optionId: id, costMinor: c.costMinor, complete: c.complete });
        }
        return { locationId: loc.id, items, options: opts };
      }),
  );

  // ─── saving a version ──────────────────────────────────────────────────────

  app.post(
    '/businesses/:businessId/recipes',
    {
      preHandler: manage,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'Save a new version of a recipe (sales before it starts keep the old one)',
        security: bearer,
        params: businessParam,
        body: recipeInputSchema,
        response: { 201: recipeVersionSchema, ...errors },
      },
    },
    async (req, reply) => {
      const { businessId } = req.params;
      assertBusinessWide(req.user, businessId);
      const b = req.body;
      const validFrom = b.validFrom ? new Date(b.validFrom) : new Date();
      const version = await withTenant(db, req.user.org, async (tx) => {
        await requireBusiness(tx, businessId);
        const target = await targetOf(tx, businessId, b.target.kind, b.target.id);
        const recipe: Recipe = {
          yieldMilli: b.yieldMilli,
          lines: b.lines.map((l) => ({
            stockItemId: l.stockItemId,
            qtyMilli: l.qtyMilli,
            wastePpm: l.wastePpm ?? 0,
          })),
        };

        // every ingredient is a stock item of this business, still in use
        const itemIds = [...new Set(recipe.lines.map((l) => l.stockItemId))];
        const found = itemIds.length
          ? await tx
              .select({ id: stockItems.id, isActive: stockItems.isActive, name: stockItems.name })
              .from(stockItems)
              .where(and(eq(stockItems.businessId, businessId), inArray(stockItems.id, itemIds)))
          : [];
        if (found.length !== itemIds.length)
          throw new AppError(400, 'INVALID_REFERENCE', 'An ingredient is not a stock item here');
        const archived = found.find((f) => !f.isActive);
        if (archived)
          throw new AppError(
            409,
            'ITEM_ARCHIVED',
            `“${archived.name}” is archived: bring it back or use another item`,
          );

        // no cycle and not too deep, with the newest version of every prepared item
        const book = await loadRecipeBook(tx, businessId);
        const latest: SubRecipeLookup = (id) => {
          if (target.kind === 'stock_item' && id === target.id) return recipe;
          const v = book.latest('stock_item', id);
          return v ? asRecipe(v) : null;
        };
        checkNesting(recipe, latest, target.kind === 'stock_item' ? target.id : undefined);

        const [row] = await tx
          .insert(recipes)
          .values({
            orgId: req.user.org,
            businessId,
            menuItemId: target.kind === 'menu_item' ? target.id : null,
            modifierOptionId: target.kind === 'modifier_option' ? target.id : null,
            stockItemId: target.kind === 'stock_item' ? target.id : null,
            validFrom,
            yieldMilli: recipe.yieldMilli,
            note: b.note || null,
            createdByName: await whoAmI(tx, req.user.mid),
          })
          .returning();
        if (!row) throw new Error('recipe insert returned nothing');
        if (recipe.lines.length)
          await tx.insert(recipeLines).values(
            recipe.lines.map((l, position) => ({
              orgId: req.user.org,
              recipeId: row.id,
              position,
              stockItemId: l.stockItemId,
              qtyMilli: l.qtyMilli,
              wastePpm: l.wastePpm,
            })),
          );
        return {
          id: row.id,
          validFrom: row.validFrom.toISOString(),
          yieldMilli: row.yieldMilli,
          note: row.note,
          createdByName: row.createdByName,
          createdAt: row.createdAt.toISOString(),
          lines: [...recipe.lines],
        } satisfies RecipeVersion;
      });
      return reply.code(201).send(version);
    },
  );
};
