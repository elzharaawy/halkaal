import { schema } from '@tably/db/pg';
import { divRoundHalfEven, type InventoryMethod, type StoragePlaceKind } from '@tably/domain';
import {
  giveBack,
  issue,
  receive,
  settleShortfall,
  type StockLevel,
  type StockStep,
} from '@tably/stock';
import { and, eq, sql } from 'drizzle-orm';
import type { Tx } from '../db';
import {
  lockLevel,
  recordStep,
  type LevelKey,
  type MovementInfo,
  type PlaceKey,
  type VenueLevel,
  type VenueStep,
} from './levels';
import { loadCosts } from './recipes';

const { businesses, inventoryMethodChanges, storagePlaces } = schema;

/**
 * How a business books the cost of its stock (docs/phase-8-plan.md §9). A level has a quantity and, apart from it, the
 * quantity its value is of: `valued` says whether a place's stock is part of that, `booksUse` whether taking from a place
 * (a sale, a count) is a cost by itself.
 *
 * | Method | valued      | booksUse    |
 * | ------ | ----------- | ----------- |
 * | recipe | every place | every place |
 * | simple | stores      | stores      |
 * | audit  | every place | none        |
 */
export interface Costing {
  method: InventoryMethod;
  /** The first day of the method in use; null when it never changed. */
  since: string | null;
  valued: (placeId: string) => boolean;
  booksUse: (placeId: string) => boolean;
  /** `qtyMilli` at the average cost, else at the last supplier price, else nothing. */
  costOf: (level: VenueLevel, key: LevelKey, qtyMilli: number) => Promise<number>;
}

const methodLock = (businessId: string) =>
  sql`hashtextextended(${`stock-method:${businessId}`}, 0)`;
