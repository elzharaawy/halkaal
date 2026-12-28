import { schema } from '@tably/db/pg';
import {
  addDays,
  newId,
  type CashFlowReport,
  type CustomerDetail,
  type CustomerLedger,
  type CustomerStatement,
  type Invoice,
  type InvoiceList,
  type InvoiceSettings,
  type Order,
  type ProfitLoss,
  type SalesReport,
  type SalesTaxReport,
  type SectionReport,
  type UninvoicedBills,
} from '@tably/domain';
import { eq, sql } from 'drizzle-orm';
import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, withTenant } from '../src/db';
import type { LogMailer } from '../src/mail';
import { freshSalesSummary, loadSalesSummary } from '../src/reports/sales';
import { reconcileGuestCredit, reconcileSales } from '../src/stock/reconcile-job';
import {
  bearer,
  createTestApp,
  expectPgError,
  loginAs,
  MANAGER_PIN,
  ORG_A,
  ORG_B,
  resetDatabase,
} from './helpers';

/*
 * Invoices (docs/phase-9-plan.md §7). One for bills already on an account posts nothing, a typed one posts once; numbers
 * have no gaps; what is issued never changes, and credit notes never give back more than it. money-agrees.test.ts checks
 * every report against the books after random steps.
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

const { org, business: biz, location: loc } = ORG_A.ids;
const PASSWORD = 'member-password-1';
let owner: string;
let till: string;
/** A manager of the first venue only. */
let ana: string;
let today: string;
let tax: string;
let food: string;
let bright: string;
let accounts: Map<string, string>;

const api = (
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  token: string,
  body?: unknown,
) =>
  ctx.app.inject({ method, url: `/api/v1${url}`, headers: bearer(token), payload: body as never });
type Res = ReturnType<typeof api>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function ok<T = any>(res: Res): Promise<T> {
  const r = await res;
  expect(r.statusCode, r.body).toBeLessThan(300);
  return r.json();
}
async function fails(res: Res, status: number, code: string) {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  expect(r.json().error.code).toBe(code);
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const post = <T = any>(url: string, body: unknown, token = owner) =>
  ok<T>(api('POST', url, token, body));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const get = <T = any>(url: string, token = owner) => ok<T>(api('GET', url, token));

async function person(name: string, roleKey: string, locationId: string | null = null) {
  const email = `${name.toLowerCase()}@alpha.test`;
  await post('/staff', { displayName: name, roleKey, email, password: PASSWORD, locationId });
  return loginAs(ctx.app, email, PASSWORD);
}
async function customer(name: string, more: object = {}, limitMinor = 1_000_000) {
  const { id } = await post(`/businesses/${biz}/customers`, { name, consent: true, ...more });
  await ok(api('PUT', `/customers/${id}/credit`, owner, { limitMinor, dueDays: 14 }));
  return id as string;
}
/** A closed bill at the till, all or part of it on the account. */
async function bill(customerId: string, basePriceMinor: number, onAccountMinor?: number) {
  const item = await post(`/businesses/${biz}/menu-items`, {
    categoryId: food,
    taxCategoryId: tax,
    name: `Dish ${newId()}`,
    basePriceMinor,
  });
  const o = await post<Order>('/orders', { locationId: loc, type: 'takeaway', covers: 1 }, till);
  await post(`/orders/${o.id}/lines`, { menuItemId: item.id, quantity: 1, course: 1 }, till);
  const { order } = await post<{ order: Order }>(`/orders/${o.id}/send`, {}, till);
  const amountMinor = onAccountMinor ?? order.totalMinor;
  const pay = (body: object) =>
    post<{ order: Order }>(`/orders/${o.id}/payments`, body, till).then((r) => r.order);
  let after = await pay({ method: 'account', amountMinor, customerId });
  if (after.balanceMinor > 0)
    after = await pay({ method: 'card', amountMinor: after.balanceMinor });
  return after;
}

const boxes = () => ({
  description: 'Lunch boxes',
  accountId: accounts.get('4020')!,
  qtyMilli: 40_000,
  unitPriceMinor: 1_800,
  taxCategoryId: tax,
});
const room = () => ({
  description: 'Room, one evening',
  accountId: accounts.get('4020')!,
  qtyMilli: 1_000,
  unitPriceMinor: 25_000,
  taxCategoryId: null,
});
const typed = (more: object = {}) => ({
  id: newId(),
  kind: 'sale' as const,
  customerId: bright,
  locationId: loc,
  theirOrderNo: null,
  dueDays: null,
  note: null,
  noTax: false,
  lines: [boxes(), room()] as object[],
  ...more,
});
const draft = (more: object = {}, token = owner) =>
  post<Invoice>(`/businesses/${biz}/invoices`, typed(more), token);
const documentOf = (orderIds: string[], more: object = {}, token = owner) =>
  api('POST', `/businesses/${biz}/invoices`, token, {
    ...typed(),
    kind: 'bills',
    lines: undefined,
    orderIds,
    ...more,
  });
const issuing = (i: Invoice, more: object = {}, token = owner) =>
  api('POST', `/invoices/${i.id}/issue`, token, {
    version: i.version,
    day: today,
    dueOn: addDays(today, 14),
    ...more,
  });
const issue = (i: Invoice, more: object = {}, token = owner) =>
  ok<Invoice>(issuing(i, more, token));
const invoice = (id: string, token = owner) => get<Invoice>(`/invoices/${id}`, token);
const crediting = (
  i: Invoice,
  lines: { lineId: string; qtyMilli: number }[] | null,
  more: object = {},
  token = owner,
) =>
  api('POST', `/invoices/${i.id}/credit-notes`, token, {
    id: newId(),
    day: today,
    reason: 'Not delivered',
    lines,
    ...more,
  });
const pays = (amountMinor: number, customerId = bright) =>
  post(`/customers/${customerId}/credit/payments`, {
    id: newId(),
    amountMinor,
    paidOn: today,
    method: 'bank',
    locationId: loc,
  });
const owes = async (id = bright) =>
  (await get<CustomerDetail>(`/customers/${id}`)).credit!.owedMinor;

async function entries(source?: string) {
  const { rows } = await owners.db.execute<{ source: string; code: string; net: string }>(sql`
    select e.source_type as source, a.code, (l.debit_minor - l.credit_minor)::text as net
    from journal_entries e join journal_lines l on l.entry_id = e.id join accounts a on a.id = l.account_id
    where e.business_id = ${biz} ${source ? sql`and e.source_type = ${source}` : sql``}
    order by e.entry_no, a.code`);
  return rows.map((r) => [r.source, r.code, Number(r.net)]);
}
const count = async (what: string) =>
  Number(
    (await owners.db.execute<{ n: string }>(sql.raw(`select count(*) as n from ${what}`))).rows[0]!
      .n,
  );
const booked = async (code: string, upTo = today) =>
  Number(
    (
      await owners.db.execute<{ net: string }>(sql`
        select coalesce(sum(l.debit_minor - l.credit_minor), 0) as net from journal_lines l
        join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id
        where a.business_id = ${biz} and a.code = ${code} and e.entry_date <= ${upTo}`)
    ).rows[0]!.net,
  );

/** The sales report, the profit and loss, the tax report, the customer ledger and the accounts say the same. */
async function agrees(from = today, to = today) {
  const sales = await get<SalesReport>(`/businesses/${biz}/sales-summary?from=${from}&to=${to}`);
  expect(sales.matchesLedger).toBe(true);
  const pl = await get<ProfitLoss>(`/businesses/${biz}/profit-loss?from=${from}&to=${to}`);
  const revenue = pl.revenueMinor[0]!;
  expect(sales.current.netMinor).toBe(revenue);
  expect(sales.current.byChannel!.reduce((n, c) => n + c.netMinor, 0)).toBe(revenue);
  expect(sales.current.byDay.reduce((n, d) => n + d.netMinor, 0)).toBe(revenue);
  const sections = await get<SectionReport>(
    `/businesses/${biz}/sales-sections?from=${from}&to=${to}`,
  );
  expect([sections.netMinor, sections.taxMinor]).toEqual([
    sales.current.netMinor,
    sales.current.taxMinor,
  ]);
  const taxes = await get<SalesTaxReport>(`/businesses/${biz}/sales-tax?month=${to.slice(0, 7)}`);
  expect(taxes.matchesLedger).toBe(true);
  const ledger = await get<CustomerLedger>(
    `/businesses/${biz}/customer-ledger?from=${from}&to=${to}`,
  );
  expect(ledger.books.matches).toBe(true);
  expect(ledger.totals.closingMinor).toBe(await booked('1050', to));
  await withTenant(owners.db, org, async (tx) => {
    expect(await reconcileSales(tx, biz)).toEqual([]);
    expect(await reconcileGuestCredit(tx, biz)).toEqual([]);
  });
  return { sales, taxes, ledger };
}

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  tax = (await post(`/businesses/${biz}/tax-categories`, { name: 'Sales tax', ratePpm: 88_750 }))
    .id;
  food = (await post(`/businesses/${biz}/menu-categories`, { name: 'Food' })).id;
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId: ORG_A.manager!.membershipId, pin: MANAGER_PIN },
  });
  till = res.json().accessToken as string;
  ana = await person('Ana', 'manager', loc);
  bright = await customer('Bright Dental', {
    isCompany: true,
    billingAddress: '12 Mill St\nCamden, NJ 08102',
    taxNumber: '22-1234567',
  });
  today = (await get<CustomerDetail>(`/customers/${bright}`)).today;
  const chart = await get(`/businesses/${biz}/accounts`);
  accounts = new Map(chart.accounts.map((a: { code: string; id: string }) => [a.code, a.id]));
});

