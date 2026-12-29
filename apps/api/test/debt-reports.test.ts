import { schema } from '@tably/db/pg';
import {
  addDays,
  newId,
  type CustomerLedger,
  type CustomerStatement,
  type Order,
  type SupplierAging,
  type SupplierPaymentsReport,
} from '@tably/domain';
import { and, eq, sql } from 'drizzle-orm';
import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, withTenant } from '../src/db';
import { loadSupplierAging } from '../src/finance/debts';
import {
  bearer,
  createTestApp,
  loginAs,
  MANAGER_PIN,
  ORG_A,
  ORG_B,
  resetDatabase,
} from './helpers';

/*
 * Customer ledger and supplier bills by age (docs/phase-9-plan.md §4). Whatever the day: customers add up to account 1050,
 * unpaid bills and what was typed by hand to account 2300. money-agrees.test.ts checks the same after random steps.
 */

let ctx: Awaited<ReturnType<typeof createTestApp>>;
const owners = createDb(process.env.DATABASE_OWNER_URL!);
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
  await owners.pool.end();
});
afterEach(() => {
  vi.useRealTimers();
});

const { org, business: biz, location: loc } = ORG_A.ids;
const PASSWORD = 'member-password-1';
let owner: string;
let till: string;
let today: string;
let tax: string;
let food: string;
let dana: string;
let lena: string;

const api = (
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  token: string,
  body?: unknown,
) =>
  ctx.app.inject({ method, url: `/api/v1${url}`, headers: bearer(token), payload: body as never });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function ok<T = any>(res: ReturnType<typeof api>): Promise<T> {
  const r = await res;
  expect(r.statusCode, r.body).toBeLessThan(300);
  return r.json();
}
async function fails(res: ReturnType<typeof api>, status: number, code: string) {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  expect(r.json().error.code).toBe(code);
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const post = <T = any>(url: string, body: unknown, token = owner) =>
  ok<T>(api('POST', url, token, body));

async function person(name: string, roleKey: string, locationId: string | null = null) {
  const email = `${name.toLowerCase()}@alpha.test`;
  await post('/staff', { displayName: name, roleKey, email, password: PASSWORD, locationId });
  return loginAs(ctx.app, email, PASSWORD);
}
async function guest(name: string): Promise<string> {
  const { id } = await post(`/businesses/${biz}/customers`, { name, consent: true });
  await ok(api('PUT', `/customers/${id}/credit`, owner, { limitMinor: 1_000_000, dueDays: 30 }));
  return id;
}

/** The day something is in the books; nothing in Tably can change it. */
const moveTo = (sourceId: string, day: string, lateOf: string | null = null) =>
  owners.db.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    const { rowCount } = await tx.execute(sql`
      update journal_entries set entry_date = ${day}, late_of = ${lateOf}
      where source_id = ${sourceId} and source_type in ('order', 'refund')`);
    expect(rowCount).toBe(1);
  });

async function order(...prices: number[]): Promise<Order> {
  const o = await post<Order>('/orders', { locationId: loc, type: 'takeaway', covers: 1 }, till);
  for (const basePriceMinor of prices) {
    const item = await post(`/businesses/${biz}/menu-items`, {
      categoryId: food,
      taxCategoryId: tax,
      name: `Dish ${newId()}`,
      basePriceMinor,
    });
    await post(`/orders/${o.id}/lines`, { menuItemId: item.id, quantity: 1, course: 1 }, till);
  }
  return (await post<{ order: Order }>(`/orders/${o.id}/send`, {}, till)).order;
}
const charge = async (o: Order, amountMinor = o.totalMinor, customerId = dana) =>
  (
    await post<{ order: Order }>(
      `/orders/${o.id}/payments`,
      { method: 'account', amountMinor, customerId },
      till,
    )
  ).order;
/** A bill on an account, in the books on that day. */
async function bill(day: string, prices: number[], customerId = dana) {
  const o = await charge(await order(...prices), undefined, customerId);
  expect(o.status).toBe('paid');
  await moveTo(o.id, day);
  return o;
}
async function paid(amountMinor: number, paidOn: string, customerId = dana) {
  const id = newId();
  await post(`/customers/${customerId}/credit/payments`, {
    id,
    amountMinor,
    paidOn,
    method: 'bank',
    locationId: loc,
  });
  return id;
}
const undo = (id: string) => post(`/guest-credit-entries/${id}/undo`, { reason: 'Mistake' });

