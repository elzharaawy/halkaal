import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../src/db';
import { reconcileEveryBusiness } from '../src/stock/reconcile-job';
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
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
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

async function ok(res: Awaited<ReturnType<typeof api>>, status = 200) {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
}
const post = async (path: string, body: unknown, token = owner) =>
  ok(await api('POST', path, token, body), 201);

let m: { burger: string; cola: string; cheese: string; beef: string; bun: string; cheddar: string };

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const tax = await post(`/businesses/${biz}/tax-categories`, { name: 'Sales tax', ratePpm: 0 });
  const cat = await post(`/businesses/${biz}/menu-categories`, { name: 'All' });
  const extras = await post(`/businesses/${biz}/modifier-groups`, {
    name: 'Extras',
    minSelect: 0,
    maxSelect: 1,
    options: [{ name: 'Extra cheese', priceDeltaMinor: 150 }],
  });
  const item = async (name: string, basePriceMinor: number, modifierGroupIds: string[] = []) =>
    (
      await post(`/businesses/${biz}/menu-items`, {
        categoryId: cat.id,
        taxCategoryId: tax.id,
        name,
        basePriceMinor,
        modifierGroupIds,
      })
    ).id as string;
  const stock = async (name: string, baseUnit: string) =>
    (await post(`/businesses/${biz}/stock-items`, { name, category: 'food', baseUnit }))
      .id as string;
  m = {
    burger: await item('Burger', 1_200, [extras.id]),
    cola: await item('Cola', 300),
    cheese: extras.options[0].id,
    beef: await stock('Beef', 'g'),
    bun: await stock('Bun', 'each'),
    cheddar: await stock('Cheddar', 'g'),
  };
  await post(`/businesses/${biz}/recipes`, {
    target: { kind: 'menu_item', id: m.burger },
    yieldMilli: 1_000,
    validFrom: '2026-01-01T00:00:00Z',
    lines: [
      { stockItemId: m.beef, qtyMilli: 150_000 },
      { stockItemId: m.bun, qtyMilli: 1_000 },
    ],
  });
  await post(`/businesses/${biz}/recipes`, {
    target: { kind: 'modifier_option', id: m.cheese },
    yieldMilli: 1_000,
    validFrom: '2026-01-01T00:00:00Z',
    lines: [{ stockItemId: m.cheddar, qtyMilli: 30_000 }],
  });
  const pin = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
  });
  staff = pin.json().accessToken;
});

/** Opening stock: beef at $1.00 / 100 g (10 kg = $100 by default), 50 buns for $25, 1 kg cheddar for $12. */
async function firstCount(beefMilli = 10_000_000) {
  const count = await post(`/locations/${loc}/stock-counts`, { kind: 'first' });
  await ok(
    await api('PUT', `/stock-counts/${count.id}/lines`, owner, {
      lines: [
        { stockItemId: m.beef, countedMilli: beefMilli, valueMinor: beefMilli / 1_000 },
        { stockItemId: m.bun, countedMilli: 50_000, valueMinor: 2_500 },
        { stockItemId: m.cheddar, countedMilli: 1_000_000, valueMinor: 1_200 },
      ],
    }),
  );
  await ok(await api('POST', `/stock-counts/${count.id}/post`, owner));
}

async function sell(
  lines: { menuItemId: string; quantity?: number; modifierOptionIds?: string[] }[],
) {
  let order = await post(`/orders`, { locationId: loc, type: 'takeaway', covers: 1 }, staff);
  for (const l of lines)
    order = await post(`/orders/${order.id}/lines`, { course: 1, ...l }, staff);
  order = (
    await ok(await api('POST', `/orders/${order.id}/send`, staff, { version: order.version }))
  ).order;
  const paid = await post(
    `/orders/${order.id}/payments`,
    { method: 'card', amountMinor: order.totalMinor },
    staff,
  );
  expect(paid.order.status).toBe('paid');
  return paid.order as { id: string; tradingDay: string; lines: { id: string }[] };
}

const report = async (range = '7d') =>
  ok(await api('GET', `/locations/${loc}/inventory-report?range=${range}`, owner));
const itemOf = (r: { items: { stockItemId: string }[] }, id: string) =>
  r.items.find((i) => i.stockItemId === id) as unknown as Record<string, number>;

/** One delivery of a 25 kg sack of flour at a price, from one supplier. */
async function deliver(
  supplierId: string,
  flour: { id: string; units: { id: string }[] },
  price: number,
) {
  const order = await post(`/locations/${loc}/purchase-orders`, {
    supplierId,
    lines: [
      {
        stockItemId: flour.id,
        unitId: flour.units[0]!.id,
        orderedMilli: 1_000,
        unitPriceMinor: price,
      },
    ],
  });
  await ok(await api('POST', `/purchase-orders/${order.id}/send`, owner));
  await post(`/purchase-orders/${order.id}/receive`, {
    lines: [{ poLineId: order.lines[0].id, receivedMilli: 1_000, unitPriceMinor: price }],
  });
}

