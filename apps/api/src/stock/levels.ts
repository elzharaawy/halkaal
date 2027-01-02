import { schema } from '@tably/db/pg';
import { INVENTORY_ACCOUNT, type StockCategory, type StockMovementKind } from '@tably/domain';
import type { StockLevel } from '@tably/stock';
import { and, eq, sql } from 'drizzle-orm';
import type { Tx } from '../db';

const { stockLevels, stockMovements, stockItems } = schema;

export interface LevelKey {
  orgId: string;
  businessId: string;
  locationId: string;
  stockItemId: string;
}

/** A movement also says where in the venue: a trigger adds its quantity to what that place holds. */
export interface PlaceKey extends LevelKey {
  placeId: string;
}

/**
 * What a venue holds: the quantity, the value, and the quantity that value is of. They differ only when the business books cost
 * another way than per sale (`stock/costing.ts`). Average cost = value / valued.
 */
export interface VenueLevel extends StockLevel {
  readonly valuedMilli: number;
}
export interface VenueStep {
  readonly level: VenueLevel;
  readonly movement: {
    readonly qtyMilli: number;
    readonly valuedMilli: number;
    readonly valueMinor: number;
  };
}
export const NO_STOCK: VenueLevel = { qtyMilli: 0, valuedMilli: 0, valueMinor: 0 };
export const venueLevel = (row: {
  qtyMilli: number;
  valueMinor: number;
  valuedMilli: number | null;
}): VenueLevel => ({
  qtyMilli: row.qtyMilli,
  valueMinor: row.valueMinor,
  valuedMilli: row.valuedMilli ?? row.qtyMilli,
});

/** The level of one item at one location, locked for the rest of the transaction (empty when none yet). */
export async function lockLevel(tx: Tx, key: LevelKey): Promise<VenueLevel> {
  await tx
    .insert(stockLevels)
    .values({ ...key, qtyMilli: 0, valueMinor: 0 })
    .onConflictDoNothing();
  const [row] = await tx
    .select()
    .from(stockLevels)
    .where(
      and(eq(stockLevels.locationId, key.locationId), eq(stockLevels.stockItemId, key.stockItemId)),
    )
    .for('update');
  return row ? venueLevel(row) : NO_STOCK;
}

/** Kept only when it is not the quantity itself. */
const apart = (x: { qtyMilli: number; valuedMilli: number }) =>
  x.valuedMilli === x.qtyMilli ? null : x.valuedMilli;

export interface MovementInfo {
  kind: StockMovementKind;
  occurredAt: Date;
  sourceType: string;
  sourceId: string;
  note?: string | null;
  byName?: string | null;
}

/**
 * Write the movement a stock rule produced and move the level to where the rule says it ends up, in the caller's
 * transaction. The unique source index makes a second call for the same source fail instead of counting twice.
 */
export async function recordStep(
  tx: Tx,
  key: PlaceKey,
  step: VenueStep,
  info: MovementInfo,
): Promise<void> {
  await tx.insert(stockMovements).values({
    ...key,
    kind: info.kind,
    qtyMilli: step.movement.qtyMilli,
    valueMinor: step.movement.valueMinor,
    valuedMilli: apart(step.movement),
    occurredAt: info.occurredAt,
    sourceType: info.sourceType,
    sourceId: info.sourceId,
    note: info.note ?? null,
    byName: info.byName ?? null,
  });
  await tx
    .update(stockLevels)
    .set({
      qtyMilli: step.level.qtyMilli,
      valueMinor: step.level.valueMinor,
      valuedMilli: apart(step.level),
      updatedAt: new Date(),
    })
    .where(
      and(eq(stockLevels.locationId, key.locationId), eq(stockLevels.stockItemId, key.stockItemId)),
    );
}

export interface StockDiscrepancy {
  what:
    | 'level_vs_movements'
    | 'places_vs_level'
    | 'value_vs_ledger'
    | 'sales_vs_ledger'
    | 'rollup_vs_fresh'
    | 'guest_credit_vs_ledger'
    | 'staff_credit_vs_ledger'
    | 'fixed_assets_vs_ledger'
    | 'supplier_debt_vs_ledger';
  detail: string;
}

