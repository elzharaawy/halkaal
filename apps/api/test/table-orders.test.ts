import { schema } from '@tably/db/pg';
import {
  computeTax,
  FAKE_HUMAN_TOKEN,
  MAX_TABLE_REQUESTS_PER_ADDRESS,
  MAX_TABLE_REQUESTS_PER_HOUR,
  newId,
  PUBLIC_TABLE_REQUEST_KEYS,
  type PosMenu,
  type TableCodes,
  type TableRequest,
} from '@tably/domain';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { loadConfig } from '../src/config';
import { createDb } from '../src/db';
import { createHumanCheck } from '../src/online/human-check';
import { seedDemoMenu } from '../src/seed/seed-menu';
import {
  bearer,
  createTestApp,
  expectPgError,
  loginAs,
  MANAGER_PIN,
  ORG_A,
  ORG_B,
  resetDatabase,
  STAFF_PIN,
} from './helpers';

// Orders from the table by QR (docs/phase-8-plan.md §10): a request reaches no bill, kitchen, stock or books before a waiter
// accepts it, and then it does so once, at the prices the guest saw.

let ctx: Awaited<ReturnType<typeof createTestApp>>;
const owners = createDb(process.env.DATABASE_OWNER_URL!);
const runtime = createDb(process.env.DATABASE_URL!);
const SLUG = 'alpha-tables';
const loc = ORG_A.ids.location;
const biz = ORG_A.ids.business;
let owner: string;
let ownerB: string;
let staff: string;
let manager: string;
let seven: { id: string; code: string };
let three: { id: string; code: string };
let menu: PosMenu;
let plain: { id: string; name: string; priceMinor: number };
let other: { id: string; name: string; priceMinor: number };

beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
  await owners.pool.end();
  await runtime.pool.end();
});

let ip = 0;
const nextIp = () => `198.51.${100 + Math.floor(ip / 250)}.${(ip++ % 250) + 1}`;
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const api = (method: Method, url: string, token: string | null, payload?: unknown, from?: string) =>
  ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: token ? bearer(token) : {},
    payload: payload as never,
    remoteAddress: from ?? nextIp(),
  });
async function ok<T>(res: ReturnType<typeof api>, status = 200): Promise<T> {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  return r.json() as T;
}
async function refused(res: ReturnType<typeof api>, status: number, code: string) {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  expect(r.json().error.code).toBe(code);
  return r;
}
const pin = async (membershipId: string, p: string) =>
  (
    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/pin-login',
      headers: { 'x-device-token': ORG_A.deviceToken },
      payload: { membershipId, pin: p },
    })
  ).json().accessToken as string;

const codes = () => ok<TableCodes>(api('GET', `/locations/${loc}/table-codes`, owner));
const switches = (body: object) =>
  ok(api('PUT', `/locations/${loc}/storefront/switches`, owner, body));
const allDay = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
  weekday,
  opensMinute: 0,
  closesMinute: 1440,
}));

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  ownerB = await loginAs(ctx.app, ORG_B.ownerEmail);
  await seedDemoMenu(owners.db, ORG_A.ids.org, biz);
  await ok(
    api('PUT', `/locations/${loc}/storefront`, owner, { slug: SLUG, displayName: 'Alpha Bistro' }),
  );
  await ok(
    api('PUT', `/locations/${loc}/storefront/hours`, owner, { weekly: allDay, closedDays: [] }),
  );
  await ok(api('POST', `/locations/${loc}/storefront/publish`, owner, { published: true }));
  const table = async (name: string) =>
    (
      await ok<{ id: string }>(
        api('POST', `/locations/${loc}/tables`, owner, { name, area: 'Main', seats: 4 }),
        201,
      )
    ).id;
  const [a, b] = [await table('Q7'), await table('Q3')];
  await switches({ tableOrders: true });
  const list = (await codes()).codes;
  seven = { id: a, code: list.find((c) => c.tableId === a)!.code };
  three = { id: b, code: list.find((c) => c.tableId === b)!.code };
  menu = await ok<PosMenu>(api('GET', `/locations/${loc}/menu`, owner));
  const items = menu.categories
    .flatMap((c) => c.items)
    .filter((i) => i.modifierGroups.length === 0);
  [plain, other] = [items[0]!, items[1]!];
  staff = await pin(ORG_A.ids.staffMembership, STAFF_PIN);
  manager = await pin(ORG_A.manager!.membershipId, MANAGER_PIN);
});

const pub = (path: string, body: object, from?: string) =>
  api('POST', `/public/storefronts/${SLUG}/table${path}`, null, body, from);
