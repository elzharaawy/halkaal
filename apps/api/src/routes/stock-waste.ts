import { schema } from '@tably/db/pg';
import {
  COST_OF_SALES_ACCOUNT,
  errorResponseSchema,
  formatQuantity,
  INVENTORY_ACCOUNT,
  logWasteInputSchema,
  stockTransferSchema,
  stockWasteListSchema,
  stockWasteSchema,
  tradingDay,
  transferStockInputSchema,
  uuidSchema,
  WASTE_REASON_LABEL,
  type CurrencyCode,
  type StockBaseUnit,
  type StockCategory,
  type StockTransfer,
  type StockWaste,
  type WasteReason,
} from '@tably/domain';
import { stockCostEntry, stockSaleEntry, wasteEntry } from '@tably/ledger';
import { StockError } from '@tably/stock';
import { and, desc, eq, gte, inArray, or } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertLocationAccess } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { AppError, notFound } from '../errors';
import type { LedgerService } from '../ledger/ledger-service';
import { costingOf, stockIn, wasteFrom } from '../stock/costing';
import { lockLevel, recordStep, type LevelKey } from '../stock/levels';
import { assertHeld, chosenPlace } from '../stock/places';

const {
  businesses,
  locations,
  memberships,
  users,
  stockItems,
  stockCounts,
  stockWaste,
  stockTransfers,
} = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};

type WasteRow = typeof stockWaste.$inferSelect;

/**
 * Waste and transfers (docs/phase-4-plan.md slice 6). Waste takes stock out at the average cost and posts it to 5100
 * Waste and spoilage; a transfer moves stock and its value to another location of the same business (one chart, so no
 * journal entry unless the receiver was below zero: then the cost of what it sold before moves to cost of sales).
 * Both need the location's first count posted: before go-live there is no stock to take from.
 */
