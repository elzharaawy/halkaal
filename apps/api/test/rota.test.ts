import { schema } from '@tably/db/pg';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../src/db';
import { bearer, createTestApp, loginAs, ORG_A, ORG_B, resetDatabase, STAFF_PIN } from './helpers';

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
const owners = createDb(process.env.DATABASE_OWNER_URL!);
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
  await owners.pool.end();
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
  return status === 204 ? null : r.json();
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
const MON = '2026-12-21';
const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
});

/** A job role at `defaultRateMinor`; Sam works it at `samRate` unless null. */
async function role(name: string, defaultRateMinor: number, samRate: number | null = null) {
  const r = await ok(
    api('POST', `/businesses/${biz}/job-roles`, owner, { name, defaultRateMinor }),
    201,
  );
  if (samRate !== null)
    await ok(
      api('POST', `/businesses/${biz}/staff/${sam}/rates`, owner, {
        jobRoleId: r.id,
        rateMinor: samRate,
        validFrom: '2026-01-01',
      }),
      201,
    );
  return r.id as string;
}

/** A shift starting on `day` at `utcHour` (New York is UTC-5 in December: 16:00 UTC = 11:00). */
const at = (day: string, utcHour: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + utcHour * H * 1000).toISOString();
const plan = (body: Record<string, unknown>, token = owner) =>
  api('POST', `/locations/${loc}/rota-shifts`, token, { breakMinutes: 0, ...body });
const week = (day = MON, token = owner) =>
  ok(api('GET', `/locations/${loc}/rota?week=${day}`, token));

async function staffToken() {
  const pin = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId: sam, pin: STAFF_PIN },
  });
  return pin.json().accessToken as string;
}

