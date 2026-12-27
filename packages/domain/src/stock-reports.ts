import { z } from 'zod';
import { INVENTORY_METHODS } from './inventory-method';
import { uuidSchema } from './schemas';
import { stockBaseUnitSchema, stockCategorySchema, WASTE_REASONS } from './stock-schemas';

/**
 * Inventory reports (phase 4 slice 8, design `inventory-reports`). One answer feeds every tab: stock value, usage,
 * theoretical vs actual, waste and price changes. Quantities are milli base units, money integer cents.
 *
 * Signs: every "used" figure is positive when stock left (a count loss is +, a count gain is -).
 * - sold = what sales took (sale movements, re-run corrections, less returns to stock): the **theoretical** usage
 * - actual = sold + waste + count differences, which is also opening + received + transfers - closing
 */
export const REPORT_RANGES = ['7d', '30d', 'count'] as const;
export type ReportRange = (typeof REPORT_RANGES)[number];

export const inventoryReportQuerySchema = z.object({
  range: z.enum(REPORT_RANGES).default('7d'),
});

const qty = z.number().int();
const money = z.number().int();

export const inventoryReportItemSchema = z.object({
  stockItemId: uuidSchema,
  name: z.string(),
  category: stockCategorySchema,
  /** The business's own category; null = none. */
  ownCategory: z.object({ id: uuidSchema, name: z.string(), isActive: z.boolean() }).nullable(),
  isActive: z.boolean(),
  baseUnit: stockBaseUnitSchema,
  area: z.string().nullable(),
  parMilli: z.number().int().nullable(),
  /** At the start of the range. */
  openingMilli: qty,
  openingValueMinor: money,
  /** Deliveries less stock sent back on credit notes. */
  receivedMilli: qty,
  receivedValueMinor: money,
  /** Transfers in less transfers out. */
  transferMilli: qty,
  transferValueMinor: money,
  soldMilli: qty,
  soldValueMinor: money,
  wasteMilli: qty,
  wasteValueMinor: money,
  /** Count losses less count gains. */
  countMilli: qty,
  countValueMinor: money,
  /** Now. */
  onHandMilli: qty,
  valueMinor: money,
});
export type InventoryReportItem = z.infer<typeof inventoryReportItemSchema>;

/** The items of a report added up by the business's own category, most value first; "no category" comes last. */
export function valueByOwnCategory(items: readonly InventoryReportItem[]) {
  const groups = new Map<
    string | null,
    { id: string | null; name: string; isActive: boolean; items: number; valueMinor: number }
  >();
  for (const i of items) {
    const id = i.ownCategory?.id ?? null;
    const g = groups.get(id) ?? {
      id,
      name: i.ownCategory?.name ?? 'No category',
      isActive: i.ownCategory?.isActive ?? true,
      items: 0,
      valueMinor: 0,
    };
    if (i.isActive) g.items += 1;
    g.valueMinor += i.valueMinor;
    groups.set(id, g);
  }
  return [...groups.values()].sort(
    (a, b) =>
      Number(a.id === null) - Number(b.id === null) ||
      b.valueMinor - a.valueMinor ||
      a.name.localeCompare(b.name),
  );
}

export const inventoryReportSchema = z.object({
  /** Outside Recipe, what sales, waste and counts moved without a value is shown at the average cost: it is not what was booked. */
  method: z.enum(INVENTORY_METHODS),
  /** The location's, for the times below. */
  timezone: z.string(),
  range: z.enum(REPORT_RANGES),
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
  /** Trading days the range covers (the dates shown, and the days of the sales figure). */
  fromDay: z.iso.date(),
  toDay: z.iso.date(),
  /** When the latest posted count was, if there is one ("Since last count" starts there). */
  lastCountAt: z.iso.datetime({ offset: true }).nullable(),
  /** Net sales (before tax, after refunds) on those trading days, from the books. */
  salesNetMinor: money,
  theoreticalMinor: money,
  actualMinor: money,
  /** Menu items sold without a recipe in the range (they deduct nothing, so they are missing from "theoretical"). */
  soldWithoutRecipe: z.number().int(),
  items: z.array(inventoryReportItemSchema),
  waste: z.array(
    z.object({
      reason: z.enum(WASTE_REASONS),
      entries: z.number().int(),
      valueMinor: money,
    }),
  ),
  priceChanges: z.array(
    z.object({
      receivedAt: z.iso.datetime({ offset: true }),
      supplierName: z.string(),
      stockItemId: uuidSchema,
      itemName: z.string(),
      unitName: z.string(),
      previousMinor: money,
      priceMinor: money,
      /** (price - previous) / previous in parts per million. */
      changePpm: z.number().int(),
    }),
  ),
});
export type InventoryReport = z.infer<typeof inventoryReportSchema>;

/** The latest check that stock levels match their movements and each inventory account matches the stock value. */
export const stockReconciliationSchema = z.object({
  id: uuidSchema,
  businessId: uuidSchema,
  ok: z.boolean(),
  problems: z.array(z.object({ what: z.string(), detail: z.string() })),
  byName: z.string().nullable(),
  checkedAt: z.iso.datetime({ offset: true }),
});
export type StockReconciliation = z.infer<typeof stockReconciliationSchema>;
export const latestStockReconciliationSchema = z.object({
  reconciliation: stockReconciliationSchema.nullable(),
});
