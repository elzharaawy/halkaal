import { readFileSync } from 'node:fs';
import path from 'node:path';
import { migrationsFolder } from '@tably/db/migrations';
import { schema } from '@tably/db/pg';
import { newId, type ComplimentaryReport, type ExpenseList, type Order } from '@tably/domain';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../src/db';
import { reconcileStock } from '../src/stock/levels';
import {
  bearer,
  createTestApp,
  loginAs,
  MANAGER_PIN,
  ORG_A,
  resetDatabase,
  STAFF_PIN,
} from './helpers';

// Items and bills given free, and expenses paid from the drawer on a terminal.

let ctx: Awaited<ReturnType<typeof createTestApp>>;
const owners = createDb(process.env.DATABASE_OWNER_URL!);
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
  await owners.pool.end();
});

let owner: string;
let staff: string;
let burger: string;
let beer: string;
let table: string;
const biz = ORG_A.ids.business;
const loc = ORG_A.ids.location;
const approval = { membershipId: ORG_A.manager!.membershipId, pin: MANAGER_PIN };

const api = (
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
  url: string,
  token: string,
  body?: unknown,
) =>
  ctx.app.inject({ method, url: `/api/v1${url}`, headers: bearer(token), payload: body as never });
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
const hq = (url: string, body: unknown, status = 201) => ok(api('POST', url, owner, body), status);

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const tax = await hq(`/businesses/${biz}/tax-categories`, { name: 'Sales tax', ratePpm: 88_750 });
  const cat = await hq(`/businesses/${biz}/menu-categories`, { name: 'All' });
  const item = async (name: string, basePriceMinor: number) =>
    (
      await hq(`/businesses/${biz}/menu-items`, {
        categoryId: cat.id,
        taxCategoryId: tax.id,
        name,
        basePriceMinor,
      })
    ).id as string;
  burger = await item('Burger', 1_200);
  beer = await item('Beer', 500);
  table = (await hq(`/locations/${loc}/tables`, { name: '12', seats: 4 })).id;
  staff = await pin(ORG_A.ids.staffMembership!, STAFF_PIN);
});

async function pin(membershipId: string, code: string) {
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId, pin: code },
  });
  return res.json().accessToken as string;
}

/** Table 12: two burgers and a beer, sent. $29.00 before tax. */
async function sentOrder(): Promise<Order> {
  let o = await ok(
    api('POST', '/orders', staff, { locationId: loc, type: 'dine_in', tableId: table, covers: 2 }),
    201,
  );
  for (const l of [
    { menuItemId: burger, quantity: 2 },
    { menuItemId: beer, quantity: 1 },
  ])
    o = await ok(api('POST', `/orders/${o.id}/lines`, staff, { course: 1, ...l }), 201);
  return (await ok(api('POST', `/orders/${o.id}/send`, staff, {}))).order;
}
const lineOf = (o: Order, name: string) => o.lines.find((l) => l.name === name)!.id;
const comp = (o: Order, body: object, token = staff) =>
  api('POST', `/orders/${o.id}/comps`, token, body);

/** [account, debit - credit] of the entries with this source. */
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

/** Beef for the burgers: 10 kg for $100, 150 g each ($1.50). */
async function stock() {
  const beef = await hq(`/businesses/${biz}/stock-items`, {
    name: 'Beef',
    category: 'food',
    baseUnit: 'g',
  });
  const count = await hq(`/locations/${loc}/stock-counts`, { kind: 'first' });
  await ok(
    api('PUT', `/stock-counts/${count.id}/lines`, owner, {
      lines: [{ stockItemId: beef.id, countedMilli: 10_000_000, valueMinor: 10_000 }],
    }),
  );
  await ok(api('POST', `/stock-counts/${count.id}/post`, owner));
  await hq(`/businesses/${biz}/recipes`, {
    target: { kind: 'menu_item', id: burger },
    yieldMilli: 1_000,
    validFrom: '2026-01-01T00:00:00Z',
    lines: [{ stockItemId: beef.id, qtyMilli: 150_000 }],
  });
  return beef.id as string;
}

const report = async (day: string, token = owner): Promise<ComplimentaryReport> =>
  ok(api('GET', `/businesses/${biz}/complimentary?from=${day}&to=${day}`, token));

