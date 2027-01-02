import { schema } from '@tably/db/pg';
import { newId } from '@tably/domain';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../src/db';
import {
  afternoonAt,
  bearer,
  createTestApp,
  loginAs,
  MANAGER_PIN,
  ORG_A,
  ORG_B,
  resetDatabase,
  STAFF_PIN,
  tradingDayAt,
} from './helpers';

/** Who may open HQ's Staff list and Staff details, and who sees pay and personal details there: the API decides. */
let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
const owners = createDb(process.env.DATABASE_OWNER_URL!);
const { org, business: biz, location: loc, staffMembership: sam, ownerMembership } = ORG_A.ids;
const mia = ORG_A.manager!.membershipId;
const PASSWORD = 'member-password-1';

/** What only the payroll people may read. Odd enough to be found anywhere in an answer. */
const PAY = { rate: 1537, salary: 6_123_400, payrollId: 'PR-778899', startedOn: '2021-02-03' };
const GUEST = { name: 'Lucia Guestname', phone: '+1 555 010 7788', address: '99 Secret Lane' };

beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
  await owners.pool.end();
});
beforeEach(async () => {
  await resetDatabase();
  await afternoonAt(owners.db, loc);
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
});

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT';
const api = (method: Method, url: string, token?: string, payload?: unknown) =>
  ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: token ? bearer(token) : {},
    payload: payload as never,
  });
const status = async (url: string, token?: string) => (await api('GET', url, token)).statusCode;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function ok<T = any>(res: ReturnType<typeof api>, code = 200): Promise<T> {
  const r = await res;
  expect(r.statusCode, r.body).toBe(code);
  return r.json();
}

async function pinLogin(membershipId: string, pin: string) {
  const r = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId, pin },
  });
  expect(r.statusCode, r.body).toBe(200);
  return r.json().accessToken as string;
}

/** Somebody who signs in to HQ with this role at this place (`null`: all locations). */
async function person(name: string, roleKey: string, locationId: string | null) {
  const email = `${name.toLowerCase()}@alpha.test`;
  const { membershipId } = await ok(
    api('POST', '/staff', owner, {
      displayName: name,
      roleKey,
      locationId,
      email,
      password: PASSWORD,
    }),
    201,
  );
  return { membershipId: membershipId as string, token: await loginAs(ctx.app, email, PASSWORD) };
}

/** A role of the business's own with exactly these permissions (and what they need). */
async function role(name: string, permissions: string[]) {
  return (await ok(api('POST', '/roles', owner, { name, copyOf: 'staff', permissions }), 201))
    .key as string;
}

const place = async (name: string, businessId = biz) =>
  (
    await ok(
      api('POST', '/locations', owner, { businessId, name, timezone: 'America/New_York' }),
      201,
    )
  ).id as string;

const waiter = async (name: string, locationId: string) =>
  (
    await ok(
      api('POST', '/staff', owner, {
        displayName: name,
        roleKey: 'staff',
        locationId,
        pin: '5555',
      }),
      201,
    )
  ).membershipId as string;

/** Sam with a job role, a rate, a start date and a payroll id; Mia on a salary. */
async function payDetails() {
  const server = await ok(
    api('POST', `/businesses/${biz}/job-roles`, owner, { name: 'Server', defaultRateMinor: 1400 }),
    201,
  );
  await ok(
    api('POST', `/businesses/${biz}/staff/${sam}/rates`, owner, {
      jobRoleId: server.id,
      rateMinor: PAY.rate,
      validFrom: '2026-01-01',
    }),
    201,
  );
  const profile = {
    exempt: false,
    homeLocationId: loc,
    defaultJobRoleId: server.id,
    startedOn: PAY.startedOn,
    endedOn: null,
    payrollId: PAY.payrollId,
  };
  await ok(
    api('PUT', `/businesses/${biz}/staff/${sam}/profile`, owner, {
      ...profile,
      employmentType: 'hourly',
      salaryMinor: null,
    }),
  );
  await ok(
    api('PUT', `/businesses/${biz}/staff/${mia}/profile`, owner, {
      ...profile,
      employmentType: 'salaried',
      salaryMinor: PAY.salary,
    }),
  );
  return server.id as string;
}

/** Everything both pages say about Sam and Mia, as text. */
async function everything(token: string) {
  const answers = await Promise.all([
    api('GET', '/staff/overview', token),
    api('GET', `/staff/overview?locationId=${loc}`, token),
    api('GET', `/staff/${sam}`, token),
    api('GET', `/staff/${mia}`, token),
  ]);
  for (const a of answers) expect(a.statusCode, a.body).toBe(200);
  return answers.map((a) => a.body).join('\n');
}

