import { schema } from '@tably/db/pg';
import {
  NOTIFICATION_COUNT_MAX,
  NOTIFICATION_KINDS,
  notificationKindsFor,
  notificationText,
  type NavCounts,
  type Notification,
  type NotificationKind,
  type NotificationList,
  type RelayPrinter,
} from '@tably/domain';
import { eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { PgDialect } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, withTenant } from '../src/db';
import { noteEveryDevice, notePrinters } from '../src/notifications/events';
import { countUnread, unreadQuery } from '../src/notifications/feed';
import {
  bearer,
  createTestApp,
  expectPgError,
  loginAs,
  ORG_A,
  ORG_B,
  resetDatabase,
  STAFF_PIN,
} from './helpers';

/*
 * HQ's bell: each kind from its own record, once; only what somebody's permissions and locations let them see; new to them
 * until they read it or it was dealt with; nothing from before the day notifications began, except what still waits.
 */

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
let second: string;
const owners = createDb(process.env.DATABASE_OWNER_URL!);
const app = createDb(process.env.DATABASE_URL!);
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
  await owners.pool.end();
  await app.pool.end();
});

const { org, business: biz, location: loc } = ORG_A.ids;
const PASSWORD = 'member-password-1';
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const ago = (ms: number) => new Date(Date.now() - ms);

const api = (method: 'GET' | 'POST', url: string, token: string, body?: unknown) =>
  ctx.app.inject({ method, url: `/api/v1${url}`, headers: bearer(token), payload: body as never });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function ok<T = any>(res: ReturnType<typeof api>): Promise<T> {
  const r = await res;
  expect(r.statusCode, r.body).toBeLessThan(300);
  return (r.body ? r.json() : null) as T;
}
const list = (token = owner, query = '') =>
  ok<NotificationList>(api('GET', `/me/notifications${query}`, token));
const kinds = async (token = owner, query = '') =>
  (await list(token, query)).rows.map((r) => r.kind);
const badge = async (token = owner) =>
  (await ok<NavCounts>(api('GET', '/me/nav-counts', token))).notifications;
const read = (items: { kind: NotificationKind; id: string }[], token = owner) =>
  ok<{ rows: Notification[] }>(api('POST', '/me/notifications/read', token, { items }));

async function person(name: string, roleKey: string, locationId: string | null = null) {
  const email = `${name.toLowerCase().replace(' ', '-')}@alpha.test`;
  const { membershipId } = await ok(
    api('POST', '/staff', owner, {
      displayName: name,
      roleKey,
      email,
      password: PASSWORD,
      locationId,
    }),
  );
  return { id: membershipId as string, token: await loginAs(ctx.app, email, PASSWORD) };
}
/** Notifications began, and everybody joined, this long ago. */
async function began(ms: number) {
  await owners.db.update(schema.organisations).set({ notificationsFrom: ago(ms) });
  await owners.db.execute(
    sql`update memberships set created_at = ${ago(ms + DAY).toISOString()}::timestamptz`,
  );
}

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  second = (
    await ok(
      api('POST', '/locations', owner, {
        businessId: biz,
        name: 'Second Venue',
        timezone: 'America/Los_Angeles',
      }),
    )
  ).id;
  await owners.db.delete(schema.devices);
});

/* ---------- one of each kind, as its own record ---------- */

type Place = { org: string; business: string; location: string };
const HERE: Place = { org, business: biz, location: loc };
const THERE: Place = {
  org: ORG_B.ids.org,
  business: ORG_B.ids.business,
  location: ORG_B.ids.location,
};
const at = (p: Place) => ({ orgId: p.org, businessId: p.business, locationId: p.location });

