import {
  approvalAlertSchema,
  carriedDiscountsSchema,
  deliverySchema,
  givenDiscountSchema,
  keptRateSchema,
  kitchenReprintSchema,
  lineKitchenSchema,
  LINE_STATUSES,
  ORDER_STATUSES,
  ORDER_TYPES,
  orderMoveSchema,
  PAYMENT_CHECK_OUTCOMES,
  uuidSchema,
} from '@tably/domain';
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
  hqAt: iso.nullable().optional(),
});

const approverSchema = z.object({
  membershipId: uuidSchema,
  name: z.string(),
  hqAt: iso.nullable().optional(),
});

const base = {
  occurredAt: iso,
  receivedAt: iso.optional(),
  by: actorSchema,
  approvedBy: approverSchema.nullable().optional(),
};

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
  /** Missing from a Relay older than 0.1.11: what the cloud has stays. */
  voidAskedByName: z.string().nullish(),
  kitchen: lineKitchenSchema.nullish(),
  /** Relays from before complimentary items leave it out. */
  comps: z
    .array(
      z.object({
        quantity: z.number().int().positive(),
        reason: z.string().min(1),
        at: iso,
        byName: z.string().min(1),
        approvedByName: z.string().nullable(),
      }),
    )
    .optional(),
  /** Relays older than 0.1.5 know no discounts and leave these out. */
  alcohol: z.boolean().optional(),
  discount: givenDiscountSchema.nullish(),
  /** Missing from a Relay older than 0.1.11. */
  carried: carriedDiscountsSchema.nullish(),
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
  /** Missing from a Relay older than 0.1.5: the cloud then takes the area the table is in when the order arrives. */
  tableArea: z.string().nullable().optional(),
  covers: z.number().int().min(0),
  note: z.string().nullable(),
  version: z.number().int().positive(),
  currency: z.string().length(3),
  openedAt: iso,
  openedByName: z.string().nullable(),
  openedByMembershipId: uuidSchema.nullable(),
  /** Missing from a Relay older than 0.1.4. */
  billRequestedAt: iso.nullable().optional(),
  closedAt: iso.nullable(),
  discount: givenDiscountSchema.nullish(),
  /** Missing from a Relay older than 0.1.6. */
  customerId: uuidSchema.nullish(),
  /** These are missing from a Relay older than 0.1.11: what the cloud has stays. */
  serverMembershipId: uuidSchema.nullish(),
  serverName: z.string().nullish(),
  splitAt: iso.nullish(),
  mergedInto: z.object({ orderId: uuidSchema, orderNumber: z.number().int() }).nullish(),
  receiptPrintedAt: iso.nullish(),
  receiptPrintId: uuidSchema.nullish(),
  delivery: deliverySchema.nullish(),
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
  bumpedAt: iso.nullish(),
  splitFromId: uuidSchema.nullish(),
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
  'order.comped',
  'order.uncomped',
  'order.discounted',
  'order.undiscounted',
  'order.closed',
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
  /** `order.cancelled` of an online order nobody collected (phase 7 slice 7): the cloud closes it and logs the waste. */
  notCollected: z
    .object({ onlineOrderId: uuidSchema, reason: z.string().min(1).max(200) })
    .optional(),
  /** `order.sent` with an accepted order from the table (phase 8 slice 7). */
  tableRequestId: uuidSchema.optional(),
});

export type OrderEventPayload = z.infer<typeof orderEventSchema>;

/** A table moved, bills joined, items moved, a bill handed over or opened with a PIN. */
export const orderMoveEventSchema = z.object({
  ...base,
  type: z.enum([
    'order.moved',
    'order.merged',
    'order.items_moved',
    'order.handed_over',
    'order.unlocked',
  ]),
  orderId: uuidSchema,
  version: z.number().int().positive(),
  order: orderStateSchema,
  /** The bill the items went to. */
  other: orderStateSchema.optional(),
  tickets: z.array(ticketStateSchema).optional(),
  move: orderMoveSchema,
});
export type OrderMoveEventPayload = z.infer<typeof orderMoveEventSchema>;

/** The first print of a paid receipt. */
export const receiptPrintedEventSchema = z.object({
  ...base,
  type: z.literal('receipt.printed'),
  orderId: uuidSchema,
  printId: uuidSchema,
});

