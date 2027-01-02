import { z } from 'zod';
import { formatMinor } from './money';
import { STOCK_BASE_UNITS, STOCK_CATEGORIES } from './quantity';
import { quantityCell, STOCK_CATEGORY_LABEL, costPerUnit } from './report-csv';
import { filesTotal, moneyCell, numberCell, rowOf, type ReportTable } from './report-table';
import { uuidSchema } from './schemas';

/** What was bought from whom, and what has no cost yet. */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');
const cents = z.number().int();
const count = z.number().int();

export const purchasingSpendQuerySchema = z.object({
  from: day,
  to: day,
  locationId: uuidSchema.optional(),
  /** One supplier: only its row, and only what was bought from it. */
  supplierId: uuidSchema.optional(),
});

export const supplierSpendSchema = z.object({
  supplierId: uuidSchema,
  name: z.string(),
  deliveries: count,
  /** Goods as priced on the delivery notes. */
  goodsMinor: cents,
  /** Sales tax and delivery on those. */
  extraMinor: cents,
  /** Bills for things that are not stock. */
  expensesMinor: cents,
  /** Credit notes, on the day each was entered. */
  creditsMinor: cents,
  /** What was billed, less the credits. */
  totalMinor: cents,
});
export type SupplierSpend = z.infer<typeof supplierSpendSchema>;

export const itemSpendSchema = z.object({
  stockItemId: uuidSchema,
  name: z.string(),
  category: z.enum(STOCK_CATEGORIES),
  baseUnit: z.enum(STOCK_BASE_UNITS),
  deliveries: count,
  qtyMilli: z.number().int(),
  /** With its share of tax and delivery: what it went into stock at. */
  valueMinor: cents,
  /** Credit notes for this item. */
  creditsMinor: cents,
});
export type ItemSpend = z.infer<typeof itemSpendSchema>;

export const purchasingSpendSchema = z.object({
  businessId: uuidSchema,
  locations: z.array(z.object({ id: uuidSchema, name: z.string() })),
  from: day,
  to: day,
  suppliers: z.array(supplierSpendSchema),
  items: z.array(itemSpendSchema),
  /** Every supplier with something on these days, whatever is chosen. */
  choices: z.array(z.object({ id: uuidSchema, name: z.string() })),
});
export type PurchasingSpend = z.infer<typeof purchasingSpendSchema>;

const sum = <T>(xs: readonly T[], f: (x: T) => number) => xs.reduce((n, x) => n + f(x), 0);

/** "$4.20 / kg": what one unit cost on average, tax and delivery included. */
export function unitCostLabel(i: Pick<ItemSpend, 'valueMinor' | 'qtyMilli' | 'baseUnit'>): string {
  const cost = costPerUnit(i.valueMinor, i.qtyMilli, i.baseUnit);
  return cost ? `${formatMinor(cost.minor)} / ${cost.per}` : '–';
}

export function purchasingSpendTables(r: PurchasingSpend): ReportTable[] {
  const s = r.suppliers;
  return [
    {
      title: 'Spend by supplier',
      head: [
        'Supplier',
        'Deliveries',
        'Goods',
        'Tax & delivery',
        'Other bills',
        'Credits',
        'Total',
      ],
      rows: [
        ...s.map((x) =>
          rowOf(
            x.name,
            numberCell(x.deliveries),
            moneyCell(x.goodsMinor),
            moneyCell(x.extraMinor),
            moneyCell(x.expensesMinor),
            moneyCell(-x.creditsMinor || 0),
            moneyCell(x.totalMinor),
          ),
        ),
        filesTotal(
          'Total',
          numberCell(sum(s, (x) => x.deliveries)),
          moneyCell(sum(s, (x) => x.goodsMinor)),
          moneyCell(sum(s, (x) => x.extraMinor)),
          moneyCell(sum(s, (x) => x.expensesMinor)),
          moneyCell(-sum(s, (x) => x.creditsMinor) || 0),
          moneyCell(sum(s, (x) => x.totalMinor)),
        ),
      ],
    },
    {
      title: 'Spend by item',
      head: ['Stock item', 'Category', 'Deliveries', 'Quantity', 'Unit cost', 'Spend', 'Credits'],
      rows: [
        ...r.items.map((i) => {
          const cost = costPerUnit(i.valueMinor, i.qtyMilli, i.baseUnit);
          return rowOf(
            i.name,
            STOCK_CATEGORY_LABEL[i.category],
            numberCell(i.deliveries),
            quantityCell(i.qtyMilli, i),
            cost ? moneyCell(cost.minor, unitCostLabel(i), cost.per) : '–',
            moneyCell(i.valueMinor),
            moneyCell(-i.creditsMinor || 0),
          );
        }),
        filesTotal(
          'Total',
          '',
          '',
          '',
          '',
          moneyCell(sum(r.items, (i) => i.valueMinor)),
          moneyCell(-sum(r.items, (i) => i.creditsMinor) || 0),
        ),
      ],
    },
  ];
}

export const NO_COST_REASONS = ['no_price', 'zero_value', 'no_recipe', 'incomplete'] as const;
export type NoCostReason = (typeof NO_COST_REASONS)[number];
export const NO_COST_REASON_LABEL: Record<NoCostReason, string> = {
  no_price: 'Nothing on hand and no supplier price',
  zero_value: 'On hand at $0.00',
  no_recipe: 'No recipe',
  incomplete: 'An ingredient has no cost',
};

export const itemsWithoutCostSchema = z.object({
  businessId: uuidSchema,
  location: z.object({ id: uuidSchema, name: z.string() }),
  /** The trading day it was made on: it shows how things are now. */
  day,
  stock: z.array(
    z.object({
      stockItemId: uuidSchema,
      name: z.string(),
      category: z.enum(STOCK_CATEGORIES),
      baseUnit: z.enum(STOCK_BASE_UNITS),
      isPrepared: z.boolean(),
      onHandMilli: z.number().int(),
      reason: z.enum(NO_COST_REASONS),
      /** Ingredients without a cost, of a prepared item. */
      missing: z.array(z.string()),
      /** Recipes in force that use it. */
      usedIn: count,
    }),
  ),
  menu: z.array(
    z.object({
      kind: z.enum(['menu_item', 'modifier_option']),
      id: uuidSchema,
      name: z.string(),
      /** Its category or modifier group. */
      context: z.string(),
      priceMinor: cents,
      reason: z.enum(NO_COST_REASONS),
      missing: z.array(z.string()),
    }),
  ),
  /** Of how many: active stock items and menu items. */
  checked: z.object({ stock: count, menu: count }),
});
export type ItemsWithoutCost = z.infer<typeof itemsWithoutCostSchema>;

export function itemsWithoutCostTables(r: ItemsWithoutCost): ReportTable[] {
  return [
    {
      title: 'Stock items without a cost',
      head: ['Stock item', 'Category', 'On hand', 'Used in recipes', 'Why', 'Missing'],
      rows: r.stock.map((s) =>
        rowOf(
          s.name,
          STOCK_CATEGORY_LABEL[s.category],
          quantityCell(s.onHandMilli, s),
          numberCell(s.usedIn),
          NO_COST_REASON_LABEL[s.reason],
          s.missing.join(', '),
        ),
      ),
    },
    {
      title: 'Menu items without a full cost',
      head: ['Menu item or option', 'Category or group', 'Price', 'Why', 'Missing'],
      rows: r.menu.map((m) =>
        rowOf(
          m.name,
          m.context,
          moneyCell(m.priceMinor),
          NO_COST_REASON_LABEL[m.reason],
          m.missing.join(', '),
        ),
      ),
    },
  ];
}
