import { z } from 'zod';
import { MAX_QTY_MILLI, STOCK_BASE_UNITS } from './quantity';
import { uuidSchema } from './schemas';

/**
 * Recipes (docs/phase-4-plan.md §6, slice 4): what one portion of a menu item or modifier option uses, or what a batch
 * of a prepared item is made of. Per business, versioned by `validFrom`; a change is a new version.
 */

export const RECIPE_TARGETS = ['menu_item', 'modifier_option', 'stock_item'] as const;
export type RecipeTargetKind = (typeof RECIPE_TARGETS)[number];

/** A food cost above this share of the price is shown as a warning (the design's "Target 28% or less"). */
export const FOOD_COST_TARGET_PPM = 280_000;

export const recipeLineSchema = z.object({
  stockItemId: uuidSchema,
  /** Milli base units of the stock item, before waste. */
  qtyMilli: z.number().int(),
  /** Waste on top of the quantity, ppm (30 000 = 3%). */
  wastePpm: z.number().int(),
});
export type RecipeLineRow = z.infer<typeof recipeLineSchema>;

export const recipeVersionSchema = z.object({
  id: uuidSchema,
  validFrom: z.string(),
  /** Portions in milli (1 000 = one) for menu items and options; base units (milli) for a prepared item. */
  yieldMilli: z.number().int(),
  note: z.string().nullable(),
  createdByName: z.string().nullable(),
  createdAt: z.string(),
  lines: z.array(recipeLineSchema),
});
export type RecipeVersion = z.infer<typeof recipeVersionSchema>;

export const recipeCostSchema = z.object({
  /** Cents for one portion (a prepared item: for one batch, its yield) at the location's average costs. */
  costMinor: z.number().int(),
  complete: z.boolean(),
  lines: z.array(z.object({ stockItemId: uuidSchema, costMinor: z.number().int().nullable() })),
  /** Stock items with no cost at that location (nothing on hand and no supplier price). */
  missing: z.array(uuidSchema),
});
export type RecipeCostRow = z.infer<typeof recipeCostSchema>;

export const recipeModifierSchema = z.object({
  optionId: uuidSchema,
  name: z.string(),
  groupName: z.string(),
  priceDeltaMinor: z.number().int(),
  current: recipeVersionSchema.nullable(),
  cost: recipeCostSchema.nullable(),
});
export type RecipeModifier = z.infer<typeof recipeModifierSchema>;

export const recipeDetailSchema = z.object({
  target: z.object({
    kind: z.enum(RECIPE_TARGETS),
    id: uuidSchema,
    name: z.string(),
    /** Menu item: price before tax; modifier option: what it adds; prepared item: null. */
    priceMinor: z.number().int().nullable(),
    /** Prepared item: its base unit, which the yield is in. */
    baseUnit: z.enum(STOCK_BASE_UNITS).nullable(),
    /** Where it sits: the menu category, the modifier group, or "Prepared item". */
    context: z.string(),
  }),
  current: recipeVersionSchema.nullable(),
  /** Every version, newest first (the current one included; later ones may start in the future). */
  versions: z.array(recipeVersionSchema),
  cost: recipeCostSchema.nullable(),
  /** Menu items: the options of their modifier groups and the recipes they add. */
  modifiers: z.array(recipeModifierSchema),
  /**
   * What each stock item costs at the location (value of a quantity, so cost = qty × value / quantity): the average
   * cost, the last supplier price, or for a prepared item its recipe's batch cost. Lets the editor cost a change live.
   */
  unitCosts: z.array(
    z.object({ stockItemId: uuidSchema, qtyMilli: z.number().int(), valueMinor: z.number().int() }),
  ),
});
export type RecipeDetail = z.infer<typeof recipeDetailSchema>;

export const recipeInputSchema = z.object({
  target: z.object({ kind: z.enum(RECIPE_TARGETS), id: uuidSchema }),
  yieldMilli: z.number().int().min(1).max(MAX_QTY_MILLI),
  lines: z
    .array(
      z.object({
        stockItemId: uuidSchema,
        qtyMilli: z.number().int().min(1).max(MAX_QTY_MILLI),
        wastePpm: z.number().int().min(0).max(900_000).optional(),
      }),
    )
    .max(60),
  note: z.string().trim().max(500).nullish(),
  /** When the version starts (default now). Earlier sales keep the version they were made with. */
  validFrom: z.iso.datetime({ offset: true }).optional(),
});
export type RecipeInput = z.infer<typeof recipeInputSchema>;

export const recipeCostsSchema = z.object({
  locationId: uuidSchema,
  /** Current cost of one portion of each menu item and option that has a recipe. */
  items: z.array(
    z.object({ menuItemId: uuidSchema, costMinor: z.number().int(), complete: z.boolean() }),
  ),
  options: z.array(
    z.object({ optionId: uuidSchema, costMinor: z.number().int(), complete: z.boolean() }),
  ),
});
export type RecipeCosts = z.infer<typeof recipeCostsSchema>;

/** Food cost as a share of the price, ppm, or null when there is no price. */
export function foodCostPpm(costMinor: number, priceMinor: number): number | null {
  if (priceMinor <= 0) return null;
  return Math.round((costMinor * 1_000_000) / priceMinor);
}
