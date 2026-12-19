import { z } from 'zod';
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
  /** Cash taken for bills, cash tips, cash given back by refunds. */
  cashSalesMinor: z.number().int(),
  cashTipsMinor: z.number().int(),
  cashRefundsMinor: z.number().int(),
  paidInMinor: z.number().int(),
  paidOutMinor: z.number().int(),
  movements: z.array(cashMovementSchema),
  expectedMinor: z.number().int(),
  countedMinor: z.number().int().nullable(),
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

export const cashMovementInputSchema = z.object({
  kind: z.enum(['in', 'out']),
  amountMinor: z.number().int().min(1).max(100_000_000),
  reason: z.string().trim().min(1).max(200),
  /** Cash out needs shifts:manage, or a manager's PIN. */
  approval: approvalSchema.optional(),
});

export const countShiftSchema = z.object({ count: drawerCountSchema });

export const closeShiftSchema = z.object({
  count: drawerCountSchema,
  /** Needed when the count is outside the tolerance and the closer may not confirm it. */
  approval: approvalSchema.optional(),
});

/** The answer to a blind count: only now is the expected amount shown. */
export const countResultSchema = z.object({
  countedMinor: z.number().int(),
  expectedMinor: z.number().int(),
  differenceMinor: z.number().int(),
  /** Outside the tolerance: a manager must confirm before the shift closes. */
  needsApproval: z.boolean(),
});
export type CountResult = z.infer<typeof countResultSchema>;

/** X report (shift still open) or Z report (closed): what happened during the shift. */
export const shiftReportSchema = z.object({
  kind: z.enum(['X', 'Z']),
  businessName: z.string(),
  locationName: z.string(),
  timezone: z.string(),
  from: z.string(),
  to: z.string(),
  shift: shiftSchema,
  orders: z.number().int(),
  covers: z.number().int(),
  /** Bills paid during the shift: before tax, tax (per rate), and with tax. */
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
      }),
    ),
  }),
});
export type ShiftReport = z.infer<typeof shiftReportSchema>;
