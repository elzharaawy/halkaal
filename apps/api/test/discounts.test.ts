import { schema } from '@tably/db/pg';
import type { Discount, DiscountsReport, Order, OrderAudit, OrderDetails } from '@tably/domain';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../src/db';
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

// Staff discounts: HQ's list and limit, giving one on the terminal, tax, refunds, the books, reports and the audit inbox.

let ctx: Awaited<ReturnType<typeof createTestApp>>;
const owners = createDb(process.env.DATABASE_OWNER_URL!);
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
  await owners.pool.end();
});

const biz = ORG_A.ids.business;
const loc = ORG_A.ids.location;
const approval = { membershipId: ORG_A.manager!.membershipId, pin: MANAGER_PIN };
let owner: string;
let staff: string;
let burger: string;
let beer: string;
let regular: Discount;
let half: Discount;

const api = (
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
  url: string,
  token: string,
  body?: unknown,
) =>
  ctx.app.inject({ method, url: `/api/v1${url}`, headers: bearer(token), payload: body as never });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function ok<T = any>(res: ReturnType<typeof api>, status = 200): Promise<T> {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
}
async function fails(res: ReturnType<typeof api>, status: number, code: string) {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  expect(r.json().error.code).toBe(code);
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const hq = <T = any>(url: string, body: unknown) => ok<T>(api('POST', url, owner, body), 201);

async function pin(membershipId: string, code: string) {
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId, pin: code },
  });
  return res.json().accessToken as string;
}

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const tax = await hq(`/businesses/${biz}/tax-categories`, { name: 'Sales tax', ratePpm: 88_750 });
  const food = await hq(`/businesses/${biz}/menu-categories`, { name: 'Food' });
  const bar = await hq(`/businesses/${biz}/menu-categories`, { name: 'Beer', isAlcohol: true });
  const item = async (name: string, basePriceMinor: number, categoryId: string) =>
    (
      await hq(`/businesses/${biz}/menu-items`, {
        categoryId,
        taxCategoryId: tax.id,
        name,
        basePriceMinor,
      })
    ).id as string;
  burger = await item('Burger', 1_200, food.id);
  beer = await item('Beer', 500, bar.id);
  const list = `/businesses/${biz}/discounts`;
  regular = await hq(list, { name: 'Regular guest', kind: 'percent', value: 100_000 });
  half = await hq(list, { name: 'Staff meal', kind: 'percent', value: 500_000 });
  staff = await pin(ORG_A.ids.staffMembership!, STAFF_PIN);
});

/** Two burgers and a beer, sent: $29.00 before tax. */
async function sentOrder(): Promise<Order> {
  let o = await ok<Order>(
    api('POST', '/orders', staff, { locationId: loc, type: 'takeaway', covers: 1 }),
    201,
  );
  for (const l of [
    { menuItemId: burger, quantity: 2 },
    { menuItemId: beer, quantity: 1 },
  ])
    o = await ok(api('POST', `/orders/${o.id}/lines`, staff, { course: 1, ...l }), 201);
  return (await ok(api('POST', `/orders/${o.id}/send`, staff, {}))).order;
}
const give = (o: Order, body: object, token = staff) =>
  api('POST', `/orders/${o.id}/discount`, token, body);
const from = (d: Discount) => ({ discountId: d.id, kind: d.kind, value: d.value });
const pay = async (o: Order, amountMinor: number) =>
  ok<{ order: Order }>(
    api('POST', `/orders/${o.id}/payments`, staff, { method: 'card', amountMinor }),
    201,
  );

/** [account, debit - credit] of everything with this source. */
async function posted(sourceType: string, sourceId: string) {
  const rows = await owners.db
    .select({
      code: schema.accounts.code,
      net: sql<string>`sum(${schema.journalLines.debitMinor} - ${schema.journalLines.creditMinor})`,
    })
    .from(schema.journalLines)
    .innerJoin(schema.journalEntries, eq(schema.journalEntries.id, schema.journalLines.entryId))
    .innerJoin(schema.accounts, eq(schema.accounts.id, schema.journalLines.accountId))
    .where(
      and(
        eq(schema.journalEntries.sourceType, sourceType),
        eq(schema.journalEntries.sourceId, sourceId),
      ),
    )
    .groupBy(schema.accounts.code)
    .orderBy(schema.accounts.code);
  return rows.map((r) => [r.code, Number(r.net)]);
}
const report = (day: string, token = owner) =>
  ok<DiscountsReport>(
    api('GET', `/businesses/${biz}/discounts-given?from=${day}&to=${day}`, token),
  );

