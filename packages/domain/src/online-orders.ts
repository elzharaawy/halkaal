import { z } from 'zod';
import { orderLineModifierSchema } from './order-schemas';
import { approvalSchema } from './payments';
import { uuidSchema } from './schemas';
import { cartLineSchema, MAX_BASKET_LINES } from './storefront-quote';

/**
 * Online orders, pay at pickup (phase 7 slice 6, plan §0). The guest checks out with a name and phone number; staff
 * accept the order (it becomes a takeaway POS order, sent to the kitchen) or reject it; one nobody accepts in time
 * expires. Payment is taken at the till like any order.
 */

export const ONLINE_ORDER_STATUSES = [
  'pending',
  'accepted',
  'rejected',
  'expired',
  /** Accepted, then never collected or paid: staff closed it with a reason. */
  'not_collected',
] as const;
export type OnlineOrderStatus = (typeof ONLINE_ORDER_STATUSES)[number];

/** Staff have this long to accept an order before it expires. */
export const ONLINE_ORDER_ACCEPT_MINUTES = 10;
/** At most this many open online orders (waiting, or accepted and not yet paid) per phone number and location. */
export const MAX_OPEN_ORDERS_PER_PHONE = 2;
/**
 * Online orders one phone number may place at one location in 24 hours, whatever happened to them (slice 9): stops
 * one number filling the queue from many addresses, each order rejected or expired in turn.
 */
export const MAX_ORDERS_PER_PHONE_PER_DAY = 6;

/**
 * Guests' names, phone numbers and notes are kept this many days after the order, then replaced (plan §12, the
 * retention job): the order, its lines, payments and the books stay as they were.
 */
export const GUEST_DATA_RETENTION_DAYS = 90;
/** What the storefront tells a guest about their details (checkout and the order page). */
export const GUEST_PRIVACY_NOTICE =
  `Your name, phone number, e-mail address and notes are used only for this order: the restaurant sees them to prepare and hand it ` +
  `over. They are deleted ${GUEST_DATA_RETENTION_DAYS} days after you order; the order's amounts are kept for the ` +
  `restaurant's accounts.`;
/**
 * The consent wording next to the optional e-mail field at checkout (slice 9): what the guest agrees to by typing an
 * address. Nothing else is ever sent to it.
 */
export const GUEST_EMAIL_CONSENT =
  `Optional. If you add your e-mail, we send you two e-mails about this order only: when the restaurant accepts it ` +
  `and when it is ready. No marketing. The address is deleted ${GUEST_DATA_RETENTION_DAYS} days after you order.`;
export const MAX_GUEST_EMAIL = 254;
/** What an online order shows for the guest once their details are gone. */
export const ANONYMOUS_GUEST = 'Guest';
/** The POS order's note once the guest's details are gone (it named the guest, their phone and note). */
export const ANONYMOUS_GUEST_NOTE = 'Online order';
/** The pause switch: minutes to pause online orders for. */
export const ONLINE_PAUSE_CHOICES = [15, 30, 60] as const;
export const MAX_GUEST_NAME = 60;
export const MAX_ORDER_NOTE = 200;
export const MAX_REJECT_REASON = 200;

/**
 * A phone number as stored and compared: `+` and digits. Ten digits are a US number (+1 added); otherwise an
 * international number with its `+` (8 to 15 digits). Spaces, dots, dashes and brackets are ignored. Null when it is
 * not a phone number.
 */
export function normalizePhone(raw: string): string | null {
  const trimmed = raw.trim();
  if (!/^\+?[\d\s().-]+$/.test(trimmed)) return null;
  const digits = trimmed.replace(/\D/g, '');
  if (trimmed.startsWith('+'))
    return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return null;
}

/** "(212) 555-0100" for a US number, else the stored form. */
export function phoneLabel(phone: string): string {
  const us = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(phone);
  return us ? `(${us[1]}) ${us[2]}-${us[3]}` : phone;
}

