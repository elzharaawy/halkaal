import { schema } from '@tably/db/pg';
import { type BusinessMenu, type LiveFloor, type Order } from '@tably/domain';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../src/db';
import { bearer, createTestApp, loginAs, ORG_A, ORG_B, resetDatabase, STAFF_PIN } from './helpers';

// HQ > Live floor (with "Bill requested" and moving a table) and HQ > Bulk edit, at a location without a Relay.

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
let staff: string;
const owners = createDb(process.env.DATABASE_OWNER_URL!);
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
  await owners.pool.end();
});

const { org, business: biz, location: loc } = ORG_A.ids;
const call = (method: string, url: string, token: string, payload?: unknown) =>
  ctx.app.inject({
    method: method as 'GET',
    url: `/api/v1${url}`,
    headers: bearer(token),
    payload: payload as never,
  });
async function ok<T = { id: string }>(res: ReturnType<typeof call>, status = 200): Promise<T> {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  return r.json() as T;
}
const refused = async (res: ReturnType<typeof call>) => {
  const r = await res;
  return { status: r.statusCode, code: r.json().error?.code as string };
};

let tax: string;
let noTax: string;
let grill: string;
let soup: string;
let steak: string;
beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const pin = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
  });
  staff = pin.json().accessToken;
  const make = async (path: string, body: object) =>
    (await ok(call('POST', `/businesses/${biz}/${path}`, owner, body), 201)).id;
  tax = await make('tax-categories', { name: 'Sales tax', ratePpm: 88_750 });
  noTax = await make('tax-categories', { name: 'No tax', ratePpm: 0 });
  grill = await make('stations', { name: 'Grill' });
  const categoryId = await make('menu-categories', { name: 'Food' });
  const item = { categoryId, taxCategoryId: tax };
  soup = await make('menu-items', { ...item, name: 'Soup', basePriceMinor: 800 });
  steak = await make('menu-items', { ...item, name: 'Steak', basePriceMinor: 2500 });
});

const table = async (name: string, area = 'Main') =>
  (await ok(call('POST', `/locations/${loc}/tables`, owner, { name, area }), 201)).id;
const seat = (tableId: string, covers = 2) =>
  ok<Order>(
    call('POST', '/orders', staff, { locationId: loc, type: 'dine_in', tableId, covers }),
    201,
  );
const add = (id: string, menuItemId: string, course = 1) =>
  ok<Order>(call('POST', `/orders/${id}/lines`, staff, { menuItemId, course }), 201);
const send = (id: string) => ok(call('POST', `/orders/${id}/send`, staff, {}));
const patch = (id: string, body: object) => ok<Order>(call('PATCH', `/orders/${id}`, staff, body));
const live = (token = owner) => ok<LiveFloor>(call('GET', `/locations/${loc}/live-floor`, token));

