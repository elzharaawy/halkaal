import { schema } from '@tably/db/pg';
import {
  addDays,
  newId,
  type CashFlowEntries,
  type CashFlowReport,
  type FinanceAccount,
  type JournalEntryDetail,
  type Order,
  type Transfer,
  type TransferBalances,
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
} from './helpers';

/*
 * Cash flow statement and balance transfers (docs/phase-9-plan.md §5). Opening cash and every line always add up to the cash
 * accounts on the balance sheet; money-agrees.test.ts checks the same after random steps.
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

const { business: biz, location: loc } = ORG_A.ids;
const PASSWORD = 'member-password-1';
let owner: string;
let till: string;
let today: string;
let byCode: Map<string, string>;

const api = (
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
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

const acc = (code: string) => {
  const id = byCode.get(code);
  if (!id) throw new Error(`No account ${code}`);
  return id;
};
async function account(code: string, name: string, type: string, cashFlow?: string) {
  const a = await post<FinanceAccount>(`/businesses/${biz}/accounts`, { code, name, type });
  byCode.set(code, a.id);
  if (cashFlow) await ok(api('PATCH', `/accounts/${a.id}`, owner, { cashFlow }));
  return a.id;
}
/** A manual entry: `Dr debit, Cr credit`. */
const journal = (
  day: string,
  debit: string,
  credit: string,
  amountMinor: number,
  locationId: string | null = null,
) =>
  post(`/businesses/${biz}/manual-entries`, {
    entryDate: day,
    description: `${debit} from ${credit}`,
    locationId,
    submit: true,
    lines: [
      { accountId: acc(debit), debitMinor: amountMinor, creditMinor: 0 },
      { accountId: acc(credit), debitMinor: 0, creditMinor: amountMinor },
    ],
  });
const flow = (from: string, to: string, more = '', token = owner) =>
  ok<CashFlowReport>(
    api('GET', `/businesses/${biz}/cash-flow?from=${from}&to=${to}${more}`, token),
  );
const linesOf = (r: CashFlowReport) =>
  Object.fromEntries(r.sections.flatMap((s) => s.lines.map((l) => [l.label, l.amountMinor])));
/** The cash accounts as the balance sheet has them. */
async function sheetCash(asOf: string, codes = ['1000', '1010', '1020', '1100']) {
  const sheet = await ok(api('GET', `/businesses/${biz}/balance-sheet?asOf=${asOf}`, owner));
  return sheet.sections
    .find((s: { key: string }) => s.key === 'assets')
    .rows.filter((r: { code: string }) => codes.includes(r.code))
    .reduce((n: number, r: { amountsMinor: number[] }) => n + r.amountsMinor[0]!, 0);
}
async function person(name: string, roleKey: string, locationId: string | null = null) {
  const email = `${name.toLowerCase()}@alpha.test`;
  await post('/staff', { displayName: name, roleKey, email, password: PASSWORD, locationId });
  return loginAs(ctx.app, email, PASSWORD);
}

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail, ORG_A.ownerPassword);
  const chart = await ok(api('GET', `/businesses/${biz}/accounts`, owner));
  byCode = new Map(chart.accounts.map((a: FinanceAccount) => [a.code, a.id]));
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId: ORG_A.manager!.membershipId, pin: MANAGER_PIN },
  });
  till = res.json().accessToken as string;
  today = (await ok<TransferBalances>(api('GET', `/businesses/${biz}/transfer-balances`, owner)))
    .today;
});

// ─── selling, for the week of the plan ───────────────────────────────────────
let item: string;
async function menu() {
  const tax = (
    await post(`/businesses/${biz}/tax-categories`, { name: 'Sales tax', ratePpm: 88_800 })
  ).id;
  const food = (await post(`/businesses/${biz}/menu-categories`, { name: 'Mains' })).id;
  item = (
    await post(`/businesses/${biz}/menu-items`, {
      categoryId: food,
      taxCategoryId: tax,
      name: 'Dinner',
      basePriceMinor: 10_000,
    })
  ).id;
}
async function bill(): Promise<Order> {
  const o = await post<Order>('/orders', { locationId: loc, type: 'takeaway', covers: 1 }, till);
  await post(`/orders/${o.id}/lines`, { menuItemId: item, quantity: 1, course: 1 }, till);
  return (await post<{ order: Order }>(`/orders/${o.id}/send`, {}, till)).order;
}
const pay = (o: Order, body: object) => post(`/orders/${o.id}/payments`, body, till);

