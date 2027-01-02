import { z } from 'zod';
import { uuidSchema } from './schemas';

/*
 * Leave (phase 6 slice 6, docs/phase-6-plan.md): policies per business, balances, requests and their approval. Paid time
 * off is kept by Tably as the owner sets it; sick leave the law requires is kept by the payroll provider and shown as it
 * last reported it. Durations are whole seconds; HQ shows hours with two decimals.
 */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');
/** At most a year of hours. */
const seconds = z
  .number()
  .int()
  .min(0)
  .max(366 * 24 * 3600);

export const LEAVE_KINDS = ['pto', 'sick', 'unpaid'] as const;
export type LeaveKind = (typeof LEAVE_KINDS)[number];
export const LEAVE_KIND_LABEL: Record<LeaveKind, string> = {
  pto: 'Paid time off',
  sick: 'Sick',
  unpaid: 'Unpaid',
};
/** Who keeps the balance: Tably (from the policy), the payroll provider (reported to Tably), nobody (unpaid). */
export const LEAVE_TRACKING = ['tably', 'provider', 'none'] as const;
export const LEAVE_STATUSES = ['pending', 'approved', 'rejected', 'cancelled'] as const;
export type LeaveStatus = (typeof LEAVE_STATUSES)[number];
/** The longest single request. */
export const MAX_LEAVE_DAYS = 60;

export const leavePolicyInputSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    kind: z.enum(LEAVE_KINDS),
    trackedBy: z.enum(LEAVE_TRACKING),
    /** Seconds earned per second worked, in ppm (1 hour per 30 hours worked = 33 333). */
    accrualPpm: z.number().int().min(0).max(1_000_000).default(0),
    yearlyGrantSeconds: seconds.default(0),
    capSeconds: seconds.nullable().default(null),
    carryOverSeconds: seconds.nullable().default(null),
    isActive: z.boolean().default(true),
  })
  .refine((p) => (p.kind === 'unpaid') === (p.trackedBy === 'none'), {
    message: 'Unpaid leave has no balance; paid leave is kept by Tably or the payroll provider',
    path: ['trackedBy'],
  });
export type LeavePolicyInput = z.infer<typeof leavePolicyInputSchema>;

export const leavePolicySchema = z.object({
  id: uuidSchema,
  businessId: uuidSchema,
  name: z.string(),
  kind: z.enum(LEAVE_KINDS),
  trackedBy: z.enum(LEAVE_TRACKING),
  accrualPpm: z.number().int(),
  yearlyGrantSeconds: z.number().int(),
  capSeconds: z.number().int().nullable(),
  carryOverSeconds: z.number().int().nullable(),
  isActive: z.boolean(),
});
export type LeavePolicy = z.infer<typeof leavePolicySchema>;

type Check = [(r: Days) => boolean, { message: string; path: string[] }];
type Days = { startsOn: string; endsOn: string };
const leaveSeconds = z
  .number()
  .int()
  .min(60)
  .max(MAX_LEAVE_DAYS * 24 * 3600);
const endsAfterStart: Check = [
  (r: Days) => r.endsOn >= r.startsOn,
  { message: 'The leave ends before it starts', path: ['endsOn'] },
];
const notTooLong: Check = [
  (r: Days) => Date.parse(r.endsOn) - Date.parse(r.startsOn) < MAX_LEAVE_DAYS * 86_400_000,
  { message: `At most ${MAX_LEAVE_DAYS} days at a time`, path: ['endsOn'] },
];

export const leaveRequestInputSchema = z
  .object({
    membershipId: uuidSchema,
    policyId: uuidSchema,
    startsOn: day,
    endsOn: day,
    /** The hours it takes (part days are fine), in seconds. */
    seconds: leaveSeconds,
    note: z.string().trim().max(300).nullable().optional(),
  })
  .refine(...endsAfterStart)
  .refine(...notTooLong);
export type LeaveRequestInput = z.infer<typeof leaveRequestInputSchema>;

/** Leave asked for on the terminal, for oneself. `id` is the tablet's: sent twice, asked for once. */
export const myLeaveRequestSchema = z
  .object({
    id: uuidSchema,
    policyId: uuidSchema,
    startsOn: day,
    endsOn: day,
    seconds: leaveSeconds,
    note: z.string().trim().max(300).nullable().optional(),
  })
  .refine(...endsAfterStart)
  .refine(...notTooLong);
export type MyLeaveRequest = z.infer<typeof myLeaveRequestSchema>;

export const myLeaveQuerySchema = z.object({ startsOn: day.optional(), endsOn: day.optional() });

