import { schema } from '@tably/db/pg';
import {
  addDays,
  newId,
  type CustomerDetail,
  type Customers,
  type GuestCredit,
  type Order,
} from '@tably/domain';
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

// Customers and guest credit: who may see and change them, putting a bill on an account, holds, payments, write-offs, the books.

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
let manager: string;
let dana: string;

const api = (
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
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
  staff = await pin(ORG_A.ids.staffMembership!, STAFF_PIN);
  manager = await pin(ORG_A.manager!.membershipId, MANAGER_PIN);
  dana = await customer('Dana Whitfield', { phone: '(212) 555-0142', email: 'Dana@Example.com' });
  await ok(api('PUT', `/customers/${dana}/credit`, owner, { limitMinor: 10_000, dueDays: 30 }));
});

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

/** A manager of the whole business, signed in to HQ. */
async function hqManager() {
  const email = 'max@example.com';
  const password = 'a-long-password-1';
  await hq('/staff', { displayName: 'Max Manager', roleKey: 'manager', email, password });
  return loginAs(ctx.app, email, password);
}

const customer = async (name: string, more: object = {}, token = owner) =>
  (
    await ok(
      api('POST', `/businesses/${biz}/customers`, token, { name, consent: true, ...more }),
      201,
    )
  ).id as string;
const detail = (id = dana) => ok<CustomerDetail>(api('GET', `/customers/${id}`, owner));
const credit = (filter = 'all') =>
  ok<GuestCredit>(api('GET', `/businesses/${biz}/guest-credit?filter=${filter}`, owner));

/** Two burgers, sent: $24.00 and $2.13 tax. */
const DUE = 2_613;
async function sentOrder(): Promise<Order> {
  const o = await ok<Order>(
    api('POST', '/orders', staff, { locationId: loc, type: 'takeaway', covers: 1 }),
    201,
  );
  await ok(
    api('POST', `/orders/${o.id}/lines`, staff, { menuItemId: burger, quantity: 2, course: 1 }),
    201,
  );
  return (await ok(api('POST', `/orders/${o.id}/send`, staff, {}))).order;
}
const charge = (o: Order, extra: object = {}, token = staff) =>
  api('POST', `/orders/${o.id}/payments`, token, {
    method: 'account',
    customerId: dana,
    amountMinor: DUE,
    ...extra,
  });
const payment = (amountMinor: number, extra: object = {}, token = owner) =>
  api('POST', `/customers/${dana}/credit/payments`, token, {
    id: newId(),
    amountMinor,
    paidOn: today,
    method: 'bank',
    locationId: loc,
    ...extra,
  });
let today: string;
beforeEach(async () => {
  today = (await detail()).locations[0]!.today;
});

/** Pretend the bills on accounts fell due earlier: nothing in Tably can change that day. */
const late = (days: number) =>
  owners.db.transaction(async (tx) => {
    await tx.execute(sql`alter table payments disable trigger user`);
    await tx.execute(
      sql`update payments set due_on = ${addDays(today, -days)} where method = 'account'`,
    );
    await tx.execute(sql`alter table payments enable trigger user`);
  });

