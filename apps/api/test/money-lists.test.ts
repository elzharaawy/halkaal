import { randomUUID } from 'node:crypto';
import { schema } from '@tably/db/pg';
import {
  addDays,
  addMonths,
  monthDays,
  tradingDay,
  type ExpenseList,
  type LiveShifts,
  type PaymentList,
  type SalesReport,
} from '@tably/domain';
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
  STAFF_PIN,
} from './helpers';

// HQ's three money lists: live shifts, expenses and payments.

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
let staff: string;
let pizza: string;
let today: string;
let acct: Record<string, string>;
const owners = createDb(process.env.DATABASE_OWNER_URL!);
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
  await owners.pool.end();
});

const api = (method: 'GET' | 'POST', url: string, token: string, payload?: unknown) =>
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
const get = (url: string, token = owner) => ok(api('GET', url, token));
const post = (url: string, body: unknown, status = 201, token = owner) =>
  ok(api('POST', url, token, body), status);

const { org, business: biz, location: loc } = ORG_A.ids;

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const { locations } = await get('/locations');
  const place = locations.find((l: { id: string }) => l.id === loc);
  today = tradingDay(new Date(), place.timezone, place.dayRolloverHour);
  const { accounts } = await get(`/businesses/${biz}/accounts`);
  acct = Object.fromEntries(accounts.map((a: { code: string; id: string }) => [a.code, a.id]));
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
  const pin = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
  });
  staff = pin.json().accessToken;
});

/** One Margherita: $15.00 + $1.33 tax. */
const SALE = 1_633;
async function order(locationId = loc, token = staff) {
  let o = await post('/orders', { locationId, type: 'takeaway', covers: 1 }, 201, token);
  o = await post(`/orders/${o.id}/lines`, { course: 1, menuItemId: pizza }, 201, token);
  o = (await post(`/orders/${o.id}/send`, { version: o.version }, 200, token)).order;
  return o as { id: string; totalMinor: number };
}
const pay = (
  id: string,
  method: 'cash' | 'card',
  amountMinor = SALE,
  tipMinor = 0,
  token = staff,
) =>
  post(
    `/orders/${id}/payments`,
    {
      method,
      amountMinor,
      tipMinor,
      ...(method === 'cash' ? { tenderedMinor: amountMinor + tipMinor } : {}),
    },
    201,
    token,
  );
const openDrawer = (locationId = loc) =>
  post(`/locations/${locationId}/shifts`, { openingFloatMinor: 10_000 });
async function closeDrawer(id: string, count: Record<string, number>) {
  await post(`/shifts/${id}/count`, { count }, 200);
  await post(`/shifts/${id}/close`, {}, 200);
}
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
async function secondVenue() {
  const l = await post('/locations', {
    businessId: biz,
    name: 'Second Venue',
    timezone: 'America/New_York',
  });
  return l.id as string;
}
async function localManager() {
  await post('/staff', {
    displayName: 'Lou Local',
    roleKey: 'manager',
    email: 'lou@alpha.test',
    password: 'member-password-1',
    locationId: loc,
  });
  return loginAs(ctx.app, 'lou@alpha.test', 'member-password-1');
}

