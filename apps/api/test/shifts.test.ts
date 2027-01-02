import { schema } from '@tably/db/pg';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, withTenant } from '../src/db';
import {
  bearer,
  createTestApp,
  loginAs,
  ORG_A,
  resetDatabase,
  MANAGER_PIN,
  STAFF_PIN,
} from './helpers';

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
let staff: string;
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(() => ctx.app.close());

const api = (
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  url: string,
  token: string,
  payload?: unknown,
) =>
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
async function fails(res: ReturnType<typeof api>, status: number, code?: string) {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  if (code) expect(r.json().error.code).toBe(code);
}

const biz = ORG_A.ids.business;
const loc = ORG_A.ids.location;
let items: { burger: string; beer: string };
let tableId: string;

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const tax = await ok(
    api('POST', `/businesses/${biz}/tax-categories`, owner, { name: 'Sales tax', ratePpm: 88_750 }),
    201,
  );
  const cat = await ok(
    api('POST', `/businesses/${biz}/menu-categories`, owner, { name: 'All' }),
    201,
  );
  const item = (name: string, basePriceMinor: number) =>
    ok(
      api('POST', `/businesses/${biz}/menu-items`, owner, {
        categoryId: cat.id,
        taxCategoryId: tax.id,
        name,
        basePriceMinor,
      }),
      201,
    );
  items = { burger: (await item('Burger', 1200)).id, beer: (await item('Beer', 500)).id };
  tableId = (
    await ok(api('POST', `/locations/${loc}/tables`, owner, { name: '12', seats: 4 }), 201)
  ).id;
  const pin = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
  });
  staff = pin.json().accessToken;
});

/** Table 12: a burger on seat 1, a burger on seat 2 and a shared beer, sent to the kitchen. */
async function sentOrder() {
  let order = await ok(
    api('POST', '/orders', staff, { locationId: loc, type: 'dine_in', tableId, covers: 2 }),
    201,
  );
  for (const [menuItemId, seat] of [
    [items.burger, 1],
    [items.burger, 2],
    [items.beer, null],
  ] as const)
    order = await ok(
      api('POST', `/orders/${order.id}/lines`, staff, { menuItemId, seat, course: 1 }),
      201,
    );
  return (await ok(api('POST', `/orders/${order.id}/send`, staff, { version: order.version })))
    .order;
}

const pay = (orderId: string, body: object, token = staff) =>
  api('POST', `/orders/${orderId}/payments`, token, body);

const approval = { membershipId: ORG_A.manager!.membershipId, pin: MANAGER_PIN };

/** Journal lines (account code, debit, credit) posted for a source id. */
async function journal(sourceId: string) {
  const { db, pool } = createDb(process.env.DATABASE_URL!);
  try {
    return await withTenant(db, ORG_A.ids.org, (tx) =>
      tx
        .select({
          code: schema.accounts.code,
          debit: schema.journalLines.debitMinor,
          credit: schema.journalLines.creditMinor,
          sourceType: schema.journalEntries.sourceType,
        })
        .from(schema.journalLines)
        .innerJoin(schema.journalEntries, eq(schema.journalEntries.id, schema.journalLines.entryId))
        .innerJoin(schema.accounts, eq(schema.accounts.id, schema.journalLines.accountId))
        .where(eq(schema.journalEntries.sourceId, sourceId))
        .orderBy(schema.journalEntries.sourceType, schema.journalLines.lineNo),
    );
  } finally {
    await pool.end();
  }
}

async function openDrawer(float = 15_000) {
  return ok(api('POST', `/locations/${loc}/shifts`, staff, { openingFloatMinor: float }), 201);
}

