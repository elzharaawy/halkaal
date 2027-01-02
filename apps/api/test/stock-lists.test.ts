import {
  addDays,
  csvRows,
  itemsWithoutCostTables,
  purchasingSpendTables,
  recipeLineText,
  tradingDay,
  type ItemsWithoutCost,
  type PurchasingSpend,
  type RecipeChanges,
  type SupplierBills,
  type TransferList,
} from '@tably/domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bearer, createTestApp, loginAs, ORG_A, resetDatabase, STAFF_PIN } from './helpers';

// Transfers and recipe changes across a business, spend by supplier and item, and what has no cost.

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
let today: string;
/** New York's trading day: the same as `today` in London, or still the day before. */
let newYorkDay: string;
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(() => ctx.app.close());

const { business: biz, location: loc } = ORG_A.ids;
const api = (
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
  url: string,
  token: string,
  body?: unknown,
) =>
  ctx.app.inject({ method, url: `/api/v1${url}`, headers: bearer(token), payload: body as never });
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

type Item = { id: string; units: { id: string }[] };
let flour: Item;
let basil: Item;
const stockItem = (name: string, extra: object = {}): Promise<Item> =>
  post(`/businesses/${biz}/stock-items`, {
    name,
    category: 'food',
    baseUnit: 'g',
    units: [{ name: `Bag of ${name}`, factorMilli: 1_000_000, isDefault: true }],
    ...extra,
  });

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const { locations } = await get('/locations');
  const place = locations.find((l: { id: string }) => l.id === loc);
  const now = new Date();
  today = tradingDay(now, place.timezone, place.dayRolloverHour);
  newYorkDay = tradingDay(now, NEW_YORK, place.dayRolloverHour);
  flour = await stockItem('Flour');
  basil = await stockItem('Basil');
});

/** 10 kg flour for $20 and nothing of the rest. */
async function firstCount(at: string) {
  const { items } = await get(`/businesses/${biz}/stock-items`);
  const count = await post(`/locations/${at}/stock-counts`, { kind: 'first' });
  await ok(
    api('PUT', `/stock-counts/${count.id}/lines`, owner, {
      lines: items.map((i: { id: string }) => ({
        stockItemId: i.id,
        countedMilli: i.id === flour.id ? 10_000_000 : 0,
        valueMinor: i.id === flour.id ? 2_000 : null,
      })),
    }),
  );
  await ok(api('POST', `/stock-counts/${count.id}/post`, owner));
}
const NEW_YORK = 'America/New_York';
const venue = async (name: string) =>
  (await post('/locations', { businessId: biz, name, timezone: NEW_YORK })).id as string;
async function localManager(locationId: string) {
  await post('/staff', {
    displayName: 'Lou Local',
    roleKey: 'manager',
    email: 'lou@alpha.test',
    password: 'member-password-1',
    locationId,
  });
  return loginAs(ctx.app, 'lou@alpha.test', 'member-password-1');
}
async function staffToken() {
  const pin = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
  });
  return pin.json().accessToken as string;
}
async function dish(name: string) {
  const { taxCategories, categories } = await get(`/businesses/${biz}/menu`);
  const tax =
    taxCategories[0] ??
    (await post(`/businesses/${biz}/tax-categories`, { name: 'Sales tax', ratePpm: 88_750 }));
  const cat =
    categories[0] ?? (await post(`/businesses/${biz}/menu-categories`, { name: 'Pizza' }));
  return (
    await post(`/businesses/${biz}/menu-items`, {
      categoryId: cat.id,
      taxCategoryId: tax.id,
      name,
      basePriceMinor: 1_500,
    })
  ).id as string;
}
const recipe = (
  kind: string,
  id: string,
  lines: [string, number, number?][],
  extra: object = {},
  token = owner,
) =>
  api('POST', `/businesses/${biz}/recipes`, token, {
    target: { kind, id },
    yieldMilli: 1_000,
    lines: lines.map(([stockItemId, qtyMilli, wastePpm]) => ({ stockItemId, qtyMilli, wastePpm })),
    ...extra,
  });

