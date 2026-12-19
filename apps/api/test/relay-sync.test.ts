import { schema as sqlite } from '@tably/db/sqlite';
import { schema } from '@tably/db/pg';
import { loadRelayConfig } from '@tably/relay/src/config';
import { buildRelay } from '@tably/relay/src/server';
import { asc, eq } from 'drizzle-orm';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb } from '../src/db';
import { bearer, createTestApp, loginAs, ORG_A, resetDatabase, STAFF_PIN } from './helpers';

/*
 * The real Relay (SQLite, its routes, its sync worker) against the real API (Postgres), connected through a
 * fetch that calls the API in-process. The "internet" can be cut: before a request leaves, or after the cloud
 * has handled it but before the answer gets back (the hard case: the Relay cannot know it was applied).
 */

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
const owners = createDb(process.env.DATABASE_OWNER_URL!);
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
  await owners.pool.end();
});

const dirs: string[] = [];
const relays: { app: { close: () => Promise<unknown> } }[] = [];
afterEach(async () => {
  for (const r of relays.splice(0)) await r.app.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const biz = ORG_A.ids.business;
const loc = ORG_A.ids.location;

async function ok<T = Record<string, unknown>>(
  res: Promise<{ statusCode: number; body: string; json: () => unknown }>,
  status = 200,
): Promise<T> {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  return r.json() as T;
}

const cloud = (method: 'GET' | 'POST', url: string, payload?: unknown) =>
  ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: bearer(owner),
    payload: payload as never,
  });

let burger: string;
beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const tax = await ok<{ id: string }>(
    cloud('POST', `/businesses/${biz}/tax-categories`, { name: 'Sales tax', ratePpm: 88_750 }),
    201,
  );
  const cat = await ok<{ id: string }>(
    cloud('POST', `/businesses/${biz}/menu-categories`, { name: 'Mains' }),
    201,
  );
  burger = (
    await ok<{ id: string }>(
      cloud('POST', `/businesses/${biz}/menu-items`, {
        categoryId: cat.id,
        taxCategoryId: tax.id,
        name: 'Burger',
        basePriceMinor: 1200,
      }),
      201,
    )
  ).id;
});

/** The venue's internet. */
interface Net {
  down: boolean;
  /** Lose the answer of the event batch with this number (the cloud did handle it). */
  loseAnswerOf: number | null;
  /** Cut the line before the next n event batches leave the Relay. */
  failBeforeSend: number;
  batches: number;
}