describe('shifts and cash-up', () => {
  it('needs an open drawer for cash, but not for card', async () => {
    const order = await sentOrder();
    await fails(
      pay(order.id, { method: 'cash', amountMinor: 100, tenderedMinor: 100 }),
      409,
      'NO_OPEN_SHIFT',
    );
    await ok(pay(order.id, { method: 'card', amountMinor: 100 }), 201);
    expect((await ok(api('GET', `/locations/${loc}/shift`, staff))).shift).toBeNull();
    const shift = await openDrawer();
    // Blind count: the expected cash is hidden until the drawer is counted.
    expect(shift).toMatchObject({
      status: 'open',
      openingFloatMinor: 15_000,
      expectedMinor: null,
      cashSalesMinor: null,
      countedAt: null,
    });
    await fails(
      api('POST', `/locations/${loc}/shifts`, staff, { openingFloatMinor: 0 }),
      409,
      'SHIFT_OPEN',
    );
  });

  it('works out expected cash, counts blind, closes, and gives a Z report', async () => {
    const shift = await openDrawer(15_000);
    // A bill paid in cash with a tip, another by card; one item refunded to cash; a void.
    const a = await sentOrder();
    await ok(
      pay(a.id, { method: 'cash', amountMinor: a.totalMinor, tipMinor: 300, tenderedMinor: 5000 }),
      201,
    );
    const b = await sentOrder();
    const voided = b.lines[2];
    const afterVoid = await ok(
      api('POST', `/orders/${b.id}/lines/${voided.id}/void`, staff, {
        reason: 'Kitchen error',
        approval,
      }),
    );
    await ok(pay(b.id, { method: 'card', amountMinor: afterVoid.totalMinor, tipMinor: 200 }), 201);
    const refund = await ok(
      api('POST', `/orders/${a.id}/refunds`, owner, {
        method: 'cash',
        reason: 'Overcharged',
        lines: [{ lineId: a.lines[2].id, quantity: 1 }],
      }),
      201,
    );

    // Cash in and out: taking cash out needs a manager.
    await ok(
      api('POST', `/shifts/${shift.id}/cash`, staff, {
        kind: 'in',
        amountMinor: 2000,
        reason: 'Change from the safe',
      }),
    );
    await fails(
      api('POST', `/shifts/${shift.id}/cash`, staff, {
        kind: 'out',
        amountMinor: 890,
        reason: 'Milk',
      }),
      403,
      'APPROVAL_REQUIRED',
    );
    const now = await ok(
      api('POST', `/shifts/${shift.id}/cash`, staff, {
        kind: 'out',
        amountMinor: 890,
        reason: 'Milk',
        approval,
      }),
    );
    const expected = 15_000 + a.totalMinor + 300 - refund.refund.amountMinor + 2000 - 890;
    // Nothing tells the counter what the drawer should hold before the count.
    const blind = {
      paidInMinor: 2000,
      paidOutMinor: 890,
      cashSalesMinor: null,
      cashTipsMinor: null,
      cashRefundsMinor: null,
      expectedMinor: null,
    };
    expect(now).toMatchObject(blind);
    expect(await ok(api('GET', `/shifts/${shift.id}`, staff))).toMatchObject(blind);
    expect((await ok(api('GET', `/locations/${loc}/shift`, staff))).shift).toMatchObject(blind);
    await fails(api('GET', `/shifts/${shift.id}/report`, staff), 403, 'MISSING_PERMISSION');
    await fails(api('POST', `/shifts/${shift.id}/close`, staff, {}), 409, 'NOT_COUNTED');
    // A manager's X report shows it.
    const x = await ok(api('GET', `/shifts/${shift.id}/report`, owner));
    expect(x.kind).toBe('X');
    expect(x.shift).toMatchObject({
      cashSalesMinor: a.totalMinor,
      cashTipsMinor: 300,
      cashRefundsMinor: refund.refund.amountMinor,
      expectedMinor: expected,
    });
    expect(now.movements[1]).toMatchObject({ reason: 'Milk', approvedByName: ORG_A.manager!.name });
    // Each movement posts a balanced entry: cash in from cash in transit, paid outs from cash.
    expect(await journal(now.movements[0].id)).toEqual([
      { code: '1000', debit: 2000, credit: 0, sourceType: 'cash_movement' },
      { code: '1020', debit: 0, credit: 2000, sourceType: 'cash_movement' },
    ]);
    expect(await journal(now.movements[1].id)).toEqual([
      { code: '6200', debit: 890, credit: 0, sourceType: 'cash_movement' },
      { code: '1000', debit: 0, credit: 890, sourceType: 'cash_movement' },
    ]);

    // Blind count: a first count of $2 short, then a recount (needs a manager) of $1 short.
    const first = await ok(
      api('POST', `/shifts/${shift.id}/count`, staff, { count: { '1': expected - 200 } }),
    );
    expect(first).toEqual({
      countedMinor: expected - 200,
      expectedMinor: expected,
      differenceMinor: -200,
      needsApproval: false,
    });
    const count = { '1': expected - 100 };
    await fails(
      api('POST', `/shifts/${shift.id}/count`, staff, { count }),
      403,
      'APPROVAL_REQUIRED',
    );
    const counted = await ok(api('POST', `/shifts/${shift.id}/count`, staff, { count, approval }));
    expect(counted).toMatchObject({ differenceMinor: -100, needsApproval: false });
    // Once counted, the shift shows it, and no cash moves until it closes.
    expect(await ok(api('GET', `/shifts/${shift.id}`, staff))).toMatchObject({
      expectedMinor: expected,
      cashSalesMinor: a.totalMinor,
      countedMinor: expected - 100,
      differenceMinor: -100,
      countedByName: `${ORG_A.staffName} (recount approved by ${ORG_A.manager!.name})`,
    });
    expect((await ok(api('GET', `/shifts/${shift.id}/report`, staff))).kind).toBe('X');
    await fails(
      api('POST', `/shifts/${shift.id}/cash`, staff, { kind: 'in', amountMinor: 1, reason: 'x' }),
      409,
      'DRAWER_COUNTED',
    );
    const late = await sentOrder();
    await fails(
      pay(late.id, { method: 'cash', amountMinor: 100, tenderedMinor: 100 }),
      409,
      'DRAWER_COUNTED',
    );
    await ok(pay(late.id, { method: 'card', amountMinor: late.totalMinor }), 201);

    const closed = await ok(api('POST', `/shifts/${shift.id}/close`, staff, {}));
    expect(closed.shift).toMatchObject({
      status: 'closed',
      countedMinor: expected - 100,
      differenceMinor: -100,
      closedByName: ORG_A.staffName,
    });
    // $1 short: debit cash over/short, credit cash on hand. What was counted above the $150 float leaves the drawer.
    const takings = expected - 100 - shift.openingFloatMinor;
    expect(await journal(shift.id)).toEqual([
      { code: '6100', debit: 100, credit: 0, sourceType: 'shift_close' },
      { code: '1000', debit: 0, credit: 100, sourceType: 'shift_close' },
      { code: '1020', debit: takings, credit: 0, sourceType: 'shift_takings' },
      { code: '1000', debit: 0, credit: takings, sourceType: 'shift_takings' },
    ]);
    const z = closed.report;
    expect(z.kind).toBe('Z');
    expect(z.orders).toBe(3);
    expect(z.netSalesMinor).toBe(a.subtotalMinor + afterVoid.subtotalMinor + late.subtotalMinor);
    expect(z.taxMinor).toBe(a.taxMinor + afterVoid.taxMinor + late.taxMinor);
    expect(z.taxes).toEqual([
      { ratePpm: 88_750, taxMinor: a.taxMinor + afterVoid.taxMinor + late.taxMinor },
    ]);
    expect(z.tipsMinor).toBe(500);
    expect(z.payments).toEqual([
      { method: 'cash', count: 1, amountMinor: a.totalMinor, tipMinor: 300 },
      {
        method: 'card',
        count: 2,
        amountMinor: afterVoid.totalMinor + late.totalMinor,
        tipMinor: 200,
      },
    ]);
    expect(z.refunds).toMatchObject({ count: 1, amountMinor: refund.refund.amountMinor });
    expect(z.voids).toMatchObject({ count: 1, amountMinor: voided.grossMinor });
    expect(z.voids.lines[0]).toMatchObject({
      reason: 'Kitchen error',
      approvedByName: ORG_A.manager!.name,
    });

    // A closed shift is final; cash then needs a new drawer.
    await fails(api('POST', `/shifts/${shift.id}/close`, staff, {}), 409, 'SHIFT_CLOSED');
    await fails(api('POST', `/shifts/${shift.id}/count`, staff, { count }), 409, 'SHIFT_CLOSED');
    await fails(
      api('POST', `/shifts/${shift.id}/cash`, owner, { kind: 'in', amountMinor: 1, reason: 'x' }),
      409,
      'SHIFT_CLOSED',
    );
  });

  it('needs a manager to close outside the $5 tolerance', async () => {
    const shift = await openDrawer(10_000);
    const count = { '100': 90 }; // $90: $10 short
    const result = await ok(api('POST', `/shifts/${shift.id}/count`, staff, { count }));
    expect(result).toMatchObject({ differenceMinor: -1000, needsApproval: true });
    await fails(api('POST', `/shifts/${shift.id}/close`, staff, {}), 403, 'APPROVAL_REQUIRED');
    const closed = await ok(api('POST', `/shifts/${shift.id}/close`, staff, { approval }));
    expect(closed.shift).toMatchObject({
      differenceMinor: -1000,
      closeApprovedByName: ORG_A.manager!.name,
    });
  });

  it('posts an over to cash over/short, and nothing when the drawer balances', async () => {
    const over = await openDrawer(10_000);
    await ok(api('POST', `/shifts/${over.id}/count`, staff, { count: { '1': 10_250 } }));
    await ok(api('POST', `/shifts/${over.id}/close`, staff, {}));
    expect(await journal(over.id)).toEqual([
      { code: '1000', debit: 250, credit: 0, sourceType: 'shift_close' },
      { code: '6100', debit: 0, credit: 250, sourceType: 'shift_close' },
      { code: '1020', debit: 250, credit: 0, sourceType: 'shift_takings' },
      { code: '1000', debit: 0, credit: 250, sourceType: 'shift_takings' },
    ]);
    const even = await openDrawer(10_000);
    await ok(api('POST', `/shifts/${even.id}/count`, staff, { count: { '100': 100 } }));
    await ok(api('POST', `/shifts/${even.id}/close`, staff, {}));
    expect(await journal(even.id)).toEqual([]);
  });
});
