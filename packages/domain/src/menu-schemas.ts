import { z } from 'zod';
import { posDiscountsSchema } from './discounts';
import { uuidSchema } from './schemas';

/**
 * Menu schemas. Prices are integer minor units (cents) and are before tax: sales tax is added on top.
 * Tax rates are parts per million (88_750 = 8.875%).
 */

const MAX_PRICE_MINOR = 10_000_000; // 100,000.00 in a 2-digit currency: a sanity cap, not a business rule
export const priceMinorSchema = z.number().int().min(0).max(MAX_PRICE_MINOR);
const deltaMinorSchema = z.number().int().min(-MAX_PRICE_MINOR).max(MAX_PRICE_MINOR);
const nameSchema = z.string().trim().min(1).max(120);
const sortSchema = z.number().int().min(0).max(100_000);

export const taxCategorySchema = z.object({
  id: uuidSchema,
  name: z.string(),
  ratePpm: z.number().int(),
  isActive: z.boolean(),
});
export type TaxCategory = z.infer<typeof taxCategorySchema>;
export const taxCategoryInputSchema = z.object({
  name: nameSchema,
  ratePpm: z.number().int().min(0).max(1_000_000),
  isActive: z.boolean().optional(),
});

export const stationSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  sortOrder: z.number().int(),
  isActive: z.boolean(),
});
export type Station = z.infer<typeof stationSchema>;
export const stationInputSchema = z.object({
  name: nameSchema,
  sortOrder: sortSchema.optional(),
  isActive: z.boolean().optional(),
});

export const menuCategorySchema = z.object({
  id: uuidSchema,
  name: z.string(),
  sortOrder: z.number().int(),
  revenueAccountId: uuidSchema.nullable(),
  /** Discounts leave it out unless they say otherwise. */
  isAlcohol: z.boolean(),
  isActive: z.boolean(),
});
export type MenuCategory = z.infer<typeof menuCategorySchema>;
export const menuCategoryInputSchema = z.object({
  name: nameSchema,
  sortOrder: sortSchema.optional(),
  revenueAccountId: uuidSchema.nullish(),
  isAlcohol: z.boolean().optional(),
  isActive: z.boolean().optional(),
});

/** An account a menu category can post its sales to. */
export const revenueAccountOptionSchema = z.object({
  id: uuidSchema,
  code: z.string(),
  name: z.string(),
});
export type RevenueAccountOption = z.infer<typeof revenueAccountOptionSchema>;

/** Where a category without an account of its own sells to: 4000 Food sales. */
export const DEFAULT_SALES_ACCOUNT_CODE = '4000';
const BEVERAGE_SALES_ACCOUNT_CODE = '4010';

const DRINK_WORDS =
  /\b(drinks?|beverages?|bar|wines?|beers?|ciders?|ales?|lagers?|cocktails?|mocktails?|spirits?|liquors?|liqueurs?|whisk(e)?ys?|whiskies|gins?|vodkas?|rums?|tequilas?|champagnes?|prosecco|sparkling|aperitifs?|digestifs?|coffees?|espressos?|teas?|juices?|smoothies|sodas?|waters?|lemonades?|milkshakes?|shakes)\b/i;
const FOOD_WORDS =
  /\b(food|starters?|appeti[sz]ers?|mains?|entr[eé]es?|desserts?|puddings?|pizzas?|pastas?|salads?|soups?|burgers?|sandwiches|grills?|steaks?|seafood|fish|sides?|breakfast|brunch|lunch|dinner|snacks?|cakes?|pastries|bakery|breads?)\b/i;

/**
 * Says so when a category's sales account looks wrong for its name: drinks that sell to food sales, or food to beverage
 * sales. A hint for a person to judge, never a rule: other accounts and names that say neither are left alone.
 */
export function salesAccountHint(
  category: Pick<MenuCategory, 'name' | 'revenueAccountId' | 'isAlcohol'>,
  accounts: readonly RevenueAccountOption[],
): string | null {
  const account = category.revenueAccountId
    ? accounts.find((a) => a.id === category.revenueAccountId)
    : accounts.find((a) => a.code === DEFAULT_SALES_ACCOUNT_CODE);
  if (!account) return null;
  const drinks = category.isAlcohol || DRINK_WORDS.test(category.name);
  const food = FOOD_WORDS.test(category.name);
  if (drinks && !food && account.code === DEFAULT_SALES_ACCOUNT_CODE)
    return `Looks like drinks, but sells to ${account.code} ${account.name}.`;
  if (food && !drinks && account.code === BEVERAGE_SALES_ACCOUNT_CODE)
    return `Looks like food, but sells to ${account.code} ${account.name}.`;
  return null;
}

export const modifierOptionSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  priceDeltaMinor: z.number().int(),
  sortOrder: z.number().int(),
  isActive: z.boolean(),
});
export type ModifierOption = z.infer<typeof modifierOptionSchema>;

export const modifierGroupSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  minSelect: z.number().int(),
  maxSelect: z.number().int(),
  isActive: z.boolean(),
  options: z.array(modifierOptionSchema),
});
export type ModifierGroup = z.infer<typeof modifierGroupSchema>;

