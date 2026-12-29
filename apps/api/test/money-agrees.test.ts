import { schema } from '@tably/db/pg';
import {
  addDays,
  type AssetLine,
  type AssetRegister,
  billTotals,
  type CashFlowReport,
  newId,
  type CustomerLedger,
  type GuestCredit,
  type Invoice,
  type InvoiceList,
  type Quotation,
  type Order,
  type Receipt,
  type ProfitLoss,
  type SalesSummary,
  type SalesTaxReport,
  type SectionReport,
  type StaffAccount,
  type StaffCredit,
  type StaffCreditReport,
  type Shift,
  type SupplierAging,
  type SupplierBill,
  type TransferBalances,
  type TransferRegister,
  type WriteOffRegister,
} from '@tably/domain';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, withTenant } from '../src/db';
import { reconcileAssets } from '../src/finance/assets';
import { reconcileSuppliers } from '../src/finance/payables';
import { reconcileCredit, reconcileSales } from '../src/stock/reconcile-job';
import {
  bearer,
  createTestApp,
  loginAs,
  MANAGER_PIN,
  ORG_A,
  resetDatabase,
  STAFF_PIN,
} from './helpers';

/*
 * Discounts, free items, split bills, part refunds, voids, debts paid and given up, and bills from suppliers with their
 * payments and credit notes, and invoices typed, issued, corrected and withdrawn, in any order: after every step the sales report, the ledger, the drawer, what each guest
 * owes and what is owed to suppliers must say the same, to the cent; and the cash flow statement explains every change of
 * the cash accounts, balance transfers and entries typed by hand among them. Fixed assets are bought, taken from bills and
 * expenses, lose value, and are sold and undone in between: the register is 1500 less 1590.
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

const biz = ORG_A.ids.business;
const loc = ORG_A.ids.location;
let owner: string;
/** A second owner: nobody agrees to their own write-off. */
let olga: string;
let manager: string;
let shift: Shift;
let items: string[];
let guests: string[];
/** Staff accounts: Sam and Max. */
let staffers: string[];
let supplier: string;
let billAccounts: string[];
let taxRate: string;
let today: string;

const api = (method: 'GET' | 'POST' | 'PUT', url: string, token: string, body?: unknown) =>
  ctx.app.inject({ method, url: `/api/v1${url}`, headers: bearer(token), payload: body as never });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function ok<T = any>(res: ReturnType<typeof api>): Promise<T> {
  const r = await res;
  expect(r.statusCode, r.body).toBeLessThan(300);
  return r.json();
}
const post = <T>(url: string, body: unknown, token = manager) =>
  ok<T>(api('POST', url, token, body));

/** Somebody with an account. */
async function newGuest(name: string): Promise<string> {
  const { id } = await post<{ id: string }>(
    `/businesses/${biz}/customers`,
    { name, consent: true },
    owner,
  );
  await ok(api('PUT', `/customers/${id}/credit`, owner, { limitMinor: 1_000_000, dueDays: 30 }));
  return id;
}
/** A staff account, for a waiter called Max as well as for Sam. */
async function staffAccounts(): Promise<string[]> {
  await ok(
    api('PUT', `/businesses/${biz}/staff-credit/settings`, owner, {
      enabled: true,
      limitMinor: 1_000_000,
      dueDays: 30,
    }),
  );
  const { membershipId: max } = await post<{ membershipId: string }>(
    '/staff',
    { displayName: 'Max', roleKey: 'staff', pin: '8642', locationId: loc },
    owner,
  );
  const ids: string[] = [];
  for (const membershipId of [ORG_A.ids.staffMembership, max])
    ids.push(
      (
        await post<{ id: string }>(
          `/businesses/${biz}/staff-credit/accounts`,
          { membershipId, limitMinor: 1_000_000, dueDays: 30 },
          owner,
        )
      ).id,
    );
  return ids;
}
async function merge(keep: string, otherId: string): Promise<string> {
  const { version } = await ok(api('GET', `/customers/${keep}/merge?otherId=${otherId}`, owner));
  await post(`/customers/${keep}/merge`, { otherId, version }, owner);
  return keep;
}

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const second = { email: 'olga@alpha.test', password: 'member-password-1' };
  await post(
    '/staff',
    { displayName: 'Olga', roleKey: 'owner', locationId: null, ...second },
    owner,
  );
  olga = await loginAs(ctx.app, second.email, second.password);
  const id = async (url: string, body: unknown) =>
    (await post<{ id: string }>(url, body, owner)).id;
  const tax = await id(`/businesses/${biz}/tax-categories`, { name: 'Tax', ratePpm: 88_750 });
  taxRate = tax;
  const food = await id(`/businesses/${biz}/menu-categories`, { name: 'Food' });
  items = [];
  // Prices whose tax and shares do not come out even.
  for (const [name, basePriceMinor] of [
    ['Burger', 1_233],
    ['Soup', 707],
    ['Tea', 301],
  ] as const)
    items.push(
      await id(`/businesses/${biz}/menu-items`, {
        categoryId: food,
        taxCategoryId: tax,
        name,
        basePriceMinor,
      }),
    );
  supplier = await id(`/businesses/${biz}/suppliers`, { name: 'CleanCo', expenseOnly: true });
  const forBills = (await ok(api('GET', `/locations/${loc}/bill-accounts`, owner))).accounts as {
    id: string;
    equipment?: boolean;
  }[];
  billAccounts = [
    ...forBills.filter((a) => !a.equipment).slice(0, 3),
    ...forBills.filter((a) => a.equipment),
  ].map((a) => a.id);
  expect(billAccounts).toHaveLength(4);
  guests = [];
  staffers = [];
  for (const name of ['Dana Whitfield', 'Lena Ortiz']) guests.push(await newGuest(name));
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId: ORG_A.manager!.membershipId, pin: MANAGER_PIN },
  });
  manager = res.json().accessToken as string;
  shift = await post(`/locations/${loc}/shifts`, { openingFloatMinor: 10_000 });
  today = (await ok(api('GET', `/customers/${guests[0]}`, owner))).locations[0].today;
});

const balances = async () => {
  const rows = await owners.db
    .select({
      code: schema.accounts.code,
      net: sql<string>`sum(${schema.journalLines.debitMinor} - ${schema.journalLines.creditMinor})`,
    })
    .from(schema.journalLines)
    .innerJoin(schema.accounts, eq(schema.accounts.id, schema.journalLines.accountId))
    .where(eq(schema.accounts.businessId, biz))
    .groupBy(schema.accounts.code);
  const by = new Map(rows.map((r) => [r.code, Number(r.net)]));
  return (code: string) => by.get(code) ?? 0;
};
/** Savings counts as cash: chosen for the account. The others are always cash. */
const CASH = ['1000', '1010', '1020', '1100', '1110'];

/** The cash flow statement against the cash accounts: as a whole, for the venue, and day after day. */
async function cashAgrees(step: string) {
  const held = async (upTo: string, venue: string | null) =>
    Number(
      (
        await owners.db.execute<{ net: string }>(sql`
          select coalesce(sum(l.debit_minor - l.credit_minor), 0) as net from journal_lines l
          join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id
          where a.business_id = ${biz} and a.code in ${CASH} and e.entry_date <= ${upTo}
            and (${venue}::uuid is null or e.location_id = ${venue})`)
      ).rows[0]!.net,
    );
  const changes: number[] = [];
  const yesterday = addDays(today, -1);
  for (const [from, to, venue] of [
    [addDays(today, -45), yesterday, null],
    [today, today, null],
    [addDays(today, -45), today, null],
    [addDays(today, -45), today, loc],
  ] as const) {
    const at = `${step}, cash ${from} to ${to}${venue ? ' at the venue' : ''}`;
    const r = await ok<CashFlowReport>(
      api(
        'GET',
        `/businesses/${biz}/cash-flow?from=${from}&to=${to}${venue ? `&locationId=${venue}` : ''}`,
        owner,
      ),
    );
    const lines = r.sections.flatMap((s) => s.lines).reduce((n, l) => n + l.amountMinor, 0);
    expect(r.opening.totalMinor, at).toBe(await held(addDays(from, -1), venue));
    expect(r.closing.totalMinor, at).toBe(await held(to, venue));
    expect(r.opening.totalMinor + lines, at).toBe(r.closing.totalMinor);
    expect(r.inMinor - r.outMinor, at).toBe(lines);
    expect(r.matches, at).toBe(true);
    changes.push(lines, r.noVenue.changeMinor);
  }
  const [before, , now, , all, noVenue, here] = changes as [number, ...number[]];
  expect(before + now!, step).toBe(all);
  expect(here! + noVenue!, step).toBe(all);
}
const credit = () =>
  ok<GuestCredit>(api('GET', `/businesses/${biz}/guest-credit?filter=all`, owner));