describe('the list in HQ', () => {
  it('is kept by those who manage the menu, and goes to the till with the staff limit', async () => {
    const url = `/businesses/${biz}/discounts`;
    await fails(
      api('POST', url, owner, { name: 'All', kind: 'percent', value: 1_000_000 }),
      400,
      'VALIDATION_ERROR',
    );
    await fails(
      api('POST', url, owner, { name: 'Regular guest', kind: 'amount', value: 200 }),
      409,
      'DUPLICATE_NAME',
    );
    await fails(api('GET', url, staff), 403, 'FORBIDDEN');
    const other = await loginAs(ctx.app, ORG_B.ownerEmail);
    expect((await api('PUT', `/discounts/${regular.id}`, other, { ...regular })).statusCode).toBe(
      404,
    );
    await ok(
      api('PUT', `/discounts/${half.id}`, owner, {
        name: half.name,
        kind: half.kind,
        value: half.value,
        includesAlcohol: false,
        isActive: false,
      }),
    );
    await ok(
      api('PUT', `/businesses/${biz}/discount-limit`, owner, { ppm: 150_000, maxMinor: 500 }),
    );
    const menu = await ok(api('GET', `/locations/${loc}/menu`, staff));
    expect(menu.discounts).toEqual({
      list: [
        {
          id: regular.id,
          name: 'Regular guest',
          kind: 'percent',
          value: 100_000,
          includesAlcohol: false,
        },
      ],
      limit: { ppm: 150_000, maxMinor: 500 },
    });
    // An ended one is not given any more.
    await fails(
      give(await sentOrder(), { ...from(half), reason: 'x', approval }),
      409,
      'DISCOUNT_CHANGED',
    );
  });
});

