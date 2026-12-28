import { schema } from '@tably/db/pg';
import {
  addDays,
  newId,
  type CustomerDetail,
  type CustomerLedger,
  type NavCounts,
  type Order,
  type WriteOffRegister,
} from '@tably/domain';
import { eq, sql } from 'drizzle-orm';
import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb } from '../src/db';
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
 * Giving up a debt takes two people (docs/phase-9-plan.md §6): one asks, another agrees, and only the yes posts, once. The
 * register equals account 6600. money-agrees.test.ts checks the same after random steps.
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
let ana: string;
let today: string;
let tax: string;
let food: string;
let lena: string;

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
async function guest(name: string): Promise<string> {
  const { id } = await post(`/businesses/${biz}/customers`, { name, consent: true });
  await ok(api('PUT', `/customers/${id}/credit`, owner, { limitMinor: 1_000_000, dueDays: 30 }));
  return id;
}
/** Owes this much, on a bill that is closed. */
async function owe(customerId: string, basePriceMinor: number) {
  const item = await post(`/businesses/${biz}/menu-items`, {
    categoryId: food,
    taxCategoryId: tax,
    name: `Dish ${newId()}`,
    basePriceMinor,
  });
  const o = await post<Order>('/orders', { locationId: loc, type: 'takeaway', covers: 1 }, till);
  await post(`/orders/${o.id}/lines`, { menuItemId: item.id, quantity: 1, course: 1 }, till);
  await post(`/orders/${o.id}/send`, {}, till);
  await post(
    `/orders/${o.id}/payments`,
    { method: 'account', amountMinor: basePriceMinor, customerId },
    till,
  );
}
const pays = (customerId: string, amountMinor: number) =>
  post(`/customers/${customerId}/credit/payments`, {
    id: newId(),
    amountMinor,
    paidOn: today,
    method: 'bank',
    locationId: loc,
  });

const asks = (token: string, amountMinor: number, more: object = {}, customerId = lena) =>
  api('POST', `/customers/${customerId}/credit/write-offs`, token, {
    id: newId(),
    amountMinor,
    reason: 'Moved away, no answer',
    ...more,
  });
/** Ana asks; the request's id. */
const asked = async (amountMinor: number, customerId = lena) =>
  (await ok(asks(ana, amountMinor, {}, customerId))).id as string;
const approve = (id: string, token = owner) =>
  api('POST', `/write-off-requests/${id}/approve`, token, {});
const reject = (id: string, token = owner, reason = 'She pays on Friday') =>
  api('POST', `/write-off-requests/${id}/reject`, token, { reason });
const withdraw = (id: string, token = ana) =>
  api('POST', `/write-off-requests/${id}/withdraw`, token, {});
const undo = (id: string, token = owner) =>
  api('POST', `/guest-credit-entries/${id}/undo`, token, { reason: 'She came to pay' });

const register = (from = today, to = today, token = owner) =>
  ok<WriteOffRegister>(api('GET', `/businesses/${biz}/write-offs?from=${from}&to=${to}`, token));
const detail = (id = lena, token = owner) =>
  ok<CustomerDetail>(api('GET', `/customers/${id}`, token));
const owes = async (id = lena) => (await detail(id)).credit!.owedMinor;

async function entries() {
  const { rows } = await owners.db.execute<{ source: string; code: string; net: string }>(sql`
    select e.source_type || case when e.reverses_entry_id is null then '' else ' undone' end as source, a.code,
      (l.debit_minor - l.credit_minor)::text as net
    from journal_entries e join journal_lines l on l.entry_id = e.id join accounts a on a.id = l.account_id
    where e.business_id = ${biz} and (e.source_type = 'guest_credit_write_off' or e.reverses_entry_id in
      (select id from journal_entries where source_type = 'guest_credit_write_off'))
    order by e.entry_no, a.code`);
  return rows.map((r) => [r.source, r.code, Number(r.net)]);
}
const count = async (what: string) =>
  Number(
    (await owners.db.execute<{ n: string }>(sql.raw(`select count(*) as n from ${what}`))).rows[0]!
      .n,
  );
