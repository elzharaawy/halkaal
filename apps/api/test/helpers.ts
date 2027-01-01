import { schema } from '@tably/db/pg';
import { tradingDay } from '@tably/domain';
import { eq, sql } from 'drizzle-orm';
import { buildApp } from '../src/app';
import { loadConfig } from '../src/config';
import { createDb } from '../src/db';
import { seedOrganisation, type OrganisationSeed } from '../src/seed/seed-organisation';

export const OWNER_PASSWORD = 'correct-horse-battery';
export const STAFF_PIN = '2468';
export const MANAGER_PIN = '1357';

function seedFor(n: 1 | 2): OrganisationSeed {
  const id = (suffix: string) => `019b2a00-000${n}-7000-8000-0000000000${suffix}`;
  return {
    ids: {
      org: id('01'),
      business: id('02'),
      location: id('03'),
      roles: {
        owner: id('11'),
        manager: id('12'),
        staff: id('13'),
        bookkeeper: id('14'),
        payroll_admin: id('15'),
      },
      ownerUser: id('21'),
      ownerMembership: id('31'),
      staffUser: id('22'),
      staffMembership: id('32'),
      device: id('41'),
    },
    orgName: n === 1 ? 'Alpha Group' : 'Bravo Group',
    orgSlug: n === 1 ? 'alpha' : 'bravo',
    businessName: n === 1 ? 'Alpha Bistro' : 'Bravo Bar',
    locationName: n === 1 ? 'Alpha High St' : 'Bravo Quay',
    ownerEmail: n === 1 ? 'owner@alpha.test' : 'owner@bravo.test',
    ownerName: n === 1 ? 'Alice Alpha' : 'Bob Bravo',
    ownerPassword: OWNER_PASSWORD,
    staffName: n === 1 ? 'Sam Alpha' : 'Sky Bravo',
    staffPin: STAFF_PIN,
    deviceName: `Terminal ${n}`,
    deviceToken: `device-token-for-org-${n}`,
    manager: {
      userId: id('23'),
      membershipId: id('33'),
      name: n === 1 ? 'Mia Manager' : 'Max Manager',
      pin: MANAGER_PIN,
    },
  };
}

/** Secrets for a production-mode config in tests: production refuses the ones written in git (vitest's own). */
export const PRODUCTION_SECRETS = {
  JWT_SECRET: 'production-like-jwt-secret-for-tests-only-0001',
  STATUS_LINK_KEYS: 'production-like-status-link-key-for-tests-0001',
};

export const ORG_A = seedFor(1);
export const ORG_B = seedFor(2);

/** Owner connection (bypasses RLS): used only to reset and seed fixtures. */
export async function resetDatabase(): Promise<void> {
  const { db, pool } = createDb(process.env.DATABASE_OWNER_URL!);
  await db.execute(sql`
    truncate table journal_lines, journal_entries, accounts, sessions, devices, memberships, roles,
      locations, businesses, users, organisations, relay_pairing_requests restart identity cascade`);
  await seedOrganisation(db, ORG_A);
  await seedOrganisation(db, ORG_B);
  await pool.end();
}

type Owners = ReturnType<typeof createDb>['db'];

/** The trading day it is at a location now. Not the calendar day: until 04:00 there it is still the day before. */
export async function tradingDayAt(db: Owners, locationId: string): Promise<string> {
  const [l] = await db
    .select({ timezone: schema.locations.timezone, rollover: schema.locations.dayRolloverHour })
    .from(schema.locations)
    .where(eq(schema.locations.id, locationId));
  return tradingDay(new Date(), l!.timezone, l!.rollover);
}

/**
 * Makes it 14:xx at a location whenever the test runs, for a test whose clock goes hours back or minutes ahead and must
 * stay in one trading day. (Etc/GMT-3 is three hours ahead of UTC.)
 */
export async function afternoonAt(db: Owners, locationId: string): Promise<void> {
  const ahead = 14 - new Date().getUTCHours();
  await db
    .update(schema.locations)
    .set({ timezone: `Etc/GMT${ahead > 0 ? '-' : '+'}${Math.abs(ahead)}` })
    .where(eq(schema.locations.id, locationId));
}

export async function createTestApp(env: Record<string, string> = {}) {
  return buildApp(loadConfig({ ...process.env, ...env }));
}

/** Message of a Postgres error, looking through Drizzle's "Failed query" wrapper. */
export function pgMessage(error: unknown): string {
  const parts: string[] = [];
  for (
    let e = error as { message?: string; cause?: unknown } | undefined;
    e;
    e = e.cause as typeof e
  ) {
    if (e.message) parts.push(e.message);
  }
  return parts.join(' | ');
}

/** Assert a promise rejects with a Postgres error whose message (or cause) matches. */
export async function expectPgError(promise: Promise<unknown>, pattern: RegExp): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  if (caught === undefined)
    throw new Error(`Expected a database error matching ${pattern}, but nothing was thrown`);
  const message = pgMessage(caught);
  if (!pattern.test(message))
    throw new Error(`Expected database error matching ${pattern}, got: ${message}`);
}

type TestApp = Awaited<ReturnType<typeof createTestApp>>['app'];

export async function loginAs(
  app: TestApp,
  email: string,
  password: string = OWNER_PASSWORD,
): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email, password },
  });
  if (res.statusCode !== 200) throw new Error(`login failed for ${email}: ${res.body}`);
  return res.json().accessToken as string;
}

export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
