import { z } from 'zod';
import { uuidSchema } from './schemas';

export const ORDER_TYPES = ['dine_in', 'takeaway'] as const;
export const ORDER_STATUSES = ['open', 'paid', 'void'] as const;
export const LINE_STATUSES = ['pending', 'sent', 'void'] as const;
export const TICKET_STATUSES = ['new', 'done'] as const;
export type OrderType = (typeof ORDER_TYPES)[number];
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const MAX_COURSE = 6;
export const MAX_SEAT = 20;

const minorSchema = z.number().int();

// ─── tables & floor plan ────────────────────────────────────────────────────

export const diningTableSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  area: z.string(),
  seats: z.number().int(),
  posX: z.number().int(),
  posY: z.number().int(),
  isActive: z.boolean(),
});
export type DiningTable = z.infer<typeof diningTableSchema>;

export const diningTableInputSchema = z.object({
  name: z.string().trim().min(1).max(40),
  area: z.string().trim().min(1).max(60).default('Main'),
  seats: z.number().int().min(1).max(50).default(2),
  posX: z.number().int().min(0).max(100).default(0),
  posY: z.number().int().min(0).max(100).default(0),
  isActive: z.boolean().optional(),
});

/** A table on the floor plan with its open order, if any. */
export const floorTableSchema = diningTableSchema.extend({
  order: z
    .object({
      id: uuidSchema,
      orderNumber: z.number().int(),
      covers: z.number().int(),
      totalMinor: minorSchema,
      openedAt: z.string(),
      openedByName: z.string().nullable(),
      allSent: z.boolean(),
    })
    .nullable(),
});
export type FloorTable = z.infer<typeof floorTableSchema>;

// ─── orders ─────────────────────────────────────────────────────────────────

export const orderLineModifierSchema = z.object({
  optionId: uuidSchema,
  groupName: z.string(),
  name: z.string(),
  priceDeltaMinor: minorSchema,
});
export type OrderLineModifier = z.infer<typeof orderLineModifierSchema>;

export const orderLineSchema = z.object({
  id: uuidSchema,
  menuItemId: uuidSchema.nullable(),
  name: z.string(),
  quantity: z.number().int(),
  /** Per unit, modifiers included, before tax. */
  unitPriceMinor: minorSchema,
  taxRatePpm: z.number().int(),
  /** Line total before tax: unit price x quantity. */
  netMinor: minorSchema,
  taxMinor: minorSchema,
  /** What the customer pays for the line: net + tax. */
  grossMinor: minorSchema,
  seat: z.number().int().nullable(),
  course: z.number().int(),
  note: z.string().nullable(),
  modifiers: z.array(orderLineModifierSchema),
  status: z.enum(LINE_STATUSES),
  stationId: uuidSchema.nullable(),
  ticketId: uuidSchema.nullable(),
  sentAt: z.string().nullable(),
  voidReason: z.string().nullable(),
});
export type OrderLine = z.infer<typeof orderLineSchema>;

export const orderSchema = z.object({
  id: uuidSchema,
  locationId: uuidSchema,
  orderNumber: z.number().int(),
  tradingDay: z.string(),
  type: z.enum(ORDER_TYPES),
  status: z.enum(ORDER_STATUSES),
  tableId: uuidSchema.nullable(),
  tableName: z.string().nullable(),
  covers: z.number().int(),
  note: z.string().nullable(),
  version: z.number().int(),
  currency: z.string(),
  openedAt: z.string(),
  openedByName: z.string().nullable(),
  closedAt: z.string().nullable(),
  lines: z.array(orderLineSchema),
  /** Of the non-void lines: before tax, tax, and what the customer pays. */
  subtotalMinor: minorSchema,
  taxMinor: minorSchema,
  totalMinor: minorSchema,
  pendingCount: z.number().int(),
});
export type Order = z.infer<typeof orderSchema>;

export const createOrderSchema = z.object({
  locationId: uuidSchema,
  type: z.enum(ORDER_TYPES).default('dine_in'),
  tableId: uuidSchema.nullish(),
  covers: z.number().int().min(1).max(100).default(1),
  note: z.string().trim().max(200).nullish(),
});

export const updateOrderSchema = z.object({
  version: z.number().int().optional(),
  covers: z.number().int().min(1).max(100).optional(),
  note: z.string().trim().max(200).nullable().optional(),
});

export const addLineSchema = z.object({
  version: z.number().int().optional(),
  menuItemId: uuidSchema,
  quantity: z.number().int().min(1).max(99).default(1),
  modifierOptionIds: z.array(uuidSchema).max(50).default([]),
  seat: z.number().int().min(1).max(MAX_SEAT).nullish(),
  course: z.number().int().min(1).max(MAX_COURSE).default(1),
  note: z.string().trim().max(200).nullish(),
});

export const updateLineSchema = z.object({
  version: z.number().int().optional(),
  quantity: z.number().int().min(1).max(99).optional(),
  seat: z.number().int().min(1).max(MAX_SEAT).nullable().optional(),
  course: z.number().int().min(1).max(MAX_COURSE).optional(),
  note: z.string().trim().max(200).nullable().optional(),
});

export const removeLineQuerySchema = z.object({
  version: z.coerce.number().int().optional(),
  /** Needed when the line was already sent to the kitchen. */
  reason: z.string().trim().min(1).max(200).optional(),
});

export const sendOrderSchema = z.object({ version: z.number().int().optional() });

export const sendResultSchema = z.object({
  order: orderSchema,
  ticketIds: z.array(uuidSchema),
});

export const floorSchema = z.object({
  tables: z.array(floorTableSchema),
  /** Open orders that are not at a table (takeaway). */
  takeaways: z.array(orderSchema),
});
export type Floor = z.infer<typeof floorSchema>;
