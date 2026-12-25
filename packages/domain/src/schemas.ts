import { z } from 'zod';
import { ACCOUNT_TYPES, SYSTEM_ROLES } from './enums';

/** Zod schemas shared by the API (validation + OpenAPI) and the web apps (forms, clients). */

export const uuidSchema = z.uuid();
export const emailSchema = z
  .email()
  .max(254)
  .transform((v) => v.toLowerCase());
export const passwordSchema = z.string().min(10).max(200);
/** A staff PIN is this many digits, wherever it is given or typed. */
export const PIN_MIN_LENGTH = 4;
export const PIN_MAX_LENGTH = 6;
export const pinSchema = z
  .string()
  .regex(
    new RegExp(`^\\d{${PIN_MIN_LENGTH},${PIN_MAX_LENGTH}}$`),
    `PIN must be ${PIN_MIN_LENGTH} to ${PIN_MAX_LENGTH} digits`,
  );
export const minorUnitsSchema = z.number().int().refine(Number.isSafeInteger, 'Not a safe integer');
export const accountTypeSchema = z.enum(ACCOUNT_TYPES);
export const systemRoleSchema = z.enum(SYSTEM_ROLES);

export const loginRequestSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(200),
  orgId: uuidSchema.optional(),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

/** Your own profile: the name colleagues, tablets and records show. */
export const updateProfileSchema = z.object({
  displayName: z.string().trim().min(1, 'Enter your name').max(120),
});
export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Enter your current password').max(200),
  newPassword: passwordSchema,
});

export const refreshRequestSchema = z.object({ refreshToken: z.string().min(20) });
export type RefreshRequest = z.infer<typeof refreshRequestSchema>;

export const pinLoginRequestSchema = z.object({ membershipId: uuidSchema, pin: pinSchema });
export type PinLoginRequest = z.infer<typeof pinLoginRequestSchema>;

export const organisationSummarySchema = z.object({
  orgId: uuidSchema,
  orgName: z.string(),
  role: z.string(),
});

export const authTokensSchema = z.object({
  accessToken: z.string(),
  accessTokenExpiresIn: z.number().int(),
  refreshToken: z.string(),
  orgId: uuidSchema,
  organisations: z.array(organisationSummarySchema),
});
export type AuthTokens = z.infer<typeof authTokensSchema>;

export const staffTokenSchema = z.object({
  accessToken: z.string(),
  accessTokenExpiresIn: z.number().int(),
  membershipId: uuidSchema,
  displayName: z.string(),
});
export type StaffToken = z.infer<typeof staffTokenSchema>;

export const staffListItemSchema = z.object({
  membershipId: uuidSchema,
  displayName: z.string(),
  role: z.string(),
  /** Can approve voids and refunds with their PIN (a manager). */
  canApprove: z.boolean(),
  /** What their PIN can approve (`APPROVAL_PERMISSIONS`); missing from a Relay older than 0.1.7. */
  approves: z.array(z.string()).optional(),
  /** The role's name, as HQ shows it; missing from a Relay older than 0.1.7. */
  roleName: z.string().optional(),
  /** Clocked in at this location now (on a break too). */
  onShift: z.boolean(),
});
export type StaffListItem = z.infer<typeof staffListItemSchema>;

export const healthStatusSchema = z.enum(['ok', 'degraded', 'down']);
export const healthResponseSchema = z.object({
  status: healthStatusSchema,
  service: z.string(),
  version: z.string(),
  uptimeSeconds: z.number(),
  checks: z.record(
    z.string(),
    z.object({
      status: healthStatusSchema,
      latencyMs: z.number().optional(),
      error: z.string().optional(),
    }),
  ),
});
export type HealthResponse = z.infer<typeof healthResponseSchema>;

export const errorResponseSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ErrorResponse = z.infer<typeof errorResponseSchema>;
