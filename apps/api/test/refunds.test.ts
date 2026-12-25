import { schema } from '@tably/db/pg';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, withTenant } from '../src/db';
import {
  bearer,
  createTestApp,
  expectPgError,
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
  // Cash needs an open drawer.
  await ok(api('POST', `/locations/${loc}/shifts`, owner, { openingFloatMinor: 10_000 }), 201);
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

const manager = ORG_A.manager!.membershipId;
const staffMember = ORG_A.ids.staffMembership;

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
        .where(eq(schema.journalEntries.sourceId, sourceId)),
    );
  } finally {
    await pool.end();
  }
}

describe('voids with manager approval', () => {
  it('lists who can approve on the terminal', async () => {
    const res = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/terminal/staff',
      headers: { 'x-device-token': ORG_A.deviceToken },
    });
    const staffList = res.json().staff as { membershipId: string; canApprove: boolean }[];
    expect(staffList.find((s) => s.membershipId === manager)?.canApprove).toBe(true);
    expect(staffList.find((s) => s.membershipId === staffMember)?.canApprove).toBe(false);
  });

  it('needs a reason and a manager PIN, and records who voided and who approved', async () => {
    const order = await sentOrder();
    const line = order.lines[0];
    const url = `/orders/${order.id}/lines/${line.id}/void`;
    await fails(api('POST', url, staff, {}), 400);
    await fails(api('POST', url, staff, { reason: 'Kitchen error' }), 403, 'APPROVAL_REQUIRED');
    await fails(
      api('POST', url, staff, {
        reason: 'Kitchen error',
        approval: { membershipId: manager, pin: '0000' },
      }),
      403,
      'INVALID_PIN',
    );
    // Staff cannot approve their own (or anyone's) void.
    await fails(
      api('POST', url, staff, {
        reason: 'Kitchen error',
        approval: { membershipId: staffMember, pin: STAFF_PIN },
      }),
      403,
      'NOT_AN_APPROVER',
    );
    const voided = await ok(
      api('POST', url, staff, {
        reason: 'Kitchen error',
        approval: { membershipId: manager, pin: MANAGER_PIN },
      }),
    );
    expect(voided.lines[0]).toMatchObject({
      status: 'void',
      voidReason: 'Kitchen error',
      voidApprovedByName: ORG_A.manager!.name,
      voidedByName: ORG_A.staffName,
    });
    expect(voided.totalMinor).toBe(order.totalMinor - line.grossMinor);
    await fails(api('POST', url, owner, { reason: 'Again' }), 409, 'LINE_VOID');
  });
});