describe('giving a discount', () => {
  it('comes off before tax, leaves alcohol out, and is a line of its own in the books', async () => {
    const o = await sentOrder();
    const after = await ok<Order>(give(o, from(regular)));
    // 10% of the two burgers only: 2.40 off 29.00.
    expect(after).toMatchObject({ subtotalMinor: 2_660, discountMinor: 240, status: 'open' });
    expect(after.discount).toMatchObject({ name: 'Regular guest', approvedByName: null });
    const { order } = await pay(o, after.balanceMinor);
    expect(order.status).toBe('paid');
    expect(await posted('order', o.id)).toEqual([
      ['1010', after.totalMinor],
      ['2100', -after.taxMinor],
      ['4000', -2_900],
      ['4900', 240],
    ]);

    const receipt = await ok(api('GET', `/orders/${o.id}/receipt`, staff));
    expect(receipt).toMatchObject({
      subtotalMinor: 2_900,
      discounts: [{ label: 'Regular guest 10%', amountMinor: 240 }],
      totalMinor: after.totalMinor,
    });
    const sales = await ok(
      api('GET', `/businesses/${biz}/sales-summary?from=${o.tradingDay}&to=${o.tradingDay}`, owner),
    );
    expect(sales).toMatchObject({
      matchesLedger: true,
      current: { netMinor: 2_660, totals: { discountsMinor: 240 } },
    });

    // One burger back: what was paid for it, and its share of the discount.
    const line = order.lines.find((l) => l.name === 'Burger')!;
    const { refund } = await ok(
      api('POST', `/orders/${o.id}/refunds`, staff, {
        method: 'card',
        reason: 'Cold',
        approval,
        lines: [{ lineId: line.id, quantity: 1 }],
      }),
      201,
    );
    expect(refund.amountMinor).toBe(1_080 + 96);
    expect(await posted('refund', refund.id)).toEqual([
      ['1010', -1_176],
      ['2100', 96],
      ['4000', 1_200],
      ['4900', -120],
    ]);
    const rest = await ok(
      api('POST', `/orders/${o.id}/refunds`, staff, { method: 'card', reason: 'Cold', approval }),
      201,
    );
    expect(rest.order.refundedMinor).toBe(after.totalMinor);
    expect(await report(o.tradingDay)).toMatchObject({
      givenMinor: 240,
      refundedMinor: 240,
      amountMinor: 0,
      ledgerMinor: 0,
    });
  });

  it('asks for a manager and a reason above the limit, and lists it by who gave and approved it', async () => {
    const o = await sentOrder();
    const line = o.lines.find((l) => l.name === 'Burger')!;
    const wanted = { ...from(half), lineId: line.id };
    await fails(give(o, wanted), 403, 'APPROVAL_REQUIRED');
    await fails(
      give(o, { ...wanted, reason: 'x', approval: { ...approval, pin: '0000' } }),
      403,
      'INVALID_PIN',
    );
    await fails(give(o, { ...wanted, approval }), 400, 'REASON_REQUIRED');
    const typed = { discountId: null, kind: 'amount', value: 100 };
    await fails(give(o, typed), 403, 'APPROVAL_REQUIRED');
    await fails(give(o, { ...from(regular), value: 200_000 }), 409, 'DISCOUNT_CHANGED');
    const one = await ok<Order>(give(o, { ...wanted, reason: 'Food was cold', approval }));
    expect(one).toMatchObject({ discountMinor: 1_200, subtotalMinor: 1_700 });

    // And a dollar by hand on the bill, by the manager, after the bill was asked for.
    await ok(api('PATCH', `/orders/${o.id}`, staff, { billRequested: true }));
    const email = 'max.manager@alpha.test';
    const password = 'member-password-1';
    await hq('/staff', { displayName: 'Max Manager', roleKey: 'manager', email, password });
    const manager = await loginAs(ctx.app, email, password);
    const both = await ok<Order>(give(o, { ...typed, reason: 'Long wait' }, manager));
    expect(both).toMatchObject({ discountMinor: 1_300, subtotalMinor: 1_600 });

    const r0 = await ok<OrderAudit>(
      api('GET', `/businesses/${biz}/order-audit?kind=discount`, owner),
    );
    expect(r0.waiting.discount).toBe(2);
    expect(r0.rows.map((r) => [r.what, r.amountMinor, r.reason])).toEqual([
      ['Discount · after the bill was asked for', 100, 'Long wait'],
      ['Staff meal 50% on Burger', 1_200, 'Food was cold'],
    ]);
    const signOff = (token: string, i: number) =>
      api('POST', `/businesses/${biz}/order-audit/sign-offs`, token, {
        items: [{ kind: 'discount', id: r0.rows[i]!.id }],
        note: null,
      });
    await fails(signOff(manager, 0), 403, 'OWN_ACTION');
    await ok(signOff(owner, 0));

    await pay(o, both.balanceMinor);
    const r = await report(o.tradingDay);
    expect(r).toMatchObject({
      amountMinor: 1_300,
      ledgerMinor: 1_300,
      bills: 1,
      afterBill: 1,
      byDiscount: [
        { name: 'Staff meal 50%', amountMinor: 1_200 },
        { name: 'Discount', amountMinor: 100 },
      ],
      byStaff: [{ amountMinor: 1_200 }, { amountMinor: 100 }],
      byApprover: [{ amountMinor: 1_200 }],
    });
    expect(r.byItem.reduce((n, x) => n + x.amountMinor, 0)).toBe(1_300);

    const details = await ok<OrderDetails>(api('GET', `/orders/${o.id}/details`, owner));
    expect(details).toMatchObject({
      subtotalMinor: 2_900,
      discounts: [
        { item: 'Burger', amountMinor: 1_200 },
        { item: null, amountMinor: 100 },
      ],
    });
    expect(details.timeline.filter((e) => e.kind === 'discount')).toHaveLength(2);
  });

  it('is taken off again until someone pays, and never brings the bill below what was paid', async () => {
    const o = await sentOrder();
    await ok(give(o, from(regular)));
    const plain = await ok<Order>(api('POST', `/orders/${o.id}/discount/remove`, staff, {}));
    expect(plain).toMatchObject({ discountMinor: 0, subtotalMinor: 2_900 });
    await fails(api('POST', `/orders/${o.id}/discount/remove`, staff, {}), 409, 'NO_DISCOUNT');
    await pay(o, 3_000);
    await fails(give(o, from(regular)), 409, 'HAS_PAYMENTS');
    const line = plain.lines.find((l) => l.name === 'Burger')!;
    await fails(
      give(o, { ...from(half), lineId: line.id, reason: 'x', approval }),
      409,
      'BELOW_PAID',
    );
  });

  it('shows on the X report', async () => {
    const shift = await ok(
      api('POST', `/locations/${loc}/shifts`, staff, { openingFloatMinor: 0 }),
      201,
    );
    const o = await sentOrder();
    const after = await ok<Order>(give(o, from(regular)));
    await pay(o, after.balanceMinor);
    const x = await ok(api('GET', `/shifts/${shift.id}/report`, owner));
    expect(x).toMatchObject({
      netSalesMinor: 2_660,
      discounts: [{ name: 'Regular guest 10%', item: null, amountMinor: 240 }],
    });
  });
});
