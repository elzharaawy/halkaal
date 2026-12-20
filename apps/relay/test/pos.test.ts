import { schema } from '@tably/db/sqlite';
import { type RelaySnapshot } from '@tably/domain';
import { asc } from 'drizzle-orm';
import { argon2id } from 'hash-wasm';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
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
const MEDIUM = id(120);
const WELL = id(121);
const T1 = id(130);
const MARCO = id(140);
const ANA = id(141);
const TABLET = 'tablet-token';
const KDS = 'kds-token';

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
        permissions: ['pos:use'],
        pinHash: await pinHash('1234'),
      },
      {
        membershipId: ANA,
        userId: id(143),
        displayName: 'Ana Costa',
        roleKey: 'manager',
        permissions: ['pos:use', 'orders:void'],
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
async function pairedRelay(dir = mkdtempSync(path.join(tmpdir(), 'tably-relay-'))) {
  if (!dirs.includes(dir)) dirs.push(dir);
  const cloud = fakeCloud(snapshot);
  const r = await buildRelay(config(dir), {
    fetch: cloud.fetch,
    startSync: false,
    startPairing: false,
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
    opts: { token?: string; device?: string; body?: object } = {},
  ) =>
    r.app.inject({
      method,
      url,
      headers: {
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts.device ? { 'x-device-token': opts.device } : {}),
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
  return { r, dir, call, signIn, events };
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
    });
    expect((await call('GET', '/api/v1/terminal/staff')).statusCode).toBe(401);
    const staff = (await call('GET', '/api/v1/terminal/staff', { device: TABLET })).json().staff;
    expect(staff).toEqual([
      { membershipId: ANA, displayName: 'Ana Costa', role: 'manager', canApprove: true },
      { membershipId: MARCO, displayName: 'Marco Rossi', role: 'server', canApprove: false },
    ]);
    expect((await call('GET', '/api/v1/terminal/device', { device: TABLET })).json()).toMatchObject(
      { name: 'Tablet 1', kind: 'terminal', locationId: L },
    );

    const token = await signIn(MARCO, '1234');
    const claims = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString());
    expect(claims).toMatchObject({ mid: MARCO, lid: L, perms: ['pos:use'], did: id(180) });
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
    expect((await call('POST', '/api/v1/kds/recall', { device: KDS })).json()).toMatchObject({
      id: ticketId,
      status: 'new',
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
    const { r, call, events } = await pairedRelay();
    const made = await call('POST', '/relay/tablet-codes', {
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
    const listed = (await call('GET', '/relay/tablets')).json().tablets;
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

  it('shows the console its sync queue and who is on the network', async () => {
    const { r, call, signIn } = await pairedRelay();
    const token = await signIn(MARCO, '1234');
    await call('POST', '/api/v1/orders', {
      token,
      body: { locationId: L, type: 'dine_in', tableId: T1, covers: 2 },
    });
    let overview = (await call('GET', '/relay/overview')).json();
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
    overview = (await call('GET', '/relay/overview')).json();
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
});
