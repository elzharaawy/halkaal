import { schema } from '@tably/db/pg';
import {
  type NavCounts,
  type Order,
  type Receipt,
  type SecondCurrency,
  unpaidMark,
} from '@tably/domain';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../src/db';
import { bearer, createTestApp, loginAs, ORG_A, ORG_B, resetDatabase, STAFF_PIN } from './helpers';

/*
 * The second currency on printed bills (docs/phase-9-plan.md §8): a line to read, never money. A bill keeps the rate of its
 * first print. money-agrees.test.ts prints bills too and finds the same books; relay-sync.test.ts has the Relay's side.
 */

let ctx: Awaited<ReturnType<typeof createTestApp>>;
const owners = createDb(process.env.DATABASE_OWNER_URL!);
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
  await owners.pool.end();
});

const { business: biz, location: loc } = ORG_A.ids;
const PASSWORD = 'member-password-1';
let owner: string;
let till: string;
let item: string;

const api = (
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
  url: string,
  token: string,
  body?: unknown,
) =>
  ctx.app.inject({ method, url: `/api/v1${url}`, headers: bearer(token), payload: body as never });
type Res = ReturnType<typeof api>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function ok<T = any>(res: Res): Promise<T> {
  const r = await res;
  expect(r.statusCode, r.body).toBeLessThan(300);
  return r.json();
}
async function fails(res: Res, status: number, code: string) {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  expect(r.json().error.code).toBe(code);
}
const path = `/businesses/${biz}/second-currency`;
const rate = (rateMilli: number, token = owner, confirmJump = false) =>
  api('PUT', `${path}/rate`, token, { rateMilli, confirmJump });
const set = (enabled: boolean, step: number, token = owner) =>
  api('PUT', path, token, { enabled, step });
const now = (token = owner) => ok<SecondCurrency>(api('GET', path, token));
const on = async (rateMilli = 571_500, step = 100) => {
  await ok(rate(rateMilli));
  await ok(set(true, step));
};

/** A bill of $53.00 and its tax, $57.70, sent and paid by card. */
async function bill(pay = true) {
  const o = await ok<Order>(
    api('POST', '/orders', till, { locationId: loc, type: 'takeaway', covers: 1 }),
  );
  await ok(
    api('POST', `/orders/${o.id}/lines`, till, { menuItemId: item, quantity: 1, course: 1 }),
  );
  await ok(api('POST', `/orders/${o.id}/send`, till, {}));
  if (pay)
    await ok(
      api('POST', `/orders/${o.id}/payments`, till, {
        method: 'card',
        amountMinor: 5770,
        reference: 'A1',
      }),
    );
  return o.id;
}
const look = (id: string, token = till) => ok<Receipt>(api('GET', `/orders/${id}/receipt`, token));
const print = (id: string, token = till) =>
  ok<Receipt>(api('POST', `/orders/${id}/receipt/printing`, token, {}));
const kept = () => owners.db.select().from(schema.receiptRates);

async function person(name: string, roleKey: string, locationId: string | null = null) {
  const email = `${name.toLowerCase()}@alpha.test`;
  await ok(
    api('POST', '/staff', owner, {
      displayName: name,
      roleKey,
      email,
      password: PASSWORD,
      locationId,
    }),
  );
  return loginAs(ctx.app, email, PASSWORD);
}

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const add = (what: string, body: unknown) =>
    ok(api('POST', `/businesses/${biz}/${what}`, owner, body));
  const tax = await add('tax-categories', { name: 'Sales tax', ratePpm: 88_750 });
  const food = await add('menu-categories', { name: 'Food' });
  item = (
    await add('menu-items', {
      categoryId: food.id,
      taxCategoryId: tax.id,
      name: 'Feast',
      basePriceMinor: 5300,
    })
  ).id;
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
  });
  till = res.json().accessToken as string;
});

