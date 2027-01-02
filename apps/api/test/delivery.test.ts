import { schema } from '@tably/db/pg';
import {
  newId,
  type Delivery,
  type Floor,
  type KitchenBoard,
  type Order,
  type OrderAudit,
  type OrderList,
  type PlaceOrderInput,
  type Receipt,
  type SectionReport,
} from '@tably/domain';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, withTenant } from '../src/db';
import { anonymiseDeliveries, anonymiseEveryOrg } from '../src/online/retention';
import { bearer, createTestApp, loginAs, ORG_A, ORG_B, resetDatabase, STAFF_PIN } from './helpers';

// A delivery (docs/kitchen-terminal-plan.md, part 4): a takeaway that is brought to the guest.

let ctx: Awaited<ReturnType<typeof createTestApp>>;
const owners = createDb(process.env.DATABASE_OWNER_URL!);
/** What the job runs as: the app's role, which row-level security holds. */
const runtime = createDb(process.env.DATABASE_URL!);
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
  await owners.pool.end();
  await runtime.pool.end();
});

const { org, business: biz, location: loc } = ORG_A.ids;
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
  return r.json().error as { message: string };
}

const TO: Delivery = {
  name: 'Lucia Rossi',
  phone: '212 555 0100',
  address: '5 Bank Street\n2nd floor',
};
/** What must not be read anywhere but on the open order and its receipt. */
const PRIVATE = /212|555|0100|Bank Street|2nd floor/;
/** A record's text without its ids and times: their digits are random and sometimes hold "212" or "555". */
const withoutIds = (text: string) =>
  text.replace(
    /"[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}"|"\d{4}-\d\d-\d\dT[\d:.]+Z"/g,
    '"(left out)"',
  );

let owner: string;
let staff: string;
let soup: string;
let table: string;
let day: string;
let kds: string;

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const hq = (url: string, body: unknown) =>
    ok(api('POST', `/businesses/${biz}/${url}`, owner, body), 201);
  const tax = await hq('tax-categories', { name: 'Sales tax', ratePpm: 88_750 });
  const kitchen = await hq('stations', { name: 'Kitchen' });
  const food = await hq('menu-categories', { name: 'Food' });
  soup = (
    await hq('menu-items', {
      name: 'Soup',
      basePriceMinor: 733,
      taxCategoryId: tax.id,
      categoryId: food.id,
      stationId: kitchen.id,
    })
  ).id;
  table = (
    await ok(
      api('POST', `/locations/${loc}/tables`, owner, {
        name: '1',
        area: 'Main',
        seats: 4,
        posX: 20,
        posY: 20,
      }),
      201,
    )
  ).id;
  const login = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId: ORG_A.ids.staffMembership!, pin: STAFF_PIN },
  });
  staff = login.json().accessToken;
  const pairing = await ok<{ code: string }>(
    api('POST', '/devices/pairing-codes', owner, { locationId: loc, kind: 'kds', name: 'Kitchen' }),
    201,
  );
  const paired = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/devices/pair',
    payload: { code: pairing.code },
  });
  kds = paired.json().deviceToken;
});

/** Three soups: $21.99 and its tax, $23.94, whatever the type. */
const body = (over: Partial<PlaceOrderInput> = {}): PlaceOrderInput => ({
  id: newId(),
  locationId: loc,
  type: 'delivery',
  covers: 1,
  delivery: TO,
  lines: [{ id: newId(), menuItemId: soup, unitPriceMinor: 733, quantity: 3, note: 'For Lucia' }],
  totalMinor: 2_394,
  ...over,
});
const place = (b: PlaceOrderInput, token = staff) => api('POST', '/orders/place', token, b);
const board = async () => {
  const res = await ctx.app.inject({
    method: 'GET',
    url: '/api/v1/kds/board',
    headers: { 'x-device-token': kds },
  });
  expect(res.statusCode, res.body).toBe(200);
  return { raw: res.body, ...(res.json() as KitchenBoard) };
};
async function pay(order: Order) {
  await ok(
    api('POST', `/orders/${order.id}/payments`, staff, {
      method: 'card',
      amountMinor: order.totalMinor,
      reference: 'A1',
    }),
    201,
  );
  day = (await owners.db.select().from(schema.orders).where(eq(schema.orders.id, order.id)))[0]!
    .tradingDay;
}

