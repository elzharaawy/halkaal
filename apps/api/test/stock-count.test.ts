import { schema } from '@tably/db/pg';
import { valueAtUnitCost } from '@tably/domain';
import * as fc from 'fast-check';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, withTenant, type Db } from '../src/db';
import { reconcileStock } from '../src/stock/levels';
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

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
let db: Db;
let owned: ReturnType<typeof createDb>;
let closeDb: () => Promise<void>;
beforeAll(async () => {
  ctx = await createTestApp();
  const c = createDb(process.env.DATABASE_URL!);
  db = c.db;
  const o = createDb(process.env.DATABASE_OWNER_URL!);
  owned = o;
  closeDb = async () => {
    await c.pool.end();
    await o.pool.end();
  };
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

async function makeItem(name: string, category: string, baseUnit: string) {
  return ok(
    await api('POST', `/businesses/${biz}/stock-items`, owner, { name, category, baseUnit }),
    201,
  );
}

/** The account balances (debit minus credit) of the test business, by account code. */
async function balances(): Promise<Record<string, number>> {
  const rows = await withTenant(db, ORG_A.ids.org, (tx) =>
    tx.execute<{ code: string; balance: string }>(sql`
      select a.code, sum(jl.debit_minor - jl.credit_minor) as balance
      from journal_lines jl join accounts a on a.id = jl.account_id
      where a.business_id = ${biz} group by a.code`),
  );
  return Object.fromEntries(rows.rows.map((r) => [r.code, Number(r.balance)]));
}

const reconcile = () => withTenant(db, ORG_A.ids.org, (tx) => reconcileStock(tx, biz));

async function fixtures() {
  return {
    guanciale: await makeItem('Guanciale', 'food', 'g'),
    oil: await makeItem('Olive oil', 'food', 'ml'),
    wine: await makeItem('House red', 'beverage', 'each'),
    box: await makeItem('Takeaway box', 'packaging', 'each'),
  };
}

describe('the first count', () => {
  it('counts every item with its cost and posts the opening stock once', async () => {
    const f = await fixtures();
    const started = await ok(
      await api('POST', `/locations/${loc}/stock-counts`, owner, { kind: 'first' }),
      201,
    );
    expect(started).toMatchObject({ kind: 'first', status: 'open', lineCount: 0 });
    // asking again gives the one in progress
    const again = await ok(
      await api('POST', `/locations/${loc}/stock-counts`, owner, { kind: 'first' }),
    );
    expect(again.id).toBe(started.id);

    // not everything counted yet
    const early = await api('POST', `/stock-counts/${started.id}/post`, owner);
    expect(early.statusCode).toBe(409);
    expect(early.json().error.code).toBe('UNCOUNTED_ITEMS');
    expect(early.json().error.details.count).toBe(4);

    await ok(
      await api('PUT', `/stock-counts/${started.id}/lines`, owner, {
        lines: [
          // 1.8 kg at $18.40/kg = $33.12
          {
            stockItemId: f.guanciale.id,
            countedMilli: 1_800_000,
            valueMinor: valueAtUnitCost(1_800_000, 1_840, 'g'),
          },
          { stockItemId: f.oil.id, countedMilli: 4_500_000, valueMinor: null },
          { stockItemId: f.wine.id, countedMilli: 18_000, valueMinor: 14_220 },
          { stockItemId: f.box.id, countedMilli: 0 },
        ],
      }),
    );
    // the oil has no cost yet
    const uncosted = await api('POST', `/stock-counts/${started.id}/post`, owner);
    expect(uncosted.statusCode).toBe(409);
    expect(uncosted.json().error.code).toBe('MISSING_COST');
    expect(uncosted.json().error.details.names).toEqual(['Olive oil']);

    await ok(
      await api('PUT', `/stock-counts/${started.id}/lines`, owner, {
        lines: [{ stockItemId: f.oil.id, countedMilli: 4_500_000, valueMinor: 2_655 }],
      }),
    );
    const posted = await ok(await api('POST', `/stock-counts/${started.id}/post`, owner));
    expect(posted).toMatchObject({
      status: 'posted',
      lineCount: 4,
      totalValueMinor: 3_312 + 2_655 + 14_220,
    });
    expect(posted.postedByName).toBe('Alice Alpha');
    expect(posted.entryDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    // the levels hold what was counted, the empty one nothing
    const levels = (await ok(await api('GET', `/locations/${loc}/stock-levels`, owner))).levels as {
      stockItemId: string;
      qtyMilli: number;
      valueMinor: number;
    }[];
    const level = (id: string) => levels.find((l) => l.stockItemId === id);
    expect(level(f.guanciale.id)).toMatchObject({ qtyMilli: 1_800_000, valueMinor: 3_312 });
    expect(level(f.oil.id)).toMatchObject({ qtyMilli: 4_500_000, valueMinor: 2_655 });
    expect(level(f.wine.id)).toMatchObject({ qtyMilli: 18_000, valueMinor: 14_220 });
    expect(level(f.box.id)).toMatchObject({ qtyMilli: 0, valueMinor: 0 });

    const moves = await ok(
      await api('GET', `/locations/${loc}/stock-items/${f.guanciale.id}/movements`, owner),
    );
    expect(moves.movements).toHaveLength(1);
    expect(moves.movements[0]).toMatchObject({
      kind: 'opening',
      qtyMilli: 1_800_000,
      valueMinor: 3_312,
      sourceType: 'stock_count',
      sourceId: started.id,
    });

    // the books: inventory up per category, opening balance equity up by the total
    const b = await balances();
    expect(b['1200']).toBe(3_312 + 2_655);
    expect(b['1210']).toBe(14_220);
    expect(b['1220'] ?? 0).toBe(0);
    expect(b['3900']).toBe(-(3_312 + 2_655 + 14_220));
    expect(await reconcile()).toEqual([]);
  });

  it('is done once per location, and a posted count cannot change', async () => {
    const f = await fixtures();
    const c = await ok(
      await api('POST', `/locations/${loc}/stock-counts`, owner, { kind: 'first' }),
      201,
    );
    await ok(
      await api('PUT', `/stock-counts/${c.id}/lines`, owner, {
        lines: Object.values(f).map((i) => ({ stockItemId: i.id, countedMilli: 0 })),
      }),
    );
    // everything counted as zero: posts, but there is nothing to put in the books
    await ok(await api('POST', `/stock-counts/${c.id}/post`, owner));
    expect(await balances()).toEqual({});

    const second = await api('POST', `/locations/${loc}/stock-counts`, owner, { kind: 'first' });
    expect(second.statusCode).toBe(409);
    expect(second.json().error.code).toBe('FIRST_COUNT_DONE');
    expect((await api('POST', `/stock-counts/${c.id}/post`, owner)).json().error.code).toBe(
      'COUNT_POSTED',
    );
    const edit = await api('PUT', `/stock-counts/${c.id}/lines`, owner, {
      lines: [{ stockItemId: f.box.id, countedMilli: 5_000, valueMinor: 100 }],
    });
    expect(edit.statusCode).toBe(409);
    // even the schema owner cannot rewrite a posted count or its lines
    await expectPgError(
      owned.db.execute(sql`update stock_counts set note = 'x' where id = ${c.id}`),
      /posted stock counts cannot be changed/,
    );
    await expectPgError(
      owned.db.execute(
        sql`update stock_count_lines set counted_milli = 5 where count_id = ${c.id}`,
      ),
      /lines of a posted stock count cannot be changed/,
    );
  });

  it('archived items need no count; items added later are counted too', async () => {
    const f = await fixtures();
    await ok(await api('PATCH', `/stock-items/${f.box.id}`, owner, { isActive: false }));
    const c = await ok(
      await api('POST', `/locations/${loc}/stock-counts`, owner, { kind: 'first' }),
      201,
    );
    const lines = [f.guanciale, f.oil, f.wine].map((i) => ({ stockItemId: i.id, countedMilli: 0 }));
    await ok(await api('PUT', `/stock-counts/${c.id}/lines`, owner, { lines }));
    const archived = await api('PUT', `/stock-counts/${c.id}/lines`, owner, {
      lines: [{ stockItemId: f.box.id, countedMilli: 1 }],
    });
    expect(archived.statusCode).toBe(400);
    const late = await makeItem('Saffron', 'food', 'g');
    const blocked = await api('POST', `/stock-counts/${c.id}/post`, owner);
    expect(blocked.json().error.details.names).toEqual([late.name]);
  });

  it('refuses nonsense lines', async () => {
    const f = await fixtures();
    const c = await ok(
      await api('POST', `/locations/${loc}/stock-counts`, owner, { kind: 'first' }),
      201,
    );
    const put = (lines: unknown[]) => api('PUT', `/stock-counts/${c.id}/lines`, owner, { lines });
    expect((await put([])).statusCode).toBe(400);
    expect((await put([{ stockItemId: f.oil.id, countedMilli: -1 }])).statusCode).toBe(400);
    expect((await put([{ stockItemId: f.oil.id, countedMilli: 1.5 }])).statusCode).toBe(400);
    expect(
      (await put([{ stockItemId: f.oil.id, countedMilli: 1, valueMinor: -5 }])).statusCode,
    ).toBe(400);
    expect(
      (await put([{ stockItemId: '019b2a00-0001-7000-8000-00000000ffff', countedMilli: 1 }]))
        .statusCode,
    ).toBe(400);
  });

  it('locks the base unit of an item that has stock', async () => {
    const f = await fixtures();
    const c = await ok(
      await api('POST', `/locations/${loc}/stock-counts`, owner, { kind: 'first' }),
      201,
    );
    await ok(
      await api('PUT', `/stock-counts/${c.id}/lines`, owner, {
        lines: [
          { stockItemId: f.guanciale.id, countedMilli: 1_000, valueMinor: 50 },
          { stockItemId: f.oil.id, countedMilli: 0 },
          { stockItemId: f.wine.id, countedMilli: 0 },
          { stockItemId: f.box.id, countedMilli: 0 },
        ],
      }),
    );
    await ok(await api('POST', `/stock-counts/${c.id}/post`, owner));
    const res = await api('PATCH', `/stock-items/${f.guanciale.id}`, owner, { baseUnit: 'ml' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('BASE_UNIT_LOCKED');
  });
});

describe('who may count, and where', () => {
  it('keeps staff out, other organisations out, and movements immutable', async () => {
    const f = await fixtures();
    const staff = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/pin-login',
        headers: { 'x-device-token': ORG_A.deviceToken },
        payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
      })
    ).json().accessToken as string;
    expect(
      (await api('POST', `/locations/${loc}/stock-counts`, staff, { kind: 'first' })).statusCode,
    ).toBe(403);
    expect((await api('GET', `/locations/${loc}/stock-levels`, staff)).statusCode).toBe(403);

    const c = await ok(
      await api('POST', `/locations/${loc}/stock-counts`, owner, { kind: 'first' }),
      201,
    );
    await ok(
      await api('PUT', `/stock-counts/${c.id}/lines`, owner, {
        lines: [
          { stockItemId: f.guanciale.id, countedMilli: 2_000, valueMinor: 120 },
          { stockItemId: f.oil.id, countedMilli: 0 },
          { stockItemId: f.wine.id, countedMilli: 0 },
          { stockItemId: f.box.id, countedMilli: 0 },
        ],
      }),
    );
    await ok(await api('POST', `/stock-counts/${c.id}/post`, owner));

    const other = await loginAs(ctx.app, ORG_B.ownerEmail);
    expect((await api('GET', `/stock-counts/${c.id}`, other)).statusCode).toBe(404);
    expect((await api('GET', `/locations/${loc}/stock-levels`, other)).statusCode).toBe(404);
    expect((await api('POST', `/stock-counts/${c.id}/post`, other)).statusCode).toBe(404);

    // movements are history: not even the schema owner edits or deletes one
    await expectPgError(
      owned.db.execute(sql`update stock_movements set qty_milli = 1`),
      /stock movements are immutable/,
    );
    await expectPgError(
      owned.db.execute(sql`delete from stock_movements`),
      /stock movements are immutable/,
    );
    // and the runtime role cannot even try
    await expectPgError(
      withTenant(db, ORG_A.ids.org, (tx) =>
        tx.delete(schema.stockMovements).where(eq(schema.stockMovements.orgId, ORG_A.ids.org)),
      ),
      /permission denied/,
    );
  });

  it('a location manager counts at their location', async () => {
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
    const mgr = await loginAs(ctx.app, 'mgr@alpha.test', 'manager-password-1');
    const c = await ok(
      await api('POST', `/locations/${loc}/stock-counts`, mgr, { kind: 'first' }),
      201,
    );
    expect(c.startedByName).toBe('Mia Manager');
    expect((await ok(await api('GET', `/locations/${loc}/stock-counts`, mgr))).counts).toHaveLength(
      1,
    );
  });
});

describe('invariants', () => {
  it('after any first count, levels = movements and stock value = the ledger', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            category: fc.constantFrom('food', 'beverage', 'packaging'),
            qty: fc.integer({ min: 0, max: 40_000_000 }),
            value: fc.integer({ min: 0, max: 5_000_000 }),
          }),
          { minLength: 1, maxLength: 8 },
        ),
        async (items) => {
          await resetDatabase();
          owner = await loginAs(ctx.app, ORG_A.ownerEmail);
          const made = [];
          for (const [i, it] of items.entries())
            made.push(await makeItem(`Item ${i}`, it.category, 'g'));
          const c = await ok(
            await api('POST', `/locations/${loc}/stock-counts`, owner, { kind: 'first' }),
            201,
          );
          await ok(
            await api('PUT', `/stock-counts/${c.id}/lines`, owner, {
              lines: made.map((m, i) => ({
                stockItemId: m.id,
                countedMilli: items[i]!.qty,
                valueMinor: items[i]!.value,
              })),
            }),
          );
          await ok(await api('POST', `/stock-counts/${c.id}/post`, owner));
          expect(await reconcile()).toEqual([]);
          const b = await balances();
          const total = items.filter((i) => i.qty > 0).reduce((s, i) => s + i.value, 0);
          expect(0 - (b['3900'] ?? 0)).toBe(total); // 0 - x, not -x: no -0 when nothing was counted
          expect((b['1200'] ?? 0) + (b['1210'] ?? 0) + (b['1220'] ?? 0)).toBe(total);
        },
      ),
      { numRuns: 6 },
    );
  }, 120_000);

  it('the reconciliation sees a level that does not match its movements', async () => {
    const f = await fixtures();
    const c = await ok(
      await api('POST', `/locations/${loc}/stock-counts`, owner, { kind: 'first' }),
      201,
    );
    await ok(
      await api('PUT', `/stock-counts/${c.id}/lines`, owner, {
        lines: [
          { stockItemId: f.guanciale.id, countedMilli: 2_000, valueMinor: 120 },
          { stockItemId: f.oil.id, countedMilli: 0 },
          { stockItemId: f.wine.id, countedMilli: 0 },
          { stockItemId: f.box.id, countedMilli: 0 },
        ],
      }),
    );
    await ok(await api('POST', `/stock-counts/${c.id}/post`, owner));
    await owned.db.execute(
      sql`update stock_levels set value_minor = value_minor + 1 where qty_milli > 0`,
    );
    const found = await reconcile();
    expect(found.map((d) => d.what).sort()).toEqual(['level_vs_movements', 'value_vs_ledger']);
  });
});

