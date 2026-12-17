import type { BusinessId, LocationId, OrgId } from './ids';

/**
 * The tenant scope a request runs in. org is always present; RLS isolates by org.
 * business and location narrow it further and are checked in the application layer.
 */
export interface TenantContext {
  readonly orgId: OrgId;
  readonly businessId: BusinessId | null;
  readonly locationId: LocationId | null;
}
