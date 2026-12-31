import { schema } from '@tably/db/pg';
import {
  computeTax,
  FAKE_HUMAN_TOKEN,
  MAX_ORDERS_PER_PHONE_PER_DAY,
  newId,
  PUBLIC_ONLINE_ORDER_KEYS,
  PUBLIC_PHOTO_CACHE,
  type KitchenBoard,
  type Order,
} from '@tably/domain';
import { and, eq, sql } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, logSerializers } from '../src/app';
import { loadConfig } from '../src/config';
import { createDb } from '../src/db';
import { type LogMailer, maskAddress } from '../src/mail';
import { GuestMail } from '../src/online/guest-mail';
import {
  createHumanCheck,
  FakeHumanCheck,
  SITEVERIFY_URL,
  TurnstileCheck,
} from '../src/online/human-check';
import { expireEveryOrg } from '../src/online/online-orders';
import { anonymiseEveryOrg } from '../src/online/retention';
import { seedDemoMenu } from '../src/seed/seed-menu';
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

// Phase 7 slice 6, pay at pickup (plan §0): a guest checks out with a name and phone number, staff accept (a takeaway
// order sent to the kitchen) or reject it, unaccepted orders expire, and payment is taken at the till.

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
let ownerB: string;
let staff: string;
const owners = createDb(process.env.DATABASE_OWNER_URL!);
const runtime = createDb(process.env.DATABASE_URL!);
const SLUG = 'alpha-camden';
const loc = ORG_A.ids.location;

beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
  await owners.pool.end();
  await runtime.pool.end();
});

let ip = 0;
/** Each call from its own address, so the per-guest rate limits only bite where a test means them to. */
const nextIp = () => `198.51.100.${(ip++ % 250) + 1}`;

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const api = (method: Method, url: string, token: string | null, payload?: unknown, from?: string) =>
  ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: token ? bearer(token) : {},
    payload: payload as never,
    remoteAddress: from ?? nextIp(),
  });

interface MenuItem {
  id: string;
  name: string;
  priceMinor: number;
  modifierGroups: unknown[];
}
let plain: MenuItem;
let other: MenuItem;

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  ownerB = await loginAs(ctx.app, ORG_B.ownerEmail);
  await seedDemoMenu(owners.db, ORG_A.ids.org, ORG_A.ids.business);
  const put = await api('PUT', `/locations/${loc}/storefront`, owner, {
    slug: SLUG,
    displayName: 'Alpha Bistro',
    contactPhone: '(212) 555-0100',
  });
  expect(put.statusCode, put.body).toBe(200);
  // Open all day, every day, so the tests never depend on the time they run.
  const hours = await api('PUT', `/locations/${loc}/storefront/hours`, owner, {
    weekly: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
      weekday,
      opensMinute: 0,
      closesMinute: 1440,
    })),
    closedDays: [],
  });
  expect(hours.statusCode, hours.body).toBe(200);
  expect(
    (await api('POST', `/locations/${loc}/storefront/publish`, owner, { published: true }))
      .statusCode,
  ).toBe(200);
  // Pickup is off until somebody turns it on.
  const on = await api('PUT', `/locations/${loc}/storefront/switches`, owner, {
    pickupOrders: true,
  });
  expect(on.statusCode, on.body).toBe(200);
  const menu = (await api('GET', `/public/storefronts/${SLUG}/menu`, null)).json();
  const items: MenuItem[] = menu.categories.flatMap((c: { items: MenuItem[] }) => c.items);
  const plains = items.filter((i) => i.modifierGroups.length === 0);
  plain = plains[0]!;
  other = plains[1]!;
  const pin = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
  });
  staff = pin.json().accessToken;
});

async function firstSlot(): Promise<string> {
  const q = await api('POST', `/public/storefronts/${SLUG}/quotes`, null, {
    lines: [{ menuItemId: plain.id, quantity: 1 }],
  });
  expect(q.statusCode, q.body).toBe(200);
  return q.json().pickupAt;
}

function checkoutBody(over: Record<string, unknown> = {}) {
  return {
    idempotencyKey: newId(),
    humanToken: FAKE_HUMAN_TOKEN,
    lines: [
      { menuItemId: plain.id, quantity: 2, note: 'no onions' },
      { menuItemId: other.id, quantity: 1 },
    ],
    name: 'Lucia',
    phone: '(212) 555-0199',
    note: 'Ring the bell',
    ...over,
  };
}
const checkout = (body: object, from?: string) =>
  api('POST', `/public/storefronts/${SLUG}/orders`, null, body, from);
const status = (token: string) => api('GET', `/public/online-orders/${token}`, null);

const onlineRows = () =>
  owners.db.select().from(schema.onlineOrders).where(eq(schema.onlineOrders.orgId, ORG_A.ids.org));
const saleEntries = (orderId?: string) =>
  owners.db
    .select()
    .from(schema.journalEntries)
    .where(
      and(
        eq(schema.journalEntries.orgId, ORG_A.ids.org),
        eq(schema.journalEntries.sourceType, 'order'),
        orderId ? eq(schema.journalEntries.sourceId, orderId) : undefined,
      ),
    );

describe('checkout (pay at pickup)', () => {
  it('prices the order on the server and waits for the restaurant; a double click or retry never makes two', async () => {
    const pickupAt = await firstSlot();
    const body = checkoutBody({ pickupAt });
    const first = await checkout(body);
    expect(first.statusCode, first.body).toBe(201);
    expect(first.headers['cache-control']).toBe('no-store');
    const { token, order } = first.json();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Object.keys(order).sort()).toEqual([...PUBLIC_ONLINE_ORDER_KEYS].sort());
    expect(order).toMatchObject({ status: 'pending', number: null, paid: false, pickupAt });
    // The server's prices: the menu's, tax per line, nothing from the browser.
    const net = plain.priceMinor * 2 + other.priceMinor;
    const tax =
      computeTax(plain.priceMinor * 2, 88_750).taxMinor +
      computeTax(other.priceMinor, 88_750).taxMinor;
    expect(order).toMatchObject({ subtotalMinor: net, taxMinor: tax, totalMinor: net + tax });

    // The same checkout again, one after another and five at once: the same order and token, one row.
    const again = await checkout(body);
    expect(again.statusCode).toBe(200);
    expect(again.json().token).toBe(token);
    const burst = await Promise.all(Array.from({ length: 5 }, () => checkout(body)));
    for (const r of burst) {
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json().token).toBe(token);
    }
    const parallel = checkoutBody({ pickupAt, phone: '(212) 555-0177' });
    const racing = await Promise.all(Array.from({ length: 5 }, () => checkout(parallel)));
    expect(racing.map((r) => r.statusCode).sort()).toEqual([200, 200, 200, 200, 201]);
    expect(new Set(racing.map((r) => r.json().token)).size).toBe(1);
    expect(await onlineRows()).toHaveLength(2);

    // The same key with another basket is refused, not mixed up with the first.
    const reused = await checkout({ ...body, lines: [{ menuItemId: plain.id, quantity: 9 }] });
    expect(reused.statusCode).toBe(409);
    expect(reused.json().error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(await onlineRows()).toHaveLength(2);
  });

  it('never takes a price, total or tax from the browser', async () => {
    const pickupAt = await firstSlot();
    for (const extra of [
      { totalMinor: 1 },
      { subtotalMinor: 1 },
      { lines: [{ menuItemId: plain.id, quantity: 1, unitPriceMinor: 1 }] },
      { lines: [{ menuItemId: plain.id, quantity: 1, priceMinor: 1 }] },
    ]) {
      const res = await checkout(checkoutBody({ pickupAt, ...extra }));
      expect(res.statusCode, JSON.stringify(extra)).toBe(400);
    }
    expect(await onlineRows()).toHaveLength(0);

    // A price changed after checkout: the guest pays what they were quoted, as the server priced it then.
    const res = await checkout(
      checkoutBody({ pickupAt, lines: [{ menuItemId: plain.id, quantity: 1 }] }),
    );
    expect(res.statusCode, res.body).toBe(201);
    const quoted = res.json().order.totalMinor;
    const patched = await api('PATCH', `/menu-items/${plain.id}`, owner, {
      basePriceMinor: plain.priceMinor + 500,
    });
    expect(patched.statusCode, patched.body).toBe(200);
    const [row] = await onlineRows();
    const accepted = await api('POST', `/online-orders/${row!.id}/accept`, owner);
    expect(accepted.statusCode, accepted.body).toBe(200);
    expect(accepted.json().order.totalMinor).toBe(quoted);
    expect(accepted.json().order.lines[0].unitPriceMinor).toBe(plain.priceMinor);
  });

  it('is not accepted while the drawer of an earlier day is open; the guest still waits, and it is once that is closed', async () => {
    const pickupAt = await firstSlot();
    const placed = await checkout(checkoutBody({ pickupAt }));
    expect(placed.statusCode, placed.body).toBe(201);
    const [row] = await onlineRows();
    const shift = (
      await api('POST', `/locations/${row!.locationId}/shifts`, owner, { openingFloatMinor: 0 })
    ).json().id as string;
    await owners.db.execute(
      sql`update shifts set opened_at = opened_at - interval '24 hours' where id = ${shift}`,
    );
    const accept = () => api('POST', `/online-orders/${row!.id}/accept`, owner);
    const no = await accept();
    expect([no.statusCode, no.json().error.code]).toEqual([409, 'OLD_SHIFT_OPEN']);
    expect((await onlineRows())[0]).toMatchObject({ status: 'pending', orderId: null });
    expect(await owners.db.select().from(schema.orders)).toEqual([]);

    await api('POST', `/shifts/${shift}/count`, owner, { count: {} });
    expect((await api('POST', `/shifts/${shift}/close`, owner, {})).statusCode).toBe(200);
    expect((await accept()).statusCode).toBe(200);
  });

  it('refuses items that changed and a slot that is full', async () => {
    const pickupAt = await firstSlot();
    const unknown = await checkout(
      checkoutBody({ pickupAt, lines: [{ menuItemId: newId(), quantity: 1 }] }),
    );
    expect(unknown.statusCode).toBe(409);
    expect(unknown.json().error.code).toBe('BASKET_CHANGED');

    await owners.db
      .update(schema.storefronts)
      .set({ slotCapacity: 1 })
      .where(eq(schema.storefronts.locationId, loc));
    expect((await checkout(checkoutBody({ pickupAt }))).statusCode).toBe(201);
    const full = await checkout(checkoutBody({ pickupAt, phone: '(212) 555-0111' }));
    expect(full.statusCode).toBe(409);
    expect(full.json().error.code).toBe('SLOT_TAKEN');
    const q = await api('POST', `/public/storefronts/${SLUG}/quotes`, null, {
      lines: [{ menuItemId: plain.id, quantity: 1 }],
    });
    expect(q.json().slots.map((s: { startsAt: string }) => s.startsAt)).not.toContain(pickupAt);
  });
});