describe('cash flow', () => {
  it('the week of the plan, to the cent', async () => {
    await menu();
    await journal(addDays(today, -10), '1100', '3000', 50_000);
    const shift = await post(`/locations/${loc}/shifts`, { openingFloatMinor: 0 }, till);
    expect(shift.id).toBeTruthy();
    const cash = await bill();
    expect(cash.totalMinor).toBe(10_888);
    await pay(cash, { method: 'cash', amountMinor: 10_888, tenderedMinor: 10_888 });
    const guest = (
      await post(`/businesses/${biz}/customers`, { name: 'Dana Whitfield', consent: true })
    ).id;
    await ok(
      api('PUT', `/customers/${guest}/credit`, owner, { limitMinor: 1_000_000, dueDays: 30 }),
    );
    const shared = await bill();
    await pay(shared, { method: 'cash', amountMinor: 6_000, tenderedMinor: 6_000 });
    await pay(shared, { method: 'account', amountMinor: 4_888, customerId: guest });
    await post(`/customers/${guest}/credit/payments`, {
      id: newId(),
      amountMinor: 4_888,
      paidOn: today,
      method: 'bank',
      locationId: loc,
    });
    const supplier = (
      await post(`/businesses/${biz}/suppliers`, { name: 'CleanCo', expenseOnly: true })
    ).id;
    const costs = (await ok(api('GET', `/locations/${loc}/bill-accounts`, owner))).accounts;
    const owed = await post(`/locations/${loc}/supplier-bills`, {
      id: newId(),
      supplierId: supplier,
      invoiceTotalMinor: 3_000,
      lines: [
        {
          description: 'Soap',
          accountId: costs[0].id,
          qtyMilli: 1_000,
          unitPriceMinor: 3_000,
          taxRatePpm: 0,
        },
      ],
    });
    await post(`/supplier-bills/${owed.id}/payments`, {
      id: newId(),
      amountMinor: 3_000,
      method: 'bank',
    });
    await journal(today, '1100', '3000', 100_000);

    const r = await flow(addDays(today, -6), today);
    expect(r.opening).toEqual({ cashMinor: 50_000, cardMinor: 0, totalMinor: 50_000 });
    expect(linesOf(r)).toEqual({
      '4000 Food sales': 20_000,
      '2100 Sales tax payable': 1_776,
      'Put on guests’ accounts': -4_888,
      'Paid by guests': 4_888,
      '2300 Accounts payable': -3_000,
      "3000 Owner's equity": 100_000,
    });
    expect(r).toMatchObject({ inMinor: 121_776, outMinor: 3_000, matches: true });
    expect(r.closing.totalMinor).toBe(50_000 + 121_776 - 3_000);
    expect(r.closing.totalMinor).toBe(await sheetCash(today));

    // Its entries: the bill part cash, part on an account counts its whole other side on each line.
    const charged = r.sections[0]!.lines.find((l) => l.label.startsWith('Put on'))!;
    const entries = await ok<CashFlowEntries>(
      api(
        'GET',
        `/businesses/${biz}/cash-flow/entries?from=${addDays(today, -6)}&to=${today}&line=${charged.key}`,
        owner,
      ),
    );
    expect(entries).toMatchObject({ total: 1, totalMinor: -4_888 });
    expect(entries.entries[0]).toMatchObject({
      amountMinor: -4_888,
      cashMinor: 6_000,
      sourceType: 'order',
    });
  });

  it('a card payout moves cash and shows only its fee; card money waits on its own line', async () => {
    await menu();
    const o = await bill();
    await pay(o, { method: 'card', amountMinor: 10_888, reference: 'A1' });
    const before = await flow(today, today);
    expect(before.closing).toEqual({ cashMinor: 0, cardMinor: 10_888, totalMinor: 10_888 });
    await post(`/businesses/${biz}/card-settlements`, {
      locationId: loc,
      paidOn: today,
      from: today,
      to: today,
      grossMinor: 10_888,
      feesMinor: 290,
    });
    const after = await flow(today, today);
    expect(after.closing).toEqual({ cashMinor: 10_598, cardMinor: 0, totalMinor: 10_598 });
    expect(linesOf(after)).toMatchObject({ '6400 Card processing fees': -290 });
    expect(after.outMinor).toBe(290);
    expect(after.matches).toBe(true);

    // Card clearing left out for one look: its payout is money that came in.
    const without = await flow(today, today, `&without=${acc('1010')}`);
    expect(without.closing).toEqual({ cashMinor: 10_598, cardMinor: 0, totalMinor: 10_598 });
    expect(linesOf(without)).toEqual({
      '1010 Card clearing': 10_888,
      '6400 Card processing fees': -290,
    });
    expect(without.matches).toBe(true);
  });

  it('by location: each one’s entries, and those of none named', async () => {
    const soho = (
      await post('/locations', { businessId: biz, name: 'Soho', timezone: 'America/New_York' })
    ).id;
    const day = addDays(today, -1);
    await journal(day, '1100', '3000', 5_000);
    await journal(day, '6500', '1100', 700, loc);
    await journal(day, '1100', '4000', 900, soho);
    const all = await flow(day, day);
    expect(all.noVenue).toEqual({ entries: 1, changeMinor: 5_000 });
    const here = await flow(day, day, `&locationId=${loc}`);
    const there = await flow(day, day, `&locationId=${soho}`);
    expect(here.closing.totalMinor).toBe(-700);
    expect(there.closing.totalMinor).toBe(900);
    expect(here.noVenue).toEqual(all.noVenue);
    expect(here.closing.totalMinor + there.closing.totalMinor + all.noVenue.changeMinor).toBe(
      all.closing.totalMinor,
    );
    for (const r of [all, here, there]) expect(r.matches).toBe(true);
  });

  it('an account marked as cash or investing changes past statements, never the books', async () => {
    const day = addDays(today, -3);
    await account('1110', 'Savings account', 'asset');
    await account('1500', 'Kitchen equipment', 'asset');
    await account('2500', 'Bank loan', 'liability');
    await journal(day, '1100', '3000', 90_000);
    await journal(day, '1110', '1100', 20_000);
    await journal(day, '1500', '1100', 30_000);
    await journal(day, '1100', '2500', 10_000);
    const books = async () => [
      (await api('GET', `/businesses/${biz}/trial-balance?asOf=${today}`, owner)).json(),
      (await api('GET', `/businesses/${biz}/balance-sheet?asOf=${today}`, owner)).json(),
      (await api('GET', `/businesses/${biz}/journal?from=${day}&to=${today}`, owner)).json(),
    ];
    const was = await books();
    const before = await flow(day, day);
    expect(before.sections.map((s) => s.totalMinor)).toEqual([-40_000, 0, 90_000]);
    expect(before.closing.totalMinor).toBe(50_000);

    await ok(api('PATCH', `/accounts/${acc('1110')}`, owner, { cashFlow: 'cash' }));
    await ok(api('PATCH', `/accounts/${acc('1500')}`, owner, { cashFlow: 'investing' }));
    await ok(api('PATCH', `/accounts/${acc('2500')}`, owner, { cashFlow: 'financing' }));
    const after = await flow(day, day);
    expect(after.sections.map((s) => s.totalMinor)).toEqual([0, -30_000, 100_000]);
    expect(after.closing.totalMinor).toBe(70_000);
    expect(after.closing.totalMinor).toBe(
      await sheetCash(day, ['1000', '1010', '1020', '1100', '1110']),
    );
    expect(after.matches).toBe(true);
    expect(await books()).toEqual(was);

    const { changes } = await ok(api('GET', `/accounts/${acc('1110')}/changes`, owner));
    expect(changes).toMatchObject([
      { field: 'cash_flow', before: null, after: 'cash', byName: ORG_A.ownerName },
    ]);
  });

  it('keeps the built-in cash accounts as cash, and only an asset can be marked so', async () => {
    for (const code of ['1000', '1010', '1020', '1100', '1200', '1050'])
      await fails(
        api('PATCH', `/accounts/${acc(code)}`, owner, { cashFlow: 'operating' }),
        409,
        'ACCOUNT_LOCKED',
      );
    await fails(
      api('PATCH', `/accounts/${acc('2300')}`, owner, { cashFlow: 'cash' }),
      400,
      'NOT_AN_ASSET',
    );
    // The change history cannot be rewritten.
    await ok(api('PATCH', `/accounts/${acc('6500')}`, owner, { name: 'Rent and rates' }));
    await expect(
      owners.db.execute(sql`update account_changes set by_name = 'Somebody'`),
    ).rejects.toThrow();
  });

  it('a deleted entry counts in and out and leaves cash as it was', async () => {
    const day = addDays(today, -2);
    const entry = await journal(day, '1100', '3000', 4_000);
    await post(`/journal-entries/${entry.entry.id}/delete`, { reason: 'Typed twice' });
    const r = await flow(day, day);
    expect(r).toMatchObject({ inMinor: 4_000, outMinor: 4_000, matches: true });
    expect(r.closing.totalMinor).toBe(0);
    expect(linesOf(r)).toEqual({});
  });

  it('refuses a range that ends first, no cash account at all and a line there is not', async () => {
    await fails(
      api('GET', `/businesses/${biz}/cash-flow?from=${today}&to=${addDays(today, -1)}`, owner),
      400,
      'BAD_RANGE',
    );
    const all = ['1000', '1010', '1020', '1100'].map(acc).join(',');
    await fails(
      api('GET', `/businesses/${biz}/cash-flow?from=${today}&to=${today}&without=${all}`, owner),
      400,
      'NO_CASH_ACCOUNTS',
    );
    for (const line of [acc('1100'), acc('1050'), `${acc('4000')}:paid`, newId()])
      await fails(
        api(
          'GET',
          `/businesses/${biz}/cash-flow/entries?from=${today}&to=${today}&line=${line}`,
          owner,
        ),
        404,
        'NOT_FOUND',
      );
  });
});

