import { readFileSync } from 'node:fs';
import { schema } from '@tably/db/pg';
import {
  newId,
  type KitchenAlerts,
  type KitchenBoard,
  type KitchenReport,
  type KitchenTicket,
  type LiveFloor,
  type Order,
  type OrderAudit,
  type OrderDetails,
  type PosMenu,
  type ShiftReport,
  type VoidsRefundsReport,
} from '@tably/domain';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../src/db';
import {
  afternoonAt,
  bearer,
  createTestApp,
  loginAs,
  MANAGER_PIN,
  ORG_A,
  ORG_B,
  resetDatabase,
  STAFF_PIN,
} from './helpers';

// Phase 10 part 4: preparing, ready and served per item, the alerts, "Can't make this" and the start page, in the cloud.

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
type Answer = Promise<{ statusCode: number; body: string; json: () => unknown }>;
const api = (method: Method, url: string, token: string, body?: unknown): Answer =>
  ctx.app.inject({ method, url: `/api/v1${url}`, headers: bearer(token), payload: body as never });
const device = (method: Method, url: string, body?: unknown, token = kds): Answer =>
  ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: { 'x-device-token': token },
    payload: body as never,
  });
async function ok<T = { id: string }>(res: Answer, status = 200): Promise<T> {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  return r.json() as T;
}
async function fails(res: Answer, status: number, code: string) {
  const r = await res;
  const { error } = r.json() as { error?: { code: string; message: string } };
  expect([r.statusCode, error?.code], r.body).toEqual([status, code]);
  return error!;
}

let owner: string;
/** Sam and Nora are waiters, Mia is the manager. */
let sam: string;
let nora: string;
let mia: string;
let kds: string;
let burger: string;
let soup: string;
let beer: string;
let grill: string;
let bar: string;
let tables: string[];

const hq = <T = { id: string }>(url: string, body: unknown, status = 201) =>
  ok<T>(api('POST', url, owner, body), status);
const signIn = async (membershipId: string, pin: string) =>
  (
    await ok<{ accessToken: string }>(
      device('POST', '/auth/pin-login', { membershipId, pin }, ORG_A.deviceToken),
    )
  ).accessToken;
async function pairKds(locationId: string, name: string) {
  const { code } = await hq<{ code: string }>('/devices/pairing-codes', {
    locationId,
    kind: 'kds',
    name,
  });
  return (await ok<{ deviceToken: string }>(device('POST', '/devices/pair', { code }, 'x')))
    .deviceToken;
}

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const tax = await hq(`/businesses/${biz}/tax-categories`, { name: 'Sales tax', ratePpm: 88_750 });
  const cat = await hq(`/businesses/${biz}/menu-categories`, { name: 'All' });
  grill = (await hq(`/businesses/${biz}/stations`, { name: 'Grill' })).id;
  bar = (await hq(`/businesses/${biz}/stations`, { name: 'Bar' })).id;
  const item = async (name: string, basePriceMinor: number, stationId: string | null) =>
    (
      await hq(`/businesses/${biz}/menu-items`, {
        categoryId: cat.id,
        taxCategoryId: tax.id,
        name,
        basePriceMinor,
        stationId,
      })
    ).id;
  burger = await item('Burger', 1_250, grill);
  soup = await item('Soup', 799, grill);
  beer = await item('Beer', 533, bar);
  tables = [];
  for (const name of ['1', '2', '3'])
    tables.push((await hq(`/locations/${loc}/tables`, { name, area: 'Main' })).id);
  await hq('/staff', { displayName: 'Nora', roleKey: 'staff', locationId: loc, pin: PIN_TWO });
  const [n] = await owners.db
    .select({ id: schema.memberships.id })
    .from(schema.memberships)
    .innerJoin(schema.users, eq(schema.users.id, schema.memberships.userId))
    .where(eq(schema.users.displayName, 'Nora'));
  sam = await signIn(SAM, STAFF_PIN);
  nora = await signIn(n!.id, PIN_TWO);
  mia = await signIn(ORG_A.manager!.membershipId, MANAGER_PIN);
  kds = await pairKds(loc, 'Pass');
});

/** A bill at a table with these items, all sent. */
async function bill(table: number | null, items: [string, number][], token = sam) {
  const o = await ok<Order>(
    api('POST', '/orders', token, {
      locationId: loc,
      ...(table === null
        ? { type: 'takeaway' }
        : { type: 'dine_in', tableId: tables[table - 1], covers: 2 }),
    }),
    201,
  );
  return more(o, items, token);
}
async function more(o: { id: string }, items: [string, number][], token = sam) {
  for (const [menuItemId, quantity] of items)
    await ok(api('POST', `/orders/${o.id}/lines`, token, { menuItemId, quantity }), 201);
  return (await ok<{ order: Order }>(api('POST', `/orders/${o.id}/send`, token, {}))).order;
}
const read = (o: { id: string }) => ok<Order>(api('GET', `/orders/${o.id}`, sam));
const board = (token = kds) => ok<KitchenBoard>(device('GET', '/kds/board', undefined, token));
const lineOf = (o: { lines: Order['lines'] }, name: string) =>
  o.lines.find((l) => l.name === name)!;
/** Where an item is on the kitchen's screen. */
const url = (o: Order, name: string) => {
  const l = lineOf(o, name);
  return `/kds/tickets/${l.ticketId}/lines/${l.id}`;
};
const step = (o: Order, name: string, from: string, to: string) =>
  device('POST', `${url(o, name)}/state`, { from, to });
/** Two taps. */
async function cook(o: Order, name: string) {
  await ok(step(o, name, 'sent', 'preparing'));
  return ok<KitchenTicket>(step(o, name, 'preparing', 'ready'));
}
const bump = (o: Order, name: string) =>
  ok<KitchenTicket>(device('POST', `/kds/tickets/${lineOf(o, name).ticketId}/bump`));
