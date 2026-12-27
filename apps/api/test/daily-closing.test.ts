import { addDays, newId, type Closings, type StoragePlaces } from '@tably/domain';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, withTenant } from '../src/db';
import { reconcileStock } from '../src/stock/levels';
import { bearer, createTestApp, loginAs, ORG_A, ORG_B, resetDatabase, STAFF_PIN } from './helpers';

// Daily closing (docs/phase-8-plan.md §8): one count per place and trading day, posted once, dated its day, and the same
// shortage never booked twice.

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
  });
}
/** The latest movement of an item, as if it had happened at another time (a sale a Relay sends late). */
const happenedAt = (stockItemId: string, at: Date) =>
  owned.db.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    await tx.execute(sql`update stock_movements set occurred_at = ${at.toISOString()}
      where id = (select id from stock_movements where stock_item_id = ${stockItemId} order by id desc limit 1)`);
  });
/** What counts booked: entries by day, and the total on 5100. */
async function booked() {
  const { rows } = await owned.db.execute<{ day: string; waste: string }>(sql`
    select e.entry_date::text as day, sum(l.debit_minor - l.credit_minor) as waste
    from journal_entries e join journal_lines l on l.entry_id = e.id join accounts a on a.id = l.account_id
    where e.source_type = 'stock_count' and a.code = '5100' group by e.id, e.entry_date order by 1`);
  return rows.map((r) => [r.day, Number(r.waste)]);
}
/** A venue with 2 kg of beef in the kitchen and 1 kg of hops in the bar. */
async function open() {
  await firstCount();
  await ok(move(main, kitchen, [[beef, 2_000_000]]));
  await ok(move(main, bar, [[hops, 1_000_000]]));
  return (await closings()).today;
}

