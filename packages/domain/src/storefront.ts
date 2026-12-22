import { z } from 'zod';
import { uuidSchema } from './schemas';

/**
 * The online storefront (phase 7 §3, §6, §11). A location's public ordering page: its settings and pickup hours (HQ),
 * and the allow-listed projections the public API answers with. Public schemas list every key they may carry:
 * nothing else (costs, recipes, stock, staff, account codes, internal notes, other locations) can leave the API.
 */

/** Lower-case letters, digits and single hyphens; 3-40 characters; not one of Tably's own words. */
export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,38}[a-z0-9]$/;
export const RESERVED_SLUGS = new Set([
  'admin',
  'api',
  'app',
  'assets',
  'checkout',
  'help',
  'hq',
  'login',
  'orders',
  'public',
  'static',
  'status',
  'support',
  'tably',
  'www',
]);
export const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(SLUG_PATTERN, 'Use 3-40 lower-case letters, digits and hyphens')
  .refine((s) => !RESERVED_SLUGS.has(s), 'That address is reserved');

/** Pickup slots are this long; capacity is per slot (§14.13). */
export const PICKUP_SLOT_MINUTES = 15;
export const DEFAULT_SLOT_CAPACITY = 10;
export const DEFAULT_PICKUP_LEAD_MINUTES = 20;
export const PICKUP_LEAD_CHOICES = [10, 15, 20, 30, 45, 60] as const;

/**
 * Monday first, as on the HQ screen; `weekday` is 0 = Sunday ... 6 = Saturday like `Date#getDay` (names:
 * `WEEKDAY_NAMES` from `report-schedules`).
 */
export const STOREFRONT_WEEKDAYS = [1, 2, 3, 4, 5, 6, 0] as const;

/** One opening period: minutes after local midnight, closing the same day. */
export const openingPeriodSchema = z
  .object({
    weekday: z.number().int().min(0).max(6),
    opensMinute: z.number().int().min(0).max(1439),
    closesMinute: z.number().int().min(1).max(1440),
  })
  .refine((p) => p.closesMinute > p.opensMinute, 'Closing must be after opening');
export type OpeningPeriod = z.infer<typeof openingPeriodSchema>;

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const storefrontHoursInputSchema = z.object({
  weekly: z.array(openingPeriodSchema).max(28),
  closedDays: z.array(dateSchema).max(60),
});
export type StorefrontHoursInput = z.infer<typeof storefrontHoursInputSchema>;

export const storefrontInputSchema = z.object({
  slug: slugSchema,
  displayName: z.string().trim().min(1).max(80),
  description: z.string().trim().max(400).nullish(),
  pickupLeadMinutes: z.number().int().min(5).max(180).default(DEFAULT_PICKUP_LEAD_MINUTES),
  slotCapacity: z.number().int().min(1).max(100).default(DEFAULT_SLOT_CAPACITY),
  tipsEnabled: z.boolean().default(false),
  contactPhone: z.string().trim().max(30).nullish(),
});
export type StorefrontInput = z.infer<typeof storefrontInputSchema>;

export const storefrontSettingsSchema = z.object({
  locationId: uuidSchema,
  locationName: z.string(),
  storefront: z
    .object({
      id: uuidSchema,
      slug: z.string(),
      published: z.boolean(),
      displayName: z.string(),
      description: z.string().nullable(),
      pickupLeadMinutes: z.number().int(),
      slotCapacity: z.number().int(),
      tipsEnabled: z.boolean(),
      contactPhone: z.string().nullable(),
    })
    .nullable(),
  hours: storefrontHoursInputSchema,
  /** Whether the plan includes the storefront (it can be set up, not published, without). */
  entitled: z.boolean(),
});
export type StorefrontSettings = z.infer<typeof storefrontSettingsSchema>;

// ── Public projections (the only shapes `/api/v1/public/*` sends) ────────────────────────────────

export const publicStorefrontSchema = z
  .object({
    slug: z.string(),
    name: z.string(),
    /** The location's name ("Camden High St"), shown under the name. */
    locationName: z.string(),
    description: z.string().nullable(),
    phone: z.string().nullable(),
    timezone: z.string(),
    currency: z.string(),
    pickupLeadMinutes: z.number().int(),
    tipsEnabled: z.boolean(),
    /** False while a Relay location's Relay is out of reach (§9): quotes are refused then. */
    orderingOpen: z.boolean(),
    weekly: z.array(
      z.strictObject({
        weekday: z.number().int(),
        opensMinute: z.number().int(),
        closesMinute: z.number().int(),
      }),
    ),
    closedDays: z.array(z.string()),
  })
  .strict();
export type PublicStorefront = z.infer<typeof publicStorefrontSchema>;

export const publicMenuSchema = z.strictObject({
  categories: z.array(
    z.strictObject({
      id: uuidSchema,
      name: z.string(),
      items: z.array(
        z.strictObject({
          id: uuidSchema,
          name: z.string(),
          description: z.string().nullable(),
          /** Before tax: sales tax is added on top at checkout. */
          priceMinor: z.number().int(),
          modifierGroups: z.array(
            z.strictObject({
              id: uuidSchema,
              name: z.string(),
              minSelect: z.number().int(),
              maxSelect: z.number().int(),
              options: z.array(
                z.strictObject({
                  id: uuidSchema,
                  name: z.string(),
                  priceDeltaMinor: z.number().int(),
                }),
              ),
            }),
          ),
        }),
      ),
    }),
  ),
});
export type PublicMenu = z.infer<typeof publicMenuSchema>;

/** Keys a public menu item may carry: the test asserts nothing else ever appears. */
export const PUBLIC_MENU_ITEM_KEYS = [
  'description',
  'id',
  'modifierGroups',
  'name',
  'priceMinor',
] as const;

/** "11:30" from minutes after midnight. */
export const minuteLabel = (m: number) =>
  `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** "11:30" -> 690; null for anything else. */
export function parseMinute(text: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 24 || min > 59 || (h === 24 && min > 0)) return null;
  return h * 60 + min;
}