/** The big button of each lane: every item of the ticket that `name` is on, from what the screen shows. */
async function steps(o: Order, name: string, to: 'preparing' | 'ready') {
  const shown = (await board()).tickets.find((t) => t.id === lineOf(o, name).ticketId)!;
  return device('POST', `/kds/tickets/${shown.id}/steps`, {
    steps: shown.lines
      .filter((l) => l.status === 'sent' && !l.kitchen?.readyAt)
      .map((l) => ({ lineId: l.id, from: l.kitchen?.preparingAt ? 'preparing' : 'sent', to })),
  });
}
const start = (o: Order, name: string) => ok<KitchenTicket>(steps(o, name, 'preparing'));
const finish = (o: Order, name: string) => ok<KitchenTicket>(steps(o, name, 'ready'));
const bumpReady = (o: Order, name: string) =>
  device('POST', `/kds/tickets/${lineOf(o, name).ticketId}/bump`, { ready: true });
const recall = () => ok<KitchenTicket>(device('POST', '/kds/recall'));
const ask = (o: Order, name: string, id = newId(), extra: object = {}) =>
  device('POST', `${url(o, name)}/cant-make`, { id, reason: 'Sold out', ...extra });
const serve = (o: { id: string }, token: string, body: object = { served: true }) =>
  api('POST', `/orders/${o.id}/served`, token, body);
const alerts = (token = sam) =>
  ok<KitchenAlerts>(api('GET', `/locations/${loc}/kitchen-alerts`, token));
const takeOff = (o: Order, name: string, askId: string, token = sam, version = o.version) =>
  api('POST', `/orders/${o.id}/lines/${lineOf(o, name).id}/void`, token, { version, askId });
const keep = (o: Order, name: string, askId: string, token = sam) =>
  api('POST', `/orders/${o.id}/lines/${lineOf(o, name).id}/keep`, token, { askId });
const pay = (o: Order, amountMinor = o.balanceMinor) =>
  ok(api('POST', `/orders/${o.id}/payments`, sam, { method: 'card', amountMinor }), 201);
const ticket = async (id: string) =>
  (
    await owners.db.select().from(schema.kitchenTickets).where(eq(schema.kitchenTickets.id, id))
  )[0]!;
/** The bill without the kitchen's part, with its version: what no tap may change. */
const billOnly = (o: Order) => ({
  ...o,
  lines: o.lines.map(({ kitchen: _kitchen, ...l }) => l),
});
const books = async () =>
  Promise.all(
    [
      schema.journalEntries,
      schema.journalLines,
      schema.payments,
      schema.stockMovements,
      schema.stockLevels,
      schema.stockDeductionIssues,
    ].map((t) => owners.db.$count(t)),
  );

// ─── one item ───────────────────────────────────────────────────────────────