/** The register, account 6600 and the "Written off" column of the customer ledger, over the same days. */
async function agrees(from: string, to: string, token = owner) {
  const r = await register(from, to, token);
  const l = await ok<CustomerLedger>(
    api('GET', `/businesses/${biz}/customer-ledger?from=${from}&to=${to}`, token),
  );
  const { rows } = await owners.db.execute<{ net: string }>(sql`
    select coalesce(sum(l.debit_minor - l.credit_minor), 0) as net from journal_lines l
    join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id
    where a.business_id = ${biz} and a.code = '6600' and e.entry_date between ${from} and ${to}`);
  expect(r.books.balanceMinor).toBe(Number(rows[0]!.net));
  expect(r.books.matches).toBe(true);
  expect(r.books.registerMinor + r.books.typedMinor).toBe(r.books.balanceMinor);
  expect(r.totals.costMinor).toBe(r.books.registerMinor);
  expect(r.totals.costMinor).toBe(l.totals.writtenOffMinor);
  expect(r.rows.reduce((n, x) => n + x.amountMinor, 0)).toBe(r.totals.costMinor);
  return r;
}

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  tax = (await post(`/businesses/${biz}/tax-categories`, { name: 'None', ratePpm: 0 })).id;
  food = (await post(`/businesses/${biz}/menu-categories`, { name: 'Food' })).id;
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/pin-login',
    headers: { 'x-device-token': ORG_A.deviceToken },
    payload: { membershipId: ORG_A.manager!.membershipId, pin: MANAGER_PIN },
  });
  till = res.json().accessToken as string;
  // A manager of one venue, with a password.
  ana = (await person('Ana', 'manager', loc)).token;
  lena = await guest('Lena Ortiz');
  await owe(lena, 4_000);
  today = (await detail()).today;
});

describe('asking posts nothing, only the yes posts', () => {
  it('to the cent, over the three days of the example', async () => {
    const before = await count('journal_entries');
    const id = await asked(4_000);
    expect(await count('journal_entries')).toBe(before);
    expect(await count('guest_credit_entries')).toBe(0);
    expect(await owes()).toBe(4_000);
    const waiting = await agrees(today, today);
    expect(waiting.rows).toEqual([]);
    expect(waiting.waiting).toMatchObject([
      {
        id,
        customerId: lena,
        customerName: 'Lena Ortiz',
        amountMinor: 4_000,
        owedMinor: 4_000,
        owedNowMinor: 4_000,
        reason: 'Moved away, no answer',
        askedByName: 'Ana',
        status: 'waiting',
      },
    ]);
    expect(await ok(approve(id))).toEqual({ id, status: 'approved' });
    expect(await owes()).toBe(0);
    expect(await entries()).toEqual([
      ['guest_credit_write_off', '1050', -4_000],
      ['guest_credit_write_off', '6600', 4_000],
    ]);
    const agreed = await agrees(today, today);
    expect(agreed.waiting).toEqual([]);
    expect(agreed.rows).toMatchObject([
      {
        writeOffId: id,
        undo: false,
        customerName: 'Lena Ortiz',
        amountMinor: 4_000,
        asked: { name: 'Ana' },
        agreed: { ownApproval: false },
        undone: null,
      },
    ]);
    expect(agreed.rows[0]!.agreed!.name).not.toBe('Ana');
    await ok(undo(id));
    expect(await owes()).toBe(4_000);
    const after = await agrees(today, today);
    expect(after.totals).toEqual({ writtenOffMinor: 4_000, undoneMinor: -4_000, costMinor: 0 });
    expect(after.rows.find((r) => r.undo)).toMatchObject({
      amountMinor: -4_000,
      undone: { name: agreed.rows[0]!.agreed!.name, reason: 'She came to pay' },
    });
    const [row] = await owners.db.select().from(schema.guestCreditEntries);
    expect(row!.undoneByMembershipId).toBeTruthy();
  });

  it('turning down needs a reason, taking back is for whoever asked, and neither posts', async () => {
    const before = await count('journal_entries');
    const first = await asked(1_000);
    await fails(reject(first, owner, ' '), 400, 'VALIDATION_ERROR');
    expect(await ok(reject(first))).toEqual({ id: first, status: 'rejected' });
    const second = await asked(2_000);
    await fails(withdraw(second, owner), 403, 'NOT_YOUR_REQUEST');
    expect(await ok(withdraw(second))).toEqual({ id: second, status: 'withdrawn' });
    for (const id of [first, second])
      for (const again of [approve(id), reject(id), withdraw(id)])
        await fails(again, 409, 'ALREADY_DECIDED');
    expect(await count('journal_entries')).toBe(before);
    expect(await owes()).toBe(4_000);
    const r = await agrees(today, today);
    expect(r.closed.map((c) => [c.status, c.decisionNote])).toEqual(
      expect.arrayContaining([
        ['rejected', 'She pays on Friday'],
        ['withdrawn', null],
      ]),
    );
  });

  it('never more than is owed: when asked, and again when agreed', async () => {
    await fails(asks(ana, 4_001), 409, 'MORE_THAN_OWED');
    const id = await asked(3_000);
    await pays(lena, 1_500);
    await fails(approve(id), 409, 'MORE_THAN_OWED');
    expect(await entries()).toEqual([]);
    // It keeps waiting, and shows what is owed now.
    expect((await register()).waiting).toMatchObject([
      { id, owedMinor: 4_000, owedNowMinor: 2_500 },
    ]);
    await ok(withdraw(id));
    await ok(approve(await asked(2_500)));
    expect(await owes()).toBe(0);
    await fails(asks(ana, 1), 409, 'MORE_THAN_OWED');
    await agrees(today, today);
  });

  it('a payment and the yes at the same moment never give up more than was owed', async () => {
    const id = await asked(4_000);
    const race = await Promise.all([
      approve(id),
      api('POST', `/customers/${lena}/credit/payments`, owner, {
        id: newId(),
        amountMinor: 4_000,
        paidOn: today,
        method: 'bank',
        locationId: loc,
      }),
    ]);
    expect(race.map((r) => r.statusCode < 300).sort()).toEqual([false, true]);
    expect(await owes()).toBe(0);
    await agrees(today, today);
  });

  it('is refused in a locked month, and the request keeps waiting', async () => {
    const id = await asked(4_000);
    await owners.db
      .insert(schema.accountingPeriods)
      .values({ orgId: org, businessId: biz, month: today.slice(0, 7), lockedByName: 'Test' });
    await fails(approve(id), 409, 'PERIOD_LOCKED');
    expect(await entries()).toEqual([]);
    expect((await register()).waiting).toHaveLength(1);
  });
});

