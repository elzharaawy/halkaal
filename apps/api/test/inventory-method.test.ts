import {
  addDays,
  newId,
  tradingDay,
  type Closings,
  type InventoryMethod,
  type InventoryMethodPage,
  type StoragePlaces,
} from '@tably/domain';
import { eq, sql } from 'drizzle-orm';
import { schema } from '@tably/db/pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, withTenant } from '../src/db';
import { deductForSale } from '../src/stock/deduct';
import { reconcileStock } from '../src/stock/levels';
import { applyDueMethodChanges } from '../src/stock/method-change';
import { bearer, createTestApp, loginAs, ORG_A, ORG_B, resetDatabase, STAFF_PIN } from './helpers';

// Recipe, Simple and Audit (docs/phase-8-plan.md §9): one week in all three with the cost worked out by hand, and changing
// from one to another without counting a cost twice.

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

/** Opening stock: 10 kg beef for $100.00, 5 kg hops for $33.10. */
async function firstCount(at = loc) {
  const count = await post(`/locations/${at}/stock-counts`, { kind: 'first' });
  await ok(
    api('PUT', `/stock-counts/${count.id}/lines`, {
      lines: [
        { stockItemId: beef, countedMilli: 10_000_000, valueMinor: 10_000 },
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
const reconcile = () => withTenant(owned.db, org, (tx) => reconcileStock(tx, biz));
async function everythingAgrees(step: string) {
  expect(await reconcile(), step).toEqual([]);
  const p = await places();
  expect(
    p.places.reduce((s, x) => s + x.valueMinor, 0),
    step,
  ).toBe(p.stockValueMinor);
}

const closings = (day?: string, at = loc): Promise<Closings> =>
  ok(api('GET', `/locations/${at}/closings${day ? `?day=${day}` : ''}`));
const start = (placeId: string, day: string, token = owner) =>
  api('POST', `/locations/${loc}/closings`, { placeId, day }, token);
const count = (id: string, lines: [string, number][]) =>
  ok(
    api('PUT', `/stock-counts/${id}/lines`, {
      lines: lines.map(([stockItemId, countedMilli]) => ({ stockItemId, countedMilli })),
    }),
  );
const submit = (id: string) => post(`/stock-counts/${id}/submit`, { blankAsZero: true });
const finish = (id: string, body: unknown = {}) => api('POST', `/stock-counts/${id}/post`, body);

/** Everything about stock so far happened `days` days earlier: the same as waiting, without waiting. */
async function daysPass(days: number) {
  await owned.db.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    await tx.execute(
      sql`update stock_movements set occurred_at = occurred_at - make_interval(days => ${days})`,
    );
    await tx.execute(sql`update stock_counts set
      started_at = started_at - make_interval(days => ${days}), submitted_at = submitted_at - make_interval(days => ${days}),
      posted_at = posted_at - make_interval(days => ${days}), entry_date = entry_date - ${days}::int,
      closing_day = closing_day - ${days}::int`);
    await tx.execute(sql`update journal_entries set entry_date = entry_date - ${days}::int`);
  });
}
/** The method, as if it had always been this one. */
const use = (method: InventoryMethod) =>
  owned.db.execute(sql`update businesses set inventory_method = ${method} where id = ${biz}`);
/** What reached the books: cost of sales, given free, waste; and the stock's value. In cents, between two days. */
async function costs(from = '2000-01-01', to = '2100-01-01') {
  const { rows } = await owned.db.execute<{ code: string; v: string }>(sql`
    select a.code, sum(l.debit_minor - l.credit_minor) as v
    from journal_entries e join journal_lines l on l.entry_id = e.id join accounts a on a.id = l.account_id
    where e.business_id = ${biz} and e.entry_date between ${from} and ${to} group by 1`);
  const of = (...codes: string[]) =>
    rows.filter((r) => codes.includes(r.code)).reduce((s, r) => s + Number(r.v), 0);
  return { food: of('5000'), free: of('5110'), waste: of('5100') };
}
const stockValue = async () => (await places()).stockValueMinor;
const waste = (placeId: string, qtyMilli: number) =>
  post(`/locations/${loc}/stock-waste`, {
    stockItemId: beef,
    qtyMilli,
    reason: 'spoiled',
    placeId,
  });
/** Close every place of a day with what is there, or with what is given. */
async function closeDay(day: string, counted: Record<string, number> = {}, only?: string[]) {
  for (const placeId of only ?? [kitchen, main, bar]) {
    const { id } = await ok(start(placeId, day));
    const there = await held(beef);
    await count(id, [
      [beef, counted[placeId] ?? there[placeId] ?? 0],
      ...((await held(hops))[placeId] !== undefined
        ? [[hops, (await held(hops))[placeId]!] as [string, number]]
        : []),
    ]);
    await submit(id);
    await ok(finish(id));
  }
}
const today = async () => (await closings()).today;

/** One week: 10 kg at $10.00 a kg to start with, 6 kg delivered, 12 kg left in the closing count. */
async function week() {
  await firstCount();
  await everythingAgrees('opening');
  await deliver(5, 1_000);
  await everythingAgrees('delivery into the store');
  await ok(move(main, kitchen, [[beef, 6_000_000]]));
  await everythingAgrees('to the kitchen');
  await deliver(1, 1_000, kitchen);
  await everythingAgrees('delivery into the kitchen');
  await sell([burger, 20]);
  await sell([bread, 50], [bread, 50]);
  await everythingAgrees('sales');
  // one burger given free
  let gift = await post('/orders', { locationId: loc, type: 'takeaway', covers: 1 }, staff);
  gift = await post(
    `/orders/${gift.id}/lines`,
    { menuItemId: burger, quantity: 1, course: 1 },
    staff,
  );
  gift = (await post(`/orders/${gift.id}/send`, {}, staff)).order;
  await post(`/orders/${gift.id}/comps`, { reason: 'Birthday', version: gift.version });
  await everythingAgrees('given free');
  await waste(kitchen, 500_000);
  await waste(main, 300_000);
  await everythingAgrees('waste');
  await ok(move(kitchen, main, [[beef, 1_000_000]]));
  await everythingAgrees('back to the store');
  const refunded = await sell([burger, 1]);
  await post(`/orders/${refunded.id}/refunds`, { method: 'card', reason: 'Cold' });
  await post(`/orders/${refunded.id}/stock-returns`, { stockItemId: beef, qtyMilli: 100_000 });
  await everythingAgrees('returned');
  expect(await held(beef)).toEqual({ [main]: 9_000_000, [kitchen]: 3_400_000 });
}
/** 200 g are missing in the kitchen and 200 g in the store. */
const weekEnd = () => ({ [kitchen]: 3_200_000, [main]: 8_800_000 });

const WEEK: Record<InventoryMethod, { food: number; free: number; waste: number }> = {
  // sold 2.0 + 0.7 kg; one burger free; waste 0.8 kg and 0.4 kg missing
  recipe: { food: 2_700, free: 100, waste: 1_200 },
  // moved 6 kg, delivered 1 kg into the kitchen, 1 kg back, 0.5 kg of it waste; 0.7 kg sold from the store.
  // Waste 0.8 kg, 0.2 kg missing in the store.
  simple: { food: 6_000 + 1_000 - 1_000 - 500 + 700, free: 0, waste: 1_000 },
  // 10 opening + 6 received - 0.8 waste - 12.0 counted = 3.2 kg
  audit: { food: 3_200, free: 0, waste: 800 },
};
const VALUE = { recipe: 12_000, simple: 8_800, audit: 12_000 };
const HOPS = 3_310;

describe('one week', () => {
  for (const method of ['recipe', 'simple', 'audit'] as const)
    it(`books the right food cost with ${method}`, async () => {
      await use(method);
      await week();
      await closeDay(await today(), weekEnd());
      await everythingAgrees('counted');
      const there = await held(beef);
      expect([there[main], there[kitchen], there[bar] ?? 0]).toEqual([8_800_000, 3_200_000, 0]);
      expect(await costs()).toEqual(WEEK[method]);
      expect(await stockValue()).toBe(VALUE[method] + HOPS);
      // nothing is lost or made: opening + received = cost + stock
      const c = WEEK[method];
      expect(c.food + c.free + c.waste + VALUE[method]).toBe(16_000);
    });

  it('Audit books nothing for sales until everything is counted', async () => {
    await use('audit');
    await week();
    expect(await costs()).toEqual({ food: 0, free: 0, waste: 800 });
    const day = await today();
    await closeDay(day, weekEnd(), [kitchen, main]);
    expect(await costs()).toEqual({ food: 0, free: 0, waste: 800 });
    await everythingAgrees('two of three');
    // sold and delivered between the counts and the last closing: not part of what was used by then
    await sell([burger, 5]);
    await deliver(1, 1_000);
    await closeDay(day, {}, [bar]);
    expect(await costs()).toEqual(WEEK.audit);
    await everythingAgrees('all three');
    // the profit and loss says when food cost was last booked
    const pnl = (to: string) =>
      ok(api('GET', `/businesses/${biz}/profit-loss?from=${addDays(to, -5)}&to=${to}`));
    expect((await pnl(day)).fullCounts.map((v: { day: string }) => v.day)).toEqual([day]);
    expect((await pnl(addDays(day, -1))).fullCounts[0].day).toBeNull();
    await use('recipe');
    expect((await pnl(day)).fullCounts).toBeNull();
  });

  it('Audit gives back what an earlier count missed', async () => {
    await use('audit');
    await firstCount();
    await ok(move(main, kitchen, [[beef, 2_000_000]]));
    await closeDay(await today(), { [kitchen]: 1_000_000 });
    expect((await costs()).food).toBe(1_000);
    await daysPass(1);
    await closeDay(await today(), { [kitchen]: 1_500_000 });
    // half a kilo was there after all
    expect((await costs()).food).toBe(500);
    await everythingAgrees('found again');
  });
});

describe('Simple', () => {
  beforeEach(() => use('simple'));

  it('a store sold below zero takes its cost when stock arrives, once', async () => {
    await firstCount();
    await ok(move(main, kitchen, [[beef, 10_000_000]]));
    expect(await costs()).toEqual({ food: 10_000, free: 0, waste: 0 });
    // 700 g sold from an empty store
    await sell([bread, 50], [bread, 50]);
    expect((await costs()).food).toBe(10_000);
    await deliver(1, 1_000);
    expect((await costs()).food).toBe(10_700);
    await everythingAgrees('covered');
    expect(await stockValue()).toBe(300 + HOPS);
  });

  it('transfers between venues carry the cost with them', async () => {
    await firstCount();
    const other = (await post('/locations', { businessId: biz, name: 'Second', timezone: 'UTC' }))
      .id;
    await firstCount(other);
    const otherMain = (await places(other)).places[0]!.id;
    const otherKitchen = await addPlace('Kitchen', 'kitchen', other);
    await ok(move(main, kitchen, [[beef, 4_000_000]]));
    const send = (fromPlaceId: string, toPlaceId: string) =>
      post(`/locations/${loc}/stock-transfers`, {
        toLocationId: other,
        stockItemId: beef,
        qtyMilli: 1_000_000,
        fromPlaceId,
        toPlaceId,
      });
    const at = async () => {
      const { rows } = await owned.db.execute<{ l: string; v: string }>(sql`
        select e.location_id as l, sum(l.debit_minor - l.credit_minor) as v
        from journal_entries e join journal_lines l on l.entry_id = e.id join accounts a on a.id = l.account_id
        where a.code = '5000' group by 1`);
      return [loc, other].map((id) => Number(rows.find((r) => r.l === id)?.v ?? 0));
    };
    expect(await at()).toEqual([4_000, 0]);
    await send(main, otherMain);
    expect(await at()).toEqual([4_000, 0]);
    await send(main, otherKitchen);
    expect(await at()).toEqual([4_000, 1_000]);
    await send(kitchen, otherMain);
    expect(await at()).toEqual([3_000, 1_000]);
    await send(kitchen, otherKitchen);
    expect(await at()).toEqual([2_000, 2_000]);
    expect(await reconcile()).toEqual([]);
  });

  it('goods sent back to the supplier from a kitchen lower its cost', async () => {
    await firstCount();
    const { receipt } = await deliver(2, 1_000, kitchen);
    expect((await costs()).food).toBe(2_000);
    const credit = (body: object) =>
      post(`/supplier-bills/${receipt.billId}/credits`, {
        reason: 'Bad',
        stockItemId: beef,
        ...body,
      });
    await credit({ amountMinor: 1_000, qtyMilli: 1_000_000, placeId: kitchen });
    expect((await costs()).food).toBe(1_000);
    expect(await stockValue()).toBe(10_000 + HOPS);
    await everythingAgrees('credit note');
  });

  it('a kitchen that is counted moves quantities only; opening stock may be in a kitchen', async () => {
    await firstCount();
    await ok(move(main, kitchen, [[beef, 2_000_000]]));
    await closeDay(await today(), { [kitchen]: 1_000_000 }, [kitchen]);
    expect(await costs()).toEqual({ food: 2_000, free: 0, waste: 0 });
    await everythingAgrees('kitchen counted');
  });

  it('a place that holds stock keeps its kind', async () => {
    await firstCount();
    await ok(move(main, kitchen, [[beef, 2_000_000]]));
    await refused(
      api('PATCH', `/storage-places/${kitchen}`, { kind: 'store' }),
      409,
      'PLACE_HAS_STOCK',
    );
    await ok(api('PATCH', `/storage-places/${bar}`, { kind: 'store' }));
    await use('recipe');
    await ok(api('PATCH', `/storage-places/${kitchen}`, { kind: 'store' }));
  });
});

describe('whatever happens, stock and books agree', () => {
  for (const method of ['recipe', 'simple', 'audit'] as const)
    it(`with ${method}, in any order`, async () => {
      await use(method);
      await firstCount();
      let seed = 11;
      const pick = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
      const spots = [main, kitchen, bar];
      const sold: { id: string; n: number }[] = [];
      for (let i = 0; i < 36; i++) {
        const at = spots[pick(3)]!;
        const to = spots.filter((p) => p !== at)[pick(2)]!;
        const there = Math.max(0, (await held(beef))[at] ?? 0);
        const what = pick(6);
        if (what === 0) await deliver(1 + pick(3), 700 + pick(900), at);
        else if (what === 1 && there > 0) await ok(move(at, to, [[beef, 1 + pick(there)]]));
        else if (what === 2)
          sold.push({ ...(await sell([burger, 1 + pick(9)], [bread, 1 + pick(50)])), n: i });
        else if (what === 3 && there > 0) await waste(at, 1 + pick(there));
        else if (what === 4 && sold.length) {
          const o = sold.pop()!;
          await post(`/orders/${o.id}/refunds`, { method: 'card', reason: 'Cold' });
          await post(`/orders/${o.id}/stock-returns`, {
            stockItemId: beef,
            qtyMilli: 1 + pick(100_000),
          });
        } else if (what === 5) {
          const c = await post(`/locations/${loc}/stock-counts`, { kind: 'regular', placeId: at });
          await count(c.id, [[beef, pick(4_000_000)]]);
          await submit(c.id);
          await ok(finish(c.id));
        }
        await everythingAgrees(`${method} step ${i} (${what})`);
      }
    });
});

// ─── changing ────────────────────────────────────────────────────────────────

const page = (token = owner): Promise<InventoryMethodPage> =>
  ok(api('GET', `/businesses/${biz}/inventory-method`, undefined, token));
const change = (method: InventoryMethod, firstDay: string, token = owner) =>
  api('POST', `/businesses/${biz}/inventory-method/changes`, { method, firstDay }, token);
const run = () => applyDueMethodChanges(ctx.services.db, ctx.services.ledger);
const setUpForSimple = async () => {
  await ok(api('PATCH', `/storage-places/${kitchen}`, { isSalesDefault: true }));
};
/** The change is due: its first day is today. */
const due = (day: string) =>
  owned.db.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    await tx.execute(
      sql`update inventory_method_changes set first_day = ${day} where status = 'scheduled'`,
    );
  });
const nextMonth = async () => (await page()).firstDays[0]!;

describe('changing the method', () => {
  const ALL: InventoryMethod[] = ['recipe', 'simple', 'audit'];
  for (const from of ALL)
    for (const to of ALL.filter((m) => m !== from))
      it(`${from} to ${to}: nothing is counted twice or lost`, async () => {
        await use(from);
        await week();
        await setUpForSimple();
        await ok(change(to, await nextMonth()));
        const last = await today();
        await closeDay(last, weekEnd(), [kitchen, main]);
        await daysPass(1);
        const first = await today();
        const lastDay = addDays(first, -1);
        await due(first);
        // the new month has begun: two burgers, and a kilo to the kitchen, before the bar is closed
        await sell([burger, 2]);
        await ok(move(main, kitchen, [[beef, 1_000_000]]));
        expect((await page()).method).toBe(from);
        const waiting = (await page()).change!.venues.find((v) => v.locationId === loc)!;
        expect([waiting.posted, waiting.of, waiting.missing]).toEqual([2, 3, ['Bar']]);
        await closeDay(lastDay, {}, [bar]);
        const now = await page();
        expect([now.method, now.since, now.change]).toEqual([to, first, null]);
        expect(now.history[0]).toMatchObject({ from, to, status: 'applied', firstDay: first });
        await everythingAgrees('changed');
        const total = (c: { food: number; free: number; waste: number }) =>
          c.food + c.free + c.waste;
        // the old month: what it used, 4.0 kg, whichever way it was booked
        expect(total(await costs(undefined, lastDay))).toBe(4_000);
        // the new one: Simple has 3.2 kg in the kitchen and 1 kg moved there; the others 0.2 kg sold
        expect(total(await costs(first))).toBe(to === 'simple' ? 4_200 : 200);
        expect(await stockValue()).toBe((to === 'simple' ? 7_800 : 11_800) + HOPS);
        // once, whoever asks again
        await Promise.all([run(), run()]);
        await sell([burger, 3]);
        await daysPass(0);
        await closeDay(first);
        await everythingAgrees('the next closing');
        expect(total(await costs(first))).toBe(to === 'simple' ? 4_200 : 500);
      });

  it('waits for the counts, the Relay and the open month; HQ says what is missing', async () => {
    await use('simple');
    await setUpForSimple();
    await firstCount();
    await ok(move(main, kitchen, [[beef, 2_000_000]]));
    await ok(change('recipe', await nextMonth()));
    await daysPass(1);
    const first = await today();
    await due(first);
    // a Relay that has been away for an hour
    const [relay] = await owned.db
      .insert(schema.devices)
      .values({
        orgId: org,
        businessId: biz,
        locationId: loc,
        name: 'Relay',
        kind: 'relay',
        tokenHash: 'x'.repeat(64),
        publicKey: 'k',
        lastSeenAt: new Date(Date.now() - 3_600_000),
      } as typeof schema.devices.$inferInsert)
      .returning();
    for (const placeId of [kitchen, main, bar]) {
      const { id } = await ok(start(placeId, addDays(first, -1)));
      await count(id, [[beef, (await held(beef))[placeId] ?? 0]]);
      if (placeId === main) await count(id, [[hops, 5_000_000]]);
      await submit(id);
      await ok(finish(id, { salesMayBeMissing: true }));
    }
    await run();
    let p = await page();
    expect([p.method, p.change!.venues[0]]).toMatchObject([
      'simple',
      { posted: 3, of: 3, relayBehind: true },
    ]);
    await owned.db
      .update(schema.devices)
      .set({ lastSeenAt: new Date() })
      .where(eq(schema.devices.id, relay!.id));
    // the old month is locked: its stock cannot be put back into it
    const month = addDays(first, -1).slice(0, 7);
    await owned.db
      .execute(sql`insert into accounting_periods (org_id, business_id, month, locked_by_name)
      values (${org}, ${biz}, ${month}, 'Olive')`);
    await run();
    p = await page();
    expect([p.method, p.change!.locked]).toEqual(['simple', true]);
    await owned.db.execute(
      sql`update accounting_periods set unlocked_at = now(), unlocked_by_name = 'Olive', unlock_reason = 'x'`,
    );
    await run();
    expect((await page()).method).toBe('recipe');
    expect(await reconcile()).toEqual([]);
  });

  it('is given up after a week without the counts', async () => {
    await firstCount();
    await ok(change('audit', await nextMonth()));
    await daysPass(9);
    const now = await today();
    await due(addDays(now, -7));
    await run();
    expect((await page()).change).not.toBeNull();
    await due(addDays(now, -8));
    await run();
    const p = await page();
    expect([p.method, p.change, p.history[0]!.status]).toEqual(['recipe', null, 'missed']);
    await ok(change('audit', await nextMonth()));
  });

  it('is only for owners, from a coming month, one at a time, and can be called off', async () => {
    await firstCount();
    const next = await nextMonth();
    expect(next).toMatch(/-01$/);
    expect(next > (await today())).toBe(true);
    await refused(change('audit', (await today()).slice(0, 7) + '-01'), 400, 'BAD_DATE');
    await refused(change('audit', addDays(next, 1)), 400, 'BAD_DATE');
    await refused(change('recipe', next), 409, 'SAME_METHOD');
    // sales without a station take from Main store, which is a store
    await refused(change('simple', next), 409, 'PLACES_NOT_READY');
    expect((await page()).notReadyForSimple).toHaveLength(1);
    await setUpForSimple();
    expect((await page()).notReadyForSimple).toEqual([]);
    await owned.db
      .execute(sql`update memberships set role_id = (select id from roles where org_id = ${org} and key = 'manager')
      where id = ${ORG_A.ids.staffMembership}`);
    const manager = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/pin-login',
        headers: { 'x-device-token': ORG_A.deviceToken },
        payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
      })
    ).json().accessToken;
    expect((await change('simple', next, manager)).statusCode).toBe(403);
    expect(
      (await api('GET', `/businesses/${biz}/inventory-method`, undefined, manager)).statusCode,
    ).toBe(403);
    const stranger = await loginAs(ctx.app, ORG_B.ownerEmail);
    expect((await change('simple', next, stranger)).statusCode).toBeGreaterThanOrEqual(403);

    const both = await Promise.all([change('simple', next), change('audit', next)]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    const { id } = (await page()).change!;
    expect(
      (await api('POST', `/inventory-method-changes/${id}/cancel`, {}, manager)).statusCode,
    ).toBe(403);
    await post(`/inventory-method-changes/${id}/cancel`, {});
    const p = await page();
    expect([p.method, p.change, p.history[0]]).toMatchObject([
      'recipe',
      null,
      { status: 'cancelled', byName: 'Alice Alpha', endedByName: 'Alice Alpha' },
    ]);
    await refused(api('POST', `/inventory-method-changes/${id}/cancel`, {}), 409, 'ALREADY_DONE');
  });

  it('a sale of the old month that arrives later takes no stock: the count has it', async () => {
    // sold before there was stock, so nothing was taken for it
    const old = await sell([burger, 4]);
    await firstCount();
    await ok(change('audit', await nextMonth()));
    await closeDay(await today());
    await daysPass(1);
    const first = await today();
    await due(first);
    await run();
    expect((await page()).method).toBe('audit');
    const before = [await held(beef), await costs()];
    const late = async (day: string) =>
      withTenant(owned.db, org, async (tx) => {
        const [row] = await tx.select().from(schema.orders).where(eq(schema.orders.id, old.id));
        await deductForSale(
          tx,
          ctx.services.ledger,
          row!,
          old,
          new Date(Date.now() - 86_400_000),
          day,
        );
      });
    await late(addDays(first, -1));
    await late(addDays(first, -1));
    expect([await held(beef), await costs()]).toEqual(before);
    const issues = await owned.db.select().from(schema.stockDeductionIssues);
    expect(issues.map((i) => i.kind)).toEqual(['counted_already']);
    await refused(
      api('POST', `/locations/${loc}/deduction-runs`, { from: addDays(first, -1), to: first }),
      409,
      'BEFORE_METHOD_CHANGE',
    );
    await ok(api('POST', `/locations/${loc}/deduction-runs`, { from: first, to: first }));
    expect(tradingDay(new Date(), 'UTC', 0) >= first).toBe(true);
  });
});
