import { z } from 'zod';
import { instantOf } from './report-schedules';
import { uuidSchema } from './schemas';

/**
 * Staff and payroll (phase 6, docs/phase-6-plan.md). Slice 1: job roles, pay rates, staff profiles and each location's
 * labour rules. Tably counts time and estimates gross pay; the payroll provider calculates and pays (plan §2).
 */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');
/** Cents per hour: at most $1,000.00 an hour. */
const hourly = z.number().int().min(0).max(100_000);

// ─── States and overtime ─────────────────────────────────────────────────────

/** The fifty states and DC, by postal code. */
export const US_STATES = {
  AL: 'Alabama',
  AK: 'Alaska',
  AZ: 'Arizona',
  AR: 'Arkansas',
  CA: 'California',
  CO: 'Colorado',
  CT: 'Connecticut',
  DE: 'Delaware',
  DC: 'District of Columbia',
  FL: 'Florida',
  GA: 'Georgia',
  HI: 'Hawaii',
  ID: 'Idaho',
  IL: 'Illinois',
  IN: 'Indiana',
  IA: 'Iowa',
  KS: 'Kansas',
  KY: 'Kentucky',
  LA: 'Louisiana',
  ME: 'Maine',
  MD: 'Maryland',
  MA: 'Massachusetts',
  MI: 'Michigan',
  MN: 'Minnesota',
  MS: 'Mississippi',
  MO: 'Missouri',
  MT: 'Montana',
  NE: 'Nebraska',
  NV: 'Nevada',
  NH: 'New Hampshire',
  NJ: 'New Jersey',
  NM: 'New Mexico',
  NY: 'New York',
  NC: 'North Carolina',
  ND: 'North Dakota',
  OH: 'Ohio',
  OK: 'Oklahoma',
  OR: 'Oregon',
  PA: 'Pennsylvania',
  RI: 'Rhode Island',
  SC: 'South Carolina',
  SD: 'South Dakota',
  TN: 'Tennessee',
  TX: 'Texas',
  UT: 'Utah',
  VT: 'Vermont',
  VA: 'Virginia',
  WA: 'Washington',
  WV: 'West Virginia',
  WI: 'Wisconsin',
  WY: 'Wyoming',
} as const;
export type UsState = keyof typeof US_STATES;
export const US_STATE_CODES = Object.keys(US_STATES) as [UsState, ...UsState[]];

/**
 * Overtime rules Tably calculates, a per-location setting (plan §13 answer 3). `weekly40` is the federal rule: hours over
 * 40 in the location's work week at 1.5×. Daily rules (California) are added here as new values.
 */
export const OVERTIME_RULES = ['weekly40'] as const;
export type OvertimeRule = (typeof OVERTIME_RULES)[number];
export const OVERTIME_RULE_LABEL: Record<OvertimeRule, string> = {
  weekly40: 'Federal: over 40 h a week',
};

/** States with overtime rules beyond the federal weekly rule (daily overtime), and which rule each would need. */
export const STATES_WITH_OWN_OVERTIME: Partial<Record<UsState, string>> = {
  AK: 'over 8 hours in a day',
  CA: 'over 8 hours in a day, over 12 at double time, the seventh day in a row',
  CO: 'over 12 hours in a day, or 12 hours in a row',
  NV: 'over 8 hours in a day for lower-paid staff',
};

/** What HQ warns about a location's overtime, or null when Tably's rule covers its state. */
export function overtimeWarning(state: string | null): string | null {
  if (!state) return 'Set the state, so Tably knows which overtime rules apply.';
  const own = STATES_WITH_OWN_OVERTIME[state as UsState];
  if (!own) return null;
  const name = US_STATES[state as UsState];
  return `${name} has its own overtime rules that Tably does not calculate yet (${own}). Hours here are split by the federal rule only: check overtime with your payroll provider before you pay.`;
}