export const stockWasteRoutes: FastifyPluginAsyncZod<{ db: Db; ledger: LedgerService }> = async (
  app,
  { db, ledger },
) => {
  const view = app.requirePermission('inventory:view');
  const receivePerm = app.requirePermission('inventory:receive');

  async function whoAmI(tx: Tx, membershipId: string) {
    const [row] = await tx
      .select({ name: users.displayName })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.id, membershipId));
    return row?.name ?? 'Staff';
  }

  async function placeOf(tx: Tx, req: FastifyRequest, locationId: string) {
    const [place] = await tx
      .select({ location: locations, currency: businesses.currency })
      .from(locations)
      .innerJoin(businesses, eq(businesses.id, locations.businessId))
      .where(eq(locations.id, locationId));
    if (!place) throw notFound('Location not found');
    assertLocationAccess(req.user, place.location);
    return place;
  }

  async function assertLive(tx: Tx, loc: { id: string; name: string }) {
    const [row] = await tx
      .select({ id: stockCounts.id })
      .from(stockCounts)
      .where(
        and(
          eq(stockCounts.locationId, loc.id),
          eq(stockCounts.kind, 'first'),
          eq(stockCounts.status, 'posted'),
        ),
      )
      .limit(1);
    if (!row)
      throw new AppError(
        409,
        'INVENTORY_NOT_LIVE',
        `${loc.name} has no stock yet: post its first count first`,
      );
  }

  async function itemOf(tx: Tx, businessId: string, stockItemId: string) {
    const [item] = await tx
      .select()
      .from(stockItems)
      .where(and(eq(stockItems.id, stockItemId), eq(stockItems.businessId, businessId)));
    if (!item) throw notFound('Stock item not found');
    if (!item.isActive) throw new AppError(409, 'ITEM_ARCHIVED', `${item.name} is archived`);
    return item;
  }

  /** `lockLevel` writes what it is given: a level has no place. */
  const keyOf = ({ orgId, businessId, locationId, stockItemId }: LevelKey): LevelKey => ({
    orgId,
    businessId,
    locationId,
    stockItemId,
  });
  const since = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  function wasteDto(
    row: WasteRow,
    item: { name: string; baseUnit: string } | undefined,
  ): StockWaste {
    return {
      id: row.id,
      locationId: row.locationId,
      stockItemId: row.stockItemId,
      stockItemName: item?.name ?? 'Stock item',
      baseUnit: (item?.baseUnit ?? 'each') as StockBaseUnit,
      qtyMilli: row.qtyMilli,
      valueMinor: row.valueMinor,
      reason: row.reason as WasteReason,
      note: row.note,
      loggedByName: row.loggedByName,
      occurredAt: row.occurredAt.toISOString(),
    };
  }

  app.get(
    '/locations/:locationId/stock-waste',
    {
      preHandler: view,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'Waste logged at a location, newest first',
        security: [{ bearerAuth: [] }],
        params: z.object({ locationId: uuidSchema }),
        querystring: z.object({ days: z.coerce.number().int().min(1).max(366).default(30) }),
        response: { 200: stockWasteListSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const place = await placeOf(tx, req, req.params.locationId);
        const rows = await tx
          .select()
          .from(stockWaste)
          .where(
            and(
              eq(stockWaste.locationId, place.location.id),
              gte(stockWaste.occurredAt, since(req.query.days)),
            ),
          )
          .orderBy(desc(stockWaste.occurredAt), desc(stockWaste.id))
          .limit(500);
        const ids = [...new Set(rows.map((r) => r.stockItemId))];
        const items =
          ids.length === 0
            ? []
            : await tx
                .select({ id: stockItems.id, name: stockItems.name, baseUnit: stockItems.baseUnit })
                .from(stockItems)
                .where(inArray(stockItems.id, ids));
        const byId = new Map(items.map((i) => [i.id, i]));
        return {
          waste: rows.map((r) => wasteDto(r, byId.get(r.stockItemId))),
          totalMinor: rows.reduce((s, r) => s + r.valueMinor, 0),
        };
      }),
  );

  app.post(
    '/locations/:locationId/stock-waste',
    {
      preHandler: receivePerm,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'Log waste: stock out at the average cost, posted to waste and spoilage',
        security: [{ bearerAuth: [] }],
        params: z.object({ locationId: uuidSchema }),
        body: logWasteInputSchema,
        response: { 201: stockWasteSchema, ...errors },
      },
    },
    async (req, reply) => {
      const out = await withTenant(db, req.user.org, async (tx) => {
        const place = await placeOf(tx, req, req.params.locationId);
        const loc = place.location;
        await assertLive(tx, loc);
        const item = await itemOf(tx, loc.businessId, req.body.stockItemId);
        const who = await whoAmI(tx, req.user.mid);
        const now = new Date();
        const key = {
          orgId: loc.orgId,
          businessId: loc.businessId,
          locationId: loc.id,
          stockItemId: item.id,
        };
        const costing = await costingOf(tx, loc.businessId);
        const { id: placeId } = await chosenPlace(tx, loc.id, req.body.placeId);
        const { step, valueMinor } = await toApp(async () =>
          wasteFrom(costing, { ...key, placeId }, await lockLevel(tx, key), req.body.qtyMilli),
        );
        const reason = req.body.reason;
        const note = req.body.note?.trim() || null;
        const [row] = await tx
          .insert(stockWaste)
          .values({
            ...key,
            reason,
            qtyMilli: req.body.qtyMilli,
            valueMinor,
            note,
            loggedByName: who,
            occurredAt: now,
          })
          .returning();
        await recordStep(tx, { ...key, placeId }, step, {
          kind: 'waste',
          occurredAt: now,
          sourceType: 'stock_waste',
          sourceId: row!.id,
          note: note ? `${WASTE_REASON_LABEL[reason]}: ${note}` : WASTE_REASON_LABEL[reason],
          byName: who,
        });
        const account = await ledger.accountsByCode(tx, loc.businessId);
        const cat = item.category as StockCategory;
        const draft = wasteEntry({
          orgId: loc.orgId,
          businessId: loc.businessId,
          locationId: loc.id,
          entryDate: tradingDay(now, loc.timezone, loc.dayRolloverHour),
          currency: place.currency as CurrencyCode,
          wasteId: row!.id,
          label: `${formatQuantity(req.body.qtyMilli, item.baseUnit as StockBaseUnit)} ${item.name} (${WASTE_REASON_LABEL[reason].toLowerCase()})`,
          amounts: [
            {
              expenseAccountId: account('5100'),
              // out of a kitchen that Simple booked as cost already: from cost of sales
              inventoryAccountId: account(
                (costing.valued(placeId) ? INVENTORY_ACCOUNT : COST_OF_SALES_ACCOUNT)[cat],
              ),
              valueMinor,
            },
          ],
        });
        if (draft) await ledger.postInTx(tx, draft);
        return wasteDto(row!, item);
      });
      return reply.code(201).send(out);
    },
  );

  app.get(
    '/locations/:locationId/stock-transfers',
    {
      preHandler: view,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'Stock sent from or received at a location, newest first',
        security: [{ bearerAuth: [] }],
        params: z.object({ locationId: uuidSchema }),
        querystring: z.object({ days: z.coerce.number().int().min(1).max(366).default(30) }),
        response: { 200: z.object({ transfers: z.array(stockTransferSchema) }), ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const place = await placeOf(tx, req, req.params.locationId);
        const id = place.location.id;
        const rows = await tx
          .select()
          .from(stockTransfers)
          .where(
            and(
              or(eq(stockTransfers.fromLocationId, id), eq(stockTransfers.toLocationId, id)),
              gte(stockTransfers.occurredAt, since(req.query.days)),
            ),
          )
          .orderBy(desc(stockTransfers.occurredAt), desc(stockTransfers.id))
          .limit(500);
        return { transfers: await transferDtos(tx, rows) };
      }),
  );

  app.post(
    '/locations/:locationId/stock-transfers',
    {
      preHandler: receivePerm,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'Send stock to another location of the same business, at the average cost',
        security: [{ bearerAuth: [] }],
        params: z.object({ locationId: uuidSchema }),
        body: transferStockInputSchema,
        response: { 201: stockTransferSchema, ...errors },
      },
    },
    async (req, reply) => {
      const out = await withTenant(db, req.user.org, async (tx) => {
        const from = await placeOf(tx, req, req.params.locationId);
        const to = await placeOf(tx, req, req.body.toLocationId);
        if (to.location.id === from.location.id)
          throw new AppError(400, 'SAME_LOCATION', 'Choose another location to send it to');
        if (to.location.businessId !== from.location.businessId)
          throw new AppError(
            400,
            'OTHER_BUSINESS',
            'Stock can only move between locations of the same business',
          );
        await assertLive(tx, from.location);
        await assertLive(tx, to.location);
        const item = await itemOf(tx, from.location.businessId, req.body.stockItemId);
        const who = await whoAmI(tx, req.user.mid);
        const now = new Date();
        const costing = await costingOf(tx, from.location.businessId);
        const base = {
          orgId: from.location.orgId,
          businessId: from.location.businessId,
          stockItemId: item.id,
        };
        const fromPlace = await chosenPlace(tx, from.location.id, req.body.fromPlaceId);
        const toPlace = await chosenPlace(tx, to.location.id, req.body.toPlaceId);
        const fromKey = { ...base, locationId: from.location.id, placeId: fromPlace.id };
        const toKey = { ...base, locationId: to.location.id, placeId: toPlace.id };
        // Lock both levels in a fixed order so two transfers the other way round cannot deadlock.
        const [first, second] =
          fromKey.locationId < toKey.locationId ? [fromKey, toKey] : [toKey, fromKey];
        const firstLevel = await lockLevel(tx, keyOf(first));
        const secondLevel = await lockLevel(tx, keyOf(second));
        const fromLevel = first === fromKey ? firstLevel : secondLevel;
        await assertHeld(tx, fromPlace, item, req.body.qtyMilli);
        const { step, valueMinor: value } = await toApp(() =>
          wasteFrom(costing, fromKey, fromLevel, req.body.qtyMilli),
        );
        const note = req.body.note?.trim() || null;
        const [row] = await tx
          .insert(stockTransfers)
          .values({
            ...base,
            fromLocationId: from.location.id,
            toLocationId: to.location.id,
            qtyMilli: req.body.qtyMilli,
            valueMinor: value,
            note,
            byName: who,
            occurredAt: now,
          })
          .returning();
        const info = {
          occurredAt: now,
          sourceType: 'stock_transfer',
          sourceId: row!.id,
          byName: who,
        };
        // Out of a kitchen that Simple booked as cost: its value comes back first, and leaves with the goods.
        const booked = costing.valued(fromPlace.id) ? 0 : value;
        if (booked > 0)
          await recordStep(
            tx,
            fromKey,
            {
              level: { ...fromLevel, valueMinor: fromLevel.valueMinor + booked },
              movement: { qtyMilli: 0, valuedMilli: 0, valueMinor: booked },
            },
            {
              ...info,
              kind: 'to_kitchen',
              sourceType: 'stock_from_kitchen',
              note: 'Back from cost',
            },
          );
        await recordStep(
          tx,
          fromKey,
          { ...step, movement: { ...step.movement, valueMinor: value === 0 ? 0 : -value } },
          {
            ...info,
            kind: 'transfer_out',
            note: `To ${to.location.name}${note ? `: ${note}` : ''}`,
          },
        );
        const into = await toApp(() =>
          stockIn(
            tx,
            costing,
            toKey,
            { qtyMilli: req.body.qtyMilli, valueMinor: value },
            {
              ...info,
              kind: 'transfer_in',
              note: `From ${from.location.name}${note ? `: ${note}` : ''}`,
            },
            `Sold before the transfer from ${from.location.name} arrived`,
          ),
        );
        const account = await ledger.accountsByCode(tx, base.businessId);
        const cat = item.category as StockCategory;
        const accounts = {
          expenseAccountId: account(COST_OF_SALES_ACCOUNT[cat]),
          inventoryAccountId: account(INVENTORY_ACCOUNT[cat]),
        };
        const at = (p: typeof from) => ({
          orgId: base.orgId,
          businessId: base.businessId,
          locationId: p.location.id,
          entryDate: tradingDay(now, p.location.timezone, p.location.dayRolloverHour),
          currency: p.currency as CurrencyCode,
          sourceId: row!.id,
        });
        for (const draft of [
          stockCostEntry({
            ...at(from),
            sourceType: 'stock_from_kitchen',
            description: `${item.name} from ${fromPlace.name} to ${to.location.name}: back from cost`,
            shifts: [{ ...accounts, valueMinor: -booked }],
          }),
          stockCostEntry({
            ...at(to),
            sourceType: 'stock_to_kitchen',
            description: `${item.name} from ${from.location.name} into ${toPlace.name}`,
            shifts: [{ ...accounts, valueMinor: into.kitchenMinor }],
          }),
          // The receiver was below zero: what it sold before this arrived takes its cost now.
          stockSaleEntry({
            ...at(to),
            sourceType: 'stock_shortfall',
            label: `the transfer from ${from.location.name}`,
            amounts: [{ ...accounts, valueMinor: into.shortMinor }],
          }),
        ])
          if (draft) await ledger.postInTx(tx, draft);
        const [dto] = await transferDtos(tx, [row!]);
        return dto!;
      });
      return reply.code(201).send(out);
    },
  );
};

