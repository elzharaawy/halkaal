import { schema } from '@tably/db/pg';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, withTenant } from '../src/db';
import { bearer, createTestApp, expectPgError, loginAs, ORG_A, resetDatabase } from './helpers';

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
const owners = createDb(process.env.DATABASE_OWNER_URL!);
const app = createDb(process.env.DATABASE_URL!);
// The days below are written for December 2026, and a balance counts per calendar year: today is a day among them.
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-20T12:00:00Z') });
  ctx = await createTestApp();
});
afterAll(async () => {
  vi.useRealTimers();
  await ctx.app.close();
  await owners.pool.end();
  await app.pool.end();
});

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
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
async function fails(res: ReturnType<typeof api>, status: number, code?: string) {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  if (code) expect(r.json().error.code).toBe(code);
}

const biz = ORG_A.ids.business;
const loc = ORG_A.ids.location;
const sam = ORG_A.ids.staffMembership;
const H = 3_600;

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
});

const policy = (body: Record<string, unknown>, token = owner) =>
  api('POST', `/businesses/${biz}/leave-policies`, token, body);
const ask = (body: Record<string, unknown>, token = owner) =>
  api('POST', `/locations/${loc}/leave-requests`, token, { membershipId: sam, ...body });
const page = (token = owner) => ok(api('GET', `/locations/${loc}/leave`, token));

async function setup() {
  const pto = await ok(
    policy({
      name: 'Paid time off',
      kind: 'pto',
      trackedBy: 'tably',
      accrualPpm: 33_333,
      capSeconds: 80 * H,
      carryOverSeconds: 40 * H,
    }),
    201,
  );
  const sick = await ok(policy({ name: 'Sick leave', kind: 'sick', trackedBy: 'provider' }), 201);
  const unpaid = await ok(policy({ name: 'Unpaid', kind: 'unpaid', trackedBy: 'none' }), 201);
  // Sam works as a server (so the rota and the leave page list them).
  const server = await ok(
    api('POST', `/businesses/${biz}/job-roles`, owner, { name: 'Server', defaultRateMinor: 1_600 }),
    201,
  );
  await ok(
    api('POST', `/businesses/${biz}/staff/${sam}/rates`, owner, {
      jobRoleId: server.id,
      rateMinor: 2_000,
      validFrom: '2026-01-01',
    }),
    201,
  );
  return {
    pto: pto.id as string,
    sick: sick.id as string,
    unpaid: unpaid.id as string,
    server: server.id as string,
  };
}

async function manager(displayName: string, email: string) {
  const m = await ok(
    api('POST', '/staff', owner, {
      displayName,
      roleKey: 'manager',
      locationId: loc,
      email,
      password: 'member-password-1',
    }),
    201,
  );
  return {
    id: m.membershipId as string,
    token: await loginAs(ctx.app, email, 'member-password-1'),
  };
}

/** A rota shift for Sam on `day` from 16:00 to 24:00 UTC (11:00-19:00 in New York). */
const shiftOn = (day: string, jobRoleId: string) =>
  api('POST', `/locations/${loc}/rota-shifts`, owner, {
    membershipId: sam,
    jobRoleId,
    startsAt: `${day}T16:00:00.000Z`,
    endsAt: new Date(Date.parse(`${day}T16:00:00.000Z`) + 8 * H * 1000).toISOString(),
    breakMinutes: 0,
  });

describe('leave policies', () => {
  it('are set by payroll:run, and unpaid leave has no balance', async () => {
    await setup();
    await fails(policy({ name: 'Odd', kind: 'unpaid', trackedBy: 'tably' }), 400);
    await fails(
      policy({ name: 'Paid time off', kind: 'pto', trackedBy: 'tably' }),
      409,
      'NAME_TAKEN',
    );
    const mia = await manager('Mia', 'mia@alpha.test');
    await fails(policy({ name: 'Other', kind: 'pto', trackedBy: 'tably' }, mia.token), 403);
    const { policies } = await ok(api('GET', `/businesses/${biz}/leave-policies`, mia.token));
    expect(policies.map((p: { name: string }) => p.name)).toEqual([
      'Paid time off',
      'Sick leave',
      'Unpaid',
    ]);
  });
});

