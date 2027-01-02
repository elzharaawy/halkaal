import { schema } from '@tably/db/pg';
import { PLACEHOLDER_PRICE_MINOR } from '@tably/domain';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { endOfDay, manualChange, ManualChangeError } from '../src/billing/manual';
import { setPlanPrice } from '../src/billing/set-price';
import { loadConfig } from '../src/config';
import { createDb, withTenant } from '../src/db';
import {
  bearer,
  createTestApp,
  expectPgError,
  loginAs,
  ORG_A,
  ORG_B,
  resetDatabase,
  PRODUCTION_SECRETS,
} from './helpers';

// Plan §0: no payment processor for now. Tably's operator keeps plans by hand (activate, extend, cancel), every change
// recorded with who, when and why; production starts without a processor and HQ is told how to pay.

let ctx: Awaited<ReturnType<typeof createTestApp>>;
const owners = createDb(process.env.DATABASE_OWNER_URL!);
const runtime = createDb(process.env.DATABASE_URL!);
const DAY = 86_400_000;
const NOW = new Date('2027-03-01T12:00:00Z');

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
});
afterEach(async () => {
  await owners.db.update(schema.plans).set({
    priceMinor: PLACEHOLDER_PRICE_MINOR,
    priceIsPlaceholder: true,
    priceSetAt: null,
    priceSetBy: null,
    processorPriceId: null,
  });
});

const base = {
  by: 'Dana Ops',
  reason: 'Paid by bank transfer, invoice 12',
  osUser: 'ops',
  now: NOW,
};
const subOf = async (orgId: string) =>
  (
    await withTenant(owners.db, orgId, (tx) =>
      tx.select().from(schema.subscriptions).where(eq(schema.subscriptions.orgId, orgId)),
    )
  )[0]!;
const changesOf = (orgId: string) =>
  withTenant(owners.db, orgId, (tx) =>
    tx
      .select()
      .from(schema.subscriptionChanges)
      .where(eq(schema.subscriptionChanges.orgId, orgId))
      .orderBy(schema.subscriptionChanges.createdAt),
  );