describe('preparing, ready and served, for each item', () => {
  it('goes forward and back by a tap, and the ticket is done when nothing is left to make', async () => {
    const o = await bill(1, [
      [burger, 1],
      [soup, 2],
      [beer, 1],
    ]);
    expect(lineOf(o, 'Burger').kitchen ?? null).toBeNull();
    let t = await ok<KitchenTicket>(step(o, 'Burger', 'sent', 'preparing'));
    expect(t.lines.find((l) => l.name === 'Burger')!.kitchen).toMatchObject({
      preparingAt: expect.any(String),
      readyAt: null,
    });
    // A wrong tap, taken back.
    t = await ok(step(o, 'Burger', 'preparing', 'sent'));
    expect(t.lines.find((l) => l.name === 'Burger')!.kitchen!.preparingAt).toBeNull();
    expect((await cook(o, 'Burger')).status).toBe('new');
    t = await cook(o, 'Soup');
    expect(t.status).toBe('done');
    // The time of the ticket is the time of its last item.
    const soupLine = t.lines.find((l) => l.name === 'Soup')!;
    expect(t.doneAt).toBe(soupLine.kitchen!.readyAt);
    expect((await board()).tickets.map((x) => x.stationId)).toEqual([bar]);
    // Undo after the last tap brings the ticket back.
    t = await ok(step(o, 'Soup', 'ready', 'preparing'));
    expect([t.status, t.doneAt]).toEqual(['new', null]);
    expect((await board()).tickets).toHaveLength(2);
    // Steps the kitchen cannot take.
    await fails(step(o, 'Soup', 'sent', 'ready'), 400, 'VALIDATION_ERROR');
    await fails(step(o, 'Soup', 'served', 'ready'), 400, 'VALIDATION_ERROR');
  });

  it('bumps what is left, and recall brings the ticket back with its food still ready', async () => {
    const o = await bill(1, [
      [burger, 1],
      [soup, 1],
    ]);
    await cook(o, 'Burger');
    const burgerReady = lineOf(await read(o), 'Burger').kitchen!.readyAt;
    const done = await bump(o, 'Soup');
    expect(done.status).toBe('done');
    expect(lineOf(await read(o), 'Burger').kitchen!.readyAt).toBe(burgerReady);
    // Bumped twice: nothing changes.
    expect((await bump(o, 'Soup')).doneAt).toBe(done.doneAt);
    const back = await ok<KitchenTicket>(device('POST', '/kds/recall'));
    expect(back).toMatchObject({ status: 'done', doneAt: done.doneAt, bumpedAt: null });
    const kitchen = Object.fromEntries(back.lines.map((l) => [l.name, l.kitchen!.readyAt]));
    expect(kitchen).toEqual({ Burger: burgerReady, Soup: done.doneAt });
  });

  it('never brings back a ticket whose food was served: the one before it comes', async () => {
    const first = await bill(1, [[burger, 1]]);
    const second = await bill(2, [[soup, 1]]);
    await bump(first, 'Burger');
    await bump(second, 'Soup');
    await ok(serve(second, sam));
    const back = await ok<KitchenTicket>(device('POST', '/kds/recall'));
    expect(back.orderId).toBe(first.id);
    await fails(device('POST', '/kds/recall'), 404, 'NOTHING_TO_RECALL');
  });

  it('counts a tap of two screens at once, and a bump beside it, once', async () => {
    const o = await bill(1, [
      [burger, 1],
      [soup, 1],
    ]);
    await Promise.all([1, 2, 3].map(() => ok(step(o, 'Burger', 'sent', 'preparing'))));
    const [a, b, c] = await Promise.all([
      ok<KitchenTicket>(step(o, 'Burger', 'preparing', 'ready')),
      ok<KitchenTicket>(step(o, 'Burger', 'preparing', 'ready')),
      bump(o, 'Soup'),
    ]);
    const now = lineOf(await read(o), 'Burger').kitchen!;
    expect(now.readyAt).not.toBeNull();
    expect((await ticket(lineOf(o, 'Burger').ticketId!)).status).toBe('done');
    // Whoever was second got what the first one made of it.
    for (const t of [a, b, c]) {
      const readyAt = t.lines.find((l) => l.name === 'Burger')!.kitchen!.readyAt;
      expect([now.readyAt, null]).toContain(readyAt);
    }
  });

  it('is done when the last item left is voided; recall leaves out a ticket nobody cooked', async () => {
    let o = await bill(1, [
      [burger, 1],
      [soup, 1],
    ]);
    await cook(o, 'Burger');
    const ready = lineOf(await read(o), 'Burger').kitchen!.readyAt;
    o = await ok(
      api('POST', `/orders/${o.id}/lines/${lineOf(o, 'Soup').id}/void`, sam, {
        version: o.version,
        reason: 'Changed their mind',
        approval,
      }),
    );
    const t = await ticket(lineOf(o, 'Burger').ticketId!);
    expect([t.status, t.doneAt!.toISOString()]).toEqual(['done', ready]);
    // A ticket whose only item was voided is done, without a time: it is in no average and is not brought back.
    let other = await bill(2, [[burger, 1]]);
    other = await ok(
      api('DELETE', `/orders/${other.id}/lines/${lineOf(other, 'Burger').id}?reason=Wrong`, mia),
    );
    const none = await ticket(lineOf(other, 'Burger').ticketId!);
    expect([none.status, none.doneAt]).toEqual(['done', null]);
    const b = await board();
    expect([b.tickets.length, b.doneToday]).toEqual([0, 1]);
    // The cooked one waits for its bump, the other has nothing anybody would fetch.
    expect(b.toBump!.map((x) => x.orderId)).toEqual([o.id]);
    await fails(device('POST', '/kds/recall'), 404, 'NOTHING_TO_RECALL');
    await bump(o, 'Burger');
    expect((await ok<KitchenTicket>(device('POST', '/kds/recall'))).orderId).toBe(o.id);
  });

  it('is served by a waiter, one item or all of them, and taken back; never what is not ready', async () => {
    const o = await bill(1, [
      [burger, 1],
      [soup, 1],
      [beer, 1],
    ]);
    const [b, s, d] = ['Burger', 'Soup', 'Beer'].map((n) => lineOf(o, n).id);
    await bump(o, 'Burger');
    await fails(serve(o, sam, { served: true, lineIds: [d] }), 409, 'NOT_READY');
    let now = await ok<Order>(serve(o, sam, { served: true, lineIds: [b] }));
    expect(lineOf(now, 'Burger').kitchen).toMatchObject({
      servedAt: expect.any(String),
      servedByName: ORG_A.staffName ?? expect.any(String),
    });
    expect(lineOf(now, 'Soup').kitchen!.servedAt).toBeNull();
    // Everything ready; what was served keeps who served it.
    const by = lineOf(now, 'Burger').kitchen!.servedByName;
    now = await ok(serve(o, nora));
    expect(lineOf(now, 'Soup').kitchen!.servedByName).toBe('Nora');
    expect(lineOf(now, 'Burger').kitchen!.servedByName).toBe(by);
    expect(lineOf(now, 'Beer').kitchen ?? null).toBeNull();
    // Served twice at once: once.
    now = await ok(serve(o, nora, { served: false, lineIds: [s] }));
    expect(lineOf(now, 'Soup').kitchen).toMatchObject({ servedAt: null, servedByName: null });
    await Promise.all([ok(serve(o, nora)), ok(serve(o, sam)), ok(serve(o, sam))]);
    expect(lineOf(await read(o), 'Soup').kitchen!.servedAt).not.toBeNull();
    // The kitchen's undo comes too late once it is on the table.
    const late = await ok<KitchenTicket>(step(o, 'Soup', 'ready', 'sent'));
    expect(late.status).toBe('done');
    await fails(serve(o, sam, { served: false }), 400, 'VALIDATION_ERROR');
    await fails(serve(o, sam, { served: true, lineIds: [newId()] }), 404, 'NOT_FOUND');
  });

  it('may be marked served on a colleague’s protected bill, which stays closed to other changes', async () => {
    await ok(api('PATCH', `/locations/${loc}`, owner, { protectWaiterBills: true }));
    const o = await bill(1, [[burger, 1]]);
    await bump(o, 'Burger');
    await fails(
      api('POST', `/orders/${o.id}/lines`, nora, { menuItemId: beer, quantity: 1 }),
      403,
      'NOT_YOUR_BILL',
    );
    expect(lineOf(await ok<Order>(serve(o, nora)), 'Burger').kitchen!.servedByName).toBe('Nora');
    const id = newId();
    const more1 = await more(o, [[soup, 1]]);
    await ok(ask(more1, 'Soup', id));
    // Keeping changes nothing on the bill; taking it off does.
    await fails(takeOff(more1, 'Soup', id, nora), 403, 'NOT_YOUR_BILL');
    await ok(keep(more1, 'Soup', id, nora));
  });
});

// ─── the three lanes ────────────────────────────────────────────────────────

