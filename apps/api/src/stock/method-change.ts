import { schema } from '@tably/db/pg';
import {
  addDays,
  COST_OF_SALES_ACCOUNT,
  INVENTORY_ACCOUNT,
  METHOD_CHANGE_GRACE_DAYS,
  newId,
  type CurrencyCode,
  type InventoryMethod,
  type StockCategory,
} from '@tably/domain';
import { stockCostEntry, type StockShift } from '@tably/ledger';
import { and, asc, eq, sql } from 'drizzle-orm';
import { withTenant, type Db, type Tx } from '../db';
import type { LedgerService } from '../ledger/ledger-service';
import { holdBooksOpen, lockedThrough } from '../ledger/periods';
import { relaysBehind } from '../relay/behind';
import { closedPlaces } from './audit';
import { dayEnd, placeHeldAt, venueDay } from './closings';
import { holdMethodForChange, readCosting, revalue } from './costing';
import { lockLevel, recordStep, type VenueStep } from './levels';

const {
  businesses,
  inventoryMethodChanges,
  inventoryMethodChangeVenues,
  kitchenStations,
  locations,
  stationPlaces,
  stockCounts,
  stockItems,
  stockLevels,
  storagePlaces,
} = schema;
export type MethodChangeRow = typeof inventoryMethodChanges.$inferSelect;

/** The venues of a business that have places, and when each one's opening stock was counted. */
async function venuesOf(tx: Tx, businessId: string) {
  return tx
    .select({ venue: locations, openedOn: stockCounts.entryDate })
    .from(locations)
    .leftJoin(
      stockCounts,
      and(
        eq(stockCounts.locationId, locations.id),
        eq(stockCounts.kind, 'first'),
        eq(stockCounts.status, 'posted'),
      ),
    )
    .where(
      and(
        eq(locations.businessId, businessId),
        sql`exists (select 1 from ${storagePlaces} p where p.location_id = ${locations.id})`,
      ),
    )
    .orderBy(asc(locations.name), asc(locations.id));
}

/** What a scheduled change still waits for. */
export async function changeState(tx: Tx, change: MethodChangeRow) {
  const lastDay = addDays(change.firstDay, -1);
  const behind = await relaysBehind(tx, change.businessId);
  const now = new Date();
  const venues = [];
  for (const { venue, openedOn } of await venuesOf(tx, change.businessId)) {
    // a venue that opened its stock later has nothing of the old month to count
    const counts = openedOn !== null && openedOn <= lastDay;
    const places = counts ? await closedPlaces(tx, venue.id, lastDay) : [];
    venues.push({
      venue,
      counts,
      over: venueDay(venue, now) > lastDay,
      posted: places.filter((p) => p.count).length,
      of: places.length,
      missing: places.filter((p) => !p.count).map((p) => p.name),
      relayBehind: behind.some((r) => r.locationId === venue.id),
    });
  }
  const through = await lockedThrough(tx, change.businessId);
  // only stock that Simple booked already is put back into the old month
  const locked = change.fromMethod === 'simple' && through !== null && through >= lastDay;
  const setUp = change.toMethod === 'simple' ? await notReadyForSimple(tx, change.businessId) : [];
  return {
    lastDay,
    until: addDays(change.firstDay, METHOD_CHANGE_GRACE_DAYS),
    locked,
    venues,
    ready:
      !locked &&
      setUp.length === 0 &&
      venues.every((v) => v.over && v.posted === v.of && !v.relayBehind),
    /** Every venue is past the days the change was given. */
    tooLate:
      venues.length === 0
        ? now.toISOString().slice(0, 10) > addDays(change.firstDay, METHOD_CHANGE_GRACE_DAYS)
        : venues.every(
            (v) => venueDay(v.venue, now) > addDays(change.firstDay, METHOD_CHANGE_GRACE_DAYS),
          ),
  };
}

