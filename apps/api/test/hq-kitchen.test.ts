import { schema } from '@tably/db/pg';
import {
  HQ_KITCHEN_RELAY_VERSION,
  newId,
  type HqKitchenAsked,
  type HqKitchenBoard,
  type KitchenAlerts,
  type KitchenBoard,
  type KitchenTicket,
  type Order,
} from '@tably/domain';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../src/db';
import { bearer, createTestApp, loginAs, ORG_A, ORG_B, resetDatabase, STAFF_PIN } from './helpers';

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
const owners = createDb(process.env.DATABASE_OWNER_URL!);
const PASSWORD = 'member-password-1';
const { org, business: biz, location: loc, staffMembership: sam } = ORG_A.ids;

const api = (
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
  url: string,
  payload?: unknown,
  token = owner,
) =>
  ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: bearer(token),
    payload: payload as never,
  });
const kds = (method: 'GET' | 'POST', url: string, payload?: unknown) =>
  ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: { 'x-device-token': kdsToken },
    payload: payload as never,
  });
type Answer = ReturnType<typeof api>;

async function ok<T = { id: string }>(res: Answer, status = 200): Promise<T> {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  return r.json() as T;
}
async function refusal(res: Answer) {
  const r = await res;
  return [r.statusCode, r.json().error?.code as string];
}

let kdsToken: string;
let tables: string[];
const station = { pasta: '', grill: '' };
const item = { rigatoni: '', burger: '', fries: '' };

/** A person who signs in to HQ. */
async function member(displayName: string, roleKey: string, locationId: string | null) {
  const email = `${displayName.toLowerCase().replace(/\W/g, '')}@alpha.test`;
  await ok(
    api('POST', '/staff', { displayName, roleKey, locationId, email, password: PASSWORD }),
    201,
  );
  return loginAs(ctx.app, email, PASSWORD);
}

/** A bill at a table, sent to the kitchen. */
async function bill(table: number, items: [string, number][]): Promise<Order> {
  const o = await ok<Order>(
    api('POST', '/orders', {
      locationId: loc,
      type: 'dine_in',
      tableId: tables[table - 1],
      covers: 2,
    }),
    201,
  );
  for (const [menuItemId, quantity] of items)
    await ok(api('POST', `/orders/${o.id}/lines`, { menuItemId, quantity }), 201);
  return (await ok<{ order: Order }>(api('POST', `/orders/${o.id}/send`, {}))).order;
}
const lineOf = (o: Order, name: string) => o.lines.find((l) => l.name === name)!;
const ticketOf = (o: Order, name: string) =>
  `/locations/${loc}/kitchen-tickets/${lineOf(o, name).ticketId}`;
const board = (token = owner) =>
  ok<HqKitchenBoard>(api('GET', `/locations/${loc}/kitchen-board`, undefined, token));
const steps = (o: Order, ...all: [name: string, from: string, to: string][]) => ({
  steps: all.map(([name, from, to]) => ({ lineId: lineOf(o, name).id, from, to })),
});
/** Everything on that item's ticket is cooked, then bumped. */
async function finish(o: Order, name: string): Promise<KitchenTicket> {
  const { ticketId } = lineOf(o, name);
  const all = o.lines.filter((l) => l.ticketId === ticketId);
  await ok(
    api('POST', `${ticketOf(o, name)}/steps`, {
      steps: all.map((l) => ({ lineId: l.id, from: 'sent', to: 'ready' })),
    }),
  );
  return ok<KitchenTicket>(api('POST', `${ticketOf(o, name)}/bump`));
}
const pay = (o: Order) =>
  ok(api('POST', `/orders/${o.id}/payments`, { method: 'card', amountMinor: o.totalMinor }), 201);
/** What a tap in the kitchen may never change. */
const books = async () =>
  (
    await owners.db.execute<Record<string, string>>(
      `select (select sum(version) from orders) as versions, (select count(*) from journal_entries) as entries,
        (select count(*) from stock_movements) as moves, (select count(*) from payments) as payments` as never,
    )
  ).rows[0];

beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
  await owners.pool.end();
});

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const { code } = await ok<{ code: string }>(
    api('POST', '/devices/pairing-codes', { locationId: loc, kind: 'kds', name: 'Pass' }),
    201,
  );
  kdsToken = (
    await ok<{ deviceToken: string }>(
      ctx.app.inject({ method: 'POST', url: '/api/v1/devices/pair', payload: { code } }),
    )
  ).deviceToken;
  const made = async (url: string, body: object) => (await ok(api('POST', url, body), 201)).id;
  const taxCategoryId = await made(`/businesses/${biz}/tax-categories`, {
    name: 'Tax',
    ratePpm: 80_000,
  });
  const categoryId = await made(`/businesses/${biz}/menu-categories`, { name: 'Mains' });
  station.pasta = await made(`/businesses/${biz}/stations`, { name: 'Pasta' });
  station.grill = await made(`/businesses/${biz}/stations`, { name: 'Grill' });
  const dish = (name: string, stationId: string) =>
    made(`/businesses/${biz}/menu-items`, {
      categoryId,
      taxCategoryId,
      stationId,
      name,
      basePriceMinor: 1_500,
    });
  item.rigatoni = await dish('Rigatoni', station.pasta);
  item.burger = await dish('Burger', station.grill);
  item.fries = await dish('Fries', station.grill);
  tables = [];
  for (const name of ['1', '2', '3', '4'])
    tables.push(await made(`/locations/${loc}/tables`, { name, seats: 4 }));
});

describe('HQ kitchen pages: who sees them', () => {
  it('are for people with the POS at that location, signed in to HQ', async () => {
    const second = (await ok(api('POST', '/locations', { businessId: biz, name: 'Second' }), 201))
      .id;
    const waiter = await member('Wanda', 'staff', loc);
    const books = await member('Bea', 'bookkeeper', null);
    const a = await bill(1, [[item.burger, 1]]);
    const calls = (at: string, token: string) =>
      [
        api('GET', `/locations/${at}/kitchen-board`, undefined, token),
        api('POST', `/locations/${at}/kitchen-recall`, {}, token),
        ...['bump', 'served'].map((w) =>
          api(
            'POST',
            `/locations/${at}/kitchen-tickets/${lineOf(a, 'Burger').ticketId}/${w}`,
            {},
            token,
          ),
        ),
      ] as Answer[];
    const codes = async (answers: Answer[]) =>
      (await Promise.all(answers)).map((r) => r.statusCode);
    expect(await codes(calls(loc, books))).toEqual([403, 403, 403, 403]);
    expect(await codes(calls(second, waiter))).toEqual([403, 403, 403, 403]);
    expect(await codes(calls(ORG_B.ids.location, owner))).toEqual([404, 404, 404, 404]);
    // A ticket is changed at its own location only.
    expect((await codes(calls(second, owner))).slice(2)).toEqual([404, 404]);
    // A till's PIN session has the kitchen's own screens.
    const pin = await ok<{ accessToken: string }>(
      ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/pin-login',
        headers: { 'x-device-token': ORG_A.deviceToken },
        payload: { membershipId: sam, pin: STAFF_PIN },
      }),
    );
    expect(await codes(calls(loc, pin.accessToken))).toEqual([403, 403, 403, 403]);
    expect((await board(waiter)).tickets).toHaveLength(1);
    // No money on it.
    expect(JSON.stringify(await board())).not.toMatch(/minor|price|total/i);
  });
});

