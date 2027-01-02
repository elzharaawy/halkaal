import { PRODUCTION_SECRETS } from './helpers';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createProcessor } from '../src/billing/processors';
import { signPayload } from '../src/billing/signature';
import {
  formEncode,
  StripeProcessor,
  subscriptionIdOf,
  subscriptionOf,
} from '../src/billing/stripe';
import { loadConfig } from '../src/config';

// Phase 7 slice 2: the Stripe adapter, without a network or a real key. Requests are checked against a stand-in
// `fetch`, webhooks are signed the way Stripe signs them, and payloads have Stripe's shapes. Testing it against Stripe
// itself needs the test-mode keys listed in apps/api/README.md > Payment processor.

const SECRET = 'sk_test_example';
const WHSEC = 'whsec_example';

function stubFetch(answers: Record<string, unknown>) {
  const calls: { url: string; method: string; body: string; auth: string }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({
      url,
      method: init.method ?? 'GET',
      body: String(init.body ?? ''),
      auth: (init.headers as Record<string, string>).authorization ?? '',
    });
    const key = Object.keys(answers).find((k) => url.includes(k));
    const answer = key ? answers[key] : { error: { message: 'No such thing' } };
    return new Response(JSON.stringify(answer), { status: key ? 200 : 404 });
  }) as unknown as typeof fetch;
  return { fetcher, calls };
}

