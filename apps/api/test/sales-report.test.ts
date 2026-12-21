import { computeTax, newId } from '@tably/domain';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, withTenant, type Db } from '../src/db';
import { reconcileSales } from '../src/stock/reconcile-job';
import { bearer, createTestApp, loginAs, ORG_A, resetDatabase, STAFF_PIN } from './helpers';

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
let staff: string;
let db: Db;
let ownerDb: Db;
let closeDb: () => Promise<void>;
beforeAll(async () => {
  ctx = await createTestApp();
  const c = createDb(process.env.DATABASE_URL!);
  const o = createDb(process.env.DATABASE_OWNER_URL!);
  db = c.db;
  ownerDb = o.db;
  closeDb = async () => {
    await c.pool.end();
    await o.pool.end();
  };
});
afterAll(async () => {
  await ctx.app.close();
  await closeDb();
});

const api = (
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  token: string,
  payload?: unknown,
) =>
  ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: bearer(token),
    payload: payload as never,
  });
const biz = ORG_A.ids.business;
const loc = ORG_A.ids.location;
const RATE = 88_750;

async function ok(res: Awaited<ReturnType<typeof api>>, status = 200) {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
}
const post = async (path: string, body: unknown, token = owner) =>
  ok(await api('POST', path, token, body), 201);

let m: { pizza: string; wine: string; pizzaCat: string; wineCat: string };

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const tax = await post(`/businesses/${biz}/tax-categories`, { name: 'Sales tax', ratePpm: RATE });
  const pizzaCat = await post(`/businesses/${biz}/menu-categories`, { name: 'Pizza' });
  const wineCat = await post(`/businesses/${biz}/menu-categories`, { name: 'Wine' });
  const item = async (categoryId: string, name: string, basePriceMinor: number) =>
    (
      await post(`/businesses/${biz}/menu-items`, {
        categoryId,
        taxCategoryId: tax.id,
        name,
        basePriceMinor,
        modifierGroupIds: [],
      })
    ).id as string;
  m = {
    pizza: await item(pizzaCat.id, 'Margherita', 1_500),
    wine: await item(wineCat.id, 'Chianti', 1_200),
    pizzaCat: pizzaCat.id,
    wineCat: wineCat.id,
  };
  const pin = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
  });
  staff = pin.json().accessToken;
});

type SoldOrder = { id: string; tradingDay: string; totalMinor: number; lines: { id: string }[] };

async function sell(lines: { menuItemId: string; quantity?: number }[], tipMinor = 0) {
  let order = await post(`/orders`, { locationId: loc, type: 'takeaway', covers: 2 }, staff);
  for (const l of lines)
    order = await post(`/orders/${order.id}/lines`, { course: 1, ...l }, staff);
  order = (
    await ok(await api('POST', `/orders/${order.id}/send`, staff, { version: order.version }))
  ).order;
  const paid = await post(
    `/orders/${order.id}/payments`,
    { method: 'card', amountMinor: order.totalMinor, tipMinor },
    staff,
  );
  expect(paid.order.status).toBe('paid');
  return paid.order as SoldOrder;
}

const summary = async (from: string, to = from, extra = '', token = owner) =>
  api('GET', `/businesses/${biz}/sales-summary?from=${from}&to=${to}${extra}`, token);

