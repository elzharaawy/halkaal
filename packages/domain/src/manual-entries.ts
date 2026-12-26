import { z } from 'zod';
import { uuidSchema } from './schemas';

/**
 * Manual journal entries (phase 5 slice 5). A request is typed in HQ (`finance:manage`), saved as a draft or
 * submitted, and posts at once, whatever the amount. Reversing a manual entry is a request too. `pending` is left from
 * the time when entries over $500 waited for a second person: nothing becomes pending any more, and those still
 * waiting post only when somebody with `finance:approve` approves them.
 */

export const MANUAL_ENTRY_STATUSES = [
  'draft',
  'pending',
  'posted',
  'rejected',
  'withdrawn',
] as const;
export type ManualEntryStatus = (typeof MANUAL_ENTRY_STATUSES)[number];

export const MANUAL_ENTRY_KINDS = ['entry', 'reversal'] as const;
export type ManualEntryKind = (typeof MANUAL_ENTRY_KINDS)[number];

export const MANUAL_STATUS_LABEL: Record<ManualEntryStatus, string> = {
  draft: 'Draft',
  pending: 'Waiting for approval',
  posted: 'Posted',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
};

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');
const cents = z.number().int().min(0).max(1_000_000_000_00);

export const manualLineSchema = z.object({
  accountId: uuidSchema,
  debitMinor: cents,
  creditMinor: cents,
  memo: z.string().trim().max(200).nullish(),
});
export type ManualLineInput = z.infer<typeof manualLineSchema>;

export const manualEntryInputSchema = z
  .object({
    entryDate: day,
    /** The entry's description in the journal ("Accrual · December rent"). */
    description: z.string().trim().min(1).max(120),
    /** Why, for the auditor. */
    note: z.string().trim().max(1000).nullish(),
    /** null = the whole business. */
    locationId: uuidSchema.nullish(),
    /** Post the reversal on this day too (accruals). */
    autoReverseOn: day.nullish(),
    lines: z.array(manualLineSchema).min(1).max(50),
    /** false = keep as a draft; true = post. */
    submit: z.boolean(),
  })
  .refine((v) => !v.autoReverseOn || v.autoReverseOn > v.entryDate, {
    message: 'The reversal must come after the entry date',
    path: ['autoReverseOn'],
  });
export type ManualEntryInput = z.infer<typeof manualEntryInputSchema>;

export const reverseEntrySchema = z.object({
  entryDate: day,
  reason: z.string().trim().min(1).max(200),
});

export const rejectManualEntrySchema = z.object({ reason: z.string().trim().min(1).max(200) });

export const manualEntrySchema = z.object({
  id: uuidSchema,
  businessId: uuidSchema,
  kind: z.enum(MANUAL_ENTRY_KINDS),
  status: z.enum(MANUAL_ENTRY_STATUSES),
  entryDate: day,
  description: z.string(),
  note: z.string().nullable(),
  locationId: uuidSchema.nullable(),
  locationName: z.string().nullable(),
  autoReverseOn: day.nullable(),
  lines: z.array(
    manualLineSchema.extend({
      code: z.string(),
      name: z.string(),
      isSystem: z.boolean(),
      memo: z.string().nullable(),
    }),
  ),
  debitMinor: z.number().int(),
  creditMinor: z.number().int(),
  requestedByName: z.string(),
  requestedAt: z.string(),
  submittedAt: z.string().nullable(),
  decidedByName: z.string().nullable(),
  decidedAt: z.string().nullable(),
  rejectReason: z.string().nullable(),
  /** The entry it posted, and for a reversal the entry it reverses. */
  entry: z.object({ id: uuidSchema, ref: z.string() }).nullable(),
  autoReversal: z.object({ id: uuidSchema, ref: z.string() }).nullable(),
  reverses: z.object({ id: uuidSchema, ref: z.string() }).nullable(),
  /** For the member asking: may they approve or reject it (finance:approve, while it waits)? */
  canDecide: z.boolean(),
  /** May they edit, submit or withdraw it (finance:manage, while a draft or waiting)? */
  canEdit: z.boolean(),
  /** The last locked day of the business: an entry dated on or before it cannot post (null = every period open). */
  lockedThrough: day.nullable(),
});
export type ManualEntry = z.infer<typeof manualEntrySchema>;

export const manualEntryListSchema = z.object({
  businessId: uuidSchema,
  entries: z.array(manualEntrySchema),
});
export type ManualEntryList = z.infer<typeof manualEntryListSchema>;

export const manualEntryQuerySchema = z.object({
  status: z.enum(MANUAL_ENTRY_STATUSES).optional(),
});
