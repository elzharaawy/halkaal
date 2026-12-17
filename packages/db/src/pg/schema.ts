import { ACCOUNT_TYPES } from '@tably/domain';
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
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
});

export const businesses = pgTable(
  'businesses',
  {
    id: id(),
    orgId: orgId(),
    name: text('name').notNull(),
    legalName: text('legal_name'),
    vatNumber: text('vat_number'),
    countryCode: text('country_code').notNull().default('GB'),
    currency: text('currency').notNull().default('GBP'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('businesses_id_org_unique').on(t.id, t.orgId),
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
    isSystem: boolean('is_system').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('roles_org_key_unique').on(t.orgId, t.key),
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
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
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
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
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
    currency: text('currency').notNull().default('GBP'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('accounts_business_code_unique').on(t.businessId, t.code),
    unique('accounts_id_org_unique').on(t.id, t.orgId),
    foreignKey({
      name: 'accounts_business_fk',
      columns: [t.businessId, t.orgId],
      foreignColumns: [businesses.id, businesses.orgId],
    }),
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
    description: text('description').notNull(),
    currency: text('currency').notNull().default('GBP'),
    sourceType: text('source_type'),
    sourceId: text('source_id'),
    reversesEntryId: uuid('reverses_entry_id'),
    postedAt: timestamp('posted_at', { withTimezone: true }).notNull().defaultNow(),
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
// availability per item. Order lines snapshot names, prices and VAT rates, so editing the menu
// never rewrites past orders.

const businessFk = (name: string, t: { businessId: AnyPgColumn; orgId: AnyPgColumn }) =>
  foreignKey({
    name,
    columns: [t.businessId, t.orgId],
    foreignColumns: [businesses.id, businesses.orgId],
  });

/** VAT rates (basis points: 2000 = 20%) a business sells under. */
export const taxCategories = pgTable(
  'tax_categories',
  {
    id: id(),
    orgId: orgId(),
    businessId: uuid('business_id').notNull(),
    name: text('name').notNull(),
    rateBps: integer('rate_bps').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('tax_categories_business_name_unique').on(t.businessId, t.name),
    unique('tax_categories_id_org_unique').on(t.id, t.orgId),
    businessFk('tax_categories_business_fk', t),
    check('tax_categories_rate_range', sql`${t.rateBps} between 0 and 10000`),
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
    /** Price including VAT, in minor units (pence). */
    basePriceMinor: minor('base_price_minor').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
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
    /** Added to the item price (may be negative, e.g. "no cheese"). Includes VAT. */
    priceDeltaMinor: minor('price_delta_minor').notNull().default(0),
    sortOrder: integer('sort_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
  },
  (t) => [
    unique('modifier_options_group_name_unique').on(t.groupId, t.name),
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

/** Tables protected by org_id row-level security (organisations itself is matched on id). */
export const TENANT_TABLES = [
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
  'journal_entries',
  'journal_lines',
] as const;
