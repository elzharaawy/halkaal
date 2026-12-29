import { schema } from '@tably/db/pg';
import { and, eq, sql, type SQL } from 'drizzle-orm';
import type { AccessClaims } from './auth/claims';
import type { Tx } from './db';
import { AppError, forbidden, notFound } from './errors';

/**
 * Application-level scope checks. Row-level security isolates organisations; within an
 * organisation a membership can be limited to one business or one location (claims.bid / claims.lid).
 */
export const isOrgWide = (c: AccessClaims): boolean => c.bid === null && c.lid === null;

/** Can this principal act on the given location? */
export function canAccessLocation(
  c: AccessClaims,
  loc: { id: string; businessId: string },
): boolean {
  if (c.lid) return c.lid === loc.id;
  if (c.bid) return c.bid === loc.businessId;
  return true;
}

export function assertLocationAccess(
  c: AccessClaims,
  loc: { id: string; businessId: string },
): void {
  if (!canAccessLocation(c, loc))
    throw forbidden('That location is outside your access', 'OUT_OF_SCOPE');
}

/** SQL filter limiting `locations` rows to what the principal may see. */
export function locationScope(c: AccessClaims): SQL | undefined {
  const { locations } = schema;
  if (c.lid) return eq(locations.id, c.lid);
  if (c.bid) return eq(locations.businessId, c.bid);
  return undefined;
}

/** SQL filter limiting `memberships` (left-joined to `locations`) to the principal's scope. */
export function membershipScope(c: AccessClaims): SQL | undefined {
  const { memberships, locations } = schema;
  if (c.lid) return eq(memberships.locationId, c.lid);
  if (c.bid) {
    return sql`(${memberships.businessId} = ${c.bid} or ${locations.businessId} = ${c.bid})`;
  }
  return undefined;
}

export function and2(...parts: (SQL | undefined)[]): SQL | undefined {
  const defined = parts.filter((p): p is SQL => p !== undefined);
  return defined.length === 0 ? undefined : and(...defined);
}

/** Postgres unique-violation (23505), looking through Drizzle's error wrapper. */
export function isUniqueViolation(err: unknown): boolean {
  for (let e = err as { code?: string; cause?: unknown } | undefined; e; e = e.cause as typeof e) {
    if (e.code === '23505') return true;
  }
  return false;
}

/** The name of the unique constraint or index a write ran into; null for any other error. */
export function violatedConstraint(err: unknown): string | null {
  type E = { code?: string; constraint?: string; cause?: unknown };
  for (let e = err as E | undefined; e; e = e.cause as E | undefined)
    if (e.code === '23505') return e.constraint ?? 'unknown';
  return null;
}

export const conflict = (message: string, code = 'CONFLICT') => new AppError(409, code, message);

/** Menu and other business-level settings need business-wide access: not limited to one location. */
export function assertBusinessWide(c: AccessClaims, businessId: string): void {
  if (c.lid || (c.bid && c.bid !== businessId)) {
    throw forbidden('That needs access to the whole business', 'OUT_OF_SCOPE');
  }
}

/**
 * The business must be one of the caller's organisation (row-level security hides any other), else 404, like
 * every route that names a business: an empty list for someone else's business id would say nothing, but answer
 * differently from the rest (review of slice 9).
 */
export async function assertBusinessExists(tx: Tx, businessId: string): Promise<void> {
  const [row] = await tx
    .select({ id: schema.businesses.id })
    .from(schema.businesses)
    .where(eq(schema.businesses.id, businessId));
  if (!row) throw notFound('Business not found');
}

/** Postgres foreign-key violation (23503), looking through Drizzle's error wrapper. */
export function isForeignKeyViolation(err: unknown): boolean {
  for (let e = err as { code?: string; cause?: unknown } | undefined; e; e = e.cause as typeof e) {
    if (e.code === '23503') return true;
  }
  return false;
}
