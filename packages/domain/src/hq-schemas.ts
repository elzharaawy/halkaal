import { z } from 'zod';
import { DEVICE_KINDS, PAIRABLE_DEVICE_KINDS } from './enums';
import { emailSchema, passwordSchema, pinSchema, uuidSchema } from './schemas';

/** Request/response schemas for the HQ management API (locations, staff, devices). */

export const businessSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  /** Always USD for now; the column exists so more currencies can be added later. */
  currency: z.string(),
  countryCode: z.string(),
  legalName: z.string().nullable(),
  /** Sales tax registration number (EIN / seller's permit), shown on receipts. */
  taxNumber: z.string().nullable(),
  /** Month (1-12) the fiscal year starts in. */
  fiscalYearStartMonth: z.number().int(),
  /** The tax rate a new menu item starts with; null until the business has a rate. */
  defaultTaxCategoryId: uuidSchema.nullable(),
});
export type Business = z.infer<typeof businessSchema>;

export const updateBusinessSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    legalName: z.string().trim().max(160).nullable(),
    taxNumber: z.string().trim().max(40).nullable(),
    fiscalYearStartMonth: z.number().int().min(1).max(12),
    /** One of the business's active tax rates. */
    defaultTaxCategoryId: uuidSchema,
  })
  .partial();

export const LOCATION_KINDS = ['venue', 'head_office'] as const;
export type LocationKind = (typeof LOCATION_KINDS)[number];

const timezoneSchema = z.string().min(1).max(64);
const rolloverHourSchema = z.number().int().min(0).max(12);

export const locationSchema = z.object({
  id: uuidSchema,
  businessId: uuidSchema,
  businessName: z.string(),
  name: z.string(),
  addressLine1: z.string().nullable(),
  city: z.string().nullable(),
  postcode: z.string().nullable(),
  timezone: z.string(),
  dayRolloverHour: z.number().int(),
  /** `venue` sells; a `head_office` only carries overheads (no POS, stock or Relay). */
  kind: z.enum(LOCATION_KINDS),
  /** Only its waiter, or somebody with `orders:change_others`, changes a bill. */
  protectWaiterBills: z.boolean(),
  /** A payment somebody without `payments:confirm` took waits until somebody with it has looked. */
  checkPayments: z.boolean(),
});
export type Location = z.infer<typeof locationSchema>;

export const createLocationSchema = z.object({
  businessId: uuidSchema,
  name: z.string().trim().min(1).max(120),
  addressLine1: z.string().trim().max(200).nullish(),
  city: z.string().trim().max(120).nullish(),
  postcode: z.string().trim().max(20).nullish(),
  timezone: timezoneSchema.default('Europe/London'),
  dayRolloverHour: rolloverHourSchema.default(4),
  /** Fixed once made; one head office per business. */
  kind: z.enum(LOCATION_KINDS).default('venue'),
});
export type CreateLocation = z.infer<typeof createLocationSchema>;

export const updateLocationSchema = createLocationSchema
  .omit({ businessId: true, kind: true })
  .extend({ protectWaiterBills: z.boolean(), checkPayments: z.boolean() })
  .partial();
export type UpdateLocation = z.infer<typeof updateLocationSchema>;

export const staffMemberSchema = z.object({
  membershipId: uuidSchema,
  userId: uuidSchema,
  displayName: z.string(),
  email: z.string().nullable(),
  roleKey: z.string(),
  roleName: z.string(),
  businessId: uuidSchema.nullable(),
  locationId: uuidSchema.nullable(),
  locationName: z.string().nullable(),
  hasPin: z.boolean(),
  hasPassword: z.boolean(),
  isActive: z.boolean(),
  pinLockedUntil: z.string().nullable(),
});
export type StaffMember = z.infer<typeof staffMemberSchema>;

export const createStaffSchema = z
  .object({
    displayName: z.string().trim().min(1).max(120),
    /** One of the five, or the key of a role the owner made. */
    roleKey: z.string().min(1).max(60),
    /** null/absent = all locations (needs an HQ login; only somebody with all locations gives it) */
    locationId: uuidSchema.nullish(),
    pin: pinSchema.optional(),
    email: emailSchema.optional(),
    password: passwordSchema.optional(),
  })
  .refine((v) => v.pin || (v.email && v.password), {
    message: 'Give a PIN, or an email and password (or both)',
    path: ['pin'],
  })
  .refine((v) => !v.email || v.password, {
    message: 'A password is required with an email',
    path: ['password'],
  })
  .refine((v) => !v.pin || v.locationId, {
    message: 'A PIN belongs to one location',
    path: ['locationId'],
  });
export type CreateStaff = z.infer<typeof createStaffSchema>;

export const updateStaffSchema = z.object({
  displayName: z.string().trim().min(1).max(120).optional(),
  roleKey: z.string().min(1).max(60).optional(),
  /** Where they have access: null = all locations, absent = as it is. */
  locationId: uuidSchema.nullable().optional(),
  isActive: z.boolean().optional(),
});
export type UpdateStaff = z.infer<typeof updateStaffSchema>;

export const resetPinSchema = z.object({ pin: pinSchema });

/** The first Relay that refuses a tablet or kitchen screen it paired itself once HQ has revoked it. */
export const REVOKED_DEVICES_RELAY_VERSION = '0.1.11';

/**
 * When a revoked device stops: `now` (also: has stopped), or once the location's Relay has heard of it: within a minute
 * (`soon`), when it is back online (`offline`), or when it has its update (`update`).
 */
export const DEVICE_STOPS = ['now', 'soon', 'offline', 'update'] as const;
export type DeviceStops = (typeof DEVICE_STOPS)[number];

export const deviceSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  kind: z.enum(DEVICE_KINDS),
  locationId: uuidSchema,
  locationName: z.string(),
  lastSeenAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
  createdAt: z.string(),
  /** A tablet or kitchen screen at a location with a Relay: it talks to the Relay, so the cloud cannot tell if it is on. */
  behindRelay: z.boolean(),
  /** For a device in use: when it would stop if it were revoked now. */
  stops: z.enum(DEVICE_STOPS),
});
export type Device = z.infer<typeof deviceSchema>;

export const createPairingCodeSchema = z.object({
  locationId: uuidSchema,
  kind: z.enum(PAIRABLE_DEVICE_KINDS),
  name: z.string().trim().min(1).max(80),
});
export const pairingCodeSchema = z.object({ code: z.string(), expiresAt: z.string() });

export const pairDeviceRequestSchema = z.object({
  code: z.string().regex(/^\d{6}$/, 'The code is 6 digits'),
});
export const pairedDeviceSchema = z.object({
  deviceToken: z.string(),
  device: z.object({
    id: uuidSchema,
    name: z.string(),
    kind: z.enum(PAIRABLE_DEVICE_KINDS),
    orgId: uuidSchema,
    businessId: uuidSchema,
    businessName: z.string(),
    locationId: uuidSchema,
    locationName: z.string(),
  }),
});
export type PairedDevice = z.infer<typeof pairedDeviceSchema>;

export const switchOrgRequestSchema = z.object({ orgId: uuidSchema });