describe('complimentary', () => {
  it('gives an item free with a manager’s PIN: no revenue, no tax, stock still goes, its cost apart', async () => {
    const beef = await stock();
    const o = await sentOrder();
    const free = {
      lines: [{ lineId: lineOf(o, 'Burger'), quantity: 1 }],
      reason: 'Long wait',
    };
    await fails(comp(o, free), 403, 'APPROVAL_REQUIRED');
    await fails(comp(o, { ...free, approval: { ...approval, pin: '0000' } }), 403, 'INVALID_PIN');
    await fails(comp(o, { ...free, reason: '' }), 400, 'VALIDATION_ERROR');
    const after = await ok(comp(o, { ...free, approval }));
    // 12.00 + 5.00 before tax: tax per line, 1.065 → 1.06 and 0.44375 → 0.44.
    expect(after).toMatchObject({ status: 'open', subtotalMinor: 1_700, taxMinor: 106 + 44 });
    await fails(
      comp(o, { ...free, lines: [{ ...free.lines[0], quantity: 2 }], approval }),
      409,
      'ALREADY_COMPED',
    );

    const paid = await ok(
      api('POST', `/orders/${o.id}/payments`, staff, {
        method: 'card',
        amountMinor: after.balanceMinor,
      }),
      201,
    );
    expect(paid.order.status).toBe('paid');
    expect(await posted('order', o.id)).toEqual([
      ['1010', 1_850],
      ['2100', -150],
      ['4000', -1_700],
    ]);
    // Two burgers were made: $3.00 of beef, half of it given away.
    expect(await posted('stock_sale', o.id)).toEqual([
      ['1200', -300],
      ['5000', 150],
      ['5110', 150],
    ]);
    const { levels } = await ok(api('GET', `/locations/${loc}/stock-levels`, owner));
    expect(levels.find((l: { stockItemId: string }) => l.stockItemId === beef)).toMatchObject({
      qtyMilli: 9_700_000,
      valueMinor: 9_700,
    });
    expect(await owners.db.transaction((tx) => reconcileStock(tx, biz))).toEqual([]);

    const receipt = await ok(api('GET', `/orders/${o.id}/receipt`, staff));
    expect(
      receipt.lines.map((l: { name: string; complimentary: number }) => [l.name, l.complimentary]),
    ).toEqual([
      ['Burger', 1],
      ['Beer', 0],
    ]);
    // What was free is not refunded: everything back is what was paid.
    const refund = await ok(
      api('POST', `/orders/${o.id}/refunds`, staff, { method: 'card', reason: 'Cold', approval }),
      201,
    );
    expect(refund.refund.amountMinor).toBe(1_850);
  });

  it('gives the whole bill free: it closes, frees the table and posts no sale', async () => {
    await stock();
    const drawer = await ok(
      api('POST', `/locations/${loc}/shifts`, staff, { openingFloatMinor: 10_000 }),
      201,
    );
    const o = await sentOrder();
    const manager = await pin(approval.membershipId, MANAGER_PIN);
    // A manager needs no PIN of their own.
    const closed = await ok(comp(o, { reason: 'Regular guest' }, manager));
    expect(closed).toMatchObject({ status: 'paid', totalMinor: 0, taxMinor: 0, paidMinor: 0 });
    expect(await posted('order', o.id)).toEqual([]);
    expect(await posted('stock_sale', o.id)).toEqual([
      ['1200', -300],
      ['5110', 300],
    ]);
    const floor = await ok(api('GET', `/locations/${loc}/floor`, staff));
    expect(floor.tables[0].order).toBeNull();
    await fails(
      api('POST', `/orders/${o.id}/refunds`, manager, { method: 'card', reason: 'x' }),
      409,
      'NOTHING_TO_REFUND',
    );

    const x = await ok(api('GET', `/shifts/${drawer.id}/report`, owner));
    expect(x).toMatchObject({ orders: 0, netSalesMinor: 0, voids: { count: 0 } });
    expect(x.comps).toMatchObject({ amountMinor: 2_900 });
    const sales = await ok(
      api('GET', `/businesses/${biz}/sales-summary?from=${o.tradingDay}&to=${o.tradingDay}`, owner),
    );
    expect(sales).toMatchObject({
      matchesLedger: true,
      current: { netMinor: 0, taxMinor: 0, totals: { orders: 0 } },
    });
  });

  it('refuses a whole bill with new items or payments, can be taken back, and closes at nothing to pay', async () => {
    const o = await sentOrder();
    const lines = [
      { lineId: lineOf(o, 'Burger'), quantity: 2 },
      { lineId: lineOf(o, 'Beer'), quantity: 1 },
    ];
    await ok(api('POST', `/orders/${o.id}/lines`, staff, { menuItemId: beer }), 201);
    await fails(comp(o, { reason: 'x', approval }), 409, 'UNSENT_ITEMS');
    const now = await ok(api('GET', `/orders/${o.id}`, staff));
    const pending = now.lines.find((l: { status: string }) => l.status === 'pending');
    await ok(
      ctx.app.inject({
        method: 'DELETE',
        url: `/api/v1/orders/${o.id}/lines/${pending.id}`,
        headers: bearer(staff),
      }),
    );

    await ok(comp(o, { lines, reason: 'Service problem', approval }));
    await fails(
      api('POST', `/orders/${o.id}/payments`, staff, { method: 'card', amountMinor: 1 }),
      409,
      'NOTHING_TO_PAY',
    );
    const back = await ok(
      api('POST', `/orders/${o.id}/lines/${lineOf(o, 'Beer')}/uncomp`, staff, {}),
    );
    expect(back.subtotalMinor).toBe(500);
    await fails(api('POST', `/orders/${o.id}/close`, staff, {}), 409, 'NOT_PAID');
    // Part paid: the bill is no longer to give away as a whole, nor below what was paid.
    await ok(
      api('POST', `/orders/${o.id}/payments`, staff, { method: 'card', amountMinor: 100 }),
      201,
    );
    await fails(comp(o, { reason: 'x', approval }), 409, 'HAS_PAYMENTS');
    await fails(comp(o, { lines: [lines[1]], reason: 'x', approval }), 409, 'BELOW_PAID');
  });

  it('closes a bill whose items were given free one by one', async () => {
    const o = await sentOrder();
    for (const [name, quantity] of [
      ['Burger', 2],
      ['Beer', 1],
    ] as const)
      await ok(
        comp(o, { lines: [{ lineId: lineOf(o, name), quantity }], reason: 'Staff meal', approval }),
      );
    expect(await ok(api('POST', `/orders/${o.id}/close`, staff, {}))).toMatchObject({
      status: 'paid',
      balanceMinor: 0,
    });
  });

  it('reports what was given by item, reason and staff member, apart from voids and sales', async () => {
    await stock();
    const manager = await pin(approval.membershipId, MANAGER_PIN);
    const first = await sentOrder();
    const some = await ok(
      comp(first, {
        lines: [{ lineId: lineOf(first, 'Burger'), quantity: 1 }],
        reason: 'Long wait',
        approval,
      }),
    );
    // Still open: not in the report yet.
    expect((await report(first.tradingDay)).rows).toEqual([]);
    await ok(
      api('POST', `/orders/${first.id}/payments`, staff, {
        method: 'card',
        amountMinor: some.balanceMinor,
      }),
      201,
    );
    const second = await sentOrder();
    await ok(comp(second, { reason: 'Regular guest' }, manager));

    const r = await report(first.tradingDay);
    expect(r).toMatchObject({ quantity: 4, bills: 2, amountMinor: 1_200 + 2_900, costMinor: 450 });
    expect(r.byItem).toEqual([
      { name: 'Burger', quantity: 3, amountMinor: 3_600 },
      { name: 'Beer', quantity: 1, amountMinor: 500 },
    ]);
    expect(r.byReason.map((t) => [t.name, t.quantity])).toEqual([
      ['Regular guest', 3],
      ['Long wait', 1],
    ]);
    expect(r.byStaff.map((t) => [t.name, t.amountMinor])).toEqual([
      [ORG_A.manager!.name, 2_900],
      [ORG_A.staffName, 1_200],
    ]);
    expect(r.rows.find((x) => x.reason === 'Long wait')).toMatchObject({
      approvedByName: ORG_A.manager!.name,
      byName: ORG_A.staffName,
    });
    const days = `from=${first.tradingDay}&to=${first.tradingDay}`;
    const voids = await ok(api('GET', `/businesses/${biz}/voids-refunds?${days}`, owner));
    expect(voids.rows).toEqual([]);
    const items = await ok(api('GET', `/businesses/${biz}/sales-items?${days}`, owner));
    const sold = items.items.find((i: { name: string }) => i.name === 'Burger');
    expect(sold).toMatchObject({ units: 1, netMinor: 1_200 });
    await fails(api('GET', `/businesses/${biz}/complimentary?${days}`, staff), 403, 'FORBIDDEN');
  });
});