describe('who may open the staff pages', () => {
  it('needs a sign-in to HQ: nobody without one, and no PIN session of a tablet, also a manager’s', async () => {
    const pin = await pinLogin(mia, MANAGER_PIN);
    for (const url of ['/staff/overview', `/staff/overview?locationId=${loc}`, `/staff/${sam}`]) {
      expect(await status(url), url).toBe(401);
      expect(await status(url, pin), url).toBe(403);
    }
  });

  it('needs staff:manage: every other role is refused both, also about themself', async () => {
    const roles = await owners.db
      .select()
      .from(schema.roles)
      .where(eq(schema.roles.orgId, ORG_A.ids.org));
    const seen: Record<string, number[]> = {};
    for (const r of roles) {
      const allPlaces = !['manager', 'staff'].includes(r.key);
      const who = await person(`R${r.key.replace('_', '')}`, r.key, allPlaces ? null : loc);
      seen[r.key] = [
        await status('/staff/overview', who.token),
        await status(`/staff/${sam}`, who.token),
        await status(`/staff/${who.membershipId}`, who.token),
      ];
      const may = r.permissions.includes('staff:manage') ? 200 : 403;
      expect(seen[r.key], r.key).toEqual([may, may, may]);
    }
    expect(Object.keys(seen).sort()).toEqual([
      'bookkeeper',
      'manager',
      'owner',
      'payroll_admin',
      'staff',
    ]);
    expect(seen.staff).toEqual([403, 403, 403]);
    expect(seen.manager).toEqual([200, 200, 200]);
  });
});

describe('whose staff they show', () => {
  it('another organisation’s staff and places do not exist, also for an owner', async () => {
    const theirs = ORG_B.ids;
    for (const id of [theirs.staffMembership, theirs.ownerMembership, newId()])
      expect(await status(`/staff/${id}`, owner), id).toBe(404);
    expect(await status(`/staff/overview?locationId=${theirs.location}`, owner)).toBe(404);
    // Somebody with all locations has those of their own organisation only.
    expect(await status(`/staff/${ownerMembership}?locationId=${theirs.location}`, owner)).toBe(
      404,
    );
    const list = await api('GET', '/staff/overview', owner);
    expect(list.body).toContain(ORG_A.staffName);
    for (const name of [ORG_B.staffName, ORG_B.ownerName, ORG_B.manager!.name, ORG_B.locationName])
      expect(list.body).not.toContain(name);
    const mine = await ok(api('GET', `/staff/${ownerMembership}`, owner));
    expect(mine.locationChoices.map((l: { id: string }) => l.id)).toEqual([loc]);
  });

  it('another business of the organisation: not to a manager here, not to somebody of this business', async () => {
    const [bistro] = await owners.db
      .insert(schema.businesses)
      .values({ orgId: org, name: 'Other Bistro' })
      .returning();
    const there = await place('Other High St', bistro!.id);
    const otto = await waiter('Otto Other', there);

    const manager = await person('Mara', 'manager', loc);
    // All of this business and nothing else: no page makes one, the access rules know them.
    const wide = await person('Wilma', 'manager', loc);
    await owners.db
      .update(schema.memberships)
      .set({ businessId: biz, locationId: null })
      .where(eq(schema.memberships.id, wide.membershipId));

    for (const [who, token] of [
      ['the manager of one location', manager.token],
      ['somebody of the whole business', wide.token],
    ] as const) {
      const list = await api('GET', '/staff/overview', token);
      expect(list.statusCode, list.body).toBe(200);
      expect(list.body, who).toContain(ORG_A.staffName);
      expect(list.body, who).not.toContain('Otto Other');
      expect(list.body, who).not.toContain('Other High St');
      expect(await status(`/staff/overview?locationId=${there}`, token), who).toBe(403);
      expect(await status(`/staff/${otto}`, token), who).toBe(404);
      expect(await status(`/staff/${otto}?locationId=${loc}`, token), who).toBe(404);
    }
    // Their own page cannot be pointed at the other business either.
    expect(await status(`/staff/${wide.membershipId}?locationId=${there}`, wide.token)).toBe(403);

    // The owner has both, and with one venue chosen sees that venue's people.
    expect(await status(`/staff/${otto}`, owner)).toBe(200);
    const here = await api('GET', `/staff/overview?locationId=${loc}`, owner);
    expect(here.body).not.toContain('Otto Other');
    const over = await api('GET', `/staff/overview?locationId=${there}`, owner);
    expect(over.body).toContain('Otto Other');
    for (const name of [ORG_A.staffName, 'Wilma']) expect(over.body).not.toContain(name);
  });

  it('a manager of one location sees its people: nobody of another one, nobody with all of them', async () => {
    const second = await place('Second Venue');
    const bob = await waiter('Bob Second', second);
    const miaHq = await person('Mara', 'manager', loc);
    const list = await ok(api('GET', '/staff/overview', miaHq.token));
    const names = list.staff.map((s: { displayName: string }) => s.displayName).sort();
    expect(names).toEqual(['Mara', ORG_A.manager!.name, ORG_A.staffName].sort());
    expect(await status(`/staff/overview?locationId=${second}`, miaHq.token)).toBe(403);
    expect(await status(`/staff/${bob}`, miaHq.token)).toBe(404);
    expect(await status(`/staff/${ownerMembership}`, miaHq.token)).toBe(404);
  });

  it('somebody who came from another location: what they do there stays there', async () => {
    const second = await place('Second Venue');
    const day = await tradingDayAt(owners.db, second);
    await owners.db.insert(schema.timeEntries).values({
      orgId: org,
      businessId: biz,
      locationId: second,
      membershipId: sam,
      tradingDay: day,
      clockedInAt: new Date(Date.now() - 3600_000),
    });
    const miaHq = await person('Mara', 'manager', loc);
    for (const url of ['/staff/overview', `/staff/overview?locationId=${loc}`]) {
      const row = (await ok(api('GET', url, miaHq.token))).staff.find(
        (s: { membershipId: string }) => s.membershipId === sam,
      );
      expect([row.status, row.clocked], url).toEqual(['off_duty', null]);
    }
    const page = await ok(api('GET', `/staff/${sam}`, miaHq.token));
    expect(page.member.status).toBe('off_duty');
    expect(page.recentActivity).toEqual([]);
    // Somebody with both locations sees that they are at work.
    const all = (await ok(api('GET', '/staff/overview', owner))).staff.find(
      (s: { membershipId: string }) => s.membershipId === sam,
    );
    expect(all.status).toBe('on_shift');
  });
});

