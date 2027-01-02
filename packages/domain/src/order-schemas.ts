import { z } from 'zod';
import { floorDrawerSchema } from './cash-control';
import { deliveryInputSchema, deliverySchema } from './delivery';
import { carriedDiscountsSchema, givenDiscountSchema } from './discounts';
import { billHoldSchema, heldCountSchema } from './held-bills';
import { lineKitchenSchema, stationNumbersSchema } from './kitchen-states';
import { ORDER_TYPES } from './order-types';
import { approvalSchema, paymentSchema, reasonSchema } from './payments';
import { uuidSchema } from './schemas';

export const ORDER_STATUSES = ['open', 'paid', 'void'] as const;
export const LINE_STATUSES = ['pending', 'sent', 'void'] as const;
export const TICKET_STATUSES = ['new', 'done'] as const;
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

const tableNameSchema = z.string().trim().min(1, 'Give the table a name or number').max(40);
const areaNameSchema = z.string().trim().min(1, 'Give the area a name').max(60);
const seatsSchema = z.number().int().min(1).max(50, 'A table has 1 to 50 seats');
/** 0-100 % of the area's floor. */
const positionSchema = z.number().int().min(0).max(100);

export const diningTableInputSchema = z.object({
  name: tableNameSchema,
  area: areaNameSchema.default('Main'),
  seats: seatsSchema.default(2),
  /** Left out: the first free spot of the area. */
  posX: positionSchema.optional(),
  posY: positionSchema.optional(),
});

/** Only what is sent changes (no defaults here: moving a table must not reset its area). */
export const diningTableUpdateSchema = z.object({
  name: tableNameSchema.optional(),
  area: areaNameSchema.optional(),
  seats: seatsSchema.optional(),
  posX: positionSchema.optional(),
  posY: positionSchema.optional(),
  /** False removes it from the floor; refused while it has an open order. */
  isActive: z.boolean().optional(),
});

/** How a location's tablets hear of a change made in HQ: straight away, or through its Relay. */
export const venueLinkSchema = z.enum(['cloud', 'relay', 'relay_offline']);
export type VenueLink = z.infer<typeof venueLinkSchema>;

/** How an area is drawn on the floor plan (docs/design/15 kitchen and terminal). */
export const ROOM_BACKGROUNDS = [
  'plain',
  'bar',
  'dining',
  'pods',
  'private',
  'garden',
  'terrace',
] as const;
export type RoomBackground = (typeof ROOM_BACKGROUNDS)[number];
export const ROOM_BACKGROUND_LABELS: Record<RoomBackground, string> = {
  plain: 'Plain',
  bar: 'Bar counter',
  dining: 'Banquettes and main dining',
  pods: 'Four pods around a service station',
  private: 'Private dining with side tables',
  garden: 'Garden with umbrellas',
  terrace: 'Terrace with railing',
};
export const ROOM_DESCRIPTION_MAX = 60;

/** An area that was given a look. The others are plain and have no row. */
export const floorRoomSchema = z.object({
  area: z.string(),
  /** Any word: a tablet or a Relay that does not know a newer one draws the room plain. */
  background: z.string(),
  description: z.string(),
});
export type FloorRoom = z.infer<typeof floorRoomSchema>;

export const floorRoomInputSchema = z.object({
  area: areaNameSchema,
  background: z.enum(ROOM_BACKGROUNDS),
  description: z
    .string()
    .trim()
    .max(ROOM_DESCRIPTION_MAX, `Use up to ${ROOM_DESCRIPTION_MAX} characters`)
    .default(''),
});

/** The tables HQ manages at one location. */
export const tablePlanSchema = z.object({
  rooms: z.array(floorRoomSchema),
  tables: z.array(
    diningTableSchema.extend({
      /** Its open order's number: such a table cannot be removed. */
      openOrderNumber: z.number().int().nullable(),
    }),
  ),
  link: venueLinkSchema,
});
export type TablePlan = z.infer<typeof tablePlanSchema>;

/** A new area comes with its first tables, named prefix + number ("P1", "P2"). */
export const areaInputSchema = z.object({
  name: areaNameSchema,
  tables: z.number().int().min(1).max(30, 'Add up to 30 tables at a time'),
  seats: seatsSchema.default(4),
  prefix: z.string().trim().max(10).default(''),
});
export const areaRenameSchema = z.object({ from: areaNameSchema, to: areaNameSchema });
/** `moveTo`: keep the tables, in that area; null removes them. */
export const areaRemoveSchema = z.object({
  area: areaNameSchema,
  moveTo: areaNameSchema.nullable(),
});

