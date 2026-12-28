import { z } from 'zod';
import { uuidSchema } from './schemas';

/**
 * Balance transfers (docs/phase-9-plan.md §5): what one or more accounts hold, moved to another of the same type by one
 * manual entry. `finance:transfer`, business-wide.
 */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');
const cents = z.number().int();

/** Only balance sheet accounts: a transfer never moves profit. */
export const TRANSFER_TYPES = ['asset', 'liability', 'equity'] as const;
export type TransferType = (typeof TRANSFER_TYPES)[number];

export const transferBalancesQuerySchema = z.object({
  /** Default: today. */
  asOf: day.optional(),
  locationId: uuidSchema.optional(),
});

export const transferBalancesSchema = z.object({
  businessId: uuidSchema,
  asOf: day,
  today: day,
  locationId: uuidSchema.nullable(),
  /** The last locked day: a transfer is dated after it. */
  lockedThrough: day.nullable(),
  accounts: z.array(
    z.object({
      id: uuidSchema,
      code: z.string(),
      name: z.string(),
      type: z.enum(TRANSFER_TYPES),
      /** On the account's normal side; below zero = on its other side. */
      balanceMinor: cents,
      todayMinor: cents,
    }),
  ),
});
export type TransferBalances = z.infer<typeof transferBalancesSchema>;

export const transferInputSchema = z.object({
  /** Made by the form: the same transfer sent twice posts once. */
  id: uuidSchema,
  entryDate: day,
  locationId: uuidSchema.nullable().default(null),
  from: z
    .array(
      z.object({
        accountId: uuidSchema,
        /** The balance the person saw. */
        balanceMinor: cents,
        /** How much of it moves, never below zero; an account on its other side moves the other way round. */
        amountMinor: cents.positive(),
      }),
    )
    .min(1, 'Choose what to move')
    .max(50),
  to: z.object({ accountId: uuidSchema, balanceMinor: cents }),
  reason: z.string().trim().min(1, 'Say why').max(200),
});
export type TransferInput = z.infer<typeof transferInputSchema>;

export const transferSchema = z.object({
  id: uuidSchema,
  entryId: uuidSchema,
  ref: z.string(),
});
export type Transfer = z.infer<typeof transferSchema>;
