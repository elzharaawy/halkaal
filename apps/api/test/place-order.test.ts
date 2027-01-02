import { schema } from '@tably/db/pg';
import {
  newId,
  type Discount,
  type Order,
  type PlaceOrderInput,
  type PosMenu,
} from '@tably/domain';
import { buildOrder, placedLines, planDiscount } from '@tably/pos-core';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../src/db';
import {
  bearer,
  createTestApp,
  loginAs,
  MANAGER_PIN,
  ORG_A,
  ORG_B,
  resetDatabase,
  STAFF_PIN,
} from './helpers';

// Order taking (docs/kitchen-terminal-plan.md, part 3): a whole new order in one request, all or nothing, once.

let ctx: Awaited<ReturnType<typeof createTestApp>>;
const owners = createDb(process.env.DATABASE_OWNER_URL!);
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
  await owners.pool.end();
});

const { business: biz, location: loc } = ORG_A.ids;
const approval = { membershipId: ORG_A.manager!.membershipId, pin: MANAGER_PIN };
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH';
const api = (method: Method, url: string, token: string, body?: unknown) =>
  ctx.app.inject({ method, url: `/api/v1${url}`, headers: bearer(token), payload: body as never });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function ok<T = any>(res: ReturnType<typeof api>, status = 200): Promise<T> {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
}
async function fails(res: ReturnType<typeof api>, status: number, code: string) {
  const r = await res;
  expect([r.statusCode, r.json().error?.code], r.body).toEqual([status, code]);
  return r.json().error as { message: string; details?: Record<string, unknown> };
}

let owner: string;
let staff: string;
let menu: PosMenu;
let soup: string;
let steak: string;
let rare: string;
let beer: string;
let tables: { id: string; name: string }[];
let regular: Discount;

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const hq = (url: string, body: unknown) =>
    ok(api('POST', `/businesses/${biz}/${url}`, owner, body), 201);
  const tax = await hq('tax-categories', { name: 'Sales tax', ratePpm: 88_750 });
  const kitchen = await hq('stations', { name: 'Kitchen' });
  const bar = await hq('stations', { name: 'Bar' });
  const food = await hq('menu-categories', { name: 'Food' });
  const drinks = await hq('menu-categories', { name: 'Drinks', isAlcohol: true });
  const cooked = await hq('modifier-groups', {
    name: 'Cooked',
    minSelect: 1,
    maxSelect: 1,
    options: [
      { name: 'Rare', priceDeltaMinor: 0 },
      { name: 'Well done', priceDeltaMinor: 150 },
    ],
  });
  const item = async (name: string, basePriceMinor: number, over: object) =>
    (await hq('menu-items', { name, basePriceMinor, taxCategoryId: tax.id, ...over })).id as string;
  soup = await item('Soup', 733, { categoryId: food.id, stationId: kitchen.id });
  steak = await item('Steak', 2_450, {
    categoryId: food.id,
    stationId: kitchen.id,
    modifierGroupIds: [cooked.id],
  });
  beer = await item('Beer', 599, { categoryId: drinks.id, stationId: bar.id });
  regular = await hq('discounts', { name: 'Regular guest', kind: 'percent', value: 100_000 });
  tables = [];
  for (const [n, name] of ['1', '2'].entries())
    tables.push(
      await ok(
        api('POST', `/locations/${loc}/tables`, owner, {
          name,
          area: 'Main',
          seats: 4,
          posX: 20 + 30 * n,
          posY: 20,
        }),
        201,
      ),
    );
  const login = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId: ORG_A.ids.staffMembership!, pin: STAFF_PIN },
  });
  staff = login.json().accessToken;
  menu = await ok(api('GET', `/locations/${loc}/menu`, staff));
  rare = menu.categories
    .flatMap((c) => c.items)
    .find((i) => i.id === steak)!
    .modifierGroups[0]!.options.find((o) => o.name === 'Rare')!.id;
});