describe('pay and personal details', () => {
  it('rates, salaries, kind of employment, start date and payroll id: payroll:run for the whole business only', async () => {
    await payDetails();
    const hr = await role('HR', ['staff:manage']);
    const payroll = await role('HR and payroll', ['staff:manage', 'payroll:run']);
    const secrets = [
      String(PAY.rate),
      String(PAY.salary),
      PAY.payrollId,
      PAY.startedOn,
      'salaried',
      'hourly',
    ];

    for (const [who, key, where] of [
      ['a manager', 'manager', loc],
      ['HR without payroll', hr, null],
      ['payroll of one location only', payroll, loc],
    ] as const) {
      const { token } = await person(`P${who.length}`, key, where);
      const text = await everything(token);
      for (const s of secrets) expect(text.includes(s), `${who} sees ${s}`).toBe(false);
      const list = await ok(api('GET', `/staff/overview?locationId=${loc}`, token));
      expect(list.canSeePay, who).toBe(false);
      const page = await ok(api('GET', `/staff/${sam}`, token));
      expect([page.pay, page.profile], who).toEqual([null, null]);
      // The name of the job is no secret: the rota and the till show it.
      expect(page.jobRoleNames, who).toEqual(['Server']);
    }

    for (const token of [owner, (await person('Paula', payroll, null)).token]) {
      const text = await everything(token);
      for (const s of secrets) expect(text.includes(s), s).toBe(true);
    }
  });

  it('planned shifts, lateness and attendance: staff:schedule, time:approve or payroll:run', async () => {
    const server = await payDetails();
    const day = await tradingDayAt(owners.db, loc);
    await ok(
      api('POST', `/locations/${loc}/rota-shifts`, owner, {
        membershipId: sam,
        jobRoleId: server,
        tradingDay: day,
        startsAt: new Date(Date.now() - 30 * 60_000).toISOString(),
        endsAt: new Date(Date.now() + 3 * 3600_000).toISOString(),
        breakMinutes: 0,
      }),
      201,
    );
    await ok(api('POST', `/locations/${loc}/rota/publish`, owner, { week: day }));
    const rowOf = async (token: string) =>
      (await ok(api('GET', `/staff/overview?locationId=${loc}`, token))).staff.find(
        (s: { membershipId: string }) => s.membershipId === sam,
      );
    const without = await person('Holly', await role('HR', ['staff:manage']), loc);
    const row = await rowOf(without.token);
    expect([row.todayShift, row.lateMinutes, row.status]).toEqual([null, null, 'off_duty']);
    const page = await ok(api('GET', `/staff/${sam}`, without.token));
    expect(page.week.days.map((d: { shift: unknown }) => d.shift)).toEqual(Array(7).fill(null));
    expect(page.week.days.every((d: { status: string }) => d.status === 'day_off')).toBe(true);
    expect([page.week.attendance, page.week.hours.plannedSeconds, page.member.lateMinutes]).toEqual(
      [null, null, null],
    );

    for (const p of ['staff:schedule', 'time:approve', 'payroll:run']) {
      const { token } = await person(
        `W${p.length}`,
        await role(`HR ${p.replace(':', ' ')}`, ['staff:manage', p]),
        loc,
      );
      const seen = await rowOf(token);
      expect(seen.status, p).toBe('not_in_yet');
      expect(seen.todayShift.jobRoleName, p).toBe('Server');
    }
  });

  it('orders, payments, amounts and the drawer: each with its own permission, and never a guest', async () => {
    const category = await ok(
      api('POST', `/businesses/${biz}/menu-categories`, owner, { name: 'Mains' }),
      201,
    );
    const tax = await ok(
      api('POST', `/businesses/${biz}/tax-categories`, owner, { name: 'Tax', ratePpm: 80_000 }),
      201,
    );
    const pasta = await ok(
      api('POST', `/businesses/${biz}/menu-items`, owner, {
        categoryId: category.id,
        taxCategoryId: tax.id,
        name: 'Pasta',
        basePriceMinor: 2_000,
      }),
      201,
    );
    const table = await ok(
      api('POST', `/locations/${loc}/tables`, owner, { name: '4', seats: 4, area: 'Room' }),
      201,
    );
    const till = await pinLogin(sam, STAFF_PIN);
    await ok(api('POST', `/locations/${loc}/shifts`, till, { openingFloatMinor: 12_345 }), 201);
    const placed = (type: string, more: object) =>
      ok(
        api('POST', '/orders/place', till, {
          id: newId(),
          locationId: loc,
          type,
          covers: 1,
          ...more,
          lines: [
            {
              id: newId(),
              menuItemId: pasta.id,
              quantity: 1,
              modifierOptionIds: [],
              unitPriceMinor: 2_000,
            },
          ],
          totalMinor: 2_160,
        }),
        201,
      );
    await placed('delivery', { delivery: GUEST });
    const dineIn = await placed('dine_in', { tableId: table.id });
    await ok(
      api('POST', `/orders/${dineIn.order?.id ?? dineIn.id}/payments`, till, {
        method: 'card',
        amountMinor: 2_160,
        tipMinor: 0,
        reference: 'AUTH1',
      }),
      201,
    );

    const page = async (name: string, permissions: string[]) => {
      const { token } = await person(
        name,
        await role(`Role ${name}`, ['staff:manage', ...permissions]),
        loc,
      );
      const r = await api('GET', `/staff/${sam}`, token);
      expect(r.statusCode, r.body).toBe(200);
      for (const secret of [...Object.values(GUEST), 'Lucia'])
        expect(r.body, `${name} sees ${secret}`).not.toContain(secret);
      const d = r.json();
      return {
        texts: d.recentActivity.map((a: { text: string }) => a.text).sort(),
        sales: [d.week.canSeeSales, d.week.orders, d.week.tips],
      };
    };

    const none = { sales: [false, null, null] };
    expect(await page('Nora', [])).toEqual({ texts: [], ...none });
    expect(await page('Dora', ['shifts:manage'])).toEqual({
      texts: ['Opened Drawer 1 with $123.45'],
      ...none,
    });
    expect(await page('Pia', ['pos:use'])).toEqual({
      texts: [
        'Opened #1 · Delivery',
        'Opened #2 · Table 4',
        'Opened Drawer 1',
        'Took a payment by card on #2 · Table 4',
      ],
      ...none,
    });
    expect(await page('Tara', ['payments:take'])).toEqual({
      texts: [
        'Opened #1 · Delivery',
        'Opened #2 · Table 4',
        'Opened Drawer 1 with $123.45',
        'Took $21.60 by card on #2 · Table 4',
      ],
      ...none,
    });
    expect((await page('Rita', ['reports:read'])).sales).toEqual([
      true,
      { count: 1, netMinor: 2_000 },
      { amountMinor: 0, paymentCount: 0 },
    ]);
  });

  it('nothing of a PIN or a password, and Manage only for somebody who may do no more than you', async () => {
    const text = await everything(owner);
    for (const secret of ['argon2', 'pinHash', 'passwordHash'])
      expect(text.includes(secret), secret).toBe(false);

    const holly = await person('Holly', await role('HR', ['staff:manage', 'pos:use']), loc);
    const can = async (id: string) =>
      (await ok(api('GET', `/staff/${id}`, holly.token))).member.canManage;
    expect(await can(mia)).toBe(false);
    // The server refuses the change too, not only the button.
    const r = await api('PATCH', `/staff/${mia}`, holly.token, { isActive: false });
    expect([r.statusCode, r.json().error.code]).toEqual([403, 'BEYOND_YOUR_ACCESS']);
  });
});