const ledger = (from: string, to: string, token = owner) =>
  ok<CustomerLedger>(api('GET', `/businesses/${biz}/customer-ledger?from=${from}&to=${to}`, token));
const statement = (from: string, to: string, id = dana, token = owner) =>
  ok<CustomerStatement>(api('GET', `/customers/${id}/statement?from=${from}&to=${to}`, token));
const aging = (query = '', token = owner) =>
  ok<SupplierAging>(api('GET', `/businesses/${biz}/supplier-aging?${query}`, token));
const payments = (query: string, token = owner) =>
  ok<SupplierPaymentsReport>(api('GET', `/businesses/${biz}/supplier-payments?${query}`, token));

/** Debits less credits of an account at the end of a day, read from the lines. */
async function booked(code: string, upTo: string): Promise<number> {
  const [row] = await owners.db
    .select({
      net: sql<string>`coalesce(sum(${schema.journalLines.debitMinor} - ${schema.journalLines.creditMinor}), 0)`,
    })
    .from(schema.journalLines)
    .innerJoin(schema.journalEntries, eq(schema.journalEntries.id, schema.journalLines.entryId))
    .innerJoin(schema.accounts, eq(schema.accounts.id, schema.journalLines.accountId))
    .where(
      and(
        eq(schema.accounts.businessId, biz),
        eq(schema.accounts.code, code),
        sql`${schema.journalEntries.entryDate} <= ${upTo}`,
      ),
    );
  return Number(row!.net);
}

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  tax = (await post(`/businesses/${biz}/tax-categories`, { name: 'Tax', ratePpm: 88_750 })).id;
  food = (await post(`/businesses/${biz}/menu-categories`, { name: 'Food' })).id;
  dana = await guest('Dana Whitfield');
  lena = await guest('Lena Ortiz');
  till = (
    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/pin-login',
      headers: { 'x-device-token': ORG_A.deviceToken },
      payload: { membershipId: ORG_A.manager!.membershipId, pin: MANAGER_PIN },
    })
  ).json().accessToken;
  today = (await ok(api('GET', `/customers/${dana}`, owner))).locations[0].today;
});

