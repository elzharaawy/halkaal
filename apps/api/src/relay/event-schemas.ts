import { LINE_STATUSES, ORDER_STATUSES, ORDER_TYPES, uuidSchema } from '@tably/domain';
import { z } from 'zod';

/*
 * The payloads of Relay events (pos-core `events.ts`), checked when the cloud applies them. The Relay is
 * trusted to have run the POS rules, but not to send well-formed data: an event that does not parse is set
 * aside like any other event the cloud cannot apply.
 */

const iso = z.iso.datetime({ offset: true });
const minor = z.number().int().min(0);

const actorSchema = z.object({
  membershipId: uuidSchema.nullable(),
  name: z.string().nullable(),
  deviceId: z.string(),
});

const base = { occurredAt: iso, by: actorSchema };

export const relayLineSchema = z.object({
  id: uuidSchema,
  menuItemId: uuidSchema.nullable(),
  name: z.string().min(1),
  quantity: z.number().int().positive(),
  unitPriceMinor: minor,
  taxRatePpm: z.number().int().min(0).max(1_000_000),
  seat: z.number().int().nullable(),
  course: z.number().int(),
  note: z.string().nullable(),
  modifiers: z.array(
    z.object({
      optionId: z.string(),
      groupName: z.string(),
      name: z.string(),
      priceDeltaMinor: z.number().int(),
    }),
  ),
  status: z.enum(LINE_STATUSES),
  stationId: uuidSchema.nullable(),
  ticketId: uuidSchema.nullable(),
  sentAt: iso.nullable(),
  voidReason: z.string().nullable(),
  voidedByName: z.string().nullable(),
  voidApprovedByName: z.string().nullable(),
  revenueAccountId: uuidSchema.nullable(),
  createdAt: iso,
  voidedAt: iso.nullable(),
});

export const orderStateSchema = z.object({
  id: uuidSchema,
  orgId: uuidSchema,
  businessId: uuidSchema,
  locationId: uuidSchema,
  orderNumber: z.number().int().positive(),
  tradingDay: z.iso.date(),
  type: z.enum(ORDER_TYPES),
  status: z.enum(ORDER_STATUSES),
  tableId: uuidSchema.nullable(),
  covers: z.number().int().min(0),
  note: z.string().nullable(),
  version: z.number().int().positive(),
  currency: z.string().length(3),
  openedAt: iso,
  openedByName: z.string().nullable(),
  openedByMembershipId: uuidSchema.nullable(),
  closedAt: iso.nullable(),
  lines: z.array(relayLineSchema),
});
export type OrderStatePayload = z.infer<typeof orderStateSchema>;

export const ticketStateSchema = z.object({
  id: uuidSchema,
  orderId: uuidSchema,
  locationId: uuidSchema,
  stationId: uuidSchema.nullable(),
  status: z.enum(['new', 'done']),
  sentAt: iso,
  doneAt: iso.nullable(),
});
export type TicketStatePayload = z.infer<typeof ticketStateSchema>;

const ORDER_EVENT_TYPES = [
  'order.opened',
  'order.updated',
  'order.items_added',
  'order.line_changed',
  'order.items_removed',
  'order.sent',
  'order.line_voided',
  'order.cancelled',
] as const;

export const orderEventSchema = z.object({
  ...base,
  type: z.enum(ORDER_EVENT_TYPES),
  orderId: uuidSchema,
  version: z.number().int().positive(),
  lineIds: z.array(uuidSchema).optional(),
  reason: z.string().optional(),
  approvedByName: z.string().nullable().optional(),
  order: orderStateSchema,
  tickets: z.array(ticketStateSchema).optional(),
});

export const ticketEventSchema = z.object({
  ...base,
  type: z.enum(['ticket.bumped', 'ticket.recalled']),
  ticket: ticketStateSchema,
});

export const availabilityEventSchema = z.object({
  ...base,
  type: z.literal('item.availability_set'),
  itemId: uuidSchema,
  isAvailable: z.boolean(),
});

export const devicePairedEventSchema = z.object({
  ...base,
  type: z.literal('device.paired'),
  device: z.object({
    id: uuidSchema,
    name: z.string().min(1).max(80),
    kind: z.enum(['terminal', 'kds']),
    tokenHash: z.string().regex(/^[0-9a-f]{64}$/),
  }),
});

export const pinLockedEventSchema = z.object({
  ...base,
  type: z.literal('pin.locked'),
  membershipId: uuidSchema,
  lockedUntil: iso,
});

export const relayEventSchema = z.discriminatedUnion('type', [
  orderEventSchema,
  ticketEventSchema,
  availabilityEventSchema,
  devicePairedEventSchema,
  pinLockedEventSchema,
]);
export type RelayEventPayload = z.infer<typeof relayEventSchema>;