const range = () => `from=${today}&to=${today}`;

/** The customer ledger against account 1050 and supplier bills by age against 2300, as they stood on a day. */
async function debtsAgree(day: string, step: string) {
  const from = addDays(day, -45);
  const at = `${step}, on ${day}`;
  const booked = async (code: string, upTo: string) =>
    Number(
      (
        await owners.db.execute<{ net: string }>(sql`
          select coalesce(sum(l.debit_minor - l.credit_minor), 0) as net from journal_lines l
          join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id
          where a.business_id = ${biz} and a.code = ${code} and e.entry_date <= ${upTo}`)
      ).rows[0]!.net,
    );
  const [ledger, staff, moved, aging] = [
    await ok<CustomerLedger>(
      api('GET', `/businesses/${biz}/customer-ledger?from=${from}&to=${day}`, owner),
    ),
    await ok<StaffCreditReport>(
      api('GET', `/businesses/${biz}/staff-credit-report?from=${from}&to=${day}`, owner),
    ),
    await ok<TransferRegister>(
      api('GET', `/businesses/${biz}/credit-transfers?from=${from}&to=${day}`, owner),
    ),
    await ok<SupplierAging>(api('GET', `/businesses/${biz}/supplier-aging?asOf=${day}`, owner)),
  ];
  expect(ledger.totals.openingMinor, at).toBe(await booked('1050', addDays(from, -1)));
  expect(ledger.totals.closingMinor, at).toBe(await booked('1050', day));
  expect(ledger.books.matches, at).toBe(true);
  // What staff owe is on its own account, and a debt that moved is still the same debt.
  expect(staff.totals.openingMinor, at).toBe(await booked('1060', addDays(from, -1)));
  expect(staff.totals.closingMinor, at).toBe(await booked('1060', day));
  expect(staff.books.matches, at).toBe(true);
  expect([ledger.totals.movedMinor, staff.totals.movedMinor], at).toEqual([0, 0]);
  expect(moved.matches, at).toBe(true);
  // The write-off register: the ledgers' columns, and account 6600 with what was typed there by hand.
  const register = await ok<WriteOffRegister>(
    api('GET', `/businesses/${biz}/write-offs?from=${from}&to=${day}`, owner),
  );
  expect(register.totals.costMinor, at).toBe(
    ledger.totals.writtenOffMinor + staff.totals.writtenOffMinor,
  );
  expect(
    register.rows.reduce((n, r) => n + r.amountMinor, 0),
    at,
  ).toBe(register.totals.costMinor);
  expect(register.books.balanceMinor, at).toBe(
    (await booked('6600', day)) - (await booked('6600', addDays(from, -1))),
  );
  expect(register.books.registerMinor + register.books.typedMinor, at).toBe(
    register.books.balanceMinor,
  );
  expect(register.books.matches, at).toBe(true);
  expect(aging.totals.totalMinor, at).toBe(0 - (await booked('2300', day)));
  expect(aging.books, at).toMatchObject({ typedMinor: 0, matches: true });
  return ledger;
}

/** Sales of a span against the profit and loss and account 2100, and the same by part of the venue. */
async function salesAgree(from: string, to: string, step: string) {
  const at = `${step}, sales ${from} to ${to}`;
  const q = `from=${from}&to=${to}`;
  const { current, matchesLedger } = await ok<{ current: SalesSummary; matchesLedger: boolean }>(
    api('GET', `/businesses/${biz}/sales-summary?${q}`, owner),
  );
  expect(matchesLedger, at).toBe(true);
  const pl = await ok<ProfitLoss>(api('GET', `/businesses/${biz}/profit-loss?${q}`, owner));
  expect(current.netMinor, at).toBe(pl.revenueMinor[0]);
  const sections = await ok<SectionReport>(
    api('GET', `/businesses/${biz}/sales-sections?${q}`, owner),
  );
  expect([sections.netMinor, sections.taxMinor], at).toEqual([current.netMinor, current.taxMinor]);
  const taxes = await ok<SalesTaxReport>(
    api('GET', `/businesses/${biz}/sales-tax?month=${to.slice(0, 7)}`, owner),
  );
  expect(taxes.matchesLedger, at).toBe(true);
}

/** The register of fixed assets, with what is on 1500 and not in it yet, against the two accounts on a day. */
async function assetsAgree(day: string, step: string) {
  const at = `${step}, assets on ${day}`;
  const { rows } = await owners.db.execute<{ code: string; net: string }>(sql`
    select a.code, coalesce(sum(l.debit_minor - l.credit_minor), 0) as net from journal_lines l
    join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id
    where a.business_id = ${biz} and a.code in ('1500', '1590') and e.entry_date <= ${day} group by a.code`);
  const booked = (code: string) => Number(rows.find((r) => r.code === code)?.net ?? 0);
  const r = await ok<AssetRegister>(
    api('GET', `/businesses/${biz}/fixed-assets?asOf=${day}`, owner),
  );
  expect(r.books!.matches, at).toBe(true);
  expect(r.totals.costMinor + r.books!.notInRegisterMinor, at).toBe(booked('1500'));
  expect(r.totals.lostMinor, at).toBe(0 - booked('1590'));
  expect(
    r.rows.reduce((n, a) => n + a.leftMinor, 0),
    at,
  ).toBe(r.totals.leftMinor);
  return r;
}

