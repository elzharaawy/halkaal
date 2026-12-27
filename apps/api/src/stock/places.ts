import { schema } from '@tably/db/pg';
import { formatQuantity, type StockBaseUnit } from '@tably/domain';
import type { StockLevel, StockStep } from '@tably/stock';
import { and, eq, sql } from 'drizzle-orm';
import { conflict } from '../authz';
import type { Tx } from '../db';
import { AppError } from '../errors';
import { recordStep, type LevelKey, type MovementInfo } from './levels';

const { stationPlaces, stockPlaceLevels, storagePlaces } = schema;
export type PlaceRow = typeof storagePlaces.$inferSelect;

export interface VenuePlaces {
  all: PlaceRow[];
  /** Where deliveries arrive: the place of whatever names none. */
  receiving: PlaceRow;
  /** Where a sale of this kitchen station takes its ingredients from (null: a line without a station). */
  forStation: (stationId: string | null) => string;
  nameOf: (placeId: string) => string;
}

/** A venue's places and which one each kitchen station takes from. */
export async function venuePlaces(tx: Tx, locationId: string): Promise<VenuePlaces> {
  const all = await tx
    .select()
    .from(storagePlaces)
    .where(eq(storagePlaces.locationId, locationId))
    .orderBy(sql`not ${storagePlaces.isReceiving}, lower(${storagePlaces.name})`);
  const stations = await tx
    .select()
    .from(stationPlaces)
    .where(eq(stationPlaces.locationId, locationId));
  const receiving = all.find((p) => p.isReceiving);
  const sales = all.find((p) => p.isSalesDefault);
  if (!receiving || !sales)
    throw conflict('This location keeps no stock: only venues have storage places', 'NO_PLACES');
  const byStation = new Map(stations.map((s) => [s.stationId, s.placeId]));
  return {
    all,
    receiving,
    forStation: (id) => (id && byStation.get(id)) || sales.id,
    nameOf: (id) => all.find((p) => p.id === id)?.name ?? 'Place',
  };
}

/** The place a form names, or the one where deliveries arrive. Held until the change is saved: it is not archived meanwhile. */
export async function chosenPlace(
  tx: Tx,
  locationId: string,
  placeId?: string | null,
): Promise<PlaceRow> {
  const [row] = await tx
    .select()
    .from(storagePlaces)
    .where(
      and(
        eq(storagePlaces.locationId, locationId),
        placeId ? eq(storagePlaces.id, placeId) : eq(storagePlaces.isReceiving, true),
      ),
    )
    .for('share');
  if (!row) throw new AppError(400, 'INVALID_REFERENCE', 'Unknown storage place for this location');
  if (!row.isActive)
    throw conflict(`${row.name} is archived: choose another place`, 'PLACE_ARCHIVED');
  return row;
}

/** What a place holds of an item. Read it with the item's level locked (`lockLevel`): every movement waits for that lock. */
export async function heldAt(tx: Tx, placeId: string, stockItemId: string): Promise<number> {
  const [row] = await tx
    .select({ qty: stockPlaceLevels.qtyMilli })
    .from(stockPlaceLevels)
    .where(
      and(eq(stockPlaceLevels.placeId, placeId), eq(stockPlaceLevels.stockItemId, stockItemId)),
    );
  return row?.qty ?? 0;
}

/** Somebody takes stock out by hand: never more than the place holds. */
export async function assertHeld(
  tx: Tx,
  place: PlaceRow,
  item: { id: string; name: string; baseUnit: string },
  qtyMilli: number,
): Promise<void> {
  const held = await heldAt(tx, place.id, item.id);
  if (qtyMilli > held)
    throw new AppError(
      409,
      'NOT_ENOUGH_STOCK',
      `${place.name} has ${formatQuantity(Math.max(0, held), item.baseUnit as StockBaseUnit)} of ${item.name}`,
      { onHandMilli: held },
    );
}

/**
 * One change of a level whose quantity is spread over places (signed quantities that add up to it): one movement each, the
 * value on the first.
 */
export async function recordOverPlaces(
  tx: Tx,
  key: LevelKey,
  before: StockLevel,
  step: StockStep,
  over: readonly [string, number][],
  info: MovementInfo,
): Promise<void> {
  let qtyMilli = before.qtyMilli;
  for (const [i, [placeId, qty]] of over.entries()) {
    qtyMilli += qty;
    await recordStep(
      tx,
      { ...key, placeId },
      {
        level: { qtyMilli, valueMinor: step.level.valueMinor },
        movement: { qtyMilli: qty, valueMinor: i === 0 ? step.movement.valueMinor : 0 },
      },
      info,
    );
  }
}

/**
 * Stock comes back to the places it was taken from, the one that gave most first: how much to each. `taken` is what is still
 * out per place.
 */
export function backTo(taken: ReadonlyMap<string, number>, qtyMilli: number): [string, number][] {
  const out: [string, number][] = [];
  let left = qtyMilli;
  const places = [...taken]
    .filter(([, q]) => q > 0)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  for (const [placeId, held] of places) {
    const q = Math.min(left, held);
    if (q > 0) out.push([placeId, q]);
    left -= q;
  }
  return out;
}
