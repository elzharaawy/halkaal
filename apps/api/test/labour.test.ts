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
  ORG_B,
  resetDatabase,
} from './helpers';

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(() => ctx.app.close());

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH';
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
const pay = `/businesses/${biz}/staff/${sam}`;

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
});

async function manager() {
  await ok(
    api('POST', '/staff', owner, {
      displayName: 'Mia',
      roleKey: 'manager',
      locationId: loc,
      email: 'mia@alpha.test',
      password: 'member-password-1',
    }),
    201,
  );
  return loginAs(ctx.app, 'mia@alpha.test', 'member-password-1');
}
const role = (name: string, defaultRateMinor: number, tipped = false) =>
  ok(api('POST', `/businesses/${biz}/job-roles`, owner, { name, defaultRateMinor, tipped }), 201);

describe('job roles', () => {
  it('are named once per business, archived not deleted, and show rates only to payroll', async () => {
    const server = await role('Server', 1_250, true);
    expect(server).toMatchObject({
      name: 'Server',
      defaultRateMinor: 1_250,
      tipped: true,
      people: 0,
    });
    await fails(
      api('POST', `/businesses/${biz}/job-roles`, owner, { name: 'server', defaultRateMinor: 1 }),
      409,
      'NAME_TAKEN',
    );
    const archived = await ok(api('PATCH', `/job-roles/${server.id}`, owner, { isActive: false }));
    expect(archived.isActive).toBe(false);

    const mia = await manager();
    const seen = await ok(api('GET', `/businesses/${biz}/job-roles`, mia));
    expect(seen.jobRoles).toEqual([
      expect.objectContaining({ name: 'Server', defaultRateMinor: null }),
    ]);
    await fails(
      api('POST', `/businesses/${biz}/job-roles`, mia, { name: 'Host', defaultRateMinor: 1 }),
      403,
      'MISSING_PERMISSION',
    );
    const other = await loginAs(ctx.app, ORG_B.ownerEmail);
    await fails(api('GET', `/businesses/${biz}/job-roles`, other), 404, 'NOT_FOUND');
  });
});

describe('pay rates and profiles', () => {
  it('versions rates by day, takes a role away, and keeps the history', async () => {
    const server = await role('Server', 1_250, true);
    const bar = await role('Bartender', 1_400, true);
    const add = (jobRoleId: string, rateMinor: number, validFrom: string, active = true) =>
      ok(api('POST', `${pay}/rates`, owner, { jobRoleId, rateMinor, validFrom, active }), 201);
    await add(server.id, 1_100, '2025-03-03');
    await add(server.id, 1_250, '2026-01-01');
    await add(bar.id, 1_400, '2026-01-01');
    let p = await add(bar.id, 1_400, '2026-06-01', false);
    expect(p.current).toEqual([
      expect.objectContaining({ jobRoleName: 'Server', rateMinor: 1_250, since: '2026-01-01' }),
    ]);
    expect(
      p.history.map((h: { jobRoleName: string; validTo: string | null }) => [
        h.jobRoleName,
        h.validTo,
      ]),
    ).toEqual([
      ['Bartender', null],
      ['Bartender', '2026-05-31'],
      ['Server', null],
      ['Server', '2025-12-31'],
    ]);
    // A future change does not count today.
    p = await add(server.id, 1_500, '2099-01-01');
    expect(p.current[0].rateMinor).toBe(1_250);

    p = await ok(
      api('PUT', `${pay}/profile`, owner, {
        employmentType: 'hourly',
        homeLocationId: loc,
        defaultJobRoleId: server.id,
        startedOn: '2025-03-03',
        payrollId: 'GUS-10482',
      }),
    );
    expect(p.profile).toMatchObject({
      payrollId: 'GUS-10482',
      homeLocationName: ORG_A.locationName,
    });
    expect(p.current[0].isDefault).toBe(true);
    const list = await ok(api('GET', `/businesses/${biz}/staff-pay`, owner));
    expect(list.staff).toEqual([
      expect.objectContaining({
        membershipId: sam,
        jobRoles: [{ name: 'Server', rateMinor: 1_250 }],
      }),
    ]);

    await fails(
      api('PUT', `${pay}/profile`, owner, {
        employmentType: 'hourly',
        homeLocationId: null,
        startedOn: null,
        payrollId: '123 45 6789',
      }),
      400,
      'VALIDATION_ERROR',
    );
    await fails(
      api('POST', `/businesses/${biz}/staff/${ORG_B.ids.staffMembership}/rates`, owner, {
        jobRoleId: server.id,
        rateMinor: 1,
        validFrom: '2026-01-01',
      }),
      404,
      'NOT_FOUND',
    );
  });

  it('warns about a rate under the minimum wage and about the state', async () => {
    const server = await role('Server', 1_250, true);
    const cook = await role('Line cook', 2_100);
    await ok(
      api('POST', `${pay}/rates`, owner, {
        jobRoleId: server.id,
        rateMinor: 900,
        validFrom: '2026-01-01',
      }),
      201,
    );
    await ok(
      api('POST', `${pay}/rates`, owner, {
        jobRoleId: cook.id,
        rateMinor: 1_500,
        validFrom: '2026-01-01',
      }),
      201,
    );
    await ok(
      api('POST', `/locations/${loc}/minimum-wages`, owner, {
        validFrom: '2026-01-01',
        minimumMinor: 1_650,
        tippedMinimumMinor: 1_100,
      }),
      201,
    );
    const p = await ok(api('GET', `${pay}/pay`, owner));
    expect(p.warnings).toEqual([
      'Set the state, so Tably knows which overtime rules apply.',
      'Line cook pays $15.00 / h, under the minimum of $16.50 / h at this location.',
      'Server pays $9.00 / h, under the tipped minimum of $11.00 / h at this location.',
    ]);
  });

  it('is for payroll:run only, business-wide', async () => {
    const mia = await manager();
    await fails(api('GET', `${pay}/pay`, mia), 403, 'MISSING_PERMISSION');
    await fails(api('GET', `/businesses/${biz}/staff-pay`, mia), 403, 'MISSING_PERMISSION');
  });
});