type Line = PlaceOrderInput['lines'][number];
const line = (menuItemId: string, unitPriceMinor: number, over: Partial<Line> = {}): Line => ({
  id: newId(),
  menuItemId,
  unitPriceMinor,
  quantity: 1,
  ...over,
});
/** The draft on the tablet, its total worked out with the rules the tablet uses. */
function draft(over: Partial<PlaceOrderInput> = {}, sold: PosMenu = menu): PlaceOrderInput {
  const lines = over.lines ?? [
    line(soup, 733, { quantity: 3, course: 1, note: 'Nut allergy' }),
    line(steak, 2_450, { modifierOptionIds: [rare], seat: 2, course: 2 }),
    line(beer, 599, { quantity: 2 }),
  ];
  const priced = placedLines(
    sold,
    lines.map((l) => ({ course: 1, modifierOptionIds: [], ...l })),
    { samePrices: false },
  );
  const d = over.discount;
  const order = buildOrder({
    order: {
      discount: d
        ? planDiscount(
            { lines: priced, hasPayments: false, billRequested: false },
            null,
            {
              ...d,
              id: newId(),
              name: 'x',
              includesAlcohol: true,
              reason: d.reason ?? 'x',
              at: '',
              byName: 'x',
              approvedByName: null,
            },
            {
              manager: Boolean(d.approval),
              limit: sold.discounts!.limit,
            },
          ).given
        : null,
    } as never,
    lines: priced,
    payments: [],
  });
  return {
    id: newId(),
    locationId: loc,
    type: 'dine_in',
    tableId: tables[0]!.id,
    covers: 2,
    totalMinor: order.totalMinor,
    ...over,
    lines,
  };
}
const place = (body: PlaceOrderInput, token = staff) => api('POST', '/orders/place', token, body);
const counts = async () => {
  const [orders] = await owners.db.select({ n: sql<number>`count(*)::int` }).from(schema.orders);
  const [lines] = await owners.db.select({ n: sql<number>`count(*)::int` }).from(schema.orderLines);
  const [tickets] = await owners.db
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.kitchenTickets);
  return [orders!.n, lines!.n, tickets!.n];
};

describe('placing a whole order', () => {
  it('opens it, adds the items and sends them, with the total the tablet had, to the cent', async () => {
    const body = draft();
    const order = await ok<Order>(place(body), 201);
    expect(order).toMatchObject({
      id: body.id,
      orderNumber: 1,
      type: 'dine_in',
      tableId: tables[0]!.id,
      tableName: '1',
      covers: 2,
      status: 'open',
      openedByName: expect.any(String),
      pendingCount: 0,
      subtotalMinor: 3 * 733 + 2_450 + 2 * 599,
      totalMinor: body.totalMinor,
    });
    expect(order.lines).toHaveLength(3);
    for (const l of body.lines) {
      const made = order.lines.find((x) => x.id === l.id)!;
      expect(made).toMatchObject({
        quantity: l.quantity,
        unitPriceMinor: l.unitPriceMinor,
        seat: l.seat ?? null,
        course: l.course ?? 1,
        note: l.note ?? null,
        status: 'sent',
        sentAt: order.openedAt,
      });
    }
    expect(order.lines.find((l) => l.menuItemId === beer)!.alcohol).toBe(true);
    expect(order.lines.find((l) => l.menuItemId === steak)!.modifiers).toMatchObject([
      { name: 'Rare' },
    ]);
    // One ticket per station, and the same order whoever reads it.
    expect(await counts()).toEqual([1, 3, 2]);
    expect(await ok(api('GET', `/orders/${order.id}`, staff))).toEqual(order);
    const floor = await ok(api('GET', `/locations/${loc}/floor`, staff));
    expect(floor.tables.find((t: { id: string }) => t.id === tables[0]!.id).order.id).toBe(
      order.id,
    );

    // Paid like any other, with the sale in the books.
    const paid = await ok<{ order: Order }>(
      api('POST', `/orders/${order.id}/payments`, staff, {
        method: 'card',
        amountMinor: order.totalMinor,
      }),
      201,
    );
    expect(paid.order.status).toBe('paid');
  });

  it('a takeaway has no table, and a table order has one', async () => {
    const away = await ok<Order>(place(draft({ type: 'takeaway', tableId: null, covers: 1 })), 201);
    expect(away).toMatchObject({ type: 'takeaway', tableId: null });
    await fails(place(draft({ type: 'takeaway' })), 400, 'INVALID_ORDER');
    await fails(place(draft({ tableId: null })), 400, 'TABLE_REQUIRED');
    expect((await place({ ...draft({ tableId: tables[1]!.id }), lines: [] })).statusCode).toBe(400);
    expect(await counts()).toEqual([1, 3, 2]);
  });

  it('sent twice, also at the same moment, it is one order with one set of kitchen tickets', async () => {
    const body = draft();
    const both = await Promise.all([place(body), place(body), place(body)]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 200, 201]);
    const [first, second] = both.map((r) => r.json() as Order);
    expect(second).toEqual(first);
    expect(await counts()).toEqual([1, 3, 2]);

    // Long after, with more on the bill and the first item voided: still that order, as it is now.
    await ok(
      api('POST', `/orders/${body.id}/lines`, staff, { menuItemId: soup, quantity: 1, course: 1 }),
      201,
    );
    await ok(
      api('POST', `/orders/${body.id}/lines/${body.lines[0]!.id}/void`, owner, {
        reason: 'Dropped',
      }),
    );
    const later = await ok<Order>(place(body));
    expect(later.lines).toHaveLength(4);
    expect(await counts()).toEqual([1, 4, 2]);
  });

  it('a draft changed after its answer was lost never becomes a second order', async () => {
    const body = draft();
    await ok(place(body), 201);
    const more = { ...body, lines: [...body.lines, line(soup, 733)] };
    const no = await fails(place(more), 409, 'ORDER_EXISTS');
    expect(no.details).toEqual({ orderId: body.id });
    expect(no.message).toContain('placed already, as #1');
    expect(await counts()).toEqual([1, 3, 2]);
  });
});

