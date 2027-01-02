import { z } from 'zod';
import { formatQuantity, STOCK_BASE_UNITS, type StockBaseUnit } from './quantity';
import { RECIPE_TARGETS, type RecipeLineRow, type RecipeVersion } from './recipe-schemas';
import { uuidSchema } from './schemas';
import { stockTransferSchema } from './stock-schemas';

/** Two histories across a whole business: stock sent between its locations, and changes to its recipes. */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');
const page = {
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(50),
};
const pageOf = { total: z.number().int(), offset: z.number().int(), limit: z.number().int() };

export const TRANSFER_DIRECTIONS = ['out', 'in'] as const;
export const transferListQuerySchema = z.object({
  from: day,
  to: day,
  /** Sent from or received at this location. */
  locationId: uuidSchema.optional(),
  /** Only with a location: what it sent, or what it received. */
  direction: z.enum(TRANSFER_DIRECTIONS).optional(),
  /** Part of a stock item's name. */
  q: z.string().trim().max(60).optional(),
  ...page,
});

export const transferListSchema = z.object({
  businessId: uuidSchema,
  from: day,
  to: day,
  rows: z.array(
    stockTransferSchema.extend({
      baseUnit: z.enum(STOCK_BASE_UNITS),
      /** The sender's clock. */
      timezone: z.string(),
    }),
  ),
  ...pageOf,
  /** Of every transfer the filters leave. */
  valueMinor: z.number().int(),
});
export type TransferList = z.infer<typeof transferListSchema>;

export const recipeChangesQuerySchema = z.object({
  kind: z.enum(RECIPE_TARGETS).optional(),
  /** Part of the recipe's name. */
  q: z.string().trim().max(60).optional(),
  ...page,
});

const amountSchema = z.object({ qtyMilli: z.number().int(), wastePpm: z.number().int() });
export const recipeLineChangeSchema = z.object({
  stockItemId: uuidSchema,
  name: z.string(),
  baseUnit: z.enum(STOCK_BASE_UNITS),
  /** Null: it was not in the recipe before. */
  from: amountSchema.nullable(),
  /** Null: it was taken out. */
  to: amountSchema.nullable(),
});
export type RecipeLineChange = z.infer<typeof recipeLineChangeSchema>;

export const recipeChangeSchema = z.object({
  id: uuidSchema,
  kind: z.enum(RECIPE_TARGETS),
  targetId: uuidSchema,
  name: z.string(),
  /** The menu category, the modifier group, or "Prepared item". */
  context: z.string(),
  /** A prepared item's unit, which its yield is in. */
  baseUnit: z.enum(STOCK_BASE_UNITS).nullable(),
  archived: z.boolean(),
  savedAt: z.string(),
  /** Sales from this moment use it. */
  validFrom: z.string(),
  savedByName: z.string().nullable(),
  note: z.string().nullable(),
  /** The recipe's first version: everything in it is new. */
  first: z.boolean(),
  /** What one batch makes, when that changed. */
  yield: z.object({ from: z.number().int(), to: z.number().int() }).nullable(),
  lines: z.array(recipeLineChangeSchema),
});
export type RecipeChange = z.infer<typeof recipeChangeSchema>;

export const recipeChangesSchema = z.object({
  businessId: uuidSchema,
  timezone: z.string(),
  rows: z.array(recipeChangeSchema),
  ...pageOf,
});
export type RecipeChanges = z.infer<typeof recipeChangesSchema>;

/**
 * What changed between two versions of a recipe, ingredient by ingredient. An ingredient that is in a recipe twice is
 * compared in order.
 */
export function recipeDiff(
  before: Pick<RecipeVersion, 'yieldMilli' | 'lines'> | null,
  after: Pick<RecipeVersion, 'yieldMilli' | 'lines'>,
): {
  yield: { from: number; to: number } | null;
  lines: Omit<RecipeLineChange, 'name' | 'baseUnit'>[];
} {
  const amount = (l: RecipeLineRow | undefined) =>
    l ? { qtyMilli: l.qtyMilli, wastePpm: l.wastePpm } : null;
  const old = new Map<string, RecipeLineRow[]>();
  for (const l of before?.lines ?? [])
    old.set(l.stockItemId, [...(old.get(l.stockItemId) ?? []), l]);
  const lines: Omit<RecipeLineChange, 'name' | 'baseUnit'>[] = [];
  for (const l of after.lines) {
    const was = old.get(l.stockItemId)?.shift();
    if (was?.qtyMilli === l.qtyMilli && was.wastePpm === l.wastePpm) continue;
    lines.push({ stockItemId: l.stockItemId, from: amount(was), to: amount(l) });
  }
  for (const [stockItemId, left] of old)
    for (const l of left) lines.push({ stockItemId, from: amount(l), to: null });
  return {
    yield:
      before && before.yieldMilli !== after.yieldMilli
        ? { from: before.yieldMilli, to: after.yieldMilli }
        : null,
    lines,
  };
}

const amountText = (a: z.infer<typeof amountSchema>, unit: StockBaseUnit) =>
  `${formatQuantity(a.qtyMilli, unit)}${a.wastePpm ? ` + ${Math.round(a.wastePpm / 100) / 100}% waste` : ''}`;

/** "Mozzarella 125 g → 140 g", "Basil added, 4 g", "Oregano taken out". */
export function recipeLineText(l: RecipeLineChange): string {
  if (!l.to) return `${l.name} taken out`;
  if (!l.from) return `${l.name} added, ${amountText(l.to, l.baseUnit)}`;
  return `${l.name} ${amountText(l.from, l.baseUnit)} → ${amountText(l.to, l.baseUnit)}`;
}

/** "Makes 4 portions → 6 portions", or for a prepared item "Makes 2 kg → 3 kg". */
export function recipeYieldText(c: Pick<RecipeChange, 'yield' | 'baseUnit'>): string | null {
  if (!c.yield) return null;
  const { baseUnit } = c;
  const text = (milli: number) =>
    baseUnit
      ? formatQuantity(milli, baseUnit)
      : `${milli / 1000} ${milli === 1000 ? 'portion' : 'portions'}`;
  return `Makes ${text(c.yield.from)} → ${text(c.yield.to)}`;
}
