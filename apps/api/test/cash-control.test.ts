import { readFileSync } from 'node:fs';
import path from 'node:path';
import { migrationsFolder } from '@tably/db/migrations';
import { schema } from '@tably/db/pg';
import {
  newId,
  type CashierScreen,
  type Floor,
  type HqCloseView,
  type LiveShifts,
  type Order,
  type OrderDetails,
  type PaymentCheckState,
  type PaymentList,
  type PaymentsToCheck,
  type ShiftReport,
} from '@tably/domain';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../src/db';
import {
  bearer,
  createTestApp,
  expectPgError,
  loginAs,
  MANAGER_PIN,
  ORG_A,
  ORG_B,
  resetDatabase,
  STAFF_PIN,
  tradingDayAt,
} from './helpers';

// Phase 10 part 3: the cashier screen, a drawer from an earlier day, closing one from HQ, and checking payments, in the cloud.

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
const FLOAT = 10_000;

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const api = (method: Method, url: string, token: string, body?: unknown) =>
  ctx.app.inject({ method, url: `/api/v1${url}`, headers: bearer(token), payload: body as never });
async function ok<T = { id: string }>(res: ReturnType<typeof api>, status = 200): Promise<T> {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  return r.json() as T;
}
async function fails(res: ReturnType<typeof api>, status: number, code: string) {
  const r = await res;
  expect([r.statusCode, r.json().error?.code], r.body).toEqual([status, code]);
  return r.json().error as { message: string; details?: Record<string, unknown> };
}
const signIn = async (membershipId: string, pin: string, org = ORG_A) => {
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': org.deviceToken },
    payload: { membershipId, pin },
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().accessToken as string;
};

let owner: string;
/** Another business's owner. */
let stranger: string;
/** Sam is a waiter, Mia the manager. */
let sam: string;
let mia: string;
let burger: string;
let tables: string[];

async function setUp() {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  stranger = await loginAs(ctx.app, ORG_B.ownerEmail);
  const hq = (url: string, body: unknown) => ok(api('POST', url, owner, body), 201);
  const tax = await hq(`/businesses/${biz}/tax-categories`, { name: 'Sales tax', ratePpm: 88_750 });
  const cat = await hq(`/businesses/${biz}/menu-categories`, { name: 'All' });
  burger = (
    await hq(`/businesses/${biz}/menu-items`, {
      categoryId: cat.id,
      taxCategoryId: tax.id,
      name: 'Burger',
      basePriceMinor: 1_250,
    })
  ).id;
  tables = [];
  for (const name of ['1', '2', '3'])
    tables.push((await hq(`/locations/${loc}/tables`, { name, area: 'Main' })).id);
  sam = await signIn(ORG_A.ids.staffMembership, STAFF_PIN);
  mia = await signIn(ORG_A.manager!.membershipId, MANAGER_PIN);
}
beforeEach(setUp);

/** A venue of the same business, and a manager who works only there, with an HQ login. */
async function elsewhere() {
  const venue = await ok(
    api('POST', '/locations', owner, {
      businessId: biz,
      name: 'Second Venue',
      timezone: 'America/New_York',
    }),
    201,
  );
  await ok(
    api('POST', '/staff', owner, {
      displayName: 'Lou Local',
      roleKey: 'manager',
      email: 'lou@alpha.test',
      password: 'member-password-1',
      locationId: venue.id,
    }),
    201,
  );
  return { id: venue.id, lou: await loginAs(ctx.app, 'lou@alpha.test', 'member-password-1') };
}

const openDrawer = (token = sam) =>
  ok(api('POST', `/locations/${loc}/shifts`, token, { openingFloatMinor: FLOAT }), 201);
const seat = (table: number, token = sam) =>
  api('POST', '/orders', token, {
    locationId: loc,
    type: 'dine_in',
    tableId: tables[table - 1],
    covers: 2,
  });
