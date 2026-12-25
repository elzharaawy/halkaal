import { z } from 'zod';
import { priceMinorSchema } from './menu-schemas';
import { uuidSchema } from './schemas';

export const MAX_BULK_ITEMS = 500;

/** A change with what it replaces, as the person saw it: if that is no longer so, nothing is saved. */
const change = <T extends z.ZodType>(value: T) => z.object({ from: value, to: value });

export const bulkMenuItemSchema = z.object({
  itemId: uuidSchema,
  basePriceMinor: change(priceMinorSchema).optional(),
  taxCategoryId: change(uuidSchema).optional(),
  stationId: change(uuidSchema.nullable()).optional(),
  locations: z
    .array(
      z.object({
        locationId: uuidSchema,
        /** Null: the item's standard price. */
        priceMinor: change(priceMinorSchema.nullable()).optional(),
        isAvailable: change(z.boolean()).optional(),
      }),
    )
    .max(500)
    .refine((v) => new Set(v.map((l) => l.locationId)).size === v.length, 'A location comes once')
    .optional(),
});
export type BulkMenuItem = z.infer<typeof bulkMenuItemSchema>;

/** Many menu items changed at once: all of it is saved, or none. */
export const bulkMenuEditSchema = z.object({
  items: z
    .array(bulkMenuItemSchema)
    .min(1)
    .max(MAX_BULK_ITEMS)
    .refine((v) => new Set(v.map((i) => i.itemId)).size === v.length, 'An item comes once'),
});
export type BulkMenuEdit = z.infer<typeof bulkMenuEditSchema>;

export const bulkMenuResultSchema = z.object({ items: z.number().int() });