function internet(net: Net): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const isBatch = url.pathname === '/api/v1/relay/events';
    if (net.down) throw new TypeError('fetch failed: getaddrinfo ENOTFOUND');
    if (isBatch && net.failBeforeSend > 0) {
      net.failBeforeSend -= 1;
      throw new TypeError('fetch failed: connect ETIMEDOUT');
    }
    const res = await ctx.app.inject({
      method: (init?.method ?? 'GET') as 'GET',
      url: url.pathname + url.search,
      headers: init?.headers as Record<string, string>,
      payload: init?.body as string | undefined,
    });
    if (isBatch) {
      net.batches += 1;
      if (net.batches === net.loseAnswerOf) throw new TypeError('fetch failed: socket hang up');
    }
    return new Response(res.body, {
      status: res.statusCode,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
}

/** A Relay paired with ORG_A's location through the real pairing flow, holding the HQ data. */
async function pairedRelay(net: Net, batchSize = 5) {
  const dir = mkdtempSync(path.join(tmpdir(), 'tably-relay-sync-'));
  dirs.push(dir);
  const config = loadRelayConfig({
    RELAY_DB_PATH: path.join(dir, 'relay.sqlite'),
    LOG_LEVEL: 'silent',
    RELAY_TERMINAL_DIST: path.join(dir, 'none'),
    RELAY_KDS_DIST: path.join(dir, 'none'),
    RELAY_CONSOLE_DIST: path.join(dir, 'none'),
  });
  const r = await buildRelay(config, {
    fetch: internet(net),
    startSync: false,
    startPairing: false,
    sync: { batchSize },
  });
  relays.push(r);
  const state = await r.pairing.tick();
  expect(state.status).toBe('unpaired');
  const code = state.status === 'unpaired' ? state.code : '';
  await ok(cloud('POST', `/locations/${loc}/relays`, { code, name: 'Back office PC' }), 201);
  expect((await r.pairing.tick()).status).toBe('paired');
  await vi.waitFor(() => expect(r.sync.upload).not.toBeNull());
  expect((await r.sync.tick()).cloud).toBe('ok');
  expect(r.hq.summary()).not.toBeNull();
  return r;
}

type Relay = Awaited<ReturnType<typeof pairedRelay>>;

async function staffOn(r: Relay) {
  const res = await ok<{ accessToken: string }>(
    r.app.inject({
      method: 'POST',
      url: '/api/v1/auth/pin-login',
      headers: { 'x-device-token': ORG_A.deviceToken },
      payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
    }),
  );
  const token = res.accessToken;
  return (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
    r.app.inject({
      method,
      url: `/api/v1${url}`,
      headers: bearer(token),
      payload: payload as never,
    });
}

/** A takeaway order: two burgers and one more, the first two sent, the last removed again. */
async function trade(pos: Awaited<ReturnType<typeof staffOn>>) {
  let order = await ok<{ id: string; version: number }>(
    pos('POST', '/orders', { locationId: loc, type: 'takeaway', covers: 1 }),
    201,
  );
  for (let i = 0; i < 2; i++)
    order = await ok(
      pos('POST', `/orders/${order.id}/lines`, { menuItemId: burger, course: 2, quantity: 1 }),
      201,
    );
  order = (
    await ok<{ order: typeof order }>(
      pos('POST', `/orders/${order.id}/send`, { version: order.version }),
    )
  ).order;
  const extra = await ok<{ id: string; version: number; lines: { id: string; status: string }[] }>(
    pos('POST', `/orders/${order.id}/lines`, { menuItemId: burger, course: 3 }),
    201,
  );
  const pending = extra.lines.find((l) => l.status === 'pending')!;
  await ok(pos('DELETE', `/orders/${order.id}/lines/${pending.id}?version=${extra.version}`));
  return order.id;
}

const outbox = (r: Relay) =>
  r.store.read((db) => db.select().from(sqlite.outbox).orderBy(asc(sqlite.outbox.seq)));

async function cloudState() {
  const orders = await owners.db
    .select()
    .from(schema.orders)
    .where(eq(schema.orders.locationId, loc))
    .orderBy(asc(schema.orders.orderNumber));
  const lines = await owners.db.select().from(schema.orderLines);
  const tickets = await owners.db.select().from(schema.kitchenTickets);
  const [stream] = await owners.db.select().from(schema.relayStreams);
  return { orders, lines, tickets, stream };
}

describe('relay up-sync', () => {
  it('sends the outbox in seq order and the cloud holds the same orders', async () => {
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net);
    const pos = await staffOn(r);
    const orderId = await trade(pos);

    const status = await r.sync.tick();
    expect(status).toMatchObject({ cloud: 'ok', pending: 0, lastError: null });
    const events = await outbox(r);
    expect(events.every((e) => e.status === 'sent')).toBe(true);
    expect(status.lastSyncedSeq).toBe(events.at(-1)!.seq);

    const relayOrder = await ok<{ version: number; totalMinor: number; lines: unknown[] }>(
      pos('GET', `/orders/${orderId}`),
    );
    const { orders, lines, tickets, stream } = await cloudState();
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({
      id: orderId,
      orderNumber: 1,
      version: relayOrder.version,
      status: 'open',
      openedByMembershipId: ORG_A.ids.staffMembership,
    });
    // The removed pending line is gone in the cloud too; the two sent ones point at their ticket.
    expect(lines).toHaveLength(2);
    expect(lines.every((l) => l.status === 'sent' && l.ticketId === tickets[0]!.id)).toBe(true);
    expect(lines.every((l) => l.unitPriceMinor === 1200 && l.taxRatePpm === 88_750)).toBe(true);
    expect(stream).toMatchObject({ lastSeq: events.at(-1)!.seq, queuePending: 0 });

    // The cloud API reads the synced order like any other, with the same totals.
    const there = await ok<{ totalMinor: number; lines: unknown[] }>(
      cloud('GET', `/orders/${orderId}`),
    );
    expect(there).toMatchObject({ totalMinor: relayOrder.totalMinor, lines: relayOrder.lines });
  });

  it('loses nothing and applies nothing twice when the internet drops mid-sync', async () => {
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net, 4);
    const acks: { applied: number; skipped: number; lastSeq: number }[] = [];
    const send = r.sync.upload!;
    r.sync.upload = async (batch) => {
      const ack = await send(batch);
      acks.push(ack);
      return ack;
    };

    // Offline: the venue keeps trading; everything waits in the outbox.
    net.down = true;
    const pos = await staffOn(r);
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push(await trade(pos));
    expect((await r.sync.tick()).cloud).toBe('down');
    const all = await outbox(r);
    const lastSeq = all.at(-1)!.seq!;
    expect(all.length).toBeGreaterThan(12);
    expect(all.map((e) => e.seq)).toEqual(all.map((_, i) => i + 1));
    expect(all.every((e) => e.status === 'pending')).toBe(true);
    expect(r.sync.status.offlineSince).not.toBeNull();
    expect((await cloudState()).orders).toHaveLength(0);

    // Back online, then cut mid-sync: batch 1 is confirmed; batch 2 reaches the cloud and is applied, but
    // the answer is lost, so the Relay still thinks events 5-8 are unsent.
    net.down = false;
    net.loseAnswerOf = net.batches + 2;
    expect((await r.sync.tick()).cloud).toBe('down');
    let rows = await outbox(r);
    expect(rows.filter((e) => e.status === 'sent').map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect((await cloudState()).stream!.lastSeq).toBe(8);

    // The next attempt dies before it leaves the venue: nothing changes on either side.
    net.failBeforeSend = 1;
    expect((await r.sync.tick()).cloud).toBe('down');
    expect((await outbox(r)).filter((e) => e.status === 'sent')).toHaveLength(4);
    expect((await cloudState()).stream!.lastSeq).toBe(8);

    // The connection holds: 5-8 go again and are skipped, the rest are applied once.
    const status = await r.sync.tick();
    expect(status).toMatchObject({ cloud: 'ok', pending: 0, lastSyncedSeq: lastSeq });
    expect(status.offlineSince).toBeNull();
    rows = await outbox(r);
    expect(rows.every((e) => e.status === 'sent')).toBe(true);
    const lost = 4; // batch 2 was applied, but its answer never arrived
    expect(acks.reduce((n, a) => n + a.applied, 0) + lost).toBe(all.length);
    expect(acks.reduce((n, a) => n + a.skipped, 0)).toBe(lost);

    // The cloud holds exactly what the Relay holds.
    const { orders, lines, tickets, stream } = await cloudState();
    expect(stream).toMatchObject({ lastSeq, queuePending: 0 });
    expect(orders.map((o) => o.id).sort()).toEqual([...ids].sort());
    expect(orders.map((o) => o.orderNumber)).toEqual([1, 2, 3]);
    for (const id of ids) {
      const there = await ok<{ version: number; lines: { id: string; status: string }[] }>(
        pos('GET', `/orders/${id}`),
      );
      expect(orders.find((o) => o.id === id)!.version).toBe(there.version);
      expect(
        lines
          .filter((l) => l.orderId === id)
          .map((l) => l.id)
          .sort(),
      ).toEqual(there.lines.map((l) => l.id).sort());
    }
    expect(lines).toHaveLength(6);
    expect(tickets).toHaveLength(3);

    // Sending everything again (a Relay restored from a backup, say) changes nothing.
    const again = await send({
      events: rows.map((e) => ({
        seq: e.seq!,
        type: e.kind,
        aggregateId: e.aggregateId!,
        occurredAt: e.occurredAt!.toISOString(),
        payload: e.payload as Record<string, unknown>,
      })),
      sentAt: new Date().toISOString(),
      queue: { pending: 0, oldestAt: null },
    });
    expect(again).toMatchObject({ lastSeq, applied: 0, skipped: all.length });
  });

  it('refuses a batch that skips events (a gap), naming where to resume', async () => {
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net);
    const res = await r.sync.upload!({
      events: [
        {
          seq: 3,
          type: 'pin.locked',
          aggregateId: ORG_A.ids.staffMembership,
          occurredAt: new Date().toISOString(),
          payload: {},
        },
      ],
      sentAt: new Date().toISOString(),
      queue: { pending: 0, oldestAt: null },
    }).catch((e: unknown) => e as { status: number; code: string });
    expect(res).toMatchObject({ status: 409, code: 'SEQ_GAP' });
  });
});