describe('HQ kitchen pages without a Relay', () => {
  it('show what the kitchen screen shows, and change it by its rules, with the name of who served', async () => {
    const a = await bill(1, [
      [item.burger, 1],
      [item.fries, 2],
      [item.rigatoni, 1],
    ]);
    const before = await books();
    const same = async () => {
      const screen = await ok<KitchenBoard>(kds('GET', '/kds/board'));
      // Every part of the kitchen screen's board, and only the clock may be a moment later.
      expect(screen.numbers).toHaveLength(3);
      expect(await board()).toMatchObject({ ...screen, now: expect.any(String) });
    };
    await same();
    expect(await board()).toMatchObject({
      link: 'cloud',
      relayTooOld: false,
      relaySeenAt: null,
      asked: [],
      olderTicketIds: [],
      readyTickets: [],
    });

    // Start cooking: both items at once. Tapped twice, the first time counts.
    const start = steps(a, ['Burger', 'sent', 'preparing'], ['Fries', 'sent', 'preparing']);
    const [first, again] = await Promise.all([
      ok<KitchenTicket>(api('POST', `${ticketOf(a, 'Burger')}/steps`, start)),
      ok<KitchenTicket>(api('POST', `${ticketOf(a, 'Burger')}/steps`, start)),
    ]);
    expect(again.lines).toEqual(first.lines);
    expect(first.lines.every((l) => l.kitchen!.preparingAt && !l.kitchen!.readyAt)).toBe(true);
    await same();

    // Finish cooking: one is being made, the other was put back by the kitchen. Both are ready, so the ticket is done.
    await ok(
      kds('POST', `/kds/tickets/${first.id}/lines/${lineOf(a, 'Fries').id}/state`, {
        from: 'preparing',
        to: 'sent',
      }),
    );
    // What the page showed is no longer so for the fries: they stay, and the ticket waits for them.
    const half = await ok<KitchenTicket>(
      api(
        'POST',
        `${ticketOf(a, 'Burger')}/steps`,
        steps(a, ['Burger', 'preparing', 'ready'], ['Fries', 'preparing', 'ready']),
      ),
    );
    expect(half.status).toBe('new');
    expect(half.lines.map((l) => !!l.kitchen!.readyAt)).toEqual([true, false]);
    const ready = await ok<KitchenTicket>(
      api('POST', `${ticketOf(a, 'Burger')}/steps`, steps(a, ['Fries', 'sent', 'ready'])),
    );
    expect(ready).toMatchObject({ status: 'done' });
    expect((await board()).readyTickets.map((t) => t.id)).toEqual([ready.id]);
    await same();

    // Bump the other station's, not before it is finished; bring it back, bump it again.
    expect(await refusal(api('POST', `${ticketOf(a, 'Rigatoni')}/bump`))).toEqual([
      409,
      'NOT_READY',
    ]);
    expect((await finish(a, 'Rigatoni')).bumpedAt).not.toBeNull();
    const back = await ok<KitchenTicket>(api('POST', `/locations/${loc}/kitchen-recall`));
    expect(back).toMatchObject({ status: 'done', bumpedAt: null, lines: [{ name: 'Rigatoni' }] });
    // "Finish cooking" is not a bump: the kitchen screen and HQ's display both show it until somebody bumps it.
    const both = [ready.id, back.id].sort();
    expect((await board()).toBump.map((t) => t.id).sort()).toEqual(both);
    const screen = await ok<KitchenBoard>(kds('GET', '/kds/board'));
    expect(screen.toBump!.map((t) => t.id).sort()).toEqual(both);
    await Promise.all([1, 2].map(() => ok(api('POST', `${ticketOf(a, 'Rigatoni')}/bump`))));
    expect((await board()).readyTickets).toHaveLength(2);
    expect((await board()).toBump.map((t) => t.id)).toEqual([ready.id]);

    const chef = await member('Pat Chef', 'staff', loc);
    const served = await ok<KitchenTicket>(
      api('POST', `${ticketOf(a, 'Burger')}/served`, {}, chef),
    );
    expect(served.lines.map((l) => l.kitchen!.servedByName)).toEqual(['Pat Chef', 'Pat Chef']);
    // Served twice: still by the first.
    await ok(api('POST', `${ticketOf(a, 'Burger')}/served`));
    const now = await ok<Order>(api('GET', `/orders/${a.id}`));
    expect(lineOf(now, 'Fries').kitchen!.servedByName).toBe('Pat Chef');
    expect((await board()).readyTickets.map((t) => t.lines[0]!.name)).toEqual(['Rigatoni']);
    await same();
    expect(await books()).toEqual(before);
    expect({ ...now, lines: now.lines.map(({ kitchen: _k, ...l }) => l) }).toEqual({
      ...a,
      lines: a.lines.map(({ kitchen: _k, ...l }) => l),
    });
  });

  it('do with one item what the kitchen screen does: a tap, its undo, "Can\'t make this" and its way back', async () => {
    const a = await bill(1, [
      [item.burger, 1],
      [item.fries, 1],
    ]);
    const before = await books();
    const at = `${ticketOf(a, 'Burger')}/steps`;
    const tap = async (from: string, to: string) => {
      const t = await ok<KitchenTicket>(api('POST', at, steps(a, ['Burger', from, to])));
      const k = t.lines.find((l) => l.name === 'Burger')!.kitchen!;
      return [!!k.preparingAt, !!k.readyAt];
    };
    expect(await tap('sent', 'preparing')).toEqual([true, false]);
    expect(await tap('preparing', 'ready')).toEqual([true, true]);
    expect(await tap('ready', 'preparing')).toEqual([true, false]);
    // Somebody else was first: nothing changes.
    expect(await tap('ready', 'sent')).toEqual([true, false]);
    expect(await tap('preparing', 'sent')).toEqual([false, false]);

    // Asked and taken back by the person who tapped it; each sent twice, done once.
    const manager = await member('Mona', 'manager', loc);
    const fries = lineOf(a, 'Fries').id;
    const ask = { id: newId(), reason: 'No potatoes', soldOut: false };
    const say = (step: object, token = owner) =>
      api('POST', at, { steps: [{ lineId: fries, ...step }] }, token);
    const open = (await board()).soldOutItems;
    const [first, again] = await Promise.all([
      ok<KitchenTicket>(say({ ask }, manager)),
      ok<KitchenTicket>(say({ ask }, manager)),
    ]);
    expect(again).toEqual(first);
    const asked = (t: KitchenTicket) => t.lines.find((l) => l.id === fries)!.kitchen!.ask;
    expect(asked(first)).toMatchObject({
      id: ask.id,
      reason: ask.reason,
      byName: 'Mona',
      status: 'open',
    });
    expect((await board()).soldOutItems).toEqual(open);
    // The kitchen screen shows it, and may take it back too.
    const screen = await ok<KitchenBoard>(kds('GET', '/kds/board'));
    expect(asked(screen.tickets[0]!)).toEqual(asked(first));
    expect(asked(await ok<KitchenTicket>(say({ withdraw: ask.id })))).toMatchObject({
      status: 'withdrawn',
      answeredByName: ORG_A.ownerName,
    });
    await ok(say({ withdraw: ask.id }));

    // "Mark it sold out too" is for who may change the menu here; the others can ask without it.
    const waiter = await member('Wanda', 'staff', loc);
    const out = { ...ask, id: newId(), soldOut: true };
    expect(await refusal(say({ ask: out }, waiter))).toEqual([403, 'MISSING_PERMISSION']);
    expect((await board()).soldOutItems).toEqual([]);
    await ok(say({ ask: out }, manager));
    expect((await board()).soldOutItems.map((i) => i.id)).toEqual([item.fries]);
    expect(await books()).toEqual(before);
  });

  it('refuse a step the kitchen has not, an item of another ticket, and one the waiter has to answer about', async () => {
    const a = await bill(1, [
      [item.burger, 1],
      [item.fries, 1],
      [item.rigatoni, 1],
    ]);
    const at = `${ticketOf(a, 'Burger')}/steps`;
    for (const [from, to] of [
      ['ready', 'served'],
      ['served', 'ready'],
      ['sent', 'sent'],
    ] as const)
      expect(await refusal(api('POST', at, steps(a, ['Burger', from, to])))).toEqual([
        400,
        'VALIDATION_ERROR',
      ]);
    // All of them or none.
    expect(
      await refusal(
        api(
          'POST',
          at,
          steps(a, ['Burger', 'sent', 'preparing'], ['Rigatoni', 'sent', 'preparing']),
        ),
      ),
    ).toEqual([409, 'ITEM_MOVED']);
    await ok(
      kds(
        'POST',
        `/kds/tickets/${lineOf(a, 'Fries').ticketId}/lines/${lineOf(a, 'Fries').id}/cant-make`,
        {
          id: newId(),
          reason: 'No potatoes',
          soldOut: true,
        },
      ),
    );
    expect(
      await refusal(
        api('POST', at, steps(a, ['Burger', 'sent', 'preparing'], ['Fries', 'sent', 'preparing'])),
      ),
    ).toEqual([409, 'ASK_OPEN']);
    const shown = (await board()).tickets.find((t) => t.lines.some((l) => l.name === 'Burger'))!;
    expect(shown.lines.map((l) => l.kitchen?.preparingAt ?? null)).toEqual([null, null]);
    // The rest can be finished; the ticket is not bumped until the waiter answered.
    const rest = await ok<KitchenTicket>(api('POST', at, steps(a, ['Burger', 'sent', 'ready'])));
    expect(rest.status).toBe('new');
    expect(rest.lines.map((l) => !!l.kitchen!.readyAt)).toEqual([true, false]);
    expect(await refusal(api('POST', `${ticketOf(a, 'Burger')}/bump`))).toEqual([409, 'NOT_READY']);
    // The kitchen marked it sold out; "Back on" is for who may change the menu here.
    const [out] = (await board()).soldOutItems;
    expect(out).toMatchObject({ id: item.fries, name: 'Fries', stationName: 'Grill' });
    expect(Date.now() - Date.parse(out!.since!)).toBeLessThan(60_000);
    const waiter = await member('Wanda', 'staff', loc);
    const on = `/locations/${loc}/items/${item.fries}/availability`;
    expect(await refusal(api('PUT', on, { isAvailable: true }, waiter))).toEqual([
      403,
      'MISSING_PERMISSION',
    ]);
    await ok(api('PUT', on, { isAvailable: true }));
    expect((await board()).soldOutItems).toEqual([]);
  });

  it('name apart what waits to be served, what is from an earlier day, and what has no station', async () => {
    // Paid before the food was ready: it still has to be brought. Paid after: it was eaten.
    const early = await bill(1, [[item.burger, 1]]);
    await pay(early);
    await finish(early, 'Burger');
    const eaten = await bill(2, [[item.burger, 1]]);
    await finish(eaten, 'Burger');
    await pay(eaten);
    let now = await board();
    expect(now.readyTickets.map((t) => t.orderId)).toEqual([early.id]);
    // The tills say the same.
    const pin = await ok<{ accessToken: string }>(
      ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/pin-login',
        headers: { 'x-device-token': ORG_A.deviceToken },
        payload: { membershipId: sam, pin: STAFF_PIN },
      }),
    );
    const { bills } = await ok<KitchenAlerts>(
      ctx.app.inject({
        url: `/api/v1/locations/${loc}/kitchen-alerts`,
        headers: { ...bearer(pin.accessToken), 'x-device-token': ORG_A.deviceToken },
      }),
    );
    expect(bills.filter((b) => b.ready.length).map((b) => b.orderId)).toEqual([early.id]);

    // Yesterday's: one left open, one finished and never served, one finished and never bumped.
    const open = await bill(2, [[item.rigatoni, 1]]);
    const done = await bill(3, [[item.rigatoni, 1]]);
    await finish(done, 'Rigatoni');
    const left = await bill(4, [[item.rigatoni, 1]]);
    await ok(
      api(
        'POST',
        `${ticketOf(left, 'Rigatoni')}/steps`,
        steps(left, ['Rigatoni', 'sent', 'ready']),
      ),
    );
    await owners.db
      .update(schema.kitchenTickets)
      .set({ sentAt: sql`done_at - interval '90 seconds'` })
      .where(eq(schema.kitchenTickets.orderId, early.id));
    for (const o of [open, done, left])
      await owners.db
        .update(schema.orders)
        .set({ tradingDay: '2026-01-02' })
        .where(eq(schema.orders.id, o.id));
    now = await board();
    expect(now.tickets.map((t) => t.orderId)).toEqual([open.id]);
    expect(now.toBump.map((t) => t.orderId)).toEqual([left.id]);
    expect(now.olderTicketIds).toEqual([...now.tickets, ...now.toBump].map((t) => t.id));
    // On the kitchen screen the same, and its stations count them apart.
    const screen = await ok<KitchenBoard>(kds('GET', '/kds/board'));
    expect(screen.olderTicketIds).toEqual(now.olderTicketIds);
    expect(screen.location.timezone).toBe(now.location.timezone);
    expect(screen.numbers).toEqual(now.numbers);
    expect(now.numbers.map((n) => [n.stationId, n.new, n.ready, n.older])).toEqual([
      // Food of a closed bill is in `readyTickets` only.
      [station.grill, 0, 0, 0],
      [station.pasta, 0, 0, 2],
      [null, 0, 0, 0],
    ]);
    expect(now.readyTickets.map((t) => t.orderId)).toEqual([early.id]);
    // Averages are today's: two burgers, one of them a minute and a half.
    const pace = (id: string | null) =>
      now.stationPace.find((p) => p.stationId === id)!.averageSeconds;
    expect(pace(station.pasta)).toBeNull();
    expect(pace(station.grill)).toBeGreaterThanOrEqual(45);
    expect(pace(station.grill)).toBe(now.averageTicketSeconds);
    expect(pace(null)).toBeNull();

    // A station that was removed: its tickets count as the ones without.
    await ok(api('PATCH', `/stations/${station.grill}`, { isActive: false }));
    now = await board();
    expect(now.stations.map((s) => s.name)).toEqual(['Pasta']);
    expect(pace(null)).toBeGreaterThanOrEqual(45);
  });
});