async function everythingAgrees(step: string) {
  const staff = await ok<StaffCredit>(api('GET', `/businesses/${biz}/staff-credit`, owner));
  const [books, owed, sales, discounts, paid, x, suppliers] = [
    await balances(),
    await credit(),
    await ok<SalesSummary & { matchesLedger: boolean }>(
      api('GET', `/businesses/${biz}/sales-summary?${range()}`, owner),
    ),
    await ok(api('GET', `/businesses/${biz}/discounts-given?${range()}`, owner)),
    await ok(api('GET', `/businesses/${biz}/payments?${range()}`, owner)),
    await ok(api('GET', `/shifts/${shift.id}/report`, manager)),
    await ok(api('GET', `/businesses/${biz}/supplier-balances`, owner)),
  ];
  expect(owed, step).toMatchObject({ matchesBooks: true, booksMinor: books('1050') });
  expect(
    owed.rows.reduce((n, r) => n + r.owedMinor, 0),
    step,
  ).toBe(owed.tiles.owedMinor);
  expect(staff, step).toMatchObject({ matchesBooks: true, booksMinor: books('1060') });
  expect(
    staff.rows.reduce((n, r) => n + r.owedMinor, 0),
    step,
  ).toBe(staff.tiles.owedMinor);
  expect(sales.matchesLedger, step).toBe(true);
  expect(paid.matchesSales, step).toBe(true);
  expect(discounts.ledgerMinor, step).toBe(books('4900'));
  expect(discounts.amountMinor, step).toBe(books('4900'));
  expect(
    suppliers.balances.reduce((n: number, s: { owedMinor: number }) => n + s.owedMinor, 0),
    step,
  ).toBe(0 - books('2300'));
  expect(suppliers.books, step).toMatchObject({
    typedMinor: 0,
    balanceMinor: 0 - books('2300'),
    matches: true,
  });
  // The same on a day gone by, and every guest as on the credit page (which counts bills still open too).
  for (const n of [-40, -1]) await debtsAgree(addDays(today, n), step);
  await salesAgree(addDays(today, -45), addDays(today, -1), step);
  await salesAgree(addDays(today, -45), today, step);
  // What is still owed on invoices, and on bills: together what the credit page says.
  const invoices = await ok<InvoiceList>(
    api('GET', `/businesses/${biz}/invoices?from=${addDays(today, -45)}&to=${today}`, owner),
  );
  expect(
    invoices.rows.reduce((n, i) => n + (i.kind === 'sale' ? (i.leftMinor ?? 0) : 0), 0),
    step,
  ).toBe(invoices.tiles.toPayMinor);
  const ledger = await debtsAgree(today, step);
  expect(ledger.onOpenBillsMinor, step).toBe(owed.onOpenBillsMinor);
  if (ledger.onOpenBillsMinor === 0)
    expect(new Map(ledger.rows.map((r) => [r.customerId, r.closingMinor])), step).toEqual(
      new Map(
        owed.rows
          .filter((r) => ledger.rows.some((l) => l.customerId === r.customerId))
          .map((r) => [r.customerId, r.owedMinor]),
      ),
    );
  for (const n of [-40, -20, 0]) await assetsAgree(addDays(today, n), step);
  await cashAgrees(step);
  const expected = x.shift.expectedMinor as number;
  // Cash of bills not closed yet is in the drawer, not in the books.
  const [open] = (
    await owners.db.execute<{ n: string }>(sql`
      select coalesce(sum(p.amount_minor + p.tip_minor), 0) as n from payments p
      join orders o on o.id = p.order_id and o.status = 'open' where p.method = 'cash'`)
  ).rows;
  expect(expected - 10_000 - Number(open!.n), step).toBe(books('1000'));
  await withTenant(owners.db, ORG_A.ids.org, async (tx) => {
    expect(await reconcileSales(tx, biz), step).toEqual([]);
    expect(await reconcileCredit(tx, biz), step).toEqual([]);
    expect(await reconcileSuppliers(tx, biz), step).toEqual([]);
    expect(await reconcileAssets(tx, biz), step).toEqual([]);
  });
  return { books, owed };
}

async function order(quantities: readonly number[]): Promise<Order> {
  const o = await post<Order>('/orders', { locationId: loc, type: 'takeaway', covers: 1 });
  for (const [i, quantity] of quantities.entries())
    if (quantity > 0)
      await post(`/orders/${o.id}/lines`, { menuItemId: items[i], quantity, course: 1 });
  return (await post<{ order: Order }>(`/orders/${o.id}/send`, {})).order;
}
const pay = (o: Order, method: string, amountMinor: number, guest = 0, tipMinor = 0) =>
  post<{ order: Order }>(`/orders/${o.id}/payments`, {
    method,
    amountMinor,
    ...(method === 'account' ? { customerId: [...guests, ...staffers][guest] } : { tipMinor }),
    ...(method === 'cash' ? { tenderedMinor: amountMinor + tipMinor } : {}),
  }).then((r) => r.order);
const refund = (o: Order, body: object) =>
  api('POST', `/orders/${o.id}/refunds`, manager, { reason: 'Cold', ...body });
const owes = async (guest: number) =>
  (await credit()).rows.find((r) => r.customerId === guests[guest])!.owedMinor;

describe('one bill, several ways to pay it', () => {
  it('goes back to both accounts it was shared by, not to one of them', async () => {
    let o = await order([1, 0, 0]);
    const half = Math.floor(o.totalMinor / 2);
    o = await pay(o, 'account', half, 0);
    o = await pay(o, 'account', o.balanceMinor, 1);
    expect(o.status).toBe('paid');
    const { refunds } = await ok(refund(o, { method: 'account' }));
    expect(refunds).toHaveLength(2);
    expect([await owes(0), await owes(1)]).toEqual([0, 0]);
    const { books } = await everythingAgrees('refund of a shared bill');
    for (const code of ['1050', '2100', '4000']) expect(books(code), code).toBe(0);
  });

  it('gives the cash back in cash and takes the rest off the account', async () => {
    let o = await order([2, 1, 0]);
    o = await post(`/orders/${o.id}/discount`, {
      discountId: null,
      kind: 'percent',
      value: 125_000,
      reason: 'Long wait',
    });
    o = await pay(o, 'cash', 1_000, 0, 200);
    o = await pay(o, 'account', o.balanceMinor, 0);
    const r = await refund(o, { method: 'account' });
    expect(r.json().error.code).toBe('REFUND_TO_MONEY');
    const { refunds, order: after } = await ok(refund(o, { method: 'cash', includeTips: true }));
    expect(refunds).toMatchObject([
      { method: 'cash', amountMinor: 1_000, tipMinor: 200 },
      { method: 'account', amountMinor: o.totalMinor - 1_000, tipMinor: 0 },
    ]);
    expect(after.lines.map((l: { refundedQuantity: number }) => l.refundedQuantity)).toEqual([
      2, 1,
    ]);
    expect(await owes(0)).toBe(0);
    const { books } = await everythingAgrees('refund of cash and credit');
    for (const code of ['1000', '1050', '2100', '2200', '4000', '4900'])
      expect(books(code), code).toBe(0);
    expect((await refund(o, { method: 'cash' })).json().error.code).toBe('NOTHING_TO_REFUND');
  });
});

describe('a debt', () => {
  const pays = (amountMinor: number, id = newId(), guest = 0) =>
    api('POST', `/shifts/${shift.id}/cash`, manager, {
      kind: 'in',
      amountMinor,
      id,
      customerId: guests[guest],
    });

  it('is taken in cash at the till, once, by staff, and never more than is owed', async () => {
    const o = await order([1, 0, 0]);
    await pay(o, 'account', o.totalMinor);
    const staff = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/pin-login',
        headers: { 'x-device-token': ORG_A.deviceToken },
        payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
      })
    ).json().accessToken as string;
    expect((await pays(o.totalMinor + 1)).json().error.code).toBe('MORE_THAN_OWED');
    const body = { kind: 'in', amountMinor: 500, id: newId(), customerId: guests[0] };
    const twice = await Promise.all([
      api('POST', `/shifts/${shift.id}/cash`, staff, body),
      api('POST', `/shifts/${shift.id}/cash`, staff, body),
    ]);
    expect(twice.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(twice[1]!.json().movements).toMatchObject([
      { kind: 'in', amountMinor: 500, reason: 'Guest credit paid' },
    ]);
    // The whole of it from the till and from HQ at the same moment: one of them is refused.
    const left = o.totalMinor - 500;
    const race = await Promise.all([
      pays(left),
      api('POST', `/customers/${guests[0]}/credit/payments`, owner, {
        id: newId(),
        amountMinor: left,
        paidOn: today,
        method: 'bank',
        locationId: loc,
      }),
    ]);
    expect(race.map((r) => r.statusCode < 300).sort()).toEqual([false, true]);
    expect(await owes(0)).toBe(0);
    await everythingAgrees('debt paid');
    // Not through an account that is not there.
    expect((await pays(1)).json().error.code).toBe('MORE_THAN_OWED');
    const plain = { kind: 'out', amountMinor: 1, reason: 'x', customerId: guests[0], id: newId() };
    expect((await api('POST', `/shifts/${shift.id}/cash`, manager, plain)).statusCode).toBe(400);
  });

  it('recorded by mistake can still be undone after the drawer was counted and closed', async () => {
    const o = await order([1, 0, 0]);
    await pay(o, 'account', o.totalMinor);
    const id = newId();
    await ok(pays(1_000, id));
    // The cash was never there: the drawer closes $10.00 short.
    await post(`/shifts/${shift.id}/count`, { count: { '10000': 1 } });
    await post(`/shifts/${shift.id}/close`, {});
    expect((await balances())('6100')).toBe(1_000);
    await post(`/guest-credit-entries/${id}/undo`, { reason: 'Never paid' }, owner);
    expect(await owes(0)).toBe(o.totalMinor);
    const books = await balances();
    expect([books('6100'), books('1000'), books('1050')]).toEqual([0, 0, o.totalMinor]);
    expect((await credit()).matchesBooks).toBe(true);
  });

  it('sent again with another amount, or after it was undone, is not taken for the same one', async () => {
    const o = await order([1, 0, 0]);
    await pay(o, 'account', o.totalMinor);
    const id = newId();
    const send = (amountMinor: number) =>
      api('POST', `/customers/${guests[0]}/credit/payments`, owner, {
        id,
        amountMinor,
        paidOn: today,
        method: 'bank',
        locationId: loc,
      });
    await ok(send(500));
    await ok(send(500));
    expect((await send(600)).json().error.code).toBe('ID_TAKEN');
    await post(`/guest-credit-entries/${id}/undo`, { reason: 'Mistake' }, owner);
    expect((await send(500)).json().error.code).toBe('ALREADY_UNDONE');
    expect(await owes(0)).toBe(o.totalMinor);
  });
});