/**
 * Other state pay rules Tably does not calculate, which the payroll provider must apply. New York's hospitality wage order
 * (12 NYCRR 146-1.6, https://dol.ny.gov/hospitality-wage-order-faq): a workday spanning more than 10 hours, breaks and
 * off-duty time included, earns one extra hour at the minimum wage.
 */
export const STATES_WITH_OTHER_PAY_RULES: Partial<Record<UsState, string>> = {
  NY: 'spread of hours: one extra hour at the minimum wage when a workday spans more than 10 hours, breaks included',
};

/** What HQ warns about a state's other pay rules, or null when there are none Tably knows of. */
export function payRuleWarning(state: string | null): string | null {
  const rule = state ? STATES_WITH_OTHER_PAY_RULES[state as UsState] : undefined;
  if (!rule) return null;
  return `${US_STATES[state as UsState]} has a pay rule Tably does not calculate (${rule}). Your payroll provider must add it.`;
}

export const ROUNDING_MINUTES = [0, 5, 6, 15] as const;
export const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

/** A job role's colour on the rota: a design token's name. */
export const JOB_ROLE_TONES = ['info', 'success', 'warning', 'danger', 'primary'] as const;
export type JobRoleTone = (typeof JOB_ROLE_TONES)[number];

export const EMPLOYMENT_TYPES = ['hourly', 'salaried'] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];

// ─── Job roles ───────────────────────────────────────────────────────────────

export const jobRoleSchema = z.object({
  id: uuidSchema,
  businessId: uuidSchema,
  name: z.string(),
  /** Null for someone who may not see pay (`payroll:run`). */
  defaultRateMinor: z.number().int().nullable(),
  tipped: z.boolean(),
  tone: z.enum(JOB_ROLE_TONES),
  isActive: z.boolean(),
  /** People with a current rate for it. */
  people: z.number().int(),
});
export type JobRole = z.infer<typeof jobRoleSchema>;

export const jobRoleInputSchema = z.object({
  name: z.string().trim().min(1).max(60),
  defaultRateMinor: hourly,
  tipped: z.boolean().default(false),
  tone: z.enum(JOB_ROLE_TONES).default('info'),
});
export const jobRolePatchSchema = jobRoleInputSchema
  .partial()
  .extend({ isActive: z.boolean().optional() });

// ─── Staff profiles and rates ────────────────────────────────────────────────

export const staffProfileInputSchema = z
  .object({
    employmentType: z.enum(EMPLOYMENT_TYPES),
    /** Exempt from overtime (salaried managers, usually). */
    exempt: z.boolean().default(false),
    /** Salaried only: yearly pay in cents. */
    salaryMinor: z.number().int().min(0).max(100_000_000).nullable().default(null),
    homeLocationId: uuidSchema.nullable(),
    defaultJobRoleId: uuidSchema.nullable().default(null),
    startedOn: day.nullable(),
    endedOn: day.nullable().default(null),
    /** The employee's id at the payroll provider. Never an SSN. */
    payrollId: z
      .string()
      .trim()
      .max(40)
      .regex(/^[A-Za-z0-9._-]*$/, 'Letters, digits, dots, dashes and underscores only')
      .nullable()
      .default(null),
  })
  .refine((p) => p.employmentType === 'salaried' || p.salaryMinor === null, {
    message: 'Only salaried staff have a yearly salary',
    path: ['salaryMinor'],
  })
  .refine((p) => !p.startedOn || !p.endedOn || p.endedOn >= p.startedOn, {
    message: 'The last day cannot be before the first',
    path: ['endedOn'],
  });
export type StaffProfileInput = z.infer<typeof staffProfileInputSchema>;

/** A rate from a day on; `active: false` takes the job role away from that day. */
export const staffRateInputSchema = z.object({
  jobRoleId: uuidSchema,
  rateMinor: hourly,
  validFrom: day,
  active: z.boolean().default(true),
});
export type StaffRateInput = z.infer<typeof staffRateInputSchema>;

