import { z } from 'zod';
import { formatMinor } from './money';
import { uuidSchema } from './schemas';

/** Closing a drawer from HQ (docs/phase-10-plan.md, part 3): what is asked, and what became of it. */

const cents = z.number().int();

/** How long the Relay has to answer before HQ stops asking it. */
export const HQ_CLOSE_VALID_MS = 5 * 60_000;

/** HQ sends what the person saw, so a drawer that changed meanwhile is never closed on old figures. */
export const hqCloseSchema = z.object({
  /** Made by the form: the same closing sent twice closes once. */
  id: uuidSchema,
  countedMinor: z.number().int().min(0).max(100_000_000),
  seen: z.object({ expectedMinor: cents, countedMinor: cents.nullable() }),
  reason: z.string().trim().min(3, 'Say why it is closed from here').max(200),
});
export type HqClose = z.infer<typeof hqCloseSchema>;

export const HQ_CLOSE_STATUSES = ['waiting', 'done', 'refused', 'expired'] as const;
export type HqCloseStatus = (typeof HQ_CLOSE_STATUSES)[number];

/** A closing asked for in HQ, and what became of it. */
export const hqCloseViewSchema = z.object({
  id: uuidSchema,
  shiftId: uuidSchema,
  status: z.enum(HQ_CLOSE_STATUSES),
  /** Why the Relay did not do it. */
  detail: z.string().nullable(),
  /** The Relay was given it: without its answer nobody knows yet whether the drawer is closed. */
  handedOver: z.boolean(),
  countedMinor: cents,
  differenceMinor: cents,
  reason: z.string(),
  byName: z.string(),
  createdAt: z.string(),
});
export type HqCloseView = z.infer<typeof hqCloseViewSchema>;

/** Handed to the Relay with the answer to a batch; done once, by id. */
export const hqCloseCommandSchema = z.object({
  id: uuidSchema,
  shiftId: uuidSchema,
  countedMinor: cents,
  seen: hqCloseSchema.shape.seen,
  reason: z.string(),
  by: z.object({ membershipId: uuidSchema, name: z.string() }),
});
export type HqCloseCommand = z.infer<typeof hqCloseCommandSchema>;

/** The Relay's word on one it did not do. One it did comes up as the event that closed the drawer. */
export const hqCloseResultSchema = z.object({
  id: uuidSchema,
  status: z.enum(['done', 'refused']),
  detail: z.string().max(300).nullable(),
});
export type HqCloseResult = z.infer<typeof hqCloseResultSchema>;

/** Why a drawer is not closed on what HQ saw; the cloud and the Relay answer the same. */
export const drawerChangedMessage = (
  seen: HqClose['seen'],
  now: { expectedMinor: number; countedMinor: number | null },
): string =>
  now.countedMinor !== seen.countedMinor
    ? now.countedMinor === null
      ? 'The count of this drawer changed meanwhile. Look at it again.'
      : `The drawer was counted on the till meanwhile: ${formatMinor(now.countedMinor)}. Look at it again.`
    : `Cash moved meanwhile: the drawer should hold ${formatMinor(now.expectedMinor)} now, not ${formatMinor(seen.expectedMinor)}. Count it again.`;
