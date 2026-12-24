import { randomUUID } from 'node:crypto';
import { schema } from '@tably/db/pg';
import {
  computeTax,
  sectionTables,
  modifierTables,
  csvRows,
  tradingDay,
  type ModifierReport,
  type OrderAudit,
  type OrderAuditItem,
  type OrderList,
  type SalesReport,
  type SectionReport,
} from '@tably/domain';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, withTenant } from '../src/db';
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

// Orders, the order audit inbox, and sales by section and modifier.

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
let staff: string;
let today: string;
let pizza: string;
let cheese: string;
let noOnions: string;
let patio: string;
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
const RATE = 88_750;
const api = (method: 'GET' | 'POST' | 'PATCH', url: string, token: string, payload?: unknown) =>
  ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: bearer(token),
    payload: payload as never,
  });
async function ok(res: ReturnType<typeof api>, status = 200) {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
}
async function fails(res: ReturnType<typeof api>, status: number, code: string) {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  expect(r.json().error.code).toBe(code);
}
const get = (url: string, token = owner) => ok(api('GET', url, token));
const post = (url: string, body: unknown, status = 201, token = owner) =>
  ok(api('POST', url, token, body), status);

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const { locations } = await get('/locations');
  const place = locations.find((l: { id: string }) => l.id === loc);
  today = tradingDay(new Date(), place.timezone, place.dayRolloverHour);
  const tax = await post(`/businesses/${biz}/tax-categories`, { name: 'Sales tax', ratePpm: RATE });
  const cat = await post(`/businesses/${biz}/menu-categories`, { name: 'Pizza' });
  const group = await post(`/businesses/${biz}/modifier-groups`, {
    name: 'Toppings',
    minSelect: 0,
    maxSelect: 3,
    options: [
      { name: 'Extra cheese', priceDeltaMinor: 200 },
      { name: 'No onions', priceDeltaMinor: 0 },
    ],
  });
  const option = (name: string) =>
    group.options.find((o: { name: string }) => o.name === name).id as string;
  cheese = option('Extra cheese');
  noOnions = option('No onions');
  pizza = (
    await post(`/businesses/${biz}/menu-items`, {
      categoryId: cat.id,
      taxCategoryId: tax.id,
      name: 'Margherita',
      basePriceMinor: 1_500,
      modifierGroupIds: [group.id],
    })
  ).id;
  patio = (await post(`/locations/${loc}/tables`, { name: 'P1', area: 'Patio', seats: 4 })).id;
  const pin = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
  });
  staff = pin.json().accessToken;
});

type Placed = { id: string; version: number; totalMinor: number; lines: { id: string }[] };
async function order(
  lines: { quantity?: number; modifierOptionIds?: string[] }[] = [{}],
  extra: object = { type: 'takeaway' },
  token = staff,
): Promise<Placed> {
  let o = await post('/orders', { locationId: loc, covers: 2, ...extra }, 201, token);
  for (const l of lines)
    o = await post(`/orders/${o.id}/lines`, { course: 1, menuItemId: pizza, ...l }, 201, token);
  return (await post(`/orders/${o.id}/send`, { version: o.version }, 200, token)).order;
}
const pay = (o: Placed, token = staff) =>
  post(`/orders/${o.id}/payments`, { method: 'card', amountMinor: o.totalMinor }, 201, token);
const voidLine = (o: Placed, token = owner) =>
  post(`/orders/${o.id}/lines/${o.lines[0]!.id}/void`, { reason: 'Dropped' }, 200, token);
const refund = (o: Placed, lines: object[], token = owner) =>
  post(`/orders/${o.id}/refunds`, { method: 'card', reason: 'Cold', lines }, 201, token);

async function member(name: string, roleKey: string, locationId?: string) {
  const email = `${name.toLowerCase().replace(' ', '.')}@alpha.test`;
  const made = await post('/staff', {
    displayName: name,
    roleKey,
    email,
    password: 'member-password-1',
    ...(locationId ? { locationId } : {}),
  });
  return { id: made.id as string, token: await loginAs(ctx.app, email, 'member-password-1') };
}
const secondVenue = async () =>
  (
    await post('/locations', {
      businessId: biz,
      name: 'Second Venue',
      timezone: 'America/New_York',
    })
  ).id as string;

