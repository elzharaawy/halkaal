/**
 * Conventions shared by the Postgres and SQLite schemas. Drizzle's pg-core and sqlite-core use
 * different table builders, so table definitions can't be shared; names and enums are.
 */
export const TENANT_COLUMNS = {
  orgId: 'org_id',
  businessId: 'business_id',
  locationId: 'location_id',
} as const;

/** Postgres GUC that carries the current tenant inside a transaction (see withTenant in the API). */
export const TENANT_SETTING = 'app.org_id';
