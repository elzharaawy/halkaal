import { z } from 'zod';
import { uuidSchema } from './schemas';

/**
 * The business's own stock categories (docs/phase-8-plan.md §5): "Dry goods", "Meats". They only group: the item's type
 * (food, beverage, packaging) decides the accounts, so adding, renaming, moving or archiving posts nothing.
 */

export const MAX_STOCK_CATEGORY_NAME = 40;
export const STOCK_CATEGORY_CHANGES = [
  'added',
  'renamed',
  'archived',
  'restored',
  'items_moved',
] as const;
export type StockCategoryChangeKind = (typeof STOCK_CATEGORY_CHANGES)[number];

const nameSchema = z
  .string()
  .trim()
  .min(1, 'Type a name')
  .max(MAX_STOCK_CATEGORY_NAME)
  .transform((n) => n.replace(/\s+/g, ' '));

export const stockCategoryInputSchema = z.object({ name: nameSchema });
export const stockCategoryUpdateSchema = z
  .object({ name: nameSchema.optional(), isActive: z.boolean().optional() })
  .refine((b) => b.name !== undefined || b.isActive !== undefined, 'Nothing to change');
export const moveCategoryItemsSchema = z.object({
  /** Where its items go; null = no category. */
  toCategoryId: uuidSchema.nullable(),
  /** Then archive it, in the same step. */
  archive: z.boolean().optional(),
});

export const stockCategoryRowSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  isActive: z.boolean(),
  /** Items in use. */
  items: z.number().int(),
  /** Archived items still in it. */
  archivedItems: z.number().int(),
  /** Of all its items, archived ones too. */
  valueMinor: z.number().int(),
  /** Of the items in use: what moves when they are moved. */
  activeValueMinor: z.number().int(),
});
export type StockCategoryRow = z.infer<typeof stockCategoryRowSchema>;

export const stockCategoryChangeSchema = z.object({
  id: uuidSchema,
  categoryId: uuidSchema,
  kind: z.enum(STOCK_CATEGORY_CHANGES),
  /** The name before; for moved items where they were. */
  before: z.string().nullable(),
  /** The name after; for moved items where they went (null = no category). */
  after: z.string().nullable(),
  items: z.number().int(),
  byName: z.string(),
  at: z.string(),
});
export type StockCategoryChange = z.infer<typeof stockCategoryChangeSchema>;

export const stockCategoriesSchema = z.object({
  businessId: uuidSchema,
  /** The one venue the values are of; null = every venue of the business. */
  locationId: uuidSchema.nullable(),
  categories: z.array(stockCategoryRowSchema),
  /** Items in no category. */
  none: stockCategoryRowSchema.omit({ id: true, name: true, isActive: true }),
  /** The stock list's own total, added up without categories: theirs must equal it. */
  stockValueMinor: z.number().int(),
  changes: z.array(stockCategoryChangeSchema),
});
export type StockCategories = z.infer<typeof stockCategoriesSchema>;

export const stockCategoryQuerySchema = z.object({ locationId: uuidSchema.optional() });

/** What a history row says, name by name ("Meats renamed to Meat and fish"). */
export function stockCategoryChangeText(c: StockCategoryChange): string {
  switch (c.kind) {
    case 'added':
      return `${c.after} added`;
    case 'renamed':
      return `${c.before} renamed to ${c.after}`;
    case 'archived':
      return `${c.before} archived`;
    case 'restored':
      return `${c.after} restored`;
    case 'items_moved':
      return `${c.items} ${c.items === 1 ? 'item' : 'items'} moved from ${c.before} to ${c.after ?? 'No category'}`;
  }
}
