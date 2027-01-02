import {
  ACCOUNT_TYPES,
  HQ_CLOSE_STATUSES,
  HQ_KITCHEN_ACTIONS,
  HQ_KITCHEN_STATUSES,
  PAYMENT_CHECK_OUTCOMES,
  PO_STATUSES,
  PRINTER_COMMAND_KINDS,
  PRINTER_COMMAND_STATUSES,
  STOCK_BASE_UNITS,
  STOCK_CATEGORIES,
  STOCK_CATEGORY_CHANGES,
  STOCK_COUNT_KINDS,
  STOCK_COUNT_STATUSES,
  STOCK_MOVEMENT_KINDS,
  INVENTORY_METHODS,
  METHOD_CHANGE_STATUSES,
  NOTIFICATION_EVENT_KINDS,
  NOTIFICATION_KINDS,
  STORAGE_PLACE_CHANGES,
  STORAGE_PLACE_KINDS,
  WASTE_REASONS,
  type HqKitchenStep,
  type DayRollup,
  ORDER_MOVE_KINDS,
  type CarriedDiscounts,
  type Delivery,
  type GivenDiscount,
  type InvoicePrinted,
  type LineKitchen,
  type QuotationPrinted,
  type RelayPrinter,
  type RelayPrinterSettings,
  type RelaySoftware,
  type SegmentRules,
  type TaxPart,
  ROOM_BACKGROUNDS,
} from '@tably/domain';
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  customType,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/*
 * Tenancy: organisation > business > location.
 * Every tenant-owned table has org_id (NOT NULL) and, where it applies, business_id / location_id.
 * Row-level security on org_id is set up in migrations/pg/0001_*.sql (policies, FORCE RLS, grants).
 * Child rows reference parents through composite (id, org_id) keys, so a row can never point at a
 * parent in another organisation.
 *
 * users and sessions are global identity tables (a person can belong to several organisations):
 * they hold no tenant data and are the only tables without RLS.
 */

const id = () =>
  uuid('id')
    .primaryKey()
    .default(sql`uuidv7()`);
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());
const orgId = () =>
  uuid('org_id')
    .notNull()
    .references(() => organisations.id);
const minor = (name: string) => bigint(name, { mode: 'number' });

export const accountType = pgEnum('account_type', ACCOUNT_TYPES);

// ─── Tenancy ────────────────────────────────────────────────────────────────

export const organisations = pgTable('organisations', {
  id: id(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  /** When notifications began here: nothing older is one, but what still waited for an answer. */
  notificationsFrom: timestamp('notifications_from', { withTimezone: true }).notNull().defaultNow(),
});

export const businesses = pgTable(
  'businesses',
  {
    id: id(),
    orgId: orgId(),
    name: text('name').notNull(),
    legalName: text('legal_name'),
    /** Sales tax registration number, shown on receipts. */
    taxNumber: text('tax_number'),
    countryCode: text('country_code').notNull().default('US'),
    /** ISO 4217 code (USD only for now); money everywhere is integer minor units of this currency. */
    currency: text('currency').notNull().default('USD'),
    /** Names of courses 1, 2, 3 ... on order lines, tickets and the KDS. */
    courseNames: text('course_names')
      .array()
      .notNull()
      .default(sql`'{Starters,Mains,Desserts}'::text[]`),
    /** Month (1-12) the fiscal year starts in: the balance sheet's current-year result counts from it. */
    fiscalYearStartMonth: integer('fiscal_year_start_month').notNull().default(1),
    /** How food cost reaches the books; changed only by an `inventory_method_changes` row that is applied. */
    inventoryMethod: text('inventory_method').notNull().default('recipe'),
    /** Settings > Receipts. The footer replaces the usual closing line; null = that line. */
    receiptFooter: text('receipt_footer'),
    receiptShowAddress: boolean('receipt_show_address').notNull().default(true),
    receiptShowTaxNumber: boolean('receipt_show_tax_number').notNull().default(true),
    /** A `photos` row of kind logo (foreign key in SQL: the two tables point at each other). */
    receiptLogoId: uuid('receipt_logo_id'),
    /**
     * The tax rate a new menu item starts with, chosen in Settings (foreign key in SQL, as above). The first rate added
     * becomes it; adding another never changes it, and it cannot be archived.
     */
    defaultTaxCategoryId: uuid('default_tax_category_id'),
    /** What staff may give off a bill without a manager: a share (parts per million) and at most this much. */
    discountStaffPpm: integer('discount_staff_ppm').notNull().default(100_000),
    discountStaffMaxMinor: minor('discount_staff_max_minor').notNull().default(1_000),
    /** Guest credit: what a new account starts with, and how late a bill puts its account on hold (null = never). */
    creditLimitMinor: minor('credit_limit_minor').notNull().default(20_000),
    creditDueDays: integer('credit_due_days').notNull().default(30),
    creditHoldDays: integer('credit_hold_days').default(30),
    /** Staff credit (docs/phase-9-plan.md §9): off until the owner turns it on, and what a new account starts with. */
    staffCreditEnabled: boolean('staff_credit_enabled').notNull().default(false),
    staffCreditLimitMinor: minor('staff_credit_limit_minor').notNull().default(10_000),
    staffCreditDueDays: integer('staff_credit_due_days').notNull().default(30),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('businesses_id_org_unique').on(t.id, t.orgId),
    check(
      'businesses_discount_limit',
      sql`${t.discountStaffPpm} BETWEEN 0 AND 999999 AND ${t.discountStaffMaxMinor} >= 0`,
    ),
    check(
      'businesses_guest_credit',
      sql`${t.creditLimitMinor} >= 0 AND ${t.creditDueDays} BETWEEN 0 AND 365 AND ${t.creditHoldDays} BETWEEN 1 AND 365`,
    ),
    check(
      'businesses_staff_credit',
      sql`${t.staffCreditLimitMinor} >= 0 AND ${t.staffCreditDueDays} BETWEEN 0 AND 365`,
    ),
    check(
      'businesses_inventory_method',
      sql`${t.inventoryMethod} in (${sqlList(INVENTORY_METHODS)})`,
    ),
    check('businesses_fiscal_year_start_month', sql`${t.fiscalYearStartMonth} BETWEEN 1 AND 12`),
    index('businesses_org_idx').on(t.orgId),
  ],
);

export const locations = pgTable(
  'locations',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    name: text('name').notNull(),
    addressLine1: text('address_line1'),
    city: text('city'),
    postcode: text('postcode'),
    timezone: text('timezone').notNull().default('Europe/London'),
    /** Trading day rolls over at this local hour (0-12): 04 means 03:59 still belongs to yesterday. */
    dayRolloverHour: integer('day_rollover_hour').notNull().default(4),
    /** A pilot location gets new Relay releases first (plan §10, `relay_rollouts`). */
    relayPilot: boolean('relay_pilot').notNull().default(false),
    /**
     * `venue` (sells) or `head_office` (overheads only: no tables, orders, drawer, devices, Relay or stock; one per
     * business). Fixed when the location is made.
     */
    kind: text('kind').$type<'venue' | 'head_office'>().notNull().default('venue'),
    /** Only its waiter, or somebody with `orders:change_others`, changes a bill here. */
    protectWaiterBills: boolean('protect_waiter_bills').notNull().default(false),
    /** A payment somebody without `payments:confirm` took waits until somebody with it has looked. */
    checkPayments: boolean('check_payments').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('locations_id_org_unique').on(t.id, t.orgId),
    foreignKey({
      name: 'locations_business_fk',
      columns: [t.businessId, t.orgId],
      foreignColumns: [businesses.id, businesses.orgId],
    }),
    index('locations_org_idx').on(t.orgId),
    index('locations_business_idx').on(t.businessId),
    check('locations_kind', sql`${t.kind} IN ('venue', 'head_office')`),
    uniqueIndex('locations_one_head_office')
      .on(t.businessId)
      .where(sql`${t.kind} = 'head_office'`),
  ],
);

// ─── Identity & access ──────────────────────────────────────────────────────

/** Global identity. Staff who only use a PIN have no email or password. */
export const users = pgTable(
  'users',
  {
    id: id(),
    email: text('email'),
    displayName: text('display_name').notNull(),
    passwordHash: text('password_hash'),
    /** Raised by a password change: access tokens carrying an older number stop working at once. */
    sessionEpoch: integer('session_epoch').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('users_email_unique').on(sql`lower(${t.email})`)],
);

export const roles = pgTable(
  'roles',
  {
    id: id(),
    orgId: orgId(),
    key: text('key').notNull(),
    name: text('name').notNull(),
    permissions: text('permissions')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** One of the five (`SYSTEM_ROLES`): written by the seed and migrations only, a trigger refuses the app. */
    isSystem: boolean('is_system').notNull().default(false),
    /** A role the owner made: the key of the one it was copied from. */
    copiedFrom: text('copied_from'),
    updatedByName: text('updated_by_name'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('roles_org_key_unique').on(t.orgId, t.key),
    uniqueIndex('roles_org_name_unique').on(t.orgId, sql`lower(${t.name})`),
    unique('roles_id_org_unique').on(t.id, t.orgId),
  ],
);

/**
 * A user's access within an organisation. business_id / location_id NULL means "all" at that level.
 * pin_hash is set for staff who sign in on terminals at this scope.
 */
export const memberships = pgTable(
  'memberships',
  {
    id: id(),
    orgId: orgId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    roleId: uuid('role_id').notNull(),
    businessId: uuid('business_id'),
    locationId: uuid('location_id'),
    pinHash: text('pin_hash'),
    failedPinAttempts: integer('failed_pin_attempts').notNull().default(0),
    pinLockedUntil: timestamp('pin_locked_until', { withTimezone: true }),
    isActive: boolean('is_active').notNull().default(true),
    /** When HQ last deactivated it (null while active): a Relay may not know yet (plan §8.4). */
    deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
    /** When HQ last set a new PIN: a Relay with an older copy still takes the old one (plan §8.4). */
    pinChangedAt: timestamp('pin_changed_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('memberships_id_org_unique').on(t.id, t.orgId),
    unique('memberships_scope_unique')
      .on(t.orgId, t.userId, t.businessId, t.locationId)
      .nullsNotDistinct(),
    foreignKey({
      name: 'memberships_role_fk',
      columns: [t.roleId, t.orgId],
      foreignColumns: [roles.id, roles.orgId],
    }),
    foreignKey({
      name: 'memberships_business_fk',
      columns: [t.businessId, t.orgId],
      foreignColumns: [businesses.id, businesses.orgId],
    }),
    foreignKey({
      name: 'memberships_location_fk',
      columns: [t.locationId, t.orgId],
      foreignColumns: [locations.id, locations.orgId],
    }),
    index('memberships_user_idx').on(t.userId),
    index('memberships_location_idx').on(t.locationId),
  ],
);

/** A terminal / KDS / relay registered to a location. The raw token lives only on the device. */
export const devices = pgTable(
  'devices',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    name: text('name').notNull(),
    kind: text('kind').notNull().default('terminal'),
    tokenHash: text('token_hash').notNull().unique(),
    /** Relays only: ed25519 public key (SPKI DER, base64) that checks their request signatures. */
    publicKey: text('public_key'),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    /** When the location's Relay was seen to hold a copy of HQ that names it as revoked: it has stopped there too. */
    relayToldAt: timestamp('relay_told_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    foreignKey({
      name: 'devices_location_fk',
      columns: [t.locationId, t.orgId],
      foreignColumns: [locations.id, locations.orgId],
    }),
    index('devices_location_idx').on(t.locationId),
  ],
);

/** One-time codes an admin generates in HQ so a terminal or KDS can pair itself as a device. */
export const devicePairingCodes = pgTable(
  'device_pairing_codes',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    name: text('name').notNull(),
    kind: text('kind').notNull().default('terminal'),
    codeHash: text('code_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'pairing_codes_location_fk',
      columns: [t.locationId, t.orgId],
      foreignColumns: [locations.id, locations.orgId],
    }),
  ],
);

/**
 * A Relay asking to be paired (design hq-relay-pairing). Global (no RLS): the Relay has no tenant until an
 * admin claims its code in HQ. The credential is made when the Relay collects it and only its hash is kept
 * (on the device row), so nothing secret is stored here.
 */
export const relayPairingRequests = pgTable('relay_pairing_requests', {
  id: id(),
  codeHash: text('code_hash').notNull().unique(),
  pollSecretHash: text('poll_secret_hash').notNull(),
  publicKey: text('public_key').notNull(),
  relayVersion: text('relay_version').notNull(),
  network: jsonb('network').$type<{ lanAddresses: string[]; latencyMs: number | null }>().notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  /** Set when an admin enters the code: the device row it became, and its organisation. */
  claimedAt: timestamp('claimed_at', { withTimezone: true }),
  claimedDeviceId: uuid('claimed_device_id'),
  claimedOrgId: uuid('claimed_org_id'),
  /** Set when the Relay has collected its credential: the request cannot be used again. */
  collectedAt: timestamp('collected_at', { withTimezone: true }),
  createdAt: createdAt(),
});

/** Refresh-token sessions for HQ users. Identity table (no RLS); org_id records the active org. */
export const sessions = pgTable(
  'sessions',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organisations.id),
    refreshTokenHash: text('refresh_token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    replacedById: uuid('replaced_by_id'),
    userAgent: text('user_agent'),
    createdAt: createdAt(),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

// ─── Ledger ─────────────────────────────────────────────────────────────────

/** Chart of accounts, per business (the business is the accounting entity). */
export const accounts = pgTable(
  'accounts',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    type: accountType('type').notNull(),
    currency: text('currency').notNull().default('USD'),
    /** A heading for the statements ("Occupancy"); null = the type's default layout. */
    reportGroup: text('report_group'),
    /** Fed only by Tably's own flows (phase 5 decision 5): no manual lines, no rename or archive. */
    isSystem: boolean('is_system').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    /** What it is on the cash flow statement: cash, operating, investing or financing; null = by its type. */
    cashFlow: text('cash_flow'),
    /** What Tably uses it for, where its code cannot say (fixed assets): a business may have that code for its own. */
    purpose: text('purpose', {
      enum: ['asset_cost', 'asset_lost', 'asset_expense', 'asset_result'],
    }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'accounts_cash_flow_check',
      sql`${t.cashFlow} is null or ${t.cashFlow} in ('operating', 'investing', 'financing') or (${t.cashFlow} = 'cash' and ${t.type} = 'asset')`,
    ),
    check(
      'accounts_purpose_check',
      sql`${t.purpose} is null or ${t.purpose} in ('asset_cost', 'asset_lost', 'asset_expense', 'asset_result')`,
    ),
    unique('accounts_business_purpose_unique').on(t.businessId, t.purpose),
    unique('accounts_business_code_unique').on(t.businessId, t.code),
    unique('accounts_id_org_unique').on(t.id, t.orgId),
    foreignKey({
      name: 'accounts_business_fk',
      columns: [t.businessId, t.orgId],
      foreignColumns: [businesses.id, businesses.orgId],
    }),
  ],
);

/** Every change of an account: which, what, who and when. Insert-only. */
export const accountChanges = pgTable(
  'account_changes',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    accountId: uuid('account_id').notNull(),
    field: text('field').notNull(),
    before: text('before'),
    after: text('after'),
    byMembershipId: uuid('by_membership_id').notNull(),
    byName: text('by_name').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('account_changes_account_idx').on(t.accountId, t.createdAt),
    businessFk('account_changes_business_fk', t),
    foreignKey({
      name: 'account_changes_account_fk',
      columns: [t.accountId, t.orgId],
      foreignColumns: [accounts.id, accounts.orgId],
    }),
    foreignKey({
      name: 'account_changes_by_fk',
      columns: [t.byMembershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    check(
      'account_changes_field_check',
      sql`${t.field} in ('name', 'report_group', 'cash_flow', 'is_active')`,
    ),
  ],
);

/**
 * Posted journal entries are immutable (no UPDATE/DELETE: enforced by grants and triggers).
 * Corrections are new entries with reverses_entry_id set.
 */
export const journalEntries = pgTable(
  'journal_entries',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id'),
    entryDate: date('entry_date', { mode: 'string' }).notNull(),
    /** The day it happened, when that month was already locked and it posted on the first open day instead. */
    lateOf: date('late_of', { mode: 'string' }),
    description: text('description').notNull(),
    currency: text('currency').notNull().default('USD'),
    sourceType: text('source_type'),
    sourceId: text('source_id'),
    reversesEntryId: uuid('reverses_entry_id'),
    postedAt: timestamp('posted_at', { withTimezone: true }).notNull().defaultNow(),
    /**
     * Sequential per business (JE-000123), gapless. Set at commit by a deferred trigger from journal_counters (null
     * until then, whatever the insert says), so the counter is locked only for the last instant of the posting.
     */
    entryNo: integer('entry_no'),
  },
  (t) => [
    unique('journal_entries_id_org_unique').on(t.id, t.orgId),
    foreignKey({
      name: 'journal_entries_business_fk',
      columns: [t.businessId, t.orgId],
      foreignColumns: [businesses.id, businesses.orgId],
    }),
    foreignKey({
      name: 'journal_entries_location_fk',
      columns: [t.locationId, t.orgId],
      foreignColumns: [locations.id, locations.orgId],
    }),
    foreignKey({
      name: 'journal_entries_reverses_fk',
      columns: [t.reversesEntryId, t.orgId],
      foreignColumns: [t.id, t.orgId],
    }),
    // Idempotency: one entry per business per source document.
    uniqueIndex('journal_entries_source_unique')
      .on(t.businessId, t.sourceType, t.sourceId)
      .where(
        sql`${t.sourceType} IS NOT NULL AND ${t.sourceId} IS NOT NULL AND ${t.reversesEntryId} IS NULL`,
      ),
    index('journal_entries_business_date_idx').on(t.businessId, t.entryDate),
    index('journal_entries_late_idx')
      .on(t.businessId, t.lateOf)
      .where(sql`${t.lateOf} is not null`),
    check('journal_entries_late_before', sql`${t.lateOf} < ${t.entryDate}`),
    unique('journal_entries_business_no_unique').on(t.businessId, t.entryNo),
  ],
);

/** The last journal entry number of each business (see journal_entries.entry_no). Written only by the trigger. */
export const journalCounters = pgTable(
  'journal_counters',
  {
    businessId: uuid('business_id').primaryKey(),
    orgId: orgId(),
    lastNo: integer('last_no').notNull(),
  },
  (t) => [
    foreignKey({
      name: 'journal_counters_business_fk',
      columns: [t.businessId, t.orgId],
      foreignColumns: [businesses.id, businesses.orgId],
    }),
  ],
);

export const journalLines = pgTable(
  'journal_lines',
  {
    id: id(),
    orgId: orgId(),
    entryId: uuid('entry_id').notNull(),
    lineNo: integer('line_no').notNull(),
    accountId: uuid('account_id').notNull(),
    debitMinor: minor('debit_minor').notNull().default(0),
    creditMinor: minor('credit_minor').notNull().default(0),
    memo: text('memo'),
  },
  (t) => [
    unique('journal_lines_entry_line_unique').on(t.entryId, t.lineNo),
    unique('journal_lines_id_org_unique').on(t.id, t.orgId),
    foreignKey({
      name: 'journal_lines_entry_fk',
      columns: [t.entryId, t.orgId],
      foreignColumns: [journalEntries.id, journalEntries.orgId],
    }),
    foreignKey({
      name: 'journal_lines_account_fk',
      columns: [t.accountId, t.orgId],
      foreignColumns: [accounts.id, accounts.orgId],
    }),
    check(
      'journal_lines_one_side',
      sql`${t.debitMinor} >= 0 AND ${t.creditMinor} >= 0 AND ((${t.debitMinor} > 0) <> (${t.creditMinor} > 0))`,
    ),
    index('journal_lines_account_idx').on(t.accountId),
  ],
);

// ─── Menu ───────────────────────────────────────────────────────────────────
// The menu belongs to a business (all its locations share it); locations can override price and
// availability per item. Order lines snapshot names, prices and tax rates, so editing the menu
// never rewrites past orders.

const businessFk = (name: string, t: { businessId: AnyPgColumn; orgId: AnyPgColumn }) =>
  foreignKey({
    name,
    columns: [t.businessId, t.orgId],
    foreignColumns: [businesses.id, businesses.orgId],
  });

/** Tax rates a business sells under, in parts per million (1_000_000 = 100%, 88_750 = 8.875%). */
export const taxCategories = pgTable(
  'tax_categories',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    name: text('name').notNull(),
    ratePpm: integer('rate_ppm').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('tax_categories_business_name_unique').on(t.businessId, t.name),
    unique('tax_categories_id_org_unique').on(t.id, t.orgId),
    businessFk('tax_categories_business_fk', t),
    check('tax_categories_rate_range', sql`${t.ratePpm} between 0 and 1000000`),
  ],
);

/** Where tickets are prepared (Kitchen, Grill, Bar...). KDS screens show one station. */
export const kitchenStations = pgTable(
  'kitchen_stations',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    name: text('name').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('kitchen_stations_business_name_unique').on(t.businessId, t.name),
    unique('kitchen_stations_id_org_unique').on(t.id, t.orgId),
    businessFk('kitchen_stations_business_fk', t),
  ],
);

export const menuCategories = pgTable(
  'menu_categories',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    name: text('name').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    /** Ledger revenue account that sales in this category post to. */
    revenueAccountId: uuid('revenue_account_id'),
    /** Discounts leave alcohol out unless they say otherwise. */
    isAlcohol: boolean('is_alcohol').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('menu_categories_business_name_unique').on(t.businessId, t.name),
    unique('menu_categories_id_org_unique').on(t.id, t.orgId),
    businessFk('menu_categories_business_fk', t),
    foreignKey({
      name: 'menu_categories_revenue_account_fk',
      columns: [t.revenueAccountId, t.orgId],
      foreignColumns: [accounts.id, accounts.orgId],
    }),
  ],
);

/** The discounts staff can give at the till (HQ > Menus > Discounts). Never deleted: ended with `is_active`. */
export const discounts = pgTable(
  'discounts',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    name: text('name').notNull(),
    kind: text('kind', { enum: ['percent', 'amount'] }).notNull(),
    /** Parts per million (100_000 = 10%), or cents. */
    value: integer('value').notNull(),
    includesAlcohol: boolean('includes_alcohol').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('discounts_business_name_unique').on(t.businessId, t.name),
    unique('discounts_id_org_unique').on(t.id, t.orgId),
    businessFk('discounts_business_fk', t),
    check(
      'discounts_value_check',
      sql`${t.value} > 0 and (${t.kind} = 'amount' or (${t.kind} = 'percent' and ${t.value} < 1000000))`,
    ),
  ],
);

// ─── customers and guest credit ──────────────────────────────────────────────

/**
 * People and companies staff added with their consent (guests of online orders are never copied in). Rows are not
 * deleted: on request the name and contact details are (`erased_at`), while their bills and amounts stay.
 */
export const customers = pgTable(
  'customers',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    name: text('name').notNull(),
    isCompany: boolean('is_company').notNull().default(false),
    phone: text('phone'),
    email: text('email'),
    note: text('note'),
    /** The day they agreed that their details are kept, and (when they did) to offers by e-mail. */
    consentOn: date('consent_on', { mode: 'string' }).notNull(),
    offersOkOn: date('offers_ok_on', { mode: 'string' }),
    /** For invoices. */
    billingAddress: text('billing_address'),
    taxNumber: text('tax_number'),
    /** Why they pay no sales tax, their certificate's number, and who said so. Nobody is exempt until somebody does. */
    exemptReason: text('exempt_reason'),
    exemptCertificate: text('exempt_certificate'),
    exemptByName: text('exempt_by_name'),
    exemptAt: timestamp('exempt_at', { withTimezone: true }),
    addedByName: text('added_by_name').notNull(),
    erasedAt: timestamp('erased_at', { withTimezone: true }),
    /**
     * A second copy of this customer, merged into them (its details are erased, its name stays for the record). Bills and
     * payments keep the id they were written with; whoever reads one follows this, so late ones from a Relay count too.
     * Always the customer kept in the end: merging that one again moves its copies along.
     */
    mergedIntoId: uuid('merged_into_id'),
    /**
     * Not a customer: the person behind a staff account. What they owe is on account 1060, never 1050. The name follows
     * theirs (a trigger); no list, segment, merge, invoice or quotation of customers has them.
     */
    membershipId: uuid('membership_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('customers_id_org_unique').on(t.id, t.orgId),
    foreignKey({
      name: 'customers_membership_fk',
      columns: [t.membershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    uniqueIndex('customers_membership_unique')
      .on(t.businessId, t.membershipId)
      .where(sql`${t.membershipId} is not null`),
    check(
      'customers_staff_check',
      sql`${t.membershipId} is null or (not ${t.isCompany} and ${t.phone} is null and ${t.email} is null and ${t.note} is null
        and ${t.offersOkOn} is null and ${t.billingAddress} is null and ${t.taxNumber} is null and ${t.exemptReason} is null
        and ${t.erasedAt} is null and ${t.mergedIntoId} is null)`,
    ),
    businessFk('customers_business_fk', t),
    foreignKey({
      name: 'customers_merged_into_fk',
      columns: [t.mergedIntoId, t.orgId],
      foreignColumns: [t.id, t.orgId],
    }),
    check(
      'customers_merged_check',
      sql`${t.mergedIntoId} is null or (${t.mergedIntoId} <> ${t.id} and ${t.erasedAt} is not null)`,
    ),
    index('customers_merged_into_idx')
      .on(t.mergedIntoId)
      .where(sql`${t.mergedIntoId} is not null`),
    check(
      'customers_erased_check',
      sql`${t.erasedAt} is null or (${t.phone} is null and ${t.email} is null and ${t.note} is null and ${t.offersOkOn} is null
        and ${t.billingAddress} is null and ${t.taxNumber} is null and ${t.exemptReason} is null)`,
    ),
    check(
      'customers_exempt_check',
      sql`(${t.exemptReason} is null) = (${t.exemptCertificate} is null)
        and (${t.exemptReason} is null) = (${t.exemptByName} is null) and (${t.exemptReason} is null) = (${t.exemptAt} is null)`,
    ),
    index('customers_business_idx').on(t.businessId, t.name),
  ],
);

const customerFk = (name: string, t: { customerId: AnyPgColumn; orgId: AnyPgColumn }) =>
  foreignKey({
    name,
    columns: [t.customerId, t.orgId],
    foreignColumns: [customers.id, customers.orgId],
  });

/** A saved group of customers (HQ > Customers > Segments): the rules only, who is in it is worked out when it is read. */
export const customerSegments = pgTable(
  'customer_segments',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    name: text('name').notNull(),
    rules: jsonb('rules').$type<SegmentRules>().notNull(),
    updatedByName: text('updated_by_name').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    businessFk('customer_segments_business_fk', t),
    uniqueIndex('customer_segments_name_unique').on(t.businessId, sql`lower(${t.name})`),
  ],
);

/** Who merged two copies of a customer, and what moved. Insert-only; no names of customers, which can be deleted. */
export const customerMerges = pgTable(
  'customer_merges',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    keptCustomerId: uuid('kept_customer_id').notNull(),
    mergedCustomerId: uuid('merged_customer_id').notNull(),
    byUserId: uuid('by_user_id')
      .notNull()
      .references(() => users.id),
    byName: text('by_name').notNull(),
    /** Paid bills of the copy, and what it owed (below zero: was in credit). */
    bills: integer('bills').notNull(),
    owedMinor: minor('owed_minor').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('customer_merges_merged_unique').on(t.mergedCustomerId),
    businessFk('customer_merges_business_fk', t),
    customerFk('customer_merges_kept_fk', { customerId: t.keptCustomerId, orgId: t.orgId }),
    customerFk('customer_merges_merged_fk', { customerId: t.mergedCustomerId, orgId: t.orgId }),
  ],
);

/** A customer's guest credit account: one, good at every location of the business. What they owe is worked out. */
export const guestAccounts = pgTable(
  'guest_accounts',
  {
    customerId: uuid('customer_id').primaryKey(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    limitMinor: minor('limit_minor').notNull(),
    /** For the bills put on it from now on; each keeps the day it was due. */
    dueDays: integer('due_days').notNull(),
    /** Put on hold by somebody. A late bill holds it too, without a row here. */
    heldAt: timestamp('held_at', { withTimezone: true }),
    heldByName: text('held_by_name'),
    holdReason: text('hold_reason'),
    openedByName: text('opened_by_name').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    businessFk('guest_accounts_business_fk', t),
    customerFk('guest_accounts_customer_fk', t),
    check(
      'guest_accounts_terms_check',
      sql`${t.limitMinor} >= 0 and ${t.dueDays} between 0 and 365`,
    ),
    check(
      'guest_accounts_hold_check',
      sql`(${t.heldAt} is null) = (${t.heldByName} is null) and (${t.heldAt} is null) = (${t.holdReason} is null)`,
    ),
    index('guest_accounts_business_idx').on(t.businessId),
  ],
);

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });

/**
 * Menu photos and the receipt logo. Always made by the API from what was uploaded (`photos.ts`): decoded, turned upright,
 * resized and written again, so the file itself (and where a phone took it) is never kept. A row never changes: another
 * photo is another id, so an id can be cached for good.
 */
export const photos = pgTable(
  'photos',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    kind: text('kind', { enum: ['menu', 'logo'] }).notNull(),
    contentType: text('content_type').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    full: bytea('full').notNull(),
    /** Small, for item cards and tablets. A logo has none: `full` is small already. */
    thumb: bytea('thumb'),
    /** A logo as a receipt printer takes it: one bit a dot, rows padded to whole bytes. */
    raster: bytea('raster'),
    rasterWidth: integer('raster_width'),
    rasterHeight: integer('raster_height'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('photos_id_org_unique').on(t.id, t.orgId),
    businessFk('photos_business_fk', t),
    check('photos_kind', sql`${t.kind} IN ('menu', 'logo')`),
  ],
);

