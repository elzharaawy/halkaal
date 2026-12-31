import { schema } from '@tably/db/pg';
import {
  accountSummarySchema,
  bulkMenuEditSchema,
  bulkMenuResultSchema,
  DEFAULT_COURSE_NAMES,
  businessMenuSchema,
  errorResponseSchema,
  itemOverrideInputSchema,
  menuCategoryInputSchema,
  menuCategorySchema,
  menuItemInputSchema,
  menuItemSchema,
  modifierGroupInputSchema,
  modifierGroupSchema,
  posMenuSchema,
  stationInputSchema,
  stationSchema,
  taxCategoryInputSchema,
  taxCategorySchema,
  updateCourseNamesSchema,
  uuidSchema,
  type BusinessMenu,
  type PosMenu,
} from '@tably/domain';
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AccessClaims } from '../auth/claims';
import {
  assertBusinessExists,
  assertBusinessWide,
  canAccessLocation,
  conflict,
  isUniqueViolation,
} from '../authz';
import { setAvailability } from '../availability';
import { withTenant, type Db, type Tx } from '../db';
import { AppError, forbidden, notFound } from '../errors';
import { DISCOUNT_ACCOUNT } from '../ledger/postings';
import { posDiscounts } from './discounts';

const {
  businesses,
  locations,
  accounts,
  taxCategories,
  kitchenStations,
  menuCategories,
  menuItems,
  itemLocationOverrides,
  modifierGroups,
  modifierOptions,
  itemModifierGroups,
  recipes,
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
const idParam = z.object({ id: uuidSchema });

const itemUpdateSchema = menuItemInputSchema
  .omit({ modifierGroupIds: true })
  .partial()
  .extend({ modifierGroupIds: z.array(uuidSchema).max(20).optional() });

const definedOnly = (obj: object) =>
  Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));

/** Everything HQ's menu builder shows for one business. */
export async function loadBusinessMenu(tx: Tx, businessId: string): Promise<BusinessMenu> {
  // One after another: a transaction is one connection, and pg forbids overlapping queries on it.
  const [biz] = await tx
    .select({
      courseNames: businesses.courseNames,
      defaultTaxCategoryId: businesses.defaultTaxCategoryId,
    })
    .from(businesses)
    .where(eq(businesses.id, businessId));
  const taxes = await tx
    .select()
    .from(taxCategories)
    .where(eq(taxCategories.businessId, businessId))
    .orderBy(asc(taxCategories.ratePpm), asc(taxCategories.name));
  const stations = await tx
    .select()
    .from(kitchenStations)
    .where(eq(kitchenStations.businessId, businessId))
    .orderBy(asc(kitchenStations.sortOrder), asc(kitchenStations.name));
  const categories = await tx
    .select()
    .from(menuCategories)
    .where(eq(menuCategories.businessId, businessId))
    .orderBy(asc(menuCategories.sortOrder), asc(menuCategories.name));
  const revenueAccounts = await tx
    .select({ id: accounts.id, code: accounts.code, name: accounts.name })
    .from(accounts)
    .where(
      and(
        eq(accounts.businessId, businessId),
        eq(accounts.type, 'revenue'),
        eq(accounts.isActive, true),
        ne(accounts.code, DISCOUNT_ACCOUNT),
      ),
    )
    .orderBy(asc(accounts.code));
  const items = await tx
    .select()
    .from(menuItems)
    .where(eq(menuItems.businessId, businessId))
    .orderBy(asc(menuItems.sortOrder), asc(menuItems.name));
  const groups = await tx
    .select()
    .from(modifierGroups)
    .where(eq(modifierGroups.businessId, businessId))
    .orderBy(asc(modifierGroups.name));
  const options = await tx
    .select({ o: modifierOptions })
    .from(modifierOptions)
    .innerJoin(modifierGroups, eq(modifierGroups.id, modifierOptions.groupId))
    .where(eq(modifierGroups.businessId, businessId))
    .orderBy(asc(modifierOptions.sortOrder), asc(modifierOptions.name));
  const links = await tx
    .select({ l: itemModifierGroups })
    .from(itemModifierGroups)
    .innerJoin(menuItems, eq(menuItems.id, itemModifierGroups.itemId))
    .where(eq(menuItems.businessId, businessId))
    .orderBy(asc(itemModifierGroups.sortOrder));
  const overrides = await tx
    .select()
    .from(itemLocationOverrides)
    .where(eq(itemLocationOverrides.businessId, businessId));

  return {
    businessId,
    courseNames: biz?.courseNames ?? [...DEFAULT_COURSE_NAMES],
    taxCategories: taxes.map((t) => ({
      id: t.id,
      name: t.name,
      ratePpm: t.ratePpm,
      isActive: t.isActive,
    })),
    defaultTaxCategoryId: biz?.defaultTaxCategoryId ?? null,
    stations: stations.map((s) => ({
      id: s.id,
      name: s.name,
      sortOrder: s.sortOrder,
      isActive: s.isActive,
    })),
    categories: categories.map((c) => ({
      id: c.id,
      name: c.name,
      sortOrder: c.sortOrder,
      revenueAccountId: c.revenueAccountId,
      isAlcohol: c.isAlcohol,
      isActive: c.isActive,
    })),
    revenueAccounts,
    items: items.map((i) => ({
      id: i.id,
      categoryId: i.categoryId,
      taxCategoryId: i.taxCategoryId,
      stationId: i.stationId,
      name: i.name,
      description: i.description,
      basePriceMinor: i.basePriceMinor,
      sortOrder: i.sortOrder,
      isActive: i.isActive,
      online: i.online,
      photoId: i.photoId,
      modifierGroupIds: links.filter((x) => x.l.itemId === i.id).map((x) => x.l.groupId),
      overrides: overrides
        .filter((o) => o.itemId === i.id)
        .map((o) => ({
          locationId: o.locationId,
          priceMinor: o.priceMinor,
          isAvailable: o.isAvailable,
        })),
    })),
    modifierGroups: groups.map((g) => ({
      id: g.id,
      name: g.name,
      minSelect: g.minSelect,
      maxSelect: g.maxSelect,
      isActive: g.isActive,
      options: options
        .filter((x) => x.o.groupId === g.id)
        .map((x) => ({
          id: x.o.id,
          name: x.o.name,
          priceDeltaMinor: x.o.priceDeltaMinor,
          sortOrder: x.o.sortOrder,
          isActive: x.o.isActive,
        })),
    })),
  };
}