/** Simple needs stores that receive and kitchens that cook: what is set up another way, per venue. */
export async function notReadyForSimple(tx: Tx, businessId: string) {
  const out: { locationId: string; name: string; problems: string[] }[] = [];
  for (const { venue } of await venuesOf(tx, businessId)) {
    const places = await tx
      .select()
      .from(storagePlaces)
      .where(eq(storagePlaces.locationId, venue.id));
    const stations = await tx
      .select({ name: kitchenStations.name, place: storagePlaces })
      .from(stationPlaces)
      .innerJoin(kitchenStations, eq(kitchenStations.id, stationPlaces.stationId))
      .innerJoin(storagePlaces, eq(storagePlaces.id, stationPlaces.placeId))
      .where(and(eq(stationPlaces.locationId, venue.id), eq(kitchenStations.isActive, true)))
      .orderBy(asc(kitchenStations.name));
    const problems: string[] = [];
    const receiving = places.find((p) => p.isReceiving);
    const sales = places.find((p) => p.isSalesDefault);
    if (receiving?.kind === 'kitchen')
      problems.push(`Deliveries arrive in ${receiving.name}, a kitchen`);
    if (sales?.kind === 'store')
      problems.push(`Sales without a station take from ${sales.name}, a store`);
    for (const s of stations)
      if (s.place.kind === 'store') problems.push(`${s.name} takes from ${s.place.name}, a store`);
    if (problems.length) out.push({ locationId: venue.id, name: venue.name, problems });
  }
  return out;
}

/**
 * The change happens (docs/phase-8-plan.md §9): each venue's value is made what the new method keeps a value of, as if it had
 * been so since midnight of the first day. Leaving Simple, what the kitchens held that night goes back into stock first, dated
 * the last day: it was booked as cost and will be booked again when it is used. The rest (the kitchens' stock, or what was sold
 * since) is cost on the first day.
 */
async function apply(
  tx: Tx,
  ledger: LedgerService,
  change: MethodChangeRow,
  state: Awaited<ReturnType<typeof changeState>>,
) {
  const [business] = await tx
    .select({ currency: businesses.currency })
    .from(businesses)
    .where(eq(businesses.id, change.businessId));
  const account = await ledger.accountsByCode(tx, change.businessId);
  const costing = await readCosting(tx, change.businessId);
  const to = change.toMethod as InventoryMethod;
  for (const { venue } of state.venues) {
    const rowId = newId();
    const midnight = dayEnd(venue, state.lastDay);
    const places = await tx
      .select()
      .from(storagePlaces)
      .where(eq(storagePlaces.locationId, venue.id));
    const receiving = places.find((p) => p.isReceiving)!;
    const kitchens = places.filter((p) => p.kind === 'kitchen');
    const heldThen = new Map<string, number>();
    if (change.fromMethod === 'simple')
      for (const k of kitchens)
        for (const [id, qty] of await placeHeldAt(tx, k.id, new Date(midnight.getTime() - 1)))
          heldThen.set(id, (heldThen.get(id) ?? 0) + qty);
    const { rows: now } = await tx.execute<{ id: string; qty: string }>(sql`
      select l.stock_item_id as id, sum(l.qty_milli) as qty from stock_place_levels l
      join storage_places p on p.id = l.place_id
      where l.location_id = ${venue.id} and p.kind = 'store' group by 1`);
    const inStores = new Map(now.map((r) => [r.id, Number(r.qty)]));
    const items = await tx
      .select({ id: stockItems.id, category: stockItems.category })
      .from(stockLevels)
      .innerJoin(stockItems, eq(stockItems.id, stockLevels.stockItemId))
      .where(eq(stockLevels.locationId, venue.id))
      .orderBy(asc(stockItems.id));
    const back: StockShift[] = [];
    const cost: StockShift[] = [];
    for (const item of items) {
      const key = {
        orgId: venue.orgId,
        businessId: venue.businessId,
        locationId: venue.id,
        stockItemId: item.id,
      };
      const category = item.category as StockCategory;
      const book = async (
        step: VenueStep,
        sourceType: 'stock_method_put_back' | 'stock_method_change',
        occurredAt: Date,
        shifts: StockShift[],
      ) => {
        if (step.movement.valuedMilli === 0 && step.movement.valueMinor === 0) return;
        await recordStep(tx, { ...key, placeId: receiving.id }, step, {
          kind: 'method_change',
          occurredAt,
          sourceType,
          sourceId: rowId,
          note:
            sourceType === 'stock_method_put_back'
              ? 'In the kitchens when the method changed: back into stock'
              : 'The inventory method changed',
          byName: change.createdByName,
        });
        shifts.push({
          expenseAccountId: account(COST_OF_SALES_ACCOUNT[category]),
          inventoryAccountId: account(INVENTORY_ACCOUNT[category]),
          valueMinor: -step.movement.valueMinor,
        });
      };
      let level = await lockLevel(tx, key);
      const then = Math.max(0, heldThen.get(item.id) ?? 0);
      if (then > 0) {
        const value = await costing.costOf(level, key, then);
        const step: VenueStep = {
          level: {
            ...level,
            valuedMilli: level.valuedMilli + then,
            valueMinor: level.valueMinor + value,
          },
          movement: { qtyMilli: 0, valuedMilli: then, valueMinor: value },
        };
        await book(step, 'stock_method_put_back', new Date(midnight.getTime() - 1), back);
        level = step.level;
      }
      const target = to === 'simple' ? (inStores.get(item.id) ?? 0) : level.qtyMilli;
      const step = revalue(level, target, await costing.costOf(level, key, Math.max(0, target)));
      await book(step, 'stock_method_change', midnight, cost);
    }
    const base = {
      orgId: venue.orgId,
      businessId: venue.businessId,
      locationId: venue.id,
      currency: business!.currency as CurrencyCode,
      sourceId: rowId,
    };
    for (const draft of [
      stockCostEntry({
        ...base,
        entryDate: state.lastDay,
        sourceType: 'stock_method_put_back',
        description: `Stock in the kitchens of ${venue.name}, back from cost: inventory method changes`,
        shifts: back,
      }),
      stockCostEntry({
        ...base,
        entryDate: change.firstDay,
        sourceType: 'stock_method_change',
        description: `Inventory method changed at ${venue.name}`,
        shifts: cost,
      }),
    ])
      if (draft) await ledger.postInTx(tx, draft);
    const sum = (list: StockShift[]) => list.reduce((s, x) => s + x.valueMinor, 0);
    await tx.insert(inventoryMethodChangeVenues).values({
      id: rowId,
      orgId: change.orgId,
      businessId: change.businessId,
      changeId: change.id,
      locationId: venue.id,
      putBackMinor: 0 - sum(back),
      costMinor: sum(cost),
    });
  }
  await tx
    .update(businesses)
    .set({ inventoryMethod: to })
    .where(eq(businesses.id, change.businessId));
}