describe('customers', () => {
  it('are kept only with their agreement, once each, and counted by the bills under their name', async () => {
    const url = `/businesses/${biz}/customers`;
    await fails(api('POST', url, owner, { name: 'No consent' }), 400, 'VALIDATION_ERROR');
    await fails(
      api('POST', url, owner, { name: 'Again', phone: '212 555 0142', consent: true }),
      409,
      'CUSTOMER_EXISTS',
    );
    await fails(api('GET', url, staff), 403, 'FORBIDDEN');

    const o = await sentOrder();
    const named = await ok<Order>(api('PATCH', `/orders/${o.id}`, staff, { customerId: dana }));
    expect(named).toMatchObject({ customerId: dana, customerName: 'Dana Whitfield' });
    await ok(
      api('POST', `/orders/${o.id}/payments`, staff, { method: 'card', amountMinor: DUE }),
      201,
    );
    const list = await ok<Customers>(api('GET', `${url}?q=dana`, owner));
    expect(list.rows).toMatchObject([
      { name: 'Dana Whitfield', email: 'dana@example.com', visits: 1, spentMinor: 2_400 },
    ]);
    expect(list.tiles).toMatchObject({ customers: 1, addedThisMonth: 1, recent: 1, offersOk: 0 });
    expect(await detail()).toMatchObject({
      bills: [{ orderNumber: o.orderNumber, totalMinor: DUE, paidWith: ['Card'] }],
      favorites: [{ name: 'Burger', quantity: 2, bills: 1 }],
    });
  });

  it('show the till a name and the end of the phone, never more', async () => {
    const till = await ok(api('GET', `/locations/${loc}/customers?q=whit`, staff));
    expect(till).toEqual({
      customers: [
        {
          id: dana,
          name: 'Dana Whitfield',
          isCompany: false,
          phoneEnd: '0142',
          credit: { owedMinor: 0, limitMinor: 10_000, hold: null, mayBeOld: false },
        },
      ],
    });
    // An e-mail is not confirmed to the till either.
    expect(await ok(api('GET', `/locations/${loc}/customers?q=example`, staff))).toEqual({
      customers: [],
    });
  });

  it('are deleted when they ask, once nothing is owed; their bills stay', async () => {
    const o = await sentOrder();
    await ok(charge(o), 201);
    await fails(api('DELETE', `/customers/${dana}`, owner), 409, 'STILL_OWED');
    await ok(payment(DUE), 201);
    await ok(api('DELETE', `/customers/${dana}`, owner));
    await fails(api('GET', `/customers/${dana}`, owner), 404, 'NOT_FOUND');
    const [row] = await owners.db
      .select()
      .from(schema.customers)
      .where(eq(schema.customers.id, dana));
    expect(row).toMatchObject({ name: 'Deleted customer', phone: null, email: null, note: null });
    const kept = await ok<Order>(api('GET', `/orders/${o.id}`, staff));
    expect(kept).toMatchObject({ status: 'paid', paidMinor: DUE });
    expect(JSON.stringify(kept)).not.toContain('Whitfield');
    expect((await credit()).matchesBooks).toBe(true);
  });

  it('belong to one organisation', async () => {
    const other = await loginAs(ctx.app, ORG_B.ownerEmail);
    await fails(api('GET', `/customers/${dana}`, other), 404, 'NOT_FOUND');
    await fails(
      api('POST', `/customers/${dana}/credit/payments`, other, {
        id: newId(),
        amountMinor: 1,
        paidOn: today,
        method: 'bank',
        locationId: ORG_B.ids.location,
      }),
      404,
      'NOT_FOUND',
    );
  });
});