describe('the guest status page', () => {
  it('opens only with its secret token, which is not stored, and shows nothing internal', async () => {
    const pickupAt = await firstSlot();
    const res = await checkout(checkoutBody({ pickupAt }));
    const { token } = res.json();
    const [row] = await onlineRows();

    const page = await status(token);
    expect(page.statusCode).toBe(200);
    expect(page.headers['cache-control']).toBe('no-store');
    expect(Object.keys(page.json()).sort()).toEqual([...PUBLIC_ONLINE_ORDER_KEYS].sort());
    for (const secret of [
      row!.id,
      ORG_A.ids.org,
      ORG_A.ids.business,
      loc,
      row!.guestPhone,
      '555-0199',
      row!.idempotencyKey,
      row!.statusTokenHash,
    ])
      expect(page.body).not.toContain(secret);

    const unknownBody = (await status('A'.repeat(43))).body;
    const tries = [
      'A'.repeat(43),
      token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A'),
      row!.id,
      row!.statusTokenHash,
      token.slice(0, 20),
      `${token}x`,
      '../../storefronts/alpha-camden',
    ];
    for (const t of tries) {
      const r = await status(encodeURIComponent(t));
      expect(r.statusCode, t).toBe(404);
      expect(r.body).toBe(unknownBody);
    }
    // Only a hash of the token is kept: no column holds the token itself.
    const raw = await owners.db.execute(
      sql`select row_to_json(o)::text as j from online_orders o where id = ${row!.id}`,
    );
    expect(String(raw.rows[0]!.j)).not.toContain(token);

    // The lookup function gives ids only, and only for the right hash; the app cannot list orders across tenants.
    const viaFn = await runtime.db.execute(
      sql`select * from public_online_order_by_token(${'nope'})`,
    );
    expect(viaFn.rows).toHaveLength(0);
    const leak = await runtime.db.execute(sql`select count(*)::int as n from online_orders`);
    expect(leak.rows[0]!.n).toBe(0);
  });
});

describe('staff decide, the till takes payment', () => {
  it('accepted orders reach the kitchen; only a payment at the till posts the sale; rejected and expired post nothing', async () => {
    const pickupAt = await firstSlot();
    const tokens: string[] = [];
    for (const phone of ['(212) 555-0101', '(212) 555-0102', '(212) 555-0103']) {
      const r = await checkout(checkoutBody({ pickupAt, phone }));
      expect(r.statusCode, r.body).toBe(201);
      tokens.push(r.json().token);
    }
    const list = await api('GET', `/locations/${loc}/online-orders`, owner);
    expect(list.statusCode, list.body).toBe(200);
    const pending = list.json().orders;
    expect(pending.map((o: { status: string }) => o.status)).toEqual([
      'pending',
      'pending',
      'pending',
    ]);
    const byPhone = (p: string) =>
      pending.find((o: { guestPhone: string }) => o.guestPhone === p).id as string;
    const [a, b, c] = ['+12125550101', '+12125550102', '+12125550103'].map(byPhone);

    // Accept: a takeaway order, every line sent to the kitchen, nothing in the books yet.
    const accepted = await api('POST', `/online-orders/${a}/accept`, staff);
    expect(accepted.statusCode, accepted.body).toBe(200);
    const order = accepted.json().order;
    expect(order).toMatchObject({ type: 'takeaway', status: 'open' });
    expect(order.note).toContain('Online pickup');
    expect(order.lines.every((l: { status: string }) => l.status === 'sent')).toBe(true);
    const tickets = await owners.db
      .select()
      .from(schema.kitchenTickets)
      .where(eq(schema.kitchenTickets.orderId, order.id));
    expect(tickets.length).toBeGreaterThan(0);
    expect(order.totalMinor).toBe(accepted.json().onlineOrder.totalMinor);
    // Accepting twice is the same order.
    const twice = await api('POST', `/online-orders/${a}/accept`, owner);
    expect(twice.json().order.id).toBe(order.id);
    expect((await status(tokens[0]!)).json()).toMatchObject({
      status: 'accepted',
      number: order.orderNumber,
      paid: false,
    });

    // Reject with a reason the guest sees; then it cannot be accepted.
    const rejected = await api('POST', `/online-orders/${b}/reject`, owner, {
      reason: 'Out of fresh pasta tonight',
    });
    expect(rejected.statusCode, rejected.body).toBe(200);
    expect((await status(tokens[1]!)).json()).toMatchObject({
      status: 'rejected',
      rejectReason: 'Out of fresh pasta tonight',
    });
    const late = await api('POST', `/online-orders/${b}/accept`, owner);
    expect(late.statusCode).toBe(409);
    expect(late.json().error.code).toBe('ONLINE_ORDER_DECIDED');

    // Nobody accepts the third in time: the job expires it.
    expect((await expireEveryOrg(runtime.db, new Date(Date.now() + 11 * 60_000))).expired).toBe(1);
    expect((await status(tokens[2]!)).json().status).toBe('expired');
    const tooLate = await api('POST', `/online-orders/${c}/accept`, owner);
    expect(tooLate.json().error.code).toBe('ONLINE_ORDER_DECIDED');

    // Nothing posted: not for the accepted but unpaid order, and rejected or expired ones have no order at all.
    expect(await saleEntries()).toHaveLength(0);
    const posOrders = await owners.db
      .select()
      .from(schema.orders)
      .where(eq(schema.orders.locationId, loc));
    expect(posOrders.map((o) => o.id)).toEqual([order.id]);

    // Paid at the till by card: the sale posts once, like any order.
    const paid = await api('POST', `/orders/${order.id}/payments`, staff, {
      method: 'card',
      amountMinor: order.totalMinor,
      reference: 'A1B2C3',
    });
    expect(paid.statusCode, paid.body).toBe(201);
    expect(paid.json().order.status).toBe('paid');
    const again = await api('POST', `/orders/${order.id}/payments`, staff, {
      method: 'card',
      amountMinor: 1,
    });
    expect(again.statusCode).toBe(409);
    const entries = await saleEntries(order.id);
    expect(entries).toHaveLength(1);
    expect(await saleEntries()).toHaveLength(1);
    expect((await status(tokens[0]!)).json()).toMatchObject({ status: 'accepted', paid: true });
  });

  it('pauses, refuses a Relay location, and keeps other organisations out', async () => {
    const pickupAt = await firstSlot();
    const paused = await api('POST', `/locations/${loc}/online-pause`, staff, { minutes: 15 });
    expect(paused.statusCode, paused.body).toBe(200);
    expect(paused.json().pausedUntil).not.toBeNull();
    const refused = await checkout(checkoutBody({ pickupAt }));
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.code).toBe('ORDERING_PAUSED');
    expect((await api('GET', `/public/storefronts/${SLUG}`, null)).json().orderingOpen).toBe(false);
    expect(
      (await api('POST', `/locations/${loc}/online-pause`, owner, { minutes: 0 })).json()
        .pausedUntil,
    ).toBeNull();
    const res = await checkout(checkoutBody({ pickupAt }));
    expect(res.statusCode, res.body).toBe(201);
    const [row] = await onlineRows();

    // Another organisation sees no such location or order.
    expect((await api('GET', `/locations/${loc}/online-orders`, ownerB)).statusCode).toBe(404);
    expect((await api('POST', `/online-orders/${row!.id}/accept`, ownerB)).statusCode).toBe(404);
    expect(
      (await api('POST', `/online-orders/${row!.id}/reject`, ownerB, { reason: 'x' })).statusCode,
    ).toBe(404);

    // A Relay location whose Relay is out of reach takes no orders; the Relay accepts the others (slice 7), not HQ.
    await owners.db.insert(schema.devices).values({
      orgId: ORG_A.ids.org,
      businessId: ORG_A.ids.business,
      locationId: loc,
      name: 'Back office Relay',
      kind: 'relay',
      tokenHash: 'relay-token-hash-online-test',
      lastSeenAt: new Date(Date.now() - 5 * 60_000),
    });
    const relay = await checkout(checkoutBody({ pickupAt, phone: '(212) 555-0122' }));
    expect(relay.statusCode).toBe(409);
    expect(relay.json().error.code).toBe('LOCATION_OFFLINE');
    expect(relay.body).not.toContain('Back office Relay');
    const ownedAccept = await api('POST', `/online-orders/${row!.id}/accept`, owner);
    expect(ownedAccept.statusCode).toBe(409);
    expect(ownedAccept.json().error.code).toBe('RELAY_OWNED');
  });
});

