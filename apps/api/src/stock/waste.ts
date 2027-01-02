import { schema } from '@tably/db/pg';
import {
  COST_OF_SALES_ACCOUNT,
  formatQuantity,
  INVENTORY_ACCOUNT,
  tradingDay,
  WASTE_REASON_LABEL,
  type CurrencyCode,
  type Order,
  type StockBaseUnit,
  type StockCategory,
  type WasteReason,
} from '@tably/domain';
import { wasteEntry } from '@tably/ledger';
import { and, eq, inArray } from 'drizzle-orm';
import type { Tx } from '../db';
import {
  BALANCE_CHECKS_DEFERRED,
  BALANCE_CHECKS_NOW,
  type LedgerService,
} from '../ledger/ledger-service';
import { costingOf, wasteFrom } from './costing';
import { inventoryLiveSince, orderUsage } from './deduct';
import { lockLevel, recordStep } from './levels';
import { venuePlaces } from './places';
import { loadRecipeBook } from './recipes';

const { stockItems, stockWaste, locations, businesses, stockDeductionIssues } = schema;

export interface WastedOrder {
  /** Stock items taken out. */
  items: number;
  valueMinor: number;
}

/**
 * Food made for an order that nobody will pay for (an online order not collected), logged as waste by the waste rules
 * (docs/phase-4-plan.md slice 6): what the order's sent lines use by today's recipes in force at `at`, one `stock_waste`
 * row per stock item at the average cost, a `waste` movement (source `stock_waste`) and `wasteEntry` (Dr 5100, Cr
 * inventory) dated the trading day. Before the location's first count there is no stock to take from: nothing is
 * logged. Lines without a recipe and archived ingredients take nothing (as on a sale).
 */
export async function wasteOrder(
  tx: Tx,
  ledger: LedgerService,
  order: Order,
  opts: { reason: WasteReason; note: string; byName: string; at: Date },
): Promise<WastedOrder> {
  const none = { items: 0, valueMinor: 0 };
  if (!(await inventoryLiveSince(tx, order.locationId))) return none;
  const [place] = await tx
    .select({ location: locations, currency: businesses.currency })
    .from(locations)
    .innerJoin(businesses, eq(businesses.id, locations.businessId))
    .where(eq(locations.id, order.locationId));
  const loc = place!.location;
  const costing = await costingOf(tx, loc.businessId);
  const entryDate = tradingDay(opts.at, loc.timezone, loc.dayRolloverHour);
  // made before the inventory method changed: the count of that day has it
  if (costing.since && entryDate < costing.since) return none;
  const book = await loadRecipeBook(tx, loc.businessId);
  const made = { ...order, lines: order.lines.filter((l) => l.status === 'sent') };
  const { forStation } = await venuePlaces(tx, loc.id);
  const { usage } = orderUsage(book, made, opts.at, forStation);
  if (usage.length === 0) return none;
  const items = await tx
    .select()
    .from(stockItems)
    .where(
      and(
        eq(stockItems.businessId, loc.businessId),
        inArray(
          stockItems.id,
          usage.map((u) => u.stockItemId),
        ),
      ),
    );
  const itemOf = new Map(items.map((i) => [i.id, i]));
  const account = await ledger.accountsByCode(tx, loc.businessId);
  const label = WASTE_REASON_LABEL[opts.reason];
  const out = { ...none };
  // usage is in stock item id order, so two of these never wait on each other's levels in opposite orders
  for (const u of usage) {
    const item = itemOf.get(u.stockItemId);
    if (!item || !item.isActive || u.qtyMilli <= 0) continue;
    const key = {
      orgId: loc.orgId,
      businessId: loc.businessId,
      locationId: loc.id,
      stockItemId: item.id,
    };
    const { step, valueMinor } = await wasteFrom(
      costing,
      { ...key, placeId: u.placeId },
      await lockLevel(tx, key),
      u.qtyMilli,
    );
    const [row] = await tx
      .insert(stockWaste)
      .values({
        ...key,
        reason: opts.reason,
        qtyMilli: u.qtyMilli,
        valueMinor,
        note: opts.note.slice(0, 200),
        loggedByName: opts.byName,
        occurredAt: opts.at,
      })
      .returning({ id: stockWaste.id });
    await recordStep(tx, { ...key, placeId: u.placeId }, step, {
      kind: 'waste',
      occurredAt: opts.at,
      sourceType: 'stock_waste',
      sourceId: row!.id,
      note: `${label}: ${opts.note}`.slice(0, 500),
      byName: opts.byName,
    });
    const draft = wasteEntry({
      orgId: loc.orgId,
      businessId: loc.businessId,
      locationId: loc.id,
      entryDate,
      currency: place!.currency as CurrencyCode,
      wasteId: row!.id,
      label: `${formatQuantity(u.qtyMilli, item.baseUnit as StockBaseUnit)} ${item.name} (${label.toLowerCase()})`,
      amounts: [
        {
          expenseAccountId: account('5100'),
          // out of a kitchen that Simple booked as cost already: from cost of sales
          inventoryAccountId: account(
            (costing.valued(u.placeId) ? INVENTORY_ACCOUNT : COST_OF_SALES_ACCOUNT)[
              item.category as StockCategory
            ],
          ),
          valueMinor,
        },
      ],
    });
    if (draft) await ledger.postInTx(tx, draft);
    out.items += 1;
    out.valueMinor += valueMinor;
  }
  return out;
}

/**
 * `wasteOrder` for a change that must stand whatever happens to stock (a Relay's event, which is never quarantined for
 * stock): in a savepoint; a failure rolls the waste back and is recorded as a `failed` stock issue for the order, which
 * HQ shows on the attention list.
 */
export async function wasteOrderSafely(
  tx: Tx,
  ledger: LedgerService,
  order: Order,
  opts: { reason: WasteReason; note: string; byName: string; at: Date },
  scope: { orgId: string; businessId: string },
): Promise<WastedOrder | null> {
  try {
    return await tx.transaction(async (sp) => {
      const done = await wasteOrder(sp, ledger, order, opts);
      await sp.execute(BALANCE_CHECKS_NOW);
      return done;
    });
  } catch (error) {
    await tx.insert(stockDeductionIssues).values({
      orgId: scope.orgId,
      businessId: scope.businessId,
      locationId: order.locationId,
      orderId: order.id,
      orderNumber: order.orderNumber,
      occurredAt: opts.at,
      kind: 'failed',
      name: `Order #${order.orderNumber} (not collected)`,
      message: String((error as Error)?.message ?? error).slice(0, 500),
    });
    return null;
  } finally {
    await tx.execute(BALANCE_CHECKS_DEFERRED);
  }
}