export const staffRateSchema = z.object({
  id: uuidSchema,
  jobRoleId: uuidSchema,
  jobRoleName: z.string(),
  rateMinor: z.number().int(),
  validFrom: day,
  /** The day before the next change for the same job role, or null while it stands. */
  validTo: day.nullable(),
  active: z.boolean(),
  createdByName: z.string(),
});
export type StaffRate = z.infer<typeof staffRateSchema>;

export const staffPaySchema = z.object({
  membershipId: uuidSchema,
  name: z.string(),
  roleName: z.string(),
  businessId: uuidSchema,
  /** The day `current` is for: the trading day at the person's home location (a new rate's default start). */
  today: z.string(),
  profile: z.object({
    employmentType: z.enum(EMPLOYMENT_TYPES),
    exempt: z.boolean(),
    salaryMinor: z.number().int().nullable(),
    homeLocationId: uuidSchema.nullable(),
    homeLocationName: z.string().nullable(),
    defaultJobRoleId: uuidSchema.nullable(),
    startedOn: day.nullable(),
    endedOn: day.nullable(),
    payrollId: z.string().nullable(),
  }),
  /** Job roles they hold today, with today's rate. */
  current: z.array(
    z.object({
      jobRoleId: uuidSchema,
      jobRoleName: z.string(),
      tipped: z.boolean(),
      rateMinor: z.number().int(),
      since: day,
      isDefault: z.boolean(),
    }),
  ),
  /** Every change, newest first. */
  history: z.array(staffRateSchema),
  /** Things HQ should point out: a rate under the minimum wage, the state's overtime rules. */
  warnings: z.array(z.string()),
});
export type StaffPay = z.infer<typeof staffPaySchema>;

/** One line of the staff list for someone with `payroll:run`. */
export const staffPayRowSchema = z.object({
  membershipId: uuidSchema,
  employmentType: z.enum(EMPLOYMENT_TYPES),
  salaryMinor: z.number().int().nullable(),
  jobRoles: z.array(z.object({ name: z.string(), rateMinor: z.number().int() })),
  startedOn: day.nullable(),
  endedOn: day.nullable(),
});
export type StaffPayRow = z.infer<typeof staffPayRowSchema>;

// ─── Labour settings per location ────────────────────────────────────────────

export const minimumWageSchema = z.object({
  id: uuidSchema,
  validFrom: day,
  minimumMinor: z.number().int(),
  tippedMinimumMinor: z.number().int(),
  createdByName: z.string(),
});
export type MinimumWage = z.infer<typeof minimumWageSchema>;

export const minimumWageInputSchema = z
  .object({ validFrom: day, minimumMinor: hourly, tippedMinimumMinor: hourly })
  .refine((m) => m.tippedMinimumMinor <= m.minimumMinor, {
    message: 'The tipped minimum cannot be above the minimum',
    path: ['tippedMinimumMinor'],
  });

export const labourSettingsInputSchema = z
  .object({
    state: z.enum(US_STATE_CODES).nullable(),
    /** 0 Sunday to 6 Saturday: the FLSA work week. */
    workweekStart: z.number().int().min(0).max(6),
    overtimeRule: z.enum(OVERTIME_RULES),
    roundingMinutes: z.union([z.literal(0), z.literal(5), z.literal(6), z.literal(15)]),
    /** An automatic unpaid break: minutes, after a shift of so many minutes. Both null = clocked by staff. */
    autoBreakMinutes: z.number().int().min(1).max(120).nullable(),
    autoBreakAfterMinutes: z.number().int().min(60).max(960).nullable(),
    /** Labour cost target on the rota, as a share of sales in ppm (1% to 100%); left out = unchanged (30% at first). */
    labourTargetPpm: z.number().int().min(10_000).max(1_000_000).optional(),
  })
  .refine((s) => (s.autoBreakMinutes === null) === (s.autoBreakAfterMinutes === null), {
    message: 'Give both the break and the shift length it follows, or neither',
    path: ['autoBreakMinutes'],
  });
