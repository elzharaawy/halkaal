import { z } from 'zod';
import { allocate, money } from './money';
import { divRoundHalfEven, MAX_QTY_MILLI } from './quantity';
import { uuidSchema } from './schemas';
import { supplierCreditSchema } from './stock-schemas';

/**
 * Purchasing (docs/phase-4-plan.md slice 3). Order quantities are in **purchase units, in milli** (20 bags =
 * 20_000); prices are cents per one purchase unit. Sales tax and delivery are part of the cost: they are spread over
 * the lines of a receipt with `allocate`, so the stock value is exactly what is owed.
 */

export const PO_STATUSES = ['draft', 'sent', 'part_received', 'received', 'cancelled'] as const;
export type PurchaseOrderStatus = (typeof PO_STATUSES)[number];

/** A delivery price this far (parts per million) above or below the last price is flagged: 5%. */
export const PRICE_JUMP_PPM = 50_000;
export const MAX_UNIT_PRICE_MINOR = 100_000_00;
export const MAX_PO_LINES = 200;
export const SUPPLIER_PAYMENT_METHODS = ['bank', 'cash'] as const;
export type SupplierPaymentMethod = (typeof SUPPLIER_PAYMENT_METHODS)[number];

/** Cost of `unitsMilli` purchase units at `unitPriceMinor` each, in whole cents (half-even). */
export function lineTotalMinor(unitPriceMinor: number, unitsMilli: number): number {
  return Number(divRoundHalfEven(BigInt(unitPriceMinor) * BigInt(unitsMilli), 1000n));
}

/**
 * Spread `extraMinor` (tax, delivery) over lines in proportion to their goods value. Returns each line's share;
 * they always add up to `extraMinor`. When every line is worth nothing the first line carries it all.
 */
export function spreadExtra(lineGoodsMinor: readonly number[], extraMinor: number): number[] {
  if (lineGoodsMinor.length === 0) return [];
  if (extraMinor === 0) return lineGoodsMinor.map(() => 0);
  if (lineGoodsMinor.every((v) => v === 0))
    return lineGoodsMinor.map((_, i) => (i === 0 ? extraMinor : 0));
  return allocate(money(extraMinor), lineGoodsMinor).map((m) => m.amountMinor);
}

/** How far a price is from the last one, in ppm (positive = dearer); null when there is no last price. */
export function priceChangePpm(previousMinor: number | null, priceMinor: number): number | null {
  if (previousMinor === null || previousMinor <= 0) return null;
  return Number(
    divRoundHalfEven(BigInt(priceMinor - previousMinor) * 1_000_000n, BigInt(previousMinor)),
  );
}
export const isPriceJump = (ppm: number | null): boolean =>
  ppm !== null && Math.abs(ppm) >= PRICE_JUMP_PPM;

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const noteSchema = z.string().trim().max(1000);
const minorSchema = z.number().int().min(0).max(1_000_000_000_00);
const unitsMilliSchema = z.number().int().min(1).max(MAX_QTY_MILLI);

// ─── Purchase orders ─────────────────────────────────────────────────────────

export const purchaseOrderLineInputSchema = z.object({
  stockItemId: uuidSchema,
  unitId: uuidSchema,
  orderedMilli: unitsMilliSchema,
  /** Omitted: the supplier's last price for this item and unit. */
  unitPriceMinor: z.number().int().min(0).max(MAX_UNIT_PRICE_MINOR).optional(),
});
export const purchaseOrderInputSchema = z.object({
  supplierId: uuidSchema,
  expectedDate: dateSchema.nullish(),
  notes: noteSchema.nullish(),
  /** Estimated sales tax and delivery. */
  extraMinor: minorSchema.default(0),
  lines: z.array(purchaseOrderLineInputSchema).min(1).max(MAX_PO_LINES),
});
export type PurchaseOrderInput = z.infer<typeof purchaseOrderInputSchema>;

export const purchaseOrderLineSchema = z.object({
  id: uuidSchema,
  stockItemId: uuidSchema,
  itemName: z.string(),
  unitId: uuidSchema,
  unitName: z.string(),
  orderedMilli: z.number().int(),
  unitPriceMinor: z.number().int(),
  lineTotalMinor: z.number().int(),
  receivedMilli: z.number().int(),
  /** What the supplier's last price was before this order's price (for the warning when receiving). */
  lastPriceMinor: z.number().int().nullable(),
});
export type PurchaseOrderLine = z.infer<typeof purchaseOrderLineSchema>;

export const purchaseOrderSummarySchema = z.object({
  id: uuidSchema,
  locationId: uuidSchema,
  number: z.number().int(),
  supplierId: uuidSchema,
  supplierName: z.string(),
  paymentTermsDays: z.number().int(),
  status: z.enum(PO_STATUSES),
  expectedDate: z.string().nullable(),
  notes: z.string().nullable(),
  goodsMinor: z.number().int(),
  extraMinor: z.number().int(),
  totalMinor: z.number().int(),
  lineCount: z.number().int(),
  createdByName: z.string().nullable(),
  createdAt: z.string(),
  sentAt: z.string().nullable(),
  sentByName: z.string().nullable(),
});
export type PurchaseOrderSummary = z.infer<typeof purchaseOrderSummarySchema>;

export const goodsReceiptSummarySchema = z.object({
  id: uuidSchema,
  receivedAt: z.string(),
  entryDate: z.string(),
  byName: z.string().nullable(),
  goodsMinor: z.number().int(),
  extraMinor: z.number().int(),
  totalMinor: z.number().int(),
  invoiceNumber: z.string().nullable(),
  billId: uuidSchema.nullable(),
});
export type GoodsReceiptSummary = z.infer<typeof goodsReceiptSummarySchema>;

