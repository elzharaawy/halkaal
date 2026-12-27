import { z } from 'zod';
import type { PurchaseOrderSummary } from './purchasing';
import { STOCK_BASE_UNITS } from './quantity';
import { uuidSchema } from './schemas';
import { stockReconciliationSchema } from './stock-reports';
import { STORAGE_PLACE_KINDS } from './storage-places';

/**
 * The inventory dashboard of one venue (docs/phase-8-plan.md §7). It adds nothing up itself: every figure comes from the
 * function behind the page the tile links to.
 */

export const DASHBOARD_LOW_ITEMS = 8;
export const DASHBOARD_ORDERS = 5;
export const DASHBOARD_SUPPLIERS = 5;
/** "Needs attention" on the dashboard looks this many days back, like the page itself. */
export const DASHBOARD_ATTENTION_DAYS = 7;

/** Orders with a supplier that have not all arrived: how many, their total, which are late and which come within a week. */
export function openOrders<
  O extends Pick<PurchaseOrderSummary, 'status' | 'expectedDate' | 'totalMinor'>,
>(orders: readonly O[], today: string) {
  const open = orders
    .filter((o) => o.status === 'sent' || o.status === 'part_received')
    .sort((a, b) => (a.expectedDate ?? '9999').localeCompare(b.expectedDate ?? '9999'));
  const end = new Date(`${today}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 7);
  const weekEnd = end.toISOString().slice(0, 10);
  return {
    /** The first expected first; without a date last. */
    open,
    totalMinor: open.reduce((s, o) => s + o.totalMinor, 0),
    arriving: open.filter(
      (o) => o.expectedDate !== null && o.expectedDate >= today && o.expectedDate <= weekEnd,
    ),
    overdue: open.filter((o) => o.expectedDate !== null && o.expectedDate < today),
  };
}

export const inventoryDashboardSchema = z.object({
  locationId: uuidSchema,
  /** The venue's first count is posted: before that nobody knows what is on its shelves. */
  counted: z.boolean(),
  stock: z.object({ valueMinor: z.number().int(), items: z.number().int() }),
  low: z.object({
    count: z.number().int(),
    /** The furthest below par first. */
    items: z.array(
      z.object({
        stockItemId: uuidSchema,
        name: z.string(),
        baseUnit: z.enum(STOCK_BASE_UNITS),
        qtyMilli: z.number().int(),
        parMilli: z.number().int(),
      }),
    ),
  }),
  suppliers: z.object({
    owedMinor: z.number().int(),
    unpaid: z.number().int(),
    overdue: z.number().int(),
    /** Those owed most. */
    most: z.array(
      z.object({
        supplierId: uuidSchema,
        name: z.string(),
        unpaid: z.number().int(),
        overdue: z.number().int(),
        owedMinor: z.number().int(),
      }),
    ),
  }),
  orders: z.object({
    open: z.number().int(),
    totalMinor: z.number().int(),
    arriving: z.number().int(),
    overdue: z.number().int(),
    next: z.array(
      z.object({
        id: uuidSchema,
        number: z.number().int(),
        supplierName: z.string(),
        expectedDate: z.string().nullable(),
        overdue: z.boolean(),
        totalMinor: z.number().int(),
      }),
    ),
  }),
  /** Categories holding value; id null = no category. They add up to the stock value. */
  categories: z.array(
    z.object({ id: uuidSchema.nullable(), name: z.string(), valueMinor: z.number().int() }),
  ),
  /** Storage places in use. They add up to the stock value. */
  places: z.array(
    z.object({
      id: uuidSchema,
      name: z.string(),
      kind: z.enum(STORAGE_PLACE_KINDS),
      valueMinor: z.number().int(),
    }),
  ),
  attention: z.object({
    noRecipe: z.number().int(),
    failed: z.number().int(),
    below: z.number().int(),
  }),
  reconciliation: stockReconciliationSchema.nullable(),
});
export type InventoryDashboard = z.infer<typeof inventoryDashboardSchema>;