describe('the orders list', () => {
  const list = (q = '', token = owner): Promise<OrderList> =>
    get(`/businesses/${biz}/orders?from=${today}&to=${today}${q}`, token);

  it('lists every order with how it stands, and filters it', async () => {
    const open = await order([{ quantity: 2 }], { type: 'dine_in', tableId: patio });
    const paid = await order();
    await pay(paid);
    const back = await order();
    await pay(back);
    await refund(back, [{ lineId: back.lines[0]!.id, quantity: 1 }]);
    const gone = await post(
      '/orders',
      { locationId: loc, type: 'takeaway', covers: 1 },
      201,
      staff,
    );
    await post(`/orders/${gone.id}/cancel`, {}, 200, staff);

    const all = await list();
    expect(all.total).toBe(4);
    expect(all.counts).toEqual({ open: 1, paid: 1, refunded: 1, void: 1 });
    expect(all.rows.map((r) => r.id)).toEqual([gone.id, back.id, paid.id, open.id]);
    expect(all.rows[3]).toMatchObject({
      status: 'open',
      tableName: 'P1',
      covers: 2,
      items: 2,
      totalMinor: open.totalMinor,
      balanceMinor: open.totalMinor,
      channel: 'venue',
      locationName: ORG_A.locationName,
    });
    expect(all.rows[1]).toMatchObject({ status: 'refunded', refundedMinor: back.totalMinor });

    const ids = async (q: string) => (await list(q)).rows.map((r) => r.id);
    expect(await ids('&status=paid')).toEqual([paid.id]);
    expect((await list('&status=paid')).counts.open).toBe(1);
    expect(await ids('&type=dine_in')).toEqual([open.id]);
    expect(await ids('&channel=online')).toEqual([]);
    expect(await ids('&q=p1')).toEqual([open.id]);
    expect(await ids(`&q=%23${all.rows[2]!.orderNumber}`)).toEqual([paid.id]);
    // A wildcard is only a character.
    expect(await ids('&q=%25')).toEqual([]);
    expect(await ids(`&membershipId=${ORG_A.ids.ownerMembership}`)).toEqual([]);
    expect(await ids('&limit=1&offset=2')).toEqual([paid.id]);
    expect(all.staff).toEqual([{ id: ORG_A.ids.staffMembership, name: expect.any(String) }]);
  });

  it('follows the member scope and role', async () => {
    await order();
    const other = await secondVenue();
    const away = await member('Ola Other', 'manager', other);
    expect((await list('', away.token)).total).toBe(0);
    await fails(
      api(
        'GET',
        `/businesses/${biz}/orders?from=${today}&to=${today}&locationId=${loc}`,
        away.token,
      ),
      403,
      'OUT_OF_SCOPE',
    );
    await fails(
      api('GET', `/businesses/${biz}/orders?from=${today}&to=${today}`, staff),
      403,
      'FORBIDDEN',
    );
  });
});

