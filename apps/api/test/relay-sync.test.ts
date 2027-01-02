import { schema as sqlite } from '@tably/db/sqlite';
import { schema } from '@tably/db/pg';
import {
  computeTax,
  FAKE_HUMAN_TOKEN,
  newId,
  RELAY_CLOCK_WARN_MS,
  secondLine,
  secondOf,
  type AuditEntry,
  type CashierScreen,
  type Floor,
  type FailedPrint,
  type HeldBills,
  type HqPrinters,
  type HqKitchenBoard,
  type KitchenAlerts,
  type KitchenBoard,
  type KitchenReprintsReport,
  type KitchenTicket,
  type LiveShifts,
  type PaymentCheckState,
  type PaymentsToCheck,
  type Shift,
  type ShiftReport,
  type Receipt,
  type RelayLeftBehind,
  type RelayRollout,
  type RelayStatus,
  type SecondCurrency,
  type Order,
  type PosMenu,
  type VoidsRefundsReport,
} from '@tably/domain';
import { type OrderState, type RelayEvent, type ShiftState } from '@tably/pos-core';
import relayPkg from '@tably/relay/package.json' with { type: 'json' };
import { loadRelayConfig } from '@tably/relay/src/config';
import { CloudClient, loadPairing } from '@tably/relay/src/cloud';
import { loadState, orderOf } from '@tably/relay/src/pos-routes';
import { publicPem, makeRelease } from '@tably/relay/src/release';
import { buildRelay } from '@tably/relay/src/server';
import { readUpdateState, writeUpdateState } from '@tably/relay/src/updates';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import {
  constants,
  createPublicKey,
  generateKeyPairSync,
  publicEncrypt,
  randomUUID,
  type KeyObject,
} from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import https from 'node:https';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, withTenant } from '../src/db';
import { type LogMailer } from '../src/mail';
import { expireEveryOrg } from '../src/online/online-orders';
import { anonymiseEveryOrg } from '../src/online/retention';
import { reconcileStock } from '../src/stock/levels';
import { reconcileCredit, reconcileSales } from '../src/stock/reconcile-job';
import { createRelayCa } from '../src/relay/certificates';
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
  tradingDayAt,
} from './helpers';

/*
 * The real Relay (SQLite, its routes, its sync worker) against the real API (Postgres), connected through a
 * fetch that calls the API in-process. The "internet" can be cut: before a request leaves, or after the cloud
 * has handled it but before the answer gets back (the hard case: the Relay cannot know it was applied).
 */

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
const owners = createDb(process.env.DATABASE_OWNER_URL!);
// The Tably CA this cloud signs Relay certificates with (HTTPS on the venue network, plan §12).
const CA = createRelayCa({ domain: 'venue.tably.test', name: 'Tably Relay Test CA' });
/** What the Relay under test reports: the version in its package.json. */
const RELAY_VERSION = relayPkg.version;
// The cloud's RELAY_UPDATES_DIR: signed Relay releases (automatic updates).
const UPDATES = mkdtempSync(path.join(tmpdir(), 'tably-relay-releases-'));
beforeAll(async () => {
  ctx = await createTestApp({
    RELAY_CA_CERT: CA.cert,
    RELAY_CA_KEY: CA.key,
    RELAY_UPDATES_DIR: UPDATES,
  });
});
afterAll(async () => {
  await ctx.app.close();
  await owners.pool.end();
  rmSync(UPDATES, { recursive: true, force: true });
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

const cloud = (
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  url: string,
  payload?: unknown,
) =>
  onCloudClock(() =>
    ctx.app.inject({
      method,
      url: `/api/v1${url}`,
      headers: bearer(owner),
      payload: payload as never,
    }),
  );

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
  /** Lose the answer of any request to a path like this (the cloud did handle it). */
  loseAnswerFor?: RegExp;
  /** Cut the line for requests to a path like this: they never leave the Relay. */
  cut?: RegExp;
}

/**
 * The Relay's clock, for the clock-skew drill: `Date.now()` and `new Date()` run `offsetMs` ahead while the Relay
 * works, and on the cloud's time while a request is inside the API (both run in this process).
 */
const relayClock = { offsetMs: 0 };
const RealDate = Date;
class RelayDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length === 0) super(RealDate.now() + relayClock.offsetMs);
    else super(...(args as [number]));
  }
  static override now() {
    return RealDate.now() + relayClock.offsetMs;
  }
  static override [Symbol.hasInstance](value: unknown) {
    return Object.prototype.isPrototypeOf.call(RealDate.prototype, value as object);
  }
}
async function onCloudClock<T>(fn: () => Promise<T>): Promise<T> {
  const offset = relayClock.offsetMs;
  relayClock.offsetMs = 0;
  try {
    return await fn();
  } finally {
    relayClock.offsetMs = offset;
  }
}

function internet(net: Net): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const isBatch = url.pathname === '/api/v1/relay/events';
    if (net.down || net.cut?.test(url.pathname))
      throw new TypeError('fetch failed: getaddrinfo ENOTFOUND');
    if (isBatch && net.failBeforeSend > 0) {
      net.failBeforeSend -= 1;
      throw new TypeError('fetch failed: connect ETIMEDOUT');
    }
    const res = await onCloudClock(() =>
      ctx.app.inject({
        method: (init?.method ?? 'GET') as 'GET',
        url: url.pathname + url.search,
        headers: init?.headers as Record<string, string>,
        payload: init?.body as string | undefined,
      }),
    );
    if (isBatch) {
      net.batches += 1;
      if (net.batches === net.loseAnswerOf) throw new TypeError('fetch failed: socket hang up');
    }
    if (net.loseAnswerFor?.test(url.pathname)) throw new TypeError('fetch failed: socket hang up');
    return new Response(res.rawPayload, {
      status: res.statusCode,
      headers: { 'content-type': String(res.headers['content-type'] ?? 'application/json') },
    });
  }) as typeof fetch;
}

/** A new Relay showing its pairing code. */
async function unpairedRelay(
  net: Net,
  batchSize = 5,
  maxBatchesPerTick?: number,
  env: Record<string, string> = {},
  extra: RelayExtra = {},
) {
  const dir = mkdtempSync(path.join(tmpdir(), 'tably-relay-sync-'));
  dirs.push(dir);
  const r = await startRelay(dir, net, batchSize, maxBatchesPerTick, env, extra);
  const state = await r.pairing.tick();
  expect(state.status).toBe('unpaired');
  return { r, code: state.status === 'unpaired' ? state.code : '' };
}

/** More Relay options (automatic updates, the print worker's clock). */
type RelayExtra = Pick<NonNullable<Parameters<typeof buildRelay>[1]>, 'updates' | 'printing'>;

/** Start the Relay whose SQLite file is in `dir` (a new one, or the same box after a restart). */
async function startRelay(
  dir: string,
  net: Net,
  batchSize = 5,
  maxBatchesPerTick?: number,
  env: Record<string, string> = {},
  extra: RelayExtra = {},
) {
  const config = loadRelayConfig({
    ...env,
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
    startUpdates: false,
    sync: { batchSize, maxBatchesPerTick },
    ...extra,
  });
  relays.push(r);
  relayDirs.set(r, dir);
  return r;
}
const relayDirs = new WeakMap<object, string>();

/** A Relay paired with ORG_A's location through the real pairing flow, holding the HQ data. */
async function pairedRelay(
  net: Net,
  batchSize = 5,
  maxBatchesPerTick?: number,
  env: Record<string, string> = {},
  extra: RelayExtra = {},
) {
  const { r, code } = await unpairedRelay(net, batchSize, maxBatchesPerTick, env, extra);
  await ok(cloud('POST', `/locations/${loc}/relays`, { code, name: 'Back office PC' }), 201);
  expect((await r.pairing.tick()).status).toBe('paired');
  await vi.waitFor(() => expect(r.sync.upload).not.toBeNull());
  expect((await r.sync.tick()).cloud).toBe('ok');
  expect(r.hq.summary()).not.toBeNull();
  return r;
}

type Relay = Awaited<ReturnType<typeof pairedRelay>>;

/** A new venue PC in place of the one there is. */
async function replacedRelay(net: Net): Promise<Relay> {
  const { r, code } = await unpairedRelay(net);
  await ok(cloud('POST', `/locations/${loc}/relays`, { code, name: 'New PC', replace: true }), 201);
  expect((await r.pairing.tick()).status).toBe('paired');
  await vi.waitFor(() => expect(r.sync.upload).not.toBeNull());
  expect((await r.sync.tick()).cloud).toBe('ok');
  return r;
}

/** The old PC hears that it was replaced, sends what it has, and takes the place of the other one. */
async function pairedAgain(old: Relay, line: Net, locationId = loc) {
  line.down = false;
  expect((await old.sync.tick()).lastError).toBe('This Relay was revoked in HQ: pair it again');
  await vi.waitFor(() => expect(old.pairing.state.status).toBe('unpaired'));
  old.pairing.stop();
  const { code } = old.pairing.state as { code: string };
  const claim = { code, name: 'Old PC', replace: true };
  await ok(cloud('POST', `/locations/${locationId}/relays`, claim), 201);
  expect((await old.pairing.tick()).status).toBe('paired');
  await vi.waitFor(() => expect(old.sync.upload).not.toBeNull());
  return old.sync.tick();
}

async function staffOn(
  r: Relay,
  who = { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
) {
  const res = await ok<{ accessToken: string }>(
    r.app.inject({
      method: 'POST',
      url: '/api/v1/auth/pin-login',
      headers: { 'x-device-token': ORG_A.deviceToken },
      payload: who,
    }),
  );
  const token = res.accessToken;
  return (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
    r.app.inject({
      method,
      url: `/api/v1${url}`,
      headers: { ...bearer(token), 'x-device-token': ORG_A.deviceToken },
      payload: payload as never,
    });
}

/** The manager signed in on the Relay (for an X report before the count). */
async function managerToken(r: Relay) {
  const res = await ok<{ accessToken: string }>(
    r.app.inject({
      method: 'POST',
      url: '/api/v1/auth/pin-login',
      headers: { 'x-device-token': ORG_A.deviceToken },
      payload: { membershipId: ORG_A.manager!.membershipId, pin: MANAGER_PIN },
    }),
  );
  return res.accessToken;
}

/** A terminal signed in on the cloud (a location before it has a Relay). */
async function cloudTerminal() {
  const pin = await ok<{ accessToken: string }>(
    ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/pin-login',
      headers: { 'x-device-token': ORG_A.deviceToken },
      payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
    }),
  );
  return (method: 'GET' | 'POST', url: string, payload?: unknown) =>
    ctx.app.inject({
      method,
      url: `/api/v1${url}`,
      headers: bearer(pin.accessToken),
      payload: payload as never,
    });
}

/** The Relay's open drawer as one from the day before. */
async function drawerFromYesterday(r: Relay) {
  const [row] = await r.db
    .select()
    .from(sqlite.liveShifts)
    .where(eq(sqlite.liveShifts.status, 'open'));
  const state = row!.data as ShiftState;
  const openedAt = new Date(Date.parse(state.openedAt) - 24 * 3_600_000);
  await r.db
    .update(sqlite.liveShifts)
    .set({ openedAt, data: { ...state, openedAt: openedAt.toISOString() } })
    .where(eq(sqlite.liveShifts.id, row!.id));
}

/** The seqs still waiting in a Relay's outbox. */
async function pendingSeqs(r: Relay) {
  const rows = await r.db
    .select({ seq: sqlite.outbox.seq })
    .from(sqlite.outbox)
    .where(eq(sqlite.outbox.status, 'pending'))
    .orderBy(asc(sqlite.outbox.seq));
  return rows.map((row) => row.seq);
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

/**
 * Money on the Relay arrives with slice 6; until then the test writes the events slice 6 will write, through
 * the Relay's own store (the change and its event in one transaction), so they travel the real outbox.
 */
function money(r: Relay) {
  const { identity } = r.auth.venue();
  const by = {
    membershipId: ORG_A.ids.staffMembership,
    name: ORG_A.staffName,
    deviceId: ORG_A.ids.device,
  };
  const states = new Map<string, OrderState>();

  async function change(state: OrderState, event: RelayEvent) {
    states.set(state.id, state);
    await r.store.write(identity, async (w) => {
      await w.db
        .update(sqlite.liveOrders)
        .set({ status: state.status, version: state.version, data: state })
        .where(eq(sqlite.liveOrders.id, state.id));
      w.emit(event);
    });
  }
  const current = async (orderId: string) =>
    states.get(orderId) ?? (await r.store.read((db) => loadState(db, orderId)))!;
  const emit = (event: RelayEvent) => r.store.write(identity, async (w) => w.emit(event));

  return {
    async openShift(at: string, floatMinor = 10_000): Promise<ShiftState> {
      const shift: ShiftState = {
        id: newId(),
        locationId: loc,
        drawerName: 'Drawer 1',
        status: 'open',
        openingFloatMinor: floatMinor,
        openedByMembershipId: ORG_A.ids.staffMembership,
        openedByName: ORG_A.staffName,
        openedAt: at,
        countedAt: null,
        countedByName: null,
        expectedMinor: null,
        countedMinor: null,
        differenceMinor: null,
        countDetail: null,
        closedByName: null,
        closeApprovedByName: null,
        closedAt: null,
      };
      await emit({ type: 'shift.opened', occurredAt: at, by, shift });
      return shift;
    },
    /** Pay the whole bill in cash; returns what was paid. */
    async pay(orderId: string, at: string, shiftId: string, tipMinor = 0): Promise<number> {
      const before = await current(orderId);
      const total = orderOf(before, () => null).totalMinor;
      const order: OrderState = {
        ...before,
        status: 'paid',
        closedAt: at,
        version: before.version + 1,
      };
      await change(order, {
        type: 'payment.captured',
        occurredAt: at,
        by,
        orderId,
        version: order.version,
        order,
        payment: {
          id: newId(),
          kind: 'payment',
          method: 'cash',
          amountMinor: total,
          tipMinor,
          tenderedMinor: total + tipMinor,
          changeMinor: 0,
          reference: null,
          label: null,
          shiftId,
          takenByMembershipId: ORG_A.ids.staffMembership,
          takenByName: ORG_A.staffName,
          reason: null,
          approvedByName: null,
          createdAt: at,
        },
      });
      return total;
    },
    /** Give back one of the first line in cash; returns what was given back. */
    async refundOne(orderId: string, at: string, shiftId: string): Promise<number> {
      const before = await current(orderId);
      const line = before.lines.find((l) => l.status === 'sent')!;
      const t = computeTax(line.unitPriceMinor, line.taxRatePpm);
      const order: OrderState = { ...before, version: before.version + 1 };
      await change(order, {
        type: 'refund.issued',
        occurredAt: at,
        by,
        orderId,
        version: order.version,
        order,
        refund: {
          id: newId(),
          kind: 'refund',
          method: 'cash',
          amountMinor: t.grossMinor,
          tipMinor: 0,
          tenderedMinor: null,
          changeMinor: 0,
          reference: null,
          label: null,
          shiftId,
          takenByMembershipId: ORG_A.ids.staffMembership,
          takenByName: ORG_A.staffName,
          reason: 'Cold',
          approvedByName: 'Mia Manager',
          createdAt: at,
        },
        lines: [{ orderLineId: line.id, quantity: 1, netMinor: t.netMinor, taxMinor: t.taxMinor }],
      });
      return t.grossMinor;
    },
    async paidOut(
      shift: ShiftState,
      at: string,
      amountMinor: number,
      expense?: { accountId: string; note: string | null },
    ) {
      await emit({
        type: 'cash.moved',
        occurredAt: at,
        by,
        shift,
        movement: {
          id: newId(),
          kind: 'out',
          amountMinor,
          reason: 'Milk',
          createdByName: ORG_A.staffName,
          approvedByName: 'Mia Manager',
          createdAt: at,
        },
        ...(expense ? { expense } : {}),
      });
    },
    async close(shift: ShiftState, at: string, expectedMinor: number, countedMinor: number) {
      const counted: ShiftState = {
        ...shift,
        countedAt: at,
        countedByName: ORG_A.staffName,
        expectedMinor,
        countedMinor,
        differenceMinor: countedMinor - expectedMinor,
        countDetail: { '10000': 1 },
      };
      await emit({ type: 'shift.counted', occurredAt: at, by, shift: counted });
      const closed: ShiftState = {
        ...counted,
        status: 'closed',
        closedAt: at,
        closedByName: ORG_A.staffName,
        closeApprovedByName: null,
      };
      await emit({ type: 'shift.closed', occurredAt: at, by, shift: closed });
    },
  };
}

async function journal() {
  const entries = await owners.db
    .select()
    .from(schema.journalEntries)
    .orderBy(asc(schema.journalEntries.entryDate), asc(schema.journalEntries.postedAt));
  const lines = await owners.db.select().from(schema.journalLines);
  const debits = lines.reduce((n, l) => n + l.debitMinor, 0);
  const credits = lines.reduce((n, l) => n + l.creditMinor, 0);
  const debitOf = (entryId: string) =>
    lines.filter((l) => l.entryId === entryId).reduce((n, l) => n + l.debitMinor, 0);
  return { entries, debits, credits, debitOf };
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
    // ... and takes the money (cash, so the drawer shift travels too).
    const m = money(r);
    const shift = await m.openShift(new Date().toISOString());
    let takings = 0;
    for (const id of ids) takings += await m.pay(id, new Date().toISOString(), shift.id);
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
    expect(orders.every((o) => o.status === 'paid')).toBe(true);

    // Each sale was posted exactly once, and the books balance.
    const books = await journal();
    expect(books.entries.map((e) => e.sourceType)).toEqual(['order', 'order', 'order']);
    expect(books.entries.map((e) => e.sourceId).sort()).toEqual([...ids].sort());
    expect(books.debits).toBe(books.credits);
    expect(books.debits).toBe(takings);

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
    expect((await journal()).entries).toHaveLength(3);
  });

  it('posts what arrives for a locked month on its first open day, linked to its own day', async () => {
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net, 50);
    const pos = await staffOn(r);
    const orderId = await trade(pos);
    const m = money(r);
    const shift = await m.openShift('2026-11-30T17:00:00Z');
    const paid = await m.pay(orderId, '2026-11-30T20:00:00Z', shift.id);
    await m.close(shift, '2026-11-30T22:00:00Z', 10_000 + paid, 10_000 + paid);
    // November is locked before the Relay gets through.
    await ok(
      cloud('POST', `/businesses/${ORG_A.ids.business}/period-locks`, { month: '2026-11' }),
      201,
    );
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });
    const books = await journal();
    expect(
      books.entries.map((e) => [e.sourceType, e.entryDate, e.lateOf, books.debitOf(e.id)]),
    ).toEqual([
      ['order', '2026-12-01', '2026-11-30', paid],
      ['shift_takings', '2026-12-01', '2026-11-30', paid],
    ]);
    // The sale itself keeps the time it happened.
    const [payment] = await owners.db.select().from(schema.payments);
    expect(payment!.createdAt).toEqual(new Date('2026-11-30T20:00:00Z'));
  });

  it('posts the ledger on the trading day each event happened, not the day it synced', async () => {
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net, 50);
    const pos = await staffOn(r);
    const orderId = await trade(pos);
    const m = money(r);
    // Saturday 12 December in London (the location's time zone). 02:30 on Sunday is still Saturday's trading
    // day (the day rolls over at 04:00).
    const shift = await m.openShift('2026-12-12T17:00:00Z');
    const paid = await m.pay(orderId, '2026-12-13T02:30:00Z', shift.id);
    await m.paidOut(shift, '2026-12-13T03:00:00Z', 2_000);
    // Monday 14 December: a refund and the drawer closed $1.00 short.
    const given = await m.refundOne(orderId, '2026-12-14T12:00:00Z', shift.id);
    const expected = 10_000 + paid - 2_000 - given;
    await m.close(shift, '2026-12-14T22:00:00Z', expected, expected - 100);

    // Synced on Sunday 20 December.
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0 });
    const books = await journal();
    expect(books.entries.map((e) => [e.sourceType, e.entryDate, books.debitOf(e.id)])).toEqual([
      ['order', '2026-12-12', paid],
      ['cash_movement', '2026-12-12', 2_000],
      ['refund', '2026-12-14', given],
      ['shift_close', '2026-12-14', 100],
      // The drawer ends below its $100 float (the paid out and the refund) and nothing waits for the bank: no takings.
    ]);
    expect(books.debits).toBe(books.credits);
    expect(books.entries.every((e) => e.locationId === loc)).toBe(true);

    // The money records keep the Relay's times, so the cloud's reports put them where they happened.
    const [cloudShift] = await owners.db.select().from(schema.shifts);
    expect(cloudShift).toMatchObject({
      id: shift.id,
      status: 'closed',
      differenceMinor: -100,
      closedAt: new Date('2026-12-14T22:00:00Z'),
    });
    const moneyRows = await owners.db
      .select()
      .from(schema.payments)
      .orderBy(asc(schema.payments.createdAt));
    expect(moneyRows.map((p) => [p.kind, p.amountMinor, p.createdAt.toISOString()])).toEqual([
      ['payment', paid, '2026-12-13T02:30:00.000Z'],
      ['refund', given, '2026-12-14T12:00:00.000Z'],
    ]);
    const receipt = await ok<{ refundedMinor: number; paidMinor: number }>(
      cloud('GET', `/orders/${orderId}/receipt`),
    );
    expect(receipt).toMatchObject({ paidMinor: paid, refundedMinor: given });
  });

  it('sets aside an event it cannot apply, holds the rest of that order, and replays them after the fix', async () => {
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net, 50);
    const pos = await staffOn(r);
    const [a, b] = [await trade(pos), await trade(pos)];
    const m = money(r);
    const shift = await m.openShift('2026-12-19T17:00:00Z');
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });

    // Someone removed Tips payable from the chart: a tip cannot be posted.
    const [tips] = await owners.db
      .delete(schema.accounts)
      .where(eq(schema.accounts.code, '2200'))
      .returning();
    expect(tips!.businessId).toBe(biz);
    await m.pay(a, '2026-12-19T20:00:00Z', shift.id, 300);
    await m.refundOne(a, '2026-12-19T20:30:00Z', shift.id);
    const paidB = await m.pay(b, '2026-12-19T21:00:00Z', shift.id);

    // The queue keeps moving: everything is acknowledged, B is in the books, A's two events wait.
    const status = await r.sync.tick();
    expect(status).toMatchObject({ cloud: 'ok', pending: 0, held: 2 });
    const all = await outbox(r);
    expect(all.every((e) => e.status === 'sent')).toBe(true);
    expect((await cloudState()).stream!.lastSeq).toBe(all.at(-1)!.seq);
    const held = await ok<{
      events: {
        id: string;
        type: string;
        reasonCode: string;
        reason: string;
        aggregateId: string;
        relayName: string;
      }[];
    }>(cloud('GET', `/sync-quarantine?locationId=${loc}`));
    expect(held.events.map((e) => [e.type, e.reasonCode, e.aggregateId])).toEqual([
      ['payment.captured', 'LEDGER_NOT_READY', a],
      ['refund.issued', 'HELD_BEHIND', a],
    ]);
    expect(held.events[0]!.reason).toMatch(/2200/);
    expect(held.events[0]!.relayName).toBe('Back office PC');
    expect(
      (await ok<{ relays: { state: string; held: number }[] }>(cloud('GET', '/relays/status')))
        .relays,
    ).toMatchObject([{ state: 'attention', held: 2 }]);
    const { orders } = await cloudState();
    expect(orders.find((o) => o.id === a)!.status).toBe('open');
    expect(orders.find((o) => o.id === b)!.status).toBe('paid');
    let books = await journal();
    expect(books.entries.map((e) => e.sourceId)).toEqual([b]);
    expect((await owners.db.select().from(schema.payments)).map((p) => p.orderId)).toEqual([b]);

    // Replaying before the fix fails again, the same way, and changes nothing.
    const again = await ok<{ replayed: number; stillHeld: number; error: { code: string } }>(
      cloud('POST', `/sync-quarantine/${held.events[1]!.id}/replay`),
    );
    expect(again).toMatchObject({ replayed: 0, stillHeld: 2, error: { code: 'LEDGER_NOT_READY' } });

    // Fixed: the account is back. Replaying (from either event) applies both, in order, dated when they happened.
    await owners.db.insert(schema.accounts).values(tips!);
    const done = await ok(cloud('POST', `/sync-quarantine/${held.events[1]!.id}/replay`));
    expect(done).toEqual({ replayed: 2, stillHeld: 0, error: null });
    books = await journal();
    expect(books.entries.map((e) => [e.sourceType, e.sourceId, e.entryDate])).toEqual([
      ['order', b, '2026-12-19'],
      ['order', a, '2026-12-19'],
      ['refund', expect.any(String), '2026-12-19'],
    ]);
    expect(books.debits).toBe(books.credits);
    expect((await cloudState()).orders.find((o) => o.id === a)!.status).toBe('paid');
    expect(paidB).toBeGreaterThan(0);

    // Kept, never deleted: open is empty, and the history says who replayed them.
    expect((await ok<{ events: unknown[] }>(cloud('GET', '/sync-quarantine'))).events).toEqual([]);
    const history = await ok<{ events: { status: string; resolvedByName: string }[] }>(
      cloud('GET', '/sync-quarantine?status=all'),
    );
    expect(history.events.map((e) => [e.status, e.resolvedByName])).toEqual([
      ['replayed', ORG_A.ownerName],
      ['replayed', ORG_A.ownerName],
    ]);
    // The Relay hears it at its next sync.
    expect((await r.sync.tick()).held).toBe(0);
  });

  it('sets aside a malformed event and keeps going', async () => {
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net);
    const at = new Date().toISOString();
    const ack = await r.sync.upload!({
      events: [
        {
          seq: 1,
          type: 'order.opened',
          aggregateId: 'x',
          occurredAt: at,
          payload: { nonsense: true },
        },
        {
          seq: 2,
          type: 'pin.locked',
          aggregateId: ORG_A.ids.staffMembership,
          occurredAt: at,
          payload: {
            type: 'pin.locked',
            occurredAt: at,
            by: { membershipId: null, name: null, deviceId: ORG_A.ids.device },
            membershipId: ORG_A.ids.staffMembership,
            lockedUntil: new Date(Date.now() + 15 * 60_000).toISOString(),
          },
        },
      ],
      sentAt: at,
      queue: { pending: 0, oldestAt: null },
    });
    expect(ack).toMatchObject({ lastSeq: 2, applied: 1, quarantined: 1, held: 1 });
    const held = await ok<{ events: { reasonCode: string; seq: number }[] }>(
      cloud('GET', '/sync-quarantine'),
    );
    expect(held.events).toMatchObject([{ seq: 1, reasonCode: 'INVALID_EVENT' }]);
    const [staff] = await owners.db
      .select()
      .from(schema.memberships)
      .where(eq(schema.memberships.id, ORG_A.ids.staffMembership));
    expect(staff!.pinLockedUntil).not.toBeNull();
  });

  it('refuses live-data changes sent straight to the cloud while the location has a Relay', async () => {
    // Before the Relay: a terminal on the cloud opens an order and the drawer.
    const pin = await ok<{ accessToken: string }>(
      ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/pin-login',
        headers: { 'x-device-token': ORG_A.deviceToken },
        payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
      }),
    );
    const terminal = (method: 'GET' | 'POST', url: string, payload?: unknown) =>
      ctx.app.inject({
        method,
        url: `/api/v1${url}`,
        headers: bearer(pin.accessToken),
        payload: payload as never,
      });
    const order = await ok<{ id: string; version: number }>(
      terminal('POST', '/orders', { locationId: loc, type: 'takeaway', covers: 1 }),
      201,
    );
    const shift = await ok<{ id: string }>(
      cloud('POST', `/locations/${loc}/shifts`, { openingFloatMinor: 10_000 }),
      201,
    );

    // The cloud's drawer stays open: the Relay takes it over (see the takeover test).
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const waiting = await unpairedRelay(net);
    await ok(
      cloud('POST', `/locations/${loc}/relays`, { code: waiting.code, name: 'Back office PC' }),
      201,
    );
    const refused = async (res: ReturnType<typeof terminal>) => {
      const r = await res;
      expect(r.statusCode, r.body).toBe(409);
      expect(r.json().error).toMatchObject({
        code: 'RELAY_OWNED',
        message: expect.stringContaining('Back office PC'),
      });
    };
    await refused(terminal('POST', '/orders', { locationId: loc, type: 'takeaway', covers: 1 }));
    await refused(terminal('POST', `/orders/${order.id}/lines`, { menuItemId: burger, course: 1 }));
    await refused(terminal('POST', `/orders/${order.id}/cancel`, { version: order.version }));
    await refused(
      terminal('POST', `/orders/${order.id}/payments`, {
        version: order.version,
        method: 'card',
        amountMinor: 100,
        tipMinor: 0,
      }),
    );
    await refused(cloud('POST', `/locations/${loc}/shifts`, { openingFloatMinor: 5_000 }));
    await refused(
      cloud('POST', `/shifts/${shift.id}/cash`, { kind: 'in', amountMinor: 500, reason: 'Change' }),
    );

    // Reads keep working, and HQ data (tables, menu) is still edited in the cloud.
    await ok(terminal('GET', `/orders/${order.id}`));
    await ok(cloud('GET', `/locations/${loc}/shift`));
    await ok(cloud('POST', `/locations/${loc}/tables`, { name: 'Patio 1', seats: 2 }), 201);

    // Revoked in HQ: the location is the cloud's again.
    const relays = await ok<{ devices: { id: string; kind: string; revokedAt: string | null }[] }>(
      cloud('GET', '/devices'),
    );
    const relay = relays.devices.find((d) => d.kind === 'relay' && !d.revokedAt)!;
    const revoke = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/devices/${relay.id}`,
      headers: bearer(owner),
    });
    expect(revoke.statusCode, revoke.body).toBe(204);
    await ok(terminal('POST', '/orders', { locationId: loc, type: 'takeaway', covers: 1 }), 201);
  });

  it("takes a replaced Relay's queued events up to the replacement, and says what it left behind", async () => {
    const netA: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    // One batch of two events per sync, so the cloud hears that more are queued.
    const a = await pairedRelay(netA, 2, 1);
    const pos = await staffOn(a);
    const shift = await ok<{ id: string }>(
      pos('POST', `/locations/${loc}/shifts`, { openingFloatMinor: 15_000 }),
      201,
    );
    const first = await ok<{ id: string; version: number }>(
      pos('POST', '/orders', { locationId: loc, type: 'takeaway', covers: 1 }),
      201,
    );
    await ok(
      pos('POST', `/orders/${first.id}/lines`, { version: 1, menuItemId: burger, quantity: 1 }),
      201,
    );
    await a.sync.tick(); // seqs 1-2 (shift.opened, order.opened) arrive; 1 queued
    const second = await ok<{ id: string; version: number }>(
      pos('POST', '/orders', { locationId: loc, type: 'takeaway', covers: 1 }),
      201,
    );

    // HQ sees what replacing it would leave behind, as of its last sync.
    const before = await ok<{ relay: RelayLeftBehind }>(cloud('GET', `/locations/${loc}/relay`));
    expect(before.relay).toMatchObject({
      name: 'Back office PC',
      queuedEvents: 1,
      openShift: { id: shift.id, openingFloatMinor: 15_000 },
    });

    // The old box goes offline and a new Relay is paired in its place.
    netA.down = true;
    const netB: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const b = await unpairedRelay(netB);
    const claimed = await ok<{ replaced: RelayLeftBehind }>(
      cloud('POST', `/locations/${loc}/relays`, { code: b.code, name: 'New PC', replace: true }),
      201,
    );
    expect(claimed.replaced).toEqual(before.relay);

    // Still offline, the old box takes one more change, after it was replaced.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await ok(
      pos('POST', `/orders/${second.id}/lines`, { version: 1, menuItemId: burger, quantity: 2 }),
      201,
    );
    expect(await pendingSeqs(a)).toEqual([3, 4, 5]);

    // Back online it learns it was replaced: it sends its queue first, then shows a new code.
    netA.down = false;
    const status = await a.sync.tick();
    expect(status.lastError).toBe('This Relay was revoked in HQ: pair it again');
    expect(a.pairing.state.status).toBe('waiting');
    expect(await a.db.select().from(sqlite.outbox)).toEqual([]);

    // Everything from before the replacement counts; the change after it is held for HQ to check.
    const cloudFirst = await ok<{ lines: { quantity: number }[] }>(
      cloud('GET', `/orders/${first.id}`),
    );
    expect(cloudFirst.lines).toHaveLength(1);
    const cloudSecond = await ok<{ lines: unknown[] }>(cloud('GET', `/orders/${second.id}`));
    expect(cloudSecond.lines).toEqual([]);
    const held = await ok<{ events: { seq: number; type: string; reasonCode: string }[] }>(
      cloud('GET', '/sync-quarantine'),
    );
    expect(held.events.map((e) => [e.seq, e.type, e.reasonCode])).toEqual([
      [5, 'order.items_added', 'AFTER_REVOCATION'],
    ]);
    // The drawer is still open as far as the cloud knows: the new Relay takes it over as of the old one's
    // last sync, and closes it.
    expect(
      (await ok<{ relay: RelayLeftBehind | null }>(cloud('GET', `/locations/${loc}/relay`))).relay,
    ).toMatchObject({ name: 'New PC', queuedEvents: 0, openShift: { id: shift.id } });
    expect((await b.r.pairing.tick()).status).toBe('paired');
    await vi.waitFor(() => expect(b.r.sync.upload).not.toBeNull());
    expect(await b.r.sync.tick()).toMatchObject({ cloud: 'ok' });
    const posB = await staffOn(b.r);
    expect(
      (await ok<{ shift: { id: string } | null }>(posB('GET', `/locations/${loc}/shift`))).shift,
    ).toMatchObject({ id: shift.id });
    // The open orders come too, as the cloud had them (without the change held for HQ).
    expect(
      await ok<{ status: string; lines: unknown[] }>(posB('GET', `/orders/${second.id}`)),
    ).toMatchObject({ status: 'open', lines: [] });
    await ok(posB('POST', `/shifts/${shift.id}/count`, { count: { '1': 15_000 } }));
    await ok(posB('POST', `/shifts/${shift.id}/close`, {}));
    expect(await b.r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });
    expect(await ok(cloud('GET', `/shifts/${shift.id}`))).toMatchObject({ status: 'closed' });
  });

  it('runs the cash drawer on the Relay, and the cloud posts its cash and the short', async () => {
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net);
    const pos = await staffOn(r);
    const mia = ORG_A.manager!;
    const manager = { membershipId: mia.membershipId, pin: MANAGER_PIN };

    const shift = await ok<{ id: string; expectedMinor: number | null }>(
      pos('POST', `/locations/${loc}/shifts`, { openingFloatMinor: 20_000 }),
      201,
    );
    expect(shift.expectedMinor).toBeNull(); // blind
    const again = await pos('POST', `/locations/${loc}/shifts`, { openingFloatMinor: 1 });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe('SHIFT_OPEN');

    await ok(
      pos('POST', `/shifts/${shift.id}/cash`, { kind: 'in', amountMinor: 1_000, reason: 'Change' }),
    );
    const unapproved = await pos('POST', `/shifts/${shift.id}/cash`, {
      kind: 'out',
      amountMinor: 500,
      reason: 'Milk',
    });
    expect(unapproved.statusCode).toBe(403);
    expect(unapproved.json().error.code).toBe('APPROVAL_REQUIRED');
    const paidOut = await ok<{ movements: { approvedByName: string | null }[] }>(
      pos('POST', `/shifts/${shift.id}/cash`, {
        kind: 'out',
        amountMinor: 500,
        reason: 'Milk',
        approval: manager,
      }),
    );
    expect(paidOut.movements.at(-1)!.approvedByName).toBe(mia.name);
    const early = await pos('GET', `/shifts/${shift.id}/report`);
    expect(early.statusCode).toBe(403);

    // Expected 200 + 10 - 5 = $205.00; $203.00 counted: $2.00 short, inside the tolerance.
    const count = await ok<{
      expectedMinor: number;
      differenceMinor: number;
      needsApproval: boolean;
    }>(pos('POST', `/shifts/${shift.id}/count`, { count: { '10000': 2, '100': 3 } }));
    expect(count).toMatchObject({
      expectedMinor: 20_500,
      differenceMinor: -200,
      needsApproval: false,
    });
    const late = await pos('POST', `/shifts/${shift.id}/cash`, {
      kind: 'in',
      amountMinor: 1,
      reason: 'x',
    });
    expect(late.json().error.code).toBe('DRAWER_COUNTED');
    const closed = await ok<{ shift: { status: string }; report: { kind: string } }>(
      pos('POST', `/shifts/${shift.id}/close`, {}),
    );
    expect(closed).toMatchObject({ shift: { status: 'closed' }, report: { kind: 'Z' } });

    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });
    const [cloudShift] = await owners.db.select().from(schema.shifts);
    expect(cloudShift).toMatchObject({
      id: shift.id,
      status: 'closed',
      expectedMinor: 20_500,
      countedMinor: 20_300,
      differenceMinor: -200,
    });
    expect(await owners.db.select().from(schema.cashMovements)).toHaveLength(2);
    const { entries, debits, credits, debitOf } = await journal();
    expect(entries.map((e) => [e.sourceType, debitOf(e.id)])).toEqual([
      ['cash_movement', 1_000],
      ['cash_movement', 500],
      ['shift_close', 200],
      // $3.00 above the float, but $10.00 of change came in while nothing waited for the bank: 1020 is back at nothing.
      ['shift_takings', 1_000],
    ]);
    expect(debits).toBe(credits);
  });

  it('takes split payments with tips on the Relay, and the cloud posts the sale once', async () => {
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net);
    const pos = await staffOn(r);
    const orderId = await trade(pos);
    let order = await ok<{ version: number; totalMinor: number; status: string }>(
      pos('GET', `/orders/${orderId}`),
    );
    const total = order.totalMinor;
    const half = Math.floor(total / 2);

    // Cash needs an open drawer.
    const noDrawer = await pos('POST', `/orders/${orderId}/payments`, {
      method: 'cash',
      amountMinor: half,
      tenderedMinor: half,
    });
    expect(noDrawer.json().error.code).toBe('NO_OPEN_SHIFT');
    const shift = await ok<{ id: string }>(
      pos('POST', `/locations/${loc}/shifts`, { openingFloatMinor: 10_000 }),
      201,
    );

    // Guest 1 pays half by card with a $2 tip; that part cannot be paid twice, nor more than is due.
    const card = await ok<{
      order: typeof order & { balanceMinor: number };
      payment: { id: string };
    }>(
      pos('POST', `/orders/${orderId}/payments`, {
        method: 'card',
        version: order.version,
        amountMinor: half,
        tipMinor: 200,
        reference: 'A1B2C3',
        label: 'Guest 1',
      }),
      201,
    );
    expect(card.order).toMatchObject({ status: 'open', balanceMinor: total - half });
    order = card.order;
    const twice = await pos('POST', `/orders/${orderId}/payments`, {
      method: 'card',
      amountMinor: 1,
      label: 'Guest 1',
    });
    expect(twice.json().error.code).toBe('PART_PAID');
    const tooMuch = await pos('POST', `/orders/${orderId}/payments`, {
      method: 'card',
      amountMinor: total,
    });
    expect(tooMuch.json().error.code).toBe('MORE_THAN_DUE');
    // A part-paid bill cannot be cancelled.
    const cancel = await pos('POST', `/orders/${orderId}/cancel`, { version: order.version });
    expect(cancel.json().error.code).toBe('HAS_PAYMENTS');

    // Guest 2 pays the rest in cash with a $1 tip: $50 handed over. The bill closes.
    const rest = total - half;
    const cash = await ok<{
      order: { status: string; balanceMinor: number; tipsMinor: number };
      payment: { changeMinor: number };
    }>(
      pos('POST', `/orders/${orderId}/payments`, {
        method: 'cash',
        amountMinor: rest,
        tipMinor: 100,
        tenderedMinor: 5_000,
        label: 'Guest 2',
      }),
      201,
    );
    expect(cash.order).toMatchObject({ status: 'paid', balanceMinor: 0, tipsMinor: 300 });
    expect(cash.payment.changeMinor).toBe(5_000 - rest - 100);
    const receipt = await ok<{ payments: unknown[]; paidMinor: number; tipsMinor: number }>(
      pos('GET', `/orders/${orderId}/receipt`),
    );
    expect(receipt).toMatchObject({ paidMinor: total, tipsMinor: 300 });
    expect(receipt.payments).toHaveLength(2);
    const closed = await ok<{ orders: { id: string }[] }>(pos('GET', `/locations/${loc}/orders`));
    expect(closed.orders.map((o) => o.id)).toEqual([orderId]);

    // The drawer expects the float plus the cash amount and its tip: counted exactly, it balances.
    const count = await ok<{ expectedMinor: number; differenceMinor: number }>(
      pos('POST', `/shifts/${shift.id}/count`, { count: { '1': 10_000 + rest + 100 } }),
    );
    expect(count).toMatchObject({ expectedMinor: 10_000 + rest + 100, differenceMinor: 0 });
    await ok(pos('POST', `/shifts/${shift.id}/close`, {}));

    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });
    const there = await ok<{ status: string; paidMinor: number; tipsMinor: number }>(
      cloud('GET', `/orders/${orderId}`),
    );
    expect(there).toMatchObject({ status: 'paid', paidMinor: total, tipsMinor: 300 });
    const payments = await owners.db.select().from(schema.payments);
    expect(payments.map((p) => [p.method, p.shiftId])).toEqual(
      expect.arrayContaining([
        ['card', shift.id],
        ['cash', shift.id],
      ]),
    );
    // One sale entry: the tenders with their tips, against sales, tax and tips payable. The drawer
    // balances, so only its takings (the cash and its tip) move to cash in transit.
    const { entries, debits, credits, debitOf } = await journal();
    expect(entries.map((e) => [e.sourceType, e.sourceId, debitOf(e.id)])).toEqual([
      ['order', orderId, total + 300],
      ['shift_takings', shift.id, rest + 100],
    ]);
    expect(debits).toBe(credits);
  });

  it('refunds on the Relay with a manager, and the cloud posts a reversing entry for each', async () => {
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net);
    const pos = await staffOn(r);
    const mia = ORG_A.manager!;
    const approval = { membershipId: mia.membershipId, pin: MANAGER_PIN };
    const shift = await ok<{ id: string }>(
      pos('POST', `/locations/${loc}/shifts`, { openingFloatMinor: 10_000 }),
      201,
    );
    const orderId = await trade(pos);
    const order = await ok<{ totalMinor: number; lines: { id: string; status: string }[] }>(
      pos('GET', `/orders/${orderId}`),
    );
    const total = order.totalMinor;
    await ok(
      pos('POST', `/orders/${orderId}/payments`, {
        method: 'cash',
        amountMinor: total,
        tipMinor: 200,
        tenderedMinor: total + 200,
      }),
      201,
    );
    const [first] = order.lines;

    // One burger back in cash: staff need a manager; tips only go back with a full refund.
    const one = { method: 'cash', reason: 'Cold', lines: [{ lineId: first!.id, quantity: 1 }] };
    const asked = await pos('POST', `/orders/${orderId}/refunds`, one);
    expect(asked.json().error.code).toBe('APPROVAL_REQUIRED');
    const tips = await pos('POST', `/orders/${orderId}/refunds`, {
      ...one,
      includeTips: true,
      approval,
    });
    expect(tips.json().error.code).toBe('TIPS_FULL_REFUND_ONLY');
    const part = await ok<{
      order: { refundedMinor: number; lines: { id: string; refundedQuantity: number }[] };
      refund: { amountMinor: number; approvedByName: string };
    }>(pos('POST', `/orders/${orderId}/refunds`, { ...one, approval }), 201);
    const burger = 1200 + computeTax(1200, 88_750).taxMinor;
    expect(part.refund).toMatchObject({ amountMinor: burger, approvedByName: mia.name });
    expect(part.order.lines.find((l) => l.id === first!.id)!.refundedQuantity).toBe(1);

    // The rest, with the tip, to card: then nothing is left.
    const rest = await ok<{
      order: { refundedMinor: number; refundedTipsMinor: number };
      refund: { amountMinor: number; tipMinor: number; label: string };
    }>(
      pos('POST', `/orders/${orderId}/refunds`, {
        method: 'card',
        reference: 'R9',
        reason: 'Complaint',
        includeTips: true,
        approval,
      }),
      201,
    );
    expect(rest.refund).toMatchObject({ amountMinor: total - burger, tipMinor: 200 });
    expect(rest.order).toMatchObject({ refundedMinor: total, refundedTipsMinor: 200 });
    const more = await pos('POST', `/orders/${orderId}/refunds`, {
      method: 'card',
      reason: 'Again',
      approval,
    });
    expect(more.json().error.code).toBe('NOTHING_TO_REFUND');

    // The drawer: float + the cash sale and its tip - the cash refund. Counted exactly, it balances.
    const expected = 10_000 + total + 200 - burger;
    const count = await ok<{ expectedMinor: number }>(
      pos('POST', `/shifts/${shift.id}/count`, { count: { '1': expected } }),
    );
    expect(count.expectedMinor).toBe(expected);
    await ok(pos('POST', `/shifts/${shift.id}/close`, {}));

    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });
    const there = await ok<{ refundedMinor: number; refundedTipsMinor: number }>(
      cloud('GET', `/orders/${orderId}`),
    );
    expect(there).toMatchObject({ refundedMinor: total, refundedTipsMinor: 200 });
    // Burger one by the first refund, burger two by the second.
    expect(await owners.db.select().from(schema.refundLines)).toHaveLength(2);
    const { entries, debits, credits, debitOf } = await journal();
    expect(entries.map((e) => [e.sourceType, debitOf(e.id)])).toEqual([
      ['order', total + 200],
      ['refund', burger],
      ['refund', total - burger + 200],
      ['shift_takings', expected - 10_000],
    ]);
    expect(debits).toBe(credits);
  });

  it('trades a whole day offline, and after the outage the cloud has the same day', async () => {
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net, 4);
    const pos = await staffOn(r);
    const approval = { membershipId: ORG_A.manager!.membershipId, pin: MANAGER_PIN };
    net.down = true;

    const shift = await ok<{ id: string }>(
      pos('POST', `/locations/${loc}/shifts`, { openingFloatMinor: 15_000 }),
      201,
    );
    // Bill A: split between a card (with a tip) and cash.
    const a = await trade(pos);
    const billA = await ok<{ totalMinor: number; lines: { id: string }[] }>(
      pos('GET', `/orders/${a}`),
    );
    const half = Math.floor(billA.totalMinor / 2);
    await ok(
      pos('POST', `/orders/${a}/payments`, {
        method: 'card',
        amountMinor: half,
        tipMinor: 100,
        reference: 'OFF1',
        label: 'Guest 1',
      }),
      201,
    );
    await ok(
      pos('POST', `/orders/${a}/payments`, {
        method: 'cash',
        amountMinor: billA.totalMinor - half,
        tenderedMinor: 5_000,
        label: 'Guest 2',
      }),
      201,
    );
    // Bill B: one burger voided by a manager, then paid by card.
    const b = await trade(pos);
    const billB = await ok<{ version: number; lines: { id: string }[] }>(
      pos('GET', `/orders/${b}`),
    );
    await ok(
      pos('POST', `/orders/${b}/lines/${billB.lines[0]!.id}/void`, {
        version: billB.version,
        reason: 'Sent by mistake',
        approval,
      }),
    );
    const dueB = (await ok<{ balanceMinor: number }>(pos('GET', `/orders/${b}`))).balanceMinor;
    await ok(pos('POST', `/orders/${b}/payments`, { method: 'card', amountMinor: dueB }), 201);
    // A burger of bill A back in cash, $10 paid out for milk, and the drawer comes up $3 short.
    await ok(
      pos('POST', `/orders/${a}/refunds`, {
        method: 'cash',
        reason: 'Cold',
        lines: [{ lineId: billA.lines[0]!.id, quantity: 1 }],
        approval,
      }),
      201,
    );
    await ok(
      pos('POST', `/shifts/${shift.id}/cash`, {
        kind: 'out',
        amountMinor: 1_000,
        reason: 'Milk',
        approval,
      }),
    );
    const x = await ok<{ shift: { expectedMinor: number } }>(
      r.app.inject({
        method: 'GET',
        url: `/api/v1/shifts/${shift.id}/report`,
        headers: { ...bearer(await managerToken(r)), 'x-device-token': ORG_A.deviceToken },
      }),
    );
    const counted = x.shift.expectedMinor - 300;
    await ok(pos('POST', `/shifts/${shift.id}/count`, { count: { '1': counted } }));
    const { report: relayZ } = await ok<{ report: Record<string, unknown> }>(
      pos('POST', `/shifts/${shift.id}/close`, {}),
    );

    // Offline all along: everything waits on the Relay.
    const waiting = await r.sync.tick();
    expect(waiting.cloud).toBe('down');
    expect(waiting.pending).toBeGreaterThan(10);

    net.down = false;
    for (let i = 0; i < 10 && (await r.sync.tick()).pending > 0; i++);
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });

    // The same bills, to the field, and the same Z report.
    for (const id of [a, b])
      expect(await ok(cloud('GET', `/orders/${id}`))).toEqual(
        await ok(pos('GET', `/orders/${id}`)),
      );
    expect(await ok(cloud('GET', `/shifts/${shift.id}/report`))).toEqual(relayZ);
    expect(relayZ).toMatchObject({ kind: 'Z', orders: 2, shift: { differenceMinor: -300 } });

    // Books: the two sales, the refund, the paid out, the short (it ends below its float: no takings), balanced.
    const { entries, debits, credits } = await journal();
    expect(entries.map((e) => e.sourceType).sort()).toEqual([
      'cash_movement',
      'order',
      'order',
      'refund',
      'shift_close',
    ]);
    expect(debits).toBe(credits);
  });

  it('numbers on from the orders the cloud took before the Relay was paired', async () => {
    const pin = await ok<{ accessToken: string }>(
      ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/pin-login',
        headers: { 'x-device-token': ORG_A.deviceToken },
        payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
      }),
    );
    for (let i = 0; i < 2; i++)
      await ok(
        ctx.app.inject({
          method: 'POST',
          url: '/api/v1/orders',
          headers: bearer(pin.accessToken),
          payload: { locationId: loc, type: 'takeaway', covers: 1 },
        }),
        201,
      );

    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net);
    const pos = await staffOn(r);
    const order = await ok<{ id: string; orderNumber: number }>(
      pos('POST', '/orders', { locationId: loc, type: 'takeaway', covers: 1 }),
      201,
    );
    expect(order.orderNumber).toBe(3);

    const status = await r.sync.tick();
    expect(status).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });
    const { orders } = await cloudState();
    expect(orders.map((o) => o.orderNumber).sort()).toEqual([1, 2, 3]);
  });

  it("tells HQ how each location's Relay is doing", async () => {
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    await pairedRelay(net);
    const status = async () =>
      (await ok<{ relays: Record<string, unknown>[] }>(cloud('GET', '/relays/status'))).relays;
    expect(await status()).toEqual([
      expect.objectContaining({
        relayName: 'Back office PC',
        locationId: loc,
        locationName: ORG_A.locationName,
        state: 'synced',
        queuePending: 0,
        held: 0,
        tablets: 1,
        kitchenScreens: 0,
        lastSyncAt: expect.any(String),
        lastSeenAt: expect.any(String),
      }),
    ]);
    // The Relay reported changes still queued: uploading.
    await owners.db.update(schema.relayStreams).set({ queuePending: 38 });
    expect((await status())[0]).toMatchObject({ state: 'pending', queuePending: 38 });
    // No call for ten minutes: offline (trading locally).
    await owners.db
      .update(schema.devices)
      .set({ lastSeenAt: new Date(Date.now() - 10 * 60_000) })
      .where(eq(schema.devices.kind, 'relay'));
    expect((await status())[0]).toMatchObject({ state: 'offline' });
    // Another organisation sees none of it.
    const other = await loginAs(ctx.app, ORG_B.ownerEmail);
    const theirs = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/relays/status',
      headers: bearer(other),
    });
    expect(theirs.json()).toEqual({ relays: [] });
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

describe('failure drills (slice 7)', () => {
  it('survives a Relay restart mid-batch: nothing lost, nothing applied twice', async () => {
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net, 3);
    const pos = await staffOn(r);
    net.down = true;
    const shift = await ok<{ id: string }>(
      pos('POST', `/locations/${loc}/shifts`, { openingFloatMinor: 10_000 }),
      201,
    );
    const ids = [await trade(pos), await trade(pos)];
    for (const id of ids) {
      const due = (await ok<{ balanceMinor: number }>(pos('GET', `/orders/${id}`))).balanceMinor;
      await ok(
        pos('POST', `/orders/${id}/payments`, {
          method: 'cash',
          amountMinor: due,
          tenderedMinor: due,
        }),
        201,
      );
    }
    const before = await Promise.all(ids.map((id) => ok(pos('GET', `/orders/${id}`))));
    const queued = await pendingSeqs(r);
    expect(queued.length).toBeGreaterThan(9);

    // Back online: batch 1 is confirmed; batch 2 is applied in the cloud, but the box loses power before the
    // answer comes back.
    net.down = false;
    net.loseAnswerOf = net.batches + 2;
    expect((await r.sync.tick()).cloud).toBe('down');
    expect(await pendingSeqs(r)).toEqual(queued.slice(3));
    const { stream: applied } = await cloudState();
    expect(applied!.lastSeq).toBe(queued[5]);
    relays.splice(relays.indexOf(r), 1);
    await r.app.close();

    // The same box starts again from its SQLite file: still paired, its queue intact.
    const again = await startRelay(relayDirs.get(r)!, net, 3);
    expect(again.pairing.state.status).toBe('paired');
    expect(await pendingSeqs(again)).toEqual(queued.slice(3));
    await vi.waitFor(() => expect(again.sync.upload).not.toBeNull());
    for (let i = 0; i < 10 && (await again.sync.tick()).pending > 0; i++);
    expect(await again.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });
    expect((await cloudState()).stream!.lastSeq).toBe(queued.at(-1));

    // The cloud has the same bills; each sale is posted once.
    const posAgain = await staffOn(again);
    for (const [i, id] of ids.entries()) {
      expect(await ok(posAgain('GET', `/orders/${id}`))).toEqual(before[i]);
      expect(await ok(cloud('GET', `/orders/${id}`))).toEqual(before[i]);
    }
    const { entries, debits, credits } = await journal();
    expect(entries.map((e) => e.sourceId).sort()).toEqual([...ids].sort());
    expect(debits).toBe(credits);
    expect(await ok(cloud('GET', '/sync-quarantine'))).toEqual({ events: [] });
    expect(await ok(cloud('GET', `/shifts/${shift.id}`))).toMatchObject({ status: 'open' });
  });

  it('measures a wrong Relay clock, warns past 2 minutes, and keeps the events past 5', async () => {
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net);
    const pos = await staffOn(r);
    const status = async () =>
      (await ok<RelayStatus>(r.app.inject({ method: 'GET', url: '/relay/status' }))).sync;
    globalThis.Date = RelayDate as DateConstructor;
    try {
      // The venue PC runs 3 minutes fast: still syncs, and both sides see how far off it is.
      relayClock.offsetMs = 3 * 60_000;
      const order = await ok<{ id: string; openedAt: string }>(
        pos('POST', '/orders', { locationId: loc, type: 'takeaway', covers: 1 }),
        201,
      );
      expect((await r.sync.tick()).cloud).toBe('ok');
      const fast = await status();
      expect(fast.clockOffsetMs).toBeLessThan(-RELAY_CLOCK_WARN_MS);
      expect(Math.abs(fast.clockOffsetMs! + 180_000)).toBeLessThan(2_000);
      const { stream } = await cloudState();
      expect(Math.abs(stream!.clockOffsetMs! + 180_000)).toBeLessThan(2_000);
      // The cloud keeps the Relay's time for what happened on the floor.
      const inCloud = await ok<{ openedAt: string }>(cloud('GET', `/orders/${order.id}`));
      expect(inCloud.openedAt).toBe(order.openedAt);
      expect(Date.parse(inCloud.openedAt) - RealDate.now()).toBeGreaterThan(170_000);

      // 6 minutes: signed requests are refused, so it runs offline and says why; nothing is lost or unpaired.
      relayClock.offsetMs = 6 * 60_000;
      await ok(pos('POST', `/orders/${order.id}/lines`, { menuItemId: burger, quantity: 1 }), 201);
      const refused = await r.sync.tick();
      expect(refused).toMatchObject({
        cloud: 'down',
        lastError: 'The Relay clock is too far from the cloud: check its time',
        pending: 1,
      });
      expect(Math.abs(refused.clockOffsetMs! + 360_000)).toBeLessThan(2_000);
      expect(r.pairing.state.status).toBe('paired');

      // Clock fixed: the queue goes up and the warning clears.
      relayClock.offsetMs = 0;
      expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0 });
      expect(Math.abs((await status()).clockOffsetMs!)).toBeLessThan(RELAY_CLOCK_WARN_MS);
      expect(
        (await ok<{ lines: unknown[] }>(cloud('GET', `/orders/${order.id}`))).lines,
      ).toHaveLength(1);
    } finally {
      relayClock.offsetMs = 0;
      globalThis.Date = RealDate;
    }
  });

  it('keeps the price the guest was charged when HQ changes it during an outage', async () => {
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net);
    const pos = await staffOn(r);
    net.down = true;
    const order = await ok<{ id: string }>(
      pos('POST', '/orders', { locationId: loc, type: 'takeaway', covers: 1 }),
      201,
    );
    await ok(pos('POST', `/orders/${order.id}/lines`, { menuItemId: burger, quantity: 1 }), 201);

    // HQ raises the burger to $15.00 while the venue is offline: the Relay still sells at $12.00.
    await ok(cloud('PATCH', `/menu-items/${burger}`, { basePriceMinor: 1500 }));
    await ok(pos('POST', `/orders/${order.id}/lines`, { menuItemId: burger, quantity: 1 }), 201);
    expect(await r.sync.tick()).toMatchObject({ cloud: 'down' });

    // Back online: the new price arrives, and the next burger is $15.00.
    net.down = false;
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0 });
    const third = await ok<{ lines: { unitPriceMinor: number }[] }>(
      pos('POST', `/orders/${order.id}/lines`, { menuItemId: burger, quantity: 1 }),
      201,
    );
    expect(third.lines.map((l) => l.unitPriceMinor)).toEqual([1200, 1200, 1500]);
    const sent = await ok<{ order: { balanceMinor: number } }>(
      pos('POST', `/orders/${order.id}/send`, {}),
    );
    await ok(
      pos('POST', `/orders/${order.id}/payments`, {
        method: 'card',
        amountMinor: sent.order.balanceMinor,
      }),
      201,
    );
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });

    // The cloud never prices again: the bill and the sale say what the guest was charged.
    const bill = await ok<{ subtotalMinor: number; totalMinor: number; lines: unknown[] }>(
      cloud('GET', `/orders/${order.id}`),
    );
    expect(bill).toEqual(await ok(pos('GET', `/orders/${order.id}`)));
    expect(bill.subtotalMinor).toBe(1200 + 1200 + 1500);
    const { entries, debitOf } = await journal();
    expect(entries.map((e) => [e.sourceType, debitOf(e.id)])).toEqual([['order', bill.totalMinor]]);
  });

  it('applies changes by staff removed while the Relay was offline, and flags them in the audit log', async () => {
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net);
    const pos = await staffOn(r);
    net.down = true;
    const first = await ok<{ id: string }>(
      pos('POST', '/orders', { locationId: loc, type: 'takeaway', covers: 1 }),
      201,
    );

    // HQ removes them while the venue is offline: the Relay cannot know, so they keep working.
    await ok(cloud('PATCH', `/staff/${ORG_A.ids.staffMembership}`, { isActive: false }));
    await new Promise((resolve) => setTimeout(resolve, 5));
    await ok(pos('POST', `/orders/${first.id}/lines`, { menuItemId: burger, quantity: 1 }), 201);
    const second = await ok<{ id: string }>(
      pos('POST', '/orders', { locationId: loc, type: 'takeaway', covers: 1 }),
      201,
    );

    net.down = false;
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });

    // The sale happened, so it all counts in the cloud...
    expect(
      (await ok<{ lines: unknown[] }>(cloud('GET', `/orders/${first.id}`))).lines,
    ).toHaveLength(1);
    await ok(cloud('GET', `/orders/${second.id}`));
    // ...and what they did after HQ removed them is in the audit log (not the order they opened before).
    const { entries } = await ok<{ entries: AuditEntry[] }>(
      cloud('GET', `/audit-log?locationId=${loc}`),
    );
    expect(
      entries.map((e) => [e.kind, e.membershipId, e.details.type, e.relayName, e.seq]),
    ).toEqual([
      ['relay.removed_staff', ORG_A.ids.staffMembership, 'order.opened', 'Back office PC', 3],
      ['relay.removed_staff', ORG_A.ids.staffMembership, 'order.items_added', 'Back office PC', 2],
    ]);
    expect(entries[0]!.details.aggregateId).toBe(second.id);

    // Back online, the Relay has the new staff list: they can no longer sign in.
    const signIn = await r.app.inject({
      method: 'POST',
      url: '/api/v1/auth/pin-login',
      headers: { 'x-device-token': ORG_A.deviceToken },
      payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
    });
    expect(signIn.statusCode).toBe(401);
  });

  it('takes over the drawer left open in the cloud, so it is counted and closed on the Relay', async () => {
    // Before the Relay: the cloud's drawer takes a cash sale and $20 in.
    const terminal = await cloudTerminal();
    const shift = await ok<{ id: string }>(
      terminal('POST', `/locations/${loc}/shifts`, { openingFloatMinor: 10_000 }),
      201,
    );
    await ok(
      terminal('POST', `/shifts/${shift.id}/cash`, {
        kind: 'in',
        amountMinor: 2_000,
        reason: 'Change',
      }),
    );
    let early = await ok<{ id: string; version: number }>(
      terminal('POST', '/orders', { locationId: loc, type: 'takeaway', covers: 1 }),
      201,
    );
    early = await ok(
      terminal('POST', `/orders/${early.id}/lines`, { version: early.version, menuItemId: burger }),
      201,
    );
    early = (
      await ok<{ order: typeof early }>(
        terminal('POST', `/orders/${early.id}/send`, { version: early.version }),
      )
    ).order;
    const earlyBill = await ok<{ totalMinor: number }>(terminal('GET', `/orders/${early.id}`));
    await ok(
      terminal('POST', `/orders/${early.id}/payments`, {
        method: 'cash',
        amountMinor: earlyBill.totalMinor,
        tenderedMinor: earlyBill.totalMinor,
      }),
      201,
    );

    // Paired with the drawer still open: the Relay has it at once, cash and all.
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net);
    const pos = await staffOn(r);
    const onRelay = await ok<{ shift: { id: string; openingFloatMinor: number } }>(
      pos('GET', `/locations/${loc}/shift`),
    );
    expect(onRelay.shift).toMatchObject({ id: shift.id, openingFloatMinor: 10_000 });
    expect(await ok(pos('GET', `/orders/${early.id}`))).toEqual(
      await ok(terminal('GET', `/orders/${early.id}`)),
    );
    expect(await outbox(r)).toEqual([]); // taken over, not changed: nothing to send back

    // Trading goes on in the same drawer on the Relay; the count includes the cloud's cash.
    const later = await trade(pos);
    const due = (await ok<{ balanceMinor: number }>(pos('GET', `/orders/${later}`))).balanceMinor;
    await ok(
      pos('POST', `/orders/${later}/payments`, {
        method: 'cash',
        amountMinor: due,
        tenderedMinor: due,
      }),
      201,
    );
    const expected = 10_000 + 2_000 + earlyBill.totalMinor + due;
    const counted = await ok<{ expectedMinor: number; differenceMinor: number }>(
      pos('POST', `/shifts/${shift.id}/count`, { count: { '1': expected } }),
    );
    expect(counted).toMatchObject({ expectedMinor: expected, differenceMinor: 0 });
    const { report: relayZ } = await ok<{ report: Record<string, unknown> }>(
      pos('POST', `/shifts/${shift.id}/close`, {}),
    );
    expect(relayZ).toMatchObject({ kind: 'Z', orders: 2 });

    // The cloud closes the same drawer with the same Z report, and both sales are in the books once.
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });
    expect(await ok(cloud('GET', `/shifts/${shift.id}/report`))).toEqual(relayZ);
    const { entries, debits, credits } = await journal();
    expect(entries.map((e) => e.sourceType).sort()).toEqual([
      'cash_movement',
      'order',
      'order',
      'shift_takings',
    ]);
    expect(debits).toBe(credits);
  });

  it('takes over the orders left open in the cloud, so they are finished and paid on the Relay', async () => {
    // Before the Relay: a table's order in the cloud, sent to the kitchen and half paid by card.
    const terminal = await cloudTerminal();
    const table = await ok<{ id: string }>(
      cloud('POST', `/locations/${loc}/tables`, { name: 'T9', seats: 4 }),
      201,
    );
    let open = await ok<{ id: string; version: number }>(
      terminal('POST', '/orders', {
        locationId: loc,
        type: 'dine_in',
        tableId: table.id,
        covers: 2,
      }),
      201,
    );
    open = await ok(
      terminal('POST', `/orders/${open.id}/lines`, {
        version: open.version,
        menuItemId: burger,
        quantity: 2,
      }),
      201,
    );
    open = (
      await ok<{ order: typeof open }>(
        terminal('POST', `/orders/${open.id}/send`, { version: open.version }),
      )
    ).order;
    const half = Math.floor(
      (await ok<{ totalMinor: number }>(terminal('GET', `/orders/${open.id}`))).totalMinor / 2,
    );
    await ok(
      terminal('POST', `/orders/${open.id}/payments`, {
        method: 'card',
        amountMinor: half,
        label: 'Guest 1',
      }),
      201,
    );

    // Paired: the Relay has the order as the cloud had it, its table taken and its ticket on the kitchen screen.
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net);
    const pos = await staffOn(r);
    expect(await ok(pos('GET', `/orders/${open.id}`))).toEqual(
      await ok(terminal('GET', `/orders/${open.id}`)),
    );
    const taken = await pos('POST', '/orders', {
      locationId: loc,
      type: 'dine_in',
      tableId: table.id,
      covers: 1,
    });
    expect(taken.json().error).toMatchObject({
      code: 'TABLE_OCCUPIED',
      details: { orderId: open.id },
    });
    const tickets = await r.store.read((db) =>
      db.select().from(sqlite.liveTickets).where(eq(sqlite.liveTickets.orderId, open.id)),
    );
    expect(tickets.map((t) => t.status)).toEqual(['new']);

    // Finished on the Relay: one more burger, then the rest paid.
    let bill = await ok<{ version: number; balanceMinor: number }>(
      pos('POST', `/orders/${open.id}/lines`, { menuItemId: burger, quantity: 1 }),
      201,
    );
    bill = (
      await ok<{ order: typeof bill }>(
        pos('POST', `/orders/${open.id}/send`, { version: bill.version }),
      )
    ).order;
    await ok(
      pos('POST', `/orders/${open.id}/payments`, {
        method: 'card',
        amountMinor: bill.balanceMinor,
        label: 'Guest 2',
      }),
      201,
    );

    // The cloud ends up with the same paid bill, both payments, and the sale posted once.
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });
    const done = await ok<{ status: string; payments: unknown[] }>(
      cloud('GET', `/orders/${open.id}`),
    );
    expect(done).toEqual(await ok(pos('GET', `/orders/${open.id}`)));
    expect(done).toMatchObject({ status: 'paid' });
    expect(done.payments).toHaveLength(2);
    const { entries, debits, credits } = await journal();
    expect(entries.map((e) => [e.sourceType, e.sourceId])).toEqual([['order', open.id]]);
    expect(debits).toBe(credits);
  });

  it("flags a PIN HQ replaced while offline, and a removed manager's approval", async () => {
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net);
    const mia = ORG_A.manager!;
    net.down = true;

    // While the venue is offline HQ gives the server a new PIN and removes the manager.
    await ok(cloud('POST', `/staff/${ORG_A.ids.staffMembership}/reset-pin`, { pin: '8642' }));
    await ok(cloud('PATCH', `/staff/${mia.membershipId}`, { isActive: false }));
    await new Promise((resolve) => setTimeout(resolve, 5));

    // The Relay still has the old copy: the old PIN works, and the manager approves a void.
    const pos = await staffOn(r);
    let order = await ok<{ id: string; version: number; lines: { id: string }[] }>(
      pos('POST', '/orders', { locationId: loc, type: 'takeaway', covers: 1 }),
      201,
    );
    order = await ok(pos('POST', `/orders/${order.id}/lines`, { menuItemId: burger }), 201);
    order = (
      await ok<{ order: typeof order }>(
        pos('POST', `/orders/${order.id}/send`, { version: order.version }),
      )
    ).order;
    await ok(
      pos('POST', `/orders/${order.id}/lines/${order.lines[0]!.id}/void`, {
        version: order.version,
        reason: 'Wrong table',
        approval: { membershipId: mia.membershipId, pin: MANAGER_PIN },
      }),
    );
    const [voided] = (await outbox(r)).filter((e) => e.kind === 'order.line_voided');
    expect((voided!.payload as { approvedBy: unknown }).approvedBy).toMatchObject({
      membershipId: mia.membershipId,
      name: 'Mia Manager',
    });

    net.down = false;
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });
    const { entries } = await ok<{ entries: AuditEntry[] }>(
      cloud('GET', `/audit-log?locationId=${loc}`),
    );
    expect(
      entries
        .map((e) => [e.kind, e.membershipId, e.details.role, e.details.type])
        .sort((a, b) => String(a).localeCompare(String(b))),
    ).toEqual([
      ['relay.old_pin', ORG_A.ids.staffMembership, 'made', 'order.items_added'],
      ['relay.old_pin', ORG_A.ids.staffMembership, 'made', 'order.line_voided'],
      ['relay.old_pin', ORG_A.ids.staffMembership, 'made', 'order.opened'],
      ['relay.old_pin', ORG_A.ids.staffMembership, 'made', 'order.sent'],
      ['relay.removed_staff', mia.membershipId, 'approved', 'order.line_voided'],
    ]);

    // Back online with the new copy: the old PIN no longer works, the new one does.
    const signIn = (pin: string) =>
      r.app.inject({
        method: 'POST',
        url: '/api/v1/auth/pin-login',
        headers: { 'x-device-token': ORG_A.deviceToken },
        payload: { membershipId: ORG_A.ids.staffMembership, pin },
      });
    expect((await signIn(STAFF_PIN)).statusCode).toBe(401);
    expect((await signIn('8642')).statusCode).toBe(200);
  });
});

describe('expenses and free items on the Relay, taken offline', () => {
  const mia = ORG_A.manager!;
  const accountOf = async (code: string) =>
    (
      await owners.db
        .select()
        .from(schema.accounts)
        .where(and(eq(schema.accounts.businessId, biz), eq(schema.accounts.code, code)))
    )[0]!;
  const posted = async (sourceType: string) =>
    (
      await owners.db
        .select({
          code: schema.accounts.code,
          debit: schema.journalLines.debitMinor,
          credit: schema.journalLines.creditMinor,
          sourceId: schema.journalEntries.sourceId,
        })
        .from(schema.journalLines)
        .innerJoin(schema.journalEntries, eq(schema.journalEntries.id, schema.journalLines.entryId))
        .innerJoin(schema.accounts, eq(schema.accounts.id, schema.journalLines.accountId))
        .where(eq(schema.journalEntries.sourceType, sourceType))
        .orderBy(schema.accounts.code)
    ).map((l) => [l.sourceId, l.code, l.debit - l.credit]);

  /** What a tablet sends for a change it queued: its own time, its command id and the manager's PIN sealed. */
  async function tablet(r: Relay, pin: string = MANAGER_PIN) {
    const { accessToken } = await ok<{ accessToken: string }>(
      r.app.inject({
        method: 'POST',
        url: '/api/v1/auth/pin-login',
        headers: { 'x-device-token': ORG_A.deviceToken },
        payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
      }),
    );
    const { approvalKey } = await ok<{ approvalKey: string }>(
      r.app.inject({ method: 'GET', url: '/api/v1/venue' }),
    );
    return (url: string, body: object, command: string = randomUUID(), agoMs = 0) =>
      r.app.inject({
        method: 'POST',
        url: `/api/v1${url}`,
        headers: {
          ...bearer(accessToken),
          'x-device-token': ORG_A.deviceToken,
          'x-command-id': command,
          'x-occurred-at': new Date(Date.now() - agoMs).toISOString(),
          'x-tablet-time': new Date().toISOString(),
        },
        payload: {
          ...body,
          approval: {
            membershipId: mia.membershipId,
            sealed: publicEncrypt(
              {
                key: `-----BEGIN PUBLIC KEY-----\n${approvalKey}\n-----END PUBLIC KEY-----`,
                padding: constants.RSA_PKCS1_OAEP_PADDING,
                oaepHash: 'sha256',
              },
              Buffer.from(JSON.stringify({ m: mia.membershipId, p: pin, c: command })),
            ).toString('base64'),
          },
        },
      });
  }

  it('posts a cash expense once, through a repeat, a lost answer and a dropped line, and the drawer expects it', async () => {
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net, 2);
    const pos = await staffOn(r);
    const repairs = await accountOf('6520');
    const { categories } = await ok<{ categories: { id: string; name: string }[] }>(
      pos('GET', `/locations/${loc}/expense-categories`),
    );
    expect(categories).toContainEqual({ id: repairs.id, name: repairs.name });
    net.down = true;
    const shift = await ok<{ id: string }>(
      pos('POST', `/locations/${loc}/shifts`, { openingFloatMinor: 10_000 }),
      201,
    );
    const send = await tablet(r);
    const command = newId();
    const cash = {
      id: command,
      kind: 'out',
      amountMinor: 4_500,
      accountId: repairs.id,
      reason: 'tap washer',
    };
    const path = `/shifts/${shift.id}/cash`;
    await ok(send(path, cash, command));
    await ok(send(path, cash, command)); // the tablet never heard the first answer
    // Even under another command id, the same cash moves once.
    const again = await ok<{ movements: { reason: string; approvedByName: string }[] }>(
      send(path, cash),
    );
    expect(again.movements).toMatchObject([
      { reason: `Expense: ${repairs.name} · tap washer`, approvedByName: mia.name },
    ]);
    const count = await ok<{ expectedMinor: number }>(
      pos('POST', `/shifts/${shift.id}/count`, { count: { '100': 55 } }),
    );
    expect(count.expectedMinor).toBe(5_500);
    await ok(pos('POST', `/shifts/${shift.id}/close`, {}));

    net.down = false;
    net.loseAnswerOf = net.batches + 1;
    expect((await r.sync.tick()).cloud).toBe('down');
    net.failBeforeSend = 1;
    expect((await r.sync.tick()).cloud).toBe('down');
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });

    expect(await posted('expense')).toEqual([
      [command, '1000', -4_500],
      [command, '6520', 4_500],
    ]);
    expect(await posted('cash_movement')).toEqual([]);
    const rows = await owners.db.select().from(schema.expenses);
    expect(rows).toMatchObject([
      { id: command, cashMovementId: command, paidFrom: 'drawer', note: 'tap washer' },
    ]);
    const [closed] = await owners.db.select().from(schema.shifts);
    expect(closed).toMatchObject({ status: 'closed', expectedMinor: 5_500, differenceMinor: 0 });
  });

  it('keeps an expense whose month was locked or whose category was archived meanwhile', async () => {
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net, 50);
    const m = money(r);
    const shift = await m.openShift('2026-11-30T17:00:00Z');
    const marketing = await accountOf('6530');
    const rent = await accountOf('6500');
    await m.paidOut(shift, '2026-11-30T18:00:00Z', 700, { accountId: rent.id, note: null });
    await m.paidOut(shift, '2026-11-30T19:00:00Z', 900, {
      accountId: marketing.id,
      note: 'flyers',
    });
    await ok(cloud('PATCH', `/accounts/${marketing.id}`, { isActive: false }));
    await ok(cloud('POST', `/businesses/${biz}/period-locks`, { month: '2026-11' }), 201);
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });
    expect((await posted('expense')).map(([, code, net]) => [code, net])).toEqual([
      ['1000', -700],
      ['1000', -900],
      ['6200', 900],
      ['6500', 700],
    ]);
    const { entries } = await journal();
    expect(entries.map((e) => [e.entryDate, e.lateOf])).toEqual([
      ['2026-12-01', '2026-11-30'],
      ['2026-12-01', '2026-11-30'],
    ]);
    const notes = (await owners.db.select().from(schema.expenses)).map((e) => e.note).sort();
    expect(notes).toEqual([`${marketing.name} · flyers`, null]);
  });

  it('syncs items and a bill given free offline once: tax, sale and stock cost each right', async () => {
    const beef = await ok<{ id: string }>(
      cloud('POST', `/businesses/${biz}/stock-items`, {
        name: 'Beef',
        category: 'food',
        baseUnit: 'g',
      }),
      201,
    );
    const count = await ok<{ id: string }>(
      cloud('POST', `/locations/${loc}/stock-counts`, { kind: 'first' }),
      201,
    );
    await ok(
      cloud('PUT', `/stock-counts/${count.id}/lines`, {
        lines: [{ stockItemId: beef.id, countedMilli: 10_000_000, valueMinor: 10_000 }],
      }),
    );
    await ok(cloud('POST', `/stock-counts/${count.id}/post`));
    await ok(
      cloud('POST', `/businesses/${biz}/recipes`, {
        target: { kind: 'menu_item', id: burger },
        yieldMilli: 1_000,
        validFrom: '2026-01-01T00:00:00Z',
        lines: [{ stockItemId: beef.id, qtyMilli: 150_000 }],
      }),
      201,
    );
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net, 3);
    const pos = await staffOn(r);
    net.down = true;
    const send = await tablet(r);
    const part = await trade(pos); // two burgers each
    const whole = await trade(pos);
    const { lines } = await ok<{ lines: { id: string }[] }>(pos('GET', `/orders/${part}`));
    const command = randomUUID();
    const free = { lines: [{ lineId: lines[0]!.id, quantity: 1 }], reason: 'Long wait' };
    const left = await ok<{ balanceMinor: number }>(send(`/orders/${part}/comps`, free, command));
    await ok(send(`/orders/${part}/comps`, free, command));
    expect(left.balanceMinor).toBe(1_306); // one burger, $12.00 and $1.06 tax
    await ok(
      pos('POST', `/orders/${part}/payments`, { method: 'card', amountMinor: left.balanceMinor }),
      201,
    );
    const given = await ok<{ status: string }>(
      send(`/orders/${whole}/comps`, { reason: 'Regular guest' }),
    );
    expect(given.status).toBe('paid');

    net.down = false;
    net.loseAnswerOf = net.batches + 2;
    expect((await r.sync.tick()).cloud).toBe('down');
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });

    expect(await posted('order')).toEqual([
      [part, '1010', 1_306],
      [part, '2100', -106],
      [part, '4000', -1_200],
    ]);
    const costs = await posted('stock_sale');
    expect(costs.filter(([id]) => id === part)).toEqual([
      [part, '1200', -300],
      [part, '5000', 150],
      [part, '5110', 150],
    ]);
    expect(costs.filter(([id]) => id === whole)).toEqual([
      [whole, '1200', -300],
      [whole, '5110', 300],
    ]);
    expect(await owners.db.transaction((tx) => reconcileStock(tx, biz))).toEqual([]);
    const day = (await ok<{ tradingDay: string }>(cloud('GET', `/orders/${part}`))).tradingDay;
    const report = await ok<{ quantity: number; byReason: { name: string }[] }>(
      cloud('GET', `/businesses/${biz}/complimentary?from=${day}&to=${day}`),
    );
    expect(report).toMatchObject({ quantity: 3, bills: 2, costMinor: 450 });
    expect(report.byReason.map((x) => x.name)).toEqual(['Regular guest', 'Long wait']);
  });

  it('posts discounts given at a Relay once: within the limit, by a sealed PIN, and refunded', async () => {
    const list = `/businesses/${biz}/discounts`;
    const add = (name: string, value: number) =>
      ok<{ id: string }>(cloud('POST', list, { name, kind: 'percent', value }), 201);
    const regular = await add('Regular guest', 100_000);
    const half = await add('Staff meal', 500_000);
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net, 3);
    const pos = await staffOn(r);
    net.down = true;
    const send = await tablet(r);
    const small = await trade(pos); // two burgers each: $24.00
    const big = await trade(pos);
    const a = await ok<{ balanceMinor: number; subtotalMinor: number }>(
      pos('POST', `/orders/${small}/discount`, {
        discountId: regular.id,
        kind: 'percent',
        value: 100_000,
      }),
    );
    expect(a.subtotalMinor).toBe(2_160);
    const command = randomUUID();
    const wanted = {
      discountId: half.id,
      kind: 'percent',
      value: 500_000,
      reason: 'Food was cold',
    };
    const b = await ok<{ balanceMinor: number; lines: { id: string }[] }>(
      send(`/orders/${big}/discount`, wanted, command),
    );
    await ok(send(`/orders/${big}/discount`, wanted, command));
    for (const [id, amountMinor] of [
      [small, a.balanceMinor],
      [big, b.balanceMinor],
    ] as const)
      await ok(pos('POST', `/orders/${id}/payments`, { method: 'card', amountMinor }), 201);
    await ok(
      pos('POST', `/orders/${big}/refunds`, {
        method: 'card',
        reason: 'Cold',
        lines: [{ lineId: b.lines[0]!.id, quantity: 1 }],
        approval: { membershipId: mia.membershipId, pin: MANAGER_PIN },
      }),
      201,
    );

    net.down = false;
    net.loseAnswerOf = net.batches + 2;
    expect((await r.sync.tick()).cloud).toBe('down');
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });

    const sales = await posted('order');
    expect(sales.filter(([, code]) => code === '4900')).toEqual(
      expect.arrayContaining([
        [small, '4900', 240],
        [big, '4900', 1_200],
      ]),
    );
    expect(sales.filter(([, code]) => code === '4000')).toEqual(
      expect.arrayContaining([
        [small, '4000', -2_400],
        [big, '4000', -2_400],
      ]),
    );
    expect((await posted('refund')).filter(([, code]) => code === '4900')).toMatchObject([
      [expect.any(String), '4900', -600],
    ]);
    const day = (await ok<{ tradingDay: string }>(cloud('GET', `/orders/${small}`))).tradingDay;
    expect(
      await ok(cloud('GET', `/businesses/${biz}/discounts-given?from=${day}&to=${day}`)),
    ).toMatchObject({ givenMinor: 1_440, refundedMinor: 600, amountMinor: 840, ledgerMinor: 840 });
  });

  it('puts bills on guest credit at a Relay: a manager once it is offline, and an account over its limit is flagged', async () => {
    const dana = (
      await ok<{ id: string }>(
        cloud('POST', `/businesses/${biz}/customers`, {
          name: 'Dana Whitfield',
          phone: '(212) 555-0142',
          consent: true,
        }),
        201,
      )
    ).id;
    await ok(cloud('PUT', `/customers/${dana}/credit`, { limitMinor: 6_000, dueDays: 30 }));
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net, 3);
    const pos = await staffOn(r);
    const find = async () =>
      (
        await ok<{ customers: { credit: Record<string, unknown> }[] }>(
          pos('GET', `/locations/${loc}/customers?q=0142&credit=true`),
        )
      ).customers[0]!.credit;
    expect(await find()).toEqual({
      owedMinor: 0,
      limitMinor: 6_000,
      hold: null,
      mayBeOld: false,
    });
    const charge = async (id: string, extra: object = {}) => {
      const { balanceMinor } = await ok<{ balanceMinor: number }>(pos('GET', `/orders/${id}`));
      return pos('POST', `/orders/${id}/payments`, {
        method: 'account',
        customerId: dana,
        amountMinor: balanceMinor,
        ...extra,
      });
    };
    // Online and within the limit: staff do it themselves. $24.00 and its tax: $26.12 with the lines rounded apart.
    const [a, b, c] = [await trade(pos), await trade(pos), await trade(pos)];
    const first = await ok<{ order: { status: string; customerName: string } }>(charge(a), 201);
    expect(first.order).toMatchObject({ status: 'paid', customerName: 'Dana Whitfield' });
    const each = (await find()).owedMinor as number;
    // The cloud has it now: counted once, not twice.
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });
    await r.sync.tick();
    expect((await find()).owedMinor).toBe(each);

    // Out of reach of the cloud: the balance may be old, so every bill needs a manager, also below the limit.
    net.down = true;
    const book = r.hq.customers as unknown as { held: { checkedAt: Date } };
    book.held.checkedAt = new Date(Date.now() - 3 * 60_000);
    expect(await find()).toMatchObject({ mayBeOld: true });
    const refused = await charge(b);
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({
      error: { code: 'APPROVAL_REQUIRED', message: expect.stringContaining('may be old') },
    });
    const approval = { membershipId: mia.membershipId, pin: MANAGER_PIN };
    for (const id of [b, c]) await ok(charge(id, { approval }), 201);
    expect((await find()).owedMinor).toBe(3 * each);

    net.down = false;
    net.loseAnswerOf = net.batches + 1;
    await r.sync.tick();
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });

    // The sales stand, each once, and HQ is told that the account is over its limit.
    expect((await posted('order')).filter(([, code]) => code === '1050')).toEqual(
      expect.arrayContaining([a, b, c].map((id) => [id, '1050', each])),
    );
    const credit = await ok<{ rows: Record<string, unknown>[] }>(
      cloud('GET', `/businesses/${biz}/guest-credit?filter=over`),
    );
    expect(credit).toMatchObject({ matchesBooks: true, tiles: { overLimit: 1 } });
    expect(credit.rows).toMatchObject([
      { customerId: dana, owedMinor: 3 * each, limitMinor: 6_000, overLimit: true },
    ]);
    expect(await ok(cloud('GET', '/me/nav-counts'))).toMatchObject({ creditOverLimit: 1 });
    const detail = await ok<{ account: { bills: { approvedByName: string | null }[] } }>(
      cloud('GET', `/customers/${dana}`),
    );
    expect(detail.account.bills.map((x) => x.approvedByName).sort()).toEqual(
      [mia.name, mia.name, null].sort(),
    );

    // Given back: it was never paid in money, so it goes to the account.
    const refund = { reason: 'Cold', approval };
    const cash = await pos('POST', `/orders/${b}/refunds`, { method: 'card', ...refund });
    expect(cash.json()).toMatchObject({ error: { code: 'REFUND_TO_ACCOUNT' } });
    await ok(pos('POST', `/orders/${b}/refunds`, { method: 'account', ...refund }), 201);
    expect((await find()).owedMinor).toBe(2 * each);
    await r.sync.tick();
    await r.sync.tick();
    expect((await find()).owedMinor).toBe(2 * each);
    expect(await ok(cloud('GET', '/me/nav-counts'))).toMatchObject({ creditOverLimit: 0 });
    for (const id of [a, b])
      expect(await ok(cloud('GET', `/orders/${id}`))).toEqual(
        await ok(pos('GET', `/orders/${id}`)),
      );
  });

  it('adds a customer and takes a cash debt at a Relay without internet: each reaches the books once', async () => {
    const add = async (name: string, phone: string) =>
      (
        await ok<{ id: string }>(
          cloud('POST', `/businesses/${biz}/customers`, { name, phone, consent: true }),
          201,
        )
      ).id;
    const dana = await add('Dana Whitfield', '(212) 555-0142');
    const lena = await add('Lena Ortiz', '(212) 555-0188');
    for (const id of [dana, lena])
      await ok(cloud('PUT', `/customers/${id}/credit`, { limitMinor: 100_000, dueDays: 30 }));
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net, 3);
    const pos = await staffOn(r);
    const synced = async () => {
      expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });
      await r.sync.tick();
    };
    const owes = async (q = '0142') =>
      (
        await ok<{ customers: { credit: { owedMinor: number } | null }[] }>(
          pos('GET', `/locations/${loc}/customers?q=${q}`),
        )
      ).customers[0]?.credit?.owedMinor;
    const agrees = async () => {
      const books = await ok<{ tiles: { owedMinor: number }; rows: { owedMinor: number }[] }>(
        cloud('GET', `/businesses/${biz}/guest-credit?filter=all`),
      );
      expect(books).toMatchObject({ matchesBooks: true });
      expect(books.rows.reduce((n, x) => n + x.owedMinor, 0)).toBe(books.tiles.owedMinor);
      await withTenant(owners.db, ORG_A.ids.org, async (tx) =>
        expect([...(await reconcileSales(tx, biz)), ...(await reconcileCredit(tx, biz))]).toEqual(
          [],
        ),
      );
    };
    const shift = await ok<{ id: string }>(
      pos('POST', `/locations/${loc}/shifts`, { openingFloatMinor: 10_000 }),
      201,
    );
    const bill = await trade(pos); // $24.00 and tax
    const due = 2_612;
    await ok(
      pos('POST', `/orders/${bill}/payments`, {
        method: 'account',
        customerId: dana,
        amountMinor: due,
      }),
      201,
    );
    await synced();
    // The cloud leaves this drawer to the Relay.
    const inCloud = await cloud('POST', `/shifts/${shift.id}/cash`, {
      kind: 'in',
      id: randomUUID(),
      amountMinor: 100,
      customerId: dana,
    });
    expect(inCloud.json()).toMatchObject({ error: { code: 'RELAY_OWNED' } });

    net.down = true;
    const noor = { id: randomUUID(), name: 'Noor Haddad', phone: '917 555 0110', consent: true };
    const newcomer = `/locations/${loc}/customers`;
    expect((await pos('POST', newcomer, { ...noor, consent: false })).statusCode).toBe(400);
    await ok(pos('POST', newcomer, noor), 201);
    await ok(pos('POST', newcomer, noor), 201);
    // The same number again, on another tablet: nobody new.
    const again = await ok(pos('POST', newcomer, { ...noor, id: randomUUID(), name: 'Noor H' }));
    expect(again).toMatchObject({ existing: true, customer: { id: noor.id, credit: null } });
    const named = await trade(pos);
    await ok(pos('PATCH', `/orders/${named}`, { customerId: noor.id }));
    // Never an account from the till.
    const refused = await pos('POST', `/orders/${named}/payments`, {
      method: 'account',
      customerId: noor.id,
      amountMinor: due,
    });
    expect(refused.json()).toMatchObject({ error: { code: 'NO_CREDIT_ACCOUNT' } });
    await ok(pos('POST', `/orders/${named}/payments`, { method: 'card', amountMinor: due }), 201);

    const debt = { kind: 'in', id: randomUUID(), customerId: dana, amountMinor: 2_000 };
    const pays = (body: object) => pos('POST', `/shifts/${shift.id}/cash`, body);
    expect((await pays({ ...debt, amountMinor: due + 1 })).json()).toMatchObject({
      error: { code: 'MORE_THAN_OWED' },
    });
    await ok(pays(debt));
    const moved = await ok<{ movements: object[] }>(pays(debt));
    expect(moved.movements).toMatchObject([
      { kind: 'in', amountMinor: 2_000, reason: 'Guest credit paid' },
    ]);
    expect(await owes()).toBe(due - 2_000);
    // Meanwhile Dana pays everything by bank, which this Relay cannot know.
    await ok(
      cloud('POST', `/customers/${dana}/credit/payments`, {
        id: randomUUID(),
        amountMinor: due,
        paidOn: (await ok<{ today: string }>(cloud('GET', `/customers/${dana}`))).today,
        method: 'bank',
        locationId: loc,
      }),
      201,
    );

    // A bill shared by both guests and the drawer, one of two burgers given back, then the rest.
    const shared = await trade(pos);
    const part = (body: object) => pos('POST', `/orders/${shared}/payments`, body);
    const approval = { membershipId: mia.membershipId, pin: MANAGER_PIN };
    await ok(part({ method: 'cash', amountMinor: 700, tenderedMinor: 1_000, tipMinor: 100 }), 201);
    await ok(part({ method: 'account', customerId: lena, amountMinor: 1_000 }), 201);
    await ok(part({ method: 'account', customerId: dana, amountMinor: due - 1_700 }), 201);
    const lines = (await ok<{ lines: { id: string }[] }>(pos('GET', `/orders/${shared}`))).lines;
    const refund = (body: object) =>
      ok<{ refunds: { method: string; amountMinor: number }[] }>(
        pos('POST', `/orders/${shared}/refunds`, { reason: 'Cold', approval, ...body }),
        201,
      );
    const one = await refund({ method: 'cash', lines: [{ lineId: lines[0]!.id, quantity: 1 }] });
    expect(one.refunds.map((x) => [x.method, x.amountMinor])).toEqual([
      ['cash', 700],
      ['account', 606],
    ]);
    const rest = await refund({ method: 'cash', includeTips: true });
    expect(rest.refunds.reduce((n, x) => n + x.amountMinor, 0)).toBe(1_306);
    expect(await owes('0188')).toBe(0);
    expect(await owes()).toBe(due - 2_000);

    // Back online, with the answer to the batch lost: sent again, applied once.
    net.down = false;
    net.loseAnswerOf = net.batches + 1;
    await r.sync.tick();
    await synced();
    const entry = `${debt.id}`;
    expect((await posted('guest_credit_payment')).filter(([id]) => id === entry)).toEqual([
      [entry, '1000', 2_000],
      [entry, '1050', -2_000],
    ]);
    expect(await posted('cash_movement')).toEqual([]);
    // Both payments stand: she is in credit by what she paid twice, and HQ sees it.
    const detail = await ok<Record<string, unknown>>(cloud('GET', `/customers/${dana}`));
    expect(detail).toMatchObject({
      credit: { owedMinor: -2_000 },
      account: {
        entries: expect.arrayContaining([
          expect.objectContaining({ id: debt.id, method: 'cash', amountMinor: 2_000 }),
        ]),
      },
    });
    expect(await owes()).toBe(-2_000);
    expect(await owes('0188')).toBe(0);
    expect(await ok(cloud('GET', `/orders/${shared}`))).toEqual(
      await ok(pos('GET', `/orders/${shared}`)),
    );
    await agrees();

    // Noor is in HQ once, with the bill; the Relay's queue no longer holds the name or the number.
    const list = await ok<{ rows: object[] }>(cloud('GET', `/businesses/${biz}/customers?q=noor`));
    expect(list.rows).toMatchObject([
      { id: noor.id, name: 'Noor Haddad', phone: '917 555 0110', visits: 1, credit: null },
    ]);
    const queue = await r.db.select().from(sqlite.outbox);
    expect(JSON.stringify(queue)).not.toMatch(/Haddad|0110/);
    expect((await ok<{ customerName: string }>(pos('GET', `/orders/${named}`))).customerName).toBe(
      'Noor Haddad',
    );

    // Taken for the wrong guest: undone once the Relay's drawer is closed and in.
    const undo = () => cloud('POST', `/guest-credit-entries/${debt.id}/undo`, { reason: 'Wrong' });
    expect((await undo()).json()).toMatchObject({ error: { code: 'RELAY_OWNED' } });
    await ok(pos('POST', `/shifts/${shift.id}/count`, { count: { '10000': 1, '2000': 1 } }));
    await ok(pos('POST', `/shifts/${shift.id}/close`, {}));
    await synced();
    await ok(undo());
    expect(await ok(cloud('GET', `/customers/${dana}`))).toMatchObject({
      credit: { owedMinor: 0 },
    });
    await agrees();
  });

  it('puts bills on staff accounts at a Relay: another manager for each, never their own, once in the books', async () => {
    await ok(
      cloud('PUT', `/businesses/${biz}/staff-credit/settings`, {
        enabled: true,
        limitMinor: 6_000,
        dueDays: 30,
      }),
    );
    const open = async (membershipId: string, limitMinor: number) =>
      (
        await ok<{ id: string }>(
          cloud('POST', `/businesses/${biz}/staff-credit/accounts`, {
            membershipId,
            limitMinor,
            dueDays: 30,
          }),
          201,
        )
      ).id;
    const sams = await open(ORG_A.ids.staffMembership, 6_000);
    const mias = await open(mia.membershipId, 100_000);
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net, 3);
    const MIA = { membershipId: mia.membershipId, pin: MANAGER_PIN };
    const pos = await staffOn(r);
    const mgr = await staffOn(r, MIA);
    type Found = {
      customers: { id: string; credit: Record<string, unknown>; membershipIds?: string[] }[];
    };
    const find = async (as = mgr, credit = true) =>
      (await ok<Found>(as('GET', `/locations/${loc}/customers?q=sam&credit=${credit}`))).customers;

    // A Relay older than staff credit never hears of them: it would take them for guests.
    await owners.db.update(schema.relayStreams).set({ softwareVersion: '0.1.10' });
    await r.sync.probe!();
    expect(await find()).toEqual([]);
    await owners.db.update(schema.relayStreams).set({ softwareVersion: RELAY_VERSION });
    await r.sync.probe!();
    const account = { limitMinor: 6_000, hold: null, mayBeOld: false };
    expect(await find()).toMatchObject([
      {
        id: sams,
        credit: { ...account, owedMinor: 0, staff: { state: 'open', shown: true } },
        membershipIds: [ORG_A.ids.staffMembership],
      },
    ]);
    // What a colleague owes is for managers, and a colleague is no customer.
    expect((await find(pos))[0]!.credit).toEqual({
      owedMinor: 0,
      limitMinor: 0,
      hold: null,
      mayBeOld: false,
      staff: { state: 'open', shown: false },
    });
    expect(await find(mgr, false)).toEqual([]);

    const due = 2_612;
    const charge = (id: string, customerId: string, approval?: object, as = pos) =>
      as('POST', `/orders/${id}/payments`, {
        method: 'account',
        customerId,
        amountMinor: due,
        ...(approval ? { approval } : {}),
      });
    const refused = async (res: ReturnType<typeof pos>, status: number, code: string) => {
      const answer = await res;
      expect(answer.statusCode, answer.body).toBe(status);
      expect(answer.json()).toMatchObject({ error: { code } });
    };
    net.down = true;
    const [a, b, c, d] = [await trade(pos), await trade(pos), await trade(pos), await trade(pos)];
    await refused(pos('PATCH', `/orders/${a}`, { customerId: sams }), 404, 'NOT_FOUND');
    await refused(charge(a, sams), 403, 'APPROVAL_REQUIRED');
    // Mia's own bill: with her PIN, by herself, by herself with her PIN.
    await refused(charge(d, mias, MIA), 403, 'OWN_CREDIT');
    await refused(charge(d, mias, undefined, mgr), 403, 'APPROVAL_REQUIRED');
    await refused(charge(d, mias, MIA, mgr), 403, 'OWN_CREDIT');
    const paid = await ok<{ order: object; payment: object }>(charge(a, sams, MIA), 201);
    expect(paid.payment).toMatchObject({ customerName: 'Sam Alpha', approvedByName: mia.name });
    expect(paid.order).toMatchObject({ status: 'paid', customerId: null });
    const byMia = await ok<{ payment: object }>(charge(b, sams, undefined, mgr), 201);
    expect(byMia.payment).toMatchObject({ approvedByName: mia.name });
    // A third goes over the limit: no PIN helps.
    await refused(charge(c, sams, MIA), 409, 'OVER_LIMIT');

    // Sam cannot give a bill back to the account, or take their own cash, whoever approves.
    const refund = { method: 'account', customerId: sams, reason: 'Cold' };
    await refused(
      pos('POST', `/orders/${b}/refunds`, { ...refund, approval: MIA }),
      403,
      'OWN_CREDIT',
    );
    await ok(mgr('POST', `/orders/${b}/refunds`, refund), 201);
    const shift = await ok<{ id: string }>(
      mgr('POST', `/locations/${loc}/shifts`, { openingFloatMinor: 10_000 }),
      201,
    );
    const cash = (amountMinor: number, as = mgr) =>
      as('POST', `/shifts/${shift.id}/cash`, {
        kind: 'in',
        id: randomUUID(),
        amountMinor,
        customerId: sams,
      });
    await refused(cash(1_000, pos), 403, 'OWN_CREDIT');
    await refused(cash(due + 1), 409, 'MORE_THAN_OWED');
    await ok(cash(1_000));
    expect((await find())[0]!.credit).toMatchObject({ owedMinor: due - 1_000 });

    // The line drops in the middle: every event takes effect once, on 1060.
    net.down = false;
    net.loseAnswerOf = net.batches + 2;
    await r.sync.tick();
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });
    await r.sync.tick();
    const on1060 = async (source: string) =>
      (await posted(source)).filter(([, code]) => code === '1060').map(([, , net]) => net);
    expect(await on1060('order')).toEqual([due, due]);
    expect(await on1060('refund')).toEqual([-due]);
    expect(await on1060('guest_credit_payment')).toEqual([-1_000]);
    expect((await posted('order')).filter(([, code]) => code === '1050')).toEqual([]);
    expect((await find())[0]!.credit).toMatchObject({ owedMinor: due - 1_000 });
    const list = await ok<{ rows: object[] }>(cloud('GET', `/businesses/${biz}/staff-credit`));
    expect(list).toMatchObject({ matchesBooks: true, booksMinor: due - 1_000 });
    await withTenant(owners.db, ORG_A.ids.org, async (tx) =>
      expect(await reconcileCredit(tx, biz)).toEqual([]),
    );

    // Turned off in HQ while the Relay is offline: it still takes one, and the cloud never refuses what a till took.
    await ok(cloud('POST', `/staff-accounts/${sams}/hold`, { reason: 'Two warnings' }));
    await ok(charge(c, sams, MIA), 201);
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });
    await r.sync.tick();
    await refused(charge(d, sams, MIA), 409, 'ON_HOLD');
    expect(await ok(cloud('GET', `/businesses/${biz}/staff-credit`))).toMatchObject({
      matchesBooks: true,
      booksMinor: 2 * due - 1_000,
    });
  });

  it('keeps the money of a customer deleted in HQ in sight when a Relay bill arrives late', async () => {
    const dana = (
      await ok<{ id: string }>(
        cloud('POST', `/businesses/${biz}/customers`, { name: 'Dana Whitfield', consent: true }),
        201,
      )
    ).id;
    await ok(cloud('PUT', `/customers/${dana}/credit`, { limitMinor: 100_000, dueDays: 30 }));
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net, 3);
    const pos = await staffOn(r);
    net.down = true;
    const bill = await trade(pos);
    await ok(
      pos('POST', `/orders/${bill}/payments`, {
        method: 'account',
        customerId: dana,
        amountMinor: 2_612,
      }),
      201,
    );
    await ok(cloud('DELETE', `/customers/${dana}`));
    net.down = false;
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });
    const list = await ok(cloud('GET', `/businesses/${biz}/guest-credit?filter=owing`));
    expect(list).toMatchObject({
      matchesBooks: true,
      tiles: { owedMinor: 2_612 },
      rows: [{ customerId: dana, name: 'Deleted customer', owedMinor: 2_612 }],
    });
    // An owner can still settle it, and then it is gone for good.
    expect(await ok(cloud('GET', `/customers/${dana}`))).toMatchObject({
      name: 'Deleted customer',
    });
    await ok(
      cloud('POST', `/customers/${dana}/credit/write-offs`, {
        id: randomUUID(),
        amountMinor: 2_612,
        reason: 'Deleted on request',
        own: true,
      }),
      201,
    );
    expect((await cloud('GET', `/customers/${dana}`)).statusCode).toBe(404);
    expect(await ok(cloud('GET', `/businesses/${biz}/guest-credit?filter=all`))).toMatchObject({
      matchesBooks: true,
      rows: [],
    });
  });

  it('gives bills of a merged copy that a Relay sends later to the customer that was kept', async () => {
    const add = async (name: string) => {
      const { id } = await ok<{ id: string }>(
        cloud('POST', `/businesses/${biz}/customers`, { name, consent: true }),
        201,
      );
      await ok(cloud('PUT', `/customers/${id}/credit`, { limitMinor: 100_000, dueDays: 30 }));
      return id;
    };
    const [kept, copy] = [await add('Dana Whitfield'), await add('Dana W')];
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net, 3);
    const pos = await staffOn(r);
    const synced = async () => {
      expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });
      await r.sync.tick();
    };
    const due = 2_612;
    const approval = { membershipId: mia.membershipId, pin: MANAGER_PIN };
    const charge = async () => {
      const bill = await trade(pos);
      const body = { method: 'account', customerId: copy, amountMinor: due };
      await ok(pos('POST', `/orders/${bill}/payments`, body), 201);
      return bill;
    };
    const shift = await ok<{ id: string }>(
      pos('POST', `/locations/${loc}/shifts`, { openingFloatMinor: 10_000 }),
      201,
    );
    const first = await charge();
    const open = await trade(pos);
    await ok(pos('PATCH', `/orders/${open}`, { customerId: copy }));
    await synced();

    net.down = true;
    const later = [await charge()];
    const { version } = await ok<{ version: string }>(
      cloud('GET', `/customers/${kept}/merge?otherId=${copy}`),
    );
    await ok(cloud('POST', `/customers/${kept}/merge`, { otherId: copy, version }));
    // The Relay has not heard of it: another bill, a debt in cash and a refund, all for the old copy.
    later.push(await charge());
    const debt = { kind: 'in', id: randomUUID(), customerId: copy, amountMinor: 1_000 };
    await ok(pos('POST', `/shifts/${shift.id}/cash`, debt));
    net.down = false;
    net.loseAnswerOf = net.batches + 1;
    await r.sync.tick();
    await synced();
    // It has now; the first bill, still written for the copy, is given back.
    const refund = { method: 'account', reason: 'Cold', approval };
    await ok(pos('POST', `/orders/${first}/refunds`, refund), 201);
    await ok(pos('POST', `/orders/${open}/payments`, { method: 'card', amountMinor: due }), 201);
    await synced();

    expect(await ok(cloud('GET', `/customers/${kept}`))).toMatchObject({
      visits: 4,
      credit: { owedMinor: 2 * due - 1_000 },
      account: { entries: [{ id: debt.id, method: 'cash' }] },
      mergedFrom: [{ name: 'Dana W' }],
    });
    expect(await ok(cloud('GET', `/businesses/${biz}/guest-credit?filter=all`))).toMatchObject({
      matchesBooks: true,
      tiles: { owedMinor: 2 * due - 1_000 },
      rows: [{ customerId: kept }],
    });
    await withTenant(owners.db, ORG_A.ids.org, async (tx) =>
      expect(await reconcileCredit(tx, biz)).toEqual([]),
    );
    // The till finds one customer, with everything they owe.
    expect(await ok(pos('GET', `/locations/${loc}/customers?q=dana`))).toMatchObject({
      customers: [{ id: kept, credit: { owedMinor: 2 * due - 1_000 } }],
    });

    // Both given back: the $10.00 is hers again. Not from the drawer the Relay runs, but by bank.
    for (const id of later) await ok(pos('POST', `/orders/${id}/refunds`, refund), 201);
    await synced();
    const { today } = await ok<{ today: string }>(cloud('GET', `/customers/${kept}`));
    const payout = { id: randomUUID(), amountMinor: 1_000, paidOn: today, locationId: loc };
    const back = (method: string) =>
      cloud('POST', `/customers/${kept}/credit/payouts`, { ...payout, method });
    expect((await back('cash')).json()).toMatchObject({ error: { code: 'RELAY_OWNED' } });
    await ok(back('bank'), 201);
    await ok(back('bank'), 201);
    expect(await posted('guest_credit_payout')).toEqual([
      [payout.id, '1050', 1_000],
      [payout.id, '1100', -1_000],
    ]);
    await synced();
    expect(await ok(pos('GET', `/locations/${loc}/customers?q=dana`))).toMatchObject({
      customers: [{ id: kept, credit: { owedMinor: 0 } }],
    });
  });

  it('shows HQ a refused offline PIN once, posts nothing, and the bill is paid as usual', async () => {
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net, 2);
    const pos = await staffOn(r);
    net.down = true;
    const bill = await trade(pos); // two burgers
    const command = randomUUID();
    const send = await tablet(r, '0000');
    const refused = await send(`/orders/${bill}/comps`, { reason: 'Regular guest' }, command);
    expect(refused.json().error).toMatchObject({ code: 'INVALID_PIN' });

    net.down = false;
    net.loseAnswerOf = net.batches + 2;
    expect((await r.sync.tick()).cloud).toBe('down');
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });

    const seenByHq = await ok<{ alerts: unknown[] }>(cloud('GET', '/me/approval-alerts'));
    expect(seenByHq.alerts).toMatchObject([
      {
        id: command,
        kind: 'comp',
        orderId: bill,
        tableName: null,
        amountMinor: 2_612,
        what: 'the whole bill',
        staffName: ORG_A.staffName,
        managerName: mia.name,
        refusal: 'Incorrect PIN',
        locationId: loc,
      },
    ]);
    expect(await ok(cloud('GET', `/orders/${bill}`))).toMatchObject({
      status: 'open',
      paidMinor: 0,
      balanceMinor: 2_612,
    });
    expect(await posted('order')).toEqual([]);

    // Not another organisation's, not staff's; a manager marks it seen, once.
    const other = bearer(await loginAs(ctx.app, ORG_B.ownerEmail));
    const theirs = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/me/approval-alerts',
      headers: other,
    });
    expect(theirs.json()).toEqual({ alerts: [] });
    const seen = `/approval-alerts/${command}/seen`;
    const foreign = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1${seen}`,
      headers: other,
    });
    expect(foreign.statusCode).toBe(404);
    expect((await cloud('POST', seen)).statusCode).toBe(204);
    expect((await cloud('POST', seen)).statusCode).toBe(204);
    expect(await ok(cloud('GET', '/me/approval-alerts'))).toEqual({ alerts: [] });
    const [row] = await owners.db.select().from(schema.approvalAlerts);
    expect(row?.seenByName).toBeTruthy();
    // The record itself never changes.
    await expect(
      owners.db.update(schema.approvalAlerts).set({ amountMinor: 1 }),
    ).rejects.toMatchObject({ cause: { message: expect.stringContaining('only take who saw') } });

    await ok(pos('POST', `/orders/${bill}/payments`, { method: 'card', amountMinor: 2_612 }), 201);
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });
    expect((await posted('order')).map(([, code, net]) => [code, net])).toEqual([
      ['1010', 2_612],
      ['2100', -212],
      ['4000', -2_400],
    ]);
  });
});

describe('clock in and out on the Relay (phase 6 slice 3)', () => {
  const sam = ORG_A.ids.staffMembership!;

  /** A job role with a rate for Sam, so the HQ copy lists it. */
  async function giveRole(name: string) {
    const role = await ok<{ id: string }>(
      cloud('POST', `/businesses/${biz}/job-roles`, { name, defaultRateMinor: 1_250 }),
      201,
    );
    await ok(
      cloud('POST', `/businesses/${biz}/staff/${sam}/rates`, {
        jobRoleId: role.id,
        rateMinor: 1_250,
        validFrom: '2026-01-01',
      }),
      201,
    );
    return role.id;
  }

  /** A clock change sent by a tablet that queued it while the Relay was out of reach, made `ago` ms before now. */
  const queued = (r: Relay, token: string, url: string, ago: number, payload: unknown = {}) => {
    const sent = new Date();
    return r.app.inject({
      method: 'POST',
      url: `/api/v1${url}`,
      headers: {
        ...bearer(token),
        'x-device-token': ORG_A.deviceToken,
        'x-command-id': randomUUID(),
        'x-occurred-at': new Date(sent.getTime() - ago).toISOString(),
        'x-tablet-time': sent.toISOString(),
      },
      payload: payload as never,
    });
  };

  const staffToken = async (r: Relay) =>
    (
      await ok<{ accessToken: string }>(
        r.app.inject({
          method: 'POST',
          url: '/api/v1/auth/pin-login',
          headers: { 'x-device-token': ORG_A.deviceToken },
          payload: { membershipId: sam, pin: STAFF_PIN },
        }),
      )
    ).accessToken;

  const cloudEntries = async () => {
    const entries = await owners.db
      .select()
      .from(schema.timeEntries)
      .orderBy(asc(schema.timeEntries.clockedInAt));
    const breaks = await owners.db
      .select()
      .from(schema.timeBreaks)
      .orderBy(asc(schema.timeBreaks.startedAt));
    return { entries, breaks };
  };
  const near = (d: Date | null | undefined, ms: number) =>
    expect(Math.abs((d?.getTime() ?? 0) - ms)).toBeLessThan(5_000);

  it('clocks in, takes a break and clocks out offline; the cloud records it at the times it happened, once', async () => {
    // Four hours of work are one trading day only when it is not early morning.
    await afternoonAt(owners.db, loc);
    const server = await giveRole('Server');
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net, 2);
    const token = await staffToken(r);

    // The internet is down; the Relay knows Sam's job roles from its HQ copy.
    net.down = true;
    const state = await ok<{ jobRoles: { id: string; name: string }[]; open: unknown }>(
      r.app.inject({
        method: 'GET',
        url: '/api/v1/terminal/clock',
        headers: { ...bearer(token), 'x-device-token': ORG_A.deviceToken },
      }),
    );
    expect(state).toMatchObject({ jobRoles: [{ id: server, name: 'Server' }], open: null });
    const mine = await queued(r, token, '/terminal/clock-in', 0, { jobRoleId: null });
    expect(mine.json().error.code).toBe('NOT_YOUR_JOB_ROLE');

    // The tablet could not reach the Relay either: its changes arrive later, with its own times.
    const now = Date.now();
    const H = 3_600_000;
    const entryId = randomUUID();
    await ok(
      queued(r, token, '/terminal/clock-in', 4 * H, { jobRoleId: server, id: entryId }),
      201,
    );
    await ok(queued(r, token, '/terminal/break-start', 2 * H));
    const again = await queued(r, token, '/terminal/break-start', 2 * H);
    expect(again.json().error.code).toBe('ON_BREAK');
    await ok(queued(r, token, '/terminal/break-end', 1.5 * H));
    const out = await ok<{
      open: unknown;
      today: { workedSeconds: number; breakSeconds: number }[];
    }>(queued(r, token, '/terminal/clock-out', 0));
    expect(out.open).toBeNull();
    expect(out.today).toHaveLength(1);
    expect(Math.abs(out.today[0]!.workedSeconds - 3.5 * 3600)).toBeLessThan(10);
    expect(Math.abs(out.today[0]!.breakSeconds - 0.5 * 3600)).toBeLessThan(10);

    // While the Relay owns the location the cloud refuses clock changes sent to it.
    const terminal = await cloudTerminal();
    const refused = await terminal('POST', '/terminal/clock-in', { jobRoleId: server });
    expect(refused.json().error.code).toBe('RELAY_OWNED');

    // Back online: an answer is lost on the way, the batch goes again, and it applies once.
    net.down = false;
    net.loseAnswerOf = net.batches + 1;
    await r.sync.tick();
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });
    while ((await r.sync.tick()).pending > 0);
    const { entries, breaks } = await cloudEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      id: entryId,
      membershipId: sam,
      locationId: loc,
      jobRoleId: server,
      source: 'relay',
      deviceId: ORG_A.ids.device,
    });
    near(entries[0]!.clockedInAt, now - 4 * H);
    near(entries[0]!.clockedOutAt, now);
    expect(breaks).toHaveLength(1);
    near(breaks[0]!.startedAt, now - 2 * H);
    near(breaks[0]!.endedAt, now - 1.5 * H);

    // HQ sees the shift as the Relay counted it.
    const onNow = await ok<{ people: { entryId: string; workedSeconds: number; name: string }[] }>(
      cloud('GET', `/locations/${loc}/on-now`),
    );
    const shown = onNow.people.find((p) => p.entryId === entryId);
    expect(Math.abs(shown!.workedSeconds - out.today[0]!.workedSeconds)).toBeLessThan(10);
  });

  it("shows the published rota on the Relay's clock, offline too (slice 5)", async () => {
    const server = await giveRole('Server');
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net, 5);
    const token = await staffToken(r);
    const clockOnRelay = () =>
      ok<{ tradingDay: string; week?: { id: string; jobRoleName: string | null }[] }>(
        r.app.inject({
          method: 'GET',
          url: '/api/v1/terminal/clock',
          headers: { ...bearer(token), 'x-device-token': ORG_A.deviceToken },
        }),
      );
    const today = (await clockOnRelay()).tradingDay;
    const at = (h: number) =>
      new Date(Date.parse(`${today}T00:00:00Z`) + h * 3_600_000).toISOString();
    // Planned in HQ (rotas stay in the cloud): one published, one still a draft.
    const shown = await ok<{ id: string }>(
      cloud('POST', `/locations/${loc}/rota-shifts`, {
        membershipId: sam,
        jobRoleId: server,
        startsAt: at(15),
        endsAt: at(20),
        breakMinutes: 0,
      }),
      201,
    );
    await ok(cloud('POST', `/locations/${loc}/rota/publish`, { week: today }));
    await ok(
      cloud('POST', `/locations/${loc}/rota-shifts`, {
        membershipId: sam,
        jobRoleId: server,
        startsAt: at(21),
        endsAt: at(23),
        breakMinutes: 0,
      }),
      201,
    );
    expect((await r.sync.tick()).cloud).toBe('ok');

    // The internet goes: the tablet still shows the published week from the Relay's HQ copy.
    net.down = true;
    const offline = await clockOnRelay();
    expect(offline.week?.map((s) => [s.id, s.jobRoleName])).toEqual([[shown.id, 'Server']]);
    expect(JSON.stringify(offline)).not.toContain('rate');
  });

  it('takes over someone clocked in in the cloud, who clocks out on the Relay', async () => {
    const server = await giveRole('Server');
    const terminal = await cloudTerminal();
    const inCloud = await ok<{ open: { entryId: string } }>(
      terminal('POST', '/terminal/clock-in', { jobRoleId: server }),
      201,
    );
    const entryId = inCloud.open.entryId;

    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net);
    const pos = await staffOn(r);
    expect(await ok(pos('GET', '/terminal/clock'))).toMatchObject({
      open: { entryId, jobRoleName: 'Server' },
    });
    const done = await ok<{ open: unknown }>(pos('POST', '/terminal/clock-out', {}));
    expect(done.open).toBeNull();
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });
    const { entries } = await cloudEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ id: entryId, source: 'terminal' });
    expect(entries[0]!.clockedOutAt).not.toBeNull();
  });

  it('holds the clock-ins of someone still clocked in elsewhere; closing that entry in HQ replays them once', async () => {
    const server = await giveRole('Server');
    const other = await ok<{ id: string }>(
      cloud('POST', '/locations', {
        businessId: biz,
        name: 'Second site',
        timezone: 'America/New_York',
      }),
      201,
    );
    // Sam is still clocked in at the other site (a terminal there, in the cloud).
    const [left] = await owners.db
      .insert(schema.timeEntries)
      .values({
        orgId: ORG_A.ids.org,
        businessId: biz,
        locationId: other.id,
        membershipId: sam,
        jobRoleId: server,
        tradingDay: '2026-12-21',
        clockedInAt: new Date(Date.now() - 20 * 3_600_000),
        source: 'terminal',
      })
      .returning();

    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net, 50);
    const pos = await staffOn(r);
    const inHere = await ok<{ open: { entryId: string } }>(
      pos('POST', '/terminal/clock-in', { jobRoleId: server }),
      201,
    );
    await ok(pos('POST', '/terminal/clock-out', {}));
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 2 });
    const held = await ok<{ events: { id: string; type: string; reasonCode: string }[] }>(
      cloud('GET', `/sync-quarantine?locationId=${loc}`),
    );
    expect(held.events.map((e) => [e.type, e.reasonCode])).toEqual([
      ['time.clocked_in', 'ALREADY_CLOCKED_IN'],
      ['time.clocked_out', 'HELD_BEHIND'],
    ]);

    // Fixed in HQ (phase 6 slice 4): the forgotten entry is closed with a reason. That releases the held events: both
    // are replayed, in order, at once.
    const closed = await ok<{ change: { status: string }; released: unknown }>(
      cloud('POST', `/time-entries/${left!.id}/changes`, {
        kind: 'close',
        clockedOutAt: new Date(Date.now() - 12 * 3_600_000).toISOString(),
        reason: 'Forgot to clock out at the second site',
      }),
      201,
    );
    expect(closed).toMatchObject({
      change: { status: 'applied' },
      released: { replayed: 2, stillHeld: 0 },
    });
    const history = await ok<{
      events: { type: string; status: string; resolvedByName: string }[];
    }>(cloud('GET', `/sync-quarantine?locationId=${loc}&status=all`));
    expect(history.events.map((e) => [e.type, e.status, e.resolvedByName])).toEqual([
      ['time.clocked_in', 'replayed', ORG_A.ownerName],
      ['time.clocked_out', 'replayed', ORG_A.ownerName],
    ]);

    // Once: another edit releases nothing, the next sync holds nothing, and each entry is there once.
    const again = await ok<{ released: unknown }>(
      cloud('POST', `/time-entries/${left!.id}/changes`, {
        kind: 'correct',
        clockedOutAt: new Date(Date.now() - 11 * 3_600_000).toISOString(),
        reason: 'Stayed an hour longer',
      }),
      201,
    );
    expect(again.released).toEqual({ replayed: 0, stillHeld: 0 });
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });
    const { entries } = await cloudEntries();
    expect(entries.map((e) => e.id).sort()).toEqual([left!.id, inHere.open.entryId].sort());
    const here = entries.find((e) => e.id === inHere.open.entryId);
    expect(here).toMatchObject({ source: 'relay', locationId: loc });
    expect(here!.clockedOutAt).not.toBeNull();
  });
});

describe('stock deduction from Relay sales (phase 4 slice 5)', () => {
  /** Beef on the books (10 kg for $100 at the first count) and a burger that uses 150 g of it. */
  async function stockSetup() {
    const beef = await ok<{ id: string }>(
      cloud('POST', `/businesses/${biz}/stock-items`, {
        name: 'Beef',
        category: 'food',
        baseUnit: 'g',
      }),
      201,
    );
    const count = await ok<{ id: string }>(
      cloud('POST', `/locations/${loc}/stock-counts`, { kind: 'first' }),
      201,
    );
    await ok(
      cloud('PUT', `/stock-counts/${count.id}/lines`, {
        lines: [{ stockItemId: beef.id, countedMilli: 10_000_000, valueMinor: 10_000 }],
      }),
    );
    await ok(cloud('POST', `/stock-counts/${count.id}/post`));
    await recipe(beef.id, 150_000, '2026-01-01T00:00:00Z');
    return beef.id;
  }
  const recipe = (beef: string, qtyMilli: number, validFrom: string) =>
    ok(
      cloud('POST', `/businesses/${biz}/recipes`, {
        target: { kind: 'menu_item', id: burger },
        yieldMilli: 1_000,
        validFrom,
        lines: [{ stockItemId: beef, qtyMilli }],
      }),
      201,
    );
  const sales = async (beef: string) =>
    (
      await owners.db
        .select()
        .from(schema.stockMovements)
        .where(eq(schema.stockMovements.stockItemId, beef))
        .orderBy(asc(schema.stockMovements.occurredAt))
    )
      .filter((mv) => mv.kind === 'sale')
      .map((mv) => [mv.sourceId, mv.qtyMilli, mv.valueMinor, mv.occurredAt.toISOString()]);
  const reconcile = () => owners.db.transaction((tx) => reconcileStock(tx, biz));

  it('deducts an offline day once, with the recipe in force at each sale, through a lost answer and a dropped line', async () => {
    const beef = await stockSetup();
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net, 4);
    net.down = true;
    const pos = await staffOn(r);
    const first = await trade(pos); // two burgers each
    const second = await trade(pos);
    const m = money(r);
    const t0 = Date.now();
    const at = (minutesAgo: number) => new Date(t0 - minutesAgo * 60_000).toISOString();
    const shift = await m.openShift(at(60));
    await m.pay(first, at(30), shift.id);
    // during the outage HQ makes the burger bigger, from 20 minutes ago: the first sale keeps 150 g
    await recipe(beef, 200_000, at(20));
    await m.pay(second, at(10), shift.id);

    // back online: one answer lost (the cloud applied that batch), then a send that dies on the way
    net.down = false;
    net.loseAnswerOf = net.batches + 2;
    expect((await r.sync.tick()).cloud).toBe('down');
    net.failBeforeSend = 1;
    expect((await r.sync.tick()).cloud).toBe('down');
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });

    // each sale deducted once, at the tablet's time, with its own recipe; cost at $10/kg
    expect(await sales(beef)).toEqual([
      [first, -300_000, -300, at(30)],
      [second, -400_000, -400, at(10)],
    ]);
    const costs = await owners.db
      .select()
      .from(schema.journalEntries)
      .where(eq(schema.journalEntries.sourceType, 'stock_sale'));
    expect(costs.map((e) => e.sourceId).sort()).toEqual([first, second].sort());
    expect(await reconcile()).toEqual([]);
  });

  it('deducts the sales of a replaced Relay and of its replacement, each once', async () => {
    const beef = await stockSetup();
    const netA: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const a = await pairedRelay(netA, 50);
    const first = await trade(await staffOn(a));
    const mA = money(a);
    const shift = await mA.openShift(new Date().toISOString());
    await mA.pay(first, new Date().toISOString(), shift.id);

    // the old box goes offline before it synced the sale, and a new one takes its place
    netA.down = true;
    const netB: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const b = await unpairedRelay(netB);
    await ok(
      cloud('POST', `/locations/${loc}/relays`, { code: b.code, name: 'New PC', replace: true }),
      201,
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    netA.down = false;
    await a.sync.tick(); // its queue goes up (all from before the replacement), then it forgets the pairing
    expect((await b.r.pairing.tick()).status).toBe('paired');
    await vi.waitFor(() => expect(b.r.sync.upload).not.toBeNull());
    expect(await b.r.sync.tick()).toMatchObject({ cloud: 'ok' });

    const second = await trade(await staffOn(b.r));
    await money(b.r).pay(second, new Date().toISOString(), shift.id);
    expect(await b.r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });

    expect((await sales(beef)).map(([id, qty]) => [id, qty])).toEqual([
      [first, -300_000],
      [second, -300_000],
    ]);
    expect(await reconcile()).toEqual([]);
  });
});

describe('HTTPS on the venue network (plan §12)', () => {
  const HTTPS = { RELAY_HTTPS: 'on', RELAY_LAN_ADDRESS: '127.0.0.1' };

  /** GET over TLS to the Relay on 127.0.0.1, presenting `servername` and trusting only the test CA. */
  function tlsGet(port: number, servername: string, url: string) {
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      https
        .get(
          {
            host: '127.0.0.1',
            port,
            servername,
            ca: CA.cert,
            path: url,
            headers: { host: `${servername}:${port}` },
          },
          (res) => {
            let body = '';
            res.on('data', (c: Buffer) => (body += c.toString()));
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
          },
        )
        .on('error', reject);
    });
  }

  async function listen(r: { app: { listen: (o: object) => Promise<unknown>; server: unknown } }) {
    await r.app.listen({ host: '127.0.0.1', port: 0 });
    return (r.app.server as { address: () => AddressInfo }).address().port;
  }

  it('serves tablets over TLS with a certificate for its own name, also after an offline restart', async () => {
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net, 5, undefined, HTTPS);
    const identity = r.pairing.state.status === 'paired' ? r.pairing.state.identity : null;
    const label = `r${identity!.deviceId.replaceAll('-', '')}`;
    // The cloud check fetched a certificate for the Relay's public key (its private key never left it).
    const cert = r.tls.cert!;
    expect(cert.name).toBe(`*.${label}.venue.tably.test`);
    expect(cert.ca).toBe(CA.cert);
    const host = `127-0-0-1.${label}.venue.tably.test`;
    const status = await ok<RelayStatus>(r.app.inject({ method: 'GET', url: '/relay/status' }));
    expect(status.baseUrl).toBe(`https://${host}:4100`);
    expect(status.https).toEqual({ on: true, name: cert.name, notAfter: cert.notAfter });

    const port = await listen(r);
    const venue = await tlsGet(port, host, '/api/v1/venue');
    expect(venue.status).toBe(200);
    expect(JSON.parse(venue.body)).toMatchObject({ mode: 'relay' });
    // Tablet calls still need their device token, over TLS as before.
    expect((await tlsGet(port, host, '/api/v1/pos/menu')).status).toBe(401);
    // Another name does not match the certificate: the client refuses it.
    await expect(
      tlsGet(port, `127-0-0-1.rsomeoneelse.venue.tably.test`, '/health'),
    ).rejects.toThrow(/altnames|Hostname/);
    // Plain HTTP gets nothing on the TLS port.
    await expect(fetch(`http://127.0.0.1:${port}/api/v1/venue`)).rejects.toThrow();

    // Restart with the internet down: the key and certificate are in SQLite, so HTTPS works offline.
    await r.app.close();
    net.down = true;
    const again = await startRelay(relayDirs.get(r)!, net, 5, undefined, HTTPS);
    expect(again.tls.cert?.certificate).toBe(cert.certificate);
    const againPort = await listen(again);
    expect((await tlsGet(againPort, host, '/api/v1/venue')).status).toBe(200);
  });

  it('renews 30 days before the end, and forgets the certificate and key when revoked', async () => {
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net, 5, undefined, HTTPS);
    const first = r.tls.cert!;
    const pairing = await loadPairing(r.db);
    const signedBy = { keys: r.keys, credential: pairing!.credential };
    const cloudClient = new CloudClient('http://cloud.test', internet(net));
    // Well before the end: kept.
    expect(await r.tls.ensure(cloudClient, signedBy)).toBe(false);
    // 29 days before the end: a new certificate for the same name, served without a restart.
    const late = Date.parse(first.notAfter) - 29 * 86_400_000;
    expect(await r.tls.ensure(cloudClient, signedBy, late)).toBe(true);
    expect(r.tls.cert!.certificate).not.toBe(first.certificate);
    expect(r.tls.cert!.name).toBe(first.name);
    const port = await listen(r);
    const host = `127-0-0-1${first.name.slice(1)}`;
    expect((await tlsGet(port, host, '/health')).status).toBe(200);

    // Revoked in HQ: the Relay drops its certificate and makes a new key for the next pairing.
    const revoke = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/devices/${pairing!.identity.deviceId}`,
      headers: bearer(owner),
    });
    expect(revoke.statusCode, revoke.body).toBe(204);
    await r.sync.tick();
    expect(r.tls.cert).toBeNull();
    const status = await ok<RelayStatus>(r.app.inject({ method: 'GET', url: '/relay/status' }));
    expect(status.https.name).toBeNull();
  });

  it('refuses plain HTTP in production', () => {
    expect(() => loadRelayConfig({ NODE_ENV: 'production', RELAY_HTTPS: 'off' })).toThrow(
      /development only/,
    );
    expect(loadRelayConfig({ NODE_ENV: 'production' }).https).toBe(true);
    expect(loadRelayConfig({}).https).toBe(false);
  });
});

describe('automatic Relay updates', () => {
  const netUp = (): Net => ({ down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 });
  beforeEach(() => {
    for (const f of readdirSync(UPDATES)) rmSync(path.join(UPDATES, f), { force: true });
  });

  /** Publish a release in the cloud's RELAY_UPDATES_DIR, signed with `key` (as `pnpm ... release` does). */
  function publish(version: string, key: KeyObject) {
    const release = mkdtempSync(path.join(tmpdir(), 'tably-release-'));
    dirs.push(release);
    mkdirSync(path.join(release, 'relay'));
    mkdirSync(path.join(release, 'apps', 'terminal'), { recursive: true });
    writeFileSync(path.join(release, 'relay', 'main.js'), `console.log('Relay ${version}')`);
    writeFileSync(path.join(release, 'relay', 'update-key.pem'), publicPem(key));
    writeFileSync(path.join(release, 'apps', 'terminal', 'index.html'), '<!doctype html>');
    return makeRelease({ release, out: UPDATES, version, privateKey: key });
  }

  async function updatingRelay(key: KeyObject) {
    const updateDir = mkdtempSync(path.join(tmpdir(), 'tably-relay-updates-'));
    dirs.push(updateDir);
    const r = await pairedRelay(
      netUp(),
      5,
      undefined,
      {},
      {
        updates: { dir: updateDir, publicKey: createPublicKey(key), running: '' },
      },
    );
    return { r, updateDir };
  }

  it('downloads a signed release, waits for the drawer and the outbox, then installs it', async () => {
    const { privateKey: key } = generateKeyPairSync('ed25519');
    const { r, updateDir } = await updatingRelay(key);
    await ok(cloud('PUT', `/locations/${loc}/relay-pilot`, { pilot: true }));
    expect(r.updates.status.current).toBe(RELAY_VERSION);
    expect(await r.updates.check()).toBeNull();
    // Older than this Relay: not offered.
    publish('0.0.9', key);
    expect(await r.updates.check()).toBeNull();

    publish('9.0.0', key);
    expect(await r.updates.check()).toBe('9.0.0');
    expect(
      readFileSync(path.join(updateDir, 'versions', '9.0.0', 'relay', 'main.js'), 'utf8'),
    ).toContain('Relay 9.0.0');

    // Trading: a drawer is open and its change has not reached the cloud yet.
    const pos = await staffOn(r);
    const restart = vi.fn(async () => {});
    r.updates.onRestart = restart;
    const shift = await ok<{ id: string }>(
      pos('POST', `/locations/${loc}/shifts`, { openingFloatMinor: 10_000 }),
      201,
    );
    expect(await r.updates.tryInstall()).toBe('waiting');
    expect(r.updates.status.waitingFor).toEqual(['drawer', 'outbox']);
    await ok(pos('POST', `/shifts/${shift.id}/count`, { count: { '1': 10_000 } }));
    await ok(pos('POST', `/shifts/${shift.id}/close`, {}));
    expect(await r.updates.tryInstall()).toBe('waiting');
    expect(r.updates.status.waitingFor).toEqual(['outbox']);
    expect(restart).not.toHaveBeenCalled();

    // Synced: quiet, so it installs.
    await r.sync.tick();
    expect(await pendingSeqs(r)).toEqual([]);
    expect(await r.updates.tryInstall()).toBe('installed');
    expect(restart).toHaveBeenCalledWith('9.0.0');
    const state = readUpdateState(updateDir);
    expect(state).toMatchObject({ version: '9.0.0', previous: '', state: 'trial', failed: [] });
    expect(state.db).toBe(path.join(relayDirs.get(r)!, 'relay.sqlite'));

    // The backup is the database as it was: the closed drawer, nothing waiting.
    const backup = new DatabaseSync(state.backup, { readOnly: true });
    expect(backup.prepare('select status from live_shifts').all()).toEqual([{ status: 'closed' }]);
    expect(
      backup.prepare("select count(*) as n from outbox where status = 'pending'").get(),
    ).toEqual({
      n: 0,
    });
    backup.close();

    // Nothing may change after the backup: tablets are told to wait for the restart.
    const late = await pos('GET', `/locations/${loc}/shift`);
    expect(late.statusCode).toBe(503);
    expect(late.json()).toMatchObject({ error: { code: 'RELAY_UPDATING' } });
  });

  it('rolls out to pilot locations first, then everyone, never while paused, and HQ sees each Relay', async () => {
    const { privateKey: key } = generateKeyPairSync('ed25519');
    const { r } = await updatingRelay(key);
    publish('9.0.0', key);
    const here = (v: RelayRollout) => v.locations.find((l) => l.locationId === loc)!;

    // Not a pilot, and nothing released to everyone yet: not offered.
    expect(await r.updates.check()).toBeNull();
    await r.sync.tick();
    let view = await ok<RelayRollout>(cloud('GET', '/relay-rollout'));
    expect(view).toMatchObject({
      releases: [{ version: '9.0.0' }],
      everyoneVersion: null,
      paused: false,
      updatesConfigured: true,
      canManage: true,
    });
    expect(here(view)).toMatchObject({
      pilot: false,
      offered: null,
      state: 'up_to_date',
      relay: {
        relayName: 'Back office PC',
        software: { version: RELAY_VERSION, autoUpdates: true },
      },
    });

    // A pilot gets it at once.
    view = await ok<RelayRollout>(cloud('PUT', `/locations/${loc}/relay-pilot`, { pilot: true }));
    expect(here(view)).toMatchObject({ pilot: true, offered: '9.0.0', state: 'available' });

    // Paused: nobody does.
    view = await ok<RelayRollout>(cloud('PATCH', '/relay-rollout', { paused: true }));
    expect(view).toMatchObject({ paused: true, updatedByName: ORG_A.ownerName });
    expect(here(view)).toMatchObject({ offered: null, state: 'paused' });
    expect(await r.updates.check()).toBeNull();

    // Resumed, but no longer a pilot: waits until it is released to everyone.
    await ok(cloud('PATCH', '/relay-rollout', { paused: false }));
    await ok(cloud('PUT', `/locations/${loc}/relay-pilot`, { pilot: false }));
    expect(await r.updates.check()).toBeNull();
    const unknown = await cloud('PATCH', '/relay-rollout', { everyoneVersion: '9.9.9' });
    expect(unknown.statusCode).toBe(404);
    view = await ok<RelayRollout>(cloud('PATCH', '/relay-rollout', { everyoneVersion: '9.0.0' }));
    expect(view.everyoneVersion).toBe('9.0.0');
    expect(await r.updates.check()).toBe('9.0.0');

    // Downloaded: HQ sees it ready to install.
    await r.sync.tick();
    view = await ok<RelayRollout>(cloud('GET', '/relay-rollout'));
    expect(here(view)).toMatchObject({
      state: 'waiting',
      relay: { software: { staged: '9.0.0' } },
    });

    // Another organisation sees none of it.
    const other = await loginAs(ctx.app, ORG_B.ownerEmail);
    const theirs = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/relay-rollout',
      headers: bearer(other),
    });
    expect(theirs.json()).toMatchObject({ everyoneVersion: null, paused: false });
    expect(theirs.json().locations.map((l: { locationId: string }) => l.locationId)).toEqual([
      ORG_B.ids.location,
    ]);
  });

  it('refuses a release not signed with its key or not matching its hash, and never one that failed here', async () => {
    const { privateKey: key } = generateKeyPairSync('ed25519');
    const { privateKey: stranger } = generateKeyPairSync('ed25519');
    const { r, updateDir } = await updatingRelay(key);
    await ok(cloud('PUT', `/locations/${loc}/relay-pilot`, { pilot: true }));

    publish('9.0.0', stranger);
    await expect(r.updates.check()).rejects.toThrow(/signature is not valid/);
    expect(existsSync(path.join(updateDir, 'versions', '9.0.0'))).toBe(false);

    // The right key, but the bundle was changed after signing (same size).
    const changed = publish('9.0.1', key);
    const bytes = readFileSync(changed.bundle);
    bytes[bytes.length - 10]! ^= 0xff;
    writeFileSync(changed.bundle, bytes);
    await expect(r.updates.check()).rejects.toThrow(/size and SHA-256/);
    expect(r.updates.status.staged).toBeNull();

    // A version that failed its health check here (the wrapper rolled it back) is not taken again.
    publish('9.0.2', key);
    writeUpdateState(updateDir, {
      version: '',
      previous: '',
      state: 'ok',
      failed: ['9.0.2'],
      db: '',
      backup: '',
    });
    expect(await r.updates.check()).toBeNull();

    // The cloud's update routes need a signed Relay request.
    const unsigned = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/relay/update?current=0.1.0',
    });
    expect(unsigned.statusCode).toBe(401);
    const bundle = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/relay/updates/9.0.2/bundle',
    });
    expect(bundle.statusCode).toBe(401);
  });
});

describe('online orders at a Relay location (phase 7 slice 7)', () => {
  const SLUG = 'alpha-relay';
  let guestN = 0;
  const guest = (method: 'GET' | 'POST', url: string, payload?: unknown) =>
    ctx.app.inject({
      method,
      url: `/api/v1${url}`,
      payload: payload as never,
      remoteAddress: `198.51.100.${(guestN++ % 250) + 1}`,
    });
  const newNet = (): Net => ({ down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 });

  async function storefront() {
    await ok(
      cloud('PUT', `/locations/${loc}/storefront`, {
        slug: SLUG,
        displayName: 'Alpha Relay',
        contactPhone: '(212) 555-0100',
      }),
    );
    await ok(
      cloud('PUT', `/locations/${loc}/storefront/hours`, {
        weekly: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
          weekday,
          opensMinute: 0,
          closesMinute: 1440,
        })),
        closedDays: [],
      }),
    );
    await ok(cloud('POST', `/locations/${loc}/storefront/publish`, { published: true }));
    await ok(cloud('PUT', `/locations/${loc}/storefront/switches`, { pickupOrders: true }));
  }

  /** A guest's order of two burgers; its online order id and status token. */
  async function placeOrder(digits: string, email?: string) {
    const q = await guest('POST', `/public/storefronts/${SLUG}/quotes`, {
      lines: [{ menuItemId: burger, quantity: 2 }],
    });
    expect(q.statusCode, q.body).toBe(200);
    const res = await guest('POST', `/public/storefronts/${SLUG}/orders`, {
      idempotencyKey: newId(),
      humanToken: FAKE_HUMAN_TOKEN,
      lines: [{ menuItemId: burger, quantity: 2, note: 'no onions' }],
      pickupAt: q.json().pickupAt,
      name: 'Lucia',
      phone: `(212) 555-${digits}`,
      note: 'Ring the bell',
      ...(email ? { email } : {}),
    });
    expect(res.statusCode, res.body).toBe(201);
    const [row] = await owners.db
      .select()
      .from(schema.onlineOrders)
      .where(eq(schema.onlineOrders.guestPhone, `+1212555${digits}`));
    return { id: row!.id, token: res.json().token as string };
  }
  const onlineRow = async (id: string) =>
    (await owners.db.select().from(schema.onlineOrders).where(eq(schema.onlineOrders.id, id)))[0]!;
  const cloudOrders = () =>
    owners.db.select().from(schema.orders).where(eq(schema.orders.locationId, loc));
  const liveOrders = (r: Relay) => r.db.select().from(sqlite.liveOrders);

  it('on a PC that is paired again: one closed on the other PC stays closed, and is accepted no second time', async () => {
    const net = newNet();
    const a = await pairedRelay(net);
    await storefront();
    const gone = await placeOrder('0141');
    const kept = await placeOrder('0142');
    const pos = await staffOn(a);
    const accept = async (id: string) =>
      (await ok<{ order: Order }>(pos('POST', `/online-orders/${id}/accept`, {}))).order;
    const [goneOrder, keptOrder] = [await accept(gone.id), await accept(kept.id)];
    await a.sync.tick();
    const b = await replacedRelay(newNet());
    await ok(
      b.app.inject({
        method: 'POST',
        url: `/api/v1/online-orders/${gone.id}/not-collected`,
        headers: { ...bearer(await managerToken(b)), 'x-device-token': ORG_A.deviceToken },
        payload: { reason: 'Nobody came' },
      }),
    );
    await b.sync.tick();
    expect((await onlineRow(gone.id)).status).toBe('not_collected');

    net.cut = /\/relay\/compare$/;
    await pairedAgain(a, net);
    const again = await staffOn(a);
    const shut = await again('POST', `/online-orders/${gone.id}/not-collected`, {
      reason: 'Nobody came',
      approval: { membershipId: ORG_A.manager!.membershipId, pin: MANAGER_PIN },
    });
    expect([shut.statusCode, shut.json().error.code]).toEqual([409, 'BILL_NOT_COMPARED']);
    net.cut = undefined;
    await a.sync.tick();
    const { orders } = await ok<{ orders: { id: string; status: string; paid: boolean }[] }>(
      again('GET', `/locations/${loc}/online-orders`),
    );
    const shown = (id: string) => orders.find((o) => o.id === id);
    expect(shown(gone.id)?.status ?? 'not_collected').toBe('not_collected');
    expect(shown(kept.id)).toMatchObject({ status: 'accepted', paid: false });
    expect(await ok(again('GET', `/orders/${goneOrder.id}`))).toEqual(
      await ok(cloud('GET', `/orders/${goneOrder.id}`)),
    );
    const open = await ok<Order>(again('GET', `/orders/${keptOrder.id}`));
    expect(open).toMatchObject({ status: 'open', balanceMinor: keptOrder.totalMinor });
    await ok(
      again('POST', `/orders/${open.id}/payments`, {
        method: 'card',
        amountMinor: open.balanceMinor,
      }),
      201,
    );
    await a.sync.tick();
    expect(await cloudOrders()).toHaveLength(2);
    expect(await owners.db.select().from(schema.syncQuarantine)).toEqual([]);
  });

  it('arrives exactly once after a lost answer, and two tablets accepting at once make one order', async () => {
    const net = newNet();
    const r = await pairedRelay(net);
    await storefront();
    const { id, token } = await placeOrder('0140');
    const pos = await staffOn(r);
    const list = await ok<{ orders: { id: string; status: string }[] }>(
      pos('GET', `/locations/${loc}/online-orders`),
    );
    expect(list.orders.find((o) => o.id === id)?.status).toBe('pending');

    // The cloud takes the claim, but its answer is lost on the way back: nothing is made yet.
    net.loseAnswerFor = new RegExp(`/relay/online-orders/${id}/accept$`);
    const lost = await pos('POST', `/online-orders/${id}/accept`, {});
    expect(lost.statusCode).toBe(503);
    expect(lost.json().error.code).toBe('CLOUD_UNREACHABLE');
    net.loseAnswerFor = undefined;
    const claimed = await onlineRow(id);
    expect(claimed.status).toBe('accepted');
    expect(claimed.relayOrderId).not.toBeNull();
    expect(claimed.orderId).toBeNull();
    expect(await liveOrders(r)).toHaveLength(0);

    // Two tablets try again at once: the same claim, one order, with the claimed id.
    const [a, b] = await Promise.all([
      pos('POST', `/online-orders/${id}/accept`, {}),
      pos('POST', `/online-orders/${id}/accept`, {}),
    ]);
    expect(a.statusCode, a.body).toBe(200);
    expect(b.statusCode, b.body).toBe(200);
    expect(a.json().order.id).toBe(claimed.relayOrderId);
    expect(b.json().order.id).toBe(claimed.relayOrderId);
    const live = await liveOrders(r);
    expect(live).toHaveLength(1);
    const order = a.json().order;
    expect(order.type).toBe('takeaway');
    expect(order.lines.every((l: { status: string }) => l.status === 'sent')).toBe(true);
    // the price is the one the guest was quoted at checkout
    expect(order.totalMinor).toBe(claimed.totalMinor);
    expect(await r.db.select().from(sqlite.liveTickets)).toHaveLength(1);

    // It reaches the cloud once; the online order is linked to it; the guest sees its number.
    await r.sync.tick();
    await r.sync.tick();
    const inCloud = await cloudOrders();
    expect(inCloud.map((o) => o.id)).toEqual([claimed.relayOrderId]);
    expect((await onlineRow(id)).orderId).toBe(claimed.relayOrderId);
    const tickets = await owners.db
      .select()
      .from(schema.kitchenTickets)
      .where(eq(schema.kitchenTickets.orderId, claimed.relayOrderId!));
    expect(tickets).toHaveLength(1);
    const page = (await guest('GET', `/public/online-orders/${token}`)).json();
    expect(page).toMatchObject({ status: 'accepted', number: order.orderNumber, paid: false });

    // Paid at the till on the Relay: the cloud posts the sale once, as for any order.
    const paid = await pos('POST', `/orders/${order.id}/payments`, {
      method: 'card',
      amountMinor: order.totalMinor,
      reference: 'R1',
    });
    expect(paid.statusCode, paid.body).toBe(201);
    await r.sync.tick();
    const sales = await owners.db
      .select()
      .from(schema.journalEntries)
      .where(
        and(
          eq(schema.journalEntries.sourceType, 'order'),
          eq(schema.journalEntries.sourceId, order.id),
        ),
      );
    expect(sales).toHaveLength(1);
    expect((await guest('GET', `/public/online-orders/${token}`)).json().paid).toBe(true);
  });

  it('is not accepted while the drawer of an earlier day is open: the cloud is not even asked', async () => {
    const r = await pairedRelay(newNet());
    await storefront();
    const { id } = await placeOrder('0149');
    const pos = await staffOn(r);
    const shift = await ok<{ id: string }>(
      pos('POST', `/locations/${loc}/shifts`, { openingFloatMinor: 0 }),
      201,
    );
    await drawerFromYesterday(r);
    const no = await pos('POST', `/online-orders/${id}/accept`, {});
    expect([no.statusCode, no.json().error.code]).toEqual([409, 'OLD_SHIFT_OPEN']);
    expect(await onlineRow(id)).toMatchObject({ status: 'pending', relayOrderId: null });
    expect(await r.db.select().from(sqlite.liveOnlineOrders)).toEqual([]);
    await ok(pos('POST', `/shifts/${shift.id}/count`, { count: {} }));
    await ok(pos('POST', `/shifts/${shift.id}/close`, {}));
    expect((await pos('POST', `/online-orders/${id}/accept`, {})).statusCode).toBe(200);
  });

  it('arrives exactly once after a Relay restart in the middle of accepting', async () => {
    const net = newNet();
    const r = await pairedRelay(net);
    await storefront();
    const { id } = await placeOrder('0141');
    const pos = await staffOn(r);
    net.loseAnswerFor = new RegExp(`/relay/online-orders/${id}/accept$`);
    expect((await pos('POST', `/online-orders/${id}/accept`, {})).statusCode).toBe(503);
    net.loseAnswerFor = undefined;
    const claimed = await onlineRow(id);

    // The venue PC restarts before the order was made: on its first check with the cloud it finishes the claim.
    const dir = relayDirs.get(r)!;
    relays.splice(relays.indexOf(r), 1);
    await r.app.close();
    const again = await startRelay(dir, net);
    expect(await liveOrders(again)).toHaveLength(0);
    await again.sync.tick();
    const live = await liveOrders(again);
    expect(live.map((o) => o.id)).toEqual([claimed.relayOrderId]);
    await again.sync.tick();
    expect(await liveOrders(again)).toHaveLength(1);
    // A tablet accepting it now gets that order.
    const pos2 = await staffOn(again);
    const accepted = await ok<{ order: { id: string } }>(
      pos2('POST', `/online-orders/${id}/accept`, {}),
    );
    expect(accepted.order.id).toBe(claimed.relayOrderId);
    expect((await cloudOrders()).map((o) => o.id)).toEqual([claimed.relayOrderId]);
    expect((await onlineRow(id)).orderId).toBe(claimed.relayOrderId);
  });

  it('never accepts an order the guest was told has expired', async () => {
    const net = newNet();
    const r = await pairedRelay(net);
    await storefront();
    const { id, token } = await placeOrder('0142');
    const pos = await staffOn(r);

    // Staff tap Accept while the internet is down: nothing is made, the cloud never heard of it.
    net.down = true;
    const off = await pos('POST', `/online-orders/${id}/accept`, {});
    expect(off.statusCode).toBe(503);
    expect(off.json().error.code).toBe('CLOUD_UNREACHABLE');
    net.down = false;
    expect((await onlineRow(id)).status).toBe('pending');

    // Ten minutes pass: the cloud expires it, and the guest's page says so.
    await expireEveryOrg(owners.db, new Date(Date.now() + 11 * 60_000));
    expect((await guest('GET', `/public/online-orders/${token}`)).json().status).toBe('expired');

    // The claim left on the Relay is refused when it retries; a tablet accepting now is refused too.
    await r.sync.tick();
    expect(await r.db.select().from(sqlite.liveOnlineOrders)).toHaveLength(0);
    const late = await pos('POST', `/online-orders/${id}/accept`, {});
    expect(late.statusCode).toBe(409);
    expect(late.json().error.code).toBe('ONLINE_ORDER_EXPIRED');
    expect(await liveOrders(r)).toHaveLength(0);
    expect(await r.db.select().from(sqlite.liveOnlineOrders)).toHaveLength(0);
    const row = await onlineRow(id);
    expect(row).toMatchObject({ status: 'expired', relayOrderId: null, orderId: null });
    expect(await cloudOrders()).toHaveLength(0);
  });

  it('stops taking orders when the Relay has been out of reach too long, and says so', async () => {
    const net = newNet();
    await pairedRelay(net);
    await storefront();
    expect((await guest('GET', `/public/storefronts/${SLUG}`)).json()).toMatchObject({
      orderingOpen: true,
      closedReason: null,
    });
    // Unseen for more than 2 minutes (here: its last call made older).
    await owners.db
      .update(schema.devices)
      .set({ lastSeenAt: new Date(Date.now() - 3 * 60_000) })
      .where(and(eq(schema.devices.locationId, loc), eq(schema.devices.kind, 'relay')));
    expect((await guest('GET', `/public/storefronts/${SLUG}`)).json()).toMatchObject({
      orderingOpen: false,
      closedReason: 'offline',
    });
    const q = await guest('POST', `/public/storefronts/${SLUG}/quotes`, {
      lines: [{ menuItemId: burger, quantity: 1 }],
    });
    expect(q.statusCode).toBe(409);
    expect(q.json().error).toMatchObject({ code: 'LOCATION_OFFLINE' });
    expect(q.json().error.message).toMatch(/can't receive online orders right now/);
  });

  it('closes an order nobody collected on the Relay; the cloud logs the waste once and posts no sale', async () => {
    // Inventory is live: a recipe for the burger (one patty) and a posted first count of 10 patties for $20.
    const patty = await ok<{ id: string }>(
      cloud('POST', `/businesses/${biz}/stock-items`, {
        name: 'Patty',
        category: 'food',
        baseUnit: 'each',
      }),
      201,
    );
    await ok(
      cloud('POST', `/businesses/${biz}/recipes`, {
        target: { kind: 'menu_item', id: burger },
        yieldMilli: 1_000,
        validFrom: '2026-01-01T00:00:00Z',
        lines: [{ stockItemId: patty.id, qtyMilli: 1_000 }],
      }),
      201,
    );
    const count = await ok<{ id: string }>(
      cloud('POST', `/locations/${loc}/stock-counts`, { kind: 'first' }),
      201,
    );
    await ok(
      cloud('PUT', `/stock-counts/${count.id}/lines`, {
        lines: [{ stockItemId: patty.id, countedMilli: 10_000, valueMinor: 2_000 }],
      }),
    );
    await ok(cloud('POST', `/stock-counts/${count.id}/post`));

    const net = newNet();
    const r = await pairedRelay(net);
    await storefront();
    const { id, token } = await placeOrder('0143');
    const pos = await staffOn(r);
    const { order } = await ok<{ order: { id: string } }>(
      pos('POST', `/online-orders/${id}/accept`, {}),
    );
    // Staff need a manager's PIN to void food already made.
    const noPin = await pos('POST', `/online-orders/${id}/not-collected`, { reason: 'No show' });
    expect(noPin.statusCode).toBe(403);
    // Offline too: it is a change of the Relay's own order.
    net.down = true;
    const closed = await ok<{ onlineOrder: { status: string }; waste: unknown }>(
      pos('POST', `/online-orders/${id}/not-collected`, {
        reason: 'No show',
        approval: { membershipId: ORG_A.manager!.membershipId, pin: MANAGER_PIN },
      }),
    );
    expect(closed.onlineOrder.status).toBe('not_collected');
    expect(closed.waste).toBeNull();
    const [live] = await liveOrders(r);
    expect((live!.data as OrderState).status).toBe('void');
    net.down = false;

    await r.sync.tick();
    await r.sync.tick();
    const row = await onlineRow(id);
    expect(row).toMatchObject({ status: 'not_collected', closedReason: 'No show' });
    expect(row.closedApprovedByName).toBeTruthy();
    const [cloudOrder] = await owners.db
      .select()
      .from(schema.orders)
      .where(eq(schema.orders.id, order.id));
    expect(cloudOrder!.status).toBe('void');
    const waste = await owners.db
      .select()
      .from(schema.stockWaste)
      .where(eq(schema.stockWaste.locationId, loc));
    expect(waste).toHaveLength(1);
    expect(waste[0]).toMatchObject({ reason: 'not_collected', qtyMilli: 2_000, valueMinor: 400 });
    const sales = await owners.db
      .select()
      .from(schema.journalEntries)
      .where(eq(schema.journalEntries.sourceType, 'order'));
    expect(sales).toHaveLength(0);
    expect((await guest('GET', `/public/online-orders/${token}`)).json().status).toBe(
      'not_collected',
    );
  });

  it('a Relay that takes over knows whose they are, closes one nobody collected, and forgets the guest in time', async () => {
    const old = await pairedRelay(newNet());
    await storefront();
    const { code } = await ok<{ code: string }>(
      cloud('POST', '/devices/pairing-codes', { locationId: loc, kind: 'kds', name: 'Pass' }),
      201,
    );
    const { deviceToken } = await ok<{ deviceToken: string }>(
      ctx.app.inject({ method: 'POST', url: '/api/v1/devices/pair', payload: { code } }),
    );
    // One is still to be paid at pickup, one was paid and its food is not ready.
    const waits = await placeOrder('0161');
    const paid = await placeOrder('0162');
    const first = await staffOn(old);
    for (const { id } of [waits, paid]) await ok(first('POST', `/online-orders/${id}/accept`, {}));
    const orderOfPaid = (await onlineRow(paid.id)).relayOrderId!;
    await ok(
      first('POST', `/orders/${orderOfPaid}/payments`, {
        method: 'card',
        amountMinor: (await onlineRow(paid.id)).totalMinor,
      }),
      201,
    );
    for (let i = 0; i < 4; i++) await old.sync.tick();

    const r = await replacedRelay(newNet());
    const board = await ok<KitchenBoard>(
      r.app.inject({
        method: 'GET',
        url: '/api/v1/kds/board',
        headers: { 'x-device-token': deviceToken },
      }),
    );
    const hq = await ok<HqKitchenBoard>(cloud('GET', `/locations/${loc}/kitchen-board`));
    expect(hq.tickets.map((t) => t.online?.guestName)).toEqual(['Lucia', 'Lucia']);
    expect(board.tickets).toEqual(hq.tickets);

    const pos = await staffOn(r);
    const close = (id: string) =>
      pos('POST', `/online-orders/${id}/not-collected`, {
        reason: 'No show',
        approval: { membershipId: ORG_A.manager!.membershipId, pin: MANAGER_PIN },
      });
    expect((await close(paid.id)).json().error.code).toBe('ONLINE_ORDER_PAID');
    expect((await ok<{ onlineOrder: object }>(close(waits.id))).onlineOrder).toMatchObject({
      id: waits.id,
      status: 'not_collected',
      guestName: 'Lucia',
    });
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });
    expect((await onlineRow(waits.id)).status).toBe('not_collected');

    const kept = async () =>
      JSON.stringify([await liveOrders(r), await r.db.select().from(sqlite.liveOnlineOrders)]);
    expect(await kept()).toContain('Lucia');
    await r.online.forgetGuests(new Date(Date.now() + 91 * 86_400_000));
    expect(await kept()).not.toMatch(/Lucia|\+1212555|\(212\) 555|Ring the bell|no onions/);
  });

  it('e-mails the guest once a Relay accepts, with the number once its order has synced (slice 9)', async () => {
    const net = newNet();
    const r = await pairedRelay(net);
    await storefront();
    const { id } = await placeOrder('0146', 'relay.guest@example.test');
    const pos = await staffOn(r);
    const mailer = ctx.services.mailer as LogMailer;
    const before = mailer.sent.length;
    const accepted = await pos('POST', `/online-orders/${id}/accept`, {});
    expect(accepted.statusCode, accepted.body).toBe(200);
    // The Relay's claim reached the cloud; its order syncs first, then the job finds the mail.
    await r.sync.tick();
    await r.sync.tick();
    expect(await ctx.services.guestMail.everyOrg()).toEqual({ sent: 1, failed: 0 });
    const sent = mailer.sent.slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe('relay.guest@example.test');
    expect(sent[0]!.text).toContain(`#${accepted.json().order.orderNumber}`);
    expect(await ctx.services.guestMail.everyOrg()).toEqual({ sent: 0, failed: 0 });
  });

  it('refuses a Relay replaying an old claim with another order id: no second order (slice 9)', async () => {
    const net = newNet();
    const r = await pairedRelay(net);
    await storefront();
    const { id } = await placeOrder('0145');
    const pos = await staffOn(r);
    const accepted = await pos('POST', `/online-orders/${id}/accept`, {});
    expect(accepted.statusCode, accepted.body).toBe(200);
    const orderId = accepted.json().order.id as string;
    await r.sync.tick();
    expect((await onlineRow(id)).relayOrderId).toBe(orderId);

    // A claim comes back half done with a different POS order id (an old copy of the Relay's data, or a forged one).
    await r.db
      .update(sqlite.liveOnlineOrders)
      .set({ status: 'claiming', orderId: newId() })
      .where(eq(sqlite.liveOnlineOrders.id, id));
    expect(await r.online.recover()).toBe(0);
    // The cloud refuses it (ONLINE_ORDER_DECIDED) and keeps the first claim; the replay is dropped and makes nothing.
    expect(await r.db.select().from(sqlite.liveOnlineOrders)).toHaveLength(0);
    expect((await liveOrders(r)).map((o) => o.id)).toEqual([orderId]);
    await r.sync.tick();
    expect((await onlineRow(id)).relayOrderId).toBe(orderId);
    expect((await cloudOrders()).map((o) => o.id)).toEqual([orderId]);
  });

  it('forgets the guest after 90 days on the Relay and in the cloud, also from a late Relay event', async () => {
    const net = newNet();
    const r = await pairedRelay(net);
    await storefront();
    const { id } = await placeOrder('0144');
    const pos = await staffOn(r);
    const { order } = await ok<{ order: { id: string; totalMinor: number; note: string } }>(
      pos('POST', `/online-orders/${id}/accept`, {}),
    );
    expect(order.note).toContain('Lucia');
    await r.sync.tick();
    await r.sync.tick();

    // 91 days on, the cloud's job runs first: the online order and the POS order lose the guest's details.
    const later = new Date(Date.now() + 91 * 86_400_000);
    expect(await anonymiseEveryOrg(owners.db, later)).toEqual({ anonymised: 1 });
    const cloudNote = async () => {
      const [o] = await owners.db
        .select()
        .from(schema.orders)
        .where(eq(schema.orders.id, order.id));
      const lines = await owners.db
        .select()
        .from(schema.orderLines)
        .where(eq(schema.orderLines.orderId, order.id));
      return { note: o!.note, lineNotes: lines.map((l) => l.note) };
    };
    expect(await cloudNote()).toEqual({ note: 'Online order', lineNotes: [null] });

    // The Relay still has them, and pays the order: its event (the whole order) cannot bring them back.
    const paid = await pos('POST', `/orders/${order.id}/payments`, {
      method: 'card',
      amountMinor: order.totalMinor,
      reference: 'R2',
    });
    expect(paid.statusCode, paid.body).toBe(201);
    await r.sync.tick();
    expect(await cloudNote()).toEqual({ note: 'Online order', lineNotes: [null] });
    const [cloudOrder] = await owners.db
      .select()
      .from(schema.orders)
      .where(eq(schema.orders.id, order.id));
    expect(cloudOrder!.status).toBe('paid');

    // The Relay's own sweep: its claim row goes and its copy of the order no longer names the guest.
    expect(await r.online.forgetGuests(new Date(Date.now() + 89 * 86_400_000))).toBe(0);
    expect(await r.online.forgetGuests(later)).toBe(1);
    expect(await r.db.select().from(sqlite.liveOnlineOrders)).toHaveLength(0);
    const [live] = await liveOrders(r);
    const state = live!.data as OrderState;
    expect(state.note).toBe('Online order');
    expect(state.lines.map((l) => l.note)).toEqual([null]);
    expect(state.status).toBe('paid');
    expect(JSON.stringify(state)).not.toMatch(
      /Lucia|\+1212555|\(212\) 555|Ring the bell|no onions/,
    );
    // The sale stands, once.
    const sales = await owners.db
      .select()
      .from(schema.journalEntries)
      .where(
        and(
          eq(schema.journalEntries.sourceType, 'order'),
          eq(schema.journalEntries.sourceId, order.id),
        ),
      );
    expect(sales).toHaveLength(1);
  });

  it('removes the guest from quarantined events after 90 days; they still replay with the same amounts', async () => {
    const net = newNet();
    const r = await pairedRelay(net);
    await storefront();
    const { id } = await placeOrder('0145');
    const pos = await staffOn(r);
    const { order } = await ok<{ order: { id: string; totalMinor: number } }>(
      pos('POST', `/online-orders/${id}/accept`, {}),
    );
    await r.sync.tick();
    // Tips payable is gone from the chart: the payment (with a tip) cannot post and is set aside.
    const [tips] = await owners.db
      .delete(schema.accounts)
      .where(eq(schema.accounts.code, '2200'))
      .returning();
    const paid = await pos('POST', `/orders/${order.id}/payments`, {
      method: 'card',
      amountMinor: order.totalMinor,
      tipMinor: 300,
      reference: 'Q1',
    });
    expect(paid.statusCode, paid.body).toBe(201);
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', held: 1 });
    const held = () =>
      owners.db
        .select()
        .from(schema.syncQuarantine)
        .where(eq(schema.syncQuarantine.locationId, loc))
        .orderBy(asc(schema.syncQuarantine.seq));
    const before = await held();
    expect(JSON.stringify(before[0]!.payload)).toMatch(/Lucia/);
    expect(JSON.stringify(before[0]!.payload)).toMatch(/no onions/);

    // 91 days on: the online order and its quarantined event lose the guest's details, nothing else.
    expect(await anonymiseEveryOrg(owners.db, new Date(Date.now() + 91 * 86_400_000))).toEqual({
      anonymised: 1,
    });
    const after = await held();
    const guestless = (p: unknown) => {
      const copy = structuredClone(p) as { order: { note: unknown; lines: { note: unknown }[] } };
      copy.order.note = null;
      for (const l of copy.order.lines) l.note = null;
      return copy;
    };
    expect(after[0]!.payload).not.toEqual(before[0]!.payload);
    expect(guestless(after[0]!.payload)).toEqual(guestless(before[0]!.payload));
    expect(JSON.stringify(after[0]!.payload)).not.toMatch(
      /Lucia|\+1212555|\(212\) 555|Ring the bell|no onions/,
    );
    expect((after[0]!.payload as { order: { note: string } }).order.note).toBe('Online order');

    // An event of that order set aside later (held behind the first) keeps no guest details either.
    const refund = await pos('POST', `/orders/${order.id}/refunds`, {
      method: 'card',
      reason: 'Wrong order',
      approval: { membershipId: ORG_A.manager!.membershipId, pin: MANAGER_PIN },
    });
    expect(refund.statusCode, refund.body).toBe(201);
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', held: 2 });
    const both = await held();
    expect(both.map((e) => [e.type, e.reasonCode])).toEqual([
      ['payment.captured', 'LEDGER_NOT_READY'],
      ['refund.issued', 'HELD_BEHIND'],
    ]);
    expect(JSON.stringify(both[1]!.payload)).not.toMatch(
      /Lucia|\+1212555|\(212\) 555|Ring the bell|no onions/,
    );

    // Fixed and replayed: the sale and the refund post with their amounts, tip included.
    await owners.db.insert(schema.accounts).values(tips!);
    const done = await ok(cloud('POST', `/sync-quarantine/${both[0]!.id}/replay`));
    expect(done).toEqual({ replayed: 2, stillHeld: 0, error: null });
    const pays = await owners.db
      .select()
      .from(schema.payments)
      .where(eq(schema.payments.orderId, order.id))
      .orderBy(asc(schema.payments.createdAt));
    expect(pays.map((p) => [p.kind, p.amountMinor, p.tipMinor])).toEqual([
      ['payment', order.totalMinor, 300],
      ['refund', order.totalMinor, 0],
    ]);
    const [cloudOrder] = await owners.db
      .select()
      .from(schema.orders)
      .where(eq(schema.orders.id, order.id));
    expect(cloudOrder!.note).toBe('Online order');
    const sale = await owners.db
      .select()
      .from(schema.journalEntries)
      .where(eq(schema.journalEntries.sourceId, order.id));
    expect(sale.map((e) => e.sourceType)).toEqual(['order']);
  });
});

describe('deliveries at a Relay location (docs/kitchen-terminal-plan.md, part 4)', () => {
  const net = (): Net => ({ down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 });
  const to = { name: 'Lucia Bianchi', phone: '212 555 0100', address: '5 Bank Street' };
  const delivery = (over: object = {}) => ({
    id: newId(),
    locationId: loc,
    type: 'delivery',
    covers: 1,
    delivery: to,
    lines: [
      { id: newId(), menuItemId: burger, unitPriceMinor: 1_200, quantity: 1, note: 'For Lucia' },
    ],
    totalMinor: 1_306,
    ...over,
  });
  const inCloud = (id: string) => ok<Order>(cloud('GET', `/orders/${id}`));
  const card = { method: 'card', amountMinor: 1_306, reference: 'A1' };
  type Event = typeof sqlite.outbox.$inferSelect & { payload: { order: Record<string, unknown> } };
  /** The Relay's events that wait, each as `change` makes it. */
  async function rewrite(r: Relay, change: (order: Record<string, unknown>) => void) {
    const waiting = (await r.db
      .select()
      .from(sqlite.outbox)
      .where(eq(sqlite.outbox.status, 'pending'))) as Event[];
    for (const e of waiting) {
      if (!e.payload.order) continue;
      change(e.payload.order);
      await r.db
        .update(sqlite.outbox)
        .set({ payload: e.payload })
        .where(eq(sqlite.outbox.id, e.id));
    }
    return waiting.length;
  }

  it('is taken, corrected and paid without the internet, and is one delivery in the cloud', async () => {
    const line = net();
    const r = await pairedRelay(line);
    const pos = await staffOn(r);
    line.down = true;
    const body = delivery();
    const order = await ok<Order>(pos('POST', '/orders/place', body), 201);
    const moved = { ...to, address: '7 Bank Street' };
    await ok(pos('PATCH', `/orders/${body.id}`, { version: order.version, delivery: moved }));
    await ok(pos('POST', `/orders/${body.id}/payments`, card), 201);
    line.down = false;
    line.loseAnswerOf = line.batches + 1;
    expect((await r.sync.tick()).cloud).toBe('down');
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });
    expect(await inCloud(body.id)).toMatchObject({
      type: 'delivery',
      tableId: null,
      status: 'paid',
      delivery: moved,
      totalMinor: 1_306,
    });
    const day = (await cloudState()).orders[0]!.tradingDay;
    const report = await ok<{ sections: { kind: string; netMinor: number }[] }>(
      cloud('GET', `/businesses/${biz}/sales-sections?from=${day}&to=${day}`),
    );
    expect(report.sections).toMatchObject([{ kind: 'delivery', netMinor: 1_200 }]);
  });

  it('an event that says nothing about where it goes leaves it, and an open one is taken over', async () => {
    const terminal = await cloudTerminal();
    const body = delivery();
    await ok(terminal('POST', '/orders/place', body), 201);
    const r = await pairedRelay(net());
    const pos = await staffOn(r);
    const there = await ok<Order>(pos('GET', `/orders/${body.id}`));
    expect(there).toMatchObject({ type: 'delivery', delivery: to, status: 'open' });
    await ok(pos('POST', `/orders/${body.id}/payments`, card), 201);
    // What a Relay from before would send: it does not know the field.
    expect(await rewrite(r, (o) => delete o.delivery)).toBeGreaterThan(0);
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', held: 0 });
    expect(await inCloud(body.id)).toMatchObject({ status: 'paid', delivery: to });
  });

  it('a Relay that was away for 90 days brings the sale, and no longer who it was for', async () => {
    const line = net();
    const r = await pairedRelay(line);
    const pos = await staffOn(r);
    line.down = true;
    const body = delivery();
    await ok(pos('POST', '/orders/place', body), 201);
    await ok(pos('POST', `/orders/${body.id}/payments`, card), 201);
    const openedAt = new Date(Date.now() - 91 * 86_400_000).toISOString();
    await rewrite(r, (o) => Object.assign(o, { openedAt }));
    line.down = false;
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', held: 0 });
    expect(await inCloud(body.id)).toMatchObject({
      type: 'delivery',
      status: 'paid',
      totalMinor: 1_306,
      delivery: null,
      note: null,
      lines: [{ quantity: 1, note: null }],
    });
  });

  it('one set aside keeps no details past their time, and replays with the same amounts', async () => {
    const r = await pairedRelay(net());
    const pos = await staffOn(r);
    const body = delivery();
    await ok(pos('POST', '/orders/place', body), 201);
    await r.sync.tick();
    const [tips] = await owners.db
      .delete(schema.accounts)
      .where(eq(schema.accounts.code, '2200'))
      .returning();
    await ok(pos('POST', `/orders/${body.id}/payments`, { ...card, tipMinor: 300 }), 201);
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', held: 1 });
    const held = async () => (await owners.db.select().from(schema.syncQuarantine))[0]!;
    expect(JSON.stringify((await held()).payload)).toMatch(/Lucia.*Bank Street|Bank Street.*Lucia/);
    const later = new Date(Date.now() + 91 * 86_400_000);
    expect(await anonymiseEveryOrg(owners.db, later)).toEqual({ anonymised: 1 });
    const { id, payload } = await held();
    expect(JSON.stringify(payload)).not.toMatch(/Lucia|Bank Street|212 555/);
    await owners.db.insert(schema.accounts).values(tips!);
    expect(await ok(cloud('POST', `/sync-quarantine/${id}/replay`))).toEqual({
      replayed: 1,
      stillHeld: 0,
      error: null,
    });
    expect(await inCloud(body.id)).toMatchObject({
      status: 'paid',
      delivery: null,
      payments: [{ amountMinor: 1_306, tipMinor: 300 }],
    });
  });
});

describe('tables and availability changed in HQ at a Relay location', () => {
  const net = (): Net => ({ down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 });
  type Floor = { tables: { id: string; name: string; order: { id: string } | null }[] };

  const setup = async () => {
    const line = net();
    const table = await ok<{ id: string }>(
      cloud('POST', `/locations/${loc}/tables`, { name: 'T1', area: 'Main' }),
      201,
    );
    const { code } = await ok<{ code: string }>(
      cloud('POST', '/devices/pairing-codes', { locationId: loc, kind: 'kds', name: 'Pass' }),
      201,
    );
    const { deviceToken } = await ok<{ deviceToken: string }>(
      ctx.app.inject({ method: 'POST', url: '/api/v1/devices/pair', payload: { code } }),
    );
    const r = await pairedRelay(line);
    const pos = await staffOn(r);
    /** The kitchen screen on the Relay marks the burger. */
    const kitchen = (isAvailable: boolean) =>
      ok(
        r.app.inject({
          method: 'PUT',
          url: `/api/v1/kds/items/${burger}/availability`,
          headers: { 'x-device-token': deviceToken },
          payload: { isAvailable },
        }),
      );
    const hq = (isAvailable: boolean) =>
      ok(cloud('PUT', `/locations/${loc}/items/${burger}/availability`, { isAvailable }));
    const sellable = (menu: { categories: { items: { id: string }[] }[] }) =>
      menu.categories.some((c) => c.items.some((i) => i.id === burger));
    return {
      r,
      line,
      pos,
      table,
      kitchen,
      hq,
      onRelay: async () => sellable(await ok(pos('GET', `/locations/${loc}/menu`))),
      inHq: async () => {
        const res = await ok<{ items: { id: string; isAvailable: boolean }[] }>(
          cloud('GET', `/locations/${loc}/item-availability`),
        );
        return res.items.find((i) => i.id === burger)!.isAvailable;
      },
      floor: async () => (await ok<Floor>(pos('GET', `/locations/${loc}/floor`))).tables,
    };
  };
  const later = () => new Promise((done) => setTimeout(done, 15));

  it('an item sold out in HQ while the Relay was offline is sold out there once it is back', async () => {
    const v = await setup();
    v.line.down = true;
    await v.hq(false);
    await v.r.sync.tick();
    expect(await v.onRelay()).toBe(true);
    v.line.down = false;
    await v.r.sync.tick();
    expect(await v.onRelay()).toBe(false);
    await v.hq(true);
    await v.r.sync.tick();
    expect(await v.onRelay()).toBe(true);
  });

  it('HQ can bring back what the kitchen sold out on the Relay', async () => {
    const v = await setup();
    await v.kitchen(false);
    expect(await v.onRelay()).toBe(false);
    await v.r.sync.tick();
    expect(await v.inHq()).toBe(false);
    // Confirmed, and still sold out on the Relay from the HQ copy.
    await v.r.sync.tick();
    expect(await v.onRelay()).toBe(false);
    await later();
    await v.hq(true);
    await v.r.sync.tick();
    expect(await v.onRelay()).toBe(true);
    expect(await v.inHq()).toBe(true);
  });

  it('after an outage the later change wins, whichever side made it', async () => {
    const v = await setup();
    // The kitchen first, then HQ: the kitchen's change arrives late and does not undo HQ's.
    v.line.down = true;
    await v.kitchen(false);
    await later();
    await v.hq(true);
    v.line.down = false;
    await v.r.sync.tick();
    await v.r.sync.tick();
    expect([await v.inHq(), await v.onRelay()]).toEqual([true, true]);
    // HQ first, then the kitchen.
    v.line.down = true;
    await v.hq(true);
    await later();
    await v.kitchen(false);
    v.line.down = false;
    await v.r.sync.tick();
    await v.r.sync.tick();
    expect([await v.inHq(), await v.onRelay()]).toEqual([false, false]);
  });

  it("a kitchen change is not dropped for the Relay's slow clock", async () => {
    const v = await setup();
    await v.hq(true);
    vi.stubGlobal('Date', RelayDate);
    try {
      relayClock.offsetMs = -3 * 60_000;
      await v.kitchen(false);
      await v.r.sync.tick();
    } finally {
      relayClock.offsetMs = 0;
      vi.unstubAllGlobals();
    }
    expect(await v.inHq()).toBe(false);
  });

  it('a table removed in HQ stays on the Relay until its bill there is closed', async () => {
    const v = await setup();
    v.line.down = true;
    const seat = { locationId: loc, type: 'dine_in', tableId: v.table.id, covers: 2 };
    const order = await ok<{ id: string; version: number }>(v.pos('POST', '/orders', seat), 201);
    // HQ has not heard of the order.
    await ok(cloud('PATCH', `/tables/${v.table.id}`, { area: 'Patio' }));
    await ok(cloud('PATCH', `/tables/${v.table.id}`, { isActive: false }));
    await ok(cloud('POST', `/locations/${loc}/tables`, { name: 'T1', area: 'Patio' }), 201);
    v.line.down = false;
    await v.r.sync.tick();
    const during = await v.floor();
    expect(during).toHaveLength(2);
    expect(during.find((t) => t.id === v.table.id)?.order?.id).toBe(order.id);
    // The cloud took the order all the same, and shows its table too.
    const { orders } = await cloudState();
    expect(orders).toMatchObject([{ id: order.id, tableId: v.table.id, status: 'open' }]);
    // In the area the table was in when the order was made, not the one HQ gave it since.
    expect(orders[0]!.tableArea).toBe('Main');
    const terminal = await cloudTerminal();
    const inCloud = await ok<Floor>(terminal('GET', `/locations/${loc}/floor`));
    expect(inCloud.tables.map((t) => t.id)).toContain(v.table.id);
    const held = await owners.db.select().from(schema.syncQuarantine);
    expect(held).toEqual([]);

    await ok(v.pos('POST', `/orders/${order.id}/cancel`, { version: order.version }));
    expect((await v.floor()).map((t) => t.id)).not.toContain(v.table.id);
    expect((await v.pos('POST', '/orders', seat)).statusCode).toBe(404);
  });

  it('how an area is drawn comes down with the tables, and is there when the internet is not', async () => {
    const v = await setup();
    const rooms = async () =>
      (await ok<{ rooms: object[] }>(v.pos('GET', `/locations/${loc}/floor`))).rooms;
    expect(await rooms()).toEqual([]);
    const bar = { area: 'Main', background: 'bar', description: 'Counter seating' };
    await ok(cloud('PUT', `/locations/${loc}/areas/room`, bar));
    await v.r.sync.tick();
    expect(await rooms()).toEqual([bar]);
    v.line.down = true;
    await ok(cloud('PUT', `/locations/${loc}/areas/room`, { ...bar, background: 'garden' }));
    expect(await rooms()).toEqual([bar]);
  });

  it('a whole order placed on the Relay without internet is one order, one set of tickets and one sale', async () => {
    const list = `/businesses/${biz}/discounts`;
    const discount = await ok<{ id: string }>(
      cloud('POST', list, { name: 'Regular guest', kind: 'percent', value: 100_000 }),
      201,
    );
    const v = await setup();
    const pos = await staffOn(v.r);
    const menu = await ok<PosMenu>(pos('GET', `/locations/${loc}/menu`));
    const item = menu.categories.flatMap((c) => c.items).find((i) => i.id === burger)!;
    v.line.down = true;
    const body = {
      id: newId(),
      locationId: loc,
      type: 'dine_in',
      tableId: v.table.id,
      covers: 2,
      lines: [
        {
          id: newId(),
          menuItemId: burger,
          unitPriceMinor: item.priceMinor,
          quantity: 3,
          note: 'No onions',
        },
      ],
      discount: { discountId: discount.id, kind: 'percent', value: 100_000 },
    };
    // The tablet's total, by the shared rules; a cent beside it and nothing is placed.
    expect(item.priceMinor).toBe(1_200);
    const totalMinor = 3_240 + 288; // 3 x $12.00 less 10%, and 8.875% of $32.40 is $2.8755
    const no = await pos('POST', '/orders/place', { ...body, totalMinor: totalMinor + 1 });
    expect([no.statusCode, no.json().error.code]).toEqual([409, 'MENU_CHANGED']);
    const order = await ok<Order>(pos('POST', '/orders/place', { ...body, totalMinor }), 201);
    expect(order.totalMinor).toBe(totalMinor);
    expect(await ok<Order>(pos('POST', '/orders/place', { ...body, totalMinor }))).toEqual(order);
    await ok(
      pos('POST', `/orders/${body.id}/payments`, { method: 'card', amountMinor: totalMinor }),
      201,
    );

    v.line.down = false;
    v.line.loseAnswerOf = v.line.batches + 1;
    expect((await v.r.sync.tick()).cloud).toBe('down');
    expect(await v.r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });
    const there = await ok<Order>(cloud('GET', `/orders/${body.id}`));
    expect(there).toMatchObject({
      status: 'paid',
      orderNumber: order.orderNumber,
      openedAt: order.openedAt,
      covers: 2,
      tableId: v.table.id,
      discountMinor: order.discountMinor,
      totalMinor,
      lines: [{ id: body.lines[0]!.id, quantity: 3, note: 'No onions', sentAt: order.openedAt }],
    });
    const { orders, tickets } = await cloudState();
    expect(orders).toHaveLength(1);
    expect(tickets).toHaveLength(1);
    const entries = await owners.db
      .select({ source: schema.journalEntries.sourceType })
      .from(schema.journalEntries)
      .where(eq(schema.journalEntries.sourceId, body.id));
    expect(entries).toEqual([{ source: 'order' }]);
  });

  it('a requested bill reaches HQ at the time the guests asked; HQ only looks at the floor', async () => {
    const v = await setup();
    const seat = { locationId: loc, type: 'dine_in', tableId: v.table.id, covers: 2 };
    const order = await ok<{ id: string }>(v.pos('POST', '/orders', seat), 201);
    const line = { menuItemId: burger, course: 1 };
    await ok(v.pos('POST', `/orders/${order.id}/lines`, line), 201);
    await ok(v.pos('POST', `/orders/${order.id}/send`, {}));
    v.line.down = true;
    const asked = await ok<{ billRequestedAt: string }>(
      v.pos('PATCH', `/orders/${order.id}`, { billRequested: true }),
    );
    expect((await v.floor())[0]!.order).toMatchObject({ billRequestedAt: asked.billRequestedAt });
    const live = async () =>
      await ok<{ link: string; tables: { id: string; order: object | null }[] }>(
        cloud('GET', `/locations/${loc}/live-floor`),
      );
    expect((await live()).tables).toMatchObject([{ order: null }]);
    v.line.down = false;
    await v.r.sync.tick();
    expect(await live()).toMatchObject({
      link: 'relay',
      tables: [
        {
          order: {
            id: order.id,
            billRequestedAt: asked.billRequestedAt,
            lines: [{ name: 'Burger', stage: 'cooking' }],
          },
        },
      ],
    });
    const other = await ok<{ id: string }>(
      cloud('POST', `/locations/${loc}/tables`, { name: 'T2', area: 'Main' }),
      201,
    );
    const move = await cloud('POST', `/orders/${order.id}/move`, { tableId: other.id });
    expect([move.statusCode, move.json().error.code]).toEqual([409, 'RELAY_OWNED']);

    // Something more is ordered: the bill is no longer asked for, there and here.
    await ok(v.pos('POST', `/orders/${order.id}/lines`, line), 201);
    await v.r.sync.tick();
    const again = (await live()).tables.find((t) => t.id === v.table.id);
    expect(again?.order).toMatchObject({ billRequestedAt: null });
  });

  it('prices, tax and availability changed in bulk reach the Relay together', async () => {
    const v = await setup();
    const { items } = await ok<{ items: { taxCategoryId: string }[] }>(
      cloud('GET', `/businesses/${biz}/menu`),
    );
    const none = await ok<{ id: string }>(
      cloud('POST', `/businesses/${biz}/tax-categories`, { name: 'No tax', ratePpm: 0 }),
      201,
    );
    const bulk = (change: object) =>
      ok(
        cloud('PATCH', `/businesses/${biz}/menu-items/bulk`, {
          items: [{ itemId: burger, ...change }],
        }),
      );
    await bulk({
      basePriceMinor: { from: 1200, to: 1300 },
      taxCategoryId: { from: items[0]!.taxCategoryId, to: none.id },
      locations: [{ locationId: loc, priceMinor: { from: null, to: 1450 } }],
    });
    await v.r.sync.tick();
    type Menu = { categories: { items: { priceMinor: number; taxCategoryId: string }[] }[] };
    const menu = await ok<Menu>(v.pos('GET', `/locations/${loc}/menu`));
    expect(menu.categories[0]!.items).toMatchObject([{ priceMinor: 1450, taxCategoryId: none.id }]);
    await bulk({ locations: [{ locationId: loc, isAvailable: { from: true, to: false } }] });
    await v.r.sync.tick();
    expect(await v.onRelay()).toBe(false);
  });

  it('keeps an order a tablet took offline on a table HQ removed meanwhile', async () => {
    const v = await setup();
    await ok(cloud('PATCH', `/tables/${v.table.id}`, { isActive: false }));
    await v.r.sync.tick();
    const signIn = await v.r.app.inject({
      method: 'POST',
      url: '/api/v1/auth/pin-login',
      headers: { 'x-device-token': ORG_A.deviceToken },
      payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
    });
    const now = new Date().toISOString();
    const queued = await v.r.app.inject({
      method: 'POST',
      url: '/api/v1/orders',
      headers: {
        ...bearer(signIn.json().accessToken),
        'x-device-token': ORG_A.deviceToken,
        'x-occurred-at': now,
        'x-tablet-time': now,
      },
      payload: { locationId: loc, type: 'dine_in', tableId: v.table.id, covers: 2, id: newId() },
    });
    expect(queued.statusCode, queued.body).toBe(201);
    expect((await v.floor()).map((t) => t.id)).toContain(v.table.id);
  });
});

describe('printers and pictures set up in HQ at a Relay location', () => {
  const net = (): Net => ({ down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 });

  /** A network printer on the LAN: keeps what each connection printed, and says its paper is fine. */
  async function printer() {
    const printed: Buffer[] = [];
    const server = createServer((socket) => {
      const parts: Buffer[] = [];
      socket.on('data', (d: Buffer) => {
        if (d.length === 3 && d[0] === 0x10) socket.write(Buffer.from([0x12]));
        else parts.push(d);
      });
      socket.on('end', () => {
        if (parts.length) printed.push(Buffer.concat(parts));
        socket.end();
      });
      socket.on('error', () => undefined);
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    printers.push(server);
    return { port: (server.address() as AddressInfo).port, printed };
  }
  const printers: ReturnType<typeof createServer>[] = [];
  afterEach(async () => {
    for (const s of printers.splice(0)) await new Promise((done) => s.close(done));
  });

  const here = async () =>
    (await ok<HqPrinters>(cloud('GET', '/printers'))).locations.find((l) => l.locationId === loc)!;
  const front = (port: number, more: object = {}) => ({
    name: 'Front bar',
    host: '127.0.0.1',
    port,
    columns: 48,
    receipts: true,
    stationIds: ['none'],
    ...more,
  });
  const ask = (method: 'POST' | 'PUT' | 'DELETE', path: string, body?: object) =>
    ok<{ commandId: string; printerId: string }>(
      cloud(method, `/locations/${loc}/printers${path}`, body),
      202,
    );
  const picture = async (width: number, height: number) => ({
    photo: (
      await sharp({ create: { width, height, channels: 3, background: '#000000' } })
        .png()
        .toBuffer()
    ).toString('base64'),
  });

  it('adds a printer from HQ, prints a test page once, and says how it ended', async () => {
    const refused = await cloud('POST', `/locations/${loc}/printers`, front(9100));
    expect(refused.json().error.code).toBe('NO_RELAY');
    const line = net();
    const r = await pairedRelay(line);
    const p = await printer();
    const added = await ask('POST', '', front(p.port));
    expect((await here()).commands).toMatchObject([{ kind: 'save', status: 'waiting' }]);
    await r.sync.tick(); // collects it and sets the printer up
    expect(r.sync.nextDelayMs()).toBeLessThanOrEqual(2_000); // someone is watching: report soon
    await r.sync.tick(); // says so
    expect(await here()).toMatchObject({
      relay: { online: true, manageable: true },
      printers: [{ id: added.printerId, name: 'Front bar', receipts: true }],
      commands: [{ id: added.commandId, status: 'done' }],
    });

    // The answer that carries the test page is lost, then the result's: still one page.
    const test = await ask('POST', `/${added.printerId}/test`);
    line.loseAnswerOf = line.batches + 1;
    await r.sync.tick();
    await r.sync.tick();
    await vi.waitFor(() => expect(p.printed).toHaveLength(1));
    await r.printing.idle();
    line.loseAnswerOf = line.batches + 1;
    await r.sync.tick();
    await r.sync.tick();
    await r.sync.tick();
    await r.printing.idle();
    expect(p.printed).toHaveLength(1);
    expect(p.printed[0]!.toString('latin1')).toContain('Test print');
    expect((await here()).commands[0]).toMatchObject({
      id: test.commandId,
      kind: 'test',
      status: 'done',
      requestedByName: 'Alice Alpha',
    });

    // Changed and removed the same way.
    await ask('PUT', `/${added.printerId}`, front(p.port, { name: 'Back bar', columns: 32 }));
    await r.sync.tick();
    await r.sync.tick();
    expect((await here()).printers).toMatchObject([{ name: 'Back bar', columns: 32 }]);
    await ask('DELETE', `/${added.printerId}`);
    await r.sync.tick();
    await r.sync.tick();
    expect((await here()).printers).toEqual([]);
    expect(
      (await cloud('POST', `/locations/${loc}/printers/${added.printerId}/test`)).statusCode,
    ).toBe(404);
  });

  /** The till at a Relay with a kitchen printer that is on, and a burger sent on an order. */
  async function burgerAt(line: Net) {
    const r = await pairedRelay(line);
    const p = await printer();
    await ask('POST', '', front(p.port, { name: 'Kitchen printer', receipts: false }));
    await r.sync.tick();
    const pos = await staffOn(r);
    const order = await ok<{ id: string; orderNumber: number }>(
      pos('POST', '/orders', { locationId: loc, type: 'takeaway', covers: 1 }),
      201,
    );
    await ok(pos('POST', `/orders/${order.id}/lines`, { menuItemId: burger }), 201);
    const { ticketIds } = await ok<{ ticketIds: string[] }>(
      pos('POST', `/orders/${order.id}/send`, {}),
    );
    await r.printing.idle();
    const again = (on = pos, reason = 'Ticket lost') =>
      ok(on('POST', `/orders/${order.id}/tickets/${ticketIds[0]}/reprint`, { reason }));
    return { r, p, pos, order, ticketId: ticketIds[0]!, again };
  }
  const listed = async () => {
    const [day] = (
      await owners.db.execute<{ d: string }>(
        sql`select (now() at time zone 'utc')::date::text as d`,
      )
    ).rows;
    const around = (n: number) =>
      new Date(Date.parse(day!.d) + n * 86_400_000).toISOString().slice(0, 10);
    return ok<KitchenReprintsReport>(
      cloud('GET', `/businesses/${biz}/kitchen-reprints?from=${around(-1)}&to=${around(1)}`),
    );
  };

  it('a kitchen ticket printed again offline is one line in HQ later, and moves no money or stock', async () => {
    const line = net();
    const s = await burgerAt(line);
    await s.r.sync.tick();
    const counts = async () =>
      (
        await owners.db.execute(sql`select (select count(*) from journal_entries) as entries,
          (select count(*) from stock_movements) as moves, (select count(*) from order_lines) as lines,
          (select count(*) from kitchen_tickets) as tickets, (select sum(quantity * unit_price_minor) from order_lines) as total,
          (select sum(version) from orders) as versions`)
      ).rows[0];
    const before = await counts();
    line.down = true;
    await s.again();
    await s.r.printing.idle();
    expect(s.p.printed).toHaveLength(2);
    expect(s.p.printed[1]!.toString('latin1')).toContain('REPRINT');
    await s.r.sync.tick();
    expect((await listed()).rows).toEqual([]);
    // The PC restarts between the paper and the sync; then the first answer is lost.
    const dir = relayDirs.get(s.r)!;
    await s.r.app.close();
    relays.splice(relays.indexOf(s.r), 1);
    const back = await startRelay(dir, line);
    line.down = false;
    line.loseAnswerOf = line.batches + 1;
    await back.sync.tick();
    await back.sync.tick();
    await back.sync.tick();
    const report = await listed();
    expect(report).toMatchObject({
      tickets: 1,
      printed: 1,
      hadPrinted: 1,
      late: 0,
      byPerson: [{ hadPrinted: 1, late: 0 }],
      rows: [
        {
          orderId: s.order.id,
          orderNumber: s.order.orderNumber,
          tableName: null,
          items: '1 × Burger',
          reason: 'Ticket lost',
          hadNotPrinted: false,
          source: 'till',
          orderMissing: false,
        },
      ],
      noRelay: [],
      oldRelay: [],
    });
    expect(report.rows[0]!.byName).toBeTruthy();
    expect(report.rows[0]!.tabletName).toBeTruthy();
    expect(await counts()).toEqual(before);
    // Neither changed nor deleted, whoever asks.
    for (const q of ['update kitchen_reprints set reason = null', 'delete from kitchen_reprints'])
      await expect(owners.db.execute(sql.raw(q))).rejects.toThrow();
  });

  it('a cloud that does not know reprints yet sets the event aside, holds nothing back, and takes it later', async () => {
    const line = net();
    const s = await burgerAt(line);
    await s.r.sync.tick();
    await s.again();
    // What an older API does with a type it does not know.
    const known = 'ticket.reprinted';
    const [event] = await s.r.db.select().from(sqlite.outbox).where(eq(sqlite.outbox.kind, known));
    await s.r.db
      .update(sqlite.outbox)
      .set({
        kind: 'ticket.unknown',
        payload: { ...(event!.payload as object), type: 'ticket.unknown' },
      })
      .where(eq(sqlite.outbox.id, event!.id));
    await ok(s.pos('POST', `/orders/${s.order.id}/lines`, { menuItemId: burger }), 201);
    await s.r.sync.tick();
    const held = await ok<{ events: { id: string; reasonCode: string }[] }>(
      cloud('GET', '/sync-quarantine'),
    );
    expect(held.events).toMatchObject([{ reasonCode: 'INVALID_EVENT' }]);
    const lines = await owners.db.select().from(schema.orderLines);
    expect(lines).toHaveLength(2);
    expect((await listed()).rows).toEqual([]);
    await owners.db.execute(sql`update sync_quarantine
      set payload = jsonb_set(payload, '{type}', to_jsonb(${known}::text)), type = ${known}`);
    const replay = () => cloud('POST', `/sync-quarantine/${held.events[0]!.id}/replay`);
    expect(await ok(replay())).toMatchObject({ replayed: 1, stillHeld: 0 });
    await replay();
    expect((await listed()).rows).toMatchObject([{ reason: 'Ticket lost' }]);
  });

  it('names the venues whose reprints are not listed: no Relay, or an older one', async () => {
    expect(await listed()).toMatchObject({
      noRelay: [ORG_A.locationName],
      oldRelay: [],
      printed: 0,
    });
    const r = await pairedRelay(net());
    await r.sync.tick();
    expect(await listed()).toMatchObject({ noRelay: [], oldRelay: [] });
    await owners.db.update(schema.relayStreams).set({ softwareVersion: '0.1.9' });
    expect(await listed()).toMatchObject({ noRelay: [], oldRelay: [ORG_A.locationName] });
  });

  it('does not print a test page asked for long ago, but still sets the printer up', async () => {
    const line = net();
    const r = await pairedRelay(line);
    const p = await printer();
    const { printerId } = await ask('POST', '', front(p.port));
    await r.sync.tick();
    await r.sync.tick();
    line.down = true;
    const test = await ask('POST', `/${printerId}/test`);
    const save = await ask('PUT', `/${printerId}`, front(p.port, { name: 'Moved' }));
    await owners.db
      .update(schema.printerCommands)
      .set({ createdAt: new Date(Date.now() - 11 * 60_000) });
    line.down = false;
    await r.sync.tick();
    await r.sync.tick();
    await r.printing.idle();
    expect(p.printed).toEqual([]);
    const after = await here();
    expect(after.printers).toMatchObject([{ name: 'Moved' }]);
    expect(after.commands.find((c) => c.id === test.commandId)!.status).toBe('expired');
    expect(after.commands.find((c) => c.id === save.commandId)!.status).toBe('done');
  });

  it('only whoever manages devices there may, and a replacement Relay gets the same printers', async () => {
    const r = await pairedRelay(net());
    const { printerId } = await ask('POST', '', front(9100));
    await r.sync.tick();
    await r.sync.tick();
    const pin = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/pin-login',
      headers: { 'x-device-token': ORG_A.deviceToken },
      payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
    });
    const other = await loginAs(ctx.app, ORG_B.ownerEmail);
    for (const [token, status] of [
      [pin.json().accessToken, 403],
      [other, 404],
    ] as const)
      expect(
        (
          await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/locations/${loc}/printers`,
            headers: bearer(token),
            payload: front(9100),
          })
        ).statusCode,
      ).toBe(status);
    // Nothing on the internet: a printer is on the venue's own network.
    expect(
      (await cloud('POST', `/locations/${loc}/printers`, front(9100, { host: '8.8.8.8' })))
        .statusCode,
    ).toBe(400);

    const { r: next, code } = await unpairedRelay(net());
    await ok(
      cloud('POST', `/locations/${loc}/relays`, { code, name: 'New PC', replace: true }),
      201,
    );
    await next.pairing.tick();
    await vi.waitFor(() => expect(next.sync.upload).not.toBeNull());
    await next.sync.tick();
    expect((await here()).printers).toMatchObject([{ id: printerId, name: 'Front bar' }]);
  });

  // ─── the second currency (docs/phase-9-plan.md §8) ─────────────────────────

  const secondRate = (rateMilli: number) =>
    ok(
      cloud('PUT', `/businesses/${biz}/second-currency/rate`, { rateMilli, confirmJump: true }),
      200,
    );
  const turnOn = async (rateMilli: number) => {
    await secondRate(rateMilli);
    await ok(cloud('PUT', `/businesses/${biz}/second-currency`, { enabled: true, step: 1 }), 200);
  };
  const lineOf = (paper: Buffer) => /about SOS .*\)/.exec(paper.toString('latin1'))?.[0] ?? null;
  const lineFor = (totalMinor: number, rateMilli: number) =>
    secondLine(secondOf(totalMinor, { currency: 'SOS', rateMilli, step: 1 }, true)!);
  const keptInCloud = () => owners.db.select().from(schema.receiptRates);

  it('a bill printed offline keeps its rate: after a restart, a new rate and a lost answer', async () => {
    const line = net();
    const s = await burgerAt(line);
    await ask('POST', '', front(s.p.port));
    await turnOn(571_500);
    await s.r.sync.tick();
    await s.r.sync.tick();
    const entries = async () =>
      (await owners.db.execute(sql`select count(*) from journal_entries`)).rows;
    const before = await entries();
    const { totalMinor } = await ok<{ totalMinor: number }>(s.pos('GET', `/orders/${s.order.id}`));
    const print = (pos = s.pos) => ok(pos('POST', `/orders/${s.order.id}/receipt/print`, {}));
    line.down = true;
    const papers = s.p.printed.length;
    await print();
    await s.r.printing.idle();
    expect(lineOf(s.p.printed[papers]!)).toBe(lineFor(totalMinor, 571_500));
    await secondRate(602_000);
    const dir = relayDirs.get(s.r)!;
    await s.r.app.close();
    relays.splice(relays.indexOf(s.r), 1);
    const back = await startRelay(dir, line);
    line.down = false;
    line.loseAnswerOf = line.batches + 1;
    for (let i = 0; i < 4; i++) await back.sync.tick();
    expect(await keptInCloud()).toMatchObject([
      { orderId: s.order.id, rateMilli: 571_500, step: 1, source: 'relay' },
    ]);
    // Again, now that the Relay has the new rate: the same paper. Another bill has the new one.
    const pos = await staffOn(back);
    await print(pos);
    await back.printing.idle();
    expect(lineOf(s.p.printed.at(-1)!)).toBe(lineFor(totalMinor, 571_500));
    const look = (id: string) =>
      ok<Receipt>(pos('GET', `/orders/${id}/receipt`)).then((r) => r.second);
    expect(await look(s.order.id)).toMatchObject({ rateMilli: 571_500, kept: true });
    expect((await ok<Receipt>(cloud('GET', `/orders/${s.order.id}/receipt`))).second).toMatchObject(
      { rateMilli: 571_500, kept: true },
    );
    const other = await ok<{ id: string }>(
      pos('POST', '/orders', { locationId: loc, type: 'takeaway', covers: 1 }),
      201,
    );
    expect(await look(other.id)).toBeNull();
    await ok(pos('POST', `/orders/${other.id}/lines`, { menuItemId: burger }), 201);
    expect(await look(other.id)).toMatchObject({ rateMilli: 602_000, kept: false });
    // Printed by the tablet's browser instead: kept the same way. The cloud itself prints nothing here.
    await ok(pos('POST', `/orders/${other.id}/receipt/printing`, {}));
    await ok(pos('POST', `/orders/${other.id}/receipt/printing`, {}));
    expect(
      (await cloud('POST', `/orders/${other.id}/receipt/printing`, {})).json().error.code,
    ).toMatch(/RELAY_OWNED|NOT_FOUND/);
    await back.sync.tick();
    expect(await keptInCloud()).toHaveLength(2);
    expect(await entries()).toEqual(before);
  });

  it('a bill printed before payment, offline: NOT PAID, asked for in HQ later, and the receipt has the same rate', async () => {
    const line = net();
    const s = await burgerAt(line);
    await ask('POST', '', front(s.p.port));
    await turnOn(571_500);
    await s.r.sync.tick();
    await s.r.sync.tick();
    const url = `/orders/${s.order.id}`;
    line.down = true;
    // As the till does it: asked for first, then printed.
    const { billRequestedAt, totalMinor } = await ok<Order>(
      s.pos('PATCH', url, { billRequested: true }),
    );
    const print = async () => {
      await ok(s.pos('POST', `${url}/receipt/print`, {}));
      await s.r.printing.idle();
      return s.p.printed.at(-1)!;
    };
    const bill = await print();
    expect(bill.toString('latin1')).toMatch(/NOT PAID\n/);
    expect(bill.toString('latin1')).toContain('Balance due');
    expect(lineOf(bill)).toBe(lineFor(totalMinor, 571_500));
    await secondRate(602_000);
    line.down = false;
    await s.r.sync.tick();
    const { orders } = await cloudState();
    expect(orders[0]).toMatchObject({
      status: 'open',
      billRequestedAt: new Date(billRequestedAt!),
    });

    await ok(
      s.pos('POST', `${url}/payments`, {
        method: 'card',
        amountMinor: totalMinor,
        reference: 'A1',
      }),
      201,
    );
    const receipt = await print();
    expect(receipt.toString('latin1')).not.toContain('NOT PAID');
    expect(receipt.toString('latin1')).toContain('Paid in full');
    expect(lineOf(receipt)).toBe(lineFor(totalMinor, 571_500));
    await s.r.sync.tick();
    expect(await keptInCloud()).toMatchObject([{ orderId: s.order.id, rateMilli: 571_500 }]);
    expect(await owners.db.select().from(schema.syncQuarantine)).toEqual([]);
  });

  it('a kept rate is saved also when its order is set aside', async () => {
    const line = net();
    const s = await burgerAt(line);
    await turnOn(571_500);
    await s.r.sync.tick();
    const other = await ok<{ id: string }>(
      s.pos('POST', '/orders', { locationId: loc, type: 'takeaway', covers: 1 }),
      201,
    );
    await ok(s.pos('POST', `/orders/${other.id}/lines`, { menuItemId: burger }), 201);
    await ok(s.pos('POST', `/orders/${other.id}/receipt/printing`, {}));
    await s.r.db
      .update(sqlite.outbox)
      .set({ payload: { type: 'order.unknown' } })
      .where(eq(sqlite.outbox.aggregateId, other.id));
    await s.r.sync.tick();
    expect(await owners.db.select().from(schema.orders)).toHaveLength(1);
    expect(await keptInCloud()).toMatchObject([{ orderId: other.id }]);
  });

  it('a Relay that takes over prints a bill with the rate it was printed with in the cloud', async () => {
    await turnOn(571_500);
    const terminal = await cloudTerminal();
    const open = await ok<{ id: string }>(
      terminal('POST', '/orders', { locationId: loc, type: 'takeaway', covers: 1 }),
      201,
    );
    await ok(terminal('POST', `/orders/${open.id}/lines`, { menuItemId: burger }), 201);
    const paper = await ok<Receipt>(terminal('POST', `/orders/${open.id}/receipt/printing`, {}));
    await secondRate(602_000);
    const r = await pairedRelay(net());
    const pos = await staffOn(r);
    const again = await ok<Receipt>(pos('POST', `/orders/${open.id}/receipt/printing`, {}));
    expect(again.second).toEqual(paper.second);
    expect(again.second).toMatchObject({ rateMilli: 571_500, kept: true });
    await r.sync.tick();
    expect(await keptInCloud()).toMatchObject([{ source: 'browser' }]);
    // HQ names a venue whose Relay is too old for it.
    const page = () => ok<SecondCurrency>(cloud('GET', `/businesses/${biz}/second-currency`));
    expect((await page()).oldRelay).toEqual([]);
    await owners.db.update(schema.relayStreams).set({ softwareVersion: '0.1.10' });
    expect((await page()).oldRelay).toEqual([ORG_A.locationName]);
  });

  it('prints the logo and footer on receipts, and hands tablets the menu photos, with the internet down', async () => {
    const line = net();
    const r = await pairedRelay(line);
    const p = await printer();
    await ask('POST', '', front(p.port));
    const { photoId } = await ok<{ photoId: string }>(
      cloud('PUT', `/menu-items/${burger}/photo`, await picture(800, 600)),
    );
    await ok(
      cloud('PUT', `/locations/${loc}/receipt-settings`, {
        footer: 'Grazie!\nSee you soon',
        showAddress: false,
        showTaxNumber: true,
        taxNumber: '12-3456789',
        addressLine1: null,
        city: null,
        postcode: null,
      }),
    );
    await ok(cloud('PUT', `/locations/${loc}/receipt-logo`, await picture(320, 160)));
    await r.sync.tick();
    const photo = (id: string, token = ORG_A.deviceToken) =>
      r.app.inject({
        url: `/api/v1/photos/${id}?size=thumb`,
        headers: { 'x-device-token': token },
      });
    await vi.waitFor(async () => expect((await photo(photoId)).statusCode).toBe(200));
    line.down = true;

    const got = await photo(photoId);
    expect(got.headers['content-type']).toBe('image/webp');
    expect(got.headers['cache-control']).toContain('immutable');
    expect(await sharp(got.rawPayload).metadata()).toMatchObject({ width: 400, height: 300 });
    expect((await photo(photoId, 'nonsense')).statusCode).toBe(401);

    const pos = await staffOn(r);
    const menu = await ok<{ categories: { items: { photoId: string }[] }[] }>(
      pos('GET', `/locations/${loc}/menu`),
    );
    expect(menu.categories[0]!.items[0]!.photoId).toBe(photoId);
    const order = await ok<{ id: string }>(
      pos('POST', '/orders', { locationId: loc, type: 'takeaway', covers: 1 }),
      201,
    );
    await ok(pos('POST', `/orders/${order.id}/lines`, { menuItemId: burger, quantity: 1 }), 201);
    await ok(pos('POST', `/orders/${order.id}/receipt/print`));
    await r.printing.idle();
    const paper = p.printed.at(-1)!;
    // GS v 0: 40 bytes a row, 160 rows, all black.
    const at = paper.indexOf(Buffer.from([0x1d, 0x76, 0x30, 0, 40, 0, 160, 0]));
    expect(at).toBeGreaterThan(-1);
    expect(paper.subarray(at + 8, at + 8 + 6400).every((b) => b === 0xff)).toBe(true);
    const text = paper.subarray(at + 8 + 6400).toString('latin1');
    for (const s of ['Alpha Bistro', 'Tax ID 12-3456789', 'Grazie!', 'See you soon'])
      expect(text).toContain(s);
    expect(text).not.toContain('Prices are before tax');

    // A photo taken off the menu goes from the Relay too.
    line.down = false;
    await ok(cloud('DELETE', `/menu-items/${burger}/photo`));
    await r.sync.tick();
    await vi.waitFor(async () => expect((await photo(photoId)).statusCode).toBe(404));
  });
});

describe('roles and leave at a Relay location', () => {
  const token = ORG_A.deviceToken;
  /** A role copied from Staff and given to the staff member. */
  async function shiftLead(permissions: string[]) {
    const role = await ok<{ id: string; key: string }>(
      cloud('POST', '/roles', { name: 'Shift lead', copyOf: 'staff', permissions }),
      201,
    );
    await ok(cloud('PATCH', `/staff/${ORG_A.ids.staffMembership}`, { roleKey: role.key }));
    return role;
  }
  const change = (id: string, permissions: string[]) =>
    ok(cloud('PUT', `/roles/${id}`, { name: 'Shift lead', permissions }));

  it('a role made in HQ works offline as chosen, and a right taken away stops with the next copy', async () => {
    const role = await shiftLead(['pos:use', 'payments:take', 'orders:void']);
    const net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net);
    net.down = true;

    const list = await ok<{ staff: Record<string, unknown>[] }>(
      r.app.inject({ url: '/api/v1/terminal/staff', headers: { 'x-device-token': token } }),
    );
    expect(list.staff.find((s) => s.membershipId === ORG_A.ids.staffMembership)).toMatchObject({
      roleName: 'Shift lead',
      canApprove: true,
      approves: ['orders:void'],
    });

    const pos = await staffOn(r);
    const sent = async () => {
      const o = await ok<{ id: string }>(
        pos('POST', '/orders', { locationId: loc, type: 'takeaway' }),
        201,
      );
      await ok(pos('POST', `/orders/${o.id}/lines`, { menuItemId: burger, quantity: 1 }), 201);
      return ok<{ order: { id: string; version: number; lines: { id: string }[] } }>(
        pos('POST', `/orders/${o.id}/send`, {}),
      ).then((x) => x.order);
    };
    const pay = (o: { id: string; version: number }) =>
      pos('POST', `/orders/${o.id}/payments`, {
        method: 'card',
        amountMinor: 1306,
        tipMinor: 0,
        version: o.version,
      });
    // Offline, by its own right: no manager's PIN.
    const first = await sent();
    await ok(
      pos('POST', `/orders/${first.id}/lines/${first.lines[0]!.id}/void`, {
        reason: 'Dropped',
        version: first.version,
      }),
    );
    const second = await sent();
    await ok(pay(second), 201);

    // HQ takes both rights away; the Relay's copy says so from its next check, for whoever is signed in already.
    await change(role.id, ['pos:use']);
    const third = await sent();
    net.down = false;
    await r.sync.tick();
    net.down = true;
    const refused = await pay(third);
    expect(refused.statusCode, refused.body).toBe(403);
    expect(refused.json().error.code).toBe('MISSING_PERMISSION');
    const voided = await pos('POST', `/orders/${third.id}/lines/${third.lines[0]!.id}/void`, {
      reason: 'Dropped',
      version: third.version,
    });
    expect(voided.json().error.code).toBe('APPROVAL_REQUIRED');

    // What was done while it was allowed is in the cloud all the same.
    net.down = false;
    await r.sync.tick();
    const held = await ok<{ events: unknown[] }>(cloud('GET', '/sync-quarantine'));
    expect(held.events).toEqual([]);
  });

  it('passes a request for leave on to HQ once, and says that it needs the internet', async () => {
    const policy = await ok<{ id: string }>(
      cloud('POST', `/businesses/${biz}/leave-policies`, {
        name: 'Unpaid',
        kind: 'unpaid',
        trackedBy: 'none',
      }),
      201,
    );
    const net: Net = { down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 };
    const r = await pairedRelay(net);
    const pos = await staffOn(r);
    const seen = await ok<{ policies: { name: string }[]; requests: unknown[] }>(
      pos('GET', '/terminal/leave?startsOn=2027-01-04&endsOn=2027-01-05'),
    );
    expect(seen).toMatchObject({ policies: [{ name: 'Unpaid' }], requests: [] });

    const body = {
      id: newId(),
      policyId: policy.id,
      startsOn: '2027-01-04',
      endsOn: '2027-01-05',
      seconds: 57_600,
    };
    // The answer is lost: the tablet cannot tell, asks again, and it is still one request.
    net.loseAnswerFor = /leave-requests$/;
    const lost = await pos('POST', '/terminal/leave-requests', body);
    expect(lost.statusCode).toBe(503);
    expect(lost.json().error.message).toMatch(/^Asking for leave needs the internet/);
    net.loseAnswerFor = undefined;
    await ok(pos('POST', '/terminal/leave-requests', body), 201);
    const page = await ok<{ pending: { personName: string; requestedByName: string }[] }>(
      cloud('GET', `/locations/${loc}/leave`),
    );
    expect(page.pending).toMatchObject([
      { personName: ORG_A.staffName, requestedByName: ORG_A.staffName },
    ]);
    // The cloud's own refusals come through.
    const overlap = await pos('POST', '/terminal/leave-requests', { ...body, id: newId() });
    expect(overlap.json().error.code).toBe('LEAVE_OVERLAPS');
    net.down = true;
    expect((await pos('GET', '/terminal/leave')).statusCode).toBe(503);
  });
});

describe('orders from the table at a Relay location (phase 8 slice 7)', () => {
  const SLUG = 'alpha-tables-relay';
  let guestN = 0;
  const newNet = (): Net => ({ down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 });
  const guest = (path: string, payload: object) =>
    ctx.app.inject({
      method: 'POST',
      url: `/api/v1/public/storefronts/${SLUG}/table${path}`,
      payload,
      remoteAddress: `198.51.102.${(guestN++ % 250) + 1}`,
    });

  /** A paired Relay that has reported its version, and a table whose code takes orders. */
  async function setUp() {
    const net = newNet();
    const table = await ok<{ id: string }>(
      cloud('POST', `/locations/${loc}/tables`, { name: 'Q7', area: 'Main', seats: 4 }),
      201,
    );
    const r = await pairedRelay(net);
    await r.sync.tick();
    await ok(cloud('PUT', `/locations/${loc}/storefront`, { slug: SLUG, displayName: 'Alpha' }));
    await ok(
      cloud('PUT', `/locations/${loc}/storefront/hours`, {
        weekly: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
          weekday,
          opensMinute: 0,
          closesMinute: 1440,
        })),
        closedDays: [],
      }),
    );
    await ok(cloud('POST', `/locations/${loc}/storefront/publish`, { published: true }));
    await ok(cloud('PUT', `/locations/${loc}/storefront/switches`, { tableOrders: true }));
    const { codes } = await ok<{ codes: { tableId: string; code: string }[] }>(
      cloud('GET', `/locations/${loc}/table-codes`),
    );
    const code = codes.find((c) => c.tableId === table.id)!.code;
    return { net, r, pos: await staffOn(r), table: table.id, code };
  }
  async function ask(code: string, quantity = 2) {
    const res = await guest('/requests', {
      code,
      idempotencyKey: newId(),
      humanToken: FAKE_HUMAN_TOKEN,
      lines: [{ menuItemId: burger, quantity, note: 'no onions' }],
    });
    expect(res.statusCode, res.body).toBe(201);
    const [row] = await owners.db
      .select()
      .from(schema.tableRequests)
      .orderBy(desc(schema.tableRequests.createdAt))
      .limit(1);
    return { id: row!.id, token: res.json().token as string, totalMinor: row!.totalMinor };
  }
  const requestRow = async (id: string) =>
    (
      await owners.db.select().from(schema.tableRequests).where(eq(schema.tableRequests.id, id))
    )[0]!;
  const live = async (r: Relay) =>
    (await r.db.select().from(sqlite.liveOrders)).map((o) => o.data as OrderState);
  const cloudOrders = () =>
    owners.db.select().from(schema.orders).where(eq(schema.orders.locationId, loc));

  it('goes on the open bill exactly once after a lost answer, two tablets, and a lost sync', async () => {
    const { net, r, pos, table, code } = await setUp();
    // The waiter has a bill open with something typed and not sent, and the guests asked for the bill.
    const open = await ok<{ id: string; version: number }>(
      pos('POST', '/orders', { locationId: loc, type: 'dine_in', tableId: table, covers: 2 }),
      201,
    );
    const typed = await ok<{ totalMinor: number }>(
      pos('POST', `/orders/${open.id}/lines`, { menuItemId: burger, quantity: 1 }),
      201,
    );
    await ok(pos('PATCH', `/orders/${open.id}`, { billRequested: true }));
    const { id, token, totalMinor } = await ask(code);

    const list = await ok<{ requests: { id: string; bill: unknown }[]; on: boolean }>(
      pos('GET', `/locations/${loc}/table-requests`),
    );
    expect(list.on).toBe(true);
    // The bill as this Relay knows it, though none of it has reached the cloud.
    expect(list.requests[0]).toMatchObject({ id, bill: { totalMinor: typed.totalMinor } });

    // The cloud takes the claim, but its answer is lost: nothing is on the bill.
    net.loseAnswerFor = new RegExp(`/relay/table-requests/${id}/accept$`);
    const lost = await pos('POST', `/table-requests/${id}/accept`, {});
    expect(lost.statusCode).toBe(503);
    expect(lost.json().error.code).toBe('CLOUD_UNREACHABLE');
    net.loseAnswerFor = undefined;
    expect(await requestRow(id)).toMatchObject({ status: 'accepted', orderId: null });
    expect((await live(r))[0]!.lines).toHaveLength(1);

    const both = await Promise.all([
      pos('POST', `/table-requests/${id}/accept`, {}),
      pos('POST', `/table-requests/${id}/accept`, {}),
    ]);
    for (const res of both) {
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().order.id).toBe(open.id);
    }
    const [bill, ...others] = await live(r);
    expect(others).toHaveLength(0);
    expect(bill!.lines.map((l) => [l.quantity, l.status])).toEqual([
      [1, 'pending'],
      [2, 'sent'],
    ]);
    expect(bill!.billRequestedAt ?? null).toBeNull();
    expect(both[0]!.json().order.totalMinor).toBe(typed.totalMinor + totalMinor);
    expect(await r.db.select().from(sqlite.liveTickets)).toHaveLength(1);

    // The batch with it is applied, its answer lost, and sent again: still once.
    net.loseAnswerOf = net.batches + 1;
    await r.sync.tick();
    net.loseAnswerOf = null;
    await r.sync.tick();
    await r.sync.tick();
    expect((await cloudOrders()).map((o) => o.id)).toEqual([open.id]);
    expect(await requestRow(id)).toMatchObject({
      orderId: open.id,
      decidedByName: ORG_A.staffName,
    });
    const lines = await owners.db.select().from(schema.orderLines);
    expect(lines.map((l) => l.quantity).toSorted()).toEqual([1, 2]);
    expect(await owners.db.select().from(schema.kitchenTickets)).toHaveLength(1);
    expect(await owners.db.select().from(schema.syncQuarantine)).toHaveLength(0);

    // Paid at the till: one sale, of the whole bill.
    const all = await ok<{ order: { totalMinor: number } }>(
      pos('POST', `/orders/${open.id}/send`, {}),
    );
    const paid = await pos('POST', `/orders/${open.id}/payments`, {
      method: 'card',
      amountMinor: all.order.totalMinor,
      reference: 'T1',
    });
    expect(paid.statusCode, paid.body).toBe(201);
    await r.sync.tick();
    const entries = await owners.db
      .select()
      .from(schema.journalEntries)
      .where(eq(schema.journalEntries.sourceType, 'order'));
    expect(entries.map((e) => e.sourceId)).toEqual([open.id]);
    expect((await guest('/status', { tokens: [token] })).json().requests).toMatchObject([
      { status: 'accepted' },
    ]);
  });

  it('while the drawer of an earlier day is open, goes only on a bill that is open already', async () => {
    const { r, pos, table, code } = await setUp();
    await ok(pos('POST', `/locations/${loc}/shifts`, { openingFloatMinor: 0 }), 201);
    const first = await ask(code);
    const drawer = await r.db.select().from(sqlite.liveShifts);
    await drawerFromYesterday(r);
    const no = await pos('POST', `/table-requests/${first.id}/accept`, {});
    expect([no.statusCode, no.json().error.code]).toEqual([409, 'OLD_SHIFT_OPEN']);
    expect(await requestRow(first.id)).toMatchObject({ status: 'pending' });
    expect(await live(r)).toEqual([]);

    // With the bill of that day still open on the table, the same request goes on it.
    await r.db.update(sqlite.liveShifts).set({ data: drawer[0]!.data });
    const open = await ok<{ id: string }>(
      pos('POST', '/orders', { locationId: loc, type: 'dine_in', tableId: table, covers: 2 }),
      201,
    );
    await drawerFromYesterday(r);
    const yes = await pos('POST', `/table-requests/${first.id}/accept`, {});
    expect(yes.statusCode, yes.body).toBe(200);
    expect(yes.json().order.id).toBe(open.id);
  });

  it('opens a bill once after a Relay restart in the middle of accepting, with the guests typed then', async () => {
    const { net, r, pos, table, code } = await setUp();
    const { id, totalMinor } = await ask(code);
    net.loseAnswerFor = new RegExp(`/relay/table-requests/${id}/accept$`);
    expect((await pos('POST', `/table-requests/${id}/accept`, { covers: 3 })).statusCode).toBe(503);
    net.loseAnswerFor = undefined;
    const dir = relayDirs.get(r)!;
    relays.splice(relays.indexOf(r), 1);
    await r.app.close();
    const again = await startRelay(dir, net);
    expect(await live(again)).toHaveLength(0);
    await again.sync.tick();
    await again.sync.tick();
    const [bill, ...others] = await live(again);
    expect(others).toHaveLength(0);
    expect(bill).toMatchObject({ tableId: table, covers: 3, status: 'open', type: 'dine_in' });
    expect(bill!.lines).toHaveLength(1);
    // A tablet accepting it now gets that bill.
    const pos2 = await staffOn(again);
    const accepted = await ok<{ order: { id: string; totalMinor: number } }>(
      pos2('POST', `/table-requests/${id}/accept`, {}),
    );
    expect(accepted.order).toMatchObject({ id: bill!.id, totalMinor });
    await again.sync.tick();
    expect((await cloudOrders()).map((o) => [o.id, o.covers])).toEqual([[bill!.id, 3]]);
    expect((await requestRow(id)).orderId).toBe(bill!.id);
  });

  it('never accepts what the guests were told nobody answered, and rejecting or pausing needs the cloud', async () => {
    const { net, r, pos, code } = await setUp();
    const { id, token } = await ask(code);
    net.down = true;
    for (const res of [
      await pos('POST', `/table-requests/${id}/accept`, {}),
      await pos('POST', `/table-requests/${id}/reject`, { reason: 'x' }),
      await pos('POST', `/locations/${loc}/table-pause`, { minutes: 15 }),
      await pos('GET', `/locations/${loc}/table-requests`),
    ])
      expect(res.json().error.code).toBe('CLOUD_UNREACHABLE');
    net.down = false;
    expect((await requestRow(id)).status).toBe('pending');
    await owners.db.execute(sql`alter table table_requests disable trigger user`);
    await owners.db.execute(
      sql`update table_requests set expires_at = now() - interval '1 second'`,
    );
    await owners.db.execute(sql`alter table table_requests enable trigger user`);
    expect((await guest('/status', { tokens: [token] })).json().requests[0].status).toBe('expired');
    // The claim left on the Relay is refused when it is tried again, and forgotten.
    await r.sync.tick();
    expect(await r.db.select().from(sqlite.liveTableRequests)).toHaveLength(0);
    const late = await pos('POST', `/table-requests/${id}/accept`, {});
    expect([late.statusCode, late.json().error.code]).toEqual([409, 'TABLE_REQUEST_EXPIRED']);
    expect(await live(r)).toHaveLength(0);

    const next = await ask(code);
    await ok(pos('POST', `/table-requests/${next.id}/reject`, { reason: 'Sold out tonight' }));
    expect(await requestRow(next.id)).toMatchObject({
      status: 'rejected',
      rejectReason: 'Sold out tonight',
      decidedByName: ORG_A.staffName,
    });
    await ok(pos('POST', `/locations/${loc}/table-pause`, { minutes: 15 }));
    expect((await guest('', { code })).json()).toMatchObject({ closedReason: 'paused' });
    // The cloud leaves the location's bills to its Relay.
    await ok(pos('POST', `/locations/${loc}/table-pause`, { minutes: 0 }));
    const third = await ask(code);
    const direct = await cloud('POST', `/table-requests/${third.id}/accept`, {});
    expect([direct.statusCode, direct.json().error.code]).toEqual([409, 'RELAY_OWNED']);
    expect(await cloudOrders()).toHaveLength(0);
  });

  it('a role without the permission answers nothing on the Relay either', async () => {
    const { r, code } = await setUp();
    const { id } = await ask(code);
    await owners.db.execute(
      sql`update roles set permissions = array_remove(permissions, 'tables:answer') where key = 'staff'`,
    );
    await r.sync.tick();
    const pos = await staffOn(r);
    for (const res of [
      await pos('GET', `/locations/${loc}/table-requests`),
      await pos('POST', `/table-requests/${id}/accept`, {}),
      await pos('POST', `/table-requests/${id}/reject`, { reason: 'x' }),
      await pos('POST', `/locations/${loc}/table-pause`, { minutes: 15 }),
    ])
      expect([res.statusCode, res.json().error.code]).toEqual([403, 'MISSING_PERMISSION']);
    expect((await requestRow(id)).status).toBe('pending');
  });
});

describe('tables and waiters at a Relay location (phase 10 part 2)', () => {
  const NORA_PIN = '8642';
  const mia = ORG_A.manager!;
  const approval = { membershipId: mia.membershipId, pin: MANAGER_PIN };
  let tables: string[];
  let nora: string;
  beforeEach(async () => {
    tables = [];
    for (const name of ['1', '2', '3', '4'])
      tables.push(
        (
          await ok<{ id: string }>(
            cloud('POST', `/locations/${loc}/tables`, {
              name,
              area: name < '3' ? 'Main' : 'Patio',
            }),
            201,
          )
        ).id,
      );
    await ok(
      cloud('POST', '/staff', {
        displayName: 'Nora',
        roleKey: 'staff',
        locationId: loc,
        pin: NORA_PIN,
      }),
      201,
    );
    const [n] = await owners.db
      .select({ id: schema.memberships.id })
      .from(schema.memberships)
      .innerJoin(schema.users, eq(schema.users.id, schema.memberships.userId))
      .where(eq(schema.users.displayName, 'Nora'));
    nora = n!.id;
  });
  const net = (): Net => ({ down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 });
  type Pos = Awaited<ReturnType<typeof staffOn>>;
  async function bill(pos: Pos, table: number, quantity: number) {
    const o = await ok<Order>(
      pos('POST', '/orders', {
        locationId: loc,
        type: 'dine_in',
        tableId: tables[table - 1],
        covers: 2,
      }),
      201,
    );
    await ok(pos('POST', `/orders/${o.id}/lines`, { menuItemId: burger, quantity }), 201);
    return (await ok<{ order: Order }>(pos('POST', `/orders/${o.id}/send`, {}))).order;
  }
  const inCloud = (id: string) => ok<Order>(cloud('GET', `/orders/${id}`));
  const onRelay = (pos: Pos, id: string) => ok<Order>(pos('GET', `/orders/${id}`));
  const quarantine = () => owners.db.select().from(schema.syncQuarantine);
  const cloudMoves = () =>
    owners.db.select().from(schema.orderMoves).orderBy(asc(schema.orderMoves.happenedAt));
  /** Both sides hold the same bill (what a tablet sees, but for how each prints a date). */
  const same = async (pos: Pos, id: string) => {
    const [a, b] = [await onRelay(pos, id), await inCloud(id)];
    expect(b).toEqual(a);
    return a;
  };
  const join = (pos: Pos, from: Order, to: Order, id = newId()) =>
    pos('POST', `/orders/${from.id}/merge`, {
      id,
      toOrderId: to.id,
      version: from.version,
      toVersion: to.version,
    });
  const refusal = async (res: ReturnType<Pos>) => {
    const r = await res;
    return [r.statusCode, r.json().error?.code];
  };

  it('moves, joins, splits off items and hands over offline; the cloud has the same bills after a lost answer, and one sale', async () => {
    const line = net();
    const tenPercent = await ok<{ id: string }>(
      cloud('POST', `/businesses/${biz}/discounts`, {
        name: 'Regular',
        kind: 'percent',
        value: 100_000,
      }),
      201,
    );
    const r = await pairedRelay(line, 2);
    const pos = await staffOn(r);
    line.down = true;
    const a = await bill(pos, 1, 3);
    const b = await bill(pos, 2, 1);
    const off = await ok<Order>(
      pos('POST', `/orders/${a.id}/discount`, {
        discountId: tenPercent.id,
        kind: 'percent',
        value: 100_000,
      }),
    );
    const id = newId();
    const body = {
      id,
      version: off.version,
      lines: [{ lineId: off.lines[0]!.id, quantity: 1 }],
      tableId: tables[2],
      covers: 1,
    };
    const split = await ok<{ from: Order; to: Order }>(
      pos('POST', `/orders/${a.id}/move-items`, body),
    );
    // Sent again (another command id, the same action): the same answer.
    expect(await ok(pos('POST', `/orders/${a.id}/move-items`, body))).toEqual(split);
    expect(split.from.subtotalMinor + split.to.subtotalMinor).toBe(off.subtotalMinor);
    const moved = await ok<Order>(
      pos('POST', `/orders/${split.to.id}/move`, {
        id: newId(),
        tableId: tables[3],
        version: split.to.version,
      }),
    );
    expect(moved.tableName).toBe('4');
    const joined = await ok<Order>(join(pos, split.from, b));
    const handed = await ok<Order>(
      pos('POST', `/orders/${b.id}/hand-over`, {
        id: newId(),
        version: joined.version,
        membershipId: nora,
      }),
    );
    expect(handed).toMatchObject({ serverName: 'Nora', openedByName: ORG_A.staffName });
    const paid = await ok<{ order: Order }>(
      pos('POST', `/orders/${b.id}/payments`, {
        method: 'card',
        amountMinor: handed.balanceMinor,
      }),
      201,
    );
    expect(paid.order.status).toBe('paid');

    line.down = false;
    line.loseAnswerOf = line.batches + 3;
    expect((await r.sync.tick()).cloud).toBe('down');
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });
    expect(await quarantine()).toEqual([]);

    const cloudA = await same(pos, a.id);
    expect(cloudA).toMatchObject({
      status: 'void',
      lines: [],
      mergedInto: { orderId: b.id, orderNumber: b.orderNumber },
    });
    const cloudB = await same(pos, b.id);
    const cloudC = await same(pos, split.to.id);
    expect(cloudB.lines.reduce((n, l) => n + l.quantity, 0)).toBe(3);
    expect(cloudC.lines.reduce((n, l) => n + l.quantity, 0)).toBe(1);
    const [row] = await owners.db
      .select()
      .from(schema.orders)
      .where(eq(schema.orders.id, split.to.id));
    expect(row!.tableArea).toBe('Patio');
    const tickets = await owners.db.select().from(schema.kitchenTickets);
    expect(tickets.map((t) => t.orderId).sort()).toEqual([b.id, b.id, split.to.id].sort());
    expect(tickets.filter((t) => t.splitFromId)).toHaveLength(1);
    expect((await cloudMoves()).map((m) => [m.kind, m.byName, m.deviceId !== null])).toEqual([
      ['items', ORG_A.staffName, true],
      ['table', ORG_A.staffName, true],
      ['merge', ORG_A.staffName, true],
      ['hand_over', ORG_A.staffName, true],
    ]);
    const entries = await owners.db.select().from(schema.journalEntries);
    expect(entries.map((e) => [e.sourceType, e.sourceId])).toEqual([['order', b.id]]);
    await withTenant(owners.db, ORG_A.ids.org, async (tx) =>
      expect(await reconcileSales(tx, biz)).toEqual([]),
    );
  });

  it('shares a discount out as the cloud does, line by line, and refuses the same move for its last cent', async () => {
    const items = (await ok<{ taxCategories: { id: string }[]; categories: { id: string }[] }>(
      cloud('GET', `/businesses/${biz}/menu`),
    ))!;
    const dollar = (
      await ok<{ id: string }>(
        cloud('POST', `/businesses/${biz}/menu-items`, {
          categoryId: items.categories[0]!.id,
          taxCategoryId: items.taxCategories[0]!.id,
          name: 'Dollar',
          basePriceMinor: 100,
        }),
        201,
      )
    ).id;
    const more: string[] = [];
    for (let n = 0; n < 16; n++)
      more.push(
        (
          await ok<{ id: string }>(
            cloud('POST', `/locations/${loc}/tables`, { name: `T${n}`, area: 'Yard' }),
            201,
          )
        ).id,
      );
    type Ask = (method: 'GET' | 'POST', url: string, body?: unknown) => ReturnType<Pos>;
    const look = (o: Order) => ({
      status: o.status,
      net: o.subtotalMinor,
      off: o.discountMinor,
      tax: o.taxMinor,
      total: o.totalMinor,
      lines: o.lines.map((l) => [l.course, l.quantity, l.netMinor, l.taxMinor, l.discountMinor]),
    });
    /** The same bills, whoever keeps them. */
    const play = async (ask: Ask, free: string[]) => {
      const seat = async (lines: [quantity: number, course: number][]) => {
        const o = await ok<Order>(
          ask('POST', '/orders', {
            locationId: loc,
            type: 'dine_in',
            tableId: free.shift(),
            covers: 2,
          }),
          201,
        );
        for (const [quantity, course] of lines)
          await ok(
            ask('POST', `/orders/${o.id}/lines`, { menuItemId: dollar, quantity, course }),
            201,
          );
        return (await ok<{ order: Order }>(ask('POST', `/orders/${o.id}/send`, {}))).order;
      };
      const off = (o: Order, kind: string, value: number, lineId: string | null = null) =>
        ok<Order>(
          ask('POST', `/orders/${o.id}/discount`, {
            lineId,
            discountId: null,
            kind,
            value,
            reason: 'Long wait',
          }),
        );
      const move = (o: Order, lineId: string, onto?: Order) =>
        ask('POST', `/orders/${o.id}/move-items`, {
          id: newId(),
          version: o.version,
          lines: [{ lineId, quantity: 1 }],
          ...(onto
            ? { toOrderId: onto.id, toVersion: onto.version }
            : { tableId: free.shift(), covers: 1 }),
        });
      type Both = { from: Order; to: Order };
      const seen: unknown[] = [];
      const keep = (was: Order[], are: Order[]) => {
        const net = (list: Order[]) => list.reduce((n, o) => n + o.subtotalMinor, 0);
        expect(net(are)).toBe(net(was));
        seen.push([...was, ...are].map(look));
      };

      // The one GitHub found: two at $1.00, 57.25% off them, then $0.83 off the bill. $0.02 is left.
      let a = await seat([[2, 1]]);
      a = await off(a, 'percent', 572_501, a.lines[0]!.id);
      a = await off(a, 'amount', 83);
      expect(a.subtotalMinor).toBe(2);
      const two = await ok<Both>(move(a, a.lines[0]!.id));
      expect([two.from.subtotalMinor, two.to.subtotalMinor]).toEqual([1, 1]);
      keep([a], [two.from, two.to]);

      // Ordered in another order than the bill shows them, with a cent that cannot be divided.
      let b = await seat([
        [1, 3],
        [1, 1],
        [1, 2],
      ]);
      b = await off(b, 'amount', 100);
      const c = await seat([[1, 1]]);
      const some = await ok<Both>(move(b, b.lines[2]!.id, c));
      keep([b, c], [some.from, some.to]);
      for (const l of [...some.from.lines, ...some.to.lines])
        expect(l.netMinor).toBe([...b.lines, ...c.lines].find((x) => x.id === l.id)!.netMinor);
      const joined = await ok<Order>(
        ask('POST', `/orders/${some.from.id}/merge`, {
          id: newId(),
          toOrderId: some.to.id,
          version: some.from.version,
          toVersion: some.to.version,
        }),
      );
      keep([some.from, some.to], [joined]);

      // One cent left for two bills: no way, and nothing is changed.
      let d = await seat([[2, 1]]);
      d = await off(d, 'amount', 199);
      expect(d.subtotalMinor).toBe(1);
      const no = await move(d, d.lines[0]!.id);
      expect([no.statusCode, no.json().error.code]).toEqual([409, 'NOTHING_LEFT_TO_PAY']);
      expect(no.json().error.message).toMatch(/nothing to pay/);
      expect(await ok(ask('GET', `/orders/${d.id}`))).toEqual(d);
      return { seen, orders: [two.from, two.to, joined, d] };
    };
    const inTheCloud = await play((m, url, body) => cloud(m, url, body), more.slice(0, 8));
    const moved = (await cloudMoves()).length;
    expect(moved).toBe(3);

    const r = await pairedRelay(net());
    const pos = await staffOn(r, { membershipId: mia.membershipId, pin: MANAGER_PIN });
    const here = await play((m, url, body) => pos(m, url, body), more.slice(8));
    expect(here.seen).toEqual(inTheCloud.seen);
    await r.sync.tick();
    await r.sync.tick();
    expect(await quarantine()).toEqual([]);
    for (const o of here.orders) await same(pos, o.id);
    expect(await cloudMoves()).toHaveLength(moved + 3);
  });

  it('two tablets at once on the Relay never lose or double an item', async () => {
    const r = await pairedRelay(net());
    const sam = await staffOn(r);
    const other = await staffOn(r, { membershipId: nora, pin: NORA_PIN });
    const a = await bill(sam, 1, 4);
    const b = await bill(sam, 2, 3);
    const some = (pos: Pos, from: Order, to: Order) =>
      pos('POST', `/orders/${from.id}/move-items`, {
        id: newId(),
        version: from.version,
        lines: [{ lineId: from.lines[0]!.id, quantity: 1 }],
        toOrderId: to.id,
        toVersion: to.version,
      });
    const res = await Promise.all([
      join(sam, a, b),
      join(other, b, a),
      some(sam, a, b),
      some(other, b, a),
    ]);
    expect(res.map((x) => x.statusCode).sort()).toEqual([200, 409, 409, 409]);
    await r.sync.tick();
    await r.sync.tick();
    const lines = await owners.db
      .select({ quantity: schema.orderLines.quantity })
      .from(schema.orderLines);
    expect(lines.reduce((n, l) => n + l.quantity, 0)).toBe(7);
    expect(await quarantine()).toEqual([]);
  });

  it('refuses the same things as the cloud: a payment, a split, a stranger', async () => {
    const r = await pairedRelay(net());
    const pos = await staffOn(r);
    const [a, b, c] = [await bill(pos, 1, 2), await bill(pos, 2, 2), await bill(pos, 3, 2)];
    await ok(pos('POST', `/orders/${b.id}/payments`, { method: 'card', amountMinor: 100 }), 201);
    expect(await refusal(join(pos, a, await onRelay(pos, b.id)))).toEqual([409, 'HAS_PAYMENTS']);
    const split = await ok<Order>(pos('PATCH', `/orders/${c.id}`, { split: true }));
    expect(await refusal(join(pos, a, split))).toEqual([409, 'BILL_IS_SPLIT']);
    expect(
      await refusal(
        pos('POST', `/orders/${a.id}/hand-over`, {
          id: newId(),
          version: a.version,
          membershipId: newId(),
        }),
      ),
    ).toEqual([404, 'NOT_FOUND']);
    expect(
      await refusal(pos('POST', `/orders/${a.id}/move`, { id: newId(), tableId: tables[1] })),
    ).toEqual([409, 'TABLE_OCCUPIED']);
  });

  it('protects bills without internet; a PIN opens one, and HQ hears who and when', async () => {
    await ok(cloud('PATCH', `/locations/${loc}`, { protectWaiterBills: true }));
    const line = net();
    const r = await pairedRelay(line);
    const sam = await staffOn(r);
    const other = await staffOn(r, { membershipId: nora, pin: NORA_PIN });
    line.down = true;
    const a = await bill(sam, 1, 1);
    const add = (pos: Pos) => pos('POST', `/orders/${a.id}/lines`, { menuItemId: burger });
    expect(await refusal(add(other))).toEqual([403, 'NOT_YOUR_BILL']);
    expect(
      await refusal(other('POST', `/orders/${a.id}/payments`, { method: 'card', amountMinor: 5 })),
    ).toEqual([403, 'NOT_YOUR_BILL']);
    await ok(other('PATCH', `/orders/${a.id}`, { billRequested: true }));
    await ok(other('POST', `/orders/${a.id}/unlock`, { approval }));
    await ok(add(other), 201);
    const now = await onRelay(sam, a.id);
    await ok(
      sam('POST', `/orders/${a.id}/hand-over`, {
        id: newId(),
        version: now.version,
        membershipId: nora,
      }),
    );
    expect(await refusal(add(sam))).toEqual([403, 'NOT_YOUR_BILL']);
    line.down = false;
    await r.sync.tick();
    await r.sync.tick();
    await same(sam, a.id);
    expect((await cloudMoves()).map((m) => [m.kind, m.byName, m.approvedByName])).toEqual([
      ['unlock', 'Nora', mia.name],
      ['hand_over', ORG_A.staffName, null],
    ]);
    // The setting comes down with HQ's data.
    await ok(cloud('PATCH', `/locations/${loc}`, { protectWaiterBills: false }));
    await r.sync.tick();
    await ok(add(sam), 201);
  });

  it('a change queued offline by whoever had the bill then is taken after a handover', async () => {
    await ok(cloud('PATCH', `/locations/${loc}`, { protectWaiterBills: true }));
    const r = await pairedRelay(net());
    const sam = await staffOn(r);
    const a = await bill(sam, 1, 1);
    const token = async (membershipId: string, pin: string) =>
      (
        await ok<{ accessToken: string }>(
          r.app.inject({
            method: 'POST',
            url: '/api/v1/auth/pin-login',
            headers: { 'x-device-token': ORG_A.deviceToken },
            payload: { membershipId, pin },
          }),
        )
      ).accessToken;
    const samToken = await token(ORG_A.ids.staffMembership, STAFF_PIN);
    const then = new Date();
    await new Promise((done) => setTimeout(done, 30));
    await ok(
      sam('POST', `/orders/${a.id}/hand-over`, {
        id: newId(),
        version: a.version,
        membershipId: nora,
      }),
    );
    await new Promise((done) => setTimeout(done, 30));
    const queued = (at: Date) =>
      r.app.inject({
        method: 'POST',
        url: `/api/v1/orders/${a.id}/lines`,
        headers: {
          ...bearer(samToken),
          'x-device-token': ORG_A.deviceToken,
          'x-occurred-at': at.toISOString(),
          'x-tablet-time': new Date().toISOString(),
        },
        payload: { menuItemId: burger },
      });
    expect((await queued(then)).statusCode).toBe(201);
    expect((await queued(new Date())).json().error.code).toBe('NOT_YOUR_BILL');
  });

  it('a bill set aside holds back what touches it, also from the other bill; replay takes all in order', async () => {
    const r = await pairedRelay(net());
    const pos = await staffOn(r);
    const a = await bill(pos, 1, 2);
    const b = await bill(pos, 2, 1);
    const joined = await ok<Order>(join(pos, a, b));
    await ok(pos('PATCH', `/orders/${b.id}`, { covers: 9 }));
    // The first event of the bill that went cannot be read.
    const [first] = await r.db
      .select()
      .from(sqlite.outbox)
      .where(eq(sqlite.outbox.aggregateId, a.id))
      .orderBy(asc(sqlite.outbox.seq))
      .limit(1);
    const good = first!.payload;
    await r.db
      .update(sqlite.outbox)
      .set({ payload: { type: 'order.opened' } })
      .where(eq(sqlite.outbox.id, first!.id));
    await r.sync.tick();
    await r.sync.tick();
    const held = await quarantine();
    expect(held.map((h) => h.type)).toEqual(
      expect.arrayContaining(['order.opened', 'order.merged', 'order.updated']),
    );
    // Nothing of it was half done: the bill that stays is as it was before.
    expect((await inCloud(b.id)).lines).toHaveLength(1);

    const broken = held.find((h) => h.type === 'order.opened')!;
    await owners.db
      .update(schema.syncQuarantine)
      .set({ payload: good as Record<string, unknown> })
      .where(eq(schema.syncQuarantine.id, broken.id));
    await ok(cloud('POST', `/sync-quarantine/${broken.id}/replay`));
    expect((await quarantine()).every((h) => h.status === 'replayed')).toBe(true);
    const after = await same(pos, b.id);
    expect(after).toMatchObject({ covers: 9, totalMinor: joined.totalMinor });
    await same(pos, a.id);
  });

  it('a Relay that takes over knows the waiter, what was moved and what was printed', async () => {
    await ok(cloud('PATCH', `/locations/${loc}`, { protectWaiterBills: true }));
    const line = net();
    const r = await pairedRelay(line);
    const sam = await staffOn(r);
    const a = await bill(sam, 1, 3);
    await ok(
      sam('POST', `/orders/${a.id}/hand-over`, {
        id: newId(),
        version: a.version,
        membershipId: nora,
      }),
    );
    await ok(sam('POST', `/orders/${a.id}/unlock`, { approval }));
    await r.sync.tick();
    await r.sync.tick();
    const { r: next, code } = await unpairedRelay(net());
    await ok(
      cloud('POST', `/locations/${loc}/relays`, { code, name: 'New PC', replace: true }),
      201,
    );
    expect((await next.pairing.tick()).status).toBe('paired');
    await vi.waitFor(() => expect(next.sync.upload).not.toBeNull());
    expect((await next.sync.tick()).cloud).toBe('ok');
    const pos = await staffOn(next);
    expect(await onRelay(pos, a.id)).toMatchObject({
      serverName: 'Nora',
      serverMembershipId: nora,
    });
    // Sam's open 15 minutes went along too.
    await ok(pos('POST', `/orders/${a.id}/lines`, { menuItemId: burger }), 201);
  });

  it('prints COPY on the second receipt, also after a restart, and the cloud knows it was printed', async () => {
    const r = await pairedRelay(net());
    const pos = await staffOn(r);
    const a = await bill(pos, 1, 1);
    await ok(
      pos('POST', `/orders/${a.id}/payments`, { method: 'card', amountMinor: a.totalMinor }),
      201,
    );
    const print = async (on: Pos, printId = newId()) =>
      (await ok<Receipt>(on('POST', `/orders/${a.id}/receipt/printing`, { printId }))).copy;
    const first = newId();
    expect(await print(pos, first)).toBe(false);
    expect(await print(pos, first)).toBe(false);
    const dir = relayDirs.get(r)!;
    await r.app.close();
    relays.splice(relays.indexOf(r), 1);
    const again = await startRelay(dir, net());
    const back = await staffOn(again);
    expect(await print(back)).toBe(true);
    await vi.waitFor(() => expect(again.sync.upload).not.toBeNull());
    await again.sync.tick();
    await again.sync.tick();
    const [row] = await owners.db.select().from(schema.orders).where(eq(schema.orders.id, a.id));
    expect(row!.receiptPrintId).toBe(first);
    expect(await quarantine()).toEqual([]);
  });
});

describe('cash control at a Relay location (phase 10 part 3)', () => {
  const FLOAT = 10_000;
  const mia = { membershipId: ORG_A.manager!.membershipId, pin: MANAGER_PIN };
  const newNet = (): Net => ({ down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 });
  type Pos = Awaited<ReturnType<typeof staffOn>>;
  const refusal = async (res: ReturnType<Pos>) => {
    const r = await res;
    return [r.statusCode, r.json().error?.code];
  };
  async function bill(pos: Pos, quantity = 1) {
    const o = await ok<Order>(
      pos('POST', '/orders', { locationId: loc, type: 'takeaway', covers: 1 }),
      201,
    );
    await ok(pos('POST', `/orders/${o.id}/lines`, { menuItemId: burger, quantity }), 201);
    return (
      await ok<{ order: Order }>(pos('POST', `/orders/${o.id}/send`, { version: o.version + 1 }))
    ).order;
  }
  const take = async (pos: Pos, o: Order, method: 'cash' | 'card', tipMinor = 0) =>
    (
      await ok<{ payment: { id: string; check?: PaymentCheckState | null } }>(
        pos('POST', `/orders/${o.id}/payments`, {
          method,
          amountMinor: o.totalMinor,
          tipMinor,
          ...(method === 'cash' ? { tenderedMinor: o.totalMinor + tipMinor } : {}),
        }),
        201,
      )
    ).payment;
  const openDrawer = (pos: Pos) =>
    ok<{ id: string }>(pos('POST', `/locations/${loc}/shifts`, { openingFloatMinor: FLOAT }), 201);
  const drawer = async (pos: Pos) =>
    (await ok<{ shift: { id: string } | null }>(pos('GET', `/locations/${loc}/shift`))).shift;
  const checks = () => ok(cloud('PATCH', `/locations/${loc}`, { checkPayments: true }));
  const cashier = `/locations/${loc}/cashier?totals=1`;
  const toCheck = `/locations/${loc}/payments-to-check`;
  const live = async () => {
    const day = await tradingDayAt(owners.db, loc);
    return ok<LiveShifts>(cloud('GET', `/businesses/${biz}/live-shifts?from=${day}&to=${day}`));
  };
  const here = async () => (await live()).venues.find((v) => v.id === loc)!;
  const ask = (countedMinor: number, expectedMinor: number, over: object = {}) => ({
    id: newId(),
    countedMinor,
    seen: { expectedMinor, countedMinor: null },
    reason: 'Left open, keys handed in',
    ...over,
  });
  const close = (shiftId: string, body: object) =>
    cloud('POST', `/shifts/${shiftId}/close-from-hq`, body);
  const code = async (res: ReturnType<typeof cloud>) => {
    const r = await res;
    return [r.statusCode, r.json().error?.code ?? r.json().status];
  };
  const takings = async () =>
    (await journal()).entries.filter((e) => e.sourceType === 'shift_takings');
  const held = async () => (await owners.db.select().from(schema.syncQuarantine)).length;
  const closes = () =>
    owners.db.select().from(schema.hqShiftCloses).orderBy(asc(schema.hqShiftCloses.createdAt));
  const allSent = async (r: Relay) =>
    expect(await r.sync.tick()).toMatchObject({ cloud: 'ok', pending: 0, held: 0 });

  it('shows the same cashier screen and list as the cloud, and checks payments offline, each once', async () => {
    await checks();
    const net = newNet();
    const r = await pairedRelay(net);
    net.down = true;
    const [sam, manager] = [await staffOn(r), await staffOn(r, mia)];
    const shift = await openDrawer(sam);
    const first = await take(sam, await bill(sam, 2), 'cash', 150);
    const second = await take(sam, await bill(sam), 'card');
    expect(first.check).toEqual({ status: 'to_check', checks: [] });
    expect((await take(manager, await bill(sam), 'card')).check).toBeNull();
    await bill(sam, 3);
    await ok(
      manager('POST', `/shifts/${shift.id}/cash`, {
        kind: 'out',
        amountMinor: 700,
        reason: 'Milk',
      }),
    );

    for (const url of [cashier, toCheck, `/locations/${loc}/cashier`])
      expect(await refusal(sam('GET', url))).toEqual([403, 'MISSING_PERMISSION']);
    expect(await refusal(manager('GET', `/locations/${newId()}/cashier`))).toEqual([
      403,
      'OUT_OF_SCOPE',
    ]);
    const hidden = await ok<CashierScreen>(manager('GET', `/locations/${loc}/cashier`));
    expect([hidden.totals, hidden.payments.map((p) => p.amountMinor)]).toEqual([
      null,
      [null, null],
    ]);
    const shown = await ok<CashierScreen>(manager('GET', cashier));
    const x = await ok<ShiftReport>(manager('GET', `/shifts/${shift.id}/report`));
    expect(shown.totals!.expectedMinor).toBe(x.shift.expectedMinor);
    expect(shown.payments).toMatchObject(
      x.payments.map(({ method, count, amountMinor }) => ({ method, count, amountMinor })),
    );
    expect(shown.unpaid).toHaveLength(1);

    // Two at once for one, a problem and then its confirmation for the other: all without internet.
    const say = (id: string, outcome: string, over: object = {}) =>
      manager('POST', `/payments/${id}/check`, { id: newId(), outcome, ...over });
    expect(
      await refusal(
        sam('POST', `/payments/${first.id}/check`, { id: newId(), outcome: 'confirmed' }),
      ),
    ).toEqual([403, 'MISSING_PERMISSION']);
    const race = await Promise.all([say(first.id, 'confirmed'), say(first.id, 'confirmed')]);
    expect(race.map((a) => a.statusCode).sort()).toEqual([200, 409]);
    expect((await say(second.id, 'problem')).statusCode).toBe(400);
    await ok(say(second.id, 'problem', { note: 'Wrong amount' }));
    const onRelay = await ok<PaymentsToCheck>(manager('GET', toCheck));
    expect(onRelay.payments.map((p) => [p.id, p.check.status])).toEqual([[second.id, 'problem']]);
    expect((await ok<Floor>(manager('GET', `/locations/${loc}/floor`))).paymentsToCheck).toBe(1);
    expect((await ok<Floor>(sam('GET', `/locations/${loc}/floor`))).paymentsToCheck).toBeNull();

    // An answer of the cloud is lost on the way: everything is there once, and both sides say the same.
    net.down = false;
    net.loseAnswerOf = net.batches + 2;
    await r.sync.tick();
    await allSent(r);
    const books = await journal();
    expect(await ok(cloud('GET', cashier))).toEqual(await ok(manager('GET', cashier)));
    expect(await ok(cloud('GET', toCheck))).toEqual(await ok(manager('GET', toCheck)));
    expect(await owners.db.select().from(schema.paymentChecks)).toHaveLength(2);

    await ok(say(second.id, 'confirmed'));
    await allSent(r);
    expect(await ok(cloud('GET', toCheck))).toEqual({ payments: [], on: true });
    const after = await journal();
    expect([after.entries.length, after.debits]).toEqual([books.entries.length, books.debits]);
    // Checked on the till only: the cloud does not write what the Relay owns.
    expect(
      await code(
        cloud('POST', `/payments/${second.id}/check`, { id: newId(), outcome: 'confirmed' }),
      ),
    ).toEqual([409, 'RELAY_OWNED']);
  });

  it('closes the drawer HQ asks for on the Relay, once, through a lost answer; the books are the till’s', async () => {
    const net = newNet();
    const r = await pairedRelay(net);
    const [sam, manager] = [await staffOn(r), await staffOn(r, mia)];
    const trade = async () => {
      const shift = await openDrawer(sam);
      await take(sam, await bill(sam, 2), 'cash', 150);
      await ok(
        manager('POST', `/shifts/${shift.id}/cash`, {
          kind: 'in',
          amountMinor: 2_000,
          reason: 'Change',
        }),
      );
      return shift.id;
    };
    const closed = (sourceId: string) =>
      owners.db
        .select({
          source: schema.journalEntries.sourceType,
          day: schema.journalEntries.entryDate,
          code: schema.accounts.code,
          debit: schema.journalLines.debitMinor,
          credit: schema.journalLines.creditMinor,
        })
        .from(schema.journalLines)
        .innerJoin(schema.journalEntries, eq(schema.journalEntries.id, schema.journalLines.entryId))
        .innerJoin(schema.accounts, eq(schema.accounts.id, schema.journalLines.accountId))
        .where(eq(schema.journalEntries.sourceId, sourceId))
        .orderBy(asc(schema.journalEntries.sourceType), asc(schema.accounts.code));

    // One shift closed on the till, $4 short.
    const till = await trade();
    const held1 = (await ok<CashierScreen>(manager('GET', cashier))).totals!.expectedMinor;
    await ok(manager('POST', `/shifts/${till}/count`, { count: { '1': held1 - 400 } }));
    await ok(manager('POST', `/shifts/${till}/close`, {}));

    // The same again, closed from HQ.
    const id = await trade();
    await allSent(r);
    const seen = (await here()).shift!.expectedMinor!;
    expect(seen).toBe(held1);
    const body = ask(seen - 400, seen);
    expect(await code(close(id, body))).toEqual([202, 'waiting']);
    expect(await code(close(id, body))).toEqual([202, 'waiting']); // sent twice
    expect(await code(close(id, ask(seen, seen)))).toEqual([409, 'CLOSE_WAITING']);
    // Asked, not done: the drawer is open on both sides until the Relay has done it.
    expect(await here()).toMatchObject({ closing: { status: 'waiting', handedOver: false } });
    expect((await here()).shift).not.toBeNull();
    expect(await takings()).toHaveLength(1);

    // The Relay hears it with its next batch and closes; the answer to the batch that says so gets lost.
    net.loseAnswerOf = net.batches + 2;
    await r.sync.tick();
    expect(await drawer(sam)).toBeNull();
    await allSent(r);
    await allSent(r);
    expect(await takings()).toHaveLength(2);
    expect(await closed(id)).toEqual(await closed(till));
    expect((await closed(id)).map((l) => l.source)).toContain('shift_close');
    const [past] = (await live()).past;
    expect(past).toMatchObject({
      id,
      closedByName: ORG_A.ownerName,
      hqReason: 'Left open, keys handed in',
      countedMinor: seen - 400,
      differenceMinor: -400,
    });
    expect((await closes()).map((c) => c.status)).toEqual(['done']);
    expect(await ok(cloud('GET', `/shifts/${id}/report`))).toEqual(
      await ok(manager('GET', `/shifts/${id}/report`)),
    );
    expect(await code(close(id, ask(seen, seen)))).toEqual([409, 'SHIFT_CLOSED']);
    expect(await refusal(sam('POST', `/shifts/${id}/count`, { count: { '1': 1 } }))).toEqual([
      409,
      'SHIFT_CLOSED',
    ]);
    expect(await held()).toBe(0);
  });

  it('closes nothing on old figures: cash taken, or the drawer closed, on the Relay while HQ asked', async () => {
    const net = newNet();
    const r = await pairedRelay(net);
    const [sam, manager] = [await staffOn(r), await staffOn(r, mia)];
    const shift = await openDrawer(sam);
    await allSent(r);
    // The internet drops; a guest pays cash. HQ still sees the float only.
    net.down = true;
    const sale = await bill(sam);
    await take(sam, sale, 'cash');
    expect((await here()).shift!.expectedMinor).toBe(FLOAT);
    expect(await code(close(shift.id, ask(FLOAT, FLOAT)))).toEqual([202, 'waiting']);
    net.down = false;
    await allSent(r);
    const no = await here();
    expect(no.closing).toMatchObject({ status: 'refused', handedOver: true });
    expect(no.closing!.detail).toContain('Cash moved meanwhile');
    expect(no.shift!.expectedMinor).toBe(FLOAT + sale.totalMinor);
    expect(await drawer(sam)).not.toBeNull();
    expect(await takings()).toEqual([]);

    // Asked again with what is there now, while the till counts and closes it without internet.
    net.down = true;
    const now = FLOAT + sale.totalMinor;
    expect(await code(close(shift.id, ask(now - 900, now)))).toEqual([202, 'waiting']);
    await ok(manager('POST', `/shifts/${shift.id}/count`, { count: { '1': now } }));
    await ok(manager('POST', `/shifts/${shift.id}/close`, {}));
    net.down = false;
    await allSent(r);
    await allSent(r);
    // The till was first: its count is what both sides have, and it is closed once.
    expect((await closes()).map((c) => c.status)).toEqual(['refused', 'refused']);
    expect((await live()).past).toMatchObject([
      {
        id: shift.id,
        countedMinor: now,
        differenceMinor: 0,
        closedByName: 'Mia Manager',
        hqReason: null,
      },
    ]);
    expect(await takings()).toHaveLength(1);
    expect(await held()).toBe(0);
  });

  it('keeps a closing through a restart before it was sent, and does not ask twice', async () => {
    const net = newNet();
    const r = await pairedRelay(net);
    const sam = await staffOn(r);
    const shift = await openDrawer(sam);
    await allSent(r);
    await ok(close(shift.id, ask(FLOAT + 500, FLOAT)), 202);
    // The Relay closes the drawer, and dies before the cloud hears it.
    const send = r.sync.upload!;
    let n = 0;
    r.sync.upload = async (batch) => {
      if (++n > 1) throw new Error('power cut');
      return send(batch);
    };
    await r.sync.tick();
    expect(await drawer(sam)).toBeNull();
    expect((await here()).shift).not.toBeNull();
    await r.app.close();

    const again = await startRelay(relayDirs.get(r)!, net);
    await vi.waitFor(() => expect(again.sync.upload).not.toBeNull());
    await allSent(again);
    await allSent(again);
    expect((await closes()).map((c) => c.status)).toEqual(['done']);
    expect((await live()).past).toMatchObject([
      { differenceMinor: 500, closedByName: ORG_A.ownerName },
    ]);
    // $5 over is all there is to move: the float stays.
    const { entries } = await journal();
    expect(entries.filter((e) => e.sourceType === 'shift_close')).toHaveLength(1);
    expect(await held()).toBe(0);
  });

  it('asks only a Relay that can answer: reachable, new enough, nothing set aside; and gives up after 5 minutes', async () => {
    const net = newNet();
    const r = await pairedRelay(net);
    const sam = await staffOn(r);
    const shift = await openDrawer(sam);
    await allSent(r);
    const [device] = await owners.db
      .select()
      .from(schema.devices)
      .where(and(eq(schema.devices.kind, 'relay'), eq(schema.devices.locationId, loc)));
    const relay = eq(schema.devices.id, device!.id);
    const silent = new Date(Date.now() - 3 * 60_000);
    await owners.db.update(schema.devices).set({ lastSeenAt: silent }).where(relay);
    expect(await code(close(shift.id, ask(FLOAT, FLOAT)))).toEqual([409, 'RELAY_OFFLINE']);
    await owners.db.update(schema.devices).set({ lastSeenAt: new Date() }).where(relay);
    await owners.db.update(schema.relayStreams).set({ softwareVersion: '0.1.10' });
    expect(await code(close(shift.id, ask(FLOAT, FLOAT)))).toEqual([409, 'RELAY_TOO_OLD']);
    await owners.db.update(schema.relayStreams).set({ softwareVersion: RELAY_VERSION });

    // Asked six minutes ago and never collected: the Relay is not given it any more.
    const [row] = await owners.db
      .select()
      .from(schema.shifts)
      .where(eq(schema.shifts.id, shift.id));
    await owners.db.insert(schema.hqShiftCloses).values({
      id: newId(),
      orgId: row!.orgId,
      businessId: biz,
      locationId: loc,
      shiftId: shift.id,
      countedMinor: FLOAT,
      seenExpectedMinor: FLOAT,
      seenCountedMinor: null,
      reason: 'Left open',
      requestedByMembershipId: ORG_A.ids.ownerMembership,
      requestedByName: ORG_A.ownerName,
      createdAt: new Date(Date.now() - 6 * 60_000),
    });
    expect((await here()).closing).toMatchObject({ status: 'expired', handedOver: false });
    await allSent(r);
    expect(await drawer(sam)).not.toBeNull();
    // It does not stand in the way of a new one.
    await ok(close(shift.id, ask(FLOAT, FLOAT)), 202);
    await allSent(r);
    expect(await drawer(sam)).toBeNull();
    expect((await closes()).map((c) => c.status)).toEqual(['expired', 'done']);
  });

  it('a drawer from an earlier day stops new orders on the Relay too, offline, but not one a tablet queued before', async () => {
    const terminal = await cloudTerminal();
    const shift = await ok<{ id: string }>(
      terminal('POST', `/locations/${loc}/shifts`, { openingFloatMinor: FLOAT }),
      201,
    );
    const early = await bill(terminal as Pos);
    await owners.db.execute(
      sql`update shifts set opened_at = opened_at - interval '24 hours' where id = ${shift.id}`,
    );
    const fresh = { locationId: loc, type: 'takeaway', covers: 1 };
    const inCloud = await terminal('POST', '/orders', fresh);

    const net = newNet();
    const r = await pairedRelay(net);
    net.down = true;
    const sam = await staffOn(r);
    const onRelay = await sam('POST', '/orders', fresh);
    // The same words, the same day.
    expect([onRelay.statusCode, onRelay.json()]).toEqual([409, inCloud.json()]);
    expect(onRelay.json().error.code).toBe('OLD_SHIFT_OPEN');
    const { drawer: open } = await ok<Floor>(sam('GET', `/locations/${loc}/floor`));
    expect(open).toMatchObject({ old: true, day: onRelay.json().error.details.day });

    // One the tablet took when it could not reach the Relay: the guests have been served, so it stands.
    const token = (
      await r.app.inject({
        method: 'POST',
        url: '/api/v1/auth/pin-login',
        headers: { 'x-device-token': ORG_A.deviceToken },
        payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
      })
    ).json().accessToken as string;
    const queued = await r.app.inject({
      method: 'POST',
      url: '/api/v1/orders',
      headers: {
        ...bearer(token),
        'x-device-token': ORG_A.deviceToken,
        'x-command-id': newId(),
        'x-occurred-at': new Date(Date.now() - 60_000).toISOString(),
        'x-tablet-time': new Date().toISOString(),
      },
      payload: { ...fresh, id: newId() },
    });
    expect(queued.statusCode, queued.body).toBe(201);

    // The open bill is changed and paid; counted and closed, orders are taken again.
    await ok(sam('POST', `/orders/${early.id}/lines`, { menuItemId: burger, quantity: 1 }), 201);
    const paid = (await ok<{ order: Order }>(sam('POST', `/orders/${early.id}/send`, {}))).order;
    await take(sam, paid, 'cash');
    await ok(sam('POST', `/shifts/${shift.id}/count`, { count: { '1': FLOAT + paid.totalMinor } }));
    expect(await refusal(sam('POST', '/orders', fresh))).toEqual([409, 'OLD_SHIFT_OPEN']);
    await ok(sam('POST', `/shifts/${shift.id}/close`, {}));
    await ok(sam('POST', '/orders', fresh), 201);
    net.down = false;
    await allSent(r);
    expect(await takings()).toHaveLength(1);
  });

  it('takes what a tablet cut off from the Relay sold while the old drawer was open, once it is back', async () => {
    const table = await ok<{ id: string }>(
      cloud('POST', `/locations/${loc}/tables`, { name: 'T9', seats: 4 }),
      201,
    );
    const r = await pairedRelay(newNet());
    const sam = await staffOn(r);
    await openDrawer(sam);
    await drawerFromYesterday(r);
    // The tablet knows about the drawer before the Relay goes; it shows the notice and takes the order (local-order.ts).
    expect((await ok<Floor>(sam('GET', `/locations/${loc}/floor`))).drawer).toMatchObject({
      old: true,
    });
    const token = (
      await r.app.inject({
        method: 'POST',
        url: '/api/v1/auth/pin-login',
        headers: { 'x-device-token': ORG_A.deviceToken },
        payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
      })
    ).json().accessToken as string;
    const [order, line] = [newId(), newId()];
    const steps: { url: string; payload: object; commandId: string; ago: number }[] = [
      {
        url: '/orders',
        payload: { id: order, locationId: loc, type: 'dine_in', tableId: table.id, covers: 2 },
        commandId: newId(),
        ago: 90_000,
      },
      {
        url: `/orders/${order}/lines`,
        payload: { lineId: line, menuItemId: burger, quantity: 2, modifierOptionIds: [] },
        commandId: newId(),
        ago: 80_000,
      },
      { url: `/orders/${order}/send`, payload: {}, commandId: newId(), ago: 70_000 },
    ];
    // The whole queue twice: its answers got lost the first time.
    for (const step of [...steps, ...steps]) {
      const res = await r.app.inject({
        method: 'POST',
        url: `/api/v1${step.url}`,
        headers: {
          ...bearer(token),
          'x-device-token': ORG_A.deviceToken,
          'x-command-id': step.commandId,
          'x-occurred-at': new Date(Date.now() - step.ago).toISOString(),
          'x-tablet-time': new Date().toISOString(),
        },
        payload: step.payload,
      });
      expect(res.statusCode, res.body).toBeLessThan(300);
    }
    await allSent(r);
    const { orders, lines, tickets } = await cloudState();
    expect(orders.map((o) => [o.id, o.status, o.tableId])).toEqual([[order, 'open', table.id]]);
    expect(lines.map((l) => [l.id, l.status, l.quantity])).toEqual([[line, 'sent', 2]]);
    expect(tickets).toHaveLength(1);
    // The tablet reaches its Relay again: the next order waits for the drawer, as before.
    expect(
      await refusal(sam('POST', '/orders', { locationId: loc, type: 'takeaway', covers: 1 })),
    ).toEqual([409, 'OLD_SHIFT_OPEN']);
  });

  it('a Relay that takes over knows the payments still to be checked, and what was said', async () => {
    await checks();
    const terminal = (await cloudTerminal()) as Pos;
    await openDrawer(terminal);
    const [one, two, three] = [
      await take(terminal, await bill(terminal), 'card'),
      await take(terminal, await bill(terminal), 'cash'),
      await take(terminal, await bill(terminal), 'card'),
    ];
    const sayInCloud = (id: string, body: object) =>
      ok(cloud('POST', `/payments/${id}/check`, { id: newId(), ...body }));
    await sayInCloud(one.id, { outcome: 'confirmed' });
    await sayInCloud(two.id, { outcome: 'problem', note: 'The money is not in the drawer' });

    const r = await pairedRelay(newNet());
    const manager = await staffOn(r, mia);
    const list = await ok<PaymentsToCheck>(manager('GET', toCheck));
    expect(list).toEqual(await ok(cloud('GET', toCheck)));
    expect(list.payments.map((p) => [p.id, p.check.status])).toEqual([
      [two.id, 'problem'],
      [three.id, 'to_check'],
    ]);
    expect(await ok(manager('GET', cashier))).toEqual(await ok(cloud('GET', cashier)));
    for (const id of [two.id, three.id])
      await ok(manager('POST', `/payments/${id}/check`, { id: newId(), outcome: 'confirmed' }));
    await allSent(r);
    expect(await ok(cloud('GET', toCheck))).toEqual({ payments: [], on: true });
    expect(await owners.db.select().from(schema.paymentChecks)).toHaveLength(4);
  });
});

describe('kitchen and waiter at a Relay location (phase 10 part 4)', () => {
  const NORA_PIN = '8642';
  const MIA = { membershipId: ORG_A.manager!.membershipId, pin: MANAGER_PIN };
  const net = (): Net => ({ down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 });
  let tables: string[];
  let nora: string;
  let steak: string;
  let soup: string;
  let beer: string;
  let pass: string;

  const pairKds = async (locationId: string, name: string) => {
    const { code } = await ok<{ code: string }>(
      cloud('POST', '/devices/pairing-codes', { locationId, kind: 'kds', name }),
      201,
    );
    return (
      await ok<{ deviceToken: string }>(
        ctx.app.inject({ method: 'POST', url: '/api/v1/devices/pair', payload: { code } }),
      )
    ).deviceToken;
  };
  beforeEach(async () => {
    const made = async (url: string, body: object) =>
      (await ok<{ id: string }>(cloud('POST', url, body), 201)).id;
    const { taxCategories } = await ok<{ taxCategories: { id: string }[] }>(
      cloud('GET', `/businesses/${biz}/menu`),
    );
    const grill = await made(`/businesses/${biz}/stations`, { name: 'Grill' });
    const bar = await made(`/businesses/${biz}/stations`, { name: 'Bar' });
    const categoryId = await made(`/businesses/${biz}/menu-categories`, { name: 'Kitchen' });
    const item = (name: string, basePriceMinor: number, stationId: string) =>
      made(`/businesses/${biz}/menu-items`, {
        categoryId,
        taxCategoryId: taxCategories[0]!.id,
        name,
        basePriceMinor,
        stationId,
      });
    steak = await item('Steak', 2_450, grill);
    soup = await item('Soup', 799, grill);
    beer = await item('Beer', 533, bar);
    tables = [];
    for (const name of ['1', '2', '3'])
      tables.push(await made(`/locations/${loc}/tables`, { name, area: 'Main' }));
    await ok(
      cloud('POST', '/staff', {
        displayName: 'Nora',
        roleKey: 'staff',
        locationId: loc,
        pin: NORA_PIN,
      }),
      201,
    );
    const [n] = await owners.db
      .select({ id: schema.memberships.id })
      .from(schema.memberships)
      .innerJoin(schema.users, eq(schema.users.id, schema.memberships.userId))
      .where(eq(schema.users.displayName, 'Nora'));
    nora = n!.id;
    pass = await pairKds(loc, 'Pass');
  });

  type Pos = Awaited<ReturnType<typeof staffOn>>;
  const lineOf = (o: { lines: Order['lines'] }, name: string) =>
    o.lines.find((l) => l.name === name)!;
  const at = (o: Order, name: string) => {
    const l = lineOf(o, name);
    return `/kds/tickets/${l.ticketId}/lines/${l.id}`;
  };
  const refusal = async (
    res: Promise<{ statusCode: number; json: () => { error?: { code: string } } }>,
  ) => {
    const r = await res;
    return [r.statusCode, r.json().error?.code];
  };
  /** The till's two waiters and the kitchen screen on one Relay. */
  async function on(r: Relay) {
    const sam = await staffOn(r);
    const kds = (method: 'GET' | 'POST', url: string, body?: unknown, token = pass) =>
      r.app.inject({
        method,
        url: `/api/v1${url}`,
        headers: { 'x-device-token': token },
        payload: body as never,
      });
    const read = (o: { id: string }) => ok<Order>(sam('GET', `/orders/${o.id}`));
    return {
      r,
      sam,
      nora: await staffOn(r, { membershipId: nora, pin: NORA_PIN }),
      mia: await staffOn(r, MIA),
      kds,
      read,
      board: () => ok<KitchenBoard>(kds('GET', '/kds/board')),
      alerts: (who: Pos = sam) => ok<KitchenAlerts>(who('GET', `/locations/${loc}/kitchen-alerts`)),
      step: (o: Order, name: string, from: string, to: string) =>
        kds('POST', `${at(o, name)}/state`, { from, to }),
      bump: (o: Order, name: string) =>
        ok<KitchenTicket>(kds('POST', `/kds/tickets/${lineOf(o, name).ticketId}/bump`)),
      ask: (o: Order, name: string, id = newId(), extra: object = {}) =>
        kds('POST', `${at(o, name)}/cant-make`, { id, reason: 'Sold out', ...extra }),
      withdraw: (o: Order, name: string, id: string) =>
        kds('POST', `${at(o, name)}/cant-make/withdraw`, { id }),
      serve: (o: { id: string }, who: Pos = sam, body: object = { served: true }) =>
        who('POST', `/orders/${o.id}/served`, body),
      keep: (o: Order, name: string, askId: string, who: Pos = sam) =>
        who('POST', `/orders/${o.id}/lines/${lineOf(o, name).id}/keep`, { askId }),
      takeOff: (o: Order, name: string, askId: string, who: Pos = sam) =>
        who('POST', `/orders/${o.id}/lines/${lineOf(o, name).id}/void`, {
          version: o.version,
          askId,
        }),
      async bill(table: number, items: [string, number][], who: Pos = sam) {
        const o = await ok<Order>(
          who('POST', '/orders', {
            locationId: loc,
            type: 'dine_in',
            tableId: tables[table - 1],
            covers: 2,
          }),
          201,
        );
        for (const [menuItemId, quantity] of items)
          await ok(who('POST', `/orders/${o.id}/lines`, { menuItemId, quantity }), 201);
        return (await ok<{ order: Order }>(who('POST', `/orders/${o.id}/send`, {}))).order;
      },
    };
  }
  const restart = async (r: Relay, line: Net) => {
    const dir = relayDirs.get(r)!;
    await r.app.close();
    relays.splice(relays.indexOf(r), 1);
    const back = await startRelay(dir, line);
    await vi.waitFor(() => expect(back.sync.upload).not.toBeNull());
    return back;
  };
  const inCloud = (o: { id: string }) => ok<Order>(cloud('GET', `/orders/${o.id}`));
  const cloudBoard = () =>
    ok<KitchenBoard>(
      ctx.app.inject({
        method: 'GET',
        url: '/api/v1/kds/board',
        headers: { 'x-device-token': pass },
      }),
    );
  const quarantine = () => owners.db.select().from(schema.syncQuarantine);
  /** What a kitchen tap may never change. */
  const books = async () =>
    (
      await owners.db.execute(sql`select (select count(*) from journal_entries) as entries,
        (select count(*) from journal_lines) as entry_lines, (select count(*) from stock_movements) as moves,
        (select count(*) from stock_deduction_issues) as issues, (select count(*) from payments) as payments,
        (select sum(quantity * unit_price_minor) from order_lines) as total,
        (select sum(version) from orders) as versions`)
    ).rows[0];
  const billOnly = (o: Order) => ({
    ...o,
    lines: o.lines.map(({ kitchen: _kitchen, ...l }) => l),
  });
  /** Every ticket as both sides have it. */
  async function sameTickets(r: Relay) {
    const here = (await r.db.select().from(sqlite.liveTickets)).map((t) => ({
      id: t.id,
      orderId: t.orderId,
      status: t.status,
      doneAt: t.doneAt?.toISOString() ?? null,
      bumpedAt: t.bumpedAt?.toISOString() ?? null,
      from: t.splitFromId,
    }));
    const there = (await owners.db.select().from(schema.kitchenTickets)).map((t) => ({
      id: t.id,
      orderId: t.orderId,
      status: t.status,
      doneAt: t.doneAt?.toISOString() ?? null,
      bumpedAt: t.bumpedAt?.toISOString() ?? null,
      from: t.splitFromId,
    }));
    const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
    expect(there.sort(byId)).toEqual(here.sort(byId));
    return here;
  }
  async function synced(r: Relay) {
    for (let i = 0; i < 6; i++) if ((await r.sync.tick()).pending === 0) break;
    expect(await pendingSeqs(r)).toEqual([]);
    expect(await quarantine()).toEqual([]);
  }

  it('takes every tap, undo, bump, recall and "served" offline, once each; the cloud has the same after a lost answer', async () => {
    const line = net();
    const s = await on(await pairedRelay(line, 3));
    const a = await s.bill(1, [
      [steak, 1],
      [soup, 2],
      [beer, 1],
    ]);
    await synced(s.r);
    const asSent = billOnly(await s.read(a));
    const before = await books();
    line.down = true;
    // Two screens tap at once: the item is preparing once, and told once.
    const seqs = (await pendingSeqs(s.r)).length;
    await Promise.all([1, 2].map(() => ok(s.step(a, 'Steak', 'sent', 'preparing'))));
    expect(await pendingSeqs(s.r)).toHaveLength(seqs + 1);
    await ok(s.step(a, 'Steak', 'preparing', 'sent'));
    await ok(s.step(a, 'Steak', 'sent', 'preparing'));
    await ok(s.step(a, 'Steak', 'preparing', 'ready'));
    expect((await s.bump(a, 'Soup')).status).toBe('done');
    const back = await ok<KitchenTicket>(s.kds('POST', '/kds/recall'));
    expect(back).toMatchObject({ status: 'done', bumpedAt: null });
    expect(back.lines.map((l) => [l.name, l.kitchen?.readyAt != null])).toEqual([
      ['Steak', true],
      ['Soup', true],
    ]);
    expect((await ok<KitchenTicket>(s.step(a, 'Soup', 'ready', 'sent'))).status).toBe('new');
    // The last item left tapped ready makes the ticket done, at that moment.
    await ok(s.step(a, 'Soup', 'sent', 'preparing'));
    const done = await ok<KitchenTicket>(s.step(a, 'Soup', 'preparing', 'ready'));
    expect(done.doneAt).toBe(done.lines.find((l) => l.name === 'Soup')!.kitchen!.readyAt);
    expect(
      await refusal(s.serve(a, s.sam, { served: true, lineIds: [lineOf(a, 'Beer').id] })),
    ).toEqual([409, 'NOT_READY']);
    expect((await s.alerts()).bills).toMatchObject([
      { tableName: '1', ready: [{ name: 'Steak' }, { name: 'Soup', quantity: 2 }] },
    ]);
    await Promise.all([ok(s.serve(a, s.nora)), ok(s.serve(a)), ok(s.serve(a))]);
    await ok(s.serve(a, s.sam, { served: false, lineIds: [lineOf(a, 'Soup').id] }));
    const now = await s.read(a);
    expect(lineOf(now, 'Steak').kitchen).toMatchObject({ servedByName: 'Nora' });
    expect(lineOf(now, 'Soup').kitchen).toMatchObject({ servedAt: null, servedByName: null });
    expect(billOnly(now)).toEqual(asSent);
    // A till that had the bill open meanwhile goes on without a conflict.
    await ok(s.sam('PATCH', `/orders/${a.id}`, { version: a.version, covers: 2 }));

    // The venue PC restarts before anything was sent; then the first answer is lost.
    const beforeRestart = await s.read(a);
    const again = await on(await restart(s.r, line));
    expect(await again.read(a)).toEqual(beforeRestart);
    line.down = false;
    line.loseAnswerOf = line.batches + 1;
    await synced(again.r);
    const here = await again.read(a);
    expect(await inCloud(a)).toEqual(here);
    await sameTickets(again.r);
    expect(await books()).toEqual({
      ...before,
      versions: String(Number(before!.versions) + here.version - a.version),
    });
    // Both kitchen screens say the same, start page included.
    const { tickets, toBump, numbers, doneToday, averageTicketSeconds } = await again.board();
    expect(toBump!.map((t) => t.orderId)).toEqual([a.id]);
    expect(await cloudBoard()).toMatchObject({
      tickets,
      toBump,
      numbers,
      doneToday,
      averageTicketSeconds,
    });
    expect(numbers!.map((n) => [n.new, n.preparing, n.ready])).toEqual([
      [1, 0, 0], // Bar: the beer
      [0, 0, 1], // Grill: the soup is not served
      [0, 0, 0],
    ]);
    // The cloud changes nothing of it itself.
    for (const res of [
      ctx.app.inject({
        method: 'POST',
        url: `/api/v1${at(a, 'Beer')}/state`,
        headers: { 'x-device-token': pass },
        payload: { from: 'sent', to: 'preparing' },
      }),
      cloud('POST', `/orders/${a.id}/served`, { served: true }),
      cloud('POST', `/orders/${a.id}/lines/${lineOf(a, 'Beer').id}/keep`, { askId: newId() }),
    ])
      expect(await refusal(res)).toEqual([409, 'RELAY_OWNED']);
  });

  it('"Can\'t make this" offline: sold out, taken off once by two tills, kept, taken back; HQ hears who asked', async () => {
    const line = net();
    const s = await on(await pairedRelay(line));
    await ok(cloud('PATCH', `/locations/${loc}`, { protectWaiterBills: true }));
    await synced(s.r);
    line.down = true;
    const a = await s.bill(1, [
      [steak, 1],
      [soup, 1],
      [beer, 1],
    ]);
    const id = newId();
    // The request sent twice, then another one: one is open.
    await Promise.all([1, 2].map(() => ok(s.ask(a, 'Soup', id, { soldOut: true }))));
    expect(await refusal(s.ask(a, 'Soup'))).toEqual([409, 'ASK_OPEN']);
    expect(await refusal(s.step(a, 'Soup', 'sent', 'preparing'))).toEqual([409, 'ASK_OPEN']);
    const menu = await ok<PosMenu>(s.sam('GET', `/locations/${loc}/menu`));
    expect(menu.categories.flatMap((c) => c.items.map((i) => i.name))).not.toContain('Soup');
    expect((await s.bump(a, 'Steak')).status).toBe('new');
    expect((await s.alerts()).bills).toMatchObject([
      { ready: [{ name: 'Steak' }], asks: [{ name: 'Soup', ask: { id, byName: 'Pass' } }] },
    ]);
    // On a colleague's protected bill it is theirs to take off; anybody may say "keep it" or bring the food.
    const asked = await s.read(a);
    expect(await refusal(s.takeOff(asked, 'Soup', id, s.nora))).toEqual([403, 'NOT_YOUR_BILL']);
    await ok(s.serve(a, s.nora));
    const answers = await Promise.all([
      s.takeOff(asked, 'Soup', id),
      s.takeOff(asked, 'Soup', id),
      s.takeOff(asked, 'Soup', id),
    ]);
    expect(answers.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    let now = await s.read(a);
    expect(now.version).toBe(asked.version + 1);
    expect(lineOf(now, 'Soup')).toMatchObject({
      status: 'void',
      voidReason: 'Sold out',
      voidAskedByName: 'Pass',
      voidApprovedByName: null,
    });
    expect(now.totalMinor).toBeLessThan(asked.totalMinor);
    // The last item left was the soup: the ticket is done.
    expect((await s.board()).tickets.map((t) => t.lines.map((l) => l.name))).toEqual([['Beer']]);
    // Another item: two answers at once, one counts.
    const second = newId();
    await ok(s.ask(now, 'Beer', second));
    const both = await Promise.all([
      s.keep(now, 'Beer', second, s.nora),
      s.withdraw(now, 'Beer', second),
    ]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(await refusal(s.takeOff(now, 'Beer', second))).toEqual([409, 'ASK_ANSWERED']);
    now = await s.read(a);

    line.down = false;
    line.loseAnswerOf = line.batches + 1;
    await synced(s.r);
    expect(await inCloud(a)).toEqual(now);
    await sameTickets(s.r);
    const available = await ok<{ items: { id: string; isAvailable: boolean }[] }>(
      cloud('GET', `/locations/${loc}/item-availability`),
    );
    expect(available.items.find((i) => i.id === soup)!.isAvailable).toBe(false);
    const report = await ok<VoidsRefundsReport>(
      cloud('GET', `/businesses/${biz}/voids-refunds?from=${a.tradingDay}&to=${a.tradingDay}`),
    );
    expect(report.rows).toMatchObject([
      { reason: 'Sold out', askedByName: 'Pass', approvedByName: null, byName: ORG_A.staffName },
    ]);
  });

  it('a paid bill needs a refund: the request ends with it, and the books have the sale and the refund only', async () => {
    const line = net();
    const s = await on(await pairedRelay(line));
    line.down = true;
    const a = await s.bill(1, [
      [steak, 1],
      [soup, 1],
    ]);
    const id = newId();
    await ok(s.ask(a, 'Soup', id));
    const pay = (amountMinor: number) =>
      ok(s.sam('POST', `/orders/${a.id}/payments`, { method: 'card', amountMinor }), 201);
    await pay(a.totalMinor - 100);
    expect(await refusal(s.takeOff(await s.read(a), 'Soup', id))).toEqual([409, 'BELOW_PAID']);
    await pay(100);
    expect(await refusal(s.takeOff(await s.read(a), 'Soup', id))).toEqual([409, 'ORDER_CLOSED']);
    expect((await s.alerts()).bills).toMatchObject([
      { status: 'paid', asks: [{ name: 'Soup', ask: { id } }] },
    ]);
    const refunded = await ok<{ order: Order }>(
      s.mia('POST', `/orders/${a.id}/refunds`, {
        method: 'card',
        reason: 'Sold out',
        lines: [{ lineId: lineOf(a, 'Soup').id, quantity: 1 }],
      }),
      201,
    );
    expect(lineOf(refunded.order, 'Soup').kitchen!.ask).toMatchObject({ status: 'refunded' });
    expect((await s.alerts()).bills).toEqual([]);
    expect((await s.bump(a, 'Steak')).status).toBe('done');
    line.down = false;
    await synced(s.r);
    expect(await inCloud(a)).toEqual(await s.read(a));
    await sameTickets(s.r);
    const entries = await owners.db.select().from(schema.journalEntries);
    expect(entries.map((e) => e.sourceType).sort()).toEqual(['order', 'refund']);
    await withTenant(owners.db, ORG_A.ids.org, async (tx) =>
      expect(await reconcileSales(tx, biz)).toEqual([]),
    );
  });

  it('moves, joins and cuts items with their state, offline; nothing goes back to the kitchen', async () => {
    const line = net();
    const s = await on(await pairedRelay(line, 2));
    line.down = true;
    const a = await s.bill(1, [
      [steak, 3],
      [soup, 1],
    ]);
    const b = await s.bill(2, [[beer, 1]]);
    await ok(s.step(a, 'Steak', 'sent', 'preparing'));
    await ok(s.step(a, 'Steak', 'preparing', 'ready'));
    const { from, to } = await ok<{ from: Order; to: Order }>(
      s.sam('POST', `/orders/${a.id}/move-items`, {
        id: newId(),
        version: a.version,
        toOrderId: b.id,
        toVersion: b.version,
        lines: [{ lineId: lineOf(a, 'Steak').id, quantity: 2 }],
      }),
    );
    expect(lineOf(to, 'Steak').kitchen).toEqual(lineOf(from, 'Steak').kitchen);
    // The screen's old ticket has the soup and the steak that stayed; the part that went is done.
    expect((await s.board()).tickets.map((t) => t.lines.map((l) => [l.name, l.quantity]))).toEqual([
      [
        ['Steak', 1],
        ['Soup', 1],
      ],
      [['Beer', 1]],
    ]);
    // Only the soup goes to a free table: what stays of the first ticket is done.
    const id = newId();
    await ok(s.ask(from, 'Soup', id));
    const third = await ok<{ from: Order; to: Order }>(
      s.sam('POST', `/orders/${a.id}/move-items`, {
        id: newId(),
        version: from.version,
        tableId: tables[2],
        lines: [{ lineId: lineOf(from, 'Soup').id, quantity: 1 }],
      }),
    );
    expect((await s.board()).tickets.map((t) => t.lines.map((l) => l.name)).sort()).toEqual([
      ['Beer'],
      ['Soup'],
    ]);
    expect(lineOf(third.to, 'Soup').kitchen!.ask).toMatchObject({ id, status: 'open' });
    // Joined, and answered on the bill it is on now.
    const joined = await ok<Order>(
      s.sam('POST', `/orders/${third.to.id}/merge`, {
        id: newId(),
        toOrderId: b.id,
        version: third.to.version,
        toVersion: to.version,
      }),
    );
    await ok(s.takeOff(joined, 'Soup', id));
    // A manager voids the last open item of a ticket on another bill.
    const c = await s.bill(3, [
      [steak, 1],
      [soup, 1],
    ]);
    await ok(s.step(c, 'Steak', 'sent', 'preparing'));
    await ok(s.step(c, 'Steak', 'preparing', 'ready'));
    await ok(
      s.mia('POST', `/orders/${c.id}/lines/${lineOf(c, 'Soup').id}/void`, {
        version: c.version,
        reason: 'Guest left',
      }),
    );
    expect((await s.board()).tickets.map((t) => t.lines.map((l) => l.name))).toEqual([['Beer']]);

    line.down = false;
    line.loseAnswerOf = line.batches + 2;
    await synced(s.r);
    for (const o of [a, b, third.to, c]) expect(await inCloud(o)).toEqual(await s.read(o));
    const tickets = await sameTickets(s.r);
    expect(tickets.filter((t) => t.status === 'new')).toHaveLength(1);
    const { tickets: shown, numbers } = await s.board();
    expect(await cloudBoard()).toMatchObject({ tickets: shown, numbers });
  });

  it('refuses the same things as the cloud: another location, a till, a served item, an unknown request', async () => {
    const there = await ok<{ id: string }>(
      cloud('POST', '/locations', { businessId: biz, name: 'Second' }),
      201,
    );
    const other = await pairKds(there.id, 'Other pass');
    const s = await on(await pairedRelay(net()));
    const a = await s.bill(1, [[steak, 1]]);
    const path = `${at(a, 'Steak')}/state`;
    const tap = { from: 'sent', to: 'preparing' };
    expect(await refusal(s.kds('POST', path, tap, other))).toEqual([401, 'DEVICE_UNAUTHORIZED']);
    expect(await refusal(s.kds('POST', path, tap, ORG_A.deviceToken))).toEqual([
      403,
      'NOT_A_KITCHEN_DISPLAY',
    ]);
    for (const path of ['kitchen-alerts', 'failed-prints'])
      expect(await refusal(s.sam('GET', `/locations/${there.id}/${path}`))).toEqual([
        403,
        'OUT_OF_SCOPE',
      ]);
    expect(
      await refusal(
        s.sam('POST', `/locations/${there.id}/failed-prints/retry`, { ids: [newId()] }),
      ),
    ).toEqual([403, 'OUT_OF_SCOPE']);
    expect(await refusal(s.kds('POST', path, { from: 'sent', to: 'ready' }))).toEqual([
      400,
      'VALIDATION_ERROR',
    ]);
    expect(await refusal(s.keep(a, 'Steak', newId()))).toEqual([409, 'ASK_ANSWERED']);
    expect(await refusal(s.takeOff(a, 'Steak', newId()))).toEqual([409, 'ASK_ANSWERED']);
    await s.bump(a, 'Steak');
    expect(await refusal(s.ask(a, 'Steak'))).toEqual([409, 'ITEM_READY']);
    await ok(s.serve(a));
    // Served: the kitchen's undo changes nothing, and recall finds nothing to bring back.
    expect((await ok<KitchenTicket>(s.step(a, 'Steak', 'ready', 'sent'))).status).toBe('done');
    expect(await refusal(s.kds('POST', '/kds/recall'))).toEqual([404, 'NOTHING_TO_RECALL']);
    expect(await refusal(s.serve({ id: newId() }))).toEqual([404, 'NOT_FOUND']);
    expect(JSON.stringify(await s.board())).not.toMatch(/minor|price|total/i);
  });

  it('a finished ticket waits for its bump, offline too: two screens, a tap sent twice, recall, served, voided', async () => {
    const line = net();
    const s = await on(await pairedRelay(line, 2));
    const a = await s.bill(1, [
      [steak, 1],
      [soup, 1],
    ]);
    const b = await s.bill(2, [[steak, 1]]);
    await synced(s.r);
    const asSent = billOnly(await s.read(a));
    const before = await books();
    line.down = true;
    const id = (o: Order) => lineOf(o, 'Steak').ticketId!;
    const steps = (o: Order, from: string, to: string) =>
      s.kds('POST', `/kds/tickets/${id(o)}/steps`, {
        steps: o.lines.map((l) => ({ lineId: l.id, from, to })),
      });
    const bump = (o: Order) => s.kds('POST', `/kds/tickets/${id(o)}/bump`, { ready: true });
    const waiting = async () => (await s.board()).toBump!.map((t) => t.orderId);
    const told = async (o: Order) =>
      (await outbox(s.r)).filter((e) => e.aggregateId === id(o)).map((e) => e.kind);

    await Promise.all([1, 2].map(() => ok(steps(a, 'sent', 'preparing'))));
    expect(await refusal(bump(a))).toEqual([409, 'NOT_READY']);
    const ready = await ok<KitchenTicket>(steps(a, 'preparing', 'ready'));
    expect(ready).toMatchObject({ status: 'done', bumpedAt: null });
    expect((await s.alerts()).bills[0]!.ready).toHaveLength(2);
    expect(await waiting()).toEqual([a.id]);
    // Two screens, and one of them again after it lost the answer.
    const again = { 'x-command-id': newId(), 'x-device-token': pass };
    const url = `/api/v1/kds/tickets/${id(a)}/bump`;
    const send = () =>
      s.r.app.inject({ method: 'POST', url, headers: again, payload: { ready: true } });
    const taps = await Promise.all([ok<KitchenTicket>(bump(a)), ok<KitchenTicket>(send())]);
    expect(taps[0].bumpedAt).toBe(taps[1].bumpedAt);
    const first = taps[0];
    expect(first.doneAt).toBe(ready.doneAt);
    expect(await waiting()).toEqual([]);
    // Brought back; the lost request arrives once more and bumps nothing.
    expect((await ok<KitchenTicket>(s.kds('POST', '/kds/recall'))).id).toBe(id(a));
    await ok(send());
    expect(await waiting()).toEqual([a.id]);
    await ok(bump(a));
    // Four steps of the ticket: started, finished, bumped, brought back, bumped.
    expect(await told(a)).toEqual([
      'ticket.items_changed',
      'ticket.items_changed',
      'ticket.bumped',
      'ticket.recalled',
      'ticket.bumped',
    ]);
    expect(billOnly(await s.read(a))).toEqual(asSent);

    // Served, and "not served after all"; then its only item voided.
    await ok(steps(b, 'sent', 'ready'));
    await ok(s.serve(b));
    expect(await waiting()).toEqual([]);
    await ok(s.serve(b, s.sam, { served: false, lineIds: [lineOf(b, 'Steak').id] }));
    expect(await waiting()).toEqual([b.id]);

    line.down = false;
    line.loseAnswerOf = line.batches + 1;
    await synced(s.r);
    await sameTickets(s.r);
    expect(await books()).toEqual(before);
    const [here, there] = [await s.board(), await cloudBoard()];
    expect(there.toBump).toEqual(here.toBump);
    expect([there.numbers, there.doneToday]).toEqual([here.numbers, here.doneToday]);
    await ok(
      s.mia('POST', `/orders/${b.id}/lines/${lineOf(b, 'Steak').id}/void`, {
        version: b.version,
        reason: 'Cold',
      }),
    );
    expect(await waiting()).toEqual([]);
    // The bill with the bumped food is cancelled: there is nothing to bring back.
    await ok(s.mia('POST', `/orders/${a.id}/cancel`, { version: a.version }));
    expect(await refusal(s.kds('POST', '/kds/recall'))).toEqual([404, 'NOTHING_TO_RECALL']);
    await synced(s.r);
    await sameTickets(s.r);
    expect((await cloudBoard()).toBump).toEqual([]);
  });

  it('an older Relay says only that a ticket was bumped or brought back: its items follow', async () => {
    const line = net();
    const s = await on(await pairedRelay(line));
    line.down = true;
    const a = await s.bill(1, [
      [steak, 1],
      [soup, 1],
    ]);
    const b = await s.bill(2, [[steak, 1]]);
    await s.bump(a, 'Steak');
    await s.bump(b, 'Steak');
    await ok(s.kds('POST', '/kds/recall'));
    // What 0.1.10 would have written.
    for (const row of await outbox(s.r)) {
      const p = structuredClone(row.payload) as {
        type: string;
        ticket?: { status: string; doneAt: string | null; bumpedAt?: string | null };
        tickets?: { bumpedAt?: string | null }[];
        lines?: unknown;
        order?: { lines: { kitchen?: unknown; voidAskedByName?: unknown }[] };
      };
      delete p.lines;
      for (const t of [p.ticket, ...(p.tickets ?? [])]) delete t?.bumpedAt;
      // There a ticket that came back was one to make again.
      if (p.type === 'ticket.recalled') Object.assign(p.ticket!, { status: 'new', doneAt: null });
      for (const l of p.order?.lines ?? []) {
        delete l.kitchen;
        delete l.voidAskedByName;
      }
      await s.r.db
        .update(sqlite.outbox)
        .set({ payload: p as Record<string, unknown> })
        .where(eq(sqlite.outbox.id, row.id));
    }
    line.down = false;
    await synced(s.r);
    const tickets = await owners.db.select().from(schema.kitchenTickets);
    const [done, back] = [a, b].map((o) => tickets.find((t) => t.orderId === o.id)!);
    const at = done!.doneAt!.toISOString();
    expect((await inCloud(a)).lines.map((l) => l.kitchen!.readyAt)).toEqual([at, at]);
    expect((await inCloud(b)).lines.map((l) => l.kitchen!.readyAt)).toEqual([null]);
    // It knows one word for finished and off the screen, so its finished ticket is shown nowhere again.
    expect([done!.status, done!.bumpedAt]).toEqual(['done', done!.doneAt]);
    expect([back!.status, back!.bumpedAt]).toEqual(['new', null]);
    const board = await cloudBoard();
    expect([board.tickets.map((t) => t.orderId), board.toBump]).toEqual([[b.id], []]);
  });

  it('a tap waits behind its bill when that was set aside, and never holds the bill back; replay takes all in order', async () => {
    const s = await on(await pairedRelay(net()));
    const a = await s.bill(1, [[steak, 1]]);
    await s.bump(a, 'Steak');
    await ok(s.serve(a));
    const rows = await outbox(s.r);
    const first = rows.find((e) => e.aggregateId === a.id)!;
    await s.r.db
      .update(sqlite.outbox)
      .set({ payload: { type: 'order.opened' } })
      .where(eq(sqlite.outbox.id, first.id));
    for (let i = 0; i < 4; i++) await s.r.sync.tick();
    const held = await quarantine();
    expect(held.map((h) => h.type)).toEqual(
      expect.arrayContaining(['order.opened', 'ticket.bumped', 'ticket.items_changed']),
    );
    const broken = held.find((h) => h.type === 'order.opened')!;
    await owners.db
      .update(schema.syncQuarantine)
      .set({ payload: first.payload as Record<string, unknown> })
      .where(eq(schema.syncQuarantine.id, broken.id));
    await ok(cloud('POST', `/sync-quarantine/${broken.id}/replay`));
    for (const h of await quarantine())
      if (h.status !== 'replayed') await ok(cloud('POST', `/sync-quarantine/${h.id}/replay`));
    expect((await quarantine()).every((h) => h.status === 'replayed')).toBe(true);
    expect(await inCloud(a)).toEqual(await s.read(a));

    // A tap that cannot be read: the bill it is about goes on and is paid.
    const b = await s.bill(2, [[steak, 1]]);
    await ok(s.step(b, 'Steak', 'sent', 'preparing'));
    const tap = (await outbox(s.r)).filter((e) => e.kind === 'ticket.items_changed').at(-1)!;
    await s.r.db
      .update(sqlite.outbox)
      .set({ payload: { type: 'ticket.items_changed' } })
      .where(eq(sqlite.outbox.id, tap.id));
    await ok(
      s.sam('POST', `/orders/${b.id}/payments`, { method: 'card', amountMinor: b.totalMinor }),
      201,
    );
    for (let i = 0; i < 4; i++) await s.r.sync.tick();
    expect((await quarantine()).filter((h) => h.status !== 'replayed')).toHaveLength(1);
    expect((await inCloud(b)).status).toBe('paid');
    expect(await owners.db.$count(schema.journalEntries)).toBe(1);
  });

  it('a Relay that takes over knows how far each item is, and an open request is answered there', async () => {
    const s = await on(await pairedRelay(net()));
    const a = await s.bill(1, [
      [steak, 1],
      [soup, 1],
      [beer, 1],
    ]);
    const id = newId();
    await ok(s.step(a, 'Steak', 'sent', 'preparing'));
    await ok(s.ask(a, 'Soup', id));
    await s.bump(a, 'Beer');
    await synced(s.r);
    // A ticket the replaced Relay bumped as a whole, before items had a state.
    const old = await s.bill(2, [[steak, 1]]);
    await s.bump(old, 'Steak');
    await synced(s.r);
    await owners.db
      .update(schema.orderLines)
      .set({ kitchen: null })
      .where(eq(schema.orderLines.orderId, old.id));
    const next = await on(await replacedRelay(net()));
    expect(await next.read(a)).toEqual(await inCloud(a));
    const [bumped] = (await next.read(old)).lines;
    expect(bumped!.kitchen!.readyAt).not.toBeNull();
    // The whole-ticket bump is not told as new food of every table: it is ready, and can be served.
    await ok(next.serve(old));
    expect((await next.board()).tickets).toHaveLength(1);
    const off = await ok<Order>(next.takeOff(await next.read(a), 'Soup', id));
    expect(lineOf(off, 'Soup').voidAskedByName).toBe('Pass');
    await ok(next.step(a, 'Steak', 'preparing', 'ready'));
    // What was bumped on the replaced Relay stays off the screen; what was finished here waits.
    const shown = await next.board();
    expect(shown.tickets).toEqual([]);
    expect(shown.toBump!.map((t) => t.lines[0]!.name)).toEqual(['Steak']);
    await synced(next.r);
    expect(await inCloud(a)).toEqual(await next.read(a));
    await sameTickets(next.r);
  });

  describe('a Relay that takes over, and bills paid before their food was done', () => {
    const FLOAT = 10_000;
    const hq = () => ok<HqKitchenBoard>(cloud('GET', `/locations/${loc}/kitchen-board`));
    const pay = async (pos: Pos, o: { id: string }, method: 'cash' | 'card' = 'card') => {
      const { balanceMinor } = await ok<Order>(pos('GET', `/orders/${o.id}`));
      const tendered = method === 'cash' ? { tenderedMinor: balanceMinor } : {};
      const paid = { method, amountMinor: balanceMinor, ...tendered };
      await ok(pos('POST', `/orders/${o.id}/payments`, paid), 201);
      return balanceMinor;
    };
    const idsOf = (tickets: readonly { id: string }[]) => tickets.map((t) => t.id);
    /** What HQ shows, the Relay's kitchen screen and till show too. */
    async function sameAsHq(s: Awaited<ReturnType<typeof on>>) {
      const [there, here] = [await hq(), await s.board()];
      expect(here.tickets).toEqual(there.tickets);
      expect(here.toBump).toEqual(there.toBump);
      const waiting = (await s.alerts()).bills.filter((b) => b.ready.length > 0);
      expect(waiting.map((b) => b.orderId).sort()).toEqual(
        there.readyTickets.map((t) => t.orderId).sort(),
      );
      return there;
    }

    it('has every ticket that is not finished, and they are finished there', async () => {
      const old = await on(await pairedRelay(net()));
      const { sam } = old;
      // Paid first: one is being cooked, one is on the pass, one was bumped and waits for the waiter.
      const cooking = await old.bill(1, [
        [steak, 1],
        [beer, 1],
      ]);
      const onPass = await old.bill(2, [[soup, 1]]);
      const bumped = await old.bill(3, [[steak, 1]]);
      for (const o of [cooking, onPass, bumped]) await pay(sam, o);
      await ok(old.step(cooking, 'Steak', 'sent', 'preparing'));
      await ok(old.step(onPass, 'Soup', 'sent', 'preparing'));
      await ok(old.step(onPass, 'Soup', 'preparing', 'ready'));
      await old.bump(bumped, 'Steak');
      // Nothing left to do for these two: one was served after it was paid, one eaten before.
      const served = await old.bill(1, [[beer, 1]]);
      await pay(sam, served);
      await old.bump(served, 'Beer');
      await ok(old.serve(served));
      const eaten = await old.bill(2, [[beer, 1]]);
      await old.bump(eaten, 'Beer');
      await pay(sam, eaten);
      await synced(old.r);
      const shown = await sameAsHq(old);
      expect([shown.tickets.length, shown.toBump.length, shown.readyTickets.length]).toEqual([
        2, 1, 2,
      ]);
      const before = await books();

      const s = await on(await replacedRelay(net()));
      expect(await sameAsHq(s)).toMatchObject({
        tickets: shown.tickets,
        toBump: shown.toBump,
        readyTickets: shown.readyTickets,
      });
      for (const o of [cooking, onPass, bumped]) expect(await s.read(o)).toEqual(await inCloud(o));
      for (const o of [served, eaten])
        expect(await refusal(s.sam('GET', `/orders/${o.id}`))).toEqual([404, 'NOT_FOUND']);

      // Finished there: on the kitchen screen, by a tap in HQ, and by the waiter.
      await s.bump(cooking, 'Steak');
      await s.bump(cooking, 'Beer');
      const url = `/locations/${loc}/kitchen-tickets/${lineOf(onPass, 'Soup').ticketId}/bump`;
      await ok(cloud('POST', url, {}), 202);
      await synced(s.r);
      for (const o of [cooking, onPass, bumped]) await ok(s.serve(o));
      await synced(s.r);
      const after = await sameAsHq(s);
      expect([after.tickets, after.toBump, after.readyTickets]).toEqual([[], [], []]);
      for (const o of [cooking, onPass, bumped]) expect(await inCloud(o)).toEqual(await s.read(o));
      expect(await books()).toEqual(before);
    });

    it('from the cloud: the bill is in no drawer and no report there, and is refunded once', async () => {
      const terminal = (await cloudTerminal()) as Pos;
      const drawer = (pos: Pos) =>
        ok<{ id: string }>(
          pos('POST', `/locations/${loc}/shifts`, { openingFloatMinor: FLOAT }),
          201,
        );
      const first = await drawer(terminal);
      const o = await ok<Order>(
        terminal('POST', '/orders', {
          locationId: loc,
          type: 'dine_in',
          tableId: tables[0],
          covers: 2,
        }),
        201,
      );
      const line = { version: o.version, menuItemId: steak, quantity: 1 };
      await ok(terminal('POST', `/orders/${o.id}/lines`, line), 201);
      await ok(terminal('POST', `/orders/${o.id}/send`, { version: o.version + 1 }));
      const total = await pay(terminal, o, 'cash');
      await ok(terminal('POST', `/shifts/${first.id}/count`, { count: { '1': FLOAT + total } }));
      await ok(terminal('POST', `/shifts/${first.id}/close`, {}));
      const before = await books();

      const s = await on(await pairedRelay(net()));
      expect(idsOf((await sameAsHq(s)).tickets)).toHaveLength(1);
      expect(await books()).toEqual(before);
      const second = await drawer(s.sam);
      const x = await ok<ShiftReport>(s.mia('GET', `/shifts/${second.id}/report`));
      expect([x.orders, x.payments.map((p) => p.count), x.shift.expectedMinor]).toEqual([
        0,
        [0, 0],
        FLOAT,
      ]);

      const back = () =>
        s.mia('POST', `/orders/${o.id}/refunds`, { method: 'cash', reason: 'Cold' });
      await ok(back(), 201);
      expect((await back()).statusCode).toBe(409);
      const count = await ok<{ expectedMinor: number }>(
        s.sam('POST', `/shifts/${second.id}/count`, { count: { '1': FLOAT - total } }),
      );
      expect(count.expectedMinor).toBe(FLOAT - total);
      await synced(s.r);
      expect((await inCloud(o)).refundedMinor).toBe(total);
      const { debits, credits } = await journal();
      expect(debits).toBe(credits);
    });

    it('takes the newest 500 where nobody ever finishes a ticket, and every open bill', async () => {
      const terminal = (await cloudTerminal()) as Pos;
      const open = await ok<Order>(
        terminal('POST', '/orders', { locationId: loc, type: 'takeaway', covers: 1 }),
        201,
      );
      const [like] = await owners.db
        .select()
        .from(schema.orders)
        .where(eq(schema.orders.id, open.id));
      const old = Array.from({ length: 503 }, (_, i) => {
        const at = new Date(Date.now() - (i + 1) * 60_000);
        const order = { ...like!, id: newId(), orderNumber: 1_000 + i, openedAt: at };
        return { ...order, status: 'paid', closedAt: at };
      });
      await owners.db.insert(schema.orders).values(old);
      await owners.db
        .insert(schema.kitchenTickets)
        .values(
          old.map((o) => ({ orgId: o.orgId, locationId: loc, orderId: o.id, sentAt: o.openedAt })),
        );
      const r = await pairedRelay(net());
      const held = (await r.db.select().from(sqlite.liveOrders)).map((o) => o.orderNumber);
      expect(held.sort((a, b) => a - b)).toEqual([
        open.orderNumber,
        ...old.slice(0, 500).map((o) => o.orderNumber),
      ]);
    });
  });

  // ─── a PC that is paired again ────────────────────────────────────────────

  describe('a PC that was replaced and is paired again (docs/repair-settings-kitchen-plan.md)', () => {
    const card = (pos: Pos, o: { id: string; balanceMinor: number }) =>
      pos('POST', `/orders/${o.id}/payments`, { method: 'card', amountMinor: o.balanceMinor });
    const cash = (pos: Pos, o: { id: string; balanceMinor: number }) =>
      pos('POST', `/orders/${o.id}/payments`, {
        method: 'cash',
        amountMinor: o.balanceMinor,
        tenderedMinor: o.balanceMinor,
      });
    const drawer = (pos: Pos) =>
      ok<{ id: string }>(
        pos('POST', `/locations/${loc}/shifts`, { openingFloatMinor: 10_000 }),
        201,
      );
    const floor = (pos: Pos) => ok<Floor>(pos('GET', `/locations/${loc}/floor`));
    const heldBills = (pos: Pos) => ok<HeldBills>(pos('GET', `/locations/${loc}/held-bills`));
    const sentAway = async (r: Relay) => {
      for (let i = 0; i < 6; i++) if ((await r.sync.tick()).pending === 0) break;
      expect(await pendingSeqs(r)).toEqual([]);
    };
    const waiting = () =>
      ok<{ events: { id: string; type: string; reasonCode: string; aggregateId: string }[] }>(
        cloud('GET', '/sync-quarantine'),
      );
    const taken = async (orderId: string) =>
      (await owners.db.select().from(schema.payments)).filter((p) => p.orderId === orderId);
    const moment = () => new Promise((resolve) => setTimeout(resolve, 5));

    it('takes no second card payment for a bill the other PC was paid', async () => {
      const line = net();
      const a = await on(await pairedRelay(line));
      const o = await a.bill(1, [[steak, 1]]);
      await synced(a.r);

      const b = await on(await replacedRelay(net()));
      await ok(card(b.sam, await b.read(o)), 201);
      await synced(b.r);

      expect((await pairedAgain(a.r, line)).cloud).toBe('ok');
      const again = await on(a.r);
      expect(await refusal(card(again.sam, o))).toEqual([409, 'ORDER_CLOSED']);
      expect(await again.read(o)).toEqual(await inCloud(o));
      await synced(again.r);
      expect((await owners.db.select().from(schema.payments)).length).toBe(1);
      expect((await journal()).entries.map((e) => e.sourceType)).toEqual(['order']);
    });

    it('shows every old bill, its tickets and its drawer as they are now', async () => {
      const line = net();
      const a = await on(await pairedRelay(line));
      const first = await drawer(a.sam);
      const [changed, joined, cancelled] = [
        await a.bill(1, [[steak, 1]]),
        await a.bill(2, [[soup, 2]]),
        await a.bill(3, [[beer, 1]]),
      ];
      const untouched = await ok<Order>(
        a.sam('POST', '/orders', { locationId: loc, type: 'takeaway', covers: 1 }),
        201,
      );
      await synced(a.r);

      const b = await on(await replacedRelay(net()));
      await ok(
        b.sam('POST', `/orders/${changed.id}/lines`, { menuItemId: soup, quantity: 1 }),
        201,
      );
      await ok(b.sam('POST', `/orders/${changed.id}/send`, {}));
      const [from, to] = [await b.read(joined), await b.read(changed)];
      await ok(
        b.sam('POST', `/orders/${from.id}/merge`, {
          id: newId(),
          toOrderId: to.id,
          version: from.version,
          toVersion: to.version,
        }),
      );
      await b.bump(await b.read(changed), 'Steak');
      await ok(
        b.mia('POST', `/orders/${cancelled.id}/cancel`, {
          version: cancelled.version,
          reason: 'Left',
        }),
      );
      const eaten = await b.bill(3, [[beer, 1]]);
      await b.bump(eaten, 'Beer');
      await ok(b.serve(eaten));
      const due = await b.read(eaten);
      await ok(cash(b.sam, due), 201);
      const count = { '1': 10_000 + due.balanceMinor };
      await ok(b.sam('POST', `/shifts/${first.id}/count`, { count }));
      await ok(b.sam('POST', `/shifts/${first.id}/close`, {}));
      const second = await drawer(b.sam);
      await synced(b.r);

      await pairedAgain(a.r, line);
      const s = await on(a.r);
      for (const o of [changed, joined, cancelled, untouched])
        expect(await s.read(o)).toEqual(await inCloud(o));
      expect((await s.read(joined)).mergedInto?.orderId).toBe(changed.id);
      const [there, here] = [
        await ok<HqKitchenBoard>(cloud('GET', `/locations/${loc}/kitchen-board`)),
        await s.board(),
      ];
      expect(here.tickets).toEqual(there.tickets);
      expect(here.toBump).toEqual(there.toBump);
      // The drawer it left open was counted and closed on the other PC; the one open there is open here.
      expect(await ok(s.mia('GET', `/shifts/${first.id}`))).toMatchObject({
        status: 'closed',
        countedMinor: 10_000 + due.balanceMinor,
      });
      const now = await ok<{ shift: { id: string } }>(s.sam('GET', `/locations/${loc}/shift`));
      expect(now.shift.id).toBe(second.id);
      expect((await floor(s.sam)).heldBills).toEqual({ compare: 0, conflict: 0 });
      // And all of it goes on: the joined bill is paid in cash, once.
      await ok(cash(s.sam, await s.read(changed)), 201);
      await synced(s.r);
      for (const o of [changed, joined, cancelled, untouched])
        expect(await inCloud(o)).toEqual(await s.read(o));
      const { debits, credits } = await journal();
      expect(debits).toBe(credits);
    });

    it('keeps old bills shut while the line is down, also after a restart; new orders go on', async () => {
      const line = net();
      const a = await on(await pairedRelay(line));
      const o = await a.bill(1, [[steak, 1]]);
      const paid = await a.bill(2, [[beer, 1]]);
      await a.bump(paid, 'Beer');
      await ok(a.serve(paid));
      await ok(card(a.sam, paid), 201);
      await synced(a.r);
      const b = await on(await replacedRelay(net()));
      await ok(card(b.sam, await b.read(o)), 201);
      await b.bump(o, 'Steak');
      await ok(b.serve(o));
      // Opened after both were paid: the first answer after pairing brings this drawer, and not those bills.
      const shift = await drawer(b.sam);
      await synced(b.r);

      line.cut = /\/relay\/compare$/;
      expect((await pairedAgain(a.r, line)).cloud).toBe('down');
      const shut = async (r: Relay) => {
        const s = await on(r);
        const seen = await s.read(o);
        expect(seen.hold).toMatchObject({ why: 'compare' });
        expect(seen.hold!.message).toContain('compared with Tably');
        const refused = [409, 'BILL_NOT_COMPARED'];
        const full = await s.read(paid);
        for (const res of [
          card(s.sam, o),
          s.sam('POST', `/orders/${o.id}/lines`, { menuItemId: beer, quantity: 1 }),
          s.sam('PATCH', `/orders/${o.id}`, { billRequested: true }),
          s.sam('POST', `/orders/${o.id}/move`, { tableId: tables[2] }),
          s.mia('POST', `/orders/${o.id}/cancel`, { version: o.version, reason: 'Left' }),
          s.mia('POST', `/orders/${paid.id}/refunds`, { method: 'card', reason: 'Cold' }),
          s.sam('POST', `/orders/${o.id}/receipt/printing`, {}),
          s.sam('POST', `/orders/${paid.id}/receipt/print`, {}),
          s.serve(o),
        ])
          expect(await refusal(res)).toEqual(refused);
        // Its ticket is not in the kitchen, so there is nothing to tap.
        const { ticketId } = lineOf(o, 'Steak');
        expect((await s.kds('POST', `/kds/tickets/${ticketId}/bump`)).statusCode).toBe(404);
        expect(await s.read(o)).toEqual(seen);
        expect(await s.read(paid)).toEqual(full);
        const shown = await floor(s.sam);
        expect(shown.heldBills).toEqual({ compare: 2, conflict: 0 });
        expect((await s.board()).tickets.map((t) => t.orderId)).not.toContain(o.id);
        const list = await heldBills(s.sam);
        expect(list.bills.map((x) => [x.orderId, x.why]).sort()).toEqual(
          [
            [o.id, 'compare'],
            [paid.id, 'compare'],
          ].sort(),
        );
        return s;
      };
      await shut(a.r);
      line.down = true;
      const s = await shut(await restart(a.r, line));
      // New guests at the same table, without internet: ordered, cooked and paid, in the drawer that was taken over.
      const fresh = await s.bill(1, [[soup, 1]]);
      expect((await floor(s.sam)).tables.find((t) => t.id === tables[0])!.order!.id).toBe(fresh.id);
      await s.bump(fresh, 'Soup');
      await ok(cash(s.sam, await s.read(fresh)), 201);
      const open = await ok<{ shift: { id: string } }>(s.sam('GET', `/locations/${loc}/shift`));
      expect(open.shift.id).toBe(shift.id);

      line.down = false;
      line.cut = undefined;
      await synced(s.r);
      for (const x of [o, paid, fresh]) expect(await s.read(x)).toEqual(await inCloud(x));
      expect(await refusal(card(s.sam, o))).toEqual([409, 'ORDER_CLOSED']);
      expect((await floor(s.sam)).heldBills).toEqual({ compare: 0, conflict: 0 });
      expect(await taken(o.id)).toHaveLength(1);
    });

    it('sends what the old PC had not sent first, and nothing of it is lost', async () => {
      const line = net();
      const a = await on(await pairedRelay(line));
      const shift = await drawer(a.sam);
      const o = await a.bill(1, [[steak, 1]]);
      await synced(a.r);
      line.down = true;
      await ok(cash(a.sam, o), 201);
      const late = await a.bill(2, [[beer, 1]]);
      await ok(
        a.sam('POST', `/shifts/${shift.id}/cash`, {
          kind: 'in',
          amountMinor: 1_000,
          reason: 'Change',
        }),
      );
      await moment();
      const b = await on(await replacedRelay(net()));
      expect((await b.read(o)).status).toBe('open');

      await pairedAgain(a.r, line);
      const s = await on(a.r);
      expect(await quarantine()).toEqual([]);
      for (const x of [o, late]) expect(await s.read(x)).toEqual(await inCloud(x));
      expect((await s.read(o)).status).toBe('paid');
      const x = await ok<ShiftReport>(s.mia('GET', `/shifts/${shift.id}/report`));
      expect(x.shift.expectedMinor).toBe(10_000 + 1_000 + o.balanceMinor);
      expect(await taken(o.id)).toHaveLength(1);
      // The PC that was running meanwhile hears of it too, before it takes the money again (it is replaced by now).
      expect((await journal()).entries.map((e) => e.sourceType).sort()).toEqual([
        'cash_movement',
        'order',
      ]);
    });

    it('tells the Relay that is running about a payment the replaced one sends late', async () => {
      const line = net();
      const a = await on(await pairedRelay(line));
      const o = await a.bill(1, [[steak, 1]]);
      await synced(a.r);
      line.down = true;
      await ok(card(a.sam, o), 201);
      await moment();
      const b = await on(await replacedRelay(net()));
      const other = await b.bill(2, [[beer, 1]]);
      await synced(b.r);
      line.down = false;
      await a.r.sync.tick();
      expect((await inCloud(o)).status).toBe('paid');
      expect((await b.read(o)).status).toBe('open');

      await synced(b.r);
      expect(await refusal(card(b.sam, o))).toEqual([409, 'ORDER_CLOSED']);
      expect(await b.read(o)).toEqual(await inCloud(o));
      // What nobody else touched goes on as it was.
      await ok(card(b.sam, await b.read(other)), 201);
      await synced(b.r);
      expect(await taken(o.id)).toHaveLength(1);
    });

    it('never writes a late change over a newer bill, and keeps both', async () => {
      const line = net();
      const a = await on(await pairedRelay(line));
      const o = await a.bill(1, [[steak, 1]]);
      await synced(a.r);
      line.down = true;
      await ok(a.sam('POST', `/orders/${o.id}/lines`, { menuItemId: beer, quantity: 1 }), 201);
      await ok(a.sam('POST', `/orders/${o.id}/send`, {}));
      await moment();
      const b = await on(await replacedRelay(net()));
      await ok(card(b.sam, await b.read(o)), 201);
      await synced(b.r);
      const paid = await inCloud(o);

      await pairedAgain(a.r, line);
      expect(await inCloud(o)).toEqual(paid);
      expect((await waiting()).events.map((e) => [e.type, e.reasonCode])).toEqual([
        ['order.items_added', 'CHANGED_ELSEWHERE'],
        ['order.sent', 'HELD_BEHIND'],
      ]);
      const s = await on(a.r);
      // The till shows the bill as Tably has it, paid; what this PC had more is kept beside it.
      const { hold, ...seen } = await s.read(o);
      expect(seen).toEqual(paid);
      expect(hold?.why).toBe('conflict');
      expect(await refusal(card(s.sam, o))).toEqual([409, 'BILL_CONFLICT']);
      const [kept] = await s.r.db.select().from(sqlite.liveHolds);
      const own = (kept!.data as { bill: { order: OrderState } }).bill.order;
      expect(own.lines.map((l) => l.name).sort()).toEqual(['Beer', 'Steak']);
    });

    it('a bill paid on both PCs is kept on both, shut, until a manager settles it in HQ', async () => {
      const line = net();
      const a = await on(await pairedRelay(line));
      const o = await a.bill(1, [[steak, 1]]);
      await synced(a.r);
      line.down = true;
      const b = await on(await replacedRelay(net()));
      await moment();
      // Nobody told the old till: the guest's card is charged there, and a new bill is made.
      await ok(card(a.sam, o), 201);
      const only = await a.bill(2, [[beer, 2]]);
      await ok(card(b.sam, await b.read(o)), 201);
      const same = await b.bill(3, [[soup, 1]]);
      expect(same.orderNumber).toBe(only.orderNumber);
      await synced(b.r);

      await pairedAgain(a.r, line);
      const s = await on(a.r);
      const seen = await s.read(o);
      expect(seen).toMatchObject({ status: 'paid', hold: { why: 'conflict' } });
      expect(seen.hold!.message).toMatch(/HQ.*sync/);
      for (const res of [
        card(s.sam, { ...o }),
        s.mia('POST', `/orders/${o.id}/refunds`, { method: 'card', reason: 'Twice' }),
        card(s.sam, only),
      ])
        expect(await refusal(res)).toEqual([409, 'BILL_CONFLICT']);
      expect((await floor(s.sam)).heldBills).toEqual({ compare: 0, conflict: 2 });
      const list = await heldBills(s.sam);
      expect(list.bills.find((x) => x.orderId === o.id)).toMatchObject({
        why: 'conflict',
        hereMinor: o.balanceMinor,
        tably: { status: 'paid', paidMinor: o.balanceMinor },
      });
      expect(list.bills.find((x) => x.orderId === only.id)).toMatchObject({ tably: null });
      // Both records are there: one in Tably's books, one on this PC and with HQ.
      expect(await taken(o.id)).toHaveLength(1);
      const kept = (await s.r.db.select().from(sqlite.liveHolds)).find((h) => h.id === o.id);
      const own = (kept!.data as { bill: { payments: { record: { id: string } }[] } }).bill
        .payments;
      expect(own).toHaveLength(1);
      expect(own[0]!.record.id).not.toBe((await taken(o.id))[0]!.id);
      // The other PC's bill with the same number came along, and its table is its own.
      expect(await s.read(same)).toEqual(await inCloud(same));
      const before = await books();

      // The payment cannot be booked a second time; what only the old PC knew can.
      const held = (await waiting()).events;
      const payment = held.find((e) => e.type === 'payment.captured')!;
      expect(payment).toMatchObject({
        orderNumber: o.orderNumber,
        moneyMinor: o.balanceMinor,
        canKeep: true,
      });
      const again = await ok<{ error: { code: string } | null }>(
        cloud('POST', `/sync-quarantine/${payment.id}/replay`, {}),
      );
      expect(again.error!.code).toBe('CHANGED_ELSEWHERE');
      expect(
        (await cloud('POST', `/sync-quarantine/${payment.id}/keep`, { reason: ' ' })).statusCode,
      ).toBe(400);
      await ok(
        cloud('POST', `/sync-quarantine/${payment.id}/keep`, {
          reason: 'Given back on the card machine',
        }),
      );
      expect(await books()).toEqual(before);
      const closed = (await quarantine()).filter((q) => q.aggregateId === o.id);
      expect(closed.map((q) => [q.status, q.keptReason, q.resolvedByName])).toEqual([
        ['replayed', 'Given back on the card machine', expect.any(String)],
      ]);
      await sentAway(s.r);
      expect(await s.read(o)).toEqual(await inCloud(o));
      expect((await floor(s.sam)).heldBills).toEqual({ compare: 0, conflict: 1 });
      expect(await taken(o.id)).toHaveLength(1);

      // The bill only the old PC knew is taken in, under a free number, and is an ordinary one from then on.
      const [opened] = held.filter((e) => e.aggregateId === only.id);
      const took = await ok<{ error: unknown }>(
        cloud('POST', `/sync-quarantine/${opened!.id}/replay`, {}),
      );
      expect(took.error).toBeNull();
      await sentAway(s.r);
      expect(await s.read(only)).toEqual(await inCloud(only));
      expect((await s.read(only)).orderNumber).toBe(only.orderNumber + 1_000);
      expect((await floor(s.sam)).heldBills).toEqual({ compare: 0, conflict: 0 });
      await ok(card(s.sam, await s.read(only)), 201);
      await sentAway(s.r);
      expect(await taken(only.id)).toHaveLength(1);
    });

    it('a bill only the old PC had, which HQ does not take, stays there to look at and shut', async () => {
      const line = net();
      const a = await on(await pairedRelay(line));
      line.down = true;
      const b = await on(await replacedRelay(net()));
      await moment();
      const only = await a.bill(1, [[beer, 1]]);
      await ok(card(a.sam, only), 201);
      await pairedAgain(a.r, line);
      const s = await on(a.r);
      expect((await floor(s.sam)).heldBills).toEqual({ compare: 0, conflict: 1 });

      const [opened] = (await waiting()).events.filter((e) => e.aggregateId === only.id);
      await ok(cloud('POST', `/sync-quarantine/${opened!.id}/keep`, { reason: 'A test bill' }));
      await sentAway(s.r);
      expect((await waiting()).events).toEqual([]);
      expect((await floor(s.sam)).heldBills).toEqual({ compare: 0, conflict: 0 });
      // Nothing was booked and nothing is lost: this PC still has it, with its payment.
      expect(await taken(only.id)).toEqual([]);
      const seen = await s.read(only);
      expect(seen).toMatchObject({ status: 'paid', hold: { why: 'settled' } });
      expect(
        await refusal(
          s.mia('POST', `/orders/${only.id}/refunds`, { method: 'card', reason: 'Again' }),
        ),
      ).toEqual([409, 'BILL_SETTLED']);
      void b;
    });

    it('a drawer moved on both PCs keeps both records', async () => {
      const line = net();
      const a = await on(await pairedRelay(line));
      const shift = await drawer(a.sam);
      await synced(a.r);
      line.down = true;
      const b = await on(await replacedRelay(net()));
      await moment();
      const move = (pos: Pos, amountMinor: number, reason: string) =>
        ok(pos('POST', `/shifts/${shift.id}/cash`, { kind: 'in', amountMinor, reason }));
      await move(a.sam, 700, 'Old PC');
      await move(b.sam, 300, 'New PC');
      await synced(b.r);

      await pairedAgain(a.r, line);
      const s = await on(a.r);
      const { shift: open } = await ok<{ shift: Shift }>(s.sam('GET', `/locations/${loc}/shift`));
      expect(open.id).toBe(shift.id);
      // The drawer is Tably's; the other PC's cash is kept beside it, and the till says so.
      expect(open.movements.map((m) => m.reason)).toEqual(['New PC']);
      expect((await heldBills(s.sam)).drawer).toMatch(/HQ.*sync/);
      const [kept] = await s.r.db.select().from(sqlite.liveHolds);
      const own = (kept!.data as { movements: { reason: string }[] }).movements;
      expect(own.map((m) => m.reason)).toEqual(['Old PC']);
      const [held] = (await waiting()).events;
      expect([held!.type, held!.reasonCode]).toEqual(['cash.moved', 'AFTER_REVOCATION']);
      await ok(cloud('POST', `/sync-quarantine/${held!.id}/replay`, {}));
      await sentAway(s.r);
      expect((await heldBills(s.sam)).drawer).toBeNull();
      const there = await ok<Shift>(cloud('GET', `/shifts/${shift.id}`));
      expect(there.movements.map((m) => m.reason).sort()).toEqual(['New PC', 'Old PC']);
      const now = await ok<{ shift: Shift }>(s.sam('GET', `/locations/${loc}/shift`));
      expect(now.shift.movements.map((m) => m.reason).sort()).toEqual(['New PC', 'Old PC']);
    });

    it('people who clocked out elsewhere are clocked out', async () => {
      const line = net();
      const a = await on(await pairedRelay(line));
      await ok(a.sam('POST', '/terminal/clock-in', { jobRoleId: null }), 201);
      await synced(a.r);
      const b = await on(await replacedRelay(net()));
      await ok(b.sam('POST', '/terminal/clock-out', {}));
      await synced(b.r);
      await pairedAgain(a.r, line);
      const s = await on(a.r);
      const { open } = await ok<{ open: unknown }>(s.sam('GET', '/terminal/clock'));
      expect(open).toBeNull();
    });

    it('a PC that goes to another venue shows nothing of the first there', async () => {
      const line = net();
      const a = await on(await pairedRelay(line));
      await drawer(a.sam);
      const o = await a.bill(1, [[steak, 1]]);
      await ok(a.sam('POST', '/orders', { locationId: loc, type: 'takeaway', covers: 1 }), 201);
      await synced(a.r);
      await replacedRelay(net());
      const made = await ok<{ id: string }>(
        cloud('POST', '/locations', { businessId: biz, name: 'Second', timezone: 'Etc/UTC' }),
        201,
      );
      await pairedAgain(a.r, line, made.id);
      expect((await a.r.sync.tick()).cloud).toBe('ok');
      for (const table of [sqlite.liveOrders, sqlite.liveTickets, sqlite.liveShifts])
        expect(await a.r.db.select().from(table)).toEqual([]);
      // Nothing is thrown away: it is still on the PC, as the first venue's.
      const kept = await a.r.db.select().from(sqlite.liveHolds);
      expect(kept.map((h) => h.kind).sort()).toEqual(['bill', 'bill', 'drawer']);
      expect(kept.map((h) => h.id)).toContain(o.id);
      expect(new Set(kept.map((h) => h.locationId))).toEqual(new Set([loc]));
    });

    it('a late kitchen tap of the replaced PC undoes nothing', async () => {
      const line = net();
      const a = await on(await pairedRelay(line));
      const o = await a.bill(1, [[steak, 1]]);
      await synced(a.r);
      line.down = true;
      await ok(a.step(o, 'Steak', 'sent', 'preparing'));
      await moment();
      const b = await on(await replacedRelay(net()));
      await b.bump(o, 'Steak');
      await ok(b.serve(o));
      await synced(b.r);
      const served = await inCloud(o);
      line.down = false;
      await a.r.sync.tick();
      expect(await quarantine()).toEqual([]);
      expect(await inCloud(o)).toEqual(served);
      await sameTickets(b.r);
    });

    it('shuts a bill on the Relay that is running when the replaced one sends a late change to it; its food is still cooked', async () => {
      const line = net();
      const a = await on(await pairedRelay(line));
      const o = await a.bill(1, [[steak, 1]]);
      await synced(a.r);
      line.down = true;
      await ok(a.sam('POST', `/orders/${o.id}/lines`, { menuItemId: beer, quantity: 1 }), 201);
      await moment();
      const b = await on(await replacedRelay(net()));
      await ok(b.sam('POST', `/orders/${o.id}/lines`, { menuItemId: soup, quantity: 1 }), 201);
      await ok(b.sam('POST', `/orders/${o.id}/send`, {}));
      await synced(b.r);
      line.down = false;
      await a.r.sync.tick();
      const [late] = (await waiting()).events;
      expect([late!.type, late!.reasonCode]).toEqual(['order.items_added', 'CHANGED_ELSEWHERE']);

      // The Relay that is running hears of it: no payment before a manager looked at it.
      await sentAway(b.r);
      const seen = await b.read(o);
      expect(seen.lines.map((l) => l.name).sort()).toEqual(['Soup', 'Steak']);
      expect(seen.hold?.why).toBe('conflict');
      expect(await refusal(card(b.sam, seen))).toEqual([409, 'BILL_CONFLICT']);
      expect((await floor(b.sam)).heldBills).toEqual({ compare: 0, conflict: 1 });
      await b.bump(seen, 'Steak');
      await ok(b.serve(seen));
      await sentAway(b.r);

      await ok(cloud('POST', `/sync-quarantine/${late!.id}/keep`, { reason: 'Not ordered' }));
      await sentAway(b.r);
      const free = await b.read(o);
      expect(free.hold ?? null).toBeNull();
      expect(free).toEqual(await inCloud(o));
      expect(lineOf(free, 'Steak').kitchen!.servedAt).not.toBeNull();
      await ok(card(b.sam, free), 201);
      await sentAway(b.r);
      expect(await taken(o.id)).toHaveLength(1);
    });

    it('opens no report of an old shift before its bills are compared, and then the same one as Tably', async () => {
      const line = net();
      const a = await on(await pairedRelay(line));
      const shift = await drawer(a.sam);
      const o = await a.bill(1, [[beer, 2]]);
      await a.bump(o, 'Beer');
      await ok(a.serve(o));
      await ok(cash(a.sam, o), 201);
      await ok(
        a.sam('POST', `/shifts/${shift.id}/count`, { count: { '1': 10_000 + o.balanceMinor } }),
      );
      await ok(a.sam('POST', `/shifts/${shift.id}/close`, {}));
      await synced(a.r);
      await replacedRelay(net());

      line.cut = /\/relay\/compare$/;
      await pairedAgain(a.r, line);
      const s = await on(a.r);
      const report = (pos: Pos) => pos('GET', `/shifts/${shift.id}/report`);
      expect(await refusal(report(s.mia))).toEqual([409, 'BILL_NOT_COMPARED']);
      line.cut = undefined;
      await synced(s.r);
      const here = await ok<ShiftReport>(report(s.mia));
      expect(here).toEqual(await ok<ShiftReport>(report(cloud)));
      expect(here.grossSalesMinor).toBe(o.totalMinor);
    });

    it('what is kept of a delivery loses the guest when their time is up', async () => {
      const line = net();
      const a = await on(await pairedRelay(line));
      const body = {
        id: newId(),
        locationId: loc,
        type: 'delivery',
        covers: 1,
        delivery: { name: 'Lucia', phone: '+12125550199', address: '12 High St' },
        lines: [
          {
            id: newId(),
            menuItemId: beer,
            unitPriceMinor: 533,
            quantity: 1,
            note: 'Ring the bell',
          },
        ],
        totalMinor: 580,
      };
      await ok(a.sam('POST', '/orders/place', body), 201);
      await synced(a.r);
      await replacedRelay(net());
      const other = await ok<{ id: string }>(
        cloud('POST', '/locations', { businessId: biz, name: 'Second', timezone: 'Etc/UTC' }),
        201,
      );
      await pairedAgain(a.r, line, other.id);
      const kept = async () => JSON.stringify(await a.r.db.select().from(sqlite.liveHolds));
      expect(await kept()).toMatch(/Lucia/);
      await a.r.online.forgetGuests(new Date(Date.now() + 91 * 86_400_000));
      expect(await kept()).not.toMatch(/Lucia|5550199|High St|Ring the bell/);
      expect(await kept()).toContain('Beer');
    });

    it('a Relay that was not paired again holds nothing, offline or after a restart', async () => {
      const line = net();
      const a = await on(await pairedRelay(line));
      const o = await a.bill(1, [[steak, 1]]);
      line.down = true;
      const s = await on(await restart(a.r, line));
      expect(await s.r.db.select().from(sqlite.liveHolds)).toEqual([]);
      await ok(card(s.sam, await s.read(o)), 201);
      line.down = false;
      await synced(s.r);
      expect(await inCloud(o)).toEqual(await s.read(o));
    });
  });

  // ─── HQ's kitchen pages ───────────────────────────────────────────────────

  describe('taps in HQ (docs/design/kitchen)', () => {
    const hqBoard = () => ok<HqKitchenBoard>(cloud('GET', `/locations/${loc}/kitchen-board`));
    const tap = (o: Order, name: string, what: string, body: object = {}) =>
      cloud('POST', `/locations/${loc}/kitchen-tickets/${lineOf(o, name).ticketId}/${what}`, body);
    const step = (o: Order, from: string, to: string, ...names: string[]) =>
      tap(o, names[0]!, 'steps', {
        steps: names.map((n) => ({ lineId: lineOf(o, n).id, from, to })),
      });
    const recall = () => cloud('POST', `/locations/${loc}/kitchen-recall`);
    const commands = () =>
      owners.db
        .select()
        .from(schema.hqKitchenCommands)
        .orderBy(asc(schema.hqKitchenCommands.createdAt));
    const events = async (r: Relay, o: Order) =>
      (await outbox(r)).filter((e) => e.aggregateId === o.lines[0]!.ticketId).map((e) => e.kind);
    const showTicket = (b: HqKitchenBoard, o: Order, name: string) =>
      [...b.tickets, ...b.readyTickets].find((t) => t.id === lineOf(o, name).ticketId)!;
    /** HQ shows every part of what the kitchen screen shows; only the clocks are read a moment apart. */
    async function sameBoard(s: { board: () => Promise<KitchenBoard> }) {
      const screen = await s.board();
      expect(await hqBoard()).toMatchObject({ ...screen, now: expect.any(String) as string });
      return screen;
    }

    it('are done by the Relay, on its own ticket, and come back in one sync, with who served it', async () => {
      const s = await on(await pairedRelay(net()));
      const a = await s.bill(1, [
        [steak, 1],
        [soup, 2],
        [beer, 1],
      ]);
      await synced(s.r);
      const before = await books();
      const asSent = billOnly(await s.read(a));

      await ok(step(a, 'sent', 'preparing', 'Steak', 'Soup'), 202);
      expect((await hqBoard()).asked).toMatchObject([{ status: 'waiting', action: 'steps' }]);
      // The cloud's own ticket waits for the Relay's event.
      expect(showTicket(await hqBoard(), a, 'Steak').lines[0]!.kitchen?.preparingAt ?? null).toBe(
        null,
      );
      await s.r.sync.tick();
      let now = await hqBoard();
      expect(now.asked).toEqual([]);
      expect(showTicket(now, a, 'Steak').lines.map((l) => l.kitchen!.preparingAt !== null)).toEqual(
        [true, true],
      );

      await sameBoard(s);

      // One is put back on the kitchen's own screen; HQ finishes both from what it shows.
      await ok(s.step(a, 'Soup', 'preparing', 'sent'));
      await synced(s.r);
      await ok(
        tap(a, 'Steak', 'steps', {
          steps: [
            { lineId: lineOf(a, 'Steak').id, from: 'preparing', to: 'ready' },
            { lineId: lineOf(a, 'Soup').id, from: 'sent', to: 'ready' },
          ],
        }),
        202,
      );
      // A ticket is bumped once it is finished, not before.
      await ok(tap(a, 'Beer', 'bump'), 202);
      await s.r.sync.tick();
      now = await hqBoard();
      expect(now.asked).toMatchObject([{ action: 'bump', status: 'refused' }]);
      expect(now.tickets.map((t) => t.lines[0]!.name)).toEqual(['Beer']);
      await ok(step(a, 'sent', 'ready', 'Beer'), 202);
      await s.r.sync.tick();
      await sameBoard(s);
      await ok(tap(a, 'Beer', 'bump'), 202);
      await s.r.sync.tick();
      now = await hqBoard();
      expect(now.tickets).toEqual([]);
      expect(now.readyTickets).toHaveLength(2);
      expect((await s.alerts()).bills[0]!.ready).toHaveLength(3);

      // "Finish cooking" leaves the food on the kitchen screen; the beer was bumped, and comes back.
      const names = (b: HqKitchenBoard) => b.toBump.map((t) => t.lines[0]!.name).sort();
      expect(names(now)).toEqual(['Steak']);
      await ok(recall(), 202);
      await s.r.sync.tick();
      now = await hqBoard();
      expect(now.tickets).toEqual([]);
      expect(names(now)).toEqual(['Beer', 'Steak']);
      await ok(tap(a, 'Beer', 'bump'), 202);
      await s.r.sync.tick();
      expect(names(await hqBoard())).toEqual(['Steak']);
      expect((await s.board()).toBump!.map((t) => t.lines[0]!.name)).toEqual(['Steak']);

      await ok(tap(a, 'Steak', 'served'), 202);
      await s.r.sync.tick();
      const here = await s.read(a);
      expect(lineOf(here, 'Steak').kitchen!.servedByName).toBe(ORG_A.ownerName);
      expect(lineOf(here, 'Soup').kitchen!.servedByName).toBe(ORG_A.ownerName);
      expect(lineOf(here, 'Beer').kitchen!.servedAt).toBeNull();
      expect((await hqBoard()).readyTickets.map((t) => t.lines[0]!.name)).toEqual(['Beer']);

      // The same on both sides, and nothing but the kitchen's side of the bill changed.
      await synced(s.r);
      expect(await inCloud(a)).toEqual(here);
      await sameTickets(s.r);
      await sameBoard(s);
      expect(billOnly(here)).toEqual(asSent);
      expect(await books()).toEqual(before);
      expect((await commands()).map((c) => c.status).filter((c) => c !== 'done')).toEqual([
        'refused',
      ]);
    });

    it('tap one item, take it back, and tell the waiter it cannot be made, marked sold out if asked', async () => {
      const s = await on(await pairedRelay(net()));
      const a = await s.bill(1, [
        [steak, 1],
        [soup, 1],
      ]);
      await synced(s.r);
      const before = await books();
      const asSent = billOnly(await s.read(a));
      const soupLine = lineOf(a, 'Soup').id;
      const say = async (one: object) => {
        await ok(tap(a, 'Soup', 'steps', { steps: [{ lineId: soupLine, ...one }] }), 202);
        await s.r.sync.tick();
        expect((await hqBoard()).asked).toEqual([]);
        await sameBoard(s);
        return lineOf(await s.read(a), 'Soup').kitchen!;
      };
      expect((await say({ from: 'sent', to: 'preparing' })).preparingAt).not.toBeNull();
      expect((await say({ from: 'preparing', to: 'ready' })).readyAt).not.toBeNull();
      expect((await say({ from: 'ready', to: 'preparing' })).readyAt).toBeNull();
      expect((await say({ from: 'preparing', to: 'sent' })).preparingAt).toBeNull();

      const ask = { id: newId(), reason: 'No stock', soldOut: false };
      expect((await say({ ask })).ask).toMatchObject({ status: 'open', byName: ORG_A.ownerName });
      // The till hears it from the Relay, by name.
      expect((await s.alerts()).bills[0]!.asks).toMatchObject([
        { name: 'Soup', ask: { id: ask.id, reason: 'No stock', byName: ORG_A.ownerName } },
      ]);
      expect((await say({ withdraw: ask.id })).ask).toMatchObject({
        status: 'withdrawn',
        answeredByName: ORG_A.ownerName,
      });
      const sold = async () => {
        const { items } = await ok<{ items: { id: string; isAvailable: boolean }[] }>(
          s.kds('GET', '/kds/items'),
        );
        return [
          items.filter((i) => !i.isAvailable).map((i) => i.id),
          (await hqBoard()).soldOutItems.map((i) => i.id),
        ];
      };
      expect(await sold()).toEqual([[], []]);
      const again = { ...ask, id: newId(), soldOut: true };
      await say({ ask: again });
      // Here at once, and in HQ with the same sync.
      expect(await sold()).toEqual([[soup], [soup]]);
      // The waiter takes it off the bill on the kitchen's word, like one asked on the kitchen screen.
      await ok(s.takeOff(a, 'Soup', again.id));
      await synced(s.r);
      await sameBoard(s);
      const here = await s.read(a);
      expect(lineOf(here, 'Soup').status).toBe('void');
      expect(billOnly({ ...here, lines: [lineOf(here, 'Steak')] }).lines).toEqual(
        asSent.lines.filter((l) => l.name === 'Steak'),
      );
      expect(await books()).toMatchObject({ entries: before!.entries, moves: before!.moves });
    });

    it('show what an earlier day left apart, the same as the kitchen screen: to make, and to bump', async () => {
      const s = await on(await pairedRelay(net()));
      const a = await s.bill(1, [
        [steak, 1],
        [beer, 1],
      ]);
      const b = await s.bill(2, [[steak, 1]]);
      await ok(s.step(a, 'Beer', 'sent', 'preparing'));
      await ok(s.step(a, 'Beer', 'preparing', 'ready'));
      await synced(s.r);
      expect((await sameBoard(s)).olderTicketIds).toEqual([]);
      // Bill a is of the day before, on both sides.
      await owners.db
        .update(schema.orders)
        .set({ tradingDay: '2026-01-02' })
        .where(eq(schema.orders.id, a.id));
      const [live] = await s.r.db
        .select()
        .from(sqlite.liveOrders)
        .where(eq(sqlite.liveOrders.id, a.id));
      await s.r.db
        .update(sqlite.liveOrders)
        .set({ data: { ...(live!.data as object), tradingDay: '2026-01-02' } })
        .where(eq(sqlite.liveOrders.id, a.id));
      const shown = await sameBoard(s);
      expect(shown.olderTicketIds!.sort()).toEqual(
        ['Steak', 'Beer'].map((n) => lineOf(a, n).ticketId).sort(),
      );
      expect(shown.numbers!.reduce((n, x) => n + x.older, 0)).toBe(2);
      expect(shown.numbers!.reduce((n, x) => n + x.new, 0)).toBe(1);
      expect(shown.doneToday).toBe(0);
      expect(shown.tickets.map((t) => t.orderId).sort()).toEqual([a.id, b.id].sort());
    });

    it('take effect once: the line cut after the Relay did it, a lost answer, a restart', async () => {
      const line = net();
      let s = await on(await pairedRelay(line));
      const a = await s.bill(1, [[steak, 1]]);
      const b = await s.bill(2, [[steak, 1]]);
      for (const o of [a, b]) {
        await ok(s.step(o, 'Steak', 'sent', 'preparing'));
        await ok(s.step(o, 'Steak', 'preparing', 'ready'));
      }
      await synced(s.r);
      // The Relay bumps the ticket, and the line is gone before the cloud hears it.
      await ok(tap(a, 'Steak', 'bump'), 202);
      const { kitchen } = s.r.sync;
      const answered = kitchen!.answered.bind(kitchen);
      kitchen!.answered = async (...x) => {
        const did = await answered(...x);
        line.down = did || line.down;
        return did;
      };
      await s.r.sync.tick();
      const toBump = async () => (await s.board()).toBump!.map((t) => t.orderId);
      expect(await toBump()).toEqual([b.id]);
      expect((await hqBoard()).asked).toMatchObject([{ status: 'waiting' }]);
      // Brought back on the kitchen screen meanwhile: the same request again must not bump it a second time.
      await ok(s.kds('POST', '/kds/recall'));
      s = await on(await restart(s.r, line));
      line.down = false;
      line.loseAnswerOf = line.batches + 1;
      await synced(s.r);
      expect(await toBump()).toEqual([a.id, b.id]);
      const made = ['ticket.items_changed', 'ticket.items_changed'];
      expect(await events(s.r, a)).toEqual([...made, 'ticket.bumped', 'ticket.recalled']);
      expect((await hqBoard()).asked).toEqual([]);
      expect((await commands()).map((c) => c.status)).toEqual(['done']);
      await sameTickets(s.r);

      // The answer that carries the request is lost: it is handed over again.
      await ok(tap(b, 'Steak', 'bump'), 202);
      line.loseAnswerOf = line.batches + 1;
      await s.r.sync.tick();
      expect(await toBump()).toEqual([a.id, b.id]);
      await synced(s.r);
      expect((await hqBoard()).readyTickets.map((t) => t.orderId)).toEqual([a.id, b.id]);
      expect((await hqBoard()).toBump.map((t) => t.orderId)).toEqual([a.id]);
      expect(await events(s.r, b)).toEqual([...made, 'ticket.bumped']);
      await sameTickets(s.r);
    });

    it('do nothing when the ticket changed meanwhile, and HQ is told why; too late is not done at all', async () => {
      const line = net();
      const s = await on(await pairedRelay(line));
      const a = await s.bill(1, [
        [steak, 1],
        [soup, 1],
      ]);
      await synced(s.r);
      // The kitchen asks about the soup while HQ still shows it as new.
      await ok(s.ask(a, 'Soup'));
      await ok(step(a, 'sent', 'preparing', 'Steak', 'Soup'), 202);
      await s.r.sync.tick();
      expect((await hqBoard()).asked).toMatchObject([
        { status: 'refused', detail: expect.stringMatching(/waiter/i) as string },
      ]);
      expect(lineOf(await s.read(a), 'Steak').kitchen?.preparingAt ?? null).toBeNull();
      // Nothing was ever bumped.
      await ok(recall(), 202);
      await s.r.sync.tick();
      expect((await hqBoard()).asked.find((x) => x.ticketId === null)).toMatchObject({
        status: 'refused',
        detail: 'No bumped ticket to bring back',
      });
      // Ready already, on the kitchen's screen: nothing to do is not a problem.
      await ok(s.step(a, 'Steak', 'sent', 'preparing'));
      const first = lineOf(await s.read(a), 'Steak').kitchen!.preparingAt;
      await ok(step(a, 'sent', 'preparing', 'Steak'), 202);
      await s.r.sync.tick();
      expect((await hqBoard()).asked.filter((x) => x.ticketId)).toEqual([]);
      expect(lineOf(await s.read(a), 'Steak').kitchen!.preparingAt).toBe(first);

      // Out of reach for more than a minute: the kitchen does not want that tap any more.
      line.down = true;
      await ok(step(a, 'preparing', 'ready', 'Steak'), 202);
      await owners.db
        .update(schema.hqKitchenCommands)
        .set({ createdAt: new Date(Date.now() - 61_000) })
        .where(eq(schema.hqKitchenCommands.status, 'waiting'));
      line.down = false;
      await synced(s.r);
      expect(lineOf(await s.read(a), 'Steak').kitchen!.readyAt).toBeNull();
      expect((await commands()).filter((c) => c.status === 'expired')).toHaveLength(1);
      expect((await commands()).filter((c) => c.status === 'waiting')).toEqual([]);
      await sameTickets(s.r);
    });

    it('are asked for every other second while somebody looks, without the HQ copy each time', async () => {
      const s = await on(await pairedRelay(net()));
      const every = s.r.sync.nextDelayMs();
      expect(every).toBeGreaterThan(2_000);
      await hqBoard();
      await s.r.sync.tick();
      expect(s.r.sync.nextDelayMs()).toBe(2_000);
      const probe = vi.fn(s.r.sync.probe!);
      s.r.sync.probe = probe;
      await s.r.sync.tick();
      await s.r.sync.tick();
      expect(probe).not.toHaveBeenCalled();
      // "Retry sync now" asks for everything.
      await s.r.sync.now();
      expect(probe).toHaveBeenCalledTimes(1);
      // Nobody looks any more: back to the usual pace within half a minute.
      const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 21_000);
      expect(s.r.sync.nextDelayMs()).toBe(every);
      later.mockRestore();
    });

    it('stop when the Relay is replaced: the old one is not asked, the new one does it', async () => {
      const s = await on(await pairedRelay(net()));
      const a = await s.bill(1, [[steak, 1]]);
      await synced(s.r);
      // Finished and not bumped: on the new one's screen too.
      await ok(step(a, 'sent', 'ready', 'Steak'), 202);
      await synced(s.r);
      const { r, code } = await unpairedRelay(net());
      await ok(
        cloud('POST', `/locations/${loc}/relays`, { code, name: 'New PC', replace: true }),
        201,
      );
      expect((await r.pairing.tick()).status).toBe('paired');
      await vi.waitFor(() => expect(r.sync.upload).not.toBeNull());
      expect((await r.sync.tick()).cloud).toBe('ok');
      await ok(tap(a, 'Steak', 'bump'), 202);
      await s.r.sync.tick();
      expect((await commands()).map((c) => [c.action, c.status])).toEqual([
        ['steps', 'done'],
        ['bump', 'waiting'],
      ]);
      await synced(r);
      expect((await hqBoard()).readyTickets.map((t) => t.orderId)).toEqual([a.id]);
      expect((await hqBoard()).toBump).toEqual([]);
      await sameTickets(r);
    });
  });

  // ─── failed prints ────────────────────────────────────────────────────────

  describe('failed prints on the till', () => {
    // The till lists today's, and the printers' clock is set up to 32 minutes ahead here.
    beforeEach(() => afternoonAt(owners.db, loc));
    const servers: ReturnType<typeof createServer>[] = [];
    afterEach(async () => {
      for (const s of servers.splice(0)) await new Promise((done) => s.close(done));
    });
    /** A printer that is off at first, on a port of its own. */
    async function printer() {
      const printed: string[] = [];
      const listen = (port: number) => {
        const server = createServer((socket) => {
          const parts: Buffer[] = [];
          socket.on('data', (d: Buffer) => {
            if (d.length === 3 && d[0] === 0x10) socket.write(Buffer.from([0x12]));
            else parts.push(d);
          });
          socket.on('end', () => {
            if (parts.length) printed.push(Buffer.concat(parts).toString('latin1'));
            socket.end();
          });
          socket.on('error', () => undefined);
        });
        return new Promise<typeof server>((done) =>
          server.listen(port, '127.0.0.1', () => done(server)),
        );
      };
      const first = await listen(0);
      const { port } = first.address() as AddressInfo;
      await new Promise((done) => first.close(done));
      return { port, printed, on: async () => void servers.push(await listen(port)) };
    }

    it('lists what did not come out and brings it out once, from two tills, with the internet down', async () => {
      const line = net();
      let ahead = 0;
      const r = await pairedRelay(
        line,
        5,
        undefined,
        {},
        {
          printing: { now: () => Date.now() + ahead },
        },
      );
      const kitchen = await printer();
      const front = await printer();
      const add = (name: string, port: number, receipts: boolean, stationIds: string[]) =>
        ok<{ printerId: string }>(
          cloud('POST', `/locations/${loc}/printers`, {
            name,
            host: '127.0.0.1',
            port,
            columns: 48,
            receipts,
            stationIds,
          }),
          202,
        );
      const { stations } = await ok<PosMenu>(cloud('GET', `/locations/${loc}/menu`));
      await add(
        'Kitchen printer',
        kitchen.port,
        false,
        stations.map((x) => x.id),
      );
      const { printerId } = await add('Front printer', front.port, true, []);
      await r.sync.tick();
      const s = await on(r);
      line.down = true;
      const a = await s.bill(1, [
        [steak, 1],
        [beer, 1],
      ]);
      const gone = await s.bill(2, [[soup, 1]]);
      await ok(
        s.sam('POST', `/orders/${a.id}/payments`, { method: 'card', amountMinor: a.totalMinor }),
        201,
      );
      await ok(s.sam('POST', `/orders/${a.id}/receipt/print`));
      const list = async (who: Pos = s.sam) =>
        (await ok<{ prints: FailedPrint[] }>(who('GET', `/locations/${loc}/failed-prints`))).prints;
      const retry = (ids: string[], who: Pos = s.sam) =>
        ok<{ prints: FailedPrint[]; retried: number }>(
          who('POST', `/locations/${loc}/failed-prints/retry`, { ids }),
        );
      const settle = async () => {
        r.printing.kick();
        await r.printing.idle();
      };
      await settle();
      // Still trying by itself: nothing failed yet.
      expect(await list()).toEqual([]);
      // A test page fails too, and is not for the till.
      await r.store.write(r.auth.venue().identity, async (w) => {
        await w.db.insert(sqlite.printJobs).values({
          id: newId(),
          printerId,
          kind: 'test',
          status: 'pending',
          title: 'Test print',
          data: '',
          nextAttemptAt: new Date(),
          createdAt: new Date(),
        });
      });
      // The ticket of a bill that was cancelled since: nobody should make it.
      await ok(s.mia('POST', `/orders/${gone.id}/cancel`, {}));
      ahead = 16 * 60_000;
      await settle();
      const failed = await list();
      expect(failed.map((f) => [f.kind, f.title, f.printerName, f.tableName, f.error])).toEqual(
        expect.arrayContaining([
          [
            'kitchen',
            `#${a.orderNumber} Grill`,
            'Kitchen printer',
            '1',
            'The printer did not answer',
          ],
          [
            'kitchen',
            `#${a.orderNumber} Bar`,
            'Kitchen printer',
            '1',
            'It waited behind another print',
          ],
          [
            'receipt',
            expect.stringContaining(`#${a.orderNumber}`),
            'Front printer',
            '1',
            'The printer did not answer',
          ],
        ]),
      );
      expect(failed).toHaveLength(3);
      expect((await s.alerts(s.nora)).failedPrints).toBe(3);

      // Two tills press "Retry all" at once, and one of them twice.
      await kitchen.on();
      await front.on();
      const ids = failed.map((f) => f.id);
      const results = await Promise.all([retry(ids), retry(ids, s.nora), retry(ids)]);
      expect(results.map((x) => x.retried).sort()).toEqual([0, 0, 3]);
      await settle();
      await settle();
      expect(kitchen.printed).toHaveLength(2);
      for (const paper of kitchen.printed) {
        expect(paper).toContain('PRINTED LATE');
        expect(paper).not.toContain('REPRINT');
      }
      // The receipt comes out as it was: its first print, without a mark.
      expect(front.printed).toHaveLength(1);
      expect(front.printed[0]).not.toMatch(/COPY|PRINTED LATE|REPRINT/);
      expect(await list()).toEqual([]);
      expect((await s.alerts()).failedPrints).toBe(0);
      expect((await retry(ids)).retried).toBe(0);

      // HQ's report has both, with the waiter's name, once the internet is back.
      line.down = false;
      await synced(r);
      const report = await ok<KitchenReprintsReport>(
        cloud('GET', `/businesses/${biz}/kitchen-reprints?from=${a.tradingDay}&to=${a.tradingDay}`),
      );
      const winner = results.findIndex((x) => x.retried === 3) === 1 ? 'Nora' : ORG_A.staffName;
      expect(report.rows).toHaveLength(2);
      for (const row of report.rows)
        expect(row).toMatchObject({
          reason: 'Did not print',
          hadNotPrinted: true,
          source: 'till',
          byName: winner,
        });
      expect(report.rows[0]!.tabletName).toBeTruthy();
    });

    it('retries one and leaves the others, and what fails again is listed again', async () => {
      let ahead = 0;
      const r = await pairedRelay(
        net(),
        5,
        undefined,
        {},
        {
          printing: { now: () => Date.now() + ahead },
        },
      );
      const kitchen = await printer();
      const { stations } = await ok<PosMenu>(cloud('GET', `/locations/${loc}/menu`));
      await ok(
        cloud('POST', `/locations/${loc}/printers`, {
          name: 'Kitchen printer',
          host: '127.0.0.1',
          port: kitchen.port,
          columns: 48,
          receipts: false,
          stationIds: stations.map((x) => x.id),
        }),
        202,
      );
      await r.sync.tick();
      const s = await on(r);
      await s.bill(1, [
        [steak, 1],
        [beer, 1],
      ]);
      const settle = async () => {
        r.printing.kick();
        await r.printing.idle();
      };
      await settle();
      ahead = 16 * 60_000;
      await settle();
      const list = async () =>
        (await ok<{ prints: FailedPrint[] }>(s.sam('GET', `/locations/${loc}/failed-prints`)))
          .prints;
      const [first, second] = await list();
      const after = await ok<{ prints: FailedPrint[]; retried: number }>(
        s.sam('POST', `/locations/${loc}/failed-prints/retry`, { ids: [first!.id] }),
      );
      expect([after.retried, after.prints.map((p) => p.id)]).toEqual([1, [second!.id]]);
      // The printer is still off: it fails once more, as a new line of the list.
      await settle();
      ahead = 32 * 60_000;
      await settle();
      const again = await list();
      expect(again.map((p) => p.title).sort()).toEqual([first!.title, second!.title].sort());
      expect(again.map((p) => p.id)).toContain(second!.id);
      // Not before a real person chose something, and only things that exist.
      expect(
        await refusal(s.sam('POST', `/locations/${loc}/failed-prints/retry`, { ids: [] })),
      ).toEqual([400, 'VALIDATION_ERROR']);
    });
  });
});

describe('a tablet or kitchen screen revoked in HQ (docs/relay-plan.md §4)', () => {
  const net = (): Net => ({ down: false, loseAnswerOf: null, failBeforeSend: 0, batches: 0 });
  const SAM = { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN };
  const ANA = { membershipId: ORG_A.manager!.membershipId, pin: MANAGER_PIN };
  interface Paired {
    id: string;
    token: string;
  }

  /** Paired on the venue PC: a code from the Relay's console, exchanged by the tablet. */
  async function pairOn(r: Relay, name: string, kind = 'terminal'): Promise<Paired> {
    const signedIn = await r.app.inject({
      method: 'POST',
      url: '/relay/console/sign-in',
      payload: ANA,
    });
    const cookie = String(signedIn.headers['set-cookie']).split(';')[0]!;
    const { code } = await ok<{ code: string }>(
      r.app.inject({
        method: 'POST',
        url: '/relay/tablet-codes',
        headers: { cookie },
        payload: { name, kind },
      }),
      201,
    );
    const paired = await ok<{ deviceToken: string; device: { id: string } }>(
      r.app.inject({ method: 'POST', url: '/api/v1/devices/pair', payload: { code } }),
    );
    return { id: paired.device.id, token: paired.deviceToken };
  }
  /** What the console lists under Terminals, and what it counts on its first page. */
  async function listedOn(r: Relay) {
    const signedIn = await r.app.inject({
      method: 'POST',
      url: '/relay/console/sign-in',
      payload: ANA,
    });
    const headers = { cookie: String(signedIn.headers['set-cookie']).split(';')[0]! };
    const [list, overview] = [
      await ok<{ tablets: { name: string }[] }>(
        r.app.inject({ method: 'GET', url: '/relay/tablets', headers }),
      ),
      await ok<{ devices: { name: string }[] }>(
        r.app.inject({ method: 'GET', url: '/relay/overview', headers }),
      ),
    ];
    const names = list.tablets.map((t) => t.name);
    expect(overview.devices.map((d) => d.name)).toEqual(names);
    return names;
  }
  const ask = (r: Relay, token: string, url = '/terminal/device') =>
    r.app.inject({ method: 'GET', url: `/api/v1${url}`, headers: { 'x-device-token': token } });
  const answer = async (r: Relay, token: string, url?: string) => {
    const res = await ask(r, token, url);
    return [res.statusCode, (res.json() as { error?: { code: string } }).error?.code ?? null];
  };
  const OK = [200, null];
  const REVOKED = [401, 'DEVICE_REVOKED'];
  const revoke = async (d: { id: string }) => {
    const res = await cloud('DELETE', `/devices/${d.id}`);
    expect(res.statusCode, res.body).toBe(204);
  };
  /** What HQ says about when it stops. */
  const stops = async (d: { id: string }) =>
    (await ok<{ devices: { id: string; stops: string }[] }>(cloud('GET', '/devices'))).devices.find(
      (x) => x.id === d.id,
    )?.stops;
  const allSent = async (r: Relay) => {
    await r.sync.tick();
    expect(await pendingSeqs(r)).toEqual([]);
  };
  const restart = async (r: Relay, line: Net) => {
    const dir = relayDirs.get(r)!;
    await r.app.close();
    relays.splice(relays.indexOf(r), 1);
    const back = await startRelay(dir, line);
    await vi.waitFor(() => expect(back.sync.upload).not.toBeNull());
    return back;
  };
  /** Somebody signed in on that tablet. */
  async function on(r: Relay, token: string, who = SAM) {
    const { accessToken } = await ok<{ accessToken: string }>(
      r.app.inject({
        method: 'POST',
        url: '/api/v1/auth/pin-login',
        headers: { 'x-device-token': token },
        payload: who,
      }),
    );
    return (method: 'GET' | 'POST', url: string, payload?: unknown) =>
      r.app.inject({
        method,
        url: `/api/v1${url}`,
        headers: { ...bearer(accessToken), 'x-device-token': token },
        payload: payload as never,
      });
  }
  /** The Relay as a device in HQ. */
  const itself = async (r: Relay) => ({ id: (await loadPairing(r.db))!.identity.deviceId });
  /** The cloud last heard from it that long ago. */
  const silent = async (r: Relay, minutes: number) =>
    owners.db
      .update(schema.devices)
      .set({ lastSeenAt: new Date(Date.now() - minutes * 60_000) })
      .where(eq(schema.devices.id, (await itself(r)).id));
  /** Asks for the HQ copy as a Relay from before this did, with this Relay's own credential. */
  async function asOlder(r: Relay) {
    const { credential } = (await loadPairing(r.db))!;
    const client = new CloudClient('http://cloud.test', internet(net()));
    return (since: string) =>
      client.request<{ changed: boolean; version: string; snapshot: Record<string, unknown> }>(
        'GET',
        `/relay/snapshot?since=${since}`,
        { signedBy: { keys: r.keys, credential } },
      );
  }

  it('is refused from the next contact with the cloud on, and after a restart without internet; no other device is', async () => {
    const line = net();
    const r = await pairedRelay(line);
    const [bar, garden] = [await pairOn(r, 'Bar tablet'), await pairOn(r, 'Garden tablet')];
    const [grill, pass] = [await pairOn(r, 'Grill', 'kds'), await pairOn(r, 'Pass', 'kds')];
    await allSent(r);
    const signedIn = await on(r, bar.token);
    expect((await signedIn('GET', `/locations/${loc}/menu`)).statusCode).toBe(200);

    await revoke(bar);
    await revoke(grill);
    expect(await answer(r, bar.token)).toEqual(OK);
    await r.sync.tick();
    const check = async (relay: Relay) => {
      expect(await answer(relay, bar.token)).toEqual(REVOKED);
      expect(await answer(relay, bar.token, '/terminal/staff')).toEqual(REVOKED);
      expect(await answer(relay, grill.token, '/kds/board')).toEqual(REVOKED);
      expect(await answer(relay, garden.token)).toEqual(OK);
      expect(await answer(relay, pass.token, '/kds/board')).toEqual(OK);
      expect(await answer(relay, ORG_A.deviceToken)).toEqual(OK);
      expect((await listedOn(relay)).sort()).toEqual(
        expect.arrayContaining(['Garden tablet', 'Pass']),
      );
      expect(await listedOn(relay)).not.toEqual(expect.arrayContaining(['Bar tablet']));
      expect(await listedOn(relay)).not.toEqual(expect.arrayContaining(['Grill']));
    };
    await check(r);
    // Who was signed in on it is not any more.
    expect((await signedIn('GET', `/locations/${loc}/menu`)).json()).toMatchObject({
      error: { code: 'DEVICE_REVOKED' },
    });

    line.down = true;
    const back = await restart(r, line);
    await back.sync.tick();
    await check(back);
    // The Relay itself is as it was.
    expect(back.pairing.state.status).toBe('paired');
    line.down = false;
    expect((await back.sync.tick()).cloud).toBe('ok');
  });

  it('one paired in HQ is refused by the same name', async () => {
    const r = await pairedRelay(net());
    const { code } = await ok<{ code: string }>(
      cloud('POST', '/devices/pairing-codes', {
        locationId: loc,
        kind: 'terminal',
        name: 'Till 2',
      }),
      201,
    );
    const paired = await ok<{ deviceToken: string; device: { id: string } }>(
      ctx.app.inject({ method: 'POST', url: '/api/v1/devices/pair', payload: { code } }),
    );
    await r.sync.tick();
    expect(await answer(r, paired.deviceToken)).toEqual(OK);
    await revoke(paired.device);
    await r.sync.tick();
    expect(await answer(r, paired.deviceToken)).toEqual(REVOKED);
    // Nobody paired this one at all.
    expect(await answer(r, 'never-paired-anywhere')).toEqual([401, 'DEVICE_UNAUTHORIZED']);
  });

  it('works on while its Relay is offline, and HQ says so until the Relay has heard of it', async () => {
    const line = net();
    const r = await pairedRelay(line);
    const bar = await pairOn(r, 'Bar tablet');
    await allSent(r);
    // Before it is revoked HQ already knows how soon that would work.
    expect(await stops(bar)).toBe('soon');
    line.down = true;
    await silent(r, 3);
    expect(await stops(bar)).toBe('offline');

    await revoke(bar);
    await r.sync.tick();
    expect(await answer(r, bar.token)).toEqual(OK);
    expect(await stops(bar)).toBe('offline');

    line.down = false;
    await r.sync.tick();
    expect(await answer(r, bar.token)).toEqual(REVOKED);
    // The cloud knows that the Relay has it once the Relay names that copy itself.
    await r.sync.tick();
    expect(await stops(bar)).toBe('now');
    // Gone again: what it has heard it does not forget.
    line.down = true;
    await silent(r, 3);
    expect(await stops(bar)).toBe('now');
  });

  it('a lost answer never makes HQ say that it has stopped when it has not', async () => {
    const line = net();
    const r = await pairedRelay(line);
    const bar = await pairOn(r, 'Bar tablet');
    await allSent(r);
    await revoke(bar);
    line.loseAnswerFor = /\/relay\/snapshot$/;
    await r.sync.tick();
    expect(await answer(r, bar.token)).toEqual(OK);
    expect(await stops(bar)).toBe('soon');
    line.loseAnswerFor = undefined;
    await r.sync.tick();
    await r.sync.tick();
    expect(await answer(r, bar.token)).toEqual(REVOKED);
    expect(await stops(bar)).toBe('now');
  });

  it('without a Relay a device stops at once, and a Relay paired later knows of it from its first copy', async () => {
    const line = net();
    const first = await pairedRelay(line);
    const bar = await pairOn(first, 'Bar tablet');
    await allSent(first);
    // The PC is taken out of use; the tablet is revoked while the location has no Relay.
    await revoke(await itself(first));
    await revoke(bar);
    expect(await stops(bar)).toBe('now');

    await pairedAgain(first, line);
    expect(await answer(first, bar.token)).toEqual(REVOKED);
  });

  it('the PC moves to another location: what was revoked at the old one stays refused on it', async () => {
    const line = net();
    const r = await pairedRelay(line);
    const [bar, garden] = [await pairOn(r, 'Bar tablet'), await pairOn(r, 'Garden tablet')];
    await allSent(r);
    const second = await ok<{ id: string }>(
      cloud('POST', '/locations', { businessId: biz, name: 'Second', timezone: 'Etc/UTC' }),
      201,
    );
    await revoke(bar);
    await revoke(await itself(r));
    await pairedAgain(r, line, second.id);
    expect(await answer(r, bar.token)).toEqual(REVOKED);
    // One that was not revoked is as it was.
    expect(await answer(r, garden.token)).toEqual(OK);
  });

  it('one revoked before Relays were told is refused too, once the Relay runs this version', async () => {
    const r = await pairedRelay(net());
    const bar = await pairOn(r, 'Bar tablet');
    await allSent(r);
    await revoke(bar);
    // What a Relay from before holds: the newest copy, and nothing about the revoked tablet.
    const old = await (await asOlder(r))('none');
    expect(old.snapshot).not.toHaveProperty('revokedTokenHashes');
    await r.db.update(sqlite.hqSnapshot).set({ version: old.version, data: old.snapshot as never });
    const back = await restart(r, net());
    expect(await answer(back, bar.token)).toEqual(OK);
    await back.sync.tick();
    expect(await answer(back, bar.token)).toEqual(REVOKED);
  });

  it('an older Relay gets what it always got, and HQ says that it needs an update', async () => {
    const r = await pairedRelay(net());
    const bar = await pairOn(r, 'Bar tablet');
    await allSent(r);
    const pull = await asOlder(r);
    await owners.db.update(schema.relayStreams).set({ softwareVersion: '0.1.10' });
    expect(await stops(bar)).toBe('update');
    await revoke(bar);
    const first = await pull('none');
    expect(first.changed).toBe(true);
    // Nothing it does not know makes it download its copy again and again.
    expect((await pull(first.version)).changed).toBe(false);
    expect(await stops(bar)).toBe('update');
    await owners.db.update(schema.relayStreams).set({ softwareVersion: RELAY_VERSION });
    expect(await stops(bar)).toBe('soon');
  });

  it('is paired again with a new code; its old token stays refused', async () => {
    const line = net();
    const r = await pairedRelay(line);
    const before = await pairOn(r, 'Bar tablet');
    await allSent(r);
    await revoke(before);
    await r.sync.tick();
    const after = await pairOn(r, 'Bar tablet');
    expect(await answer(r, after.token)).toEqual(OK);
    expect(await answer(r, before.token)).toEqual(REVOKED);
    await allSent(r);
    await r.sync.tick();
    expect(await answer(r, after.token)).toEqual(OK);
    expect(await listedOn(r)).toEqual(expect.arrayContaining(['Bar tablet']));
    expect(await stops(after)).toBe('soon');
    const listed = await ok<{ devices: { name: string; revokedAt: string | null }[] }>(
      cloud('GET', '/devices'),
    );
    expect(
      listed.devices
        .filter((d) => d.name === 'Bar tablet')
        .map((d) => d.revokedAt === null)
        .sort(),
    ).toEqual([false, true]);
  });

  it('what it saved stays on the Relay: another tablet sends, splits, pays and counts; the kitchen cooks on', async () => {
    const line = net();
    const r = await pairedRelay(line);
    const [bar, garden] = [await pairOn(r, 'Bar tablet'), await pairOn(r, 'Garden tablet')];
    const pass = await pairOn(r, 'Pass', 'kds');
    await allSent(r);
    const first = await on(r, bar.token, ANA);
    const shift = await ok<{ id: string }>(
      first('POST', `/locations/${loc}/shifts`, { openingFloatMinor: 10_000 }),
      201,
    );
    const order = await ok<Order>(
      first('POST', '/orders', { locationId: loc, type: 'takeaway', covers: 1 }),
      201,
    );
    const lines = `/orders/${order.id}/lines`;
    await ok(first('POST', lines, { menuItemId: burger, quantity: 2 }), 201);
    await ok(first('POST', `/orders/${order.id}/send`, {}));
    await ok(
      first('POST', `/orders/${order.id}/payments`, {
        method: 'cash',
        amountMinor: 1_000,
        tenderedMinor: 1_000,
      }),
      201,
    );
    await revoke(bar);
    await r.sync.tick();
    expect((await first('GET', `/orders/${order.id}`)).statusCode).toBe(401);

    const second = await on(r, garden.token, ANA);
    const taken = await ok<Order>(second('GET', `/orders/${order.id}`));
    expect(taken).toMatchObject({ status: 'open', paidMinor: 1_000, totalMinor: 2_613 });
    const kds = (method: 'GET' | 'POST', url: string, payload?: unknown) =>
      r.app.inject({
        method,
        url: `/api/v1${url}`,
        headers: { 'x-device-token': pass.token },
        payload: payload as never,
      });
    const board = await ok<KitchenBoard>(kds('GET', '/kds/board'));
    expect(board.tickets.map((t) => t.orderNumber)).toEqual([order.orderNumber]);
    await ok(kds('POST', `/kds/tickets/${board.tickets[0]!.id}/bump`));
    await ok(
      second('POST', `/orders/${order.id}/payments`, {
        method: 'cash',
        amountMinor: taken.balanceMinor,
        tenderedMinor: taken.balanceMinor,
      }),
      201,
    );
    expect(await ok<Order>(second('GET', `/orders/${order.id}`))).toMatchObject({
      status: 'paid',
      balanceMinor: 0,
    });
    expect(
      await ok(second('POST', `/shifts/${shift.id}/count`, { count: { '1': 12_613 } })),
    ).toMatchObject({ expectedMinor: 12_613, differenceMinor: 0 });
    await ok(second('POST', `/shifts/${shift.id}/close`, {}));
    await allSent(r);
    // One sale in the books, with both payments.
    expect(await ok<Order>(cloud('GET', `/orders/${order.id}`))).toMatchObject({
      status: 'paid',
      paidMinor: 2_613,
    });
    expect(await ok<{ events: unknown[] }>(cloud('GET', '/sync-quarantine'))).toMatchObject({
      events: [],
    });
  });
});
