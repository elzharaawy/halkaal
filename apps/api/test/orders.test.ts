import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bearer, createTestApp, loginAs, ORG_A, ORG_B, resetDatabase, STAFF_PIN } from './helpers';

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
let staff: string;
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(() => ctx.app.close());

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

async function ok(res: ReturnType<typeof api>, status = 200) {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
}

let m: Awaited<ReturnType<typeof buildMenu>>;
let tables: { id: string; name: string }[];

async function buildMenu() {
  const tax = await ok(
    api('POST', `/businesses/${biz}/tax-categories`, owner, { name: 'Sales tax', ratePpm: 88_750 }),
    201,
  );
  const zero = await ok(
    api('POST', `/businesses/${biz}/tax-categories`, owner, { name: 'Exempt', ratePpm: 0 }),
    201,
  );
  const kitchen = await ok(
    api('POST', `/businesses/${biz}/stations`, owner, { name: 'Kitchen' }),
    201,
  );
  const bar = await ok(api('POST', `/businesses/${biz}/stations`, owner, { name: 'Bar' }), 201);
  const cat = await ok(
    api('POST', `/businesses/${biz}/menu-categories`, owner, { name: 'All' }),
    201,
  );
  const sauce = await ok(
    api('POST', `/businesses/${biz}/modifier-groups`, owner, {
      name: 'Sauce',
      minSelect: 1,
      maxSelect: 1,
      options: [
        { name: 'Pepper', priceDeltaMinor: 150 },
        { name: 'Plain', priceDeltaMinor: 0 },
      ],
    }),
    201,
  );
  const extras = await ok(
    api('POST', `/businesses/${biz}/modifier-groups`, owner, {
      name: 'Extras',
      minSelect: 0,
      maxSelect: 2,
      options: [
        { name: 'Egg', priceDeltaMinor: 100 },
        { name: 'Bacon', priceDeltaMinor: 200 },
        { name: 'Cheese', priceDeltaMinor: 100 },
      ],
    }),
    201,
  );
  const item = (name: string, price: number, extra: object) =>
    ok(
      api('POST', `/businesses/${biz}/menu-items`, owner, {
        categoryId: cat.id,
        taxCategoryId: tax.id,
        name,
        basePriceMinor: price,
        ...extra,
      }),
      201,
    );
  const steak = await item('Steak', 2000, {
    stationId: kitchen.id,
    modifierGroupIds: [sauce.id, extras.id],
  });
  const burger = await item('Burger', 1200, { stationId: kitchen.id });
  const beer = await item('Beer', 500, { stationId: bar.id });
  const crisps = await item('Crisps', 200, {});
  return { tax, zero, kitchen, bar, steak, burger, beer, crisps, sauce, extras };
}

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  m = await buildMenu();
  tables = [];
  for (const name of ['1', '2', '3'])
    tables.push(await ok(api('POST', `/locations/${loc}/tables`, owner, { name, seats: 4 }), 201));
  const pin = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
  });
  staff = pin.json().accessToken;
});

const openOrder = (tableId: string | null, token = staff, extra: object = {}) =>
  api('POST', '/orders', token, {
    locationId: loc,
    type: tableId ? 'dine_in' : 'takeaway',
    tableId,
    covers: 2,
    ...extra,
  });

const addLine = (orderId: string, body: object, token = staff) =>
  api('POST', `/orders/${orderId}/lines`, token, { quantity: 1, ...body });

describe('floor plan', () => {
  it('lets HQ add tables but not staff, and refuses duplicate names', async () => {
    expect((await api('POST', `/locations/${loc}/tables`, staff, { name: 'X' })).statusCode).toBe(
      403,
    );
    expect((await api('POST', `/locations/${loc}/tables`, owner, { name: '1' })).statusCode).toBe(
      409,
    );
    const patched = await ok(
      api('PATCH', `/tables/${tables[0]!.id}`, owner, { seats: 6, posX: 40 }),
    );
    expect(patched).toMatchObject({ seats: 6, posX: 40 });
  });

  it('shows tables with their open order summary', async () => {
    const order = await ok(openOrder(tables[0]!.id), 201);
    await ok(addLine(order.id, { menuItemId: m.burger.id }), 201);
    await ok(openOrder(null), 201);
    const floor = await ok(api('GET', `/locations/${loc}/floor`, staff));
    expect(floor.tables).toHaveLength(3);
    const t1 = floor.tables.find((t: { name: string }) => t.name === '1');
    expect(t1.order).toMatchObject({ orderNumber: 1, covers: 2, totalMinor: 1306, allSent: false });
    expect(floor.tables.find((t: { name: string }) => t.name === '2').order).toBeNull();
    expect(floor.takeaways).toHaveLength(1);
  });
});