describe('the order audit inbox', () => {
  const inbox = (q = '', token = owner): Promise<OrderAudit> =>
    get(`/businesses/${biz}/order-audit?${q}`, token);
  const sign = (items: Pick<OrderAuditItem, 'kind' | 'id'>[], token = owner, note?: string) =>
    api('POST', `/businesses/${biz}/order-audit/sign-offs`, token, {
      items: items.map(({ kind, id }) => ({ kind, id })),
      ...(note ? { note } : {}),
    });
  const problem = async (
    values: Partial<typeof schema.syncQuarantine.$inferInsert> = {},
  ): Promise<string> => {
    const [row] = await owners.db
      .insert(schema.syncQuarantine)
      .values({
        orgId: org,
        locationId: loc,
        deviceId: ORG_A.ids.device,
        seq: Math.floor(Math.random() * 1e9),
        type: 'payment.captured',
        aggregateId: randomUUID(),
        occurredAt: new Date(),
        payload: {},
        reasonCode: 'BELOW_PAID',
        reason: 'More was paid than the bill',
        ...values,
      })
      .returning();
    return row!.id;
  };

  it('gathers voids, refunds and Relay problems, and takes them out once signed off', async () => {
    const a = await order([{ quantity: 2 }, {}]);
    await voidLine(a);
    const b = await order();
    await pay(b);
    await refund(b, [{ lineId: b.lines[0]!.id, quantity: 1 }]);
    const fixed = await problem({ status: 'replayed', aggregateId: b.id });
    const [flag] = await owners.db
      .insert(schema.auditLog)
      .values({
        orgId: org,
        locationId: loc,
        kind: 'relay.old_pin',
        actorName: 'Someone',
        summary: 'Someone opened an order with an old PIN',
        occurredAt: new Date(),
      })
      .returning();

    const now = await inbox();
    expect(now.waiting).toEqual({ discount: 0, void: 1, refund: 1, sync: 1, flag: 1 });
    expect(now.total).toBe(4);
    const row = (kind: string) => now.rows.find((r) => r.kind === kind)!;
    expect(row('void')).toMatchObject({
      what: 'Margherita × 2',
      orderId: a.id,
      amountMinor: computeTax(3_000, RATE).grossMinor,
      reason: 'Dropped',
      // The owner did it, and may sign off their own.
      blocked: null,
    });
    expect(row('refund')).toMatchObject({
      what: 'Margherita × 1',
      orderId: b.id,
      amountMinor: b.totalMinor,
      reason: 'Cold',
    });
    expect(row('sync')).toMatchObject({ what: 'Payment', orderId: b.id, id: fixed });
    expect(row('flag').id).toBe(flag!.id);

    expect((await inbox('kind=refund')).rows).toHaveLength(1);
    expect(await ok(sign(now.rows, owner, 'All fine'))).toEqual({ signed: 4 });
    // The same again changes nothing.
    expect(await ok(sign(now.rows))).toEqual({ signed: 0 });
    expect((await inbox()).total).toBe(0);
    const signed = await inbox('view=signed');
    expect(signed.total).toBe(4);
    expect(signed.rows.find((r) => r.kind === 'void')!.signOff).toMatchObject({
      note: 'All fine',
      own: true,
    });
    expect(signed.rows.find((r) => r.kind === 'sync')!.signOff!.own).toBe(false);
    // Nothing about the bill changed.
    expect((await get(`/orders/${b.id}`)).refundedMinor).toBe(b.totalMinor);
  });

  it('keeps an open sync problem until it is fixed, and signs all or nothing', async () => {
    const a = await order([{}, {}]);
    await voidLine(a);
    const old = new Date(Date.now() - 200 * 86_400_000);
    const open = await problem({ occurredAt: old, quarantinedAt: old });
    // Long fixed and never signed off: it has dropped out by itself.
    await problem({ status: 'replayed', occurredAt: old, quarantinedAt: old });
    const now = await inbox();
    expect(now.rows.map((r) => r.kind)).toEqual(['sync', 'void']);
    expect(now.rows[0]).toMatchObject({ id: open, blocked: 'not_fixed', orderId: null });
    await fails(sign(now.rows), 409, 'SYNC_NOT_FIXED');
    expect((await inbox()).total).toBe(2);
  });

  it('does not let a manager sign off what they did, and lets another one', async () => {
    const mia = await member('Mia Manager', 'manager');
    const max = await member('Max Manager', 'manager');
    const a = await order([{}, {}]);
    await voidLine(a, mia.token);
    const b = await order();
    await pay(b);
    await refund(b, [{ lineId: b.lines[0]!.id, quantity: 1 }], mia.token);
    const hers = await inbox('', mia.token);
    expect(hers.rows.map((r) => r.blocked)).toEqual(['own', 'own']);
    for (const r of hers.rows) await fails(sign([r], mia.token), 403, 'OWN_ACTION');
    const his = await inbox('', max.token);
    expect(his.rows.map((r) => r.blocked)).toEqual([null, null]);
    expect(await ok(sign(his.rows, max.token))).toEqual({ signed: 2 });
    expect((await inbox('view=signed')).rows[0]!.signOff).toMatchObject({
      byName: 'Max Manager',
      own: false,
    });
  });

  it('follows scope and role, and the record cannot be changed', async () => {
    const a = await order([{}, {}]);
    await voidLine(a);
    const { rows } = await inbox();
    const other = await secondVenue();
    const away = await member('Ola Other', 'manager', other);
    expect((await inbox('', away.token)).total).toBe(0);
    await fails(sign(rows, away.token), 404, 'NOT_FOUND');
    await fails(api('GET', `/businesses/${biz}/order-audit`, staff), 403, 'FORBIDDEN');
    await fails(sign(rows, staff), 403, 'FORBIDDEN');
    const stranger = await loginAs(ctx.app, ORG_B.ownerEmail);
    await fails(sign(rows, stranger), 404, 'NOT_FOUND');
    await fails(sign([{ kind: 'refund', id: rows[0]!.id }]), 404, 'NOT_FOUND');

    await ok(sign(rows));
    for (const change of [
      sql`update order_audit_signoffs set note = 'x'`,
      sql`delete from order_audit_signoffs`,
    ]) {
      await expectPgError(
        withTenant(app.db, org, (tx) => tx.execute(change)),
        /permission denied/,
      );
      await expectPgError(owners.db.execute(change), /never changed or deleted/);
    }
    const kept = await owners.db
      .select()
      .from(schema.orderAuditSignoffs)
      .where(eq(schema.orderAuditSignoffs.sourceId, rows[0]!.id));
    expect(kept).toHaveLength(1);
  });
});

