import { schema } from '@tably/db/pg';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, withTenant, type Db } from '../src/db';
import { reconcileStock } from '../src/stock/levels';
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
  method: 'GET' | 'POST' | 'PATCH' | 'PUT',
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

interface Menu {
  burger: string;
  cola: string;
  cheese: string;
  table: string;
  beef: { id: string; units: { id: string }[] };
  bun: { id: string };
  cheeseStock: { id: string };
}
let m: Menu;

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const tax = await post(`/businesses/${biz}/tax-categories`, {
    name: 'Sales tax',
    ratePpm: 88_750,
  });
  const cat = await post(`/businesses/${biz}/menu-categories`, { name: 'All' });
  const extras = await post(`/businesses/${biz}/modifier-groups`, {
    name: 'Extras',
    minSelect: 0,
    maxSelect: 1,
    options: [{ name: 'Extra cheese', priceDeltaMinor: 150 }],
  });
  const item = (name: string, basePriceMinor: number, modifierGroupIds: string[] = []) =>
    post(`/businesses/${biz}/menu-items`, {
      categoryId: cat.id,
      taxCategoryId: tax.id,
      name,
      basePriceMinor,
      modifierGroupIds,
    });
  const stock = (name: string, baseUnit: string, extra = {}) =>
    post(`/businesses/${biz}/stock-items`, { name, category: 'food', baseUnit, ...extra });
  m = {
    burger: (await item('Burger', 1_200, [extras.id])).id,
    cola: (await item('Cola', 300)).id,
    cheese: extras.options[0].id,
    table: (await post(`/locations/${loc}/tables`, { name: '12', seats: 4 })).id,
    beef: await stock('Beef', 'g', {
      units: [{ name: 'Case 10 kg', factorMilli: 10_000_000, isDefault: true }],
    }),
    bun: await stock('Bun', 'each'),
    cheeseStock: await stock('Cheddar', 'g'),
  };
  // a burger: 150 g beef and a bun; extra cheese adds 30 g
  await post(`/businesses/${biz}/recipes`, {
    target: { kind: 'menu_item', id: m.burger },
    yieldMilli: 1_000,
    validFrom: '2026-01-01T00:00:00Z',
    lines: [
      { stockItemId: m.beef.id, qtyMilli: 150_000 },
      { stockItemId: m.bun.id, qtyMilli: 1_000 },
    ],
  });
  await post(`/businesses/${biz}/recipes`, {
    target: { kind: 'modifier_option', id: m.cheese },
    yieldMilli: 1_000,
    validFrom: '2026-01-01T00:00:00Z',
    lines: [{ stockItemId: m.cheeseStock.id, qtyMilli: 30_000 }],
  });
  const pin = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
  });
  staff = pin.json().accessToken;
});

/** Opening stock: 10 kg beef for $100, 50 buns for $25, 1 kg cheddar for $12. */
async function firstCount(beefMilli = 10_000_000) {
  const count = await post(`/locations/${loc}/stock-counts`, { kind: 'first' });
  await ok(
    await api('PUT', `/stock-counts/${count.id}/lines`, owner, {
      lines: [
        { stockItemId: m.beef.id, countedMilli: beefMilli, valueMinor: beefMilli / 1_000 },
        { stockItemId: m.bun.id, countedMilli: 50_000, valueMinor: 2_500 },
        { stockItemId: m.cheeseStock.id, countedMilli: 1_000_000, valueMinor: 1_200 },
      ],
    }),
  );
  await ok(await api('POST', `/stock-counts/${count.id}/post`, owner));
}

/** Sell `lines` and pay by card; returns the order id. */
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
  return order.id as string;
}

const levels = async () =>
  Object.fromEntries(
    (await ok(await api('GET', `/locations/${loc}/stock-levels`, owner))).levels.map(
      (l: { stockItemId: string; qtyMilli: number; valueMinor: number }) => [
        l.stockItemId,
        [l.qtyMilli, l.valueMinor],
      ],
    ),
  );
const sourcesOf = async (orderId: string) =>
  (
    await withTenant(db, ORG_A.ids.org, (tx) =>
      tx.execute<{ source_type: string; total: string }>(sql`
        select je.source_type, sum(jl.debit_minor) as total from journal_entries je
        join journal_lines jl on jl.entry_id = je.id
        where je.source_id = ${orderId} group by je.source_type order by je.source_type`),
    )
  ).rows.map((r) => [r.source_type, Number(r.total)]);
const reconcile = () => withTenant(db, ORG_A.ids.org, (tx) => reconcileStock(tx, biz));
const attention = async () => ok(await api('GET', `/locations/${loc}/stock-attention`, owner));