describe('a first count after deliveries', () => {
  /** One delivery of `qtyMilli` of an item for `priceMinor`, received at the location. */
  async function deliver(name: string, category: string, qtyMilli: number, priceMinor: number) {
    const item = await ok(
      await api('POST', `/businesses/${biz}/stock-items`, owner, {
        name,
        category,
        baseUnit: 'g',
        units: [{ name: 'Delivery', factorMilli: qtyMilli, isDefault: true }],
      }),
      201,
    );
    const supplier = await ok(
      await api('POST', `/businesses/${biz}/suppliers`, owner, {
        name: `${name} supplier`,
        paymentTermsDays: 14,
      }),
      201,
    );
    const again = async () => {
      const po = await ok(
        await api('POST', `/locations/${loc}/purchase-orders`, owner, {
          supplierId: supplier.id,
          lines: [
            {
              stockItemId: item.id,
              unitId: item.units[0].id,
              orderedMilli: 1_000,
              unitPriceMinor: priceMinor,
            },
          ],
        }),
        201,
      );
      await ok(await api('POST', `/purchase-orders/${po.id}/send`, owner));
      await ok(
        await api('POST', `/purchase-orders/${po.id}/receive`, owner, {
          lines: [{ poLineId: po.lines[0].id, receivedMilli: 1_000, unitPriceMinor: priceMinor }],
        }),
        201,
      );
    };
    await again();
    return { id: item.id as string, again };
  }
  const levelOf = async (id: string) =>
    (await ok(await api('GET', `/locations/${loc}/stock-levels`, owner))).levels.find(
      (l: { stockItemId: string }) => l.stockItemId === id,
    );
  async function count(
    lines: { stockItemId: string; countedMilli: number; valueMinor?: number }[],
    beforePosting: () => Promise<void> = async () => undefined,
  ) {
    const c = await ok(
      await api('POST', `/locations/${loc}/stock-counts`, owner, { kind: 'first' }),
      201,
    );
    await ok(await api('PUT', `/stock-counts/${c.id}/lines`, owner, { lines }));
    await beforePosting();
    return ok(await api('POST', `/stock-counts/${c.id}/post`, owner));
  }

  it('sets the stock to what was counted, and books only the difference', async () => {
    const flour = await deliver('Flour', 'food', 25_000_000, 2_000); // 25 kg, $20.00
    const salt = await deliver('Salt', 'food', 1_000_000, 300);
    const syrup = await deliver('Syrup', 'beverage', 2_000_000, 900);
    const gone = await deliver('Yeast', 'food', 500_000, 400);
    const posted = await count([
      { stockItemId: flour.id, countedMilli: 30_000_000, valueMinor: 2_400 }, // 5 kg more, $4.00 more
      { stockItemId: salt.id, countedMilli: 1_000_000, valueMinor: 300 }, // exactly what came
      { stockItemId: syrup.id, countedMilli: 1_500_000, valueMinor: 675 }, // some was used before going live
      { stockItemId: gone.id, countedMilli: 0 },
    ]);
    expect(posted.totalValueMinor).toBe(2_400 + 300 + 675);
    expect(await levelOf(flour.id)).toMatchObject({ qtyMilli: 30_000_000, valueMinor: 2_400 });
    expect(await levelOf(salt.id)).toMatchObject({ qtyMilli: 1_000_000, valueMinor: 300 });
    expect(await levelOf(syrup.id)).toMatchObject({ qtyMilli: 1_500_000, valueMinor: 675 });
    expect(await levelOf(gone.id)).toMatchObject({ qtyMilli: 0, valueMinor: 0 });

    // The deliveries put 2,700 / 900 in inventory and in accounts payable; the count adds the difference only.
    const b = await balances();
    expect(b).toMatchObject({
      '1200': 2_400 + 300,
      '1210': 675,
      '2300': -(2_000 + 300 + 900 + 400),
      '3900': -400,
      '5000': 400, // the yeast, used before the stock was counted
      '5010': 225,
    });
    expect(await reconcile()).toEqual([]);
    const { movements } = await ok(
      await api('GET', `/locations/${loc}/stock-items/${salt.id}/movements`, owner),
    );
    expect(movements.map((x: { kind: string }) => x.kind)).toEqual(['receipt']); // nothing to correct
  });

  it('holds what was counted also when a delivery is entered before posting', async () => {
    const flour = await deliver('Flour', 'food', 25_000_000, 2_000);
    await count([{ stockItemId: flour.id, countedMilli: 50_000_000, valueMinor: 4_000 }], () =>
      flour.again(),
    );
    expect(await levelOf(flour.id)).toMatchObject({ qtyMilli: 50_000_000, valueMinor: 4_000 });
    expect((await balances())['3900'] ?? 0).toBe(0);
    expect(await reconcile()).toEqual([]);
  });
});