describe('sales by section and modifier', () => {
  const range = () => `from=${today}&to=${today}`;

  it('adds the sections up to the sales summary, refunds taken off where the bill was', async () => {
    const table = await order([{ quantity: 2 }], { type: 'dine_in', tableId: patio });
    await pay(table);
    await refund(table, [{ lineId: table.lines[0]!.id, quantity: 1 }]);
    await pay(await order());
    const r: SectionReport = await get(`/businesses/${biz}/sales-sections?${range()}`);
    expect(r.sections).toHaveLength(2);
    const one = computeTax(1_500, RATE);
    expect(r.sections.find((s) => s.name === 'Patio')).toMatchObject({
      kind: 'area',
      orders: 1,
      covers: 2,
      soldMinor: 3_000,
      netMinor: 1_500,
      locationName: ORG_A.locationName,
    });
    expect(r.sections.find((s) => s.name === 'Takeaway')).toMatchObject({
      kind: 'takeaway',
      netMinor: 1_500,
      taxMinor: one.taxMinor,
    });
    const s: SalesReport = await get(`/businesses/${biz}/sales-summary?${range()}`);
    expect([r.netMinor, r.taxMinor]).toEqual([s.current.netMinor, s.current.taxMinor]);
    expect(r.sections.reduce((n, x) => n + x.orders, 0)).toBe(s.current.totals.orders);
    expect(csvRows(sectionTables(r))).toHaveLength(3);
  });

  it('keeps a sale in the area its order was made in, whatever happens to the table', async () => {
    const seat = { type: 'dine_in', tableId: patio };
    const before = await order([{}], seat);
    await pay(before);
    const later = await order([{}], seat);
    // The table moves inside while the second bill is still open.
    await ok(api('PATCH', `/tables/${patio}`, owner, { area: 'Main room' }));
    await pay(later);
    await refund(before, [{ lineId: before.lines[0]!.id, quantity: 1 }]);
    await pay(await order([{}], seat));
    const areas = async () =>
      ((await get(`/businesses/${biz}/sales-sections?${range()}`)) as SectionReport).sections
        .map((s) => [s.name, s.orders, s.netMinor])
        .sort();
    const expected = [
      ['Main room', 1, 1_500],
      ['Patio', 2, 1_500],
    ];
    expect(await areas()).toEqual(expected);
    // A new name for the area does not reach back either.
    await post(`/locations/${loc}/areas/rename`, { from: 'Main room', to: 'Hall' }, 200);
    expect(await areas()).toEqual(expected);

    // Guests who change tables take their bill along.
    const bar = await post(`/locations/${loc}/tables`, { name: 'B1', area: 'Bar', seats: 2 });
    const moving = await order([{}], seat);
    await post(`/orders/${moving.id}/move`, { tableId: bar.id }, 200, staff);
    await pay(await get(`/orders/${moving.id}`));
    expect(await areas()).toEqual([['Bar', 1, 1_500], ...expected]);
  });

  it('counts modifiers sold and what they added, without voids, comps and refunds', async () => {
    const a = await order([
      { quantity: 3, modifierOptionIds: [cheese, noOnions] },
      { modifierOptionIds: [cheese] },
      { modifierOptionIds: [cheese] },
    ]);
    await post(`/orders/${a.id}/lines/${a.lines[1]!.id}/void`, { reason: 'Mistake' }, 200);
    await post(
      `/orders/${a.id}/comps`,
      { reason: 'Regular', lines: [{ lineId: a.lines[2]!.id, quantity: 1 }] },
      200,
    );
    const due = await get(`/orders/${a.id}`);
    await pay(due);
    await refund(due, [{ lineId: a.lines[0]!.id, quantity: 1 }]);
    const r: ModifierReport = await get(`/businesses/${biz}/sales-modifiers?${range()}`);
    expect(r.modifiers).toEqual([
      { optionId: cheese, name: 'Extra cheese', groupName: 'Toppings', units: 2, extraMinor: 400 },
      { optionId: noOnions, name: 'No onions', groupName: 'Toppings', units: 2, extraMinor: 0 },
    ]);
    expect(r.netMinor).toBe(3_400);
    expect(csvRows(modifierTables(r))[1]).toEqual([
      'Extra cheese',
      'Toppings',
      '2',
      '4.00',
      '2.00',
    ]);
  });
});