async function bill(table: number, quantity = 1, token = sam): Promise<Order> {
  const o = await ok<Order>(seat(table, token), 201);
  await ok(
    api('POST', `/orders/${o.id}/lines`, token, { menuItemId: burger, quantity, course: 1 }),
    201,
  );
  return (await ok<{ order: Order }>(api('POST', `/orders/${o.id}/send`, token, {}))).order;
}
const take = (
  o: Pick<Order, 'id'>,
  method: 'cash' | 'card',
  amountMinor: number,
  tipMinor = 0,
  token = sam,
) =>
  ok<{ order: Order; payment: { id: string; check?: PaymentCheckState | null } }>(
    api('POST', `/orders/${o.id}/payments`, token, {
      method,
      amountMinor,
      tipMinor,
      ...(method === 'cash' ? { tenderedMinor: amountMinor + tipMinor } : { reference: 'A1B2C3' }),
    }),
    201,
  );
const cash = (shiftId: string, kind: 'in' | 'out', amountMinor: number) =>
  ok(api('POST', `/shifts/${shiftId}/cash`, mia, { kind, amountMinor, reason: 'Change' }));

/** Every journal line there is: what, which account, how much. */
const journal = () =>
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
    .orderBy(
      asc(schema.journalEntries.sourceType),
      asc(schema.accounts.code),
      asc(schema.journalLines.debitMinor),
      asc(schema.journalLines.creditMinor),
    );

/** The drawer opened hours or days earlier: `opened_at` is all that makes it old. */
const openedAgo = (shiftId: string, hours: number) =>
  owners.db.execute(
    sql`update shifts set opened_at = opened_at - make_interval(hours => ${hours}) where id = ${shiftId}`,
  );

describe('the cashier screen', () => {
  const screen = (token = mia, totals = false) =>
    api('GET', `/locations/${loc}/cashier${totals ? '?totals=1' : ''}`, token);

  it('shows the shift, payments by method, cash in and out and unpaid bills; no total before Show', async () => {
    const shift = await openDrawer();
    const first = await bill(1, 2);
    await take(first, 'cash', first.totalMinor, 300);
    const second = await bill(2, 1);
    await take(second, 'card', 500);
    await cash(shift.id, 'in', 2_000);
    await cash(shift.id, 'out', 700);
    await ok(
      api('POST', `/orders/${first.id}/refunds`, mia, {
        method: 'cash',
        reason: 'Cold',
        lines: [{ lineId: first.lines[0]!.id, quantity: 1 }],
      }),
      201,
    );

    const hidden = await ok<CashierScreen>(screen());
    expect(hidden).toMatchObject({ shown: false, totals: null });
    expect(hidden.shift).toMatchObject({ id: shift.id, openingFloatMinor: FLOAT, old: false });
    expect(hidden.payments.map((p) => [p.method, p.count, p.amountMinor, p.tipMinor])).toEqual([
      ['cash', 1, null, null],
      ['card', 1, null, null],
    ]);
    expect(hidden.refunds).toEqual([{ method: 'cash', count: 1, amountMinor: null }]);
    expect(hidden.movements.map((m) => [m.kind, m.amountMinor])).toEqual([
      ['in', 2_000],
      ['out', 700],
    ]);
    expect(hidden.unpaid.map((o) => [o.orderId, o.tableName, o.paidMinor, o.balanceMinor])).toEqual(
      [[second.id, '2', 500, second.totalMinor - 500]],
    );

    // Shown: to the cent the X report, which a manager can read.
    const x = await ok<ShiftReport>(api('GET', `/shifts/${shift.id}/report`, mia));
    const shown = await ok<CashierScreen>(screen(mia, true));
    expect(shown.payments.map((p) => [p.method, p.count, p.amountMinor, p.tipMinor])).toEqual(
      x.payments.map((p) => [p.method, p.count, p.amountMinor, p.tipMinor]),
    );
    expect(shown.totals).toEqual({
      takenMinor:
        x.payments.reduce((n, p) => n + p.amountMinor + p.tipMinor, 0) - x.refunds.amountMinor,
      tipsMinor: 300,
      refundedMinor: x.refunds.amountMinor,
      paidInMinor: 2_000,
      paidOutMinor: 700,
      expectedMinor: x.shift.expectedMinor,
      unpaidMinor: second.totalMinor - 500,
    });
    // The hidden answer says none of these amounts.
    const text = JSON.stringify(hidden);
    for (const n of [x.shift.expectedMinor!, shown.totals!.takenMinor, first.totalMinor])
      expect(text).not.toContain(`:${n},`);
  });

  it('needs its permission, on the till, at the own location', async () => {
    await openDrawer();
    await fails(screen(sam), 403, 'MISSING_PERMISSION');
    await fails(screen(sam, true), 403, 'MISSING_PERMISSION');
    await fails(screen(stranger), 404, 'NOT_FOUND');
    const { lou, id } = await elsewhere();
    await fails(screen(lou, true), 403, 'OUT_OF_SCOPE');
    // Their own venue has no drawer open and no bill of the other one on it.
    expect(await ok<CashierScreen>(api('GET', `/locations/${id}/cashier?totals=1`, lou))).toEqual({
      shown: true,
      shift: null,
      payments: expect.any(Array),
      refunds: [],
      movements: [],
      unpaid: [],
      totals: {
        takenMinor: 0,
        tipsMinor: 0,
        refundedMinor: 0,
        paidInMinor: 0,
        paidOutMinor: 0,
        expectedMinor: 0,
        unpaidMinor: 0,
      },
    });
  });

  it('a role of the business’s own gets it when it has the permission, and loses it with it', async () => {
    const permissions = ['pos:use', 'payments:take'];
    const made = await ok<{ id: string; key: string }>(
      api('POST', '/roles', owner, {
        name: 'Cashier',
        copyOf: 'staff',
        permissions: [...permissions, 'shifts:cashier'],
      }),
      201,
    );
    await ok(api('PATCH', `/staff/${ORG_A.ids.staffMembership}`, owner, { roleKey: made.key }));
    sam = await signIn(ORG_A.ids.staffMembership, STAFF_PIN);
    await ok(screen(sam, true));
    await fails(api('GET', `/locations/${loc}/payments-to-check`, sam), 403, 'MISSING_PERMISSION');
    await ok(api('PUT', `/roles/${made.id}`, owner, { name: 'Cashier', permissions }));
    await fails(screen(sam, true), 403, 'MISSING_PERMISSION');
  });
});

