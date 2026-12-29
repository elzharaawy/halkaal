import { schema } from '@tably/db/pg';
import {
  newId,
  type DiscountsReport,
  type KitchenBoard,
  type KitchenReport,
  type LiveFloor,
  type Order,
  type OrderDetails,
  type OrderList,
  type Receipt,
  type SalesReport,
} from '@tably/domain';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../src/db';
import { reconcileSales } from '../src/stock/reconcile-job';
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

// Phase 10 part 2: moving a table, joining bills, moving items, handing over, protected bills and COPY, in the cloud.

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
const SAM = ORG_A.ids.staffMembership;
const PIN_TWO = '8642';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const api = (method: Method, url: string, token: string, body?: unknown) =>
  ctx.app.inject({ method, url: `/api/v1${url}`, headers: bearer(token), payload: body as never });
async function ok<T = { id: string }>(res: ReturnType<typeof api>, status = 200): Promise<T> {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  return r.json() as T;
}
async function fails(res: ReturnType<typeof api>, status: number, code: string) {
  const r = await res;
  expect([r.statusCode, r.json().error?.code], r.body).toEqual([status, code]);
  return r.json().error as { message: string; details?: Record<string, unknown> };
}
const signIn = async (membershipId: string, pin: string) => {
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId, pin },
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().accessToken as string;
};

let owner: string;
/** Sam and Nora are waiters, Mia is the manager. */
let sam: string;
let nora: string;
let noraId: string;
let mia: string;
let burger: string;
let beer: string;
let soup: string;
let kds: string;
let tables: string[];
let tenPercent: string;

const hq = <T = { id: string }>(url: string, body: unknown, status = 201) =>
  ok<T>(api('POST', url, owner, body), status);

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const tax = await hq(`/businesses/${biz}/tax-categories`, { name: 'Sales tax', ratePpm: 88_750 });
  const cat = await hq(`/businesses/${biz}/menu-categories`, { name: 'All' });
  const grill = await hq(`/businesses/${biz}/stations`, { name: 'Grill' });
  const bar = await hq(`/businesses/${biz}/stations`, { name: 'Bar' });
  const item = async (name: string, basePriceMinor: number, stationId: string) =>
    (
      await hq(`/businesses/${biz}/menu-items`, {
        categoryId: cat.id,
        taxCategoryId: tax.id,
        name,
        basePriceMinor,
        stationId,
      })
    ).id;
  burger = await item('Burger', 1_250, grill.id);
  soup = await item('Soup', 799, grill.id);
  beer = await item('Beer', 533, bar.id);
  tables = [];
  for (const [name, area] of [
    ['1', 'Main'],
    ['2', 'Main'],
    ['3', 'Patio'],
    ['4', 'Patio'],
  ])
    tables.push((await hq(`/locations/${loc}/tables`, { name, area })).id);
  tenPercent = (
    await hq(`/businesses/${biz}/discounts`, { name: 'Regular', kind: 'percent', value: 100_000 })
  ).id;
  await hq('/staff', { displayName: 'Nora', roleKey: 'staff', locationId: loc, pin: PIN_TWO });
  const [n] = await owners.db
    .select({ id: schema.memberships.id })
    .from(schema.memberships)
    .innerJoin(schema.users, eq(schema.users.id, schema.memberships.userId))
    .where(eq(schema.users.displayName, 'Nora'));
  noraId = n!.id;
  sam = await signIn(SAM, STAFF_PIN);
  nora = await signIn(noraId, PIN_TWO);
  mia = await signIn(ORG_A.manager!.membershipId, MANAGER_PIN);
  const { code } = await hq<{ code: string }>('/devices/pairing-codes', {
    locationId: loc,
    kind: 'kds',
    name: 'Pass',
  });
  kds = (
    await ok<{ deviceToken: string }>(
      ctx.app.inject({ method: 'POST', url: '/api/v1/devices/pair', payload: { code } }),
    )
  ).deviceToken;
});

const seat = (table: number, token = sam, covers = 2) =>
  ok<Order>(
    api('POST', '/orders', token, {
      locationId: loc,
      type: 'dine_in',
      tableId: tables[table - 1],
      covers,
    }),
    201,
  );