describe('Stripe adapter (test mode only)', () => {
  it('refuses live and malformed keys', () => {
    expect(() => new StripeProcessor('sk_live_abc', WHSEC)).toThrow(/test-mode key/);
    expect(() => new StripeProcessor('pk_test_abc', WHSEC)).toThrow(/test-mode key/);
    expect(() => new StripeProcessor(SECRET, 'secret')).toThrow(/whsec_/);
    expect(() => new StripeProcessor('rk_test_abc', WHSEC)).not.toThrow();
  });

  it('the environment picks the processor; production never runs the fake', () => {
    const base = { ...process.env, PAYMENT_PROCESSOR: 'stripe' };
    expect(() =>
      createProcessor(
        loadConfig({ ...base, STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '' }),
        'http://x',
      ),
    ).toThrow(/needs STRIPE_SECRET_KEY/);
    expect(() =>
      createProcessor(
        loadConfig({ ...base, STRIPE_SECRET_KEY: 'sk_live_x', STRIPE_WEBHOOK_SECRET: WHSEC }),
        'http://x',
      ),
    ).toThrow(/test-mode key/);
    expect(() =>
      createProcessor(
        loadConfig({
          ...base,
          STRIPE_SECRET_KEY: SECRET,
          STRIPE_WEBHOOK_SECRET: WHSEC,
          STRIPE_PUBLISHABLE_KEY: 'pk_live_x',
        }),
        'http://x',
      ),
    ).toThrow(/pk_test_/);
    expect(
      createProcessor(
        loadConfig({ ...base, STRIPE_SECRET_KEY: SECRET, STRIPE_WEBHOOK_SECRET: WHSEC }),
        'http://x',
      )?.name,
    ).toBe('stripe');
    expect(() =>
      createProcessor(
        loadConfig({
          ...process.env,
          NODE_ENV: 'production',
          ...PRODUCTION_SECRETS,
          PAYMENT_PROCESSOR: 'fake',
        }),
        'http://x',
      ),
    ).toThrow(/fake payment processor/);
  });

  it('makes a customer, then a subscription checkout with the org and plan in its metadata', async () => {
    const { fetcher, calls } = stubFetch({
      '/v1/customers': { id: 'cus_1' },
      '/v1/checkout/sessions': { id: 'cs_1', url: 'https://checkout.stripe.com/c/pay/cs_1' },
    });
    const stripe = new StripeProcessor(SECRET, WHSEC, fetcher);
    const trialEndsAt = new Date(Date.now() + 20 * 86_400_000);
    const out = await stripe.createCheckout({
      orgId: 'org-1',
      customerId: null,
      email: 'owner@example.test',
      organisationName: 'Harbour',
      planKey: 'pro',
      priceId: 'price_pro',
      priceMinor: 14_900,
      quantity: 2,
      trialEndsAt,
      successUrl: 'https://hq.example/settings/plan?checkout=done',
      cancelUrl: 'https://hq.example/settings/plan',
    });
    expect(out).toEqual({ url: 'https://checkout.stripe.com/c/pay/cs_1', customerId: 'cus_1' });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'POST https://api.stripe.com/v1/customers',
      'POST https://api.stripe.com/v1/checkout/sessions',
    ]);
    expect(calls.every((c) => c.auth === `Bearer ${SECRET}`)).toBe(true);
    const form = new URLSearchParams(calls[1]!.body);
    expect(Object.fromEntries(form)).toMatchObject({
      mode: 'subscription',
      customer: 'cus_1',
      'line_items[0][price]': 'price_pro',
      'line_items[0][quantity]': '2',
      'subscription_data[metadata][org_id]': 'org-1',
      'subscription_data[metadata][plan_key]': 'pro',
      'subscription_data[trial_end]': String(Math.floor(trialEndsAt.getTime() / 1000)),
    });
    await expect(
      stripe.createCheckout({
        orgId: 'org-1',
        customerId: 'cus_1',
        email: null,
        organisationName: 'Harbour',
        planKey: 'core',
        priceId: null,
        priceMinor: 6_900,
        quantity: 1,
        trialEndsAt: null,
        successUrl: 'https://hq.example/a',
        cancelUrl: 'https://hq.example/b',
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('checks webhook signatures the way Stripe signs them and finds the subscription in each shape', () => {
    const stripe = new StripeProcessor(SECRET, WHSEC);
    const body = JSON.stringify({
      id: 'evt_1',
      type: 'invoice.payment_failed',
      created: 1_800_000_000,
      data: {
        object: { object: 'invoice', parent: { subscription_details: { subscription: 'sub_9' } } },
      },
    });
    const event = stripe.readWebhook(body, { 'stripe-signature': signPayload(WHSEC, body) });
    expect(event).toMatchObject({
      id: 'evt_1',
      type: 'invoice.payment_failed',
      subscriptionId: 'sub_9',
    });
    expect(() =>
      stripe.readWebhook(body, { 'stripe-signature': signPayload('whsec_other', body) }),
    ).toThrow(/does not match/);
    expect(subscriptionIdOf({ object: 'subscription', id: 'sub_1' })).toBe('sub_1');
    expect(subscriptionIdOf({ object: 'checkout.session', subscription: 'sub_2' })).toBe('sub_2');
    expect(subscriptionIdOf({ object: 'customer' })).toBeNull();
  });

  it("maps Stripe's subscription statuses and reads it back (404 = gone)", async () => {
    const base = {
      id: 'sub_1',
      customer: 'cus_1',
      metadata: { org_id: 'org-1', plan_key: 'core' },
      cancel_at_period_end: false,
      items: { data: [{ current_period_end: 1_800_000_000 }] },
    };
    const of = (status: string) => subscriptionOf({ ...base, status }).status;
    expect([of('trialing'), of('active'), of('past_due'), of('unpaid'), of('paused')]).toEqual([
      'trialing',
      'active',
      'past_due',
      'past_due',
      'past_due',
    ]);
    expect([of('canceled'), of('incomplete_expired'), of('incomplete')]).toEqual([
      'cancelled',
      'cancelled',
      'incomplete',
    ]);
    expect(subscriptionOf({ ...base, status: 'active' })).toMatchObject({
      orgId: 'org-1',
      planKey: 'core',
      currentPeriodEnd: new Date(1_800_000_000_000),
    });
    const { fetcher } = stubFetch({ '/v1/subscriptions/sub_1': { ...base, status: 'active' } });
    const stripe = new StripeProcessor(SECRET, WHSEC, fetcher);
    expect((await stripe.getSubscription('sub_1'))?.status).toBe('active');
    expect(await stripe.getSubscription('sub_404')).toBeNull();
    expect(formEncode({ a: { b: [1, 'x y'] } })).toBe('a%5Bb%5D%5B0%5D=1&a%5Bb%5D%5B1%5D=x%20y');
  });
});

describe('nothing outside the Stripe adapter depends on Stripe', () => {
  const root = join(import.meta.dirname, '..', '..', '..');
  const allowed = new Set(['apps/api/src/billing/stripe.ts', 'apps/api/src/billing/processors.ts']);
  function* sources(dir: string): Generator<string> {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === 'dist' || name === 'build' || name.startsWith('.'))
        continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) yield* sources(path);
      else if (/\.(ts|tsx|mts|js|mjs)$/.test(name) && !/\.test\.ts$/.test(name)) yield path;
    }
  }
  it('no source imports the adapter, the Stripe SDK or calls Stripe directly', () => {
    const offenders: string[] = [];
    for (const top of ['apps', 'packages'])
      for (const file of sources(join(root, top))) {
        const rel = relative(root, file).replaceAll('\\', '/');
        if (allowed.has(rel) || (!rel.includes('/src/') && !rel.includes('/app/'))) continue;
        const text = readFileSync(file, 'utf8');
        if (
          /from ['"](stripe|@stripe\/[^'"]+|[^'"]*billing\/stripe)['"]|api\.stripe\.com/.test(text)
        )
          offenders.push(rel);
      }
    expect(offenders).toEqual([]);
  });
});