describe('expenses from the drawer', () => {
  const categories = async () =>
    (await ok(api('GET', `/locations/${loc}/expense-categories`, staff))).categories as {
      id: string;
      name: string;
    }[];

  it('records one with a category once, in the drawer, the books and HQ’s list', async () => {
    const list = await categories();
    expect(list.map((c) => c.name)).toEqual(
      expect.arrayContaining([
        'Rent',
        'Utilities',
        'Repairs and maintenance',
        'Cleaning and supplies',
        'Marketing and advertising',
        'Transport and delivery',
        'Licenses and permits',
      ]),
    );
    const repairs = list.find((c) => c.name.startsWith('Repairs'))!;
    const shift = await ok(
      api('POST', `/locations/${loc}/shifts`, staff, { openingFloatMinor: 10_000 }),
      201,
    );
    const cash = {
      id: newId(),
      kind: 'out',
      amountMinor: 4_500,
      accountId: repairs.id,
      reason: 'tap washer',
    };
    const path = `/shifts/${shift.id}/cash`;
    await fails(api('POST', path, staff, cash), 403, 'APPROVAL_REQUIRED');
    await fails(
      api('POST', path, staff, { ...cash, kind: 'in', approval }),
      400,
      'VALIDATION_ERROR',
    );
    await fails(
      api('POST', path, staff, { ...cash, accountId: newId(), approval }),
      400,
      'NOT_AN_EXPENSE_ACCOUNT',
    );
    const after = await ok(api('POST', path, staff, { ...cash, approval }));
    expect(after.movements).toMatchObject([
      { id: cash.id, reason: 'Expense: Repairs and maintenance · tap washer' },
    ]);
    // Sent twice (the answer was lost): once.
    expect((await ok(api('POST', path, staff, { ...cash, approval }))).movements).toHaveLength(1);
    await fails(
      api('POST', path, staff, { ...cash, amountMinor: 1, approval }),
      409,
      'CASH_EXISTS',
    );
    expect(await posted('expense', cash.id)).toEqual([
      ['1000', -4_500],
      ['6520', 4_500],
    ]);
    expect(await posted('cash_movement', cash.id)).toEqual([]);
    const count = await ok(
      api('POST', `/shifts/${shift.id}/count`, staff, { count: { '100': 55 } }),
    );
    expect(count).toMatchObject({ expectedMinor: 5_500, differenceMinor: 0 });

    const [row] = await owners.db.select().from(schema.expenses);
    const seen: ExpenseList = await ok(
      api('GET', `/businesses/${biz}/expenses?from=${row!.entryDate}&to=${row!.entryDate}`, owner),
    );
    expect(seen).toMatchObject({ total: 1, totalMinor: 4_500 });
    expect(seen.rows[0]).toMatchObject({
      amountMinor: 4_500,
      expense: { paidFrom: 'drawer' },
    });
  });
});