describe('leave requests', () => {
  it('take the balance, show rota clashes, and approving opens the shifts up', async () => {
    const { pto, server } = await setup();
    // 40 hours to start with, typed by payroll.
    await ok(
      api('POST', `/businesses/${biz}/leave-adjustments`, owner, {
        membershipId: sam,
        policyId: pto,
        kind: 'adjust',
        day: '2026-12-01',
        seconds: 40 * H,
        reason: 'Opening balance',
      }),
      201,
    );
    await ok(shiftOn('2026-12-30', server), 201);
    await ok(shiftOn('2026-12-31', server), 201);
    const preview = await ok(
      api(
        'GET',
        `/locations/${loc}/leave-preview?membershipId=${sam}&policyId=${pto}&startsOn=2026-12-29&endsOn=2026-12-31`,
        owner,
      ),
    );
    expect(preview).toMatchObject({ suggestedSeconds: 16 * H, availableSeconds: 40 * H });
    expect(preview.shifts).toHaveLength(2);

    await fails(
      ask({ policyId: pto, startsOn: '2026-12-29', endsOn: '2026-12-31', seconds: 41 * H }),
      409,
      'NOT_ENOUGH_LEAVE',
    );
    const asked = await ok(
      ask({
        policyId: pto,
        startsOn: '2026-12-29',
        endsOn: '2026-12-31',
        seconds: 24 * H,
        note: 'Family visit',
      }),
      201,
    );
    expect(asked).toMatchObject({
      status: 'pending',
      clashes: 2,
      balanceAfterSeconds: 16 * H,
      policyName: 'Paid time off',
    });
    await fails(
      ask({ policyId: pto, startsOn: '2026-12-31', endsOn: '2027-01-02', seconds: 8 * H }),
      409,
      'LEAVE_OVERLAPS',
    );
    // What is waiting counts too: 24 + 24 > 40.
    await fails(
      ask({ policyId: pto, startsOn: '2027-01-05', endsOn: '2027-01-07', seconds: 24 * H }),
      409,
      'NOT_ENOUGH_LEAVE',
    );
    expect((await page()).pending.map((r: { id: string }) => r.id)).toEqual([asked.id]);

    const decided = await ok(api('POST', `/leave-requests/${asked.id}/approve`, owner));
    expect(decided).toMatchObject({ openedShifts: 2, removedShifts: 0 });
    expect(decided.request).toMatchObject({ status: 'approved', decidedByName: ORG_A.ownerName });
    await fails(api('POST', `/leave-requests/${asked.id}/approve`, owner), 409, 'DECIDED');

    // The rota shows the leave; the shifts are open now; Sam cannot be put back on those days.
    const rota = await ok(api('GET', `/locations/${loc}/rota?week=2026-12-28`, owner));
    expect(
      rota.shifts.filter((s: { membershipId: string | null }) => s.membershipId === null),
    ).toHaveLength(2);
    expect(
      rota.leave
        .filter((l: { membershipId: string }) => l.membershipId === sam)
        .map((l: { tradingDay: string }) => l.tradingDay),
    ).toEqual(['2026-12-29', '2026-12-30', '2026-12-31']);
    await fails(shiftOn('2026-12-30', server), 409, 'ON_LEAVE');

    const after = await page();
    const balances = after.people.find(
      (p: { membershipId: string }) => p.membershipId === sam,
    ).balances;
    expect(balances.find((b: { policyId: string }) => b.policyId === pto)).toMatchObject({
      availableSeconds: 16 * H,
      takenSeconds: 24 * H,
    });
    expect(after.upcoming.map((r: { id: string }) => r.id)).toEqual([asked.id]);

    // Cancelled: the hours come back (the shifts stay open: someone may have taken them).
    const cancelled = await ok(api('POST', `/leave-requests/${asked.id}/cancel`, owner));
    expect(cancelled).toMatchObject({ status: 'cancelled', cancelledByName: ORG_A.ownerName });
    const back = (await page()).people.find(
      (p: { membershipId: string }) => p.membershipId === sam,
    );
    expect(
      back.balances.find((b: { policyId: string }) => b.policyId === pto).availableSeconds,
    ).toBe(40 * H);
  });

  it('accrue paid time off on hours worked', async () => {
    const { pto } = await setup();
    // 60 hours worked in December: 2 hours of paid time off at 1 per 30.
    for (const d of [
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
      '2026-12-04',
      '2026-12-05',
      '2026-12-06',
    ])
      await owners.db.insert(schema.timeEntries).values({
        orgId: ORG_A.ids.org,
        businessId: biz,
        locationId: loc,
        membershipId: sam,
        tradingDay: d,
        clockedInAt: new Date(`${d}T13:00:00Z`),
        clockedOutAt: new Date(`${d}T23:00:00Z`),
        source: 'terminal',
      });
    const b = (await page()).people
      .find((p: { membershipId: string }) => p.membershipId === sam)
      .balances.find((x: { policyId: string }) => x.policyId === pto);
    // 60 h at 33 333 ppm = 7 199.93 s, rounded down once.
    expect(b.availableSeconds).toBe(7_199);
  });

  it('keep sick leave as the payroll provider reports it, and unpaid leave without a balance', async () => {
    const { sick, unpaid, pto } = await setup();
    await fails(
      api('POST', `/businesses/${biz}/leave-adjustments`, owner, {
        membershipId: sam,
        policyId: sick,
        kind: 'adjust',
        day: '2026-12-01',
        seconds: 8 * H,
        reason: 'Wrong kind',
      }),
      409,
      'WRONG_BALANCE_KIND',
    );
    await ok(
      api('POST', `/businesses/${biz}/leave-adjustments`, owner, {
        membershipId: sam,
        policyId: sick,
        kind: 'reported',
        day: '2026-12-15',
        seconds: 9.25 * H,
        reason: 'From Gusto',
      }),
      201,
    );
    // Sick leave is not held back by a Tably balance; unpaid leave neither.
    await ok(
      ask({ policyId: sick, startsOn: '2026-12-19', endsOn: '2026-12-19', seconds: 8 * H }),
      201,
    );
    await ok(
      ask({ policyId: unpaid, startsOn: '2027-02-01', endsOn: '2027-02-10', seconds: 64 * H }),
      201,
    );
    await fails(
      ask({ policyId: pto, startsOn: '2027-03-01', endsOn: '2027-03-01', seconds: 8 * H }),
      409,
      'NOT_ENOUGH_LEAVE',
    );
    const mine = (await page()).people.find(
      (p: { membershipId: string }) => p.membershipId === sam,
    );
    expect(mine.balances.find((b: { policyId: string }) => b.policyId === sick)).toMatchObject({
      availableSeconds: 9.25 * H,
      reportedOn: '2026-12-15',
    });
    expect(
      mine.balances.find((b: { policyId: string }) => b.policyId === unpaid).availableSeconds,
    ).toBeNull();
  });

  it("are never approved by the person they are for, except an owner's, which is recorded", async () => {
    const { unpaid } = await setup();
    const mia = await manager('Mia', 'mia@alpha.test');
    const leo = await manager('Leo', 'leo@alpha.test');
    const hers = await ok(
      ask(
        {
          membershipId: mia.id,
          policyId: unpaid,
          startsOn: '2027-01-10',
          endsOn: '2027-01-10',
          seconds: 8 * H,
        },
        mia.token,
      ),
      201,
    );
    expect(hers.isYou).toBe(true);
    await fails(api('POST', `/leave-requests/${hers.id}/approve`, mia.token), 403, 'OWN_TIME');
    expect(
      (await ok(api('POST', `/leave-requests/${hers.id}/approve`, leo.token))).request,
    ).toMatchObject({
      status: 'approved',
      decidedByName: 'Leo',
      selfApproved: false,
    });
    const own = await ok(
      ask({
        membershipId: ORG_A.ids.ownerMembership,
        policyId: unpaid,
        startsOn: '2027-01-11',
        endsOn: '2027-01-11',
        seconds: 8 * H,
      }),
      201,
    );
    expect(
      (await ok(api('POST', `/leave-requests/${own.id}/approve`, owner))).request,
    ).toMatchObject({
      status: 'approved',
      selfApproved: true,
    });
    // The database refuses a manager approving their own.
    const again = await ok(
      ask(
        {
          membershipId: leo.id,
          policyId: unpaid,
          startsOn: '2027-01-12',
          endsOn: '2027-01-12',
          seconds: 8 * H,
        },
        leo.token,
      ),
      201,
    );
    await expectPgError(
      withTenant(app.db, ORG_A.ids.org, (tx) =>
        tx
          .update(schema.leaveRequests)
          .set({
            status: 'approved',
            decidedByMembershipId: leo.id,
            decidedByName: 'Leo',
            decidedAt: new Date(),
          })
          .where(eq(schema.leaveRequests.id, again.id)),
      ),
      /OWN_TIME/,
    );
    // Nor is a request ever deleted, or moved backwards.
    await expectPgError(
      withTenant(app.db, ORG_A.ids.org, (tx) =>
        tx
          .update(schema.leaveRequests)
          .set({ status: 'pending' })
          .where(eq(schema.leaveRequests.id, hers.id)),
      ),
      /only moves forward/,
    );
    await expectPgError(
      withTenant(app.db, ORG_A.ids.org, (tx) =>
        tx.delete(schema.leaveRequests).where(eq(schema.leaveRequests.id, hers.id)),
      ),
      /permission denied|never deleted/,
    );
  });

  it('are asked for oneself, or for others by staff managers and approvers; none in a locked pay period', async () => {
    const { unpaid } = await setup();
    const book = await ok(
      api('POST', '/staff', owner, {
        displayName: 'Bo',
        roleKey: 'bookkeeper',
        email: 'bo@alpha.test',
        password: 'member-password-1',
      }),
      201,
    );
    const bo = await loginAs(ctx.app, 'bo@alpha.test', 'member-password-1');
    await fails(
      ask({ policyId: unpaid, startsOn: '2027-01-10', endsOn: '2027-01-10', seconds: 8 * H }, bo),
      403,
      'NOT_YOURS',
    );
    // Bo sees only their own on the leave page.
    expect((await page(bo)).people.map((p: { membershipId: string }) => p.membershipId)).toEqual([
      book.membershipId,
    ]);
    const p = await ok(
      api('POST', `/businesses/${biz}/pay-periods`, owner, {
        startsOn: '2026-11-01',
        endsOn: '2026-11-14',
        payDate: '2026-11-20',
      }),
      201,
    );
    await ok(api('POST', `/pay-periods/${p.id}/approve`, owner));
    await fails(
      ask({ policyId: unpaid, startsOn: '2026-11-10', endsOn: '2026-11-16', seconds: 8 * H }),
      409,
      'TIMESHEET_LOCKED',
    );
  });
});