const asked = (over: object = {}) => ({
  code: seven.code,
  idempotencyKey: newId(),
  humanToken: FAKE_HUMAN_TOKEN,
  lines: [
    { menuItemId: plain.id, quantity: 2, note: 'no basil' },
    { menuItemId: other.id, quantity: 1 },
  ],
  ...over,
});
const send = (over: object = {}, from?: string) => pub('/requests', asked(over), from);
const placed = async (over: object = {}) => {
  const { token } = await ok<{ token: string }>(send(over), 201);
  const row = (await rows()).at(-1)!;
  return { token, id: row.id };
};
const rows = () =>
  owners.db.select().from(schema.tableRequests).orderBy(schema.tableRequests.createdAt);
const accept = (id: string, as = staff, body: object = {}) =>
  api('POST', `/table-requests/${id}/accept`, as, body);
const status = async (...tokens: string[]) =>
  (await ok<{ requests: { status: string }[] }>(pub('/status', { tokens }))).requests;
const waiting = () =>
  ok<{ requests: TableRequest[]; on: boolean; pausedUntil: string | null }>(
    api('GET', `/locations/${loc}/table-requests`, staff),
  );

/** What accepting may change, counted: orders, their lines, tickets, stock movements, journal entries. */
async function touched() {
  const n = async (q: ReturnType<typeof sql>) =>
    Number((await owners.db.execute<{ n: string }>(q)).rows[0]!.n);
  return {
    orders: await n(sql`select count(*) as n from orders`),
    lines: await n(sql`select count(*) as n from order_lines`),
    tickets: await n(sql`select count(*) as n from kitchen_tickets`),
    stock: await n(sql`select count(*) as n from stock_movements`),
    books: await n(sql`select count(*) as n from journal_entries`),
  };
}
const NOTHING = { orders: 0, lines: 0, tickets: 0, stock: 0, books: 0 };
const taxOf = (net: number) => computeTax(net, 88_750).taxMinor;

describe('a request from the table', () => {
  it('waits for a waiter: nothing on a bill, in the kitchen, in stock or in the books, and nobody else is named', async () => {
    const net = plain.priceMinor * 2 + other.priceMinor;
    const tax = taxOf(plain.priceMinor * 2) + taxOf(other.priceMinor);
    const quote = await ok(pub('/quotes', { code: seven.code, lines: asked().lines }));
    expect(quote).toMatchObject({ subtotalMinor: net, taxMinor: tax, totalMinor: net + tax });
    expect(Object.keys(quote as object).sort()).toEqual([
      'lines',
      'problems',
      'subtotalMinor',
      'taxMinor',
      'totalMinor',
    ]);

    const body = asked();
    const first = await pub('/requests', body);
    expect(first.statusCode, first.body).toBe(201);
    expect(first.headers['cache-control']).toBe('no-store');
    const { token, request } = first.json();
    expect(Object.keys(request).sort()).toEqual([...PUBLIC_TABLE_REQUEST_KEYS].sort());
    expect(request).toMatchObject({
      status: 'pending',
      table: 'Q7',
      subtotalMinor: net,
      taxMinor: tax,
      totalMinor: net + tax,
    });
    const [row] = await rows();
    for (const secret of [row!.id, seven.id, loc, biz, ORG_A.ids.org, seven.code])
      expect(first.body).not.toContain(secret);
    expect(row!.statusTokenHash).not.toContain(token);
    expect(await touched()).toEqual(NOTHING);

    // The same request again, also five at once: the same one, and no second human check (its token was spent).
    const again = await Promise.all(
      Array.from({ length: 5 }, () => pub('/requests', { ...body, humanToken: undefined })),
    );
    for (const r of again) {
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json().token).toBe(token);
    }
    expect(await rows()).toHaveLength(1);
    await refused(
      pub('/requests', { ...body, lines: [{ menuItemId: other.id, quantity: 1 }] }),
      409,
      'IDEMPOTENCY_KEY_REUSED',
    );

    // Never a price from the browser.
    const cheap = [{ menuItemId: plain.id, quantity: 1, unitPriceMinor: 1 }];
    expect((await send({ code: three.code, lines: cheap })).statusCode).toBe(400);
    expect((await pub('/quotes', { code: three.code, lines: cheap })).statusCode).toBe(400);
  });

  it('a phone sees its own requests by their tokens, never another storefront’s, and an unknown one as nothing', async () => {
    const { token } = await placed();
    const unknown = 'x'.repeat(43);
    const [mine, none] = await status(token, unknown);
    expect(mine).toMatchObject({ status: 'pending' });
    expect(none).toBeNull();
    // Older than half a day: gone from the page.
    await owners.db.execute(sql`alter table table_requests disable trigger user`);
    await owners.db.execute(
      sql`update table_requests set created_at = now() - interval '13 hours'`,
    );
    await owners.db.execute(sql`alter table table_requests enable trigger user`);
    expect(await status(token)).toEqual([null]);
  });
});

