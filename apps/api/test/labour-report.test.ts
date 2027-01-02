import { schema } from '@tably/db/pg';
import { tradingDay } from '@tably/domain';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../src/db';
import { bearer, createTestApp, loginAs, ORG_A, resetDatabase, STAFF_PIN } from './helpers';

// Phase 6 slice 8: the labour report. Sam works 8 hours as a server (standard rate $16.00, Sam's own $20.00) against a
// published 6-hour shift, one card sale is in the books, and Mia, a location manager, is salaried. Payroll sees pay
// rates and the salary; a manager sees standard rates and no salary, so nothing in the report gives Sam's pay away.

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
let today: string;
const owners = createDb(process.env.DATABASE_OWNER_URL!);
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
  await owners.pool.end();
});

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
const get = (url: string, token = owner) => ok(api('GET', url, token));
const post = (url: string, body: unknown, token = owner, status = 201) =>
  ok(api('POST', url, token, body), status);

const biz = ORG_A.ids.business;
const loc = ORG_A.ids.location;
const sam = ORG_A.ids.staffMembership;
const H = 3_600;
const addDays = (d: string, n: number) =>
  new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const pinLogin = async (membershipId: string, pin: string) =>
  (
    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/pin-login',
      headers: { 'x-device-token': ORG_A.deviceToken },
      payload: { membershipId, pin },
    })
  ).json().accessToken as string;

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const { locations } = await get('/locations');
  const place = locations.find((l: { id: string }) => l.id === loc);
  today = tradingDay(new Date(), place.timezone, place.dayRolloverHour);
});

/** Everything the report needs; returns Mia's token. */
async function week() {
  const server = await post(`/businesses/${biz}/job-roles`, {
    name: 'Server',
    defaultRateMinor: 1_600,
  });
  await post(`/businesses/${biz}/staff/${sam}/rates`, {
    jobRoleId: server.id,
    rateMinor: 2_000,
    validFrom: '2026-01-01',
  });
  const day = addDays(today, -2);
  const inAt = new Date(`${day}T15:00:00Z`);
  await owners.db.insert(schema.timeEntries).values({
    orgId: ORG_A.ids.org,
    businessId: biz,
    locationId: loc,
    membershipId: sam,
    jobRoleId: server.id,
    tradingDay: day,
    clockedInAt: inAt,
    clockedOutAt: new Date(inAt.getTime() + 8 * H * 1000),
    source: 'terminal',
  });
  // A published 6-hour shift that day, and an unpublished one that does not count.
  const shift = await post(`/locations/${loc}/rota-shifts`, {
    membershipId: sam,
    jobRoleId: server.id,
    startsAt: `${day}T15:00:00.000Z`,
    endsAt: `${day}T21:00:00.000Z`,
    breakMinutes: 0,
  });
  await post(`/locations/${loc}/rota-shifts`, {
    membershipId: sam,
    jobRoleId: server.id,
    startsAt: `${addDays(day, 1)}T15:00:00.000Z`,
    endsAt: `${addDays(day, 1)}T19:00:00.000Z`,
    breakMinutes: 0,
  });
  await owners.db
    .update(schema.rotaShifts)
    .set({ publishedAt: new Date() })
    .where(eq(schema.rotaShifts.id, shift.id));

  // One card sale today: $15.00 before tax.
  const tax = await post(`/businesses/${biz}/tax-categories`, {
    name: 'Sales tax',
    ratePpm: 88_750,
  });
  const cat = await post(`/businesses/${biz}/menu-categories`, { name: 'Pizza' });
  const pizza = await post(`/businesses/${biz}/menu-items`, {
    categoryId: cat.id,
    taxCategoryId: tax.id,
    name: 'Margherita',
    basePriceMinor: 1_500,
  });
  const staff = await pinLogin(sam, STAFF_PIN);
  let order = await post('/orders', { locationId: loc, type: 'takeaway', covers: 1 }, staff);
  order = await post(`/orders/${order.id}/lines`, { course: 1, menuItemId: pizza.id }, staff);
  order = (await post(`/orders/${order.id}/send`, { version: order.version }, staff, 200)).order;
  await post(
    `/orders/${order.id}/payments`,
    { method: 'card', amountMinor: order.totalMinor },
    staff,
  );

  // Mia: a location manager on a salary of $36,500 a year ($100.00 a day).
  await post('/staff', {
    displayName: 'Mia',
    roleKey: 'manager',
    locationId: loc,
    email: 'mia@alpha.test',
    password: 'member-password-1',
  });
  const [mia] = await owners.db
    .select({ id: schema.memberships.id })
    .from(schema.memberships)
    .innerJoin(schema.users, eq(schema.users.id, schema.memberships.userId))
    .where(eq(schema.users.email, 'mia@alpha.test'));
  await ok(
    api('PUT', `/businesses/${biz}/staff/${mia!.id}/profile`, owner, {
      employmentType: 'salaried',
      exempt: true,
      salaryMinor: 3_650_000,
      homeLocationId: loc,
      startedOn: null,
    }),
  );
  return loginAs(ctx.app, 'mia@alpha.test', 'member-password-1');
}