describe('a printed bill', () => {
  it('has no second line, and keeps no rate, for a business that never turned it on', async () => {
    const id = await bill();
    expect((await look(id)).second).toBeNull();
    expect((await print(id)).second).toBeNull();
    // A rate alone does not turn it on.
    await ok(rate(571_500));
    expect((await print(id)).second).toBeNull();
    expect(await kept()).toEqual([]);
  });

  it('keeps the rate of its first print, whatever the rate and the rounding are later', async () => {
    await on();
    const id = await bill();
    const first = { currency: 'SOS', amount: 33_000, rateMilli: 571_500 };
    // Looking saves nothing: until the first print it follows the rate.
    expect((await look(id)).second).toEqual({ ...first, kept: false });
    await ok(rate(580_000));
    expect((await look(id)).second).toMatchObject({ amount: 33_500, kept: false });
    await ok(rate(571_500));
    expect((await print(id)).second).toEqual({ ...first, kept: true });
    await ok(rate(602_000));
    await ok(set(true, 1000));
    expect((await print(id)).second).toEqual({ ...first, kept: true });
    expect((await look(id)).second).toEqual({ ...first, kept: true });
    // Another bill gets today's: 57.70 × 602 = 34,735.4.
    expect((await print(await bill())).second).toMatchObject({
      amount: 35_000,
      rateMilli: 602_000,
    });
    // Turned off: what was printed stays as it was printed, new bills have no line.
    await ok(set(false, 1000));
    expect((await print(id)).second).toEqual({ ...first, kept: true });
    expect((await print(await bill())).second).toBeNull();
    expect(await kept()).toHaveLength(2);
  });

  it('printed before payment is not paid, keeps its rate for the receipt, and moves no money', async () => {
    await on();
    const id = await bill(false);
    const entries = async () =>
      (await owners.db.execute(sql`select count(*) from journal_entries`)).rows;
    const before = await entries();
    // As the till does it: asked for first, whatever version the order has by now, then printed.
    const asked = await ok<Order>(api('PATCH', `/orders/${id}`, till, { billRequested: true }));
    expect(asked.billRequestedAt).toEqual(expect.any(String));
    const paper = await print(id);
    expect(unpaidMark(paper)).toBe('NOT PAID');
    expect(paper).toMatchObject({ balanceMinor: 5770, paidMinor: 0, second: { kept: true } });
    expect(await entries()).toEqual(before);

    await ok(rate(602_000));
    await ok(
      api('POST', `/orders/${id}/payments`, till, {
        method: 'card',
        amountMinor: 5770,
        reference: 'A1',
      }),
    );
    const receipt = await print(id);
    expect(unpaidMark(receipt)).toBeNull();
    expect(receipt.second).toEqual(paper.second);
    // A tablet still showing the bill cannot mark it as asked for any more.
    await fails(api('PATCH', `/orders/${id}`, till, { billRequested: true }), 409, 'ORDER_CLOSED');
  });

  it('is kept once when two tablets print it at the same time', async () => {
    await on();
    const id = await bill();
    const both = await Promise.all([print(id), print(id), print(id)]);
    expect(new Set(both.map((r) => JSON.stringify(r.second))).size).toBe(1);
    expect(await kept()).toMatchObject([
      { orderId: id, rateMilli: 571_500, step: 100, source: 'browser', byName: expect.any(String) },
    ]);
  });

  it('follows a bill that grew after its first print, at the kept rate', async () => {
    await on();
    const id = await bill(false);
    expect((await print(id)).second).toMatchObject({ amount: 33_000 });
    await ok(rate(602_000));
    await ok(
      api('POST', `/orders/${id}/lines`, till, { menuItemId: item, quantity: 1, course: 1 }),
    );
    // $115.41: tax is worked out per line. × 571.5 = 65,956.8…
    const r = await print(id);
    expect(r.second).toMatchObject({ rateMilli: 571_500, kept: true });
    expect(Math.abs(r.second!.amount - (r.totalMinor * 571.5) / 100)).toBeLessThanOrEqual(50);
  });

  it('changes nothing in the books, on the order or in its payments', async () => {
    const state = async () =>
      (
        await owners.db.execute(sql`select (select count(*) from journal_entries) as entries,
          (select coalesce(sum(debit_minor), 0) from journal_lines) as debits, (select count(*) from payments) as payments,
          (select sum(version) from orders) as versions, (select count(*) from stock_movements) as moves`)
      ).rows[0];
    const id = await bill();
    const before = await state();
    await on();
    await print(id);
    await ok(rate(580_000));
    await print(id);
    expect(await state()).toEqual(before);
    for (const q of [
      'update receipt_rates set rate_milli = 1',
      'delete from receipt_rates',
      'update currency_rates set rate_milli = 1',
      'delete from currency_rates',
    ])
      await expect(owners.db.execute(sql.raw(q)), q).rejects.toThrow();
  });
});