describe('past transfers', () => {
  it('lists them across locations, by direction, item and day, within scope', async () => {
    const other = await venue('Second Venue');
    const third = await venue('Third Venue');
    for (const at of [loc, other, third]) await firstCount(at);
    const send = (from: string, to: string, qtyMilli: number, note?: string) =>
      post(`/locations/${from}/stock-transfers`, {
        toLocationId: to,
        stockItemId: flour.id,
        qtyMilli,
        note,
      });
    await send(loc, other, 2_000_000, 'Short on Friday');
    await send(other, loc, 1_000_000);
    await send(other, third, 500_000);
    const list = (q = '', token = owner): Promise<TransferList> =>
      get(`/businesses/${biz}/stock-transfers?from=${newYorkDay}&to=${today}${q}`, token);
    const all = await list();
    expect(all.total).toBe(3);
    expect(all.valueMinor).toBe(400 + 200 + 100);
    expect(all.rows[2]).toMatchObject({
      stockItemName: 'Flour',
      baseUnit: 'g',
      fromLocationId: loc,
      toLocationName: 'Second Venue',
      qtyMilli: 2_000_000,
      valueMinor: 400,
      note: 'Short on Friday',
    });
    expect((await list(`&locationId=${loc}`)).total).toBe(2);
    expect((await list(`&locationId=${loc}&direction=out`)).valueMinor).toBe(400);
    expect((await list(`&locationId=${loc}&direction=in`)).valueMinor).toBe(200);
    expect((await list('&q=flo')).total).toBe(3);
    expect((await list('&q=basil')).total).toBe(0);
    expect((await list('&limit=1&offset=1')).rows[0]!.valueMinor).toBe(200);
    const before = addDays(newYorkDay, -1);
    expect(
      (await get(`/businesses/${biz}/stock-transfers?from=${before}&to=${before}`)).total,
    ).toBe(0);
    // One location's manager sees what left it or came to it.
    const lou = await localManager(third);
    expect((await list('', lou)).total).toBe(1);
    await fails(
      api(
        'GET',
        `/businesses/${biz}/stock-transfers?from=${today}&to=${today}`,
        await staffToken(),
      ),
      403,
      'FORBIDDEN',
    );
  });
});

describe('recipe changes', () => {
  it('shows what each new version changed, over every recipe', async () => {
    const pizza = await dish('Margherita');
    const dough = await stockItem('Dough', { isPrepared: true });
    await ok(
      recipe('menu_item', pizza, [
        [flour.id, 125_000],
        [basil.id, 4_000],
      ]),
      201,
    );
    await ok(
      recipe('stock_item', dough.id, [[flour.id, 1_000_000]], { yieldMilli: 1_600_000 }),
      201,
    );
    await ok(
      recipe(
        'menu_item',
        pizza,
        [
          [flour.id, 140_000, 30_000],
          [dough.id, 250_000],
        ],
        { note: 'New dough' },
      ),
      201,
    );
    await ok(
      recipe('stock_item', dough.id, [[flour.id, 1_000_000]], { yieldMilli: 1_500_000 }),
      201,
    );
    const list = (q = ''): Promise<RecipeChanges> => get(`/businesses/${biz}/recipe-changes?${q}`);
    const all = await list();
    expect(all.total).toBe(4);
    expect(all.rows.map((r) => [r.name, r.first])).toEqual([
      ['Dough', false],
      ['Margherita', false],
      ['Dough', true],
      ['Margherita', true],
    ]);
    expect(all.rows[0]).toMatchObject({
      yield: { from: 1_600_000, to: 1_500_000 },
      lines: [],
      baseUnit: 'g',
      context: 'Prepared item',
    });
    expect(all.rows[1]!.note).toBe('New dough');
    expect(all.rows[1]!.lines.map(recipeLineText)).toEqual([
      'Flour 125 g → 140 g + 3% waste',
      'Dough added, 250 g',
      'Basil taken out',
    ]);
    expect((await list('kind=stock_item')).total).toBe(2);
    expect((await list('q=marg&limit=1&offset=1')).rows.map((r) => r.first)).toEqual([true]);
    await fails(
      api('GET', `/businesses/${biz}/recipe-changes`, await staffToken()),
      403,
      'FORBIDDEN',
    );
  });
});

