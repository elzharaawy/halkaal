import { schema } from '@tably/db/pg';
import { addMonths, tradingDay } from '@tably/domain';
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
let pizza: string;
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(() => ctx.app.close());

type Method = 'GET' | 'POST' | 'DELETE';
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
const sam = ORG_A.ids.staffMembership!;
let today: string;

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
  const pin = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId: sam, pin: STAFF_PIN },
  });
  staff = pin.json().accessToken;
});

/** One Margherita ($15.00 + $1.33 tax = $16.33), sent and paid in full. */
async function sell(method: 'cash' | 'card', tipMinor = 0) {
  let order = await post('/orders', { locationId: loc, type: 'takeaway', covers: 1 }, staff);
  order = await post(`/orders/${order.id}/lines`, { course: 1, menuItemId: pizza }, staff);
  order = (await post(`/orders/${order.id}/send`, { version: order.version }, staff, 200)).order;
  const paid = await post(
    `/orders/${order.id}/payments`,
    {
      method,
      amountMinor: order.totalMinor,
      tipMinor,
      ...(method === 'cash' ? { tenderedMinor: order.totalMinor + tipMinor } : {}),
    },
    staff,
  );
  return paid.order as { id: string };
}
const SALE = 1_633;
const openDrawer = () => post(`/locations/${loc}/shifts`, { openingFloatMinor: 10_000 }, staff);
async function closeDrawer(id: string, count: Record<string, number>) {
  await post(`/shifts/${id}/count`, { count }, owner, 200);
  return (await post(`/shifts/${id}/close`, {}, owner, 200)).shift;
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
const overview = async () => {
  const o = await get(`/businesses/${biz}/bank`);
  return { ...o, here: o.locations.find((l: { id: string }) => l.id === loc) };
};

describe('card payouts', () => {
  const payout = (over: object = {}) => ({
    locationId: loc,
    paidOn: today,
    from: today,
    to: today,
    grossMinor: SALE,
    feesMinor: 40,
    reference: 'PO-88213',
    ...over,
  });

  it('clears card clearing into the bank and card fees, and can be undone once', async () => {
    await sell('card');
    expect((await overview()).here).toMatchObject({
      cardMinor: SALE,
      cardDays: [{ day: today, amountMinor: SALE }],
    });
    await fails(
      api('POST', `/businesses/${biz}/card-settlements`, owner, payout({ grossMinor: SALE + 1 })),
      409,
      'MORE_THAN_HELD',
    );
    await fails(
      api('POST', `/businesses/${biz}/card-settlements`, owner, payout({ feesMinor: SALE + 1 })),
      400,
      'VALIDATION_ERROR',
    );
    await fails(
      api('POST', `/businesses/${biz}/card-settlements`, owner, payout({ paidOn: '2099-01-01' })),
      400,
      'BAD_DATE',
    );
    const { id } = await post(`/businesses/${biz}/card-settlements`, payout());
    expect(await books()).toMatchObject({ '1100': SALE - 40, '6400': 40 });
    let o = await overview();
    expect(o.here).toMatchObject({ cardMinor: 0, cardDays: [] });
    expect(o).toMatchObject({ feesMinor: 40, feesOnMinor: SALE });
    expect(o.settlements[0]).toMatchObject({
      netMinor: SALE - 40,
      reference: 'PO-88213',
      byName: ORG_A.ownerName,
      undone: null,
    });

    await post(`/card-settlements/${id}/undo`, { reason: 'Typed twice' }, owner, 200);
    expect((await books())['1100']).toBeUndefined();
    o = await overview();
    expect(o.here).toMatchObject({
      cardMinor: SALE,
      cardDays: [{ day: today, amountMinor: SALE }],
    });
    expect(o.settlements[0].undone).toMatchObject({ reason: 'Typed twice' });
    await fails(
      api('POST', `/card-settlements/${id}/undo`, owner, { reason: 'Again' }),
      409,
      'ALREADY_UNDONE',
    );
  });

  it('two at once cannot pay out the same sales twice', async () => {
    await sell('card');
    const both = await Promise.all([
      api('POST', `/businesses/${biz}/card-settlements`, owner, payout()),
      api('POST', `/businesses/${biz}/card-settlements`, owner, payout()),
    ]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect((await overview()).here.cardMinor).toBe(0);
  });
});

describe('cash deposits', () => {
  it('a closed drawer moves its takings to cash in transit; a deposit takes them to the bank', async () => {
    const shift = await openDrawer();
    await sell('cash', 67); // $17.00 in the drawer
    await fails(
      api('POST', `/businesses/${biz}/bank-deposits`, owner, {
        locationId: loc,
        paidOn: today,
        amountMinor: 100,
        shiftIds: [shift.id],
      }),
      409,
      'NOT_CLOSED',
    );
    // $117.00 expected; $116.00 counted: $1.00 short.
    await closeDrawer(shift.id, { '10000': 1, '1000': 1, '500': 1, '100': 1 });
    let b = await books();
    expect(b['1000']).toBeUndefined();
    expect(b).toMatchObject({ '1020': 1_600, '6100': 100 });
    let o = await overview();
    expect(o.here).toMatchObject({
      cashMinor: 1_600,
      drawers: [{ id: shift.id, takingsMinor: 1_600 }],
    });

    const deposit = { locationId: loc, paidOn: today, amountMinor: 1_600, shiftIds: [shift.id] };
    await fails(
      api('POST', `/businesses/${biz}/bank-deposits`, owner, { ...deposit, amountMinor: 1_601 }),
      409,
      'MORE_THAN_HELD',
    );
    const { id } = await post(`/businesses/${biz}/bank-deposits`, { ...deposit, reference: '88' });
    b = await books();
    expect(b['1020']).toBeUndefined();
    expect(b['1100']).toBe(1_600);
    o = await overview();
    expect(o.here).toMatchObject({ cashMinor: 0, drawers: [] });
    await fails(
      api('POST', `/businesses/${biz}/bank-deposits`, owner, deposit),
      409,
      'ALREADY_DEPOSITED',
    );
    // Undone, the drawer is waiting again.
    await post(`/bank-deposits/${id}/undo`, { reason: 'Wrong slip' }, owner, 200);
    expect((await overview()).here).toMatchObject({
      cashMinor: 1_600,
      drawers: [{ id: shift.id }],
    });
  });
});

describe('cash waiting to be deposited', () => {
  it('is never below zero when a drawer closes with less than its float', async () => {
    const shift = await openDrawer(); // $100.00
    await post(
      `/shifts/${shift.id}/cash`,
      { kind: 'out', amountMinor: 2_500, reason: 'Milk' },
      owner,
      200,
    );
    await closeDrawer(shift.id, { '1000': 7, '500': 1 }); // $75.00
    const b = await books();
    expect(b['1020'] ?? 0).toBe(0);
    expect(b['1000']).toBe(-2_500); // paid from the float, which stays the drawer's
    expect((await overview()).here).toMatchObject({ cashMinor: 0, drawers: [] });

    // The next drawer starts at its full float: all it takes waits for the bank.
    const next = await openDrawer();
    await sell('cash', 1_367); // $30.00
    await closeDrawer(next.id, { '10000': 1, '1000': 3 });
    expect((await overview()).here).toMatchObject({
      cashMinor: 3_000,
      drawers: [{ id: next.id, takingsMinor: 3_000 }],
    });
  });

  it('tops the drawer up from what is waiting, as far as that goes', async () => {
    const first = await openDrawer();
    await sell('cash'); // $16.33
    await closeDrawer(first.id, { '10000': 1, '1000': 1, '500': 1, '100': 1, '1': 33 });
    const second = await openDrawer();
    await post(
      `/shifts/${second.id}/cash`,
      { kind: 'out', amountMinor: 1_000, reason: 'Milk' },
      owner,
      200,
    );
    await closeDrawer(second.id, { '1000': 9 });
    expect((await overview()).here.cashMinor).toBe(633);
    // Only what is there can be taken to the bank.
    await fails(
      api('POST', `/businesses/${biz}/bank-deposits`, owner, {
        locationId: loc,
        paidOn: today,
        amountMinor: SALE,
        shiftIds: [first.id],
      }),
      409,
      'MORE_THAN_HELD',
    );
  });

  it('is not made negative by change brought from the safe', async () => {
    const shift = await openDrawer();
    await post(
      `/shifts/${shift.id}/cash`,
      { kind: 'in', amountMinor: 2_000, reason: 'Change' },
      owner,
      200,
    );
    expect((await overview()).here.cashMinor).toBe(0);
    await closeDrawer(shift.id, { '10000': 1, '1000': 2 });
    expect((await overview()).here.cashMinor).toBe(0);
    expect((await books())['1020'] ?? 0).toBe(0);
  });
});

describe('matching the bank statement', () => {
  it('matches only when the lines add up, each line once, newest taken back first', async () => {
    await sell('card');
    await post(`/businesses/${biz}/card-settlements`, {
      locationId: loc,
      paidOn: addDays(today, -1),
      from: addDays(today, -1),
      to: today,
      grossMinor: 1_000,
      feesMinor: 0,
    });
    await post(`/businesses/${biz}/card-settlements`, {
      locationId: loc,
      paidOn: today,
      from: today,
      to: today,
      grossMinor: 633,
      feesMinor: 33,
    });
    const url = `/businesses/${biz}/bank-statements`;
    let m = await get(`/businesses/${biz}/bank-match`);
    expect(m).toMatchObject({ matchedMinor: 0, bookMinor: 1_600, omitted: 0, statements: [] });
    const [first, second] = m.lines as { id: string; amountMinor: number }[];
    expect([first!.amountMinor, second!.amountMinor]).toEqual([1_000, 600]);

    const yesterday = addDays(today, -1);
    const off = await fails(
      api('POST', url, owner, {
        statementDate: yesterday,
        balanceMinor: 900,
        lineIds: [first!.id],
      }),
      409,
      'NOT_MATCHED',
    );
    expect(off.details).toEqual({ differenceMinor: -100 });
    await fails(
      api('POST', url, owner, {
        statementDate: yesterday,
        balanceMinor: 1_600,
        lineIds: [first!.id, second!.id],
      }),
      400,
      'BAD_DATE',
    );
    const one = await post(url, {
      statementDate: yesterday,
      balanceMinor: 1_000,
      lineIds: [first!.id],
    });
    await fails(
      api('POST', url, owner, {
        statementDate: today,
        balanceMinor: 2_000,
        lineIds: [first!.id],
      }),
      409,
      'LINES_CHANGED',
    );
    const two = await post(url, {
      statementDate: today,
      balanceMinor: 1_600,
      lineIds: [second!.id],
    });
    m = await get(`/businesses/${biz}/bank-match`);
    expect(m).toMatchObject({ matchedMinor: 1_600, lines: [] });
    expect(m.statements.map((s: { lines: number }) => s.lines)).toEqual([1, 1]);

    await fails(api('DELETE', `/bank-statements/${one.id}`, owner), 409, 'NOT_NEWEST');
    await ok(api('DELETE', `/bank-statements/${two.id}`, owner));
    m = await get(`/businesses/${biz}/bank-match`);
    expect(m).toMatchObject({ matchedMinor: 1_000, lines: [{ id: second!.id }] });
  });
});

describe('sales tax', () => {
  it('lists tax per rate and location after refunds, agrees with the books, and takes payments', async () => {
    const month = today.slice(0, 7);
    await sell('card');
    const refunded = await sell('card');
    await post(
      `/orders/${refunded.id}/refunds`,
      { method: 'card', reason: 'Cold', includeTips: false },
      owner,
    );
    let r = await get(`/businesses/${biz}/sales-tax?month=${month}`);
    expect(r.rows).toEqual([
      expect.objectContaining({
        name: 'Sales tax',
        ratePpm: 88_750,
        locationName: ORG_A.locationName,
        taxableMinor: 1_500,
        collectedMinor: 266,
        refundedMinor: 133,
        netTaxMinor: 133,
      }),
    ]);
    expect(r).toMatchObject({ refunds: 1, paidMinor: 0, dueMinor: 133, matchesLedger: true });

    const pay = { month, paidOn: today, amountMinor: 133, reference: 'NY-1' };
    await fails(
      api('POST', `/businesses/${biz}/tax-payments`, owner, { ...pay, amountMinor: 134 }),
      409,
      'MORE_THAN_HELD',
    );
    await fails(
      api('POST', `/businesses/${biz}/tax-payments`, owner, {
        ...pay,
        month: addMonths(month, -1),
      }),
      409,
      'MORE_THAN_HELD',
    );
    const { id } = await post(`/businesses/${biz}/tax-payments`, pay);
    r = await get(`/businesses/${biz}/sales-tax?month=${month}`);
    expect(r).toMatchObject({ paidMinor: 133, dueMinor: 0, matchesLedger: true });
    expect(await books()).toMatchObject({ '1100': -133 });
    await post(`/tax-payments/${id}/undo`, { reason: 'Bounced' }, owner, 200);
    r = await get(`/businesses/${biz}/sales-tax?month=${month}`);
    expect(r).toMatchObject({ paidMinor: 0, dueMinor: 133 });
  });
});

describe('tips', () => {
  const tips = () => get(`/locations/${loc}/tips`);
  const owedTotal = (t: { staff: { owedMinor: number }[] }) =>
    t.staff.reduce((s, p) => s + p.owedMinor, 0);

  it('owes tips to who took them and pays them out of the open drawer', async () => {
    await sell('card', 300);
    let t = await tips();
    expect(t).toMatchObject({ heldMinor: 300, weekCardMinor: 300, drawer: 'closed' });
    expect(t.staff).toEqual([
      expect.objectContaining({ membershipId: sam, name: ORG_A.staffName, owedMinor: 300 }),
    ]);
    const url = `/locations/${loc}/tip-payouts`;
    const body = { membershipId: sam, amountMinor: 200 };
    await fails(api('POST', url, owner, body), 409, 'NO_OPEN_SHIFT');
    const shift = await openDrawer();
    await fails(api('POST', url, owner, { ...body, amountMinor: 301 }), 409, 'MORE_THAN_HELD');
    const { id } = await post(url, body);
    t = await tips();
    expect(t).toMatchObject({ heldMinor: 100, weekPaidMinor: 200, drawer: 'open' });
    expect(t.staff[0]).toMatchObject({ owedMinor: 100, lastPaidOn: today });
    // The drawer sees a paid-out, but it is not an expense.
    const x = await get(`/shifts/${shift.id}/report`);
    expect(x.shift.movements).toEqual([
      expect.objectContaining({
        kind: 'out',
        amountMinor: 200,
        reason: `Tips: ${ORG_A.staffName}`,
      }),
    ]);
    const b = await books();
    expect(b['6200']).toBeUndefined();
    expect(b).toMatchObject({ '1000': -200, '2200': -100 });

    await post(`/tip-payouts/${id}/undo`, { reason: 'Not here' }, owner, 200);
    t = await tips();
    expect(t.heldMinor).toBe(300);
    expect(owedTotal(t)).toBe(300);
    expect((await books())['1000']).toBeUndefined();
    // Paid again, then the drawer closes: its count holds the payment, so it can no longer be undone.
    const again = await post(url, body);
    await closeDrawer(shift.id, { '5000': 1, '2000': 2, '500': 1, '100': 3 });
    await fails(
      api('POST', `/tip-payouts/${again.id}/undo`, owner, { reason: 'Late' }),
      409,
      'SHIFT_CLOSED',
    );
    // The tips came out of the float: the drawer is short of it, nothing less than nothing waits for the bank.
    const closed = await books();
    expect(closed['1000']).toBe(-200);
    expect(closed['1020']).toBeUndefined();
  });

  it('pays from the bank too, and a refunded tip comes off the person who took it', async () => {
    const order = await sell('card', 300);
    await post(`/locations/${loc}/tip-payouts`, {
      membershipId: sam,
      amountMinor: 300,
      method: 'bank',
    });
    await post(
      `/orders/${order.id}/refunds`,
      { method: 'card', reason: 'Cold', includeTips: true },
      owner,
    );
    const t = await tips();
    expect(t.staff).toEqual([expect.objectContaining({ membershipId: sam, owedMinor: -300 })]);
    // What people are owed is always what 2200 holds.
    expect(t.heldMinor).toBe(owedTotal(t));
    expect((await books())['1100']).toBe(-300);
  });
});

describe('who may, and what the database allows', () => {
  it('reads with finance:view and records with finance:manage, business-wide', async () => {
    const member = async (roleKey: string, email: string, locationId?: string) => {
      await post('/staff', {
        displayName: email,
        roleKey,
        email,
        password: 'member-password-1',
        ...(locationId ? { locationId } : {}),
      });
      return loginAs(ctx.app, email, 'member-password-1');
    };
    const manager = await member('manager', 'mgr@alpha.test');
    const local = await member('bookkeeper', 'local@alpha.test', loc);
    const month = today.slice(0, 7);
    for (const path of [
      `/businesses/${biz}/bank`,
      `/businesses/${biz}/bank-match`,
      `/businesses/${biz}/sales-tax?month=${month}`,
      `/locations/${loc}/tips`,
    ]) {
      await fails(api('GET', path, manager), 403, 'MISSING_PERMISSION');
      await fails(api('GET', path, local), 403, 'OUT_OF_SCOPE');
    }
    await fails(
      api('POST', `/locations/${loc}/tip-payouts`, manager, { membershipId: sam, amountMinor: 1 }),
      403,
      'MISSING_PERMISSION',
    );
  });

  it('a record only ever changes by being undone, and is never deleted', async () => {
    await sell('card');
    const { id } = await post(`/businesses/${biz}/card-settlements`, {
      locationId: loc,
      paidOn: today,
      from: today,
      to: today,
      grossMinor: SALE,
      feesMinor: 0,
    });
    const t = schema.cardSettlements;
    const { db, pool } = createDb(process.env.DATABASE_URL!);
    const ownerDb = createDb(process.env.DATABASE_OWNER_URL!);
    try {
      await expectPgError(
        withTenant(db, ORG_A.ids.org, (tx) =>
          tx.update(t).set({ grossMinor: 1 }).where(eq(t.id, id)),
        ),
        /immutable/,
      );
      await expectPgError(
        withTenant(db, ORG_A.ids.org, (tx) => tx.delete(t).where(eq(t.id, id))),
        /permission denied/,
      );
      await expectPgError(ownerDb.db.delete(t).where(eq(t.id, id)), /immutable/);
    } finally {
      await pool.end();
      await ownerDb.pool.end();
    }
  });
});

function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}