describe('the rate', () => {
  it('is kept with who and when, each time, and never changed', async () => {
    await fails(set(true, 100), 409, 'NO_RATE');
    await ok(rate(570_000));
    await ok(set(true, 100));
    await ok(rate(570_000));
    await ok(set(true, 500));
    await ok(set(true, 500));
    await ok(set(false, 100));
    const s = await now();
    expect(s.history.map((h) => [h.what, h.rateMilli, h.step])).toEqual([
      [['off', 'rounding'], 570_000, 100],
      [['rounding'], 570_000, 500],
      [['same_rate'], 570_000, 100],
      [['on'], 570_000, 100],
      [['rate'], 570_000, 100],
    ]);
    expect(new Set(s.history.map((h) => h.byName)).size).toBe(1);
    expect(s).toMatchObject({ enabled: false, old: false, rateSetBy: s.history[0]!.byName });
  });

  it('far from the last one is asked about again', async () => {
    await on();
    await fails(rate(5_715_000), 409, 'RATE_JUMP');
    expect((await now()).rateMilli).toBe(571_500);
    await ok(rate(5_715_000, owner, true));
    expect((await now()).rateMilli).toBe(5_715_000);
    for (const bad of [0, -5, 1.5, 1_000_000_001])
      await fails(rate(bad, owner, true), 400, 'VALIDATION_ERROR');
    await fails(set(true, 7), 400, 'VALIDATION_ERROR');
  });

  it('is old after a day, also when the rounding changed since, and is counted until it is typed again', async () => {
    const counted = async (token = owner) =>
      (await ok<NavCounts>(api('GET', '/me/nav-counts', token))).oldRates;
    await on();
    expect(await counted()).toBe(0);
    await owners.db.execute(sql`alter table currency_rates disable trigger all`);
    await owners.db
      .update(schema.currencyRates)
      .set({ rateSetAt: new Date(Date.now() - 25 * 3_600_000) });
    await owners.db.execute(sql`alter table currency_rates enable trigger all`);
    expect((await now()).old).toBe(true);
    await ok(set(true, 500));
    expect((await now()).old).toBe(true);
    expect(await counted()).toBe(1);
    // Bills are printed all the same.
    expect((await print(await bill())).second).toMatchObject({ rateMilli: 571_500 });
    await ok(rate(571_500));
    expect((await now()).old).toBe(false);
    expect(await counted()).toBe(0);
    await ok(set(false, 500));
    expect(await counted()).toBe(0);
  });
});

describe('who may', () => {
  it('a manager of one venue types the rate, and only the owner turns it on', async () => {
    const ana = await person('Ana', 'manager', loc);
    await ok(rate(571_500, ana));
    await fails(set(true, 100, ana), 403, 'MISSING_PERMISSION');
    await ok(set(true, 100));
    expect((await now(ana)).history[0]!.what).toEqual(['on']);
    // Two at once: both are kept, one after the other.
    await Promise.all([ok(rate(572_000, ana)), ok(rate(573_000))]);
    expect((await now()).history).toHaveLength(4);
  });

  it('nobody else, and nobody of another organisation', async () => {
    await on();
    const id = await bill();
    const waiter = till;
    const books = await person('Bea', 'bookkeeper');
    for (const [token, code] of [
      [waiter, 'FORBIDDEN'],
      [books, 'MISSING_PERMISSION'],
    ] as const) {
      await fails(api('GET', path, token), 403, code);
      await fails(rate(571_500, token), 403, code);
    }
    const other = await loginAs(ctx.app, ORG_B.ownerEmail);
    for (const res of [api('GET', path, other), rate(571_500, other), set(false, 100, other)])
      expect([403, 404]).toContain((await res).statusCode);
    await fails(api('POST', `/orders/${id}/receipt/printing`, other, {}), 404, 'NOT_FOUND');
    expect((await now()).enabled).toBe(true);
    expect(await kept()).toEqual([]);
  });

  it('a bill of another venue is not printed by somebody of this one', async () => {
    await on();
    const id = await bill();
    const second = await ok(
      api('POST', '/locations', owner, {
        businessId: biz,
        name: 'Soho',
        timezone: 'Europe/London',
      }),
    );
    const eve = await person('Eve', 'manager', second.id);
    await fails(api('POST', `/orders/${id}/receipt/printing`, eve, {}), 403, 'OUT_OF_SCOPE');
    expect(await kept()).toEqual([]);
  });
});