export type LabourSettingsInput = z.infer<typeof labourSettingsInputSchema>;

export const labourSettingsSchema = z.object({
  locationId: uuidSchema,
  locationName: z.string(),
  state: z.enum(US_STATE_CODES).nullable(),
  workweekStart: z.number().int(),
  overtimeRule: z.enum(OVERTIME_RULES),
  roundingMinutes: z.number().int(),
  autoBreakMinutes: z.number().int().nullable(),
  autoBreakAfterMinutes: z.number().int().nullable(),
  labourTargetPpm: z.number().int(),
  /** Never saved: the defaults until someone saves. */
  saved: z.boolean(),
  updatedByName: z.string().nullable(),
  warning: z.string().nullable(),
  /** Another state pay rule the payroll provider must apply (New York's spread of hours). */
  payRuleWarning: z.string().nullable(),
  minimumWages: z.array(minimumWageSchema),
  /** The minimum in force today, if any was typed. */
  currentMinimum: minimumWageSchema.nullable(),
});
export type LabourSettings = z.infer<typeof labourSettingsSchema>;

/** Labour cost target shown against forecast sales until a location sets its own (`labour_settings`): 30%. */
export const LABOUR_TARGET_PPM = 300_000;

export const DEFAULT_LABOUR_SETTINGS: Omit<LabourSettingsInput, 'state'> = {
  labourTargetPpm: LABOUR_TARGET_PPM,
  workweekStart: 1,
  overtimeRule: 'weekly40',
  roundingMinutes: 0,
  autoBreakMinutes: null,
  autoBreakAfterMinutes: null,
};

// ─── Rules ───────────────────────────────────────────────────────────────────

export interface RateVersion {
  readonly id: string;
  readonly jobRoleId: string;
  readonly rateMinor: number;
  readonly validFrom: string;
  readonly active: boolean;
  /** Breaks a tie between two changes on the same day: the later one stands. */
  readonly createdAt: string;
}

/** Each job role's rate on a day: the latest change on or before it, unless that change took the role away. */
export function ratesOn<R extends RateVersion>(versions: readonly R[], on: string): R[] {
  const latest = new Map<string, R>();
  for (const v of versions) {
    if (v.validFrom > on) continue;
    const seen = latest.get(v.jobRoleId);
    if (
      !seen ||
      v.validFrom > seen.validFrom ||
      (v.validFrom === seen.validFrom && v.createdAt > seen.createdAt)
    )
      latest.set(v.jobRoleId, v);
  }
  return [...latest.values()].filter((v) => v.active);
}

/** When each change stops: the day before the next change of the same job role (a later change on the same day replaces it). */
export function rateSpans<R extends RateVersion>(
  versions: readonly R[],
): (R & { validTo: string | null })[] {
  const sorted = [...versions].sort(
    (a, b) => a.validFrom.localeCompare(b.validFrom) || a.createdAt.localeCompare(b.createdAt),
  );
  return sorted.map((v) => {
    const next = sorted.find(
      (n) =>
        n.jobRoleId === v.jobRoleId &&
        n !== v &&
        (n.validFrom > v.validFrom || (n.validFrom === v.validFrom && n.createdAt > v.createdAt)),
    );
    if (!next) return { ...v, validTo: null };
    const to = new Date(Date.parse(`${next.validFrom}T00:00:00Z`) - 86_400_000)
      .toISOString()
      .slice(0, 10);
    return { ...v, validTo: to < v.validFrom ? v.validFrom : to };
  });
}

/** The minimum wage in force on a day, if any was typed. */
export function minimumOn<M extends { validFrom: string }>(
  wages: readonly M[],
  on: string,
): M | null {
  return (
    [...wages]
      .filter((w) => w.validFrom <= on)
      .sort((a, b) => b.validFrom.localeCompare(a.validFrom))[0] ?? null
  );
}

