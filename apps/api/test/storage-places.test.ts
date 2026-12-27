import { migrationsFolder } from '@tably/db/migrations';
import { newId, type StoragePlaces } from '@tably/domain';
import { sql } from 'drizzle-orm';
import * as fc from 'fast-check';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, withTenant } from '../src/db';
import { reconcileStock } from '../src/stock/levels';
import { bearer, createTestApp, loginAs, ORG_A, ORG_B, resetDatabase, STAFF_PIN } from './helpers';

// Storage places inside a venue (docs/phase-8-plan.md §6): quantities per place, one value per venue. Whatever is done, the
// places add up to the venue, the movements to the places, and the value to 1200 + 1210 + 1220.

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
let staff: string;
const owned = createDb(process.env.DATABASE_OWNER_URL!);
const { org, business: biz, location: loc } = ORG_A.ids;

beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
  await owned.pool.end();
});

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT';
const api = (method: Method, url: string, payload?: unknown, token = owner) =>
  ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: bearer(token),
    payload: payload as never,
  });
async function ok(res: ReturnType<typeof api>) {
  const r = await res;
  expect(r.statusCode, r.body).toBeLessThan(300);
  return r.json();
}
async function refused(res: ReturnType<typeof api>, status: number, code: string) {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  expect(r.json().error.code).toBe(code);
}
const post = (url: string, body: unknown, token = owner) => ok(api('POST', url, body, token));
const places = (at = loc): Promise<StoragePlaces> =>
  ok(api('GET', `/locations/${at}/storage-places`));

let main: string;
let kitchen: string;
let bar: string;
let grill: string;
let taps: string;
let burger: string;
let beer: string;
let bread: string;
let beef: string;
let hops: string;
let beefCase: string;
let supplier: string;

async function addPlace(name: string, kind = 'kitchen', at = loc) {
  const p: StoragePlaces = await post(`/locations/${at}/storage-places`, { name, kind });
  return p.places.find((x) => x.name === name)!.id;
}
const station = (stationId: string, placeId: string | null) =>
  ok(api('PUT', `/locations/${loc}/station-places`, { stationId, placeId }));
const move = (from: string, to: string, lines: [string, number][], id = newId()) =>
  api('POST', `/locations/${loc}/place-moves`, {
    id,
    fromPlaceId: from,
    toPlaceId: to,
    lines: lines.map(([stockItemId, qtyMilli]) => ({ stockItemId, qtyMilli })),
  });

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const id = async (url: string, body: unknown) => (await post(url, body)).id as string;
  grill = await id(`/businesses/${biz}/stations`, { name: 'Grill 2' });
  taps = await id(`/businesses/${biz}/stations`, { name: 'Taps' });
  const tax = await id(`/businesses/${biz}/tax-categories`, { name: 'Tax', ratePpm: 0 });
  const cat = await id(`/businesses/${biz}/menu-categories`, { name: 'All' });
  const dish = (name: string, stationId: string | null) =>
    id(`/businesses/${biz}/menu-items`, {
      categoryId: cat,
      taxCategoryId: tax,
      name,
      basePriceMinor: 1_000,
      stationId,
    });
  burger = await dish('Burger', grill);
  beer = await dish('Beer', taps);
  bread = await dish('Bread', null);
  const beefItem = await post(`/businesses/${biz}/stock-items`, {
    name: 'Beef',
    category: 'food',
    baseUnit: 'g',
    units: [{ name: 'Case 1 kg', factorMilli: 1_000_000, isDefault: true }],
  });
  beef = beefItem.id;
  beefCase = beefItem.units[0].id;
  hops = await id(`/businesses/${biz}/stock-items`, {
    name: 'Hops',
    category: 'beverage',
    baseUnit: 'g',
  });
  // a burger takes 100 g beef, a beer 30 g hops, bread 7 g beef (dripping)
  for (const [menuItem, stockItemId, qtyMilli] of [
    [burger, beef, 100_000],
    [beer, hops, 30_000],
    [bread, beef, 7_000],
  ] as const)
    await post(`/businesses/${biz}/recipes`, {
      target: { kind: 'menu_item', id: menuItem },
      yieldMilli: 1_000,
      validFrom: '2026-01-01T00:00:00Z',
      lines: [{ stockItemId, qtyMilli }],
    });
  supplier = await id(`/businesses/${biz}/suppliers`, { name: 'Greco' });
  main = (await places()).places[0]!.id;
  kitchen = await addPlace('Kitchen');
  bar = await addPlace('Bar');
  await station(grill, kitchen);
  await station(taps, bar);
  staff = (
    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/pin-login',
      headers: { 'x-device-token': ORG_A.deviceToken },
      payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
    })
  ).json().accessToken;
});

