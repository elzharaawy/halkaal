import { schema } from '@tably/db/pg';
import { tradingDay } from '@tably/domain';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, withTenant } from '../src/db';
import {
  bearer,
  createTestApp,
  expectPgError,
  loginAs,
  MANAGER_PIN,
  ORG_A,
  resetDatabase,
  STAFF_PIN,
} from './helpers';

// Phase 6 slice 7: pay runs. Sam works 8 hours and takes card tips; the period is approved and locked; the plain CSV
// goes to the provider (Gusto's file needs its template); the provider's results come back and are posted, one
// entry per location on the pay date, with the card tips closing 2200. Plus the Payroll admin role.

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
let staff: string;
let pizza: string;
let today: string;
const owners = createDb(process.env.DATABASE_OWNER_URL!);
const app = createDb(process.env.DATABASE_URL!);
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
  await owners.pool.end();
  await app.pool.end();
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
async function fails(res: ReturnType<typeof api>, status: number, code: string) {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  expect(r.json().error.code).toBe(code);
  return r.json().error;
}
const get = (url: string, token = owner) => ok(api('GET', url, token));
const post = (url: string, body: unknown, token = owner, status = 201) =>
  ok(api('POST', url, token, body), status);

const biz = ORG_A.ids.business;
const loc = ORG_A.ids.location;
const sam = ORG_A.ids.staffMembership;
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
  const tax = await post(`/businesses/${biz}/tax-categories`, {
    name: 'Sales tax',
    ratePpm: 88_750,
  });
  const cat = await post(`/businesses/${biz}/menu-categories`, { name: 'Pizza' });
  pizza = (
    await post(`/businesses/${biz}/menu-items`, {
      categoryId: cat.id,
      taxCategoryId: tax.id,
      name: 'Margherita',
      basePriceMinor: 1_500,
    })
  ).id;
  staff = await pinLogin(sam, STAFF_PIN);
});

async function sellByCard(tipMinor: number) {
  let order = await post('/orders', { locationId: loc, type: 'takeaway', covers: 1 }, staff);
  order = await post(`/orders/${order.id}/lines`, { course: 1, menuItemId: pizza }, staff);
  order = (await post(`/orders/${order.id}/send`, { version: order.version }, staff, 200)).order;
  await post(
    `/orders/${order.id}/payments`,
    { method: 'card', amountMinor: order.totalMinor, tipMinor },
    staff,
  );
}

/** Balances (debits less credits) by account code. */
async function books(): Promise<Record<string, number>> {
  const tb = await get(`/businesses/${biz}/trial-balance?asOf=2099-12-31`);
  expect(tb.balanced).toBe(true);
  return Object.fromEntries(
    tb.rows.map((r: { code: string; debitMinor: number; creditMinor: number }) => [
      r.code,
      r.debitMinor - r.creditMinor,
    ]),
  );
}

/** Sam: 8 hours as a server at $12.50 two days ago, $4.50 of card tips today; the period approved and locked. */
async function approvedPeriod() {
  const role = await post(`/businesses/${biz}/job-roles`, {
    name: 'Server',
    defaultRateMinor: 1_250,
  });
  await post(`/businesses/${biz}/staff/${sam}/rates`, {
    jobRoleId: role.id,
    rateMinor: 1_250,
    validFrom: '2026-01-01',
  });
  const day = addDays(today, -2);
  const inAt = new Date(`${day}T15:00:00Z`);
  await owners.db.insert(schema.timeEntries).values({
    orgId: ORG_A.ids.org,
    businessId: biz,
    locationId: loc,
    membershipId: sam,
    jobRoleId: role.id,
    tradingDay: day,
    clockedInAt: inAt,
    clockedOutAt: new Date(inAt.getTime() + 8 * 3_600_000),
    source: 'terminal',
  });
  await sellByCard(300);
  await sellByCard(150);
  const period = await post(`/businesses/${biz}/pay-periods`, {
    startsOn: addDays(today, -6),
    endsOn: today,
    payDate: addDays(today, 3),
  });
  return period as { id: string; payDate: string };
}

