import { schema } from '@tably/db/pg';
import {
  addDays,
  newId,
  type CashFlowReport,
  type CustomerDetail,
  type CustomerLedger,
  type CustomerStatement,
  type GuestCredit,
  type Order,
  type PosCustomer,
  type StaffAccount,
  type StaffCredit,
  type StaffCreditReport,
  type TransferRegister,
  type WriteOffRegister,
} from '@tably/domain';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, withTenant } from '../src/db';
import { reconcileCredit } from '../src/stock/reconcile-job';
import {
  bearer,
  createTestApp,
  expectPgError,
  loginAs,
  MANAGER_PIN,
  ORG_A,
  ORG_B,
  resetDatabase,
  STAFF_PIN,
} from './helpers';

/*
 * Staff credit and debts moved between two people (docs/phase-9-plan.md §9): account 1060, a manager for every bill, nobody
 * their own, wages only as far as the payroll results say, and a transfer that leaves the total alone.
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

const { org, business: biz, location: loc, staffMembership: samId } = ORG_A.ids;
const miaId = ORG_A.manager!.membershipId;
const PASSWORD = 'member-password-1';
/** Alice; Olga, a second owner; Sam, a waiter at the till; Mia, the manager at the till; Ben, a bookkeeper. */
let alice: string;
let olga: { id: string; token: string };
let ben: string;
let samTill: string;
let miaTill: string;
let today: string;
let tax: string;
let food: string;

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
  expect(r.json().error.code, r.body).toBe(code);
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const post = <T = any>(url: string, body: unknown, token = alice) =>
  ok<T>(api('POST', url, token, body));

async function person(name: string, roleKey: string, locationId: string | null = null) {
  const email = `${name.toLowerCase()}@alpha.test`;
  const { membershipId } = await post('/staff', {
    displayName: name,
    roleKey,
    email,
    password: PASSWORD,
    locationId,
  });
  return { id: membershipId as string, token: await loginAs(ctx.app, email, PASSWORD) };
}
const pinLogin = async (membershipId: string, pin: string) =>
  (
    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/pin-login',
      headers: { 'x-device-token': ORG_A.deviceToken },
      payload: { membershipId, pin },
    })
  ).json().accessToken as string;

const settings = (enabled: boolean, limitMinor = 10_000, dueDays = 30) =>
  api('PUT', `/businesses/${biz}/staff-credit/settings`, alice, { enabled, limitMinor, dueDays });
const open = (membershipId: string, token = alice, limitMinor = 10_000) =>
  api('POST', `/businesses/${biz}/staff-credit/accounts`, token, {
    membershipId,
    limitMinor,
    dueDays: 30,
  });
const accountFor = async (membershipId: string, limitMinor = 10_000) =>
  (await ok(open(membershipId, alice, limitMinor))).id as string;
const list = () => ok<StaffCredit>(api('GET', `/businesses/${biz}/staff-credit`, alice));
const account = (id: string, token = alice) =>
  ok<StaffAccount>(api('GET', `/staff-accounts/${id}`, token));
const owes = async (id: string) => (await account(id)).owedMinor;

/** A bill for this much before tax, sent and ready to pay. */
async function bill(basePriceMinor: number, token = samTill): Promise<Order> {
  const item = await post(`/businesses/${biz}/menu-items`, {
    categoryId: food,
    taxCategoryId: tax,
    name: `Dish ${newId()}`,
    basePriceMinor,
  });
  const o = await post<Order>('/orders', { locationId: loc, type: 'takeaway', covers: 1 }, token);
  await post(`/orders/${o.id}/lines`, { menuItemId: item.id, quantity: 1, course: 1 }, token);
  return (await post(`/orders/${o.id}/send`, {}, token)).order;
}
const MIA = { membershipId: miaId, pin: MANAGER_PIN };
const SAM = { membershipId: samId, pin: STAFF_PIN };
const putOn = (o: Order, customerId: string, approval: object | null = MIA, token = samTill) =>
  api('POST', `/orders/${o.id}/payments`, token, {
    method: 'account',
    amountMinor: o.totalMinor,
    customerId,
    ...(approval ? { approval } : {}),
  });
/** On their account, approved by Mia. */
async function owe(customerId: string, basePriceMinor: number) {
  const o = await bill(basePriceMinor);
  return (await ok(putOn(o, customerId))).order as Order;
}

const pays = (id: string, amountMinor: number, more: object = {}, token = alice) =>
  api('POST', `/staff-accounts/${id}/payments`, token, {
    id: newId(),
    amountMinor,
    paidOn: today,
    method: 'bank',
    locationId: loc,
    ...more,
  });

async function guest(name: string, limitMinor = 1_000_000): Promise<string> {
  const { id } = await post(`/businesses/${biz}/customers`, { name, consent: true });
  await ok(api('PUT', `/customers/${id}/credit`, alice, { limitMinor, dueDays: 14 }));
  return id;
}
const customer = (id: string) => ok<CustomerDetail>(api('GET', `/customers/${id}`, alice));

const ask = (
  from: string,
  toId: string,
  amountMinor: number,
  token = alice,
  kind: 'staff-accounts' | 'customers' = 'staff-accounts',
) =>
  api(
    'POST',
    kind === 'customers'
      ? `/customers/${from}/credit/transfers`
      : `/staff-accounts/${from}/transfers`,
    token,
    { id: newId(), toId, amountMinor, reason: 'She ordered half of it' },
  );
const decide = (id: string, what: 'approve' | 'reject' | 'withdraw' | 'undo', token = olga.token) =>
  api('POST', `/credit-transfers/${id}/${what}`, token, {
    ...(what === 'reject' || what === 'undo' ? { reason: 'Wrong person' } : {}),
  });