describe('a delivery', () => {
  it('works like a takeaway: no table, the same prices and tax, paid on the till', async () => {
    const order = await ok<Order>(place(body()), 201);
    expect(order).toMatchObject({
      type: 'delivery',
      tableId: null,
      tableName: null,
      status: 'open',
      subtotalMinor: 2_199,
      totalMinor: 2_394,
      pendingCount: 0,
      delivery: TO,
    });
    const takeaway = await ok<Order>(place(body({ type: 'takeaway', delivery: null })), 201);
    expect([takeaway.totalMinor, takeaway.delivery]).toEqual([2_394, null]);
    await pay(order);
    const [sale] = await owners.db
      .select()
      .from(schema.journalEntries)
      .where(eq(schema.journalEntries.sourceId, order.id));
    expect(sale).toBeDefined();
    expect(JSON.stringify(sale)).not.toMatch(/Lucia|Bank Street/);
  });

  it('needs to know where it goes, and has no table; other orders go nowhere', async () => {
    await fails(place(body({ delivery: null })), 400, 'DELIVERY_DETAILS_REQUIRED');
    await fails(place(body({ tableId: table })), 400, 'INVALID_ORDER');
    await fails(place(body({ type: 'takeaway' })), 400, 'NOT_A_DELIVERY');
    await fails(place(body({ type: 'dine_in', tableId: table })), 400, 'NOT_A_DELIVERY');
    for (const wrong of [{ name: ' ' }, { phone: '12' }, { address: '' }])
      await fails(place(body({ delivery: { ...TO, ...wrong } })), 400, 'VALIDATION_ERROR');
    // Only placed in one go, with its details: never opened empty.
    const opened = { locationId: loc, type: 'delivery', covers: 1 };
    await fails(api('POST', '/orders', staff, opened), 400, 'VALIDATION_ERROR');
    const [n] = await owners.db.select({ n: sql<number>`count(*)::int` }).from(schema.orders);
    expect(n!.n).toBe(0);
  });

  it('sent twice it is one order; to another address it is not the same order', async () => {
    const b = body();
    const [first, again] = await Promise.all([place(b), place(b)]);
    expect([first.statusCode, again.statusCode].sort()).toEqual([200, 201]);
    expect(first.json()).toEqual(again.json());
    await fails(
      place({ ...b, delivery: { ...TO, address: '6 Bank Street' } }),
      409,
      'ORDER_EXISTS',
    );
    expect((await board()).tickets).toHaveLength(1);
  });

  it('a wrong address is corrected on the open order, with its version, on a delivery only', async () => {
    const order = await ok<Order>(place(body()), 201);
    const url = `/orders/${order.id}`;
    const delivery = { ...TO, address: '7 Bank Street' };
    const changed = await ok<Order>(api('PATCH', url, staff, { version: order.version, delivery }));
    expect(changed).toMatchObject({ delivery, version: order.version + 1, totalMinor: 2_394 });
    await fails(
      api('PATCH', url, staff, { version: order.version, delivery: TO }),
      409,
      'VERSION_CONFLICT',
    );
    await fails(
      api('PATCH', url, staff, { version: changed.version, delivery: { ...TO, phone: '' } }),
      400,
      'VALIDATION_ERROR',
    );
    // A change of something else leaves it.
    const noted = await ok<Order>(
      api('PATCH', url, staff, { version: changed.version, note: 'Ring twice' }),
    );
    expect(noted.delivery).toEqual(delivery);

    const takeaway = await ok<Order>(place(body({ type: 'takeaway', delivery: null })), 201);
    await fails(
      api('PATCH', `/orders/${takeaway.id}`, staff, { version: takeaway.version, delivery: TO }),
      400,
      'NOT_A_DELIVERY',
    );
    const theirs = await loginAs(ctx.app, ORG_B.ownerEmail);
    await fails(
      api('PATCH', url, theirs, { version: noted.version, delivery: TO }),
      404,
      'NOT_FOUND',
    );
    expect((await api('GET', url, theirs)).statusCode).toBe(404);
  });

  it('never gets a table by moving it', async () => {
    const order = await ok<Order>(place(body()), 201);
    await fails(
      api('POST', `/orders/${order.id}/move`, staff, {
        id: newId(),
        tableId: table,
        version: order.version,
      }),
      409,
      'NOT_AT_A_TABLE',
    );
  });
});