describe('a finished ticket', () => {
  const waiting = async () => (await board()).toBump!.map((t) => t.orderId);

  it('waits on the kitchen screen until it is bumped; the waiter is told when it is finished', async () => {
    const o = await bill(1, [
      [burger, 1],
      [soup, 1],
    ]);
    let t = await start(o, 'Burger');
    expect(t.lines.every((l) => l.kitchen!.preparingAt && !l.kitchen!.readyAt)).toBe(true);
    // Not before it is finished.
    await fails(bumpReady(o, 'Burger'), 409, 'NOT_READY');
    expect((await alerts()).bills).toEqual([]);
    t = await finish(o, 'Burger');
    expect(t).toMatchObject({ status: 'done', bumpedAt: null });
    expect(t.doneAt).not.toBeNull();
    let b = await board();
    expect([b.tickets, b.toBump!.map((x) => x.id), b.doneToday]).toEqual([[], [t.id], 1]);
    expect((await alerts()).bills[0]!.ready).toHaveLength(2);
    const row = b.numbers!.find((n) => n.stationId === grill)!;
    expect([row.new, row.preparing, row.ready]).toEqual([0, 0, 1]);

    const bumped = await ok<KitchenTicket>(bumpReady(o, 'Burger'));
    // The bump is only the bump: the ticket was done when its last item was ready.
    expect(bumped).toMatchObject({ status: 'done', doneAt: t.doneAt });
    expect(bumped.bumpedAt).not.toBeNull();
    b = await board();
    expect([b.tickets, b.toBump, b.doneToday]).toEqual([[], [], 1]);
    expect(b.averageTicketSeconds).not.toBeNull();
    expect((await alerts()).bills[0]!.ready).toHaveLength(2);
  });

  it('is started, finished and bumped once, whoever taps and however often', async () => {
    const o = await bill(1, [
      [burger, 1],
      [soup, 1],
    ]);
    const id = lineOf(o, 'Burger').ticketId!;
    const all = (from: string, to: string) =>
      device('POST', `/kds/tickets/${id}/steps`, {
        steps: ['Burger', 'Soup'].map((n) => ({ lineId: lineOf(o, n).id, from, to })),
      });
    await Promise.all([1, 2, 3].map(() => ok(all('sent', 'preparing'))));
    const preparing = lineOf(await read(o), 'Soup').kitchen!.preparingAt;
    await ok(all('sent', 'preparing'));
    expect(lineOf(await read(o), 'Soup').kitchen!.preparingAt).toBe(preparing);
    const ready = await Promise.all([1, 2].map(() => ok<KitchenTicket>(all('preparing', 'ready'))));
    expect(ready[0]!.doneAt).toBe(ready[1]!.doneAt);
    const taps = await Promise.all([1, 2, 3].map(() => ok<KitchenTicket>(bumpReady(o, 'Soup'))));
    expect(new Set(taps.map((t) => t.bumpedAt)).size).toBe(1);
    // Another screen brought it back meanwhile. A tap meant for the first bump bumps it again; nothing is counted twice.
    expect((await recall()).id).toBe(id);
    await ok(bumpReady(o, 'Soup'));
    expect((await board()).doneToday).toBe(1);
  });

  it('comes back with Recall as it was, and an undo sends it to the cooks again', async () => {
    const first = await bill(1, [[burger, 1]]);
    const second = await bill(2, [[soup, 1]]);
    await finish(first, 'Burger');
    await finish(second, 'Soup');
    // Bumped the other way round than they were finished: the last bump counts.
    await ok(bumpReady(second, 'Soup'));
    await ok(bumpReady(first, 'Burger'));
    const back = await recall();
    expect(back).toMatchObject({ orderId: first.id, status: 'done', bumpedAt: null });
    expect(await waiting()).toEqual([first.id]);
    const again = await ok<KitchenTicket>(step(first, 'Burger', 'ready', 'sent'));
    expect(again).toMatchObject({ status: 'new', doneAt: null, bumpedAt: null });
    expect((await board()).tickets.map((t) => t.orderId)).toEqual([first.id]);
    // An undo after the bump (another screen still showed it) brings it back too.
    await finish(first, 'Burger');
    await ok(bumpReady(first, 'Burger'));
    await ok(step(first, 'Burger', 'ready', 'sent'));
    expect((await ticket(lineOf(first, 'Burger').ticketId!)).bumpedAt).toBeNull();
    expect((await recall()).orderId).toBe(second.id);
  });

  it('leaves by itself when all of it is served, voided or cancelled', async () => {
    let a = await bill(1, [
      [burger, 1],
      [soup, 1],
    ]);
    const c = await bill(2, [[burger, 1]]);
    await finish(a, 'Burger');
    await finish(c, 'Burger');
    await ok(serve(a, sam, { served: true, lineIds: [lineOf(a, 'Burger').id] }));
    expect(await waiting()).toEqual([a.id, c.id]);
    await ok(serve(a, sam));
    expect(await waiting()).toEqual([c.id]);
    // Served completely: Recall leaves it alone, and "not served after all" brings it back to the kitchen.
    await fails(device('POST', '/kds/recall'), 404, 'NOTHING_TO_RECALL');
    await ok(serve(a, sam, { served: false, lineIds: [lineOf(a, 'Soup').id] }));
    expect(await waiting()).toEqual([a.id, c.id]);
    a = await read(a);
    for (const name of ['Burger', 'Soup'])
      a = await ok(
        api('POST', `/orders/${a.id}/lines/${lineOf(a, name).id}/void`, sam, {
          version: a.version,
          reason: 'Cold',
          approval,
        }),
      );
    expect(await waiting()).toEqual([c.id]);
    await ok(api('POST', `/orders/${c.id}/cancel`, mia, {}));
    expect(await waiting()).toEqual([]);
  });

  it('stays while the bill is paid, and until the waiter answered about an item', async () => {
    const o = await bill(1, [
      [burger, 1],
      [soup, 1],
    ]);
    await pay(o);
    const id = newId();
    await ok(ask(o, 'Soup', id));
    const t = await ok<KitchenTicket>(
      device('POST', `/kds/tickets/${lineOf(o, 'Burger').ticketId}/steps`, {
        steps: [{ lineId: lineOf(o, 'Burger').id, from: 'sent', to: 'ready' }],
      }),
    );
    expect(t.status).toBe('new');
    await fails(bumpReady(o, 'Burger'), 409, 'NOT_READY');
    // An older screen's bump leaves it too.
    expect(await bump(o, 'Burger')).toMatchObject({ status: 'new', bumpedAt: null });
    await ok(device('POST', `${url(o, 'Soup')}/cant-make/withdraw`, { id }));
    await finish(o, 'Soup');
    expect(await waiting()).toEqual([o.id]);
  });

  it('is never shown as new by a screen from before, whose bump still takes it away', async () => {
    const o = await bill(1, [[burger, 1]]);
    await finish(o, 'Burger');
    // All such a screen reads.
    expect((await board()).tickets).toEqual([]);
    const p = await bill(2, [[soup, 1]]);
    const gone = await bump(p, 'Soup');
    expect(gone.status).toBe('done');
    expect(gone.bumpedAt).not.toBeNull();
    expect(await waiting()).toEqual([o.id]);
  });

  it('of before this does not come back, and nobody is asked to fetch yesterday’s food', async () => {
    const o = await bill(1, [[burger, 1]]);
    await finish(o, 'Burger');
    const id = lineOf(o, 'Burger').ticketId!;
    const migration = readFileSync(
      new URL('../../../packages/db/migrations/pg/0175_ticket_bumped.sql', import.meta.url),
      'utf8',
    );
    await owners.pool.query(migration.slice(migration.indexOf('UPDATE "kitchen_tickets"')));
    const row = await ticket(id);
    expect(row.bumpedAt).toEqual(row.doneAt);
    expect(await waiting()).toEqual([]);
    await recall();
    expect(await waiting()).toEqual([o.id]);
    await owners.db
      .update(schema.kitchenTickets)
      .set({ doneAt: new Date(Date.now() - 25 * 3_600_000) })
      .where(eq(schema.kitchenTickets.id, id));
    expect(await waiting()).toEqual([]);
    await bump(o, 'Burger');
    await fails(device('POST', '/kds/recall'), 404, 'NOTHING_TO_RECALL');
  });

  it('is changed by its own location’s kitchen screens only', async () => {
    const o = await bill(1, [[burger, 1]]);
    const id = lineOf(o, 'Burger').ticketId!;
    const body = { steps: [{ lineId: lineOf(o, 'Burger').id, from: 'sent', to: 'preparing' }] };
    const venue = (await hq('/locations', { businessId: biz, name: 'Second venue' })).id;
    const there = await pairKds(venue, 'Other pass');
    await fails(device('POST', `/kds/tickets/${id}/steps`, body, there), 404, 'NOT_FOUND');
    await fails(
      device('POST', `/kds/tickets/${id}/bump`, { ready: true }, there),
      404,
      'NOT_FOUND',
    );
    await fails(
      device('POST', `/kds/tickets/${id}/steps`, body, ORG_A.deviceToken),
      403,
      'NOT_A_KITCHEN_DISPLAY',
    );
    const other = await bill(2, [[soup, 1]]);
    // An item of another ticket.
    const wrong = { steps: [{ lineId: lineOf(other, 'Soup').id, from: 'sent', to: 'preparing' }] };
    await fails(device('POST', `/kds/tickets/${id}/steps`, wrong), 409, 'ITEM_MOVED');
    await fails(device('POST', `/kds/tickets/${id}/steps`, { steps: [] }), 400, 'VALIDATION_ERROR');
  });
});

