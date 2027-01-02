import { z } from 'zod';
import { hqCloseViewSchema } from './hq-close';
import { approvalSchema, PAYMENT_METHODS } from './payments';
import { uuidSchema } from './schemas';

/**
 * Cash drawer shifts: open with a float, record cash in and out, close with a counted amount.
 * Expected cash = float + cash taken (amount and tip) - cash refunded + paid in - paid out.
 */

/** US notes and coins for counting the drawer (design: close shift), in cents. */
export const DENOMINATIONS = [
  { minor: 10_000, label: '$100' },
  { minor: 5_000, label: '$50' },
  { minor: 2_000, label: '$20' },
  { minor: 1_000, label: '$10' },
  { minor: 500, label: '$5' },
  { minor: 100, label: '$1' },
  { minor: 25, label: '25¢' },
  { minor: 10, label: '10¢' },
  { minor: 5, label: '5¢' },
  { minor: 1, label: '1¢' },
] as const;

/** A count outside this needs a manager to confirm before the shift closes. */
export const CASH_TOLERANCE_MINOR = 500;

const amountSchema = z.number().int().min(0).max(100_000_000);

/** Pieces per denomination, keyed by the denomination in cents ("2000": 9). */
export const drawerCountSchema = z.record(
  z.string().regex(/^\d+$/),
  z.number().int().min(0).max(100_000),
);
export type DrawerCount = z.infer<typeof drawerCountSchema>;

export const countTotal = (count: DrawerCount): number =>
  Object.entries(count).reduce((s, [minor, n]) => s + Number(minor) * n, 0);

export const cashMovementSchema = z.object({
  id: uuidSchema,
  kind: z.enum(['in', 'out']),
  amountMinor: z.number().int(),
  reason: z.string(),
  createdByName: z.string(),
  approvedByName: z.string().nullable(),
  createdAt: z.string(),
});
export type CashMovement = z.infer<typeof cashMovementSchema>;

export const shiftSchema = z.object({
  id: uuidSchema,
  locationId: uuidSchema,
  drawerName: z.string(),
  status: z.enum(['open', 'closed']),
  openedAt: z.string(),
  openedByName: z.string(),
  openingFloatMinor: z.number().int(),
  /**
   * Cash taken for bills, cash tips, cash given back by refunds, and what the drawer should hold.
   * Blind count: null while the shift is open and its count has not been submitted.
   */
  cashSalesMinor: z.number().int().nullable(),
  cashTipsMinor: z.number().int().nullable(),
  cashRefundsMinor: z.number().int().nullable(),
  paidInMinor: z.number().int(),
  paidOutMinor: z.number().int(),
  movements: z.array(cashMovementSchema),
  expectedMinor: z.number().int().nullable(),
  /** When the blind count was submitted; after it no cash moves and the shift can close. */
  countedAt: z.string().nullable(),
  countedByName: z.string().nullable(),
  countedMinor: z.number().int().nullable(),
  /** Pieces counted per denomination. */
  countDetail: drawerCountSchema.nullable(),
  /** Counted - expected: negative is short, positive is over. */
  differenceMinor: z.number().int().nullable(),
  closedAt: z.string().nullable(),
  closedByName: z.string().nullable(),
  closeApprovedByName: z.string().nullable(),
});
export type Shift = z.infer<typeof shiftSchema>;

export const openShiftSchema = z.object({
  openingFloatMinor: amountSchema,
  drawerName: z.string().trim().min(1).max(40).optional(),
});

export const cashMovementInputSchema = z
  .object({
    kind: z.enum(['in', 'out']),
    amountMinor: z.number().int().min(1).max(100_000_000),
    /** What it was for. With a category it may be left empty. */
    reason: z.string().trim().max(200).default(''),
    /** Made by the tablet: the same cash sent twice moves once. */
    id: uuidSchema.optional(),
    /** Cash out: the expense category it was spent on (see `drawerExpenseCategorySchema`); without one, "Paid outs". */
    accountId: uuidSchema.optional(),
    /** Cash in: the customer paying off their guest credit. The server writes the reason; it is no cash from the safe. */
    customerId: uuidSchema.optional(),
    /** Cash out needs shifts:manage, or a manager's PIN. */
    approval: approvalSchema.optional(),
  })
  .refine((m) => m.accountId || m.customerId || m.reason, {
    message: 'Say what the cash is for',
    path: ['reason'],
  })
  .refine((m) => !m.customerId || (m.kind === 'in' && m.id !== undefined), {
    message: 'Guest credit is paid with cash in, once per id',
    path: ['customerId'],
  })
  .refine((m) => !m.accountId || m.kind === 'out', {
    message: 'Only cash out is an expense',
    path: ['accountId'],
  });

