import { schema } from '@tably/db/pg';
import type { RecipeTargetKind, RecipeVersion } from '@tably/domain';
import {
  ONE_PORTION,
  recipeCost,
  StockError,
  type Recipe,
  type StockLevel,
  type SubRecipeLookup,
} from '@tably/stock';
import { and, asc, desc, eq, isNotNull } from 'drizzle-orm';
import type { Tx } from '../db';

const { recipes, recipeLines, stockLevels, stockItemUnits, supplierItems } = schema;

/** A stored version as the rules see it, with what it is for. */
export interface BookVersion extends RecipeVersion {
  kind: RecipeTargetKind;
  targetId: string;
  validFromAt: Date;
}

/**
 * Every recipe version of a business, in memory: a business has at most a few thousand lines, and a sale or a cost
 * needs several recipes at once (an item, its options, the prepared items inside them).
 */
export class RecipeBook {
  private readonly byTarget = new Map<string, BookVersion[]>();

  constructor(versions: readonly BookVersion[]) {
    for (const v of versions) {
      const key = `${v.kind}:${v.targetId}`;
      const list = this.byTarget.get(key) ?? [];
      list.push(v);
      this.byTarget.set(key, list);
    }
    // newest first
    for (const list of this.byTarget.values())
      list.sort((a, b) => b.validFromAt.getTime() - a.validFromAt.getTime() || cmp(b.id, a.id));
  }

  /** Every version of one target, newest first. */
  versions(kind: RecipeTargetKind, id: string): BookVersion[] {
    return this.byTarget.get(`${kind}:${id}`) ?? [];
  }

  /** The version in force at `at` (the latest that started at or before it), or null. */
  at(kind: RecipeTargetKind, id: string, at: Date): BookVersion | null {
    return this.versions(kind, id).find((v) => v.validFromAt.getTime() <= at.getTime()) ?? null;
  }

  /** The newest version, even one that starts later: what a change has to fit with. */
  latest(kind: RecipeTargetKind, id: string): BookVersion | null {
    return this.versions(kind, id)[0] ?? null;
  }

  /** Prepared items' recipes in force at `at`, for `explode`. */
  subRecipesAt(at: Date): SubRecipeLookup {
    return (stockItemId) => this.at('stock_item', stockItemId, at);
  }
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const kindOf = (r: typeof recipes.$inferSelect): [RecipeTargetKind, string] =>
  r.menuItemId
    ? ['menu_item', r.menuItemId]
    : r.modifierOptionId
      ? ['modifier_option', r.modifierOptionId]
      : ['stock_item', r.stockItemId ?? ''];

export async function loadRecipeBook(tx: Tx, businessId: string): Promise<RecipeBook> {
  const rows = await tx.select().from(recipes).where(eq(recipes.businessId, businessId));
  const lines = await tx
    .select({
      recipeId: recipeLines.recipeId,
      stockItemId: recipeLines.stockItemId,
      qtyMilli: recipeLines.qtyMilli,
      wastePpm: recipeLines.wastePpm,
    })
    .from(recipeLines)
    .innerJoin(recipes, eq(recipes.id, recipeLines.recipeId))
    .where(eq(recipes.businessId, businessId))
    .orderBy(asc(recipeLines.recipeId), asc(recipeLines.position));
  const linesOf = new Map<string, RecipeVersion['lines']>();
  for (const l of lines) {
    const list = linesOf.get(l.recipeId) ?? [];
    list.push({ stockItemId: l.stockItemId, qtyMilli: l.qtyMilli, wastePpm: l.wastePpm });
    linesOf.set(l.recipeId, list);
  }
  return new RecipeBook(
    rows.map((r) => {
      const [kind, targetId] = kindOf(r);
      return {
        id: r.id,
        kind,
        targetId,
        validFromAt: r.validFrom,
        validFrom: r.validFrom.toISOString(),
        yieldMilli: r.yieldMilli,
        note: r.note,
        createdByName: r.createdByName,
        createdAt: r.createdAt.toISOString(),
        lines: linesOf.get(r.id) ?? [],
      };
    }),
  );
}

/** A stored version as a recipe for the rules. */
export const asRecipe = (v: RecipeVersion): Recipe => ({
  yieldMilli: v.yieldMilli,
  lines: v.lines,
});

/** A version for the API (without the in-memory fields). */
export const versionDto = (v: BookVersion): RecipeVersion => ({
  id: v.id,
  validFrom: v.validFrom,
  yieldMilli: v.yieldMilli,
  note: v.note,
  createdByName: v.createdByName,
  createdAt: v.createdAt,
  lines: v.lines,
});

/**
 * What stock costs at a location, for recipe costing: the average cost of what is on hand; for an item with nothing on
 * hand, the last price paid to a supplier (per purchase unit, so a level of one unit at that price). Items with
 * neither have no cost and are reported as missing.
 */
export async function loadCosts(
  tx: Tx,
  businessId: string,
  locationId: string,
): Promise<(stockItemId: string) => StockLevel | null> {
  const levels = await tx
    .select({
      stockItemId: stockLevels.stockItemId,
      qtyMilli: stockLevels.qtyMilli,
      valueMinor: stockLevels.valueMinor,
      valuedMilli: stockLevels.valuedMilli,
    })
    .from(stockLevels)
    .where(and(eq(stockLevels.locationId, locationId), eq(stockLevels.businessId, businessId)));
  const prices = await tx
    .select({
      stockItemId: supplierItems.stockItemId,
      priceMinor: supplierItems.lastPriceMinor,
      factorMilli: stockItemUnits.factorMilli,
    })
    .from(supplierItems)
    .innerJoin(stockItemUnits, eq(stockItemUnits.id, supplierItems.unitId))
    .where(and(eq(supplierItems.businessId, businessId), isNotNull(supplierItems.lastPriceMinor)))
    .orderBy(desc(supplierItems.updatedAt), asc(supplierItems.id));
  const out = new Map<string, StockLevel>();
  for (const p of prices)
    if (!out.has(p.stockItemId) && p.priceMinor !== null)
      out.set(p.stockItemId, { qtyMilli: p.factorMilli, valueMinor: p.priceMinor });
  for (const l of levels) {
    // the average cost is of the stock that has a value
    const valued = l.valuedMilli ?? l.qtyMilli;
    if (valued > 0) out.set(l.stockItemId, { qtyMilli: valued, valueMinor: l.valueMinor });
  }
  return (id) => out.get(id) ?? null;
}

/**
 * The cost of one portion of each menu item's recipe in force at `at`, at the location's costs (phase 5 slice 2,
 * sales by item). Modifier recipes are not included. Null for an item without a recipe, or whose recipe cannot be
 * costed in full (an ingredient without a cost) or is broken: the report never guesses.
 */
export async function menuItemCosts(
  tx: Tx,
  businessId: string,
  locationId: string,
  menuItemIds: readonly string[],
  at = new Date(),
): Promise<Map<string, number | null>> {
  const book = await loadRecipeBook(tx, businessId);
  const costs = await loadCosts(tx, businessId, locationId);
  const subRecipes = book.subRecipesAt(at);
  const out = new Map<string, number | null>();
  for (const id of menuItemIds) {
    const version = book.at('menu_item', id, at);
    if (!version) {
      out.set(id, null);
      continue;
    }
    try {
      const c = recipeCost(asRecipe(version), ONE_PORTION, costs, subRecipes);
      out.set(id, c.complete ? c.costMinor : null);
    } catch (err) {
      if (!(err instanceof StockError)) throw err;
      out.set(id, null);
    }
  }
  return out;
}