const balances = (more = '', token = owner) =>
  ok<TransferBalances>(api('GET', `/businesses/${biz}/transfer-balances${more}`, token));
async function transferOf(
  from: [code: string, amountMinor: number][],
  to: string,
  more: { entryDate?: string; locationId?: string; id?: string; reason?: string } = {},
) {
  const entryDate = more.entryDate ?? today;
  const b = await balances(
    `?asOf=${entryDate}${more.locationId ? `&locationId=${more.locationId}` : ''}`,
  );
  const held = (code: string) => b.accounts.find((a) => a.id === acc(code))?.balanceMinor ?? 0;
  return {
    id: more.id ?? newId(),
    entryDate,
    locationId: more.locationId ?? null,
    from: from.map(([code, amountMinor]) => ({
      accountId: acc(code),
      balanceMinor: held(code),
      amountMinor,
    })),
    to: { accountId: acc(to), balanceMinor: held(to) },
    reason: more.reason ?? 'Accounts closed at the bank',
  };
}
const send = (body: unknown, token = owner) =>
  api('POST', `/businesses/${biz}/transfers`, token, body);
const booked = async () =>
  Object.fromEntries(
    (await ok(api('GET', `/businesses/${biz}/accounts`, owner))).accounts
      .filter((a: FinanceAccount) => a.balanceMinor !== 0)
      .map((a: FinanceAccount) => [a.code, a.balanceMinor]),
  );