describe('once', () => {
  it('the same request sent twice waits once, also after it was agreed', async () => {
    const body = { id: newId(), amountMinor: 1_000, reason: 'Moved away, no answer' };
    const send = (more: object = {}, token = ana) => asks(token, 1_000, { ...body, ...more });
    const twice = await Promise.all([send(), send()]);
    expect(twice.map((r) => r.statusCode)).toEqual([201, 201]);
    expect(await count('write_off_requests')).toBe(1);
    await fails(send({ amountMinor: 900 }), 409, 'ID_TAKEN');
    await fails(send({}, owner), 409, 'ID_TAKEN');
    // Another one while the first waits.
    await fails(send({ id: newId() }), 409, 'ALREADY_WAITING');
    await ok(approve(body.id));
    expect(await ok(send())).toEqual({ id: body.id, status: 'approved' });
    expect(await entries()).toHaveLength(2);
    expect(await owes()).toBe(3_000);
  });

  it('two different requests for one guest at the same moment: one waits', async () => {
    const both = await Promise.all([asks(ana, 1_000), asks(owner, 2_000)]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(await count('write_off_requests')).toBe(1);
  });

  it('agreed twice, one after the other and by two people at the same moment', async () => {
    const olga = (await person('Olga', 'owner')).token;
    const first = await asked(1_000);
    await ok(approve(first));
    await fails(approve(first), 409, 'ALREADY_DECIDED');
    const second = await asked(1_500);
    const race = await Promise.all([approve(second), approve(second, olga), approve(second)]);
    expect(race.map((r) => r.statusCode).sort()).toEqual([200, 409, 409]);
    expect(await entries()).toHaveLength(4);
    expect(await owes()).toBe(1_500);
    await agrees(today, today);
  });

  it('agreed and turned down at the same moment: one of the two', async () => {
    const olga = (await person('Olga', 'owner')).token;
    const id = await asked(1_000);
    const [yes, no] = await Promise.all([approve(id), reject(id, olga)]);
    expect([yes.statusCode, no.statusCode].sort()).toEqual([200, 409]);
    expect(await entries()).toHaveLength(yes.statusCode === 200 ? 2 : 0);
    await agrees(today, today);
  });
});

describe('nobody agrees to their own', () => {
  it('with a second owner neither gets past the other', async () => {
    const { token: olga } = await person('Olga', 'owner');
    const mine = (await ok(asks(owner, 1_000))).id as string;
    await fails(approve(mine), 403, 'OWN_REQUEST');
    await fails(asks(owner, 1_000, { own: true }, await guestOwing()), 403, 'SECOND_PERSON_NEEDED');
    expect(await entries()).toEqual([]);
    await ok(approve(mine, olga));
    const hers = (await ok(asks(olga, 1_000))).id as string;
    await fails(approve(hers, olga), 403, 'OWN_REQUEST');
    await ok(approve(hers));
    expect((await register()).rows.map((r) => r.agreed!.ownApproval)).toEqual([false, false]);
  });
  async function guestOwing() {
    const id = await guest('Marc Duval');
    await owe(id, 2_000);
    return id;
  }

  it('a lone owner may, in one step, marked and once', async () => {
    expect((await detail()).writeOff).toEqual({ waiting: [], alone: true });
    const body = { id: newId(), own: true };
    expect(await ok(asks(owner, 1_250, body))).toEqual({ id: body.id, status: 'approved' });
    expect(await ok(asks(owner, 1_250, body))).toEqual({ id: body.id, status: 'approved' });
    expect(await entries()).toEqual([
      ['guest_credit_write_off', '1050', -1_250],
      ['guest_credit_write_off', '6600', 1_250],
    ]);
    const r = await agrees(today, today);
    expect(r.rows).toMatchObject([{ agreed: { ownApproval: true } }]);
    expect(r.rows[0]!.asked!.name).toBe(r.rows[0]!.agreed!.name);
    // Sent again after it was undone it is not a second write-off.
    await ok(undo(body.id));
    await fails(asks(owner, 1_250, body), 409, 'ALREADY_UNDONE');
    // One of their own that still waits, asked for when there was somebody else.
    const waiting = (await ok(asks(owner, 500))).id as string;
    await ok(approve(waiting));
    expect((await register()).rows.filter((x) => !x.undo && x.agreed?.ownApproval)).toHaveLength(2);
  });

  it('a second person added a moment before ends it; who left, has one venue or no login does not count', async () => {
    const olga = await person('Olga', 'owner');
    await fails(asks(owner, 1_000, { own: true }), 403, 'SECOND_PERSON_NEEDED');
    expect((await detail()).writeOff.alone).toBe(false);
    await ok(api('PATCH', `/staff/${olga.id}`, owner, { isActive: false }));
    // May write off, but for one venue only.
    const role = await post('/roles', {
      name: 'Venue lead',
      copyOf: 'manager',
      permissions: ['customers:manage', 'customers:write_off'],
    });
    const lead = await person('Vera', role.key, loc);
    expect((await detail()).writeOff.alone).toBe(true);
    await ok(asks(owner, 1_000, { own: true }));
    await fails(asks(lead.token, 1_000, { own: true }), 403, 'OUT_OF_SCOPE');
    // All locations now: that is somebody else.
    await person('Wim', role.key);
    await fails(asks(owner, 1_000, { own: true }), 403, 'SECOND_PERSON_NEEDED');
  });

  it('the same person under another membership is still the same person', async () => {
    const olga = await person('Olga', 'owner');
    const id = (await ok(asks(olga.token, 1_000))).id as string;
    // The request came from her other membership.
    const other = newId();
    await owners.db.execute(sql`
      insert into memberships (id, org_id, user_id, role_id, business_id, location_id)
      select ${other}::uuid, org_id, user_id, role_id, ${biz}::uuid, null from memberships where id = ${olga.id}::uuid`);
    await owners.db.transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.execute(
        sql`update write_off_requests set asked_by_membership_id = ${other}::uuid where id = ${id}::uuid`,
      );
    });
    await fails(approve(id, olga.token), 403, 'OWN_REQUEST');
    await ok(approve(id));
  });

  it('a manager asks and takes back, and never agrees, turns down or posts alone', async () => {
    const id = await asked(1_000);
    await fails(approve(id, ana), 403, 'MISSING_PERMISSION');
    await fails(reject(id, ana), 403, 'MISSING_PERMISSION');
    await ok(withdraw(id));
    await fails(asks(ana, 1_000, { own: true }), 403, 'MISSING_PERMISSION');
    const { token: sid } = await person('Sid', 'staff');
    await fails(asks(sid, 1_000), 403, 'MISSING_PERMISSION');
    expect(await entries()).toEqual([]);
  });
});

