import { schema } from '@tably/db/sqlite';
import {
  formatMinor,
  newId,
  relayLogsSchema,
  relaySoftwareViewSchema,
  relaySyncLogSchema,
  type RelaySnapshot,
} from '@tably/domain';
import type { TicketReprintedEvent } from '@tably/pos-core';
import { asc } from 'drizzle-orm';
import { argon2id } from 'hash-wasm';
import { constants, createHash, publicEncrypt, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadRelayConfig } from '../src/config';
import { buildRelay } from '../src/server';
import { fakeCloud, identity, snapshot as baseSnapshot } from './fake-cloud';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const id = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const sha = (v: string) => createHash('sha256').update(v).digest('hex');
const L = identity.locationId;
const KITCHEN = id(100);
const BAR = id(101);
const TAX = id(102);
const BURGER = id(110);
const LEMONADE = id(111);
const REGULAR = id(170);
const STAFF_MEAL = id(171);
const MEDIUM = id(120);
const WELL = id(121);
const T1 = id(130);
const MARCO = id(140);
const ANA = id(141);
const TABLET = 'tablet-token';
const KDS = 'kds-token';
const NONE = 'none'; // NO_STATION

const pinHash = (pin: string) =>
  argon2id({
    password: pin,
    salt: randomBytes(16),
    parallelism: 1,
    iterations: 2,
    memorySize: 19456,
    hashLength: 32,
    outputType: 'encoded',
  });

let snapshot: RelaySnapshot;
beforeAll(async () => {
  snapshot = {
    ...baseSnapshot,
    menu: {
      ...baseSnapshot.menu,
      taxCategories: [{ id: TAX, name: 'Sales tax', ratePpm: 88_750 }],
      discounts: {
        list: [
          {
            id: REGULAR,
            name: 'Regular guest',
            kind: 'percent',
            value: 100_000,
            includesAlcohol: false,
          },
          {
            id: STAFF_MEAL,
            name: 'Staff meal',
            kind: 'percent',
            value: 500_000,
            includesAlcohol: false,
          },
        ],
        limit: { ppm: 100_000, maxMinor: 1_000 },
      },
      stations: [
        { id: KITCHEN, name: 'Kitchen' },
        { id: BAR, name: 'Bar' },
      ],
      categories: [
        {
          id: id(150),
          name: 'Mains',
          items: [
            {
              id: BURGER,
              name: 'Burger',
              description: null,
              priceMinor: 1200,
              taxCategoryId: TAX,
              stationId: KITCHEN,
              modifierGroups: [
                {
                  id: id(160),
                  name: 'Cook',
                  minSelect: 1,
                  maxSelect: 1,
                  options: [
                    { id: MEDIUM, name: 'Medium', priceDeltaMinor: 0 },
                    { id: WELL, name: 'Well done', priceDeltaMinor: 0 },
                  ],
                },
              ],
            },
            {
              id: LEMONADE,
              name: 'Lemonade',
              description: null,
              priceMinor: 400,
              taxCategoryId: TAX,
              stationId: BAR,
              modifierGroups: [],
            },
          ],
        },
      ],
    },
    revenueAccounts: { [BURGER]: id(170), [LEMONADE]: null },
    tables: [{ id: T1, name: 'T1', area: 'Main', seats: 4, posX: 10, posY: 10, isActive: true }],
    staff: [
      {
        membershipId: MARCO,
        userId: id(142),
        displayName: 'Marco Rossi',
        roleKey: 'server',
        permissions: ['pos:use', 'payments:take'],
        pinHash: await pinHash('1234'),
      },
      {
        membershipId: ANA,
        userId: id(143),
        displayName: 'Ana Costa',
        roleKey: 'manager',
        permissions: [
          'pos:use',
          'payments:take',
          'orders:void',
          'orders:discount',
          'customers:manage',
          'devices:manage',
        ],
        pinHash: await pinHash('4321'),
      },
    ],
    devices: [
      { id: id(180), name: 'Tablet 1', kind: 'terminal', tokenHash: sha(TABLET) },
      { id: id(181), name: 'Kitchen screen', kind: 'kds', tokenHash: sha(KDS) },
    ],
  };
});

function config(dir: string) {
  return loadRelayConfig({
    RELAY_DB_PATH: path.join(dir, 'relay.sqlite'),
    LOG_LEVEL: 'silent',
    RELAY_TERMINAL_DIST: path.join(dir, 'none'),
    RELAY_KDS_DIST: path.join(dir, 'none'),
    RELAY_CONSOLE_DIST: path.join(dir, 'none'),
  });
}

/** A Relay paired with the fake cloud, holding the snapshot above. */
async function pairedRelay(
  dir = mkdtempSync(path.join(tmpdir(), 'tably-relay-')),
  extra: Pick<Parameters<typeof buildRelay>[1] & object, 'printing'> = {},
) {
  if (!dirs.includes(dir)) dirs.push(dir);
  const cloud = fakeCloud(snapshot);
  const r = await buildRelay(config(dir), {
    fetch: cloud.fetch,
    startSync: false,
    startPairing: false,
    ...extra,
  });
  if (r.pairing.state.status !== 'paired') {
    await r.pairing.tick();
    cloud.claim();
    await r.pairing.tick();
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  await r.sync.tick();
  expect(r.hq.snapshot).not.toBeNull();

  const call = async (
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    url: string,
    opts: {
      token?: string;
      device?: string | null;
      body?: object;
      command?: string;
      headers?: Record<string, string>;
      cookie?: string;
    } = {},
  ) =>
    r.app.inject({
      method,
      url,
      headers: {
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts.command ? { 'x-command-id': opts.command } : {}),
        ...opts.headers,
        ...(opts.cookie ? { cookie: opts.cookie } : {}),
        // Every call carries a device token (§12); staff calls default to the tablet.
        ...(opts.device !== null && (opts.device ?? (opts.token ? TABLET : undefined))
          ? { 'x-device-token': opts.device ?? TABLET }
          : {}),
      },
      ...(opts.body ? { payload: opts.body } : {}),
    });
  const signIn = async (membershipId: string, pin: string) =>
    (
      await call('POST', '/api/v1/auth/pin-login', { device: TABLET, body: { membershipId, pin } })
    ).json().accessToken as string;
  const events = async () =>
    (await r.db.select().from(schema.outbox).orderBy(asc(schema.outbox.seq))).map((e) => ({
      seq: e.seq,
      kind: e.kind,
    }));
  /** A manager signed in on the console (plan §12): the session cookie. */
  const asManager = async () => {
    const res = await call('POST', '/relay/console/sign-in', {
      body: { membershipId: ANA, pin: '4321' },
    });
    expect(res.statusCode, res.body).toBe(200);
    return String(res.headers['set-cookie']).split(';')[0]!;
  };
  return { r, dir, call, signIn, events, asManager };
}