describe('credit paid back', () => {
  const back = (body: object = {}, token = owner, guest = guests[0]) =>
    api('POST', `/customers/${guest}/credit/payouts`, token, {
      id: newId(),
      amountMinor: 1_000,
      paidOn: today,
      method: 'cash',
      locationId: loc,
      ...body,
    });
  /** A bill on the account, paid, then given back to the account: that much in credit. */
  async function inCredit() {
    const o = await order([1, 0, 0]);
    await pay(o, 'account', o.totalMinor);
    await ok(
      api('POST', `/customers/${guests[0]}/credit/payments`, owner, {
        id: newId(),
        amountMinor: o.totalMinor,
        paidOn: today,
        method: 'cash',
        locationId: loc,
      }),
    );
    await ok(refund(o, { method: 'account' }));
    expect(await owes(0)).toBe(-o.totalMinor);
    return o.totalMinor;
  }

  it('leaves the drawer once, by an owner only, and never more than the credit', async () => {
    const had = await inCredit();
    const refused = async (res: ReturnType<typeof api>, code: string) =>
      expect((await res).json().error.code).toBe(code);
    await refused(back({}, manager), 'FORBIDDEN');
    await refused(back({ amountMinor: had + 1 }), 'MORE_THAN_CREDIT');
    await refused(back({}, owner, guests[1]), 'MORE_THAN_CREDIT');
    await refused(back({ method: 'card' }), 'VALIDATION_ERROR');
    const id = newId();
    const twice = await Promise.all([back({ id }), back({ id })]);
    expect(twice.map((r) => r.statusCode)).toEqual([201, 201]);
    await refused(back({ id, amountMinor: 999 }), 'ID_TAKEN');
    expect(await owes(0)).toBe(1_000 - had);
    const { books } = await everythingAgrees('paid back in cash');
    expect(books('1000')).toBe(had - 1_000);
    // The rest twice at the same moment, by bank: one of them is refused.
    const rest = { amountMinor: had - 1_000, method: 'bank' };
    const race = await Promise.all([back(rest), back(rest)]);
    expect(race.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(await owes(0)).toBe(0);
    expect((await everythingAgrees('all paid back')).books('1100')).toBe(1_000 - had);
    const [n] = (
      await owners.db.execute<{ n: number }>(
        sql`select count(*)::int as n from journal_entries where source_type = 'guest_credit_payout'`,
      )
    ).rows;
    expect(n!.n).toBe(2);
    // Recorded by mistake: the cash goes back into the drawer.
    const undo = `/guest-credit-entries/${id}/undo`;
    const reason = { reason: 'Not collected' };
    expect((await api('POST', undo, manager, reason)).json().error.code).toBe('FORBIDDEN');
    await ok(api('POST', undo, owner, reason));
    expect(await owes(0)).toBe(-1_000);
    expect((await everythingAgrees('payout undone')).books('1000')).toBe(had);
  });

  it('needs an open, uncounted drawer with that much cash in it, and can be undone after the count', async () => {
    const had = await inCredit();
    await post(`/shifts/${shift.id}/cash`, {
      kind: 'out',
      amountMinor: 10_000 + had - 500,
      reason: 'Safe',
    });
    expect((await back()).json().error.code).toBe('NOT_ENOUGH_CASH');
    const id = newId();
    await ok(back({ id, amountMinor: 400 }));
    // The $4.00 never left: the drawer is over by it.
    await post(`/shifts/${shift.id}/count`, { count: { '100': 5 } });
    expect((await back({ amountMinor: 1 })).json().error.code).toBe('DRAWER_COUNTED');
    await post(`/shifts/${shift.id}/close`, {});
    expect((await back({ amountMinor: 1 })).json().error.code).toBe('NO_OPEN_SHIFT');
    expect((await balances())('6100')).toBe(-400);
    await post(`/guest-credit-entries/${id}/undo`, { reason: 'Kept' }, owner);
    expect(await owes(0)).toBe(-had);
    expect((await credit()).matchesBooks).toBe(true);
    expect((await balances())('6100')).toBe(0);
  });
});

describe('two copies of one guest', () => {
  it('that shared a bill: a refund goes back to the one that was kept', async () => {
    let o = await order([2, 0, 0]);
    o = await pay(o, 'account', 1_000, 0);
    o = await pay(o, 'account', o.balanceMinor, 1);
    const [keep, copy] = [guests[0]!, guests[1]!];
    await merge(keep, copy);
    expect(await owes(0)).toBe(o.totalMinor);
    const seen = await ok<Order>(api('GET', `/orders/${o.id}`, manager));
    expect(seen.payments.map((p) => [p.customerId, p.customerName])).toEqual([
      [keep, 'Dana Whitfield'],
      [keep, 'Dana Whitfield'],
    ]);
    const { refunds } = await ok(refund(o, { method: 'account' }));
    expect(refunds).toMatchObject([{ customerId: keep, amountMinor: o.totalMinor }]);
    expect(await owes(0)).toBe(0);
    await everythingAgrees('refund after a merge');
  });
});

describe('any order of things', () => {
  /** The same numbers for the same seed, so a failure can be run again. */
  function dice(seed: number) {
    let a = seed;
    const next = () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
    const upTo = (n: number) => Math.floor(next() * n);
    return { upTo, one: <T>(list: readonly T[]) => list[upTo(list.length)]! };
  }
  /** What a step may answer when it asks for something the rules refuse. */
  const REFUSALS = [
    'NOTHING_TO_MOVE',
    'ALREADY_REFUNDED',
    'ALREADY_REGISTERED',
    'ASSET_REGISTERED',
    'BEFORE_LAST_ENTRY',
    'ALREADY_INVOICED',
    'ALREADY_WAITING',
    'CREDIT_EXISTS',
    'PAYMENT_EXISTS',
    'ALREADY_PAID',
    'BELOW_PAID',
    'HAS_PAYMENTS',
    'MORE_THAN_CREDIT',
    'MORE_THAN_LINE',
    'MORE_THAN_OWED',
    'NOTHING_LEFT',
    'NOTHING_ON_ACCOUNT',
    'NOTHING_TO_REFUND',
    'NOT_ENOUGH_CASH',
    'NOT_ON_ACCOUNT',
    'OVERPAYMENT',
    'REFUND_TO_ACCOUNT',
    'REFUND_TO_MONEY',
  ];
  it.each([1, 2, 3, 4])(
    'keeps the books, the reports and the balances together (%i)',
    async (seed) => {
      const { upTo, one } = dice(seed);
      staffers = await staffAccounts();
      const staffOwes = async (id: string) =>
        (await ok<StaffAccount>(api('GET', `/staff-accounts/${id}`, owner))).owedMinor;
      const more = new Map<string, string>();
      for (const [code, name, type, cashFlow] of [
        ['1110', 'Savings account', 'asset', 'cash'],
        ['2500', 'Bank loan', 'liability', 'financing'],
      ] as const) {
        const a = await post<{ id: string }>(
          `/businesses/${biz}/accounts`,
          { code, name, type },
          owner,
        );
        more.set(code, a.id);
        await ok(
          ctx.app.inject({
            method: 'PATCH',
            url: `/api/v1/accounts/${a.id}`,
            headers: bearer(owner),
            payload: { cashFlow },
          }),
        );
      }
      const transferable = () =>
        ok<TransferBalances>(api('GET', `/businesses/${biz}/transfer-balances`, owner));
      for (const a of (await transferable()).accounts) more.set(a.code, a.id);
      // Typed by hand, and never transferred: write-offs count here too.
      const chart = await ok(api('GET', `/businesses/${biz}/accounts`, owner));
      for (const code of ['6600', '4000', '4020', '1500', '6520'])
        more.set(code, chart.accounts.find((a: { code: string }) => a.code === code).id);
      const bills: string[] = [];
      const entries: string[] = [];
      const asked: string[] = [];
      const moves: string[] = [];
      const assets: string[] = [];
      const sales: string[] = [];
      const owing: SupplierBill[] = [];
      const issued: string[] = [];
      const documents: string[] = [];
      const invoiceOf = (id: string) => ok<Invoice>(api('GET', `/invoices/${id}`, owner));
      const done: string[] = [];
      const attempt = async (res: ReturnType<typeof api>) => {
        const r = await res;
        if (r.statusCode >= 300) expect(REFUSALS, r.body).toContain(r.json().error.code);
        done.push(`${r.statusCode < 300 ? 'ok' : r.json().error.code}`);
        return r.statusCode < 300;
      };
      const get = (id: string) => ok<Order>(api('GET', `/orders/${id}`, manager));
      const live = (o: Order) => o.lines.filter((l) => l.status !== 'void');
      const steps: Record<string, () => Promise<unknown>> = {
        sell: async () => {
          let o = await order([1 + upTo(3), upTo(3), upTo(4)]);
          if (upTo(2))
            await attempt(
              api('POST', `/orders/${o.id}/discount`, manager, {
                lineId: upTo(2) ? live(o)[0]!.id : null,
                discountId: null,
                ...(upTo(2)
                  ? { kind: 'percent', value: 10_000 * (1 + upTo(60)) }
                  : { kind: 'amount', value: 1 + upTo(900) }),
                reason: 'Long wait',
              }),
            );
          if (upTo(3) === 0)
            await attempt(
              api('POST', `/orders/${o.id}/comps`, manager, {
                lines: [{ lineId: live(o)[0]!.id, quantity: 1 }],
                reason: 'Regular guest',
              }),
            );
          o = await get(o.id);
          for (
            let ways = 1 + upTo(3);
            ways > 0 && o.status === 'open' && o.balanceMinor > 0;
            ways--
          ) {
            const amount = ways === 1 ? o.balanceMinor : 1 + upTo(o.balanceMinor);
            const method = one(['cash', 'card', 'account', 'account']);
            o = await pay(o, method, amount, upTo(4), method === 'account' ? 0 : upTo(300));
            // Something taken off a bill that is paid in part.
            if (o.status === 'open' && live(o).length > 1 && upTo(3) === 0) {
              await attempt(
                api('POST', `/orders/${o.id}/lines/${live(o).at(-1)!.id}/void`, manager, {
                  version: o.version,
                  reason: 'Wrong dish',
                }),
              );
              o = await get(o.id);
            }
          }
          // What was paid may be all that is left after a void: then the bill is only closed.
          if (o.status === 'open' && o.balanceMinor === 0) await post(`/orders/${o.id}/close`, {});
          else if (o.status === 'open') o = await pay(o, 'card', o.balanceMinor);
          bills.push(o.id);
        },
        // Two bills that change items, are joined and go to somebody else: not a cent more or less, and nothing posted.
        shuffle: async () => {
          const reductions = async (o: Order) => {
            if (upTo(2))
              await attempt(
                api('POST', `/orders/${o.id}/discount`, manager, {
                  lineId: upTo(2) ? live(o)[0]!.id : null,
                  discountId: null,
                  ...(upTo(2)
                    ? { kind: 'percent', value: 10_000 * (1 + upTo(60)) }
                    : { kind: 'amount', value: 1 + upTo(900) }),
                  reason: 'Long wait',
                }),
              );
            if (upTo(3) === 0)
              await attempt(
                api('POST', `/orders/${o.id}/comps`, manager, {
                  lines: [{ lineId: live(o).at(-1)!.id, quantity: 1 }],
                  reason: 'Regular guest',
                }),
              );
            return get(o.id);
          };
          let a = await reductions(await order([1 + upTo(4), upTo(3), 1 + upTo(4)]));
          let b = await reductions(await order([1 + upTo(3), upTo(2), upTo(3)]));
          const codes = ['1000', '1010', '1050', '1060', '2100', '2200', '4000', '4900'];
          const before = await balances();
          /** Both bills together. Tax is worked out per line, so a line cut in two may differ by its one cent. */
          const both = () => {
            const [net, tax, total] = (['subtotalMinor', 'taxMinor', 'totalMinor'] as const).map(
              (key) => a[key] + b[key],
            ) as [number, number, number];
            expect(total).toBe(net + tax);
            return { net, tax };
          };
          let was = both();
          const same = (step: string, cut = false) => {
            const now = both();
            const say = `seed ${seed}, ${step} after ${done.join(' ')}`;
            expect(now.net, say).toBe(was.net);
            expect(Math.abs(now.tax - was.tax), say).toBeLessThanOrEqual(cut ? 1 : 0);
            was = now;
          };
          for (let n = upTo(4); n > 0; n--) {
            const back = upTo(2) === 1;
            const [from, to] = back ? [b, a] : [a, b];
            const line = one(live(from));
            const quantity = 1 + upTo(line.quantity);
            if (live(from).length === 1 && quantity === line.quantity) continue;
            const moved = await post<{ from: Order; to: Order }>(`/orders/${from.id}/move-items`, {
              id: newId(),
              version: from.version,
              lines: [{ lineId: line.id, quantity }],
              toOrderId: to.id,
              toVersion: to.version,
            });
            [a, b] = back ? [moved.to, moved.from] : [moved.from, moved.to];
            same('items moved', quantity < line.quantity);
          }
          if (upTo(2)) {
            b = await post<Order>(`/orders/${a.id}/merge`, {
              id: newId(),
              toOrderId: b.id,
              version: a.version,
              toVersion: b.version,
            });
            a = await get(a.id);
            expect([a.status, a.totalMinor]).toEqual(['void', 0]);
            same('joined');
          }
          for (const code of codes) expect((await balances())(code), code).toBe(before(code));
          for (const o of [a, b]) {
            if (o.status !== 'open') continue;
            if (o.balanceMinor > 0)
              await pay(o, one(['cash', 'card', 'account']), o.balanceMinor, upTo(4));
            else await post(`/orders/${o.id}/close`, {});
            bills.push(o.id);
          }
        },
        // On paper, with a second currency that changes: only a line to read.
        print: async () => {
          if (!bills.length) return;
          const url = `/businesses/${biz}/second-currency`;
          const before = await balances();
          await ok(
            api('PUT', `${url}/rate`, owner, {
              rateMilli: 1 + upTo(900_000),
              confirmJump: true,
            }),
          );
          await ok(api('PUT', url, owner, { enabled: upTo(4) > 0, step: one([1, 100, 5000]) }));
          const id = one(bills);
          const was = await get(id);
          const r = await post<Receipt>(`/orders/${id}/receipt/printing`, {});
          expect(r.second?.kept ?? true).toBe(true);
          const again = await post<Receipt>(`/orders/${id}/receipt/printing`, {});
          if (r.second) expect(again.second).toEqual(r.second);
          // Kept: that a paid bill was printed (the next one says COPY). Nothing else.
          expect(await get(id)).toEqual({
            ...was,
            receiptPrintedAt: was.receiptPrintedAt ?? expect.any(String),
          });
          for (const code of ['1000', '1010', '1050', '2100'])
            expect((await balances())(code)).toBe(before(code));
        },
        refund: async () => {
          if (!bills.length) return;
          const o = await get(one(bills));
          const some = o.lines.filter(
            (l) =>
              l.status !== 'void' &&
              l.quantity -
                l.refundedQuantity -
                (l.comps ?? []).reduce((n, c) => n + c.quantity, 0) >
                0,
          );
          const all = upTo(3) === 0;
          if (!some.length) return;
          await attempt(
            refund(o, {
              method: one(['cash', 'card', 'account']),
              ...(all
                ? { includeTips: upTo(2) === 1 }
                : { lines: [{ lineId: one(some).id, quantity: 1 }] }),
            }),
          );
        },
        debt: async () => {
          const id = newId();
          const guest = upTo(2);
          const amountMinor = Math.max(1, upTo(Math.max(1, await owes(guest)) + 100));
          const method = one(['bank', 'card', 'cash']);
          const taken = upTo(2)
            ? await attempt(
                api('POST', `/shifts/${shift.id}/cash`, manager, {
                  kind: 'in',
                  amountMinor,
                  id,
                  customerId: guests[guest],
                }),
              )
            : await attempt(
                api('POST', `/customers/${guests[guest]}/credit/payments`, owner, {
                  id,
                  amountMinor,
                  // Entered later than it was paid, sometimes over a month end.
                  paidOn: method === 'cash' ? today : addDays(today, one([0, -1, -40])),
                  method,
                  locationId: loc,
                }),
              );
          if (taken) entries.push(id);
        },
        // A colleague pays back: in HQ, or in cash at the till to somebody else.
        staffDebt: async () => {
          const id = newId();
          const who = one(staffers);
          const amountMinor = 1 + upTo((await staffOwes(who)) + 100);
          if (
            await attempt(
              upTo(2)
                ? api('POST', `/shifts/${shift.id}/cash`, manager, {
                    kind: 'in',
                    amountMinor,
                    id,
                    customerId: who,
                  })
                : api('POST', `/staff-accounts/${who}/payments`, owner, {
                    id,
                    amountMinor,
                    paidOn: addDays(today, one([0, -1, -40])),
                    method: one(['bank', 'card']),
                    locationId: loc,
                  }),
            )
          )
            entries.push(id);
        },
        // Part of a debt goes to the other one: asked by one owner, answered by the other, sent twice, sometimes undone.
        move: async () => {
          const staff = upTo(2) === 1;
          const [from, to] = one([
            [0, 1],
            [1, 0],
          ] as const).map((i) => (staff ? staffers : guests)[i]!) as [string, string];
          const total = async () => {
            const b = await balances();
            return [b('1050'), b('1060')];
          };
          const before = await total();
          if (moves.length && upTo(3) === 0) {
            const gone = moves.pop()!;
            const undo = () =>
              api('POST', `/credit-transfers/${gone}/undo`, owner, { reason: 'Mistake' });
            if (await attempt(undo()))
              expect((await undo()).json().error.code).toBe('ALREADY_UNDONE');
          } else {
            const owed = staff
              ? await staffOwes(from)
              : (await credit()).rows.find((r) => r.customerId === from)!.owedMinor;
            const id = newId();
            const url = staff
              ? `/staff-accounts/${from}/transfers`
              : `/customers/${from}/credit/transfers`;
            const form = {
              id,
              toId: to,
              amountMinor: 1 + upTo(Math.max(0, owed) + 20),
              reason: 'Shared table',
            };
            if (await attempt(api('POST', url, olga, form))) {
              expect(
                (await api('POST', `/credit-transfers/${id}/approve`, olga)).json().error.code,
              ).toBe('OWN_REQUEST');
              const yes = () => api('POST', `/credit-transfers/${id}/approve`, owner);
              await ok(yes());
              expect((await yes()).json().error.code).toBe('ALREADY_DECIDED');
              moves.push(id);
            }
          }
          expect(await total()).toEqual(before);
        },
        writeOff: async () => {
          const id = newId();
          const guest = upTo(2);
          const staff = upTo(3) === 0;
          const amountMinor = 1 + upTo(400);
          const before = await balances();
          if (
            await attempt(
              api(
                'POST',
                staff
                  ? `/staff-accounts/${staffers[guest]}/write-offs`
                  : `/customers/${guests[guest]}/credit/write-offs`,
                olga,
                {
                  id,
                  amountMinor,
                  reason: 'Moved away',
                },
              ),
            )
          )
            asked.push(id);
          expect((await balances())('6600')).toBe(before('6600'));
        },
        // The other owner answers, twice as often as not; or whoever asked takes it back.
        decide: async () => {
          const id = asked.pop();
          if (!id) return;
          const url = `/write-off-requests/${id}`;
          const how = one(['approve', 'approve', 'approve', 'reject', 'withdraw']);
          expect((await api('POST', `${url}/approve`, olga, {})).json().error.code).toBe(
            'OWN_REQUEST',
          );
          const send = () =>
            api(
              'POST',
              `${url}/${how}`,
              how === 'withdraw' ? olga : owner,
              how === 'reject' ? { reason: 'No' } : {},
            );
          if (!(await attempt(send()))) return void asked.push(id);
          if (how === 'approve') entries.push(id);
          if (upTo(2)) expect((await send()).json().error.code).toBe('ALREADY_DECIDED');
        },
        payout: async () => {
          const id = newId();
          const guest = upTo(2);
          const inCredit = Math.max(0, -(await owes(guest)));
          if (
            await attempt(
              api('POST', `/customers/${guests[guest]}/credit/payouts`, owner, {
                id,
                amountMinor: 1 + upTo(inCredit + 20),
                paidOn: today,
                method: one(['bank', 'cash']),
                locationId: loc,
              }),
            )
          )
            entries.push(id);
        },
        // A supplier's bill in lines, sent twice as often as not.
        supplierBill: async () => {
          const lines = Array.from({ length: 1 + upTo(4) }, (_, i) => ({
            description: `Line ${i + 1}`,
            accountId: one(billAccounts),
            qtyMilli: 1 + upTo(20_000),
            unitPriceMinor: 1 + upTo(3_000),
            ...(upTo(2) ? { discountPpm: 1_000 * upTo(900) } : {}),
            taxRatePpm: one([0, 88_750, 62_500]),
          }));
          const invoiceTotalMinor = billTotals(lines).totalMinor;
          if (invoiceTotalMinor === 0) return;
          const form = {
            id: newId(),
            supplierId: supplier,
            billDate: addDays(today, one([0, 0, -1, -40, -100])),
            invoiceTotalMinor,
            lines,
          };
          for (let times = 1 + upTo(2); times > 0; times--)
            owing.push(await post(`/locations/${loc}/supplier-bills`, form, owner));
        },
        settleBill: async () => {
          if (!owing.length) return;
          const bill = one(owing);
          const form = { id: newId(), amountMinor: 1 + upTo(bill.totalMinor + 50) };
          const line = one(bill.lines);
          const url = `/supplier-bills/${bill.id}`;
          for (let times = 1 + upTo(2); times > 0; times--)
            await attempt(
              upTo(2)
                ? api('POST', `${url}/payments`, owner, { ...form, method: one(['bank', 'cash']) })
                : api('POST', `${url}/credits`, owner, {
                    ...form,
                    amountMinor: 1 + upTo(line.totalMinor + 20),
                    billLineId: line.id,
                    reason: 'Short',
                  }),
            );
        },
        // A typed invoice: the draft moves nothing, issuing posts it once however often it is sent.
        invoice: async () => {
          const lines = Array.from({ length: 1 + upTo(4) }, (_, i) => ({
            description: `Line ${i + 1}`,
            accountId: more.get(one(['4000', '4020']))!,
            qtyMilli: 1 + upTo(20_000),
            unitPriceMinor: 100 + upTo(3_000),
            ...(upTo(2) ? { discountPpm: 1_000 * upTo(900) } : {}),
            taxCategoryId: one([null, taxRate]),
          }));
          const before = await balances();
          const guest = guests[upTo(2)]!;
          const body = {
            id: newId(),
            kind: 'sale',
            customerId: guest,
            locationId: loc,
            theirOrderNo: null,
            dueDays: null,
            note: null,
            noTax: false,
            lines,
          };
          const send = () => api('POST', `/businesses/${biz}/invoices`, owner, body);
          const first = await send();
          if (first.statusCode === 400)
            return void expect(first.json().error.code).toBe('NOTHING_TO_INVOICE');
          const d = await ok<Invoice>(send());
          expect((await balances())('1050')).toBe(before('1050'));
          if (upTo(5) === 0) return void (await post(`/invoices/${d.id}/discard`, {}, owner));
          const day = addDays(today, one([0, 0, -1, -40]));
          const dueOn = addDays(day, one([0, 14, 30]));
          for (let times = 1 + upTo(2); times > 0; times--)
            await post(
              `/invoices/${d.id}/issue`,
              {
                version: d.version,
                day,
                dueOn,
                // An invoice of an earlier day may be late already: that is asked about, not refused.
                acceptLimit: true,
              },
              owner,
            );
          expect((await balances())('1050')).toBe(before('1050') + d.totalMinor);
          issued.push(d.id);
        },
        // A quotation, changed, answered or withdrawn: no figure may move. A yes leaves a draft invoice, here issued.
        quotation: async () => {
          const entries = () => owners.db.execute(sql`select count(*) as n from journal_entries`);
          const before = (await entries()).rows;
          const url = `/businesses/${biz}/quotations`;
          const form = {
            customerId: guests[upTo(2)]!,
            locationId: loc,
            title: 'Party',
            note: null,
            noTax: false,
            lines: [
              {
                description: 'Boxes',
                accountId: more.get('4020')!,
                qtyMilli: 1_000 + upTo(20_000),
                unitPriceMinor: 100 + upTo(3_000),
                taxCategoryId: one([null, taxRate]),
              },
            ],
          };
          let q = await post<Quotation>(url, { id: newId(), ...form }, owner);
          for (let sends = 1 + upTo(2); sends > 0; sends--) {
            q = await post<Quotation>(
              `/quotations/${q.id}/send`,
              { revision: q.revision, versionId: q.versions[0]!.id, lastDay: today },
              owner,
            );
            if (sends > 1)
              q = await ok<Quotation>(
                api('PUT', `/quotations/${q.id}`, owner, { ...form, revision: q.revision }),
              );
          }
          const answer = one(['yes', 'yes', 'no', null]);
          if (answer)
            for (let times = 1 + upTo(2); times > 0; times--)
              q = await post<Quotation>(
                `/quotations/${q.id}/answer`,
                { versionId: q.versions[0]!.id, answer, name: 'Jamie' },
                owner,
              );
          else await post(`/quotations/${q.id}/withdraw`, { reason: 'Full' }, owner);
          expect((await entries()).rows).toEqual(before);
          expect(q.invoice !== null).toBe(answer === 'yes');
          if (!q.invoice) return;
          const d = await invoiceOf(q.invoice.id);
          expect(d.totalMinor).toBe(q.versions[0]!.totalMinor);
          await post(
            `/invoices/${d.id}/issue`,
            { version: d.version, day: today, dueOn: today, acceptLimit: true },
            owner,
          );
          issued.push(d.id);
        },
        creditNote: async () => {
          if (!issued.length) return;
          const i = await invoiceOf(one(issued));
          const line = one(i.lines);
          const form = {
            id: newId(),
            day: one([today, i.day!]),
            reason: 'Agreed afterwards',
            lines: upTo(3)
              ? [{ lineId: line.id, qtyMilli: 1 + upTo(line.qtyMilli - line.creditedQtyMilli + 9) }]
              : null,
          };
          for (let times = 1 + upTo(2); times > 0; times--)
            await attempt(api('POST', `/invoices/${i.id}/credit-notes`, owner, form));
          expect((await invoiceOf(i.id)).creditedMinor).toBeLessThanOrEqual(i.totalMinor);
        },
        // Bills already on an account, on paper: no figure may move.
        document: async () => {
          const guest = guests[upTo(2)]!;
          const { bills: open } = await ok<{ bills: { orderId: string }[] }>(
            api('GET', `/customers/${guest}/uninvoiced-bills`, owner),
          );
          const before = await owners.db.execute(sql`select count(*) as n from journal_entries`);
          if (documents.length && upTo(3) === 0) {
            const gone = documents.pop()!;
            await post(`/invoices/${gone}/withdraw`, { reason: 'Wrong month' }, owner);
          } else if (open.length) {
            const d = await post<Invoice>(
              `/businesses/${biz}/invoices`,
              {
                id: newId(),
                kind: 'bills',
                customerId: guest,
                locationId: loc,
                theirOrderNo: null,
                dueDays: null,
                note: null,
                orderIds: open.slice(0, 1 + upTo(open.length)).map((b) => b.orderId),
              },
              owner,
            );
            const i = await post<Invoice>(
              `/invoices/${d.id}/issue`,
              {
                version: d.version,
                day: today,
                dueOn: today,
              },
              owner,
            );
            expect(i.netMinor + i.taxMinor).toBe(i.totalMinor);
            documents.push(i.id);
          }
          expect(
            (await owners.db.execute(sql`select count(*) as n from journal_entries`)).rows,
          ).toEqual(before.rows);
        },
        // The guest was listed twice: either copy is kept, and the bills stay as they were written.
        merge: async () => {
          const guest = upTo(2);
          const was = guests[guest]!;
          const copy = await newGuest('Copy');
          const before = await owes(guest);
          guests[guest] = await merge(
            ...(upTo(2) ? ([was, copy] as const) : ([copy, was] as const)),
          );
          expect(await owes(guest)).toBe(before);
        },
        // Equipment: paid from the bank, on a bill or typed by hand already, booked as an expense, or owned before.
        asset: async () => {
          const how = one(['bank', 'booked', 'booked', 'expense', 'expense', 'owned']);
          const costMinor = 1 + upTo(80_000);
          const day = addDays(today, one([0, -1, -40, -100]));
          const form: Record<string, unknown> = {
            id: newId(),
            locationId: loc,
            name: 'Machine',
            kind: 'equipment',
            note: '',
            how,
            entryDate: day,
            costMinor,
            endValueMinor: upTo(2) ? upTo(costMinor) : 0,
            months: one([0, 1, 2, 7, 60]),
            firstMonth: day.slice(0, 7),
            notBooked: true,
          };
          let left = 0;
          if (how === 'booked' || how === 'expense') {
            if (how === 'expense')
              await post(
                `/businesses/${biz}/expenses`,
                {
                  id: newId(),
                  locationId: loc,
                  paidOn: day,
                  accountId: more.get('6520'),
                  amountMinor: 1 + upTo(50_000),
                  paidFrom: 'bank',
                  note: 'Repair',
                },
                owner,
              );
            const { lines } = await ok<{ lines: AssetLine[] }>(
              api(
                'GET',
                `/businesses/${biz}/fixed-assets/lines?on=${how === 'booked' ? 'equipment' : 'expense'}`,
                owner,
              ),
            );
            if (!lines.length) return;
            const line = one(lines);
            left = line.leftMinor;
            Object.assign(form, {
              lineId: line.lineId,
              entryDate: how === 'booked' ? null : line.day,
              firstMonth: line.day.slice(0, 7),
              // Sometimes a cent more than there is.
              costMinor: upTo(3) ? left : 1 + upTo(left + 1),
              endValueMinor: 0,
            });
          }
          if (how === 'owned' && form.months === 0) form.lostBeforeMinor = upTo(costMinor);
          const before = await balances();
          const send = () => api('POST', `/businesses/${biz}/fixed-assets`, owner, form);
          if (!(await attempt(send()))) return void expect(form.costMinor).toBeGreaterThan(left);
          if (upTo(2)) expect((await send()).statusCode).toBe(200);
          const after = await balances();
          expect(after('1500') - before('1500')).toBe(how === 'booked' ? 0 : form.costMinor);
          expect(after('1100') - before('1100')).toBe(how === 'bank' ? 0 - costMinor : 0);
          assets.push(form.id as string);
        },
        // Sold or scrapped, taken back, or the asset itself undone; sent twice as often as not.
        assetGone: async () => {
          if (sales.length && upTo(2)) {
            const [sale, asset] = sales.pop()!.split(' ') as [string, string];
            await ok(
              api('POST', `/asset-disposals/${sale}/undo`, owner, { reason: 'It came back' }),
            );
            assets.push(asset);
            return;
          }
          const id = assets.pop();
          if (!id) return;
          if (upTo(3) === 0) {
            const undo = () =>
              api('POST', `/fixed-assets/${id}/undo`, owner, { reason: 'Mistake' });
            await ok(undo());
            expect((await undo()).json().error.code).toBe('ALREADY_UNDONE');
            return;
          }
          const kind = one(['sold', 'sold', 'scrapped']);
          const form = {
            id: newId(),
            kind,
            entryDate: today,
            paidMinor: kind === 'sold' ? upTo(90_000) : 0,
            reason: 'New one',
          };
          const send = () => api('POST', `/fixed-assets/${id}/disposals`, owner, form);
          await ok(send());
          if (upTo(2)) expect((await send()).statusCode).toBe(200);
          sales.push(`${form.id} ${id}`);
        },
        // Typed by hand: money put in, a loan, equipment bought, savings.
        journal: async () => {
          const [debit, credited] = one([
            ['1100', '3000'],
            ['1100', '2500'],
            ['1500', '1100'],
            ['1110', '1100'],
            ['3900', '3000'],
            ['6600', '3900'],
          ] as const);
          const amountMinor = 1 + upTo(50_000);
          await post(
            `/businesses/${biz}/manual-entries`,
            {
              entryDate: addDays(today, one([0, 0, -1, -40])),
              description: 'By hand',
              locationId: one([null, loc]),
              submit: true,
              lines: [
                { accountId: more.get(debit), debitMinor: amountMinor, creditMinor: 0 },
                { accountId: more.get(credited), debitMinor: 0, creditMinor: amountMinor },
              ],
            },
            owner,
          );
        },
        // Whole balances or parts, sent twice as often as not: the second time nothing moves.
        transfer: async () => {
          const b = await transferable();
          const some = b.accounts.filter((a) => a.balanceMinor !== 0);
          if (!some.length) return;
          const first = one(some);
          const to = one(b.accounts.filter((a) => a.type === first.type && a.id !== first.id));
          if (!to) return;
          const from = some.filter(
            (a) => a.id === first.id || (a.type === first.type && a.id !== to.id && upTo(2)),
          );
          const form = {
            id: newId(),
            entryDate: b.asOf,
            locationId: null,
            from: from.map((a) => ({
              accountId: a.id,
              balanceMinor: a.balanceMinor,
              amountMinor: upTo(2) ? Math.abs(a.balanceMinor) : 1 + upTo(Math.abs(a.balanceMinor)),
            })),
            to: { accountId: to.id, balanceMinor: to.balanceMinor },
            reason: 'Tidying up',
          };
          const send = () => api('POST', `/businesses/${biz}/transfers`, owner, form);
          if (!(await attempt(send()))) return;
          for (let times = upTo(2); times > 0; times--) expect((await send()).statusCode).toBe(200);
          const after = new Map((await transferable()).accounts.map((a) => [a.id, a.balanceMinor]));
          let moved = 0;
          for (const f of form.from) {
            const left = f.balanceMinor - Math.sign(f.balanceMinor) * f.amountMinor;
            expect(after.get(f.accountId)).toBe(left);
            moved += f.balanceMinor - left;
          }
          expect(after.get(to.id)).toBe(to.balanceMinor + moved);
        },
        undo: async () => {
          const id = entries.pop();
          if (id)
            await attempt(
              api('POST', `/guest-credit-entries/${id}/undo`, owner, { reason: 'Mistake' }),
            );
        },
      };
      for (let i = 0; i < 48; i++) {
        const name = one([
          'sell',
          'sell',
          'shuffle',
          'shuffle',
          'refund',
          'refund',
          'debt',
          'debt',
          'staffDebt',
          'staffDebt',
          'move',
          'move',
          'move',
          'writeOff',
          'writeOff',
          'decide',
          'decide',
          'payout',
          'merge',
          'undo',
          'supplierBill',
          'supplierBill',
          'asset',
          'asset',
          'asset',
          'assetGone',
          'assetGone',
          'settleBill',
          'settleBill',
          'print',
          'print',
          'journal',
          'transfer',
          'transfer',
          'invoice',
          'invoice',
          'quotation',
          'creditNote',
          'creditNote',
          'document',
        ]);
        done.push(name);
        await steps[name]!();
        await everythingAgrees(`seed ${seed}, after ${done.join(' ')}`);
      }
      // Everything still on a bill goes back, however it was paid: the books end where they started, but for debts paid.
      for (const id of bills) {
        const o = await get(id);
        if (o.refundedMinor >= o.paidMinor) continue;
        const back = await refund(o, { method: 'card' });
        if (back.statusCode >= 300) await ok(refund(o, { method: 'account' }));
      }
      for (const id of issued)
        if ((await invoiceOf(id)).creditedMinor < (await invoiceOf(id)).totalMinor)
          await post(
            `/invoices/${id}/credit-notes`,
            { id: newId(), day: today, reason: 'All of it', lines: null },
            owner,
          );
      const { books } = await everythingAgrees(`seed ${seed}, all refunded`);
      expect([books('4000'), books('4020'), books('4900'), books('2100')]).toEqual([0, 0, 0, 0]);
      // Numbers without a gap, over both kinds.
      const { rows: numbers } = await owners.db.execute<{ number: number }>(
        sql`select number from invoices where number is not null order by number`,
      );
      expect(numbers.map((n) => Number(n.number))).toEqual(numbers.map((_, i) => i + 1));
      const given = await owners.db.execute<{ customer_id: string; method: string; n: string }>(sql`
      select p.order_id, p.method, coalesce(c.merged_into_id, c.id) as customer_id,
        sum(case when kind = 'refund' then -amount_minor else amount_minor end) as n
      from payments p join customers c on c.id = p.customer_id
      where p.method = 'account' group by 1, 2, 3 having
        sum(case when kind = 'refund' then -amount_minor else amount_minor end) <> 0`);
      expect(given.rows, 'an account given back more or less than was put on it').toEqual([]);
    },
    // Every step compares every report with the books.
    180_000,
  );
});
