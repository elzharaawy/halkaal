import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bearer, createTestApp, loginAs, ORG_A, ORG_B, resetDatabase, STAFF_PIN } from './helpers';

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(() => ctx.app.close());
beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
});

const api = (
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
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

async function create(path: string, body: unknown, token = owner) {
  const res = await api('POST', path, token, body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

async function fixtures() {
  const tax = await create(`/businesses/${biz}/tax-categories`, {
    name: 'Standard',
    ratePpm: 88_750,
  });
  const station = await create(`/businesses/${biz}/stations`, { name: 'Kitchen' });
  const category = await create(`/businesses/${biz}/menu-categories`, { name: 'Mains' });
  const group = await create(`/businesses/${biz}/modifier-groups`, {
    name: 'Extras',
    minSelect: 0,
    maxSelect: 2,
    options: [
      { name: 'Cheese', priceDeltaMinor: 100 },
      { name: 'Bacon', priceDeltaMinor: 150 },
    ],
  });
  const item = await create(`/businesses/${biz}/menu-items`, {
    categoryId: category.id,
    taxCategoryId: tax.id,
    stationId: station.id,
    name: 'Burger',
    basePriceMinor: 1200,
    modifierGroupIds: [group.id],
  });
  return { tax, station, category, group, item };
}

const posMenu = async (token = owner) => (await api('GET', `/locations/${loc}/menu`, token)).json();

async function staffToken() {
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
  });
  expect(res.statusCode).toBe(200);
  return res.json().accessToken as string;
}

describe('menu builder', () => {
  it('builds a menu and reads it back', async () => {
    const { item, group } = await fixtures();
    const menu = (await api('GET', `/businesses/${biz}/menu`, owner)).json();
    expect(menu.categories).toHaveLength(1);
    expect(menu.items).toHaveLength(1);
    expect(menu.items[0]).toMatchObject({ name: 'Burger', basePriceMinor: 1200 });
    expect(menu.items[0].modifierGroupIds).toEqual([group.id]);
    expect(menu.modifierGroups[0].options.map((o: { name: string }) => o.name)).toEqual([
      'Cheese',
      'Bacon',
    ]);

    const patched = await api('PATCH', `/menu-items/${item.id}`, owner, { basePriceMinor: 1300 });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().basePriceMinor).toBe(1300);
  });

  it('offers the accounts a category can sell to, and refuses the others', async () => {
    const { accounts } = (await api('GET', `/businesses/${biz}/accounts`, owner)).json() as {
      accounts: { id: string; code: string; name: string }[];
    };
    const byCode = (code: string) => accounts.find((a) => a.code === code)!;
    const wine = await create(`/businesses/${biz}/accounts`, {
      code: '4025',
      name: 'Wine sales',
      type: 'revenue',
    });
    const old = await create(`/businesses/${biz}/accounts`, {
      code: '4030',
      name: 'Old sales',
      type: 'revenue',
    });
    expect((await api('PATCH', `/accounts/${old.id}`, owner, { isActive: false })).statusCode).toBe(
      200,
    );
    const menu = (await api('GET', `/businesses/${biz}/menu`, owner)).json();
    // In use only, and never 4900: discounts are posted there by Tably.
    expect(menu.revenueAccounts).toEqual([
      { id: byCode('4000').id, code: '4000', name: 'Food sales' },
      { id: byCode('4010').id, code: '4010', name: 'Beverage sales' },
      { id: byCode('4020').id, code: '4020', name: 'Catering and invoices' },
      { id: wine.id, code: '4025', name: 'Wine sales' },
    ]);

    const drinks = await create(`/businesses/${biz}/menu-categories`, {
      name: 'Cocktails',
      revenueAccountId: byCode('4010').id,
    });
    expect(drinks.revenueAccountId).toBe(byCode('4010').id);
    const to = (revenueAccountId: string) =>
      api('PATCH', `/menu-categories/${drinks.id}`, owner, { revenueAccountId });
    expect((await to(wine.id)).json().revenueAccountId).toBe(wine.id);
    for (const id of [byCode('4900').id, old.id, byCode('5000').id])
      expect((await to(id)).statusCode).toBe(400);
  });

  it('rejects negative, fractional and absurd prices', async () => {
    const { tax, category } = await fixtures();
    for (const basePriceMinor of [-1, 12.5, 1e12]) {
      const res = await api('POST', `/businesses/${biz}/menu-items`, owner, {
        categoryId: category.id,
        taxCategoryId: tax.id,
        name: `Bad ${basePriceMinor}`,
        basePriceMinor,
      });
      expect(res.statusCode).toBe(400);
    }
  });

  it('rejects impossible modifier rules and duplicate option names', async () => {
    const bad = (body: object) =>
      api('POST', `/businesses/${biz}/modifier-groups`, owner, {
        name: 'G',
        minSelect: 0,
        maxSelect: 1,
        options: [{ name: 'A', priceDeltaMinor: 0 }],
        ...body,
      });
    expect((await bad({ minSelect: 3, maxSelect: 2 })).statusCode).toBe(400);
    expect(
      (
        await bad({
          options: [
            { name: 'A', priceDeltaMinor: 0 },
            { name: 'a', priceDeltaMinor: 0 },
          ],
        })
      ).statusCode,
    ).toBe(400);
  });

  it('refuses duplicate names with 409', async () => {
    await fixtures();
    const res = await api('POST', `/businesses/${biz}/menu-categories`, owner, { name: 'Mains' });
    expect(res.statusCode).toBe(409);
  });

  it('replaces a group’s options, keeping ids of those that remain', async () => {
    const { group } = await fixtures();
    const [cheese] = group.options;
    const res = await api('PUT', `/modifier-groups/${group.id}`, owner, {
      name: 'Extras',
      minSelect: 0,
      maxSelect: 2,
      options: [
        { id: cheese.id, name: 'Cheese', priceDeltaMinor: 125 },
        { name: 'Egg', priceDeltaMinor: 100 },
      ],
    });
    expect(res.statusCode, res.body).toBe(200);
    const options = res.json().options;
    expect(options.map((o: { name: string }) => o.name)).toEqual(['Cheese', 'Egg']);
    expect(options[0].id).toBe(cheese.id);
    expect(options[0].priceDeltaMinor).toBe(125);
  });
});

