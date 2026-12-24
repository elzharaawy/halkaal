import { z } from 'zod';
import { addDays, daysBetween } from './report-schemas';
import { uuidSchema } from './schemas';
import { stockBaseUnitSchema } from './stock-schemas';

/*
 * HQ's dashboard (`GET /businesses/:id/dashboard`). The figures of the chosen days are the sales report's own; the
 * comparison is the same weekdays a whole number of weeks earlier, up to the same time of day at each location.
 */

export const DASHBOARD_RANGES = ['today', 'week', 'month', 'custom'] as const;
export type DashboardRange = (typeof DASHBOARD_RANGES)[number];

/** Days of the small trend lines on the tiles: whole days only, so today is not in them. */
export const DASHBOARD_TREND_DAYS = 14;

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');

export const dashboardQuerySchema = z
  .object({
    locationId: uuidSchema.optional(),
    range: z.enum(DASHBOARD_RANGES).default('today'),
    /** Custom only. */
    from: isoDay.optional(),
    to: isoDay.optional(),
  })
  .refine((q) => q.range !== 'custom' || (q.from && q.to), 'A custom range needs from and to');

/** The trading days of a range at a location whose trading day is `today`; the same as the sales report's chips. */
export function dashboardDays(
  range: DashboardRange,
  today: string,
  custom?: { from: string; to: string },
): { from: string; to: string } {
  if (range === 'custom' && custom) return custom;
  if (range === 'week') return { from: addDays(today, -6), to: today };
  if (range === 'month') return { from: `${today.slice(0, 8)}01`, to: today };
  return { from: today, to: today };
}

/**
 * How many days back the comparison lies: whole weeks, so a Thursday is compared with a Thursday, and as few as keep the
 * two apart (one day or a week: 7; 24 days of a month: 28).
 */
export const comparisonShift = (from: string, to: string) =>
  7 * Math.ceil(daysBetween(from, to).length / 7);

/** What the setup list asks for before the first sale; the optional one never holds it up. */
export const SETUP_STEPS = [
  { key: 'location', optional: false },
  { key: 'tax', optional: false },
  { key: 'menu', optional: false },
  { key: 'tables', optional: true },
  { key: 'staff', optional: false },
  { key: 'terminal', optional: false },
  { key: 'sale', optional: false },
] as const;
export type SetupStepKey = (typeof SETUP_STEPS)[number]['key'];

const cents = z.number().int();
const byHour = z.array(z.object({ hour: z.number().int(), netMinor: cents }));
const figures = {
  /** After refunds, before tax: the sales report's "Net sales". */
  netMinor: cents,
  orders: z.number().int(),
  covers: z.number().int(),
  /** The sales report's "Average order". */
  averageOrderMinor: cents,
  /** Hour the bill was paid (local), before refunds. */
  byHour,
};

export const dashboardSchema = z.object({
  businessId: uuidSchema,
  locations: z.array(z.object({ id: uuidSchema, name: z.string() })),
  range: z.enum(DASHBOARD_RANGES),
  from: z.string(),
  to: z.string(),
  /** Locations in time zones so far apart that their trading days differ now: each uses its own. */
  mixedDays: z.boolean(),
  now: z.string(),
  /** Hour the trading day starts (the order of the hours in the chart). */
  dayRolloverHour: z.number().int(),
  /** The local hour it is now, when the range is today at locations sharing one clock. */
  nowHour: z.number().int().nullable(),
  /** Null without `reports:read`. */
  sales: z
    .object({
      /** Any sale ever at these locations. */
      everSold: z.boolean(),
      current: z.object(figures),
      previous: z.object({
        from: z.string(),
        to: z.string(),
        ...figures,
        /** Cut at the time of day it is now (or of a silent Relay's last sync); false for days gone by. */
        partial: z.boolean(),
        /** That time, "14:06"; null when it differs between the locations. */
        upTo: z.string().nullable(),
        /** One unfinished day only: all of the earlier day by hour, to show what usually comes next. */
        fullByHour: byHour.nullable(),
      }),
      trend: z.array(
        z.object({
          day: z.string(),
          netMinor: cents,
          covers: z.number().int(),
          averageOrderMinor: cents,
        }),
      ),
      topItems: z.array(
        z.object({
          name: z.string(),
          categoryName: z.string(),
          units: z.number().int(),
          netMinor: cents,
        }),
      ),
    })
    .nullable(),
  /** Tables with an open order now, of the tables in use. */
  tables: z.object({ open: z.number().int(), total: z.number().int() }).nullable(),
  /** One location, today: whether its opening hours say it is open today (`unknown` = no hours set). */
  day: z
    .object({
      state: z.enum(['open', 'closed', 'unknown']),
      next: z.object({ day: z.string(), minute: z.number().int() }).nullable(),
      /** When the day's first order was opened, local time ("12:04"). */
      firstOrderAt: z.string().nullable(),
    })
    .nullable(),
  lowStock: z
    .object({
      count: z.number().int(),
      items: z.array(
        z.object({
          stockItemId: uuidSchema,
          name: z.string(),
          locationId: uuidSchema,
          locationName: z.string(),
          baseUnit: stockBaseUnitSchema,
          qtyMilli: z.number().int(),
          parMilli: z.number().int(),
          /** Bought in, with a purchase unit, and the plan allows ordering. */
          canOrder: z.boolean(),
        }),
      ),
    })
    .nullable(),
  /** Locations whose Relay is silent: their figures stop at its last sync. */
  offline: z.array(
    z.object({
      locationId: uuidSchema,
      name: z.string(),
      timezone: z.string(),
      lastSyncAt: z.string().nullable(),
    }),
  ),
  /** What is left before the first sale; null once there has been one, or for people who cannot set anything up. */
  setup: z
    .array(
      z.object({
        key: z.enum(SETUP_STEPS.map((s) => s.key) as [SetupStepKey, ...SetupStepKey[]]),
        optional: z.boolean(),
        done: z.boolean(),
      }),
    )
    .nullable(),
});
export type Dashboard = z.infer<typeof dashboardSchema>;