describe('refunds', () => {
  async function paidOrder(tipMinor = 0) {
    const order = await sentOrder();
    const res = await ok(
      pay(order.id, {
        method: 'cash',
        amountMinor: order.totalMinor,
        tipMinor,
        tenderedMinor: order.totalMinor + tipMinor,
      }),
      201,
    );
    return res.order;
  }
  const approval = { membershipId: manager, pin: MANAGER_PIN };

  it('refunds one item to cash with a reversing payment and ledger entry', async () => {
    const order = await paidOrder();
    const burger = order.lines[0];
    await fails(
      api('POST', `/orders/${order.id}/refunds`, staff, {
        method: 'cash',
        reason: 'Overcharged',
        lines: [{ lineId: burger.id, quantity: 1 }],
      }),
      403,
      'APPROVAL_REQUIRED',
    );
    const res = await ok(
      api('POST', `/orders/${order.id}/refunds`, staff, {
        method: 'cash',
        reason: 'Overcharged',
        lines: [{ lineId: burger.id, quantity: 1 }],
        approval,
      }),
      201,
    );
    expect(res.refund).toMatchObject({
      kind: 'refund',
      method: 'cash',
      amountMinor: burger.grossMinor,
      reason: 'Overcharged',
      approvedByName: ORG_A.manager!.name,
    });
    expect(res.order).toMatchObject({ status: 'paid', refundedMinor: burger.grossMinor });
    expect(res.order.lines[0].refundedQuantity).toBe(1);
    // The payment itself is untouched: refunds are new rows.
    expect(res.order.paidMinor).toBe(order.totalMinor);

    const lines = await journal(res.refund.id);
    const by = (code: string) => lines.find((l) => l.code === code)!;
    expect(lines[0]?.sourceType).toBe('refund');
    expect(by('4000')).toMatchObject({ debit: burger.netMinor, credit: 0 });
    expect(by('2100')).toMatchObject({ debit: burger.taxMinor, credit: 0 });
    expect(by('1000')).toMatchObject({ debit: 0, credit: burger.grossMinor });

    await fails(
      api('POST', `/orders/${order.id}/refunds`, owner, {
        method: 'cash',
        reason: 'Again',
        lines: [{ lineId: burger.id, quantity: 1 }],
      }),
      409,
      'ALREADY_REFUNDED',
    );
  });

  it('refunds the rest in full to card, tips included, never more than was paid', async () => {
    const order = await paidOrder(400);
    const first = order.lines[0];
    const part = await ok(
      api('POST', `/orders/${order.id}/refunds`, owner, {
        method: 'card',
        reason: 'Customer complaint',
        lines: [{ lineId: first.id, quantity: 1 }],
      }),
      201,
    );
    // Tips only come back with a full refund.
    await fails(
      api('POST', `/orders/${order.id}/refunds`, owner, {
        method: 'card',
        reason: 'x',
        lines: [{ lineId: order.lines[1].id, quantity: 1 }],
        includeTips: true,
      }),
      400,
      'TIPS_FULL_REFUND_ONLY',
    );
    const rest = await ok(
      api('POST', `/orders/${order.id}/refunds`, owner, {
        method: 'card',
        reason: 'Customer complaint',
        reference: 'R12345',
        includeTips: true,
      }),
      201,
    );
    expect(rest.refund).toMatchObject({ tipMinor: 400, reference: 'R12345', label: 'Full refund' });
    expect(rest.order.refundedMinor).toBe(order.totalMinor);
    expect(rest.order.refundedTipsMinor).toBe(400);
    expect(part.refund.amountMinor + rest.refund.amountMinor).toBe(order.totalMinor);
    const lines = await journal(rest.refund.id);
    expect(lines.find((l) => l.code === '2200')).toMatchObject({ debit: 400 });
    expect(lines.find((l) => l.code === '1010')).toMatchObject({
      credit: rest.refund.amountMinor + 400,
    });

    await fails(
      api('POST', `/orders/${order.id}/refunds`, owner, { method: 'cash', reason: 'x' }),
      409,
      'NOTHING_TO_REFUND',
    );
    // A refund to card never takes a card number.
    await fails(
      api('POST', `/orders/${order.id}/refunds`, owner, {
        method: 'card',
        reason: 'x',
        reference: '4111 1111 1111 1111',
      }),
      400,
    );
  });

  it('only refunds paid bills, lists closed bills, and keeps refund lines immutable', async () => {
    const open = await sentOrder();
    await fails(
      api('POST', `/orders/${open.id}/refunds`, owner, { method: 'cash', reason: 'x' }),
      409,
      'NOT_PAID',
    );
    await ok(pay(open.id, { method: 'card', amountMinor: open.totalMinor }), 201);
    const closed = await ok(api('GET', `/locations/${loc}/orders`, staff));
    expect(closed.orders.map((o: { id: string }) => o.id)).toEqual([open.id]);

    await ok(
      api('POST', `/orders/${open.id}/refunds`, owner, { method: 'card', reason: 'Charged twice' }),
      201,
    );
    const { db, pool } = createDb(process.env.DATABASE_URL!);
    try {
      await expectPgError(
        withTenant(db, ORG_A.ids.org, (tx) =>
          tx
            .update(schema.refundLines)
            .set({ quantity: 9 })
            .where(sql`true`),
        ),
        /permission denied/,
      );
    } finally {
      await pool.end();
    }
  });
});
