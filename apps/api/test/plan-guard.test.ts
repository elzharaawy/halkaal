import { schema } from '@tably/db/pg';
import type { Feature } from '@tably/domain';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../src/db';
import { bearer, createTestApp, loginAs, ORG_A, ORG_B, resetDatabase, STAFF_PIN } from './helpers';

// What the plan leaves out, the server refuses: every route of the feature, to change and to read. After a downgrade
// the records made before stay readable (view and export), and only those. The sweep goes over every documented route,
// so a new one tagged inventory, purchasing or storefront cannot be forgotten.

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
let routes: { method: string; path: string; feature: Feature | null }[];
const owners = createDb(process.env.DATABASE_OWNER_URL!);
const { org, business: biz, location: loc } = ORG_A.ids;

/**
 * Used without the plan on purpose: guests already waiting are answered, a storefront or its orders can be turned off, and a pay run
 * already made is finished or reversed (it keeps its pay period locked until then).
 */
const WINDING_DOWN = [
  'POST /online-orders/{id}/accept',
  'POST /online-orders/{id}/reject',
  'POST /online-orders/{id}/not-collected',
  'POST /locations/{locationId}/storefront/publish',
  'PUT /locations/{locationId}/storefront/switches',
  'POST /table-requests/{id}/accept',
  'POST /table-requests/{id}/reject',
  'POST /pay-runs/{id}/results',
  'POST /pay-runs/{id}/post',
  'POST /pay-runs/{id}/reverse',
  'POST /supplier-bills/{id}/payments',
];
const BY_TAG: Record<string, Feature> = {
  inventory: 'inventory',
  purchasing: 'inventory',
  storefront: 'storefront',
  'online orders': 'storefront',
  'table orders': 'storefront',
};
const RELAY = ['GET /locations/{locationId}/relay', 'POST /locations/{locationId}/relays'];

beforeAll(async () => {
  ctx = await createTestApp();
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
  const { paths } = (await ctx.app.inject({ url: '/api/v1/docs/json' })).json() as {
    paths: Record<string, Record<string, { tags?: string[] }>>;
  };
  routes = Object.entries(paths).flatMap(([full, ops]) =>
    Object.entries(ops).map(([m, op]) => {
      const method = m.toUpperCase();
      const path = full.replace('/api/v1', '');
      const name = `${method} ${path}`;
      const feature = WINDING_DOWN.includes(name)
        ? null
        : RELAY.includes(name)
          ? 'relay'
          : /\/(pay-runs?|payroll|payroll-export)(\/|$)/.test(path)
            ? 'payroll'
            : path.endsWith('/table-orders-report')
              ? 'storefront'
              : (BY_TAG[op.tags?.[0] ?? ''] ?? null);
      return { method, path, feature };
    }),
  );
});
afterAll(async () => {
  await ctx.app.close();
  await owners.pool.end();
});

const plan = (planKey: 'core' | 'pro', orgId: string = org) =>
  owners.db
    .update(schema.subscriptions)
    .set({ planKey, status: 'active', trialEndsAt: null })
    .where(eq(schema.subscriptions.orgId, orgId));
const call = (method: string, url: string, token = owner, payload?: object) =>
  ctx.app.inject({
    method: method as 'GET',
    url: `/api/v1${url}`,
    headers: bearer(token),
    ...(payload ? { payload } : {}),
  });

/** Calls every documented route with this organisation's ids and no body; names those refused for the plan. */
async function refused(): Promise<string[]> {
  const out: string[] = [];
  for (const r of routes) {
    // Signing out or changing the plan is not what is asked here.
    if (/^\/(auth|billing|fake-processor)/.test(r.path)) continue;
    const url = r.path.replace(/\{(\w+)\}/g, (_, p: string) =>
      p === 'businessId' ? biz : p === 'locationId' ? loc : randomUUID(),
    );
    const res = await call(r.method, url);
    if (res.statusCode === 403 && res.json().error.code === 'NOT_IN_PLAN')
      out.push(`${r.method} ${r.path}`);
  }
  return out.toSorted();
}
const named = (rows: typeof routes) => rows.map((r) => `${r.method} ${r.path}`).toSorted();