/** Debits less credits of these entries by source, in the order of the books. */
async function entries(...sources: string[]) {
  const { rows } = await owners.db.execute<{ source: string; code: string; net: string }>(sql`
    select coalesce(e.source_type, '') || case when e.reverses_entry_id is null then '' else ' undone' end as source,
      a.code, (l.debit_minor - l.credit_minor)::text as net
    from journal_entries e join journal_lines l on l.entry_id = e.id join accounts a on a.id = l.account_id
    where e.business_id = ${biz} and e.source_type in (${sql.join(
      sources.map((s) => sql`${s}`),
      sql`, `,
    )})
    order by e.entry_no, l.debit_minor desc, a.code`);
  return rows.map((r) => [r.source, r.code, Number(r.net)]);
}
async function booked(code: string, upTo = '2099-12-31') {
  const { rows } = await owners.db.execute<{ net: string }>(sql`
    select coalesce(sum(l.debit_minor - l.credit_minor), 0) as net from journal_lines l
    join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id
    where a.business_id = ${biz} and a.code = ${code} and e.entry_date <= ${upTo}`);
  return Number(rows[0]!.net);
}
const count = async (what: string) =>
  Number(
    (await owners.db.execute<{ n: string }>(sql.raw(`select count(*) as n from ${what}`))).rows[0]!
      .n,
  );
const report = (from: string, to: string, token = alice) =>
  ok<StaffCreditReport>(
    api('GET', `/businesses/${biz}/staff-credit-report?from=${from}&to=${to}`, token),
  );
const register = (from = today, to = today, token = alice) =>
  ok<TransferRegister>(
    api('GET', `/businesses/${biz}/credit-transfers?from=${from}&to=${to}`, token),
  );

/** Staff against 1060 and guests against 1050, on every page that says so, and the hourly check. */
async function agrees(from = addDays(today, -40), to = addDays(today, 40)) {
  const staff = await report(from, to);
  expect(staff.books.matches).toBe(true);
  expect(staff.totals.closingMinor).toBe(await booked('1060', to));
  expect(staff.totals.openingMinor).toBe(await booked('1060', addDays(from, -1)));
  expect(staff.totals.movedMinor).toBe(0);
  const page = await list();
  expect(page).toMatchObject({ matchesBooks: true, booksMinor: await booked('1060') });
  const ledger = await ok<CustomerLedger>(
    api('GET', `/businesses/${biz}/customer-ledger?from=${from}&to=${to}`, alice),
  );
  expect(ledger.books.matches).toBe(true);
  expect(ledger.totals.closingMinor).toBe(await booked('1050', to));
  expect(ledger.totals.movedMinor).toBe(0);
  const guests = await ok<GuestCredit>(api('GET', `/businesses/${biz}/guest-credit`, alice));
  expect(guests).toMatchObject({ matchesBooks: true, booksMinor: await booked('1050') });
  expect((await register(from, to)).matches).toBe(true);
  await withTenant(ctx.services.db, org, async (tx) => {
    expect(await reconcileCredit(tx, biz)).toEqual([]);
  });
  return { staff, page, ledger, guests };
}

/** A pay run posted today whose results took this much off Sam's pay. */
async function payRun(deductionsMinor: number, from = -20): Promise<string> {
  const day = addDays(today, from + 1);
  const inAt = new Date(`${day}T15:00:00Z`);
  await owners.db.insert(schema.timeEntries).values({
    orgId: org,
    businessId: biz,
    locationId: loc,
    membershipId: samId,
    tradingDay: day,
    clockedInAt: inAt,
    clockedOutAt: new Date(inAt.getTime() + 8 * 3_600_000),
    source: 'terminal',
  });
  const period = await post(`/businesses/${biz}/pay-periods`, {
    startsOn: addDays(today, from),
    endsOn: addDays(today, from + 6),
    payDate: today,
  });
  await post(`/locations/${loc}/timesheets/approve`, {
    periodId: period.id,
    membershipIds: [samId],
  });
  await post(`/pay-periods/${period.id}/approve`, {});
  const { run } = await post(`/pay-periods/${period.id}/pay-run`, {});
  await post(`/pay-runs/${run.id}/results`, {
    results: [
      {
        membershipId: samId,
        grossMinor: 90_000,
        tipsMinor: 0,
        employeeTaxesMinor: 10_000,
        deductionsMinor,
        netMinor: 80_000 - deductionsMinor,
        employerTaxesMinor: 5_000,
        employerBenefitsMinor: 0,
      },
    ],
    fileName: 'results.csv',
  });
  return run.id;
}
const postRun = (id: string) => ok(api('POST', `/pay-runs/${id}/post`, alice));
const fromWages = (id: string, payRunId: string, amountMinor: number, token = alice) =>
  api('POST', `/staff-accounts/${id}/payments`, token, {
    id: newId(),
    method: 'wages',
    amountMinor,
    payRunId,
  });

beforeEach(async () => {
  await resetDatabase();
  alice = await loginAs(ctx.app, ORG_A.ownerEmail);
  tax = (await post(`/businesses/${biz}/tax-categories`, { name: 'Sales tax', ratePpm: 88_750 }))
    .id;
  food = (await post(`/businesses/${biz}/menu-categories`, { name: 'Food' })).id;
  olga = await person('Olga', 'owner');
  ben = (await person('Ben', 'bookkeeper')).token;
  samTill = await pinLogin(samId, STAFF_PIN);
  miaTill = await pinLogin(miaId, MANAGER_PIN);
  today = (await list()).today;
});

