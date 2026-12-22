import { schema } from '@tably/db/pg';
import { computeTax, newId, PUBLIC_ONLINE_ORDER_KEYS } from '@tably/domain';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../src/db';
import { expireEveryOrg } from '../src/online/online-orders';
import { seedDemoMenu } from '../src/seed/seed-menu';
import { bearer, createTestApp, loginAs, ORG_A, ORG_B, resetDatabase, STAFF_PIN } from './helpers';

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

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH';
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

    // A Relay location takes no online orders until slice 7.
    await owners.db.insert(schema.devices).values({
      orgId: ORG_A.ids.org,
      businessId: ORG_A.ids.business,
      locationId: loc,
      name: 'Back office Relay',
      kind: 'relay',
      tokenHash: 'relay-token-hash-online-test',
      lastSeenAt: new Date(),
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