/** The same for a number kept as staff typed it (a delivery's). */
export const typedPhoneLabel = (phone: string): string =>
  phoneLabel(normalizePhone(phone) ?? phone);

export const onlineCheckoutSchema = z.strictObject({
  /** Made by the browser once per checkout: a retry or a double click with it gives back the same order. */
  idempotencyKey: uuidSchema,
  lines: z.array(cartLineSchema).min(1).max(MAX_BASKET_LINES),
  /** A slot from the last quote (`startsAt`). */
  pickupAt: z.iso.datetime({ offset: true }),
  name: z.string().trim().min(1).max(MAX_GUEST_NAME),
  phone: z
    .string()
    .max(30)
    .refine((p) => normalizePhone(p) !== null, 'Type a phone number like (212) 555-0100'),
  note: z.string().trim().max(MAX_ORDER_NOTE).nullish(),
  /** Optional (slice 9): e-mail me when it is accepted and when it is ready (`GUEST_EMAIL_CONSENT`). */
  email: z
    .string()
    .trim()
    .max(MAX_GUEST_EMAIL)
    .pipe(z.email('Type an e-mail address like name@example.com'))
    .nullish(),
  /** The storefront's "are you a person" token (Cloudflare Turnstile; `FAKE_HUMAN_TOKEN` in development and tests). */
  humanToken: z.string().min(1).max(2048).optional(),
});
export type OnlineCheckout = z.infer<typeof onlineCheckoutSchema>;

/** What the fake human check passes (development and tests; refused in production). */
export const FAKE_HUMAN_TOKEN = 'fake-human-passed';

const publicLineSchema = z.strictObject({
  name: z.string(),
  quantity: z.number().int(),
  modifiers: z.array(z.string()),
  note: z.string().nullable(),
  grossMinor: z.number().int(),
});

/** What the guest's status page shows: nothing of the business but its storefront's public name and phone. */
export const publicOnlineOrderSchema = z.strictObject({
  status: z.enum(ONLINE_ORDER_STATUSES),
  /** The POS order number once accepted. */
  number: z.number().int().nullable(),
  /** Paid at the till. */
  paid: z.boolean(),
  guestName: z.string(),
  pickupAt: z.string(),
  expiresAt: z.string(),
  createdAt: z.string(),
  rejectReason: z.string().nullable(),
  lines: z.array(publicLineSchema),
  subtotalMinor: z.number().int(),
  taxMinor: z.number().int(),
  totalMinor: z.number().int(),
  storefront: z.strictObject({
    slug: z.string(),
    name: z.string(),
    locationName: z.string(),
    phone: z.string().nullable(),
    timezone: z.string(),
  }),
});
export type PublicOnlineOrder = z.infer<typeof publicOnlineOrderSchema>;

export const onlineCheckoutResultSchema = z.strictObject({
  /** The status page's secret: shown once to this guest, only its hash is stored. */
  token: z.string(),
  order: publicOnlineOrderSchema,
});
export type OnlineCheckoutResult = z.infer<typeof onlineCheckoutResultSchema>;

/** The keys a public online order may have (tests compare answers against these). */
export const PUBLIC_ONLINE_ORDER_KEYS = Object.keys(publicOnlineOrderSchema.shape);

/** An online order as staff see it (HQ, terminal). */
export const onlineOrderSchema = z.object({
  id: uuidSchema,
  status: z.enum(ONLINE_ORDER_STATUSES),
  orderId: uuidSchema.nullable(),
  number: z.number().int().nullable(),
  paid: z.boolean(),
  guestName: z.string(),
  guestPhone: z.string(),
  note: z.string().nullable(),
  pickupAt: z.string(),
  expiresAt: z.string(),
  createdAt: z.string(),
  decidedAt: z.string().nullable(),
  decidedByName: z.string().nullable(),
  rejectReason: z.string().nullable(),
  /** Closed as not collected: when, by whom, approved by (a manager's PIN) and why. */
  closedAt: z.string().nullable(),
  closedByName: z.string().nullable(),
  closedApprovedByName: z.string().nullable(),
  closedReason: z.string().nullable(),
  lines: z.array(publicLineSchema),
  subtotalMinor: z.number().int(),
  taxMinor: z.number().int(),
  totalMinor: z.number().int(),
});
export type OnlineOrder = z.infer<typeof onlineOrderSchema>;