describe('opening stock when an item is added', () => {
  const NO_ID = '019b2a00-0009-7000-8000-000000000001';
  const add = (body: object, token = owner) =>
    api('POST', `/businesses/${biz}/stock-items`, token, {
      id: NO_ID,
      name: 'Tomatoes',
      category: 'food',
      baseUnit: 'g',
      opening: { locationId: loc, qtyMilli: 12_000_000, valueMinor: 3_600 },
      ...body,
    });
  const movementsOf = async (id: string) =>
    (await ok(await api('GET', `/locations/${loc}/stock-items/${id}/movements`, owner))).movements;
  const entryCount = async () => {
    const r = await owned.db.execute<{ n: string }>(sql`select count(*) as n from journal_entries`);
    return Number(r.rows[0]!.n);
  };
  const itemCount = async () =>
    (await ok(await api('GET', `/businesses/${biz}/stock-items`, owner))).items.length;

  it('posts it with the item: inventory up, 3900 up, and stock and books agree', async () => {
    const item = await ok(await add({}), 201);
    expect(item.id).toBe(NO_ID);
    await ok(
      await add({
        id: undefined,
        name: 'House red',
        category: 'beverage',
        baseUnit: 'each',
        opening: { locationId: loc, qtyMilli: 6_000, valueMinor: 4_800 },
      }),
      201,
    );
    expect(await balances()).toEqual({ '1200': 3_600, '1210': 4_800, '3900': -8_400 });
    expect(await movementsOf(item.id)).toEqual([
      expect.objectContaining({
        kind: 'opening',
        qtyMilli: 12_000_000,
        valueMinor: 3_600,
        sourceType: 'stock_item',
        byName: 'Alice Alpha',
      }),
    ]);
    expect(await reconcile()).toEqual([]);

    // The journal names it and leads back to the item.
    const entry = (
      await owned.db.execute<{ id: string }>(
        sql`select id from journal_entries where source_type = 'stock_item_opening' and source_id = ${item.id}`,
      )
    ).rows[0]!;
    const detail = await ok(await api('GET', `/journal-entries/${entry.id}`, owner));
    expect(detail.source).toMatchObject({ label: 'Opening stock', refId: item.id });
  });

  it('is posted once, also when the form is sent twice at the same time', async () => {
    const both = await Promise.all([add({}), add({})]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 201]);
    await ok(await add({}));
    expect(await itemCount()).toBe(1);
    expect(await entryCount()).toBe(1);
    expect(await balances()).toEqual({ '1200': 3_600, '3900': -3_600 });
    // The same form with something else in it is not the same item.
    const other = await add({ opening: { locationId: loc, qtyMilli: 1_000, valueMinor: 1 } });
    expect(other.statusCode).toBe(409);
    expect(other.json().error.code).toBe('ITEM_EXISTS');
    expect(await reconcile()).toEqual([]);
  });

  it('adds no item when the opening stock cannot be posted', async () => {
    // Another organisation's location.
    const foreign = await add({
      opening: { locationId: ORG_B.ids.location, qtyMilli: 1_000, valueMinor: 100 },
    });
    expect(foreign.statusCode).toBe(400);
    // An account 3900 of the business's own that is not equity.
    await owned.db.execute(sql`delete from accounts where business_id = ${biz} and code = '3900'`);
    await owned.db.execute(sql`
      insert into accounts (org_id, business_id, code, name, type, currency)
      values (${ORG_A.ids.org}, ${biz}, '3900', 'Odd costs', 'expense', 'USD')`);
    const res = await add({});
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('LEDGER_NOT_READY');
    expect(await itemCount()).toBe(0);
    expect(await balances()).toEqual({});
  });

  it('puts free stock on the shelf without an entry, and none without a quantity', async () => {
    const free = await ok(
      await add({ opening: { locationId: loc, qtyMilli: 5_000, valueMinor: 0 } }),
      201,
    );
    expect(await movementsOf(free.id)).toHaveLength(1);
    const none = await ok(await add({ id: undefined, name: 'Basil', opening: undefined }), 201);
    expect(await movementsOf(none.id)).toEqual([]);
    expect(
      (await add({ opening: { locationId: loc, qtyMilli: 0, valueMinor: 0 } })).statusCode,
    ).toBe(400);
    expect(await entryCount()).toBe(0);
  });

  it('is for owners and managers with the stock and count permissions, business-wide', async () => {
    const member = async (roleKey: string, email: string, locationId?: string) => {
      await ok(
        await api('POST', '/staff', owner, {
          displayName: email,
          roleKey,
          email,
          password: 'member-password-1',
          ...(locationId ? { locationId } : {}),
        }),
        201,
      );
      return loginAs(ctx.app, email, 'member-password-1');
    };
    expect((await add({}, await member('bookkeeper', 'books@alpha.test'))).statusCode).toBe(403);
    expect((await add({}, await member('manager', 'one@alpha.test', loc))).statusCode).toBe(403);
    const manager = await member('manager', 'all@alpha.test');
    await ok(await add({}, manager), 201);
    // May change items, but not say what is on the shelf.
    await owned.db.execute(sql`
      update roles set permissions = array_remove(permissions, 'inventory:count')
      where org_id = ${ORG_A.ids.org} and key = 'manager'`);
    const refused = await add({ id: undefined, name: 'Basil' }, manager);
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error.code).toBe('MISSING_PERMISSION');
    await ok(await add({ id: undefined, name: 'Basil', opening: undefined }, manager), 201);
    expect(await entryCount()).toBe(1);
  });

  it('is not counted twice by a first count: only the difference is booked', async () => {
    const item = await ok(await add({}), 201);
    const same = await ok(
      await add({
        id: undefined,
        name: 'Basil',
        opening: { locationId: loc, qtyMilli: 1_000_000, valueMinor: 900 },
      }),
      201,
    );
    const c = await ok(
      await api('POST', `/locations/${loc}/stock-counts`, owner, { kind: 'first' }),
      201,
    );
    await ok(
      await api('PUT', `/stock-counts/${c.id}/lines`, owner, {
        lines: [
          { stockItemId: item.id, countedMilli: 13_000_000, valueMinor: 3_900 },
          { stockItemId: same.id, countedMilli: 1_000_000, valueMinor: 900 },
        ],
      }),
    );
    await ok(await api('POST', `/stock-counts/${c.id}/post`, owner));
    expect(await balances()).toEqual({ '1200': 4_800, '3900': -4_800 });
    expect(
      (await movementsOf(item.id)).map((m: { qtyMilli: number }) => m.qtyMilli).sort(),
    ).toEqual([1_000_000, 12_000_000]);
    expect(await movementsOf(same.id)).toHaveLength(1);
    expect(await reconcile()).toEqual([]);
  });

  it('agrees with the books whatever opening stock and counts say', async () => {
    const cents = fc.integer({ min: 0, max: 500_000 });
    const qty = fc.integer({ min: 1, max: 50_000_000 });
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            category: fc.constantFrom('food', 'beverage', 'packaging'),
            opening: fc.option(fc.record({ qtyMilli: qty, valueMinor: cents }), { nil: undefined }),
            counted: fc.record({ countedMilli: qty, valueMinor: cents }),
          }),
          { minLength: 1, maxLength: 4 },
        ),
        async (rows) => {
          await resetDatabase();
          owner = await loginAs(ctx.app, ORG_A.ownerEmail);
          const lines: object[] = [];
          for (const [i, r] of rows.entries()) {
            const item = await ok(
              await add({
                id: undefined,
                name: `Item ${i}`,
                category: r.category,
                opening: r.opening ? { locationId: loc, ...r.opening } : undefined,
              }),
              201,
            );
            lines.push({ stockItemId: item.id, ...r.counted });
          }
          const opened = rows.reduce((s, r) => s + (r.opening?.valueMinor ?? 0), 0);
          expect(0 - ((await balances())['3900'] ?? 0)).toBe(opened);
          expect(await reconcile()).toEqual([]);
          const c = await ok(
            await api('POST', `/locations/${loc}/stock-counts`, owner, { kind: 'first' }),
            201,
          );
          await ok(await api('PUT', `/stock-counts/${c.id}/lines`, owner, { lines }));
          await ok(await api('POST', `/stock-counts/${c.id}/post`, owner));
          const b = await balances();
          expect((b['1200'] ?? 0) + (b['1210'] ?? 0) + (b['1220'] ?? 0)).toBe(
            rows.reduce((s, r) => s + r.counted.valueMinor, 0),
          );
          expect(await reconcile()).toEqual([]);
        },
      ),
      { numRuns: 8 },
    );
  }, 60_000);

  it('keeps the type while there is stock on the books', async () => {
    const item = await ok(await add({}), 201);
    const res = await api('PATCH', `/stock-items/${item.id}`, owner, { category: 'beverage' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('TYPE_LOCKED');
    expect(await reconcile()).toEqual([]);
    const empty = await ok(await add({ id: undefined, name: 'Basil', opening: undefined }), 201);
    await ok(await api('PATCH', `/stock-items/${empty.id}`, owner, { category: 'beverage' }));
  });
});

