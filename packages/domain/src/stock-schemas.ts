import { z } from 'zod';
import {
  MAX_QTY_MILLI,
  STOCK_BASE_UNITS,
  STOCK_CATEGORIES,
  STOCK_COUNT_KINDS,
  STOCK_COUNT_STATUSES,
  STOCK_MOVEMENT_KINDS,
} from './quantity';
import { uuidSchema } from './schemas';

/**
 * Stock catalogue and suppliers (docs/phase-4-plan.md §3, §6). Quantities are integer milli base units
 * (1 500 g = 1_500_000); prices are integer cents before anything else; purchase tax is part of the cost.
 */

const nameSchema = z.string().trim().min(1).max(120);
const noteSchema = z.string().trim().max(1000);
const optionalText = (max: number) => z.string().trim().max(max).nullish();
const qtyMilliSchema = z.number().int().min(0).max(MAX_QTY_MILLI);
const MAX_UNIT_PRICE_MINOR = 100_000_00; // $100,000.00 per purchase unit: a sanity cap

export const stockBaseUnitSchema = z.enum(STOCK_BASE_UNITS);
export const stockCategorySchema = z.enum(STOCK_CATEGORIES);

// ─── Stock items and their purchase units ────────────────────────────────────

export const stockItemUnitSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  /** Base units in one of these, in milli: a case of 12 × 750 ml is 9 000 ml = 9_000_000. */
  factorMilli: z.number().int(),
  isDefault: z.boolean(),
});
export type StockItemUnit = z.infer<typeof stockItemUnitSchema>;

export const stockItemUnitInputSchema = z.object({
  name: nameSchema,
  factorMilli: z.number().int().min(1).max(MAX_QTY_MILLI),
  isDefault: z.boolean().optional(),
});
export const stockItemUnitUpdateSchema = stockItemUnitInputSchema.partial();

export const stockItemSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  sku: z.string().nullable(),
  category: stockCategorySchema,
  baseUnit: stockBaseUnitSchema,
  /** Reorder level in milli base units; null = none. */
  parMilli: z.number().int().nullable(),
  /** Storage area (free text, like "Walk-in fridge"); null = not set. */
  area: z.string().nullable(),
  isActive: z.boolean(),
  /** A sub-recipe's output (a sauce, a dough): made in house, never bought. */
  isPrepared: z.boolean(),
  units: z.array(stockItemUnitSchema),
  supplierIds: z.array(uuidSchema),
});
export type StockItem = z.infer<typeof stockItemSchema>;

export const stockItemInputSchema = z.object({
  name: nameSchema,
  sku: optionalText(40),
  category: stockCategorySchema,
  baseUnit: stockBaseUnitSchema,
  parMilli: qtyMilliSchema.nullish(),
  area: optionalText(40),
  isActive: z.boolean().optional(),
  isPrepared: z.boolean().optional(),
  /** Purchase units to create with the item. */
  units: z.array(stockItemUnitInputSchema).max(10).optional(),
});
export const stockItemUpdateSchema = stockItemInputSchema.omit({ units: true }).partial();

export const stockCatalogueSchema = z.object({
  businessId: uuidSchema,
  items: z.array(stockItemSchema),
});
export type StockCatalogue = z.infer<typeof stockCatalogueSchema>;

// ─── Suppliers ───────────────────────────────────────────────────────────────

export const supplierItemSchema = z.object({
  id: uuidSchema,
  stockItemId: uuidSchema,
  unitId: uuidSchema,
  supplierSku: z.string().nullable(),
  /** Price per purchase unit, cents; the last one paid (updated when goods are received). */
  priceMinor: z.number().int().nullable(),
});
export type SupplierItem = z.infer<typeof supplierItemSchema>;

export const supplierItemInputSchema = z.object({
  stockItemId: uuidSchema,
  unitId: uuidSchema,
  supplierSku: optionalText(40),
  priceMinor: z.number().int().min(0).max(MAX_UNIT_PRICE_MINOR).nullish(),
});
export const supplierItemUpdateSchema = supplierItemInputSchema
  .omit({ stockItemId: true })
  .partial();