describe('the correction of the roles migration 0169 changed', () => {
  it('takes the cashier screen from own roles that may not run the drawer, and from nobody else', async () => {
    const hires = ['pos:use', 'staff:manage', 'orders:void'];
    const role = async (name: string, permissions: string[]) =>
      (
        await ok<{ id: string }>(
          api('POST', '/roles', owner, { name, copyOf: 'manager', permissions }),
          201,
        )
      ).id;
    const without = await role('Floor lead', hires);
    const runs = await role('Shift lead', [...hires, 'shifts:manage']);
    const other = await role('Waiter', ['pos:use']);
    const statements = (name: string) =>
      readFileSync(path.join(migrationsFolder('pg'), `${name}.sql`), 'utf8')
        .split('--> statement-breakpoint')
        .filter((s) => /UPDATE roles SET permissions/.test(s));
    const roles = async () =>
      new Map(
        (
          await owners.db.select().from(schema.roles).where(eq(schema.roles.orgId, ORG_A.ids.org))
        ).map((r) => [r.isSystem ? r.key : r.id, [...r.permissions].sort()]),
      );
    const system = await roles();
    for (const s of statements('0169_cash_control_rules')) await owners.db.execute(sql.raw(s));
    // What went wrong: this role was given the screen.
    expect((await roles()).get(without)).toContain('shifts:cashier');
    // Twice: the second time there is nothing left to take.
    const fix = statements('0170_cashier_screen_roles');
    expect(fix).toHaveLength(1);
    for (const s of [...fix, ...fix]) await owners.db.execute(sql.raw(s));

    const now = await roles();
    expect(now.get(without)).toEqual([...hires, 'payments:confirm'].sort());
    expect(now.get(runs)).toEqual(
      [...hires, 'shifts:manage', 'shifts:cashier', 'payments:confirm'].sort(),
    );
    expect(now.get(other)).toEqual(['pos:use']);
    for (const key of ['owner', 'manager', 'staff', 'bookkeeper', 'payroll_admin'])
      expect(now.get(key), key).toEqual(system.get(key));
    expect(now.get('manager')).toContain('shifts:cashier');
  });
});

