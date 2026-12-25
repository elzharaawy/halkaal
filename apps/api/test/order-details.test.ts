import { schema } from '@tably/db/pg';
import type { OrderDetails, Permission } from '@tably/domain';
import { eq } from 'drizzle-orm';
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

// HQ's order panel: the whole story of a bill, and only the parts each role and location allows.

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
let staff: string;
let orderId: string;
const { business: biz, location: loc } = ORG_A.ids;
const PASSWORD = 'member-password-1';
const approval = { membershipId: ORG_A.manager!.membershipId, pin: MANAGER_PIN };

beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(() => ctx.app.close());

const api = (method: 'GET' | 'POST', url: string, token: string, payload?: unknown) =>
  ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: bearer(token),
    payload: payload as never,
  });
async function ok(res: ReturnType<typeof api>, status = 200) {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
}
const hq = (url: string, body: unknown) => ok(api('POST', url, owner, body), 201);
const details = async (token: string): Promise<OrderDetails> =>
  ok(api('GET', `/orders/${orderId}/details`, token));

/** Table 12: two burgers (one free), a beer (voided), paid by card with a tip, a burger refunded. */
beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const tax = await hq(`/businesses/${biz}/tax-categories`, { name: 'Tax', ratePpm: 88_750 });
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
  const burger = await item('Burger', 1_200);
  const beer = await item('Beer', 500);
  const table = await hq(`/locations/${loc}/tables`, { name: '12', seats: 4 });
  staff = (
    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/pin-login',
      headers: { 'x-device-token': ORG_A.deviceToken },
      payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
    })
  ).json().accessToken;
  let o = await ok(
    api('POST', '/orders', staff, {
      locationId: loc,
      type: 'dine_in',
      tableId: table.id,
      covers: 2,
    }),
    201,
  );
  orderId = o.id;
  for (const l of [
    { menuItemId: burger, quantity: 2, note: 'No onion' },
    { menuItemId: beer, quantity: 1 },
  ])
    o = await ok(api('POST', `/orders/${orderId}/lines`, staff, { course: 1, ...l }), 201);
  o = (await ok(api('POST', `/orders/${orderId}/send`, staff, {}))).order;
  const line = (name: string) => o.lines.find((l: { name: string }) => l.name === name).id;
  await ok(
    api('POST', `/orders/${orderId}/lines/${line('Beer')}/void`, staff, {
      reason: 'Wrong item',
      approval,
    }),
  );
  o = await ok(
    api('POST', `/orders/${orderId}/comps`, staff, {
      lines: [{ lineId: line('Burger'), quantity: 1 }],
      reason: 'Long wait',
      approval,
    }),
  );
  o = o.order ?? o;
  await ok(
    api('POST', `/orders/${orderId}/payments`, staff, {
      method: 'card',
      amountMinor: o.totalMinor,
      tipMinor: 200,
    }),
    201,
  );
  await ok(
    api('POST', `/orders/${orderId}/refunds`, staff, {
      method: 'card',
      reason: 'Cold food',
      approval,
    }),
    201,
  );
});

async function member(roleKey: string, name: string, locationId?: string) {
  await hq('/staff', {
    displayName: name,
    roleKey,
    email: `${name}@alpha.test`,
    password: PASSWORD,
    ...(locationId ? { locationId } : {}),
  });
  return loginAs(ctx.app, `${name}@alpha.test`, PASSWORD);
}

describe('GET /orders/:id/details', () => {
  it('tells the owner everything: items, free ones, voids, money, staff, timeline and the books', async () => {
    const d = await details(owner);
    expect(d).toMatchObject({
      tableName: '12',
      covers: 2,
      status: 'paid',
      subtotalMinor: 1_200,
      totalMinor: 1_306,
      freeMinor: 1_200,
      money: {
        paidMinor: 1_306,
        tipsMinor: 200,
        refundedMinor: 1_306,
        balanceMinor: 0,
      },
    });
    const burger = d.lines.find((l) => l.name === 'Burger')!;
    expect(burger).toMatchObject({ quantity: 2, netMinor: 1_200, note: 'No onion' });
    expect(burger.comps).toMatchObject([
      { quantity: 1, reason: 'Long wait', byName: 'Sam Alpha', approvedByName: 'Mia Manager' },
    ]);
    expect(d.lines.find((l) => l.name === 'Beer')).toMatchObject({
      status: 'void',
      netMinor: 0,
      void: { reason: 'Wrong item', byName: 'Sam Alpha', approvedByName: 'Mia Manager' },
    });
    expect(d.timeline.map((e) => e.kind)).toEqual([
      'opened',
      'sent',
      'void',
      'comp',
      'payment',
      'closed',
      'refund',
    ]);
    expect(d.timeline.find((e) => e.kind === 'payment')).toMatchObject({ title: 'Paid $15.06' });
    expect(d.staff).toEqual([
      {
        name: 'Sam Alpha',
        did: ['Opened the order', 'Gave items free', 'Voided items', 'Took payment', 'Refunded'],
      },
      {
        name: 'Mia Manager',
        did: ['Approved free items', 'Approved a void', 'Approved a refund'],
      },
    ]);
    expect(d.journal!.map((j) => j.amountMinor)).toEqual([1_506, 1_306]);
    expect(d.journal!.every((j) => /^JE-\d{6}$/.test(j.ref!))).toBe(true);
  });

  it('shows each role its own part', async () => {
    const manager = await details(await member('manager', 'max'));
    expect(manager.money).not.toBeNull();
    expect(manager.journal).toBeNull();

    // Reads reports and the books, works no till.
    const books = await details(await member('bookkeeper', 'bea'));
    expect(books.journal).toHaveLength(2);
    expect(books.money).not.toBeNull();
    expect(books.guest).toBeNull();
  });

  it('stops at the locations someone works at, and at their organisation', async () => {
    const other = await hq('/locations', {
      businessId: biz,
      name: 'Second',
      timezone: 'America/New_York',
    });
    const there = await member('manager', 'lou', other.id);
    expect((await api('GET', `/orders/${orderId}/details`, there)).statusCode).toBe(403);
    const here = await member('manager', 'liz', loc);
    expect((await details(here)).id).toBe(orderId);
    const bravo = await loginAs(ctx.app, ORG_B.ownerEmail);
    expect((await api('GET', `/orders/${orderId}/details`, bravo)).statusCode).toBe(404);
  });

  it('hides money from a role that neither takes payments nor reads reports', async () => {
    const onlyMay = async (permissions: Permission[]) => {
      const { db, pool } = createDb(process.env.DATABASE_OWNER_URL!);
      await db
        .update(schema.roles)
        .set({ permissions })
        .where(eq(schema.roles.id, ORG_A.ids.roles.staff));
      await pool.end();
    };
    await onlyMay(['pos:use']);
    const d = await details(await member('staff', 'sky'));
    expect(d.money).toBeNull();
    expect(d.journal).toBeNull();
    expect(d.timeline.map((e) => e.kind)).toEqual(['opened', 'sent', 'void', 'comp', 'closed']);
    expect(d.staff[0]!.did).not.toContain('Took payment');

    // Neither orders nor reports: no bill at all.
    await onlyMay(['menu:manage']);
    const cook = await loginAs(ctx.app, 'sky@alpha.test', PASSWORD);
    expect((await api('GET', `/orders/${orderId}/details`, cook)).statusCode).toBe(403);
  });
});