describe('opening orders', () => {
  it('numbers orders per location and trading day, starting at 1', async () => {
    const a = await ok(openOrder(tables[0]!.id), 201);
    const b = await ok(openOrder(tables[1]!.id), 201);
    const c = await ok(openOrder(null), 201);
    expect([a.orderNumber, b.orderNumber, c.orderNumber]).toEqual([1, 2, 3]);
    expect(a).toMatchObject({
      status: 'open',
      version: 1,
      tableName: '1',
      openedByName: 'Sam Alpha',
    });
  });

  it('allows one open order per table, even when opened at the same moment', async () => {
    const first = await openOrder(tables[0]!.id);
    expect(first.statusCode).toBe(201);
    const again = await openOrder(tables[0]!.id);
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toMatchObject({
      code: 'TABLE_OCCUPIED',
      details: { orderId: first.json().id },
    });

    const race = await Promise.all([openOrder(tables[1]!.id), openOrder(tables[1]!.id)]);
    expect(race.map((r) => r.statusCode).sort()).toEqual([201, 409]);
  });

  it('validates table and type', async () => {
    expect((await openOrder(null, staff, { type: 'dine_in' })).statusCode).toBe(400);
    expect((await openOrder(tables[0]!.id, staff, { type: 'takeaway' })).statusCode).toBe(400);
    expect((await openOrder('019b2a00-0001-7000-8000-0000000000ff')).statusCode).toBe(404);
  });

  it('frees the table when an unsent order is cancelled', async () => {
    const o = await ok(openOrder(tables[0]!.id), 201);
    await ok(addLine(o.id, { menuItemId: m.burger.id }), 201);
    const cancelled = await ok(api('POST', `/orders/${o.id}/cancel`, staff, {}));
    expect(cancelled.status).toBe('void');
    expect((await openOrder(tables[0]!.id)).statusCode).toBe(201);
  });
});

describe('adding items', () => {
  it('prices from the server, with modifiers, and adds sales tax on top', async () => {
    const o = await ok(openOrder(tables[0]!.id), 201);
    const pepper = m.sauce.options.find((x: { name: string }) => x.name === 'Pepper').id;
    const egg = m.extras.options.find((x: { name: string }) => x.name === 'Egg').id;
    const order = await ok(
      addLine(o.id, {
        menuItemId: m.steak.id,
        quantity: 2,
        modifierOptionIds: [pepper, egg],
        seat: 2,
        course: 2,
        note: 'Medium rare',
      }),
      201,
    );
    expect(order.lines).toHaveLength(1);
    expect(order.lines[0]).toMatchObject({
      name: 'Steak',
      quantity: 2,
      unitPriceMinor: 2250,
      netMinor: 4500,
      taxRatePpm: 88_750,
      taxMinor: 399,
      grossMinor: 4899,
      seat: 2,
      course: 2,
      note: 'Medium rare',
      status: 'pending',
    });
    expect(order.lines[0].modifiers.map((x: { name: string }) => x.name)).toEqual([
      'Pepper',
      'Egg',
    ]);
    expect(order).toMatchObject({
      subtotalMinor: 4500,
      taxMinor: 399,
      totalMinor: 4899,
      currency: 'USD',
      version: 2,
    });
  });

  it('enforces modifier rules', async () => {
    const o = await ok(openOrder(tables[0]!.id), 201);
    const [pepper, plain] = m.sauce.options.map((x: { id: string }) => x.id);
    const [egg, bacon, cheese] = m.extras.options.map((x: { id: string }) => x.id);
    const attempt = async (ids: string[]) =>
      (await addLine(o.id, { menuItemId: m.steak.id, modifierOptionIds: ids })).statusCode;
    expect(await attempt([])).toBe(400); // sauce is required
    expect(await attempt([pepper, plain])).toBe(400); // only one sauce
    expect(await attempt([pepper, egg, bacon, cheese])).toBe(400); // at most two extras
    expect(await attempt([plain, 'a'.repeat(8) + '-0000-7000-8000-000000000000'])).toBe(400);
    expect(await attempt([plain, egg, bacon])).toBe(201);
    // an option from another item's group is refused
    const burgerRes = await addLine(o.id, { menuItemId: m.burger.id, modifierOptionIds: [pepper] });
    expect(burgerRes.statusCode).toBe(400);
  });

  it('uses location overrides and refuses unavailable or archived items', async () => {
    const o = await ok(openOrder(tables[0]!.id), 201);
    await ok(
      api('PUT', `/menu-items/${m.burger.id}/overrides/${loc}`, owner, {
        priceMinor: 1000,
        isAvailable: true,
      }),
    );
    const priced = await ok(addLine(o.id, { menuItemId: m.burger.id }), 201);
    expect(priced.lines[0].unitPriceMinor).toBe(1000);

    await ok(
      api('PUT', `/menu-items/${m.beer.id}/overrides/${loc}`, owner, {
        priceMinor: null,
        isAvailable: false,
      }),
    );
    expect((await addLine(o.id, { menuItemId: m.beer.id })).statusCode).toBe(400);
    await ok(api('PATCH', `/menu-items/${m.crisps.id}`, owner, { isActive: false }));
    expect((await addLine(o.id, { menuItemId: m.crisps.id })).statusCode).toBe(400);
  });

  it('keeps the order as sold when the menu changes later', async () => {
    const o = await ok(openOrder(tables[0]!.id), 201);
    await ok(addLine(o.id, { menuItemId: m.burger.id }), 201);
    await ok(
      api('PATCH', `/menu-items/${m.burger.id}`, owner, {
        basePriceMinor: 9900,
        name: 'Gold burger',
      }),
    );
    const after = await ok(api('GET', `/orders/${o.id}`, staff));
    expect(after.lines[0]).toMatchObject({ name: 'Burger', unitPriceMinor: 1200 });
  });

  it('charges no tax on a zero-rate item', async () => {
    await ok(api('PATCH', `/menu-items/${m.crisps.id}`, owner, { taxCategoryId: m.zero.id }));
    const o = await ok(openOrder(tables[0]!.id), 201);
    const order = await ok(addLine(o.id, { menuItemId: m.crisps.id }), 201);
    expect(order).toMatchObject({ totalMinor: 200, taxMinor: 0, subtotalMinor: 200 });
  });
});