export type CashMovementInput = z.infer<typeof cashMovementInputSchema>;

/** An expense category the drawer can pay. */
export const drawerExpenseCategorySchema = z.object({ id: uuidSchema, name: z.string() });
export type DrawerExpenseCategory = z.infer<typeof drawerExpenseCategorySchema>;
export const drawerExpenseCategoriesSchema = z.object({
  categories: z.array(drawerExpenseCategorySchema),
});

/** What the drawer lists for an expense: "Expense: Cleaning and supplies · mop heads". */
export const cashExpenseReason = (category: string, note: string) =>
  `Expense: ${category}${note ? ` · ${note}` : ''}`;

/** What the drawer lists for a debt paid in cash: whose it is stays out of the drawer's records. */
export const CREDIT_PAID_REASON = 'Guest credit paid';

export const countShiftSchema = z.object({
  count: drawerCountSchema,
  /** A recount (the expected cash has been seen) needs shifts:manage, or a manager's PIN. */
  approval: approvalSchema.optional(),
});

/** Close with the submitted count. */
export const closeShiftSchema = z.object({
  /** Needed when the count is outside the tolerance and the closer may not confirm it. */
  approval: approvalSchema.optional(),
});

/** The answer to a blind count: only now is the expected amount shown. Also `countResult(shift)`. */
export const countResultSchema = z.object({
  countedMinor: z.number().int(),
  expectedMinor: z.number().int(),
  differenceMinor: z.number().int(),
  /** Outside the tolerance: a manager must confirm before the shift closes. */
  needsApproval: z.boolean(),
});
export type CountResult = z.infer<typeof countResultSchema>;

/** The submitted count of a shift as a CountResult, or null before the count. */
export function countResult(shift: Shift): CountResult | null {
  if (shift.countedMinor === null || shift.expectedMinor === null || shift.differenceMinor === null)
    return null;
  return {
    countedMinor: shift.countedMinor,
    expectedMinor: shift.expectedMinor,
    differenceMinor: shift.differenceMinor,
    needsApproval: Math.abs(shift.differenceMinor) > CASH_TOLERANCE_MINOR,
  };
}

/**
 * Sales added up: bills paid (net, tax per rate, gross), tips, payments and refunds by method. The X / Z report
 * and the sales report (phase 5) both use it, through pos-core `salesTotals`.
 */
export const salesTotalsSchema = z.object({
  orders: z.number().int(),
  covers: z.number().int(),
  /** Taken off those bills by discounts, before tax: not in the sales. Missing from before there were any. */
  discountsMinor: z.number().int().optional(),
  /** Bills paid: before tax, tax (per rate), and with tax. */
  netSalesMinor: z.number().int(),
  taxMinor: z.number().int(),
  taxes: z.array(z.object({ ratePpm: z.number().int(), taxMinor: z.number().int() })),
  grossSalesMinor: z.number().int(),
  tipsMinor: z.number().int(),
  payments: z.array(
    z.object({
      method: z.enum(PAYMENT_METHODS),
      count: z.number().int(),
      amountMinor: z.number().int(),
      tipMinor: z.number().int(),
    }),
  ),
  refunds: z.object({
    count: z.number().int(),
    /** Given back: before tax, tax, tips, and in total. */
    netMinor: z.number().int(),
    taxMinor: z.number().int(),
    /** The discount on what was given back: no longer given. */
    discountMinor: z.number().int().optional(),
    tipMinor: z.number().int(),
    amountMinor: z.number().int(),
    byMethod: z.array(
      z.object({
        method: z.enum(PAYMENT_METHODS),
        count: z.number().int(),
        amountMinor: z.number().int(),
      }),
    ),
  }),
});
export type SalesTotals = z.infer<typeof salesTotalsSchema>;

