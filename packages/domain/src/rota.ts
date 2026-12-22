import { z } from 'zod';
import { JOB_ROLE_TONES } from './labour';
import { rotaLeaveSchema } from './leave';
import { uuidSchema } from './schemas';

/*
 * Rotas (phase 6 slice 5, docs/phase-6-plan.md): the planned week per location. A planned shift is `rota_shifts`, not
 * the cash drawer's `shifts`. Planners see labour cost totals at job roles' standard rates, never a person's rate.
 */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');
const instant = z.iso.datetime({ offset: true });

/** Longest planned shift. */
export const MAX_ROTA_SHIFT_HOURS = 16;

export const rotaShiftInputSchema = z
  .object({
    /** Null: an open shift, anyone with the job role may take it. */
    membershipId: uuidSchema.nullable(),
    jobRoleId: uuidSchema.nullable(),
    startsAt: instant,
    endsAt: instant,
    breakMinutes: z.number().int().min(0).max(240).default(0),
    note: z.string().trim().max(200).nullable().optional(),
  })
  .refine((s) => Date.parse(s.endsAt) > Date.parse(s.startsAt), {
    message: 'The shift ends before it starts',
    path: ['endsAt'],
  })
  .refine(
    (s) => Date.parse(s.endsAt) - Date.parse(s.startsAt) <= MAX_ROTA_SHIFT_HOURS * 3_600_000,
    { message: `A shift is at most ${MAX_ROTA_SHIFT_HOURS} hours`, path: ['endsAt'] },
  )
  .refine((s) => s.breakMinutes * 60_000 < Date.parse(s.endsAt) - Date.parse(s.startsAt), {
    message: 'The break is longer than the shift',
    path: ['breakMinutes'],
  })
  .refine((s) => s.membershipId !== null || s.jobRoleId !== null, {
    message: 'An open shift needs a job role',
    path: ['jobRoleId'],
  });
export type RotaShiftInput = z.infer<typeof rotaShiftInputSchema>;

export const rotaWeekQuerySchema = z.object({
  /** Any day of the week wanted (default: this week). */
  week: day.optional(),
});

export const rotaWeekInputSchema = z.object({ week: day });

export const rotaShiftSchema = z.object({
  id: uuidSchema,
  membershipId: uuidSchema.nullable(),
  personName: z.string().nullable(),
  jobRoleId: uuidSchema.nullable(),
  jobRoleName: z.string().nullable(),
  tone: z.enum(JOB_ROLE_TONES),
  tradingDay: day,
  startsAt: z.string(),
  endsAt: z.string(),
  breakMinutes: z.number().int(),
  note: z.string().nullable(),
  plannedSeconds: z.number().int(),
  overtimeSeconds: z.number().int(),
  publishedAt: z.string().nullable(),
  /** Changed since it was published (staff see the change at once; publish again to tell them). */
  changedSincePublish: z.boolean(),
});
export type RotaShift = z.infer<typeof rotaShiftSchema>;

export const FORECAST_BASES = ['last_year', 'four_weeks'] as const;
export const COST_BASES = ['pay_rates', 'standard_rates'] as const;

export const rotaWeekSchema = z.object({
  locationId: uuidSchema,
  locationName: z.string(),
  timezone: z.string(),
  weekStart: day,
  weekEnd: day,
  days: z.array(day),
  canEdit: z.boolean(),
  jobRoles: z.array(z.object({ id: uuidSchema, name: z.string(), tone: z.enum(JOB_ROLE_TONES) })),
  people: z.array(
    z.object({
      membershipId: uuidSchema,
      name: z.string(),
      /** Job roles they may work (for the shift dialog). */
      jobRoleIds: z.array(uuidSchema),
      plannedSeconds: z.number().int(),
      /** The day planned overtime starts, if it does. */
      overtimeFrom: day.nullable(),
      nearOvertime: z.boolean(),
    }),
  ),
  shifts: z.array(rotaShiftSchema),
  /** Leave approved or waiting this week, per person and day (slice 6). */
  leave: z.array(rotaLeaveSchema),
  totals: z.object({
    plannedSeconds: z.number().int(),
    overtimeSeconds: z.number().int(),
    costMinor: z.number().int(),
    /** Shifts with no rate, left out of the cost. */
    unpriced: z.number().int(),
    /**
     * `pay_rates`: people's own rates (payroll:run only). `standard_rates`: each job role's standard rate for everyone,
     * so a planner cannot work out a person's rate from a total or from how it moves.
     */
    costBasis: z.enum(COST_BASES),
    nearOvertime: z.number().int(),
    /** Shifts not yet published, or changed since. */
    unpublished: z.number().int(),
  }),
  forecast: z.object({
    salesMinor: z.number().int().nullable(),
    basis: z.enum(FORECAST_BASES).nullable(),
  }),
  labourPpm: z.number().int().nullable(),
  targetPpm: z.number().int(),
});
export type RotaWeek = z.infer<typeof rotaWeekSchema>;

export const rotaCopySchema = z.object({ copied: z.number().int() });
export const rotaPublishSchema = z.object({ published: z.number().int() });

/** "40.5" hours, one decimal as the rota shows it. */
export const rotaHours = (seconds: number) => (Math.round(seconds / 360) / 10).toFixed(1);

/** "28.8%" from parts per million. */
export const ppmPercent = (ppm: number) => `${(ppm / 10_000).toFixed(1)}%`;
