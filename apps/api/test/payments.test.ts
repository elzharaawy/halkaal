import { schema } from '@tably/db/pg';
import { computeTax } from '@tably/domain';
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

const gross = (net: number) => computeTax(net, 88_750).grossMinor;
const pay = (orderId: string, body: object, token = staff) =>
  api('POST', `/orders/${orderId}/payments`, token, body);

describe('payments', () => {
  it('takes cash with change, then card for the rest, closes the order and posts the sale', async () => {
    const order = await sentOrder();
    const total = gross(1200) * 2 + gross(500);
    expect(order.totalMinor).toBe(total);
    expect(order.balanceMinor).toBe(total);

    const seat1 = gross(1200);
    const first = await ok(
      pay(order.id, { method: 'cash', amountMinor: seat1, tenderedMinor: 2000, label: 'Seat 1' }),
      201,
    );
    expect(first.payment).toMatchObject({
      method: 'cash',
      amountMinor: seat1,
      tenderedMinor: 2000,
      changeMinor: 2000 - seat1,
      label: 'Seat 1',
      takenByName: expect.any(String),
    });
    expect(first.order).toMatchObject({ status: 'open', paidMinor: seat1 });
    expect(first.order.balanceMinor).toBe(total - seat1);

    // The same part twice, or more than is left, is refused.
    await fails(
      pay(order.id, { method: 'card', amountMinor: 100, label: 'Seat 1' }),
      409,
      'PART_PAID',
    );
    await fails(pay(order.id, { method: 'card', amountMinor: total }), 409, 'MORE_THAN_DUE');

    const last = await ok(
      pay(order.id, { method: 'card', amountMinor: total - seat1, reference: 'A1B2C3' }),
      201,
    );
    expect(last.payment).toMatchObject({ method: 'card', reference: 'A1B2C3', changeMinor: 0 });
    expect(last.order).toMatchObject({ status: 'paid', balanceMinor: 0 });
    expect(last.order.closedAt).not.toBeNull();

    // The table is free again.
    const floor = await ok(api('GET', `/locations/${loc}/floor`, staff));
    expect(floor.tables.find((t: { id: string }) => t.id === tableId).order).toBeNull();

    // One balanced journal entry: cash and card clearing in, sales and sales tax out.
    const { db, pool } = createDb(process.env.DATABASE_URL!);
    try {
      const lines = await withTenant(db, ORG_A.ids.org, (tx) =>
        tx
          .select({
            code: schema.accounts.code,
            debit: schema.journalLines.debitMinor,
            credit: schema.journalLines.creditMinor,
          })
          .from(schema.journalLines)
          .innerJoin(
            schema.journalEntries,
            eq(schema.journalEntries.id, schema.journalLines.entryId),
          )
          .innerJoin(schema.accounts, eq(schema.accounts.id, schema.journalLines.accountId))
          .where(eq(schema.journalEntries.sourceId, order.id)),
      );
      const by = (code: string) => lines.find((l) => l.code === code);
      expect(by('1000')).toMatchObject({ debit: seat1, credit: 0 });
      expect(by('1010')).toMatchObject({ debit: total - seat1, credit: 0 });
      expect(by('4000')).toMatchObject({ credit: 2900 });
      expect(by('2100')).toMatchObject({ credit: total - 2900 });
    } finally {
      await pool.end();
    }

    await fails(pay(order.id, { method: 'card', amountMinor: 1 }), 409, 'ORDER_CLOSED');
  });

  it('checks cash, card references, unsent items and what may change after a payment', async () => {
    let order = await ok(
      api('POST', '/orders', staff, { locationId: loc, type: 'takeaway', covers: 1 }),
      201,
    );
    order = await ok(
      api('POST', `/orders/${order.id}/lines`, staff, { menuItemId: items.burger, course: 1 }),
      201,
    );
    await fails(pay(order.id, { method: 'card', amountMinor: 100 }), 409, 'UNSENT_ITEMS');
    order = (await ok(api('POST', `/orders/${order.id}/send`, staff, { version: order.version })))
      .order;

    await fails(
      pay(order.id, { method: 'cash', amountMinor: 1000, tenderedMinor: 900 }),
      400,
      'NOT_ENOUGH_CASH',
    );
    // Something that looks like a card number is not an approval code.
    await fails(
      pay(order.id, { method: 'card', amountMinor: 100, reference: '4111 1111 1111 1111' }),
      400,
    );
    await fails(pay(order.id, { method: 'card', amountMinor: 0 }), 400);

    const part = await ok(pay(order.id, { method: 'card', amountMinor: 500 }), 201);
    // Voiding the burger would leave the bill below the $5.00 already paid.
    const line = part.order.lines[0];
    await fails(
      api('DELETE', `/orders/${order.id}/lines/${line.id}?reason=mistake`, owner),
      409,
      'BELOW_PAID',
    );
    await fails(
      api('POST', `/orders/${order.id}/cancel`, owner, { version: part.order.version }),
      409,
      'HAS_PAYMENTS',
    );
  });

  it('gives a receipt in dollars with tax shown, to the right organisation only', async () => {
    const order = await sentOrder();
    await ok(
      pay(order.id, { method: 'cash', amountMinor: order.totalMinor, tenderedMinor: 5000 }),
      201,
    );
    const receipt = await ok(api('GET', `/orders/${order.id}/receipt`, staff));
    expect(receipt).toMatchObject({
      orderNumber: order.orderNumber,
      tableName: '12',
      subtotalMinor: 2900,
      taxes: [{ ratePpm: 88_750, taxMinor: order.taxMinor }],
      totalMinor: order.totalMinor,
      paidMinor: order.totalMinor,
      balanceMinor: 0,
    });
    expect(receipt.lines.map((l: { name: string }) => l.name)).toEqual([
      'Burger',
      'Burger',
      'Beer',
    ]);
    expect(receipt.payments[0]).toMatchObject({ method: 'cash', tenderedMinor: 5000 });

    const other = await loginAs(ctx.app, ORG_B.ownerEmail);
    await fails(api('GET', `/orders/${order.id}/receipt`, other), 404);
  });

  it('keeps tips out of sales: tips payable in the ledger, on the receipt', async () => {
    const order = await sentOrder();
    const half = Math.floor(order.totalMinor / 2);
    // Cash must cover the amount and the tip.
    await fails(
      pay(order.id, { method: 'cash', amountMinor: half, tipMinor: 300, tenderedMinor: half }),
      400,
      'NOT_ENOUGH_CASH',
    );
    const cash = await ok(
      pay(order.id, { method: 'cash', amountMinor: half, tipMinor: 300, tenderedMinor: 5000 }),
      201,
    );
    expect(cash.payment).toMatchObject({ tipMinor: 300, changeMinor: 5000 - half - 300 });
    // A tip never pays the bill: the balance only drops by the amount.
    expect(cash.order.balanceMinor).toBe(order.totalMinor - half);
    const card = await ok(
      pay(order.id, { method: 'card', amountMinor: order.totalMinor - half, tipMinor: 450 }),
      201,
    );
    expect(card.order).toMatchObject({ status: 'paid', tipsMinor: 750 });

    const { db, pool } = createDb(process.env.DATABASE_URL!);
    try {
      const lines = await withTenant(db, ORG_A.ids.org, (tx) =>
        tx
          .select({
            code: schema.accounts.code,
            debit: schema.journalLines.debitMinor,
            credit: schema.journalLines.creditMinor,
          })
          .from(schema.journalLines)
          .innerJoin(
            schema.journalEntries,
            eq(schema.journalEntries.id, schema.journalLines.entryId),
          )
          .innerJoin(schema.accounts, eq(schema.accounts.id, schema.journalLines.accountId))
          .where(eq(schema.journalEntries.sourceId, order.id)),
      );
      const by = (code: string) => lines.find((l) => l.code === code);
      expect(by('1000')?.debit).toBe(half + 300);
      expect(by('1010')?.debit).toBe(order.totalMinor - half + 450);
      expect(by('2200')?.credit).toBe(750);
      expect(by('4000')?.credit).toBe(order.subtotalMinor);
    } finally {
      await pool.end();
    }

    const receipt = await ok(api('GET', `/orders/${order.id}/receipt`, staff));
    expect(receipt).toMatchObject({ tipsMinor: 750, totalMinor: order.totalMinor });
    expect(receipt.payments.map((p: { tipMinor: number }) => p.tipMinor)).toEqual([300, 450]);
  });

  it('never lets the app change or delete a payment', async () => {
    const order = await sentOrder();
    await ok(pay(order.id, { method: 'card', amountMinor: 100 }), 201);
    const { db, pool } = createDb(process.env.DATABASE_URL!);
    try {
      await expectPgError(
        withTenant(db, ORG_A.ids.org, (tx) =>
          tx
            .update(schema.payments)
            .set({ amountMinor: 1 })
            .where(sql`true`),
        ),
        /permission denied/,
      );
      await expectPgError(
        withTenant(db, ORG_A.ids.org, (tx) => tx.delete(schema.payments).where(sql`true`)),
        /permission denied/,
      );
    } finally {
      await pool.end();
    }
  });
});