describe('limits against fake orders', () => {
  it('caps open orders per phone number, however it is typed', async () => {
    const pickupAt = await firstSlot();
    expect((await checkout(checkoutBody({ pickupAt, phone: '(212) 555-0150' }))).statusCode).toBe(
      201,
    );
    expect((await checkout(checkoutBody({ pickupAt, phone: '212.555.0150' }))).statusCode).toBe(
      201,
    );
    const third = await checkout(checkoutBody({ pickupAt, phone: '+1 212 555 0150' }));
    expect(third.statusCode).toBe(409);
    expect(third.json().error.code).toBe('TOO_MANY_OPEN_ORDERS');
    // Another number is fine; once one is rejected, there is room again.
    expect((await checkout(checkoutBody({ pickupAt, phone: '(212) 555-0151' }))).statusCode).toBe(
      201,
    );
    const [one] = await onlineRows();
    await api('POST', `/online-orders/${one!.id}/reject`, owner, { reason: 'Duplicate' });
    expect((await checkout(checkoutBody({ pickupAt, phone: '2125550150' }))).statusCode).toBe(201);
    expect((await checkout(checkoutBody({ pickupAt, phone: 'not a phone' }))).statusCode).toBe(400);
  });

  it('rate-limits checkout and the status page per guest', async () => {
    const limited = await createTestApp({ RATE_LIMIT_ENABLED: 'true' });
    try {
      const send = (from: string) =>
        limited.app.inject({
          method: 'POST',
          url: `/api/v1/public/storefronts/${SLUG}/orders`,
          payload: { idempotencyKey: 'x' },
          remoteAddress: from,
        });
      const codes: number[] = [];
      for (let i = 0; i < 11; i++) codes.push((await send('203.0.113.77')).statusCode);
      expect(codes.slice(0, 10).every((c) => c === 400)).toBe(true);
      expect(codes[10]).toBe(429);
      // Another guest is not held back.
      expect((await send('203.0.113.78')).statusCode).toBe(400);
      let last = 0;
      for (let i = 0; i < 70 && last !== 429; i++)
        last = (
          await limited.app.inject({
            method: 'GET',
            url: `/api/v1/public/online-orders/${'A'.repeat(43)}`,
            remoteAddress: '203.0.113.79',
          })
        ).statusCode;
      expect(last).toBe(429);
    } finally {
      await limited.app.close();
    }
  });
});

describe('on the terminal and the kitchen display', () => {
  /** A waiting order of 2 × plain + 1 × other; returns its id. */
  async function waitingOrder(phone = '(212) 555-0177') {
    const pickupAt = await firstSlot();
    const res = await checkout(checkoutBody({ pickupAt, phone }));
    expect(res.statusCode, res.body).toBe(201);
    const rows = await onlineRows();
    return rows.find((r) => r.guestPhone === '+1' + phone.replace(/\D/g, ''))!.id;
  }

  it('two people accepting at once make one order', async () => {
    const id = await waitingOrder();
    const [a, b] = await Promise.all([
      api('POST', `/online-orders/${id}/accept`, staff),
      api('POST', `/online-orders/${id}/accept`, owner),
    ]);
    expect(a.statusCode, a.body).toBe(200);
    expect(b.statusCode, b.body).toBe(200);
    expect(a.json().order.id).toBe(b.json().order.id);
    const posOrders = await owners.db
      .select()
      .from(schema.orders)
      .where(eq(schema.orders.orgId, ORG_A.ids.org));
    expect(posOrders).toHaveLength(1);
    const tickets = await owners.db
      .select()
      .from(schema.kitchenTickets)
      .where(eq(schema.kitchenTickets.orderId, a.json().order.id));
    expect(tickets.length).toBeGreaterThan(0);
    // A reject racing the accept loses: the order was decided.
    const late = await api('POST', `/online-orders/${id}/reject`, staff, { reason: 'Busy' });
    expect(late.json().error.code).toBe('ONLINE_ORDER_DECIDED');
  });

  it('marks online tickets on the kitchen display with the guest and pickup time', async () => {
    const id = await waitingOrder();
    expect((await api('POST', `/online-orders/${id}/accept`, staff)).statusCode).toBe(200);
    // pair a kitchen display the way HQ and the device do it
    const code = (
      await api('POST', '/devices/pairing-codes', owner, {
        locationId: loc,
        kind: 'kds',
        name: 'Kitchen screen',
      })
    ).json().code as string;
    const paired = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/devices/pair',
      payload: { code },
    });
    const board = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/kds/board',
      headers: { 'x-device-token': paired.json().deviceToken },
    });
    expect(board.statusCode, board.body).toBe(200);
    const tickets = board.json().tickets as {
      orderType: string;
      online: { guestName: string; pickupLabel: string; pickupAt: string } | null;
    }[];
    expect(tickets.length).toBeGreaterThan(0);
    const [row] = await onlineRows();
    for (const t of tickets) {
      expect(t.orderType).toBe('takeaway');
      expect(t.online?.guestName).toBe('Lucia');
      expect(t.online?.pickupAt).toBe(row!.pickupAt.toISOString());
      expect(t.online?.pickupLabel).toMatch(/^\d{2}:\d{2}$/);
    }
  });

  it('closes an accepted order nobody collected: no sale, the food made logged as waste', async () => {
    // Inventory is live: one stock item, a recipe for the plain item (1 each a portion) and a posted first count.
    const dough = (
      await api('POST', `/businesses/${ORG_A.ids.business}/stock-items`, owner, {
        name: 'Dough ball',
        category: 'food',
        baseUnit: 'each',
      })
    ).json();
    const recipe = await api('POST', `/businesses/${ORG_A.ids.business}/recipes`, owner, {
      target: { kind: 'menu_item', id: plain.id },
      yieldMilli: 1_000,
      validFrom: '2026-01-01T00:00:00Z',
      lines: [{ stockItemId: dough.id, qtyMilli: 1_000 }],
    });
    expect(recipe.statusCode, recipe.body).toBe(201);
    const count = (
      await api('POST', `/locations/${loc}/stock-counts`, owner, { kind: 'first' })
    ).json();
    expect(
      (
        await api('PUT', `/stock-counts/${count.id}/lines`, owner, {
          lines: [{ stockItemId: dough.id, countedMilli: 10_000, valueMinor: 500 }],
        })
      ).statusCode,
    ).toBe(200);
    expect((await api('POST', `/stock-counts/${count.id}/post`, owner)).statusCode).toBe(200);

    const id = await waitingOrder();
    // Not accepted yet: nothing to close.
    const early = await api('POST', `/online-orders/${id}/not-collected`, owner, { reason: 'x' });
    expect(early.json().error.code).toBe('NOT_ACCEPTED');
    const accepted = (await api('POST', `/online-orders/${id}/accept`, staff)).json();
    const orderId = accepted.order.id as string;

    // Staff without orders:void need a manager's PIN; a wrong one is refused.
    const noPin = await api('POST', `/online-orders/${id}/not-collected`, staff, {
      reason: 'Guest did not come',
    });
    expect(noPin.statusCode).toBe(403);
    expect(noPin.json().error.code).toBe('APPROVAL_REQUIRED');
    const wrong = await api('POST', `/online-orders/${id}/not-collected`, staff, {
      reason: 'Guest did not come',
      approval: { membershipId: ORG_A.manager!.membershipId, pin: '0000' },
    });
    expect(wrong.statusCode).toBe(403);

    const closed = await api('POST', `/online-orders/${id}/not-collected`, staff, {
      reason: 'Guest did not come',
      approval: { membershipId: ORG_A.manager!.membershipId, pin: MANAGER_PIN },
    });
    expect(closed.statusCode, closed.body).toBe(200);
    const result = closed.json();
    expect(result.onlineOrder.status).toBe('not_collected');
    expect(result.onlineOrder.closedReason).toBe('Guest did not come');
    expect(result.onlineOrder.closedApprovedByName).toBeTruthy();
    // 2 dough balls at the average cost of 50¢
    expect(result.waste).toEqual({ items: 1, valueMinor: 100 });

    // The POS order is voided with its lines on record; nothing was sold or paid.
    const [order] = await owners.db
      .select()
      .from(schema.orders)
      .where(eq(schema.orders.id, orderId));
    expect(order!.status).toBe('void');
    const lines = await owners.db
      .select()
      .from(schema.orderLines)
      .where(eq(schema.orderLines.orderId, orderId));
    expect(
      lines.every((l) => l.status === 'void' && l.voidReason?.startsWith('Not collected')),
    ).toBe(true);
    expect(await saleEntries()).toHaveLength(0);
    const waste = await owners.db
      .select()
      .from(schema.stockWaste)
      .where(eq(schema.stockWaste.orgId, ORG_A.ids.org));
    expect(waste).toHaveLength(1);
    expect(waste[0]).toMatchObject({ reason: 'not_collected', qtyMilli: 2_000, valueMinor: 100 });
    const wasteEntries = await owners.db
      .select()
      .from(schema.journalEntries)
      .where(
        and(
          eq(schema.journalEntries.sourceType, 'stock_waste'),
          eq(schema.journalEntries.sourceId, waste[0]!.id),
        ),
      );
    expect(wasteEntries).toHaveLength(1);
    const [level] = await owners.db
      .select()
      .from(schema.stockLevels)
      .where(eq(schema.stockLevels.stockItemId, dough.id));
    expect(level).toMatchObject({ qtyMilli: 8_000, valueMinor: 400 });

    // Once only; the guest's page says so; the phone has room again.
    const again = await api('POST', `/online-orders/${id}/not-collected`, owner, { reason: 'x' });
    expect(again.json().error.code).toBe('ONLINE_ORDER_DECIDED');
    const list = (await api('GET', `/locations/${loc}/online-orders`, staff)).json();
    expect(list.orders[0].status).toBe('not_collected');
  });

  it('refuses to close an order that was paid', async () => {
    const id = await waitingOrder();
    const accepted = (await api('POST', `/online-orders/${id}/accept`, staff)).json();
    const pay = await api('POST', `/orders/${accepted.order.id}/payments`, staff, {
      method: 'card',
      amountMinor: accepted.order.totalMinor,
      reference: 'A1',
    });
    expect(pay.statusCode, pay.body).toBe(201);
    const closed = await api('POST', `/online-orders/${id}/not-collected`, owner, { reason: 'x' });
    expect(closed.statusCode).toBe(409);
    expect(closed.json().error.code).toBe('ONLINE_ORDER_PAID');
    expect(await saleEntries(accepted.order.id)).toHaveLength(1);
  });
});