interface Spot {
  posX: number;
  posY: number;
}
/** Free places on an area's floor for `n` more tables, left to right, clear of the ones already there. */
export function freeSpots(taken: readonly Spot[], n: number): Spot[] {
  const used = [...taken];
  const out: Spot[] = [];
  const clear = (s: Spot, gapX: number, gapY: number) =>
    !used.some((u) => Math.abs(u.posX - s.posX) < gapX && Math.abs(u.posY - s.posY) < gapY);
  for (let i = 0; i < n; i++) {
    let spot: Spot | undefined;
    // A crowded floor gets a tighter grid rather than two tables on one spot.
    for (const [gapX, gapY] of [
      [18, 30],
      [10, 14],
      [4, 6],
    ] as const) {
      for (let posY = 8; posY <= 80 && !spot; posY += gapY)
        for (let posX = 10; posX <= 90 && !spot; posX += gapX)
          if (clear({ posX, posY }, gapX, gapY)) spot = { posX, posY };
      if (spot) break;
    }
    spot ??= { posX: 50, posY: 40 };
    used.push(spot);
    out.push(spot);
  }
  return out;
}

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
      /** Whose table it is now (missing from an older Relay). */
      serverMembershipId: uuidSchema.nullish(),
      serverName: z.string().nullish(),
      allSent: z.boolean(),
      billRequestedAt: z.string().nullable().optional(),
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

/**
 * Part of a line given free (complimentary): neither a void (it was made and served) nor a discount. It is charged
 * nothing, so it carries no tax; its ingredients still leave stock. Taking it back removes the record.
 */
export const lineCompSchema = z.object({
  /** How many of the line are free. */
  quantity: z.number().int().positive(),
  reason: z.string(),
  at: z.string(),
  byName: z.string(),
  /** The manager whose PIN approved it, when the person giving it could not. */
  approvedByName: z.string().nullable(),
});
export type LineComp = z.infer<typeof lineCompSchema>;

type Compable = { quantity: number; comps?: readonly LineComp[] | null | undefined };
/** How many of a line are free. */
export const compedQuantity = (line: Compable): number =>
  (line.comps ?? []).reduce((n, c) => n + c.quantity, 0);
/** How many of a line the customer pays for. */
export const chargedQuantity = (line: Compable): number => line.quantity - compedQuantity(line);

export const orderLineSchema = z.object({
  id: uuidSchema,
  menuItemId: uuidSchema.nullable(),
  name: z.string(),
  quantity: z.number().int(),
  /** Per unit, modifiers included, before tax. */
  unitPriceMinor: minorSchema,
  taxRatePpm: z.number().int(),
  /** Line total before tax: unit price x the quantity charged for (not what was given free). */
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
  voidedByName: z.string().nullable(),
  voidApprovedByName: z.string().nullable(),
  /** The kitchen screen that could not make it: its request took the place of a manager's PIN. */
  voidAskedByName: z.string().nullish(),
  /** How far the kitchen is with it, and whether it was served (missing from an older Relay). */
  kitchen: lineKitchenSchema.nullish(),
  /** What was given free of this line (missing on orders kept from before it existed). */
  comps: z.array(lineCompSchema).optional(),
  /** From a category marked as alcohol: discounts leave it out unless they say otherwise. */
  alcohol: z.boolean().optional(),
  /** Its own discount, and all it has off before tax: that and its share of the bill's. `netMinor` is after both. */
  discount: givenDiscountSchema.nullish(),
  /** Discounts it brought from another bill (missing on orders kept from before it existed). */
  carried: carriedDiscountsSchema.nullish(),
  discountMinor: minorSchema.optional(),
  billDiscountMinor: minorSchema.optional(),
  /** How many of this line have been refunded (closed bills). */
  refundedQuantity: z.number().int(),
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
  /** Whose bill it is now: who opened it, until it was handed over (missing from an older Relay, like the next three). */
  serverMembershipId: uuidSchema.nullish(),
  serverName: z.string().nullish(),
  /** A tablet is splitting the bill: nothing is moved off or onto it meanwhile. */
  splitAt: z.string().nullish(),
  /** Its items went to this bill; it is closed as `void` and has none left. */
  mergedInto: z.object({ orderId: uuidSchema, orderNumber: z.number().int() }).nullish(),
  /** The first print of its paid receipt. */
  receiptPrintedAt: z.string().nullish(),
  /** The guests asked for the bill (missing on orders kept from before it existed). */
  billRequestedAt: z.string().nullable().optional(),
  closedAt: z.string().nullable(),
  /** The discount on the whole bill (missing on orders kept from before it existed, like the amounts below). */
  discount: givenDiscountSchema.nullish(),
  /** The customer whose bill it is, when staff said so. */
  customerId: uuidSchema.nullish(),
  customerName: z.string().nullish(),
  /** Who a delivery goes to; null once their details were deleted. In lists without phone and address. */
  delivery: deliverySchema.nullish(),
  lines: z.array(orderLineSchema),
  /** Everything off, items' and the bill's, before tax. `subtotalMinor` is after it: see `menuSubtotal`. */
  discountMinor: minorSchema.optional(),
  /** Of the non-void lines: before tax, tax, and what the customer pays. */
  subtotalMinor: minorSchema,
  taxMinor: minorSchema,
  totalMinor: minorSchema,
  pendingCount: z.number().int(),
  payments: z.array(paymentSchema),
  /** Taken so far, and what is still to pay (total - paid). */
  paidMinor: minorSchema,
  /** Tips given with the payments (on top of the bill). */
  tipsMinor: minorSchema,
  /** Given back by refunds: bill amounts, and tips. */
  refundedMinor: minorSchema,
  refundedTipsMinor: minorSchema,
  balanceMinor: minorSchema,
  /** On a Relay only: nothing can be changed or paid on it now, and why. */
  hold: billHoldSchema.nullish(),
});
export type Order = z.infer<typeof orderSchema>;