describe('a bill on guest credit', () => {
  it('closes the bill and posts the sale with what is owed instead of money', async () => {
    const o = await sentOrder();
    await fails(charge(o, { tipMinor: 100 }), 400, 'VALIDATION_ERROR');
    const paid = await ok<{ order: Order }>(charge(o), 201);
    expect(paid.order).toMatchObject({
      status: 'paid',
      customerId: dana,
      payments: [{ method: 'account', customerName: 'Dana Whitfield', approvedByName: null }],
    });
    expect(await posted('order', o.id)).toEqual([
      ['1050', DUE],
      ['2100', -213],
      ['4000', -2_400],
    ]);
    const d = await detail();
    expect(d.credit).toMatchObject({ owedMinor: DUE, hold: null, overLimit: false });
    expect(d.account!.bills).toMatchObject([
      { orderId: o.id, dueOn: addDays(today, 30), leftMinor: DUE, daysLate: 0 },
    ]);
    // The reports count it like any sale, with its own method.
    const payments = await ok(
      api('GET', `/businesses/${biz}/payments?from=${o.tradingDay}&to=${o.tradingDay}`, owner),
    );
    expect(payments).toMatchObject({ matchesSales: true });
    expect(payments.totals.at(-1)).toMatchObject({ method: 'account', amountMinor: DUE });
  });

  it('over the limit, or on hold, needs a manager everywhere', async () => {
    await ok(api('PUT', `/customers/${dana}/credit`, owner, { limitMinor: DUE, dueDays: 30 }));
    await ok(charge(await sentOrder()), 201);
    const second = await sentOrder();
    await fails(charge(second), 403, 'APPROVAL_REQUIRED');
    await fails(charge(second, { approval: { ...approval, pin: '0000' } }), 403, 'INVALID_PIN');
    const let1 = await ok<{ payment: { approvedByName: string } }>(
      charge(second, { approval }),
      201,
    );
    expect(let1.payment.approvedByName).toBe(ORG_A.manager!.name);
    expect((await credit('over')).rows).toMatchObject([{ customerId: dana, overLimit: true }]);
    expect(await ok(api('GET', '/me/nav-counts', owner))).toMatchObject({ creditOverLimit: 1 });

    // Room again, but on hold by hand.
    await ok(api('PUT', `/customers/${dana}/credit`, owner, { limitMinor: 100_000, dueDays: 30 }));
    await ok(api('POST', `/customers/${dana}/credit/hold`, owner, { reason: 'Moved away' }));
    const third = await sentOrder();
    await fails(charge(third), 403, 'APPROVAL_REQUIRED');
    // A manager who is signed in needs no second PIN.
    await ok(charge(third, {}, manager), 201);
    await ok(api('POST', `/customers/${dana}/credit/hold`, owner, { reason: null }));
    await ok(charge(await sentOrder()), 201);
  });

  it('goes on hold by itself when a bill is 30 days late, or as the settings say', async () => {
    await ok(charge(await sentOrder()), 201);
    await late(29);
    expect((await detail()).credit).toMatchObject({ hold: null });
    expect((await credit('late')).rows).toMatchObject([{ lateMinor: DUE, veryLateMinor: 0 }]);
    await late(30);
    expect((await detail()).credit).toMatchObject({ hold: 'late' });
    const next = await sentOrder();
    await fails(charge(next), 403, 'APPROVAL_REQUIRED');

    const url = `/businesses/${biz}/guest-credit/settings`;
    await ok(api('PUT', url, owner, { limitMinor: 20_000, dueDays: 30, holdDays: null }));
    expect((await detail()).credit).toMatchObject({ hold: null });
    await ok(api('PUT', url, owner, { limitMinor: 20_000, dueDays: 30, holdDays: 10 }));
    expect((await detail()).credit).toMatchObject({ hold: 'late' });
    // Paid: the hold ends by itself.
    await ok(payment(DUE), 201);
    expect((await detail()).credit).toMatchObject({ hold: null, owedMinor: 0 });
    await ok(charge(next), 201);
  });

  it('without an account is refused, and two at once cannot slip past the limit together', async () => {
    const mei = await customer('Mei Tanaka');
    await fails(charge(await sentOrder(), { customerId: mei }), 409, 'NO_CREDIT_ACCOUNT');
    await ok(api('PUT', `/customers/${dana}/credit`, owner, { limitMinor: 3_000, dueDays: 30 }));
    const [a, b] = [await sentOrder(), await sentOrder()];
    const codes = (await Promise.all([charge(a), charge(b)])).map((r) => r.statusCode).sort();
    expect(codes).toEqual([201, 403]);
  });

  it('is given back to the account, never in cash that was not paid', async () => {
    const o = await sentOrder();
    await ok(charge(o), 201);
    const refund = { reason: 'Cold', approval };
    await fails(
      api('POST', `/orders/${o.id}/refunds`, staff, { method: 'card', ...refund }),
      409,
      'REFUND_TO_ACCOUNT',
    );
    const back = await ok<{ refund: { id: string } }>(
      api('POST', `/orders/${o.id}/refunds`, staff, { method: 'account', ...refund }),
      201,
    );
    expect(await posted('refund', back.refund.id)).toEqual([
      ['1050', -DUE],
      ['2100', 213],
      ['4000', 2_400],
    ]);
    expect((await detail()).credit).toMatchObject({ owedMinor: 0 });
    expect((await credit()).matchesBooks).toBe(true);
  });
});