const add = (
  o: { id: string },
  menuItemId: string,
  quantity = 1,
  extra: object = {},
  token = sam,
) =>
  ok<Order>(api('POST', `/orders/${o.id}/lines`, token, { menuItemId, quantity, ...extra }), 201);
const send = async (o: { id: string }, token = sam) =>
  (await ok<{ order: Order }>(api('POST', `/orders/${o.id}/send`, token, {}))).order;
const read = (o: { id: string }) => ok<Order>(api('GET', `/orders/${o.id}`, sam));
/** A bill at a table with these items, all sent. */
async function bill(table: number, items: [string, number][], token = sam) {
  const o = await seat(table, token);
  for (const [id, quantity] of items) await add(o, id, quantity, {}, token);
  return send(o, token);
}
const tenOff = (o: { id: string }, extra: object = {}) =>
  ok<Order>(
    api('POST', `/orders/${o.id}/discount`, sam, {
      discountId: tenPercent,
      kind: 'percent',
      value: 100_000,
      ...extra,
    }),
  );
const pay = (o: Order, token = sam, amountMinor = o.balanceMinor) =>
  api('POST', `/orders/${o.id}/payments`, token, { method: 'card', amountMinor });
const merge = (from: Order, into: Order, token = sam, id = newId()) =>
  api('POST', `/orders/${from.id}/merge`, token, {
    id,
    toOrderId: into.id,
    version: from.version,
    toVersion: into.version,
  });
type Both = { from: Order; to: Order };
const moveItems = (from: Order, body: object, token = sam) =>
  api('POST', `/orders/${from.id}/move-items`, token, {
    id: newId(),
    version: from.version,
    ...body,
  });
const lineOf = (o: Order, name: string) => o.lines.find((l) => l.name === name)!;
const moves = () => owners.db.select().from(schema.orderMoves);
const protect = (on = true) =>
  ok(api('PATCH', `/locations/${loc}`, owner, { protectWaiterBills: on }));