/**
 * The invariants of docs/phase-4-plan.md §7, checked against the data of one business (levels and movements through
 * RLS: call it inside `withTenant`). An empty list means the stock and the books agree:
 *  - every level equals the sum of its movements, with the quantity its value is of;
 *  - what the storage places of a venue hold adds up to its level, and each place to its own movements;
 *  - for each inventory account (1200 food, 1210 beverage, 1220 packaging) the value of the levels of its items
 *    equals the account's journal balance.
 */
export async function reconcileStock(tx: Tx, businessId: string): Promise<StockDiscrepancy[]> {
  const out: StockDiscrepancy[] = [];

  const rows = await tx.execute<{
    location_id: string;
    stock_item_id: string;
    level_qty: string | null;
    level_value: string | null;
    mov_qty: string | null;
    mov_value: string | null;
    level_valued: string | null;
    mov_valued: string | null;
  }>(sql`
    select coalesce(l.location_id, m.location_id) as location_id,
           coalesce(l.stock_item_id, m.stock_item_id) as stock_item_id,
           l.qty_milli as level_qty, l.value_minor as level_value,
           m.qty as mov_qty, m.value as mov_value,
           coalesce(l.valued_milli, l.qty_milli) as level_valued, m.valued as mov_valued
    from stock_levels l
    full join (
      select location_id, stock_item_id, sum(qty_milli) as qty, sum(value_minor) as value,
        sum(coalesce(valued_milli, qty_milli)) as valued
      from stock_movements where business_id = ${businessId} group by 1, 2
    ) m on m.location_id = l.location_id and m.stock_item_id = l.stock_item_id
    where coalesce(l.business_id, ${businessId}) = ${businessId}
  `);
  for (const r of rows.rows) {
    const lq = Number(r.level_qty ?? 0);
    const lv = Number(r.level_value ?? 0);
    const mq = Number(r.mov_qty ?? 0);
    const mv = Number(r.mov_value ?? 0);
    const lw = Number(r.level_valued ?? 0);
    const mw = Number(r.mov_valued ?? 0);
    if (lq !== mq || lv !== mv || lw !== mw)
      out.push({
        what: 'level_vs_movements',
        detail: `item ${r.stock_item_id} at ${r.location_id}: level ${lq}/${lv}/${lw}, movements ${mq}/${mv}/${mw}`,
      });
  }

  const places = await tx.execute<Record<string, string | null>>(sql`
    select location_id, stock_item_id, max(level) as level, sum(held) as held, bool_and(held = moved) as own
    from (
      select m.location_id, m.stock_item_id, m.place_id, coalesce(max(p.qty_milli), 0) as held, sum(m.qty_milli) as moved,
        (select l.qty_milli from stock_levels l
          where l.location_id = m.location_id and l.stock_item_id = m.stock_item_id) as level
      from stock_movements m
      left join stock_place_levels p on p.place_id = m.place_id and p.stock_item_id = m.stock_item_id
      where m.business_id = ${businessId} group by 1, 2, 3
    ) x group by 1, 2
    having sum(held) <> coalesce(max(level), 0) or not bool_and(held = moved)`);
  for (const r of places.rows)
    out.push({
      what: 'places_vs_level',
      detail: `item ${r.stock_item_id} at ${r.location_id}: places ${r.held}, level ${r.level ?? 0}`,
    });

  const byCategory = await tx
    .select({
      category: stockItems.category,
      value: sql<string>`coalesce(sum(${stockLevels.valueMinor}), 0)`,
    })
    .from(stockLevels)
    .innerJoin(stockItems, eq(stockItems.id, stockLevels.stockItemId))
    .where(eq(stockLevels.businessId, businessId))
    .groupBy(stockItems.category);
  const stockValue = new Map(byCategory.map((r) => [r.category, Number(r.value)]));
  for (const category of Object.keys(INVENTORY_ACCOUNT) as StockCategory[]) {
    const code = INVENTORY_ACCOUNT[category];
    const bal = await tx.execute<{ balance: string }>(sql`
      select coalesce(sum(jl.debit_minor - jl.credit_minor), 0) as balance
      from journal_lines jl
      join journal_entries je on je.id = jl.entry_id
      join accounts a on a.id = jl.account_id
      where je.business_id = ${businessId} and a.code = ${code}
    `);
    const ledger = Number(bal.rows[0]?.balance ?? 0);
    const held = stockValue.get(category) ?? 0;
    if (ledger !== held)
      out.push({
        what: 'value_vs_ledger',
        detail: `${category}: stock ${held} cents, account ${code} ${ledger} cents`,
      });
  }
  return out;
}
