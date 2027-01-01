import { z } from 'zod';
import { maybeOrderType, ORDER_TYPES } from './order-types';
import { PAYMENT_CHECK_OUTCOMES, paymentCheckStateSchema } from './payment-checks';
import { PAYMENT_METHODS } from './payments';
import { uuidSchema } from './schemas';
import { cashMovementSchema } from './shifts';
import { dayLabel } from './statements';

/*
 * Cash control (docs/phase-10-plan.md, part 3): the cashier screen on the till, a drawer left open from an earlier trading
 * day, closing a drawer from HQ, and checking the payments waiters took. One open drawer per location, as before.
 */

/** Relays before it have no cashier screen, no check of payments, and cannot be asked to close a drawer. */
export const CASH_CONTROL_RELAY_VERSION = '0.1.11';

const cents = z.number().int();

// ─── a drawer from an earlier trading day ───────────────────────────────────

/** The open drawer as the floor needs it: the trading day it was opened on, and the moment that day ends. */
export const floorDrawerSchema = z.object({
  day: z.string(),
  /** From this moment on no new order starts until the drawer is closed. */
  until: z.string(),
  /** By the server's clock, when it answered: no new order starts now. */
  old: z.boolean(),
});
export type FloorDrawer = z.infer<typeof floorDrawerSchema>;
export type DrawerDay = Omit<FloorDrawer, 'old'>;

export const isOldDrawer = (drawer: DrawerDay | null | undefined, now: Date): boolean =>
  !!drawer && now.getTime() >= Date.parse(drawer.until);

export const floorDrawer = (drawer: DrawerDay | null, now: Date): FloorDrawer | null =>
  drawer && { ...drawer, old: isOldDrawer(drawer, now) };

/** What the tills say while it is open; the same words when a new order is refused. */
export const oldDrawerMessage = (day: string): string =>
  `The cash drawer from ${dayLabel(day)} is still open. Count and close it before new orders are taken. Open bills can still be changed and paid.`;

/** The same on a tablet cut off from its Relay: nobody can close the drawer now, so orders are taken. */
export const oldDrawerOfflineMessage = (day: string): string =>
  `The cash drawer from ${dayLabel(day)} is still open. New orders are taken while the Relay cannot be reached. Count and close the drawer when it is back.`;

// ─── checking payments ──────────────────────────────────────────────────────

/** A note on what is wrong is needed; the till makes the id, so one tap sent twice counts once. */
export const checkPaymentSchema = z
  .object({
    id: uuidSchema,
    outcome: z.enum(PAYMENT_CHECK_OUTCOMES),
    note: z.string().trim().max(200).default(''),
  })
  .refine((c) => c.outcome === 'confirmed' || c.note.length > 0, {
    message: 'Say what is wrong',
    path: ['note'],
  });
export type CheckPayment = z.input<typeof checkPaymentSchema>;

/** One nobody confirmed leaves the till's list after this long; HQ's payments list keeps saying so. */
export const PAYMENT_CHECK_DAYS = 31;

export const PAYMENT_PROBLEMS = [
  'The money is not in the drawer',
  'Not on the card machine',
  'Wrong amount',
  'Wrong way of paying',
] as const;

/** A payment on the "to check" list. */
export const paymentToCheckSchema = z.object({
  id: uuidSchema,
  orderId: uuidSchema,
  orderNumber: z.number().int(),
  tableName: z.string().nullable(),
  orderType: maybeOrderType,
  method: z.enum(PAYMENT_METHODS),
  amountMinor: cents,
  tipMinor: cents,
  reference: z.string().nullable(),
  label: z.string().nullable(),
  takenByName: z.string(),
  /** Taken by the person who asks: somebody else checks it. */
  own: z.boolean(),
  createdAt: z.string(),
  check: paymentCheckStateSchema,
});
export type PaymentToCheck = z.infer<typeof paymentToCheckSchema>;

export const paymentsToCheckSchema = z.object({
  /** Nobody has looked yet, or somebody reported a problem that is not settled; oldest first. */
  payments: z.array(paymentToCheckSchema),
  /** The location asks for it now. Off, what was taken before still waits. */
  on: z.boolean(),
});
export type PaymentsToCheck = z.infer<typeof paymentsToCheckSchema>;

// ─── the cashier screen ─────────────────────────────────────────────────────

export const cashierQuerySchema = z.object({
  /** Somebody pressed Show. Left out, no total leaves the server. */
  totals: z.enum(['1']).optional(),
});

/** Null while hidden. */
const hiddenCents = cents.nullable();

export const cashierBillSchema = z.object({
  orderId: uuidSchema,
  orderNumber: z.number().int(),
  type: z.enum(ORDER_TYPES),
  tableName: z.string().nullable(),
  waiterName: z.string().nullable(),
  covers: z.number().int(),
  openedAt: z.string(),
  billRequestedAt: z.string().nullable(),
  totalMinor: cents,
  paidMinor: cents,
  balanceMinor: cents,
});
export type CashierBill = z.infer<typeof cashierBillSchema>;

export const cashierScreenSchema = z.object({
  /** The totals are in this answer. */
  shown: z.boolean(),
  shift: z
    .object({
      id: uuidSchema,
      drawerName: z.string(),
      openedAt: z.string(),
      openedByName: z.string(),
      openingFloatMinor: cents,
      day: z.string(),
      /** Opened on an earlier trading day: no new orders until it is closed. */
      old: z.boolean(),
      countedAt: z.string().nullable(),
      countedByName: z.string().nullable(),
    })
    .nullable(),
  /** Since the drawer was opened, as on its X report. */
  payments: z.array(
    z.object({
      method: z.enum(PAYMENT_METHODS),
      count: z.number().int(),
      amountMinor: hiddenCents,
      tipMinor: hiddenCents,
    }),
  ),
  refunds: z.array(
    z.object({
      method: z.enum(PAYMENT_METHODS),
      count: z.number().int(),
      amountMinor: hiddenCents,
    }),
  ),
  movements: z.array(cashMovementSchema),
  unpaid: z.array(cashierBillSchema),
  totals: z
    .object({
      /** Payments and tips, less what was refunded: the lines of the list added up. */
      takenMinor: cents,
      tipsMinor: cents,
      refundedMinor: cents,
      paidInMinor: cents,
      paidOutMinor: cents,
      /** What the drawer should hold. */
      expectedMinor: cents,
      unpaidMinor: cents,
    })
    .nullable(),
});
export type CashierScreen = z.infer<typeof cashierScreenSchema>;