describe('purchasing spend', () => {
  it('adds deliveries, bills and credits up by supplier and item, equal to the bills', async () => {
    const other = await venue('Second Venue');
    const supplier = (name: string, extra: object = {}) =>
      post(`/businesses/${biz}/suppliers`, { name, paymentTermsDays: 14, ...extra });
    const molino = await supplier('Molino');
    const greens = await supplier('Greens');
    const clean = await supplier('CleanCo', { expenseOnly: true });
    const deliver = async (
      at: string,
      supplierId: string,
      item: Item,
      qty: number,
      price: number,
      extraMinor = 0,
    ) => {
      const po = await post(`/locations/${at}/purchase-orders`, {
        supplierId,
        lines: [
          {
            stockItemId: item.id,
            unitId: item.units[0]!.id,
            orderedMilli: qty * 1_000,
            unitPriceMinor: price,
          },
        ],
      });
      await post(`/purchase-orders/${po.id}/send`, {}, 200);
      await post(`/purchase-orders/${po.id}/receive`, {
        lines: [{ poLineId: po.lines[0].id, receivedMilli: qty * 1_000, unitPriceMinor: price }],
        extraMinor,
      });
    };
    await deliver(loc, molino.id, flour, 10, 200, 150);
    await deliver(other, molino.id, flour, 5, 220);
    await deliver(loc, greens.id, basil, 2, 1_000);
    await post(`/locations/${loc}/supplier-bills`, {
      supplierId: clean.id,
      description: 'Soap',
      amountMinor: 4_000,
      billDate: today,
    });
    const { bills }: SupplierBills = await get(`/locations/${loc}/supplier-bills`);
    const greensBill = bills.find((b) => b.supplierName === 'Greens')!;
    await post(`/supplier-bills/${greensBill.id}/credits`, {
      amountMinor: 500,
      reason: 'Wilted',
      stockItemId: basil.id,
      qtyMilli: 0,
    });

    const spend = (q = '', token = owner): Promise<PurchasingSpend> =>
      get(`/businesses/${biz}/purchasing-spend?from=${newYorkDay}&to=${today}${q}`, token);
    const all = await spend();
    expect(all.suppliers.map((s) => [s.name, s.deliveries, s.totalMinor])).toEqual([
      ['CleanCo', 0, 4_000],
      ['Molino', 2, 2_000 + 150 + 1_100],
      ['Greens', 1, 1_500],
    ]);
    expect(all.items).toMatchObject([
      { name: 'Flour', deliveries: 2, qtyMilli: 15_000_000, valueMinor: 3_250, creditsMinor: 0 },
      { name: 'Basil', deliveries: 1, qtyMilli: 2_000_000, valueMinor: 2_000, creditsMinor: 500 },
    ]);
    // Goods and their share of tax and delivery, seen from both sides.
    expect(all.items.reduce((n, i) => n + i.valueMinor, 0)).toBe(
      all.suppliers.reduce((n, s) => n + s.goodsMinor + s.extraMinor, 0),
    );
    const here = await spend(`&locationId=${loc}`);
    const billed = ((await get(`/locations/${loc}/supplier-bills`)) as SupplierBills).bills.reduce(
      (n, b) => n + b.totalMinor - b.creditedMinor,
      0,
    );
    expect(here.suppliers.reduce((n, s) => n + s.totalMinor, 0)).toBe(billed);

    const one = await spend(`&supplierId=${molino.id}`);
    expect(one.suppliers.map((s) => s.name)).toEqual(['Molino']);
    expect(one.items.map((i) => i.name)).toEqual(['Flour']);
    expect(one.choices).toHaveLength(3);
    const rows = csvRows(purchasingSpendTables(one));
    expect(rows[1]).toEqual(['Molino', '2', '31.00', '1.50', '0.00', '0.00', '32.50']);
    expect(rows[4]!.slice(0, 6)).toEqual(['Flour', 'Food', '2', '15.0 kg', '$2.17 / kg', '32.50']);

    const lou = await localManager(other);
    expect((await spend('', lou)).suppliers.map((s) => s.totalMinor)).toEqual([1_100]);
    await fails(
      api(
        'GET',
        `/businesses/${biz}/purchasing-spend?from=${today}&to=${today}`,
        await staffToken(),
      ),
      403,
      'FORBIDDEN',
    );
  });
});

describe('items without a cost', () => {
  it('names the stock and the dishes, and clears when a price comes in', async () => {
    const dough = await stockItem('Dough', { isPrepared: true });
    await stockItem('Sauce', { isPrepared: true });
    await firstCount(loc);
    const pizza = await dish('Margherita');
    await dish('Focaccia');
    const plain = await dish('Bread');
    await ok(recipe('menu_item', plain, [[flour.id, 125_000]]), 201);
    await ok(
      recipe(
        'stock_item',
        dough.id,
        [
          [flour.id, 900_000],
          [basil.id, 10_000],
        ],
        {
          yieldMilli: 1_500_000,
        },
      ),
      201,
    );
    await ok(recipe('menu_item', pizza, [[dough.id, 250_000]]), 201);
    const report = (): Promise<ItemsWithoutCost> => get(`/locations/${loc}/items-without-cost`);
    const r = await report();
    expect(r.checked).toEqual({ stock: 4, menu: 3 });
    expect(r.stock.map((s) => [s.name, s.reason, s.usedIn, s.missing])).toEqual([
      ['Basil', 'no_price', 1, []],
      ['Dough', 'incomplete', 1, ['Basil']],
      ['Sauce', 'no_recipe', 0, []],
    ]);
    expect(r.menu.map((m) => [m.name, m.reason, m.missing])).toEqual([
      ['Focaccia', 'no_recipe', []],
      ['Margherita', 'incomplete', ['Basil']],
    ]);
    expect(csvRows(itemsWithoutCostTables(r))).toHaveLength(4 + 1 + 3);

    const s = await post(`/businesses/${biz}/suppliers`, { name: 'Greens', paymentTermsDays: 7 });
    await ok(
      api('POST', `/suppliers/${s.id}/items`, owner, {
        stockItemId: basil.id,
        unitId: basil.units[0]!.id,
        priceMinor: 1_000,
      }),
      201,
    );
    const after = await report();
    expect(after.stock.map((x) => x.name)).toEqual(['Sauce']);
    expect(after.menu.map((x) => x.name)).toEqual(['Focaccia']);
    await fails(
      api('GET', `/locations/${loc}/items-without-cost`, await staffToken()),
      403,
      'FORBIDDEN',
    );
  });
});
