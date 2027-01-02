import { schema } from '@tably/db/pg';
import { addDays, NO_RULES, type Segment, type Segments } from '@tably/domain';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../src/db';
import { bearer, createTestApp, loginAs, ORG_A, ORG_B, resetDatabase } from './helpers';

// Saved customer segments: who is in one follows their bills, who may see and change them, and who agreed to offers.

let ctx: Awaited<ReturnType<typeof createTestApp>>;
const owners = createDb(process.env.DATABASE_OWNER_URL!);
const biz = ORG_A.ids.business;
const loc = ORG_A.ids.location;
let owner: string;
let burger: string;
let today: string;
const id: Record<string, string> = {};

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

/** A paid bill of `n` burgers ($12 each) under a customer's name, opened `ago` days back. */
async function bill(customer: string, n: number, ago = 0) {
  const o = await ok(api('POST', '/orders', owner, { locationId: loc, type: 'takeaway' }), 201);
  await ok(api('PATCH', `/orders/${o.id}`, owner, { customerId: id[customer] }));
  await ok(api('POST', `/orders/${o.id}/lines`, owner, { menuItemId: burger, quantity: n }), 201);
  const { order } = await ok(api('POST', `/orders/${o.id}/send`, owner, {}));
  await ok(
    api('POST', `/orders/${o.id}/payments`, owner, {
      method: 'card',
      amountMinor: order.balanceMinor,
      tipMinor: 0,
      version: order.version,
    }),
    201,
  );
  if (ago)
    await owners.db
      .update(schema.orders)
      .set({ tradingDay: addDays(today, -ago) })
      .where(eq(schema.orders.id, o.id));
  return o.id as string;
}
const save = (name: string, rules: Record<string, unknown>, token = owner) =>
  api('POST', `/businesses/${biz}/customer-segments`, token, {
    name,
    rules: { ...NO_RULES, ...rules },
  });
async function who(name: string, rules: Record<string, unknown>) {
  const s = await ok(save(name, rules), 201);
  return (await ok<Segment>(api('GET', `/customer-segments/${s.id}`, owner))).rows.map(
    (r) => r.name,
  );
}

beforeAll(async () => {
  ctx = await createTestApp();
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const post = (url: string, body: unknown) => ok(api('POST', url, owner, body), 201);
  const tax = await post(`/businesses/${biz}/tax-categories`, { name: 'Tax', ratePpm: 88_750 });
  const cat = await post(`/businesses/${biz}/menu-categories`, { name: 'Mains' });
  burger = (
    await post(`/businesses/${biz}/menu-items`, {
      categoryId: cat.id,
      taxCategoryId: tax.id,
      name: 'Burger',
      basePriceMinor: 1200,
    })
  ).id;
  for (const [name, more] of [
    ['Ana', { email: 'ana@guests.test', offersOk: true }],
    ['Ben', { phone: '(212) 555-0101' }],
    ['Cleo', { email: 'cleo@guests.test', offersOk: false }],
    ['Dan', {}],
  ] as const)
    id[name] = (
      await post(`/businesses/${biz}/customers`, { name, consent: true, offersOk: false, ...more })
    ).id;
  today = (await ok(api('GET', `/businesses/${biz}/customers`, owner))).today;
  // Ana: three visits this month and one long ago. Ben: once, 70 days ago. Cleo: one big bill. Dan never came.
  await bill('Ana', 1);
  await bill('Ana', 1, 5);
  await bill('Ana', 1, 29);
  await bill('Ana', 10, 200);
  await bill('Ben', 2, 70);
  await bill('Cleo', 5, 30);
});
afterAll(async () => {
  await ctx.app.close();
  await owners.pool.end();
});