describe('who sees where it goes', () => {
  it('the kitchen sees Delivery and the first name only, and no screen of HQ the address', async () => {
    const order = await ok<Order>(place(body()), 201);
    const { raw, tickets } = await board();
    expect(tickets).toMatchObject([
      { orderType: 'delivery', tableName: null, deliveryName: 'Lucia' },
    ]);
    expect(raw).not.toMatch(/Rossi/);
    expect(withoutIds(raw)).not.toMatch(/Bank Street|2nd floor|555/);

    const hq = [
      `/locations/${loc}/kitchen-board`,
      `/locations/${loc}/live-floor`,
      `/businesses/${biz}/orders?from=2020-01-01&to=2020-01-02`,
      `/orders/${order.id}/details`,
    ];
    for (const url of hq) {
      const res = await api('GET', url, owner);
      if (res.statusCode === 200)
        expect(res.body, url).not.toMatch(/Bank Street|2nd floor|212 555/);
    }
    expect((await api('GET', hq[0]!, owner)).statusCode).toBe(200);
    expect((await api('GET', hq[1]!, owner)).statusCode).toBe(200);
    expect((await api('GET', hq[3]!, owner)).statusCode).toBe(200);
  });

  it('lists on the till carry the name; the open order and the receipt carry all of it', async () => {
    const order = await ok<Order>(place(body()), 201);
    const floor = await ok<Floor>(api('GET', `/locations/${loc}/floor`, staff));
    const named = { name: 'Lucia Rossi', phone: '', address: '' };
    expect(floor.takeaways.map((o) => [o.type, o.delivery])).toEqual([['delivery', named]]);
    expect((await ok<Order>(api('GET', `/orders/${order.id}`, staff))).delivery).toEqual(TO);

    await pay(order);
    const closed = await ok<{ orders: Order[] }>(
      api('GET', `/locations/${loc}/orders?day=${day}`, staff),
    );
    expect(closed.orders.map((o) => o.delivery)).toEqual([named]);
    const receipt = await ok<Receipt>(api('GET', `/orders/${order.id}/receipt`, staff));
    expect(receipt).toMatchObject({ orderType: 'delivery', tableName: null, delivery: TO });
  });
});

describe('reports know three types', () => {
  it('a delivery is a section of its own, never dine-in or takeaway, and the totals still add up', async () => {
    await pay(await ok<Order>(place(body()), 201));
    await pay(await ok<Order>(place(body({ type: 'takeaway', delivery: null })), 201));
    await pay(
      await ok<Order>(place(body({ type: 'dine_in', tableId: table, delivery: null })), 201),
    );
    const report = await ok<SectionReport>(
      api('GET', `/businesses/${biz}/sales-sections?from=${day}&to=${day}`, owner),
    );
    expect(report.sections.map((s) => [s.kind, s.netMinor])).toEqual(
      expect.arrayContaining([
        ['area', 2_199],
        ['takeaway', 2_199],
        ['delivery', 2_199],
      ]),
    );
    expect(report.sections).toHaveLength(3);
    expect(report.netMinor).toBe(3 * 2_199);
    const sales = await ok(
      api('GET', `/businesses/${biz}/sales-summary?from=${day}&to=${day}`, owner),
    );
    expect(sales).toMatchObject({ matchesLedger: true, current: { netMinor: 3 * 2_199 } });
    // Sold by the venue, not by the online shop.
    expect(
      sales.current.byChannel.map((c: { channel: string; netMinor: number }) => [
        c.channel,
        c.netMinor,
      ]),
    ).toEqual(expect.arrayContaining([['venue', 3 * 2_199]]));

    const list = (type: string) =>
      ok<OrderList>(api('GET', `/businesses/${biz}/orders?from=${day}&to=${day}${type}`, owner));
    expect((await list('')).rows.map((o) => o.type).sort()).toEqual([
      'delivery',
      'dine_in',
      'takeaway',
    ]);
    const raw = await list('&type=delivery');
    expect(raw.rows.map((o) => [o.type, o.tableName])).toEqual([['delivery', null]]);
    expect(JSON.stringify(raw)).not.toMatch(/Lucia|Bank Street/);
  });

  it('a void on one is listed without its address', async () => {
    const order = await ok<Order>(place(body()), 201);
    await ok(
      api('POST', `/orders/${order.id}/lines/${order.lines[0]!.id}/void`, owner, {
        version: order.version,
        reason: 'Spilled',
      }),
    );
    const inbox = await ok<OrderAudit>(api('GET', `/businesses/${biz}/order-audit`, owner));
    expect(JSON.stringify(inbox)).toContain('Spilled');
    expect(JSON.stringify(inbox)).not.toMatch(/Bank Street|212 555/);
  });
});

