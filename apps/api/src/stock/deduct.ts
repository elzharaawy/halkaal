import { schema } from '@tably/db/pg';
import {
  compedQuantity,
  COST_OF_SALES_ACCOUNT,
  INVENTORY_ACCOUNT,
  type CurrencyCode,
  type Order,
  type StockCategory,
} from '@tably/domain';
import { splitCost, stockSaleEntry, type StockOutAmount } from '@tably/ledger';
import { explode, ONE_PORTION, type RecipePart } from '@tably/stock';
import { and, eq, inArray } from 'drizzle-orm';
import type { Tx } from '../db';
import {
  BALANCE_CHECKS_DEFERRED,
  BALANCE_CHECKS_NOW,
  type LedgerService,
} from '../ledger/ledger-service';
import type { OrderRef } from '../ledger/postings';
import { costingOf, use } from './costing';
import { lockLevel, recordStep } from './levels';
import { venuePlaces } from './places';
import { asRecipe, loadRecipeBook, type RecipeBook } from './recipes';

const { stockCounts, stockDeductionIssues, stockItems, stockMovements } = schema;

/** What the ingredients of items given free cost. */
export const COMPLIMENTARY_ACCOUNT = '5110';

type IssueRow = typeof stockDeductionIssues.$inferInsert;

/** When inventory went live at a location (its first count was posted), or null: before it, no deduction. */
export async function inventoryLiveSince(tx: Tx, locationId: string): Promise<Date | null> {
  const [row] = await tx
    .select({ postedAt: stockCounts.postedAt })
    .from(stockCounts)
    .where(
      and(
        eq(stockCounts.locationId, locationId),
        eq(stockCounts.kind, 'first'),
        eq(stockCounts.status, 'posted'),
      ),
    )
    .limit(1);
  return row?.postedAt ?? null;
}

/** How much of one stock item an order takes from one storage place. */
export interface OrderUse {
  stockItemId: string;
  placeId: string;
  qtyMilli: number;
}
export const useKey = (u: { stockItemId: string; placeId: string }) =>
  `${u.stockItemId} ${u.placeId}`;

/**
 * What an order uses, by stock item and place (exact, rounded once per item and place): every non-void line's menu item
 * recipe and its modifier options' recipes in force at `at`, expanded through prepared items. A line takes from its kitchen
 * station's place. Lines without a recipe are returned so the caller can record them. In stock item id order.
 */
export function orderUsage(
  book: RecipeBook,
  order: Order,
  at: Date,
  placeOf: (stationId: string | null) => string,
) {
  const { usage, noRecipe } = usageOf(book, order, at, placeOf);
  // How much of each item went into what was given free: its cost is not a cost of sales.
  const free = new Map<string, number>(); // by `useKey`
  if (order.lines.some((l) => compedQuantity(l) > 0)) {
    const gifts = {
      ...order,
      lines: order.lines.map((l) => ({ ...l, quantity: compedQuantity(l) })),
    };
    for (const u of usageOf(book, gifts, at, placeOf).usage) free.set(useKey(u), u.qtyMilli);
  }
  return { usage, noRecipe, free };
}

function usageOf(
  book: RecipeBook,
  order: Order,
  at: Date,
  placeOf: (stationId: string | null) => string,
) {
  const byPlace = new Map<string, RecipePart[]>();
  const noRecipe: Order['lines'] = [];
  for (const line of order.lines) {
    if (line.status === 'void' || line.quantity <= 0 || !line.menuItemId) continue;
    const quantityMilli = line.quantity * ONE_PORTION;
    const placeId = placeOf(line.stationId);
    const parts = byPlace.get(placeId) ?? [];
    byPlace.set(placeId, parts);
    const recipe = book.at('menu_item', line.menuItemId, at);
    if (recipe) parts.push({ recipe: asRecipe(recipe), quantityMilli });
    else noRecipe.push(line);
    for (const m of line.modifiers) {
      const extra = book.at('modifier_option', m.optionId, at);
      if (extra) parts.push({ recipe: asRecipe(extra), quantityMilli });
    }
  }
  const usage: OrderUse[] = [...byPlace]
    .flatMap(([placeId, parts]) =>
      explode(parts, book.subRecipesAt(at)).map((u) => ({
        stockItemId: u.stockItemId,
        placeId,
        qtyMilli: u.qtyMilli,
      })),
    )
    .sort((a, b) => (useKey(a) < useKey(b) ? -1 : 1));
  return { usage, noRecipe };
}