/** "$12.50 / h" */
export const hourlyLabel = (minor: number): string =>
  `${(minor / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })} / h`;

// ─── Clock in / out (slice 2) ────────────────────────────────────────────────

export const clockInInputSchema = z.object({
  /** One of the person's job roles; null only for someone who has none yet. */
  jobRoleId: uuidSchema.nullable(),
  /** The tablet makes the id (offline clock-ins keep it, slice 3). */
  id: uuidSchema.optional(),
});
export const breakInputSchema = z.object({ paid: z.boolean().default(false) });

const timeEntryViewSchema = z.object({
  entryId: uuidSchema,
  jobRoleId: uuidSchema.nullable(),
  jobRoleName: z.string().nullable(),
  clockedInAt: z.string(),
  clockedOutAt: z.string().nullable(),
  /** When the break going on now started, if any. */
  onBreakSince: z.string().nullable(),
  workedSeconds: z.number().int(),
  breakSeconds: z.number().int(),
});
export type TimeEntryView = z.infer<typeof timeEntryViewSchema>;

/** One of the signed-in person's published rota shifts, as the terminal shows it ("My week", slice 5). Never pay. */
export const myShiftSchema = z.object({
  id: uuidSchema,
  tradingDay: day,
  startsAt: z.string(),
  endsAt: z.string(),
  breakMinutes: z.number().int(),
  jobRoleName: z.string().nullable(),
});
export type MyShift = z.infer<typeof myShiftSchema>;

/** The signed-in person's clock on this terminal: their job roles, the open entry, today's entries. */
export const clockStateSchema = z.object({
  membershipId: uuidSchema,
  jobRoles: z.array(z.object({ id: uuidSchema, name: z.string(), isDefault: z.boolean() })),
  open: timeEntryViewSchema.nullable(),
  today: z.array(timeEntryViewSchema),
  tradingDay: day,
  /** Their published shifts this week at this location (slice 5; missing from a Relay copy kept from before it). */
  week: z.array(myShiftSchema).optional(),
});
export type ClockState = z.infer<typeof clockStateSchema>;

/** Who is clocked in at a location now, and who worked today (HQ). */
export const onNowSchema = z.object({
  locationId: uuidSchema,
  tradingDay: day,
  people: z.array(
    timeEntryViewSchema.extend({
      membershipId: uuidSchema,
      name: z.string(),
      /** Labels of what a manager should look at (`@tably/labour` checks). */
      checks: z.array(z.string()),
    }),
  ),
});
export type OnNow = z.infer<typeof onNowSchema>;