describe('the bill, the books and the stock', () => {
  it('are the same before and after every tap, request, answer and "served"', async () => {
    let o = await bill(1, [
      [burger, 2],
      [soup, 1],
      [beer, 1],
    ]);
    o = await read(o);
    const before = [billOnly(o), await books(), (await alerts()).bills.length];
    const id = newId();
    await ok(step(o, 'Burger', 'sent', 'preparing'));
    await ok(step(o, 'Burger', 'preparing', 'ready'));
    await ok(step(o, 'Burger', 'ready', 'preparing'));
    await ok(ask(o, 'Soup', id));
    await ok(keep(o, 'Soup', id));
    const again = newId();
    await ok(ask(o, 'Soup', again));
    await ok(device('POST', `${url(o, 'Soup')}/cant-make/withdraw`, { id: again }));
    await bump(o, 'Burger');
    await ok(device('POST', '/kds/recall'));
    await bump(o, 'Burger');
    await start(o, 'Beer');
    await finish(o, 'Beer');
    await ok(bumpReady(o, 'Beer'));
    await ok(serve(o, sam));
    await ok(serve(o, sam, { served: false, lineIds: [lineOf(o, 'Beer').id] }));
    const now = await read(o);
    expect([billOnly(now), await books()]).toEqual(before.slice(0, 2));
    expect(now.version).toBe(o.version);
    // A waiter who had the bill open all the time goes on without a conflict.
    await ok(api('PATCH', `/orders/${o.id}`, sam, { version: o.version, covers: 3 }));
  });
});

// ─── moving ─────────────────────────────────────────────────────────────────

describe('moving, joining and cutting', () => {
  it('takes the state along, and nothing goes back to the kitchen', async () => {
    const o = await bill(1, [
      [burger, 3],
      [soup, 1],
    ]);
    await cook(o, 'Burger');
    const other = await bill(2, [[beer, 1]]);
    const { id: lineId, ticketId } = lineOf(o, 'Burger');
    const { to, from } = await ok<{ from: Order; to: Order }>(
      api('POST', `/orders/${o.id}/move-items`, sam, {
        id: newId(),
        version: o.version,
        toOrderId: other.id,
        toVersion: other.version,
        lines: [{ lineId, quantity: 2 }],
      }),
    );
    // Cut in two: both parts are ready since the same moment.
    const [stays, goes] = [lineOf(from, 'Burger'), lineOf(to, 'Burger')];
    expect([stays.quantity, goes.quantity]).toEqual([1, 2]);
    expect(goes.kitchen).toEqual(stays.kitchen);
    // The part that went is a ticket with only ready food: done. The soup is still to be made.
    expect((await ticket(goes.ticketId!)).status).toBe('done');
    expect((await ticket(ticketId!)).status).toBe('new');
    expect((await board()).tickets.map((t) => t.lines.map((l) => l.name))).toEqual([
      ['Burger', 'Soup'],
      ['Beer'],
    ]);
    // The rest joins: the soup's ticket goes along as it is, with a question of the kitchen.
    const id = newId();
    await ok(ask(from, 'Soup', id));
    await ok(serve(to, sam, { served: true, lineIds: [goes.id] }));
    const [a, b] = [await read(from), await read(to)];
    const joined = await ok<Order>(
      api('POST', `/orders/${a.id}/merge`, sam, {
        id: newId(),
        toOrderId: b.id,
        version: a.version,
        toVersion: b.version,
      }),
    );
    expect(lineOf(joined, 'Soup').kitchen!.ask).toMatchObject({ id, status: 'open' });
    expect(
      joined.lines.filter((l) => l.name === 'Burger').map((l) => !!l.kitchen!.servedAt),
    ).toEqual(expect.arrayContaining([true, false]));
    // And it is answered on the bill it is on now.
    const off = await ok<Order>(takeOff(joined, 'Soup', id));
    expect(lineOf(off, 'Soup')).toMatchObject({ status: 'void', voidAskedByName: 'Pass' });
    expect((await board()).tickets).toHaveLength(1);
  });

  it('leaves a ticket done when only its open item goes, and never loses one between two screens', async () => {
    const o = await bill(1, [
      [burger, 1],
      [soup, 1],
    ]);
    await cook(o, 'Burger');
    const moved = await ok<{ from: Order; to: Order }>(
      api('POST', `/orders/${o.id}/move-items`, sam, {
        id: newId(),
        version: o.version,
        tableId: tables[2],
        lines: [{ lineId: lineOf(o, 'Soup').id, quantity: 1 }],
      }),
    );
    expect((await ticket(lineOf(moved.from, 'Burger').ticketId!)).status).toBe('done');
    const soupTicket = lineOf(moved.to, 'Soup').ticketId!;
    expect((await ticket(soupTicket)).status).toBe('new');
    // The kitchen's screen still shows the soup on the old ticket: its tap says so instead of changing anything.
    await fails(
      device(
        'POST',
        `/kds/tickets/${lineOf(o, 'Soup').ticketId}/lines/${lineOf(o, 'Soup').id}/state`,
        {
          from: 'sent',
          to: 'preparing',
        },
      ),
      404,
      'NOT_FOUND',
    );
    expect((await cook(moved.to, 'Soup')).status).toBe('done');
  });
});

