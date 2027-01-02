import { schema } from '@tably/db/pg';
import { PLACEHOLDER_PRICE_MINOR } from '@tably/domain';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setPlanPrice } from '../src/billing/set-price';
import { createDb, withTenant } from '../src/db';
import {
  bearer,
  createTestApp,
  expectPgError,
  loginAs,
  ORG_A,
  resetDatabase,
  PRODUCTION_SECRETS,
} from './helpers';

// Phase 7 slice 1: plans and entitlements. Every organisation starts on a Pro trial; the routes that start something
// a plan pays for (a Relay, inventory, a pay run, another venue) check the plan; prices are placeholders until Tably's
// operator sets them, and production refuses to start until then.

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let owner: string;
const owners = createDb(process.env.DATABASE_OWNER_URL!);
const runtime = createDb(process.env.DATABASE_URL!);
beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
  await owners.pool.end();
  await runtime.pool.end();
});
beforeEach(async () => {
  await resetDatabase();
  owner = await loginAs(ctx.app, ORG_A.ownerEmail);
});
// Plans are global and survive resetDatabase: put the seeded placeholders back.
afterEach(async () => {
  await owners.db.update(schema.plans).set({
    priceMinor: PLACEHOLDER_PRICE_MINOR,
    priceIsPlaceholder: true,
    priceSetAt: null,
    priceSetBy: null,
    processorPriceId: null,
  });
});

const org = ORG_A.ids.org;
const loc = ORG_A.ids.location;
const biz = ORG_A.ids.business;
const api = (method: 'GET' | 'POST', url: string, payload?: unknown) =>
  ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: bearer(owner),
    payload: payload as never,
  });
const setSubscription = (values: Partial<typeof schema.subscriptions.$inferInsert>) =>
  owners.db.update(schema.subscriptions).set(values).where(eq(schema.subscriptions.orgId, org));

async function refusals() {
  const relay = await api('POST', `/locations/${loc}/relays`, { code: 'ABCDEF' });
  const item = await api('POST', `/businesses/${biz}/stock-items`, {
    name: 'Flour',
    category: 'food',
    baseUnit: 'g',
  });
  const count = await api('POST', `/locations/${loc}/stock-counts`, { kind: 'first' });
  const run = await api(
    'POST',
    `/pay-periods/${'0'.repeat(8)}-0000-7000-8000-${'0'.repeat(12)}/pay-run`,
  );
  return [relay, item, count, run].map((r) => ({
    status: r.statusCode,
    code: r.json().error?.code,
  }));
}

