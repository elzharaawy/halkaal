import { z } from 'zod';
import { deliveryInputSchema } from './delivery';
import { DISCOUNT_KINDS, type DiscountKind } from './discounts';
import { MAX_COURSE, MAX_SEAT } from './order-schemas';
import { ORDER_TYPES } from './order-types';
import { approvalSchema, reasonSchema } from './payments';
import { uuidSchema } from './schemas';

/**
 * A whole new order in one request (terminal > Order taking): opened, its items added and sent to the kitchen, its
 * discount given, all or nothing. The tablet makes the ids, so the same request sent twice makes one order.
 */
export const MAX_PLACED_LINES = 100;

export const placedLineSchema = z.object({
  id: uuidSchema,
  menuItemId: uuidSchema,
  quantity: z.number().int().min(1).max(99),
  modifierOptionIds: z.array(uuidSchema).max(50).default([]),
  seat: z.number().int().min(1).max(MAX_SEAT).nullish(),
  course: z.number().int().min(1).max(MAX_COURSE).default(1),
  note: z.string().trim().max(200).nullish(),
  /** What one cost, options included, when the waiter took it. The server prices by its own menu and says when it differs. */
  unitPriceMinor: z.number().int().min(0),
});
export type PlacedLine = z.infer<typeof placedLineSchema>;

/** Off the whole bill. Never 100%: that is "Give free". */
export const placedDiscountSchema = z
  .object({
    discountId: uuidSchema.nullable(),
    kind: z.enum(DISCOUNT_KINDS),
    value: z.number().int().min(1).max(10_000_000),
    reason: reasonSchema.nullish(),
    /** A manager's, above the staff limit. Never kept on the tablet. */
    approval: approvalSchema.optional(),
  })
  .refine(
    (d: { kind: DiscountKind; value: number }) => d.kind === 'amount' || d.value < 1_000_000,
    {
      message: '100% off is not a discount: use Give free',
      path: ['value'],
    },
  );

export const placeOrderSchema = z.object({
  /** The order's own id from now on. */
  id: uuidSchema,
  locationId: uuidSchema,
  type: z.enum(ORDER_TYPES),
  tableId: uuidSchema.nullish(),
  covers: z.number().int().min(1).max(100).default(1),
  customerId: uuidSchema.nullish(),
  /** Who a delivery goes to: needed for one, refused for anything else. */
  delivery: deliveryInputSchema.nullish(),
  lines: z
    .array(placedLineSchema)
    .min(1)
    .max(MAX_PLACED_LINES)
    .refine((lines) => new Set(lines.map((l) => l.id)).size === lines.length, {
      message: 'Two lines have the same id',
    }),
  discount: placedDiscountSchema.nullish(),
  /** The total on the tablet, tax included: nothing is placed while the server's is another. */
  totalMinor: z.number().int().min(0),
});
export type PlaceOrder = z.infer<typeof placeOrderSchema>;
/** As the tablet sends it. */
export type PlaceOrderInput = z.input<typeof placeOrderSchema>;

/** What is no longer so about an item the waiter chose: the details of 409 `MENU_CHANGED`. */
export const placeChangeSchema = z.object({
  lineId: uuidSchema,
  kind: z.enum(['sold_out', 'price', 'options']),
  name: z.string(),
  /** What one costs now; null when it cannot be had like this. */
  unitPriceMinor: z.number().int().nullable(),
});
export type PlaceChange = z.infer<typeof placeChangeSchema>;
