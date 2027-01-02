import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, withTenant, type Db } from '../src/db';
import { reconcileStock } from '../src/stock/levels';
import { bearer, createTestApp, loginAs, ORG_A, resetDatabase, STAFF_PIN } from './helpers';

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
let db: Db;
let closeDb: () => Promise<void>;
beforeAll(async () => {
  ctx = await createTestApp();
  const c = createDb(process.env.DATABASE_URL!);
  db = c.db;
  closeDb = () => c.pool.end();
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
const refused = async (res: Awaited<ReturnType<typeof api>>, status: number, code: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(res.json().error.code).toBe(code);
};

let beef: string;
let wine: string;
let other: string;

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  beef = (
    await post(`/businesses/${biz}/stock-items`, { name: 'Beef', category: 'food', baseUnit: 'g' })
  ).id;
  wine = (
    await post(`/businesses/${biz}/stock-items`, {
      name: 'House red',
      category: 'beverage',
      baseUnit: 'ml',
    })
  ).id;
  other = (
    await post(`/locations`, { businessId: biz, name: 'Second site', timezone: 'America/New_York' })
  ).id;
});

/** Opening stock at a location: 10 kg beef for $100 and 7.5 L wine for $60 (or what is given). */
async function firstCount(at: string, beefMilli = 10_000_000, beefValue = 10_000) {
  const count = await post(`/locations/${at}/stock-counts`, { kind: 'first' });
  await ok(
    await api('PUT', `/stock-counts/${count.id}/lines`, owner, {
      lines: [
        {
          stockItemId: beef,
          countedMilli: beefMilli,
          valueMinor: beefMilli > 0 ? beefValue : null,
        },
        { stockItemId: wine, countedMilli: 7_500_000, valueMinor: 6_000 },
      ],
    }),
  );
  await ok(await api('POST', `/stock-counts/${count.id}/post`, owner));
}

const levelsAt = async (at: string) =>
  Object.fromEntries(
    (await ok(await api('GET', `/locations/${at}/stock-levels`, owner))).levels.map(
      (l: { stockItemId: string; qtyMilli: number; valueMinor: number }) => [
        l.stockItemId,
        [l.qtyMilli, l.valueMinor],
      ],
    ),
  );
/** Debits per account code of the entries posted for one source. */
const entryOf = async (sourceType: string, sourceId: string) =>
  (
    await withTenant(db, ORG_A.ids.org, (tx) =>
      tx.execute<{ code: string; debit: string; credit: string }>(sql`
        select a.code, sum(jl.debit_minor) as debit, sum(jl.credit_minor) as credit
        from journal_entries je
        join journal_lines jl on jl.entry_id = je.id
        join accounts a on a.id = jl.account_id
        where je.source_type = ${sourceType} and je.source_id = ${sourceId}
        group by a.code order by a.code`),
    )
  ).rows.map((r) => [r.code, Number(r.debit), Number(r.credit)]);
const reconcile = () => withTenant(db, ORG_A.ids.org, (tx) => reconcileStock(tx, biz));

describe('waste (phase 4 slice 6)', () => {
  it('takes stock out at the average cost and posts it to waste and spoilage', async () => {
    await refused(
      await api('POST', `/locations/${loc}/stock-waste`, owner, {
        stockItemId: beef,
        qtyMilli: 400_000,
        reason: 'spoiled',
      }),
      409,
      'INVENTORY_NOT_LIVE',
    );
    await firstCount(loc);

    const w = await post(`/locations/${loc}/stock-waste`, {
      stockItemId: beef,
      qtyMilli: 400_000,
      reason: 'spoiled',
      note: '  Left out of the fridge  ',
    });
    // 400 g of 10 kg worth $100 = $4.00
    expect(w).toMatchObject({
      stockItemName: 'Beef',
      qtyMilli: 400_000,
      valueMinor: 400,
      reason: 'spoiled',
      note: 'Left out of the fridge',
      loggedByName: expect.any(String),
    });
    await post(`/locations/${loc}/stock-waste`, {
      stockItemId: wine,
      qtyMilli: 750_000,
      reason: 'dropped',
    });
    expect(await levelsAt(loc)).toEqual({
      [beef]: [9_600_000, 9_600],
      [wine]: [6_750_000, 5_400],
    });
    expect(await entryOf('stock_waste', w.id)).toEqual([
      ['1200', 0, 400],
      ['5100', 400, 0],
    ]);

    const list = await ok(await api('GET', `/locations/${loc}/stock-waste`, owner));
    expect(list.totalMinor).toBe(1_000);
    expect(list.waste.map((x: { reason: string }) => x.reason)).toEqual(['dropped', 'spoiled']);

    const moves = await ok(
      await api('GET', `/locations/${loc}/stock-items/${beef}/movements`, owner),
    );
    expect(moves.movements[0]).toMatchObject({
      kind: 'waste',
      qtyMilli: -400_000,
      valueMinor: -400,
      note: 'Spoiled: Left out of the fridge',
    });
    expect(await reconcile()).toEqual([]);
  });

  it('allows waste past what is on hand (it costs nothing below zero) and refuses archived items', async () => {
    await firstCount(loc, 1_000_000, 1_000);
    const all = await post(`/locations/${loc}/stock-waste`, {
      stockItemId: beef,
      qtyMilli: 1_500_000,
      reason: 'overproduced',
    });
    // takes the whole value of what there was
    expect(all.valueMinor).toBe(1_000);
    expect(await levelsAt(loc)).toMatchObject({ [beef]: [-500_000, 0] });
    expect(await reconcile()).toEqual([]);

    await ok(await api('PATCH', `/stock-items/${wine}`, owner, { isActive: false }));
    await refused(
      await api('POST', `/locations/${loc}/stock-waste`, owner, {
        stockItemId: wine,
        qtyMilli: 1_000,
        reason: 'other',
      }),
      409,
      'ITEM_ARCHIVED',
    );
  });

  it('needs inventory:receive', async () => {
    await firstCount(loc);
    const pin = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/pin-login',
      headers: { 'x-device-token': ORG_A.deviceToken },
      payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
    });
    const staff = pin.json().accessToken as string;
    await refused(
      await api('POST', `/locations/${loc}/stock-waste`, staff, {
        stockItemId: beef,
        qtyMilli: 1_000,
        reason: 'staff_meal',
      }),
      403,
      'FORBIDDEN',
    );
  });
});