describe('what happens around a request', () => {
  it('merged customers: it goes on for the one kept, and one at a time counts both', async () => {
    const copy = await guest('L. Ortiz');
    const id = await asked(1_000);
    const { version } = await ok(api('GET', `/customers/${copy}/merge?otherId=${lena}`, owner));
    await post(`/customers/${copy}/merge`, { otherId: lena, version });
    expect((await detail(copy)).writeOff.waiting).toMatchObject([{ id, customerId: copy }]);
    await fails(asks(ana, 500, {}, copy), 409, 'ALREADY_WAITING');
    await ok(approve(id));
    expect(await owes(copy)).toBe(3_000);
    expect((await agrees(today, today)).rows).toMatchObject([
      { customerId: copy, customerName: 'L. Ortiz' },
    ]);
  });

  it('a customer deleted on request takes it back', async () => {
    const id = await asked(1_000);
    await pays(lena, 4_000);
    await ok(api('DELETE', `/customers/${lena}`, owner));
    await fails(approve(id), 409, 'ALREADY_DECIDED');
    const r = await agrees(today, today);
    expect(r.waiting).toEqual([]);
    expect(r.closed).toMatchObject([
      { id, status: 'withdrawn', customerId: null, customerName: 'Deleted customer' },
    ]);
  });

  it('one from before slice 3 has no second person, and is not changed', async () => {
    const id = newId();
    // As the route wrote it then.
    await ok(asks(owner, 2_500, { id, own: true }));
    await owners.db.transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.execute(sql`delete from write_off_requests where id = ${id}::uuid`);
    });
    const r = await agrees(today, today);
    expect(r.rows).toMatchObject([
      { writeOffId: id, amountMinor: 2_500, agreed: null, reason: 'Moved away, no answer' },
    ]);
    expect(r.rows[0]!.asked!.name).toBeTruthy();
    await ok(undo(id));
    await agrees(today, today);
  });

  it('undone in a later month: the first month keeps its figure', async () => {
    const id = await asked(4_000);
    await ok(approve(id));
    const first = today;
    const later = addDays(first, 40);
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${later}T15:00:00Z`) });
    const again = await loginAs(ctx.app, ORG_A.ownerEmail);
    await ok(undo(id, again));
    expect((await agrees(first, first, again)).totals.costMinor).toBe(4_000);
    const second = await agrees(addDays(first, 1), later, again);
    expect(second.totals).toEqual({ writtenOffMinor: 0, undoneMinor: -4_000, costMinor: -4_000 });
    expect(second.rows).toMatchObject([{ undo: true, writtenOffOn: first }]);
    expect((await agrees(first, later, again)).totals.costMinor).toBe(0);
  });

  it('what was typed on 6600 by hand is a figure of its own', async () => {
    await ok(approve(await asked(4_000)));
    const { accounts } = await ok(api('GET', `/businesses/${biz}/accounts`, owner));
    const of = (code: string) => accounts.find((a: { code: string }) => a.code === code).id;
    await post(`/businesses/${biz}/manual-entries`, {
      entryDate: today,
      description: 'An old debt',
      locationId: null,
      submit: true,
      lines: [
        { accountId: of('6600'), debitMinor: 1_500, creditMinor: 0 },
        { accountId: of('3900'), debitMinor: 0, creditMinor: 1_500 },
      ],
    });
    expect((await agrees(today, today)).books).toEqual({
      registerMinor: 4_000,
      typedMinor: 1_500,
      balanceMinor: 5_500,
      matches: true,
    });
  });
});

describe('who may see it', () => {
  it('needs its own permission and the whole business, and is never another organisation’s', async () => {
    const url = `/businesses/${biz}/write-offs?from=${today}&to=${today}`;
    await fails(api('GET', url, ana), 403, 'MISSING_PERMISSION');
    const books = (await person('Bo', 'bookkeeper')).token;
    await ok(api('GET', url, books));
    const id = await asked(1_000);
    await fails(approve(id, books), 403, 'MISSING_PERMISSION');
    const stranger = await loginAs(ctx.app, ORG_B.ownerEmail);
    expect((await api('GET', url, stranger)).statusCode).toBe(404);
    for (const res of [approve(id, stranger), reject(id, stranger), withdraw(id, stranger)])
      expect((await res).statusCode).toBe(404);
    expect((await asks(stranger, 1_000)).statusCode).toBe(404);
    await fails(
      api('GET', `/businesses/${biz}/write-offs?from=2024-01-01&to=${today}`, owner),
      400,
      'RANGE_TOO_LONG',
    );
  });

  it('counts what waits for whoever may agree, and only for them', async () => {
    const counts = (token: string) => ok<NavCounts>(api('GET', '/me/nav-counts', token));
    await asked(1_000);
    expect((await counts(owner)).writeOffsWaiting).toBe(1);
    expect((await counts(ana)).writeOffsWaiting ?? null).toBeNull();
  });

  it('reading writes nothing', async () => {
    await asked(1_000);
    const all = async () =>
      Promise.all([count('journal_entries'), count('write_off_requests'), count('audit_log')]);
    const before = await all();
    await register();
    await detail();
    expect(await all()).toEqual(before);
  });

  it('the database keeps it so, whatever the API does', async () => {
    const id = await asked(1_000);
    const run = (q: string) =>
      owners.db.execute(sql.raw(q.replaceAll(':id', `'${id}'`).replaceAll(':org', `'${org}'`)));
    const decide = (more: string) =>
      `update write_off_requests set status = 'approved', decided_at = now(), decided_by_user_id = asked_by_user_id,
        decided_by_membership_id = asked_by_membership_id, decided_by_name = 'x'${more} where id = :id`;
    await expectPgError(run(decide('')), /own_approval|own_check/);
    await expectPgError(
      run('update write_off_requests set amount_minor = 1 where id = :id'),
      /write.off request/i,
    );
    await expectPgError(run('delete from write_off_requests where id = :id'), /write.off request/i);
    await ok(reject(id));
    await expectPgError(
      run("update write_off_requests set status = 'waiting' where id = :id"),
      /write.off request/i,
    );
  });

  it('the migration keeps what roles of the business’s own may do and give', async () => {
    const make = (name: string, permissions: string[]) =>
      post('/roles', { name, copyOf: 'manager', permissions });
    const roles = [
      await make('Second owner', ['customers:manage', 'customers:write_off']),
      await make('Hires bookkeepers', [
        'staff:manage',
        'finance:view',
        'finance:manage',
        'finance:approve',
        'finance:edit_posted',
        'finance:close',
        'reports:read',
      ]),
      await make('Shift lead', ['pos:use', 'orders:void']),
      await make('Front desk', ['customers:manage']),
    ];
    const file = readFileSync(
      new URL(
        '../../../packages/db/migrations/pg/0153_write_offs_reprints_rules.sql',
        import.meta.url,
      ),
      'utf8',
    );
    const given = file.split('--> statement-breakpoint').filter((q) => q.includes('UPDATE roles'));
    // Twice: it must not add anything a second time.
    for (let i = 0; i < 2; i++) for (const q of given) await owners.db.execute(sql.raw(q));
    const of = async (id: string) =>
      (
        await owners.db.select().from(schema.roles).where(eq(schema.roles.id, id))
      )[0]!.permissions.filter((p) => /write_offs|kitchen_reprints/.test(p));
    expect(await Promise.all(roles.map((r) => of(r.id)))).toEqual([
      ['reports:write_offs'],
      ['reports:write_offs'],
      ['reports:kitchen_reprints'],
      [],
    ]);
  });
});
