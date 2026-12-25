import { z } from 'zod';
import { uuidSchema } from './schemas';

/**
 * Month end (phase 5 slice 8): check a month, lock it, export it. Locking a month stops anything posting on or before
 * its last day; a sale that arrives late from a Relay posts on the first open day and says which day it belongs to.
 */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Expected YYYY-MM');
const cents = z.number().int();

export const monthQuerySchema = z.object({ month });
export const lockMonthSchema = z.object({ month });
export const unlockMonthSchema = z.object({ reason: z.string().trim().min(1).max(200) });

/** One thing to look at before locking. Warnings never stop the lock; they are kept with it. */
export const monthCheckSchema = z.object({ key: z.string(), ok: z.boolean(), text: z.string() });
export type MonthCheck = z.infer<typeof monthCheckSchema>;

export const periodLockSchema = z.object({
  id: uuidSchema,
  month,
  lockedByName: z.string(),
  lockedAt: z.string(),
  /** What was still open when it was locked. */
  warnings: z.array(z.string()),
  unlocked: z.object({ byName: z.string(), at: z.string(), reason: z.string() }).nullable(),
});
export type PeriodLock = z.infer<typeof periodLockSchema>;

export const lateEntrySchema = z.object({
  entryId: uuidSchema,
  ref: z.string(),
  description: z.string(),
  locationName: z.string().nullable(),
  /** The day it happened, and the open day it posted on. */
  belongsTo: day,
  postedOn: day,
  /** Net sales of a sale or refund; the entry's total for anything else. */
  amountMinor: cents,
});
export type LateEntry = z.infer<typeof lateEntrySchema>;

export const monthEndSchema = z.object({
  businessId: uuidSchema,
  month,
  from: day,
  to: day,
  /** The last locked day of the business, or null. */
  lockedThrough: day.nullable(),
  /** This month is locked (by itself or by a later month's lock). */
  locked: z.boolean(),
  /** The lock on this month that still stands, when it has its own. */
  lock: periodLockSchema.nullable(),
  /** It is the newest lock, so it can be unlocked. */
  canUnlock: z.boolean(),
  /** Every location is past the month's last trading day. */
  over: z.boolean(),
  checks: z.array(monthCheckSchema),
  late: z.array(lateEntrySchema),
  netSalesMinor: cents,
  grossProfitMinor: cents,
  netProfitMinor: cents,
  entries: z.number().int(),
  fiscalYearStartMonth: z.number().int(),
  /** Every lock of this month, newest first: who locked, who unlocked and why. */
  history: z.array(periodLockSchema),
});
export type MonthEnd = z.infer<typeof monthEndSchema>;

export const exportLineSchema = z.object({
  ref: z.string(),
  entryDate: day,
  lateOf: day.nullable(),
  sourceType: z.string().nullable(),
  description: z.string(),
  locationName: z.string().nullable(),
  code: z.string(),
  accountName: z.string(),
  memo: z.string().nullable(),
  debitMinor: cents,
  creditMinor: cents,
});
export type ExportLine = z.infer<typeof exportLineSchema>;

export const journalExportSchema = z.object({
  businessId: uuidSchema,
  month,
  currency: z.string(),
  lines: z.array(exportLineSchema),
});
export type JournalExport = z.infer<typeof journalExportSchema>;
