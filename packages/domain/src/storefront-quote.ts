import { z } from 'zod';
import { uuidSchema } from './schemas';

/**
 * The storefront's basket and quote (phase 7 slice 4). The guest's browser keeps the basket; the server prices it
 * from the location's menu every time (never from the browser) with `quoteOnlineOrder` in `@tably/pos-core`, and
 * checkout (slice 6) prices it again.
 */

/** At most this many lines in a basket, and of each line (§11). */
export const MAX_BASKET_LINES = 50;
export const MAX_LINE_QUANTITY = 50;
export const MAX_LINE_NOTE = 140;
/** Pickup can be today or the next day (local), and the quote lists at most this many slots. */
export const PICKUP_DAYS = 2;
export const MAX_PICKUP_SLOTS = 48;

export const cartLineSchema = z.strictObject({
  menuItemId: uuidSchema,
  quantity: z.number().int().min(1).max(MAX_LINE_QUANTITY),
  modifierOptionIds: z.array(uuidSchema).max(30).default([]),
  note: z.string().trim().max(MAX_LINE_NOTE).nullish(),
});
export type CartLine = z.infer<typeof cartLineSchema>;

export const quoteRequestSchema = z.strictObject({
  lines: z.array(cartLineSchema).min(1).max(MAX_BASKET_LINES),
  /** A slot the guest chose (`startsAt` of one the last quote listed); the earliest when left out. */
  pickupAt: z.iso.datetime({ offset: true }).nullish(),
});
export type QuoteRequest = z.infer<typeof quoteRequestSchema>;

export const pickupSlotSchema = z.strictObject({
  startsAt: z.string(),
  /** Local date (YYYY-MM-DD) and minutes after local midnight, for labels. */
  date: z.string(),
  minute: z.number().int(),
});
export type PickupSlot = z.infer<typeof pickupSlotSchema>;

export const QUOTE_PROBLEMS = ['ITEM_UNAVAILABLE', 'MODIFIER_RULE'] as const;
export type QuoteProblemCode = (typeof QUOTE_PROBLEMS)[number];

/** The public answer to a quote: priced lines, totals, problems per basket line, pickup slots. */
export const quoteSchema = z.strictObject({
  lines: z.array(
    z.strictObject({
      /** Position in the basket that was sent. */
      index: z.number().int(),
      menuItemId: uuidSchema,
      name: z.string(),
      quantity: z.number().int(),
      unitPriceMinor: z.number().int(),
      modifiers: z.array(
        z.strictObject({
          optionId: uuidSchema,
          name: z.string(),
          priceDeltaMinor: z.number().int(),
        }),
      ),
      note: z.string().nullable(),
      netMinor: z.number().int(),
      taxMinor: z.number().int(),
      grossMinor: z.number().int(),
    }),
  ),
  problems: z.array(
    z.strictObject({
      index: z.number().int(),
      menuItemId: uuidSchema,
      code: z.enum(QUOTE_PROBLEMS),
      message: z.string(),
    }),
  ),
  subtotalMinor: z.number().int(),
  taxMinor: z.number().int(),
  totalMinor: z.number().int(),
  slots: z.array(pickupSlotSchema),
  pickupAt: z.string().nullable(),
  /** The chosen slot was no longer free: `pickupAt` is the earliest one instead. */
  pickupMoved: z.boolean(),
});
export type Quote = z.infer<typeof quoteSchema>;