describe('online sales in the sales report (slice 8)', () => {
  it('splits sales by channel, refunds on the online channel, and rebuilds rollups made before channels', async () => {
    const pickupAt = await firstSlot();
    const res = await checkout(checkoutBody({ pickupAt, phone: '(212) 555-0171' }));
    expect(res.statusCode, res.body).toBe(201);
    const id = (await onlineRows()).find((r) => r.guestPhone === '+12125550171')!.id;
    const accepted = (await api('POST', `/online-orders/${id}/accept`, staff)).json();
    const order = accepted.order as { id: string; totalMinor: number; tradingDay: string };
    const pay = await api('POST', `/orders/${order.id}/payments`, staff, {
      method: 'card',
      amountMinor: order.totalMinor,
      reference: 'C1',
    });
    expect(pay.statusCode, pay.body).toBe(201);
    const paid = pay.json().order as { subtotalMinor: number; taxMinor: number };
    const day = order.tradingDay;
    const summary = async () => {
      const r = await api(
        'GET',
        `/businesses/${ORG_A.ids.business}/sales-summary?from=${day}&to=${day}&compare=none`,
        owner,
      );
      expect(r.statusCode, r.body).toBe(200);
      return r.json();
    };

    let r = await summary();
    expect(r.current.byChannel).toEqual([
      { channel: 'venue', orders: 0, netMinor: 0, taxMinor: 0, grossMinor: 0 },
      {
        channel: 'online',
        orders: 1,
        netMinor: paid.subtotalMinor,
        taxMinor: paid.taxMinor,
        grossMinor: paid.subtotalMinor + paid.taxMinor,
      },
    ]);
    expect(r.matchesLedger).toBe(true);

    // A rollup stored before the summary had channels is rebuilt on read.
    await owners.db.execute(
      sql`update daily_sales_rollups set data = jsonb_set(data, '{summary}', (data->'summary') - 'byChannel')
          where location_id = ${loc}`,
    );
    r = await summary();
    expect(r.current.byChannel[1]).toMatchObject({ channel: 'online', orders: 1 });

    // Refunded in full at the till: it comes off the online channel, the books still agree.
    const refund = await api('POST', `/orders/${order.id}/refunds`, staff, {
      method: 'card',
      reason: 'Wrong order',
      approval: { membershipId: ORG_A.manager!.membershipId, pin: MANAGER_PIN },
    });
    expect(refund.statusCode, refund.body).toBe(201);
    r = await summary();
    expect(r.current.byChannel[1]).toMatchObject({
      channel: 'online',
      orders: 1,
      netMinor: 0,
      taxMinor: 0,
    });
    expect(r.current.byChannel[0]).toMatchObject({ channel: 'venue', netMinor: 0 });
    expect(r.matchesLedger).toBe(true);
  });
});

describe('status links never reach a log (slice 9)', () => {
  it('redacts the token from request logs and from logged errors', async () => {
    const lines: string[] = [];
    const logged = await buildApp(
      loadConfig({ ...process.env, LOG_LEVEL: 'info', QUEUES_ENABLED: 'false' }),
      { logStream: { write: (line: string) => void lines.push(line) } },
    );
    try {
      const pickupAt = await firstSlot();
      const placed = await logged.app.inject({
        method: 'POST',
        url: `/api/v1/public/storefronts/${SLUG}/orders`,
        payload: checkoutBody({ pickupAt, phone: '(212) 555-0181' }),
      });
      expect(placed.statusCode, placed.body).toBe(201);
      const token = placed.json().token as string;
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      // A link one character off (never the real one, whatever its last character).
      const wrong = token.slice(0, 42) + (token.endsWith('A') ? 'B' : 'A');
      const page = await logged.app.inject({
        method: 'GET',
        url: `/api/v1/public/online-orders/${token}`,
      });
      expect(page.statusCode).toBe(200);
      const unknown = await logged.app.inject({
        method: 'GET',
        url: `/api/v1/public/online-orders/${wrong}?x=1`,
      });
      expect(unknown.statusCode).toBe(404);

      const log = lines.join('');
      expect(log).toContain('/api/v1/public/online-orders/[redacted]');
      expect(log).not.toContain(token);
      expect(log).not.toContain(wrong);
      // Nor the guest's details (request bodies are never logged).
      expect(log).not.toMatch(/Lucia|\(212\) 555-0181|\+12125550181|Ring the bell/);
      // An error that quotes a status link is logged without it.
      const err = logSerializers.err(
        new Error(`fetch failed: http://api/v1/public/online-orders/${token}`),
      );
      expect(err.message).toBe('fetch failed: http://api/v1/public/online-orders/[redacted]');
      expect(err.stack).not.toContain(token);
    } finally {
      await logged.app.close();
    }
  });
});