async function onlineOrder(p: Place, createdAt = new Date(), expiresAt = ago(-10 * MIN)) {
  await owners.db
    .insert(schema.storefronts)
    .values({
      ...at(p),
      slug: `s-${p.location.slice(0, 13)}-${p.location.slice(-12)}`,
      displayName: 'Shop',
    })
    .onConflictDoNothing();
  const [sf] = await owners.db
    .select()
    .from(schema.storefronts)
    .where(eq(schema.storefronts.locationId, p.location));
  const [row] = await owners.db
    .insert(schema.onlineOrders)
    .values({
      ...at(p),
      storefrontId: sf!.id,
      idempotencyKey: randomUUID(),
      requestHash: 'x',
      statusTokenHash: randomUUID(),
      guestName: 'Gia Guest',
      guestPhone: '+15551234567',
      guestEmail: 'gia@guest.test',
      note: 'Ring the bell',
      pickupAt: ago(-60 * MIN),
      lines: [{ quantity: 2 }, { quantity: 1 }] as never,
      subtotalMinor: 4_000,
      taxMinor: 250,
      totalMinor: 4_250,
      expiresAt,
      createdAt,
    })
    .returning();
  return row!.id;
}
async function stockItem(p: Place, qtyMilli: number, name = 'Flour', parMilli = 1_000) {
  const [item] = await owners.db
    .insert(schema.stockItems)
    .values({
      orgId: p.org,
      businessId: p.business,
      name,
      category: 'food',
      baseUnit: 'g',
      parMilli,
    })
    .returning();
  await owners.db
    .insert(schema.stockLevels)
    .values({ ...at(p), stockItemId: item!.id, qtyMilli, valueMinor: 0 });
  return item!.id;
}
const stock = (id: string, qtyMilli: number) =>
  owners.db
    .update(schema.stockLevels)
    .set({ qtyMilli })
    .where(eq(schema.stockLevels.stockItemId, id));
async function device(p: Place, name: string, kind = 'terminal', lastSeenAt = new Date()) {
  const [row] = await owners.db
    .insert(schema.devices)
    .values({
      ...at(p),
      name,
      kind,
      tokenHash: randomUUID(),
      lastSeenAt,
      ...(kind === 'relay' ? { publicKey: 'test-key' } : {}),
    })
    .returning();
  return row!.id;
}
const seen = (id: string, lastSeenAt: Date) =>
  owners.db.update(schema.devices).set({ lastSeenAt }).where(eq(schema.devices.id, id));
const printer = (over: Partial<RelayPrinter> = {}): RelayPrinter => ({
  id: '019b2a00-0009-7000-8000-000000000001',
  name: 'Kitchen printer',
  host: '10.0.0.9',
  port: 9100,
  columns: 48,
  receipts: false,
  stationIds: [],
  state: 'ready',
  detail: '',
  checkedAt: null,
  waiting: 0,
  failed: 0,
  lastPrintedAt: null,
  ...over,
});
const printers = (
  p: Place,
  before: RelayPrinter[] | null,
  now: RelayPrinter[],
  when = new Date(),
) => withTenant(app.db, p.org, (tx) => notePrinters(tx, at(p), before, now, when));
async function held(p: Place, reasonCode = 'ORDER_NOT_FOUND', quarantinedAt = new Date()) {
  const relay = await owners.db
    .select()
    .from(schema.devices)
    .where(sql`location_id = ${p.location} and kind = 'relay'`);
  const deviceId = relay[0]?.id ?? (await device(p, 'Relay', 'relay'));
  const [row] = await owners.db
    .insert(schema.syncQuarantine)
    .values({
      orgId: p.org,
      locationId: p.location,
      deviceId,
      seq: Math.floor(Math.random() * 1e9),
      type: 'payment.captured',
      aggregateId: randomUUID(),
      occurredAt: quarantinedAt,
      payload: {},
      reasonCode,
      reason: 'It names no order',
      quarantinedAt,
    })
    .returning();
  return row!.id;
}
async function refusedPin(p: Place, refusedAt = new Date()) {
  const id = randomUUID();
  await owners.db.insert(schema.approvalAlerts).values({
    id,
    orgId: p.org,
    locationId: p.location,
    kind: 'comp',
    orderId: randomUUID(),
    orderNumber: 12,
    tableName: 'T4',
    amountMinor: 3_300,
    what: 'The whole bill',
    reason: 'Gia Guest complained',
    staffName: 'Sam',
    managerName: 'Mia',
    refusal: 'wrong_pin',
    occurredAt: refusedAt,
    refusedAt,
  });
  return id;
}
const memberOf = (p: Place) =>
  p.org === org
    ? { userId: ORG_A.ids.staffUser, id: ORG_A.ids.staffMembership }
    : { userId: ORG_B.ids.staffUser, id: ORG_B.ids.staffMembership };