describe('a closing', () => {
  it('is counted blind, reviewed, posted once on its day, for its own place', async () => {
    const today = await open();
    const before = await closings();
    expect(before.places.map((p) => [p.name, p.everyDay, p.stations, p.closing])).toEqual([
      ['Bar', true, ['Taps'], null],
      ['Kitchen', true, ['Grill 2'], null],
      // sales without a station take from Main store
      ['Main store', true, [], null],
    ]);
    const { id } = await ok(start(kitchen, today));
    await sell([burger, 2]);
    const sheet = await count(id, [[beef, 1_700_000]]);
    expect(sheet).toMatchObject({ closingDay: today, placeName: 'Kitchen', review: null });
    expect(sheet.itemIds).toEqual([beef]);
    expect(sheet.lines[0].expectedMilli).toBeNull();
    const review = await submit(id);
    // 2 kg less two burgers of 100 g: 1.8 kg; 100 g short at $10.003 a kg
    expect(review.lines[0]).toMatchObject({ expectedMilli: 1_800_000, differenceMilli: -100_000 });
    expect(review.salesMissing).toBeNull();
    const done = await ok(finish(id));
    expect(done).toMatchObject({ status: 'posted', entryDate: today, totalValueMinor: -100 });
    await refused(finish(id), 409, 'COUNT_POSTED');
    expect(await booked()).toEqual([[today, 100]]);
    expect(await held(beef)).toEqual({ [main]: 8_000_000, [kitchen]: 1_700_000 });
    // asked for again, it is the one there is
    const again = await start(kitchen, today);
    expect([again.statusCode, again.json()]).toEqual([200, { id, status: 'posted' }]);
    const after = await closings();
    expect(after.places.find((p) => p.name === 'Kitchen')!.closing).toMatchObject({
      status: 'posted',
      differenceMinor: -100,
      postedByName: 'Alice Alpha',
      countedBy: ['Alice Alpha'],
    });
    expect(after.recent[0]).toEqual({ day: today, posted: 1, of: 3, differenceMinor: -100 });
    await everythingAgrees('posted');
  });

  it('started or posted twice at the same moment, there is one', async () => {
    const today = await open();
    const started = await Promise.all([1, 2, 3].map(() => start(kitchen, today)));
    expect(new Set(started.map((r) => r.json().id)).size).toBe(1);
    expect(started.map((r) => r.statusCode).sort()).toEqual([200, 200, 201]);
    const { id } = started[0]!.json();
    await count(id, [[beef, 1_500_000]]);
    await submit(id);
    const posted = await Promise.all([finish(id), finish(id)]);
    expect(posted.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(await booked()).toEqual([[today, 500]]);
    await everythingAgrees('twice');
  });

  it('places are closed apart, also at once', async () => {
    const today = await open();
    const k = await ok(start(kitchen, today));
    const b = await ok(start(bar, today));
    await count(k.id, [[beef, 1_900_000]]);
    await count(b.id, [[hops, 900_000]]);
    await submit(k.id);
    await submit(b.id);
    await Promise.all([ok(finish(k.id)), ok(finish(b.id))]);
    expect(await held(beef)).toEqual({ [main]: 8_000_000, [kitchen]: 1_900_000 });
    expect(await held(hops)).toEqual({ [main]: 4_000_000, [bar]: 900_000 });
    expect((await closings()).recent[0]).toMatchObject({ posted: 2, of: 3, differenceMinor: -166 });
    await everythingAgrees('both');
  });
});

describe('a late day', () => {
  it('is compared with the end of that day, and dated then', async () => {
    const today = await open();
    await daysPass(1);
    const yesterday = addDays(today, -1);
    // today's burgers and a delivery are not yesterday's difference
    await sell([burger, 3]);
    await deliver(1, 1_200, kitchen);
    const { id } = await ok(start(kitchen, yesterday));
    await count(id, [[beef, 1_950_000]]);
    const review = await submit(id);
    expect(review.lines[0]).toMatchObject({ expectedMilli: 2_000_000, differenceMilli: -50_000 });
    const done = await ok(finish(id));
    expect(done.entryDate).toBe(yesterday);
    expect((await booked()).map(([day]) => day)).toEqual([yesterday]);
    expect((await held(beef))[kitchen]).toBe(1_950_000 - 300_000 + 1_000_000);
    const { rows } = await owned.db.execute<{ late: boolean }>(
      sql`select occurred_at < now() - interval '1 minute' as late from stock_movements where kind = 'count_loss'`,
    );
    expect(rows).toEqual([{ late: true }]);
    await everythingAgrees('late');
    // today is closed after it: only what went missing today is new
    const t = await ok(start(kitchen, today));
    await count(t.id, [[beef, 2_650_000]]);
    expect((await submit(t.id)).lines[0].differenceMilli).toBe(0);
    await ok(finish(t.id));
    await everythingAgrees('today');
  });

  it('is refused once a later count booked its difference, and before there was stock', async () => {
    const today = await open();
    await refused(start(kitchen, addDays(today, -1)), 409, 'BEFORE_OPENING');
    await refused(start(kitchen, addDays(today, 1)), 400, 'BAD_DATE');
    await refused(start(kitchen, addDays(today, -40)), 400, 'BAD_DATE');
    await daysPass(3);
    const t = await ok(start(kitchen, addDays(today, -1)));
    await submit(t.id);
    await refused(start(kitchen, addDays(today, -2)), 409, 'COUNT_OPEN');
    await ok(finish(t.id));
    await refused(start(kitchen, addDays(today, -2)), 409, 'COUNTED_SINCE');
    // another place, and the day after, are still free
    const b = await ok(start(bar, addDays(today, -2)));
    await ok(api('POST', `/stock-counts/${b.id}/cancel`));
    // an ordinary count today books what was missing until now
    const c = await post(`/locations/${loc}/stock-counts`, { kind: 'regular', placeId: bar });
    await submit(c.id);
    await ok(finish(c.id));
    await refused(start(bar, addDays(today, -1)), 409, 'COUNTED_SINCE');
    const page = await closings(addDays(today, -1));
    expect(page.places.find((p) => p.name === 'Bar')!.refusal?.code).toBe('COUNTED_SINCE');
    await ok(start(bar, today));
    await everythingAgrees('refused');
  });

  it('is refused in a locked month, at the start and when posting, also without a value', async () => {
    const today = await open();
    await daysPass(31);
    const day = addDays(today, -31);
    const { id } = await ok(start(kitchen, day));
    await submit(id);
    await owned.db
      .execute(sql`insert into accounting_periods (org_id, business_id, month, locked_at, locked_by_name)
      values (${org}, ${biz}, ${day.slice(0, 7)}, now(), 'Alice Alpha')`);
    await refused(finish(id), 409, 'PERIOD_LOCKED');
    await refused(start(bar, day), 409, 'PERIOD_LOCKED');
    expect(await booked()).toEqual([]);
  });
});

describe('sales that arrive late', () => {
  it('between counting and posting are not a loss', async () => {
    const today = await open();
    const { id } = await ok(start(kitchen, today));
    await count(id, [[beef, 1_800_000]]);
    expect((await submit(id)).lines[0].differenceMilli).toBe(-200_000);
    // the Relay sends two burgers sold before the count
    await sell([burger, 2]);
    await happenedAt(beef, new Date(Date.now() - 600_000));
    const shown = await ok(api('GET', `/stock-counts/${id}`));
    expect(shown.lines[0]).toMatchObject({ expectedMilli: 1_800_000, differenceMilli: 0 });
    // and one after it: that is not in the count
    await sell([burger, 1]);
    const done = await ok(finish(id));
    expect(done.lines[0]).toMatchObject({ expectedMilli: 1_800_000, differenceMilli: 0 });
    expect(await booked()).toEqual([]);
    expect((await held(beef))[kitchen]).toBe(1_700_000);
    await everythingAgrees('arrived');
  });

  it('a Relay that is away is a warning, and a second yes', async () => {
    const today = await open();
    const { id } = await ok(start(kitchen, today));
    await count(id, [[beef, 1_800_000]]);
    await owned.db
      .execute(sql`insert into devices (org_id, business_id, location_id, name, kind, token_hash, public_key, last_seen_at)
      values (${org}, ${biz}, ${loc}, 'Relay', 'relay', 'x', 'y', now() - interval '1 hour')`);
    const review = await submit(id);
    expect(review.salesMissing).toMatchObject({ queue: 0, held: 0 });
    expect((await closings()).salesMissing).not.toBeNull();
    await refused(finish(id), 409, 'SALES_MISSING');
    expect(await booked()).toEqual([]);
    const done = await ok(finish(id, { salesMayBeMissing: true }));
    expect(done).toMatchObject({ status: 'posted', salesMayBeMissing: true });
    await everythingAgrees('anyway');
  });
});

describe('cancelling a count', () => {
  it('leaves nothing behind but the record, and frees the place', async () => {
    const today = await open();
    const { id } = await ok(start(kitchen, today));
    await count(id, [[beef, 1]]);
    const before = await written();
    const gone = await ok(api('POST', `/stock-counts/${id}/cancel`));
    expect(gone).toMatchObject({
      status: 'cancelled',
      cancelledByName: 'Alice Alpha',
      review: null,
    });
    await ok(api('POST', `/stock-counts/${id}/cancel`));
    for (const [method, what, body] of [
      ['POST', 'submit', { blankAsZero: true }],
      ['POST', 'post', {}],
      ['PUT', 'lines', { lines: [{ stockItemId: beef, countedMilli: 5 }] }],
    ] as const)
      await refused(api(method, `/stock-counts/${id}/${what}`, body), 409, 'COUNT_CANCELLED');
    expect(await written()).toBe(before);
    const next = await start(kitchen, today);
    expect(next.statusCode).toBe(201);
    expect(next.json().id).not.toBe(id);
    await submit(next.json().id);
    await ok(finish(next.json().id));
    await refused(api('POST', `/stock-counts/${next.json().id}/cancel`), 409, 'COUNT_POSTED');
    await expect(
      owned.db.execute(sql`update stock_counts set status = 'open' where id = ${id}`),
    ).rejects.toThrow();
    // a place whose only count was cancelled can be archived
    const spare = await addPlace('Spare');
    const s = await ok(start(spare, today));
    await refused(
      api('PATCH', `/storage-places/${spare}`, { isActive: false }),
      409,
      'PLACE_IN_USE',
    );
    await ok(api('POST', `/stock-counts/${s.id}/cancel`));
    await ok(api('PATCH', `/storage-places/${spare}`, { isActive: false }));
  });

  it('needs a manager once what is expected has been seen; opening stock is not cancelled', async () => {
    const f = await post(`/locations/${loc}/stock-counts`, { kind: 'first' });
    await refused(api('POST', `/stock-counts/${f.id}/cancel`), 409, 'NOT_A_REGULAR_COUNT');
    const today = await open();
    const { id } = await ok(start(kitchen, today));
    await owned.db.execute(
      sql`update roles set permissions = array_remove(permissions, 'inventory:manage') where org_id = ${org}`,
    );
    await submit(id);
    await refused(api('POST', `/stock-counts/${id}/cancel`), 403, 'MISSING_PERMISSION');
  });
});

describe('who may', () => {
  it('needs its own permission, at the own venue, in the own organisation', async () => {
    const today = await open();
    const other = await loginAs(ctx.app, ORG_B.ownerEmail);
    await refused(api('GET', `/locations/${loc}/closings`, undefined, other), 404, 'NOT_FOUND');
    await refused(start(kitchen, today, other), 404, 'NOT_FOUND');
    await refused(start(kitchen, today, staff), 403, 'FORBIDDEN');
    await refused(start(newId(), today), 400, 'INVALID_REFERENCE');
    await owned.db.execute(
      sql`update roles set permissions = array_remove(permissions, 'inventory:closing') where org_id = ${org}`,
    );
    await refused(start(kitchen, today), 403, 'MISSING_PERMISSION');
    await refused(api('GET', `/locations/${loc}/closings`), 403, 'MISSING_PERMISSION');
  });
});