describe('labour settings', () => {
  it('start at the federal defaults, warn for a state with its own rules, and keep minimum wages', async () => {
    let s = await ok(api('GET', `/locations/${loc}/labour-settings`, owner));
    expect(s).toMatchObject({
      saved: false,
      state: null,
      workweekStart: 1,
      overtimeRule: 'weekly40',
      warning: 'Set the state, so Tably knows which overtime rules apply.',
      currentMinimum: null,
    });
    const body = {
      state: 'CA',
      workweekStart: 0,
      overtimeRule: 'weekly40',
      roundingMinutes: 0,
      autoBreakMinutes: 30,
      autoBreakAfterMinutes: 360,
    };
    s = await ok(api('PUT', `/locations/${loc}/labour-settings`, owner, body));
    expect(s).toMatchObject({ saved: true, state: 'CA', updatedByName: ORG_A.ownerName });
    expect(s.warning).toContain('California has its own overtime rules');
    s = await ok(api('PUT', `/locations/${loc}/labour-settings`, owner, { ...body, state: 'NY' }));
    expect(s.warning).toBeNull();
    expect(s.payRuleWarning).toContain('spread of hours');
    await fails(
      api('PUT', `/locations/${loc}/labour-settings`, owner, {
        ...body,
        overtimeRule: 'california',
      }),
      400,
      'VALIDATION_ERROR',
    );
    for (const [validFrom, minimumMinor] of [
      ['2026-01-01', 1_650],
      ['2099-01-01', 1_800],
    ] as const)
      s = await ok(
        api('POST', `/locations/${loc}/minimum-wages`, owner, {
          validFrom,
          minimumMinor,
          tippedMinimumMinor: minimumMinor,
        }),
        201,
      );
    expect(s.minimumWages.map((w: { minimumMinor: number }) => w.minimumMinor)).toEqual([
      1_800, 1_650,
    ]);
    expect(s.currentMinimum.minimumMinor).toBe(1_650);

    // A location manager runs their own location's rules.
    const mia = await manager();
    await ok(api('PUT', `/locations/${loc}/labour-settings`, mia, body));
    await fails(
      api('GET', `/locations/${ORG_B.ids.location}/labour-settings`, owner),
      404,
      'NOT_FOUND',
    );
  });

  it('rates and minimum wages are versions the database never changes', async () => {
    const server = await role('Server', 1_250);
    await ok(
      api('POST', `${pay}/rates`, owner, {
        jobRoleId: server.id,
        rateMinor: 1_250,
        validFrom: '2026-01-01',
      }),
      201,
    );
    const { db, pool } = createDb(process.env.DATABASE_URL!);
    const ownerDb = createDb(process.env.DATABASE_OWNER_URL!);
    try {
      await expectPgError(
        withTenant(db, ORG_A.ids.org, (tx) =>
          tx
            .update(schema.staffRates)
            .set({ rateMinor: 1 })
            .where(eq(schema.staffRates.jobRoleId, server.id)),
        ),
        /permission denied/,
      );
      await expectPgError(
        ownerDb.db.delete(schema.staffRates).where(eq(schema.staffRates.jobRoleId, server.id)),
        /versions/,
      );
    } finally {
      await pool.end();
      await ownerDb.pool.end();
    }
  });
});
