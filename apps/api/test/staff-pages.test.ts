import { schema } from '@tably/db/pg';
import { tradingDay } from '@tably/domain';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../src/db';
import { addDays } from '../src/routes/rota';
import {
  afternoonAt,
  bearer,
  createTestApp,
  loginAs,
  ORG_A,
  ORG_B,
  resetDatabase,
  STAFF_PIN,
} from './helpers';

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
const owners = createDb(process.env.DATABASE_OWNER_URL!);
const { org, business: biz, location: loc, staffMembership: sam } = ORG_A.ids;
const PASSWORD = 'member-password-1';

beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
  await owners.pool.end();
});
beforeEach(async () => {
  await resetDatabase();
  // These tests go minutes and hours back from now, and must stay in one trading day whenever they run.
  await afternoonAt(owners.db, loc);
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
});

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT';
const api = (method: Method, url: string, token: string, payload?: unknown) =>
  ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: bearer(token),
    payload: payload as never,
  });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function ok<T = any>(res: ReturnType<typeof api>, status = 200): Promise<T> {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
}

async function pinLogin(membershipId: string, pin = STAFF_PIN) {
  const r = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId, pin },
  });
  expect(r.statusCode, r.body).toBe(200);
  return r.json().accessToken as string;
}

describe('staff pages (Part A)', () => {
  it('enforces staff:manage, location scope (404 out-of-scope), and section permissions', async () => {
    const loc2 = (
      await ok(
        api('POST', '/locations', owner, {
          businessId: biz,
          name: 'Second Venue',
          timezone: 'America/New_York',
        }),
        201,
      )
    ).id as string;

    // Custom role with ONLY staff:manage (no payroll:run, no staff:schedule, no reports:read, no payments:take, no pos:use, no shifts:manage)
    const hrRole = await ok(
      api('POST', '/roles', owner, {
        name: 'HR Assistant',
        copyOf: 'staff',
        permissions: ['staff:manage'],
      }),
      201,
    );
    await ok(
      api('POST', '/staff', owner, {
        displayName: 'Holly HR',
        roleKey: hrRole.key,
        locationId: loc,
        email: 'holly@alpha.test',
        password: PASSWORD,
      }),
      201,
    );
    const hollyToken = await loginAs(ctx.app, 'holly@alpha.test', PASSWORD);

    // Non-staff:manage roles get 403
    const bookkeeper = await ok(
      api('POST', '/staff', owner, {
        displayName: 'Bea Books',
        roleKey: 'bookkeeper',
        email: 'bea@alpha.test',
        password: PASSWORD,
      }),
      201,
    );
    const beaToken = await loginAs(ctx.app, 'bea@alpha.test', PASSWORD);
    expect((await api('GET', '/staff/overview', beaToken)).statusCode).toBe(403);
    expect((await api('GET', `/staff/${sam}`, beaToken)).statusCode).toBe(403);
    expect(bookkeeper.membershipId).toBeTruthy();

    // Staff at loc2 + Org B member answer 404 to Holly (scoped to loc)
    const bobLoc2 = await ok(
      api('POST', '/staff', owner, {
        displayName: 'Bob Loc2',
        roleKey: 'staff',
        locationId: loc2,
        pin: '5555',
      }),
      201,
    );
    expect((await api('GET', `/staff/${bobLoc2.membershipId}`, hollyToken)).statusCode).toBe(404);
    expect((await api('GET', `/staff/${ORG_B.ids.staffMembership}`, hollyToken)).statusCode).toBe(
      404,
    );

    // Owner sees everything and can manage Sam; Holly sees Sam, cannot manage Owner/Manager, and sees no pay/rota/sales
    const policy = await ok(
      api('POST', `/businesses/${biz}/leave-policies`, owner, {
        name: 'PTO',
        kind: 'pto',
        trackedBy: 'tably',
        yearlyGrantSeconds: 40 * 3600,
      }),
      201,
    );
    expect(policy.id).toBeTruthy();

    const ownerOverview = await ok(api('GET', `/staff/overview?locationId=${loc}`, owner));
    expect(ownerOverview.canSeePay).toBe(true);
    expect(ownerOverview.canSeeRota).toBe(true);

    const hollyOverview = await ok(api('GET', `/staff/overview?locationId=${loc}`, hollyToken));
    expect(hollyOverview.canSeePay).toBe(false);
    expect(hollyOverview.canSeeRota).toBe(false);
    expect(hollyOverview.tiles.openShiftsThisWeek).toBeNull();
    expect(hollyOverview.tiles.notInYet).toBeNull();

    const hollySam = await ok(api('GET', `/staff/${sam}`, hollyToken));
    expect(hollySam.pay).toBeNull();
    expect(hollySam.profile).toBeNull();
    expect(hollySam.week.canSeeRota).toBe(false);
    expect(hollySam.week.canSeeSales).toBe(false);
    expect(hollySam.week.orders).toBeNull();
    expect(hollySam.week.tips).toBeNull();
    expect(hollySam.week.attendance).toBeNull();
    expect(hollySam.week.hours.plannedSeconds).toBeNull();
    // Leave balances follow GET /locations/:id/leave (staff:manage sees them!)
    expect(hollySam.leave.balances).toHaveLength(1);
    expect(hollySam.leave.balances[0].name).toBe('PTO');

    // Holly cannot manage Mia Manager (role has permissions beyond Holly's)
    const hollyManager = await ok(api('GET', `/staff/${ORG_A.manager!.membershipId}`, hollyToken));
    expect(hollyManager.member.canManage).toBe(false);
  });

  it('computes status, late (> 5 min), published-only shifts, inactive exclusion, and Relay behind', async () => {
    const serverRole = await ok(
      api('POST', `/businesses/${biz}/job-roles`, owner, {
        name: 'Server',
        defaultRateMinor: 1500,
      }),
      201,
    );
    await ok(
      api('POST', `/businesses/${biz}/staff/${sam}/rates`, owner, {
        jobRoleId: serverRole.id,
        rateMinor: 1500,
        validFrom: '2026-01-01',
      }),
      201,
    );
    const inactivePerson = await ok(
      api('POST', '/staff', owner, {
        displayName: 'Ian Inactive',
        roleKey: 'staff',
        locationId: loc,
        pin: '3333',
      }),
      201,
    );
    await ok(
      api('PATCH', `/staff/${inactivePerson.membershipId}`, owner, { isActive: false }),
      200,
    );

    const latePerson = await ok(
      api('POST', '/staff', owner, {
        displayName: 'Lola Late',
        roleKey: 'staff',
        locationId: loc,
        pin: '4444',
      }),
      201,
    );

    const { db } = owners;
    const [locRow] = await db.select().from(schema.locations).where(eq(schema.locations.id, loc));
    const now = new Date();
    const today = tradingDay(now, locRow!.timezone, locRow!.dayRolloverHour);
    const shiftStart = new Date(now.getTime() - 20 * 60_000); // 20 min ago
    const shiftEnd = new Date(now.getTime() + 4 * 3600_000);

    // Unpublished shift for Lola: must NOT mark her not_in_yet or late
    const unpub = await ok(
      api('POST', `/locations/${loc}/rota-shifts`, owner, {
        membershipId: latePerson.membershipId,
        jobRoleId: serverRole.id,
        tradingDay: today,
        startsAt: shiftStart.toISOString(),
        endsAt: shiftEnd.toISOString(),
        breakMinutes: 0,
      }),
      201,
    );
    expect(unpub.id).toBeTruthy();

    let ov = await ok(api('GET', `/staff/overview?locationId=${loc}`, owner));
    // Active people = Owner, Mia Manager, Sam Alpha, Lola Late (4); Ian Inactive excluded from totalStaff
    expect(ov.tiles.totalStaff).toBe(4);
    expect(
      ov.staff.find((s: { membershipId: string }) => s.membershipId === inactivePerson.membershipId)
        .isActive,
    ).toBe(false);
    expect(
      ov.staff.find((s: { membershipId: string }) => s.membershipId === latePerson.membershipId)
        .status,
    ).toBe('off_duty');

    // Publish the shift -> Lola becomes not_in_yet with ~20 min late
    await ok(api('POST', `/locations/${loc}/rota/publish`, owner, { week: today }), 200);
    ov = await ok(api('GET', `/staff/overview?locationId=${loc}`, owner));
    const lolaRow = ov.staff.find(
      (s: { membershipId: string }) => s.membershipId === latePerson.membershipId,
    );
    expect(lolaRow.status).toBe('not_in_yet');
    expect(lolaRow.lateMinutes).toBeGreaterThanOrEqual(19);

    // Sam clocks in and takes a break -> on_break, counted in onShiftNow
    const samToken = await pinLogin(sam);
    await ok(api('POST', '/terminal/clock-in', samToken, { jobRoleId: serverRole.id }), 201);
    await ok(api('POST', '/terminal/break-start', samToken, { paid: false }), 200);
    ov = await ok(api('GET', `/staff/overview?locationId=${loc}`, owner));
    expect(ov.tiles.onShiftNow).toBe(1);
    expect(ov.tiles.onBreak).toBe(1);
    expect(ov.staff.find((s: { membershipId: string }) => s.membershipId === sam).status).toBe(
      'on_break',
    );

    // Simulate a behind Relay at this location -> nobody is not_in_yet or late for missing clock-in
    const staleAt = new Date(now.getTime() - 10 * 60_000);
    await db.insert(schema.devices).values({
      orgId: org,
      businessId: biz,
      locationId: loc,
      kind: 'relay',
      name: 'Venue Relay',
      tokenHash: 'relay-hash-behind-test',
      lastSeenAt: staleAt,
    });

    ov = await ok(api('GET', `/staff/overview?locationId=${loc}`, owner));
    expect(ov.behindRelays).toHaveLength(1);
    expect(ov.behindRelays[0].locationId).toBe(loc);
    expect(ov.behindRelays[0].since).toBe(staleAt.toISOString());
    const lolaBehind = ov.staff.find(
      (s: { membershipId: string }) => s.membershipId === latePerson.membershipId,
    );
    expect(lolaBehind.status).toBe('off_duty');
    expect(lolaBehind.lateMinutes).toBeNull();

    const lolaDetails = await ok(api('GET', `/staff/${latePerson.membershipId}`, owner));
    expect(lolaDetails.relayBehind).toEqual({ since: staleAt.toISOString() });
    expect(lolaDetails.member.status).toBe('off_duty');
    expect(lolaDetails.member.lateMinutes).toBeNull();
  });

  it('the job somebody does by default comes first, here and on their page', async () => {
    const names = ['Bartender', 'Server'];
    const ids: string[] = [];
    for (const name of names)
      ids.push(
        (
          await ok(
            api('POST', `/businesses/${biz}/job-roles`, owner, { name, defaultRateMinor: 1_400 }),
            201,
          )
        ).id,
      );
    for (const jobRoleId of ids)
      await ok(
        api('POST', `/businesses/${biz}/staff/${sam}/rates`, owner, {
          jobRoleId,
          rateMinor: 1_400,
          validFrom: '2026-01-01',
        }),
        201,
      );
    const jobsOf = async (defaultJobRoleId: string | null) => {
      await ok(
        api('PUT', `/businesses/${biz}/staff/${sam}/profile`, owner, {
          employmentType: 'hourly',
          exempt: false,
          salaryMinor: null,
          homeLocationId: loc,
          defaultJobRoleId,
          startedOn: null,
          endedOn: null,
          payrollId: null,
        }),
      );
      const list = await ok(api('GET', `/staff/overview?locationId=${loc}`, owner));
      const row = list.staff.find((s: { membershipId: string }) => s.membershipId === sam);
      const page = await ok(api('GET', `/staff/${sam}`, owner));
      return [row.jobRoles.map((r: { name: string }) => r.name), page.jobRoleNames];
    };
    expect(await jobsOf(ids[1]!)).toEqual([
      ['Server', 'Bartender'],
      ['Server', 'Bartender'],
    ]);
    expect(await jobsOf(null)).toEqual([names, names]);
  });

  it('matches salesByStaff when names are unique, separates same-named people, and matches timesheet hours', async () => {
    // Create two staff members with the exact same displayName ("Alex Same")
    const alex1 = await ok(
      api('POST', '/staff', owner, {
        displayName: 'Alex Same',
        roleKey: 'staff',
        locationId: loc,
        pin: '1111',
      }),
      201,
    );
    const alex2 = await ok(
      api('POST', '/staff', owner, {
        displayName: 'Alex Same',
        roleKey: 'staff',
        locationId: loc,
        pin: '2222',
      }),
      201,
    );

    const cat = await ok(
      api('POST', `/businesses/${biz}/menu-categories`, owner, { name: 'Mains' }),
      201,
    );
    const tax = await ok(
      api('POST', `/businesses/${biz}/tax-categories`, owner, { name: 'Tax', ratePpm: 80_000 }),
      201,
    );
    const pasta = await ok(
      api('POST', `/businesses/${biz}/menu-items`, owner, {
        categoryId: cat.id,
        taxCategoryId: tax.id,
        name: 'Pasta',
        basePriceMinor: 2_000,
      }),
      201,
    );

    const t1 = await pinLogin(alex1.membershipId, '1111');
    const t2 = await pinLogin(alex2.membershipId, '2222');

    // Alex 1 opens 1 order ($20.00 + tax, $3.00 tip); Alex 2 opens 1 order ($40.00 + tax, $5.00 tip)
    const payOrder = async (token: string, qty: number, tipMinor: number) => {
      const o = await ok(
        api('POST', '/orders', token, { locationId: loc, type: 'takeaway', covers: 1 }),
        201,
      );
      const added = await ok(
        api('POST', `/orders/${o.id}/lines`, token, { menuItemId: pasta.id, quantity: qty }),
        201,
      );
      const sent = await ok(
        api('POST', `/orders/${o.id}/send`, token, { version: added.version }),
        200,
      );
      await ok(
        api('POST', `/orders/${o.id}/payments`, token, {
          method: 'card',
          amountMinor: sent.order.balanceMinor,
          tipMinor,
          reference: 'AUTH1',
        }),
        201,
      );
      return o.id as string;
    };

    await payOrder(t1, 1, 300);
    await payOrder(t2, 2, 500);

    // Sam opens 1 order with unique name, takes $2.50 tip, and clocks time (2h for non-zero timesheet parity)
    const samToken = await pinLogin(sam);
    const samOrderId = await payOrder(samToken, 1, 250);
    const ci = await ok(api('POST', '/terminal/clock-in', samToken, { jobRoleId: null }), 201);
    const co = await ok(api('POST', '/terminal/clock-out', samToken, {}), 200);
    const entry = co.today.find((e: { entryId: string }) => e.entryId === ci.open.entryId);
    const twoHoursEarlier = new Date(Date.parse(entry.clockedOutAt) - 2 * 3600_000).toISOString();
    await ok(
      api('POST', `/time-entries/${ci.open.entryId}/changes`, owner, {
        kind: 'correct',
        clockedInAt: twoHoursEarlier,
        clockedOutAt: entry.clockedOutAt,
        reason: 'Missed early clock-in',
      }),
      201,
    );

    const d1 = await ok(api('GET', `/staff/${alex1.membershipId}`, owner));
    const d2 = await ok(api('GET', `/staff/${alex2.membershipId}`, owner));
    const dSam = await ok(api('GET', `/staff/${sam}`, owner));

    // Separate by membershipId even though displayName is identical
    expect(d1.week.orders).toEqual({ count: 1, netMinor: 2_000 });
    expect(d1.week.tips).toEqual({ amountMinor: 300, paymentCount: 1 });
    expect(d2.week.orders).toEqual({ count: 1, netMinor: 4_000 });
    expect(d2.week.tips).toEqual({ amountMinor: 500, paymentCount: 1 });

    // Matches salesByStaff when name is unique
    const report = await ok(
      api(
        'GET',
        `/businesses/${biz}/sales-staff?locationId=${loc}&from=${dSam.week.start}&to=${dSam.week.end}`,
        owner,
      ),
    );
    const samReport = report.staff.find((s: { name: string }) => s.name === ORG_A.staffName);
    expect(dSam.week.orders).toEqual({ count: samReport.orders, netMinor: samReport.netMinor });
    expect(dSam.week.tips.amountMinor).toBe(samReport.tipsMinor);

    // Combined Alex Same in salesByStaff equals d1 + d2
    const alexReport = report.staff.find((s: { name: string }) => s.name === 'Alex Same');
    expect(alexReport.orders).toBe(2);
    expect(alexReport.netMinor).toBe(6_000);
    expect(alexReport.tipsMinor).toBe(800);

    // Recent activity has id-bearing records only (no kitchen sends, voids, or discounts)
    expect(
      dSam.recentActivity.some(
        (a: { kind: string; orderId: string | null }) =>
          a.kind === 'order_opened' && a.orderId === samOrderId,
      ),
    ).toBe(true);
    expect(dSam.recentActivity.some((a: { kind: string }) => a.kind === 'payment')).toBe(true);
    expect(dSam.recentActivity.some((a: { kind: string }) => a.kind === 'clock_in')).toBe(true);
    expect(dSam.recentActivity.some((a: { kind: string }) => a.kind === 'clock_out')).toBe(true);
    expect(
      dSam.recentActivity.every(
        (a: { text: string }) => !/Sent .* to the kitchen|Voided|off #/i.test(a.text),
      ),
    ).toBe(true);

    // Check parity with timesheet hours
    const period = await ok(
      api('POST', `/businesses/${biz}/pay-periods`, owner, {
        startsOn: dSam.week.start,
        endsOn: dSam.week.end,
        payDate: addDays(dSam.week.end, 5),
      }),
      201,
    );
    const sheet = await ok(
      api('GET', `/locations/${loc}/timesheets/${sam}?periodId=${period.id}`, owner),
    );
    expect(dSam.week.hours.workedSeconds).toBeGreaterThan(7000);
    expect(dSam.week.hours.workedSeconds).toBe(sheet.row.workedSeconds);
  });

  it('resolves all-locations member location: selected, homeLocationId, or prompts to choose', async () => {
    const loc2 = (
      await ok(
        api('POST', '/locations', owner, {
          businessId: biz,
          name: 'Second Venue',
          timezone: 'America/New_York',
        }),
        201,
      )
    ).id as string;

    const allMember = await ok(
      api('POST', '/staff', owner, {
        displayName: 'Allie Global',
        roleKey: 'manager',
        locationId: null,
        email: 'allie@alpha.test',
        password: PASSWORD,
      }),
      201,
    );

    // No locationId and no homeLocationId -> location is null, locationChoices lists both
    const noPick = await ok(api('GET', `/staff/${allMember.membershipId}`, owner));
    expect(noPick.location).toBeNull();
    expect(noPick.locationChoices).toHaveLength(2);

    // Explicit ?locationId= -> resolves to that location
    const picked = await ok(
      api('GET', `/staff/${allMember.membershipId}?locationId=${loc2}`, owner),
    );
    expect(picked.location.id).toBe(loc2);
    expect(picked.location.name).toBe('Second Venue');

    // Set homeLocationId -> resolves to homeLocationId when no ?locationId= is given
    await ok(
      api('PUT', `/businesses/${biz}/staff/${allMember.membershipId}/profile`, owner, {
        employmentType: 'hourly',
        exempt: false,
        salaryMinor: null,
        homeLocationId: loc,
        defaultJobRoleId: null,
        startedOn: null,
        endedOn: null,
        payrollId: null,
      }),
      200,
    );
    const withHome = await ok(api('GET', `/staff/${allMember.membershipId}`, owner));
    expect(withHome.location.id).toBe(loc);
    expect(withHome.location.name).toBe(ORG_A.locationName);
  });

  it('flags < 8h rest from the latest earlier entry (including pre-week) and open earlier-day warnings', async () => {
    const { db } = owners;
    const [locRow] = await db.select().from(schema.locations).where(eq(schema.locations.id, loc));
    const now = new Date();
    const today = tradingDay(now, locRow!.timezone, locRow!.dayRolloverHour);
    // Anchor workweekStart 3 days before today so weekStart, weekStart+1, and today-1 are all in the past within this week.
    const anchorDay = new Date(`${addDays(today, -3)}T12:00:00Z`).getUTCDay();
    const curSettings = await ok(api('GET', `/locations/${loc}/labour-settings`, owner));
    await ok(
      api('PUT', `/locations/${loc}/labour-settings`, owner, {
        state: curSettings.state,
        workweekStart: anchorDay,
        overtimeRule: curSettings.overtimeRule,
        roundingMinutes: curSettings.roundingMinutes,
        autoBreakMinutes: curSettings.autoBreakMinutes,
        autoBreakAfterMinutes: curSettings.autoBreakAfterMinutes,
      }),
      200,
    );
    const detailsSetup = await ok(api('GET', `/staff/${sam}`, owner));
    const weekStart = detailsSetup.week.start as string;

    const at = (baseDay: string, hoursOffset: number) =>
      new Date(Date.parse(`${baseDay}T12:00:00Z`) + hoursOffset * 3600_000);
    const insertEntry = async (
      membershipId: string,
      day: string,
      inOffset: number,
      outOffset: number | null,
    ) => {
      await db.insert(schema.timeEntries).values({
        orgId: ORG_A.ids.org,
        businessId: biz,
        locationId: loc,
        membershipId,
        tradingDay: day,
        clockedInAt: at(day, inOffset),
        clockedOutAt: outOffset === null ? null : at(day, outOffset),
        source: 'terminal',
      });
    };

    // Pre-week entry (day -1) ends 4h before day0 starts -> flags short rest on weekStart (day0)
    const preWeek = addDays(weekStart, -1);
    const day0 = weekStart;
    const day1 = addDays(weekStart, 1);
    const day2 = addDays(weekStart, 2); // yesterday (open > 16h)

    await insertEntry(sam, preWeek, 0, 8); // 12:00Z..20:00Z
    await insertEntry(sam, day0, -12, -8); // 00:00Z..04:00Z (4h rest after preWeek)
    await insertEntry(sam, day1, -4, 2); // 08:00Z..14:00Z (28h rest)
    await insertEntry(sam, day1, 5, 8); // 17:00Z..20:00Z (3h rest after day1's first shift; 37h after day0!)
    await insertEntry(sam, day2, -2, null); // open since yesterday 10:00Z (> 16h ago)

    const dSam = await ok(api('GET', `/staff/${sam}`, owner));
    const r0 = dSam.week.days.find((d: { day: string }) => d.day === day0);
    const r1 = dSam.week.days.find((d: { day: string }) => d.day === day1);
    const r2 = dSam.week.days.find((d: { day: string }) => d.day === day2);

    expect(r0.clocked.checks).toContain('Less than 8 hours since the last shift');
    expect(r1.clocked.checks).toContain('Less than 8 hours since the last shift');
    expect(r2.clocked.checks).toContain('Still clocked in after 16 hours');
    expect(dSam.member.status).toBe('on_shift');
    expect(dSam.member.checks).toContain('Still clocked in after 16 hours');
    expect(dSam.member.checks).toContain('No break in a long shift');

    // Also verify an open entry from BEFORE weekStart still surfaces warnings on member.checks
    const olderPerson = await ok(
      api('POST', '/staff', owner, {
        displayName: 'Old Open',
        roleKey: 'staff',
        locationId: loc,
        pin: '6666',
      }),
      201,
    );
    await insertEntry(olderPerson.membershipId, addDays(weekStart, -3), 0, null);
    const dOlder = await ok(api('GET', `/staff/${olderPerson.membershipId}`, owner));
    expect(dOlder.member.status).toBe('on_shift');
    expect(dOlder.member.checks).toContain('Still clocked in after 16 hours');
  });
});