/** The menu a location sells: active things only, prices resolved through location overrides. */
export async function loadPosMenu(
  tx: Tx,
  locationId: string,
  /** The Relay's copy keeps items 86'd at this location (it lists them in unavailableItemIds). */
  opts: { includeUnavailable?: boolean } = {},
): Promise<PosMenu> {
  const [loc] = await tx.select().from(locations).where(eq(locations.id, locationId));
  if (!loc) throw notFound('Location not found');
  const [biz] = await tx
    .select({ currency: businesses.currency })
    .from(businesses)
    .where(eq(businesses.id, loc.businessId));
  const menu = await loadBusinessMenu(tx, loc.businessId);

  const groupsById = new Map(menu.modifierGroups.filter((g) => g.isActive).map((g) => [g.id, g]));
  const taxById = new Map(menu.taxCategories.map((t) => [t.id, t]));

  return {
    locationId,
    businessId: loc.businessId,
    currency: biz?.currency ?? 'USD',
    courseNames: menu.courseNames,
    taxCategories: menu.taxCategories.map((t) => ({ id: t.id, name: t.name, ratePpm: t.ratePpm })),
    stations: menu.stations.filter((s) => s.isActive).map((s) => ({ id: s.id, name: s.name })),
    discounts: await posDiscounts(tx, loc.businessId),
    protectWaiterBills: loc.protectWaiterBills,
    checkPayments: loc.checkPayments,
    categories: menu.categories
      .filter((c) => c.isActive)
      .map((c) => ({
        id: c.id,
        name: c.name,
        alcohol: c.isAlcohol,
        items: menu.items
          .filter((i) => i.categoryId === c.id && i.isActive && taxById.has(i.taxCategoryId))
          .flatMap((i) => {
            const override = i.overrides.find((o) => o.locationId === locationId);
            if (override && !override.isAvailable && !opts.includeUnavailable) return [];
            return [
              {
                id: i.id,
                name: i.name,
                description: i.description,
                priceMinor: override?.priceMinor ?? i.basePriceMinor,
                photoId: i.photoId,
                taxCategoryId: i.taxCategoryId,
                stationId: i.stationId,
                modifierGroups: i.modifierGroupIds.flatMap((gid) => {
                  const g = groupsById.get(gid);
                  if (!g) return [];
                  return [
                    {
                      id: g.id,
                      name: g.name,
                      minSelect: g.minSelect,
                      maxSelect: g.maxSelect,
                      options: g.options
                        .filter((o) => o.isActive)
                        .map((o) => ({
                          id: o.id,
                          name: o.name,
                          priceDeltaMinor: o.priceDeltaMinor,
                        })),
                    },
                  ];
                }),
              },
            ];
          }),
      })),
  };
}