describe('after 90 days', () => {
  const later = new Date(Date.now() + 91 * 86_400_000);

  it('the details and the notes are deleted; the sale, its lines and the books stay', async () => {
    const order = await ok<Order>(place(body()), 201);
    await ok(
      api('PATCH', `/orders/${order.id}`, staff, { version: order.version, note: 'Ring twice' }),
    );
    await pay(order);
    const takeaway = await ok<Order>(place(body({ type: 'takeaway', delivery: null })), 201);
    const books = () =>
      owners.db.select().from(schema.journalLines).orderBy(schema.journalLines.id);
    const posted = await books();

    expect(await anonymiseEveryOrg(runtime.db, new Date())).toEqual({ anonymised: 0 });
    expect((await ok<Order>(api('GET', `/orders/${order.id}`, staff))).delivery).toEqual(TO);
    expect(await anonymiseEveryOrg(runtime.db, later)).toEqual({ anonymised: 1 });
    expect(await anonymiseEveryOrg(runtime.db, later)).toEqual({ anonymised: 0 });

    const after = await ok<Order>(api('GET', `/orders/${order.id}`, staff));
    expect(after).toMatchObject({
      type: 'delivery',
      delivery: null,
      note: null,
      status: 'paid',
      totalMinor: 2_394,
      lines: [{ name: 'Soup', quantity: 3, note: null }],
    });
    expect(await books()).toEqual(posted);
    // The receipt says what it was, without the guest.
    expect(await ok<Receipt>(api('GET', `/orders/${order.id}/receipt`, staff))).toMatchObject({
      orderType: 'delivery',
      delivery: null,
      totalMinor: 2_394,
    });
    // Notes of other orders are not a guest's: they stay.
    const other = await ok<Order>(api('GET', `/orders/${takeaway.id}`, staff));
    expect(other.lines[0]!.note).toBe('For Lucia');
  });

  it('also on a Relay’s events that were set aside, and only what is due', async () => {
    const order = await ok<Order>(place(body()), 201);
    const old = new Date(Date.now() - 91 * 86_400_000).toISOString();
    const state = (openedAt: string) => ({ ...order, id: newId(), openedAt, note: 'Ring twice' });
    const hold = async (seq: number, payload: Record<string, unknown>) => {
      const [row] = await owners.db
        .insert(schema.syncQuarantine)
        .values({
          orgId: org,
          locationId: loc,
          deviceId: ORG_A.ids.device,
          seq,
          type: 'order.sent',
          occurredAt: new Date(old),
          aggregateId: order.id,
          payload,
          reasonCode: 'TEST',
          reason: 'Set aside by the test',
        })
        .returning({ id: schema.syncQuarantine.id });
      return row!.id;
    };
    const due = await hold(1, { order: state(old), tickets: [] });
    const both = await hold(2, { order: state(old), other: state(old) });
    const fresh = await hold(3, { order: state(order.openedAt), tickets: [] });
    expect(await anonymiseEveryOrg(runtime.db)).toEqual({ anonymised: 0 });
    const held = async (id: string) =>
      (
        await owners.db.select().from(schema.syncQuarantine).where(eq(schema.syncQuarantine.id, id))
      )[0]!.payload as Record<'order' | 'other', Order>;
    for (const o of [(await held(due)).order, (await held(both)).order, (await held(both)).other]) {
      expect(o).toMatchObject({ delivery: null, note: null, lines: [{ note: null, quantity: 3 }] });
      expect(withoutIds(JSON.stringify(o))).not.toMatch(PRIVATE);
    }
    expect((await held(fresh)).order.delivery).toEqual(TO);
  });

  it('another organisation’s deliveries are its own', async () => {
    const order = await ok<Order>(place(body()), 201);
    const touched = await withTenant(runtime.db, ORG_B.ids.org, (tx) =>
      anonymiseDeliveries(tx, later),
    );
    expect(touched).toBe(0);
    expect((await ok<Order>(api('GET', `/orders/${order.id}`, staff))).delivery).toEqual(TO);
  });
});