async function customer(p: Place, name = 'Gia Guest') {
  const [row] = await owners.db
    .insert(schema.customers)
    .values({
      orgId: p.org,
      businessId: p.business,
      name,
      phone: '+15551234567',
      consentOn: '2026-12-01',
      addedByName: 'Alice',
    })
    .returning();
  return row!.id;
}
async function writeOff(p: Place, by = memberOf(p), askedAt = new Date()) {
  const id = randomUUID();
  await owners.db.insert(schema.writeOffRequests).values({
    id,
    orgId: p.org,
    businessId: p.business,
    customerId: await customer(p),
    amountMinor: 2_500,
    reason: 'Gia moved away',
    owedMinor: 2_500,
    askedByUserId: by.userId,
    askedByMembershipId: by.id,
    askedByName: 'Sam Alpha',
    askedAt,
  });
  return id;
}
async function transfer(p: Place, by = memberOf(p)) {
  const id = randomUUID();
  await owners.db.insert(schema.creditTransfers).values({
    id,
    orgId: p.org,
    businessId: p.business,
    fromCustomerId: await customer(p),
    toCustomerId: await customer(p, 'Ivo Guest'),
    amountMinor: 1_200,
    reason: 'One family',
    askedByUserId: by.userId,
    askedByMembershipId: by.id,
    askedByName: 'Sam Alpha',
  });
  return id;
}
/** A paid bill refunded, straight into the tables: `ways` = rows of one refund (cash and card). */
async function refund(p: Place, createdAt = new Date(), ways = [1_000]) {
  const [order] = await owners.db
    .insert(schema.orders)
    .values({
      ...at(p),
      orderNumber: Math.floor(Math.random() * 1e6),
      type: 'takeaway',
      tradingDay: '2026-12-20',
      status: 'paid',
      openedByMembershipId: memberOf(p).id,
      openedByName: 'Sam Alpha',
    })
    .returning();
  const rows = ways.map((amountMinor, i) => ({
    id: randomUUID(),
    ...at(p),
    orderId: order!.id,
    kind: 'refund' as const,
    method: 'card' as const,
    amountMinor,
    tipMinor: i === 0 ? 100 : 0,
    reason: 'Gia said it was cold',
    takenByMembershipId: memberOf(p).id,
    takenByName: 'Sam Alpha',
    createdAt,
  }));
  await owners.db.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    await tx.insert(schema.payments).values(rows);
  });
  return { orderId: order!.id, ids: rows.map((r) => r.id) };
}

/** Everything the bell tells of, once, at one place. */
async function oneOfEach(p: Place) {
  await onlineOrder(p);
  await stock(await stockItem(p, 1_200, p.location === loc ? 'Flour' : `Rice ${p.location}`), 800);
  // A tablet that went silent, one that was silent and is back.
  await device(p, 'Bar tablet', 'terminal', ago(6 * MIN));
  const back = await device(p, 'Till', 'terminal', ago(7 * MIN));
  await noteEveryDevice(app.db);
  await seen(back, new Date());
  await noteEveryDevice(app.db);
  await printers(p, [printer()], [printer({ state: 'paper_out', id: randomUUID() })]);
  await held(p);
  await writeOff(p);
  await transfer(p);
  await refusedPin(p);
  await refund(p);
}
/** What `oneOfEach` gives: two devices went silent, one of them came back. */
const EACH = [...NOTIFICATION_KINDS, 'device_offline'].sort();