describe('maximum stock, categories and areas', () => {
  it('keeps them, joins a name already in use, and refuses a maximum below the reorder level', async () => {
    const make = (body: object) =>
      api('POST', `/businesses/${biz}/stock-items`, owner, {
        category: 'food',
        baseUnit: 'g',
        ...body,
      });
    const a = await ok(
      await make({
        name: 'Flour',
        ownCategory: 'Dry goods',
        area: 'Walk-in fridge',
        parMilli: 5_000,
        maxMilli: 9_000,
      }),
      201,
    );
    expect(a).toMatchObject({ ownCategory: 'Dry goods', maxMilli: 9_000, parMilli: 5_000 });
    const b = await ok(
      await make({ name: 'Salt', ownCategory: 'dry Goods', area: 'walk-in fridge' }),
      201,
    );
    expect(b).toMatchObject({
      ownCategory: 'Dry goods',
      area: 'Walk-in fridge',
      parMilli: null,
      maxMilli: null,
    });
    const low = await make({ name: 'Rice', parMilli: 5_000, maxMilli: 4_000 });
    expect(low.json().error.code).toBe('MAX_BELOW_REORDER');
    const patched = await api('PATCH', `/stock-items/${a.id}`, owner, { parMilli: 10_000 });
    expect(patched.json().error.code).toBe('MAX_BELOW_REORDER');
    const cleared = await ok(
      await api('PATCH', `/stock-items/${a.id}`, owner, { maxMilli: null, ownCategory: null }),
    );
    expect(cleared).toMatchObject({ maxMilli: null, ownCategory: null, area: 'Walk-in fridge' });
  });
});