describe('deduction on sale', () => {
  it('starts with the first count, then takes each paid order out of stock with its cost of sales', async () => {
    // before go-live nothing moves
    const early = await sell([{ menuItemId: m.burger }]);
    expect(await sourcesOf(early)).toEqual([['order', expect.any(Number)]]);
    expect(await levels()).toEqual({});

    await firstCount();
    const order = await sell([
      { menuItemId: m.burger, quantity: 2, modifierOptionIds: [m.cheese] },
      { menuItemId: m.cola },
    ]);
    // 300 g beef ($3.00), 2 buns ($1.00), 60 g cheddar (72 cents)
    expect(await levels()).toEqual({
      [m.beef.id]: [9_700_000, 9_700],
      [m.bun.id]: [48_000, 2_400],
      [m.cheeseStock.id]: [940_000, 1_128],
    });
    expect(await sourcesOf(order)).toEqual([
      ['order', expect.any(Number)],
      ['stock_sale', 472],
    ]);
    expect(await reconcile()).toEqual([]);

    // the cola has no recipe: it shows under Needs attention, the sale is fine
    const seen = await attention();
    expect(seen.noRecipe).toEqual([
      { menuItemId: m.cola, name: 'Cola', quantity: 1, netMinor: 300, hasRecipeNow: false },
    ]);
    expect(seen.failed).toEqual([]);
    const moves = await ok(
      await api('GET', `/locations/${loc}/stock-items/${m.beef.id}/movements`, owner),
    );
    expect(moves.movements[0]).toMatchObject({
      kind: 'sale',
      qtyMilli: -300_000,
      valueMinor: -300,
      sourceId: order,
    });
  });

  it('uses the recipe in force when the sale happened', async () => {
    await firstCount();
    // from now on a burger has 200 g; a version that starts tomorrow does not count yet
    await post(`/businesses/${biz}/recipes`, {
      target: { kind: 'menu_item', id: m.burger },
      yieldMilli: 1_000,
      lines: [
        { stockItemId: m.beef.id, qtyMilli: 200_000 },
        { stockItemId: m.bun.id, qtyMilli: 1_000 },
      ],
    });
    await post(`/businesses/${biz}/recipes`, {
      target: { kind: 'menu_item', id: m.burger },
      yieldMilli: 1_000,
      validFrom: new Date(Date.now() + 86_400_000).toISOString(),
      lines: [{ stockItemId: m.beef.id, qtyMilli: 999_000 }],
    });
    await sell([{ menuItemId: m.burger }]);
    expect((await levels())[m.beef.id]).toEqual([9_800_000, 9_800]);
  });

  it('records archived ingredients and failed deductions, and the sale still posts', async () => {
    await firstCount();
    await ok(await api('PATCH', `/stock-items/${m.bun.id}`, owner, { isActive: false }));
    const order = await sell([{ menuItemId: m.burger }]);
    expect((await levels())[m.beef.id]).toEqual([9_850_000, 9_850]);
    expect((await levels())[m.bun.id]).toEqual([50_000, 2_500]);

    // a broken recipe (written past the API's checks): a prepared item made from itself
    const loop = await post(`/businesses/${biz}/stock-items`, {
      name: 'Sauce',
      category: 'food',
      baseUnit: 'g',
      isPrepared: true,
    });
    const [r] = await ownerDb
      .insert(schema.recipes)
      .values({ orgId: ORG_A.ids.org, businessId: biz, stockItemId: loop.id, yieldMilli: 1_000 })
      .returning();
    await ownerDb.insert(schema.recipeLines).values({
      orgId: ORG_A.ids.org,
      recipeId: r!.id,
      position: 0,
      stockItemId: loop.id,
      qtyMilli: 1_000,
    });
    // the API would refuse a recipe using it (RECIPE_CYCLE): write the cola's directly too
    const [cola] = await ownerDb
      .insert(schema.recipes)
      .values({ orgId: ORG_A.ids.org, businessId: biz, menuItemId: m.cola, yieldMilli: 1_000 })
      .returning();
    await ownerDb.insert(schema.recipeLines).values({
      orgId: ORG_A.ids.org,
      recipeId: cola!.id,
      position: 0,
      stockItemId: loop.id,
      qtyMilli: 5_000,
    });
    const broken = await sell([{ menuItemId: m.cola }, { menuItemId: m.burger }]);
    expect(await sourcesOf(broken)).toEqual([['order', expect.any(Number)]]);
    expect((await levels())[m.beef.id]).toEqual([9_850_000, 9_850]); // nothing moved for it

    const seen = await attention();
    expect(seen.failed.map((f: { kind: string; orderId: string }) => [f.kind, f.orderId])).toEqual([
      ['failed', broken],
      ['item_archived', order],
    ]);
    expect(seen.failed[1].message).toContain('Bun');
    expect(await reconcile()).toEqual([]);
  });

  it('sells below zero, then the delivery pays for what was sold before it came', async () => {
    await firstCount(200_000); // 200 g of beef worth $2.00
    await sell([{ menuItemId: m.burger, quantity: 2 }]); // needs 300 g
    expect((await levels())[m.beef.id]).toEqual([-100_000, 0]);
    expect((await attention()).negative).toEqual([
      {
        stockItemId: m.beef.id,
        placeId: expect.any(String),
        placeName: 'Main store',
        qtyMilli: -100_000,
        supplierName: null,
      },
    ]);

    const supplier = await post(`/businesses/${biz}/suppliers`, { name: 'Butcher' });
    const order = await post(`/locations/${loc}/purchase-orders`, {
      supplierId: supplier.id,
      lines: [
        {
          stockItemId: m.beef.id,
          unitId: m.beef.units[0]!.id,
          orderedMilli: 1_000,
          unitPriceMinor: 12_000,
        },
      ],
    });
    await ok(await api('POST', `/purchase-orders/${order.id}/send`, owner));
    const got = await post(`/purchase-orders/${order.id}/receive`, {
      lines: [{ poLineId: order.lines[0].id, receivedMilli: 1_000, unitPriceMinor: 12_000 }],
    });
    // 10 kg for $120: the 100 g already sold costs $1.20, the 9.9 kg left is worth $118.80
    expect((await levels())[m.beef.id]).toEqual([9_900_000, 11_880]);
    expect(await sourcesOf(got.receipt.id)).toEqual([
      ['goods_receipt', 12_000],
      ['stock_shortfall', 120],
    ]);
    expect((await attention()).negative).toEqual([]);
    expect(await reconcile()).toEqual([]);
  });

  it('keeps the issues as a record', async () => {
    await firstCount();
    const order = await sell([{ menuItemId: m.cola }]);
    await expect(
      ownerDb
        .update(schema.stockDeductionIssues)
        .set({ quantity: 9 })
        .where(eq(schema.stockDeductionIssues.orderId, order)),
    ).rejects.toThrow();
  });
});
