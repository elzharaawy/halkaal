import { z } from 'zod';
import { uuidSchema } from './schemas';

/**
 * The order audit inbox (HQ > Operations > Order audit): what a manager should look at once and sign off. Voided items,
 * refunds, discounts a manager gave or approved, changes from a Relay the cloud could not apply at first, and changes a Relay took from someone HQ had removed
 * or whose PIN it had replaced. A sign-off says "seen and in order"; it changes nothing about the order.
 */

export const ORDER_AUDIT_KINDS = ['void', 'refund', 'discount', 'sync', 'flag'] as const;
export type OrderAuditKind = (typeof ORDER_AUDIT_KINDS)[number];
export const ORDER_AUDIT_KIND_LABEL: Record<OrderAuditKind, string> = {
  void: 'Void',
  refund: 'Refund',
  discount: 'Discount',
  sync: 'Sync problem',
  flag: 'Staff access',
};

/** How far back something still waits for a sign-off. A sync problem that is not fixed waits for ever. */
export const ORDER_AUDIT_DAYS = 90;
export const ORDER_AUDIT_PAGE_SIZE = 50;

export const ORDER_AUDIT_VIEWS = ['open', 'signed'] as const;
export type OrderAuditView = (typeof ORDER_AUDIT_VIEWS)[number];

export const orderAuditQuerySchema = z.object({
  locationId: uuidSchema.optional(),
  view: z.enum(ORDER_AUDIT_VIEWS).default('open'),
  kind: z.enum(ORDER_AUDIT_KINDS).optional(),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(ORDER_AUDIT_PAGE_SIZE),
});

/** Why the person asking cannot sign an item off: it is still broken, or it is their own doing. */
export const ORDER_AUDIT_BLOCKS = ['not_fixed', 'own'] as const;

export const orderAuditItemSchema = z.object({
  kind: z.enum(ORDER_AUDIT_KINDS),
  id: uuidSchema,
  at: z.string(),
  timezone: z.string(),
  locationId: uuidSchema,
  locationName: z.string(),
  /** Null when there is none, or the cloud does not have it (yet). */
  orderId: uuidSchema.nullable(),
  orderNumber: z.number().int().nullable(),
  what: z.string(),
  /** With tax; a refund's tips included. */
  amountMinor: z.number().int().nullable(),
  reason: z.string().nullable(),
  byName: z.string().nullable(),
  approvedByName: z.string().nullable(),
  /** A void the kitchen asked for: the screen that could not make the item. */
  askedByName: z.string().nullish(),
  blocked: z.enum(ORDER_AUDIT_BLOCKS).nullable(),
  signOff: z
    .object({
      byName: z.string(),
      at: z.string(),
      note: z.string().nullable(),
      /** An owner signed off their own void or refund. */
      own: z.boolean(),
    })
    .nullable(),
});
export type OrderAuditItem = z.infer<typeof orderAuditItemSchema>;

export const orderAuditSchema = z.object({
  businessId: uuidSchema,
  view: z.enum(ORDER_AUDIT_VIEWS),
  rows: z.array(orderAuditItemSchema),
  total: z.number().int(),
  offset: z.number().int(),
  limit: z.number().int(),
  /** Waiting for a sign-off, by kind. */
  waiting: z.record(z.enum(ORDER_AUDIT_KINDS), z.number().int()),
});
export type OrderAudit = z.infer<typeof orderAuditSchema>;

export const orderAuditSignOffInputSchema = z.object({
  items: z
    .array(z.object({ kind: z.enum(ORDER_AUDIT_KINDS), id: uuidSchema }))
    .min(1, 'Choose what to sign off')
    .max(200),
  note: z.string().trim().max(200).nullish(),
});
export type OrderAuditSignOffInput = z.infer<typeof orderAuditSignOffInputSchema>;

/** What a Relay's event is, in words. */
const RELAY_EVENTS: Record<string, string> = {
  'payment.captured': 'Payment',
  'refund.issued': 'Refund',
  'order.moved': 'Table moved',
  'order.merged': 'Bills joined',
  'order.items_moved': 'Items moved',
  'order.handed_over': 'Bill handed over',
  'order.unlocked': 'Bill opened with a PIN',
  'receipt.printed': 'Receipt printed',
  'shift.opened': 'Drawer opened',
  'shift.counted': 'Drawer counted',
  'shift.closed': 'Drawer closed',
  'cash.moved': 'Cash in / out',
  'customer.added': 'Customer added',
  'ticket.bumped': 'Ticket bumped',
  'ticket.recalled': 'Ticket recalled',
  'ticket.items_changed': 'Kitchen item updated',
  'item.availability_set': 'Item 86',
  'device.paired': 'Tablet paired',
  'pin.locked': 'PIN locked',
};
export const relayEventLabel = (type: string): string =>
  RELAY_EVENTS[type] ?? (type.startsWith('order.') ? 'Order change' : type);
