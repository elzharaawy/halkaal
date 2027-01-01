import { type Floor, type ItemAvailability, type Order, type TablePlan } from '@tably/domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bearer, createTestApp, loginAs, ORG_A, ORG_B, resetDatabase, STAFF_PIN } from './helpers';

// HQ > Tables and HQ > Item availability at a location without a Relay (with one: `relay-sync.test.ts`).

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
let staff: string;
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(() => ctx.app.close());

const biz = ORG_A.ids.business;
const loc = ORG_A.ids.location;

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
});

describe('tables and areas', () => {
  const tables = `/locations/${loc}/tables`;
  const add = (body: object) => ok(call('POST', tables, owner, body), 201);
  const plan = async () => (await ok<TablePlan>(call('GET', tables, owner))).tables;
  const seat = (tableId: string) =>
    call('POST', '/orders', staff, { locationId: loc, type: 'dine_in', tableId, covers: 2 });
  const floor = async () =>
    (await ok<Floor>(call('GET', `/locations/${loc}/floor`, staff))).tables.map((t) => t.name);

  it('adds, edits and moves a table; the tablets see it', async () => {
    const t = await add({ name: '1', area: 'Patio', seats: 6 });
    expect(await floor()).toEqual(['1']);
    // Moving it touches nothing else.
    await ok(call('PATCH', `/tables/${t.id}`, owner, { posX: 40, posY: 50 }));
    await ok(call('PATCH', `/tables/${t.id}`, owner, { name: '1A' }));
    expect(await plan()).toEqual([
      {
        id: t.id,
        name: '1A',
        area: 'Patio',
        seats: 6,
        posX: 40,
        posY: 50,
        isActive: true,
        openOrderNumber: null,
      },
    ]);
  });

  it('never removes a table with an open order, but lets it be renamed and moved', async () => {
    const t = await add({ name: '1', area: 'Main' });
    await add({ name: '2', area: 'Bar' });
    const order = await ok<Order>(seat(t.id), 201);
    const remove = () => call('PATCH', `/tables/${t.id}`, owner, { isActive: false });
    expect(await refused(remove())).toEqual({ status: 409, code: 'TABLE_IN_USE' });
    const removeArea = (moveTo: string | null) =>
      call('POST', `/locations/${loc}/areas/remove`, owner, { area: 'Main', moveTo });
    expect(await refused(removeArea(null))).toEqual({ status: 409, code: 'TABLE_IN_USE' });

    await ok(call('PATCH', `/tables/${t.id}`, owner, { name: '10' }));
    await ok(removeArea('Bar'));
    expect((await plan()).find((x) => x.id === t.id)).toMatchObject({
      area: 'Bar',
      openOrderNumber: 1,
    });
    expect(await ok(call('GET', `/orders/${order.id}`, staff))).toMatchObject({
      tableId: t.id,
      tableName: '10',
      status: 'open',
    });

    await ok(call('POST', `/orders/${order.id}/cancel`, staff, { version: order.version }));
    await ok(remove());
    expect(await floor()).toEqual(['2']);
    expect(await refused(seat(t.id))).toEqual({ status: 404, code: 'NOT_FOUND' });
    // The name is free again; the old order keeps its table.
    await add({ name: '10', area: 'Bar' });
    expect(await ok(call('GET', `/orders/${order.id}`, staff))).toMatchObject({ tableName: '10' });
  });

  it('an order and a removal at the same moment: one of them wins, never both', async () => {
    for (let i = 0; i < 12; i++) {
      const t = await add({ name: `R${i}` });
      const [opened, removed] = await Promise.all([
        seat(t.id),
        call('PATCH', `/tables/${t.id}`, owner, { isActive: false }),
      ]);
      expect([opened.statusCode, removed.statusCode]).toEqual(
        opened.statusCode === 201 ? [201, 409] : [404, 200],
      );
    }
  });

  it('areas: added with tables, renamed, removed; names stay unique', async () => {
    await add({ name: '2', area: 'Main' });
    const areas = `/locations/${loc}/areas`;
    const made = await ok<TablePlan>(
      call('POST', areas, owner, { name: 'Bar', tables: 3, seats: 2, prefix: '' }),
      201,
    );
    const bar = made.tables.filter((t) => t.area === 'Bar');
    // 2 is taken in Main, so it is skipped; no two tables share a place.
    expect(bar.map((t) => [t.name, t.seats])).toEqual([
      ['1', 2],
      ['3', 2],
      ['4', 2],
    ]);
    expect(new Set(bar.map((t) => `${t.posX},${t.posY}`)).size).toBe(3);

    const again = { name: 'bar', tables: 1, seats: 2, prefix: 'X' };
    expect((await refused(call('POST', areas, owner, again))).code).toBe('DUPLICATE_AREA');
    const rename = (from: string, to: string) =>
      call('POST', `${areas}/rename`, owner, { from, to });
    expect((await refused(rename('Bar', 'main'))).code).toBe('DUPLICATE_AREA');
    expect((await refused(rename('Attic', 'Loft'))).code).toBe('NOT_FOUND');
    await ok(rename('Bar', 'Lounge'));
    // Typed in another case, a table joins the area that is there.
    await add({ name: '5', area: 'LOUNGE' });
    expect(new Set((await plan()).map((t) => t.area))).toEqual(new Set(['Main', 'Lounge']));
    expect((await refused(call('POST', tables, owner, { name: '5' }))).code).toBe('DUPLICATE_NAME');
    await ok(call('POST', `${areas}/remove`, owner, { area: 'Lounge', moveTo: null }));
    expect((await plan()).map((t) => t.name)).toEqual(['2']);
  });

  it('is for people who manage the location', async () => {
    expect((await refused(call('GET', tables, staff))).status).toBe(403);
    expect((await refused(call('POST', tables, staff, { name: '1' }))).status).toBe(403);
  });

  describe('how an area is drawn', () => {
    const draw = (body: object, token = owner, at: string = loc) =>
      call('PUT', `/locations/${at}/areas/room`, token, body);
    const rooms = async () => (await ok<TablePlan>(call('GET', tables, owner))).rooms;
    const garden = { area: 'Patio', background: 'garden', description: 'Seats under umbrellas' };

    it('is chosen in HQ and seen on the tablets; an area without a choice is plain', async () => {
      await add({ name: '1', area: 'Patio' });
      await add({ name: '2', area: 'Main' });
      expect(await rooms()).toEqual([]);
      expect((await ok<TablePlan>(draw(garden))).rooms).toEqual([garden]);
      // Chosen again: one row per area, the last word counts.
      const terrace = { area: 'Patio', background: 'terrace', description: '' };
      await ok(draw(terrace));
      expect(await rooms()).toEqual([terrace]);
      expect((await ok<Floor>(call('GET', `/locations/${loc}/floor`, staff))).rooms).toEqual([
        terrace,
      ]);
    });

    it('takes only an area that is there, a background Tably has and up to 60 characters', async () => {
      await add({ name: '1', area: 'Patio' });
      expect(await refused(draw({ ...garden, area: 'Attic' }))).toEqual({
        status: 404,
        code: 'NOT_FOUND',
      });
      expect((await refused(draw({ ...garden, background: 'beach' }))).status).toBe(400);
      await ok(draw({ ...garden, description: 'x'.repeat(60) }));
      expect((await refused(draw({ ...garden, description: 'x'.repeat(61) }))).status).toBe(400);
    });

    it('goes along when the area is renamed, and is gone with the area', async () => {
      const t = await add({ name: '1', area: 'Patio' });
      await add({ name: '2', area: 'Bar' });
      await ok(draw(garden));
      await ok(draw({ area: 'Bar', background: 'bar', description: '' }));
      const areas = `/locations/${loc}/areas`;
      await ok(call('POST', `${areas}/rename`, owner, { from: 'Patio', to: 'Garden' }));
      const bar = { area: 'Bar', background: 'bar', description: '' };
      expect(await rooms()).toEqual([bar, { ...garden, area: 'Garden' }]);

      // Its last table moves to the bar: a later "Garden" starts plain again.
      await ok(call('PATCH', `/tables/${t.id}`, owner, { area: 'Bar' }));
      expect(await rooms()).toEqual([bar]);
      await add({ name: '3', area: 'Garden' });
      expect(await rooms()).toEqual([bar]);
      await ok(call('POST', `${areas}/remove`, owner, { area: 'Bar', moveTo: 'Garden' }));
      expect(await rooms()).toEqual([]);
    });

    it('is changed by whoever may change the tables there, never for another location', async () => {
      await add({ name: '1', area: 'Patio' });
      const other = await ok(
        call('POST', '/locations', owner, {
          businessId: biz,
          name: 'Second Venue',
          timezone: 'America/New_York',
        }),
        201,
      );
      await ok(
        call('POST', `/locations/${other.id}/tables`, owner, { name: '1', area: 'Patio' }),
        201,
      );
      await ok(
        call('POST', '/staff', owner, {
          displayName: 'Lee',
          roleKey: 'manager',
          locationId: other.id,
          email: 'lee@alpha.test',
          password: 'member-password-1',
        }),
        201,
      );
      const lee = await loginAs(ctx.app, 'lee@alpha.test', 'member-password-1');
      expect((await refused(draw(garden, staff))).status).toBe(403);
      expect((await refused(draw(garden, lee))).code).toBe('OUT_OF_SCOPE');
      const theirs = await ok<TablePlan>(draw(garden, lee, other.id));
      expect(theirs.rooms).toEqual([garden]);
      // The same name here is another area.
      expect(await rooms()).toEqual([]);
      const stranger = await loginAs(ctx.app, ORG_B.ownerEmail);
      expect((await refused(draw(garden, stranger))).status).toBe(404);
    });
  });
});