export const modifierGroupInputSchema = z
  .object({
    name: nameSchema,
    minSelect: z.number().int().min(0).max(50),
    maxSelect: z.number().int().min(1).max(50),
    isActive: z.boolean().optional(),
    /** Full list: existing options keep their id; options left out are removed. */
    options: z
      .array(
        z.object({
          id: uuidSchema.optional(),
          name: nameSchema,
          priceDeltaMinor: deltaMinorSchema,
          isActive: z.boolean().optional(),
        }),
      )
      .max(100),
  })
  .refine((v) => v.minSelect <= v.maxSelect, {
    message: 'Minimum cannot exceed maximum',
    path: ['minSelect'],
  })
  .refine(
    (v) => v.options.length >= v.maxSelect || v.minSelect === 0 || v.options.length >= v.minSelect,
    {
      message: 'Not enough options to meet the minimum',
      path: ['options'],
    },
  )
  .refine((v) => new Set(v.options.map((o) => o.name.toLowerCase())).size === v.options.length, {
    message: 'Option names must be different',
    path: ['options'],
  });
export type ModifierGroupInput = z.infer<typeof modifierGroupInputSchema>;

export const itemOverrideSchema = z.object({
  locationId: uuidSchema,
  priceMinor: z.number().int().nullable(),
  isAvailable: z.boolean(),
});
export type ItemOverride = z.infer<typeof itemOverrideSchema>;
export const itemOverrideInputSchema = z.object({
  priceMinor: priceMinorSchema.nullable(),
  isAvailable: z.boolean(),
});

export const menuItemSchema = z.object({
  id: uuidSchema,
  categoryId: uuidSchema,
  taxCategoryId: uuidSchema,
  stationId: uuidSchema.nullable(),
  name: z.string(),
  description: z.string().nullable(),
  basePriceMinor: z.number().int(),
  sortOrder: z.number().int(),
  isActive: z.boolean(),
  /** Shown on the online storefront (phase 7). */
  online: z.boolean(),
  photoId: uuidSchema.nullable(),
  modifierGroupIds: z.array(uuidSchema),
  overrides: z.array(itemOverrideSchema),
});
export type MenuItem = z.infer<typeof menuItemSchema>;
export const menuItemInputSchema = z.object({
  categoryId: uuidSchema,
  taxCategoryId: uuidSchema,
  stationId: uuidSchema.nullish(),
  name: nameSchema,
  description: z.string().trim().max(500).nullish(),
  basePriceMinor: priceMinorSchema,
  sortOrder: sortSchema.optional(),
  isActive: z.boolean().optional(),
  online: z.boolean().optional(),
  /** In display order. */
  modifierGroupIds: z.array(uuidSchema).max(20).default([]),
});
export type MenuItemInput = z.infer<typeof menuItemInputSchema>;

/** Everything HQ's menu builder needs for one business. */
export const businessMenuSchema = z.object({
  businessId: uuidSchema,
  /** Course 1 is courseNames[0]. */
  courseNames: z.array(z.string()),
  taxCategories: z.array(taxCategorySchema),
  /** What a new item starts with (`businesses.default_tax_category_id`). */
  defaultTaxCategoryId: uuidSchema.nullable(),
  stations: z.array(stationSchema),
  categories: z.array(menuCategorySchema),
  /** What a category's sales can post to: active revenue accounts, without 4900 Discounts given. */
  revenueAccounts: z.array(revenueAccountOptionSchema),
  items: z.array(menuItemSchema),
  modifierGroups: z.array(modifierGroupSchema),
});
export type BusinessMenu = z.infer<typeof businessMenuSchema>;

export const accountSummarySchema = z.object({
  id: uuidSchema,
  code: z.string(),
  name: z.string(),
  type: z.string(),
});

/** The menu as a location sells it: prices resolved, unavailable things removed. For POS devices. */
export const posMenuSchema = z.object({
  locationId: uuidSchema,
  businessId: uuidSchema,
  currency: z.string(),
  /** Course 1 is courseNames[0]. */
  courseNames: z.array(z.string()),
  taxCategories: z.array(z.object({ id: uuidSchema, name: z.string(), ratePpm: z.number().int() })),
  stations: z.array(z.object({ id: uuidSchema, name: z.string() })),
  /** Staff discounts (missing in a copy from before there were any). */
  discounts: posDiscountsSchema.optional(),
  /** The location protects each waiter's bills (missing in a copy from before that). */
  protectWaiterBills: z.boolean().optional(),
  /** The location checks the payments waiters take (missing in a copy from before that). */
  checkPayments: z.boolean().optional(),
  categories: z.array(
    z.object({
      id: uuidSchema,
      name: z.string(),
      alcohol: z.boolean().optional(),
      items: z.array(
        z.object({
          id: uuidSchema,
          name: z.string(),
          description: z.string().nullable(),
          priceMinor: z.number().int(),
          /** The picture, fetched on its own (`GET /photos/:id`) and kept by the tablet. Missing in an older copy. */
          photoId: uuidSchema.nullish(),
          taxCategoryId: uuidSchema,
          stationId: uuidSchema.nullable(),
          modifierGroups: z.array(
            z.object({
              id: uuidSchema,
              name: z.string(),
              minSelect: z.number().int(),
              maxSelect: z.number().int(),
              options: z.array(
                z.object({ id: uuidSchema, name: z.string(), priceDeltaMinor: z.number().int() }),
              ),
            }),
          ),
        }),
      ),
    }),
  ),
});
export type PosMenu = z.infer<typeof posMenuSchema>;
