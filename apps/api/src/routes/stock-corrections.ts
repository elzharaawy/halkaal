import { schema } from '@tably/db/pg';
import {
  COST_OF_SALES_ACCOUNT,
  deductionRerunInputSchema,
  deductionRunSchema,
  deductionRunsSchema,
  errorResponseSchema,
  INVENTORY_ACCOUNT,
  newId,
  refundedSalesSchema,
  stockReturnInputSchema,
  stockReturnSchema,
  tradingDay,
  uuidSchema,
  type CurrencyCode,
  type DeductionRun,
  type RefundedSale,
  type StockBaseUnit,
  type StockCategory,
} from '@tably/domain';
import { deductionRerunEntry, splitCost, stockReturnEntry, type StockShift } from '@tably/ledger';
import { StockError } from '@tably/stock';
import { and, asc, desc, eq, gte, inArray, lte, or, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertLocationAccess, conflict } from '../authz';
import { withTenant, type Db, type Tx } from '../db';
import { AppError, notFound } from '../errors';
import type { LedgerService } from '../ledger/ledger-service';
import { COMPLIMENTARY_ACCOUNT, inventoryLiveSince, orderUsage, useKey } from '../stock/deduct';
import { costingOf, putBack, use } from '../stock/costing';
import { lockLevel, recordStep } from '../stock/levels';
import { backTo, venuePlaces } from '../stock/places';
import { loadRecipeBook } from '../stock/recipes';
import { loadOrders } from './orders';

const {
  businesses,
  locations,
  memberships,
  users,
  orders,
  payments,
  stockItems,
  stockMovements,
  stockReturns,
  stockDeductionRuns,
} = schema;

const errors = {
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
};
const bearer = [{ bearerAuth: [] }];
const DAY_MS = 24 * 60 * 60 * 1000;
/** A re-run covers at most this many trading days (one transaction). */
export const MAX_RERUN_DAYS = 31;

interface Taken {
  qtyMilli: number;
  valueMinor: number;
  /** How much of the quantity left with a value. */
  valuedMilli: number;
  /** The same quantity by the storage place it came from. */
  places: Map<string, number>;
}

/** What an order took of each stock item: its sale movements plus any re-run corrections (quantities positive). */
async function takenByOrders(tx: Tx, locationId: string, orderIds: string[]) {
  const out = new Map<string, Map<string, Taken>>();
  if (orderIds.length === 0) return out;
  const wanted = new Set(orderIds);
  const rows = await tx
    .select({
      sourceType: stockMovements.sourceType,
      sourceId: stockMovements.sourceId,
      stockItemId: stockMovements.stockItemId,
      placeId: stockMovements.placeId,
      qtyMilli: stockMovements.qtyMilli,
      valueMinor: stockMovements.valueMinor,
      valuedMilli: stockMovements.valuedMilli,
    })
    .from(stockMovements)
    .where(
      and(
        eq(stockMovements.locationId, locationId),
        or(
          and(eq(stockMovements.sourceType, 'sale'), inArray(stockMovements.sourceId, orderIds)),
          eq(stockMovements.sourceType, 'sale_rerun'),
        ),
      ),
    );
  for (const r of rows) {
    // a re-run's source id is "<order>:<run>"
    const orderId = r.sourceType === 'sale' ? r.sourceId : r.sourceId.split(':')[0]!;
    if (!wanted.has(orderId)) continue;
    const byItem = out.get(orderId) ?? new Map<string, Taken>();
    const cur = byItem.get(r.stockItemId) ?? nothingTaken();
    byItem.set(r.stockItemId, {
      qtyMilli: cur.qtyMilli - r.qtyMilli,
      valueMinor: cur.valueMinor - r.valueMinor,
      valuedMilli: cur.valuedMilli - (r.valuedMilli ?? r.qtyMilli),
      places: cur.places.set(r.placeId, (cur.places.get(r.placeId) ?? 0) - r.qtyMilli),
    });
    out.set(orderId, byItem);
  }
  return out;
}