/** Opening stock: 10 kg beef for $100.03, 5 kg hops for $33.10. */
async function firstCount(at = loc) {
  const count = await post(`/locations/${at}/stock-counts`, { kind: 'first' });
  await ok(
    api('PUT', `/stock-counts/${count.id}/lines`, {
      lines: [
        { stockItemId: beef, countedMilli: 10_000_000, valueMinor: 10_003 },
        { stockItemId: hops, countedMilli: 5_000_000, valueMinor: 3_310 },
      ],
    }),
  );
  await post(`/stock-counts/${count.id}/post`, {});
}
async function sell(...lines: [string, number][]) {
  let order = await post('/orders', { locationId: loc, type: 'takeaway', covers: 1 }, staff);
  for (const [menuItemId, quantity] of lines)
    order = await post(`/orders/${order.id}/lines`, { menuItemId, quantity, course: 1 }, staff);
  order = (await post(`/orders/${order.id}/send`, {}, staff)).order;
  const paid = await post(
    `/orders/${order.id}/payments`,
    { method: 'card', amountMinor: order.totalMinor },
    staff,
  );
  return paid.order;
}
async function deliver(cases: number, price: number, placeId?: string) {
  const po = await post(`/locations/${loc}/purchase-orders`, {
    supplierId: supplier,
    lines: [
      {
        stockItemId: beef,
        unitId: beefCase,
        quantityMilli: cases * 1000,
        orderedMilli: cases * 1000,
        unitPriceMinor: price,
      },
    ],
  });
  await post(`/purchase-orders/${po.id}/send`, {});
  return post(`/purchase-orders/${po.id}/receive`, {
    id: newId(),
    ...(placeId ? { placeId } : {}),
    lines: [{ poLineId: po.lines[0].id, receivedMilli: cases * 1000, unitPriceMinor: price }],
  });
}

/** What each place holds of an item. */
async function held(stockItemId: string, at = loc) {
  const { levels } = await ok(api('GET', `/locations/${at}/stock-levels`));
  const l = levels.find((x: { stockItemId: string }) => x.stockItemId === stockItemId);
  return Object.fromEntries(
    (l?.places ?? []).map((p: { placeId: string; qtyMilli: number }) => [p.placeId, p.qtyMilli]),
  ) as Record<string, number>;
}
const written = async () => {
  const { rows } = await owned.db.execute<{ n: string }>(sql`
    select (select count(*) from journal_entries) || '/' || (select coalesce(sum(debit_minor), 0) from journal_lines)
      || '/' || (select coalesce(sum(value_minor), 0) from stock_movements) as n`);
  return rows[0]!.n;
};
const reconcile = () => withTenant(owned.db, org, (tx) => reconcileStock(tx, biz));
async function everythingAgrees(step: string) {
  expect(await reconcile(), step).toEqual([]);
  const p = await places();
  expect(
    p.places.reduce((s, x) => s + x.valueMinor, 0),
    step,
  ).toBe(p.stockValueMinor);
}