describe('accepting', () => {
  it('while the drawer of an earlier day is open, only on a bill that is open already', async () => {
    const { id } = await placed();
    const shift = await ok<{ id: string }>(
      api('POST', `/locations/${loc}/shifts`, staff, { openingFloatMinor: 0 }),
      201,
    );
    // The bill was opened on that drawer's day.
    const bill = await ok<{ id: string }>(
      api('POST', '/orders', staff, {
        locationId: loc,
        type: 'dine_in',
        tableId: three.id,
        covers: 2,
      }),
      201,
    );
    await owners.db.execute(
      sql`update shifts set opened_at = opened_at - interval '24 hours' where id = ${shift.id}`,
    );
    const before = await touched();
    await refused(accept(id), 409, 'OLD_SHIFT_OPEN');
    expect(await touched()).toEqual(before);
    expect((await rows())[0]).toMatchObject({ status: 'pending' });
    const more = await placed({ code: three.code });
    const { order } = await ok<{ order: { id: string } }>(accept(more.id));
    expect(order.id).toBe(bill.id);
  });

  it('opens a bill for an empty table and sends it to the kitchen; the till takes payment and the sale is the bill, to the cent', async () => {
    const { token, id } = await placed();
    const list = await waiting();
    expect(list).toMatchObject({ on: true, pausedUntil: null });
    expect(list.requests[0]).toMatchObject({ id, status: 'pending', tableName: 'Q7', bill: null });
    const { request, order } = await ok<{
      request: TableRequest;
      order: { id: string; orderNumber: number; totalMinor: number; version: number };
    }>(accept(id, staff, { covers: 3 }));
    const [row] = await rows();
    expect(order).toMatchObject({
      type: 'dine_in',
      tableId: seven.id,
      covers: 3,
      openedByName: ORG_A.staffName,
      totalMinor: row!.totalMinor,
      subtotalMinor: row!.subtotalMinor,
      taxMinor: row!.taxMinor,
    });
    expect(request).toMatchObject({
      status: 'accepted',
      orderId: order.id,
      orderNumber: order.orderNumber,
      decidedByName: ORG_A.staffName,
    });
    const lines = await owners.db.select().from(schema.orderLines);
    expect(lines.map((l) => [l.name, l.quantity, l.unitPriceMinor, l.status, l.note])).toEqual([
      [plain.name, 2, plain.priceMinor, 'sent', 'no basil'],
      [other.name, 1, other.priceMinor, 'sent', null],
    ]);
    const stations = new Set(lines.map((l) => l.stationId));
    const accepted = await touched();
    expect(accepted).toEqual({ ...NOTHING, orders: 1, lines: 2, tickets: stations.size });
    // The guest learns that it was accepted, and nothing of the bill.
    const [seen] = await status(token);
    expect(seen).toMatchObject({ status: 'accepted' });
    expect(Object.keys(seen!).sort()).toEqual([...PUBLIC_TABLE_REQUEST_KEYS].sort());

    // Once more, by anybody: the same bill, nothing added.
    const twice = await ok<{ order: { id: string } }>(accept(id, manager));
    expect(twice.order.id).toBe(order.id);
    expect(await touched()).toEqual(accepted);

    await ok(
      api('POST', `/orders/${order.id}/payments`, staff, {
        method: 'card',
        amountMinor: order.totalMinor,
        reference: 'A1',
      }),
      201,
    );
    const entries = await owners.db
      .select()
      .from(schema.journalEntries)
      .where(eq(schema.journalEntries.sourceType, 'order'));
    expect(entries.map((e) => e.sourceId)).toEqual([order.id]);
    const posted = await owners.db
      .select()
      .from(schema.journalLines)
      .where(eq(schema.journalLines.entryId, entries[0]!.id));
    const sum = (k: 'debitMinor' | 'creditMinor') => posted.reduce((s, l) => s + Number(l[k]), 0);
    expect(sum('debitMinor')).toBe(row!.totalMinor);
    expect(sum('creditMinor')).toBe(row!.totalMinor);
  });

  it('adds to the table’s open bill at the prices the guest saw, and leaves what the waiter has not sent', async () => {
    const order = await ok<{ id: string; version: number }>(
      api('POST', '/orders', staff, {
        locationId: loc,
        type: 'dine_in',
        tableId: seven.id,
        covers: 2,
      }),
      201,
    );
    const typed = await ok<{ version: number }>(
      api('POST', `/orders/${order.id}/lines`, staff, { menuItemId: other.id, quantity: 1 }),
      201,
    );
    await ok(api('PATCH', `/orders/${order.id}`, staff, { billRequested: true }));
    const { id } = await placed();
    const [w] = (await waiting()).requests;
    const net = other.priceMinor;
    expect(w!.bill).toMatchObject({ totalMinor: net + taxOf(net) });
    // The price goes up before the waiter answers: the guest pays what they saw.
    await ok(
      api('PATCH', `/menu-items/${plain.id}`, owner, { priceMinor: plain.priceMinor + 500 }),
    );
    const { order: after } = await ok<{
      order: {
        id: string;
        covers: number;
        version: number;
        totalMinor: number;
        billRequestedAt: string | null;
        lines: { name: string; status: string; unitPriceMinor: number }[];
      };
    }>(accept(id, staff, { covers: 9 }));
    expect(after.id).toBe(order.id);
    expect(after.covers).toBe(2);
    expect(after.billRequestedAt).toBeNull();
    expect(after.version).toBeGreaterThan(typed.version + 1);
    expect(after.lines.map((l) => l.status)).toEqual(['pending', 'sent', 'sent']);
    expect(after.lines[1]!.unitPriceMinor).toBe(plain.priceMinor);
    const [row] = await rows();
    expect(after.totalMinor).toBe(net + taxOf(net) + row!.totalMinor);
    // A tablet that had the bill open must read it again.
    await refused(
      api('POST', `/orders/${order.id}/send`, staff, { version: typed.version }),
      409,
      'VERSION_CONFLICT',
    );
  });

  it('two waiters at once, or one accepting while another opens the table: one bill, each item once', async () => {
    const { id } = await placed();
    const both = await Promise.all([accept(id), accept(id, manager), accept(id)]);
    for (const r of both) expect(r.statusCode, r.body).toBe(200);
    expect(new Set(both.map((r) => r.json().order.id)).size).toBe(1);
    expect(await touched()).toMatchObject({ orders: 1, lines: 2 });

    const next = await placed({ code: three.code });
    const [took, opened] = await Promise.all([
      accept(next.id),
      api('POST', '/orders', manager, {
        locationId: loc,
        type: 'dine_in',
        tableId: three.id,
        covers: 2,
      }),
    ]);
    expect(took.statusCode, took.body).toBe(200);
    expect([201, 409]).toContain(opened.statusCode);
    const open = await owners.db
      .select()
      .from(schema.orders)
      .where(and(eq(schema.orders.tableId, three.id), eq(schema.orders.status, 'open')));
    expect(open.map((o) => o.id)).toEqual([took.json().order.id]);
  });

  it('accept against reject, or against the payment that closes the bill: one of them wins', async () => {
    const { id } = await placed();
    const [a, r] = await Promise.all([
      accept(id),
      api('POST', `/table-requests/${id}/reject`, manager, { reason: 'Sold out tonight' }),
    ]);
    expect([a.statusCode, r.statusCode].sort()).toEqual([200, 409]);
    const [row] = await rows();
    expect(await touched()).toMatchObject({ orders: row!.status === 'accepted' ? 1 : 0 });

    // Table 3 pays its bill while the waiter accepts another order for it, a few times over: neither may fail.
    let bill = (await accept((await placed({ code: three.code })).id)).json().order;
    for (let round = 0; round < 5; round++) {
      const more = await placed({ code: three.code });
      const [took, paid] = await Promise.all([
        accept(more.id),
        api('POST', `/orders/${bill.id}/payments`, staff, {
          method: 'card',
          amountMinor: bill.totalMinor,
          reference: 'A2',
        }),
      ]);
      expect(took.statusCode, took.body).toBe(200);
      expect(paid.statusCode, paid.body).toBe(201);
      const bills = await owners.db
        .select()
        .from(schema.orders)
        .where(eq(schema.orders.tableId, three.id));
      // Paid first: the items are on a new bill. Accepted first: the bill stays open with them on it.
      for (const o of bills)
        if (o.status === 'paid')
          expect(took.json().order.id, 'items may not land on a paid bill').not.toBe(o.id);
      expect(bills.filter((o) => o.status === 'open')).toHaveLength(1);
      bill = await ok(api('GET', `/orders/${took.json().order.id}`, staff));
      if (bill.paidMinor > 0) {
        await ok(
          api('POST', `/orders/${bill.id}/payments`, staff, {
            method: 'card',
            amountMinor: bill.balanceMinor,
            reference: 'A3',
          }),
          201,
        );
        bill = (await accept((await placed({ code: three.code })).id)).json().order;
      }
    }
  });
});