/** One scheduled change: done when everything is there, given up when it is too late, else left alone. */
async function tryChange(tx: Tx, ledger: LedgerService, changeId: string) {
  const [seen] = await tx
    .select()
    .from(inventoryMethodChanges)
    .where(eq(inventoryMethodChanges.id, changeId));
  if (seen?.status !== 'scheduled') return null;
  // most runs end here, without stopping anybody
  const early = await changeState(tx, seen);
  if (!early.ready && !early.tooLate) return null;
  await holdMethodForChange(tx, seen.businessId);
  await holdBooksOpen(tx, seen.businessId);
  const [change] = await tx
    .select()
    .from(inventoryMethodChanges)
    .where(eq(inventoryMethodChanges.id, changeId))
    .for('update');
  if (change?.status !== 'scheduled') return null;
  const state = await changeState(tx, change);
  const status = state.ready ? 'applied' : state.tooLate ? 'missed' : null;
  if (!status) return null;
  if (status === 'applied') await apply(tx, ledger, change, state);
  await tx
    .update(inventoryMethodChanges)
    .set({ status, endedAt: new Date() })
    .where(eq(inventoryMethodChanges.id, changeId));
  return status;
}

/** The background job, and after each closing: every change whose last day may be over. */
export async function applyDueMethodChanges(
  db: Db,
  ledger: LedgerService,
  only?: { businessId: string },
): Promise<{ applied: number; missed: number; failed: number; errors: string[] }> {
  const { rows } = await db.execute<{ org_id: string; business_id: string; change_id: string }>(
    sql`select org_id, business_id, change_id from stock_method_change_targets()`,
  );
  const out = { applied: 0, missed: 0, failed: 0, errors: [] as string[] };
  for (const t of rows) {
    if (only && t.business_id !== only.businessId) continue;
    try {
      const done = await withTenant(db, t.org_id, (tx) => tryChange(tx, ledger, t.change_id));
      if (done) out[done] += 1;
    } catch (error) {
      out.failed += 1;
      out.errors.push(String((error as Error)?.message ?? error).slice(0, 300));
    }
  }
  return out;
}