/** What the items come to before discounts and tax: the "Subtotal" a guest reads. */
export const menuSubtotal = (o: Pick<Order, 'subtotalMinor' | 'discountMinor'>): number =>
  o.subtotalMinor + (o.discountMinor ?? 0);

export const createOrderSchema = z.object({
  /** Made by a tablet that opens the order while its Relay is out of reach (UUIDv7); the Relay keeps it. */
  id: uuidSchema.optional(),
  locationId: uuidSchema,
  /** A delivery needs its details first: it is placed in one go (`placeOrderSchema`). */
  type: z.enum(['dine_in', 'takeaway']).default('dine_in'),
  tableId: uuidSchema.nullish(),
  covers: z.number().int().min(1).max(100).default(1),
  note: z.string().trim().max(200).nullish(),
});

export const updateOrderSchema = z.object({
  version: z.number().int().optional(),
  covers: z.number().int().min(1).max(100).optional(),
  note: z.string().trim().max(200).nullable().optional(),
  /** The guests asked for the bill. Adding an item takes it back. */
  billRequested: z.boolean().optional(),
  /** Split bill was opened on a tablet, or left again. */
  split: z.boolean().optional(),
  /** Whose bill it is; null takes the name off. */
  customerId: uuidSchema.nullable().optional(),
  /** Another address, phone number or name for an open delivery. */
  delivery: deliveryInputSchema.optional(),
});

export const addLineSchema = z.object({
  /** Made by the tablet, like the order id, so a line added offline keeps its id when it is sent. */
  lineId: uuidSchema.optional(),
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

/** Give items, or the whole bill (no `lines`), free. The whole bill closes at once: there is nothing to pay. */
export const compOrderSchema = z.object({
  version: z.number().int().optional(),
  lines: z
    .array(z.object({ lineId: uuidSchema, quantity: z.number().int().min(1).max(999) }))
    .min(1)
    .max(200)
    .optional(),
  reason: reasonSchema,
  approval: approvalSchema.optional(),
});
export type CompRequest = z.infer<typeof compOrderSchema>;
/** Charge for a line again. */
export const uncompLineSchema = z.object({ version: z.number().int().optional() });
/** Close a bill with nothing left to pay (what is left was given free). */
export const closeFreeSchema = z.object({ version: z.number().int().optional() });

export const sendOrderSchema = z.object({ version: z.number().int().optional() });

export const sendResultSchema = z.object({
  order: orderSchema,
  ticketIds: z.array(uuidSchema),
});

export const floorSchema = z.object({
  tables: z.array(floorTableSchema),
  /** How the areas are drawn (missing from an older Relay: all plain). */
  rooms: z.array(floorRoomSchema).optional(),
  /** Open orders that are not at a table: takeaways, and deliveries without their phone number and address. */
  takeaways: z.array(orderSchema),
  /** The open cash drawer: one from an earlier trading day stops new orders. Missing from an older Relay. */
  drawer: floorDrawerSchema.nullish(),
  /** Payments waiting to be checked, for somebody who may (`payments:confirm`). */
  paymentsToCheck: z.number().int().nullish(),
  /** Bills this Relay does not let anybody change (`held-bills.ts`). Missing in the cloud and on an older Relay. */
  heldBills: heldCountSchema.nullish(),
});
export type Floor = z.infer<typeof floorSchema>;

// ─── kitchen display ────────────────────────────────────────────────────────

/** A line as the kitchen sees it: no prices, modifiers by name. */
export const kitchenLineSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  quantity: z.number().int(),
  course: z.number().int(),
  seat: z.number().int().nullable(),
  note: z.string().nullable(),
  modifiers: z.array(z.string()),
  /** `void` lines were cancelled after the ticket went out: show them struck through. */
  status: z.enum(LINE_STATUSES),
  /** Missing from an older Relay: then only whole tickets are bumped. */
  kitchen: lineKitchenSchema.nullish(),
});
export type KitchenLine = z.infer<typeof kitchenLineSchema>;