describe('plans and entitlements', () => {
  it('lists the plans with placeholder prices and starts every organisation on a Pro trial', async () => {
    const plans = (await api('GET', '/plans')).json().plans;
    expect(plans.map((p: { key: string }) => p.key)).toEqual(['core', 'pro']);
    for (const p of plans) {
      expect(p.priceMinor).toBe(PLACEHOLDER_PRICE_MINOR);
      expect(p.priceIsPlaceholder).toBe(true);
    }
    const sub = (await api('GET', '/me/subscription')).json();
    expect(sub).toMatchObject({
      status: 'trialing',
      access: 'full',
      trialDaysLeft: 30,
      locationsUsed: 1,
    });
    expect(sub.plan).toMatchObject({ key: 'pro', maxLocations: 5 });
    expect(sub.plan.features).toEqual(['relay', 'inventory', 'payroll', 'storefront']);
  });

  it('Core refuses the Relay, inventory and pay runs; Pro lets them through to their own checks', async () => {
    await setSubscription({ planKey: 'core', status: 'active', trialEndsAt: null });
    for (const r of await refusals()) expect(r).toEqual({ status: 403, code: 'NOT_IN_PLAN' });

    await setSubscription({ planKey: 'pro', status: 'active' });
    const pro = await refusals();
    for (const r of pro) expect(r.code).not.toBe('NOT_IN_PLAN');
    // The stock item and the first count are made; the Relay code and the pay period do not exist.
    expect(pro.map((r) => r.status)).toEqual([404, 201, 201, 404]);
  });

  it('a trial past its 14 days of grace, or a cancelled plan, pauses the extras with its own message', async () => {
    await setSubscription({ trialEndsAt: new Date(Date.now() - 13 * 86_400_000) });
    expect((await api('GET', '/me/subscription')).json().access).toBe('grace');
    expect((await refusals())[0]!.code).not.toBe('NOT_IN_PLAN');

    await setSubscription({ trialEndsAt: new Date(Date.now() - 15 * 86_400_000) });
    expect((await api('GET', '/me/subscription')).json().access).toBe('read_only');
    // HQ itself is read-only now (slice 2), so the change is refused before the plan is looked at.
    const res = await api('POST', `/locations/${loc}/relays`, { code: 'ABCDEF' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('READ_ONLY');

    await setSubscription({ status: 'cancelled', trialEndsAt: null });
    expect((await refusals()).every((r) => r.code === 'READ_ONLY')).toBe(true);
  });

  it('limits venues to the plan; head offices do not count', async () => {
    await setSubscription({ planKey: 'core', status: 'active' });
    const make = (name: string, kind = 'venue') =>
      api('POST', '/locations', { businessId: biz, name, timezone: 'America/New_York', kind });
    expect((await make('Second venue')).statusCode).toBe(201);
    const third = await make('Third venue');
    expect(third.statusCode).toBe(409);
    expect(third.json().error.code).toBe('LOCATION_LIMIT');
    expect((await make('Head office', 'head_office')).statusCode).toBe(201);
    expect((await api('GET', '/me/subscription')).json()).toMatchObject({
      locationsUsed: 2,
      locationLimit: 2,
    });
    // Tably's operator may set an organisation's own limit (a negotiated deal); it replaces the plan's.
    await setSubscription({ locationLimit: 3 });
    expect((await make('Third venue')).statusCode).toBe(201);
    expect((await make('Fourth venue')).json().error.code).toBe('LOCATION_LIMIT');
    expect((await api('GET', '/me/subscription')).json().locationLimit).toBe(3);
  });

  it('the app reads plans but never writes them, and never deletes a subscription', async () => {
    await expectPgError(
      runtime.db.update(schema.plans).set({ priceMinor: 1 }).where(eq(schema.plans.key, 'pro')),
      /permission denied/,
    );
    await expectPgError(
      withTenant(runtime.db, org, (tx) =>
        tx.delete(schema.subscriptions).where(eq(schema.subscriptions.orgId, org)),
      ),
      /permission denied/,
    );
    const other = await withTenant(runtime.db, org, (tx) =>
      tx.execute(sql`select count(*)::int as n from subscriptions`),
    );
    expect(other.rows[0]).toEqual({ n: 1 });
  });
});

// Production runs Stripe (test mode only): made-up test-mode keys, nothing here calls Stripe.
const PRODUCTION = {
  NODE_ENV: 'production',
  ...PRODUCTION_SECRETS,
  PAYMENT_PROCESSOR: 'stripe',
  STRIPE_SECRET_KEY: 'sk_test_example',
  STRIPE_WEBHOOK_SECRET: 'whsec_example',
};

describe('placeholder prices block going live', () => {
  it('production refuses to start until the operator has set every price', async () => {
    const prod = await createTestApp({ ...PRODUCTION, QUEUES_ENABLED: 'false' });
    await expect(prod.app.ready()).rejects.toThrow(/Plan prices are not set \(core, pro\)/);
    await prod.app.close().catch(() => undefined);

    await expect(setPlanPrice(owners.db, { key: 'pro', priceMinor: 0, by: 'ops' })).rejects.toThrow(
      /more than \$0.00/,
    );
    await expect(
      setPlanPrice(owners.db, { key: 'gold', priceMinor: 100, by: 'ops' }),
    ).rejects.toThrow(/Unknown plan/);
    // Linking a processor price keeps the placeholder: the price is still not decided.
    await setPlanPrice(owners.db, { key: 'core', processorPriceId: 'price_core', by: 'ops' });
    expect((await api('GET', '/plans')).json().plans[0].priceIsPlaceholder).toBe(true);
    await setPlanPrice(owners.db, { key: 'core', priceMinor: 6_900, by: 'ops' });
    await setPlanPrice(owners.db, { key: 'pro', priceMinor: 14_900, by: 'ops' });
    const pro = (await api('GET', '/plans')).json().plans[1];
    expect(pro).toMatchObject({ priceMinor: 14_900, priceIsPlaceholder: false });

    const live = await createTestApp({ ...PRODUCTION, QUEUES_ENABLED: 'false' });
    await expect(live.app.ready()).resolves.toBeDefined();
    await live.app.close();
  });

  it('checkout refuses a plan whose price is still the placeholder (409 PRICES_NOT_SET)', async () => {
    // Production starts only with real prices; a plan put back to its placeholder later (an operator's mistake, or a
    // new plan added without a price) must still never reach the processor.
    await setPlanPrice(owners.db, { key: 'core', priceMinor: 6_900, by: 'ops' });
    await setPlanPrice(owners.db, { key: 'pro', priceMinor: 14_900, by: 'ops' });
    const live = await createTestApp({ ...PRODUCTION, QUEUES_ENABLED: 'false' });
    try {
      await live.app.ready();
      const token = await loginAs(live.app, ORG_A.ownerEmail);
      await owners.db
        .update(schema.plans)
        .set({ priceMinor: PLACEHOLDER_PRICE_MINOR, priceIsPlaceholder: true })
        .where(eq(schema.plans.key, 'pro'));
      const res = await live.app.inject({
        method: 'POST',
        url: '/api/v1/billing/checkout',
        headers: bearer(token),
        payload: { planKey: 'pro' },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toMatchObject({ code: 'PRICES_NOT_SET' });
      // The organisation was not touched: no processor customer was made for it.
      const [sub] = await owners.db
        .select()
        .from(schema.subscriptions)
        .where(eq(schema.subscriptions.orgId, org));
      expect(sub).toMatchObject({ processor: null, processorCustomerId: null });
    } finally {
      await live.app.close();
    }
  });
});