describe('the example of the plan', () => {
  it('to the cent: two bills, wages, a debt moved, in the books, the report and the cash flow', async () => {
    await ok(settings(true));
    const sam = await accountFor(samId);
    const mia = await accountFor(miaId, 15_000);

    expect((await owe(sam, 2_000)).totalMinor).toBe(2_178);
    expect((await owe(sam, 3_000)).totalMinor).toBe(3_266);
    expect(await entries('order')).toEqual([
      ['order', '1060', 2_178],
      ['order', '2100', -178],
      ['order', '4000', -2_000],
      ['order', '1060', 3_266],
      ['order', '2100', -266],
      ['order', '4000', -3_000],
    ]);

    const run = await payRun(4_000);
    await postRun(run);
    expect(await booked('2420')).toBe(-4_000);
    expect((await account(sam)).wages).toMatchObject([
      { payRunId: run, takenOffMinor: 4_000, leftMinor: 4_000, paidOn: today },
    ]);
    await ok(fromWages(sam, run, 3_000));
    expect(await entries('guest_credit_payment')).toEqual([
      ['guest_credit_payment', '2420', 3_000],
      ['guest_credit_payment', '1060', -3_000],
    ]);
    expect(await booked('2420')).toBe(-1_000);
    expect(await owes(sam)).toBe(2_444);

    const dueOn = addDays(today, 30);
    const before = await count('journal_entries');
    const { id } = await ok(ask(sam, mia, 1_000));
    // Asked: nothing posted, nobody owes anything else.
    expect(await count('journal_entries')).toBe(before);
    expect([await owes(sam), await owes(mia)]).toEqual([2_444, 0]);
    await ok(decide(id, 'approve'));
    expect(await entries('credit_transfer')).toEqual([
      ['credit_transfer', '1060', 1_000],
      ['credit_transfer', '1060', -1_000],
    ]);
    expect([await owes(sam), await owes(mia)]).toEqual([1_444, 1_000]);
    expect(await booked('1060')).toBe(2_444);
    expect((await account(mia)).account.bills).toMatchObject([
      { movedFrom: 'Sam Alpha', orderId: null, dueOn, chargedMinor: 1_000, leftMinor: 1_000 },
    ]);

    const { staff, page } = await agrees();
    expect(staff.rows).toMatchObject([
      {
        name: 'Mia Manager',
        openingMinor: 0,
        chargedMinor: 0,
        paidMinor: 0,
        movedMinor: 1_000,
        closingMinor: 1_000,
        limitMinor: 15_000,
        oldestDueOn: dueOn,
      },
      {
        name: 'Sam Alpha',
        openingMinor: 0,
        chargedMinor: 5_444,
        refundedMinor: 0,
        paidMinor: 3_000,
        wagesMinor: 3_000,
        writtenOffMinor: 0,
        movedMinor: -1_000,
        closingMinor: 1_444,
        limitMinor: 10_000,
      },
    ]);
    expect(page.tiles).toEqual({
      owedMinor: 2_444,
      peopleOwing: 2,
      lateMinor: 0,
      paidThisMonthMinor: 3_000,
      wagesThisMonthMinor: 3_000,
    });

    // The rest by bank. Neither the wages nor the transfer moved any cash.
    await ok(pays(sam, 1_444));
    const flow = await ok<CashFlowReport>(
      api('GET', `/businesses/${biz}/cash-flow?from=${today}&to=${today}`, alice),
    );
    const line = (label: string) =>
      flow.sections.flatMap((s) => s.lines).find((l) => l.label === label)?.amountMinor;
    expect(line('Paid by staff')).toBe(1_444);
    expect(line('Put on staff accounts')).toBeUndefined();
    await agrees();
  });

  it('a refund to the account, and to money', async () => {
    await ok(settings(true));
    const sam = await accountFor(samId);
    const o = await owe(sam, 2_000);
    // Sam asks Mia for the refund: she is somebody else, but Sam is at the till.
    const refund = (token: string, approval?: object) =>
      api('POST', `/orders/${o.id}/refunds`, token, {
        reason: 'Sent back',
        method: 'account',
        customerId: sam,
        ...(approval ? { approval } : {}),
      });
    await fails(refund(samTill, MIA), 403, 'OWN_CREDIT');
    await ok(refund(miaTill));
    expect(await entries('refund')).toEqual([
      ['refund', '4000', 2_000],
      ['refund', '2100', 178],
      ['refund', '1060', -2_178],
    ]);
    expect(await owes(sam)).toBe(0);
    await agrees();
  });
});