describe('what the bell tells of', () => {
  it('each kind once, with the facts of its own record and nothing about a guest', async () => {
    await began(DAY);
    expect(await list()).toMatchObject({ rows: [], unread: 0, next: null });
    await oneOfEach(HERE);
    const { rows } = await list();
    expect(rows.map((r) => r.kind).sort()).toEqual(EACH);
    expect(new Set(rows.map((r) => `${r.kind} ${r.id}`)).size).toBe(rows.length);
    expect(rows.every((r) => r.today)).toBe(true);
    const said = Object.fromEntries(rows.map((r) => [r.kind, notificationText(r).summary]));
    expect(said.online_order).toMatch(/^\$42\.50 · 3 items · pickup \d+:\d\d [AP]M$/);
    expect(said.low_stock).toBe('Flour · 0.8 g left, par 1 g');
    expect(said.printer_problem).toBe('Kitchen printer · Out of paper');
    expect(said.write_off).toBe('$25.00 · asked by Sam Alpha');
    expect(said.credit_transfer).toBe('$12.00 · asked by Sam Alpha');
    expect(said.pin_refused).toBe('$33.00 · table T4 · by Sam');
    expect(said.refund).toMatch(/^\$11\.00 back on order #\d+ · by Sam Alpha$/);
    expect(said.device_online).toBe('Till · was offline for 7 min');
    // No guest: not their name, phone, e-mail, nor what staff typed about them.
    const whole = JSON.stringify(rows);
    for (const secret of ['Gia', 'Ivo', '5551234567', 'guest.test', 'Ring the bell', 'cold'])
      expect(whole).not.toContain(secret);
    // The device that is back was dealt with: new are the other ten.
    expect(rows.filter((r) => !r.unread).map((r) => r.kind)).toEqual(['device_offline']);
    expect(await badge()).toBe(EACH.length - 1);
  });

  it('newest first, a page at a time, without one twice or missing', async () => {
    await began(20 * DAY);
    // Several in the same millisecond: the id decides.
    const same = ago(3 * DAY);
    for (let i = 0; i < 7; i++) await refund(HERE, i < 4 ? same : ago(i * DAY));
    await oneOfEach(HERE);
    const all = (await list(owner, '?limit=100')).rows.map((r) => r.id);
    expect(all).toHaveLength(7 + EACH.length);
    const paged: string[] = [];
    let next: string | null = null;
    do {
      const page: NotificationList = await list(
        owner,
        `?limit=3${next ? `&before=${encodeURIComponent(next)}` : ''}`,
      );
      paged.push(...page.rows.map((r) => r.id));
      next = page.next;
    } while (next);
    expect(paged).toEqual(all);
    expect((await api('GET', '/me/notifications?before=yesterday', owner)).statusCode).toBe(400);
  });

  it('by type, and only what is new', async () => {
    await began(DAY);
    await oneOfEach(HERE);
    expect((await kinds(owner, '?type=approvals')).sort()).toEqual([
      'credit_transfer',
      'pin_refused',
      'write_off',
    ]);
    expect(await kinds(owner, '?type=payments')).toEqual(['refund']);
    const devices = await list(owner, '?type=devices&view=unread');
    expect(devices.rows).toHaveLength(4);
    expect(devices.rows.every((r) => r.unread)).toBe(true);
    // The number is of every type, whatever is shown.
    expect(devices.unread).toBe(EACH.length - 1);
  });

  it('a day is the location’s: one place may be on tomorrow already', async () => {
    await began(2 * DAY);
    await refund(HERE, ago(26 * 60 * MIN));
    await refund(HERE);
    expect((await list()).rows.map((r) => r.today)).toEqual([true, false]);
  });
});

describe('the same thing is told once', () => {
  it('stock: when it falls below par, not on each sale after it, and again when it falls anew', async () => {
    await began(DAY);
    const flour = await stockItem(HERE, 1_500);
    await stock(flour, 1_000);
    expect(await kinds()).toEqual([]);
    await stock(flour, 900);
    await stock(flour, 700);
    await stock(flour, -50);
    expect(await kinds()).toEqual(['low_stock']);
    expect(await badge()).toBe(1);
    // Restocked: no longer new, but it happened.
    await stock(flour, 5_000);
    expect(await kinds()).toEqual(['low_stock']);
    expect(await badge()).toBe(0);
    await stock(flour, 900);
    expect(await kinds()).toEqual(['low_stock', 'low_stock']);
    // An item without a par, or archived, is nobody's news.
    const none = await stockItem(HERE, 1_500, 'Salt', 0);
    await stock(none, -5);
    const old = await stockItem(HERE, 1_500, 'Old');
    await owners.db
      .update(schema.stockItems)
      .set({ isActive: false })
      .where(eq(schema.stockItems.id, old));
    await stock(old, 5);
    expect(await kinds()).toHaveLength(2);
  });

  it('a device: one silence, however often the job runs, also twice at once', async () => {
    await began(DAY);
    const now = Date.now();
    const till = await device(HERE, 'Till', 'terminal', new Date(now - 4 * MIN));
    await noteEveryDevice(app.db);
    expect(await kinds()).toEqual([]);
    await seen(till, new Date(now - 6 * MIN));
    await Promise.all([noteEveryDevice(app.db), noteEveryDevice(app.db)]);
    expect(await noteEveryDevice(app.db)).toEqual({ noted: 0 });
    expect(await kinds()).toEqual(['device_offline']);
    expect(await badge()).toBe(1);
    await seen(till, new Date());
    await Promise.all([noteEveryDevice(app.db), noteEveryDevice(app.db)]);
    expect(await kinds()).toEqual(['device_online', 'device_offline']);
    expect(await badge()).toBe(1);
    // It goes silent anew: another one.
    await noteEveryDevice(app.db, new Date(Date.now() + 10 * MIN));
    expect(await kinds()).toHaveLength(3);
  });

  it('a tablet behind a Relay does not count, its Relay does; revoked or never seen ones neither', async () => {
    await began(DAY);
    await device(HERE, 'Behind', 'terminal', ago(30 * MIN));
    await device(HERE, 'Relay', 'relay', ago(8 * MIN));
    const gone = await device({ ...HERE, location: second }, 'Gone', 'kds', ago(9 * MIN));
    await owners.db
      .update(schema.devices)
      .set({ revokedAt: new Date() })
      .where(eq(schema.devices.id, gone));
    await noteEveryDevice(app.db);
    const { rows } = await list();
    expect(rows.map((r) => [notificationText(r).title, r.subject])).toEqual([
      ['Relay offline', 'Relay'],
    ]);
  });

  it('a printer: when it starts to need somebody, not in every report, nor each time it blinks', async () => {
    await began(DAY);
    const bad = [printer({ state: 'offline' })];
    const now = Date.now();
    await printers(HERE, [printer()], bad);
    await printers(HERE, bad, bad);
    await printers(HERE, [printer()], bad, new Date(now + MIN));
    expect(await kinds()).toEqual(['printer_problem']);
    await printers(HERE, [printer()], bad, new Date(now + 20 * MIN));
    expect(await kinds()).toHaveLength(2);
    await printers(HERE, bad, [printer()], new Date(now + 40 * MIN));
    expect(await kinds()).toHaveLength(2);
  });

  it('a refund paid back two ways is one, with the whole amount; events held behind a problem are not their own', async () => {
    await began(DAY);
    await refund(HERE, new Date(), [1_000, 700]);
    await held(HERE);
    await held(HERE, 'HELD_BEHIND');
    const { rows } = await list();
    expect(rows.map((r) => r.kind).sort()).toEqual(['refund', 'sync_problem']);
    expect(rows.find((r) => r.kind === 'refund')!.amountMinor).toBe(1_800);
  });

  it('a stored event never changes and is never deleted', async () => {
    await stock(await stockItem(HERE, 1_200), 800);
    for (const change of [
      'update notification_events set subject = $$x$$',
      'delete from notification_events',
    ])
      await expectPgError(owners.db.execute(sql.raw(change)), /./);
    await read((await list()).rows);
    await expectPgError(owners.db.execute(sql.raw('delete from notification_reads')), /./);
  });
});

describe('the first day', () => {
  it('says nothing about what was before, except what still waits for an answer', async () => {
    const old = ago(5 * DAY);
    await refund(HERE, old);
    await onlineOrder(HERE, old, ago(4 * DAY)); // expired long ago
    const waiting = await onlineOrder(HERE, ago(2 * MIN));
    const asked = await writeOff(HERE, memberOf(HERE), old);
    const pin = await refusedPin(HERE, old);
    const seenPin = await refusedPin(HERE, old);
    await owners.db
      .update(schema.approvalAlerts)
      .set({ seenAt: old, seenByName: 'Mia' })
      .where(eq(schema.approvalAlerts.id, seenPin));
    const problem = await held(HERE, 'ORDER_NOT_FOUND', old);
    // Silent since before: no news either.
    await device(HERE, 'In a drawer', 'terminal', old);
    await noteEveryDevice(app.db);
    const { rows, unread } = await list();
    // `held` made the Relay whose event it is, heard of just now.
    expect(rows.map((r) => r.id).sort()).toEqual([waiting, asked, pin, problem].sort());
    expect(unread).toBe(4);
    expect(await badge()).toBe(4);
  });

  it('somebody new starts with their own first day', async () => {
    await began(10 * DAY);
    await refund(HERE, ago(2 * DAY));
    const ana = await person('Ana', 'manager');
    expect(await kinds()).toEqual(['refund']);
    expect(await kinds(ana.token)).toEqual([]);
    await refund(HERE);
    expect(await kinds(ana.token)).toEqual(['refund']);
  });

  it('what nobody read for 30 days is no longer new, but stays in the list', async () => {
    await began(60 * DAY);
    await refund(HERE, ago(31 * DAY));
    await refund(HERE, ago(29 * DAY));
    expect((await list()).rows.map((r) => r.unread)).toEqual([true, false]);
    expect(await badge()).toBe(1);
  });
});

describe('read and unread', () => {
  it('is each person’s own', async () => {
    const ana = await person('Ana', 'manager');
    await began(DAY);
    await oneOfEach(HERE);
    const mine = (await list()).rows.find((r) => r.kind === 'refund')!;
    const { rows } = await read([mine]);
    expect(rows).toEqual([{ ...mine, unread: false }]);
    await read([mine]); // again changes nothing
    expect(await badge()).toBe(EACH.length - 2);
    expect((await list()).rows.find((r) => r.id === mine.id)!.unread).toBe(false);
    expect(await kinds(owner, '?view=unread')).not.toContain('refund');
    expect((await list(ana.token)).rows.find((r) => r.id === mine.id)!.unread).toBe(true);
  });

  it('marks everything read up to when the list was loaded: what came in since is still new', async () => {
    await began(DAY);
    await oneOfEach(HERE);
    const { now } = await list();
    await new Promise((r) => setTimeout(r, 5));
    const later = await refund(HERE);
    expect(
      (await api('POST', '/me/notifications/read-all', owner, { until: now })).statusCode,
    ).toBe(204);
    expect((await list(owner, '?view=unread')).rows.map((r) => r.id)).toEqual(later.ids);
    expect(await badge()).toBe(1);
  });

  it('one that was dealt with is new to nobody, and says how it ended', async () => {
    await began(DAY);
    const online = await onlineOrder(HERE);
    const asked = await writeOff(HERE);
    const pin = await refusedPin(HERE);
    const problem = await held(HERE);
    expect(await badge()).toBe(4);
    await owners.db
      .execute(sql`update online_orders set status = 'rejected', reject_reason = 'Too busy',
      decided_at = now(), decided_by_name = 'Mia' where id = ${online}`);
    await ok(
      api('POST', `/write-off-requests/${asked}/reject`, owner, { reason: 'She pays on Friday' }),
    );
    await ok(api('POST', `/approval-alerts/${pin}/seen`, owner, {}));
    await owners.db
      .update(schema.syncQuarantine)
      .set({ status: 'replayed' })
      .where(eq(schema.syncQuarantine.id, problem));
    expect(await badge()).toBe(0);
    const { rows } = await list();
    expect(rows.map((r) => [r.kind, r.outcome]).sort()).toEqual([
      ['online_order', 'rejected'],
      ['pin_refused', 'seen by Alice Alpha'],
      ['sync_problem', 'fixed'],
      ['write_off', 'turned down by Alice Alpha'],
    ]);
  });

  it('an online order nobody answered in time is new no longer, also before the job says so', async () => {
    await began(DAY);
    await onlineOrder(HERE, ago(15 * MIN), ago(5 * MIN));
    expect(await badge()).toBe(0);
    expect((await list()).rows[0]!.outcome).toBe('expired');
  });

  it(`stops counting at ${NOTIFICATION_COUNT_MAX}`, async () => {
    await began(DAY);
    await owners.db.insert(schema.notificationEvents).values(
      Array.from({ length: 130 }, () => ({
        ...at(HERE),
        kind: 'printer_problem' as const,
        subjectId: randomUUID(),
        subject: 'P',
        data: { state: 'offline', failed: 0 },
        dedupeKey: randomUUID(),
      })),
    );
    expect(await badge()).toBe(NOTIFICATION_COUNT_MAX);
    await ok(api('POST', '/me/notifications/read-all', owner, { until: new Date().toISOString() }));
    expect(await badge()).toBe(0);
  });
});

describe('who sees what', () => {
  it('nobody sees another location’s, another business’s or another organisation’s', async () => {
    const [other] = await owners.db
      .insert(schema.businesses)
      .values({ orgId: org, name: 'Other Bistro' })
      .returning();
    const [there] = await owners.db
      .insert(schema.locations)
      .values({
        orgId: org,
        businessId: other!.id,
        name: 'Other High St',
        timezone: 'America/New_York',
      })
      .returning();
    const local = await person('Local', 'manager', loc);
    const far = await person('Far', 'manager', second);
    const whole = await person('Whole', 'manager');
    await owners.db
      .update(schema.memberships)
      .set({ businessId: biz })
      .where(eq(schema.memberships.id, whole.id));
    const stranger = await loginAs(ctx.app, ORG_B.ownerEmail);
    await began(DAY);

    const places: Place[] = [
      HERE,
      { org, business: biz, location: second },
      { org, business: other!.id, location: there!.id },
      THERE,
    ];
    for (const p of places) await oneOfEach(p);

    const seenBy = async (token: string) => {
      const { rows, unread } = await list(token, '?limit=100');
      expect(rows.filter((r) => r.unread)).toHaveLength(unread);
      expect(await badge(token)).toBe(unread);
      return rows;
    };
    // The approvals are not a location manager's to answer: the refused PIN is.
    const local_ = await seenBy(local.token);
    expect(local_.every((r) => r.locationId === loc)).toBe(true);
    expect(local_.map((r) => r.kind).sort()).toEqual(
      EACH.filter((k) => k !== 'write_off' && k !== 'credit_transfer'),
    );
    expect((await seenBy(far.token)).every((r) => r.locationId === second)).toBe(true);
    const whole_ = await seenBy(whole.token);
    expect(whole_.every((r) => r.businessId === biz)).toBe(true);
    expect(new Set(whole_.map((r) => r.locationId).filter(Boolean))).toEqual(
      new Set([loc, second]),
    );
    const mine = await seenBy(owner);
    expect(mine).toHaveLength(3 * EACH.length);
    expect(new Set(mine.map((r) => r.businessId))).toEqual(new Set([biz, other!.id]));
    const theirs = await seenBy(stranger);
    expect(theirs).toHaveLength(EACH.length);
    expect(theirs.every((r) => r.businessId === ORG_B.ids.business)).toBe(true);

    // Naming another's in "read" answers nothing and stores nothing.
    const before = await owners.db.select().from(schema.notificationReads);
    for (const [token, rows] of [
      [local.token, theirs],
      [local.token, mine.filter((r) => r.locationId === second)],
      [whole.token, mine.filter((r) => r.businessId === other!.id)],
      [stranger, mine],
    ] as const)
      expect(
        (
          await read(
            rows.map((r) => ({ kind: r.kind, id: r.id })),
            token,
          )
        ).rows,
      ).toEqual([]);
    expect(await owners.db.select().from(schema.notificationReads)).toEqual(before);
  });

  it('only what the role may do something with; a role that hears of nothing has no bell', async () => {
    const people = {
      manager: await person('Man', 'manager'),
      staff: await person('Stu', 'staff'),
      bookkeeper: await person('Boo', 'bookkeeper'),
    };
    await began(DAY);
    await oneOfEach(HERE);
    for (const { token } of Object.values(people)) {
      const { membership } = await ok(api('GET', '/me', token));
      const may: string[] = notificationKindsFor(membership);
      expect((await kinds(token)).sort()).toEqual(EACH.filter((k) => may.includes(k)));
    }
    expect(await kinds(people.staff.token)).toEqual(['online_order']);
    const none = await ok(
      api('POST', '/roles', owner, {
        copyOf: 'staff',
        name: 'Nothing',
        permissions: ['finance:view'],
      }),
    );
    const nobody = await person('Nobody', none.key);
    expect(await badge(nobody.token)).toBeNull();
    expect((await api('GET', '/me/notifications', nobody.token)).statusCode).toBe(403);
  });

  it('a request is for whoever may answer it: not who asked, nor whose debt it is', async () => {
    await began(DAY);
    const me = { userId: ORG_A.ids.ownerUser, id: ORG_A.ids.ownerMembership };
    await writeOff(HERE, me);
    await transfer(HERE, me);
    expect(await list()).toMatchObject({ rows: [], unread: 0 });
    // My own staff account.
    const [mine] = await owners.db
      .insert(schema.customers)
      .values({
        orgId: org,
        businessId: biz,
        name: 'Alice Alpha',
        membershipId: me.id,
        consentOn: '2026-12-01',
        addedByName: 'Alice',
      })
      .returning();
    const by = memberOf(HERE);
    await owners.db.insert(schema.writeOffRequests).values({
      id: randomUUID(),
      orgId: org,
      businessId: biz,
      customerId: mine!.id,
      amountMinor: 100,
      reason: 'x',
      owedMinor: 100,
      askedByUserId: by.userId,
      askedByMembershipId: by.id,
      askedByName: 'Sam',
    });
    expect(await list()).toMatchObject({ rows: [], unread: 0 });
    await writeOff(HERE);
    expect(await kinds()).toEqual(['write_off']);
  });

  it('a till’s PIN session has no bell', async () => {
    await device(HERE, 'Till');
    await owners.db.execute(sql`delete from devices`);
    const token = 'pin-session-device';
    const { createHash } = await import('node:crypto');
    await owners.db.insert(schema.devices).values({
      ...at(HERE),
      name: 'T',
      kind: 'terminal',
      tokenHash: createHash('sha256').update(token).digest('hex'),
    });
    const pin = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/pin-login',
      headers: { 'x-device-token': token },
      payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
    });
    expect(pin.statusCode, pin.body).toBe(200);
    const res = await api('GET', '/me/notifications', pin.json().accessToken);
    expect([401, 403]).toContain(res.statusCode);
  });
});