describe('item availability', () => {
  let item: string;
  beforeEach(async () => {
    const tax = await ok(
      call('POST', `/businesses/${biz}/tax-categories`, owner, { name: 'Tax', ratePpm: 0 }),
      201,
    );
    const cat = await ok(
      call('POST', `/businesses/${biz}/menu-categories`, owner, { name: 'Mains' }),
      201,
    );
    item = (
      await ok(
        call('POST', `/businesses/${biz}/menu-items`, owner, {
          categoryId: cat.id,
          taxCategoryId: tax.id,
          name: 'Burger',
          basePriceMinor: 1200,
        }),
        201,
      )
    ).id;
  });
  const list = `/locations/${loc}/item-availability`;
  const mark = (isAvailable: boolean, token = owner) =>
    call('PUT', `/locations/${loc}/items/${item}/availability`, token, { isAvailable });
  const onMenu = async () => {
    const menu = await ok<{ categories: { items: { id: string; priceMinor: number }[] }[] }>(
      call('GET', `/locations/${loc}/menu`, staff),
    );
    return menu.categories.flatMap((c) => c.items).find((i) => i.id === item);
  };

  it('sells an item out and brings it back, keeping its price here', async () => {
    const override = `/menu-items/${item}/overrides/${loc}`;
    await ok(call('PUT', override, owner, { priceMinor: 1500, isAvailable: true }));
    const before = await ok<ItemAvailability>(call('GET', list, owner));
    expect(before).toMatchObject({
      link: 'cloud',
      items: [{ name: 'Burger', categoryName: 'Mains', isAvailable: true, changedAt: null }],
    });
    await ok(mark(false));
    expect(await onMenu()).toBeUndefined();
    const order = await ok<Order>(
      call('POST', '/orders', staff, { locationId: loc, type: 'takeaway', covers: 1 }),
      201,
    );
    const line = call('POST', `/orders/${order.id}/lines`, staff, { menuItemId: item, course: 1 });
    expect((await line).statusCode).toBeGreaterThanOrEqual(400);
    const out = await ok<ItemAvailability>(call('GET', list, owner));
    expect(out.items[0]!.isAvailable).toBe(false);
    expect(out.items[0]!.changedAt).not.toBeNull();
    await ok(mark(true));
    expect(await onMenu()).toMatchObject({ priceMinor: 1500 });
    // Removing the price here puts a sold-out item back on sale at the base price, as before.
    await ok(mark(false));
    await ok(call('DELETE', override, owner));
    expect(await onMenu()).toMatchObject({ priceMinor: 1200 });
  });

  it("a location's own manager may, for that location only; staff may not", async () => {
    const other = await ok(
      call('POST', '/locations', owner, {
        businessId: biz,
        name: 'Second Venue',
        timezone: 'America/New_York',
      }),
      201,
    );
    await ok(
      call('POST', '/staff', owner, {
        displayName: 'Lee',
        roleKey: 'manager',
        locationId: other.id,
        email: 'lee@alpha.test',
        password: 'member-password-1',
      }),
      201,
    );
    const lee = await loginAs(ctx.app, 'lee@alpha.test', 'member-password-1');
    expect((await refused(mark(false, lee))).code).toBe('OUT_OF_SCOPE');
    expect((await refused(mark(false, staff))).status).toBe(403);
    await ok(
      call('PUT', `/locations/${other.id}/items/${item}/availability`, lee, {
        isAvailable: false,
      }),
    );
    // Sold out there, still on sale here.
    expect(await onMenu()).toBeDefined();
  });
});