const results = (over: Record<string, number> = {}) => ({
  results: [
    {
      membershipId: sam,
      grossMinor: 10_032,
      tipsMinor: 450,
      employeeTaxesMinor: 1_000,
      deductionsMinor: 0,
      netMinor: 9_482,
      employerTaxesMinor: 800,
      employerBenefitsMinor: 0,
      ...over,
    },
  ],
  fileName: 'gusto-results.csv',
});

describe('pay runs', () => {
  it('send the plain CSV, import the results and post them, closing the card tips in 2200', async () => {
    const period = await approvedPeriod();
    // Not before the period is locked; Gusto's file waits for its template.
    await fails(
      api('POST', `/pay-periods/${period.id}/pay-run`, owner),
      409,
      'PERIOD_NOT_APPROVED',
    );
    await fails(
      api('GET', `/pay-periods/${period.id}/payroll-export?format=gusto`, owner),
      409,
      'NEEDS_TEMPLATE',
    );
    let run = await get(`/pay-periods/${period.id}/pay-run`);
    expect(run.blockers).toHaveLength(1);
    expect(run.exports.find((e: { key: string }) => e.key === 'gusto')).toMatchObject({
      enabled: false,
      needsTemplate: true,
    });

    await post(
      `/locations/${loc}/timesheets/approve`,
      { periodId: period.id, membershipIds: [sam] },
      owner,
      200,
    );
    await post(`/pay-periods/${period.id}/approve`, {}, owner, 200);

    run = await get(`/pay-periods/${period.id}/pay-run`);
    expect(run.run).toBeNull();
    expect(run.people).toEqual([
      expect.objectContaining({
        membershipId: sam,
        regularSeconds: 8 * 3600,
        overtimeSeconds: 0,
        grossEstimateMinor: 10_000,
        cardTipsMinor: 450,
        cashTipsMinor: 0,
        result: null,
      }),
    ]);
    const csv = await get(`/pay-periods/${period.id}/payroll-export?format=csv`);
    expect(csv.columns[0]).toBe('Employee');
    expect(csv.rows).toEqual([
      [
        ORG_A.staffName,
        sam,
        ORG_A.locationName,
        '8.00',
        '0.00',
        '0.00',
        '0.00',
        '0.00',
        '4.50',
        '0.00',
        '100.00',
      ],
    ]);

    // Sent: what was sent is kept; once only.
    run = await post(`/pay-periods/${period.id}/pay-run`, {});
    expect(run.run).toMatchObject({ status: 'exported', exportedByName: ORG_A.ownerName });
    expect(run.period.status).toBe('exported');
    await fails(api('POST', `/pay-periods/${period.id}/pay-run`, owner), 409, 'RUN_EXISTS');
    const runId = run.run.id as string;
    await fails(api('POST', `/pay-runs/${runId}/post`, owner), 409, 'NO_RESULTS');

    // Results that do not add up, or pay more tips than were sent, are refused.
    await fails(
      api('POST', `/pay-runs/${runId}/results`, owner, results({ netMinor: 9_000 })),
      400,
      'RESULTS_DONT_ADD_UP',
    );
    await fails(
      api(
        'POST',
        `/pay-runs/${runId}/results`,
        owner,
        results({ tipsMinor: 500, netMinor: 9_532 }),
      ),
      409,
      'TIPS_MORE_THAN_SENT',
    );
    // A first import with a mistake, then the right one: the latest counts.
    await post(
      `/pay-runs/${runId}/results`,
      results({ grossMinor: 9_000, netMinor: 8_450 }),
      owner,
      200,
    );
    run = await post(`/pay-runs/${runId}/results`, results(), owner, 200);
    expect(run.run).toMatchObject({ status: 'imported', importFileName: 'gusto-results.csv' });
    expect(run.people[0]).toMatchObject({ differenceMinor: 32, result: { grossMinor: 10_032 } });
    expect(run.totals.bankMinor).toBe(9_482 + 1_000 + 800);
    expect(run.postings).toEqual([
      expect.objectContaining({ locationId: loc, bankMinor: 11_282, entryId: null }),
    ]);

    const before = await books();
    expect(before['2200']).toBe(-450);
    run = await post(`/pay-runs/${runId}/post`, {}, owner, 200);
    expect(run.run).toMatchObject({ status: 'posted', postedByName: ORG_A.ownerName });
    expect(run.period.status).toBe('posted');
    expect(run.postings[0].entryId).toBeTruthy();
    const after = await books();
    expect(after['7000']).toBe(10_032);
    expect(after['7010']).toBe(800);
    expect(after['2200'] ?? 0).toBe(0);
    expect((after['1100'] ?? 0) - (before['1100'] ?? 0)).toBe(-11_282);
    const entry = await get(`/journal-entries/${run.postings[0].entryId}`);
    expect(entry.entry.entryDate).toBe(period.payDate);

    // The tips are paid: nobody is owed them any more, and the payout belongs to the pay run.
    const tips = await get(`/locations/${loc}/tips`);
    expect(tips.heldMinor).toBe(0);
    expect(tips.staff.find((s: { membershipId: string }) => s.membershipId === sam).owedMinor).toBe(
      0,
    );
    const payout = tips.payouts.find((p: { method: string }) => p.method === 'payroll');
    expect(payout).toMatchObject({ amountMinor: 450 });
    await fails(
      api('POST', `/tip-payouts/${payout.id}/undo`, owner, { reason: 'Mistake' }),
      409,
      'PAID_THROUGH_PAYROLL',
    );

    // A posted run never changes, and the database refuses it too.
    await fails(api('POST', `/pay-runs/${runId}/post`, owner), 409, 'PAY_RUN_POSTED');
    await fails(api('POST', `/pay-runs/${runId}/results`, owner, results()), 409, 'PAY_RUN_POSTED');
    await expectPgError(
      withTenant(app.db, ORG_A.ids.org, (tx) =>
        tx.update(schema.payRuns).set({ status: 'imported' }).where(eq(schema.payRuns.id, runId)),
      ),
      /moves forward|permission denied/,
    );
    await expectPgError(
      withTenant(app.db, ORG_A.ids.org, (tx) =>
        tx.execute(sql`delete from pay_run_lines where pay_run_id = ${runId}`),
      ),
      /permission denied|never changed/,
    );
    await expectPgError(
      owners.db.execute(sql`delete from pay_runs where id = ${runId}`),
      /never deleted/,
    );
  });

  it('refuses a pay date in a locked month', async () => {
    const period = await approvedPeriod();
    await post(
      `/locations/${loc}/timesheets/approve`,
      { periodId: period.id, membershipIds: [sam] },
      owner,
      200,
    );
    await post(`/pay-periods/${period.id}/approve`, {}, owner, 200);
    const run = await post(`/pay-periods/${period.id}/pay-run`, {});
    await post(`/pay-runs/${run.run.id}/results`, results(), owner, 200);
    // Lock the books through the pay date directly (the month-end route locks whole past months only).
    await owners.db.insert(schema.accountingPeriods).values({
      orgId: ORG_A.ids.org,
      businessId: biz,
      month: period.payDate.slice(0, 7),
      lockedByName: 'Test',
    } as never);
    await fails(api('POST', `/pay-runs/${run.run.id}/post`, owner), 409, 'PERIOD_LOCKED');
  });
});

describe('payroll admin role', () => {
  it('runs payroll without the books, and only someone who runs payroll may make one', async () => {
    const manager = await pinLogin(ORG_A.manager!.membershipId, MANAGER_PIN);
    await fails(
      api('POST', '/staff', manager, {
        displayName: 'Pat Payroll',
        roleKey: 'payroll_admin',
        locationId: loc,
        pin: '8642',
      }),
      403,
      'FORBIDDEN',
    );
    await post('/staff', {
      displayName: 'Pat Payroll',
      roleKey: 'payroll_admin',
      email: 'pat@alpha.test',
      password: 'payroll-admin-password',
    });
    const pat = await loginAs(ctx.app, 'pat@alpha.test', 'payroll-admin-password');
    await get(`/businesses/${biz}/payroll`, pat);
    await get(`/businesses/${biz}/staff-pay`, pat);
    await fails(api('GET', `/businesses/${biz}/accounts`, pat), 403, 'MISSING_PERMISSION');
  });
});
