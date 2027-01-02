import { schema } from '@tably/db/pg';
import {
  errorResponseSchema,
  INVENTORY_ACCOUNT,
  stockCatalogueSchema,
  stockItemInputSchema,
  stockItemSchema,
  stockItemUnitInputSchema,
  stockItemUnitUpdateSchema,
  stockItemUpdateSchema,
  supplierInputSchema,
  supplierItemInputSchema,
  supplierItemUpdateSchema,
  supplierSchema,
  suppliersSchema,
  supplierUpdateSchema,
  tradingDay,
  uuidSchema,
  type StockCatalogue,
  type CurrencyCode,
  type OpeningStockInput,
  type StockCategory,
  type StockItem,
  type Supplier,
  type Suppliers,
} from '@tably/domain';
import { itemOpeningEntry } from '@tably/ledger';
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AccessClaims } from '../auth/claims';
import { assertBusinessWide, conflict, isForeignKeyViolation, isUniqueViolation } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { AppError, forbidden, notFound } from '../errors';
import { assertVenue } from '../head-office';
import type { LedgerService } from '../ledger/ledger-service';
import { archivedCategory, chosenCategory } from '../stock/categories';
import { costingOf, stockIn } from '../stock/costing';
import { chosenPlace } from '../stock/places';

const {
  businesses,
  locations,
  memberships,
  stockCategories,
  stockItems,
  stockItemUnits,
  stockLevels,
  stockMovements,
  suppliers,
  supplierItems,
  users,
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

const definedOnly = <T extends object>(obj: T): Partial<T> =>
  Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;

// ─── loading ──────────────────────────────────────────────────────────────────

/** The stock catalogue of a business, or one item of it. */
export async function loadStockItems(
  tx: Tx,
  businessId: string,
  onlyId?: string,
): Promise<StockItem[]> {
  const rows = await tx
    .select({ item: stockItems, categoryName: stockCategories.name })
    .from(stockItems)
    .leftJoin(stockCategories, eq(stockCategories.id, stockItems.categoryId))
    .where(
      onlyId
        ? and(eq(stockItems.businessId, businessId), eq(stockItems.id, onlyId))
        : eq(stockItems.businessId, businessId),
    )
    .orderBy(asc(stockItems.name));
  const units = await tx
    .select()
    .from(stockItemUnits)
    .where(eq(stockItemUnits.businessId, businessId))
    .orderBy(asc(stockItemUnits.factorMilli), asc(stockItemUnits.name));
  const links = await tx
    .select({ itemId: supplierItems.stockItemId, supplierId: supplierItems.supplierId })
    .from(supplierItems)
    .where(eq(supplierItems.businessId, businessId));
  return rows.map(({ item: i, categoryName }) => ({
    id: i.id,
    name: i.name,
    sku: i.sku,
    category: i.category as StockItem['category'],
    baseUnit: i.baseUnit as StockItem['baseUnit'],
    parMilli: i.parMilli,
    maxMilli: i.maxMilli,
    categoryId: i.categoryId,
    ownCategory: categoryName,
    area: i.area,
    isActive: i.isActive,
    isPrepared: i.isPrepared,
    units: units
      .filter((u) => u.stockItemId === i.id)
      .map((u) => ({
        id: u.id,
        name: u.name,
        factorMilli: u.factorMilli,
        isDefault: u.isDefault,
      })),
    supplierIds: [...new Set(links.filter((l) => l.itemId === i.id).map((l) => l.supplierId))],
  }));
}

/** The suppliers of a business with the stock items each sells, or one supplier. */
export async function loadSuppliers(
  tx: Tx,
  businessId: string,
  onlyId?: string,
): Promise<Supplier[]> {
  const rows = await tx
    .select()
    .from(suppliers)
    .where(
      onlyId
        ? and(eq(suppliers.businessId, businessId), eq(suppliers.id, onlyId))
        : eq(suppliers.businessId, businessId),
    )
    .orderBy(asc(suppliers.name));
  const items = await tx
    .select()
    .from(supplierItems)
    .where(eq(supplierItems.businessId, businessId))
    .orderBy(asc(supplierItems.id));
  return rows.map((s) => ({
    id: s.id,
    name: s.name,
    contactName: s.contactName,
    email: s.email,
    phone: s.phone,
    paymentTermsDays: s.paymentTermsDays,
    notes: s.notes,
    expenseOnly: s.expenseOnly,
    isActive: s.isActive,
    items: items
      .filter((i) => i.supplierId === s.id)
      .map((i) => ({
        id: i.id,
        stockItemId: i.stockItemId,
        unitId: i.unitId,
        supplierSku: i.supplierSku,
        priceMinor: i.lastPriceMinor,
      })),
  }));
}

export const stockRoutes: FastifyPluginAsyncZod<{ db: Db; ledger: LedgerService }> = async (
  app,
  { db, ledger },
) => {
  const view = app.requirePermission('inventory:view');
  const manage = app.requirePermission('inventory:manage');

  async function requireBusiness(tx: Tx, businessId: string) {
    const [b] = await tx
      .select({ id: businesses.id })
      .from(businesses)
      .where(eq(businesses.id, businessId));
    if (!b) throw notFound('Business not found');
  }

  /** Reading the catalogue: anyone whose access reaches the business (a location manager too). */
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

  async function guarded<T>(fn: () => Promise<T>, what: string): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (isUniqueViolation(err))
        throw conflict(`Another ${what} already has that name`, 'DUPLICATE_NAME');
      throw err;
    }
  }

  const bad = (message: string, code = 'INVALID_REFERENCE') => new AppError(400, code, message);

  async function itemOf(tx: Tx, id: string) {
    const [row] = await tx.select().from(stockItems).where(eq(stockItems.id, id));
    if (!row) throw notFound('Stock item not found');
    return row;
  }
  async function supplierOf(tx: Tx, id: string) {
    const [row] = await tx.select().from(suppliers).where(eq(suppliers.id, id));
    if (!row) throw notFound('Supplier not found');
    return row;
  }

  /**
   * A storage area as the business already spells it: it is the text its items carry, so "walk-in fridge" joins
   * "Walk-in fridge" instead of starting a second one.
   */
  async function spelledArea(tx: Tx, businessId: string, typed: string | null, exceptId?: string) {
    if (!typed) return null;
    const column = stockItems.area;
    const [same] = await tx
      .select({ name: column })
      .from(stockItems)
      .where(
        and(
          eq(stockItems.businessId, businessId),
          sql`lower(${column}) = lower(${typed})`,
          exceptId ? ne(stockItems.id, exceptId) : undefined,
        ),
      )
      .orderBy(sql`${column} <> ${typed}`, asc(stockItems.id))
      .limit(1);
    return same?.name ?? typed;
  }

  /**
   * The category an edit gives an item. An archived one may stay on an archived item, never on one in use: a category
   * with items in use cannot be archived, so an item cannot come back into one either.
   */
  async function itemCategory(
    tx: Tx,
    c: AccessClaims,
    row: typeof stockItems.$inferSelect,
    b: z.infer<typeof stockItemUpdateSchema>,
  ) {
    const [now] = row.categoryId
      ? await tx
          .select()
          .from(stockCategories)
          .where(eq(stockCategories.id, row.categoryId))
          .for('share')
      : [];
    const stays =
      b.categoryId !== undefined
        ? b.categoryId === row.categoryId
        : b.ownCategory === undefined ||
          (!!now && now.name.toLowerCase() === b.ownCategory?.toLowerCase());
    if (!stays) return chosenCategory(tx, c, row.businessId, b);
    if (now && !now.isActive && (b.isActive ?? row.isActive)) throw archivedCategory(now.name);
    return undefined;
  }

  function assertLevels(par: number | null, max: number | null) {
    if (max !== null && par !== null && max < par)
      throw bad('The maximum cannot be below the reorder level', 'MAX_BELOW_REORDER');
  }

  /**
   * Stock on hand when an item is added, in the transaction that adds it: one opening movement and one entry (Dr the
   * type's inventory account, Cr 3900). A first count posted later sets the stock to what is counted and books only the
   * difference, so it is never counted twice.
   */
  async function postOpening(
    tx: Tx,
    c: AccessClaims,
    item: typeof stockItems.$inferSelect,
    opening: OpeningStockInput,
  ) {
    const [place] = await tx
      .select({ location: locations, currency: businesses.currency })
      .from(locations)
      .innerJoin(businesses, eq(businesses.id, locations.businessId))
      .where(and(eq(locations.id, opening.locationId), eq(locations.businessId, item.businessId)));
    if (!place) throw bad('Unknown location for this business');
    await assertVenue(tx, place.location.id);
    const [who] = await tx
      .select({ name: users.displayName })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.id, c.mid));
    const now = new Date();
    const key = {
      orgId: item.orgId,
      businessId: item.businessId,
      locationId: place.location.id,
      stockItemId: item.id,
    };
    const costing = await costingOf(tx, item.businessId);
    const { id: placeId } = await chosenPlace(tx, place.location.id);
    // deliveries arrive in a store, or in a place whose stock has a value like any other's
    await stockIn(
      tx,
      costing,
      { ...key, placeId },
      opening,
      {
        kind: 'opening',
        occurredAt: now,
        sourceType: 'stock_item',
        sourceId: item.id,
        note: 'Opening stock',
        byName: who?.name ?? 'Staff',
      },
      'Opening stock',
    );
    const account = await ledger.accountsByCode(tx, item.businessId);
    const draft = itemOpeningEntry({
      orgId: item.orgId,
      businessId: item.businessId,
      locationId: place.location.id,
      entryDate: tradingDay(now, place.location.timezone, place.location.dayRolloverHour),
      currency: place.currency as CurrencyCode,
      stockItemId: item.id,
      itemName: item.name,
      locationName: place.location.name,
      valueMinor: opening.valueMinor,
      inventoryAccountId: account(INVENTORY_ACCOUNT[item.category as StockCategory]),
      equityAccountId: await ledger.openingEquity(tx, item.businessId),
    });
    if (draft) await ledger.postInTx(tx, draft);
  }

  /** Whether a form sent again is the item already added under its id, with the same opening stock. */
  async function isSame(
    tx: Tx,
    row: typeof stockItems.$inferSelect,
    b: z.infer<typeof stockItemInputSchema>,
  ) {
    const [opened] = await tx
      .select()
      .from(stockMovements)
      .where(
        and(
          eq(stockMovements.stockItemId, row.id),
          eq(stockMovements.sourceType, 'stock_item'),
          eq(stockMovements.sourceId, row.id),
        ),
      );
    return (
      row.name === b.name &&
      row.category === b.category &&
      row.baseUnit === b.baseUnit &&
      opened?.locationId === b.opening?.locationId &&
      opened?.qtyMilli === b.opening?.qtyMilli &&
      opened?.valueMinor === b.opening?.valueMinor
    );
  }

  // ─── stock items ───────────────────────────────────────────────────────────

  app.get(
    '/businesses/:businessId/stock-items',
    {
      preHandler: view,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'The stock catalogue of a business',
        security: bearer,
        params: businessParam,
        response: { 200: stockCatalogueSchema, ...errors },
      },
    },
    async (req): Promise<StockCatalogue> =>
      withTenant(db, req.user.org, async (tx) => {
        await requireBusiness(tx, req.params.businessId);
        await assertCanView(tx, req.user, req.params.businessId);
        return {
          businessId: req.params.businessId,
          items: await loadStockItems(tx, req.params.businessId),
          categories: await tx
            .select({
              id: stockCategories.id,
              name: stockCategories.name,
              isActive: stockCategories.isActive,
            })
            .from(stockCategories)
            .where(eq(stockCategories.businessId, req.params.businessId))
            .orderBy(sql`lower(${stockCategories.name})`),
        };
      }),
  );

  app.post(
    '/businesses/:businessId/stock-items',
    {
      preHandler: manage,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary:
          'Add a stock item, once per id, with its opening stock when given (Dr inventory, Cr 3900; needs inventory:count too)',
        security: bearer,
        params: businessParam,
        body: stockItemInputSchema,
        response: { 200: stockItemSchema, 201: stockItemSchema, ...errors },
      },
    },
    async (req, reply) => {
      assertBusinessWide(req.user, req.params.businessId);
      const b = req.body;
      if (b.opening && !req.user.perms.includes('inventory:count'))
        throw forbidden('Opening stock needs inventory:count', 'MISSING_PERMISSION');
      assertLevels(b.parMilli ?? null, b.maxMilli ?? null);
      const unitNames = (b.units ?? []).map((u) => u.name.toLowerCase());
      if (new Set(unitNames).size !== unitNames.length)
        throw bad('Two purchase units have the same name', 'DUPLICATE_NAME');
      let isNew = true;
      const item = await guarded(
        () =>
          withTenant(db, req.user.org, async (tx) => {
            await requireBusiness(tx, req.params.businessId);
            if (b.id) {
              // The same form sent twice at once queues here, so the second finds the first.
              await tx.execute(
                sql`select pg_advisory_xact_lock(hashtextextended(${`stock-item:${b.id}`}, 0))`,
              );
              const [before] = await tx.select().from(stockItems).where(eq(stockItems.id, b.id));
              if (before) {
                if (before.businessId !== req.params.businessId || !(await isSame(tx, before, b)))
                  throw conflict('This form was already used for another item', 'ITEM_EXISTS');
                isNew = false;
                const [out] = await loadStockItems(tx, before.businessId, before.id);
                return out!;
              }
            }
            const [row] = await tx
              .insert(stockItems)
              .values({
                ...(b.id ? { id: b.id } : {}),
                orgId: req.user.org,
                businessId: req.params.businessId,
                name: b.name,
                sku: b.sku || null,
                category: b.category,
                baseUnit: b.baseUnit,
                parMilli: b.parMilli ?? null,
                maxMilli: b.maxMilli ?? null,
                area: await spelledArea(tx, req.params.businessId, b.area || null),
                categoryId: await chosenCategory(tx, req.user, req.params.businessId, b),
                isActive: b.isActive ?? true,
                isPrepared: b.isPrepared ?? false,
              })
              .returning();
            const units = b.units ?? [];
            const defaultIndex = Math.max(
              0,
              units.findIndex((u) => u.isDefault),
            );
            for (const [i, u] of units.entries()) {
              await tx.insert(stockItemUnits).values({
                orgId: req.user.org,
                businessId: req.params.businessId,
                stockItemId: row!.id,
                name: u.name,
                factorMilli: u.factorMilli,
                isDefault: i === defaultIndex,
              });
            }
            if (b.opening) await postOpening(tx, req.user, row!, b.opening);
            const [out] = await loadStockItems(tx, req.params.businessId, row!.id);
            return out!;
          }),
        'stock item',
      );
      return reply.code(isNew ? 201 : 200).send(item);
    },
  );

  app.patch(
    '/stock-items/:id',
    {
      preHandler: manage,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'Edit a stock item',
        security: bearer,
        params: idParam,
        body: stockItemUpdateSchema,
        response: { 200: stockItemSchema, ...errors },
      },
    },
    async (req) =>
      guarded(
        () =>
          withTenant(db, req.user.org, async (tx) => {
            const row = await itemOf(tx, req.params.id);
            assertBusinessWide(req.user, row.businessId);
            const b = req.body;
            if (b.baseUnit !== undefined && b.baseUnit !== row.baseUnit) {
              // Purchase-unit factors and supplier prices are relative to the base unit.
              const [unit] = await tx
                .select({ id: stockItemUnits.id })
                .from(stockItemUnits)
                .where(eq(stockItemUnits.stockItemId, row.id))
                .limit(1);
              const [moved] = await tx
                .select({ id: stockMovements.id })
                .from(stockMovements)
                .where(eq(stockMovements.stockItemId, row.id))
                .limit(1);
              if (unit || moved)
                throw conflict(
                  moved
                    ? 'Stock has been counted or moved in this unit, so it cannot change'
                    : 'Remove the purchase units before changing the base unit',
                  'BASE_UNIT_LOCKED',
                );
            }
            if (b.category !== undefined && b.category !== row.category) {
              // Its value is on the old type's inventory account; moving the item alone would part stock and books.
              const [held] = await tx
                .select({ id: stockLevels.stockItemId })
                .from(stockLevels)
                .where(and(eq(stockLevels.stockItemId, row.id), ne(stockLevels.valueMinor, 0)))
                .limit(1);
              if (held)
                throw conflict(
                  `Its stock is on the books under ${INVENTORY_ACCOUNT[row.category as StockCategory]}: the type can change once there is none left`,
                  'TYPE_LOCKED',
                );
            }
            const categoryId = await itemCategory(tx, req.user, row, b);
            assertLevels(
              b.parMilli === undefined ? row.parMilli : b.parMilli,
              b.maxMilli === undefined ? row.maxMilli : b.maxMilli,
            );
            await tx
              .update(stockItems)
              .set({
                ...definedOnly({
                  name: b.name,
                  category: b.category,
                  baseUnit: b.baseUnit,
                  isActive: b.isActive,
                  isPrepared: b.isPrepared,
                }),
                ...(b.sku !== undefined ? { sku: b.sku || null } : {}),
                ...(b.parMilli !== undefined ? { parMilli: b.parMilli } : {}),
                ...(b.maxMilli !== undefined ? { maxMilli: b.maxMilli } : {}),
                ...(b.area !== undefined
                  ? {
                      area: await spelledArea(tx, row.businessId, b.area || null, row.id),
                    }
                  : {}),
                ...(categoryId !== undefined ? { categoryId } : {}),
                updatedAt: new Date(),
              })
              .where(eq(stockItems.id, row.id));
            const [out] = await loadStockItems(tx, row.businessId, row.id);
            return out!;
          }),
        'stock item',
      ),
  );

  // ─── purchase units ────────────────────────────────────────────────────────

  app.post(
    '/stock-items/:id/units',
    {
      preHandler: manage,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'Add a purchase unit to a stock item',
        security: bearer,
        params: idParam,
        body: stockItemUnitInputSchema,
        response: { 201: stockItemSchema, ...errors },
      },
    },
    async (req, reply) => {
      const out = await guarded(
        () =>
          withTenant(db, req.user.org, async (tx) => {
            const item = await itemOf(tx, req.params.id);
            assertBusinessWide(req.user, item.businessId);
            const existing = await tx
              .select({ id: stockItemUnits.id })
              .from(stockItemUnits)
              .where(eq(stockItemUnits.stockItemId, item.id));
            const makeDefault = req.body.isDefault === true || existing.length === 0;
            if (makeDefault)
              await tx
                .update(stockItemUnits)
                .set({ isDefault: false })
                .where(eq(stockItemUnits.stockItemId, item.id));
            await tx.insert(stockItemUnits).values({
              orgId: req.user.org,
              businessId: item.businessId,
              stockItemId: item.id,
              name: req.body.name,
              factorMilli: req.body.factorMilli,
              isDefault: makeDefault,
            });
            const [o] = await loadStockItems(tx, item.businessId, item.id);
            return o!;
          }),
        'purchase unit of this item',
      );
      return reply.code(201).send(out);
    },
  );

  async function unitOf(tx: Tx, id: string) {
    const [row] = await tx.select().from(stockItemUnits).where(eq(stockItemUnits.id, id));
    if (!row) throw notFound('Purchase unit not found');
    return row;
  }

  app.patch(
    '/stock-item-units/:id',
    {
      preHandler: manage,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'Edit a purchase unit',
        security: bearer,
        params: idParam,
        body: stockItemUnitUpdateSchema,
        response: { 200: stockItemSchema, ...errors },
      },
    },
    async (req) =>
      guarded(
        () =>
          withTenant(db, req.user.org, async (tx) => {
            const unit = await unitOf(tx, req.params.id);
            assertBusinessWide(req.user, unit.businessId);
            const b = req.body;
            if (b.factorMilli !== undefined && b.factorMilli !== unit.factorMilli) {
              const [used] = await tx
                .select({ id: supplierItems.id })
                .from(supplierItems)
                .where(eq(supplierItems.unitId, unit.id))
                .limit(1);
              if (used)
                throw conflict(
                  'A supplier sells this unit: add a new unit instead of changing its size',
                  'UNIT_IN_USE',
                );
            }
            if (b.isDefault === false && unit.isDefault)
              throw bad('Pick another unit as the default instead', 'DEFAULT_REQUIRED');
            if (b.isDefault === true)
              await tx
                .update(stockItemUnits)
                .set({ isDefault: false })
                .where(eq(stockItemUnits.stockItemId, unit.stockItemId));
            await tx
              .update(stockItemUnits)
              .set(
                definedOnly({ name: b.name, factorMilli: b.factorMilli, isDefault: b.isDefault }),
              )
              .where(eq(stockItemUnits.id, unit.id));
            const [o] = await loadStockItems(tx, unit.businessId, unit.stockItemId);
            return o!;
          }),
        'purchase unit of this item',
      ),
  );

  app.delete(
    '/stock-item-units/:id',
    {
      preHandler: manage,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'Remove a purchase unit nobody uses',
        security: bearer,
        params: idParam,
        response: { 200: stockItemSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const unit = await unitOf(tx, req.params.id);
        assertBusinessWide(req.user, unit.businessId);
        try {
          await tx.transaction(async (sp) => {
            await sp.delete(stockItemUnits).where(eq(stockItemUnits.id, unit.id));
          });
        } catch (err) {
          if (isForeignKeyViolation(err))
            throw conflict('A supplier sells this unit', 'UNIT_IN_USE');
          throw err;
        }
        // The default moves to the smallest unit left.
        const left = await tx
          .select()
          .from(stockItemUnits)
          .where(eq(stockItemUnits.stockItemId, unit.stockItemId))
          .orderBy(asc(stockItemUnits.factorMilli));
        if (left.length > 0 && !left.some((u) => u.isDefault))
          await tx
            .update(stockItemUnits)
            .set({ isDefault: true })
            .where(eq(stockItemUnits.id, left[0]!.id));
        const [o] = await loadStockItems(tx, unit.businessId, unit.stockItemId);
        return o!;
      }),
  );

  // ─── suppliers ─────────────────────────────────────────────────────────────

  app.get(
    '/businesses/:businessId/suppliers',
    {
      preHandler: view,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'Suppliers of a business with the stock items each sells',
        security: bearer,
        params: businessParam,
        response: { 200: suppliersSchema, ...errors },
      },
    },
    async (req): Promise<Suppliers> =>
      withTenant(db, req.user.org, async (tx) => {
        await requireBusiness(tx, req.params.businessId);
        await assertCanView(tx, req.user, req.params.businessId);
        return {
          businessId: req.params.businessId,
          suppliers: await loadSuppliers(tx, req.params.businessId),
        };
      }),
  );

  app.post(
    '/businesses/:businessId/suppliers',
    {
      preHandler: manage,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'Add a supplier',
        security: bearer,
        params: businessParam,
        body: supplierInputSchema,
        response: { 201: supplierSchema, ...errors },
      },
    },
    async (req, reply) => {
      assertBusinessWide(req.user, req.params.businessId);
      const b = req.body;
      const out = await guarded(
        () =>
          withTenant(db, req.user.org, async (tx) => {
            await requireBusiness(tx, req.params.businessId);
            const [row] = await tx
              .insert(suppliers)
              .values({
                orgId: req.user.org,
                businessId: req.params.businessId,
                name: b.name,
                contactName: b.contactName || null,
                email: b.email || null,
                phone: b.phone || null,
                paymentTermsDays: b.paymentTermsDays ?? 14,
                notes: b.notes || null,
                expenseOnly: b.expenseOnly ?? false,
                isActive: b.isActive ?? true,
              })
              .returning();
            const [o] = await loadSuppliers(tx, req.params.businessId, row!.id);
            return o!;
          }),
        'supplier',
      );
      return reply.code(201).send(out);
    },
  );

  app.patch(
    '/suppliers/:id',
    {
      preHandler: manage,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'Edit a supplier',
        security: bearer,
        params: idParam,
        body: supplierUpdateSchema,
        response: { 200: supplierSchema, ...errors },
      },
    },
    async (req) =>
      guarded(
        () =>
          withTenant(db, req.user.org, async (tx) => {
            const row = await supplierOf(tx, req.params.id);
            assertBusinessWide(req.user, row.businessId);
            const b = req.body;
            if (b.expenseOnly === true && !row.expenseOnly) {
              const [sells] = await tx
                .select({ id: supplierItems.id })
                .from(supplierItems)
                .where(eq(supplierItems.supplierId, row.id))
                .limit(1);
              if (sells)
                throw conflict(
                  'This supplier sells stock items: remove them first',
                  'EXPENSE_ONLY',
                );
            }
            const text = (v: string | null | undefined) =>
              v === undefined ? undefined : v || null;
            await tx
              .update(suppliers)
              .set({
                ...definedOnly({
                  name: b.name,
                  paymentTermsDays: b.paymentTermsDays,
                  expenseOnly: b.expenseOnly,
                  isActive: b.isActive,
                  contactName: text(b.contactName),
                  email: text(b.email),
                  phone: text(b.phone),
                  notes: text(b.notes),
                }),
                updatedAt: new Date(),
              })
              .where(eq(suppliers.id, row.id));
            const [o] = await loadSuppliers(tx, row.businessId, row.id);
            return o!;
          }),
        'supplier',
      ),
  );

  // ─── what a supplier sells ─────────────────────────────────────────────────

  async function checkItemAndUnit(tx: Tx, businessId: string, stockItemId: string, unitId: string) {
    const [item] = await tx
      .select({ id: stockItems.id })
      .from(stockItems)
      .where(and(eq(stockItems.id, stockItemId), eq(stockItems.businessId, businessId)));
    if (!item) throw bad('Unknown stock item for this business');
    const [unit] = await tx
      .select({ id: stockItemUnits.id })
      .from(stockItemUnits)
      .where(and(eq(stockItemUnits.id, unitId), eq(stockItemUnits.stockItemId, stockItemId)));
    if (!unit) throw bad("That is not one of the stock item's purchase units");
  }

  app.post(
    '/suppliers/:id/items',
    {
      preHandler: manage,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'Say that a supplier sells a stock item in a purchase unit',
        security: bearer,
        params: idParam,
        body: supplierItemInputSchema,
        response: { 201: supplierSchema, ...errors },
      },
    },
    async (req, reply) => {
      const out = await withTenant(db, req.user.org, async (tx) => {
        const sup = await supplierOf(tx, req.params.id);
        assertBusinessWide(req.user, sup.businessId);
        if (sup.expenseOnly)
          throw conflict('An expense-only supplier does not sell stock', 'EXPENSE_ONLY');
        await checkItemAndUnit(tx, sup.businessId, req.body.stockItemId, req.body.unitId);
        try {
          await tx.transaction(async (sp) => {
            await sp.insert(supplierItems).values({
              orgId: req.user.org,
              businessId: sup.businessId,
              supplierId: sup.id,
              stockItemId: req.body.stockItemId,
              unitId: req.body.unitId,
              supplierSku: req.body.supplierSku || null,
              lastPriceMinor: req.body.priceMinor ?? null,
            });
          });
        } catch (err) {
          if (isUniqueViolation(err))
            throw conflict('This supplier already sells that item in that unit', 'DUPLICATE_ITEM');
          throw err;
        }
        const [o] = await loadSuppliers(tx, sup.businessId, sup.id);
        return o!;
      });
      return reply.code(201).send(out);
    },
  );

  async function supplierItemOf(tx: Tx, id: string) {
    const [row] = await tx.select().from(supplierItems).where(eq(supplierItems.id, id));
    if (!row) throw notFound('Supplier item not found');
    return row;
  }

  app.patch(
    '/supplier-items/:id',
    {
      preHandler: manage,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'Change the unit, code or price of something a supplier sells',
        security: bearer,
        params: idParam,
        body: supplierItemUpdateSchema,
        response: { 200: supplierSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const row = await supplierItemOf(tx, req.params.id);
        assertBusinessWide(req.user, row.businessId);
        const b = req.body;
        if (b.unitId) await checkItemAndUnit(tx, row.businessId, row.stockItemId, b.unitId);
        try {
          await tx.transaction(async (sp) => {
            await sp
              .update(supplierItems)
              .set({
                ...definedOnly({ unitId: b.unitId }),
                ...(b.supplierSku !== undefined ? { supplierSku: b.supplierSku || null } : {}),
                ...(b.priceMinor !== undefined ? { lastPriceMinor: b.priceMinor } : {}),
                updatedAt: new Date(),
              })
              .where(eq(supplierItems.id, row.id));
          });
        } catch (err) {
          if (isUniqueViolation(err))
            throw conflict('This supplier already sells that item in that unit', 'DUPLICATE_ITEM');
          throw err;
        }
        const [o] = await loadSuppliers(tx, row.businessId, row.supplierId);
        return o!;
      }),
  );

  app.delete(
    '/supplier-items/:id',
    {
      preHandler: manage,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'Stop listing an item under a supplier',
        security: bearer,
        params: idParam,
        response: { 200: supplierSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const row = await supplierItemOf(tx, req.params.id);
        assertBusinessWide(req.user, row.businessId);
        await tx.delete(supplierItems).where(eq(supplierItems.id, row.id));
        const [o] = await loadSuppliers(tx, row.businessId, row.supplierId);
        return o!;
      }),
  );
};