describe('a venue and its places', () => {
  it('has a Main store from the start, also a venue made later; a head office has none', async () => {
    const at = (
      await post('/locations', { businessId: biz, name: 'Second', timezone: 'America/New_York' })
    ).id;
    expect((await places(at)).places).toMatchObject([
      { name: 'Main store', kind: 'store', isReceiving: true, isSalesDefault: true, items: 0 },
    ]);
    const { rows } = await owned.db.execute<{ n: number }>(sql`
      select count(*)::int as n from locations l where kind = 'head_office'
        and exists (select 1 from storage_places p where p.location_id = l.id)`);
    expect(rows[0]!.n).toBe(0);
  });

  it('a move lowers one place and raises the other, and changes no value and no entry', async () => {
    await firstCount();
    const before = await written();
    await ok(
      move(main, kitchen, [
        [beef, 4_000_000],
        [hops, 1],
      ]),
    );
    expect(await held(beef)).toEqual({ [main]: 6_000_000, [kitchen]: 4_000_000 });
    expect(await held(hops)).toEqual({ [main]: 4_999_999, [kitchen]: 1 });
    expect(await written()).toBe(before);
    await everythingAgrees('moved');
    const { movements } = await ok(api('GET', `/locations/${loc}/stock-items/${beef}/movements`));
    expect(
      movements
        .slice(0, 2)
        .map((m: { kind: string; placeName: string; valueMinor: number }) => [
          m.kind,
          m.placeName,
          m.valueMinor,
        ])
        .sort(),
    ).toEqual([
      ['place_in', 'Kitchen', 0],
      ['place_out', 'Main store', 0],
    ]);
    expect((await ok(api('GET', `/locations/${loc}/place-moves`))).moves).toMatchObject([
      { fromPlaceName: 'Main store', toPlaceName: 'Kitchen', byName: expect.any(String) },
    ]);
  });

  it('a move is refused when the place holds less, to itself, twice the same item, before the first count', async () => {
    await refused(move(main, kitchen, [[beef, 1]]), 409, 'INVENTORY_NOT_LIVE');
    await firstCount();
    await refused(move(main, kitchen, [[beef, 10_000_001]]), 409, 'NOT_ENOUGH_STOCK');
    await refused(move(kitchen, bar, [[beef, 1]]), 409, 'NOT_ENOUGH_STOCK');
    await refused(move(main, main, [[beef, 1]]), 400, 'SAME_PLACE');
    await refused(
      move(main, kitchen, [
        [beef, 1],
        [beef, 2],
      ]),
      400,
      'DUPLICATE_LINE',
    );
    await refused(move(main, newId(), [[beef, 1]]), 400, 'INVALID_REFERENCE');
    expect(await held(beef)).toEqual({ [main]: 10_000_000 });
  });

  it('a move sent twice, also at the same moment, moves once', async () => {
    await firstCount();
    const id = newId();
    const both = await Promise.all([
      move(main, kitchen, [[beef, 1_000]], id),
      move(main, kitchen, [[beef, 1_000]], id),
    ]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 201]);
    expect((await held(beef))[kitchen]).toBe(1_000);
    await refused(move(main, kitchen, [[beef, 2_000]], id), 409, 'MOVE_EXISTS');
    // two people taking the last of it: one of them is refused
    const race = await Promise.all([
      move(main, kitchen, [[beef, 9_999_000]]),
      move(main, bar, [[beef, 9_999_000]]),
    ]);
    expect(race.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    await everythingAgrees('raced');
  });
});