describe('plans kept by hand (subscription:manual)', () => {
  it('activates, extends and cancels, recording who, when and why each time; a dry run changes nothing', async () => {
    const dry = await manualChange(
      owners.db,
      { ...base, org: 'alpha', action: 'activate', planKey: 'core', until: '2027-03-31' },
      { apply: false },
    );
    expect(dry).toMatchObject({ applied: false, orgId: ORG_A.ids.org });
    expect(dry.after).toMatchObject({ status: 'active', planKey: 'core', processor: 'manual' });
    expect((await subOf(ORG_A.ids.org)).status).toBe('trialing');
    expect(await changesOf(ORG_A.ids.org)).toHaveLength(0);

    await manualChange(
      owners.db,
      { ...base, org: 'alpha', action: 'activate', planKey: 'core', until: '2027-03-31' },
      { apply: true },
    );
    let sub = await subOf(ORG_A.ids.org);
    expect(sub).toMatchObject({ status: 'active', planKey: 'core', processor: 'manual' });
    expect(sub.currentPeriodEnd!.toISOString()).toBe('2027-03-31T23:59:59.999Z');
    // The other organisation is untouched.
    expect((await subOf(ORG_B.ids.org)).status).toBe('trialing');

    await manualChange(
      owners.db,
      { ...base, org: ORG_A.ids.org, action: 'extend', until: '2027-04-30', reason: 'April paid' },
      { apply: true },
    );
    sub = await subOf(ORG_A.ids.org);
    expect(sub.currentPeriodEnd!.toISOString()).toBe('2027-04-30T23:59:59.999Z');

    await manualChange(
      owners.db,
      { ...base, org: 'alpha', action: 'cancel', reason: 'Closed the restaurant' },
      { apply: true },
    );
    expect((await subOf(ORG_A.ids.org)).status).toBe('cancelled');

    const log = await changesOf(ORG_A.ids.org);
    expect(log.map((c) => [c.action, c.changedBy, c.osUser, c.reason])).toEqual([
      ['activate', 'Dana Ops', 'ops', 'Paid by bank transfer, invoice 12'],
      ['extend', 'Dana Ops', 'ops', 'April paid'],
      ['cancel', 'Dana Ops', 'ops', 'Closed the restaurant'],
    ]);
    expect(log[0]!.before).toMatchObject({ status: 'trialing', planKey: 'pro' });
    expect(log[0]!.after).toMatchObject({ status: 'active', planKey: 'core' });
    expect(log[1]!.before.currentPeriodEnd).toBe('2027-03-31T23:59:59.999Z');
    expect(log[2]!.after.status).toBe('cancelled');
    expect(log.every((c) => c.createdAt.getTime() === NOW.getTime())).toBe(true);
  });

  it('refuses a change without who or why, a past date, an unknown plan or organisation', async () => {
    const tries: [Parameters<typeof manualChange>[1], RegExp][] = [
      [
        { ...base, by: ' ', org: 'alpha', action: 'activate', planKey: 'pro', until: '2027-04-01' },
        /who/,
      ],
      [
        {
          ...base,
          reason: '',
          org: 'alpha',
          action: 'activate',
          planKey: 'pro',
          until: '2027-04-01',
        },
        /why/,
      ],
      [{ ...base, org: 'alpha', action: 'activate', planKey: 'gold', until: '2027-04-01' }, /plan/],
      [
        { ...base, org: 'alpha', action: 'activate', planKey: 'pro', until: '2027-02-01' },
        /future/,
      ],
      [
        { ...base, org: 'alpha', action: 'activate', planKey: 'pro', until: '2027-02-30' },
        /not a date/,
      ],
      [{ ...base, org: 'alpha', action: 'activate', planKey: 'pro' }, /--until/],
      [{ ...base, org: 'nobody', action: 'cancel' }, /No organisation/],
      // Extending needs a plan kept by hand.
      [{ ...base, org: 'alpha', action: 'extend', until: '2027-04-01' }, /not kept by hand/],
    ];
    for (const [input, message] of tries) {
      await expect(manualChange(owners.db, input, { apply: true })).rejects.toThrow(message);
      await expect(manualChange(owners.db, input, { apply: true })).rejects.toBeInstanceOf(
        ManualChangeError,
      );
    }
    expect(await changesOf(ORG_A.ids.org)).toHaveLength(0);
    expect(endOfDay('2027-12-31')!.toISOString()).toBe('2027-12-31T23:59:59.999Z');
  });

  it('keeps the record: the app can only read it, and nobody changes or deletes a row', async () => {
    await manualChange(
      owners.db,
      { ...base, org: 'alpha', action: 'activate', planKey: 'pro', until: '2027-03-31' },
      { apply: true },
    );
    await expectPgError(
      withTenant(runtime.db, ORG_A.ids.org, (tx) =>
        tx.insert(schema.subscriptionChanges).values({
          orgId: ORG_A.ids.org,
          action: 'extend',
          before: {} as never,
          after: {} as never,
          changedBy: 'me',
          osUser: 'me',
          reason: 'free month',
        }),
      ),
      /permission denied/,
    );
    await expectPgError(
      withTenant(owners.db, ORG_A.ids.org, (tx) =>
        tx.update(schema.subscriptionChanges).set({ reason: 'edited' }),
      ),
      /never changed or deleted/,
    );
    await expectPgError(
      withTenant(owners.db, ORG_A.ids.org, (tx) => tx.delete(schema.subscriptionChanges)),
      /never changed or deleted/,
    );
    // Another organisation's reads see none of them.
    const seen = await withTenant(runtime.db, ORG_B.ids.org, (tx) =>
      tx.execute(sql`select count(*)::int as n from subscription_changes`),
    );
    expect(seen.rows[0]!.n).toBe(0);
  });

  it('a plan kept by hand turns to grace, then read-only, once its paid-until date passes', async () => {
    const until = new Date(Date.now() + 2 * DAY).toISOString().slice(0, 10);
    await manualChange(
      owners.db,
      { ...base, now: new Date(), org: 'alpha', action: 'activate', planKey: 'pro', until },
      { apply: true },
    );
    const token = await loginAs(ctx.app, ORG_A.ownerEmail);
    const view = async () =>
      (
        await ctx.app.inject({
          method: 'GET',
          url: '/api/v1/me/subscription',
          headers: bearer(token),
        })
      ).json();
    expect(await view()).toMatchObject({ status: 'active', access: 'full', manual: true });
    // Paid until three weeks ago: past the 14 days of grace.
    await withTenant(owners.db, ORG_A.ids.org, (tx) =>
      tx
        .update(schema.subscriptions)
        .set({ currentPeriodEnd: new Date(Date.now() - 21 * DAY) })
        .where(eq(schema.subscriptions.orgId, ORG_A.ids.org)),
    );
    expect(await view()).toMatchObject({ status: 'active', access: 'read_only' });
    await withTenant(owners.db, ORG_A.ids.org, (tx) =>
      tx
        .update(schema.subscriptions)
        .set({ currentPeriodEnd: new Date(Date.now() - 2 * DAY) })
        .where(eq(schema.subscriptions.orgId, ORG_A.ids.org)),
    );
    expect(await view()).toMatchObject({ access: 'grace' });
  });
});