describe('what is owed', () => {
  it('is kept by a manager too: limit, hold, payment', async () => {
    const max = await hqManager();
    await ok(charge(await sentOrder()), 201);
    await ok(api('PUT', `/customers/${dana}/credit`, max, { limitMinor: 50_000, dueDays: 14 }));
    await ok(api('POST', `/customers/${dana}/credit/hold`, max, { reason: 'Disputed' }));
    expect((await detail()).credit).toMatchObject({ hold: 'by_hand', limitMinor: 50_000 });
    await ok(payment(DUE, {}, max), 201);
    expect((await detail()).credit).toMatchObject({ owedMinor: 0 });
  });

  it('is paid oldest first, moves only money, once, and can be undone', async () => {
    const [a, b] = [await sentOrder(), await sentOrder()];
    await ok(charge(a), 201);
    await ok(charge(b), 201);
    await fails(payment(2 * DUE + 1), 409, 'MORE_THAN_OWED');
    await fails(payment(100, { paidOn: addDays(today, 1) }), 400, 'BAD_DATE');
    await fails(payment(100, { reference: '4111 1111 1111 1111' }), 400, 'VALIDATION_ERROR');
    const id = newId();
    await ok(payment(3_000, { id, reference: 'INV DEC' }), 201);
    await ok(payment(3_000, { id, reference: 'INV DEC' }), 201);
    expect(await posted('guest_credit_payment', id)).toEqual([
      ['1050', -3_000],
      ['1100', 3_000],
    ]);
    const d = await detail();
    expect(d.account!.bills.map((x) => x.leftMinor)).toEqual([0, 2 * DUE - 3_000]);
    expect(await credit()).toMatchObject({
      matchesBooks: true,
      tiles: {
        owedMinor: 2 * DUE - 3_000,
        paidThisMonthMinor: 3_000,
        chargedThisMonthMinor: 2 * DUE,
      },
    });
    const undo = `/guest-credit-entries/${id}/undo`;
    await ok(api('POST', undo, owner, { reason: 'Wrong guest' }));
    await fails(api('POST', undo, owner, { reason: 'Twice' }), 409, 'ALREADY_UNDONE');
    expect((await detail()).credit).toMatchObject({ owedMinor: 2 * DUE });
    expect((await credit()).matchesBooks).toBe(true);
  });

  it('goes into the open drawer when it is paid in cash', async () => {
    await ok(charge(await sentOrder()), 201);
    await fails(payment(1_000, { method: 'cash' }), 409, 'NO_OPEN_SHIFT');
    const shift = await ok(
      api('POST', `/locations/${loc}/shifts`, staff, { openingFloatMinor: 10_000 }),
      201,
    );
    const id = newId();
    await ok(payment(1_000, { id, method: 'cash' }), 201);
    expect(await posted('guest_credit_payment', id)).toEqual([
      ['1000', 1_000],
      ['1050', -1_000],
    ]);
    const x = () =>
      ok(api('GET', `/shifts/${shift.id}/report`, manager)).then(
        (r: { shift: { expectedMinor: number } }) => r.shift.expectedMinor,
      );
    expect(await x()).toBe(11_000);
    await ok(api('POST', `/guest-credit-entries/${id}/undo`, owner, { reason: 'Mistake' }));
    expect(await x()).toBe(10_000);
  });

  it('is written off with an owner’s yes only, as an expense', async () => {
    await ok(charge(await sentOrder()), 201);
    const url = `/customers/${dana}/credit/write-offs`;
    const id = newId();
    const body = { id, amountMinor: DUE, reason: 'Cannot be reached' };
    const max = await hqManager();
    // A manager asks (write-offs.test.ts has the rules for two people): nothing is written off yet.
    expect(await ok(api('POST', url, max, body), 201)).toEqual({ id, status: 'waiting' });
    expect((await detail()).credit).toMatchObject({ owedMinor: DUE });
    await fails(
      api('POST', `/write-off-requests/${id}/approve`, max, {}),
      403,
      'MISSING_PERMISSION',
    );
    await ok(api('POST', `/write-off-requests/${id}/approve`, owner, {}));
    expect(await posted('guest_credit_write_off', id)).toEqual([
      ['1050', -DUE],
      ['6600', DUE],
    ]);
    expect((await detail()).credit).toMatchObject({ owedMinor: 0 });
    expect(await credit()).toMatchObject({ matchesBooks: true, tiles: { paidThisMonthMinor: 0 } });
    const payout = { id: newId(), amountMinor: 1, paidOn: today, method: 'bank', locationId: loc };
    await fails(
      api('POST', `/customers/${dana}/credit/payouts`, max, payout),
      403,
      'MISSING_PERMISSION',
    );
    const undo = `/guest-credit-entries/${id}/undo`;
    await fails(api('POST', undo, max, { reason: 'Paid' }), 403, 'MISSING_PERMISSION');
    await ok(api('POST', undo, owner, { reason: 'They paid after all' }));
    expect((await detail()).credit).toMatchObject({ owedMinor: DUE });
  });
});

