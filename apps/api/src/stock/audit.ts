import { schema } from '@tably/db/pg';
import {
  COST_OF_SALES_ACCOUNT,
  INVENTORY_ACCOUNT,
  type CurrencyCode,
  type StockCategory,
} from '@tably/domain';
import { stockCostEntry, type StockShift } from '@tably/ledger';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { Tx } from '../db';
import type { LedgerService } from '../ledger/ledger-service';
import { withinDay } from './closings';
import { revalue, type Costing } from './costing';
import { lockLevel, recordStep } from './levels';

const { stockCounts, stockItems, stockLevels, storagePlaces } = schema;
type Venue = typeof schema.locations.$inferSelect;

/** Closings of one venue are posted one after the other, so the last one sees all the others. */
export const queueClosings = (tx: Tx, locationId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`closings:${locationId}`}, 0))`);

/** Every active place of a venue with its posted closing of a day, if there is one. */
export async function closedPlaces(tx: Tx, locationId: string, day: string) {
  return tx
    .select({ id: storagePlaces.id, name: storagePlaces.name, count: stockCounts })
    .from(storagePlaces)
    .leftJoin(
      stockCounts,
      and(
        eq(stockCounts.placeId, storagePlaces.id),
        eq(stockCounts.closingDay, day),
        eq(stockCounts.status, 'posted'),
      ),
    )
    .where(and(eq(storagePlaces.locationId, locationId), eq(storagePlaces.isActive, true)))
    .orderBy(asc(storagePlaces.name));
}

/** Each venue that keeps stock with the last day, up to `until`, on which every active place was closed. */
export async function lastFullCounts(tx: Tx, businessId: string, until: string) {
  const { rows } = await tx.execute<{ id: string; name: string; day: string | null }>(sql`
    select l.id, l.name, (
      select max(d.day)::text from (
        select c.closing_day as day from stock_counts c
        join storage_places p on p.id = c.place_id and p.is_active
        where c.location_id = l.id and c.status = 'posted' and c.closing_day <= ${until}
        group by c.closing_day
        having count(distinct c.place_id) =
          (select count(*) from storage_places a where a.location_id = l.id and a.is_active)) d) as day
    from locations l
    where l.business_id = ${businessId}
      and exists (select 1 from stock_counts f where f.location_id = l.id and f.kind = 'first' and f.status = 'posted')
    order by l.name`);
  return rows;
}

/**
 * Audit (docs/phase-8-plan.md §9): once every place of a venue is closed for a day, what is gone since the last full count is the
 * cost: what the value is of, as it was when each place was counted, less what was counted. Deliveries, waste and sales after a
 * place's count belong to the next one.
 */
export async function settleFullCount(
  tx: Tx,
  ledger: LedgerService,
  costing: Costing,
  venue: Venue,
  currency: string,
  closing: { id: string; day: string; byName: string },
): Promise<void> {
  if (costing.method !== 'audit') return;
  const places = await closedPlaces(tx, venue.id, closing.day);
  if (places.some((p) => !p.count)) return;
  // since each place was counted: how much more its quantity moved than what has a value
  const later = new Map<string, number>();
  for (const p of places) {
    const at = withinDay(venue, closing.day, p.count!.submittedAt!);
    const { rows } = await tx.execute<{ id: string; apart: string }>(sql`
      select stock_item_id as id, sum(qty_milli - coalesce(valued_milli, qty_milli)) as apart
      from stock_movements
      where place_id = ${p.id} and occurred_at > ${at.toISOString()}
        and not (source_type = 'stock_count' and source_id = ${p.count!.id})
      group by 1`);
    for (const r of rows) later.set(r.id, (later.get(r.id) ?? 0) + Number(r.apart));
  }
  const items = await tx
    .select({ id: stockItems.id, category: stockItems.category })
    .from(stockLevels)
    .innerJoin(stockItems, eq(stockItems.id, stockLevels.stockItemId))
    .where(eq(stockLevels.locationId, venue.id))
    .orderBy(asc(stockItems.id));
  const account = await ledger.accountsByCode(tx, venue.businessId);
  const shifts: StockShift[] = [];
  // what is put right belongs to the day, before anything that happened after it
  const occurredAt = withinDay(venue, closing.day, new Date());
  for (const item of items) {
    const key = {
      orgId: venue.orgId,
      businessId: venue.businessId,
      locationId: venue.id,
      stockItemId: item.id,
    };
    const level = await lockLevel(tx, key);
    const target = level.qtyMilli - (later.get(item.id) ?? 0);
    if (target === level.valuedMilli) continue;
    const step = revalue(level, target, await costing.costOf(level, key, Math.max(0, target)));
    await recordStep(tx, { ...key, placeId: places[0]!.id }, step, {
      kind: 'audit_cost',
      occurredAt,
      sourceType: 'stock_audit',
      sourceId: closing.id,
      note: `Used up to the full count of ${closing.day}`,
      byName: closing.byName,
    });
    const category = item.category as StockCategory;
    shifts.push({
      expenseAccountId: account(COST_OF_SALES_ACCOUNT[category]),
      inventoryAccountId: account(INVENTORY_ACCOUNT[category]),
      valueMinor: -step.movement.valueMinor,
    });
  }
  const draft = stockCostEntry({
    orgId: venue.orgId,
    businessId: venue.businessId,
    locationId: venue.id,
    entryDate: closing.day,
    currency: currency as CurrencyCode,
    sourceType: 'stock_audit',
    sourceId: closing.id,
    description: `Stock used up to the full count of ${closing.day} at ${venue.name}`,
    shifts,
  });
  if (draft) await ledger.postInTx(tx, draft);
}