/** What the terminal shows somebody of their own leave. */
export const myLeaveSchema = z.object({
  today: day,
  policies: z.array(
    z.object({
      id: uuidSchema,
      name: z.string(),
      kind: z.enum(LEAVE_KINDS),
      /** Null: unpaid leave, or a provider that has not reported a balance. */
      availableSeconds: z.number().int().nullable(),
      reportedOn: day.nullable(),
    }),
  ),
  /** Waiting, approved from today on, and rejected in the last 30 days. */
  requests: z.array(
    z.object({
      id: uuidSchema,
      policyName: z.string(),
      startsOn: day,
      endsOn: day,
      seconds: z.number().int(),
      status: z.enum(LEAVE_STATUSES),
      rejectReason: z.string().nullable(),
    }),
  ),
  /** Their rota shifts on the days asked about. */
  rota: z.object({ shifts: z.number().int(), seconds: z.number().int() }),
});
export type MyLeave = z.infer<typeof myLeaveSchema>;

export const leaveRequestSchema = z.object({
  id: uuidSchema,
  locationId: uuidSchema,
  membershipId: uuidSchema,
  personName: z.string(),
  policyId: uuidSchema,
  policyName: z.string(),
  kind: z.enum(LEAVE_KINDS),
  trackedBy: z.enum(LEAVE_TRACKING),
  startsOn: day,
  endsOn: day,
  seconds: z.number().int(),
  note: z.string().nullable(),
  status: z.enum(LEAVE_STATUSES),
  requestedByName: z.string(),
  decidedByName: z.string().nullable(),
  decidedAt: z.string().nullable(),
  rejectReason: z.string().nullable(),
  /** An owner approved their own leave (nobody else may). */
  selfApproved: z.boolean(),
  openedShifts: z.number().int(),
  cancelledByName: z.string().nullable(),
  createdAt: z.string(),
  /** Rota shifts the person has on those days (approving opens them up). */
  clashes: z.number().int(),
  /** A Tably-kept balance once this is taken (pending: as if approved); null otherwise. */
  balanceAfterSeconds: z.number().int().nullable(),
  /** The signed-in person's own leave: another approver decides it. */
  isYou: z.boolean(),
});
export type LeaveRequest = z.infer<typeof leaveRequestSchema>;

export const leaveDecisionSchema = z.object({
  request: leaveRequestSchema,
  /** Rota shifts that became open shifts (and ones with no job role taken off the rota). */
  openedShifts: z.number().int(),
  removedShifts: z.number().int(),
});

export const leaveRejectSchema = z.object({ reason: z.string().trim().min(3).max(500) });

export const leaveAdjustmentInputSchema = z
  .object({
    membershipId: uuidSchema,
    policyId: uuidSchema,
    /** adjust: add (or, negative, take) seconds; reported: the balance the payroll provider reported on `day`. */
    kind: z.enum(['adjust', 'reported']),
    day,
    seconds: z
      .number()
      .int()
      .min(-366 * 24 * 3600)
      .max(366 * 24 * 3600),
    reason: z.string().trim().min(3).max(300),
  })
  .refine((a) => a.kind === 'adjust' || a.seconds >= 0, {
    message: 'A reported balance is not negative',
    path: ['seconds'],
  })
  .refine((a) => a.kind === 'reported' || a.seconds !== 0, {
    message: 'Add or take some time',
    path: ['seconds'],
  });

export const leaveBalanceSchema = z.object({
  policyId: uuidSchema,
  /** Null for unpaid leave. Tably-kept: on today, booked leave taken off; provider: as it last reported it. */
  availableSeconds: z.number().int().nullable(),
  /** When the provider last reported it (provider-kept only). */
  reportedOn: day.nullable(),
  /** Approved this calendar year. */
  takenSeconds: z.number().int(),
});

export const leavePageSchema = z.object({
  locationId: uuidSchema,
  locationName: z.string(),
  businessId: uuidSchema,
  today: day,
  policies: z.array(leavePolicySchema),
  people: z.array(
    z.object({
      membershipId: uuidSchema,
      name: z.string(),
      isYou: z.boolean(),
      balances: z.array(leaveBalanceSchema),
    }),
  ),
  pending: z.array(leaveRequestSchema),
  /** Approved leave from today on. */
  upcoming: z.array(leaveRequestSchema),
  canApprove: z.boolean(),
  canApproveOwn: z.boolean(),
  /** May ask on someone else's behalf (staff:manage or time:approve). */
  canRequestForOthers: z.boolean(),
  /** May set policies and balances (payroll:run). */
  canManagePolicies: z.boolean(),
});
export type LeavePage = z.infer<typeof leavePageSchema>;

export const leavePreviewQuerySchema = z.object({
  membershipId: uuidSchema,
  policyId: uuidSchema.optional(),
  startsOn: day,
  endsOn: day,
});

export const leavePreviewSchema = z.object({
  shifts: z.array(
    z.object({ tradingDay: day, plannedSeconds: z.number().int(), locationName: z.string() }),
  ),
  /** What the rota shifts add up to: the request's hours unless changed. */
  suggestedSeconds: z.number().int(),
  availableSeconds: z.number().int().nullable(),
});
export type LeavePreview = z.infer<typeof leavePreviewSchema>;

/** Leave on a rota week: one row per person and day. */
export const rotaLeaveSchema = z.object({
  membershipId: uuidSchema,
  tradingDay: day,
  policyName: z.string(),
  kind: z.enum(LEAVE_KINDS),
  status: z.enum(['pending', 'approved']),
});