/** What was put back after refunds, per order and item, and into which places. */
async function returnedByOrders(tx: Tx, orderIds: string[]) {
  const out = new Map<string, Map<string, Taken>>();
  if (orderIds.length === 0) return out;
  const returns = await tx
    .select({ id: stockReturns.id, orderId: stockReturns.orderId })
    .from(stockReturns)
    .where(inArray(stockReturns.orderId, orderIds));
  if (returns.length === 0) return out;
  const orderOf = new Map(returns.map((r) => [r.id, r.orderId]));
  const rows = await tx
    .select()
    .from(stockMovements)
    .where(
      and(
        eq(stockMovements.sourceType, 'stock_return'),
        inArray(stockMovements.sourceId, [...orderOf.keys()]),
      ),
    );
  for (const r of rows) {
    const orderId = orderOf.get(r.sourceId)!;
    const byItem = out.get(orderId) ?? new Map<string, Taken>();
    const cur = byItem.get(r.stockItemId) ?? nothingTaken();
    byItem.set(r.stockItemId, {
      qtyMilli: cur.qtyMilli + r.qtyMilli,
      valueMinor: cur.valueMinor + r.valueMinor,
      valuedMilli: cur.valuedMilli + (r.valuedMilli ?? r.qtyMilli),
      places: cur.places.set(r.placeId, (cur.places.get(r.placeId) ?? 0) + r.qtyMilli),
    });
    out.set(orderId, byItem);
  }
  return out;
}

const nothingTaken = (): Taken => ({
  qtyMilli: 0,
  valueMinor: 0,
  valuedMilli: 0,
  places: new Map(),
});

/** What is still out: taken, less what came back already. No more than that can come back. */
function stillOut(took: Taken = nothingTaken(), back: Taken = nothingTaken()): Taken {
  const places = new Map(took.places);
  for (const [id, qty] of back.places) places.set(id, (places.get(id) ?? 0) - qty);
  return {
    qtyMilli: took.qtyMilli - back.qtyMilli,
    valueMinor: took.valueMinor - back.valueMinor,
    valuedMilli: took.valuedMilli - back.valuedMilli,
    places,
  };
}

const toApp = async <T>(fn: () => Promise<T>): Promise<T> => {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof StockError) throw new AppError(err.statusCode, err.code, err.message);
    throw err;
  }
};

/**
 * Corrections to what sales took (docs/phase-4-plan.md slice 7): put stock back after a refund, and re-run the
 * deductions of past sales with today's recipes after a recipe was fixed. Both write new movements and entries;
 * nothing is ever edited.
 */