describe('what the plan leaves out', () => {
  it('Core without any records: every route of the features is refused, and no other', async () => {
    await plan('core');
    const of = routes.filter((r) => r.feature !== null);
    expect(of.length).toBeGreaterThan(60);
    expect(new Set(of.map((r) => r.feature)).size).toBe(4);
    expect(await refused()).toEqual(named(of));
    expect((await call('GET', '/me/subscription')).json().keptFeatures).toEqual([]);
  });

  it('Pro: none is refused for the plan', async () => {
    await plan('pro');
    expect(await refused()).toEqual([]);
  });

  it('after a downgrade: what is there can be read and exported, not changed', async () => {
    await plan('pro');
    const item = await call('POST', `/businesses/${biz}/stock-items`, owner, {
      name: 'Flour',
      category: 'food',
      baseUnit: 'g',
    });
    expect(item.statusCode, item.body).toBe(201);
    const supplier = await call('POST', `/businesses/${biz}/suppliers`, owner, {
      name: 'Sparkle',
      expenseOnly: true,
    });
    expect(supplier.statusCode, supplier.body).toBe(201);
    const newBill = () =>
      call('POST', `/locations/${loc}/supplier-bills`, owner, {
        supplierId: supplier.json().id,
        description: 'Cleaning',
        amountMinor: 4500,
        invoiceNumber: null,
      });
    const bill = await newBill();
    expect(bill.statusCode, bill.body).toBe(201);
    const { db } = owners;
    await db.insert(schema.storefronts).values({
      orgId: org,
      businessId: biz,
      locationId: loc,
      slug: 'plan-guard',
      displayName: 'Alpha',
    });
    const scope = { orgId: org, businessId: biz };
    await db.insert(schema.devices).values({
      ...scope,
      locationId: loc,
      name: 'Office PC',
      kind: 'relay',
      tokenHash: randomUUID(),
      publicKey: 'test-key',
    });
    const [period] = await db
      .insert(schema.payPeriods)
      .values({
        ...scope,
        startsOn: '2026-11-02',
        endsOn: '2026-11-08',
        payDate: '2026-11-13',
        status: 'approved',
        approvedAt: new Date(),
        approvedByName: 'Olivia',
        createdByName: 'Olivia',
      })
      .returning();
    await db
      .insert(schema.payRuns)
      .values({ ...scope, payPeriodId: period!.id, exportedByName: 'Olivia' });

    const pages = [
      `/businesses/${biz}/stock-items`,
      `/locations/${loc}/stock-levels`,
      `/businesses/${biz}/suppliers`,
      `/locations/${loc}/supplier-bills`,
      `/locations/${loc}/inventory-report?range=7d`,
      `/businesses/${biz}/payroll`,
      `/pay-periods/${period!.id}/pay-run`,
      `/pay-periods/${period!.id}/payroll-export?provider=csv`,
      `/locations/${loc}/online-orders`,
      `/locations/${loc}/relay`,
    ];
    const read = async () => {
      const out = [];
      for (const url of pages) {
        const res = await call('GET', url);
        out.push({ url, status: res.statusCode });
      }
      return out;
    };
    const before = await read();
    for (const r of before) expect(r).toEqual({ url: r.url, status: 200 });

    await plan('core');
    expect(await read()).toEqual(before);
    const items = (await call('GET', `/businesses/${biz}/stock-items`)).json().items;
    expect(items.map((i: { name: string }) => i.name)).toEqual(['Flour']);
    expect(await refused()).toEqual(
      named(routes.filter((r) => r.feature !== null && r.method !== 'GET')),
    );
    expect((await call('GET', '/me/subscription')).json().keptFeatures).toEqual([
      'relay',
      'inventory',
      'payroll',
      'storefront',
    ]);
    // What was already owed can still be paid; a new bill and a credit note are refused.
    const pay = (id: string) =>
      call('POST', `/supplier-bills/${id}/payments`, owner, { method: 'bank', amountMinor: 1500 });
    const paid = await pay(bill.json().id);
    expect(paid.statusCode, paid.body).toBe(201);
    expect(paid.json()).toMatchObject({ paidMinor: 1500, balanceMinor: 3000 });
    const refusedBill = await newBill();
    expect(refusedBill.statusCode).toBe(403);
    expect(refusedBill.json().error.code).toBe('NOT_IN_PLAN');
    const credit = await call('POST', `/supplier-bills/${bill.json().id}/credits`, owner, {
      amountMinor: 100,
      reason: 'Short',
      stockItemId: null,
      qtyMilli: 0,
      creditNumber: null,
    });
    expect(credit.json().error.code).toBe('NOT_IN_PLAN');
    const { bills } = (await call('GET', `/locations/${loc}/supplier-bills`)).json();
    expect(bills).toHaveLength(1);
    // Nothing changed on the way.
    const rename = await call('PATCH', `/stock-items/${item.json().id}`, owner, { name: 'Rice' });
    expect(rename.json().error).toMatchObject({
      code: 'NOT_IN_PLAN',
      message: 'Inventory and purchasing is not in the Core plan',
      details: { feature: 'inventory', plan: 'core' },
    });
    expect((await call('GET', `/businesses/${biz}/stock-items`)).json().items[0].name).toBe(
      'Flour',
    );
  });

  it("another organisation's records open nothing", async () => {
    await plan('core', ORG_B.ids.org);
    const other = await loginAs(ctx.app, ORG_B.ownerEmail);
    const res = await call('GET', `/businesses/${ORG_B.ids.business}/stock-items`, other);
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('NOT_IN_PLAN');
  });

  it('the till is never refused for the plan', async () => {
    await plan('core');
    await owners.db.delete(schema.storefronts).where(eq(schema.storefronts.orgId, org));
    const pin = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/pin-login',
      headers: { 'x-device-token': ORG_A.deviceToken },
      payload: { membershipId: ORG_A.ids.staffMembership, pin: STAFF_PIN },
    });
    expect(pin.statusCode, pin.body).toBe(200);
    const url = `/locations/${loc}/online-orders`;
    expect((await call('GET', url, pin.json().accessToken)).statusCode).toBe(200);
    expect((await call('GET', url)).statusCode).toBe(403);
  });
});
