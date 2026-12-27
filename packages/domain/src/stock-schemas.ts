import { z } from 'zod';
import {
  MAX_QTY_MILLI,
  STOCK_BASE_UNITS,
  STOCK_CATEGORIES,
  STOCK_COUNT_KINDS,
  STOCK_COUNT_STATUSES,
  STOCK_MOVEMENT_KINDS,
} from './quantity';
import { approvalSchema } from './payments';
import { salesMissingSchema } from './stock-closings';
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
  /** Reorder level in milli base units; null = none, so no low stock alert. */
  parMilli: z.number().int().nullable(),
  /** More than this on hand is "Over maximum" (`isOverMaximum`); null = no maximum. */
  maxMilli: z.number().int().nullable(),
  /** The business's own category (`stock_categories`, like "Dry goods"); `category` is the type that decides the accounts. */
  categoryId: uuidSchema.nullable(),
  /** Its name. */
  ownCategory: z.string().nullable(),
  /** Storage area (free text, like "Walk-in fridge"); null = not set. */
  area: z.string().nullable(),
  isActive: z.boolean(),
  /** A sub-recipe's output (a sauce, a dough): made in house, never bought. */
  isPrepared: z.boolean(),
  units: z.array(stockItemUnitSchema),
  supplierIds: z.array(uuidSchema),
});
export type StockItem = z.infer<typeof stockItemSchema>;

/** Stock on hand when an item is added: it goes on the books against 3900 Opening Balance Equity. */
export const openingStockInputSchema = z.object({
  locationId: uuidSchema,
  qtyMilli: qtyMilliSchema.min(1),
  /** What all of it cost, in cents (quantity × cost per unit, `valueAtUnitCost`). */
  valueMinor: z.number().int().min(0).max(1_000_000_000_00),
});
export type OpeningStockInput = z.infer<typeof openingStockInputSchema>;

export const stockItemInputSchema = z.object({
  /** Made by the form: the same item sent twice is added, and its opening stock posted, once. */
  id: uuidSchema.optional(),
  name: nameSchema,
  sku: optionalText(40),
  category: stockCategorySchema,
  baseUnit: stockBaseUnitSchema,
  parMilli: qtyMilliSchema.nullish(),
  maxMilli: qtyMilliSchema.min(1).nullish(),
  /** One of the business's own categories; null = none. */
  categoryId: uuidSchema.nullish(),
  /** Or a name: the category called that, made with the item when there is none (needs `inventory:categories`). */
  ownCategory: optionalText(40),
  area: optionalText(40),
  isActive: z.boolean().optional(),
  isPrepared: z.boolean().optional(),
  /** Purchase units to create with the item. */
  units: z.array(stockItemUnitInputSchema).max(10).optional(),
  /** Needs `inventory:count` too, like posting a first count. */
  opening: openingStockInputSchema.optional(),
});
export const stockItemUpdateSchema = stockItemInputSchema
  .omit({ id: true, units: true, opening: true })
  .partial();

/** Whether a location holds more of an item than its maximum. */
export const isOverMaximum = (qtyMilli: number, maxMilli: number | null): boolean =>
  maxMilli !== null && qtyMilli > maxMilli;

export const stockCatalogueSchema = z.object({
  businessId: uuidSchema,
  items: z.array(stockItemSchema),
  /** The business's own categories by name, archived ones too. */
  categories: z.array(z.object({ id: uuidSchema, name: z.string(), isActive: z.boolean() })),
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
  /** The quantity the value is of: the same with the Recipe method. The average cost is value over this. */
  valuedMilli: z.number().int(),
  /** The same quantity by storage place: they add up to `qtyMilli`. */
  places: z.array(z.object({ placeId: uuidSchema, qtyMilli: z.number().int() })),
});
export type StockLevelRow = z.infer<typeof stockLevelSchema>;
export const stockLevelsSchema = z.object({
  locationId: uuidSchema,
  /** The location's first count is posted: an item without a level here has none left, not an unknown amount. */
  counted: z.boolean(),
  levels: z.array(stockLevelSchema),
});
export type StockLevels = z.infer<typeof stockLevelsSchema>;