describe('the live floor', () => {
  it('shows who sits where, what the kitchen still has, and today’s average turn', async () => {
    const [one, two] = [await table('1'), await table('2', 'Patio')];
    const o = await seat(one, 3);
    await add(o.id, soup, 1);
    await send(o.id);
    await owners.db.update(schema.kitchenTickets).set({ status: 'done', doneAt: new Date() });
    await add(o.id, steak, 2);
    await send(o.id);
    await add(o.id, soup, 3);

    const floor = await live();
    expect(floor).toMatchObject({ link: 'cloud', averageTurnMinutes: null });
    expect(floor.tables.find((t) => t.id === two)?.order).toBeNull();
    const order = floor.tables.find((t) => t.id === one)!.order!;
    expect(order).toMatchObject({ covers: 3, allSent: false, fired: { course: 2 } });
    expect(order.lines.map((l) => [l.name, l.stage, l.since !== null])).toEqual([
      ['Soup', 'ready', true],
      ['Steak', 'cooking', true],
      ['Soup', 'held', false],
    ]);

    // 40 and 60 minutes at a table make 50; a takeaway does not count.
    const past = async (minutes: number, tableId: string | null) => {
      const id = randomUUID();
      const [row] = await owners.db.select().from(schema.orders).where(eq(schema.orders.id, o.id));
      await owners.db.insert(schema.orders).values({
        ...row!,
        id,
        orderNumber: minutes,
        type: tableId ? 'dine_in' : 'takeaway',
        tableId,
        status: 'paid',
        openedAt: new Date(Date.now() - minutes * 60_000),
        closedAt: new Date(),
      });
    };
    await past(40, two);
    await past(60, two);
    await past(500, null);
    expect((await live()).averageTurnMinutes).toBe(50);
  });

  it('marks a requested bill until something is added, on the tablets and in HQ', async () => {
    const one = await table('1');
    const o = await seat(one);
    await add(o.id, soup);
    await send(o.id);
    const first = await patch(o.id, { billRequested: true });
    expect(first.billRequestedAt).toEqual(expect.any(String));
    // Asked again: the time stays that of the first time.
    expect((await patch(o.id, { billRequested: true })).billRequestedAt).toBe(
      first.billRequestedAt,
    );
    const tablets = await ok<LiveFloor>(call('GET', `/locations/${loc}/floor`, staff));
    expect(tablets.tables[0]!.order?.billRequestedAt).toBe(first.billRequestedAt);
    expect((await live()).tables[0]!.order?.billRequestedAt).toBe(first.billRequestedAt);

    expect((await patch(o.id, { covers: 4 })).billRequestedAt).toBe(first.billRequestedAt);
    expect((await add(o.id, soup)).billRequestedAt).toBeNull();
    await patch(o.id, { billRequested: true });
    expect((await patch(o.id, { billRequested: false })).billRequestedAt).toBeNull();
  });

  it('moves an order to a free table, never onto another order', async () => {
    const [one, two, three] = [await table('1'), await table('2'), await table('3')];
    const a = await seat(one);
    const b = await seat(two);
    const move = (id: string, tableId: string, version?: number, token = owner) =>
      call('POST', `/orders/${id}/move`, token, { tableId, version });
    expect(await refused(move(a.id, two))).toEqual({ status: 409, code: 'TABLE_OCCUPIED' });
    expect(await refused(move(a.id, three, a.version + 5))).toEqual({
      status: 409,
      code: 'VERSION_CONFLICT',
    });
    expect((await move(a.id, randomUUID())).statusCode).toBe(404);
    const moved = await ok<Order>(move(a.id, three, a.version));
    expect(moved).toMatchObject({ tableId: three, tableName: '3', version: a.version + 1 });
    // Table 1 is free again.
    await seat(one);

    // Two orders to one table at the same moment: one of them gets it.
    const four = await table('4');
    const both = await Promise.all([move(a.id, four), move(b.id, four)]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409]);

    await ok(call('PATCH', `/tables/${await table('5')}`, owner, { isActive: false }));
    const takeaway = await ok<Order>(
      call('POST', '/orders', staff, { locationId: loc, type: 'takeaway' }),
      201,
    );
    const free = await table('6');
    expect(await refused(move(takeaway.id, free))).toEqual({ status: 409, code: 'NOT_AT_A_TABLE' });
    const stranger = await loginAs(ctx.app, ORG_B.ownerEmail);
    expect((await move(a.id, free, undefined, stranger)).statusCode).toBe(404);
    expect((await call('GET', `/locations/${loc}/live-floor`, stranger)).statusCode).toBe(404);
  });

  it('says on the sign-in list who is on shift here', async () => {
    const list = async () => {
      const res = await ctx.app.inject({
        url: '/api/v1/terminal/staff',
        headers: { 'x-device-token': ORG_A.deviceToken },
      });
      const people = res.json().staff as { membershipId: string; onShift: boolean }[];
      return people.filter((p) => p.onShift).map((p) => p.membershipId);
    };
    expect(await list()).toEqual([]);
    const entry = {
      id: randomUUID(),
      orgId: org,
      businessId: biz,
      locationId: loc,
      membershipId: ORG_A.ids.staffMembership!,
      tradingDay: '2026-12-24',
      clockedInAt: new Date(Date.now() - 60_000),
    };
    await owners.db.insert(schema.timeEntries).values(entry);
    expect(await list()).toEqual([ORG_A.ids.staffMembership]);
    await owners.db
      .update(schema.timeEntries)
      .set({ clockedOutAt: new Date() })
      .where(eq(schema.timeEntries.id, entry.id));
    expect(await list()).toEqual([]);
  });
});

