import { z } from 'zod';
import { RECEIPT_TYPES, receiptInputSchema } from './expenses';
import { uuidSchema } from './schemas';

/*
 * Menu photos and the receipt logo. What someone uploads is only read (JPEG, PNG or WebP, at most 5 MB); the API makes
 * the pictures Tably keeps from it (`apps/api/src/photos.ts`).
 */

export const PHOTO_TYPES = RECEIPT_TYPES;
export const photoInputSchema = receiptInputSchema;

/** The large picture fits in this box; the small one fills its own exactly, so every card is the same shape. */
export const PHOTO_FULL = { width: 1200, height: 900 } as const;
export const PHOTO_THUMB = { width: 400, height: 300 } as const;

export const PHOTO_SIZES = ['thumb', 'full'] as const;
export const photoQuerySchema = z.object({ size: z.enum(PHOTO_SIZES).default('thumb') });

export const photoIdSchema = z.object({ photoId: uuidSchema.nullable() });

/** A photo's id is a new one whenever the picture changes, so whoever has it never needs to ask again. */
export const PHOTO_CACHE = 'private, max-age=31536000, immutable';
/** The storefront's: a photo taken off the menu is gone from shared caches within the day. */
export const PUBLIC_PHOTO_CACHE = 'public, max-age=86400';

// ─── Settings > Receipts ─────────────────────────────────────────────────────

export const RECEIPT_FOOTER_MAX = 300;
/** Printed at the bottom when the business has not written its own. */
export const DEFAULT_RECEIPT_FOOTER =
  'Prices are before tax; sales tax is added on top. Thank you!';

export const receiptSettingsSchema = z.object({
  /** Up to a few lines; null = `DEFAULT_RECEIPT_FOOTER`. */
  footer: z.string().nullable(),
  showAddress: z.boolean(),
  showTaxNumber: z.boolean(),
  logoPhotoId: uuidSchema.nullable(),
});
export type ReceiptSettings = z.infer<typeof receiptSettingsSchema>;
export const DEFAULT_RECEIPT_SETTINGS: ReceiptSettings = {
  footer: null,
  showAddress: true,
  showTaxNumber: true,
  logoPhotoId: null,
};

/** A logo for a receipt printer: one bit a dot (1 = black), rows padded to whole bytes, base64. */
export const receiptLogoSchema = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  data: z.string(),
});
export type ReceiptLogo = z.infer<typeof receiptLogoSchema>;

const line = (max: number) => z.string().trim().max(max).nullable();
export const receiptSettingsInputSchema = z.object({
  footer: z
    .string()
    .trim()
    .max(RECEIPT_FOOTER_MAX)
    .transform((s) => s || null)
    .nullable(),
  showAddress: z.boolean(),
  showTaxNumber: z.boolean(),
  /** The business's (also on Settings > Taxes & currency). */
  taxNumber: line(40),
  /** The location's (also on Settings > Locations). */
  addressLine1: line(200),
  city: line(120),
  postcode: line(20),
});
export type ReceiptSettingsInput = z.input<typeof receiptSettingsInputSchema>;

export const receiptSettingsViewSchema = receiptSettingsSchema.extend({
  businessId: uuidSchema,
  businessName: z.string(),
  legalName: z.string().nullable(),
  taxNumber: z.string().nullable(),
  locationId: uuidSchema,
  locationName: z.string(),
  timezone: z.string(),
  addressLine1: z.string().nullable(),
  city: z.string().nullable(),
  postcode: z.string().nullable(),
});
export type ReceiptSettingsView = z.infer<typeof receiptSettingsViewSchema>;