describe('who takes from where', () => {
  it("a sale takes from its stations' places, a line without one from the marked place, below zero if it must", async () => {
    await firstCount();
    await ok(move(main, kitchen, [[beef, 250_000]]));
    await sell([burger, 2], [beer, 1], [bread, 1]);
    expect(await held(beef)).toEqual({ [main]: 9_743_000, [kitchen]: 50_000 });
    expect(await held(hops)).toEqual({ [main]: 5_000_000, [bar]: -30_000 });
    await everythingAgrees('sold');
    const attention = await ok(api('GET', `/locations/${loc}/stock-attention`));
    expect(attention.negative).toMatchObject([
      { stockItemId: hops, qtyMilli: -30_000, placeName: 'Bar' },
    ]);
    // the mark moves: bread now comes out of the bar
    await ok(api('PATCH', `/storage-places/${bar}`, { isSalesDefault: true }));
    await sell([bread, 1]);
    expect((await held(beef))[bar]).toBe(-7_000);
    await everythingAgrees('mark moved');
  });

  it('a delivery arrives where it is told, else at the marked place; waste, transfers and counts too', async () => {
    await firstCount();
    await deliver(2, 1_111);
    await deliver(1, 1_111, kitchen);
    expect(await held(beef)).toEqual({ [main]: 12_000_000, [kitchen]: 1_000_000 });
    const waste = (body: object) =>
      api('POST', `/locations/${loc}/stock-waste`, {
        stockItemId: beef,
        qtyMilli: 100_000,
        reason: 'dropped',
        ...body,
      });
    await ok(waste({}));
    await ok(waste({ placeId: kitchen }));
    expect(await held(beef)).toEqual({ [main]: 11_900_000, [kitchen]: 900_000 });
    // a count of the kitchen asks for what was ever there, and changes the kitchen only
    const count = await post(`/locations/${loc}/stock-counts`, {
      kind: 'regular',
      placeId: kitchen,
    });
    expect(count).toMatchObject({ placeId: kitchen, placeName: 'Kitchen', itemIds: [beef] });
    const other = await post(`/locations/${loc}/stock-counts`, { kind: 'regular' });
    expect(other.placeId).toBe(main);
    expect(other.itemIds.toSorted()).toEqual([beef, hops].toSorted());
    await ok(
      api('PUT', `/stock-counts/${count.id}/lines`, {
        lines: [
          { stockItemId: beef, countedMilli: 850_000 },
          { stockItemId: hops, countedMilli: 10_000 },
        ],
      }),
    );
    const seen = await post(`/stock-counts/${count.id}/submit`, {});
    expect(
      seen.lines.map((l: { expectedMilli: number; differenceMilli: number }) => [
        l.expectedMilli,
        l.differenceMilli,
      ]),
    ).toEqual([
      [900_000, -50_000],
      [0, 10_000],
    ]);
    await post(`/stock-counts/${count.id}/post`, {});
    expect(await held(beef)).toEqual({ [main]: 11_900_000, [kitchen]: 850_000 });
    expect(await held(hops)).toEqual({ [main]: 5_000_000, [kitchen]: 10_000 });
    await everythingAgrees('counted');
  });

  it('transfers leave from and arrive at a place, never more than it holds', async () => {
    const second = (
      await post('/locations', { businessId: biz, name: 'Second', timezone: 'America/New_York' })
    ).id;
    await firstCount();
    await firstCount(second);
    const there = await addPlace('Cellar', 'store', second);
    await ok(move(main, kitchen, [[beef, 100_000]]));
    const send = (body: object) =>
      api('POST', `/locations/${loc}/stock-transfers`, {
        stockItemId: beef,
        toLocationId: second,
        qtyMilli: 100_000,
        ...body,
      });
    await refused(send({ fromPlaceId: bar }), 409, 'NOT_ENOUGH_STOCK');
    await refused(send({ toPlaceId: bar }), 400, 'INVALID_REFERENCE');
    await ok(send({ fromPlaceId: kitchen, toPlaceId: there }));
    expect(await held(beef)).toEqual({ [main]: 9_900_000, [kitchen]: 0 });
    expect((await held(beef, second))[there]).toBe(100_000);
    await everythingAgrees('transferred');
  });

  it('goes back to the place it was taken from: refunds and re-runs', async () => {
    await firstCount();
    await ok(move(main, kitchen, [[beef, 1_000_000]]));
    // 200 g from the kitchen, 7 g from the store
    const o = await sell([burger, 2], [bread, 1]);
    await post(`/orders/${o.id}/refunds`, { method: 'card', reason: 'Cold' });
    const back = (qtyMilli: number) =>
      post(`/orders/${o.id}/stock-returns`, { stockItemId: beef, qtyMilli });
    await back(150_000);
    expect(await held(beef)).toEqual({ [main]: 8_993_000, [kitchen]: 950_000 });
    await back(57_000);
    expect(await held(beef)).toEqual({ [main]: 9_000_000, [kitchen]: 1_000_000 });
    await everythingAgrees('returned');

    const p = await sell([burger, 1], [bread, 1]);
    expect(p.status).toBe('paid');
    // the burger was really 60 g: 40 g come back to the kitchen
    await post(`/businesses/${biz}/recipes`, {
      target: { kind: 'menu_item', id: burger },
      yieldMilli: 1_000,
      lines: [{ stockItemId: beef, qtyMilli: 60_000 }],
    });
    // and the grill moves to the bar meanwhile: what was taken from the kitchen is still the kitchen's
    await station(grill, bar);
    await post(`/locations/${loc}/deduction-runs`, { from: p.tradingDay, to: p.tradingDay });
    const now = await held(beef);
    expect(now[bar] ?? 0).toBe(0);
    // The first sale's beef came back already: the re-run gives none of it back a second time.
    expect(now).toEqual({ [main]: 9_000_000 - 7_000, [kitchen]: 1_000_000 - 60_000 });
    await everythingAgrees('re-run');
  });
});