describe('rota (phase 6 slice 5)', () => {
  it('lists somebody whose job starts in the middle of the week', async () => {
    const server = await role('Server', 1_600);
    await ok(
      api('POST', `/businesses/${biz}/staff/${sam}/rates`, owner, {
        jobRoleId: server,
        rateMinor: 1_700,
        validFrom: addDays(MON, 3),
      }),
      201,
    );
    const mine = async (day: string) =>
      (await week(day)).people.find((p: { membershipId: string }) => p.membershipId === sam);
    expect(await mine(MON)).toMatchObject({ jobRoleIds: [server] });
    expect(await mine(addDays(MON, 7))).toBeDefined();
    expect(await mine(addDays(MON, -7))).toBeUndefined();
    const shift = (day: string) =>
      plan({ membershipId: sam, jobRoleId: server, startsAt: at(day, 16), endsAt: at(day, 20) });
    expect((await shift(addDays(MON, 4))).statusCode).toBe(201);
  });

  it('plans shifts and open shifts, costs them at the rates, publishes, and copies a week', async () => {
    const server = await role('Server', 1_600, 2_000);
    const bartender = await role('Bartender', 1_800);
    const mine = await ok(
      plan({
        membershipId: sam,
        jobRoleId: server,
        startsAt: at(MON, 16),
        endsAt: at(MON, 24),
        breakMinutes: 30,
      }),
      201,
    );
    expect(mine).toMatchObject({
      personName: ORG_A.staffName,
      jobRoleName: 'Server',
      tradingDay: MON,
      plannedSeconds: 7.5 * H,
      publishedAt: null,
    });
    // An open shift costs its job role's default rate; Saturday 18:00-23:00.
    await ok(
      plan({
        membershipId: null,
        jobRoleId: bartender,
        startsAt: at(addDays(MON, 5), 23),
        endsAt: at(addDays(MON, 6), 4),
      }),
      201,
    );
    const w = await week(addDays(MON, 2));
    expect(w).toMatchObject({ weekStart: MON, weekEnd: addDays(MON, 6), canEdit: true });
    expect(w.days).toHaveLength(7);
    expect(w.totals).toMatchObject({
      plannedSeconds: 12.5 * H,
      overtimeSeconds: 0,
      costMinor: 15_000 + 9_000,
      unpriced: 0,
      unpublished: 2,
    });
    expect(w.people.find((p: { membershipId: string }) => p.membershipId === sam)).toMatchObject({
      plannedSeconds: 7.5 * H,
      overtimeFrom: null,
      nearOvertime: false,
      jobRoleIds: [server],
    });
    expect(w.forecast).toEqual({ salesMinor: null, basis: null });
    expect(w.labourPpm).toBeNull();
    expect(w.targetPpm).toBe(300_000);
    // Planners see totals, never rates.
    expect(JSON.stringify(w)).not.toContain('rateMinor');

    expect(await ok(api('POST', `/locations/${loc}/rota/publish`, owner, { week: MON }))).toEqual({
      published: 2,
    });
    expect((await week()).totals.unpublished).toBe(0);
    expect(await ok(api('POST', `/locations/${loc}/rota/publish`, owner, { week: MON }))).toEqual({
      published: 0,
    });
    // A change after publishing shows until published again.
    const changed = await ok(
      api('PUT', `/rota-shifts/${mine.id}`, owner, {
        membershipId: sam,
        jobRoleId: server,
        startsAt: at(MON, 17),
        endsAt: at(MON, 24),
        breakMinutes: 0,
      }),
    );
    expect(changed).toMatchObject({ changedSincePublish: true, plannedSeconds: 7 * H });
    expect((await week()).totals.unpublished).toBe(1);

    // Copy into next week: unpublished, a week on.
    const next = addDays(MON, 7);
    expect(
      await ok(api('POST', `/locations/${loc}/rota/copy`, owner, { week: next }), 201),
    ).toEqual({
      copied: 2,
    });
    const n = await week(next);
    expect(n.shifts).toHaveLength(2);
    expect(n.shifts.every((s: { publishedAt: string | null }) => s.publishedAt === null)).toBe(
      true,
    );
    expect(n.shifts.map((s: { tradingDay: string }) => s.tradingDay).sort()).toEqual([
      next,
      addDays(next, 5),
    ]);
    await fails(
      api('POST', `/locations/${loc}/rota/copy`, owner, { week: next }),
      409,
      'WEEK_NOT_EMPTY',
    );
    await fails(
      api('POST', `/locations/${loc}/rota/copy`, owner, { week: '2027-03-01' }),
      409,
      'NOTHING_TO_COPY',
    );
    // Taken off the rota.
    await ok(api('DELETE', `/rota-shifts/${n.shifts[0].id}`, owner), 204);
    expect((await week(next)).shifts).toHaveLength(1);
  });

  it('plans overtime past 40 hours and refuses overlaps, other job roles and bad times', async () => {
    const server = await role('Server', 1_600, 2_000);
    const chef = await role('Chef', 2_500);
    for (let d = 0; d < 6; d++)
      await ok(
        plan({
          membershipId: sam,
          jobRoleId: server,
          startsAt: at(addDays(MON, d), 15),
          endsAt: at(addDays(MON, d), 23),
        }),
        201,
      );
    const w = await week();
    expect(w.totals).toMatchObject({
      plannedSeconds: 48 * H,
      overtimeSeconds: 8 * H,
      nearOvertime: 1,
    });
    expect(w.totals.costMinor).toBe(40 * 2_000 + 8 * 3_000);
    expect(w.people.find((p: { membershipId: string }) => p.membershipId === sam)).toMatchObject({
      overtimeFrom: addDays(MON, 5),
      nearOvertime: true,
    });
    const sat = w.shifts.find((s: { tradingDay: string }) => s.tradingDay === addDays(MON, 5));
    expect(sat.overtimeSeconds).toBe(8 * H);

    await fails(
      plan({ membershipId: sam, jobRoleId: server, startsAt: at(MON, 20), endsAt: at(MON, 26) }),
      409,
      'SHIFT_OVERLAPS',
    );
    await fails(
      plan({
        membershipId: sam,
        jobRoleId: chef,
        startsAt: at(addDays(MON, 6), 15),
        endsAt: at(addDays(MON, 6), 20),
      }),
      409,
      'NOT_THEIR_JOB_ROLE',
    );
    await fails(
      plan({ membershipId: null, jobRoleId: null, startsAt: at(MON, 1), endsAt: at(MON, 5) }),
      400,
    );
    await fails(
      plan({ membershipId: sam, jobRoleId: server, startsAt: at(MON, 5), endsAt: at(MON, 4) }),
      400,
    );
    await fails(
      plan({ membershipId: sam, jobRoleId: server, startsAt: at(MON, 0), endsAt: at(MON, 17) }),
      400,
    );
    await fails(
      plan({
        membershipId: sam,
        jobRoleId: server,
        startsAt: at(MON, 1),
        endsAt: at(MON, 2),
        breakMinutes: 60,
      }),
      400,
    );
    // The database backs the times up too.
    await expect(
      owners.db.insert(schema.rotaShifts).values({
        orgId: ORG_A.ids.org,
        businessId: biz,
        locationId: loc,
        membershipId: null,
        jobRoleId: null,
        tradingDay: MON,
        startsAt: new Date(at(MON, 3)),
        endsAt: new Date(at(MON, 5)),
        createdByName: 'Test',
      }),
    ).rejects.toThrow();
  });

  it('lets staff:schedule plan; time approvers look; staff and other organisations do not', async () => {
    const server = await role('Server', 1_600, 2_000);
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
    const mia = await loginAs(ctx.app, 'mia@alpha.test', 'member-password-1');
    await ok(
      plan(
        { membershipId: sam, jobRoleId: server, startsAt: at(MON, 16), endsAt: at(MON, 22) },
        mia,
      ),
      201,
    );
    await owners.db
      .update(schema.roles)
      .set({ permissions: sql`array_remove(${schema.roles.permissions}, 'staff:schedule')` })
      .where(and(eq(schema.roles.orgId, ORG_A.ids.org), eq(schema.roles.key, 'manager')));
    const looking = await loginAs(ctx.app, 'mia@alpha.test', 'member-password-1');
    expect((await week(MON, looking)).canEdit).toBe(false);
    await fails(
      plan(
        { membershipId: sam, jobRoleId: server, startsAt: at(MON, 1), endsAt: at(MON, 3) },
        looking,
      ),
      403,
    );
    await fails(api('GET', `/locations/${loc}/rota`, await staffToken()), 403);
    const bravo = await loginAs(ctx.app, ORG_B.ownerEmail);
    const r = await api('GET', `/locations/${loc}/rota`, bravo);
    expect([403, 404]).toContain(r.statusCode);
  });

  it("costs the rota at job roles' standard rates for planners without payroll:run, so no rate can be worked out", async () => {
    // Sam earns $20.00 as a server; the role's standard rate is $16.00.
    const server = await role('Server', 1_600, 2_000);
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
    const mia = await loginAs(ctx.app, 'mia@alpha.test', 'member-password-1');
    const sams = (body: Record<string, unknown>) =>
      plan({ membershipId: sam, jobRoleId: server, ...body }, mia);
    // One person's shift alone: the total covers only Sam.
    await ok(sams({ startsAt: at(MON, 16), endsAt: at(MON, 24) }), 201);
    const theirs = await week(MON, mia);
    expect(theirs.totals).toMatchObject({ costMinor: 12_800, costBasis: 'standard_rates' });
    // Payroll sees the cost at Sam's own rate.
    expect((await week(MON, owner)).totals).toMatchObject({
      costMinor: 16_000,
      costBasis: 'pay_rates',
    });
    // Adding a shift moves the planner's total by the standard rate, not Sam's: 4 h at $16.00.
    const more = await ok(
      sams({ startsAt: at(addDays(MON, 1), 16), endsAt: at(addDays(MON, 1), 20) }),
      201,
    );
    const after = await week(MON, mia);
    expect(after.totals.costMinor - theirs.totals.costMinor).toBe(6_400);
    // Overtime too: 40 more hours put Sam into overtime, at 1.5x the standard rate.
    for (const d of [2, 3, 4, 5])
      await ok(sams({ startsAt: at(addDays(MON, d), 14), endsAt: at(addDays(MON, d), 24) }), 201);
    const ot = await week(MON, mia);
    expect(ot.totals.overtimeSeconds).toBe(12 * H);
    expect(ot.totals.costMinor).toBe(1_600 * 40 + 2_400 * 12);
    // Removing the shift again gives the standard rate back, never Sam's.
    await ok(api('DELETE', `/rota-shifts/${more.id}`, mia), 204);
    expect(ot.totals.costMinor - (await week(MON, mia)).totals.costMinor).toBe(2_400 * 4);
    // Nothing in what the planner gets mentions a rate, nor gives Sam's.
    const plannerView = await week(MON, mia);
    expect(JSON.stringify(plannerView)).not.toContain('rateMinor');
    // Compare numbers, not text: a random id can contain the digits "2000".
    const numbers: number[] = [];
    JSON.stringify(plannerView, (_key, value: unknown) => {
      if (typeof value === 'number') numbers.push(value);
      return value;
    });
    expect(numbers).not.toContain(2_000);
    expect(numbers).not.toContain(3_000);
    // Labour % is worked out from the same standard-rate cost.
    expect(ot.labourPpm).toBeNull();
  });

  it("shows the location's own labour target, 30% until it sets one", async () => {
    expect((await week()).targetPpm).toBe(300_000);
    const settings = {
      state: 'NY',
      workweekStart: 1,
      overtimeRule: 'weekly40',
      roundingMinutes: 0,
      autoBreakMinutes: null,
      autoBreakAfterMinutes: null,
    };
    const put = (body: Record<string, unknown>) =>
      api('PUT', `/locations/${loc}/labour-settings`, owner, { ...settings, ...body });
    // Saving the other rules alone keeps the default.
    expect((await ok(put({}))).labourTargetPpm).toBe(300_000);
    expect((await ok(put({ labourTargetPpm: 285_000 }))).labourTargetPpm).toBe(285_000);
    expect((await week()).targetPpm).toBe(285_000);
    // Left out on a later save: unchanged.
    expect((await ok(put({ roundingMinutes: 15 }))).labourTargetPpm).toBe(285_000);
    await fails(put({ labourTargetPpm: 0 }), 400);
    await fails(put({ labourTargetPpm: 1_000_001 }), 400);
    expect((await week()).targetPpm).toBe(285_000);
  });

  it("shows staff their published shifts on the terminal's clock, and the rota beside the timesheet", async () => {
    const server = await role('Server', 1_600, 2_000);
    const staff = await staffToken();
    const clock = await ok(api('GET', '/terminal/clock', staff));
    const today = clock.tradingDay as string;
    expect(clock.week).toEqual([]);
    const s = await ok(
      plan({
        membershipId: sam,
        jobRoleId: server,
        startsAt: at(today, 15),
        endsAt: at(today, 23),
        breakMinutes: 30,
      }),
      201,
    );
    // Not published yet: not on the terminal.
    expect((await ok(api('GET', '/terminal/clock', staff))).week).toEqual([]);
    await ok(api('POST', `/locations/${loc}/rota/publish`, owner, { week: today }));
    const after = await ok(api('GET', '/terminal/clock', staff));
    expect(after.week).toEqual([
      {
        id: s.id,
        tradingDay: today,
        startsAt: at(today, 15),
        endsAt: at(today, 23),
        breakMinutes: 30,
        jobRoleName: 'Server',
      },
    ]);
    expect(JSON.stringify(after)).not.toContain('rate');

    // Timesheet: 7.5 h planned, beside the hours clocked.
    const period = await ok(
      api('POST', `/businesses/${biz}/pay-periods`, owner, {
        startsOn: addDays(today, -3),
        endsOn: addDays(today, 3),
        payDate: addDays(today, 7),
      }),
      201,
    );
    await owners.db.insert(schema.timeEntries).values({
      orgId: ORG_A.ids.org,
      businessId: biz,
      locationId: loc,
      membershipId: sam,
      jobRoleId: server,
      tradingDay: today,
      clockedInAt: new Date(at(today, 15)),
      clockedOutAt: new Date(at(today, 21)),
      source: 'terminal',
    });
    const sheet = await ok(api('GET', `/locations/${loc}/timesheets?periodId=${period.id}`, owner));
    expect(sheet.totals.rotaSeconds).toBe(7.5 * H);
    expect(sheet.rows[0]).toMatchObject({
      membershipId: sam,
      rotaSeconds: 7.5 * H,
      workedSeconds: 6 * H,
    });
  });

  it('forecasts sales from the same week last year and gives labour as a share of them', async () => {
    const server = await role('Server', 1_600, 2_000);
    const tax = await ok(
      api('POST', `/businesses/${biz}/tax-categories`, owner, { name: 'Sales tax', ratePpm: 0 }),
      201,
    );
    const cat = await ok(
      api('POST', `/businesses/${biz}/menu-categories`, owner, { name: 'Food' }),
      201,
    );
    const item = await ok(
      api('POST', `/businesses/${biz}/menu-items`, owner, {
        categoryId: cat.id,
        taxCategoryId: tax.id,
        name: 'Feast',
        basePriceMinor: 50_000,
        modifierGroupIds: [],
      }),
      201,
    );
    const staff = await staffToken();
    let order = await ok(
      api('POST', '/orders', staff, { locationId: loc, type: 'takeaway', covers: 1 }),
      201,
    );
    order = await ok(
      api('POST', `/orders/${order.id}/lines`, staff, { course: 1, menuItemId: item.id }),
      201,
    );
    order = (await ok(api('POST', `/orders/${order.id}/send`, staff, { version: order.version })))
      .order;
    const paid = await ok(
      api('POST', `/orders/${order.id}/payments`, staff, {
        method: 'card',
        amountMinor: order.totalMinor,
      }),
      201,
    );
    // A year on (52 weeks), this sale is "the same week last year".
    const later = addDays(paid.order.tradingDay, 364);
    await ok(
      plan({
        membershipId: sam,
        jobRoleId: server,
        startsAt: at(later, 15),
        endsAt: at(later, 20),
      }),
      201,
    );
    const w = await week(later);
    expect(w.forecast).toEqual({ salesMinor: 50_000, basis: 'last_year' });
    expect(w.totals.costMinor).toBe(10_000);
    expect(w.labourPpm).toBe(200_000);
  });
});
