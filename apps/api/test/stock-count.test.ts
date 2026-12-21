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

    // the levels hold what was counted; the empty one has no level movement
    const levels = (await ok(await api('GET', `/locations/${loc}/stock-levels`, owner))).levels as {
      stockItemId: string;
      qtyMilli: number;
      valueMinor: number;
    }[];
    const level = (id: string) => levels.find((l) => l.stockItemId === id);
    expect(level(f.guanciale.id)).toMatchObject({ qtyMilli: 1_800_000, valueMinor: 3_312 });
    expect(level(f.oil.id)).toMatchObject({ qtyMilli: 4_500_000, valueMinor: 2_655 });
    expect(level(f.wine.id)).toMatchObject({ qtyMilli: 18_000, valueMinor: 14_220 });
    expect(level(f.box.id)).toBeUndefined();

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

    // the books: inventory up per category, owner's equity up by the total
    const b = await balances();
    expect(b['1200']).toBe(3_312 + 2_655);
    expect(b['1210']).toBe(14_220);
    expect(b['1220'] ?? 0).toBe(0);
    expect(b['3000']).toBe(-(3_312 + 2_655 + 14_220));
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
          expect(0 - (b['3000'] ?? 0)).toBe(total); // 0 - x, not -x: no -0 when nothing was counted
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
    await owned.db.execute(sql`update stock_levels set value_minor = value_minor + 1`);
    const found = await reconcile();
    expect(found.map((d) => d.what).sort()).toEqual(['level_vs_movements', 'value_vs_ledger']);
  });
});