describe('the 15-second refresh', () => {
  it('is one query that finds everything through an index', async () => {
    await began(DAY);
    await oneOfEach(HERE);
    const claims = {
      typ: 'user',
      sub: ORG_A.ids.ownerUser,
      mid: ORG_A.ids.ownerMembership,
      org,
      bid: null,
      lid: null,
      perms: [
        'pos:use',
        'inventory:view',
        'devices:manage',
        'customers:write_off',
        'credit:transfer',
        'orders:void',
        'reports:read',
      ],
    } as unknown as Parameters<typeof countUnread>[1];
    let queries = 0;
    await withTenant(app.db, org, async (tx) => {
      const execute = tx.execute.bind(tx);
      tx.execute = ((q: never) => {
        queries++;
        return execute(q);
      }) as typeof tx.execute;
      expect(await countUnread(tx, claims)).toBe(EACH.length - 1);
      expect(queries).toBe(1);

      // Small tables are read whole whatever there is; without that, every one of these has an index to use.
      await execute(sql`set local enable_seqscan = off`);
      const query = new PgDialect().sqlToQuery(unreadQuery(claims, NOTIFICATION_KINDS, new Date()));
      expect(query.params.length).toBeGreaterThan(0);
      const { rows } = await execute<{ 'QUERY PLAN': string }>(
        sql`explain ${unreadQuery(claims, NOTIFICATION_KINDS, new Date())}`,
      );
      const plan = rows.map((r) => r['QUERY PLAN']).join('\n');
      for (const table of [
        'notification_events',
        'notification_reads',
        'online_orders',
        'sync_quarantine',
        'write_off_requests',
        'credit_transfers',
        'approval_alerts',
        'payments',
      ])
        expect(plan, table).not.toMatch(new RegExp(`Seq Scan on ${table}`));
    });
  });
});