export const ticketEventSchema = z.object({
  ...base,
  type: z.enum(['ticket.bumped', 'ticket.recalled', 'ticket.items_changed']),
  ticket: ticketStateSchema,
  /** Its items as they now are. Missing from a Relay older than 0.1.11, which knows whole tickets only. */
  lines: z.array(z.object({ id: uuidSchema, kitchen: lineKitchenSchema })).optional(),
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

export const paymentRecordSchema = z.object({
  id: uuidSchema,
  kind: z.enum(['payment', 'refund']),
  method: z.enum(['cash', 'card', 'account']),
  /** Guest credit: whose account. */
  customerId: uuidSchema.nullish(),
  amountMinor: z.number().int().positive(),
  tipMinor: minor,
  tenderedMinor: minor.nullable(),
  changeMinor: minor,
  reference: z
    .string()
    .regex(/^[A-Za-z0-9]{1,12}$/)
    .nullable(),
  label: z.string().max(60).nullable(),
  shiftId: uuidSchema.nullable(),
  takenByMembershipId: uuidSchema,
  takenByName: z.string().min(1),
  /** Missing from a Relay older than 0.1.11. */
  toCheck: z.boolean().optional(),
  reason: z.string().nullable(),
  approvedByName: z.string().nullable(),
  createdAt: iso,
});
export type PaymentRecordPayload = z.infer<typeof paymentRecordSchema>;

export const paymentCapturedEventSchema = z.object({
  ...base,
  type: z.literal('payment.captured'),
  orderId: uuidSchema,
  version: z.number().int().positive(),
  order: orderStateSchema,
  payment: paymentRecordSchema.extend({ kind: z.literal('payment') }),
});

/** Somebody confirmed a payment a waiter took, or reported a problem with it. */
export const paymentCheckedEventSchema = z.object({
  ...base,
  type: z.literal('payment.checked'),
  orderId: uuidSchema,
  check: z.object({
    id: uuidSchema,
    paymentId: uuidSchema,
    orderId: uuidSchema,
    outcome: z.enum(PAYMENT_CHECK_OUTCOMES),
    note: z.string().max(200).nullable(),
    byMembershipId: uuidSchema,
    byName: z.string().min(1),
    at: iso,
  }),
});

export const refundIssuedEventSchema = z.object({
  ...base,
  type: z.literal('refund.issued'),
  orderId: uuidSchema,
  version: z.number().int().positive(),
  order: orderStateSchema,
  refund: paymentRecordSchema.extend({
    kind: z.literal('refund'),
    // 0 when only a tip goes back this way (the table checks it).
    amountMinor: minor,
    reason: z.string().min(1),
  }),
  lines: z
    .array(
      z.object({
        orderLineId: uuidSchema,
        quantity: z.number().int().nonnegative(),
        netMinor: minor,
        taxMinor: minor,
        discountMinor: minor.optional(),
      }),
    )
    // None when only a tip goes back this way (the items went back to an account).
    .max(500),
});

export const shiftStateSchema = z.object({
  id: uuidSchema,
  locationId: uuidSchema,
  drawerName: z.string().min(1),
  status: z.enum(['open', 'closed']),
  openingFloatMinor: minor,
  openedByMembershipId: uuidSchema,
  openedByName: z.string().min(1),
  openedAt: iso,
  countedAt: iso.nullable(),
  countedByName: z.string().nullable(),
  expectedMinor: z.number().int().nullable(),
  countedMinor: z.number().int().nullable(),
  differenceMinor: z.number().int().nullable(),
  countDetail: z.record(z.string(), z.number().int()).nullable(),
  closedByName: z.string().nullable(),
  closeApprovedByName: z.string().nullable(),
  closedAt: iso.nullable(),
});
export type ShiftStatePayload = z.infer<typeof shiftStateSchema>;

export const shiftEventSchema = z.object({
  ...base,
  type: z.enum(['shift.opened', 'shift.counted', 'shift.closed']),
  shift: shiftStateSchema,
  hqCloseId: uuidSchema.optional(),
});

export const cashMovedEventSchema = z.object({
  ...base,
  type: z.literal('cash.moved'),
  shift: shiftStateSchema,
  movement: z.object({
    id: uuidSchema,
    kind: z.enum(['in', 'out']),
    amountMinor: z.number().int().positive(),
    reason: z.string().min(1),
    createdByName: z.string().min(1),
    approvedByName: z.string().nullable(),
    createdAt: iso,
  }),
  /** Cash out for an expense, on this category. */
  expense: z.object({ accountId: uuidSchema, note: z.string().max(200).nullable() }).optional(),
  /** Cash in from a guest paying what they owe. */
  credit: z.object({ customerId: uuidSchema }).optional(),
});

export const customerAddedEventSchema = z.object({
  ...base,
  type: z.literal('customer.added'),
  customer: z.object({
    id: uuidSchema,
    name: z.string().min(1).max(80),
    phone: z.string().min(1).max(30),
  }),
});

/** A time entry as the Relay holds it (pos-core `TimeEntryState`; phase 6 slice 3). */
export const timeEntryStateSchema = z.object({
  id: uuidSchema,
  locationId: uuidSchema,
  membershipId: uuidSchema,
  jobRoleId: uuidSchema.nullable(),
  tradingDay: z.iso.date(),
  clockedInAt: iso,
  clockedOutAt: iso.nullable(),
  breaks: z.array(
    z.object({ id: uuidSchema, startedAt: iso, endedAt: iso.nullable(), paid: z.boolean() }),
  ),
});
export type TimeEntryStatePayload = z.infer<typeof timeEntryStateSchema>;

export const timeEventSchema = z.object({
  ...base,
  type: z.enum(['time.clocked_in', 'time.break_started', 'time.break_ended', 'time.clocked_out']),
  entry: timeEntryStateSchema,
});

/** A manager's PIN given on a cut-off tablet that the Relay refused: HQ shows it, nothing else changes. */
export const approvalRefusedEventSchema = z.object({
  ...base,
  type: z.literal('approval.refused'),
  alert: approvalAlertSchema,
});

/** A kitchen ticket printed again. */
export const ticketReprintedEventSchema = z.object({
  ...base,
  type: z.literal('ticket.reprinted'),
  reprint: kitchenReprintSchema,
});

/** The second currency's rate a bill keeps from its first print. */
export const receiptRateKeptEventSchema = z.object({
  ...base,
  type: z.literal('receipt.rate_kept'),
  kept: keptRateSchema,
});

export const relayEventSchema = z.discriminatedUnion('type', [
  orderEventSchema,
  orderMoveEventSchema,
  receiptPrintedEventSchema,
  ticketEventSchema,
  availabilityEventSchema,
  devicePairedEventSchema,
  pinLockedEventSchema,
  paymentCapturedEventSchema,
  paymentCheckedEventSchema,
  refundIssuedEventSchema,
  shiftEventSchema,
  cashMovedEventSchema,
  customerAddedEventSchema,
  timeEventSchema,
  approvalRefusedEventSchema,
  ticketReprintedEventSchema,
  receiptRateKeptEventSchema,
]);
export type RelayEventPayload = z.infer<typeof relayEventSchema>;