describe('not accepted', () => {
  it('a rejected one tells the guest why; an unanswered one expires; neither changes anything', async () => {
    const no = await placed();
    await ok(api('POST', `/table-requests/${no.id}/reject`, staff, { reason: 'Sold out tonight' }));
    expect(await status(no.token)).toMatchObject([
      { status: 'rejected', rejectReason: 'Sold out tonight' },
    ]);
    await refused(accept(no.id), 409, 'TABLE_REQUEST_DECIDED');

    const late = await placed();
    await owners.db.execute(sql`alter table table_requests disable trigger user`);
    await owners.db.execute(
      sql`update table_requests set expires_at = now() - interval '1 second' where status = 'pending'`,
    );
    await owners.db.execute(sql`alter table table_requests enable trigger user`);
    await refused(accept(late.id), 409, 'TABLE_REQUEST_EXPIRED');
    expect(await status(late.token)).toMatchObject([{ status: 'expired', rejectReason: null }]);
    expect((await waiting()).requests.map((r) => r.status)).toEqual(['expired', 'rejected']);
    expect(await touched()).toEqual(NOTHING);
    // The table may ask again.
    await placed();
  });

  it('what was asked and answered never changes in the database', async () => {
    const { id } = await placed();
    const db = owners.db;
    const change = (set: ReturnType<typeof sql>) =>
      db.execute(sql`update table_requests set ${set} where id = ${id}`);
    await expectPgError(
      change(sql`total_minor = 1, subtotal_minor = 1, tax_minor = 0`),
      /cannot change/,
    );
    await expectPgError(db.execute(sql`delete from table_requests`), /never deleted/);
    await ok(api('POST', `/table-requests/${id}/reject`, staff, { reason: 'x' }));
    await expectPgError(
      change(sql`status = 'expired', reject_reason = null, decided_by_name = null`),
      /only once/,
    );
    await expectPgError(db.execute(sql`delete from table_codes`), /only replaced, once/);
    await expectPgError(
      db.execute(sql`update table_codes set made_by_name = 'x'`),
      /only replaced, once/,
    );
    await expectPgError(db.execute(sql`delete from storefront_changes`), /.+/);
  });
});

