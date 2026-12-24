import { schema } from '@tably/db/pg';
import { newId, type GuestCredit, type Order, type SalesSummary, type Shift } from '@tably/domain';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, withTenant } from '../src/db';
import { reconcileGuestCredit, reconcileSales } from '../src/stock/reconcile-job';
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
 * Discounts, free items, split bills, part refunds, voids, debts paid and given up, in any order: after every step the
 * sales report, the ledger, the drawer and what each guest owes must say the same, to the cent.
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
let manager: string;
let shift: Shift;
let items: string[];
let guests: string[];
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

beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const id = async (url: string, body: unknown) =>
    (await post<{ id: string }>(url, body, owner)).id;
  const tax = await id(`/businesses/${biz}/tax-categories`, { name: 'Tax', ratePpm: 88_750 });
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
  guests = [];
  for (const name of ['Dana Whitfield', 'Lena Ortiz']) {
    const guest = await id(`/businesses/${biz}/customers`, { name, consent: true });
    await ok(
      api('PUT', `/customers/${guest}/credit`, owner, { limitMinor: 1_000_000, dueDays: 30 }),
    );
    guests.push(guest);
  }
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
const credit = () =>
  ok<GuestCredit>(api('GET', `/businesses/${biz}/guest-credit?filter=all`, owner));
const range = () => `from=${today}&to=${today}`;

async function everythingAgrees(step: string) {
  const [books, owed, sales, discounts, paid, x] = [
    await balances(),
    await credit(),
    await ok<SalesSummary & { matchesLedger: boolean }>(
      api('GET', `/businesses/${biz}/sales-summary?${range()}`, owner),
    ),
    await ok(api('GET', `/businesses/${biz}/discounts-given?${range()}`, owner)),
    await ok(api('GET', `/businesses/${biz}/payments?${range()}`, owner)),
    await ok(api('GET', `/shifts/${shift.id}/report`, manager)),
  ];
  expect(owed, step).toMatchObject({ matchesBooks: true, booksMinor: books('1050') });
  expect(
    owed.rows.reduce((n, r) => n + r.owedMinor, 0),
    step,
  ).toBe(owed.tiles.owedMinor);
  expect(sales.matchesLedger, step).toBe(true);
  expect(paid.matchesSales, step).toBe(true);
  expect(discounts.ledgerMinor, step).toBe(books('4900'));
  expect(discounts.amountMinor, step).toBe(books('4900'));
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
    expect(await reconcileGuestCredit(tx, biz), step).toEqual([]);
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
    ...(method === 'account' ? { customerId: guests[guest] } : { tipMinor }),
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
    'ALREADY_REFUNDED',
    'BELOW_PAID',
    'HAS_PAYMENTS',
    'MORE_THAN_OWED',
    'NOTHING_LEFT',
    'NOTHING_TO_REFUND',
    'NOT_ENOUGH_CASH',
    'NOT_ON_ACCOUNT',
    'REFUND_TO_ACCOUNT',
    'REFUND_TO_MONEY',
  ];
  it.each([1, 2, 3, 4])(
    'keeps the books, the reports and the balances together (%i)',
    async (seed) => {
      const { upTo, one } = dice(seed);
      const bills: string[] = [];
      const entries: string[] = [];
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
            o = await pay(o, method, amount, upTo(2), method === 'account' ? 0 : upTo(300));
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
          if (o.status === 'open') o = await pay(o, 'card', o.balanceMinor);
          bills.push(o.id);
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
                  paidOn: today,
                  method: one(['bank', 'card', 'cash']),
                  locationId: loc,
                }),
              );
          if (taken) entries.push(id);
        },
        writeOff: async () => {
          const id = newId();
          const guest = upTo(2);
          const amountMinor = 1 + upTo(400);
          if (
            await attempt(
              api('POST', `/customers/${guests[guest]}/credit/write-offs`, owner, {
                id,
                amountMinor,
                reason: 'Moved away',
              }),
            )
          )
            entries.push(id);
        },
        undo: async () => {
          const id = entries.pop();
          if (id)
            await attempt(
              api('POST', `/guest-credit-entries/${id}/undo`, owner, { reason: 'Mistake' }),
            );
        },
      };
      for (let i = 0; i < 24; i++) {
        const name = one(['sell', 'sell', 'refund', 'refund', 'debt', 'writeOff', 'undo']);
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
      const { books } = await everythingAgrees(`seed ${seed}, all refunded`);
      expect([books('4000'), books('4900'), books('2100')]).toEqual([0, 0, 0]);
      const given = await owners.db.execute<{ customer_id: string; method: string; n: string }>(sql`
      select order_id, method, customer_id,
        sum(case when kind = 'refund' then -amount_minor else amount_minor end) as n
      from payments where method = 'account' group by 1, 2, 3 having
        sum(case when kind = 'refund' then -amount_minor else amount_minor end) <> 0`);
      expect(given.rows, 'an account given back more or less than was put on it').toEqual([]);
    },
  );
});