describe('abuse protection at checkout (slice 9)', () => {
  const appWith = (human: ReturnType<typeof createHumanCheck>) =>
    buildApp(loadConfig({ ...process.env, QUEUES_ENABLED: 'false', LOG_LEVEL: 'silent' }), {
      human,
    });
  const placeOn = (a: Awaited<ReturnType<typeof appWith>>, body: object, from = nextIp()) =>
    a.app.inject({
      method: 'POST',
      url: `/api/v1/public/storefronts/${SLUG}/orders`,
      payload: body,
      remoteAddress: from,
    });

  it('needs a passed human check for a new order, but not to repeat one already placed', async () => {
    const pickupAt = await firstSlot();
    const missing = await checkout(checkoutBody({ pickupAt, humanToken: undefined }));
    expect(missing.statusCode).toBe(403);
    expect(missing.json().error.code).toBe('HUMAN_CHECK_FAILED');
    const wrong = await checkout(checkoutBody({ pickupAt, humanToken: 'made-up' }));
    expect(wrong.statusCode).toBe(403);
    expect(await onlineRows()).toHaveLength(0);

    const body = checkoutBody({ pickupAt });
    const first = await checkout(body);
    expect(first.statusCode, first.body).toBe(201);
    // A retry after a lost answer: the widget's token was spent, the same order comes back.
    const { humanToken: _spent, ...retry } = body;
    const again = await checkout(retry);
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json().token).toBe(first.json().token);
    expect(await onlineRows()).toHaveLength(1);
  });

  it('production refuses online checkout with the fake check or without Turnstile keys', async () => {
    expect(createHumanCheck({ NODE_ENV: 'production', HUMAN_CHECK: 'fake' }).refusal).toMatch(
      /fake/,
    );
    expect(createHumanCheck({ NODE_ENV: 'production' }).refusal).toMatch(/TURNSTILE_SECRET_KEY/);
    expect(createHumanCheck({ NODE_ENV: 'production', HUMAN_CHECK: 'turnstile' }).refusal).toMatch(
      /TURNSTILE_SECRET_KEY/,
    );
    const real = createHumanCheck({ NODE_ENV: 'production', TURNSTILE_SECRET_KEY: 'x'.repeat(30) });
    expect(real.refusal).toBeNull();
    expect(real.check).toBeInstanceOf(TurnstileCheck);
    expect(createHumanCheck({ NODE_ENV: 'development' }).check).toBeInstanceOf(FakeHumanCheck);

    const pickupAt = await firstSlot();
    for (const human of [
      createHumanCheck({ NODE_ENV: 'production', HUMAN_CHECK: 'fake' }),
      createHumanCheck({ NODE_ENV: 'production' }),
    ]) {
      const off = await appWith(human);
      try {
        const store = await off.app.inject({ url: `/api/v1/public/storefronts/${SLUG}` });
        expect(store.json()).toMatchObject({ orderingOpen: false, closedReason: 'unavailable' });
        const quote = await off.app.inject({
          method: 'POST',
          url: `/api/v1/public/storefronts/${SLUG}/quotes`,
          payload: { lines: [{ menuItemId: plain.id, quantity: 1 }] },
        });
        expect(quote.statusCode).toBe(503);
        expect(quote.json().error.code).toBe('CHECKOUT_UNAVAILABLE');
        // Even the fake's own token gets nowhere.
        const placed = await placeOn(off, checkoutBody({ pickupAt }));
        expect(placed.statusCode).toBe(503);
        expect(placed.json().error.code).toBe('CHECKOUT_UNAVAILABLE');
      } finally {
        await off.app.close();
      }
    }
    expect(await onlineRows()).toHaveLength(0);
  });

  it('asks Cloudflare with the secret, the token and the guest address; its trouble is not the guest’s fault', async () => {
    const calls: { url: string; form: URLSearchParams }[] = [];
    let answer: () => Response | Promise<Response> = () =>
      Response.json({ success: true, 'error-codes': [] });
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, form: new URLSearchParams(String(init.body)) });
      return answer();
    }) as unknown as typeof fetch;
    const check = new TurnstileCheck('turnstile-secret', fakeFetch);
    expect(await check.verify(undefined, '203.0.113.5')).toBe('failed');
    expect(calls).toHaveLength(0);
    expect(await check.verify('tok', '203.0.113.5')).toBe('passed');
    expect(calls[0]!.url).toBe(SITEVERIFY_URL);
    expect(Object.fromEntries(calls[0]!.form)).toEqual({
      secret: 'turnstile-secret',
      response: 'tok',
      remoteip: '203.0.113.5',
    });
    answer = () => Response.json({ success: false, 'error-codes': ['invalid-input-response'] });
    expect(await check.verify('tok', '203.0.113.5')).toBe('failed');
    answer = () => Response.json({ success: false, 'error-codes': ['timeout-or-duplicate'] });
    expect(await check.verify('tok', '203.0.113.5')).toBe('failed');
    answer = () => Response.json({ success: false, 'error-codes': ['internal-error'] });
    expect(await check.verify('tok', '203.0.113.5')).toBe('unavailable');
    answer = () => new Response('oops', { status: 502 });
    expect(await check.verify('tok', '203.0.113.5')).toBe('unavailable');
    answer = () => Promise.reject(new Error('network down'));
    expect(await check.verify('tok', '203.0.113.5')).toBe('unavailable');

    // Through the checkout: Cloudflare down is 503 (try again), a refused token 403; neither makes an order.
    const turnstile = await appWith({ check, refusal: null });
    try {
      const pickupAt = await firstSlot();
      const down = await placeOn(turnstile, checkoutBody({ pickupAt }), '203.0.113.9');
      expect(down.statusCode).toBe(503);
      expect(down.json().error.code).toBe('HUMAN_CHECK_UNAVAILABLE');
      expect(calls.at(-1)!.form.get('remoteip')).toBe('203.0.113.9');
      answer = () => Response.json({ success: false, 'error-codes': ['invalid-input-response'] });
      expect((await placeOn(turnstile, checkoutBody({ pickupAt }))).statusCode).toBe(403);
      expect(await onlineRows()).toHaveLength(0);
      answer = () => Response.json({ success: true });
      expect((await placeOn(turnstile, checkoutBody({ pickupAt }))).statusCode).toBe(201);
    } finally {
      await turnstile.app.close();
    }
  });

  it('caps one phone number at six orders a day per location, from however many addresses', async () => {
    const pickupAt = await firstSlot();
    for (let i = 0; i < MAX_ORDERS_PER_PHONE_PER_DAY; i++) {
      // Each from a new address, each rejected at once, so the open-orders cap never bites.
      const res = await checkout(checkoutBody({ pickupAt, phone: '(212) 555-0177' }), nextIp());
      expect(res.statusCode, res.body).toBe(201);
      const pending = (await onlineRows()).find((r) => r.status === 'pending')!;
      await api('POST', `/online-orders/${pending.id}/reject`, owner, { reason: 'Spam' });
    }
    const over = await checkout(checkoutBody({ pickupAt, phone: '212-555-0177' }), nextIp());
    expect(over.statusCode).toBe(429);
    expect(over.json().error.code).toBe('TOO_MANY_ORDERS_FOR_PHONE');
    expect((await checkout(checkoutBody({ pickupAt, phone: '(212) 555-0178' }))).statusCode).toBe(
      201,
    );
    // A day later the number may order again (the rows are aged with their guard trigger off, as the owner).
    await owners.db.transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx
        .update(schema.onlineOrders)
        .set({ createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000) })
        .where(eq(schema.onlineOrders.guestPhone, '+12125550177'));
    });
    expect((await checkout(checkoutBody({ pickupAt, phone: '(212) 555-0177' }))).statusCode).toBe(
      201,
    );
  });

  it('refuses oversized and padded baskets, on the quote and at checkout', async () => {
    const pickupAt = await firstSlot();
    const many = Array.from({ length: 51 }, () => ({ menuItemId: plain.id, quantity: 1 }));
    const tooMany = [{ menuItemId: plain.id, quantity: 51 }];
    for (const url of [
      `/public/storefronts/${SLUG}/quotes`,
      `/public/storefronts/${SLUG}/orders`,
    ]) {
      const body = (over: object) =>
        url.endsWith('quotes')
          ? { lines: [{ menuItemId: plain.id, quantity: 1 }], ...over }
          : checkoutBody({ pickupAt, ...over });
      expect((await api('POST', url, null, body({ lines: many }))).statusCode).toBe(400);
      expect((await api('POST', url, null, body({ lines: tooMany }))).statusCode).toBe(400);
      expect((await api('POST', url, null, body({ priceMinor: 1 }))).statusCode).toBe(400);
      expect(
        (
          await api(
            'POST',
            url,
            null,
            body({ lines: [{ menuItemId: plain.id, quantity: 1, priceMinor: 1 }] }),
          )
        ).statusCode,
      ).toBe(400);
      const padded = await api('POST', url, null, body({ pad: 'x'.repeat(40 * 1024) }));
      expect(padded.statusCode).toBe(413);
    }
    expect(await onlineRows()).toHaveLength(0);
  });

  it('answers guessed and malformed status links exactly like an unknown one', async () => {
    const pickupAt = await firstSlot();
    const placed = await checkout(checkoutBody({ pickupAt }));
    const token = placed.json().token as string;
    const unknown = await status(`${token.slice(0, 42)}${token.endsWith('A') ? 'B' : 'A'}`);
    expect(unknown.statusCode).toBe(404);
    for (const guess of [
      'A'.repeat(43),
      token.slice(0, 42),
      `${token}A`,
      token.toLowerCase() === token ? token.toUpperCase() : token.toLowerCase(),
      '..%2F..%2Fadmin',
      `${token.slice(0, 40)}%00%00`,
      "' or 1=1 --",
    ]) {
      const res = await status(encodeURIComponent(guess));
      expect(res.statusCode, guess).toBe(404);
      expect(res.body, guess).toBe(unknown.body);
      expect(res.headers['cache-control']).toBe('no-store');
    }
    expect((await status(token)).statusCode).toBe(200);
  });
});