describe('any order of things over three places', () => {
  it('keeps places, movements, value and books together', async () => {
    await firstCount();
    const at = [main, kitchen, bar];
    const p = fc.nat(2).map((i) => at[i]!);
    let step = 0;
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.oneof(
            fc.record({
              do: fc.constant('move' as const),
              a: p,
              b: p,
              q: fc.integer({ min: 1, max: 3_000_000 }),
            }),
            fc.record({
              do: fc.constant('sell' as const),
              n: fc.integer({ min: 1, max: 9 }),
              m: fc.nat(5),
            }),
            fc.record({
              do: fc.constant('deliver' as const),
              a: p,
              n: fc.integer({ min: 1, max: 4 }),
              price: fc.integer({ min: 1, max: 3_333 }),
            }),
            fc.record({
              do: fc.constant('waste' as const),
              a: p,
              q: fc.integer({ min: 1, max: 900_000 }),
            }),
            fc.record({ do: fc.constant('count' as const), a: p, q: fc.nat(4_000_000) }),
          ),
          { minLength: 4, maxLength: 7 },
        ),
        async (steps) => {
          for (const s of steps) {
            const before = await written();
            if (s.do === 'move') {
              const r = await move(s.a, s.b, [[beef, s.q]]);
              expect([201, 400, 409]).toContain(r.statusCode);
              expect(await written()).toBe(before);
            } else if (s.do === 'sell')
              await sell(
                [burger, s.n],
                [bread, s.n],
                ...(s.m ? [[beer, s.m] as [string, number]] : []),
              );
            else if (s.do === 'deliver') await deliver(s.n, s.price, s.a);
            else if (s.do === 'waste')
              await ok(
                api('POST', `/locations/${loc}/stock-waste`, {
                  stockItemId: beef,
                  qtyMilli: s.q,
                  reason: 'spoiled',
                  placeId: s.a,
                }),
              );
            else {
              const c = await post(`/locations/${loc}/stock-counts`, {
                kind: 'regular',
                placeId: s.a,
              });
              await ok(
                api('PUT', `/stock-counts/${c.id}/lines`, {
                  lines: [{ stockItemId: beef, countedMilli: s.q }],
                }),
              );
              await post(`/stock-counts/${c.id}/submit`, { blankAsZero: true });
              await post(`/stock-counts/${c.id}/post`, {});
              expect((await held(beef))[s.a]).toBe(s.q);
            }
            await everythingAgrees(`${++step}: ${s.do}`);
          }
        },
      ),
      { numRuns: 6 },
    );
  }, 120_000);
});

describe('changing the places', () => {
  it('a place in use is not archived; one that is empty is, and comes back', async () => {
    await firstCount();
    const patch = (id: string, body: object) => api('PATCH', `/storage-places/${id}`, body);
    await refused(patch(main, { isActive: false }), 409, 'PLACE_IN_USE');
    await refused(patch(kitchen, { isActive: false }), 409, 'PLACE_IN_USE'); // the grill's
    await station(grill, null);
    await ok(move(main, kitchen, [[beef, 5]]));
    await refused(patch(kitchen, { isActive: false }), 409, 'PLACE_IN_USE');
    await ok(move(kitchen, main, [[beef, 5]]));
    await ok(patch(kitchen, { isActive: false }));
    await refused(move(main, kitchen, [[beef, 5]]), 409, 'PLACE_ARCHIVED');
    await refused(
      api('PUT', `/locations/${loc}/station-places`, { stationId: grill, placeId: kitchen }),
      409,
      'PLACE_ARCHIVED',
    );
    await refused(patch(kitchen, { isReceiving: true }), 409, 'PLACE_ARCHIVED');
    await ok(patch(kitchen, { isActive: true, name: 'Hot kitchen' }));
    await refused(patch(kitchen, { name: 'BAR' }), 409, 'PLACE_EXISTS');
    await refused(
      api('POST', `/locations/${loc}/storage-places`, { name: ' main  STORE', kind: 'store' }),
      409,
      'PLACE_EXISTS',
    );
    const { changes } = await places();
    expect(
      changes
        .map((c) => c.kind)
        .slice(0, 4)
        .toSorted(),
    ).toEqual(['archived', 'renamed', 'restored', 'station_set'].toSorted());
    expect(changes.every((c) => c.byName.length > 0)).toBe(true);
  });

  it('needs its own permission, at the own venue, in the own organisation', async () => {
    const other = await loginAs(ctx.app, ORG_B.ownerEmail);
    await refused(
      api('GET', `/locations/${loc}/storage-places`, undefined, other),
      404,
      'NOT_FOUND',
    );
    await refused(
      api('PATCH', `/storage-places/${kitchen}`, { name: 'X' }, other),
      404,
      'NOT_FOUND',
    );
    await owned.db.execute(
      sql`update roles set permissions = array_remove(permissions, 'inventory:places') where org_id = ${org}`,
    );
    for (const call of [
      api('POST', `/locations/${loc}/storage-places`, { name: 'X', kind: 'store' }),
      api('PATCH', `/storage-places/${kitchen}`, { name: 'X' }),
      api('PUT', `/locations/${loc}/station-places`, { stationId: grill, placeId: null }),
    ])
      await refused(call, 403, 'MISSING_PERMISSION');
    // looking and moving go by the other permissions
    await firstCount();
    await ok(move(main, kitchen, [[beef, 1]]));
    expect((await places()).places).toHaveLength(3);
  });
});