describe('merging two copies of a customer', () => {
  const preview = (keep: string, otherId: string, token = owner) =>
    api('GET', `/customers/${keep}/merge?otherId=${otherId}`, token);
  const merge = (keep: string, otherId: string, version: string, token = owner) =>
    api('POST', `/customers/${keep}/merge`, token, { otherId, version });
  const chargeTo = async (customerId: string) => {
    const o = await sentOrder();
    await ok(
      api('POST', `/orders/${o.id}/payments`, manager, {
        method: 'account',
        customerId,
        amountMinor: DUE,
      }),
      201,
    );
    return o;
  };

  it('shows it first, moves bills, payments and the balance, and says who did it', async () => {
    const copy = await customer('Dana W', { phone: '212 555 0199', note: 'Window table' });
    await ok(api('PUT', `/customers/${copy}/credit`, owner, { limitMinor: 3_000, dueDays: 7 }));
    await ok(api('POST', `/customers/${copy}/credit/hold`, owner, { reason: 'Disputed' }));
    await chargeTo(dana);
    const bill = await chargeTo(copy);
    const paid = newId();
    const pays = { id: paid, amountMinor: 1_000, paidOn: today, method: 'bank', locationId: loc };
    await ok(api('POST', `/customers/${copy}/credit/payments`, owner, pays), 201);
    const entries = async () =>
      (await owners.db.select().from(schema.journalEntries)).map((e) => e.id).sort();
    const books = await entries();

    const max = await hqManager();
    const seen = await ok(preview(dana, copy, max));
    expect(seen).toMatchObject({
      keep: { name: 'Dana Whitfield', visits: 1, credit: { owedMinor: DUE } },
      other: { name: 'Dana W', visits: 1, credit: { owedMinor: DUE - 1_000, hold: 'by_hand' } },
      after: {
        name: 'Dana Whitfield',
        phone: '(212) 555-0142',
        note: 'Window table',
        visits: 2,
        spentMinor: 4_800,
        // Her own limit; on hold as the copy was.
        credit: { owedMinor: 2 * DUE - 1_000, limitMinor: 10_000, dueDays: 30, hold: 'by_hand' },
      },
      dropped: [
        { label: 'Name', value: 'Dana W' },
        { label: 'Phone', value: '212 555 0199' },
      ],
    });
    // Nothing happened yet; and after another bill it must be looked at again.
    expect((await detail(copy)).visits).toBe(1);
    await ok(api('PUT', `/customers/${copy}/credit`, owner, { limitMinor: 4_000, dueDays: 7 }));
    await fails(merge(dana, copy, seen.version, max), 409, 'CUSTOMERS_CHANGED');
    const { version } = await ok(preview(dana, copy, max));
    const twice = await Promise.all([1, 2].map(() => merge(dana, copy, version, max)));
    expect(twice.map((r) => r.statusCode)).toEqual([200, 200]);

    const kept = await detail();
    expect(kept).toMatchObject({
      ...seen.after,
      mergedFrom: [{ name: 'Dana W', byName: 'Max Manager' }],
      account: { held: { reason: 'Disputed' }, entries: [{ id: paid, amountMinor: 1_000 }] },
    });
    expect(kept.bills).toHaveLength(2);
    expect(kept.account!.bills.map((b) => b.orderId)).toContain(bill.id);
    expect(await entries()).toEqual(books);
    expect(await credit()).toMatchObject({ matchesBooks: true, rows: [{ customerId: dana }] });
    const all = await ok<Customers>(api('GET', `/businesses/${biz}/customers`, owner));
    expect(all.rows).toMatchObject([{ id: dana, visits: 2, spentMinor: 4_800 }]);
    // An old link leads to her; nothing can be changed under the old copy.
    expect((await detail(copy)).id).toBe(dana);
    await fails(
      api('PUT', `/customers/${copy}/credit`, owner, { limitMinor: 1, dueDays: 1 }),
      409,
      'CUSTOMER_MERGED',
    );
    await fails(merge(await customer('Someone'), copy, version), 409, 'CUSTOMERS_CHANGED');
    // A payment taken for the copy is still undone on her account.
    await ok(api('POST', `/guest-credit-entries/${paid}/undo`, owner, { reason: 'Mistake' }));
    expect((await detail()).credit).toMatchObject({ owedMinor: 2 * DUE });

    // The record stays as it is.
    const change = owners.db.execute(sql`update customer_merges set by_name = 'x'`);
    await expect(change).rejects.toMatchObject({
      cause: { message: expect.stringContaining('never changed') },
    });
  });

  it('follows a second merge, opens an account when only the copy had one, and is deleted as one', async () => {
    const second = await customer('Dana');
    const last = await customer('Dana Whitfield-Cole');
    await chargeTo(dana);
    for (const [keep, other] of [
      [second, dana],
      [last, second],
    ] as const) {
      const { version } = await ok(preview(keep, other));
      await ok(merge(keep, other, version));
    }
    const d = await detail(last);
    expect(d).toMatchObject({
      phone: '(212) 555-0142',
      email: 'dana@example.com',
      visits: 1,
      credit: { owedMinor: DUE, limitMinor: 10_000 },
    });
    expect(d.mergedFrom.map((m) => m.name)).toEqual(['Dana', 'Dana Whitfield']);
    await ok(
      api('POST', `/customers/${last}/credit/payments`, owner, {
        id: newId(),
        amountMinor: DUE,
        paidOn: today,
        method: 'bank',
        locationId: loc,
      }),
      201,
    );
    await ok(api('DELETE', `/customers/${last}`, owner));
    const names = await owners.db.select({ name: schema.customers.name }).from(schema.customers);
    expect(new Set(names.map((n) => n.name))).toEqual(new Set(['Deleted customer']));
  });

  it('is for owners and managers of the whole business, of two customers of it', async () => {
    const copy = await customer('Dana W');
    await fails(preview(dana, dana), 400, 'SAME_CUSTOMER');
    await fails(preview(dana, newId()), 404, 'NOT_FOUND');
    const { version } = await ok(preview(dana, copy));
    // Not from a tablet, nor by a manager of one location only.
    for (const token of [staff, manager])
      await fails(merge(dana, copy, version, token), 403, 'FORBIDDEN');
    const [email, password] = ['lou@example.com', 'a-long-password-2'];
    await hq('/staff', {
      displayName: 'Lou Local',
      roleKey: 'manager',
      email,
      password,
      locationId: loc,
    });
    const local = await loginAs(ctx.app, email, password);
    await fails(preview(dana, copy, local), 403, 'OUT_OF_SCOPE');
    await fails(merge(dana, copy, version, local), 403, 'OUT_OF_SCOPE');
    const other = await loginAs(ctx.app, ORG_B.ownerEmail);
    await fails(preview(dana, copy, other), 404, 'NOT_FOUND');
  });
});