describe('headers and caching on every public route (slice 9)', () => {
  it('sends nosniff and a referrer policy everywhere, and lets only the menu, its photos and the storefront be cached', async () => {
    const pickupAt = await firstSlot();
    const body = checkoutBody({ pickupAt, phone: '(212) 555-0161' });
    const placed = await checkout(body);
    const token = placed.json().token as string;
    const quote = { lines: [{ menuItemId: plain.id, quantity: 1 }] };
    const PUBLIC = 'public, max-age=60';
    const picture = await sharp({
      create: { width: 40, height: 30, channels: 3, background: '#c04020' },
    })
      .png()
      .toBuffer();
    const photo = await api('PUT', `/menu-items/${plain.id}/photo`, owner, {
      photo: picture.toString('base64'),
    });
    expect(photo.statusCode, photo.body).toBe(200);
    // Orders from the table have routes of their own, open only when they are switched on.
    expect(
      (
        await api('PUT', `/locations/${loc}/storefront/switches`, owner, {
          pickupOrders: true,
          tableOrders: true,
        })
      ).statusCode,
    ).toBe(200);
    await owners.db.insert(schema.diningTables).values({
      orgId: ORG_A.ids.org,
      locationId: loc,
      businessId: ORG_A.ids.business,
      name: 'QR 1',
      area: 'Main',
      seats: 2,
    });
    const code = (await api('GET', `/locations/${loc}/table-codes`, owner))
      .json()
      .codes.at(-1).code;
    const atTable = (path: string, body: object) =>
      api('POST', `/public/storefronts/${SLUG}/table${path}`, null, body);
    const ask = {
      code,
      idempotencyKey: newId(),
      lines: quote.lines,
      humanToken: FAKE_HUMAN_TOKEN,
    };
    const asked = await atTable('/requests', ask);
    const photoRoute = '/public/storefronts/{slug}/photos/{id}';
    const photoAt = (id: string) => api('GET', `/public/storefronts/${SLUG}/photos/${id}`, null);
    const cases: [string, string, Promise<Awaited<ReturnType<typeof api>>>, number, string][] = [
      [
        'GET',
        '/public/storefronts/{slug}',
        api('GET', `/public/storefronts/${SLUG}`, null),
        200,
        PUBLIC,
      ],
      [
        'GET',
        '/public/storefronts/{slug}/menu',
        api('GET', `/public/storefronts/${SLUG}/menu`, null),
        200,
        PUBLIC,
      ],
      [
        'POST',
        '/public/storefronts/{slug}/quotes',
        api('POST', `/public/storefronts/${SLUG}/quotes`, null, quote),
        200,
        'no-store',
      ],
      ['POST', '/public/storefronts/{slug}/orders', Promise.resolve(placed), 201, 'no-store'],
      ['POST', '/public/storefronts/{slug}/orders', checkout(body), 200, 'no-store'],
      ['GET', '/public/online-orders/{token}', status(token), 200, 'no-store'],
      ['GET', photoRoute, photoAt(photo.json().photoId), 200, PUBLIC_PHOTO_CACHE],
      // Errors are never cached either.
      ['GET', photoRoute, photoAt(newId()), 404, 'no-store'],
      [
        'GET',
        '/public/storefronts/{slug}',
        api('GET', '/public/storefronts/nobody-here', null),
        404,
        'no-store',
      ],
      [
        'GET',
        '/public/storefronts/{slug}/menu',
        api('GET', '/public/storefronts/nobody-here/menu', null),
        404,
        'no-store',
      ],
      [
        'POST',
        '/public/storefronts/{slug}/quotes',
        api('POST', `/public/storefronts/${SLUG}/quotes`, null, { lines: [] }),
        400,
        'no-store',
      ],
      [
        'POST',
        '/public/storefronts/{slug}/orders',
        checkout(checkoutBody({ pickupAt, humanToken: 'x' })),
        403,
        'no-store',
      ],
      ['GET', '/public/online-orders/{token}', status('A'.repeat(43)), 404, 'no-store'],
      ['POST', '/public/storefronts/{slug}/table', atTable('', { code }), 200, 'no-store'],
      [
        'POST',
        '/public/storefronts/{slug}/table/quotes',
        atTable('/quotes', { code, lines: quote.lines }),
        200,
        'no-store',
      ],
      [
        'POST',
        '/public/storefronts/{slug}/table/requests',
        Promise.resolve(asked),
        201,
        'no-store',
      ],
      [
        'POST',
        '/public/storefronts/{slug}/table/requests',
        atTable('/requests', ask),
        200,
        'no-store',
      ],
      [
        'POST',
        '/public/storefronts/{slug}/table/status',
        atTable('/status', { tokens: [asked.json().token] }),
        200,
        'no-store',
      ],
      // What they answer to a real link is in quotations.test.ts.
      [
        'POST',
        '/public/quotations/view',
        api('POST', '/public/quotations/view', null, { token: 'A'.repeat(43) }),
        404,
        'no-store',
      ],
      [
        'POST',
        '/public/quotations/answer',
        api('POST', '/public/quotations/answer', null, {
          token: 'A'.repeat(43),
          answer: 'yes',
          name: 'Lucia',
        }),
        404,
        'no-store',
      ],
    ];
    const covered = new Set<string>();
    for (const [method, route, pending, code, cache] of cases) {
      const res = await pending;
      expect(res.statusCode, `${method} ${route}: ${res.body}`).toBe(code);
      expect(res.headers['cache-control'], `${method} ${route} ${code}`).toBe(cache);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
      expect(res.headers['set-cookie']).toBeUndefined();
      covered.add(`${method} ${route}`);
    }
    // A public route added later must be added here.
    const doc = (await ctx.app.inject({ url: '/api/v1/docs/json' })).json<{
      paths: Record<string, Record<string, unknown>>;
    }>();
    const routes = Object.entries(doc.paths)
      .filter(([path]) => path.startsWith('/api/v1/public/'))
      .flatMap(([path, ops]) =>
        Object.keys(ops).map((m) => `${m.toUpperCase()} ${path.slice('/api/v1'.length)}`),
      );
    expect(routes.length).toBeGreaterThan(0);
    expect(new Set(routes)).toEqual(covered);
  });

  it('never lets a signed-in answer be cached', async () => {
    for (const res of [
      await api('GET', `/locations/${loc}/online-orders`, staff),
      await api('GET', '/me', owner),
      await api('GET', `/locations/${loc}/online-orders`, null),
    ]) {
      expect(res.headers['cache-control'], res.body).toBe('no-store');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
    }
  });
});

describe('status links have their own keys (slice 9)', () => {
  const K1 = 'status-link-key-one-status-link-key-one-1';
  const K2 = 'status-link-key-two-status-link-key-two-2';
  const JWT = 'another-jwt-secret-another-jwt-secret-xyz';
  const appWith = (env: Record<string, string>) =>
    buildApp(loadConfig({ ...process.env, QUEUES_ENABLED: 'false', LOG_LEVEL: 'silent', ...env }));

  it('survive rotating either key alone; a repeated checkout finds its link while its key is kept', async () => {
    const pickupAt = await firstSlot();
    const body = checkoutBody({ pickupAt, phone: '(212) 555-0191' });
    const one = await appWith({ STATUS_LINK_KEYS: K1 });
    const two = await appWith({ STATUS_LINK_KEYS: `${K2},${K1}` });
    const three = await appWith({ STATUS_LINK_KEYS: K2 });
    const newJwt = await appWith({ STATUS_LINK_KEYS: K2, JWT_SECRET: JWT });
    const status = (a: typeof one, token: string) =>
      a.app.inject({ method: 'GET', url: `/api/v1/public/online-orders/${token}` });
    const place = (a: typeof one, b: object) =>
      a.app.inject({
        method: 'POST',
        url: `/api/v1/public/storefronts/${SLUG}/orders`,
        payload: b,
      });
    try {
      const first = await place(one, body);
      expect(first.statusCode, first.body).toBe(201);
      const token = first.json().token as string;

      // A new key goes first: the open order's link still opens it; repeating the checkout gives the same link.
      expect((await status(two, token)).json()).toMatchObject({ status: 'pending' });
      const repeat = await place(two, body);
      expect(repeat.statusCode).toBe(200);
      expect(repeat.json().token).toBe(token);
      // New orders get links made with the new key.
      const secondBody = checkoutBody({ pickupAt, phone: '(212) 555-0192' });
      const second = await place(two, secondBody);
      expect(second.statusCode, second.body).toBe(201);
      const newToken = second.json().token as string;
      expect(newToken).not.toBe(token);

      // The old key is taken out: both links still open their orders (found by their hash); only repeating the old
      // checkout can no longer answer its link.
      expect((await status(three, token)).statusCode).toBe(200);
      expect((await status(three, newToken)).statusCode).toBe(200);
      const tooOld = await place(three, body);
      expect(tooOld.statusCode).toBe(409);
      expect(tooOld.json().error.code).toBe('CHECKOUT_TOO_OLD');

      // JWT_SECRET rotated on its own: links are untouched, and a repeat still answers the same link.
      expect((await status(newJwt, newToken)).statusCode).toBe(200);
      const repeatNew = await place(newJwt, secondBody);
      expect(repeatNew.statusCode).toBe(200);
      expect(repeatNew.json().token).toBe(newToken);
    } finally {
      for (const a of [one, two, three, newJwt]) await a.app.close();
    }
  });

  it('refuses keys that are JWT_SECRET, repeated or short', () => {
    const env = { ...process.env };
    expect(() => loadConfig({ ...env, STATUS_LINK_KEYS: env.JWT_SECRET! })).toThrow(/JWT_SECRET/);
    expect(() => loadConfig({ ...env, STATUS_LINK_KEYS: `${K1},${K1}` })).toThrow(/twice/);
    expect(() => loadConfig({ ...env, STATUS_LINK_KEYS: 'short' })).toThrow(/32 characters/);
    expect(() => loadConfig({ ...env, STATUS_LINK_KEYS: '' })).toThrow(/STATUS_LINK_KEYS/);
  });

  it('refuses secrets written in git in production (review)', () => {
    const env = { ...process.env };
    const real = { JWT_SECRET: 'r'.repeat(40), STATUS_LINK_KEYS: 's'.repeat(40) };
    const prod = { ...env, ...real, NODE_ENV: 'production', TURNSTILE_SECRET_KEY: 'x' };
    expect(() => loadConfig(prod)).not.toThrow();
    for (const leaked of [
      { JWT_SECRET: 'dev-only-secret-change-me-at-least-32-chars' },
      { STATUS_LINK_KEYS: `${'s'.repeat(40)},dev-only-status-link-key-change-me-32-chars` },
      { JWT_SECRET: 'ci-only-jwt-secret-ci-only-jwt-secret-12345' },
      { JWT_SECRET: env.JWT_SECRET! },
    ])
      expect(() => loadConfig({ ...prod, ...leaked })).toThrow(/value from git/);
    // Outside production the dev values are fine.
    expect(() =>
      loadConfig({ ...env, JWT_SECRET: 'dev-only-secret-change-me-at-least-32-chars' }),
    ).not.toThrow();
  });
});