describe('expense categories for businesses that existed before', () => {
  const file = path.join(migrationsFolder('pg'), '0110_expense_categories.sql');
  const migrate = async () => {
    for (const part of readFileSync(file, 'utf8').split('--> statement-breakpoint'))
      await owners.db.execute(sql.raw(part));
  };
  const chart = async () =>
    (
      await owners.db
        .select({ code: schema.accounts.code, name: schema.accounts.name })
        .from(schema.accounts)
        .where(and(eq(schema.accounts.businessId, biz), eq(schema.accounts.type, 'expense')))
        .orderBy(schema.accounts.code)
    ).filter((a) => a.code === '5110' || /^6[35]/.test(a.code));

  it('adds what is missing, keeps the business’s own, and changes nothing the second time', async () => {
    const { db } = owners;
    const own = and(
      eq(schema.accounts.businessId, biz),
      inArray(schema.accounts.code, [
        '5110',
        '6300',
        '6500',
        '6510',
        '6520',
        '6530',
        '6540',
        '6550',
      ]),
    );
    await db.delete(schema.accounts).where(own);
    const account = (code: string, name: string) => ({
      id: newId(),
      orgId: ORG_A.ids.org,
      businessId: biz,
      code,
      name,
      type: 'expense' as const,
    });
    await db
      .insert(schema.accounts)
      .values([
        account('6105', 'Rent & rates'),
        account('6301', 'Cleaner'),
        account('6510', 'Music licence'),
        account('6520', 'Uniforms'),
      ]);
    await migrate();
    const once = await chart();
    expect(once.map((a) => [a.code, a.name])).toEqual([
      ['5110', 'Complimentary items'],
      ['6301', 'Cleaner'],
      ['6510', 'Music licence'],
      ['6520', 'Uniforms'],
      ['6530', 'Marketing and advertising'],
      ['6540', 'Transport and delivery'],
      // Their usual codes are taken; the music licence counts as licences.
      ['6560', 'Utilities'],
      ['6561', 'Repairs and maintenance'],
    ]);
    await migrate();
    expect(await chart()).toEqual(once);
  });
});