const board = async () => {
  const res = await ctx.app.inject({
    method: 'GET',
    url: '/api/v1/kds/board',
    headers: { 'x-device-token': kds },
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as KitchenBoard;
};
/** What must not change by moving anything: the books, the stock, the payments. */
const books = async () => {
  const count = async (t: string) =>
    Number(
      ((await owners.db.execute(sql.raw(`select count(*) n from ${t}`))).rows[0] as { n: string })
        .n,
    );
  return [
    await count('journal_entries'),
    await count('stock_movements'),
    await count('payments'),
    await count('stock_deduction_issues'),
  ];
};
const sums = (...os: Order[]) => ({
  net: os.reduce((n, o) => n + o.subtotalMinor, 0),
  off: os.reduce((n, o) => n + (o.discountMinor ?? 0), 0),
  tax: os.reduce((n, o) => n + o.taxMinor, 0),
  total: os.reduce((n, o) => n + o.totalMinor, 0),
});

// ─── money ──────────────────────────────────────────────────────────────────

describe('joining two bills', () => {
  it('has every item once and comes to both bills added up; the kitchen, books and stock see no new order', async () => {
    const a = await tenOff(
      await bill(1, [
        [burger, 3],
        [beer, 1],
      ]),
    );
    await tenOff(await bill(3, [[soup, 1]]));
    const b = await read(
      (
        await ok<{ tables: { id: string; order: { id: string } }[] }>(
          api('GET', `/locations/${loc}/floor`, sam),
        )
      ).tables.find((t) => t.id === tables[2])!.order,
    );
    const before = { books: await books(), board: await board() };

    const joined = await ok<Order>(merge(a, b));
    expect(sums(joined)).toEqual(sums(a, b));
    expect(joined).toMatchObject({
      id: b.id,
      orderNumber: b.orderNumber,
      tableId: tables[2],
      covers: 4,
      openedByName: ORG_A.staffName,
      version: b.version + 1,
    });
    expect(joined.lines.map((l) => l.id).sort()).toEqual(
      [...a.lines, ...b.lines].map((l) => l.id).sort(),
    );
    expect(await books()).toEqual(before.books);

    const after = await board();
    expect(after.tickets.map((t) => t.id).sort()).toEqual(
      before.board.tickets.map((t) => t.id).sort(),
    );
    expect(new Set(after.tickets.map((t) => [t.tableName, t.orderNumber].join()))).toEqual(
      new Set([`3,${b.orderNumber}`]),
    );
    // The bill that went: no items, no table on the floor, and it says where it is.
    const gone = await read(a);
    expect(gone).toMatchObject({
      status: 'void',
      lines: [],
      totalMinor: 0,
      mergedInto: { orderId: b.id, orderNumber: b.orderNumber },
    });
    const late = await fails(
      api('POST', `/orders/${a.id}/lines`, sam, { menuItemId: beer }),
      409,
      'ORDER_CLOSED',
    );
    expect(late.message).toContain(`#${b.orderNumber}`);
    await seat(1);

    // Paid: one sale of both, and the discount report has both discounts.
    await ok(pay(joined), 201);
    const [day] = await owners.db.select({ day: schema.orders.tradingDay }).from(schema.orders);
    const range = `from=${day!.day}&to=${day!.day}`;
    const report = await ok<SalesReport>(
      api('GET', `/businesses/${biz}/sales-summary?${range}`, owner),
    );
    expect(report.current).toMatchObject({
      netMinor: joined.subtotalMinor,
      taxMinor: joined.taxMinor,
      totals: { orders: 1 },
    });
    expect(report.matchesLedger).toBe(true);
    const given = await ok<DiscountsReport>(
      api('GET', `/businesses/${biz}/discounts-given?${range}`, owner),
    );
    expect(given).toMatchObject({
      givenMinor: joined.discountMinor,
      amountMinor: joined.discountMinor,
      ledgerMinor: joined.discountMinor,
      bills: 1,
    });
    expect(given.rows).toHaveLength(2);
    expect(await owners.db.transaction((tx) => reconcileSales(tx as never, biz))).toEqual([]);
  });

  it('is refused with a payment or a split on either bill, and changes nothing', async () => {
    const a = await bill(1, [[burger, 2]]);
    const b = await bill(2, [[burger, 2]]);
    await ok(pay(b, sam, 500), 201);
    const paid = await read(b);
    for (const res of [merge(a, paid), merge(paid, a)]) {
      const e = await fails(res, 409, 'HAS_PAYMENTS');
      expect(e.message).toContain(`#${b.orderNumber}`);
    }
    const c = await bill(3, [[burger, 2]]);
    const split = await ok<Order>(api('PATCH', `/orders/${c.id}`, sam, { split: true }));
    expect(split.splitAt).toEqual(expect.any(String));
    await fails(merge(a, split), 409, 'BILL_IS_SPLIT');
    await fails(merge(split, a), 409, 'BILL_IS_SPLIT');
    await fails(
      moveItems(a, {
        lines: [{ lineId: a.lines[0]!.id, quantity: 1 }],
        toOrderId: split.id,
        toVersion: split.version,
      }),
      409,
      'BILL_IS_SPLIT',
    );
    expect(await moves()).toEqual([]);
    expect(await read(a)).toEqual(a);
    const whole = await ok<Order>(api('PATCH', `/orders/${c.id}`, sam, { split: false }));
    await ok(merge(a, whole));
    await fails(merge(whole, whole), 400, 'SAME_BILL');
  });
});

describe('moving items', () => {
  it('part of a quantity to a free table is a new bill; both come to what the one did', async () => {
    const a = await tenOff(
      await bill(1, [
        [burger, 3],
        [beer, 2],
      ]),
    );
    const line = lineOf(a, 'Burger');
    const before = { books: await books(), board: await board() };
    const { from, to } = await ok<Both>(
      moveItems(a, { lines: [{ lineId: line.id, quantity: 2 }], tableId: tables[2], covers: 1 }),
    );
    expect(from.subtotalMinor + to.subtotalMinor).toBe(a.subtotalMinor);
    expect(from.discountMinor! + to.discountMinor!).toBe(a.discountMinor);
    expect(from.lines.map((l) => [l.name, l.quantity])).toEqual([
      ['Burger', 1],
      ['Beer', 2],
    ]);
    expect(to.lines.map((l) => [l.name, l.quantity, l.status])).toEqual([['Burger', 2, 'sent']]);
    expect(to).toMatchObject({ tableId: tables[2], covers: 1, version: 1, status: 'open' });
    expect(to.orderNumber).toBeGreaterThan(a.orderNumber);
    expect(from.covers).toBe(1);
    expect(await books()).toEqual(before.books);

    // The kitchen: the same food, now two tickets sent at the same time, one for each table.
    const after = await board();
    const portions = (b: KitchenBoard) =>
      b.tickets.flatMap((t) => t.lines.map((l) => l.quantity)).reduce((x, y) => x + y, 0);
    expect(portions(after)).toBe(portions(before.board));
    const burgers = after.tickets.filter((t) => t.lines.some((l) => l.name === 'Burger'));
    expect(burgers.map((t) => [t.tableName, t.lines[0]!.quantity]).sort()).toEqual([
      ['1', 1],
      ['3', 2],
    ]);
    expect(new Set(burgers.map((t) => t.sentAt)).size).toBe(1);

    // Moved back: the same bill as before, to the cent.
    const back = await ok<Order>(merge(to, from));
    expect(sums(back)).toMatchObject({ net: a.subtotalMinor, off: a.discountMinor });
  });

  it('a ticket cut in two counts once in the kitchen’s times', async () => {
    const a = await bill(1, [
      [burger, 2],
      [beer, 1],
    ]);
    const b = await bill(2, [[soup, 1]]);
    const { from, to } = await ok<Both>(
      moveItems(a, {
        lines: [{ lineId: lineOf(a, 'Burger').id, quantity: 1 }],
        toOrderId: b.id,
        toVersion: b.version,
      }),
    );
    expect(to.lines.map((l) => l.name).sort()).toEqual(['Burger', 'Soup']);
    const { tickets } = await board();
    expect(tickets).toHaveLength(4);
    for (const t of tickets)
      expect(
        (
          await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/kds/tickets/${t.id}/bump`,
            headers: { 'x-device-token': kds },
          })
        ).statusCode,
      ).toBe(200);
    expect((await board()).doneToday).toBe(3);
    const report = await ok<KitchenReport>(
      api('GET', `/businesses/${biz}/kitchen-times?from=${a.tradingDay}&to=${a.tradingDay}`, owner),
    );
    expect(report.all.tickets).toBe(3);
    expect(from.id).toBe(a.id);
  });

  it('refuses the whole bill, too many, an occupied table and a bill with a payment', async () => {
    const a = await bill(1, [[burger, 2]]);
    const b = await bill(2, [[soup, 1]]);
    const lineId = a.lines[0]!.id;
    const one = [{ lineId, quantity: 1 }];
    await fails(
      moveItems(a, { lines: [{ lineId, quantity: 2 }], tableId: tables[2] }),
      409,
      'WHOLE_BILL',
    );
    await fails(
      moveItems(a, { lines: [{ lineId, quantity: 3 }], tableId: tables[2] }),
      409,
      'TOO_MANY',
    );
    const there = await fails(
      moveItems(a, { lines: one, tableId: tables[1] }),
      409,
      'TABLE_OCCUPIED',
    );
    expect(there.details).toEqual({ orderId: b.id });
    // Exactly one of a table and a bill.
    expect((await moveItems(a, { lines: one })).statusCode).toBe(400);
    await ok(pay(a, sam, 100), 201);
    await fails(moveItems(await read(a), { lines: one, tableId: tables[2] }), 409, 'HAS_PAYMENTS');
    expect(await moves()).toEqual([]);
  });
});

// ─── move a table ───────────────────────────────────────────────────────────

describe('moving a table', () => {
  it('takes the bill, paid part and all; the kitchen shows the new table and who did it is kept', async () => {
    const a = await bill(1, [[burger, 2]]);
    await ok(pay(a, sam, 100), 201);
    const now = await read(a);
    const id = newId();
    const moved = await ok<Order>(
      api('POST', `/orders/${a.id}/move`, nora, { id, tableId: tables[2], version: now.version }),
    );
    expect(moved).toMatchObject({ tableName: '3', totalMinor: a.totalMinor, paidMinor: 100 });
    expect((await board()).tickets.map((t) => t.tableName)).toEqual(['3']);
    expect(await moves()).toMatchObject([
      {
        id,
        kind: 'table',
        orderId: a.id,
        fromTableName: '1',
        toTableName: '3',
        byMembershipId: noraId,
        byName: 'Nora',
      },
    ]);
    const details = await ok<OrderDetails>(api('GET', `/orders/${a.id}/details`, owner));
    expect(details.timeline.find((e) => e.kind === 'moved')).toMatchObject({
      title: 'Moved to table 3',
      detail: 'From table 1 · Nora',
    });
    expect(details.staff).toContainEqual({ name: 'Nora', did: ['Moved the table'] });
  });

  it('two tablets take the same free table: one gets it, the other is told', async () => {
    const [a, b] = [await bill(1, [[burger, 1]]), await bill(2, [[soup, 1]])];
    const move = (o: Order, token: string) =>
      api('POST', `/orders/${o.id}/move`, token, {
        id: newId(),
        tableId: tables[2],
        version: o.version,
      });
    const res = await Promise.all([move(a, sam), move(b, nora)]);
    expect(res.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(res.find((r) => r.statusCode === 409)!.json().error.code).toBe('TABLE_OCCUPIED');
    expect(await moves()).toHaveLength(1);
  });
});

// ─── twice, and two tablets at once ─────────────────────────────────────────

describe('sent twice or at the same time', () => {
  it('the same action again answers what it did and does nothing; other content is refused', async () => {
    const a = await bill(1, [[burger, 3]]);
    const b = await bill(2, [[soup, 1]]);
    const id = newId();
    const body = {
      id,
      lines: [{ lineId: a.lines[0]!.id, quantity: 1 }],
      toOrderId: b.id,
      toVersion: b.version,
    };
    const first = await ok<Both>(moveItems(a, body));
    expect(await ok<Both>(moveItems(a, body))).toEqual(first);
    await fails(
      moveItems(a, { ...body, lines: [{ lineId: a.lines[0]!.id, quantity: 2 }] }),
      409,
      'MOVE_EXISTS',
    );
    const mergeId = newId();
    const joined = await ok<Order>(merge(first.from, first.to, sam, mergeId));
    expect(await ok<Order>(merge(first.from, first.to, sam, mergeId))).toEqual(joined);
    // Also at the same moment.
    const c = await bill(3, [[burger, 2]]);
    const twice = {
      id: newId(),
      lines: [{ lineId: c.lines[0]!.id, quantity: 1 }],
      tableId: tables[3],
    };
    const res = await Promise.all([moveItems(c, twice), moveItems(c, twice), moveItems(c, twice)]);
    expect(res.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    expect(new Set(res.map((r) => (r.json() as Both).to.id)).size).toBe(1);
    expect(await moves()).toHaveLength(3);
    const left = await read(c);
    expect(left.lines.map((l) => l.quantity)).toEqual([1]);
  });

  it('two tablets at once never lose or double an item, whatever they do', async () => {
    for (let round = 0; round < 6; round++) {
      await owners.db.update(schema.orders).set({ status: 'void', closedAt: new Date() });
      const a = await bill(1, [
        [burger, 4],
        [beer, 2],
      ]);
      const b = await bill(2, [[soup, 3]]);
      const some = (o: Order, to: Order) =>
        moveItems(o, {
          lines: [{ lineId: o.lines[0]!.id, quantity: 1 }],
          toOrderId: to.id,
          toVersion: to.version,
        });
      const res = await Promise.all([
        merge(a, b),
        merge(b, a, nora),
        some(a, b),
        some(b, a),
        moveItems(
          a,
          { lines: [{ lineId: a.lines[1]!.id, quantity: 1 }], tableId: tables[2] },
          nora,
        ),
        api('POST', `/orders/${a.id}/lines`, sam, { menuItemId: beer, version: a.version }),
        pay(b, nora),
      ]);
      const done = res.filter((r) => r.statusCode < 300).length;
      expect(done, res.map((r) => r.body).join('\n')).toBeGreaterThanOrEqual(1);
      expect(res.every((r) => r.statusCode < 300 || r.statusCode === 409)).toBe(true);
      const lines = await owners.db
        .select({ name: schema.orderLines.name, quantity: schema.orderLines.quantity })
        .from(schema.orderLines)
        .innerJoin(schema.orders, eq(schema.orders.id, schema.orderLines.orderId))
        .where(inArray(schema.orders.status, ['open', 'paid']));
      const count = (name: string) =>
        lines.filter((l) => l.name === name).reduce((n, l) => n + l.quantity, 0);
      const added = res[5]!.statusCode === 201 ? 1 : 0;
      expect([count('Burger'), count('Soup'), count('Beer')]).toEqual([4, 3, 2 + added]);
    }
  });

  it('a bill somebody changed meanwhile is not joined on what was on the screen', async () => {
    const [a, b] = [await bill(1, [[burger, 1]]), await bill(2, [[soup, 1]])];
    await add(b, beer);
    await fails(merge(a, b), 409, 'VERSION_CONFLICT');
    expect((await read(a)).status).toBe('open');
  });
});

// ─── hand over ──────────────────────────────────────────────────────────────

describe('handing over', () => {
  it('shows the new waiter; reports keep who opened it and who took each payment', async () => {
    const a = await bill(1, [[burger, 2]]);
    const handed = await ok<Order>(
      api('POST', `/orders/${a.id}/hand-over`, sam, {
        id: newId(),
        version: a.version,
        membershipId: noraId,
      }),
    );
    expect(handed).toMatchObject({
      serverName: 'Nora',
      serverMembershipId: noraId,
      openedByName: ORG_A.staffName,
    });
    expect((await board()).tickets[0]!.serverName).toBe('Nora');
    const floor = await ok<LiveFloor>(api('GET', `/locations/${loc}/live-floor`, owner));
    expect(JSON.stringify(floor.tables.find((t) => t.id === tables[0]))).toContain('Nora');
    const till = await ok<{ tables: { id: string; order: { serverMembershipId: string } }[] }>(
      api('GET', `/locations/${loc}/floor`, sam),
    );
    expect(till.tables.find((t) => t.id === tables[0])!.order.serverMembershipId).toBe(noraId);

    await ok(pay(handed, mia), 201);
    const receipt = await ok<Receipt>(api('GET', `/orders/${a.id}/receipt`, sam));
    expect(receipt.serverName).toBe('Nora');
    const staff = await ok<{ staff: { name: string; netMinor: number }[] }>(
      api('GET', `/businesses/${biz}/sales-staff?from=${a.tradingDay}&to=${a.tradingDay}`, owner),
    );
    const text = JSON.stringify(staff);
    expect(text).toContain(ORG_A.staffName);
    expect(text).not.toContain('Nora');
    const details = await ok<OrderDetails>(api('GET', `/orders/${a.id}/details`, owner));
    expect(details.timeline.find((e) => e.kind === 'handed_over')).toMatchObject({
      title: 'Handed over to Nora',
      detail: `From ${ORG_A.staffName} · by ${ORG_A.staffName}`,
    });
    expect(details).toMatchObject({ openedByName: ORG_A.staffName, serverName: 'Nora' });
    const [p] = await owners.db.select().from(schema.payments);
    expect(p!.takenByName).toBe(ORG_A.manager!.name);
  });

  it('goes only to somebody who takes orders here', async () => {
    const a = await bill(1, [[burger, 1]]);
    const to = (membershipId: string) =>
      api('POST', `/orders/${a.id}/hand-over`, sam, {
        id: newId(),
        version: a.version,
        membershipId,
      });
    await fails(to(ORG_B.ids.staffMembership), 404, 'NOT_FOUND');
    await fails(to(SAM), 409, 'SAME_WAITER');
    await ok(api('PATCH', `/staff/${noraId}`, owner, { isActive: false }));
    await fails(to(noraId), 409, 'NOT_WORKING_HERE');
  });
});

// ─── permission ─────────────────────────────────────────────────────────────

describe('another waiter’s bill', () => {
  /** Every way to change a bill. */
  const changes = (o: Order, other: Order) => {
    const line = o.lines[0]!.id;
    const v = { version: o.version };
    const list: [Method, string, unknown][] = [
      ['PATCH', '', { ...v, covers: 5 }],
      ['PATCH', '', { ...v, split: true }],
      ['POST', '/lines', { ...v, menuItemId: beer }],
      ['PATCH', `/lines/${line}`, { ...v, quantity: 2 }],
      ['DELETE', `/lines/${line}`, undefined],
      ['POST', '/send', v],
      ['POST', '/cancel', v],
      ['POST', `/lines/${line}/void`, { ...v, reason: 'x', approval }],
      ['POST', '/comps', { ...v, reason: 'x', approval }],
      ['POST', `/lines/${line}/uncomp`, v],
      ['POST', '/discount', { ...v, discountId: tenPercent, kind: 'percent', value: 100_000 }],
      ['POST', '/discount/remove', v],
      ['POST', '/close', v],
      ['POST', '/payments', { ...v, method: 'card', amountMinor: 100 }],
      ['POST', '/move', { ...v, id: newId(), tableId: tables[3] }],
      ['POST', '/hand-over', { ...v, id: newId(), membershipId: noraId }],
      ['POST', '/merge', { ...v, id: newId(), toOrderId: other.id, toVersion: other.version }],
      [
        'POST',
        '/move-items',
        { ...v, id: newId(), lines: [{ lineId: line, quantity: 1 }], tableId: tables[3] },
      ],
    ];
    return list;
  };

  it('is off by default; on, each change is refused and nothing is changed; looking is not', async () => {
    const mine = await bill(2, [[soup, 1]], nora);
    const his = await bill(1, [[burger, 2]]);
    // Off: Nora may.
    const more = await add(his, beer, 1, {}, nora);
    await protect();
    for (const [method, path, body] of changes(more, mine)) {
      const e = await fails(
        api(method, `/orders/${his.id}${path}`, nora, body),
        403,
        'NOT_YOUR_BILL',
      );
      expect(e.message).toContain(ORG_A.staffName);
      expect(e.details).toEqual({ orderId: his.id, serverName: ORG_A.staffName });
    }
    // Joining hers into his, and moving items onto his, change his too.
    await fails(merge(mine, more, nora), 403, 'NOT_YOUR_BILL');
    expect(await read(his)).toEqual(more);
    expect(await moves()).toEqual([]);

    // Looking, the bill on paper, and saying that the guests asked for it.
    await ok(api('GET', `/orders/${his.id}`, nora));
    await ok(api('GET', `/orders/${his.id}/receipt`, nora));
    await ok(api('POST', `/orders/${his.id}/receipt/printing`, nora, { printId: newId() }));
    await ok(api('PATCH', `/orders/${his.id}`, nora, { billRequested: true }));
    await fails(
      api('PATCH', `/orders/${his.id}`, nora, { billRequested: true, covers: 9 }),
      403,
      'NOT_YOUR_BILL',
    );
    // His own, and the manager's right.
    await add(his, beer);
    await add(his, beer, 1, {}, mia);
  });

  it('a manager’s PIN opens it for that person for 15 minutes, and a handover ends that', async () => {
    await protect();
    const his = await bill(1, [[burger, 1]]);
    const unlock = (body: object, token = nora) =>
      api('POST', `/orders/${his.id}/unlock`, token, body);
    await fails(unlock({ approval: { ...approval, pin: '0000' } }), 403, 'INVALID_PIN');
    await fails(
      unlock({ approval: { membershipId: noraId, pin: PIN_TWO } }),
      403,
      'NOT_AN_APPROVER',
    );
    const { until } = await ok<{ until: string }>(unlock({ approval }));
    expect(Date.parse(until) - Date.now()).toBeGreaterThan(14 * 60_000);
    const more = await add(his, beer, 1, {}, nora);
    expect(await moves()).toMatchObject([
      { kind: 'unlock', byName: 'Nora', approvedByName: ORG_A.manager!.name },
    ]);
    // Only for her, and only for a while.
    await hq('/staff', { displayName: 'Omar', roleKey: 'staff', locationId: loc, pin: '7531' });
    const [omar] = await owners.db
      .select({ id: schema.memberships.id })
      .from(schema.memberships)
      .innerJoin(schema.users, eq(schema.users.id, schema.memberships.userId))
      .where(eq(schema.users.displayName, 'Omar'));
    const third = await signIn(omar!.id, '7531');
    await fails(
      api('POST', `/orders/${his.id}/lines`, third, { menuItemId: beer }),
      403,
      'NOT_YOUR_BILL',
    );
    await ok(
      api('POST', `/orders/${his.id}/hand-over`, nora, {
        id: newId(),
        version: more.version,
        membershipId: omar!.id,
      }),
    );
    await fails(
      api('POST', `/orders/${his.id}/lines`, nora, { menuItemId: beer }),
      403,
      'NOT_YOUR_BILL',
    );
    await add(his, beer, 1, {}, third);
    // Sam opened it, but it is Omar's now.
    await fails(
      api('POST', `/orders/${his.id}/lines`, sam, { menuItemId: beer }),
      403,
      'NOT_YOUR_BILL',
    );
  });

  it('is set per location by whoever manages it, and the till hears of it with the menu', async () => {
    const menu = () =>
      ok<{ protectWaiterBills?: boolean }>(api('GET', `/locations/${loc}/menu`, sam));
    expect((await menu()).protectWaiterBills).toBe(false);
    expect(
      (await api('PATCH', `/locations/${loc}`, sam, { protectWaiterBills: true })).statusCode,
    ).toBe(403);
    await protect();
    expect((await menu()).protectWaiterBills).toBe(true);
    const roles = await owners.db
      .select({ key: schema.roles.key, permissions: schema.roles.permissions })
      .from(schema.roles)
      .where(and(eq(schema.roles.orgId, ORG_A.ids.org), eq(schema.roles.isSystem, true)));
    expect(
      roles
        .filter((r) => r.permissions.includes('orders:change_others'))
        .map((r) => r.key)
        .sort(),
    ).toEqual(['manager', 'owner']);
  });

  it('nobody changes or deletes a record of a move, not even the owner of the tables', async () => {
    const a = await bill(1, [[burger, 1]]);
    await ok(api('POST', `/orders/${a.id}/move`, sam, { id: newId(), tableId: tables[2] }));
    await expect(owners.db.update(schema.orderMoves).set({ byName: 'x' })).rejects.toThrow();
    await expect(owners.db.delete(schema.orderMoves)).rejects.toThrow();
  });
});

// ─── COPY ───────────────────────────────────────────────────────────────────

describe('COPY on receipts', () => {
  const print = (o: { id: string }, printId = newId(), token = sam) =>
    ok<Receipt>(api('POST', `/orders/${o.id}/receipt/printing`, token, { printId }));

  it('the first print of a paid receipt has none, every later one does; a bill not paid never', async () => {
    const a = await bill(1, [[burger, 1]]);
    expect((await print(a)).copy).toBe(false);
    expect((await print(a)).copy).toBe(false);
    await ok(pay(a), 201);
    expect((await ok<Receipt>(api('GET', `/orders/${a.id}/receipt`, sam))).copy).toBe(false);
    const id = newId();
    const before = await read(a);
    expect((await print(a, id)).copy).toBe(false);
    // The same print sent again after a lost answer is still the first.
    expect((await print(a, id)).copy).toBe(false);
    expect((await print(a)).copy).toBe(true);
    expect((await ok<Receipt>(api('GET', `/orders/${a.id}/receipt`, sam))).copy).toBe(true);
    expect((await read(a)).version).toBe(before.version);
  });

  it('two tablets print at once: one first, one copy', async () => {
    const a = await bill(1, [[burger, 1]]);
    await ok(pay(a), 201);
    const both = await Promise.all([print(a), print(a, newId(), nora)]);
    expect(both.map((r) => r.copy).sort()).toEqual([false, true]);
  });
});

// ─── what HQ shows ──────────────────────────────────────────────────────────

describe('in HQ', () => {
  it('a joined bill says where it went, on the list and on both panels', async () => {
    const a = await tenOff(await bill(1, [[burger, 3]]));
    const b = await bill(2, [[soup, 1]]);
    const joined = await ok<Order>(merge(a, b));
    const list = await ok<OrderList>(
      api('GET', `/businesses/${biz}/orders?from=${a.tradingDay}&to=${a.tradingDay}`, owner),
    );
    expect(list.rows.find((o) => o.id === a.id)).toMatchObject({
      status: 'void',
      mergedInto: { orderId: b.id, orderNumber: b.orderNumber },
    });
    expect(list.rows.find((o) => o.id === b.id)).toMatchObject({
      totalMinor: joined.totalMinor,
      mergedInto: null,
    });
    const panel = (o: Order) => ok<OrderDetails>(api('GET', `/orders/${o.id}/details`, owner));
    const there = await panel(b);
    expect(there.timeline.find((e) => e.kind === 'joined')).toMatchObject({
      title: `Bill #${a.orderNumber} joined this one`,
    });
    expect(there.discounts).toEqual([
      { label: 'Regular 10%', item: null, amountMinor: a.discountMinor },
    ]);
    const gone = await panel(a);
    expect(gone.mergedInto).toEqual({ orderId: b.id, orderNumber: b.orderNumber });
    expect(gone.timeline.map((e) => e.kind)).toContain('joined');
    expect(gone.timeline.map((e) => e.kind)).not.toContain('cancelled');
  });
});