describe('the migration', () => {
  it('a movement written the old way, without a place, is of the place where deliveries arrive', async () => {
    await owned.db.execute(sql`
      insert into stock_movements (org_id, business_id, location_id, stock_item_id, kind, qty_milli, value_minor,
        occurred_at, source_type, source_id)
      values (${org}, ${biz}, ${loc}, ${beef}, 'receipt', 500, 0, now(), 'old', 'x')`);
    expect(await held(beef)).toEqual({});
    const { rows } = await owned.db.execute<{ place_id: string; qty_milli: string }>(
      sql`select place_id, qty_milli from stock_place_levels where stock_item_id = ${beef}`,
    );
    expect(rows).toEqual([{ place_id: main, qty_milli: '500' }]);
  });

  it('gives old movements Main store and changes nothing else', async () => {
    await firstCount();
    await sell([burger, 3], [beer, 2]);
    const all = () =>
      owned.db.execute(sql`
        select id, location_id, stock_item_id, kind, qty_milli, value_minor, occurred_at, recorded_at, source_type,
          source_id, note, by_name from stock_movements order by id`);
    const rows = (await all()).rows;
    const books = await written();
    const text = readFileSync(`${migrationsFolder('pg')}/0141_storage_places_rules.sql`, 'utf8');
    const block = text.slice(text.indexOf('DO $$'), text.indexOf('$$;', text.indexOf('DO $$')) + 3);
    const rolledBack = new Error('rolled back');
    await owned.db
      .transaction(async (tx) => {
        // as it was before places: nothing knows of them
        await tx.execute(
          sql`alter table stock_movements disable trigger stock_movements_immutable`,
        );
        await tx.execute(sql`alter table stock_movements alter column place_id drop not null`);
        await tx.execute(sql`update stock_movements set place_id = null`);
        await tx.execute(sql`alter table stock_movements enable trigger stock_movements_immutable`);
        for (const t of [
          'stock_place_levels',
          'station_places',
          'storage_place_changes',
          'storage_places',
        ])
          await tx.execute(sql.raw(`alter table ${t} disable trigger user`));
        await tx.execute(sql`delete from stock_place_levels`);
        await tx.execute(sql`delete from station_places`);
        await tx.execute(sql`delete from storage_place_changes`);
        await tx.execute(sql`delete from storage_places`);
        await tx.execute(sql.raw(block));
        const { rows: after } = await tx.execute(sql`
          select id, location_id, stock_item_id, kind, qty_milli, value_minor, occurred_at, recorded_at, source_type,
            source_id, note, by_name from stock_movements order by id`);
        expect(after).toEqual(rows);
        const { rows: where } = await tx.execute<{ name: string; n: string }>(sql`
          select p.name, count(*) as n from stock_movements m join storage_places p on p.id = m.place_id
            and p.location_id = m.location_id group by 1`);
        expect(where).toEqual([{ name: 'Main store', n: String(rows.length) }]);
        // the movements are insert-only again
        await expect(
          tx.transaction((sp) => sp.execute(sql`update stock_movements set note = 'x'`)),
        ).rejects.toThrow();
        // a level that does not match its movements stops it
        await tx.transaction(async (sp) => {
          await sp.execute(sql`delete from stock_place_levels`);
          await sp.execute(sql`update stock_levels set qty_milli = qty_milli + 1`);
          await expect(
            sp.transaction((inner) => inner.execute(sql.raw(block))),
          ).rejects.toMatchObject({ cause: { message: expect.stringContaining('do not add up') } });
        });
        throw rolledBack;
      })
      .catch((e) => {
        if (e !== rolledBack) throw e;
      });
    expect(await written()).toBe(books);
  });
});
