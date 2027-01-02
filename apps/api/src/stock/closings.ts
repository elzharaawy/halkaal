import { schema } from '@tably/db/pg';
import {
  addDays,
  CLOSING_DAYS_BACK,
  tradingDay,
  type SalesMissing,
  type StoragePlaceKind,
} from '@tably/domain';
import { zonedInstant } from '@tably/pos-core';
import { and, eq, inArray, isNotNull, lte, sql } from 'drizzle-orm';
import type { Tx } from '../db';
import { lockedThrough } from '../ledger/periods';
import { relaysBehind } from '../relay/behind';
import { readCosting } from './costing';

const { stockCounts, stockMovements } = schema;
type CountRow = typeof stockCounts.$inferSelect;
type Venue = Pick<
  typeof schema.locations.$inferSelect,
  'id' | 'businessId' | 'timezone' | 'dayRolloverHour'
>;

export const venueDay = (v: Venue, at: Date) => tradingDay(at, v.timezone, v.dayRolloverHour);

/** The first moment after a trading day. */
export const dayEnd = (v: Venue, day: string) =>
  new Date(zonedInstant(addDays(day, 1), 0, v.timezone).getTime() + v.dayRolloverHour * 3_600_000);

/** `at`, or the last moment of the day when that is over: what a closing says is true then. */
export const withinDay = (v: Venue, day: string, at: Date) =>
  new Date(Math.min(at.getTime(), dayEnd(v, day).getTime() - 1));

/** What a place held at a moment, by when things happened, not by when the cloud heard of them. */
export async function placeHeldAt(
  tx: Tx,
  placeId: string,
  at: Date,
  stockItemIds?: readonly string[],
): Promise<Map<string, number>> {
  if (stockItemIds?.length === 0) return new Map();
  const rows = await tx
    .select({
      stockItemId: stockMovements.stockItemId,
      qty: sql<string>`sum(${stockMovements.qtyMilli})`,
    })
    .from(stockMovements)
    .where(
      and(
        eq(stockMovements.placeId, placeId),
        lte(stockMovements.occurredAt, at),
        stockItemIds ? inArray(stockMovements.stockItemId, [...stockItemIds]) : undefined,
      ),
    )
    .groupBy(stockMovements.stockItemId);
  return new Map(rows.map((r) => [r.stockItemId, Number(r.qty)]));
}

/** Set when the venue's Relay may still hold sales the cloud has not seen. */
export async function salesMissing(tx: Tx, venue: Venue): Promise<SalesMissing | null> {
  const [behind] = await relaysBehind(tx, venue.businessId, venue.id);
  return behind ? { lastSeenAt: behind.lastSeenAt, queue: behind.queue, held: behind.held } : null;
}

export const countedEveryDay = (
  place: { id: string; kind: string; isSalesDefault: boolean },
  stationPlaceIds: ReadonlySet<string>,
) =>
  (place.kind as StoragePlaceKind) === 'kitchen' ||
  place.isSalesDefault ||
  stationPlaceIds.has(place.id);

export interface Refusal {
  status: 400 | 409;
  code: string;
  message: string;
  countId: string | null;
}

/** Why a closing of this day cannot be started, per place; places it can be started in are left out. */
export async function closingRefusals(
  tx: Tx,
  venue: Venue,
  day: string,
  placeIds: readonly string[],
): Promise<Map<string, Refusal>> {
  const all = (r: Omit<Refusal, 'countId'>) =>
    new Map(placeIds.map((id) => [id, { ...r, countId: null }]));
  const today = venueDay(venue, new Date());
  if (day > today)
    return all({ status: 400, code: 'BAD_DATE', message: 'This day has not started yet' });
  if (day < addDays(today, -CLOSING_DAYS_BACK))
    return all({
      status: 400,
      code: 'BAD_DATE',
      message: `A day can be closed up to ${CLOSING_DAYS_BACK} days later`,
    });
  const [first] = await tx
    .select({ entryDate: stockCounts.entryDate })
    .from(stockCounts)
    .where(
      and(
        eq(stockCounts.locationId, venue.id),
        eq(stockCounts.kind, 'first'),
        eq(stockCounts.status, 'posted'),
      ),
    );
  if (!first?.entryDate)
    return all({
      status: 409,
      code: 'INVENTORY_NOT_LIVE',
      message: 'Post the opening stock count first',
    });
  if (first.entryDate > day)
    return all({
      status: 409,
      code: 'BEFORE_OPENING',
      message: `Stock is kept here since ${first.entryDate}`,
    });
  const { since: changed } = await readCosting(tx, venue.businessId);
  if (changed && day < changed)
    return all({
      status: 409,
      code: 'BEFORE_METHOD_CHANGE',
      message: `The inventory method changed on ${changed}: the days before it are closed`,
    });
  const locked = await lockedThrough(tx, venue.businessId);
  if (locked && day <= locked)
    return all({
      status: 409,
      code: 'PERIOD_LOCKED',
      message: `The books are locked up to ${locked}`,
    });
  const counts = await tx
    .select()
    .from(stockCounts)
    .where(
      and(
        eq(stockCounts.locationId, venue.id),
        eq(stockCounts.kind, 'regular'),
        isNotNull(stockCounts.placeId),
        inArray(stockCounts.status, ['open', 'counted', 'posted']),
      ),
    );
  const end = dayEnd(venue, day);
  const since = (c: CountRow) =>
    c.closingDay ? c.closingDay > day : c.postedAt !== null && c.postedAt >= end;
  const out = new Map<string, Refusal>();
  for (const id of placeIds) {
    const here = counts.filter((c) => c.placeId === id);
    const open = here.find((c) => c.status !== 'posted' && c.closingDay !== day);
    if (here.some((c) => c.status === 'posted' && since(c)))
      out.set(id, {
        status: 409,
        code: 'COUNTED_SINCE',
        message: 'This place was counted after this day: what was missing is booked there',
        countId: null,
      });
    else if (open)
      out.set(id, {
        status: 409,
        code: 'COUNT_OPEN',
        message: `Another count of this place is in progress${open.closingDay ? ` (closing of ${open.closingDay})` : ''}: finish or cancel it first`,
        countId: open.id,
      });
  }
  return out;
}