describe('bulk menu edit', () => {
  const bulk = (items: object[], token = owner) =>
    call('PATCH', `/businesses/${biz}/menu-items/bulk`, token, { items });
  const menu = async () => {
    const m = await ok<BusinessMenu>(call('GET', `/businesses/${biz}/menu`, owner));
    return Object.fromEntries(m.items.map((i) => [i.name, i]));
  };
  /** What the till of this location sells an item for, or null when it does not. */
  const till = async (id: string) => {
    const m = await ok<{ categories: { items: { id: string; priceMinor: number }[] }[] }>(
      call('GET', `/locations/${loc}/menu`, staff),
    );
    return m.categories.flatMap((c) => c.items).find((i) => i.id === id)?.priceMinor ?? null;
  };

  it('changes prices, tax, station and availability of many items at once; the till sells by it', async () => {
    const res = await ok<{ items: number }>(
      bulk([
        {
          itemId: soup,
          basePriceMinor: { from: 800, to: 850 },
          taxCategoryId: { from: tax, to: noTax },
          stationId: { from: null, to: grill },
        },
        {
          itemId: steak,
          locations: [{ locationId: loc, priceMinor: { from: null, to: 2700 } }],
        },
      ]),
    );
    expect(res.items).toBe(2);
    expect(await menu()).toMatchObject({
      Soup: { basePriceMinor: 850, taxCategoryId: noTax, stationId: grill, overrides: [] },
      Steak: { basePriceMinor: 2500, overrides: [{ priceMinor: 2700, isAvailable: true }] },
    });
    expect([await till(soup), await till(steak)]).toEqual([850, 2700]);

    // Sold out keeps the price; back to the standard price keeps it sold out.
    await ok(
      bulk([
        { itemId: steak, locations: [{ locationId: loc, isAvailable: { from: true, to: false } }] },
      ]),
    );
    expect(await till(steak)).toBeNull();
    await ok(
      bulk([
        { itemId: steak, locations: [{ locationId: loc, priceMinor: { from: 2700, to: null } }] },
      ]),
    );
    expect((await menu()).Steak!.overrides).toMatchObject([
      { priceMinor: null, isAvailable: false },
    ]);
  });

  it('saves nothing when one item changed since the preview, or when anything in it is wrong', async () => {
    await ok(call('PATCH', `/menu-items/${steak}`, owner, { basePriceMinor: 2600 }));
    const good = { itemId: soup, basePriceMinor: { from: 800, to: 900 } };
    const stale = await bulk([good, { itemId: steak, basePriceMinor: { from: 2500, to: 3000 } }]);
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toMatchObject({
      code: 'MENU_CHANGED',
      message: expect.stringContaining('Steak'),
      details: { itemIds: [steak] },
    });
    const gone = randomUUID();
    const wrong: [object, number][] = [
      [{ itemId: gone, basePriceMinor: { from: 1, to: 2 } }, 404],
      [{ itemId: steak, taxCategoryId: { from: tax, to: gone } }, 400],
      [{ itemId: steak, stationId: { from: null, to: gone } }, 400],
      [
        {
          itemId: steak,
          locations: [{ locationId: ORG_B.ids.location, priceMinor: { from: null, to: 1 } }],
        },
        404,
      ],
      [{ itemId: steak, basePriceMinor: { from: 2600, to: -1 } }, 400],
      [good, 400], // the same item twice
    ];
    for (const [item, status] of wrong)
      expect((await bulk([good, item])).statusCode, JSON.stringify(item)).toBe(status);
    expect(await menu()).toMatchObject({
      Soup: { basePriceMinor: 800 },
      Steak: { basePriceMinor: 2600 },
    });
  });

  it('is for whoever manages the whole menu', async () => {
    const change = [{ itemId: soup, basePriceMinor: { from: 800, to: 1 } }];
    await ok(
      call('POST', '/staff', owner, {
        displayName: 'Lou Local',
        roleKey: 'manager',
        email: 'lou@alpha.test',
        password: 'member-password-1',
        locationId: loc,
      }),
      201,
    );
    const local = await loginAs(ctx.app, 'lou@alpha.test', 'member-password-1');
    const stranger = await loginAs(ctx.app, ORG_B.ownerEmail);
    expect((await bulk(change, staff)).statusCode).toBe(403);
    expect((await bulk(change, local)).statusCode).toBe(403);
    expect((await bulk(change, stranger)).statusCode).toBe(404);
    expect((await menu()).Soup!.basePriceMinor).toBe(800);
  });
});