// ─── the alerts ─────────────────────────────────────────────────────────────

describe('ready food on the till', () => {
  it('names the table, the items and whose it is, until it is served', async () => {
    const o = await bill(1, [
      [burger, 2],
      [beer, 1],
    ]);
    const away = await bill(null, [[soup, 1]], nora);
    expect((await alerts()).bills).toEqual([]);
    await cook(o, 'Burger');
    await bump(away, 'Soup');
    const now = await alerts(nora);
    expect(now.failedPrints).toBeNull();
    expect(Date.parse(now.signedInAt)).toBeLessThanOrEqual(Date.parse(now.now));
    expect(now.bills).toMatchObject([
      {
        orderId: o.id,
        tableName: '1',
        serverMembershipId: SAM,
        ready: [{ name: 'Burger', quantity: 2 }],
      },
      { orderId: away.id, tableId: null, ready: [{ name: 'Soup' }] },
    ]);
    // Handed over: it is the other waiter's now.
    await ok(serve(away, nora));
    expect((await alerts()).bills.map((b) => b.orderId)).toEqual([o.id]);
    // Paid with food still on its way: what is ready later is told, what was ready before is eaten.
    const open = await read(o);
    await pay(open);
    expect((await alerts()).bills).toEqual([]);
    await bump(o, 'Beer');
    expect((await alerts()).bills).toMatchObject([{ status: 'paid', ready: [{ name: 'Beer' }] }]);
  });

  it('is for the location’s own people only', async () => {
    await fails(
      api('GET', `/locations/${ORG_B.ids.location}/kitchen-alerts`, sam),
      404,
      'NOT_FOUND',
    );
    const other = await hq('/locations', { businessId: biz, name: 'Second' });
    await fails(api('GET', `/locations/${other.id}/kitchen-alerts`, sam), 403, 'OUT_OF_SCOPE');
    const o = await bill(1, [[burger, 1]]);
    // Another location's kitchen screen sees and changes nothing of it.
    const there = await pairKds(other.id, 'Other pass');
    expect((await board(there)).tickets).toEqual([]);
    for (const [path, body] of [
      [`${url(o, 'Burger')}/state`, { from: 'sent', to: 'preparing' }],
      [`${url(o, 'Burger')}/cant-make`, { id: newId(), reason: 'Sold out' }],
      [`${url(o, 'Burger')}/cant-make/withdraw`, { id: newId() }],
      [`/kds/tickets/${lineOf(o, 'Burger').ticketId}/bump`, undefined],
    ] as const)
      await fails(device('POST', path, body, there), 404, 'NOT_FOUND');
    // Neither does a till's device, nor another organisation's owner.
    await fails(
      device(
        'POST',
        `${url(o, 'Burger')}/state`,
        { from: 'sent', to: 'preparing' },
        ORG_A.deviceToken,
      ),
      403,
      'NOT_A_KITCHEN_DISPLAY',
    );
    const stranger = await loginAs(ctx.app, ORG_B.ownerEmail);
    await fails(serve(o, stranger), 404, 'NOT_FOUND');
    await fails(keep(o, 'Burger', newId(), stranger), 404, 'NOT_FOUND');
    // No price ever reaches the kitchen.
    expect(JSON.stringify(await board())).not.toMatch(/minor|price|total/i);
  });
});

// ─── "Can't make this" ──────────────────────────────────────────────────────