describe('sales tax', () => {
  it('works tax out per line (half-even) and sums it', async () => {
    const o = await ok(openOrder(tables[0]!.id), 201);
    await ok(addLine(o.id, { menuItemId: m.burger.id }), 201); // 1200 -> 106.5 -> 106
    await ok(addLine(o.id, { menuItemId: m.beer.id }), 201); // 500 -> 44.375 -> 44
    const order = await ok(addLine(o.id, { menuItemId: m.beer.id, quantity: 3 }), 201); // 1500 -> 133.125 -> 133
    expect(order.lines.map((l: { taxMinor: number }) => l.taxMinor)).toEqual([106, 44, 133]);
    expect(order).toMatchObject({ subtotalMinor: 3200, taxMinor: 283, totalMinor: 3483 });
    expect(order.subtotalMinor + order.taxMinor).toBe(order.totalMinor);
  });

  it('keeps the tax rate the item was sold at when the rate changes later', async () => {
    const o = await ok(openOrder(tables[0]!.id), 201);
    await ok(addLine(o.id, { menuItemId: m.burger.id }), 201);
    await ok(api('PATCH', `/tax-categories/${m.tax.id}`, owner, { ratePpm: 100_000 }));
    const after = await ok(api('GET', `/orders/${o.id}`, staff));
    expect(after.lines[0]).toMatchObject({ taxRatePpm: 88_750, taxMinor: 106 });
  });
});

