import { z } from 'zod';
import { ORDER_TYPES } from './order-types';
import { uuidSchema } from './schemas';

const minorSchema = z.number().int();

/*
 * Bills a Relay does not let anybody change (docs/relay-plan.md §8.9): from before its PC was paired again and not compared with
 * Tably yet, or compared and the two do not agree. They can be looked at.
 */

export const HOLD_REASONS = ['compare', 'conflict', 'settled'] as const;
export type HoldReason = (typeof HOLD_REASONS)[number];

/** Error codes of a change that is refused meanwhile. */
export const BILL_NOT_COMPARED = 'BILL_NOT_COMPARED';
export const BILL_CONFLICT = 'BILL_CONFLICT';
/** A manager decided: it stays shut. */
export const BILL_SETTLED = 'BILL_SETTLED';
/** A tablet's queued change that gets one of these waits and is sent again: nothing is lost. */
export const isBillHeld = (code: string): boolean =>
  code === BILL_NOT_COMPARED || code === BILL_CONFLICT;

export const billHoldSchema = z.object({
  why: z.enum(HOLD_REASONS),
  /** For whoever stands at the till. */
  message: z.string(),
});
export type BillHold = z.infer<typeof billHoldSchema>;

/** Where a manager ends a conflict. */
export const SETTLE_IN_HQ = 'A manager settles it in HQ: Devices > Relay sync.';

export const holdMessage = (why: HoldReason): string =>
  why === 'compare'
    ? 'This bill is from before this PC was paired again. It opens as soon as it has been compared with Tably, which needs the internet.'
    : why === 'conflict'
      ? `Tably and this PC do not agree about this bill, so nothing can be paid or changed on it. ${SETTLE_IN_HQ}`
      : "This bill was only on this PC. A manager kept Tably's version in HQ, which does not have it.";

export const holdCode = (why: HoldReason): string =>
  why === 'compare' ? BILL_NOT_COMPARED : why === 'conflict' ? BILL_CONFLICT : BILL_SETTLED;

/** How many bills of the location wait, for the floor. */
export const heldCountSchema = z.object({
  compare: z.number().int(),
  conflict: z.number().int(),
});
export type HeldCount = z.infer<typeof heldCountSchema>;

export const heldBillSchema = z.object({
  orderId: uuidSchema,
  orderNumber: z.number().int(),
  tradingDay: z.string(),
  type: z.enum(ORDER_TYPES),
  tableName: z.string().nullable(),
  openedAt: z.string(),
  why: z.enum(HOLD_REASONS),
  message: z.string(),
  /** Taken on this PC (less what it gave back) and not in Tably. */
  hereMinor: minorSchema,
  /** As Tably has it; null = Tably does not have this bill, or has not been asked yet. */
  tably: z
    .object({
      status: z.enum(['open', 'paid', 'void']),
      totalMinor: minorSchema,
      paidMinor: minorSchema,
    })
    .nullable(),
});
export type HeldBill = z.infer<typeof heldBillSchema>;

export const heldBillsSchema = z.object({
  /** Conflicts first, then the newest. At most 100. */
  bills: z.array(heldBillSchema),
  /** What to know about the cash drawer, when it is concerned too. */
  drawer: z.string().nullable(),
});
export type HeldBills = z.infer<typeof heldBillsSchema>;

/** The drawer's own sentence. */
export const drawerHoldMessage = (why: 'compare' | 'conflict'): string =>
  why === 'compare'
    ? 'The drawer that was open on this PC is being compared with Tably. It shows again once the internet is back.'
    : `This PC or the one before it moved cash that Tably has not booked. ${SETTLE_IN_HQ}`;