/** X report (shift still open) or Z report (closed): what happened during the shift. */
export const shiftReportSchema = z.object({
  kind: z.enum(['X', 'Z']),
  businessName: z.string(),
  locationName: z.string(),
  timezone: z.string(),
  from: z.string(),
  to: z.string(),
  shift: shiftSchema,
  ...salesTotalsSchema.shape,
  voids: z.object({
    count: z.number().int(),
    amountMinor: z.number().int(),
    lines: z.array(
      z.object({
        name: z.string(),
        quantity: z.number().int(),
        amountMinor: z.number().int(),
        reason: z.string().nullable(),
        approvedByName: z.string().nullable(),
        /** The kitchen screen that could not make it. */
        askedByName: z.string().nullish(),
      }),
    ),
  }),
  /** Discounts on the bills paid during the shift, before tax. */
  discounts: z
    .array(
      z.object({
        name: z.string(),
        /** The item, or null for the whole bill. */
        item: z.string().nullable(),
        amountMinor: z.number().int(),
        byName: z.string(),
        approvedByName: z.string().nullable(),
      }),
    )
    .optional(),
  /** Given free on the bills closed during the shift, at menu price before tax (not in the sales). */
  comps: z.object({
    count: z.number().int(),
    amountMinor: z.number().int(),
    lines: z.array(
      z.object({
        name: z.string(),
        quantity: z.number().int(),
        amountMinor: z.number().int(),
        reason: z.string(),
        approvedByName: z.string().nullable(),
      }),
    ),
  }),
});
export type ShiftReport = z.infer<typeof shiftReportSchema>;

// ─── Live shifts (HQ) ────────────────────────────────────────────────────────

export const SHIFTS_PAGE_SIZE = 50;
const shiftDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');
export const liveShiftsQuerySchema = z.object({
  from: shiftDay,
  to: shiftDay,
  locationId: uuidSchema.optional(),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(SHIFTS_PAGE_SIZE),
});

export const pastShiftSchema = z.object({
  id: uuidSchema,
  locationName: z.string(),
  timezone: z.string(),
  drawerName: z.string(),
  openedAt: z.string(),
  openedByName: z.string(),
  closedAt: z.string(),
  closedByName: z.string().nullable(),
  /** The manager who confirmed a difference outside the tolerance. */
  closeApprovedByName: z.string().nullable(),
  openingFloatMinor: z.number().int(),
  cashSalesMinor: z.number().int(),
  expectedMinor: z.number().int(),
  countedMinor: z.number().int(),
  /** Counted - expected: negative is short, positive is over. */
  differenceMinor: z.number().int(),
  /** Closed in HQ, not on the till: why. */
  hqReason: z.string().nullable(),
});
export type PastShift = z.infer<typeof pastShiftSchema>;

export const liveShiftsSchema = z.object({
  /** Every venue asked for, with its open drawer if it has one. */
  venues: z.array(
    z.object({
      id: uuidSchema,
      name: z.string(),
      timezone: z.string(),
      /** At a Relay location the drawer arrives through the Relay, so it is as old as its last contact. */
      link: z.enum(['cloud', 'relay', 'relay_offline']),
      shift: shiftSchema.nullable(),
      /** The trading day the open drawer belongs to; `old`: an earlier one, so the tills take no new orders. */
      day: z.string().nullable(),
      old: z.boolean(),
      /** The latest closing asked for here, while the drawer is still open: the location's Relay has the last word. */
      closing: hqCloseViewSchema.nullable(),
    }),
  ),
  /** Closed on the trading days asked for, newest first. */
  past: z.array(pastShiftSchema),
  total: z.number().int(),
  offset: z.number().int(),
  limit: z.number().int(),
  /** Of every shift of those days: what drawers were over, and short (positive), in all. */
  overMinor: z.number().int(),
  shortMinor: z.number().int(),
});
export type LiveShifts = z.infer<typeof liveShiftsSchema>;