export const menuItems = pgTable(
  'menu_items',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    categoryId: uuid('category_id').notNull(),
    taxCategoryId: uuid('tax_category_id').notNull(),
    stationId: uuid('station_id'),
    name: text('name').notNull(),
    description: text('description'),
    /** Price in minor units (cents), before tax. */
    basePriceMinor: minor('base_price_minor').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    /** Shown on the online storefront (phase 7 slice 3). */
    online: boolean('online').notNull().default(true),
    photoId: uuid('photo_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('menu_items_category_name_unique').on(t.categoryId, t.name),
    unique('menu_items_id_org_unique').on(t.id, t.orgId),
    businessFk('menu_items_business_fk', t),
    foreignKey({
      name: 'menu_items_category_fk',
      columns: [t.categoryId, t.orgId],
      foreignColumns: [menuCategories.id, menuCategories.orgId],
    }),
    foreignKey({
      name: 'menu_items_tax_category_fk',
      columns: [t.taxCategoryId, t.orgId],
      foreignColumns: [taxCategories.id, taxCategories.orgId],
    }),
    foreignKey({
      name: 'menu_items_station_fk',
      columns: [t.stationId, t.orgId],
      foreignColumns: [kitchenStations.id, kitchenStations.orgId],
    }),
    foreignKey({
      name: 'menu_items_photo_fk',
      columns: [t.photoId, t.orgId],
      foreignColumns: [photos.id, photos.orgId],
    }),
    check('menu_items_price_non_negative', sql`${t.basePriceMinor} >= 0`),
    index('menu_items_business_idx').on(t.businessId),
  ],
);

/** A location can sell an item at a different price, or not at all. */
export const itemLocationOverrides = pgTable(
  'item_location_overrides',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    itemId: uuid('item_id').notNull(),
    locationId: uuid('location_id').notNull(),
    priceMinor: minor('price_minor'),
    isAvailable: boolean('is_available').notNull().default(true),
    /** When it last sold out or came back: a Relay's older change that syncs late never undoes a newer one. */
    availabilityAt: timestamp('availability_at', { withTimezone: true }),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('item_overrides_item_location_unique').on(t.itemId, t.locationId),
    businessFk('item_overrides_business_fk', t),
    foreignKey({
      name: 'item_overrides_item_fk',
      columns: [t.itemId, t.orgId],
      foreignColumns: [menuItems.id, menuItems.orgId],
    }),
    foreignKey({
      name: 'item_overrides_location_fk',
      columns: [t.locationId, t.orgId],
      foreignColumns: [locations.id, locations.orgId],
    }),
    check(
      'item_overrides_price_non_negative',
      sql`${t.priceMinor} is null or ${t.priceMinor} >= 0`,
    ),
  ],
);

/** e.g. "Cooking" (choose 1), "Extras" (choose up to 3). min_select > 0 makes it required. */
export const modifierGroups = pgTable(
  'modifier_groups',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    name: text('name').notNull(),
    minSelect: integer('min_select').notNull().default(0),
    maxSelect: integer('max_select').notNull().default(1),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('modifier_groups_business_name_unique').on(t.businessId, t.name),
    unique('modifier_groups_id_org_unique').on(t.id, t.orgId),
    businessFk('modifier_groups_business_fk', t),
    check(
      'modifier_groups_select_range',
      sql`${t.minSelect} >= 0 and ${t.maxSelect} >= 1 and ${t.minSelect} <= ${t.maxSelect}`,
    ),
  ],
);

export const modifierOptions = pgTable(
  'modifier_options',
  {
    id: id(),
    orgId: orgId(),
    groupId: uuid('group_id').notNull(),
    name: text('name').notNull(),
    /** Added to the item price (may be negative, e.g. "no cheese"), priced like the item. */
    priceDeltaMinor: minor('price_delta_minor').notNull().default(0),
    sortOrder: integer('sort_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
  },
  (t) => [
    unique('modifier_options_group_name_unique').on(t.groupId, t.name),
    unique('modifier_options_id_org_unique').on(t.id, t.orgId),
    foreignKey({
      name: 'modifier_options_group_fk',
      columns: [t.groupId, t.orgId],
      foreignColumns: [modifierGroups.id, modifierGroups.orgId],
    }),
  ],
);

export const itemModifierGroups = pgTable(
  'item_modifier_groups',
  {
    orgId: orgId(),
    itemId: uuid('item_id').notNull(),
    groupId: uuid('group_id').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (t) => [
    primaryKey({ name: 'item_modifier_groups_pk', columns: [t.itemId, t.groupId] }),
    foreignKey({
      name: 'item_modifier_groups_item_fk',
      columns: [t.itemId, t.orgId],
      foreignColumns: [menuItems.id, menuItems.orgId],
    }),
    foreignKey({
      name: 'item_modifier_groups_group_fk',
      columns: [t.groupId, t.orgId],
      foreignColumns: [modifierGroups.id, modifierGroups.orgId],
    }),
  ],
);

// ─── Floor plan & orders ────────────────────────────────────────────────────

/** A table on a location's floor plan. posX/posY are percentages (0-100) of the floor area. */
export const diningTables = pgTable(
  'dining_tables',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    name: text('name').notNull(),
    area: text('area').notNull().default('Main'),
    seats: integer('seats').notNull().default(2),
    posX: integer('pos_x').notNull().default(0),
    posY: integer('pos_y').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // Only tables in use: a removed one stays for its old orders and frees its name.
    uniqueIndex('dining_tables_active_name_unique')
      .on(t.locationId, t.name)
      .where(sql`${t.isActive}`),
    unique('dining_tables_id_org_unique').on(t.id, t.orgId),
    businessFk('dining_tables_business_fk', t),
    foreignKey({
      name: 'dining_tables_location_fk',
      columns: [t.locationId, t.orgId],
      foreignColumns: [locations.id, locations.orgId],
    }),
    check('dining_tables_seats_check', sql`${t.seats} between 1 and 50`),
  ],
);

/**
 * How an area of the floor is drawn: what stands in the room, and a few words about it. Decoration only. An area is the
 * name its tables carry; one without a row here is plain.
 */
export const floorRooms = pgTable(
  'floor_rooms',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    area: text('area').notNull(),
    background: text('background', { enum: ROOM_BACKGROUNDS }).notNull(),
    description: text('description').notNull().default(''),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('floor_rooms_area_unique').on(t.locationId, t.area),
    businessFk('floor_rooms_business_fk', t),
    foreignKey({
      name: 'floor_rooms_location_fk',
      columns: [t.locationId, t.orgId],
      foreignColumns: [locations.id, locations.orgId],
    }),
    check(
      'floor_rooms_background_check',
      sql`${t.background} in ('plain', 'bar', 'dining', 'pods', 'private', 'garden', 'terrace')`,
    ),
    check('floor_rooms_description_check', sql`char_length(${t.description}) <= 60`),
  ],
);

/** Last order number handed out for a location's trading day (numbers restart each day). */
export const orderCounters = pgTable(
  'order_counters',
  {
    orgId: orgId(),
    locationId: uuid('location_id').notNull(),
    tradingDay: date('trading_day', { mode: 'string' }).notNull(),
    lastNumber: integer('last_number').notNull().default(0),
  },
  (t) => [
    primaryKey({ name: 'order_counters_pk', columns: [t.locationId, t.tradingDay] }),
    foreignKey({
      name: 'order_counters_location_fk',
      columns: [t.locationId, t.orgId],
      foreignColumns: [locations.id, locations.orgId],
    }),
  ],
);