async function toApp<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof StockError) throw new AppError(err.statusCode, err.code, err.message);
    throw err;
  }
}

async function transferDtos(
  tx: Tx,
  rows: (typeof stockTransfers.$inferSelect)[],
): Promise<StockTransfer[]> {
  if (rows.length === 0) return [];
  const itemIds = [...new Set(rows.map((r) => r.stockItemId))];
  const locIds = [...new Set(rows.flatMap((r) => [r.fromLocationId, r.toLocationId]))];
  const items = await tx
    .select({ id: stockItems.id, name: stockItems.name })
    .from(stockItems)
    .where(inArray(stockItems.id, itemIds));
  const locs = await tx
    .select({ id: locations.id, name: locations.name })
    .from(locations)
    .where(inArray(locations.id, locIds));
  const itemName = new Map(items.map((i) => [i.id, i.name]));
  const locName = new Map(locs.map((l) => [l.id, l.name]));
  return rows.map((r) => ({
    id: r.id,
    stockItemId: r.stockItemId,
    stockItemName: itemName.get(r.stockItemId) ?? 'Stock item',
    fromLocationId: r.fromLocationId,
    fromLocationName: locName.get(r.fromLocationId) ?? 'Location',
    toLocationId: r.toLocationId,
    toLocationName: locName.get(r.toLocationId) ?? 'Location',
    qtyMilli: r.qtyMilli,
    valueMinor: r.valueMinor,
    note: r.note,
    byName: r.byName,
    occurredAt: r.occurredAt.toISOString(),
  }));
}