describe('HQ kitchen pages at a location with a Relay', () => {
  /** A Relay as the cloud knows it; `relay-sync.test.ts` has the real one. */
  async function relay(version: string | null = HQ_KITCHEN_RELAY_VERSION, seen = new Date()) {
    const [device] = await owners.db
      .insert(schema.devices)
      .values({
        orgId: org,
        businessId: biz,
        locationId: loc,
        kind: 'relay',
        name: 'Back office PC',
        tokenHash: 'hq-kitchen-relay',
        lastSeenAt: seen,
      })
      .returning();
    await owners.db
      .insert(schema.relayStreams)
      .values({ deviceId: device!.id, orgId: org, locationId: loc, softwareVersion: version });
    return device!.id;
  }
  const commands = () => owners.db.select().from(schema.hqKitchenCommands);

  it('write down what was tapped, once per ticket, and change nothing themselves', async () => {
    const a = await bill(1, [
      [item.burger, 1],
      [item.rigatoni, 1],
    ]);
    const id = await relay();
    const before = { ...(await board()), now: '' };
    expect(before).toMatchObject({
      link: 'relay',
      relayTooOld: false,
      relaySeenAt: expect.any(String),
      asked: [],
    });

    const start = steps(a, ['Burger', 'sent', 'preparing']);
    const tapped = await Promise.all(
      [1, 2].map(() => api('POST', `${ticketOf(a, 'Burger')}/steps`, start)),
    );
    expect(tapped.map((r) => r.statusCode).sort()).toEqual([202, 409]);
    const asked = tapped.find((r) => r.statusCode === 202)!.json() as HqKitchenAsked;
    expect(asked).toMatchObject({ status: 'waiting', action: 'steps', detail: null });
    expect(tapped.find((r) => r.statusCode === 409)!.json().error.code).toBe('ASKED');
    // Other tickets and the recall are free.
    await ok(api('POST', `${ticketOf(a, 'Rigatoni')}/bump`), 202);
    await ok(api('POST', `/locations/${loc}/kitchen-recall`), 202);
    expect(await refusal(api('POST', `/locations/${loc}/kitchen-recall`))).toEqual([409, 'ASKED']);
    const now = await board();
    expect({ ...now, now: '', asked: [] }).toEqual(before);
    expect(now.asked).toHaveLength(3);
    expect(now.asked.find((x) => x.ticketId === asked.ticketId)).toEqual(asked);
    expect((await commands()).map((c) => [c.action, c.requestedByName, c.status])).toEqual(
      expect.arrayContaining([['steps', ORG_A.ownerName, 'waiting']]),
    );
    // Looking is noted for the Relay, which then syncs more often; not with every read.
    const watched = async () =>
      (await owners.db.select().from(schema.relayStreams)).find((s) => s.deviceId === id)!
        .kitchenWatchedAt;
    const at = await watched();
    expect(at).not.toBeNull();
    await board();
    expect(await watched()).toEqual(at);

    // A ticket of nobody is not asked about, and a wrong step is not either.
    expect(await refusal(api('POST', `/locations/${loc}/kitchen-tickets/${newId()}/bump`))).toEqual(
      [404, 'NOT_FOUND'],
    );
    expect(
      await refusal(
        api('POST', `${ticketOf(a, 'Burger')}/steps`, steps(a, ['Burger', 'ready', 'served'])),
      ),
    ).toEqual([400, 'VALIDATION_ERROR']);
  });

  it("hand over one item's tap as it is; who may not change the menu cannot have it marked sold out", async () => {
    const a = await bill(1, [
      [item.burger, 1],
      [item.fries, 1],
      [item.rigatoni, 1],
    ]);
    await relay();
    const lineId = lineOf(a, 'Fries').id;
    const ask = { id: newId(), reason: 'No potatoes', soldOut: true };
    const waiter = await member('Wanda', 'staff', loc);
    const url = `${ticketOf(a, 'Fries')}/steps`;
    expect(await refusal(api('POST', url, { steps: [{ lineId, ask }] }, waiter))).toEqual([
      403,
      'MISSING_PERMISSION',
    ]);
    expect(await commands()).toEqual([]);
    await ok(api('POST', url, { steps: [{ lineId, ask }] }), 202);
    await ok(
      api('POST', `${ticketOf(a, 'Rigatoni')}/steps`, {
        steps: [{ lineId: lineOf(a, 'Rigatoni').id, withdraw: ask.id }],
      }),
      202,
    );
    expect((await commands()).map((c) => c.steps)).toEqual(
      expect.arrayContaining([
        [{ lineId, ask }],
        [{ lineId: lineOf(a, 'Rigatoni').id, withdraw: ask.id }],
      ]),
    );
  });

  it('stop asking after a minute and say so; then the button works again', async () => {
    const a = await bill(1, [[item.burger, 1]]);
    await relay();
    const first = await ok<HqKitchenAsked>(api('POST', `${ticketOf(a, 'Burger')}/bump`), 202);
    const ago = (ms: number) =>
      owners.db
        .update(schema.hqKitchenCommands)
        .set({ createdAt: new Date(Date.now() - ms) })
        .where(eq(schema.hqKitchenCommands.id, first.id));
    await ago(61_000);
    expect((await board()).asked).toMatchObject([{ id: first.id, status: 'expired' }]);
    const second = await ok<HqKitchenAsked>(api('POST', `${ticketOf(a, 'Burger')}/bump`), 202);
    // The latest tap of the ticket is the one the page is told about.
    expect((await board()).asked).toMatchObject([{ id: second.id, status: 'waiting' }]);
    await owners.db
      .update(schema.hqKitchenCommands)
      .set({ status: 'refused', detail: 'This item moved to another ticket', endedAt: new Date() })
      .where(eq(schema.hqKitchenCommands.id, second.id));
    expect((await board()).asked).toMatchObject([
      { id: second.id, status: 'refused', detail: 'This item moved to another ticket' },
    ]);
    // Ended a day ago: cleared with the next tap.
    await owners.db
      .update(schema.hqKitchenCommands)
      .set({ endedAt: new Date(Date.now() - 25 * 3_600_000) })
      .where(eq(schema.hqKitchenCommands.id, first.id));
    await ok(api('POST', `${ticketOf(a, 'Burger')}/bump`), 202);
    expect((await commands()).map((c) => c.id)).not.toContain(first.id);
  });

  it('only show while the Relay is away or too old; "Back on" works anyway', async () => {
    const a = await bill(1, [[item.burger, 1]]);
    await ok(
      api('PUT', `/locations/${loc}/items/${item.fries}/availability`, { isAvailable: false }),
    );
    const id = await relay('0.1.10');
    expect(await board()).toMatchObject({ link: 'relay', relayTooOld: true });
    const last = new Date(Date.now() - 121_000);
    const bump = () => refusal(api('POST', `${ticketOf(a, 'Burger')}/bump`));
    expect(await bump()).toEqual([409, 'RELAY_TOO_OLD']);
    await owners.db
      .update(schema.devices)
      .set({ lastSeenAt: last })
      .where(eq(schema.devices.id, id));
    // How old the picture is: since the Relay was last heard.
    expect(await board()).toMatchObject({
      link: 'relay_offline',
      relaySeenAt: last.toISOString(),
    });
    expect(await bump()).toEqual([409, 'RELAY_OFFLINE']);
    expect(await refusal(api('POST', `/locations/${loc}/kitchen-recall`))).toEqual([
      409,
      'RELAY_OFFLINE',
    ]);
    expect(await commands()).toEqual([]);
    await ok(
      api('PUT', `/locations/${loc}/items/${item.fries}/availability`, { isAvailable: true }),
    );
    expect((await board()).soldOutItems).toEqual([]);
  });
});