describe('guest e-mail (slice 9)', () => {
  const mails = () => (ctx.services.mailer as LogMailer).sent;
  const mailRows = () =>
    owners.db
      .select()
      .from(schema.onlineOrderMails)
      .where(eq(schema.onlineOrderMails.orgId, ORG_A.ids.org));
  async function kitchen() {
    const code = (
      await api('POST', '/devices/pairing-codes', owner, {
        locationId: loc,
        kind: 'kds',
        name: 'Mail screen',
      })
    ).json().code as string;
    const token = (
      await ctx.app.inject({ method: 'POST', url: '/api/v1/devices/pair', payload: { code } })
    ).json().deviceToken as string;
    return (method: 'GET' | 'POST', url: string, body?: unknown) =>
      ctx.app.inject({
        method,
        url: `/api/v1${url}`,
        headers: { 'x-device-token': token },
        payload: body as never,
      });
  }

  it('sends "accepted" and then "ready" once each, only to a guest who gave an address', async () => {
    const before = mails().length;
    const pickupAt = await firstSlot();
    const withMail = await checkout(
      checkoutBody({ pickupAt, phone: '(212) 555-0171', email: ' Lucia@Example.TEST ' }),
    );
    expect(withMail.statusCode, withMail.body).toBe(201);
    const token = withMail.json().token as string;
    const without = await checkout(checkoutBody({ pickupAt, phone: '(212) 555-0172' }));
    expect(without.statusCode).toBe(201);
    // The address is kept in lower case, and never shown on the public status page.
    const rows = await onlineRows();
    const mine = rows.find((r) => r.guestPhone === '+12125550171')!;
    expect(mine.guestEmail).toBe('lucia@example.test');
    expect(rows.find((r) => r.guestPhone === '+12125550172')!.guestEmail).toBeNull();
    expect((await status(token)).body).not.toContain('example.test');

    for (const r of rows)
      expect((await api('POST', `/online-orders/${r.id}/accept`, staff)).statusCode).toBe(200);
    await ctx.services.guestMail.idle();
    const sent = mails().slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe('lucia@example.test');
    expect(sent[0]!.subject).toBe('Alpha Bistro accepted your order');
    const [pos] = await owners.db
      .select()
      .from(schema.orders)
      .where(eq(schema.orders.id, (await onlineRows()).find((r) => r.id === mine.id)!.orderId!));
    expect(sent[0]!.text).toContain(`#${pos!.orderNumber}`);
    expect(sent[0]!.text).toContain(`http://localhost:5174/${SLUG}/orders/${token}`);
    expect(sent[0]!.text).toContain('deleted 90 days after you order');
    expect(sent[0]!.idempotencyKey).toBe(`online-order-${mine.id}-accepted`);

    // Nothing again from the job; "ready" only once every ticket of the order is done.
    expect(await ctx.services.guestMail.everyOrg()).toEqual({ sent: 0, failed: 0 });
    const kds = await kitchen();
    const board = (await kds('GET', '/kds/board')).json().tickets as {
      id: string;
      orderId: string;
    }[];
    const ours = board.filter((t) => t.orderId === pos!.id);
    expect(ours.length).toBeGreaterThan(0);
    for (const [i, t] of ours.entries()) {
      expect((await kds('POST', `/kds/tickets/${t.id}/bump`)).statusCode).toBe(200);
      await ctx.services.guestMail.idle();
      const ready = mails()
        .slice(before)
        .filter((m) => m.subject.includes('is ready'));
      expect(ready).toHaveLength(i === ours.length - 1 ? 1 : 0);
    }
    const ready = mails()
      .slice(before)
      .find((m) => m.subject.includes('is ready'))!;
    expect(ready.subject).toBe('Your order from Alpha Bistro is ready');
    expect(ready.to).toBe('lucia@example.test');
    expect(await ctx.services.guestMail.everyOrg()).toEqual({ sent: 0, failed: 0 });
    expect(mails().slice(before)).toHaveLength(2);
    expect((await mailRows()).map((m) => [m.kind, m.status]).sort()).toEqual([
      ['accepted', 'sent'],
      ['ready', 'sent'],
    ]);
    // The development mailer logs only a masked address.
    expect(maskAddress('lucia@example.test')).toBe('l***@example.test');
  });

  it('sends "ready" once the last item was tapped ready, once, and not for food that was only voided', async () => {
    const pickupAt = await firstSlot();
    const place = async (phone: string, email: string) => {
      const res = await checkout(checkoutBody({ pickupAt, phone, email }));
      expect(res.statusCode, res.body).toBe(201);
      const row = (await onlineRows()).find((r) => r.guestEmail === email)!;
      expect((await api('POST', `/online-orders/${row.id}/accept`, staff)).statusCode).toBe(200);
      await ctx.services.guestMail.idle();
      return (await onlineRows()).find((r) => r.id === row.id)!.orderId!;
    };
    const cooked = await place('(212) 555-0181', 'cooked@example.test');
    const voided = await place('(212) 555-0182', 'voided@example.test');
    const kds = await kitchen();
    const readyMails = (to: string) =>
      mails().filter((m) => m.to === to && m.subject.includes('is ready')).length;
    const { tickets } = (await kds('GET', '/kds/board')).json() as KitchenBoard;
    const items = tickets
      .filter((t) => t.orderId === cooked)
      .flatMap((t) => t.lines.map((l) => `/kds/tickets/${t.id}/lines/${l.id}/state`));
    expect(items.length).toBeGreaterThan(0);
    const tap = async (url: string, from: string, to: string) => {
      const res = await kds('POST', url, { from, to });
      expect(res.statusCode, res.body).toBe(200);
      await ctx.services.guestMail.idle();
    };
    for (const [i, url] of items.entries()) {
      await tap(url, 'sent', 'preparing');
      expect(readyMails('cooked@example.test')).toBe(0);
      await tap(url, 'preparing', 'ready');
      expect(readyMails('cooked@example.test')).toBe(i === items.length - 1 ? 1 : 0);
    }
    // A wrong tap taken back and done again: the guest is not told twice.
    await tap(items[0]!, 'ready', 'preparing');
    await tap(items[0]!, 'preparing', 'ready');
    expect(readyMails('cooked@example.test')).toBe(1);

    const order = (await api('GET', `/orders/${voided}`, owner)).json() as Order;
    for (const l of order.lines)
      expect(
        (await api('DELETE', `/orders/${voided}/lines/${l.id}?reason=Gone`, owner)).statusCode,
      ).toBe(200);
    await ctx.services.guestMail.everyOrg();
    expect(readyMails('voided@example.test')).toBe(0);
  });

  it('a mail failure never affects the order, and is not sent twice', async () => {
    const pickupAt = await firstSlot();
    const placed = await checkout(
      checkoutBody({ pickupAt, phone: '(212) 555-0173', email: 'guest@example.test' }),
    );
    expect(placed.statusCode).toBe(201);
    const [row] = await onlineRows();
    let tries = 0;
    const broken = new GuestMail({
      db: runtime.db,
      mailer: {
        delivers: true,
        send: () => {
          tries += 1;
          return Promise.reject(new Error('The mail service answered 500'));
        },
      },
      statusKeys: [process.env.STATUS_LINK_KEYS!.split(',')[0]!],
      storefrontUrl: 'https://order.example.test',
    });
    // Accepted through the route, whose own mailer works: claimed and sent. The broken one finds nothing to send.
    const accepted = await api('POST', `/online-orders/${row!.id}/accept`, staff);
    expect(accepted.statusCode).toBe(200);
    await ctx.services.guestMail.idle();
    expect(await broken.everyOrg()).toEqual({ sent: 0, failed: 0 });

    // A second order mailed only through the broken mailer: the failure is recorded, the order stands, no retry.
    const second = await checkout(
      checkoutBody({ pickupAt, phone: '(212) 555-0174', email: 'other@example.test' }),
    );
    const secondId = (await onlineRows()).find((r) => r.guestPhone === '+12125550174')!.id;
    // Accepted without the route's kick, as a Relay's claim is (its POS order has not synced yet).
    await owners.db
      .update(schema.onlineOrders)
      .set({
        status: 'accepted',
        relayOrderId: newId(),
        decidedAt: new Date(),
        decidedByName: 'Relay',
      })
      .where(eq(schema.onlineOrders.id, secondId));
    expect(second.statusCode).toBe(201);
    broken.kick(ORG_A.ids.org);
    await broken.idle();
    expect(tries).toBe(1);
    expect(await broken.everyOrg()).toEqual({ sent: 0, failed: 0 });
    expect(tries).toBe(1);
    const failed = (await mailRows()).find((m) => m.onlineOrderId === secondId)!;
    expect(failed).toMatchObject({
      kind: 'accepted',
      status: 'failed',
      error: 'The mail service answered 500',
    });
    expect((await onlineRows()).find((r) => r.id === secondId)!.status).toBe('accepted');
    // The status link of the first order still works, its POS order is open.
    const firstPos = (await onlineRows()).find((r) => r.id === row!.id)!.orderId!;
    const [pos] = await owners.db
      .select()
      .from(schema.orders)
      .where(eq(schema.orders.id, firstPos));
    expect(pos!.status).toBe('open');
  });

  it('refuses a bad address, counts the address in the repeated-checkout check, and forgets it after 90 days', async () => {
    const pickupAt = await firstSlot();
    const bad = await checkout(checkoutBody({ pickupAt, email: 'not an address' }));
    expect(bad.statusCode).toBe(400);
    const body = checkoutBody({ pickupAt, phone: '(212) 555-0175', email: 'keep@example.test' });
    expect((await checkout(body)).statusCode).toBe(201);
    const other = await checkout({ ...body, email: 'changed@example.test' });
    expect(other.statusCode).toBe(409);
    expect(other.json().error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    const [row] = await onlineRows();
    await api('POST', `/online-orders/${row!.id}/accept`, staff);
    await ctx.services.guestMail.idle();
    await anonymiseEveryOrg(owners.db, new Date(Date.now() + 91 * 86_400_000));
    const [gone] = await onlineRows();
    expect(gone!.guestEmail).toBeNull();
    expect(gone!.anonymisedAt).not.toBeNull();
    // The address can't be changed or put back by anyone else either.
    await expect(
      runtime.db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('app.org_id', ${ORG_A.ids.org}, true)`);
        await tx
          .update(schema.onlineOrders)
          .set({ guestEmail: 'back@example.test' })
          .where(eq(schema.onlineOrders.id, row!.id));
      }),
    ).rejects.toThrow();
    // Mails sent are never deleted.
    await expect(
      runtime.db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('app.org_id', ${ORG_A.ids.org}, true)`);
        await tx.delete(schema.onlineOrderMails);
      }),
    ).rejects.toThrow();
  });
});