export const supplierSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  contactName: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  paymentTermsDays: z.number().int(),
  notes: z.string().nullable(),
  /** Sells things that are not stock (cleaning supplies): bills only, nothing to count. */
  expenseOnly: z.boolean(),
  isActive: z.boolean(),
  items: z.array(supplierItemSchema),
});
export type Supplier = z.infer<typeof supplierSchema>;

export const supplierInputSchema = z.object({
  name: nameSchema,
  contactName: optionalText(120),
  email: optionalText(200),
  phone: optionalText(60),
  paymentTermsDays: z.number().int().min(0).max(365).optional(),
  notes: noteSchema.nullish(),
  expenseOnly: z.boolean().optional(),
  isActive: z.boolean().optional(),
});
export const supplierUpdateSchema = supplierInputSchema.partial();

export const suppliersSchema = z.object({
  businessId: uuidSchema,
  suppliers: z.array(supplierSchema),
});
export type Suppliers = z.infer<typeof suppliersSchema>;

// ─── Stock levels, movements and counts (slice 2) ────────────────────────────

export const stockLevelSchema = z.object({
  stockItemId: uuidSchema,
  /** Milli base units; below zero when more went out than came in (a sale is never refused for stock). */
  qtyMilli: z.number().int(),
  valueMinor: z.number().int(),
});
export type StockLevelRow = z.infer<typeof stockLevelSchema>;
export const stockLevelsSchema = z.object({
  locationId: uuidSchema,
  levels: z.array(stockLevelSchema),
});
export type StockLevels = z.infer<typeof stockLevelsSchema>;

export const stockMovementSchema = z.object({
  id: uuidSchema,
  kind: z.enum(STOCK_MOVEMENT_KINDS),
  qtyMilli: z.number().int(),
  valueMinor: z.number().int(),
  occurredAt: z.string(),
  sourceType: z.string(),
  sourceId: z.string(),
  note: z.string().nullable(),
  byName: z.string().nullable(),
});
export type StockMovementRow = z.infer<typeof stockMovementSchema>;
export const stockMovementsSchema = z.object({
  stockItemId: uuidSchema,
  locationId: uuidSchema,
  movements: z.array(stockMovementSchema),
});
export type StockMovements = z.infer<typeof stockMovementsSchema>;

export const stockCountLineSchema = z.object({
  stockItemId: uuidSchema,
  countedMilli: z.number().int(),
  /** First count: what the counted quantity cost in total (cents); null until entered. */
  valueMinor: z.number().int().nullable(),
  countedByName: z.string().nullable(),
  countedAt: z.string(),
});
export type StockCountLine = z.infer<typeof stockCountLineSchema>;

export const stockCountSummarySchema = z.object({
  id: uuidSchema,
  locationId: uuidSchema,
  kind: z.enum(STOCK_COUNT_KINDS),
  status: z.enum(STOCK_COUNT_STATUSES),
  startedByName: z.string().nullable(),
  startedAt: z.string(),
  postedByName: z.string().nullable(),
  postedAt: z.string().nullable(),
  entryDate: z.string().nullable(),
  lineCount: z.number().int(),
  totalValueMinor: z.number().int(),
});
export type StockCountSummary = z.infer<typeof stockCountSummarySchema>;
export const stockCountSchema = stockCountSummarySchema.extend({
  lines: z.array(stockCountLineSchema),
});
export type StockCount = z.infer<typeof stockCountSchema>;
export const stockCountsSchema = z.object({ counts: z.array(stockCountSummarySchema) });

export const startStockCountSchema = z.object({ kind: z.literal('first') });
export const stockCountLinesInputSchema = z.object({
  lines: z
    .array(
      z.object({
        stockItemId: uuidSchema,
        countedMilli: qtyMilliSchema,
        /** First count: total cost of what was counted, in cents. */
        valueMinor: z
          .number()
          .int()
          .min(0)
          .max(MAX_UNIT_PRICE_MINOR * 1000)
          .nullish(),
      }),
    )
    .min(1)
    .max(500),
});

// ─── Needs attention (slice 5): sales that could not deduct, negative stock ──