export const stockMovementSchema = z.object({
  id: uuidSchema,
  placeId: uuidSchema,
  placeName: z.string(),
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
  /** Regular count: what the system expected when the count was submitted (hidden, null, until then). */
  expectedMilli: z.number().int().nullable(),
  /** Counted minus expected, and what it is worth (a loss is negative); null until submitted. */
  differenceMilli: z.number().int().nullable(),
  differenceValueMinor: z.number().int().nullable(),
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
  /** A regular count: the place counted; null for the whole venue (a first count, or a count from before places). */
  placeId: uuidSchema.nullable(),
  placeName: z.string().nullable(),
  /** A regular count of one storage area or one category (null: everything). */
  scopeArea: z.string().nullable(),
  scopeCategory: z.enum(STOCK_CATEGORIES).nullable(),
  submittedByName: z.string().nullable(),
  submittedAt: z.string().nullable(),
  approvedByName: z.string().nullable(),
  /** A daily closing: the trading day it belongs to (docs/phase-8-plan.md §8). */
  closingDay: z.string().nullable(),
  /** A closing posted although sales of the day may not have arrived. */
  salesMayBeMissing: z.boolean(),
  cancelledByName: z.string().nullable(),
  cancelledAt: z.string().nullable(),
  lineCount: z.number().int(),
  totalValueMinor: z.number().int(),
});
export type StockCountSummary = z.infer<typeof stockCountSummarySchema>;
/** A regular count's differences once submitted: losses, gains and whether a manager must approve. */
export const stockCountReviewSchema = z.object({
  matched: z.number().int(),
  different: z.number().int(),
  /** Value of the losses (positive) and of the gains (positive); net = gains - losses. */
  lossMinor: z.number().int(),
  gainMinor: z.number().int(),
  netMinor: z.number().int(),
  toleranceMinor: z.number().int(),
  /** The net loss is over the tolerance: posting needs inventory:manage or a manager's PIN. */
  needsApproval: z.boolean(),
  countedBy: z.array(z.string()),
});
export type StockCountReview = z.infer<typeof stockCountReviewSchema>;
export const stockCountSchema = stockCountSummarySchema.extend({
  lines: z.array(stockCountLineSchema),
  /** The stock items this count covers (its scope), by id. */
  itemIds: z.array(uuidSchema),
  review: stockCountReviewSchema.nullable(),
  /** A submitted closing: the Relay may still hold sales of the day. Posting then needs `salesMayBeMissing`. */
  salesMissing: salesMissingSchema.nullable(),
});
export type StockCount = z.infer<typeof stockCountSchema>;
export const stockCountsSchema = z.object({ counts: z.array(stockCountSummarySchema) });

/**
 * A net count loss up to this much (cents) posts without a manager (design count-review: $150.00); more needs
 * inventory:manage or a manager's PIN, like the cash drawer's tolerance.
 */
export const COUNT_TOLERANCE_MINOR = 15_000;

export const startStockCountSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('first') }),
  z.object({
    kind: z.literal('regular'),
    /** Without one: the place where deliveries arrive. */
    placeId: uuidSchema.nullish(),
    area: z.string().trim().min(1).max(80).nullish(),
    category: z.enum(STOCK_CATEGORIES).nullish(),
  }),
]);
export type StartStockCount = z.infer<typeof startStockCountSchema>;
/** Submit a regular count: the expected quantities are fixed and shown. Blank items count as zero only if asked. */
export const submitStockCountSchema = z.object({ blankAsZero: z.boolean().default(false) });
export const recountSchema = z.object({
  stockItemIds: z.array(uuidSchema).min(1).max(500),
  approval: approvalSchema.optional(),
});
export const postStockCountSchema = z.object({
  approval: approvalSchema.optional(),
  /** A closing: post it although the venue's Relay may still hold sales. */
  salesMayBeMissing: z.boolean().optional(),
});
export const approversSchema = z.object({
  approvers: z.array(z.object({ membershipId: uuidSchema, name: z.string() })),
});
export type Approvers = z.infer<typeof approversSchema>;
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

export const STOCK_ISSUE_KINDS = [
  'no_recipe',
  'item_archived',
  'failed',
  'counted_already',
] as const;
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
  /** Stock items below zero in a storage place: a delivery, a move or a count is missing. */
  negative: z.array(
    z.object({
      stockItemId: uuidSchema,
      qtyMilli: z.number().int(),
      placeId: uuidSchema,
      placeName: z.string(),
      supplierName: z.string().nullable(),
    }),
  ),
});
export type StockAttention = z.infer<typeof stockAttentionSchema>;

// ─── Waste and transfers (slice 6) ───────────────────────────────────────────

export const WASTE_REASONS = [
  'spoiled',
  'dropped',
  'overproduced',
  'staff_meal',
  'other',
  'not_collected',
] as const;
export type WasteReason = (typeof WASTE_REASONS)[number];
/** The reasons a person picks when logging waste; `not_collected` is written by closing an online order nobody collected. */
export const LOGGED_WASTE_REASONS = [
  'spoiled',
  'dropped',
  'overproduced',
  'staff_meal',
  'other',
] as const satisfies readonly WasteReason[];
export const WASTE_REASON_LABEL: Record<WasteReason, string> = {
  spoiled: 'Spoiled',
  dropped: 'Dropped',
  overproduced: 'Overproduced',
  staff_meal: 'Staff meal',
  other: 'Other',
  not_collected: 'Not collected',
};