describe('"Can\'t make this"', () => {
  it('asks the waiter, whose yes takes the item off with the kitchen’s word instead of a PIN', async () => {
    const o = await bill(1, [
      [burger, 1],
      [soup, 1],
    ]);
    const id = newId();
    const t = await ok<KitchenTicket>(ask(o, 'Soup', id, { soldOut: true }));
    expect(t.lines.find((l) => l.name === 'Soup')!.kitchen!.ask).toMatchObject({
      id,
      reason: 'Sold out',
      byName: 'Pass',
      status: 'open',
    });
    // It is still on the bill, and nobody can order another.
    const asked = await read(o);
    expect([asked.totalMinor, lineOf(asked, 'Soup').status]).toEqual([o.totalMinor, 'sent']);
    const menu = await ok<PosMenu>(api('GET', `/locations/${loc}/menu`, sam));
    expect(menu.categories.flatMap((c) => c.items.map((i) => i.name))).not.toContain('Soup');
    expect((await alerts()).bills).toMatchObject([{ asks: [{ name: 'Soup', ask: { id } }] }]);
    // Bump leaves it: the ticket waits for the answer.
    expect((await bump(o, 'Burger')).status).toBe('new');
    await fails(step(o, 'Soup', 'sent', 'preparing'), 409, 'ASK_OPEN');
    // Without the request, or with another one, a waiter still needs the PIN.
    const line = lineOf(o, 'Soup').id;
    await fails(
      api('POST', `/orders/${o.id}/lines/${line}/void`, sam, {
        version: asked.version,
        reason: 'x',
      }),
      403,
      'APPROVAL_REQUIRED',
    );
    await fails(takeOff(asked, 'Soup', newId()), 409, 'ASK_ANSWERED');
    await fails(takeOff(asked, 'Burger', id), 409, 'ASK_ANSWERED');
    // Two tills at once, and one of them twice: off once.
    const answers = await Promise.all([
      takeOff(asked, 'Soup', id),
      takeOff(asked, 'Soup', id, nora),
      takeOff(asked, 'Soup', id),
    ]);
    expect(answers.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    const now = await read(o);
    expect(now.version).toBe(asked.version + 1);
    const off = lineOf(now, 'Soup');
    expect(off).toMatchObject({
      status: 'void',
      voidReason: 'Sold out',
      voidAskedByName: 'Pass',
      voidApprovedByName: null,
    });
    expect(off.kitchen!.ask).toMatchObject({ status: 'voided' });
    // Nothing is left to make.
    expect((await ticket(off.ticketId!)).status).toBe('done');
    await fails(keep(now, 'Soup', id), 409, 'ASK_ANSWERED');
    await fails(
      device('POST', `${url(o, 'Soup')}/cant-make/withdraw`, { id }),
      409,
      'ASK_ANSWERED',
    );

    // Every place that lists voids says who asked.
    const day = now.tradingDay;
    const report = await ok<VoidsRefundsReport>(
      api('GET', `/businesses/${biz}/voids-refunds?from=${day}&to=${day}`, owner),
    );
    expect(report.rows).toMatchObject([
      { reason: 'Sold out', approvedByName: null, askedByName: 'Pass' },
    ]);
    const audit = await ok<OrderAudit>(api('GET', `/businesses/${biz}/order-audit`, owner));
    expect(audit.rows).toMatchObject([{ kind: 'void', askedByName: 'Pass' }]);
    const details = await ok<OrderDetails>(api('GET', `/orders/${o.id}/details`, owner));
    expect(JSON.stringify(details)).toContain('Asked by the kitchen (Pass)');
  });

  it('is kept, taken back or asked again; the last request counts', async () => {
    const o = await bill(1, [[burger, 1]]);
    const id = newId();
    await Promise.all([ok(ask(o, 'Burger', id)), ok(ask(o, 'Burger', id))]);
    await fails(ask(o, 'Burger', newId()), 409, 'ASK_OPEN');
    // Two answers at once: one counts, and the other hears which.
    const [kept, back] = await Promise.all([
      keep(o, 'Burger', id),
      device('POST', `${url(o, 'Burger')}/cant-make/withdraw`, { id }),
    ]);
    expect([kept.statusCode, back.statusCode].sort()).toEqual([200, 409]);
    const { ask: first } = lineOf(await read(o), 'Burger').kitchen!;
    expect(['kept', 'withdrawn']).toContain(first!.status);
    // The same answer again is the same answer.
    await ok(
      first!.status === 'kept'
        ? keep(o, 'Burger', id, nora)
        : device('POST', `${url(o, 'Burger')}/cant-make/withdraw`, { id }),
    );
    expect(lineOf(await read(o), 'Burger').kitchen!.ask).toEqual(first);
    // The kitchen makes it after all.
    await cook(o, 'Burger');
    await fails(ask(o, 'Burger'), 409, 'ITEM_READY');
    // A manager's own void answers a request too.
    const two = await bill(2, [[soup, 1]]);
    const second = newId();
    await ok(ask(two, 'Soup', second));
    const off = await ok<Order>(
      api('POST', `/orders/${two.id}/lines/${lineOf(two, 'Soup').id}/void`, mia, {
        version: two.version,
        reason: 'Guest left',
      }),
    );
    expect(lineOf(off, 'Soup')).toMatchObject({
      voidReason: 'Guest left',
      voidAskedByName: null,
      kitchen: { ask: { status: 'voided' } },
    });
    await fails(
      device('POST', `${url(o, 'Burger')}/cant-make`, { id: newId(), reason: '  ' }),
      400,
      'VALIDATION_ERROR',
    );
  });

  it('follows the void rules on a bill that is paid or partly paid, and ends with a refund', async () => {
    let o = await bill(1, [
      [burger, 1],
      [soup, 1],
    ]);
    const id = newId();
    await ok(ask(o, 'Soup', id));
    // Paid so far for more than what would be left.
    await pay(o, o.totalMinor - 100);
    o = await read(o);
    await fails(takeOff(o, 'Soup', id), 409, 'BELOW_PAID');
    await pay(o);
    o = await read(o);
    expect(o.status).toBe('paid');
    const before = await books();
    await fails(takeOff(o, 'Soup', id), 409, 'ORDER_CLOSED');
    expect(await books()).toEqual(before);
    // The question stays on the till until it is answered or the money given back.
    expect((await alerts()).bills).toMatchObject([
      { status: 'paid', asks: [{ name: 'Soup', ask: { id } }] },
    ]);
    await ok(
      api('POST', `/orders/${o.id}/refunds`, mia, {
        method: 'card',
        reason: 'Sold out',
        lines: [{ lineId: lineOf(o, 'Soup').id, quantity: 1 }],
      }),
      201,
    );
    const now = lineOf(await read(o), 'Soup');
    expect([now.status, now.kitchen!.ask!.status]).toEqual(['sent', 'refunded']);
    expect((await alerts()).bills).toEqual([]);
    // Only the burger is left to make.
    expect((await bump(o, 'Burger')).status).toBe('done');
  });
});

// ─── the start page and the reports ─────────────────────────────────────────

describe('what counts tickets', () => {
  it('has a card per station and one for tickets without, for the current trading day', async () => {
    const of = async () =>
      Object.fromEntries((await board()).numbers!.map((n) => [n.stationId ?? 'none', n]));
    const a = await bill(1, [
      [burger, 1],
      [soup, 1],
      [beer, 1],
    ]);
    const b = await bill(2, [[burger, 1]]);
    await ok(step(a, 'Burger', 'sent', 'preparing'));
    expect(await of()).toMatchObject({
      [grill]: { new: 1, preparing: 1, ready: 0, urgent: 0, older: 0 },
      [bar]: { new: 1, preparing: 0 },
      none: { new: 0 },
    });
    await owners.db
      .update(schema.kitchenTickets)
      .set({ sentAt: new Date(Date.now() - 16 * 60_000) })
      .where(eq(schema.kitchenTickets.orderId, b.id));
    await bump(a, 'Burger');
    expect(await of()).toMatchObject({ [grill]: { new: 1, preparing: 0, ready: 1, urgent: 1 } });
    // Served, or the bill paid: no longer waiting.
    await ok(serve(a, sam, { served: true, lineIds: [lineOf(a, 'Burger').id] }));
    expect((await of())[grill]!.ready).toBe(1);
    await ok(serve(a, sam));
    expect((await of())[grill]!.ready).toBe(0);
    await bump(a, 'Beer');
    expect((await of())[bar]!.ready).toBe(1);
    await pay(await read(a));
    expect((await of())[bar]!.ready).toBe(0);
    // Yesterday's ticket nobody finished: named apart, in none of the numbers.
    await owners.db.execute(sql`alter table orders disable trigger user`);
    await owners.db
      .update(schema.orders)
      .set({ tradingDay: '2026-01-02' })
      .where(eq(schema.orders.id, b.id));
    await owners.db.execute(sql`alter table orders enable trigger user`);
    expect((await of())[grill]).toMatchObject({ new: 0, urgent: 0, older: 1 });
    expect((await board()).tickets).toHaveLength(1);
  });

  it('keeps the kitchen times and HQ’s live floor right, per item', async () => {
    // The ticket is sent ten minutes back below: just after the day starts at 04:00 that would be the day before.
    await afternoonAt(owners.db, loc);
    const o = await bill(1, [
      [burger, 1],
      [soup, 1],
    ]);
    const gone = await bill(2, [[burger, 1]]);
    await cook(o, 'Burger');
    const floor = async () =>
      (await ok<LiveFloor>(api('GET', `/locations/${loc}/live-floor`, owner))).tables.find(
        (t) => t.order?.id === o.id,
      )!.order!;
    const items = async () =>
      Object.fromEntries((await floor()).lines.map((l) => [l.name, l.stage]));
    expect(await items()).toEqual({ Burger: 'ready', Soup: 'cooking' });
    await cook(o, 'Soup');
    expect(await items()).toEqual({ Burger: 'ready', Soup: 'ready' });
    // Sent at a known time, and one ticket whose only item was voided.
    const { ticketId } = lineOf(o, 'Burger');
    const { doneAt } = await ticket(ticketId!);
    await owners.db
      .update(schema.kitchenTickets)
      .set({ sentAt: new Date(doneAt!.getTime() - 600_000) })
      .where(eq(schema.kitchenTickets.id, ticketId!));
    await ok(
      api('DELETE', `/orders/${gone.id}/lines/${lineOf(gone, 'Burger').id}?reason=Wrong`, mia),
    );
    const day = o.tradingDay;
    const report = await ok<KitchenReport>(
      api('GET', `/businesses/${biz}/kitchen-times?from=${day}&to=${day}`, owner),
    );
    expect(report.all).toMatchObject({ tickets: 1, averageSeconds: 600 });
    expect((await board()).averageTicketSeconds).toBe(600);
  });

  it('names who asked for a void in the drawer’s report', async () => {
    const shift = await ok(
      api('POST', `/locations/${loc}/shifts`, mia, { openingFloatMinor: 10_000 }),
      201,
    );
    const o = await bill(1, [
      [burger, 1],
      [soup, 1],
    ]);
    const id = newId();
    await ok(ask(o, 'Soup', id));
    await pay(await ok<Order>(takeOff(o, 'Soup', id)));
    const report = await ok<ShiftReport>(api('GET', `/shifts/${shift.id}/report`, mia));
    expect(report.voids).toMatchObject({ lines: [{ reason: 'Sold out', askedByName: 'Pass' }] });
  });
});

// ─── from before this change ────────────────────────────────────────────────

describe('tickets from before items had a state', () => {
  it('count as served when they were bumped, and are not brought back', async () => {
    const a = await bill(1, [
      [burger, 1],
      [soup, 1],
    ]);
    const open = await bill(2, [[burger, 1]]);
    const { ticketId } = lineOf(a, 'Burger');
    const doneAt = new Date('2026-12-30T18:00:00.123Z');
    await owners.db
      .update(schema.kitchenTickets)
      .set({ status: 'done', doneAt })
      .where(eq(schema.kitchenTickets.id, ticketId!));
    // Before the migration, or while an older API still ran: nothing is asked of anybody.
    expect((await alerts()).bills).toEqual([]);
    const file = new URL(
      '../../../packages/db/migrations/pg/0172_kitchen_states_before.sql',
      import.meta.url,
    );
    await owners.db.execute(sql.raw(readFileSync(file, 'utf8')));
    const at = doneAt.toISOString();
    expect((await read(a)).lines.map((l) => l.kitchen)).toEqual([
      { preparingAt: null, readyAt: at, servedAt: at, servedByName: null, ask: null },
      { preparingAt: null, readyAt: at, servedAt: at, servedByName: null, ask: null },
    ]);
    expect((await read(open)).lines[0]!.kitchen ?? null).toBeNull();
    expect((await alerts()).bills).toEqual([]);
    // They count as served, so the kitchen's Recall does not find the ticket.
    await owners.db
      .update(schema.kitchenTickets)
      .set({ bumpedAt: doneAt })
      .where(eq(schema.kitchenTickets.id, ticketId!));
    await fails(device('POST', '/kds/recall'), 404, 'NOTHING_TO_RECALL');
  });
});
