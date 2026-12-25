import { schema } from '@tably/db/pg';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, withTenant } from '../src/db';
import {
  bearer,
  createTestApp,
  expectPgError,
  loginAs,
  ORG_A,
  resetDatabase,
  STAFF_PIN,
} from './helpers';

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
let staff: string;
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(() => ctx.app.close());

type Method = 'GET' | 'POST' | 'PUT';
const api = (method: Method, url: string, token: string, payload?: unknown) =>
  ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: bearer(token),
    payload: payload as never,
  });
async function ok(res: ReturnType<typeof api>, status = 200) {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
}
async function fails(res: ReturnType<typeof api>, status: number, code: string) {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  expect(r.json().error.code).toBe(code);
}

const biz = ORG_A.ids.business;
const loc = ORG_A.ids.location;
const sam = ORG_A.ids.staffMembership!;

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const pin = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId: sam, pin: STAFF_PIN },
  });
  staff = pin.json().accessToken;
});

async function giveRole(name: string) {
  const role = await ok(
    api('POST', `/businesses/${biz}/job-roles`, owner, { name, defaultRateMinor: 1_250 }),
    201,
  );
  await ok(
    api('POST', `/businesses/${biz}/staff/${sam}/rates`, owner, {
      jobRoleId: role.id,
      rateMinor: 1_250,
      validFrom: '2026-01-01',
    }),
    201,
  );
  return role.id as string;
}

describe('clocking in and out', () => {
  it('clocks in as a job role, takes a break, clocks out, and HQ sees it', async () => {
    const server = await giveRole('Server');
    const bar = await giveRole('Bartender');
    let s = await ok(api('GET', '/terminal/clock', staff));
    expect(s).toMatchObject({ open: null, today: [] });
    expect(s.jobRoles.map((r: { name: string }) => r.name)).toEqual(['Bartender', 'Server']);
    // Someone with job roles must pick one of theirs.
    await fails(
      api('POST', '/terminal/clock-in', staff, { jobRoleId: null }),
      409,
      'NOT_YOUR_JOB_ROLE',
    );
    await fails(api('POST', '/terminal/clock-out', staff), 409, 'NOT_CLOCKED_IN');
    s = await ok(api('POST', '/terminal/clock-in', staff, { jobRoleId: server }), 201);
    expect(s.open).toMatchObject({ jobRoleName: 'Server', onBreakSince: null, clockedOutAt: null });
    await fails(
      api('POST', '/terminal/clock-in', staff, { jobRoleId: bar }),
      409,
      'ALREADY_CLOCKED_IN',
    );

    await fails(api('POST', '/terminal/break-end', staff), 409, 'NOT_ON_BREAK');
    s = await ok(api('POST', '/terminal/break-start', staff, {}));
    expect(s.open.onBreakSince).not.toBeNull();
    await fails(api('POST', '/terminal/break-start', staff, {}), 409, 'ON_BREAK');

    const now = await ok(api('GET', `/locations/${loc}/on-now`, owner));
    expect(now.people).toEqual([
      expect.objectContaining({ name: ORG_A.staffName, jobRoleName: 'Server', clockedOutAt: null }),
    ]);
    expect(now.people[0].onBreakSince).not.toBeNull();

    // Clocking out ends the break too.
    s = await ok(api('POST', '/terminal/clock-out', staff));
    expect(s.open).toBeNull();
    expect(s.today).toHaveLength(1);
    expect(s.today[0].clockedOutAt).not.toBeNull();
    expect(s.today[0].onBreakSince).toBeNull();
  });

  it('lets someone without a job role clock in, and never shows rates', async () => {
    const s = await ok(api('POST', '/terminal/clock-in', staff, { jobRoleId: null }), 201);
    expect(s.jobRoles).toEqual([]);
    expect(JSON.stringify(s)).not.toMatch(/rate/i);
    expect(s.open.jobRoleName).toBeNull();
  });

  it('is for a person signed in on a terminal; HQ needs location rights', async () => {
    await fails(api('GET', '/terminal/clock', owner), 403, 'NOT_ON_TERMINAL');
    // A PIN sign-in is not an HQ sign-in.
    await fails(api('GET', `/locations/${loc}/on-now`, staff), 403, 'FORBIDDEN');
  });

  it('leaves clock events to the Relay on a Relay location', async () => {
    const { db, pool } = createDb(process.env.DATABASE_OWNER_URL!);
    await db.insert(schema.devices).values({
      orgId: ORG_A.ids.org,
      businessId: biz,
      locationId: loc,
      name: 'Relay',
      kind: 'relay',
      tokenHash: 'relay-token-hash-for-clock-test',
    });
    await pool.end();
    await fails(api('POST', '/terminal/clock-in', staff, { jobRoleId: null }), 409, 'RELAY_OWNED');
  });

  it('a time entry is only ever clocked out, and a break only ended', async () => {
    await ok(api('POST', '/terminal/clock-in', staff, { jobRoleId: null }), 201);
    const { db, pool } = createDb(process.env.DATABASE_URL!);
    const t = schema.timeEntries;
    try {
      await expectPgError(
        withTenant(db, ORG_A.ids.org, (tx) =>
          tx
            .update(t)
            .set({ clockedInAt: new Date('2026-01-01') })
            .where(eq(t.membershipId, sam)),
        ),
        /only ever clocked out/,
      );
      await expectPgError(
        withTenant(db, ORG_A.ids.org, (tx) => tx.delete(t).where(eq(t.membershipId, sam))),
        /permission denied/,
      );
    } finally {
      await pool.end();
    }
  });
});