describe('a typed invoice', () => {
  it('posts nothing as a draft, and once when issued: the example of the plan, to the cent', async () => {
    const d = await draft();
    expect(d).toMatchObject({
      status: 'draft',
      number: null,
      netMinor: 97_000,
      taxMinor: 6_390,
      totalMinor: 103_390,
      entry: null,
    });
    expect(await count('journal_entries')).toBe(0);
    expect(await owes()).toBe(0);
    const i = await issue(d);
    expect(i).toMatchObject({ status: 'issued', number: 'INV-000001', day: today });
    expect(await entries()).toEqual([
      ['invoice', '1050', 103_390],
      ['invoice', '2100', -6_390],
      ['invoice', '4020', -97_000],
    ]);
    expect(await owes()).toBe(103_390);
    await agrees();
    // Five boxes were not delivered.
    const [box] = i.lines;
    const cn = await ok<Invoice>(crediting(i, [{ lineId: box!.id, qtyMilli: 5_000 }]));
    expect(cn.creditNotes).toMatchObject([
      { number: 'CN-000001', netMinor: 9_000, taxMinor: 799, totalMinor: 9_799 },
    ]);
    expect(await entries('credit_note')).toEqual([
      ['credit_note', '1050', -9_799],
      ['credit_note', '2100', 799],
      ['credit_note', '4020', 9_000],
    ]);
    expect(await owes()).toBe(93_591);
    await agrees();
    await pays(93_591);
    expect(await invoice(i.id)).toMatchObject({
      creditedMinor: 9_799,
      paidMinor: 93_591,
      leftMinor: 0,
      payments: [{ day: today, amountMinor: 93_591 }],
    });
    expect(await owes()).toBe(0);
    await agrees();
    // Neither entry names the customer: their details can be deleted.
    expect(
      await count(
        `journal_entries where description ilike '%bright%' or description ilike '%dental%'`,
      ),
    ).toBe(0);
  });

  it('sent twice is one draft, and issued twice posts once', async () => {
    const body = typed();
    const send = (b: object) => api('POST', `/businesses/${biz}/invoices`, owner, b);
    const twice = await Promise.all([send(body), send(body)]);
    expect(twice.map((r) => r.statusCode).sort()).toEqual([200, 201]);
    expect(twice[0]!.json().id).toBe(twice[1]!.json().id);
    await fails(send({ ...body, note: 'Another' }), 409, 'INVOICE_EXISTS');
    expect(await count('invoices')).toBe(1);
    expect(await count('invoice_lines')).toBe(2);
    const d: Invoice = twice[0]!.json();
    const issued = await Promise.all([issuing(d), issuing(d), issuing(d, {}, ana)]);
    expect(issued.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    expect(new Set(issued.map((r) => r.json().number))).toEqual(new Set(['INV-000001']));
    expect(await count('journal_entries')).toBe(1);
    // The same draft with another day is not the same request.
    await fails(issuing(d, { day: addDays(today, -1) }), 409, 'ALREADY_ISSUED');
    expect((await get<InvoiceSettings>(`/businesses/${biz}/invoice-settings`)).nextNumber).toBe(2);
    await agrees();
  });

  it('is issued as it was seen: a changed draft is refused', async () => {
    const d = await draft();
    const { id: _, kind: __, ...form } = typed({ lines: [room()] });
    const changed = await ok<Invoice>(
      api('PUT', `/invoices/${d.id}`, ana, { ...form, version: d.version }),
    );
    expect(changed).toMatchObject({ totalMinor: 25_000, updatedByName: 'Ana' });
    expect(changed.version).toBeGreaterThan(d.version);
    await fails(issuing(d), 409, 'INVOICE_CHANGED');
    await fails(
      api('PUT', `/invoices/${d.id}`, owner, { ...form, version: d.version }),
      409,
      'INVOICE_CHANGED',
    );
    await issue(changed);
    await fails(
      api('PUT', `/invoices/${d.id}`, owner, { ...form, version: changed.version }),
      409,
      'ALREADY_ISSUED',
    );
    expect(await owes()).toBe(25_000);
  });

  it('can be thrown away while it is a draft: no number, no entry', async () => {
    const d = await draft();
    await post(`/invoices/${d.id}/discard`, {});
    expect(await invoice(d.id)).toMatchObject({ status: 'discarded', number: null });
    await fails(issuing(d), 409, 'INVOICE_CHANGED');
    expect(await count('journal_entries')).toBe(0);
    const i = await issue(await draft());
    expect(i.number).toBe('INV-000001');
    await fails(api('POST', `/invoices/${i.id}/discard`, owner, {}), 409, 'ALREADY_ISSUED');
  });

  it('is dated today or earlier, is due on its day or later, and never lands in a locked month', async () => {
    const d = await draft();
    await fails(issuing(d, { day: addDays(today, 1) }), 400, 'BAD_DATE');
    await fails(issuing(d, { dueOn: addDays(today, -1) }), 400, 'BAD_DATE');
    const lastMonth = addDays(`${today.slice(0, 7)}-01`, -1);
    await owners.db
      .execute(sql`insert into accounting_periods (org_id, business_id, month, locked_by_name)
      values (${org}, ${biz}, ${lastMonth.slice(0, 7)}, 'Alice')`);
    await fails(issuing(d, { day: lastMonth }), 409, 'PERIOD_LOCKED');
    const i = await issue(d, { dueOn: today });
    expect(i.number).toBe('INV-000001');
    await fails(crediting(i, null, { day: lastMonth }), 400, 'BAD_DATE');
    await fails(crediting(i, null, { day: addDays(today, 1) }), 400, 'BAD_DATE');
    await agrees();
  });

  it('needs a customer with an account, a venue, an account of sales and a tax rate of the business', async () => {
    const send = (more: object) =>
      api('POST', `/businesses/${biz}/invoices`, owner, { ...typed(), ...more });
    const { id: noAccount } = await post(`/businesses/${biz}/customers`, {
      name: 'No account',
      consent: true,
    });
    await fails(send({ customerId: noAccount }), 409, 'NO_CREDIT_ACCOUNT');
    const office = await post('/locations', {
      businessId: biz,
      name: 'Office',
      kind: 'head_office',
      timezone: 'America/New_York',
    });
    await fails(send({ locationId: office.id }), 409, 'HEAD_OFFICE');
    for (const code of ['4900', '6300', '1100', '2100'])
      await fails(
        send({ lines: [{ ...room(), accountId: accounts.get(code) }] }),
        400,
        'NOT_A_SALES_ACCOUNT',
      );
    await fails(send({ lines: [{ ...room(), taxCategoryId: newId() }] }), 400, 'UNKNOWN_TAX_RATE');
    await fails(send({ lines: [] }), 400, 'VALIDATION_ERROR');
    await fails(send({ lines: [{ ...room(), unitPriceMinor: 0 }] }), 400, 'NOTHING_TO_INVOICE');
    await fails(send({ lines: [{ ...room(), discountMinor: 25_001 }] }), 400, 'DISCOUNT_TOO_BIG');
    expect(await count('invoices')).toBe(0);
    // A discount is an agreed price: 4900 is for the till's.
    const i = await issue(await draft({ lines: [{ ...boxes(), discountPpm: 100_000 }] }));
    expect(i).toMatchObject({ netMinor: 64_800, taxMinor: 5_751 });
    expect(await booked('4900')).toBe(0);
    await agrees();
  });

  it('over the limit or on hold is issued by whoever may approve that, and only after a warning', async () => {
    const small = await customer('Small limit', {}, 50_000);
    const d = await draft({ customerId: small });
    await fails(issuing(d), 409, 'OVER_LIMIT');
    expect(await count('journal_entries')).toBe(0);
    // Somebody who may make invoices but not decide about accounts.
    const role = await post('/roles', {
      copyOf: 'manager',
      name: 'Office',
      permissions: ['invoices:view', 'invoices:manage'],
    });
    const { key } = (await get('/roles')).roles.find((x: { id: string }) => x.id === role.id);
    const clerk = await person('Cleo', key);
    await fails(issuing(d, { acceptLimit: true }, clerk), 403, 'APPROVAL_REQUIRED');
    const i = await issue(d, { acceptLimit: true }, ana);
    expect(i.number).toBe('INV-000001');
    expect(await owes(small)).toBe(103_390);
    await post(`/customers/${bright}/credit/hold`, { reason: 'Asked us to wait' });
    await fails(issuing(await draft()), 409, 'OVER_LIMIT');
    await agrees();
  });
});

describe('an invoice for bills already on the account', () => {
  it('posts nothing and changes no balance, sale or tax', async () => {
    const [a, b] = [await bill(bright, 2_000), await bill(bright, 3_333)];
    const before = {
      entries: await count('journal_entries'),
      owed: await owes(),
      sales: (await agrees()).sales.current,
    };
    const open = await get<UninvoicedBills>(`/customers/${bright}/uninvoiced-bills`);
    expect(open.bills.map((x) => x.orderId).sort()).toEqual([a.id, b.id].sort());
    const d = await ok<Invoice>(documentOf([a.id, b.id]));
    const i = await issue(d);
    expect(i).toMatchObject({
      number: 'INV-000001',
      kind: 'bills',
      netMinor: 5_333,
      taxMinor: a.taxMinor + b.taxMinor,
      totalMinor: a.totalMinor + b.totalMinor,
      entry: null,
    });
    expect(await count('journal_entries')).toBe(before.entries);
    expect(await owes()).toBe(before.owed);
    const after = await agrees();
    expect(after.sales.current).toEqual(before.sales);
    expect(after.sales.current.byChannel!.some((c) => c.channel === 'invoice')).toBe(false);
    expect((await get<UninvoicedBills>(`/customers/${bright}/uninvoiced-bills`)).bills).toEqual([]);
    // The two kinds share one row of numbers, and a credit note is for a typed one.
    expect((await issue(await draft())).number).toBe('INV-000002');
    await fails(crediting(i, null), 409, 'NOT_A_SALE');
    await agrees();
  });

  it('takes a bill once, also when two people issue it at the same moment', async () => {
    const a = await bill(bright, 2_000);
    const [one, two] = [
      await ok<Invoice>(documentOf([a.id])),
      await ok<Invoice>(documentOf([a.id])),
    ];
    const race = await Promise.all([issuing(one), issuing(two)]);
    expect(race.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(race.find((r) => r.statusCode === 409)!.json().error.code).toBe('ALREADY_INVOICED');
    const [first, second] = race[0]!.statusCode === 200 ? [one, two] : [two, one];
    await fails(documentOf([a.id]), 409, 'ALREADY_INVOICED');
    // Withdrawn with a reason: its number stays used, and the bill is free again.
    await fails(
      api('POST', `/invoices/${first.id}/withdraw`, owner, { reason: ' ' }),
      400,
      'VALIDATION_ERROR',
    );
    const gone = await post<Invoice>(
      `/invoices/${first.id}/withdraw`,
      { reason: 'Wrong name' },
      ana,
    );
    expect(gone).toMatchObject({
      status: 'withdrawn',
      number: 'INV-000001',
      closed: { byName: 'Ana', reason: 'Wrong name' },
    });
    expect((await issue(await invoice(second.id))).number).toBe('INV-000002');
    const typedOne = await issue(await draft());
    await fails(
      api('POST', `/invoices/${typedOne.id}/withdraw`, owner, { reason: 'x' }),
      409,
      'NOT_A_DOCUMENT',
    );
  });

  it('lists the part that is on the account, only closed bills, only of that customer', async () => {
    const lena = await customer('Lena Ortiz');
    const part = await bill(bright, 2_000, 1_000);
    const theirs = await bill(lena, 700);
    await fails(documentOf([theirs.id]), 409, 'NOT_ON_ACCOUNT');
    const i = await issue(await ok<Invoice>(documentOf([part.id])));
    expect(i.totalMinor).toBe(1_000);
    expect(i.netMinor + i.taxMinor).toBe(1_000);
    expect(i.bills).toMatchObject([{ orderId: part.id, totalMinor: 1_000, leftMinor: 1_000 }]);
    // Refunded at the till afterwards: the paper stays as it was, the page shows what is left.
    await post(`/orders/${part.id}/refunds`, { reason: 'Cold', method: 'card' }, till);
    expect(await owes()).toBe(0);
    expect(await invoice(i.id)).toMatchObject({ totalMinor: 1_000, leftMinor: 0 });
    await agrees();
  });

  it('counts for the customer kept after a merge, and a bill still goes on one document', async () => {
    const copy = await customer('Bright Dental Ltd');
    const [a, b] = [await bill(copy, 2_000), await bill(copy, 1_000)];
    const i = await issue(await ok<Invoice>(documentOf([a.id], { customerId: copy })));
    const sale = await issue(await draft({ customerId: copy }));
    const { version } = await get(`/customers/${bright}/merge?otherId=${copy}`);
    const owed = await owes(copy);
    await post(`/customers/${bright}/merge`, { otherId: copy, version });
    expect(await owes()).toBe(owed);
    expect(await invoice(i.id)).toMatchObject({
      customer: { id: bright },
      printed: { customer: { name: 'Bright Dental Ltd' } },
      leftMinor: i.totalMinor,
    });
    const list = await get<UninvoicedBills>(`/customers/${bright}/uninvoiced-bills`);
    expect(list.bills.map((x) => x.orderId)).toEqual([b.id]);
    await fails(documentOf([a.id]), 409, 'ALREADY_INVOICED');
    await ok(crediting(sale, null));
    expect(await owes()).toBe(owed - sale.totalMinor);
    await agrees();
  });
});

describe('sales count once', () => {
  it('the invoices are a channel of their own; averages, items and staff stay the till’s', async () => {
    await bill(bright, 2_000);
    const before = (await agrees()).sales.current;
    const i = await issue(await draft());
    await ok(crediting(i, [{ lineId: i.lines[0]!.id, qtyMilli: 5_000 }]));
    const { sales, taxes, ledger } = await agrees();
    const now = sales.current;
    expect(now.netMinor).toBe(2_000 + 88_000);
    expect(now.byChannel!.find((c) => c.channel === 'invoice')).toMatchObject({
      netMinor: 88_000,
      taxMinor: 6_390 - 799,
    });
    expect(now.invoices).toEqual({ issued: 1, creditNotes: 1 });
    for (const same of ['averageOrderMinor', 'byHour', 'byCategory', 'totals'] as const)
      expect(now[same]).toEqual(before[same]);
    expect(taxes.rows).toMatchObject([
      { ratePpm: 88_750, collectedMinor: 178 + 6_390, refundedMinor: 799 },
      { ratePpm: 0, taxableMinor: 25_000 },
    ]);
    expect(ledger.totals).toMatchObject({ refundedMinor: 9_799 });
    // Straight from the records and from the stored days: the same.
    await withTenant(owners.db, org, async (tx) => {
      const [{ timezone }] = (await tx
        .select({ timezone: schema.locations.timezone })
        .from(schema.locations)
        .where(eq(schema.locations.id, loc))) as [{ timezone: string }];
      const scope = {
        businessId: biz,
        locations: [{ id: loc, timezone }],
        from: today,
        to: today,
      };
      expect(await loadSalesSummary(tx, scope)).toEqual(await freshSalesSummary(tx, scope));
      const targets = await tx.execute(sql`select * from sales_rollup_targets(${today}::date)`);
      expect(targets.rows).toEqual([]);
    });
    const paid = await get(`/businesses/${biz}/payments?from=${today}&to=${today}`);
    expect(paid.matchesSales).toBe(true);
    const labour = await get(
      `/businesses/${biz}/labour-report?from=${today}&to=${today}&locationId=${loc}`,
    );
    expect(labour.totals.netSalesMinor).toBe(90_000);
    const stock = await get(`/locations/${loc}/inventory-report?range=7d`);
    expect(stock.salesNetMinor).toBe(2_000);
    // Nobody paid: no cash moved.
    const flow = await get<CashFlowReport>(
      `/businesses/${biz}/cash-flow?from=${today}&to=${today}`,
    );
    expect(flow).toMatchObject({ inMinor: 0, outMinor: 0, matches: true });
  });

  it('on a day gone by, and on the customer’s statement', async () => {
    const day = addDays(today, -40);
    const i = await issue(await draft(), { day, dueOn: addDays(day, 14) });
    await ok(crediting(i, [{ lineId: i.lines[1]!.id, qtyMilli: 1_000 }]));
    await agrees(day, addDays(today, -1));
    await agrees(day, today);
    const s = await get<CustomerStatement>(
      `/customers/${bright}/statement?from=${day}&to=${today}`,
    );
    expect(s.movements).toMatchObject([
      { kind: 'invoice', invoiceId: i.id, invoiceNumber: 'INV-000001', amountMinor: 103_390 },
      { kind: 'credit_note', invoiceId: i.id, amountMinor: 25_000 },
    ]);
    expect(s).toMatchObject({ closingMinor: 78_390, lateMinor: 78_390 });
    const list = await get<InvoiceList>(`/businesses/${biz}/invoices?from=${day}&to=${today}`);
    expect(list).toMatchObject({
      tiles: {
        toPayMinor: 78_390,
        lateMinor: 78_390,
        invoicedMinor: 0,
        afterCreditNotesMinor: -25_000,
        drafts: 0,
      },
      rows: [{ id: i.id, state: 'late', leftMinor: 78_390 }],
    });
  });

  it('pays the oldest due first, over bills and invoices together', async () => {
    const o = await bill(bright, 2_000);
    const i = await issue(await draft({ lines: [room()] }), { dueOn: today });
    await pays(30_000 - 4_000);
    // The invoice was due first.
    expect(await invoice(i.id)).toMatchObject({ paidMinor: 25_000, leftMinor: 0 });
    const detail = await get<CustomerDetail>(`/customers/${bright}`);
    expect(detail.account!.bills).toMatchObject([
      { orderId: null, invoice: { id: i.id, number: 'INV-000001' }, leftMinor: 0 },
      { orderId: o.id, invoice: null, leftMinor: o.totalMinor - 1_000 },
    ]);
    await agrees();
  });
});

describe('numbers', () => {
  it('fifty issued ten at a time, some failing: no gap, no double', async () => {
    const poor = await customer('No room', {}, 1);
    const drafts: Invoice[] = [];
    for (let n = 0; n < 50; n++)
      drafts.push(await draft({ customerId: n % 5 === 0 ? poor : bright, lines: [room()] }));
    // As many at once as the server has connections.
    const answers: Awaited<Res>[] = [];
    for (let n = 0; n < drafts.length; n += 10)
      answers.push(...(await Promise.all(drafts.slice(n, n + 10).map((d) => issuing(d)))));
    const issued = answers.filter((r) => r.statusCode === 200).map((r) => r.json().number);
    expect(answers.filter((r) => r.statusCode !== 200).map((r) => r.json().error.code)).toEqual(
      Array(10).fill('OVER_LIMIT'),
    );
    expect(issued.sort()).toEqual(
      Array.from({ length: 40 }, (_, n) => `INV-${String(n + 1).padStart(6, '0')}`),
    );
    expect(await count(`journal_entries where source_type = 'invoice'`)).toBe(40);
    // The account is full now.
    const next = await issue(await draft({ lines: [room()] }), { acceptLimit: true });
    expect(next.number).toBe('INV-000041');
    await agrees();
  });

  it('start at 1, or where the owner says until the first one is issued, never after', async () => {
    const url = `/businesses/${biz}/invoice-settings`;
    const s = await get<InvoiceSettings>(url);
    expect(s).toMatchObject({ firstNumber: 1, nextNumber: 1, firstNumberFixed: false });
    const form = { howToPay: 'Bank of Camden, 0123', dueDays: 21, accountId: accounts.get('4020') };
    const put = (firstNumber: number, token = owner) =>
      api('PUT', url, token, { ...form, firstNumber });
    await fails(put(1_200, ana), 403, 'MISSING_PERMISSION');
    await ok(put(1_200));
    await ok(put(1_201));
    expect((await issue(await draft())).number).toBe('INV-001201');
    await fails(put(1), 409, 'FIRST_NUMBER_FIXED');
    // Everything else can still change, and every change is kept.
    await ok(api('PUT', url, owner, { ...form, howToPay: 'Another bank', firstNumber: 1_201 }));
    const after = await get<InvoiceSettings>(url);
    expect(after).toMatchObject({ nextNumber: 1_202, firstNumberFixed: true, dueDays: 21 });
    expect(after.changes.map((c) => [c.what, c.before, c.after, c.byName])).toEqual([
      ['how_to_pay', 'Bank of Camden, 0123', 'Another bank', 'Alice Alpha'],
      ['first_number', '1200', '1201', 'Alice Alpha'],
      ['how_to_pay', null, 'Bank of Camden, 0123', 'Alice Alpha'],
      ['due_days', null, '21', 'Alice Alpha'],
      ['first_number', '1', '1200', 'Alice Alpha'],
    ]);
    await expectPgError(
      owners.db.execute(
        sql`update invoice_settings set first_number = 5 where business_id = ${biz}`,
      ),
      /first number/,
    );
    await expectPgError(
      owners.db.execute(
        sql`update invoice_settings set last_invoice_no = 1300 where business_id = ${biz}`,
      ),
      /one by one/,
    );
    await expectPgError(
      owners.db.execute(sql`update invoice_settings_changes set after = 'x'`),
      /cannot be changed/,
    );
  });
});

describe('what is issued never changes', () => {
  it('not even for the owner of the database', async () => {
    const i = await issue(await draft());
    await ok(crediting(i, [{ lineId: i.lines[0]!.id, qtyMilli: 1_000 }]));
    const o = await bill(bright, 2_000);
    const paper = await issue(await ok<Invoice>(documentOf([o.id])));
    for (const q of [
      `update invoices set total_minor = 1 where id = '${i.id}'`,
      `update invoices set note = 'x' where id = '${i.id}'`,
      `update invoices set printed = '{}' where id = '${i.id}'`,
      `update invoices set number = 9 where id = '${i.id}'`,
      `update invoices set status = 'draft' where id = '${i.id}'`,
      `update invoices set status = 'withdrawn', closed_at = now(), closed_by_name = 'x', closed_reason = 'x' where id = '${i.id}'`,
      `delete from invoices where id = '${i.id}'`,
      `update invoice_lines set net_minor = 1 where invoice_id = '${i.id}'`,
      `delete from invoice_lines where invoice_id = '${i.id}'`,
      `insert into invoice_lines (org_id, invoice_id, line_no, description, account_id, qty_milli, unit_price_minor, discount_minor, tax_rate_ppm, net_minor, tax_minor, total_minor)
         select org_id, invoice_id, 9, 'x', account_id, 1000, 0, 0, 0, 0, 0, 0 from invoice_lines where invoice_id = '${i.id}' limit 1`,
      `update invoice_bills set total_minor = 1 where invoice_id = '${paper.id}'`,
      `delete from invoice_bills where invoice_id = '${paper.id}'`,
      `update credit_notes set net_minor = 1`,
      `delete from credit_notes`,
      `update credit_note_lines set net_minor = 1`,
      `delete from credit_note_lines`,
    ])
      await expectPgError(owners.db.execute(sql.raw(q)), /never|cannot be changed|only while/i);
    expect(await invoice(i.id)).toMatchObject({ totalMinor: i.totalMinor, number: i.number });
  });

  it('a new address or bank changes no old invoice, and the PDF is made from what was kept', async () => {
    await ok(
      api('PUT', `/businesses/${biz}/invoice-settings`, owner, {
        howToPay: 'Bank of Camden 0123',
        dueDays: null,
        accountId: accounts.get('4020'),
        firstNumber: 1,
      }),
    );
    const i = await issue(await draft());
    expect(i.printed).toMatchObject({
      customer: {
        name: 'Bright Dental',
        address: '12 Mill St\nCamden, NJ 08102',
        taxNumber: '22-1234567',
      },
      howToPay: 'Bank of Camden 0123',
    });
    await ok(
      api('PUT', `/customers/${bright}`, owner, {
        name: 'Brighter Dental',
        isCompany: true,
        billingAddress: 'Elsewhere 1',
        taxNumber: null,
      }),
    );
    expect((await invoice(i.id)).printed).toEqual(i.printed);
    const pdf = await api('GET', `/invoices/${i.id}/pdf`, owner);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['cache-control']).toBe('no-store');
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    const d = await draft();
    await fails(api('GET', `/invoices/${d.id}/pdf`, owner), 409, 'NOT_ISSUED');
    const { creditNotes } = await ok<Invoice>(crediting(i, null));
    const cn = await api('GET', `/credit-notes/${creditNotes[0]!.id}/pdf`, owner);
    expect(cn.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('deleting the customer drops the drafts and keeps what was issued as it was', async () => {
    const i = await issue(await draft());
    const d = await draft({ note: 'Ask for Pam', theirOrderNo: 'PO 77' });
    const mailer = ctx.services.mailer as { delivers: boolean };
    mailer.delivers = true;
    await post(`/invoices/${i.id}/send`, { id: newId(), to: 'pam@bright.test' });
    mailer.delivers = false;
    await fails(api('DELETE', `/customers/${bright}`, owner), 409, 'STILL_OWED');
    await pays(103_390);
    await ok(api('DELETE', `/customers/${bright}`, owner));
    expect(await invoice(d.id)).toMatchObject({
      status: 'discarded',
      note: null,
      theirOrderNo: null,
    });
    const kept = await invoice(i.id);
    expect(kept.printed).toEqual(i.printed);
    expect(kept.customer).toMatchObject({ id: null, name: 'Deleted customer' });
    expect(kept.mails).toMatchObject([{ to: null, status: 'sent' }]);
    const [row] = await owners.db
      .select()
      .from(schema.customers)
      .where(eq(schema.customers.id, bright));
    expect(row).toMatchObject({ billingAddress: null, taxNumber: null, exemptReason: null });
    await agrees();
  });
});

describe('credit notes', () => {
  it('never give back more than the invoice, and the last one gives exactly the rest', async () => {
    // An amount whose thirds do not come out even.
    const i = await issue(
      await draft({ lines: [{ ...boxes(), qtyMilli: 3_000, unitPriceMinor: 333 }, room()] }),
    );
    const [a] = i.lines;
    const one = { lineId: a!.id, qtyMilli: 1_000 };
    await fails(crediting(i, [{ ...one, qtyMilli: 3_001 }]), 409, 'MORE_THAN_LINE');
    await fails(crediting(i, [{ lineId: newId(), qtyMilli: 1 }]), 400, 'UNKNOWN_LINE');
    await ok(crediting(i, [one]));
    // Two at the same moment for the last two, and one for one more: one of them is refused.
    const race = await Promise.all([
      crediting(i, [{ ...one, qtyMilli: 2_000 }]),
      crediting(i, [one]),
    ]);
    expect(race.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    const all = await ok<Invoice>(crediting(i, null));
    expect(all.creditedMinor).toBe(i.totalMinor);
    expect(all.leftMinor).toBe(0);
    await fails(crediting(i, null), 409, 'NOTHING_LEFT');
    expect([await owes(), await booked('4020'), await booked('2100')]).toEqual([0, 0, 0]);
    expect(all.creditNotes.map((n) => n.number)).toEqual(['CN-000001', 'CN-000002', 'CN-000003']);
    await agrees();
    // The database refuses it as well.
    await expectPgError(
      owners.db.transaction(async (tx) => {
        await tx.execute(sql`insert into credit_notes (id, org_id, business_id, invoice_id, number, entry_date, reason, net_minor, tax_minor, total_minor, line_count, by_user_id, by_name)
          select ${newId()}, org_id, business_id, id, 99, ${today}, 'x', 1, 0, 1, 1, issued_by_user_id, 'x' from invoices where id = ${i.id}`);
        await tx.execute(sql`insert into credit_note_lines (org_id, credit_note_id, invoice_line_id, qty_milli, net_minor, tax_minor)
          select org_id, (select id from credit_notes where number = 99), ${a!.id}, 1, 1, 0 from invoices where id = ${i.id}`);
      }),
      /more than/,
    );
  });

  it('are the owner’s, and the same one sent twice counts once', async () => {
    const i = await issue(await draft());
    await fails(crediting(i, null, {}, ana), 403, 'MISSING_PERMISSION');
    const books = await person('Boris', 'bookkeeper');
    await fails(crediting(i, null, {}, books), 403, 'MISSING_PERMISSION');
    const body = { id: newId() };
    const lines = [{ lineId: i.lines[0]!.id, qtyMilli: 5_000 }];
    const twice = await Promise.all([crediting(i, lines, body), crediting(i, lines, body)]);
    expect(twice.map((r) => r.statusCode).sort()).toEqual([200, 201]);
    await fails(crediting(i, null, body), 409, 'CREDIT_NOTE_EXISTS');
    expect(await count(`journal_entries where source_type = 'credit_note'`)).toBe(1);
    await fails(crediting(await draft(), null), 409, 'NOT_ISSUED');
  });

  it('after payment leaves the customer in credit, which can be paid back', async () => {
    const i = await issue(await draft());
    await pays(i.totalMinor);
    await ok(crediting(i, [{ lineId: i.lines[1]!.id, qtyMilli: 1_000 }]));
    expect(await owes()).toBe(-25_000);
    await post(`/customers/${bright}/credit/payouts`, {
      id: newId(),
      amountMinor: 25_000,
      paidOn: today,
      method: 'bank',
      locationId: loc,
    });
    expect(await owes()).toBe(0);
    await agrees();
  });
});

describe('a customer who pays no sales tax', () => {
  it('nobody is until somebody says why; the reason and number are on the invoice', async () => {
    await fails(
      api('POST', `/businesses/${biz}/invoices`, owner, typed({ noTax: true })),
      409,
      'NOT_EXEMPT',
    );
    const form = { name: 'Bright Dental', isCompany: true };
    await fails(
      api('PUT', `/customers/${bright}`, owner, { ...form, exemptReason: 'Resale' }),
      400,
      'VALIDATION_ERROR',
    );
    await ok(
      api('PUT', `/customers/${bright}`, owner, {
        ...form,
        exemptReason: 'Resale',
        exemptCertificate: 'ST-120 4411',
      }),
    );
    expect((await get<CustomerDetail>(`/customers/${bright}`)).exempt).toMatchObject({
      reason: 'Resale',
      certificate: 'ST-120 4411',
      byName: 'Alice Alpha',
    });
    const i = await issue(await draft({ noTax: true }));
    expect(i).toMatchObject({
      netMinor: 97_000,
      taxMinor: 0,
      exempt: { reason: 'Resale', certificate: 'ST-120 4411' },
    });
    const { taxes } = await agrees();
    expect(taxes.exempt).toEqual([
      { locationId: loc, locationName: ORG_A.locationName, netMinor: 97_000 },
    ]);
    expect(taxes.taxableMinor).toBe(0);
    await ok(crediting(i, [{ lineId: i.lines[1]!.id, qtyMilli: 1_000 }]));
    expect((await agrees()).taxes.exempt).toMatchObject([{ netMinor: 72_000 }]);
    // Not tax-free any more: a draft made before is refused, not quietly issued without tax.
    const d = await draft({ noTax: true });
    await ok(
      api('PUT', `/customers/${bright}`, owner, {
        ...form,
        exemptReason: null,
        exemptCertificate: null,
      }),
    );
    await fails(issuing(d), 409, 'NOT_EXEMPT');
    expect((await invoice(i.id)).exempt).toEqual({ reason: 'Resale', certificate: 'ST-120 4411' });
  });
});

describe('who may do what', () => {
  it('a bookkeeper reads, a venue’s manager has their venue, everybody else nothing', async () => {
    const i = await issue(await draft());
    const books = await person('Boris', 'bookkeeper');
    const seen = await invoice(i.id, books);
    expect(seen.entry).toMatchObject({ ref: 'JE-000001' });
    await fails(
      api('POST', `/businesses/${biz}/invoices`, books, typed()),
      403,
      'MISSING_PERMISSION',
    );
    await fails(issuing(i, {}, books), 403, 'MISSING_PERMISSION');
    // A manager sees no journal entries.
    expect((await invoice(i.id, ana)).entry).toBeNull();
    const bravo = await post('/locations', {
      businessId: biz,
      name: 'Harbour',
      timezone: 'America/New_York',
    });
    const bob = await person('Bob', 'manager', bravo.id);
    await fails(api('GET', `/invoices/${i.id}`, bob), 403, 'OUT_OF_SCOPE');
    await fails(api('GET', `/invoices/${i.id}/pdf`, bob), 403, 'OUT_OF_SCOPE');
    await fails(issuing(i, {}, bob), 403, 'OUT_OF_SCOPE');
    await fails(api('POST', `/businesses/${biz}/invoices`, bob, typed()), 403, 'OUT_OF_SCOPE');
    const range = `from=${today}&to=${today}`;
    expect((await get<InvoiceList>(`/businesses/${biz}/invoices?${range}`, bob)).rows).toEqual([]);
    expect((await get<InvoiceList>(`/businesses/${biz}/invoices?${range}`, ana)).rows).toHaveLength(
      1,
    );
    await fails(api('GET', `/invoices/${i.id}`, till.slice(0, -3) + 'xxx'), 401, 'UNAUTHORIZED');
    const other = await loginAs(ctx.app, ORG_B.ownerEmail);
    for (const url of [
      `/invoices/${i.id}`,
      `/invoices/${i.id}/pdf`,
      `/businesses/${biz}/invoices?${range}`,
    ])
      expect((await api('GET', url, other)).statusCode).toBe(404);
    expect((await issuing(i, {}, other)).statusCode).toBe(404);
    expect((await crediting(i, null, {}, other)).statusCode).toBe(404);
  });

  it('roles from before keep what they could do, and get no more: twice changes nothing', async () => {
    const make = (key: string, permissions: string[]) =>
      owners.db
        .insert(schema.roles)
        .values({ orgId: org, key, name: key, permissions: permissions as never, isSystem: false })
        .returning({ id: schema.roles.id });
    const roles = [
      ...(await make('custom-a', ['customers:manage'])),
      ...(await make('custom-b', ['customers:manage', 'customers:write_off'])),
      ...(await make('custom-c', ['staff:manage', 'finance:manage'])),
      ...(await make('custom-d', ['pos:use'])),
    ];
    const file = readFileSync(
      new URL('../../../packages/db/migrations/pg/0155_invoices_rules.sql', import.meta.url),
      'utf8',
    );
    const given = file.split('--> statement-breakpoint').filter((q) => q.includes('UPDATE roles'));
    expect(given.length).toBeGreaterThan(2);
    for (let i = 0; i < 2; i++) for (const q of given) await owners.db.execute(sql.raw(q));
    const of = async (id: string) =>
      (await owners.db.select().from(schema.roles).where(eq(schema.roles.id, id)))[0]!.permissions
        .filter((p) => p.startsWith('invoices:'))
        .sort();
    expect(await Promise.all(roles.map((r) => of(r.id)))).toEqual([
      ['invoices:manage', 'invoices:view'],
      ['invoices:credit', 'invoices:manage', 'invoices:view'],
      ['invoices:view'],
      [],
    ]);
  });
});

describe('sending', () => {
  const mail = () =>
    ctx.services.mailer as unknown as Omit<LogMailer, 'delivers'> & { delivers: boolean };
  afterEach(() => {
    mail().delivers = false;
  });

  it('is refused without a mail service, and else keeps who, when and to whom', async () => {
    const i = await issue(await draft());
    expect(i.emailConfigured).toBe(false);
    await fails(
      api('POST', `/invoices/${i.id}/send`, owner, { id: newId(), to: 'pam@bright.test' }),
      409,
      'NO_MAIL_SERVICE',
    );
    expect(await count('invoice_mails')).toBe(0);
    mail().delivers = true;
    const before = mail().sent.length;
    const body = { id: newId(), to: 'Pam@Bright.test' };
    const sent = await post<Invoice>(`/invoices/${i.id}/send`, body, ana);
    await post(`/invoices/${i.id}/send`, body, ana);
    expect(mail().sent.length).toBe(before + 1);
    const m = mail().sent.at(-1)!;
    expect(m.to).toBe('pam@bright.test');
    expect(m.subject).toContain('INV-000001');
    expect(Buffer.from(m.attachments![0]!.content).subarray(0, 5).toString()).toBe('%PDF-');
    expect(sent.mails).toMatchObject([{ to: 'pam@bright.test', byName: 'Ana', status: 'sent' }]);
    expect(sent.emailConfigured).toBe(true);
    await fails(
      api('POST', `/invoices/${(await draft()).id}/send`, owner, { id: newId(), to: 'a@b.test' }),
      409,
      'NOT_ISSUED',
    );
    const send = vi
      .spyOn(mail(), 'send')
      .mockRejectedValueOnce(new Error('The mail service answered 500'));
    const failed = await api('POST', `/invoices/${i.id}/send`, owner, {
      id: newId(),
      to: 'a@b.test',
    });
    expect(failed.statusCode).toBe(502);
    send.mockRestore();
    expect((await invoice(i.id)).mails[0]).toMatchObject({ status: 'failed' });
    // Nothing was posted or changed by it.
    expect(await count('journal_entries')).toBe(1);
  });
});