describe('editing and conflicts', () => {
  it('edits pending lines, and detects stale versions', async () => {
    const o = await ok(openOrder(tables[0]!.id), 201);
    const added = await ok(addLine(o.id, { menuItemId: m.burger.id, version: 1 }), 201);
    const lineId = added.lines[0].id;
    const edited = await ok(
      api('PATCH', `/orders/${o.id}/lines/${lineId}`, staff, {
        quantity: 3,
        seat: 1,
        course: 2,
        version: 2,
      }),
    );
    expect(edited.lines[0]).toMatchObject({
      quantity: 3,
      seat: 1,
      course: 2,
      netMinor: 3600,
      taxMinor: 320,
    });

    const stale = await api('PATCH', `/orders/${o.id}/lines/${lineId}`, staff, {
      quantity: 1,
      version: 2,
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('VERSION_CONFLICT');
  });

  it('changes covers and note', async () => {
    const o = await ok(openOrder(tables[0]!.id), 201);
    const patched = await ok(
      api('PATCH', `/orders/${o.id}`, staff, { covers: 5, note: 'Birthday' }),
    );
    expect(patched).toMatchObject({ covers: 5, note: 'Birthday' });
    expect((await api('PATCH', `/orders/${o.id}`, staff, { covers: 0 })).statusCode).toBe(400);
  });
});

describe('send to kitchen', () => {
  it('creates one ticket per station and locks the sent lines', async () => {
    const o = await ok(openOrder(tables[0]!.id), 201);
    const pepper = m.sauce.options[0].id;
    await ok(addLine(o.id, { menuItemId: m.steak.id, modifierOptionIds: [pepper] }), 201);
    await ok(addLine(o.id, { menuItemId: m.burger.id }), 201);
    await ok(addLine(o.id, { menuItemId: m.beer.id }), 201);
    const sent = await ok(api('POST', `/orders/${o.id}/send`, staff, {}));
    expect(sent.ticketIds).toHaveLength(2);
    expect(sent.order.pendingCount).toBe(0);
    const kitchenLines = sent.order.lines.filter((l: { name: string }) => l.name !== 'Beer');
    expect(new Set(kitchenLines.map((l: { ticketId: string }) => l.ticketId)).size).toBe(1);
    expect(
      sent.order.lines.every(
        (l: { status: string; sentAt: string }) => l.status === 'sent' && l.sentAt,
      ),
    ).toBe(true);

    // sent lines are fixed; nothing left to send
    const lineId = sent.order.lines[0].id;
    expect(
      (await api('PATCH', `/orders/${o.id}/lines/${lineId}`, staff, { quantity: 2 })).statusCode,
    ).toBe(409);
    expect((await api('POST', `/orders/${o.id}/send`, staff, {})).statusCode).toBe(400);

    // a later addition goes out as its own ticket
    await ok(addLine(o.id, { menuItemId: m.beer.id }), 201);
    const second = await ok(api('POST', `/orders/${o.id}/send`, staff, {}));
    expect(second.ticketIds).toHaveLength(1);
    expect(second.ticketIds[0]).not.toEqual(sent.ticketIds[0]);
  });

  it('puts items without a station on a ticket of their own', async () => {
    const o = await ok(openOrder(tables[0]!.id), 201);
    await ok(addLine(o.id, { menuItemId: m.crisps.id }), 201);
    const sent = await ok(api('POST', `/orders/${o.id}/send`, staff, {}));
    expect(sent.ticketIds).toHaveLength(1);
  });

  it('refuses an empty send', async () => {
    const o = await ok(openOrder(tables[0]!.id), 201);
    expect((await api('POST', `/orders/${o.id}/send`, staff, {})).statusCode).toBe(400);
  });
});

describe('removing lines', () => {
  it('deletes pending lines freely', async () => {
    const o = await ok(openOrder(tables[0]!.id), 201);
    const added = await ok(addLine(o.id, { menuItemId: m.burger.id }), 201);
    const after = await ok(api('DELETE', `/orders/${o.id}/lines/${added.lines[0].id}`, staff));
    expect(after.lines).toHaveLength(0);
    expect(after.totalMinor).toBe(0);
  });

  it('needs a manager and a reason to void a sent line, and keeps it on record', async () => {
    const o = await ok(openOrder(tables[0]!.id), 201);
    const added = await ok(addLine(o.id, { menuItemId: m.burger.id }), 201);
    const lineId = added.lines[0].id;
    await ok(api('POST', `/orders/${o.id}/send`, staff, {}));

    expect(
      (await api('DELETE', `/orders/${o.id}/lines/${lineId}?reason=oops`, staff)).statusCode,
    ).toBe(403);
    expect((await api('DELETE', `/orders/${o.id}/lines/${lineId}`, owner)).statusCode).toBe(400);
    const voided = await ok(api('DELETE', `/orders/${o.id}/lines/${lineId}?reason=Dropped`, owner));
    expect(voided.lines[0]).toMatchObject({ status: 'void', voidReason: 'Dropped' });
    expect(voided.totalMinor).toBe(0);
  });

  it('stops staff cancelling an order already sent', async () => {
    const o = await ok(openOrder(tables[0]!.id), 201);
    await ok(addLine(o.id, { menuItemId: m.burger.id }), 201);
    await ok(api('POST', `/orders/${o.id}/send`, staff, {}));
    expect((await api('POST', `/orders/${o.id}/cancel`, staff, {})).statusCode).toBe(403);
  });
});

describe('isolation', () => {
  it('hides orders and floors from other organisations', async () => {
    const o = await ok(openOrder(tables[0]!.id), 201);
    const other = await loginAs(ctx.app, ORG_B.ownerEmail);
    expect((await api('GET', `/orders/${o.id}`, other)).statusCode).toBe(404);
    expect((await api('POST', `/orders/${o.id}/send`, other, {})).statusCode).toBe(404);
    expect((await api('GET', `/locations/${loc}/floor`, other)).statusCode).toBe(404);
    expect(
      (await api('POST', '/orders', other, { locationId: loc, type: 'takeaway' })).statusCode,
    ).toBe(404);
  });

  it('needs a signed-in user with pos:use', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: `/api/v1/locations/${loc}/floor` });
    expect(res.statusCode).toBe(401);
  });
});

describe('terminal device', () => {
  it('tells a device which location it belongs to', async () => {
    const res = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/terminal/device',
      headers: { 'x-device-token': ORG_A.deviceToken },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      locationId: loc,
      locationName: 'Alpha High St',
      businessName: 'Alpha Bistro',
    });
    const none = await ctx.app.inject({ method: 'GET', url: '/api/v1/terminal/device' });
    expect(none.statusCode).toBe(401);
  });
});