describe('when something changed meanwhile, nothing is placed', () => {
  it('the table was taken: which bill is there, and nothing is added to it', async () => {
    const there = await ok<Order>(
      api('POST', '/orders', staff, { locationId: loc, type: 'dine_in', tableId: tables[0]!.id }),
      201,
    );
    const body = draft();
    const no = await fails(place(body), 409, 'TABLE_OCCUPIED');
    expect(no.details).toEqual({ orderId: there.id });
    expect(await counts()).toEqual([1, 0, 0]);
    expect((await ok<Order>(api('GET', `/orders/${there.id}`, staff))).version).toBe(1);
    // The same draft at another table is placed, with the first number after the other bill's.
    expect(await ok(place({ ...body, tableId: tables[1]!.id }), 201)).toMatchObject({
      orderNumber: 2,
    });
  });

  it('two tablets take the same table at the same moment: one order, and the other hears whose', async () => {
    const answers = await Promise.all([draft(), draft(), draft()].map((b) => place(b)));
    const won = answers.filter((r) => r.statusCode === 201);
    expect(won).toHaveLength(1);
    for (const r of answers.filter((x) => x.statusCode !== 201))
      expect([r.statusCode, r.json().error.code, r.json().error.details]).toEqual([
        409,
        'TABLE_OCCUPIED',
        { orderId: won[0]!.json().id },
      ]);
    expect(await counts()).toEqual([1, 3, 2]);
  });

  it('sold out, a new price, and both named', async () => {
    const body = draft();
    await ok(
      api('PUT', `/locations/${loc}/items/${soup}/availability`, owner, { isAvailable: false }),
    );
    await ok(api('PATCH', `/menu-items/${beer}`, owner, { basePriceMinor: 650 }));
    const no = await fails(place(body), 409, 'MENU_CHANGED');
    expect(no.message).toBe('Sold out: Soup. New price: Beer $6.50 (was $5.99).');
    expect(no.details).toEqual({
      changes: [
        { lineId: body.lines[0]!.id, kind: 'sold_out', name: 'Soup', unitPriceMinor: null },
        { lineId: body.lines[2]!.id, kind: 'price', name: 'Beer', unitPriceMinor: 650 },
      ],
    });
    expect(await counts()).toEqual([0, 0, 0]);
    // The waiter takes the soup off and accepts the price: the same draft is placed.
    const now: PosMenu = await ok(api('GET', `/locations/${loc}/menu`, staff));
    const lines = [body.lines[1]!, { ...body.lines[2]!, unitPriceMinor: 650 }];
    await ok(place(draft({ id: body.id, lines }, now)), 201);
  });

  it('a new tax rate changes the total: the waiter sees it first', async () => {
    const body = draft();
    await ok(
      api('PATCH', `/tax-categories/${menu.taxCategories[0]!.id}`, owner, { ratePpm: 100_000 }),
    );
    const no = await fails(place(body), 409, 'MENU_CHANGED');
    expect(no.message).toMatch(/^The total is \$\d+\.\d\d now, not /);
    expect(no.details).toEqual({ changes: [] });
    expect(await counts()).toEqual([0, 0, 0]);
  });

  it('a table removed in HQ, another location’s table or customer, another organisation', async () => {
    await ok(api('PATCH', `/tables/${tables[1]!.id}`, owner, { isActive: false }));
    await fails(place(draft({ tableId: tables[1]!.id })), 404, 'NOT_FOUND');
    await fails(place(draft({ tableId: newId() })), 404, 'NOT_FOUND');
    await fails(place(draft({ customerId: newId() })), 404, 'NOT_FOUND');
    await fails(place(draft({ locationId: ORG_B.ids.location })), 404, 'NOT_FOUND');
    const theirs = await loginAs(ctx.app, ORG_B.ownerEmail);
    await fails(place(draft(), theirs), 404, 'NOT_FOUND');
    expect(await counts()).toEqual([0, 0, 0]);
  });

  it('somebody else’s order id says nothing about that order', async () => {
    const body = draft();
    await ok(place(body), 201);
    const theirs = await loginAs(ctx.app, ORG_B.ownerEmail);
    const asked = { ...body, locationId: ORG_B.ids.location, type: 'takeaway', tableId: null };
    const res = await place(asked as PlaceOrderInput, theirs);
    expect(res.statusCode).toBe(409);
    expect(res.body).not.toContain('#1');
    expect(res.json().error.details?.orderId).toBeUndefined();
  });

  it('a drawer from an earlier day stops it, like an order from the floor', async () => {
    const shift = await ok(
      api('POST', `/locations/${loc}/shifts`, owner, { openingFloatMinor: 10_000 }),
      201,
    );
    await owners.db
      .update(schema.shifts)
      .set({ openedAt: sql`opened_at - interval '30 hours'` })
      .where(eq(schema.shifts.id, shift.id));
    await fails(place(draft()), 409, 'OLD_SHIFT_OPEN');
    expect(await counts()).toEqual([0, 0, 0]);
  });
});