describe('live shifts', () => {
  const live = (token = owner, q = `from=${today}&to=${today}`): Promise<LiveShifts> =>
    get(`/businesses/${biz}/live-shifts?${q}`, token);

  it('shows open drawers with expected cash, then their counts and difference', async () => {
    const other = await secondVenue();
    const shift = await openDrawer();
    await pay((await order()).id, 'cash', SALE, 200);
    await pay((await order()).id, 'card');
    const now = await live();
    expect(now.venues.map((v) => [v.id, v.link, v.shift !== null]).sort()).toEqual(
      [
        [loc, 'cloud', true],
        [other, 'cloud', false],
      ].sort(),
    );
    expect(now.venues.find((v) => v.id === loc)!.shift).toMatchObject({
      openedByName: ORG_A.ownerName,
      cashSalesMinor: SALE,
      cashTipsMinor: 200,
      expectedMinor: 10_000 + SALE + 200,
      countedMinor: null,
    });
    expect(now.past).toEqual([]);

    // $3.00 short.
    await closeDrawer(shift.id, { '1': 10_000 + SALE + 200 - 300 });
    const after = await live();
    expect(after.venues.every((v) => v.shift === null)).toBe(true);
    expect(after).toMatchObject({ total: 1, overMinor: 0, shortMinor: 300 });
    expect(after.past[0]).toMatchObject({
      id: shift.id,
      openedByName: ORG_A.ownerName,
      closedByName: ORG_A.ownerName,
      cashSalesMinor: SALE,
      expectedMinor: 11_833,
      countedMinor: 11_533,
      differenceMinor: -300,
    });
    const before = addDays(today, -1);
    expect((await live(owner, `from=${before}&to=${before}`)).total).toBe(0);
  });

  it('keeps the blind count from staff, and one location manager to that location', async () => {
    const other = await secondVenue();
    await openDrawer();
    await openDrawer(other);
    await fails(
      api('GET', `/businesses/${biz}/live-shifts?from=${today}&to=${today}`, staff),
      403,
      'FORBIDDEN',
    );
    const lou = await localManager();
    expect((await live(lou)).venues.map((v) => v.id)).toEqual([loc]);
    await fails(
      api(
        'GET',
        `/businesses/${biz}/live-shifts?from=${today}&to=${today}&locationId=${other}`,
        lou,
      ),
      403,
      'OUT_OF_SCOPE',
    );
  });
});