export const stockCorrectionRoutes: FastifyPluginAsyncZod<{
  db: Db;
  ledger: LedgerService;
}> = async (app, { db, ledger }) => {
  const view = app.requirePermission('inventory:view');
  const receivePerm = app.requirePermission('inventory:receive');
  const manage = app.requirePermission('inventory:manage');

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

  // ─── returns to stock after a refund ───────────────────────────────────────

  app.get(
    '/locations/:locationId/refunded-sales',
    {
      preHandler: view,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'Refunded sales that took stock, with what they took and what was put back',
        security: bearer,
        params: z.object({ locationId: uuidSchema }),
        querystring: z.object({ days: z.coerce.number().int().min(1).max(90).default(30) }),
        response: { 200: refundedSalesSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const place = await placeOf(tx, req, req.params.locationId);
        const since = new Date(Date.now() - req.query.days * DAY_MS);
        const refunded = await tx
          .select({
            orderId: payments.orderId,
            refundedMinor: sql<string>`sum(${payments.amountMinor})`,
          })
          .from(payments)
          .innerJoin(orders, eq(orders.id, payments.orderId))
          .where(
            and(
              eq(orders.locationId, place.location.id),
              eq(payments.kind, 'refund'),
              gte(payments.createdAt, since),
            ),
          )
          .groupBy(payments.orderId);
        const ids = refunded.map((r) => r.orderId);
        if (ids.length === 0) return { sales: [] };
        const rows = await tx
          .select()
          .from(orders)
          .where(inArray(orders.id, ids))
          .orderBy(desc(orders.closedAt));
        const taken = await takenByOrders(tx, place.location.id, ids);
        const back = await returnedByOrders(tx, ids);
        const itemIds = [...new Set([...taken.values()].flatMap((m) => [...m.keys()]))];
        const items = itemIds.length
          ? await tx
              .select({ id: stockItems.id, name: stockItems.name, baseUnit: stockItems.baseUnit })
              .from(stockItems)
              .where(inArray(stockItems.id, itemIds))
          : [];
        const itemOf = new Map(items.map((i) => [i.id, i]));
        const amount = new Map(refunded.map((r) => [r.orderId, Number(r.refundedMinor)]));
        const sales: RefundedSale[] = [];
        for (const o of rows) {
          const took = taken.get(o.id);
          if (!took || took.size === 0) continue;
          sales.push({
            orderId: o.id,
            orderNumber: o.orderNumber,
            tradingDay: o.tradingDay,
            refundedMinor: amount.get(o.id) ?? 0,
            items: [...took]
              .filter(([, t]) => t.qtyMilli > 0)
              .map(([stockItemId, t]) => ({
                stockItemId,
                name: itemOf.get(stockItemId)?.name ?? 'Stock item',
                baseUnit: (itemOf.get(stockItemId)?.baseUnit ?? 'each') as StockBaseUnit,
                takenMilli: t.qtyMilli,
                returnedMilli: back.get(o.id)?.get(stockItemId)?.qtyMilli ?? 0,
              }))
              .sort((a, b) => a.name.localeCompare(b.name)),
          });
        }
        return { sales };
      }),
  );

  app.post(
    '/orders/:orderId/stock-returns',
    {
      preHandler: receivePerm,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary:
          'Put stock a refunded sale took back on the shelf, at the value it left with (Dr inventory, Cr cost of sales)',
        security: bearer,
        params: z.object({ orderId: uuidSchema }),
        body: stockReturnInputSchema,
        response: { 201: stockReturnSchema, ...errors },
      },
    },
    async (req, reply) => {
      const out = await withTenant(db, req.user.org, async (tx) => {
        const [order] = await tx.select().from(orders).where(eq(orders.id, req.params.orderId));
        if (!order) throw notFound('Order not found');
        const place = await placeOf(tx, req, order.locationId);
        const [refund] = await tx
          .select({ id: payments.id })
          .from(payments)
          .where(and(eq(payments.orderId, order.id), eq(payments.kind, 'refund')))
          .limit(1);
        if (!refund)
          throw conflict('Only stock of a refunded sale can be returned', 'NOT_REFUNDED');
        const itemId = req.body.stockItemId;
        const [item] = await tx.select().from(stockItems).where(eq(stockItems.id, itemId));
        if (!item || item.businessId !== order.businessId) throw notFound('Stock item not found');
        const key = {
          orgId: order.orgId,
          businessId: order.businessId,
          locationId: order.locationId,
          stockItemId: itemId,
        };
        const costing = await costingOf(tx, order.businessId);
        // the level's lock also queues two returns of the same order and item
        const level = await lockLevel(tx, key);
        const took = (await takenByOrders(tx, order.locationId, [order.id]))
          .get(order.id)
          ?.get(itemId);
        const back = (await returnedByOrders(tx, [order.id])).get(order.id)?.get(itemId);
        const left = stillOut(took, back);
        if (req.body.qtyMilli > left.qtyMilli)
          throw conflict(
            left.qtyMilli <= 0
              ? `Nothing of ${item.name} is left to return from this sale`
              : 'That is more than the sale took',
            'MORE_THAN_TAKEN',
          );
        const who = await whoAmI(tx, req.user.mid);
        const now = new Date();
        const note = req.body.note?.trim() || null;
        const returnId = newId();
        const info = {
          kind: 'return' as const,
          occurredAt: now,
          sourceType: 'stock_return',
          sourceId: returnId,
          note: `Refund of order #${order.orderNumber}${note ? `: ${note}` : ''}`,
          byName: who,
        };
        // it goes back to where the sale took it from
        const over = backTo(left.places, req.body.qtyMilli);
        const valueMinor = await toApp(() => putBack(tx, costing, key, level, over, left, info));
        const [row] = await tx
          .insert(stockReturns)
          .values({
            id: returnId,
            ...key,
            orderId: order.id,
            qtyMilli: req.body.qtyMilli,
            valueMinor,
            note,
            byName: who,
            occurredAt: now,
          })
          .returning();
        const account = await ledger.accountsByCode(tx, order.businessId);
        const cat = item.category as StockCategory;
        const draft = stockReturnEntry({
          orgId: order.orgId,
          businessId: order.businessId,
          locationId: order.locationId,
          entryDate: tradingDay(now, place.location.timezone, place.location.dayRolloverHour),
          currency: place.currency as CurrencyCode,
          returnId: row!.id,
          label: `${item.name}, order #${order.orderNumber}`,
          amounts: [
            {
              expenseAccountId: account(COST_OF_SALES_ACCOUNT[cat]),
              inventoryAccountId: account(INVENTORY_ACCOUNT[cat]),
              valueMinor,
            },
          ],
        });
        if (draft) await ledger.postInTx(tx, draft);
        return {
          id: row!.id,
          orderId: order.id,
          stockItemId: itemId,
          qtyMilli: row!.qtyMilli,
          valueMinor: row!.valueMinor,
          note: row!.note,
          byName: who,
          occurredAt: now.toISOString(),
        };
      });
      return reply.code(201).send(out);
    },
  );

  // ─── re-run of deductions ──────────────────────────────────────────────────

  const runDto = (r: typeof stockDeductionRuns.$inferSelect): DeductionRun => ({
    id: r.id,
    locationId: r.locationId,
    fromDay: r.fromDay,
    toDay: r.toDay,
    orders: r.orders,
    changed: r.changed,
    valueMinor: r.valueMinor,
    byName: r.byName,
    createdAt: r.createdAt.toISOString(),
  });

  app.get(
    '/locations/:locationId/deduction-runs',
    {
      preHandler: view,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary: 'Re-runs of deductions at a location, newest first',
        security: bearer,
        params: z.object({ locationId: uuidSchema }),
        response: { 200: deductionRunsSchema, ...errors },
      },
    },
    async (req) =>
      withTenant(db, req.user.org, async (tx) => {
        const place = await placeOf(tx, req, req.params.locationId);
        const rows = await tx
          .select()
          .from(stockDeductionRuns)
          .where(eq(stockDeductionRuns.locationId, place.location.id))
          .orderBy(desc(stockDeductionRuns.createdAt))
          .limit(50);
        return { runs: rows.map(runDto) };
      }),
  );

  app.post(
    '/locations/:locationId/deduction-runs',
    {
      preHandler: manage,
      config: { feature: 'inventory' },
      schema: {
        tags: ['inventory'],
        summary:
          "Deduct a location's paid sales between two trading days again with today's recipes: the difference is booked as corrections, never edits",
        security: bearer,
        params: z.object({ locationId: uuidSchema }),
        body: deductionRerunInputSchema,
        response: { 201: deductionRunSchema, ...errors },
      },
    },
    async (req, reply) => {
      const out = await withTenant(db, req.user.org, async (tx) => {
        const place = await placeOf(tx, req, req.params.locationId);
        const loc = place.location;
        const { from, to } = req.body;
        if (from > to) throw new AppError(400, 'INVALID_RANGE', 'The start is after the end');
        const days = (Date.parse(to) - Date.parse(from)) / DAY_MS + 1;
        if (days > MAX_RERUN_DAYS)
          throw new AppError(
            400,
            'RANGE_TOO_LONG',
            `Re-run at most ${MAX_RERUN_DAYS} days at a time`,
          );
        const live = await inventoryLiveSince(tx, loc.id);
        if (!live)
          throw conflict(
            `${loc.name} has no stock yet: post its first count first`,
            'INVENTORY_NOT_LIVE',
          );
        const costing = await costingOf(tx, loc.businessId);
        if (costing.since && from < costing.since)
          throw conflict(
            `The inventory method changed on ${costing.since}: the days before it are counted and closed`,
            'BEFORE_METHOD_CHANGE',
          );
        // one run at a time per location
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`rerun:${loc.id}`}, 0))`,
        );

        const rows = await tx
          .select()
          .from(orders)
          .where(
            and(
              eq(orders.locationId, loc.id),
              eq(orders.status, 'paid'),
              gte(orders.tradingDay, from),
              lte(orders.tradingDay, to),
              gte(orders.closedAt, live),
            ),
          )
          .orderBy(asc(orders.closedAt), asc(orders.id));
        const full = await loadOrders(tx, rows);
        const book = await loadRecipeBook(tx, loc.businessId);
        const { forStation } = await venuePlaces(tx, loc.id);
        const now = new Date();
        const runId = newId();
        const taken = await takenByOrders(
          tx,
          loc.id,
          rows.map((r) => r.id),
        );
        const returned = await returnedByOrders(
          tx,
          rows.map((r) => r.id),
        );

        // what changes, per order and item
        const changes: {
          orderId: string;
          orderNumber: number;
          stockItemId: string;
          /** Where a sale would take it from today. */
          placeId: string | null;
          delta: number;
          /** What the order uses of it by today's recipes, and how much of that was given free. */
          uses: number;
          free: number;
        }[] = [];
        rows.forEach((row, i) => {
          const { usage, free } = orderUsage(book, full[i]!, now, forStation);
          const had = taken.get(row.id) ?? new Map<string, Taken>();
          for (const id of new Set([...usage.map((u) => u.stockItemId), ...had.keys()])) {
            const uses = usage.filter((u) => u.stockItemId === id);
            const want = uses.reduce((s, u) => s + u.qtyMilli, 0);
            const delta = want - (had.get(id)?.qtyMilli ?? 0);
            if (delta !== 0)
              changes.push({
                orderId: row.id,
                orderNumber: row.orderNumber,
                stockItemId: id,
                placeId: uses[0]?.placeId ?? null,
                delta,
                uses: want,
                free: uses.reduce((s, u) => s + (free.get(useKey(u)) ?? 0), 0),
              });
          }
        });
        const itemIds = [...new Set(changes.map((c) => c.stockItemId))].sort();
        const items = itemIds.length
          ? await tx.select().from(stockItems).where(inArray(stockItems.id, itemIds))
          : [];
        const itemOf = new Map(items.map((i) => [i.id, i]));
        const base = { orgId: loc.orgId, businessId: loc.businessId, locationId: loc.id };
        // lock every level first, in id order, like every other writer
        for (const id of itemIds) await lockLevel(tx, { ...base, stockItemId: id });

        const account = await ledger.accountsByCode(tx, loc.businessId);
        const shifts: StockShift[] = [];
        const changedOrders = new Set<string>();
        let net = 0;
        for (const c of changes) {
          const item = itemOf.get(c.stockItemId);
          // an archived ingredient is not taken any more (the original sale recorded it); giving back is fine
          if (!item || (c.delta > 0 && !item.isActive)) continue;
          const key = { ...base, stockItemId: c.stockItemId };
          const level = await lockLevel(tx, key);
          const had = taken.get(c.orderId)?.get(c.stockItemId) ?? nothingTaken();
          // Only what is still out comes back: a refund may have returned some of it, or all, already.
          const left = stillOut(had, returned.get(c.orderId)?.get(c.stockItemId));
          const back = Math.min(-c.delta, left.qtyMilli);
          if (c.delta < 0 && back <= 0) continue;
          const info = {
            kind: 'correction' as const,
            occurredAt: now,
            sourceType: 'sale_rerun',
            sourceId: `${c.orderId}:${runId}`,
            note: `Re-run of order #${c.orderNumber}`,
          };
          let costMinor: number;
          if (c.delta > 0) {
            // What was taken from a place stays that place's, wherever the station takes from now.
            const placeId = backTo(had.places, 1)[0]?.[0] ?? c.placeId!;
            const step = use(costing, placeId, level, c.delta);
            await recordStep(tx, { ...key, placeId }, step, info);
            costMinor = 0 - step.movement.valueMinor;
          } else {
            const over = backTo(left.places, back);
            costMinor = 0 - (await toApp(() => putBack(tx, costing, key, level, over, left, info)));
          }
          const cat = item.category as StockCategory;
          const cost = splitCost(costMinor, c.uses, c.free);
          for (const [code, valueMinor] of [
            [COST_OF_SALES_ACCOUNT[cat], cost.soldMinor],
            [COMPLIMENTARY_ACCOUNT, cost.freeMinor],
          ] as const)
            if (valueMinor !== 0)
              shifts.push({
                expenseAccountId: account(code),
                inventoryAccountId: account(INVENTORY_ACCOUNT[cat]),
                valueMinor,
              });
          net += costMinor;
          changedOrders.add(c.orderId);
        }
        const who = await whoAmI(tx, req.user.mid);
        const [run] = await tx
          .insert(stockDeductionRuns)
          .values({
            id: runId,
            ...base,
            fromDay: from,
            toDay: to,
            orders: rows.length,
            changed: changedOrders.size,
            valueMinor: net,
            byName: who,
          })
          .returning();
        const draft = deductionRerunEntry({
          ...base,
          entryDate: tradingDay(now, loc.timezone, loc.dayRolloverHour),
          currency: place.currency as CurrencyCode,
          runId,
          label: `${from} to ${to} at ${loc.name}`,
          shifts,
        });
        if (draft) await ledger.postInTx(tx, draft);
        return runDto(run!);
      });
      return reply.code(201).send(out);
    },
  );
};
