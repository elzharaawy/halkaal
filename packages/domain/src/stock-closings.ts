import { z } from 'zod';
import { STORAGE_PLACE_KINDS } from './storage-places';
import { uuidSchema } from './schemas';

/**
 * Daily closing (docs/phase-8-plan.md §8): every place of a venue counted at the end of a trading day. A closing is a regular
 * stock count that belongs to a day, one per place and day.
 */

/** How far back a missed day can still be closed. */
export const CLOSING_DAYS_BACK = 31;
/** The days listed under the day shown. */
export const CLOSING_RECENT_DAYS = 14;

const daySchema = z.iso.date();

export const startClosingSchema = z.object({ placeId: uuidSchema, day: daySchema });
export const closingsQuerySchema = z.object({ day: daySchema.optional() });
export const startedClosingSchema = z.object({
  id: uuidSchema,
  status: z.enum(['open', 'counted', 'posted']),
});

/** The venue's Relay may still hold sales the cloud has not seen. */
export const salesMissingSchema = z.object({
  lastSeenAt: z.string().nullable(),
  /** Changes waiting on the Relay as of its last word. */
  queue: z.number().int(),
  /** Events set aside in HQ that somebody has to look at. */
  held: z.number().int(),
});
export type SalesMissing = z.infer<typeof salesMissingSchema>;

export const closingPlaceSchema = z.object({
  placeId: uuidSchema,
  name: z.string(),
  kind: z.enum(STORAGE_PLACE_KINDS),
  stations: z.array(z.string()),
  /** Counted every day: a kitchen, a station's place, or where sales without a station take from. */
  everyDay: z.boolean(),
  closing: z
    .object({
      id: uuidSchema,
      status: z.enum(['open', 'counted', 'posted']),
      countedBy: z.array(z.string()),
      submittedAt: z.string().nullable(),
      postedByName: z.string().nullable(),
      postedAt: z.string().nullable(),
      /** What posting booked (a loss is negative); null until posted. */
      differenceMinor: z.number().int().nullable(),
      salesMayBeMissing: z.boolean(),
    })
    .nullable(),
  /** Why a closing of this day cannot be started here. */
  refusal: z
    .object({ code: z.string(), message: z.string(), countId: uuidSchema.nullable() })
    .nullable(),
});
export type ClosingPlace = z.infer<typeof closingPlaceSchema>;

export const closingsSchema = z.object({
  locationId: uuidSchema,
  /** The venue's trading day now. */
  today: daySchema,
  day: daySchema,
  places: z.array(closingPlaceSchema),
  recent: z.array(
    z.object({
      day: daySchema,
      /** Of the places counted every day. */
      posted: z.number().int(),
      of: z.number().int(),
      /** Every closing posted for the day, also of other places. */
      differenceMinor: z.number().int(),
    }),
  ),
  salesMissing: salesMissingSchema.nullable(),
});
export type Closings = z.infer<typeof closingsSchema>;