/** The method changes only when nobody is moving stock. */
export const holdMethodForChange = (tx: Tx, businessId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(${methodLock(businessId)})`);

/** Read this before locking any level: the method stays what it is until the transaction ends. */
export async function costingOf(tx: Tx, businessId: string): Promise<Costing> {
  await tx.execute(sql`select pg_advisory_xact_lock_shared(${methodLock(businessId)})`);
  return readCosting(tx, businessId);
}

/** The same without holding it, for reading. */
export async function readCosting(tx: Tx, businessId: string): Promise<Costing> {
  const [row] = await tx
    .select({
      method: businesses.inventoryMethod,
      since: sql<string | null>`(select max(c.first_day)::text from ${inventoryMethodChanges} c
        where c.business_id = ${businessId} and c.status = 'applied')`,
    })
    .from(businesses)
    .where(eq(businesses.id, businessId));
  const method = (row?.method ?? 'recipe') as InventoryMethod;
  const stores = new Set(
    method === 'simple'
      ? (
          await tx
            .select({ id: storagePlaces.id })
            .from(storagePlaces)
            .where(
              and(
                eq(storagePlaces.businessId, businessId),
                eq(storagePlaces.kind, 'store' satisfies StoragePlaceKind),
              ),
            )
        ).map((p) => p.id)
      : [],
  );
  const prices = new Map<string, Awaited<ReturnType<typeof loadCosts>>>();
  return {
    method,
    since: row?.since ?? null,
    valued: (id) => method !== 'simple' || stores.has(id),
    booksUse: (id) => method === 'recipe' || (method === 'simple' && stores.has(id)),
    async costOf(level, key, qtyMilli) {
      if (level.valuedMilli > 0 && level.valueMinor > 0)
        return share(level.valueMinor, qtyMilli, level.valuedMilli);
      const costs = prices.get(key.locationId) ?? (await loadCosts(tx, businessId, key.locationId));
      prices.set(key.locationId, costs);
      const cost = costs(key.stockItemId);
      return cost && cost.qtyMilli > 0 ? share(cost.valueMinor, qtyMilli, cost.qtyMilli) : 0;
    },
  };
}

const share = (valueMinor: number, qtyMilli: number, ofMilli: number) =>
  Number(divRoundHalfEven(BigInt(valueMinor) * BigInt(qtyMilli), BigInt(ofMilli)));

/** A stock rule on the part of the level that has a value; the quantity on hand moves with it. */
export function valuedStep(level: VenueLevel, rule: (valued: StockLevel) => StockStep): VenueStep {
  const step = rule({ qtyMilli: level.valuedMilli, valueMinor: level.valueMinor });
  return {
    level: {
      qtyMilli: level.qtyMilli + step.movement.qtyMilli,
      valuedMilli: step.level.qtyMilli,
      valueMinor: step.level.valueMinor,
    },
    movement: { ...step.movement, valuedMilli: step.movement.qtyMilli },
  };
}

/** Stock moves without a value. */
export const quantityOnly = (level: VenueLevel, qtyMilli: number): VenueStep => ({
  level: { ...level, qtyMilli: level.qtyMilli + qtyMilli },
  movement: { qtyMilli, valuedMilli: 0, valueMinor: 0 },
});

/** Stock is used from a place: at its cost, or as a quantity when the method books the cost another way. */
export const use = (c: Costing, placeId: string, level: VenueLevel, qtyMilli: number): VenueStep =>
  c.booksUse(placeId)
    ? valuedStep(level, (l) => issue(l, qtyMilli))
    : quantityOnly(level, -qtyMilli);

/** Waste: at the average cost, also from a kitchen without a value (its cost moves from cost of sales to waste). */
export async function wasteFrom(
  c: Costing,
  key: PlaceKey,
  level: VenueLevel,
  qtyMilli: number,
): Promise<{ step: VenueStep; valueMinor: number }> {
  if (!c.valued(key.placeId))
    return {
      step: quantityOnly(level, -qtyMilli),
      valueMinor: await c.costOf(level, key, qtyMilli),
    };
  const step = valuedStep(level, (l) => issue(l, qtyMilli));
  return { step, valueMinor: -step.movement.valueMinor };
}

export interface StockIn {
  level: VenueLevel;
  /** Went straight into a kitchen whose stock has no value (Simple): its cost now. */
  kitchenMinor: number;
  /** Paid for what was sold before it was there. */
  shortMinor: number;
}

/**
 * Stock with a value arrives in a place: into the level's value, or, in a place without one, through it into cost. The
 * caller posts `kitchenMinor` (`stock_to_kitchen`) and `shortMinor` (`stock_shortfall`).
 */
export async function stockIn(
  tx: Tx,
  c: Costing,
  key: PlaceKey,
  got: { qtyMilli: number; valueMinor: number },
  info: MovementInfo,
  soldBefore: string,
): Promise<StockIn> {
  const level = await lockLevel(tx, key);
  if (!c.valued(key.placeId)) {
    const arrived: VenueStep = {
      level: {
        ...level,
        qtyMilli: level.qtyMilli + got.qtyMilli,
        valueMinor: level.valueMinor + got.valueMinor,
      },
      movement: { qtyMilli: got.qtyMilli, valuedMilli: 0, valueMinor: got.valueMinor },
    };
    await recordStep(tx, key, arrived, info);
    const after = { ...arrived.level, valueMinor: level.valueMinor };
    if (got.valueMinor > 0)
      await recordStep(
        tx,
        key,
        { level: after, movement: { qtyMilli: 0, valuedMilli: 0, valueMinor: -got.valueMinor } },
        { ...info, kind: 'to_kitchen', sourceType: 'stock_to_kitchen', note: 'Booked as cost' },
      );
    return { level: after, kitchenMinor: got.valueMinor, shortMinor: 0 };
  }
  const step = valuedStep(level, (l) => receive(l, got));
  await recordStep(tx, key, step, info);
  const before = { qtyMilli: level.valuedMilli, valueMinor: level.valueMinor };
  const settle = settleShortfall(
    before,
    { qtyMilli: step.level.valuedMilli, valueMinor: step.level.valueMinor },
    got,
  );
  if (!settle) return { level: step.level, kitchenMinor: 0, shortMinor: 0 };
  const after = { ...step.level, valueMinor: settle.level.valueMinor };
  await recordStep(
    tx,
    key,
    { level: after, movement: { ...settle.movement, valuedMilli: 0 } },
    { ...info, kind: 'sale', sourceType: 'sale_shortfall', note: soldBefore },
  );
  return { level: after, kitchenMinor: 0, shortMinor: -settle.movement.valueMinor };
}

/** What a sale took and has not come back: its quantity, how much of that had a value, and the value. */
export interface TakenStock {
  qtyMilli: number;
  valuedMilli: number;
  valueMinor: number;
}

/**
 * Stock a sale took comes back to its places. What it is worth: what it left with, or the average cost when the sale booked
 * none (another method was in use) and the places have a value now.
 */
export async function putBack(
  tx: Tx,
  c: Costing,
  key: LevelKey,
  before: VenueLevel,
  over: readonly [string, number][],
  taken: TakenStock,
  info: MovementInfo,
): Promise<number> {
  const qty = over.reduce((s, [id, q]) => s + (c.booksUse(id) ? q : 0), 0);
  let value = 0;
  if (qty > 0)
    value =
      taken.valuedMilli >= qty
        ? giveBack({ qtyMilli: 0, valueMinor: 0 }, qty, {
            qtyMilli: taken.valuedMilli,
            valueMinor: taken.valueMinor,
          }).movement.valueMinor
        : await c.costOf(before, key, qty);
  let level = before;
  let left = value;
  for (const [placeId, q] of over) {
    const step = c.booksUse(placeId)
      ? valuedStep(level, (l) => receive(l, { qtyMilli: q, valueMinor: left }))
      : quantityOnly(level, q);
    if (c.booksUse(placeId)) left = 0;
    await recordStep(tx, { ...key, placeId }, step, info);
    level = step.level;
  }
  return value;
}

/**
 * The level with value for exactly `targetMilli`, whatever is on hand: less takes its share out, more comes in at the average
 * cost (or `costMinor`, what the target quantity costs, when there is none).
 */
export function revalue(level: VenueLevel, targetMilli: number, costMinor: number): VenueStep {
  const from = level.valuedMilli;
  let value: number;
  if (targetMilli === from) value = level.valueMinor;
  else if (targetMilli <= 0) value = 0;
  else if (from > 0 && level.valueMinor > 0)
    value =
      targetMilli > from
        ? level.valueMinor + share(level.valueMinor, targetMilli - from, from)
        : level.valueMinor - share(level.valueMinor, from - targetMilli, from);
  else value = level.valueMinor + costMinor;
  return {
    level: { ...level, valuedMilli: targetMilli, valueMinor: value },
    movement: {
      qtyMilli: 0,
      valuedMilli: targetMilli - from,
      valueMinor: value - level.valueMinor,
    },
  };
}