export const orders = pgTable(
  'orders',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    orderNumber: integer('order_number').notNull(),
    tradingDay: date('trading_day', { mode: 'string' }).notNull(),
    type: text('type').notNull().default('dine_in'),
    status: text('status').notNull().default('open'),
    tableId: uuid('table_id'),
    /** The table's floor area when the order was made (or moved to it): moving a table later changes no past sale. */
    tableArea: text('table_area'),
    covers: integer('covers').notNull().default(1),
    note: text('note'),
    /** Snapshot of the business currency when the order opened. */
    currency: text('currency').notNull().default('USD'),
    /** Bumped on every change; clients send it back so concurrent edits are detected. */
    version: integer('version').notNull().default(1),
    openedByMembershipId: uuid('opened_by_membership_id').notNull(),
    openedByName: text('opened_by_name').notNull(),
    openedAt: timestamp('opened_at', { withTimezone: true }).notNull().defaultNow(),
    /** Whose bill it is since it was handed over; null = whoever opened it (docs/phase-10-plan.md part 2). */
    serverMembershipId: uuid('server_membership_id'),
    serverName: text('server_name'),
    /** Its items went to this bill, so it is closed as `void` with none left. */
    mergedInto: jsonb('merged_into').$type<{ orderId: string; orderNumber: number }>(),
    /** A tablet is splitting it: nothing is moved off or onto it meanwhile. */
    splitAt: timestamp('split_at', { withTimezone: true }),
    /** The first print of its paid receipt, and which print that was: every other says COPY. */
    receiptPrintedAt: timestamp('receipt_printed_at', { withTimezone: true }),
    receiptPrintId: uuid('receipt_print_id'),
    /** The guests asked for the bill; taken back when something is added. */
    billRequestedAt: timestamp('bill_requested_at', { withTimezone: true }),
    /** The discount on the whole bill as it was given (a snapshot); its amount is worked out from the bill. */
    discount: jsonb('discount').$type<GivenDiscount>(),
    /** The customer whose bill it is, when staff said so or it went on their account. */
    customerId: uuid('customer_id'),
    /** Who a delivery goes to. A guest's details: emptied after `GUEST_DATA_RETENTION_DAYS` (`online/retention.ts`). */
    delivery: jsonb('delivery').$type<Delivery>(),
    /**
     * The Relay that wrote the bill last, and the version it wrote (`relay/apply.ts`): another Relay's change has to build on a
     * newer one. Null: no Relay did since this is kept. A note for comparing, so no foreign key.
     */
    relayDeviceId: uuid('relay_device_id'),
    relayVersion: integer('relay_version'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('orders_number_unique').on(t.locationId, t.tradingDay, t.orderNumber),
    unique('orders_id_org_unique').on(t.id, t.orgId),
    // one open order per table
    uniqueIndex('orders_open_table_unique')
      .on(t.tableId)
      .where(sql`${t.status} = 'open' and ${t.tableId} is not null`),
    businessFk('orders_business_fk', t),
    customerFk('orders_customer_fk', t),
    index('orders_customer_idx')
      .on(t.customerId)
      .where(sql`${t.customerId} is not null`),
    foreignKey({
      name: 'orders_location_fk',
      columns: [t.locationId, t.orgId],
      foreignColumns: [locations.id, locations.orgId],
    }),
    foreignKey({
      name: 'orders_table_fk',
      columns: [t.tableId, t.orgId],
      foreignColumns: [diningTables.id, diningTables.orgId],
    }),
    foreignKey({
      name: 'orders_opened_by_fk',
      columns: [t.openedByMembershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    foreignKey({
      name: 'orders_server_fk',
      columns: [t.serverMembershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    check('orders_type_check', sql`${t.type} in ('dine_in', 'takeaway', 'delivery')`),
    check('orders_delivery_check', sql`${t.delivery} is null or ${t.type} = 'delivery'`),
    check('orders_status_check', sql`${t.status} in ('open', 'paid', 'void')`),
    index('orders_location_status_idx').on(t.locationId, t.status),
    index('orders_location_day_idx').on(t.locationId, t.tradingDay),
    index('orders_delivery_idx')
      .on(t.openedAt)
      .where(sql`${t.delivery} is not null`),
  ],
);

/** A batch of lines sent to one kitchen station at once: what a KDS screen shows. */
export const kitchenTickets = pgTable(
  'kitchen_tickets',
  {
    id: id(),
    orgId: orgId(),
    locationId: uuid('location_id').notNull(),
    orderId: uuid('order_id').notNull(),
    stationId: uuid('station_id'),
    status: text('status').notNull().default('new'),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
    doneAt: timestamp('done_at', { withTimezone: true }),
    /** When the kitchen took the finished ticket off its screen; null while it waits there. Says nothing about the food. */
    bumpedAt: timestamp('bumped_at', { withTimezone: true }),
    /** Cut off this ticket when part of it moved to another bill: the food was sent once, so it is counted there. */
    splitFromId: uuid('split_from_id'),
  },
  (t) => [
    unique('kitchen_tickets_id_org_unique').on(t.id, t.orgId),
    foreignKey({
      name: 'kitchen_tickets_location_fk',
      columns: [t.locationId, t.orgId],
      foreignColumns: [locations.id, locations.orgId],
    }),
    foreignKey({
      name: 'kitchen_tickets_order_fk',
      columns: [t.orderId, t.orgId],
      foreignColumns: [orders.id, orders.orgId],
    }),
    foreignKey({
      name: 'kitchen_tickets_station_fk',
      columns: [t.stationId, t.orgId],
      foreignColumns: [kitchenStations.id, kitchenStations.orgId],
    }),
    check('kitchen_tickets_status_check', sql`${t.status} in ('new', 'done')`),
    index('kitchen_tickets_open_idx').on(t.locationId, t.stationId, t.status),
    index('kitchen_tickets_order_idx').on(t.orderId),
    index('kitchen_tickets_done_idx').on(t.locationId, t.doneAt),
  ],
);

/** What was ordered. Name, price, tax rate and modifiers are snapshots: menu edits never rewrite history. */
export const orderLines = pgTable(
  'order_lines',
  {
    id: id(),
    orgId: orgId(),
    orderId: uuid('order_id').notNull(),
    menuItemId: uuid('menu_item_id'),
    name: text('name').notNull(),
    quantity: integer('quantity').notNull().default(1),
    /** Per unit, modifiers included, priced as the order says (tax in or on top). */
    unitPriceMinor: minor('unit_price_minor').notNull(),
    taxRatePpm: integer('tax_rate_ppm').notNull(),
    /** Revenue account for the ledger, copied from the category when the line was added. */
    revenueAccountId: uuid('revenue_account_id'),
    seat: integer('seat'),
    course: integer('course').notNull().default(1),
    note: text('note'),
    modifiers: jsonb('modifiers')
      .$type<{ optionId: string; groupName: string; name: string; priceDeltaMinor: number }[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    status: text('status').notNull().default('pending'),
    stationId: uuid('station_id'),
    ticketId: uuid('ticket_id'),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    voidReason: text('void_reason'),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidedByName: text('voided_by_name'),
    /** The manager whose PIN approved the void, when the person voiding could not. */
    voidApprovedByName: text('void_approved_by_name'),
    /** The kitchen screen whose request ("Can't make this") took the place of that PIN. */
    voidAskedByName: text('void_asked_by_name'),
    /** How far the kitchen is with it, whether it was served, and the kitchen's last request. Never read for money or stock. */
    kitchen: jsonb('kitchen').$type<LineKitchen>(),
    /** What was given free of it (complimentary): how many, why, who and who approved. Empty = all charged for. */
    comps: jsonb('comps')
      .$type<
        {
          quantity: number;
          reason: string;
          at: string;
          byName: string;
          approvedByName: string | null;
        }[]
      >()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** From a category marked as alcohol when it was added. */
    alcohol: boolean('alcohol').notNull().default(false),
    /** The discount on this item as it was given. */
    discount: jsonb('discount').$type<GivenDiscount>(),
    /** Discounts it brought from another bill, as amounts. */
    carried: jsonb('carried').$type<CarriedDiscounts>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('order_lines_id_org_unique').on(t.id, t.orgId),
    foreignKey({
      name: 'order_lines_order_fk',
      columns: [t.orderId, t.orgId],
      foreignColumns: [orders.id, orders.orgId],
    }),
    foreignKey({
      name: 'order_lines_item_fk',
      columns: [t.menuItemId, t.orgId],
      foreignColumns: [menuItems.id, menuItems.orgId],
    }),
    foreignKey({
      name: 'order_lines_station_fk',
      columns: [t.stationId, t.orgId],
      foreignColumns: [kitchenStations.id, kitchenStations.orgId],
    }),
    foreignKey({
      name: 'order_lines_ticket_fk',
      columns: [t.ticketId, t.orgId],
      foreignColumns: [kitchenTickets.id, kitchenTickets.orgId],
    }),
    check('order_lines_quantity_check', sql`${t.quantity} > 0`),
    check('order_lines_price_check', sql`${t.unitPriceMinor} >= 0`),
    check('order_lines_comps_check', sql`jsonb_typeof(${t.comps}) = 'array'`),
    check('order_lines_status_check', sql`${t.status} in ('pending', 'sent', 'void')`),
    index('order_lines_order_idx').on(t.orderId),
    index('order_lines_ticket_idx').on(t.ticketId),
    index('order_lines_voided_idx')
      .on(t.voidedAt)
      .where(sql`${t.status} = 'void'`),
  ],
);

/** Tables protected by org_id row-level security (organisations itself is matched on id). */
/**
 * A cash drawer session: opened with a float, closed with a counted amount. Cash payments and cash
 * refunds need an open shift and belong to it, so the expected cash in the drawer is known.
 */
export const shifts = pgTable(
  'shifts',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    drawerName: text('drawer_name').notNull().default('Drawer 1'),
    status: text('status').notNull().default('open'),
    openingFloatMinor: minor('opening_float_minor').notNull(),
    openedByMembershipId: uuid('opened_by_membership_id').notNull(),
    openedByName: text('opened_by_name').notNull(),
    openedAt: timestamp('opened_at', { withTimezone: true }).notNull().defaultNow(),
    /**
     * Blind count, saved when it is submitted (the API hides the expected cash until then); no cash moves
     * after it and close uses it. What the drawer should hold, what was counted (and how), the difference.
     */
    countedAt: timestamp('counted_at', { withTimezone: true }),
    countedByName: text('counted_by_name'),
    expectedMinor: minor('expected_minor'),
    countedMinor: minor('counted_minor'),
    differenceMinor: minor('difference_minor'),
    countDetail: jsonb('count_detail').$type<Record<string, number>>(),
    closedByName: text('closed_by_name'),
    closeApprovedByName: text('close_approved_by_name'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
  },
  (t) => [
    unique('shifts_id_org_unique').on(t.id, t.orgId),
    businessFk('shifts_business_fk', t),
    foreignKey({
      name: 'shifts_location_fk',
      columns: [t.locationId, t.orgId],
      foreignColumns: [locations.id, locations.orgId],
    }),
    foreignKey({
      name: 'shifts_opened_by_fk',
      columns: [t.openedByMembershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    check('shifts_status_check', sql`${t.status} in ('open', 'closed')`),
    check('shifts_float_non_negative', sql`${t.openingFloatMinor} >= 0`),
    check(
      'shifts_closed_complete',
      sql`${t.status} = 'open' or (${t.closedAt} is not null and ${t.countedMinor} is not null and ${t.expectedMinor} is not null)`,
    ),
    // One open drawer per location.
    uniqueIndex('shifts_open_location_unique')
      .on(t.locationId)
      .where(sql`${t.status} = 'open'`),
  ],
);

/** Cash put into or taken out of a drawer during a shift (paid in / paid out), with a reason. */
export const cashMovements = pgTable(
  'cash_movements',
  {
    id: id(),
    orgId: orgId(),
    shiftId: uuid('shift_id').notNull(),
    kind: text('kind').notNull(),
    amountMinor: minor('amount_minor').notNull(),
    reason: text('reason').notNull(),
    createdByName: text('created_by_name').notNull(),
    approvedByName: text('approved_by_name'),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'cash_movements_shift_fk',
      columns: [t.shiftId, t.orgId],
      foreignColumns: [shifts.id, shifts.orgId],
    }),
    unique('cash_movements_id_org_unique').on(t.id, t.orgId),
    check('cash_movements_kind_check', sql`${t.kind} in ('in', 'out')`),
    check('cash_movements_amount_positive', sql`${t.amountMinor} > 0`),
    index('cash_movements_shift_idx').on(t.shiftId),
  ],
);

/**
 * Money taken for an order. Cash keeps what was handed over and the change; card payments are taken
 * on a separate card machine and recorded here with at most its approval code (never card numbers).
 * Rows are never changed or deleted (refunds will be their own records).
 */
export const payments = pgTable(
  'payments',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    orderId: uuid('order_id').notNull(),
    /** The drawer shift open when it was taken (required for cash). */
    shiftId: uuid('shift_id'),
    /** A refund is a new reversing record, never an edit of the payment it gives back. */
    kind: text('kind').notNull().default('payment'),
    method: text('method').notNull(),
    /** What this payment puts towards the bill. */
    amountMinor: minor('amount_minor').notNull(),
    /** Tip given with this payment: on top of the amount, held for staff (tips payable), not sales. */
    tipMinor: minor('tip_minor').notNull().default(0),
    /** Cash handed over (cash only): amount + tip + change. */
    tenderedMinor: minor('tendered_minor'),
    changeMinor: minor('change_minor').notNull().default(0),
    /** Approval code from the card machine, if staff typed it. */
    reference: text('reference'),
    /** Which part of a split bill this paid ("Seat 2", "Guest 1", "1 of 3"). */
    label: text('label'),
    takenByMembershipId: uuid('taken_by_membership_id').notNull(),
    takenByName: text('taken_by_name').notNull(),
    /** Refunds: why, and the manager who approved it. */
    reason: text('reason'),
    approvedByName: text('approved_by_name'),
    /** Guest credit (`account`): whose account it went on (or a refund went back to), and when it is due. */
    customerId: uuid('customer_id'),
    dueOn: date('due_on', { mode: 'string' }),
    /** A waiter took it where payments are checked: `payment_checks` has what was said about it. */
    toCheck: boolean('to_check').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    unique('payments_id_org_unique').on(t.id, t.orgId),
    index('payments_to_check_idx')
      .on(t.locationId, t.createdAt)
      .where(sql`${t.toCheck}`),
    customerFk('payments_customer_fk', t),
    check(
      'payments_account_check',
      sql`(${t.method} = 'account') = (${t.customerId} is not null) and (${t.method} = 'account' and ${t.kind} = 'payment') = (${t.dueOn} is not null) and (${t.method} <> 'account' or ${t.kind} = 'refund' or ${t.tipMinor} = 0)`,
    ),
    index('payments_customer_idx')
      .on(t.customerId)
      .where(sql`${t.customerId} is not null`),
    businessFk('payments_business_fk', t),
    foreignKey({
      name: 'payments_location_fk',
      columns: [t.locationId, t.orgId],
      foreignColumns: [locations.id, locations.orgId],
    }),
    foreignKey({
      name: 'payments_shift_fk',
      columns: [t.shiftId, t.orgId],
      foreignColumns: [shifts.id, shifts.orgId],
    }),
    check('payments_cash_needs_shift', sql`${t.method} <> 'cash' or ${t.shiftId} is not null`),
    foreignKey({
      name: 'payments_order_fk',
      columns: [t.orderId, t.orgId],
      foreignColumns: [orders.id, orders.orgId],
    }),
    foreignKey({
      name: 'payments_taken_by_fk',
      columns: [t.takenByMembershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    check('payments_method_check', sql`${t.method} in ('cash', 'card', 'account')`),
    check('payments_kind_check', sql`${t.kind} in ('payment', 'refund')`),
    check('payments_refund_reason', sql`${t.kind} = 'payment' or ${t.reason} is not null`),
    // Only a tip can go back in money when the bill itself was on an account.
    check(
      'payments_amount_positive',
      sql`${t.amountMinor} > 0 or (${t.kind} = 'refund' and ${t.amountMinor} = 0 and ${t.tipMinor} > 0)`,
    ),
    check('payments_tip_non_negative', sql`${t.tipMinor} >= 0`),
    check(
      'payments_cash_change',
      sql`(${t.kind} = 'refund' and ${t.tenderedMinor} is null and ${t.changeMinor} = 0) or (${t.kind} = 'payment' and ${t.method} = 'cash' and ${t.tenderedMinor} is not null and ${t.tenderedMinor} = ${t.amountMinor} + ${t.tipMinor} + ${t.changeMinor} and ${t.changeMinor} >= 0) or (${t.kind} = 'payment' and ${t.method} in ('card', 'account') and ${t.tenderedMinor} is null and ${t.changeMinor} = 0)`,
    ),
    index('payments_order_idx').on(t.orderId),
    // The bell looks for new refunds every few seconds.
    index('payments_refund_idx')
      .on(t.locationId, t.createdAt)
      .where(sql`${t.kind} = 'refund'`),
  ],
);

/**
 * What somebody with `payments:confirm` said about a payment a waiter took (docs/phase-10-plan.md part 3): confirmed, or a
 * problem, each once. Insert-only, and it changes nothing: not the payment, the bill or the books. The id is the tablet's.
 */
export const paymentChecks = pgTable(
  'payment_checks',
  {
    id: uuid('id').primaryKey(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    orderId: uuid('order_id').notNull(),
    paymentId: uuid('payment_id').notNull(),
    outcome: text('outcome', { enum: PAYMENT_CHECK_OUTCOMES }).notNull(),
    note: text('note'),
    byMembershipId: uuid('by_membership_id').notNull(),
    byName: text('by_name').notNull(),
    checkedAt: timestamp('checked_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    businessFk('payment_checks_business_fk', t),
    foreignKey({
      name: 'payment_checks_location_fk',
      columns: [t.locationId, t.orgId],
      foreignColumns: [locations.id, locations.orgId],
    }),
    foreignKey({
      name: 'payment_checks_order_fk',
      columns: [t.orderId, t.orgId],
      foreignColumns: [orders.id, orders.orgId],
    }),
    foreignKey({
      name: 'payment_checks_payment_fk',
      columns: [t.paymentId, t.orgId],
      foreignColumns: [payments.id, payments.orgId],
    }),
    foreignKey({
      name: 'payment_checks_by_fk',
      columns: [t.byMembershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    uniqueIndex('payment_checks_once').on(t.paymentId, t.outcome),
    check('payment_checks_outcome_check', sql`${t.outcome} in ('confirmed', 'problem')`),
    check(
      'payment_checks_problem_note',
      sql`${t.outcome} = 'confirmed' or length(coalesce(${t.note}, '')) > 0`,
    ),
  ],
);

/**
 * Closing a drawer from HQ (docs/phase-10-plan.md part 3): who asked, the cash they counted, what they saw and why. At a
 * location without a Relay it is `done` with the drawer, in one transaction. With one, the cloud only asks: the Relay closes
 * the drawer and its event makes this `done`. What was asked never changes; the outcome moves forward only (trigger).
 */
export const hqShiftCloses = pgTable(
  'hq_shift_closes',
  {
    id: uuid('id').primaryKey(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    shiftId: uuid('shift_id').notNull(),
    countedMinor: minor('counted_minor').notNull(),
    seenExpectedMinor: minor('seen_expected_minor').notNull(),
    seenCountedMinor: minor('seen_counted_minor'),
    reason: text('reason').notNull(),
    status: text('status', { enum: HQ_CLOSE_STATUSES }).notNull().default('waiting'),
    /** Why the Relay did not do it. */
    detail: text('detail'),
    requestedByMembershipId: uuid('requested_by_membership_id').notNull(),
    requestedByName: text('requested_by_name').notNull(),
    createdAt: createdAt(),
    /** When the Relay was given it. */
    handedAt: timestamp('handed_at', { withTimezone: true }),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (t) => [
    businessFk('hq_shift_closes_business_fk', t),
    foreignKey({
      name: 'hq_shift_closes_location_fk',
      columns: [t.locationId, t.orgId],
      foreignColumns: [locations.id, locations.orgId],
    }),
    foreignKey({
      name: 'hq_shift_closes_shift_fk',
      columns: [t.shiftId, t.orgId],
      foreignColumns: [shifts.id, shifts.orgId],
    }),
    foreignKey({
      name: 'hq_shift_closes_by_fk',
      columns: [t.requestedByMembershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    check(
      'hq_shift_closes_status_check',
      sql`${t.status} in ('waiting', 'done', 'refused', 'expired')`,
    ),
    check('hq_shift_closes_counted_check', sql`${t.countedMinor} >= 0`),
    check('hq_shift_closes_reason_check', sql`length(${t.reason}) >= 3`),
    index('hq_shift_closes_shift_idx').on(t.shiftId, t.createdAt),
    // One asked at a time, and a drawer is closed once.
    uniqueIndex('hq_shift_closes_waiting_unique')
      .on(t.shiftId)
      .where(sql`${t.status} = 'waiting'`),
    uniqueIndex('hq_shift_closes_done_unique')
      .on(t.shiftId)
      .where(sql`${t.status} = 'done'`),
    index('hq_shift_closes_location_waiting_idx')
      .on(t.locationId)
      .where(sql`${t.status} = 'waiting'`),
  ],
);

/** What a refund gave back, line by line: quantity, and the net and tax returned for it. */
export const refundLines = pgTable(
  'refund_lines',
  {
    id: id(),
    orgId: orgId(),
    paymentId: uuid('payment_id').notNull(),
    orderLineId: uuid('order_line_id').notNull(),
    quantity: integer('quantity').notNull(),
    netMinor: minor('net_minor').notNull(),
    taxMinor: minor('tax_minor').notNull(),
    /** The discount on what was given back: it is no longer given. */
    discountMinor: minor('discount_minor').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'refund_lines_payment_fk',
      columns: [t.paymentId, t.orgId],
      foreignColumns: [payments.id, payments.orgId],
    }),
    foreignKey({
      name: 'refund_lines_order_line_fk',
      columns: [t.orderLineId, t.orgId],
      foreignColumns: [orderLines.id, orderLines.orgId],
    }),
    // 0: part of an item given back in several ways, counted on one of them.
    check('refund_lines_quantity_positive', sql`${t.quantity} >= 0`),
    check(
      'refund_lines_amounts',
      sql`${t.netMinor} >= 0 and ${t.taxMinor} >= 0 and ${t.discountMinor} >= 0`,
    ),
    index('refund_lines_order_line_idx').on(t.orderLineId),
  ],
);

/**
 * Up-sync (Relay plan §6): how far each Relay's event stream has been applied in the cloud. A batch is applied
 * in seq order in one transaction that also moves `last_seq`, so a seq at or below it is a retry and is skipped.
 */
export const relayStreams = pgTable(
  'relay_streams',
  {
    /** The Relay (a `devices` row of kind relay). */
    deviceId: uuid('device_id')
      .primaryKey()
      .references(() => devices.id),
    orgId: orgId(),
    locationId: uuid('location_id').notNull(),
    lastSeq: bigint('last_seq', { mode: 'number' }).notNull().default(0),
    /** When the last batch (or empty heartbeat batch) arrived. */
    lastBatchAt: timestamp('last_batch_at', { withTimezone: true }),
    /** When the last event was applied. */
    lastAppliedAt: timestamp('last_applied_at', { withTimezone: true }),
    /** Cloud clock minus the Relay clock, measured on the last batch (positive: the Relay is behind). */
    clockOffsetMs: integer('clock_offset_ms'),
    /** What the Relay said was still queued after its last batch (for HQ's Relay card). */
    queuePending: integer('queue_pending').notNull().default(0),
    queueOldestAt: timestamp('queue_oldest_at', { withTimezone: true }),
    /** The Relay's version and automatic-update state, from its last batch (`RelaySoftware`). */
    softwareVersion: text('software_version'),
    software: jsonb('software').$type<RelaySoftware>(),
    /** Its printers as of its last batch (null: a Relay too old to report them). The Relay keeps the list. */
    printers: jsonb('printers').$type<RelayPrinter[]>(),
    printersAt: timestamp('printers_at', { withTimezone: true }),
    /** When somebody last looked at one of HQ's kitchen pages: the Relay then syncs more often. */
    kitchenWatchedAt: timestamp('kitchen_watched_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'relay_streams_location_fk',
      columns: [t.locationId, t.orgId],
      foreignColumns: [locations.id, locations.orgId],
    }),
    check('relay_streams_last_seq_check', sql`${t.lastSeq} >= 0`),
  ],
);

/**
 * Taps in HQ's kitchen pages at a location with a Relay, which alone changes its tickets: handed over with the answer to its
 * next batch and done there once, by id. The ticket here changes with the Relay's event, not with this row. A note between
 * the two, not a record: rows that ended are deleted after a day.
 */
export const hqKitchenCommands = pgTable(
  'hq_kitchen_commands',
  {
    id: uuid('id').primaryKey(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    action: text('action', { enum: HQ_KITCHEN_ACTIONS }).notNull(),
    /** Null for a recall. */
    ticketId: uuid('ticket_id'),
    steps: jsonb('steps').$type<HqKitchenStep[]>(),
    status: text('status', { enum: HQ_KITCHEN_STATUSES }).notNull().default('waiting'),
    /** Why the Relay did not do it. */
    detail: text('detail'),
    requestedByMembershipId: uuid('requested_by_membership_id').notNull(),
    requestedByName: text('requested_by_name').notNull(),
    createdAt: createdAt(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (t) => [
    businessFk('hq_kitchen_commands_business_fk', t),
    foreignKey({
      name: 'hq_kitchen_commands_location_fk',
      columns: [t.locationId, t.orgId],
      foreignColumns: [locations.id, locations.orgId],
    }),
    foreignKey({
      name: 'hq_kitchen_commands_by_fk',
      columns: [t.requestedByMembershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    check(
      'hq_kitchen_commands_status_check',
      sql`${t.status} in ('waiting', 'done', 'refused', 'expired')`,
    ),
    check(
      'hq_kitchen_commands_action_check',
      sql`case ${t.action} when 'recall' then ${t.ticketId} is null when 'steps' then ${t.ticketId} is not null and ${t.steps} is not null when 'bump' then ${t.ticketId} is not null when 'served' then ${t.ticketId} is not null else false end`,
    ),
    index('hq_kitchen_commands_location_idx').on(t.locationId, t.createdAt),
    // One tap at a time on a ticket, and one recall at a location.
    uniqueIndex('hq_kitchen_commands_ticket_waiting_unique')
      .on(t.ticketId)
      .where(sql`${t.status} = 'waiting'`),
    uniqueIndex('hq_kitchen_commands_recall_waiting_unique')
      .on(t.locationId)
      .where(sql`${t.status} = 'waiting' and ${t.action} = 'recall'`),
  ],
);

/**
 * Relay events the cloud could not apply (plan §8.6): kept with the reason, acknowledged so the queue keeps
 * moving, and later events of the same aggregate (order, shift) are held here behind them. They are fixed and
 * replayed from HQ, never deleted.
 */
export const syncQuarantine = pgTable(
  'sync_quarantine',
  {
    id: id(),
    orgId: orgId(),
    locationId: uuid('location_id').notNull(),
    /** The Relay that sent it, and its number in that Relay's stream. */
    deviceId: uuid('device_id')
      .notNull()
      .references(() => devices.id),
    seq: bigint('seq', { mode: 'number' }).notNull(),
    type: text('type').notNull(),
    aggregateId: text('aggregate_id').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    /** Why: an error code (or HELD_BEHIND when an earlier event of the aggregate is here) and a message. */
    reasonCode: text('reason_code').notNull(),
    reason: text('reason').notNull(),
    status: text('status').notNull().default('open'),
    quarantinedAt: timestamp('quarantined_at', { withTimezone: true }).notNull().defaultNow(),
    lastTriedAt: timestamp('last_tried_at', { withTimezone: true }),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolvedByName: text('resolved_by_name'),
    /** Closed without being booked ("Keep Tably's version"): why, in the words of whoever did. Null on one that was replayed. */
    keptReason: text('kept_reason'),
  },
  (t) => [
    unique('sync_quarantine_device_seq_unique').on(t.deviceId, t.seq),
    check(
      'sync_quarantine_kept_check',
      sql`${t.keptReason} is null or (${t.status} = 'replayed' and length(${t.keptReason}) between 1 and 300)`,
    ),
    foreignKey({
      name: 'sync_quarantine_location_fk',
      columns: [t.locationId, t.orgId],
      foreignColumns: [locations.id, locations.orgId],
    }),
    check('sync_quarantine_status_check', sql`${t.status} in ('open', 'replayed')`),
    index('sync_quarantine_open_idx')
      .on(t.locationId, t.aggregateId)
      .where(sql`${t.status} = 'open'`),
  ],
);

/**
 * Things HQ should know happened, insert-only (plan §8.4): `relay.removed_staff`, a change made or approved on a
 * Relay by someone HQ had already removed, and `relay.old_pin`, one signed in or approved with a PIN HQ had already
 * changed (the Relay had not heard yet). The cloud still applies the change, because the sale happened.
 */
export const auditLog = pgTable(
  'audit_log',
  {
    id: id(),
    orgId: orgId(),
    locationId: uuid('location_id').notNull(),
    kind: text('kind').notNull(),
    /** The person it is about. */
    membershipId: uuid('membership_id'),
    actorName: text('actor_name'),
    /** One line for HQ. */
    summary: text('summary').notNull(),
    details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
    /** The Relay event it came from. */
    deviceId: uuid('device_id').references(() => devices.id),
    seq: bigint('seq', { mode: 'number' }),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'audit_log_location_fk',
      columns: [t.locationId, t.orgId],
      foreignColumns: [locations.id, locations.orgId],
    }),
    // One entry per kind, person and Relay event, even if it is applied again after a quarantine.
    unique('audit_log_event_person_unique').on(t.deviceId, t.seq, t.kind, t.membershipId),
    index('audit_log_location_idx').on(t.locationId, t.occurredAt),
  ],
);

/**
 * A manager's PIN given on a tablet while it was cut off, and refused when the Relay checked it (`approval.refused`):
 * nothing of the change was kept. HQ shows it until a manager there has seen it (once; the rest never changes). `id` is
 * the change's command id.
 */
/**
 * What HQ asked a location's Relay to do with its printers (Devices > Printers). The Relay keeps the printers, so they
 * work without the internet: it collects the waiting rows with its next batch, does each once (by id) and reports back.
 */
export const printerCommands = pgTable(
  'printer_commands',
  {
    id: id(),
    orgId: orgId(),
    locationId: uuid('location_id').notNull(),
    kind: text('kind', { enum: PRINTER_COMMAND_KINDS }).notNull(),
    printerId: uuid('printer_id').notNull(),
    printerName: text('printer_name').notNull(),
    /** `save`: the whole printer as it should be. */
    printer: jsonb('printer').$type<RelayPrinterSettings>(),
    status: text('status', { enum: PRINTER_COMMAND_STATUSES }).notNull().default('waiting'),
    /** Why it failed. */
    detail: text('detail'),
    requestedByName: text('requested_by_name').notNull(),
    createdAt: createdAt(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    foreignKey({
      name: 'printer_commands_location_fk',
      columns: [t.locationId, t.orgId],
      foreignColumns: [locations.id, locations.orgId],
    }),
    index('printer_commands_location_idx').on(t.locationId, t.createdAt),
  ],
);

export const approvalAlerts = pgTable(
  'approval_alerts',
  {
    id: uuid('id').primaryKey(),
    orgId: orgId(),
    locationId: uuid('location_id').notNull(),
    kind: text('kind', { enum: ['comp', 'cash_out', 'discount'] }).notNull(),
    /** No foreign key: the order may be in quarantine. */
    orderId: uuid('order_id'),
    orderNumber: integer('order_number'),
    tableName: text('table_name'),
    amountMinor: bigint('amount_minor', { mode: 'number' }),
    what: text('what').notNull(),
    reason: text('reason').notNull(),
    staffName: text('staff_name').notNull(),
    managerName: text('manager_name').notNull(),
    refusal: text('refusal').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    refusedAt: timestamp('refused_at', { withTimezone: true }).notNull(),
    seenAt: timestamp('seen_at', { withTimezone: true }),
    seenByName: text('seen_by_name'),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'approval_alerts_location_fk',
      columns: [t.locationId, t.orgId],
      foreignColumns: [locations.id, locations.orgId],
    }),
    index('approval_alerts_open_idx')
      .on(t.orgId, t.locationId)
      .where(sql`${t.seenAt} is null`),
  ],
);

/**
 * A manager has seen a void, a refund, a Relay event the cloud once could not apply, or a flagged change, and it is in
 * order (HQ > Order audit). Insert-only, once each; it changes nothing about what it signs off.
 */
export const orderAuditSignoffs = pgTable(
  'order_audit_signoffs',
  {
    id: id(),
    orgId: orgId(),
    locationId: uuid('location_id').notNull(),
    kind: text('kind', { enum: ['void', 'refund', 'discount', 'sync', 'flag'] }).notNull(),
    /** The order line, the refund, the quarantined event or the audit log entry. */
    sourceId: uuid('source_id').notNull(),
    signedByMembershipId: uuid('signed_by_membership_id').notNull(),
    signedByName: text('signed_by_name').notNull(),
    note: text('note'),
    /** An owner signed off what they did themselves. */
    own: boolean('own').notNull().default(false),
    signedAt: timestamp('signed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('order_audit_signoffs_once').on(t.kind, t.sourceId),
    foreignKey({
      name: 'order_audit_signoffs_location_fk',
      columns: [t.locationId, t.orgId],
      foreignColumns: [locations.id, locations.orgId],
    }),
    foreignKey({
      name: 'order_audit_signoffs_by_fk',
      columns: [t.signedByMembershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    check(
      'order_audit_signoffs_kind_check',
      sql`${t.kind} in ('void', 'refund', 'discount', 'sync', 'flag')`,
    ),
    index('order_audit_signoffs_location_idx').on(t.locationId, t.signedAt),
  ],
);

/**
 * How an organisation rolls out Relay releases (plan §10): pilot locations (`locations.relay_pilot`) get each new
 * release at once; the others get releases up to `everyone_version`; `paused` stops every offer. One row per
 * organisation, made on first change.
 */
export const relayRollouts = pgTable('relay_rollouts', {
  orgId: uuid('org_id')
    .primaryKey()
    .references(() => organisations.id),
  everyoneVersion: text('everyone_version'),
  paused: boolean('paused').notNull().default(false),
  updatedByName: text('updated_by_name'),
  updatedAt: updatedAt(),
});

// ─── Plans and subscriptions (docs/phase-7-plan.md) ──────────────────────────────

/**
 * What Tably sells (global, no RLS; `tably_app` may only read it). Prices are settings Tably's operator edits with
 * `pnpm --filter @tably/api plans:set-price`; they start as obvious placeholders and going live is blocked until set.
 */
export const plans = pgTable(
  'plans',
  {
    key: text('key').primaryKey(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    /** Per venue location per month, cents. */
    priceMinor: minor('price_minor').notNull(),
    priceIsPlaceholder: boolean('price_is_placeholder').notNull().default(true),
    features: text('features')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** Venue locations allowed; null = no limit. */
    maxLocations: integer('max_locations'),
    /** The processor's price id (slice 2); null until set. */
    processorPriceId: text('processor_price_id'),
    sortOrder: integer('sort_order').notNull().default(0),
    priceSetAt: timestamp('price_set_at', { withTimezone: true }),
    priceSetBy: text('price_set_by'),
  },
  (t) => [check('plans_price_not_negative', sql`${t.priceMinor} >= 0`)],
);

/** One organisation's plan and its status. Written by the seed, migrations and (slice 2) the processor's webhooks. */
export const subscriptions = pgTable(
  'subscriptions',
  {
    orgId: uuid('org_id')
      .primaryKey()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    planKey: text('plan_key')
      .notNull()
      .references(() => plans.key),
    status: text('status').notNull(),
    trialEndsAt: timestamp('trial_ends_at', { withTimezone: true }),
    pastDueSince: timestamp('past_due_since', { withTimezone: true }),
    currentPeriodEnd: timestamp('current_period_end', { withTimezone: true }),
    cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
    /** Venue locations this organisation may have, set by Tably's operator; null = the plan's limit. */
    locationLimit: integer('location_limit'),
    processor: text('processor'),
    processorCustomerId: text('processor_customer_id'),
    processorSubscriptionId: text('processor_subscription_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'subscriptions_status_valid',
      sql`${t.status} in ('trialing', 'active', 'past_due', 'cancelled')`,
    ),
  ],
);

/** What a subscription looked like before or after a change made by hand. */
export interface SubscriptionSnapshot {
  planKey: string;
  status: string;
  trialEndsAt: string | null;
  pastDueSince: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  processor: string | null;
}

/**
 * Changes Tably's operator made to an organisation's plan by hand (plan §0: no payment processor for now), **insert-only**:
 * what was done, the subscription before and after, who (as they gave their name), when and why. The app may read them.
 */
export const subscriptionChanges = pgTable(
  'subscription_changes',
  {
    id: id(),
    orgId: orgId(),
    action: text('action').notNull(),
    before: jsonb('before').$type<SubscriptionSnapshot>().notNull(),
    after: jsonb('after').$type<SubscriptionSnapshot>().notNull(),
    changedBy: text('changed_by').notNull(),
    /** The operating-system account that ran the command, next to the name given. */
    osUser: text('os_user').notNull(),
    reason: text('reason').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('subscription_changes_org_idx').on(t.orgId, t.createdAt),
    check(
      'subscription_changes_action_check',
      sql`${t.action} in ('activate', 'extend', 'cancel')`,
    ),
    check(
      'subscription_changes_text_check',
      sql`length(trim(${t.changedBy})) > 0 and length(trim(${t.reason})) > 0`,
    ),
  ],
);

/**
 * Every webhook event the payment processor sent (global, **insert-only**): recorded once per event id, so a replay is
 * answered `duplicate` and changes nothing; `outcome` says what it did.
 */
export const processorEvents = pgTable('processor_events', {
  eventId: text('event_id').primaryKey(),
  processor: text('processor').notNull(),
  type: text('type').notNull(),
  orgId: uuid('org_id'),
  outcome: text('outcome').notNull(),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
});

// ─── Inventory and purchasing (docs/phase-4-plan.md) ───────────────────────────

const sqlList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

/** The business's own groups of stock items ("Dry goods"). They post nothing. Never deleted: archived. */
export const stockCategories = pgTable(
  'stock_categories',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    name: text('name').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('stock_categories_name_unique').on(t.businessId, sql`lower(${t.name})`),
    // What an item points at: a category of its own business.
    unique('stock_categories_business_unique').on(t.id, t.businessId, t.orgId),
    businessFk('stock_categories_business_fk', t),
    check('stock_categories_name_check', sql`length(${t.name}) between 1 and 40`),
  ],
);

/** Who changed the categories, and when. Insert-only. */
export const stockCategoryChanges = pgTable(
  'stock_category_changes',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    categoryId: uuid('category_id').notNull(),
    kind: text('kind').notNull(),
    /** Its name before; for moved items the category they were in. */
    before: text('before'),
    /** Its name after; for moved items the category they went to (null = none). */
    after: text('after'),
    toCategoryId: uuid('to_category_id'),
    items: integer('items').notNull().default(0),
    byName: text('by_name').notNull(),
    byMembershipId: uuid('by_membership_id'),
    createdAt: createdAt(),
  },
  (t) => [
    businessFk('stock_category_changes_business_fk', t),
    foreignKey({
      name: 'stock_category_changes_category_fk',
      columns: [t.categoryId, t.businessId, t.orgId],
      foreignColumns: [stockCategories.id, stockCategories.businessId, stockCategories.orgId],
    }),
    foreignKey({
      name: 'stock_category_changes_to_fk',
      columns: [t.toCategoryId, t.businessId, t.orgId],
      foreignColumns: [stockCategories.id, stockCategories.businessId, stockCategories.orgId],
    }),
    foreignKey({
      name: 'stock_category_changes_by_fk',
      columns: [t.byMembershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    check(
      'stock_category_changes_kind_check',
      sql`${t.kind} in (${sqlList(STOCK_CATEGORY_CHANGES)})`,
    ),
    index('stock_category_changes_business_idx').on(t.businessId, t.createdAt),
  ],
);

/** Something bought and counted. Per business; stock levels per location arrive with the stock ledger. */
export const stockItems = pgTable(
  'stock_items',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    name: text('name').notNull(),
    sku: text('sku'),
    /** Decides the inventory and cost-of-sales accounts: food 1200/5000, beverage 1210/5010, packaging 1220/5020. */
    category: text('category').notNull(),
    /** Stock is kept in this unit: g, ml or each. */
    baseUnit: text('base_unit').notNull(),
    /** Reorder level, milli base units. */
    parMilli: bigint('par_milli', { mode: 'number' }),
    /** More than this on hand is "Over maximum", milli base units; null = no maximum. */
    maxMilli: bigint('max_milli', { mode: 'number' }),
    /** The business's own grouping (Meats, Dry goods); null = none. Posts nothing. */
    categoryId: uuid('category_id'),
    /** Not read or written any more: the text categories were made from (migration 0139), kept so the API can go back. */
    ownCategory: text('own_category'),
    /** Where it is kept (Walk-in fridge, Dry store, Bar ...): groups the count sheet. */
    area: text('area'),
    isActive: boolean('is_active').notNull().default(true),
    /** The output of a sub-recipe (a sauce, a dough): made in house. */
    isPrepared: boolean('is_prepared').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('stock_items_business_name_unique').on(t.businessId, t.name),
    unique('stock_items_id_org_unique').on(t.id, t.orgId),
    businessFk('stock_items_business_fk', t),
    check('stock_items_category_check', sql`${t.category} in (${sqlList(STOCK_CATEGORIES)})`),
    check('stock_items_base_unit_check', sql`${t.baseUnit} in (${sqlList(STOCK_BASE_UNITS)})`),
    check('stock_items_par_check', sql`${t.parMilli} is null or ${t.parMilli} >= 0`),
    check(
      'stock_items_max_check',
      sql`${t.maxMilli} is null or (${t.maxMilli} > 0 and ${t.maxMilli} >= coalesce(${t.parMilli}, 0))`,
    ),
    foreignKey({
      name: 'stock_items_own_category_fk',
      columns: [t.categoryId, t.businessId, t.orgId],
      foreignColumns: [stockCategories.id, stockCategories.businessId, stockCategories.orgId],
    }),
    index('stock_items_business_idx').on(t.businessId),
    index('stock_items_own_category_idx').on(t.categoryId),
  ],
);

/** What a supplier sells it in: "case of 12 x 750 ml". factor_milli = milli base units in one of them. */
export const stockItemUnits = pgTable(
  'stock_item_units',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    stockItemId: uuid('stock_item_id').notNull(),
    name: text('name').notNull(),
    factorMilli: bigint('factor_milli', { mode: 'number' }).notNull(),
    isDefault: boolean('is_default').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    unique('stock_item_units_item_name_unique').on(t.stockItemId, t.name),
    unique('stock_item_units_id_org_unique').on(t.id, t.orgId),
    businessFk('stock_item_units_business_fk', t),
    foreignKey({
      name: 'stock_item_units_item_fk',
      columns: [t.stockItemId, t.orgId],
      foreignColumns: [stockItems.id, stockItems.orgId],
    }),
    check('stock_item_units_factor_check', sql`${t.factorMilli} > 0`),
    // At most one default unit per item.
    uniqueIndex('stock_item_units_default_unique')
      .on(t.stockItemId)
      .where(sql`${t.isDefault}`),
  ],
);

export const suppliers = pgTable(
  'suppliers',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    name: text('name').notNull(),
    contactName: text('contact_name'),
    email: text('email'),
    phone: text('phone'),
    paymentTermsDays: integer('payment_terms_days').notNull().default(14),
    notes: text('notes'),
    /** Sells things that are not stock (cleaning supplies): bills only. */
    expenseOnly: boolean('expense_only').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('suppliers_business_name_unique').on(t.businessId, t.name),
    unique('suppliers_id_org_unique').on(t.id, t.orgId),
    businessFk('suppliers_business_fk', t),
    check('suppliers_terms_check', sql`${t.paymentTermsDays} between 0 and 365`),
  ],
);

/** Which supplier sells which stock item, in which purchase unit and at what last price (cents per unit). */
export const supplierItems = pgTable(
  'supplier_items',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    supplierId: uuid('supplier_id').notNull(),
    stockItemId: uuid('stock_item_id').notNull(),
    unitId: uuid('unit_id').notNull(),
    supplierSku: text('supplier_sku'),
    lastPriceMinor: minor('last_price_minor'),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('supplier_items_unique').on(t.supplierId, t.stockItemId, t.unitId),
    unique('supplier_items_id_org_unique').on(t.id, t.orgId),
    businessFk('supplier_items_business_fk', t),
    foreignKey({
      name: 'supplier_items_supplier_fk',
      columns: [t.supplierId, t.orgId],
      foreignColumns: [suppliers.id, suppliers.orgId],
    }),
    foreignKey({
      name: 'supplier_items_stock_item_fk',
      columns: [t.stockItemId, t.orgId],
      foreignColumns: [stockItems.id, stockItems.orgId],
    }),
    foreignKey({
      name: 'supplier_items_unit_fk',
      columns: [t.unitId, t.orgId],
      foreignColumns: [stockItemUnits.id, stockItemUnits.orgId],
    }),
    check(
      'supplier_items_price_check',
      sql`${t.lastPriceMinor} is null or ${t.lastPriceMinor} >= 0`,
    ),
    index('supplier_items_item_idx').on(t.stockItemId),
  ],
);

const locationFk = (name: string, t: { locationId: AnyPgColumn; orgId: AnyPgColumn }) =>
  foreignKey({
    name,
    columns: [t.locationId, t.orgId],
    foreignColumns: [locations.id, locations.orgId],
  });

/**
 * Where stock is inside a venue: "Main store", a kitchen, a bar (docs/phase-8-plan.md §6). Quantities are kept per place, the
 * value and the average cost per venue. A database trigger gives every venue its "Main store". Never deleted: archived.
 */
export const storagePlaces = pgTable(
  'storage_places',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    name: text('name').notNull(),
    kind: text('kind').notNull().default('store'),
    /** Deliveries arrive here; one place of a venue. */
    isReceiving: boolean('is_receiving').notNull().default(false),
    /** Sales whose kitchen station has no place take from here; one place of a venue. */
    isSalesDefault: boolean('is_sales_default').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('storage_places_name_unique').on(t.locationId, sql`lower(${t.name})`),
    uniqueIndex('storage_places_receiving_unique')
      .on(t.locationId)
      .where(sql`${t.isReceiving}`),
    uniqueIndex('storage_places_sales_unique')
      .on(t.locationId)
      .where(sql`${t.isSalesDefault}`),
    // What a movement points at: a place of its own venue.
    unique('storage_places_location_unique').on(t.id, t.locationId, t.orgId),
    businessFk('storage_places_business_fk', t),
    locationFk('storage_places_location_fk', t),
    check('storage_places_name_check', sql`length(${t.name}) between 1 and 40`),
    check('storage_places_kind_check', sql`${t.kind} in (${sqlList(STORAGE_PLACE_KINDS)})`),
    check(
      'storage_places_marked_active',
      sql`${t.isActive} or not (${t.isReceiving} or ${t.isSalesDefault})`,
    ),
  ],
);

/** Which place a kitchen station takes its ingredients from, per venue (stations belong to the business). */
export const stationPlaces = pgTable(
  'station_places',
  {
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    stationId: uuid('station_id').notNull(),
    placeId: uuid('place_id').notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ name: 'station_places_pk', columns: [t.locationId, t.stationId] }),
    businessFk('station_places_business_fk', t),
    foreignKey({
      name: 'station_places_station_fk',
      columns: [t.stationId, t.orgId],
      foreignColumns: [kitchenStations.id, kitchenStations.orgId],
    }),
    foreignKey({
      name: 'station_places_place_fk',
      columns: [t.placeId, t.locationId, t.orgId],
      foreignColumns: [storagePlaces.id, storagePlaces.locationId, storagePlaces.orgId],
    }),
  ],
);

/** Who changed the places and the stations' places, and when. Insert-only. */
export const storagePlaceChanges = pgTable(
  'storage_place_changes',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    /** The place it was done to; null when a station lost its place. */
    placeId: uuid('place_id'),
    kind: text('kind').notNull(),
    before: text('before'),
    after: text('after'),
    /** For a station: its name. */
    station: text('station'),
    byName: text('by_name').notNull(),
    byMembershipId: uuid('by_membership_id'),
    createdAt: createdAt(),
  },
  (t) => [
    locationFk('storage_place_changes_location_fk', t),
    foreignKey({
      name: 'storage_place_changes_place_fk',
      columns: [t.placeId, t.locationId, t.orgId],
      foreignColumns: [storagePlaces.id, storagePlaces.locationId, storagePlaces.orgId],
    }),
    check(
      'storage_place_changes_kind_check',
      sql`${t.kind} in (${sqlList(STORAGE_PLACE_CHANGES)})`,
    ),
    index('storage_place_changes_idx').on(t.locationId, t.createdAt),
  ],
);

/**
 * A change of the inventory method (docs/phase-8-plan.md §9): asked for by the owner, it happens once every place is counted for
 * the day before `first_day`. One at a time; over once (a trigger).
 */
export const inventoryMethodChanges = pgTable(
  'inventory_method_changes',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    fromMethod: text('from_method').notNull(),
    toMethod: text('to_method').notNull(),
    firstDay: date('first_day').notNull(),
    status: text('status').notNull().default('scheduled'),
    createdByName: text('created_by_name').notNull(),
    byMembershipId: uuid('by_membership_id'),
    createdAt: createdAt(),
    /** Applied, missed or called off; by name only when a person did it. */
    endedAt: timestamp('ended_at', { withTimezone: true }),
    endedByName: text('ended_by_name'),
  },
  (t) => [
    unique('inventory_method_changes_id_org_unique').on(t.id, t.orgId),
    businessFk('inventory_method_changes_business_fk', t),
    uniqueIndex('inventory_method_changes_open_unique')
      .on(t.businessId)
      .where(sql`${t.status} = 'scheduled'`),
    check(
      'inventory_method_changes_methods_check',
      sql`${t.fromMethod} in (${sqlList(INVENTORY_METHODS)}) and ${t.toMethod} in (${sqlList(INVENTORY_METHODS)}) and ${t.fromMethod} <> ${t.toMethod}`,
    ),
    check(
      'inventory_method_changes_status_check',
      sql`${t.status} in (${sqlList(METHOD_CHANGE_STATUSES)}) and (${t.status} = 'scheduled') = (${t.endedAt} is null)`,
    ),
    index('inventory_method_changes_idx').on(t.businessId, t.createdAt),
  ],
);

/** What an applied change booked per venue. Its id is the source of the venue's entries and movements. */
export const inventoryMethodChangeVenues = pgTable(
  'inventory_method_change_venues',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    changeId: uuid('change_id').notNull(),
    locationId: uuid('location_id').notNull(),
    /** Back from cost into stock, dated the last day of the old method. */
    putBackMinor: minor('put_back_minor').notNull(),
    /** Cost on the first day of the new one (below zero: less cost). */
    costMinor: minor('cost_minor').notNull(),
  },
  (t) => [
    uniqueIndex('inventory_method_change_venues_unique').on(t.changeId, t.locationId),
    locationFk('inventory_method_change_venues_location_fk', t),
    foreignKey({
      name: 'inventory_method_change_venues_change_fk',
      columns: [t.changeId, t.orgId],
      foreignColumns: [inventoryMethodChanges.id, inventoryMethodChanges.orgId],
    }),
  ],
);

/** What a place holds of an item: the sum of its movements there, kept by a trigger on `stock_movements`. */
export const stockPlaceLevels = pgTable(
  'stock_place_levels',
  {
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    placeId: uuid('place_id').notNull(),
    stockItemId: uuid('stock_item_id').notNull(),
    qtyMilli: bigint('qty_milli', { mode: 'number' }).notNull().default(0),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ name: 'stock_place_levels_pk', columns: [t.placeId, t.stockItemId] }),
    businessFk('stock_place_levels_business_fk', t),
    foreignKey({
      name: 'stock_place_levels_place_fk',
      columns: [t.placeId, t.locationId, t.orgId],
      foreignColumns: [storagePlaces.id, storagePlaces.locationId, storagePlaces.orgId],
    }),
    foreignKey({
      name: 'stock_place_levels_item_fk',
      columns: [t.stockItemId, t.orgId],
      foreignColumns: [stockItems.id, stockItems.orgId],
    }),
    index('stock_place_levels_location_idx').on(t.locationId, t.stockItemId),
  ],
);

/** Stock carried from one place of a venue to another. Insert-only; it posts nothing. */
export const stockPlaceMoves = pgTable(
  'stock_place_moves',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    fromPlaceId: uuid('from_place_id').notNull(),
    toPlaceId: uuid('to_place_id').notNull(),
    note: text('note'),
    byName: text('by_name').notNull(),
    byMembershipId: uuid('by_membership_id'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    unique('stock_place_moves_id_org_unique').on(t.id, t.orgId),
    businessFk('stock_place_moves_business_fk', t),
    foreignKey({
      name: 'stock_place_moves_from_fk',
      columns: [t.fromPlaceId, t.locationId, t.orgId],
      foreignColumns: [storagePlaces.id, storagePlaces.locationId, storagePlaces.orgId],
    }),
    foreignKey({
      name: 'stock_place_moves_to_fk',
      columns: [t.toPlaceId, t.locationId, t.orgId],
      foreignColumns: [storagePlaces.id, storagePlaces.locationId, storagePlaces.orgId],
    }),
    check('stock_place_moves_places_check', sql`${t.fromPlaceId} <> ${t.toPlaceId}`),
    index('stock_place_moves_idx').on(t.locationId, t.occurredAt),
  ],
);

export const stockPlaceMoveLines = pgTable(
  'stock_place_move_lines',
  {
    orgId: orgId(),
    moveId: uuid('move_id').notNull(),
    lineNo: integer('line_no').notNull(),
    stockItemId: uuid('stock_item_id').notNull(),
    qtyMilli: bigint('qty_milli', { mode: 'number' }).notNull(),
  },
  (t) => [
    primaryKey({ name: 'stock_place_move_lines_pk', columns: [t.moveId, t.stockItemId] }),
    foreignKey({
      name: 'stock_place_move_lines_move_fk',
      columns: [t.moveId, t.orgId],
      foreignColumns: [stockPlaceMoves.id, stockPlaceMoves.orgId],
    }),
    foreignKey({
      name: 'stock_place_move_lines_item_fk',
      columns: [t.stockItemId, t.orgId],
      foreignColumns: [stockItems.id, stockItems.orgId],
    }),
    check('stock_place_move_lines_qty_check', sql`${t.qtyMilli} > 0`),
  ],
);

/**
 * What one location holds of one stock item: quantity (milli base units) and value (cents). A cache of the
 * movements, updated in the same transaction as each one (a test and the reconciliation recompute it).
 */
export const stockLevels = pgTable(
  'stock_levels',
  {
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    stockItemId: uuid('stock_item_id').notNull(),
    qtyMilli: bigint('qty_milli', { mode: 'number' }).notNull().default(0),
    valueMinor: minor('value_minor').notNull().default(0),
    /** The quantity the value is of, when that is not all of it (docs/phase-8-plan.md §9); null = the same. */
    valuedMilli: bigint('valued_milli', { mode: 'number' }),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ name: 'stock_levels_pk', columns: [t.locationId, t.stockItemId] }),
    businessFk('stock_levels_business_fk', t),
    locationFk('stock_levels_location_fk', t),
    foreignKey({
      name: 'stock_levels_item_fk',
      columns: [t.stockItemId, t.orgId],
      foreignColumns: [stockItems.id, stockItems.orgId],
    }),
    check('stock_levels_value_check', sql`${t.valueMinor} >= 0`),
  ],
);

/**
 * One signed change to a stock level. Insert-only, like payments: a mistake is a reversing movement. The unique
 * index makes a source (a count, a receipt, a sale) act on an item once, so a retry or a replay does nothing.
 */
export const stockMovements = pgTable(
  'stock_movements',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    /** Where in the venue. A trigger adds the quantity to the place's level. */
    placeId: uuid('place_id').notNull(),
    stockItemId: uuid('stock_item_id').notNull(),
    kind: text('kind').notNull(),
    qtyMilli: bigint('qty_milli', { mode: 'number' }).notNull(),
    valueMinor: minor('value_minor').notNull(),
    /** How much of the quantity moved with a value; null = all of it. */
    valuedMilli: bigint('valued_milli', { mode: 'number' }),
    /** When it happened (a sale: the tablet's time); recorded_at is when the cloud wrote it. */
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
    sourceType: text('source_type').notNull(),
    sourceId: text('source_id').notNull(),
    note: text('note'),
    byName: text('by_name'),
  },
  (t) => [
    businessFk('stock_movements_business_fk', t),
    locationFk('stock_movements_location_fk', t),
    foreignKey({
      name: 'stock_movements_place_fk',
      columns: [t.placeId, t.locationId, t.orgId],
      foreignColumns: [storagePlaces.id, storagePlaces.locationId, storagePlaces.orgId],
    }),
    foreignKey({
      name: 'stock_movements_item_fk',
      columns: [t.stockItemId, t.orgId],
      foreignColumns: [stockItems.id, stockItems.orgId],
    }),
    check('stock_movements_kind_check', sql`${t.kind} in (${sqlList(STOCK_MOVEMENT_KINDS)})`),
    uniqueIndex('stock_movements_source_unique').on(
      t.locationId,
      t.placeId,
      t.stockItemId,
      t.sourceType,
      t.sourceId,
    ),
    index('stock_movements_item_idx').on(t.locationId, t.stockItemId, t.occurredAt),
  ],
);

/**
 * A stock take. The first count (kind 'first') is how opening stock gets in: counted quantities with what they cost,
 * posted once per location. Regular counts (slice 7) compare against what the system expects.
 */
export const stockCounts = pgTable(
  'stock_counts',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    /** Regular count: the storage place counted (null on counts from before there were places: the whole venue). */
    placeId: uuid('place_id'),
    kind: text('kind').notNull(),
    status: text('status').notNull().default('open'),
    startedByName: text('started_by_name'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    postedByName: text('posted_by_name'),
    postedAt: timestamp('posted_at', { withTimezone: true }),
    /** The trading day the count's entry and movements are dated. */
    entryDate: date('entry_date', { mode: 'string' }),
    note: text('note'),
    /** Regular count of one storage area or one category; null = every active item. */
    scopeArea: text('scope_area'),
    scopeCategory: text('scope_category'),
    /** Regular count: when it was submitted (the expected quantities are fixed then). */
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    submittedByName: text('submitted_by_name'),
    /** Who approved a loss over the tolerance (a manager's PIN, or the poster with inventory:manage). */
    approvedByName: text('approved_by_name'),
    /** A daily closing: the trading day it is of (docs/phase-8-plan.md §8). One per place and day. */
    closingDay: date('closing_day', { mode: 'string' }),
    /** A closing posted although the venue's Relay might still have held sales of the day. */
    salesMayBeMissing: boolean('sales_may_be_missing').notNull().default(false),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelledByName: text('cancelled_by_name'),
  },
  (t) => [
    unique('stock_counts_id_org_unique').on(t.id, t.orgId),
    businessFk('stock_counts_business_fk', t),
    locationFk('stock_counts_location_fk', t),
    foreignKey({
      name: 'stock_counts_place_fk',
      columns: [t.placeId, t.locationId, t.orgId],
      foreignColumns: [storagePlaces.id, storagePlaces.locationId, storagePlaces.orgId],
    }),
    check('stock_counts_kind_check', sql`${t.kind} in (${sqlList(STOCK_COUNT_KINDS)})`),
    check('stock_counts_status_check', sql`${t.status} in (${sqlList(STOCK_COUNT_STATUSES)})`),
    check(
      'stock_counts_posted_complete',
      sql`${t.status} <> 'posted' or (${t.postedAt} is not null and ${t.entryDate} is not null)`,
    ),
    // One first count in progress, and one posted, per location.
    uniqueIndex('stock_counts_first_open_unique')
      .on(t.locationId)
      .where(sql`${t.kind} = 'first' and ${t.status} <> 'posted'`),
    uniqueIndex('stock_counts_first_posted_unique')
      .on(t.locationId)
      .where(sql`${t.kind} = 'first' and ${t.status} = 'posted'`),
    // One regular count in progress per place.
    uniqueIndex('stock_counts_regular_open_unique')
      .on(t.locationId, t.placeId)
      .where(sql`${t.kind} = 'regular' and ${t.status} in ('open', 'counted')`),
    uniqueIndex('stock_counts_closing_unique')
      .on(t.placeId, t.closingDay)
      .where(sql`${t.closingDay} is not null and ${t.status} <> 'cancelled'`),
    check(
      'stock_counts_closing_check',
      sql`${t.closingDay} is null or (${t.kind} = 'regular' and ${t.placeId} is not null and ${t.scopeArea} is null and ${t.scopeCategory} is null)`,
    ),
    check(
      'stock_counts_cancelled_check',
      sql`(${t.status} = 'cancelled') = (${t.cancelledAt} is not null) and (${t.status} <> 'cancelled' or (${t.kind} = 'regular' and ${t.cancelledByName} is not null))`,
    ),
    check(
      'stock_counts_scope_category_check',
      sql`${t.scopeCategory} is null or ${t.scopeCategory} in (${sqlList(STOCK_CATEGORIES)})`,
    ),
    index('stock_counts_location_idx').on(t.locationId, t.startedAt),
  ],
);

export const stockCountLines = pgTable(
  'stock_count_lines',
  {
    id: id(),
    orgId: orgId(),
    countId: uuid('count_id').notNull(),
    stockItemId: uuid('stock_item_id').notNull(),
    countedMilli: bigint('counted_milli', { mode: 'number' }).notNull(),
    /** First count: what the counted quantity cost in total (cents). */
    valueMinor: minor('value_minor'),
    countedAt: timestamp('counted_at', { withTimezone: true }).notNull().defaultNow(),
    countedByName: text('counted_by_name'),
    /** Regular count: the quantity the system held when the count was submitted. */
    expectedMilli: bigint('expected_milli', { mode: 'number' }),
    /** Regular count, once posted: the value the difference moved (a loss is negative). */
    adjustmentValueMinor: minor('adjustment_value_minor'),
  },
  (t) => [
    unique('stock_count_lines_unique').on(t.countId, t.stockItemId),
    foreignKey({
      name: 'stock_count_lines_count_fk',
      columns: [t.countId, t.orgId],
      foreignColumns: [stockCounts.id, stockCounts.orgId],
    }),
    foreignKey({
      name: 'stock_count_lines_item_fk',
      columns: [t.stockItemId, t.orgId],
      foreignColumns: [stockItems.id, stockItems.orgId],
    }),
    check('stock_count_lines_counted_check', sql`${t.countedMilli} >= 0`),
    check('stock_count_lines_value_check', sql`${t.valueMinor} is null or ${t.valueMinor} >= 0`),
  ],
);

/** A purchase order to a supplier for one location. Numbers count up per location (PO-0042). */
export const purchaseOrders = pgTable(
  'purchase_orders',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    supplierId: uuid('supplier_id').notNull(),
    number: integer('number').notNull(),
    status: text('status').notNull().default('draft'),
    expectedDate: date('expected_date', { mode: 'string' }),
    notes: text('notes'),
    /** Estimated sales tax and delivery (the real figure is entered when receiving). */
    extraMinor: minor('extra_minor').notNull().default(0),
    createdByName: text('created_by_name'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    sentByName: text('sent_by_name'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
  },
  (t) => [
    unique('purchase_orders_id_org_unique').on(t.id, t.orgId),
    unique('purchase_orders_number_unique').on(t.locationId, t.number),
    businessFk('purchase_orders_business_fk', t),
    locationFk('purchase_orders_location_fk', t),
    foreignKey({
      name: 'purchase_orders_supplier_fk',
      columns: [t.supplierId, t.orgId],
      foreignColumns: [suppliers.id, suppliers.orgId],
    }),
    check('purchase_orders_status_check', sql`${t.status} in (${sqlList(PO_STATUSES)})`),
    check('purchase_orders_extra_check', sql`${t.extraMinor} >= 0`),
    index('purchase_orders_location_idx').on(t.locationId, t.status),
  ],
);

export const purchaseOrderLines = pgTable(
  'purchase_order_lines',
  {
    id: id(),
    orgId: orgId(),
    orderId: uuid('order_id').notNull(),
    position: integer('position').notNull(),
    stockItemId: uuid('stock_item_id').notNull(),
    unitId: uuid('unit_id').notNull(),
    /** Purchase units ordered, in milli (20 bags = 20_000). */
    orderedMilli: bigint('ordered_milli', { mode: 'number' }).notNull(),
    unitPriceMinor: minor('unit_price_minor').notNull(),
  },
  (t) => [
    unique('purchase_order_lines_id_org_unique').on(t.id, t.orgId),
    foreignKey({
      name: 'purchase_order_lines_order_fk',
      columns: [t.orderId, t.orgId],
      foreignColumns: [purchaseOrders.id, purchaseOrders.orgId],
    }),
    foreignKey({
      name: 'purchase_order_lines_item_fk',
      columns: [t.stockItemId, t.orgId],
      foreignColumns: [stockItems.id, stockItems.orgId],
    }),
    foreignKey({
      name: 'purchase_order_lines_unit_fk',
      columns: [t.unitId, t.orgId],
      foreignColumns: [stockItemUnits.id, stockItemUnits.orgId],
    }),
    check('purchase_order_lines_qty_check', sql`${t.orderedMilli} > 0`),
    check('purchase_order_lines_price_check', sql`${t.unitPriceMinor} >= 0`),
    index('purchase_order_lines_order_idx').on(t.orderId, t.position),
  ],
);

/** What actually arrived against an order (partial, over or under). Insert-only, like a payment. */
export const goodsReceipts = pgTable(
  'goods_receipts',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    orderId: uuid('order_id').notNull(),
    supplierId: uuid('supplier_id').notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    /** The trading day the stock and the entry are dated. */
    entryDate: date('entry_date', { mode: 'string' }).notNull(),
    goodsMinor: minor('goods_minor').notNull(),
    extraMinor: minor('extra_minor').notNull().default(0),
    totalMinor: minor('total_minor').notNull(),
    invoiceNumber: text('invoice_number'),
    note: text('note'),
    byName: text('by_name'),
  },
  (t) => [
    unique('goods_receipts_id_org_unique').on(t.id, t.orgId),
    businessFk('goods_receipts_business_fk', t),
    locationFk('goods_receipts_location_fk', t),
    foreignKey({
      name: 'goods_receipts_order_fk',
      columns: [t.orderId, t.orgId],
      foreignColumns: [purchaseOrders.id, purchaseOrders.orgId],
    }),
    foreignKey({
      name: 'goods_receipts_supplier_fk',
      columns: [t.supplierId, t.orgId],
      foreignColumns: [suppliers.id, suppliers.orgId],
    }),
    check('goods_receipts_total_check', sql`${t.totalMinor} = ${t.goodsMinor} + ${t.extraMinor}`),
    index('goods_receipts_order_idx').on(t.orderId),
  ],
);

export const goodsReceiptLines = pgTable(
  'goods_receipt_lines',
  {
    id: id(),
    orgId: orgId(),
    receiptId: uuid('receipt_id').notNull(),
    orderLineId: uuid('order_line_id').notNull(),
    stockItemId: uuid('stock_item_id').notNull(),
    unitId: uuid('unit_id').notNull(),
    /** Purchase units that arrived, in milli. */
    receivedMilli: bigint('received_milli', { mode: 'number' }).notNull(),
    unitPriceMinor: minor('unit_price_minor').notNull(),
    /** The same quantity in base units (milli), as stocked. */
    qtyMilli: bigint('qty_milli', { mode: 'number' }).notNull(),
    goodsMinor: minor('goods_minor').notNull(),
    /** The stock value of the line: goods plus its share of tax and delivery. */
    valueMinor: minor('value_minor').notNull(),
  },
  (t) => [
    foreignKey({
      name: 'goods_receipt_lines_receipt_fk',
      columns: [t.receiptId, t.orgId],
      foreignColumns: [goodsReceipts.id, goodsReceipts.orgId],
    }),
    foreignKey({
      name: 'goods_receipt_lines_order_line_fk',
      columns: [t.orderLineId, t.orgId],
      foreignColumns: [purchaseOrderLines.id, purchaseOrderLines.orgId],
    }),
    foreignKey({
      name: 'goods_receipt_lines_item_fk',
      columns: [t.stockItemId, t.orgId],
      foreignColumns: [stockItems.id, stockItems.orgId],
    }),
    foreignKey({
      name: 'goods_receipt_lines_unit_fk',
      columns: [t.unitId, t.orgId],
      foreignColumns: [stockItemUnits.id, stockItemUnits.orgId],
    }),
    check('goods_receipt_lines_value_check', sql`${t.valueMinor} >= ${t.goodsMinor}`),
    index('goods_receipt_lines_receipt_idx').on(t.receiptId),
    index('goods_receipt_lines_order_line_idx').on(t.orderLineId),
  ],
);

/** What is owed to a supplier: one per goods receipt, or a bill for an expense. Insert-only; payments settle it. */
export const supplierBills = pgTable(
  'supplier_bills',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    supplierId: uuid('supplier_id').notNull(),
    kind: text('kind').notNull(),
    receiptId: uuid('receipt_id'),
    invoiceNumber: text('invoice_number'),
    description: text('description'),
    billDate: date('bill_date', { mode: 'string' }).notNull(),
    dueDate: date('due_date', { mode: 'string' }).notNull(),
    totalMinor: minor('total_minor').notNull(),
    /** Rows in `supplier_bill_lines`, checked at commit. 0: a bill for goods, or one from before there were lines. */
    lineCount: integer('line_count').notNull().default(0),
    createdByName: text('created_by_name'),
    /** Null on bills from before phase 8. */
    createdByMembershipId: uuid('created_by_membership_id'),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'supplier_bills_created_by_fk',
      columns: [t.createdByMembershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    check('supplier_bills_line_count_check', sql`${t.lineCount} between 0 and 100`),
    unique('supplier_bills_id_org_unique').on(t.id, t.orgId),
    unique('supplier_bills_receipt_unique').on(t.receiptId),
    businessFk('supplier_bills_business_fk', t),
    locationFk('supplier_bills_location_fk', t),
    foreignKey({
      name: 'supplier_bills_supplier_fk',
      columns: [t.supplierId, t.orgId],
      foreignColumns: [suppliers.id, suppliers.orgId],
    }),
    foreignKey({
      name: 'supplier_bills_receipt_fk',
      columns: [t.receiptId, t.orgId],
      foreignColumns: [goodsReceipts.id, goodsReceipts.orgId],
    }),
    check('supplier_bills_kind_check', sql`${t.kind} in ('goods', 'expense')`),
    check('supplier_bills_total_check', sql`${t.totalMinor} > 0`),
    index('supplier_bills_location_idx').on(t.locationId, t.dueDate),
    index('supplier_bills_supplier_idx').on(t.supplierId),
  ],
);

/**
 * What a bill typed by hand is made of (docs/phase-8-plan.md §4.2). Insert-only: a posted bill never changes. The lines
 * add up to the bill's total (a trigger checks it at commit). Goods keep theirs in `goods_receipt_lines`.
 */
export const supplierBillLines = pgTable(
  'supplier_bill_lines',
  {
    id: id(),
    orgId: orgId(),
    billId: uuid('bill_id').notNull(),
    lineNo: integer('line_no').notNull(),
    description: text('description').notNull(),
    /** The expense account it went to. */
    accountId: uuid('account_id').notNull(),
    qtyMilli: bigint('qty_milli', { mode: 'number' }).notNull(),
    unitPriceMinor: minor('unit_price_minor').notNull(),
    /** The discount as typed in %; null when typed as an amount, or none. */
    discountPpm: integer('discount_ppm'),
    discountMinor: minor('discount_minor').notNull(),
    taxRatePpm: integer('tax_rate_ppm').notNull(),
    taxMinor: minor('tax_minor').notNull(),
    /** Quantity x unit price - discount + tax. */
    totalMinor: minor('total_minor').notNull(),
  },
  (t) => [
    unique('supplier_bill_lines_no_unique').on(t.billId, t.lineNo),
    // What a credit note points at: a line of its own bill.
    unique('supplier_bill_lines_bill_unique').on(t.id, t.billId, t.orgId),
    foreignKey({
      name: 'supplier_bill_lines_bill_fk',
      columns: [t.billId, t.orgId],
      foreignColumns: [supplierBills.id, supplierBills.orgId],
    }),
    foreignKey({
      name: 'supplier_bill_lines_account_fk',
      columns: [t.accountId, t.orgId],
      foreignColumns: [accounts.id, accounts.orgId],
    }),
    check('supplier_bill_lines_no_check', sql`${t.lineNo} between 1 and 100`),
    check('supplier_bill_lines_qty_check', sql`${t.qtyMilli} > 0`),
    check(
      'supplier_bill_lines_amounts_check',
      sql`${t.unitPriceMinor} >= 0 and ${t.discountMinor} >= 0 and ${t.taxMinor} >= 0 and ${t.totalMinor} >= 0`,
    ),
    check(
      'supplier_bill_lines_rates_check',
      sql`${t.taxRatePpm} between 0 and 1000000 and coalesce(${t.discountPpm}, 0) between 0 and 1000000`,
    ),
    index('supplier_bill_lines_account_idx').on(t.accountId),
  ],
);

/** Money paid against a bill, from the bank or the drawer. Insert-only. */
export const supplierPayments = pgTable(
  'supplier_payments',
  {
    id: id(),
    orgId: orgId(),
    billId: uuid('bill_id').notNull(),
    method: text('method').notNull(),
    amountMinor: minor('amount_minor').notNull(),
    reference: text('reference'),
    paidAt: timestamp('paid_at', { withTimezone: true }).notNull().defaultNow(),
    entryDate: date('entry_date', { mode: 'string' }).notNull(),
    byName: text('by_name'),
    byMembershipId: uuid('by_membership_id'),
    /** A payment from the drawer is also a paid-out in the open shift (the drawer's cash count sees it). */
    cashMovementId: uuid('cash_movement_id'),
  },
  (t) => [
    foreignKey({
      name: 'supplier_payments_bill_fk',
      columns: [t.billId, t.orgId],
      foreignColumns: [supplierBills.id, supplierBills.orgId],
    }),
    foreignKey({
      name: 'supplier_payments_cash_movement_fk',
      columns: [t.cashMovementId, t.orgId],
      foreignColumns: [cashMovements.id, cashMovements.orgId],
    }),
    foreignKey({
      name: 'supplier_payments_by_fk',
      columns: [t.byMembershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    check('supplier_payments_method_check', sql`${t.method} in ('bank', 'cash')`),
    check('supplier_payments_amount_check', sql`${t.amountMinor} > 0`),
    index('supplier_payments_bill_idx').on(t.billId),
  ],
);

/**
 * What one portion of a menu item or modifier option uses, or what a batch of a prepared item is made of. Versioned:
 * a change is a new row from `valid_from`, so a sale always uses the recipe of its time. Insert-only, with its lines.
 */
export const recipes = pgTable(
  'recipes',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    menuItemId: uuid('menu_item_id'),
    modifierOptionId: uuid('modifier_option_id'),
    /** A prepared stock item (a sub-recipe): the lines make `yield_milli` of its base unit. */
    stockItemId: uuid('stock_item_id'),
    validFrom: timestamp('valid_from', { withTimezone: true }).notNull().defaultNow(),
    /** Portions (milli: 1 000 = one) for a menu item or option; base units (milli) for a prepared item. */
    yieldMilli: bigint('yield_milli', { mode: 'number' }).notNull(),
    note: text('note'),
    createdByName: text('created_by_name'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('recipes_id_org_unique').on(t.id, t.orgId),
    businessFk('recipes_business_fk', t),
    foreignKey({
      name: 'recipes_menu_item_fk',
      columns: [t.menuItemId, t.orgId],
      foreignColumns: [menuItems.id, menuItems.orgId],
    }),
    foreignKey({
      name: 'recipes_modifier_option_fk',
      columns: [t.modifierOptionId, t.orgId],
      foreignColumns: [modifierOptions.id, modifierOptions.orgId],
    }),
    foreignKey({
      name: 'recipes_stock_item_fk',
      columns: [t.stockItemId, t.orgId],
      foreignColumns: [stockItems.id, stockItems.orgId],
    }),
    check(
      'recipes_one_target',
      sql`num_nonnulls(${t.menuItemId}, ${t.modifierOptionId}, ${t.stockItemId}) = 1`,
    ),
    check('recipes_yield_check', sql`${t.yieldMilli} > 0`),
    index('recipes_menu_item_idx').on(t.menuItemId, t.validFrom),
    index('recipes_modifier_option_idx').on(t.modifierOptionId, t.validFrom),
    index('recipes_stock_item_idx').on(t.stockItemId, t.validFrom),
    index('recipes_business_idx').on(t.businessId),
  ],
);

export const recipeLines = pgTable(
  'recipe_lines',
  {
    id: id(),
    orgId: orgId(),
    recipeId: uuid('recipe_id').notNull(),
    position: integer('position').notNull(),
    stockItemId: uuid('stock_item_id').notNull(),
    /** Milli base units of the stock item, before waste. */
    qtyMilli: bigint('qty_milli', { mode: 'number' }).notNull(),
    /** Lost in trimming or cooking, on top of the quantity: parts per million (50 000 = 5%). */
    wastePpm: integer('waste_ppm').notNull().default(0),
  },
  (t) => [
    unique('recipe_lines_item_unique').on(t.recipeId, t.stockItemId),
    foreignKey({
      name: 'recipe_lines_recipe_fk',
      columns: [t.recipeId, t.orgId],
      foreignColumns: [recipes.id, recipes.orgId],
    }),
    foreignKey({
      name: 'recipe_lines_item_fk',
      columns: [t.stockItemId, t.orgId],
      foreignColumns: [stockItems.id, stockItems.orgId],
    }),
    check('recipe_lines_qty_check', sql`${t.qtyMilli} > 0`),
    check('recipe_lines_waste_check', sql`${t.wastePpm} between 0 and 900000`),
    index('recipe_lines_recipe_idx').on(t.recipeId, t.position),
    index('recipe_lines_item_idx').on(t.stockItemId),
  ],
);

/**
 * A sale whose stock could not be taken out in full: a line without a recipe, an archived ingredient, or a deduction
 * that failed (the sale itself still posted). Insert-only: HQ lists them under Needs attention.
 */
export const stockDeductionIssues = pgTable(
  'stock_deduction_issues',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    orderId: uuid('order_id').notNull(),
    orderNumber: integer('order_number').notNull(),
    /** no_recipe, item_archived, failed, or counted_already (a sale from before the last change of method). */
    kind: text('kind').notNull(),
    menuItemId: uuid('menu_item_id'),
    stockItemId: uuid('stock_item_id'),
    /** What it is about, as it was named at the time: the menu item or the stock item. */
    name: text('name').notNull(),
    quantity: integer('quantity').notNull().default(0),
    /** Sales before tax of the line (no_recipe), for the "sold without a recipe" list. */
    netMinor: minor('net_minor').notNull().default(0),
    message: text('message'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    businessFk('stock_deduction_issues_business_fk', t),
    locationFk('stock_deduction_issues_location_fk', t),
    foreignKey({
      name: 'stock_deduction_issues_order_fk',
      columns: [t.orderId, t.orgId],
      foreignColumns: [orders.id, orders.orgId],
    }),
    check(
      'stock_deduction_issues_kind_check',
      sql`${t.kind} in ('no_recipe', 'item_archived', 'failed', 'counted_already')`,
    ),
    index('stock_deduction_issues_location_idx').on(t.locationId, t.occurredAt),
    index('stock_deduction_issues_order_idx').on(t.orderId),
  ],
);

/**
 * Waste logged at a location (slice 6): stock that went in the bin, at the average cost when it was logged. Posts a
 * `waste` movement (source `stock_waste`, id = this row) and `wasteEntry` (Dr 5100, Cr inventory). Insert-only.
 */
export const stockWaste = pgTable(
  'stock_waste',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    stockItemId: uuid('stock_item_id').notNull(),
    reason: text('reason').notNull(),
    qtyMilli: bigint('qty_milli', { mode: 'number' }).notNull(),
    valueMinor: minor('value_minor').notNull(),
    note: text('note'),
    loggedByName: text('logged_by_name').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    businessFk('stock_waste_business_fk', t),
    locationFk('stock_waste_location_fk', t),
    foreignKey({
      name: 'stock_waste_item_fk',
      columns: [t.stockItemId, t.orgId],
      foreignColumns: [stockItems.id, stockItems.orgId],
    }),
    check('stock_waste_reason_check', sql`${t.reason} in (${sqlList(WASTE_REASONS)})`),
    check('stock_waste_qty_positive', sql`${t.qtyMilli} > 0`),
    check('stock_waste_value_check', sql`${t.valueMinor} >= 0`),
    index('stock_waste_location_idx').on(t.locationId, t.occurredAt),
  ],
);

/**
 * Stock moved between two locations of one business (slice 6): a `transfer_out` movement at the sender and a
 * `transfer_in` at the receiver (source `stock_transfer`, id = this row), same value. Both locations share the
 * business's chart, so no journal entry. Insert-only.
 */
export const stockTransfers = pgTable(
  'stock_transfers',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    fromLocationId: uuid('from_location_id').notNull(),
    toLocationId: uuid('to_location_id').notNull(),
    stockItemId: uuid('stock_item_id').notNull(),
    qtyMilli: bigint('qty_milli', { mode: 'number' }).notNull(),
    valueMinor: minor('value_minor').notNull(),
    note: text('note'),
    byName: text('by_name').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    businessFk('stock_transfers_business_fk', t),
    foreignKey({
      name: 'stock_transfers_from_fk',
      columns: [t.fromLocationId, t.orgId],
      foreignColumns: [locations.id, locations.orgId],
    }),
    foreignKey({
      name: 'stock_transfers_to_fk',
      columns: [t.toLocationId, t.orgId],
      foreignColumns: [locations.id, locations.orgId],
    }),
    foreignKey({
      name: 'stock_transfers_item_fk',
      columns: [t.stockItemId, t.orgId],
      foreignColumns: [stockItems.id, stockItems.orgId],
    }),
    check('stock_transfers_two_places', sql`${t.fromLocationId} <> ${t.toLocationId}`),
    check('stock_transfers_qty_positive', sql`${t.qtyMilli} > 0`),
    check('stock_transfers_value_check', sql`${t.valueMinor} >= 0`),
    index('stock_transfers_from_idx').on(t.fromLocationId, t.occurredAt),
    index('stock_transfers_to_idx').on(t.toLocationId, t.occurredAt),
  ],
);

/**
 * Stock put back after a refund (slice 7): part of what a paid order took, returned at the value it left with. A
 * `return` movement (source `stock_return`, id = this row) and `stockReturnEntry` (Dr inventory, Cr cost of sales).
 */
export const stockReturns = pgTable(
  'stock_returns',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    orderId: uuid('order_id').notNull(),
    stockItemId: uuid('stock_item_id').notNull(),
    qtyMilli: bigint('qty_milli', { mode: 'number' }).notNull(),
    valueMinor: minor('value_minor').notNull(),
    note: text('note'),
    byName: text('by_name').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    businessFk('stock_returns_business_fk', t),
    locationFk('stock_returns_location_fk', t),
    foreignKey({
      name: 'stock_returns_order_fk',
      columns: [t.orderId, t.orgId],
      foreignColumns: [orders.id, orders.orgId],
    }),
    foreignKey({
      name: 'stock_returns_item_fk',
      columns: [t.stockItemId, t.orgId],
      foreignColumns: [stockItems.id, stockItems.orgId],
    }),
    check('stock_returns_qty_positive', sql`${t.qtyMilli} > 0`),
    check('stock_returns_value_check', sql`${t.valueMinor} >= 0`),
    index('stock_returns_order_idx').on(t.orderId),
  ],
);

/**
 * A supplier's credit note against one bill (slice 7). It lowers what the bill owes like a payment; goods bills
 * take the value off the stock item (goods sent back, or a price allowance), expense bills off the expense account.
 * Insert-only.
 */
export const supplierCredits = pgTable(
  'supplier_credits',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    billId: uuid('bill_id').notNull(),
    amountMinor: minor('amount_minor').notNull(),
    reason: text('reason').notNull(),
    creditNumber: text('credit_number'),
    stockItemId: uuid('stock_item_id'),
    /** Goods sent back to the supplier (milli base units); 0 for a price allowance. */
    qtyMilli: bigint('qty_milli', { mode: 'number' }).notNull().default(0),
    /** A typed bill: the line it is for. Null for goods, and for a bill from before there were lines. */
    billLineId: uuid('bill_line_id'),
    createdByName: text('created_by_name'),
    byMembershipId: uuid('by_membership_id'),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'supplier_credits_line_fk',
      columns: [t.billLineId, t.billId, t.orgId],
      foreignColumns: [supplierBillLines.id, supplierBillLines.billId, supplierBillLines.orgId],
    }),
    foreignKey({
      name: 'supplier_credits_by_fk',
      columns: [t.byMembershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    businessFk('supplier_credits_business_fk', t),
    locationFk('supplier_credits_location_fk', t),
    foreignKey({
      name: 'supplier_credits_bill_fk',
      columns: [t.billId, t.orgId],
      foreignColumns: [supplierBills.id, supplierBills.orgId],
    }),
    foreignKey({
      name: 'supplier_credits_item_fk',
      columns: [t.stockItemId, t.orgId],
      foreignColumns: [stockItems.id, stockItems.orgId],
    }),
    check('supplier_credits_amount_check', sql`${t.amountMinor} > 0`),
    check('supplier_credits_qty_check', sql`${t.qtyMilli} >= 0`),
    index('supplier_credits_bill_idx').on(t.billId),
  ],
);

/**
 * A re-run of deductions (slice 7): a location's paid sales between two trading days, deducted again with the
 * recipes of the day it ran, as `correction` movements (source `sale_rerun`, id = order:run) and one
 * `deductionRerunEntry` (source `stock_rerun`, id = this row). Insert-only.
 */
export const stockDeductionRuns = pgTable(
  'stock_deduction_runs',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    fromDay: date('from_day', { mode: 'string' }).notNull(),
    toDay: date('to_day', { mode: 'string' }).notNull(),
    orders: integer('orders').notNull(),
    changed: integer('changed').notNull(),
    valueMinor: minor('value_minor').notNull(),
    byName: text('by_name').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    businessFk('stock_deduction_runs_business_fk', t),
    locationFk('stock_deduction_runs_location_fk', t),
    check('stock_deduction_runs_days_check', sql`${t.fromDay} <= ${t.toDay}`),
    index('stock_deduction_runs_location_idx').on(t.locationId, t.createdAt),
  ],
);

/**
 * A stock reconciliation (slice 8): levels = movements, and each inventory account's balance = the stock value.
 * Written by the hourly job and by "Check now" in HQ; the latest one per business drives the HQ notice. Insert-only.
 */
export const stockReconciliations = pgTable(
  'stock_reconciliations',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    ok: boolean('ok').notNull(),
    problems: jsonb('problems')
      .$type<{ what: string; detail: string }[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    byName: text('by_name'),
    checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    businessFk('stock_reconciliations_business_fk', t),
    index('stock_reconciliations_business_idx').on(t.businessId, t.checkedAt),
  ],
);

/** A report someone starred on the reports hub (phase 5 slice 1). Per membership; starring again is a no-op. */
export const reportFavourites = pgTable(
  'report_favourites',
  {
    id: id(),
    orgId: orgId(),
    membershipId: uuid('membership_id').notNull(),
    reportKey: text('report_key').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'report_favourites_membership_fk',
      columns: [t.membershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    uniqueIndex('report_favourites_unique').on(t.membershipId, t.reportKey),
  ],
);

/** An HQ page someone starred in the sidebar. Per membership; starring again is a no-op. */
export const pageFavourites = pgTable(
  'page_favourites',
  {
    id: id(),
    orgId: orgId(),
    membershipId: uuid('membership_id').notNull(),
    pageKey: text('page_key').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'page_favourites_membership_fk',
      columns: [t.membershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    uniqueIndex('page_favourites_unique').on(t.membershipId, t.pageKey),
  ],
);

/**
 * One location's sales on one trading day (phase 5 slice 2): the day's summary, items and staff, built from the
 * sale and refund entries dated that day. A cache, like stock_levels: always rebuildable. `entries` is how many of
 * those entries it was built from; a different count now means the day changed (they are insert-only), so it is
 * rebuilt.
 */
export const dailySalesRollups = pgTable(
  'daily_sales_rollups',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    day: date('day', { mode: 'string' }).notNull(),
    entries: integer('entries').notNull(),
    data: jsonb('data').$type<DayRollup>().notNull(),
    builtAt: timestamp('built_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    businessFk('daily_sales_rollups_business_fk', t),
    locationFk('daily_sales_rollups_location_fk', t),
    uniqueIndex('daily_sales_rollups_unique').on(t.locationId, t.day),
  ],
);

/**
 * Manual journal entries and reversals typed in HQ (phase 5 slice 5). The lines are kept as typed (JSON) until the
 * request posts; then `entry_id` is the journal entry (source `manual`, this id). Status moves forward only and the
 * content changes only while a draft (trigger); rows are never deleted.
 */
export const manualEntryRequests = pgTable(
  'manual_entry_requests',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id'),
    /** `entry` or `reversal` (of `reverses_entry_id`). */
    kind: text('kind').notNull().default('entry'),
    /** The form that made it: null = typed as a journal entry, `transfer` = a balance transfer. */
    form: text('form'),
    /** draft, pending (left from when entries over $500 waited for approval), posted, rejected, withdrawn. */
    status: text('status').notNull().default('draft'),
    entryDate: date('entry_date', { mode: 'string' }).notNull(),
    description: text('description').notNull(),
    note: text('note'),
    autoReverseOn: date('auto_reverse_on', { mode: 'string' }),
    lines: jsonb('lines')
      .$type<
        { accountId: string; debitMinor: number; creditMinor: number; memo: string | null }[]
      >()
      .notNull(),
    debitMinor: minor('debit_minor').notNull(),
    creditMinor: minor('credit_minor').notNull(),
    reversesEntryId: uuid('reverses_entry_id'),
    /** A reversal that changed or deleted the entry it reverses (`change`, `delete`); `note` says why. */
    cancels: text('cancels'),
    /** The entry this one was posted in place of (a change). */
    correctsEntryId: uuid('corrects_entry_id'),
    requestedByUserId: uuid('requested_by_user_id').notNull(),
    requestedByName: text('requested_by_name').notNull(),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    decidedByUserId: uuid('decided_by_user_id'),
    decidedByName: text('decided_by_name'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    rejectReason: text('reject_reason'),
    entryId: uuid('entry_id'),
    /** The entry's automatic reversal; on a reversal that cancels, the opposite of the original's. */
    autoReversalEntryId: uuid('auto_reversal_entry_id'),
    updatedAt: updatedAt(),
  },
  (t) => [
    businessFk('manual_entry_requests_business_fk', t),
    locationFk('manual_entry_requests_location_fk', t),
    foreignKey({
      name: 'manual_entry_requests_entry_fk',
      columns: [t.entryId, t.orgId],
      foreignColumns: [journalEntries.id, journalEntries.orgId],
    }),
    foreignKey({
      name: 'manual_entry_requests_auto_reversal_fk',
      columns: [t.autoReversalEntryId, t.orgId],
      foreignColumns: [journalEntries.id, journalEntries.orgId],
    }),
    foreignKey({
      name: 'manual_entry_requests_reverses_fk',
      columns: [t.reversesEntryId, t.orgId],
      foreignColumns: [journalEntries.id, journalEntries.orgId],
    }),
    check(
      'manual_entry_requests_status',
      sql`${t.status} IN ('draft', 'pending', 'posted', 'rejected', 'withdrawn')`,
    ),
    check(
      'manual_entry_requests_form',
      sql`${t.form} IS NULL OR (${t.form} = 'transfer' AND ${t.kind} = 'entry')`,
    ),
    check('manual_entry_requests_kind', sql`${t.kind} IN ('entry', 'reversal')`),
    check(
      'manual_entry_requests_reversal',
      sql`(${t.kind} = 'reversal') = (${t.reversesEntryId} IS NOT NULL)`,
    ),
    foreignKey({
      name: 'manual_entry_requests_corrects_fk',
      columns: [t.correctsEntryId, t.orgId],
      foreignColumns: [journalEntries.id, journalEntries.orgId],
    }),
    check(
      'manual_entry_requests_cancels',
      sql`${t.cancels} IS NULL OR (${t.kind} = 'reversal' AND ${t.cancels} IN ('change', 'delete'))`,
    ),
    check(
      'manual_entry_requests_corrects',
      sql`${t.correctsEntryId} IS NULL OR ${t.kind} = 'entry'`,
    ),
    // One corrected entry per entry changed.
    uniqueIndex('manual_entry_requests_one_correction')
      .on(t.correctsEntryId)
      .where(sql`${t.correctsEntryId} IS NOT NULL`),
    // One live reversal per entry.
    uniqueIndex('manual_entry_requests_one_reversal')
      .on(t.reversesEntryId)
      .where(sql`${t.kind} = 'reversal' AND ${t.status} IN ('draft', 'pending', 'posted')`),
    index('manual_entry_requests_business_idx').on(t.businessId, t.status),
  ],
);

// ─── Bank and clearing (phase 5 slice 7) ────────────────────────────────────

/**
 * Columns every bank record shares. What was recorded never changes; a mistake is undone once (its entry is reversed
 * and the undone_* columns say who and why), and rows are never deleted (trigger).
 */
const undoableRecord = () => ({
  id: id(),
  orgId: orgId(),
  businessId: uuid('business_id').notNull(),
  entryDate: date('entry_date', { mode: 'string' }).notNull(),
  byName: text('by_name').notNull(),
  createdAt: createdAt(),
  undoneAt: timestamp('undone_at', { withTimezone: true }),
  undoneByName: text('undone_by_name'),
  undoneReason: text('undone_reason'),
});
const bankRecord = () => ({ ...undoableRecord(), reference: text('reference') });

/**
 * What moves a guest's balance besides bills and refunds: a payment (Dr 1100, 1010 or 1000, Cr 1050), a write-off (Dr
 * 6600, Cr 1050) or credit paid back to them (Dr 1050, Cr 1100 or 1000). Which bills it pays is worked out, oldest first.
 * Never changed, undone once.
 */
export const guestCreditEntries = pgTable(
  'guest_credit_entries',
  {
    ...bankRecord(),
    customerId: uuid('customer_id').notNull(),
    kind: text('kind', { enum: ['payment', 'write_off', 'payout'] }).notNull(),
    amountMinor: minor('amount_minor').notNull(),
    /** Payments and credit paid back: how, and where. */
    method: text('method', { enum: ['bank', 'card', 'cash', 'wages'] }),
    locationId: uuid('location_id'),
    cashMovementId: uuid('cash_movement_id'),
    /** `wages` (staff only): the posted pay run whose results took it off their pay (Dr 2420, Cr 1060). */
    payRunId: uuid('pay_run_id'),
    /** Write-offs: why. */
    reason: text('reason'),
    /** Who undid it; empty for what was undone before slice 3 of phase 9 (only the name was kept). */
    undoneByMembershipId: uuid('undone_by_membership_id'),
  },
  (t) => [
    businessFk('guest_credit_entries_business_fk', t),
    customerFk('guest_credit_entries_customer_fk', t),
    foreignKey({
      name: 'guest_credit_entries_location_fk',
      columns: [t.locationId, t.orgId],
      foreignColumns: [locations.id, locations.orgId],
    }),
    foreignKey({
      name: 'guest_credit_entries_cash_fk',
      columns: [t.cashMovementId, t.orgId],
      foreignColumns: [cashMovements.id, cashMovements.orgId],
    }),
    foreignKey({
      name: 'guest_credit_entries_undone_by_fk',
      columns: [t.undoneByMembershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    check('guest_credit_entries_amount_check', sql`${t.amountMinor} > 0`),
    check(
      'guest_credit_entries_kind_check',
      sql`(${t.kind} = 'payment' and ${t.method} in ('bank', 'card', 'cash', 'wages') and ${t.locationId} is not null and ${t.reason} is null) or (${t.kind} = 'payout' and ${t.method} in ('bank', 'cash') and ${t.locationId} is not null and ${t.reason} is null) or (${t.kind} = 'write_off' and ${t.method} is null and ${t.reason} is not null)`,
    ),
    check(
      'guest_credit_entries_cash_check',
      sql`(${t.method} = 'cash') is not distinct from (${t.cashMovementId} is not null) or (${t.method} is null and ${t.cashMovementId} is null)`,
    ),
    foreignKey({
      name: 'guest_credit_entries_pay_run_fk',
      columns: [t.payRunId, t.orgId],
      foreignColumns: [payRuns.id, payRuns.orgId],
    }),
    check(
      'guest_credit_entries_wages_check',
      sql`(${t.method} is not distinct from 'wages') = (${t.payRunId} is not null)`,
    ),
    index('guest_credit_entries_pay_run_idx')
      .on(t.payRunId)
      .where(sql`${t.payRunId} is not null`),
    index('guest_credit_entries_customer_idx').on(t.customerId),
    index('guest_credit_entries_business_idx').on(t.businessId, t.entryDate),
  ],
);

/** Cash taken to the bank (Dr 1100, Cr 1020), and the closed drawers it came from. */
export const bankDeposits = pgTable(
  'bank_deposits',
  {
    ...bankRecord(),
    locationId: uuid('location_id').notNull(),
    amountMinor: minor('amount_minor').notNull(),
    shiftIds: uuid('shift_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
  },
  (t) => [
    businessFk('bank_deposits_business_fk', t),
    locationFk('bank_deposits_location_fk', t),
    check('bank_deposits_amount_check', sql`${t.amountMinor} > 0`),
    index('bank_deposits_business_idx').on(t.businessId, t.entryDate),
  ],
);

/** A processor's payout of card sales (Dr 1100 and 6400, Cr 1010). `source`: typed by hand for now. */
export const cardSettlements = pgTable(
  'card_settlements',
  {
    ...bankRecord(),
    locationId: uuid('location_id').notNull(),
    source: text('source').notNull().default('manual'),
    coversFrom: date('covers_from', { mode: 'string' }).notNull(),
    coversTo: date('covers_to', { mode: 'string' }).notNull(),
    grossMinor: minor('gross_minor').notNull(),
    feesMinor: minor('fees_minor').notNull(),
  },
  (t) => [
    businessFk('card_settlements_business_fk', t),
    locationFk('card_settlements_location_fk', t),
    check(
      'card_settlements_amounts_check',
      sql`${t.grossMinor} > 0 AND ${t.feesMinor} >= 0 AND ${t.feesMinor} <= ${t.grossMinor}`,
    ),
    check('card_settlements_span_check', sql`${t.coversFrom} <= ${t.coversTo}`),
    index('card_settlements_business_idx').on(t.businessId, t.entryDate),
  ],
);

/** Sales tax paid for a month (Dr 2100, Cr 1100). */
export const taxPayments = pgTable(
  'tax_payments',
  {
    ...bankRecord(),
    /** "2026-11" */
    month: text('month').notNull(),
    amountMinor: minor('amount_minor').notNull(),
  },
  (t) => [
    businessFk('tax_payments_business_fk', t),
    check('tax_payments_amount_check', sql`${t.amountMinor} > 0`),
    check('tax_payments_month_check', sql`${t.month} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    index('tax_payments_business_idx').on(t.businessId, t.month),
  ],
);

/** Tips handed to the person who earned them (Dr 2200, Cr 1000 from the drawer or 1100). */
export const tipPayouts = pgTable(
  'tip_payouts',
  {
    ...bankRecord(),
    locationId: uuid('location_id').notNull(),
    membershipId: uuid('membership_id').notNull(),
    staffName: text('staff_name').notNull(),
    method: text('method').notNull(),
    amountMinor: minor('amount_minor').notNull(),
    /** From the drawer: the paid-out its cash count sees. */
    cashMovementId: uuid('cash_movement_id'),
    /** Through payroll (slice 7): the pay run whose entry paid it (its 2200 debit), so it has no entry of its own. */
    payRunId: uuid('pay_run_id'),
  },
  (t) => [
    businessFk('tip_payouts_business_fk', t),
    locationFk('tip_payouts_location_fk', t),
    foreignKey({
      name: 'tip_payouts_membership_fk',
      columns: [t.membershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    foreignKey({
      name: 'tip_payouts_cash_movement_fk',
      columns: [t.cashMovementId, t.orgId],
      foreignColumns: [cashMovements.id, cashMovements.orgId],
    }),
    check('tip_payouts_amount_check', sql`${t.amountMinor} > 0`),
    check(
      'tip_payouts_method_check',
      sql`(${t.method} = 'cash' AND ${t.cashMovementId} IS NOT NULL AND ${t.payRunId} IS NULL) OR (${t.method} = 'bank' AND ${t.cashMovementId} IS NULL AND ${t.payRunId} IS NULL) OR (${t.method} = 'payroll' AND ${t.cashMovementId} IS NULL AND ${t.payRunId} IS NOT NULL)`,
    ),
    index('tip_payouts_location_idx').on(t.locationId, t.entryDate),
  ],
);

/**
 * An expense someone recorded in HQ (Dr an expense account, Cr the bank or the drawer), posted once with it. The id
 * comes from the form, so sending it twice records it once.
 */
export const expenses = pgTable(
  'expenses',
  {
    ...undoableRecord(),
    locationId: uuid('location_id').notNull(),
    accountId: uuid('account_id').notNull(),
    amountMinor: minor('amount_minor').notNull(),
    /** `bank` (1100) or `drawer` (1000, a paid-out its count sees). */
    paidFrom: text('paid_from').notNull(),
    note: text('note'),
    cashMovementId: uuid('cash_movement_id'),
  },
  (t) => [
    unique('expenses_id_org_unique').on(t.id, t.orgId),
    businessFk('expenses_business_fk', t),
    locationFk('expenses_location_fk', t),
    foreignKey({
      name: 'expenses_account_fk',
      columns: [t.accountId, t.orgId],
      foreignColumns: [accounts.id, accounts.orgId],
    }),
    foreignKey({
      name: 'expenses_cash_movement_fk',
      columns: [t.cashMovementId, t.orgId],
      foreignColumns: [cashMovements.id, cashMovements.orgId],
    }),
    check('expenses_amount_check', sql`${t.amountMinor} > 0`),
    check(
      'expenses_paid_from_check',
      sql`(${t.paidFrom} = 'bank' AND ${t.cashMovementId} IS NULL) OR (${t.paidFrom} = 'drawer' AND ${t.cashMovementId} IS NOT NULL)`,
    ),
    index('expenses_business_idx').on(t.businessId, t.entryDate),
  ],
);

/** The photo of an expense's receipt, at most one each, never changed. Kept here so backups and RLS cover it. */
export const expenseReceipts = pgTable(
  'expense_receipts',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    expenseId: uuid('expense_id').notNull(),
    /** Read from the picture's own bytes, never from what the browser said. */
    contentType: text('content_type').notNull(),
    image: bytea('image').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    businessFk('expense_receipts_business_fk', t),
    foreignKey({
      name: 'expense_receipts_expense_fk',
      columns: [t.expenseId, t.orgId],
      foreignColumns: [expenses.id, expenses.orgId],
    }),
    uniqueIndex('expense_receipts_expense_unique').on(t.expenseId),
  ],
);

/** A bank statement whose lines were ticked off against 1100 until they added up to its closing balance. */
export const bankStatements = pgTable(
  'bank_statements',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    statementDate: date('statement_date', { mode: 'string' }).notNull(),
    balanceMinor: minor('balance_minor').notNull(),
    byName: text('by_name').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('bank_statements_id_org_unique').on(t.id, t.orgId),
    businessFk('bank_statements_business_fk', t),
    uniqueIndex('bank_statements_day_unique').on(t.businessId, t.statementDate),
  ],
);

/** The journal lines on a matched statement; each line is on one statement at most. */
export const bankStatementLines = pgTable(
  'bank_statement_lines',
  {
    lineId: uuid('line_id').primaryKey(),
    orgId: orgId(),
    statementId: uuid('statement_id').notNull(),
  },
  (t) => [
    foreignKey({
      name: 'bank_statement_lines_line_fk',
      columns: [t.lineId, t.orgId],
      foreignColumns: [journalLines.id, journalLines.orgId],
    }),
    foreignKey({
      name: 'bank_statement_lines_statement_fk',
      columns: [t.statementId, t.orgId],
      foreignColumns: [bankStatements.id, bankStatements.orgId],
    }).onDelete('cascade'),
    index('bank_statement_lines_statement_idx').on(t.statementId),
  ],
);

// ─── Month end and scheduled reports (phase 5 slice 8) ─────────────────────

/**
 * A locked month: nothing posts on or before its last day (trigger on journal_entries). One row per lock; unlocking
 * fills unlocked_* once, so the rows are the record of who locked and unlocked what. Never deleted.
 */
export const accountingPeriods = pgTable(
  'accounting_periods',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    /** "2026-11" */
    month: text('month').notNull(),
    lockedAt: timestamp('locked_at', { withTimezone: true }).notNull().defaultNow(),
    lockedByName: text('locked_by_name').notNull(),
    /** What the checklist still warned about when it was locked. */
    warnings: jsonb('warnings')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    unlockedAt: timestamp('unlocked_at', { withTimezone: true }),
    unlockedByName: text('unlocked_by_name'),
    unlockReason: text('unlock_reason'),
  },
  (t) => [
    businessFk('accounting_periods_business_fk', t),
    check('accounting_periods_month_check', sql`${t.month} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    uniqueIndex('accounting_periods_locked_unique')
      .on(t.businessId, t.month)
      .where(sql`${t.unlockedAt} is null`),
  ],
);

/** A report e-mailed to members on a clock. Each gets it only if their own role may see it. */
export const reportSchedules = pgTable(
  'report_schedules',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    /** One location's report; null = every location the recipient may see. */
    locationId: uuid('location_id'),
    reportKey: text('report_key').notNull(),
    cadence: text('cadence').notNull(),
    weekday: integer('weekday'),
    /** Minutes after midnight on the location's clock. */
    minuteOfDay: integer('minute_of_day').notNull(),
    covers: text('covers').notNull(),
    /** The file attached: csv, xlsx or pdf. */
    format: text('format').notNull().default('csv'),
    membershipIds: uuid('membership_ids').array().notNull(),
    createdByMembershipId: uuid('created_by_membership_id').notNull(),
    createdByName: text('created_by_name').notNull(),
    nextRunAt: timestamp('next_run_at', { withTimezone: true }).notNull(),
    lastSentAt: timestamp('last_sent_at', { withTimezone: true }),
    lastProblem: text('last_problem'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    businessFk('report_schedules_business_fk', t),
    locationFk('report_schedules_location_fk', t),
    foreignKey({
      name: 'report_schedules_created_by_fk',
      columns: [t.createdByMembershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    check(
      'report_schedules_cadence_check',
      sql`(${t.cadence} = 'weekly' and ${t.weekday} between 0 and 6) or (${t.cadence} in ('daily', 'monthly') and ${t.weekday} is null)`,
    ),
    check('report_schedules_format_check', sql`${t.format} in ('csv', 'xlsx', 'pdf')`),
    check('report_schedules_minute_check', sql`${t.minuteOfDay} between 0 and 1439`),
    index('report_schedules_due_idx').on(t.nextRunAt),
    index('report_schedules_business_idx').on(t.businessId),
  ],
);

// ─── Staff and payroll (phase 6) ────────────────────────────────────────────

/** What someone does on a shift (server, line cook), with a default rate. Archived, never deleted. */
export const jobRoles = pgTable(
  'job_roles',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    name: text('name').notNull(),
    defaultRateMinor: minor('default_rate_minor').notNull(),
    tipped: boolean('tipped').notNull().default(false),
    /** A design token's name, the role's colour on the rota. */
    tone: text('tone').notNull().default('info'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('job_roles_id_org_unique').on(t.id, t.orgId),
    businessFk('job_roles_business_fk', t),
    uniqueIndex('job_roles_business_name_unique').on(t.businessId, sql`lower(${t.name})`),
    check('job_roles_rate_check', sql`${t.defaultRateMinor} >= 0`),
    check(
      'job_roles_tone_check',
      sql`${t.tone} in ('info', 'success', 'warning', 'danger', 'primary')`,
    ),
  ],
);

/**
 * Employment facts of someone who works shifts, one per membership. Never an SSN, bank account or tax form: those stay
 * with the payroll provider (plan §2).
 */
export const staffProfiles = pgTable(
  'staff_profiles',
  {
    membershipId: uuid('membership_id').primaryKey(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    employmentType: text('employment_type').notNull().default('hourly'),
    exempt: boolean('exempt').notNull().default(false),
    salaryMinor: minor('salary_minor'),
    homeLocationId: uuid('home_location_id'),
    defaultJobRoleId: uuid('default_job_role_id'),
    startedOn: date('started_on', { mode: 'string' }),
    endedOn: date('ended_on', { mode: 'string' }),
    payrollId: text('payroll_id'),
    updatedByName: text('updated_by_name'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    foreignKey({
      name: 'staff_profiles_membership_fk',
      columns: [t.membershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    businessFk('staff_profiles_business_fk', t),
    foreignKey({
      name: 'staff_profiles_home_location_fk',
      columns: [t.homeLocationId, t.orgId],
      foreignColumns: [locations.id, locations.orgId],
    }),
    foreignKey({
      name: 'staff_profiles_default_job_role_fk',
      columns: [t.defaultJobRoleId, t.orgId],
      foreignColumns: [jobRoles.id, jobRoles.orgId],
    }),
    check('staff_profiles_type_check', sql`${t.employmentType} in ('hourly', 'salaried')`),
    check(
      'staff_profiles_salary_check',
      sql`(${t.employmentType} = 'salaried' and (${t.salaryMinor} is null or ${t.salaryMinor} >= 0)) or (${t.employmentType} = 'hourly' and ${t.salaryMinor} is null)`,
    ),
    check(
      'staff_profiles_dates_check',
      sql`${t.endedOn} is null or ${t.startedOn} is null or ${t.endedOn} >= ${t.startedOn}`,
    ),
  ],
);

/**
 * A person's rate for a job role from a day on. Insert-only versions (like recipes): a change is a new row, and a row with
 * `active = false` takes the role away from that day. A shift is paid at the rate in force on its day.
 */
export const staffRates = pgTable(
  'staff_rates',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    membershipId: uuid('membership_id').notNull(),
    jobRoleId: uuid('job_role_id').notNull(),
    rateMinor: minor('rate_minor').notNull(),
    validFrom: date('valid_from', { mode: 'string' }).notNull(),
    active: boolean('active').notNull().default(true),
    createdByName: text('created_by_name').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    businessFk('staff_rates_business_fk', t),
    foreignKey({
      name: 'staff_rates_membership_fk',
      columns: [t.membershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    foreignKey({
      name: 'staff_rates_job_role_fk',
      columns: [t.jobRoleId, t.orgId],
      foreignColumns: [jobRoles.id, jobRoles.orgId],
    }),
    check('staff_rates_rate_check', sql`${t.rateMinor} >= 0`),
    index('staff_rates_membership_idx').on(t.membershipId, t.validFrom),
  ],
);

/** A location's labour rules (plan §4): its state, work week, overtime rule, rounding and automatic break. */
export const labourSettings = pgTable(
  'labour_settings',
  {
    locationId: uuid('location_id').primaryKey(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    /** US postal code; decides which overtime rules apply and whether HQ warns. */
    state: text('state'),
    workweekStart: integer('workweek_start').notNull().default(1),
    overtimeRule: text('overtime_rule').notNull().default('weekly40'),
    roundingMinutes: integer('rounding_minutes').notNull().default(0),
    autoBreakMinutes: integer('auto_break_minutes'),
    autoBreakAfterMinutes: integer('auto_break_after_minutes'),
    /** Labour cost target as a share of sales, in parts per million (300 000 = 30%), shown on the rota. */
    labourTargetPpm: integer('labour_target_ppm').notNull().default(300_000),
    updatedByName: text('updated_by_name').notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [
    locationFk('labour_settings_location_fk', t),
    businessFk('labour_settings_business_fk', t),
    check('labour_settings_state_check', sql`${t.state} is null or ${t.state} ~ '^[A-Z]{2}$'`),
    check('labour_settings_week_check', sql`${t.workweekStart} between 0 and 6`),
    check('labour_settings_rule_check', sql`${t.overtimeRule} in ('weekly40')`),
    check('labour_settings_rounding_check', sql`${t.roundingMinutes} in (0, 5, 6, 15)`),
    check('labour_settings_target_check', sql`${t.labourTargetPpm} between 10000 and 1000000`),
    check(
      'labour_settings_break_check',
      sql`(${t.autoBreakMinutes} is null) = (${t.autoBreakAfterMinutes} is null)`,
    ),
  ],
);

/** The minimum wage a location's owner typed, from a day on (insert-only). Tably warns with it; it decides nothing. */
export const minimumWages = pgTable(
  'minimum_wages',
  {
    id: id(),
    orgId: orgId(),
    locationId: uuid('location_id').notNull(),
    validFrom: date('valid_from', { mode: 'string' }).notNull(),
    minimumMinor: minor('minimum_minor').notNull(),
    tippedMinimumMinor: minor('tipped_minimum_minor').notNull(),
    createdByName: text('created_by_name').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    locationFk('minimum_wages_location_fk', t),
    check(
      'minimum_wages_amounts_check',
      sql`${t.minimumMinor} >= 0 and ${t.tippedMinimumMinor} >= 0 and ${t.tippedMinimumMinor} <= ${t.minimumMinor}`,
    ),
    index('minimum_wages_location_idx').on(t.locationId, t.validFrom),
  ],
);

/**
 * One clock in to clock out (phase 6 slice 2). A fact: the only change allowed is the clock out, once (trigger); a
 * correction is a change with a reason (slice 4). One open entry per person.
 */
export const timeEntries = pgTable(
  'time_entries',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    membershipId: uuid('membership_id').notNull(),
    /** Null for someone with no job role yet (flagged on the timesheet). */
    jobRoleId: uuid('job_role_id'),
    /** The trading day the shift started in. */
    tradingDay: date('trading_day', { mode: 'string' }).notNull(),
    clockedInAt: timestamp('clocked_in_at', { withTimezone: true }).notNull(),
    clockedOutAt: timestamp('clocked_out_at', { withTimezone: true }),
    /** terminal (cloud), relay, or hq (slice 4). */
    source: text('source').notNull().default('terminal'),
    deviceId: uuid('device_id'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('time_entries_id_org_unique').on(t.id, t.orgId),
    businessFk('time_entries_business_fk', t),
    locationFk('time_entries_location_fk', t),
    foreignKey({
      name: 'time_entries_membership_fk',
      columns: [t.membershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    foreignKey({
      name: 'time_entries_job_role_fk',
      columns: [t.jobRoleId, t.orgId],
      foreignColumns: [jobRoles.id, jobRoles.orgId],
    }),
    check(
      'time_entries_order_check',
      sql`${t.clockedOutAt} is null or ${t.clockedOutAt} >= ${t.clockedInAt}`,
    ),
    check('time_entries_source_check', sql`${t.source} in ('terminal', 'relay', 'hq')`),
    uniqueIndex('time_entries_one_open')
      .on(t.membershipId)
      .where(sql`${t.clockedOutAt} is null`),
    index('time_entries_location_day_idx').on(t.locationId, t.tradingDay),
  ],
);

/** A break inside a time entry; ended once, never otherwise changed. One open break per entry. */
export const timeBreaks = pgTable(
  'time_breaks',
  {
    id: id(),
    orgId: orgId(),
    entryId: uuid('entry_id').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    paid: boolean('paid').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'time_breaks_entry_fk',
      columns: [t.entryId, t.orgId],
      foreignColumns: [timeEntries.id, timeEntries.orgId],
    }),
    check('time_breaks_order_check', sql`${t.endedAt} is null or ${t.endedAt} >= ${t.startedAt}`),
    uniqueIndex('time_breaks_one_open')
      .on(t.entryId)
      .where(sql`${t.endedAt} is null`),
    index('time_breaks_entry_idx').on(t.entryId),
  ],
);

/**
 * A business's pay period (phase 6 slice 4): start, end and pay date. Approving it (`payroll:run`) locks the time of
 * every location in it (trigger): a time entry, break or change on a trading day inside an approved period is refused.
 */
export const payPeriods = pgTable(
  'pay_periods',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    startsOn: date('starts_on', { mode: 'string' }).notNull(),
    endsOn: date('ends_on', { mode: 'string' }).notNull(),
    payDate: date('pay_date', { mode: 'string' }).notNull(),
    /** open, approved (locked), exported and posted (slice 7). */
    status: text('status').notNull().default('open'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    approvedByName: text('approved_by_name'),
    createdByName: text('created_by_name').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('pay_periods_id_org_unique').on(t.id, t.orgId),
    unique('pay_periods_start_unique').on(t.businessId, t.startsOn),
    businessFk('pay_periods_business_fk', t),
    check(
      'pay_periods_dates_check',
      sql`${t.endsOn} >= ${t.startsOn} and ${t.payDate} >= ${t.startsOn}`,
    ),
    check(
      'pay_periods_status_check',
      sql`${t.status} in ('open', 'approved', 'exported', 'posted')`,
    ),
  ],
);

/**
 * Every edit of a time entry (phase 6 slice 4): what it was, what it becomes, the reason, who asked and who decided.
 * Applied at once when the person editing may approve time (`time:approve`), otherwise pending until a manager
 * approves or rejects it. Only the decision is ever written after the insert, once (trigger); never deleted.
 */
export const timeEntryChanges = pgTable(
  'time_entry_changes',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    entryId: uuid('entry_id').notNull(),
    /** close: a forgotten clock-out; correct: other times, job role or breaks. */
    kind: text('kind').notNull(),
    before: jsonb('before').notNull(),
    after: jsonb('after').notNull(),
    reason: text('reason').notNull(),
    status: text('status').notNull().default('pending'),
    requestedByMembershipId: uuid('requested_by_membership_id').notNull(),
    requestedByName: text('requested_by_name').notNull(),
    decidedByName: text('decided_by_name'),
    /** Who applied or rejected it (null on edits decided before this was recorded). */
    decidedByMembershipId: uuid('decided_by_membership_id'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    rejectReason: text('reject_reason'),
    /** An owner applied an edit of their own hours (nobody else may; a trigger checks it). */
    selfApproved: boolean('self_approved').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    businessFk('time_entry_changes_business_fk', t),
    locationFk('time_entry_changes_location_fk', t),
    foreignKey({
      name: 'time_entry_changes_entry_fk',
      columns: [t.entryId, t.orgId],
      foreignColumns: [timeEntries.id, timeEntries.orgId],
    }),
    check('time_entry_changes_kind_check', sql`${t.kind} in ('close', 'correct')`),
    check(
      'time_entry_changes_status_check',
      sql`${t.status} in ('pending', 'applied', 'rejected')`,
    ),
    check('time_entry_changes_reason_check', sql`length(trim(${t.reason})) > 0`),
    uniqueIndex('time_entry_changes_one_pending')
      .on(t.entryId)
      .where(sql`${t.status} = 'pending'`),
    index('time_entry_changes_location_idx').on(t.locationId, t.status),
  ],
);

/**
 * A manager's approval of one person's timesheet at a location for a pay period (phase 6 slice 4), with the hours it
 * approved. An edit to that time afterwards removes it (the edit is kept in `time_entry_changes`).
 */
export const timesheetApprovals = pgTable(
  'timesheet_approvals',
  {
    id: id(),
    orgId: orgId(),
    payPeriodId: uuid('pay_period_id').notNull(),
    locationId: uuid('location_id').notNull(),
    membershipId: uuid('membership_id').notNull(),
    workedSeconds: integer('worked_seconds').notNull(),
    overtimeSeconds: integer('overtime_seconds').notNull(),
    approvedByMembershipId: uuid('approved_by_membership_id').notNull(),
    approvedByName: text('approved_by_name').notNull(),
    /** An owner approved their own timesheet (nobody else may; a trigger checks it). */
    selfApproved: boolean('self_approved').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    unique('timesheet_approvals_unique').on(t.payPeriodId, t.locationId, t.membershipId),
    foreignKey({
      name: 'timesheet_approvals_period_fk',
      columns: [t.payPeriodId, t.orgId],
      foreignColumns: [payPeriods.id, payPeriods.orgId],
    }),
    locationFk('timesheet_approvals_location_fk', t),
    foreignKey({
      name: 'timesheet_approvals_membership_fk',
      columns: [t.membershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
  ],
);

/**
 * The rota (phase 6 slice 5): planned shifts per location. Not the cash drawer's `shifts`. A planning tool, so rows
 * change and go; `published_at` says staff may see it (a change after it shows as changed until published again).
 */
export const rotaShifts = pgTable(
  'rota_shifts',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    /** Null: an open shift. */
    membershipId: uuid('membership_id'),
    jobRoleId: uuid('job_role_id'),
    /** The trading day the shift starts in. */
    tradingDay: date('trading_day', { mode: 'string' }).notNull(),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    breakMinutes: integer('break_minutes').notNull().default(0),
    note: text('note'),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    createdByName: text('created_by_name').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    businessFk('rota_shifts_business_fk', t),
    locationFk('rota_shifts_location_fk', t),
    foreignKey({
      name: 'rota_shifts_membership_fk',
      columns: [t.membershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    foreignKey({
      name: 'rota_shifts_job_role_fk',
      columns: [t.jobRoleId, t.orgId],
      foreignColumns: [jobRoles.id, jobRoles.orgId],
    }),
    index('rota_shifts_location_day_idx').on(t.locationId, t.tradingDay),
    index('rota_shifts_person_day_idx').on(t.membershipId, t.tradingDay),
    check('rota_shifts_times_check', sql`${t.endsAt} > ${t.startsAt}`),
    check(
      'rota_shifts_break_check',
      sql`${t.breakMinutes} >= 0 and ${t.breakMinutes} * interval '1 minute' < ${t.endsAt} - ${t.startsAt}`,
    ),
    check(
      'rota_shifts_who_check',
      sql`${t.membershipId} is not null or ${t.jobRoleId} is not null`,
    ),
  ],
);

/**
 * Leave policies (phase 6 slice 6), per business: paid time off Tably keeps (`tracked_by = 'tably'`: a yearly grant,
 * accrual on hours worked, a cap, a carry-over limit), sick leave the payroll provider keeps (`'provider'`: balances as
 * it last reported them), unpaid leave (`'none'`). Archived, never deleted.
 */
export const leavePolicies = pgTable(
  'leave_policies',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    name: text('name').notNull(),
    /** pto, sick or unpaid: how the pay run reports the hours. */
    kind: text('kind').notNull(),
    trackedBy: text('tracked_by').notNull(),
    /** Seconds earned per second worked, in ppm (1 h per 30 h = 33 333). */
    accrualPpm: integer('accrual_ppm').notNull().default(0),
    yearlyGrantSeconds: integer('yearly_grant_seconds').notNull().default(0),
    capSeconds: integer('cap_seconds'),
    carryOverSeconds: integer('carry_over_seconds'),
    isActive: boolean('is_active').notNull().default(true),
    updatedByName: text('updated_by_name').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('leave_policies_id_org_unique').on(t.id, t.orgId),
    businessFk('leave_policies_business_fk', t),
    uniqueIndex('leave_policies_business_name_unique').on(t.businessId, sql`lower(${t.name})`),
    check('leave_policies_kind_check', sql`${t.kind} in ('pto', 'sick', 'unpaid')`),
    check(
      'leave_policies_tracked_check',
      sql`${t.trackedBy} in ('tably', 'provider', 'none') and ((${t.kind} = 'unpaid') = (${t.trackedBy} = 'none'))`,
    ),
    check(
      'leave_policies_numbers_check',
      sql`${t.accrualPpm} between 0 and 1000000 and ${t.yearlyGrantSeconds} >= 0 and coalesce(${t.capSeconds}, 0) >= 0 and coalesce(${t.carryOverSeconds}, 0) >= 0`,
    ),
  ],
);

/**
 * Changes to a leave balance (insert-only): `adjust` adds or takes seconds from a Tably-kept balance (an opening
 * balance, a correction); `reported` is the balance the payroll provider reported for a policy it keeps, on a day.
 */
export const leaveAdjustments = pgTable(
  'leave_adjustments',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    policyId: uuid('policy_id').notNull(),
    membershipId: uuid('membership_id').notNull(),
    kind: text('kind').notNull(),
    day: date('day', { mode: 'string' }).notNull(),
    seconds: integer('seconds').notNull(),
    reason: text('reason').notNull(),
    createdByName: text('created_by_name').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    businessFk('leave_adjustments_business_fk', t),
    foreignKey({
      name: 'leave_adjustments_policy_fk',
      columns: [t.policyId, t.orgId],
      foreignColumns: [leavePolicies.id, leavePolicies.orgId],
    }),
    foreignKey({
      name: 'leave_adjustments_membership_fk',
      columns: [t.membershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    check('leave_adjustments_kind_check', sql`${t.kind} in ('adjust', 'reported')`),
    check('leave_adjustments_reported_check', sql`${t.kind} = 'adjust' or ${t.seconds} >= 0`),
    check('leave_adjustments_reason_check', sql`length(trim(${t.reason})) > 0`),
    index('leave_adjustments_person_idx').on(t.membershipId, t.policyId),
  ],
);

/**
 * Leave requests: a person, a policy, days and the hours they take; pending, then approved, rejected or cancelled
 * (forward only, a trigger). Approving takes the person off their rota shifts in those days. Nobody approves their own
 * (owners may, `self_approved`).
 */
export const leaveRequests = pgTable(
  'leave_requests',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    /** Where it was asked for and is approved: an approver needs this location. */
    locationId: uuid('location_id').notNull(),
    membershipId: uuid('membership_id').notNull(),
    policyId: uuid('policy_id').notNull(),
    startsOn: date('starts_on', { mode: 'string' }).notNull(),
    endsOn: date('ends_on', { mode: 'string' }).notNull(),
    seconds: integer('seconds').notNull(),
    note: text('note'),
    status: text('status').notNull().default('pending'),
    requestedByMembershipId: uuid('requested_by_membership_id').notNull(),
    requestedByName: text('requested_by_name').notNull(),
    decidedByMembershipId: uuid('decided_by_membership_id'),
    decidedByName: text('decided_by_name'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    rejectReason: text('reject_reason'),
    selfApproved: boolean('self_approved').notNull().default(false),
    /** Rota shifts the approval opened up (they had the person on them). */
    openedShifts: integer('opened_shifts').notNull().default(0),
    cancelledByName: text('cancelled_by_name'),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    businessFk('leave_requests_business_fk', t),
    locationFk('leave_requests_location_fk', t),
    foreignKey({
      name: 'leave_requests_membership_fk',
      columns: [t.membershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    foreignKey({
      name: 'leave_requests_policy_fk',
      columns: [t.policyId, t.orgId],
      foreignColumns: [leavePolicies.id, leavePolicies.orgId],
    }),
    check('leave_requests_days_check', sql`${t.endsOn} >= ${t.startsOn}`),
    check('leave_requests_seconds_check', sql`${t.seconds} > 0`),
    check(
      'leave_requests_status_check',
      sql`${t.status} in ('pending', 'approved', 'rejected', 'cancelled')`,
    ),
    index('leave_requests_person_idx').on(t.membershipId, t.startsOn),
    index('leave_requests_location_idx').on(t.locationId, t.status),
  ],
);

/**
 * A pay period's payroll (phase 6 slice 7): made when its file is sent to the payroll provider, one live run per period.
 * Status moves forward only (exported, imported, posted, reversed); a trigger keeps it so and refuses DELETE. A
 * reversed run (phase 6 slice 7b) stays on record with its reason; the period can then have a corrected run.
 */
export const payRuns = pgTable(
  'pay_runs',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    payPeriodId: uuid('pay_period_id').notNull(),
    status: text('status').notNull().default('exported'),
    exportedByName: text('exported_by_name').notNull(),
    exportedAt: timestamp('exported_at', { withTimezone: true }).notNull().defaultNow(),
    postedByName: text('posted_by_name'),
    postedAt: timestamp('posted_at', { withTimezone: true }),
    reversedByName: text('reversed_by_name'),
    reversedAt: timestamp('reversed_at', { withTimezone: true }),
    reversalReason: text('reversal_reason'),
    /** The day the reversing entries are dated. */
    reversalDate: date('reversal_date', { mode: 'string' }),
    createdAt: createdAt(),
  },
  (t) => [
    unique('pay_runs_id_org_unique').on(t.id, t.orgId),
    uniqueIndex('pay_runs_period_live_unique')
      .on(t.payPeriodId)
      .where(sql`${t.status} <> 'reversed'`),
    businessFk('pay_runs_business_fk', t),
    foreignKey({
      name: 'pay_runs_period_fk',
      columns: [t.payPeriodId, t.orgId],
      foreignColumns: [payPeriods.id, payPeriods.orgId],
    }),
    check(
      'pay_runs_status_check',
      sql`${t.status} in ('exported', 'imported', 'posted', 'reversed')`,
    ),
    check(
      'pay_runs_reversal_check',
      sql`(${t.status} = 'reversed') = (${t.reversedAt} IS NOT NULL AND ${t.reversalReason} IS NOT NULL AND ${t.reversalDate} IS NOT NULL)`,
    ),
  ],
);

/** What Tably sent for one person at one location (insert-only, written when the run is made). */
export const payRunLines = pgTable(
  'pay_run_lines',
  {
    id: id(),
    orgId: orgId(),
    payRunId: uuid('pay_run_id').notNull(),
    membershipId: uuid('membership_id').notNull(),
    name: text('name').notNull(),
    locationId: uuid('location_id').notNull(),
    locationName: text('location_name').notNull(),
    regularSeconds: integer('regular_seconds').notNull(),
    overtimeSeconds: integer('overtime_seconds').notNull(),
    ptoSeconds: integer('pto_seconds').notNull(),
    sickSeconds: integer('sick_seconds').notNull(),
    unpaidSeconds: integer('unpaid_seconds').notNull(),
    grossEstimateMinor: minor('gross_estimate_minor'),
    cardTipsMinor: minor('card_tips_minor').notNull(),
    cashTipsMinor: minor('cash_tips_minor').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'pay_run_lines_run_fk',
      columns: [t.payRunId, t.orgId],
      foreignColumns: [payRuns.id, payRuns.orgId],
    }),
    foreignKey({
      name: 'pay_run_lines_membership_fk',
      columns: [t.membershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    locationFk('pay_run_lines_location_fk', t),
    unique('pay_run_lines_unique').on(t.payRunId, t.membershipId, t.locationId),
  ],
);

/** One import of the provider's results (insert-only). The latest one before posting is the one posted. */
export const payRunImports = pgTable(
  'pay_run_imports',
  {
    id: id(),
    orgId: orgId(),
    payRunId: uuid('pay_run_id').notNull(),
    fileName: text('file_name'),
    taxesRemittedByProvider: boolean('taxes_remitted_by_provider').notNull(),
    importedByName: text('imported_by_name').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('pay_run_imports_id_org_unique').on(t.id, t.orgId),
    foreignKey({
      name: 'pay_run_imports_run_fk',
      columns: [t.payRunId, t.orgId],
      foreignColumns: [payRuns.id, payRuns.orgId],
    }),
    index('pay_run_imports_run_idx').on(t.payRunId, t.createdAt),
  ],
);

/** The provider's numbers for one person in one import (insert-only, cents). */
export const payRunResults = pgTable(
  'pay_run_results',
  {
    id: id(),
    orgId: orgId(),
    importId: uuid('import_id').notNull(),
    membershipId: uuid('membership_id').notNull(),
    grossMinor: minor('gross_minor').notNull(),
    tipsMinor: minor('tips_minor').notNull(),
    employeeTaxesMinor: minor('employee_taxes_minor').notNull(),
    deductionsMinor: minor('deductions_minor').notNull(),
    netMinor: minor('net_minor').notNull(),
    employerTaxesMinor: minor('employer_taxes_minor').notNull(),
    employerBenefitsMinor: minor('employer_benefits_minor').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'pay_run_results_import_fk',
      columns: [t.importId, t.orgId],
      foreignColumns: [payRunImports.id, payRunImports.orgId],
    }),
    foreignKey({
      name: 'pay_run_results_membership_fk',
      columns: [t.membershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    unique('pay_run_results_unique').on(t.importId, t.membershipId),
    check(
      'pay_run_results_adds_up_check',
      sql`${t.netMinor} = ${t.grossMinor} + ${t.tipsMinor} - ${t.employeeTaxesMinor} - ${t.deductionsMinor}`,
    ),
  ],
);

// ─── The online storefront (docs/phase-7-plan.md §6, slice 3) ──────────────────────────────────

/**
 * A location's public ordering page. The slug is unique across Tably (one global index): the public API finds a
 * storefront only through `public_storefront_by_slug()`, published ones only.
 */
export const storefronts = pgTable(
  'storefronts',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    slug: text('slug').notNull(),
    published: boolean('published').notNull().default(false),
    displayName: text('display_name').notNull(),
    description: text('description'),
    pickupLeadMinutes: integer('pickup_lead_minutes').notNull().default(20),
    slotCapacity: integer('slot_capacity').notNull().default(10),
    tipsEnabled: boolean('tips_enabled').notNull().default(false),
    contactPhone: text('contact_phone'),
    /** Online orders paused until then (the pause switch; slice 6). */
    pausedUntil: timestamp('paused_until', { withTimezone: true }),
    /** What guests can order (docs/phase-8-plan.md §10): both off until somebody turns them on (`storefront_changes`). */
    pickupOrders: boolean('pickup_orders').notNull().default(false),
    tableOrders: boolean('table_orders').notNull().default(false),
    /** Orders from the table paused until then. */
    tablePausedUntil: timestamp('table_paused_until', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('storefronts_slug_unique').on(t.slug),
    uniqueIndex('storefronts_location_unique').on(t.locationId),
    unique('storefronts_id_org_unique').on(t.id, t.orgId),
    locationFk('storefronts_location_fk', t),
    businessFk('storefronts_business_fk', t),
    check(
      'storefronts_slug_check',
      sql`${t.slug} ~ '^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,38}[a-z0-9]$'`,
    ),
    check('storefronts_lead_check', sql`${t.pickupLeadMinutes} between 5 and 180`),
    check('storefronts_capacity_check', sql`${t.slotCapacity} between 1 and 100`),
  ],
);

/** Who turned pickup or table orders on or off, and when. Insert-only. */
export const storefrontChanges = pgTable(
  'storefront_changes',
  {
    id: id(),
    orgId: orgId(),
    storefrontId: uuid('storefront_id').notNull(),
    kind: text('kind').notNull(),
    turnedOn: boolean('turned_on').notNull(),
    byMembershipId: uuid('by_membership_id').notNull(),
    byName: text('by_name').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('storefront_changes_storefront_idx').on(t.storefrontId, t.createdAt),
    foreignKey({
      name: 'storefront_changes_storefront_fk',
      columns: [t.storefrontId, t.orgId],
      foreignColumns: [storefronts.id, storefronts.orgId],
    }),
    foreignKey({
      name: 'storefront_changes_by_fk',
      columns: [t.byMembershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    check('storefront_changes_kind_check', sql`${t.kind} in ('pickup_orders', 'table_orders')`),
  ],
);

/**
 * The secret in a table's QR address (`/<slug>/t/<code>`): one in use per table. Renewing replaces it once (who and when are
 * kept) and the old address stops at once. Never deleted.
 */
export const tableCodes = pgTable(
  'table_codes',
  {
    id: id(),
    orgId: orgId(),
    locationId: uuid('location_id').notNull(),
    tableId: uuid('table_id').notNull(),
    /** 128 random bits, base64url. Kept readable: HQ prints it. */
    code: text('code').notNull(),
    madeByName: text('made_by_name').notNull(),
    createdAt: createdAt(),
    replacedAt: timestamp('replaced_at', { withTimezone: true }),
    replacedByName: text('replaced_by_name'),
  },
  (t) => [
    uniqueIndex('table_codes_code_unique').on(t.code),
    uniqueIndex('table_codes_current_unique')
      .on(t.tableId)
      .where(sql`${t.replacedAt} is null`),
    index('table_codes_location_idx').on(t.locationId),
    locationFk('table_codes_location_fk', t),
    foreignKey({
      name: 'table_codes_table_fk',
      columns: [t.tableId, t.orgId],
      foreignColumns: [diningTables.id, diningTables.orgId],
    }),
    check('table_codes_code_check', sql`${t.code} ~ '^[A-Za-z0-9_-]{22}$'`),
    check(
      'table_codes_replaced_check',
      sql`(${t.replacedAt} is null) = (${t.replacedByName} is null)`,
    ),
  ],
);

/** Weekly pickup hours (weekday + minutes after local midnight) and dated closed days. Replaced as a whole by HQ. */
export const storefrontHours = pgTable(
  'storefront_hours',
  {
    id: id(),
    orgId: orgId(),
    storefrontId: uuid('storefront_id').notNull(),
    weekday: integer('weekday'),
    opensMinute: integer('opens_minute'),
    closesMinute: integer('closes_minute'),
    closedOn: date('closed_on'),
  },
  (t) => [
    index('storefront_hours_storefront_idx').on(t.storefrontId),
    foreignKey({
      name: 'storefront_hours_storefront_fk',
      columns: [t.storefrontId, t.orgId],
      foreignColumns: [storefronts.id, storefronts.orgId],
    }).onDelete('cascade'),
    check(
      'storefront_hours_shape',
      sql`(${t.closedOn} is null and ${t.weekday} between 0 and 6 and ${t.opensMinute} between 0 and 1439
        and ${t.closesMinute} between 1 and 2880 and ${t.closesMinute} > ${t.opensMinute}
        and ${t.closesMinute} - ${t.opensMinute} <= 1440)
        or (${t.closedOn} is not null and ${t.weekday} is null and ${t.opensMinute} is null and ${t.closesMinute} is null)`,
    ),
  ],
);

/** A line of an online order as priced at checkout (the server's prices; internal fields never reach a guest). */
export interface OnlineOrderLineSnapshot {
  menuItemId: string;
  name: string;
  quantity: number;
  unitPriceMinor: number;
  taxRatePpm: number;
  revenueAccountId: string | null;
  stationId: string | null;
  note: string | null;
  modifiers: { optionId: string; groupName: string; name: string; priceDeltaMinor: number }[];
  netMinor: number;
  taxMinor: number;
  grossMinor: number;
}

/**
 * Online orders, pay at pickup (phase 7 slice 6, plan §0): checked out on the storefront, waiting for staff to accept
 * (a takeaway POS order is made, `order_id`) or reject them, or expiring. Lines and totals are the server's prices at
 * checkout and never change; the status only moves forward from `pending` (trigger).
 */
export const onlineOrders = pgTable(
  'online_orders',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    storefrontId: uuid('storefront_id').notNull(),
    status: text('status').notNull().default('pending'),
    /** The browser's key for one checkout: a retry or double click gives the same order. */
    idempotencyKey: uuid('idempotency_key').notNull(),
    /** SHA-256 of the checkout request, so the same key with another basket is refused. */
    requestHash: text('request_hash').notNull(),
    /** SHA-256 of the guest's status token (the token itself is never stored). */
    statusTokenHash: text('status_token_hash').notNull(),
    guestName: text('guest_name').notNull(),
    /** Normalised (+15551234567). */
    guestPhone: text('guest_phone').notNull(),
    /**
     * Optional (slice 9): the guest asked to be e-mailed when the order is accepted and when it is ready. Lower case.
     * Cleared with the other guest details after 90 days.
     */
    guestEmail: text('guest_email'),
    note: text('note'),
    pickupAt: timestamp('pickup_at', { withTimezone: true }).notNull(),
    lines: jsonb('lines').$type<OnlineOrderLineSnapshot[]>().notNull(),
    subtotalMinor: minor('subtotal_minor').notNull(),
    taxMinor: minor('tax_minor').notNull(),
    totalMinor: minor('total_minor').notNull(),
    currency: text('currency').notNull().default('USD'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    orderId: uuid('order_id'),
    /**
     * At a Relay location (slice 7) the Relay makes the POS order: the id it will have, claimed when staff accept there.
     * `order_id` is filled with it once the Relay's order reaches the cloud.
     */
    relayOrderId: uuid('relay_order_id'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decidedByMembershipId: uuid('decided_by_membership_id'),
    decidedByName: text('decided_by_name'),
    rejectReason: text('reject_reason'),
    /** Accepted but never collected or paid: staff closed it with a reason (the POS order is voided, the food wasted). */
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closedByName: text('closed_by_name'),
    closedApprovedByName: text('closed_approved_by_name'),
    closedReason: text('closed_reason'),
    /**
     * When the retention job replaced the guest's details (after 90 days): name 'Guest', phone '', no note, no line
     * notes, request hash dropped. Nothing else changes (trigger).
     */
    anonymisedAt: timestamp('anonymised_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    unique('online_orders_id_org_unique').on(t.id, t.orgId),
    uniqueIndex('online_orders_idempotency_unique').on(t.storefrontId, t.idempotencyKey),
    uniqueIndex('online_orders_token_unique').on(t.statusTokenHash),
    uniqueIndex('online_orders_order_unique').on(t.orderId),
    uniqueIndex('online_orders_relay_order_unique').on(t.relayOrderId),
    index('online_orders_location_idx').on(t.locationId, t.createdAt),
    index('online_orders_phone_idx').on(t.locationId, t.guestPhone),
    index('online_orders_pending_idx')
      .on(t.expiresAt)
      .where(sql`${t.status} = 'pending'`),
    locationFk('online_orders_location_fk', t),
    businessFk('online_orders_business_fk', t),
    foreignKey({
      name: 'online_orders_storefront_fk',
      columns: [t.storefrontId, t.orgId],
      foreignColumns: [storefronts.id, storefronts.orgId],
    }),
    foreignKey({
      name: 'online_orders_order_fk',
      columns: [t.orderId, t.orgId],
      foreignColumns: [orders.id, orders.orgId],
    }),
    foreignKey({
      name: 'online_orders_decided_by_fk',
      columns: [t.decidedByMembershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    check(
      'online_orders_status_check',
      sql`${t.status} in ('pending', 'accepted', 'rejected', 'expired', 'not_collected')`,
    ),
    check(
      'online_orders_shape',
      sql`(${t.status} in ('accepted', 'not_collected')) = (${t.orderId} is not null or ${t.relayOrderId} is not null)
        and (${t.orderId} is null or ${t.relayOrderId} is null or ${t.orderId} = ${t.relayOrderId})
        and (${t.status} = 'rejected') = (${t.rejectReason} is not null)
        and (${t.status} = 'pending') = (${t.decidedAt} is null)
        and (${t.status} = 'not_collected') = (${t.closedAt} is not null)
        and (${t.closedAt} is null) = (${t.closedReason} is null)`,
    ),
    check(
      'online_orders_totals_check',
      sql`${t.subtotalMinor} >= 0 and ${t.taxMinor} >= 0 and ${t.totalMinor} = ${t.subtotalMinor} + ${t.taxMinor}`,
    ),
    check(
      'online_orders_anonymised_check',
      sql`${t.anonymisedAt} is null or (${t.guestName} = 'Guest' and ${t.guestPhone} = '' and ${t.note} is null
        and ${t.guestEmail} is null and ${t.status} <> 'pending')`,
    ),
    check('online_orders_email_check', sql`length(${t.guestEmail}) <= 254`),
    index('online_orders_retention_idx')
      .on(t.createdAt)
      .where(sql`${t.anonymisedAt} is null`),
  ],
);

/**
 * The e-mails a guest asked for (slice 9): one row per online order and kind (`accepted`, `ready`), claimed before the
 * send so a guest never gets one twice; `status` moves once from `sending` to `sent` or `failed` (trigger). Holds no
 * address: that stays on the online order, which forgets it after 90 days.
 */
export const onlineOrderMails = pgTable(
  'online_order_mails',
  {
    id: id(),
    orgId: orgId(),
    onlineOrderId: uuid('online_order_id').notNull(),
    kind: text('kind').notNull(),
    status: text('status').notNull().default('sending'),
    /** Why a send failed (the provider's status only; never the address or the message). */
    error: text('error'),
    createdAt: createdAt(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('online_order_mails_unique').on(t.onlineOrderId, t.kind),
    foreignKey({
      name: 'online_order_mails_online_order_fk',
      columns: [t.onlineOrderId, t.orgId],
      foreignColumns: [onlineOrders.id, onlineOrders.orgId],
    }),
    check('online_order_mails_kind_check', sql`${t.kind} in ('accepted', 'ready')`),
    check(
      'online_order_mails_status_check',
      sql`${t.status} in ('sending', 'sent', 'failed') and (${t.status} = 'sending') = (${t.finishedAt} is null)`,
    ),
  ],
);

/** A line a guest asked for at the table, as priced then; `alcohol` as the menu said. */
export interface TableRequestLineSnapshot extends OnlineOrderLineSnapshot {
  alcohol: boolean;
}

/**
 * Orders from the table by QR (docs/phase-8-plan.md §10): a request, nothing more, until a waiter accepts it. Its items then go
 * on the table's bill (`order_id`; several requests may name one bill). Lines and totals never change, the status moves once
 * from pending (trigger), and a table has at most one waiting. There is nothing of the guest to keep.
 */
export const tableRequests = pgTable(
  'table_requests',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    storefrontId: uuid('storefront_id').notNull(),
    tableId: uuid('table_id').notNull(),
    /** As the table was called then. */
    tableName: text('table_name').notNull(),
    status: text('status').notNull().default('pending'),
    /** The browser's key for one request: a retry or double tap gives the same one. */
    idempotencyKey: uuid('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    /** SHA-256 of the phone's token to its request (the token is never stored). */
    statusTokenHash: text('status_token_hash').notNull(),
    lines: jsonb('lines').$type<TableRequestLineSnapshot[]>().notNull(),
    subtotalMinor: minor('subtotal_minor').notNull(),
    taxMinor: minor('tax_minor').notNull(),
    totalMinor: minor('total_minor').notNull(),
    currency: text('currency').notNull().default('USD'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    /** The bill the items went on. At a Relay location: filled when the Relay's change reaches the cloud. */
    orderId: uuid('order_id'),
    /** At a Relay location: the Relay's id for its answer, so asking twice is one answer. */
    relayClaimId: uuid('relay_claim_id'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decidedByMembershipId: uuid('decided_by_membership_id'),
    decidedByName: text('decided_by_name'),
    rejectReason: text('reject_reason'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('table_requests_idempotency_unique').on(t.storefrontId, t.idempotencyKey),
    uniqueIndex('table_requests_token_unique').on(t.statusTokenHash),
    uniqueIndex('table_requests_claim_unique').on(t.relayClaimId),
    uniqueIndex('table_requests_waiting_unique')
      .on(t.tableId)
      .where(sql`${t.status} = 'pending'`),
    index('table_requests_location_idx').on(t.locationId, t.createdAt),
    index('table_requests_table_idx').on(t.tableId, t.createdAt),
    index('table_requests_order_idx').on(t.orderId),
    locationFk('table_requests_location_fk', t),
    businessFk('table_requests_business_fk', t),
    foreignKey({
      name: 'table_requests_storefront_fk',
      columns: [t.storefrontId, t.orgId],
      foreignColumns: [storefronts.id, storefronts.orgId],
    }),
    foreignKey({
      name: 'table_requests_table_fk',
      columns: [t.tableId, t.orgId],
      foreignColumns: [diningTables.id, diningTables.orgId],
    }),
    foreignKey({
      name: 'table_requests_order_fk',
      columns: [t.orderId, t.orgId],
      foreignColumns: [orders.id, orders.orgId],
    }),
    foreignKey({
      name: 'table_requests_decided_by_fk',
      columns: [t.decidedByMembershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    check(
      'table_requests_status_check',
      sql`${t.status} in ('pending', 'accepted', 'rejected', 'expired')`,
    ),
    check(
      'table_requests_shape',
      sql`(${t.status} = 'accepted') = (${t.orderId} is not null or ${t.relayClaimId} is not null)
        and (${t.status} = 'rejected') = (${t.rejectReason} is not null)
        and (${t.status} = 'pending') = (${t.decidedAt} is null)
        and (${t.status} in ('accepted', 'rejected')) = (${t.decidedByName} is not null)`,
    ),
    check(
      'table_requests_totals_check',
      sql`${t.subtotalMinor} >= 0 and ${t.taxMinor} >= 0 and ${t.totalMinor} = ${t.subtotalMinor} + ${t.taxMinor}`,
    ),
  ],
);

/**
 * Somebody asked to give up what a guest owes (docs/phase-9-plan.md §6). It posts nothing: the yes writes the
 * `guest_credit_entries` row, with this row's id, so one request never posts twice. Answered once, never deleted.
 */
export const writeOffRequests = pgTable(
  'write_off_requests',
  {
    id: uuid('id').primaryKey(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    /** As it was asked: after a merge the debt is the kept customer's (`customers.merged_into_id`). */
    customerId: uuid('customer_id').notNull(),
    amountMinor: minor('amount_minor').notNull(),
    reason: text('reason').notNull(),
    /** What they owed when it was asked. */
    owedMinor: minor('owed_minor').notNull(),
    status: text('status', { enum: ['waiting', 'approved', 'rejected', 'withdrawn'] })
      .notNull()
      .default('waiting'),
    askedByUserId: uuid('asked_by_user_id')
      .notNull()
      .references(() => users.id),
    askedByMembershipId: uuid('asked_by_membership_id').notNull(),
    askedByName: text('asked_by_name').notNull(),
    askedAt: timestamp('asked_at', { withTimezone: true }).notNull().defaultNow(),
    decidedByUserId: uuid('decided_by_user_id').references(() => users.id),
    decidedByMembershipId: uuid('decided_by_membership_id'),
    decidedByName: text('decided_by_name'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decisionNote: text('decision_note'),
    /** The one person who may write off debts agreed to their own request. */
    ownApproval: boolean('own_approval').notNull().default(false),
  },
  (t) => [
    businessFk('write_off_requests_business_fk', t),
    customerFk('write_off_requests_customer_fk', t),
    foreignKey({
      name: 'write_off_requests_asked_by_fk',
      columns: [t.askedByMembershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    foreignKey({
      name: 'write_off_requests_decided_by_fk',
      columns: [t.decidedByMembershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    uniqueIndex('write_off_requests_waiting_unique')
      .on(t.customerId)
      .where(sql`${t.status} = 'waiting'`),
    index('write_off_requests_business_idx').on(t.businessId, t.status, t.decidedAt),
    check('write_off_requests_amount_check', sql`${t.amountMinor} > 0`),
    check(
      'write_off_requests_status_check',
      sql`${t.status} in ('waiting', 'approved', 'rejected', 'withdrawn')`,
    ),
    check(
      'write_off_requests_decided_check',
      sql`(${t.status} = 'waiting') = (${t.decidedAt} is null)
        and (${t.decidedAt} is null) = (${t.decidedByName} is null)
        and (${t.decidedAt} is null) = (${t.decidedByUserId} is null)
        and (${t.status} <> 'rejected' or ${t.decisionNote} is not null)`,
    ),
    // Nobody agrees to their own request, unless it is marked.
    check(
      'write_off_requests_own_check',
      sql`${t.ownApproval} = (${t.status} = 'approved' and ${t.decidedByUserId} is not distinct from ${t.askedByUserId})`,
    ),
  ],
);

/**
 * A debt moved from one customer to another, or between two staff (docs/phase-9-plan.md §9). Asked by one person, agreed to
 * by another, neither of them a party. The yes posts one entry with both lines on 1050 (or 1060): the total stays.
 */
export const creditTransfers = pgTable(
  'credit_transfers',
  {
    id: uuid('id').primaryKey(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    fromCustomerId: uuid('from_customer_id').notNull(),
    toCustomerId: uuid('to_customer_id').notNull(),
    amountMinor: minor('amount_minor').notNull(),
    reason: text('reason').notNull(),
    status: text('status', { enum: ['waiting', 'approved', 'rejected', 'withdrawn'] })
      .notNull()
      .default('waiting'),
    askedByUserId: uuid('asked_by_user_id')
      .notNull()
      .references(() => users.id),
    askedByMembershipId: uuid('asked_by_membership_id').notNull(),
    askedByName: text('asked_by_name').notNull(),
    askedAt: timestamp('asked_at', { withTimezone: true }).notNull().defaultNow(),
    decidedByUserId: uuid('decided_by_user_id').references(() => users.id),
    decidedByMembershipId: uuid('decided_by_membership_id'),
    decidedByName: text('decided_by_name'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decisionNote: text('decision_note'),
    /** Approved: its day in the books, and the due day of the oldest bill it was moved from. */
    entryDate: date('entry_date', { mode: 'string' }),
    dueOn: date('due_on', { mode: 'string' }),
    undoneAt: timestamp('undone_at', { withTimezone: true }),
    undoneByMembershipId: uuid('undone_by_membership_id'),
    undoneByName: text('undone_by_name'),
    undoneReason: text('undone_reason'),
  },
  (t) => [
    businessFk('credit_transfers_business_fk', t),
    foreignKey({
      name: 'credit_transfers_from_fk',
      columns: [t.fromCustomerId, t.orgId],
      foreignColumns: [customers.id, customers.orgId],
    }),
    foreignKey({
      name: 'credit_transfers_to_fk',
      columns: [t.toCustomerId, t.orgId],
      foreignColumns: [customers.id, customers.orgId],
    }),
    ...(
      [
        ['credit_transfers_asked_by_fk', t.askedByMembershipId],
        ['credit_transfers_decided_by_fk', t.decidedByMembershipId],
        ['credit_transfers_undone_by_fk', t.undoneByMembershipId],
      ] as const
    ).map(([name, column]) =>
      foreignKey({
        name,
        columns: [column, t.orgId],
        foreignColumns: [memberships.id, memberships.orgId],
      }),
    ),
    index('credit_transfers_business_idx').on(t.businessId, t.status, t.entryDate),
    index('credit_transfers_from_idx').on(t.fromCustomerId),
    index('credit_transfers_to_idx').on(t.toCustomerId),
    check('credit_transfers_amount_check', sql`${t.amountMinor} > 0`),
    check('credit_transfers_parties_check', sql`${t.fromCustomerId} <> ${t.toCustomerId}`),
    check(
      'credit_transfers_status_check',
      sql`${t.status} in ('waiting', 'approved', 'rejected', 'withdrawn')`,
    ),
    check(
      'credit_transfers_decided_check',
      sql`(${t.status} = 'waiting') = (${t.decidedAt} is null)
        and (${t.decidedAt} is null) = (${t.decidedByName} is null)
        and (${t.decidedAt} is null) = (${t.decidedByUserId} is null)
        and (${t.status} <> 'rejected' or ${t.decisionNote} is not null)
        and (${t.status} = 'approved') = (${t.entryDate} is not null)
        and (${t.status} = 'approved') = (${t.dueOn} is not null)`,
    ),
    // Nobody agrees to their own, and there is no exception.
    check(
      'credit_transfers_own_check',
      sql`${t.status} <> 'approved' or ${t.decidedByUserId} <> ${t.askedByUserId}`,
    ),
    check(
      'credit_transfers_undone_check',
      sql`(${t.undoneAt} is null) = (${t.undoneByName} is null) and (${t.undoneAt} is null) = (${t.undoneReason} is null)
        and (${t.undoneAt} is null or ${t.status} = 'approved')`,
    ),
  ],
);

/** Every change of staff credit but money: on or off, its numbers, accounts opened, limits and holds. Insert-only. */
export const staffCreditChanges = pgTable(
  'staff_credit_changes',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    /** Whose account; null: the settings of the business. */
    customerId: uuid('customer_id'),
    kind: text('kind', { enum: ['settings', 'opened', 'limit', 'hold', 'release'] }).notNull(),
    before: jsonb('before'),
    after: jsonb('after').notNull(),
    byMembershipId: uuid('by_membership_id').notNull(),
    byName: text('by_name').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    businessFk('staff_credit_changes_business_fk', t),
    customerFk('staff_credit_changes_customer_fk', { customerId: t.customerId, orgId: t.orgId }),
    foreignKey({
      name: 'staff_credit_changes_by_fk',
      columns: [t.byMembershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    index('staff_credit_changes_business_idx').on(t.businessId, t.createdAt),
    check(
      'staff_credit_changes_kind_check',
      sql`${t.kind} in ('settings', 'opened', 'limit', 'hold', 'release') and (${t.kind} = 'settings') = (${t.customerId} is null)`,
    ),
  ],
);

/** A kitchen ticket printed again on a Relay (docs/phase-9-plan.md §6). Insert-only; nothing else changes by it. */
export const kitchenReprints = pgTable(
  'kitchen_reprints',
  {
    id: uuid('id').primaryKey(),
    orgId: orgId(),
    locationId: uuid('location_id').notNull(),
    /** No foreign keys: the order may be in quarantine. */
    orderId: uuid('order_id').notNull(),
    ticketId: uuid('ticket_id').notNull(),
    orderNumber: integer('order_number').notNull(),
    tableName: text('table_name'),
    stationName: text('station_name'),
    items: jsonb('items').$type<{ name: string; quantity: number }[]>().notNull(),
    /** It had not come out of a printer before: "PRINTED LATE", not "REPRINT". */
    hadNotPrinted: boolean('had_not_printed').notNull(),
    source: text('source', { enum: ['till', 'console'] }).notNull(),
    reason: text('reason').notNull(),
    byMembershipId: uuid('by_membership_id'),
    byName: text('by_name').notNull(),
    tabletName: text('tablet_name'),
    printedAt: timestamp('printed_at', { withTimezone: true }).notNull(),
    tradingDay: date('trading_day', { mode: 'string' }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'kitchen_reprints_location_fk',
      columns: [t.locationId, t.orgId],
      foreignColumns: [locations.id, locations.orgId],
    }),
    foreignKey({
      name: 'kitchen_reprints_by_fk',
      columns: [t.byMembershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    index('kitchen_reprints_day_idx').on(t.locationId, t.tradingDay),
    check('kitchen_reprints_source_check', sql`${t.source} in ('till', 'console')`),
  ],
);

/**
 * A table moved, bills joined, items moved, a bill handed over or opened with a manager's PIN (docs/phase-10-plan.md part 2).
 * Insert-only; the id is the tablet's, so the same action sent twice is done once.
 */
export const orderMoves = pgTable(
  'order_moves',
  {
    id: uuid('id').primaryKey(),
    orgId: orgId(),
    locationId: uuid('location_id').notNull(),
    kind: text('kind', { enum: ORDER_MOVE_KINDS }).notNull(),
    orderId: uuid('order_id').notNull(),
    orderNumber: integer('order_number').notNull(),
    toOrderId: uuid('to_order_id'),
    toOrderNumber: integer('to_order_number'),
    fromTableId: uuid('from_table_id'),
    fromTableName: text('from_table_name'),
    toTableId: uuid('to_table_id'),
    toTableName: text('to_table_name'),
    fromMembershipId: uuid('from_membership_id'),
    fromName: text('from_name'),
    toMembershipId: uuid('to_membership_id'),
    toName: text('to_name'),
    items: jsonb('items')
      .$type<{ name: string; quantity: number }[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    approvedByName: text('approved_by_name'),
    /** What was asked for: the same id with something else in it is refused. */
    content: text('content').notNull(),
    byMembershipId: uuid('by_membership_id'),
    byName: text('by_name').notNull(),
    deviceId: uuid('device_id'),
    happenedAt: timestamp('happened_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'order_moves_location_fk',
      columns: [t.locationId, t.orgId],
      foreignColumns: [locations.id, locations.orgId],
    }),
    foreignKey({
      name: 'order_moves_order_fk',
      columns: [t.orderId, t.orgId],
      foreignColumns: [orders.id, orders.orgId],
    }),
    foreignKey({
      name: 'order_moves_to_order_fk',
      columns: [t.toOrderId, t.orgId],
      foreignColumns: [orders.id, orders.orgId],
    }),
    foreignKey({
      name: 'order_moves_by_fk',
      columns: [t.byMembershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    index('order_moves_order_idx').on(t.orderId),
    index('order_moves_to_order_idx').on(t.toOrderId),
    index('order_moves_location_idx').on(t.locationId, t.happenedAt),
    check(
      'order_moves_kind_check',
      sql`${t.kind} in ('table', 'merge', 'items', 'hand_over', 'unlock')`,
    ),
  ],
);

// ─── the second currency on printed bills (docs/phase-9-plan.md §8) ─────────

/** Every rate, and each time it was turned on or off. Insert-only: the row with the highest `seq` counts. */
export const currencyRates = pgTable(
  'currency_rates',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    seq: integer('seq').notNull(),
    enabled: boolean('enabled').notNull(),
    currency: text('currency').notNull(),
    /** For one dollar, in thousandths; null until one was typed. */
    rateMilli: bigint('rate_milli', { mode: 'number' }),
    /** The amount is rounded to a multiple of it, in whole units. */
    step: integer('step').notNull(),
    /** When the rate was last typed: other changes do not make it younger. */
    rateSetAt: timestamp('rate_set_at', { withTimezone: true }),
    rateSetBy: text('rate_set_by'),
    byMembershipId: uuid('by_membership_id').notNull(),
    byName: text('by_name').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    businessFk('currency_rates_business_fk', t),
    foreignKey({
      name: 'currency_rates_by_fk',
      columns: [t.byMembershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    uniqueIndex('currency_rates_seq_unique').on(t.businessId, t.seq),
    check('currency_rates_currency_check', sql`${t.currency} = 'SOS'`),
    check(
      'currency_rates_rate_check',
      sql`${t.rateMilli} is not null and ${t.rateMilli} between 1 and 1000000000 and ${t.rateSetAt} is not null and ${t.rateSetBy} is not null
        or ${t.rateMilli} is null and ${t.rateSetAt} is null and not ${t.enabled}`,
    ),
    check('currency_rates_step_check', sql`${t.step} in (1, 10, 50, 100, 500, 1000, 5000)`),
    check('currency_rates_seq_check', sql`${t.seq} >= 1`),
  ],
);

/** The rate each bill was first printed with. Insert-only, one per bill. */
export const receiptRates = pgTable(
  'receipt_rates',
  {
    id: uuid('id').primaryKey(),
    orgId: orgId(),
    locationId: uuid('location_id').notNull(),
    /** No foreign key: a Relay's print may arrive before its order does. */
    orderId: uuid('order_id').notNull(),
    currency: text('currency').notNull(),
    rateMilli: bigint('rate_milli', { mode: 'number' }).notNull(),
    step: integer('step').notNull(),
    source: text('source', { enum: ['browser', 'relay'] }).notNull(),
    printedAt: timestamp('printed_at', { withTimezone: true }).notNull(),
    byMembershipId: uuid('by_membership_id'),
    byName: text('by_name').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'receipt_rates_location_fk',
      columns: [t.locationId, t.orgId],
      foreignColumns: [locations.id, locations.orgId],
    }),
    foreignKey({
      name: 'receipt_rates_by_fk',
      columns: [t.byMembershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
    uniqueIndex('receipt_rates_order_unique').on(t.orgId, t.orderId),
    check(
      'receipt_rates_check',
      sql`${t.currency} = 'SOS' and ${t.rateMilli} between 1 and 1000000000
        and ${t.step} in (1, 10, 50, 100, 500, 1000, 5000) and ${t.source} in ('browser', 'relay')`,
    ),
  ],
);

// ─── invoices (docs/phase-9-plan.md §7) ──────────────────────────────────────

/** How a business's invoices look and are numbered. The last numbers are taken here, last thing in the issuing transaction. */
export const invoiceSettings = pgTable(
  'invoice_settings',
  {
    businessId: uuid('business_id').primaryKey(),
    orgId: orgId(),
    howToPay: text('how_to_pay'),
    /** For new invoices; null = as many days as the customer's account has. */
    dueDays: integer('due_days'),
    /** Proposed on each line. */
    accountId: uuid('account_id'),
    /** Fixed once an invoice was issued. */
    firstNumber: integer('first_number').notNull().default(1),
    lastInvoiceNo: integer('last_invoice_no'),
    lastCreditNo: integer('last_credit_no'),
    lastQuotationNo: integer('last_quotation_no'),
    updatedAt: updatedAt(),
  },
  (t) => [
    businessFk('invoice_settings_business_fk', t),
    foreignKey({
      name: 'invoice_settings_account_fk',
      columns: [t.accountId, t.orgId],
      foreignColumns: [accounts.id, accounts.orgId],
    }),
    check(
      'invoice_settings_numbers_check',
      sql`${t.firstNumber} >= 1 and coalesce(${t.lastInvoiceNo}, ${t.firstNumber}) >= ${t.firstNumber}
        and coalesce(${t.lastCreditNo}, 1) >= 1`,
    ),
    check('invoice_settings_due_check', sql`coalesce(${t.dueDays}, 0) between 0 and 365`),
  ],
);

/** Who changed how to pay (a common fraud), the terms or the first number. Insert-only. */
export const invoiceSettingsChanges = pgTable(
  'invoice_settings_changes',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    what: text('what').notNull(),
    before: text('before'),
    after: text('after'),
    byUserId: uuid('by_user_id')
      .notNull()
      .references(() => users.id),
    byName: text('by_name').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    businessFk('invoice_settings_changes_business_fk', t),
    index('invoice_settings_changes_business_idx').on(t.businessId, t.createdAt),
  ],
);

/**
 * An invoice. `sale`: typed lines for work outside the till, and issuing posts the sale (the entry's source is this row).
 * `bills`: bills already on the customer's account, on paper; it posts nothing. A draft can change or be thrown away; once
 * issued a row never changes, but that one for bills can be withdrawn.
 */
export const invoices = pgTable(
  'invoices',
  {
    id: uuid('id').primaryKey(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    /** As it was made: after a merge it is the kept customer's (`customers.merged_into_id`). */
    customerId: uuid('customer_id').notNull(),
    kind: text('kind', { enum: ['sale', 'bills'] }).notNull(),
    status: text('status', { enum: ['draft', 'issued', 'discarded', 'withdrawn'] })
      .notNull()
      .default('draft'),
    version: integer('version').notNull().default(1),
    number: integer('number'),
    entryDate: date('entry_date', { mode: 'string' }),
    dueOn: date('due_on', { mode: 'string' }),
    dueDays: integer('due_days'),
    theirOrderNo: text('their_order_no'),
    note: text('note'),
    noTax: boolean('no_tax').notNull().default(false),
    /** Copied from the customer when it was issued. */
    exemptReason: text('exempt_reason'),
    exemptCertificate: text('exempt_certificate'),
    netMinor: minor('net_minor').notNull(),
    taxMinor: minor('tax_minor').notNull(),
    totalMinor: minor('total_minor').notNull(),
    /** Lines, or bills. */
    lineCount: integer('line_count').notNull(),
    /** Names, addresses and terms as they were when it was issued. */
    printed: jsonb('printed').$type<InvoicePrinted>(),
    /** The quotation whose yes made it; one invoice each. */
    quotationId: uuid('quotation_id'),
    /** Of the form that made it: the same one sent twice is one draft. */
    formHash: text('form_hash').notNull(),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id),
    createdByName: text('created_by_name').notNull(),
    createdAt: createdAt(),
    updatedByName: text('updated_by_name').notNull(),
    updatedAt: updatedAt(),
    issuedByUserId: uuid('issued_by_user_id').references(() => users.id),
    issuedByName: text('issued_by_name'),
    issuedAt: timestamp('issued_at', { withTimezone: true }),
    /** Thrown away as a draft, or withdrawn. */
    closedByName: text('closed_by_name'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closedReason: text('closed_reason'),
  },
  (t) => [
    unique('invoices_id_org_unique').on(t.id, t.orgId),
    unique('invoices_number_unique').on(t.businessId, t.number),
    businessFk('invoices_business_fk', t),
    locationFk('invoices_location_fk', t),
    customerFk('invoices_customer_fk', t),
    unique('invoices_quotation_unique').on(t.quotationId),
    foreignKey({
      name: 'invoices_quotation_fk',
      columns: [t.quotationId, t.orgId],
      foreignColumns: [quotations.id, quotations.orgId] as [AnyPgColumn, AnyPgColumn],
    }),
    index('invoices_customer_idx').on(t.customerId),
    index('invoices_day_idx').on(t.businessId, t.entryDate),
    check('invoices_kind_check', sql`${t.kind} in ('sale', 'bills')`),
    check(
      'invoices_status_check',
      sql`${t.status} in ('draft', 'issued', 'discarded') or (${t.status} = 'withdrawn' and ${t.kind} = 'bills')`,
    ),
    check(
      'invoices_issued_check',
      sql`(${t.status} in ('issued', 'withdrawn')) = (${t.number} is not null)
        and (${t.number} is null) = (${t.entryDate} is null) and (${t.number} is null) = (${t.dueOn} is null)
        and (${t.number} is null) = (${t.printed} is null) and (${t.number} is null) = (${t.issuedAt} is null)
        and (${t.number} is null) = (${t.issuedByName} is null) and ${t.dueOn} >= ${t.entryDate}`,
    ),
    check(
      'invoices_closed_check',
      sql`(${t.status} in ('discarded', 'withdrawn')) = (${t.closedAt} is not null)
        and (${t.closedAt} is null) = (${t.closedByName} is null)
        and (${t.status} <> 'withdrawn' or ${t.closedReason} is not null)`,
    ),
    check(
      'invoices_exempt_check',
      sql`(${t.exemptReason} is null) = (${t.exemptCertificate} is null) and (${t.exemptReason} is null or ${t.noTax})
        and (${t.number} is null or ${t.noTax} = (${t.exemptReason} is not null))
        and (not ${t.noTax} or (${t.kind} = 'sale' and ${t.taxMinor} = 0))`,
    ),
    check(
      'invoices_totals_check',
      sql`${t.netMinor} >= 0 and ${t.taxMinor} >= 0 and ${t.totalMinor} > 0 and ${t.totalMinor} = ${t.netMinor} + ${t.taxMinor}`,
    ),
    check(
      'invoices_terms_check',
      sql`coalesce(${t.dueDays}, 0) between 0 and 365 and ${t.lineCount} between 1 and 200`,
    ),
  ],
);

const invoiceFk = (name: string, t: { invoiceId: AnyPgColumn; orgId: AnyPgColumn }) =>
  foreignKey({
    name,
    columns: [t.invoiceId, t.orgId],
    foreignColumns: [invoices.id, invoices.orgId],
  });

/** What was typed on a line of an invoice or a quotation, and what it comes to. */
const typedLine = () => ({
  description: text('description').notNull(),
  /** The revenue account it sells to. */
  accountId: uuid('account_id').notNull(),
  qtyMilli: bigint('qty_milli', { mode: 'number' }).notNull(),
  unitPriceMinor: minor('unit_price_minor').notNull(),
  /** The discount as typed in %; null when typed as an amount, or none. */
  discountPpm: integer('discount_ppm'),
  discountMinor: minor('discount_minor').notNull(),
  /** As it was chosen: another rate or name later changes nothing here. An exempt customer pays none all the same. */
  taxCategoryId: uuid('tax_category_id'),
  taxName: text('tax_name'),
  taxRatePpm: integer('tax_rate_ppm').notNull(),
  netMinor: minor('net_minor').notNull(),
  taxMinor: minor('tax_minor').notNull(),
  totalMinor: minor('total_minor').notNull(),
});

/** What a typed invoice is made of; written again as a whole while it is a draft, fixed after. They add up to it (trigger). */
export const invoiceLines = pgTable(
  'invoice_lines',
  {
    id: id(),
    orgId: orgId(),
    invoiceId: uuid('invoice_id').notNull(),
    lineNo: integer('line_no').notNull(),
    ...typedLine(),
  },
  (t) => [
    unique('invoice_lines_no_unique').on(t.invoiceId, t.lineNo),
    unique('invoice_lines_id_org_unique').on(t.id, t.orgId),
    invoiceFk('invoice_lines_invoice_fk', t),
    foreignKey({
      name: 'invoice_lines_account_fk',
      columns: [t.accountId, t.orgId],
      foreignColumns: [accounts.id, accounts.orgId],
    }),
    foreignKey({
      name: 'invoice_lines_tax_fk',
      columns: [t.taxCategoryId, t.orgId],
      foreignColumns: [taxCategories.id, taxCategories.orgId],
    }),
    check('invoice_lines_no_check', sql`${t.lineNo} between 1 and 100`),
    check('invoice_lines_qty_check', sql`${t.qtyMilli} > 0`),
    check(
      'invoice_lines_amounts_check',
      sql`${t.unitPriceMinor} >= 0 and ${t.discountMinor} >= 0 and ${t.netMinor} >= 0 and ${t.taxMinor} >= 0
        and ${t.totalMinor} = ${t.netMinor} + ${t.taxMinor}`,
    ),
    check(
      'invoice_lines_rates_check',
      sql`${t.taxRatePpm} between 0 and 1000000 and coalesce(${t.discountPpm}, 0) between 0 and 1000000`,
    ),
    index('invoice_lines_account_idx').on(t.accountId),
  ],
);

/** The bills on an invoice for bills, with what of each was on the account when it was issued. */
export const invoiceBills = pgTable(
  'invoice_bills',
  {
    invoiceId: uuid('invoice_id').notNull(),
    orderId: uuid('order_id').notNull(),
    orgId: orgId(),
    customerId: uuid('customer_id').notNull(),
    orderNumber: integer('order_number').notNull(),
    day: date('day', { mode: 'string' }).notNull(),
    locationName: text('location_name').notNull(),
    dueOn: date('due_on', { mode: 'string' }).notNull(),
    netMinor: minor('net_minor').notNull(),
    taxMinor: minor('tax_minor').notNull(),
    totalMinor: minor('total_minor').notNull(),
    taxes: jsonb('taxes').$type<TaxPart[]>().notNull(),
    /** On an issued invoice that was not withdrawn: a bill is on one of those at a time. */
    live: boolean('live').notNull().default(false),
  },
  (t) => [
    primaryKey({ name: 'invoice_bills_pk', columns: [t.invoiceId, t.orderId] }),
    invoiceFk('invoice_bills_invoice_fk', t),
    foreignKey({
      name: 'invoice_bills_order_fk',
      columns: [t.orderId, t.orgId],
      foreignColumns: [orders.id, orders.orgId],
    }),
    customerFk('invoice_bills_customer_fk', t),
    uniqueIndex('invoice_bills_live_unique')
      .on(t.orderId, t.customerId)
      .where(sql`${t.live}`),
    check(
      'invoice_bills_amounts_check',
      sql`${t.netMinor} >= 0 and ${t.taxMinor} >= 0 and ${t.totalMinor} > 0 and ${t.totalMinor} = ${t.netMinor} + ${t.taxMinor}`,
    ),
  ],
);

/** Takes back all or part of a typed invoice, never more than it (trigger). Insert-only; its entry's source is this row. */
export const creditNotes = pgTable(
  'credit_notes',
  {
    id: uuid('id').primaryKey(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    invoiceId: uuid('invoice_id').notNull(),
    number: integer('number').notNull(),
    entryDate: date('entry_date', { mode: 'string' }).notNull(),
    reason: text('reason').notNull(),
    netMinor: minor('net_minor').notNull(),
    taxMinor: minor('tax_minor').notNull(),
    totalMinor: minor('total_minor').notNull(),
    lineCount: integer('line_count').notNull(),
    byUserId: uuid('by_user_id')
      .notNull()
      .references(() => users.id),
    byName: text('by_name').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('credit_notes_id_org_unique').on(t.id, t.orgId),
    unique('credit_notes_number_unique').on(t.businessId, t.number),
    businessFk('credit_notes_business_fk', t),
    invoiceFk('credit_notes_invoice_fk', t),
    index('credit_notes_invoice_idx').on(t.invoiceId),
    check(
      'credit_notes_amounts_check',
      sql`${t.netMinor} >= 0 and ${t.taxMinor} >= 0 and ${t.totalMinor} > 0 and ${t.totalMinor} = ${t.netMinor} + ${t.taxMinor}`,
    ),
  ],
);

export const creditNoteLines = pgTable(
  'credit_note_lines',
  {
    creditNoteId: uuid('credit_note_id').notNull(),
    invoiceLineId: uuid('invoice_line_id').notNull(),
    orgId: orgId(),
    qtyMilli: bigint('qty_milli', { mode: 'number' }).notNull(),
    netMinor: minor('net_minor').notNull(),
    taxMinor: minor('tax_minor').notNull(),
  },
  (t) => [
    primaryKey({ name: 'credit_note_lines_pk', columns: [t.creditNoteId, t.invoiceLineId] }),
    foreignKey({
      name: 'credit_note_lines_note_fk',
      columns: [t.creditNoteId, t.orgId],
      foreignColumns: [creditNotes.id, creditNotes.orgId],
    }),
    foreignKey({
      name: 'credit_note_lines_line_fk',
      columns: [t.invoiceLineId, t.orgId],
      foreignColumns: [invoiceLines.id, invoiceLines.orgId],
    }),
    index('credit_note_lines_line_idx').on(t.invoiceLineId),
    check(
      'credit_note_lines_amounts_check',
      sql`${t.qtyMilli} > 0 and ${t.netMinor} >= 0 and ${t.taxMinor} >= 0`,
    ),
  ],
);

/** An invoice or credit note sent by e-mail: to whom, by whom. The address goes when the customer's details are deleted. */
export const invoiceMails = pgTable(
  'invoice_mails',
  {
    id: uuid('id').primaryKey(),
    orgId: orgId(),
    invoiceId: uuid('invoice_id').notNull(),
    creditNoteId: uuid('credit_note_id'),
    toAddress: text('to_address'),
    status: text('status', { enum: ['sending', 'sent', 'failed'] })
      .notNull()
      .default('sending'),
    byUserId: uuid('by_user_id')
      .notNull()
      .references(() => users.id),
    byName: text('by_name').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    invoiceFk('invoice_mails_invoice_fk', t),
    foreignKey({
      name: 'invoice_mails_credit_note_fk',
      columns: [t.creditNoteId, t.orgId],
      foreignColumns: [creditNotes.id, creditNotes.orgId],
    }),
    index('invoice_mails_invoice_idx').on(t.invoiceId),
    check('invoice_mails_status_check', sql`${t.status} in ('sending', 'sent', 'failed')`),
  ],
);

// ─── quotations (docs/phase-9-plan.md §7.12) ─────────────────────────────────

/**
 * What a customer was offered. It books nothing. How it stands comes from the last version sent and its answer. The number
 * is given when the first version is sent; from then on whom it is for and the venue are fixed.
 */
export const quotations = pgTable(
  'quotations',
  {
    id: uuid('id').primaryKey(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    customerId: uuid('customer_id').notNull(),
    status: text('status', { enum: ['draft', 'sent', 'withdrawn', 'discarded'] })
      .notNull()
      .default('draft'),
    /** Goes up with every change, so nobody sends what somebody else just changed. */
    revision: integer('revision').notNull().default(1),
    number: integer('number'),
    formHash: text('form_hash').notNull(),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id),
    createdByName: text('created_by_name').notNull(),
    createdAt: createdAt(),
    updatedByName: text('updated_by_name').notNull(),
    updatedAt: updatedAt(),
    closedByName: text('closed_by_name'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closedReason: text('closed_reason'),
  },
  (t) => [
    unique('quotations_id_org_unique').on(t.id, t.orgId),
    unique('quotations_number_unique').on(t.businessId, t.number),
    businessFk('quotations_business_fk', t),
    locationFk('quotations_location_fk', t),
    customerFk('quotations_customer_fk', t),
    index('quotations_customer_idx').on(t.customerId),
    check(
      'quotations_status_check',
      sql`${t.status} in ('draft', 'sent', 'withdrawn', 'discarded')`,
    ),
    check(
      'quotations_number_check',
      sql`(${t.status} in ('sent', 'withdrawn')) = (${t.number} is not null)`,
    ),
    check(
      'quotations_closed_check',
      sql`(${t.status} in ('withdrawn', 'discarded')) = (${t.closedAt} is not null)
        and (${t.closedAt} is null) = (${t.closedByName} is null)
        and (${t.status} <> 'withdrawn' or ${t.closedReason} is not null)`,
    ),
  ],
);

const quotationFk = (name: string, t: { quotationId: AnyPgColumn; orgId: AnyPgColumn }) =>
  foreignKey({
    name,
    columns: [t.quotationId, t.orgId],
    foreignColumns: [quotations.id, quotations.orgId],
  });

/** One version of a quotation. It changes only until it is sent (trigger); then its secret link shows it. */
export const quotationVersions = pgTable(
  'quotation_versions',
  {
    id: id(),
    orgId: orgId(),
    quotationId: uuid('quotation_id').notNull(),
    versionNo: integer('version_no').notNull(),
    title: text('title').notNull(),
    note: text('note'),
    noTax: boolean('no_tax').notNull().default(false),
    exemptReason: text('exempt_reason'),
    exemptCertificate: text('exempt_certificate'),
    netMinor: minor('net_minor').notNull(),
    taxMinor: minor('tax_minor').notNull(),
    totalMinor: minor('total_minor').notNull(),
    lineCount: integer('line_count').notNull(),
    /** The last day to say yes on the link. */
    lastDay: date('last_day', { mode: 'string' }),
    /** Of the secret in its link; the secret itself is stored nowhere. */
    tokenHash: text('token_hash'),
    /** Names and addresses as they were; null again once the customer is deleted. */
    printed: jsonb('printed').$type<QuotationPrinted>(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    sentByUserId: uuid('sent_by_user_id').references(() => users.id),
    sentByName: text('sent_by_name'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('quotation_versions_id_org_unique').on(t.id, t.orgId),
    unique('quotation_versions_no_unique').on(t.quotationId, t.versionNo),
    unique('quotation_versions_token_unique').on(t.tokenHash),
    // A change waits to be sent, one at a time.
    uniqueIndex('quotation_versions_unsent_unique')
      .on(t.quotationId)
      .where(sql`${t.sentAt} is null`),
    quotationFk('quotation_versions_quotation_fk', t),
    check(
      'quotation_versions_sent_check',
      sql`(${t.sentAt} is null) = (${t.tokenHash} is null) and (${t.sentAt} is null) = (${t.lastDay} is null)
        and (${t.sentAt} is null) = (${t.sentByName} is null) and (${t.sentAt} is null) = (${t.sentByUserId} is null)
        and (${t.sentAt} is not null or ${t.printed} is null)`,
    ),
    check(
      'quotation_versions_totals_check',
      sql`${t.netMinor} >= 0 and ${t.taxMinor} >= 0 and ${t.totalMinor} > 0 and ${t.totalMinor} = ${t.netMinor} + ${t.taxMinor}
        and (not ${t.noTax} or ${t.taxMinor} = 0) and ${t.lineCount} between 1 and 100 and ${t.versionNo} >= 1`,
    ),
    check(
      'quotation_versions_exempt_check',
      sql`(${t.exemptReason} is null) = (${t.exemptCertificate} is null) and (${t.exemptReason} is null or ${t.noTax})`,
    ),
  ],
);

const quotationVersionFk = (name: string, t: { versionId: AnyPgColumn; orgId: AnyPgColumn }) =>
  foreignKey({
    name,
    columns: [t.versionId, t.orgId],
    foreignColumns: [quotationVersions.id, quotationVersions.orgId],
  });

export const quotationLines = pgTable(
  'quotation_lines',
  {
    id: id(),
    orgId: orgId(),
    versionId: uuid('version_id').notNull(),
    lineNo: integer('line_no').notNull(),
    ...typedLine(),
  },
  (t) => [
    unique('quotation_lines_no_unique').on(t.versionId, t.lineNo),
    quotationVersionFk('quotation_lines_version_fk', t),
    foreignKey({
      name: 'quotation_lines_account_fk',
      columns: [t.accountId, t.orgId],
      foreignColumns: [accounts.id, accounts.orgId],
    }),
    foreignKey({
      name: 'quotation_lines_tax_fk',
      columns: [t.taxCategoryId, t.orgId],
      foreignColumns: [taxCategories.id, taxCategories.orgId],
    }),
    check('quotation_lines_qty_check', sql`${t.qtyMilli} > 0`),
    check(
      'quotation_lines_amounts_check',
      sql`${t.unitPriceMinor} >= 0 and ${t.discountMinor} >= 0 and ${t.netMinor} >= 0 and ${t.taxMinor} >= 0
        and ${t.totalMinor} = ${t.netMinor} + ${t.taxMinor}`,
    ),
  ],
);

/** The customer's answer to one version, for good. At most one yes per quotation. */
export const quotationAnswers = pgTable(
  'quotation_answers',
  {
    id: id(),
    orgId: orgId(),
    quotationId: uuid('quotation_id').notNull(),
    versionId: uuid('version_id').notNull(),
    answer: text('answer', { enum: ['yes', 'no'] }).notNull(),
    /** As typed; null once the customer is deleted. */
    name: text('name'),
    reason: text('reason'),
    /** Who wrote down an answer given by phone; null = on the link. */
    recordedByUserId: uuid('recorded_by_user_id').references(() => users.id),
    recordedByName: text('recorded_by_name'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('quotation_answers_version_unique').on(t.versionId),
    uniqueIndex('quotation_answers_yes_unique')
      .on(t.quotationId)
      .where(sql`${t.answer} = 'yes'`),
    quotationFk('quotation_answers_quotation_fk', t),
    quotationVersionFk('quotation_answers_version_fk', t),
    check(
      'quotation_answers_check',
      sql`${t.answer} in ('yes', 'no') and (${t.recordedByUserId} is null) = (${t.recordedByName} is null)`,
    ),
  ],
);

// ─── Fixed assets (docs/phase-9-plan.md §10) ─────────────────────────────────

const assetFk = (name: string, t: { assetId: AnyPgColumn; orgId: AnyPgColumn }) =>
  foreignKey({
    name,
    columns: [t.assetId, t.orgId],
    foreignColumns: [fixedAssets.id, fixedAssets.orgId],
  });
const memberFk = (name: string, column: AnyPgColumn, t: { orgId: AnyPgColumn }) =>
  foreignKey({
    name,
    columns: [column, t.orgId],
    foreignColumns: [memberships.id, memberships.orgId],
  });
const venueFk = (name: string, t: { locationId: AnyPgColumn; orgId: AnyPgColumn }) =>
  foreignKey({
    name,
    columns: [t.locationId, t.orgId],
    foreignColumns: [locations.id, locations.orgId],
  });

/** What the business owns. Money, days and venue never change; a mistake is undone once, never deleted. */
export const fixedAssets = pgTable(
  'fixed_assets',
  {
    /** Made by the form. */
    id: uuid('id').primaryKey(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    name: text('name').notNull(),
    kind: text('kind', {
      enum: ['equipment', 'furniture', 'computers', 'vehicle', 'building', 'other'],
    }).notNull(),
    note: text('note').notNull().default(''),
    /** How it was in the books when it was added. */
    how: text('how', { enum: ['booked', 'expense', 'bank', 'owned'] }).notNull(),
    /** The line of the books it stands for (`booked`, `expense`). */
    journalLineId: uuid('journal_line_id'),
    /** From this day its cost is on 1500. */
    onBooksFrom: date('on_books_from', { mode: 'string' }).notNull(),
    costMinor: minor('cost_minor').notNull(),
    endValueMinor: minor('end_value_minor').notNull().default(0),
    lostBeforeMinor: minor('lost_before_minor').notNull().default(0),
    /** 0 = it keeps its value. */
    months: integer('months').notNull(),
    firstMonth: text('first_month').notNull(),
    createdAt: createdAt(),
    createdByName: text('created_by_name').notNull(),
    createdByMembershipId: uuid('created_by_membership_id').notNull(),
    undoneAt: timestamp('undone_at', { withTimezone: true }),
    undoneOn: date('undone_on', { mode: 'string' }),
    undoneByName: text('undone_by_name'),
    undoneByMembershipId: uuid('undone_by_membership_id'),
    undoneReason: text('undone_reason'),
  },
  (t) => [
    unique('fixed_assets_id_org_unique').on(t.id, t.orgId),
    businessFk('fixed_assets_business_fk', t),
    venueFk('fixed_assets_location_fk', t),
    memberFk('fixed_assets_by_fk', t.createdByMembershipId, t),
    memberFk('fixed_assets_undone_by_fk', t.undoneByMembershipId, t),
    foreignKey({
      name: 'fixed_assets_line_fk',
      columns: [t.journalLineId, t.orgId],
      foreignColumns: [journalLines.id, journalLines.orgId],
    }),
    index('fixed_assets_business_idx').on(t.businessId, t.onBooksFrom),
    index('fixed_assets_line_idx').on(t.journalLineId),
    check(
      'fixed_assets_line_check',
      sql`(${t.how} in ('booked', 'expense')) = (${t.journalLineId} is not null)`,
    ),
    check(
      'fixed_assets_money_check',
      sql`${t.costMinor} > 0 and ${t.endValueMinor} >= 0 and ${t.lostBeforeMinor} >= 0
        and (${t.how} = 'owned' or ${t.lostBeforeMinor} = 0)
        and ${t.lostBeforeMinor} <= ${t.costMinor}
        and (${t.months} = 0 or ${t.costMinor} > ${t.endValueMinor} + ${t.lostBeforeMinor})`,
    ),
    check('fixed_assets_months_check', sql`${t.months} between 0 and 600`),
    check(
      'fixed_assets_first_month_check',
      sql`${t.firstMonth} ~ '^\\d{4}-(0[1-9]|1[0-2])$' and ${t.firstMonth} >= to_char(${t.onBooksFrom}, 'YYYY-MM')`,
    ),
    check(
      'fixed_assets_undone_check',
      sql`num_nulls(${t.undoneAt}, ${t.undoneOn}, ${t.undoneByName}, ${t.undoneReason}) in (0, 4)
        and (${t.undoneOn} is null or ${t.undoneOn} >= ${t.onBooksFrom})`,
    ),
  ],
);

/** One month of one venue's assets, posted in one entry (source `depreciation`, its id). Insert-only. */
export const depreciationRuns = pgTable(
  'depreciation_runs',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    month: text('month').notNull(),
    /** The day it belongs to; its entry is later when that month was locked. */
    entryDate: date('entry_date', { mode: 'string' }).notNull(),
    totalMinor: minor('total_minor').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('depreciation_runs_id_org_unique').on(t.id, t.orgId),
    businessFk('depreciation_runs_business_fk', t),
    venueFk('depreciation_runs_location_fk', t),
    index('depreciation_runs_business_idx').on(t.businessId, t.month),
    check('depreciation_runs_total_check', sql`${t.totalMinor} >= 0`),
  ],
);

/** What one asset lost in one month: once, whatever runs twice. Insert-only. */
export const assetDepreciation = pgTable(
  'asset_depreciation',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    runId: uuid('run_id').notNull(),
    assetId: uuid('asset_id').notNull(),
    /** Its first month is 1. */
    n: integer('n').notNull(),
    month: text('month').notNull(),
    amountMinor: minor('amount_minor').notNull(),
  },
  (t) => [
    unique('asset_depreciation_month_unique').on(t.assetId, t.month),
    unique('asset_depreciation_n_unique').on(t.assetId, t.n),
    businessFk('asset_depreciation_business_fk', t),
    assetFk('asset_depreciation_asset_fk', t),
    foreignKey({
      name: 'asset_depreciation_run_fk',
      columns: [t.runId, t.orgId],
      foreignColumns: [depreciationRuns.id, depreciationRuns.orgId],
    }),
    index('asset_depreciation_run_idx').on(t.runId),
    index('asset_depreciation_business_idx').on(t.businessId),
    check('asset_depreciation_amount_check', sql`${t.amountMinor} >= 0 and ${t.n} >= 1`),
  ],
);

/** An asset sold or scrapped (source `asset_disposal`, its id): one at a time, and undone once. */
export const assetDisposals = pgTable(
  'asset_disposals',
  {
    /** Made by the form. */
    id: uuid('id').primaryKey(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    assetId: uuid('asset_id').notNull(),
    kind: text('kind', { enum: ['sold', 'scrapped'] }).notNull(),
    entryDate: date('entry_date', { mode: 'string' }).notNull(),
    costMinor: minor('cost_minor').notNull(),
    /** Lost until then. */
    lostMinor: minor('lost_minor').notNull(),
    /** Paid into the bank. */
    paidMinor: minor('paid_minor').notNull(),
    reason: text('reason').notNull(),
    createdAt: createdAt(),
    byName: text('by_name').notNull(),
    byMembershipId: uuid('by_membership_id').notNull(),
    undoneAt: timestamp('undone_at', { withTimezone: true }),
    undoneOn: date('undone_on', { mode: 'string' }),
    undoneByName: text('undone_by_name'),
    undoneByMembershipId: uuid('undone_by_membership_id'),
    undoneReason: text('undone_reason'),
  },
  (t) => [
    businessFk('asset_disposals_business_fk', t),
    assetFk('asset_disposals_asset_fk', t),
    memberFk('asset_disposals_by_fk', t.byMembershipId, t),
    memberFk('asset_disposals_undone_by_fk', t.undoneByMembershipId, t),
    uniqueIndex('asset_disposals_live_unique')
      .on(t.assetId)
      .where(sql`${t.undoneAt} is null`),
    index('asset_disposals_business_idx').on(t.businessId),
    check(
      'asset_disposals_money_check',
      sql`${t.costMinor} > 0 and ${t.lostMinor} between 0 and ${t.costMinor} and ${t.paidMinor} >= 0
        and (${t.kind} = 'sold' or ${t.paidMinor} = 0)`,
    ),
    check(
      'asset_disposals_undone_check',
      sql`num_nulls(${t.undoneAt}, ${t.undoneOn}, ${t.undoneByName}, ${t.undoneReason}) in (0, 4)
        and (${t.undoneOn} is null or ${t.undoneOn} >= ${t.entryDate})`,
    ),
  ],
);

/** Every change of an asset's words: which, what, who and when. Insert-only. */
export const assetChanges = pgTable(
  'asset_changes',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    assetId: uuid('asset_id').notNull(),
    field: text('field', { enum: ['name', 'kind', 'note'] }).notNull(),
    before: text('before').notNull(),
    after: text('after').notNull(),
    byName: text('by_name').notNull(),
    byMembershipId: uuid('by_membership_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    businessFk('asset_changes_business_fk', t),
    assetFk('asset_changes_asset_fk', t),
    memberFk('asset_changes_by_fk', t.byMembershipId, t),
    index('asset_changes_asset_idx').on(t.assetId, t.createdAt),
    check('asset_changes_field_check', sql`${t.field} in ('name', 'kind', 'note')`),
  ],
);

/** E-mails with a quotation's link: one per form, kept in full. */
export const quotationMails = pgTable(
  'quotation_mails',
  {
    id: uuid('id').primaryKey(),
    orgId: orgId(),
    versionId: uuid('version_id').notNull(),
    toAddress: text('to_address'),
    status: text('status', { enum: ['sending', 'sent', 'failed'] })
      .notNull()
      .default('sending'),
    byUserId: uuid('by_user_id')
      .notNull()
      .references(() => users.id),
    byName: text('by_name').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    quotationVersionFk('quotation_mails_version_fk', t),
    index('quotation_mails_version_idx').on(t.versionId),
    check('quotation_mails_status_check', sql`${t.status} in ('sending', 'sent', 'failed')`),
  ],
);

/**
 * What HQ's bell tells of that no other table keeps: stock that fell below par, a device that went silent or came back, a
 * printer that needs somebody. Written once each and never changed. Everything else is read from its own record.
 */
export const notificationEvents = pgTable(
  'notification_events',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    locationId: uuid('location_id').notNull(),
    kind: text('kind', { enum: NOTIFICATION_EVENT_KINDS }).notNull(),
    /** The stock item, the device or the printer (which only its Relay keeps, so there is no foreign key). */
    subjectId: uuid('subject_id').notNull(),
    /** Its name then. Never a guest's. */
    subject: text('subject').notNull(),
    data: jsonb('data').$type<Record<string, string | number>>().notNull(),
    /** What makes it one event: the same thing noticed twice is written once. */
    dedupeKey: text('dedupe_key').notNull(),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    locationFk('notification_events_location_fk', t),
    businessFk('notification_events_business_fk', t),
    unique('notification_events_once').on(t.kind, t.subjectId, t.dedupeKey),
    index('notification_events_location_idx').on(t.locationId, t.at),
    check(
      'notification_events_kind_check',
      sql`${t.kind} in ('low_stock', 'device_offline', 'device_online', 'printer_problem')`,
    ),
  ],
);

/** Which notifications somebody has read. Kept per membership, like the starred pages. */
export const notificationReads = pgTable(
  'notification_reads',
  {
    orgId: orgId(),
    membershipId: uuid('membership_id').notNull(),
    kind: text('kind', { enum: NOTIFICATION_KINDS }).notNull(),
    /** The record the notification is about: an online order, a refund, an event above, … */
    sourceId: uuid('source_id').notNull(),
    readAt: timestamp('read_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.membershipId, t.kind, t.sourceId] }),
    foreignKey({
      name: 'notification_reads_membership_fk',
      columns: [t.membershipId, t.orgId],
      foreignColumns: [memberships.id, memberships.orgId],
    }),
  ],
);

export const TENANT_TABLES = [
  'hq_kitchen_commands',
  'payment_checks',
  'hq_shift_closes',
  'notification_events',
  'notification_reads',
  'order_moves',
  'fixed_assets',
  'depreciation_runs',
  'asset_depreciation',
  'asset_disposals',
  'asset_changes',
  'credit_transfers',
  'staff_credit_changes',
  'quotations',
  'quotation_versions',
  'quotation_lines',
  'quotation_answers',
  'quotation_mails',
  'invoices',
  'invoice_lines',
  'invoice_bills',
  'credit_notes',
  'credit_note_lines',
  'invoice_mails',
  'invoice_settings',
  'invoice_settings_changes',
  'write_off_requests',
  'kitchen_reprints',
  'currency_rates',
  'receipt_rates',
  'inventory_method_changes',
  'inventory_method_change_venues',
  'customers',
  'customer_merges',
  'customer_segments',
  'guest_accounts',
  'guest_credit_entries',
  'discounts',
  'photos',
  'printer_commands',
  'order_audit_signoffs',
  'businesses',
  'locations',
  'roles',
  'memberships',
  'devices',
  'device_pairing_codes',
  'accounts',
  'tax_categories',
  'kitchen_stations',
  'menu_categories',
  'menu_items',
  'item_location_overrides',
  'modifier_groups',
  'modifier_options',
  'item_modifier_groups',
  'dining_tables',
  'floor_rooms',
  'order_counters',
  'orders',
  'kitchen_tickets',
  'order_lines',
  'shifts',
  'cash_movements',
  'payments',
  'refund_lines',
  'journal_entries',
  'journal_lines',
  'journal_counters',
  'relay_streams',
  'sync_quarantine',
  'audit_log',
  'relay_rollouts',
  'stock_categories',
  'stock_category_changes',
  'storage_places',
  'station_places',
  'storage_place_changes',
  'stock_place_levels',
  'stock_place_moves',
  'stock_place_move_lines',
  'stock_items',
  'stock_item_units',
  'suppliers',
  'supplier_items',
  'stock_levels',
  'stock_movements',
  'stock_counts',
  'stock_count_lines',
  'purchase_orders',
  'purchase_order_lines',
  'goods_receipts',
  'goods_receipt_lines',
  'supplier_bill_lines',
  'supplier_bills',
  'supplier_payments',
  'recipes',
  'recipe_lines',
  'stock_deduction_issues',
  'stock_waste',
  'stock_transfers',
  'stock_returns',
  'supplier_credits',
  'stock_deduction_runs',
  'stock_reconciliations',
  'report_favourites',
  'page_favourites',
  'daily_sales_rollups',
  'manual_entry_requests',
  'bank_deposits',
  'card_settlements',
  'tax_payments',
  'tip_payouts',
  'bank_statements',
  'bank_statement_lines',
  'accounting_periods',
  'report_schedules',
  'job_roles',
  'staff_profiles',
  'staff_rates',
  'labour_settings',
  'minimum_wages',
  'time_entries',
  'time_breaks',
  'pay_periods',
  'time_entry_changes',
  'timesheet_approvals',
  'rota_shifts',
  'leave_policies',
  'leave_adjustments',
  'leave_requests',
  'pay_runs',
  'pay_run_lines',
  'pay_run_imports',
  'pay_run_results',
  'subscriptions',
  'storefronts',
  'storefront_hours',
  'online_orders',
  'storefront_changes',
  'account_changes',
  'table_codes',
  'table_requests',
  'subscription_changes',
  'online_order_mails',
  'expenses',
  'expense_receipts',
  'approval_alerts',
] as const;