const entries = async () =>
  (
    await owners.db
      .select({ id: schema.journalEntries.id })
      .from(schema.journalEntries)
      .where(eq(schema.journalEntries.businessId, biz))
  ).length;

describe('balance transfer', () => {
  beforeEach(async () => {
    await account('1110', 'Savings account', 'asset');
    await account('1120', 'Petty cash', 'asset');
    await journal(addDays(today, -5), '1110', '3900', 50_000);
    await journal(addDays(today, -5), '1120', '3900', 20_000);
  });

  it('moves whole balances and parts by one entry, marked as a transfer', async () => {
    const made = await ok<Transfer>(
      send(
        await transferOf(
          [
            ['1110', 50_000],
            ['1120', 5_000],
          ],
          '1100',
        ),
      ),
    );
    expect(await booked()).toEqual({ '1100': 55_000, '1120': 15_000, '3900': 70_000 });
    expect(made.ref).toMatch(/^JE-0*[1-9]\d*$/);
    const entry = await ok<JournalEntryDetail>(
      api('GET', `/journal-entries/${made.entryId}`, owner),
    );
    expect(entry.entry).toMatchObject({
      sourceType: 'manual',
      form: 'transfer',
      totalMinor: 55_000,
    });
    expect(entry.source).toMatchObject({ label: 'Balance transfer', refId: made.id });
    expect(entry).toMatchObject({ canChange: true, canDelete: true });
    const request = await ok(api('GET', `/manual-entries/${made.id}`, owner));
    expect(request).toMatchObject({
      form: 'transfer',
      status: 'posted',
      note: 'Accounts closed at the bank',
      requestedByName: ORG_A.ownerName,
    });
    // Cash that was outside the statement came in as a transfer between other accounts.
    const r = await flow(today, today);
    expect(linesOf(r)).toEqual({ '1110 Savings account': 50_000, '1120 Petty cash': 5_000 });
  });

  it('the opening balance equity goes to the owner’s equity', async () => {
    await ok(send(await transferOf([['3900', 70_000]], '3000')));
    expect(await booked()).toEqual({ '1110': 50_000, '1120': 20_000, '3000': 70_000 });
  });

  it('an account on its other side moves the other way round; accounts that cancel out do not move', async () => {
    await account('1130', 'Old bank account', 'asset');
    await journal(today, '6500', '1130', 50_000);
    await fails(
      send(
        await transferOf(
          [
            ['1110', 50_000],
            ['1130', 50_000],
          ],
          '1100',
        ),
      ),
      400,
      'NOTHING_TO_MOVE',
    );
    await fails(send(await transferOf([['1100', 1]], '1110')), 400, 'NOTHING_TO_MOVE');
    await ok(send(await transferOf([['1130', 50_000]], '1100')));
    expect(await booked()).toMatchObject({ '1100': -50_000 });
  });

  it('sent twice, also at the same moment, posts once; other content under its id is refused', async () => {
    const body = await transferOf([['1110', 50_000]], '1100');
    const before = await entries();
    const both = await Promise.all([send(body), send(body), send(body)]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 200, 201]);
    expect(new Set(both.map((r) => r.json().entryId)).size).toBe(1);
    // Later, when the balances it named are long gone.
    expect((await send(body)).statusCode).toBe(200);
    expect(await entries()).toBe(before + 1);
    expect(await booked()).toMatchObject({ '1100': 50_000 });
    for (const other of [
      { ...body, reason: 'Another reason' },
      { ...body, from: [{ ...body.from[0]!, amountMinor: 49_999 }] },
      { ...body, to: { accountId: acc('1120'), balanceMinor: 20_000 } },
      { ...body, entryDate: addDays(today, -1) },
      { ...body, locationId: loc },
    ])
      await fails(send(other), 409, 'TRANSFER_EXISTS');
    const typed = await journal(today, '1100', '3000', 100);
    await fails(send({ ...body, id: typed.id }), 409, 'TRANSFER_EXISTS');
    expect(await entries()).toBe(before + 2);
  });

  it('two different transfers of one balance at the same moment: one posts', async () => {
    const [a, b] = [
      await transferOf([['1110', 50_000]], '1100'),
      await transferOf([['1110', 50_000]], '1120'),
    ];
    const both = await Promise.all([send(a), send(b)]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(both.find((r) => r.statusCode === 409)!.json().error.code).toBe('BALANCES_CHANGED');
    expect((await booked())['1110']).toBeUndefined();
  });

  it('gives way to a posting under way on the same account, and never makes that one fail', async () => {
    const body = await transferOf([['1110', 50_000]], '1100');
    const before = await entries();
    await owners.db.transaction(async (tx) => {
      // What a sale or an entry holds on each account it posts to, until it is saved.
      await tx.execute(
        sql`select 1 from accounts where id in (${acc('1110')}, ${acc('1100')}) for key share`,
      );
      await fails(send(body), 409, 'BOOKS_BUSY');
    });
    expect(await entries()).toBe(before);
    expect((await send(body)).statusCode).toBe(201);
  });

  it('a balance that changed since is shown again, and nothing posts', async () => {
    const body = await transferOf([['1110', 50_000]], '1100');
    await journal(today, '1110', '3000', 1);
    const before = await entries();
    await fails(send(body), 409, 'BALANCES_CHANGED');
    const target = await transferOf([['1110', 50_001]], '1100');
    await journal(today, '1100', '3000', 1);
    await fails(send(target), 409, 'BALANCES_CHANGED');
    expect(await entries()).toBe(before + 1);
  });

  it('refuses accounts with a record behind them, profit, another type, archived ones and strangers', async () => {
    const good = await transferOf([['1110', 100]], '1100');
    const list = (await balances()).accounts.map((a) => a.code);
    const refused = [
      ...['1000', '1010', '1020', '1050', '1060', '1200', '1210', '1220'],
      ...['2100', '2200', '2300', '2410', '2420', '4000', '6500'],
    ];
    for (const code of refused) {
      expect(list).not.toContain(code);
      const row = { accountId: acc(code), balanceMinor: 0 };
      await fails(send({ ...good, to: row }), 400, 'NOT_TRANSFERABLE');
      await fails(send({ ...good, from: [{ ...row, amountMinor: 1 }] }), 400, 'NOT_TRANSFERABLE');
    }
    await fails(
      send({ ...good, to: { accountId: acc('3000'), balanceMinor: 0 } }),
      400,
      'OTHER_TYPE',
    );
    await fails(send({ ...good, to: good.from[0] }), 400, 'SAME_ACCOUNT');
    await fails(
      send({ ...good, to: { accountId: newId(), balanceMinor: 0 } }),
      400,
      'UNKNOWN_ACCOUNT',
    );
    const [theirs] = await owners.db
      .select({ id: schema.accounts.id })
      .from(schema.accounts)
      .where(
        and(eq(schema.accounts.businessId, ORG_B.ids.business), eq(schema.accounts.code, '1100')),
      );
    await fails(
      send({ ...good, to: { accountId: theirs!.id, balanceMinor: 0 } }),
      400,
      'UNKNOWN_ACCOUNT',
    );
    const old = await account('1190', 'Closed account', 'asset');
    await ok(api('PATCH', `/accounts/${old}`, owner, { isActive: false }));
    await fails(
      send({ ...good, to: { accountId: old, balanceMinor: 0 } }),
      400,
      'NOT_TRANSFERABLE',
    );
    await fails(
      send({ ...good, from: [{ ...good.from[0]!, amountMinor: 50_001 }] }),
      400,
      'MORE_THAN_BALANCE',
    );
    await fails(
      send({ ...good, from: [{ ...good.from[0]!, amountMinor: 0 }] }),
      400,
      'VALIDATION_ERROR',
    );
    await fails(send({ ...good, reason: '  ' }), 400, 'VALIDATION_ERROR');
  });

  it('is dated today or before, never in a locked month, with that day’s balances', async () => {
    const good = await transferOf([['1110', 100]], '1100');
    await fails(send({ ...good, entryDate: addDays(today, 1) }), 400, 'BAD_DATE');
    const early = await balances(`?asOf=${addDays(today, -6)}`);
    const savings = early.accounts.find((a) => a.id === acc('1110'))!;
    expect(savings).toMatchObject({ balanceMinor: 0, todayMinor: 50_000 });

    const month = addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7);
    await journal(`${month}-02`, '1110', '3900', 10);
    const late = await transferOf([['1110', 10]], '1100', { entryDate: `${month}-03` });
    await post(`/businesses/${biz}/period-locks`, { month });
    await fails(send(late), 409, 'PERIOD_LOCKED');
    expect((await balances()).lockedThrough?.slice(0, 7)).toBe(month);
  });

  it('for one location moves what that location’s entries hold', async () => {
    await journal(today, '1110', '3000', 700, loc);
    const body = await transferOf([['1110', 700]], '1100', { locationId: loc });
    expect(body.from[0]!.balanceMinor).toBe(700);
    const made = await ok<Transfer>(send(body));
    const { entry } = await ok<JournalEntryDetail>(
      api('GET', `/journal-entries/${made.entryId}`, owner),
    );
    expect(entry.locationId).toBe(loc);
  });

  it('changed or deleted like any manual entry: the first entry stays as it was', async () => {
    const was = await booked();
    const made = await ok<Transfer>(send(await transferOf([['1110', 50_000]], '1100')));
    const first = await ok<JournalEntryDetail>(
      api('GET', `/journal-entries/${made.entryId}`, owner),
    );
    await post(`/journal-entries/${made.entryId}/delete`, { reason: 'Wrong account' });
    expect(await booked()).toEqual(was);
    const again = await ok<JournalEntryDetail>(
      api('GET', `/journal-entries/${made.entryId}`, owner),
    );
    expect(again.lines).toEqual(first.lines);
    expect(again.cancellation).toMatchObject({ how: 'delete', reason: 'Wrong account' });

    const second = await ok<Transfer>(send(await transferOf([['1120', 20_000]], '1100')));
    await post(`/journal-entries/${second.entryId}/change`, {
      reason: 'Only half',
      entry: {
        entryDate: today,
        description: 'Half of the petty cash',
        locationId: null,
        lines: [
          { accountId: acc('1100'), debitMinor: 10_000, creditMinor: 0 },
          { accountId: acc('1120'), debitMinor: 0, creditMinor: 10_000 },
        ],
      },
    });
    expect(await booked()).toEqual({ ...was, '1100': 10_000, '1120': 10_000 });
  });
});