describe('transfers (phase 4 slice 6)', () => {
  it('moves stock and its value to another location with no journal entry', async () => {
    await firstCount(loc);
    const body = { stockItemId: beef, toLocationId: other, qtyMilli: 2_000_000 };
    await refused(
      await api('POST', `/locations/${loc}/stock-transfers`, owner, body),
      409,
      'INVENTORY_NOT_LIVE',
    );
    await firstCount(other, 1_000_000, 1_200);

    const t = await post(`/locations/${loc}/stock-transfers`, { ...body, note: 'For Saturday' });
    // 2 kg of 10 kg worth $100 leaves at $20.00
    expect(t).toMatchObject({
      fromLocationId: loc,
      toLocationId: other,
      toLocationName: 'Second site',
      qtyMilli: 2_000_000,
      valueMinor: 2_000,
      note: 'For Saturday',
    });
    expect(await levelsAt(loc)).toMatchObject({ [beef]: [8_000_000, 8_000] });
    // 1 kg at $12 + 2 kg at $20 = 3 kg worth $32
    expect(await levelsAt(other)).toMatchObject({ [beef]: [3_000_000, 3_200] });
    expect(await entryOf('stock_shortfall', t.id)).toEqual([]);

    const sent = await ok(await api('GET', `/locations/${loc}/stock-transfers`, owner));
    const got = await ok(await api('GET', `/locations/${other}/stock-transfers`, owner));
    expect(sent.transfers.map((x: { id: string }) => x.id)).toEqual([t.id]);
    expect(got.transfers.map((x: { id: string }) => x.id)).toEqual([t.id]);
    const moves = await ok(
      await api('GET', `/locations/${other}/stock-items/${beef}/movements`, owner),
    );
    expect(moves.movements[0]).toMatchObject({
      kind: 'transfer_in',
      qtyMilli: 2_000_000,
      valueMinor: 2_000,
    });

    await refused(
      await api('POST', `/locations/${loc}/stock-transfers`, owner, {
        ...body,
        qtyMilli: 8_000_001,
      }),
      409,
      'NOT_ENOUGH_STOCK',
    );
    await refused(
      await api('POST', `/locations/${loc}/stock-transfers`, owner, { ...body, toLocationId: loc }),
      400,
      'SAME_LOCATION',
    );
    expect(await reconcile()).toEqual([]);
  });

  it('settles the cost of what the receiver used before the stock arrived', async () => {
    await firstCount(loc);
    await firstCount(other, 0);
    // the second site is 500 g short (used it before any arrived)
    await post(`/locations/${other}/stock-waste`, {
      stockItemId: beef,
      qtyMilli: 500_000,
      reason: 'other',
    });
    const t = await post(`/locations/${loc}/stock-transfers`, {
      stockItemId: beef,
      toLocationId: other,
      qtyMilli: 2_000_000,
    });
    expect(t.valueMinor).toBe(2_000);
    // 1.5 kg left worth $15; the $5 of the 500 g short went to cost of sales
    expect(await levelsAt(other)).toMatchObject({ [beef]: [1_500_000, 1_500] });
    expect(await entryOf('stock_shortfall', t.id)).toEqual([
      ['1200', 0, 500],
      ['5000', 500, 0],
    ]);
    expect(await reconcile()).toEqual([]);
  });
});
