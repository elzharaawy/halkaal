import { z } from 'zod';
import { uuidSchema } from './schemas';

/**
 * Manual journal entries (phase 5 slice 5). A request is typed in HQ (`finance:manage`), saved as a draft or
 * submitted, and posts at once, whatever the amount. A posted one is never edited: changing it
 * (`finance:edit_posted`) posts the opposite entry and a corrected one, deleting it (`finance:delete_posted`) the
 * opposite only; both are requests too (`kind` reversal, `cancels`). `pending` is left from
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

/** How a posted entry was taken out of the books. */
export const CANCEL_KINDS = ['change', 'delete'] as const;
export type CancelKind = (typeof CANCEL_KINDS)[number];
export const CANCEL_LABEL: Record<CancelKind, string> = { change: 'Changed', delete: 'Deleted' };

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

const manualEntryFields = z.object({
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
});
const reversesLater = (v: { entryDate: string; autoReverseOn?: string | null }) =>
  !v.autoReverseOn || v.autoReverseOn > v.entryDate;
const REVERSES_LATER = {
  message: 'The reversal must come after the entry date',
  path: ['autoReverseOn'],
};

/** Forms that make a manual entry of their own (null = typed as a journal). */
export const MANUAL_FORMS = ['transfer'] as const;
export type ManualForm = (typeof MANUAL_FORMS)[number];

export const manualEntryInputSchema = manualEntryFields
  /** false = keep as a draft; true = post. */
  .extend({ submit: z.boolean() })
  .refine(reversesLater, REVERSES_LATER);
export type ManualEntryInput = z.infer<typeof manualEntryInputSchema>;

const cancelReason = z.string().trim().min(1, 'Say why').max(200);

/** Delete a posted entry: the opposite posts on the entry's own day, or a later one. */
export const deleteEntrySchema = z.object({ reason: cancelReason, entryDate: day.optional() });
export type DeleteEntry = z.infer<typeof deleteEntrySchema>;

/** Change a posted entry: the opposite (on the entry's own day, or `reverseOn`) and the corrected entry. */
export const changeEntrySchema = z.object({
  reason: cancelReason,
  reverseOn: day.optional(),
  entry: manualEntryFields.refine(reversesLater, REVERSES_LATER),
});
export type ChangeEntry = z.infer<typeof changeEntrySchema>;

export const cancelledEntrySchema = z.object({
  /** The entry changed or deleted. */
  entryId: uuidSchema,
  oppositeId: uuidSchema,
  /** The opposite of its automatic reversal, when it had one. */
  autoOppositeId: uuidSchema.nullable(),
  /** The corrected entry of a change. */
  correctedId: uuidSchema.nullable(),
});
export type CancelledEntry = z.infer<typeof cancelledEntrySchema>;

export const rejectManualEntrySchema = z.object({ reason: z.string().trim().min(1).max(200) });

export const manualEntrySchema = z.object({
  id: uuidSchema,
  businessId: uuidSchema,
  kind: z.enum(MANUAL_ENTRY_KINDS),
  form: z.enum(MANUAL_FORMS).nullable(),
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
  /** A reversal that changed or deleted the entry it reverses; `autoReversal` is then the opposite of that one's. */
  cancels: z.enum(CANCEL_KINDS).nullable(),
  /** The entry this one was posted in place of. */
  corrects: z.object({ id: uuidSchema, ref: z.string() }).nullable(),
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