describe('a drawer left open from an earlier trading day', () => {
  const floor = () => ok<Floor>(api('GET', `/locations/${loc}/floor`, sam));

  it('stops new orders until it is closed; open bills are still changed and paid', async () => {
    const shift = await openDrawer();
    const open = await bill(1);
    expect((await floor()).drawer).toMatchObject({ old: false });
    await openedAgo(shift.id, 24);

    const { drawer } = await floor();
    expect(drawer).toMatchObject({ old: true });
    const no = await fails(seat(2), 409, 'OLD_SHIFT_OPEN');
    expect(no.message).toContain('is still open. Count and close it before new orders are taken');
    expect(no.details).toEqual({ day: drawer!.day });
    // Takeaways too, whoever asks.
    await fails(
      api('POST', '/orders', mia, { locationId: loc, type: 'takeaway', covers: 1 }),
      409,
      'OLD_SHIFT_OPEN',
    );
    expect((await floor()).tables.filter((t) => t.order)).toHaveLength(1);

    // The bill from before: more on it, moved, asked for and paid into that drawer.
    await ok(
      api('POST', `/orders/${open.id}/lines`, sam, { menuItemId: burger, quantity: 1, course: 1 }),
      201,
    );
    const sent = (await ok<{ order: Order }>(api('POST', `/orders/${open.id}/send`, sam, {})))
      .order;
    const moved = await ok<Order>(
      api('POST', `/orders/${open.id}/move`, sam, {
        id: newId(),
        tableId: tables[2],
        version: sent.version,
      }),
    );
    expect(moved.tableName).toBe('3');
    expect((await take(moved, 'cash', moved.totalMinor)).order.status).toBe('paid');

    // Counted and closed on the till: orders are taken again.
    await ok(
      api('POST', `/shifts/${shift.id}/count`, sam, {
        count: { '1': FLOAT + moved.totalMinor },
      }),
    );
    await fails(seat(2), 409, 'OLD_SHIFT_OPEN');
    await ok(api('POST', `/shifts/${shift.id}/close`, sam, {}));
    await ok(seat(2), 201);
  });

  it('does not stop them for today’s drawer, for none, or for another venue’s', async () => {
    await ok(seat(1), 201);
    await openDrawer();
    await ok(seat(2), 201);
    const { id: other } = await elsewhere();
    const old = await ok(
      api('POST', `/locations/${other}/shifts`, owner, { openingFloatMinor: FLOAT }),
      201,
    );
    await openedAgo(old.id, 48);
    await ok(seat(3), 201);
    await fails(
      api('POST', '/orders', owner, { locationId: other, type: 'takeaway', covers: 1 }),
      409,
      'OLD_SHIFT_OPEN',
    );
  });
});