/** Log waste: how much of one stock item (milli base units) went in the bin, and why. It costs the average cost. */
export const logWasteInputSchema = z.object({
  stockItemId: uuidSchema,
  qtyMilli: z.number().int().positive(),
  reason: z.enum(LOGGED_WASTE_REASONS),
  /** Without one: the place where deliveries arrive. */
  placeId: uuidSchema.nullish(),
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
  /** Places of the sender and of the receiver; without one, where deliveries arrive. */
  fromPlaceId: uuidSchema.nullish(),
  toPlaceId: uuidSchema.nullish(),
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

// ─── Returns to stock, supplier credit notes, re-run of deductions (slice 7) ─

/** A refunded sale whose ingredients can be put back: what it took of each item and what came back already. */
export const refundedSaleSchema = z.object({
  orderId: uuidSchema,
  orderNumber: z.number().int(),
  tradingDay: z.string(),
  refundedMinor: z.number().int(),
  items: z.array(
    z.object({
      stockItemId: uuidSchema,
      name: z.string(),
      baseUnit: z.enum(STOCK_BASE_UNITS),
      takenMilli: z.number().int(),
      returnedMilli: z.number().int(),
    }),
  ),
});
export type RefundedSale = z.infer<typeof refundedSaleSchema>;
export const refundedSalesSchema = z.object({ sales: z.array(refundedSaleSchema) });
export type RefundedSales = z.infer<typeof refundedSalesSchema>;

export const stockReturnInputSchema = z.object({
  stockItemId: uuidSchema,
  qtyMilli: z.number().int().positive(),
  note: z.string().trim().max(200).nullish(),
});
export const stockReturnSchema = z.object({
  id: uuidSchema,
  orderId: uuidSchema,
  stockItemId: uuidSchema,
  qtyMilli: z.number().int(),
  valueMinor: z.number().int(),
  note: z.string().nullable(),
  byName: z.string(),
  occurredAt: z.string(),
});
export type StockReturn = z.infer<typeof stockReturnSchema>;

/**
 * A supplier's credit note against one bill. Goods bills name the stock item it is for: `qtyMilli` > 0 when goods
 * went back to the supplier, 0 for a price allowance. Typed bills name the line and credit its account.
 */
export const supplierCreditInputSchema = z.object({
  /** Made by the form, so a credit note sent twice is booked once. Without one (an older HQ) every request is a new one. */
  id: uuidSchema.optional(),
  amountMinor: z.number().int().positive(),
  reason: z.string().trim().min(1).max(200),
  creditNumber: z.string().trim().max(40).nullish(),
  stockItemId: uuidSchema.nullish(),
  qtyMilli: z.number().int().min(0).default(0),
  /** Goods sent back: the place they left; without one, where deliveries arrive. */
  placeId: uuidSchema.nullish(),
  /** A typed bill: the line it is for (not needed when the bill has one). */
  billLineId: uuidSchema.nullish(),
});
export type SupplierCreditInput = z.infer<typeof supplierCreditInputSchema>;
export const supplierCreditSchema = z.object({
  id: uuidSchema,
  billId: uuidSchema,
  amountMinor: z.number().int(),
  reason: z.string(),
  creditNumber: z.string().nullable(),
  stockItemId: uuidSchema.nullable(),
  qtyMilli: z.number().int(),
  billLineId: uuidSchema.nullable(),
  createdByName: z.string().nullable(),
  createdAt: z.string(),
});
export type SupplierCredit = z.infer<typeof supplierCreditSchema>;

/** Re-run deductions of a location's paid sales between two trading days with today's recipes. */
export const deductionRerunInputSchema = z.object({
  from: z.iso.date(),
  to: z.iso.date(),
});
export const deductionRunSchema = z.object({
  id: uuidSchema,
  locationId: uuidSchema,
  fromDay: z.string(),
  toDay: z.string(),
  orders: z.number().int(),
  /** Orders whose usage changed. */
  changed: z.number().int(),
  /** Net change in cost of sales: more used is positive. */
  valueMinor: z.number().int(),
  byName: z.string(),
  createdAt: z.string(),
});
export type DeductionRun = z.infer<typeof deductionRunSchema>;
export const deductionRunsSchema = z.object({ runs: z.array(deductionRunSchema) });