describe('POS menu', () => {
  it('resolves location prices and availability', async () => {
    const { item } = await fixtures();
    let menu = await posMenu();
    expect(menu.categories[0].items[0]).toMatchObject({ name: 'Burger', priceMinor: 1200 });
    expect(menu.categories[0].items[0].modifierGroups[0].options).toHaveLength(2);

    await api('PUT', `/menu-items/${item.id}/overrides/${loc}`, owner, {
      priceMinor: 1400,
      isAvailable: true,
    });
    menu = await posMenu();
    expect(menu.categories[0].items[0].priceMinor).toBe(1400);

    await api('PUT', `/menu-items/${item.id}/overrides/${loc}`, owner, {
      priceMinor: null,
      isAvailable: false,
    });
    menu = await posMenu();
    expect(menu.categories.flatMap((c: { items: unknown[] }) => c.items)).toHaveLength(0);

    expect((await api('DELETE', `/menu-items/${item.id}/overrides/${loc}`, owner)).statusCode).toBe(
      200,
    );
    menu = await posMenu();
    expect(menu.categories[0].items[0].priceMinor).toBe(1200);
  });

  it('hides archived items and options', async () => {
    const { item, group } = await fixtures();
    const [cheese] = group.options;
    await api('PUT', `/modifier-groups/${group.id}`, owner, {
      name: 'Extras',
      minSelect: 0,
      maxSelect: 2,
      options: [
        { id: cheese.id, name: 'Cheese', priceDeltaMinor: 100, isActive: false },
        { id: group.options[1].id, name: 'Bacon', priceDeltaMinor: 150 },
      ],
    });
    let menu = await posMenu();
    expect(
      menu.categories[0].items[0].modifierGroups[0].options.map((o: { name: string }) => o.name),
    ).toEqual(['Bacon']);

    await api('PATCH', `/menu-items/${item.id}`, owner, { isActive: false });
    menu = await posMenu();
    expect(menu.categories.flatMap((c: { items: unknown[] }) => c.items)).toHaveLength(0);
  });
});

describe('menu access control', () => {
  it('lets signed-in staff read the POS menu but not change anything', async () => {
    const { item } = await fixtures();
    const staff = await staffToken();
    const menu = await posMenu(staff);
    expect(menu.categories[0].items).toHaveLength(1);

    expect((await api('GET', `/businesses/${biz}/menu`, staff)).statusCode).toBe(403);
    expect(
      (await api('PATCH', `/menu-items/${item.id}`, staff, { basePriceMinor: 1 })).statusCode,
    ).toBe(403);
    expect(
      (await api('POST', `/businesses/${biz}/menu-categories`, staff, { name: 'Hack' })).statusCode,
    ).toBe(403);
  });

  it('keeps organisations apart', async () => {
    const { item } = await fixtures();
    const other = await loginAs(ctx.app, ORG_B.ownerEmail);
    expect((await api('GET', `/businesses/${biz}/menu`, other)).statusCode).toBe(404);
    expect(
      (await api('PATCH', `/menu-items/${item.id}`, other, { basePriceMinor: 1 })).statusCode,
    ).toBe(404);
    expect((await api('GET', `/locations/${loc}/menu`, other)).statusCode).toBe(404);
  });

  it('stops a location manager editing the shared menu', async () => {
    const res = await api('POST', '/staff', owner, {
      displayName: 'Mia Manager',
      roleKey: 'manager',
      locationId: loc,
      email: 'mgr@alpha.test',
      password: 'manager-password-1',
      pin: '1357',
    });
    expect(res.statusCode).toBe(201);
    const mgr = await loginAs(ctx.app, 'mgr@alpha.test', 'manager-password-1');
    expect(
      (await api('POST', `/businesses/${biz}/menu-categories`, mgr, { name: 'Nope' })).statusCode,
    ).toBe(403);
  });
});

describe('course names', () => {
  it('defaults to Starters, Mains, Desserts and can be renamed by a menu manager', async () => {
    expect((await api('GET', `/businesses/${biz}/menu`, owner)).json().courseNames).toEqual([
      'Starters',
      'Mains',
      'Desserts',
    ]);
    const res = await api('PUT', `/businesses/${biz}/course-names`, owner, {
      courseNames: [' Snacks ', 'Starters', 'Mains', 'Desserts'],
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().courseNames).toEqual(['Snacks', 'Starters', 'Mains', 'Desserts']);
    // Terminals read them with the POS menu.
    expect((await posMenu(await staffToken())).courseNames).toEqual([
      'Snacks',
      'Starters',
      'Mains',
      'Desserts',
    ]);
  });

  it('refuses empty, duplicate and too many names, and staff', async () => {
    for (const courseNames of [
      [],
      ['Mains', 'mains'],
      [''],
      Array.from({ length: 7 }, (_, i) => `C${i}`),
    ]) {
      const res = await api('PUT', `/businesses/${biz}/course-names`, owner, { courseNames });
      expect(res.statusCode, JSON.stringify(courseNames)).toBe(400);
    }
    const staff = await staffToken();
    expect(
      (await api('PUT', `/businesses/${biz}/course-names`, staff, { courseNames: ['A'] }))
        .statusCode,
    ).toBe(403);
  });
});
