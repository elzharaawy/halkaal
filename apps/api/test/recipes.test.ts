import { schema } from '@tably/db/pg';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../src/db';
import {
  bearer,
  createTestApp,
  expectPgError,
  loginAs,
  ORG_A,
  ORG_B,
  resetDatabase,
} from './helpers';

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
let ownerDb: Db;
let closeDb: () => Promise<void>;
beforeAll(async () => {
  ctx = await createTestApp();
  const o = createDb(process.env.DATABASE_OWNER_URL!);
  ownerDb = o.db;
  closeDb = () => o.pool.end();
});
afterAll(async () => {
  await ctx.app.close();
  await closeDb();
});
beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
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
const post = async (path: string, body: unknown) => ok(await api('POST', path, owner, body), 201);

async function fixtures() {
  const tax = await post(`/businesses/${biz}/tax-categories`, {
    name: 'Sales tax',
    ratePpm: 88_750,
  });
  const category = await post(`/businesses/${biz}/menu-categories`, { name: 'Pizza' });
  const group = await post(`/businesses/${biz}/modifier-groups`, {
    name: 'Extras',
    minSelect: 0,
    maxSelect: 2,
    options: [
      { name: 'Extra mozzarella', priceDeltaMinor: 200 },
      { name: 'Takeaway', priceDeltaMinor: 0 },
    ],
  });
  const pizza = await post(`/businesses/${biz}/menu-items`, {
    categoryId: category.id,
    taxCategoryId: tax.id,
    name: 'Margherita',
    basePriceMinor: 1_400,
    modifierGroupIds: [group.id],
  });
  const item = (name: string, category: string, baseUnit: string, extra = {}) =>
    post(`/businesses/${biz}/stock-items`, { name, category, baseUnit, ...extra });
  const s = {
    flour: await item('Flour', 'food', 'g', {
      units: [{ name: 'Bag 25 kg', factorMilli: 25_000_000, isDefault: true }],
    }),
    mozzarella: await item('Mozzarella', 'food', 'g', {
      units: [{ name: 'Case 5 kg', factorMilli: 5_000_000, isDefault: true }],
    }),
    box: await item('Takeaway box', 'packaging', 'each', {
      units: [{ name: 'Sleeve 50', factorMilli: 50_000, isDefault: true }],
    }),
    dough: await item('Pizza dough ball', 'food', 'each', { isPrepared: true }),
  };
  // prices: flour $25 / 25 kg, mozzarella $48 / 5 kg, boxes $15.50 / 50
  const supplier = await post(`/businesses/${biz}/suppliers`, { name: 'Greco Foods' });
  for (const [it, price] of [
    [s.flour, 2_500],
    [s.mozzarella, 4_800],
    [s.box, 1_550],
  ] as const)
    await post(`/suppliers/${supplier.id}/items`, {
      stockItemId: it.id,
      unitId: it.units[0].id,
      priceMinor: price,
    });
  const [extra, takeaway] = group.options;
  return { pizza, group, extra, takeaway, s };
}