describe('guest data retention (90 days)', () => {
  const DAY = 86_400_000;
  /** Everything the books and sales are made of, to compare before and after. */
  async function books() {
    const org = ORG_A.ids.org;
    const entries = await owners.db
      .select()
      .from(schema.journalEntries)
      .where(eq(schema.journalEntries.orgId, org))
      .orderBy(schema.journalEntries.id);
    const lines = await owners.db
      .select()
      .from(schema.journalLines)
      .where(eq(schema.journalLines.orgId, org))
      .orderBy(schema.journalLines.id);
    const pays = await owners.db
      .select()
      .from(schema.payments)
      .where(eq(schema.payments.orgId, org))
      .orderBy(schema.payments.id);
    const posOrders = await owners.db
      .select({
        id: schema.orders.id,
        status: schema.orders.status,
        number: schema.orders.orderNumber,
        tradingDay: schema.orders.tradingDay,
      })
      .from(schema.orders)
      .where(eq(schema.orders.orgId, org))
      .orderBy(schema.orders.id);
    const posLines = await owners.db
      .select({
        id: schema.orderLines.id,
        quantity: schema.orderLines.quantity,
        unitPriceMinor: schema.orderLines.unitPriceMinor,
        taxRatePpm: schema.orderLines.taxRatePpm,
        status: schema.orderLines.status,
      })
      .from(schema.orderLines)
      .where(eq(schema.orderLines.orgId, org))
      .orderBy(schema.orderLines.id);
    return JSON.stringify({ entries, lines, pays, posOrders, posLines });
  }

  it('replaces names, phones and notes after 90 days; sales and the books stay the same', async () => {
    // A paid order (with a note and a line note), a rejected one and one still waiting.
    const pickupAt = await firstSlot();
    const paidRes = await checkout(checkoutBody({ pickupAt, phone: '(212) 555-0161' }));
    expect(paidRes.statusCode, paidRes.body).toBe(201);
    const token = paidRes.json().token as string;
    expect((await checkout(checkoutBody({ pickupAt, phone: '(212) 555-0162' }))).statusCode).toBe(
      201,
    );
    const rows = await onlineRows();
    const paidId = rows.find((r) => r.guestPhone === '+12125550161')!.id;
    const rejectedId = rows.find((r) => r.guestPhone === '+12125550162')!.id;
    const accepted = (await api('POST', `/online-orders/${paidId}/accept`, staff)).json();
    const orderId = accepted.order.id as string;
    expect(accepted.order.note).toContain('Lucia');
    const pay = await api('POST', `/orders/${orderId}/payments`, staff, {
      method: 'card',
      amountMinor: accepted.order.totalMinor,
      reference: 'R9',
    });
    expect(pay.statusCode, pay.body).toBe(201);
    expect(
      (await api('POST', `/online-orders/${rejectedId}/reject`, staff, { reason: 'Closing early' }))
        .statusCode,
    ).toBe(200);
    expect((await checkout(checkoutBody({ pickupAt, phone: '(212) 555-0163' }))).statusCode).toBe(
      201,
    );
    const before = await books();
    const rowsBefore = await onlineRows();

    // The database lets the guest's details go, and nothing else with them.
    await expect(
      owners.db.execute(
        sql`update online_orders set anonymised_at = now(), guest_name = 'Guest', guest_phone = '',
            note = null, request_hash = '',
            lines = (select jsonb_agg(l - 'note') from jsonb_array_elements(lines) l),
            total_minor = total_minor + 1, subtotal_minor = subtotal_minor + 1
            where id = ${paidId}`,
      ),
    ).rejects.toThrow();
    // Not yet: nothing is 90 days old.
    expect(await anonymiseEveryOrg(runtime.db)).toEqual({ anonymised: 0 });
    expect(await onlineRows()).toEqual(rowsBefore);

    // 91 days later: the two decided orders lose their guest's details; the waiting one is left alone.
    const later = new Date(Date.now() + 91 * DAY);
    expect(await anonymiseEveryOrg(runtime.db, later)).toEqual({ anonymised: 2 });
    const after = await onlineRows();
    for (const id of [paidId, rejectedId]) {
      const was = rowsBefore.find((r) => r.id === id)!;
      const row = after.find((r) => r.id === id)!;
      expect(row).toMatchObject({
        guestName: 'Guest',
        guestPhone: '',
        note: null,
        requestHash: '',
        status: was.status,
        totalMinor: was.totalMinor,
        subtotalMinor: was.subtotalMinor,
        taxMinor: was.taxMinor,
        orderId: was.orderId,
        rejectReason: was.rejectReason,
      });
      expect(row.anonymisedAt).toEqual(later);
      expect(row.lines.every((l) => l.note === null)).toBe(true);
      expect(row.lines.map((l) => ({ ...l, note: null }))).toEqual(
        was.lines.map((l) => ({ ...l, note: null })),
      );
    }
    expect(after.find((r) => r.guestPhone === '+12125550163')).toMatchObject({
      status: 'pending',
      guestName: 'Lucia',
      note: 'Ring the bell',
      anonymisedAt: null,
    });
    // The POS order no longer names the guest; its lines keep everything but the guest's notes.
    const [pos] = await owners.db.select().from(schema.orders).where(eq(schema.orders.id, orderId));
    expect(pos!.note).toBe('Online order');
    const posLines = await owners.db
      .select()
      .from(schema.orderLines)
      .where(eq(schema.orderLines.orderId, orderId));
    expect(posLines.every((l) => l.note === null)).toBe(true);
    expect(JSON.stringify(after.filter((r) => r.id !== paidId && r.id !== rejectedId))).toContain(
      '+12125550163',
    );
    expect(JSON.stringify(after.filter((r) => r.id === paidId || r.id === rejectedId))).not.toMatch(
      /Lucia|\+1212555|\(212\) 555|Ring the bell|no onions/,
    );

    // Sales and the books: the same entries, lines, payments, orders and order lines, to the cent.
    expect(await books()).toBe(before);
    // The guest's page still answers, without their name.
    expect((await status(token)).json()).toMatchObject({
      status: 'accepted',
      paid: true,
      guestName: 'Guest',
    });
    // Once: a second run finds nothing.
    expect(await anonymiseEveryOrg(runtime.db, later)).toEqual({ anonymised: 0 });

    // The database allows only this: once, and nothing but the guest's details.
    await expect(
      owners.db.execute(sql`update online_orders set anonymised_at = now() where id = ${paidId}`),
    ).rejects.toThrow();
  });
});