/** "7h 05m" */
export function durationLabel(seconds: number): string {
  const m = Math.floor(seconds / 60);
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

// ─── Timesheets (phase 6 slice 4) ────────────────────────────────────────────

const instant = z.iso.datetime({ offset: true });

export const PAY_PERIOD_STATUSES = ['open', 'approved', 'exported', 'posted'] as const;
export type PayPeriodStatus = (typeof PAY_PERIOD_STATUSES)[number];

export const payPeriodInputSchema = z
  .object({ startsOn: day, endsOn: day, payDate: day })
  .refine((p) => p.endsOn >= p.startsOn, {
    message: 'The period ends before it starts',
    path: ['endsOn'],
  })
  .refine((p) => p.payDate >= p.startsOn, {
    message: 'Pay day is before the period',
    path: ['payDate'],
  })
  .refine((p) => Date.parse(p.endsOn) - Date.parse(p.startsOn) <= 31 * 86_400_000, {
    message: 'A pay period is at most a month',
    path: ['endsOn'],
  });

export const payPeriodSchema = z.object({
  id: uuidSchema,
  businessId: uuidSchema,
  startsOn: day,
  endsOn: day,
  payDate: day,
  status: z.enum(PAY_PERIOD_STATUSES),
  approvedAt: z.string().nullable(),
  approvedByName: z.string().nullable(),
});
export type PayPeriod = z.infer<typeof payPeriodSchema>;
export const payPeriodListSchema = z.object({ periods: z.array(payPeriodSchema) });

/** A time entry as an edit sees it: before and after. */
export const timeSnapshotSchema = z.object({
  clockedInAt: z.string(),
  clockedOutAt: z.string().nullable(),
  jobRoleId: uuidSchema.nullable(),
  breaks: z.array(
    z.object({
      id: uuidSchema,
      startedAt: z.string(),
      endedAt: z.string().nullable(),
      paid: z.boolean(),
    }),
  ),
});
export type TimeSnapshot = z.infer<typeof timeSnapshotSchema>;

export const TIME_CHANGE_KINDS = ['close', 'correct'] as const;

/**
 * An edit of a time entry, typed in HQ: close a forgotten clock-in (the clock-out time), or correct it (clock-in and out,
 * job role, breaks: every break the entry has, by id, plus new ones without one). Always with a reason.
 */
export const timeChangeInputSchema = z.object({
  kind: z.enum(TIME_CHANGE_KINDS),
  clockedInAt: instant.optional(),
  clockedOutAt: instant,
  jobRoleId: uuidSchema.nullable().optional(),
  breaks: z
    .array(
      z.object({
        id: uuidSchema.optional(),
        startedAt: instant,
        endedAt: instant,
        paid: z.boolean().default(false),
      }),
    )
    .max(20)
    .optional(),
  reason: z.string().trim().min(3, 'Say why the time is changed').max(500),
});
export type TimeChangeInput = z.infer<typeof timeChangeInputSchema>;

export const timeChangeSchema = z.object({
  id: uuidSchema,
  entryId: uuidSchema,
  membershipId: uuidSchema,
  personName: z.string(),
  tradingDay: day,
  jobRoleName: z.string().nullable(),
  kind: z.enum(TIME_CHANGE_KINDS),
  before: timeSnapshotSchema,
  after: timeSnapshotSchema,
  reason: z.string(),
  status: z.enum(['pending', 'applied', 'rejected']),
  requestedByName: z.string(),
  decidedByName: z.string().nullable(),
  decidedAt: z.string().nullable(),
  rejectReason: z.string().nullable(),
  /** An owner applied an edit of their own hours (nobody else may). */
  selfApproved: z.boolean(),
  createdAt: z.string(),
});
export type TimeChange = z.infer<typeof timeChangeSchema>;

/** What an applied edit set free: Relay clock events held behind the old entry, replayed (sync quarantine). */
export const timeChangeResultSchema = z.object({
  change: timeChangeSchema,
  released: z.object({ replayed: z.number().int(), stillHeld: z.number().int() }),
});
export type TimeChangeResult = z.infer<typeof timeChangeResultSchema>;

export const rejectTimeChangeSchema = z.object({ reason: z.string().trim().min(3).max(500) });

export const TIMESHEET_STATUSES = [
  'open_entry',
  'edit_waiting',
  'missed_break',
  'ready',
  'approved',
] as const;
export type TimesheetStatus = (typeof TIMESHEET_STATUSES)[number];

export const timesheetRowSchema = z.object({
  membershipId: uuidSchema,
  name: z.string(),
  shifts: z.number().int(),
  workedSeconds: z.number().int(),
  /** Planned on the published rota at this location in the period (slice 5). */
  rotaSeconds: z.number().int(),
  regularSeconds: z.number().int(),
  overtimeSeconds: z.number().int(),
  breakSeconds: z.number().int(),
  missedBreaks: z.number().int(),
  /** Before payroll taxes; only for `payroll:run`. Null when hidden or a shift has no rate. */
  grossMinor: z.number().int().nullable(),
  /** Card and cash tips earned here in the period (slice 7); only for `payroll:run`, else null. */
  tipsMinor: z.number().int().nullable(),
  /** Shifts without a pay rate for their job role on their day. */
  unpriced: z.number().int(),
  openEntries: z.number().int(),
  pendingEdits: z.number().int(),
  approved: z
    .object({
      byName: z.string(),
      at: z.string(),
      workedSeconds: z.number().int(),
      /** An owner approved their own timesheet (nobody else may). */
      selfApproved: z.boolean(),
    })
    .nullable(),
  status: z.enum(TIMESHEET_STATUSES),
  /** The signed-in person's own timesheet: another approver approves it (owners may, and it is recorded). */
  isYou: z.boolean(),
});
export type TimesheetRow = z.infer<typeof timesheetRowSchema>;

export const timesheetsQuerySchema = z.object({ periodId: uuidSchema.optional() });

export const timesheetsSchema = z.object({
  locationId: uuidSchema,
  locationName: z.string(),
  timezone: z.string(),
  businessId: uuidSchema,
  period: payPeriodSchema.nullable(),
  periods: z.array(payPeriodSchema),
  /** State rules Tably does not calculate (overtime, spread of hours). */
  warnings: z.array(z.string()),
  overtimeRule: z.string(),
  canSeePay: z.boolean(),
  canApprove: z.boolean(),
  /** Owners may approve their own hours (recorded as self-approved); nobody else may. */
  canApproveOwn: z.boolean(),
  rows: z.array(timesheetRowSchema),
  totals: z.object({
    workedSeconds: z.number().int(),
    rotaSeconds: z.number().int(),
    overtimeSeconds: z.number().int(),
    grossMinor: z.number().int().nullable(),
    needsLook: z.number().int(),
  }),
  pending: z.array(timeChangeSchema),
});
export type Timesheets = z.infer<typeof timesheetsSchema>;

export const timesheetEntrySchema = timeEntryViewSchema.extend({
  tradingDay: day,
  source: z.string(),
  regularSeconds: z.number().int(),
  overtimeSeconds: z.number().int(),
  grossMinor: z.number().int().nullable(),
  checks: z.array(z.string()),
  breaks: timeSnapshotSchema.shape.breaks,
  changes: z.array(timeChangeSchema),
  locked: z.boolean(),
});
export type TimesheetEntry = z.infer<typeof timesheetEntrySchema>;

export const personTimesheetSchema = z.object({
  locationId: uuidSchema,
  timezone: z.string(),
  period: payPeriodSchema.nullable(),
  periods: z.array(payPeriodSchema),
  membershipId: uuidSchema,
  name: z.string(),
  jobRoles: z.array(z.object({ id: uuidSchema, name: z.string() })),
  canSeePay: z.boolean(),
  canApprove: z.boolean(),
  canApproveOwn: z.boolean(),
  /** The signed-in person's own timesheet. */
  isYou: z.boolean(),
  row: timesheetRowSchema.nullable(),
  entries: z.array(timesheetEntrySchema),
});
export type PersonTimesheet = z.infer<typeof personTimesheetSchema>;

export const approveTimesheetsSchema = z.object({
  periodId: uuidSchema,
  membershipIds: z.array(uuidSchema).min(1).max(500),
});

/** Hours with two decimals, as timesheets show them: 9000 s = "2.50". */
export const hoursLabel = (seconds: number) => (seconds / 3600).toFixed(2);

/** The wall time of an instant in a time zone, as a datetime-local field shows it: "2026-12-18T16:02". */
export function localDateTime(iso: string, timezone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(iso))
      .map((p) => [p.type, p.value]),
  ) as Record<string, string>;
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/** The instant of a wall time ("2026-12-18T16:02") in a time zone (report-schedules `instantOf`'s rules at a change). */
export function wallTimeInstant(local: string, timezone: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/.exec(local);
  if (!m) throw new Error(`Not a date and time: ${local}`);
  return instantOf(m[1]!, Number(m[2]) * 60 + Number(m[3]), timezone).toISOString();
}