describe('customer segments', () => {
  it('follow visits, spending and the last visit, in the period chosen', async () => {
    // 30 days: today and the 29 before it.
    expect(await who('Regulars', { periodDays: 30, minVisits: 3 })).toEqual(['Ana']);
    expect(await who('Tighter', { periodDays: 29, minVisits: 3 })).toEqual([]);
    expect(await who('Ever 60', { minSpentMinor: 6000 })).toEqual(['Ana', 'Cleo']);
    expect(await who('Lately 60', { periodDays: 90, minSpentMinor: 6000 })).toEqual(['Cleo']);
    expect(await who('Away', { minVisits: 1, lastVisit: 'not_within', lastVisitDays: 60 })).toEqual(
      ['Ben'],
    );
    expect(await who('Around', { lastVisit: 'within', lastVisitDays: 30 })).toEqual(['Ana']);
    expect(await who('Never', { lastVisit: 'never' })).toEqual(['Dan']);
    expect(await who('Once', { maxVisits: 1, minVisits: 1 })).toEqual(['Ben', 'Cleo']);
  });

  it('show who agreed to offers, and count what a refund took back', async () => {
    const all = await ok(save('Everybody', { minVisits: 0 }), 201);
    const get = (q = '') => ok<Segment>(api('GET', `/customer-segments/${all.id}${q}`, owner));
    const s = await get();
    expect(s).toMatchObject({ customers: 4, offersOk: 1, found: 4, canEdit: true });
    expect(s.rows.map((r) => [r.name, r.offersOkOn])).toEqual([
      ['Ana', today],
      ['Ben', null],
      ['Cleo', null],
      ['Dan', null],
    ]);
    expect((await get('?agreed=1')).rows.map((r) => r.name)).toEqual(['Ana']);
    expect((await get('?q=555-0101')).rows.map((r) => r.name)).toEqual(['Ben']);

    const o = await bill('Dan', 2);
    const { order } = await ok(api('GET', `/orders/${o}/receipt`, owner)).then(async () => ({
      order: await ok(api('GET', `/orders/${o}`, owner)),
    }));
    await ok(
      api('POST', `/orders/${o}/refunds`, owner, {
        method: 'card',
        reason: 'Cold',
        lines: [{ lineId: order.lines[0].id, quantity: 1 }],
        includeTips: false,
      }),
      201,
    );
    expect((await get()).rows.find((r) => r.name === 'Dan')).toMatchObject({
      visits: 1,
      spentMinor: 1200,
    });
  });

  it('are the business’s: a location manager looks, only business-wide access changes them', async () => {
    for (const [name, locationId] of [
      ['wide', null],
      ['local', loc],
    ] as const)
      await ok(
        api('POST', '/staff', owner, {
          displayName: name,
          roleKey: 'manager',
          locationId,
          email: `${name}@alpha.test`,
          password: 'member-password-1',
        }),
        201,
      );
    const wide = await loginAs(ctx.app, 'wide@alpha.test', 'member-password-1');
    const local = await loginAs(ctx.app, 'local@alpha.test', 'member-password-1');
    const s = await ok(save('Mine', { minVisits: 2 }, wide), 201);
    await fails(save('mine', { minVisits: 2 }, wide), 409, 'NAME_TAKEN');
    const seen = await ok<Segments>(api('GET', `/businesses/${biz}/customer-segments`, local));
    expect(seen.canEdit).toBe(false);
    expect(seen.segments.find((x) => x.name === 'Mine')).toMatchObject({
      customers: 1,
      offersOk: 1,
    });
    await fails(save('Theirs', { minVisits: 2 }, local), 403, 'OUT_OF_SCOPE');
    await fails(api('DELETE', `/customer-segments/${s.id}`, local), 403, 'OUT_OF_SCOPE');
    const bob = await loginAs(ctx.app, ORG_B.ownerEmail);
    await fails(api('GET', `/customer-segments/${s.id}`, bob), 404, 'NOT_FOUND');
    await ok(
      api('PUT', `/customer-segments/${s.id}`, wide, {
        name: 'Changed',
        rules: { ...NO_RULES, lastVisit: 'never' },
      }),
    );
    await ok(api('DELETE', `/customer-segments/${s.id}`, wide));
    await fails(api('GET', `/customer-segments/${s.id}`, wide), 404, 'NOT_FOUND');
  });

  it('need a rule that makes sense', async () => {
    await fails(save('Empty', {}), 400, 'VALIDATION_ERROR');
    await fails(save('Odd', { minVisits: 5, maxVisits: 2 }), 400, 'VALIDATION_ERROR');
    await fails(save('Days', { lastVisit: 'within' }), 400, 'VALIDATION_ERROR');
  });
});