describe('the customer ledger', () => {
  it('one guest over two periods, to the cent, with the statement and account 1050', async () => {
    const [before, from] = [addDays(today, -40), addDays(today, -30)];
    const old = await bill(before, [11_022]);
    expect(old.totalMinor).toBe(12_000);
    // $50.01 of food and its tax, of which one dish goes back.
    const o = await bill(addDays(today, -24), [4_082, 919]);
    expect(o.totalMinor).toBe(5_445);
    const { refunds } = await post(
      `/orders/${o.id}/refunds`,
      { method: 'account', reason: 'Cold', lines: [{ lineId: o.lines[1]!.id, quantity: 1 }] },
      till,
    );
    await moveTo(refunds[0].id, addDays(today, -19));
    await paid(10_000, addDays(today, -8));

    const now = await ledger(from, today);
    expect(now.rows).toEqual([
      {
        customerId: dana,
        name: 'Dana Whitfield',
        isCompany: false,
        openingMinor: 12_000,
        chargedMinor: 5_445,
        refundedMinor: 1_001,
        paidMinor: 10_000,
        writtenOffMinor: 0,
        paidBackMinor: 0,
        movedMinor: 0,
        closingMinor: 6_444,
      },
    ]);
    expect(now).toMatchObject({
      books: { openingMinor: 12_000, closingMinor: 6_444, matches: true },
      account: { code: '1050' },
      onOpenBillsMinor: 0,
      notInSync: [],
    });
    expect(await booked('1050', today)).toBe(6_444);
    // The period before ends where this one starts.
    const then = await ledger(addDays(today, -60), addDays(from, -1));
    expect(then.totals).toMatchObject({
      openingMinor: 0,
      chargedMinor: 12_000,
      closingMinor: 12_000,
    });
    expect(then.books.matches).toBe(true);

    const s = await statement(from, today);
    expect(s.movements.map((m) => [m.kind, m.orderNumber, m.amountMinor, m.balanceMinor])).toEqual([
      ['bill', o.orderNumber, 5_445, 17_445],
      ['refund', o.orderNumber, 1_001, 16_444],
      ['payment', null, 10_000, 6_444],
    ]);
    expect(s).toMatchObject({ openingMinor: 12_000, closingMinor: 6_444 });
    expect(s.notDueMinor + s.lateMinor + s.veryLateMinor).toBe(6_444);
  });

  it('an undone payment stays in its period; the later one takes it back', async () => {
    await bill(addDays(today, -50), [5_000]);
    const id = await paid(2_000, addDays(today, -40));
    const [from, to] = [addDays(today, -60), addDays(today, -31)];
    const before = await ledger(from, to);
    await undo(id);
    expect(await ledger(from, to)).toEqual(before);
    expect(before.totals).toMatchObject({ paidMinor: 2_000, closingMinor: 3_444 });
    const after = await ledger(addDays(today, -30), today);
    expect(after.totals).toMatchObject({
      openingMinor: 3_444,
      paidMinor: -2_000,
      closingMinor: 5_444,
    });
    expect(after.books.matches).toBe(true);
    const [m] = (await statement(addDays(today, -30), today)).movements;
    expect(m).toMatchObject({
      kind: 'payment',
      undo: true,
      reason: 'Mistake',
      balanceMinor: 5_444,
    });
  });

  it('one bill on two accounts, a write-off, and credit paid back', async () => {
    let o = await order(5_000);
    await charge(o, 3_000, dana);
    o = await charge(o, 2_444, lena);
    await post(`/customers/${lena}/credit/write-offs`, {
      id: newId(),
      amountMinor: 444,
      reason: 'Moved away',
      own: true,
    });
    await paid(3_000, today);
    await post(`/orders/${o.id}/refunds`, { method: 'account', reason: 'Cold' }, till);
    await post(`/customers/${dana}/credit/payouts`, {
      id: newId(),
      amountMinor: 1_000,
      paidOn: today,
      method: 'bank',
      locationId: loc,
    });
    const { rows, books } = await ledger(today, today);
    expect(rows).toMatchObject([
      {
        name: 'Dana Whitfield',
        chargedMinor: 3_000,
        refundedMinor: 3_000,
        paidMinor: 3_000,
        paidBackMinor: 1_000,
        closingMinor: -2_000,
      },
      {
        name: 'Lena Ortiz',
        chargedMinor: 2_444,
        refundedMinor: 2_444,
        writtenOffMinor: 444,
        closingMinor: -444,
      },
    ]);
    expect(books).toMatchObject({ closingMinor: -2_444, matches: true });
  });

  it('leaves out a bill still open, and says how much is on it', async () => {
    await bill(today, [5_000]);
    await charge(await order(5_000), 1_820);
    const l = await ledger(today, today);
    expect(l).toMatchObject({
      totals: { closingMinor: 5_444 },
      onOpenBillsMinor: 1_820,
      books: { matches: true },
    });
    const credit = await ok(api('GET', `/businesses/${biz}/guest-credit?filter=all`, owner));
    expect(credit.tiles.owedMinor).toBe(l.totals.closingMinor + l.onOpenBillsMinor);
    expect(await statement(today, today)).toMatchObject({
      closingMinor: 5_444,
      onOpenBillsMinor: 1_820,
    });
  });

  it('merged customers are one, deleted ones share a line, and the square ones are left out', async () => {
    await bill(addDays(today, -45), [5_000]);
    const copy = await guest('Dana W');
    await bill(addDays(today, -44), [5_000], copy);
    const { version } = await ok(api('GET', `/customers/${dana}/merge?otherId=${copy}`, owner));
    await post(`/customers/${dana}/merge`, { otherId: copy, version });
    await bill(addDays(today, -40), [5_000], lena);
    await paid(5_444, addDays(today, -39), lena);
    await ok(api('DELETE', `/customers/${lena}`, owner));
    const then = await ledger(addDays(today, -60), addDays(today, -40));
    expect(then.rows.map((r) => [r.customerId, r.name, r.closingMinor])).toEqual([
      [dana, 'Dana Whitfield', 10_888],
      [null, 'Deleted customers', 5_444],
    ]);
    expect(then.books.matches).toBe(true);
    // Lena was square before these days.
    expect((await ledger(addDays(today, -30), today)).rows.map((r) => r.name)).toEqual([
      'Dana Whitfield',
    ]);
    expect((await statement(addDays(today, -60), today)).movements).toHaveLength(2);
    await fails(
      api('GET', `/customers/${lena}/statement?from=${today}&to=${today}`, owner),
      404,
      'NOT_FOUND',
    );
  });

  it('a late bill counts on the first open day, and says which day it belongs to', async () => {
    const o = await bill(today, [5_000]);
    const day = addDays(today, -3);
    await moveTo(o.id, addDays(today, -1), day);
    expect((await statement(addDays(today, -5), today)).movements).toMatchObject([
      { day: addDays(today, -1), lateOf: day, orderId: o.id },
    ]);
  });

  it('refuses a range that is backwards or longer than a year', async () => {
    for (const url of [`/businesses/${biz}/customer-ledger`, `/customers/${dana}/statement`]) {
      await fails(
        api('GET', `${url}?from=${today}&to=${addDays(today, -1)}`, owner),
        400,
        'BAD_RANGE',
      );
      await fails(
        api('GET', `${url}?from=${addDays(today, -366)}&to=${today}`, owner),
        400,
        'RANGE_TOO_LONG',
      );
    }
  });
});