/** One ticket: the lines of one send for one station. */
export const kitchenTicketSchema = z.object({
  id: uuidSchema,
  orderId: uuidSchema,
  orderNumber: z.number().int(),
  orderType: z.enum(ORDER_TYPES),
  tableName: z.string().nullable(),
  serverName: z.string().nullable(),
  stationId: uuidSchema.nullable(),
  status: z.enum(TICKET_STATUSES),
  sentAt: z.string(),
  /** When its last item became ready; null while something is left to make. */
  doneAt: z.string().nullable(),
  /** When the kitchen took it off its screen (missing from an older Relay). */
  bumpedAt: z.string().nullable().optional(),
  lines: z.array(kitchenLineSchema),
  /** A delivery: the guest's first name. Never their phone number or address. */
  deliveryName: z.string().nullish(),
  /** An online order (pay at pickup): the guest's first name and the pickup time at the location ("18:45"). */
  online: z
    .object({ guestName: z.string(), pickupAt: z.string(), pickupLabel: z.string() })
    .nullable()
    .default(null),
});
export type KitchenTicket = z.infer<typeof kitchenTicketSchema>;

/** Everything the kitchen display shows: open tickets oldest first, stations, today's pace. */
export const kitchenBoardSchema = z.object({
  /** The server's clock, which every time below is of (missing from an older Relay, like the other optional parts). */
  now: z.string().optional(),
  location: z.object({
    id: uuidSchema,
    name: z.string(),
    businessName: z.string(),
    timezone: z.string().optional(),
  }),
  /** Course 1 is courseNames[0]. */
  courseNames: z.array(z.string()),
  stations: z.array(z.object({ id: uuidSchema, name: z.string() })),
  /** With something left to make. */
  tickets: z.array(kitchenTicketSchema),
  /**
   * Finished, and not bumped, served or voided yet. Apart from the others, so that a screen from before this shows them
   * nowhere instead of as new.
   */
  toBump: z.array(kitchenTicketSchema).optional(),
  /** Those of both lists that are from an earlier trading day: shown apart, and in none of today's numbers. */
  olderTicketIds: z.array(uuidSchema).optional(),
  /** Tickets finished this trading day, and their average time from send to ready in seconds. */
  doneToday: z.number().int(),
  averageTicketSeconds: z.number().int().nullable(),
  /** The start page (missing from an older Relay). */
  numbers: z.array(stationNumbersSchema).optional(),
});
export type KitchenBoard = z.infer<typeof kitchenBoardSchema>;

/** A menu item the kitchen can mark sold out ("86") at its location. */
export const kitchenItemSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  categoryName: z.string(),
  isAvailable: z.boolean(),
});
export type KitchenItem = z.infer<typeof kitchenItemSchema>;

export const kitchenItemAvailabilitySchema = z.object({ isAvailable: z.boolean() });

/** What a location sells and what is sold out there (HQ > Item availability). */
export const itemAvailabilitySchema = z.object({
  items: z.array(
    kitchenItemSchema.extend({
      /** Offered on the storefront when available. */
      online: z.boolean(),
      /** When it last sold out or came back; null = never. */
      changedAt: z.string().nullable(),
    }),
  ),
  link: venueLinkSchema,
});
export type ItemAvailability = z.infer<typeof itemAvailabilitySchema>;

/** Minutes after which a ticket is late (amber) and over target (red) on the kitchen display. */
export const KITCHEN_WARN_MINUTES = 10;
export const KITCHEN_LATE_MINUTES = 15;