describe('inventory reports (phase 4 slice 8)', () => {
  it('splits usage into sold, waste and count, so theoretical + waste + count = actual', async () => {
    await firstCount();
    await sell([{ menuItemId: m.burger, quantity: 2 }, { menuItemId: m.cola }]); // 300 g beef, 2 buns
    await post(`/locations/${loc}/stock-waste`, {
      stockItemId: m.beef,
      qtyMilli: 200_000,
      reason: 'spoiled',
    });
    await post(`/locations/${loc}/stock-waste`, {
      stockItemId: m.bun,
      qtyMilli: 1_000,
      reason: 'dropped',
    });
    // a count finds 100 g of beef less than expected (9.5 kg)
    const count = await post(`/locations/${loc}/stock-counts`, { kind: 'regular' });
    await ok(
      await api('PUT', `/stock-counts/${count.id}/lines`, owner, {
        lines: [
          { stockItemId: m.beef, countedMilli: 9_400_000 },
          { stockItemId: m.bun, countedMilli: 47_000 },
          { stockItemId: m.cheddar, countedMilli: 1_000_000 },
        ],
      }),
    );
    await ok(await api('POST', `/stock-counts/${count.id}/submit`, owner, {}));
    await ok(await api('POST', `/stock-counts/${count.id}/post`, owner));

    const r = await report('7d');
    expect(r.salesNetMinor).toBe(2 * 1_200 + 300);
    expect(r.soldWithoutRecipe).toBe(1); // the cola
    expect(itemOf(r, m.beef)).toMatchObject({
      openingMilli: 10_000_000, // the first count is inside the range
      openingValueMinor: 10_000,
      soldMilli: 300_000,
      soldValueMinor: 300,
      wasteMilli: 200_000,
      wasteValueMinor: 200,
      countMilli: 100_000,
      countValueMinor: 100,
      onHandMilli: 9_400_000,
      valueMinor: 9_400,
    });
    expect(itemOf(r, m.bun)).toMatchObject({ soldMilli: 2_000, wasteMilli: 1_000, countMilli: 0 });
    expect(r.theoreticalMinor).toBe(300 + 100);
    expect(r.actualMinor).toBe(300 + 100 + 200 + 50 + 100); // sold, waste, the count loss
    expect(r.waste).toEqual([
      { reason: 'spoiled', entries: 1, valueMinor: 200 },
      { reason: 'dropped', entries: 1, valueMinor: 50 },
    ]);
    // every row adds up: opening + received + transfers - used = closing
    for (const i of r.items) {
      expect(
        i.openingMilli +
          i.receivedMilli +
          i.transferMilli -
          i.soldMilli -
          i.wasteMilli -
          i.countMilli,
      ).toBe(i.onHandMilli);
      expect(
        i.openingValueMinor +
          i.receivedValueMinor +
          i.transferValueMinor -
          i.soldValueMinor -
          i.wasteValueMinor -
          i.countValueMinor,
      ).toBe(i.valueMinor);
    }

    // since the count: nothing has moved, so the opening is what is on hand
    const since = await report('count');
    expect(since.lastCountAt).not.toBeNull();
    expect(since.theoreticalMinor).toBe(0);
    expect(since.actualMinor).toBe(0);
    expect(itemOf(since, m.beef)).toMatchObject({
      openingMilli: 9_400_000,
      soldMilli: 0,
      countMilli: 0,
    });
  });

  it('lists price changes between deliveries of the same item, unit and supplier', async () => {
    await firstCount();
    const flour = await post(`/businesses/${biz}/stock-items`, {
      name: 'Flour',
      category: 'food',
      baseUnit: 'g',
      units: [{ name: 'Sack 25 kg', factorMilli: 25_000_000, isDefault: true }],
    });
    const s = await post(`/businesses/${biz}/suppliers`, { name: 'Molino', paymentTermsDays: 14 });
    await deliver(s.id, flour, 2_000);
    await deliver(s.id, flour, 2_000);
    await deliver(s.id, flour, 2_200);
    const r = await report('30d');
    expect(r.priceChanges).toEqual([
      expect.objectContaining({
        supplierName: 'Molino',
        stockItemId: flour.id,
        unitName: 'Sack 25 kg',
        previousMinor: 2_000,
        priceMinor: 2_200,
        changePpm: 100_000,
      }),
    ]);
    expect(itemOf(r, flour.id)).toMatchObject({
      receivedMilli: 75_000_000,
      receivedValueMinor: 6_200,
    });
  });

  it('keeps reconciliations: by hand, from the hourly job, and when the books disagree', async () => {
    await firstCount();
    const latest = async () =>
      (await ok(await api('GET', `/locations/${loc}/stock-reconciliation`, owner))).reconciliation;
    expect(await latest()).toBeNull();
    const byHand = await post(`/locations/${loc}/stock-reconciliations`, {});
    expect(byHand).toMatchObject({ businessId: biz, ok: true, problems: [] });
    expect(byHand.byName).toBeTruthy();

    // the cached level drifts from its movements (only the owner role could do this)
    await ownerDb.execute(
      sql`update stock_levels set value_minor = value_minor + 1 where stock_item_id = ${m.beef}`,
    );
    const job = await reconcileEveryBusiness(db);
    expect(job.checked).toBeGreaterThanOrEqual(1);
    expect(job.failed).toBeGreaterThanOrEqual(1);
    const found = await latest();
    expect(found).toMatchObject({ ok: false, byName: null });
    expect(found.problems.map((p: { what: string }) => p.what)).toEqual(
      expect.arrayContaining(['level_vs_movements', 'value_vs_ledger']),
    );

    // a device's staff session cannot read reports
    expect((await api('GET', `/locations/${loc}/inventory-report`, staff)).statusCode).toBe(403);
  });
});