describe('payments list', () => {
  const list = (q = '', token = owner, from = today): Promise<PaymentList> =>
    get(`/businesses/${biz}/payments?from=${from}&to=${today}${q}`, token);
  const sales = (): Promise<SalesReport> =>
    get(`/businesses/${biz}/sales-summary?from=${today}&to=${today}&compare=none`);

  it('lists every payment and refund with totals equal to the sales report', async () => {
    await openDrawer();
    const split = await order();
    await pay(split.id, 'cash', 600, 100);
    await pay(split.id, 'card', SALE - 600, 250);
    await pay((await order()).id, 'card', SALE, 0, owner);
    await post(
      `/orders/${split.id}/refunds`,
      { reason: 'Cold', method: 'card', includeTips: true },
      201,
      owner,
    );
    // Paid in part: listed, in no total.
    await pay((await order()).id, 'cash', 500);

    const all = await list();
    const { current: s } = await sales();
    expect(all.matchesSales).toBe(true);
    const net = all.totals.reduce((n, t) => n + t.amountMinor + t.tipMinor - t.refundedMinor, 0);
    expect(net).toBe(s.netMinor + s.taxMinor + s.tipsMinor);
    for (const t of all.totals) {
      const paid = s.totals.payments.find((p) => p.method === t.method)!;
      expect([t.payments, t.amountMinor, t.tipMinor]).toEqual([
        paid.count,
        paid.amountMinor,
        paid.tipMinor,
      ]);
      expect(t.refundedMinor).toBe(
        s.totals.refunds.byMethod.find((p) => p.method === t.method)!.amountMinor,
      );
    }
    expect(all.open).toEqual({ count: 1, amountMinor: 500 });
    const refunds = all.rows.filter((r) => r.kind === 'refund');
    expect(refunds.length).toBeGreaterThan(0);
    expect(refunds[0]!.detail).toBe('Cold');
    expect(all.total).toBe(4 + refunds.length);
    expect(all.rows.filter((r) => r.billOpen)).toHaveLength(1);

    // Filters, and pages that add up to the whole.
    const cash = await list('&method=cash&kind=payment');
    expect(cash.rows.map((r) => r.amountMinor).sort()).toEqual([500, 600]);
    expect(cash.matchesSales).toBeNull();
    const mine = all.staff.find((p) => p.name === ORG_A.ownerName)!;
    const byOwner = await list(`&membershipId=${mine.id}&kind=payment`);
    expect(byOwner.rows).toHaveLength(1);
    const ids: string[] = [];
    for (let offset = 0; offset < all.total; offset += 2)
      ids.push(...(await list(`&limit=2&offset=${offset}`)).rows.map((r) => r.id));
    expect(ids).toEqual(all.rows.map((r) => r.id));
  });

  it('puts a bill paid later on the day of its sale entry, like the report', async () => {
    const o = await order();
    const day = addDays(today, -3);
    await owners.db
      .update(schema.orders)
      .set({ tradingDay: day })
      .where(eq(schema.orders.id, o.id));
    await pay(o.id, 'card');
    expect((await list()).total).toBe(0);
    const then = (await get(`/businesses/${biz}/payments?from=${day}&to=${day}`)) as PaymentList;
    expect(then.rows.map((r) => r.day)).toEqual([day]);
    expect(then.matchesSales).toBe(true);
  });

  it('lists a bill of a locked month on the open day it posted on, and says so', async () => {
    const last = addMonths(today.slice(0, 7), -1);
    const { to } = monthDays(last);
    const o = await order();
    await post(`/businesses/${biz}/period-locks`, { month: last });
    await owners.db.update(schema.orders).set({ tradingDay: to }).where(eq(schema.orders.id, o.id));
    await pay(o.id, 'card');
    const first = addDays(to, 1);
    const late: PaymentList = await get(`/businesses/${biz}/payments?from=${to}&to=${first}`);
    expect(late.rows).toMatchObject([{ day: first, lateOf: to, billOpen: false }]);
    expect(late.matchesSales).toBe(true);
  });

  it('follows the scope of who asks', async () => {
    const other = await secondVenue();
    await pay((await order()).id, 'card');
    await pay((await order(other, owner)).id, 'card', SALE, 0, owner);
    // New York may still be on the day before.
    const from = tradingDay(new Date(), 'America/New_York', 4);
    expect((await list('', owner, from)).total).toBe(2);
    const lou = await localManager();
    expect((await list('', lou, from)).rows.map((r) => r.locationName)).toEqual([
      ORG_A.locationName,
    ]);
    await fails(
      api('GET', `/businesses/${biz}/payments?from=${today}&to=${today}`, staff),
      403,
      'FORBIDDEN',
    );
  });
});

