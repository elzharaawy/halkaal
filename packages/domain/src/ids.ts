import { uuidv7 } from 'uuidv7';

/**
 * Every entity id in Tably is a UUIDv7 (time-ordered), generated in the app.
 * Postgres also defaults to uuidv7() so rows inserted by SQL get the same kind of id.
 */
export type Uuid = string;

declare const brand: unique symbol;
/** A string id tagged with the entity it belongs to, so ids can't be mixed up by accident. */
export type Id<T extends string> = Uuid & { readonly [brand]: T };

export type OrgId = Id<'Organisation'>;
export type BusinessId = Id<'Business'>;
export type LocationId = Id<'Location'>;
export type UserId = Id<'User'>;
export type MembershipId = Id<'Membership'>;
export type AccountId = Id<'Account'>;
export type JournalEntryId = Id<'JournalEntry'>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_V7_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Generate a new UUIDv7. */
export function newId<T extends string = string>(): Id<T> {
  return uuidv7() as Id<T>;
}

export function isUuid(value: unknown): value is Uuid {
  return typeof value === 'string' && UUID_RE.test(value);
}

export function isUuidV7(value: unknown): value is Uuid {
  return typeof value === 'string' && UUID_V7_RE.test(value);
}