describe('sales summary (phase 5 slice 1)', () => {
  it('adds up net, tax, tips and refunds by category, equal to the books', async () => {
    const a = await sell([{ menuItemId: m.pizza, quantity: 2 }, { menuItemId: m.wine }], 500);
    await sell([{ menuItemId: m.pizza }]);
    const day = a.tradingDay;
    await post(`/orders/${a.id}/refunds`, {
      method: 'card',
      reason: 'Corked',
      lines: [{ lineId: a.lines[1]!.id, quantity: 1 }],
    });

    const r = await ok(await summary(day));
    const pizza = computeTax(1_500, RATE);
    const pizza2 = computeTax(3_000, RATE);
    const wine = computeTax(1_200, RATE);
    expect(r.locations).toEqual([{ id: loc, name: ORG_A.locationName }]);
    expect(r.current.totals).toMatchObject({
      orders: 2,
      covers: 4,
      netSalesMinor: 5_700,
      tipsMinor: 500,
    });
    expect(r.current.totals.refunds).toMatchObject({
      count: 1,
      netMinor: 1_200,
      taxMinor: wine.taxMinor,
    });
    expect(r.current).toMatchObject({
      netMinor: 4_500,
      taxMinor: pizza.taxMinor + pizza2.taxMinor,
      tipsMinor: 500,
      averageOrderMinor: 2_850,
    });
    expect(r.current.byDay).toEqual([{ day, orders: 2, netMinor: 4_500 }]);
    expect(r.current.byCategory).toEqual([
      {
        categoryId: m.pizzaCat,
        name: 'Pizza',
        orders: 2,
        units: 3,
        netMinor: 4_500,
        taxMinor: pizza.taxMinor + pizza2.taxMinor,
        grossMinor: 4_500 + pizza.taxMinor + pizza2.taxMinor,
      },
      {
        categoryId: m.wineCat,
        name: 'Wine',
        orders: 1,
        units: 0,
        netMinor: 0,
        taxMinor: 0,
        grossMinor: 0,
      },
    ]);
    expect(r.ledger).toEqual({ netMinor: 4_500, taxMinor: r.current.taxMinor, tipsMinor: 500 });
    expect(r.matchesLedger).toBe(true);
    // the previous period (the day before) had nothing
    expect(r.previous.summary.totals.orders).toBe(0);
    expect(r.previous.to < day).toBe(true);

    // the hourly check agrees
    expect(await withTenant(db, ORG_A.ids.org, (tx) => reconcileSales(tx, biz))).toEqual([]);
  });

  it('the hourly check reports a sale entry the sales report cannot explain', async () => {
    const a = await sell([{ menuItemId: m.pizza }]);
    // A stray "sale" entry with no order behind it (written as the owner, as a broken import would).
    await ownerDb.transaction(async (tx) => {
      const acc = await tx.execute<{ id: string; code: string }>(
        sql`select id, code from accounts where business_id = ${biz} and code in ('1010', '4000')`,
      );
      const of = (code: string) => acc.rows.find((x) => x.code === code)!.id;
      const entry = newId();
      await tx.execute(sql`insert into journal_entries
        (id, org_id, business_id, location_id, entry_date, description, source_type, source_id)
        values (${entry}, ${ORG_A.ids.org}, ${biz}, ${loc}, ${a.tradingDay}, 'Stray sale', 'order', ${newId()})`);
      await tx.execute(sql`insert into journal_lines (org_id, entry_id, line_no, account_id, debit_minor, credit_minor)
        values (${ORG_A.ids.org}, ${entry}, 1, ${of('1010')}, 999, 0),
               (${ORG_A.ids.org}, ${entry}, 2, ${of('4000')}, 0, 999)`);
    });
    const r = await ok(await summary(a.tradingDay));
    expect(r.matchesLedger).toBe(false);
    expect(r.ledger.netMinor).toBe(1_500 + 999);
    const problems = await withTenant(db, ORG_A.ids.org, (tx) => reconcileSales(tx, biz));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ what: 'sales_vs_ledger' });
    expect(problems[0]!.detail).toContain('$15.00 in the sales report, $24.99 in the books');
  });

  it('follows the member’s scope and checks the range', async () => {
    const day = (await sell([{ menuItemId: m.pizza }])).tradingDay;
    const other = await post('/locations', { businessId: biz, name: 'Second Site' });
    await ok(
      await api('POST', '/staff', owner, {
        displayName: 'Mia Manager',
        roleKey: 'manager',
        locationId: loc,
        email: 'mgr@alpha.test',
        password: 'manager-password-1',
        pin: '1359',
      }),
      201,
    );
    const mgr = await loginAs(ctx.app, 'mgr@alpha.test', 'manager-password-1');

    const all = await ok(await summary(day, day, '&compare=none'));
    expect(all.locations.map((l: { name: string }) => l.name)).toEqual([
      ORG_A.locationName,
      'Second Site',
    ]);
    expect(all.previous).toBeNull();
    const own = await ok(await summary(day, day, '', mgr));
    expect(own.locations).toEqual([{ id: loc, name: ORG_A.locationName }]);
    expect(own.current.netMinor).toBe(1_500);
    expect((await summary(day, day, `&locationId=${other.id}`, mgr)).statusCode).toBe(403);
    const second = await ok(await summary(day, day, `&locationId=${other.id}`));
    expect(second.current.totals.orders).toBe(0);

    expect((await summary(day, day, '', staff)).statusCode).toBe(403);
    expect((await summary('2026-02-02', '2026-02-01')).json().error.code).toBe('BAD_RANGE');
    expect((await summary('2024-01-01', '2026-01-01')).json().error.code).toBe('RANGE_TOO_LONG');
  });

  it('keeps each person’s favourite reports', async () => {
    expect(await ok(await api('GET', '/me/report-favourites', owner))).toEqual({ keys: [] });
    expect((await api('PUT', '/me/report-favourites/sales-summary', owner)).statusCode).toBe(204);
    expect((await api('PUT', '/me/report-favourites/sales-summary', owner)).statusCode).toBe(204);
    expect((await api('PUT', '/me/report-favourites/waste', owner)).statusCode).toBe(204);
    expect((await api('PUT', '/me/report-favourites/nope', owner)).statusCode).toBe(400);
    expect(await ok(await api('GET', '/me/report-favourites', owner))).toEqual({
      keys: ['sales-summary', 'waste'],
    });
    expect((await api('DELETE', '/me/report-favourites/sales-summary', owner)).statusCode).toBe(
      204,
    );
    expect(await ok(await api('GET', '/me/report-favourites', owner))).toEqual({ keys: ['waste'] });
  });
});