describe('recipes', () => {
  it('saves versions, costs a portion through a prepared item, and keeps the old version for earlier sales', async () => {
    const f = await fixtures();
    // a batch of 20 dough balls from 4 kg flour
    await post(`/businesses/${biz}/recipes`, {
      target: { kind: 'stock_item', id: f.s.dough.id },
      yieldMilli: 20_000,
      lines: [{ stockItemId: f.s.flour.id, qtyMilli: 4_000_000 }],
    });
    const first = await post(`/businesses/${biz}/recipes`, {
      target: { kind: 'menu_item', id: f.pizza.id },
      yieldMilli: 1_000,
      validFrom: '2026-12-01T00:00:00Z',
      lines: [
        { stockItemId: f.s.dough.id, qtyMilli: 1_000 },
        { stockItemId: f.s.mozzarella.id, qtyMilli: 125_000, wastePpm: 30_000 },
      ],
    });
    await post(`/businesses/${biz}/recipes`, {
      target: { kind: 'modifier_option', id: f.takeaway.id },
      yieldMilli: 1_000,
      lines: [{ stockItemId: f.s.box.id, qtyMilli: 1_000 }],
    });

    const detail = await ok(
      await api(
        'GET',
        `/businesses/${biz}/recipes/menu_item/${f.pizza.id}?locationId=${loc}`,
        owner,
      ),
    );
    expect(detail.target).toMatchObject({
      name: 'Margherita',
      priceMinor: 1_400,
      context: 'Pizza',
    });
    expect(detail.current.id).toBe(first.id);
    // dough: 200 g flour at $1/kg = 20 cents; mozzarella 128.75 g at $9.60/kg = 123.6 cents
    expect(detail.cost).toMatchObject({ costMinor: 144, complete: true, missing: [] });
    expect(detail.cost.lines.map((l: { costMinor: number }) => l.costMinor)).toEqual([20, 124]);
    const takeaway = detail.modifiers.find(
      (m: { optionId: string }) => m.optionId === f.takeaway.id,
    );
    expect(takeaway.cost.costMinor).toBe(31); // $15.50 / 50
    expect(
      detail.modifiers.find((m: { optionId: string }) => m.optionId === f.extra.id).current,
    ).toBe(null);

    // a new version: from now on, more cheese; the old one stays for earlier sales
    await post(`/businesses/${biz}/recipes`, {
      target: { kind: 'menu_item', id: f.pizza.id },
      yieldMilli: 1_000,
      lines: [
        { stockItemId: f.s.dough.id, qtyMilli: 1_000 },
        { stockItemId: f.s.mozzarella.id, qtyMilli: 150_000 },
      ],
    });
    const after = await ok(
      await api(
        'GET',
        `/businesses/${biz}/recipes/menu_item/${f.pizza.id}?locationId=${loc}`,
        owner,
      ),
    );
    expect(after.versions).toHaveLength(2);
    expect(after.versions[1].id).toBe(first.id);
    expect(after.cost.costMinor).toBe(164); // 20 + 144

    const costs = await ok(
      await api('GET', `/businesses/${biz}/recipe-costs?locationId=${loc}`, owner),
    );
    expect(costs.items).toEqual([{ menuItemId: f.pizza.id, costMinor: 164, complete: true }]);
    expect(costs.options).toEqual([{ optionId: f.takeaway.id, costMinor: 31, complete: true }]);
  });

  it('reports ingredients without a cost instead of guessing', async () => {
    const f = await fixtures();
    const saffron = await post(`/businesses/${biz}/stock-items`, {
      name: 'Saffron',
      category: 'food',
      baseUnit: 'g',
    });
    await post(`/businesses/${biz}/recipes`, {
      target: { kind: 'menu_item', id: f.pizza.id },
      yieldMilli: 1_000,
      lines: [
        { stockItemId: f.s.mozzarella.id, qtyMilli: 100_000 },
        { stockItemId: saffron.id, qtyMilli: 200 },
      ],
    });
    const detail = await ok(
      await api(
        'GET',
        `/businesses/${biz}/recipes/menu_item/${f.pizza.id}?locationId=${loc}`,
        owner,
      ),
    );
    expect(detail.cost).toMatchObject({ costMinor: 96, complete: false, missing: [saffron.id] });
  });

  it('refuses cycles, plain stock items as targets, archived and foreign ingredients', async () => {
    const f = await fixtures();
    const sauce = await post(`/businesses/${biz}/stock-items`, {
      name: 'Sauce',
      category: 'food',
      baseUnit: 'g',
      isPrepared: true,
    });
    await post(`/businesses/${biz}/recipes`, {
      target: { kind: 'stock_item', id: sauce.id },
      yieldMilli: 1_000_000,
      lines: [{ stockItemId: f.s.dough.id, qtyMilli: 1_000 }],
    });
    const cycle = await api('POST', `/businesses/${biz}/recipes`, owner, {
      target: { kind: 'stock_item', id: f.s.dough.id },
      yieldMilli: 20_000,
      lines: [{ stockItemId: sauce.id, qtyMilli: 10_000 }],
    });
    expect(cycle.statusCode).toBe(409);
    expect(cycle.json().error.code).toBe('RECIPE_CYCLE');

    const plain = await api('POST', `/businesses/${biz}/recipes`, owner, {
      target: { kind: 'stock_item', id: f.s.flour.id },
      yieldMilli: 1_000,
      lines: [],
    });
    expect(plain.json().error.code).toBe('NOT_PREPARED');

    const dup = await api('POST', `/businesses/${biz}/recipes`, owner, {
      target: { kind: 'menu_item', id: f.pizza.id },
      yieldMilli: 1_000,
      lines: [
        { stockItemId: f.s.flour.id, qtyMilli: 1 },
        { stockItemId: f.s.flour.id, qtyMilli: 2 },
      ],
    });
    expect(dup.json().error.code).toBe('DUPLICATE_INGREDIENT');

    await ok(await api('PATCH', `/stock-items/${f.s.flour.id}`, owner, { isActive: false }));
    const archived = await api('POST', `/businesses/${biz}/recipes`, owner, {
      target: { kind: 'menu_item', id: f.pizza.id },
      yieldMilli: 1_000,
      lines: [{ stockItemId: f.s.flour.id, qtyMilli: 1 }],
    });
    expect(archived.statusCode).toBe(409);
    expect(archived.json().error.code).toBe('ITEM_ARCHIVED');

    // another organisation's owner cannot see or write them
    const other = await loginAs(ctx.app, ORG_B.ownerEmail);
    const peek = await api('GET', `/businesses/${biz}/recipes/menu_item/${f.pizza.id}`, other);
    expect([403, 404]).toContain(peek.statusCode);
    const write = await api('POST', `/businesses/${biz}/recipes`, other, {
      target: { kind: 'menu_item', id: f.pizza.id },
      yieldMilli: 1_000,
      lines: [],
    });
    expect([403, 404]).toContain(write.statusCode);
  });

  it('archives a removed modifier option that has a recipe, and recipes cannot be changed', async () => {
    const f = await fixtures();
    const v = await post(`/businesses/${biz}/recipes`, {
      target: { kind: 'modifier_option', id: f.takeaway.id },
      yieldMilli: 1_000,
      lines: [{ stockItemId: f.s.box.id, qtyMilli: 1_000 }],
    });
    await ok(
      await api('PUT', `/modifier-groups/${f.group.id}`, owner, {
        name: 'Extras',
        minSelect: 0,
        maxSelect: 2,
        options: [{ id: f.extra.id, name: 'Extra mozzarella', priceDeltaMinor: 200 }],
      }),
    );
    const [kept] = await ownerDb
      .select()
      .from(schema.modifierOptions)
      .where(eq(schema.modifierOptions.id, f.takeaway.id));
    expect(kept?.isActive).toBe(false);

    await expectPgError(
      ownerDb.update(schema.recipes).set({ yieldMilli: 2_000 }).where(eq(schema.recipes.id, v.id)),
      /recipes are versions/,
    );
    await expectPgError(
      ownerDb.delete(schema.recipeLines).where(eq(schema.recipeLines.recipeId, v.id)),
      /recipes are versions/,
    );
  });
});