describe('supplier bills by age', () => {
  let supplier: string;
  let account: string;
  beforeEach(async () => {
    supplier = (
      await post(`/businesses/${biz}/suppliers`, {
        name: 'CleanCo',
        expenseOnly: true,
        paymentTermsDays: 30,
      })
    ).id;
    account = (await ok(api('GET', `/locations/${loc}/bill-accounts`, owner))).accounts[0].id;
  });
  const owed = (billDate: string, amountMinor: number, more: object = {}, at = loc) =>
    post(`/locations/${at}/supplier-bills`, {
      id: newId(),
      supplierId: supplier,
      billDate,
      invoiceTotalMinor: amountMinor,
      lines: [
        {
          description: 'Deep clean',
          accountId: account,
          qtyMilli: 1_000,
          unitPriceMinor: amountMinor,
          taxRatePpm: 0,
        },
      ],
      ...more,
    });

  it('sorts bills by days late, on any day, and equals account 2300 with what was typed by hand', async () => {
    // Late by 0, 1, 31, 61 and 91 days today.
    for (const [i, late] of [0, 1, 31, 61, 91].entries())
      await owed(addDays(today, -30 - late), 10_000 * (i + 1), { invoiceNumber: `INV-${i}` });
    const accounts = (await ok(api('GET', `/businesses/${biz}/accounts`, owner))).accounts;
    const of = (code: string) => accounts.find((a: { code: string }) => a.code === code).id;
    await post(`/businesses/${biz}/manual-entries`, {
      entryDate: addDays(today, -10),
      description: 'Old debt',
      note: '',
      locationId: null,
      submit: true,
      lines: [
        { accountId: of('6300'), debitMinor: 30_000, creditMinor: 0 },
        { accountId: of('2300'), debitMinor: 0, creditMinor: 30_000 },
      ],
    });
    const r = await aging();
    expect(r.totals).toEqual({
      notDue: 10_000,
      d1to30: 20_000,
      d31to60: 30_000,
      d61to90: 40_000,
      over90: 50_000,
      totalMinor: 150_000,
    });
    expect(r).toMatchObject({ asOf: today, today, account: { code: '2300' } });
    expect(r.suppliers[0]!.bills.map((b) => [b.label, b.daysLate])).toEqual([
      ['INV-4', 91],
      ['INV-3', 61],
      ['INV-2', 31],
      ['INV-1', 1],
      ['INV-0', 0],
    ]);
    expect(r.books).toEqual({
      billsMinor: 150_000,
      typedMinor: 30_000,
      balanceMinor: 180_000,
      matches: true,
    });
    // Two weeks ago nothing was typed yet, and the bills were younger.
    const then = await aging(`asOf=${addDays(today, -14)}`);
    expect(then.books).toEqual({
      billsMinor: 150_000,
      typedMinor: 0,
      balanceMinor: 0 - (await booked('2300', addDays(today, -14))),
      matches: true,
    });
    expect(then.totals).toMatchObject({ notDue: 30_000, d1to30: 30_000, d31to60: 40_000 });
  });

  it('a past day knows nothing of later payments and credit notes; a bill dated ahead waits for its day', async () => {
    const b = await owed(addDays(today, -20), 50_000);
    await post(`/supplier-bills/${b.id}/payments`, {
      id: newId(),
      amountMinor: 20_000,
      method: 'bank',
      reference: 'TRF 1',
    });
    await post(`/supplier-bills/${b.id}/credits`, {
      id: newId(),
      amountMinor: 5_000,
      billLineId: b.lines[0].id,
      reason: 'Short',
      creditNumber: 'CN-1',
    });
    await owed(addDays(today, 3), 7_000);
    expect((await aging()).totals.totalMinor).toBe(25_000);
    expect((await aging(`asOf=${addDays(today, -1)}`)).totals.totalMinor).toBe(50_000);
    expect((await aging(`asOf=${addDays(today, -21)}`)).suppliers).toEqual([]);
    expect((await aging(`asOf=${addDays(today, 3)}`)).totals.totalMinor).toBe(32_000);
    for (const n of [-21, -1, 0, 3]) {
      const { books } = await aging(`asOf=${addDays(today, n)}`);
      expect(books, `day ${n}`).toMatchObject({
        matches: true,
        balanceMinor: 0 - (await booked('2300', addDays(today, n))),
      });
    }
    const list = await payments(`from=${addDays(today, -5)}&to=${today}`);
    expect(list).toMatchObject({
      payments: [
        {
          day: today,
          supplierName: 'CleanCo',
          billId: b.id,
          billLabel: 'Deep clean',
          method: 'bank',
          reference: 'TRF 1',
          byName: ORG_A.ownerName,
          amountMinor: 20_000,
        },
      ],
      credits: [{ day: today, creditNumber: 'CN-1', reason: 'Short', amountMinor: 5_000 }],
      totals: { bankMinor: 20_000, cashMinor: 0, creditsMinor: 5_000 },
      choices: [{ id: supplier, name: 'CleanCo' }],
    });
    const none = await payments(`from=${today}&to=${today}&supplierId=${newId()}`);
    expect([none.payments, none.credits, none.choices.length]).toEqual([[], [], 1]);
    expect(
      (await payments(`from=${addDays(today, -5)}&to=${addDays(today, -1)}`)).payments,
    ).toEqual([]);
  });

  it('a bill due today is not late, also in the evening in the US', async () => {
    await owed('2026-11-10', 1_000);
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-11T03:30:00Z') });
    const seen = await withTenant(owners.db, org, async (tx) => {
      const places = await tx.select().from(schema.locations).where(eq(schema.locations.id, loc));
      return loadSupplierAging(tx, biz, places, undefined, true);
    });
    // Half past ten in the evening of December 10 in New York.
    expect(seen).toMatchObject({ asOf: '2026-12-10', totals: { notDue: 1_000, d1to30: 0 } });
  });

  it('a manager of one venue sees its bills only, and never the books', async () => {
    const soho = await post('/locations', {
      businessId: biz,
      name: 'Soho',
      timezone: 'America/New_York',
    });
    await owed(today, 1_000);
    // Its trading day may still be yesterday's.
    await owed(addDays(today, -1), 2_000, {}, soho.id);
    const [local, boss, books] = [
      await person('Lou', 'manager', loc),
      await person('Max', 'manager'),
      await person('Bea', 'bookkeeper'),
    ];
    expect(await aging('', local)).toMatchObject({ totals: { totalMinor: 1_000 }, books: null });
    await fails(
      api('GET', `/businesses/${biz}/supplier-aging?locationId=${soho.id}`, local),
      403,
      'OUT_OF_SCOPE',
    );
    // The whole business, but not somebody who sees the books.
    expect(await aging('', boss)).toMatchObject({ totals: { totalMinor: 3_000 }, books: null });
    expect(await aging('', books)).toMatchObject({ books: { matches: true, billsMinor: 3_000 } });
    expect(await aging(`locationId=${soho.id}`, books)).toMatchObject({
      totals: { totalMinor: 2_000 },
      books: null,
    });
    // The ledger is the whole business's.
    await fails(
      api('GET', `/businesses/${biz}/customer-ledger?from=${today}&to=${today}`, local),
      403,
      'OUT_OF_SCOPE',
    );
    await fails(
      api('GET', `/customers/${dana}/statement?from=${today}&to=${today}`, local),
      403,
      'OUT_OF_SCOPE',
    );
    expect((await ledger(today, today, books)).books.matches).toBe(true);
    // Seeing the ledger changes nobody's details.
    await fails(api('GET', `/customers/${dana}`, books), 403, 'MISSING_PERMISSION');
  });
});