describe('no payment processor', () => {
  it('is the production default; production starts with none, and HQ gets no card buttons but a contact', async () => {
    expect(
      loadConfig({
        ...process.env,
        NODE_ENV: 'production',
        ...PRODUCTION_SECRETS,
        PAYMENT_PROCESSOR: undefined,
      }).PAYMENT_PROCESSOR,
    ).toBe('none');
    expect(loadConfig({ ...process.env, PAYMENT_PROCESSOR: undefined }).PAYMENT_PROCESSOR).toBe(
      'fake',
    );
    await setPlanPrice(owners.db, { key: 'core', priceMinor: 6_900, by: 'ops' });
    await setPlanPrice(owners.db, { key: 'pro', priceMinor: 14_900, by: 'ops' });
    const prod = await createTestApp({
      NODE_ENV: 'production',
      ...PRODUCTION_SECRETS,
      BILLING_CONTACT: 'billing@tably.example or (212) 555-0100',
      QUEUES_ENABLED: 'false',
    });
    try {
      await prod.app.ready();
      expect(prod.services.processor).toBeNull();
      const token = await loginAs(prod.app, ORG_A.ownerEmail);
      const call = (method: 'GET' | 'POST', url: string, payload?: object) =>
        prod.app.inject({ method, url: `/api/v1${url}`, headers: bearer(token), payload });
      const view = (await call('GET', '/me/subscription')).json();
      expect(view).toMatchObject({
        processor: null,
        billingContact: 'billing@tably.example or (212) 555-0100',
        hasBillingAccount: false,
        testMode: false,
      });
      for (const [url, payload] of [
        ['/billing/checkout', { planKey: 'pro' }],
        ['/billing/portal', undefined],
      ] as const) {
        const res = await call('POST', url, payload);
        expect(res.statusCode, url).toBe(409);
        expect(res.json().error.code).toBe('NO_PAYMENT_PROCESSOR');
      }
      expect((await call('GET', '/billing/invoices')).json()).toEqual({ invoices: [] });
      const hook = await prod.app.inject({
        method: 'POST',
        url: '/api/v1/billing/webhook',
        payload: '{}',
        headers: { 'content-type': 'application/json' },
      });
      expect(hook.statusCode).toBe(404);
      expect(
        (await prod.app.inject({ method: 'GET', url: '/api/v1/fake-processor/checkout/x' }))
          .statusCode,
      ).toBe(404);
    } finally {
      await prod.app.close();
    }
  });
});
