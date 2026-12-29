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
  'q',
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

export const MINUTES_PER_DAY = 1_440;
const MINUTES_PER_WEEK = 7 * MINUTES_PER_DAY;

/**
 * One opening period: minutes after local midnight on its `weekday`. A period that ends after midnight closes past
 * 1440 (Friday 18:00 to 02:00 is 1080 to 1560); it belongs to the day it opens and lasts at most 24 hours.
 */
export const openingPeriodSchema = z
  .object({
    weekday: z.number().int().min(0).max(6),
    opensMinute: z
      .number()
      .int()
      .min(0)
      .max(MINUTES_PER_DAY - 1),
    closesMinute: z
      .number()
      .int()
      .min(1)
      .max(2 * MINUTES_PER_DAY),
  })
  .refine((p) => p.closesMinute > p.opensMinute, 'Closing must be after opening')
  .refine(
    (p) => p.closesMinute - p.opensMinute <= MINUTES_PER_DAY,
    'An opening period lasts at most 24 hours',
  );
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
      /** What guests can order; both off until somebody turns them on. */
      pickupOrders: z.boolean(),
      tableOrders: z.boolean(),
    })
    .nullable(),
  /** Who last turned each switch, and when (null: never touched). */
  switched: z.object({
    pickupOrders: z.object({ byName: z.string(), at: z.string() }).nullable(),
    tableOrders: z.object({ byName: z.string(), at: z.string() }).nullable(),
  }),
  /** The venue's Relay cannot take table orders: its version ("unknown" before it reported one). */
  oldRelay: z.string().nullable(),
  /** Tably's check for people is not set up, so no guest can order whatever the switches say. */
  guestsCannotOrder: z.boolean(),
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
    /** False while ordering is paused or a Relay location's Relay is out of reach (§9): quotes are refused then. */
    orderingOpen: z.boolean(),
    /** Why pickup ordering is closed: `off` (the venue takes none: the page is a menu), `paused` (by staff) or `offline` (the restaurant's system is out of reach). */
    closedReason: z.enum(['off', 'paused', 'offline', 'unavailable']).nullable(),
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
          /** `GET /public/storefronts/:slug/photos/:id`. */
          photoId: uuidSchema.nullable(),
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
  'photoId',
  'priceMinor',
] as const;

/** "11:30" from minutes after midnight; past midnight it is the next day's clock ("02:00" for 1560), 1440 is "24:00". */
export const minuteLabel = (m: number) => {
  const clock = m > MINUTES_PER_DAY ? m - MINUTES_PER_DAY : m;
  return `${String(Math.floor(clock / 60)).padStart(2, '0')}:${String(clock % 60).padStart(2, '0')}`;
};

/** "11:30" -> 690; null for anything else. */
export function parseMinute(text: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 24 || min > 59 || (h === 24 && min > 0)) return null;
  return h * 60 + min;
}

/**
 * A period from typed times. A closing time at or before the opening time is after midnight ("18:00" to "02:00"
 * closes at 1560); "24:00" is midnight. Null when either time does not read.
 */
export function parsePeriod(
  opens: string,
  closes: string,
): { opensMinute: number; closesMinute: number } | null {
  const o = parseMinute(opens);
  const c = parseMinute(closes);
  if (o === null || c === null || o >= MINUTES_PER_DAY) return null;
  return { opensMinute: o, closesMinute: c > o ? c : c + MINUTES_PER_DAY };
}

/** "18:00 – 02:00" (after midnight: "next day" is implied by the earlier closing time). */
export const periodLabel = (p: { opensMinute: number; closesMinute: number }) =>
  `${minuteLabel(p.opensMinute)} – ${minuteLabel(p.closesMinute)}`;

/**
 * The first two periods that overlap anywhere in the week (one running past midnight into the next day's, Saturday
 * night into Sunday included), or null. Periods that only touch (one closes as the next opens) are fine.
 */
export function overlappingPeriods(
  weekly: readonly OpeningPeriod[],
): [OpeningPeriod, OpeningPeriod] | null {
  const spans = weekly
    .map((p) => ({ p, from: p.weekday * MINUTES_PER_DAY + p.opensMinute }))
    .map((s) => ({ ...s, to: s.from + s.p.closesMinute - s.p.opensMinute }))
    .sort((a, b) => a.from - b.from);
  for (let i = 0; i < spans.length; i++) {
    const a = spans[i]!;
    for (let j = i + 1; j < spans.length; j++) {
      const b = spans[j]!;
      if (b.from < a.to) return [a.p, b.p];
    }
    // The week wraps: a late Saturday period running into Sunday morning.
    for (const b of spans)
      if (b !== a && a.to > MINUTES_PER_WEEK && b.from < a.to - MINUTES_PER_WEEK) return [a.p, b.p];
  }
  return null;
}