const range = () => `from=${addDays(today, -6)}&to=${today}`;

describe('labour report (phase 6 slice 8)', () => {
  it('payroll sees hours and cost at pay rates with the salary, against net sales from the books', async () => {
    await week();
    const r = await get(`/businesses/${biz}/labour-report?${range()}`);
    expect(r.costBasis).toBe('pay_rates');
    expect(r.byRole).toEqual([
      expect.objectContaining({
        name: 'Server',
        seconds: 8 * H,
        overtimeSeconds: 0,
        costMinor: 16_000,
        rotaSeconds: 6 * H,
        unpricedSeconds: 0,
      }),
    ]);
    expect(r.salaried).toMatchObject({ people: 1, costMinor: 70_000 });
    expect(r.totals).toMatchObject({
      seconds: 8 * H,
      hourlyCostMinor: 16_000,
      salariedCostMinor: 70_000,
      costMinor: 86_000,
      rotaSeconds: 6 * H,
      netSalesMinor: 1_500,
      labourPpm: 57_333_333,
      salesPerLabourHourMinor: 188, // $15.00 over 8 hours = $1.875
      targetPpm: 300_000,
    });
    // Net sales are the books': the same as the sales summary's for the days.
    const sales = await get(`/businesses/${biz}/sales-summary?${range()}&compare=none`);
    expect(r.totals.netSalesMinor).toBe(sales.current.netMinor);
    const worked = r.byDay.find((d: { day: string }) => d.day === addDays(today, -2));
    expect(worked).toMatchObject({ seconds: 8 * H, costMinor: 16_000, rotaSeconds: 6 * H });
    expect(r.byDay.find((d: { day: string }) => d.day === today).netSalesMinor).toBe(1_500);
    expect(r.byLocation).toEqual([
      expect.objectContaining({ locationId: loc, seconds: 8 * H, costMinor: 86_000 }),
    ]);
  });

  it("gives a manager standard rates and no salary, so nobody's pay can be worked out", async () => {
    const mia = await week();
    const r = await get(`/businesses/${biz}/labour-report?${range()}`, mia);
    expect(r.costBasis).toBe('standard_rates');
    expect(r.byRole[0]).toMatchObject({ seconds: 8 * H, costMinor: 12_800 });
    expect(r.salaried).toBeNull();
    expect(r.totals).toMatchObject({ costMinor: 12_800, salariedCostMinor: null });
    // No number in what the manager gets is Sam's rate, Sam's pay or Mia's salary.
    const numbers: number[] = [];
    JSON.stringify(r, (_k, v: unknown) => {
      if (typeof v === 'number') numbers.push(v);
      return v;
    });
    for (const secret of [2_000, 3_000, 16_000, 70_000, 3_650_000])
      expect(numbers).not.toContain(secret);
  });

  it('needs reports:read, follows the scope and refuses a bad range', async () => {
    await week();
    const staff = await pinLogin(sam, STAFF_PIN);
    expect(
      (await api('GET', `/businesses/${biz}/labour-report?${range()}`, staff)).statusCode,
    ).toBe(403);
    const back = await api(
      'GET',
      `/businesses/${biz}/labour-report?from=${today}&to=${addDays(today, -1)}`,
      owner,
    );
    expect(back.statusCode).toBe(400);
    expect(back.json().error.code).toBe('BAD_RANGE');
    const other = await api(
      'GET',
      `/businesses/${ORG_A.ids.business}/labour-report?${range()}&locationId=${ORG_A.ids.org}`,
      owner,
    );
    expect(other.statusCode).toBe(404);
  });
});