/** Inventory starts at a location with its first count (docs/phase-4-plan.md decision 10): before it, no deduction. */
async function inventoryLive(tx: Tx, locationId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: stockCounts.id })
    .from(stockCounts)
    .where(
      and(
        eq(stockCounts.locationId, locationId),
        eq(stockCounts.kind, 'first'),
        eq(stockCounts.status, 'posted'),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/** Has this order deducted (or tried to) already? A replayed sale must do nothing. */
async function alreadyDone(tx: Tx, orderId: string): Promise<boolean> {
  const [moved] = await tx
    .select({ id: stockMovements.id })
    .from(stockMovements)
    .where(and(eq(stockMovements.sourceType, 'sale'), eq(stockMovements.sourceId, orderId)))
    .limit(1);
  if (moved) return true;
  const [noted] = await tx
    .select({ id: stockDeductionIssues.id })
    .from(stockDeductionIssues)
    .where(eq(stockDeductionIssues.orderId, orderId))
    .limit(1);
  return Boolean(noted);
}

const messageOf = (error: unknown): string => {
  let e = error as { message?: string; cause?: unknown } | undefined;
  while (e?.cause && typeof e.cause === 'object') e = e.cause as typeof e;
  return (e?.message ?? String(error)).slice(0, 500);
};

/**
 * Take what a paid order used out of stock (docs/phase-4-plan.md §8), in the sale's transaction: every non-void line's
 * menu item recipe and its modifier options' recipes, **in force at `at`** (when the sale happened), expanded through
 * prepared items; one `sale` movement per stock item and one `stockSaleEntry` for the order, dated `entryDate`.
 *
 * It runs in a savepoint: if anything in it fails, the savepoint is rolled back, a `failed` issue is recorded and the
 * sale stands. A sale of a day before the inventory method last changed takes nothing: the count of that day has it
 * (`counted_already`). A stock problem never stops a sale or puts a Relay event in quarantine. Lines without a recipe and
 * archived ingredients are recorded as issues too. A replayed sale finds its movements (or issues) and does nothing.
 */
export async function deductForSale(
  tx: Tx,
  ledger: LedgerService,
  row: OrderRef,
  order: Order,
  at: Date,
  entryDate: string,
): Promise<void> {
  if (!(await inventoryLive(tx, row.locationId))) return;
  if (await alreadyDone(tx, row.id)) return;
  const base = {
    orgId: row.orgId,
    businessId: row.businessId,
    locationId: row.locationId,
    orderId: row.id,
    orderNumber: row.orderNumber,
    occurredAt: at,
  };
  try {
    await tx.transaction(async (sp) => {
      await deduct(sp, ledger, row, order, at, entryDate, base);
      // the balance trigger on the entry is deferred: check it here, inside the savepoint
      await sp.execute(BALANCE_CHECKS_NOW);
    });
  } catch (error) {
    await tx.insert(stockDeductionIssues).values({
      ...base,
      kind: 'failed',
      name: `Order #${row.orderNumber}`,
      message: messageOf(error),
    });
  } finally {
    await tx.execute(BALANCE_CHECKS_DEFERRED);
  }
}

async function deduct(
  tx: Tx,
  ledger: LedgerService,
  row: OrderRef,
  order: Order,
  at: Date,
  entryDate: string,
  base: Omit<IssueRow, 'kind' | 'name'>,
) {
  const costing = await costingOf(tx, row.businessId);
  if (costing.since && entryDate < costing.since) {
    await tx.insert(stockDeductionIssues).values({
      ...base,
      kind: 'counted_already',
      name: `Order #${row.orderNumber}`,
      message: `Sold on ${entryDate}, before the inventory method changed on ${costing.since}: the count of that day has it`,
    });
    return;
  }
  const book = await loadRecipeBook(tx, row.businessId);
  const { forStation } = await venuePlaces(tx, row.locationId);
  const { usage, noRecipe, free } = orderUsage(book, order, at, forStation);
  const issues: IssueRow[] = noRecipe.map((line) => ({
    ...base,
    kind: 'no_recipe',
    menuItemId: line.menuItemId,
    name: line.name,
    quantity: line.quantity,
    netMinor: line.netMinor,
  }));
  const items = usage.length
    ? await tx
        .select()
        .from(stockItems)
        .where(
          and(
            eq(stockItems.businessId, row.businessId),
            inArray(stockItems.id, [...new Set(usage.map((u) => u.stockItemId))]),
          ),
        )
    : [];
  const itemOf = new Map(items.map((i) => [i.id, i]));

  const amounts: StockOutAmount[] = [];
  const account = await ledger.accountsByCode(tx, row.businessId);
  for (const u of usage) {
    const item = itemOf.get(u.stockItemId);
    if (!item || !item.isActive) {
      issues.push({
        ...base,
        kind: 'item_archived',
        stockItemId: u.stockItemId,
        name: item?.name ?? 'Unknown stock item',
        message: `Recipe uses “${item?.name ?? 'an unknown item'}”, which was archived`,
      });
      continue;
    }
    const key = {
      orgId: row.orgId,
      businessId: row.businessId,
      locationId: row.locationId,
      stockItemId: item.id,
      placeId: u.placeId,
    };
    // in id order, so two sales never wait on each other's levels in opposite orders
    const step = use(costing, u.placeId, await lockLevel(tx, key), u.qtyMilli);
    await recordStep(tx, key, step, {
      kind: 'sale',
      occurredAt: at,
      sourceType: 'sale',
      sourceId: row.id,
      note: `Order #${row.orderNumber}`,
    });
    const category = item.category as StockCategory;
    const inventoryAccountId = account(INVENTORY_ACCOUNT[category]);
    // nothing when the method books the cost another way
    const cost = splitCost(-step.movement.valueMinor, u.qtyMilli, free.get(useKey(u)) ?? 0);
    amounts.push({
      expenseAccountId: account(COST_OF_SALES_ACCOUNT[category]),
      inventoryAccountId,
      valueMinor: cost.soldMinor,
    });
    if (cost.freeMinor > 0)
      amounts.push({
        expenseAccountId: account(COMPLIMENTARY_ACCOUNT),
        inventoryAccountId,
        valueMinor: cost.freeMinor,
      });
  }

  const entry = stockSaleEntry({
    orgId: row.orgId,
    businessId: row.businessId,
    locationId: row.locationId,
    entryDate,
    currency: row.currency as CurrencyCode,
    sourceType: 'stock_sale',
    sourceId: row.id,
    label: `#${row.orderNumber} ${row.tradingDay}`,
    amounts,
  });
  if (entry) await ledger.postInTx(tx, entry);
  if (issues.length) await tx.insert(stockDeductionIssues).values(issues);
}