describe('when a bill may go on a staff account', () => {
  it('only once it is on; turned off again, what is owed can still be paid back', async () => {
    expect((await list()).settings).toEqual({ enabled: false, limitMinor: 10_000, dueDays: 30 });
    await fails(open(samId), 409, 'STAFF_CREDIT_OFF');
    await ok(settings(true, 8_000, 14));
    await ok(settings(true, 8_000, 14));
    const sam = await accountFor(samId);
    await fails(open(samId), 409, 'ACCOUNT_EXISTS');
    await owe(sam, 2_000);
    await ok(settings(false));
    const o = await bill(1_000);
    await fails(putOn(o, sam), 409, 'STAFF_CREDIT_OFF');
    await ok(pays(sam, 1_000));
    expect(await owes(sam)).toBe(1_178);
    // Who did what, and nothing for saving the same again.
    expect((await list()).changes.map((c) => [c.byName, c.what])).toEqual([
      [
        'Alice Alpha',
        'Turned off, new accounts: limit $80.00 → $100.00, due after 14 days → after 30 days',
      ],
      [
        'Alice Alpha',
        'Turned on, new accounts: limit $100.00 → $80.00, due after 30 days → after 14 days',
      ],
    ]);
    await agrees();
  });

  it('never with the account 1060 used for something else', async () => {
    await owners.db
      .update(schema.accounts)
      .set({ isSystem: false, name: 'Key deposits' })
      .where(and(eq(schema.accounts.businessId, biz), eq(schema.accounts.code, '1060')))
      .catch(async () => {
        // The guard keeps a system account one: as a business that had the code before the migration.
        await owners.db.transaction(async (tx) => {
          await tx.execute(sql`set local session_replication_role = replica`);
          await tx
            .update(schema.accounts)
            .set({ isSystem: false, name: 'Key deposits' })
            .where(and(eq(schema.accounts.businessId, biz), eq(schema.accounts.code, '1060')));
        });
      });
    expect(await list()).toMatchObject({ accountTaken: true, matchesBooks: true });
    await fails(settings(true), 409, 'ACCOUNT_TAKEN');
    await ok(settings(false, 5_000));
    // It stays the business's own: entries by hand, and its own name on the cash flow.
    const { accounts } = await ok(api('GET', `/businesses/${biz}/accounts`, alice));
    const idOf = (code: string) => accounts.find((a: { code: string }) => a.code === code).id;
    await post(`/businesses/${biz}/manual-entries`, {
      entryDate: today,
      description: 'Deposit for a key',
      locationId: null,
      submit: true,
      lines: [
        { accountId: idOf('1060'), debitMinor: 2_500, creditMinor: 0 },
        { accountId: idOf('1100'), debitMinor: 0, creditMinor: 2_500 },
      ],
    });
    const flow = await ok(
      api('GET', `/businesses/${biz}/cash-flow?from=${today}&to=${today}`, alice),
    );
    expect(flow.sections[0].lines).toContainEqual(
      expect.objectContaining({ label: '1060 Key deposits', amountMinor: -2_500 }),
    );
  });

  it('with a manager who is somebody else, within the limit, not on hold and not after they left', async () => {
    await ok(settings(true));
    const sam = await accountFor(samId, 5_000);
    const o = await bill(2_000);
    await fails(putOn(o, sam, null), 403, 'APPROVAL_REQUIRED');
    await fails(putOn(o, sam, { membershipId: miaId, pin: '0000' }), 403, 'INVALID_PIN');
    // Sam's own PIN approves nothing: a waiter.
    await fails(putOn(o, sam, SAM), 403, 'NOT_AN_APPROVER');
    const paid = await ok(putOn(o, sam));
    expect(paid.payment).toMatchObject({ method: 'account', approvedByName: 'Mia Manager' });
    // A colleague is no customer: the bill is nobody's.
    expect(paid.order).toMatchObject({ customerId: null, status: 'paid' });

    await fails(putOn(await bill(3_000), sam), 409, 'OVER_LIMIT');
    await ok(api('POST', `/staff-accounts/${sam}/hold`, alice, { reason: 'Two warnings' }));
    const small = await bill(100);
    await fails(putOn(small, sam), 409, 'ON_HOLD');
    await fails(putOn(small, sam, null, miaTill), 409, 'ON_HOLD');
    await ok(api('POST', `/staff-accounts/${sam}/hold`, alice, { reason: null }));
    await ok(api('POST', `/staff-accounts/${sam}/hold`, alice, { reason: null }));
    // Mia at the till herself needs nobody else for Sam, and it says that she approved.
    const byMia = await ok(putOn(small, sam, null, miaTill));
    expect(byMia.payment.approvedByName).toBe('Mia Manager');
    expect((await account(sam)).changes.map((c) => c.what)).toEqual([
      'Taken off hold',
      'On hold: Two warnings',
      'Opened: limit $50.00, due after 30 days',
    ]);

    await ok(api('PATCH', `/staff/${samId}`, alice, { isActive: false }));
    const later = await bill(100, miaTill);
    await fails(putOn(later, sam, null, miaTill), 409, 'STAFF_LEFT');
    expect((await list()).rows).toMatchObject([{ id: sam, left: true, owedMinor: 2_287 }]);
    await ok(pays(sam, 2_287));
    await agrees();
  });

  it('a manager’s own bill takes another manager, whoever is signed in', async () => {
    await ok(settings(true));
    const mia = await accountFor(miaId);
    const { membershipId } = await post('/staff', {
      displayName: 'Max',
      roleKey: 'manager',
      pin: '8642',
      locationId: loc,
    });
    const MAX = { membershipId, pin: '8642' };
    const o = await bill(1_000);
    // By a waiter with her PIN, by herself, by herself with her own PIN.
    await fails(putOn(o, mia), 403, 'OWN_CREDIT');
    await fails(putOn(o, mia, null, miaTill), 403, 'APPROVAL_REQUIRED');
    await fails(putOn(o, mia, MIA, miaTill), 403, 'OWN_CREDIT');
    const paid = await ok(putOn(o, mia, MAX, miaTill));
    expect(paid.payment.approvedByName).toBe('Max');
  });

  it('two bills at once never go over the limit together', async () => {
    await ok(settings(true));
    const sam = await accountFor(samId, 3_000);
    const [a, b] = [await bill(2_000), await bill(2_000)];
    const done = await Promise.all([putOn(a, sam, null, miaTill), putOn(b, sam, null, miaTill)]);
    expect(done.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(await owes(sam)).toBe(2_178);
  });
});

describe('nobody their own', () => {
  it('every action is refused, also with a second membership', async () => {
    await ok(settings(true));
    await fails(open(ORG_A.ids.ownerMembership), 403, 'OWN_CREDIT');
    const mine = (await ok(open(ORG_A.ids.ownerMembership, olga.token))).id as string;
    const other = await accountFor(samId);
    await owe(mine, 5_000);
    await owe(other, 5_000);

    // Alice again, by another membership of the same person.
    const second = newId();
    await owners.db.insert(schema.memberships).values({
      id: second,
      orgId: org,
      userId: ORG_A.ids.ownerUser,
      businessId: biz,
      roleId: ORG_A.ids.roles.owner,
    });
    await fails(open(second, olga.token), 409, 'ACCOUNT_EXISTS');
    const page = await account(mine);
    expect(page).toMatchObject({ own: true, owedMinor: 5_444 });
    for (const [url, body] of [
      ['', { limitMinor: 1_000_000, dueDays: 30 }],
      ['/hold', { reason: null }],
      ['/hold', { reason: 'Me' }],
      [
        '/payments',
        { id: newId(), amountMinor: 100, paidOn: today, method: 'bank', locationId: loc },
      ],
      ['/payments', { id: newId(), amountMinor: 100, method: 'wages', payRunId: newId() }],
      ['/write-offs', { id: newId(), amountMinor: 100, reason: 'No' }],
      ['/write-offs', { id: newId(), amountMinor: 100, reason: 'No', own: true }],
      ['/transfers', { id: newId(), toId: other, amountMinor: 100, reason: 'No' }],
      [
        '/payouts',
        { id: newId(), amountMinor: 100, paidOn: today, method: 'bank', locationId: loc },
      ],
    ] as const)
      await fails(
        api(url === '' ? 'PUT' : 'POST', `/staff-accounts/${mine}${url}`, alice, body),
        403,
        'OWN_CREDIT',
      );
    // Nor take a debt of somebody else, agree to, turn down or undo a move, or undo a repayment.
    await fails(ask(other, mine, 100), 403, 'OWN_CREDIT');
    const { id } = await ok(ask(mine, other, 100, olga.token));
    await fails(decide(id, 'approve', alice), 403, 'OWN_CREDIT');
    await fails(decide(id, 'reject', alice), 403, 'OWN_CREDIT');
    const gone = (
      await ok(
        api('POST', `/staff-accounts/${mine}/write-offs`, olga.token, {
          id: newId(),
          amountMinor: 200,
          reason: 'No',
        }),
      )
    ).id;
    await fails(api('POST', `/write-off-requests/${gone}/approve`, alice), 403, 'OWN_CREDIT');
    const repaid = (await ok(pays(mine, 300, {}, olga.token))).id;
    await fails(
      api('POST', `/guest-credit-entries/${repaid}/undo`, alice, { reason: 'No' }),
      403,
      'OWN_CREDIT',
    );
    expect(await owes(mine)).toBe(5_144);
    await agrees();
  });

  it('nor pays back their own at the till, and it never says more than was owed', async () => {
    await ok(settings(true));
    const sam = await accountFor(samId);
    await owe(sam, 2_000);
    const shift = await post(`/locations/${loc}/shifts`, { openingFloatMinor: 10_000 }, miaTill);
    const cash = (amountMinor: number, token: string) =>
      api('POST', `/shifts/${shift.id}/cash`, token, {
        id: newId(),
        kind: 'in',
        amountMinor,
        customerId: sam,
      });
    await fails(cash(1_000, samTill), 403, 'OWN_CREDIT');
    await fails(cash(2_179, miaTill), 409, 'MORE_THAN_OWED');
    await ok(cash(1_000, miaTill));
    expect(await entries('guest_credit_payment')).toEqual([
      ['guest_credit_payment', '1000', 1_000],
      ['guest_credit_payment', '1060', -1_000],
    ]);
    await agrees();
  });
});

describe('paid back from wages', () => {
  it('never more than the results took off, never twice, only from a posted run', async () => {
    await ok(settings(true));
    const sam = await accountFor(samId);
    await owe(sam, 6_000);
    const run = await payRun(2_000);
    await fails(fromWages(sam, run, 500), 409, 'NOT_POSTED');
    await postRun(run);
    await fails(fromWages(sam, run, 2_001), 409, 'MORE_THAN_TAKEN_OFF');
    await fails(fromWages(sam, newId(), 100), 404, 'NOT_FOUND');
    // Two at once: together more than was taken off.
    const both = await Promise.all([fromWages(sam, run, 1_500), fromWages(sam, run, 1_500)]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    await fails(fromWages(sam, run, 501), 409, 'MORE_THAN_TAKEN_OFF');
    expect((await account(sam)).wages).toMatchObject([{ takenOffMinor: 2_000, leftMinor: 500 }]);
    // The same form sent twice records once.
    const body = { id: newId(), method: 'wages', amountMinor: 200, payRunId: run };
    await post(`/staff-accounts/${sam}/payments`, body);
    await post(`/staff-accounts/${sam}/payments`, body);
    expect(await booked('2420')).toBe(-300);

    // The run stands while a repayment comes from it.
    const reverse = () => api('POST', `/pay-runs/${run}/reverse`, alice, { reason: 'Wrong hours' });
    await fails(reverse(), 409, 'REPAID_FROM_WAGES');
    const { account: view } = await account(sam);
    for (const e of view.entries)
      await post(`/guest-credit-entries/${e.id}/undo`, { reason: 'Run reversed' });
    expect(await booked('2420')).toBe(-2_000);
    await ok(reverse());
    await fails(fromWages(sam, run, 100), 409, 'NOT_POSTED');
    expect((await account(sam)).wages).toEqual([]);
    expect(await owes(sam)).toBe(6_532);
    await agrees();
  });

  it('never more than they owe', async () => {
    await ok(settings(true));
    const sam = await accountFor(samId);
    await owe(sam, 1_000);
    const run = await payRun(5_000);
    await postRun(run);
    await fails(fromWages(sam, run, 1_090), 409, 'MORE_THAN_OWED');
    await ok(fromWages(sam, run, 1_089));
  });
});

describe('a debt moved', () => {
  it('between two customers: 1050 stays, the old due day too, on every page', async () => {
    const [dana, bright] = [await guest('Dana Whitfield'), await guest('Bright Dental')];
    await owe(dana, 4_000);
    vi.useFakeTimers({ now: new Date(Date.now() + 3 * 86_400_000), toFake: ['Date'] });
    alice = await loginAs(ctx.app, ORG_A.ownerEmail);
    olga.token = await loginAs(ctx.app, 'olga@alpha.test', PASSWORD);
    const later = addDays(today, 3);
    const { id } = await ok(ask(dana, bright, 1_355, alice, 'customers'));
    expect((await register(later, later)).waiting).toMatchObject([
      {
        id,
        staff: false,
        mine: true,
        from: { id: dana, owedMinor: 4_355 },
        to: { id: bright, owedMinor: 0 },
      },
    ]);
    await ok(decide(id, 'approve'));
    expect(await booked('1050')).toBe(4_355);
    expect((await customer(dana)).credit!.owedMinor).toBe(3_000);
    const theirs = await customer(bright);
    expect(theirs.credit!.owedMinor).toBe(1_355);
    expect(theirs.account!.bills).toMatchObject([
      { movedFrom: 'Dana Whitfield', dueOn: addDays(today, 14), leftMinor: 1_355 },
    ]);
    expect(theirs.transfers).toMatchObject([{ id, status: 'approved', entryDate: later }]);
    // It is no bill of theirs, so no invoice can list it.
    expect(await ok(api('GET', `/customers/${bright}/uninvoiced-bills`, alice))).toEqual({
      bills: [],
    });
    // Nothing of it is a visit or money spent.
    expect(theirs).toMatchObject({ visits: 0, spentMinor: 0 });

    const st = await ok<CustomerStatement>(
      api('GET', `/customers/${bright}/statement?from=${today}&to=${later}`, alice),
    );
    expect(st).toMatchObject({ openingMinor: 0, closingMinor: 1_355, notDueMinor: 1_355 });
    expect(st.movements).toMatchObject([{ kind: 'moved_in', amountMinor: 1_355 }]);
    const { ledger, guests } = await agrees();
    expect(ledger.rows.map((r) => [r.name, r.movedMinor, r.closingMinor])).toEqual([
      ['Bright Dental', 1_355, 1_355],
      ['Dana Whitfield', -1_355, 3_000],
    ]);
    expect(guests.tiles.chargedThisMonthMinor).toBe(
      today.slice(0, 7) === later.slice(0, 7) ? 4_355 : 0,
    );

    await ok(decide(id, 'undo', alice));
    expect(await entries('credit_transfer')).toHaveLength(4);
    expect((await customer(dana)).credit!.owedMinor).toBe(4_355);
    expect((await customer(bright)).credit!.owedMinor).toBe(0);
    await fails(decide(id, 'undo', alice), 409, 'ALREADY_UNDONE');
    const moved = await register(today, later);
    expect(moved.rows.map((r) => [r.undo, r.amountMinor, r.byName])).toEqual([
      [true, -1_355, 'Alice Alpha'],
      [false, 1_355, 'Olga'],
    ]);
    expect(moved.totals).toEqual({ customersMinor: 1_355, staffMinor: 0, undoneMinor: -1_355 });
    await agrees();
  });

  it('takes two people, once, and never more than is owed at the yes', async () => {
    const [a, b] = [await guest('Ann'), await guest('Bob')];
    await owe(a, 2_000);
    await fails(ask(a, b, 2_179, alice, 'customers'), 409, 'MORE_THAN_OWED');
    await fails(ask(a, a, 100, alice, 'customers'), 400, 'SAME_CUSTOMER');
    const none = (await post(`/businesses/${biz}/customers`, { name: 'Cy', consent: true })).id;
    await fails(ask(a, none, 100, alice, 'customers'), 409, 'NO_CREDIT_ACCOUNT');
    const { id } = await ok(ask(a, b, 2_000, alice, 'customers'));
    await fails(ask(a, b, 100, olga.token, 'customers'), 409, 'ALREADY_WAITING');
    await fails(decide(id, 'approve', alice), 403, 'OWN_REQUEST');
    // Paid meanwhile: what was asked is more than is owed now.
    await post(`/customers/${a}/credit/payments`, {
      id: newId(),
      amountMinor: 1_000,
      paidOn: today,
      method: 'bank',
      locationId: loc,
    });
    await fails(decide(id, 'approve'), 409, 'MORE_THAN_OWED');
    await fails(decide(id, 'withdraw'), 403, 'NOT_YOUR_REQUEST');
    await ok(decide(id, 'withdraw', alice));
    await fails(decide(id, 'approve'), 409, 'ALREADY_DECIDED');

    const two = (await ok(ask(a, b, 500, alice, 'customers'))).id as string;
    const third = await person('Otto', 'owner');
    const yes = await Promise.all([decide(two, 'approve'), decide(two, 'approve', third.token)]);
    expect(yes.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(await entries('credit_transfer')).toHaveLength(2);
    // Bob pays part of it: it cannot come back whole.
    await post(`/customers/${b}/credit/payments`, {
      id: newId(),
      amountMinor: 1,
      paidOn: today,
      method: 'bank',
      locationId: loc,
    });
    await fails(decide(two, 'undo'), 409, 'ALREADY_PAID');
    const no = (await ok(ask(a, b, 100, alice, 'customers'))).id as string;
    await ok(decide(no, 'reject'));
    expect((await register()).closed.map((r) => [r.status, r.decisionNote])).toEqual([
      ['rejected', 'Wrong person'],
      ['withdrawn', null],
    ]);
    await agrees();
  });

  it('never between customers and staff, to somebody who left, or off a bill still open', async () => {
    await ok(settings(true));
    const [ann, sam, mia] = [await guest('Ann'), await accountFor(samId), await accountFor(miaId)];
    await owe(ann, 1_000);
    await owe(mia, 1_000).catch(() => null);
    await ok(putOn(await bill(1_000), sam));
    await fails(ask(ann, sam, 100, alice, 'customers'), 400, 'OTHER_KIND');
    await fails(ask(sam, ann, 100), 400, 'OTHER_KIND');
    await fails(ask(sam, mia, 100, alice, 'customers'), 404, 'NOT_FOUND');
    await fails(ask(ann, mia, 100), 404, 'NOT_FOUND');
    const { id } = await ok(ask(sam, mia, 100));
    await ok(api('PATCH', `/staff/${miaId}`, alice, { isActive: false }));
    await fails(decide(id, 'approve'), 409, 'STAFF_LEFT');
    await agrees();

    // Half of a bill on Ann's account while the other half is not paid: not in the books yet.
    const [bob] = [await guest('Bob')];
    const o = await bill(2_000);
    await post(
      `/orders/${o.id}/payments`,
      { method: 'account', amountMinor: 1_000, customerId: bob },
      samTill,
    );
    await fails(ask(bob, ann, 100, alice, 'customers'), 409, 'MORE_THAN_OWED');
  });

  it('after a merge and after a deletion', async () => {
    const [a, b, c] = [await guest('Ann'), await guest('Bob'), await guest('Cy')];
    await owe(a, 2_000);
    const merge = async (keep: string, otherId: string) => {
      const { version } = await ok(
        api('GET', `/customers/${keep}/merge?otherId=${otherId}`, alice),
      );
      await post(`/customers/${keep}/merge`, { otherId, version });
    };
    const first = (await ok(ask(a, b, 500, alice, 'customers'))).id as string;
    await ok(decide(first, 'approve'));
    // Ann's second copy is Cy: what waits is Cy's then.
    const second = (await ok(ask(a, b, 300, alice, 'customers'))).id as string;
    await merge(c, a);
    await ok(decide(second, 'approve'));
    expect((await customer(c)).credit!.owedMinor).toBe(1_378);
    // Both parties one customer: nothing to move, and what was moved cancels out.
    const both = (await ok(ask(c, b, 100, alice, 'customers'))).id as string;
    await merge(b, c);
    await fails(decide(both, 'approve'), 409, 'SAME_CUSTOMER');
    await fails(decide(first, 'undo', alice), 409, 'SAME_CUSTOMER');
    expect((await customer(b)).credit!.owedMinor).toBe(2_178);
    await ok(decide(both, 'withdraw', alice));
    await agrees();

    // Deleted: what waited is taken back, and nothing makes them owe again.
    const d = await guest('Dee');
    const third = (await ok(ask(b, d, 178, alice, 'customers'))).id as string;
    await ok(api('DELETE', `/customers/${d}`, alice));
    expect((await register()).closed[0]).toMatchObject({
      id: third,
      status: 'withdrawn',
      decisionNote: 'The customer was deleted',
      to: { id: null, name: 'Deleted customer' },
    });
    const e = await guest('Eve');
    const fourth = (await ok(ask(b, e, 2_178, alice, 'customers'))).id as string;
    await ok(decide(fourth, 'approve'));
    await ok(api('DELETE', `/customers/${b}`, alice));
    await fails(decide(fourth, 'undo', alice), 404, 'NOT_FOUND');
    await agrees();
  });
});

describe('given up', () => {
  it('like a guest’s debt, in the same register, marked, on 6600 and 1060', async () => {
    await ok(settings(true));
    const sam = await accountFor(samId);
    const mia = await accountFor(miaId);
    await owe(sam, 2_000);
    const o = await bill(1_000, samTill);
    await fails(putOn(o, mia), 403, 'OWN_CREDIT');
    const { id } = await ok(
      api('POST', `/staff-accounts/${sam}/write-offs`, alice, {
        id: newId(),
        amountMinor: 178,
        reason: 'A gift',
      }),
    );
    await fails(api('POST', `/write-off-requests/${id}/approve`, alice), 403, 'OWN_REQUEST');
    await ok(api('POST', `/write-off-requests/${id}/approve`, olga.token));
    expect(await entries('guest_credit_write_off')).toEqual([
      ['guest_credit_write_off', '6600', 178],
      ['guest_credit_write_off', '1060', -178],
    ]);
    const r = await ok<WriteOffRegister>(
      api('GET', `/businesses/${biz}/write-offs?from=${today}&to=${today}`, alice),
    );
    expect(r).toMatchObject({
      books: { matches: true, balanceMinor: 178 },
      rows: [{ staff: true, customerName: 'Sam Alpha', amountMinor: 178 }],
      staffOwedOn: { code: '1060' },
    });
    await post(`/guest-credit-entries/${id}/undo`, { reason: 'Changed our mind' });
    expect(await owes(sam)).toBe(2_178);
    await agrees();
  });

  it('a lone owner may agree to a colleague’s when the only other one is who owes it', async () => {
    await ok(settings(true));
    const hers = (await ok(open(olga.id))).id as string;
    await owe(hers, 1_000);
    expect((await account(hers)).writeOff.alone).toBe(true);
    await ok(
      api('POST', `/staff-accounts/${hers}/write-offs`, alice, {
        id: newId(),
        amountMinor: 89,
        reason: 'Rounding',
        own: true,
      }),
    );
    expect(await owes(hers)).toBe(1_000);
  });
});

describe('who sees what', () => {
  it('a colleague is no customer: in no list, segment, merge, statement, invoice or quotation', async () => {
    await ok(settings(true));
    const [sam, ann] = [await accountFor(samId), await guest('Ann')];
    await owe(sam, 1_000);
    const lists = await Promise.all([
      ok(api('GET', `/businesses/${biz}/customers?all=1`, alice)),
      ok(api('GET', `/businesses/${biz}/guest-credit?filter=all`, alice)),
      ok(api('GET', `/businesses/${biz}/quotations/options`, alice)).catch(() => ({})),
    ]);
    for (const l of lists) expect(JSON.stringify(l)).not.toContain(sam);
    expect(lists[0].tiles).toMatchObject({ customers: 1, owedMinor: 0 });
    for (const [method, url, body] of [
      ['GET', `/customers/${sam}`, undefined],
      ['PUT', `/customers/${sam}`, { name: 'X', consent: true }],
      ['DELETE', `/customers/${sam}`, undefined],
      ['PUT', `/customers/${sam}/credit`, { limitMinor: 1, dueDays: 1 }],
      ['GET', `/customers/${ann}/merge?otherId=${sam}`, undefined],
      ['GET', `/customers/${sam}/merge?otherId=${ann}`, undefined],
      ['POST', `/customers/${ann}/merge`, { otherId: sam, version: 'x' }],
      ['GET', `/customers/${sam}/statement?from=${today}&to=${today}`, undefined],
      ['GET', `/staff-accounts/${ann}`, undefined],
    ] as const) {
      const r = await api(method, url, alice, body);
      expect([url, r.statusCode]).toEqual([url, 404]);
    }
    const o = await bill(500);
    await fails(api('PATCH', `/orders/${o.id}`, samTill, { customerId: sam }), 404, 'NOT_FOUND');
    // No name of anybody in the books.
    const { rows } = await owners.db.execute<{ d: string }>(
      sql`select string_agg(description, ' ') as d from journal_entries where business_id = ${biz}`,
    );
    expect(rows[0]!.d).not.toMatch(/Sam|Ann/);
  });

  it('at the till they are found by name, marked, and what they owe is for managers', async () => {
    await ok(settings(true));
    const sam = await accountFor(samId);
    await owe(sam, 1_000);
    const find = async (token: string, credit = '&credit=true') =>
      (
        await ok<{ customers: PosCustomer[] }>(
          api('GET', `/locations/${loc}/customers?q=sam${credit}`, token),
        )
      ).customers;
    expect(await find(miaTill)).toEqual([
      {
        id: sam,
        name: 'Sam Alpha',
        isCompany: false,
        phoneEnd: null,
        credit: {
          owedMinor: 1_089,
          limitMinor: 10_000,
          hold: null,
          mayBeOld: false,
          staff: { state: 'open', shown: true },
        },
        membershipIds: [samId],
      },
    ]);
    expect((await find(samTill))[0]!.credit).toEqual({
      owedMinor: 0,
      limitMinor: 0,
      hold: null,
      mayBeOld: false,
      staff: { state: 'open', shown: false },
    });
    // Choosing whose bill it is: customers only.
    expect(await find(miaTill, '&credit=false')).toEqual([]);
    // Renamed: the account is called what they are called.
    await ok(api('PATCH', `/staff/${samId}`, alice, { displayName: 'Samuel' }));
    expect((await account(sam)).name).toBe('Samuel');
  });

  it('each page has its own permission, for the whole business, and none for another organisation', async () => {
    await ok(settings(true));
    const sam = await accountFor(samId);
    await owe(sam, 1_000);
    const manager = (await person('Nina', 'manager')).token;
    const bob = await loginAs(ctx.app, ORG_B.ownerEmail);
    const days = `from=${today}&to=${today}`;
    const reads = [
      `/businesses/${biz}/staff-credit`,
      `/staff-accounts/${sam}`,
      `/businesses/${biz}/staff-credit-report?${days}`,
      `/businesses/${biz}/credit-transfers?${days}`,
    ];
    const codes = async (token: string) =>
      Promise.all(reads.map(async (u) => (await api('GET', u, token)).statusCode));
    expect(await codes(olga.token)).toEqual([200, 200, 200, 200]);
    expect(await codes(ben)).toEqual([403, 403, 200, 200]);
    expect(await codes(manager)).toEqual([403, 403, 403, 403]);
    expect(await codes(miaTill)).toEqual([403, 403, 403, 403]);
    expect(await codes(bob)).toEqual([404, 404, 404, 404]);

    const [a, b] = [await guest('Ann'), await guest('Bo')];
    await owe(a, 1_000);
    // A PIN at the till opens none of HQ's actions, whatever the person may do there.
    for (const url of [
      `/guest-credit-entries/${newId()}/undo`,
      `/write-off-requests/${newId()}/withdraw`,
      `/credit-transfers/${newId()}/withdraw`,
      `/staff-accounts/${sam}/transfers`,
    ])
      await fails(
        api('POST', url, miaTill, { id: newId(), toId: newId(), amountMinor: 1, reason: 'No' }),
        403,
        'FORBIDDEN',
      );
    // A manager asks, an owner agrees.
    const { id } = await ok(ask(a, b, 100, manager, 'customers'));
    await fails(decide(id, 'approve', manager), 403, 'MISSING_PERMISSION');
    await fails(decide(id, 'approve', bob), 404, 'NOT_FOUND');
    await fails(ask(sam, a, 100, manager), 403, 'MISSING_PERMISSION');
    await ok(decide(id, 'approve', alice));
    const repaid = (await ok(pays(sam, 100))).id;
    await fails(
      api('POST', `/guest-credit-entries/${repaid}/undo`, manager, { reason: 'No' }),
      404,
      'NOT_FOUND',
    );
  });
});

describe('the database keeps the rules by itself', () => {
  it('no change of a transfer or of who an account is, no own decision, nothing deleted', async () => {
    await ok(settings(true));
    const [sam, mia, ann] = [await accountFor(samId), await accountFor(miaId), await guest('Ann')];
    await owe(sam, 1_000);
    const { id } = await ok(ask(sam, mia, 100));
    const run = (q: ReturnType<typeof sql>) =>
      withTenant(ctx.services.db, org, (tx) => tx.execute(q));
    const more = sql`update credit_transfers set amount_minor = 200 where id = ${id}`;
    await expectPgError(run(more), /permission denied/);
    await expectPgError(owners.db.execute(more), /answered once/);
    const approve = (userId: string, membershipId: string) =>
      run(sql`update credit_transfers set status = 'approved', decided_by_user_id = ${userId},
        decided_by_membership_id = ${membershipId}, decided_by_name = 'x', decided_at = now(),
        entry_date = ${today}, due_on = ${today} where id = ${id}`);
    await expectPgError(approve(ORG_A.manager!.userId, miaId), /their own debt/);
    await expectPgError(
      approve(ORG_A.ids.ownerUser, ORG_A.ids.ownerMembership),
      /credit_transfers_own_check/,
    );
    await ok(decide(id, 'approve'));
    await expectPgError(run(sql`delete from credit_transfers`), /permission denied/);
    await expectPgError(owners.db.execute(sql`delete from credit_transfers`), /never deleted/);
    await expectPgError(
      run(sql`update customers set membership_id = ${miaId} where id = ${sam}`),
      /never changes hands/,
    );
    await expectPgError(
      run(sql`update customers set membership_id = ${samId} where id = ${ann}`),
      /never changes hands/,
    );
    await expectPgError(
      run(sql`update customers set phone = '5550100' where id = ${sam}`),
      /customers_staff_check/,
    );
    await expectPgError(
      run(sql`update staff_credit_changes set by_name = 'x'`),
      /permission denied/,
    );
    await expectPgError(
      run(sql`insert into credit_transfers (id, org_id, business_id, from_customer_id, to_customer_id, amount_minor,
        reason, asked_by_user_id, asked_by_membership_id, asked_by_name) values (${newId()}, ${org}, ${biz}, ${sam},
        ${ann}, 1, 'x', ${ORG_A.ids.ownerUser}, ${ORG_A.ids.ownerMembership}, 'x')`),
      /between two customers, or between two staff/,
    );
  });

  it('the hourly check finds a 1060 that does not fit', async () => {
    await ok(settings(true));
    const sam = await accountFor(samId);
    await owe(sam, 1_000);
    await owners.db.transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.execute(
        sql`update payments set amount_minor = amount_minor - 1 where method = 'account'`,
      );
    });
    await withTenant(ctx.services.db, org, async (tx) => {
      expect(await reconcileCredit(tx, biz)).toMatchObject([{ what: 'staff_credit_vs_ledger' }]);
    });
    expect((await list()).matchesBooks).toBe(false);
  });
});
