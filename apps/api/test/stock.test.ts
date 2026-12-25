import { schema } from '@tably/db/pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, withTenant } from '../src/db';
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

async function ok(res: Awaited<ReturnType<typeof api>>, status = 200) {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
}

const flour = {
  name: 'Flour 00',
  category: 'food',
  baseUnit: 'g',
  parMilli: 10_000_000,
  units: [
    { name: 'Bag 25 kg', factorMilli: 25_000_000 },
    { name: 'Bag 1 kg', factorMilli: 1_000_000, isDefault: true },
  ],
};

async function staffToken() {
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
  });
  return res.json().accessToken as string;
}

async function locationManager() {
  await ok(
    await api('POST', '/staff', owner, {
      displayName: 'Mia Manager',
      roleKey: 'manager',
      locationId: loc,
      email: 'mgr@alpha.test',
      password: 'manager-password-1',
      pin: '1357',
    }),
    201,
  );
  return loginAs(ctx.app, 'mgr@alpha.test', 'manager-password-1');
}

describe('stock catalogue', () => {
  it('creates an item with purchase units and reads it back', async () => {
    const item = await ok(await api('POST', `/businesses/${biz}/stock-items`, owner, flour), 201);
    expect(item).toMatchObject({ name: 'Flour 00', category: 'food', baseUnit: 'g' });
    expect(item.units.map((u: { name: string }) => u.name)).toEqual(['Bag 1 kg', 'Bag 25 kg']);
    expect(item.units.filter((u: { isDefault: boolean }) => u.isDefault)).toHaveLength(1);
    expect(item.units.find((u: { isDefault: boolean }) => u.isDefault).name).toBe('Bag 1 kg');

    const list = await ok(await api('GET', `/businesses/${biz}/stock-items`, owner));
    expect(list.items).toHaveLength(1);
  });

  it('the first unit becomes the default; a new default replaces it', async () => {
    const item = await ok(
      await api('POST', `/businesses/${biz}/stock-items`, owner, {
        name: 'Olive oil',
        category: 'food',
        baseUnit: 'ml',
      }),
      201,
    );
    const a = await ok(
      await api('POST', `/stock-items/${item.id}/units`, owner, {
        name: 'Can 5 L',
        factorMilli: 5_000_000,
      }),
      201,
    );
    expect(a.units[0].isDefault).toBe(true);
    const b = await ok(
      await api('POST', `/stock-items/${item.id}/units`, owner, {
        name: 'Bottle 1 L',
        factorMilli: 1_000_000,
        isDefault: true,
      }),
      201,
    );
    expect(b.units.find((u: { isDefault: boolean }) => u.isDefault).name).toBe('Bottle 1 L');
    // deleting the default moves it to a unit that is left
    const gone = await ok(
      await api(
        'DELETE',
        `/stock-item-units/${b.units.find((u: { isDefault: boolean }) => u.isDefault).id}`,
        owner,
      ),
    );
    expect(gone.units).toHaveLength(1);
    expect(gone.units[0].isDefault).toBe(true);
  });

  it('refuses nonsense: names, units, categories, quantities', async () => {
    const bad = (body: object) => api('POST', `/businesses/${biz}/stock-items`, owner, body);
    expect((await bad({ name: '', category: 'food', baseUnit: 'g' })).statusCode).toBe(400);
    expect((await bad({ name: 'X', category: 'cleaning', baseUnit: 'g' })).statusCode).toBe(400);
    expect((await bad({ name: 'X', category: 'food', baseUnit: 'lb' })).statusCode).toBe(400);
    expect(
      (await bad({ name: 'X', category: 'food', baseUnit: 'g', parMilli: -1 })).statusCode,
    ).toBe(400);
    expect(
      (await bad({ name: 'X', category: 'food', baseUnit: 'g', parMilli: 1.5 })).statusCode,
    ).toBe(400);
    expect(
      (
        await bad({
          name: 'X',
          category: 'food',
          baseUnit: 'g',
          units: [{ name: 'Zero', factorMilli: 0 }],
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await bad({
          name: 'X',
          category: 'food',
          baseUnit: 'g',
          units: [
            { name: 'Bag', factorMilli: 1000 },
            { name: 'bag', factorMilli: 2000 },
          ],
        })
      ).statusCode,
    ).toBe(400);
  });

  it('refuses a second item with the same name, in any case-exact repeat', async () => {
    await ok(await api('POST', `/businesses/${biz}/stock-items`, owner, flour), 201);
    const again = await api('POST', `/businesses/${biz}/stock-items`, owner, flour);
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe('DUPLICATE_NAME');
  });

  it('edits an item and archives it; locks the base unit while it has purchase units', async () => {
    const item = await ok(await api('POST', `/businesses/${biz}/stock-items`, owner, flour), 201);
    const edited = await ok(
      await api('PATCH', `/stock-items/${item.id}`, owner, {
        name: 'Flour 00 (pizza)',
        parMilli: null,
        sku: 'F-00',
        isActive: false,
      }),
    );
    expect(edited).toMatchObject({
      name: 'Flour 00 (pizza)',
      parMilli: null,
      sku: 'F-00',
      isActive: false,
    });
    const locked = await api('PATCH', `/stock-items/${item.id}`, owner, { baseUnit: 'ml' });
    expect(locked.statusCode).toBe(409);
    expect(locked.json().error.code).toBe('BASE_UNIT_LOCKED');

    const bare = await ok(
      await api('POST', `/businesses/${biz}/stock-items`, owner, {
        name: 'Water',
        category: 'beverage',
        baseUnit: 'g',
      }),
      201,
    );
    const changed = await ok(
      await api('PATCH', `/stock-items/${bare.id}`, owner, { baseUnit: 'ml' }),
    );
    expect(changed.baseUnit).toBe('ml');
  });
});

describe('suppliers', () => {
  async function setup() {
    const item = await ok(await api('POST', `/businesses/${biz}/stock-items`, owner, flour), 201);
    const supplier = await ok(
      await api('POST', `/businesses/${biz}/suppliers`, owner, {
        name: 'Molino Rossi',
        contactName: 'Gina',
        email: 'orders@molino.example',
        paymentTermsDays: 30,
      }),
      201,
    );
    return { item, supplier };
  }

  it('lists what a supplier sells and which suppliers sell an item', async () => {
    const { item, supplier } = await setup();
    const unit = item.units.find((u: { name: string }) => u.name === 'Bag 25 kg');
    const withItem = await ok(
      await api('POST', `/suppliers/${supplier.id}/items`, owner, {
        stockItemId: item.id,
        unitId: unit.id,
        supplierSku: 'MR-25',
        priceMinor: 3800,
      }),
      201,
    );
    expect(withItem.items).toEqual([
      expect.objectContaining({ stockItemId: item.id, unitId: unit.id, priceMinor: 3800 }),
    ]);
    const catalogue = await ok(await api('GET', `/businesses/${biz}/stock-items`, owner));
    expect(catalogue.items[0].supplierIds).toEqual([supplier.id]);

    const repriced = await ok(
      await api('PATCH', `/supplier-items/${withItem.items[0].id}`, owner, { priceMinor: 3950 }),
    );
    expect(repriced.items[0].priceMinor).toBe(3950);

    const dup = await api('POST', `/suppliers/${supplier.id}/items`, owner, {
      stockItemId: item.id,
      unitId: unit.id,
    });
    expect(dup.statusCode).toBe(409);

    const removed = await ok(await api('DELETE', `/supplier-items/${withItem.items[0].id}`, owner));
    expect(removed.items).toEqual([]);
  });

  it('only accepts a unit that belongs to the item', async () => {
    const { item, supplier } = await setup();
    const other = await ok(
      await api('POST', `/businesses/${biz}/stock-items`, owner, {
        name: 'Salt',
        category: 'food',
        baseUnit: 'g',
        units: [{ name: 'Box 1 kg', factorMilli: 1_000_000 }],
      }),
      201,
    );
    const res = await api('POST', `/suppliers/${supplier.id}/items`, owner, {
      stockItemId: item.id,
      unitId: other.units[0].id,
    });
    expect(res.statusCode).toBe(400);
  });

  it('keeps a unit a supplier sells: it cannot be removed or resized', async () => {
    const { item, supplier } = await setup();
    const unit = item.units[0];
    await ok(
      await api('POST', `/suppliers/${supplier.id}/items`, owner, {
        stockItemId: item.id,
        unitId: unit.id,
      }),
      201,
    );
    const del = await api('DELETE', `/stock-item-units/${unit.id}`, owner);
    expect(del.statusCode).toBe(409);
    expect(del.json().error.code).toBe('UNIT_IN_USE');
    const resize = await api('PATCH', `/stock-item-units/${unit.id}`, owner, {
      factorMilli: 2_000_000,
    });
    expect(resize.statusCode).toBe(409);
    // a rename is fine
    await ok(await api('PATCH', `/stock-item-units/${unit.id}`, owner, { name: 'Sack' }));
  });

  it('an expense-only supplier (cleaning supplies) sells no stock', async () => {
    const { item } = await setup();
    const cleaning = await ok(
      await api('POST', `/businesses/${biz}/suppliers`, owner, {
        name: 'City Cleaning Supply',
        expenseOnly: true,
      }),
      201,
    );
    const res = await api('POST', `/suppliers/${cleaning.id}/items`, owner, {
      stockItemId: item.id,
      unitId: item.units[0].id,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('EXPENSE_ONLY');
  });

  it('edits and archives a supplier; names are unique; terms are bounded', async () => {
    const { supplier } = await setup();
    const edited = await ok(
      await api('PATCH', `/suppliers/${supplier.id}`, owner, {
        phone: '555-0100',
        notes: 'Deliver before 10',
        isActive: false,
        contactName: null,
      }),
    );
    expect(edited).toMatchObject({
      phone: '555-0100',
      notes: 'Deliver before 10',
      isActive: false,
      contactName: null,
      name: 'Molino Rossi',
    });
    const dup = await api('POST', `/businesses/${biz}/suppliers`, owner, { name: 'Molino Rossi' });
    expect(dup.statusCode).toBe(409);
    const bad = await api('POST', `/businesses/${biz}/suppliers`, owner, {
      name: 'Slow payer',
      paymentTermsDays: 400,
    });
    expect(bad.statusCode).toBe(400);
  });
});

describe('inventory access control', () => {
  it('lets a manager view and manage; staff do neither', async () => {
    await ok(await api('POST', `/businesses/${biz}/stock-items`, owner, flour), 201);
    const staff = await staffToken();
    expect((await api('GET', `/businesses/${biz}/stock-items`, staff)).statusCode).toBe(403);
    expect((await api('POST', `/businesses/${biz}/stock-items`, staff, flour)).statusCode).toBe(
      403,
    );
    expect((await api('GET', `/businesses/${biz}/suppliers`, staff)).statusCode).toBe(403);

    const mgr = await locationManager();
    // a location manager can look at the catalogue (to receive and count) ...
    const list = await ok(await api('GET', `/businesses/${biz}/stock-items`, mgr));
    expect(list.items).toHaveLength(1);
    // ... but the catalogue is business-wide, like the menu
    const res = await api('POST', `/businesses/${biz}/stock-items`, mgr, {
      name: 'Nope',
      category: 'food',
      baseUnit: 'g',
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('OUT_OF_SCOPE');
  });

  it('gives the manager role the four inventory permissions by default', async () => {
    const me = await ok(await api('GET', '/me', await locationManager()));
    expect(me.membership.permissions).toEqual(
      expect.arrayContaining([
        'inventory:view',
        'inventory:manage',
        'inventory:receive',
        'inventory:count',
      ]),
    );
  });

  it('keeps organisations apart', async () => {
    const item = await ok(await api('POST', `/businesses/${biz}/stock-items`, owner, flour), 201);
    const supplier = await ok(
      await api('POST', `/businesses/${biz}/suppliers`, owner, { name: 'Molino' }),
      201,
    );
    const other = await loginAs(ctx.app, ORG_B.ownerEmail);
    expect((await api('GET', `/businesses/${biz}/stock-items`, other)).statusCode).toBe(404);
    expect((await api('GET', `/businesses/${biz}/suppliers`, other)).statusCode).toBe(404);
    expect(
      (await api('PATCH', `/stock-items/${item.id}`, other, { name: 'Hijack' })).statusCode,
    ).toBe(404);
    expect(
      (await api('PATCH', `/suppliers/${supplier.id}`, other, { name: 'Hijack' })).statusCode,
    ).toBe(404);
    expect(
      (
        await api('POST', `/suppliers/${supplier.id}/items`, other, {
          stockItemId: item.id,
          unitId: item.units[0].id,
        })
      ).statusCode,
    ).toBe(404);
  });
});

describe('chart of accounts', () => {
  it('the starter chart has the inventory, payable and cost-of-sales accounts', async () => {
    const { db, pool } = createDb(process.env.DATABASE_URL!);
    const rows = await withTenant(db, ORG_A.ids.org, (tx) => tx.select().from(schema.accounts));
    await pool.end();
    const codes = rows.map((r) => r.code);
    for (const code of [
      '1200',
      '1210',
      '1220',
      '2300',
      '3000',
      '3900',
      '5000',
      '5010',
      '5020',
      '5100',
      '6300',
    ])
      expect(codes, code).toContain(code);
  });
});