describe('who may', () => {
  const urls = () => ({
    flow: `/businesses/${biz}/cash-flow?from=${today}&to=${today}`,
    entries: `/businesses/${biz}/cash-flow/entries?from=${today}&to=${today}&line=${acc('4000')}`,
    balances: `/businesses/${biz}/transfer-balances`,
  });
  it('the owner and the bookkeeper; not a manager, nor another organisation', async () => {
    const bookkeeper = await person('Bea', 'bookkeeper');
    const manager = await person('Mo', 'manager');
    const other = await loginAs(ctx.app, ORG_B.ownerEmail, ORG_B.ownerPassword);
    for (const url of Object.values(urls())) {
      expect((await api('GET', url, bookkeeper)).statusCode, url).toBe(200);
      await fails(api('GET', url, manager), 403, 'MISSING_PERMISSION');
      expect((await api('GET', url, other)).statusCode, url).toBeGreaterThanOrEqual(403);
    }
    await account('1110', 'Savings account', 'asset');
    await journal(today, '1110', '3000', 500);
    const body = await transferOf([['1110', 500]], '1100');
    await fails(send(body, manager), 403, 'MISSING_PERMISSION');
    expect((await send(body, other)).statusCode).toBeGreaterThanOrEqual(403);
    expect((await send(body, bookkeeper)).statusCode).toBe(201);
  });
  it('each page has its own permission', async () => {
    const name = 'Books only';
    const role = await post('/roles', {
      name,
      copyOf: 'bookkeeper',
      permissions: ['finance:view', 'finance:cash_flow'],
    });
    const save = (permission: string) =>
      ok(
        api('PUT', `/roles/${role.id}`, owner, {
          name,
          permissions: ['finance:view', permission],
        }),
      );
    const kim = await person('Kim', role.key);
    expect((await api('GET', urls().flow, kim)).statusCode).toBe(200);
    await fails(api('GET', urls().balances, kim), 403, 'MISSING_PERMISSION');
    await save('finance:transfer');
    expect((await api('GET', urls().balances, kim)).statusCode).toBe(200);
    await fails(api('GET', urls().flow, kim), 403, 'MISSING_PERMISSION');
  });
});