describe('relay terminal API', () => {
  it('answers 503 until it is paired and has its HQ data', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'tably-relay-'));
    dirs.push(dir);
    const r = await buildRelay(config(dir), {
      fetch: fakeCloud(snapshot).fetch,
      startSync: false,
      startPairing: false,
    });
    const res = await r.app.inject({ method: 'GET', url: '/api/v1/venue' });
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe('RELAY_NOT_READY');
    await r.app.close();
  });

  it('signs staff in offline with the PIN hashes from HQ, and locks after 5 wrong PINs', async () => {
    const { r, call, signIn, events } = await pairedRelay();
    expect((await call('GET', '/api/v1/venue')).json()).toEqual({
      mode: 'relay',
      relayName: identity.name,
      locationId: L,
      locationName: identity.locationName,
      approvalKey: expect.any(String),
      features: ['place', 'delivery'],
    });
    expect((await call('GET', '/api/v1/terminal/staff')).statusCode).toBe(401);
    const staff = (await call('GET', '/api/v1/terminal/staff', { device: TABLET })).json().staff;
    expect(staff).toEqual([
      {
        membershipId: ANA,
        displayName: 'Ana Costa',
        role: 'manager',
        // An older copy of HQ names no roles: the key stands in.
        roleName: 'manager',
        canApprove: true,
        approves: ['orders:void', 'orders:discount', 'customers:manage'],
        onShift: false,
      },
      {
        membershipId: MARCO,
        displayName: 'Marco Rossi',
        role: 'server',
        roleName: 'server',
        canApprove: false,
        approves: [],
        onShift: false,
      },
    ]);
    expect((await call('GET', '/api/v1/terminal/device', { device: TABLET })).json()).toMatchObject(
      { name: 'Tablet 1', kind: 'terminal', locationId: L },
    );

    const token = await signIn(MARCO, '1234');
    const claims = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString());
    expect(claims).toMatchObject({
      mid: MARCO,
      lid: L,
      perms: ['pos:use', 'payments:take'],
      did: id(180),
    });
    expect((await call('GET', `/api/v1/locations/${L}/menu`, { token })).statusCode).toBe(200);
    expect(
      (await call('GET', `/api/v1/locations/${L}/menu`, { token: `${token}x` })).statusCode,
    ).toBe(401);

    for (let i = 0; i < 5; i++) {
      const res = await call('POST', '/api/v1/auth/pin-login', {
        device: TABLET,
        body: { membershipId: MARCO, pin: '9999' },
      });
      expect(res.json().error.code).toBe('INVALID_PIN');
    }
    const locked = await call('POST', '/api/v1/auth/pin-login', {
      device: TABLET,
      body: { membershipId: MARCO, pin: '1234' },
    });
    expect(locked.statusCode).toBe(423);
    expect(await events()).toEqual([{ seq: 1, kind: 'pin.locked' }]);
    await r.app.close();
  });

  it('runs an order like the cloud: versions, pricing, send by station, void with approval', async () => {
    const { r, dir, call, signIn, events } = await pairedRelay();
    const token = await signIn(MARCO, '1234');
    const opened = await call('POST', '/api/v1/orders', {
      token,
      body: { locationId: L, type: 'dine_in', tableId: T1, covers: 2 },
    });
    expect(opened.statusCode).toBe(201);
    const order = opened.json();
    expect(order).toMatchObject({ orderNumber: 1, tableName: 'T1', version: 1, status: 'open' });
    const again = await call('POST', '/api/v1/orders', {
      token,
      body: { locationId: L, type: 'dine_in', tableId: T1, covers: 2 },
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toMatchObject({
      code: 'TABLE_OCCUPIED',
      details: { orderId: order.id },
    });

    const lines = `/api/v1/orders/${order.id}/lines`;
    const noCook = await call('POST', lines, { token, body: { version: 1, menuItemId: BURGER } });
    expect(noCook.json().error.code).toBe('MODIFIER_RULE');
    let o = (
      await call('POST', lines, {
        token,
        body: { version: 1, menuItemId: BURGER, quantity: 2, modifierOptionIds: [MEDIUM] },
      })
    ).json();
    o = (
      await call('POST', lines, { token, body: { version: o.version, menuItemId: LEMONADE } })
    ).json();
    // 2 x $12.00 + $4.00 = $28.00 before tax; 8.875% per line, half-even.
    expect(o).toMatchObject({
      version: 3,
      subtotalMinor: 2800,
      taxMinor: 213 + 36,
      pendingCount: 2,
    });
    const stale = await call('PATCH', `/api/v1/orders/${order.id}`, {
      token,
      body: { version: 1, covers: 3 },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('VERSION_CONFLICT');

    const lemonade = o.lines.find((l: { name: string }) => l.name === 'Lemonade');
    o = (
      await call('PATCH', `${lines}/${lemonade.id}`, {
        token,
        body: { version: o.version, quantity: 2 },
      })
    ).json();
    const sent = (
      await call('POST', `/api/v1/orders/${order.id}/send`, { token, body: { version: o.version } })
    ).json();
    expect(sent.ticketIds).toHaveLength(2); // kitchen and bar
    o = sent.order;
    expect(o.pendingCount).toBe(0);
    expect(
      (
        await call('PATCH', `${lines}/${lemonade.id}`, {
          token,
          body: { version: o.version, quantity: 3 },
        })
      ).json().error.code,
    ).toBe('LINE_SENT');
    expect(
      (await call('DELETE', `${lines}/${lemonade.id}?version=${o.version}&reason=Spilt`, { token }))
        .statusCode,
    ).toBe(403);

    const voidUrl = `${lines}/${lemonade.id}/void`;
    const wrongPin = await call('POST', voidUrl, {
      token,
      body: { version: o.version, reason: 'Spilt', approval: { membershipId: ANA, pin: '0000' } },
    });
    expect(wrongPin.statusCode).toBe(403);
    expect(wrongPin.json().error.code).toBe('INVALID_PIN');
    o = (
      await call('POST', voidUrl, {
        token,
        body: { version: o.version, reason: 'Spilt', approval: { membershipId: ANA, pin: '4321' } },
      })
    ).json();
    const voided = o.lines.find((l: { id: string }) => l.id === lemonade.id);
    expect(voided).toMatchObject({
      status: 'void',
      voidReason: 'Spilt',
      voidedByName: 'Marco Rossi',
      voidApprovedByName: 'Ana Costa',
    });
    expect(o.subtotalMinor).toBe(2400);

    expect(await events()).toEqual(
      [
        'order.opened',
        'order.items_added',
        'order.items_added',
        'order.line_changed',
        'order.sent',
        'order.line_voided',
      ].map((kind, i) => ({ seq: i + 1, kind })),
    );
    // The void event carries the reason, the approver and the whole order.
    const all = await r.db.select().from(schema.outbox).orderBy(asc(schema.outbox.seq));
    const last = all.at(-1);
    expect(last!.payload).toMatchObject({
      type: 'order.line_voided',
      reason: 'Spilt',
      approvedByName: 'Ana Costa',
      version: o.version,
      order: {
        id: order.id,
        lines: expect.arrayContaining([expect.objectContaining({ revenueAccountId: id(170) })]),
      },
      by: { membershipId: MARCO, deviceId: id(180) },
    });

    // The floor shows it, and it is all still there after a restart (offline).
    const floor = (await call('GET', `/api/v1/locations/${L}/floor`, { token })).json();
    expect(floor.tables[0].order).toMatchObject({
      id: order.id,
      totalMinor: 2400 + 213,
      allSent: true,
    });
    await r.app.close();
    const restarted = await pairedRelay(dir);
    const kept = (await restarted.call('GET', `/api/v1/orders/${order.id}`, { token })).json();
    expect(kept).toEqual(o);
    await restarted.r.app.close();
  });

  it('runs the kitchen screen: board, bump, recall, and 86 an item', async () => {
    const { r, call, signIn, events } = await pairedRelay();
    const token = await signIn(MARCO, '1234');
    const order = (
      await call('POST', '/api/v1/orders', { token, body: { locationId: L, type: 'takeaway' } })
    ).json();
    let o = (
      await call('POST', `/api/v1/orders/${order.id}/lines`, {
        token,
        body: { menuItemId: BURGER, modifierOptionIds: [WELL], note: 'No onion' },
      })
    ).json();
    await call('POST', `/api/v1/orders/${order.id}/send`, { token, body: { version: o.version } });

    expect((await call('GET', '/api/v1/kds/board', { device: TABLET })).json().error.code).toBe(
      'NOT_A_KITCHEN_DISPLAY',
    );
    const board = (await call('GET', '/api/v1/kds/board', { device: KDS })).json();
    expect(board).toMatchObject({
      location: { id: L, name: identity.locationName },
      courseNames: ['Starters', 'Mains', 'Desserts'],
      doneToday: 0,
    });
    expect(board.tickets).toHaveLength(1);
    expect(board.tickets[0]).toMatchObject({
      orderType: 'takeaway',
      serverName: 'Marco Rossi',
      stationId: KITCHEN,
      lines: [{ name: 'Burger', note: 'No onion', modifiers: ['Well done'] }],
    });
    const ticketId = board.tickets[0].id;
    const bumped = (
      await call('POST', `/api/v1/kds/tickets/${ticketId}/bump`, { device: KDS })
    ).json();
    expect(bumped.status).toBe('done');
    // Idempotent: a second screen bumping it gets the same answer and no second event.
    await call('POST', `/api/v1/kds/tickets/${ticketId}/bump`, { device: KDS });
    expect((await call('GET', '/api/v1/kds/board', { device: KDS })).json()).toMatchObject({
      tickets: [],
      doneToday: 1,
    });
    // Back on the screen with its food still ready.
    expect((await call('POST', '/api/v1/kds/recall', { device: KDS })).json()).toMatchObject({
      id: ticketId,
      status: 'done',
      bumpedAt: null,
    });
    expect((await call('GET', '/api/v1/kds/board', { device: KDS })).json()).toMatchObject({
      tickets: [],
      toBump: [{ id: ticketId }],
    });

    // 86 the burger: it leaves the POS menu at once, and cannot be added.
    const items = (await call('GET', '/api/v1/kds/items', { device: KDS })).json().items;
    expect(items.map((i: { name: string }) => i.name)).toEqual(['Burger', 'Lemonade']);
    expect(
      (
        await call('PUT', `/api/v1/kds/items/${BURGER}/availability`, {
          device: KDS,
          body: { isAvailable: false },
        })
      ).json(),
    ).toMatchObject({ id: BURGER, isAvailable: false });
    const menu = (await call('GET', `/api/v1/locations/${L}/menu`, { token })).json();
    expect(menu.categories[0].items.map((i: { name: string }) => i.name)).toEqual(['Lemonade']);
    o = (await call('GET', `/api/v1/orders/${order.id}`, { token })).json();
    const refused = await call('POST', `/api/v1/orders/${order.id}/lines`, {
      token,
      body: { version: o.version, menuItemId: BURGER, modifierOptionIds: [WELL] },
    });
    expect(refused.json().error.code).toBe('ITEM_UNAVAILABLE');

    expect((await events()).map((e) => e.kind)).toEqual([
      'order.opened',
      'order.items_added',
      'order.sent',
      'ticket.bumped',
      'ticket.recalled',
      'item.availability_set',
    ]);
    await r.app.close();
  });

  it('pairs a tablet with a one-time code from the console, offline', async () => {
    const { r, call, events, asManager } = await pairedRelay();
    const cookie = await asManager();
    const made = await call('POST', '/relay/tablet-codes', {
      cookie,
      body: { name: 'Bar tablet', kind: 'terminal' },
    });
    expect(made.statusCode).toBe(201);
    const { code, url } = made.json();
    expect(code).toMatch(/^\d{6}$/);
    expect(url).toMatch(new RegExp(`/terminal/\\?pair=${code}$`));
    // Only the venue PC's console may make codes.
    const remote = await r.app.inject({
      method: 'POST',
      url: '/relay/tablet-codes',
      remoteAddress: '192.168.1.50',
      payload: { name: 'X', kind: 'terminal' },
    });
    expect(remote.statusCode).toBe(403);

    const paired = await call('POST', '/api/v1/devices/pair', { body: { code } });
    expect(paired.statusCode).toBe(200);
    const { deviceToken, device } = paired.json();
    expect(device).toMatchObject({ name: 'Bar tablet', kind: 'terminal', locationId: L });
    expect((await call('GET', '/api/v1/terminal/device', { device: deviceToken })).json().id).toBe(
      device.id,
    );
    expect((await call('POST', '/api/v1/devices/pair', { body: { code } })).statusCode).toBe(404);
    const listed = (await call('GET', '/relay/tablets', { cookie })).json().tablets;
    expect(listed.map((t: { name: string; pairedOn: string }) => [t.name, t.pairedOn])).toEqual([
      ['Tablet 1', 'hq'],
      ['Kitchen screen', 'hq'],
      ['Bar tablet', 'relay'],
    ]);
    expect(await events()).toEqual([{ seq: 1, kind: 'device.paired' }]);
    await r.app.close();
  });

  it('has no drawer until one is opened, and cash waits for it', async () => {
    const { r, call, signIn } = await pairedRelay();
    const token = await signIn(MARCO, '1234');
    expect((await call('GET', `/api/v1/locations/${L}/shift`, { token })).json()).toEqual({
      shift: null,
    });
    const order = (
      await call('POST', '/api/v1/orders', { token, body: { locationId: L, type: 'takeaway' } })
    ).json();
    const pay = await call('POST', `/api/v1/orders/${order.id}/payments`, {
      token,
      body: { method: 'cash', amountMinor: 100, tenderedMinor: 100 },
    });
    // Nothing on it yet: pos-core answers first, like the cloud.
    expect(pay.statusCode).toBe(409);
    expect(pay.json().error.code).toBe('NOTHING_TO_PAY');
    await r.app.close();
  });

  it('answers a repeated command with the first result, so a retry after a lost answer applies once', async () => {
    const { r, call, signIn, events } = await pairedRelay();
    const token = await signIn(MARCO, '1234');
    const OPEN = randomUUID();
    const open = () =>
      call('POST', '/api/v1/orders', {
        token,
        command: OPEN,
        body: { locationId: L, type: 'dine_in', tableId: T1, covers: 2 },
      });
    const first = await open();
    expect(first.statusCode).toBe(201);
    // The answer never reached the tablet, which sends the same command again.
    const repeat = await open();
    expect(repeat.statusCode).toBe(201);
    expect(repeat.headers['x-command-replayed']).toBe('true');
    expect(repeat.json()).toEqual(first.json());
    const order = first.json();

    // Adding a line, twice, at once (the retry overtakes the first answer): one line.
    const ADD = randomUUID();
    const add = () =>
      call('POST', `/api/v1/orders/${order.id}/lines`, {
        token,
        command: ADD,
        body: { version: 1, menuItemId: LEMONADE, quantity: 2 },
      });
    const [a, b] = await Promise.all([add(), add()]);
    expect([a.statusCode, b.statusCode]).toEqual([201, 201]);
    expect(b.json()).toEqual(a.json());
    let o = (await call('GET', `/api/v1/orders/${order.id}`, { token })).json();
    expect(o).toMatchObject({ version: 2, lines: [{ name: 'Lemonade', quantity: 2 }] });

    // A refused change is not recorded: the same command can go again once it can succeed.
    const SEND = randomUUID();
    const stale = await call('POST', `/api/v1/orders/${order.id}/send`, {
      token,
      command: SEND,
      body: { version: 1 },
    });
    expect(stale.json().error.code).toBe('VERSION_CONFLICT');
    const send = () =>
      call('POST', `/api/v1/orders/${order.id}/send`, {
        token,
        command: SEND,
        body: { version: 2 },
      });
    expect((await send()).statusCode).toBe(200);
    expect((await send()).headers['x-command-replayed']).toBe('true');

    // Money: a card payment retried after a lost answer is taken once and the bill closes once.
    const PAY = randomUUID();
    const pay = () =>
      call('POST', `/api/v1/orders/${order.id}/payments`, {
        token,
        command: PAY,
        body: { method: 'card', amountMinor: o.totalMinor, reference: 'A1B2C3' },
      });
    o = (await call('GET', `/api/v1/orders/${order.id}`, { token })).json();
    const paid = await pay();
    expect(paid.statusCode).toBe(201);
    const paidAgain = await pay();
    expect(paidAgain.json()).toEqual(paid.json());
    o = (await call('GET', `/api/v1/orders/${order.id}`, { token })).json();
    expect(o).toMatchObject({ status: 'paid', balanceMinor: 0 });
    expect(o.payments).toHaveLength(1);

    // An id is one change: the same id on another path is refused.
    const reused = await call('PATCH', `/api/v1/orders/${order.id}`, {
      token,
      command: PAY,
      body: { version: o.version, covers: 3 },
    });
    expect(reused.statusCode).toBe(409);
    expect(reused.json().error.code).toBe('COMMAND_REUSED');

    expect((await events()).map((e) => e.kind)).toEqual([
      'order.opened',
      'order.items_added',
      'order.sent',
      'payment.captured',
    ]);
    await r.app.close();
  });

  it('keeps the order and line ids a tablet made while offline, and applies a queued change once', async () => {
    const { r, call, signIn, events } = await pairedRelay();
    const token = await signIn(MARCO, '1234');
    const ORDER = newId();
    const LINE = newId();
    const OPEN = randomUUID();
    const ADD = randomUUID();
    const open = () =>
      call('POST', '/api/v1/orders', {
        token,
        command: OPEN,
        body: { id: ORDER, locationId: L, type: 'dine_in', tableId: T1, covers: 2 },
      });
    // No version: a change made offline cannot know it (the Relay's order may have moved on).
    const add = () =>
      call('POST', `/api/v1/orders/${ORDER}/lines`, {
        token,
        command: ADD,
        body: { lineId: LINE, menuItemId: LEMONADE, quantity: 2 },
      });
    const first = await open();
    expect(first.statusCode, first.body).toBe(201);
    expect(first.json().id).toBe(ORDER);
    // The tablet's answer was lost on the way, so the queued change goes again with its command id.
    expect((await open()).headers['x-command-replayed']).toBe('true');
    expect((await add()).statusCode).toBe(201);
    expect((await add()).headers['x-command-replayed']).toBe('true');
    const o = (await call('GET', `/api/v1/orders/${ORDER}`, { token })).json();
    expect(o).toMatchObject({ id: ORDER, lines: [{ id: LINE, name: 'Lemonade', quantity: 2 }] });
    expect(await events()).toEqual([
      { seq: 1, kind: 'order.opened' },
      { seq: 2, kind: 'order.items_added' },
    ]);

    // A different command with an id that is already used is refused, not applied over the first.
    const clash = await call('POST', '/api/v1/orders', {
      token,
      command: randomUUID(),
      body: { id: ORDER, locationId: L, type: 'takeaway', covers: 1 },
    });
    expect([clash.statusCode, clash.json().error.code]).toEqual([409, 'ORDER_EXISTS']);
    const clashLine = await call('POST', `/api/v1/orders/${ORDER}/lines`, {
      token,
      command: randomUUID(),
      body: { lineId: LINE, menuItemId: LEMONADE, quantity: 1 },
    });
    expect([clashLine.statusCode, clashLine.json().error.code]).toEqual([409, 'LINE_EXISTS']);
    await r.app.close();
  });

  it('places a whole order in one go, once: opened, sent, discounted, or nothing at all', async () => {
    const { r, call, signIn, events } = await pairedRelay();
    const token = await signIn(MARCO, '1234');
    const place = (body: object, headers: Record<string, string> = {}, command = randomUUID()) =>
      call('POST', '/api/v1/orders/place', { token, command, headers, body });
    const line = (over: object = {}) => ({
      id: newId(),
      menuItemId: LEMONADE,
      unitPriceMinor: 400,
      quantity: 5,
      ...over,
    });
    const body = {
      id: newId(),
      locationId: L,
      type: 'dine_in',
      tableId: T1,
      covers: 2,
      lines: [
        line({ note: 'No ice' }),
        line({
          menuItemId: BURGER,
          unitPriceMinor: 1_200,
          quantity: 1,
          modifierOptionIds: [WELL],
          seat: 2,
          course: 2,
        }),
      ],
      discount: { discountId: REGULAR, kind: 'percent', value: 100_000 },
      // $32.00 less 10%, and its tax line by line.
      totalMinor: 2_880 + 160 + 96,
    };
    const refusals: [object, string][] = [
      [{ ...body, totalMinor: 3_000 }, 'MENU_CHANGED'],
      [{ ...body, lines: [line({ unitPriceMinor: 350 })] }, 'MENU_CHANGED'],
      [{ ...body, discount: { ...body.discount, value: 50_000 } }, 'DISCOUNT_CHANGED'],
      [
        {
          ...body,
          discount: { discountId: STAFF_MEAL, kind: 'percent', value: 500_000, reason: 'Late' },
        },
        'APPROVAL_REQUIRED',
      ],
      [
        {
          ...body,
          discount: {
            discountId: STAFF_MEAL,
            kind: 'percent',
            value: 500_000,
            reason: 'Late',
            approval: { membershipId: ANA, pin: '0000' },
          },
        },
        'INVALID_PIN',
      ],
      [{ ...body, customerId: id(199) }, 'NOT_FOUND'],
      [{ ...body, tableId: id(199) }, 'NOT_FOUND'],
      [{ ...body, locationId: id(199) }, 'OUT_OF_SCOPE'],
    ];
    for (const [no, code] of refusals) expect((await place(no)).json().error?.code).toBe(code);
    expect((await r.db.select().from(schema.liveOrders)).length).toBe(0);
    expect((await r.db.select().from(schema.liveTickets)).length).toBe(0);
    expect(await events()).toEqual([]);

    const command = randomUUID();
    const first = await place(body, {}, command);
    expect(first.statusCode, first.body).toBe(201);
    const order = first.json();
    expect(order).toMatchObject({
      id: body.id,
      orderNumber: 1,
      tableName: 'T1',
      version: 3,
      pendingCount: 0,
      discountMinor: 320,
      totalMinor: body.totalMinor,
      lines: [
        { id: body.lines[0]!.id, note: 'No ice', status: 'sent', sentAt: order.openedAt },
        { id: body.lines[1]!.id, seat: 2, course: 2, modifiers: [{ name: 'Well done' }] },
      ],
    });
    // Sent again with its command id, and by a tablet that forgot it: the same order.
    expect((await place(body, {}, command)).headers['x-command-replayed']).toBe('true');
    const again = await place(body);
    expect([again.statusCode, again.json()]).toEqual([200, order]);
    const other = await place({ ...body, covers: 4 });
    expect(other.json().error).toMatchObject({
      code: 'ORDER_EXISTS',
      details: { orderId: body.id },
    });
    expect((await place({ ...body, id: newId() })).json().error).toMatchObject({
      code: 'TABLE_OCCUPIED',
      details: { orderId: body.id },
    });
    expect((await r.db.select().from(schema.liveOrders)).length).toBe(1);
    expect((await r.db.select().from(schema.liveTickets)).length).toBe(2); // kitchen and bar
    expect((await events()).map((e) => e.kind)).toEqual([
      'order.opened',
      'order.sent',
      'order.discounted',
    ]);
    const board = (await call('GET', '/api/v1/kds/board', { device: KDS })).json();
    expect(board.tickets).toHaveLength(2);
    await r.app.close();
  });

  it('takes a whole order a tablet took offline: its own time, today’s price, never what is sold out', async () => {
    const { r, call, signIn } = await pairedRelay();
    const token = await signIn(MARCO, '1234');
    const at = {
      'x-occurred-at': new Date(Date.now() - 3_600_000).toISOString(),
      'x-tablet-time': new Date().toISOString(),
    };
    const place = (over: object) =>
      call('POST', '/api/v1/orders/place', {
        token,
        headers: at,
        command: randomUUID(),
        body: {
          id: newId(),
          locationId: L,
          type: 'takeaway',
          covers: 1,
          lines: [{ id: newId(), menuItemId: LEMONADE, unitPriceMinor: 350, quantity: 1 }],
          totalMinor: 381,
          ...over,
        },
      });
    const order = (await place({})).json();
    expect(order).toMatchObject({ subtotalMinor: 400, totalMinor: 436 });
    expect(Math.abs(Date.parse(order.openedAt) - Date.parse(at['x-occurred-at']))).toBeLessThan(
      5_000,
    );
    expect(order.lines[0].sentAt).toBe(order.openedAt);

    await call('PUT', `/api/v1/kds/items/${LEMONADE}/availability`, {
      device: KDS,
      body: { isAvailable: false },
    });
    expect((await place({})).json().error).toMatchObject({
      code: 'MENU_CHANGED',
      message: 'Sold out: Lemonade.',
    });
    expect((await r.db.select().from(schema.liveOrders)).length).toBe(1);
    await r.app.close();
  });

  it('takes a delivery: the kitchen sees the first name, the open order all of it, nobody else', async () => {
    const { r, call, signIn, events } = await pairedRelay();
    const token = await signIn(MARCO, '1234');
    const to = { name: 'Lucia Bianchi', phone: '212 555 0100', address: '5 Bank Street' };
    const body = {
      id: newId(),
      locationId: L,
      type: 'delivery',
      covers: 1,
      delivery: to,
      lines: [
        {
          id: newId(),
          menuItemId: BURGER,
          unitPriceMinor: 1_200,
          quantity: 1,
          modifierOptionIds: [WELL],
        },
      ],
      totalMinor: 1_306,
    };
    const place = (over: object = {}) =>
      call('POST', '/api/v1/orders/place', {
        token,
        command: randomUUID(),
        body: { ...body, ...over },
      });
    const refusals: [object, string][] = [
      [{ delivery: null }, 'DELIVERY_DETAILS_REQUIRED'],
      [{ delivery: { ...to, address: ' ' } }, 'VALIDATION_ERROR'],
      [{ tableId: T1 }, 'INVALID_ORDER'],
      [{ type: 'takeaway' }, 'NOT_A_DELIVERY'],
    ];
    for (const [over, code] of refusals)
      expect((await place(over)).json().error?.code, code).toBe(code);
    expect(await events()).toEqual([]);

    const res = await place();
    expect(res.statusCode, res.body).toBe(201);
    const order = res.json();
    expect(order).toMatchObject({
      type: 'delivery',
      tableId: null,
      totalMinor: 1_306,
      delivery: to,
    });
    expect((await place()).json()).toEqual(order);
    expect((await place({ delivery: { ...to, name: 'Marco' } })).json().error.code).toBe(
      'ORDER_EXISTS',
    );
    const url = `/api/v1/orders/${order.id}`;
    const moved = { ...to, address: '7 Bank Street' };
    const changed = await call('PATCH', url, {
      token,
      body: { version: order.version, delivery: moved },
    });
    expect(changed.json()).toMatchObject({ delivery: moved, version: order.version + 1 });
    const [sent] = (await r.db.select().from(schema.outbox).orderBy(asc(schema.outbox.seq))).slice(
      -1,
    );
    expect(sent!.payload).toMatchObject({ order: { type: 'delivery', delivery: moved } });

    const named = { name: 'Lucia Bianchi', phone: '', address: '' };
    const floor = (await call('GET', `/api/v1/locations/${L}/floor`, { token })).json();
    expect(floor.takeaways.map((o: { delivery: unknown }) => o.delivery)).toEqual([named]);
    const board = await call('GET', '/api/v1/kds/board', { device: KDS });
    expect(board.json().tickets).toMatchObject([
      { orderType: 'delivery', tableName: null, deliveryName: 'Lucia' },
    ]);
    expect(board.body).not.toMatch(/Bianchi|Bank Street|212 555/);

    const paid = await call('POST', `${url}/payments`, {
      token,
      body: { method: 'card', amountMinor: 1_306, reference: 'A1' },
    });
    expect(paid.statusCode, paid.body).toBe(201);
    const closed = (await call('GET', `/api/v1/locations/${L}/orders`, { token })).json();
    expect(closed.orders.map((o: { delivery: unknown }) => o.delivery)).toEqual([named]);
    expect((await call('GET', `${url}/receipt`, { token })).json()).toMatchObject({
      orderType: 'delivery',
      delivery: moved,
    });

    // After 90 days the details go here too, and what they were printed on that never came out; the sale stays.
    const DAY = 86_400_000;
    expect(await r.online.forgetGuests(new Date(Date.now() + 89 * DAY))).toBe(0);
    expect((await call('GET', url, { token })).json().delivery).toEqual(moved);
    expect(await r.online.forgetGuests(new Date(Date.now() + 91 * DAY))).toBe(1);
    expect(await r.online.forgetGuests(new Date(Date.now() + 91 * DAY))).toBe(0);
    expect((await call('GET', url, { token })).json()).toMatchObject({
      type: 'delivery',
      delivery: null,
      status: 'paid',
      totalMinor: 1_306,
    });
    await r.app.close();
  });

  it('keeps the tablet’s own time for what it did offline (corrected for its clock), and the receive time alongside', async () => {
    const { r, call, signIn } = await pairedRelay();
    const token = await signIn(MARCO, '1234');
    const HOUR = 3_600_000;
    // A tablet whose clock is 10 minutes fast opened the order 2 hours ago, sent the items 90 minutes ago and
    // the kitchen send 85 minutes ago, and is reconnecting now.
    const received = Date.now();
    const tabletNow = received + 10 * 60_000;
    const made = (agoMs: number) => ({
      'x-occurred-at': new Date(tabletNow - agoMs).toISOString(),
      'x-tablet-time': new Date(tabletNow).toISOString(),
    });
    const near = (iso: string, expected: number) =>
      expect(Math.abs(Date.parse(iso) - expected)).toBeLessThan(5_000);

    const opened = await call('POST', '/api/v1/orders', {
      token,
      headers: made(2 * HOUR),
      body: { locationId: L, type: 'dine_in', tableId: T1, covers: 2 },
    });
    expect(opened.statusCode, opened.body).toBe(201);
    const order = opened.json();
    near(order.openedAt, received - 2 * HOUR);
    const added = await call('POST', `/api/v1/orders/${order.id}/lines`, {
      token,
      headers: made(90 * 60_000),
      body: { menuItemId: LEMONADE, quantity: 1 },
    });
    expect(added.statusCode, added.body).toBe(201);
    const sent = await call('POST', `/api/v1/orders/${order.id}/send`, {
      token,
      headers: made(85 * 60_000),
      body: {},
    });
    expect(sent.statusCode, sent.body).toBe(200);
    // The kitchen board counts the ticket's age from when it was sent, not from when the Relay heard.
    const [line] = sent.json().order.lines;
    near(line.sentAt, received - 85 * 60_000);
    const board = await call('GET', '/api/v1/kds/board', { device: KDS });
    const [ticket] = board.json().tickets;
    near(ticket.sentAt, received - 85 * 60_000);

    // The events carry both times: when it happened and when the Relay heard of it.
    const events = await r.db.select().from(schema.outbox).orderBy(asc(schema.outbox.seq));
    const payloads = events.map((e) => e.payload as unknown as Record<string, string>);
    near(payloads[0]!.occurredAt!, received - 2 * HOUR);
    near(payloads[0]!.receivedAt!, received);
    near(payloads[2]!.occurredAt!, received - 85 * 60_000);
    near(payloads[2]!.receivedAt!, received);

    // A change made now says nothing about time and happens now.
    const live = await call('PATCH', `/api/v1/orders/${order.id}`, { token, body: { covers: 3 } });
    expect(live.statusCode).toBe(200);
    const last = (await r.db.select().from(schema.outbox).orderBy(asc(schema.outbox.seq))).at(-1)!
      .payload as unknown as Record<string, string>;
    near(last.occurredAt!, Date.now());
    expect(last.receivedAt).toBe(last.occurredAt);
    await r.app.close();
  });

  /** What a tablet queues instead of a PIN: sealed for this Relay, manager and change. */
  const seal = (key: string, membershipId: string, pin: string, command: string) => ({
    membershipId,
    sealed: publicEncrypt(
      {
        key: `-----BEGIN PUBLIC KEY-----\n${key}\n-----END PUBLIC KEY-----`,
        padding: constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: 'sha256',
      },
      Buffer.from(JSON.stringify({ m: membershipId, p: pin, c: command })),
    ).toString('base64'),
  });

  it('takes items given free offline once, with the manager’s sealed PIN, also after the sign-in ended', async () => {
    const { r, call, signIn, events } = await pairedRelay();
    const key = (await call('GET', '/api/v1/venue')).json().approvalKey as string;
    // Marco and Ana signed in an hour ago; what follows happened then, and arrives now.
    const then = Date.now() - 3_600_000;
    vi.useFakeTimers({ toFake: ['Date'], now: then });
    const token = await signIn(MARCO, '1234');
    const anas = await signIn(ANA, '4321');
    vi.useRealTimers();
    const at = (minutes: number) => ({
      'x-occurred-at': new Date(then + minutes * 60_000).toISOString(),
      'x-tablet-time': new Date().toISOString(),
    });
    const orderId = newId();
    const lineId = newId();
    const base = `/api/v1/orders/${orderId}`;
    // Without a time of its own, an ended sign-in is refused as before.
    expect((await call('POST', '/api/v1/orders', { token, body: {} })).statusCode).toBe(401);
    const queued = (url: string, minutes: number, body: object, command = randomUUID()) =>
      call('POST', url, { token, headers: at(minutes), body, command });
    for (const res of [
      await queued('/api/v1/orders', 1, {
        id: orderId,
        locationId: L,
        type: 'takeaway',
        covers: 1,
      }),
      await queued(`${base}/lines`, 2, { lineId, menuItemId: LEMONADE, quantity: 3 }),
      await queued(`${base}/send`, 3, {}),
    ])
      expect(res.statusCode, res.body).toBeLessThan(300);

    const comps = `${base}/comps`;
    const free = { lines: [{ lineId, quantity: 1 }], reason: 'Long wait' };
    // A manager's own ended sign-in is not an approval, and a sealed PIN is good for one change only.
    const own = await call('POST', comps, { token: anas, headers: at(4), body: free });
    expect(own.json().error.code).toBe('APPROVAL_REQUIRED');
    const command = randomUUID();
    const approval = seal(key, ANA, '4321', command);
    const moved = await queued(comps, 4, { ...free, approval }, randomUUID());
    expect(moved.json().error.code).toBe('APPROVAL_REQUIRED');
    const wrong = randomUUID();
    const badPin = await queued(
      comps,
      4,
      { ...free, approval: seal(key, ANA, '9999', wrong) },
      wrong,
    );
    expect(badPin.json().error.code).toBe('INVALID_PIN');

    const first = await queued(comps, 4, { ...free, approval }, command);
    expect(first.statusCode, first.body).toBe(200);
    const again = await queued(comps, 4, { ...free, approval }, command);
    expect(again.headers['x-command-replayed']).toBe('true');
    expect(first.json()).toMatchObject({ subtotalMinor: 800, taxMinor: 71, status: 'open' });
    const [line] = first.json().lines;
    expect(line.comps).toMatchObject([
      { quantity: 1, reason: 'Long wait', byName: 'Marco Rossi', approvedByName: 'Ana Costa' },
    ]);
    expect(Math.abs(Date.parse(line.comps[0].at) - (then + 4 * 60_000))).toBeLessThan(5_000);

    // Then the rest: the bill closes free, at the time it did on the tablet.
    const bill = randomUUID();
    const whole = await queued(
      comps,
      5,
      { reason: 'Service problem', approval: seal(key, ANA, '4321', bill) },
      bill,
    );
    expect(whole.json()).toMatchObject({ status: 'paid', totalMinor: 0, taxMinor: 0 });
    expect((await events()).filter((e) => e.kind === 'order.comped')).toHaveLength(2);
    // Past the sign-in's own 15 minutes nothing is accepted for it.
    expect((await queued(`${base}/send`, 30, {})).statusCode).toBe(401);
    await r.app.close();
  });

  it('gives discounts within the staff limit, above it with a PIN, also one sealed offline', async () => {
    const { r, call, signIn, events } = await pairedRelay();
    const key = (await call('GET', '/api/v1/venue')).json().approvalKey as string;
    const token = await signIn(MARCO, '1234');
    const post = (url: string, body: object, extra: object = {}) =>
      call('POST', `/api/v1${url}`, { token, body, ...extra });
    const o = (await post('/orders', { locationId: L, type: 'takeaway', covers: 1 })).json();
    const added = (
      await post(`/orders/${o.id}/lines`, { menuItemId: LEMONADE, quantity: 5 })
    ).json();
    const lineId = added.lines[0].id as string;
    await post(`/orders/${o.id}/send`, {});
    const url = `/orders/${o.id}/discount`;
    const regular = { discountId: REGULAR, kind: 'percent', value: 100_000 };
    const half = { discountId: STAFF_MEAL, kind: 'percent', value: 500_000, lineId };

    const given = await post(url, regular);
    expect(given.json()).toMatchObject({ subtotalMinor: 1_800, discountMinor: 200, taxMinor: 160 });
    expect((await post(`${url}/remove`, {})).json()).toMatchObject({ subtotalMinor: 2_000 });
    expect((await post(url, half)).json().error.code).toBe('APPROVAL_REQUIRED');

    const at = {
      'x-occurred-at': new Date(Date.now() - 60_000).toISOString(),
      'x-tablet-time': new Date().toISOString(),
    };
    const sealed = (pin: string) => {
      const command = randomUUID();
      const body = { ...half, reason: 'Wrong dish', approval: seal(key, ANA, pin, command) };
      return post(url, body, { headers: at, command });
    };
    expect((await sealed('9999')).json().error.code).toBe('INVALID_PIN');
    const { alerts } = (
      await call('GET', `/api/v1/locations/${L}/approval-alerts`, { token })
    ).json();
    expect(alerts).toMatchObject([
      { kind: 'discount', amountMinor: 1_000, what: 'Staff meal 50% off Lemonade' },
    ]);
    const kept = (await call('GET', `/api/v1/orders/${o.id}`, { token })).json();
    expect(kept).toMatchObject({ subtotalMinor: 2_000, discountMinor: 0 });

    const ok = (await sealed('4321')).json();
    expect(ok).toMatchObject({ subtotalMinor: 1_000, discountMinor: 1_000 });
    expect(ok.lines[0].discount).toMatchObject({
      name: 'Staff meal',
      byName: 'Marco Rossi',
      approvedByName: 'Ana Costa',
      limit: null,
    });
    expect((await events()).map((e) => e.kind)).toEqual(
      expect.arrayContaining(['order.discounted', 'order.undiscounted']),
    );
    const receipt = (await call('GET', `/api/v1/orders/${o.id}/receipt`, { token })).json();
    expect(receipt).toMatchObject({
      subtotalMinor: 2_000,
      discounts: [{ amountMinor: 1_000 }],
      totalMinor: 1_089,
    });
    await r.app.close();
  });

  it('puts bills on guest credit: within the limit by staff, else and offline with a manager', async () => {
    const { r, dir, call, signIn, events } = await pairedRelay();
    const token = await signIn(MARCO, '1234');
    const DANA = id(190);
    const book = (owedMinor: number, lastSeq: number) => ({
      version: `v${lastSeq}`,
      lastSeq,
      data: {
        holdDays: 30,
        customers: [
          {
            id: DANA,
            name: 'Dana Whitfield',
            isCompany: false,
            phoneEnd: '0142',
            credit: { owedMinor, limitMinor: 1_000, heldByHand: false, oldestDueOn: null },
          },
          { id: id(191), name: 'Mei Tanaka', isCompany: false, phoneEnd: null, credit: null },
        ],
      },
    });
    await r.hq.customers.take(book(0, 0));
    const post = (url: string, body: object) => call('POST', `/api/v1${url}`, { token, body });
    const onAccount = async (extra: object = {}) => {
      const o = (await post('/orders', { locationId: L, type: 'takeaway', covers: 1 })).json();
      await post(`/orders/${o.id}/lines`, { menuItemId: LEMONADE, quantity: 1 });
      await post(`/orders/${o.id}/send`, {});
      const pay = (more: object = {}) =>
        post(`/orders/${o.id}/payments`, {
          method: 'account',
          customerId: DANA,
          amountMinor: 436,
          ...extra,
          ...more,
        });
      return { orderId: o.id as string, pay };
    };
    const owes = async () =>
      (await call('GET', `/api/v1/locations/${L}/customers?q=dana&credit=true`, { token })).json()
        .customers[0].credit;

    const first = await (await onAccount()).pay();
    expect(first.statusCode, first.body).toBe(201);
    expect(first.json().order).toMatchObject({ status: 'paid', customerName: 'Dana Whitfield' });
    // Counted before the cloud has it, and only once when the cloud's balance includes it.
    expect(await owes()).toEqual({
      owedMinor: 436,
      limitMinor: 1_000,
      hold: null,
      mayBeOld: false,
    });
    await (await onAccount()).pay();
    expect(await owes()).toMatchObject({ owedMinor: 872 });
    const seq = (await events()).at(-1)!.seq!;
    await r.hq.customers.take(book(872, seq));
    expect(await owes()).toMatchObject({ owedMinor: 872 });

    const third = await onAccount();
    expect((await third.pay()).json().error.code).toBe('APPROVAL_REQUIRED');
    const approved = await third.pay({ approval: { membershipId: ANA, pin: '4321' } });
    expect(approved.json().payment).toMatchObject({ approvedByName: 'Ana Costa' });
    expect((await (await onAccount({ customerId: id(191) })).pay()).json().error.code).toBe(
      'NO_CREDIT_ACCOUNT',
    );

    // The cloud was last heard more than two minutes ago: the balance may be old.
    await r.hq.customers.take(book(0, (await events()).at(-1)!.seq!));
    await r.db.update(schema.hqCustomers).set({ checkedAt: new Date(Date.now() - 180_000) });
    await r.hq.customers.load();
    expect(await owes()).toMatchObject({ owedMinor: 0, mayBeOld: true });
    const old = await onAccount();
    expect((await old.pay()).json().error.message).toContain('the balance may be old');
    expect((await old.pay({ approval: { membershipId: ANA, pin: '4321' } })).statusCode).toBe(201);

    // The name stays on this PC: the event carries only whose id it is.
    const sent = await r.db.select().from(schema.outbox);
    const captured = sent.filter((e) => e.kind === 'payment.captured');
    expect(captured).toHaveLength(4);
    expect(JSON.stringify(sent)).not.toContain('Whitfield');
    expect(captured[0]!.payload).toMatchObject({ payment: { customerId: DANA } });
    await r.app.close();
    // After a restart without internet the accounts are still known.
    const again = await pairedRelay(dir);
    expect(again.r.hq.customers.nameOf(DANA)).toBe('Dana Whitfield');
    await again.r.app.close();
  });

  it('adds a customer without the cloud, across a restart, and forgets them when the cloud says so', async () => {
    const { r, dir, call, signIn } = await pairedRelay();
    const token = await signIn(MARCO, '1234');
    const url = `/api/v1/locations/${L}/customers`;
    const add = (name: string, phone: string, more: object = {}) =>
      call('POST', url, {
        token,
        body: { id: randomUUID(), name, phone, consent: true, ...more },
      });
    expect((await add('Noor Haddad', '')).statusCode).toBe(400);
    expect((await add('Noor Haddad', '917 555 0110', { consent: false })).statusCode).toBe(400);
    const res = await add('Noor Haddad', '917 555 0110');
    expect(res.statusCode, res.body).toBe(201);
    const noor = res.json().customer as { id: string };
    expect(noor).toMatchObject({ phoneEnd: '0110', credit: null });
    // The same number, typed with its country code.
    const same = (await add('N. Haddad', '+1 (917) 555-0110')).json();
    expect(same).toMatchObject({ existing: true, customer: { id: noor.id } });
    await r.app.close();

    const again = await pairedRelay(dir);
    const { customers } = again.r.hq;
    expect(customers.nameOf(noor.id)).toBe('Noor Haddad');
    // The cloud has the event, and HQ deleted them since: nothing of them stays here.
    await again.r.db.update(schema.outbox).set({ status: 'sent' });
    await customers.take({ version: 'v9', lastSeq: 99, data: { holdDays: 30, customers: [] } });
    expect(customers.nameOf(noor.id)).toBeNull();
    const rows = await again.r.db.select().from(schema.outbox);
    expect(rows.filter((x) => x.kind === 'customer.added')).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toMatch(/Haddad|0110/);
    await again.r.app.close();
  });

  it('keeps a bill given free offline open and unpaid when the PIN is refused, and tells every manager', async () => {
    const { r, call, signIn, events } = await pairedRelay();
    const key = (await call('GET', '/api/v1/venue')).json().approvalKey as string;
    const token = await signIn(MARCO, '1234');
    const anas = await signIn(ANA, '4321');
    const post = async (url: string, body: object, by = token) => {
      const res = await call('POST', `/api/v1${url}`, { token: by, body });
      expect(res.statusCode, res.body).toBeLessThan(300);
      return res.json();
    };
    const o = await post('/orders', { locationId: L, type: 'dine_in', tableId: T1, covers: 2 });
    await post(`/orders/${o.id}/lines`, { menuItemId: LEMONADE, quantity: 2 });
    await post(`/orders/${o.id}/send`, {});
    const at = () => ({
      'x-occurred-at': new Date(Date.now() - 600_000).toISOString(),
      'x-tablet-time': new Date().toISOString(),
    });
    const comps = `/api/v1/orders/${o.id}/comps`;
    const command = randomUUID();
    const approval = seal(key, ANA, '9999', command);
    const give = (by = token) =>
      call('POST', comps, {
        token: by,
        headers: at(),
        command,
        body: { reason: 'Regular guest', approval },
      });
    const refused = await give();
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error).toMatchObject({
      code: 'INVALID_PIN',
      details: { alertId: command },
    });

    // Nothing changed: open, on its table, and all of it still to pay.
    const kept = (await call('GET', `/api/v1/orders/${o.id}`, { token })).json();
    expect(kept).toMatchObject({ status: 'open', paidMinor: 0, balanceMinor: 871 });
    expect(kept.lines[0].comps).toEqual([]);
    const floor = (await call('GET', `/api/v1/locations/${L}/floor`, { token })).json();
    expect(floor.tables[0].order.id).toBe(o.id);

    // Its answer was lost: the same one again, no second alert, and the PIN is not tried (and counted) again.
    const attempts = () => r.db.select().from(schema.pinAttempts);
    expect(await attempts()).toMatchObject([{ membershipId: ANA, failed: 1 }]);
    expect((await give()).json()).toEqual(refused.json());
    expect(await attempts()).toMatchObject([{ membershipId: ANA, failed: 1 }]);
    expect((await events()).filter((e) => e.kind === 'approval.refused')).toHaveLength(1);
    expect((await events()).filter((e) => e.kind === 'order.comped')).toHaveLength(0);

    // Every terminal says who, where and how much; only a manager takes it away.
    const list = async () =>
      (await call('GET', `/api/v1/locations/${L}/approval-alerts`, { token })).json().alerts;
    expect(await list()).toMatchObject([
      {
        id: command,
        kind: 'comp',
        orderId: o.id,
        orderNumber: 1,
        tableName: 'T1',
        amountMinor: 871,
        what: 'the whole bill',
        reason: 'Regular guest',
        staffName: 'Marco Rossi',
        managerName: 'Ana Costa',
        refusal: 'Incorrect PIN',
      },
    ]);
    const seen = (by: string, body: object = {}) =>
      call('POST', `/api/v1/approval-alerts/${command}/seen`, { token: by, body });
    expect((await seen(token)).json().error.code).toBe('APPROVAL_REQUIRED');
    expect(await list()).toHaveLength(1);

    // The PIN is on no row the Relay keeps, not even sealed.
    const everything = JSON.stringify([
      await r.db.select().from(schema.outbox),
      await r.db.select().from(schema.commands),
      await r.db.select().from(schema.refusedApprovals),
    ]);
    expect(everything).not.toContain('9999');
    expect(everything).not.toContain(approval.sealed);

    expect((await seen(anas)).json()).toEqual({ seen: true });
    expect(await list()).toEqual([]);

    // The guest pays as usual.
    const paid = await post(`/orders/${o.id}/payments`, { method: 'card', amountMinor: 871 });
    expect(paid.order).toMatchObject({ status: 'paid', paidMinor: 871 });
    await r.app.close();
  });

  it('checks a sealed PIN even for a manager who is signed in, and alerts on refused cash too', async () => {
    const { r, call, signIn } = await pairedRelay();
    const key = (await call('GET', '/api/v1/venue')).json().approvalKey as string;
    const anas = await signIn(ANA, '4321');
    const shift = (
      await call('POST', `/api/v1/locations/${L}/shifts`, {
        token: anas,
        body: { openingFloatMinor: 10_000 },
      })
    ).json();
    const command = randomUUID();
    const res = await call('POST', `/api/v1/shifts/${shift.id}/cash`, {
      token: anas,
      command,
      body: {
        id: command,
        kind: 'out',
        amountMinor: 2_500,
        reason: 'Ice',
        // Sealed for another change: it cannot be read for this one.
        approval: seal(key, ANA, '4321', randomUUID()),
      },
    });
    expect(res.json().error.code).toBe('APPROVAL_REQUIRED');
    const now = await call('GET', `/api/v1/shifts/${shift.id}`, { token: anas });
    expect(now.json()).toMatchObject({ paidOutMinor: 0, movements: [] });
    const { alerts } = (
      await call('GET', `/api/v1/locations/${L}/approval-alerts`, { token: anas })
    ).json();
    expect(alerts).toMatchObject([
      { kind: 'cash_out', amountMinor: 2_500, what: 'Ice', refusal: 'The PIN could not be read' },
    ]);
    await r.app.close();
  });

  it('charges again for an item given free, and closes a bill with nothing left to pay', async () => {
    const { r, call, signIn } = await pairedRelay();
    const token = await signIn(ANA, '4321');
    const post = async (url: string, body: object, status = 200) => {
      const res = await call('POST', `/api/v1${url}`, { token, body });
      expect(res.statusCode, res.body).toBe(status);
      return res.json();
    };
    const o = await post('/orders', { locationId: L, type: 'takeaway' }, 201);
    const added = await post(`/orders/${o.id}/lines`, { menuItemId: LEMONADE }, 201);
    const lineId = added.lines[0].id;
    await post(`/orders/${o.id}/send`, {});
    const free = { lines: [{ lineId, quantity: 1 }], reason: 'Regular guest' };
    expect(await post(`/orders/${o.id}/comps`, free)).toMatchObject({
      status: 'open',
      totalMinor: 0,
    });
    expect(await post(`/orders/${o.id}/lines/${lineId}/uncomp`, {})).toMatchObject({
      totalMinor: 436,
    });
    expect((await post(`/orders/${o.id}/close`, {}, 409)).error.code).toBe('NOT_PAID');
    await post(`/orders/${o.id}/comps`, free);
    expect(await post(`/orders/${o.id}/close`, {})).toMatchObject({ status: 'paid', paidMinor: 0 });
    await r.app.close();
  });

  it('wants a device token on every tablet request, reads and repeats included', async () => {
    const { r, call, signIn } = await pairedRelay();
    const token = await signIn(MARCO, '1234');
    // Open: "am I on a Relay?" and pairing with a one-time code.
    expect((await call('GET', '/api/v1/venue')).statusCode).toBe(200);
    // Reads need it too: the menu, the floor, the kitchen board.
    for (const url of [`/api/v1/locations/${L}/menu`, `/api/v1/locations/${L}/floor`]) {
      const res = await call('GET', url, { token, device: null });
      expect(res.statusCode, url).toBe(401);
      expect(res.json().error.code).toBe('DEVICE_UNAUTHORIZED');
    }
    expect((await call('GET', '/api/v1/kds/board')).json().error.code).toBe('DEVICE_UNAUTHORIZED');
    expect((await call('GET', '/api/v1/kds/board', { device: 'stolen' })).statusCode).toBe(401);
    expect((await call('GET', '/api/v1/kds/board', { device: KDS })).statusCode).toBe(200);
    // A staff token works only with the tablet it was issued on.
    const elsewhere = await call('GET', `/api/v1/locations/${L}/floor`, { token, device: KDS });
    expect(elsewhere.statusCode).toBe(401);
    expect(elsewhere.json().error.code).toBe('UNAUTHORIZED');

    // A stored answer goes back only to the tablet that sent the command.
    const OPEN = randomUUID();
    const body = { locationId: L, type: 'takeaway' };
    expect((await call('POST', '/api/v1/orders', { token, command: OPEN, body })).statusCode).toBe(
      201,
    );
    const bare = await call('POST', '/api/v1/orders', { token, command: OPEN, body, device: null });
    expect(bare.statusCode).toBe(401);
    const kdsLogin = await call('POST', '/api/v1/auth/pin-login', {
      device: KDS,
      body: { membershipId: MARCO, pin: '1234' },
    });
    const onKds = kdsLogin.json().accessToken as string;
    const other = await call('POST', '/api/v1/orders', {
      token: onKds,
      device: KDS,
      command: OPEN,
      body,
    });
    expect(other.statusCode).toBe(409);
    expect(other.json().error.code).toBe('COMMAND_REUSED');
    await r.app.close();
  });

  it('takes PINs of 4 to 6 digits: sign-in, approval, sealed offline, the console', async () => {
    const own = snapshot;
    const pins = { [MARCO]: '12345', [ANA]: '432101' } as Record<string, string>;
    snapshot = {
      ...own,
      staff: await Promise.all(
        own.staff.map(async (s) => ({ ...s, pinHash: await pinHash(pins[s.membershipId]!) })),
      ),
    };
    try {
      const { r, call, signIn } = await pairedRelay();
      const short = await call('POST', '/api/v1/auth/pin-login', {
        device: TABLET,
        body: { membershipId: MARCO, pin: '1234' },
      });
      expect(short.json().error.code).toBe('INVALID_PIN');
      const key = (await call('GET', '/api/v1/venue')).json().approvalKey as string;
      const token = await signIn(MARCO, '12345');
      const post = (url: string, body: object, extra: object = {}) =>
        call('POST', `/api/v1${url}`, { token, body, ...extra });
      const o = (await post('/orders', { locationId: L, type: 'takeaway', covers: 1 })).json();
      const { lines } = (
        await post(`/orders/${o.id}/lines`, { menuItemId: LEMONADE, quantity: 5 })
      ).json();
      await post(`/orders/${o.id}/send`, {});
      const half = {
        discountId: STAFF_MEAL,
        kind: 'percent',
        value: 500_000,
        lineId: lines[0].id,
        reason: 'Wrong dish',
      };
      const typed = await post(`/orders/${o.id}/discount`, {
        ...half,
        approval: { membershipId: ANA, pin: '432101' },
      });
      expect(typed.json()).toMatchObject({ discountMinor: 1_000 });
      await post(`/orders/${o.id}/discount/remove`, { lineId: lines[0].id });
      const command = randomUUID();
      const sealed = await post(
        `/orders/${o.id}/discount`,
        { ...half, approval: seal(key, ANA, '432101', command) },
        {
          command,
          headers: {
            'x-occurred-at': new Date(Date.now() - 60_000).toISOString(),
            'x-tablet-time': new Date().toISOString(),
          },
        },
      );
      expect(sealed.json()).toMatchObject({ discountMinor: 1_000 });
      const console = await call('POST', '/relay/console/sign-in', {
        body: { membershipId: ANA, pin: '432101' },
      });
      expect(console.statusCode).toBe(200);
      await r.app.close();
    } finally {
      snapshot = own;
    }
  });

  it("opens the console to a manager's PIN once paired", async () => {
    const { r, call } = await pairedRelay();
    const status = async (cookie?: string) =>
      (await call('GET', '/relay/status', { cookie })).json();
    expect((await status()).console).toEqual({ required: true, signedIn: null });
    const locked = await call('GET', '/relay/overview');
    expect(locked.statusCode).toBe(401);
    expect(locked.json().error.code).toBe('CONSOLE_SIGN_IN');
    expect(
      (await call('POST', '/relay/tablet-codes', { body: { name: 'X', kind: 'terminal' } }))
        .statusCode,
    ).toBe(401);

    // Only managers (devices:manage) are offered, and only they get in.
    expect((await call('GET', '/relay/console/managers')).json().managers).toEqual([
      { membershipId: ANA, displayName: 'Ana Costa' },
    ]);
    const server = await call('POST', '/relay/console/sign-in', {
      body: { membershipId: MARCO, pin: '1234' },
    });
    expect(server.json().error.code).toBe('NOT_A_MANAGER');
    const wrong = await call('POST', '/relay/console/sign-in', {
      body: { membershipId: ANA, pin: '0000' },
    });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json().error.code).toBe('INVALID_PIN');

    const ok = await call('POST', '/relay/console/sign-in', {
      body: { membershipId: ANA, pin: '4321' },
    });
    expect(ok.statusCode).toBe(200);
    const setCookie = String(ok.headers['set-cookie']);
    expect(setCookie).toMatch(
      /^tably_console=.+; Path=\/relay; HttpOnly; SameSite=Strict; Max-Age=900$/,
    );
    const cookie = setCookie.split(';')[0]!;
    expect((await status(cookie)).console).toEqual({
      required: true,
      signedIn: { membershipId: ANA, name: 'Ana Costa' },
    });
    expect((await call('GET', '/relay/overview', { cookie })).statusCode).toBe(200);
    // A forged session does not open it, nor does another machine on the network.
    const forged = `${cookie.slice(0, -4)}AAAA`;
    expect((await call('GET', '/relay/overview', { cookie: forged })).statusCode).toBe(401);
    const remote = await r.app.inject({
      method: 'POST',
      url: '/relay/console/sign-in',
      remoteAddress: '192.168.1.30',
      payload: { membershipId: ANA, pin: '4321' },
    });
    expect(remote.statusCode).toBe(403);

    const out = await call('POST', '/relay/console/sign-out', { cookie });
    expect(String(out.headers['set-cookie'])).toContain('Max-Age=0');
    await r.app.close();
  });

  it('shows the console its sync queue and who is on the network', async () => {
    const { r, call, signIn, asManager } = await pairedRelay();
    const token = await signIn(MARCO, '1234');
    const cookie = await asManager();
    await call('POST', '/api/v1/orders', {
      token,
      body: { locationId: L, type: 'dine_in', tableId: T1, covers: 2 },
    });
    let overview = (await call('GET', '/relay/overview', { cookie })).json();
    expect(overview.queue).toMatchObject([
      { seq: 1, type: 'order.opened', label: '#1', source: 'Tablet 1', status: 'pending' },
    ]);
    expect(overview.queue[0].sizeBytes).toBeGreaterThan(100);
    expect(overview.devices).toEqual([
      expect.objectContaining({
        name: 'Tablet 1',
        kind: 'terminal',
        online: true,
        staffName: 'Marco Rossi',
      }),
      expect.objectContaining({
        name: 'Kitchen screen',
        kind: 'kds',
        online: false,
        lastSeenAt: null,
      }),
    ]);

    // Synced: the row stays in the list, marked as sent, and the status counts nothing pending.
    expect(await r.sync.tick()).toMatchObject({ pending: 0, lastSyncedSeq: 1 });
    overview = (await call('GET', '/relay/overview', { cookie })).json();
    expect(overview.queue).toMatchObject([{ seq: 1, status: 'sent' }]);

    // Only the venue PC sees it.
    const remote = await r.app.inject({
      method: 'GET',
      url: '/relay/overview',
      remoteAddress: '192.168.1.30',
    });
    expect(remote.statusCode).toBe(403);
    await r.app.close();
  });

  it('shows who is on shift and which table asked for the bill, with the cloud out of reach', async () => {
    const { r, call, signIn } = await pairedRelay();
    const token = await signIn(MARCO, '1234');
    const onShift = async () =>
      (await call('GET', '/api/v1/terminal/staff', { device: TABLET }))
        .json()
        .staff.filter((s: { onShift: boolean }) => s.onShift)
        .map((s: { membershipId: string }) => s.membershipId);
    expect(await onShift()).toEqual([]);
    await r.db.insert(schema.liveTimeEntries).values({
      id: id(900),
      membershipId: MARCO,
      status: 'open',
      tradingDay: '2026-12-24',
      data: {},
      clockedInAt: new Date(),
      updatedAt: new Date(),
    });
    expect(await onShift()).toEqual([MARCO]);

    const order = (
      await call('POST', '/api/v1/orders', {
        token,
        body: { locationId: L, type: 'dine_in', tableId: T1, covers: 2 },
      })
    ).json();
    const url = `/api/v1/orders/${order.id}`;
    // Asked while the tablet was offline: the tablet's time counts.
    const at = new Date(Date.now() - 5 * 60_000).toISOString();
    const asked = await call('PATCH', url, {
      token,
      body: { billRequested: true },
      headers: { 'x-occurred-at': at, 'x-tablet-time': new Date().toISOString() },
    });
    const off = Date.parse(asked.json().billRequestedAt) - Date.parse(at);
    expect(Math.abs(off)).toBeLessThan(5_000);
    const floor = (await call('GET', `/api/v1/locations/${L}/floor`, { token })).json();
    expect(floor.tables.find((t: { id: string }) => t.id === T1).order.billRequestedAt).toBe(
      asked.json().billRequestedAt,
    );
    const more = await call('POST', `${url}/lines`, { token, body: { menuItemId: LEMONADE } });
    expect(more.json().billRequestedAt).toBeNull();
    await r.app.close();
  });

  it('has Sync, Software and Logs pages for a signed-in manager on the venue PC, without internet too', async () => {
    const { r, call, signIn, asManager } = await pairedRelay();
    const token = await signIn(MARCO, '1234');
    const cookie = await asManager();
    const pages = ['/relay/sync-log', '/relay/software', '/relay/logs'];
    for (const url of pages) {
      expect((await call('GET', url)).statusCode, url).toBe(401);
      const remote = await r.app.inject({
        method: 'GET',
        url,
        headers: { cookie },
        remoteAddress: '192.168.1.30',
      });
      expect(remote.statusCode, url).toBe(403);
    }
    expect((await call('POST', '/relay/software/check')).statusCode).toBe(401);

    // 60 changes, none of them synced: this Relay has not reached the cloud since.
    const order = (
      await call('POST', '/api/v1/orders', {
        token,
        body: { locationId: L, type: 'dine_in', tableId: T1, covers: 2 },
      })
    ).json();
    for (let i = 0; i < 59; i++) {
      const res = await call('PATCH', `/api/v1/orders/${order.id}`, {
        token,
        body: { covers: 1 + (i % 5) },
      });
      expect(res.statusCode, res.body).toBe(200);
    }
    const log = async (query: string) => {
      const res = await call('GET', `/relay/sync-log?${query}`, { cookie });
      expect(res.statusCode, res.body).toBe(200);
      return relaySyncLogSchema.parse(res.json());
    };
    const first = await log('show=pending');
    expect(first.rows.map((e) => e.seq)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    expect(first).toMatchObject({ more: true, sent: 0 });
    const second = await log('show=pending&after=50');
    expect(second.rows).toHaveLength(10);
    expect(second.more).toBe(false);
    // What the change is about, never what is in it.
    expect(Object.keys(first.rows[0]!).sort()).toEqual(
      ['label', 'occurredAt', 'sentAt', 'seq', 'sizeBytes', 'source', 'status', 'type'].sort(),
    );

    await r.sync.tick();
    expect((await log('show=pending')).rows).toEqual([]);
    const sent = await log('show=sent');
    expect(sent.rows[0]).toMatchObject({ seq: 60, status: 'sent', source: 'Tablet 1' });
    expect(sent.rows[0]!.sentAt).not.toBeNull();
    expect(sent.sent).toBe(60);

    const software = relaySoftwareViewSchema.parse(
      (await call('GET', '/relay/software', { cookie })).json(),
    );
    expect(software).toMatchObject({ autoUpdates: false, staged: null });
    expect(software.databaseBytes).toBeGreaterThan(0);

    r.logs.add(JSON.stringify({ level: 40, time: Date.now(), msg: 'wrong pin: 4321' }));
    const logs = await call('GET', '/relay/logs', { cookie });
    expect(relayLogsSchema.parse(logs.json()).entries[0]).toMatchObject({ level: 'warning' });
    expect(logs.body).not.toContain('4321');
    await r.app.close();
  });
});

/**
 * A network receipt / kitchen printer: raw TCP like port 9100. It keeps what each connection printed, and answers
 * the paper sensor request (DLE EOT 4) with `paper` (0x12 ok, 0x1e low, 0x72 out). `listen()` on a fixed port
 * turns it on; before that the port refuses connections like a printer that is off.
 */
async function fakePrinter() {
  const free = createServer();
  await new Promise<void>((resolve) => free.listen(0, '127.0.0.1', resolve));
  const port = (free.address() as { port: number }).port;
  await new Promise((resolve) => free.close(resolve));
  const printed: string[] = [];
  let paper = 0x12;
  let server: Server | null = null;
  return {
    port,
    printed,
    setPaper: (b: number) => (paper = b),
    async on() {
      server = createServer((socket) => {
        const chunks: Buffer[] = [];
        socket.on('data', (d: Buffer) => {
          if (d.length === 3 && d[0] === 0x10 && d[1] === 0x04 && d[2] === 0x04) {
            socket.write(Buffer.from([paper]));
            return;
          }
          chunks.push(d);
        });
        socket.on('end', () => {
          if (chunks.length) printed.push(Buffer.concat(chunks).toString('latin1'));
          socket.end();
        });
        socket.on('error', () => undefined);
      });
      await new Promise<void>((resolve) => server!.listen(port, '127.0.0.1', resolve));
    },
    async off() {
      await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
      server = null;
    },
  };
}

describe('printing to network printers (ESC/POS on the LAN)', () => {
  /** A Relay with a clock the print worker's retries can be moved along on. */
  async function printingRelay() {
    let now = Date.now();
    const relay = await pairedRelay(undefined, {
      printing: { now: () => now, tickMs: 60_000, probeMs: 60_000 },
    });
    const cookie = await relay.asManager();
    const consoleCall = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: object) =>
      relay.call(method, url, { cookie, ...(body ? { body } : {}) });
    const addPrinter = async (body: object) => {
      const res = await consoleCall('POST', '/relay/printers', body);
      expect(res.statusCode, res.body).toBe(201);
      return res.json() as { id: string };
    };
    const printed = async () => {
      relay.r.printing.kick();
      await relay.r.printing.idle();
    };
    return {
      ...relay,
      consoleCall,
      addPrinter,
      printed,
      later: (ms: number) => (now += ms),
    };
  }

  it('prints kitchen tickets for each station, and holds them while a printer is off', async () => {
    const { r, call, signIn, consoleCall, addPrinter, printed, later } = await printingRelay();
    const kitchen = await fakePrinter(); // off for now
    const bar = await fakePrinter();
    await bar.on();
    const k = await addPrinter({
      name: 'Kitchen printer',
      host: '127.0.0.1',
      port: kitchen.port,
      stationIds: [KITCHEN],
    });
    await addPrinter({
      name: 'Bar printer',
      host: '127.0.0.1',
      port: bar.port,
      columns: 32,
      stationIds: [BAR],
    });

    const token = await signIn(MARCO, '1234');
    const order = (
      await call('POST', '/api/v1/orders', {
        token,
        body: { locationId: L, type: 'dine_in', tableId: T1, covers: 2 },
      })
    ).json();
    await call('POST', `/api/v1/orders/${order.id}/lines`, {
      token,
      body: {
        version: 1,
        menuItemId: BURGER,
        modifierOptionIds: [WELL],
        seat: 2,
        course: 2,
        note: 'No salt',
      },
    });
    await call('POST', `/api/v1/orders/${order.id}/lines`, {
      token,
      body: { version: 2, menuItemId: LEMONADE, quantity: 2 },
    });
    const sent = await call('POST', `/api/v1/orders/${order.id}/send`, {
      token,
      body: { version: 3 },
    });
    expect(sent.statusCode, sent.body).toBe(200);
    await printed();

    // The bar printer printed its ticket; the kitchen one is off, so its ticket waits.
    expect(bar.printed).toHaveLength(1);
    expect(bar.printed[0]).toContain('BAR');
    expect(bar.printed[0]).toContain(`#${order.orderNumber} Table T1`);
    expect(bar.printed[0]).toContain('2 x Lemonade');
    expect(bar.printed[0]).not.toContain('Burger');
    let overview = (await consoleCall('GET', '/relay/overview')).json();
    expect(overview.printers.find((p: { id: string }) => p.id === k.id)).toMatchObject({
      state: 'offline',
      detail: 'Not answering',
      waiting: 1,
      failed: 0,
    });

    // The printer comes back: the next retry prints the ticket (no internet involved at any point).
    await kitchen.on();
    later(3_000);
    await printed();
    expect(kitchen.printed).toHaveLength(1);
    const ticket = kitchen.printed[0]!;
    for (const part of [
      'KITCHEN',
      'MAINS',
      '1 x Burger',
      '+ Well done',
      'Seat 2',
      '! No salt',
      'Marco Rossi',
    ])
      expect(ticket).toContain(part);
    overview = (await consoleCall('GET', '/relay/overview')).json();
    expect(overview.printers.find((p: { id: string }) => p.id === k.id)).toMatchObject({
      state: 'ready',
      waiting: 0,
    });
    // Printed once: another round prints nothing more.
    later(60_000);
    await printed();
    expect([kitchen.printed.length, bar.printed.length]).toEqual([1, 1]);
    await kitchen.off();
    await bar.off();
    await r.app.close();
  });

  it('keeps each printer in order: a job waiting to retry holds back the jobs after it', async () => {
    const { r, consoleCall, addPrinter, printed, later } = await printingRelay();
    const printer = await fakePrinter(); // off for now
    const p = await addPrinter({ name: 'Bar printer', host: '127.0.0.1', port: printer.port });
    expect((await consoleCall('POST', `/relay/printers/${p.id}/test`)).statusCode).toBe(200);
    await printed(); // the first job fails and waits 2 s for its retry

    // The printer is back and a second job comes in before the first one's retry is due.
    await printer.on();
    later(1);
    expect((await consoleCall('POST', `/relay/printers/${p.id}/test`)).statusCode).toBe(200);
    await printed();
    expect(printer.printed).toHaveLength(0);

    later(3_000);
    await printed();
    expect(printer.printed).toHaveLength(2);
    await printer.off();
    await r.app.close();
  });

  it('prints the receipt from the terminal once per tap, or says there is no receipt printer', async () => {
    const { r, call, signIn, addPrinter, printed } = await printingRelay();
    const token = await signIn(MARCO, '1234');
    const order = (
      await call('POST', '/api/v1/orders', {
        token,
        body: { locationId: L, type: 'takeaway', covers: 1 },
      })
    ).json();
    await call('POST', `/api/v1/orders/${order.id}/lines`, {
      token,
      body: { version: 1, menuItemId: LEMONADE },
    });
    await call('POST', `/api/v1/orders/${order.id}/send`, { token, body: { version: 2 } });
    const total = (await call('GET', `/api/v1/orders/${order.id}`, { token })).json().totalMinor;
    await call('POST', `/api/v1/orders/${order.id}/payments`, {
      token,
      body: { method: 'card', amountMinor: total, reference: 'A1B2C3' },
    });

    const none = await call('POST', `/api/v1/orders/${order.id}/receipt/print`, { token });
    expect(none.statusCode).toBe(409);
    expect(none.json().error.code).toBe('NO_RECEIPT_PRINTER');

    const front = await fakePrinter();
    await front.on();
    await addPrinter({
      name: 'Front bar printer',
      host: '127.0.0.1',
      port: front.port,
      receipts: true,
    });
    const TAP = randomUUID();
    const tap = () =>
      call('POST', `/api/v1/orders/${order.id}/receipt/print`, { token, command: TAP });
    const first = await tap();
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json().printers).toEqual(['Front bar printer']);
    // The answer was lost and the terminal sent it again: still one receipt.
    expect((await tap()).headers['x-command-replayed']).toBe('true');
    await printed();
    expect(front.printed).toHaveLength(1);
    const receipt = front.printed[0]!;
    for (const part of [
      'Order #',
      'Takeaway',
      '1 x Lemonade',
      'Tax 8.875%',
      'Card - approval A1B2C3',
      'Paid in full',
    ])
      expect(receipt).toContain(part);
    // Without a second currency nothing is added, kept or sent.
    expect(receipt).not.toContain('SOS');
    expect(await r.db.select().from(schema.liveReceiptRates)).toEqual([]);
    // A kitchen printer is never used for receipts, and the call needs a signed-in tablet.
    expect((await call('POST', `/api/v1/orders/${order.id}/receipt/print`, {})).statusCode).toBe(
      401,
    );
    await front.off();
    await r.app.close();
  });

  it('a delivery: the kitchen’s paper says Delivery and a first name, the bill where it goes', async () => {
    const { r, call, signIn, addPrinter, printed, later } = await printingRelay();
    const token = await signIn(MARCO, '1234');
    const [kitchen, front] = [await fakePrinter(), await fakePrinter()];
    await kitchen.on();
    await front.on();
    const at = { host: '127.0.0.1' };
    await addPrinter({ ...at, name: 'Kitchen', port: kitchen.port, stationIds: [KITCHEN] });
    await addPrinter({ ...at, name: 'Front', port: front.port, receipts: true });
    const order = (
      await call('POST', '/api/v1/orders/place', {
        token,
        command: randomUUID(),
        body: {
          id: newId(),
          locationId: L,
          type: 'delivery',
          covers: 1,
          delivery: {
            name: 'Lucia Bianchi',
            phone: '212 555 0100',
            address: '5 Bank Street\n2nd floor',
          },
          lines: [
            {
              id: newId(),
              menuItemId: BURGER,
              unitPriceMinor: 1_200,
              quantity: 1,
              modifierOptionIds: [WELL],
            },
          ],
          totalMinor: 1_306,
        },
      })
    ).json();
    await printed();
    expect(kitchen.printed).toHaveLength(1);
    expect(kitchen.printed[0]).toContain(`#${order.orderNumber} Delivery`);
    expect(kitchen.printed[0]).toContain('Lucia');
    expect(kitchen.printed[0]).not.toMatch(/Bianchi|212|Bank Street|2nd floor/);

    const print = () =>
      call('POST', `/api/v1/orders/${order.id}/receipt/print`, { token, command: randomUUID() });
    expect((await print()).statusCode).toBe(200);
    await printed();
    expect(front.printed).toHaveLength(1);
    for (const part of [
      `Order #${order.orderNumber} - Delivery`,
      'Deliver to Lucia Bianchi',
      '(212) 555-0100',
      '5 Bank Street',
      '2nd floor',
      'NOT PAID',
    ])
      expect(front.printed[0]).toContain(part);

    // One that never came out holds the address: after 90 days it is gone.
    await front.off();
    await print();
    await printed();
    later(20 * 60_000);
    await printed();
    const jobs = () => r.db.select().from(schema.printJobs);
    const [lost] = (await jobs()).filter((j) => j.status !== 'printed');
    expect(Buffer.from(lost!.data, 'base64').toString('latin1')).toContain('Bank Street');
    await r.online.forgetGuests(new Date(Date.now() + 91 * 86_400_000));
    expect(await jobs()).toEqual([]);
    await kitchen.off();
    await r.app.close();
  });

  it('prints the bill before payment: NOT PAID and what is due, and the receipt after it as ever', async () => {
    const { r, call, signIn, addPrinter, printed } = await printingRelay();
    const token = await signIn(MARCO, '1234');
    const front = await fakePrinter();
    await front.on();
    await addPrinter({
      name: 'Front bar printer',
      host: '127.0.0.1',
      port: front.port,
      receipts: true,
    });
    const order = (
      await call('POST', '/api/v1/orders', {
        token,
        body: { locationId: L, type: 'takeaway', covers: 1 },
      })
    ).json();
    const url = `/api/v1/orders/${order.id}`;
    await call('POST', `${url}/lines`, { token, body: { menuItemId: LEMONADE, quantity: 12 } });
    await call('POST', `${url}/send`, { token, body: {} });
    const total: number = (await call('GET', url, { token })).json().totalMinor;
    const print = async () => {
      const res = await call('POST', `${url}/receipt/print`, { token, command: randomUUID() });
      expect(res.statusCode, res.body).toBe(200);
      await printed();
      return front.printed.at(-1)!;
    };
    const pay = (amountMinor: number) =>
      call('POST', `${url}/payments`, {
        token,
        body: { method: 'card', amountMinor, reference: 'A1B2C3' },
      });
    const row = (label: string, minor: number) =>
      new RegExp(`${label} +\\${formatMinor(minor)}\\n`);

    const bill = await print();
    expect(bill).toContain('12 x Lemonade');
    expect(bill).toMatch(/NOT PAID\n/);
    expect(bill).toMatch(row('Balance due', total));
    expect(bill).not.toContain('Paid in full');

    // A guest has paid a part: the paper does not tell them that nothing was paid.
    await pay(1000);
    const part = await print();
    expect(part).toMatch(/NOT PAID IN FULL\n/);
    expect(part).toMatch(row('Balance due', total - 1000));

    await pay(total - 1000);
    const receipt = await print();
    expect(receipt).not.toContain('NOT PAID');
    expect(receipt).toMatch(row('Paid in full', total));
    // The paid receipt again is a copy; it and the unpaid bills before it were none.
    for (const first of [bill, part, receipt]) expect(first).not.toContain('COPY');
    const again = await print();
    expect(again).toMatch(/COPY\n/);
    expect(again).toMatch(row('Paid in full', total));
    const jobs = await r.db.select().from(schema.printJobs);
    expect(jobs.filter((j) => j.kind === 'receipt').map((j) => j.title.split(' ')[0])).toEqual([
      'Bill',
      'Bill',
      'Receipt',
      'Receipt',
    ]);
    await front.off();
    await r.app.close();
  });

  it('Test print, paper status, giving up after 15 minutes and printing again', async () => {
    const { r, call, consoleCall, addPrinter, printed, later } = await printingRelay();
    expect((await consoleCall('POST', '/relay/printers/test')).json().error.code).toBe(
      'NO_PRINTERS',
    );
    // Printers are on this network only, and the console needs a manager.
    expect(
      (await consoleCall('POST', '/relay/printers', { name: 'Cloud', host: '8.8.8.8', port: 9100 }))
        .statusCode,
    ).toBe(400);
    expect((await call('GET', '/relay/printers')).statusCode).toBe(401);

    const front = await fakePrinter();
    await front.on();
    front.setPaper(0x1e);
    const p = await addPrinter({
      name: 'Front bar printer',
      host: '127.0.0.1',
      port: front.port,
      receipts: true,
      stationIds: [BAR, NONE],
    });
    await r.printing.checkAll();
    let list = (await consoleCall('GET', '/relay/printers')).json();
    expect(list.printers[0]).toMatchObject({ state: 'paper_low', detail: 'Paper low' });
    expect(list.stations.map((s: { name: string }) => s.name)).toEqual([
      'Kitchen',
      'Bar',
      'Items without a station',
    ]);

    const test = await consoleCall('POST', '/relay/printers/test');
    expect(test.json().printers).toEqual(['Front bar printer']);
    await printed();
    expect(front.printed[0]).toContain('Test print');
    expect(front.printed[0]).toContain('Prints: Receipts, Bar, Items without a station');
    expect(front.printed[0]).toContain('1234567890'.repeat(4));
    // Low paper still prints, and stays "Paper low" until the next check says otherwise.
    list = (await consoleCall('GET', '/relay/printers')).json();
    expect(list.printers[0]).toMatchObject({ state: 'paper_low', waiting: 0 });

    // Off for good: a job waits, then after 15 minutes is given up on (the KDS still has the tickets).
    await front.off();
    await consoleCall('POST', `/relay/printers/${p.id}/test`);
    await printed();
    later(16 * 60_000);
    await printed();
    list = (await consoleCall('GET', '/relay/printers')).json();
    expect(list.printers[0]).toMatchObject({ waiting: 0, failed: 1 });
    // Back on: "Print again" sends it.
    await front.on();
    expect((await consoleCall('POST', `/relay/printers/${p.id}/retry`)).json()).toEqual({
      requeued: 1,
    });
    await printed();
    expect(front.printed).toHaveLength(2);
    list = (await consoleCall('GET', '/relay/printers')).json();
    expect(list.printers[0]).toMatchObject({ waiting: 0, failed: 0 });
    await front.off();
    await r.app.close();
  });

  /** Marco sends a burger to the kitchen on table T1; a kitchen printer, on or off. */
  async function sentBurger(on = true) {
    const p = await printingRelay();
    const kitchen = await fakePrinter();
    if (on) await kitchen.on();
    const printer = await p.addPrinter({
      name: 'Kitchen printer',
      host: '127.0.0.1',
      port: kitchen.port,
      stationIds: [KITCHEN],
    });
    const token = await p.signIn(MARCO, '1234');
    const order = (
      await p.call('POST', '/api/v1/orders', {
        token,
        body: { locationId: L, type: 'dine_in', tableId: T1, covers: 2 },
      })
    ).json();
    const add = (menuItemId: string, body: object = {}) =>
      p.call('POST', `/api/v1/orders/${order.id}/lines`, { token, body: { menuItemId, ...body } });
    await add(BURGER, { modifierOptionIds: [WELL], note: 'No salt', quantity: 2 });
    await p.call('POST', `/api/v1/orders/${order.id}/send`, { token, body: {} });
    await p.printed();
    const read = async () => (await p.call('GET', `/api/v1/orders/${order.id}`, { token })).json();
    const line = (await read()).lines[0] as { id: string; ticketId: string };
    const again = (body: object = { reason: 'Ticket lost' }, command?: string, who = token) =>
      p.call('POST', `/api/v1/orders/${order.id}/tickets/${line.ticketId}/reprint`, {
        token: who,
        body,
        ...(command ? { command } : {}),
      });
    const records = async () =>
      (await p.r.store.read((db) => db.select().from(schema.outbox).orderBy(schema.outbox.seq)))
        .filter((e) => e.kind === 'ticket.reprinted')
        .map((e) => e.payload as TicketReprintedEvent);
    return { ...p, kitchen, printer, token, order, line, again, records, read, add };
  }

  it('a ticket printed again says REPRINT, once per tap, and changes nothing on the order', async () => {
    const s = await sentBurger();
    const second = await fakePrinter();
    await second.on();
    // Another printer of the same station: both get it.
    await s.addPrinter({
      name: 'Pass printer',
      host: '127.0.0.1',
      port: second.port,
      stationIds: [KITCHEN],
    });
    expect(s.kitchen.printed).toHaveLength(1);
    const before = await s.read();
    const board = async () => await s.r.store.read((db) => db.select().from(schema.liveTickets));
    const tickets = await board();
    const TAP = randomUUID();
    const first = await s.again({ reason: 'Ticket lost' }, TAP);
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toEqual({
      hadNotPrinted: false,
      printers: ['Kitchen printer', 'Pass printer'],
    });
    expect((await s.again({ reason: 'Ticket lost' }, TAP)).headers['x-command-replayed']).toBe(
      'true',
    );
    await s.printed();
    expect([s.kitchen.printed.length, second.printed.length]).toEqual([2, 1]);
    const paper = s.kitchen.printed[1]!;
    for (const part of [
      'REPRINT',
      'do not make twice',
      'Marco Rossi',
      '- Ticket lost',
      '2 x Burger',
      '! No salt',
    ])
      expect(paper).toContain(part);
    expect(paper).not.toContain('PRINTED LATE');
    // The mark is above everything else.
    expect(paper.indexOf('REPRINT')).toBeLessThan(paper.indexOf('KITCHEN'));
    // Not the bill, not a total, not the version, not the ticket.
    expect(await s.read()).toEqual(before);
    expect(await board()).toEqual(tickets);
    expect(await s.records()).toMatchObject([
      {
        by: { membershipId: MARCO, name: 'Marco Rossi' },
        reprint: {
          ticketId: s.line.ticketId,
          orderId: s.order.id,
          orderNumber: s.order.orderNumber,
          tableName: 'T1',
          stationName: 'Kitchen',
          items: [{ name: 'Burger', quantity: 2 }],
          hadNotPrinted: false,
          source: 'till',
          reason: 'Ticket lost',
        },
      },
    ]);
    // Neither the kitchen's note nor anything about a guest goes along.
    expect(JSON.stringify(await s.records())).not.toContain('No salt');
    await s.kitchen.off();
    await second.off();
    await s.r.app.close();
  });

  it('refuses: no reason, a ticket that still waits, all items voided, a closed bill, no permission', async () => {
    const s = await sentBurger(false);
    const code = async (res: ReturnType<typeof s.again>) => {
      const r = await res;
      return [r.statusCode, r.json().error?.code];
    };
    expect(await code(s.again({ reason: ' ' }))).toEqual([400, 'VALIDATION_ERROR']);
    expect(await code(s.again())).toEqual([409, 'STILL_WAITING']);
    await s.kitchen.on();
    s.later(3_000);
    await s.printed();
    const ana = await s.signIn(ANA, '4321');
    // Another item of a later send stays out of this ticket; a voided one is left out.
    const wrong = await s.call(
      'POST',
      `/api/v1/orders/${s.order.id}/tickets/${randomUUID()}/reprint`,
      { token: s.token, body: { reason: 'Ticket lost' } },
    );
    expect(wrong.statusCode).toBe(404);
    await s.call('POST', `/api/v1/orders/${s.order.id}/lines/${s.line.id}/void`, {
      token: ana,
      body: { reason: 'Wrong dish' },
    });
    expect(await code(s.again())).toEqual([409, 'NOTHING_TO_PRINT']);
    await s.call('POST', `/api/v1/orders/${s.order.id}/cancel`, { token: ana, body: {} });
    expect((await s.again()).statusCode).toBe(409);
    expect(await s.records()).toEqual([]);
    expect(s.kitchen.printed).toHaveLength(1);
    await s.kitchen.off();
    await s.r.app.close();
  });

  it('a ticket that never printed says PRINTED LATE, from the till and from the venue PC', async () => {
    const s = await sentBurger(false);
    s.later(16 * 60_000);
    await s.printed(); // given up on
    // The venue PC, while the printer is still off: given up on a second time.
    const retry = () => s.consoleCall('POST', `/relay/printers/${s.printer.id}/retry`);
    expect((await retry()).json()).toEqual({ requeued: 1 });
    await s.printed();
    s.later(16 * 60_000);
    await s.printed();
    // The till: it takes the place of the one that failed, so "Print again" cannot bring that out too.
    await s.kitchen.on();
    const res = await s.again({ reason: 'Printer problem' });
    expect(res.json()).toEqual({ hadNotPrinted: true, printers: ['Kitchen printer'] });
    await s.printed();
    expect((await retry()).json()).toEqual({ requeued: 0 });
    await s.printed();
    expect(s.kitchen.printed).toHaveLength(1);
    const paper = s.kitchen.printed[0]!;
    expect(paper).toContain('PRINTED LATE');
    expect(paper).toContain('was not printed before');
    expect(paper).not.toContain('REPRINT');
    expect(paper.split('PRINTED LATE')).toHaveLength(2);
    // It has printed now: once more is a reprint.
    expect((await s.again()).json().hadNotPrinted).toBe(false);
    expect((await s.records()).map((e) => [e.by.name, e.reprint])).toMatchObject([
      [
        'Ana Costa',
        { hadNotPrinted: true, source: 'console', reason: 'Did not print', tabletName: null },
      ],
      ['Marco Rossi', { hadNotPrinted: true, source: 'till', reason: 'Printer problem' }],
      ['Marco Rossi', { hadNotPrinted: false }],
    ]);
    await s.kitchen.off();
    await s.r.app.close();
  });

  it('the venue PC: PRINTED LATE when it came out nowhere, REPRINT when another printer had it', async () => {
    const s = await sentBurger(false);
    const pass = await fakePrinter();
    await pass.on();
    await s.addPrinter({
      name: 'Pass printer',
      host: '127.0.0.1',
      port: pass.port,
      stationIds: [KITCHEN],
    });
    // A second ticket, printed on the pass only.
    await s.add(BURGER, { modifierOptionIds: [WELL] });
    await s.call('POST', `/api/v1/orders/${s.order.id}/send`, { token: s.token, body: {} });
    await s.printed();
    expect(pass.printed).toHaveLength(1);
    s.later(16 * 60_000);
    await s.printed();
    await s.kitchen.on();
    expect((await s.consoleCall('POST', `/relay/printers/${s.printer.id}/retry`)).json()).toEqual({
      requeued: 2,
    });
    await s.printed();
    expect(s.kitchen.printed.map((t) => /PRINTED LATE|REPRINT/.exec(t)?.[0])).toEqual([
      'PRINTED LATE',
      'REPRINT',
    ]);
    expect((await s.records()).map((e) => e.reprint.hadNotPrinted)).toEqual([true, false]);
    await s.kitchen.off();
    await pass.off();
    await s.r.app.close();
  });
});