export const purchaseOrderSchema = purchaseOrderSummarySchema.extend({
  lines: z.array(purchaseOrderLineSchema),
  receipts: z.array(goodsReceiptSummarySchema),
});
export type PurchaseOrder = z.infer<typeof purchaseOrderSchema>;

export const purchaseOrdersSchema = z.object({
  orders: z.array(purchaseOrderSummarySchema),
});
export type PurchaseOrders = z.infer<typeof purchaseOrdersSchema>;

// ─── Receiving ───────────────────────────────────────────────────────────────

export const receiveGoodsInputSchema = z.object({
  /** Made by the form, so a delivery sent twice is booked once. Without one (an older HQ) every request is a new one. */
  id: uuidSchema.optional(),
  lines: z
    .array(
      z.object({
        poLineId: uuidSchema,
        /** Purchase units that arrived, in milli (0 = none of this line). */
        receivedMilli: z.number().int().min(0).max(MAX_QTY_MILLI),
        /** The price on the delivery note, per purchase unit. */
        unitPriceMinor: z.number().int().min(0).max(MAX_UNIT_PRICE_MINOR),
      }),
    )
    .min(1)
    .max(MAX_PO_LINES),
  /** Sales tax and delivery paid on this delivery: part of the cost. */
  extraMinor: minorSchema.default(0),
  invoiceNumber: z.string().trim().max(60).nullish(),
  note: noteSchema.nullish(),
  /** Close the order although some lines are short. */
  complete: z.boolean().default(false),
});
export type ReceiveGoodsInput = z.infer<typeof receiveGoodsInputSchema>;

export const priceJumpSchema = z.object({
  stockItemId: uuidSchema,
  itemName: z.string(),
  previousMinor: z.number().int(),
  priceMinor: z.number().int(),
  changePpm: z.number().int(),
});
export type PriceJump = z.infer<typeof priceJumpSchema>;

export const receiveGoodsResultSchema = z.object({
  order: purchaseOrderSchema,
  receipt: goodsReceiptSummarySchema,
  priceJumps: z.array(priceJumpSchema),
  /** Lines that arrived short (left open unless the order was completed). */
  short: z.array(
    z.object({ stockItemId: uuidSchema, itemName: z.string(), shortMilli: z.number().int() }),
  ),
});
export type ReceiveGoodsResult = z.infer<typeof receiveGoodsResultSchema>;

// ─── Bills and payments ──────────────────────────────────────────────────────

export const supplierPaymentSchema = z.object({
  id: uuidSchema,
  method: z.enum(SUPPLIER_PAYMENT_METHODS),
  amountMinor: z.number().int(),
  reference: z.string().nullable(),
  paidAt: z.string(),
  entryDate: z.string(),
  byName: z.string().nullable(),
});
export type SupplierPayment = z.infer<typeof supplierPaymentSchema>;

export const BILL_STATUSES = ['open', 'overdue', 'paid'] as const;
export const supplierBillSchema = z.object({
  id: uuidSchema,
  locationId: uuidSchema,
  supplierId: uuidSchema,
  supplierName: z.string(),
  kind: z.enum(['goods', 'expense']),
  purchaseOrderId: uuidSchema.nullable(),
  purchaseOrderNumber: z.number().int().nullable(),
  invoiceNumber: z.string().nullable(),
  description: z.string().nullable(),
  billDate: z.string(),
  dueDate: z.string(),
  totalMinor: z.number().int(),
  paidMinor: z.number().int(),
  balanceMinor: z.number().int(),
  status: z.enum(BILL_STATUSES),
  payments: z.array(supplierPaymentSchema),
  /** Credit notes against the bill (they lower the balance like payments). */
  creditedMinor: z.number().int(),
  credits: z.array(supplierCreditSchema),
  /** Goods bill: the stock items it was for (what a credit note can be against). */
  stockItemIds: z.array(uuidSchema),
});
export type SupplierBill = z.infer<typeof supplierBillSchema>;

export const supplierBillsSchema = z.object({ bills: z.array(supplierBillSchema) });
export type SupplierBills = z.infer<typeof supplierBillsSchema>;

/** A bill for something that is not stock (cleaning supplies, repairs): straight to an expense account. */
export const expenseBillInputSchema = z.object({
  /** Made by the form, so a bill sent twice is booked once. Without one (an older HQ) every request is a new one. */
  id: uuidSchema.optional(),
  supplierId: uuidSchema,
  description: z.string().trim().min(1).max(200),
  amountMinor: z.number().int().min(1).max(1_000_000_000_00),
  invoiceNumber: z.string().trim().max(60).nullish(),
  billDate: dateSchema.optional(),
  /** Expense account code of the business's chart; default 6300 Cleaning and supplies. */
  accountCode: z
    .string()
    .regex(/^\d{4}$/)
    .default('6300'),
});
export type ExpenseBillInput = z.infer<typeof expenseBillInputSchema>;

export const payBillInputSchema = z.object({
  /** Made by the form, so a payment sent twice is booked once. Without one (an older HQ) every request is a new one. */
  id: uuidSchema.optional(),
  method: z.enum(SUPPLIER_PAYMENT_METHODS),
  amountMinor: z.number().int().min(1).max(1_000_000_000_00),
  reference: z.string().trim().max(60).nullish(),
});
export type PayBillInput = z.infer<typeof payBillInputSchema>;

export const supplierBalancesSchema = z.object({
  balances: z.array(
    z.object({
      supplierId: uuidSchema,
      owedMinor: z.number().int(),
      openBills: z.number().int(),
      overdueBills: z.number().int(),
    }),
  ),
});
export type SupplierBalances = z.infer<typeof supplierBalancesSchema>;