describe('closing a drawer from HQ', () => {
  const live = async (token = owner) => {
    const day = await tradingDayAt(owners.db, loc);
    return ok<LiveShifts>(
      api('GET', `/businesses/${biz}/live-shifts?from=${day}&to=${day}`, token),
    );
  };
  const here = async () => (await live()).venues.find((v) => v.id === loc)!;
  const ask = (countedMinor: number, expectedMinor: number, over: object = {}) => ({
    id: newId(),
    countedMinor,
    seen: { expectedMinor, countedMinor: null },
    reason: 'Left open, keys handed in',
    ...over,
  });
  const close = (shiftId: string, body: object, token = owner) =>
    api('POST', `/shifts/${shiftId}/close-from-hq`, token, body);
  /** The same day's trade; answers what the drawer should hold. */
  async function trade() {
    const shift = await openDrawer();
    const one = await bill(1, 2);
    await take(one, 'cash', one.totalMinor, 150);
    await take(await bill(2), 'card', one.totalMinor / 2);
    await cash(shift.id, 'in', 2_000);
    await cash(shift.id, 'out', 700);
    return { id: shift.id, expected: FLOAT + one.totalMinor + 150 + 2_000 - 700 };
  }

  it('posts the same entries as closing it on the till, over, short and even', async () => {
    for (const difference of [0, -640, 325]) {
      await setUp();
      const till = await trade();
      await ok(
        api('POST', `/shifts/${till.id}/count`, mia, {
          count: { '1': till.expected + difference },
        }),
      );
      await ok(api('POST', `/shifts/${till.id}/close`, mia, {}));
      const onTheTill = await journal();
      const [z] = (await live()).past;

      await setUp();
      const hq = await trade();
      expect((await here()).shift?.expectedMinor).toBe(hq.expected);
      const done = await ok<HqCloseView>(close(hq.id, ask(hq.expected + difference, hq.expected)));
      expect(done).toMatchObject({ status: 'done', differenceMinor: difference });
      expect(await journal()).toEqual(onTheTill);
      expect(onTheTill.some((l) => l.source === 'shift_takings')).toBe(true);
      expect(onTheTill.some((l) => l.code === '6100')).toBe(difference !== 0);

      // Who did it, and why; every figure as on the till.
      const [past] = (await live()).past;
      expect(past).toMatchObject({
        closedByName: ORG_A.ownerName,
        hqReason: 'Left open, keys handed in',
        expectedMinor: z!.expectedMinor,
        countedMinor: z!.countedMinor,
        differenceMinor: z!.differenceMinor,
        cashSalesMinor: z!.cashSalesMinor,
      });
      expect(z).toMatchObject({ closedByName: 'Mia Manager', hqReason: null });
      const report = await ok<ShiftReport>(api('GET', `/shifts/${hq.id}/report`, mia));
      expect(report).toMatchObject({ kind: 'Z', shift: { closedByName: ORG_A.ownerName } });
    }
  }, 60_000);

  it('closes it once: sent twice, by two people at once, and while the till closes it too', async () => {
    const { id, expected } = await trade();
    const twice = ask(expected - 100, expected);
    const answers = await Promise.all([
      close(id, twice),
      close(id, twice),
      close(id, ask(expected, expected)),
      close(id, ask(expected + 5, expected)),
    ]);
    const codes = answers.map((r) => [r.statusCode, r.json().error?.code ?? r.json().status]);
    const wins = codes.filter(([status]) => status === 200);
    expect(wins.length, JSON.stringify(codes)).toBeGreaterThanOrEqual(1);
    for (const [status, code] of codes)
      expect([
        [200, 'done'],
        [409, 'SHIFT_CLOSED'],
      ]).toContainEqual([status, code]);
    const takings = () =>
      owners.db
        .select()
        .from(schema.journalEntries)
        .where(eq(schema.journalEntries.sourceType, 'shift_takings'));
    expect(await takings()).toHaveLength(1);
    const kept = await owners.db.select().from(schema.hqShiftCloses);
    expect(kept.map((k) => k.status)).toEqual(['done']);
    // The first one's answer again, whoever won.
    const repeat = await close(id, twice);
    expect([200, 409]).toContain(repeat.statusCode);

    // Counted on the till, then closed there and in HQ at the same moment.
    const next = await openDrawer();
    await ok(api('POST', `/shifts/${next.id}/count`, sam, { count: { '1': FLOAT } }));
    const seen = { expectedMinor: FLOAT, countedMinor: FLOAT };
    const race = await Promise.all([
      api('POST', `/shifts/${next.id}/close`, sam, {}),
      close(next.id, ask(FLOAT, FLOAT, { seen })),
    ]);
    expect(race.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(await takings()).toHaveLength(1); // nothing but the float was in it
    const [row] = await owners.db.select().from(schema.shifts).where(eq(schema.shifts.id, next.id));
    expect(row!.status).toBe('closed');
  });

  it('refuses old figures: cash that moved, or a count made on the till meanwhile', async () => {
    const { id, expected } = await trade();
    const before = await journal();
    const late = await bill(3);
    await take(late, 'cash', late.totalMinor);
    const no = await fails(close(id, ask(expected, expected)), 409, 'DRAWER_CHANGED');
    expect(no.message).toContain('Cash moved meanwhile');
    const now = expected + late.totalMinor;
    await ok(api('POST', `/shifts/${id}/count`, sam, { count: { '1': now - 200 } }));
    const counted = await fails(close(id, ask(now, now)), 409, 'DRAWER_CHANGED');
    expect(counted.message).toContain('counted on the till meanwhile');
    expect((await journal()).length).toBeGreaterThan(before.length); // the sale only
    expect((await journal()).some((l) => l.source === 'shift_takings')).toBe(false);
    expect((await here()).shift).not.toBeNull();

    // With what the till counted: that count stands, with who made it.
    await ok(
      close(id, ask(now - 200, now, { seen: { expectedMinor: now, countedMinor: now - 200 } })),
    );
    const [row] = await owners.db.select().from(schema.shifts).where(eq(schema.shifts.id, id));
    expect(row).toMatchObject({
      status: 'closed',
      countedByName: ORG_A.staffName,
      closedByName: ORG_A.ownerName,
      differenceMinor: -200,
    });
    expect(row!.countDetail).toEqual({ '1': now - 200 });
  });

  it('needs the permission and the place, a reason, and an HQ sign-in', async () => {
    const { id, expected } = await trade();
    const body = ask(expected, expected);
    await fails(close(id, body, stranger), 404, 'NOT_FOUND');
    const { lou } = await elsewhere();
    await fails(close(id, body, lou), 403, 'OUT_OF_SCOPE');
    expect((await live(lou)).venues.map((v) => v.name)).toEqual(['Second Venue']);
    await ok(
      api('POST', '/staff', owner, {
        displayName: 'Wes Waiter',
        roleKey: 'staff',
        email: 'wes@alpha.test',
        password: 'member-password-1',
        locationId: loc,
      }),
      201,
    );
    const wes = await loginAs(ctx.app, 'wes@alpha.test', 'member-password-1');
    expect((await close(id, body, wes)).statusCode).toBe(403);
    expect((await close(id, { ...body, reason: ' ' })).statusCode).toBe(400);
    expect((await close(id, { ...body, countedMinor: -1 })).statusCode).toBe(400);
    expect((await here()).shift).not.toBeNull();
    // A manager of this venue may, with an HQ login of their own.
    await ok(
      api('POST', '/staff', owner, {
        displayName: 'May Manager',
        roleKey: 'manager',
        email: 'may@alpha.test',
        password: 'member-password-1',
        locationId: loc,
      }),
      201,
    );
    const may = await loginAs(ctx.app, 'may@alpha.test', 'member-password-1');
    expect(await ok<HqCloseView>(close(id, body, may))).toMatchObject({ byName: 'May Manager' });
    // Another id for a drawer that is closed; the same id for another drawer.
    await fails(close(id, ask(expected, expected)), 409, 'SHIFT_CLOSED');
    const next = await openDrawer();
    await fails(
      close(next.id, { ...body, seen: { expectedMinor: FLOAT, countedMinor: null } }),
      409,
      'CLOSE_EXISTS',
    );
  });

  it('ends a drawer from an earlier day, so orders are taken again, and the database keeps the record', async () => {
    const { id, expected } = await trade();
    await openedAgo(id, 24);
    expect(await here()).toMatchObject({ old: true });
    await fails(seat(3), 409, 'OLD_SHIFT_OPEN');
    const done = await ok<HqCloseView>(close(id, ask(expected, expected)));
    await ok(seat(3), 201);
    const row = eq(schema.hqShiftCloses.id, done.id);
    await expectPgError(
      owners.db.update(schema.hqShiftCloses).set({ countedMinor: 1 }).where(row),
      /does not change/,
    );
    await expectPgError(
      owners.db.update(schema.hqShiftCloses).set({ status: 'refused' }).where(row),
      /ended already/,
    );
    await expectPgError(owners.db.delete(schema.hqShiftCloses).where(row), /never deleted/);
  });
});

describe('checking the payments waiters take', () => {
  const setting = (on: boolean, token = owner) =>
    api('PATCH', `/locations/${loc}`, token, { checkPayments: on });
  const list = (token = mia) =>
    ok<PaymentsToCheck>(api('GET', `/locations/${loc}/payments-to-check`, token));
  const say = (paymentId: string, outcome: 'confirmed' | 'problem', token = mia, over = {}) =>
    api('POST', `/payments/${paymentId}/check`, token, {
      id: newId(),
      outcome,
      ...(outcome === 'problem' ? { note: 'Not on the card machine' } : {}),
      ...over,
    });
  const count = async (token = mia) =>
    (await ok<Floor>(api('GET', `/locations/${loc}/floor`, token))).paymentsToCheck;

  it('is off by default: nothing waits', async () => {
    await openDrawer();
    const o = await bill(1);
    expect((await take(o, 'card', o.totalMinor)).payment.check).toBeNull();
    expect(await list()).toEqual({ payments: [], on: false });
    expect(await count()).toBe(0);
  });

  it('waits until somebody confirms it or reports a problem, and changes nothing else', async () => {
    await ok(setting(true));
    await openDrawer();
    const first = await bill(1);
    const paid = await take(first, 'card', first.totalMinor, 200);
    expect(paid.payment.check).toEqual({ status: 'to_check', checks: [] });
    const second = await bill(2);
    const cashed = await take(second, 'cash', second.totalMinor);
    // Mia may confirm, so what she takes does not wait.
    const third = await bill(3);
    expect((await take(third, 'card', third.totalMinor, 0, mia)).payment.check).toBeNull();

    expect(await count()).toBe(2);
    expect(await count(sam)).toBeNull();
    const { payments, on } = await list();
    expect(on).toBe(true);
    expect(payments.map((p) => [p.id, p.tableName, p.method, p.amountMinor, p.tipMinor])).toEqual([
      [paid.payment.id, '1', 'card', first.totalMinor, 200],
      [cashed.payment.id, '2', 'cash', second.totalMinor, 0],
    ]);
    expect(payments[0]).toMatchObject({ takenByName: ORG_A.staffName, own: false });

    const books = await journal();
    const [rows, order] = [
      await owners.db.select().from(schema.payments).orderBy(asc(schema.payments.id)),
      await ok<Order>(api('GET', `/orders/${first.id}`, sam)),
    ];
    const { check } = await ok<{ check: PaymentCheckState }>(say(paid.payment.id, 'confirmed'));
    expect(check).toMatchObject({ status: 'confirmed', checks: [{ byName: 'Mia Manager' }] });
    expect((await say(cashed.payment.id, 'problem', mia, { note: '  ' })).statusCode).toBe(400);
    await ok(say(cashed.payment.id, 'problem', mia, { note: 'The money is not in the drawer' }));

    // The waiter sees it on the bill; the payment, the bill and the books are as they were.
    const after = await ok<Order>(api('GET', `/orders/${first.id}`, sam));
    expect(after.payments[0]!.check?.status).toBe('confirmed');
    const bare = (o: Order) => ({ ...o, payments: o.payments.map((p) => ({ ...p, check: null })) });
    expect(bare(after)).toEqual(bare(order));
    expect(await owners.db.select().from(schema.payments).orderBy(asc(schema.payments.id))).toEqual(
      rows,
    );
    expect(await journal()).toEqual(books);

    // A problem stays on the list until it is settled.
    const left = await list();
    expect(left.payments.map((p) => [p.id, p.check.status])).toEqual([
      [cashed.payment.id, 'problem'],
    ]);
    await fails(say(cashed.payment.id, 'problem'), 409, 'ALREADY_CHECKED');
    await ok(say(cashed.payment.id, 'confirmed'));
    expect((await list()).payments).toEqual([]);
    expect(await count()).toBe(0);

    // HQ: in the payments list by status, and in the order's panel with who said what.
    const day = first.tradingDay;
    const hq = (check?: string) =>
      ok<PaymentList>(
        api(
          'GET',
          `/businesses/${biz}/payments?from=${day}&to=${day}${check ? `&check=${check}` : ''}`,
          owner,
        ),
      );
    expect(await hq()).toMatchObject({ total: 3, matchesSales: true });
    expect((await hq('confirmed')).rows.map((r) => r.id).sort()).toEqual(
      [paid.payment.id, cashed.payment.id].sort(),
    );
    expect(await hq('to_check')).toMatchObject({ total: 0, matchesSales: null });
    expect((await hq('problem')).total).toBe(0);
    const panel = await ok<OrderDetails>(api('GET', `/orders/${second.id}/details`, owner));
    expect(panel.money!.payments[0]!.check!.checks.map((c) => [c.outcome, c.note])).toEqual([
      ['problem', 'The money is not in the drawer'],
      ['confirmed', null],
    ]);
  });

  it('two people at once: one answer counts, the other hears who was first', async () => {
    await ok(setting(true));
    const o = await bill(1);
    const { payment } = await take(o, 'card', o.totalMinor);
    const same = { id: newId() };
    const answers = await Promise.all([
      say(payment.id, 'confirmed', mia, same),
      say(payment.id, 'confirmed', mia, same),
      say(payment.id, 'confirmed', owner),
      say(payment.id, 'confirmed', owner),
    ]);
    const good = answers.filter((r) => r.statusCode === 200);
    for (const r of answers.filter((a) => a.statusCode !== 200))
      expect(r.json().error).toMatchObject({
        code: 'ALREADY_CHECKED',
        message: expect.stringContaining('confirmed this payment already'),
      });
    // Mia's two are one answer; the owner's two are two.
    expect([1, 2]).toContain(good.length);
    expect(await owners.db.select().from(schema.paymentChecks)).toHaveLength(1);
  });

  it('needs its permission and the place; nobody checks what they took themselves', async () => {
    const { lou } = await elsewhere();
    await fails(setting(true, lou), 403, 'OUT_OF_SCOPE');
    expect((await setting(true, stranger)).statusCode).toBe(404);
    await ok(setting(true));
    const o = await bill(1);
    const { payment } = await take(o, 'card', o.totalMinor);
    await fails(say(payment.id, 'confirmed', sam), 403, 'MISSING_PERMISSION');
    await fails(api('GET', `/locations/${loc}/payments-to-check`, sam), 403, 'MISSING_PERMISSION');
    await fails(say(payment.id, 'confirmed', lou), 403, 'OUT_OF_SCOPE');
    await fails(api('GET', `/locations/${loc}/payments-to-check`, lou), 403, 'OUT_OF_SCOPE');
    await fails(say(payment.id, 'confirmed', stranger), 404, 'NOT_FOUND');
    await fails(api('GET', `/locations/${loc}/payments-to-check`, stranger), 404, 'NOT_FOUND');
    expect(await owners.db.select().from(schema.paymentChecks)).toEqual([]);

    // Sam becomes a manager: still not for the payment they took.
    await ok(api('PATCH', `/staff/${ORG_A.ids.staffMembership}`, owner, { roleKey: 'manager' }));
    sam = await signIn(ORG_A.ids.staffMembership, STAFF_PIN);
    expect((await list(sam)).payments.map((p) => p.own)).toEqual([true]);
    await fails(say(payment.id, 'confirmed', sam), 403, 'OWN_PAYMENT');
    await fails(say(payment.id, 'problem', sam), 403, 'OWN_PAYMENT');
    await ok(say(payment.id, 'confirmed'));
  });

  it('turned off, what waits still waits and new ones do not; the database refuses the rest', async () => {
    await ok(setting(true));
    const first = await bill(1);
    const { payment } = await take(first, 'card', first.totalMinor);
    await ok(setting(false));
    const second = await bill(2);
    const plain = (await take(second, 'card', second.totalMinor)).payment;
    expect(plain.check).toBeNull();
    expect(await list()).toMatchObject({ on: false, payments: [{ id: payment.id }] });
    await fails(say(plain.id, 'confirmed'), 409, 'NOTHING_TO_CHECK');
    const used = { id: newId() };
    await ok(say(payment.id, 'confirmed', mia, used));
    await fails(say(plain.id, 'confirmed', mia, used), 409, 'CHECK_EXISTS');

    const [row] = await owners.db.select().from(schema.paymentChecks);
    const again = { ...row!, id: newId(), outcome: 'problem' as const, note: 'Late' };
    await expectPgError(owners.db.insert(schema.paymentChecks).values(again), /confirmed already/);
    await expectPgError(
      owners.db
        .insert(schema.paymentChecks)
        .values({ ...again, paymentId: plain.id, orderId: second.id }),
      /does not wait/,
    );
    await expectPgError(owners.db.update(schema.paymentChecks).set({ outcome: 'problem' }), /.+/);
    await expectPgError(owners.db.delete(schema.paymentChecks), /.+/);
  });
});