describe('who may see them', () => {
  const URLS = () => [
    `/businesses/${biz}/customer-ledger?from=${today}&to=${today}`,
    `/customers/${dana}/statement?from=${today}&to=${today}`,
    `/businesses/${biz}/supplier-aging`,
    `/businesses/${biz}/supplier-payments?from=${today}&to=${today}`,
  ];

  it('needs its own permission, and is never another organisation’s', async () => {
    const staff = await person('Sid', 'staff');
    const reads = await post('/roles', {
      name: 'Reads sales',
      copyOf: 'manager',
      permissions: ['reports:read', 'customers:manage', 'inventory:manage'],
    });
    const reader = await person('Rae', reads.key);
    const stranger = await loginAs(ctx.app, ORG_B.ownerEmail);
    for (const url of URLS()) {
      await fails(api('GET', url, staff), 403, 'MISSING_PERMISSION');
      await fails(api('GET', url, reader), 403, 'MISSING_PERMISSION');
      expect((await api('GET', url, stranger)).statusCode, url).toBe(404);
    }
  });

  it('reading writes nothing', async () => {
    await bill(today, [5_000]);
    const count = async () =>
      (
        await owners.db.execute(sql`
          select (select count(*) from journal_entries) as entries, (select count(*) from payments) as payments,
            (select count(*) from guest_credit_entries) as credit, (select count(*) from audit_log) as log`)
      ).rows[0];
    const before = await count();
    for (const url of URLS()) await ok(api('GET', url, owner));
    expect(await count()).toEqual(before);
  });

  it('the migration keeps what roles of the business’s own may do and give', async () => {
    const make = (name: string, permissions: string[]) =>
      post('/roles', { name, copyOf: 'manager', permissions });
    const roles = {
      hires: await make('Hires bookkeepers', [
        'staff:manage',
        'finance:view',
        'finance:manage',
        'finance:approve',
        'finance:edit_posted',
        'finance:close',
        'reports:read',
      ]),
      desk: await make('Front desk', ['customers:manage']),
      buyer: await make('Buyer', ['inventory:manage']),
      reader: await make('Reader', ['reports:read']),
    };
    const statements = (name: string) =>
      readFileSync(
        new URL(`../../../packages/db/migrations/pg/${name}.sql`, import.meta.url),
        'utf8',
      ).split('--> statement-breakpoint');
    const given = [
      ...statements('0149_debt_reports'),
      // The next slices' permissions, which Bookkeeper has as well; the rest of those files makes tables' rules.
      ...[
        '0151_cash_flow_rules',
        '0153_write_offs_reprints_rules',
        '0155_invoices_rules',
        '0161_staff_credit_transfers_rules',
        '0163_fixed_assets_rules',
      ].flatMap((name) => statements(name).filter((q) => q.includes('UPDATE roles'))),
    ];
    // Twice: it must not add anything a second time.
    for (let i = 0; i < 2; i++) for (const q of given) await owners.db.execute(sql.raw(q));
    const of = async (id: string) =>
      (
        await owners.db.select().from(schema.roles).where(eq(schema.roles.id, id))
      )[0]!.permissions.filter((p) => /customer_ledger|supplier_aging|cash_flow|transfer/.test(p));
    expect(await of(roles.hires.id)).toEqual([
      'reports:customer_ledger',
      'reports:supplier_aging',
      'finance:cash_flow',
      'finance:transfer',
      'reports:credit_transfers',
    ]);
    expect(await of(roles.desk.id)).toEqual(['reports:customer_ledger']);
    expect(await of(roles.buyer.id)).toEqual(['reports:supplier_aging']);
    expect(await of(roles.reader.id)).toEqual([]);
    const hiring = await person('Hal', roles.hires.key);
    await post(
      '/staff',
      {
        displayName: 'New Books',
        roleKey: 'bookkeeper',
        email: 'nb@alpha.test',
        password: PASSWORD,
        locationId: null,
      },
      hiring,
    );
  });
});