export const STOCK_ISSUE_KINDS = ['no_recipe', 'item_archived', 'failed'] as const;
export type StockIssueKind = (typeof STOCK_ISSUE_KINDS)[number];

export const stockAttentionSchema = z.object({
  locationId: uuidSchema,
  /** The window the sales lists cover (YYYY-MM-DD, inclusive), by when the sale happened. */
  since: z.string(),
  /** Menu items sold without a recipe in the window: their ingredients were not taken out of stock. */
  noRecipe: z.array(
    z.object({
      menuItemId: uuidSchema,
      name: z.string(),
      quantity: z.number().int(),
      netMinor: z.number().int(),
      /** A recipe exists now (later sales deduct; the ones listed did not). */
      hasRecipeNow: z.boolean(),
    }),
  ),
  /** Sales whose stock could not be taken out (the sale itself posted). */
  failed: z.array(
    z.object({
      id: uuidSchema,
      orderId: uuidSchema,
      orderNumber: z.number().int(),
      occurredAt: z.string(),
      kind: z.enum(STOCK_ISSUE_KINDS),
      name: z.string(),
      stockItemId: uuidSchema.nullable(),
      message: z.string().nullable(),
    }),
  ),
  /** Stock items below zero at the location: a delivery or a count is missing. */
  negative: z.array(
    z.object({
      stockItemId: uuidSchema,
      qtyMilli: z.number().int(),
      supplierName: z.string().nullable(),
    }),
  ),
});
export type StockAttention = z.infer<typeof stockAttentionSchema>;

// ─── Waste and transfers (slice 6) ───────────────────────────────────────────

export const WASTE_REASONS = ['spoiled', 'dropped', 'overproduced', 'staff_meal', 'other'] as const;
export type WasteReason = (typeof WASTE_REASONS)[number];
export const WASTE_REASON_LABEL: Record<WasteReason, string> = {
  spoiled: 'Spoiled',
  dropped: 'Dropped',
  overproduced: 'Overproduced',
  staff_meal: 'Staff meal',
  other: 'Other',
};

/** Log waste: how much of one stock item (milli base units) went in the bin, and why. It costs the average cost. */
export const logWasteInputSchema = z.object({
  stockItemId: uuidSchema,
  qtyMilli: z.number().int().positive(),
  reason: z.enum(WASTE_REASONS),
  note: z.string().trim().max(200).nullish(),
});
export type LogWasteInput = z.infer<typeof logWasteInputSchema>;

export const stockWasteSchema = z.object({
  id: uuidSchema,
  locationId: uuidSchema,
  stockItemId: uuidSchema,
  stockItemName: z.string(),
  baseUnit: z.enum(STOCK_BASE_UNITS),
  qtyMilli: z.number().int(),
  /** What it cost, at the average cost when it was logged (0 when there was no stock to take it from). */
  valueMinor: z.number().int(),
  reason: z.enum(WASTE_REASONS),
  note: z.string().nullable(),
  loggedByName: z.string(),
  occurredAt: z.string(),
});
export type StockWaste = z.infer<typeof stockWasteSchema>;

export const stockWasteListSchema = z.object({
  waste: z.array(stockWasteSchema),
  /** Sum of the cost of the listed waste. */
  totalMinor: z.number().int(),
});
export type StockWasteList = z.infer<typeof stockWasteListSchema>;

/** Move stock to another location of the same business: it leaves at the average cost and arrives with that value. */
export const transferStockInputSchema = z.object({
  stockItemId: uuidSchema,
  toLocationId: uuidSchema,
  qtyMilli: z.number().int().positive(),
  note: z.string().trim().max(200).nullish(),
});
export type TransferStockInput = z.infer<typeof transferStockInputSchema>;

export const stockTransferSchema = z.object({
  id: uuidSchema,
  stockItemId: uuidSchema,
  stockItemName: z.string(),
  fromLocationId: uuidSchema,
  fromLocationName: z.string(),
  toLocationId: uuidSchema,
  toLocationName: z.string(),
  qtyMilli: z.number().int(),
  valueMinor: z.number().int(),
  note: z.string().nullable(),
  byName: z.string(),
  occurredAt: z.string(),
});
export type StockTransfer = z.infer<typeof stockTransferSchema>;
