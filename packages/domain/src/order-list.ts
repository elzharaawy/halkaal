import { z } from 'zod';
import { ORDER_TYPES } from './order-schemas';
import { ORDER_CHANNELS } from './report-schemas';
import { uuidSchema } from './schemas';

/** Every order of a range of trading days (HQ > Operations > Orders). */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');
const cents = z.number().int();

export const ORDERS_PAGE_SIZE = 50;

/** How an order stands. `refunded` = paid, and something of it given back since. */
export const ORDER_LIST_STATUSES = ['open', 'paid', 'refunded', 'void'] as const;
export type OrderListStatus = (typeof ORDER_LIST_STATUSES)[number];
export const ORDER_LIST_STATUS_LABEL: Record<OrderListStatus, string> = {
  open: 'Open',
  paid: 'Paid',
  refunded: 'Refunded',
  void: 'Cancelled',
};
export const ORDER_TYPE_LABEL = { dine_in: 'Dine in', takeaway: 'Takeaway' } as const;

export const orderListQuerySchema = z.object({
  from: day,
  to: day,
  locationId: uuidSchema.optional(),
  status: z.enum(ORDER_LIST_STATUSES).optional(),
  type: z.enum(ORDER_TYPES).optional(),
  channel: z.enum(ORDER_CHANNELS).optional(),
  /** Who opened it. */
  membershipId: uuidSchema.optional(),
  /** An order number ("#12" or "12") or a table's name. */
  q: z.string().trim().max(40).optional(),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(ORDERS_PAGE_SIZE),
});

export const orderListRowSchema = z.object({
  id: uuidSchema,
  orderNumber: z.number().int(),
  tradingDay: day,
  openedAt: z.string(),
  closedAt: z.string().nullable(),
  timezone: z.string(),
  locationName: z.string(),
  type: z.enum(ORDER_TYPES),
  channel: z.enum(ORDER_CHANNELS),
  tableName: z.string().nullable(),
  covers: z.number().int(),
  openedByName: z.string(),
  /** Joined into this bill: closed with no items left, not cancelled. */
  mergedInto: z.object({ orderId: uuidSchema, orderNumber: z.number().int() }).nullable(),
  /** Items still on the bill (voided ones left out). */
  items: z.number().int(),
  status: z.enum(ORDER_LIST_STATUSES),
  /** With tax, before tips. */
  totalMinor: cents,
  tipsMinor: cents,
  /** Given back, tips included. */
  refundedMinor: cents,
  /** Still to pay, for an open order. */
  balanceMinor: cents,
});
export type OrderListRow = z.infer<typeof orderListRowSchema>;

export const orderListSchema = z.object({
  businessId: uuidSchema,
  locations: z.array(z.object({ id: uuidSchema, name: z.string() })),
  from: day,
  to: day,
  rows: z.array(orderListRowSchema),
  total: z.number().int(),
  offset: z.number().int(),
  limit: z.number().int(),
  /** How many of each status the other filters leave. */
  counts: z.record(z.enum(ORDER_LIST_STATUSES), z.number().int()),
  staff: z.array(z.object({ id: uuidSchema, name: z.string() })),
});
export type OrderList = z.infer<typeof orderListSchema>;