describe('expenses', () => {
  const PNG = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(64, 7),
  ]);
  const expense = (over: object = {}) => ({
    id: randomUUID(),
    locationId: loc,
    paidOn: today,
    accountId: acct['6300'],
    amountMinor: 4_250,
    paidFrom: 'bank',
    note: 'Mops and buckets',
    ...over,
  });
  const PATH = `/businesses/${biz}/expenses`;
  const list = (q = '', from = today, to = today): Promise<ExpenseList> =>
    get(`${PATH}?from=${from}&to=${to}${q}`);

  it('posts once per form, however often it is sent', async () => {
    const e = expense();
    const sent = await Promise.all([api('POST', PATH, owner, e), api('POST', PATH, owner, e)]);
    expect(sent.map((r) => r.statusCode).sort()).toEqual([200, 201]);
    await fails(api('POST', PATH, owner, { ...e, amountMinor: 1 }), 409, 'EXPENSE_EXISTS');
    expect(await books()).toMatchObject({ '6300': 4_250, '1100': -4_250 });
    const all = await list();
    expect(all).toMatchObject({ total: 1, totalMinor: 4_250 });
    expect(all.rows[0]).toMatchObject({
      description: 'Expense: Mops and buckets',
      category: 'Cleaning and supplies',
      sourceType: 'expense',
      expense: { id: e.id, paidFrom: 'bank', byName: ORG_A.ownerName, hasReceipt: false },
    });
  });

  it('is undone once with the opposite entry; the record stays and cannot be changed', async () => {
    const e = expense();
    await post(PATH, e);
    await post(`/expenses/${e.id}/undo`, { reason: 'Typed twice' }, 200);
    await fails(
      api('POST', `/expenses/${e.id}/undo`, owner, { reason: 'Again' }),
      409,
      'ALREADY_UNDONE',
    );
    const b = await books();
    expect([b['6300'] ?? 0, b['1100'] ?? 0]).toEqual([0, 0]);
    const all = await list();
    expect(all.totalMinor).toBe(0);
    expect(all.rows.map((r) => [r.isReversal, r.amountMinor])).toEqual([
      [true, -4_250],
      [false, 4_250],
    ]);
    expect(all.rows[1]!.expense!.undone).toEqual({
      byName: ORG_A.ownerName,
      reason: 'Typed twice',
    });
    const { db, pool } = createDb(process.env.DATABASE_URL!);
    await expectPgError(
      withTenant(db, org, (tx) =>
        tx.update(schema.expenses).set({ amountMinor: 1 }).where(eq(schema.expenses.id, e.id)),
      ),
      /immutable/,
    );
    await expectPgError(
      withTenant(db, org, (tx) => tx.delete(schema.expenses).where(eq(schema.expenses.id, e.id))),
      /permission denied|immutable/,
    );
    await pool.end();
  });

  it('pays from the open drawer, gives it back while open, and settles over/short once counted', async () => {
    await fails(api('POST', PATH, owner, expense({ paidFrom: 'drawer' })), 409, 'NO_OPEN_SHIFT');
    const shift = await openDrawer();
    const expected = async () =>
      (await get(`/shifts/${shift.id}/report`)).shift.expectedMinor as number;
    await fails(
      api('POST', PATH, owner, expense({ paidFrom: 'drawer', paidOn: addDays(today, -1) })),
      400,
      'BAD_DATE',
    );
    await fails(
      api('POST', PATH, owner, expense({ paidFrom: 'drawer', amountMinor: 10_001 })),
      409,
      'NOT_ENOUGH_CASH',
    );
    const first = expense({ paidFrom: 'drawer', amountMinor: 2_000 });
    await post(PATH, first);
    expect(await expected()).toBe(8_000);
    // The drawer's own paid-out expense (6200) is not posted on top.
    expect((await books())['6200'] ?? 0).toBe(0);
    await post(`/expenses/${first.id}/undo`, { reason: 'Not paid' }, 200);
    expect(await expected()).toBe(10_000);

    // Recorded by mistake and found after the count: the drawer was $20.00 over, which this takes back.
    const wrong = expense({ paidFrom: 'drawer', amountMinor: 2_000 });
    await post(PATH, wrong);
    await closeDrawer(shift.id, { '1': 10_000 });
    expect(await books()).toMatchObject({ '6300': 2_000, '6100': -2_000 });
    await post(`/expenses/${wrong.id}/undo`, { reason: 'Never paid' }, 200);
    const b = await books();
    for (const code of ['1000', '1020', '6100', '6300']) expect(b[code] ?? 0, code).toBe(0);
  });

  it('refuses a locked month, tomorrow, and accounts that are not an expense category', async () => {
    const last = addMonths(today.slice(0, 7), -1);
    const { to } = monthDays(last);
    const old = expense({ paidOn: to });
    await post(PATH, old);
    await post(`/businesses/${biz}/period-locks`, { month: last });
    await fails(api('POST', PATH, owner, expense({ paidOn: to })), 409, 'PERIOD_LOCKED');
    expect((await list()).lockedThrough).toBe(to);
    // Nothing of the refused one is left, and undoing the old one posts today, not in the locked month.
    expect((await list('', to, to)).total).toBe(1);
    await post(`/expenses/${old.id}/undo`, { reason: 'Wrong month' }, 200);
    expect((await list('', to, to)).totalMinor).toBe(4_250);
    expect((await list()).totalMinor).toBe(-4_250);

    await fails(api('POST', PATH, owner, expense({ paidOn: addDays(today, 1) })), 400, 'BAD_DATE');
    for (const code of ['1100', '4000', '5000', '6100'])
      await fails(
        api('POST', PATH, owner, expense({ accountId: acct[code] })),
        400,
        'NOT_AN_EXPENSE_ACCOUNT',
      );
  });

  it('lists the whole profit and loss side of expenses, filtered', async () => {
    const shift = await openDrawer();
    await post(`/shifts/${shift.id}/cash`, { kind: 'out', amountMinor: 700, reason: 'Ice' }, 200);
    await post(PATH, expense());
    await post(PATH, expense({ accountId: acct['6400'], amountMinor: 150, note: null }));
    await post(`/businesses/${biz}/manual-entries`, {
      entryDate: today,
      description: 'Accrued cleaning',
      locationId: loc,
      submit: true,
      lines: [
        { accountId: acct['6300'], debitMinor: 1_000, creditMinor: 0 },
        { accountId: acct['1100'], debitMinor: 0, creditMinor: 1_000 },
      ],
    });
    const all = await list();
    expect(all).toMatchObject({ total: 4, totalMinor: 700 + 4_250 + 150 + 1_000 });
    const pl = await get(`/businesses/${biz}/profit-loss?from=${today}&to=${today}&compare=none`);
    const operating = pl.sections.find((s: { key: string }) => s.key === 'operating_expenses');
    expect(all.totalMinor).toBe(-operating.totalMinor[0]);
    const sum = async (q: string) => (await list(q)).totalMinor;
    expect(await sum('&source=recorded')).toBe(4_400);
    expect(await sum('&source=drawer')).toBe(700);
    expect(await sum('&source=other')).toBe(1_000);
    expect(await sum(`&accountId=${acct['6300']}`)).toBe(5_250);
    expect(await sum(`&locationId=${loc}`)).toBe(all.totalMinor);
    expect((await list('&limit=1&offset=3')).rows).toHaveLength(1);
    expect(all.byCategory[0]).toMatchObject({ name: 'Cleaning and supplies', amountMinor: 5_250 });
  });

  it('keeps one receipt photo: real pictures only, private, for those who see the books', async () => {
    const photo = PNG.toString('base64');
    await fails(
      api(
        'POST',
        PATH,
        owner,
        expense({ photo: Buffer.from('<svg onload=x>').toString('base64') }),
      ),
      400,
      'NOT_A_PHOTO',
    );
    expect((await list()).total).toBe(0);
    const e = expense({ photo });
    await post(PATH, e);
    const res = await api('GET', `/expenses/${e.id}/receipt`, owner);
    expect(res.statusCode).toBe(200);
    expect(res.headers).toMatchObject({
      'content-type': 'image/png',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    expect(res.rawPayload.equals(PNG)).toBe(true);
    await fails(api('POST', `/expenses/${e.id}/receipt`, owner, { photo }), 409, 'RECEIPT_EXISTS');
    const later = expense();
    await post(PATH, later);
    await fails(api('GET', `/expenses/${later.id}/receipt`, owner), 404, 'NOT_FOUND');
    await post(`/expenses/${later.id}/receipt`, { photo });
    expect((await list()).rows.every((r) => r.expense!.hasReceipt)).toBe(true);

    const stranger = await loginAs(ctx.app, ORG_B.ownerEmail);
    await fails(api('GET', `/expenses/${e.id}/receipt`, stranger), 404, 'NOT_FOUND');
    await fails(api('POST', `/expenses/${e.id}/undo`, stranger, { reason: 'x' }), 404, 'NOT_FOUND');
    const lou = await localManager();
    await fails(api('GET', `/expenses/${e.id}/receipt`, lou), 403, 'MISSING_PERMISSION');
    await fails(api('POST', PATH, lou, expense()), 403, 'MISSING_PERMISSION');
  });
});