describe('when a table takes no orders', () => {
  const table = (code = seven.code) => pub('', { code });

  it('switched off, unpublished, paused, closed by the hours, or its Relay away or too old', async () => {
    expect(await ok(table())).toEqual({ table: 'Q7', open: true, closedReason: null });
    const closed = async (reason: string, statusCode: number, code: string) => {
      expect(await ok(table())).toEqual({ table: 'Q7', open: false, closedReason: reason });
      await refused(send(), statusCode, code);
      await refused(pub('/quotes', { code: seven.code, lines: asked().lines }), statusCode, code);
    };
    await switches({ tableOrders: false });
    await closed('off', 409, 'TABLE_ORDERS_OFF');
    await switches({ tableOrders: true });

    const pause = (minutes: number) =>
      ok<{ pausedUntil: string | null }>(
        api('POST', `/locations/${loc}/table-pause`, staff, { minutes }),
      );
    expect((await pause(15)).pausedUntil).not.toBeNull();
    await closed('paused', 409, 'ORDERING_PAUSED');
    expect((await pause(0)).pausedUntil).toBeNull();

    const hours = (closedDays: string[]) =>
      ok(api('PUT', `/locations/${loc}/storefront/hours`, owner, { weekly: allDay, closedDays }));
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    await hours([day(-1), day(0), day(1)]);
    await closed('closed', 409, 'RESTAURANT_CLOSED');
    await hours([]);

    const relay = newId();
    await owners.db.insert(schema.devices).values({
      id: relay,
      orgId: ORG_A.ids.org,
      businessId: biz,
      locationId: loc,
      name: 'Back office Relay',
      kind: 'relay',
      tokenHash: 'relay-token-hash-table-test',
      lastSeenAt: new Date(),
    });
    await owners.db.insert(schema.relayStreams).values({
      deviceId: relay,
      orgId: ORG_A.ids.org,
      locationId: loc,
      softwareVersion: '0.1.8',
    });
    await closed('unavailable', 503, 'TABLE_ORDERS_UNAVAILABLE');
    // HQ keeps the switch off there; turning it off is always possible.
    await switches({ tableOrders: false });
    await refused(
      api('PUT', `/locations/${loc}/storefront/switches`, owner, { tableOrders: true }),
      409,
      'RELAY_TOO_OLD',
    );
    await owners.db.update(schema.relayStreams).set({ softwareVersion: '0.1.9' });
    await switches({ tableOrders: true });
    expect(await ok(table())).toMatchObject({ open: true });
    await owners.db
      .update(schema.devices)
      .set({ lastSeenAt: new Date(Date.now() - 5 * 60_000) })
      .where(eq(schema.devices.id, relay));
    await closed('offline', 409, 'LOCATION_OFFLINE');

    await ok(api('POST', `/locations/${loc}/storefront/publish`, owner, { published: false }));
    expect((await table()).statusCode).toBe(404);
    expect((await send()).statusCode).toBe(404);
    expect(await rows()).toHaveLength(0);
  });

  it('a renewed code, a removed table, a made-up code and another storefront’s code all look the same', async () => {
    const old = seven.code;
    await ok(api('POST', `/locations/${loc}/table-codes/renew`, owner, { tableId: seven.id }));
    const now = (await codes()).codes;
    const fresh = now.find((c) => c.tableId === seven.id)!;
    expect(fresh.code).not.toBe(old);
    expect(fresh.renewed).toBe(true);
    expect(now.find((c) => c.tableId === three.id)!.code).toBe(three.code);
    const answers = [
      await table(old),
      await table('Ab3_-xYz0123456789Ab3_'),
      await send({ code: old }),
    ];
    await ok(api('PATCH', `/tables/${three.id}`, owner, { isActive: false }));
    answers.push(await table(three.code), await send({ code: three.code }));
    for (const a of answers) {
      expect(a.statusCode, a.body).toBe(404);
      expect(a.json()).toEqual(answers[0]!.json());
      expect(a.headers['cache-control']).toBe('no-store');
    }
    expect(await ok(table(fresh.code))).toMatchObject({ open: true });
    // Every code at once; who replaced which is kept.
    await ok(api('POST', `/locations/${loc}/table-codes/renew`, owner, {}));
    expect((await table(fresh.code)).statusCode).toBe(404);
    const kept = await owners.db
      .select()
      .from(schema.tableCodes)
      .where(eq(schema.tableCodes.tableId, seven.id));
    expect(kept).toHaveLength(3);
    expect(kept.filter((c) => c.replacedByName === ORG_A.ownerName)).toHaveLength(2);

    // A table removed while its order waited: the waiter cannot accept it any more.
    const code = (await codes()).codes.find((c) => c.tableId === seven.id)!.code;
    const { id } = await placed({ code });
    await ok(api('PATCH', `/tables/${seven.id}`, owner, { isActive: false }));
    await refused(accept(id), 409, 'TABLE_REMOVED');
    expect(await touched()).toEqual(NOTHING);
  });

  it('something sold out or hidden meanwhile is refused, and the guest told which', async () => {
    await ok(
      api('PUT', `/locations/${loc}/items/${plain.id}/availability`, owner, { isAvailable: false }),
    );
    const res = await refused(send(), 409, 'BASKET_CHANGED');
    expect(res.json().error.details.problems).toMatchObject([
      { index: 0, code: 'ITEM_UNAVAILABLE' },
    ]);
    const q = await ok<{ problems: unknown[]; lines: unknown[] }>(
      pub('/quotes', { code: seven.code, lines: asked().lines }),
    );
    expect([q.problems.length, q.lines.length]).toEqual([1, 1]);
  });
});