export const menuRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const manage = app.requirePermission('menu:manage');

  async function requireBusiness(tx: Tx, businessId: string) {
    const [b] = await tx
      .select({ id: businesses.id })
      .from(businesses)
      .where(eq(businesses.id, businessId));
    if (!b) throw notFound('Business not found');
  }

  /** Run a write; turn a unique-name clash into a clean 409. */
  async function guarded<T>(fn: () => Promise<T>, what: string): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (isUniqueViolation(err))
        throw conflict(`Another ${what} already has that name`, 'DUPLICATE_NAME');
      throw err;
    }
  }

  /** Referenced rows must belong to the same business (composite FKs only check the organisation). */
  async function assertSameBusiness(
    tx: Tx,
    businessId: string,
    refs: {
      categoryId?: string;
      taxCategoryId?: string;
      stationId?: string | null;
      groupIds?: string[];
      accountId?: string | null;
    },
  ) {
    const bad = (what: string) =>
      new AppError(400, 'INVALID_REFERENCE', `Unknown ${what} for this business`);
    if (refs.categoryId) {
      const [r] = await tx
        .select({ id: menuCategories.id })
        .from(menuCategories)
        .where(
          and(eq(menuCategories.id, refs.categoryId), eq(menuCategories.businessId, businessId)),
        );
      if (!r) throw bad('category');
    }
    if (refs.taxCategoryId) {
      const [r] = await tx
        .select({ id: taxCategories.id })
        .from(taxCategories)
        .where(
          and(eq(taxCategories.id, refs.taxCategoryId), eq(taxCategories.businessId, businessId)),
        );
      if (!r) throw bad('tax category');
    }
    if (refs.stationId) {
      const [r] = await tx
        .select({ id: kitchenStations.id })
        .from(kitchenStations)
        .where(
          and(eq(kitchenStations.id, refs.stationId), eq(kitchenStations.businessId, businessId)),
        );
      if (!r) throw bad('station');
    }
    if (refs.groupIds && refs.groupIds.length > 0) {
      const rows = await tx
        .select({ id: modifierGroups.id })
        .from(modifierGroups)
        .where(
          and(inArray(modifierGroups.id, refs.groupIds), eq(modifierGroups.businessId, businessId)),
        );
      if (rows.length !== new Set(refs.groupIds).size) throw bad('modifier group');
    }
    if (refs.accountId) {
      const [r] = await tx
        .select({ type: accounts.type, code: accounts.code, isActive: accounts.isActive })
        .from(accounts)
        .where(and(eq(accounts.id, refs.accountId), eq(accounts.businessId, businessId)));
      if (!r) throw bad('account');
      if (r.type !== 'revenue')
        throw new AppError(400, 'INVALID_REFERENCE', 'Sales must post to a revenue account');
      if (r.code === DISCOUNT_ACCOUNT)
        throw new AppError(
          400,
          'INVALID_REFERENCE',
          'Tably posts discounts to this account: choose another one for sales',
        );
      if (!r.isActive)
        throw new AppError(
          400,
          'INVALID_REFERENCE',
          'This account is archived: choose another one',
        );
    }
  }

  /** A row the caller is allowed to change (business-wide access to the row's business). */
  const manageable = <T extends { businessId: string }>(
    c: AccessClaims,
    row: T | undefined,
    what: string,
  ): T => {
    if (!row) throw notFound(`${what} not found`);
    assertBusinessWide(c, row.businessId);
    return row;
  };

  // ─── read ──────────────────────────────────────────────────────────────────

  app.get(
    '/businesses/:businessId/menu',
    {
      preHandler: manage,
      schema: {
        tags: ['menu'],
        summary: 'The whole menu setup of a business',
        security: bearer,
        params: businessParam,
        response: { 200: businessMenuSchema, ...errors },
      },
    },
    async (req) => {
      assertBusinessWide(req.user, req.params.businessId);
      return withTenant(db, req.user.org, async (tx) => {
        await requireBusiness(tx, req.params.businessId);
        return loadBusinessMenu(tx, req.params.businessId);
      });
    },
  );

  app.get(
    '/businesses/:businessId/revenue-accounts',
    {
      preHandler: manage,
      schema: {
        tags: ['menu'],
        summary: 'Revenue accounts a category can post sales to',
        security: bearer,
        params: businessParam,
        response: { 200: z.object({ accounts: z.array(accountSummarySchema) }), ...errors },
      },
    },
    async (req) => {
      assertBusinessWide(req.user, req.params.businessId);
      const rows = await withTenant(db, req.user.org, async (tx) => {
        await assertBusinessExists(tx, req.params.businessId);
        return tx
          .select({
            id: accounts.id,
            code: accounts.code,
            name: accounts.name,
            type: accounts.type,
          })
          .from(accounts)
          .where(
            and(
              eq(accounts.businessId, req.params.businessId),
              eq(accounts.type, 'revenue'),
              // Discounts are taken off sales there; nothing is sold into it.
              ne(accounts.code, DISCOUNT_ACCOUNT),
              eq(accounts.isActive, true),
            ),
          )
          .orderBy(asc(accounts.code));
      });
      return { accounts: rows };
    },
  );

  /** For POS devices and managers: the menu as one location sells it. */
  const canReadPosMenu = async (req: FastifyRequest) => {
    await app.requireAuth(req);
    if (!req.user.perms.includes('pos:use') && !req.user.perms.includes('menu:manage')) {
      throw forbidden('Missing permission pos:use', 'MISSING_PERMISSION');
    }
  };
  app.get(
    '/locations/:locationId/menu',
    {
      preHandler: canReadPosMenu,
      schema: {
        tags: ['menu'],
        summary: 'The menu as this location sells it (resolved prices, unavailable items removed)',
        security: bearer,
        params: z.object({ locationId: uuidSchema }),
        response: { 200: posMenuSchema, ...errors },
      },
    },
    async (req) => {
      const c = req.user;
      return withTenant(db, c.org, async (tx) => {
        const [loc] = await tx
          .select()
          .from(locations)
          .where(eq(locations.id, req.params.locationId));
        if (!loc) throw notFound('Location not found');
        if (!canAccessLocation(c, loc))
          throw forbidden('That location is outside your access', 'OUT_OF_SCOPE');
        return loadPosMenu(tx, loc.id);
      });
    },
  );

  // ─── course names ──────────────────────────────────────────────────────────

  app.put(
    '/businesses/:businessId/course-names',
    {
      preHandler: manage,
      schema: {
        tags: ['menu'],
        summary:
          'Name the courses (course 1 first); terminals and kitchen displays show these names',
        security: bearer,
        params: businessParam,
        body: updateCourseNamesSchema,
        response: { 200: updateCourseNamesSchema, ...errors },
      },
    },
    async (req) => {
      assertBusinessWide(req.user, req.params.businessId);
      return withTenant(db, req.user.org, async (tx) => {
        await requireBusiness(tx, req.params.businessId);
        const [row] = await tx
          .update(businesses)
          .set({ courseNames: req.body.courseNames, updatedAt: new Date() })
          .where(eq(businesses.id, req.params.businessId))
          .returning({ courseNames: businesses.courseNames });
        return { courseNames: row!.courseNames };
      });
    },
  );

  // ─── tax categories ────────────────────────────────────────────────────────

  const taxDto = (r: typeof taxCategories.$inferSelect) => ({
    id: r.id,
    name: r.name,
    ratePpm: r.ratePpm,
    isActive: r.isActive,
  });

  /** A business without a default tax rate takes this one; a default somebody has is never changed here. */
  const defaultIfNone = (tx: Tx, rate: typeof taxCategories.$inferSelect) =>
    tx
      .update(businesses)
      .set({ defaultTaxCategoryId: rate.id })
      .where(and(eq(businesses.id, rate.businessId), isNull(businesses.defaultTaxCategoryId)));

  app.post(
    '/businesses/:businessId/tax-categories',
    {
      preHandler: manage,
      schema: {
        tags: ['menu'],
        summary: "Add a tax rate (a business's first one becomes its default)",
        security: bearer,
        params: businessParam,
        body: taxCategoryInputSchema,
        response: { 201: taxCategorySchema, ...errors },
      },
    },
    async (req, reply) => {
      assertBusinessWide(req.user, req.params.businessId);
      const row = await guarded(
        () =>
          withTenant(db, req.user.org, async (tx) => {
            await requireBusiness(tx, req.params.businessId);
            const [r] = await tx
              .insert(taxCategories)
              .values({
                orgId: req.user.org,
                businessId: req.params.businessId,
                name: req.body.name,
                ratePpm: req.body.ratePpm,
                isActive: req.body.isActive ?? true,
              })
              .returning();
            if (r!.isActive) await defaultIfNone(tx, r!);
            return r!;
          }),
        'tax category',
      );
      return reply.code(201).send(taxDto(row));
    },
  );

  app.patch(
    '/tax-categories/:id',
    {
      preHandler: manage,
      schema: {
        tags: ['menu'],
        summary: 'Edit a tax rate',
        security: bearer,
        params: idParam,
        body: taxCategoryInputSchema.partial(),
        response: { 200: taxCategorySchema, ...errors },
      },
    },
    async (req) =>
      guarded(
        () =>
          withTenant(db, req.user.org, async (tx) => {
            const [found] = await tx
              .select()
              .from(taxCategories)
              .where(eq(taxCategories.id, req.params.id));
            const existing = manageable(req.user, found, 'Tax category');
            const set = definedOnly(req.body);
            if (req.body.isActive === false) {
              const [biz] = await tx
                .select({ defaultId: businesses.defaultTaxCategoryId })
                .from(businesses)
                .where(eq(businesses.id, existing.businessId))
                .for('update');
              if (biz?.defaultId === existing.id)
                throw conflict(
                  'This is the default tax rate: choose another default in Settings first',
                  'DEFAULT_TAX_RATE',
                );
            }
            const [row] = Object.keys(set).length
              ? await tx
                  .update(taxCategories)
                  .set(set)
                  .where(eq(taxCategories.id, existing.id))
                  .returning()
              : [existing];
            if (row!.isActive) await defaultIfNone(tx, row!);
            return taxDto(row!);
          }),
        'tax category',
      ),
  );

  // ─── stations ──────────────────────────────────────────────────────────────

  const stationDto = (r: typeof kitchenStations.$inferSelect) => ({
    id: r.id,
    name: r.name,
    sortOrder: r.sortOrder,
    isActive: r.isActive,
  });

  app.post(
    '/businesses/:businessId/stations',
    {
      preHandler: manage,
      schema: {
        tags: ['menu'],
        summary: 'Add a kitchen station',
        security: bearer,
        params: businessParam,
        body: stationInputSchema,
        response: { 201: stationSchema, ...errors },
      },
    },
    async (req, reply) => {
      assertBusinessWide(req.user, req.params.businessId);
      const row = await guarded(
        () =>
          withTenant(db, req.user.org, async (tx) => {
            await requireBusiness(tx, req.params.businessId);
            const [r] = await tx
              .insert(kitchenStations)
              .values({
                orgId: req.user.org,
                businessId: req.params.businessId,
                name: req.body.name,
                sortOrder: req.body.sortOrder ?? 0,
                isActive: req.body.isActive ?? true,
              })
              .returning();
            return r!;
          }),
        'station',
      );
      return reply.code(201).send(stationDto(row));
    },
  );

  app.patch(
    '/stations/:id',
    {
      preHandler: manage,
      schema: {
        tags: ['menu'],
        summary: 'Edit a kitchen station',
        security: bearer,
        params: idParam,
        body: stationInputSchema.partial(),
        response: { 200: stationSchema, ...errors },
      },
    },
    async (req) =>
      guarded(
        () =>
          withTenant(db, req.user.org, async (tx) => {
            const [found] = await tx
              .select()
              .from(kitchenStations)
              .where(eq(kitchenStations.id, req.params.id));
            const existing = manageable(req.user, found, 'Station');
            const set = definedOnly(req.body);
            const [row] = Object.keys(set).length
              ? await tx
                  .update(kitchenStations)
                  .set(set)
                  .where(eq(kitchenStations.id, existing.id))
                  .returning()
              : [existing];
            return stationDto(row!);
          }),
        'station',
      ),
  );

  // ─── categories ────────────────────────────────────────────────────────────

  const categoryDto = (r: typeof menuCategories.$inferSelect) => ({
    id: r.id,
    name: r.name,
    sortOrder: r.sortOrder,
    revenueAccountId: r.revenueAccountId,
    isAlcohol: r.isAlcohol,
    isActive: r.isActive,
  });

  app.post(
    '/businesses/:businessId/menu-categories',
    {
      preHandler: manage,
      schema: {
        tags: ['menu'],
        summary: 'Add a menu category',
        security: bearer,
        params: businessParam,
        body: menuCategoryInputSchema,
        response: { 201: menuCategorySchema, ...errors },
      },
    },
    async (req, reply) => {
      assertBusinessWide(req.user, req.params.businessId);
      const row = await guarded(
        () =>
          withTenant(db, req.user.org, async (tx) => {
            await requireBusiness(tx, req.params.businessId);
            await assertSameBusiness(tx, req.params.businessId, {
              accountId: req.body.revenueAccountId,
            });
            const [r] = await tx
              .insert(menuCategories)
              .values({
                orgId: req.user.org,
                businessId: req.params.businessId,
                name: req.body.name,
                sortOrder: req.body.sortOrder ?? 0,
                revenueAccountId: req.body.revenueAccountId ?? null,
                isAlcohol: req.body.isAlcohol ?? false,
                isActive: req.body.isActive ?? true,
              })
              .returning();
            return r!;
          }),
        'category',
      );
      return reply.code(201).send(categoryDto(row));
    },
  );

  app.patch(
    '/menu-categories/:id',
    {
      preHandler: manage,
      schema: {
        tags: ['menu'],
        summary: 'Edit or archive a menu category',
        security: bearer,
        params: idParam,
        body: menuCategoryInputSchema.partial(),
        response: { 200: menuCategorySchema, ...errors },
      },
    },
    async (req) =>
      guarded(
        () =>
          withTenant(db, req.user.org, async (tx) => {
            const [found] = await tx
              .select()
              .from(menuCategories)
              .where(eq(menuCategories.id, req.params.id));
            const existing = manageable(req.user, found, 'Category');
            if (req.body.revenueAccountId) {
              await assertSameBusiness(tx, existing.businessId, {
                accountId: req.body.revenueAccountId,
              });
            }
            const set = definedOnly(req.body);
            const [row] = Object.keys(set).length
              ? await tx
                  .update(menuCategories)
                  .set(set)
                  .where(eq(menuCategories.id, existing.id))
                  .returning()
              : [existing];
            return categoryDto(row!);
          }),
        'category',
      ),
  );

  // ─── modifier groups ───────────────────────────────────────────────────────

  async function groupDto(tx: Tx, groupId: string) {
    const [g] = await tx.select().from(modifierGroups).where(eq(modifierGroups.id, groupId));
    const opts = await tx
      .select()
      .from(modifierOptions)
      .where(eq(modifierOptions.groupId, groupId))
      .orderBy(asc(modifierOptions.sortOrder));
    return {
      id: g!.id,
      name: g!.name,
      minSelect: g!.minSelect,
      maxSelect: g!.maxSelect,
      isActive: g!.isActive,
      options: opts.map((o) => ({
        id: o.id,
        name: o.name,
        priceDeltaMinor: o.priceDeltaMinor,
        sortOrder: o.sortOrder,
        isActive: o.isActive,
      })),
    };
  }

  async function writeOptions(
    tx: Tx,
    orgId: string,
    groupId: string,
    options: z.infer<typeof modifierGroupInputSchema>['options'],
  ) {
    const existing = await tx
      .select({ id: modifierOptions.id })
      .from(modifierOptions)
      .where(eq(modifierOptions.groupId, groupId));
    const known = new Set(existing.map((e) => e.id));
    const keep = options.flatMap((o) => (o.id ? [o.id] : []));
    if (keep.some((id) => !known.has(id)))
      throw new AppError(400, 'INVALID_REFERENCE', 'Unknown option in this group');
    const removed = [...known].filter((id) => !keep.includes(id));
    if (removed.length > 0) {
      // An option with a recipe stays on record (past sales deduct with it): it is archived instead.
      const withRecipe = await tx
        .selectDistinct({ id: recipes.modifierOptionId })
        .from(recipes)
        .where(inArray(recipes.modifierOptionId, removed));
      const archive = withRecipe.flatMap((r) => (r.id ? [r.id] : []));
      if (archive.length > 0)
        await tx
          .update(modifierOptions)
          .set({ isActive: false })
          .where(inArray(modifierOptions.id, archive));
      const drop = removed.filter((id) => !archive.includes(id));
      if (drop.length > 0)
        await tx
          .delete(modifierOptions)
          .where(and(eq(modifierOptions.groupId, groupId), inArray(modifierOptions.id, drop)));
    }
    for (const [index, o] of options.entries()) {
      if (o.id) {
        await tx
          .update(modifierOptions)
          .set({
            name: o.name,
            priceDeltaMinor: o.priceDeltaMinor,
            sortOrder: index,
            isActive: o.isActive ?? true,
          })
          .where(eq(modifierOptions.id, o.id));
      } else {
        await tx.insert(modifierOptions).values({
          orgId,
          groupId,
          name: o.name,
          priceDeltaMinor: o.priceDeltaMinor,
          sortOrder: index,
          isActive: o.isActive ?? true,
        });
      }
    }
  }

  app.post(
    '/businesses/:businessId/modifier-groups',
    {
      preHandler: manage,
      schema: {
        tags: ['menu'],
        summary: 'Add a modifier group with its options',
        security: bearer,
        params: businessParam,
        body: modifierGroupInputSchema,
        response: { 201: modifierGroupSchema, ...errors },
      },
    },
    async (req, reply) => {
      assertBusinessWide(req.user, req.params.businessId);
      const dto = await guarded(
        () =>
          withTenant(db, req.user.org, async (tx) => {
            await requireBusiness(tx, req.params.businessId);
            const [g] = await tx
              .insert(modifierGroups)
              .values({
                orgId: req.user.org,
                businessId: req.params.businessId,
                name: req.body.name,
                minSelect: req.body.minSelect,
                maxSelect: req.body.maxSelect,
                isActive: req.body.isActive ?? true,
              })
              .returning({ id: modifierGroups.id });
            await writeOptions(
              tx,
              req.user.org,
              g!.id,
              req.body.options.map((o) => ({ ...o, id: undefined })),
            );
            return groupDto(tx, g!.id);
          }),
        'modifier group or option',
      );
      return reply.code(201).send(dto);
    },
  );

  app.put(
    '/modifier-groups/:id',
    {
      preHandler: manage,
      schema: {
        tags: ['menu'],
        summary: 'Replace a modifier group and its options',
        security: bearer,
        params: idParam,
        body: modifierGroupInputSchema,
        response: { 200: modifierGroupSchema, ...errors },
      },
    },
    async (req) =>
      guarded(
        () =>
          withTenant(db, req.user.org, async (tx) => {
            const [found] = await tx
              .select()
              .from(modifierGroups)
              .where(eq(modifierGroups.id, req.params.id));
            const existing = manageable(req.user, found, 'Modifier group');
            await tx
              .update(modifierGroups)
              .set({
                name: req.body.name,
                minSelect: req.body.minSelect,
                maxSelect: req.body.maxSelect,
                isActive: req.body.isActive ?? existing.isActive,
              })
              .where(eq(modifierGroups.id, existing.id));
            await writeOptions(tx, req.user.org, existing.id, req.body.options);
            return groupDto(tx, existing.id);
          }),
        'modifier group or option',
      ),
  );

  // ─── items ─────────────────────────────────────────────────────────────────

  async function linkGroups(tx: Tx, orgId: string, itemId: string, groupIds: string[]) {
    await tx.delete(itemModifierGroups).where(eq(itemModifierGroups.itemId, itemId));
    const unique = [...new Set(groupIds)];
    if (unique.length > 0) {
      await tx
        .insert(itemModifierGroups)
        .values(unique.map((groupId, sortOrder) => ({ orgId, itemId, groupId, sortOrder })));
    }
  }

  async function itemDto(tx: Tx, itemId: string) {
    const [i] = await tx.select().from(menuItems).where(eq(menuItems.id, itemId));
    const links = await tx
      .select()
      .from(itemModifierGroups)
      .where(eq(itemModifierGroups.itemId, itemId))
      .orderBy(asc(itemModifierGroups.sortOrder));
    const overrides = await tx
      .select()
      .from(itemLocationOverrides)
      .where(eq(itemLocationOverrides.itemId, itemId));
    return {
      id: i!.id,
      categoryId: i!.categoryId,
      taxCategoryId: i!.taxCategoryId,
      stationId: i!.stationId,
      name: i!.name,
      description: i!.description,
      basePriceMinor: i!.basePriceMinor,
      sortOrder: i!.sortOrder,
      isActive: i!.isActive,
      online: i!.online,
      photoId: i!.photoId,
      modifierGroupIds: links.map((l) => l.groupId),
      overrides: overrides.map((o) => ({
        locationId: o.locationId,
        priceMinor: o.priceMinor,
        isAvailable: o.isAvailable,
      })),
    };
  }

  app.post(
    '/businesses/:businessId/menu-items',
    {
      preHandler: manage,
      schema: {
        tags: ['menu'],
        summary: 'Add a menu item',
        security: bearer,
        params: businessParam,
        body: menuItemInputSchema,
        response: { 201: menuItemSchema, ...errors },
      },
    },
    async (req, reply) => {
      assertBusinessWide(req.user, req.params.businessId);
      const b = req.body;
      const dto = await guarded(
        () =>
          withTenant(db, req.user.org, async (tx) => {
            await requireBusiness(tx, req.params.businessId);
            await assertSameBusiness(tx, req.params.businessId, {
              categoryId: b.categoryId,
              taxCategoryId: b.taxCategoryId,
              stationId: b.stationId,
              groupIds: b.modifierGroupIds,
            });
            const [row] = await tx
              .insert(menuItems)
              .values({
                orgId: req.user.org,
                businessId: req.params.businessId,
                categoryId: b.categoryId,
                taxCategoryId: b.taxCategoryId,
                stationId: b.stationId ?? null,
                name: b.name,
                description: b.description ?? null,
                basePriceMinor: b.basePriceMinor,
                sortOrder: b.sortOrder ?? 0,
                isActive: b.isActive ?? true,
                online: b.online ?? true,
              })
              .returning({ id: menuItems.id });
            await linkGroups(tx, req.user.org, row!.id, b.modifierGroupIds);
            return itemDto(tx, row!.id);
          }),
        'item in that category',
      );
      return reply.code(201).send(dto);
    },
  );

  app.patch(
    '/menu-items/:id',
    {
      preHandler: manage,
      schema: {
        tags: ['menu'],
        summary: 'Edit, reprice or archive a menu item',
        security: bearer,
        params: idParam,
        body: itemUpdateSchema,
        response: { 200: menuItemSchema, ...errors },
      },
    },
    async (req) =>
      guarded(
        () =>
          withTenant(db, req.user.org, async (tx) => {
            const [found] = await tx
              .select()
              .from(menuItems)
              .where(eq(menuItems.id, req.params.id));
            const existing = manageable(req.user, found, 'Item');
            const { modifierGroupIds, ...fields } = req.body;
            await assertSameBusiness(tx, existing.businessId, {
              categoryId: fields.categoryId,
              taxCategoryId: fields.taxCategoryId,
              stationId: fields.stationId,
              groupIds: modifierGroupIds,
            });
            const set = definedOnly(fields);
            if (Object.keys(set).length > 0)
              await tx.update(menuItems).set(set).where(eq(menuItems.id, existing.id));
            if (modifierGroupIds) await linkGroups(tx, req.user.org, existing.id, modifierGroupIds);
            return itemDto(tx, existing.id);
          }),
        'item in that category',
      ),
  );

  // ─── bulk edit ─────────────────────────────────────────────────────────────

  app.patch(
    '/businesses/:businessId/menu-items/bulk',
    {
      preHandler: manage,
      schema: {
        tags: ['menu'],
        summary: 'Change prices, tax, stations and availability of many items at once: all or none',
        security: bearer,
        params: businessParam,
        body: bulkMenuEditSchema,
        response: { 200: bulkMenuResultSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const { businessId } = req.params;
        await requireBusiness(tx, businessId);
        assertBusinessWide(req.user, businessId);
        const edits = req.body.items;
        const ids = edits.map((e) => e.itemId);
        // In one order, so two people saving at once queue instead of blocking each other.
        const items = await tx
          .select()
          .from(menuItems)
          .where(and(inArray(menuItems.id, ids), eq(menuItems.businessId, businessId)))
          .orderBy(asc(menuItems.id))
          .for('update');
        const byId = new Map(items.map((i) => [i.id, i]));
        if (byId.size !== ids.length) throw notFound('Item not found');
        const venues = await tx
          .select({ id: locations.id })
          .from(locations)
          .where(and(eq(locations.businessId, businessId), eq(locations.kind, 'venue')));
        const known = new Set(venues.map((v) => v.id));
        if (edits.some((e) => e.locations?.some((l) => !known.has(l.locationId))))
          throw notFound('Location not found in this business');
        for (const id of new Set(edits.flatMap((e) => e.taxCategoryId?.to ?? [])))
          await assertSameBusiness(tx, businessId, { taxCategoryId: id });
        for (const id of new Set(edits.flatMap((e) => e.stationId?.to ?? [])))
          await assertSameBusiness(tx, businessId, { stationId: id });
        const overrides = await tx
          .select()
          .from(itemLocationOverrides)
          .where(inArray(itemLocationOverrides.itemId, ids));
        const at = (itemId: string, locationId: string) =>
          overrides.find((o) => o.itemId === itemId && o.locationId === locationId);

        // What was previewed must still be what is there: nobody's change in between is written over unseen.
        const stale = edits.filter((e) => {
          const i = byId.get(e.itemId)!;
          return (
            (e.basePriceMinor && e.basePriceMinor.from !== i.basePriceMinor) ||
            (e.taxCategoryId && e.taxCategoryId.from !== i.taxCategoryId) ||
            (e.stationId && e.stationId.from !== i.stationId) ||
            e.locations?.some((l) => {
              const o = at(e.itemId, l.locationId);
              return (
                (l.priceMinor && l.priceMinor.from !== (o?.priceMinor ?? null)) ||
                (l.isAvailable && l.isAvailable.from !== (o?.isAvailable ?? true))
              );
            })
          );
        });
        if (stale.length > 0) {
          const names = stale.map((e) => byId.get(e.itemId)!.name);
          throw new AppError(
            409,
            'MENU_CHANGED',
            `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''} changed since you opened this page. Nothing was saved: check the preview again.`,
            { itemIds: stale.map((e) => e.itemId) },
          );
        }

        for (const e of edits) {
          const set = definedOnly({
            basePriceMinor: e.basePriceMinor?.to,
            taxCategoryId: e.taxCategoryId?.to,
            stationId: e.stationId?.to,
          });
          if (Object.keys(set).length > 0)
            await tx.update(menuItems).set(set).where(eq(menuItems.id, e.itemId));
          for (const l of e.locations ?? []) {
            const place = {
              orgId: req.user.org,
              businessId,
              itemId: e.itemId,
              locationId: l.locationId,
            };
            if (l.priceMinor)
              await tx
                .insert(itemLocationOverrides)
                .values({ ...place, priceMinor: l.priceMinor.to })
                .onConflictDoUpdate({
                  target: [itemLocationOverrides.itemId, itemLocationOverrides.locationId],
                  set: { priceMinor: l.priceMinor.to, updatedAt: sql`now()` },
                });
            if (l.isAvailable) await setAvailability(tx, place, l.isAvailable.to);
          }
        }
        return { items: edits.length };
      }),
  );

  app.put(
    '/menu-items/:id/overrides/:locationId',
    {
      preHandler: manage,
      schema: {
        tags: ['menu'],
        summary: 'Set a location’s price and availability for an item',
        security: bearer,
        params: z.object({ id: uuidSchema, locationId: uuidSchema }),
        body: itemOverrideInputSchema,
        response: { 200: menuItemSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const [found] = await tx.select().from(menuItems).where(eq(menuItems.id, req.params.id));
        const item = manageable(req.user, found, 'Item');
        const [loc] = await tx
          .select()
          .from(locations)
          .where(
            and(eq(locations.id, req.params.locationId), eq(locations.businessId, item.businessId)),
          );
        if (!loc) throw notFound('Location not found in this business');
        const { priceMinor, isAvailable } = req.body;
        const place = {
          orgId: req.user.org,
          businessId: item.businessId,
          itemId: item.id,
          locationId: loc.id,
        };
        const [row] = await tx
          .insert(itemLocationOverrides)
          .values({ ...place, priceMinor })
          .onConflictDoUpdate({
            target: [itemLocationOverrides.itemId, itemLocationOverrides.locationId],
            set: { priceMinor, updatedAt: sql`now()` },
          })
          .returning();
        // Only a change counts as a decision: saving a price must not outdate one made on a Relay offline.
        if (row!.isAvailable !== isAvailable) await setAvailability(tx, place, isAvailable);
        return itemDto(tx, item.id);
      }),
  );

  app.delete(
    '/menu-items/:id/overrides/:locationId',
    {
      preHandler: manage,
      schema: {
        tags: ['menu'],
        summary: 'Remove a location override (back to the base price)',
        security: bearer,
        params: z.object({ id: uuidSchema, locationId: uuidSchema }),
        response: { 200: menuItemSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const [found] = await tx.select().from(menuItems).where(eq(menuItems.id, req.params.id));
        const item = manageable(req.user, found, 'Item');
        // Back to the base price and on sale. The row stays: it dates that decision for a Relay's late changes.
        const mine = and(
          eq(itemLocationOverrides.itemId, item.id),
          eq(itemLocationOverrides.locationId, req.params.locationId),
        );
        const [row] = await tx
          .update(itemLocationOverrides)
          .set({ priceMinor: null, updatedAt: sql`now()` })
          .where(mine)
          .returning();
        if (row && !row.isAvailable)
          await setAvailability(
            tx,
            {
              orgId: row.orgId,
              businessId: row.businessId,
              itemId: row.itemId,
              locationId: row.locationId,
            },
            true,
          );
        return itemDto(tx, item.id);
      }),
  );
};