describe('with a discount', () => {
  const ten = () => ({
    discountId: regular.id,
    kind: 'percent' as const,
    value: 100_000,
  });

  it('within the staff limit it is part of the order, and the totals are the tablet’s', async () => {
    const body = draft({ lines: [line(soup, 733, { quantity: 3 })], discount: ten() });
    const order = await ok<Order>(place(body), 201);
    expect(order.discount).toMatchObject({
      name: 'Regular guest',
      discountId: regular.id,
      approvedByName: null,
      limit: { ppm: expect.any(Number) },
    });
    expect(order.discountMinor).toBe(220);
    expect(order.totalMinor).toBe(body.totalMinor);
    expect(await ok(place(body))).toEqual(order);
  });

  it('above it a manager’s PIN and a reason are needed; refused, nothing is placed', async () => {
    const typed = { discountId: null, kind: 'percent' as const, value: 300_000 };
    const approved = draft({ discount: { ...typed, reason: 'Long wait', approval } });
    const without = { ...approved, discount: { ...typed, reason: 'Long wait' } };
    await fails(place(without), 403, 'APPROVAL_REQUIRED');
    await fails(
      place({
        ...approved,
        discount: { ...typed, reason: 'x', approval: { ...approval, pin: '0000' } },
      }),
      403,
      'INVALID_PIN',
    );
    await fails(place({ ...approved, discount: { ...typed, approval } }), 400, 'REASON_REQUIRED');
    expect(await counts()).toEqual([0, 0, 0]);
    const order = await ok<Order>(place(approved), 201);
    expect(order.discount).toMatchObject({
      value: 300_000,
      reason: 'Long wait',
      approvedByName: expect.any(String),
      limit: null,
    });
    expect(order.totalMinor).toBe(approved.totalMinor);
    // A manager signed in needs no PIN, only the reason.
    const own = draft({
      tableId: tables[1]!.id,
      discount: { ...typed, reason: 'Regular', approval },
    });
    await ok(place({ ...own, discount: { ...typed, reason: 'Regular' } }, owner), 201);
  });

  it('one changed in HQ meanwhile is refused, and so is the order', async () => {
    const body = draft({ discount: ten() });
    await ok(
      api('PUT', `/discounts/${regular.id}`, owner, {
        name: 'Regular guest',
        kind: 'percent',
        value: 50_000,
        includesAlcohol: true,
        isActive: true,
      }),
    );
    await fails(place(body), 409, 'DISCOUNT_CHANGED');
    expect(await counts()).toEqual([0, 0, 0]);
  });
});

it('the routes for an order step by step still do what they did', async () => {
  const o = await ok<Order>(
    api('POST', '/orders', staff, {
      locationId: loc,
      type: 'dine_in',
      tableId: tables[0]!.id,
      covers: 3,
    }),
    201,
  );
  await ok(api('POST', `/orders/${o.id}/lines`, staff, { menuItemId: soup, quantity: 2 }), 201);
  await ok(api('POST', `/orders/${o.id}/lines`, staff, { menuItemId: beer }), 201);
  const sent = await ok<{ order: Order; ticketIds: string[] }>(
    api('POST', `/orders/${o.id}/send`, staff, {}),
  );
  expect(sent.ticketIds).toHaveLength(2);
  expect(sent.order).toMatchObject({ covers: 3, pendingCount: 0, version: 4 });
});