describe('limits against fake orders', () => {
  it('one waiting per table, a passed human check, and so many lines and of each', async () => {
    await refused(send({ humanToken: 'no' }), 403, 'HUMAN_CHECK_FAILED');
    await refused(send({ humanToken: undefined }), 403, 'HUMAN_CHECK_FAILED');
    const [a, b] = await Promise.all([send(), send()]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([201, 409]);
    expect((a.statusCode === 409 ? a : b).json().error.code).toBe('TABLE_WAITING');
    // Another table is not held up.
    await placed({ code: three.code });
    const line = { menuItemId: other.id, quantity: 1 };
    for (const lines of [[], Array(31).fill(line), [{ ...line, quantity: 21 }]]) {
      expect((await send({ lines })).statusCode).toBe(400);
      expect((await pub('/quotes', { code: seven.code, lines })).statusCode).toBe(400);
    }
  });

  it('a table asks at most so often an hour, whatever the answers', async () => {
    for (let n = 0; n < MAX_TABLE_REQUESTS_PER_HOUR; n++) {
      const { id } = await placed();
      await ok(api('POST', `/table-requests/${id}/reject`, staff, { reason: 'x' }));
    }
    await refused(send(), 429, 'TOO_MANY_TABLE_REQUESTS');
    await placed({ code: three.code });
  });

  it('an address sends at most so many in ten minutes, and guesses codes at a limited rate', async () => {
    const limited = await createTestApp({ RATE_LIMIT_ENABLED: 'true' });
    try {
      const made = (from: string) =>
        limited.app.inject({
          method: 'POST',
          url: `/api/v1/public/storefronts/${SLUG}/table/requests`,
          payload: asked({ code: 'Ab3_-xYz0123456789Ab3_' }),
          remoteAddress: from,
        });
      const seen: number[] = [];
      for (let n = 0; n <= MAX_TABLE_REQUESTS_PER_ADDRESS; n++)
        seen.push((await made('203.0.113.9')).statusCode);
      expect(seen.slice(0, -1).every((s) => s === 404)).toBe(true);
      expect(seen.at(-1)).toBe(429);
      expect((await made('203.0.113.10')).statusCode).toBe(404);
    } finally {
      await limited.app.close();
    }
  });

  it('production without the check’s keys takes none, and HQ says so', async () => {
    const strict = await buildApp(
      loadConfig({ ...process.env, QUEUES_ENABLED: 'false', LOG_LEVEL: 'silent' }),
      { human: createHumanCheck({ NODE_ENV: 'production' }) },
    );
    try {
      const at = (url: string, payload: object) =>
        strict.app.inject({
          method: 'POST',
          url: `/api/v1/public/storefronts/${SLUG}/table${url}`,
          payload,
        });
      expect((await at('', { code: seven.code })).json()).toMatchObject({
        open: false,
        closedReason: 'unavailable',
      });
      expect((await at('/requests', asked())).statusCode).toBe(503);
      const s = await strict.app.inject({
        url: `/api/v1/locations/${loc}/storefront`,
        headers: bearer(owner),
      });
      expect(s.json().guestsCannotOrder).toBe(true);
    } finally {
      await strict.app.close();
    }
  });
});

describe('alcohol', () => {
  it('is marked for the waiter as the menu said when it was asked, and on the bill', async () => {
    const drinks = menu.categories.find((c) => c.items.some((i) => i.id === other.id))!;
    await ok(api('PATCH', `/menu-categories/${drinks.id}`, owner, { isAlcohol: true }));
    const { id } = await placed({ lines: [{ menuItemId: other.id, quantity: 1 }] });
    expect((await waiting()).requests[0]!.lines[0]!.alcohol).toBe(true);
    await ok(accept(id));
    const [line] = await owners.db.select().from(schema.orderLines);
    expect(line!.alcohol).toBe(true);
  });
});

describe('the switches', () => {
  it('both start off; pickup and table orders do not open each other; who turned them is kept', async () => {
    const page = async () =>
      ok<{ orderingOpen: boolean; closedReason: string | null }>(
        api('GET', `/public/storefronts/${SLUG}`, null),
      );
    // Table orders are on here, and pickup stays closed.
    expect(await page()).toMatchObject({ orderingOpen: false, closedReason: 'off' });
    const quote = { lines: [{ menuItemId: other.id, quantity: 1 }] };
    await refused(
      api('POST', `/public/storefronts/${SLUG}/quotes`, null, quote),
      409,
      'PICKUP_OFF',
    );
    const s = await switches({ pickupOrders: true, tableOrders: false });
    expect(s).toMatchObject({
      storefront: { pickupOrders: true, tableOrders: false },
      switched: {
        pickupOrders: { byName: ORG_A.ownerName },
        tableOrders: { byName: ORG_A.ownerName },
      },
      oldRelay: null,
      guestsCannotOrder: false,
    });
    expect(await page()).toMatchObject({ orderingOpen: true, closedReason: null });
    expect(await ok(pub('', { code: seven.code }))).toMatchObject({ closedReason: 'off' });
    // Turned to what it is already: nothing is written.
    await switches({ pickupOrders: true });
    expect(await owners.db.select().from(schema.storefrontChanges)).toHaveLength(3);
    // Saving the rest of the settings leaves them alone.
    await ok(
      api('PUT', `/locations/${loc}/storefront`, owner, { slug: SLUG, displayName: 'New name' }),
    );
    expect(await page()).toMatchObject({ orderingOpen: true });
    expect((await codes()).on).toBe(false);
  });

  it('a new storefront takes neither until somebody says so', async () => {
    const fresh = await ok<{ id: string }>(
      api('POST', '/locations', owner, {
        businessId: biz,
        name: 'Second',
        timezone: 'America/New_York',
      }),
      201,
    );
    const s = await ok<{ storefront: object; switched: object }>(
      api('PUT', `/locations/${fresh.id}/storefront`, owner, {
        slug: 'alpha-second',
        displayName: 'Second',
      }),
    );
    expect(s.storefront).toMatchObject({ pickupOrders: false, tableOrders: false });
    expect(s.switched).toEqual({ pickupOrders: null, tableOrders: null });
  });
});

describe('who may do what', () => {
  it('tables:answer answers, storefront:manage has the codes and switches; nobody from outside gets anything', async () => {
    const { id } = await placed();
    const setPerms = (key: string, change: ReturnType<typeof sql>) =>
      owners.db.execute(
        sql`update roles set permissions = ${change} where key = ${key} and org_id = ${ORG_A.ids.org}`,
      );
    await setPerms('staff', sql`array_remove(permissions, 'tables:answer')`);
    for (const res of [
      api('GET', `/locations/${loc}/table-requests`, staff),
      accept(id),
      api('POST', `/table-requests/${id}/reject`, staff, { reason: 'x' }),
      api('POST', `/locations/${loc}/table-pause`, staff, { minutes: 15 }),
      api('GET', `/locations/${loc}/table-codes`, staff),
      api('POST', `/locations/${loc}/table-codes/renew`, staff, {}),
      api('PUT', `/locations/${loc}/storefront/switches`, staff, { tableOrders: false }),
      api('GET', `/businesses/${biz}/table-orders-report?from=2026-12-01&to=2026-12-31`, staff),
    ])
      expect((await res).statusCode).toBe(403);
    for (const [method, url, body] of [
      ['GET', `/locations/${loc}/table-requests`],
      ['POST', `/table-requests/${id}/accept`, {}],
      ['POST', `/table-requests/${id}/reject`, { reason: 'x' }],
      ['POST', `/locations/${loc}/table-pause`, { minutes: 15 }],
      ['GET', `/locations/${loc}/table-codes`],
      ['POST', `/locations/${loc}/table-codes/renew`, {}],
      ['PUT', `/locations/${loc}/storefront/switches`, { tableOrders: false }],
      ['GET', `/businesses/${biz}/table-orders-report?from=2026-12-01&to=2026-12-31`],
    ] as const) {
      const r = await api(method, url, ownerB, body);
      expect([403, 404], `${method} ${url}`).toContain(r.statusCode);
    }
    expect((await rows())[0]!.status).toBe('pending');
    // Row-level security holds under all of it.
    for (const t of ['table_requests', 'table_codes', 'storefront_changes'])
      expect((await runtime.db.execute(sql.raw(`select 1 from ${t}`))).rows).toHaveLength(0);
  });

  it('a table’s code never reaches a log', async () => {
    const { logSerializers } = await import('../src/app');
    const line = JSON.stringify(
      logSerializers.req({ method: 'GET', url: `/${SLUG}/t/${seven.code}`, headers: {} } as never),
    );
    expect(line).not.toContain(seven.code);
  });
});

describe('the report', () => {
  it('says who answered what and how fast, by trading day and scope, and agrees with the bills', async () => {
    const yes = await placed();
    const { order } = (await accept(yes.id)).json();
    const no = await placed({ code: three.code });
    await ok(
      api('POST', `/table-requests/${no.id}/reject`, manager, { reason: 'Sold out tonight' }),
    );
    await placed({ code: three.code });
    const day = order.openedAt.slice(0, 10);
    const url = (from: string, to: string) =>
      `/businesses/${biz}/table-orders-report?from=${from}&to=${to}`;
    const near = (n: number) =>
      new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
    const r = await ok<Record<string, unknown> & { rows: Record<string, unknown>[] }>(
      api('GET', url(near(-1), near(1)), owner),
    );
    expect(r).toMatchObject({
      requests: 3,
      accepted: 1,
      rejected: 1,
      expired: 0,
      waiting: 1,
      acceptedMinor: order.totalMinor,
    });
    const accepted = r.rows.find((x) => x.status === 'accepted')!;
    expect(accepted).toMatchObject({
      tableName: 'Q7',
      items: `2 × ${plain.name}, 1 × ${other.name}`,
      byName: ORG_A.staffName,
      orderId: order.id,
      orderNumber: order.orderNumber,
      billMissing: false,
    });
    expect(accepted.seconds).toBeGreaterThanOrEqual(0);
    expect(r.rows.find((x) => x.status === 'rejected')).toMatchObject({
      rejectReason: 'Sold out tonight',
      byName: ORG_A.manager!.name,
      orderId: null,
    });
    expect(
      (await ok<{ requests: number }>(api('GET', url(near(-9), near(-5)), owner))).requests,
    ).toBe(0);
  });
});