export const onlineOrdersListSchema = z.object({
  orders: z.array(onlineOrderSchema),
  /** Online orders are paused until then (null: taking orders). */
  pausedUntil: z.string().nullable(),
  /** The location has a published storefront. */
  storefront: z.boolean(),
});
export type OnlineOrdersList = z.infer<typeof onlineOrdersListSchema>;

export const rejectOnlineOrderSchema = z.object({
  reason: z.string().trim().min(1).max(MAX_REJECT_REASON),
});
/** Close an accepted, unpaid online order nobody collected: `orders:void`, or a manager's PIN. */
export const notCollectedSchema = z.object({
  reason: z.string().trim().min(1).max(MAX_REJECT_REASON),
  approval: approvalSchema.optional(),
});
export type NotCollected = z.infer<typeof notCollectedSchema>;

export const notCollectedResultSchema = z.object({
  onlineOrder: onlineOrderSchema,
  /**
   * The food that was made, logged as waste at the average cost (none before inventory went live). Null at a Relay
   * location: the cloud logs it when the Relay's change arrives.
   */
  waste: z.object({ items: z.number().int(), valueMinor: z.number().int() }).nullable(),
});
export type NotCollectedResult = z.infer<typeof notCollectedResultSchema>;

export const onlinePauseSchema = z.object({
  /** 0 resumes. */
  minutes: z.union([z.literal(0), z.literal(15), z.literal(30), z.literal(60)]),
});

/** A status label for staff and guests. */
export function onlineStatusLabel(o: Pick<OnlineOrder, 'status' | 'paid'>): string {
  if (o.status === 'accepted') return o.paid ? 'Paid' : 'Accepted';
  return {
    pending: 'Waiting',
    rejected: 'Rejected',
    expired: 'Expired',
    not_collected: 'Not collected',
  }[o.status];
}

// ─── Relay locations (slice 7) ───────────────────────────────────────────────

/**
 * At a Relay location the Relay makes the POS order (one writer per location), but the cloud decides: staff accept on
 * the terminal, the Relay claims the order in the cloud with the id its POS order will have (signed
 * `POST /relay/online-orders/:id/accept`), and only then makes it. The same id sent again is the same claim, so a lost
 * answer or a restart never makes two; an order already decided or expired is refused.
 */
export const relayOnlineActorSchema = z.object({
  membershipId: uuidSchema,
  name: z.string().min(1).max(200),
});
export const relayOnlineAcceptSchema = z.object({
  /** The id the Relay's POS order will have. */
  orderId: uuidSchema,
  by: relayOnlineActorSchema,
});
export const relayOnlineRejectSchema = rejectOnlineOrderSchema.extend({
  by: relayOnlineActorSchema,
});

/** A line as priced at checkout, with what the Relay's POS order needs (tax rate, station, revenue account). */
export const relayOnlineLineSchema = z.object({
  menuItemId: uuidSchema,
  name: z.string(),
  quantity: z.number().int().positive(),
  unitPriceMinor: z.number().int(),
  taxRatePpm: z.number().int(),
  revenueAccountId: uuidSchema.nullable(),
  stationId: uuidSchema.nullable(),
  note: z.string().nullable(),
  modifiers: z.array(orderLineModifierSchema),
});
export type RelayOnlineLine = z.infer<typeof relayOnlineLineSchema>;

export const relayOnlineAcceptedSchema = z.object({
  onlineOrder: onlineOrderSchema,
  lines: z.array(relayOnlineLineSchema),
});
export type RelayOnlineAccepted = z.infer<typeof relayOnlineAcceptedSchema>;
